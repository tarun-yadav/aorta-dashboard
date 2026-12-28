import test from "node:test";
import assert from "node:assert/strict";

import {
  createSyntheticAortaMesh,
  createSyntheticSphereArtifact,
  generatePublicFixture,
  MANIFEST_SCHEMA_VERSION
} from "../scripts/generate-public-fixture.mjs";
import { parseStlArrayBuffer } from "../src/lib/aorta-dashboard/stl.js";
import { displayArtifactState, validateDisplayMesh } from "../src/lib/aorta-dashboard/analysis.js";
import { buildMatureStaticCatalogs, conformalSphereForCase, loadDatasetManifest } from "../scripts/preview-local-server.mjs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("bundled demo serves matching synthetic fields without a display adapter or cache", async () => {
  // A repository-local cache would fail immediately if the demo attempted generation.
  const env = { AORTA_DASHBOARD_CACHE: process.cwd() };
  const { manifest, manifestPath } = await loadDatasetManifest({ env });
  const catalogs = buildMatureStaticCatalogs(manifest, manifestPath);
  const scans = catalogs["scan_manifest.json"].scans;
  assert.equal(scans.length, 3);
  for (const scan of scans) {
    const sphere = await conformalSphereForCase(scan.case_id, env);
    const mesh = JSON.parse(await readFile(new URL(`../public${scan.mesh_display_path}`, import.meta.url), "utf8"));
    assert.equal(validateDisplayMesh(sphere), true);
    assert.equal(sphere.case_id, mesh.case_id);
    assert.deepEqual(sphere.faces, mesh.faces);
    assert.equal(sphere.pipeline_family, "synthetic_demo_fixture");
    assert.equal(sphere._dashboard.cache_status, "bundled_demo");
    assert.equal(displayArtifactState(scan, "sphere").path, scan.conformal_sphere_url);
    assert.equal(scan.scan_type, "demo_no_patient_data");
    assert.equal(scan.synthetic_context, true);
    assert.deepEqual(scan.comparability_universes, []);
    assert.deepEqual(scan.sphere_field_names, sphere.field_names);
    for (const field of sphere.field_names) assert.equal(sphere.fields[field].length, mesh.n_vertices_display);
  }
  assert.ok(catalogs["patient_manifest.json"].patients.every((row) => row.real_scan_count === 0));
  assert.deepEqual(catalogs["aorta_labels.json"].rows, []);
});

test("an external manifest cannot opt into the bundled demo by copying its labels", async () => {
  const dir = await mkdtemp(join(tmpdir(), "aorta-external-demo-"));
  try {
    const manifest = await generatePublicFixture({ outDir: dir });
    const env = { AORTA_DASHBOARD_DATASET: dir, AORTA_DASHBOARD_CACHE: join(dir, "cache") };
    await assert.rejects(conformalSphereForCase(manifest.cases[0].case_id, env),
      { errorCode: "display_adapter_required" });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("public fixture manifest contains synthetic cases without real source paths", async () => {
  const tempDir = await mkdtemp(join(tmpdir(), "aorta-dashboard-fixture-"));
  try {
    const manifest = await generatePublicFixture({ outDir: tempDir, generatedAt: "2026-01-01T00:00:00.000Z" });
    assert.equal(manifest.schema_version, MANIFEST_SCHEMA_VERSION);
    assert.equal(manifest.cases.length, 3);
    for (const item of manifest.cases) {
      assert.equal(item.source.kind, "synthetic_fixture");
      assert.equal(Object.hasOwn(item.source, "path"), false);
      assert.match(item.mesh_display_path, /^\/demo\/display-meshes\//);
      assert.match(item.sphere_display_path, /^\/demo\/spheres\//);
    }
    const writtenManifest = JSON.parse(await readFile(join(tempDir, "dataset-manifest.json"), "utf8"));
    assert.deepEqual(writtenManifest.cases.map((item) => item.case_id), manifest.cases.map((item) => item.case_id));
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("synthetic mesh and sphere artifacts expose indexed display geometry and fields", () => {
  const mesh = createSyntheticAortaMesh({
    case_id: "demo-test",
    radius: 1,
    bulge: 0.25,
    bend: 0.1,
    taper: 0.05,
    twist: 0.1
  }, { rings: 5, segments: 8 });
  const sphere = createSyntheticSphereArtifact(mesh, {
    case_id: "demo-test",
    radius: 1,
    bulge: 0.25,
    twist: 0.1
  });

  assert.equal(mesh.n_vertices_display, 40);
  assert.equal(mesh.n_faces_display, 64);
  assert.equal(sphere.vertices.length, mesh.vertices.length);
  assert.deepEqual(sphere.field_names, ["radius", "inverse_density", "forward_jacobian", "conformal_factor", "mean_curvature"]);
  assert.equal(sphere.fields.radius.length, mesh.n_vertices_display);
});

test("STL parser reads ASCII triangles into indexed display geometry", () => {
  const text = `solid demo
facet normal 0 0 1
  outer loop
    vertex 0 0 0
    vertex 1 0 0
    vertex 0 1 0
  endloop
endfacet
endsolid demo
`;
  const mesh = parseStlArrayBuffer("demo.stl", new TextEncoder().encode(text).buffer);
  assert.equal(mesh.schema_version, "aorta-dashboard.uploaded-stl-display.v1");
  assert.equal(mesh.topology, "indexed_triangles_from_ascii_stl_upload");
  assert.equal(mesh.n_vertices_display, 3);
  assert.equal(mesh.n_faces_display, 1);
  assert.deepEqual(mesh.faces, [0, 1, 2]);
});


test("application STL parser preserves binary upload metadata and physical bounds", () => {
  const buffer = new ArrayBuffer(84 + 50);
  const view = new DataView(buffer);
  view.setUint32(80, 1, true);
  const vertices = [-1, 2, 3, 4, 2, 3, -1, 6, 3];
  vertices.forEach((value, index) => view.setFloat32(96 + 4 * index, value, true));
  const mesh = parseStlArrayBuffer("binary.stl", buffer);
  assert.equal(mesh.schema_version, "aorta-dashboard.uploaded-stl-display.v1");
  assert.equal(mesh.topology, "indexed_triangles_from_binary_stl_upload");
  assert.deepEqual(mesh.vertices, vertices);
  assert.deepEqual(mesh.faces, [0, 1, 2]);
  assert.deepEqual(mesh.bounds, { min: [-1, 2, 3], max: [4, 6, 3] });
});

test("application STL parser rejects empty, incomplete, and degenerate uploads", () => {
  assert.throws(() => parseStlArrayBuffer("empty.stl", new ArrayBuffer(0)), /too small/);
  const encode = (text) => new TextEncoder().encode(text).buffer;
  assert.throws(() => parseStlArrayBuffer("partial.stl", encode("solid partial\nvertex 0 0 0\nendsolid")), /incomplete triangle/);
  assert.throws(() => parseStlArrayBuffer("degenerate.stl", encode("solid repeated\nvertex 0 0 0\nvertex 0 0 0\nvertex 1 0 0\nendsolid")), /degenerate triangle/);
});
