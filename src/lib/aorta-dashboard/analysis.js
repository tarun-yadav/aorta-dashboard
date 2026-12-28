const FIELD_CHANNEL_ORDER = [
  "radius",
  "inverse_density",
  "log_jacobian",
  "mean_curvature",
  "beltrami_magnitude",
  "area_variance_proxy",
  "delta_radius",
  "delta_inverse_density",
  "delta_curvature",
  "residual_radius",
  "residual_inverse_density",
  "residual_curvature",
  "label",
  "pipeline_status"
];

const DISTANCE_CHANNELS = {
  spectrum_distance: ["radius", "inverse_density", "mean_curvature"],
  aligned_radius_distance: ["radius"],
  aligned_inverse_density_distance: ["inverse_density"],
  aligned_curvature_distance: ["mean_curvature"],
  residual_distance: ["residual_radius", "residual_inverse_density", "residual_curvature"],
  combined_transparent_distance: ["radius", "inverse_density", "mean_curvature"]
};

const PROCEDURAL_DEMO_PREFIX = "procedural_demo://";
const COMPARISON_UNIVERSES = new Set([
  "thoracic_ct1_severity",
  "thoracic_ct1_grade13",
  "all_ct1_context",
  "longitudinal_real_ct",
  "fea_synthetic",
  "seven_aorta_anchor",
  "failed_or_low_quality"
]);
const RANK_BLOCKED_VALUE_TYPES = new Set([
  "aggregate_context",
  "report_context",
  "summary_only",
  "synthetic_placeholder"
]);
const PIPELINE_NON_FAILURE_STATUSES = new Set([
  "success",
  "display_mesh_ready",
  "source_mesh_cataloged"
]);

const METHOD_CARDS = {
  beltrami_mean: {
    key: "beltrami_mean",
    label: "Mean conformal distortion",
    definition: "Mean absolute Beltrami coefficient over mesh faces.",
    formula: "mean(abs(mu_f)) across finite faces",
    source: "canonical sphere package quality output",
    universe: "all successfully mapped scans",
    denominator: "finite mapped mesh faces for each scan",
    missingness_rule: "Unavailable when conformal mapping or field cache output is absent.",
    caution: "A low value supports map quality; it is not an outcome label.",
    claim_type: "derived_descriptive_measure",
    rank_direction: "ascending"
  },
  beltrami_p95: {
    key: "beltrami_p95",
    label: "95th percentile conformal distortion",
    definition: "Upper-tail absolute Beltrami coefficient over mesh faces.",
    formula: "quantile(abs(mu_f), 0.95)",
    source: "canonical sphere package quality output",
    universe: "all successfully mapped scans",
    denominator: "finite mapped mesh faces for each scan",
    missingness_rule: "Unavailable when conformal mapping or field cache output is absent.",
    caution: "High values are map-quality warnings, not external labels.",
    claim_type: "derived_descriptive_measure",
    rank_direction: "ascending"
  },
  mobius_center_of_mass_norm: {
    key: "mobius_center_of_mass_norm",
    label: "Mobius centroid residual",
    definition: "Norm of the physical-face-area-weighted spherical centroid after Mobius centering.",
    formula: "norm(sum(A_f^physical * c_f^sphere) / sum(A_f^physical))",
    source: "aorta_atlas.spherical.mobius",
    universe: "all successfully mapped scans",
    denominator: "finite mapped faces with area weights",
    missingness_rule: "Unavailable when conformal mapping fails.",
    caution: "This checks the Mobius gauge residual; it does not quantify external severity.",
    claim_type: "derived_descriptive_measure",
    rank_direction: "ascending"
  },
  area_variance_proxy: {
    key: "area_variance_proxy",
    label: "Area variance proxy",
    definition: "Coarse HEALPix area-variance summary used in the cohort annotation check.",
    formula: "Var(A_j^S) over populated equal-area bins",
    source: "external area-variance summary table",
    universe: "thoracic-only for primary checks; all CT1 only as confounded context",
    denominator: "scans with finite area-bin summaries at the active nside",
    missingness_rule: "Excluded from rank denominators when the metric is null or non-finite.",
    caution: "All-cohort separation is confounded by anatomy/protocol and must not be presented as an outcome result.",
    claim_type: "proxy_interpretation",
    rank_direction: "descending"
  },
  spectrum_distance_reference: {
    key: "spectrum_distance_reference",
    label: "Phase-free spectral distance",
    definition: "Reference distance from spherical-harmonic power spectra.",
    formula: "Euclidean distance between channel power-spectrum feature vectors",
    source: "external longitudinal-distance summary table",
    universe: "real CT scans with cached spectra",
    denominator: "scan pairs with finite lmax-matched spectra",
    missingness_rule: "Unavailable when spectra are absent or lmax differs.",
    caution: "Phase-free spectra support patient-fingerprint baselines but can erase localized signal.",
    claim_type: "derived_descriptive_measure",
    rank_direction: "ascending"
  },
  combined_transparent_distance: {
    key: "combined_transparent_distance",
    label: "Combined transparent peer distance",
    definition: "Named peer-search distance using explicitly listed available channels.",
    formula: "mean z-scored distance across included finite channels",
    source: "dashboard static peer-distance catalog",
    universe: "active comparability universe only",
    denominator: "finite peer distances among scans inside the active universe",
    missingness_rule: "A peer is excluded when its distance is null or non-finite.",
    caution: "Peers are a search aid, not validated clusters or typologies.",
    claim_type: "derived_descriptive_measure",
    included_channels: ["radius", "inverse_density", "mean_curvature"],
    rank_direction: "ascending"
  },
  aligned_curvature_distance: {
    key: "aligned_curvature_distance",
    label: "Aligned curvature-magnitude peer distance",
    definition: "Peer-search distance using the atlas-aligned unsigned mean-curvature magnitude field when available.",
    formula: "L2 distance between aligned mean-curvature-magnitude tiles",
    source: "sphere-mapping-pipeline canonical sphere artifacts",
    universe: "active comparability universe only",
    denominator: "finite curvature-magnitude distances among scans inside the active universe",
    missingness_rule: "Unavailable until mean-curvature field tiles exist for both scans.",
    caution: "Atlas alignment has not passed acceptance gates in the static demo data.",
    claim_type: "derived_descriptive_measure",
    included_channels: ["mean_curvature"],
    rank_direction: "ascending"
  }
};

function finiteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function nonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function nonProceduralPath(value) {
  return nonEmptyString(value) && !isProceduralDemoPath(value);
}

function fieldStatusValue(scan, channelKey) {
  const status = scan?.field_tile_status;
  if (!status) {
    return null;
  }
  return typeof status === "string" ? status : status[channelKey] ?? null;
}

function fieldPath(scan, channelKey) {
  return scan?.field_tile_paths?.[channelKey] ?? null;
}

function hasComparisonUniverse(scan) {
  const universes = scan?.comparability_universes ?? [];
  return universes.some((universeKey) => COMPARISON_UNIVERSES.has(universeKey));
}

function isDemoNoPatientData(scan) {
  if (!scan) {
    return false;
  }
  return scan.data_role === "demo_no_patient_data"
    || scan.scan_type === "demo_no_patient_data"
    || scan.demo_no_patient_data === true;
}

function isAnalysisOrSourceRow(scan) {
  if (!scan) {
    return false;
  }
  if (isDemoNoPatientData(scan)) {
    return false;
  }
  return Boolean(
    scan.report_backed
      || scan.data_role === "aggregate_report_context"
      || scan.data_role === "real_ct"
      || scan.data_role === "fea_synthetic"
      || scan.scan_type === "real_ct"
      || scan.scan_type === "healthy_control"
      || scan.scan_type === "fea_synthetic"
      || scan.synthetic_context
      || scan.source_uri
      || scan.mesh_path
      || hasComparisonUniverse(scan)
  );
}

function isSyntheticScan(scan) {
  return Boolean(
    scan?.synthetic_context
      || scan?.scan_type === "fea_synthetic"
      || scan?.data_role === "fea_synthetic"
      || scan?.comparability_universes?.includes("fea_synthetic")
  );
}

function pipelineFailed(scan) {
  return Boolean(scan?.pipeline_status && !PIPELINE_NON_FAILURE_STATUSES.has(scan.pipeline_status));
}

function demoIsExcludedFromComparisonUniverses(scan) {
  const universes = scan?.comparability_universes ?? [];
  return universes.length === 0 || universes.every((universeKey) => !COMPARISON_UNIVERSES.has(universeKey));
}

function metricValue(scan, metricKey) {
  if (!scan || !metricKey) {
    return null;
  }
  if (finiteNumber(scan[metricKey])) {
    return scan[metricKey];
  }
  if (scan.metrics && finiteNumber(scan.metrics[metricKey])) {
    return scan.metrics[metricKey];
  }
  return null;
}

function metricValueType(scan, metricKey) {
  return scan?.metric_value_types?.[metricKey]
    ?? scan?.metrics_value_type?.[metricKey]
    ?? scan?.metric_status?.[metricKey]
    ?? null;
}

function metricIsRankable(scan, metricKey) {
  const valueType = metricValueType(scan, metricKey);
  return !RANK_BLOCKED_VALUE_TYPES.has(valueType);
}

function sortedByScanOrder(scans) {
  return [...scans].sort((a, b) => {
    const patientCompare = String(a.patient_id ?? "").localeCompare(String(b.patient_id ?? ""));
    if (patientCompare !== 0) {
      return patientCompare;
    }
    return scanOrderValue(a) - scanOrderValue(b);
  });
}

function scanOrderValue(scan) {
  if (Number.isFinite(Number(scan?.history_order))) {
    return Number(scan.history_order);
  }
  if (scan?.scan_type === "fea_synthetic" && Number.isFinite(Number(scan.fea_frame))) {
    return 1000 + Number(scan.fea_frame);
  }
  if (Number.isFinite(Number(scan?.scan_number))) {
    return Number(scan.scan_number) === 1
      ? 0
      : 2000 + (Number(scan.scan_number) - 2) * 1000;
  }
  return 900000;
}

