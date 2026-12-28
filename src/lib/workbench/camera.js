import { MathUtils, Quaternion, Vector3 } from 'three';

export const GLOBE_MIN_DISTANCE = 1.02;

/** Display clipping only; distances use each pane's unchanged source axes. */
export function displayClipPlanes(radius, targetDistance) {
  if (!(radius > 0) || !(targetDistance > 0) || !Number.isFinite(radius + targetDistance)) {
    throw new Error('Invalid display camera extent');
  }
  return { near: Math.max(Math.min(radius * .01, targetDistance * .01), radius * 1e-7),
    far: targetDistance + 2.5 * radius };
}

/** Pan the wall to a material point, or turn the globe about its center. */
export function focusTransition(camera, target, point, { globe = false, distance } = {}) {
  const startTarget = target.clone();
  const endTarget = globe ? new Vector3() : point.clone();
  const startEye = camera.position.clone();
  if (!globe) startEye.sub(target);
  const startDistance = startEye.length();
  const endDistance = globe ? Math.max(GLOBE_MIN_DISTANCE, startDistance) : (distance ?? startDistance);
  const startOrientation = camera.quaternion.clone();
  const endOrientation = startOrientation.clone();
  if (globe) {
    // Follow an arc outside the globe even if the current view has been panned.
    const radial = startEye.normalize();
    const outward = new Vector3(0, 0, 1).applyQuaternion(startOrientation);
    startOrientation.premultiply(new Quaternion().setFromUnitVectors(outward, radial));
    endOrientation.copy(startOrientation).premultiply(new Quaternion().setFromUnitVectors(radial, point.clone().normalize()));
  }
  const orientation = new Quaternion();
  return (fraction) => {
    target.lerpVectors(startTarget, endTarget, fraction);
    orientation.slerpQuaternions(startOrientation, endOrientation, fraction);
    camera.position.set(0, 0, MathUtils.lerp(startDistance, endDistance, fraction)).applyQuaternion(orientation);
    if (!globe) camera.position.add(target);
    camera.up.set(0, 1, 0).applyQuaternion(orientation);
    camera.lookAt(target);
    camera.updateMatrixWorld();
  };
}
