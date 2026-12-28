#!/usr/bin/env node

import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, opendir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { spawn } from "node:child_process";
import { validateDisplayMesh } from "../src/lib/aorta-dashboard/analysis.js";
import { buildDisplayAdapterCommand } from "./lib/display-command.mjs";
export { splitArgs } from "./lib/display-command.mjs";
import { fileURLToPath, pathToFileURL } from "node:url";

export const MANIFEST_SCHEMA_VERSION = "aorta-dashboard.dataset-manifest.v1";
export const SPHERE_SCHEMA_VERSION = "aorta-dashboard.sphere-display.v2";
export const PIPELINE_PACKAGE_NAME = "sphere-mapping-pipeline";
export const PIPELINE_DISPLAY_SCHEMA_VERSION = "canonical-sphere.display.v2";
export const PIPELINE_QUALITY_SCHEMA_VERSION = "canonical-sphere.quality.v1";
export const PIPELINE_COORDINATE_FRAME = "mobius_centered_sh_canonical";
export const PIPELINE_CONSOLE_SCRIPT = "sphere-map";
export const PIPELINE_MODULE = "sphere_mapping_pipeline.cli";
const DASHBOARD_MATERIALIZER_VERSION = "explicit-display-adapter-v6";
const MATURE_SOURCE_DATASET_KEY = "aorta-dataset";
const PACKAGE_FIELD_NAMES = [
  "radius",
  "forward_jacobian",
  "inverse_density",
  "conformal_factor",
  "mean_curvature",
  "log_conformal_factor",
  "mean_curvature_zscore",
  "radial_distance",
  "physical_mask",
  "boundary_distance"
];
const REQUIRED_PACKAGE_FIELD_NAMES = [
  "radius",
  "forward_jacobian",
  "inverse_density",
  "conformal_factor",
  "mean_curvature",
  "physical_mask"
];

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const DASHBOARD_ROOT = resolve(SCRIPT_DIR, "..");
const DEFAULT_MANIFEST_PATH = join(DASHBOARD_ROOT, "public/demo/dataset-manifest.json");
const DEMO_FIELDS = ["radius", "inverse_density", "forward_jacobian", "conformal_factor", "mean_curvature"];
const DEFAULT_CACHE_ROOT = join(homedir(), ".cache/aorta-dashboard");
const HOST = process.env.HOST || "127.0.0.1";
const DEFAULT_PORT = Number(process.env.PORT || 4173);
const MAX_UPLOAD_BYTES = 160 * 1024 * 1024;
const MIME_TYPES = new Map([
  [".html", "text/html; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".css", "text/css; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".png", "image/png"],
  [".svg", "image/svg+xml"],
  [".ico", "image/x-icon"],
  [".stl", "model/stl"]
]);

const generationJobs = new Map();
const MATURE_STATIC_CATALOG_PATHS = new Set([
  "/static/data/scan_manifest.json",
  "/static/data/patient_manifest.json",
  "/static/data/pair_manifest.json",
  "/static/data/method_cards.json",
  "/static/data/qc_summary.json",
  "/static/data/peer_distances_lmax64.json",
  "/static/data/field_index.json",
  "/static/data/aorta_labels.json",
  "/static/data/aorta_patient_catalog.json",
  "/static/data/aorta_similarity_index.json"
]);

/**
 * Start the loopback preview, provision its external cache and attach shutdown handlers.
 * Try the requested port and the next nineteen ports. Logging includes local
 * runtime paths, so console output is private operational context.
 * @param {Object} [options] argv excludes the executable/script; env is an environment map.
 * @returns {Promise<{server: Object, port: number}>} Listening server and selected port.
 * @throws {Error} Cache provisioning, configuration or port binding fails.
 */
export async function main({ argv = process.argv.slice(2), env = process.env } = {}) {
  const requestedPort = portArg(argv) ?? Number(env.PORT || DEFAULT_PORT);
  const cacheRoot = resolveCacheRoot(env);
  await mkdir(cacheRoot, { recursive: true });
  const { server, port } = await listenWithFallback(requestedPort, env);
  console.log(`Aorta dashboard local server: http://${HOST}:${port}/`);
  console.log("Manifest: /api/dataset-manifest");
  console.log("Source mesh: /api/source-mesh?case_id=...");
  console.log(`Sphere pipeline: ${PIPELINE_PACKAGE_NAME} via ${pipelineCommandSummary(env)}`);
  console.log(`Cache: ${cacheRoot}`);

  const close = () => server.close(() => process.exit(0));
  process.on("SIGINT", close);
  process.on("SIGTERM", close);
  return { server, port };
}

/**
 * Create an unbound HTTP server using the supplied local environment.
 * Request failures are logged and serialized as status/code/message/details.
 * This is a loopback development service; no authentication boundary is added here.
 * @param {Object} [env=process.env] Dataset, cache and adapter configuration.
 * @returns {Object} Node HTTP server; the caller owns listen/close.
 */
export function makeServer(env = process.env) {
  return createServer((request, response) => {
    handleRequest(request, response, env).catch((error) => {
      console.error(error);
      sendJson(response, error.statusCode ?? 500, {
        error: error.errorCode ?? "internal_error",
        message: error.message,
        ...(error.details ?? {})
      });
    });
  });
}

async function listenWithFallback(startPort, env) {
  for (let port = startPort; port < startPort + 20; port += 1) {
    const server = makeServer(env);
    try {
      await listen(server, port);
      return { server, port };
    } catch (error) {
      if (error.code !== "EADDRINUSE") throw error;
    }
  }
  throw new Error(`No open port found from ${startPort} to ${startPort + 19}.`);
}

function listen(server, port) {
  return new Promise((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(port, HOST, () => {
      server.off("error", rejectListen);
      resolveListen();
    });
  });
}

async function handleRequest(request, response, env) {
  const url = new URL(request.url || "/", `http://${request.headers.host || `${HOST}:${DEFAULT_PORT}`}`);
  if (url.pathname === "/api/dataset-manifest") {
    const context = await loadDatasetManifest({ env });
    sendJson(response, 200, sanitizeManifestForClient(context.manifest));
    return;
  }
  if (MATURE_STATIC_CATALOG_PATHS.has(url.pathname)) {
    await serveMatureStaticCatalog(url.pathname, response, env);
    return;
  }
  if (url.pathname === "/api/source-mesh") {
    await serveSourceMesh(url, response, env);
    return;
  }
  if (url.pathname === "/api/display-mesh") {
    await serveDisplayMesh(url, response, env);
    return;
  }
  if (url.pathname === "/api/conformal-sphere") {
    await serveConformalSphere(request, url, response, env);
    return;
  }
  if (url.pathname === "/api/conformal-sphere-upload") {
    await serveConformalSphereUpload(request, response, env);
    return;
  }
  await serveStatic(url.pathname, response);
}

async function serveSourceMesh(url, response, env) {
  const { context, item, caseId, scanId } = await requestedCase(url, env);
  const sourcePath = resolveSourcePath(item, context.manifestDir);

  if (sourcePath) {
    const sourceStat = await fileStat(sourcePath, "source_mesh_file_not_found", { case_id: caseId });
    if (extname(sourcePath).toLowerCase() !== ".stl") {
      throw new HttpError(415, "unsupported_source_mesh", `Source mesh for ${caseId} is not an STL.`, { case_id: caseId });
    }
    response.writeHead(200, {
      "content-type": "model/stl",
      "content-length": String(sourceStat.size),
      "cache-control": "private, max-age=3600",
      "x-aorta-case-id": caseId,
      "x-aorta-scan-id": scanId,
      "x-aorta-source-filename": safeHeaderValue(item.source?.filename || basename(sourcePath))
    });
    createReadStream(sourcePath).pipe(response);
    return;
  }

  const displayMesh = await readDisplayMeshForCase(item, context.manifestDir);
  if (!displayMesh) {
    throw new HttpError(404, "source_mesh_missing", `No source mesh is available for ${caseId}.`, { case_id: caseId });
  }
  const body = Buffer.from(displayMeshToAsciiStl(displayMesh, item.source?.filename ?? `${caseId}.stl`));
  response.writeHead(200, {
    "content-type": "model/stl",
    "content-length": String(body.byteLength),
    "cache-control": "no-cache",
    "x-aorta-case-id": caseId,
    "x-aorta-scan-id": scanId,
    "x-aorta-source-filename": safeHeaderValue(item.source?.filename || `${caseId}.stl`)
  });
  response.end(body);
}

async function serveDisplayMesh(url, response, env) {
  const { context, item, caseId, scanId } = await requestedCase(url, env);
  const displayMesh = await readDisplayMeshForCase(item, context.manifestDir);
  if (!displayMesh) {
    throw new HttpError(404, "display_mesh_missing", `No display mesh is available for ${caseId}.`, { case_id: caseId });
  }
  sendJson(response, 200, displayMesh, {
    "x-aorta-case-id": caseId,
    "x-aorta-scan-id": scanId
  });
}

