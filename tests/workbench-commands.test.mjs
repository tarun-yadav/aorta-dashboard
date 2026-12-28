import test from 'node:test';
import assert from 'node:assert/strict';
import { setDisplacement, originalGeometryCommand } from '../src/lib/workbench/commands.js';

test('unchanged current displacement does not replace the retained replay endpoint at amount zero or a partial amount', async () => {
  for (const amount of [0, .56]) {
    const endpoint = [.3, .2, 1.1];
    const current = endpoint.map((v) => v * amount);
    let calls = 0;
    const session = { state: { amount, handle: { translation: current }, endpoint },
      deform: async () => { calls++; } };
    const result = await setDisplacement(session, [...current]);
    assert.equal(calls, 0);
    assert.equal(result.changed, false);
    assert.equal(result.message, 'Already at this displacement');
    assert.equal(session.state.endpoint, endpoint);
    assert.equal(session.state.amount, amount);
  }
});

test('a changed vector sets absolute displacement; showing original retains the edit path', async () => {
  const calls = [];
  const session = { state: { handle: { translation: [.1, 0, .3] } }, deform: async (command) => { calls.push(command); } };
  const result = await setDisplacement(session, [.2, 0, .5]);
  assert.equal(result.changed, true);
  assert.deepEqual(calls, [{ handle_translation: [.2, 0, .5] }]);
  assert.deepEqual(originalGeometryCommand(), { amount: 0 });
});

test('unchanged comparison waits for an already pending geometry update', async () => {
  let resolve;
  const session = { state: { handle: { translation: [0, 0, 0] } },
    mutationRunning: new Promise((done) => { resolve = done; }),
    deform: async () => { throw new Error('Current displacement must not be reapplied'); } };
  const pending = setDisplacement(session, [.2, 0, .5]);
  session.state.handle.translation = [.2, 0, .5]; resolve();
  assert.equal((await pending).changed, false);
});
