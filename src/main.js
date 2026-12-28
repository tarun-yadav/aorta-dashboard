import {
  displayArtifactState,
  fieldChannelStatus,
  formatClaimType,
  methodCard,
  qcWarnings,
  temporalSurfaceStops,
  validateDisplayMesh
} from "./lib/aorta-dashboard/analysis.js";
import { parseStlArrayBuffer } from "./lib/aorta-dashboard/stl.js";

const LENSES = [
  ["all", "All"],
  ["healthy", "Healthy"],
  ["grade1", "Grade 1"],
  ["grade2", "Grade 2"],
  ["grade3", "Grade 3"],
  ["grade13", "Grade 1/3"],
  ["longitudinal", "Longitudinal"]
];

const FIELD_CHANNELS = [
  {
    key: "radius",
    label: "Radius",
    unit: "R / R_eq",
    transform: "linear",
    signed: false,
    scaleLabel: "global 2-98% cohort scale",
    formula: "r / R_eq",
    explanation: "Per-vertex radius from the physical mesh centroid, normalized by equivalent-sphere radius and carried onto the canonical sphere by shared physical vertex identity."
  },
  {
    key: "forward_jacobian",
    label: "Area ratio",
    unit: "J = sphere/physical",
    transform: "log10",
    signed: false,
    scaleLabel: "global positive log cohort scale",
    formula: "J = A_s / A_p",
    explanation: "Local area Jacobian of the source-to-sphere map: unit-sphere area divided by physical surface area at the same vertex."
  },
  {
    key: "inverse_density",
    label: "Density ratio",
    unit: "1/J = physical/sphere",
    transform: "log10",
    signed: false,
    scaleLabel: "global positive log cohort scale",
    formula: "1/J = A_p / A_s",
    explanation: "Reciprocal area density: how much physical surface area maps into the same unit-sphere area."
  },
  {
    key: "conformal_factor",
    label: "Log length scale",
    unit: "u = 0.5 log J",
    transform: "linear",
    signed: true,
    scaleLabel: "global signed cohort scale",
    formula: "u = 0.5 log J",
    explanation: "Log length-scale implied by the same area Jacobian. Negative values mean contraction from physical surface area into the unit sphere."
  },
  {
    key: "mean_curvature",
    label: "Curvature magnitude",
    unit: "1 / source unit",
    transform: "linear",
    signed: false,
    boundarySensitive: true,
    scaleLabel: "global 2-98% cohort scale",
    formula: "|H|",
    explanation: "Unsigned discrete mean-curvature magnitude computed on the physical triangular mesh before virtual closure and carried to the sphere by shared physical vertex identity."
  }
];

const CHANNELS = FIELD_CHANNELS.map(({ key, label }) => [key, label]);
const FIELD_CHANNEL_META = new Map(FIELD_CHANNELS.map((field) => [field.key, field]));
const REQUIRED_FIELDS = FIELD_CHANNELS.filter((field) => !field.optional).map((field) => field.key);
const LOG_SCALED_FIELDS = new Set(FIELD_CHANNELS.filter((field) => field.transform === "log10").map((field) => field.key));
const CANVAS_MIN = { width: 320, height: 300 };
const FIELD_LEGEND_RESERVED_HEIGHT = 148;
const FIELD_LEGEND_RESERVED_HEIGHT_MOBILE = 154;
const SEQUENCE_FIELD_LEGEND_RESERVED_HEIGHT = 46;
const LAZY_SOURCE_MESH_ENDPOINT = "api/source-mesh";
const LAZY_CONFORMAL_SPHERE_ENDPOINT = "api/conformal-sphere";
const LOCAL_CONFORMAL_ENDPOINT = "api/conformal-sphere-upload";
const SOURCE_DATASET_KEY = "aorta-dataset";
const isDemo = (scan) => scan?.scan_type === "demo_no_patient_data";
const DEMO_DESCRIPTION = "The tube and its spherical projection share vertex indices. The fields are synthetic examples in arbitrary units.";
const CURRENT_SPHERE_SCHEMA_VERSION = "canonical-sphere.display.v2";
const CURRENT_SPHERE_QUALITY_SCHEMA_VERSION = "canonical-sphere.quality.v1";
const CURRENT_SPHERE_PIPELINE_FAMILY = "sphere-mapping-pipeline";
const CURRENT_SPHERE_COORDINATE_FRAME = "mobius_centered_sh_canonical";
const MIN_GLOBAL_SCALE_ARTIFACTS = 8;
const DEFAULT_CAMERA_PITCH = -0.28;
const ROTATION_DRAG_SPEED = 0.01;
const FULL_TURN = Math.PI * 2;
const FRAME_ARC = {
  width: 1120,
  height: 56,
  startX: 60,
  endX: 1060,
  centerY: 30
};
const FRAME_ARC_ARROW_ID = "frameArcArrow";
const V4_METHOD_CARDS = {
  radius: {
    key: "radius",
    label: "Radius field",
    definition: "Per-vertex radius from the physical mesh centroid, carried onto the canonical sphere by physical vertex identity.",
    formula: "r_i = norm(x_i - c) / sqrt(A / 4pi)",
    unit: "dimensionless R/R_eq",
    display_scale: "Catalog-wide 2nd-to-98th percentile display domain for current original-surface sphere artifacts.",
    universe: "configured source meshes with generated original-surface canonical sphere artifacts",
    missingness_rule: "Unavailable when the source mesh or canonical sphere artifact has not been generated.",
    caution: "This is a display radius, not a solved centerline coordinate. Use it with map-quality context.",
    claim_type: "derived_descriptive_measure"
  },
  forward_jacobian: {
    key: "forward_jacobian",
    label: "Surface-to-sphere area ratio",
    definition: "Per-vertex one-third face-area ratio for the source-to-sphere map; values above 1 indicate local expansion on the sphere.",
    formula: "J_i = A_i^sphere / A_i^physical",
    unit: "unit-sphere area per source-surface area",
    display_scale: "Catalog-wide positive low-tail-to-98th percentile display domain, shown on a log10 scale.",
    universe: "configured source meshes with generated original-surface canonical sphere artifacts",
    missingness_rule: "Unavailable when per-vertex canonical sphere fields are absent.",
    caution: "This is the area information that angle-preserving maps do not preserve; it is descriptive until validated against outcomes.",
    claim_type: "derived_descriptive_measure"
  },
  inverse_density: {
    key: "inverse_density",
    label: "Physical-to-sphere density ratio",
    definition: "The reciprocal of the surface-to-sphere area ratio, showing where physical surface area is compressed on the sphere.",
    formula: "rho_i = A_i^physical / A_i^sphere = 1 / J_i",
    unit: "source-surface area per unit-sphere area",
    display_scale: "Catalog-wide positive low-tail-to-98th percentile display domain, shown on a log10 scale.",
    universe: "configured source meshes with generated original-surface canonical sphere artifacts",
    missingness_rule: "Unavailable when density-ratio fields are absent.",
    caution: "Density is map-dependent; compare only within the same artifact schema and preprocessing path.",
    claim_type: "derived_descriptive_measure"
  },
  conformal_factor: {
    key: "conformal_factor",
    label: "Log length scale",
    definition: "Pointwise log length-scale factor showing local expansion and contraction after spherical mapping.",
    formula: "u_i = 0.5 log J_i, where J_i = A_i^sphere / A_i^physical",
    unit: "pipeline log scale",
    display_scale: "Catalog-wide signed 2nd-to-98th percentile display domain; one-sided domains remain one-sided when the cohort does not cross zero.",
    universe: "configured source meshes with generated original-surface canonical sphere artifacts",
    missingness_rule: "Unavailable when conformal-factor fields are absent.",
    caution: "Interpret as geometry distortion, not as a standalone external label.",
    claim_type: "derived_descriptive_measure"
  },
  mean_curvature: {
    key: "mean_curvature",
    label: "Mean curvature magnitude",
    definition: "Unsigned discrete mean-curvature magnitude computed on the physical triangular mesh before virtual closure and carried to the sphere by shared physical vertex identity.",
    formula: "H_i = 0.25 ||L_i|| / A_i from cotangent-weight Laplace-Beltrami geometry",
    unit: "inverse source mesh length unit",
    display_scale: "Catalog-wide 2nd-to-98th percentile display domain for current original-surface sphere artifacts.",
    universe: "configured source meshes with generated original-surface canonical sphere artifacts",
    missingness_rule: "Unavailable when curvature fields are absent or non-finite.",
    caution: "This is a magnitude field, not signed inward/outward curvature. Values near the open ends can be sensitive to the numerical closure used to build the map.",
    claim_type: "derived_descriptive_measure"
  }
};

const state = {
  lensKey: "all",
  selectedPatientId: null,
  selectedScanId: null,
  patientQuery: "",
  searchOpen: false,
  viewKey: "single",
  channelKey: "radius",
  hoverIndex: null,
  hoverProbeScanId: null,
  hoverStationRatio: null,
  hoverProbeVertices: null,
  hoverProbeBarycentric: null,
  selectedVertexIndex: null,
  selectedProbeScanId: null,
  selectedStationRatio: null,
  selectedProbeVertices: null,
  selectedProbeBarycentric: null,
  lastDragAt: 0,
  loadingFrame: null,
  localUpload: { scan: null, status: "STL uploads show the surface. A sphere requires a configured display adapter." },
  mesh: { angle: 0, pitch: DEFAULT_CAMERA_PITCH, zoom: 1, opacity: 0.88, dragging: false, moved: false, lastX: 0, lastY: 0 },
  sphere: { angle: 0, pitch: DEFAULT_CAMERA_PITCH, zoom: 1, opacity: 0.88, dragging: false, moved: false, lastX: 0, lastY: 0 },
  dossierOpen: false,
  dossier: { x: null, y: null, dragging: false, moved: false, dragX: 0, dragY: 0 },
  methodReturnFocus: null
};

const data = {
  scans: [],
  patients: [],
  patientCatalog: [],
  methodCards: new Map(),
  labels: null,
  similarityIndex: null,
  peerDistances: null,
  fieldScales: new Map()
};

const elements = {};
const meshCache = new Map();
const surfaceContextCache = new WeakMap();

init().catch((error) => {
  console.error(error);
  const status = document.querySelector("#statusLine");
  if (status) {
    status.textContent = "Dashboard data failed to load. Run npm run preview.";
  }
});

async function init() {
  cacheElements();
  const [
    scanManifest,
    patientManifest,
    pairManifest,
    methodCards,
    qcSummary,
    peerDistances,
    fieldIndex,
    labels,
    aortaCatalog,
    similarityIndex
  ] = await Promise.all([
    loadJson("static/data/scan_manifest.json"),
    loadJson("static/data/patient_manifest.json"),
    loadJson("static/data/pair_manifest.json"),
    loadJson("static/data/method_cards.json"),
    loadJson("static/data/qc_summary.json"),
    loadJson("static/data/peer_distances_lmax64.json"),
    loadJson("static/data/field_index.json"),
    loadJson("static/data/aorta_labels.json"),
    loadJson("static/data/aorta_patient_catalog.json"),
    loadJson("static/data/aorta_similarity_index.json")
  ]);

  data.labels = labels;
  data.peerDistances = peerDistances;
  data.methodCards = new Map((methodCards.cards ?? []).map((card) => [card.key, card]));
  data.scans = attachPeerDistances(
    applyExternalLabels(mergeDatasetRows(scanManifest.scans ?? [], aortaCatalog.scans ?? []), labels),
    peerDistances
  );
  data.patientCatalog = annotatePatients(aortaCatalog.patients ?? [], data.scans);
  data.demoOnly = data.scans.length > 0 && data.scans.every(isDemo);
  if (data.demoOnly) {
    document.querySelector('label[for="patientSearch"]').textContent = "Example";
    elements.patientSearch.placeholder = "Example ID";
    elements.patientSearch.closest("section").setAttribute("aria-label", "Example search");
    elements.patientResults.setAttribute("aria-label", "Examples");
    elements.patientClear.setAttribute("aria-label", "Clear example search");
    const group = elements.lensControl.closest("section");
    group.querySelector("span").textContent = "Examples";
    group.setAttribute("aria-label", "Examples");
    elements.lensControl.setAttribute("aria-label", "Examples");
    document.getElementById("contextTitle").textContent = "About the example";
  }
  data.patients = patientManifest.patients ?? [];
  data.pairs = pairManifest.pairs ?? [];
  data.qcSummary = qcSummary;
  data.fieldIndex = fieldIndex;
  data.similarityIndex = similarityIndex;
  refreshGlobalFieldScales();

  state.selectedScanId = initialScanId();
  resetCameras();
  state.selectedPatientId = selectedScan()?.patient_id ?? null;
  state.patientQuery = state.selectedPatientId ?? "";

  bindControls();
  bindCanvases();
  render();
}

async function loadJson(path) {
  const response = await fetch(path);
  if (!response.ok) {
    throw new Error(`Failed to load ${path}: ${response.status}`);
  }
  return response.json();
}

function cacheElements() {
  for (const id of [
    "statusLine",
    "patientSearch",
    "patientClear",
    "patientResults",
    "methodsOpen",
    "methodsClose",
    "methodOverlay",
    "methodLead",
    "lensControl",
    "meshViewControl",
    "fieldControl",
    "meshUpload",
    "meshUploadClear",
    "meshUploadStatus",
    "meshReset",
    "sphereReset",
    "meshOpacity",
    "meshOpacityValue",
    "meshCanvas",
    "sphereCanvas",
    "temporalDial",
    "contextGrid",
    "contextPanel",
    "contextMeta",
    "meshPaneTitle",
    "meshTitle",
    "meshMeta",
    "sphereTitle",
    "sphereMeta",
    "dossierToggle",
    "dossierClose",
    "dossierTitle",
    "dossierList",
    "claimBoundary",
    "warningCount",
    "qcWarnings",
    "methodCards"
  ]) {
    elements[id] = document.getElementById(id);
  }
  elements.dossierPane = document.querySelector(".dossier-pane");
  elements.methodSheet = document.querySelector(".method-sheet");
}

function bindControls() {
  elements.patientSearch.addEventListener("input", (event) => {
    state.patientQuery = event.target.value;
    state.searchOpen = true;
    renderPatientResults();
  });
  elements.patientSearch.addEventListener("focus", () => {
    state.searchOpen = true;
    renderPatientResults();
  });
  elements.patientSearch.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      state.searchOpen = false;
      elements.patientResults.hidden = true;
      elements.patientSearch.blur();
    }
  });
  elements.patientClear.addEventListener("click", () => {
    state.patientQuery = "";
    state.searchOpen = true;
    elements.patientSearch.value = "";
    elements.patientSearch.focus();
    renderPatientResults();
  });
  document.addEventListener("pointerdown", (event) => {
    if (!event.target.closest(".patient-search")) {
      state.searchOpen = false;
      elements.patientResults.hidden = true;
    }
  });
  elements.lensControl.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-lens]");
    if (!button) return;
    state.lensKey = button.dataset.lens;
    const current = data.patientCatalog.find((patient) => patient.patient_id === state.selectedPatientId);
    if (!current || !patientMatchesLens(current)) {
      const next = patientSearchResults("", 1)[0];
      if (next) selectPatient(next.patient_id);
      return;
    }
    render();
  });
  elements.meshViewControl.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-view]");
    if (!button || button.disabled) return;
    state.viewKey = button.dataset.view;
    state.hoverIndex = null;
    render();
  });
  elements.fieldControl.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-field]");
    if (!button || button.disabled) return;
    state.channelKey = button.dataset.field;
    render();
  });
  elements.meshUpload.addEventListener("change", async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    await loadLocalStl(file);
    event.target.value = "";
  });
  elements.meshUploadClear.addEventListener("click", () => {
    clearLocalUpload();
  });
  elements.meshOpacity.addEventListener("input", (event) => {
    const opacity = Number(event.target.value) / 100;
    state.mesh.opacity = opacity;
    state.sphere.opacity = opacity;
    updateOpacityReadout();
    renderScene();
  });
  elements.meshReset.addEventListener("click", () => {
    resetCameras();
    renderScene();
  });
  elements.sphereReset.addEventListener("click", () => {
    resetCameras();
    renderScene();
  });
  elements.methodsOpen.addEventListener("click", () => {
    openMethods();
  });
  elements.methodsClose.addEventListener("click", () => {
    closeMethods();
  });
  elements.methodOverlay.addEventListener("click", (event) => {
    if (event.target === elements.methodOverlay) {
      closeMethods();
    }
  });
  elements.methodOverlay.addEventListener("keydown", trapMethodFocus);
  elements.dossierClose.addEventListener("click", () => {
    clearProbeSelection({ closeDossier: true });
    renderDossier();
    renderScene();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    if (!elements.methodOverlay.hidden) {
      closeMethods();
      return;
    }
    if (!Number.isInteger(state.selectedVertexIndex)) return;
    clearProbeSelection({ closeDossier: true });
    renderDossier();
    renderScene();
  });
  bindDossierDrag();
}

function openMethods() {
  state.methodReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  elements.methodOverlay.hidden = false;
  requestAnimationFrame(() => {
    elements.methodSheet?.focus();
  });
}

function closeMethods() {
  elements.methodOverlay.hidden = true;
  const focusTarget = state.methodReturnFocus;
  state.methodReturnFocus = null;
  if (focusTarget && document.contains(focusTarget)) {
    focusTarget.focus();
  }
}

function trapMethodFocus(event) {
  if (event.key !== "Tab" || elements.methodOverlay.hidden) return;
  const focusable = [...elements.methodOverlay.querySelectorAll(
    "button, [href], input, select, textarea, [tabindex]:not([tabindex='-1'])"
  )].filter((node) => !node.disabled && node.offsetParent !== null);
  if (!focusable.length) return;
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

function bindCanvases() {
  bindCanvas(elements.meshCanvas, "mesh", state.mesh);
  bindCanvas(elements.sphereCanvas, "sphere", state.sphere);
}

function bindCanvas(canvas, artifactKey, camera) {
  canvas.addEventListener("pointerdown", (event) => {
    event.preventDefault();
    camera.dragging = true;
    camera.moved = false;
    camera.lastX = event.clientX;
    camera.lastY = event.clientY;
    canvas.setPointerCapture(event.pointerId);
  });
  canvas.addEventListener("pointermove", (event) => {
    if (camera.dragging) {
      event.preventDefault();
      const dx = event.clientX - camera.lastX;
      const dy = event.clientY - camera.lastY;
      camera.angle = wrapAngle((camera.angle ?? 0) + dx * ROTATION_DRAG_SPEED);
      camera.pitch = wrapAngle((camera.pitch ?? DEFAULT_CAMERA_PITCH) + dy * ROTATION_DRAG_SPEED);
      camera.lastX = event.clientX;
      camera.lastY = event.clientY;
      if (Math.abs(dx) + Math.abs(dy) > 3) camera.moved = true;
      syncCameras(camera);
      renderScene();
      return;
    }
    const probe = nearestProbe(canvas, artifactKey, event);
    if (!sameProbe(probe, activeHoverProbe())) {
      state.hoverIndex = probe?.index ?? null;
      state.hoverProbeScanId = probe?.scanId ?? null;
      state.hoverStationRatio = probe?.ratio ?? null;
      state.hoverProbeVertices = probe?.vertices ?? null;
      state.hoverProbeBarycentric = probe?.barycentric ?? null;
      renderScene();
    }
  });
  canvas.addEventListener("pointerup", () => {
    if (camera.moved) state.lastDragAt = performance.now();
    camera.dragging = false;
  });
  canvas.addEventListener("pointerleave", () => {
    if (state.hoverIndex !== null && !camera.dragging) {
      state.hoverIndex = null;
      state.hoverProbeScanId = null;
      state.hoverStationRatio = null;
      state.hoverProbeVertices = null;
      state.hoverProbeBarycentric = null;
      renderScene();
    }
  });
  canvas.addEventListener("wheel", (event) => {
    event.preventDefault();
    camera.zoom = clamp(camera.zoom + (event.deltaY < 0 ? 0.08 : -0.08), 0.62, 1.8);
    syncCameras(camera);
    renderScene();
  }, { passive: false });
  canvas.addEventListener("keydown", (event) => {
    const rotateStep = event.shiftKey ? 0.22 : 0.1;
    const zoomStep = event.shiftKey ? 0.14 : 0.08;
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      camera.angle = wrapAngle((camera.angle ?? 0) - rotateStep);
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      camera.angle = wrapAngle((camera.angle ?? 0) + rotateStep);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      camera.pitch = wrapAngle((camera.pitch ?? DEFAULT_CAMERA_PITCH) - rotateStep);
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      camera.pitch = wrapAngle((camera.pitch ?? DEFAULT_CAMERA_PITCH) + rotateStep);
    } else if (event.key === "=" || event.key === "+") {
      event.preventDefault();
      camera.zoom = clamp(camera.zoom + zoomStep, 0.62, 1.8);
    } else if (event.key === "-") {
      event.preventDefault();
      camera.zoom = clamp(camera.zoom - zoomStep, 0.62, 1.8);
    } else if (event.key === "0" || event.key.toLowerCase() === "r") {
      event.preventDefault();
      resetCameras();
      renderScene();
      return;
    } else {
      return;
    }
    syncCameras(camera);
    renderScene();
  });
  canvas.addEventListener("click", (event) => {
    if (performance.now() - state.lastDragAt < 180 || camera.moved) return;
    const probe = nearestProbe(canvas, artifactKey, event);
    if (!probe) {
      clearProbeSelection({ closeDossier: true });
      renderScene();
      renderDossier();
      return;
    }
    if (sameProbe(probe, activeSelectedProbe())) {
      clearProbeSelection({ closeDossier: true });
      renderScene();
      renderDossier();
      return;
    }
    state.hoverIndex = probe.index;
    state.hoverProbeScanId = probe.scanId;
    state.hoverStationRatio = probe.ratio ?? null;
    state.hoverProbeVertices = probe.vertices ?? null;
    state.hoverProbeBarycentric = probe.barycentric ?? null;
    state.selectedVertexIndex = probe.index;
    state.selectedProbeScanId = probe.scanId;
    state.selectedStationRatio = probe.ratio ?? null;
    state.selectedProbeVertices = probe.vertices ?? null;
    state.selectedProbeBarycentric = probe.barycentric ?? null;
    openDossierAt(event);
    renderScene();
  });
}

function bindDossierDrag() {
  elements.dossierToggle.addEventListener("pointerdown", (event) => {
    if (!state.dossierOpen) return;
    const rect = elements.dossierPane.getBoundingClientRect();
    state.dossier.dragging = true;
    state.dossier.moved = false;
    state.dossier.dragX = event.clientX - rect.left;
    state.dossier.dragY = event.clientY - rect.top;
    elements.dossierToggle.setPointerCapture(event.pointerId);

    const move = (moveEvent) => {
      if (!state.dossier.dragging) return;
      moveEvent.preventDefault();
      state.dossier.moved = true;
      state.dossier.x = clamp(moveEvent.clientX - state.dossier.dragX, 12, window.innerWidth - rect.width - 12);
      state.dossier.y = clamp(moveEvent.clientY - state.dossier.dragY, 12, window.innerHeight - rect.height - 12);
      applyDossierPosition();
    };
    const stop = () => {
      state.dossier.dragging = false;
      elements.dossierToggle.removeEventListener("pointermove", move);
      elements.dossierToggle.removeEventListener("pointerup", stop);
      elements.dossierToggle.removeEventListener("pointercancel", stop);
    };
    elements.dossierToggle.addEventListener("pointermove", move);
    elements.dossierToggle.addEventListener("pointerup", stop);
    elements.dossierToggle.addEventListener("pointercancel", stop);
  });
}

function render() {
  const selected = selectedScan();
  normalizeViewState(selected);
  document.body.dataset.surfaceView = state.viewKey;
  document.body.dataset.sphereState = artifactState(selected, "sphere").displayable ? "ready" : "missing";
  renderControls();
  renderStatus();
  renderPatientResults();
  renderScene();
  renderFrameSelector();
  renderContext();
  renderDossier();
  renderWarnings();
  renderMethods();
}

function renderControls() {
  const scan = selectedScan();
  elements.patientSearch.value = state.patientQuery;
  elements.meshOpacity.value = String(Math.round(clamp(state.mesh.opacity, 0, 1) * 100));
  updateOpacityReadout();
  renderLensControls();
  renderFieldControls();
  renderUploadStatus();
  for (const button of elements.meshViewControl.querySelectorAll("button[data-view]")) {
    const disabled = button.dataset.view === "compare_ct" && (isDemo(scan) || scan?.scan_type === "local_upload");
    const active = button.dataset.view === state.viewKey;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
    button.disabled = disabled;
    button.title = disabled ? "Sequence mode requires a cataloged series of scans." : "";
  }
}

function updateOpacityReadout() {
  const value = Math.round(clamp(state.mesh.opacity, 0, 1) * 100);
  if (elements.meshOpacityValue) elements.meshOpacityValue.value = `${value}%`;
  if (elements.meshOpacity) elements.meshOpacity.style.setProperty("--opacity-progress", `${value}%`);
}

function renderUploadStatus() {
  const scan = state.localUpload.scan;
  elements.meshUploadClear.hidden = !scan;
  elements.meshUploadStatus.textContent = state.localUpload.status;
}

