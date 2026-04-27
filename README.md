# Aorta Dashboard

Public dashboard for inspecting aortic surface meshes and their canonical
`S^2` conformal sphere artifacts. The repository ships source code and
synthetic demonstration data only. Private meshes are loaded through an
external manifest at runtime, and generated artifacts are cached outside the
repository.

Real-data use depends on the separate Python package
`conformal-sphere-pipeline`. The dashboard treats that package as a runtime
requirement and does not vendor or reimplement the conformal mapping code. It
either reads `sphere_display.json` artifacts produced by that package or invokes
the package CLI lazily when a case is rendered.

## Included

- Vite browser app in `index.html`, `src/main.js`, and `src/styles.css`.
- Public synthetic fixture generator in `scripts/generate-public-fixture.mjs`.
- Local preview API in `scripts/preview-local-server.mjs`.
- Public safety audit in `scripts/audit-public-safety.mjs`.
- Node tests under `tests/`.

## Quick Start

```bash
npm ci
npm run fixture:generate
npm test
npm run build
npm run audit:public
npm run preview
```

`npm run preview` starts the local API server and shows the synthetic public
fixture. Meshes can display from the shipped fixture alone; canonical sphere
rendering requires `conformal-sphere-pipeline` unless the manifest points to a
current package-compatible `sphere_display.json`.

## Static Artifact Mode

Use this when conformal sphere outputs have already been generated outside the
dashboard repository:

```bash
# In conformal-sphere-pipeline
conformal-sphere canonicalize input.stl --out /outside/repo/dashboard-dataset/cases/CASE001

# In aorta-dashboard
AORTA_DASHBOARD_DATASET=/outside/repo/dashboard-dataset npm run preview:local
```

The manifest may point each case to a precomputed sphere display artifact, for
example `cases/CASE001/sphere_display.json`.

## Lazy Local Mode

Use this when source STL files are available locally and conformal sphere
artifacts should be generated on first render:

```bash
python -m pip install -e /path/to/conformal-sphere-pipeline
```

```bash
AORTA_DASHBOARD_DATASET=/outside/repo/dashboard-dataset \
AORTA_DASHBOARD_CACHE=$HOME/.cache/aorta-dashboard \
CONFORMAL_SPHERE_PYTHON=/path/to/python \
npm run preview:local
```

When `CONFORMAL_SPHERE_PYTHON` is set and `CONFORMAL_SPHERE_PATH` is omitted,
the server runs:

```text
python -m conformal_sphere_pipeline.cli canonicalize {source} --out {out_dir} --parameterizer radial --nlat 24 --nlon 48 --lmax-orientation 2
```

Without `CONFORMAL_SPHERE_PYTHON`, the server runs:

```text
conformal-sphere canonicalize {source} --out {out_dir} --parameterizer radial --nlat 24 --nlon 48 --lmax-orientation 2
```

The required package contract is:

- Python distribution: `conformal-sphere-pipeline`
- Console script: `conformal-sphere`
- Python module: `conformal_sphere_pipeline.cli`
- Display artifact: `{out_dir}/sphere_display.json`
- Display schema currently consumed by the dashboard:
  `canonical-sphere.display.v2`

Useful optional environment variables:

- `CONFORMAL_SPHERE_CONFIG`: path to a pipeline YAML config.
- `CONFORMAL_SPHERE_PARAMETERIZER`: `auto`, `conformal`, or `radial`.
  The local preview defaults to `radial` with low-bandwidth orientation so
  on-demand loading stays interactive for large STL meshes. Set this
  to `auto` or `conformal`, or provide `CONFORMAL_SPHERE_CONFIG`, when you want
  the full conformal backend instead of the fast package parameterizer.
- `AORTA_DASHBOARD_DEFAULT_PARAMETERIZER`: preview-server default when no
  explicit package parameterizer or config is supplied. Defaults to `radial`.
- `CONFORMAL_SPHERE_LMAX`: spherical-harmonic orientation bandwidth for local
  generation. The preview default is `2`; the package config can use a higher
  value for offline-quality exports.
- `CONFORMAL_SPHERE_NLAT` and `CONFORMAL_SPHERE_NLON`: feature-grid size.
  Preview defaults are `24` and `48`.
- `CONFORMAL_SPHERE_ARGS`: full custom argument list. Placeholders
  `{source}`, `{out_dir}`, `{output_dir}`, `{output}`, and `{case_id}` are
  expanded before execution.

The server stores cached artifacts under `$AORTA_DASHBOARD_CACHE`, never inside
this repository. The cache key includes the source mesh hash, dashboard display
schema, and pipeline settings that affect generation.

### Local Mesh Root Mode

If a local folder contains STL files and no manifest yet, point the preview
server directly at that folder:

```bash
AORTA_LOCAL_MESH_ROOT=/path/to/local/stl-root \
CONFORMAL_SPHERE_PYTHON=/path/to/python \
npm run preview:local
```

