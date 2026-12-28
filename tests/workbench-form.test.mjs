import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('translation form accepts exact finite gizmo results without a decimal step lattice', async () => {
  const html = await readFile(new URL('../workbench.html', import.meta.url), 'utf8');
  const form = html.match(/<form id="translation-form">([\s\S]*?)<\/form>/)?.[1];
  assert.ok(form, 'Translation form must remain available');
  const inputs = [...form.matchAll(/<input\b[^>]*>/g)].map(([tag]) => tag);
  assert.equal(inputs.length, 3);
  for (const [axis, tag] of ['x', 'y', 'z'].map((axis, i) => [axis, inputs[i]])) {
    assert.match(tag, new RegExp(`name="${axis}"`));
    assert.match(tag, /type="number"/);
    assert.match(tag, /\brequired\b/);
    assert.match(tag, /step="any"/, `Exact ${axis} displacement must not be restricted to multiples of 0.1`);
  }
  // This accepted gizmo result triggered the browser's old step-mismatch popup.
  const displacement = 0.49834288524493786;
  assert.ok(Number.isFinite(displacement));
  assert.ok(Math.abs(displacement / .1 - Math.round(displacement / .1)) > 1e-6);
});
