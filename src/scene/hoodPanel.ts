/**
 * Raised-hood rigid blend (Hugo 2026-12-26).
 *
 * Diagnosis: the open angle was purely visual and additive — cage
 * displacement (alpha = 1, fully crushed) plus up*sin(theta)*lever -
 * fwd*(1-cos(theta))*lever. The ry rotation terms were missing and the
 * crushed cage was double-counted, so at 100 km/h the raised hood chord
 * collapsed from 1.60 m (rest) to ~0.68 m: a flat crumpled sheet standing
 * near-vertical, crown gone. A real raised hood keeps its length and its
 * rounded crown while lifting on the rear hinges.
 *
 * Fix: blend the cage displacement toward a rigid rotation of the rest
 * panel about the hinge line, keeping a fraction of the crush crumple
 * inside the rotated frame:
 *
 *   openBlend = smoothstep(0.05, 0.35, theta) * 0.92
 *   disp = mix(cageDisp,
 *              R_pose * (hinge + R(theta) * (rest - hinge + 0.25 * crushLocal))
 *                - rest,
 *              openBlend)
 *
 * where crushLocal is the cage displacement minus the rigid-body pose
 * displacement, expressed in the pose basis. Closed hood (theta = 0)
 * returns cageDisp untouched, so the 50/64 km/h folded-closed hood is
 * bit-identical.
 *
 * Conventions (verified in code): disp is a world-frame displacement
 * from the rest car position; the pose basis columns are right/up/fwd;
 * the rigid pose position of a rest point p is
 * origin + R_pose * (p - (0, 0.65, 0)).
 *
 * This TS helper is the CPU mirror (meshDeformer) and the testable
 * reference; jbeamGpuSkinning.ts carries the same formula in GLSL.
 */

export const HOOD_HINGE_Y = 0.94;
export const HOOD_HINGE_Z = 0.72;
export const HOOD_OPEN_BLEND_MAX = 0.92;
export const HOOD_CRUSH_KEEP = 0.25;
/** Rest-space point the pose origin corresponds to. */
export const POSE_ORIGIN_REST_Y = 0.65;

