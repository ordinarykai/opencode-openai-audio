import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"

const name = "opencode-openai-audio"

function fixture(t, original) {
  const root = mkdtempSync(join(tmpdir(), "audio-cli-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const dir = join(root, "opencode")
  const config = join(dir, "opencode.jsonc")
  const audio = join(dir, "audio-plugin.json")
  if (original) {
    mkdirSync(dir)
    writeFileSync(config, original)
  }
  const run = (...args) => spawnSync(process.execPath, ["dist/cli.js", ...args], {
    encoding: "utf8",
    env: { ...process.env, XDG_CONFIG_HOME: root, OPENAI_BASE_URL: "https://relay.example/v1/",
      OPENAI_API_KEY: "secret-cli-key", OPENAI_AUDIO_MODEL: "a-speech-model" },
  })
  return { run, config, audio }
}

test("init creates both files and keeps the environment key out of output and disk", (t) => {
  const { run, config, audio } = fixture(t)
  const result = run("init", "--yes")
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(JSON.parse(readFileSync(config, "utf8")).plugin, [name])
  assert.deepEqual(JSON.parse(readFileSync(audio, "utf8")), {
    baseURL: "https://relay.example/v1", apiKey: "{env:OPENAI_API_KEY}", model: "a-speech-model",
  })
  assert.doesNotMatch(result.stdout + result.stderr, /secret-cli-key/)
  if (process.platform !== "win32") assert.equal(statSync(audio).mode & 0o777, 0o600)
})

test("repeated installs preserve JSONC comments, other settings and pinned plugins", (t) => {
  const { run, config } = fixture(t, `{
    // keep the model
    "model": "p/m",
    "plugin": ["other", /* important */ ["another", {"x": true}],],
  }`)
  for (let i = 0; i < 2; i++) {
    const result = run("--yes")
    assert.equal(result.status, 0, result.stderr)
  }
  const text = readFileSync(config, "utf8")
  assert.match(text, /keep the model/)
  assert.match(text, /important/)
  assert.match(text, /"p\/m"/)
  assert.match(text, /"other"/)
  assert.match(text, /"another"/)
  assert.equal(text.split(name).length, 2)
})

test("respects a V2 plugins array with a versioned object entry", (t) => {
  const original = JSON.stringify({ plugins: [{ package: `${name}@1.0.0`, options: { keep: true } }] })
  const { run, config } = fixture(t, original)
  assert.equal(run("--yes").status, 0)
  assert.equal(readFileSync(config, "utf8"), original)
})

test("invalid JSONC and non-array plugin fields fail without changing either file", (t) => {
  for (const original of ['{"plugin": [', '{"plugin": {}}']) {
    const { run, config, audio } = fixture(t, original)
    writeFileSync(audio, "{}")
    const result = run("init", "--yes")
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /opencode.jsonc/)
    assert.equal(readFileSync(config, "utf8"), original)
    assert.equal(readFileSync(audio, "utf8"), "{}")
  }
})
