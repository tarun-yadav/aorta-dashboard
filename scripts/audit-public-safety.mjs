#!/usr/bin/env node

import { opendir, readFile } from "node:fs/promises";
import { basename, extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const DASHBOARD_ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const SKIP_DIRS = new Set([".git", "node_modules", "dist", ".vite"]);
const GENERATED_DIRS = new Set(["dist", "output"]);
const TEXT_EXTENSIONS = new Set([".css", ".html", ".js", ".json", ".md", ".mjs", ".ts", ".txt", ".yml", ".yaml"]);
const FORBIDDEN = [
  { label: "legacy private dataset token", pattern: new RegExp(["cs", "surg"].join("[-_ ]?"), "i") },
  { label: "legacy workbook token", pattern: new RegExp(["Meta", "Abdominal"].join(""), "i") },
  { label: "legacy private env var", pattern: /AORTA_(?:CS|PROJECT|PYTHON)/i },
  { label: "neighbor project name", pattern: new RegExp(["aorta", "project"].join("_"), "i") },
  { label: "legacy pipeline package name", pattern: new RegExp(["conformal", "pipeline"].join("_"), "i") },
  { label: "assistant tooling token", pattern: assistantToolingPattern() },
  { label: "developer home path", pattern: /\/Users\/[A-Za-z0-9._-]+/ },
  { label: "mounted private path", pattern: /\/Volumes\/[^"'\s]+/ }
];
const LOCAL_PATH_PATTERN = /^\/(?:Users|Volumes|home|data|mnt|opt|private|tmp|var)\b/;

/**
 * Check source text and the synthetic manifest for declared publication hazards.
 * Inspect supported text files outside skipped build/dependency trees, reject
 * retained output directories, and check demo paths. This is a pattern-based
 * source check; it performs no clinical de-identification or full secret audit.
 * @param {Object} [options] Audit options.
 * @param {string} [options.root] Dashboard root to inspect.
 * @returns {Promise<{ok: boolean}>} Resolves with ok=true when the checks pass.
 * @throws {Error} A check fails or source files cannot be read.
 */
export async function auditPublicSafety({ root = DASHBOARD_ROOT } = {}) {
  const failures = await auditGeneratedDirectories(root);
  for await (const filePath of walk(root)) {
    const rel = relative(root, filePath);
    if (rel === "scripts/audit-public-safety.mjs") {
      continue;
    }
    const text = await readFile(filePath, "utf8");
    for (const { label, pattern } of FORBIDDEN) {
      const match = text.match(pattern) || rel.match(pattern);
      if (match) {
        failures.push(`${rel}: ${label} (${match[0]})`);
      }
    }
  }
  failures.push(...await auditDemoManifest(root));
  if (failures.length) {
    throw new Error(`Public safety audit failed:\n${failures.map((failure) => `- ${failure}`).join("\n")}`);
  }
  return { ok: true };
}

async function auditGeneratedDirectories(root) {
  const failures = [];
  const dir = await opendir(root);
  for await (const entry of dir) {
    if (entry.isDirectory() && GENERATED_DIRS.has(entry.name)) {
      failures.push(`${entry.name}/: generated directory must not be present in a public source tree`);
    }
  }
  return failures;
}

async function auditDemoManifest(root) {
  const manifestPath = join(root, "public/demo/dataset-manifest.json");
  const failures = [];
  let manifest;
  try {
    manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  } catch (error) {
    return [`public/demo/dataset-manifest.json: ${error.message}`];
  }
  for (const item of manifest.cases ?? []) {
    if (item.source && Object.hasOwn(item.source, "path")) {
      failures.push(`${item.case_id}: public source.path is not allowed`);
    }
    for (const [pathKey, pathValue] of publicPathEntries(item)) {
      if (typeof pathValue === "string" && LOCAL_PATH_PATTERN.test(pathValue)) {
        failures.push(`${item.case_id}: ${pathKey} looks like a local filesystem path`);
      }
    }
  }
  return failures;
}

function* publicPathEntries(value, prefix = "") {
  if (!value || typeof value !== "object") return;
  for (const [key, child] of Object.entries(value)) {
    const nextPrefix = prefix ? `${prefix}.${key}` : key;
    if (typeof child === "string" && /path$/i.test(key)) {
      yield [nextPrefix, child];
    } else if (child && typeof child === "object") {
      yield* publicPathEntries(child, nextPrefix);
    }
  }
}

async function* walk(root) {
  const dir = await opendir(root);
  for await (const entry of dir) {
    if (entry.name.startsWith(".") && entry.name !== ".env.example") {
      if (SKIP_DIRS.has(entry.name)) continue;
    }
    const path = join(root, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) {
        yield* walk(path);
      }
    } else if (entry.isFile() && shouldRead(path)) {
      yield path;
    }
  }
}

function shouldRead(path) {
  if (basename(path) === "package-lock.json") return true;
  return TEXT_EXTENSIONS.has(extname(path));
}

function isMain() {
  return process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
}

function assistantToolingPattern() {
  const terms = [
    ["Co", "dex"],
    ["Cl", "aude"],
    ["Open", "A", "I"],
    ["Chat", "G", "P", "T"],
    ["L", "L", "M"],
    ["A", "I"]
  ].map((parts) => parts.join(""));
  return new RegExp(`\\b(${terms.join("|")})\\b`);
}

if (isMain()) {
  auditPublicSafety().then(() => {
    console.log("Public safety audit passed.");
  }).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
