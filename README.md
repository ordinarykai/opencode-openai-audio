# opencode-openai-audio

简体中文 | [English](README.en.md) · [MIT](LICENSE)

让 OpenCode 调用 `listen_audio` 理解本地录音、音乐和视频音轨。插件仅使用 [OpenAI Responses API](https://developers.openai.com/api/docs/guides/audio-understanding)，将问题和音频一起发到你配置的服务，主对话只接收文本。音频会离开本机，请选择你信任的服务。模型和中转站都需要支持通过 `input_audio` 内容项的 `audio_url` 字段传入内嵌音频。

## 安装

需要 Node.js ≥ 22.14、npm 和 OpenCode。支持 OpenCode 1.18.29 起的双入口格式和 OpenCode 2.5.1 的插件 API。MP3、WAV 直接读取。M4A、AAC、OGG、FLAC、MP4 等其他格式需要在 OpenCode 所在环境的 `PATH` 中安装 `ffmpeg`。

```sh
npx opencode-openai-audio
# 或
npx opencode-openai-audio init
```

按提示输入 API 根地址（含服务要求的 `/v1` 等前缀）、密钥和模型 ID。插件会自动追加 `/responses`，例如填写 `https://relay.example/v1` 时会请求 `POST https://relay.example/v1/responses`。密钥输入时会遮罩，手动输入的密钥以明文存入本地独立文件。也可以提前设置 `OPENAI_API_KEY`，在密钥提示处直接回车，首次安装会保存环境变量引用。无鉴权的本地接口可留空。

安装器会更新 `~/.config/opencode/opencode.jsonc` 和 `~/.config/opencode/audio-plugin.json`。若只有 `opencode.json` 则沿用该文件。设置了 `XDG_CONFIG_HOME` 时根目录为 `$XDG_CONFIG_HOME/opencode/`。重复运行会保留已有注释、其他配置和已固定的插件版本。若已设置环境变量，可用 `npx opencode-openai-audio init --yes` 跳过提示，优先保留已有独立配置。

## 手动加载

也可以直接在全局或项目级 `opencode.jsonc` 中追加包名。OpenCode 会安装 npm 包。下面是兼容配置，已有 `plugin` 列表时只追加一项。

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugin": ["opencode-openai-audio"]
}
```

OpenCode 2 原生字段为 `"plugins": ["opencode-openai-audio"]`。两种写法选一个。CLI 遇到已有的复数数组会直接更新它。可用 `opencode plugin list` 查看 V2 加载情况，必要时执行 `/reload`。

## 配置与优先级

独立文件 `audio-plugin.json` 示例。请把示例域名和模型替换为服务商给出的实际值。

```json
{
  "baseURL": "https://relay.example/v1",
  "apiKey": "{env:OPENAI_API_KEY}",
  "model": "your-audio-model-id"
}
```

每个字段分别取第一个有效值。没有内置地址或模型。

| 字段 | 从高到低 |
| --- | --- |
| `model` | 工具的 `model` → 独立配置 → `OPENAI_AUDIO_MODEL` → `OPENAI_MODEL` → 全局模型 |
| `baseURL` | 独立配置 → `OPENAI_BASE_URL` → 全局 Provider |
| `apiKey` | 独立配置 → `OPENAI_API_KEY` → 同地址的全局 Provider，缺省时省略鉴权头 |

兜底时根据全局配置 `model` 的 `providerID/modelID` 选择 Provider，支持 `provider[id].options` 和 `providers[id].settings` 中的 `baseURL`、`apiKey` 和 `{env:变量名}`。可解析 `models[别名].modelID` 或 `.id`。仅在会话界面切换模型不会改写全局配置。若使用 OAuth 凭据、`{file:...}` 或仅提供转写接口的服务，请单独配置可用的 Responses API 地址和凭据。

## 使用

在 OpenCode 输入「用 listen_audio 听一下 `./meeting.m4a`，分段总结并列出决定和待办」。工具参数示例为

```json
{
  "filePath": "./meeting.m4a",
  "prompt": "用中文总结会议，标注无法听清的部分。",
  "model": "your-audio-model-id"
}
```

`filePath` 必填，可用绝对路径、`~/` 或项目相对路径。`prompt` 和 `model` 可选。默认按原语言转写并描述重要的非语音声音。Windows 的 JSON 路径可以写成 `C:/Audio/meeting.m4a`。

## 排查问题

| 现象 | 处理方式 |
| --- | --- |
| HTTP 400 / 422 | 查看返回的错误摘要。确认模型和网关接受 `input[].content[]` 中 `type` 为 `input_audio` 的内容项及其 `audio_url` 数据 URL，并检查格式与大小限制。 |
| 响应缺少文本 | 确认 `output` 数组里的 `message` 包含 `output_text` 内容。插件只调用 `/responses`，失败时直接报告错误。 |
| HTTP 401 / 403 / 404 | 确认运行 OpenCode 的进程可以读取密钥，检查模型权限和地址前缀，避免重复拼接接口路径。 |
| 找不到 ffmpeg 或转换失败 | 运行 `ffmpeg -version`，确认文件有音轨且 ffmpeg 支持 `libmp3lame`。其他格式会临时转为 16 kHz 单声道 MP3，请求结束或失败后删除。 |
| 文件太大或超时 | 每次请求会在内存中完整编码音频，Base64 约增加三分之一体积。长音频通过 `stream: true` 流式接收，连接持续有数据，可避免网关的空闲超时（如 Cloudflare 524）；客户端兜底超时为 5 分钟。若中转站不支持流式，请按服务商限制剪短音频。 |
| 找不到工具 | 确认 npm 包已发布、版本兼容、插件数组中有包名，并检查 OpenCode 插件加载日志。 |

## 发布

本地验证与打包：

```sh
npm ci
npm run check
npm pack --dry-run
```

发布使用 [npm Trusted Publishing（OIDC）](https://docs.npmjs.com/trusted-publishers/)，无需存储 `NPM_TOKEN`。在 npmjs.com 打开包的 **Settings → Trusted Publishing**，添加可信发布者：GitHub 用户或组织（`ordinarykai`）、仓库（`opencode-openai-audio`）、工作流文件 `publish.yml`，环境名留空，并允许 `npm publish`。工作流通过 `id-token: write` 获取 OIDC 令牌，从公开仓库带 provenance 发布。

发布改动从最新的 `main` 新建功能或修复分支完成，检查通过后合并回 `main`。在 `main` 的最终提交上创建与 `package.json` 版本匹配的带注释 Git Tag（如 `v2.1.1`）并推送；工作流会先确认 tag 提交属于 `origin/main`，再构建、测试与发布。同一版本只能发布一次。

```sh
git switch main
git pull --ff-only origin main
git tag -a v2.1.1 -m "release: v2.1.1"
git push origin v2.1.1
```