function artifactState(scan, artifactKey = "mesh") {
  const artifact = displayArtifactState(scan, artifactKey);
  // Converting the indexed demo mesh to STL would break the shared vertex order.
  if (isDemo(scan) && artifact.status === "synthetic_fixture") return artifact;
  if (artifactKey === "mesh" && lazySourceMeshAvailable(scan, artifact)) {
    return lazySourceMeshState(scan, artifact);
  }
  const cached = artifact.path ? meshCache.get(artifact.path) : null;
  const missingOrFailed = !artifact.displayable || cached?.status === "error";
  const staleSphere = artifactKey === "sphere" && artifact.displayable && !sphereCatalogMetadataIsCurrent(scan);
  if (artifactKey === "sphere" && (missingOrFailed || staleSphere) && lazyConformalSphereAvailable(scan, artifact)) {
    return {
      ...artifact,
      path: lazyConformalSpherePath(scan),
      status: "lazy_conformal_sphere",
      displayable: true,
      blocked: false,
      lazy: true,
      reason: "A source mesh exists; the local preview server will generate the canonical sphere artifact when this scan is viewed."
    };
  }
  return artifact;
}

function sphereCatalogMetadataIsCurrent(scan) {
  const status = scan?.artifact_status?.sphere ?? {};
  const schema = scan?.sphere_schema_version ?? status.schema_version ?? null;
  const qualitySchema = scan?.sphere_quality_schema_version ?? status.quality_schema_version ?? null;
  const family = scan?.sphere_pipeline_family ?? status.pipeline_family ?? null;
  const frame = scan?.sphere_coordinate_frame ?? status.coordinate_frame ?? null;
  const displaySupport = scan?.sphere_display_support ?? status.display_support ?? null;
  const fields = new Set(scan?.sphere_field_names ?? scan?.field_names ?? status.field_names ?? []);
  return schema === CURRENT_SPHERE_SCHEMA_VERSION
    && metadataIsCurrentOrAbsent(qualitySchema, CURRENT_SPHERE_QUALITY_SCHEMA_VERSION)
    && metadataIsCurrentOrAbsent(family, CURRENT_SPHERE_PIPELINE_FAMILY)
    && metadataIsCurrentOrAbsent(frame, CURRENT_SPHERE_COORDINATE_FRAME)
    && displaySupport === "physical_surface_only"
    && REQUIRED_FIELDS.every((field) => fields.has(field));
}

function metadataIsCurrentOrAbsent(value, currentValue) {
  return value == null || value === "" || value === currentValue;
}

function lazySourceMeshState(scan, artifact) {
  return {
    ...artifact,
    path: lazySourceMeshPath(scan),
    status: "lazy_source_stl",
    displayable: true,
    blocked: false,
    lazy: true,
    reason: "No stored display derivative exists; the local preview server will stream the source STL and the browser will parse real triangles on demand."
  };
}

function lazyConformalSphereAvailable(scan, artifact) {
  return Boolean(
    scan?.scan_id &&
    scan.scan_type !== "local_upload" &&
    scan.source_dataset === SOURCE_DATASET_KEY &&
    artifact?.sourcePath
  );
}

function lazyConformalSpherePath(scan) {
  return `${LAZY_CONFORMAL_SPHERE_ENDPOINT}?scan_id=${encodeURIComponent(scan.scan_id)}`;
}

function lazySourceMeshAvailable(scan, artifact) {
  return Boolean(
    scan?.scan_id &&
    scan.scan_type !== "local_upload" &&
    scan.source_dataset === SOURCE_DATASET_KEY &&
    artifact?.sourcePath
  );
}

function lazySourceMeshPath(scan) {
  return `${LAZY_SOURCE_MESH_ENDPOINT}?scan_id=${encodeURIComponent(scan.scan_id)}`;
}

function renderStatus() {
  const scan = selectedScan();
  const mesh = artifactState(scan, "mesh");
  const sphere = artifactState(scan, "sphere");
  const fields = sphereFieldAvailability(scan).filter((field) => field.displayable).length;
  const sphereCache = sphere.path ? meshCache.get(sphere.path) : null;
  const sphereText = sphere.status === "lazy_conformal_sphere"
    ? (sphereCache?.status === "loading" ? "canonical sphere building" : "canonical sphere on demand")
    : sphere.displayable ? `sphere map ready - ${fields}/${CHANNELS.length} fields` : sphere.status ?? "sphere map pending";
  const meshText = mesh.displayable ? (mesh.status === "lazy_source_stl" ? "mesh ready - source STL" : "mesh ready") : "source only";
  const lensText = `${labelFor(LENSES, state.lensKey)} ${lensCount(state.lensKey)}`;
  elements.statusLine.replaceChildren(
    statusChip(scanHeading(scan), "identity"),
    statusChip(meshText, mesh.displayable ? "ready" : "pending"),
    statusChip(sphereText, sphere.displayable ? (sphere.status === "lazy_conformal_sphere" ? "lazy" : "ready") : "pending"),
    statusChip(lensText, "neutral")
  );
}

function statusChip(text, tone = "neutral") {
  const chip = document.createElement("span");
  chip.className = `status-chip ${tone}`;
  chip.textContent = text || "No scan";
  return chip;
}

function renderLensControls() {
  const lenses = data.demoOnly ? LENSES.slice(0, 1) : LENSES;
  elements.lensControl.replaceChildren(...lenses.map(([key, label]) => {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.lens = key;
    button.className = key === state.lensKey ? "active" : "";
    button.setAttribute("aria-pressed", String(key === state.lensKey));
    button.innerHTML = `<span>${label}</span><i>${lensCount(key)}</i>`;
    return button;
  }));
}

function renderFieldControls() {
  const scan = selectedScan();
  const availability = sphereFieldAvailability(scan);
  const available = availability.filter((field) => field.displayable).map((field) => field.channelKey);
  const byChannel = new Map(availability.map((field) => [field.channelKey, field]));
  if (!available.includes(state.channelKey) && available.length) {
    state.channelKey = available.includes("radius") ? "radius" : available[0];
  }
  elements.fieldControl.replaceChildren(...CHANNELS.map(([key, label]) => {
    const meta = fieldChannelMeta(key, scan);
    const fieldState = byChannel.get(key) ?? {
      channelKey: key,
      displayable: false,
      status: "missing",
      reason: "No field status is available."
    };
    const ready = fieldState.displayable;
    const statusClass = ready ? "available" : fieldState.status === "loading" ? "pending" : "missing";
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.field = key;
    button.dataset.status = fieldState.status;
    button.className = `${key === state.channelKey && ready ? "active" : ""} ${statusClass}`;
    button.disabled = !ready;
    button.setAttribute("aria-pressed", String(key === state.channelKey && ready));
    button.setAttribute("aria-label", ready
      ? `${label}: available. ${fieldLegendText(key)}`
      : `${label}: ${statusClass}. ${fieldState.reason ?? "Not displayable for this canonical sphere artifact."}`);
    button.innerHTML = `<i aria-hidden="true"></i><span class="field-label">${meta.shortLabel ?? label}</span><small>${meta.unit}</small>`;
    button.title = ready
      ? `${label}: ${fieldLegendText(key)}`
      : fieldState.reason ?? `${label} is not displayable for this canonical sphere artifact.`;
    return button;
  }));
}

function renderPatientResults() {
  elements.patientResults.hidden = !state.searchOpen;
  const results = patientSearchResults(state.patientQuery, 10);
  if (!results.length) {
    elements.patientResults.replaceChildren(emptyState(data.demoOnly ? "No matching example." : "No matching patient."));
    return;
  }
  elements.patientResults.replaceChildren(...results.map((patient) => {
    const realReady = patientScans(patient.patient_id).filter((scan) => scan.scan_type === "real_ct" && artifactState(scan, "mesh").displayable).length;
    const sphereReady = patientScans(patient.patient_id).filter((scan) => displayArtifactState(scan, "sphere").displayable).length;
    const button = document.createElement("button");
    button.type = "button";
    button.role = "option";
    button.className = `search-result${patient.patient_id === state.selectedPatientId ? " active" : ""}`;
    button.innerHTML = `
      <span>
        <strong>${patient.patient_id}</strong>
        <em>${patient.is_demo ? "Synthetic example" : `${patient.external_label_summary} - ${patient.real_scan_count} CT`}</em>
      </span>
      <i>${realReady || "source"} mesh${sphereReady ? ` / ${sphereReady} sphere map${sphereReady === 1 ? "" : "s"}` : ""}</i>
    `;
    if (patient.is_demo) button.querySelector("i").remove();
    button.addEventListener("click", () => selectPatient(patient.patient_id));
    return button;
  }));
}

function renderScene() {
  renderAorta();
  renderSphere();
}

function scheduleLoadingFrame() {
  if (state.loadingFrame || ![...meshCache.values()].some((entry) => entry?.status === "loading")) return;
  state.loadingFrame = requestAnimationFrame(() => {
    state.loadingFrame = null;
    if ([...meshCache.values()].some((entry) => entry?.status === "loading")) renderScene();
  });
}

function renderAorta() {
  const scan = selectedScan();
  const canvas = prepareCanvas(elements.meshCanvas);
  drawGrid(canvas.ctx, canvas.width, canvas.height);
  elements.meshPaneTitle.textContent = state.viewKey === "compare_ct" ? "Aorta sequence" : "Aorta";
  if (state.viewKey === "compare_ct") {
    renderSequenceCanvas(canvas, "mesh");
    return;
  }
  renderSingleCanvas(canvas, scan, "mesh");
}

function renderSphere() {
  const scan = selectedScan();
  const canvas = prepareCanvas(elements.sphereCanvas);
  drawGrid(canvas.ctx, canvas.width, canvas.height);
  elements.sphereTitle.textContent = isDemo(scan) ? "Synthetic spherical projection"
    : state.viewKey === "compare_ct" ? "Canonical sphere sequence" : `Canonical sphere ${historyStopLabel(scan)}`;
  if (state.viewKey === "compare_ct") {
    renderSequenceCanvas(canvas, "sphere");
    return;
  }
  renderSingleCanvas(canvas, scan, "sphere");
}

function renderSingleCanvas(canvas, scan, artifactKey) {
  const artifact = artifactState(scan, artifactKey);
  const meta = artifactKey === "mesh" ? elements.meshMeta : elements.sphereMeta;
  if (!artifact.displayable) {
    drawBlocked(canvas.ctx, canvas.width, canvas.height, artifactKey === "mesh" ? "Mesh derivative pending" : "Canonical sphere pending", [
      artifact.reason,
      artifact.sourcePath ? "source mesh ready" : "source mesh missing"
    ]);
    meta.textContent = `${artifact.status ?? "missing"} - ${artifact.reason ?? "artifact unavailable"}`;
    return;
  }
  const cached = meshCache.get(artifact.path);
  if (!cached) {
    loadMesh(artifact.path);
    drawLoadingState(canvas.ctx, canvas.width, canvas.height, loadingTitle(artifactKey, artifact), loadingLines(scan, artifactKey, artifact));
    meta.textContent = `${scanHeading(scan)} - loading`;
    return;
  }
  if (cached.status === "loading") {
    drawLoadingState(canvas.ctx, canvas.width, canvas.height, loadingTitle(artifactKey, artifact), loadingLines(scan, artifactKey, artifact));
    meta.textContent = `${scanHeading(scan)} - loading`;
    return;
  }
  if (cached.status === "error") {
    drawBlocked(
      canvas.ctx,
      canvas.width,
      canvas.height,
      artifactKey === "mesh" ? "Aorta mesh unavailable" : "Canonical sphere unavailable",
      artifactLoadErrorLines(scan, artifactKey, artifact, cached.error)
    );
    meta.textContent = `${scanHeading(scan)} - ${artifact.status === "lazy_conformal_sphere" ? "on-demand generation failed" : "load failed"}`;
    return;
  }
  const camera = artifactKey === "mesh" ? state.mesh : state.sphere;
  const field = artifactKey === "sphere" ? sphereFieldPayload(cached.mesh, scan) : null;
  const options = projectionOptions(artifactKey);
  const probeContext = compatibleProbeContext(scan, artifactKey, cached.mesh);
  const renderOptions = { ...options, artifactKey, probeContext, stationContour: Boolean(probeContext) };
  drawMesh(canvas.ctx, canvas.width, canvas.height, cached.mesh, camera, null, field, renderOptions);
  drawProbe(canvas.ctx, canvas.width, canvas.height, cached.mesh, camera, artifactKey, null, renderOptions);
  if (artifactKey === "sphere") {
    renderFieldLegend(meta, scan, field, cached.mesh);
  } else {
    meta.textContent = `${scanHeading(scan)} - ${compactCounts(scan, cached.mesh)} - ${artifact.status === "lazy_source_stl" ? "display mesh parsed from source STL on demand" : "indexed triangle JSON"}`;
  }
}

function renderSequenceCanvas(canvas, artifactKey) {
  const selected = selectedScan();
  const targets = sequencePathStops(selected);
  if (targets.length < 2) {
    drawBlocked(canvas.ctx, canvas.width, canvas.height, "No sequence path", [
      selected?.scan_type === "local_upload"
        ? "Local STL uploads are single surfaces until the canonical sphere exporter processes them."
        : "This patient has fewer than two cataloged temporal states.",
      "Sequence mode uses the same cataloged path for aorta and sphere panes."
    ]);
    sequenceMeta(artifactKey, "sequence unavailable");
    return;
  }
  const loading = [];
  const ready = [];
  for (const scan of targets) {
    const artifact = artifactState(scan, artifactKey);
    if (!artifact.displayable) continue;
    const cached = meshCache.get(artifact.path);
    if (!cached) {
      if (shouldAutoloadSequenceArtifact(scan, artifact, artifactKey)) {
        loading.push(scan);
        loadMesh(artifact.path);
      }
    } else if (cached.status === "ready") {
      ready.push({ scan, mesh: cached.mesh });
    }
  }
  const area = sequenceArea(canvas.width, canvas.height, targets.length, artifactKey);
  const gutter = 12;
  const slot = (area.width - gutter * (targets.length - 1)) / targets.length;
  const meshes = ready.map((item) => item.mesh);
  const bounds = artifactKey === "mesh" ? meshSetBounds(meshes) : null;
  const readyById = new Map(ready.map((item) => [item.scan.scan_id, item]));
  const sequenceScale = artifactKey === "sphere" ? sequenceFieldDisplayScale(ready, state.channelKey) : null;

  targets.forEach((scan, index) => {
    const viewport = {
      x: area.x + index * (slot + gutter),
      y: area.y,
      width: slot,
      height: area.height
    };
    const active = scan.scan_id === state.selectedScanId;
    drawTemporalGuide(canvas.ctx, viewport, active);
    const item = readyById.get(scan.scan_id);
    if (item) {
      const field = artifactKey === "sphere" ? sphereFieldPayload(item.mesh, scan, sequenceScale) : null;
      const camera = sequenceCamera(artifactKey, active, targets.length);
      const probeContext = compatibleProbeContext(scan, artifactKey, item.mesh);
      const renderOptions = {
        viewport,
        artifactKey,
        scaleMultiplier: artifactKey === "sphere" ? 0.86 : 1,
        startColor: active ? "#d9efeb" : "#eef1ef",
        endColor: active ? "#087f7a" : "#677a75",
        probeContext,
        stationContour: Boolean(probeContext),
        compactProbe: true
      };
      drawMesh(canvas.ctx, canvas.width, canvas.height, item.mesh, camera, bounds, field, renderOptions);
      drawProbe(canvas.ctx, canvas.width, canvas.height, item.mesh, camera, artifactKey, bounds, renderOptions);
    } else {
      drawSequencePlaceholder(canvas.ctx, viewport, scan, artifactKey);
    }
    drawLabelChip(canvas.ctx, viewport, scan, active);
  });

  const readyCount = ready.length;
  const missingCount = targets.length - readyCount - loading.length;
  const field = artifactKey === "sphere"
    ? sphereFieldPayload(readyById.get(selected.scan_id)?.mesh, selected, sequenceScale)
    : null;
  const statusParts = [
    `${readyCount}/${targets.length} ready`,
    loading.length ? `${loading.length} loading` : null,
    missingCount ? `${missingCount} pending` : null
  ].filter(Boolean).join(" - ");
  sequenceMeta(
    artifactKey,
    artifactKey === "sphere"
      ? `${selected.patient_id}: ${statusParts} sphere maps - selected ${historyStopLabel(selected)} - ${field ? fieldDisplayCaption(field) : fieldLegendText(state.channelKey)}`
      : `${selected.patient_id}: ${statusParts} aorta meshes - selected ${historyStopLabel(selected)}`,
    artifactKey === "sphere" ? { field, scan: selected, mesh: readyById.get(selected.scan_id)?.mesh, statusText: `${selected.patient_id}: ${statusParts}` } : null
  );
}

function shouldAutoloadSequenceArtifact(scan, artifact, artifactKey) {
  return Boolean(scan && artifact?.displayable && artifactKey);
}

function sequenceMeta(artifactKey, text, details = null) {
  if (artifactKey === "sphere") {
    renderSequenceFieldLegend(elements.sphereMeta, details?.scan ?? selectedScan(), details?.field ?? null, details?.mesh ?? null, details?.statusText ?? text);
  } else {
    elements.meshMeta.textContent = text;
  }
}

function renderFrameSelector() {
  const scan = selectedScan();
  if (scan?.scan_type === "local_upload") {
    const empty = document.createElement("div");
    empty.className = "frame-shelf frame-shelf-empty";
    empty.textContent = "Local STL upload - surface only - canonical sphere pending";
    elements.temporalDial.replaceChildren(empty);
    return;
  }
  const stops = patientStops(scan?.patient_id);
  if (!scan || stops.length < 2) {
    const empty = document.createElement("div");
    empty.className = "frame-shelf frame-shelf-empty";
    empty.textContent = isDemo(scan) ? "Synthetic example · no patient data"
      : scan ? "Temporal path pending for this patient" : "Select a patient";
    elements.temporalDial.replaceChildren(empty);
    return;
  }
  const shelf = document.createElement("div");
  shelf.className = "frame-shelf";
  shelf.tabIndex = 0;
  shelf.setAttribute("role", "slider");
  shelf.setAttribute("aria-label", "Temporal frame selector");
  shelf.setAttribute("aria-valuemin", "0");
  shelf.setAttribute("aria-valuemax", String(stops.length - 1));
  const activeIndex = Math.max(0, stops.findIndex((stop) => stop.scan_id === state.selectedScanId));
  shelf.setAttribute("aria-valuenow", String(activeIndex));
  shelf.setAttribute("aria-valuetext", frameAria(stops[activeIndex]));

  const activeRatio = temporalRatio(stops[activeIndex], activeIndex, stops);
  const svg = createSvg("svg", {
    class: "frame-arc",
    viewBox: `0 0 ${FRAME_ARC.width} ${FRAME_ARC.height}`,
    "aria-hidden": "true"
  });
  svg.append(
    frameArcDefs(),
    createSvg("path", { class: "frame-arc-hit", d: frameArcPath(0, 1) }),
    createSvg("path", { class: "frame-arc-base", d: frameArcPath(0, 1), "marker-end": `url(#${FRAME_ARC_ARROW_ID})` }),
    createSvg("path", { class: "frame-arc-progress", d: frameArcPath(0, activeRatio) })
  );
  const nodes = createSvg("g", { class: "frame-nodes" });
  const frameStopIds = new Set(featuredFrameStops(stops).map((stop) => stop.scan_id));
  stops.forEach((stop, index) => {
    const ratio = temporalRatio(stop, index, stops);
    const point = frameArcPoint(ratio);
    const inner = frameArcPoint(ratio, stop.scan_type === "fea_synthetic" ? -6 : -9);
    const outer = frameArcPoint(ratio, stop.scan_type === "fea_synthetic" ? 6 : 9);
    svg.append(createSvg("line", {
      class: `frame-arc-tick ${stop.scan_type === "fea_synthetic" ? "synthetic" : "real"}${stop.scan_id === state.selectedScanId ? " active" : ""}`,
      x1: inner.x,
      y1: inner.y,
      x2: outer.x,
      y2: outer.y
    }));
    nodes.append(frameNode(stop, index, stops, stop.scan_id === state.selectedScanId, frameStopIds.has(stop.scan_id)));
  });
  const activePoint = frameArcPoint(activeRatio);
  svg.append(
    nodes,
    createSvg("circle", { class: "frame-nearest-ring", cx: activePoint.x, cy: activePoint.y, r: 9 }),
    createSvg("circle", { class: "frame-thumb-halo", cx: activePoint.x, cy: activePoint.y, r: 12 }),
    createSvg("circle", { class: "frame-thumb", cx: activePoint.x, cy: activePoint.y, r: 4 }),
    createSvg("text", { class: "frame-hover-label", x: activePoint.x, y: activePoint.y - 16 })
  );

  const summary = frameSummary(stops);
  const readout = document.createElement("div");
  readout.className = "frame-readout";
  readout.textContent = frameReadoutText(stops[activeIndex], stops, "selected");
  shelf.append(summary, svg, readout);
  bindFrameShelf(shelf, stops);
  updateFramePreview(shelf, stops, activeRatio, { mode: "selected" });
  elements.temporalDial.replaceChildren(shelf);
}

function frameSummary(stops) {
  const summary = document.createElement("div");
  summary.className = "frame-summary";
  const first = stops[0];
  const last = stops[stops.length - 1];
  const endpoints = [
    ["start", first],
    ["end", last]
  ];
  const middle = document.createElement("strong");
  middle.textContent = pathCompositionText(stops);
  for (const [position, scan] of endpoints) {
    const label = document.createElement("span");
    label.className = `frame-endpoint ${position}`;
    label.textContent = frameButtonLabel(scan);
    summary.append(label);
  }
  summary.append(middle);
  return summary;
}

function frameArcDefs() {
  const defs = createSvg("defs");
  const marker = createSvg("marker", {
    id: FRAME_ARC_ARROW_ID,
    class: "frame-arc-arrow",
    viewBox: "0 0 10 10",
    refX: "8.5",
    refY: "5",
    markerWidth: "7",
    markerHeight: "7",
    orient: "auto",
    markerUnits: "strokeWidth"
  });
  marker.append(createSvg("path", { d: "M 1 1 L 9 5 L 1 9 z" }));
  defs.append(marker);
  return defs;
}

function featuredFrameStops(stops, targetCount = 7) {
  if (stops.length <= targetCount) return stops;
  const featured = [];
  const seen = new Set();
  for (let i = 0; i < targetCount; i += 1) {
    const index = Math.round((i / Math.max(targetCount - 1, 1)) * (stops.length - 1));
    const stop = stops[index];
    if (stop && !seen.has(stop.scan_id)) {
      featured.push(stop);
      seen.add(stop.scan_id);
    }
  }
  for (const stop of stops) {
    if (featured.length >= targetCount) break;
    if (!seen.has(stop.scan_id)) {
      featured.push(stop);
      seen.add(stop.scan_id);
    }
  }
  return featured.sort((a, b) => stops.indexOf(a) - stops.indexOf(b));
}

function frameNode(stop, index, stops, selected, featured = false) {
  const ratio = temporalRatio(stop, index, stops);
  const point = frameArcPoint(ratio);
  const real = stop.scan_type === "real_ct";
  const meshReady = artifactState(stop, "mesh").displayable;
  const sphereArtifact = artifactState(stop, "sphere");
  const sphereReady = displayArtifactState(stop, "sphere").displayable;
  const sphereLazy = !sphereReady && sphereArtifact.status === "lazy_conformal_sphere";
  const group = createSvg("g", {
    class: `frame-node${featured ? " frame-stop" : ""} ${real ? "real" : "synthetic"} ${meshReady ? "mesh-ready" : "mesh-missing"} ${sphereReady ? "sphere-ready" : sphereLazy ? "sphere-lazy" : "sphere-missing"}${selected ? " selected" : ""}`,
    "data-scan-id": stop.scan_id
  });
  group.append(
    createSvg("circle", { class: "frame-node-dot", cx: point.x, cy: point.y, r: real ? 5.5 : 2.8 })
  );
  return group;
}

