/**
 * Vehicle Fundamentals — Game-Dev Raycast Vehicle Physics Engine
 *
 * Faithful TypeScript implementation of the complete Vehicle Fundamentals
 * architecture (https://vehicle-fundamentals.prototypeeverything.com/):
 * - Cubic Hermite Curve & precomputed 10-step binary SlipSearch
 * - Ackermann steering by turn radius (curvature) & turn-centre line
 * - Steering assist (grip limit, dynamic reach, yaw-rate lead, per-wheel slip window, rollover limit)
 * - Counter-steer detection, Drift assist (driftIntent, driftControl, driftDrive, driftGrip, driftHold, handbrake limit)
 * - Combustion engine (torque curve, automatic launch clutch, soft rev limiter, engine braking)
 * - Automatic gearbox (road-speed shifting with limiter rule, ground-contact guard, travelSpeed direction)
 * - Open & Limited-Slip Differential (LSD) + reflected driveline inertia
 * - Traction control (torque limit to peak, torque cut on slip/overload, brake-based traction brake)
 * - Anti-lock brakes (ABS with rear cornering grip reserve, engine-brake fade, handbrake still locks)
 * - 4-Wheel Tire model (slip ratio, slip angle, 4-state wheel machine, combined slip, friction circle,
 *   relaxation length, wheel torque limit, rolling resistance, wheel spin & inertia, brake-last)
 * - 4-Corner Spring-Damper + Anti-Roll Bar suspension & dynamic weight transfer + air drag
 *
 * Coordinate convention internally matches Vehicle Fundamentals:
 *   +Z = forward, +X = right, +Y = up, steer > 0 = right, yawRate > 0 = turning right.
 * Conversion to Three.js (+Z forward, +X left, +yaw = left) happens cleanly in the adapter.
 */

import { BMW_DIMS, CarModelId, SuspensionTuning } from './carConfig';

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const RAD_PER_SEC_TO_RPM = 60 / (2 * Math.PI);
const GRAVITY = 9.81;
const AIR_DENSITY = 1.225;

// ============================================================================
// Math helpers (Vehicle Fundamentals Math toolbox)
// ============================================================================

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);
const lerp = (a: number, b: number, t: number): number => a + (b - a) * clamp01(t);
const inverseLerp = (a: number, b: number, v: number): number =>
  a === b ? 0 : clamp01((v - a) / (b - a));
const fade = (off: number, on: number, strength: number): number => lerp(off, on, strength);
const signPos = (v: number): number => (v < 0 ? -1 : 1);
const moveTowards = (current: number, target: number, maxDelta: number): number => {
  if (Math.abs(target - current) <= maxDelta) return target;
  return current + Math.sign(target - current) * maxDelta;
};

// ============================================================================
// Cubic Hermite Curve & Precomputed Binary SlipSearch
// ============================================================================

export interface CurveKey {
  time: number;
  value: number;
  inTangent: number;
  outTangent: number;
}

export const key = (time: number, value: number, slope = 0): CurveKey => ({
  time,
  value,
  inTangent: slope,
  outTangent: slope,
});

export class Curve {
  constructor(readonly keys: CurveKey[]) {}

  evaluate(t: number): number {
    const k = this.keys;
    if (t <= k[0].time) return k[0].value;
    if (t >= k[k.length - 1].time) return k[k.length - 1].value;
    let i = 0;
    while (t > k[i + 1].time) i++;
    const a = k[i];
    const b = k[i + 1];
    const dt = b.time - a.time;
    const s = (t - a.time) / dt;
    const s2 = s * s;
    const s3 = s2 * s;
    return (
      (2 * s3 - 3 * s2 + 1) * a.value +
      (s3 - 2 * s2 + s) * dt * a.outTangent +
      (-2 * s3 + 3 * s2) * b.value +
      (s3 - s2) * dt * b.inTangent
    );
  }

  peakValue(): number {
    let best = -Infinity;
    for (const k of this.keys) {
      if (k.value > best) best = k.value;
    }
    return best;
  }

  peakTime(): number {
    let best = this.keys[0];
    for (const k of this.keys) {
      if (k.value > best.value) best = k;
    }
    return best.time;
  }
}

class SlipSearch {
  private static readonly STEPS = 10;
  private readonly peakSlip: number;
  private readonly grips = new Float32Array((1 << SlipSearch.STEPS) - 1);

  constructor(curve: Curve) {
    this.peakSlip = curve.peakTime();
    this.fill(curve, 0, 0, this.peakSlip);
  }

  slipAtGrip(grip: number): number {
    let low = 0;
    let high = this.peakSlip;
    let node = 0;
    for (let i = 0; i < SlipSearch.STEPS; i++) {
      const middle = (low + high) * 0.5;
      if (this.grips[node] < grip) {
        low = middle;
        node = 2 * node + 2;
      } else {
        high = middle;
        node = 2 * node + 1;
      }
    }
    return high;
  }

  private fill(curve: Curve, node: number, low: number, high: number): void {
    if (node >= this.grips.length) return;
    const middle = (low + high) * 0.5;
    this.grips[node] = curve.evaluate(middle);
    this.fill(curve, 2 * node + 1, low, middle);
    this.fill(curve, 2 * node + 2, middle, high);
  }
}

// ============================================================================
// Settings & BMW M4 G82 Competition Configuration
// ============================================================================

export interface TireSettings {
  longitudinal: Curve;
  lateral: Curve;
  longitudinalRelaxationLength: number;
  lateralRelaxationLength: number;
  rollingResistance: number;
}

export interface AxleSettings {
  position: number; // local z (m), forward positive
  trackWidth: number; // m
  mountHeight: number; // local y (m)
  wheelRadius: number; // m
  wheelMass: number; // kg
  suspensionTravel: number; // m
  springRate: number; // N/m
  damperRate: number; // N*s/m
  antiRollRate: number; // N/m
  driveShare: number; // 0..1
  limitedSlip: number; // 0..1
  brakeShare: number; // 0..1
  handbrakeShare: number; // 0..1
  tire: TireSettings;
}

export interface EngineSettings {
  maxTorque: number; // N*m
  torqueCurve: Curve;
  idleRpm: number;
  maxRpm: number;
  engineBrakeTorque: number; // N*m
  inertia: number; // kg*m^2
}

export interface GearboxSettings {
  gearRatios: number[];
  reverseRatio: number;
  finalDriveRatio: number;
  shiftUpRpm: number;
  shiftDownRpm: number;
}

export interface AssistSettings {
  steering: number; // 0..1
  traction: number; // 0..1
  drift: number; // 0..1
  brakes: number; // 0..1
}

export interface VehicleSettings {
  mass: number; // kg
  yawInertia: number; // kg*m^2
  centerOfMass: { x: number; y: number; z: number };
  turningCircle: number; // m
  turnCenter: number; // local z (m)
  maxBrakeTorque: number; // N*m per wheel
  maxHandbrakeTorque: number; // N*m per wheel
  speedLimit: number; // km/h (0 = unlimited)
  dragArea: number; // Cd * A (m^2)
  engine: EngineSettings;
  gearbox: GearboxSettings;
  assists: AssistSettings;
  frontAxle: AxleSettings;
  rearAxle: AxleSettings;
  /** Bump-stop travel (m): sprung arch may not sit lower than
   *  effective ground minus this. Mirrors wheelFitment maxBumpTravelM. */
  maxBumpTravelM?: number;
  /** Static ground clearance (m) for the underbody constraint. */
  groundClearanceM?: number;
}

export interface VFInput {
  throttle: number; // -1..1 (negative asks reverse)
  brake: number; // 0..1
  handbrake: number; // 0..1
  burnout: number; // 0..1
  steer: number; // -1..1 (positive = right in VF frame)
}

interface AssistState {
  driftIntent: number;
  tractionBrakeRelease: number;
  traction: number;
  antiLock: number;
  corneringBrakes: number;
  driftDrive: number;
  driftGrip: number;
}

// High-performance UHP street tire (GT Coupe & CS Coupe)
const m4SportTire: TireSettings = {
  longitudinal: new Curve([
    key(0, 0, 7.8),
    key(0.15, 1.14),
    key(1, 0.82, 0.007),
  ]),
  lateral: new Curve([
    key(0, 0, 19.2),
    key(0.0667, 1.24),
    key(0.2, 1.18),
    key(1, 0.88),
  ]),
  longitudinalRelaxationLength: 0.014,
  lateralRelaxationLength: 0.008,
  rollingResistance: 0.013,
};

// Heavy performance all-season SUV tire (V8 SUV)
const suvPerfTire: TireSettings = {
  longitudinal: new Curve([
    key(0, 0, 7.2),
    key(0.16, 1.04),
    key(1, 0.75, 0.007),
  ]),
  lateral: new Curve([
    key(0, 0, 16.2),
    key(0.075, 1.10),
    key(0.22, 1.04),
    key(1, 0.80),
  ]),
  longitudinalRelaxationLength: 0.018,
  lateralRelaxationLength: 0.012,
  rollingResistance: 0.016,
};

// GT Coupe 3.0L Twin-Turbo Inline-6 (510 PS / 650 N·m — progressive midrange surge & 7,200 rpm redline)
const s58Engine: EngineSettings = {
  maxTorque: 650,
  torqueCurve: new Curve([
    key(0, 0.44, 1.5),
    key(0.20, 0.76, 1.25), // 2,100 rpm: spool building naturally
    key(0.42, 0.98, 0.35), // 3,500 rpm: full midrange pull
    key(0.76, 1.0, -0.08), // 5,650 rpm: sustained peak torque
    key(0.95, 0.86, -0.7), // 6,900 rpm: peak 510 PS
    key(1, 0, -30), // 7,200 rpm: soft fuel cut
  ]),
  idleRpm: 820,
  maxRpm: 7200,
  engineBrakeTorque: 88,
  inertia: 0.22,
};

// CS Coupe 3.0L Twin-Turbo Inline-6 (460 PS / 600 N·m — crisp high-revving 7,500 rpm track pull)
const s55Engine: EngineSettings = {
  maxTorque: 600,
  torqueCurve: new Curve([
    key(0, 0.42, 1.4),
    key(0.22, 0.74, 1.3),
    key(0.45, 0.97, 0.3),
    key(0.74, 1.0, -0.1),
    key(0.94, 0.84, -0.75),
    key(1, 0, -30),
  ]),
  idleRpm: 850,
  maxRpm: 7500,
  engineBrakeTorque: 82,
  inertia: 0.19,
};

// V8 SUV 4.4L Twin-Turbo V8 (530 PS / 750 N·m — massive low-end V8 torque, 6,500 rpm redline)
const s68V8Engine: EngineSettings = {
  maxTorque: 750,
  torqueCurve: new Curve([
    key(0, 0.54, 1.8),
    key(0.18, 0.88, 0.95), // 1,850 rpm: strong V8 low-end wall of torque
    key(0.55, 1.0, -0.05), // 3,950 rpm: broad V8 plateau
    key(0.84, 0.90, -0.45), // 5,600 rpm: peak 530 PS
    key(0.95, 0.76, -0.9),
    key(1, 0, -30),
  ]),
  idleRpm: 680,
  maxRpm: 6500,
  engineBrakeTorque: 105,
  inertia: 0.30,
};

// 8-Speed Performance Automatic (GT Coupe AWD)
const zf8Gearbox: GearboxSettings = {
  gearRatios: [4.714, 3.143, 2.106, 1.667, 1.285, 1.0, 0.839, 0.667],
  reverseRatio: 3.317,
  finalDriveRatio: 3.154,
  shiftUpRpm: 6900,
  shiftDownRpm: 2650,
};

// 7-Speed Dual-Clutch (CS Coupe RWD)
const dct7Gearbox: GearboxSettings = {
  gearRatios: [4.806, 2.593, 1.701, 1.277, 1.0, 0.844, 0.671],
  reverseRatio: 4.172,
  finalDriveRatio: 3.462,
  shiftUpRpm: 7200,
  shiftDownRpm: 2800,
};

// 8-Speed Heavy-Duty AWD Automatic (V8 SUV)
const suvZf8Gearbox: GearboxSettings = {
  gearRatios: [5.0, 3.2, 2.143, 1.72, 1.314, 1.0, 0.822, 0.64],
  reverseRatio: 3.456,
  finalDriveRatio: 3.154,
  shiftUpRpm: 6200,
  shiftDownRpm: 2200,
};

export const BMW_M4_VF_SETTINGS: VehicleSettings = {
  mass: 1775,
  yawInertia: 2980,
  centerOfMass: { x: 0, y: 0.48, z: 0.08 },
  turningCircle: 10.6,
  turnCenter: BMW_DIMS.rearAxleZ,
  maxBrakeTorque: 5000,
  maxHandbrakeTorque: 14000,
  speedLimit: 295,
  dragArea: 0.68,
  maxBumpTravelM: 0.14,
  groundClearanceM: 0.12,
  engine: s58Engine,
  gearbox: zf8Gearbox,
  assists: {
    steering: 1,
    traction: 1,
    drift: 1,
    brakes: 1,
  },
  frontAxle: {
    position: BMW_DIMS.frontAxleZ,
    trackWidth: BMW_DIMS.frontTrackHalf * 2,
    mountHeight: 0.67,
    wheelRadius: BMW_DIMS.frontWheelRadius,
    wheelMass: 22,
    suspensionTravel: 0.34,
    springRate: 36000,
    damperRate: 3200,
    antiRollRate: 14000,
    // Performance rear-biased AWD (32% front / 68% rear) for authentic 3.5s 0-100 launch bite & progressive pull!
    driveShare: 0.32,
    limitedSlip: 0.35,
    brakeShare: 1.0,
    handbrakeShare: 0,
    tire: m4SportTire,
  },
  rearAxle: {
    position: BMW_DIMS.rearAxleZ,
    trackWidth: BMW_DIMS.rearTrackHalf * 2,
    mountHeight: 0.67,
    wheelRadius: BMW_DIMS.rearWheelRadius,
    wheelMass: 24,
    suspensionTravel: 0.34,
    springRate: 38000,
    damperRate: 3400,
    antiRollRate: 11000,
    driveShare: 0.68,
    limitedSlip: 0.65,
    brakeShare: 0.56,
    handbrakeShare: 1.0,
    tire: m4SportTire,
  },
};

const csTrackTire: TireSettings = {
  ...m4SportTire,
  longitudinal: new Curve([
    key(0, 0, 8.2),
    key(0.15, 1.24),
    key(1, 0.86, 0.007),
  ]),
};

export const CS_COUPE_VF_SETTINGS: VehicleSettings = {
  ...BMW_M4_VF_SETTINGS,
  mass: 1585,
  yawInertia: 2680,
  centerOfMass: { x: 0, y: 0.46, z: 0.04 },
  turningCircle: 10.2,
  speedLimit: 282,
  dragArea: 0.66,
  maxBumpTravelM: 0.13,
  groundClearanceM: 0.11,
  engine: s55Engine,
  gearbox: dct7Gearbox,
  frontAxle: {
    ...BMW_M4_VF_SETTINGS.frontAxle,
    // Classic 100% RWD track coupe
    driveShare: 0,
    limitedSlip: 0,
    tire: csTrackTire,
  },
  rearAxle: {
    ...BMW_M4_VF_SETTINGS.rearAxle,
    driveShare: 1.0,
    limitedSlip: 0.72,
    tire: csTrackTire,
  },
};

export const V8_SUV_VF_SETTINGS: VehicleSettings = {
  ...BMW_M4_VF_SETTINGS,
  mass: 2490,
  yawInertia: 4480,
  centerOfMass: { x: 0, y: 0.72, z: 0.12 },
  turningCircle: 12.1,
  maxBrakeTorque: 6200,
  maxHandbrakeTorque: 16500,
  speedLimit: 252,
  dragArea: 0.98,
  maxBumpTravelM: 0.17,
  groundClearanceM: 0.21,
  engine: s68V8Engine,
  gearbox: suvZf8Gearbox,
  frontAxle: {
    ...BMW_M4_VF_SETTINGS.frontAxle,
    wheelRadius: 0.405,
    wheelMass: 30,
    suspensionTravel: 0.42,
    springRate: 46000,
    damperRate: 4200,
    antiRollRate: 16000,
    driveShare: 0.44,
    limitedSlip: 0.4,
    tire: suvPerfTire,
  },
  rearAxle: {
    ...BMW_M4_VF_SETTINGS.rearAxle,
    wheelRadius: 0.405,
    wheelMass: 31,
    suspensionTravel: 0.42,
    springRate: 48000,
    damperRate: 4400,
    antiRollRate: 14500,
    driveShare: 0.56,
    limitedSlip: 0.55,
    tire: suvPerfTire,
  },
};


// ---------------------------------------------------------------------------
// New garage cars (2026-12-27): Luxury Sedan / Muscle Demon / Hyper GT.
// Axle positions/tracks/radii measured from the prepared models after
// loader normalisation (nose at +2.397 m); powertrains are the real
// cars' headline figures mapped onto the same VF system.
// ---------------------------------------------------------------------------

