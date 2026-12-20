import { rmSync } from "node:fs";
import panda from "@pandacss/bun";
import vize from "@vizejs/unplugin/bun";

rmSync("./dist", { recursive: true, force: true });

const result = await Bun.build({
  entrypoints: ["./src/index.html"],
  outdir: "./dist",
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  plugins: [panda, vize({ isProduction: true })],
});

if (!result.success) {
  console.error("Build failed:");
  for (const log of result.logs) console.error(log);
  process.exit(1);
}

console.log("Built web app into ./dist");