function bindFrameShelf(shelf, stops) {
  let dragging = false;
  let lastLiveScrubAt = 0;
  const activeIndex = Math.max(0, stops.findIndex((stop) => stop.scan_id === state.selectedScanId));
  let preview = {
    ratio: temporalRatio(stops[activeIndex], activeIndex, stops),
    stop: stops[activeIndex]
  };
  const previewAt = (event, mode) => {
    const ratio = frameRatioFromPointer(shelf, event);
    preview = updateFramePreview(shelf, stops, ratio, { mode });
    if (mode === "dragging") {
      const previousScanId = state.selectedScanId;
      lastLiveScrubAt = liveScrubScan(preview?.stop, lastLiveScrubAt);
      if (state.selectedScanId !== previousScanId) {
        updateFrameSelectionClasses(shelf);
      }
    }
  };
  const commitPreview = () => {
    const next = preview?.stop;
    if (next && next.scan_id !== state.selectedScanId) selectScan(next);
  };
  shelf.addEventListener("wheel", (event) => {
    event.preventDefault();
    const active = Math.max(0, stops.findIndex((stop) => stop.scan_id === state.selectedScanId));
    const direction = (event.deltaY || event.deltaX) > 0 ? 1 : -1;
    selectScan(stops[clamp(active + direction, 0, stops.length - 1)]);
  }, { passive: false });
  const stop = () => {
    if (dragging) {
      commitPreview();
      updateFrameSelectionClasses(shelf);
      const activeIndex = Math.max(0, stops.findIndex((stop) => stop.scan_id === state.selectedScanId));
      updateFramePreview(shelf, stops, temporalRatio(stops[activeIndex], activeIndex, stops), { mode: "selected" });
    }
    dragging = false;
    document.removeEventListener("pointerup", stop);
    document.removeEventListener("pointercancel", stop);
  };
  shelf.addEventListener("pointermove", (event) => {
    if (dragging) {
      event.preventDefault();
      previewAt(event, "dragging");
    } else if (event.pointerType !== "touch") {
      previewAt(event, "hover");
    }
  });
  shelf.addEventListener("pointerdown", (event) => {
    dragging = true;
    shelf.setPointerCapture(event.pointerId);
    document.addEventListener("pointerup", stop);
    document.addEventListener("pointercancel", stop);
    previewAt(event, "dragging");
  });
  shelf.addEventListener("pointerup", stop);
  shelf.addEventListener("pointercancel", stop);
  shelf.addEventListener("pointerleave", () => {
    if (!dragging) {
      const activeIndex = Math.max(0, stops.findIndex((stop) => stop.scan_id === state.selectedScanId));
      updateFramePreview(shelf, stops, temporalRatio(stops[activeIndex], activeIndex, stops), { mode: "selected" });
    }
  });
  shelf.addEventListener("keydown", (event) => {
    const active = Math.max(0, stops.findIndex((stop) => stop.scan_id === state.selectedScanId));
    if (event.key === "ArrowLeft" || event.key === "ArrowDown") {
      event.preventDefault();
      selectScan(stops[Math.max(0, active - 1)]);
    } else if (event.key === "ArrowRight" || event.key === "ArrowUp") {
      event.preventDefault();
      selectScan(stops[Math.min(stops.length - 1, active + 1)]);
    } else if (event.key === "Home") {
      event.preventDefault();
      selectScan(stops[0]);
    } else if (event.key === "End") {
      event.preventDefault();
      selectScan(stops[stops.length - 1]);
    }
  });
}

function updateFrameSelectionClasses(shelf) {
  for (const node of shelf.querySelectorAll(".frame-node")) {
    const scanId = node.getAttribute("data-scan-id");
    node.classList.toggle("selected", scanId === state.selectedScanId);
  }
}

function liveScrubScan(scan, lastLiveScrubAt) {
  if (!scan || scan.scan_id === state.selectedScanId || !scrubFrameReady(scan)) return lastLiveScrubAt;
  const now = performance.now();
  if (now - lastLiveScrubAt < 70) return lastLiveScrubAt;
  state.selectedScanId = scan.scan_id;
  state.selectedPatientId = scan.patient_id;
  clearProbeSelection();
  renderControls();
  renderStatus();
  renderScene();
  renderContext();
  renderDossier();
  renderWarnings();
  return now;
}

function scrubFrameReady(scan) {
  const mesh = artifactState(scan, "mesh");
  const sphere = artifactState(scan, "sphere");
  const meshReady = mesh.path && meshCache.get(mesh.path)?.status === "ready";
  const sphereReady = sphere.path && meshCache.get(sphere.path)?.status === "ready";
  return Boolean(meshReady && sphereReady);
}

function createSvg(tag, attrs = {}) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [key, value] of Object.entries(attrs)) {
    node.setAttribute(key, String(value));
  }
  return node;
}

function frameArcPoint(ratio, offset = 0) {
  const clamped = clamp(ratio, 0, 1);
  return {
    x: FRAME_ARC.startX + (FRAME_ARC.endX - FRAME_ARC.startX) * clamped,
    y: FRAME_ARC.centerY + offset
  };
}

function frameArcPath(startRatio, endRatio) {
  const start = clamp(Math.min(startRatio, endRatio), 0, 1);
  const end = clamp(Math.max(startRatio, endRatio), 0, 1);
  const startPoint = frameArcPoint(start);
  const endPoint = frameArcPoint(Math.max(end, start + 0.001));
  return `M${startPoint.x.toFixed(2)} ${startPoint.y.toFixed(2)} L${endPoint.x.toFixed(2)} ${endPoint.y.toFixed(2)}`;
}

function frameRatioFromPointer(shelf, event) {
  const svg = shelf.querySelector(".frame-arc");
  const rect = svg?.getBoundingClientRect();
  if (!rect) return 0;
  const view = svg.viewBox.baseVal;
  const scale = Math.min(
    rect.width / Math.max(view.width, 1),
    rect.height / Math.max(view.height, 1)
  );
  const contentLeft = rect.left + (rect.width - view.width * scale) / 2;
  const x = view.x + (event.clientX - contentLeft) / Math.max(scale, 1e-6);
  return clamp((x - FRAME_ARC.startX) / Math.max(1, FRAME_ARC.endX - FRAME_ARC.startX), 0, 1);
}

function nearestFrameFromRatio(stops, ratio) {
  if (!stops.length) return null;
  let best = stops[0];
  let bestDistance = Infinity;
  stops.forEach((stop, index) => {
    const distance = Math.abs(temporalRatio(stop, index, stops) - ratio);
    if (distance < bestDistance) {
      best = stop;
      bestDistance = distance;
    }
  });
  return best;
}

function updateFramePreview(shelf, stops, ratio, { mode = "selected" } = {}) {
  const smoothRatio = clamp(ratio, 0, 1);
  const nearest = nearestFrameFromRatio(stops, smoothRatio);
  if (!nearest) return { ratio: smoothRatio, stop: null };
  const point = frameArcPoint(smoothRatio);
  const activeIndex = Math.max(0, stops.findIndex((stop) => stop.scan_id === state.selectedScanId));
  const nearestIndex = Math.max(0, stops.findIndex((stop) => stop.scan_id === nearest.scan_id));
  const progress = shelf.querySelector(".frame-arc-progress");
  const thumbHalo = shelf.querySelector(".frame-thumb-halo");
  const thumb = shelf.querySelector(".frame-thumb");
  progress?.setAttribute("d", frameArcPath(0, smoothRatio));
  thumbHalo?.setAttribute("cx", point.x);
  thumbHalo?.setAttribute("cy", point.y);
  thumb?.setAttribute("cx", point.x);
  thumb?.setAttribute("cy", point.y);
  const nearestPoint = frameArcPoint(temporalRatio(nearest, nearestIndex, stops));
  const nearestRing = shelf.querySelector(".frame-nearest-ring");
  nearestRing?.setAttribute("cx", nearestPoint.x);
  nearestRing?.setAttribute("cy", nearestPoint.y);
  nearestRing?.setAttribute("r", nearest.scan_type === "real_ct" ? 9 : 7);
  const hoverLabel = shelf.querySelector(".frame-hover-label");
  if (hoverLabel) {
    hoverLabel.textContent = nearest.scan_type === "fea_synthetic" || mode !== "selected" ? frameButtonLabel(nearest) : "";
    hoverLabel.setAttribute("x", nearestPoint.x);
    hoverLabel.setAttribute("y", nearestPoint.y - 14);
  }
  for (const node of shelf.querySelectorAll(".frame-node")) {
    const scanId = node.getAttribute("data-scan-id");
    node.classList.toggle("nearest", scanId === nearest.scan_id);
    node.classList.toggle("selected", scanId === state.selectedScanId);
  }
  const readout = shelf.querySelector(".frame-readout");
  if (readout) {
    readout.textContent = frameReadoutText(nearest, stops, mode);
  }
  shelf.setAttribute("aria-valuenow", String(mode === "selected" ? activeIndex : nearestIndex));
  shelf.setAttribute("aria-valuetext", frameAria(nearest));
  return { ratio: smoothRatio, stop: nearest };
}

function frameReadoutText(scan, stops, mode = "selected") {
  const action = mode === "dragging"
    ? scrubFrameReady(scan) ? "live preview" : "release to select"
    : mode === "hover" ? "nearest" : "selected";
  return `${frameButtonLabel(scan)} ${action} | ${sphereReadinessText(stops, { compact: true })}`;
}

function pathCompositionText(stops) {
  const realCount = stops.filter((stop) => stop.scan_type === "real_ct").length;
  const feaCount = stops.filter((stop) => stop.scan_type === "fea_synthetic").length;
  const realText = `${realCount} real CT${realCount === 1 ? "" : "s"}`;
  if (feaCount) return `${realText} / ${feaCount} FEA states`;
  return `${realText} / no FEA states cataloged`;
}

function sphereReadinessText(stops, { compact = false } = {}) {
  const sphereReady = stops.filter((stop) => displayArtifactState(stop, "sphere").displayable).length;
  const sphereLazy = stops.filter((stop) => !displayArtifactState(stop, "sphere").displayable && artifactState(stop, "sphere").status === "lazy_conformal_sphere").length;
  if (compact) {
    return sphereReady === stops.length
      ? "all maps ready"
      : `${sphereReady}/${stops.length} maps ready${sphereLazy ? ` - ${sphereLazy} on demand` : ""}`;
  }
  return sphereReady === stops.length
    ? "all sphere maps ready"
    : `${sphereReady}/${stops.length} sphere maps ready${sphereLazy ? ` - ${sphereLazy} on demand` : ""}`;
}

function renderContext() {
  const scan = selectedScan();
  if (isDemo(scan)) {
    elements.contextMeta.textContent = "Synthetic example";
    const rail = document.createElement("div");
    rail.className = "context-rail";
    const note = document.createElement("section");
    note.className = "path-summary";
    note.textContent = DEMO_DESCRIPTION;
    rail.append(note);
    elements.contextPanel.replaceChildren(rail);
    return;
  }
  const stops = patientStops(scan?.patient_id);
  const readyMesh = stops.filter((stop) => artifactState(stop, "mesh").displayable).length;
  const readySphere = stops.filter((stop) => artifactState(stop, "sphere").displayable).length;
  elements.contextMeta.textContent = `${stops.length} path states - ${readyMesh} mesh - ${readySphere}/${stops.length} sphere maps`;

  const wrapper = document.createElement("div");
  wrapper.className = "context-rail";
  wrapper.append(pathSummary(stops), populationContext(scan));
  elements.contextPanel.replaceChildren(wrapper);
}

function pathSummary(stops) {
  const section = document.createElement("section");
  section.className = "path-summary";
  if (!stops.length) {
    section.append(emptyState("No path for this patient."));
    return section;
  }
  const active = stops.find((stop) => stop.scan_id === state.selectedScanId) ?? stops[0];
  if (active.scan_type === "local_upload") {
    section.innerHTML = `
      <span>Selected</span>
      <strong>Local upload</strong>
      <em>surface only - canonical sphere and fields pending</em>
    `;
    return section;
  }
  const real = stops.filter((stop) => stop.scan_type === "real_ct").length;
  const fea = stops.filter((stop) => stop.scan_type === "fea_synthetic").length;
  const sphere = stops.filter((stop) => artifactState(stop, "sphere").displayable).length;
  const sphereText = sphere === stops.length ? "sphere maps ready" : `${sphere}/${stops.length} sphere maps ready`;
  section.innerHTML = `
    <span>Selected</span>
    <strong>${historyStopLabel(active)}</strong>
    <em>${pathCompositionText(stops)} - ${sphereText}</em>
  `;
  return section;
}

function populationContext(scan) {
  const section = document.createElement("section");
  section.className = "population-context";
  const label = scan?.external_label_name ?? scan?.pathology_status ?? "label pending";
  const header = document.createElement("div");
  header.className = "population-header";
  header.innerHTML = `
    <span class="label-chip ${labelClass(scan)}">${label}</span>
    <strong>Propensity matches</strong>
    <em>${similarityBasis(scan)}</em>
  `;
  const strip = document.createElement("div");
  strip.className = "peer-strip";
  const peers = nearestPeerRows(scan, 4);
  strip.replaceChildren(...(peers.length ? peers.map(peerButton) : [emptyState("No finite peer distances.")]));
  section.replaceChildren(header, strip);
  return section;
}

function peerButton({ peer, distance, detail }) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "peer-chip";
  const tort = Number.isFinite(peer.tortuosity_index) ? `T ${formatMaybe(peer.tortuosity_index)}` : "T missing";
  button.innerHTML = `<strong>${scanHeading(peer)}</strong><span>${formatMaybe(distance)} - ${labelShort(peer)} - ${tort}</span>`;
  button.title = detail ?? "Similarity score.";
  button.addEventListener("click", () => selectScan(peer));
  return button;
}

function renderDossier() {
  const scan = dossierScan();
  elements.dossierPane.hidden = !state.dossierOpen || !scan;
  elements.dossierPane.classList.toggle("open", state.dossierOpen);
  if (!scan) return;
  applyDossierPosition();
  const mesh = artifactState(scan, "mesh");
  const sphere = artifactState(scan, "sphere");
  const patient = data.patientCatalog.find((row) => row.patient_id === scan.patient_id);
  const probe = selectedSurfaceProbeSummary(scan);
  elements.dossierTitle.textContent = scanHeading(scan);
  elements.dossierToggle.setAttribute("aria-expanded", String(state.dossierOpen));
  const rows = isDemo(scan) ? [
    ["Example", scan.label],
    ["Mesh", compactCounts(scan, meshCache.get(mesh.path)?.mesh)],
    ["Sphere frame", sphereFrameSummary(scan)]
  ] : [
    ["Patient", scan.patient_id],
    ["Scan", historyStopLabel(scan)],
    ["Label", scan.external_label_name ?? scan.pathology_status ?? "missing"],
    ["Tortuosity", formatMaybe(scan.tortuosity_index)],
    ["Timing", Number.isFinite(scan.days_from_proc) ? `${scan.days_from_proc} days from procedure` : "missing"],
    ["Mesh", mesh.displayable ? compactCounts(scan) : mesh.status],
    ["Sphere map", sphere.displayable ? `${availableSphereFields(scan).length} fields ready` : sphere.status],
    ["Sphere frame", sphere.displayable ? sphereFrameSummary(scan) : "not available"],
    ["FEA", patient?.fea_source_status === "no_source_fea" ? "no FEA source" : `${patient?.fea_display_count ?? 0}/${patient?.fea_frame_count ?? 0} frames`]
  ];
  if (probe) {
    rows.push(["Surface point", probe]);
  }
  elements.dossierList.replaceChildren(...rows.flatMap(([key, value]) => {
    const dt = document.createElement("dt");
    const dd = document.createElement("dd");
    dt.textContent = key;
    dd.textContent = value ?? "missing";
    return [dt, dd];
  }));
  const claim = document.createElement("p");
  claim.textContent = isDemo(scan) ? DEMO_DESCRIPTION : scan.claim_boundary ?? "Local aorta dataset row; exploratory visualization only.";
  elements.claimBoundary.replaceChildren(claim);
}

function sphereFrameSummary(scan) {
  const frame = scan?.sphere_coordinate_frame
    ?? scan?.artifact_status?.sphere?.coordinate_frame
    ?? null;
  if (frame === "mobius_centered_sh_canonical") return "Mobius-centered SH frame";
  if (frame) return frame.replaceAll("_", " ");
  const schema = scan?.sphere_schema_version ?? scan?.artifact_status?.sphere?.schema_version ?? "";
  return schema.includes(".v2") ? "canonical frame" : "legacy artifact frame";
}

function dossierScan() {
  if (!Number.isInteger(state.selectedVertexIndex) || !state.selectedProbeScanId) return selectedScan();
  return data.scans.find((scan) => scan.scan_id === state.selectedProbeScanId) ?? selectedScan();
}

function renderWarnings() {
  const warnings = qcWarnings(selectedScan());
  elements.warningCount.textContent = String(warnings.length);
  elements.qcWarnings.replaceChildren(...(warnings.length ? warnings.map((warning) => {
    const li = document.createElement("li");
    li.dataset.level = warning.level;
    const code = document.createElement("strong");
    code.textContent = warning.code;
    const message = document.createElement("span");
    message.textContent = warning.message;
    li.replaceChildren(code, message);
    return li;
  }) : [emptyState("No QC warnings for this row.")]));
}

function renderMethods() {
  if (isDemo(selectedScan())) {
    elements.methodLead.textContent = DEMO_DESCRIPTION;
    elements.methodCards.replaceChildren();
    return;
  }
  elements.methodLead.textContent =
    `Catalog source: ${data.scans.length.toLocaleString()} aorta rows and ${data.labels?.row_count ?? 0} label rows. Spherical displays come from archived artifacts or a configured adapter. The coordinate construction and available fields depend on the displayed artifact.`;
  const keys = unique([state.channelKey, sphereDiagnosticsKey(selectedScan())]);
  elements.methodCards.replaceChildren(...keys.map((key) => {
    const card = V4_METHOD_CARDS[key] ?? methodCard(key) ?? data.methodCards.get(key);
    const section = document.createElement("section");
    section.className = "method-card";
    const title = document.createElement("h4");
    title.textContent = card?.label ?? key;
    const definition = document.createElement("p");
    definition.textContent = card?.definition ?? "No method card is available.";
    section.append(title, definition);
    if (card) {
      const details = document.createElement("dl");
      details.className = "method-kv";
      for (const [label, value] of [
        ["Formula", card.formula],
        ["Unit", card.unit],
        ["Display scale", card.display_scale],
        ["Universe", card.universe],
        ["Missingness", card.missingness_rule],
        ["Claim", formatClaimType(card.claim_type)],
        ["Caution", card.caution]
      ]) {
        const dt = document.createElement("dt");
        const dd = document.createElement("dd");
        dt.textContent = label;
        dd.textContent = value ?? "not specified";
        details.append(dt, dd);
      }
      section.append(details);
    }
    return section;
  }));
}

function sphereDiagnosticsKey(scan) {
  const frame = scan?.sphere_coordinate_frame ?? scan?.artifact_status?.sphere?.coordinate_frame;
  return frame === "mobius_centered_sh_canonical" ? "mobius_center_of_mass_norm" : "beltrami_mean";
}

function openDossierAt(event) {
  state.dossier.x = clamp(event.clientX + 14, 12, window.innerWidth - 344);
  state.dossier.y = clamp(event.clientY + 14, 12, window.innerHeight - 320);
  state.dossierOpen = true;
  renderDossier();
}

function applyDossierPosition() {
  if (state.dossier.x === null || state.dossier.y === null) return;
  elements.dossierPane.style.setProperty("--dossier-x", `${state.dossier.x}px`);
  elements.dossierPane.style.setProperty("--dossier-y", `${state.dossier.y}px`);
}

async function loadLocalStl(file) {
  state.localUpload.status = `Parsing ${file.name}...`;
  renderUploadStatus();
  try {
    const arrayBuffer = await file.arrayBuffer();
    const mesh = parseStlArrayBuffer(file.name, arrayBuffer);
    validateDisplayMesh(mesh, file.name);
    const path = `local-upload://${Date.now()}-${file.name}`;
    meshCache.set(path, { status: "ready", mesh });
    const scan = localUploadScan(file, mesh, path);
    state.localUpload.scan = scan;
    state.localUpload.status = `${file.name}: ${mesh.n_faces_display.toLocaleString()} uploaded triangles - canonical sphere pending`;
    state.selectedScanId = scan.scan_id;
    state.selectedPatientId = scan.patient_id;
    state.patientQuery = scan.patient_id;
    state.viewKey = "single";
    state.searchOpen = false;
    clearProbeSelection();
    state.dossierOpen = false;
    resetCameras();
    render();
    generateLocalSphere(file.name, arrayBuffer, scan);
  } catch (error) {
    state.localUpload.scan = null;
    state.localUpload.status = `Upload failed: ${error.message}`;
    render();
  }
}

async function generateLocalSphere(fileName, arrayBuffer, scan) {
  state.localUpload.status = `${fileName}: mesh ready - canonical sphere running`;
  render();
  try {
    const response = await fetch(LOCAL_CONFORMAL_ENDPOINT, {
      method: "POST",
      headers: {
        "content-type": "model/stl",
        "x-aorta-source-filename": fileName
      },
      body: arrayBuffer.slice(0)
    });
    const payload = await response.json();
    if (!response.ok) {
      throw new Error(payload?.message ?? payload?.error ?? `Canonical sphere failed: ${response.status}`);
    }
    const artifactPath = `local-sphere://${scan.scan_id}`;
    validateDisplayMesh(payload.artifact, artifactPath);
    ensureDisplayFieldStats(payload.artifact);
    meshCache.set(artifactPath, { status: "ready", mesh: payload.artifact });
    scan.sphere_display_path = artifactPath;
    scan.sphere_display_status = "real_sphere_display";
    scan.sphere_source_path = scan.source_uri;
    scan.sphere_schema_version = payload.artifact.schema_version;
    scan.sphere_quality_schema_version = payload.artifact.quality_schema_version;
    scan.sphere_pipeline_family = payload.artifact.pipeline_family;
    scan.sphere_coordinate_frame = payload.artifact.coordinate_frame;
    scan.sphere_display_support = payload.artifact.display_support;
    scan.sphere_field_names = artifactFieldNames(payload.artifact);
    scan.source_sha256 = payload.artifact.source_sha256 ?? scan.source_sha256 ?? null;
    installPackagePhysicalMesh(scan, payload.artifact);
    scan.field_stats = { ...(scan.field_stats ?? {}), ...(payload.artifact.field_stats ?? {}) };
    if (payload.artifact.display_claim) scan.claim_boundary = payload.artifact.display_claim;
    scan.beltrami_mean = qualityMetric(payload.artifact.quality, "beltrami_mean");
    scan.beltrami_median = qualityMetric(payload.artifact.quality, "beltrami_median");
    scan.beltrami_p95 = qualityMetric(payload.artifact.quality, "beltrami_p95");
    scan.mobius_center_of_mass_norm = qualityMetric(payload.artifact.quality, "mobius_center_of_mass_norm");
    scan.orientation_c21_rel = qualityMetric(payload.artifact.quality, "orientation_c21_rel");
    scan.orientation_c22_imag_rel = qualityMetric(payload.artifact.quality, "orientation_c22_imag_rel");
    scan.artifact_status = {
      ...(scan.artifact_status ?? {}),
      sphere: {
        status: "real_sphere_display",
        path: artifactPath,
        persisted_path: payload.artifact_path,
        schema_version: payload.artifact.schema_version,
        quality_schema_version: payload.artifact.quality_schema_version,
        pipeline_family: payload.artifact.pipeline_family,
        coordinate_frame: payload.artifact.coordinate_frame,
        display_support: payload.artifact.display_support,
        source_sha256: payload.artifact.source_sha256 ?? scan.source_sha256 ?? null,
        field_names: artifactFieldNames(payload.artifact),
        failure_reason: null
      }
    };
    state.localUpload.status = `${fileName}: mesh and canonical sphere ready`;
    render();
  } catch (error) {
    scan.sphere_display_status = "failed_conformal_sphere_package";
    scan.artifact_status = {
      ...(scan.artifact_status ?? {}),
      sphere: {
        status: "failed_conformal_sphere_package",
        path: null,
        field_names: [],
        failure_reason: error.message
      }
    };
    state.localUpload.status = `${fileName}: mesh ready - canonical sphere failed: ${error.message}`;
    render();
  }
}

function clearLocalUpload() {
  const scan = state.localUpload.scan;
  if (scan?.mesh_display_path) {
    meshCache.delete(scan.mesh_display_path);
  }
  state.localUpload = { scan: null, status: "STL uploads show the surface. A sphere requires a configured display adapter." };
  if (scan?.scan_id === state.selectedScanId) {
    state.selectedScanId = initialScanId();
    state.selectedPatientId = selectedScan()?.patient_id ?? null;
    state.patientQuery = state.selectedPatientId ?? "";
    clearProbeSelection();
  }
  render();
}

function localUploadScan(file, mesh, path) {
  const uploadedAt = new Date().toISOString();
  return {
    scan_id: `LOCAL_UPLOAD_${uploadedAt}`,
    patient_id: "LOCAL_UPLOAD",
    source_dataset: "local_upload",
    source_filename: file.name,
    scan_type: "local_upload",
    data_role: "local_upload",
    scan_timepoint: "Upload",
    mesh_display_path: path,
    mesh_display_status: "real_display_mesh",
    display_derivative_status: "local_upload_display_mesh",
    sphere_display_path: null,
    sphere_display_status: "not_generated",
    source_uri: path,
    n_vertices_display: mesh.n_vertices_display,
    n_faces_display: mesh.n_faces_display,
    n_vertices_original: mesh.n_vertices_display,
    n_faces_original: mesh.n_faces_display,
    comparability_universes: ["failed_or_low_quality"],
    pipeline_status: "source_mesh_cataloged",
    external_label_name: "local upload",
    pathology_status: "not classified",
    claim_boundary: "Local STL upload rendered as a real triangle mesh only. No canonical sphere map, scalar fields, QC, labels, or peers exist until the Python exporter processes this mesh.",
    artifact_status: {
      source: { status: "local_upload", path, generated_at: uploadedAt },
      display_mesh: { status: "real_display_mesh", path, failure_reason: null },
      sphere: {
        status: "not_generated",
        path: null,
        field_names: [],
        failure_reason: "Uploaded STL has not been processed by the canonical sphere exporter."
      }
    }
  };
}

function selectPatient(patientId) {
  const next = preferredScan(patientId);
  state.selectedPatientId = patientId;
  state.selectedScanId = next?.scan_id ?? state.selectedScanId;
  state.patientQuery = patientId;
  state.searchOpen = false;
  clearProbeSelection();
  render();
}

