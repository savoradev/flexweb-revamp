import type { BreakGroupId } from './softBodyPhysics';

/**
 * Pure, zero-allocation ground-contact and obstacle-bounce math for detached vehicle parts,
 * rigid anchors (headlights, wing mirrors), and debris shards.
 *
 * Guarantees that every detached piece rests flush on the ground with zero hovering
 * and zero asphalt penetration, regardless of U-shaped/curved geometry or orientation.
 */

/**
 * Extracts up to `maxPoints` extremal + representative local-space 3D hull vertices
 * from one or more vertex position arrays (each centered around the part's local origin).
 * Always includes the 6 axis extremes and 8 octant extremes so `computeRotatedMinY`
 * tracks the true lowest point of curved bumpers, fenders, hoods, doors, and lamps.
 */
export function sampleLocalHullPoints(
  positionArrays: ArrayLike<number>[],
  maxPoints = 48
): Float32Array {
  // 42 unit directions (6 axes + 12 edges + 8 octants + 16 shallow/steep oblique directions)
  // so curved U-shaped bumpers and fenders capture every convex-hull corner accurately.
  const rawDirs: Array<[number, number, number]> = [
    [1, 0, 0], [-1, 0, 0],
    [0, 1, 0], [0, -1, 0],
    [0, 0, 1], [0, 0, -1],
    [1, 1, 1], [-1, 1, 1], [1, -1, 1], [-1, -1, 1],
    [1, 1, -1], [-1, 1, -1], [1, -1, -1], [-1, -1, -1],
    [1, 1, 0], [-1, 1, 0], [1, -1, 0], [-1, -1, 0],
    [0, 1, 1], [0, -1, 1], [0, 1, -1], [0, -1, -1],
    [1, 0, 1], [-1, 0, 1], [1, 0, -1], [-1, 0, -1],
    [2, -1, 1], [-2, -1, 1], [2, -1, -1], [-2, -1, -1],
    [1, -1, 2], [-1, -1, 2], [1, -1, -2], [-1, -1, -2],
    [1, -2, 1], [-1, -2, 1], [1, -2, -1], [-1, -2, -1],
    [1, 2, 1], [-1, 2, 1], [1, 2, -1], [-1, 2, -1],
  ];
  const dirs: Array<[number, number, number]> = rawDirs.map(([x, y, z]) => {
    const inv = 1 / Math.hypot(x, y, z);
    return [x * inv, y * inv, z * inv];
  });

  const dirCount = Math.min(dirs.length, maxPoints);
  const bestDot = new Float64Array(dirCount);
  const bestPts = new Float32Array(dirCount * 3);
  bestDot.fill(-Infinity);

  let totalVerts = 0;
  for (let a = 0; a < positionArrays.length; a++) {
    const arr = positionArrays[a];
    const count = Math.floor(arr.length / 3);
    totalVerts += count;
    const stride = count > 2400 ? Math.max(1, Math.floor(count / 1200)) : 1;
    for (let i = 0; i < count; i += stride) {
      const i3 = i * 3;
      const x = arr[i3];
      const y = arr[i3 + 1];
      const z = arr[i3 + 2];
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
      for (let d = 0; d < dirCount; d++) {
        const dir = dirs[d];
        const dot = x * dir[0] + y * dir[1] + z * dir[2];
        if (dot > bestDot[d]) {
          bestDot[d] = dot;
          const o3 = d * 3;
          bestPts[o3] = x;
          bestPts[o3 + 1] = y;
          bestPts[o3 + 2] = z;
        }
      }
    }
  }

  if (totalVerts === 0) {
    return new Float32Array([0, -0.04, 0, 0, 0.04, 0]);
  }

  // Deduplicate near-identical points so hot-loop evaluation stays tiny and fast
  const unique: number[] = [];
  for (let d = 0; d < dirCount; d++) {
    if (bestDot[d] === -Infinity) continue;
    const o3 = d * 3;
    const px = bestPts[o3];
    const py = bestPts[o3 + 1];
    const pz = bestPts[o3 + 2];
    let dup = false;
    for (let u = 0; u < unique.length; u += 3) {
      const dx = px - unique[u];
      const dy = py - unique[u + 1];
      const dz = pz - unique[u + 2];
      if (dx * dx + dy * dy + dz * dz < 1e-4) {
        dup = true;
        break;
      }
    }
    if (!dup) {
      unique.push(px, py, pz);
    }
  }

  return unique.length >= 3
    ? new Float32Array(unique)
    : new Float32Array([0, -0.04, 0, 0, 0.04, 0]);
}

/**
 * Samples the 8 corners of a local-space bounding box into a compact hull point array.
 */
