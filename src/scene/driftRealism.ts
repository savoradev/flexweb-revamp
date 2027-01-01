/**
 * Pure "drft_realism" presentation math (Assetto-style readable drift).
 *
 * Everything here is display/input shaping only: no tire curves, no
 * assists, no VehicleFundamentals state is touched. Decoupled from
 * Three.js / DOM so unit tests pin the thresholds and clamps.
 */

export function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function moveTowards(current: number, target: number, maxDelta: number): number {
  if (current < target) return Math.min(target, current + maxDelta);
  if (current > target) return Math.max(target, current - maxDelta);
  return current;
}

/** Steer attack rate (full lock in ~0.33 s), like a real rack + hands. */
export const STEER_RISE_RATE = 3.0;
/** Steer return / counter-steer unwind rate (full lock to centre ~0.2 s). */
export const STEER_RETURN_RATE = 5.0;
/** Throttle tip-in smoothing (full pedal in ~0.29 s). */
export const THROTTLE_RISE_RATE = 3.5;
/** Throttle lift-off stays snappier than tip-in. */
export const THROTTLE_FALL_RATE = 6.0;

/**
 * Ramp a digital steer input (-1 right .. +1 left, VF format unchanged).
 * Growing |steer| in the held direction uses the slow attack rate;
 * returning toward centre (or unwinding through it for a counter-steer)
 * uses the faster return rate, then the attack rate again past centre.
 */
export function rampSteerInput(current: number, target: number, dt: number): number {
  const cur = clamp(current, -1, 1);
  const tgt = clamp(target, -1, 1);
  if (!(dt > 0) || cur === tgt) return cur;
  const growing =
    Math.abs(tgt) > Math.abs(cur) && (cur === 0 || Math.sign(tgt) === Math.sign(cur));
  const rate = growing ? STEER_RISE_RATE : STEER_RETURN_RATE;
  return moveTowards(cur, tgt, rate * dt);
}

/** Ramp throttle 0..1; brake/handbrake stay instant at the call site. */
export function rampThrottleInput(current: number, target: number, dt: number): number {
  const cur = clamp01(current);
  const tgt = clamp01(target);
  if (!(dt > 0) || cur === tgt) return cur;
  const rate = tgt > cur ? THROTTLE_RISE_RATE : THROTTLE_FALL_RATE;
  return moveTowards(cur, tgt, rate * dt);
}

export interface DriftSlipInput {
  /** Signed drift (slip) angle, degrees. */
  driftAngleDeg: number;
  /** Combined tire slip 0..1 (VF tireSlip). */
  tireSlip: number;
  /** Rear wheelspin / burnout 0..1. */
  rearWheelSpin: number;
  speedKmh: number;
}

/**
 * Tire-smoke intensity 0..1 with a low, readable onset: smoke starts at
 * ~10 deg drift or ~0.15 slip (Assetto drift footage smokes well before
 * full lock), full by ~24 deg / 0.6 slip. Burnout wheelspin smokes even
 * at a standstill; angle/slip smoke needs rolling speed so a parked
 * wiggle never puffs.
 */
export function driftSmokeIntensity(s: DriftSlipInput): number {
  const angleTerm = clamp01((Math.abs(s.driftAngleDeg) - 10) / 14);
  const slipTerm = clamp01((s.tireSlip - 0.15) / 0.45);
  const spinTerm = clamp01((s.rearWheelSpin - 0.25) / 0.55);
  const speedGate = clamp01((s.speedKmh - 8) / 18);
  return Math.max(Math.max(angleTerm, slipTerm) * speedGate, spinTerm * 0.9);
}

/** Front tires only smoke in a big-angle slide (scrub), from ~22 deg. */
export function frontSmokeIntensity(s: DriftSlipInput): number {
  const angleTerm = clamp01((Math.abs(s.driftAngleDeg) - 22) / 16);
  const speedGate = clamp01((s.speedKmh - 12) / 20);
  return angleTerm * speedGate;
}

/**
 * Skidmark alpha from slip intensity 0..1 (same onset family as the
 * smoke: marks appear with the smoke, darken with slip). Snow cover
 * suppresses black rubber marks entirely past ~62% cover — snow gets
 * ruts/tracks from the snow system, not tarmac skidmarks.
 */
