import test from "node:test";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";

import {
  adaptConformalSphereArtifact,
  buildConformalSphereCommand,
  buildMatureStaticCatalogs,
  conformalSphereForCase,
  displayMeshToAsciiStl,
  getRequestedCase,
  loadDatasetManifest,
  makeServer,
  resolveCacheRoot,
  sanitizeManifestForClient,
  splitArgs
} from "../scripts/preview-local-server.mjs";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("manifest sanitization strips local source paths from browser payload", () => {
  const manifest = {
    schema_version: "aorta-dashboard.dataset-manifest.v1",
    dataset: { id: "local", name: "Local" },
    cases: [
      {
        case_id: "case-001",
        label: "Case 001",
        source: {
          kind: "local_stl",
          path: "/tmp/private/case-001.stl",
          filename: "case-001.stl"
        },
        mesh_display_path: "/tmp/private/display.json",
        sphere_display_path: "/demo/spheres/case-001.json"
      }
    ]
  };

  const sanitized = sanitizeManifestForClient(manifest);
  assert.equal(Object.hasOwn(sanitized.cases[0].source, "path"), false);
  assert.equal(sanitized.cases[0].source.filename, "case-001.stl");
  assert.equal(sanitized.cases[0].source.available, true);
  assert.equal(sanitized.cases[0].mesh_display_path, null);
  assert.equal(sanitized.cases[0].sphere_display_path, "/demo/spheres/case-001.json");
});

function archivedTriangle() {
  return {
    schema_version: "canonical-sphere.display.v2",
    display_support: "physical_surface_only",
    virtual_closure_role: "numerical_parameterization_only",
    index_basis: "package_physical_mesh",
    vertices: [0, 0, 1, 1, 0, 0, 0, 1, 0],
    faces: [0, 1, 2],
    field_names: ["radius", "forward_jacobian", "inverse_density", "conformal_factor", "mean_curvature", "physical_mask", "boundary_distance"],
    fields: {
      radius: [1, 2, 3],
      forward_jacobian: [0.8, 1, 1.2],
      inverse_density: [1.25, 1, 0.833333],
      conformal_factor: [-0.1, 0, 0.1],
      mean_curvature: [2, 3, 4],
      physical_mask: [1, 1, 1],
      boundary_distance: [0, 0.5, 1]
    },
    physical_vertex_mask: [true, true, true],
    physical_face_mask: [true],
    interface_face_mask: [false],
    source_mesh_display: {
      schema_version: "canonical-sphere.physical-mesh-display.v1",
      mesh_display_format: "indexed_triangle_json",
      index_basis: "package_physical_mesh",
      vertices: [0, 0, 0, 1, 0, 0, 0, 1, 0],
      faces: [0, 1, 2],
      n_vertices_display: 3,
      n_faces_display: 1,
      bounds: { min: [0, 0, 0], max: [1, 1, 0] }
    },
    quality: { mobius_centroid_norm: 0.0125 }
  };
}

test("manifests reject duplicate effective scan IDs and inconsistent requests", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "dashboard-identity-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const manifestPath = join(root, "manifest.json");
  const cases = [{ case_id: "first" }, { case_id: "second", scan_id: "first" }];
  await writeFile(manifestPath, JSON.stringify({
    schema_version: "aorta-dashboard.dataset-manifest.v1", cases
  }));
  await assert.rejects(loadDatasetManifest({ manifestPath }), { errorCode: "duplicate_scan_id" });
  cases[1].scan_id = "later";
  const query = new URL("http://localhost/?case_id=first&scan_id=later");
  assert.throws(() => getRequestedCase({ cases }, query), { errorCode: "scan_identity_mismatch" });
});

test("role-only demonstration and simulation records are never counted as CT", () => {
  const catalog = buildMatureStaticCatalogs({ cases: [
    { case_id: "geometry", metadata: { data_role: "synthetic_demo" } },
    { case_id: "simulation", data_role: "fea_synthetic" }
  ] })["aorta_patient_catalog.json"];
  assert.deepEqual(catalog.scans.map(scan => scan.scan_type), ["demo_no_patient_data", "fea_synthetic"]);
  assert.deepEqual(catalog.patients.map(patient => patient.real_scan_count), [0, 0]);
  assert.equal(catalog.scans[1].is_demo, false);
});