function selectScan(scan) {
  if (!scan) return;
  state.selectedScanId = scan.scan_id;
  state.selectedPatientId = scan.patient_id;
  state.patientQuery = scan.patient_id;
  clearProbeSelection();
  render();
}

function selectedScan() {
  if (state.localUpload.scan?.scan_id === state.selectedScanId) {
    return state.localUpload.scan;
  }
  return data.scans.find((scan) => scan.scan_id === state.selectedScanId) ?? null;
}

function activeHoverProbe() {
  return Number.isInteger(state.hoverIndex)
    ? {
        index: state.hoverIndex,
        scanId: state.hoverProbeScanId ?? state.selectedScanId,
        ratio: Number.isFinite(state.hoverStationRatio) ? state.hoverStationRatio : null,
        vertices: state.hoverProbeVertices,
        barycentric: state.hoverProbeBarycentric,
        pinned: false
      }
    : null;
}

function activeSelectedProbe() {
  return Number.isInteger(state.selectedVertexIndex)
    ? {
        index: state.selectedVertexIndex,
        scanId: state.selectedProbeScanId ?? state.selectedScanId,
        ratio: Number.isFinite(state.selectedStationRatio) ? state.selectedStationRatio : null,
        vertices: state.selectedProbeVertices,
        barycentric: state.selectedProbeBarycentric,
        pinned: true
      }
    : null;
}

function activeProbe() {
  return activeSelectedProbe() ?? activeHoverProbe();
}

function activeProbeIndex() {
  return activeProbe()?.index ?? null;
}

function sameProbe(a, b) {
  if (!a && !b) return true;
  if (!a || !b) return false;
  const ratioA = Number.isFinite(a.ratio) ? a.ratio : null;
  const ratioB = Number.isFinite(b.ratio) ? b.ratio : null;
  const sameRatio = ratioA === null && ratioB === null
    ? true
    : ratioA !== null && ratioB !== null && Math.abs(ratioA - ratioB) < 0.0025;
  return a.index === b.index && a.scanId === b.scanId && sameRatio;
}

function clearProbeSelection({ closeDossier = false } = {}) {
  state.hoverIndex = null;
  state.hoverProbeScanId = null;
  state.hoverStationRatio = null;
  state.hoverProbeVertices = null;
  state.hoverProbeBarycentric = null;
  state.selectedVertexIndex = null;
  state.selectedProbeScanId = null;
  state.selectedStationRatio = null;
  state.selectedProbeVertices = null;
  state.selectedProbeBarycentric = null;
  if (closeDossier) state.dossierOpen = false;
}

function initialScanId() {
  return data.scans.find((scan) => scan.source_dataset === SOURCE_DATASET_KEY && artifactState(scan, "mesh").displayable && artifactState(scan, "sphere").displayable)?.scan_id
    ?? data.scans.find((scan) => scan.source_dataset === SOURCE_DATASET_KEY && artifactState(scan, "mesh").displayable)?.scan_id
    ?? data.scans.find((scan) => scan.scan_type === "real_ct")?.scan_id
    ?? data.scans[0]?.scan_id
    ?? null;
}

function preferredScan(patientId) {
  const scans = patientScans(patientId);
  return scans.find((scan) => scan.scan_type === "real_ct" && artifactState(scan, "mesh").displayable && artifactState(scan, "sphere").displayable)
    ?? scans.find((scan) => scan.scan_type === "real_ct" && artifactState(scan, "mesh").displayable)
    ?? scans.find((scan) => scan.scan_type === "real_ct")
    ?? scans[0]
    ?? null;
}

function patientScans(patientId) {
  const rows = data.scans.filter((scan) => scan.patient_id === patientId);
  if (state.localUpload.scan?.patient_id === patientId) {
    rows.push(state.localUpload.scan);
  }
  return rows.sort(compareScanRows);
}

function patientStops(patientId) {
  if (state.localUpload.scan?.patient_id === patientId) {
    return [state.localUpload.scan];
  }
  return patientId ? temporalSurfaceStops(patientId, data.scans) : [];
}

function normalizeViewState(scan) {
  if ((isDemo(scan) || scan?.scan_type === "local_upload") && state.viewKey === "compare_ct") {
    state.viewKey = "single";
  }
}

function sequencePathStops(scan) {
  if (!scan) return [];
  const stops = patientStops(scan.patient_id);
  if (stops.length <= 5 && stops.every((stop) => stop.scan_type === "real_ct")) return stops;
  if (stops.length <= 3) return stops;
  const selected = stops.find((stop) => stop.scan_id === scan.scan_id) ?? null;
  const first = stops[0];
  const interior = representativeInteriorStop(stops, selected);
  const last = stops.at(-1);
  const ordered = [first, interior, last].filter(Boolean);
  return [...new Map(ordered.map((stop) => [stop.scan_id, stop])).values()];
}

function representativeInteriorStop(stops, selected) {
  const first = stops[0];
  const last = stops.at(-1);
  if (!first || !last || first.scan_id === last.scan_id) return null;
  if (selected && selected.scan_id !== first.scan_id && selected.scan_id !== last.scan_id) return selected;
  const interior = stops.slice(1, -1);
  if (!interior.length) return null;
  if (!selected) return interior[Math.floor((interior.length - 1) / 2)];
  return selected?.scan_id === first.scan_id ? interior[0] : interior.at(-1);
}

function patientSearchResults(query, limit) {
  const normalized = String(query ?? "").trim().toUpperCase();
  return data.patientCatalog
    .filter((patient) => patientMatchesLens(patient))
    .map((patient) => {
      const id = String(patient.patient_id).toUpperCase();
      const starts = normalized && id.startsWith(normalized);
      const includes = normalized && id.includes(normalized);
      const selected = !normalized && patient.patient_id === state.selectedPatientId;
      const display = patientScans(patient.patient_id).some((scan) => scan.scan_type === "real_ct" && artifactState(scan, "mesh").displayable);
      return { patient, matches: !normalized || starts || includes, score: selected ? 0 : starts ? 1 : includes ? 2 : display ? 3 : 4 };
    })
    .filter((row) => row.matches)
    .sort((a, b) => a.score - b.score || String(a.patient.patient_id).localeCompare(String(b.patient.patient_id), undefined, { numeric: true }))
    .slice(0, limit)
    .map((row) => row.patient);
}

function patientMatchesLens(patient, lensKey = state.lensKey) {
  if (!patient) return false;
  if (patient.is_demo) return lensKey === "all";
  if (!patient.real_scan_count) return false;
  if (lensKey === "healthy") return patient.pathology_status === "healthy" || patient.external_labels?.includes(0);
  if (lensKey === "grade1") return patient.external_labels?.includes(1);
  if (lensKey === "grade2") return patient.external_labels?.includes(2);
  if (lensKey === "grade3") return patient.external_labels?.includes(3);
  if (lensKey === "grade13") return patient.external_labels?.some((label) => label === 1 || label === 3);
  if (lensKey === "longitudinal") return Number(patient.real_scan_count) >= 2;
  return true;
}

function lensCount(lensKey) {
  return data.patientCatalog.filter((patient) => patientMatchesLens(patient, lensKey)).length;
}

function nearestPeerRows(scan, limit) {
  const rows = data.similarityIndex?.neighbors?.[scan?.scan_id] ?? [];
  if (rows.length) {
    return rows
      .map((row) => ({
        peer: data.scans.find((candidate) => candidate.scan_id === row.scan_id),
        distance: Number(row.score ?? row.distance),
        detail: row.method_detail ?? data.similarityIndex?.method
      }))
      .filter((row) => row.peer && Number.isFinite(row.distance))
      .sort((a, b) => a.distance - b.distance)
      .slice(0, limit);
  }
  const distances = scan?.peer_distances?.combined_transparent_distance ?? scan?.peer_distances?.spectrum_distance ?? {};
  return Object.entries(distances)
    .map(([scanId, value]) => ({ peer: data.scans.find((row) => row.scan_id === scanId), distance: Number(value) }))
    .filter((row) => row.peer && Number.isFinite(row.distance))
    .sort((a, b) => a.distance - b.distance)
    .slice(0, limit);
}

function availableSphereFields(scan) {
  return sphereFieldAvailability(scan)
    .filter((field) => field.displayable)
    .map((field) => field.channelKey);
}

function sphereFieldAvailability(scan) {
  const artifact = artifactState(scan, "sphere");
  const cached = artifact.path ? meshCache.get(artifact.path) : null;
  const embedded = cached?.status === "ready" ? Object.keys(cached.mesh?.fields ?? {}) : [];
  const listed = scan?.sphere_field_names ?? scan?.field_names ?? scan?.artifact_status?.sphere?.field_names ?? [];
  const fields = embedded.length ? embedded : listed;
  const vertexCount = cached?.status === "ready" ? (cached.mesh?.vertices?.length ?? 0) / 3 : null;

  return CHANNELS.map(([channelKey]) => {
    const status = fieldChannelStatus(scan, channelKey);
    if (!artifact.displayable) {
      return {
        channelKey,
        status: artifact.status ?? "sphere_missing",
        displayable: false,
        reason: artifact.reason ?? "Canonical sphere fields appear after canonical sphere artifacts are generated."
      };
    }
    if (artifact.status === "lazy_conformal_sphere" && !cached) {
      return {
        channelKey,
        status: "pending_on_demand",
        displayable: false,
        reason: "Open this scan to generate and verify the canonical sphere fields."
      };
    }
    if (status.status !== "missing" && !status.displayable) {
      return status;
    }
    if (cached?.status === "ready") {
      const values = cached.mesh?.fields?.[channelKey];
      const displayable = Array.isArray(values) && values.length === vertexCount;
      return {
        channelKey,
        status: displayable ? "embedded_sphere_field" : "missing_from_sphere_payload",
        displayable,
        reason: displayable ? null : "This channel is not embedded in the loaded canonical sphere artifact."
      };
    }
    if (cached?.status === "loading") {
      return {
        channelKey,
        status: "loading",
        displayable: false,
        reason: fields.includes(channelKey)
          ? "Waiting for the canonical sphere payload before enabling this channel."
          : "Waiting for the canonical sphere artifact before this channel can be verified."
      };
    }
    return {
      channelKey,
      status: fields.includes(channelKey) ? "declared_sphere_field_pending_payload" : "missing",
      displayable: false,
      reason: fields.includes(channelKey)
        ? "This channel is declared in the catalog; load the canonical sphere payload to verify it."
        : "No displayable field is declared for this channel."
    };
  });
}

function sphereFieldPayload(mesh, scan = selectedScan(), scaleOverride = null) {
  const key = state.channelKey;
  const values = mesh?.fields?.[key];
  if (!Array.isArray(values) || values.length !== mesh.vertices.length / 3) return null;
  const scale = scaleOverride ?? fieldDisplayScale(key, values, scan, mesh);
  const meta = fieldChannelMeta(key, scan);
  return {
    values,
    channelKey: key,
    label: meta.label,
    unit: meta.unit,
    scale
  };
}

function sequenceFieldDisplayScale(items, key) {
  const stats = items
    .map((item) => item?.mesh?.field_stats?.[key])
    .filter(fieldStatsHaveDisplayQuantiles);
  if (stats.length) return scaleFromStats(key, stats, "sequence", stats.length);
  const pooled = [];
  for (const item of items) {
    const values = item?.mesh?.fields?.[key];
    if (!Array.isArray(values)) continue;
    pooled.push(...valuesForPhysicalSupport(item.mesh, values));
  }
  return pooled.length ? localScaleFromValues(pooled, key, "sequence") : null;
}

function probeContextMesh(scan, artifactKey, renderMesh, probe = activeProbe()) {
  if (!probe || scan?.scan_id !== probe.scanId || !renderMesh) return null;
  if (artifactKey === "sphere") {
    const meshArtifact = artifactState(scan, "mesh");
    const cached = meshArtifact.path ? meshCache.get(meshArtifact.path) : null;
    if (cached?.status === "ready" && sameMeshTopology(cached.mesh, renderMesh, scan)) return cached.mesh;
    return null;
  }
  return renderMesh;
}

function compatibleProbeContext(scan, artifactKey, renderMesh, probe = activeProbe()) {
  const contextMesh = probeContextMesh(scan, artifactKey, renderMesh, probe);
  if (!contextMesh) return null;
  return surfaceProbeContext(contextMesh, probe);
}

function sameMeshTopology(a, b, scan) {
  if (!a?.vertices?.length || !b?.vertices?.length || !a?.faces?.length || !b?.faces?.length) return false;
  if (a.vertices.length !== b.vertices.length || a.faces.length !== b.faces.length) return false;
  if (isDemo(scan)) {
    return b._dashboard?.cache_status === "bundled_demo"
      && a.case_id === scan.case_id && b.case_id === scan.case_id
      && a.faces.every((index, i) => index === b.faces[i]);
  }
  return sameSourceIdentity(a, b);
}

function sameSourceIdentity(a, b) {
  const hashA = meshSourceHash(a);
  const hashB = meshSourceHash(b);
  if (hashA && hashB) return hashA === hashB;
  const pathA = normalizeSourceIdentity(a?.source_uri ?? a?.sourcePath ?? a?.source_path);
  const pathB = normalizeSourceIdentity(b?.source_uri ?? b?.sourcePath ?? b?.source_path);
  if (pathA && pathB) return pathA === pathB;
  const fileA = normalizeSourceIdentity(a?.source_filename ?? a?.filename);
  const fileB = normalizeSourceIdentity(b?.source_filename ?? b?.filename);
  return Boolean(fileA && fileB && fileA === fileB);
}

function meshSourceHash(mesh) {
  return normalizeSourceIdentity(mesh?.source_sha256 ?? mesh?.sha256 ?? mesh?.source_hash);
}

function normalizeSourceIdentity(value) {
  return String(value ?? "").trim().toLowerCase();
}

function surfaceProbeContext(mesh, probe = activeProbe()) {
  const index = probe?.index ?? null;
  const vertexCount = mesh?.vertices?.length ? mesh.vertices.length / 3 : 0;
  if (!Number.isInteger(index) || index < 0 || index >= vertexCount) return null;
  const coordinate = surfaceLongitudinalContext(mesh);
  const ratio = Number.isFinite(probe?.ratio) ? probe.ratio : coordinate?.ratios?.[index];
  if (!Number.isFinite(ratio)) return null;
  return {
    index,
    ratio,
    coordinate,
    vertices: validProbeTriangle(probe?.vertices, vertexCount) ? probe.vertices : null,
    barycentric: validBarycentric(probe?.barycentric) ? probe.barycentric : null,
    pinned: Boolean(probe?.pinned)
  };
}

function validProbeTriangle(vertices, vertexCount) {
  return Array.isArray(vertices)
    && vertices.length === 3
    && vertices.every((index) => Number.isInteger(index) && index >= 0 && index < vertexCount);
}

function validBarycentric(barycentric) {
  return barycentric
    && Number.isFinite(barycentric.alpha)
    && Number.isFinite(barycentric.beta)
    && Number.isFinite(barycentric.gamma);
}

function selectedSurfaceProbeSummary(scan) {
  const probe = activeSelectedProbe();
  const probeScan = probe?.scanId ? data.scans.find((row) => row.scan_id === probe.scanId) : scan;
  const meshArtifact = artifactState(probeScan, "mesh");
  const cached = meshArtifact.path ? meshCache.get(meshArtifact.path) : null;
  const context = cached?.status === "ready" ? surfaceProbeContext(cached.mesh, probe) : null;
  if (!context) return null;
  const percent = Math.round(context.ratio * 100);
  const scanLabel = probeScan?.scan_id === scan?.scan_id ? "" : `${historyStopLabel(probeScan)}: `;
  if (context.coordinate.qualified) {
    const anchor = context.coordinate.startLabel ?? "proximal";
    return `${scanLabel}${percent}% from ${anchor} (${context.coordinate.label})`;
  }
  return `${scanLabel}s=${formatUnitInterval(context.ratio)} (${context.coordinate.label}; display-only, not anatomical or canonical)`;
}

function surfaceLongitudinalContext(mesh) {
  if (!mesh?.vertices?.length) return null;
  const cached = surfaceContextCache.get(mesh);
  if (cached) return cached;
  const vertexCount = mesh.vertices.length / 3;
  const field = longitudinalField(mesh, vertexCount);
  const context = field
    ? longitudinalContextFromValues(field.values, field.label, field.qualified)
    : inferredLongitudinalContext(mesh);
  if (context) surfaceContextCache.set(mesh, context);
  return context;
}

function longitudinalField(mesh, vertexCount) {
  const candidates = [
    ["centerline_position", "centerline distance", true],
    ["longitudinal_position", "centerline distance", true],
    ["longitudinal_coordinate", "centerline distance", true],
    ["proximal_distance", "proximal distance", true]
  ];
  for (const [key, label, qualified] of candidates) {
    const values = mesh.fields?.[key];
    if (Array.isArray(values) && values.length === vertexCount && values.some(Number.isFinite)) {
      return { values, label, qualified };
    }
  }
  return null;
}

function longitudinalContextFromValues(values, label, qualified) {
  let min = Infinity;
  let max = -Infinity;
  let proximalIndex = 0;
  let distalIndex = 0;
  values.forEach((value, index) => {
    if (!Number.isFinite(value)) return;
    if (value < min) {
      min = value;
      proximalIndex = index;
    }
    if (value > max) {
      max = value;
      distalIndex = index;
    }
  });
  if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) return null;
  const ratios = Float32Array.from(values, (value) => Number.isFinite(value) ? clamp((value - min) / (max - min), 0, 1) : NaN);
  return {
    ratios,
    min,
    max,
    proximalIndex,
    distalIndex,
    label,
    qualified,
    startLabel: qualified ? "proximal" : "s=0",
    endLabel: qualified ? "distal" : "s=1",
    note: qualified
      ? "centerline-derived coordinate"
      : "display-only scalar coordinate inferred from mesh geometry; not anatomical and not a canonical sphere pole"
  };
}

function inferredLongitudinalContext(mesh) {
  const vertices = mesh.vertices;
  const vertexCount = vertices.length / 3;
  const mean = [0, 0, 0];
  for (let i = 0; i < vertices.length; i += 3) {
    mean[0] += vertices[i];
    mean[1] += vertices[i + 1];
    mean[2] += vertices[i + 2];
  }
  mean[0] /= vertexCount;
  mean[1] /= vertexCount;
  mean[2] /= vertexCount;
  const covariance = [0, 0, 0, 0, 0, 0];
  for (let i = 0; i < vertices.length; i += 3) {
    const x = vertices[i] - mean[0];
    const y = vertices[i + 1] - mean[1];
    const z = vertices[i + 2] - mean[2];
    covariance[0] += x * x;
    covariance[1] += x * y;
    covariance[2] += x * z;
    covariance[3] += y * y;
    covariance[4] += y * z;
    covariance[5] += z * z;
  }
  const bounds = mesh.bounds ?? boundsFromVertices(vertices);
  const spans = [
    bounds.max[0] - bounds.min[0],
    bounds.max[1] - bounds.min[1],
    bounds.max[2] - bounds.min[2]
  ];
  let axisIndex = spans[1] > spans[0] ? 1 : 0;
  if (spans[2] > spans[axisIndex]) axisIndex = 2;
  let axis = axisIndex === 0 ? [1, 0, 0] : axisIndex === 1 ? [0, 1, 0] : [0, 0, 1];
  for (let i = 0; i < 12; i += 1) {
    const next = [
      covariance[0] * axis[0] + covariance[1] * axis[1] + covariance[2] * axis[2],
      covariance[1] * axis[0] + covariance[3] * axis[1] + covariance[4] * axis[2],
      covariance[2] * axis[0] + covariance[4] * axis[1] + covariance[5] * axis[2]
    ];
    const norm = Math.hypot(next[0], next[1], next[2]);
    if (norm < 1e-9) break;
    axis = [next[0] / norm, next[1] / norm, next[2] / norm];
  }
  const values = new Float32Array(vertexCount);
  let min = Infinity;
  let max = -Infinity;
  let proximalIndex = 0;
  let distalIndex = 0;
  for (let vertex = 0; vertex < vertexCount; vertex += 1) {
    const i = vertex * 3;
    const value = (vertices[i] - mean[0]) * axis[0] + (vertices[i + 1] - mean[1]) * axis[1] + (vertices[i + 2] - mean[2]) * axis[2];
    values[vertex] = value;
    if (value < min) {
      min = value;
      proximalIndex = vertex;
    }
    if (value > max) {
      max = value;
      distalIndex = vertex;
    }
  }
  const context = longitudinalContextFromValues(values, "PC1 projection coordinate", false);
  if (!context) return null;
  return {
    ...context,
    min,
    max,
    proximalIndex,
    distalIndex,
    axis,
    note: "display-only scalar coordinate from the first principal component; not anatomical proximal/distal and not a canonical sphere pole"
  };
}

function refreshGlobalFieldScales() {
  data.fieldScales = new Map();
  for (const { key } of FIELD_CHANNELS) {
    const scale = globalFieldScale(key);
    if (scale) data.fieldScales.set(key, scale);
  }
}

function globalFieldScale(key) {
  const stats = data.scans
    .filter((scan) => scan?.scan_type !== "local_upload" && !isDemo(scan))
    .filter((scan) => sphereCatalogMetadataIsCurrent(scan))
    .map((scan) => scan?.field_stats?.[key])
    .filter(fieldStatsHaveDisplayQuantiles);
  return scaleFromStats(key, stats, "global", stats.length);
}

function fieldDisplayScale(key, values, scan, mesh) {
  const globalScale = scan?.scan_type === "local_upload" || isDemo(scan) ? null : data.fieldScales.get(key);
  if (globalScale && (globalScale.denominator ?? 0) >= MIN_GLOBAL_SCALE_ARTIFACTS) return globalScale;

  const meshStats = mesh?.field_stats?.[key];
  if (fieldStatsHaveDisplayQuantiles(meshStats)) {
    return scaleFromStats(key, [meshStats], scan?.scan_type === "local_upload" ? "local_upload" : "loaded_artifact", 1);
  }

  return localScaleFromValues(values, key);
}

function ensureDisplayFieldStats(mesh) {
  if (!mesh?.fields) return mesh;
  mesh.field_stats = { ...(mesh.field_stats ?? {}) };
  for (const { key } of FIELD_CHANNELS) {
    const values = mesh.fields[key];
    if (!Array.isArray(values)) continue;
    if (fieldStatsHaveDisplayQuantiles(mesh.field_stats[key]) && !fieldStatsNeedPositiveLogQuantiles(key, mesh.field_stats[key])) continue;
    const stats = fieldStatsFromValues(valuesForPhysicalSupport(mesh, values));
    if (stats) mesh.field_stats[key] = { ...(mesh.field_stats[key] ?? {}), ...stats };
  }
  return mesh;
}

function valuesForPhysicalSupport(mesh, values) {
  const explicitMask = mesh?.physical_vertex_mask;
  if (Array.isArray(explicitMask) && explicitMask.length === values.length) {
    return values.filter((_, index) => explicitMask[index] !== false);
  }
  const support = mesh?.fields?.physical_mask;
  if (Array.isArray(support) && support.length === values.length) {
    return values.filter((_, index) => Number(support[index]) >= 0.5);
  }
  return values;
}

function fieldStatsFromValues(values) {
  const finite = values.filter((value) => Number.isFinite(value)).sort((a, b) => a - b);
  if (!finite.length) return null;
  const mean = finite.reduce((sum, value) => sum + value, 0) / finite.length;
  const stats = {
    min: finite[0],
    p02: quantileSorted(finite, 0.02),
    p50: quantileSorted(finite, 0.5),
    p98: quantileSorted(finite, 0.98),
    max: finite[finite.length - 1],
    mean
  };
  const positive = finite.filter((value) => value > 0);
  if (positive.length) {
    stats.positive_min = positive[0];
    stats.positive_p02 = quantileSorted(positive, 0.02);
    stats.positive_p10 = quantileSorted(positive, 0.1);
    stats.positive_p50 = quantileSorted(positive, 0.5);
    stats.positive_p98 = quantileSorted(positive, 0.98);
  }
  return stats;
}

