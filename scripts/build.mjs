import { copyFile, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";
import { createFirefoxManifest } from "./manifest.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const chromeDistDir = path.join(rootDir, "dist");
const firefoxDistDir = path.join(rootDir, "dist-firefox");
const isWatch = process.argv.includes("--watch");

function parseTarget(argv) {
  const arg = argv.find((value) => value.startsWith("--target="));
  const target = arg ? arg.slice("--target=".length) : "all";
  if (target !== "all" && target !== "chrome" && target !== "firefox") {
    throw new Error(
      `Unsupported build target "${target}". Expected "all", "chrome", or "firefox".`
    );
  }
  return target;
}

const buildTarget = parseTarget(process.argv.slice(2));
const primaryOutDir = buildTarget === "firefox" ? firefoxDistDir : chromeDistDir;

async function readChromeManifest() {
  const raw = await readFile(path.join(rootDir, "manifest.json"), "utf8");
  return JSON.parse(raw);
}

async function syncTargetOutputs() {
  const chromeManifest = await readChromeManifest();

  if (buildTarget === "chrome" || buildTarget === "all") {
    await mkdir(chromeDistDir, { recursive: true });
    await copyFile(path.join(rootDir, "manifest.json"), path.join(chromeDistDir, "manifest.json"));
  }

  if (buildTarget === "firefox" || buildTarget === "all") {
    await mkdir(firefoxDistDir, { recursive: true });

    if (buildTarget === "all") {
      const entries = await readdir(chromeDistDir, { withFileTypes: true });
      await Promise.all(
        entries
          .filter((entry) => entry.isFile() && entry.name !== "manifest.json")
          .map((entry) =>
            copyFile(path.join(chromeDistDir, entry.name), path.join(firefoxDistDir, entry.name))
          )
      );
    }

    await copyFile(path.join(rootDir, "src", "icon.svg"), path.join(firefoxDistDir, "icon.svg"));
    const firefoxManifest = createFirefoxManifest(chromeManifest);
    await writeFile(
      path.join(firefoxDistDir, "manifest.json"),
      `${JSON.stringify(firefoxManifest, null, 2)}\n`,
      "utf8"
    );
  }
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
  outdir: primaryOutDir,
  bundle: true,
  minify: true,
  format: "iife",
  target: ["chrome114", "firefox128"],
  charset: "utf8",
  logLevel: "info",
};

if (isWatch) {
  const ctx = await esbuild.context({
    ...buildOptions,
    plugins: [
      {
        name: "sync-extension-outputs",
        setup(build) {
          build.onEnd(async (result) => {
            if (result.errors.length === 0) {
              await syncTargetOutputs();
            }
          });
        },
      },
    ],
  });
  await ctx.watch();
  console.log(`Watching for changes (target: ${buildTarget})...`);
} else {
  if (buildTarget === "chrome" || buildTarget === "all") {
    await rm(chromeDistDir, { recursive: true, force: true });
  }
  if (buildTarget === "firefox" || buildTarget === "all") {
    await rm(firefoxDistDir, { recursive: true, force: true });
  }
  await esbuild.build(buildOptions);
  await syncTargetOutputs();
}
