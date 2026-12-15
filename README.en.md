# opencode-openai-audio

[简体中文](README.md) | English · [MIT](LICENSE)

`listen_audio` lets OpenCode transcribe, summarize or answer questions about a local recording or video soundtrack. The audio and your prompt go to **your configured provider**. Only text goes back into the conversation. The plugin uses the [OpenAI Responses API](https://developers.openai.com/api/docs/guides/audio-understanding) exclusively. Choose a trusted gateway and model that accept `input_audio` items with an inline `audio_url`.

## Install

Use Node.js 22.14 or later and npm. The package targets OpenCode 1.18.29+ with object entrypoints and the OpenCode 2.5.1 plugin API. MP3 and WAV work directly. For M4A, AAC, OGG, FLAC, MP4 and other formats, install `ffmpeg` on the OpenCode server's `PATH`.

```sh
npx opencode-openai-audio
# Equivalent command
npx opencode-openai-audio init
```

Enter your base URL including any required prefix such as `/v1`, the API key and a model ID. The client appends `/responses`. For example, `https://relay.example/v1` sends requests to `POST https://relay.example/v1/responses`. The installer masks typed keys and stores them locally in plain text. For an environment reference on first install, set `OPENAI_API_KEY` and press Enter at the key prompt. Local servers without authentication may omit the key. Run `npx opencode-openai-audio init --yes` to use saved settings and environment defaults without prompts.

The installer updates `~/.config/opencode/opencode.jsonc` and `~/.config/opencode/audio-plugin.json`. It respects `XDG_CONFIG_HOME`, uses `opencode.json` when it is the only existing config and preserves comments and version pins across installs.

## Manual registration and settings

Append the package name in a global or project `opencode.jsonc`. OpenCode resolves the package from npm. OpenCode 2 uses this configuration.

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["opencode-openai-audio"]
}
```

The compatible singular form is `"plugin": ["opencode-openai-audio"]`. Use one array. The installer uses the singular form for a new file and honors an existing plural array. On V2, check `opencode plugin list` and run `/reload` if needed.

Example `audio-plugin.json` with an environment reference

```json
{
  "baseURL": "https://relay.example/v1",
  "apiKey": "{env:OPENAI_API_KEY}",
  "model": "your-audio-model-id"
}
```

Replace the example URL and model with values from your provider. Each field resolves independently, from highest to lowest priority.

| Field | Resolution order |
| --- | --- |
| `model` | Tool override → audio settings → `OPENAI_AUDIO_MODEL` → `OPENAI_MODEL` → global model |
| `baseURL` | Audio settings → `OPENAI_BASE_URL` → global provider |
| `apiKey` | Audio settings → `OPENAI_API_KEY` → global provider at the same URL → no Authorization header |

The fallback reads the global `model` as `providerID/modelID` and looks up `provider[id].options` or `providers[id].settings`. It recognizes `{env:NAME}` and model aliases with `modelID` or `id`. A UI-only model change does not update the global file. For OAuth, `{file:...}` or a transcription-only provider, configure a Responses API endpoint and credentials separately.

## Usage

Ask OpenCode to “Use listen_audio on `./meeting.m4a` and list the decisions and action items.” Only `filePath` is required. Paths may be absolute, home-relative or project-relative. By default the tool transcribes speech in the original language and describes significant sounds.

```json
{
  "filePath": "./meeting.m4a",
  "prompt": "Summarize decisions and flag unclear passages.",
  "model": "your-audio-model-id"
}
```

## Troubleshooting

- **400 or 422** — Read the sanitized provider message. Check that the gateway and model accept `input_audio` with an `audio_url` data URL in `input[].content[]` and verify file size and format limits.
- **401, 403 or 404** — Check the key in the server's environment, model permissions and API prefix. Supply the base URL without `/responses`.
- **No text in the response** — Check for a `message` with `output_text` content in the `output` array. The plugin reports errors directly and only calls `/responses`.
- **Conversion fails** — Run `ffmpeg -version`, check for an audio track and the `libmp3lame` encoder. Converted audio uses temporary mono 16 kHz MP3 files, removed on success, errors or cancellation.
- **Large files and timeouts** — The full audio is encoded in memory. Base64 adds roughly one third to the upload size. Long requests use `stream: true` so the connection keeps producing data and avoids gateway idle timeouts (e.g. Cloudflare 524); the client-side fallback timeout is five minutes. If the relay does not support streaming, trim the audio to fit the provider limit.
- **Tool missing** — Check that the npm package has been published, the host version is compatible and the plugin appears in the active configuration. Inspect OpenCode's plugin logs.

## Release

Local checks and packaging

```sh
npm ci
npm run check
npm pack --dry-run
```

Releases use [npm trusted publishing (OIDC)](https://docs.npmjs.com/trusted-publishers/): no `NPM_TOKEN` is stored. On npmjs.com, open the package's **Settings → Trusted Publishing** and add a trusted publisher with the GitHub owner (`ordinarykai`), repository (`opencode-openai-audio`), workflow file `publish.yml`, and no environment name; allow `npm publish`. The workflow mints an OIDC token (`id-token: write`) and publishes with provenance from a public repository.

Make release changes on a new feature or fix branch created from the latest `main`, then merge them back to `main` after checks pass. Create an annotated tag matching the `package.json` version (for example `v2.1.1`) on the final commit on `main` and push the tag. The workflow first verifies that the tagged commit belongs to `origin/main`, then builds, tests and publishes. Each version can be published only once.

```sh
git switch main
git pull --ff-only origin main
git tag -a v2.1.1 -m "release: v2.1.1"
git push origin v2.1.1
```