export function skidMarkAlpha(slipIntensity: number, snowAmount: number): number {
  const snowGate = clamp01(1 - clamp01(snowAmount) * 1.6);
  if (snowGate <= 0 || slipIntensity <= 0) return 0;
  return clamp(0.14 + 0.66 * clamp01(slipIntensity), 0, 0.8) * snowGate;
}

/** Age fade for skid ribbons: full strength ~25 s, gone by ~60 s. */
export function skidAgeFade(ageSec: number): number {
  return clamp01(1 - Math.max(0, ageSec - 25) / 35);
}

export interface ChaseDriftCamera {
  /** Horizon banking, degrees, clamped to +/-3.2. */
  bankingDeg: number;
  /** Lateral camera offset toward the velocity side, meters. */
  lateralOffsetM: number;
  /** Extra FOV from tire slip, degrees (0..4). */
  fovKickDeg: number;
  /** Extra chase distance from tire slip, meters (0..0.55). */
  distKickM: number;
  /** Look-at blend toward velocity direction 0..0.62. */
  lookVelBlend: number;
  /** Tire-scrub shake amplitude, meters (<= 0.006). */
  scrubShakeM: number;
}

/**
 * Chase-camera drift framing (driving only; caller gates lab/replay).
 * Banking and offset follow the signed drift angle so the car reads
 * sideways against a slightly tilted horizon, Assetto chase style;
 * FOV/distance kick follows tire slip. All values hard-clamped.
 */
export function chaseDriftCamera(
  driftAngleDeg: number,
  tireSlip: number,
  speedKmh: number
): ChaseDriftCamera {
  const speedGate = clamp01((speedKmh - 15) / 25);
  const driftFrac = clamp01((Math.abs(driftAngleDeg) - 6) / 24) * speedGate;
  const slipFrac = clamp01((tireSlip - 0.15) / 0.6) * speedGate;
  const sign = driftAngleDeg < 0 ? -1 : 1;
  // Second DRFT pass: the reference chase follows the TRAJECTORY, not
  // the nose — car sideways in frame, decentered toward the slide,
  // wide FOV. Stronger than pass 1 but still hard-clamped so the car
  // never leaves the frame on a transition.
  return {
    bankingDeg: clamp(-sign * 3.2 * driftFrac, -3.2, 3.2) + 0, // +0 kills -0
    lateralOffsetM: Math.sin((driftAngleDeg * Math.PI) / 180) * 1.7 * speedGate,
    fovKickDeg: 4.0 * Math.max(slipFrac, driftFrac * 0.85),
    distKickM: 0.55 * Math.max(slipFrac, driftFrac * 0.85),
    lookVelBlend: 0.62 * driftFrac,
    scrubShakeM: 0.006 * slipFrac,
  };
}

export interface DriftAudioParams {
  /** Stereo pan -1..1 (screech follows the slide side). */
  pan: number;
  /** Screech pitch multiplier from drift angle (1..1.18). */
  pitchMul: number;
  /** Snow muffle: filter-frequency multiplier (1 -> 0.55). */
  freqMul: number;
  /** Snow muffle: gain multiplier (1 -> 0.65). */
  gainMul: number;
}

export function driftAudioParams(driftAngleDeg: number, snowAmount: number): DriftAudioParams {
  const snow = clamp01(snowAmount);
  const panRaw = Math.sin((driftAngleDeg * Math.PI) / 180) * 0.9;
  return {
    // Positive drift = velocity left of the nose => screech pans left.
    pan: clamp(-panRaw, -0.55, 0.55) + 0,
    pitchMul: 1 + clamp01((Math.abs(driftAngleDeg) - 8) / 30) * 0.18,
    freqMul: 1 - 0.45 * snow,
    gainMul: 1 - 0.35 * snow,
  };
}

/** Grade uDrift amount 0..1 from slip/drift (caller smooths it). */
export function gradeDriftAmount(driftAngleDeg: number, tireSlip: number): number {
  return Math.max(
    clamp01((Math.abs(driftAngleDeg) - 8) / 26),
    clamp01((tireSlip - 0.18) / 0.55)
  );
}

