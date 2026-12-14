import type { InputAudio } from "./audio.js"
import type { AudioConfig } from "./config.js"

function safeText(value: string, audio: InputAudio, key?: string) {
  // Relays sometimes echo rejected fields in a validation error or a text part.
  let text = value.replaceAll(audio.data, "[audio removed]")
  if (key) text = text.replaceAll(key, "[key removed]")
  // Validation messages may truncate the value or wrap it across lines.
  return text.replace(/data:audio\/[^,\s]+,\S+/gi, "[audio removed]")
    .replace(/[A-Za-z0-9+/_-]{16,}={0,2}/g, token =>
      token.length >= 64 || audio.data.includes(token) ? "[audio removed]" : token)
}

function errorReason(body: unknown): string {
  if (typeof body === "string") return body
  if (!body || typeof body !== "object") return ""
  if (Array.isArray(body)) return body.map(errorReason).filter(Boolean).join(". ")
  const item = body as Record<string, unknown>
  return errorReason(item.message ?? item.msg ?? item.error ?? item.detail ?? item.code)
}

function responseText(output: unknown) {
  if (!Array.isArray(output)) return ""
  const text: string[] = []
  for (const item of output) {
    if (item?.type !== "message" || !Array.isArray(item.content)) continue
    for (const part of item.content) {
      if (part?.type === "output_text" && typeof part.text === "string") text.push(part.text)
    }
  }
  return text.join("\n").trim()
}

export async function complete(config: AudioConfig, audio: InputAudio, prompt: string, signal: AbortSignal) {
  const { baseURL, apiKey, model } = config
  const mime = audio.format === "mp3" ? "audio/mpeg" : "audio/wav"
  const timeout = AbortSignal.timeout(300_000)
  let response: Response
  let raw: string
  try {
    response = await fetch(`${baseURL}/responses`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(apiKey && { Authorization: `Bearer ${apiKey}` }) },
      redirect: "error",
      signal: AbortSignal.any([signal, timeout]),
      body: JSON.stringify({
        model,
        input: [{ role: "user", content: [
          { type: "input_text", text: prompt },
          { type: "input_audio", audio_url: `data:${mime};base64,${audio.data}` },
        ] }],
      }),
    })
    raw = await response.text()
  } catch {
    signal.throwIfAborted()
    if (timeout.aborted) throw new Error("Audio request timed out after 5 minutes.")
    throw new Error("Audio request failed. Check baseURL, network connectivity and TLS settings.")
  }

  let body: { status?: string, error?: unknown, output?: unknown, incomplete_details?: { reason?: string } } | undefined
  try { body = JSON.parse(raw) } catch { body = undefined }
  if (!response.ok || body?.error || (body?.status && body.status !== "completed")) {
    const reason = errorReason(body) || errorReason(body?.incomplete_details?.reason)
      || (body === undefined && !/^\s*[<{\[]/.test(raw) ? raw : "")
    const detail = safeText(reason, audio, apiKey).replace(/\s+/g, " ").trim().slice(0, 600)
    const hint = [400, 422].includes(response.status)
      ? " Check that the relay and model support inline input_audio in the Responses API and accept this format." : ""
    const failure = response.ok ? "Audio response did not complete" : `Audio HTTP ${response.status}`
    throw new Error(`${failure}${detail ? `: ${detail}` : ""}.${hint}`)
  }
  const text = responseText(body?.output)
  if (!text) throw new Error("No text in Responses API output. Expected a message with output_text content.")
  return safeText(text, audio, apiKey)
}
