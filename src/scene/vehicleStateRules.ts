import { CarModelId, getCarModel, PaintFinish, ShowroomState } from './carConfig';

export interface PaintDamageMaterialParams {
  roughness: number;
  clearcoat: number;
  clearcoatRoughness: number;
  specularIntensity: number;
  envMapIntensity: number;
}

/**
 * Builds the exact ShowroomState passed into a freshly mounted map controller.
 * Preserves the user's selected paint, car model, caliper, lighting, and studio
 * as the single source of truth while resetting transient pose toggles (doors,
 * steering, wheel spin) so every map load starts clean.
 */
export function buildMapSwitchShowroomState(liveState: ShowroomState): ShowroomState {
  return {
    ...liveState,
    doorsOpen: false,
    hoodOpen: false,
    trunkOpen: false,
    wheelSpin: false,
    steerDeg: 0,
  };
}

/**
 * Builds the ShowroomState after switching vehicles (model swap or fleet switch).
 * Preserves the selected paint color identically (unless the target car
 * declares a factory defaultPaint, e.g. the red Classic Hatch) while
 * forcing doors closed and steering/wheel-spin reset so no previous
 * vehicle state carries over.
 */
export function buildVehicleSwitchShowroomState(
  liveState: ShowroomState,
  nextCarModel?: CarModelId
): ShowroomState {
  return {
    ...liveState,
    carModel: nextCarModel ?? liveState.carModel,
    paint:
      (nextCarModel ? getCarModel(nextCarModel).defaultPaint : undefined) ??
      liveState.paint,
    doorsOpen: false,
    hoodOpen: false,
    trunkOpen: false,
    wheelSpin: false,
    steerDeg: 0,
  };
}

/**
 * Builds the ShowroomState after a Repair / Respawn action.
 * Preserves the user's selected paint and vehicle configuration while closing
 * doors, straightening wheels, and normalizing crash-wall cameras back to chase.
 */
export function buildRepairShowroomState(liveState: ShowroomState): ShowroomState {
  return {
    ...liveState,
    doorsOpen: false,
    hoodOpen: false,
    trunkOpen: false,
    wheelSpin: false,
    steerDeg: 0,
    camera:
      liveState.camera === 'chase' ||
      liveState.camera === 'wall-side' ||
      liveState.camera === 'wall-34'
        ? 'chase'
        : liveState.camera,
  };
}

/**
 * Computes physical clearcoat/specular parameters for a given paint finish and
 * normalized body crush ratio [0..1]. Guarantees that crush = 0 restores the
 * finish's exact factory parameters (including matte/frozen finishes) without
 * mutating matte clearcoat into glossy clearcoat.
 */
export function computeDamagedPaintMaterialParams(
  finish: Pick<PaintFinish, 'roughness' | 'clearcoat' | 'clearcoatRoughness'>,
  bodyCrushRatio: number
): PaintDamageMaterialParams {
  const baseSpecularIntensity = finish.clearcoat > 0.5 ? 1.0 : 0.62;
  // Real paint: dielectric basecoat + clearcoat; env reflection comes from the
  // clearcoat Fresnel, not a boosted metal env term.
  const baseEnvMapIntensity = finish.clearcoat > 0.5 ? 1.24 : 0.82; // DRFT: crisp sky streak in clearcoat
  const crushT = Math.max(0, Math.min(1, bodyCrushRatio));

  if (crushT <= 0.001) {
    return {
      roughness: finish.roughness,
      clearcoat: finish.clearcoat,
      clearcoatRoughness: finish.clearcoatRoughness,
      specularIntensity: baseSpecularIntensity,
      envMapIntensity: baseEnvMapIntensity,
    };
  }

  return {
    roughness: Math.min(0.65, finish.roughness + crushT * 0.07),
    clearcoat: Math.max(0, finish.clearcoat * (1 - crushT * 0.14)),
    clearcoatRoughness: Math.min(0.75, finish.clearcoatRoughness + crushT * 0.06),
    specularIntensity: baseSpecularIntensity * (1 - crushT * 0.12),
    envMapIntensity: baseEnvMapIntensity * (1 - crushT * 0.14),
  };
}
