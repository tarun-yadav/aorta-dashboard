import test from 'node:test';
import assert from 'node:assert/strict';
import { PerspectiveCamera, Vector3 } from 'three';
import { displayClipPlanes, focusTransition } from '../src/lib/workbench/camera.js';

test('overview clipping avoids an unnecessarily extreme depth ratio', () => {
  const clip = displayClipPlanes(10, 34);
  assert.equal(clip.near, .1);
  assert.ok(clip.far >= 34 + 20);
  assert.ok(clip.far / clip.near < 1000);
});

test('detail clipping follows zoom distance without cutting through its target', () => {
  const clip = displayClipPlanes(1, .06);
  assert.equal(clip.near, .0006);
  assert.ok(clip.near < .06);
  assert.ok(clip.far > 2);
  assert.ok(clip.far / clip.near < 10000);
});

test('centering the aorta pans to the selected point without changing angle or zoom', () => {
  const camera = new PerspectiveCamera(38, 1);
  const pivot = new Vector3(1, 2, 3);
  camera.position.set(5, 4, 8);
  camera.lookAt(pivot);
  const originalEye = camera.position.clone().sub(pivot);
  const point = new Vector3(-1, 4, 2);
  const focus = focusTransition(camera, pivot, point);
  focus(.5);
  assert.ok(pivot.distanceTo(new Vector3(0, 3, 2.5)) < 1e-12);
  focus(1);
  assert.ok(pivot.distanceTo(point) < 1e-12);
  assert.ok(camera.position.clone().sub(pivot).distanceTo(originalEye) < 1e-12);
  const projected = point.clone().project(camera);
  assert.ok(Math.hypot(projected.x, projected.y) < 1e-12);
});

test('centering an antipodal point on the globe keeps the eye outside and preserves the center pivot', () => {
  const camera = new PerspectiveCamera(38, 1);
  const pivot = new Vector3();
  const point = new Vector3(0, 0, -1);
  camera.position.set(0, 0, 1.1);
  camera.lookAt(pivot);
  const focus = focusTransition(camera, pivot, point, { globe: true });
  for (let step = 0; step <= 10; step++) {
    focus(step / 10);
    assert.ok(pivot.length() < 1e-12);
    assert.ok(Math.abs(camera.position.length() - 1.1) < 1e-12);
  }
  const projected = point.clone().project(camera);
  assert.ok(Math.hypot(projected.x, projected.y) < 1e-12);
  assert.ok(camera.position.z < -1);
});