/**
 * Visual-only body roll/pitch gain x1.3 (display pose, never VF):
 * sprung-body motion reads clearly in chase/cockpit footage while the
 * physics pose, wheels and collision nodes stay exact. Gain fades back
 * to 1.0 between 0.10 and 0.22 rad so ramps/rollovers are untouched.
 */
export function visualRollPitch(
  rollRad: number,
  pitchRad: number
): { roll: number; pitch: number; gain: number } {
  const m = Math.max(Math.abs(rollRad), Math.abs(pitchRad));
  const gain = 1 + 0.3 * clamp01(1 - (m - 0.1) / 0.12);
  return { roll: rollRad * gain, pitch: pitchRad * gain, gain };
}

export interface TireSmokeProfile {
  /** Particles spawned per second for one wheel. */
  ratePerSec: number;
  /** Spawn size, meters. */
  sizeM: number;
  /** Growth over life, meters. */
  growthM: number;
  /** Mean life, seconds (caller adds jitter). */
  lifeSec: number;
  /** Peak alpha 0..1. */
  peakAlpha: number;
  /** Rise velocity, m/s. */
  riseMs: number;
}

/**
 * DRFT signature smoke profile. Dry: huge, dense, opaque, persistent
 * cloud off both rear wheels that trails and masks the car's lower
 * body. Budget: rear 34/s/wheel x ~2.6 s life = ~177 alive of the
 * fixed 192 pool (front scrub recycles the oldest), 1 draw call,
 * point size clamped in shader. Wet/snow: smoke is nearly cut — a
 * fine, short, translucent spray instead (snow also has its own
 * dedicated spray system), like the reference wet footage.
 */
export function tireSmokeProfile(
  intensity: number,
  isFront: boolean,
  wetAmount: number,
  snowAmount: number,
  qualityScale: number
): TireSmokeProfile {
  const i = clamp01(intensity);
  const wet = clamp01(wetAmount);
  const snow = clamp01(snowAmount);
  const q = clamp01(qualityScale);
  // Surface gate: 1 dry -> ~0.07 fully wet, ~0.15 full snow.
  const gate = (1 - 0.93 * wet) * (1 - 0.85 * snow);
  const spray = Math.max(wet, snow * 0.8);
  const baseRate = isFront ? 15 : 34;
  return {
    ratePerSec: i * baseRate * q * (0.25 + 0.75 * gate),
    sizeM: (0.52 + i * 0.42) * (1 - 0.55 * spray),
    growthM: 2.3 * (1 - 0.6 * spray),
    lifeSec: (1.9 + i * 0.7) * (1 - 0.62 * spray),
    peakAlpha: (0.20 + i * 0.30) * (0.18 + 0.82 * gate),
    riseMs: (0.55 + i * 0.5) * (1 - 0.45 * spray),
  };
}

/**
 * DRFT photo-grade amount 0..1 for the existing grade pass (no new
 * pass): cold desaturated teal by day/rain, lifted readable blacks
 * and light bloom at night. Snow stays gentler so the white world
 * does not grey out; clear day is the mildest (Hugo's calibrated
 * illumination must not drift).
 */
export function photoGradeAmount(
  studio: string,
  weather: string
): number {
  if (weather === 'rain') return studio === 'daylight' ? 0.8 : 0.9;
  if (weather === 'snow') return studio === 'daylight' ? 0.4 : 0.55;
  return studio === 'daylight' ? 0.5 : 0.65;
}

/**
 * Peripheral speed-blur amount 0..1 for the grade pass radial taps.
 * Chase/hood only (caller gates camera), ramps in 70->160 km/h,
 * drift adds a little, quality scales it (0 = off on low/software).
 */
export function speedBlurAmount(
  speedKmh: number,
  driftAmount: number,
  qualityScale: number
): number {
  const speedTerm = clamp01((speedKmh - 70) / 90);
  const driftTerm = clamp01(driftAmount) * clamp01((speedKmh - 40) / 60) * 0.35;
  return clamp01(Math.max(speedTerm, driftTerm)) * clamp01(qualityScale);
}