function uniqueByScanId(scans) {
  const seen = new Set();
  return scans.filter((scan) => {
    const key = scan?.scan_id;
    if (!key || seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

function distanceMapFor(scan, distanceKey) {
  return scan?.peer_distances?.[distanceKey] ?? {};
}

/**
 * Select rows explicitly assigned to the requested comparison universe.
 * @param {Object[]|null} scans Scan rows; missing input is treated as empty.
 * @param {string} universeKey Exact membership label.
 * @returns {Object[]} New array retaining the original row objects and order.
 */
export function activeUniverse(scans, universeKey) {
  return (scans ?? []).filter((scan) => scanBelongsToUniverse(scan, universeKey));
}

/**
 * Test declared universe membership without inferring eligibility from metrics.
 * @param {Object|null} scan A scan row with comparability_universes.
 * @param {string} universeKey Exact universe label.
 * @returns {boolean} False for missing rows, labels or membership arrays.
 */
export function scanBelongsToUniverse(scan, universeKey) {
  if (!scan || !universeKey) {
    return false;
  }
  return Array.isArray(scan.comparability_universes)
    ? scan.comparability_universes.includes(universeKey)
    : false;
}

/**
 * Recognize the procedural-demo URI prefix; perform no filesystem access.
 * @param {*} path Candidate display path.
 * @returns {boolean} Whether a string uses the declared demo prefix.
 */
export function isProceduralDemoPath(path) {
  return typeof path === "string" && path.startsWith(PROCEDURAL_DEMO_PREFIX);
}

/**
 * Check the indexed display format before browser geometry construction.
 * Require finite flat XYZ coordinates, flat zero-based triangle indices and
 * finite three-component bounds. This is a format check; it establishes neither
 * manifold topology nor agreement between bounds and vertices. Input is unchanged.
 * @param {Object} mesh Display mesh payload.
 * @param {string} [path] Context label for diagnostics, never read from disk.
 * @returns {true} The required representation checks passed.
 * @throws {Error} Arrays, indices or bounds are missing or malformed.
 */
export function validateDisplayMesh(mesh, path = "display mesh") {
  if (!Array.isArray(mesh?.vertices) || !Array.isArray(mesh?.faces)) {
    throw new Error(`Display mesh ${path} is missing vertices or faces arrays.`);
  }
  if (mesh.vertices.length === 0 || mesh.faces.length === 0) {
    throw new Error(`Display mesh ${path} is empty.`);
  }
  if (mesh.vertices.length % 3 !== 0 || mesh.faces.length % 3 !== 0) {
    throw new Error(`Display mesh ${path} has malformed flat vertex or face arrays.`);
  }
  if (!mesh.vertices.every((value) => typeof value === "number" && Number.isFinite(value))) {
    throw new Error(`Display mesh ${path} contains non-finite vertex coordinates.`);
  }
  const vertexCount = mesh.vertices.length / 3;
  if (!mesh.faces.every((value) => Number.isInteger(value) && value >= 0 && value < vertexCount)) {
    throw new Error(`Display mesh ${path} contains out-of-range face indices.`);
  }
  const min = mesh.bounds?.min;
  const max = mesh.bounds?.max;
  if (!Array.isArray(min) || !Array.isArray(max) || min.length !== 3 || max.length !== 3) {
    throw new Error(`Display mesh ${path} has invalid bounds.`);
  }
  if (![...min, ...max].every((value) => typeof value === "number" && Number.isFinite(value))) {
    throw new Error(`Display mesh ${path} has non-finite bounds.`);
  }
  return true;
}

/**
 * Describe whether the declared mesh or sphere artifact may be displayed.
 * Procedural content requires explicit non-patient demo status outside comparison
 * universes. A declared ordinary path is not fetched or independently verified.
 * @param {Object|null} scan Catalog row.
 * @param {string} [artifactKey="mesh"] Use "sphere" for sphere-display fields.
 * @returns {Object} Paths, status, displayable/blocked flags and a reason.
 */
export function displayArtifactState(scan, artifactKey = "mesh") {
  const displayPathKey = artifactKey === "sphere" ? "sphere_display_path" : "mesh_display_path";
  const sourcePath = artifactKey === "sphere"
    ? scan?.sphere_source_path ?? scan?.source_uri ?? scan?.mesh_path ?? scan?.field_cache_path ?? null
    : scan?.source_uri ?? scan?.mesh_path ?? null;
  const path = scan?.[displayPathKey] ?? null;
  const artifactStatus = artifactKey === "sphere"
    ? scan?.sphere_display_status ?? scan?.artifact_status?.sphere?.status ?? null
    : scan?.mesh_display_status ?? scan?.artifact_status?.display_mesh?.status ?? null;

  if (!scan) {
    return {
      artifactKey,
      path: null,
      sourcePath: null,
      status: "missing_scan",
      displayable: false,
      blocked: true,
      reason: "No scan row is selected."
    };
  }

  if (isProceduralDemoPath(path)) {
    if (isDemoNoPatientData(scan) && scan.demo_display === true && demoIsExcludedFromComparisonUniverses(scan)) {
      return {
        artifactKey,
        path,
        sourcePath,
        status: "procedural_demo",
        displayable: true,
        blocked: false,
        reason: null
      };
    }

    return {
      artifactKey,
      path,
      sourcePath,
      status: "blocked_procedural_for_source_row",
      displayable: false,
      blocked: true,
      reason: "Procedural demo artifacts are allowed only for explicit non-patient demo rows."
    };
  }

  if (nonEmptyString(path)) {
    return {
      artifactKey,
      path,
      sourcePath,
      status: artifactStatus ?? (artifactKey === "sphere" ? "real_sphere_display" : "real_display_mesh"),
      displayable: true,
      blocked: false,
      reason: null
    };
  }

  if (artifactStatus && String(artifactStatus).startsWith("failed")) {
    return {
      artifactKey,
      path: null,
      sourcePath,
      status: artifactStatus,
      displayable: false,
      blocked: true,
      reason: scan?.artifact_status?.[artifactKey === "sphere" ? "sphere" : "display_mesh"]?.failure_reason
        ?? scan?.failure_reason
        ?? "Artifact generation failed for this scan."
    };
  }

  if (pipelineFailed(scan)) {
    return {
      artifactKey,
      path: null,
      sourcePath,
      status: "blocked_pipeline_not_success",
      displayable: false,
      blocked: true,
      reason: scan.failure_reason || "Pipeline output is unavailable for this scan."
    };
  }

  if (nonProceduralPath(sourcePath)) {
    return {
      artifactKey,
      path: null,
      sourcePath,
      status: artifactStatus ?? (artifactKey === "sphere" ? "blocked_sphere_derivative_missing" : "blocked_display_derivative_missing"),
      displayable: false,
      blocked: true,
      reason: artifactKey === "sphere"
        ? "A source mesh exists, but no canonical sphere artifact has been generated."
        : "A source mesh exists, but no real display derivative has been generated."
    };
  }

  return {
    artifactKey,
    path: null,
    sourcePath,
    status: isAnalysisOrSourceRow(scan) ? "blocked_source_artifact_missing" : "missing",
    displayable: false,
    blocked: true,
    reason: isAnalysisOrSourceRow(scan)
      ? "No real source or display artifact is available for this row."
      : "No display artifact is available for this row."
  };
}

/**
 * Resolve tile availability while preserving summary-only and demo restrictions.
 * The result describes catalog declarations; no tile is loaded and no scientific
 * field semantics are inferred from a filename.
 * @param {Object|null} scan Scan row.
 * @param {string} channelKey Field-channel label.
 * @returns {Object} Channel, path, status, displayable flag and reason.
 */
export function fieldChannelStatus(scan, channelKey) {
  const path = fieldPath(scan, channelKey);
  const status = fieldStatusValue(scan, channelKey);

  if (!path) {
    return {
      channelKey,
      path: null,
      status: "missing",
      displayable: false,
      reason: "No field tile path is declared for this channel."
    };
  }

  if (status === "summary_only") {
    return {
      channelKey,
      path,
      status,
      displayable: false,
      reason: "Summary-only values are not displayable field maps."
    };
  }

  if (status === "demo") {
    const displayable = isDemoNoPatientData(scan)
      && scan.demo_display === true
      && demoIsExcludedFromComparisonUniverses(scan);
    return {
      channelKey,
      path,
      status,
      displayable,
      reason: displayable
        ? null
        : "Demo field tiles are allowed only on explicit non-patient demo rows outside analysis universes."
    };
  }

  if (status && !["real_tile", "field_cache_available"].includes(status)) {
    return {
      channelKey,
      path,
      status,
      displayable: false,
      reason: `Field tile status ${status} is not displayable.`
    };
  }

  return {
    channelKey,
    path,
    status: status ?? "legacy_display_tile",
    displayable: true,
    reason: null
  };
}

/**
 * Count declared sources, displays, fields and blocked/demo rows.
 * Counts overlap by design: they describe different artifact conditions, not a
 * partition of independent subjects. Rows and referenced files are unchanged.
 * @param {Object[]|null} scans Scan catalog.
 * @returns {Object} Artifact and procedural-policy counters.
 */
export function artifactSummary(scans) {
  const summary = {
    totalRows: scans?.length ?? 0,
    realSourceMeshes: 0,
    realDisplayMeshes: 0,
    realSphereDisplays: 0,
    fieldCaches: 0,
    summaryOnlyFields: 0,
    summaryOnlyFieldRows: 0,
    demoProceduralRows: 0,
    blockedRows: 0,
    proceduralViolations: 0
  };

  for (const scan of scans ?? []) {
    const meshState = displayArtifactState(scan, "mesh");
    const sphereState = displayArtifactState(scan, "sphere");
    const hasProceduralArtifact = isProceduralDemoPath(scan?.mesh_display_path)
      || isProceduralDemoPath(scan?.sphere_display_path);
    const summaryOnlyFields = Object.keys(scan?.field_tile_paths ?? {})
      .filter((channelKey) => fieldStatusValue(scan, channelKey) === "summary_only").length;

    if (nonProceduralPath(scan?.source_uri ?? scan?.mesh_path)) {
      summary.realSourceMeshes += 1;
    }
    if (meshState.displayable && meshState.status === "real_display_mesh") {
      summary.realDisplayMeshes += 1;
    }
    if (sphereState.displayable && sphereState.status === "real_sphere_display") {
      summary.realSphereDisplays += 1;
    }
    if (nonProceduralPath(scan?.field_cache_path)) {
      summary.fieldCaches += 1;
    }
    if (summaryOnlyFields > 0) {
      summary.summaryOnlyFields += summaryOnlyFields;
      summary.summaryOnlyFieldRows += 1;
    }
    if (hasProceduralArtifact && isDemoNoPatientData(scan)) {
      summary.demoProceduralRows += 1;
    }
    if (hasProceduralArtifact && !isDemoNoPatientData(scan)) {
      summary.proceduralViolations += 1;
    }
    if (meshState.blocked) {
      summary.blockedRows += 1;
    }
  }

  return summary;
}

/**
 * Count eligibility conditions within one declared comparison universe.
 * Included rows require a display, a field and no failed/synthetic/demo status.
 * Diagnostic counts can overlap; context rows lie outside the selected universe.
 * @param {Object[]|null} scans Scan catalog.
 * @param {string} universeKey Exact comparison label.
 * @returns {Object} Denominators, included/context counts and exclusion diagnostics.
 */
export function universeBreakdown(scans, universeKey) {
  const allScans = scans ?? [];
  const universeScans = activeUniverse(allScans, universeKey);
  const breakdown = {
    universeKey,
    totalRows: allScans.length,
    universeCount: universeScans.length,
    included: 0,
    context: Math.max(0, allScans.length - universeScans.length),
    failed: 0,
    missingMesh: 0,
    missingField: 0,
    synthetic: 0,
    summaryOnlyFields: 0,
    demoProcedural: 0
  };

  for (const scan of universeScans) {
    const meshState = displayArtifactState(scan, "mesh");
    const hasDisplayableField = availableFieldChannels(scan).length > 0 || nonProceduralPath(scan.field_cache_path);
    const failed = pipelineFailed(scan);
    const synthetic = isSyntheticScan(scan);
    const summaryOnlyFields = Object.keys(scan?.field_tile_paths ?? {})
      .filter((channelKey) => fieldStatusValue(scan, channelKey) === "summary_only").length;
    const demoProcedural = isDemoNoPatientData(scan)
      && (isProceduralDemoPath(scan.mesh_display_path) || isProceduralDemoPath(scan.sphere_display_path));

    if (failed) breakdown.failed += 1;
    if (meshState.blocked) breakdown.missingMesh += 1;
    if (!hasDisplayableField) breakdown.missingField += 1;
    if (synthetic) breakdown.synthetic += 1;
    if (summaryOnlyFields > 0) breakdown.summaryOnlyFields += summaryOnlyFields;
    if (demoProcedural) breakdown.demoProcedural += 1;

    if (!failed && !meshState.blocked && hasDisplayableField && !synthetic && !demoProcedural) {
      breakdown.included += 1;
    }
  }

  return breakdown;
}

/**
 * Preserve the visible selection and identify a comparable row separately.
 * An existing out-of-universe selection remains visible; comparableScan falls
 * back to the first universe member. Returned rows retain their original identity.
 * @param {Object[]|null} scans Scan catalog in display order.
 * @param {string|null} selectedScanId Requested scan identity.
 * @param {string} universeKey Comparison universe.
 * @returns {Object} Selected/comparable rows, membership flags and a reason.
 */
export function resolveSelectedScan(scans, selectedScanId, universeKey) {
  const allScans = scans ?? [];
  const selectedScan = allScans.find((scan) => scan.scan_id === selectedScanId) ?? null;
  const universeScans = activeUniverse(allScans, universeKey);
  const selectedBelongs = selectedScan
    ? scanBelongsToUniverse(selectedScan, universeKey)
    : false;
  const comparableScan = selectedBelongs ? selectedScan : universeScans[0] ?? null;

  let reason = null;
  if (!selectedScan && selectedScanId) {
    reason = "selected_scan_missing";
  } else if (selectedScan && !selectedBelongs) {
    reason = "selected_scan_outside_universe";
  } else if (!selectedScan && !comparableScan) {
    reason = "empty_universe";
  }

  return {
    selectedScan: selectedScan ?? comparableScan,
    comparableScan,
    universeScans,
    preserved: Boolean(selectedScan && selectedBelongs),
    belongsToUniverse: Boolean(selectedBelongs),
    needsComparableSelection: Boolean(selectedScan && !selectedBelongs && comparableScan),
    reason
  };
}

/**
 * Return displayable channels in the fixed presentation order.
 * @param {Object|null} scan Scan row.
 * @returns {string[]} Channels admitted by fieldChannelStatus.
 */
export function availableFieldChannels(scan) {
  return FIELD_CHANNEL_ORDER.filter((channel) => fieldChannelStatus(scan, channel).displayable);
}

/**
 * Combine finite catalog extents for a channel without loading field samples.
 * Residual/delta channels receive symmetric limits around zero. scaleMode is
 * reported as metadata; this function does not implement quantile rescaling.
 * @param {Object[]|null} scans Rows with field_stats in consistent channel units.
 * @param {string} channelKey Field label.
 * @param {string} [scaleMode="equal"] Declared presentation mode.
 * @returns {Object} Limits, optional zero centre and contributing-row denominator.
 */
export function fieldScale(scans, channelKey, scaleMode = "equal") {
  const extents = (scans ?? [])
    .map((scan) => scan?.field_stats?.[channelKey])
    .filter((extent) => finiteNumber(extent?.min) && finiteNumber(extent?.max));

  if (extents.length === 0) {
    return {
      channelKey,
      mode: scaleMode,
      min: null,
      max: null,
      center: channelKey?.includes("residual") || channelKey?.startsWith("delta_") ? 0 : null,
      denominator: 0
    };
  }

  let min = Math.min(...extents.map((extent) => extent.min));
  let max = Math.max(...extents.map((extent) => extent.max));
  const isDiverging = channelKey.includes("residual") || channelKey.startsWith("delta_");
  if (isDiverging) {
    const bound = Math.max(Math.abs(min), Math.abs(max));
    min = -bound;
    max = bound;
  }

  return {
    channelKey,
    mode: scaleMode,
    min,
    max,
    center: isDiverging ? 0 : null,
    denominator: extents.length
  };
}

/**
 * Rank finite, eligible metric values inside the declared universe.
 * Use the method card's direction; exact ties use scan ID order. The denominator
 * counts rankable scans, not patients. No input rows or arrays are sorted in place.
 * @param {Object[]|null} scans Scan catalog.
 * @param {string} metricKey Metric label with a declared interpretation.
 * @param {string} universeKey Comparison universe.
 * @returns {Object} One-based ranks, direction and missing/excluded denominators.
 */
export function rankScans(scans, metricKey, universeKey) {
  const universeScans = activeUniverse(scans, universeKey);
  const card = methodCard(metricKey);
  const direction = card?.rank_direction === "ascending" ? "ascending" : "descending";
  const excludedCount = Math.max(0, (scans?.length ?? 0) - universeScans.length);
  const finiteEntries = universeScans
    .map((scan) => ({ scan, value: metricValue(scan, metricKey) }))
    .filter((entry) => finiteNumber(entry.value) && metricIsRankable(entry.scan, metricKey));

  finiteEntries.sort((a, b) => {
    const delta = direction === "ascending" ? a.value - b.value : b.value - a.value;
    return delta || String(a.scan.scan_id).localeCompare(String(b.scan.scan_id));
  });

  const entries = finiteEntries.map((entry, index) => ({
    ...entry,
    rank: index + 1,
    denominator: finiteEntries.length,
    metricKey,
    universeKey,
    rankDirection: direction
  }));

  return {
    entries,
    denominator: entries.length,
    universeCount: universeScans.length,
    excludedCount,
    missingCount: universeScans.length - entries.length,
    metricKey,
    universeKey,
    rankDirection: direction
  };
}

/**
 * Resolve a selected scan against the same denominator used by rankScans.
 * @param {Object[]|null} scans Scan catalog.
 * @param {string} selectedScanId Selected scan identity.
 * @param {string} metricKey Metric to rank.
 * @param {string} universeKey Comparison universe.
 * @returns {Object} Ranking plus selected row/entry and an explicit missingness reason.
 */
export function selectedRank(scans, selectedScanId, metricKey, universeKey) {
  const ranks = rankScans(scans, metricKey, universeKey);
  const selectedScan = (scans ?? []).find((scan) => scan.scan_id === selectedScanId) ?? null;
  const entry = ranks.entries.find((ranked) => ranked.scan.scan_id === selectedScanId) ?? null;

  let reason = null;
  if (!selectedScan) {
    reason = "selected_scan_missing";
  } else if (!scanBelongsToUniverse(selectedScan, universeKey)) {
    reason = "selected_scan_outside_universe";
  } else if (!entry) {
    reason = "metric_missing";
  }

  return {
    ...ranks,
    selectedScan,
    entry,
    reason
  };
}

/**
 * Choose nearest declared peers from finite precomputed distances.
 * Exclude the selected scan, restrict candidates to universe membership, and
 * break equal distances by scan ID. Missing channels remain explicit. Distances
 * are descriptive inputs; this routine fits no model and establishes no homology.
 * @param {Object[]|null} scans Scan catalog.
 * @param {string} selectedScanId Source scan.
 * @param {string} distanceKey Precomputed distance channel.
 * @param {string} universeKey Candidate universe.
 * @param {number} [limit=5] Nonnegative integer result limit expected by callers.
 * @returns {Object} Peers, distance metadata and finite/missing denominators.
 */
export function peerScans(scans, selectedScanId, distanceKey, universeKey, limit = 5) {
  const selectedScan = (scans ?? []).find((scan) => scan.scan_id === selectedScanId) ?? null;
  const universeScans = activeUniverse(scans, universeKey).filter(
    (scan) => scan.scan_id !== selectedScanId
  );
  const distances = distanceMapFor(selectedScan, distanceKey);
  const candidates = universeScans.map((scan) => ({
    scan,
    distance: finiteNumber(distances[scan.scan_id]) ? distances[scan.scan_id] : null
  }));
  const missingChannels = missingDistanceChannels(
    selectedScan,
    distanceKey,
    candidates.filter((candidate) => !finiteNumber(candidate.distance)).map((candidate) => candidate.scan)
  );
  const finiteCandidates = candidates
    .filter((candidate) => finiteNumber(candidate.distance))
    .sort((a, b) => a.distance - b.distance || String(a.scan.scan_id).localeCompare(String(b.scan.scan_id)));
  const finitePeers = finiteCandidates
    .slice(0, limit)
    .map((candidate) => ({
      ...candidate,
      samePatient: selectedScan?.patient_id === candidate.scan.patient_id,
      sameCohort: selectedScan?.cohort === candidate.scan.cohort,
      sameLabel: selectedScan?.label === candidate.scan.label
    }));

  return {
    selectedScan,
    distanceKey,
    universeKey,
    peers: finitePeers,
    denominator: finiteCandidates.length,
    universeCount: universeScans.length,
    excludedCount: Math.max(0, (scans?.length ?? 0) - universeScans.length - 1),
    missingCount: candidates.filter((candidate) => !finiteNumber(candidate.distance)).length,
    includedChannels: methodCard(distanceKey)?.included_channels ?? DISTANCE_CHANNELS[distanceKey] ?? [],
    missingChannels
  };
}

/**
 * Resolve the declared pair residual and optional display-tile path.
 * @param {Object|null} pair Pair row with nested or legacy flat residual fields.
 * @param {string} channelKey Residual channel.
 * @returns {Object} Pair identity, value/path and finite-value availability.
 */
export function pairResidual(pair, channelKey) {
  const value = pair?.distance_residual?.[channelKey] ?? pair?.[`distance_residual_${channelKey}`] ?? null;
  const tilePath = pair?.residual_tile_paths?.[channelKey] ?? null;
  return {
    pairId: pair?.pair_id ?? null,
    channelKey,
    value,
    tilePath,
    available: finiteNumber(value)
  };
}

/**
 * Order a subject's scans while retaining real and synthetic context separately.
 * Associated pair rows are selected by either subject endpoint; no averaging or
 * longitudinal correspondence is inferred. Input collections remain unchanged.
 * @param {string} patientId Exact subject label in the supplied catalog.
 * @param {Object[]|null} scans Scan rows.
 * @param {Object[]} [pairs=[]] Pair rows.
 * @returns {Object} Ordered real/synthetic scans and matching pairs.
 */
export function patientTimeline(patientId, scans, pairs = []) {
  const patientScans = sortedByScanOrder((scans ?? []).filter((scan) => scan.patient_id === patientId));
  const syntheticScans = patientScans.filter(
    (scan) => scan.synthetic_context || scan.comparability_universes?.includes("fea_synthetic")
  );
  const realScans = patientScans.filter((scan) => !syntheticScans.includes(scan));
  const patientPairs = (pairs ?? []).filter(
    (pair) => pair.patient_id_a === patientId || pair.patient_id_b === patientId
  );

  return {
    patientId,
    realScans,
    syntheticScans,
    pairs: patientPairs
  };
}

/**
 * Choose display stops around a subject's synthetic sequence.
 * Use real scans before/after the synthetic order when available, retain explicit
 * fallbacks, and deduplicate by scan ID. These are presentation stops, not a
 * validated anatomical trajectory or interpolation between measured surfaces.
 * @param {string} patientId Exact subject label.
 * @param {Object[]|null} scans Scan rows with declared ordering metadata.
 * @returns {Object[]} Ordered row references for the sequence display.
 */
export function temporalSurfaceStops(patientId, scans) {
  const patientScans = sortedByScanOrder((scans ?? []).filter((scan) => scan.patient_id === patientId));
  const syntheticScans = patientScans.filter(
    (scan) => scan.synthetic_context || scan.scan_type === "fea_synthetic" || scan.comparability_universes?.includes("fea_synthetic")
  );
  const realScans = patientScans.filter((scan) =>
    scan.scan_type === "real_ct" || scan.data_role === "real_ct" || (!syntheticScans.includes(scan) && Number.isFinite(Number(scan.scan_number)))
  );

  if (!syntheticScans.length) {
    return realScans;
  }

  const firstSyntheticOrder = Math.min(...syntheticScans.map(scanOrderValue));
  const lastSyntheticOrder = Math.max(...syntheticScans.map(scanOrderValue));
  const startCt = [...realScans].reverse().find((scan) => scanOrderValue(scan) < firstSyntheticOrder) ?? realScans[0] ?? null;
  const endCt = realScans.find((scan) => scanOrderValue(scan) > lastSyntheticOrder && scan.scan_id !== startCt?.scan_id)
    ?? realScans.find((scan) => scan.scan_id !== startCt?.scan_id)
    ?? null;

  return uniqueByScanId([startCt, ...syntheticScans, endCt].filter(Boolean));
}

/**
 * Look up the declared metric definition; return null when it is absent.
 * @param {string} metricKey Metric label.
 * @param {Object} [cards] Definition mapping; defaults to the shipped cards.
 * @returns {Object|null} Existing definition object, without copying or modification.
 */
export function methodCard(metricKey, cards = METHOD_CARDS) {
  return cards?.[metricKey] ?? null;
}

/**
 * Collect catalog-based display and scientific-availability warnings.
 * These messages explain declared failures/missingness; they do not recompute
 * mesh quality or validate an imported numerical result.
 * @param {Object|null} scan Selected scan row.
 * @returns {Object[]} Fresh array of level/code/message records.
 */
export function qcWarnings(scan) {
  const warnings = [];
  if (!scan) {
    return warnings;
  }

  if (pipelineFailed(scan)) {
    warnings.push({
      level: "error",
      code: "pipeline_failed",
      message: scan.failure_reason || "Pipeline output is unavailable for this scan."
    });
  }

  const meshState = displayArtifactState(scan, "mesh");
  if (meshState.blocked) {
    warnings.push({
      level: "error",
      code: "no_real_mesh",
      message: meshState.reason || "No real mesh display artifact is available for this scan."
    });
  }

  if (availableFieldChannels(scan).length === 0) {
    warnings.push({
      level: "warning",
      code: "missing_display_fields",
      message: "No static field tiles are available for this scan."
    });
  }

  const summaryOnlyChannels = Object.keys(scan.field_tile_paths ?? {})
    .filter((channelKey) => fieldStatusValue(scan, channelKey) === "summary_only");
  if (summaryOnlyChannels.length > 0) {
    warnings.push({
      level: "warning",
      code: "summary_only_field",
      message: `Summary-only channels are not displayable maps: ${summaryOnlyChannels.join(", ")}.`
    });
  }

  if (isSyntheticScan(scan)) {
    warnings.push({
      level: "info",
      code: "synthetic_fea",
      message: "FEA is synthetic weak-prior context and is not biological ground truth."
    });
  }

  if (finiteNumber(scan.beltrami_p95) && scan.beltrami_p95 > 0.1) {
    warnings.push({
      level: "warning",
      code: "high_beltrami_p95",
      message: "The 95th percentile Beltrami magnitude exceeds the static dashboard threshold."
    });
  }

  if (finiteNumber(scan.mobius_center_of_mass_norm) && scan.mobius_center_of_mass_norm > 0.05) {
    warnings.push({
      level: "warning",
      code: "mobius_balance_warning",
      message: "Mobius centroid residual is above the static dashboard threshold."
    });
  }

  if (scan.atlas_alignment_status === "failed") {
    warnings.push({
      level: "error",
      code: "atlas_alignment_failed",
      message: "Atlas alignment is marked failed or unusable for this scan."
    });
  } else if (scan.atlas_alignment_status === "not_available") {
    warnings.push({
      level: "info",
      code: "ungated_atlas",
      message: "Atlas-aligned field artifacts have not passed the required acceptance gates."
    });
  }

  return warnings;
}

/**
 * Format a claim label for display without changing its scientific meaning.
 * @param {*} claimType Underscore-separated label, or an absent value.
 * @returns {string} Sentence-cased label or the explicit unspecified placeholder.
 */
export function formatClaimType(claimType) {
  if (!claimType) {
    return "Unspecified claim type";
  }
  const normalized = String(claimType).trim().replaceAll("_", " ").toLowerCase();
  return normalized.charAt(0).toUpperCase() + normalized.slice(1);
}

function missingDistanceChannels(scan, distanceKey, missingPeerScans = []) {
  const requiredChannels = methodCard(distanceKey)?.included_channels ?? DISTANCE_CHANNELS[distanceKey] ?? [];
  const scansToCheck = [scan, ...missingPeerScans].filter(Boolean);
  return requiredChannels.filter((channel) =>
    scansToCheck.some((candidate) => !availableFieldChannels(candidate).includes(channel))
  );
}
