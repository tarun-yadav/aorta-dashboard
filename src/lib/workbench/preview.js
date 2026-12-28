const vector = (v) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
const sub = (a, b) => a.map((v, i) => v - b[i]);
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** Display-only poses of one bound, fixed-support geometric edit. */
export class PosePreview {
  constructor(vertices, faces, control, sourceBinding) {
    if (control?.method !== 'fixed_handle_weighted_translation' || !['local-biharmonic', 'upstream-dfd', 'meshfm'].includes(control.provider)
        || control.preview_only !== true) throw new Error('Unsupported local preview method');
    if (!sourceBinding || control.source_binding_digest !== sourceBinding || !control.operator_binding_digest
        || !control.weights_array_sha256) throw new Error('Preview source binding mismatch');
    if (!vertices.length || !vertices.every(vector) || !faces.length) throw new Error('Invalid preview reference mesh');
    if (!Array.isArray(control.weights) || control.weights.length !== vertices.length
        || !control.weights.every(Number.isFinite)) throw new Error('Invalid fixed-support preview weights');
    const maximumWeight = control.weights.reduce((maximum, w) => Math.max(maximum, Math.abs(w)), 0);
    if (!Number.isFinite(control.maximum_absolute_weight)
        || Math.abs(maximumWeight - control.maximum_absolute_weight) > 1e-12 * Math.max(1, maximumWeight)) {
      throw new Error('Preview weights do not match their declared range');
    }
    if (!Number.isInteger(control.handle_vertex_index) || control.handle_vertex_index < 0
        || control.handle_vertex_index >= vertices.length) throw new Error('Invalid preview handle');
    const { maximum_translation_norm: bound, minimum_reference_projection: floor,
      position_roundoff_bound_source_length: position, area_ratio_tolerance: area } = control;
    if (![bound, floor, position, area].every(Number.isFinite) || bound <= 0 || floor <= 0 || floor >= 1
        || position < 0 || area < 0) throw new Error('Invalid local preview tolerances');
    this.vertices = vertices.map((v) => [...v]);
    this.weights = [...control.weights];
    this.control = { ...control, weights: this.weights };
    this.faces = faces.map((f) => {
      if (!Array.isArray(f) || f.length !== 3 || !f.every((i) => Number.isInteger(i) && i >= 0 && i < vertices.length)) {
        throw new Error('Invalid preview face');
      }
      return [...f];
    });
    this.reference = this.faces.map(([a, b, c]) => {
      const e1 = sub(vertices[b], vertices[a]), e2 = sub(vertices[c], vertices[a]);
      const n = cross(e1, e2), length = Math.hypot(...n);
      if (!(length > 0) || !Number.isFinite(length)) throw new Error('Degenerate preview reference face');
      return { e1, e2, n, length, normSquared: dot(n, n) };
    });
  }

  translation(d, rotation = [0, 0, 0]) {
    const bound = this.control.maximum_translation_norm;
    if (!vector(d) || Math.hypot(...d) > bound + 1e-12 * Math.max(1, bound)) throw new Error('Preview exceeds the translation bound');
    if (!vector(rotation) || rotation.some((v) => Math.abs(v) > 180)) throw new Error('Invalid rotation angles');
    if (!rotation.some(Boolean)) return this.amount(this.weights.map((w) => d.map((v) => w*v)), 1);
    const cap = this.control.maximum_rotation_displacement;
    if (!(cap > 0)) throw new Error('This control has no qualified rotation range');
    const angles = rotation.map((v) => v*Math.PI/180);
    const [cx, cy, cz] = angles.map(Math.cos), [sx, sy, sz] = angles.map(Math.sin);
    const pivot = this.vertices[this.control.handle_vertex_index];
    const displacement = this.vertices.map((point, i) => {
      const [x,y,z] = sub(point,pivot);
      const y1 = cx*y-sx*z, z1 = sx*y+cx*z;
      const x2 = cy*x+sy*z1, z2 = -sy*x+cy*z1;
      const w = this.weights[i];
      const turn = [w*(cz*x2-sz*y1-x), w*(sz*x2+cz*y1-y), w*(z2-z)];
      if (Math.hypot(...turn) > cap*(1+1e-12)) throw new Error('This rotation moves a wall vertex beyond the qualified range');
      return turn.map((v, axis) => v+w*d[axis]);
    });
    return this.amount(displacement, 1);
  }

