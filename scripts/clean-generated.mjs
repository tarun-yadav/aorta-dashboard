#!/usr/bin/env node

import { rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const DASHBOARD_ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const GENERATED_DIRS = ["dist", "output"];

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