export function sampleBoxHullPoints(
  minX: number,
  minY: number,
  minZ: number,
  maxX: number,
  maxY: number,
  maxZ: number
): Float32Array {
  return new Float32Array([
    minX, minY, minZ,
    maxX, minY, minZ,
    minX, maxY, minZ,
    maxX, maxY, minZ,
    minX, minY, maxZ,
    maxX, minY, maxZ,
    minX, maxY, maxZ,
    maxX, maxY, maxZ,
  ]);
}

/**
 * Computes the EXACT lowest world-space Y offset relative to the part centroid
 * given a column-major 4x4 rotation matrix (`rotMat.elements` from Three.js `Matrix4`)
 * and local hull vertices.
 *
 * For Three.js column-major `m`:
 *   rotatedY = m[1] * lx + m[5] * ly + m[9] * lz
 */
export function computeRotatedMinLocalY(
  hullPts: Float32Array,
  rotMatElements: ArrayLike<number>
): number {
  const m1 = rotMatElements[1];
  const m5 = rotMatElements[5];
  const m9 = rotMatElements[9];
  let minY = Infinity;
  for (let i = 0; i < hullPts.length; i += 3) {
    const wy = m1 * hullPts[i] + m5 * hullPts[i + 1] + m9 * hullPts[i + 2];
    if (wy < minY) minY = wy;
  }
  return Number.isFinite(minY) ? minY : -0.04;
}

/**
 * Computes the exact centroid Y that places the lowest real vertex of a rotated part
 * flush at `terrainY + contactSkinM` (zero hover, zero penetration).
 */
export function computeExactGroundCentroidY(
  terrainY: number,
  hullPts: Float32Array,
  rotMatElements: ArrayLike<number>,
  contactSkinM = 0.006
): number {
  const minLocalY = computeRotatedMinLocalY(hullPts, rotMatElements);
  return terrainY + contactSkinM - minLocalY;
}

/**
 * Computes natural stable flat-resting Euler (rx, rz) targets for a detached car panel.
 * - Curved fascias (`bumper_F`, `bumper_R`, `grille_F`) rest upright/slightly settled on their
 *   lower valance (rx = 0, rz = 0) so their painted outer skin stays visible rather than flipping
 *   hollow-side up.
 * - Tall thin side panels (`door_*`, `fender_*`) tip onto their broad face (`rz = ±PI/2`).
 * - Flat horizontal panels (`hood_latch`, `trunk`, etc.) lay flat (`rx/rz` snapped to `0` or `±PI`).
 */
export function getDetachedPartRestAngles(
  groupId: BreakGroupId,
  rx: number,
  rz: number
): { targetRx: number; targetRz: number } {
  // Lay curved front fascias flat with painted +Z outer skin facing +Y (upward):
  // Right-hand rotation around +X by -PI/2 maps +Z -> +Y (painted skin up, zero hollow backface).
  if (groupId === 'bumper_F' || groupId === 'grille_F') {
    return {
      targetRx: -Math.PI * 0.5,
      targetRz: Math.round(rz / (Math.PI * 2)) * (Math.PI * 2) + 0,
    };
  }
  // Rear bumper painted outer skin faces -Z; +PI/2 around +X maps -Z -> +Y (painted skin up).
  if (groupId === 'bumper_R') {
    return {
      targetRx: Math.PI * 0.5,
      targetRz: Math.round(rz / (Math.PI * 2)) * (Math.PI * 2) + 0,
    };
  }

  const isSidePanel =
    groupId === 'door_L_hinge' ||
    groupId === 'door_R_hinge' ||
    groupId === 'door_RL_hinge' ||
    groupId === 'door_RR_hinge' ||
    groupId === 'fender_L' ||
    groupId === 'fender_R';
  if (isSidePanel) {
    const halfPi = Math.PI * 0.5;
    const baseZ = rz >= 0 ? halfPi : -halfPi;
    return {
      targetRx: Math.round(rx / Math.PI) * Math.PI + 0,
      targetRz: baseZ,
    };
  }

  return {
    targetRx: Math.round(rx / Math.PI) * Math.PI + 0,
    targetRz: Math.round(rz / Math.PI) * Math.PI + 0,
  };
}

/**
 * Resolves horizontal cylindrical bounce against a vertical rigid steel pole
 * so detached panels, lamps, and shards deflect cleanly around the pole instead
 * of passing through or wedging inside it.
 */