  amount(u, t) {
    if (!Number.isFinite(t) || t < 0 || t > 1 || !Array.isArray(u) || u.length !== this.vertices.length || !u.every(vector)) {
      throw new Error('Invalid retained edit or Amount');
    }
    const delta = u.map((v) => v.map((value) => t * value));
    const vertices = this.vertices.map((v, i) => v.map((x, a) => x + delta[i][a]));
    const ratios = new Array(this.faces.length), changes = new Array(this.faces.length);
    let minimum = 1;
    for (let i = 0; i < this.faces.length; i++) {
      const [a, b, c] = this.faces[i], { e1, e2, n, length, normSquared } = this.reference[i];
      const d1 = sub(delta[b], delta[a]), d2 = sub(delta[c], delta[a]);
      const x = cross(e1, d2), y = cross(d1, e2), z = cross(d1, d2);
      const p1 = (dot(n, x) + dot(n, y)) / normSquared, p2 = dot(n, z) / normSquared;
      const critical = p2 > 0 ? -p1 / (2 * p2) : 0;
      // Projection is quadratic over the entire reference-to-candidate replay.
      const lower = Math.min(1, 1 + p1 + p2, critical > 0 && critical < 1 ? 1 + critical * (p1 + critical * p2) : 1)
        - 64 * Number.EPSILON * (1 + Math.abs(p1) + Math.abs(p2));
      if (!(lower > this.control.minimum_reference_projection)) throw new Error('Preview would collapse or reverse a face orientation');
      minimum = Math.min(minimum, lower);
      const ratio = Math.hypot(...cross(sub(vertices[b], vertices[a]), sub(vertices[c], vertices[a]))) / length;
      ratios[i] = ratio; changes[i] = 100 * (ratio - 1);
    }
    return { preview_only: true, amount: t, vertices_current: vertices, face_area_ratio: ratios,
      fields: { movement: delta.map((v) => Math.hypot(...v)), area_change_percent: changes },
      minimum_reference_projection: minimum };
  }
}

export function previewAgreement(model, frame, accepted) {
  const positionBound = model.control.position_roundoff_bound_source_length;
  const ratioTolerance = model.control.area_ratio_tolerance;
  const acceptedArea = accepted.fields.area_change_percent;
  if (accepted.vertices_current.length !== frame.vertices_current.length || acceptedArea.length !== frame.face_area_ratio.length) {
    throw new Error('Preview comparison lost native vertices or faces');
  }
  let position = 0, position32 = 0, area = 0, absoluteArea = 0, relativeArea = 0;
  for (let i = 0; i < frame.vertices_current.length; i++) {
    const preview = frame.vertices_current[i], actual = accepted.vertices_current[i];
    position = Math.max(position, Math.hypot(...sub(preview, actual)));
    position32 = Math.max(position32, Math.hypot(...preview.map((v, j) => Math.fround(v) - Math.fround(actual[j]))));
  }
  for (let i = 0; i < acceptedArea.length; i++) {
    area = Math.max(area, Math.abs(frame.fields.area_change_percent[i] - acceptedArea[i]));
    const ratio = 1 + acceptedArea[i] / 100;
    absoluteArea = Math.max(absoluteArea, Math.abs(frame.face_area_ratio[i] - ratio));
    relativeArea = Math.max(relativeArea, Math.abs(frame.face_area_ratio[i] / ratio - 1));
  }
  return { passed: position <= positionBound && absoluteArea <= ratioTolerance,
    maximum_position_residual_source_length: position, position_bound_source_length: positionBound,
    maximum_float32_position_residual_source_length: position32,
    maximum_area_change_residual_percentage_points: area, maximum_absolute_area_ratio_residual: absoluteArea,
    maximum_relative_area_ratio_residual: relativeArea,
    area_ratio_tolerance: ratioTolerance };
}