// Touring sedan tire (Luxury Sedan)
const touringTire: TireSettings = {
  longitudinal: new Curve([key(0, 0, 6.8), key(0.16, 0.98), key(1, 0.72, 0.007)]),
  lateral: new Curve([key(0, 0, 15.5), key(0.075, 1.02), key(0.22, 0.97), key(1, 0.76)]),
  longitudinalRelaxationLength: 0.02,
  lateralRelaxationLength: 0.014,
  rollingResistance: 0.011,
};

// Drag radial (Muscle Demon): huge longitudinal bite, softer lateral.
const dragTire: TireSettings = {
  longitudinal: new Curve([key(0, 0, 10.5), key(0.13, 1.55), key(1, 0.98, 0.007)]),
  lateral: new Curve([key(0, 0, 16.5), key(0.08, 1.05), key(0.22, 0.98), key(1, 0.74)]),
  longitudinalRelaxationLength: 0.012,
  lateralRelaxationLength: 0.01,
  rollingResistance: 0.017,
};

// Hyper GT tire: highest all-round grip in the garage.
const hyperTire: TireSettings = {
  longitudinal: new Curve([key(0, 0, 9.0), key(0.14, 1.32), key(1, 0.9, 0.007)]),
  lateral: new Curve([key(0, 0, 21.0), key(0.062, 1.38), key(0.2, 1.3), key(1, 0.96)]),
  longitudinalRelaxationLength: 0.011,
  lateralRelaxationLength: 0.007,
  rollingResistance: 0.014,
};

// Luxury Sedan 2.0L turbo I4 (204 PS / 300 N·m, 6,200 rpm)
const luxEngine: EngineSettings = {
  maxTorque: 300,
  torqueCurve: new Curve([
    key(0, 0.4, 1.4),
    key(0.22, 0.82, 1.1),
    key(0.45, 1.0, 0.15),
    key(0.72, 0.96, -0.2),
    key(0.93, 0.8, -0.8),
    key(1, 0, -30),
  ]),
  idleRpm: 750,
  maxRpm: 6200,
  engineBrakeTorque: 55,
  inertia: 0.16,
};

// Muscle Demon 6.2L supercharged V8 (840 PS / 1,043 N·m, 6,300 rpm)
const muscleEngine: EngineSettings = {
  maxTorque: 1043,
  torqueCurve: new Curve([
    key(0, 0.58, 1.6),
    key(0.18, 0.88, 0.8),
    key(0.45, 1.0, 0.05),
    key(0.78, 0.97, -0.25),
    key(0.94, 0.85, -0.8),
    key(1, 0, -30),
  ]),
  idleRpm: 700,
  maxRpm: 6300,
  engineBrakeTorque: 130,
  inertia: 0.34,
};

// Hyper GT 8.0L quad-turbo W16 (1,500 PS / 1,600 N·m, 6,700 rpm)
const hyperEngine: EngineSettings = {
  maxTorque: 1600,
  torqueCurve: new Curve([
    key(0, 0.42, 1.5),
    key(0.2, 0.78, 1.2),
    key(0.38, 1.0, 0.2),
    key(0.7, 1.0, -0.05),
    key(0.92, 0.88, -0.7),
    key(1, 0, -30),
  ]),
  idleRpm: 800,
  maxRpm: 6700,
  engineBrakeTorque: 160,
  inertia: 0.42,
};

// Classic Sedan 1.8L supercharged I4 (184 PS / 250 N·m, 6,000 rpm)
const classicEngine: EngineSettings = {
  maxTorque: 250,
  torqueCurve: new Curve([
    key(0, 0.42, 1.3),
    key(0.25, 0.86, 0.9),
    key(0.5, 1.0, 0.1),
    key(0.75, 0.94, -0.25),
    key(0.93, 0.78, -0.9),
    key(1, 0, -30),
  ]),
  idleRpm: 750,
  maxRpm: 6000,
  engineBrakeTorque: 48,
  inertia: 0.15,
};

// Classic Hatch 1.8L 16V naturally aspirated I4 (139 PS / 168 N·m,
// peak torque high in the rev range, 7,200 rpm limit)
const hatchEngine: EngineSettings = {
  maxTorque: 168,
  torqueCurve: new Curve([
    key(0, 0.35, 1.2),
    key(0.25, 0.72, 0.9),
    key(0.45, 0.92, 0.3),
    key(0.64, 1.0, 0.0),
    key(0.85, 0.94, -0.3),
    key(0.97, 0.82, -0.9),
    key(1, 0, -30),
  ]),
  idleRpm: 900,
  maxRpm: 7200,
  engineBrakeTorque: 42,
  inertia: 0.12,
};

// Period performance tire (195/50R15): a touch more bite than touring
const hatchTire: TireSettings = {
  longitudinal: new Curve([key(0, 0, 7.4), key(0.15, 1.04), key(1, 0.76, 0.007)]),
  lateral: new Curve([key(0, 0, 16.5), key(0.075, 1.05), key(0.22, 0.99), key(1, 0.78)]),
  longitudinalRelaxationLength: 0.018,
  lateralRelaxationLength: 0.013,
  rollingResistance: 0.012,
};

const luxGearbox: GearboxSettings = {
  gearRatios: [5.35, 3.24, 2.25, 1.64, 1.21, 1.0, 0.865, 0.72, 0.6],
  reverseRatio: 4.8,
  finalDriveRatio: 2.47,
  shiftUpRpm: 6000,
  shiftDownRpm: 2100,
};

// Classic Sedan 5-speed automatic
const classicGearbox: GearboxSettings = {
  gearRatios: [3.95, 2.42, 1.49, 1.0, 0.83],
  reverseRatio: 3.15,
  finalDriveRatio: 3.27,
  shiftUpRpm: 5800,
  shiftDownRpm: 2000,
};

// Classic Hatch close-ratio 5-speed manual (real GTI 16V ratios)
const hatchGearbox: GearboxSettings = {
  gearRatios: [3.45, 2.12, 1.44, 1.13, 0.89],
  reverseRatio: 3.67,
  finalDriveRatio: 3.67,
  shiftUpRpm: 7000,
  shiftDownRpm: 2600,
};

const muscleGearbox: GearboxSettings = {
  gearRatios: [4.71, 3.14, 2.11, 1.67, 1.29, 1.0, 0.84, 0.67],
  reverseRatio: 3.32,
  finalDriveRatio: 3.09,
  shiftUpRpm: 6100,
  shiftDownRpm: 2400,
};

const hyperGearbox: GearboxSettings = {
  gearRatios: [3.08, 2.19, 1.65, 1.29, 1.03, 0.84, 0.69],
  reverseRatio: 2.9,
  finalDriveRatio: 3.05,
  shiftUpRpm: 6500,
  shiftDownRpm: 2800,
};

export const LUXURY_SEDAN_VF_SETTINGS: VehicleSettings = {
  ...BMW_M4_VF_SETTINGS,
  mass: 1650,
  yawInertia: 2700,
  centerOfMass: { x: 0, y: 0.52, z: 0.1 },
  turningCircle: 11.1,
  maxBrakeTorque: 4200,
  speedLimit: 240,
  dragArea: 0.58,
  maxBumpTravelM: 0.15,
  groundClearanceM: 0.13,
  engine: luxEngine,
  gearbox: luxGearbox,
  frontAxle: {
    ...BMW_M4_VF_SETTINGS.frontAxle,
    position: 1.587,
    trackWidth: 1.53,
    wheelRadius: 0.326,
    wheelMass: 20,
    springRate: 27000,
    damperRate: 2600,
    antiRollRate: 9000,
    driveShare: 0,
    limitedSlip: 0,
    tire: touringTire,
  },
  rearAxle: {
    ...BMW_M4_VF_SETTINGS.rearAxle,
    position: -1.263,
    trackWidth: 1.53,
    wheelRadius: 0.326,
    wheelMass: 20,
    springRate: 25000,
    damperRate: 2400,
    antiRollRate: 7000,
    driveShare: 1.0,
    limitedSlip: 0.25,
    tire: touringTire,
  },
};

export const MUSCLE_DEMON_VF_SETTINGS: VehicleSettings = {
  ...BMW_M4_VF_SETTINGS,
  mass: 1930,
  yawInertia: 3600,
  centerOfMass: { x: 0, y: 0.5, z: 0.16 },
  turningCircle: 12.0,
  maxBrakeTorque: 5200,
  maxHandbrakeTorque: 15000,
  speedLimit: 270,
  dragArea: 0.88,
  maxBumpTravelM: 0.14,
  groundClearanceM: 0.13,
  engine: muscleEngine,
  gearbox: muscleGearbox,
  frontAxle: {
    ...BMW_M4_VF_SETTINGS.frontAxle,
    position: 1.459,
    trackWidth: 1.65,
    wheelRadius: 0.361,
    wheelMass: 26,
    springRate: 34000,
    damperRate: 3000,
    antiRollRate: 11000,
    driveShare: 0,
    limitedSlip: 0,
    tire: dragTire,
  },
  rearAxle: {
    ...BMW_M4_VF_SETTINGS.rearAxle,
    position: -1.503,
    trackWidth: 1.69,
    wheelRadius: 0.361,
    wheelMass: 28,
    springRate: 32000,
    damperRate: 2800,
    antiRollRate: 8000,
    driveShare: 1.0,
    limitedSlip: 0.85,
    tire: dragTire,
  },
};

export const HYPER_GT_VF_SETTINGS: VehicleSettings = {
  ...BMW_M4_VF_SETTINGS,
  mass: 1995,
  yawInertia: 3100,
  centerOfMass: { x: 0, y: 0.42, z: -0.05 },
  turningCircle: 12.6,
  maxBrakeTorque: 7000,
  maxHandbrakeTorque: 16000,
  speedLimit: 420,
  dragArea: 0.72,
  maxBumpTravelM: 0.11,
  groundClearanceM: 0.11,
  engine: hyperEngine,
  gearbox: hyperGearbox,
  frontAxle: {
    ...BMW_M4_VF_SETTINGS.frontAxle,
    position: 1.47,
    trackWidth: 1.76,
    wheelRadius: 0.338,
    wheelMass: 24,
    springRate: 52000,
    damperRate: 4200,
    antiRollRate: 18000,
    driveShare: 0.35,
    limitedSlip: 0.45,
    tire: hyperTire,
  },
  rearAxle: {
    ...BMW_M4_VF_SETTINGS.rearAxle,
    position: -1.239,
    trackWidth: 1.67,
    wheelRadius: 0.36,
    wheelMass: 26,
    springRate: 56000,
    damperRate: 4400,
    antiRollRate: 16000,
    driveShare: 0.65,
    limitedSlip: 0.7,
    tire: hyperTire,
  },
};

export const CLASSIC_SEDAN_VF_SETTINGS: VehicleSettings = {
  ...BMW_M4_VF_SETTINGS,
  mass: 1490,
  yawInertia: 2300,
  centerOfMass: { x: 0, y: 0.52, z: 0.12 },
  turningCircle: 10.8,
  maxBrakeTorque: 3800,
  speedLimit: 234,
  dragArea: 0.57,
  maxBumpTravelM: 0.15,
  groundClearanceM: 0.13,
  engine: classicEngine,
  gearbox: classicGearbox,
  frontAxle: {
    ...BMW_M4_VF_SETTINGS.frontAxle,
    // Measured on the prepared model after loader normalisation
    // (nose +2.397 m, length 4.53 m): front axle z=1.527, rear
    // z=-1.107, track 1.53, tire radius 0.313.
    position: 1.527,
    trackWidth: 1.53,
    wheelRadius: 0.313,
    wheelMass: 18,
    springRate: 24000,
    damperRate: 2300,
    antiRollRate: 8000,
    driveShare: 0,
    limitedSlip: 0,
    tire: touringTire,
  },
  rearAxle: {
    ...BMW_M4_VF_SETTINGS.rearAxle,
    position: -1.107,
    trackWidth: 1.51,
    wheelRadius: 0.313,
    wheelMass: 18,
    springRate: 22000,
    damperRate: 2100,
    antiRollRate: 6000,
    driveShare: 1.0,
    limitedSlip: 0.15,
    tire: touringTire,
  },
};

export const CLASSIC_HATCH_VF_SETTINGS: VehicleSettings = {
  ...BMW_M4_VF_SETTINGS,
  mass: 990,
  yawInertia: 1450,
  centerOfMass: { x: 0, y: 0.48, z: 0.45 },
  turningCircle: 10.7,
  turnCenter: -0.896,
  maxBrakeTorque: 2800,
  maxHandbrakeTorque: 9000,
  speedLimit: 208,
  dragArea: 0.50,
  maxBumpTravelM: 0.13,
  groundClearanceM: 0.13,
  engine: hatchEngine,
  gearbox: hatchGearbox,
  frontAxle: {
    ...BMW_M4_VF_SETTINGS.frontAxle,
    // Arch-lip circle fits on the source model (front z=1.250, rear
    // z=-1.220, wheelbase 2.470 m), mapped through loader
    // normalisation (scale 1.0073, nose at +2.397 m): front axle
    // z=1.592, rear z=-0.896, tracks 1.45/1.47, tire radius 0.290.
    position: 1.592,
    trackWidth: 1.45,
    mountHeight: 0.58,
    wheelRadius: 0.29,
    wheelMass: 15,
    springRate: 20000,
    damperRate: 2000,
    antiRollRate: 7000,
    driveShare: 1.0,
    limitedSlip: 0.2,
    brakeShare: 1.0,
    handbrakeShare: 0,
    tire: hatchTire,
  },
  rearAxle: {
    ...BMW_M4_VF_SETTINGS.rearAxle,
    position: -0.896,
    trackWidth: 1.47,
    mountHeight: 0.58,
    wheelRadius: 0.29,
    wheelMass: 14,
    springRate: 17000,
    damperRate: 1800,
    antiRollRate: 4500,
    driveShare: 0,
    limitedSlip: 0,
    brakeShare: 0.42,
    handbrakeShare: 1.0,
    tire: hatchTire,
  },
};

// All-terrain 37-inch tire (Off-Road Pickup): lower peak grip than the
// SUV performance tire, more rolling resistance, slower relaxation.
const allTerrainTire: TireSettings = {
  longitudinal: new Curve([key(0, 0, 6.4), key(0.16, 0.92), key(1, 0.68, 0.007)]),
  lateral: new Curve([key(0, 0, 14.0), key(0.08, 0.88), key(0.22, 0.83), key(1, 0.64)]),
  longitudinalRelaxationLength: 0.022,
  lateralRelaxationLength: 0.016,
  rollingResistance: 0.02,
};

// Off-Road Pickup 3.5L twin-turbo V6 (450 PS / 691 N·m, 6,000 rpm):
// fat low-end plateau like the real truck engine.
const offroadV6Engine: EngineSettings = {
  maxTorque: 691,
  torqueCurve: new Curve([
    key(0, 0.45, 1.6),
    key(0.2, 0.78, 0.7), // ~1,650 rpm: boost in
    key(0.38, 0.90, 0.1), // ~2,700 rpm: peak torque plateau (calibrated 0-100 ~5.7 s)
    key(0.72, 0.88, -0.15),
    key(0.92, 0.88, -0.6), // ~5,600 rpm: 450 PS
    key(1, 0, -30),
  ]),
  idleRpm: 700,
  maxRpm: 6000,
  engineBrakeTorque: 110,
  inertia: 0.28,
};

// 10-speed automatic (real ratios) + 4.10 final drive.
const offroad10Gearbox: GearboxSettings = {
  gearRatios: [4.69, 2.98, 2.14, 1.76, 1.52, 1.27, 1.0, 0.85, 0.69, 0.64],
  reverseRatio: 4.3,
  finalDriveRatio: 4.1,
  shiftUpRpm: 5700,
  shiftDownRpm: 2000,
};

