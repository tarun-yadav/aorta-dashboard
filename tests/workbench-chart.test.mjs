import assert from 'node:assert/strict';
import test from 'node:test';
import { chartIndex, chartToSphere } from '../src/lib/workbench/chart.js';

test('a material edge point is lifted from its raw chart coordinate', () => {
  const chart = { gauge: { center: [0, 0], phase: 0 }, normalizer: { center: [0, 0], phase: 0 } };
  const a = [.8, 0], b = [0, .8];
  const midpoint = chartToSphere([.4, .4], chart);
  const chordMidpoint = chartToSphere(a, chart).map((v, i) => (v + chartToSphere(b, chart)[i]) / 2);
  assert.ok(Math.abs(Math.hypot(...midpoint) - 1) < 1e-15);
  assert.ok(midpoint[2] - chordMidpoint[2] > .25);
  assert.deepEqual(chartToSphere([.3, 0], { ...chart, gauge: { center: [.3, 0], phase: .2 } }), [0, 0, 1]);
});

test('the active globe rotates the analytic point after the full-sphere centering', () => {
  const identity = { center: [0, 0], phase: 0 };
  const chart = { gauge: identity, normalizer: identity,
    placement: { center: [0, 0, .5], rotation: [[0, 0, 1], [0, 1, 0], [-1, 0, 0]] } };
  const q = chartToSphere([1, 0], chart);
  assert.ok(q.every((v, i) => Math.abs(v - [.8, 0, .6][i]) < 1e-14));
});

test('the display index retains original face identities in compressed UV cells', () => {
  const uv = [], faces = [];
  for (let i = 0; i < 25; i++) {
    const x = .4 + i * .00005, k = uv.length;
    uv.push([x, .3], [x+.000025, .3], [x, .300025]);
    faces.push([k, k+1, k+2]);
  }
  const { nodes, triangles } = chartIndex(uv, faces);
  assert.equal(nodes[4], nodes.length / 8); // Escape from the root ends traversal.
  const ids = [];
  for (let i = 0; i < triangles.length; i += 8) ids.push(triangles[i+6]);
  assert.deepEqual(ids.slice().sort((a,b) => a-b), faces.map((_, i) => i));
});
