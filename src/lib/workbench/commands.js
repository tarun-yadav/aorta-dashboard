/** Set an absolute displacement only when it changes the accepted current pose.
 * The comparison tolerance covers floating-point serialization, not anatomy.
 * An unchanged pose must retain the existing endpoint for Amount replay.
 */
export async function setDisplacement(session, values) {
  if (!Array.isArray(values) || values.length !== 3 || !values.every(Number.isFinite)) {
    throw new Error('Displacement must contain three finite source-coordinate values');
  }
  const requested = [...values];
  if (session.mutationRunning) await session.mutationRunning;
  const current = session.state.handle.requested_translation ?? session.state.handle.translation;
  const scale = Math.max(1, Math.hypot(...current), Math.hypot(...requested));
  if (Math.hypot(...requested.map((value, i) => value - current[i])) <= 1e-12 * scale) {
    return { changed: false, message: 'Already at this displacement' };
  }
  await session.deform({ handle_translation: requested });
  return { changed: true, message: 'Displacement set from original' };
}

/** Return to the original geometry without replacing the retained edit field. */
export function originalGeometryCommand() { return { amount: 0 }; }

export function isPartialRotation(state) {
  return Boolean(state && state.amount > 0 && state.amount < 1 && state.handle.endpoint_rotation_degrees?.some(Boolean));
}

/** Clip the requested displacement segment, retaining its chosen axis. */
export function clampHandleDrag(start, requested, maximum) {
  if (Math.hypot(...requested) <= maximum) return { limited: false, translation: [...requested] };
  const delta = requested.map((value, i) => value - start[i]);
  const a = delta.reduce((sum, value) => sum + value * value, 0);
  if (a === 0) return { limited: true, translation: [...start] };
  const b = 2 * delta.reduce((sum, value, i) => sum + value * start[i], 0);
  const c = Math.min(0, start.reduce((sum, value) => sum + value * value, 0) - maximum * maximum);
  const root = Math.sqrt(Math.max(0, b * b - 4 * a * c));
  const fraction = Math.max(0, Math.min(1, b >= 0 ? (b + root === 0 ? 0 : -2 * c / (b + root)) : (-b + root) / (2 * a)));
  return { limited: true, translation: start.map((value, i) => value + fraction * delta[i]) };
}
