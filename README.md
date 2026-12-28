# Aorta Dashboard

Browser application and local preview API for inspecting aortic surface meshes.
The source repository ships synthetic demonstration data. Real meshes and manifests
are supplied externally; previews cache artifacts outside this repository.

## Run the synthetic preview

Use Node 20.19+ or 22.12+:

```bash
npm ci
npm run check
npm run preview
```

`check` cleans generated output, regenerates synthetic fixtures, runs tests and the
public-source audit, then builds. `preview` serves source meshes and the application.

## Repository sections

`src/main.js` starts the dashboard and `src/workbench.js` starts the linked
surface viewer. Their browser modules live in `src/lib/`. The preview server
and synthetic mesh generator live in `scripts/`. The adapter in `scripts/lib/`
builds the external display command. The tests in `tests/` cover both browser and server
contracts.

The preview opens three synthetic tubes and their radial projections. The
linked views share vertex indices. The five example fields illustrate the
controls and carry no clinical interpretation. No adapter is needed for them.

`npm run preview` serves the dashboard assets and the seven bundled demo
files on loopback. Uploads require an explicit display adapter. Without one,
the server rejects the upload before writing to disk. With an adapter, the
source STL can remain in the external cache even if processing later fails.

The development server reads the seven synthetic files in `public/demo/`.
Keep private inputs outside the checkout. The production build generates
these examples from the parametric model instead of copying `public/`.

## Linked surface workbench

`npm run dev` also serves `/workbench.html`, a separate native/spherical surface
workbench. The original dashboard remains at `/`. The development server proxies
`/api/workbench` to a separately running loopback backend on port 8786; real
geometry and fields enter only through that API and are never bundled here.

This source includes the browser interface. The workbench needs its own
backend, which is outside this repository. The synthetic dashboard runs
independently.

If one mesh has a registered analytic chart, set the optional server variable
`AORTA_WORKBENCH_SOURCE_SHA256` to the 64 hexadecimal digits of its STL digest
in your local preview environment. The catalog checks manifest digests and
readable source files. The upload endpoint checks the submitted bytes before
caching. A match returns HTTP 422 with `registered_workbench_chart` and asks
the user to open the workbench. Leave the variable unset to use the catalog
adapter for every case. Keep local digests out of source control.

The workbench uses pinned Three.js 0.187.0 with its official OrbitControls and
TransformControls. Each pane has its own camera. Hover is a cyan preview; a click
latches a gold material point that survives subsequent hover and deformation.
The magenta handle has its own registered backend address. Selection does not
change the editing handle. Direct translation is enabled only when the backend
declares that provider capability; Amount can replay an existing saved edit.

Display buffers use GPU floating-point triangles. They do not establish
correspondence: camera rays retain source axes and are sent to the backend,
which returns a native face, barycentric coordinates and the analytic spherical
point. Revisions and source/state binding digests guard replies; the selected
address is re-evaluated after geometry changes. Movement colors interpolate
nodal magnitudes, while point readouts use the displacement at the queried
address. Area colors are face values. Legends occupy reserved strips outside
the canvases. Scientific validity of the backend map/provider requires its own
qualification beyond these frontend contracts.

## Runtime and scientific contract

The maintained Python `sphere-mapping-pipeline` version 0.2 supports `sphere-map
map`, emitting NPZ plus JSON metadata. The old `canonicalize` command is retired.
This dashboard currently reads the archived `canonical-sphere.display.v2` display
contract; current map output is not that format. Installing the current package
alone does not enable lazy sphere generation.

Source preview remains available by setting `AORTA_LOCAL_MESH_ROOT` to an external
STL directory or `AORTA_DASHBOARD_DATASET` to an external dataset directory/manifest.
An existing compatible sphere display can be supplied via `sphere_display_path`.
Archive compatibility does not validate the old physical fields for new analyses.

Generation requires an explicit adapter and its declared arguments:

```bash
CONFORMAL_SPHERE_COMMAND=/path/to/validated-display-adapter \
CONFORMAL_SPHERE_ARGS='{source} --out {out_dir}' \
AORTA_DASHBOARD_DATASET=/path/to/external/dataset \
npm run preview
```

For a Python script, set `CONFORMAL_SPHERE_PYTHON` to its interpreter and
`CONFORMAL_SPHERE_PATH` to the script. Arguments expand `{source}`, `{output}`,
`{out_dir}`, `{output_dir}`, and `{case_id}` within argv entries; no shell expansion
occurs. The adapter must write `{output}` directly or `{out_dir}/sphere_display.json`.
Declare/validate field semantics, index basis, physical masks, frame, units, and
provenance before adopting a new display adapter. Missing configuration returns
HTTP 422 `display_adapter_required`, with an actionable explanation. This repo
does not manufacture missing curvature/Jacobian fields from map coordinates.

## External manifest

```json
{
  "schema_version": "aorta-dashboard.dataset-manifest.v1",
  "dataset": {"id": "local-study", "name": "Local Study"},
  "cases": [{
    "case_id": "local-case-001",
    "scan_id": "local-scan-001",
    "source": {"kind": "local_stl", "path": "/path/to/external/mesh.stl"},
    "sphere_display_path": "cases/local-case-001/sphere_display.json"
  }]
}
```

Keep real manifests external. Relative paths resolve from their manifest directory.
Client catalogs use sanitized API URLs/sentinels. `scan_id` defaults to `case_id`.
Each effective scan ID must be unique. The preview checks that a supplied
display agrees with the requested scan and any available source digest.
Without a digest, matching labels and array shapes cannot prove that the display
came from the same mesh. Patient metadata remains separate from scan identity. Set
`AORTA_DASHBOARD_CACHE` to an external directory. The server rejects repository-local caches.

The API supports dataset manifests, source meshes, conformal-sphere displays,
uploads, and dynamic `/static/data/` catalogs. The archived schema's field/layout
requirements are enforced by the server before a generated artifact is accepted.
See the tests for boundary contracts and verification limits.

## Contributing

Use a dedicated branch and preserve unrelated changes. Run `npm ci` and
`npm run check`. Add public-boundary regressions for browser/API changes. The public
source audit requires generated output to be cleaned before a later standalone run.
[Maintenance](docs/maintenance.md) records dependency checks and JSDoc review targets.

Document exported functions/classes with input/output shape, index basis, frames,
units, mutation, asynchronous behavior, and failures where applicable. Keep clinical
inputs, manifests, and caches external; synthetic fixtures need demo provenance.
Keep sanitization at server boundaries. A new display adapter needs field/mask
validation and frontend tests. Review staged files and outgoing history before sharing.

## Publishing source

The demonstration meshes are generated
synthetically; real study data and display artifacts stay external. Install
Gitleaks from its official release and enable the versioned commit/push guards:

```bash
git config core.hooksPath .githooks
python3 tools/check_source.py --history
gitleaks git --log-opts="--all --full-history" --redact=100 --ignore-gitleaks-allow
```

CI repeats both scans. The Gitleaks exception lists only three exact display
metric names, with the default rules retained. Human review is still required
for new datasets and clinical content. Keep updates on the public source lineage.
Never merge a research checkout or import its archival refs.
