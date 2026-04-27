import test from "node:test";
import assert from "node:assert/strict";

import {
  createSyntheticAortaMesh,
  createSyntheticSphereArtifact,
  generatePublicFixture,
  MANIFEST_SCHEMA_VERSION
} from "../scripts/generate-public-fixture.mjs";
import { parseStlArrayBuffer } from "../src/lib/stl.js";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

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
  assert.equal(mesh.n_vertices_display, 3);
  assert.equal(mesh.n_faces_display, 1);
  assert.deepEqual(mesh.faces, [0, 1, 2]);
});