export interface HoodPose {
  /** World position of the pose origin. */
  ox: number;
  oy: number;
  oz: number;
  /** Orthonormal basis columns: right, up, fwd. */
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

export function hoodOpenBlend(theta: number): number {
  const t = Math.min(1, Math.max(0, (theta - 0.05) / 0.3));
  return t * t * (3 - 2 * t) * HOOD_OPEN_BLEND_MAX;
}

/**
 * Displacement for one hood vertex. Writes [dx, dy, dz] into `out`
 * (allocation-free for the CPU vertex loop) and returns it.
 */
export function hoodOpenDisplacement(
  restX: number,
  restY: number,
  restZ: number,
  cageDx: number,
  cageDy: number,
  cageDz: number,
  pose: HoodPose,
  theta: number,
  out: Float64Array
): Float64Array {
  const blend = hoodOpenBlend(theta);
  if (blend <= 0) {
    out[0] = cageDx;
    out[1] = cageDy;
    out[2] = cageDz;
    return out;
  }
  // Rigid-body position of the rest point under the live pose.
  const px = restX;
  const py = restY - POSE_ORIGIN_REST_Y;
  const pz = restZ;
  const rigidX = pose.ox + pose.rx * px + pose.ux * py + pose.fx * pz;
  const rigidY = pose.oy + pose.ry * px + pose.uy * py + pose.fy * pz;
  const rigidZ = pose.oz + pose.rz * px + pose.uz * py + pose.fz * pz;
  // Crush = cage position minus rigid position, in pose-local axes.
  const crushWx = restX + cageDx - rigidX;
  const crushWy = restY + cageDy - rigidY;
  const crushWz = restZ + cageDz - rigidZ;
  const crushLx = crushWx * pose.rx + crushWy * pose.ry + crushWz * pose.rz;
  const crushLy = crushWx * pose.ux + crushWy * pose.uy + crushWz * pose.uz;
  const crushLz = crushWx * pose.fx + crushWy * pose.fy + crushWz * pose.fz;
  // Rest offset from the hinge line + kept crumple, rotated by theta
  // about the hinge (front +z lifts toward +y; full ry terms included).
  const lx = restX + HOOD_CRUSH_KEEP * crushLx;
  const ly = restY - HOOD_HINGE_Y + HOOD_CRUSH_KEEP * crushLy;
  const lz = restZ - HOOD_HINGE_Z + HOOD_CRUSH_KEEP * crushLz;
  const cs = Math.cos(theta);
  const sn = Math.sin(theta);
  const rotY = ly * cs + lz * sn;
  const rotZ = -ly * sn + lz * cs;
  // Back to world: hinge point in pose-local rest coords, then pose.
  const qx = lx;
  const qy = HOOD_HINGE_Y + rotY - POSE_ORIGIN_REST_Y;
  const qz = HOOD_HINGE_Z + rotZ;
  const targetDx = pose.ox + pose.rx * qx + pose.ux * qy + pose.fx * qz - restX;
  const targetDy = pose.oy + pose.ry * qx + pose.uy * qy + pose.fy * qz - restY;
  const targetDz = pose.oz + pose.rz * qx + pose.uz * qy + pose.fz * qz - restZ;
  out[0] = cageDx + (targetDx - cageDx) * blend;
  out[1] = cageDy + (targetDy - cageDy) * blend;
  out[2] = cageDz + (targetDz - cageDz) * blend;
  return out;
}

/**
 * Hood hinge dynamics (Hugo 2026-12-31: "le capot monte mais c'est
 * toujours pas assez réaliste"). The manual hood used to be a plain
 * exponential damp toward the open angle: no latch pop, no weight,
 * no overshoot, no wind. This is a small torque model about the
 * rear hinge line:
 *  - gas-strut spring toward the target (open or closed),
 *  - gravity torque from the panel CG ahead of the hinges (the hood
 *    wants to fall shut, faster as it closes),
 *  - aerodynamic lift while driving: airflow under a raised hood
 *    pushes it up toward the windshield and makes it flutter,
 *    amplitude growing with speed^2,
 *  - latch/seat bounce when it slams shut, windshield stop bounce
 *    at the top (never through the glass).
 */
export interface HoodDynamicsState {
  angleRad: number;
  angVel: number;
}

export const HOOD_WINDSHIELD_STOP_RAD = 1.05;

export function stepHoodDynamics(
  state: HoodDynamicsState,
  dt: number,
  targetRad: number,
  speedMs: number,
  timeSec: number
): HoodDynamicsState {
  const h = Math.min(0.05, Math.max(0, dt));
  if (h <= 0) return state;
  const opening = targetRad > 0.1;
  // Struts are strong once past the latch, weak at the very start so
  // the initial pop is the latch spring, then the struts take over.
  const kSpring = opening ? 8 : 5;
  const cDamp = opening ? 3.7 : 1.7;
  const gravity = -2.6 * Math.sin(state.angleRad + 0.12);
  const aero =
    state.angleRad > 0.03
      ? Math.min(14, 0.006 * speedMs * speedMs) *
        Math.sin(Math.min(1.2, state.angleRad)) *
        (1 + 0.35 * Math.sin(timeSec * (7 + Math.min(9, speedMs * 0.22))))
      : 0;
  const strutPreload = opening ? 2.2 : 0;
  const acc =
    kSpring * (targetRad - state.angleRad) - cDamp * state.angVel + gravity + aero + strutPreload;
  state.angVel += acc * h;
  state.angleRad += state.angVel * h;
  if (state.angleRad <= 0) {
    state.angleRad = 0;
    // Slam onto the latch: small bounce, then seat.
    state.angVel = state.angVel < -0.45 ? -state.angVel * 0.16 : 0;
  } else if (state.angleRad >= HOOD_WINDSHIELD_STOP_RAD) {
    state.angleRad = HOOD_WINDSHIELD_STOP_RAD;
    state.angVel = state.angVel > 0.3 ? -state.angVel * 0.22 : Math.min(0, state.angVel);
  }
  return state;
}