export const OFFROAD_PICKUP_VF_SETTINGS: VehicleSettings = {
  ...BMW_M4_VF_SETTINGS,
  mass: 2650,
  yawInertia: 6100,
  centerOfMass: { x: 0, y: 0.85, z: 0.25 },
  turningCircle: 13.5,
  // Rear axle z measured on the prepared model after loader
  // normalisation (nose +2.397 m, length 5.91 m, scale 0.990):
  // front arch centre z=1.417, rear z=-2.266 (wheelbase 3.68 m).
  turnCenter: -2.266,
  maxBrakeTorque: 6500,
  maxHandbrakeTorque: 17000,
  speedLimit: 185, // 37-inch tire speed rating limiter
  dragArea: 1.25,
  maxBumpTravelM: 0.2,
  groundClearanceM: 0.3,
  engine: offroadV6Engine,
  gearbox: offroad10Gearbox,
  frontAxle: {
    ...BMW_M4_VF_SETTINGS.frontAxle,
    position: 1.417,
    trackWidth: 1.8,
    mountHeight: 0.95,
    wheelRadius: 0.465,
    wheelMass: 38,
    suspensionTravel: 0.36,
    springRate: 55000,
    damperRate: 4800,
    antiRollRate: 12000,
    driveShare: 0.42,
    limitedSlip: 0.35,
    brakeShare: 1.0,
    handbrakeShare: 0,
    tire: allTerrainTire,
  },
  rearAxle: {
    ...BMW_M4_VF_SETTINGS.rearAxle,
    position: -2.266,
    trackWidth: 1.74,
    mountHeight: 0.95,
    wheelRadius: 0.465,
    wheelMass: 38,
    suspensionTravel: 0.38,
    springRate: 50000,
    damperRate: 4400,
    antiRollRate: 9000,
    driveShare: 0.58,
    limitedSlip: 0.65,
    brakeShare: 0.58,
    handbrakeShare: 1.0,
    tire: allTerrainTire,
  },
};

export function getVehicleVFSettings(modelId: CarModelId): VehicleSettings {
  if (modelId === 'bmw-x7-m60i') return V8_SUV_VF_SETTINGS;
  if (modelId === 'bmw-m4-f82') return CS_COUPE_VF_SETTINGS;
  if (modelId === 'apex-luxury-sedan') return LUXURY_SEDAN_VF_SETTINGS;
  if (modelId === 'apex-muscle-demon') return MUSCLE_DEMON_VF_SETTINGS;
  if (modelId === 'apex-hyper-gt') return HYPER_GT_VF_SETTINGS;
  if (modelId === 'apex-classic-sedan') return CLASSIC_SEDAN_VF_SETTINGS;
  if (modelId === 'apex-classic-hatch') return CLASSIC_HATCH_VF_SETTINGS;
  if (modelId === 'apex-offroad-pickup') return OFFROAD_PICKUP_VF_SETTINGS;
  return BMW_M4_VF_SETTINGS;
}

/**
 * Underbody stations for the belly-vs-heightfield constraint: local z
 * (m, +forward) and static clearance (m) of the lowest bodywork at
 * that station for the M4 (groundClearanceM 0.12). Sill/bumper-corner
 * points (|x| > 0.7) sit 5 cm higher. The same grid is what the
 * suspension-lane tests measure body penetration against.
 */
export const UNDERBODY_STATIONS: ReadonlyArray<{ z: number; clearanceM: number }> = [
  { z: -2.38, clearanceM: 0.2 },
  { z: -2.05, clearanceM: 0.15 },
  { z: -1.33, clearanceM: 0.12 },
  { z: -0.7, clearanceM: 0.13 },
  { z: 0, clearanceM: 0.13 },
  { z: 0.7, clearanceM: 0.13 },
  { z: 1.527, clearanceM: 0.12 },
  { z: 1.95, clearanceM: 0.13 },
  { z: 2.2, clearanceM: 0.14 },
  { z: 2.38, clearanceM: 0.2 },
];
export const UNDERBODY_LATERAL_M: readonly number[] = [-0.85, -0.42, 0, 0.42, 0.85];

export function underbodyClearanceM(
  stationClearanceM: number,
  lx: number,
  groundClearanceM: number
): number {
  return stationClearanceM + (Math.abs(lx) > 0.7 ? 0.05 : 0) + (groundClearanceM - 0.12);
}

/** Contact-patch sample offsets (m): longitudinal x lateral. */
const PATCH_LONG_OFFSETS_M: readonly number[] = [
  -0.25, -0.2, -0.15, -0.1, -0.05, 0, 0.05, 0.1, 0.15, 0.2, 0.25,
];
const PATCH_LAT_OFFSETS_M: readonly number[] = [-0.11, 0, 0.11];

// ============================================================================
// Constants from Vehicle Fundamentals chapters
// ============================================================================

const HOLD_SPEED = 0.4; // m/s
const MIN_CORNERING_BRAKE_SHARE = 0.2;
const MAX_COMBINED_SLIP_ANGLE = 1.5; // rad
const ROLLING_RESISTANCE_SPEED = 0.1; // m/s
const AIRBORNE_DRAG_TORQUE = 5; // N*m
const SPIN_OVERLOAD = 1.25;
const MIN_SPIN_SPEED = 1.0; // m/s
const VISUAL_STEER_SPEED = 200; // deg/s

const LIMITED_SLIP_FULL_DIFFERENCE = 2; // rad/s
const TRACTION_SLIP_START = 1;
const TRACTION_SLIP_FULL = 4;
const TRACTION_OVERLOAD_START = 1.1;
const TRACTION_OVERLOAD_FULL = 1.6;
const TRACTION_CUT_RATE = 8;
const TRACTION_RECOVER_RATE = 3;
const TRACTION_BRAKE_BUILD_RATE = 5;
const TRACTION_BRAKE_RELEASE_RATE = 3;
const TRACTION_BRAKE_READY_SHARE = 0.9;
const SPIN_STOP_TIME = 0.2;

const CLUTCH_CLOSED_THROTTLE = 0.25;
const REV_UP_RATE = 11;
const CLUTCH_PULL_RATE = 900;
const COAST_RATE = 2600;
const IDLE_RETURN_RATE = 1800;
const CLUTCH_RELEASE_FACTOR = 1.25;
const FULL_ENGINE_BRAKE_SHARE = 0.9;
const LIMITER_BAND = 250; // rpm
const SHIFT_DELAY = 0.32; // s (crisp ZF 8-speed)
const DIRECTION_CHANGE_SPEED = 1.0; // m/s
const SPEED_LIMIT_BAND = 8; // km/h

const SLIDE_SPEED = 2.0; // m/s
const BACKWARDS_TOLERANCE = 0.577; // tan 30°
const BURNOUT_SLIDE_SPEED = 1.0;
const BURNOUT_SLIDE_END_SPEED = 5.0;

const COUNTER_STEER_FADE_ANGLE = 1;
const COUNTER_STEER_MEMORY = 1.5;
const SPINNING_ANGLE = 75;
const BACKWARDS_ANGLE = 90;

const DRIFT_INTENT_RISE = 3.3;
const DRIFT_INTENT_FALL = 1.0;
const MIN_SLIDE_SPEED_SQUARED = 1.0;

const CONTROL_MIN_SLIDE = 20;
const HOLD_MIN_SLIDE = 8;
const CONTROL_RISE_TRIGGERED = 3.3;
const CONTROL_RISE_UNTRIGGERED = 1.0;
const CONTROL_DROP = 4.0;
const CONTROL_THROTTLE = 0.3;
const LIFT_THROTTLE = 0.15;

const DRIFT_HOLD_ANGLE = 45;
const DRIFT_MAX_ANGLE = 60;
const DRIFT_DRIVE_FLOOR = 0.2;
const CONTROLLED_HOLD_ANGLE = 50;
const CONTROLLED_MAX_ANGLE = 70;
const CONTROLLED_DRIVE_FLOOR = 0.35;
const DRIFT_LOOK_AHEAD = 0.15;

const COUNTER_STEER_LEAD = 0.1;
const HOLD_SLIDE_ANGLE = 40;
const HOLD_GAIN = 1.5;
const HOLD_LOOK_AHEAD = 0.1;

const HANDBRAKE_LIMIT_START_SPEED = 50 / 3.6;
const HANDBRAKE_LIMIT_FULL_SPEED = 80 / 3.6;
const HANDBRAKE_CATCH_ANGLE = 30;
const HANDBRAKE_LET_GO_BAND = 10;
const HANDBRAKE_LOOK_AHEAD = 0.2;
const HANDBRAKE_LIMIT_HOLD_START = 0.8;
const HANDBRAKE_LIMIT_HOLD_END = 1.5;
const ROLL_HANDBRAKE_FROM = 0.6;

const BASE_REACH = 0.7;
const MAX_REACH = 1.2;
const REACH_GROWTH = 1.5;
const REACH_DECAY = 0.5;
const REACH_BACK = 1.5;
const REAR_GRIP = 0.5;
const REAR_SLIDING = 1.1;
const LEAD = 2.0;
const MIN_SPEED_SQUARED = 1.0;
const MIN_LEAD_SPEED = 3.0;
const ROLL_MARGIN = 0.8;

const STEER_LIMIT_START_SPEED = 1.0;
const STEER_LIMIT_FULL_SPEED = 3.0;
const SIDEWAYS_START_ANGLE = 75;
const SIDEWAYS_ANGLE = 90;
const REVERSE_STEERING_HELP = 0;
const REVERSE_FADE_START = 1.0;
const REVERSE_FADE_END = 3.0;

// ============================================================================
// Wheel (Tire force, Slip ratio/angle, Friction circle, Spin & Inertia, ABS)
// ============================================================================

class VFWheel {
  readonly side: -1 | 1; // -1 = left (-X in VF), +1 = right (+X in VF)
  readonly settings: AxleSettings;
  readonly radius: number;
  readonly inertia: number;
  readonly longitudinalPeakSlip: number;
  readonly lateralPeakSlip: number;
  private readonly slipSearch: SlipSearch;

  localMount: { x: number; y: number; z: number };
  isGrounded = true;
  surfaceGrip = 1.0;
  surfaceRollingResistance = 0;
  suspensionForce = 0;
  load = 0;

  steerAngle = 0; // deg, positive = right
  visualSteerAngle = 0; // deg
  spinAngle = 0; // deg

  angularVelocity = 0; // rad/s (physics)
  shownAngularVelocity = 0; // rad/s (visual)
  hasOwnSpin = false;
  isSpinning = false;
  isRolling = true;
  isAntiLocked = false;
  isAntiLockActive = false;

  forwardSpeed = 0; // m/s along wheel
  sideSpeed = 0; // m/s across wheel (+right)
  slipRatio = 0;
  slipAngleDeg = 0;

  longitudinalPeakGrip = 1.0;
  lateralPeakGrip = 1.0;
  longitudinalGrip = 0;
  lateralGrip = 0;
  corneringGrip = 0;
  driveOverload = 0;

  driveTorque = 0;
  brakeTorque = 0;
  drivelineInertia = 0;

  // Output forces in vehicle local frame (+X right, +Z forward)
  forceLocalX = 0;
  forceLocalZ = 0;

  constructor(side: -1 | 1, settings: AxleSettings, slipSearch: SlipSearch) {
    this.side = side;
    this.settings = settings;
    this.radius = settings.wheelRadius;
    this.inertia = 0.5 * settings.wheelMass * this.radius * this.radius;
    this.slipSearch = slipSearch;
    this.longitudinalPeakSlip = Math.max(settings.tire.longitudinal.peakTime(), 0.01);
    const peakLatRad = Math.max(settings.tire.lateral.peakTime() * 0.5 * Math.PI, 0.5 * DEG_TO_RAD);
    this.lateralPeakSlip = Math.tan(peakLatRad);
    this.localMount = {
      x: side * settings.trackWidth * 0.5,
      y: settings.mountHeight,
      z: settings.position,
    };
  }

  get turningAngularVelocity(): number {
    return this.hasOwnSpin ? this.angularVelocity : this.forwardSpeed / this.radius;
  }

  get rollingAngularVelocity(): number {
    return this.forwardSpeed / this.radius;
  }

  peakTorque(): number {
    return this.isGrounded ? this.longitudinalPeakGrip * this.suspensionForce * this.radius : 0;
  }

  reset(): void {
    this.isGrounded = true;
    this.steerAngle = 0;
    this.visualSteerAngle = 0;
    this.angularVelocity = 0;
    this.shownAngularVelocity = 0;
    this.hasOwnSpin = false;
    this.isSpinning = false;
    this.isRolling = true;
    this.isAntiLocked = false;
    this.isAntiLockActive = false;
    this.forwardSpeed = 0;
    this.sideSpeed = 0;
    this.slipRatio = 0;
    this.slipAngleDeg = 0;
    this.longitudinalGrip = 0;
    this.lateralGrip = 0;
    this.corneringGrip = 0;
    this.driveOverload = 0;
    this.driveTorque = 0;
    this.brakeTorque = 0;
    this.drivelineInertia = 0;
    this.forceLocalX = 0;
    this.forceLocalZ = 0;
  }

  private resetTire(): void {
    this.load = 0;
    this.slipRatio = 0;
    this.slipAngleDeg = 0;
    this.longitudinalGrip = 0;
    this.lateralGrip = 0;
    this.corneringGrip = 0;
    this.driveOverload = 0;
    this.isSpinning = false;
    this.isRolling = false;
    this.forceLocalX = 0;
    this.forceLocalZ = 0;
  }

  private updateSpinning(slipSpeed: number, forwardSpeed: number): void {
    const torque = Math.abs(this.driveTorque);
    const peakT = this.longitudinalPeakGrip * this.load * this.radius;
    const isOverloaded = torque > SPIN_OVERLOAD * peakT;
    const isLoose =
      this.hasOwnSpin &&
      this.settings.driveShare > 0 &&
      (torque > peakT ||
        Math.abs(slipSpeed) > Math.max(this.longitudinalPeakSlip * forwardSpeed, MIN_SPIN_SPEED));
    this.isSpinning = isOverloaded || isLoose;
  }

  private combineSlip(
    slipAngle: number,
    longitudinalSlip: number,
    longitudinalGrip: number,
    lateralGrip: number
  ): [number, number] {
    const lateralSlip = Math.tan(Math.min(slipAngle, MAX_COMBINED_SLIP_ANGLE));
    const slip = Math.sqrt(longitudinalSlip * longitudinalSlip + lateralSlip * lateralSlip);
    if (slip === 0) return [longitudinalGrip, lateralGrip];

    const longitudinal = longitudinalSlip / this.longitudinalPeakSlip;
    const lateral = lateralSlip / this.lateralPeakSlip;
    const combined = Math.sqrt(longitudinal * longitudinal + lateral * lateral);

    const tire = this.settings.tire;
    const combinedSlipAngle = Math.atan(combined * this.lateralPeakSlip);
    return [
      tire.longitudinal.evaluate(combined * this.longitudinalPeakSlip) * (longitudinalSlip / slip),
      tire.lateral.evaluate(combinedSlipAngle / (0.5 * Math.PI)) * (lateralSlip / slip),
    ];
  }

  private updateGrip(isBraking: boolean, driftGrip: number, dt: number): void {
    const tire = this.settings.tire;
    const slipSpeed = this.angularVelocity * this.radius - this.forwardSpeed;
    const forwardSpeed = Math.abs(this.forwardSpeed);
    this.slipRatio =
      forwardSpeed > 0 ? clamp(slipSpeed / forwardSpeed, -1, 1) : Math.sign(slipSpeed);
    const slipAngle = Math.atan2(Math.abs(this.sideSpeed), forwardSpeed);
    this.slipAngleDeg = slipAngle * RAD_TO_DEG;

    const isHolding = isBraking && forwardSpeed < HOLD_SPEED;
    const isLocked = isBraking && this.angularVelocity === 0 && !this.isAntiLocked;
    this.updateSpinning(slipSpeed, forwardSpeed);
    this.isRolling = !isHolding && !isLocked && !this.isSpinning;

    const gripSlip = this.isRolling
      ? this.isAntiLockActive
        ? this.longitudinalPeakSlip
        : Math.min(Math.abs(this.slipRatio), this.longitudinalPeakSlip)
      : Math.abs(this.slipRatio);

    let longitudinalTarget = tire.longitudinal.evaluate(gripSlip);
    let lateralTarget = tire.lateral.evaluate(slipAngle / (0.5 * Math.PI));

    // Timestep-independent rolling traction: a non-spinning rolling tire develops full requested
    // wheel torque up to its friction-circle peak at ALL speeds (0..300 km/h), preventing artificial
    // high-speed torque starvation from tiny (driveTorque/inertia * dt / v) slip ratios!
    if (this.isRolling && !this.isAntiLockActive && this.load > 10) {
      const wheelTorqueReq = Math.max(Math.abs(this.driveTorque), this.brakeTorque);
      const demandGrip = wheelTorqueReq / (this.radius * this.load);
      // longitudinalTarget is still in dry-mu units here: the surface
      // scale is applied once below (longitudinalTarget *= surfaceGrip).
      // Capping at longitudinalPeakGrip (already surface-scaled) and
      // comparing against raw demandGrip double-scaled traction on snow
      // (mu^2: 0-50 km/h took 12.4 s at grip 0.38 while braking, which
      // takes the ABS branch, scaled once). Divide both by the surface
      // scale so the single multiply below lands on
      // min(demand, peak * surfaceGrip). Identity when surfaceGrip = 1.
      const surf = Math.max(this.surfaceGrip, 0.01);
      longitudinalTarget = Math.min(
        this.longitudinalPeakGrip / surf,
        Math.max(longitudinalTarget, demandGrip / surf)
      );
    }

    if (!isHolding && (isLocked || this.isSpinning)) {
      const longitudinalSlip =
        this.isSpinning && forwardSpeed > 0
          ? Math.abs(slipSpeed) / forwardSpeed
          : Math.abs(this.slipRatio);
      const rollingLateral = lateralTarget;
      [longitudinalTarget, lateralTarget] = this.combineSlip(
        slipAngle,
        longitudinalSlip,
        longitudinalTarget,
        lateralTarget
      );
      if (this.isSpinning && !isLocked) {
        lateralTarget = lerp(lateralTarget, rollingLateral, driftGrip);
      }
    }

    const longSign =
      this.slipRatio !== 0
        ? Math.sign(this.slipRatio)
        : Math.abs(this.driveTorque) > 1
          ? Math.sign(this.driveTorque)
          : -Math.sign(this.forwardSpeed);
    longitudinalTarget *= longSign;
    lateralTarget *= -Math.sign(this.sideSpeed);
    if (isHolding) longitudinalTarget = -Math.sign(this.forwardSpeed);
    longitudinalTarget *= this.surfaceGrip;
    lateralTarget *= this.surfaceGrip;

    const longAlpha = this.isRolling
      ? clamp01(1 - Math.exp(-38 * dt))
      : clamp01((Math.abs(slipSpeed) * dt) / tire.longitudinalRelaxationLength);
    this.longitudinalGrip = lerp(this.longitudinalGrip, longitudinalTarget, longAlpha);
    this.lateralGrip = lerp(
      this.lateralGrip,
      lateralTarget,
      (Math.abs(this.sideSpeed) * dt) / tire.lateralRelaxationLength
    );
  }

