import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { PosePreview, previewAgreement } from '../src/lib/workbench/preview.js';
import { makeSphereGuide } from '../src/lib/workbench/sphere-guide.js';
import { WorkbenchSession } from '../src/lib/workbench/protocol.js';
import { clampHandleDrag } from '../src/lib/workbench/commands.js';

const x = [[0, 0, 0], [2, 0, 0], [0, 3, 0], [2, 3, 0]], faces = [[0, 1, 2], [1, 3, 2]];
const control = { method: 'fixed_handle_weighted_translation', provider: 'local-biharmonic',
  weights: [0, 1, -.1, .8], handle_vertex_index: 1, maximum_translation_norm: 1,
  source_binding_digest: 'source', operator_binding_digest: 'operator', weights_array_sha256: 'weights',
  maximum_absolute_weight: 1, position_roundoff_bound_source_length: 1e-10,
  minimum_reference_projection: 1e-10, area_ratio_tolerance: 3e-11, preview_only: true };

test('signed fixed-support preview retains all vertices/faces and computes actual candidate areas', () => {
  const before = JSON.stringify({ x, faces, control });
  const model = new PosePreview(x, faces, control, 'source');
  const frame = model.translation([0, 0, .5]);
  assert.deepEqual(frame.vertices_current, [[0, 0, 0], [2, 0, .5], [0, 3, -.05], [2, 3, .4]]);
  assert.deepEqual(frame.fields.movement, [0, .5, .05, .4]);
  assert.equal(frame.face_area_ratio.length, faces.length);
  assert.ok(Math.abs(frame.face_area_ratio[0] - Math.sqrt(1 + .25 ** 2 + (1 / 60) ** 2)) < 1e-14);
  assert.equal(JSON.stringify({ x, faces, control }), before);
  assert.throws(() => model.translation([0, 0, 1.1]), /bound/);
});

test('the learned providers preview different fields with the same handle travel', () => {
  const dfd = new PosePreview(x, faces, { ...control, provider: 'upstream-dfd', weights: [.6, 1, .3, .4] }, 'source');
  const meshfm = new PosePreview(x, faces, { ...control, provider: 'meshfm', weights: [.8, 1, .7, .6] }, 'source');
  const a = dfd.translation([0, 0, .5]), b = meshfm.translation([0, 0, .5]);
  assert.deepEqual(a.vertices_current[1], b.vertices_current[1]);
  assert.notDeepEqual(a.vertices_current[0], b.vertices_current[0]);
  assert.notDeepEqual(a.fields.area_change_percent, b.fields.area_change_percent);
  assert.throws(() => new PosePreview(x, faces, { ...control, provider: 'unknown' }, 'source'), /Unsupported/);
});

test('Amount previews replay the retained endpoint vectors and never linearly blend endpoint area ratios', () => {
  const model = new PosePreview(x, faces, control, 'source');
  const u = [[0, 0, 0], [0, 0, 1], [0, 0, 0], [0, 0, 1]];
  const half = model.amount(u, .5), end = model.amount(u, 1);
  assert.ok(Math.abs(half.face_area_ratio[0] - Math.sqrt(1 + .25 ** 2)) < 1e-14);
  assert.notEqual(half.face_area_ratio[0], (1 + end.face_area_ratio[0]) / 2);
  const accepted = { vertices_current: half.vertices_current, fields: half.fields };
  const comparison = previewAgreement(model, half, accepted);
  assert.equal(comparison.passed, true);
  assert.equal(comparison.maximum_absolute_area_ratio_residual, 0);
  assert.equal(comparison.maximum_float32_position_residual_source_length, 0);
  assert.equal(previewAgreement(model, half, { ...accepted, vertices_current: x }).passed, false);
});

test('a source mismatch and a collapsed candidate are rejected before display', () => {
  assert.throws(() => new PosePreview(x, faces, control, 'different'), /binding/);
  const model = new PosePreview(x, faces, control, 'source');
  assert.throws(() => model.amount([[0, 0, 0], [-2, 0, 0], [0, 0, 0], [-2, 0, 0]], 1), /collapse|orientation/);
});

