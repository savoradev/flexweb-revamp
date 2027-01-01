/**
 * BeamNG-style node grabber — pure picking / spring math (no THREE, no DOM),
 * so the exact code the controller uses is exercised headless in tests.
 *
 * The grabber never teleports a node: it applies a capped spring-damper
 * force toward the mouse target inside the 1000 Hz soft-body substep
 * (see SoftBodyCarPhysics.externalForceHook). The cage, beams and plastic
 * yield do the rest, so the bodywork follows as real soft-body deformation
 * and releasing the mouse simply removes the force.
 */

export interface GrabVec3 {
  x: number;
  y: number;
  z: number;
}

export interface GrabbableNode {
  id: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  fx: number;
  fy: number;
  fz: number;
}

/** Spring stiffness of the grabber tether (N/m). */
export const GRABBER_SPRING_K = 26_000;
/** Tether damping (N·s/m) — kills the oscillation a bare spring would ring with. */
export const GRABBER_DAMPING = 1_400;
/**
 * Hard force cap (N). 16 kN (headless-tuned) lifts a hood node ~24 cm and
 * pulls a fender ~39 cm with the parked-car grip holding the car, while
 * staying far below the force that would tear beams into sheets.
 */
export const GRABBER_MAX_FORCE_N = 16_000;
/** The mouse target may not stray further than this from the grab point (m). */
export const GRABBER_MAX_DRAG_M = 2.4;
/** Picking tolerance: node centre within this distance of the ray (m). */
export const GRABBER_PICK_RADIUS_M = 0.34;

export interface NodePick {
  nodeId: number;
  /** Distance along the ray to the closest approach (m). */
  rayDistM: number;
  /** Perpendicular distance from the ray to the node centre (m). */
  perpDistM: number;
}

/**
 * Pick the best node along a ray: among nodes within `pickRadiusM` of the
 * ray (and in front of the origin, within `maxRayDistM`), prefer the one
 * closest to the ray, breaking ties toward the camera. Preferring the
 * smallest perpendicular distance (not simply the nearest node) is what
 * makes hovering feel like it snaps to the node under the cursor even when
 * a nearer node sits at the edge of the tolerance.
 */
export function pickNodeAlongRay(
  nodes: readonly GrabbableNode[],
  origin: GrabVec3,
  dir: GrabVec3,
  maxRayDistM = 60,
  pickRadiusM = GRABBER_PICK_RADIUS_M
): NodePick | null {
  const dLen = Math.hypot(dir.x, dir.y, dir.z);
  if (dLen < 1e-9) return null;
  const dx = dir.x / dLen;
  const dy = dir.y / dLen;
  const dz = dir.z / dLen;
  let best: NodePick | null = null;
  let bestScore = Infinity;
  for (const n of nodes) {
    const ox = n.x - origin.x;
    const oy = n.y - origin.y;
    const oz = n.z - origin.z;
    const t = ox * dx + oy * dy + oz * dz;
    if (t < 0.1 || t > maxRayDistM) continue;
    const px = ox - dx * t;
    const py = oy - dy * t;
    const pz = oz - dz * t;
    const perp = Math.hypot(px, py, pz);
    if (perp > pickRadiusM) continue;
    // Score: perpendicular distance dominates, depth only breaks near-ties.
    const score = perp + t * 0.004;
    if (score < bestScore) {
      bestScore = score;
      best = { nodeId: n.id, rayDistM: t, perpDistM: perp };
    }
  }
  return best;
}

/**
 * Clamp a drag target to GRABBER_MAX_DRAG_M from where the grab started and
 * keep it above the ground, so a wild mouse fling cannot yank a node across
 * the map or under the floor.
 */
export function clampGrabTarget(
  target: GrabVec3,
  grabStart: GrabVec3,
  groundY = 0.06,
  maxDragM = GRABBER_MAX_DRAG_M
): GrabVec3 {
  let dx = target.x - grabStart.x;
  let dy = target.y - grabStart.y;
  let dz = target.z - grabStart.z;
  const len = Math.hypot(dx, dy, dz);
  if (len > maxDragM) {
    const s = maxDragM / len;
    dx *= s;
    dy *= s;
    dz *= s;
  }
  return {
    x: grabStart.x + dx,
    y: Math.max(groundY, grabStart.y + dy),
    z: grabStart.z + dz,
  };
}

/**
 * Capped spring-damper force pulling `node` toward `target`.
 * Returns the force vector (N); magnitude never exceeds GRABBER_MAX_FORCE_N.
 */
export function grabberSpringForce(
  node: GrabbableNode,
  target: GrabVec3,
  k = GRABBER_SPRING_K,
  damping = GRABBER_DAMPING,
  maxForceN = GRABBER_MAX_FORCE_N
): GrabVec3 {
  let fx = (target.x - node.x) * k - node.vx * damping;
  let fy = (target.y - node.y) * k - node.vy * damping;
  let fz = (target.z - node.z) * k - node.vz * damping;
  const mag = Math.hypot(fx, fy, fz);
  if (mag > maxForceN) {
    const s = maxForceN / mag;
    fx *= s;
    fy *= s;
    fz *= s;
  }
  return { x: fx, y: fy, z: fz };
}

/** Apply the grabber force to a node's accumulated force for this substep. */
export function applyGrabberForce(node: GrabbableNode, target: GrabVec3): number {
  const f = grabberSpringForce(node, target);
  node.fx += f.x;
  node.fy += f.y;
  node.fz += f.z;
  return Math.hypot(f.x, f.y, f.z);
}
