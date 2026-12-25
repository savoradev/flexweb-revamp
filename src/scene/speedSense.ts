/**
 * Pure Sense-of-Speed Camera & Real-Time Frame Pacing Math
 *
 * Decoupled from Three.js / DOM so unit tests verify 1:1 real-world speed fidelity
 * across 20 / 30 / 60 FPS and monotonic dynamic FOV / camera geometry curves.
 */

export interface ChaseCameraRig {
  /** Distance behind cabin center (m) */
  distBack: number;
  /** Camera height offset above ground baseline (m) */
  camH: number;
  /** Forward look-ahead distance ahead of cabin center (m) */
  lookAheadZ: number;
  /** Look-at target Y offset relative to cabinCenterY (m) */
  lookAtYOffset: number;
  /** Vertical field of view (degrees) */
  fov: number;
}

export interface RoadShakeSample {
  x: number;
  y: number;
  z: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/**
 * Computes true 1:1 wall-clock simulation dt (seconds) without inducing silent
 * slow-motion when heavy 3D maps (Highway / City) run at 18–35 FPS.
 *
 * - Free-drive / idle / settled uses fixed 120 Hz internal substeps in VehicleFundamentalsSim,
 *   so capping at 66 ms (15 FPS floor) preserves 100% real-time travel speed even on lower-end GPUs.
 * - Heavy 1000+ Hz JBeam crash impacts cap at 50 ms (20 FPS floor) to stay stable without slow-mo drift.
 */
export function computeRealTimeFrameDt(
  rawFrameMs: number,
  isHeavyCrashImpact: boolean
): number {
  const maxDt = isHeavyCrashImpact ? 0.05 : 0.066;
  return clamp(rawFrameMs / 1000, 0.001, maxDt);
}

/**
 * Computes racing-grade BeamNG / Forza dynamic chase camera parameters:
 * - Low, tight framing close to the tarmac so road grain & lane dashes rush past cleanly
 * - Restrained dynamic FOV (55° at standstill -> 70° at 280 km/h): real chase
 *   footage sits at 55-65° vertical; beyond ~72° the car shrinks and edges stretch
 * - Longitudinal G-force elastic pull-back under acceleration and subtle push-in under braking
 */
export function computeChaseCameraRig(
  speedKmh: number,
  longG: number,
  isDriving: boolean
): ChaseCameraRig {
  const speedFrac = clamp(speedKmh / 280, 0, 1);
  // Concave curve so 60 -> 150 km/h already opens perspective noticeably instead of feeling flat
  const fovCurve = Math.pow(speedFrac, 0.8);

  const accelPull = isDriving ? clamp(longG * 0.56, -0.34, 0.78) : 0;
  const distBack = lerp(5.30, 5.95, speedFrac) + accelPull; // low close rear-3/4 pursuit (dusk reference)
  // Slightly drop camera closer to asphalt as speed rises to amplify ground optical flow
  const camH = lerp(1.86, 1.62, speedFrac);
  const lookAheadZ = lerp(4.4, 8.2, speedFrac);
  const lookAtYOffset = lerp(0.06, -0.02, speedFrac);
  const fov = 55 + 16 * fovCurve;

  return {
    distBack,
    camH,
    lookAheadZ,
    lookAtYOffset,
    fov,
  };
}

/**
 * Dynamic speed-sensitive FOV for Cockpit & Hood onboard views.
 */
export function computeOnboardSpeedFov(
  mode: 'cockpit' | 'hood',
  speedKmh: number
): number {
  const speedFrac = clamp(speedKmh / 280, 0, 1);
  const curve = Math.pow(speedFrac, 0.85);
  // Cockpit 58->64° max (real POV 65-75° is horizontal-ish; vertical stays tighter),
  // hood 54->64°: speed reads from peripheral flow, not fisheye stretch.
  return mode === 'cockpit' ? 58 + 6 * curve : 54 + 10 * curve;
}

/**
 * Subtle multi-frequency chassis / tarmac micro-rumble above 65 km/h during live driving.
 * Adds visceral high-speed tactile feel without distracting jitter at city speeds.
 */
export function computeHighSpeedRoadShake(
  speedKmh: number,
  timeSec: number,
  slowMoScale: number
): RoadShakeSample {
  if (speedKmh <= 65 || slowMoScale < 0.4) {
    return { x: 0, y: 0, z: 0 };
  }
  const tNorm = clamp((speedKmh - 65) / 215, 0, 1);
  // Gentle quadratic onset: barely perceptible at 90 km/h, visceral tactile hum at 200-280 km/h
  const amp = 0.017 * Math.pow(tNorm, 1.45);
  const freq = 22 + tNorm * 18;
  return {
    x: (Math.sin(timeSec * freq * 1.13) * 0.55 + Math.cos(timeSec * freq * 2.31) * 0.45) * amp * 0.55,
    y: (Math.sin(timeSec * freq * 1.71) * 0.65 + Math.sin(timeSec * freq * 3.17) * 0.35) * amp,
    z: Math.cos(timeSec * freq * 1.37) * amp * 0.3,
  };
}
