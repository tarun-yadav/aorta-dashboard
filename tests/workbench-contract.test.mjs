import test from 'node:test';
import assert from 'node:assert/strict';
import { acceptSample, updateInspection, pointerRay, mergeSnapshot, WorkbenchSession } from '../src/lib/workbench/protocol.js';

const sample = (id = 0, revision = 1) => ({ revision, state_binding_digest: `state-${revision}`,
  address: { native_face_index: id, native_barycentric: [.2, .3, .5], source_binding_digest: 'source-a' },
  physical_point: [1, 2, 3], spherical_point: [0, 0, 1], movement: .2 });
const state = { revision: 1, state_binding_digest: 'state-1', source_binding_digest: 'source-a' };

test('hover preview cannot overwrite a latched material selection', () => {
  let inspection = updateInspection({ hover: null, selected: null }, 'select', sample(7));
  inspection = updateInspection(inspection, 'hover', sample(3));
  assert.equal(inspection.selected.address.native_face_index, 7);
  assert.equal(inspection.hover.address.native_face_index, 3);
  inspection = updateInspection(inspection, 'hover', null);
  assert.equal(inspection.hover, null);
  assert.equal(inspection.selected.address.native_face_index, 7);
});

test('stale revisions and mismatched source/state bindings are rejected', () => {
  assert.equal(acceptSample(sample(), state), true);
  assert.equal(acceptSample(sample(0, 2), state), false);
  assert.equal(acceptSample({ ...sample(), state_binding_digest: 'other' }, state), false);
  assert.equal(acceptSample({ ...sample(), address: { ...sample().address, source_binding_digest: 'other' } }, state), false);
});

test('pointer ray payload preserves double precision and canonical workbench pane', () => {
  const origin = [1.123456789012345, -2., 3.];
  const ray = pointerRay('native', origin, [0, 0, -1], state.revision);
  assert.deepEqual(ray, { pane: 'native', ray_origin: origin, ray_direction: [0, 0, -1], revision: 1 });
  assert.notEqual(ray.ray_origin, origin);
  assert.throws(() => pointerRay('overlay', origin, [0, 0, -1], 1));
  assert.throws(() => pointerRay('sphere', origin, [0, 0, 0], 1));
});

test('response patches preserve immutable mesh and map arrays', () => {
  const base = { ...state, faces: [[0, 1, 2]], sphere_reference: [[0, 0, 1]],
    fields: { movement: [0] }, amount: 0 };
  const merged = mergeSnapshot(base, { revision: 2, state_binding_digest: 'state-2', amount: .5, fields: { movement: [.2] } });
  assert.equal(merged.faces, base.faces);
  assert.equal(merged.sphere_reference, base.sphere_reference);
  assert.deepEqual(merged.fields.movement, [.2]);
});

const response = (body) => ({ ok: true, json: async () => body });
const tick = () => new Promise((resolve) => setImmediate(resolve));
const staleRevision = () => ({ ok: false, status: 409,
  json: async () => ({ error: 'stale or invalid state revision' }) });

test('one click recovers after a server restart that preserved the displayed wall', async () => {
  const restarted = { ...state, revision: 2, amount: 1, pressure_available: true };
  const requests = [];
  const session = new WorkbenchSession({ fetcher: async (_url, { body }) => {
    const request = body && JSON.parse(body);
    requests.push(request?.revision ?? 'state');
    if (!request) return response(restarted);
    if (request.revision !== 2) return staleRevision();
    return response({ ...sample(7, 2), state_binding_digest: restarted.state_binding_digest });
  } });
  session.state = { ...state, amount: 1 };
  const result = await session.pick(pointerRay('native', [0, 0, 3], [0, 0, -1], 1));
  assert.deepEqual(requests, [1, 'state', 2]);
  assert.equal(result.address.native_face_index, 7);
  assert.equal(session.state.pressure_available, true);
});

