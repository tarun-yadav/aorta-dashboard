#!/usr/bin/env node

import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const MANIFEST_SCHEMA_VERSION = "aorta-dashboard.dataset-manifest.v1";
export const DISPLAY_SCHEMA_VERSION = "aorta-dashboard.display-mesh.v1";
export const SPHERE_SCHEMA_VERSION = "aorta-dashboard.sphere-display.v2";
export const QUALITY_SCHEMA_VERSION = "aorta-dashboard.sphere-quality.public.v1";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const DASHBOARD_ROOT = resolve(SCRIPT_DIR, "..");
const DEFAULT_OUT_DIR = join(DASHBOARD_ROOT, "public/demo");
const DEFAULT_GENERATED_AT = "2026-01-01T00:00:00.000Z";
const CASE_DEFINITIONS = [
  {
    case_id: "demo-aorta-001",
    label: "Synthetic reference",
    group: "Demo",
    radius: 1.0,
    bulge: 0.2,
    bend: 0.18,
    taper: 0.08,
    twist: 0.15
  },
  {
    case_id: "demo-aorta-002",
    label: "Synthetic widened segment",
    group: "Demo",
    radius: 1.04,
    bulge: 0.48,
    bend: 0.28,
    taper: 0.05,
    twist: -0.08
  },
  {
    case_id: "demo-aorta-003",
    label: "Synthetic tapered segment",
    group: "Demo",
    radius: 0.94,
    bulge: 0.12,
    bend: -0.2,
    taper: 0.18,
    twist: 0.25
  }
];

/**
 * Write deterministic, non-patient demonstration meshes and their manifest.
 * Existing named fixture files under outDir are overwritten. generatedAt is
 * metadata supplied by the caller; the default is fixed for reproducible output.
 * No clinical input is loaded and no physical solver supplies the example fields.
 * @param {Object} [options] Output directory and timestamp overrides.
 * @param {string} [options.outDir] Synthetic-fixture root.
 * @param {string} [options.generatedAt] Manifest timestamp.
 * @returns {Promise<Object>} The written dataset manifest; I/O failures reject.
 */
export async function generatePublicFixture({ outDir = DEFAULT_OUT_DIR, generatedAt = DEFAULT_GENERATED_AT } = {}) {
  const displayDir = join(outDir, "display-meshes");
  const sphereDir = join(outDir, "spheres");
  await mkdir(displayDir, { recursive: true });
  await mkdir(sphereDir, { recursive: true });

  const cases = [];
  for (const definition of CASE_DEFINITIONS) {
    const mesh = createSyntheticAortaMesh(definition);
    const sphere = createSyntheticSphereArtifact(mesh, definition);
    const displayPath = join(displayDir, `${definition.case_id}.json`);
    const spherePath = join(sphereDir, `${definition.case_id}.json`);
    await writeJson(displayPath, mesh);
    await writeJson(spherePath, sphere);
    cases.push({
      case_id: definition.case_id,
      label: definition.label,
      group: definition.group,
      source: {
        kind: "synthetic_fixture",
        filename: `${definition.case_id}.stl`,
        display_mesh_path: `/demo/display-meshes/${definition.case_id}.json`
      },
      mesh_display_path: `/demo/display-meshes/${definition.case_id}.json`,
      sphere_display_path: `/demo/spheres/${definition.case_id}.json`,
      metrics: {
        relative_radius: round(definition.radius),
        synthetic_bulge: round(definition.bulge),
        centerline_bend: round(definition.bend)
      },
      metadata: {
        data_role: "synthetic_demo_no_patient_data",
        generated_surface: "parametric_open_tube",
        privacy_note: "No patient data or real source mesh path is included."
      }
    });
  }

  const manifest = {
    schema_version: MANIFEST_SCHEMA_VERSION,
    generated_at: generatedAt,
    dataset: {
      id: "public-synthetic-demo",
      name: "Synthetic Aorta Demo",
      description: "Generated non-patient meshes for public dashboard development."
    },
    cases
  };
  await writeJson(join(outDir, "dataset-manifest.json"), manifest);
  return manifest;
}

/**
 * Construct an open parametric tube for display tests.
 * Coordinates use arbitrary demonstration units; vertices and zero-based faces
 * are flat XYZ/triangle arrays. The caller supplies finite shape parameters,
 * rings >= 2 and segments >= 3. This routine does not validate those preconditions.
 * @param {Object} definition Case ID, radius, bulge, bend, taper and twist.
 * @param {Object} [options] Integer ring/segment counts.
 * @returns {Object} New indexed display mesh with bounds and synthetic provenance.
 */
export function createSyntheticAortaMesh(definition, { rings = 30, segments = 36 } = {}) {
  const vertices = [];
  const faces = [];
  for (let ring = 0; ring < rings; ring += 1) {
    const t = ring / (rings - 1);
    const z = (t - 0.5) * 5.6;
    const centerX = definition.bend * Math.sin(Math.PI * (t - 0.08));
    const centerY = 0.24 * definition.bend * Math.sin(Math.PI * 2 * t);
    const bulge = definition.bulge * Math.exp(-((t - 0.58) ** 2) / 0.026);
    const taper = 1 + definition.taper * (0.5 - t);
    const radiusX = definition.radius * taper + bulge;
    const radiusY = (definition.radius * 0.82 * taper) + bulge * 0.58;
    const twist = definition.twist * Math.sin(Math.PI * t);
    for (let segment = 0; segment < segments; segment += 1) {
      const theta = (segment / segments) * Math.PI * 2 + twist;
      vertices.push(
        round(centerX + Math.cos(theta) * radiusX),
        round(centerY + Math.sin(theta) * radiusY),
        round(z)
      );
    }
  }
  for (let ring = 0; ring < rings - 1; ring += 1) {
    for (let segment = 0; segment < segments; segment += 1) {
      const nextSegment = (segment + 1) % segments;
      const a = ring * segments + segment;
      const b = ring * segments + nextSegment;
      const c = (ring + 1) * segments + segment;
      const d = (ring + 1) * segments + nextSegment;
      faces.push(a, c, b, b, c, d);
    }
  }
  return {
    schema_version: DISPLAY_SCHEMA_VERSION,
    mesh_display_format: "indexed_triangle_json",
    topology: "synthetic_open_tube_triangles",
    source_kind: "synthetic_fixture",
    source_filename: `${definition.case_id}.stl`,
    case_id: definition.case_id,
    n_vertices_display: vertices.length / 3,
    n_faces_display: faces.length / 3,
    bounds: boundsForVertices(vertices),
    vertices,
    faces
  };
}

