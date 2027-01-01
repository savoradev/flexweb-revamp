import type { CarModelId } from './carConfig';

/**
 * Per-model wheel-arch clearance & kingpin steering geometry rules.
 *
 * Real BMW front double-joint struts pivot around an inboard kingpin axis rather
 * than the geometric center of the wide tire, and gain negative camber under both
 * steering lock and suspension bump compression. Applying these calibrated offsets
 * prevents front and rear tires from ever intersecting fender arches or wheel wells
 * on GT Coupe, Performance CS, and V8 SUV — stationary, rolling, compressed, or
 * after crash deformation.
 */

export interface ModelWheelFitmentSpec {
  /** Maximum visual front wheel lock (degrees) that clears the fender arch lip cleanly. */
  maxVisualSteerDeg: number;
  /** Subtle static inboard fitment adjustment (meters) on front hubs so stance clears lip cleanly. */
  frontStaticTuckM: number;
  /** Subtle static inboard fitment adjustment (meters) on rear hubs. */
  rearStaticTuckM: number;
  /** Tire half-width (meters) used to compute exact steered outer-shoulder excursion. */
  frontHalfWidthM: number;
  /** Fraction of steered lateral shoulder swing compensated by inboard kingpin pivot tuck. */
  kingpinTuckRatio: number;
  /** Extra longitudinal arch centering shift (meters) at full steering lock. */
  kingpinLongShiftM: number;
  /** Dynamic negative camber gain (radians) at full steering lock to tuck upper shoulder in. */
  steerCamberGainRad: number;
  /** Maximum upward wheel travel relative to rest arch clearance (meters) under bump/roll/pitch.
   *  Raised 2026-12-26 (was 0.048-0.060): the arch cap held wheels inside
   *  suspension-lane elements while the body rose. While driving, the
   *  contact-patch ground floor (computeVisualWheelY) governs and the
   *  bump-stop projection in vehicleFundamentals lifts the body; this
   *  cap still bounds the visual tuck and mirrors the VF travel limit. */
  maxBumpTravelM: number;
  /** Dynamic negative camber gain (radians per meter of bump) during suspension compression. */
  bumpCamberPerM: number;
  /** Maximum inward/upward excursion allowed on an intact wheel after crash deformation (meters). */
  postCrashMaxUpM: number;
}