test('a pick made on a different displayed pose refreshes without silently recasting the ray', async () => {
  const restarted = { ...state, revision: 2, amount: .5 };
  let rayRequests = 0;
  const session = new WorkbenchSession({ fetcher: async (_url, { body }) => {
    if (!body) return response(restarted);
    const request = JSON.parse(body);
    if (request.ray_origin) rayRequests++;
    if (request.revision !== 2) return staleRevision();
    return response({ ...sample(request.address?.native_face_index ?? 8, 2), state_binding_digest: restarted.state_binding_digest });
  } });
  session.state = { ...state, amount: 1 };
  session.inspection.selected = sample(7);
  const ray = pointerRay('native', [0, 0, 3], [0, 0, -1], 1);
  await assert.rejects(session.pick(ray), /stale or invalid state revision/);
  assert.equal(rayRequests, 1);
  assert.equal(session.state.amount, .5);
  assert.equal(session.inspection.selected.revision, 2);
  assert.equal(session.inspection.selected.address.native_face_index, 7);
  assert.equal((await session.pick(ray)).address.native_face_index, 8);
});

test('a stale edit refreshes the accepted pose without resubmitting the edit', async () => {
  const requests = [];
  const session = new WorkbenchSession({ fetcher: async (_url, { body }) => {
    requests.push(body ? JSON.parse(body) : 'state');
    return body ? staleRevision() : response({ ...state, revision: 2, amount: .75 });
  } });
  session.state = { ...state, amount: 1 };
  await assert.rejects(session.deform({ handle_translation: [1, 0, 0] }), /stale or invalid state revision/);
  assert.equal(session.state.amount, .75);
  assert.deepEqual(requests, [{ handle_translation: [1, 0, 0], revision: 1 }, 'state']);
});

test('a delayed edit reply cannot replace a newer snapshot already shown', async () => {
  let finishEdit;
  const session = new WorkbenchSession({ fetcher: async (url) => {
    if (url.endsWith('/deform')) return new Promise((resolve) => { finishEdit = resolve; });
    return response({ ...state, revision: 3, amount: .75 });
  } });
  session.state = { ...state, amount: 1 };
  const edit = session.deform({ amount: .5 });
  await session.refresh();
  finishEdit(response({ ...state, revision: 2, amount: .5 }));
  await assert.rejects(edit, /newer edit/);
  assert.equal(session.state.revision, 3);
  assert.equal(session.state.amount, .75);
});

test('out-of-order and old-revision pick replies cannot replace current selection', async () => {
  const requests = [];
  const session = new WorkbenchSession({ fetcher: () => new Promise((resolve) => requests.push(resolve)) });
  session.state = { ...state };
  const first = session.pick({ target: 'handle' });
  const second = session.pick({ target: 'handle' });
  requests[1](response(sample(2))); await second;
  requests[0](response(sample(1))); await first;
  assert.equal(session.inspection.selected.address.native_face_index, 2);
  const oldRevision = session.pick({ target: 'handle' });
  session.state = { ...state, revision: 2, state_binding_digest: 'state-2' };
  requests[2](response(sample(3))); await oldRevision;
  assert.equal(session.inspection.selected.address.native_face_index, 2);
});

test('deformation queued during selection refresh is not lost', async () => {
  let resolveRefresh;
  let deformationCount = 0;
  const session = new WorkbenchSession({ fetcher: async (url, options) => {
    const body = JSON.parse(options.body);
    if (url.endsWith('/deform')) {
      deformationCount += 1;
      return response({ revision: body.revision + 1, state_binding_digest: `state-${body.revision + 1}`, amount: body.amount });
    }
    if (!resolveRefresh) return new Promise((resolve) => { resolveRefresh = resolve; });
    return response(sample(7, body.revision));
  } });
  session.state = { ...state, amount: 0 };
  session.inspection.selected = sample(7);
  const first = session.deform({ amount: .5 });
  await tick();
  const second = session.deform({ amount: 1 });
  resolveRefresh(response(sample(7, 2)));
  await Promise.all([first, second]);
  assert.equal(deformationCount, 2);
  assert.equal(session.state.amount, 1);
  assert.equal(session.inspection.selected.revision, 3);
});

