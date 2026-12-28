#!/usr/bin/env node

import { rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const DASHBOARD_ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const GENERATED_DIRS = ["dist", "output"];

/**
 * Remove only the declared dist and output trees beneath root.
 * Deletion is recursive and forceful; callers must supply the intended dashboard
 * root. The function does not inspect or remove arbitrary caches or datasets.
 * @param {Object} [options] Cleanup options.
 * @param {string} [options.root] Dashboard root, defaulting to this repository.
 * @returns {Promise<void>} Resolves after both removals; filesystem errors reject.
 */
export async function cleanGenerated({ root = DASHBOARD_ROOT } = {}) {
  await Promise.all(
    GENERATED_DIRS.map((name) => rm(join(root, name), { recursive: true, force: true }))
  );
}

function isMain() {
  return process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
}

if (isMain()) {
  cleanGenerated().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
