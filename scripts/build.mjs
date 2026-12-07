import { copyFile, mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const distDir = path.join(rootDir, "dist");
const isWatch = process.argv.includes("--watch");

async function copyManifest() {
  await mkdir(distDir, { recursive: true });
  await copyFile(path.join(rootDir, "manifest.json"), path.join(distDir, "manifest.json"));
}

const buildOptions = {
  entryPoints: {
    standings: path.join(rootDir, "src", "entries", "standings.js"),
    tasks: path.join(rootDir, "src", "entries", "tasks.js"),
    profile: path.join(rootDir, "src", "entries", "profile.js"),
    "page-bridge": path.join(rootDir, "src", "bridge", "page-bridge.js"),
    background: path.join(rootDir, "src", "background.js"),
    "standings-styles": path.join(rootDir, "src", "styles", "standings.css"),
    "tasks-styles": path.join(rootDir, "src", "styles", "tasks.css"),
    "profile-styles": path.join(rootDir, "src", "styles", "profile.css"),
  },
  outdir: distDir,
  bundle: true,
  minify: true,
  format: "iife",
  target: ["chrome114"],
  charset: "utf8",
  logLevel: "info",
};

if (isWatch) {
  await copyManifest();
  const ctx = await esbuild.context({
    ...buildOptions,
    plugins: [
      {
        name: "copy-manifest",
        setup(build) {
          build.onEnd(async () => {
            await copyManifest();
          });
        },
      },
    ],
  });
  await ctx.watch();
  console.log("Watching for changes...");
} else {
  await rm(distDir, { recursive: true, force: true });
  await copyManifest();
  await esbuild.build(buildOptions);
}
