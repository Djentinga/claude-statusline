import fs from "node:fs";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { StdinData } from "./lib/types.js";
import { readCache, isCacheStale } from "./lib/cache.js";
import { isCollectorRunning, claimLock } from "./lib/lock.js";
import { formatStatusLine } from "./components/StatusLine.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Read stdin synchronously
let data: StdinData = {};
try {
  const input = fs.readFileSync(0, "utf-8");
  data = JSON.parse(input);
} catch {}

const model = data.model?.display_name ?? data.model?.id ?? "?";
// Use real token counts. Since Claude Code 2.1.336, used_percentage is
// inflated by ~110k tokens; current_usage still matches actual context.
// Percentage is only a fallback for older versions.
const cw = data.context_window;
const u = cw?.current_usage;
const tokensUsed = u
  ? (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0)
  : Math.floor(
      ((Number(cw?.context_window_size) || 200_000) * (Number(cw?.used_percentage) || 0)) / 100,
    );

// Read cache, spawn collector if stale
const cache = readCache();
const stale = isCacheStale(cache);
if (stale && !isCollectorRunning()) {
  try {
    const collector = path.join(__dirname, "collector.mjs");
    const child = spawn(process.execPath, [collector], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    // Claim the lock on the child's behalf, now — it takes ~80ms to boot and
    // grab it itself, and every session rendering in that window would
    // otherwise spawn its own doomed collector. "wx" makes this atomic, so if
    // two sessions race here the loser's collector simply exits.
    if (child.pid) claimLock(child.pid);
    child.unref();
  } catch {}
}

// Format and write output atomically
try {
  const cwd = data.workspace?.current_dir ?? data.cwd;
  const output = formatStatusLine(model, tokensUsed, cache, cwd, data.prompt_cache);
  fs.writeFileSync(1, output);
} catch {
  fs.writeFileSync(1, `${model} | ?`);
}

process.exit(0);