  private limitByWheelTorque(isBraking: boolean, dt: number): void {
    if (!(isBraking && Math.abs(this.forwardSpeed) < HOLD_SPEED)) {
      const inertia = this.isSpinning ? this.inertia + this.drivelineInertia : this.inertia;
      const wheelTorque = Math.max(
        (inertia * Math.abs(this.angularVelocity - this.forwardSpeed / this.radius)) / dt,
        this.brakeTorque
      );
      const maxGrip = this.load > 0 ? wheelTorque / this.radius / this.load : 0;
      this.longitudinalGrip = clamp(this.longitudinalGrip, -maxGrip, maxGrip);
    }
  }

  private applyFrictionCircle(driftIntent: number): void {
    this.corneringGrip = this.lateralGrip;
    this.driveOverload = 0;
    if (this.isRolling) {
      const longitudinal =
        this.longitudinalPeakGrip > 0 ? this.longitudinalGrip / this.longitudinalPeakGrip : 0;
      const lateral = this.lateralPeakGrip > 0 ? this.lateralGrip / this.lateralPeakGrip : 0;
      const combined = Math.sqrt(longitudinal * longitudinal + lateral * lateral);
      if (this.driveTorque * this.forwardSpeed > 0) this.driveOverload = combined;
      if (combined > 1) {
        const share = this.isAntiLocked ? 1 / combined : lerp(1 / combined, 1, driftIntent);
        this.longitudinalGrip *= share;
        this.lateralGrip *= share;
      }
      this.slipRatio =
        this.slipSearch.slipAtGrip(Math.abs(this.longitudinalGrip) / Math.max(this.surfaceGrip, 0.01)) *
        Math.sign(this.longitudinalGrip);
    }
  }

  private applyTireForce(isBraking: boolean, driftGrip: number, driftIntent: number, dt: number): void {
    this.load = this.suspensionForce;
    this.updateGrip(isBraking, driftGrip, dt);
    this.limitByWheelTorque(isBraking, dt);
    this.applyFrictionCircle(driftIntent);

    const longitudinalForce = this.longitudinalGrip * this.load;
    const rollingCoefficient = this.settings.tire.rollingResistance + this.surfaceRollingResistance;
    const rollingResistance =
      -rollingCoefficient * this.load * clamp(this.forwardSpeed / ROLLING_RESISTANCE_SPEED, -1, 1);

    const fWheel = longitudinalForce + rollingResistance;
    const rWheel = this.lateralGrip * this.load;

    // Rotate wheel-frame forces into vehicle local frame (+X right, +Z forward)
    const steerRad = this.steerAngle * DEG_TO_RAD;
    const sinS = Math.sin(steerRad);
    const cosS = Math.cos(steerRad);
    // Wheel forward = (sinS, cosS), wheel right = (cosS, -sinS)
    this.forceLocalX = fWheel * sinS + rWheel * cosS;
    this.forceLocalZ = fWheel * cosS - rWheel * sinS;
  }

  updateContactVelocities(
    localVelX: number,
    localVelZ: number,
    yawRate: number,
    comX: number,
    comZ: number
  ): void {
    const tire = this.settings.tire;
    this.longitudinalPeakGrip = tire.longitudinal.peakValue() * this.surfaceGrip;
    this.lateralPeakGrip = tire.lateral.peakValue() * this.surfaceGrip;

    // v_point = v_cm + omega × r, with omega = (0, yawRate, 0) in left-handed VF (+yawRate turns right):
    // cross((0, yawRate, 0), (rx, 0, rz)) = (yawRate * rz, 0, -yawRate * rx)
    const rx = this.localMount.x - comX;
    const rz = this.localMount.z - comZ;
    const vx = localVelX + yawRate * rz;
    const vz = localVelZ - yawRate * rx;

    const steerRad = this.steerAngle * DEG_TO_RAD;
    const sinS = Math.sin(steerRad);
    const cosS = Math.cos(steerRad);
    this.forwardSpeed = vx * sinS + vz * cosS;
    this.sideSpeed = vx * cosS - vz * sinS;
  }

  simulate(
    driveTorque: number,
    drivelineInertia: number,
    brakeTorque: number,
    handbrakeTorque: number,
    spinBrake: number,
    assists: AssistState,
    dt: number
  ): void {
    this.driveTorque = driveTorque;
    this.drivelineInertia = drivelineInertia;

    // 1. Anti-lock brakes (ABS)
    this.isAntiLockActive = false;
    let isWithinPeak = false;
    if (assists.antiLock > 0 && this.isGrounded) {
      const lateral =
        this.lateralPeakGrip > 0 ? Math.min(Math.abs(this.corneringGrip) / this.lateralPeakGrip, 1) : 0;
      const share = Math.max(Math.sqrt(1 - lateral * lateral), MIN_CORNERING_BRAKE_SHARE);
      const peak = this.peakTorque() * lerp(1, share, assists.corneringBrakes);
      const limited = fade(brakeTorque, Math.min(brakeTorque, peak), assists.antiLock);
      this.isAntiLockActive = limited < brakeTorque && Math.abs(this.forwardSpeed) >= HOLD_SPEED;
      isWithinPeak = limited <= peak;
      brakeTorque = limited;

      if (this.isAntiLockActive && driveTorque * this.forwardSpeed < 0) {
        driveTorque = fade(driveTorque, 0, assists.antiLock);
        this.driveTorque = driveTorque;
      }
    }

    this.isAntiLocked = isWithinPeak && brakeTorque > 0 && brakeTorque >= handbrakeTorque;
    this.brakeTorque = Math.max(brakeTorque, handbrakeTorque);

    // 2. Tire force
    if (this.isGrounded) {
      this.applyTireForce(this.brakeTorque > 0, assists.driftGrip, assists.driftIntent, dt);
    } else {
      this.resetTire();
    }

    // 3. Wheel spin & inertia
    const inertia = this.inertia + drivelineInertia;
    if (this.isGrounded && !this.isSpinning) {
      this.angularVelocity = this.forwardSpeed / this.radius + (driveTorque / this.inertia) * dt;
    } else {
      let spin = this.hasOwnSpin ? this.angularVelocity : this.shownAngularVelocity;
      spin += ((driveTorque - this.longitudinalGrip * this.load * this.radius) / inertia) * dt;
      this.angularVelocity = this.isGrounded
        ? moveTowards(spin, this.forwardSpeed / this.radius, (spinBrake / inertia) * dt)
        : moveTowards(spin, 0, (AIRBORNE_DRAG_TORQUE / inertia) * dt);
    }

    this.hasOwnSpin = !this.isGrounded || this.isSpinning;

    // 4. Brake last (never spins backwards)
    this.angularVelocity = moveTowards(
      this.angularVelocity,
      0,
      (this.brakeTorque / (this.hasOwnSpin ? inertia : this.inertia)) * dt
    );

    // Visual angular velocity
    this.shownAngularVelocity = this.isRolling
      ? (this.forwardSpeed + this.slipRatio * Math.abs(this.forwardSpeed)) / this.radius
      : this.angularVelocity;
  }
}

// ============================================================================
// Axle (Ackermann, Wheel Steer Limit, TCS, LSD, Traction Brake)
// ============================================================================

class VFAxle {
  readonly settings: AxleSettings;
  readonly isRear: boolean;
  readonly left: VFWheel;
  readonly right: VFWheel;
  readonly peakSlip: number;
  readonly peakSlipAngle: number; // deg

  tractionScale = 1;
  tractionBrakeLevel = 0;
  tractionBrakeTorque = 0;
  tcsActive = false;

  constructor(settings: AxleSettings, isRear: boolean) {
    this.settings = settings;
    this.isRear = isRear;
    const slipSearch = new SlipSearch(settings.tire.longitudinal);
    this.left = new VFWheel(-1, settings, slipSearch);
    this.right = new VFWheel(1, settings, slipSearch);
    this.peakSlip = Math.max(settings.tire.longitudinal.peakTime(), 0.01);
    this.peakSlipAngle = settings.tire.lateral.peakTime() * 90;
  }

  reset(): void {
    this.tractionScale = 1;
    this.tractionBrakeLevel = 0;
    this.tractionBrakeTorque = 0;
    this.tcsActive = false;
    this.left.reset();
    this.right.reset();
  }

  steer(steer: number, minTurnRadius: number, turnCenter: number): void {
    const offset = this.settings.position - turnCenter;
    if (offset === 0 || steer === 0) {
      this.left.steerAngle = 0;
      this.right.steerAngle = 0;
      return;
    }

    const turnRadius = minTurnRadius / Math.abs(steer);
    const halfTrack = this.settings.trackWidth * 0.5;
    const inner = Math.atan2(offset, Math.max(0.25, turnRadius - halfTrack)) * RAD_TO_DEG;
    const outer = Math.atan2(offset, turnRadius + halfTrack) * RAD_TO_DEG;

    if (steer > 0) {
      this.left.steerAngle = outer;
      this.right.steerAngle = inner;
    } else {
      this.left.steerAngle = -inner;
      this.right.steerAngle = -outer;
    }
  }

  limitSteer(
    localVelX: number,
    localVelZ: number,
    yawRate: number,
    comX: number,
    comZ: number,
    strength: number,
    counterSteerStrength: number,
    counterSteerClosing: number
  ): void {
    for (const wheel of [this.left, this.right]) {
      const steerAngle = wheel.steerAngle;
      if (steerAngle === 0) continue;

      const rx = wheel.localMount.x - comX;
      const rz = wheel.localMount.z - comZ;
      const mountVx = localVelX + yawRate * rz;
      const mountVz = localVelZ - yawRate * rx;
      const speed = Math.hypot(mountVx, mountVz);

      const travelAngle =
        Math.atan2(mountVx * signPos(mountVz), Math.abs(mountVz)) * RAD_TO_DEG;

      let f = Math.max(strength, counterSteerStrength);
      f *=
        inverseLerp(STEER_LIMIT_START_SPEED, STEER_LIMIT_FULL_SPEED, speed) *
        inverseLerp(SIDEWAYS_ANGLE, SIDEWAYS_START_ANGLE, Math.abs(travelAngle));
      if (f === 0) continue;

      const closing = counterSteerClosing * signPos(steerAngle);
      let limited = clamp(
        steerAngle,
        travelAngle - this.peakSlipAngle - closing,
        travelAngle + this.peakSlipAngle - closing
      );
      limited = steerAngle > 0 ? clamp(limited, 0, steerAngle) : clamp(limited, steerAngle, 0);
      wheel.steerAngle = lerp(steerAngle, limited, f);
    }
  }

  private wheelSpin(wheel: VFWheel, driveTorque: number): number {
    return wheel.isGrounded ? Math.max(0, wheel.slipRatio * Math.sign(driveTorque)) : 0;
  }

  private updateTractionControl(driveTorque: number, assists: AssistState, dt: number): number {
    const spin = Math.max(this.wheelSpin(this.left, driveTorque), this.wheelSpin(this.right, driveTorque));
    const overload = Math.max(this.left.driveOverload, this.right.driveOverload);
    const grip = Math.min(
      1 - inverseLerp(TRACTION_SLIP_START * this.peakSlip, TRACTION_SLIP_FULL * this.peakSlip, spin),
      1 - inverseLerp(TRACTION_OVERLOAD_START, TRACTION_OVERLOAD_FULL, overload)
    );
    const target = lerp(grip, assists.driftDrive, assists.driftIntent);
    const rate = target < this.tractionScale ? TRACTION_CUT_RATE : TRACTION_RECOVER_RATE;
    this.tractionScale = moveTowards(this.tractionScale, target, rate * dt);
    return this.tractionScale;
  }

  private limitToPeak(driveTorque: number, driftIntent: number): number {
    const peak = 2 * Math.max(this.left.peakTorque(), this.right.peakTorque());
    const againstRoll = driveTorque * (this.left.forwardSpeed + this.right.forwardSpeed) < 0;
    if (peak <= 0 || Math.abs(driveTorque) <= peak || againstRoll) return driveTorque;
    return lerp(peak * Math.sign(driveTorque), driveTorque, driftIntent);
  }

  private limitSlip(torques: { left: number; right: number }, driveTorque: number): void {
    const direction = signPos(driveTorque);
    const difference =
      (this.left.turningAngularVelocity - this.right.turningAngularVelocity) * direction;
    const transfer =
      this.settings.limitedSlip *
      Math.abs(driveTorque) *
      0.5 *
      clamp(difference / LIMITED_SLIP_FULL_DIFFERENCE, -1, 1);
    torques.left -= transfer * direction;
    torques.right += transfer * direction;
  }

  private applyTractionBrake(
    torques: { left: number; right: number },
    wheelInertia: number,
    release: number,
    traction: number,
    dt: number
  ): { left: number; right: number } {
    const leftPeak = this.left.peakTorque();
    const rightPeak = this.right.peakTorque();
    const isLeftWeak = leftPeak < rightPeak;
    const weak = isLeftWeak ? this.left : this.right;
    const weakTorque = Math.abs(isLeftWeak ? torques.left : torques.right);
    const strongTorque = Math.abs(isLeftWeak ? torques.right : torques.left);
    const weakPeak = Math.min(leftPeak, rightPeak);
    const strongPeak = Math.max(leftPeak, rightPeak);

    const excess = Math.max(0, weakTorque - weakPeak);
    const strongOverload = strongPeak > 0 ? strongTorque / strongPeak : Infinity;
    const strength = (1 - inverseLerp(1, SPIN_OVERLOAD, strongOverload)) * (1 - release) * traction;
    const target =
      (weakTorque >= TRACTION_BRAKE_READY_SHARE * weakPeak || weak.hasOwnSpin) && strength > 0
        ? 1
        : 0;
    const rate =
      target > this.tractionBrakeLevel ? TRACTION_BRAKE_BUILD_RATE : TRACTION_BRAKE_RELEASE_RATE;
    this.tractionBrakeLevel = moveTowards(this.tractionBrakeLevel, target, rate * dt);

    const spinBrakes = { left: 0, right: 0 };
    if (weak.hasOwnSpin && weak.isGrounded) {
      const spin = Math.abs(weak.angularVelocity - weak.forwardSpeed / this.settings.wheelRadius);
      const spinBrake =
        (((weak.inertia + wheelInertia) * spin) / SPIN_STOP_TIME) *
        strength *
        this.tractionBrakeLevel;
      if (isLeftWeak) spinBrakes.left = spinBrake;
      else spinBrakes.right = spinBrake;
    }

    this.tractionBrakeTorque = excess * strength * this.tractionBrakeLevel;
    if (this.tractionBrakeTorque > 0) {
      if (isLeftWeak) torques.left = moveTowards(torques.left, 0, this.tractionBrakeTorque);
      else torques.right = moveTowards(torques.right, 0, this.tractionBrakeTorque);
    }
    return spinBrakes;
  }