test('query receipt retains only twenty snapshots and keeps display metadata out of the API', async () => {
  const requests = [];
  let receipt;
  const session = new WorkbenchSession({ fetcher: async (_url, options) => {
    requests.push(JSON.parse(options.body)); return response(sample());
  }, onTrace: (value) => { receipt = value; } });
  session.state = { ...state };
  for (let i = 0; i < 25; i++) await session.pick({ target: 'handle' }, 'select', undefined,
    { pointer_canvas_css: [i, 20], camera_world_matrix: [1, 0, 0, 0] });
  assert.equal(receipt.queries.length, 20);
  assert.equal(receipt.queries[0].display.pointer_canvas_css[0], 5);
  assert.equal(receipt.queries.at(-1).disposition, 'accepted');
  assert.ok(requests.every((body) => JSON.stringify(body) === JSON.stringify({ target: 'handle', revision: 1 })));
});

test('focus waits for a pending selection instead of returning the old material point', async () => {
  let resolve;
  const session = new WorkbenchSession({ fetcher: () => new Promise((done) => { resolve = done; }) });
  session.state = { ...state };
  session.inspection.selected = sample(1);
  const pick = session.pick({ target: 'handle' }, 'select');
  let settled = false;
  const focus = session.waitForInspection().then((value) => { settled = true; return value; });
  await tick();
  assert.equal(settled, false);
  resolve(response(sample(7)));
  await pick;
  assert.equal((await focus).address.native_face_index, 7);
});

test('off-surface ray 404 is a hover miss, preserves selection and does not report application failure', async () => {
  const errors = [];
  const session = new WorkbenchSession({ fetcher: async () => ({ ok: false, status: 404,
    json: async () => ({ error: 'ray misses the current native wall' }) }), onError: (error) => errors.push(error) });
  session.state = { ...state };
  session.inspection = { selected: sample(7), hover: sample(2) };
  session.hover(pointerRay('native', [0, 0, 3], [0, 0, -1], 1));
  await tick();
  assert.equal(session.inspection.hover, null);
  assert.equal(session.inspection.selected.address.native_face_index, 7);
  assert.equal(errors.length, 0);
});

test('older ray miss cannot clear the newer queued hover preview', async () => {
  let resolveFirst;
  let count = 0;
  const session = new WorkbenchSession({ fetcher: async () => {
    if (++count === 1) return new Promise((resolve) => { resolveFirst = resolve; });
    return response(sample(3));
  } });
  session.state = { ...state };
  session.inspection = { selected: sample(7), hover: sample(2) };
  const ray = pointerRay('native', [0, 0, 3], [0, 0, -1], 1);
  session.hover(ray); session.hover(ray);
  resolveFirst({ ok: false, status: 404, json: async () => ({ error: 'ray misses the current native wall' }) });
  await tick();
  assert.equal(count, 2);
  assert.equal(session.inspection.hover.address.native_face_index, 3);
  assert.equal(session.inspection.selected.address.native_face_index, 7);
});

test('a delayed click miss cannot erase a newer hover, and address errors remain errors', async () => {
  let resolveClick;
  let count = 0;
  const session = new WorkbenchSession({ fetcher: async () => {
    if (++count === 1) return new Promise((resolve) => { resolveClick = resolve; });
    return response(sample(3));
  } });
  session.state = { ...state };
  session.inspection.selected = sample(7);
  const ray = pointerRay('native', [0, 0, 3], [0, 0, -1], 1);
  const click = session.pick(ray, 'select');
  session.hover(ray); await tick();
  resolveClick({ ok: false, status: 404, json: async () => ({ error: 'ray misses the current native wall' }) });
  await click;
  assert.equal(session.inspection.hover.address.native_face_index, 3);
  assert.equal(session.inspection.selected.address.native_face_index, 7);
  session.fetcher = async () => ({ ok: false, status: 404, json: async () => ({ error: 'invalid material address' }) });
  await assert.rejects(session.pick({ address: sample().address }, 'select'), /invalid material address/);
});