test("local mesh roots reject duplicate filenames across directories", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "dashboard-local-identity-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const folder of ["one", "two"]) {
    await mkdir(join(root, folder));
    await writeFile(join(root, folder, "scan.stl"), "solid scan\nendsolid scan\n");
  }
  await assert.rejects(loadDatasetManifest({ env: { AORTA_LOCAL_MESH_ROOT: root } }), {
    errorCode: "duplicate_case_id"
  });
});

test("display identity is checked before assigning catalog labels", () => {
  const identity = { caseId: "case", scanId: "scan" };
  for (const artifact of [
    { case_id: "other" }, { scan_id: "other" }, { metadata: { case_id: "other" } },
    { metadata: { scan_id: "other" } }, { _dashboard: { scan_id: "other" } }
  ]) {
    assert.throws(() => adaptConformalSphereArtifact(artifact, identity), { errorCode: "scan_identity_mismatch" });
  }
});

test("archived displays require actual fields and the same mesh indexing", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "dashboard-fields-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const env = { AORTA_DASHBOARD_DATASET: join(root, "dataset.json") };
  const displayPath = join(root, "display.json");
  const item = { case_id: "control", sphere_display_path: displayPath };
  await writeFile(env.AORTA_DASHBOARD_DATASET, JSON.stringify({
    schema_version: "aorta-dashboard.dataset-manifest.v1", cases: [item]
  }));
  const read = async (artifact) => {
    await writeFile(displayPath, JSON.stringify(artifact));
    return conformalSphereForCase(item.case_id, env);
  };
  assert.equal((await read(archivedTriangle())).case_id, item.case_id);
  for (const mutate of [
    a => { delete a.fields.radius; },
    a => a.fields.forward_jacobian.pop(),
    a => { a.fields.conformal_factor[0] = null; },
    a => { a.fields.physical_mask[0] = 0; },
    a => a.field_names.push("missing"),
    a => { a.source_mesh_display.faces = [0, 2, 1]; },
    a => { a.faces[0] = 3; },
    a => { a.physical_face_mask = []; },
    a => { a.interface_vertex_mask = [false]; },
    a => { a.source_mesh_display.n_vertices_display = 8; },
    a => { a.vertices[0] = 2; },
    a => { a.coordinate_frame = "unrelated"; }
  ]) {
    const artifact = archivedTriangle();
    mutate(artifact);
    await assert.rejects(read(artifact), { errorCode: "invalid_conformal_sphere_artifact" });
  }
});

test("a matching source stem can identify an archived mesh but a conflicting digest cannot", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "dashboard-source-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const env = { AORTA_DASHBOARD_DATASET: join(root, "manifest.json") };
  const item = { case_id: "catalog", source: { path: "surface.stl" }, sphere_display_path: "map.json" };
  await writeFile(join(root, "surface.stl"), "source mesh");
  await writeFile(env.AORTA_DASHBOARD_DATASET, JSON.stringify({
    schema_version: "aorta-dashboard.dataset-manifest.v1", cases: [item]
  }));
  const artifact = { ...archivedTriangle(), case_id: "surface" };
  await writeFile(join(root, "map.json"), JSON.stringify(artifact));
  const display = await conformalSphereForCase("catalog", env);
  assert.equal(display.case_id, "catalog");
  assert.equal(display.source_case_id, undefined);
  artifact.source_sha256 = "0".repeat(64);
  await writeFile(join(root, "map.json"), JSON.stringify(artifact));
  await assert.rejects(conformalSphereForCase("catalog", env), { errorCode: "scan_identity_mismatch" });
});

