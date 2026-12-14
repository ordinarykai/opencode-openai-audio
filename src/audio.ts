import { spawn } from "node:child_process"
import { mkdtemp, readFile, realpath, rm, stat } from "node:fs/promises"
import { homedir, tmpdir } from "node:os"
import { extname, join, resolve } from "node:path"

export interface InputAudio {
  format: "wav" | "mp3"
  data: string
}

export interface FileContext {
  directory: string
  signal: AbortSignal
  authorize: (path: string) => Promise<void>
}

async function convert(source: string, target: string, signal: AbortSignal) {
  signal.throwIfAborted()
  await new Promise<void>((done, fail) => {
    const child = spawn("ffmpeg", [
      "-nostdin", "-hide_banner", "-loglevel", "error", "-protocol_whitelist", "file",
      "-i", source, "-map", "0:a:0", "-vn", "-map_metadata", "-1",
      "-ar", "16000", "-ac", "1", "-c:a", "libmp3lame", target,
    ], { windowsHide: true, stdio: "ignore", signal })
    // Wait for close even after an abort so the output is unlocked on Windows.
    let failure: NodeJS.ErrnoException | undefined
    child.once("error", error => { failure = error })
    child.once("close", code => {
      if (signal.aborted) return fail(signal.reason)
      if (failure?.code === "ENOENT") return fail(new Error("ffmpeg not found. Install ffmpeg on PATH or supply an MP3/WAV file."))
      if (failure || code !== 0) return fail(new Error(`ffmpeg conversion failed (${failure?.code ?? code}). Check the audio track and MP3 encoder.`))
      done()
    })
  })
}

export async function withAudio<T>(filePath: string, context: FileContext, send: (audio: InputAudio) => Promise<T>) {
  const { directory, signal, authorize } = context
  signal.throwIfAborted()
  const path = /^[~][\\/]/.test(filePath) ? resolve(homedir(), filePath.slice(2)) : resolve(directory, filePath)
  const source = await realpath(path)
  await authorize(source)
  const info = await stat(source)
  if (!info.isFile() || !info.size) throw new Error(`Expected a non-empty local audio file: ${path}`)

  const format = extname(source).slice(1).toLowerCase()
  if (format === "mp3" || format === "wav") {
    return send({ format, data: await readFile(source, { encoding: "base64", signal }) })
  }
  const temp = await mkdtemp(join(tmpdir(), "opencode-audio-"))
  try {
    const target = join(temp, "audio.mp3")
    await convert(source, target, signal)
    const data = await readFile(target, { encoding: "base64", signal })
    if (!data) throw new Error("ffmpeg produced an empty audio track.")
    return await send({ format: "mp3", data })
  } finally {
    await rm(temp, { recursive: true, force: true, maxRetries: 3 })
  }
}
