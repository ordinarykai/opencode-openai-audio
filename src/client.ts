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

function responseText(body: unknown) {
  const content = (body as { choices?: { message?: { content?: unknown } }[] } | null)?.choices?.[0]?.message?.content
  if (typeof content === "string") return content.trim()
  if (!Array.isArray(content)) return ""
  return content.filter(part => part?.type === "text" && typeof part.text === "string")
    .map(part => part.text).join("\n").trim()
}

export async function complete(config: AudioConfig, audio: InputAudio, prompt: string, signal: AbortSignal) {
  const { baseURL, apiKey, model } = config
  const timeout = AbortSignal.timeout(300_000)
  let response: Response
  let raw: string
  try {
    response = await fetch(`${baseURL}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(apiKey && { Authorization: `Bearer ${apiKey}` }) },
      redirect: "error",
      signal: AbortSignal.any([signal, timeout]),
      body: JSON.stringify({
        model,
        messages: [{ role: "user", content: [
          { type: "text", text: prompt },
          { type: "input_audio", input_audio: audio },
        ] }],
      }),
    })
    raw = await response.text()
  } catch {
    signal.throwIfAborted()
    if (timeout.aborted) throw new Error("Audio request timed out after 5 minutes.")
    throw new Error("Audio request failed. Check baseURL, network connectivity and TLS settings.")
  }

  let body: unknown
  try { body = JSON.parse(raw) } catch { body = undefined }
  if (!response.ok) {
    const reason = errorReason(body) || (body === undefined && !/^\s*[<{\[]/.test(raw) ? raw : "")
    const detail = safeText(reason, audio, apiKey).replace(/\s+/g, " ").trim().slice(0, 600)
    const hint = [400, 422].includes(response.status)
      ? " Check that the relay and model support input_audio in Chat Completions and accept this format." : ""
    throw new Error(`Audio HTTP ${response.status}${detail ? `: ${detail}` : ""}.${hint}`)
  }
  const text = responseText(body)
  if (!text) throw new Error("No text in choices[0].message.content. Check the relay's Chat Completions response.")
  return safeText(text, audio, apiKey)
}
