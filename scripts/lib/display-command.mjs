/** Explicit boundary between the preview server and a versioned display adapter. */
export class DisplayAdapterRequiredError extends Error {
  constructor(message) {
    super(message);
    this.statusCode = 422;
    this.errorCode = "display_adapter_required";
  }
}

/**
 * Build a subprocess invocation without shell evaluation.
 * The current mapping package emits NPZ + JSON, not the archived display schema.
 * Callers must declare an adapter executable and argument template. Placeholders
 * expand within argv entries; quoted arguments may contain spaces.
 */
export function buildDisplayAdapterCommand({ sourcePath, outputPath, outputDir, caseId, env }) {
  if (!env.CONFORMAL_SPHERE_ARGS?.trim()) {
    throw new DisplayAdapterRequiredError("Set CONFORMAL_SPHERE_ARGS and an explicit display adapter; the current sphere-map map command does not emit sphere_display.json.");
  }
  if (!(env.CONFORMAL_SPHERE_PATH || env.CONFORMAL_SPHERE_COMMAND)) {
    throw new DisplayAdapterRequiredError("Set CONFORMAL_SPHERE_COMMAND or CONFORMAL_SPHERE_PATH to a display adapter executable.");
  }
  const replacements = { source: sourcePath, output: outputPath, out_dir: outputDir, output_dir: outputDir, case_id: caseId };
  const args = splitArgs(env.CONFORMAL_SPHERE_ARGS).map(value =>
    value.replace(/\{(source|output|out_dir|output_dir|case_id)\}/g, (_, key) => replacements[key]));
  if (env.CONFORMAL_SPHERE_PYTHON) {
    const script = env.CONFORMAL_SPHERE_PATH || env.CONFORMAL_SPHERE_COMMAND;
    return { command: env.CONFORMAL_SPHERE_PYTHON, args: [script, ...args] };
  }
  return { command: env.CONFORMAL_SPHERE_PATH || env.CONFORMAL_SPHERE_COMMAND, args };
}

/** Split the documented quoted argument template; no shell expansion occurs. */
export function splitArgs(value) {
  const args = [];
  const pattern = /"([^"]*)"|'([^']*)'|(\S+)/g;
  for (const match of value.matchAll(pattern)) args.push(match[1] ?? match[2] ?? match[3]);
  return args;
}
