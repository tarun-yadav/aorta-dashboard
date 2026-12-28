import test from 'node:test';
import assert from 'node:assert/strict';
import { displayNormals } from '../src/lib/workbench/normals.js';

test('native display normals use shared area-weighted faces without changing geometry', () => {
  const vertices = [[0, 0, 0], [2, 0, 0], [0, 1, 0], [0, 0, 1]];
  const faces = [[0, 1, 2], [0, 3, 1]];
  const original = structuredClone(vertices);
  const normals = displayNormals(vertices, faces, 'native');
  const s = Math.SQRT1_2;
  const expected = [0, s, s, 0, s, s, 0, 0, 1, 0, 1, 0];
  expected.forEach((value, i) => assert.ok(Math.abs(normals[i] - value) < 1e-14));
  assert.deepEqual(vertices, original);
});

test('native normals are resolved before Float32 position expansion', () => {
  const normals = displayNormals([[100, 100, 100], [100 + 1e-6, 100, 100], [100, 100 + 1e-6, 100]], [[0, 1, 2]], 'native');
  assert.deepEqual([...normals], [0, 0, 1, 0, 0, 1, 0, 0, 1]);
});

test('compressed sphere display uses analytic unit-position normals', () => {
  const vertices = [[0, 0, 1], [1e-10, 0, 1], [0, 1e-10, 1]];
  const normals = displayNormals(vertices, [[0, 1, 2]], 'sphere');
  for (let i = 0; i < vertices.length; i++) {
    assert.ok(Math.abs(Math.hypot(...normals.slice(i * 3, i * 3 + 3)) - 1) < 1e-14);
    assert.ok(normals[i * 3 + 2] > .999999999);
  }
});
