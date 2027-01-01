/**
 * Structural perf culling decisions (2026-12-28, Hugo: >= 30 FPS
 * everywhere, no visible quality drop, resolution floor 125%).
 *
 * Pure functions so the thresholds are unit-tested. The renderers own
 * the Three.js objects; this module only decides visibility / LOD tier
 * from distance, with hysteresis so nothing pops or oscillates at a
 * boundary while driving.
 *
 * Why this exists: the 2026-12-28 Mac playtest measured Lago at
 * 2317 draws / 5.7M tris and Highway at 2850 / 6.1M. Static counting
 * showed the maps themselves are small (Lago 75 meshes / 378k tris,
 * Highway 314 / 84k); the rest was traffic: every AI car is a full
 * player model (158-251 meshes, 426-466k tris) cloned with
 * frustumCulled=false, so 10-12 cars were drawn in full even behind
 * the camera or 400 m away in fog. Distance LOD + culling removes
 * that waste without touching what is on screen near the player.
 */

export type TrafficLodTier = 'near' | 'far' | 'hidden';

/** Detailed model (rolling/steering wheels, deformable panels) inside
 * this range. At 60 m a car is ~30 px tall at 125% / 1080p-class
 * buffers: wheel spokes and panel gaps are already sub-pixel, so the
 * merged LOD beyond it is not a visible downgrade. */
export const TRAFFIC_NEAR_ENTER_M = 58;
export const TRAFFIC_NEAR_EXIT_M = 72;
/** Second, cheaper merged tier beyond this range (~15 px tall car). */
export const TRAFFIC_FAR2_ENTER_M = 150;
export const TRAFFIC_FAR2_EXIT_M = 175;

/**
 * LOD tier for one traffic car. `hideDistanceM` is the map's fully
 * fogged distance (Highway fog far max 490 m day -> hide at 520 m;
 * Lago exponential fog never fully closes -> pass Infinity / a large
 * value and far cars stay as cheap merged silhouettes across the lake).
 * A car with crash impacts always stays detailed: deformation rewrites
 * its panels and a wreck must never swap to the pristine merged shell.
 */
export function trafficLodTier(
  distanceM: number,
  previous: TrafficLodTier,
  hideDistanceM: number,
  hasImpacts: boolean
): TrafficLodTier {
  if (hasImpacts) return 'near';
  if (distanceM > hideDistanceM) return 'hidden';
  if (previous === 'near') {
    return distanceM > TRAFFIC_NEAR_EXIT_M ? 'far' : 'near';
  }
  if (previous === 'hidden') {
    // Reappear already merged, never pop in detailed at long range.
    return distanceM < TRAFFIC_NEAR_ENTER_M ? 'near' : 'far';
  }
  return distanceM < TRAFFIC_NEAR_ENTER_M ? 'near' : 'far';
}

/** Which merged geometry a 'far' car should use: 1 = mid, 2 = far. */
export function trafficFarTier(distanceM: number, previous: 1 | 2): 1 | 2 {
  if (previous === 1) return distanceM > TRAFFIC_FAR2_EXIT_M ? 2 : 1;
  return distanceM < TRAFFIC_FAR2_ENTER_M ? 1 : 2;
}

/**
 * Distance visibility for a static chunk / prop with a bounding
 * radius. Visible while any part of it is inside `hideDistanceM`
 * (the fully-fogged range), with a hysteresis margin so a chunk on
 * the boundary does not flicker as the car creeps.
 */
export function chunkVisible(
  distanceM: number,
  radiusM: number,
  hideDistanceM: number,
  wasVisible: boolean
): boolean {
  const margin = wasVisible ? 18 : 0;
  return distanceM - radiusM < hideDistanceM + margin;
}

/**
 * Body tier for the merged-shell traffic renderer (iteration 4).
 * Before: cars inside 72 m were the full detailed clone
 * (158-251 draws each) — with 2-3 cars in range that alone was
 * 350-700 of Lago/Highway's ~700-950 draws and most of the
 * 33-47 ms submit. Now:
 *   near (<30-38 m): merged-by-material body at FULL triangle
 *     count + merged wheel corners on real pivots (~23 draws,
 *     image identical, wheels still roll/steer);
 *   mid (38-78 m): same shell simplified to ~16% body tris
 *     (wheels ~40%), still pivoted — at 38 m a car is ~55 px tall;
 *   far (>64-78 m): existing far shell, wheels baked in;
 *   hidden: past the fully-fogged range.
 * Crashed cars report 'near' here but the renderer overrides to
 * the detailed clone whenever impacts exist (deformation rewrites
 * individual panels).
 */
export type TrafficBodyTier = 'near' | 'mid' | 'far' | 'hidden';
export const TRAFFIC_NEAR_MERGED_ENTER_M = 30;
export const TRAFFIC_NEAR_MERGED_EXIT_M = 38;
export const TRAFFIC_MID_ENTER_M = 64;
export const TRAFFIC_MID_EXIT_M = 78;

export function trafficBodyTier(
  distanceM: number,
  previous: TrafficBodyTier,
  hideDistanceM: number,
  hasImpacts: boolean
): TrafficBodyTier {
  if (hasImpacts) return 'near';
  if (distanceM > hideDistanceM) return 'hidden';
  if (previous === 'near') {
    if (distanceM <= TRAFFIC_NEAR_MERGED_EXIT_M) return 'near';
    return distanceM > TRAFFIC_MID_EXIT_M ? 'far' : 'mid';
  }
  if (previous === 'mid') {
    if (distanceM < TRAFFIC_NEAR_MERGED_ENTER_M) return 'near';
    return distanceM > TRAFFIC_MID_EXIT_M ? 'far' : 'mid';
  }
  // far / hidden: reappear merged, step in through mid.
  if (distanceM < TRAFFIC_NEAR_MERGED_ENTER_M) return 'near';
  return distanceM < TRAFFIC_MID_ENTER_M ? 'mid' : 'far';
}