The server recursively discovers `*.stl` files, assigns stable local case
identifiers from filenames, streams the source STL to the browser on demand,
and generates canonical sphere maps through `conformal-sphere-pipeline`.

For a curated local dataset, use an external manifest instead:

```bash
AORTA_DASHBOARD_DATASET=/path/to/local/dashboard-dataset \
CONFORMAL_SPHERE_PYTHON=/path/to/python \
npm run preview:local
```

Browser-facing catalogs expose stable local sentinels and API URLs, not raw
filesystem paths.

## Dataset Manifest Contract

The public app uses `case_id` everywhere. The mature dashboard adapter also
accepts `scan_id`; when a manifest item omits it, the preview server treats
`case_id` as the scan identifier. A dataset manifest has this shape:

```json
{
  "schema_version": "aorta-dashboard.dataset-manifest.v1",
  "dataset": {
    "id": "local-study",
    "name": "Local Study"
  },
  "cases": [
    {
      "case_id": "local-case-001",
      "scan_id": "local-scan-001",
      "patient_id": "local-patient-001",
      "label": "Local case 001",
      "group": "Local",
      "source": {
        "kind": "local_stl",
        "path": "/absolute/path/to/local-case-001.stl",
        "filename": "local-case-001.stl"
      },
      "sphere_display_path": "cases/local-case-001/sphere_display.json",
      "artifacts": {
        "canonical_result": "cases/local-case-001/canonical_result.json",
        "quality_report": "cases/local-case-001/quality_report.json",
        "features_grid": "cases/local-case-001/features_grid.npz",
        "sh_coeffs": "cases/local-case-001/sh_coeffs.npz"
      },
      "metadata": {
        "notes": "Optional non-identifying local notes"
      }
    }
  ]
}
```

Rules:

- Keep manifests with real source paths outside this repository.
- Public manifests in `public/` must not include local filesystem paths.
- The preview server sanitizes `source.path` before sending manifest data to the browser.
- Relative local paths in an external manifest resolve against the manifest file location.
- `AORTA_DASHBOARD_DATASET` may point either to a dataset directory containing
  `dataset-manifest.json` or directly to a manifest file.
- Mature catalog rows are scan-centric. `scan_id` is `item.scan_id ||
  item.case_id`; `patient_id` comes from `item.patient_id` or
  `item.metadata.patient_id`, otherwise it falls back to `case_id`.
- Browser-facing mature catalogs never include local filesystem paths. Source
  availability is represented by stable sentinels such as
  `aorta-source://local-scan-001`.
- Synthetic public fixture rows are marked as demo/no-patient data. Mature
  catalog sphere links point to `/api/conformal-sphere?scan_id=...` so lazy
  package-backed artifacts remain the primary serving path.

## API

The local preview server exposes:

- `GET /api/dataset-manifest`
- `GET /api/source-mesh?case_id=...`
- `GET /api/source-mesh?scan_id=...`
- `GET /api/conformal-sphere?case_id=...`
- `GET /api/conformal-sphere?scan_id=...`
- `POST /api/conformal-sphere-upload`

`/api/source-mesh` streams a local STL when a private external manifest provides one. For the public synthetic fixture, the server converts the display mesh fixture into an STL stream without recording any real source path.

`/api/conformal-sphere` returns a manifest-declared sphere artifact only when
it matches the current package display schema and required field contract.
Stale or fixture sphere artifacts fall through to lazy generation whenever a
source mesh is available. Lazy outputs are written to
`$AORTA_DASHBOARD_CACHE/spheres`; uploads are stored under
`$AORTA_DASHBOARD_CACHE/uploads`.

Package-generated sphere artifacts are adapted for the mature display contract
before they are returned: missing bounds and field statistics are derived from
embedded arrays, `case_id`/`scan_id` metadata is added, and absent package
metadata defaults to `canonical-sphere.quality.v1`,
`conformal-sphere-pipeline`, and `mobius_centered_sh_canonical`.

The mature frontend static catalogs are served dynamically from the active
manifest:

- `GET /static/data/scan_manifest.json`
- `GET /static/data/patient_manifest.json`
- `GET /static/data/pair_manifest.json`
- `GET /static/data/method_cards.json`
- `GET /static/data/qc_summary.json`
- `GET /static/data/peer_distances_lmax64.json`
- `GET /static/data/field_index.json`
- `GET /static/data/aorta_labels.json`
- `GET /static/data/aorta_patient_catalog.json`
- `GET /static/data/aorta_similarity_index.json`

## Public Fixture

Regenerate the synthetic demo data with:

```bash
npm run fixture:generate
```

The generated public manifest contains only synthetic mesh display paths and synthetic sphere artifact paths under `public/demo/`.

## Verification

```bash
npm run fixture:generate
npm test
npm run audit:public
npm run build
```

`npm run check` runs the same sequence.