async function serveConformalSphere(request, url, response, env) {
  if (request.method !== "GET") {
    throw new HttpError(405, "method_not_allowed", "Use GET for this endpoint.");
  }
  const { context, item, caseId, scanId } = await requestedCase(url, env);
  const artifact = await conformalSphereForManifestItem(item, context, env);
  sendJson(response, 200, artifact, {
    "x-aorta-case-id": caseId,
    "x-aorta-scan-id": scanId,
    "x-aorta-sphere-cache": artifact._dashboard?.cache_status ?? ""
  });
}

async function serveConformalSphereUpload(request, response, env) {
  if (request.method !== "POST") {
    throw new HttpError(405, "method_not_allowed", "Use POST for this endpoint.");
  }
  const rawName = request.headers["x-aorta-source-filename"] || "upload.stl";
  const filename = safeFilename(String(Array.isArray(rawName) ? rawName[0] : rawName));
  const body = await readBody(request, MAX_UPLOAD_BYTES);
  if (body.byteLength < 15) {
    throw new HttpError(400, "stl_upload_too_small", "The uploaded STL is empty or too small.");
  }
  const sourceSha = createHash("sha256").update(body).digest("hex");
  if (sourceSha === workbenchSourceHash(env)) throw registeredChartError();

  const cacheRoot = resolveCacheRoot(env);
  const uploadDir = join(cacheRoot, "uploads");
  const sphereDir = join(cacheRoot, "spheres");
  const uploadId = `upload-${randomUUID()}`;
  const sourcePath = join(uploadDir, `${uploadId}-${filename}`);
  const outputPath = join(sphereDir, `${uploadId}.json`);
  const job = { sourcePath, outputPath, caseId: uploadId, env, cacheRoot, sourceSha };
  const invocation = buildConformalSphereCommand(job);
  await mkdir(uploadDir, { recursive: true });
  await writeFile(sourcePath, body, { flag: "wx", mode: 0o600 });
  await runConformalSphereCli(job, invocation);
  const artifact = adaptConformalSphereArtifact(JSON.parse(await readFile(outputPath, "utf8")), {
    caseId: uploadId,
    scanId: uploadId, sourcePath, sourceSha
  });
  assertCurrentPackageArtifact(artifact, uploadId);
  sendJson(response, 200, {
    status: "generated",
    artifact,
    _dashboard: {
      case_id: uploadId,
      cache_status: "generated",
      artifact_cache_path: null
    }
  });
}

/**
 * Load an admitted case display or obtain it from the configured external adapter.
 * A usable manifest artifact may be reused. Generation writes the external cache
 * and may launch a subprocess. Only requests for the same cached display share work. The current
 * map command alone cannot supply the archived display contract.
 * @param {string} caseId Exact manifest case identity.
 * @param {Object} [env=process.env] Local dataset/cache/adapter configuration.
 * @returns {Promise<Object>} Adapted display with case, scan and cache metadata.
 * @throws {Error} Case lookup, input I/O, display adaptation or generation fails.
 */
export async function conformalSphereForCase(caseId, env = process.env) {
  const context = await loadDatasetManifest({ env });
  const item = getCase(context.manifest, caseId);
  return conformalSphereForManifestItem(item, context, env);
}

// An analytic chart and a catalog display carry different field contracts.
// Match the input bytes so a renamed upload still opens in the right viewer.
function workbenchSourceHash(env) {
  const hash = env.AORTA_WORKBENCH_SOURCE_SHA256?.trim().toLowerCase();
  if (!hash) return null;
  if (!/^[0-9a-f]{64}$/.test(hash)) {
    throw new HttpError(500, "invalid_workbench_source_sha256",
      "AORTA_WORKBENCH_SOURCE_SHA256 must contain a SHA-256 digest in hexadecimal.");
  }
  return hash;
}

function registeredChartError(details = {}) {
  return new HttpError(422, "registered_workbench_chart",
    "This mesh uses a registered spherical chart. Open it in the Surface Workbench.", details);
}

function isBundledFixture(item, manifestPath) {
  return manifestPath === DEFAULT_MANIFEST_PATH
    && item.source?.kind === "synthetic_fixture" && !item.source.path
    && /^demo-aorta-00[123]$/.test(item.case_id)
    && item.mesh_display_path === `/demo/display-meshes/${item.case_id}.json`
    && item.sphere_display_path === `/demo/spheres/${item.case_id}.json`;
}

async function conformalSphereForManifestItem(item, context, env) {
  const caseId = item.case_id;
  const scanId = scanIdForCase(item);
  const registered = workbenchSourceHash(env);
  if (registered) {
    const source = resolveSourcePath(item, context.manifestDir);
    const matches = [item.source?.sha256, item.source_sha256].some(
      (value) => typeof value === "string" && value.trim().toLowerCase() === registered
    );
    if (matches || (source && await readableFile(source) && await sha256File(source) === registered)) {
      throw registeredChartError({ case_id: caseId });
    }
  }
  if (item.sphere_display_path) {
    const spherePath = resolveManifestDataPath(item.sphere_display_path, context.manifestDir);
    const rawArtifact = JSON.parse(await readFile(spherePath, "utf8"));
    const sourcePath = resolveSourcePath(item, context.manifestDir);
    const readable = sourcePath && await readableFile(sourcePath);
    const actualSha = readable ? await sha256File(sourcePath) : null;
    checkSourceDigests(actualSha, item.source_sha256, item.source?.sha256);
    const artifact = adaptConformalSphereArtifact(rawArtifact, {
      caseId, scanId, sourcePath: readable ? sourcePath : null,
      sourceSha: actualSha ?? item.source_sha256 ?? item.source?.sha256
    });
    if (isBundledFixture(item, context.manifestPath)) {
      if (rawArtifact.case_id !== caseId || rawArtifact.schema_version !== SPHERE_SCHEMA_VERSION
          || rawArtifact.pipeline_family !== "synthetic_demo_fixture" || !rawArtifact.quality?.synthetic_fixture) {
        throw new HttpError(422, "invalid_demo", "The synthetic sphere does not match its demonstration case.");
      }
      return attachDashboardMetadata(artifact, { caseId, scanId, cacheStatus: "bundled_demo",
        artifactPath: item.sphere_display_path });
    }
    if (rawArtifact?.schema_version === PIPELINE_DISPLAY_SCHEMA_VERSION || !sourceAvailableForLazyGeneration(item)) {
      assertCurrentPackageArtifact(artifact, caseId);
      return attachDashboardMetadata(artifact, {
        caseId,
        scanId,
        cacheStatus: "manifest_artifact",
        artifactPath: publicOrRelativePath(item.sphere_display_path)
      });
    }
  }
  return generateSphereForCase(item, context, env);
}

function validPhysicalDisplay(artifact) {
  const native = artifact?.source_mesh_display;
  if (artifact?.schema_version !== PIPELINE_DISPLAY_SCHEMA_VERSION
      || artifact.display_support !== "physical_surface_only"
      || artifact.virtual_closure_role !== "numerical_parameterization_only"
      || artifact.coordinate_frame !== PIPELINE_COORDINATE_FRAME
      || native?.index_basis !== "package_physical_mesh"
      || (artifact.index_basis != null && artifact.index_basis !== native.index_basis)
      || (native.schema_version != null && native.schema_version !== "canonical-sphere.physical-mesh-display.v1")) {
    return false;
  }
  try {
    validateDisplayMesh(artifact);
    validateDisplayMesh(native);
  } catch {
    return false;
  }
  const vertices = artifact.vertices.length / 3;
  const faces = artifact.faces.length / 3;
  if (native.vertices.length !== vertices * 3 || native.faces.length !== faces * 3
      || !artifact.faces.every((index, i) => index === native.faces[i])) return false;
  for (const mesh of [artifact, native]) {
    if ((mesh.n_vertices_display != null && mesh.n_vertices_display !== vertices)
        || (mesh.n_faces_display != null && mesh.n_faces_display !== faces)) return false;
  }
  for (let i = 0; i < artifact.vertices.length; i += 3) {
    const v = artifact.vertices;
    if (Math.abs(Math.hypot(v[i], v[i + 1], v[i + 2]) - 1) > 1e-5) return false;
  }
  // The archived exporter averages physical face measurements onto vertices.
  const names = artifact.field_names;
  if (!Array.isArray(names) || !REQUIRED_PACKAGE_FIELD_NAMES.every(name => names.includes(name))) return false;
  for (const name of names) {
    const values = artifact.fields?.[name];
    if (typeof name !== "string" || !Array.isArray(values)
        || values.length !== vertices || !values.every(Number.isFinite)) return false;
  }
  if (!artifact.fields.physical_mask.every(value => value === 1)) return false;
  for (const [name, count] of [["physical_vertex_mask", vertices], ["physical_face_mask", faces],
                               ["interface_vertex_mask", vertices], ["interface_face_mask", faces]]) {
    const mask = artifact[name];
    if (mask !== undefined && (!Array.isArray(mask) || mask.length !== count
        || !mask.every(value => typeof value === "boolean" && (value || name.startsWith("interface"))))) return false;
  }
  return true;
}