  simulate(
    driveTorque: number,
    drivelineInertia: number,
    brakeTorque: number,
    handbrakeTorque: number,
    assists: AssistState,
    dt: number
  ): void {
    const rawTorque = driveTorque;
    this.tcsActive = false;
    if (assists.traction > 0 && this.settings.driveShare > 0) {
      driveTorque *= fade(1, this.updateTractionControl(driveTorque, assists, dt), assists.traction);
      driveTorque = fade(
        driveTorque,
        this.limitToPeak(driveTorque, assists.driftIntent),
        assists.traction
      );
      if (Math.abs(rawTorque) > 50 && Math.abs(driveTorque) < Math.abs(rawTorque) * 0.96) {
        this.tcsActive = true;
      }
    }

    const torques = { left: driveTorque * 0.5, right: driveTorque * 0.5 };
    const isLeftSpinning = this.left.hasOwnSpin;
    const isRightSpinning = this.right.hasOwnSpin;
    if (this.settings.limitedSlip > 0 && (isLeftSpinning || isRightSpinning)) {
      this.limitSlip(torques, driveTorque);
    }

    const wheelInertia = drivelineInertia * (isLeftSpinning && isRightSpinning ? 0.5 : 0.25);

    this.tractionBrakeTorque = 0;
    let spinBrakes = { left: 0, right: 0 };
    if (assists.traction > 0 && this.settings.driveShare > 0) {
      spinBrakes = this.applyTractionBrake(
        torques,
        wheelInertia,
        assists.tractionBrakeRelease,
        assists.traction,
        dt
      );
    }

    this.left.simulate(
      torques.left,
      wheelInertia,
      brakeTorque,
      handbrakeTorque,
      spinBrakes.left,
      assists,
      dt
    );
    this.right.simulate(
      torques.right,
      wheelInertia,
      brakeTorque,
      handbrakeTorque,
      spinBrakes.right,
      assists,
      dt
    );
  }
}

// ============================================================================
// Steering Assist (Steer Limit)
// ============================================================================

class VFSteerLimit {
  private reach = BASE_REACH;
  readonly peakGrip: number;
  readonly peakSlipAngle: number;
  readonly minTurnRadius: number;
  readonly rollGrip: number;

  constructor(peakGrip: number, peakSlipAngle: number, minTurnRadius: number, rollGrip: number) {
    this.peakGrip = peakGrip;
    this.peakSlipAngle = peakSlipAngle;
    this.minTurnRadius = minTurnRadius;
    this.rollGrip = rollGrip;
  }

  reset(): void {
    this.reach = BASE_REACH;
  }

  private updateReach(steer: number, gripSteer: number, rearSlip: number, dt: number): void {
    const room = lerp(MAX_REACH, BASE_REACH, inverseLerp(REAR_GRIP, REAR_SLIDING, rearSlip));
    const asksMore = Math.abs(steer) > this.reach * gripSteer;
    const target = asksMore ? room : BASE_REACH;
    const rate = target > this.reach ? REACH_GROWTH : room < this.reach ? REACH_BACK : REACH_DECAY;
    this.reach = clamp(moveTowards(this.reach, target, rate * dt), BASE_REACH, MAX_REACH);
  }

  limit(
    steer: number,
    localVelX: number,
    localVelZ: number,
    yawRate: number,
    rearSlipAngle: number,
    driftIntent: number,
    counterSteer: number,
    dt: number,
    gripScale = 1
  ): number {
    const speedSquared = Math.max(localVelX * localVelX + localVelZ * localVelZ, MIN_SPEED_SQUARED);
    // Aero downforce raises the lateral-accel ceiling with v^2, so the
    // steer limit no longer collapses to nothing at high speed
    // (Hugo 2026-12-28: tires felt grip-less at high speed).
    const gripSteer = (this.peakGrip * gripScale * GRAVITY * this.minTurnRadius) / speedSquared;
    this.updateReach(steer, gripSteer, rearSlipAngle / Math.max(this.peakSlipAngle, 0.5), dt);

    const maxSteer = this.reach * gripSteer;
    let limited = clamp(steer, -maxSteer, maxSteer);

    if (localVelZ > MIN_LEAD_SPEED) {
      const yawingSteer = (yawRate * this.minTurnRadius) / localVelZ;
      const led = limited + LEAD * (limited - yawingSteer);
      limited = steer > 0 ? clamp(led, 0, steer) : clamp(led, steer, 0);
    }

    limited = lerp(limited, steer, counterSteer);
    limited = lerp(limited, steer, driftIntent);

    const rollSteer = (this.rollGrip * gripScale * GRAVITY * this.minTurnRadius) / speedSquared;
    return clamp(limited, -rollSteer, rollSteer);
  }
}

// ============================================================================
// Combustion Engine + Automatic Clutch + Gearbox
// ============================================================================

class VFCombustionDrive {
  readonly engine: EngineSettings;
  readonly gearbox: GearboxSettings;
  gear = 1;
  rpm: number;
  isAtLimiter = false;
  shiftTimer = 0;
  shiftCutTimer = 0;
  throttleResponse = 0;
  didUpshift = false;
  didDownshift = false;

  constructor(engine: EngineSettings, gearbox: GearboxSettings) {
    this.engine = engine;
    this.gearbox = gearbox;
    this.rpm = engine.idleRpm;
  }

  reset(): void {
    this.gear = 1;
    this.rpm = this.engine.idleRpm;
    this.isAtLimiter = false;
    this.shiftTimer = 0;
    this.shiftCutTimer = 0;
    this.throttleResponse = 0;
    this.didUpshift = false;
    this.didDownshift = false;
  }

  gearRatio(): number {
    const g = this.gearbox;
    return (this.gear < 0 ? -g.reverseRatio : g.gearRatios[this.gear - 1]) * g.finalDriveRatio;
  }

  get inertia(): number {
    const r = this.gearRatio();
    return this.engine.inertia * r * r;
  }

  launchRpm(): number {
    return lerp(this.engine.idleRpm, this.engine.maxRpm, Math.min(0.36, this.engine.torqueCurve.peakTime() * 0.72));
  }

  private selectDirection(travelSpeed: number, throttle: number): void {
    if (throttle < 0 && this.gear > 0 && travelSpeed < DIRECTION_CHANGE_SPEED) {
      this.gear = -1;
    } else if (throttle > 0 && this.gear < 0 && travelSpeed > -DIRECTION_CHANGE_SPEED) {
      this.gear = 1;
    }
  }

  private shiftAutomatically(
    drivenRollingSpeed: number,
    driftIntent: number,
    drivenPeakSlip: number,
    dt: number
  ): void {
    this.shiftTimer = Math.max(0, this.shiftTimer - dt);
    this.shiftCutTimer = Math.max(0, this.shiftCutTimer - dt);
    if (this.shiftTimer > 0 || this.gear < 0) return;

    const roadRpm = Math.abs(drivenRollingSpeed * this.gearRatio()) * RAD_PER_SEC_TO_RPM;
    const { maxRpm } = this.engine;
    const g = this.gearbox;

    const isHeldByLimiter =
      this.isAtLimiter &&
      driftIntent <= 0 &&
      roadRpm * (1 + drivenPeakSlip) > maxRpm - LIMITER_BAND;

    if (
      this.gear < g.gearRatios.length &&
      (roadRpm > Math.min(g.shiftUpRpm, maxRpm) || isHeldByLimiter)
    ) {
      this.gear++;
      this.shiftTimer = 0.24;
      // Realistic crisp DCT / ZF8 torque interruption on upshift (~115 ms) so every gear shift feels alive!
      this.shiftCutTimer = 0.115;
      this.didUpshift = true;
    } else if (roadRpm < g.shiftDownRpm && this.gear > 1) {
      this.gear--;
      this.shiftTimer = 0.22;
      this.shiftCutTimer = 0.06;
      this.didDownshift = true;
    }
  }

  simulate(
    travelSpeed: number,
    hasDrivenGroundContact: boolean,
    drivenWheelSpeed: number,
    drivenTurningSpeed: number,
    drivenRollingSpeed: number,
    driftIntent: number,
    drivenPeakSlip: number,
    inputThrottle: number,
    dt: number
  ): number {
    this.selectDirection(travelSpeed, inputThrottle);
    if (hasDrivenGroundContact) {
      this.shiftAutomatically(drivenRollingSpeed, driftIntent, drivenPeakSlip, dt);
    }

    const ratio = this.gearRatio();
    const gearboxRpm = drivenWheelSpeed * ratio * RAD_PER_SEC_TO_RPM;
    const gearboxSpeed = Math.abs(gearboxRpm);
    const rawThrottle = clamp01(inputThrottle * Math.sign(ratio));

    // Smooth engine intake/throttle spool response (eliminates instant step-function electric feel on launch!)
    const respRate = rawThrottle > this.throttleResponse ? 7.8 : 15.0;
    this.throttleResponse = moveTowards(this.throttleResponse, rawThrottle, respRate * dt);
    const throttle = this.throttleResponse;

    const { idleRpm, maxRpm } = this.engine;
    const clutchReleaseRpm = idleRpm * CLUTCH_RELEASE_FACTOR;

    this.rpm = clamp(this.rpm, idleRpm, maxRpm);
    this.isAtLimiter = false;

    let throttleTorque =
      this.engine.torqueCurve.evaluate(inverseLerp(idleRpm, maxRpm, this.rpm)) *
      this.engine.maxTorque *
      throttle;

    // Brief realistic torque cut during gear shift (smooth drop & crisp re-engagement)
    const isShiftCut = this.shiftCutTimer > 0;
    if (isShiftCut) {
      throttleTorque *= 0.12;
    }

    const clutch = clamp01(rawThrottle / CLUTCH_CLOSED_THROTTLE);
    const engineBrake =
      this.engine.engineBrakeTorque *
      (1 - throttle) *
      inverseLerp(clutchReleaseRpm, maxRpm * FULL_ENGINE_BRAKE_SHARE, gearboxSpeed) *
      Math.sign(gearboxRpm);

    if (rawThrottle > 0 && clutch >= 1) {
      const wheelRpm = Math.abs(drivenTurningSpeed * ratio * RAD_PER_SEC_TO_RPM);
      if (isShiftCut) {
        // Match engine RPM swiftly down/up to the new gear's road RPM during the shift cut
        this.rpm = moveTowards(this.rpm, Math.max(wheelRpm, idleRpm), 14500 * dt);
      } else {
        // Smooth progressive torque-converter / launch clutch flare (no 1-frame teleport to 2734 RPM!)
        const targetLaunchRpm = lerp(idleRpm + 380, this.launchRpm(), throttle);
        const targetRpm = Math.max(wheelRpm, targetLaunchRpm);
        const rpmRate = targetRpm > this.rpm ? 5800 : 8800;
        this.rpm = moveTowards(this.rpm, targetRpm, rpmRate * dt);
      }
      this.isAtLimiter = wheelRpm > maxRpm - LIMITER_BAND;
      if (this.isAtLimiter) {
        throttleTorque *= inverseLerp(maxRpm, maxRpm - LIMITER_BAND, wheelRpm);
      }
    } else if (rawThrottle > 0) {
      this.rpm += throttleTorque * REV_UP_RATE * dt;
      this.rpm = moveTowards(
        this.rpm,
        Math.max(gearboxSpeed, idleRpm),
        clutch * CLUTCH_PULL_RATE * dt
      );
    } else if (gearboxSpeed > clutchReleaseRpm) {
      this.rpm = moveTowards(this.rpm, gearboxSpeed, COAST_RATE * dt);
    } else {
      this.rpm = moveTowards(this.rpm, idleRpm, IDLE_RETURN_RATE * dt);
    }

    this.rpm = clamp(this.rpm, idleRpm, maxRpm);

    // Progressive launch clutch slip torque modulation at very low road speed so takeoff feels organic
    const launchSlipBlend =
      Math.abs(this.gear) === 1 && Math.abs(travelSpeed) < 3.5
        ? lerp(0.58, 1.0, inverseLerp(0, 3.2, Math.abs(travelSpeed)))
        : 1.0;

    // Authentic ~13% gearbox/differential/driveline mechanical efficiency loss (flywheel -> wheels)
    const drivetrainEfficiency = 0.87;
    return (throttleTorque * clutch * launchSlipBlend * drivetrainEfficiency - engineBrake) * ratio;
  }
}

// ============================================================================
// Complete Vehicle Fundamentals Simulator
// ============================================================================

export interface VFStepOutput {
  x: number;
  z: number;
  vx: number;
  vz: number;
  yaw: number; // Three.js yaw (+left)
  yawRate: number; // Three.js yawRate (+left)
  pitch: number;
  roll: number;
  heave: number;
  heaveVel: number;
  steerRad: number; // Three.js visual front steer (+left)
  speedForward: number; // m/s
  rpm: number;
  gear: number; // -1 for R, 1..8 for forward
  isReversing: boolean;
  isBraking: boolean;
  absActive: boolean;
  tcsActive: boolean;
  tireSlip: number; // 0..1
  rearWheelSpin: number; // 0..1
  driftAngleDeg: number; // signed deg
  longG: number;
  latG: number;
  wheelCompression: [number, number, number, number];
  wheelGroundY: [number, number, number, number];
  /** Per-corner tire contact (FL, FR, RL, RR): false = wheel airborne
   *  past full droop, zero load, zero grip. */
  wheelGrounded: [boolean, boolean, boolean, boolean];
  /** Per-corner vertical tire load (N), 0 when airborne. */
  wheelLoadN: [number, number, number, number];
  pendingSuspensionThump: number;
  didUpshift: boolean;
  didDownshift: boolean;
}

const slideAngleOf = (vx: number, vz: number): number =>
  Math.atan2(Math.abs(vx), Math.abs(vz)) * RAD_TO_DEG;

const forwardShare = (travelSpeed: number): number =>
  lerp(1, REVERSE_STEERING_HELP, inverseLerp(-REVERSE_FADE_START, -REVERSE_FADE_END, travelSpeed));

export class VehicleFundamentalsSim {
  readonly settings: VehicleSettings;
  readonly frontAxle: VFAxle;
  readonly rearAxle: VFAxle;
  readonly axles: [VFAxle, VFAxle];
  readonly drive: VFCombustionDrive;
  readonly steerLimit: VFSteerLimit;

  private readonly driveShareTotal: number;
  private readonly hasDrivenFrontAxle: boolean;
  private readonly hasDrivenRearAxle: boolean;
  private readonly peakSlipAngle: number;
  private readonly drivenPeakSlip: number;
  private readonly rollGrip: number;

  // World-space planar rigid-body state (Three.js world: +Z forward at yaw=0, +X left at yaw=0)
  x = 0;
  z = 0;
  vx = 0;
  vz = 0;
  yaw = 0; // Three.js yaw (+left)
  vfYawRate = 0; // VF yaw rate (rad/s, +right)

  // Suspension body state
  pitch = 0;
  pitchVel = 0;
  roll = 0;
  rollVel = 0;
  heave = 0;
  heaveVel = 0;
  private prevWheelGroundY: [number, number, number, number] = [0, 0, 0, 0];
  wheelGroundY: [number, number, number, number] = [0, 0, 0, 0];
  wheelCompression: [number, number, number, number] = [0, 0, 0, 0];
  wheelGrounded: [boolean, boolean, boolean, boolean] = [true, true, true, true];
  wheelLoadN: [number, number, number, number] = [0, 0, 0, 0];
  private prevDeflection: [number, number, number, number] = [0, 0, 0, 0];
  private prevContactCount = 4;

  // Vehicle Fundamentals assist & speed states
  /** Active-spoiler aero set by the controller (Hyper GT; 0 = inert). */
  spoilerDownforceN = 0;
  /** Aero downforce (N) at speed: ClA ~ 1.1x drag area for these
   *  sports cars, capped; ~1.3 kN at 200 km/h, ~2 kN at 250. */
  aeroDownforceN(speedMs: number): number {
    const clA = Math.min(1.0, this.settings.dragArea * 1.1);
    return 0.5 * AIR_DENSITY * clA * speedMs * speedMs;
  }
  aeroGripScale(speedMs: number): number {
    const weight = this.settings.mass * GRAVITY;
    return 1 + Math.min(0.35, this.aeroDownforceN(speedMs) / weight);
  }
  spoilerDragN = 0;
  speedForward = 0;
  travelSpeed = 0;
  slideAngle = 0;
  private previousSlideAngle = 0;
  driftIntent = 0;
  driftControl = 0;
  private counterSteerSide = 1;
  private rearCounterSteered = 0;
  private handbrakeHeld = 0;
  private handbrakeSpeed = 0;
  private burnoutToRear = 0;
  private lastLongAccel = 0;
  private lastLatAccel = 0; // +right in VF

  // Telemetry outputs
  longG = 0;
  latG = 0;
  tireSlip = 0;
  rearWheelSpin = 0;
  driftAngleDeg = 0;
  absActive = false;
  tcsActive = false;
  isBraking = false;
  isReversing = false;
  visualSteerRad = 0;
  pendingSuspensionThump = 0;