const WHEEL_FITMENT_BY_MODEL: Record<CarModelId, ModelWheelFitmentSpec> = {
  'bmw-m4-gltf': {
    maxVisualSteerDeg: 18,
    frontStaticTuckM: 0.024,
    rearStaticTuckM: 0.012,
    frontHalfWidthM: 0.138,
    kingpinTuckRatio: 1.04,
    kingpinLongShiftM: 0.036,
    steerCamberGainRad: 0.075,
    maxBumpTravelM: 0.140,
    bumpCamberPerM: 0.78,
    postCrashMaxUpM: 0.052,
  },
  'bmw-m4-f82': {
    // Performance CS: tight front fender lip & inner brake knuckle clearance
    maxVisualSteerDeg: 16.5,
    frontStaticTuckM: 0.022,
    rearStaticTuckM: 0.014,
    frontHalfWidthM: 0.142,
    kingpinTuckRatio: 0.84,
    kingpinLongShiftM: 0.044,
    steerCamberGainRad: 0.075,
    maxBumpTravelM: 0.130,
    bumpCamberPerM: 0.80,
    postCrashMaxUpM: 0.048,
  },
  'bmw-x7-m60i': {
    // V8 SUV: keep hub clear of inner brake knuckle while clearing front arch lip
    maxVisualSteerDeg: 16.5,
    frontStaticTuckM: 0.020,
    rearStaticTuckM: 0.012,
    frontHalfWidthM: 0.148,
    kingpinTuckRatio: 0.82,
    kingpinLongShiftM: 0.048,
    steerCamberGainRad: 0.072,
    maxBumpTravelM: 0.170,
    bumpCamberPerM: 0.72,
    postCrashMaxUpM: 0.058,
  },
  'apex-luxury-sedan': {
    maxVisualSteerDeg: 17,
    frontStaticTuckM: 0.02,
    // Negative = outboard: measured tire outer face sits ~20 mm inside
    // the rear arch lip on this model, the old +12 mm tuck made the
    // rear wheels look deeply recessed (playtest). -12 mm puts the
    // outer face flush with the arch, top still tucked by camber.
    rearStaticTuckM: -0.012,
    frontHalfWidthM: 0.125,
    kingpinTuckRatio: 0.9,
    kingpinLongShiftM: 0.04,
    steerCamberGainRad: 0.07,
    maxBumpTravelM: 0.15,
    bumpCamberPerM: 0.7,
    postCrashMaxUpM: 0.05,
  },
  'apex-muscle-demon': {
    // Widebody muscle: fat drag radials, generous arch clearance
    maxVisualSteerDeg: 15,
    frontStaticTuckM: 0.018,
    rearStaticTuckM: 0.01,
    frontHalfWidthM: 0.155,
    kingpinTuckRatio: 0.8,
    kingpinLongShiftM: 0.05,
    steerCamberGainRad: 0.06,
    maxBumpTravelM: 0.14,
    bumpCamberPerM: 0.65,
    postCrashMaxUpM: 0.055,
  },
  'apex-hyper-gt': {
    maxVisualSteerDeg: 14,
    frontStaticTuckM: 0.016,
    rearStaticTuckM: 0.01,
    frontHalfWidthM: 0.145,
    kingpinTuckRatio: 0.78,
    kingpinLongShiftM: 0.052,
    steerCamberGainRad: 0.06,
    maxBumpTravelM: 0.11,
    bumpCamberPerM: 0.85,
    postCrashMaxUpM: 0.045,
  },
  'apex-classic-sedan': {
    // Classic sedan: 225/45R17 front / 245/40R17 rear (complete
    // procedural tires around the source 17-inch rims, 2026-12-31)
    maxVisualSteerDeg: 17,
    frontStaticTuckM: 0.014,
    rearStaticTuckM: 0.01,
    frontHalfWidthM: 0.113,
    kingpinTuckRatio: 0.9,
    kingpinLongShiftM: 0.04,
    steerCamberGainRad: 0.07,
    maxBumpTravelM: 0.15,
    bumpCamberPerM: 0.7,
    postCrashMaxUpM: 0.05,
  },
  'apex-classic-hatch': {
    // Classic Hatch: 195/50R15 on BBS mesh, generous arch gap
    // (lip radius 0.365 vs tire 0.290 normalised), sidewall ~15 mm
    // inside the GTI arch extension lip: minimal static tuck so the
    // wheel stays flush, not recessed.
    maxVisualSteerDeg: 18,
    frontStaticTuckM: 0.004,
    rearStaticTuckM: 0.004,
    frontHalfWidthM: 0.098,
    kingpinTuckRatio: 0.9,
    kingpinLongShiftM: 0.04,
    steerCamberGainRad: 0.07,
    maxBumpTravelM: 0.13,
    bumpCamberPerM: 0.7,
    postCrashMaxUpM: 0.05,
  },
  'apex-offroad-pickup': {
    // 37x12.5R17 all-terrain (radius 0.465 m normalised, half-width
    // ~0.176 m measured): huge arch gap like the real truck, long
    // off-road bump travel, modest visual lock so the tall tire
    // shoulder clears the flare at full steer + compression.
    maxVisualSteerDeg: 15,
    frontStaticTuckM: 0.01,
    rearStaticTuckM: 0.01,
    frontHalfWidthM: 0.176,
    kingpinTuckRatio: 0.85,
    kingpinLongShiftM: 0.05,
    steerCamberGainRad: 0.06,
    maxBumpTravelM: 0.2,
    bumpCamberPerM: 0.6,
    postCrashMaxUpM: 0.06,
  },
};

const DEG2RAD = Math.PI / 180;

export function getModelWheelFitment(modelId: CarModelId): ModelWheelFitmentSpec {
  return WHEEL_FITMENT_BY_MODEL[modelId] ?? WHEEL_FITMENT_BY_MODEL['bmw-m4-gltf'];
}

export interface ArchSafeWheelPoseInput {
  modelId: CarModelId;
  isFront: boolean;
  side: 1 | -1;
  radius: number;
  /** Raw steering angle in radians (+ = left in Three.js). */
  rawSteerRad: number;
  /** Raw camber in radians (from tuning / roll / strut damage). */
  rawCamberRad: number;
  /** Live suspension compression above static ride height (meters, >= 0 when compressed). */
  bumpCompressionM: number;
  /** True when the car has impacted (crash / settled deformation active). */
  isDeformed: boolean;
  /** True when this corner's suspension has broken arms. */
  suspensionCollapsed: boolean;
}

export interface ArchSafeWheelPose {
  /** Arch-safe visual steering angle (radians). */
  steerRad: number;
  /** Arch-safe camber angle (radians). */
  camberRad: number;
  /** Local car-X offset to apply to the wheel hub (negative = inboard for left wheel). */
  localOffsetX: number;
  /** Local car-Y clamp delta (<= 0 when compression is limited below arch lip). */
  clampedBumpM: number;
  /** Local car-Z offset to keep steered tire centered inside the wheelhouse opening. */
  localOffsetZ: number;
}

/**
 * Computes arch-safe visual wheel pose (steer angle, kingpin inboard tuck, bump clearance,
 * and dynamic negative camber) so the tire never clips through the fender lip or wheel well.
 */