function assertCurrentPackageArtifact(artifact, caseId) {
  if (validPhysicalDisplay(artifact)) return;
  const fieldNames = new Set(Array.isArray(artifact?.field_names)
    ? artifact.field_names
    : Object.keys(artifact?.fields ?? {}));
  const missingFields = REQUIRED_PACKAGE_FIELD_NAMES.filter(field => !fieldNames.has(field) || !Array.isArray(artifact?.fields?.[field]));
  throw new HttpError(
    422,
    "invalid_conformal_sphere_artifact",
    `The conformal sphere artifact for ${caseId} does not satisfy the current physical-support display contract.`,
    {
      case_id: caseId,
      schema_version: artifact?.schema_version ?? null,
      display_support: artifact?.display_support ?? null,
      virtual_closure_role: artifact?.virtual_closure_role ?? null,
      source_mesh_index_basis: artifact?.source_mesh_display?.index_basis ?? null,
      missing_fields: missingFields
    }
  );
}

function sourceAvailableForLazyGeneration(item) {
  return Boolean(item.source?.path || item.source?.display_mesh_path || item.mesh_display_path);
}

async function generateSphereForCase(item, context, env) {
  const cacheRoot = resolveCacheRoot(env);
  const sourcePath = await sourcePathForLazyGeneration(item, context.manifestDir, cacheRoot);
  const sourceSha = await sha256File(sourcePath);
  if (item.source?.path) checkSourceDigests(sourceSha, item.source_sha256, item.source.sha256);
  const caseId = item.case_id;
  const scanId = scanIdForCase(item);
  const fingerprint = generationFingerprint({ sourceSha, env, caseId, scanId, sourcePath });
  const outputPath = join(cacheRoot, "spheres", `${safeCacheKey(caseId)}-${fingerprint.slice(0, 16)}.json`);
  if (!generationJobs.has(outputPath)) {
    const job = readOrGenerateDisplay({ sourcePath, outputPath, caseId, scanId, env, cacheRoot, sourceSha });
    generationJobs.set(outputPath, job.finally(() => generationJobs.delete(outputPath)));
  }
  return generationJobs.get(outputPath);
}

async function readOrGenerateDisplay(options) {
  const { sourcePath, outputPath, caseId, scanId, sourceSha } = options;
  const cached = await readableFile(outputPath);
  if (!cached) await runConformalSphereCli(options);
  const raw = JSON.parse(await readFile(outputPath, "utf8"));
  const artifact = adaptConformalSphereArtifact(raw, { caseId, scanId, sourcePath, sourceSha });
  assertCurrentPackageArtifact(artifact, caseId);
  return attachDashboardMetadata(artifact, {
    caseId, scanId, cacheStatus: cached ? "cache_hit" : "generated", artifactPath: outputPath
  });
}

async function sourcePathForLazyGeneration(item, manifestDir, cacheRoot) {
  const sourcePath = resolveSourcePath(item, manifestDir);
  if (sourcePath) return sourcePath;
  const displayMesh = await readDisplayMeshForCase(item, manifestDir);
  if (!displayMesh) {
    throw new HttpError(404, "source_mesh_missing", `No source mesh is available for ${item.case_id}.`, { case_id: item.case_id });
  }
  const sourceDir = join(cacheRoot, "sources");
  await mkdir(sourceDir, { recursive: true });
  const text = displayMeshToAsciiStl(displayMesh, item.source?.filename ?? `${item.case_id}.stl`);
  const generatedPath = join(sourceDir, `${safeCacheKey(item.case_id)}-${sha256Text(text).slice(0, 16)}.stl`);
  if (!await readableFile(generatedPath)) await writeFile(generatedPath, text);
  return generatedPath;
}

/**
 * Resolve and validate the server-side dataset context.
 * Selection prefers an explicit path, then dataset environment variables, then
 * the local mesh root or shipped demo. Directories can provide a manifest or STL
 * catalog. Returned data may contain private paths; sanitize before client use.
 * @param {Object} [options] env and optional manifestPath override.
 * @returns {Promise<{manifest: Object, manifestPath: string, manifestDir: string}>}
 * @throws {Error} Dataset selection, JSON parsing, validation or file access fails.
 */
export async function loadDatasetManifest({ env = process.env, manifestPath = null } = {}) {
  const explicitDataset = manifestPath || env.AORTA_DASHBOARD_DATASET || env.AORTA_DATASET_MANIFEST;
  if (!explicitDataset && env.AORTA_LOCAL_MESH_ROOT) {
    return loadLocalMeshRootManifest(env.AORTA_LOCAL_MESH_ROOT);
  }

  const selected = resolve(explicitDataset || DEFAULT_MANIFEST_PATH);
  const selectedInfo = await resolveDatasetSelection(selected);
  if (selectedInfo.kind === "local_mesh_root") {
    return loadLocalMeshRootManifest(selectedInfo.path);
  }

  const manifest = JSON.parse(await readFile(selectedInfo.path, "utf8"));
  validateManifest(manifest, selectedInfo.path);
  return { manifest, manifestPath: selectedInfo.path, manifestDir: dirname(selectedInfo.path) };
}

async function resolveDatasetSelection(selected) {
  try {
    const selectedStat = await stat(selected);
    if (selectedStat.isDirectory()) {
      const datasetManifest = join(selected, "dataset-manifest.json");
      if (await readableFile(datasetManifest)) {
        return { kind: "dataset_manifest", path: datasetManifest };
      }
      return { kind: "local_mesh_root", path: selected };
    }
  } catch {
    return { kind: "dataset_manifest", path: selected };
  }
  return { kind: "dataset_manifest", path: selected };
}

async function loadLocalMeshRootManifest(root) {
  const rootPath = resolve(root);
  const scans = (await findStlFiles(rootPath)).map((sourcePath) => localMeshScanRowFromPath(sourcePath));
  const catalog = catalogFromLocalRows(scans, {
    schema_version: "aorta-dashboard.local-mesh-catalog.v1",
    generated_at: new Date().toISOString(),
    roots: [rootPath],
    total_stl_files: scans.length
  });
  const manifest = localCatalogToManifest(catalog, rootPath);
  validateManifest(manifest, rootPath);
  return {
    manifest,
    manifestPath: rootPath,
    manifestDir: rootPath
  };
}

async function readOptionalJson(path) {
  return await readableFile(path) ? JSON.parse(await readFile(path, "utf8")) : null;
}

function localCatalogToManifest(catalog, dataDir) {
  const cases = (catalog.scans ?? [])
    .filter((scan) => scan?.scan_id || scan?.source_filename)
    .map((scan) => localScanToManifestCase(scan, dataDir));
  return {
    schema_version: MANIFEST_SCHEMA_VERSION,
    generated_at: catalog.generated_at ?? new Date().toISOString(),
    dataset: {
      id: "local-mesh-root",
      name: "Local mesh root",
      source: "local_mesh_root"
    },
    cases
  };
}

function localScanToManifestCase(scan, dataDir) {
  const scanId = stringOrNull(scan.scan_id) ?? scanIdForLocalMesh(scan);
  const displayPath = resolveManifestDataPath(scan.mesh_display_path, dataDir);
  const sourcePath = stringOrNull(scan.source_uri);
  const encodedScanId = encodeURIComponent(scanId);
  return {
    case_id: scanId,
    scan_id: scanId,
    patient_id: scan.patient_id ?? null,
    label: scan.label ?? scan.scan_timepoint ?? scan.source_filename ?? scanId,
    group: scan.cohort ?? scan.pathology_status ?? null,
    cohort: scan.cohort ?? null,
    scan_type: scan.scan_type ?? scan.data_role ?? "real_ct",
    data_role: scan.data_role ?? scan.scan_type ?? "real_ct",
    scan_number: scan.scan_number ?? null,
    fea_frame: scan.fea_frame ?? null,
    history_order: scan.history_order ?? null,
    pathology_status: scan.pathology_status ?? null,
    source: {
      kind: "local_stl",
      path: sourcePath,
      filename: scan.source_filename ?? (sourcePath ? basename(sourcePath) : `${scanId}.stl`),
      display_mesh_path: displayPath
    },
    mesh_display_path: displayPath ? `/api/display-mesh?scan_id=${encodedScanId}` : null,
    sphere_display_path: null,
    metrics: sanitizeCatalogValue(scan.metrics ?? {}),
    metadata: sanitizeCatalogValue({
      scan_timepoint: scan.scan_timepoint,
      protocol: scan.protocol,
      pathology_status: scan.pathology_status,
      claim_boundary: scan.claim_boundary,
      source_dataset: scan.source_dataset,
      display_derivative_status: scan.display_derivative_status,
      mesh_display_status: scan.mesh_display_status,
      sphere_display_status: scan.sphere_display_status
    })
  };
}

