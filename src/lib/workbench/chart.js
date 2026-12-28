function diskTransform([x, y], { center: [a, b], phase }) {
  const p = 1 - a*x - b*y, q = b*x - a*y;
  const square = p*p + q*q;
  const u = ((x-a)*p + (y-b)*q) / square;
  const v = ((y-b)*p - (x-a)*q) / square;
  const c = Math.cos(phase), s = Math.sin(phase);
  return [c*u - s*v, s*u + c*v];
}

/** The image of a material point, evaluated from the original chart. */
export function chartToSphere(point, chart) {
  const [u, v] = diskTransform(diskTransform(point, chart.gauge), chart.normalizer);
  const r2 = u*u + v*v, denominator = 1 + r2;
  const q = [2*u/denominator, 2*v/denominator, (1-r2)/denominator];
  if (!chart.placement) return q;
  const { center, rotation } = chart.placement;
  const delta = q.map((value, i) => value - center[i]);
  const scale = (1 - center.reduce((sum, value) => sum + value*value, 0))
    / delta.reduce((sum, value) => sum + value*value, 0);
  const moved = delta.map((value, i) => scale*value - center[i]);
  return q.map((_, i) => moved.reduce((sum, value, j) => sum + value*rotation[j][i], 0));
}

/** Threaded bounds index for the display's original raw-UV triangles. */
export function chartIndex(uv, faces) {
  const positions = uv.map((p) => p.map(Math.fround));
  const records = faces.map(([a, b, c], face) => {
    const points = [positions[a], positions[b], positions[c]];
    const [x, y] = points[0], [u, v] = points[1], [p, q] = points[2];
    if ((u-x)*(q-y) - (v-y)*(p-x) <= 0) throw new Error('A chart face is unresolved at display precision');
    const xs = [x,u,p], ys = [y,v,q];
    return { face, points, low: [Math.min(...xs), Math.min(...ys)], high: [Math.max(...xs), Math.max(...ys)] };
  });
  const nodes = [], triangles = [];
  function build(items) {
    const index = nodes.length;
    const lo = [Infinity, Infinity], hi = [-Infinity, -Infinity];
    for (const item of items) for (let axis = 0; axis < 2; axis++) {
      lo[axis] = Math.min(lo[axis], item.low[axis]);
      hi[axis] = Math.max(hi[axis], item.high[axis]);
    }
    // Two texels per node: bounds, then escape index and leaf range.
    nodes.push(...lo, ...hi, 0, 0, 0, 0);
    if (items.length <= 8) {
      nodes[index+5] = triangles.length / 8;
      nodes[index+6] = items.length;
      for (const { face, points } of items) triangles.push(...points.flat(), face, 0);
    } else {
      const axis = hi[0]-lo[0] >= hi[1]-lo[1] ? 0 : 1;
      items.sort((a, b) => a.low[axis] + a.high[axis] - b.low[axis] - b.high[axis] || a.face - b.face);
      const middle = Math.floor(items.length / 2);
      build(items.slice(0, middle));
      build(items.slice(middle));
    }
    nodes[index+4] = nodes.length / 8;
  }
  build(records);
  return { nodes: new Float32Array(nodes), triangles: new Float32Array(triangles) };
}
