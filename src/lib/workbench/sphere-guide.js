import { SphereGeometry, WireframeGeometry, Sphere, Vector3, LineSegments, LineBasicMaterial } from 'three';

/** Complete the whole-sphere view below the mapped wall's equatorial rim. */
export function makeSphereGuide() {
  // The retained wall occupies the z-positive hemisphere. Keep the guide off
  // that half so the wire chords cannot show through the field colors.
  const round = new SphereGeometry(1, 32, 8, 0, 2 * Math.PI, Math.PI / 2, Math.PI / 2);
  round.rotateX(Math.PI / 2);
  const wire = new WireframeGeometry(round);
  round.dispose();
  wire.boundingSphere = new Sphere(new Vector3(), 1);
  const guide = new LineSegments(wire, new LineBasicMaterial({ color: '#8190a8',
    transparent: true, opacity: .25, depthWrite: false }));
  guide.userData.contextOnly = true;
  guide.raycast = () => {}; // The context has no physical/material addresses.
  return guide;
}
