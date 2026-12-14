import { defineConfig } from "tsup"

export default defineConfig({
  entry: ["src/index.ts", "src/cli.ts"],
  format: ["esm", "cjs"],
  target: "node22",
  platform: "node",
  splitting: false,
  clean: true,
  dts: { entry: "src/index.ts" },
  // The legacy tool helper is import-only. Inline it so require() works too.
  noExternal: [/^@opencode-ai\/plugin(\/|$)/],
})