function scaleFromStats(key, stats, scope, denominator) {
  if (!stats?.length) return null;
  const meta = fieldChannelMeta(key);
  const lows = stats.map((stat) => stat.p02).filter(Number.isFinite);
  const highs = stats.map((stat) => stat.p98).filter(Number.isFinite);
  if (!lows.length || !highs.length) return null;
  const rawMins = stats.map((stat) => stat.min).filter(Number.isFinite);
  const rawMaxes = stats.map((stat) => stat.max).filter(Number.isFinite);
  const rawMin = rawMins.length ? Math.min(...rawMins) : Math.min(...lows);
  const rawMax = rawMaxes.length ? Math.max(...rawMaxes) : Math.max(...highs);
  let low = Math.min(...lows);
  let high = Math.max(...highs);
  if (meta.transform === "log10") {
    const epsilon = 1e-9;
    const positiveLows = stats.map((stat) => stat.positive_p02).filter((value) => Number.isFinite(value) && value > 0);
    const positiveMins = stats.map((stat) => stat.positive_min).filter((value) => Number.isFinite(value) && value > 0);
    const positiveMids = stats.map((stat) => stat.positive_p50 ?? stat.p50).filter((value) => Number.isFinite(value) && value > 0);
    const positiveHighs = stats.map((stat) => stat.positive_p98 ?? stat.p98).filter((value) => Number.isFinite(value) && value > 0);
    low = Math.max(positiveLows.length ? Math.min(...positiveLows) : positiveMins.length ? Math.min(...positiveMins) : low, epsilon);
    high = Math.max(positiveHighs.length ? Math.max(...positiveHighs) : high, low * 1.0001);
    const mid = Math.min(Math.max(
      positiveMids.length ? geometricMedian(positiveMids) : Math.sqrt(low * high),
      low * 1.000001
    ), high / 1.000001);
    return {
      min: Math.log10(low),
      max: Math.log10(high),
      mid: Math.log10(mid),
      center: null,
      transform: "log10",
      epsilon,
      positiveDomain: positiveLows.length > 0 || positiveMins.length > 0,
      displayLowQuantile: 0.02,
      displayHighQuantile: 0.98,
      rawMin,
      rawMax,
      displayLow: low,
      displayMid: mid,
      displayHigh: high,
      scope,
      denominator
    };
  }
  if (meta.signed) {
    const mids = stats.map((stat) => stat.p50).filter(Number.isFinite);
    if (high <= 0 || low >= 0) {
      if (!(high > low)) high = low + 1e-6;
      const magnitudeLow = Math.min(Math.abs(low), Math.abs(high));
      const magnitudeHigh = Math.max(Math.abs(low), Math.abs(high), magnitudeLow + 1e-6);
      const magnitudeMids = mids.map((value) => Math.abs(value)).filter(Number.isFinite);
      const magnitudeMid = clamp(
        magnitudeMids.length ? median(magnitudeMids) : (magnitudeLow + magnitudeHigh) / 2,
        magnitudeLow + 1e-6,
        magnitudeHigh - 1e-6
      );
      return {
        min: low,
        max: high,
        mid: mids.length ? median(mids) : (low + high) / 2,
        center: null,
        transform: "linear",
        signedRange: high <= 0 ? "negative" : "positive",
        visualMode: "magnitude",
        magnitudeMin: magnitudeLow,
        magnitudeMax: magnitudeHigh,
        magnitudeMid,
        rawMin,
        rawMax,
        displayLow: low,
        displayMid: mids.length ? median(mids) : (low + high) / 2,
        displayHigh: high,
        displayLowQuantile: 0.02,
        displayHighQuantile: 0.98,
        scope,
        denominator
      };
    }
    const bound = Math.max(Math.abs(low), Math.abs(high), 1e-6);
    return {
      min: -bound,
      max: bound,
      mid: 0,
      center: 0,
      transform: "linear",
      visualMode: "magnitude",
      magnitudeMin: 0,
      magnitudeMax: bound,
      magnitudeMid: bound * 0.5,
      rawMin,
      rawMax,
      displayLow: -bound,
      displayMid: 0,
      displayHigh: bound,
      displayLowQuantile: 0.02,
      displayHighQuantile: 0.98,
      scope,
      denominator
    };
  }
  if (!(high > low)) high = low + 1e-6;
  return {
    min: low,
    max: high,
    mid: median(stats.map((stat) => stat.p50).filter(Number.isFinite)),
    center: null,
    transform: "linear",
    rawMin,
    rawMax,
    displayLow: low,
    displayMid: median(stats.map((stat) => stat.p50).filter(Number.isFinite)),
    displayHigh: high,
    displayLowQuantile: 0.02,
    displayHighQuantile: 0.98,
    scope,
    denominator
  };
}

function localScaleFromValues(values, key, scope = "local_values") {
  const finite = values.filter((value) => Number.isFinite(value));
  if (!finite.length) return { min: 0, max: 1, center: null };
  const sorted = [...finite].sort((a, b) => a - b);
  const min = Math.min(...finite);
  const max = Math.max(...finite);
  const low = quantileSorted(sorted, 0.02);
  const high = quantileSorted(sorted, 0.98);
  const stats = fieldStatsFromValues(values);
  const scale = scaleFromStats(key, stats ? [stats] : [{ min, max, p02: low, p50: quantileSorted(sorted, 0.5), p98: high }], scope, 1);
  if (scale) return scale;
  const meta = fieldChannelMeta(key);
  if (meta.signed || min < 0) {
    const bound = Math.max(Math.abs(min), Math.abs(max), 1e-6);
    return { min: -bound, max: bound, mid: 0, center: 0, transform: "linear", visualMode: "magnitude", magnitudeMin: 0, magnitudeMax: bound, magnitudeMid: bound * 0.5, rawMin: min, rawMax: max, scope, denominator: 1 };
  }
  if (LOG_SCALED_FIELDS.has(key)) {
    const epsilon = 1e-9;
    const logLow = Math.max(low, epsilon);
    const logHigh = Math.max(high, logLow * 1.0001);
    return {
      min: Math.log10(logLow),
      max: Math.log10(logHigh),
      center: null,
      transform: "log10",
      epsilon,
      rawMin: min,
      rawMax: max,
      displayLow: logLow,
      displayHigh: logHigh,
      scope,
      denominator: 1
    };
  }
  return { min: low, max: high > low ? high : low + 1e-6, mid: quantileSorted(sorted, 0.5), center: null, transform: "linear", rawMin: min, rawMax: max, displayLow: low, displayMid: quantileSorted(sorted, 0.5), displayHigh: high, scope, denominator: 1 };
}

function fieldStatsHaveDisplayQuantiles(stats) {
  return finiteObjectNumbers(stats, ["min", "max", "mean", "p02", "p98"]);
}

function fieldStatsNeedPositiveLogQuantiles(key, stats) {
  return fieldChannelMeta(key).transform === "log10" && !finiteObjectNumbers(stats, ["positive_min", "positive_p02", "positive_p98"]);
}

function finiteObjectNumbers(object, keys) {
  return Boolean(object && keys.every((key) => Number.isFinite(object[key])));
}

function fieldChannelMeta(key, scan = null) {
  const meta = FIELD_CHANNEL_META.get(key) ?? {
    key,
    label: labelFor(CHANNELS, key),
    unit: "unitless",
    transform: "linear",
    signed: false,
    scaleLabel: "local display scale"
  };
  return isDemo(scan) ? { ...meta, unit: "arbitrary units", formula: "synthetic", scaleLabel: "demo scale" } : meta;
}

function quantileSorted(sorted, q) {
  if (!sorted.length) return null;
  const index = clamp(q, 0, 1) * (sorted.length - 1);
  const lower = Math.floor(index);
  const upper = Math.ceil(index);
  const weight = index - lower;
  return sorted[lower] * (1 - weight) + sorted[upper] * weight;
}

function median(values) {
  const finite = values.filter(Number.isFinite).sort((a, b) => a - b);
  return finite.length ? quantileSorted(finite, 0.5) : null;
}

function geometricMedian(values) {
  const logs = values
    .filter((value) => Number.isFinite(value) && value > 0)
    .map((value) => Math.log(value));
  const mid = median(logs);
  return Number.isFinite(mid) ? Math.exp(mid) : null;
}

async function loadMesh(path) {
  if (!path || meshCache.has(path)) return meshCache.get(path);
  const promise = fetch(path)
    .then((response) => {
      if (!response.ok) throw new Error(`Failed to load ${path}: ${response.status}`);
      if (isLazySourceMeshPath(path) || response.headers.get("content-type")?.includes("model/stl")) {
        return response.arrayBuffer().then((buffer) => {
          const filename = response.headers.get("x-aorta-source-filename") ?? path.split("scan_id=").at(-1) ?? "source.stl";
          return parseStlArrayBuffer(filename, buffer);
        });
      }
      return response.json();
    })
    .then((mesh) => {
      validateDisplayMesh(mesh, path);
      ensureDisplayFieldStats(mesh);
      if (isLazyConformalSpherePath(path)) {
        applyGeneratedCatalogSphereArtifact(path, mesh);
      } else {
        applyLoadedCatalogSphereStats(path, mesh);
      }
      meshCache.set(path, { status: "ready", mesh });
      render();
      return mesh;
    })
    .catch((error) => {
      meshCache.set(path, { status: "error", error });
      render();
      return null;
    });
  meshCache.set(path, { status: "loading", promise });
  return promise;
}

function isLazySourceMeshPath(path) {
  return String(path).startsWith(`${LAZY_SOURCE_MESH_ENDPOINT}?`);
}

function isLazyConformalSpherePath(path) {
  return String(path).startsWith(`${LAZY_CONFORMAL_SPHERE_ENDPOINT}?`);
}

function lazyConformalSphereScanId(path) {
  try {
    return new URL(path, window.location.href).searchParams.get("scan_id");
  } catch {
    return null;
  }
}

function applyGeneratedCatalogSphereArtifact(path, mesh) {
  const scanId = mesh?._dashboard?.scan_id ?? lazyConformalSphereScanId(path);
  const scan = data.scans.find((row) => row.scan_id === scanId);
  if (!scan) return;
  const artifactPath = mesh?._dashboard?.artifact_path ?? path;
  scan.sphere_display_path = artifactPath;
  scan.sphere_display_status = "real_sphere_display";
  scan.sphere_source_path = scan.source_uri ?? scan.mesh_path ?? null;
  scan.sphere_schema_version = mesh.schema_version;
  scan.sphere_quality_schema_version = mesh.quality_schema_version;
  scan.sphere_pipeline_family = mesh.pipeline_family ?? scan.sphere_pipeline_family ?? null;
  scan.sphere_coordinate_frame = mesh.coordinate_frame ?? scan.sphere_coordinate_frame ?? null;
  scan.sphere_display_support = mesh.display_support ?? scan.sphere_display_support ?? null;
  scan.sphere_field_names = artifactFieldNames(mesh);
  scan.source_sha256 = mesh.source_sha256 ?? scan.source_sha256 ?? scan.sha256 ?? null;
  installPackagePhysicalMesh(scan, mesh);
  scan.field_stats = { ...(scan.field_stats ?? {}), ...(mesh.field_stats ?? {}) };
  if (mesh.display_claim) scan.claim_boundary = mesh.display_claim;
  scan.lmax_available = sortedUnique([...(scan.lmax_available ?? []), mesh.lmax]);
  scan.nside_available = sortedUnique([...(scan.nside_available ?? []), mesh.nside]);
  scan.orientation_lmax_available = sortedUnique([...(scan.orientation_lmax_available ?? []), mesh.orientation_lmax]);
  scan.sphere_grid_shape = [mesh.nlat, mesh.nlon].filter((value) => Number.isFinite(Number(value)));
  scan.beltrami_mean = qualityMetric(mesh.quality, "beltrami_mean");
  scan.beltrami_median = qualityMetric(mesh.quality, "beltrami_median");
  scan.beltrami_p95 = qualityMetric(mesh.quality, "beltrami_p95");
  scan.mobius_center_of_mass_norm = qualityMetric(mesh.quality, "mobius_center_of_mass_norm");
  scan.orientation_c21_rel = qualityMetric(mesh.quality, "orientation_c21_rel");
  scan.orientation_c22_imag_rel = qualityMetric(mesh.quality, "orientation_c22_imag_rel");
  scan.source_sha256 = mesh.source_sha256 ?? scan.source_sha256 ?? scan.sha256 ?? null;
  scan.artifact_status = {
    ...(scan.artifact_status ?? {}),
    sphere: {
      status: "real_sphere_display",
      path: artifactPath,
      schema_version: mesh.schema_version,
      quality_schema_version: mesh.quality_schema_version,
      pipeline_family: mesh.pipeline_family ?? null,
      coordinate_frame: mesh.coordinate_frame ?? null,
      display_support: mesh.display_support ?? null,
      source_sha256: mesh.source_sha256 ?? scan.source_sha256 ?? scan.sha256 ?? null,
      generated_at: mesh?._dashboard?.generated_at ?? null,
      field_names: artifactFieldNames(mesh),
      failure_reason: null
    }
  };
  refreshGlobalFieldScales();
  meshCache.set(artifactPath, { status: "ready", mesh });
}

function applyLoadedCatalogSphereStats(path, mesh) {
  const scan = data.scans.find((row) => row.sphere_display_path === path);
  if (!scan || scan.scan_type === "local_upload") return;
  if (mesh?.display_support) {
    scan.sphere_display_support = mesh.display_support;
    scan.artifact_status = {
      ...(scan.artifact_status ?? {}),
      sphere: {
        ...(scan.artifact_status?.sphere ?? {}),
        display_support: mesh.display_support
      }
    };
  }
  installPackagePhysicalMesh(scan, mesh);
  if (!mesh?.field_stats) return;
  scan.field_stats = { ...(scan.field_stats ?? {}), ...(mesh.field_stats ?? {}) };
  refreshGlobalFieldScales();
}

function installPackagePhysicalMesh(scan, sphereArtifact) {
  const sourceMesh = sphereArtifact?.source_mesh_display;
  if (!scan || !sourceMesh) return false;
  try {
    validateDisplayMesh(sourceMesh, `${scan.scan_id} package physical mesh`);
  } catch {
    return false;
  }
  sourceMesh.source_sha256 = sourceMesh.source_sha256 ?? sphereArtifact.source_sha256 ?? scan.source_sha256 ?? scan.sha256 ?? null;
  sourceMesh.sha256 = sourceMesh.sha256 ?? sourceMesh.source_sha256 ?? null;
  sourceMesh.source_uri = sourceMesh.source_uri ?? scan.source_uri ?? scan.mesh_path ?? null;
  const meshArtifact = artifactState(scan, "mesh");
  const meshPath = meshArtifact.path ?? scan.mesh_display_path ?? null;
  if (!meshPath) return false;
  meshCache.set(meshPath, { status: "ready", mesh: sourceMesh });
  return true;
}

function sortedUnique(values) {
  return [...new Set(values.filter((value) => value !== null && value !== undefined))]
    .sort((a, b) => Number(a) - Number(b));
}

function prepareCanvas(canvas) {
  const rect = canvas.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  const width = Math.max(CANVAS_MIN.width, Math.floor(rect.width));
  const height = Math.max(CANVAS_MIN.height, Math.floor(rect.height));
  canvas.width = Math.floor(width * dpr);
  canvas.height = Math.floor(height * dpr);
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { canvas, ctx, width, height, rect };
}

function drawGrid(ctx, width, height) {
  ctx.clearRect(0, 0, width, height);
}

function drawBlocked(ctx, width, height, title, lines = []) {
  ctx.save();
  const background = ctx.createLinearGradient(0, 0, width, height);
  background.addColorStop(0, "rgba(247, 250, 248, 0.72)");
  background.addColorStop(1, "rgba(235, 241, 238, 0.58)");
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, width, height);
  ctx.strokeStyle = "rgba(98, 107, 100, 0.14)";
  ctx.lineWidth = 1;
  ctx.setLineDash([7, 9]);
  ctx.strokeRect(22, 22, width - 44, height - 44);
  ctx.textAlign = "center";
  ctx.fillStyle = "#202420";
  ctx.font = "760 18px Inter, sans-serif";
  ctx.fillText(title, width / 2, height / 2 - 30);
  ctx.fillStyle = "#626b64";
  ctx.font = "650 12.5px Inter, sans-serif";
  lines.filter(Boolean).flatMap((line) => wrapLine(ctx, line, width - 96)).slice(0, 4).forEach((line, index) => {
    ctx.fillText(line, width / 2, height / 2 + index * 19);
  });
  ctx.restore();
}