test("scan_id aliases resolve source mesh and conformal sphere endpoints", async () => {
  const tempDir = await mkdtemp(join(tmpdir(), "aorta-dashboard-scan-alias-"));
  const displayMeshPath = join(tempDir, "display-mesh.json");
  const spherePath = join(tempDir, "sphere-display.json");
  const manifestPath = join(tempDir, "dataset-manifest.json");
  const env = { AORTA_DASHBOARD_DATASET: manifestPath };
  const server = makeServer(env);

  try {
    await writeFile(displayMeshPath, `${JSON.stringify({
      vertices: [0, 0, 0, 1, 0, 0, 0, 1, 0],
      faces: [0, 1, 2]
    })}\n`);
    await writeFile(spherePath, `${JSON.stringify(archivedTriangle())}\n`);
    await writeFile(manifestPath, `${JSON.stringify({
      schema_version: "aorta-dashboard.dataset-manifest.v1",
      dataset: { id: "local", name: "Local" },
      cases: [{
        case_id: "case-001",
        scan_id: "scan-001",
        patient_id: "patient-001",
        source: {
          kind: "local_stl",
          filename: "case-001.stl",
          display_mesh_path: displayMeshPath
        },
        sphere_display_path: spherePath
      }]
    })}\n`);

    const baseUrl = await listenForTest(server);
    const meshResponse = await fetch(`${baseUrl}/api/source-mesh?scan_id=scan-001`);
    assert.equal(meshResponse.status, 200);
    assert.equal(meshResponse.headers.get("x-aorta-case-id"), "case-001");
    assert.equal(meshResponse.headers.get("x-aorta-scan-id"), "scan-001");
    assert.match(await meshResponse.text(), /^solid case-001\.stl/);

    const sphereResponse = await fetch(`${baseUrl}/api/conformal-sphere?scan_id=scan-001`);
    assert.equal(sphereResponse.status, 200);
    const sphere = await sphereResponse.json();
    assert.equal(sphere.case_id, "case-001");
    assert.equal(sphere.scan_id, "scan-001");
    assert.equal(sphere.metadata.case_id, "case-001");
    assert.equal(sphere.metadata.scan_id, "scan-001");
    assert.equal(sphere.quality_schema_version, "canonical-sphere.quality.v1");
    assert.equal(sphere.pipeline_family, "sphere-mapping-pipeline");
    assert.equal(sphere.coordinate_frame, "mobius_centered_sh_canonical");
    assert.equal(sphere.display_support, "physical_surface_only");
    assert.equal(sphere.source_mesh_display.index_basis, "package_physical_mesh");
    assert.deepEqual(sphere.bounds, { min: [0, 0, 0], max: [1, 1, 1] });
    assert.equal(sphere.field_stats.radius.min, 1);
    assert.equal(sphere.quality.mobius_center_of_mass_norm, 0.0125);
    assert.equal(sphere._dashboard.artifact_path, null);
  } finally {
    await closeServer(server);
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("stale v1 sphere artifacts regenerate when a source display mesh is available", async () => {
  const tempDir = await mkdtemp(join(tmpdir(), "aorta-dashboard-stale-sphere-"));
  const displayMeshPath = join(tempDir, "display-mesh.json");
  const staleSpherePath = join(tempDir, "sphere-display-v1.json");
  const manifestPath = join(tempDir, "dataset-manifest.json");
  const fakePipelinePath = join(tempDir, "fake-pipeline.mjs");
  const env = {
    AORTA_DASHBOARD_DATASET: manifestPath,
    AORTA_DASHBOARD_CACHE: join(tempDir, "cache"),
    CONFORMAL_SPHERE_PYTHON: process.execPath,
    CONFORMAL_SPHERE_PATH: fakePipelinePath,
    CONFORMAL_SPHERE_ARGS: "--out {out_dir}"
  };
  const server = makeServer(env);

  try {
    const mesh = {
      vertices: [0, 0, 0, 1, 0, 0, 0, 1, 0],
      faces: [0, 1, 2],
      bounds: { min: [0, 0, 0], max: [1, 1, 0] }
    };
    await writeFile(displayMeshPath, `${JSON.stringify(mesh)}\n`);
    await writeFile(staleSpherePath, `${JSON.stringify({
      schema_version: "canonical-sphere.display.v1",
      vertices: mesh.vertices,
      faces: mesh.faces,
      fields: { log_conformal_factor: [0, 0, 0] }
    })}\n`);
    await writeFile(fakePipelinePath, `
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const outDir = process.argv[process.argv.indexOf("--out") + 1];
mkdirSync(outDir, { recursive: true });
const artifact = {
  schema_version: "canonical-sphere.display.v2",
  display_support: "physical_surface_only",
  virtual_closure_role: "numerical_parameterization_only",
  coordinate_frame: "mobius_centered_sh_canonical",
  index_basis: "package_physical_mesh",
  vertices: [0, 0, 1, 1, 0, 0, 0, 1, 0],
  faces: [0, 1, 2],
  n_vertices_display: 3,
  n_faces_display: 1,
  bounds: { min: [0, 0, 0], max: [1, 1, 1] },
  field_names: ["radius", "forward_jacobian", "inverse_density", "conformal_factor", "mean_curvature", "physical_mask"],
  fields: {
    radius: [1, 1.1, 1.2],
    forward_jacobian: [0.8, 1, 1.2],
    inverse_density: [1.25, 1, 0.833333],
    conformal_factor: [-0.1, 0, 0.1],
    mean_curvature: [2, 3, 4],
    physical_mask: [1, 1, 1]
  },
  source_mesh_display: {
    schema_version: "canonical-sphere.physical-mesh-display.v1",
    index_basis: "package_physical_mesh",
    vertices: [0, 0, 0, 1, 0, 0, 0, 1, 0],
    faces: [0, 1, 2],
    n_vertices_display: 3,
    n_faces_display: 1,
    bounds: { min: [0, 0, 0], max: [1, 1, 0] }
  }
};
writeFileSync(join(outDir, "sphere_display.json"), JSON.stringify(artifact));
writeFileSync(join(outDir, "quality_report.json"), JSON.stringify({
  schema_version: "canonical-sphere.quality.v1",
  parameterization: { method: "radial", fallback_reason: "requested" }
}));
`);
    await writeFile(manifestPath, `${JSON.stringify({
      schema_version: "aorta-dashboard.dataset-manifest.v1",
      dataset: { id: "local", name: "Local" },
      cases: [{
        case_id: "case-001",
        scan_id: "scan-001",
        source: { kind: "local_stl", filename: "case-001.stl", display_mesh_path: displayMeshPath },
        sphere_display_path: staleSpherePath
      }]
    })}\n`);

    const baseUrl = await listenForTest(server);
    const sphereResponse = await fetch(`${baseUrl}/api/conformal-sphere?scan_id=scan-001`);
    assert.equal(sphereResponse.status, 200);
    const sphere = await sphereResponse.json();
    assert.equal(sphere.schema_version, "canonical-sphere.display.v2");
    assert.equal(sphere.display_support, "physical_surface_only");
    assert.equal(sphere._dashboard.cache_status, "generated");
    assert.equal(Object.hasOwn(sphere, "source_path"), false);
    const second = await conformalSphereForCase("case-001", env);
    assert.equal(second._dashboard.cache_status, "cache_hit");
    const spheres = join(env.AORTA_DASHBOARD_CACHE, "spheres");
    const cached = (await readdir(spheres)).find(name => name.endsWith(".json"));
    const truncated = archivedTriangle();
    truncated.fields.mean_curvature.pop();
    await writeFile(join(spheres, cached), JSON.stringify(truncated));
    await assert.rejects(conformalSphereForCase("case-001", env), {
      errorCode: "invalid_conformal_sphere_artifact"
    });
  } finally {
    await closeServer(server);
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("mature static catalogs are scan-centric and do not expose local paths", async () => {
  const tempDir = await mkdtemp(join(tmpdir(), "aorta-dashboard-catalog-"));
  const manifestPath = join(tempDir, "dataset-manifest.json");
  const env = { AORTA_DASHBOARD_DATASET: manifestPath };
  const server = makeServer(env);

  try {
    await writeFile(manifestPath, `${JSON.stringify({
      schema_version: "aorta-dashboard.dataset-manifest.v1",
      dataset: { id: "local", name: "Local" },
      cases: [{
        case_id: "case-001",
        scan_id: "scan-001",
        label: "Scan 001",
        group: "Study",
        metadata: {
          patient_id: "patient-001",
          data_role: "local_real_data",
          source_path: "/private/source/case-001.stl"
        },
        source: {
          kind: "local_stl",
          path: "/private/source/case-001.stl",
          filename: "case-001.stl"
        },
        sphere_display_path: "/private/spheres/case-001.json"
      }, {
        case_id: "demo-aorta-001",
        label: "Synthetic reference",
        source: { kind: "synthetic_fixture", display_mesh_path: "/demo/display-meshes/demo-aorta-001.json" },
        metadata: { data_role: "synthetic_demo_no_patient_data" }
      }]
    })}\n`);

    const baseUrl = await listenForTest(server);
    const scanResponse = await fetch(`${baseUrl}/static/data/scan_manifest.json`);
    assert.equal(scanResponse.status, 200);
    const scanPayload = await scanResponse.json();
    assert.equal(Array.isArray(scanPayload.scans), true);
    const scan = scanPayload.scans.find((candidate) => candidate.scan_id === "scan-001");
    assert.equal(scan.case_id, "case-001");
    assert.equal(scan.patient_id, "patient-001");
    assert.equal(scan.source_dataset, "aorta-dataset");
    assert.equal(scan.scan_type, "real_ct");
    assert.equal(scan.source_uri, "aorta-source://scan-001");
    assert.equal(scan.sphere_source_path, "aorta-source://scan-001");
    assert.equal(scan.source_mesh_url, "/api/source-mesh?scan_id=scan-001");
    assert.equal(scan.conformal_sphere_url, "/api/conformal-sphere?scan_id=scan-001");
    assert.equal(scan.sphere_display_path, null);
    assert.equal(JSON.stringify(scanPayload).includes("/private/"), false);

    const demoScan = scanPayload.scans.find((candidate) => candidate.scan_id === "demo-aorta-001");
    assert.equal(demoScan.is_demo, true);
    assert.equal(demoScan.patient_data_status, "demo_no_patient_data");

    const patientResponse = await fetch(`${baseUrl}/static/data/patient_manifest.json`);
    assert.equal(patientResponse.status, 200);
    const patientPayload = await patientResponse.json();
    const patient = patientPayload.patients.find((row) => row.patient_id === "patient-001");
    assert.deepEqual(patient.scan_ids, ["scan-001"]);
    assert.equal(patient.real_scan_count, 1);

    const pairResponse = await fetch(`${baseUrl}/static/data/pair_manifest.json`);
    assert.equal(pairResponse.status, 200);
    assert.deepEqual((await pairResponse.json()).pairs, []);

    const cardsResponse = await fetch(`${baseUrl}/static/data/method_cards.json`);
    assert.equal(cardsResponse.status, 200);
    assert.equal((await cardsResponse.json()).cards[0].pipeline_family, "sphere-mapping-pipeline");

    const fieldIndexResponse = await fetch(`${baseUrl}/static/data/field_index.json`);
    assert.equal(fieldIndexResponse.status, 200);
    const fieldIds = (await fieldIndexResponse.json()).fields.map((field) => field.field_id);
    assert.deepEqual(fieldIds, ["radius", "forward_jacobian", "inverse_density", "conformal_factor", "mean_curvature"]);
  } finally {
    await closeServer(server);
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("mature catalog builder uses case_id fallback and source sentinels", () => {
  const catalogs = buildMatureStaticCatalogs({
    schema_version: "aorta-dashboard.dataset-manifest.v1",
    dataset: { id: "demo", name: "Demo" },
    cases: [{
      case_id: "case-001",
      source: { kind: "local_stl", path: "/private/source/case-001.stl" },
      metadata: { cache_path: "/private/cache", note: "visible" }
    }]
  });

  assert.equal(catalogs["scan_manifest.json"].scans[0].scan_id, "case-001");
  assert.equal(catalogs["scan_manifest.json"].scans[0].patient_id, "case-001");
  assert.equal(catalogs["scan_manifest.json"].scans[0].source_uri, "aorta-source://case-001");
  assert.equal(JSON.stringify(catalogs).includes("/private/"), false);
});

test("local mesh root serves mature catalogs and source meshes", async () => {
  const tempDir = await mkdtemp(join(tmpdir(), "aorta-dashboard-local-root-"));
  const meshPath = join(tempDir, "case_001.stl");
  const env = { AORTA_DASHBOARD_DATASET: tempDir };
  const server = makeServer(env);

  try {
    await writeFile(meshPath, [
      "solid case_001",
      "facet normal 0 0 1",
      "outer loop",
      "vertex 0 0 0",
      "vertex 1 0 0",
      "vertex 0 1 0",
      "endloop",
      "endfacet",
      "endsolid case_001",
      ""
    ].join("\n"));

    const baseUrl = await listenForTest(server);
    const scanPayload = await (await fetch(`${baseUrl}/static/data/aorta_patient_catalog.json`)).json();
    const scan = scanPayload.scans[0];
    assert.equal(scan.source_dataset, "aorta-dataset");
    assert.equal(scan.patient_id, "CASE");
    assert.equal(scan.scan_id, "LOCAL_MESH_CASE_001");
    assert.equal(scan.mesh_display_path, null);
    assert.equal(scan.sphere_display_path, null);
    assert.equal(JSON.stringify(scanPayload).includes(tempDir), false);

    const sourceResponse = await fetch(`${baseUrl}/api/source-mesh?scan_id=LOCAL_MESH_CASE_001`);
    assert.equal(sourceResponse.status, 200);
    assert.equal(sourceResponse.headers.get("content-type"), "model/stl");
  } finally {
    await closeServer(server);
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("conformal sphere adapter fills mature display metadata", () => {
  const artifact = adaptConformalSphereArtifact({
    schema_version: "canonical-sphere.display.v2",
    display_support: "physical_surface_only",
    vertices: [[-1, 0, 0], [1, 2, 3]],
    fields: { radius: [2, 4] },
    quality: { mobius_centroid_norm: 0.2 },
    source_path: "/private/input.stl"
  }, { caseId: "case-001", scanId: "scan-001" });

  assert.equal(artifact.case_id, "case-001");
  assert.equal(artifact.scan_id, "scan-001");
  assert.equal(artifact.quality_schema_version, "canonical-sphere.quality.v1");
  assert.equal(artifact.pipeline_family, "sphere-mapping-pipeline");
  assert.equal(artifact.coordinate_frame, "mobius_centered_sh_canonical");
  assert.equal(artifact.display_support, "physical_surface_only");
  assert.deepEqual(artifact.bounds, { min: [-1, 0, 0], max: [1, 2, 3] });
  assert.equal(artifact.field_stats.radius.max, 4);
  assert.equal(artifact.quality.mobius_center_of_mass_norm, 0.2);
  assert.equal(Object.hasOwn(artifact, "source_path"), false);
});

test("cache root refuses repository-local cache directories", () => {
  assert.throws(
    () => resolveCacheRoot({ AORTA_DASHBOARD_CACHE: "/work/dashboard/.cache" }, "/work/dashboard"),
    /outside the dashboard/
  );
  assert.equal(resolveCacheRoot({ AORTA_DASHBOARD_CACHE: "/tmp/aorta-dashboard-cache" }, "/work/dashboard"), "/tmp/aorta-dashboard-cache");
});

function listenForTest(server) {
  return new Promise((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", rejectListen);
      const { port } = server.address();
      resolveListen(`http://127.0.0.1:${port}`);
    });
  });
}

function closeServer(server) {
  if (!server.listening) return Promise.resolve();
  return new Promise((resolveClose, rejectClose) => {
    server.close((error) => {
      if (error) rejectClose(error);
      else resolveClose();
    });
  });
}

test("dataset variable can point to a dataset directory", async () => {
  const tempDir = await mkdtemp(join(tmpdir(), "aorta-dashboard-dataset-"));
  try {
    await writeFile(join(tempDir, "dataset-manifest.json"), `${JSON.stringify({
      schema_version: "aorta-dashboard.dataset-manifest.v1",
      dataset: { id: "local", name: "Local" },
      cases: [{ case_id: "case-001" }]
    })}\n`);
    const context = await loadDatasetManifest({ env: { AORTA_DASHBOARD_DATASET: tempDir } });
    assert.equal(context.manifest.cases[0].case_id, "case-001");
    assert.equal(context.manifestDir, tempDir);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("conformal sphere command uses configured Python wrapper and placeholders", () => {
  const command = buildConformalSphereCommand({
    sourcePath: "/tmp/input.stl",
    outputPath: "/tmp/output.json",
    outputDir: "/tmp/pipeline-run",
    caseId: "case-001",
    env: {
      CONFORMAL_SPHERE_PYTHON: "/opt/venv/bin/python",
      CONFORMAL_SPHERE_PATH: "/opt/bin/sphere-map",
      CONFORMAL_SPHERE_ARGS: "--source {source} --out {out_dir} --json {output} --id {case_id}"
    }
  });

  assert.equal(command.command, "/opt/venv/bin/python");
  assert.deepEqual(command.args, [
    "/opt/bin/sphere-map",
    "--source",
    "/tmp/input.stl",
    "--out",
    "/tmp/pipeline-run",
    "--json",
    "/tmp/output.json",
    "--id",
    "case-001"
  ]);
});

test("default generation rejects the retired package display contract", () => {
  assert.throws(() => buildConformalSphereCommand({
    sourcePath: "/tmp/input.stl", outputPath: "/tmp/output.json", caseId: "case-001", env: {}
  }), /CONFORMAL_SPHERE_ARGS.*display adapter/);
});

test("generation requires an explicit adapter executable as well as arguments", () => {
  assert.throws(() => buildConformalSphereCommand({
    sourcePath: "/tmp/input.stl", outputPath: "/tmp/output.json", caseId: "case-001",
    env: { CONFORMAL_SPHERE_ARGS: "--out {out_dir}" }
  }), /CONFORMAL_SPHERE_COMMAND/);
});

test("explicit standalone display adapter receives its declared arguments", () => {
  const result = buildConformalSphereCommand({
    sourcePath: "/tmp/input.stl", outputPath: "/tmp/output.json", caseId: "case-001",
    env: { CONFORMAL_SPHERE_COMMAND: "surface-display-adapter", CONFORMAL_SPHERE_ARGS: "{source} --json {output}" }
  });
  assert.deepEqual(result, { command: "surface-display-adapter", args: ["/tmp/input.stl", "--json", "/tmp/output.json"] });
});

test("argument splitter preserves quoted values", () => {
  assert.deepEqual(splitArgs("--name 'case one' --flag \"two words\""), ["--name", "case one", "--flag", "two words"]);
});

test("display mesh can be converted to ASCII STL for source endpoint fallback", () => {
  const stl = displayMeshToAsciiStl({
    vertices: [0, 0, 0, 1, 0, 0, 0, 1, 0],
    faces: [0, 1, 2]
  }, "demo.stl");

  assert.match(stl, /^solid demo\.stl/);
  assert.match(stl, /vertex 1 0 0/);
  assert.match(stl, /endsolid demo\.stl/);
});


test("preview serves the interface and bundled examples only", async (t) => {
  const server = makeServer({});
  const base = await listenForTest(server);
  t.after(() => closeServer(server));
  for (const path of [
    "/", "/index.html", "/src/main.js", "/src/styles.css",
    "/src/lib/aorta-dashboard/analysis.js", "/src/lib/aorta-dashboard/stl.js",
    "/demo/dataset-manifest.json", "/demo/display-meshes/demo-aorta-001.json",
    "/demo/spheres/demo-aorta-003.json"
  ]) {
    const response = await fetch(base + path);
    assert.equal(response.status, 200, path);
    await response.arrayBuffer();
  }
  for (const path of ["/README.md", "/package.json", "/scripts/preview-local-server.mjs", "/demo/extra.json"]) {
    const response = await fetch(base + path);
    assert.equal(response.status, 403, path);
    await response.arrayBuffer();
  }
});

test("a configured adapter can read a new upload and return a linked display", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "dashboard-adapter-upload-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const adapter = join(root, "display.mjs");
  const body = displayMeshToAsciiStl(archivedTriangle().source_mesh_display, "triangle.stl");
  await writeFile(adapter, `
    import { readFileSync, writeFileSync } from "node:fs";
    if (readFileSync(process.argv[2], "utf8") !== ${JSON.stringify(body)}) process.exit(1);
    writeFileSync(process.argv[3], JSON.stringify(${JSON.stringify(archivedTriangle())}));
  `);
  const server = makeServer({
    AORTA_DASHBOARD_CACHE: join(root, "cache"),
    CONFORMAL_SPHERE_PYTHON: process.execPath, CONFORMAL_SPHERE_PATH: adapter,
    CONFORMAL_SPHERE_ARGS: "{source} {output}"
  });
  const base = await listenForTest(server);
  t.after(() => closeServer(server));
  const response = await fetch(base + "/api/conformal-sphere-upload", { method: "POST", body });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.artifact.case_id, result._dashboard.case_id);
  assert.deepEqual(result.artifact.fields, archivedTriangle().fields);
  assert.equal(JSON.stringify(result).includes(root), false);
});

test("an upload without an adapter leaves no cached input", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "dashboard-upload-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const server = makeServer({ AORTA_DASHBOARD_CACHE: root });
  const base = await listenForTest(server);
  t.after(() => closeServer(server));
  const response = await fetch(base + "/api/conformal-sphere-upload", {
    method: "POST", body: "solid demo\nendsolid demo\n"
  });
  assert.equal(response.status, 422);
  assert.equal((await response.json()).error, "display_adapter_required");
  assert.deepEqual(await readdir(root), []);
});

test("missing display adapter returns an actionable HTTP 422", async () => {
  const root = await mkdtemp(join(tmpdir(), "dashboard-adapter-required-"));
  const meshPath = join(root, "mesh.json");
  const manifestPath = join(root, "dataset-manifest.json");
  const server = makeServer({ AORTA_DASHBOARD_DATASET: manifestPath, AORTA_DASHBOARD_CACHE: join(root, "cache") });
  try {
    await writeFile(meshPath, JSON.stringify({ vertices: [0,0,0,1,0,0,0,1,0], faces: [0,1,2] }));
    await writeFile(manifestPath, JSON.stringify({
      schema_version: "aorta-dashboard.dataset-manifest.v1", dataset: { id: "test", name: "Test" },
      cases: [{ case_id: "example", source: { display_mesh_path: meshPath } }]
    }));
    const response = await fetch(`${await listenForTest(server)}/api/conformal-sphere?case_id=example`);
    assert.equal(response.status, 422);
    const body = await response.json();
    assert.equal(body.error, "display_adapter_required");
    assert.match(body.message, /explicit display adapter/);
  } finally {
    await closeServer(server);
    await rm(root, { recursive: true, force: true });
  }
});

test("the optional workbench binding covers both manifest spellings and the source file", async (t) => {
  const temp = await mkdtemp(join(tmpdir(), "chart-guard-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const body = "solid demo\nendsolid demo\n";
  const sha = createHash("sha256").update(body).digest("hex");
  const dataset = join(temp, "manifest.json");
  await writeFile(join(temp, "example.stl"), body);
  await writeFile(dataset, JSON.stringify({
    schema_version: "aorta-dashboard.dataset-manifest.v1",
    cases: [
      { case_id: "nested", source: { sha256: sha.toUpperCase() } },
      { case_id: "flat", source_sha256: sha },
      { case_id: "local", source: { path: "example.stl" } }
    ]
  }));
  const env = { AORTA_DASHBOARD_DATASET: dataset, AORTA_WORKBENCH_SOURCE_SHA256: sha };
  for (const id of ["nested", "flat", "local"]) {
    await assert.rejects(conformalSphereForCase(id, env), {
      statusCode: 422, errorCode: "registered_workbench_chart"
    });
  }
  await assert.rejects(conformalSphereForCase("flat", {
    ...env, AORTA_WORKBENCH_SOURCE_SHA256: "bad-digest"
  }), { errorCode: "invalid_workbench_source_sha256" });
  for (const configured of ["", "0".repeat(64)]) {
    await assert.rejects(conformalSphereForCase("flat", {
      ...env, AORTA_WORKBENCH_SOURCE_SHA256: configured
    }), { errorCode: "source_mesh_missing" });
  }
});

test("a workbench-bound upload is rejected before cache writes", async (t) => {
  const body = "solid demo\nendsolid demo\n";
  const cache = await mkdtemp(join(tmpdir(), "chart-cache-"));
  t.after(() => rm(cache, { recursive: true, force: true }));
  const server = makeServer({
    AORTA_DASHBOARD_CACHE: cache,
    AORTA_WORKBENCH_SOURCE_SHA256: createHash("sha256").update(body).digest("hex").toUpperCase()
  });
  t.after(() => closeServer(server));
  const base = await listenForTest(server);
  const response = await fetch(`${base}/api/conformal-sphere-upload`, { method: "POST", body });
  assert.equal(response.status, 422);
  assert.equal((await response.json()).error, "registered_workbench_chart");
  assert.deepEqual(await readdir(cache), []);
});
