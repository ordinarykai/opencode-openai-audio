import { readFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"
import { parse, printParseErrorCode, type ParseError } from "jsonc-parser"

export const packageName = "opencode-openai-audio"
export const configDirectory = () => join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "opencode")
export const audioPath = () => join(configDirectory(), "audio-plugin.json")

export interface AudioConfig {
  baseURL: string
  apiKey?: string
  model: string
}

type JsonObject = Record<string, unknown>

function object(value: unknown): JsonObject | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : undefined
}

export async function readDocument(path: string) {
  let text: string
  try {
    text = await readFile(path, "utf8")
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined
    throw error
  }
  const errors: ParseError[] = []
  const source = text.replace(/^\uFEFF/, "")
  const value = object(parse(source, errors, { allowTrailingComma: true }))
  if (errors[0] || !value) {
    const reason = errors[0] ? `${printParseErrorCode(errors[0].error)} at offset ${errors[0].offset}` : "expected an object"
    throw new Error(`Invalid ${path} (${reason})`)
  }
  return { path, text: source, value }
}

export async function readGlobal() {
  const path = join(configDirectory(), "opencode.jsonc")
  return await readDocument(path) ?? await readDocument(join(configDirectory(), "opencode.json"))
    ?? { path, text: '{\n  "$schema": "https://opencode.ai/config.json"\n}\n', value: {} as JsonObject }
}

export async function readAudioSettings() {
  const settings = (await readDocument(audioPath()))?.value ?? {}
  for (const key of ["baseURL", "apiKey", "model"]) {
    if (key in settings && typeof settings[key] !== "string") throw new Error(`Invalid ${key} in ${audioPath()}`)
  }
  return settings as Partial<AudioConfig> & JsonObject
}

function setting(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined
  const text = value.trim()
  const variable = /^\{env:([^}]+)\}$/.exec(text)?.[1]
  if (variable) return process.env[variable]?.trim() || undefined
  if (text.startsWith("{file:")) return undefined
  return text || undefined
}

export function normalizeURL(value: string) {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error("Invalid baseURL. Enter a complete HTTP(S) API base URL.")
  }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error("baseURL must use HTTP(S) without credentials, query parameters or fragments.")
  }
  return url.href.replace(/\/+$/, "")
}

function activeProvider(config: JsonObject): Partial<AudioConfig> {
  const selected = setting(config.model)
  const slash = selected?.indexOf("/") ?? -1
  if (!selected || slash < 1) return {}
  const id = selected.slice(0, slash)
  const alias = selected.slice(slash + 1)
  const provider = object(object(config.providers)?.[id] ?? object(config.provider)?.[id])
  if (!provider || provider.activation === "disabled") return {}
  if (Array.isArray(config.disabled_providers) && config.disabled_providers.includes(id)) return {}
  if (Array.isArray(config.enabled_providers) && !config.enabled_providers.includes(id)) return {}
  const adapter = setting(provider.package ?? provider.npm)
  if (adapter && !/(?:^|\/)openai(?:-compatible)?$/.test(adapter)) return {}
  const options = object(provider.settings) ?? object(provider.options) ?? provider
  const model = object(object(provider.models)?.[alias])
  return {
    baseURL: setting(options.baseURL ?? options.baseUrl),
    apiKey: setting(options.apiKey),
    model: setting(model?.modelID ?? model?.id) ?? alias,
  }
}

export async function resolveConfig(override?: string): Promise<AudioConfig> {
  const file = await readAudioSettings()
  let model = override?.trim() || setting(file.model) || setting(process.env.OPENAI_AUDIO_MODEL) || setting(process.env.OPENAI_MODEL)
  let baseURL = setting(file.baseURL) ?? setting(process.env.OPENAI_BASE_URL)
  let apiKey = setting(file.apiKey) ?? setting(process.env.OPENAI_API_KEY)
  if (!model || !baseURL || !apiKey) {
    const provider = activeProvider((await readGlobal()).value)
    model ||= provider.model
    baseURL ||= provider.baseURL
    // Never send a provider's saved key to an unrelated audio relay.
    if (!apiKey && baseURL && provider.baseURL && normalizeURL(baseURL) === normalizeURL(provider.baseURL)) {
      apiKey = provider.apiKey
    }
  }
  if (!model || !baseURL) {
    const missing = [!baseURL && "baseURL", !model && "model"].filter(Boolean).join(", ")
    throw new Error(`Missing ${missing}. Run npx ${packageName} init or configure OPENAI_BASE_URL and OPENAI_AUDIO_MODEL.`)
  }
  return { baseURL: normalizeURL(baseURL), apiKey, model }
}