async function findStlFiles(root) {
  const paths = [];
  const dir = await opendir(root);
  for await (const entry of dir) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) {
      paths.push(...await findStlFiles(path));
    } else if (entry.isFile() && extname(entry.name).toLowerCase() === ".stl") {
      paths.push(path);
    }
  }
  return paths.sort((a, b) => basename(a).localeCompare(basename(b), undefined, { numeric: true }));
}

function localMeshScanRowFromPath(sourceMeshPath) {
  const parsed = parseLocalMeshFilename(sourceMeshPath);
  return {
    scan_id: scanIdForLocalMesh(parsed),
    patient_id: parsed.patient_id,
    cohort: parsed.cohort,
    pathology_status: parsed.pathology_status,
    scan_type: parsed.scan_type,
    scan_number: parsed.scan_number,
    fea_frame: parsed.fea_frame,
    scan_timepoint: parsed.scan_label,
    protocol: parsed.protocol,
    history_order: parsed.history_order,
    source_filename: parsed.source_filename,
    source_uri: sourceMeshPath,
    source_dataset: "local_mesh_root",
    data_role: parsed.scan_type,
    label: localMeshLabelFor(parsed),
    mesh_display_path: null,
    sphere_display_path: null,
    display_derivative_status: "source_mesh_only",
    mesh_display_status: "source_mesh_only",
    sphere_display_status: "not_generated",
    pipeline_status: "source_mesh_cataloged",
    claim_boundary: "Local source mesh is cataloged; canonical sphere fields are generated on demand."
  };
}

function parseLocalMeshFilename(sourceFilename) {
  const file = basename(sourceFilename);
  const stem = extname(file).toLowerCase() === ".stl" ? file.slice(0, -4) : file;
  const patientMatch = stem.match(/^([A-Za-z]+[A-Za-z0-9]*?)(?:[_-]\d+)?(?:[_-]|$)/);
  const patientId = patientMatch?.[1]?.toUpperCase() ?? stem.toUpperCase().replace(/[^A-Z0-9]+/g, "_");
  const feaMatch = stem.match(/(?:^|_)f(\d+)(?=_|$)/i);
  const protocolMatch = stem.match(/S(\d+)_?M1open/i);
  const scanNumberMatch = patientId ? stem.slice(patientId.length).match(/^_(\d+)(?=_|$)/) : null;
  const scanNumber = protocolMatch && scanNumberMatch ? Number(scanNumberMatch[1]) : null;
  const feaFrame = feaMatch ? Number(feaMatch[1]) : null;
  const protocol = protocolMatch ? `S${protocolMatch[1]}` : null;
  const scanType = feaMatch ? "synthetic_sequence" : protocolMatch ? "source_ct" : "local_source_mesh";
  const pathologyStatus = "unlabeled";
  return {
    source_filename: file,
    mesh_id: stem,
    patient_id: patientId,
    cohort: "local",
    pathology_status: pathologyStatus,
    scan_type: scanType,
    scan_number: scanNumber,
    fea_frame: feaFrame,
    protocol,
    scan_label: feaFrame === null ? (scanNumber === null ? "Local mesh" : `CT${scanNumber}`) : `Frame ${feaFrame}`,
    history_order: historyOrder(scanType, scanNumber, feaFrame)
  };
}

function catalogFromLocalRows(scans, base = {}) {
  const patientMap = new Map();
  for (const scan of scans) {
    if (!scan.patient_id) continue;
    if (!patientMap.has(scan.patient_id)) {
      patientMap.set(scan.patient_id, {
        patient_id: scan.patient_id,
        cohort: scan.cohort,
        pathology_status: scan.pathology_status,
        real_scan_count: 0,
        fea_frame_count: 0,
        scan_ids: []
      });
    }
    const patient = patientMap.get(scan.patient_id);
    patient.scan_ids.push(scan.scan_id);
    if (scan.scan_type === "real_ct") patient.real_scan_count += 1;
    if (scan.scan_type === "fea_synthetic") patient.fea_frame_count += 1;
  }
  return {
    ...base,
    patient_count: patientMap.size,
    real_ct_count: scans.filter((scan) => scan.scan_type === "source_ct").length,
    fea_frame_count: scans.filter((scan) => scan.scan_type === "synthetic_sequence").length,
    patients: [...patientMap.values()].sort((a, b) => String(a.patient_id).localeCompare(String(b.patient_id), undefined, { numeric: true })),
    scans
  };
}

function scanIdForLocalMesh(row) {
  const meshId = row.mesh_id ?? row.source_filename ?? row.scan_id ?? "mesh";
  return `LOCAL_MESH_${String(meshId).replace(/\.stl$/i, "").toUpperCase().replace(/[^A-Z0-9]+/g, "_")}`;
}

function historyOrder(scanType, scanNumber, feaFrame) {
  if (scanType === "source_ct" && Number(scanNumber) === 1) return 0;
  if (scanType === "synthetic_sequence" && Number.isFinite(feaFrame)) return 1000 + feaFrame;
  if (scanType === "source_ct" && Number.isFinite(scanNumber)) return 2000 + Math.max(0, scanNumber - 2) * 1000;
  return 900000;
}

function localMeshLabelFor(parsed) {
  if (parsed.scan_type === "synthetic_sequence") return "Local sequence frame";
  if (parsed.scan_type === "source_ct") return "Local CT mesh";
  return "Local source mesh";
}

/**
 * Copy case rows while replacing selected source/display paths for browser use.
 * The top-level spread is shallow; unrelated metadata is preserved. This is a
 * path-handling boundary, not general removal of identifiers or private prose.
 * @param {Object} manifest Server-side manifest.
 * @returns {Object} New manifest and case rows with sanitized source/display fields.
 */
export function sanitizeManifestForClient(manifest) {
  return {
    ...manifest,
    cases: (manifest.cases ?? []).map((item) => ({
      ...item,
      source: sanitizeSource(item.source),
      mesh_display_path: publicClientPath(item.mesh_display_path),
      sphere_display_path: publicClientPath(item.sphere_display_path)
    }))
  };
}

async function serveMatureStaticCatalog(pathname, response, env) {
  const context = await loadDatasetManifest({ env });
  const catalogs = buildMatureStaticCatalogs(context.manifest, context.manifestPath);
  const filename = basename(pathname);
  sendJson(response, 200, catalogs[filename]);
}

/**
 * Build scan-centric browser catalogs from the supplied manifest.
 * Produce scan/patient/artifact/field/method envelopes with API display paths and
 * selected metadata sanitization. No source mesh is read. Counts describe catalog
 * rows; reviewers remain responsible for the privacy of arbitrary supplied text.
 * @param {Object} manifest Server-side dataset manifest.
 * @param {string} [manifestPath] Resolved server path used to recognize the bundled demonstration.
 * @returns {Object} Catalog payloads keyed by the static JSON filenames.
 */
export function buildMatureStaticCatalogs(manifest, manifestPath) {
  const scans = (manifest.cases ?? []).map((item) => matureScanRow(item, isBundledFixture(item, manifestPath)));
  const labeledScans = scans.filter((scan) => !scan.is_demo);
  const patients = maturePatientRows(scans);
  const dataset = {
    id: manifest.dataset?.id ?? "aorta-dashboard",
    name: manifest.dataset?.name ?? "Aorta dashboard"
  };
  const envelope = {
    schema_version: "aorta-dashboard.mature-static-catalog.v1",
    dataset,
    generated_by: "aorta-dashboard-preview-local-server",
    pipeline_family: PIPELINE_PACKAGE_NAME
  };

  return {
    "scan_manifest.json": {
      ...envelope,
      scans
    },
    "patient_manifest.json": {
      ...envelope,
      patients
    },
    "pair_manifest.json": {
      ...envelope,
      pairs: []
    },
    "method_cards.json": {
      ...envelope,
      cards: [
        {
          method_id: PIPELINE_PACKAGE_NAME,
          title: "Conformal sphere pipeline",
          pipeline_family: PIPELINE_PACKAGE_NAME,
          display_schema_version: PIPELINE_DISPLAY_SCHEMA_VERSION,
          quality_schema_version: PIPELINE_QUALITY_SCHEMA_VERSION,
          coordinate_frame: PIPELINE_COORDINATE_FRAME,
          primary_endpoint: "/api/conformal-sphere?scan_id={scan_id}",
          source_endpoint: "/api/source-mesh?scan_id={scan_id}",
          serves_lazy_artifacts: true
        }
      ]
    },
    "qc_summary.json": {
      ...envelope,
      scan_count: scans.length,
      patient_count: patients.length,
      pair_count: 0,
      demo_scan_count: scans.filter((scan) => scan.is_demo).length,
      source_available_count: scans.filter((scan) => scan.source_available).length,
      scans: scans.map((scan) => ({
        scan_id: scan.scan_id,
        case_id: scan.case_id,
        patient_id: scan.patient_id,
        source_available: scan.source_available,
        is_demo: scan.is_demo,
        patient_data_status: scan.patient_data_status
      }))
    },
    "peer_distances_lmax64.json": {
      ...envelope,
      lmax: 64,
      metric: "spherical_harmonic_peer_distance",
      scans: scans.map((scan) => scan.scan_id),
      distances: []
    },
    "field_index.json": {
      ...envelope,
      coordinate_frame: PIPELINE_COORDINATE_FRAME,
      fields: matureFieldCards(),
      scans: Object.fromEntries(scans.map((scan) => [scan.scan_id, {
        scan_id: scan.scan_id,
        case_id: scan.case_id,
        field_source_url: scan.conformal_sphere_url,
        source_uri: scan.source_uri,
        fields_available_from_artifact: true
      }]))
    },
    "aorta_labels.json": {
      ...envelope,
      row_count: labeledScans.length,
      rows: labeledScans.map((scan) => ({
        scan_key: `${scan.patient_id}_${scan.scan_number ?? 1}`.toUpperCase(),
        scan_id: scan.scan_id,
        patient_id: scan.patient_id,
        label: Number.isFinite(Number(scan.metrics?.label)) ? Number(scan.metrics.label) : null,
        label_name: scan.label ?? null,
        group: scan.group,
        is_demo: scan.is_demo,
        patient_data_status: scan.patient_data_status
      })),
      labels: labeledScans.map((scan) => ({
        scan_id: scan.scan_id,
        patient_id: scan.patient_id,
        label: scan.label,
        group: scan.group,
        is_demo: scan.is_demo,
        patient_data_status: scan.patient_data_status
      }))
    },
    "aorta_patient_catalog.json": {
      ...envelope,
      patients,
      scans
    },
    "aorta_similarity_index.json": {
      ...envelope,
      scans: scans.map((scan) => scan.scan_id),
      pairs: [],
      neighbors: []
    }
  };
}

