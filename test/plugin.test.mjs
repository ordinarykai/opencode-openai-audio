import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { once } from "node:events"
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"

const baseTemp = tmpdir()
const sample = Buffer.from("ID3 local test payload")
const encoded = sample.toString("base64")

function message(text) {
  return { type: "message", role: "assistant", content: [{ type: "output_text", text }] }
}

async function fixture(t) {
  const root = mkdtempSync(join(baseTemp, "audio-test-"))
  const config = join(root, "opencode")
  mkdirSync(config)
  writeFileSync(join(root, "音频.MP3"), sample)
  const requests = []
  const reply = { status: 200, body: { status: "completed", output: [message("hello")] } }
  const server = createServer(async (req, res) => {
    let body = ""
    for await (const chunk of req) body += chunk
    requests.push({ path: req.url, auth: req.headers.authorization, body: JSON.parse(body) })
    if (reply.sse) {
      res.writeHead(200, { "content-type": "text/event-stream", "transfer-encoding": "chunked" })
      if (reply.sse === "failed") {
        res.write(`event: response.failed\ndata: ${JSON.stringify({ type: "response.failed", error: { message: `audio rejected ${encoded} env-secret` } })}\n\n`)
      } else {
        for (const delta of reply.sse.deltas) {
          res.write(`event: response.output_text.delta\ndata: ${JSON.stringify({ type: "response.output_text.delta", delta })}\n\n`)
        }
        res.write(`event: response.completed\ndata: ${JSON.stringify({ type: "response.completed" })}\n\n`)
      }
      res.end()
      return
    }
    res.writeHead(reply.status, { "content-type": "application/json" })
    res.end(JSON.stringify(reply.body))
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const url = `http://127.0.0.1:${server.address().port}/custom/v1`
  const previous = { ...process.env }
  Object.assign(process.env, { XDG_CONFIG_HOME: root, TMP: root, TEMP: root, TMPDIR: root,
    OPENAI_BASE_URL: url + "/", OPENAI_API_KEY: "env-secret", OPENAI_AUDIO_MODEL: "env-audio", OPENAI_MODEL: "env-general" })
  t.after(() => {
    for (const key of Object.keys(process.env)) if (!(key in previous)) delete process.env[key]
    Object.assign(process.env, previous)
    server.close()
    server.closeAllConnections()
    rmSync(root, { recursive: true, force: true })
  })
  const { default: plugin } = await import("opencode-openai-audio")
  const { tool } = await plugin.server({ directory: root })
  const context = { directory: root, abort: new AbortController().signal, ask: async () => {} }
  const run = (args = {}) => tool.listen_audio.execute({ filePath: "音频.MP3", ...args }, context)
  const settings = (obj) => writeFileSync(join(config, "audio-plugin.json"), JSON.stringify(obj))
  const global = (obj) => writeFileSync(join(config, "opencode.jsonc"), `// global\n${JSON.stringify(obj)}`)
  return { root, url, requests, reply, run, settings, global, context }
}

test("ESM server submits inline MP3 to Responses with the call-specific model", async (t) => {
  const { run, settings, requests } = await fixture(t)
  settings({ model: "file-model", apiKey: "file-secret" })
  assert.equal(await run({ prompt: "Summarize", model: "override" }), "hello")
  assert.deepEqual(requests[0], {
    path: "/custom/v1/responses", auth: "Bearer file-secret",
    body: { model: "override", stream: true, input: [{ role: "user", content: [
      { type: "input_text", text: "Summarize" }, { type: "input_audio", audio_url: `data:audio/mpeg;base64,${encoded}` },
    ] }] },
  })
  await run()
  settings({})
  await run()
  delete process.env.OPENAI_AUDIO_MODEL
  await run()
  assert.deepEqual(requests.slice(1).map(r => r.body.model), ["file-model", "env-audio", "env-general"])
})

test("CommonJS setup registers the V2 tool and returns text parts only", async (t) => {
  const { root, requests, reply } = await fixture(t)
  const plugin = createRequire(import.meta.url)("opencode-openai-audio").default
  let definition
  await plugin.setup({ location: { directory: root }, permission: { assert: async () => {} },
    tool: { transform: fn => fn({ add: tool => { definition = tool } }) } })
  assert.equal(definition.name, "listen_audio")
  writeFileSync(join(root, "test.wav"), Buffer.from("RIFF fixture"))
  reply.body.output = [
    { type: "reasoning", content: [{ type: "output_text", text: "private" }] },
    message("a"), { type: "message", role: "assistant", content: [
      { type: "audio", data: encoded }, { type: "output_text", text: "b" }, { type: "output_text", text: "c" },
    ] },
  ]
  const result = await definition.execute({ filePath: "test.wav" }, { signal: new AbortController().signal })
  assert.deepEqual(result, { content: "a\nb\nc" })
  assert.deepEqual(requests[0].body.input[0].content[1], {
    type: "input_audio", audio_url: `data:audio/wav;base64,${Buffer.from("RIFF fixture").toString("base64")}`,
  })
})

test("uses the selected compatible provider, resolves env references and preserves model slashes", async (t) => {
  const { url, run, global, requests } = await fixture(t)
  for (const name of ["OPENAI_MODEL", "OPENAI_AUDIO_MODEL", "OPENAI_API_KEY", "OPENAI_BASE_URL"]) delete process.env[name]
  process.env.RELAY_KEY = "relay-secret"
  global({ model: "relay/org/model", provider: { unrelated: { options: { apiKey: "other" } },
    relay: { npm: "@ai-sdk/openai-compatible", options: { baseURL: url, apiKey: "{env:RELAY_KEY}" } } } })
  await run()
  assert.equal(requests[0].auth, "Bearer relay-secret")
  assert.equal(requests[0].body.model, "org/model")
  global({ model: "local/alias", providers: { local: { package: "@opencode/ai/providers/openai-compatible",
    settings: { baseURL: url, apiKey: "v2-key" }, models: { alias: { modelID: "actual-model" } } } } })
  await run()
  assert.equal(requests[1].body.model, "actual-model")
  assert.equal(requests[1].auth, "Bearer v2-key")
})

test("does not borrow credentials from a different provider URL or use an incompatible adapter", async (t) => {
  const { url, run, global, requests } = await fixture(t)
  delete process.env.OPENAI_API_KEY
  global({ model: "other/model", provider: { other: { options: { baseURL: "https://other.invalid", apiKey: "other-key" } } } })
  await run()
  assert.equal(requests[0].auth, undefined)
  delete process.env.OPENAI_BASE_URL
  global({ model: "other/model", provider: { other: { npm: "@ai-sdk/anthropic", options: { baseURL: url } } } })
  await assert.rejects(run(), /baseURL/)
  assert.equal(requests.length, 1)
})

test("400 and 422 preserve the relay reason without exposing echoed input or keys", async (t) => {
  const { run, reply } = await fixture(t)
  for (const status of [400, 422]) {
    reply.status = status
    const reason = `unsupported input_audio ${encoded} env-secret`
    reply.body = status === 400 ? { error: { message: reason } } : { detail: [{ msg: reason, input: encoded }] }
    await assert.rejects(run(), error => {
      assert.match(error.message, new RegExp(`${status}.*unsupported input_audio`))
      assert.ok(!error.message.includes(encoded) && !error.message.includes("env-secret"))
      return true
    })
  }
  reply.status = 200
  reply.body = { output: [message(`echo data:audio/mpeg;base64,${encoded} env-secret`)] }
  const text = await run()
  assert.ok(!text.includes(encoded) && !text.includes("env-secret"))
})

test("denied reads, cancelled calls, empty files and missing audio never reach the relay", async (t) => {
  const { run, context, requests, root } = await fixture(t)
  await assert.rejects(run({ filePath: "missing.wav" }), /missing.wav/)
  writeFileSync(join(root, "empty.wav"), "")
  await assert.rejects(run({ filePath: "empty.wav" }), /empty/i)
  context.ask = async () => { throw new Error("read denied") }
  await assert.rejects(run(), /read denied/)
  context.abort = AbortSignal.abort()
  await assert.rejects(run(), { name: "AbortError" })
  assert.equal(requests.length, 0)
})

test("missing ffmpeg leaves no temporary files and does not affect native inputs", async (t) => {
  const { run, root, requests } = await fixture(t)
  process.env.PATH = root
  writeFileSync(join(root, "recording.aac"), sample)
  const before = readdirSync(root)
  await assert.rejects(run({ filePath: "recording.aac" }), /ffmpeg not found/i)
  assert.deepEqual(readdirSync(root), before)
  assert.equal(requests.length, 0)
  assert.equal(await run(), "hello")
})

test("a failed Responses request reports the sanitized error without retrying another endpoint", async (t) => {
  const { run, reply, requests } = await fixture(t)
  reply.body = { status: "failed", error: { message: `audio rejected ${encoded} env-secret` }, output: [] }
  await assert.rejects(run(), error => {
    assert.match(error.message, /audio rejected/)
    assert.ok(!error.message.includes(encoded) && !error.message.includes("env-secret"))
    return true
  })
  reply.status = 404
  reply.body = { error: { message: "endpoint unavailable" } }
  await assert.rejects(run(), /404.*endpoint unavailable/)
  assert.deepEqual(requests.map(r => r.path), ["/custom/v1/responses", "/custom/v1/responses"])
})

test("a response without text never exposes audio attachments or the raw body", async (t) => {
  const { run, reply } = await fixture(t)
  reply.body = { output: [{ type: "message", content: [{ type: "audio", data: encoded }] }] }
  await assert.rejects(run(), error => {
    assert.match(error.message, /No text/)
    assert.ok(!error.message.includes(encoded))
    return true
  })
})

test("wrapped and truncated Base64 echoes are removed from text and errors", async (t) => {
  const { run, reply, root } = await fixture(t)
  const bytes = Buffer.from("hello from a test recording".repeat(16))
  writeFileSync(join(root, "recording.wav"), bytes)
  const data = bytes.toString("base64")
  const wrapped = data.match(/.{1,76}/g).join("\n")
  reply.body.output = [message(`transcript\n${wrapped}`)]
  const result = await run({ filePath: "recording.wav" })
  assert.match(result, /transcript/)
  assert.ok(!result.includes(data.slice(0, 24)))
  reply.status = 422
  reply.body = { error: { message: `unsupported input_audio ${data.slice(0, 32)}...` } }
  await assert.rejects(run({ filePath: "recording.wav" }), error => {
    assert.ok(!error.message.includes(data.slice(0, 24)))
    assert.match(error.message, /unsupported input_audio/)
    return true
  })
})

test("ffmpeg creates mono 16 kHz MP3 and cleans temporary files on success and failure", async (t) => {
  const { run, root, requests, reply } = await fixture(t)
  const filePath = join(root, "clip 01.flac")
  const source = spawnSync("ffmpeg", ["-nostdin", "-v", "error", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=stereo", "-t", "0.2", filePath])
  if (source.error?.code === "ENOENT") return t.skip("ffmpeg unavailable")
  assert.equal(source.status, 0, source.stderr.toString())
  const before = readdirSync(root)
  await run({ filePath })
  assert.deepEqual(readdirSync(root), before)
  const [prefix, data] = requests[0].body.input[0].content[1].audio_url.split(",")
  assert.equal(prefix, "data:audio/mpeg;base64")
  const probe = spawnSync("ffmpeg", ["-hide_banner", "-i", "pipe:0", "-f", "null", "-"], { input: Buffer.from(data, "base64") })
  assert.match(probe.stderr.toString(), /Audio: mp3.*16000 Hz, mono/)
  reply.status = 422
  await assert.rejects(run({ filePath }), /422/)
  assert.deepEqual(readdirSync(root), before)
  writeFileSync(filePath, "invalid flac")
  await assert.rejects(run({ filePath }), /ffmpeg/i)
  assert.deepEqual(readdirSync(root), before)
})

test("stream:true SSE output_text deltas join into the transcript and send the stream flag", async (t) => {
  const { run, requests, reply } = await fixture(t)
  reply.sse = { deltas: ["he", "llo", " stream"] }
  assert.equal(await run({ prompt: "Summarize" }), "hello stream")
  assert.equal(requests[0].body.stream, true)
  assert.equal(requests[0].path, "/custom/v1/responses")
})

test("SSE failed events surface sanitized errors", async (t) => {
  const { run, reply } = await fixture(t)
  reply.sse = "failed"
  await assert.rejects(run(), error => {
    assert.match(error.message, /audio rejected/)
    assert.ok(!error.message.includes(encoded) && !error.message.includes("env-secret"))
    return true
  })
})
