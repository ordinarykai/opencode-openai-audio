#!/usr/bin/env node
import { randomUUID } from "node:crypto"
import { mkdir, rename, rm, writeFile } from "node:fs/promises"
import { applyEdits, modify } from "jsonc-parser"
import { audioPath, configDirectory, normalizeURL, packageName, readAudioSettings, readGlobal } from "./config.js"

function isInstalled(entry: unknown) {
  const name = Array.isArray(entry) ? entry[0]
    : entry && typeof entry === "object" && "package" in entry ? entry.package : entry
  return typeof name === "string" && (name === packageName || name.startsWith(`${packageName}@`))
}

function register({ value, text, path }: Awaited<ReturnType<typeof readGlobal>>) {
  for (const key of ["plugin", "plugins"]) {
    if (key in value && !Array.isArray(value[key])) throw new Error(`${path} must contain an array for ${key}.`)
    if (Array.isArray(value[key]) && value[key].some(isInstalled)) return text
  }
  const key = "plugins" in value ? "plugins" : "plugin"
  const append = key in value
  const edits = modify(text, append ? [key, -1] : [key], append ? packageName : [packageName], {
    formattingOptions: { insertSpaces: !/^\t/m.test(text), tabSize: 2, eol: text.includes("\r\n") ? "\r\n" : "\n" },
  })
  return applyEdits(text, edits)
}

async function save(path: string, text: string) {
  const temporary = `${path}.${randomUUID()}.tmp`
  try {
    await writeFile(temporary, text, { flag: "wx", mode: 0o600 })
    await rename(temporary, path)
  } finally {
    await rm(temporary, { force: true })
  }
}

async function main(args: string[]) {
  const usage = `Usage: npx ${packageName} [init] [--yes]\n  --yes  Use saved settings and OPENAI_* environment variables without prompts.`
  if (args.includes("--help") || args.includes("-h")) return console.log(usage)
  if (args[0] === "init") args.shift()
  if (args.some(arg => arg !== "--yes")) throw new Error(usage)

  const global = await readGlobal()
  const updated = register(global)
  const current = await readAudioSettings()
  let baseURL = current.baseURL || process.env.OPENAI_BASE_URL
  let model = current.model || process.env.OPENAI_AUDIO_MODEL || process.env.OPENAI_MODEL
  let apiKey = current.apiKey || (process.env.OPENAI_API_KEY ? "{env:OPENAI_API_KEY}" : undefined)

  if (!args.includes("--yes")) {
    const { input, password } = await import("@inquirer/prompts")
    baseURL = await input({
      message: "API baseURL (include the API prefix, e.g. /v1)", default: baseURL, required: true,
      validate: value => {
        try { normalizeURL(value); return true } catch { return "Enter a valid HTTP(S) base URL." }
      },
    })
    const key = await password({
      message: `API key (saved locally, Enter to ${apiKey ? "keep existing key" : "skip"})`, mask: "*",
    })
    apiKey = key.trim() || apiKey
    model = await input({ message: "Default audio model ID", default: model, required: true })
  }
  if (!baseURL?.trim() || !model?.trim()) throw new Error("Provide OPENAI_BASE_URL and OPENAI_AUDIO_MODEL or run init interactively.")
  const settings = { ...current, baseURL: normalizeURL(baseURL), apiKey, model: model.trim() }
  await mkdir(configDirectory(), { recursive: true, mode: 0o700 })
  await save(audioPath(), JSON.stringify(settings, null, 2) + "\n")
  if (global.text !== updated) await save(global.path, updated)
  console.log(`Configured listen_audio.\nOpenCode: ${global.path}\nAudio: ${audioPath()}`)
}

main(process.argv.slice(2)).catch((error: unknown) => {
  const reason = error instanceof Error ? error.message : "Configuration failed."
  console.error(reason)
  process.exitCode = 1
})