function drawLoadingState(ctx, width, height, title, lines = []) {
  scheduleLoadingFrame();
  const phase = ((globalThis.performance?.now?.() ?? Date.now()) % 1600) / 1600;
  const boxWidth = Math.min(370, Math.max(250, width - 72));
  const boxHeight = 108;
  const x = width / 2 - boxWidth / 2;
  const y = height / 2 - boxHeight / 2;
  ctx.save();
  ctx.fillStyle = "rgba(247, 250, 248, 0.68)";
  ctx.fillRect(0, 0, width, height);
  ctx.shadowColor = "rgba(20, 28, 24, 0.12)";
  ctx.shadowBlur = 26;
  ctx.shadowOffsetY = 14;
  const panel = ctx.createLinearGradient(x, y, x + boxWidth, y + boxHeight);
  panel.addColorStop(0, "rgba(255, 255, 255, 0.94)");
  panel.addColorStop(1, "rgba(239, 248, 245, 0.9)");
  ctx.fillStyle = panel;
  roundRect(ctx, x, y, boxWidth, boxHeight, 12);
  ctx.fill();
  ctx.shadowColor = "transparent";

  const pulseX = x + 22;
  const pulseY = y + 28;
  for (let i = 0; i < 3; i += 1) {
    const offset = (phase + i / 3) % 1;
    ctx.beginPath();
    ctx.arc(pulseX + i * 12, pulseY, 3.5 + Math.sin(offset * Math.PI) * 1.4, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(8, 127, 122, ${0.35 + Math.sin(offset * Math.PI) * 0.42})`;
    ctx.fill();
  }

  ctx.textAlign = "left";
  ctx.fillStyle = "#202420";
  ctx.font = "760 15px Inter, sans-serif";
  ctx.fillText(title, x + 64, y + 32);
  ctx.fillStyle = "rgba(98, 107, 100, 0.84)";
  ctx.font = "650 11px Inter, sans-serif";
  lines.filter(Boolean).flatMap((line) => wrapLine(ctx, line, boxWidth - 48)).slice(0, 2).forEach((line, index) => {
    ctx.fillText(line, x + 24, y + 58 + index * 14);
  });

  const trackX = x + 24;
  const trackY = y + boxHeight - 20;
  const trackWidth = boxWidth - 48;
  ctx.lineCap = "round";
  ctx.strokeStyle = "rgba(8, 127, 122, 0.14)";
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(trackX, trackY);
  ctx.lineTo(trackX + trackWidth, trackY);
  ctx.stroke();
  const head = trackX + phase * trackWidth;
  const tail = Math.max(trackX, head - trackWidth * 0.28);
  const progress = ctx.createLinearGradient(tail, trackY, head, trackY);
  progress.addColorStop(0, "rgba(8, 127, 122, 0)");
  progress.addColorStop(1, "rgba(8, 127, 122, 0.86)");
  ctx.strokeStyle = progress;
  ctx.lineWidth = 3.5;
  ctx.beginPath();
  ctx.moveTo(tail, trackY);
  ctx.lineTo(head, trackY);
  ctx.stroke();
  ctx.restore();
}

function loadingTitle(artifactKey, artifact) {
  if (artifactKey === "sphere" && artifact?.status === "lazy_conformal_sphere") return "Preparing spherical display";
  return artifactKey === "mesh" ? "Preparing aorta mesh" : "Opening spherical display";
}

function loadingLines(scan, artifactKey, artifact) {
  const subject = `${compactFrameLabel(scan)} - ${scanKindPhrase(scan)}`;
  const work = artifactKey === "sphere" && artifact?.status === "lazy_conformal_sphere"
    ? "Running the configured display adapter."
    : artifactKey === "mesh"
      ? "Fetching real triangular mesh data."
      : "Fetching the stored spherical coordinates and available fields.";
  return [subject, work];
}

function artifactLoadErrorLines(scan, artifactKey, artifact, error) {
  const subject = `${compactFrameLabel(scan)} - ${scanKindPhrase(scan)}`;
  if (artifact?.status === "lazy_conformal_sphere") {
    return [
      subject,
      "The configured adapter could not prepare this spherical display.",
      error?.message
    ];
  }
  if (artifact?.status === "lazy_source_stl") {
    return [
      subject,
      "The local preview server could not stream the source STL for browser parsing.",
      error?.message
    ];
  }
  return [
    subject,
    artifactKey === "mesh"
      ? "The stored display derivative is unavailable; source-STL fallback will be used when possible."
      : "The stored spherical display is unavailable. A configured adapter can supply a display.",
    error?.message
  ];
}

function drawMesh(ctx, width, height, mesh, camera, viewBounds = null, field = null, options = {}) {
  const viewport = canvasViewport(width, height, options);
  const vertices = project(mesh, viewport.width, viewport.height, camera, viewBounds, options).map((point) => ({
    x: point.x + viewport.x,
    y: point.y + viewport.y,
    z: point.z
  }));
  const sphereGeometry = options.artifactKey === "sphere"
    ? canonicalSphereScreenGeometry(viewport, camera, options, vertices)
    : null;
  ctx.save();
  ctx.beginPath();
  ctx.rect(viewport.x, viewport.y, viewport.width, viewport.height);
  ctx.clip();
  if (options.artifactKey === "sphere") {
    drawSphereMapSurface(ctx, vertices, mesh, camera.opacity ?? state.mesh.opacity, field, options, sphereGeometry);
  } else {
    drawTriangles(ctx, vertices, mesh.faces, camera.opacity ?? state.mesh.opacity, field, options);
  }
  const contourContext = options.probeContext;
  if (contourContext) {
    drawSurfacePositionContour(ctx, vertices, mesh.faces, contourContext, options);
  }
  ctx.restore();
}

function drawSphereMapSurface(ctx, vertices, mesh, opacity, field = null, options = {}, sphereGeometry = null) {
  const geometry = sphereGeometry ?? sphereScreenGeometry(vertices);
  if (!geometry) return;
  drawSphereMapBackdrop(ctx, vertices, options, geometry, opacity);
  drawSphereFaceRaster(ctx, vertices, mesh, opacity, field, options, geometry);
  drawSphereBoundaryEdges(ctx, vertices, mesh.faces, options);
  drawSphereMapLighting(ctx, options, geometry, opacity);
}

function canvasViewport(width, height, options = {}) {
  if (options.viewport) return options.viewport;
  const requestedInset = options.bottomInsetPx ?? 0;
  const bottomInset = clamp(requestedInset, 0, Math.max(0, height - 160));
  return { x: 0, y: 0, width, height: height - bottomInset };
}

function drawTriangles(ctx, vertices, faces, opacity, field = null, options = {}) {
  const sphereMode = options.artifactKey === "sphere";
  const triangles = [];
  for (let i = 0; i < faces.length; i += 3) {
    const a = vertices[faces[i]];
    const b = vertices[faces[i + 1]];
    const c = vertices[faces[i + 2]];
    if (!a || !b || !c) continue;
    const ux = b.x - a.x;
    const uy = b.y - a.y;
    const vx = c.x - a.x;
    const vy = c.y - a.y;
    const nz = ux * vy - uy * vx;
    if (Math.abs(nz) < 0.01) continue;
    triangles.push({
      a,
      b,
      c,
      depth: (a.z + b.z + c.z) / 3,
      shade: sphereMode ? 0.7 : nz > 0 ? 0.68 : 0.42,
      value: field ? averageField(field.values, faces[i], faces[i + 1], faces[i + 2]) : null
    });
  }
  if (!triangles.length) return;
  triangles.sort((a, b) => b.depth - a.depth);
  const minDepth = Math.min(...triangles.map((triangle) => triangle.depth));
  const maxDepth = Math.max(...triangles.map((triangle) => triangle.depth));
  ctx.save();
  ctx.globalAlpha = clamp(opacity, 0, 1);
  for (const triangle of triangles) {
    const depth = (triangle.depth - minDepth) / Math.max(maxDepth - minDepth, 0.001);
    const shade = clamp(triangle.shade + (1 - depth) * 0.16, 0.28, 0.86);
    ctx.beginPath();
    ctx.moveTo(triangle.a.x, triangle.a.y);
    ctx.lineTo(triangle.b.x, triangle.b.y);
    ctx.lineTo(triangle.c.x, triangle.c.y);
    ctx.closePath();
    ctx.fillStyle = field && Number.isFinite(triangle.value)
      ? colorFor(triangle.value, field.scale, field.channelKey)
      : mix(options.startColor ?? "#dcebe5", options.endColor ?? "#087f7a", shade);
    ctx.fill();
  }
  ctx.restore();
}

function sphereScreenGeometry(vertices) {
  const finite = vertices.filter((point) => Number.isFinite(point?.x) && Number.isFinite(point?.y));
  if (!finite.length) return null;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minDepth = Infinity;
  let maxDepth = -Infinity;
  for (const point of finite) {
    minX = Math.min(minX, point.x);
    maxX = Math.max(maxX, point.x);
    minY = Math.min(minY, point.y);
    maxY = Math.max(maxY, point.y);
    minDepth = Math.min(minDepth, point.z);
    maxDepth = Math.max(maxDepth, point.z);
  }
  const radius = Math.max(maxX - minX, maxY - minY) * 0.5;
  if (!Number.isFinite(radius) || radius <= 2) return null;
  return {
    cx: (minX + maxX) * 0.5,
    cy: (minY + maxY) * 0.5,
    radius,
    minDepth,
    maxDepth
  };
}

function canonicalSphereScreenGeometry(viewport, camera, options = {}, vertices = []) {
  const scale = Math.min(viewport.width, viewport.height) * 0.74 * camera.zoom * (options.scaleMultiplier ?? 1) / 2;
  if (!Number.isFinite(scale) || scale <= 2) return null;
  let minDepth = Infinity;
  let maxDepth = -Infinity;
  for (const point of vertices) {
    if (!Number.isFinite(point?.z)) continue;
    minDepth = Math.min(minDepth, point.z);
    maxDepth = Math.max(maxDepth, point.z);
  }
  if (!Number.isFinite(minDepth) || !Number.isFinite(maxDepth) || maxDepth <= minDepth) {
    minDepth = -1;
    maxDepth = 1;
  }
  return {
    cx: viewport.x + viewport.width * (options.centerXRatio ?? 0.5),
    cy: viewport.y + viewport.height * (options.centerYRatio ?? 0.5),
    radius: scale,
    minDepth,
    maxDepth
  };
}

function drawSphereMapBackdrop(ctx, vertices, options = {}, geometry = sphereScreenGeometry(vertices), opacity = 1) {
  if (!geometry) return;
  const { cx, cy, radius } = geometry;
  const scaffoldAlpha = clamp(opacity, 0, 1) * (options.compactProbe ? 0.22 : 0.28);
  ctx.save();
  ctx.globalAlpha = scaffoldAlpha;
  ctx.fillStyle = "#f7fbf9";
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.fill();
  const glow = ctx.createRadialGradient(cx - radius * 0.26, cy - radius * 0.32, radius * 0.08, cx, cy, radius);
  glow.addColorStop(0, "rgba(253, 255, 253, 0.78)");
  glow.addColorStop(0.58, "rgba(218, 240, 235, 0.48)");
  glow.addColorStop(1, "rgba(139, 204, 193, 0.22)");
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = options.compactProbe ? "rgba(8, 127, 122, 0.06)" : "rgba(8, 127, 122, 0.09)";
  ctx.lineWidth = options.compactProbe ? 0.8 : 1.1;
  ctx.stroke();
  ctx.restore();
}

function drawSphereMapLighting(ctx, options = {}, geometry = null, opacity = 1) {
  if (!geometry) return;
  const { cx, cy, radius } = geometry;
  ctx.save();
  ctx.globalAlpha = clamp(opacity, 0, 1);
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.clip();
  const highlight = ctx.createRadialGradient(
    cx - radius * 0.32,
    cy - radius * 0.34,
    radius * 0.04,
    cx - radius * 0.08,
    cy - radius * 0.06,
    radius * 1.02
  );
  highlight.addColorStop(0, "rgba(255, 255, 252, 0.54)");
  highlight.addColorStop(0.34, "rgba(255, 255, 252, 0.1)");
  highlight.addColorStop(0.78, "rgba(255, 255, 252, 0)");
  highlight.addColorStop(1, "rgba(22, 77, 73, 0.1)");
  ctx.fillStyle = highlight;
  ctx.fillRect(cx - radius, cy - radius, radius * 2, radius * 2);
  const rim = ctx.createRadialGradient(cx, cy, radius * 0.58, cx, cy, radius);
  rim.addColorStop(0, "rgba(255, 255, 255, 0)");
  rim.addColorStop(0.78, "rgba(9, 110, 105, 0.02)");
  rim.addColorStop(1, options.compactProbe ? "rgba(7, 91, 87, 0.09)" : "rgba(7, 91, 87, 0.13)");
  ctx.fillStyle = rim;
  ctx.fillRect(cx - radius, cy - radius, radius * 2, radius * 2);
  ctx.restore();
}

function drawSphereFieldTexture(ctx, vertices, mesh, opacity, field = null, options = {}, geometry = sphereScreenGeometry(vertices)) {
  if (!geometry) return;
  const { cx, cy, radius, minDepth, maxDepth } = geometry;
  const depthSpan = Math.max(maxDepth - minDepth, 1e-6);
  const frontCut = minDepth + depthSpan * 0.62;
  const boundaryDistance = mesh?.fields?.boundary_distance;
  const points = [];
  for (let index = 0; index < vertices.length; index += 1) {
    const point = vertices[index];
    if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y) || !Number.isFinite(point.z)) continue;
    const depthT = clamp((point.z - minDepth) / depthSpan, 0, 1);
    const reliability = 0.24 + boundaryReliability(boundaryDistance, index, options) * 0.76;
    const value = field?.values?.[index];
    const dx = point.x - cx;
    const dy = point.y - cy;
    if (dx * dx + dy * dy > radius * radius * 1.08) continue;
    points.push({
      x: point.x,
      y: point.y,
      t: field && Number.isFinite(value) ? fieldIntensityT(value, field.scale, field.channelKey) : 0.66,
      reliability,
      depthWeight: point.z <= frontCut ? 1 - depthT : 0.28 * (1 - depthT)
    });
  }
  if (!points.length) return;
  const sampleStep = clamp(radius / (options.compactProbe ? 58 : 78), options.compactProbe ? 2.6 : 2.4, options.compactProbe ? 4.2 : 3.4);
  const searchRadius = clamp(radius / (options.compactProbe ? 3.8 : 4.4), options.compactProbe ? 24 : 28, options.compactProbe ? 58 : 72);
  const grid = sphereTexturePointGrid(points, searchRadius);
  const searchRadiusSq = searchRadius * searchRadius;
  const expandedRadiusSq = (searchRadius * 1.8) ** 2;
  const sphereRadiusSq = radius * radius;
  const baseAlpha = field ? (options.compactProbe ? 0.72 : 0.82) : (options.compactProbe ? 0.38 : 0.46);
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.clip();
  for (let y = cy - radius; y <= cy + radius; y += sampleStep) {
    for (let x = cx - radius; x <= cx + radius; x += sampleStep) {
      const dx = x - cx;
      const dy = y - cy;
      const normalizedRadiusSq = (dx * dx + dy * dy) / sphereRadiusSq;
      if (normalizedRadiusSq > 1) continue;
      const local = interpolateSphereTexture(grid, x, y, searchRadiusSq)
        ?? interpolateSphereTexture(grid, x, y, expandedRadiusSq);
      if (!local) continue;
      const normalZ = Math.sqrt(Math.max(0, 1 - normalizedRadiusSq));
      const shade = 0.74 + normalZ * 0.2;
      const alpha = clamp(baseAlpha * local.coverage * shade * opacity, 0, options.compactProbe ? 0.72 : 0.9);
      ctx.globalAlpha = alpha;
      ctx.fillStyle = field ? sequentialFieldColor(local.t) : (options.endColor ?? "#087f7a");
      ctx.fillRect(x - sampleStep * 0.62, y - sampleStep * 0.62, sampleStep * 1.28, sampleStep * 1.28);
    }
  }
  ctx.restore();
}

function drawSphereFaceRaster(ctx, vertices, mesh, opacity, field = null, options = {}, geometry = sphereScreenGeometry(vertices)) {
  if (!geometry || !mesh?.faces?.length) return;
  const { cx, cy, radius } = geometry;
  const x0 = Math.max(0, Math.floor(cx - radius - 2));
  const y0 = Math.max(0, Math.floor(cy - radius - 2));
  const width = Math.max(1, Math.ceil(radius * 2 + 4));
  const height = Math.max(1, Math.ceil(radius * 2 + 4));
  const raster = document.createElement("canvas");
  raster.width = width;
  raster.height = height;
  const rasterCtx = raster.getContext("2d", { willReadFrequently: false });
  if (!rasterCtx) return;
  const image = rasterCtx.createImageData(width, height);
  const depth = new Float32Array(width * height);
  depth.fill(Infinity);
  const faces = mesh.faces;
  const alpha = Math.round(255 * clamp(opacity, 0, 1));
  const defaultColor = rgbComponents(options.endColor ?? "#087f7a");
  const fieldValues = field?.values;

  for (let i = 0; i < faces.length; i += 3) {
    const ia = faces[i];
    const ib = faces[i + 1];
    const ic = faces[i + 2];
    if (!sphereFaceSupported(mesh, i / 3, ia, ib, ic)) continue;
    const a = vertices[ia];
    const b = vertices[ib];
    const c = vertices[ic];
    if (!a || !b || !c) continue;
    const winding = triangleScreenWinding(a, b, c);
    if (Math.abs(winding) <= 0.01) continue;
    const minX = clamp(Math.floor(Math.min(a.x, b.x, c.x)) - x0, 0, width - 1);
    const maxX = clamp(Math.ceil(Math.max(a.x, b.x, c.x)) - x0, 0, width - 1);
    const minY = clamp(Math.floor(Math.min(a.y, b.y, c.y)) - y0, 0, height - 1);
    const maxY = clamp(Math.ceil(Math.max(a.y, b.y, c.y)) - y0, 0, height - 1);
    if (maxX < minX || maxY < minY) continue;
    const va = fieldValues?.[ia];
    const vb = fieldValues?.[ib];
    const vc = fieldValues?.[ic];
    for (let py = minY; py <= maxY; py += 1) {
      const sy = y0 + py + 0.5;
      for (let px = minX; px <= maxX; px += 1) {
        const sx = x0 + px + 0.5;
        const dx = sx - cx;
        const dy = sy - cy;
        if (dx * dx + dy * dy > radius * radius) continue;
        const bary = triangleBarycentric(sx, sy, a, b, c);
        if (!bary) continue;
        const pixel = py * width + px;
        const z = a.z * bary.alpha + b.z * bary.beta + c.z * bary.gamma;
        if (z >= depth[pixel]) continue;
        depth[pixel] = z;
        const color = field && fieldValues
          ? interpolatedFieldColor(field, va, vb, vc, bary, defaultColor)
          : defaultColor;
        const offset = pixel * 4;
        image.data[offset] = color[0];
        image.data[offset + 1] = color[1];
        image.data[offset + 2] = color[2];
        image.data[offset + 3] = alpha;
      }
    }
  }

  rasterCtx.putImageData(image, 0, 0);
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.clip();
  ctx.drawImage(raster, x0, y0);
  ctx.restore();
}

function sphereFaceSupported(mesh, faceIndex, ia, ib, ic) {
  const physicalFaceMask = mesh.physical_face_mask ?? mesh.fields?.physical_face_mask;
  if (Array.isArray(physicalFaceMask) && physicalFaceMask[faceIndex] === false) return false;
  const interfaceFaceMask = mesh.interface_face_mask ?? mesh.fields?.interface_face_mask;
  if (Array.isArray(interfaceFaceMask) && interfaceFaceMask[faceIndex] === true) return false;
  const physicalVertexMask = mesh.physical_vertex_mask ?? mesh.fields?.physical_vertex_mask ?? mesh.fields?.physical_mask;
  if (Array.isArray(physicalVertexMask)) {
    return [ia, ib, ic].every((index) => physicalVertexMask[index] !== false && physicalVertexMask[index] !== 0);
  }
  return true;
}

function interpolatedFieldColor(field, va, vb, vc, bary, fallback) {
  let weight = 0;
  let value = 0;
  if (Number.isFinite(va)) {
    weight += bary.alpha;
    value += va * bary.alpha;
  }
  if (Number.isFinite(vb)) {
    weight += bary.beta;
    value += vb * bary.beta;
  }
  if (Number.isFinite(vc)) {
    weight += bary.gamma;
    value += vc * bary.gamma;
  }
  if (weight <= 1e-6) return fallback;
  return rgbComponents(colorFor(value / weight, field.scale, field.channelKey));
}

function rgbComponents(color) {
  if (typeof color !== "string") return [8, 127, 122];
  if (color.startsWith("#")) return hexToRgb(color);
  const channels = color.match(/\d+(\.\d+)?/g)?.slice(0, 3).map((value) => Number(value));
  return channels?.length === 3 && channels.every(Number.isFinite)
    ? channels.map((value) => clamp(Math.round(value), 0, 255))
    : [8, 127, 122];
}

function sphereTexturePointGrid(points, cellSize) {
  const cells = new Map();
  for (const point of points) {
    const cellX = Math.floor(point.x / cellSize);
    const cellY = Math.floor(point.y / cellSize);
    const key = `${cellX}:${cellY}`;
    const cell = cells.get(key);
    if (cell) cell.push(point);
    else cells.set(key, [point]);
  }
  return { cells, cellSize };
}

function interpolateSphereTexture(grid, x, y, radiusSq) {
  const { cells, cellSize } = grid;
  const radius = Math.sqrt(radiusSq);
  const cx = Math.floor(x / cellSize);
  const cy = Math.floor(y / cellSize);
  const reach = Math.ceil(radius / cellSize);
  let weightSum = 0;
  let tSum = 0;
  for (let gy = cy - reach; gy <= cy + reach; gy += 1) {
    for (let gx = cx - reach; gx <= cx + reach; gx += 1) {
      const cell = cells.get(`${gx}:${gy}`);
      if (!cell) continue;
      for (const point of cell) {
        const dx = point.x - x;
        const dy = point.y - y;
        const distanceSq = dx * dx + dy * dy;
        if (distanceSq > radiusSq) continue;
        const radialWeight = (1 - distanceSq / radiusSq) ** 2;
        const weight = radialWeight * point.reliability * (0.38 + point.depthWeight * 0.62);
        if (weight <= 0) continue;
        weightSum += weight;
        tSum += point.t * weight;
      }
    }
  }
  if (weightSum <= 1e-6) return null;
  return {
    t: clamp(tSum / weightSum, 0, 1),
    coverage: clamp(0.52 + weightSum / 4.2, 0.52, 1)
  };
}

function boundaryReliability(boundaryDistance, index, options = {}) {
  if (!Array.isArray(boundaryDistance) || boundaryDistance.length <= index) return 1;
  const value = Number(boundaryDistance[index]);
  if (!Number.isFinite(value)) return 1;
  const collar = options.compactProbe ? 0.35 : 0.25;
  const full = options.compactProbe ? 0.72 : 0.55;
  return smoothstep(collar, full, value);
}

function drawSphereBoundaryEdges(ctx, vertices, faces, options = {}) {
  const edgeMap = new Map();
  for (let i = 0; i < faces.length; i += 3) {
    const face = [faces[i], faces[i + 1], faces[i + 2]];
    const a = vertices[face[0]];
    const b = vertices[face[1]];
    const c = vertices[face[2]];
    if (!a || !b || !c) continue;
    const nz = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
    for (let corner = 0; corner < 3; corner += 1) {
      const first = face[corner];
      const second = face[(corner + 1) % 3];
      const key = first < second ? `${first}:${second}` : `${second}:${first}`;
      const record = edgeMap.get(key) ?? { count: 0, first, second, visible: false };
      record.count += 1;
      record.visible ||= Math.abs(nz) > 0.01;
      edgeMap.set(key, record);
    }
  }
  const edges = [...edgeMap.values()].filter((edge) => edge.count === 1 && edge.visible);
  if (!edges.length) return;
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.lineWidth = options.compactProbe ? 1.15 : 1.35;
  ctx.strokeStyle = "rgba(251, 252, 251, 0.72)";
  for (const edge of edges) {
    const a = vertices[edge.first];
    const b = vertices[edge.second];
    if (!a || !b) continue;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }
  ctx.lineWidth = options.compactProbe ? 0.55 : 0.7;
  ctx.strokeStyle = "rgba(32, 36, 32, 0.22)";
  for (const edge of edges) {
    const a = vertices[edge.first];
    const b = vertices[edge.second];
    if (!a || !b) continue;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }
  ctx.restore();
}

function project(mesh, width, height, camera, viewBounds = null, options = {}) {
  const vertices = mesh.vertices;
  const canonicalSphereFrame = options.canonicalSphereFrame || options.artifactKey === "sphere";
  const meshBounds = canonicalSphereFrame
    ? { min: [-1, -1, -1], max: [1, 1, 1] }
    : mesh.bounds ?? boundsFromVertices(vertices);
  const scaleBounds = viewBounds ?? meshBounds;
  const center = canonicalSphereFrame
    ? [0, 0, 0]
    : [
        (meshBounds.min[0] + meshBounds.max[0]) / 2,
        (meshBounds.min[1] + meshBounds.max[1]) / 2,
        (meshBounds.min[2] + meshBounds.max[2]) / 2
      ];
  const span = Math.max(
    scaleBounds.max[0] - scaleBounds.min[0],
    scaleBounds.max[1] - scaleBounds.min[1],
    scaleBounds.max[2] - scaleBounds.min[2],
    1
  );
  const scale = Math.min(width, height) * 0.74 * camera.zoom * (options.scaleMultiplier ?? 1) / span;
  const yaw = camera.angle ?? 0;
  const pitch = camera.pitch ?? DEFAULT_CAMERA_PITCH;
  const cosYaw = Math.cos(yaw);
  const sinYaw = Math.sin(yaw);
  const cosPitch = Math.cos(pitch);
  const sinPitch = Math.sin(pitch);
  const points = [];
  for (let i = 0; i < vertices.length; i += 3) {
    const x = vertices[i] - center[0];
    const y = vertices[i + 1] - center[1];
    const z = vertices[i + 2] - center[2];
    const rx = x * cosYaw + z * sinYaw;
    const rz = -x * sinYaw + z * cosYaw;
    const ry = y * cosPitch - rz * sinPitch;
    const pz = y * sinPitch + rz * cosPitch;
    points.push({
      x: width * (options.centerXRatio ?? 0.5) + rx * scale,
      y: height * (options.centerYRatio ?? 0.5) - ry * scale,
      z: pz
    });
  }
  return points;
}

function drawProbe(ctx, width, height, mesh, camera, artifactKey, viewBounds = null, options = {}) {
  const context = options.probeContext;
  if (!context) return;
  const index = context.index;
  if (!Number.isInteger(index) || index < 0 || index >= mesh.vertices.length / 3) return;
  const viewport = canvasViewport(width, height, options);
  const projected = project(mesh, viewport.width, viewport.height, camera, viewBounds, options).map((point) => ({
    x: point.x + viewport.x,
    y: point.y + viewport.y,
    z: point.z
  }));
  const point = projectedProbePoint(projected, context) ?? projected[index];
  if (!point) return;
  const compact = Boolean(options.compactProbe);
  const stationContour = Boolean(options.stationContour);
  ctx.save();
  if (artifactKey !== "sphere" && !stationContour) {
    drawProbeReferences(ctx, projected, context, artifactKey, { labels: !compact, compact });
  }
  drawProbeReticle(ctx, point, context?.pinned, compact);
  if (!compact && artifactKey !== "sphere" && !stationContour) {
    const overlayWidth = viewport.x + viewport.width;
    const overlayHeight = viewport.y + viewport.height;
    drawProbeCallout(ctx, overlayWidth, overlayHeight, point, context);
    drawProbeRuler(ctx, overlayWidth, overlayHeight, context);
  }
  ctx.restore();
}

function projectedProbePoint(projected, context) {
  const vertices = context?.vertices;
  const barycentric = context?.barycentric;
  if (!validBarycentric(barycentric) || !Array.isArray(vertices) || vertices.length !== 3) return null;
  const a = projected[vertices[0]];
  const b = projected[vertices[1]];
  const c = projected[vertices[2]];
  if (!a || !b || !c) return null;
  return {
    x: a.x * barycentric.alpha + b.x * barycentric.beta + c.x * barycentric.gamma,
    y: a.y * barycentric.alpha + b.y * barycentric.beta + c.y * barycentric.gamma,
    z: a.z * barycentric.alpha + b.z * barycentric.beta + c.z * barycentric.gamma
  };
}

function drawSurfacePositionContour(ctx, vertices, faces, context, options = {}) {
  const ratios = context?.values ?? context?.coordinate?.ratios;
  const target = Number.isFinite(context?.target) ? context.target : context?.ratio;
  if (!ratios || !Number.isFinite(target)) return;
  const segments = [];
  for (let i = 0; i < faces.length; i += 3) {
    const ia = faces[i];
    const ib = faces[i + 1];
    const ic = faces[i + 2];
    const a = vertices[ia];
    const b = vertices[ib];
    const c = vertices[ic];
    const ra = ratios[ia];
    const rb = ratios[ib];
    const rc = ratios[ic];
    if (!a || !b || !c || !Number.isFinite(ra) || !Number.isFinite(rb) || !Number.isFinite(rc)) continue;
    const ux = b.x - a.x;
    const uy = b.y - a.y;
    const vx = c.x - a.x;
    const vy = c.y - a.y;
    const nz = ux * vy - uy * vx;
    if (Math.abs(nz) <= 0.01) continue;
    const points = [
      contourEdgePoint(a, b, ra, rb, target),
      contourEdgePoint(b, c, rb, rc, target),
      contourEdgePoint(c, a, rc, ra, target)
    ].filter(Boolean);
    const uniquePoints = uniqueContourPoints(points);
    if (uniquePoints.length < 2) continue;
    segments.push({
      a: uniquePoints[0],
      b: uniquePoints[1],
      depth: (uniquePoints[0].z + uniquePoints[1].z) / 2
    });
  }
  if (!segments.length) return;
  segments.sort((a, b) => b.depth - a.depth);
  const minDepth = Math.min(...segments.map((segment) => segment.depth));
  const maxDepth = Math.max(...segments.map((segment) => segment.depth));
  const frontCutoff = minDepth + (maxDepth - minDepth) * 0.58;
  const hiddenSegments = segments.filter((segment) => segment.depth > frontCutoff);
  const frontSegments = segments.filter((segment) => segment.depth <= frontCutoff);
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  if (hiddenSegments.length) {
    ctx.globalAlpha = options.compactProbe ? 0.22 : 0.28;
    ctx.strokeStyle = "rgba(32, 36, 32, 0.48)";
    ctx.lineWidth = options.compactProbe ? 0.8 : 1.1;
    for (const segment of hiddenSegments) {
      ctx.beginPath();
      ctx.moveTo(segment.a.x, segment.a.y);
      ctx.lineTo(segment.b.x, segment.b.y);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }
  ctx.strokeStyle = "rgba(251, 252, 251, 0.82)";
  ctx.lineWidth = options.compactProbe ? 2.8 : 4.2;
  for (const segment of frontSegments) {
    ctx.beginPath();
    ctx.moveTo(segment.a.x, segment.a.y);
    ctx.lineTo(segment.b.x, segment.b.y);
    ctx.stroke();
  }
  ctx.strokeStyle = "rgba(32, 36, 32, 0.64)";
  ctx.lineWidth = options.compactProbe ? 0.9 : 1.35;
  for (const segment of frontSegments) {
    ctx.beginPath();
    ctx.moveTo(segment.a.x, segment.a.y);
    ctx.lineTo(segment.b.x, segment.b.y);
    ctx.stroke();
  }
  ctx.restore();
}

function contourEdgePoint(a, b, av, bv, target) {
  const low = Math.min(av, bv);
  const high = Math.max(av, bv);
  if (target < low || target > high || Math.abs(bv - av) < 1e-7) return null;
  const t = clamp((target - av) / (bv - av), 0, 1);
  return {
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
    z: a.z + (b.z - a.z) * t
  };
}

function uniqueContourPoints(points) {
  const uniquePoints = [];
  for (const point of points) {
    const duplicate = uniquePoints.some((candidate) => {
      const dx = candidate.x - point.x;
      const dy = candidate.y - point.y;
      return dx * dx + dy * dy < 0.25;
    });
    if (!duplicate) uniquePoints.push(point);
  }
  return uniquePoints;
}

function drawProbeReferences(ctx, projected, context, artifactKey, { labels = true, compact = false } = {}) {
  if (!context?.coordinate) return;
  const proximal = projected[context.coordinate.proximalIndex];
  const distal = projected[context.coordinate.distalIndex];
  drawEndpointReference(ctx, proximal, context.coordinate.startLabel ?? "s=0", artifactKey, true, { labels, compact });
  drawEndpointReference(ctx, distal, context.coordinate.endLabel ?? "s=1", artifactKey, false, { labels, compact });
}

function drawEndpointReference(ctx, point, label, artifactKey, prominent, { labels = true, compact = false } = {}) {
  if (!point) return;
  ctx.save();
  ctx.beginPath();
  ctx.arc(point.x, point.y, compact ? 3.2 : prominent ? 6 : 4.5, 0, Math.PI * 2);
  ctx.fillStyle = "rgba(251, 252, 251, 0.68)";
  ctx.strokeStyle = "rgba(32, 36, 32, 0.46)";
  ctx.lineWidth = compact ? 0.9 : prominent ? 1.4 : 1;
  ctx.fill();
  ctx.stroke();
  if (labels) {
    ctx.font = "700 9.5px Inter, sans-serif";
    ctx.textAlign = "center";
    ctx.fillStyle = "rgba(32, 36, 32, 0.62)";
    ctx.fillText(label, point.x, point.y - 10);
  }
  ctx.restore();
}

function drawProbeReticle(ctx, point, pinned, compact = false) {
  const coreRadius = compact ? (pinned ? 5.2 : 4.3) : (pinned ? 9 : 7);
  const outerRadius = compact ? (pinned ? 8.5 : 7) : (pinned ? 15 : 12);
  ctx.save();
  ctx.strokeStyle = "rgba(251, 252, 251, 0.94)";
  ctx.lineWidth = compact ? 2.5 : pinned ? 4 : 3;
  ctx.beginPath();
  ctx.arc(point.x, point.y, coreRadius, 0, Math.PI * 2);
  ctx.stroke();
  ctx.strokeStyle = "rgba(32, 36, 32, 0.74)";
  ctx.lineWidth = compact ? 1.05 : pinned ? 1.8 : 1.4;
  ctx.beginPath();
  ctx.arc(point.x, point.y, coreRadius, 0, Math.PI * 2);
  ctx.stroke();
  ctx.strokeStyle = "rgba(32, 36, 32, 0.5)";
  ctx.lineWidth = compact ? 0.8 : 1;
  ctx.beginPath();
  ctx.arc(point.x, point.y, outerRadius, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
}

function drawProbeCallout(ctx, width, height, point, context) {
  const percent = context ? Math.round(context.ratio * 100) : null;
  const qualified = Boolean(context?.coordinate?.qualified);
  const anchor = context?.coordinate?.startLabel ?? (qualified ? "proximal" : "s=0");
  const primary = context
    ? qualified ? `${percent}% from ${anchor}` : `s = ${formatUnitInterval(context.ratio)}`
    : "linked vertex";
  const secondary = qualified
    ? "centerline coordinate"
    : context ? "PC1 projection; display only" : "";
  ctx.save();
  ctx.font = "760 11px Inter, sans-serif";
  const primaryWidth = ctx.measureText(primary).width;
  ctx.font = "650 9.5px Inter, sans-serif";
  const secondaryWidth = secondary ? ctx.measureText(secondary).width : 0;
  const boxWidth = Math.min(Math.max(primaryWidth, secondaryWidth) + 22, 178);
  const boxHeight = secondary ? 39 : 25;
  const x = clamp(point.x + 14, 10, width - boxWidth - 10);
  const y = clamp(point.y - boxHeight - 14, 10, height - boxHeight - 10);
  ctx.beginPath();
  ctx.moveTo(point.x, point.y);
  ctx.lineTo(x + 8, y + boxHeight - 8);
  ctx.strokeStyle = "rgba(32, 36, 32, 0.28)";
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.fillStyle = "rgba(251, 252, 251, 0.9)";
  ctx.strokeStyle = "rgba(32, 36, 32, 0.13)";
  roundRect(ctx, x, y, boxWidth, boxHeight, 8);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = "#202420";
  ctx.font = "760 11px Inter, sans-serif";
  ctx.textAlign = "left";
  ctx.fillText(primary, x + 11, y + 16);
  if (secondary) {
    ctx.fillStyle = "rgba(98, 107, 100, 0.82)";
    ctx.font = "650 9.5px Inter, sans-serif";
    ctx.fillText(secondary, x + 11, y + 30);
  }
  ctx.restore();
}

function drawProbeRuler(ctx, width, height, context) {
  if (!context) return;
  const rulerWidth = Math.min(220, Math.max(148, width * 0.2));
  const x = clamp(width - rulerWidth - 30, 18, width - rulerWidth - 18);
  const y = height - 34;
  const tickX = x + rulerWidth * context.ratio;
  ctx.save();
  ctx.strokeStyle = "rgba(32, 36, 32, 0.2)";
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x + rulerWidth, y);
  ctx.stroke();
  ctx.strokeStyle = "rgba(32, 36, 32, 0.72)";
  ctx.lineWidth = 1.8;
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(tickX, y);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(tickX, y, 4.5, 0, Math.PI * 2);
  ctx.fillStyle = "rgba(251, 252, 251, 0.94)";
  ctx.fill();
  ctx.strokeStyle = "rgba(32, 36, 32, 0.72)";
  ctx.lineWidth = 1.2;
  ctx.stroke();
  ctx.font = "700 9.5px Inter, sans-serif";
  ctx.fillStyle = "rgba(32, 36, 32, 0.62)";
  ctx.textAlign = "left";
  ctx.fillText(context.coordinate.startLabel ?? (context.coordinate.qualified ? "proximal" : "s=0"), x, y + 15);
  ctx.textAlign = "right";
  ctx.fillText(context.coordinate.endLabel ?? (context.coordinate.qualified ? "distal" : "s=1"), x + rulerWidth, y + 15);
  ctx.textAlign = "center";
  ctx.fillStyle = "#202420";
  ctx.fillText(context.coordinate.qualified ? `${Math.round(context.ratio * 100)}%` : `s=${formatUnitInterval(context.ratio)}`, tickX, y - 8);
  ctx.restore();
}

function nearestProbe(canvas, artifactKey, event) {
  if (state.viewKey === "compare_ct") return nearestSequenceProbe(canvas, artifactKey, event);
  const scan = selectedScan();
  const artifact = artifactState(scan, artifactKey);
  const cached = artifact.path ? meshCache.get(artifact.path) : null;
  if (cached?.status !== "ready") return null;
  const rect = canvas.getBoundingClientRect();
  const x = event.clientX - rect.left;
  const y = event.clientY - rect.top;
  const camera = artifactKey === "sphere" ? state.sphere : state.mesh;
  const options = projectionOptions(artifactKey);
  const viewport = canvasViewport(rect.width, rect.height, options);
  const projected = project(cached.mesh, viewport.width, viewport.height, camera, null, { ...options, artifactKey }).map((point) => ({
    x: point.x + viewport.x,
    y: point.y + viewport.y,
    z: point.z
  }));
  const hit = pickVisibleProbeHit(cached.mesh, projected, x, y);
  return hit ? {
    index: hit.index,
    scanId: scan.scan_id,
    ratio: probeStationRatio(scan, artifactKey, cached.mesh, hit),
    vertices: hit.vertices ?? null,
    barycentric: hit.barycentric ?? null
  } : null;
}

function nearestVertex(canvas, artifactKey, event) {
  return nearestProbe(canvas, artifactKey, event);
}

function nearestSequenceProbe(canvas, artifactKey, event) {
  const selected = selectedScan();
  const targets = sequencePathStops(selected);
  if (targets.length < 2) return null;
  const rect = canvas.getBoundingClientRect();
  const x = event.clientX - rect.left;
  const y = event.clientY - rect.top;
  const area = sequenceArea(rect.width, rect.height, targets.length, artifactKey);
  const gutter = 12;
  const slot = (area.width - gutter * (targets.length - 1)) / targets.length;
  const ready = targets
    .map((scan) => {
      const artifact = artifactState(scan, artifactKey);
      const cached = artifact.path ? meshCache.get(artifact.path) : null;
      return cached?.status === "ready" ? { scan, mesh: cached.mesh } : null;
    })
    .filter(Boolean);
  const bounds = artifactKey === "mesh" ? meshSetBounds(ready.map((item) => item.mesh)) : null;
  let best = null;
  targets.forEach((scan, index) => {
    const item = ready.find((candidate) => candidate.scan.scan_id === scan.scan_id);
    if (!item) return;
    const viewport = {
      x: area.x + index * (slot + gutter),
      y: area.y,
      width: slot,
      height: area.height
    };
    if (x < viewport.x || x > viewport.x + viewport.width || y < viewport.y || y > viewport.y + viewport.height) return;
    const active = scan.scan_id === state.selectedScanId;
    const camera = sequenceCamera(artifactKey, active, targets.length);
    const projectOptions = artifactKey === "sphere"
      ? { artifactKey, scaleMultiplier: 0.86 }
      : {};
    const projected = project(item.mesh, viewport.width, viewport.height, camera, bounds, projectOptions);
    const shifted = projected.map((point) => ({ x: point.x + viewport.x, y: point.y + viewport.y, z: point.z }));
    const hit = pickVisibleProbeHit(item.mesh, shifted, x, y);
    if (hit) {
      best = {
        index: hit.index,
        scanId: scan.scan_id,
        ratio: probeStationRatio(scan, artifactKey, item.mesh, hit),
        vertices: hit.vertices ?? null,
        barycentric: hit.barycentric ?? null
      };
    }
  });
  return best;
}

function probeStationRatio(scan, artifactKey, renderMesh, hit) {
  const contextMesh = probeContextMesh(scan, artifactKey, renderMesh, {
    index: hit?.index,
    scanId: scan?.scan_id
  }) ?? renderMesh;
  const coordinate = surfaceLongitudinalContext(contextMesh);
  if (!coordinate?.ratios) return null;
  const ratio = interpolateHitRatio(coordinate.ratios, hit);
  if (Number.isFinite(ratio)) return ratio;
  const vertexRatio = coordinate.ratios[hit.index];
  return Number.isFinite(vertexRatio) ? vertexRatio : null;
}

function interpolateHitRatio(ratios, hit) {
  const vertices = hit?.vertices;
  const barycentric = hit?.barycentric;
  if (!vertices || !barycentric) return null;
  const [ia, ib, ic] = vertices;
  const ra = ratios[ia];
  const rb = ratios[ib];
  const rc = ratios[ic];
  if (!Number.isFinite(ra) || !Number.isFinite(rb) || !Number.isFinite(rc)) return null;
  return clamp(ra * barycentric.alpha + rb * barycentric.beta + rc * barycentric.gamma, 0, 1);
}

function pickVisibleProbeHit(mesh, projected, x, y) {
  const faces = mesh?.faces ?? [];
  let bestFace = null;
  for (let i = 0; i < faces.length; i += 3) {
    const ia = faces[i];
    const ib = faces[i + 1];
    const ic = faces[i + 2];
    const a = projected[ia];
    const b = projected[ib];
    const c = projected[ic];
    if (!a || !b || !c) continue;
    const winding = triangleScreenWinding(a, b, c);
    if (Math.abs(winding) <= 0.01) continue;
    const barycentric = triangleBarycentric(x, y, a, b, c);
    if (!barycentric) continue;
    const depth = a.z * barycentric.alpha + b.z * barycentric.beta + c.z * barycentric.gamma;
    if (!bestFace || depth < bestFace.depth) {
      bestFace = { depth, vertices: [ia, ib, ic], barycentric };
    }
  }
  if (bestFace) {
    return {
      index: nearestOfVertices(projected, bestFace.vertices, x, y),
      vertices: bestFace.vertices,
      barycentric: bestFace.barycentric
    };
  }

  const candidates = [];
  const maxDistance = 24 * 24;
  const tested = new Set();
  for (let i = 0; i < faces.length; i += 3) {
    const indices = [faces[i], faces[i + 1], faces[i + 2]];
    const a = projected[indices[0]];
    const b = projected[indices[1]];
    const c = projected[indices[2]];
    if (!a || !b || !c || Math.abs(triangleScreenWinding(a, b, c)) <= 0.01) continue;
    for (const vertex of indices) {
      if (tested.has(vertex)) continue;
      tested.add(vertex);
      const point = projected[vertex];
      const dx = point.x - x;
      const dy = point.y - y;
      const distance = dx * dx + dy * dy;
      if (distance <= maxDistance) candidates.push({ vertex, distance, depth: point.z });
    }
  }
  if (!candidates.length) return null;
  const closestDistance = Math.min(...candidates.map((candidate) => candidate.distance));
  const localCandidates = candidates.filter((candidate) => candidate.distance <= closestDistance + 100);
  localCandidates.sort((a, b) => (a.depth - b.depth) || (a.distance - b.distance));
  const index = localCandidates[0]?.vertex;
  return Number.isInteger(index) ? { index } : null;
}

function nearestOfVertices(projected, vertices, x, y) {
  let best = vertices[0];
  let bestDistance = Infinity;
  for (const vertex of vertices) {
    const point = projected[vertex];
    if (!point) continue;
    const dx = point.x - x;
    const dy = point.y - y;
    const distance = dx * dx + dy * dy;
    if (distance < bestDistance) {
      bestDistance = distance;
      best = vertex;
    }
  }
  return best;
}

function triangleScreenWinding(a, b, c) {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

function triangleBarycentric(x, y, a, b, c) {
  const denominator = ((b.y - c.y) * (a.x - c.x)) + ((c.x - b.x) * (a.y - c.y));
  if (Math.abs(denominator) < 1e-6) return null;
  const alpha = (((b.y - c.y) * (x - c.x)) + ((c.x - b.x) * (y - c.y))) / denominator;
  const beta = (((c.y - a.y) * (x - c.x)) + ((a.x - c.x) * (y - c.y))) / denominator;
  const gamma = 1 - alpha - beta;
  const tolerance = 0.015;
  if (alpha < -tolerance || beta < -tolerance || gamma < -tolerance) return null;
  return { alpha, beta, gamma };
}

function drawTemporalGuide(ctx, viewport, active) {
  const x = viewport.x + viewport.width / 2;
  const top = viewport.y + 12;
  const bottom = Math.max(top + 10, viewport.y + viewport.height - 58);
  ctx.save();
  const gradient = ctx.createLinearGradient(x, top, x, bottom);
  gradient.addColorStop(0, active ? "rgba(8, 127, 122, 0.46)" : "rgba(32, 36, 32, 0.1)");
  gradient.addColorStop(0.76, active ? "rgba(8, 127, 122, 0.22)" : "rgba(32, 36, 32, 0.045)");
  gradient.addColorStop(1, "rgba(32, 36, 32, 0)");
  ctx.strokeStyle = gradient;
  ctx.lineWidth = active ? 1.5 : 1;
  ctx.beginPath();
  ctx.moveTo(x, top);
  ctx.lineTo(x, bottom);
  ctx.stroke();
  ctx.restore();
}

function drawLabelChip(ctx, viewport, scan, active) {
  const label = scanLabelParts(scan);
  ctx.save();
  ctx.font = "780 13px Inter, sans-serif";
  const mainWidth = ctx.measureText(label.main).width;
  ctx.font = "700 8px Inter, sans-serif";
  const detailWidth = ctx.measureText(label.detail).width;
  const width = Math.min(Math.max(mainWidth + detailWidth + 34, 70), Math.max(58, viewport.width - 10));
  const x = viewport.x + viewport.width / 2 - width / 2;
  const y = viewport.y + viewport.height - 44;
  const accent = label.kind === "synthetic" ? "rgba(123, 91, 158, 1)" : "rgba(8, 127, 122, 1)";
  const fill = ctx.createLinearGradient(x, y, x + width, y + 30);
  fill.addColorStop(0, active ? accent : "rgba(255, 255, 255, 0.92)");
  fill.addColorStop(1, active ? "rgba(5, 93, 89, 0.96)" : "rgba(244, 248, 246, 0.88)");
  ctx.shadowColor = active ? "rgba(8, 127, 122, 0.22)" : "rgba(20, 28, 24, 0.1)";
  ctx.shadowBlur = active ? 16 : 10;
  ctx.shadowOffsetY = 5;
  ctx.fillStyle = fill;
  roundRect(ctx, x, y, width, 30, 9);
  ctx.fill();
  ctx.shadowColor = "transparent";
  ctx.fillStyle = active ? "rgba(255, 255, 255, 0.94)" : accent;
  ctx.beginPath();
  ctx.arc(x + 13, y + 15, 3.2, 0, Math.PI * 2);
  ctx.fill();
  ctx.textAlign = "left";
  ctx.fillStyle = active ? "#ffffff" : "#202420";
  ctx.font = "780 13px Inter, sans-serif";
  ctx.fillText(label.main, x + 23, y + 18);
  ctx.fillStyle = active ? "rgba(255, 255, 255, 0.74)" : "rgba(98, 107, 100, 0.8)";
  ctx.font = "760 8px Inter, sans-serif";
  ctx.fillText(label.detail, x + 25 + mainWidth, y + 17);
  ctx.restore();
}

function drawSequencePlaceholder(ctx, viewport, scan, artifactKey) {
  const artifact = artifactState(scan, artifactKey);
  const cached = artifact.path ? meshCache.get(artifact.path) : null;
  const autoLoads = artifact.displayable && shouldAutoloadSequenceArtifact(scan, artifact, artifactKey);
  const waitingForSelection = artifact.displayable && !autoLoads && !cached;
  const loading = autoLoads && cached?.status !== "error";
  const title = artifact.displayable
    ? cached?.status === "error" ? "load failed" : waitingForSelection ? "select to build" : sequenceLoadingTitle(artifactKey, artifact)
    : artifactKey === "sphere" ? "sphere map pending" : "mesh pending";
  const detail = cached?.status === "error"
    ? cached.error?.message
    : waitingForSelection
      ? "Select this frame to prepare its spherical display."
      : artifact.reason ?? "Artifact has not been generated.";
  if (loading) scheduleLoadingFrame();
  ctx.save();
  const boxWidth = Math.max(52, Math.min(viewport.width - 20, 286));
  const boxHeight = loading || waitingForSelection ? 58 : 68;
  const x = viewport.x + viewport.width / 2 - boxWidth / 2;
  const y = viewport.y + viewport.height / 2 - boxHeight / 2;
  ctx.fillStyle = loading || waitingForSelection ? "rgba(250, 252, 250, 0.84)" : "rgba(238, 240, 238, 0.62)";
  ctx.shadowColor = "rgba(20, 28, 24, 0.08)";
  ctx.shadowBlur = 14;
  ctx.shadowOffsetY = 8;
  roundRect(ctx, x, y, boxWidth, boxHeight, 10);
  ctx.fill();
  ctx.shadowColor = "transparent";
  const label = scanLabelParts(scan);
  ctx.textAlign = "left";
  ctx.font = "760 10px Inter, sans-serif";
  ctx.fillStyle = "rgba(98, 107, 100, 0.78)";
  ctx.fillText(label.main, x + 13, y + 18);
  ctx.textAlign = "right";
  ctx.fillStyle = loading ? "#087f7a" : waitingForSelection ? "#4f7f2e" : "#4e5851";
  ctx.font = "780 11px Inter, sans-serif";
  ctx.fillText(title, x + boxWidth - 13, y + 18);
  ctx.textAlign = "center";
  if (loading) {
    const phase = ((globalThis.performance?.now?.() ?? Date.now()) % 1400) / 1400;
    const trackX = x + 15;
    const trackY = y + 34;
    const trackWidth = boxWidth - 30;
    ctx.lineCap = "round";
    ctx.strokeStyle = "rgba(8, 127, 122, 0.13)";
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(trackX, trackY);
    ctx.lineTo(trackX + trackWidth, trackY);
    ctx.stroke();
    ctx.strokeStyle = "rgba(8, 127, 122, 0.78)";
    ctx.beginPath();
    ctx.moveTo(trackX, trackY);
    ctx.lineTo(trackX + trackWidth * phase, trackY);
    ctx.stroke();
  }
  ctx.font = "620 9.5px Inter, sans-serif";
  ctx.fillStyle = "rgba(98, 107, 100, 0.78)";
  const lines = wrapLine(ctx, loading ? scanKindPhrase(scan) : detail, Math.max(34, boxWidth - 22)).slice(0, loading || waitingForSelection ? 1 : 2);
  lines.forEach((line, index) => {
    ctx.fillText(line, x + boxWidth / 2, y + (loading ? 49 : 36) + index * 12);
  });
  ctx.restore();
}

function sequenceLoadingTitle(artifactKey, artifact) {
  if (artifactKey === "mesh") return "opening mesh";
  return artifact?.status === "lazy_conformal_sphere" ? "preparing spherical display" : "opening spherical display";
}

function sequenceCamera(artifactKey, active, count) {
  const camera = artifactKey === "sphere" ? state.sphere : state.mesh;
  const zoom = camera.zoom * (count > 4 ? (artifactKey === "sphere" ? 1.42 : 1.75) : 1.1);
  const activeOpacity = clamp(state.mesh.opacity, 0, 1);
  return { ...camera, zoom, opacity: active ? activeOpacity : clamp(activeOpacity * 0.66, 0, 0.72) };
}

function projectionOptions(artifactKey) {
  if (state.viewKey !== "single") return {};
  if (window.innerWidth < 901) {
    return artifactKey === "sphere"
      ? { centerXRatio: 0.5, centerYRatio: 0.52, scaleMultiplier: 0.82, bottomInsetPx: FIELD_LEGEND_RESERVED_HEIGHT_MOBILE }
      : {};
  }
  if (artifactKey === "mesh") return { centerXRatio: 0.5, centerYRatio: 0.56, scaleMultiplier: 0.96 };
  return { centerXRatio: 0.5, centerYRatio: 0.52, scaleMultiplier: 0.82, bottomInsetPx: FIELD_LEGEND_RESERVED_HEIGHT };
}

function sequenceArea(width, height, count, artifactKey = "mesh") {
  const footer = artifactKey === "sphere" ? SEQUENCE_FIELD_LEGEND_RESERVED_HEIGHT : 0;
  if (window.innerWidth < 901) return { x: 0, y: 0, width, height: Math.max(220, height - footer) };
  let left = Math.min(82, width * 0.08);
  let right = Math.min(82, width * 0.08);
  if ((width - left - right) / Math.max(count, 1) < 104) {
    left = Math.min(48, width * 0.04);
    right = Math.min(48, width * 0.04);
  }
  return { x: left, y: 26, width: width - left - right, height: Math.max(220, height - 52 - footer) };
}

function meshSetBounds(meshes) {
  if (!meshes.length) return null;
  const span = Math.max(...meshes.map((mesh) => boundsSpan(mesh.bounds ?? boundsFromVertices(mesh.vertices))), 1);
  return { min: [0, 0, 0], max: [span, span, span] };
}

function syncCameras() {
  // Linked probes are valid by shared vertex identity; camera phase is view-specific.
}

function wrapAngle(radians) {
  if (!Number.isFinite(radians)) return 0;
  return ((((radians + Math.PI) % FULL_TURN) + FULL_TURN) % FULL_TURN) - Math.PI;
}

function resetCameras() {
  // The example tubes run along z. Start from the side to show the bend.
  const angle = isDemo(selectedScan()) ? 1.25 : 0;
  state.mesh.angle = angle;
  state.mesh.pitch = DEFAULT_CAMERA_PITCH;
  state.mesh.zoom = 1;
  state.sphere.angle = angle;
  state.sphere.pitch = DEFAULT_CAMERA_PITCH;
  state.sphere.zoom = 1;
}

function mergeDatasetRows(scanRows, catalogRows) {
  const merged = new Map();
  for (const row of catalogRows) merged.set(row.scan_id, normalizeScan(row));
  for (const row of scanRows.filter((scan) => scan.source_dataset === SOURCE_DATASET_KEY)) {
    merged.set(row.scan_id, normalizeScan({ ...(merged.get(row.scan_id) ?? {}), ...row }));
  }
  return [...merged.values()].sort(compareScanRows);
}

function normalizeScan(scan) {
  const scanType = scan.scan_type ?? scan.data_role;
  const fields = scan.sphere_field_names ?? scan.field_names ?? scan.artifact_status?.sphere?.field_names ?? [];
  return {
    ...scan,
    source_dataset: SOURCE_DATASET_KEY,
    scan_type: scanType,
    data_role: scan.data_role ?? scanType,
    synthetic_context: scan.synthetic_context ?? scanType === "fea_synthetic",
    mesh_display_status: scan.mesh_display_status ?? scan.artifact_status?.display_mesh?.status ?? (scan.mesh_display_path ? "real_display_mesh" : "source_mesh_only"),
    sphere_display_status: scan.sphere_display_status ?? scan.artifact_status?.sphere?.status ?? (scan.sphere_display_path ? "real_sphere_display" : "not_generated"),
    display_derivative_status: scan.display_derivative_status ?? (scan.mesh_display_path ? "display_mesh_ready" : "source_mesh_only"),
    sphere_source_path: scan.sphere_source_path ?? scan.source_uri ?? scan.mesh_path ?? null,
    sphere_display_support: scan.sphere_display_support ?? scan.artifact_status?.sphere?.display_support ?? null,
    sphere_field_names: fields,
    comparability_universes: isDemo(scan) ? [] : scan.comparability_universes?.length ? scan.comparability_universes : comparabilityUniverses(scan),
    artifact_status: {
      source: {
        status: scan.source_uri || scan.mesh_path ? "source_mesh_ready" : "missing_source",
        path: scan.source_uri ?? scan.mesh_path ?? null,
        failure_reason: null,
        ...(scan.artifact_status?.source ?? {})
      },
      display_mesh: {
        status: scan.mesh_display_status ?? scan.artifact_status?.display_mesh?.status ?? (scan.mesh_display_path ? "real_display_mesh" : "source_mesh_only"),
        path: scan.mesh_display_path ?? null,
        source_sha256: scan.sha256 ?? scan.source_sha256 ?? null,
        failure_reason: scan.artifact_status?.display_mesh?.failure_reason ?? null
      },
      sphere: {
        status: scan.sphere_display_status ?? scan.artifact_status?.sphere?.status ?? (scan.sphere_display_path ? "real_sphere_display" : "not_generated"),
        path: scan.sphere_display_path ?? null,
        schema_version: scan.sphere_schema_version ?? scan.artifact_status?.sphere?.schema_version ?? null,
        quality_schema_version: scan.sphere_quality_schema_version ?? scan.artifact_status?.sphere?.quality_schema_version ?? null,
        pipeline_family: scan.sphere_pipeline_family ?? scan.artifact_status?.sphere?.pipeline_family ?? null,
        coordinate_frame: scan.sphere_coordinate_frame ?? scan.artifact_status?.sphere?.coordinate_frame ?? null,
        display_support: scan.sphere_display_support ?? scan.artifact_status?.sphere?.display_support ?? null,
        source_sha256: scan.source_sha256 ?? scan.sha256 ?? null,
        field_names: fields,
        failure_reason: scan.artifact_status?.sphere?.failure_reason ?? null
      }
    }
  };
}

function comparabilityUniverses(scan) {
  if ((scan.scan_type ?? scan.data_role) === "fea_synthetic") return ["fea_synthetic"];
  const universes = ["longitudinal_real_ct"];
  if (Number(scan.scan_number) === 1) {
    universes.push("all_ct1_context");
    if (scan.pathology_status === "pathological") universes.push("thoracic_ct1_severity");
  }
  return universes;
}

function applyExternalLabels(scans, labels) {
  const byKey = new Map((labels?.rows ?? []).map((row) => [row.scan_key, row]));
  return scans.map((scan) => {
    if (scan.scan_type !== "real_ct") return scan;
    const key = `${scan.patient_id}_${scan.scan_number}`.toUpperCase();
    const label = byKey.get(key);
    if (!label) return scan;
    return {
      ...scan,
      external_label: label.label,
      external_label_name: label.label_name ?? (label.label === null ? "label missing" : `grade ${label.label}`),
      label_source: "external label manifest",
      tortuosity_index: label.tortuosity_index,
      days_from_proc: label.days_from_proc,
      scan_date: label.scan_date,
      proc_date: label.proc_date,
      external_label_metadata: label
    };
  });
}

function annotatePatients(patients, scans) {
  return patients.map((patient) => {
    const all = scans.filter((scan) => scan.patient_id === patient.patient_id);
    const real = all.filter((scan) => scan.scan_type === "real_ct");
    const fea = all.filter((scan) => scan.scan_type === "fea_synthetic");
    const labels = uniqueNumbers(real.map((scan) => scan.external_label));
    const counts = {};
    for (const scan of real) {
      const key = Number.isFinite(scan.external_label) ? String(scan.external_label) : "missing";
      counts[key] = (counts[key] ?? 0) + 1;
    }
    return {
      ...patient,
      external_labels: labels,
      external_label_counts: counts,
      external_label_summary: labelSummary(labels, counts),
      fea_source_status: fea.length ? "fea_source_cataloged" : "no_source_fea",
      fea_display_count: fea.filter((scan) => artifactState(scan, "mesh").displayable).length,
      sphere_ready_count: all.filter((scan) => displayArtifactState(scan, "sphere").displayable).length
    };
  });
}

function attachPeerDistances(scans, peerDistances) {
  return scans.map((scan) => ({ ...scan, peer_distances: peerDistances?.distances?.[scan.scan_id] ?? {} }));
}

function compareScanRows(a, b) {
  return String(a.patient_id ?? "").localeCompare(String(b.patient_id ?? ""), undefined, { numeric: true })
    || scanSortOrder(a) - scanSortOrder(b)
    || String(a.source_filename ?? a.scan_id).localeCompare(String(b.source_filename ?? b.scan_id), undefined, { numeric: true });
}

function scanSortOrder(scan) {
  if (scan.scan_type === "real_ct" && Number(scan.scan_number) === 1) return 0;
  if (scan.scan_type === "fea_synthetic" && Number.isFinite(Number(scan.fea_frame))) return 1000 + Number(scan.fea_frame);
  if (scan.scan_type === "real_ct" && Number.isFinite(Number(scan.scan_number))) return 2000 + Math.max(0, Number(scan.scan_number) - 2) * 1000;
  return 900000;
}

function boundsFromVertices(vertices) {
  const bounds = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
  for (let i = 0; i < vertices.length; i += 3) {
    bounds.min[0] = Math.min(bounds.min[0], vertices[i]);
    bounds.min[1] = Math.min(bounds.min[1], vertices[i + 1]);
    bounds.min[2] = Math.min(bounds.min[2], vertices[i + 2]);
    bounds.max[0] = Math.max(bounds.max[0], vertices[i]);
    bounds.max[1] = Math.max(bounds.max[1], vertices[i + 1]);
    bounds.max[2] = Math.max(bounds.max[2], vertices[i + 2]);
  }
  return bounds;
}

function boundsSpan(bounds) {
  return Math.max(bounds.max[0] - bounds.min[0], bounds.max[1] - bounds.min[1], bounds.max[2] - bounds.min[2]);
}

function averageField(values, a, b, c) {
  const finite = [values[a], values[b], values[c]].filter((value) => Number.isFinite(value));
  return finite.length ? finite.reduce((sum, value) => sum + value, 0) / finite.length : null;
}

function colorFor(value, scale, key) {
  if (!Number.isFinite(value)) return "#d7dbd8";
  return sequentialFieldColor(fieldIntensityT(value, scale, key));
}

function fieldIntensityT(value, scale, key) {
  const meta = fieldChannelMeta(key);
  if (meta.signed || scale.visualMode === "magnitude" || scale.center === 0) {
    const magnitude = scale.transform === "log10"
      ? Math.abs(Math.log10(Math.max(Math.abs(value), scale.epsilon ?? 1e-9)))
      : Math.abs(value);
    const low = Number.isFinite(scale.magnitudeMin) ? scale.magnitudeMin : 0;
    const high = Number.isFinite(scale.magnitudeMax)
      ? scale.magnitudeMax
      : Math.max(Math.abs(scale.min), Math.abs(scale.max), low + 0.001);
    return distributionT(magnitude, { min: low, mid: scale.magnitudeMid, max: high });
  }
  return distributionT(scaledFieldValue(value, scale), scale);
}

function fieldDomainT(value, scale) {
  return distributionT(scaledFieldValue(value, scale), scale);
}

function scaledFieldValue(value, scale) {
  return scale.transform === "log10" ? Math.log10(Math.max(value, scale.epsilon ?? 1e-9)) : value;
}

function distributionT(value, scale) {
  if (!Number.isFinite(value)) return 0;
  const min = Number.isFinite(scale.min) ? scale.min : 0;
  const max = Number.isFinite(scale.max) ? scale.max : 1;
  const mid = Number.isFinite(scale.mid) ? scale.mid : null;
  if (mid !== null && mid > min && mid < max) {
    if (value <= mid) return clamp(0.5 * (value - min) / Math.max(mid - min, 0.001), 0, 0.5);
    return clamp(0.5 + 0.5 * (value - mid) / Math.max(max - mid, 0.001), 0.5, 1);
  }
  return clamp((value - min) / Math.max(max - min, 0.001), 0, 1);
}

function fieldDisplayCaption(field) {
  return `${field.label} [${field.unit}] - ${fieldLegendText(field.channelKey, field.scale)}`;
}

function renderFieldLegend(container, scan, field, mesh) {
  container.replaceChildren();
  if (!field) {
    container.textContent = `${scanHeading(scan)} - field unavailable`;
    return;
  }
  const meta = fieldChannelMeta(field.channelKey, scan);
  const card = document.createElement("div");
  card.className = "field-legend";

  const header = document.createElement("div");
  header.className = "field-legend-header";
  const title = document.createElement("strong");
  title.textContent = `${field.label}`;
  const formula = document.createElement("code");
  formula.textContent = meta.formula ?? field.unit;
  const quality = document.createElement("span");
  quality.textContent = sphereQualityCaption(scan, mesh);
  header.append(title, formula, quality);

  const svg = fieldLegendSvg(field, meta);
  const ticks = document.createElement("div");
  ticks.className = "field-legend-ticks";
  for (const value of legendTickValues(field.scale)) {
    const tick = document.createElement("span");
    tick.textContent = formatScaleNumber(value);
    ticks.append(tick);
  }

  const note = document.createElement("div");
  note.className = "field-legend-note";
  const boundaryNote = meta.boundarySensitive
    ? " Values near the open ends can be sensitive to the numerical closure used to build the map."
    : "";
  note.textContent = isDemo(scan) ? DEMO_DESCRIPTION
    : `${fieldExplanation(meta, field)} Histogram bars show vertices from this original aorta surface, not a population histogram and not the virtual closure.${boundaryNote} The color scale is ${scaleScopeText(field.scale)}.`;

  card.append(header, svg, ticks, note);
  container.append(card);
}

function renderSequenceFieldLegend(container, scan, field, mesh, statusText) {
  container.replaceChildren();
  const card = document.createElement("div");
  card.className = "field-legend sequence-field-legend";
  if (!field) {
    const fallback = document.createElement("strong");
    fallback.textContent = statusText || `${scanHeading(scan)} - field pending`;
    card.append(fallback);
    container.append(card);
    return;
  }
  const meta = fieldChannelMeta(field.channelKey, scan);
  const header = document.createElement("div");
  header.className = "field-legend-header";
  const title = document.createElement("strong");
  title.textContent = field.label;
  const formula = document.createElement("code");
  formula.textContent = meta.formula ?? field.unit;
  const scope = document.createElement("span");
  scope.textContent = `${formatScaleRange(field.scale, meta)} - ${scaleScopeText(field.scale)}`;
  header.append(title, formula, scope);
  const strip = fieldLegendStripSvg(field, meta);
  card.append(header, strip);
  container.append(card);
}

function fieldExplanation(meta, field) {
  return meta.explanation ?? `Color encodes ${field.label.toLowerCase()} at each displayed sphere vertex.`;
}

function fieldLegendSvg(field, meta) {
  const width = 380;
  const height = 62;
  const gradientId = `fieldLegendGradient-${field.channelKey}-${Math.round(performance.now() * 1000)}`;
  const svg = createSvg("svg", {
    class: "field-legend-svg",
    viewBox: `0 0 ${width} ${height}`,
    role: "img",
    "aria-label": `${field.label} color scale with current-sphere vertex histogram`
  });
  const defs = createSvg("defs");
  const gradient = createSvg("linearGradient", { id: gradientId, x1: "0%", x2: "100%", y1: "0%", y2: "0%" });
  for (let index = 0; index <= 32; index += 1) {
    const t = index / 32;
    gradient.append(createSvg("stop", {
      offset: `${Math.round(t * 100)}%`,
      "stop-color": colorFor(legendValueAt(field.scale, t), field.scale, field.channelKey)
    }));
  }
  defs.append(gradient);
  svg.append(defs);

  const x = 12;
  const y = 21;
  const barWidth = width - 24;
  const barHeight = 12;
  svg.append(createSvg("rect", {
    class: "field-legend-gradient",
    x,
    y,
    width: barWidth,
    height: barHeight,
    rx: 6,
    fill: `url(#${gradientId})`
  }));

  const histogram = fieldHistogram(field.values, field.scale, field.channelKey, 56);
  const binWidth = barWidth / histogram.bins.length;
  histogram.bins.forEach((count, index) => {
    const bar = histogram.max > 0 ? count / histogram.max : 0;
    svg.append(createSvg("rect", {
      class: "field-legend-histogram",
      x: x + index * binWidth,
      y: y - 3 - bar * 17,
      width: Math.max(1, binWidth - 0.6),
      height: Math.max(0.8, bar * 17)
    }));
  });

  for (const position of [0, 0.5, 1]) {
    const tx = x + barWidth * position;
    svg.append(createSvg("line", {
      class: "field-legend-tick",
      x1: tx,
      x2: tx,
      y1: y + barHeight + 3,
      y2: y + barHeight + 10
    }));
  }

  const unit = createSvg("text", {
    class: "field-legend-unit",
    x: width - 12,
    y: 56,
    "text-anchor": "end"
  });
  unit.textContent = meta.unit;
  svg.append(unit);
  return svg;
}