test('an overview drag beyond the qualified range preserves the chosen axis at its visible limit', () => {
  const start = [.1, .2, 0], requested = [10, .2, 0];
  const result = clampHandleDrag(start, requested, .5);
  assert.equal(result.limited, true);
  assert.equal(result.translation[1], .2);
  assert.ok(Math.abs(Math.hypot(...result.translation) - .5) < 1e-12);
  assert.deepEqual(start, [.1, .2, 0]);
});

test('whole-sphere guide is wire context without fields or ray intersections', () => {
  const guide = makeSphereGuide();
  assert.equal(guide.isLineSegments, true);
  assert.equal(guide.geometry.getAttribute('color'), undefined);
  assert.equal(guide.userData.contextOnly, true);
  const hits = [];
  guide.raycast(new THREE.Raycaster(new THREE.Vector3(0, 0, 3), new THREE.Vector3(0, 0, -1)), hits);
  assert.deepEqual(hits, []);
  assert.equal(guide.geometry.boundingSphere.radius, 1);
});

const response = (data, ok = true) => ({ ok, status: ok ? 200 : 400, json: async () => data });
const state = { revision: 1, source_binding_digest: 'source', state_binding_digest: 'pose-1', fields: {} };

test('many display previews send no request; one final commit validates the latest pose and resumes picks', async () => {
  let calls = 0, displays = 0;
  const session = new WorkbenchSession({ fetcher: async (_url, options) => {
    calls += 1; assert.equal(JSON.parse(options.body).amount, .8);
    return response({ revision: 2, state_binding_digest: 'pose-2', amount: .8 });
  }, onPreview: () => { displays += 1; } });
  session.state = { ...state };
  for (const amount of [.2, .4, .8]) session.previewPose({ amount }, { amount });
  assert.equal(displays, 3); assert.equal(calls, 0); assert.equal(session.state.revision, 1);
  assert.equal(await session.pick({ target: 'handle' }), null);
  await session.commitPreview();
  assert.equal(calls, 1); assert.equal(session.localPreview, null); assert.equal(session.pickingSuspended, false);
  assert.equal(session.state.revision, 2);
});

test('rejected preview rolls back to the retained accepted state without manufacturing a revision', async () => {
  let rollback;
  const session = new WorkbenchSession({ fetcher: async () => response({ error: 'outside guard' }, false),
    onState: (value) => { rollback = value; } });
  session.state = { ...state };
  session.previewPose({ amount: .5 }, { amount: .5 });
  await assert.rejects(session.commitPreview(), /outside guard/);
  assert.equal(rollback, session.state); assert.equal(session.state.revision, 1);
  assert.equal(session.localPreview, null); assert.equal(session.pickingSuspended, false);
});

test('discarding an invalid candidate does not resume picking until the gesture ends', async () => {
  const session = new WorkbenchSession({ fetcher: async () => { throw new Error('unexpected request'); } });
  session.state = { ...state };
  session.previewPose({ amount: .5 }, { amount: .5 });
  session.cancelPreview({ keepPickingSuspended: true });
  assert.equal(session.localPreview, null);
  assert.equal(await session.pick({ target: 'handle' }), null);
  session.cancelPreview();
  assert.equal(session.pickingSuspended, false);
});

test('an older accepted response cannot clear a newer unvalidated preview', async () => {
  let resolve;
  const session = new WorkbenchSession({ fetcher: () => new Promise((done) => { resolve = done; }) });
  session.state = { ...state };
  session.previewPose({ amount: .2 }, { amount: .2 });
  const first = session.commitPreview();
  session.previewPose({ amount: .7 }, { amount: .7 });
  resolve(response({ revision: 2, state_binding_digest: 'pose-2', amount: .2 })); await first;
  assert.equal(session.localPreview.command.amount, .7);
  assert.equal(session.pickingSuspended, true);
});
