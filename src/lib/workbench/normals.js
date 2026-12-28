/** Unit normals for display only, computed in source-coordinate double precision.
 * Native faces contribute their oriented area vector at shared source vertices.
 * A spherical coordinate view uses the analytic round-sphere normal q/|q|.
 * Neither operation changes source positions, fields or material addresses.
 */
export function displayNormals(vertices, faces, pane) {
  const normals = new Float64Array(vertices.length * 3);
  if (pane === 'sphere') {
    vertices.forEach((point, i) => normals.set(point, i * 3));
  } else {
    for (const [i, j, k] of faces) {
      const a = vertices[i], b = vertices[j], c = vertices[k];
      const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
      const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
      const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
      for (const id of [i, j, k]) {
        normals[id * 3] += x; normals[id * 3 + 1] += y; normals[id * 3 + 2] += z;
      }
    }
  }
  for (let i = 0; i < vertices.length; i++) {
    const offset = i * 3, length = Math.hypot(normals[offset], normals[offset + 1], normals[offset + 2]);
    if (!Number.isFinite(length) || length === 0) throw new Error('Unresolved shared display normal');
    normals[offset] /= length; normals[offset + 1] /= length; normals[offset + 2] /= length;
  }
  return normals;
}