function fieldLegendStripSvg(field, meta) {
  const width = 420;
  const height = 30;
  const gradientId = `fieldLegendStrip-${field.channelKey}-${Math.round(performance.now() * 1000)}`;
  const svg = createSvg("svg", {
    class: "field-legend-svg field-legend-strip-svg",
    viewBox: `0 0 ${width} ${height}`,
    role: "img",
    "aria-label": `${field.label} compact color scale`
  });
  const defs = createSvg("defs");
  const gradient = createSvg("linearGradient", { id: gradientId, x1: "0%", x2: "100%", y1: "0%", y2: "0%" });
  for (let index = 0; index <= 32; index += 1) {
    const t = index / 32;
    gradient.append(createSvg("stop", {
      offset: `${Math.round(t * 100)}%`,
      "stop-color": colorFor(legendValueAt(field.scale, t), field.scale, field.channelKey)
    }));
  }
  defs.append(gradient);
  svg.append(defs);
  const x = 10;
  const y = 8;
  const barWidth = width - 20;
  svg.append(createSvg("rect", {
    class: "field-legend-gradient",
    x,
    y,
    width: barWidth,
    height: 9,
    rx: 5,
    fill: `url(#${gradientId})`
  }));
  const ticks = legendTickValues(field.scale);
  [0, 0.5, 1].forEach((position, index) => {
    const tx = x + barWidth * position;
    svg.append(createSvg("line", {
      class: "field-legend-tick",
      x1: tx,
      x2: tx,
      y1: y + 11,
      y2: y + 16
    }));
    const label = createSvg("text", {
      class: "field-legend-unit",
      x: tx,
      y: 28,
      "text-anchor": index === 0 ? "start" : index === 2 ? "end" : "middle"
    });
    label.textContent = formatScaleNumber(ticks[index]);
    svg.append(label);
  });
  return svg;
}

