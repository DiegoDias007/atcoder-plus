import { copyFile, mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const distDir = path.join(rootDir, "dist");
const isWatch = process.argv.includes("--watch");

async function copyStaticAssets() {
  await mkdir(distDir, { recursive: true });
  await Promise.all([
    copyFile(path.join(rootDir, "manifest.json"), path.join(distDir, "manifest.json")),
    copyFile(path.join(rootDir, "src", "styles.css"), path.join(distDir, "styles.css")),
  ]);
}

const buildOptions = {
  entryPoints: [
    path.join(rootDir, "src", "content.js"),
    path.join(rootDir, "src", "page-bridge.js"),
  ],
  outdir: distDir,
  bundle: true,
  format: "iife",
  target: ["chrome114"],
  charset: "utf8",
  logLevel: "info",
};

if (isWatch) {
  await copyStaticAssets();
  const ctx = await esbuild.context({
    ...buildOptions,
    plugins: [
      {
        name: "copy-static-assets",
        setup(build) {
          build.onEnd(async () => {
            await copyStaticAssets();
          });
        },
      },
    ],
  });
  await ctx.watch();
  console.log("Watching for changes...");
} else {
  await rm(distDir, { recursive: true, force: true });
  await copyStaticAssets();
  await esbuild.build(buildOptions);
}