function matureScanRow(item, bundled) {
  const scanId = scanIdForCase(item);
  const caseId = item.case_id;
  const metadata = item.metadata && typeof item.metadata === "object" ? item.metadata : {};
  const explicitPatientId = stringOrNull(item.patient_id) ?? stringOrNull(metadata.patient_id);
  const patientId = explicitPatientId ?? caseId;
  const sourceAvailable = Boolean(item.source?.path || item.source?.display_mesh_path || item.mesh_display_path);
  const isDemo = isDemoCase(item);
  const encodedScanId = encodeURIComponent(scanId);
  const declaredRole = stringOrNull(item.data_role) ?? stringOrNull(metadata.data_role);
  const inferredType = declaredRole?.includes("synthetic") ? declaredRole : "real_ct";
  const scanType = isDemo ? "demo_no_patient_data"
    : stringOrNull(item.scan_type) ?? stringOrNull(metadata.scan_type) ?? inferredType;
  const dataRole = declaredRole ?? scanType;
  const scanNumber = Number.isFinite(Number(item.scan_number ?? metadata.scan_number))
    ? Number(item.scan_number ?? metadata.scan_number)
    : 1;
  const displayMeshPath = publicClientPath(item.mesh_display_path ?? item.source?.display_mesh_path);
  const sourceSentinel = sourceAvailable ? `aorta-source://${encodedScanId}` : null;
  const meshStatus = bundled ? "synthetic_fixture" : displayMeshPath ? "real_display_mesh" : sourceAvailable ? "source_mesh_only" : "missing_source";
  const sphereUrl = `/api/conformal-sphere?scan_id=${encodedScanId}`;
  const sphere = {
    status: bundled ? "synthetic_fixture" : sourceAvailable ? "not_generated" : "missing_source",
    path: bundled ? sphereUrl : null,
    schema_version: bundled ? SPHERE_SCHEMA_VERSION : null,
    quality_schema_version: bundled ? "aorta-dashboard.sphere-quality.public.v1" : null,
    pipeline_family: bundled ? "synthetic_demo_fixture" : PIPELINE_PACKAGE_NAME,
    coordinate_frame: bundled ? "synthetic_unit_sphere" : PIPELINE_COORDINATE_FRAME,
    field_names: bundled ? DEMO_FIELDS : PACKAGE_FIELD_NAMES,
    failure_reason: sourceAvailable ? null : "No source mesh is available for lazy canonicalization."
  };

  return {
    scan_id: scanId,
    case_id: caseId,
    patient_id: patientId,
    source_dataset: MATURE_SOURCE_DATASET_KEY,
    scan_type: scanType,
    data_role: dataRole,
    scan_number: scanNumber,
    history_order: Number.isFinite(Number(item.history_order ?? metadata.history_order))
      ? Number(item.history_order ?? metadata.history_order)
      : scanNumber,
    fea_frame: Number.isFinite(Number(item.fea_frame ?? metadata.fea_frame)) ? Number(item.fea_frame ?? metadata.fea_frame) : null,
    pathology_status: item.pathology_status ?? metadata.pathology_status ?? null,
    label: item.label ?? scanId,
    group: item.group ?? metadata.group ?? null,
    cohort: item.cohort ?? metadata.cohort ?? item.group ?? null,
    source_uri: sourceSentinel,
    sphere_source_path: sourceSentinel,
    mesh_path: sourceSentinel,
    source_available: sourceAvailable,
    source_kind: item.source?.kind ?? null,
    source_filename: item.source?.filename ?? null,
    mesh_display_path: displayMeshPath,
    mesh_display_status: meshStatus,
    sphere_display_path: sphere.path,
    sphere_display_status: sphere.status,
    display_derivative_status: displayMeshPath ? "display_mesh_ready" : sourceAvailable ? "source_mesh_only" : "missing_source",
    source_mesh_url: `/api/source-mesh?scan_id=${encodedScanId}`,
    conformal_sphere_url: sphereUrl,
    sphere_url: sphereUrl,
    pipeline_family: sphere.pipeline_family,
    sphere_pipeline_family: sphere.pipeline_family,
    sphere_schema_version: sphere.schema_version,
    sphere_quality_schema_version: sphere.quality_schema_version,
    sphere_coordinate_frame: sphere.coordinate_frame,
    display_schema_version: sphere.schema_version ?? PIPELINE_DISPLAY_SCHEMA_VERSION,
    quality_schema_version: sphere.quality_schema_version ?? PIPELINE_QUALITY_SCHEMA_VERSION,
    coordinate_frame: sphere.coordinate_frame,
    field_names: sphere.field_names,
    sphere_field_names: sphere.field_names,
    artifact_status: {
      source: {
        status: sourceAvailable ? "source_mesh_ready" : "missing_source",
        path: sourceSentinel,
        failure_reason: sourceAvailable ? null : "No source STL or display mesh is available for this row."
      },
      display_mesh: {
        status: meshStatus,
        path: displayMeshPath,
        failure_reason: sourceAvailable ? null : "No source STL or display mesh is available for this row."
      },
      sphere
    },
    ...(isDemo && { synthetic_context: true, comparability_universes: [] }),
    is_demo: isDemo,
    demo_no_patient_data: isDemo,
    patient_data_status: isDemo
      ? "demo_no_patient_data"
      : explicitPatientId ? "manifest_patient_id" : "case_id_fallback",
    metrics: sanitizeCatalogValue(item.metrics ?? {}),
    metadata: sanitizeCatalogValue(selectCatalogMetadata(metadata))
  };
}

function maturePatientRows(scans) {
  const byPatient = new Map();
  for (const scan of scans) {
    if (!byPatient.has(scan.patient_id)) {
      byPatient.set(scan.patient_id, {
        patient_id: scan.patient_id,
        scan_ids: [],
        scan_count: 0,
        real_scan_count: 0,
        fea_frame_count: 0,
        fea_display_count: 0,
        pathology_status: scan.pathology_status ?? (scan.is_demo ? "demo/no patient data" : "unlabeled"),
        external_labels: [],
        external_label_summary: scan.is_demo ? "demo/no patient data" : "unlabeled",
        is_demo: true,
        patient_data_status: scan.patient_data_status
      });
    }
    const patient = byPatient.get(scan.patient_id);
    patient.scan_ids.push(scan.scan_id);
    patient.scan_count += 1;
    if (scan.scan_type === "real_ct") patient.real_scan_count += 1;
    if (scan.scan_type === "fea_synthetic") patient.fea_frame_count += 1;
    if ((!patient.pathology_status || patient.pathology_status === "unlabeled") && scan.pathology_status) {
      patient.pathology_status = scan.pathology_status;
    }
    patient.is_demo = patient.is_demo && scan.is_demo;
    if (patient.patient_data_status !== "manifest_patient_id" && scan.patient_data_status === "manifest_patient_id") {
      patient.patient_data_status = scan.patient_data_status;
    }
  }
  return [...byPatient.values()];
}

function matureFieldCards() {
  return [
    { field_id: "radius", label: "Radius", source: "artifact.fields.radius" },
    { field_id: "forward_jacobian", label: "Area ratio", source: "artifact.fields.forward_jacobian" },
    { field_id: "inverse_density", label: "Density ratio", source: "artifact.fields.inverse_density" },
    { field_id: "conformal_factor", label: "Log length scale", source: "artifact.fields.conformal_factor" },
    { field_id: "mean_curvature", label: "Curvature magnitude", source: "artifact.fields.mean_curvature" }
  ];
}