  constructor(settings: VehicleSettings = BMW_M4_VF_SETTINGS) {
    this.settings = settings;
    this.frontAxle = new VFAxle(settings.frontAxle, false);
    this.rearAxle = new VFAxle(settings.rearAxle, true);
    this.axles = [this.frontAxle, this.rearAxle];
    this.drive = new VFCombustionDrive(settings.engine, settings.gearbox);

    this.driveShareTotal = settings.frontAxle.driveShare + settings.rearAxle.driveShare;
    this.hasDrivenFrontAxle = settings.frontAxle.driveShare > 0;
    this.hasDrivenRearAxle = settings.rearAxle.driveShare > 0;

    const minLatPeakGrip = Math.min(
      settings.frontAxle.tire.lateral.peakValue(),
      settings.rearAxle.tire.lateral.peakValue()
    );
    this.peakSlipAngle = Math.min(this.frontAxle.peakSlipAngle, this.rearAxle.peakSlipAngle);
    this.drivenPeakSlip = this.hasDrivenRearAxle
      ? this.rearAxle.peakSlip
      : this.frontAxle.peakSlip;

    const narrowestTrack = Math.min(settings.frontAxle.trackWidth, settings.rearAxle.trackWidth);
    const rolloverThreshold = narrowestTrack / (2 * Math.max(settings.centerOfMass.y, 0.01));
    this.rollGrip =
      rolloverThreshold < minLatPeakGrip ? ROLL_MARGIN * rolloverThreshold : Infinity;

    this.steerLimit = new VFSteerLimit(
      minLatPeakGrip,
      this.peakSlipAngle,
      settings.turningCircle * 0.5,
      this.rollGrip
    );
  }

  /**
   * Surface grip scale (1 = dry tarmac, ~0.38 = packed snow) plus extra
   * rolling-resistance coefficient. Written to every wheel; survives
   * resetPose (wheel.reset does not touch surface fields).
   */
  setSurfaceGrip(gripScale: number, extraRollingResistance = 0): void {
    const grip = Math.max(0.05, Math.min(1.2, gripScale));
    for (const axle of this.axles) {
      for (const wheel of [axle.left, axle.right]) {
        wheel.surfaceGrip = grip;
        wheel.surfaceRollingResistance = Math.max(0, extraRollingResistance);
      }
    }
  }

  resetPose(
    x = 0,
    z = 0,
    yaw = 0,
    vx = 0,
    vz = 0,
    yawRateThree = 0,
    rideHeightM = 0,
    groundY = 0
  ): void {
    this.x = x;
    this.z = z;
    this.vx = vx;
    this.vz = vz;
    this.yaw = yaw;
    this.vfYawRate = -yawRateThree;

    this.pitch = 0;
    this.pitchVel = 0;
    this.roll = 0;
    this.rollVel = 0;
    this.heave = groundY + rideHeightM;
    this.heaveVel = 0;
    this.prevWheelGroundY = [groundY, groundY, groundY, groundY];
    this.wheelGroundY = [groundY, groundY, groundY, groundY];
    this.wheelCompression = [0, 0, 0, 0];
    this.wheelGrounded = [true, true, true, true];
    this.wheelLoadN = [0, 0, 0, 0];
    this.prevDeflection = [0, 0, 0, 0];
    this.prevContactCount = 4;

    const fx = Math.sin(yaw);
    const fz = Math.cos(yaw);
    this.speedForward = vx * fx + vz * fz;
    this.travelSpeed = this.speedForward;
    this.slideAngle = 0;
    this.previousSlideAngle = 0;
    this.driftIntent = 0;
    this.driftControl = 0;
    this.counterSteerSide = 1;
    this.rearCounterSteered = 0;
    this.handbrakeHeld = 0;
    this.handbrakeSpeed = 0;
    this.burnoutToRear = 0;
    this.lastLongAccel = 0;
    this.lastLatAccel = 0;
    this.longG = 0;
    this.latG = 0;
    this.tireSlip = 0;
    this.rearWheelSpin = 0;
    this.driftAngleDeg = 0;
    this.absActive = false;
    this.tcsActive = false;
    this.isBraking = false;
    this.isReversing = false;
    this.visualSteerRad = 0;
    this.pendingSuspensionThump = 0;

    this.frontAxle.reset();
    this.rearAxle.reset();
    this.drive.reset();
    this.steerLimit.reset();
  }

  private get hasDrivenGroundContact(): boolean {
    for (const axle of this.axles) {
      if (axle.settings.driveShare > 0 && (axle.left.isGrounded || axle.right.isGrounded)) {
        return true;
      }
    }
    return false;
  }

  private weightedDrivenSpeed(getter: (w: VFWheel) => number): number {
    if (this.driveShareTotal <= 0) return 0;
    let sum = 0;
    for (const axle of this.axles) {
      const share = axle.settings.driveShare / this.driveShareTotal;
      if (share > 0) {
        sum += share * 0.5 * (getter(axle.left) + getter(axle.right));
      }
    }
    return sum;
  }

  private rearSlipAngle(): number {
    return Math.max(this.rearAxle.left.slipAngleDeg, this.rearAxle.right.slipAngleDeg);
  }

  private updateDriftIntent(
    slideRequest: number,
    localVelX: number,
    localVelZ: number,
    rearSlideAngle: number,
    dt: number
  ): void {
    if (slideRequest > 0) {
      this.driftIntent = moveTowards(this.driftIntent, 1, DRIFT_INTENT_RISE * slideRequest * dt);
      return;
    }
    const isSliding =
      localVelX * localVelX + localVelZ * localVelZ > MIN_SLIDE_SPEED_SQUARED &&
      rearSlideAngle >= this.peakSlipAngle;
    if (!isSliding) {
      this.driftIntent = moveTowards(this.driftIntent, 0, DRIFT_INTENT_FALL * dt);
    }
  }

  private updateDriftControl(
    input: VFInput,
    localVelX: number,
    localVelZ: number,
    rearVelX: number,
    rearVelZ: number,
    rearSlideAngle: number,
    slideRate: number,
    dt: number
  ): void {
    const minSlide = lerp(
      CONTROL_MIN_SLIDE,
      HOLD_MIN_SLIDE,
      this.driftIntent * this.settings.assists.drift
    );
    const isSliding =
      localVelX * localVelX + localVelZ * localVelZ > MIN_SLIDE_SPEED_SQUARED &&
      rearSlideAngle >= minSlide;
    const towardsSlide = input.steer * signPos(rearVelX) * signPos(rearVelZ);
    const backsOff =
      input.brake > 0.1 || input.throttle < LIFT_THROTTLE || (towardsSlide < -0.5 && slideRate > 0);
    if (!isSliding || backsOff) {
      this.driftControl = moveTowards(this.driftControl, 0, CONTROL_DROP * dt);
      return;
    }
    if (towardsSlide > 0.5 && input.throttle >= CONTROL_THROTTLE) {
      const rise = this.driftIntent > 0.5 ? CONTROL_RISE_TRIGGERED : CONTROL_RISE_UNTRIGGERED;
      this.driftControl = moveTowards(this.driftControl, 1, rise * dt);
    }
  }

  private counterSteerShare(
    steer: number,
    rearCounterSlide: number,
    localVelX: number,
    localVelZ: number,
    dt: number
  ): number {
    const rearShare = inverseLerp(0, COUNTER_STEER_FADE_ANGLE, rearCounterSlide);
    if (rearShare > 0) this.counterSteerSide = signPos(steer);

    this.rearCounterSteered = Math.max(
      rearShare,
      moveTowards(this.rearCounterSteered, 0, dt / COUNTER_STEER_MEMORY)
    );
    const heading = Math.atan2(Math.abs(localVelX), localVelZ) * RAD_TO_DEG;
    const share = steer * this.counterSteerSide > 0 ? this.rearCounterSteered : 0;
    return share * inverseLerp(BACKWARDS_ANGLE, SPINNING_ANGLE, heading);
  }

  private driftDrive(
    counterSteer: number,
    localVelX: number,
    localVelZ: number,
    slideRate: number
  ): number {
    if (localVelX * localVelX + localVelZ * localVelZ < MIN_SLIDE_SPEED_SQUARED) return 1;
    const slide = this.slideAngle + DRIFT_LOOK_AHEAD * Math.max(0, slideRate);
    const control = this.driftControl * this.settings.assists.drift;
    const holdAngle = lerp(DRIFT_HOLD_ANGLE, CONTROLLED_HOLD_ANGLE, control);
    const maxAngle = lerp(DRIFT_MAX_ANGLE, CONTROLLED_MAX_ANGLE, control);
    const floor = lerp(DRIFT_DRIVE_FLOOR, CONTROLLED_DRIVE_FLOOR, control);
    const share = lerp(1, floor, inverseLerp(holdAngle, maxAngle, slide));
    return lerp(1, share, counterSteer);
  }

  private limitHandbrake(
    handbrake: number,
    localVelX: number,
    localVelZ: number,
    yawRate: number,
    slideRate: number,
    dt: number
  ): number {
    if (handbrake <= 0) {
      this.handbrakeHeld = 0;
      return handbrake;
    }
    const speed = Math.hypot(localVelX, localVelZ);
    if (this.handbrakeHeld === 0) this.handbrakeSpeed = speed;
    this.handbrakeHeld += dt;

    if (this.settings.assists.drift > 0) {
      const strength =
        inverseLerp(HANDBRAKE_LIMIT_START_SPEED, HANDBRAKE_LIMIT_FULL_SPEED, this.handbrakeSpeed) *
        (1 - inverseLerp(HANDBRAKE_LIMIT_HOLD_START, HANDBRAKE_LIMIT_HOLD_END, this.handbrakeHeld)) *
        this.settings.assists.drift;
      const slide = this.slideAngle + HANDBRAKE_LOOK_AHEAD * Math.max(0, slideRate);
      const share =
        1 - inverseLerp(HANDBRAKE_CATCH_ANGLE - HANDBRAKE_LET_GO_BAND, HANDBRAKE_CATCH_ANGLE, slide);
      handbrake *= lerp(1, share, strength);
    }

    if (this.settings.assists.steering > 0 && this.rollGrip < Infinity) {
      const lateral = (Math.abs(yawRate) * speed) / (this.rollGrip * GRAVITY);
      handbrake *= lerp(1, 1 - inverseLerp(ROLL_HANDBRAKE_FROM, 1, lateral), this.settings.assists.steering);
    }

    return handbrake;
  }

