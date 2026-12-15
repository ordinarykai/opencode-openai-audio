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

function asRecord(value: unknown) {
  return value !== null && typeof value === "object" ? value as Record<string, unknown> : undefined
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

// Streamed Responses keep each connection active (tokens flow continuously), so
// Cloudflare's idle-timeout (524) never fires on long transcriptions.
async function readStream(response: Response, audio: InputAudio, apiKey: string | undefined, signal: AbortSignal) {
  if (!response.ok) {
    const raw = await response.text()
    const detail = safeText(raw, audio, apiKey).replace(/\s+/g, " ").trim().slice(0, 600)
    throw new Error(`Audio HTTP ${response.status}${detail ? `: ${detail}` : ""}.`)
  }
  const body = response.body
  if (!body) throw new Error("Audio response had no stream body.")
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ""
  let text = ""
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n")
      let index = buffer.indexOf("\n\n")
      while (index !== -1) {
        const block = buffer.slice(0, index)
        buffer = buffer.slice(index + 2)
        let event = ""
        let data = ""
        for (const line of block.split("\n")) {
          if (line.startsWith("event:")) event = line.slice(6).trim()
          else if (line.startsWith("data:")) data += (data ? "\n" : "") + line.slice(5).trim()
        }
        if (data) {
          let parsed: unknown
          try { parsed = JSON.parse(data) } catch { parsed = undefined }
          const record = asRecord(parsed)
          if (record) {
            const type = typeof record.type === "string" ? record.type : event
            if (type === "response.output_text.delta" && typeof record.delta === "string") text += record.delta
            else if (type === "response.output_text.done" && typeof record.text === "string" && !text) text = record.text
            else if (type === "response.failed" || type === "error") {
              const detail = safeText(errorReason(record.error ?? record), audio, apiKey).replace(/\s+/g, " ").trim().slice(0, 600)
              throw new Error(`Audio response failed${detail ? `: ${detail}` : ""}.`)
            }
          }
        }
        index = buffer.indexOf("\n\n")
      }
    }
  } catch (error) {
    signal.throwIfAborted()
    throw error
  }
  if (!text) throw new Error("No text in Responses API stream. Expected response.output_text.delta events.")
  return safeText(text, audio, apiKey)
}

export async function complete(config: AudioConfig, audio: InputAudio, prompt: string, signal: AbortSignal) {
  const { baseURL, apiKey, model } = config
  const mime = audio.format === "mp3" ? "audio/mpeg" : "audio/wav"
  const timeout = AbortSignal.timeout(300_000)
  let response: Response
  try {
    response = await fetch(`${baseURL}/responses`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(apiKey && { Authorization: `Bearer ${apiKey}` }) },
      redirect: "error",
      signal: AbortSignal.any([signal, timeout]),
      body: JSON.stringify({
        model,
        stream: true,
        input: [{ role: "user", content: [
          { type: "input_text", text: prompt },
          { type: "input_audio", audio_url: `data:${mime};base64,${audio.data}` },
        ] }],
      }),
    })
  } catch {
    signal.throwIfAborted()
    if (timeout.aborted) throw new Error("Audio request timed out after 5 minutes.")
    throw new Error("Audio request failed. Check baseURL, network connectivity and TLS settings.")
  }

  const contentType = (response.headers.get("content-type") ?? "").toLowerCase()
  if (contentType.includes("text/event-stream")) {
    return await readStream(response, audio, apiKey, signal)
  }

  let raw: string
  try { raw = await response.text() } catch {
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