function fieldHistogram(values, scale, key, binCount) {
  const bins = Array.from({ length: binCount }, () => 0);
  for (const value of values) {
    if (!Number.isFinite(value)) continue;
    const index = Math.min(binCount - 1, Math.max(0, Math.floor(fieldIntensityT(value, scale, key) * binCount)));
    bins[index] += 1;
  }
  return { bins, max: Math.max(...bins, 0) };
}

function legendTickValues(scale) {
  const low = Number.isFinite(scale?.displayLow) ? scale.displayLow : legendValueAt(scale, 0);
  const mid = Number.isFinite(scale?.displayMid) ? scale.displayMid : legendValueAt(scale, 0.5);
  const high = Number.isFinite(scale?.displayHigh) ? scale.displayHigh : legendValueAt(scale, 1);
  return [low, mid, high];
}

function legendValueAt(scale, t) {
  const value = scale.min + clamp(t, 0, 1) * (scale.max - scale.min);
  return scale.transform === "log10" ? 10 ** value : value;
}

function fieldLegendText(key, scale = null) {
  if (!key) return "field unavailable";
  const meta = fieldChannelMeta(key, selectedScan());
  const range = scale ? ` ${formatScaleRange(scale, meta)}` : "";
  const scope = scale ? scaleScopeText(scale) : meta.scaleLabel;
  const direction = meta.signed || scale?.visualMode === "magnitude"
    ? "single-hue intensity: pale weak distortion, deep teal larger magnitude"
    : "single-hue intensity: pale low, deep teal high";
  return `${scope}${range}; ${direction}`;
}

function scaleScopeText(scale) {
  const lowPct = Number.isFinite(scale?.displayLowQuantile) ? Math.round(scale.displayLowQuantile * 100) : 2;
  const highPct = Number.isFinite(scale?.displayHighQuantile) ? Math.round(scale.displayHighQuantile * 100) : 98;
  if (scale?.scope === "global") {
    const count = Number.isFinite(scale.denominator) ? ` across ${scale.denominator} original-surface artifacts` : "";
    const positive = scale.positiveDomain ? " positive" : "";
    const signed = scale.signedRange ? ` ${scale.signedRange}` : "";
    const transform = scale.transform === "log10" ? ", log10" : "";
    return `global${positive}${signed} ${lowPct}-${highPct}% cohort scale${count}${transform}, median-balanced`;
  }
  const positive = scale?.positiveDomain ? " positive" : "";
  const signed = scale?.signedRange ? ` ${scale.signedRange}` : "";
  const transform = scale?.transform === "log10" ? ", log10" : "";
  if (scale?.scope === "sequence") return `current sequence${positive}${signed} ${lowPct}-${highPct}% scale${transform}, median-balanced`;
  if (scale?.scope === "local_upload") return `local upload${positive}${signed} ${lowPct}-${highPct}% scale${transform}; source units may differ`;
  if (scale?.scope === "loaded_artifact") return `this artifact${positive}${signed} ${lowPct}-${highPct}% scale${transform}, median-balanced; cohort scale pending`;
  return `local${positive}${signed} ${lowPct}-${highPct}% scale${transform}, median-balanced; cohort scale pending`;
}

function formatScaleRange(scale, meta) {
  if (!Number.isFinite(scale.displayLow) || !Number.isFinite(scale.displayHigh)) return "";
  const low = formatScaleNumber(scale.displayLow);
  const high = formatScaleNumber(scale.displayHigh);
  const unit = meta?.unit ? ` ${meta.unit}` : "";
  return `(${low} to ${high}${unit})`;
}

function formatScaleNumber(value) {
  if (!Number.isFinite(value)) return "missing";
  const magnitude = Math.abs(value);
  if (magnitude > 0 && (magnitude < 0.01 || magnitude >= 1000)) return Number(value).toExponential(1);
  return Number(value).toFixed(magnitude < 1 ? 3 : 2).replace(/\.?0+$/, "");
}

function sphereQualityCaption(scan, mesh) {
  if (isDemo(scan)) return "Illustrative fields · synthetic geometry";
  const quality = mesh?.quality ?? {};
  const mobiusResidual = qualityMetric(quality, "mobius_center_of_mass_norm");
  const orientationC21 = qualityMetric(quality, "orientation_c21_rel");
  const canonical = mesh?.pipeline_family === CURRENT_SPHERE_PIPELINE_FAMILY
    || mesh?.coordinate_frame === "mobius_centered_sh_canonical"
    || Number.isFinite(mobiusResidual)
    || Number.isFinite(orientationC21);
  if (canonical) {
    return `Frame diagnostics · Mobius residual ${formatQualityMetric(mobiusResidual)} · SH C21 ${formatQualityMetric(orientationC21)}`;
  }
  const beltrami = quality.beltrami_mean ?? scan?.beltrami_mean ?? null;
  return `Beltrami ${formatMaybe(beltrami)}`;
}

function qualityMetric(quality, key) {
  if (!quality || typeof quality !== "object") return null;
  if (Number.isFinite(quality[key])) return quality[key];
  if (key === "mobius_center_of_mass_norm") {
    return quality.mobius?.final_centroid_norm ?? quality.sphere_mobius?.centroid_norm ?? null;
  }
  if (key === "orientation_c21_rel") {
    return quality.orientation?.orientation_c21_rel ?? null;
  }
  if (key === "orientation_c22_imag_rel") {
    return quality.orientation?.orientation_c22_imag_rel ?? null;
  }
  return null;
}

function artifactFieldNames(artifact) {
  if (Array.isArray(artifact?.field_names)) return artifact.field_names;
  return Object.keys(artifact?.fields ?? {});
}

function compactCounts(scan, mesh = null) {
  const faces = scan?.n_faces_display ?? scan?.display_face_count ?? mesh?.n_faces_display ?? null;
  const vertices = scan?.n_vertices_display ?? scan?.display_vertex_count ?? mesh?.n_vertices_display ?? null;
  if (Number.isFinite(faces) && Number.isFinite(vertices)) {
    return `${faces.toLocaleString()} faces / ${vertices.toLocaleString()} vertices`;
  }
  const sourceFaces = scan?.n_faces_original ?? scan?.original_face_count ?? null;
  return Number.isFinite(sourceFaces) ? `${sourceFaces.toLocaleString()} source faces` : "counts pending";
}

function scanHeading(scan) {
  if (!scan) return "No scan";
  if (scan.scan_type === "local_upload") return `Upload ${scan.source_filename ?? ""}`.trim();
  if (scan.scan_type === "fea_synthetic") return `${scan.patient_id} ${frameButtonLabel(scan)}`;
  return `${scan.patient_id} ${frameButtonLabel(scan)}`;
}

function historyStopLabel(scan) {
  if (!scan) return "missing";
  if (scan.scan_type === "local_upload") return "Upload";
  return frameButtonLabel(scan);
}

function frameButtonLabel(scan) {
  if (!scan) return "Missing";
  if (isDemo(scan)) return "Demo";
  if (scan.scan_type === "local_upload") return "Upload";
  if (scan.scan_type === "fea_synthetic") return `FEA ${scan.fea_frame ?? ""}`.trim();
  if (Number.isFinite(Number(scan.scan_number))) return `CT ${Number(scan.scan_number)}`;
  const timepoint = String(scan.scan_timepoint ?? "").trim();
  return timepoint.replace(/^CT\s*(\d+)$/i, "CT $1") || "CT";
}

function compactFrameLabel(scan) {
  return scanLabelParts(scan).main;
}

function scanKindPhrase(scan) {
  if (isDemo(scan)) return "synthetic example";
  const parts = scanLabelParts(scan);
  return parts.kind === "synthetic" ? "synthetic FEA state" : parts.kind === "local" ? "local mesh upload" : "real CT scan";
}

function scanLabelParts(scan) {
  if (!scan) return { main: "Missing", detail: "none", kind: "missing" };
  if (isDemo(scan)) return { main: "Demo", detail: "synthetic", kind: "synthetic" };
  if (scan.scan_type === "local_upload") return { main: "Upload", detail: "local", kind: "local" };
  if (scan.scan_type === "fea_synthetic") {
    const frame = scan.fea_frame ?? "";
    return { main: `FEA${frame}`.trim(), detail: "synthetic", kind: "synthetic" };
  }
  const number = Number.isFinite(Number(scan.scan_number))
    ? Number(scan.scan_number)
    : String(scan.scan_timepoint ?? "").match(/CT\s*(\d+)/i)?.[1] ?? "";
  return { main: `CT${number}`.trim(), detail: "real scan", kind: "real" };
}

function frameAria(scan) {
  return scan?.scan_type === "fea_synthetic" ? `FEA frame ${scan.fea_frame}` : historyStopLabel(scan);
}

function temporalRatio(scan, index, stops) {
  if (scan.scan_type === "fea_synthetic" && Number.isFinite(Number(scan.fea_frame))) {
    return 0.08 + clamp(Number(scan.fea_frame) / 100, 0, 1) * 0.84;
  }
  if (index === 0) return 0;
  if (index === stops.length - 1) return 1;
  return index / Math.max(1, stops.length - 1);
}

function similarityBasis(scan) {
  if (scan?.scan_type === "local_upload") return "local upload; no peer index";
  return data.similarityIndex?.neighbors?.[scan?.scan_id]?.length ? "label - tortuosity - timing" : "legacy spectral distance";
}

function labelShort(scan) {
  if (Number.isFinite(scan?.external_label)) return scan.external_label === 0 ? "healthy" : `G${scan.external_label}`;
  return scan?.pathology_status ?? "label missing";
}

function labelClass(scan) {
  if (scan?.external_label === 0 || scan?.pathology_status === "healthy") return "healthy";
  if (scan?.external_label === 1) return "grade1";
  if (scan?.external_label === 2) return "grade2";
  if (scan?.external_label === 3) return "grade3";
  return "missing";
}

function labelSummary(labels, counts) {
  if (!labels.length) return "label pending";
  return labels.map((label) => `${label === 0 ? "healthy" : `G${label}`}:${counts[String(label)] ?? 0}`).join(" ");
}

function emptyState(message) {
  const div = document.createElement("div");
  div.className = "empty-state";
  div.textContent = message;
  return div;
}

function wrapLine(ctx, line, maxWidth) {
  const words = String(line).split(/\s+/);
  const lines = [];
  let current = "";
  for (const word of words) {
    const next = current ? `${current} ${word}` : word;
    if (ctx.measureText(next).width <= maxWidth || !current) current = next;
    else {
      lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);
  return lines;
}

function roundRect(ctx, x, y, width, height, radius) {
  const r = Math.min(radius, width / 2, height / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + width, y, x + width, y + height, r);
  ctx.arcTo(x + width, y + height, x, y + height, r);
  ctx.arcTo(x, y + height, x, y, r);
  ctx.arcTo(x, y, x + width, y, r);
  ctx.closePath();
}

function sequentialFieldColor(t) {
  const value = Math.pow(clamp(t, 0, 1), 0.72);
  return rampColor([
    [0, "#f4faf6"],
    [0.18, "#d8eee7"],
    [0.42, "#9fd3c8"],
    [0.68, "#48a89d"],
    [0.86, "#087f7a"],
    [1, "#003f3d"]
  ], value);
}

function signedFieldColor(t) {
  return rampColor([
    [0, "#013f3c"],
    [0.12, "#08736d"],
    [0.28, "#24aaa2"],
    [0.42, "#b8e1d8"],
    [0.5, "#f6f2e8"],
    [0.58, "#f0b1a5"],
    [0.74, "#cf5f50"],
    [1, "#94231e"]
  ], t);
}

function rampColor(stops, t) {
  const value = clamp(t, 0, 1);
  for (let index = 1; index < stops.length; index += 1) {
    const [stop, color] = stops[index];
    const [previousStop, previousColor] = stops[index - 1];
    if (value <= stop) {
      const localT = (value - previousStop) / Math.max(stop - previousStop, 1e-6);
      return mix(previousColor, color, localT);
    }
  }
  return stops[stops.length - 1][1];
}

function mix(a, b, t) {
  const ca = hexToRgb(a);
  const cb = hexToRgb(b);
  const rgb = ca.map((value, index) => Math.round(value + (cb[index] - value) * t));
  return `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`;
}

function hexToRgb(hex) {
  const clean = hex.replace("#", "");
  return [0, 2, 4].map((offset) => parseInt(clean.slice(offset, offset + 2), 16));
}

function labelFor(options, key) {
  return options.find(([value]) => value === key)?.[1] ?? key;
}

function formatMaybe(value) {
  return Number.isFinite(value) ? Number(value).toFixed(3).replace(/\.?0+$/, "") : "missing";
}

function formatQualityMetric(value) {
  if (!Number.isFinite(value)) return "missing";
  const magnitude = Math.abs(value);
  if (magnitude > 0 && magnitude < 0.001) return Number(value).toExponential(1);
  return formatMaybe(value);
}

function formatUnitInterval(value) {
  return Number.isFinite(value) ? clamp(value, 0, 1).toFixed(2) : "missing";
}

function unique(values) {
  return [...new Set(values.filter(Boolean))];
}

function uniqueNumbers(values) {
  return [...new Set(values.filter((value) => Number.isFinite(value)))].sort((a, b) => a - b);
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function smoothstep(edge0, edge1, value) {
  const t = clamp((value - edge0) / Math.max(edge1 - edge0, 1e-6), 0, 1);
  return t * t * (3 - 2 * t);
}