  /**
   * Step the complete Vehicle Fundamentals simulation by `dt` seconds
   * using fixed 120 Hz substeps.
   */
  step(
    dt: number,
    controls: { throttle: number; brake: number; steer: number; handbrake: boolean },
    suspensionTuning: SuspensionTuning,
    sampleGroundY: (wx: number, wz: number) => number,
    worldHalfExtentX = 210,
    worldMinZ = -160,
    worldMaxZ = 240,
    options?: { bellyCollision?: boolean }
  ): VFStepOutput {
    const s = this.settings;
    const com = s.centerOfMass;
    const L = s.frontAxle.position - s.rearAxle.position;
    const Lf = s.frontAxle.position - com.z;
    const Lr = com.z - s.rearAxle.position;
    const minTurnRadius = s.turningCircle * 0.5;

    // Map DrivingControls (gas/brake/handbrake + Three.js steer +left) -> VFInput
    // Gas+Brake+Reverse auto-handling via travelSpeed:
    const rawGas = clamp01(controls.throttle);
    const rawBrake = clamp01(controls.brake);
    const rawHandbrake = controls.handbrake ? 1 : 0;
    const vfSteerRaw = clamp(-controls.steer, -1, 1); // Three.js +left -> VF +right

    let vfThrottle = 0;
    let vfBrake = 0;
    let vfBurnout = 0;

    if (rawGas > 0.02 && rawHandbrake > 0.5 && Math.abs(this.travelSpeed) < 2.0) {
      // Stationary burnout (line lock): gas + handbrake
      vfThrottle = rawGas;
      vfBrake = 1;
      vfBurnout = 1;
    } else if (rawGas > 0.02) {
      if (this.travelSpeed < -0.5) {
        vfBrake = rawGas;
      } else {
        vfThrottle = rawGas;
      }
    }

    if (rawBrake > 0.02) {
      if (this.travelSpeed > 0.45) {
        vfBrake = Math.max(vfBrake, rawBrake);
      } else {
        // Reverse via negative throttle (Vehicle Fundamentals Gearbox chapter)
        vfThrottle = -rawBrake;
      }
    }

    const input: VFInput = {
      throttle: clamp(vfThrottle, -1, 1),
      brake: clamp01(vfBrake),
      handbrake: vfBurnout > 0 ? 0 : rawHandbrake,
      burnout: vfBurnout,
      steer: vfSteerRaw,
    };

    const substeps = Math.max(2, Math.min(8, Math.ceil(dt * 120)));
    const h = dt / substeps;

    this.drive.didUpshift = false;
    this.drive.didDownshift = false;
    this.pendingSuspensionThump = 0;

    let anyAbs = false;
    let anyTcs = false;
    let peakTireSlip = 0;
    let peakRearSpin = 0;

    const rideHeightM = suspensionTuning.rideHeightCm / 100;
    const trackAddM = suspensionTuning.trackWidthCm / 100;
    const fTrackHalf = s.frontAxle.trackWidth * 0.5 + trackAddM;
    const rTrackHalf = s.rearAxle.trackWidth * 0.5 + trackAddM;

    // Update wheel local mounts to reflect live track width tuning
    this.frontAxle.left.localMount.x = -fTrackHalf;
    this.frontAxle.right.localMount.x = fTrackHalf;
    this.rearAxle.left.localMount.x = -rTrackHalf;
    this.rearAxle.right.localMount.x = rTrackHalf;

    for (let stepIdx = 0; stepIdx < substeps; stepIdx++) {
      // Basis in Three.js world (+Z forward at yaw=0, +X left at yaw=0):
      // Forward = (sin(yaw), cos(yaw)), Left = (cos(yaw), -sin(yaw)), Right = (-cos(yaw), sin(yaw))
      const fx = Math.sin(this.yaw);
      const fz = Math.cos(this.yaw);
      const rx = -Math.cos(this.yaw);
      const rz = Math.sin(this.yaw);

      // 1-2. Local velocities in VF frame (+X right, +Z forward)
      let localVelZ = this.vx * fx + this.vz * fz;
      let localVelX = this.vx * rx + this.vz * rz;

      // Rear axle velocity: v_rear = v_cm + omega × (0, 0, rearZ - comZ)
      const rearZOffset = s.rearAxle.position - com.z;
      const rearVelX = localVelX + this.vfYawRate * rearZOffset;
      const rearVelZ = localVelZ;

      this.slideAngle = slideAngleOf(localVelX, localVelZ);
      const rearSlideAngle = slideAngleOf(rearVelX, rearVelZ);
      const slideRate = (this.slideAngle - this.previousSlideAngle) / h;
      this.previousSlideAngle = this.slideAngle;

      // 3. Driver intent: driftIntent, driftControl, counterSteerShare
      const speed = Math.hypot(localVelX, localVelZ);
      const burnoutSlide =
        input.burnout * Math.max(input.brake, inverseLerp(BURNOUT_SLIDE_END_SPEED, BURNOUT_SLIDE_SPEED, speed));
      this.updateDriftIntent(Math.max(input.handbrake, burnoutSlide), localVelX, localVelZ, rearSlideAngle, h);
      this.updateDriftControl(
        input,
        localVelX,
        localVelZ,
        rearVelX,
        rearVelZ,
        rearSlideAngle,
        slideRate,
        h
      );
      const rearCounterSlide = input.steer * rearVelX * rearVelZ > 0 ? rearSlideAngle : 0;
      const counterSteer = this.counterSteerShare(
        input.steer,
        rearCounterSlide,
        localVelX,
        localVelZ,
        h
      );

      // 4a. Steering assist on the input
      const steering = s.assists.steering * forwardShare(this.travelSpeed);
      const driftAssist = s.assists.drift;
      let steer = input.steer;
      if (steering > 0) {
        const freeCounterSteer =
          counterSteer *
          inverseLerp(0.5 * this.peakSlipAngle, this.peakSlipAngle, Math.max(rearCounterSlide, this.slideAngle));
        const limited = this.steerLimit.limit(
          steer,
          localVelX,
          localVelZ,
          this.vfYawRate,
          this.rearSlipAngle(),
          this.driftIntent,
          freeCounterSteer,
          h,
          this.aeroGripScale(speed)
        );
        steer = fade(steer, limited, steering);
      }

      // 4b. Per axle: Ackermann steer -> per-wheel slip-angle limit
      for (const axle of this.axles) {
        axle.steer(steer, minTurnRadius, s.turnCenter);
        if (steering > 0) {
          let closing = counterSteer * Math.max(0, -slideRate) * COUNTER_STEER_LEAD;
          if (counterSteer > 0 && driftAssist > 0) {
            const hold =
              this.driftControl *
              inverseLerp(LIFT_THROTTLE, CONTROL_THROTTLE, input.throttle) *
              driftAssist *
              inverseLerp(0, this.peakSlipAngle, rearSlideAngle);
            const slideAhead = this.slideAngle + HOLD_LOOK_AHEAD * Math.max(0, slideRate);
            closing += counterSteer * hold * HOLD_GAIN * Math.max(0, HOLD_SLIDE_ANGLE - slideAhead);
          }
          axle.limitSteer(
            localVelX,
            localVelZ,
            this.vfYawRate,
            com.x,
            com.z,
            (1 - this.driftIntent) * steering,
            counterSteer * steering,
            closing
          );
        }
      }

      // 4c. Wheel contacts, suspension loads & dynamic weight transfer + anti-roll bar
      // Multi-point contact-patch sampling at the predicted end-of-
      // substep hub positions (kills the one-substep stale sample).
      // One centre sample per wheel let the tire flank sink ~18 cm
      // into suspension-lane ribs before the hub reacted; the patch
      // max over the tire circle (effGround) is what the hub rides
      // on, while the mean patch height drives the sprung-body
      // target so a sharp edge cannot catapult the car.
      const nlx = -rx; // Three.js +left
      const nlz = -rz;
      const predX = this.x + this.vx * h;
      const predZ = this.z + this.vz * h;
      const yawRateThree = -this.vfYawRate;
      const cornerDefs = [
        { lx: fTrackHalf, lz: s.frontAxle.position, radius: s.frontAxle.wheelRadius, steerDeg: this.frontAxle.left.steerAngle },
        { lx: -fTrackHalf, lz: s.frontAxle.position, radius: s.frontAxle.wheelRadius, steerDeg: this.frontAxle.right.steerAngle },
        { lx: rTrackHalf, lz: s.rearAxle.position, radius: s.rearAxle.wheelRadius, steerDeg: 0 },
        { lx: -rTrackHalf, lz: s.rearAxle.position, radius: s.rearAxle.wheelRadius, steerDeg: 0 },
      ];
      const effG: [number, number, number, number] = [0, 0, 0, 0];
      const curG: [number, number, number, number] = [0, 0, 0, 0];
      for (let c = 0; c < 4; c++) {
        const def = cornerDefs[c];
        // Hub offset rotation over the substep: d/dt(L*lx + F*lz).
        const rotX = yawRateThree * h * (-fx * def.lx + nlx * def.lz);
        const rotZ = yawRateThree * h * (-fz * def.lx + nlz * def.lz);
        const hubX = predX + nlx * def.lx + fx * def.lz + rotX;
        const hubZ = predZ + nlz * def.lx + fz * def.lz + rotZ;
        // Patch frame rotated by yaw + front steer (VF steer +right
        // is Three.js -left).
        const wheelYaw = this.yaw - def.steerDeg * DEG_TO_RAD;
        const wfx = Math.sin(wheelYaw);
        const wfz = Math.cos(wheelYaw);
        const wlx = Math.cos(wheelYaw);
        const wlz = -Math.sin(wheelYaw);
        const R = def.radius;
        // v = h + circleLift is the ground height the hub must clear
        // for that patch point; effGround is its max. A sharp corner
        // (slat/rib edge) can poke between samples, so effGround gets
        // a margin proportional to the sharpest sample-to-sample jump.
        // The sprung-body target (curG) is the mean height over the
        // contact length: a top-biased value made the body ride at
        // crest height over periodic profiles with the wheels drooping
        // into every valley.
        let eff = -Infinity;
        let softSum = 0;
        let softCount = 0;
        let maxJump = 0;
        const hGrid: number[][] = [];
        for (let i = 0; i < PATCH_LONG_OFFSETS_M.length; i++) {
          const dLong = PATCH_LONG_OFFSETS_M[i];
          const circleLift = Math.sqrt(Math.max(0, R * R - dLong * dLong)) - R;
          const row: number[] = [];
          for (let j = 0; j < PATCH_LAT_OFFSETS_M.length; j++) {
            const dLat = PATCH_LAT_OFFSETS_M[j];
            const hSample = sampleGroundY(
              hubX + wfx * dLong + wlx * dLat,
              hubZ + wfz * dLong + wlz * dLat
            );
            const v = hSample + circleLift;
            row.push(hSample);
            if (v > eff) eff = v;
            if (Math.abs(dLong) <= 0.2) {
              softSum += hSample;
              softCount++;
            }
            if (i > 0) maxJump = Math.max(maxJump, Math.abs(hSample - hGrid[i - 1][j]));
            if (j > 0) maxJump = Math.max(maxJump, Math.abs(hSample - row[j - 1]));
          }
          hGrid.push(row);
        }
        effG[c] = eff + clamp(0.3 * maxJump, 0, 0.025);
        curG[c] = softSum / softCount;
      }
      const [gFL, gFR, gRL, gRR] = curG;
      const riseRates: [number, number, number, number] = [0, 0, 0, 0];
      for (let c = 0; c < 4; c++) {
        const riseRate = (curG[c] - this.prevWheelGroundY[c]) / Math.max(1e-4, h);
        riseRates[c] = clamp(riseRate, -4.5, 5.5);
        if (riseRate > 0.55) {
          const thump = clamp((riseRate - 0.4) * 0.28, 0.12, 1.0);
          if (thump > this.pendingSuspensionThump) this.pendingSuspensionThump = thump;
        }
        this.prevWheelGroundY[c] = curG[c];
        // Hub rides on the effective (patch-max) ground, not the centre.
        this.wheelGroundY[c] = effG[c];
      }

      // Static axle loads + dynamic longitudinal & lateral load transfer + anti-roll bar
      const staticFront = (s.mass * GRAVITY * Lr) / L;
      const staticRear = (s.mass * GRAVITY * Lf) / L;
      const longTransfer = (s.mass * this.lastLongAccel * com.y) / L;
      const aeroN = this.aeroDownforceN(speed);
      // No load floor: an axle can fully unload (braking lift, crest,
      // jump). Grip is mu * real vertical load, never a guaranteed
      // minimum — Hugo 2026-12-28: infinite suspension/grip, wheels
      // never left the ground.
      const fzFrontTotal = clamp(staticFront - longTransfer, 0, 15500) + aeroN * 0.4;
      const fzRearTotal =
        clamp(staticRear + longTransfer, 0, 15500) + this.spoilerDownforceN + aeroN * 0.6;

      const swayScale = clamp(suspensionTuning.swayBarStiffness, 0, 2.2);
      const latTransferF =
        ((s.mass * this.lastLatAccel * com.y) / (2 * fTrackHalf)) * (0.52 + 0.06 * swayScale);
      const latTransferR =
        ((s.mass * this.lastLatAccel * com.y) / (2 * rTrackHalf)) * (0.48 - 0.04 * swayScale);

      // Finite suspension travel per corner. Deflection d > 0 =
      // compression (ground above the arch rest plane), d < 0 =
      // extension toward droop. Past full droop the tire leaves the
      // ground: zero load, zero grip, free spin. Load factor follows
      // the spring (1 + d/staticDeflection) plus a mild damper term
      // and a progressive bump-stop past maxBumpTravelM, so a
      // delested wheel really loses grip and a compressed one gains
      // it — total load is conserved to first order on flat ground
      // (d = 0 everywhere), keeping 0-100/braking unchanged.
      const maxBumpTravel = s.maxBumpTravelM ?? 0.12;
      const cornerAxles = [s.frontAxle, s.frontAxle, s.rearAxle, s.rearAxle];
      const cornerStatic = [staticFront / 2, staticFront / 2, staticRear / 2, staticRear / 2];
      const baseLoad = [
        fzFrontTotal * 0.5 + latTransferF,
        fzFrontTotal * 0.5 - latTransferF,
        fzRearTotal * 0.5 + latTransferR,
        fzRearTotal * 0.5 - latTransferR,
      ];
      const cornerWheels = [
        this.frontAxle.left,
        this.frontAxle.right,
        this.rearAxle.left,
        this.rearAxle.right,
      ];
      let contactCount = 0;
      for (let c = 0; c < 4; c++) {
        const def = cornerDefs[c];
        const axleS = cornerAxles[c];
        const droop = clamp(
          axleS.suspensionTravel - maxBumpTravel,
          0.06,
          axleS.suspensionTravel > 0.38 ? 0.16 : 0.11
        );
        const d =
          effG[c] -
          (this.heave - rideHeightM - (def.lz - com.z) * this.pitch + def.lx * this.roll);
        const staticDefl = Math.max(0.04, cornerStatic[c] / Math.max(1000, axleS.springRate));
        const dRate = clamp((d - this.prevDeflection[c]) / Math.max(1e-4, h), -3, 3);
        this.prevDeflection[c] = d;
        // Gain < 1: pitch/roll/heave deflection already reflects the
        // analytic load transfer in baseLoad; counting it fully
        // would double-transfer (launch/braking grip). Delesting
        // toward droop still reaches zero at full extension.
        let loadFactor = 1 + (0.35 * d) / staticDefl;
        loadFactor += (axleS.damperRate * dRate * 0.2) / Math.max(500, cornerStatic[c]);
        if (d > maxBumpTravel) loadFactor += (d - maxBumpTravel) * 9; // progressive bump-stop
        loadFactor = clamp(loadFactor, 0, 2.4);
        const grounded = d > -droop && loadFactor > 0.03;
        if (grounded) contactCount++;
        this.wheelGrounded[c] = grounded;
        cornerWheels[c].isGrounded = grounded;
        cornerWheels[c].suspensionForce = grounded ? baseLoad[c] * loadFactor : 0;
      }
      // Conserve total vertical load over grounded wheels (weight +
      // aero + transfer): spring factors redistribute, they do not
      // create or destroy load while tires touch the ground.
      {
        let rawSum = 0;
        let baseSum = 0;
        for (let c = 0; c < 4; c++) {
          if (!this.wheelGrounded[c]) continue;
          rawSum += cornerWheels[c].suspensionForce;
          baseSum += Math.max(0, baseLoad[c]);
        }
        const scale = rawSum > 1 ? clamp(baseSum / rawSum, 0.7, 1.45) : 1;
        for (let c = 0; c < 4; c++) {
          const load = this.wheelGrounded[c]
            ? clamp(cornerWheels[c].suspensionForce * scale, 0, 12500)
            : 0;
          cornerWheels[c].suspensionForce = load;
          this.wheelLoadN[c] = load;
        }
      }
      // Landing thump: regaining contact with downward heave velocity.
      if (this.prevContactCount === 0 && contactCount > 0 && this.heaveVel < -0.8) {
        const thump = clamp(0.3 + -this.heaveVel * 0.22, 0.3, 1.0);
        if (thump > this.pendingSuspensionThump) this.pendingSuspensionThump = thump;
      }
      this.prevContactCount = contactCount;
      const contactFrac = contactCount / 4;

      for (const axle of this.axles) {
        axle.left.updateContactVelocities(localVelX, localVelZ, this.vfYawRate, com.x, com.z);
        axle.right.updateContactVelocities(localVelX, localVelZ, this.vfYawRate, com.x, com.z);
      }

      // 5. Handbrake limit
      const handbrake = this.limitHandbrake(
        input.handbrake,
        localVelX,
        localVelZ,
        this.vfYawRate,
        slideRate,
        h
      );

      // 6. Drive torque (reads previous step's wheel speeds) + speed limit
      this.burnoutToRear =
        this.hasDrivenFrontAxle && this.hasDrivenRearAxle ? input.burnout * this.driftIntent : 0;
      const drivenWheelSpeed = this.weightedDrivenSpeed((w) => w.angularVelocity);
      const drivenTurningSpeed = this.weightedDrivenSpeed((w) => w.turningAngularVelocity);
      const drivenRollingSpeed = this.weightedDrivenSpeed((w) => w.rollingAngularVelocity);

      let driveTorque = this.drive.simulate(
        this.travelSpeed,
        this.hasDrivenGroundContact,
        drivenWheelSpeed,
        drivenTurningSpeed,
        drivenRollingSpeed,
        this.driftIntent,
        this.drivenPeakSlip,
        input.throttle,
        h
      );

      if (s.speedLimit > 0 && driveTorque * this.speedForward > 0) {
        const kmh = Math.abs(this.speedForward) * 3.6;
        driveTorque *= inverseLerp(s.speedLimit, s.speedLimit - SPEED_LIMIT_BAND, kmh);
      }
      const drivelineInertia = this.drive.inertia;

      // 7. Assist states for front & rear axles
      const corneringBrakes = (1 - this.driftIntent) * s.assists.brakes;
      const driftDrive =
        driftAssist > 0 && !this.hasDrivenFrontAxle && input.throttle !== 0
          ? fade(
              1,
              this.driftDrive(Math.abs(input.steer) * counterSteer, localVelX, localVelZ, slideRate),
              driftAssist
            )
          : 1;
      const driftGrip = this.driftControl * driftAssist;
      const frontRelease = this.driftIntent * (1 - this.burnoutToRear);

      const rearAssists: AssistState = {
        driftIntent: this.driftIntent,
        tractionBrakeRelease: this.driftIntent,
        traction: s.assists.traction,
        antiLock: s.assists.brakes,
        corneringBrakes,
        driftDrive,
        driftGrip,
      };
      const frontAssists: AssistState = {
        driftIntent: this.driftIntent,
        tractionBrakeRelease: frontRelease,
        traction: s.assists.traction,
        antiLock: s.assists.brakes,
        corneringBrakes: 0,
        driftDrive,
        driftGrip: 0,
      };

      // 8. Per axle: torque split, brakes, TCS, differential, traction brake, 4-wheel tire & spin
      for (const axle of this.axles) {
        const as = axle.settings;
        const driveShare = this.driveShareTotal > 0 ? as.driveShare / this.driveShareTotal : 0;
        const axleTorque = driveTorque * driveShare;

        const spinsInBurnout = as.driveShare > 0 && (axle.isRear || !this.hasDrivenRearAxle);
        const brake = spinsInBurnout ? input.brake * (1 - input.burnout) : input.brake;
        const brakeTorque = s.maxBrakeTorque * brake * as.brakeShare;
        const handbrakeTorque = s.maxHandbrakeTorque * handbrake * as.handbrakeShare;

        axle.simulate(
          axleTorque,
          drivelineInertia * driveShare,
          brakeTorque,
          handbrakeTorque,
          axle.isRear ? rearAssists : frontAssists,
          h
        );
      }

      if (
        this.frontAxle.left.isAntiLockActive ||
        this.frontAxle.right.isAntiLockActive ||
        this.rearAxle.left.isAntiLockActive ||
        this.rearAxle.right.isAntiLockActive
      ) {
        anyAbs = true;
      }
      if (this.frontAxle.tcsActive || this.rearAxle.tcsActive) {
        anyTcs = true;
      }

      // 9. Sum wheel forces & yaw moments + Air drag on the rigid body
      let sumFx = 0; // +right in VF
      let sumFz = 0; // +forward in VF
      let sumYawTorque = 0; // +right yaw moment in VF: cross((rx, 0, rz), (Fx, 0, Fz)).y = rz*Fx - rx*Fz

      for (const axle of this.axles) {
        for (const w of [axle.left, axle.right]) {
          sumFx += w.forceLocalX;
          sumFz += w.forceLocalZ;
          const rX = w.localMount.x - com.x;
          const rZ = w.localMount.z - com.z;
          sumYawTorque += rZ * w.forceLocalX - rX * w.forceLocalZ;
        }
      }

      // Air drag: F = -½·ρ·CdA·|v|·v
      const vMag = Math.hypot(localVelX, localVelZ);
      const dragCoeff = 0.5 * AIR_DENSITY * s.dragArea * vMag;
      sumFx -= dragCoeff * localVelX;
      sumFz -= dragCoeff * localVelZ;
      // Active-spoiler drag (airbrake especially): a measured force
      // opposing the velocity vector, on top of the body CdA.
      if (this.spoilerDragN > 0 && vMag > 0.5) {
        sumFx -= (this.spoilerDragN * localVelX) / vMag;
        sumFz -= (this.spoilerDragN * localVelZ) / vMag;
      }

      // Integrate rigid body in rotating vehicle frame:
      // dv_z/dt = F_z/m - omega_y * v_x   (left-handed VF: turning right rotates +Z toward +X)
      // dv_x/dt = F_x/m + omega_y * v_z
      // Wait: if car moves +Z and turns right (yawRate > 0), nose swings right (+X), so velocity vector
      // in car frame rotates LEFT (-X): dv_x/dt = F_x/m - yawRate * v_z, dv_z/dt = F_z/m + yawRate * v_x!
      const axLocal = sumFx / s.mass;
      const azLocal = sumFz / s.mass;
      localVelX += (axLocal - this.vfYawRate * localVelZ) * h;
      localVelZ += (azLocal + this.vfYawRate * localVelX) * h;

      // Subtle aerodynamic/self-aligning yaw damping
      const yawAccel = (sumYawTorque - this.vfYawRate * (180 + 10 * vMag)) / s.yawInertia;
      this.vfYawRate = clamp(this.vfYawRate + yawAccel * h, -3.5, 3.5);

      // Standstill stiction (prevents micro-creep when parked with no throttle)
      const isHoldingStop =
        Math.abs(input.throttle) < 0.02 &&
        (input.brake > 0.05 || input.handbrake > 0.05 || (Math.abs(localVelZ) < 0.14 && Math.abs(localVelX) < 0.14));
      if (isHoldingStop && Math.abs(localVelZ) < 0.18 && Math.abs(localVelX) < 0.18) {
        localVelZ = 0;
        localVelX = 0;
        this.vfYawRate = 0;
      }

      this.lastLongAccel = azLocal;
      this.lastLatAccel = axLocal;

      // Update world heading & world velocity (Three.js: +yaw turns left, so subtract vfYawRate*h)
      this.yaw -= this.vfYawRate * h;
      const nfx = Math.sin(this.yaw);
      const nfz = Math.cos(this.yaw);
      const nrx = -Math.cos(this.yaw);
      const nrz = Math.sin(this.yaw);

      this.vx = nfx * localVelZ + nrx * localVelX;
      this.vz = nfz * localVelZ + nrz * localVelX;

      // World boundary containment
      const nextX = this.x + this.vx * h;
      const nextZ = this.z + this.vz * h;
      if (Math.abs(nextX) > worldHalfExtentX) {
        this.x = clamp(nextX, -worldHalfExtentX, worldHalfExtentX);
        this.vx *= -0.25;
      } else {
        this.x = nextX;
      }
      if (nextZ < worldMinZ || nextZ > worldMaxZ) {
        this.z = clamp(nextZ, worldMinZ, worldMaxZ);
        this.vz *= -0.25;
      } else {
        this.z = nextZ;
      }

      // 10. Update forwardSpeed and travelSpeed for next step
      this.speedForward = this.vx * nfx + this.vz * nfz;
      this.travelSpeed = this.speedForward;
      if (this.speedForward < 0) {
        const sideways = this.vx * nrx + this.vz * nrz;
        const planar = Math.hypot(this.speedForward, sideways);
        if (planar >= SLIDE_SPEED && Math.abs(sideways) > -this.speedForward * BACKWARDS_TOLERANCE) {
          this.travelSpeed = planar;
        }
      }

      // 4-Corner Suspension articulation (pitch, roll, heave from road elevation + dynamic accel)
      const avgGroundY = 0.25 * (gFL + gFR + gRL + gRR);
      const frontGroundY = 0.5 * (gFL + gFR);
      const rearGroundY = 0.5 * (gRL + gRR);
      const leftGroundY = 0.5 * (gFL + gRL);
      const rightGroundY = 0.5 * (gFR + gRR);

      const avgRoadVel = 0.25 * (riseRates[0] + riseRates[1] + riseRates[2] + riseRates[3]);
      const pitchRoadVel = clamp(
        (0.5 * (riseRates[2] + riseRates[3]) - 0.5 * (riseRates[0] + riseRates[1])) / L,
        -3.5,
        3.5
      );
      const rollRoadVel = clamp(
        (0.5 * (riseRates[0] + riseRates[2]) - 0.5 * (riseRates[1] + riseRates[3])) /
          Math.max(1.2, fTrackHalf + rTrackHalf),
        -4.0,
        4.0
      );

      const roadPitch = clamp(Math.atan2(rearGroundY - frontGroundY, L), -0.24, 0.24);
      const roadRoll = clamp(
        Math.atan2(leftGroundY - rightGroundY, Math.max(1.2, fTrackHalf + rTrackHalf)),
        -0.26,
        0.26
      );

      const springScale = clamp(suspensionTuning.springStiffness, 0.35, 2.4);
      const swayRollFactor = 1 / (0.42 + 0.58 * swayScale);
      const pitchStiffFactor = 1 / (0.48 + 0.52 * springScale);

      const accelPitch = clamp(-this.lastLongAccel * 0.0036 * pitchStiffFactor, -0.075, 0.085);
      // In Three.js (+roll leans right side down / left side up when turning left)
      const cornerRoll = clamp(this.lastLatAccel * 0.0044 * swayRollFactor, -0.14, 0.14);
      const accelHeave = clamp(-Math.abs(this.lastLongAccel) * 0.0014 * pitchStiffFactor, -0.032, 0.02);

      const targetPitch = clamp(roadPitch + accelPitch, -0.26, 0.26);
      const targetRoll = clamp(roadRoll * (0.68 + 0.26 * swayScale) + cornerRoll, -0.28, 0.28);
      const targetHeave = clamp(
        avgGroundY + rideHeightM + accelHeave,
        avgGroundY - 0.14,
        avgGroundY + 0.65
      );

      const kSus = 185 * springScale;
      const kRoll = kSus * (0.82 + 0.42 * swayScale);
      const cBump = 18.5 * clamp(suspensionTuning.bumpDamping, 0.2, 2.2);
      const cRebound = 17.0 * clamp(suspensionTuning.reboundDamping, 0.2, 2.2);

      const cHeave = this.heaveVel - avgRoadVel < 0 ? cBump : cRebound;
      const cPitch = (targetPitch - this.pitch) * (this.pitchVel - pitchRoadVel) < 0 ? cBump : cRebound;
      const cRoll =
        (targetRoll - this.roll) * (this.rollVel - rollRoadVel) < 0 ? cBump * 1.05 : cRebound * 1.05;

      const bumpKickScale = 0.55 + 0.35 / Math.max(0.35, suspensionTuning.bumpDamping);
      const heaveKick = Math.max(0, avgRoadVel) * 2.2 * bumpKickScale;

      // Sprung body obeys gravity: it cannot chase falling ground
      // faster than g, and with zero tire contact it is ballistic
      // (heave free-fall, pitch/roll keep their angular velocity).
      // Before, the spring glued the body to the average ground
      // height with unbounded travel, so wheels never unloaded.
      if (contactCount === 0) {
        this.heaveVel -= GRAVITY * h;
        this.heave = clamp(this.heave + this.heaveVel * h, avgGroundY - 0.18, avgGroundY + 4);
        const angDamp = Math.exp(-0.35 * h);
        this.pitchVel *= angDamp;
        this.rollVel *= angDamp;
        this.pitch = clamp(this.pitch + this.pitchVel * h, -0.5, 0.5);
        this.roll = clamp(this.roll + this.rollVel * h, -0.55, 0.55);
      } else {
        const roadAuthority = 0.3 + 0.7 * contactFrac;
        this.pitchVel +=
          (kSus * roadAuthority * (targetPitch - this.pitch) -
            cPitch * (this.pitchVel - pitchRoadVel * 0.55)) *
          h;
        this.pitch = clamp(this.pitch + this.pitchVel * h, -0.34, 0.34);
        this.rollVel +=
          (kRoll * roadAuthority * (targetRoll - this.roll) -
            cRoll * (this.rollVel - rollRoadVel * 0.55)) *
          h;
        this.roll = clamp(this.roll + this.rollVel * h, -0.38, 0.38);
        const heaveAccel = clamp(
          kSus * (targetHeave - this.heave) +
            heaveKick -
            cHeave * (this.heaveVel - avgRoadVel * 0.45),
          -GRAVITY,
          80
        );
        this.heaveVel += heaveAccel * h;
        this.heave = clamp(this.heave + this.heaveVel * h, avgGroundY - 0.18, avgGroundY + 1.6);
      }

      // Bump-stop + underbody projection: the sprung body may not sit
      // lower than the heightfield allows. Per corner, the arch delta
      // (heave - pitch*(lz-com) + roll*lx) must stay >= effGround -
      // maxBumpTravel, so the visual wheel is never held under an
      // element by the arch cap; per underbody station, clearance
      // over the heightfield must stay >= 1 cm, so nose/belly cannot
      // traverse ribs/whoops/twist. Iterative PBD-style projection
      // over (heave, pitch, roll) with inertia-weighted distribution,
      // velocity fed back so the body tracks a rising element instead
      // of re-penetrating every substep. No crash handoff: belly
      // contact is a scrape (drag + thump), not an impact.
      {
        const maxBump = s.maxBumpTravelM ?? 0.08;
        const groundClearanceM = s.groundClearanceM ?? 0.12;
        // Constraint: heave + a*pitch + b*roll >= rhs.
        const constraints: Array<{ a: number; b: number; rhs: number; belly: boolean }> = [];
        for (let c = 0; c < 4; c++) {
          const def = cornerDefs[c];
          constraints.push({
            a: -(def.lz - com.z),
            b: def.lx,
            rhs: effG[c] - maxBump,
            belly: false,
          });
        }
        if (options?.bellyCollision) {
          for (const station of UNDERBODY_STATIONS) {
            for (const lx of UNDERBODY_LATERAL_M) {
              const rotX = yawRateThree * h * (-fx * lx + nlx * station.z);
              const rotZ = yawRateThree * h * (-fz * lx + nlz * station.z);
              const wx = predX + nlx * lx + fx * station.z + rotX;
              const wz = predZ + nlz * lx + fz * station.z + rotZ;
              const ground = sampleGroundY(wx, wz);
              constraints.push({
                a: -(station.z - com.z),
                b: lx,
                rhs:
                  ground +
                  0.01 -
                  underbodyClearanceM(station.clearanceM, lx, groundClearanceM),
                belly: true,
              });
            }
          }
        }
        let dHeave = 0;
        let dPitch = 0;
        let dRoll = 0;
        let bellyPen = 0;
        for (let pass = 0; pass < 3; pass++) {
          let anyViolation = false;
          for (const con of constraints) {
            const pen = con.rhs - (this.heave + con.a * this.pitch + con.b * this.roll);
            if (pen <= 0) continue;
            anyViolation = true;
            if (con.belly && pass === 0 && pen > bellyPen) bellyPen = pen;
            // Inverse-inertia weights: pitch lever ~wheelbase/2,
            // roll lever ~track/2.
            const denom = 1 + (con.a * con.a) / 2.2 + (con.b * con.b) / 0.9;
            const dh = pen / denom;
            const dp = (pen * (con.a / 2.2)) / denom;
            const dr = (pen * (con.b / 0.9)) / denom;
            this.heave += dh;
            this.pitch = clamp(this.pitch + dp, -0.34, 0.34);
            this.roll = clamp(this.roll + dr, -0.38, 0.38);
            dHeave += dh;
            dPitch += dp;
            dRoll += dr;
          }
          if (!anyViolation) break;
        }
        if (dHeave !== 0 || dPitch !== 0 || dRoll !== 0) {
          const velFeed = 0.22 / Math.max(1e-4, h);
          this.heaveVel = clamp(this.heaveVel + dHeave * velFeed, -4.5, 4.5);
          this.pitchVel = clamp(this.pitchVel + dPitch * velFeed, -3.0, 3.0);
          this.rollVel = clamp(this.rollVel + dRoll * velFeed, -3.0, 3.0);
        }
        if (bellyPen > 0.003) {
          const thump = clamp(0.25 + bellyPen * 4, 0.25, 0.85);
          if (thump > this.pendingSuspensionThump) this.pendingSuspensionThump = thump;
          // Longitudinal scrape drag (no crash handoff).
          const dragScale = Math.exp(-Math.min(0.35, bellyPen * 2.5) * h);
          this.vx *= dragScale;
          this.vz *= dragScale;
        }
      }

      this.wheelCompression[0] = effG[0] - (this.heave - rideHeightM - this.pitch * Lf + this.roll * fTrackHalf);
      this.wheelCompression[1] = effG[1] - (this.heave - rideHeightM - this.pitch * Lf - this.roll * fTrackHalf);
      this.wheelCompression[2] = effG[2] - (this.heave - rideHeightM + this.pitch * Lr + this.roll * rTrackHalf);
      this.wheelCompression[3] = effG[3] - (this.heave - rideHeightM + this.pitch * Lr - this.roll * rTrackHalf);

      // Compute tire slip / wheelspin telemetry for audio, smoke & skidmarks
      // Only report visible slip/spin when tires actually break past peak (spinning, locked, or real slide)
      const rL = this.rearAxle.left;
      const rR = this.rearAxle.right;
      const fL = this.frontAxle.left;
      const fR = this.frontAxle.right;

      const rearSpin =
        rL.isSpinning || rR.isSpinning
          ? clamp(
              Math.max(
                rL.isSpinning ? Math.abs(rL.slipRatio) : 0,
                rR.isSpinning ? Math.abs(rR.slipRatio) : 0
              ),
              0,
              1
            )
          : 0;
      const rearLocked =
        (rL.angularVelocity === 0 && !rL.isAntiLocked && Math.abs(rL.forwardSpeed) > 2.0) ||
        (rR.angularVelocity === 0 && !rR.isAntiLocked && Math.abs(rR.forwardSpeed) > 2.0)
          ? clamp(vMag / 10, 0.45, 1)
          : 0;
      const latSlideF = clamp((Math.max(fL.slipAngleDeg, fR.slipAngleDeg) - 11) / 16, 0, 1);
      const latSlideR = clamp((Math.max(rL.slipAngleDeg, rR.slipAngleDeg) - 10) / 14, 0, 1);
      const slipNow = clamp(Math.max(rearSpin * 0.9, rearLocked, latSlideF * 0.65, latSlideR), 0, 1);

      if (slipNow > peakTireSlip) peakTireSlip = slipNow;
      if (rearSpin > peakRearSpin) peakRearSpin = rearSpin;
    }

    // Visual wheel steering interpolation (200 deg/s, display only — Steering by turn radius chapter)
    const avgSteerDeg = 0.5 * (this.frontAxle.left.steerAngle + this.frontAxle.right.steerAngle);
    this.frontAxle.left.visualSteerAngle = moveTowards(
      this.frontAxle.left.visualSteerAngle,
      this.frontAxle.left.steerAngle,
      VISUAL_STEER_SPEED * dt
    );
    this.frontAxle.right.visualSteerAngle = moveTowards(
      this.frontAxle.right.visualSteerAngle,
      this.frontAxle.right.steerAngle,
      VISUAL_STEER_SPEED * dt
    );
    const visDeg = moveTowards(
      -this.visualSteerRad * RAD_TO_DEG,
      avgSteerDeg,
      VISUAL_STEER_SPEED * dt
    );
    this.visualSteerRad = -visDeg * DEG_TO_RAD; // convert VF +right -> Three.js +left

    // Telemetry smoothing
    this.longG += (this.lastLongAccel / GRAVITY - this.longG) * (1 - Math.exp(-14 * dt));
    this.latG += (-this.lastLatAccel / GRAVITY - this.latG) * (1 - Math.exp(-14 * dt));
    this.tireSlip += (peakTireSlip - this.tireSlip) * (1 - Math.exp(-16 * dt));
    this.rearWheelSpin += (peakRearSpin - this.rearWheelSpin) * (1 - Math.exp(-16 * dt));
    this.absActive = anyAbs;
    this.tcsActive = anyTcs;
    this.isBraking = input.brake > 0.05 || input.handbrake > 0.05;
    this.isReversing = this.drive.gear < 0 || this.speedForward < -0.2;

    const fxFinal = Math.sin(this.yaw);
    const fzFinal = Math.cos(this.yaw);
    const nlxFinal = Math.cos(this.yaw);
    const nlzFinal = -Math.sin(this.yaw);
    const vFwdFinal = this.vx * fxFinal + this.vz * fzFinal;
    const vLatFinal = this.vx * nlxFinal + this.vz * nlzFinal;
    const totalSpeed = Math.hypot(this.vx, this.vz);
    this.driftAngleDeg =
      totalSpeed > 3.0
        ? clamp((Math.atan2(vLatFinal, Math.max(1.5, Math.abs(vFwdFinal))) * 180) / Math.PI, -85, 85)
        : 0;

    return {
      x: this.x,
      z: this.z,
      vx: this.vx,
      vz: this.vz,
      yaw: this.yaw,
      yawRate: -this.vfYawRate,
      pitch: this.pitch,
      roll: this.roll,
      heave: this.heave,
      heaveVel: this.heaveVel,
      steerRad: this.visualSteerRad,
      speedForward: vFwdFinal,
      rpm: this.drive.rpm,
      gear: this.drive.gear,
      isReversing: this.isReversing,
      isBraking: this.isBraking,
      absActive: this.absActive,
      tcsActive: this.tcsActive,
      tireSlip: this.tireSlip,
      rearWheelSpin: this.rearWheelSpin,
      driftAngleDeg: this.driftAngleDeg,
      longG: this.longG,
      latG: this.latG,
      wheelCompression: [...this.wheelCompression] as [number, number, number, number],
      wheelGroundY: [...this.wheelGroundY] as [number, number, number, number],
      wheelGrounded: [...this.wheelGrounded] as [boolean, boolean, boolean, boolean],
      wheelLoadN: [...this.wheelLoadN] as [number, number, number, number],
      pendingSuspensionThump: this.pendingSuspensionThump,
      didUpshift: this.drive.didUpshift,
      didDownshift: this.drive.didDownshift,
    };
  }
}
