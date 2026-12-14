import type { Plugin } from "@opencode-ai/plugin"
import { tool } from "@opencode-ai/plugin/tool"
import type { Plugin as V2 } from "@opencode/plugin"
import { withAudio, type FileContext } from "./audio.js"
import { complete } from "./client.js"
import { packageName, resolveConfig } from "./config.js"

const description = "Listen to a local audio or video file via the configured audio provider. Returns only text. Use for transcription, summary or questions about its contents."
const args = {
  filePath: tool.schema.string().min(1).describe("Local path, absolute or relative to the project directory"),
  prompt: tool.schema.string().optional().describe("What to extract or analyze, including the desired language"),
  model: tool.schema.string().optional().describe("Optional audio model ID for this call"),
}
const input = tool.schema.object(args)

async function listen(raw: unknown, context: FileContext) {
  const { filePath, model, prompt } = input.parse(raw)
  const config = await resolveConfig(model)
  const instruction = prompt?.trim() || "Transcribe speech in the original language and describe important non-speech sounds."
  return withAudio(filePath, context, audio => complete(config, audio, instruction, context.signal))
}

export const OpenAIAudioPlugin: Plugin = async ({ directory }) => ({
  tool: {
    listen_audio: tool({
      description,
      args,
      execute: (params, context) => listen(params, {
        directory: context.directory || directory,
        signal: context.abort,
        authorize: path => context.ask({ permission: "read", patterns: [path], always: [path], metadata: {} }),
      }),
    }),
  },
})

// OpenCode 1.18.29+ invokes server. OpenCode 2 invokes setup on the same default export.
const plugin: V2.Plugin & { server: Plugin } = {
  id: packageName,
  server: OpenAIAudioPlugin,
  async setup(ctx) {
    await ctx.tool.transform(editor => {
      editor.add({
        name: "listen_audio",
        description,
        input: tool.schema.toJSONSchema(input, { target: "draft-7" }),
        async execute(params, context) {
          const content = await listen(params, {
            directory: ctx.location.directory,
            signal: context.signal,
            authorize: path => ctx.permission.assert({
              action: "read", resources: [path], save: [path],
              sessionID: context.sessionID, agent: context.agent,
              source: { type: "tool", messageID: context.messageID, id: context.id },
            }),
          })
          return { content }
        },
      })
    })
  },
}

export default plugin