function selectCatalogMetadata(metadata) {
  const allowed = {};
  for (const key of ["data_role", "privacy_note", "generated_surface", "cohort", "group", "patient_id"]) {
    if (metadata[key] !== undefined) allowed[key] = metadata[key];
  }
  return allowed;
}

function sanitizeCatalogValue(value) {
  if (Array.isArray(value)) {
    return value.map(sanitizeCatalogValue).filter((entry) => entry !== undefined);
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value)
      .filter(([key]) => !isPathLikeKey(key))
      .map(([key, entry]) => [key, sanitizeCatalogValue(entry)])
      .filter(([, entry]) => entry !== undefined));
  }
  if (typeof value === "string" && isLocalPathLike(value)) {
    return undefined;
  }
  return value;
}

function isPathLikeKey(key) {
  return /(^|_)(path|paths|file_path|cache_path|mesh_path|source_path|artifact_path)$/i.test(key);
}

function isLocalPathLike(value) {
  return value.startsWith("/") || /^[A-Za-z]:[\\/]/.test(value) || value.includes(`${sep}Users${sep}`);
}

function sanitizeSource(source) {
  if (!source) {
    return { available: false };
  }
  return {
    kind: source.kind ?? (source.path ? "local_stl" : "unknown"),
    filename: source.filename ?? (source.path ? basename(source.path) : undefined),
    display_mesh_path: publicClientPath(source.display_mesh_path),
    available: Boolean(source.path || source.display_mesh_path)
  };
}

function publicClientPath(path) {
  return typeof path === "string" && (path.startsWith("/demo/") || path.startsWith("/api/display-mesh?scan_id=")) ? path : null;
}

function validateManifest(manifest, manifestPath) {
  if (manifest?.schema_version !== MANIFEST_SCHEMA_VERSION) {
    throw new HttpError(422, "invalid_manifest_schema", `${manifestPath} is not an ${MANIFEST_SCHEMA_VERSION} manifest.`);
  }
  if (!Array.isArray(manifest.cases)) {
    throw new HttpError(422, "invalid_manifest_cases", `${manifestPath} must contain a cases array.`);
  }
  const ids = new Set();
  const scans = new Set();
  for (const item of manifest.cases) {
    if (!item?.case_id || typeof item.case_id !== "string") {
      throw new HttpError(422, "invalid_case_id", "Every case must have a string case_id.");
    }
    if (ids.has(item.case_id)) {
      throw new HttpError(422, "duplicate_case_id", `Duplicate case_id ${item.case_id}.`);
    }
    ids.add(item.case_id);
    const scan = scanIdForCase(item);
    if (scans.has(scan)) {
      throw new HttpError(422, "duplicate_scan_id", "Each scan_id must identify one case.");
    }
    scans.add(scan);
  }
}

function getCase(manifest, caseId) {
  const item = manifest.cases.find((candidate) => candidate.case_id === caseId);
  if (!item) {
    throw new HttpError(404, "case_not_found", `No manifest case exists for ${caseId}.`, { case_id: caseId });
  }
  return item;
}

async function requestedCase(url, env) {
  const context = await loadDatasetManifest({ env });
  const { item, caseId, scanId } = getRequestedCase(context.manifest, url);
  return { context, item, caseId, scanId };
}

/**
 * Resolve case_id or scan_id, requiring agreement when both are supplied.
 * scan_id defaults to a case's case_id when no scan label is declared.
 * @param {Object} manifest Validated manifest with cases.
 * @param {URL} url Parsed request URL.
 * @returns {Object} Existing item plus its canonical caseId and scanId.
 * @throws {HttpError} Status 400 for absent IDs or 404 for an unknown identity.
 */
export function getRequestedCase(manifest, url) {
  const caseId = url.searchParams.get("case_id");
  const scanId = url.searchParams.get("scan_id");
  if (caseId) {
    const item = getCase(manifest, caseId);
    if (scanId && scanIdForCase(item) !== scanId) throw identityMismatch();
    return { item, caseId: item.case_id, scanId: scanIdForCase(item) };
  }
  if (scanId) {
    const item = getCaseByScanId(manifest, scanId);
    return { item, caseId: item.case_id, scanId: scanIdForCase(item) };
  }
  throw new HttpError(400, "missing_case_or_scan_id", "Missing required case_id or scan_id query parameter.");
}

function getCaseByScanId(manifest, scanId) {
  const item = manifest.cases.find((candidate) => scanIdForCase(candidate) === scanId);
  if (!item) {
    throw new HttpError(404, "scan_not_found", `No manifest scan exists for ${scanId}.`, { scan_id: scanId });
  }
  return item;
}

function scanIdForCase(item) {
  return stringOrNull(item.scan_id) ?? item.case_id;
}

function stringOrNull(value) {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function isDemoCase(item) {
  const role = String(item.data_role ?? item.metadata?.data_role ?? "");
  return item.source?.kind === "synthetic_fixture"
    || item.scan_type === "demo_no_patient_data"
    || role.includes("demo_no_patient") || role === "synthetic_demo";
}

function resolveSourcePath(item, manifestDir) {
  const source = item.source ?? {};
  if (!source.path) return null;
  return isAbsolute(source.path)
    ? resolve(source.path)
    : resolve(manifestDir, source.path);
}

async function readDisplayMeshForCase(item, manifestDir) {
  const displayPath = item.source?.display_mesh_path
    ?? (String(item.mesh_display_path ?? "").startsWith("/api/") ? null : item.mesh_display_path);
  if (!displayPath) return null;
  const filePath = resolveManifestDataPath(displayPath, manifestDir);
  if (!filePath) return null;
  return JSON.parse(await readFile(filePath, "utf8"));
}

/**
 * Resolve a trusted local manifest path without reading or confining it.
 * API paths and absent/nonstring input return null. Demo paths resolve under
 * public; absolute paths remain absolute and other paths use manifestDir. This
 * helper performs no existence, authorization or directory-containment check.
 * @param {*} path Manifest path value.
 * @param {string} manifestDir Base for relative dataset paths.
 * @returns {string|null} Resolved filesystem path or the API/absent sentinel.
 */
export function resolveManifestDataPath(path, manifestDir) {
  if (!path || typeof path !== "string") return null;
  if (path.startsWith("/api/")) return null;
  if (path.startsWith("/demo/")) {
    return resolve(DASHBOARD_ROOT, "public", path.slice(1));
  }
  return isAbsolute(path) ? resolve(path) : resolve(manifestDir, path);
}

/**
 * Resolve an external cache path and reject lexical placement inside the repo.
 * No directory is created and no symlinks are resolved. Provision an actual
 * external directory; lexical separation alone is not a filesystem sandbox.
 * @param {Object} [env=process.env] Optional cache override.
 * @param {string} [dashboardRoot] Repository used for the containment comparison.
 * @returns {string} Absolute cache path.
 * @throws {Error} The resolved spelling lies within the dashboard root.
 */
export function resolveCacheRoot(env = process.env, dashboardRoot = DASHBOARD_ROOT) {
  const cacheRoot = resolve(env.AORTA_DASHBOARD_CACHE || DEFAULT_CACHE_ROOT);
  if (isPathInside(cacheRoot, dashboardRoot)) {
    throw new Error("AORTA_DASHBOARD_CACHE must be outside the dashboard repository.");
  }
  return cacheRoot;
}

function isPathInside(child, parent) {
  const rel = relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !rel.startsWith(`${sep}..`) && !isAbsolute(rel));
}

/** Build the explicitly configured display adapter invocation for a cached case. */
export function buildConformalSphereCommand({ sourcePath, outputPath, outputDir = null, caseId, env = process.env }) {
  return buildDisplayAdapterCommand({ sourcePath, outputPath,
    outputDir: outputDir || defaultPipelineOutputDir(outputPath), caseId, env });
}