export function computeArchSafeWheelPose(input: ArchSafeWheelPoseInput): ArchSafeWheelPose {
  const spec = getModelWheelFitment(input.modelId);
  const maxSteerRad = spec.maxVisualSteerDeg * DEG2RAD;

  // Apply realistic Ackermann-aware visual steering clamp without altering physics turn rate
  let steerRad = 0;
  if (input.isFront) {
    const clampedSteer = Math.max(-maxSteerRad, Math.min(maxSteerRad, input.rawSteerRad));
    // Outer wheel in a turn steers slightly less than inner wheel (real Ackermann geometry),
    // which naturally keeps the outer-front tire shoulder further inside the arch!
    const isOuterWheel = clampedSteer * input.side < 0;
    steerRad = isOuterWheel ? clampedSteer * 0.90 : clampedSteer;
  }

  const absSin = Math.abs(Math.sin(steerRad));
  const cosS = Math.cos(steerRad);

  // Exact steered outer-shoulder lateral excursion beyond straight-ahead tire half-width
  const steeredSwingM = Math.max(
    0,
    spec.frontHalfWidthM * (cosS - 1) + input.radius * absSin
  );

  // Pull wheel hub cleanly inboard around the kingpin axis as steering lock increases
  const staticTuck = input.isFront ? spec.frontStaticTuckM : spec.rearStaticTuckM;
  const kingpinTuck = input.isFront ? steeredSwingM * spec.kingpinTuckRatio : 0;

  // Subtle longitudinal centering when front edge vs rear edge swings toward the arch lip
  const frontEdgeOut = steerRad * input.side > 0;
  const localOffsetZ =
    input.isFront && absSin > 1e-4
      ? (frontEdgeOut ? -1 : 0.65) * absSin * spec.kingpinLongShiftM
      : 0;

  // Cap vertical suspension compression so tire crown never slices upward through fender arch
  const maxAllowedBump = input.isDeformed
    ? input.suspensionCollapsed
      ? spec.postCrashMaxUpM + 0.03
      : spec.postCrashMaxUpM
    : spec.maxBumpTravelM;
  const clampedBumpM = Math.min(Math.max(-0.18, input.bumpCompressionM), maxAllowedBump);
  const posBump = Math.max(0, clampedBumpM);

  // Dynamic negative camber gain under steering & bump compression tucks top outer shoulder in
  const steerNorm = maxSteerRad > 1e-4 ? Math.abs(steerRad) / maxSteerRad : 0;
  const dynamicCamber =
    -input.side *
    ((input.isFront ? steerNorm * spec.steerCamberGainRad : 0) + posBump * spec.bumpCamberPerM);

  // During crash deformation, tuck intact wheel slightly inboard to clear buckled fender flange
  const crashTuck = input.isDeformed && !input.suspensionCollapsed ? 0.016 : 0;
  const localOffsetX = -input.side * (staticTuck + kingpinTuck + crashTuck);

  // Limit extreme camber angles that could poke the top tire shoulder through the upper fender
  const rawCombinedCamber = input.rawCamberRad + dynamicCamber;
  const maxCamber = input.suspensionCollapsed ? 0.42 : input.isDeformed ? 0.24 : 0.16;
  const camberRad = Math.max(-maxCamber, Math.min(maxCamber, rawCombinedCamber));

  return {
    steerRad,
    camberRad,
    localOffsetX,
    clampedBumpM,
    localOffsetZ,
  };
}

/**
 * Computes the worst-case outer lateral protrusion (meters from hub straight-ahead centerline)
 * of a wheel after applying `computeArchSafeWheelPose`. Used in unit tests to prove the tire
 * stays within the fender arch envelope across all 3 models.
 */
export function computeTireOuterProtrusionM(
  pose: ArchSafeWheelPose,
  side: 1 | -1,
  radius: number,
  halfWidth: number
): number {
  const absSin = Math.abs(Math.sin(pose.steerRad));
  const cosS = Math.cos(pose.steerRad);
  const lateralOffsetSigned = pose.localOffsetX * side; // negative when tucked inboard
  // Top-shoulder camber tuck: negative camber (-side) pulls top edge inward by radius * sin(|camber|)
  const camberInward = -pose.camberRad * side * radius * 0.45;
  return lateralOffsetSigned + halfWidth * cosS + radius * absSin - camberInward;
}

export interface VisualWheelYInput {
  /** Hub height from physics (driving: tire radius + effective ground). */
  hubY: number;
  /** Highest hub height that keeps the tire inside the arch envelope. */
  archCapY: number;
  /** Effective ground height under the contact patch (heightfield). */
  groundY: number;
  radius: number;
  /** Absolute floor for the hub (collapsed corner / inverted car). */
  minY: number;
  /** True while driving upright: the tire must never sink into the
   *  ground element even when the arch cap would hold it under it. */
  applyGroundFloor: boolean;
}

/**
 * Visual hub height: arch-capped, but never below the contact-patch
 * ground (minus 1 cm of tire squash). Before this floor existed, the
 * arch cap held the wheel up to ~18 cm inside suspension-lane ribs
 * while the body was still rising. The bump-stop projection in
 * vehicleFundamentals lifts the body so the arch cap and the ground
 * floor agree within a frame or two; this floor covers the transient.
 */
export function computeVisualWheelY(input: VisualWheelYInput): number {
  const capped = Math.min(input.hubY, input.archCapY);
  const groundFloorY = input.applyGroundFloor
    ? input.groundY + input.radius - 0.01
    : -Infinity;
  return Math.max(input.minY, capped, groundFloorY);
}
