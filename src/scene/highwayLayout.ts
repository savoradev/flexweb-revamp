/**
 * Endless Divided Highway Layout & Exact Guardrail Colliders
 *
 * Pure TypeScript (zero DOM/Three.js dependencies) shared by `buildHighway.ts`,
 * `trafficAI.ts`, `softBodyPhysics.ts`, and headless unit tests.
 *
 * Coordinate convention (matches vehicle chassis facing +Z):
 *  - Forward travel direction = +Z
 *  - Driver-RIGHT = -X, Driver-LEFT = +X
 *  - Northbound (+Z, 4 lanes): x in [-16.75, -1.55] (right side of concrete Jersey median)
 *  - Central Concrete Jersey Median: x in [-1.15, +1.15], height 1.08 m
 *  - Southbound oncoming (-Z, 2 lanes): x in [+1.55, +9.15] (left side of median)
 *  - Outer Steel W-Beam Guardrails at x = -19.8 (right) and x = +12.0 (left)
 *  - Endless Z extent: modular 120 m chunks recycle seamlessly around player Z forever.
 */

export const HIGHWAY_SPEC = {
  /** Lane width in meters (authentic interstate standard) */
  laneWidth: 3.8,
  /** 4 Northbound (+Z) lane center X coordinates ordered from fast inner (left) to slow outer (right) */
  northboundLaneXs: [-3.45, -7.25, -11.05, -14.85] as readonly number[],
  /** 2 Southbound (-Z, oncoming across Jersey median) lane center X coordinates */
  southboundLaneXs: [3.45, 7.25] as readonly number[],
  /** Central concrete Jersey median half-width (m) */
  medianHalfWidth: 1.15,
  /** Central concrete Jersey median height (m) */
  medianHeight: 1.08,
  /** Outer steel guardrail X positions (playable roadway corridor limits) */
  rightGuardrailX: -19.8,
  leftGuardrailX: 12.0,
  /** Outer guardrail collision height (m) */
  guardrailHeight: 0.95,
  /** Paved roadbed outer edges (includes emergency shoulders) */
  asphaltMinX: -20.2,
  asphaltMaxX: 12.4,
  /** Endless modular chunk length (m) and active chunk pool size */
  chunkLength: 120,
  chunkCount: 7,
  /** Default player spawn: Northbound Lane 1 (mid-fast lane), facing +Z */
  spawnX: -7.25,
  spawnZ: 0,
  /** Natural speed targets per northbound lane (m/s): [fast, mid-fast, mid-slow, slow] */
  northboundSpeedMs: [38.5, 33.5, 29.0, 24.5] as readonly number[],
  /** Natural speed targets per southbound lane (m/s): [fast, slow] */
  southboundSpeedMs: [35.0, 27.0] as readonly number[],
} as const;

export interface HighwayBarrierContact {
  hitX: number;
  normalX: number;
  isMedian: boolean;
}

/**
 * Checks whether a physics node at (x, y) penetrates the Highway's outer steel guardrails
 * or central concrete Jersey barrier. Returns exact push-out position & normal, or null.
 */
export function testHighwayBarrierContact(
  x: number,
  y: number,
  prevX: number
): HighwayBarrierContact | null {
  if (y > Math.max(HIGHWAY_SPEC.medianHeight, HIGHWAY_SPEC.guardrailHeight) + 0.08) {
    return null;
  }

  // Right outer steel guardrail (x <= -19.8)
  if (x <= HIGHWAY_SPEC.rightGuardrailX && y <= HIGHWAY_SPEC.guardrailHeight) {
    return {
      hitX: HIGHWAY_SPEC.rightGuardrailX,
      normalX: 1,
      isMedian: false,
    };
  }

  // Left outer steel guardrail (x >= +12.0)
  if (x >= HIGHWAY_SPEC.leftGuardrailX && y <= HIGHWAY_SPEC.guardrailHeight) {
    return {
      hitX: HIGHWAY_SPEC.leftGuardrailX,
      normalX: -1,
      isMedian: false,
    };
  }

  // Central concrete Jersey median barrier (|x| <= 1.15)
  const mh = HIGHWAY_SPEC.medianHalfWidth;
  if (x > -mh && x < mh && y <= HIGHWAY_SPEC.medianHeight) {
    // Push out toward whichever side the node approached from (prevents tunneling across median)
    const side = prevX <= 0 ? -1 : 1;
    return {
      hitX: side * mh,
      normalX: side,
      isMedian: true,
    };
  }

  return null;
}

/**
 * Computes the world-space Z anchor for recycled highway chunk index `i` (0 .. chunkCount-1)
 * around `anchorZ`, ensuring smooth infinite scrolling in both +Z and -Z with zero seams.
 */
export function computeRecycledChunkZ(
  chunkIndex: number,
  anchorZ: number,
  chunkLength = HIGHWAY_SPEC.chunkLength,
  chunkCount = HIGHWAY_SPEC.chunkCount
): number {
  const totalSpan = chunkLength * chunkCount;
  // Keep ~2 chunks behind player and ~4-5 chunks ahead in +Z
  const minZ = anchorZ - chunkLength * 2.2;
  const baseZ = chunkIndex * chunkLength;
  const wraps = Math.ceil((minZ - baseZ) / totalSpan);
  return baseZ + wraps * totalSpan;
}