async function runConformalSphereCli(job, invocation = buildConformalSphereCommand(job)) {
  const { outputPath, env, cacheRoot, sourceSha = null } = job;
  const outputDir = defaultPipelineOutputDir(outputPath);
  const { command, args } = invocation;
  await mkdir(dirname(outputPath), { recursive: true });
  await mkdir(outputDir, { recursive: true });
  const result = await new Promise((resolveRun, rejectRun) => {
    const child = spawn(command, args, {
      cwd: cacheRoot,
      env,
      stdio: ["ignore", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    child.on("error", (error) => {
      rejectRun(new HttpError(
        422,
        "conformal_sphere_package_missing",
        `Unable to start the ${PIPELINE_PACKAGE_NAME} command "${command}". Install the package in the current environment or set CONFORMAL_SPHERE_PYTHON to a Python executable that can import ${PIPELINE_MODULE}.`,
        { command, cause: error.code ?? error.message }
      ));
    });
    child.on("close", (code) => {
      if (code === 0) {
        resolveRun({ stdout, stderr });
      } else {
        rejectRun(new HttpError(422, "conformal_sphere_cli_failed", `Conformal sphere command failed with code ${code}.`, {
          stderr: stderr.slice(-2000),
          stdout: stdout.slice(-2000)
        }));
      }
    });
  });
  await materializeDashboardSphereArtifact({ outputPath, outputDir, sourceSha });
  return result;
}

function defaultPipelineOutputDir(outputPath) {
  return join(dirname(outputPath), "pipeline-runs", basename(outputPath, ".json"));
}

async function materializeDashboardSphereArtifact({ outputPath, outputDir, sourceSha = null }) {
  if (await readableFile(outputPath)) {
    return;
  }
  const sphereDisplayPath = join(outputDir, "sphere_display.json");
  if (!await readableFile(sphereDisplayPath)) {
    throw new HttpError(
      422,
      "conformal_sphere_artifact_missing",
      "The conformal sphere command completed but did not write sphere_display.json."
    );
  }
  const artifact = sanitizeArtifact(JSON.parse(await readFile(sphereDisplayPath, "utf8")));
  if (sourceSha) {
    checkSourceDigests(sourceSha, artifact.source_sha256, artifact.source_mesh_display?.source_sha256);
    artifact.source_sha256 = sourceSha;
    artifact.sha256 = artifact.sha256 ?? sourceSha;
    if (artifact.source_mesh_display && typeof artifact.source_mesh_display === "object") {
      artifact.source_mesh_display.source_sha256 = sourceSha;
      artifact.source_mesh_display.sha256 = artifact.source_mesh_display.sha256 ?? sourceSha;
    }
  }
  const qualityReport = sanitizeArtifact(await readOptionalJson(join(outputDir, "quality_report.json")));
  if (qualityReport && typeof qualityReport === "object" && !Array.isArray(qualityReport)) {
    const displayQuality = artifact.quality && typeof artifact.quality === "object" && !Array.isArray(artifact.quality)
      ? artifact.quality
      : {};
    artifact.quality = { ...qualityReport, ...displayQuality };
    artifact.pipeline_quality = qualityReport;
    if (!artifact.quality_schema_version && qualityReport.schema_version) {
      artifact.quality_schema_version = qualityReport.schema_version;
    }
    artifact.metadata = artifact.metadata && typeof artifact.metadata === "object" && !Array.isArray(artifact.metadata)
      ? artifact.metadata
      : {};
    const parameterization = qualityReport.parameterization;
    if (parameterization && typeof parameterization === "object") {
      artifact.metadata.parameterization_method = parameterization.method ?? null;
      artifact.metadata.parameterization_reason = parameterization.fallback_reason ?? null;
    }
  }
  await writeFile(outputPath, `${JSON.stringify(artifact, null, 2)}\n`);
}

function generationFingerprint({ sourceSha, env, caseId, scanId, sourcePath }) {
  return sha256Text(JSON.stringify({
    caseId, scanId, sourcePath, interpreter: env.CONFORMAL_SPHERE_PYTHON ?? null,
    source_sha: sourceSha,
    dashboard_schema: SPHERE_SCHEMA_VERSION,
    dashboard_materializer: DASHBOARD_MATERIALIZER_VERSION,
    pipeline_package: PIPELINE_PACKAGE_NAME,
    pipeline_display_schema: PIPELINE_DISPLAY_SCHEMA_VERSION,
    command: env.CONFORMAL_SPHERE_PATH || env.CONFORMAL_SPHERE_COMMAND || PIPELINE_CONSOLE_SCRIPT,
    args: env.CONFORMAL_SPHERE_ARGS || null,
    config: env.CONFORMAL_SPHERE_CONFIG || null,
    parameterizer: env.CONFORMAL_SPHERE_PARAMETERIZER || null,
    lmax: env.CONFORMAL_SPHERE_LMAX || null,
    nlat: env.CONFORMAL_SPHERE_NLAT || null,
    nlon: env.CONFORMAL_SPHERE_NLON || null
  }));
}

function pipelineCommandSummary(env = process.env) {
  if (env.CONFORMAL_SPHERE_PYTHON) {
    return env.CONFORMAL_SPHERE_PATH
      ? `${env.CONFORMAL_SPHERE_PYTHON} ${env.CONFORMAL_SPHERE_PATH}`
      : `${env.CONFORMAL_SPHERE_PYTHON} -m ${PIPELINE_MODULE}`;
  }
  return env.CONFORMAL_SPHERE_PATH || env.CONFORMAL_SPHERE_COMMAND || PIPELINE_CONSOLE_SCRIPT;
}

function sha256Text(value) {
  return createHash("sha256").update(value).digest("hex");
}

/**
 * Serialize an already validated indexed display mesh as ASCII STL.
 * Preserve coordinate units and triangle order; compute normals from each face.
 * The caller must validate flat XYZ arrays and indices first. Degenerate faces
 * produce a zero normal rather than a repaired triangle. No file is written.
 * @param {Object} mesh Indexed mesh with flat vertices and faces arrays.
 * @param {string} [name="mesh.stl"] Name sanitized for the solid label.
 * @returns {string} STL text with a trailing newline.
 */
export function displayMeshToAsciiStl(mesh, name = "mesh.stl") {
  const lines = [`solid ${safeStlName(name)}`];
  for (let index = 0; index < mesh.faces.length; index += 3) {
    const ia = mesh.faces[index] * 3;
    const ib = mesh.faces[index + 1] * 3;
    const ic = mesh.faces[index + 2] * 3;
    const a = mesh.vertices.slice(ia, ia + 3);
    const b = mesh.vertices.slice(ib, ib + 3);
    const c = mesh.vertices.slice(ic, ic + 3);
    const normal = triangleNormal(a, b, c);
    lines.push(
      `  facet normal ${normal.join(" ")}`,
      "    outer loop",
      `      vertex ${a.join(" ")}`,
      `      vertex ${b.join(" ")}`,
      `      vertex ${c.join(" ")}`,
      "    endloop",
      "  endfacet"
    );
  }
  lines.push(`endsolid ${safeStlName(name)}`, "");
  return lines.join("\n");
}

function triangleNormal(a, b, c) {
  const ux = b[0] - a[0];
  const uy = b[1] - a[1];
  const uz = b[2] - a[2];
  const vx = c[0] - a[0];
  const vy = c[1] - a[1];
  const vz = c[2] - a[2];
  const normal = [
    uy * vz - uz * vy,
    uz * vx - ux * vz,
    ux * vy - uy * vx
  ];
  const length = Math.hypot(...normal) || 1;
  return normal.map((value) => Number((value / length).toFixed(8)));
}

function identityMismatch() {
  return new HttpError(422, "scan_identity_mismatch",
    "The requested scan, display and source mesh must describe the same input.");
}

function checkSourceDigests(...values) {
  const claims = values.filter(value => value != null);
  if (claims.some(value => typeof value !== "string" || !/^[a-f0-9]{64}$/i.test(value))
      || new Set(claims.map(value => value.toLowerCase())).size > 1) throw identityMismatch();
}

function verifyDisplayIdentity(artifact, { caseId, scanId, sourcePath, sourceSha }) {
  // The archived Python exporter used the original file stem as its case ID.
  const stem = sourcePath && basename(sourcePath, extname(sourcePath));
  const records = [artifact, artifact.metadata, artifact._dashboard, artifact.source_mesh_display].filter(Boolean);
  for (const record of records) {
    if (caseId && record.case_id != null && record.case_id !== caseId && record.case_id !== stem) {
      throw identityMismatch();
    }
    if (scanId && record.scan_id != null && record.scan_id !== scanId) throw identityMismatch();
  }
  checkSourceDigests(sourceSha, ...records.map(record => record.source_sha256));
}

/**
 * Clone and normalize an archived display artifact for dashboard consumption.
 * Remove selected local source paths, fill absent display metadata/bounds and
 * compute field summaries. Reject conflicting scan or source identities. This operation
 * adds no missing physical field and proves neither coordinate-frame correctness
 * nor compatibility of current map output with the archived display schema.
 * @param {*} artifact Parsed display payload; nonobjects pass through.
 * @param {Object} [options] Catalog caseId, scanId and optional sourcePath and sourceSha.
 * @returns {*} Independent adapted object, or the unchanged primitive input.
 */
export function adaptConformalSphereArtifact(artifact, { caseId, scanId = caseId, sourcePath, sourceSha } = {}) {
  const clone = sanitizeArtifact(artifact);
  if (!clone || typeof clone !== "object") return clone;

  verifyDisplayIdentity(clone, { caseId, scanId, sourcePath, sourceSha });
  if (!clone.quality_schema_version) clone.quality_schema_version = PIPELINE_QUALITY_SCHEMA_VERSION;
  if (!clone.pipeline_family) clone.pipeline_family = PIPELINE_PACKAGE_NAME;
  if (!clone.coordinate_frame) clone.coordinate_frame = PIPELINE_COORDINATE_FRAME;
  if (caseId) clone.case_id = caseId;
  if (scanId && !clone.scan_id) clone.scan_id = scanId;

  if (!clone.metadata || typeof clone.metadata !== "object" || Array.isArray(clone.metadata)) {
    clone.metadata = {};
  }
  if (caseId) clone.metadata.case_id = caseId;
  if (scanId && !clone.metadata.scan_id) clone.metadata.scan_id = scanId;

  if (!clone.bounds) {
    const bounds = boundsForCoordinateArray(clone.vertices ?? clone.points ?? clone.positions);
    if (bounds) clone.bounds = bounds;
  }

  const computedFieldStats = fieldStatsForArtifactFields(clone.fields);
  if (Object.keys(computedFieldStats).length > 0) {
    clone.field_stats = {
      ...computedFieldStats,
      ...(clone.field_stats && typeof clone.field_stats === "object" ? clone.field_stats : {})
    };
    if (!Array.isArray(clone.field_names)) {
      clone.field_names = Object.keys(computedFieldStats);
    }
  }

  if (!clone.quality || typeof clone.quality !== "object" || Array.isArray(clone.quality)) {
    clone.quality = {};
  }
  if (
    Number.isFinite(clone.quality.mobius_centroid_norm) &&
    !Number.isFinite(clone.quality.mobius_center_of_mass_norm)
  ) {
    clone.quality.mobius_center_of_mass_norm = clone.quality.mobius_centroid_norm;
  }

  return clone;
}

function sanitizeArtifact(artifact) {
  if (!artifact || typeof artifact !== "object") return artifact;
  const clone = structuredClone(artifact);
  for (const key of ["source_path", ["source", "mesh", "path"].join("_"), "mesh_path"]) {
    delete clone[key];
  }
  if (clone.source && typeof clone.source === "object") {
    delete clone.source.path;
  }
  return clone;
}

function boundsForCoordinateArray(values) {
  const coordinates = coordinateTriples(values);
  if (!coordinates.length) return null;
  const bounds = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
  for (const point of coordinates) {
    for (let axis = 0; axis < 3; axis += 1) {
      bounds.min[axis] = Math.min(bounds.min[axis], point[axis]);
      bounds.max[axis] = Math.max(bounds.max[axis], point[axis]);
    }
  }
  return {
    min: bounds.min.map(roundNumber),
    max: bounds.max.map(roundNumber)
  };
}

function coordinateTriples(values) {
  if (!Array.isArray(values)) return [];
  if (Array.isArray(values[0])) {
    return values
      .filter((point) => point.length >= 3 && point.slice(0, 3).every(Number.isFinite))
      .map((point) => point.slice(0, 3));
  }
  const triples = [];
  for (let index = 0; index + 2 < values.length; index += 3) {
    const point = values.slice(index, index + 3);
    if (point.every(Number.isFinite)) triples.push(point);
  }
  return triples;
}

function fieldStatsForArtifactFields(fields) {
  if (!fields || typeof fields !== "object") return {};
  const entries = Array.isArray(fields)
    ? fields.map((field) => [field?.name ?? field?.field_name ?? field?.id, field?.values ?? field?.data])
    : Object.entries(fields);
  return Object.fromEntries(entries
    .map(([key, values]) => [key, statsForNumericValues(values)])
    .filter(([key, stats]) => typeof key === "string" && stats));
}

function statsForNumericValues(values) {
  const sorted = flattenNumericValues(values).filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const sum = sorted.reduce((total, value) => total + value, 0);
  return {
    min: roundNumber(sorted[0]),
    p02: roundNumber(quantileSorted(sorted, 0.02)),
    p50: roundNumber(quantileSorted(sorted, 0.5)),
    p98: roundNumber(quantileSorted(sorted, 0.98)),
    max: roundNumber(sorted.at(-1)),
    mean: roundNumber(sum / sorted.length),
    count: sorted.length,
    finite_count: sorted.length
  };
}

function flattenNumericValues(values) {
  if (!Array.isArray(values)) return [];
  return values.flat(Number.POSITIVE_INFINITY).filter((value) => typeof value === "number");
}

function quantileSorted(sorted, q) {
  const index = Math.min(sorted.length - 1, Math.max(0, q * (sorted.length - 1)));
  const low = Math.floor(index);
  const high = Math.ceil(index);
  const t = index - low;
  return sorted[low] * (1 - t) + sorted[high] * t;
}

function roundNumber(value) {
  return Number(value.toFixed(8));
}

function attachDashboardMetadata(artifact, { caseId, scanId = caseId, cacheStatus, artifactPath }) {
  return {
    ...artifact,
    _dashboard: {
      case_id: caseId,
      scan_id: scanId,
      cache_status: cacheStatus,
      artifact_path: publicOrRelativePath(artifactPath)
    }
  };
}

async function serveStatic(pathname, response) {
  const target = await staticPath(pathname);
  if (!target) {
    throw new HttpError(403, "static_path_forbidden", "This file is outside the preview.");
  }
  const targetStat = await fileStat(target, "not_found");
  response.writeHead(200, {
    "content-type": MIME_TYPES.get(extname(target).toLowerCase()) || "application/octet-stream",
    "content-length": String(targetStat.size),
    "cache-control": "no-cache"
  });
  createReadStream(target).pipe(response);
}

const PREVIEW_FILES = new Set([
  "/index.html", "/src/main.js", "/src/styles.css",
  "/src/lib/aorta-dashboard/analysis.js", "/src/lib/aorta-dashboard/stl.js"
]);

async function staticPath(pathname) {
  const path = pathname === "/" ? "/index.html" : pathname;
  const demo = path === "/demo/dataset-manifest.json"
    || /^\/demo\/(display-meshes|spheres)\/demo-aorta-00[123]\.json$/.test(path);
  if (!demo && !PREVIEW_FILES.has(path)) return null;
  const root = await realpath(DASHBOARD_ROOT);
  const target = join(root, demo ? "public" : "", path.slice(1));
  try {
    return await realpath(target) === target ? target : null;
  } catch {
    throw new HttpError(404, "not_found", "Requested file was not found.");
  }
}

async function fileStat(path, errorCode, details = {}) {
  try {
    const result = await stat(path);
    if (!result.isFile()) {
      throw new Error("not a file");
    }
    return result;
  } catch {
    throw new HttpError(404, errorCode, "Requested file was not found.", details);
  }
}

async function readableFile(path) {
  try {
    const result = await stat(path);
    return result.isFile();
  } catch {
    return false;
  }
}

function sendJson(response, status, payload, headers = {}) {
  const body = `${JSON.stringify(payload, null, 2)}\n`;
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": String(Buffer.byteLength(body)),
    "cache-control": "no-cache",
    ...headers
  });
  response.end(body);
}

function readBody(request, limitBytes) {
  return new Promise((resolveBody, rejectBody) => {
    const chunks = [];
    let total = 0;
    request.on("data", (chunk) => {
      total += chunk.byteLength;
      if (total > limitBytes) {
        rejectBody(new HttpError(413, "upload_too_large", `Upload exceeds ${limitBytes} bytes.`));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => resolveBody(Buffer.concat(chunks)));
    request.on("error", rejectBody);
  });
}

async function sha256File(path) {
  const hash = createHash("sha256");
  return new Promise((resolveHash, rejectHash) => {
    const stream = createReadStream(path);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", rejectHash);
    stream.on("end", () => resolveHash(hash.digest("hex")));
  });
}

function requiredCaseId(url) {
  const caseId = url.searchParams.get("case_id");
  if (!caseId) {
    throw new HttpError(400, "missing_case_id", "Missing required case_id query parameter.");
  }
  return caseId;
}

function safeFilename(name) {
  const cleaned = basename(name).replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^_+/, "");
  return cleaned.toLowerCase().endsWith(".stl") ? cleaned : `${cleaned || "upload"}.stl`;
}

function safeCacheKey(value) {
  return String(value).replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 80) || "case";
}

function safeHeaderValue(value) {
  return String(value).replace(/[\r\n"]/g, "_");
}

function safeStlName(value) {
  return basename(value).replace(/[^A-Za-z0-9._-]+/g, "_");
}

function publicOrRelativePath(value) {
  return typeof value === "string" && value.startsWith("/demo/") ? value : null;
}

function portArg(argv) {
  const index = argv.indexOf("--port");
  return index >= 0 ? Number(argv[index + 1]) : null;
}

/**
 * HTTP failure with an explicit status, stable error code and response details.
 * The server serializes message/details to clients. Keep those fields suitable
 * for the local caller; this class does not redact arbitrary private content.
 * @param {number} statusCode HTTP response status.
 * @param {string} errorCode Stable machine-readable category.
 * @param {string} message Human-readable cause.
 * @param {Object} [details={}] Additional response fields.
 */
export class HttpError extends Error {
  constructor(statusCode, errorCode, message, details = {}) {
    super(message);
    this.statusCode = statusCode;
    this.errorCode = errorCode;
    this.details = details;
  }
}

function isMain() {
  return process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
}

if (isMain()) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