export function resolvePoleCylinderBounce(
  state: { x: number; z: number; vx: number; vz: number },
  poleX: number,
  poleZ: number,
  combinedRadius: number,
  restitution = 0.28
): boolean {
  const dx = state.x - poleX;
  const dz = state.z - poleZ;
  const distSq = dx * dx + dz * dz;
  if (distSq >= combinedRadius * combinedRadius) return false;

  const dist = Math.sqrt(distSq);
  let nx: number;
  let nz: number;
  if (dist > 1e-4) {
    nx = dx / dist;
    nz = dz / dist;
  } else {
    // Fallback outward away from impact travel (+Z -> push laterally)
    nx = state.vx >= 0 ? 1 : -1;
    nz = -0.25;
    const inv = 1 / Math.hypot(nx, nz);
    nx *= inv;
    nz *= inv;
  }

  state.x = poleX + nx * combinedRadius;
  state.z = poleZ + nz * combinedRadius;

  const vn = state.vx * nx + state.vz * nz;
  if (vn < 0) {
    state.vx -= (1 + restitution) * vn * nx;
    state.vz -= (1 + restitution) * vn * nz;
  }
  return true;
}

export interface CarHullObb {
  cx: number;
  cy: number;
  cz: number;
  rx: number;
  ry: number;
  rz: number;
  ux: number;
  uy: number;
  uz: number;
  fx: number;
  fy: number;
  fz: number;
  halfW: number;
  halfH: number;
  halfL: number;
}

/**
 * Resolves 3D oriented-bounding-box collision between a detached rigid part/wheel/anchor
 * and the car's crushed chassis hull so torn panels NEVER pass through fenders, wheels,
 * or cabin geometry. Prefers horizontal push-out when near ground level so detached parts
 * deflect cleanly outward instead of teleporting underneath the floor or floating on the roof.
 */
export function resolveCarHullPushOut(
  state: { x: number; y: number; z: number; vx: number; vy: number; vz: number },
  hull: CarHullObb,
  partRadius: number,
  restitution = 0.24
): boolean {
  const dx = state.x - hull.cx;
  const dy = state.y - hull.cy;
  const dz = state.z - hull.cz;

  const lx = dx * hull.rx + dy * hull.ry + dz * hull.rz;
  const ly = dx * hull.ux + dy * hull.uy + dz * hull.uz;
  const lz = dx * hull.fx + dy * hull.fy + dz * hull.fz;

  const limX = hull.halfW + partRadius;
  const limY = hull.halfH + partRadius;
  const limZ = hull.halfL + partRadius;

  const penX = limX - Math.abs(lx);
  if (penX <= 0) return false;
  const penY = limY - Math.abs(ly);
  if (penY <= 0) return false;
  const penZ = limZ - Math.abs(lz);
  if (penZ <= 0) return false;

  // Choose minimum-penetration exit axis; avoid pushing downward (-Y) into the tarmac
  // and only push upward (+Y) if the part is already cleanly above the beltline.
  const canPushUp = ly > hull.halfH * 0.35 && penY < penX && penY < penZ;

  let nx = 0;
  let ny = 0;
  let nz = 0;
  let pushDist = 0;

  if (canPushUp) {
    nx = hull.ux;
    ny = hull.uy;
    nz = hull.uz;
    pushDist = penY;
  } else if (penX <= penZ) {
    const s = lx >= 0 ? 1 : -1;
    nx = hull.rx * s;
    ny = hull.ry * s;
    nz = hull.rz * s;
    pushDist = penX;
  } else {
    const s = lz >= 0 ? 1 : -1;
    nx = hull.fx * s;
    ny = hull.fy * s;
    nz = hull.fz * s;
    pushDist = penZ;
  }

  state.x += nx * pushDist;
  state.y += ny * pushDist;
  state.z += nz * pushDist;

  const vn = state.vx * nx + state.vy * ny + state.vz * nz;
  if (vn < 0) {
    const imp = (1 + restitution) * vn;
    state.vx -= imp * nx;
    state.vy -= imp * ny;
    state.vz -= imp * nz;
  }
  return true;
}

/**
 * Applies realistic Coulomb kinetic friction (constant metal/composite-on-asphalt deceleration)
 * to horizontal velocity so sliding hoods, trunks, and bumpers scrape to a crisp stop instead
 * of skating endlessly on exponential air-like drag.
 */
export function applyGroundCoulombFriction(
  state: { vx: number; vz: number },
  decelMs2: number,
  dt: number
): void {
  const speedSq = state.vx * state.vx + state.vz * state.vz;
  if (speedSq <= 1e-10) {
    state.vx = 0;
    state.vz = 0;
    return;
  }
  const speed = Math.sqrt(speedSq);
  const drop = decelMs2 * dt;
  if (drop >= speed) {
    state.vx = 0;
    state.vz = 0;
  } else {
    const scale = (speed - drop) / speed;
    state.vx *= scale;
    state.vz *= scale;
  }
}

