// Free camera during crash replay playback.
//
// Hugo's report: dragging the camera during a replay snapped straight
// back to the default framing, because the playback rewrote the chase /
// onboard camera from the recorded pose every frame and ignored the
// user's orbit input (the live loop respects it via
// userOrbitedDuringCrash, the replay step did not).
//
// Once the user grabs the camera during playback, these helpers take
// over from the default framing: the camera keeps the exact offset the
// user chose and simply follows the replayed car. No snap-back, no
// auto-recentering — the chosen angle/distance/pan persists for the
// whole playback until the user picks another camera preset.
//
// Pure math on plain {x,y,z} vectors (THREE.Vector3 satisfies the
// shape), mutating in place: zero allocation per frame.

export interface ReplayCamVec {
  x: number;
  y: number;
  z: number;
}

/** Car basis vectors, same field naming as SoftBodyCarPhysics.livePose. */
export interface ReplayCamBasis {
  rx: number;
  ry: number;
  rz: number;
  ux: number;
  uy: number;
  uz: number;
  fx: number;
  fy: number;
  fz: number;
}

/**
 * Chase / orbit follow: translate camera and orbit target by the
 * replayed car's movement only. The user's world-space viewing angle,
 * distance and pan offset are preserved exactly — the car rotates
 * under the camera during the crash, the viewpoint does not swing
 * back behind it.
 */
export function translateReplayOrbitCamera(
  camera: ReplayCamVec,
  target: ReplayCamVec,
  prevAnchor: ReplayCamVec,
  anchor: ReplayCamVec
): void {
  const dx = anchor.x - prevAnchor.x;
  const dy = anchor.y - prevAnchor.y;
  const dz = anchor.z - prevAnchor.z;
  camera.x += dx;
  camera.y = Math.max(0.35, camera.y + dy);
  camera.z += dz;
  target.x += dx;
  target.y += dy;
  target.z += dz;
}

function rigidFollowPoint(
  point: ReplayCamVec,
  prevAnchor: ReplayCamVec,
  prevBasis: ReplayCamBasis,
  anchor: ReplayCamVec,
  basis: ReplayCamBasis
): void {
  const ox = point.x - prevAnchor.x;
  const oy = point.y - prevAnchor.y;
  const oz = point.z - prevAnchor.z;
  // Offset in the car's previous local frame…
  const a = ox * prevBasis.rx + oy * prevBasis.ry + oz * prevBasis.rz;
  const b = ox * prevBasis.ux + oy * prevBasis.uy + oz * prevBasis.uz;
  const c = ox * prevBasis.fx + oy * prevBasis.fy + oz * prevBasis.fz;
  // …re-expressed in the car's current local frame.
  point.x = anchor.x + basis.rx * a + basis.ux * b + basis.fx * c;
  point.y = anchor.y + basis.ry * a + basis.uy * b + basis.fy * c;
  point.z = anchor.z + basis.rz * a + basis.uz * b + basis.fz * c;
}

/**
 * Cockpit / hood look-around follow: the eye point and look target are
 * carried rigidly with the replayed car (translation + rotation), so
 * the direction the user chose to look — left at the dashboard, back
 * over the shoulder, wherever — stays fixed relative to the cabin
 * while the car approaches, impacts and spins. The eye never lags
 * behind the car and never gets forced back to looking straight ahead.
 */
export function rigidReplayOnboardCamera(
  camera: ReplayCamVec,
  target: ReplayCamVec,
  prevAnchor: ReplayCamVec,
  prevBasis: ReplayCamBasis,
  anchor: ReplayCamVec,
  basis: ReplayCamBasis
): void {
  rigidFollowPoint(camera, prevAnchor, prevBasis, anchor, basis);
  rigidFollowPoint(target, prevAnchor, prevBasis, anchor, basis);
}