/**
 * Radially project the synthetic tube and attach illustrative vertex fields.
 * The radius, Jacobian, density and curvature labels denote manufactured display
 * signals, not computed physical diagnostics. Faces reference the input face
 * array; callers must not mutate that shared array through the returned object.
 * @param {Object} mesh Synthetic indexed mesh with bounds.
 * @param {Object} definition The matching tube parameters and case ID.
 * @returns {Object} Synthetic unit-sphere display payload and field summaries.
 */
export function createSyntheticSphereArtifact(mesh, definition) {
  const sphereVertices = [];
  const fields = {
    radius: [],
    inverse_density: [],
    forward_jacobian: [],
    conformal_factor: [],
    mean_curvature: []
  };

  const bounds = mesh.bounds;
  const center = [
    (bounds.min[0] + bounds.max[0]) / 2,
    (bounds.min[1] + bounds.max[1]) / 2,
    (bounds.min[2] + bounds.max[2]) / 2
  ];
  for (let index = 0; index < mesh.vertices.length; index += 3) {
    const x = mesh.vertices[index] - center[0];
    const y = mesh.vertices[index + 1] - center[1];
    const z = mesh.vertices[index + 2] - center[2];
    const norm = Math.hypot(x, y, z) || 1;
    const unit = [x / norm, y / norm, z / norm];
    sphereVertices.push(round(unit[0]), round(unit[1]), round(unit[2]));

    const axial = (mesh.vertices[index + 2] - bounds.min[2]) / (bounds.max[2] - bounds.min[2]);
    const radial = Math.hypot(x, y);
    const areaRatio = 0.9 + definition.bulge * 0.55 + 0.18 * Math.sin(axial * Math.PI * 2 + definition.twist);
    fields.radius.push(round(radial / definition.radius));
    fields.forward_jacobian.push(round(areaRatio));
    fields.inverse_density.push(round(1 / areaRatio));
    fields.conformal_factor.push(round(0.5 * Math.log(areaRatio)));
    fields.mean_curvature.push(round(1 / Math.max(radial, 0.1)));
  }

  return {
    schema_version: SPHERE_SCHEMA_VERSION,
    quality_schema_version: QUALITY_SCHEMA_VERSION,
    pipeline_family: "synthetic_demo_fixture",
    coordinate_frame: "synthetic_unit_sphere",
    case_id: definition.case_id,
    source_kind: "synthetic_fixture",
    vertices: sphereVertices,
    faces: mesh.faces,
    n_vertices_display: sphereVertices.length / 3,
    n_faces_display: mesh.faces.length / 3,
    field_names: Object.keys(fields),
    fields,
    field_stats: fieldStats(fields),
    quality: {
      topology_genus: 0,
      topology_boundary_edge_count: 72,
      synthetic_fixture: true,
      mobius_center_of_mass_norm: 0
    }
  };
}

function fieldStats(fields) {
  return Object.fromEntries(Object.entries(fields).map(([key, values]) => {
    const sorted = [...values].filter(Number.isFinite).sort((a, b) => a - b);
    return [key, {
      min: sorted[0] ?? null,
      p02: quantile(sorted, 0.02),
      p50: quantile(sorted, 0.5),
      p98: quantile(sorted, 0.98),
      max: sorted.at(-1) ?? null
    }];
  }));
}

function quantile(sorted, q) {
  if (!sorted.length) return null;
  const index = Math.min(sorted.length - 1, Math.max(0, q * (sorted.length - 1)));
  const low = Math.floor(index);
  const high = Math.ceil(index);
  const t = index - low;
  return round(sorted[low] * (1 - t) + sorted[high] * t);
}

function boundsForVertices(vertices) {
  const bounds = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
  for (let index = 0; index < vertices.length; index += 3) {
    for (let axis = 0; axis < 3; axis += 1) {
      bounds.min[axis] = Math.min(bounds.min[axis], vertices[index + axis]);
      bounds.max[axis] = Math.max(bounds.max[axis], vertices[index + axis]);
    }
  }
  return bounds;
}

function round(value, digits = 6) {
  return Number(Number(value).toFixed(digits));
}

async function writeJson(path, payload) {
  await writeFile(path, `${JSON.stringify(payload, null, 2)}\n`);
}

function parseArgs(argv) {
  const outIndex = argv.indexOf("--out-dir");
  return {
    outDir: outIndex >= 0 ? resolve(argv[outIndex + 1]) : DEFAULT_OUT_DIR
  };
}

function isMain() {
  return process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
}

if (isMain()) {
  const { outDir } = parseArgs(process.argv.slice(2));
  generatePublicFixture({ outDir }).then((manifest) => {
    console.log(`Generated ${manifest.cases.length} synthetic cases in ${outDir}`);
  }).catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
