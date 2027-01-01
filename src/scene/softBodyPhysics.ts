import {
  BMW_DIMS,
  CRASH_EXTENSION_SPEC,
  CRASH_EXTENSION_TYPES,
  CarModelId,
  CrashPrimitive,
  DEFAULT_SUSPENSION_TUNING,
  GRID_MAP_SPEC,
  ImpactType,
  OFFSET40_LOW_TROLLEY,
  OFFSET40_LOW_WALL,
  PERMANENT_OBSTACLE_LANES,
  SIDE_IMPACT_LOW,
  SuspensionTuning,
  crashExtensionEntryOffset,
  isCrashExtensionType,
} from './carConfig';
import { sampleSuspensionLanesHeight } from './suspensionLanes';
import { getVehicleVFSettings, VehicleFundamentalsSim } from './vehicleFundamentals';
import {
  FOREST_SPEC,
  forestGroundHeightAt,
  forestSpawnFor,
  testForestBarrierContact,
  type ForestVariant,
} from './forestLayout';

/**
 * Shared empty result for the drain* event queues: they are drained
 * every frame (x2 in car-to-car) and almost always empty, so returning
 * a fresh [] each time was pure GC churn. Callers only iterate / read
 * .length; the array is frozen so accidental mutation fails loudly.
 */
const EMPTY_EVENTS: readonly never[] = Object.freeze([]);

export type NodeZone =
  | 'bumper'
  | 'frontRail'
  | 'radiator'
  | 'strutTower'
  | 'hoodFront'
  | 'hoodHinge'
  | 'hoodRear'
  | 'fenderLeft'
  | 'fenderRight'
  | 'engine'
  | 'firewall'
  | 'cabin'
  | 'roof'
  | 'rear'
  | 'wheelHub';

export type BeamRole =
  | 'crashCan'
  | 'frontRail'
  | 'radCore'
  | 'engineBlock'
  | 'strutBrace'
  | 'hoodSkin'
  | 'hoodSupport'
  | 'fenderSkin'
  | 'fenderBrace'
  | 'engineMount'
  | 'firewall'
  | 'cabinCage'
  | 'roofPillar'
  | 'rearFrame'
  | 'crossBrace'
  | 'suspLowerArm'
  | 'suspStrut'
  | 'suspTieRod'
  | 'suspHalfshaft';

export type BendingJointRole =
  | 'hoodCrease'
  | 'frontRailBend'
  | 'fenderBend'
  | 'bumperWrap'
  | 'engineSubframe'
  | 'aPillarBend'
  | 'roofRailBend'
  | 'sillBend'
  | 'doorBeltBend';

export interface PhysicsNode {
  id: number;
  iz: number; // 0 (nose) .. 8 (tail), or 2/7 for wheel hubs
  ix: number; // 0 (right -X) .. 4 (left +X)
  iy: number; // 0 (lower rail), 1 (upper skin), 2 (roof), 3 (internal engine bay), 4 (physical wheel hubs)
  zone: NodeZone;
  mass: number;
  invMass: number;
  // Rest position in car-local coordinates (m)
  rx: number;
  ry: number;
  rz: number;
  // World-space dynamic position (m)
  x: number;
  y: number;
  z: number;
  // Previous substep horizontal position for swept pole/barrier anti-tunneling
  prevX: number;
  prevZ: number;
  // World-space velocity (m/s)
  vx: number;
  vy: number;
  vz: number;
  // Accumulated force (N)
  fx: number;
  fy: number;
  fz: number;
  // Accumulated plastic/impact damage ratio [0..1]
  damage: number;
  // Surface metal scrape / paint-chip abrasion ratio [0..1]
  abrasion: number;
  // Peak local hinge plastic bend angle (rad) accumulated at this node
  bendPlasticRad: number;
}

export type BreakGroupId =
  | 'bumper_F'
  | 'bumper_R'
  | 'grille_F'
  | 'hood_latch'
  | 'hood_hinge'
  | 'fender_L'
  | 'fender_R'
  | 'trunk_latch'
  | 'trunk_hinge'
  | 'headlight_L'
  | 'headlight_R'
  | 'mirror_L'
  | 'mirror_R'
  | 'wheel_FL'
  | 'wheel_FR'
  | 'wheel_RL'
  | 'wheel_RR'
  | 'door_L_latch'
  | 'door_L_hinge'
  | 'door_R_latch'
  | 'door_R_hinge'
  | 'door_RL_hinge'
  | 'door_RR_hinge';

export type HingedPanelId = 'hood' | 'doorL' | 'doorR' | 'trunk';

export interface HingedPanelState {
  latchBroken: boolean;
  hingeBroken: boolean;
  angleRad: number;
  angVel: number;
  maxAngleRad: number;
}

export type GlassPaneId = 'windshield' | 'doorGlassL' | 'doorGlassR' | 'rearGlass';

export interface GlassShatterEvent {
  pane: GlassPaneId;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  intensity: number;
}

export interface ScrapeSparkEvent {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  intensity: number;
}

export type SuspensionHealth = 'intact' | 'bent' | 'collapsed' | 'detached';

export interface MechanicalDamageState {
  steeringPullRad: number; // persistent left(+)/right(-) steering pull from bent suspension/tie-rods/asymmetric drag
  cornerSagM: [number, number, number, number]; // FL, FR, RL, RR suspension ride-height sag (m)
  wheelDrag: [number, number, number, number]; // FL, FR, RL, RR extra rolling resistance (0..1)
  wheelWobble: [number, number, number, number]; // FL, FR, RL, RR bent-wheel wobble amplitude (rad)
  drivetrainHealth: number; // 0..1 remaining rear/engine drive authority
  steeringHealth: number; // 0..1 remaining steering authority
  doorJammedL: boolean;
  doorJammedR: boolean;
}

export interface BreakGroupEvent {
  group: BreakGroupId;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  angX: number;
  angY: number;
  angZ: number;
  intensity: number;
}

export interface PhysicsBeam {
  a: number;
  b: number;
  role: BeamRole;
  initLen: number;
  restLen: number; // Permanently shifts on plastic yield (BeamNG elasto-plastic deform)
  stiffness: number; // Spring constant k (N/m)
  damping: number; // Axial damping c (N*s/m)
  deformForceComp: number; // Compressive yield force beamDeform (N)
  deformForceTens: number; // Tensile yield force beamDeform (N)
  baseDeformForceComp: number; // Nominal baseline compressive yield force (N) for clean reset + micro-variation
  baseDeformForceTens: number; // Nominal baseline tensile yield force (N) for clean reset + micro-variation
  beamStrength: number; // BeamNG fracture force threshold beamStrength (N)
  breakGroup?: BreakGroupId; // BeamNG cooperative breakGroup ID
  hardening: number; // Work-hardening multiplier as bay compacts
  breakStrain: number; // Fracture strain threshold
  areaMm2: number; // Effective structural cross-sectional area (mm^2)
  yieldStressMPa: number; // Material compressive yield strength (MPa)
  stressMPa: number; // Live signed axial stress (MPa, negative = compression)
  peakStressMPa: number; // Peak absolute axial stress experienced (MPa)
  stressRatio: number; // Normalized stress intensity [0..2+] for BeamNG stress heatmap
  broken: boolean;
  lastStrain: number; // Live strain for BeamNG-style node/beam visualizer
  plasticDeform: number; // |restLen - initLen| / initLen
  minRestLen: number; // Shortest plastic rest length reached (folded metal never unfolds)
}

export interface PhysicsBendingJoint {
  a: number;
  pivot: number;
  b: number;
  role: BendingJointRole;
  initAngle: number; // Rest included angle between (a - pivot) and (b - pivot), rad
  restAngle: number; // Elasto-plastic rest angle (permanently shifts on plastic hinge yield)
  currentAngle: number; // Live included angle, rad
  stiffnessNm: number; // Bending spring stiffness (N*m / rad)
  dampingNms: number; // Angular damping (N*m*s / rad)
  yieldMomentNm: number; // Plastic hinge yield bending moment (N*m)
  hardening: number; // Strain-hardening factor after yield
  fractureAngleRad: number; // Plastic crease collapse angle (rad)
  // Stamped crease buckling bias in car-local frame (unit-ish direction for Euler imperfection)
  biasX: number;
  biasY: number;
  biasZ: number;
  bucklingGain: number; // Euler axial-to-transverse buckling coupling strength
  momentNm: number; // Live bending moment (N*m)
  peakMomentNm: number; // Peak absolute bending moment (N*m)
  bendStressMPa: number; // Equivalent extreme-fiber bending stress (MPa)
  plasticBendRad: number; // Permanent plastic hinge angle |restAngle - initAngle| (rad)
  yielded: boolean;
  collapsed: boolean;
}

export interface DrivingControls {
  throttle: number; // 0..1
  brake: number; // 0..1 (brakes when moving forward, reverses when stopped/reversing)
  steer: number; // -1 (right) .. +1 (left)
  handbrake: boolean;
}

export interface DriveAudioEvent {
  type: 'shift_up' | 'shift_down' | 'bov' | 'backfire';
  intensity: number; // 0..1.5
}

export interface MdbTrolleyState {
  active: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vz: number;
  mass: number;
  crushM: number;
  halfX: number;
  halfZ: number;
  height: number;
  groundY: number;
  wheelSpinRad: number;
  /** Contact band of the honeycomb face (m above ground). */
  faceYMin: number;
  faceYMax: number;
  crushCapM: number;
  wheelRadiusM: number;
  launchedSpeedKmh: number;
  /** Measured trolley speed at first contact (0 before impact). */
  impactSpeedKmh: number;
}

/** Hugo 2027-01-01: fixed low offset wall face state (never moves). */
export interface OffsetLowWallState {
  crushM: number;
}

export interface OffsetLowTrolleyState {
  active: boolean;
  /** Backward displacement from the painted start line, metres. */
  offsetZ: number;
  velocityZ: number;
  crushM: number;
  wheelSpinRad: number;
  frameBendRad: number;
  peakVelocityZ: number;
}

export interface CrashTelemetry {
  phase: 'idle' | 'driving' | 'accelerating' | 'cruising' | 'impact' | 'settled';
  impactType: ImpactType;
  hasImpacted: boolean;
  speedKmh: number;
  targetSpeedKmh: number;
  distanceToWallM: number;
  frontalCrushCm: number;
  sideCrushCm: number;
  hoodPeakLiftCm: number;
  fenderFlareCm: number;
  cabinIntrusionCm: number;
  rearLiftCm: number;
  yawDeg: number;
  rollDeg: number;
  maxRollDeg: number;
  rollFlips: number;
  roofCrushCm: number;
  peakG: number;
  currentG: number;
  impactDurationMs: number;
  reboundM: number;
  windshieldDamage: number; // 0..1
  headlightDamage: number; // 0..1
  leftHeadlightDamage: number; // 0..1
  rightHeadlightDamage: number; // 0..1
  airbagFront: number; // 0..1 (inflates 22..56ms after impact)
  airbagSide: number; // 0..1 (left curtain airbag on offset/small overlap/high-G)
  brokenBeams: number;
  deformedBeams: number;
  maxBeamStressMPa: number; // Peak structural axial stress across all beams (MPa)
  avgFrontStressMPa: number; // Average peak stress across front crumple/engine bay (MPa)
  bentHinges: number; // Number of permanently yielded 3-node bending hinges
  maxNodeBendDeg: number; // Largest permanent plastic hinge bend angle (deg)
  engineBayCrushCm: number; // Longitudinal radiator-to-firewall engine bay compression (cm)
  chassisBendDeg: number; // Permanent front-rail / A-pillar chassis bend angle (deg)
  detachedParts: number; // Number of snapped BeamNG breakGroups (bumper, grille, hood, doors, trunk, mirrors, wheels)
  brokenSuspensions: number; // Number of corners with bent/collapsed/detached suspension (0..4)
  shatteredWindows: number; // Number of shattered glass panes (0..4)
  engineSmoke: number; // 0..1 thick engine bay smoke intensity
  engineFire: number; // 0..1 engine bay fire intensity
  fireActive: boolean;
  rpm: number;
  gear: number; // -1 = R, 0 = N, 1..8 = forward gears
  throttle: number;
  brake: number;
  steerRad: number;
  isReversing: boolean;
  isBraking: boolean;
  boostBar: number; // -0.6..1.85 bar twin-turbo pressure
  tireSlip: number; // 0..1 combined tire slip intensity (screech + smoke)
  rearWheelSpin: number; // 0..1 rear tire burnout / power-oversteer slip
  driftAngleDeg: number; // signed slip/drift angle in degrees
  latG: number; // signed lateral G-force
  longG: number; // signed longitudinal G-force
  handbrake: boolean;
  absActive: boolean;
  tcsActive: boolean;
  worldX: number;
  worldZ: number;
  worldYaw: number;
  steeringPullDeg: number;
  drivetrainHealth: number;
  maxCornerSagCm: number;
  doorJammedL: boolean;
  doorJammedR: boolean;
}

export interface WheelHubState {
  worldX: number;
  worldY: number;
  worldZ: number;
  offsetX: number;
  offsetY: number;
  offsetZ: number;
  yawRad: number;
  pitchRad: number;
  rollRad: number;
  camberRad: number;
  toeRad: number;
  damage: number;
  suspensionHealth: SuspensionHealth;
  brokenArms: number;
  detached: boolean;
}

export interface RigidPose {
  x: number;
  y: number;
  z: number;
  // Orthonormal rotation matrix basis columns (right/+X left, up/+Y, forward/+Z)
  rx: number;
  ry: number;
  rz: number;
  ux: number;
  uy: number;
  uz: number;
  fx: number;
  fy: number;
  fz: number;
  yawRad: number;
  damage: number;
}

export interface ImpactBurstEvent {
  x: number;
  y: number;
  z: number;
  intensity: number; // 0..1.4
  impactType: ImpactType;
}

// 9 longitudinal stations from front nose (+2.38m) to rear tail (-2.38m)
export const JBEAM_Z_STATIONS = [
  2.38, // 0: Front bumper beam & kidneys
  1.96, // 1: Radiator support / headlight bulkhead
  1.46, // 2: Front axle & ENGINEERED MID-HOOD V-BUCKLE HINGE + FENDER ARCH PEAK
  0.96, // 3: Rear of engine bay / fender gill seam
  0.54, // 4: Firewall / windshield cowl / A-pillar base
  -0.18, // 5: Front door mid / windshield header
  -0.78, // 6: B-pillar / roof apex
  -1.42, // 7: Rear axle / C-pillar base / rear haunch
  -2.38, // 8: Rear bumper & trunk tail
] as const;

// 5 lateral columns from right (-X) to left (+X)
export const JBEAM_X_FRACTIONS = [-1.0, -0.5, 0.0, 0.5, 1.0] as const;

const STATION_HALF_WIDTHS = [0.76, 0.87, 0.92, 0.88, 0.85, 0.85, 0.89, 0.94, 0.78];
const STATION_UPPER_Y = [0.66, 0.84, 0.92, 0.96, 0.98, 1.01, 1.03, 1.05, 1.04];
const STATION_LOWER_Y = [0.22, 0.21, 0.22, 0.20, 0.20, 0.20, 0.21, 0.24, 0.30];

// Roof/Greenhouse heights for cabin stations (iz = 4..7)
const ROOF_STATION_Y: Record<number, number> = {
  4: 1.00,
  5: 1.36,
  6: 1.39,
  7: 1.12,
};
const ROOF_HALF_WIDTH: Record<number, number> = {
  4: 0.72,
  5: 0.55,
  6: 0.54,
  7: 0.68,
};

// Internal engine bay / radiator / strut tower / mid-firewall core heights & widths (iy = 3, iz = 1..4)
const ENGINE_BAY_Y: Record<number, number> = {
  1: 0.49, // Radiator / intercooler core
  2: 0.56, // Front S58 engine block & front strut towers
  3: 0.52, // Rear S58 block / bellhousing & rear strut aprons
  4: 0.54, // Mid-firewall / steering bulkhead
};
const ENGINE_BAY_HALF_W: Record<number, number> = {
  1: 0.44,
  2: 0.56,
  3: 0.54,
  4: 0.48,
};

// Effective cross-sectional area (mm^2) per BeamRole so axial stress (MPa = N / mm^2) matches real automotive alloys
const BEAM_SECTION_AREA_MM2: Record<BeamRole, number> = {
  crashCan: 145, // Extruded 6060 aluminum crash box (~165-220 MPa yield)
  frontRail: 195, // Multi-phase steel / cast-aluminum longitudinal rail (~265-450 MPa yield)
  radCore: 110, // Aluminum radiator/intercooler core support (~145 MPa)
  engineBlock: 520, // Closed-deck cast aluminum S58 inline-6 block (~460 MPa)
  strutBrace: 165, // Forged aluminum BMW M strut tower brace (~320 MPa)
  hoodSkin: 88, // Stamped aluminum 6016-T4 hood panel (~190-360 MPa)
  hoodSupport: 65, // Inner hood hinge/brace webbing
  fenderSkin: 85, // Stamped aluminum front fender (~170-310 MPa)
  fenderBrace: 72, // Fender apron mounting bracket
  engineMount: 240, // Hydro-elastic aluminum engine mount arm (~380-520 MPa)
  firewall: 340, // High-strength steel firewall bulkhead (~580-780 MPa)
  cabinCage: 310, // Hot-stamped boron steel safety cell (~900-1350 MPa)
  roofPillar: 260, // Boron steel A/B/C pillars & cant rails (~650-950 MPa)
  rearFrame: 290, // Rear subframe & quarter rails (~750 MPa)
  crossBrace: 220, // Transverse front bumper & crossmembers (~380 MPa)
  suspLowerArm: 180, // Forged aluminum BMW M wishbone control arm
  suspStrut: 210, // MacPherson coilover strut damper tube
  suspTieRod: 95, // Forged steel steering tie-rod (bends first on curb/overlap hit!)
  suspHalfshaft: 140, // Axle CV drive shaft
};

// Barrier & BeamNG Proving-Ground Obstacle geometry constants shared with buildStudio.ts
export const BARRIER_SPEC = {
  offset40EdgeX: -0.06, // Left ~53% / ~40% of vehicle width impacts rigid offset block (x >= -0.06 m)
  small25EdgeX: 0.44, // Outer left 25% IIHS Small Overlap rigid corner block (x >= +0.44 m)
  cornerRadius: 0.14,
  poleRadius: 0.20, // 40 cm diameter rigid steel pole at x = 0, z = wallFrontZ + 0.20
} as const;

export const OBSTACLE_SPEC = {
  ramp: {
    zStartOffset: -6.2, // Starts 6.2 m ahead of wallFrontZ so car launches cleanly through impact zone
    length: 6.4,
    xMin: -0.22,
    xMax: 2.95,
    maxHeight: 1.72,
    outerTwist: 0.44, // Cross-slope twist imparts natural barrel-roll angular velocity!
    backstopOffset: 48.0,
  },
  pillars: {
    height: 4.8,
    cylinders: [
      { x: 0.72, zOff: 0.0, r: 0.44 },
      { x: -0.68, zOff: 4.8, r: 0.44 },
      { x: 0.20, zOff: 9.6, r: 0.44 },
    ],
    backstopOffset: 22.0,
  },
  blocks: {
    items: [
      // Left-track low wheel/suspension killer curb block (slams FL & RL axles)
      { x: 1.13, zOff: 0.70, halfW: 0.77, halfD: 0.70, height: 0.44, bevel: 0.36 },
      // Right-track tall stepped block (slams FR & RR axles + kicks right side upward!)
      { x: -1.16, zOff: 3.45, halfW: 0.78, halfD: 0.75, height: 0.56, bevel: 0.42 },
      // Center concrete speed-block (rips subframe/bumper & pitches chassis!)
      { x: 0.0, zOff: 7.10, halfW: 0.88, halfD: 0.80, height: 0.68, bevel: 0.46 },
    ],
    backstopOffset: 22.0,
  },
  wedge: {
    zStartOffset: -1.6, // Sharp steel plow apex starts 1.6 m ahead of wallFrontZ
    length: 3.8,
    tipX: 0.24, // Slight driver-side offset slices front-left corner & spins/rolls car violently!
    halfW: 1.55,
    height: 1.48,
    backstopOffset: 28.0,
  },
  'stunt-jump': {
    zStartOffset: -8.5,
    length: 9.2,
    halfW: 2.35,
    maxHeight: 2.45,
    backstopOffset: 65.0,
  },
  'half-ramp': {
    zStartOffset: -5.2,
    length: 5.0,
    xMin: 0.08,
    xMax: 1.65,
    maxHeight: 1.50,
    backstopOffset: 48.0,
  },
  bollard: {
    height: 1.35,
    posts: [
      { x: -1.65, zOff: -1.2, r: 0.24 },
      { x: 1.65, zOff: -1.2, r: 0.24 },
      { x: -0.78, zOff: 1.6, r: 0.24 },
      { x: 0.78, zOff: 1.6, r: 0.24 },
      { x: 0.0, zOff: 4.4, r: 0.26 },
    ],
    backstopOffset: 24.0,
  },
  'split-wall': {
    zStartOffset: -2.2,
    length: 4.6,
    outerHalfW: 2.95,
    innerGapHalfW: 0.52,
    height: 2.6,
    backstopOffset: 22.0,
  },
  'mega-ramp': {
    zStartOffset: -12.0,
    length: 13.5,
    halfW: 2.8,
    maxHeight: 4.2,
    backstopOffset: 80.0,
  },
  'double-wedge': {
    kickers: [
      { xMin: 0.12, xMax: 1.85, zStartOff: -7.0, length: 4.4, maxHeight: 1.38 },
      { xMin: -1.85, xMax: -0.12, zStartOff: -0.8, length: 4.4, maxHeight: 1.55 },
    ],
    backstopOffset: 54.0,
  },
  'narrow-gate': {
    zStartOffset: -1.4,
    depth: 3.4,
    gapHalfW: 0.72,
    outerHalfW: 3.2,
    height: 2.5,
    backstopOffset: 26.0,
  },
  'step-drop': {
    zStartOffset: -4.0,
    halfW: 2.8,
    steps: [
      { zOff: 0.0, length: 2.8, height: 0.65 },
      { zOff: 2.8, length: 2.8, height: 1.25 },
      { zOff: 5.6, length: 2.8, height: 0.55 },
      { zOff: 8.4, length: 2.8, height: 1.45 },
      { zOff: 11.2, length: 2.8, height: 0.45 },
    ],
    backstopOffset: 30.0,
  },
  bumps: {
    ridges: [
      // 4 staggered concrete axle-breaker ridges alternating left/right/full across the lane
      { xMin: -0.15, xMax: 2.35, zOff: -3.2, halfD: 0.44, height: 0.34 },
      { xMin: -2.35, xMax: 0.15, zOff: -0.3, halfD: 0.46, height: 0.40 },
      { xMin: -2.35, xMax: 2.35, zOff: 2.6, halfD: 0.48, height: 0.44 },
      { xMin: -0.15, xMax: 2.35, zOff: 5.5, halfD: 0.46, height: 0.42 },
    ],
    backstopOffset: 26.0,
  },
} as const;

export function sampleRampHeight(x: number, z: number, wallZ: number): number {
  const r = OBSTACLE_SPEC.ramp;
  const z0 = wallZ + r.zStartOffset;
  const u = clamp((z - z0) / r.length, 0, 1);
  // Smooth quadratic launch curve (gentle entry lip, steep launch exit -> huge clean air + barrel roll!)
  const curve = u * u * (0.65 + 0.35 * u);
  const xFrac = clamp((x - r.xMin) / (r.xMax - r.xMin), 0, 1);
  const lateralTwist = 0.52 + xFrac * 0.48;
  return curve * (r.maxHeight + xFrac * r.outerTwist) * lateralTwist;
}

export function sampleStuntJumpHeight(_x: number, z: number, wallZ: number): number {
  const r = OBSTACLE_SPEC['stunt-jump'];
  const z0 = wallZ + r.zStartOffset;
  const u = clamp((z - z0) / r.length, 0, 1);
  // Smooth parabolic kicker for huge symmetrical air & dramatic hard flat slam!
  return r.maxHeight * u * u * (0.55 + 0.45 * u);
}

export function sampleHalfRampHeight(_x: number, z: number, wallZ: number): number {
  const r = OBSTACLE_SPEC['half-ramp'];
  const z0 = wallZ + r.zStartOffset;
  const u = clamp((z - z0) / r.length, 0, 1);
  // Steep 1-wheel narrow kicker ramp -> violent unilateral flip/roll!
  return r.maxHeight * Math.pow(u, 1.55);
}

export function sampleMegaRampHeight(_x: number, z: number, wallZ: number): number {
  const r = OBSTACLE_SPEC['mega-ramp'];
  const z0 = wallZ + r.zStartOffset;
  const u = clamp((z - z0) / r.length, 0, 1);
  return r.maxHeight * u * u * (0.48 + 0.52 * u);
}

export function sampleDoubleWedgeHeight(x: number, z: number, wallZ: number): number {
  for (const k of OBSTACLE_SPEC['double-wedge'].kickers) {
    const z0 = wallZ + k.zStartOff;
    if (x >= k.xMin && x <= k.xMax && z >= z0 && z <= z0 + k.length) {
      const u = clamp((z - z0) / k.length, 0, 1);
      return k.maxHeight * Math.pow(u, 1.45);
    }
  }
  return 0;
}

/**
 * Samples permanent proving-ground road elevation (m) under any
 * individual tire (wx, wz): the 11 aligned BeamNG suspension lanes in
 * the dedicated east zone (x=186..271 — analytic profiles in
 * suspensionLanes.ts, bounds-gated per lane) plus low-speed traversal
 * over the axle-breaker ridges at x=-22, z ~99..108.
 */
export function sampleWorldGroundHeight(wx: number, wz: number): number {
  let maxH = sampleSuspensionLanesHeight(wx, wz);
  const lx = wx - PERMANENT_OBSTACLE_LANES.bumps;
  if (
    Math.abs(lx) <= 3.6 &&
    wz >= GRID_MAP_SPEC.wallFrontZ - 5 &&
    wz <= GRID_MAP_SPEC.wallFrontZ + 8
  ) {
    for (const ridge of OBSTACLE_SPEC.bumps.ridges) {
      if (lx >= ridge.xMin && lx <= ridge.xMax) {
        const dz = wz - (GRID_MAP_SPEC.wallFrontZ + ridge.zOff);
        if (Math.abs(dz) < ridge.halfD) {
          const u = dz / ridge.halfD;
          const h = ridge.height * Math.max(0, 1 - u * u);
          if (h > maxH) maxH = h;
        }
      }
    }
  }
  return maxH;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

/**
 * Crash-extension primitive helpers (west lanes x=-166..-274, spec in
 * carConfig). Lane-local coords: lx rel. lane centre, lz rel.
 * wallFrontZ. Box yaw uses the THREE rotation.y convention so the
 * geometry mesh (rotation.y = angle) and the collider agree exactly:
 * world dx = cos*lx + sin*lz, dz = -sin*lx + cos*lz.
 */
export function crashPrimitiveLocal(
  p: CrashPrimitive,
  lx: number,
  lz: number
): { lx: number; lz: number } {
  const a = ((p.angleDeg ?? 0) * Math.PI) / 180;
  const dx = lx - p.cx;
  const dz = lz - p.czOff;
  const cos = Math.cos(a);
  const sin = Math.sin(a);
  return { lx: cos * dx - sin * dz, lz: sin * dx + cos * dz };
}

export function nodeHitsCrashPrimitive(
  p: CrashPrimitive,
  lx: number,
  y: number,
  lz: number
): boolean {
  if (y < p.yMin - 0.02 || y > p.yMax + 0.02) return false;
  if (p.shape === 'cylinder') {
    return Math.hypot(lx - p.cx, lz - p.czOff) <= p.halfW + 0.03;
  }
  const local = crashPrimitiveLocal(p, lx, lz);
  return Math.abs(local.lx) <= p.halfW + 0.02 && Math.abs(local.lz) <= p.halfD + 0.02;
}

/**
 * Impact solver time budget (iteration 5, Hugo playtest 2026-12-28:
 * physics 33-64 ms on the impact frames at 160/200 km/h, EMA frame
 * 62-99 ms — a slow frame fed dt=50 ms, i.e. 90 substeps at 1800 Hz,
 * which made the next frame slower still: the classic spiral).
 *
 * The substep size h and the substep sequence are NEVER changed, so
 * the crush trajectory per simulated second is identical (64/100/
 * 160/200 km/h reference crush unchanged, revalidated by the
 * euroNcap/softBodyPhysics tests at dt=1/60). What changes is only
 * how much simulated time one rendered frame may advance:
 *   - hard cap 1/30 s of sim per step() call (was 50 ms);
 *   - when the caller already runs below ~45 fps (dt > 1/45) and the
 *     measured cost per substep is known, substeps are trimmed so
 *     the solver predicts <= ~12 ms, with a 1/90 s sim floor so the
 *     crash always progresses. The excess becomes brief, smooth
 *     slow-motion at the impact peak instead of a 10-15 fps slideshow
 *     that is dilated anyway.
 * At dt <= 1/45 (every 60 fps frame, every unit test) the plan is
 * exactly the old one: same substep count, same h.
 */
export const IMPACT_SOLVER_BUDGET_MS = 12;
export const IMPACT_SOLVER_MAX_SIM_DT = 1 / 30;
export const IMPACT_SOLVER_MIN_SIM_DT = 1 / 90;

export interface ImpactSolverPlan {
  substeps: number;
  /** Substep size, identical to the unbudgeted plan. */
  h: number;
  /** Simulated seconds this call advances (substeps * h). */
  simDt: number;
  /** True when the time budget trimmed substeps. */
  budgeted: boolean;
}

export function impactSolverPlan(
  dt: number,
  targetSpeedKmh: number,
  emaMsPerSubstep: number,
  // Car-to-car historically topped out at 1800 Hz; keep its h exact.
  allow2400Hz = true
): ImpactSolverPlan {
  const fixedH =
    allow2400Hz && targetSpeedKmh > 220
      ? 1 / 2400
      : targetSpeedKmh > 160
        ? 1 / 1800
        : 1 / 1000;
  const maxSubsteps =
    allow2400Hz && targetSpeedKmh > 220 ? 128 : targetSpeedKmh > 160 ? 96 : 54;
  const cappedDt = Math.min(dt, IMPACT_SOLVER_MAX_SIM_DT);
  const planned = Math.max(1, Math.min(maxSubsteps, Math.ceil(cappedDt / fixedH)));
  const h = cappedDt / planned;
  if (dt <= 1 / 45 || !(emaMsPerSubstep > 0)) {
    return { substeps: planned, h, simDt: cappedDt, budgeted: false };
  }
  const allowed = Math.floor(IMPACT_SOLVER_BUDGET_MS / emaMsPerSubstep);
  const minSubsteps = Math.min(planned, Math.ceil(IMPACT_SOLVER_MIN_SIM_DT / h));
  const substeps = Math.max(minSubsteps, Math.min(planned, allowed));
  return { substeps, h, simDt: substeps * h, budgeted: substeps < planned };
}

/**
 * Real-Time BeamNG.drive-style 3D Node, Beam & Elasto-Plastic Bending-Hinge Soft-Body Solver:
 *  - 118 JBeam nodes: 90 chassis/skin + 12 greenhouse roof + 12 internal engine bay + 4 physical wheel hubs
 *  - Physical 4-corner suspension beams (wishbones, MacPherson struts, tie-rods, halfshafts) with breakGroups
 *  - Independent multi-stage hinged panels (hood, doorL, doorR, trunk: latch -> dynamic flap -> hinge shear)
 *  - Full 3D 6-DOF rollover, airborne launch & roof-crush dynamics across 7 barriers & BeamNG obstacles
 *  - Per-pane glass shatter deformGroups, surface abrasion (bare-metal shader), scrape sparks & engine fire
 */
export class SoftBodyCarPhysics {
  public readonly nodes: PhysicsNode[] = [];
  public readonly beams: PhysicsBeam[] = [];
  public readonly bendingJoints: PhysicsBendingJoint[] = [];

  private readonly gridIndex: number[][][] = [];
  // Physical wheel hub node IDs [FL, FR, RL, RR]
  public readonly wheelHubNodeIds: [number, number, number, number] = [-1, -1, -1, -1];
  // Beam index ranges for each wheel corner's suspension [FL, FR, RL, RR]
  private readonly suspBeamIndices: [number[], number[], number[], number[]] = [[], [], [], []];

  public phase: CrashTelemetry['phase'] = 'idle';
  public impactType: ImpactType = 'full';
  /**
   * External interaction (node grabber / thrown objects): while true the
   * solver stays in the live soft-body 'impact' phase (never settles, never
   * falls back to the rigid free-drive pose that would erase deformation)
   * and `externalForceHook` runs inside every physics substep, after the
   * built-in node forces, so it can add capped forces to node fx/fy/fz.
   * Inert (false / null) for every crash scenario — the 64 km/h reference
   * path is byte-for-byte the old one.
   */
  public externalInteractionActive = false;
  public externalForceHook: ((h: number) => void) | null = null;
  public targetSpeedKmh = 64;
  private currentSpeedMs = 0;
  private prevCabinVz = 0;
  private prevCabinVx = 0;
  private prevCabinVy = 0;
  private peakG = 0;
  private currentG = 0;
  private impactStartTime = -1;
  private settledCalmTime = 0;
  private prevSettleX = 0;
  private prevSettleY = 0;
  private prevSettleZ = 0;
  private prevSettleYaw = 0;
  private impactEndTime = -1;
  private simTime = 0;
  private reboundAfterImpact = 0;
  private hasEmittedImpactBurst = false;
  private hasEmittedSecondaryBurst = false;
  private pendingBursts: ImpactBurstEvent[] = [];
  private brokenGroups = new Set<BreakGroupId>();
  private pendingBreakEvents: BreakGroupEvent[] = [];
  private pendingGlassEvents: GlassShatterEvent[] = [];
  private pendingSparkEvents: ScrapeSparkEvent[] = [];
  private sparkCooldown = 0;
  private breakEvalCounter = 0;
  // Measured solver cost (iteration 5 budget above). 0 = unknown yet,
  // first impact frame runs the capped-but-untrimmed plan.
  private solverMsPerSubstepEma = 0;
  /** Substeps executed by the last solver call (perf HUD). */
  public lastSolverSubsteps = 0;
  /** Simulated ms advanced by the last solver call (perf HUD). */
  public lastSolverSimDtMs = 0;
  /** True when the last solver call was trimmed by the time budget. */
  public lastSolverBudgeted = false;

  private recordSolverCost(elapsedMs: number, substeps: number): void {
    if (substeps < 8 || !(elapsedMs > 0)) return;
    const sample = elapsedMs / substeps;
    // Fast to learn a spike, slow to forget it (same asymmetry as the
    // frame EMA): one cheap post-crush frame must not re-arm 90
    // substeps while the wreck is still folding.
    const alpha =
      this.solverMsPerSubstepEma === 0 || sample > this.solverMsPerSubstepEma
        ? 0.5
        : 0.15;
    this.solverMsPerSubstepEma += (sample - this.solverMsPerSubstepEma) * alpha;
  }

  public readonly hingedPanels: Record<HingedPanelId, HingedPanelState> = {
    hood: { latchBroken: false, hingeBroken: false, angleRad: 0, angVel: 0, maxAngleRad: 1.38 },
    doorL: { latchBroken: false, hingeBroken: false, angleRad: 0, angVel: 0, maxAngleRad: 1.35 },
    doorR: { latchBroken: false, hingeBroken: false, angleRad: 0, angVel: 0, maxAngleRad: 1.35 },
    trunk: { latchBroken: false, hingeBroken: false, angleRad: 0, angVel: 0, maxAngleRad: 1.28 },
  };

  public readonly glassBroken: Record<GlassPaneId, boolean> = {
    windshield: false,
    doorGlassL: false,
    doorGlassR: false,
    rearGlass: false,
  };

  /** Genuine CrashBreakup-style two-half chassis split state (front/rear independent rigid separation). */
  public chassisSplit = {
    active: false,
    splitZRest: -0.15,
    splitTime: 0,
    rearOffsetX: 0,
    rearOffsetY: 0,
    rearOffsetZ: 0,
    rearVelX: 0,
    rearVelY: 0,
    rearVelZ: 0,
    rearPitch: 0,
    rearYaw: 0,
    rearRoll: 0,
    rearAngVelX: 0,
    rearAngVelY: 0,
    rearAngVelZ: 0,
  };

  public engineSmokeIntensity = 0;
  public engineFireIntensity = 0;
  public impactShakeIntensity = 0;

  private readonly restNoseToCabinDist: number;
  private readonly restFirewallToRearDist: number;
  private readonly restEngineBayDist: number;
  private readonly restMidHoodY: number;
  private readonly restFenderHalfW: number;
  private readonly restRoofHeight: number;
  // Exact rest cabin rake cosine & sine so getCabinPose() returns exact identity at rest (zero pre-impact nose snap!)
  private restCabinCos = 1;
  private restCabinSin = 0;

  public cabinCenterX = 0;
  public cabinCenterY = 0.65;
  public cabinCenterZ = 0;
  public cabinYawRad = 0;
  public cabinRollRad = 0;
  public cabinPitchRad = 0;
  public maxRollDeg = 0;
  private prevRollRad = 0;
  private cumulativeRollRad = 0;
  public rigidTravelZ = 0;
  public carForwardSpeedMs = 0;
  public livePose: RigidPose = {
    x: 0, y: 0.65, z: 0,
    rx: 1, ry: 0, rz: 0,
    ux: 0, uy: 1, uz: 0,
    fx: 0, fy: 0, fz: 1,
    yawRad: 0, damage: 0,
  };

  // BeamNG Free-Drive Interactive State (BMW G82 M4 S58 510 hp + ZF 8HP76 8-Speed Auto + Pacejka 4-Wheel Dynamics)
  public drivingControls: DrivingControls = {
    throttle: 0,
    brake: 0,
    steer: 0,
    handbrake: false,
  };
  public driveSteerRad = 0;
  public driveRpm = 820;
  public driveGear = 0;
  public driveIsReversing = false;
  public driveIsBraking = false;
  public isFreeDriveActive = false;
  public driveBoostBar = -0.55;
  public driveTireSlip = 0;
  public driveRearWheelSpin = 0;
  public driveDriftAngleDeg = 0;
  public driveLatG = 0;
  public driveLongG = 0;
  public driveAbsActive = false;
  public driveTcsActive = false;
  public driveVx = 0;
  public driveVz = 0;
  private driveX = 0;
  private driveZ = 0;
  private driveYaw = 0;
  private driveYawRate = 0;
  private drivePitch = 0;
  private drivePitchVel = 0;
  private driveRoll = 0;
  private driveRollVel = 0;
  private driveHeave = 0;
  private driveHeaveVel = 0;
  private drivePrevFwdSpeed = 0;
  private driveSteerSmoothed = 0;
  private driveShiftCutTimer = 0;
  private driveShiftCooldown = 0;
  private drivePrevThrottle = 0;
  private driveBackfireTimer = 0;
  private driveBackfireRemaining = 0;
  private pendingDriveAudioEvents: DriveAudioEvent[] = [];
  private vfSim = new VehicleFundamentalsSim();
  private vehicleModelId: CarModelId = 'bmw-m4-gltf';
  // Weather surface grip (1 = dry; snow lowers it). Stored here so a
  // vehicle-model switch (which rebuilds the VF sim) keeps the surface.
  private surfaceGripScale = 1;
  private surfaceRollingExtra = 0;

  /**
   * Set the driving-surface grip (snow weather: ~0.38 + extra rolling
   * resistance). Free-drive tire forces only: the crash solver and the
   * 64 km/h reference are untouched, and dry (1, 0) is bit-identical
   * to the previous behaviour.
   */
  public setSurfaceGrip(gripScale: number, extraRollingResistance = 0): void {
    this.surfaceGripScale = gripScale;
    this.surfaceRollingExtra = extraRollingResistance;
    this.vfSim.setSurfaceGrip(gripScale, extraRollingResistance);
  }

  public get surfaceGrip(): number {
    return this.surfaceGripScale;
  }

  /**
   * Active-spoiler aero (Hyper GT): downforce (N, rear axle load) and
   * drag (N, opposing velocity) for the free-drive VF sim only. Zero
   * (every other car / crash path) is bit-identical to before.
   */
  public setActiveSpoilerAero(downforceN: number, dragN: number): void {
    this.vfSim.spoilerDownforceN = Math.max(0, downforceN);
    this.vfSim.spoilerDragN = Math.max(0, dragN);
  }

  // Permanent Proving Ground lane offset + Live BeamNG 4-Corner Suspension Tuning!
  public laneOffsetX = 0;
  public enableWorldObstacles = false;
  // Hugo 2026-12-31: only Grid + Forest maps remain.
  /** Forest Highway / Forest Mist (same loop, variant = direction+preset). */
  public forestMapMode = false;
  public forestVariant: ForestVariant = 'golden';
  public setForestMapMode(enabled: boolean, variant: ForestVariant = 'golden'): void {
    this.forestMapMode = enabled;
    this.forestVariant = variant;
    if (enabled) {
      this.enableWorldObstacles = false;
      this.laneOffsetX = 0;
    }
  }

  private sampleCurrentGroundY(wx: number, wz: number): number {
    if (this.forestMapMode) return forestGroundHeightAt(wx, wz);
    if (this.enableWorldObstacles) return sampleWorldGroundHeight(wx, wz);
    return 0;
  }

  public isSuvFrame = false;
  public suspensionTuning: SuspensionTuning = { ...DEFAULT_SUSPENSION_TUNING };

  /**
   * Switches both the JBeam chassis structural class AND the VehicleFundamentals powertrain
   * (mass, engine torque curve, AWD/RWD drivetrain, gear ratios, redline, aero drag).
   */
  public setVehicleModel(modelId: CarModelId): void {
    // Heavy-duty frame class: V8 SUV + off-road pickup (2,650 kg).
    this.setVehicleClass(modelId === 'bmw-x7-m60i' || modelId === 'apex-offroad-pickup');
    if (this.vehicleModelId === modelId) return;
    this.vehicleModelId = modelId;
    const prevX = this.driveX;
    const prevZ = this.driveZ;
    const prevYaw = this.driveYaw;
    const prevVx = this.driveVx;
    const prevVz = this.driveVz;
    const gY = this.sampleCurrentGroundY(prevX, prevZ);
    this.vfSim = new VehicleFundamentalsSim(getVehicleVFSettings(modelId));
    this.vfSim.setSurfaceGrip(this.surfaceGripScale, this.surfaceRollingExtra);
    this.vfSim.resetPose(
      prevX,
      prevZ,
      prevYaw,
      prevVx,
      prevVz,
      0,
      this.suspensionTuning.rideHeightCm / 100,
      gY
    );
  }

  /**
   * Adjusts chassis mass, stiffness, damping, and yield/fracture strength for SUV vs coupe/sedan.
   * Uses exact next/prev transition ratios so switching vehicles repeatedly never compounds.
   */
  public setVehicleClass(isSuv: boolean): void {
    if (this.isSuvFrame === isSuv) return;
    const prevMass = this.isSuvFrame ? 1.4 : 1.0;
    const nextMass = isSuv ? 1.4 : 1.0;
    const massRatio = nextMass / prevMass;

    const prevStiff = this.isSuvFrame ? 1.45 : 1.0;
    const nextStiff = isSuv ? 1.45 : 1.0;
    const stiffRatio = nextStiff / prevStiff;

    const prevDamp = this.isSuvFrame ? 1.25 : 1.0;
    const nextDamp = isSuv ? 1.25 : 1.0;
    const dampRatio = nextDamp / prevDamp;

    const prevStrength = this.isSuvFrame ? 1.42 : 1.0;
    const nextStrength = isSuv ? 1.42 : 1.0;
    const strengthRatio = nextStrength / prevStrength;

    for (const n of this.nodes) {
      n.mass *= massRatio;
      n.invMass = n.mass > 0 ? 1 / n.mass : 0;
    }
    for (const b of this.beams) {
      b.stiffness *= stiffRatio;
      b.damping *= dampRatio;
      b.deformForceComp *= strengthRatio;
      b.deformForceTens *= strengthRatio;
      b.baseDeformForceComp *= strengthRatio;
      b.baseDeformForceTens *= strengthRatio;
      b.beamStrength *= strengthRatio;
      b.yieldStressMPa *= strengthRatio;
    }
    this.isSuvFrame = isSuv;
  }
  public wheelGroundY: [number, number, number, number] = [0, 0, 0, 0];
  public wheelCompression: [number, number, number, number] = [0, 0, 0, 0];
  /** Tire contact per corner (FL, FR, RL, RR); false = airborne past droop. */
  public wheelGrounded: [boolean, boolean, boolean, boolean] = [true, true, true, true];
  public wheelLoadN: [number, number, number, number] = [0, 0, 0, 0];
  private prevWheelGroundY: [number, number, number, number] = [0, 0, 0, 0];
  private pendingSuspensionThump = 0;

  private static readonly WHEEL_GROUPS: readonly BreakGroupId[] = [
    'wheel_FL',
    'wheel_FR',
    'wheel_RL',
    'wheel_RR',
  ];
  // Pre-computed transverse & longitudinal sheet-metal/chassis node pairs for zero-tunneling Rigid Pole wrap collisions
  private poleCrossPairs: Array<[number, number]> = [];
  private poleSidePairs: Array<[number, number]> = [];
  // Euro NCAP AE-MDB Mobile Deformable Barrier trolley state (side-mdb mode)
  public mdb: MdbTrolleyState = {
    active: false,
    x: 6.5,
    y: 0,
    z: 50.1,
    vx: 0,
    vz: 0,
    mass: 1400,
    crushM: 0,
    halfX: 1.28,
    halfZ: 0.85,
    height: 0.90,
    groundY: 0.24,
    wheelSpinRad: 0,
    faceYMin: 0.12,
    faceYMax: 1.06,
    crushCapM: 0.42,
    wheelRadiusM: 0.34,
    launchedSpeedKmh: 0,
    impactSpeedKmh: 0,
  };
  // Hugo 2027-01-01 (21h15): Side Impact Low — same yellow trolley,
  // parked east of its lane ready to charge the driver side low.
  // Parked pose is the spawn pose (see reset()).
  public sideLowTrolley: MdbTrolleyState = {
    active: false,
    x: 0,
    y: 0,
    z: 0,
    vx: 0,
    vz: 0,
    mass: SIDE_IMPACT_LOW.massKg,
    crushM: 0,
    halfX: OFFSET40_LOW_TROLLEY.lengthM / 2,
    halfZ: OFFSET40_LOW_TROLLEY.widthM / 2,
    height: SIDE_IMPACT_LOW.faceYMax,
    groundY: SIDE_IMPACT_LOW.faceYMin,
    wheelSpinRad: 0,
    faceYMin: SIDE_IMPACT_LOW.faceYMin,
    faceYMax: SIDE_IMPACT_LOW.faceYMax,
    crushCapM: 0.44,
    wheelRadiusM: OFFSET40_LOW_TROLLEY.wheelRadiusM,
    launchedSpeedKmh: 0,
    impactSpeedKmh: 0,
  };
  public offsetLowWall: OffsetLowWallState = { crushM: 0 };
  // Hugo 2027-01-01: wheeled yellow MPDB-style trolley for the low
  // 40% offset lane. It starts on the obstacle line and rolls back.
  public offsetLowTrolley: OffsetLowTrolleyState = {
    active: true,
    offsetZ: 0,
    velocityZ: 0,
    crushM: 0,
    wheelSpinRad: 0,
    frameBendRad: 0,
    peakVelocityZ: 0,
  };
  public c2cRole: 'none' | 'player' | 'opponent' = 'none';
  private approachVx = 0;
  private approachVz = 0;
  private prevWorldCabinVx = 0;
  private prevWorldCabinVz = 0;
  // Authentic BeamNG millimeter-scale crash variation state
  private crashVariationCounter = 0;
  private activeVariationSeed = 0;
  private launchOffsetX = 0;
  private launchYawRad = 0;
  // Tracks whether a corkscrew-ramp barrel-rolling car has launched airborne and then slammed onto tarmac (zero mid-air part loss!)
  private rampWasAirborne = false;
  private hasGroundSlamAfterRoll = false;
  // Precomputed zero-allocation hot-path caches (immutable topology built once in constructor)
  private beamCaches: Array<{
    na: PhysicsNode;
    nb: PhysicsNode;
    invInitLen: number;
    invStiffness: number;
    invAreaMm2: number;
    invYieldStress: number;
    springbackFrac: number;
    maxTensRatio: number;
    minStackDist: number;
    maxLIntact: number;
    maxLBroken: number;
    maxLIntactSq: number;
    maxLBrokenSq: number;
    isWheelHubBeam: boolean;
  }> = [];
  private jointCaches: Array<{
    na: PhysicsNode;
    np: PhysicsNode;
    nb: PhysicsNode;
    restSpan: number;
    invRestChordDir: number;
    restOff: number;
    isUpwardHoodV: boolean;
    isFenderBend: boolean;
    isDownFoldChassis: boolean;
    isAddedChassisHinge: boolean;
    isFlippedBiasHinge: boolean;
    isRockerHinge: boolean;
    isDoorBeltDownFold: boolean;
    baseBiasX: number;
    baseBiasY: number;
    baseRestOff: number;
    // Buckle bias at full severe-impact blend (unit, car-local). For sill
    // hinges this is the joint's stamped bias; door beltline hinges blend
    // from their upward stamped bias to a downward one (Hugo 2026-12-26).
    sevBiasX: number;
    sevBiasY: number;
    sevRestOff: number;
    restUpOff: number;
    minSpanComp: number;
    kBuck: number;
    cBuck: number;
    invEffStiffIntact: number;
    invEffStiffCollapsed: number;
  }> = [];
  private nodeWheelCorner = new Int8Array(0);
  private nodeWheelRadius = new Float64Array(0);
  private nodeIsAxleZone = new Uint8Array(0);
  private nodeWheelSupportCode = new Uint8Array(0); // 0=none,1=FL,2=FR,3=FL&FR,4=RL,5=RR,6=RL&RR,7=FL&RL,8=FR&RR,9=ALL
  private nodeNearbyWheelCode = new Uint8Array(0); // 0=none,1=FL|FR,2=RL|RR,3=FL,4=FR,5=FL|RL,6=FR|RR,7=(FL&FR)|(RL&RR)
  private poleCrossNodesA: PhysicsNode[] = [];
  private poleCrossNodesB: PhysicsNode[] = [];
  private poleSideNodesA: PhysicsNode[] = [];
  private poleSideNodesB: PhysicsNode[] = [];
  private suspBeamRefs: PhysicsBeam[][] = [[], [], [], []];
  private cabFL!: PhysicsNode;
  private cabFR!: PhysicsNode;
  private cabRL!: PhysicsNode;
  private cabRR!: PhysicsNode;
  private cabV1!: PhysicsNode;
  private cabV2!: PhysicsNode;
  private cabV3!: PhysicsNode;
  private cabV4!: PhysicsNode;
  private cabN0!: PhysicsNode;
  private cabN1!: PhysicsNode;
  private cabRestCx = 0;
  private cabRestCy = 0;
  private cabRestCz = 0;
  private hoodFrontNodes: PhysicsNode[] = [];
  private noseLowNodes: PhysicsNode[] = [];
  private engBayNodes: PhysicsNode[] = [];
  private hoodBayNodes: PhysicsNode[] = [];
  private rearRow7Nodes: PhysicsNode[] = [];
  private rearRow8Nodes: PhysicsNode[] = [];
  private rearLiftNodes: PhysicsNode[] = [];
  private roofTopNodes: PhysicsNode[] = [];
  private roofBotNodes: PhysicsNode[] = [];
  private nonInvPairs: Array<{
    nF: PhysicsNode;
    nB: PhysicsNode;
    restGap: number;
    baseFrac: number;
    extremeSlope: number;
  }> = [];
  private nNoseC!: PhysicsNode;
  private nNoseUp!: PhysicsNode;
  private nNoseL!: PhysicsNode;
  private nNoseR!: PhysicsNode;
  private nNoseLowL!: PhysicsNode;
  private nHubL!: PhysicsNode;
  private nHubR!: PhysicsNode;
  private nHubL3!: PhysicsNode;
  private nHubR3!: PhysicsNode;
  private nRearHubL!: PhysicsNode;
  private nRearHubR!: PhysicsNode;
  private nMirrorL!: PhysicsNode;
  private nMirrorR!: PhysicsNode;
  private nRoofC!: PhysicsNode;
  private nRoofL!: PhysicsNode;
  private nRoofR!: PhysicsNode;
  private nRearC!: PhysicsNode;
  private nRear80!: PhysicsNode;
  private nRear82!: PhysicsNode;
  private nRear84!: PhysicsNode;
  private nRear180!: PhysicsNode;
  private nRear184!: PhysicsNode;
  private doorLNode!: PhysicsNode;
  private doorRNode!: PhysicsNode;
  private doorRLNode!: PhysicsNode;
  private doorRRNode!: PhysicsNode;
  private nDoorL05!: PhysicsNode;
  private nDoorR05!: PhysicsNode;
  private nDoorRL7!: PhysicsNode;
  private nDoorRL06!: PhysicsNode;
  private nDoorRR7!: PhysicsNode;
  private nDoorRR06!: PhysicsNode;
  private nAPillarL!: PhysicsNode;
  private nAPillarR!: PhysicsNode;
  private hoodNode!: PhysicsNode;
  private nHoodFront1!: PhysicsNode;
  /**
   * Measured deformation of the hood latch + its radiator-support mount
   * (Hugo 2026-12-26: "si le truc qui tient le hood se déforme, le hood
   * s'ouvre"). latchStrain = radiator-support crush (m, support-to-
   * firewall distance shortening, rotation-invariant) + 0.5 * front hood
   * segment (iz0->iz1) axial compression ratio. Peaks measured headless:
   * full 50 = 0.38, full 64 = 0.70, offset40 64 = 0.43, small25 64 =
   * 0.11, pole 64 = 0.70 (all stay latched, Euro NCAP zero-detachment);
   * full 80 = 0.81, offset40 120 = 0.81, pole 72 = 0.76 (latch pops,
   * hood opens on its rear hinges). Pop threshold 0.74.
   */
  public hoodLatchStrain = 0;
  public hoodLatchStrainPeak = 0;
  private nFendL!: PhysicsNode;
  private nFendR!: PhysicsNode;
  private nFireC!: PhysicsNode;
  private nRearRoof!: PhysicsNode;
  private radNode!: PhysicsNode;
  private fireWallNode!: PhysicsNode;
  private engBlock22!: PhysicsNode;
  private engBlock23!: PhysicsNode;
  private engBlock21!: PhysicsNode;
  private wNodeFL!: PhysicsNode;
  private wNodeFR!: PhysicsNode;
  private wNodeRL!: PhysicsNode;
  private wNodeRR!: PhysicsNode;

  public get hasImpacted(): boolean {
    return this.impactStartTime >= 0;
  }

  public drainDriveAudioEvents(): DriveAudioEvent[] {
    if (this.pendingDriveAudioEvents.length === 0) return EMPTY_EVENTS as unknown as DriveAudioEvent[];
    const out = this.pendingDriveAudioEvents;
    this.pendingDriveAudioEvents = [];
    return out;
  }

  constructor() {
    this.buildJBeamSkeleton();
    this.buildPoleCrossPairs();
    this.initHotPathCaches();

    const noseC = this.nNoseUp;
    const cabinC = this.cabN0;
    const firewallC = this.cabN1;
    const rearC = this.nRear82;
    const hoodMid = this.hoodNode;
    const fenderL = this.getNode(1, 2, 4);
    const radC = this.radNode;
    const midFireC = this.fireWallNode;
    const roofC = this.nRoofC;

    // Precompute rest cabin basis pitch rake between iz=4 and iz=7 lower rail nodes
    const cabFL = this.cabFL;
    const cabFR = this.cabFR;
    const cabRL = this.cabRL;
    const cabRR = this.cabRR;
    const rfy = 0.5 * (cabFL.ry + cabFR.ry) - 0.5 * (cabRL.ry + cabRR.ry);
    const rfz = 0.5 * (cabFL.rz + cabFR.rz) - 0.5 * (cabRL.rz + cabRR.rz);
    const rfLen = Math.sqrt(rfy * rfy + rfz * rfz) || 1;
    this.restCabinCos = rfz / rfLen;
    this.restCabinSin = -rfy / rfLen;

    this.restNoseToCabinDist = noseC.rz - cabinC.rz;
    this.restFirewallToRearDist = firewallC.rz - rearC.rz;
    this.restEngineBayDist = radC.rz - midFireC.rz;
    this.restMidHoodY = hoodMid.ry;
    this.restFenderHalfW = Math.abs(fenderL.rx);
    this.restRoofHeight = roofC.ry - cabinC.ry;
    this.updateCabinReference();
  }

  private initHotPathCaches(): void {
    const nLen = this.nodes.length;
    this.nodeWheelCorner = new Int8Array(nLen);
    this.nodeWheelRadius = new Float64Array(nLen);
    this.nodeIsAxleZone = new Uint8Array(nLen);
    this.nodeWheelSupportCode = new Uint8Array(nLen);
    this.nodeNearbyWheelCode = new Uint8Array(nLen);

    for (let i = 0; i < nLen; i++) {
      const n = this.nodes[i];
      this.nodeWheelCorner[i] =
        n.zone === 'wheelHub' ? (n.iz <= 3 ? (n.rx >= 0 ? 0 : 1) : n.rx >= 0 ? 2 : 3) : -1;
      this.nodeWheelRadius[i] = n.rz > 0 ? BMW_DIMS.frontWheelRadius : BMW_DIMS.rearWheelRadius;
      this.nodeIsAxleZone[i] = (n.iz === 2 || n.iz === 7) && n.ix !== 2 ? 1 : 0;
      if (n.iy === 0) {
        let sup = 0;
        if (n.iz <= 3) sup = n.ix >= 3 ? 1 : n.ix <= 1 ? 2 : 3;
        else if (n.iz >= 6) sup = n.ix >= 3 ? 4 : n.ix <= 1 ? 5 : 6;
        else sup = n.ix >= 3 ? 7 : n.ix <= 1 ? 8 : 9;
        this.nodeWheelSupportCode[i] = sup;

        let near = 0;
        if (n.ix === 2 && n.iz <= 3) near = 1;
        else if (n.ix === 2 && n.iz >= 6) near = 2;
        else if (n.iz === 4) near = n.ix >= 3 ? 3 : n.ix <= 1 ? 4 : 1;
        else if (n.iz === 5) near = n.ix >= 3 ? 5 : n.ix <= 1 ? 6 : 7;
        this.nodeNearbyWheelCode[i] = near;
      }
    }

    this.beamCaches = this.beams.map((b) => {
      const na = this.nodes[b.a];
      const nb = this.nodes[b.b];
      const role = b.role;
      const springbackFrac = role === 'cabinCage' || role === 'roofPillar' ? 0.045 : 0.025;
      const maxTensRatio =
        role === 'cabinCage' || role === 'roofPillar'
          ? 1.14 // boron cell yields progressively once the nose is exhausted (no cabin wall)
          : role === 'rearFrame' ||
              role === 'frontRail' ||
              role === 'engineMount' ||
              role === 'firewall'
            ? 1.18
            : 1.55;
      const minStackFrac =
        role === 'crashCan' || role === 'radCore'
          ? 0.12
          : role === 'frontRail' || role === 'engineMount' || role === 'strutBrace'
            ? 0.15
            : role === 'engineBlock'
              ? 0.42
              : role === 'cabinCage' || role === 'firewall' || role === 'roofPillar'
                ? 0.16
                : role === 'rearFrame'
                  ? 0.12
                  : 0.14;
      const maxLIntact = b.initLen * 1.18;
      const maxLBroken = b.initLen * 1.48;
      return {
        na,
        nb,
        invInitLen: 1 / b.initLen,
        invStiffness: 1 / b.stiffness,
        invAreaMm2: 1 / b.areaMm2,
        invYieldStress: 1 / Math.max(10, b.yieldStressMPa),
        springbackFrac,
        maxTensRatio,
        minStackDist: b.initLen * minStackFrac,
        maxLIntact,
        maxLBroken,
        maxLIntactSq: maxLIntact * maxLIntact,
        maxLBrokenSq: maxLBroken * maxLBroken,
        isWheelHubBeam: na.zone === 'wheelHub' || nb.zone === 'wheelHub',
      };
    });

    this.jointCaches = this.bendingJoints.map((j) => {
      const na = this.nodes[j.a];
      const np = this.nodes[j.pivot];
      const nb = this.nodes[j.b];
      const dx = nb.rx - na.rx;
      const dy = nb.ry - na.ry;
      const dz = nb.rz - na.rz;
      const restSpan = Math.sqrt(dx * dx + dy * dy + dz * dz);
      const restMidX = 0.5 * (na.rx + nb.rx);
      const restMidY = 0.5 * (na.ry + nb.ry);
      const restMidZ = 0.5 * (na.rz + nb.rz);
      const restOff =
        (np.rx - restMidX) * j.biasX +
        (np.ry - restMidY) * j.biasY +
        (np.rz - restMidZ) * j.biasZ;
      const isUpwardHoodV = j.role === 'hoodCrease' && j.biasY > 0;
      const kBuck =
        j.role === 'hoodCrease'
          ? 22_000
          : j.role === 'fenderBend'
            ? 28_000
            : j.role === 'engineSubframe'
              ? 26_000
              : j.role === 'frontRailBend'
                ? 19_000
                : j.role === 'roofRailBend' || j.role === 'aPillarBend'
                  ? 21_000
                  : 14_000;
      const cBuck = j.role === 'hoodCrease' || j.role === 'fenderBend' ? 420 : 500;
      // Door beltline hinges (iy=1, pivots iz=4..6) carry an upward stamped
      // bias (+0.25) that bowed the door/sill line up at high speed; in
      // severe impacts they blend to a downward bias (-0.35) like the sill
      // hinges below them. Other flipped hinges keep their stamped bias.
      const isDoorBeltDownFold =
        j.role === 'doorBeltBend' && np.iy === 1 && np.iz >= 4 && np.iz <= 6;
      const baseInp =
        np.ix === 0 || np.ix === 4
          ? [Math.sign(np.ix - 2) * 0.5, 0.2]
          : [(np.ix - 2) * 0.3, np.iz === 6 ? -0.55 : 0.45];
      const baseBiasLen = Math.hypot(baseInp[0], baseInp[1]);
      // Door beltline base bias is its real stamped bias, so low-speed
      // buckling is bit-identical; only the severe blend points down.
      const baseBiasX = isDoorBeltDownFold ? j.biasX : baseInp[0] / baseBiasLen;
      const baseBiasY = isDoorBeltDownFold ? j.biasY : baseInp[1] / baseBiasLen;
      const sevBiasRawX = isDoorBeltDownFold ? Math.sign(np.ix - 2) : j.biasX;
      const sevBiasRawY = isDoorBeltDownFold ? -0.35 : j.biasY;
      const sevBiasLen = Math.hypot(sevBiasRawX, sevBiasRawY) || 1;
      const sevBiasX = sevBiasRawX / sevBiasLen;
      const sevBiasY = sevBiasRawY / sevBiasLen;
      return {
        na,
        np,
        nb,
        restSpan,
        invRestChordDir: 1 / Math.max(0.2, restSpan),
        restOff,
        isUpwardHoodV,
        isFenderBend: j.role === 'fenderBend',
        isDownFoldChassis:
          // Front rail hinges all fold down in severe impacts (their
          // stamped biases -0.30..-0.45 missed the old -0.45 cutoff, so
          // the inner axle station kept peaking above the sill line).
          j.role === 'frontRailBend' ||
          (j.role === 'sillBend' && j.biasY < -0.45) ||
          isDoorBeltDownFold,
        // Hinges added for the down-fold fix (outer front sills incl. the
        // iz=3 pivot ahead of the A-pillar, floorpan firewall station):
        // inert below severe-impact speeds so the Euro NCAP calibration
        // is untouched.
        isAddedChassisHinge:
          j.role === 'sillBend' &&
          np.iy === 0 &&
          ((np.iz <= 3 && (np.ix === 0 || np.ix === 4)) ||
            (np.iz === 4 && np.ix >= 1 && np.ix <= 3)),
        // Sill/floorpan/door-belt hinges whose severe-impact bias points
        // down instead of up: the downward bias only acts in severe
        // impacts, low speeds keep the calibrated stamped direction.
        isFlippedBiasHinge:
          (j.role === 'sillBend' &&
            np.iy === 0 &&
            ((np.iz >= 4 && (np.ix === 0 || np.ix === 4)) ||
              (np.iz >= 5 && np.ix >= 1 && np.ix <= 3))) ||
          isDoorBeltDownFold,
        // Rocker sill hinges: buckling gain 0.18 is too weak to fold the
        // door sill down at speed; boosted toward 0.45 in severe impacts.
        isDoorBeltDownFold,
        isRockerHinge:
          j.role === 'sillBend' &&
          np.iy === 0 &&
          np.iz >= 4 &&
          np.iz <= 7 &&
          (np.ix === 0 || np.ix === 4),
        // Pre-fix stamped bias (unit, car-local) for flipped hinges, so
        // low-severity impacts keep the calibrated buckle direction and
        // severe impacts blend to the downward fold.
        baseBiasX,
        baseBiasY,
        baseRestOff:
          (np.rx - restMidX) * baseBiasX + (np.ry - restMidY) * baseBiasY,
        sevBiasX,
        sevBiasY,
        sevRestOff:
          (np.rx - restMidX) * sevBiasX + (np.ry - restMidY) * sevBiasY,
        restUpOff: np.ry - restMidY,
        minSpanComp: isUpwardHoodV ? 0.046 : 0.018,
        kBuck,
        cBuck,
        invEffStiffIntact: 1 / Math.max(100, j.stiffnessNm),
        invEffStiffCollapsed: 1 / Math.max(100, j.stiffnessNm * 0.25),
      };
    });

    this.poleCrossNodesA = this.poleCrossPairs.map((p) => this.nodes[p[0]]);
    this.poleCrossNodesB = this.poleCrossPairs.map((p) => this.nodes[p[1]]);
    this.poleSideNodesA = this.poleSidePairs.map((p) => this.nodes[p[0]]);
    this.poleSideNodesB = this.poleSidePairs.map((p) => this.nodes[p[1]]);
    this.suspBeamRefs = this.suspBeamIndices.map((arr) => arr.map((bi) => this.beams[bi]));

    this.cabFL = this.getNode(0, 4, 3);
    this.cabFR = this.getNode(0, 4, 1);
    this.cabRL = this.getNode(0, 7, 3);
    this.cabRR = this.getNode(0, 7, 1);
    this.cabRestCx = 0.25 * (this.cabFL.rx + this.cabFR.rx + this.cabRL.rx + this.cabRR.rx);
    this.cabRestCy = 0.25 * (this.cabFL.ry + this.cabFR.ry + this.cabRL.ry + this.cabRR.ry);
    this.cabRestCz = 0.25 * (this.cabFL.rz + this.cabFR.rz + this.cabRL.rz + this.cabRR.rz);
    this.cabV1 = this.getNode(0, 5, 1);
    this.cabV2 = this.getNode(0, 5, 3);
    this.cabV3 = this.getNode(0, 6, 1);
    this.cabV4 = this.getNode(0, 6, 3);
    this.cabN0 = this.getNode(0, 5, 2);
    this.cabN1 = this.getNode(0, 4, 2);

    this.hoodFrontNodes = [];
    this.noseLowNodes = [];
    for (let ix = 1; ix <= 3; ix++) {
      this.hoodFrontNodes.push(this.getNode(1, 0, ix));
      this.noseLowNodes.push(this.getNode(0, 0, ix));
    }
    this.engBayNodes = [];
    this.hoodBayNodes = [];
    for (let izE = 1; izE <= 3; izE++) {
      for (let ix = 1; ix <= 3; ix++) {
        this.engBayNodes.push(this.getNode(3, izE, ix));
        this.hoodBayNodes.push(this.getNode(1, izE, ix));
      }
    }
    this.rearRow7Nodes = [];
    this.rearRow8Nodes = [];
    for (let ix = 0; ix < 5; ix++) {
      this.rearRow7Nodes.push(this.getNode(0, 7, ix));
      this.rearRow8Nodes.push(this.getNode(0, 8, ix));
    }
    this.rearLiftNodes = [];
    for (let izR = 6; izR <= 8; izR++) {
      for (let ix = 0; ix < 5; ix++) {
        this.rearLiftNodes.push(this.getNode(0, izR, ix));
      }
    }
    this.roofTopNodes = [];
    this.roofBotNodes = [];
    for (let izR = 4; izR <= 7; izR++) {
      for (let ixR = 1; ixR <= 3; ixR++) {
        this.roofTopNodes.push(this.getNode(2, izR, ixR));
        this.roofBotNodes.push(this.getNode(0, izR, ixR));
      }
    }

    this.nonInvPairs = [];
    for (let iz = 0; iz < JBEAM_Z_STATIONS.length - 1; iz++) {
      const restGap = JBEAM_Z_STATIONS[iz] - JBEAM_Z_STATIONS[iz + 1];
      const baseLow =
        iz === 0 ? 0.11 : iz === 1 ? 0.12 : iz === 2 ? 0.13 : iz === 3 ? 0.16 : iz === 4 ? 0.17 : iz === 5 ? 0.18 : 0.16;
      const slopeLow =
        iz === 0 ? 0.03 : iz === 1 ? 0.03 : iz === 2 ? 0.03 : iz === 3 ? 0.04 : iz === 4 ? 0.05 : iz === 5 ? 0.05 : 0.04;
      const baseUp =
        iz === 0 ? 0.10 : iz === 1 ? 0.11 : iz === 2 ? 0.13 : iz === 3 ? 0.15 : iz === 4 ? 0.17 : iz === 5 ? 0.18 : 0.16;
      const slopeUp =
        iz === 0 ? 0.02 : iz === 1 ? 0.02 : iz === 2 ? 0.03 : iz === 3 ? 0.04 : iz === 4 ? 0.05 : iz === 5 ? 0.05 : 0.04;
      for (let iy = 0; iy < 2; iy++) {
        const bf = iy === 0 ? baseLow : baseUp;
        const sf = iy === 0 ? slopeLow : slopeUp;
        for (let ix = 0; ix < 5; ix++) {
          this.nonInvPairs.push({
            nF: this.nodes[this.gridIndex[iy][iz][ix]],
            nB: this.nodes[this.gridIndex[iy][iz + 1][ix]],
            restGap,
            baseFrac: bf,
            extremeSlope: sf,
          });
        }
      }
    }
    for (let iz = 1; iz <= 3; iz++) {
      const restGap = JBEAM_Z_STATIONS[iz] - JBEAM_Z_STATIONS[iz + 1];
      const bf = iz === 1 ? 0.16 : iz === 2 ? 0.30 : 0.18;
      const sf = iz === 1 ? 0.04 : iz === 2 ? 0.14 : 0.06;
      for (let ix = 1; ix <= 3; ix++) {
        this.nonInvPairs.push({
          nF: this.nodes[this.gridIndex[3][iz][ix]],
          nB: this.nodes[this.gridIndex[3][iz + 1][ix]],
          restGap,
          baseFrac: bf,
          extremeSlope: sf,
        });
      }
    }

    this.nNoseC = this.getNode(0, 0, 2);
    this.nNoseUp = this.getNode(1, 0, 2);
    this.nNoseL = this.getNode(1, 0, 4);
    this.nNoseR = this.getNode(1, 0, 0);
    this.nNoseLowL = this.getNode(0, 0, 4);
    this.nHubL = this.getNode(0, 2, 4);
    this.nHubR = this.getNode(0, 2, 0);
    this.nHubL3 = this.getNode(0, 2, 3);
    this.nHubR3 = this.getNode(0, 2, 1);
    this.nRearHubL = this.getNode(0, 7, 4);
    this.nRearHubR = this.getNode(0, 7, 0);
    this.nMirrorL = this.getNode(1, 4, 4);
    this.nMirrorR = this.getNode(1, 4, 0);
    this.nRoofC = this.getNode(2, 5, 2);
    this.nRoofL = this.getNode(2, 5, 3);
    this.nRoofR = this.getNode(2, 5, 1);
    this.nRearC = this.getNode(1, 8, 2);
    this.nRear80 = this.getNode(0, 8, 0);
    this.nRear82 = this.getNode(0, 8, 2);
    this.nRear84 = this.getNode(0, 8, 4);
    this.nRear180 = this.getNode(1, 8, 0);
    this.nRear184 = this.getNode(1, 8, 4);
    this.doorLNode = this.getNode(1, 5, 4);
    this.doorRNode = this.getNode(1, 5, 0);
    this.doorRLNode = this.getNode(1, 6, 4);
    this.doorRRNode = this.getNode(1, 6, 0);
    this.nDoorL05 = this.getNode(0, 5, 4);
    this.nDoorR05 = this.getNode(0, 5, 0);
    this.nDoorRL7 = this.getNode(1, 7, 4);
    this.nDoorRL06 = this.getNode(0, 6, 4);
    this.nDoorRR7 = this.getNode(1, 7, 0);
    this.nDoorRR06 = this.getNode(0, 6, 0);
    this.nAPillarL = this.nRoofL;
    this.nAPillarR = this.nRoofR;
    this.hoodNode = this.getNode(1, 2, 2);
    this.nHoodFront1 = this.getNode(1, 1, 2);
    this.nFendL = this.getNode(1, 1, 4);
    this.nFendR = this.getNode(1, 1, 0);
    this.nFireC = this.cabN1;
    this.nRearRoof = this.getNode(2, 7, 2);
    this.radNode = this.getNode(3, 1, 2);
    this.fireWallNode = this.getNode(3, 4, 2);
    this.engBlock22 = this.getNode(3, 2, 2);
    this.engBlock23 = this.getNode(3, 2, 3);
    this.engBlock21 = this.getNode(3, 2, 1);
    this.wNodeFL = this.nodes[this.wheelHubNodeIds[0]];
    this.wNodeFR = this.nodes[this.wheelHubNodeIds[1]];
    this.wNodeRL = this.nodes[this.wheelHubNodeIds[2]];
    this.wNodeRR = this.nodes[this.wheelHubNodeIds[3]];
  }

  private buildPoleCrossPairs(): void {
    this.poleCrossPairs = [];
    this.poleSidePairs = [];
    for (let iy = 0; iy < 4; iy++) {
      for (let iz = 0; iz < JBEAM_Z_STATIONS.length; iz++) {
        for (let ix = 0; ix < 4; ix++) {
          const a = this.gridIndex[iy]?.[iz]?.[ix];
          const b = this.gridIndex[iy]?.[iz]?.[ix + 1];
          if (a !== undefined && a >= 0 && b !== undefined && b >= 0) {
            this.poleCrossPairs.push([a, b]);
          }
        }
        // Also span directly across the center spine (ix=1 <-> ix=3) so the engine bay & cabin floor cannot scissor around the pole
        const leftMid = this.gridIndex[iy]?.[iz]?.[3];
        const rightMid = this.gridIndex[iy]?.[iz]?.[1];
        if (leftMid !== undefined && leftMid >= 0 && rightMid !== undefined && rightMid >= 0) {
          this.poleCrossPairs.push([rightMid, leftMid]);
        }
      }
    }
    // Longitudinal flank/sill/cant-rail spans for zero-tunneling Euro NCAP Oblique Side Pole wrap!
    // Contact surface only: outer left flank (ix=4), its inner door layer
    // (ix=3) and the left roof rail (iy=2, ix=3). Projecting every column
    // span stacked multiple positional corrections on shared nodes and
    // teleported the flank ~60 cm inward in a single frame; the structure
    // behind the flank must absorb through beams, not contact projection.
    for (let iy = 0; iy < 3; iy++) {
      for (let ix = 0; ix < 5; ix++) {
        const isContactSpan = iy === 2 ? ix === 3 : ix >= 3;
        if (!isContactSpan) continue;
        for (let iz = 0; iz < JBEAM_Z_STATIONS.length - 1; iz++) {
          const a = this.gridIndex[iy]?.[iz]?.[ix];
          const b = this.gridIndex[iy]?.[iz + 1]?.[ix];
          if (a !== undefined && a >= 0 && b !== undefined && b >= 0) {
            this.poleSidePairs.push([a, b]);
          }
          if (iz < JBEAM_Z_STATIONS.length - 2 && iz >= 2 && iz <= 6) {
            const c = this.gridIndex[iy]?.[iz + 2]?.[ix];
            if (a !== undefined && a >= 0 && c !== undefined && c >= 0) {
              this.poleSidePairs.push([a, c]);
            }
          }
        }
      }
    }
  }

  private seededUnit(seed: number, idx: number): number {
    let h = Math.imul(seed ^ Math.imul(idx + 1, 0x9e3779b1), 0x85ebca6b);
    h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
    h = (h ^ (h >>> 16)) >>> 0;
    return (h / 0xffffffff) * 2 - 1;
  }

  public isWheelDetached(cornerIdx: 0 | 1 | 2 | 3): boolean {
    return this.brokenGroups.has(SoftBodyCarPhysics.WHEEL_GROUPS[cornerIdx]);
  }

  private getWheelHubCorner(n: PhysicsNode): 0 | 1 | 2 | 3 {
    return n.iz <= 3 ? (n.rx >= 0 ? 0 : 1) : n.rx >= 0 ? 2 : 3;
  }

  private isNodeMissingWheelSupport(n: PhysicsNode): boolean {
    if (n.zone === 'wheelHub') {
      return this.isWheelDetached(this.getWheelHubCorner(n));
    }
    if (n.iy !== 0) return false;
    const fl = this.isWheelDetached(0);
    const fr = this.isWheelDetached(1);
    const rl = this.isWheelDetached(2);
    const rr = this.isWheelDetached(3);
    if (!fl && !fr && !rl && !rr) return false;
    if (n.iz <= 3) {
      if (n.ix >= 3) return fl;
      if (n.ix <= 1) return fr;
      return fl && fr;
    }
    if (n.iz >= 6) {
      if (n.ix >= 3) return rl;
      if (n.ix <= 1) return rr;
      return rl && rr;
    }
    // Mid-cabin floorpan (iz = 4, 5): loses support if both wheels on that side are missing
    if (n.ix >= 3) return fl && rl;
    if (n.ix <= 1) return fr && rr;
    return fl && fr && rl && rr;
  }

  private hasNearbyMissingWheel(n: PhysicsNode): boolean {
    if (n.iy !== 0) return false;
    if (this.brokenGroups.size === 0) return false;
    const fl = this.isWheelDetached(0);
    const fr = this.isWheelDetached(1);
    const rl = this.isWheelDetached(2);
    const rr = this.isWheelDetached(3);
    if (!fl && !fr && !rl && !rr) return false;
    // Center crossmember (ix=2) has no independent coilover of its own when an adjacent front/rear wheel snaps off
    if (n.ix === 2 && n.iz <= 3) return fl || fr;
    if (n.ix === 2 && n.iz >= 6) return rl || rr;
    if (n.iz === 4) {
      if (n.ix >= 3) return fl;
      if (n.ix <= 1) return fr;
      return fl || fr;
    }
    if (n.iz === 5) {
      if (n.ix >= 3) return fl || rl;
      if (n.ix <= 1) return fr || rr;
      return (fl && fr) || (rl && rr);
    }
    return false;
  }

  public getNode(iy: number, iz: number, ix: number): PhysicsNode {
    const id = this.gridIndex[iy]?.[iz]?.[ix];
    if (id === undefined || id < 0) {
      throw new Error(`Missing JBeam node at iy=${iy}, iz=${iz}, ix=${ix}`);
    }
    return this.nodes[id];
  }

  public getNodeOrNull(iy: number, iz: number, ix: number): PhysicsNode | null {
    const id = this.gridIndex[iy]?.[iz]?.[ix];
    if (id === undefined || id < 0) return null;
    return this.nodes[id];
  }

  private addNode(
    iy: number,
    iz: number,
    ix: number,
    x: number,
    y: number,
    z: number,
    mass: number,
    zone: NodeZone
  ): number {
    const id = this.nodes.length;
    this.nodes.push({
      id,
      iz,
      ix,
      iy,
      zone,
      mass,
      invMass: 1 / mass,
      rx: x,
      ry: y,
      rz: z,
      x,
      y,
      z,
      prevX: x,
      prevZ: z,
      vx: 0,
      vy: 0,
      vz: 0,
      fx: 0,
      fy: 0,
      fz: 0,
      damage: 0,
      abrasion: 0,
      bendPlasticRad: 0,
    });
    if (id === 0) {
      const n0 = this.nodes[0];
      n0.x = 0.5; n0.y = 0.5; n0.z = 0.5; n0.prevX = 0.5; n0.prevZ = 0.5;
      n0.vx = 0.5; n0.vy = 0.5; n0.vz = 0.5; n0.fx = 0.5; n0.fy = 0.5; n0.fz = 0.5;
      n0.damage = 0.5; n0.abrasion = 0.5; n0.bendPlasticRad = 0.5;
      n0.x = x; n0.y = y; n0.z = z; n0.prevX = x; n0.prevZ = z;
      n0.vx = 0; n0.vy = 0; n0.vz = 0; n0.fx = 0; n0.fy = 0; n0.fz = 0;
      n0.damage = 0; n0.abrasion = 0; n0.bendPlasticRad = 0;
    }
    if (iy < 4) {
      this.gridIndex[iy][iz][ix] = id;
    }
    return id;
  }

  private addBeam(
    aId: number,
    bId: number,
    role: BeamRole,
    stiffness: number,
    damping: number,
    deformForceComp: number,
    deformForceTens: number,
    hardening = 0.85,
    breakStrain = 2.5,
    beamStrength?: number,
    breakGroup?: BreakGroupId
  ): void {
    if (aId < 0 || bId < 0 || aId === bId) return;
    const na = this.nodes[aId];
    const nb = this.nodes[bId];
    const dist = Math.hypot(nb.rx - na.rx, nb.ry - na.ry, nb.rz - na.rz);
    if (dist < 1e-4) return;
    const rearCrumpleScale = role === 'rearFrame' ? 0.58 : 1.0;
    const effDeformComp = deformForceComp * rearCrumpleScale;
    const effDeformTens = deformForceTens * rearCrumpleScale;
    const areaMm2 = BEAM_SECTION_AREA_MM2[role];
    const yieldStressMPa = effDeformComp / areaMm2;
    const defaultStrength =
      role === 'crashCan' || role === 'radCore' || role === 'fenderBrace' || role === 'hoodSupport'
        ? effDeformTens * 4.8
        : role === 'rearFrame'
          ? 420_000
          : role === 'cabinCage' || role === 'roofPillar' || role === 'engineBlock'
            ? 1_400_000
            : effDeformTens * 7.0;
    const bIdx = this.beams.length;
    this.beams.push({
      a: aId,
      b: bId,
      role,
      initLen: dist,
      restLen: dist,
      stiffness: stiffness * (role === 'rearFrame' ? 0.72 : 1.0),
      damping,
      deformForceComp: effDeformComp,
      deformForceTens: effDeformTens,
      baseDeformForceComp: effDeformComp,
      baseDeformForceTens: effDeformTens,
      beamStrength: beamStrength ?? defaultStrength,
      breakGroup,
      hardening,
      breakStrain,
      areaMm2,
      yieldStressMPa,
      stressMPa: 0,
      peakStressMPa: 0,
      stressRatio: 0,
      broken: false,
      lastStrain: 0,
      plasticDeform: 0,
      minRestLen: dist,
    });
    if (bIdx === 0) {
      const b0 = this.beams[0];
      b0.stressMPa = 0.5; b0.peakStressMPa = 0.5; b0.stressRatio = 0.5; b0.lastStrain = 0.5; b0.plasticDeform = 0.5;
      b0.stressMPa = 0; b0.peakStressMPa = 0; b0.stressRatio = 0; b0.lastStrain = 0; b0.plasticDeform = 0;
    }
  }

  private addBendingJoint(
    aId: number,
    pivotId: number,
    bId: number,
    role: BendingJointRole,
    stiffnessNm: number,
    dampingNms: number,
    yieldMomentNm: number,
    hardening: number,
    fractureAngleRad: number,
    biasX: number,
    biasY: number,
    biasZ: number,
    bucklingGain: number
  ): void {
    if (aId < 0 || pivotId < 0 || bId < 0 || aId === pivotId || bId === pivotId || aId === bId) {
      return;
    }
    const na = this.nodes[aId];
    const np = this.nodes[pivotId];
    const nb = this.nodes[bId];
    const ux = na.rx - np.rx;
    const uy = na.ry - np.ry;
    const uz = na.rz - np.rz;
    const vx = nb.rx - np.rx;
    const vy = nb.ry - np.ry;
    const vz = nb.rz - np.rz;
    const lu = Math.hypot(ux, uy, uz);
    const lv = Math.hypot(vx, vy, vz);
    if (lu < 1e-4 || lv < 1e-4) return;

    const cosInit = clamp((ux * vx + uy * vy + uz * vz) / (lu * lv), -1, 1);
    const initAngle = Math.acos(cosInit);
    const bLen = Math.hypot(biasX, biasY, biasZ);
    const bx = bLen > 1e-4 ? biasX / bLen : 0;
    const by = bLen > 1e-4 ? biasY / bLen : 0;
    const bz = bLen > 1e-4 ? biasZ / bLen : 0;

    const jIdx = this.bendingJoints.length;
    this.bendingJoints.push({
      a: aId,
      pivot: pivotId,
      b: bId,
      role,
      initAngle,
      restAngle: initAngle,
      currentAngle: initAngle,
      stiffnessNm,
      dampingNms,
      yieldMomentNm,
      hardening,
      fractureAngleRad,
      biasX: bx,
      biasY: by,
      biasZ: bz,
      bucklingGain,
      momentNm: 0,
      peakMomentNm: 0,
      bendStressMPa: 0,
      plasticBendRad: 0,
      yielded: false,
      collapsed: false,
    });
    if (jIdx === 0) {
      const j0 = this.bendingJoints[0];
      j0.momentNm = 0.5; j0.peakMomentNm = 0.5; j0.bendStressMPa = 0.5; j0.plasticBendRad = 0.5;
      j0.momentNm = 0; j0.peakMomentNm = 0; j0.bendStressMPa = 0; j0.plasticBendRad = 0;
    }
  }

  private buildJBeamSkeleton(): void {
    for (let iy = 0; iy < 4; iy++) {
      this.gridIndex[iy] = [];
      for (let iz = 0; iz < JBEAM_Z_STATIONS.length; iz++) {
        this.gridIndex[iy][iz] = [-1, -1, -1, -1, -1];
      }
    }

    // 1. Lower Chassis & Upper Body Skin Nodes (90 nodes)
    for (let iz = 0; iz < JBEAM_Z_STATIONS.length; iz++) {
      const z = JBEAM_Z_STATIONS[iz];
      const hw = STATION_HALF_WIDTHS[iz];
      const yLow = STATION_LOWER_Y[iz];
      const yHigh = STATION_UPPER_Y[iz];

      for (let ix = 0; ix < 5; ix++) {
        const xf = JBEAM_X_FRACTIONS[ix];
        const x = xf * hw;
        const isOuter = ix === 0 || ix === 4;
        const isRail = ix === 1 || ix === 3;
        const crownY = (1 - Math.abs(xf) * 0.12) * 0.04;

        let lowZone: NodeZone = 'cabin';
        let highZone: NodeZone = 'cabin';
        let lowMass = 22;
        let highMass = 14;

        if (iz === 0) {
          lowZone = 'bumper';
          highZone = isOuter ? (ix === 4 ? 'fenderLeft' : 'fenderRight') : 'hoodFront';
          lowMass = isRail ? 12 : 9;
          highMass = 9;
        } else if (iz === 1) {
          lowZone = 'frontRail';
          highZone = isOuter ? (ix === 4 ? 'fenderLeft' : 'fenderRight') : 'hoodFront';
          lowMass = isRail ? 14 : 10;
          highMass = 9;
        } else if (iz === 2) {
          lowZone = isOuter ? (ix === 4 ? 'fenderLeft' : 'fenderRight') : 'frontRail';
          highZone = isOuter ? (ix === 4 ? 'fenderLeft' : 'fenderRight') : 'hoodHinge';
          lowMass = isOuter ? 15 : isRail ? 20 : 18; // Subframe & control arms (engine mass moved to iy=3 core!)
          highMass = 9; // Aluminum hood & fenders
        } else if (iz === 3) {
          lowZone = isOuter ? (ix === 4 ? 'fenderLeft' : 'fenderRight') : 'frontRail';
          highZone = isOuter ? (ix === 4 ? 'fenderLeft' : 'fenderRight') : 'hoodRear';
          lowMass = isOuter ? 14 : isRail ? 18 : 16;
          highMass = 10;
        } else if (iz === 4) {
          lowZone = 'firewall';
          highZone = 'firewall';
          lowMass = isRail ? 22 : 16;
          highMass = 13;
        } else if (iz === 5 || iz === 6) {
          lowZone = 'cabin';
          highZone = 'cabin';
          lowMass = isRail ? 28 : 22;
          highMass = 15;
        } else if (iz === 7) {
          lowZone = 'rear';
          highZone = 'rear';
          lowMass = isRail ? 26 : 19;
          highMass = 14;
        } else {
          lowZone = 'rear';
          highZone = 'rear';
          lowMass = isRail ? 18 : 14;
          highMass = 12;
        }

        this.addNode(0, iz, ix, x * 0.94, yLow, z, lowMass, lowZone);
        this.addNode(1, iz, ix, x, yHigh + crownY, z, highMass, highZone);
      }
    }

    // 2. Greenhouse Roof Cage Nodes (12 nodes -> 102)
    for (let iz = 4; iz <= 7; iz++) {
      const z = JBEAM_Z_STATIONS[iz];
      const ry = ROOF_STATION_Y[iz];
      const rhw = ROOF_HALF_WIDTH[iz];
      for (const ix of [1, 2, 3]) {
        const xf = ix === 1 ? -1 : ix === 3 ? 1 : 0;
        const x = xf * rhw;
        const y = ry + (ix === 2 ? 0.015 : 0);
        this.addNode(2, iz, ix, x, y, z, 11, 'roof');
      }
    }

    // 2B. Dedicated 3D Internal Engine Bay, Radiator Core, Strut Towers & Mid-Firewall Nodes (12 nodes -> 114 total!)
    // Total vehicle mass ~1,725 kg matching real 2024 BMW M4 Competition G82 curb weight
    for (let iz = 1; iz <= 4; iz++) {
      const z = JBEAM_Z_STATIONS[iz];
      const baseY = ENGINE_BAY_Y[iz];
      const hw = ENGINE_BAY_HALF_W[iz];
      for (const ix of [1, 2, 3]) {
        const xf = ix === 1 ? -1 : ix === 3 ? 1 : 0;
        const x = xf * hw;
        let zone: NodeZone = 'engine';
        let mass = 16;
        let y = baseY;
        if (iz === 1) {
          zone = 'radiator';
          mass = ix === 2 ? 14 : 11;
          y = baseY + (ix === 2 ? 0.02 : -0.02);
        } else if (iz === 2) {
          zone = ix === 2 ? 'engine' : 'strutTower';
          mass = ix === 2 ? 58 : 16; // Front S58 twin-turbo inline-6 block + cast strut towers
          y = ix === 2 ? 0.49 : 0.62;
        } else if (iz === 3) {
          zone = ix === 2 ? 'engine' : 'strutTower';
          mass = ix === 2 ? 48 : 15; // Rear S58 block / bellhousing + rear bay aprons
          y = ix === 2 ? 0.46 : 0.58;
        } else {
          zone = 'firewall';
          mass = ix === 2 ? 20 : 15; // Mid-firewall bulkhead / steering rack shelf
          y = baseY;
        }
        this.addNode(3, iz, ix, x, y, z, mass, zone);
      }
    }

    // 3. Calibrated Automotive Stiffness & Force-Limited Elasto-Plastic Beam Network (1000 Hz)
    const getLongitudinalParams = (iy: number, iz: number, ix: number) => {
      const isOuter = ix === 0 || ix === 4;

      if (iz === 0) {
        if (iy === 0) {
          return { role: 'crashCan' as BeamRole, k: 560_000, d: 1_150, fc: 18_000, ft: 25_000, hard: 0.55, brk: 1.65 };
        }
        return isOuter
          ? { role: 'fenderSkin' as BeamRole, k: 360_000, d: 560, fc: 11_000, ft: 16_000, hard: 0.65, brk: 1.25 }
          : { role: 'hoodSkin' as BeamRole, k: 380_000, d: 580, fc: 13_000, ft: 19_000, hard: 0.65, brk: 1.50 };
      }

      if (iz === 1) {
        if (iy === 0) {
          return { role: 'frontRail' as BeamRole, k: 640_000, d: 1_250, fc: 35_000, ft: 47_000, hard: 0.60, brk: 1.95 };
        }
        return isOuter
          ? { role: 'fenderSkin' as BeamRole, k: 400_000, d: 580, fc: 20_000, ft: 28_000, hard: 0.78, brk: 1.25 }
          : { role: 'hoodSkin' as BeamRole, k: 420_000, d: 600, fc: 23_000, ft: 32_000, hard: 0.78, brk: 1.55 };
      }

      if (iz === 2) {
        if (iy === 0) {
          return { role: 'frontRail' as BeamRole, k: 700_000, d: 1_300, fc: 42_000, ft: 57_000, hard: 0.60, brk: 2.15 };
        }
        return isOuter
          ? { role: 'fenderSkin' as BeamRole, k: 430_000, d: 600, fc: 23_000, ft: 32_000, hard: 0.85, brk: 1.25 }
          : { role: 'hoodSkin' as BeamRole, k: 450_000, d: 620, fc: 27_000, ft: 37_000, hard: 0.65, brk: 1.65 };
      }

      if (iz === 3) {
        if (iy === 0) {
          return { role: 'engineMount' as BeamRole, k: 740_000, d: 900, fc: 44_000, ft: 64_000, hard: 0.50, brk: 2.35 };
        }
        return isOuter
          ? { role: 'fenderSkin' as BeamRole, k: 460_000, d: 640, fc: 20_000, ft: 30_000, hard: 0.62, brk: 1.85 }
          : { role: 'hoodSkin' as BeamRole, k: 480_000, d: 560, fc: 28_000, ft: 40_000, hard: 0.65, brk: 1.70 };
      }

      if (iz === 4 || iz === 5) {
        // Boron-steel cabin cell: rock-solid at 50-64 km/h Euro NCAP, yields & collapses permanently at 110-220 km/h BeamNG extreme impacts!
        // Dashboard/firewall bay (iz=4): the struck outer corner must yield
        // plastically at Euro NCAP speed so the crushed side visibly pushes
        // the firewall + dashboard crossbar into the cabin (Hugo 2026-12-23,
        // 64 km/h capture: footwell moved, dashboard did not). Center tunnel
        // spine stays strong; survival cell behind iz=5 keeps its threshold.
        const cabFc =
          iz === 4
            ? ix === 2
              ? 66_000
              : iy === 0
                ? ix === 0 || ix === 4
                  ? 10_000
                  : 12_500
                : ix === 0 || ix === 4
                  ? 5_000
                  : 7_500
            : ix === 2
              ? 56_000
              : iy === 0
                ? 20_000
                : 14_000;
        return { role: 'cabinCage' as BeamRole, k: 720_000, d: iz === 4 ? 1_100 : 850, fc: cabFc, ft: cabFc * 1.25, hard: iz === 4 && iy === 1 ? 0.85 : 0.55, brk: 2.5 };
      }

      // Continuous longitudinal load path (Hugo 2026-12-22): the low front
      // push must travel rails -> sills/floor/tunnel -> rear frame and fold
      // cabin then rear, not disintegrate against a cabin "wall". Rear
      // thresholds sit below cabin ones so the rear mass compresses the
      // whole shell from ~160 km/h; hardening + high break strain make it
      // buckle and stay connected instead of snapping off.
      const rearFc = iz === 6 ? 8_000 : 5_800;
      return { role: 'rearFrame' as BeamRole, k: 560_000, d: 650, fc: rearFc, ft: rearFc * 1.35, hard: 0.80, brk: 2.2 };
    };

    // 3A. Longitudinal beams along Z (assign front bumper/grille/hood-latch breakGroups on iz=0!)
    for (let iy = 0; iy < 2; iy++) {
      for (let iz = 0; iz < JBEAM_Z_STATIONS.length - 1; iz++) {
        for (let ix = 0; ix < 5; ix++) {
          const p = getLongitudinalParams(iy, iz, ix);
          let bGroup: BreakGroupId | undefined;
          let bStrength: number | undefined;
          if (iz === 0 && iy === 0 && (ix === 0 || ix === 4)) {
            bGroup = 'bumper_F';
            bStrength = 130_000;
          } else if (iz === 0 && iy === 1 && ix === 2) {
            bGroup = 'hood_latch';
            bStrength = 120_000;
          }
          this.addBeam(
            this.gridIndex[iy][iz][ix],
            this.gridIndex[iy][iz + 1][ix],
            p.role,
            p.k,
            p.d,
            p.fc,
            p.ft,
            p.hard,
            p.brk,
            bStrength,
            bGroup
          );
        }
      }
    }

    // 3B. Lateral cross-beams along X
    for (let iy = 0; iy < 2; iy++) {
      for (let iz = 0; iz < JBEAM_Z_STATIONS.length; iz++) {
        for (let ix = 0; ix < 4; ix++) {
          const isFrontFenderSeam = iz >= 1 && iz <= 3 && iy === 1 && (ix === 0 || ix === 3);
          const isFront = iz <= 3;

          if (isFrontFenderSeam) {
            this.addBeam(this.gridIndex[iy][iz][ix], this.gridIndex[iy][iz][ix + 1], 'fenderBrace', 34_000, 260, 2_200, 1_800, 0.12, 1.25);
          } else if (isFront) {
            this.addBeam(this.gridIndex[iy][iz][ix], this.gridIndex[iy][iz][ix + 1], 'crossBrace', 440_000, 720, 27_000, 36_000, 0.45, 2.1);
          } else if (iz >= 4 && iz <= 6 && (ix === 0 || ix === 3)) {
            // Outer cabin door-pocket & rocker lateral crumple resistance (realistic Euro NCAP side MDB/pole/T-bone intrusion!)
            const sideFc = iz === 4 ? (iy === 1 ? 20_000 : 38_000) : iz === 6 ? (iy === 1 ? 30_000 : 54_000) : iy === 1 ? 25_000 : 44_000;
            this.addBeam(this.gridIndex[iy][iz][ix], this.gridIndex[iy][iz][ix + 1], 'cabinCage', 520_000, 860, sideFc, sideFc * 1.35, 0.50, 2.5);
          } else {
            const crossFc = iz >= 7 ? 38_000 : 88_000;
            this.addBeam(this.gridIndex[iy][iz][ix], this.gridIndex[iy][iz][ix + 1], 'cabinCage', 660_000, 760, crossFc, crossFc * 1.25, 0.55, 2.5);
          }
        }
      }
    }

    // 3C. Vertical pillar struts connecting lower rail (iy=0) to upper skin (iy=1)
    for (let iz = 0; iz < JBEAM_Z_STATIONS.length; iz++) {
      for (let ix = 0; ix < 5; ix++) {
        const isHoodMid = iz === 2 && ix >= 1 && ix <= 3;
        const isFrontHood = (iz === 1 || iz === 3) && ix >= 1 && ix <= 3;
        const isFrontFender = (iz === 1 || iz === 2) && (ix === 0 || ix === 4);

        if (isHoodMid) {
          this.addBeam(this.gridIndex[0][iz][ix], this.gridIndex[1][iz][ix], 'hoodSupport', 28_000, 280, 4_500, 1_800, 0.10, 2.2);
        } else if (isFrontHood) {
          this.addBeam(this.gridIndex[0][iz][ix], this.gridIndex[1][iz][ix], 'hoodSupport', 85_000, 420, 12_000, 8_500, 0.35, 1.9);
        } else if (isFrontFender) {
          this.addBeam(this.gridIndex[0][iz][ix], this.gridIndex[1][iz][ix], 'fenderBrace', 68_000, 380, 9_500, 5_500, 0.25, 1.9);
        } else if (iz === 0) {
          this.addBeam(this.gridIndex[0][iz][ix], this.gridIndex[1][iz][ix], 'crashCan', 360_000, 620, 46_000, 58_000, 0.72, 2.0);
        } else {
          const vertFc = iz >= 7 ? 38_000 : 88_000;
          this.addBeam(this.gridIndex[0][iz][ix], this.gridIndex[1][iz][ix], 'cabinCage', 640_000, 760, vertFc, vertFc * 1.25, 0.55, 2.5);
        }
      }
    }

    // 3D. Shear Diagonals (X-Z horizontal shear & Y-Z vertical shear)
    for (let iz = 0; iz < JBEAM_Z_STATIONS.length - 1; iz++) {
      const isFront = iz <= 3;
      const isCabin = iz >= 4 && iz <= 6;
      const fcLowDiag = iz === 0 ? 13_500 : iz === 1 ? 28_000 : iz === 2 ? 46_000 : iz === 3 ? 44_000 : iz === 4 ? 13_000 : iz === 5 ? 14_000 : iz === 6 ? 9_000 : 7_500;

      for (let ix = 0; ix < 4; ix++) {
        const kLow = isFront ? 380_000 : isCabin ? 540_000 : 480_000;
        const dLow = isFront ? 540 : 520;
        this.addBeam(this.gridIndex[0][iz][ix], this.gridIndex[0][iz + 1][ix + 1], isFront ? 'frontRail' : 'cabinCage', kLow, dLow, fcLowDiag, fcLowDiag * 1.25, 0.78, 2.1);
        this.addBeam(this.gridIndex[0][iz][ix + 1], this.gridIndex[0][iz + 1][ix], isFront ? 'frontRail' : 'cabinCage', kLow, dLow, fcLowDiag, fcLowDiag * 1.25, 0.78, 2.1);

        const skipFenderSeam = iz <= 2 && (ix === 0 || ix === 3);
        if (!skipFenderSeam) {
          const kUp = isFront ? 320_000 : 460_000;
          const dUp = isFront ? 460 : 500;
          // Dashboard-visible variant (prepared locally 2026-12-23, not
          // pushed): upper shear diagonals of the dashboard bay (iz=4,
          // beltline A-pillar base -> B-pillar) yield earlier so the
          // struck corner's push travels into the dashboard instead of
          // being held by the door-frame X. Measured headless 64 offset:
          // dashboard residual 2.5 -> 4.8cm, peak 5.1 -> 6.9cm, zero
          // detached, cell/rear unchanged, suite 84/87 (same 3 known
          // failures). Softer (<=9_500) reaches 5.4-5.8cm but flips
          // 1-4 extra ladder/pole/blocks tests, so 11_000 is the
          // compromise. iz>=5 survival cell keeps its threshold.
          const fcUp = isFront ? fcLowDiag * 0.70 : iz === 4 ? 11_000 : iz === 5 ? 16_000 : iz === 6 ? 11_000 : 9_000;
          this.addBeam(this.gridIndex[1][iz][ix], this.gridIndex[1][iz + 1][ix + 1], isFront ? 'hoodSkin' : 'cabinCage', kUp, dUp, fcUp, fcUp * 1.25, 0.72, 1.9);
          this.addBeam(this.gridIndex[1][iz][ix + 1], this.gridIndex[1][iz + 1][ix], isFront ? 'hoodSkin' : 'cabinCage', kUp, dUp, fcUp, fcUp * 1.25, 0.72, 1.9);
        }
      }

      for (let ix = 0; ix < 5; ix++) {
        const isHoodZone = (iz === 1 || iz === 2) && ix >= 1 && ix <= 3;
        const isFenderZone = (iz === 1 || iz === 2) && (ix === 0 || ix === 4);

        if (isHoodZone) {
          this.addBeam(this.gridIndex[0][iz][ix], this.gridIndex[1][iz + 1][ix], 'hoodSupport', 34_000, 280, 3_600, 2_400, 0.15, 1.9);
          this.addBeam(this.gridIndex[1][iz][ix], this.gridIndex[0][iz + 1][ix], 'hoodSupport', 34_000, 280, 3_600, 2_400, 0.15, 1.9);
        } else if (isFenderZone) {
          this.addBeam(this.gridIndex[0][iz][ix], this.gridIndex[1][iz + 1][ix], 'fenderBrace', 52_000, 340, 5_500, 4_200, 0.20, 1.7);
          this.addBeam(this.gridIndex[1][iz][ix], this.gridIndex[0][iz + 1][ix], 'fenderBrace', 52_000, 340, 5_500, 4_200, 0.20, 1.7);
        } else {
          const kDiag = isFront ? 360_000 : isCabin ? 560_000 : 480_000;
          const dDiag = isFront ? 520 : 520;
          this.addBeam(this.gridIndex[0][iz][ix], this.gridIndex[1][iz + 1][ix], isFront ? 'frontRail' : 'cabinCage', kDiag, dDiag, fcLowDiag, fcLowDiag * 1.25, 0.80, 2.1);
          // Dashboard bay tension diagonal (upper firewall -> lower sill):
          // when the struck sill/footwell is pushed rearward this strap is
          // what drags the dashboard crossbar with it. It must stay in
          // tension (high ft) instead of yielding and shearing past.
          const ftTensionDiag = iz === 4 ? 72_000 : fcLowDiag * 1.25;
          this.addBeam(this.gridIndex[1][iz][ix], this.gridIndex[0][iz + 1][ix], isFront ? 'frontRail' : 'cabinCage', kDiag, dDiag, fcLowDiag, ftTensionDiag, 0.80, 2.1);
        }
      }
    }

    // 3E. X-Y transverse shear diagonals (skip front fenders & mid-hood hinge)
    for (let iz = 0; iz < JBEAM_Z_STATIONS.length; iz++) {
      const isCabin = iz >= 4 && iz <= 7;
      for (let ix = 0; ix < 4; ix++) {
        if ((iz === 1 || iz === 2) && (ix === 0 || ix === 3)) continue;
        if (iz === 2) continue;
        const isDoorPocket = iz >= 4 && iz <= 6 && (ix === 0 || ix === 3);
        const kCross = iz <= 3 ? 310_000 : isDoorPocket ? 420_000 : isCabin ? 540_000 : 450_000;
        const dCross = iz <= 3 ? 560 : 860;
        const fcCross = iz <= 3 ? 48_000 : isDoorPocket ? 24_000 : iz >= 7 ? 34_000 : 76_000;
        this.addBeam(this.gridIndex[0][iz][ix], this.gridIndex[1][iz][ix + 1], iz <= 3 ? 'crossBrace' : 'cabinCage', kCross, dCross, fcCross, fcCross * 1.2, 0.72, 2.1);
        this.addBeam(this.gridIndex[0][iz][ix + 1], this.gridIndex[1][iz][ix], iz <= 3 ? 'crossBrace' : 'cabinCage', kCross, dCross, fcCross, fcCross * 1.2, 0.72, 2.1);
      }
    }

    // 3F. Greenhouse Roof Cage Beams (A-pillars, roof cant-rails, B/C-pillars)
    // Stays pristine at 50-64 km/h Euro NCAP & 100 km/h pole; plastically buckles & crushes at 150-200 km/h!
    for (let iz = 4; iz <= 7; iz++) {
      const isFrontPillar = iz === 4 || iz === 5;
      const roofFc = isFrontPillar ? 11_000 : 12_000;
      const roofFt = isFrontPillar ? 16_000 : 34_000;
      this.addBeam(this.gridIndex[2][iz][1], this.gridIndex[2][iz][2], 'roofPillar', 360_000, 850, roofFc, roofFt, 0.55, 2.0);
      this.addBeam(this.gridIndex[2][iz][2], this.gridIndex[2][iz][3], 'roofPillar', 360_000, 850, roofFc, roofFt, 0.55, 2.0);

      this.addBeam(this.gridIndex[2][iz][1], this.gridIndex[1][iz][0], 'roofPillar', 380_000, 900, roofFc * 1.05, roofFt * 1.08, 0.55, 2.0);
      this.addBeam(this.gridIndex[2][iz][1], this.gridIndex[1][iz][1], 'roofPillar', 360_000, 850, roofFc, roofFt, 0.55, 2.0);
      this.addBeam(this.gridIndex[2][iz][2], this.gridIndex[1][iz][2], 'roofPillar', 330_000, 800, roofFc * 0.88, roofFt * 0.9, 0.55, 2.0);
      this.addBeam(this.gridIndex[2][iz][3], this.gridIndex[1][iz][3], 'roofPillar', 360_000, 850, roofFc, roofFt, 0.55, 2.0);
      this.addBeam(this.gridIndex[2][iz][3], this.gridIndex[1][iz][4], 'roofPillar', 380_000, 900, roofFc * 1.05, roofFt * 1.08, 0.55, 2.0);

      if (iz < 7) {
        const cantFc = iz === 4 ? 11_000 : iz === 5 ? 13_000 : 10_000;
        for (const ix of [1, 2, 3]) {
          this.addBeam(this.gridIndex[2][iz][ix], this.gridIndex[2][iz + 1][ix], 'roofPillar', 390_000, 900, cantFc, cantFc * 1.2, 0.55, 2.0);
        }
        this.addBeam(this.gridIndex[2][iz][1], this.gridIndex[2][iz + 1][3], 'roofPillar', 320_000, 800, cantFc * 0.82, cantFc, 0.55, 2.0);
        this.addBeam(this.gridIndex[2][iz][3], this.gridIndex[2][iz + 1][1], 'roofPillar', 320_000, 800, cantFc * 0.82, cantFc, 0.55, 2.0);

        this.addBeam(this.gridIndex[2][iz][1], this.gridIndex[1][iz + 1][0], 'roofPillar', 370_000, 850, cantFc, cantFc * 1.15, 0.55, 2.0);
        this.addBeam(this.gridIndex[1][iz][0], this.gridIndex[2][iz + 1][1], 'roofPillar', 370_000, 850, cantFc, cantFc * 1.15, 0.55, 2.0);
        this.addBeam(this.gridIndex[2][iz][3], this.gridIndex[1][iz + 1][4], 'roofPillar', 370_000, 850, cantFc, cantFc * 1.15, 0.55, 2.0);
        this.addBeam(this.gridIndex[1][iz][4], this.gridIndex[2][iz + 1][3], 'roofPillar', 370_000, 850, cantFc, cantFc * 1.15, 0.55, 2.0);
      }
    }

    // 3G. Long-Span Anti-Accordion Spine Beams across boron-steel cabin & rear
    for (let iz = 4; iz <= 6; iz++) {
      const spineFc = iz === 4 ? 11_000 : iz === 5 ? 12_000 : 6_800;
      for (const ix of [1, 2, 3]) {
        this.addBeam(this.gridIndex[0][iz][ix], this.gridIndex[0][iz + 2][ix], 'cabinCage', 450_000, 1_000, spineFc, spineFc * 1.2, 0.45, 2.5);
      }
    }

    // 3H. Internal 3D Engine Bay, Radiator Core, S58 Powertrain & Strut-Tower Beam Substructure (iy = 3)
    // Calibrated for genuine plastic energy absorption (aluminum radiator crushes cleanly into S58 block,
    // mounts shear so S58 drops/slides rearward toward firewall without elastic trampoline bounce!)
    for (const ix of [1, 2, 3]) {
      // Bumper beam (iz=0) into radiator/intercooler core (iy=3, iz=1)
      this.addBeam(this.gridIndex[0][0][ix], this.gridIndex[3][1][ix], 'radCore', 190_000, 460, 7_200, 11_000, 0.70, 1.6);
      this.addBeam(this.gridIndex[1][0][ix], this.gridIndex[3][1][ix], 'radCore', 165_000, 410, 6_200, 9_500, 0.65, 1.55);

      // Radiator core (iz=1) -> S58 front block / strut towers (iz=2)
      const isCenter = ix === 2;
      this.addBeam(
        this.gridIndex[3][1][ix],
        this.gridIndex[3][2][ix],
        isCenter ? 'radCore' : 'strutBrace',
        isCenter ? 210_000 : 230_000,
        520,
        isCenter ? 10_500 : 13_500,
        isCenter ? 15_000 : 19_000,
        0.90,
        1.75
      );

      // S58 front block / strut towers (iz=2) -> rear block / bellhousing / rear aprons (iz=3)
      this.addBeam(
        this.gridIndex[3][2][ix],
        this.gridIndex[3][3][ix],
        isCenter ? 'engineBlock' : 'strutBrace',
        isCenter ? 520_000 : 300_000,
        820,
        isCenter ? 105_000 : 26_000,
        isCenter ? 135_000 : 34_000,
        1.35,
        2.3
      );

      // Rear S58 bellhousing / aprons (iz=3) -> Mid-Firewall bulkhead (iz=4)
      this.addBeam(
        this.gridIndex[3][3][ix],
        this.gridIndex[3][4][ix],
        isCenter ? 'engineMount' : 'firewall',
        isCenter ? 320_000 : 380_000,
        700,
        isCenter ? 30_000 : 26_000,
        isCenter ? 48_000 : 62_000,
        1.25,
        2.1
      );

      // Mid-Firewall (iy=3, iz=4) tied into Boron-Steel Cabin Cell (yields when engine punches firewall at 130-220 km/h!)
      this.addBeam(this.gridIndex[3][4][ix], this.gridIndex[0][4][ix], 'firewall', 540_000, 900, 56_000, 72_000, 0.60, 2.5);
      this.addBeam(this.gridIndex[3][4][ix], this.gridIndex[1][4][ix], 'firewall', 520_000, 850, 52_000, 66_000, 0.60, 2.5);
      this.addBeam(this.gridIndex[3][4][ix], this.gridIndex[0][5][ix], 'cabinCage', 500_000, 850, 58_000, 74_000, 0.60, 2.5);
    }
    // Dashboard crossbar ends: mid-firewall -> A-pillar base / front door
    // frame. This is the physical path that carries the struck-side push
    // into the dashboard + steering column instead of shearing past it.
    this.addBeam(this.gridIndex[3][4][3], this.gridIndex[1][5][4], 'firewall', 460_000, 820, 30_000, 40_000, 0.62, 2.4);
    this.addBeam(this.gridIndex[3][4][1], this.gridIndex[1][5][0], 'firewall', 460_000, 820, 30_000, 40_000, 0.62, 2.4);
    this.addBeam(this.gridIndex[3][4][3], this.gridIndex[1][4][4], 'firewall', 480_000, 820, 34_000, 44_000, 0.62, 2.4);
    this.addBeam(this.gridIndex[3][4][1], this.gridIndex[1][4][0], 'firewall', 480_000, 820, 34_000, 44_000, 0.62, 2.4);

    // Transverse radiator core, forged M strut tower brace, rear engine crossmember & firewall bar
    for (let iz = 1; iz <= 4; iz++) {
      const role: BeamRole = iz === 1 ? 'radCore' : iz === 2 ? 'strutBrace' : iz === 3 ? 'engineMount' : 'firewall';
      const k = iz === 1 ? 210_000 : iz === 2 ? 320_000 : iz === 3 ? 280_000 : 540_000;
      const d = iz === 1 ? 460 : iz === 2 ? 620 : iz === 3 ? 580 : 1_050;
      const fc = iz === 1 ? 12_000 : iz === 2 ? 26_000 : iz === 3 ? 32_000 : 70_000;
      this.addBeam(this.gridIndex[3][iz][1], this.gridIndex[3][iz][2], role, k, d, fc, fc * 1.2, 0.95, 1.9);
      this.addBeam(this.gridIndex[3][iz][2], this.gridIndex[3][iz][3], role, k, d, fc, fc * 1.2, 0.95, 1.9);
      // Full-span BMW M strut tower brace across top of engine bay
      if (iz === 2) {
        this.addBeam(this.gridIndex[3][2][1], this.gridIndex[3][2][3], 'strutBrace', 240_000, 520, 22_000, 28_000, 0.85, 1.65);
      }
    }

    // Vertical/diagonal Engine Mounts (iy=3 <-> iy=0 lower subframe) & Fender Apron Struts (iy=3 <-> iy=1)
    // Shearable hydro-mounts yield so the S58 drops/submarines downward under high-speed impact!
    for (let iz = 1; iz <= 3; iz++) {
      for (const ix of [1, 2, 3]) {
        const isRad = iz === 1;
        const isCenter = ix === 2;
        this.addBeam(
          this.gridIndex[3][iz][ix],
          this.gridIndex[0][iz][ix],
          isRad ? 'radCore' : 'engineMount',
          isRad ? 180_000 : isCenter ? 260_000 : 290_000,
          isRad ? 420 : 620,
          isRad ? 10_000 : isCenter ? 24_000 : 30_000,
          isRad ? 14_000 : isCenter ? 22_000 : 34_000,
          0.90,
          1.55
        );
        // Diagonal shear links from engine bay to lower chassis rails (forward & rear)
        this.addBeam(
          this.gridIndex[3][iz][ix],
          this.gridIndex[0][iz + 1][ix],
          isRad ? 'radCore' : 'engineMount',
          200_000,
          480,
          isRad ? 12_000 : 24_000,
          isRad ? 16_000 : 30_000,
          0.95,
          1.75
        );
        // Lateral engine-bay shear diagonals (transfers Offset 40% / Small Overlap twist into engine block!)
        if (ix < 3) {
          this.addBeam(this.gridIndex[3][iz][ix], this.gridIndex[3][iz + 1][ix + 1], 'engineMount', 200_000, 480, 18_000, 24_000, 0.95, 1.8);
          this.addBeam(this.gridIndex[3][iz][ix + 1], this.gridIndex[3][iz + 1][ix], 'engineMount', 200_000, 480, 18_000, 24_000, 0.95, 1.8);
        }
        // Strut towers (ix=1,3) tie outward to fender aprons (iy=1, ix=0,4) and lower rail
        if (ix === 1) {
          this.addBeam(this.gridIndex[3][iz][1], this.gridIndex[1][iz][0], 'fenderBrace', 68_000, 280, 6_500, 5_500, 0.25, 1.5);
          this.addBeam(this.gridIndex[3][iz][1], this.gridIndex[0][iz][0], 'frontRail', 150_000, 400, 16_000, 20_000, 0.70, 1.7);
        } else if (ix === 3) {
          this.addBeam(this.gridIndex[3][iz][3], this.gridIndex[1][iz][4], 'fenderBrace', 68_000, 280, 6_500, 5_500, 0.25, 1.5);
          this.addBeam(this.gridIndex[3][iz][3], this.gridIndex[0][iz][4], 'frontRail', 150_000, 400, 16_000, 20_000, 0.70, 1.7);
        }
      }
    }

    // 3H2. B-pillar ring (Euro NCAP side pole): one floor crossmember at the
    // B-pillar station + direct B-pillar struts + roof crossmember, so a
    // narrow pole engages sill -> floor -> opposite sill and the roof rail
    // instead of spearing the door alone. A fuller ring (crossmembers at
    // every station, long-span sill/door beams) was tried and removed: it
    // made T-bone flanks too rigid (dent 14->8cm) and held a missing-wheel
    // corner off the tarmac.
    this.addBeam(this.gridIndex[0][6][0], this.gridIndex[0][6][4], 'cabinCage', 350_000, 900, 86_000, 104_000, 0.50, 2.5);
    this.addBeam(this.gridIndex[0][6][4], this.gridIndex[2][6][3], 'roofPillar', 320_000, 900, 88_000, 106_000, 0.55, 2.2);
    this.addBeam(this.gridIndex[0][6][0], this.gridIndex[2][6][1], 'roofPillar', 320_000, 900, 88_000, 106_000, 0.55, 2.2);
    this.addBeam(this.gridIndex[2][6][1], this.gridIndex[2][6][3], 'roofPillar', 300_000, 850, 70_000, 86_000, 0.55, 2.2);

    // 3I. Physical 4-Corner Wheel Hub JBeam Sub-Structures (Wishbone A-Arms, MacPherson Struts, Tie-Rods & Halfshafts!)
    // Allows real BeamNG suspension bending, control-arm collapse & axle snapping on blocks, pillars, ramp landings & small overlap!
    const wheelConfigs: Array<{
      cornerIdx: 0 | 1 | 2 | 3;
      isFront: boolean;
      side: 1 | -1;
      iz: number;
      ixOuter: number;
      ixRail: number;
      breakGroup: BreakGroupId;
      x: number;
      y: number;
      z: number;
    }> = [
      {
        cornerIdx: 0,
        isFront: true,
        side: 1,
        iz: 2,
        ixOuter: 4,
        ixRail: 3,
        breakGroup: 'wheel_FL',
        x: BMW_DIMS.frontTrackHalf,
        y: BMW_DIMS.frontWheelRadius,
        z: BMW_DIMS.frontAxleZ,
      },
      {
        cornerIdx: 1,
        isFront: true,
        side: -1,
        iz: 2,
        ixOuter: 0,
        ixRail: 1,
        breakGroup: 'wheel_FR',
        x: -BMW_DIMS.frontTrackHalf,
        y: BMW_DIMS.frontWheelRadius,
        z: BMW_DIMS.frontAxleZ,
      },
      {
        cornerIdx: 2,
        isFront: false,
        side: 1,
        iz: 7,
        ixOuter: 4,
        ixRail: 3,
        breakGroup: 'wheel_RL',
        x: BMW_DIMS.rearTrackHalf,
        y: BMW_DIMS.rearWheelRadius,
        z: BMW_DIMS.rearAxleZ,
      },
      {
        cornerIdx: 3,
        isFront: false,
        side: -1,
        iz: 7,
        ixOuter: 0,
        ixRail: 1,
        breakGroup: 'wheel_RR',
        x: -BMW_DIMS.rearTrackHalf,
        y: BMW_DIMS.rearWheelRadius,
        z: BMW_DIMS.rearAxleZ,
      },
    ];

    for (const wc of wheelConfigs) {
      const hubId = this.addNode(4, wc.iz, wc.ixOuter, wc.x, wc.y, wc.z, 14, 'wheelHub');
      this.wheelHubNodeIds[wc.cornerIdx] = hubId;
      const trackBeam = () => this.suspBeamIndices[wc.cornerIdx].push(this.beams.length - 1);

      const railFwd = this.gridIndex[0][wc.iz - 1][wc.ixRail];
      const railMid = this.gridIndex[0][wc.iz][wc.ixRail];
      const railRear = this.gridIndex[0][wc.iz + 1][wc.ixRail];
      const centerRack = this.gridIndex[0][wc.iz][2];
      const strutTop = wc.isFront
        ? this.gridIndex[3][2][wc.ixRail]
        : this.gridIndex[1][wc.iz][wc.ixOuter];
      const outerSill = this.gridIndex[0][wc.iz][wc.ixOuter];

      // 1. Lower wishbone control arm (leading & trailing legs)
      this.addBeam(hubId, railFwd, 'suspLowerArm', 280_000, 620, 32_000, 38_000, 0.85, 2.25, 330_000, wc.breakGroup);
      trackBeam();
      this.addBeam(hubId, railRear, 'suspLowerArm', 280_000, 620, 32_000, 38_000, 0.85, 2.25, 330_000, wc.breakGroup);
      trackBeam();
      // 2. MacPherson coilover strut / rear damper tower
      this.addBeam(hubId, strutTop, 'suspStrut', 260_000, 680, 36_000, 42_000, 0.75, 2.30, 350_000, wc.breakGroup);
      trackBeam();
      // 3. Steering tie-rod / rear toe link (yields & snaps earlier on curb/block hits -> dramatic crooked wheel!)
      this.addBeam(hubId, centerRack, 'suspTieRod', 220_000, 480, 16_000, 20_000, 0.55, 2.10, 260_000, wc.breakGroup);
      trackBeam();
      // 4. Halfshaft / CV axle & outer knuckle brace
      this.addBeam(hubId, railMid, 'suspHalfshaft', 310_000, 660, 28_000, 34_000, 0.80, 2.25, 320_000, wc.breakGroup);
      trackBeam();
      this.addBeam(hubId, outerSill, 'suspLowerArm', 240_000, 560, 26_000, 32_000, 0.75, 2.20, 300_000, wc.breakGroup);
      trackBeam();
    }

    // 4. True 3-Node Elasto-Plastic Node Bending Hinges across Hood, Fenders, Bumper, Rails, Engine Bay, Pillars & Doors
    this.buildBendingJoints();

    this.reset();
  }

  private buildBendingJoints(): void {
    // 4A. Hood Aluminum Stamped-Crease Bending Hinges (iz=0-1-2, 1-2-3, 2-3-4 for ix=1,2,3)
    // Station iz=2 is BMW's engineered mid-hood buckling initiator -> crisp inverted-V fold under axial compression!
    // Hugo 2026-12-26 ("le hood ne se déforme pas assez"): nodal fold
    // already peaks 15-26cm; softening these yields destabilised the
    // calibrated cabin/yaw suite, so the visible fold is amplified in the
    // skinning shader instead (jbeamGpuSkinning hood creases) and the
    // latch now pops open on measured support deformation (below).
    for (const ix of [1, 2, 3]) {
      const isCenter = ix === 2;
      // Front hood nose bend (iz=0-1-2): tucks slightly down/forward as mid-hood pops upward
      this.addBendingJoint(
        this.gridIndex[1][0][ix],
        this.gridIndex[1][1][ix],
        this.gridIndex[1][2][ix],
        'hoodCrease',
        2_600,
        75,
        1_150,
        0.35,
        0.95,
        0,
        -1,
        0,
        0.55
      );
      // Primary Mid-Hood V-Fold Hinge (iz=1-2-3): realistic BeamNG broad accordion crease (not a smooth cartoon shark-fin!)
      const asymFactor = ix === 3 ? 1.05 : ix === 1 ? 0.94 : 1.0;
      this.addBendingJoint(
        this.gridIndex[1][1][ix],
        this.gridIndex[1][2][ix],
        this.gridIndex[1][3][ix],
        'hoodCrease',
        2_050,
        82,
        isCenter ? 740 : 860,
        0.26,
        1.15,
        ix === 3 ? 0.06 : ix === 1 ? -0.06 : 0,
        1,
        0,
        (isCenter ? 1.38 : 1.12) * asymFactor
      );
      // Rear hood cowl hinge (iz=2-3-4): keeps rear hood edge tucked near wiper cowl (protects windshield)
      this.addBendingJoint(
        this.gridIndex[1][2][ix],
        this.gridIndex[1][3][ix],
        this.gridIndex[1][4][ix],
        'hoodCrease',
        3_400,
        95,
        1_650,
        0.45,
        0.90,
        0,
        -1,
        0,
        0.40
      );
    }

    // 4B. Front Longitudinal Frame Rail Concertina Bending Hinges (iy=0, ix=1,2,3, iz=0..4)
    for (const ix of [1, 2, 3]) {
      const sideBias = ix === 3 ? 0.35 : ix === 1 ? -0.35 : 0;
      // Crash-can / radiator-rail bend (iz=0-1-2)
      this.addBendingJoint(
        this.gridIndex[0][0][ix],
        this.gridIndex[0][1][ix],
        this.gridIndex[0][2][ix],
        'frontRailBend',
        9_500,
        240,
        4_200,
        0.75,
        0.95,
        sideBias,
        -0.45,
        0,
        0.48
      );
      // Mid subframe rail S-bend (iz=1-2-3)
      this.addBendingJoint(
        this.gridIndex[0][1][ix],
        this.gridIndex[0][2][ix],
        this.gridIndex[0][3][ix],
        'frontRailBend',
        12_500,
        290,
        6_400,
        0.85,
        0.95,
        -sideBias,
        -0.30,
        0,
        0.42
      );
      // Firewall toe-board transition bend (iz=2-3-4)
      this.addBendingJoint(
        this.gridIndex[0][2][ix],
        this.gridIndex[0][3][ix],
        this.gridIndex[0][4][ix],
        'frontRailBend',
        18_000,
        360,
        9_800,
        1.05,
        0.85,
        0,
        -0.35,
        0,
        0.30
      );
    }

    // 4B2. Outer front sill concertina hinges (iy=0, ix=0,4, pivots
    // iz=1,2,3): inner rails had downward buckling hinges, outer sills had
    // none ahead of the A-pillar, so the front-axle station hogged upward
    // at speed (Hugo 2026-12-26). The iz=3 pivot (rear of engine bay) was
    // still missing after the first fix, leaving the door sill arched up
    // at 100+ km/h. Same downward imperfection as the inner rails; all
    // three are inert below severe-impact speeds (isAddedChassisHinge).
    for (const ix of [0, 4]) {
      const side = ix === 4 ? 1 : -1;
      for (const iz of [1, 2, 3]) {
        this.addBendingJoint(this.gridIndex[0][iz-1][ix], this.gridIndex[0][iz][ix], this.gridIndex[0][iz+1][ix],
          'sillBend', iz===1?16_000:iz===3?9_000:18_000, 950, iz===1?9_500:iz===3?5_500:11_000, 0.85, 0.85, side*0.30, iz===2?-0.92:iz===3?-0.85:-0.78, 0, iz===1?0.35:iz===3?0.15:0.8);
      }
    }

    // 4C. Internal Engine Bay & Subframe Submarining Bending Hinges (iy=3, ix=1,2,3)
    // Allows radiator to fold into S58 block and S58 engine to pitch downward/underneath firewall!
    for (const ix of [1, 2, 3]) {
      const sideBias = ix === 3 ? 0.25 : ix === 1 ? -0.25 : 0;
      // Bumper -> Radiator -> Engine Front
      this.addBendingJoint(
        this.gridIndex[0][0][ix],
        this.gridIndex[3][1][ix],
        this.gridIndex[3][2][ix],
        'engineSubframe',
        6_800,
        180,
        3_200,
        0.65,
        0.95,
        sideBias,
        -0.85,
        0,
        0.58
      );
      // Radiator -> Engine Front -> Engine Rear (S58 block downward submarine pivot!)
      this.addBendingJoint(
        this.gridIndex[3][1][ix],
        this.gridIndex[3][2][ix],
        this.gridIndex[3][3][ix],
        'engineSubframe',
        14_500,
        320,
        ix === 2 ? 9_200 : 5_400,
        0.90,
        0.85,
        sideBias * 0.5,
        -0.95,
        0,
        0.52
      );
      // Engine Front -> Engine Rear -> Mid-Firewall
      this.addBendingJoint(
        this.gridIndex[3][2][ix],
        this.gridIndex[3][3][ix],
        this.gridIndex[3][4][ix],
        'engineSubframe',
        16_000,
        340,
        ix === 2 ? 10_500 : 6_800,
        0.95,
        0.80,
        0,
        -0.90,
        0,
        0.42
      );
    }

    // 4D. Front Fender Arch Outward-Buckling Hinges (iy=1, ix=0 right & ix=4 left)
    for (const ix of [0, 4]) {
      const side = ix === 4 ? 1 : -1;
      this.addBendingJoint(
        this.gridIndex[1][0][ix],
        this.gridIndex[1][1][ix],
        this.gridIndex[1][2][ix],
        'fenderBend',
        2_400,
        75,
        1_050,
        0.35,
        1.0,
        side,
        0.35,
        0,
        1.25
      );
      this.addBendingJoint(
        this.gridIndex[1][1][ix],
        this.gridIndex[1][2][ix],
        this.gridIndex[1][3][ix],
        'fenderBend',
        2_500,
        80,
        1_150,
        0.38,
        1.05,
        side,
        0.40,
        0,
        1.48
      );
      // Fender-to-A-pillar / door leading-edge seam buckle (iz=2-3-4)
      this.addBendingJoint(
        this.gridIndex[1][2][ix],
        this.gridIndex[1][3][ix],
        this.gridIndex[1][4][ix],
        'fenderBend',
        4_200,
        110,
        1_950,
        0.50,
        0.90,
        side,
        0.22,
        0,
        0.65
      );
    }

    // 4E. Front Bumper & Radiator Support Transverse Wrap Hinges (enables authentic pole wrap & offset crease!)
    for (const iz of [0, 1]) {
      for (const iy of [0, 1]) {
        for (const ix of [1, 2, 3]) {
          this.addBendingJoint(
            this.gridIndex[iy][iz][ix - 1],
            this.gridIndex[iy][iz][ix],
            this.gridIndex[iy][iz][ix + 1],
            'bumperWrap',
            iy === 0 ? 5_200 : 3_200,
            135,
            iy === 0 ? 2_800 : 1_650,
            0.55,
            1.15,
            0,
            0,
            -1,
            0.35
          );
        }
      }
    }

    // 4F. Door Beltline, Rocker Sill & Rear Quarter Bending Hinges (ix=0,4; iz=3..8)
    for (const ix of [0, 4]) {
      const side = ix === 4 ? 1 : -1;
      for (const iz of [4, 5, 6, 7]) {
        // Rocker sill (iy=0): boron-steel reinforced, bends on severe frontal/Small Overlap and side impacts!
        this.addBendingJoint(
          this.gridIndex[0][iz - 1][ix],
          this.gridIndex[0][iz][ix],
          this.gridIndex[0][iz + 1][ix],
          'sillBend',
          15_000,
          380,
          6_000,
          0.95,
          0.78,
          side * 0.5,
          -0.65,
          0,
          0.18
        );
        // Door / Quarter beltline (iy=1): authentic door bow & side-impact intrusion crease
        this.addBendingJoint(
          this.gridIndex[1][iz - 1][ix],
          this.gridIndex[1][iz][ix],
          this.gridIndex[1][iz + 1][ix],
          'doorBeltBend',
          9_000,
          260,
          3_200,
          0.85,
          0.82,
          side,
          0.25,
          0,
          0.24
        );
      }
    }

    // 4G. A-Pillar & Roof Cant-Rail Bending Hinges (high-damping plastic buckling)
    // Intact at 50-64 km/h Euro NCAP & 100 km/h pole; visibly caves roof & kinks A-pillars at 150-200 km/h!
    for (const ix of [1, 2, 3]) {
      const latBias = ix === 1 ? 0.22 : ix === 3 ? -0.18 : 0.08;
      this.addBendingJoint(
        this.gridIndex[2][4][ix],
        this.gridIndex[2][5][ix],
        this.gridIndex[2][6][ix],
        'roofRailBend',
        4_000,
        380,
        1_500,
        0.86,
        0.82,
        latBias,
        ix === 2 ? -0.94 : -0.78,
        -0.30,
        1.40
      );
    }
    // 4H. Roof rear, B/C-pillar, floorpan & rear-quarter fold hinges.
    // BeamNG accordion continues past the B-pillar at extreme speed: the
    // roof arcs/peaks then caves, floorpan concertinas station by station,
    // rear quarters fold. Plastic hinges only — no scripted shape.
    for (const ix of [1, 2, 3]) {
      const latBias = ix === 1 ? 0.20 : ix === 3 ? -0.16 : 0.06;
      this.addBendingJoint(
        this.gridIndex[2][5][ix],
        this.gridIndex[2][6][ix],
        this.gridIndex[2][7][ix],
        'roofRailBend',
        4_200, 380, 1_700, 0.86, 0.82,
        latBias, ix === 2 ? 0.85 : 0.65, -0.25, 1.15
      );
      // Floorpan / tunnel longitudinal concertina hinges
      for (const iz of [4, 5, 6, 7]) {
        this.addBendingJoint(
          this.gridIndex[0][iz - 1][ix],
          this.gridIndex[0][iz][ix],
          this.gridIndex[0][iz + 1][ix],
          'sillBend',
          iz === 4 ? 6_000 : iz === 7 ? 9_000 : 13_000, 360, iz === 4 ? 2_400 : iz === 7 ? 3_600 : 5_200, 0.90, 0.80,
          ix === 3 ? 0.30 : ix === 1 ? -0.30 : 0, iz === 6 ? -0.70 : -0.60, 0, 0.55
        );
      }
    }
    // B/C-pillar knee bends (sill -> beltline -> roof rail), both sides
    for (const [ixOut, ixRoof, side] of [[0, 1, -1], [4, 3, 1]] as const) {
      for (const iz of [6, 7]) {
        this.addBendingJoint(
          this.gridIndex[0][iz][ixOut],
          this.gridIndex[1][iz][ixOut],
          this.gridIndex[2][iz][ixRoof],
          'aPillarBend',
          iz === 6 ? 7_500 : 6_000, 420, iz === 6 ? 3_400 : 2_600, 0.86, 0.84,
          side * 0.30, -0.45, iz === 6 ? -0.55 : 0.45, 0.95
        );
      }
    }

    // Firewall knee hinges: front rail -> footwell -> dashboard belt.
    // When the struck footwell is pushed rearward, preserving this angle
    // drags the upper firewall / dashboard crossbar into the cabin with it
    // (Hugo 2026-12-23) instead of the cell shearing past a clean dashboard.
    for (const ix of [0, 1, 3, 4]) {
      const side = ix >= 3 ? 1 : -1;
      this.addBendingJoint(
        this.gridIndex[0][3][ix],
        this.gridIndex[0][4][ix],
        this.gridIndex[1][4][ix],
        'aPillarBend',
        26_000, 620, 720, 0.82, 0.86,
        side * 0.18, -0.35, -0.85, 1.05
      );
      this.addBendingJoint(
        this.gridIndex[1][3][ix],
        this.gridIndex[1][4][ix],
        this.gridIndex[0][5][ix],
        'aPillarBend',
        22_000, 580, 650, 0.82, 0.86,
        side * 0.15, -0.55, -0.65, 0.95
      );
    }

    // Left & Right A-pillar structural knee bends (lower sill -> firewall belt -> windshield header)
    this.addBendingJoint(
      this.gridIndex[0][4][0],
      this.gridIndex[1][4][0],
      this.gridIndex[2][5][1],
      'aPillarBend',
      15_000,
      520,
      1_450,
      0.86,
      0.84,
      -0.24,
      -0.54,
      -0.80,
      1.25
    );
    this.addBendingJoint(
      this.gridIndex[0][4][4],
      this.gridIndex[1][4][4],
      this.gridIndex[2][5][3],
      'aPillarBend',
      15_000,
      520,
      1_450,
      0.86,
      0.84,
      0.24,
      -0.54,
      -0.80,
      1.25
    );
  }

  public setImpactType(type: ImpactType): void {
    this.impactType = type;
  }

  public reset(): void {
    const forestSpawn = this.forestMapMode ? forestSpawnFor(this.forestVariant) : null;
    const sx = forestSpawn ? forestSpawn.x : 0;
    const sz = forestSpawn ? forestSpawn.z : 0;
    const sy = forestSpawn ? forestSpawn.y : 0;
    const sYaw = forestSpawn ? forestSpawn.yaw : 0;
    const cosY = Math.cos(sYaw);
    const sinY = Math.sin(sYaw);
    for (const n of this.nodes) {
      const rotX = n.rx * cosY + n.rz * sinY;
      const rotZ = -n.rx * sinY + n.rz * cosY;
      n.x = rotX + sx;
      n.y = n.ry + sy;
      n.z = rotZ + sz;
      n.prevX = n.x;
      n.prevZ = n.z;
      n.vx = 0;
      n.vy = 0;
      n.vz = 0;
      n.fx = 0;
      n.fy = 0;
      n.fz = 0;
      n.damage = 0;
      n.abrasion = 0;
      n.bendPlasticRad = 0;
    }
    for (const b of this.beams) {
      b.restLen = b.initLen;
      b.deformForceComp = b.baseDeformForceComp;
      b.deformForceTens = b.baseDeformForceTens;
      b.broken = false;
      b.lastStrain = 0;
      b.plasticDeform = 0;
      b.minRestLen = b.initLen;
      b.stressMPa = 0;
      b.peakStressMPa = 0;
      b.stressRatio = 0;
    }
    for (const j of this.bendingJoints) {
      j.restAngle = j.initAngle;
      j.currentAngle = j.initAngle;
      j.momentNm = 0;
      j.peakMomentNm = 0;
      j.bendStressMPa = 0;
      j.plasticBendRad = 0;
      j.yielded = false;
      j.collapsed = false;
    }

    this.phase = 'idle';
    this.externalInteractionActive = false;
    this.currentSpeedMs = 0;
    this.prevCabinVz = 0;
    this.prevCabinVx = 0;
    this.prevCabinVy = 0;
    this.peakG = 0;
    this.currentG = 0;
    this.impactStartTime = -1;
    this.settledCalmTime = 0;
    this.prevSettleX = 0;
    this.prevSettleY = 0;
    this.prevSettleZ = 0;
    this.prevSettleYaw = 0;
    this.impactEndTime = -1;
    this.simTime = 0;
    this.rigidTravelZ = 0;
    this.reboundAfterImpact = 0;
    this.hasEmittedImpactBurst = false;
    this.hasEmittedSecondaryBurst = false;
    this.pendingBursts = [];
    this.brokenGroups.clear();
    this.pendingBreakEvents = [];
    this.pendingGlassEvents = [];
    this.pendingSparkEvents = [];
    this.sparkCooldown = 0;

    for (const key of ['hood', 'doorL', 'doorR', 'trunk'] as const) {
      this.hingedPanels[key].latchBroken = false;
      this.hingedPanels[key].hingeBroken = false;
      this.hingedPanels[key].angleRad = 0;
      this.hingedPanels[key].angVel = 0;
    }
    this.hoodLatchStrain = 0;
    this.hoodLatchStrainPeak = 0;
    this.glassBroken.windshield = false;
    this.glassBroken.doorGlassL = false;
    this.glassBroken.doorGlassR = false;
    this.glassBroken.rearGlass = false;

    this.chassisSplit.active = false;
    this.chassisSplit.splitZRest = -0.15;
    this.chassisSplit.splitTime = 0;
    this.chassisSplit.rearOffsetX = 0;
    this.chassisSplit.rearOffsetY = 0;
    this.chassisSplit.rearOffsetZ = 0;
    this.chassisSplit.rearVelX = 0;
    this.chassisSplit.rearVelY = 0;
    this.chassisSplit.rearVelZ = 0;
    this.chassisSplit.rearPitch = 0;
    this.chassisSplit.rearYaw = 0;
    this.chassisSplit.rearRoll = 0;
    this.chassisSplit.rearAngVelX = 0;
    this.chassisSplit.rearAngVelY = 0;
    this.chassisSplit.rearAngVelZ = 0;

    this.engineSmokeIntensity = 0;
    this.engineFireIntensity = 0;
    this.impactShakeIntensity = 0;
    this.cabinRollRad = 0;
    this.cabinPitchRad = 0;
    this.maxRollDeg = 0;
    this.prevRollRad = 0;
    this.cumulativeRollRad = 0;
    this.rampWasAirborne = false;
    this.hasGroundSlamAfterRoll = false;
    this.drivingControls.throttle = 0;
    this.drivingControls.brake = 0;
    this.drivingControls.steer = 0;
    this.drivingControls.handbrake = false;
    this.driveSteerRad = 0;
    this.driveRpm = 820;
    this.driveGear = 0;
    this.driveIsReversing = false;
    this.driveIsBraking = false;
    this.isFreeDriveActive = false;
    this.driveBoostBar = -0.55;
    this.driveTireSlip = 0;
    this.driveRearWheelSpin = 0;
    this.driveDriftAngleDeg = 0;
    this.driveLatG = 0;
    this.driveLongG = 0;
    this.driveAbsActive = false;
    this.driveTcsActive = false;
    this.driveX = sx;
    this.driveZ = sz;
    this.driveYaw = sYaw;
    this.driveVx = 0;
    this.driveVz = 0;
    this.driveYawRate = 0;
    this.drivePitch = 0;
    this.drivePitchVel = 0;
    this.driveRoll = 0;
    this.driveRollVel = 0;
    this.driveHeave = sy;
    this.driveHeaveVel = 0;
    this.drivePrevFwdSpeed = 0;
    this.driveSteerSmoothed = 0;
    this.laneOffsetX = 0;
    this.wheelGroundY = [sy, sy, sy, sy];
    this.prevWheelGroundY = [sy, sy, sy, sy];
    this.wheelCompression = [0, 0, 0, 0];
    this.pendingSuspensionThump = 0;
    const rideH = this.suspensionTuning.rideHeightCm / 100;
    this.driveHeave = sy + rideH;
    if (Math.abs(rideH) > 1e-4) {
      for (const n of this.nodes) {
        if (n.zone !== 'wheelHub') {
          n.y = Math.max(sy + 0.08, n.ry + sy + rideH);
        }
      }
    }
    this.driveShiftCutTimer = 0;
    this.driveShiftCooldown = 0;
    this.drivePrevThrottle = 0;
    this.driveBackfireTimer = 0;
    this.driveBackfireRemaining = 0;
    this.pendingDriveAudioEvents = [];
    this.activeVariationSeed = 0;
    this.launchOffsetX = 0;
    this.launchYawRad = 0;
    this.c2cRole = 'none';
    this.approachVx = 0;
    this.approachVz = 0;
    this.prevWorldCabinVx = 0;
    this.prevWorldCabinVz = 0;
    this.mdb.active = false;
    this.mdb.x = 6.5;
    this.mdb.y = 0;
    this.mdb.z = 50.1;
    this.mdb.vx = 0;
    this.mdb.vz = 0;
    this.mdb.crushM = 0;
    this.mdb.wheelSpinRad = 0;
    this.mdb.launchedSpeedKmh = 0;
    this.mdb.impactSpeedKmh = 0;
    // Side Impact Low trolley back to its parked spawn pose, face
    // restored: Repair/reset re-arms the test.
    {
      const laneX = PERMANENT_OBSTACLE_LANES['side-impact-low'];
      const carZ = GRID_MAP_SPEC.wallFrontZ - SIDE_IMPACT_LOW.carCentreSouthM;
      const t = this.sideLowTrolley;
      t.active = false;
      t.x =
        laneX + BMW_DIMS.halfWidth + SIDE_IMPACT_LOW.spawnGapM + t.halfX;
      t.y = 0;
      t.z = carZ + SIDE_IMPACT_LOW.faceCentreForwardM;
      t.vx = 0;
      t.vz = 0;
      t.crushM = 0;
      t.wheelSpinRad = 0;
      t.launchedSpeedKmh = 0;
      t.impactSpeedKmh = 0;
    }
    this.offsetLowWall.crushM = 0;
    this.offsetLowTrolley.active = true;
    this.offsetLowTrolley.offsetZ = 0;
    this.offsetLowTrolley.velocityZ = 0;
    this.offsetLowTrolley.crushM = 0;
    this.offsetLowTrolley.wheelSpinRad = 0;
    this.offsetLowTrolley.frameBendRad = 0;
    this.offsetLowTrolley.peakVelocityZ = 0;
    this.updateCabinReference();
  }

  public getMdbState(): MdbTrolleyState {
    return this.mdb;
  }

  public getOffsetLowTrolleyState(): OffsetLowTrolleyState {
    return this.offsetLowTrolley;
  }

  public getSideLowTrolleyState(): MdbTrolleyState {
    return this.sideLowTrolley;
  }

  public getOffsetLowWallState(): OffsetLowWallState {
    return this.offsetLowWall;
  }

  private stepOffsetLowTrolley(h: number): void {
    const trolley = this.offsetLowTrolley;
    if (!trolley.active || trolley.velocityZ === 0) return;
    trolley.offsetZ += trolley.velocityZ * h;
    trolley.wheelSpinRad += (trolley.velocityZ * h) / OFFSET40_LOW_TROLLEY.wheelRadiusM;
    // Rolling resistance plus bearing/driveline drag: a heavy test
    // trolley rolls several metres, then settles instead of coasting
    // through the proving ground.
    const decel = 0.72 + Math.abs(trolley.velocityZ) * 0.16;
    trolley.velocityZ = Math.max(0, trolley.velocityZ - decel * h);
    if (trolley.velocityZ < 0.015) trolley.velocityZ = 0;
  }

  private applyVariationSeed(seed: number, maxLatOffsetM = 0.0045): void {
    this.activeVariationSeed = seed;
    if (seed !== 0) {
      this.launchOffsetX = this.seededUnit(seed, 1) * maxLatOffsetM;
      this.launchYawRad = this.seededUnit(seed, 2) * 0.0012; // ±0.07 deg
      for (let i = 0; i < this.beams.length; i++) {
        const b = this.beams[i];
        const mult = 1 + this.seededUnit(seed, 100 + i) * 0.018;
        b.deformForceComp = b.baseDeformForceComp * mult;
        b.deformForceTens = b.baseDeformForceTens * mult;
      }
    }
  }

  /**
   * Positions a BMW at an arbitrary world pose (worldX, worldZ, yawRad) with initial velocity (vx, vz)
   * for dual-BMW Car-to-Car collisions (Euro NCAP MPDB 50% Head-On & Intersection T-Bone).
   */
  public initCarToCarRole(
    speedKmh: number,
    impactType: 'c2c-headon' | 'c2c-tbone',
    role: 'player' | 'opponent',
    startGapM?: number,
    variationSeed?: number
  ): void {
    this.impactType = impactType;
    this.reset();
    this.c2cRole = role;
    this.targetSpeedKmh = clamp(speedKmh, 10, 300);
    const targetMs = this.targetSpeedKmh / 3.6;

    const seed = variationSeed !== undefined ? variationSeed : ++this.crashVariationCounter;
    this.applyVariationSeed(seed, 0.004);

    const arenaZ = 50.0;
    let worldX = 0;
    let worldZ = arenaZ;
    let yaw = 0;
    let vx0 = 0;
    let vz0 = 0;

    if (impactType === 'c2c-headon') {
      // Euro NCAP MPDB 50% Driver-Side Offset Head-On at z = 50 m!
      // Each car approaches at full target speed along +/-Z with 50% driver-side overlap.
      const approach = startGapM !== undefined ? Math.max(0.5, startGapM * 0.5) : 6.2;
      if (role === 'player') {
        worldX = -0.45 + this.launchOffsetX;
        worldZ = arenaZ - BMW_DIMS.halfLength - approach;
        yaw = this.launchYawRad;
        vx0 = 0;
        vz0 = targetMs;
      } else {
        worldX = 0.45 + this.launchOffsetX;
        worldZ = arenaZ + BMW_DIMS.halfLength + approach;
        yaw = Math.PI + this.launchYawRad;
        vx0 = 0;
        vz0 = -targetMs;
      }
    } else {
      // Intersection T-Bone BMW vs BMW at z = 50 m:
      // Player BMW sits in the intersection facing +Z; Opponent BMW slams perpendicularly from +X into driver-side doors/B-pillar!
      const approach = startGapM !== undefined ? Math.max(0.5, startGapM) : 7.2;
      if (role === 'player') {
        worldX = this.launchOffsetX;
        worldZ = arenaZ;
        yaw = this.launchYawRad;
        vx0 = 0;
        vz0 = 0;
      } else {
        worldX = BMW_DIMS.halfWidth + BMW_DIMS.halfLength + approach;
        worldZ = arenaZ + 0.14 + this.launchOffsetX;
        yaw = -Math.PI * 0.5 + this.launchYawRad;
        vx0 = -targetMs;
        vz0 = 0;
      }
    }

    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);
    for (const n of this.nodes) {
      const rotX = n.rx * cosY + n.rz * sinY;
      const rotZ = -n.rx * sinY + n.rz * cosY;
      n.x = rotX + worldX;
      n.z = rotZ + worldZ;
      n.prevX = n.x;
      n.prevZ = n.z;
      n.vx = vx0;
      n.vy = 0;
      n.vz = vz0;
    }

    this.launchYawRad = yaw;
    this.approachVx = vx0;
    this.approachVz = vz0;
    this.rigidTravelZ = worldZ;
    this.currentSpeedMs = Math.hypot(vx0, vz0);
    this.prevCabinVz = this.currentSpeedMs;
    this.prevWorldCabinVx = vx0;
    this.prevWorldCabinVz = vz0;
    this.phase = 'cruising';
    this.updateCabinReference();
  }

  public setSuspensionTuning(tuning: Partial<SuspensionTuning>): void {
    this.suspensionTuning = {
      ...this.suspensionTuning,
      ...tuning,
      rideHeightCm: clamp(tuning.rideHeightCm ?? this.suspensionTuning.rideHeightCm, -5, 18),
      springStiffness: clamp(tuning.springStiffness ?? this.suspensionTuning.springStiffness, 0.35, 2.4),
      bumpDamping: clamp(tuning.bumpDamping ?? this.suspensionTuning.bumpDamping, 0.2, 2.2),
      reboundDamping: clamp(tuning.reboundDamping ?? this.suspensionTuning.reboundDamping, 0.2, 2.2),
      swayBarStiffness: clamp(tuning.swayBarStiffness ?? this.suspensionTuning.swayBarStiffness, 0, 2.2),
      camberDeg: clamp(tuning.camberDeg ?? this.suspensionTuning.camberDeg, -10, 3),
      trackWidthCm: clamp(tuning.trackWidthCm ?? this.suspensionTuning.trackWidthCm, -3, 10),
    };

    const rideHeightM = this.suspensionTuning.rideHeightCm / 100;
    if (this.phase === 'idle') {
      const cosY = Math.cos(this.driveYaw);
      const sinY = Math.sin(this.driveYaw);
      this.driveHeave = rideHeightM;
      for (const n of this.nodes) {
        const rotX = n.rx * cosY + n.rz * sinY;
        const rotZ = -n.rx * sinY + n.rz * cosY;
        n.x = rotX + this.driveX;
        n.z = rotZ + this.driveZ;
        n.prevX = n.x;
        n.prevZ = n.z;
        n.y = n.zone === 'wheelHub' ? n.ry : Math.max(0.08, n.ry + rideHeightM);
      }
      this.updateCabinReference();
    }
  }

  public drainSuspensionThump(): number {
    const v = this.pendingSuspensionThump;
    this.pendingSuspensionThump = 0;
    return v;
  }

  /** Spawns / parks this vehicle cleanly at any world position & heading while preserving its live suspension stance. */
  public spawnAt(worldX: number, worldZ: number, yawRad = 0): void {
    this.reset();
    this.driveX = worldX;
    this.driveZ = worldZ;
    this.driveYaw = yawRad;
    this.rigidTravelZ = worldZ;
    const gY = this.sampleCurrentGroundY(worldX, worldZ);
    const rideHeightM = this.suspensionTuning.rideHeightCm / 100;
    this.driveHeave = gY + rideHeightM;
    this.wheelGroundY = [gY, gY, gY, gY];
    this.prevWheelGroundY = [gY, gY, gY, gY];
    this.vfSim.resetPose(worldX, worldZ, yawRad, 0, 0, 0, rideHeightM, gY);
    const cosY = Math.cos(yawRad);
    const sinY = Math.sin(yawRad);
    for (const n of this.nodes) {
      const rotX = n.rx * cosY + n.rz * sinY;
      const rotZ = -n.rx * sinY + n.rz * cosY;
      n.x = rotX + worldX;
      n.z = rotZ + worldZ;
      n.prevX = n.x;
      n.prevZ = n.z;
      n.y = n.zone === 'wheelHub' ? n.ry + gY : Math.max(gY + 0.08, n.ry + gY + rideHeightM);
    }
    this.updateCabinReference();
  }

  /**
   * Zone-access teleport: factory-clean car (spawnAt runs the full
   * Repair reset — zero damage, zero velocity) placed at a zone entry
   * and immediately in free-drive, ready for throttle. Unlike
   * startFreeDrive() this does NOT reset back to the spawn origin.
   */
  public teleportFreeDrive(worldX: number, worldZ: number, yawRad = 0): void {
    this.spawnAt(worldX, worldZ, yawRad);
    this.isFreeDriveActive = true;
    this.phase = 'driving';
    this.driveGear = 1;
    this.driveRpm = 900;
  }

  public launchCrash(
    speedKmh: number,
    instantDropDistanceM?: number,
    impactType?: ImpactType,
    variationSeed?: number,
    laneOffsetX = 0
  ): void {
    if (impactType) {
      this.impactType = impactType;
    }
    this.reset();
    this.laneOffsetX = laneOffsetX;
    this.driveX = laneOffsetX;
    this.targetSpeedKmh = clamp(speedKmh, 10, 300);
    const targetMs = this.targetSpeedKmh / 3.6;

    // Authentic BeamNG millimeter-scale soft-body micro-variation:
    // A 1-4.5 mm lateral shift, ±0.07° approach angle & ±1.8% alloy yield tolerance make every crash uniquely organic!
    const seed = variationSeed !== undefined ? variationSeed : ++this.crashVariationCounter;
    this.applyVariationSeed(seed, this.impactType === 'pole' || this.impactType === 'side-pole' ? 0.0035 : 0.0045);

    // 1. Side barrier crashes: car parked, 1,400 kg trolley charges
    // the driver side (+X) at the chosen test speed.
    //  - side-mdb: Euro NCAP AE-MDB arena at z=50, tall face.
    //  - side-impact-low (Hugo 2027-01-01): yellow low trolley in
    //    its crash-zone lane, face 0.10-0.62 m (sill/lower doors),
    //    preset 60 km/h, spawns a full gap east so Hugo sees it come.
    if (this.impactType === 'side-mdb' || this.impactType === 'side-impact-low') {
      const isLow = this.impactType === 'side-impact-low';
      const trolley = isLow ? this.sideLowTrolley : this.mdb;
      const carX = isLow ? this.laneOffsetX : 0;
      const arenaZ = isLow
        ? GRID_MAP_SPEC.wallFrontZ - SIDE_IMPACT_LOW.carCentreSouthM
        : 50.0;
      const cosY = Math.cos(this.launchYawRad);
      const sinY = Math.sin(this.launchYawRad);
      for (const n of this.nodes) {
        const rotX = n.rx * cosY + n.rz * sinY;
        const rotZ = -n.rx * sinY + n.rz * cosY;
        n.x = rotX + carX + this.launchOffsetX;
        n.z = rotZ + arenaZ;
        n.prevX = n.x;
        n.prevZ = n.z;
        n.vx = 0;
        n.vy = 0;
        n.vz = 0;
      }
      const defaultGapM = isLow ? SIDE_IMPACT_LOW.spawnGapM : 6.4;
      const gapM =
        instantDropDistanceM !== undefined
          ? Math.max(0.35, instantDropDistanceM)
          : defaultGapM;
      trolley.active = true;
      trolley.x = carX + BMW_DIMS.halfWidth + trolley.halfX + gapM;
      trolley.y = 0;
      trolley.z =
        arenaZ + (isLow ? SIDE_IMPACT_LOW.faceCentreForwardM : 0.14);
      trolley.vx = -targetMs;
      trolley.vz = 0;
      trolley.crushM = 0;
      trolley.wheelSpinRad = 0;
      trolley.launchedSpeedKmh = this.targetSpeedKmh;
      trolley.impactSpeedKmh = 0;
      this.rigidTravelZ = arenaZ;
      this.currentSpeedMs = targetMs;
      this.prevCabinVz = 0;
      this.prevWorldCabinVx = 0;
      this.prevWorldCabinVz = 0;
      this.phase = 'cruising';
      this.updateCabinReference();
      return;
    }

    // 2. Euro NCAP 75° Oblique Rigid Side Pole (slides sideways along +Z into the rigid 40cm steel pole!)
    if (this.impactType === 'side-pole') {
      const obliqueYaw = -Math.PI * (75 / 180) + this.launchYawRad;
      const cosY = Math.cos(obliqueYaw);
      const sinY = Math.sin(obliqueYaw);
      // Align driver-side door/B-pillar (rx=+0.94, rz=+0.15) dead-center with pole x = laneOffsetX!
      const alignX = this.laneOffsetX - (0.94 * cosY + 0.15 * sinY) + this.launchOffsetX;
      let maxRotZ = -Infinity;
      for (const n of this.nodes) {
        const rzRot = -n.rx * sinY + n.rz * cosY;
        if (rzRot > maxRotZ) maxRotZ = rzRot;
      }
      const gapM = instantDropDistanceM !== undefined ? Math.max(0.4, instantDropDistanceM) : 7.5;
      const startZ = GRID_MAP_SPEC.wallFrontZ - maxRotZ - gapM;
      for (const n of this.nodes) {
        const rotX = n.rx * cosY + n.rz * sinY;
        const rotZ = -n.rx * sinY + n.rz * cosY;
        n.x = rotX + alignX;
        n.z = rotZ + startZ;
        n.prevX = n.x;
        n.prevZ = n.z;
        n.vx = 0;
        n.vy = 0;
        n.vz = targetMs;
      }
      this.launchYawRad = obliqueYaw;
      this.approachVx = 0;
      this.approachVz = targetMs;
      this.rigidTravelZ = startZ;
      this.currentSpeedMs = targetMs;
      this.prevCabinVz = targetMs;
      this.prevWorldCabinVx = 0;
      this.prevWorldCabinVz = targetMs;
      this.phase = 'cruising';
      this.updateCabinReference();
      return;
    }

    // 3. Car-to-Car single-call fallback (delegates player role cleanly)
    if (this.impactType === 'c2c-headon' || this.impactType === 'c2c-tbone') {
      this.initCarToCarRole(speedKmh, this.impactType, 'player', instantDropDistanceM, seed);
      return;
    }

    const obstacleStartZ = isCrashExtensionType(this.impactType)
      ? GRID_MAP_SPEC.wallFrontZ + crashExtensionEntryOffset(this.impactType)
      : this.impactType === 'ramp'
        ? GRID_MAP_SPEC.wallFrontZ + OBSTACLE_SPEC.ramp.zStartOffset
        : this.impactType === 'stunt-jump'
          ? GRID_MAP_SPEC.wallFrontZ + OBSTACLE_SPEC['stunt-jump'].zStartOffset
          : this.impactType === 'half-ramp'
            ? GRID_MAP_SPEC.wallFrontZ + OBSTACLE_SPEC['half-ramp'].zStartOffset
            : this.impactType === 'mega-ramp'
              ? GRID_MAP_SPEC.wallFrontZ + OBSTACLE_SPEC['mega-ramp'].zStartOffset
              : this.impactType === 'double-wedge'
                ? GRID_MAP_SPEC.wallFrontZ + OBSTACLE_SPEC['double-wedge'].kickers[0].zStartOff
                : this.impactType === 'narrow-gate'
                  ? GRID_MAP_SPEC.wallFrontZ + OBSTACLE_SPEC['narrow-gate'].zStartOffset
                  : this.impactType === 'step-drop'
                    ? GRID_MAP_SPEC.wallFrontZ + OBSTACLE_SPEC['step-drop'].zStartOffset
                    : this.impactType === 'wedge'
                      ? GRID_MAP_SPEC.wallFrontZ + OBSTACLE_SPEC.wedge.zStartOffset
                      : this.impactType === 'split-wall'
                        ? GRID_MAP_SPEC.wallFrontZ + OBSTACLE_SPEC['split-wall'].zStartOffset
                        : this.impactType === 'bollard'
                          ? GRID_MAP_SPEC.wallFrontZ + OBSTACLE_SPEC.bollard.posts[0].zOff - OBSTACLE_SPEC.bollard.posts[0].r
                          : this.impactType === 'bumps'
                            ? GRID_MAP_SPEC.wallFrontZ + OBSTACLE_SPEC.bumps.ridges[0].zOff - OBSTACLE_SPEC.bumps.ridges[0].halfD
                            : GRID_MAP_SPEC.wallFrontZ;

    const cosY = Math.cos(this.launchYawRad);
    const sinY = Math.sin(this.launchYawRad);

    if (instantDropDistanceM !== undefined) {
      const startZOffset = obstacleStartZ - BMW_DIMS.halfLength - instantDropDistanceM;
      const vx0 = Math.sin(this.launchYawRad) * targetMs;
      const vz0 = Math.cos(this.launchYawRad) * targetMs;
      for (const n of this.nodes) {
        const rotX = n.rx * cosY + n.rz * sinY;
        const rotZ = -n.rx * sinY + n.rz * cosY;
        n.x = rotX + this.laneOffsetX + this.launchOffsetX;
        n.z = rotZ + startZOffset;
        n.prevX = n.x;
        n.prevZ = n.z;
        n.vx = vx0;
        n.vz = vz0;
      }
      this.rigidTravelZ = startZOffset;
      this.currentSpeedMs = targetMs;
      this.prevCabinVz = vz0;
      this.phase = 'cruising';
    } else {
      for (const n of this.nodes) {
        const rotX = n.rx * cosY + n.rz * sinY;
        const rotZ = -n.rx * sinY + n.rz * cosY;
        n.x = rotX + this.laneOffsetX + this.launchOffsetX;
        n.z = rotZ;
        n.prevX = n.x;
        n.prevZ = n.z;
      }
      this.rigidTravelZ = 0;
      this.currentSpeedMs = 0;
      this.prevCabinVz = 0;
      this.phase = 'accelerating';
    }
    this.updateCabinReference();
  }

  public startFreeDrive(): void {
    this.reset();
    this.isFreeDriveActive = true;
    this.phase = 'driving';
    this.driveGear = 1;
    this.driveRpm = 900;
    const gY = this.sampleCurrentGroundY(this.driveX, this.driveZ);
    this.vfSim.resetPose(
      this.driveX,
      this.driveZ,
      this.driveYaw,
      0,
      0,
      0,
      this.suspensionTuning.rideHeightCm / 100,
      gY
    );
    this.updateCabinReference();
  }

  public setDrivingControls(ctrl: Partial<DrivingControls>): void {
    if (ctrl.throttle !== undefined) this.drivingControls.throttle = clamp(ctrl.throttle, 0, 1);
    if (ctrl.brake !== undefined) this.drivingControls.brake = clamp(ctrl.brake, 0, 1);
    if (ctrl.steer !== undefined) this.drivingControls.steer = clamp(ctrl.steer, -1, 1);
    if (ctrl.handbrake !== undefined) this.drivingControls.handbrake = ctrl.handbrake;

    // Auto-enter Free-Drive from idle showroom as soon as driver presses throttle/brake/handbrake
    if (
      this.phase === 'idle' &&
      (this.drivingControls.throttle > 0.05 ||
        this.drivingControls.brake > 0.05 ||
        this.drivingControls.handbrake)
    ) {
      this.isFreeDriveActive = true;
      this.phase = 'driving';
      this.driveGear = 1;
      this.driveRpm = 900;
      const gY = this.sampleCurrentGroundY(this.driveX, this.driveZ);
      this.vfSim.resetPose(
        this.driveX,
        this.driveZ,
        this.driveYaw,
        0,
        0,
        0,
        this.suspensionTuning.rideHeightCm / 100,
        gY
      );
    }
    // Wake up from settled phase if driver tries to limp the car forward (ONLY if engine AND at least 1 rear drive wheel survived!)
    const hasRearDriveWheel = !this.isWheelDetached(2) || !this.isWheelDetached(3);
    if (
      this.phase === 'settled' &&
      (this.drivingControls.throttle > 0.1 || this.drivingControls.brake > 0.1) &&
      this.engineFireIntensity < 0.35 &&
      this.livePose.uy > 0.65 &&
      hasRearDriveWheel
    ) {
      this.phase = 'impact';
      this.settledCalmTime = 0;
    }
  }

  private sampleS58TorqueNm(rpm: number): number {
    // Authentic BMW S58B30T0 3.0L Twin-Turbo Inline-6 (510 hp / 650 Nm) torque curve
    const r = clamp(rpm, 820, 7400);
    if (r < 1600) return 320 + ((r - 820) / 780) * 140; // 320 -> 460 Nm
    if (r < 2750) return 460 + ((r - 1600) / 1150) * 190; // 460 -> 650 Nm
    if (r <= 5500) return 650; // Broad flat twin-turbo torque plateau
    if (r <= 6500) return 650 - ((r - 5500) / 1000) * 70; // 650 -> 580 Nm (530 hp peak)
    if (r <= 7250) return 580 - ((r - 6500) / 750) * 85; // 580 -> 495 Nm
    return 180; // Soft rev limiter cut
  }

  private computeDrivetrainFromSpeed(
    fwdSpeedMs: number,
    throttle: number,
    dt = 1 / 60,
    wheelSpinRpmAdd = 0
  ): void {
    // Authentic BMW M4 Competition (G82) ZF 8HP76 8-speed automatic gear ratios + 3.154 final drive
    const gearRatios = [4.714, 3.143, 2.106, 1.667, 1.285, 1.0, 0.839, 0.667];
    const finalDrive = 3.154;
    const wheelR = BMW_DIMS.rearWheelRadius;
    const idleRpm = 820;
    const redlineRpm = 7250;

    if (this.driveShiftCooldown > 0) this.driveShiftCooldown = Math.max(0, this.driveShiftCooldown - dt);
    if (this.driveShiftCutTimer > 0) this.driveShiftCutTimer = Math.max(0, this.driveShiftCutTimer - dt);

    if (fwdSpeedMs < -0.25) {
      this.driveGear = -1;
      const wheelRpm = (Math.abs(fwdSpeedMs) / (2 * Math.PI * wheelR)) * 60;
      const targetRev = clamp(idleRpm + wheelRpm * 3.295 * finalDrive, idleRpm, redlineRpm);
      this.driveRpm += (targetRev - this.driveRpm) * (1 - Math.exp(-16 * dt));
      const targetBoost = -0.5 + throttle * 0.45;
      this.driveBoostBar += (targetBoost - this.driveBoostBar) * (1 - Math.exp(-6 * dt));
      return;
    }

    const absSpeed = Math.abs(fwdSpeedMs);
    if (absSpeed < 0.12 && throttle < 0.04 && this.phase === 'idle') {
      this.driveGear = 0;
      this.driveRpm = idleRpm;
      this.driveBoostBar = -0.55;
      return;
    }

    const wheelRpm = (absSpeed / (2 * Math.PI * wheelR)) * 60;
    const prevGear = this.driveGear;
    let g = this.driveGear <= 0 ? 1 : clamp(this.driveGear, 1, 8);
    const rpmForGear = (gearIdx: number) => wheelRpm * gearRatios[gearIdx - 1] * finalDrive;

    const upshiftRpm = throttle > 0.72 ? 6920 : throttle > 0.35 ? 5100 : 3400;
    const downshiftRpm = throttle > 0.72 ? 4300 : throttle > 0.35 ? 2400 : 1650;

    if (this.driveShiftCooldown <= 0) {
      if (g < 8 && rpmForGear(g) > upshiftRpm) {
        g++;
        this.driveShiftCooldown = 0.24;
        if (throttle > 0.35) {
          this.driveShiftCutTimer = 0.075;
          this.pendingDriveAudioEvents.push({
            type: 'shift_up',
            intensity: clamp(0.45 + throttle * 0.65, 0.4, 1.25),
          });
        }
      } else if (g > 1 && rpmForGear(g) < downshiftRpm) {
        g--;
        this.driveShiftCooldown = 0.22;
        if (absSpeed > 6) {
          this.pendingDriveAudioEvents.push({
            type: 'shift_down',
            intensity: clamp(0.4 + absSpeed / 55, 0.4, 1.15),
          });
        }
      }
    }

    this.driveGear = g;
    const clutchSlipBoost = g === 1 && absSpeed < 6.5 ? throttle * 1850 * (1 - absSpeed / 6.5) : 0;
    const freeRevBoost = absSpeed < 0.35 && this.drivingControls.handbrake ? throttle * 4600 : 0;
    const shiftDip = this.driveShiftCutTimer > 0 && g > prevGear ? -420 : 0;
    const targetRpm = clamp(
      Math.max(idleRpm, rpmForGear(g) + clutchSlipBoost + wheelSpinRpmAdd + freeRevBoost + shiftDip),
      idleRpm,
      redlineRpm
    );
    const rpmAlpha = 1 - Math.exp(-(targetRpm > this.driveRpm ? 18 : 11) * dt);
    this.driveRpm += (targetRpm - this.driveRpm) * rpmAlpha;

    // Twin-turbo boost pressure model (-0.55 bar vacuum -> +1.78 bar full S58 boost) + BOV flutter & overrun exhaust pops
    const spoolPotential = clamp((this.driveRpm - 1650) / 3600, 0, 1);
    const targetBoost =
      throttle > 0.08 && this.driveShiftCutTimer <= 0
        ? -0.45 + throttle * (0.45 + 1.80 * spoolPotential)
        : -0.58;
    const boostRate = targetBoost > this.driveBoostBar ? 5.2 : 11.5;
    const prevBoost = this.driveBoostBar;
    this.driveBoostBar += (targetBoost - this.driveBoostBar) * (1 - Math.exp(-boostRate * dt));

    // Throttle lift-off -> Blow-off valve flutter + BMW M Competition overrun exhaust burbles!
    if (this.drivePrevThrottle > 0.48 && throttle < 0.12) {
      if (prevBoost > 0.55) {
        this.pendingDriveAudioEvents.push({
          type: 'bov',
          intensity: clamp(prevBoost / 1.5, 0.35, 1.3),
        });
      }
      if (this.driveRpm > 3200 && this.phase === 'driving') {
        this.driveBackfireRemaining = 2 + Math.floor(((this.driveRpm - 3200) / 1400));
        this.driveBackfireTimer = 0.09;
      }
    }
    if (this.driveBackfireRemaining > 0) {
      if (throttle > 0.25 || this.driveRpm < 2100) {
        this.driveBackfireRemaining = 0;
      } else {
        this.driveBackfireTimer -= dt;
        if (this.driveBackfireTimer <= 0) {
          this.driveBackfireRemaining--;
          this.driveBackfireTimer = 0.11 + (this.driveBackfireRemaining % 2) * 0.075;
          this.pendingDriveAudioEvents.push({
            type: 'backfire',
            intensity: clamp((this.driveRpm - 2200) / 4200, 0.35, 1.15),
          });
        }
      }
    }
    this.drivePrevThrottle = throttle;
  }

  private wouldNodeHitTypeInLane(
    n: PhysicsNode,
    wallZ: number,
    type: ImpactType,
    laneX: number
  ): boolean {
    const lx = n.x - laneX;
    if (type === 'full') {
      return (
        n.z >= wallZ - 0.006 &&
        n.z <= wallZ + GRID_MAP_SPEC.wallDepth + 0.35 &&
        Math.abs(lx) <= GRID_MAP_SPEC.wallWidth * 0.5 + 0.04
      );
    }
    if (type === 'offset40' || type === 'small25') {
      const edgeX =
        type === 'offset40' ? BARRIER_SPEC.offset40EdgeX : BARRIER_SPEC.small25EdgeX;
      const maxX = type === 'offset40' ? 4.54 : 3.66;
      const maxDepth = type === 'offset40' ? 2.08 : 2.04;
      return n.z >= wallZ - 0.006 && n.z <= wallZ + maxDepth && lx >= edgeX - 0.01 && lx <= maxX;
    }
    if (type === 'pole' || type === 'side-pole') {
      const pcz = wallZ + BARRIER_SPEC.poleRadius;
      return Math.hypot(lx, n.z - pcz) <= BARRIER_SPEC.poleRadius + 0.045;
    }
    if (type === 'ramp') {
      const spec = OBSTACLE_SPEC.ramp;
      const z0 = wallZ + spec.zStartOffset;
      return n.z >= z0 - 0.008 && n.z <= z0 + spec.length + 0.12 && lx >= spec.xMin && lx <= spec.xMax;
    }
    if (type === 'stunt-jump') {
      const spec = OBSTACLE_SPEC['stunt-jump'];
      const z0 = wallZ + spec.zStartOffset;
      return n.z >= z0 - 0.01 && n.z <= z0 + spec.length + 0.12 && Math.abs(lx) <= spec.halfW;
    }
    if (type === 'half-ramp') {
      const spec = OBSTACLE_SPEC['half-ramp'];
      const z0 = wallZ + spec.zStartOffset;
      return n.z >= z0 - 0.01 && n.z <= z0 + spec.length + 0.12 && lx >= spec.xMin && lx <= spec.xMax;
    }
    if (type === 'mega-ramp') {
      const spec = OBSTACLE_SPEC['mega-ramp'];
      const z0 = wallZ + spec.zStartOffset;
      return n.z >= z0 - 0.01 && n.z <= z0 + spec.length + 0.12 && Math.abs(lx) <= spec.halfW;
    }
    if (type === 'double-wedge') {
      for (const k of OBSTACLE_SPEC['double-wedge'].kickers) {
        const z0 = wallZ + k.zStartOff;
        if (n.z >= z0 - 0.01 && n.z <= z0 + k.length + 0.12 && lx >= k.xMin && lx <= k.xMax) {
          return true;
        }
      }
      return false;
    }
    if (type === 'narrow-gate') {
      const spec = OBSTACLE_SPEC['narrow-gate'];
      const z0 = wallZ + spec.zStartOffset;
      return (
        n.z >= z0 - 0.02 &&
        n.z <= z0 + spec.depth + 0.05 &&
        Math.abs(lx) >= spec.gapHalfW - 0.04 &&
        Math.abs(lx) <= spec.outerHalfW + 0.1
      );
    }
    if (type === 'step-drop') {
      const spec = OBSTACLE_SPEC['step-drop'];
      if (Math.abs(lx) > spec.halfW) return false;
      for (const st of spec.steps) {
        const z0 = wallZ + spec.zStartOffset + st.zOff;
        if (n.z >= z0 - 0.02 && n.z <= z0 + st.length + 0.02) return true;
      }
      return false;
    }
    if (type === 'bollard') {
      for (const post of OBSTACLE_SPEC.bollard.posts) {
        if (Math.hypot(lx - post.x, n.z - (wallZ + post.zOff)) <= post.r + 0.04) return true;
      }
      return false;
    }
    if (type === 'split-wall') {
      const spec = OBSTACLE_SPEC['split-wall'];
      const z0 = wallZ + spec.zStartOffset;
      if (n.z >= z0 - 0.02 && n.z <= z0 + spec.length + 0.1) {
        const u = clamp((n.z - z0) / spec.length, 0, 1);
        const innerX = spec.outerHalfW - u * (spec.outerHalfW - spec.innerGapHalfW);
        return Math.abs(lx) >= innerX - 0.04 && Math.abs(lx) <= innerX + 0.72;
      }
      return false;
    }
    if (type === 'pillars') {
      for (const cyl of OBSTACLE_SPEC.pillars.cylinders) {
        if (Math.hypot(lx - cyl.x, n.z - (wallZ + cyl.zOff)) <= cyl.r + 0.02) return true;
      }
      return false;
    }
    if (type === 'wedge') {
      const spec = OBSTACLE_SPEC.wedge;
      const z0 = wallZ + spec.zStartOffset;
      if (n.z >= z0 - 0.01 && n.z <= z0 + spec.length + 0.06) {
        const u = clamp((n.z - z0) / spec.length, 0, 1);
        return Math.abs(lx - spec.tipX) <= 0.08 + u * spec.halfW;
      }
      return false;
    }
    if (type === 'bumps') {
      for (const ridge of OBSTACLE_SPEC.bumps.ridges) {
        if (
          lx >= ridge.xMin &&
          lx <= ridge.xMax &&
          Math.abs(n.z - (wallZ + ridge.zOff)) <= ridge.halfD + 0.01
        ) {
          return true;
        }
      }
      return false;
    }
    if (isCrashExtensionType(type)) {
      for (const p of CRASH_EXTENSION_SPEC[type].primitives) {
        if (nodeHitsCrashPrimitive(p, lx, n.y, n.z - wallZ)) return true;
      }
      return false;
    }
    if (type === 'side-impact-low') {
      // The charging trolley is the obstacle; no fixed wall here.
      return false;
    }
    if (type === 'side-mdb' || type === 'c2c-headon' || type === 'c2c-tbone') {
      return (
        n.z >= wallZ - 0.006 &&
        n.z <= wallZ + GRID_MAP_SPEC.wallDepth + 0.35 &&
        Math.abs(lx) <= GRID_MAP_SPEC.wallWidth * 0.5 + 0.04
      );
    }
    // 'blocks'
    for (const blk of OBSTACLE_SPEC.blocks.items) {
      if (
        lx >= blk.x - blk.halfW &&
        lx <= blk.x + blk.halfW &&
        Math.abs(n.z - (wallZ + blk.zOff)) <= blk.halfD + 0.012
      ) {
        return true;
      }
    }
    return false;
  }

  private detectForestBarrierHit(n: PhysicsNode): ImpactType | null {
    const contact = testForestBarrierContact(n.x, n.y, n.z);
    return contact ? 'full' : null;
  }

  private detectWorldObstacleHit(n: PhysicsNode, wallZ: number, speedMs: number): ImpactType | null {
    if (this.forestMapMode) {
      return this.detectForestBarrierHit(n);
    }
    if (!this.enableWorldObstacles) {
      return this.wouldNodeHitTypeInLane(n, wallZ, this.impactType, this.laneOffsetX)
        ? this.impactType
        : null;
    }
    const candidates: readonly ImpactType[] = [
      'full',
      'pole',
      'offset40',
      'small25',
      'ramp',
      'stunt-jump',
      'half-ramp',
      'mega-ramp',
      'double-wedge',
      'pillars',
      'blocks',
      'wedge',
      'bollard',
      'split-wall',
      'narrow-gate',
      'step-drop',
      ...CRASH_EXTENSION_TYPES,
    ];
    for (let i = 0; i < candidates.length; i++) {
      const t = candidates[i];
      if (this.wouldNodeHitTypeInLane(n, wallZ, t, PERMANENT_OBSTACLE_LANES[t])) {
        return t;
      }
    }
    // High-speed blast over the axle-breaker ridges at x=-13m hands off to destructive soft-body suspension failure!
    // Low-speed driving (<55 km/h) rolls smoothly over them with active 4-corner suspension articulation.
    if (speedMs > 15.3 && this.wouldNodeHitTypeInLane(n, wallZ, 'bumps', PERMANENT_OBSTACLE_LANES.bumps)) {
      return 'bumps';
    }
    return null;
  }

  private stepFreeDrive(dt: number, wallZ: number): boolean {
    const ctrl = this.drivingControls;
    const sampleGround = this.forestMapMode
      ? (wx: number, wz: number) => forestGroundHeightAt(wx, wz)
      : this.enableWorldObstacles
        ? (wx: number, wz: number) => sampleWorldGroundHeight(wx, wz)
        : () => 0;

    const maxBoundX = this.forestMapMode
      ? FOREST_SPEC.worldHalfExtent
      : 286; // Grid floor is 600 m wide; suspension zone east x=186..271 must be reachable
    const minBoundZ = this.forestMapMode ? -FOREST_SPEC.worldHalfExtent : -160;
    const maxBoundZ = this.forestMapMode ? FOREST_SPEC.worldHalfExtent : 240;
    const vf = this.vfSim.step(dt, ctrl, this.suspensionTuning, sampleGround, maxBoundX, minBoundZ, maxBoundZ, {
      // Belly-vs-heightfield constraint on the Grid proving ground
      // (suspension lanes + axle-breaker ridges). Lago/highway keep
      // patch sampling + bump-stop only, no behaviour change there.
      bellyCollision: this.enableWorldObstacles,
    });

    // Sync planar + suspension body state from Vehicle Fundamentals
    this.driveX = vf.x;
    this.driveZ = vf.z;
    this.driveVx = vf.vx;
    this.driveVz = vf.vz;
    this.driveYaw = vf.yaw;
    this.driveYawRate = vf.yawRate;
    this.drivePitch = vf.pitch;
    this.driveRoll = vf.roll;
    this.driveHeave = vf.heave;
    this.driveHeaveVel = vf.heaveVel;
    this.driveSteerRad = vf.steerRad;
    this.drivePrevFwdSpeed = vf.speedForward;
    this.driveRpm = vf.rpm;
    this.driveGear = vf.gear;
    this.driveIsReversing = vf.isReversing;
    this.driveIsBraking = vf.isBraking;
    this.driveAbsActive = vf.absActive;
    this.driveTcsActive = vf.tcsActive;
    this.driveTireSlip = vf.tireSlip;
    this.driveRearWheelSpin = vf.rearWheelSpin;
    this.driveDriftAngleDeg = vf.driftAngleDeg;
    this.driveLongG = vf.longG;
    this.driveLatG = vf.latG;

    for (let c = 0; c < 4; c++) {
      this.wheelCompression[c] = vf.wheelCompression[c];
      this.wheelGroundY[c] = vf.wheelGroundY[c];
      this.wheelGrounded[c] = vf.wheelGrounded[c];
      this.wheelLoadN[c] = vf.wheelLoadN[c];
    }
    if (vf.pendingSuspensionThump > this.pendingSuspensionThump) {
      this.pendingSuspensionThump = vf.pendingSuspensionThump;
    }

    // Shift audio events from Vehicle Fundamentals gearbox
    if (vf.didUpshift && ctrl.throttle > 0.35) {
      this.pendingDriveAudioEvents.push({
        type: 'shift_up',
        intensity: clamp(0.45 + ctrl.throttle * 0.65, 0.4, 1.25),
      });
    } else if (vf.didDownshift && Math.abs(vf.speedForward) > 6) {
      this.pendingDriveAudioEvents.push({
        type: 'shift_down',
        intensity: clamp(0.4 + Math.abs(vf.speedForward) / 55, 0.4, 1.15),
      });
    }

    // S58 twin-turbo boost spool + BOV flutter & overrun exhaust burble audio events
    const spoolPotential = clamp((this.driveRpm - 1650) / 3600, 0, 1);
    const targetBoost =
      ctrl.throttle > 0.08
        ? -0.45 + ctrl.throttle * (0.45 + 1.8 * spoolPotential)
        : -0.58;
    const boostRate = targetBoost > this.driveBoostBar ? 5.2 : 11.5;
    const prevBoost = this.driveBoostBar;
    this.driveBoostBar += (targetBoost - this.driveBoostBar) * (1 - Math.exp(-boostRate * dt));

    if (this.drivePrevThrottle > 0.48 && ctrl.throttle < 0.12) {
      if (prevBoost > 0.55) {
        this.pendingDriveAudioEvents.push({
          type: 'bov',
          intensity: clamp(prevBoost / 1.5, 0.35, 1.3),
        });
      }
      if (this.driveRpm > 3200) {
        this.driveBackfireRemaining = 2 + Math.floor((this.driveRpm - 3200) / 1400);
        this.driveBackfireTimer = 0.09;
      }
    }
    if (this.driveBackfireRemaining > 0) {
      if (ctrl.throttle > 0.25 || this.driveRpm < 2100) {
        this.driveBackfireRemaining = 0;
      } else {
        this.driveBackfireTimer -= dt;
        if (this.driveBackfireTimer <= 0) {
          this.driveBackfireRemaining--;
          this.driveBackfireTimer = 0.11 + (this.driveBackfireRemaining % 2) * 0.075;
          this.pendingDriveAudioEvents.push({
            type: 'backfire',
            intensity: clamp((this.driveRpm - 2200) / 4200, 0.35, 1.15),
          });
        }
      }
    }
    this.drivePrevThrottle = ctrl.throttle;

    // Build orthonormal 3D basis with yaw + spring-damped squat/dive pitch + cornering roll
    const nfx = Math.sin(this.driveYaw);
    const nfz = Math.cos(this.driveYaw);
    const nlx = Math.cos(this.driveYaw);
    const nlz = -Math.sin(this.driveYaw);
    const cp = Math.cos(this.drivePitch);
    const sp = Math.sin(this.drivePitch);
    const cr = Math.cos(this.driveRoll);
    const sr = Math.sin(this.driveRoll);

    const bFx = nfx * cp;
    const bFy = -sp;
    const bFz = nfz * cp;

    let bLx = nlx * cr;
    let bLy = sr;
    let bLz = nlz * cr;
    const dotFL = bLx * bFx + bLy * bFy + bLz * bFz;
    bLx -= dotFL * bFx;
    bLy -= dotFL * bFy;
    bLz -= dotFL * bFz;
    const lLen = Math.hypot(bLx, bLy, bLz) || 1;
    bLx /= lLen;
    bLy /= lLen;
    bLz /= lLen;

    let bUx = bFy * bLz - bFz * bLy;
    let bUy = bFz * bLx - bFx * bLz;
    let bUz = bFx * bLy - bFy * bLx;
    const uLen = Math.hypot(bUx, bUy, bUz) || 1;
    bUx /= uLen;
    bUy /= uLen;
    bUz /= uLen;

    const totalSpeed = Math.hypot(this.driveVx, this.driveVz);

    // Sync all 118 JBeam nodes cleanly to live driving pose + exact 3D linear & yaw velocities
    let hitType: ImpactType | null = null;
    for (let i = 0; i < this.nodes.length; i++) {
      const n = this.nodes[i];
      const ox = n.rx;
      const oy = n.ry - 0.65;
      const oz = n.rz;

      n.prevX = n.x;
      n.prevZ = n.z;
      n.x = this.driveX + bLx * ox + bUx * oy + bFx * oz;
      n.z = this.driveZ + bLz * ox + bUz * oy + bFz * oz;
      // Body nodes collide with the ground heightfield on every map
      // (sampleGround is 0 on flat tarmac/highway, lane height on the
      // Grid suspension lanes, terrain on Lago): nose/belly nodes can
      // no longer traverse ribs/whoops/twist. The VF belly constraint
      // lifts the sprung body first; this is the per-node safety net.
      const nodeFloorY = sampleGround(n.x, n.z) + 0.08;
      n.y = Math.max(nodeFloorY, 0.65 + this.driveHeave + bLy * ox + bUy * oy + bFy * oz);

      const relX = n.x - this.driveX;
      const relZ = n.z - this.driveZ;
      n.vx = this.driveVx + this.driveYawRate * relZ;
      n.vy = this.driveHeaveVel;
      n.vz = this.driveVz - this.driveYawRate * relX;

      if (!hitType && totalSpeed > 1.2) {
        hitType = this.detectWorldObstacleHit(n, wallZ, totalSpeed);
      }
    }

    this.rigidTravelZ = this.driveZ;
    this.currentSpeedMs = totalSpeed;
    this.prevCabinVz = vf.speedForward;
    this.simTime += dt;
    this.updateCabinReference();

    if (hitType) {
      // Seamless BeamNG handoff into LIVE 1000-1800 Hz soft-body JBeam impact solver in that permanent obstacle's lane!
      this.impactType = hitType;
      if (this.enableWorldObstacles) {
        this.laneOffsetX = PERMANENT_OBSTACLE_LANES[hitType];
      }
      this.targetSpeedKmh = clamp(Math.max(10, totalSpeed * 3.6), 10, 300);
      this.phase = 'impact';
      this.settledCalmTime = 0;
      return true;
    }
    return false;
  }

  /**
   * Wake the live soft-body solver for an external interaction (node
   * grabber pull, thrown-object hit) from idle showroom, rigid free-drive
   * or a settled wreck. Without this, idle/settled step() returns early and
   * free-drive rigidly rewrites every node to the rest pose each frame,
   * erasing any deformation. Returns false during a crash launch approach
   * (accelerating/cruising) so a grab can never hijack a running crash.
   * The car stays in the soft-body solver afterwards (still drivable via
   * the post-impact drive forces); Repair/reset restores free-drive.
   */
  public wakeForExternalInteraction(): boolean {
    if (this.phase === 'accelerating' || this.phase === 'cruising') return false;
    this.externalInteractionActive = true;
    if (this.phase !== 'impact') {
      this.phase = 'impact';
    }
    if (this.impactStartTime < 0) {
      this.impactStartTime = this.simTime;
      // A grab / thrown object is not a 64 km/h barrier hit: keep the
      // break-group intensity and engine-kill logic at gentle values.
      const speedKmh = Math.hypot(this.driveVx, this.driveVz) * 3.6;
      this.targetSpeedKmh = Math.max(10, Math.min(40, speedKmh));
    }
    this.settledCalmTime = 0;
    this.updateCabinReference();
    return true;
  }

  /** End external interaction; the wreck may settle normally again. */
  public endExternalInteraction(): void {
    this.externalInteractionActive = false;
    this.settledCalmTime = 0;
  }

  /**
   * Triggers a realistic BeamNG-style soft-body collision impulse when the player strikes
   * an AI traffic vehicle on the Forest loop.
   */
  public triggerTrafficCollision(
    normalX: number,
    normalZ: number,
    relSpeedMs: number,
    contactX: number,
    contactZ: number
  ): void {
    const speedMag = Math.max(2.5, relSpeedMs);
    const impactSeverity = clamp(speedMag / 24, 0.25, 1.55);

    if (this.phase === 'driving' || this.phase === 'idle') {
      this.impactType = 'full';
      this.targetSpeedKmh = clamp(Math.max(18, speedMag * 3.6), 18, 280);
      this.phase = 'impact';
      this.impactStartTime = this.simTime;
      this.settledCalmTime = 0;
      this.prevWorldCabinVx = this.driveVx;
      this.prevWorldCabinVz = this.driveVz;
      this.prevCabinVz = this.carForwardSpeedMs;
      this.prevSettleX = this.cabinCenterX;
      this.prevSettleY = this.cabinCenterY;
      this.prevSettleZ = this.cabinCenterZ;
      this.prevSettleYaw = this.cabinYawRad;
    }

    // Apply physically localized progressive crush impulse to nodes near the contact face
    // so front bumper, grille, fenders, and hood fold progressively over subsequent 1000 Hz substeps!
    const impulseDv = clamp(speedMag * 0.58, 2.5, 22.0);
    const crushPush = clamp(speedMag * 0.0055, 0.04, 0.18);
    for (let i = 0; i < this.nodes.length; i++) {
      const n = this.nodes[i];
      const dx = n.x - contactX;
      const dz = n.z - contactZ;
      const dist = Math.hypot(dx, dz);
      const localWeight = Math.exp(-(dist * dist) / 2.6);
      const bodyWeight = 0.22 + 0.78 * localWeight;
      n.vx += normalX * impulseDv * bodyWeight;
      n.vz += normalZ * impulseDv * bodyWeight;
      // Subtle upward hood/bumper buckle impulse on strong frontal/corner hits
      if (localWeight > 0.35 && n.iy >= 1) {
        n.vy += Math.min(2.2, speedMag * 0.045 * localWeight);
      }
      n.prevX = n.x;
      n.prevZ = n.z;
      n.x += normalX * crushPush * localWeight;
      n.z += normalZ * crushPush * localWeight;
      if (localWeight > 0.22) {
        n.damage = Math.min(1, n.damage + impactSeverity * localWeight * 0.48);
        n.abrasion = Math.min(1, n.abrasion + impactSeverity * localWeight * 0.35);
      }
    }

    this.updateCabinReference();
    this.impactShakeIntensity = Math.max(this.impactShakeIntensity, clamp(impactSeverity * 0.95, 0.35, 1.4));
    this.pendingBursts.push({
      x: contactX,
      y: 0.68,
      z: contactZ,
      intensity: clamp(impactSeverity, 0.4, 1.5),
      impactType: 'full',
    });
  }

  /** Copy cage node positions (x,y,z per node) into a caller-owned buffer (replay recording). */
  public copyNodePositions(out: Float32Array): void {
    const nodes = this.nodes;
    for (let i = 0; i < nodes.length; i++) {
      out[i * 3] = nodes[i].x;
      out[i * 3 + 1] = nodes[i].y;
      out[i * 3 + 2] = nodes[i].z;
    }
  }

  /**
   * Write cage node positions from a buffer and refresh the cabin reference
   * (replay playback + exact live-state restore). Velocities are untouched:
   * playback never steps the solver, and restore puts back the live pose.
   */
  public applyNodePositions(positions: Float32Array): void {
    const nodes = this.nodes;
    for (let i = 0; i < nodes.length; i++) {
      nodes[i].x = positions[i * 3];
      nodes[i].y = positions[i * 3 + 1];
      nodes[i].z = positions[i * 3 + 2];
    }
    this.updateCabinReference();
  }

  public drainImpactBursts(): ImpactBurstEvent[] {
    if (this.pendingBursts.length === 0) return EMPTY_EVENTS as unknown as ImpactBurstEvent[];
    const out = this.pendingBursts;
    this.pendingBursts = [];
    return out;
  }

  public drainBreakGroupEvents(): BreakGroupEvent[] {
    if (this.pendingBreakEvents.length === 0) return EMPTY_EVENTS as unknown as BreakGroupEvent[];
    const out = this.pendingBreakEvents;
    this.pendingBreakEvents = [];
    return out;
  }

  public drainGlassShatterEvents(): GlassShatterEvent[] {
    if (this.pendingGlassEvents.length === 0) return EMPTY_EVENTS as unknown as GlassShatterEvent[];
    const out = this.pendingGlassEvents;
    this.pendingGlassEvents = [];
    return out;
  }

  public drainScrapeSparkEvents(): ScrapeSparkEvent[] {
    if (this.pendingSparkEvents.length === 0) return EMPTY_EVENTS as unknown as ScrapeSparkEvent[];
    const out = this.pendingSparkEvents;
    this.pendingSparkEvents = [];
    return out;
  }

  public isBreakGroupBroken(group: BreakGroupId): boolean {
    return this.brokenGroups.has(group);
  }

  public getDoorPopAngle(side: 1 | -1): number {
    return side === 1 ? this.hingedPanels.doorL.angleRad : this.hingedPanels.doorR.angleRad;
  }

  public getHingedPanelAngle(panel: HingedPanelId): number {
    return this.hingedPanels[panel].angleRad;
  }

  private shatterGlassPane(
    pane: GlassPaneId,
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    intensity: number
  ): void {
    if (this.glassBroken[pane]) return;
    this.glassBroken[pane] = true;
    this.pendingGlassEvents.push({ pane, x, y, z, vx, vy, vz, intensity });
  }

  private triggerBreakGroup(
    group: BreakGroupId,
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    angX: number,
    angY: number,
    angZ: number,
    intensity: number
  ): void {
    if (this.brokenGroups.has(group)) return;
    this.brokenGroups.add(group);
    // Cooperative BeamNG breakGroup chain reaction: sever ALL beams sharing this breakGroup simultaneously!
    for (let i = 0; i < this.beams.length; i++) {
      const bm = this.beams[i];
      if (bm.breakGroup === group && !bm.broken) {
        bm.broken = true;
        bm.stressMPa = 0;
        bm.stressRatio = 1.6;
      }
    }
    if (group === 'hood_latch') this.hingedPanels.hood.latchBroken = true;
    if (group === 'hood_hinge') {
      this.hingedPanels.hood.latchBroken = true;
      this.hingedPanels.hood.hingeBroken = true;
    }
    if (group === 'door_L_latch') this.hingedPanels.doorL.latchBroken = true;
    if (group === 'door_L_hinge') {
      this.hingedPanels.doorL.latchBroken = true;
      this.hingedPanels.doorL.hingeBroken = true;
    }
    if (group === 'door_R_latch') this.hingedPanels.doorR.latchBroken = true;
    if (group === 'door_R_hinge') {
      this.hingedPanels.doorR.latchBroken = true;
      this.hingedPanels.doorR.hingeBroken = true;
    }
    if (group === 'trunk_latch') this.hingedPanels.trunk.latchBroken = true;
    if (group === 'trunk_hinge') {
      this.hingedPanels.trunk.latchBroken = true;
      this.hingedPanels.trunk.hingeBroken = true;
    }

    this.pendingBreakEvents.push({
      group,
      x,
      y,
      z,
      vx,
      vy,
      vz,
      angX,
      angY,
      angZ,
      intensity,
    });
  }

  private updateCabinPoseInPlace(pose: RigidPose): void {
    const fl = this.cabFL;
    const fr = this.cabFR;
    const rl = this.cabRL;
    const rr = this.cabRR;

    const cx = 0.25 * (fl.x + fr.x + rl.x + rr.x);
    const cy = 0.25 * (fl.y + fr.y + rl.y + rr.y);
    const cz = 0.25 * (fl.z + fr.z + rl.z + rr.z);

    let rawFx = 0.5 * (fl.x + fr.x) - 0.5 * (rl.x + rr.x);
    let rawFy = 0.5 * (fl.y + fr.y) - 0.5 * (rl.y + rr.y);
    let rawFz = 0.5 * (fl.z + fr.z) - 0.5 * (rl.z + rr.z);
    const fLen = Math.sqrt(rawFx * rawFx + rawFy * rawFy + rawFz * rawFz) || 1;
    const invFLen = 1 / fLen;
    rawFx *= invFLen;
    rawFy *= invFLen;
    rawFz *= invFLen;

    let lx = 0.5 * (fl.x + rl.x) - 0.5 * (fr.x + rr.x);
    let ly = 0.5 * (fl.y + rl.y) - 0.5 * (fr.y + rr.y);
    let lz = 0.5 * (fl.z + rl.z) - 0.5 * (fr.z + rr.z);
    const dotLF = lx * rawFx + ly * rawFy + lz * rawFz;
    lx -= dotLF * rawFx;
    ly -= dotLF * rawFy;
    lz -= dotLF * rawFz;
    const lLen = Math.sqrt(lx * lx + ly * ly + lz * lz) || 1;
    const invLLen = 1 / lLen;
    lx *= invLLen;
    ly *= invLLen;
    lz *= invLLen;

    const rawUx = rawFy * lz - rawFz * ly;
    const rawUy = rawFz * lx - rawFx * lz;
    const rawUz = rawFx * ly - rawFy * lx;

    const rc = this.restCabinCos;
    const rs = this.restCabinSin;
    const ux = rc * rawUx - rs * rawFx;
    const uy = rc * rawUy - rs * rawFy;
    const uz = rc * rawUz - rs * rawFz;

    const fx = rs * rawUx + rc * rawFx;
    const fy = rs * rawUy + rc * rawFy;
    const fz = rs * rawUz + rc * rawFz;

    const offX = -this.cabRestCx;
    const offY = 0.65 - this.cabRestCy;
    const offZ = -this.cabRestCz;

    pose.x = cx + lx * offX + ux * offY + fx * offZ;
    pose.y = cy + ly * offX + uy * offY + fy * offZ;
    pose.z = cz + lz * offX + uz * offY + fz * offZ;
    pose.rx = lx;
    pose.ry = ly;
    pose.rz = lz;
    pose.ux = ux;
    pose.uy = uy;
    pose.uz = uz;
    pose.fx = fx;
    pose.fy = fy;
    pose.fz = fz;
    pose.yawRad = Math.atan2(fx, fz);
    pose.damage = 0.25 * (fl.damage + fr.damage + rl.damage + rr.damage);
  }

  private updateCabinReference(): void {
    if (!this.cabFL) return;
    const pose = this.livePose;
    this.updateCabinPoseInPlace(pose);
    this.cabinCenterX = pose.x;
    this.cabinCenterY = pose.y;
    this.cabinCenterZ = pose.z;

    const c1 = this.cabV1;
    const c2 = this.cabV2;
    const c3 = this.cabV3;
    const c4 = this.cabV4;
    const cvx = 0.25 * (c1.vx + c2.vx + c3.vx + c4.vx);
    const cvy = 0.25 * (c1.vy + c2.vy + c3.vy + c4.vy);
    const cvz = 0.25 * (c1.vz + c2.vz + c3.vz + c4.vz);
    this.carForwardSpeedMs = cvx * pose.fx + cvy * pose.fy + cvz * pose.fz;

    this.cabinYawRad = pose.yawRad;
    // True 3D roll angle (-PI..+PI): 0 = upright, +-PI/2 = on side, +-PI = inverted on roof!
    const roll = Math.atan2(pose.ry, pose.uy);
    let dRoll = roll - this.prevRollRad;
    if (dRoll > Math.PI) dRoll -= Math.PI * 2;
    if (dRoll < -Math.PI) dRoll += Math.PI * 2;
    if (this.impactStartTime >= 0) {
      // Signed integral cancels high-frequency frontal wall vibration (+/-2 deg) while accurately tracking true 360°+ barrel rolls!
      this.cumulativeRollRad += dRoll;
    }
    this.prevRollRad = roll;
    this.cabinRollRad = roll;
    this.cabinPitchRad = Math.asin(clamp(pose.fy, -1, 1));
    const absRollDeg = Math.abs(roll) * (180 / Math.PI);
    const cumRollDeg = Math.abs(this.cumulativeRollRad) * (180 / Math.PI);
    const peakRoll = absRollDeg > cumRollDeg ? absRollDeg : cumRollDeg;
    if (peakRoll > this.maxRollDeg) {
      this.maxRollDeg = peakRoll;
    }
  }

  /**
   * Computes exact 3D orthonormal rigid pose (translation + right/up/forward basis)
   * from the 4 structural cabin floor nodes with intrinsic rest rake removed via R = B_live * B_rest^T,
   * guaranteeing EXACT identity pose at rest and ZERO pre-impact snap/deformation!
   */
  public getCabinPose(): RigidPose {
    const out: RigidPose = {
      x: 0, y: 0, z: 0,
      rx: 1, ry: 0, rz: 0,
      ux: 0, uy: 1, uz: 0,
      fx: 0, fy: 0, fz: 1,
      yawRad: 0,
      damage: 0,
    };
    this.updateCabinPoseInPlace(out);
    return out;
  }

  public getAnchorPose(
    restX: number,
    restY: number,
    restZ: number
  ): RigidPose {
    const pC = { x: 0, y: 0, z: 0 };
    const pF = { x: 0, y: 0, z: 0 };
    const pL = { x: 0, y: 0, z: 0 };
    const eps = 0.14;
    this.evaluateDeformedPoint(restX, restY, restZ, pC);
    this.evaluateDeformedPoint(restX, restY, restZ + eps, pF);
    this.evaluateDeformedPoint(restX + eps, restY, restZ, pL);

    let fx = pF.x - pC.x;
    let fy = pF.y - pC.y;
    let fz = pF.z - pC.z;
    const fLen = Math.hypot(fx, fy, fz) || 1;
    fx /= fLen;
    fy /= fLen;
    fz /= fLen;

    let lx = pL.x - pC.x;
    let ly = pL.y - pC.y;
    let lz = pL.z - pC.z;
    const dot = lx * fx + ly * fy + lz * fz;
    lx -= dot * fx;
    ly -= dot * fy;
    lz -= dot * fz;
    const lLen = Math.hypot(lx, ly, lz) || 1;
    lx /= lLen;
    ly /= lLen;
    lz /= lLen;

    const ux = fy * lz - fz * ly;
    const uy = fz * lx - fx * lz;
    const uz = fx * ly - fy * lx;

    return {
      x: pC.x,
      y: pC.y,
      z: pC.z,
      rx: lx,
      ry: ly,
      rz: lz,
      ux,
      uy,
      uz,
      fx,
      fy,
      fz,
      yawRad: Math.atan2(fx, fz),
      damage: this.getLocalDamage(restX, restZ),
    };
  }

  /**
   * Returns local plastic damage intensity [0..1] for realistic metallic crumple micro-wrinkles.
   */
  public getLocalDamage(rx: number, rz: number): number {
    if (this.impactStartTime < 0) return 0;
    const lastIz = JBEAM_Z_STATIONS.length - 1;
    let iz0 = 0;
    if (rz <= JBEAM_Z_STATIONS[lastIz]) {
      iz0 = lastIz - 1;
    } else if (rz < JBEAM_Z_STATIONS[0]) {
      for (let i = 0; i < lastIz; i++) {
        if (rz <= JBEAM_Z_STATIONS[i] && rz >= JBEAM_Z_STATIONS[i + 1]) {
          iz0 = i;
          break;
        }
      }
    }
    const iz1 = iz0 + 1;
    const tz = clamp((JBEAM_Z_STATIONS[iz0] - rz) / Math.max(1e-5, JBEAM_Z_STATIONS[iz0] - JBEAM_Z_STATIONS[iz1]), 0, 1);
    const hw = STATION_HALF_WIDTHS[iz0] + (STATION_HALF_WIDTHS[iz1] - STATION_HALF_WIDTHS[iz0]) * tz;
    const xIdxF = (clamp(rx / Math.max(0.2, hw), -1, 1) + 1) * 2;
    const ix0 = Math.min(3, Math.max(0, Math.floor(xIdxF)));
    const ix1 = ix0 + 1;
    const tx = clamp(xIdxF - ix0, 0, 1);

    const d00 = Math.max(this.getNode(0, iz0, ix0).damage, this.getNode(1, iz0, ix0).damage);
    const d10 = Math.max(this.getNode(0, iz0, ix1).damage, this.getNode(1, iz0, ix1).damage);
    const d01 = Math.max(this.getNode(0, iz1, ix0).damage, this.getNode(1, iz1, ix0).damage);
    const d11 = Math.max(this.getNode(0, iz1, ix1).damage, this.getNode(1, iz1, ix1).damage);
    return this.bilerp(d00, d10, d01, d11, tx, tz);
  }

  private emitScrapeSpark(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    intensity: number
  ): void {
    if (this.pendingSparkEvents.length >= 16) return;
    const minCooldown = intensity >= 0.35 ? 0.008 : 0.014;
    if (this.simTime - this.sparkCooldown < minCooldown) return;
    this.sparkCooldown = this.simTime;
    this.pendingSparkEvents.push({ x, y, z, vx, vy, vz, intensity });
  }

  private collideNodeWithForest(n: PhysicsNode): boolean {
    const contact = testForestBarrierContact(n.x, n.y, n.z);
    if (!contact) return false;
    const nx = contact.normalX;
    const nz = contact.normalZ;
    n.x = contact.hitX;
    n.z = contact.hitZ;
    const vn = n.vx * nx + n.vz * nz;
    if (vn < 0) {
      const carTang = Math.abs(-this.prevWorldCabinVx * nz + this.prevWorldCabinVz * nx);
      n.abrasion = Math.min(1, n.abrasion + Math.min(0.42, Math.abs(vn) * 0.018 + carTang * 0.01));
      if (carTang > 8.5) {
        this.emitScrapeSpark(
          n.x + nx * 0.05,
          n.y,
          n.z + nz * 0.05,
          this.prevWorldCabinVx * 0.45 + nx * 2.6,
          Math.max(1.2, Math.abs(n.vy) + 1.4),
          this.prevWorldCabinVz * 0.45 + nz * 2.6,
          clamp(carTang / 22, 0.4, 1.5)
        );
      }
      n.vx -= 1.12 * vn * nx;
      n.vz -= 1.12 * vn * nz;
      const tx = -nz;
      const tz = nx;
      const vt = n.vx * tx + n.vz * tz;
      n.vx -= vt * 0.16 * tx;
      n.vz -= vt * 0.16 * tz;
      n.vy *= 0.82;
      return true;
    }
    return false;
  }

  private collideNodeWithBarrier(n: PhysicsNode, wallZ: number): boolean {
    if (this.forestMapMode) {
      return this.collideNodeWithForest(n);
    }
    if (
      this.impactType === 'side-mdb' ||
      this.impactType === 'side-impact-low' ||
      this.impactType === 'c2c-headon' ||
      this.impactType === 'c2c-tbone'
    ) {
      return false;
    }
    const offX = this.laneOffsetX;
    if (offX !== 0) {
      n.x -= offX;
      n.prevX -= offX;
      const hit = this.collideNodeWithBarrierLocal(n, wallZ);
      n.x += offX;
      n.prevX += offX;
      return hit;
    }
    return this.collideNodeWithBarrierLocal(n, wallZ);
  }

  private collideNodeWithBarrierLocal(n: PhysicsNode, wallZ: number): boolean {
    if (this.impactType === 'full') {
      const wallHalfW = GRID_MAP_SPEC.wallWidth * 0.5 + 0.15;
      if (
        n.z >= wallZ &&
        n.z <= wallZ + GRID_MAP_SPEC.wallDepth + 0.5 &&
        (!this.isFreeDriveActive || Math.abs(n.x) <= wallHalfW)
      ) {
        n.z = wallZ;
        if (n.vz > 0) {
          const vTang = Math.sqrt(n.vx * n.vx + n.vy * n.vy);
          n.abrasion = Math.min(1, n.abrasion + Math.min(0.38, n.vz * 0.016 + vTang * 0.012));
          const carTangX = Math.abs(this.prevWorldCabinVx);
          if (carTangX > 10.0) {
            this.emitScrapeSpark(n.x, n.y, wallZ - 0.04, this.prevWorldCabinVx * 0.6, Math.max(1.2, Math.abs(n.vy) + 1.5), -n.vz * 0.35, clamp(carTangX / 24, 0.4, 1.5));
          }
          // Heavily inelastic automotive steel-on-concrete impact (minimal rubber bounce!)
          n.vz = -n.vz * 0.02;
          n.vx *= 0.65;
          n.vy *= 0.72;
          return true;
        }
      }
      return false;
    }

    if (this.impactType === 'offset40' || this.impactType === 'small25') {
      const edgeX =
        this.impactType === 'offset40'
          ? BARRIER_SPEC.offset40EdgeX
          : BARRIER_SPEC.small25EdgeX;
      const maxX = this.impactType === 'offset40' ? 4.54 : 3.66;
      const maxDepth = this.impactType === 'offset40' ? 2.08 : 2.04;
      const r = BARRIER_SPEC.cornerRadius;

      // Primary front face strictly within visible barrier box [edgeX + r, maxX] x [wallZ, wallZ + maxDepth]
      if (n.x >= edgeX + r && n.x <= maxX) {
        if (n.z >= wallZ && n.z <= wallZ + maxDepth) {
          n.z = wallZ;
          if (n.vz > 0) {
            const carTangX = Math.abs(this.prevWorldCabinVx);
            n.abrasion = Math.min(1, n.abrasion + Math.min(0.42, n.vz * 0.018));
            if (carTangX > 5.5) {
              this.emitScrapeSpark(n.x, n.y, wallZ - 0.04, -Math.abs(this.prevWorldCabinVx) - 2.4, 2.2, -n.vz * 0.32, clamp((carTangX - 4.0) / 16, 0.35, 1.5));
            }
            n.vz = -n.vz * 0.06;
            n.vx *= 0.72;
            n.vy *= 0.76;
            return true;
          }
        }
        return false;
      }

      // Rounded rigid corner at (edgeX + r, wallZ + r) — causes realistic glancing lateral kick & yaw!
      if (n.z >= wallZ && n.z <= wallZ + maxDepth) {
        if (n.z <= wallZ + r) {
          const cx = edgeX + r;
          const cz = wallZ + r;
          const dx = n.x - cx;
          const dz = n.z - cz;
          const dSq = dx * dx + dz * dz;
          if (dSq < r * r && dSq > 1e-10) {
            const d = Math.sqrt(dSq);
            const nx = dx / d;
            const nz = dz / d;
            n.x = cx + nx * r;
            n.z = cz + nz * r;
            const vn = n.vx * nx + n.vz * nz;
            if (vn < 0) {
              const carTang = Math.abs(-this.prevWorldCabinVx * nz + this.prevWorldCabinVz * nx);
              n.abrasion = Math.min(1, n.abrasion + Math.min(0.45, Math.abs(vn) * 0.024));
              if (carTang > 5.5) {
                this.emitScrapeSpark(n.x, n.y, n.z, nx * 4.5, 2.4, nz * 4.5, clamp((carTang - 4.0) / 16, 0.35, 1.5));
              }
              n.vx -= 1.07 * vn * nx;
              n.vz -= 1.07 * vn * nz;
              n.vy *= 0.80;
              return true;
            }
          }
        } else if (n.x > edgeX) {
          // Side face of rigid offset/small-overlap block (x = edgeX) -> deflects car cleanly to -X!
          n.x = edgeX;
          const carTangZ = Math.abs(this.prevWorldCabinVz);
          if (n.vx > 0 || Math.abs(n.vz) > 4) {
            n.abrasion = Math.min(1, n.abrasion + Math.min(0.32, Math.abs(n.vz) * 0.012));
            if (carTangZ > 5.5) {
              this.emitScrapeSpark(edgeX - 0.03, n.y, n.z, -3.2, 1.6, this.prevWorldCabinVz * 0.3, clamp((carTangZ - 4.0) / 16, 0.3, 1.4));
            }
          }
          if (n.vx > 0) {
            n.vx = -n.vx * 0.12;
            n.vz *= 0.82;
            return true;
          }
        }
      }

      // Rear backstop wall only in isolated single-lane unit tests (open proving ground stays open behind barriers!)
      if (!this.enableWorldObstacles) {
        const backstopZ = wallZ + 4.5;
        if (n.z >= backstopZ) {
          n.z = backstopZ;
          if (n.vz > 0) {
            n.vz = -n.vz * 0.08;
            return true;
          }
        }
      }
      return false;
    }

    if (this.impactType === 'pole') {
      // Rigid center steel pole: vertical cylinder centered at (0, wallZ + poleRadius), padded slightly for sheet-metal thickness
      const poleR = BARRIER_SPEC.poleRadius + 0.045;
      const poleRSq = poleR * poleR;
      const pcx = 0;
      const pcz = wallZ + BARRIER_SPEC.poleRadius;
      let dx = n.x - pcx;
      let dz = n.z - pcz;
      const dSq0 = dx * dx + dz * dz;
      let d = -1;

      // Swept-segment check from (prevX, prevZ) -> (n.x, n.z) so high-speed nodes (130-220 km/h) never skip across the pole
      let hitSwept = false;
      if (dSq0 < poleRSq) {
        d = Math.sqrt(dSq0);
      } else {
        const segX = n.x - n.prevX;
        const segZ = n.z - n.prevZ;
        const segLenSq = segX * segX + segZ * segZ;
        if (segLenSq > 1e-6) {
          const tClosest = clamp(((pcx - n.prevX) * segX + (pcz - n.prevZ) * segZ) / segLenSq, 0, 1);
          const cx = n.prevX + segX * tClosest;
          const cz = n.prevZ + segZ * tClosest;
          const cdx = cx - pcx;
          const cdz = cz - pcz;
          const cdSq = cdx * cdx + cdz * cdz;
          if (cdSq < poleRSq) {
            hitSwept = true;
            dx = cdx;
            dz = cdz;
            d = Math.sqrt(cdSq);
          }
        }
      }

      if (d >= 0 || hitSwept) {
        const safeD = Math.max(1e-4, d);
        let nx = d > 1e-4 ? dx / safeD : n.rx >= 0 ? 0.12 : -0.12;
        let nz = d > 1e-4 ? dz / safeD : -0.99;

        // Anti-pass-through & steel-pocket bite: nodes impacting the front face of the pole crush straight into it
        // rather than glancing sideways like a frictionless billiard ball!
        const isFrontPocket = n.prevZ <= pcz + 0.06 && Math.abs(dx) < poleR * 0.82;
        if (isFrontPocket) {
          nx = clamp(dx / poleR, -0.35, 0.35) * 0.22;
          nz = -0.98;
          const clampedDx = clamp(n.x - pcx, -poleR * 0.96, poleR * 0.96);
          const frontArcZ = pcz - Math.sqrt(Math.max(0, poleRSq - clampedDx * clampedDx));
          n.z = Math.min(n.z, frontArcZ);
        } else {
          if (n.prevZ <= pcz + 0.04 && (nz > -0.25 || n.z > pcz)) {
            nz = Math.min(-0.45, nz);
            nx = clamp(dx / poleR, -0.85, 0.85);
          }
          const len0 = Math.sqrt(nx * nx + nz * nz) || 1;
          n.x = pcx + (nx / len0) * poleR;
          n.z = pcz + (nz / len0) * poleR;
        }

        const len = Math.sqrt(nx * nx + nz * nz) || 1;
        const unx = nx / len;
        const unz = nz / len;

        const vn = n.vx * unx + n.vz * unz;
        if (vn < 0) {
          n.abrasion = Math.min(1, n.abrasion + Math.min(0.45, Math.abs(vn) * 0.022));
          const carTangPole = Math.abs(-this.prevWorldCabinVx * unz + this.prevWorldCabinVz * unx);
          if (carTangPole > 10.0) {
            this.emitScrapeSpark(n.x, n.y, n.z, unx * 4.0, 2.2, unz * 4.0, clamp(carTangPole / 22, 0.4, 1.5));
          }
          // Inelastic steel pole arrest + strong tangential metal bite so chassis pockets & wraps tightly around the pole!
          n.vx -= 1.02 * vn * unx;
          n.vz -= 1.02 * vn * unz;
          const tx = -unz;
          const tz = unx;
          const vt = n.vx * tx + n.vz * tz;
          const biteGrip = isFrontPocket ? 0.78 : 0.35;
          n.vx -= vt * biteGrip * tx;
          n.vz -= vt * biteGrip * tz;
          n.vy *= 0.80;
          return true;
        }
        return true;
      }
      if (!this.enableWorldObstacles) {
        const backstopZ = wallZ + 5.0;
        if (n.z >= backstopZ) {
          n.z = backstopZ;
          if (n.vz > 0) {
            n.vz = -n.vz * 0.14;
            return true;
          }
        }
      }
      return false;
    }

    if (this.impactType === 'ramp') {
      // Asymmetric Corkscrew Rollover Ramp (driver-side +X lifts & twists violently into 360+ deg barrel roll!)
      const spec = OBSTACLE_SPEC.ramp;
      const zStart = wallZ + spec.zStartOffset;
      const zEnd = zStart + spec.length;
      let hit = false;

      if (n.z >= zStart && n.z <= zEnd + 0.12 && n.x >= spec.xMin && n.x <= spec.xMax) {
        const surfY = sampleRampHeight(n.x, n.z, wallZ);
        const clearance = n.zone === 'wheelHub' ? 0.34 : 0.09;
        if (surfY > 0.005 && n.y < surfY + clearance) {
          // Finite-difference surface normal (points up & slightly inward -X on banked ramp)
          const eps = 0.08;
          const hX = sampleRampHeight(clamp(n.x + eps, spec.xMin, spec.xMax), n.z, wallZ);
          const hZ = sampleRampHeight(n.x, clamp(n.z + eps, zStart, zEnd), wallZ);
          const dHdx = (hX - surfY) / eps;
          const dHdz = (hZ - surfY) / eps;
          const nLen = Math.sqrt(dHdx * dHdx + 1 + dHdz * dHdz) || 1;
          const nx = -dHdx / nLen;
          const ny = 1 / nLen;
          const nz = -dHdz / nLen;

          n.y = surfY + clearance;
          const vn = n.vx * nx + n.vy * ny + n.vz * nz;
          if (vn < 0) {
            // Smooth high-speed upward & corkscrew deflection along the banked steel deck
            const bounce = n.zone === 'wheelHub' ? 1.06 : 1.03;
            n.vx -= bounce * vn * nx;
            n.vy -= bounce * vn * ny;
            n.vz -= bounce * vn * nz;
            // Subtle upward ramp kicker on the outer driver-side crest to guarantee dramatic BeamNG barrel-roll height
            if (n.x > 0.2 && n.vz > 6 && n.z > zStart + spec.length * 0.45) {
              n.vy += Math.min(2.6, n.vz * 0.075);
              n.vx -= Math.min(1.6, n.vz * 0.042);
            }
            const slideSpd = Math.sqrt(n.vx * n.vx + n.vz * n.vz);
            if (slideSpd > 5.0 && n.zone !== 'wheelHub') {
              n.abrasion = Math.min(1, n.abrasion + 0.015);
              this.emitScrapeSpark(n.x, surfY + 0.04, n.z, -n.vx * 0.25, 1.8, -n.vz * 0.25, clamp(slideSpd / 25, 0.35, 1.2));
            }
            hit = true;
          }
        }
      }

      // Far backstop wall only in isolated tests (open proving ground has huge landing zone!)
      if (!this.enableWorldObstacles) {
        const backstopZ = wallZ + spec.backstopOffset;
        if (n.z >= backstopZ) {
          n.z = backstopZ;
          if (n.vz > 0) {
            n.vz = -n.vz * 0.14;
            n.vx *= 0.72;
            n.abrasion = Math.min(1, n.abrasion + 0.22);
            hit = true;
          }
        }
      }
      return hit;
    }

    if (this.impactType === 'stunt-jump') {
      const spec = OBSTACLE_SPEC['stunt-jump'];
      const zStart = wallZ + spec.zStartOffset;
      const zEnd = zStart + spec.length;
      let hit = false;
      if (n.z >= zStart && n.z <= zEnd + 0.12 && Math.abs(n.x) <= spec.halfW) {
        const surfY = sampleStuntJumpHeight(n.x, n.z, wallZ);
        const clearance = n.zone === 'wheelHub' ? 0.34 : 0.09;
        if (surfY > 0.005 && n.y < surfY + clearance) {
          const eps = 0.08;
          const hZ = sampleStuntJumpHeight(n.x, clamp(n.z + eps, zStart, zEnd), wallZ);
          const dHdz = (hZ - surfY) / eps;
          const nLen = Math.sqrt(1 + dHdz * dHdz) || 1;
          const ny = 1 / nLen;
          const nz = -dHdz / nLen;
          n.y = surfY + clearance;
          const vn = n.vy * ny + n.vz * nz;
          if (vn < 0) {
            const bounce = n.zone === 'wheelHub' ? 1.04 : 1.02;
            n.vy -= bounce * vn * ny;
            n.vz -= bounce * vn * nz;
            const slideSpd = Math.sqrt(n.vx * n.vx + n.vz * n.vz);
            if (slideSpd > 5.0 && n.zone !== 'wheelHub') {
              n.abrasion = Math.min(1, n.abrasion + 0.012);
              this.emitScrapeSpark(n.x, surfY + 0.04, n.z, 0, 1.5, -n.vz * 0.2, clamp(slideSpd / 28, 0.3, 1.0));
            }
            hit = true;
          }
        }
      }
      if (!this.enableWorldObstacles) {
        const backstopZ = wallZ + spec.backstopOffset;
        if (n.z >= backstopZ) {
          n.z = backstopZ;
          if (n.vz > 0) {
            n.vz = -n.vz * 0.14;
            n.vx *= 0.72;
            hit = true;
          }
        }
      }
      return hit;
    }

    if (this.impactType === 'half-ramp') {
      const spec = OBSTACLE_SPEC['half-ramp'];
      const zStart = wallZ + spec.zStartOffset;
      const zEnd = zStart + spec.length;
      let hit = false;
      if (n.z >= zStart && n.z <= zEnd + 0.12 && n.x >= spec.xMin && n.x <= spec.xMax) {
        const surfY = sampleHalfRampHeight(n.x, n.z, wallZ);
        const clearance = n.zone === 'wheelHub' ? 0.34 : 0.09;
        if (surfY > 0.005 && n.y < surfY + clearance) {
          const eps = 0.08;
          const hZ = sampleHalfRampHeight(n.x, clamp(n.z + eps, zStart, zEnd), wallZ);
          const dHdz = (hZ - surfY) / eps;
          const nLen = Math.sqrt(1 + dHdz * dHdz) || 1;
          const ny = 1 / nLen;
          const nz = -dHdz / nLen;
          n.y = surfY + clearance;
          const vn = n.vy * ny + n.vz * nz;
          if (vn < 0) {
            const bounce = n.zone === 'wheelHub' ? 1.05 : 1.02;
            n.vy -= bounce * vn * ny;
            n.vz -= bounce * vn * nz;
            if (n.vz > 6 && n.z > zStart + spec.length * 0.45) {
              n.vy += Math.min(2.2, n.vz * 0.065);
            }
            hit = true;
          }
        }
      }
      if (!this.enableWorldObstacles) {
        const backstopZ = wallZ + spec.backstopOffset;
        if (n.z >= backstopZ) {
          n.z = backstopZ;
          if (n.vz > 0) {
            n.vz = -n.vz * 0.14;
            n.vx *= 0.72;
            hit = true;
          }
        }
      }
      return hit;
    }

    if (this.impactType === 'bollard') {
      const spec = OBSTACLE_SPEC.bollard;
      let hit = false;
      const posts = spec.posts;
      for (let i = 0; i < posts.length; i++) {
        const post = posts[i];
        const pcx = post.x;
        const pcz = wallZ + post.zOff;
        const r = post.r;
        const dx = n.x - pcx;
        const dz = n.z - pcz;
        const dSq = dx * dx + dz * dz;
        if (dSq < r * r && n.y < spec.height) {
          const d = Math.sqrt(dSq);
          const safeD = Math.max(1e-4, d);
          const unx = d > 1e-4 ? dx / safeD : 0;
          const unz = d > 1e-4 ? dz / safeD : -1;
          n.x = pcx + unx * r;
          n.z = pcz + unz * r;
          const vn = n.vx * unx + n.vz * unz;
          if (vn < 0) {
            n.abrasion = Math.min(1, n.abrasion + Math.min(0.6, Math.abs(vn) * 0.03));
            const vtAbs = Math.abs(-n.vx * unz + n.vz * unx);
            if (vtAbs > 10.0) {
              this.emitScrapeSpark(n.x, n.y, n.z, unx * 4.2, 2.2, unz * 4.2, clamp(vtAbs / 20, 0.4, 1.5));
            }
            n.vx -= 1.12 * vn * unx;
            n.vz -= 1.12 * vn * unz;
            n.vy *= 0.85;
            hit = true;
          }
        }
      }
      if (!this.enableWorldObstacles) {
        const backstopZ = wallZ + spec.backstopOffset;
        if (n.z >= backstopZ) {
          n.z = backstopZ;
          if (n.vz > 0) {
            n.vz = -n.vz * 0.12;
            n.vx *= 0.72;
            hit = true;
          }
        }
      }
      return hit;
    }

    if (this.impactType === 'split-wall') {
      const spec = OBSTACLE_SPEC['split-wall'];
      const zStart = wallZ + spec.zStartOffset;
      const zEnd = zStart + spec.length;
      let hit = false;
      if (n.z >= zStart && n.z <= zEnd && n.y < spec.height) {
        const u = clamp((n.z - zStart) / spec.length, 0, 1);
        const innerX = spec.outerHalfW - u * (spec.outerHalfW - spec.innerGapHalfW);
        if (Math.abs(n.x) >= innerX && Math.abs(n.x) <= innerX + 0.72) {
          const sideSign = n.x >= 0 ? 1 : -1;
          // Inward-pointing wall normal of the V-funnel steel jaws
          const slopeX = spec.outerHalfW - spec.innerGapHalfW;
          const slopeZ = spec.length;
          const nLen = Math.sqrt(slopeZ * slopeZ + slopeX * slopeX) || 1;
          const unx = (-sideSign * slopeZ) / nLen;
          const unz = -slopeX / nLen;
          n.x = sideSign * (innerX - 0.015);
          const vn = n.vx * unx + n.vz * unz;
          if (vn < 0) {
            n.abrasion = Math.min(1, n.abrasion + Math.min(0.65, Math.abs(vn) * 0.032));
            const vtAbs = Math.abs(-n.vx * unz + n.vz * unx);
            if (vtAbs > 10.0) {
              this.emitScrapeSpark(n.x, n.y, n.z, unx * 4.5, 2.2, unz * 4.5, clamp(vtAbs / 20, 0.45, 1.6));
            }
            n.vx -= 1.08 * vn * unx;
            n.vz -= 1.08 * vn * unz;
            hit = true;
          }
        }
      }
      if (!this.enableWorldObstacles) {
        const backstopZ = wallZ + spec.backstopOffset;
        if (n.z >= backstopZ) {
          n.z = backstopZ;
          if (n.vz > 0) {
            n.vz = -n.vz * 0.12;
            n.vx *= 0.72;
            hit = true;
          }
        }
      }
      return hit;
    }

    if (this.impactType === 'mega-ramp') {
      const spec = OBSTACLE_SPEC['mega-ramp'];
      const zStart = wallZ + spec.zStartOffset;
      const zEnd = zStart + spec.length;
      let hit = false;
      if (n.z >= zStart && n.z <= zEnd + 0.12 && Math.abs(n.x) <= spec.halfW) {
        const surfY = sampleMegaRampHeight(n.x, n.z, wallZ);
        const clearance = n.zone === 'wheelHub' ? 0.34 : 0.09;
        if (surfY > 0.005 && n.y < surfY + clearance) {
          const eps = 0.08;
          const hZ = sampleMegaRampHeight(n.x, clamp(n.z + eps, zStart, zEnd), wallZ);
          const dHdz = (hZ - surfY) / eps;
          const nLen = Math.sqrt(1 + dHdz * dHdz) || 1;
          const ny = 1 / nLen;
          const nz = -dHdz / nLen;
          n.y = surfY + clearance;
          const vn = n.vy * ny + n.vz * nz;
          if (vn < 0) {
            const bounce = n.zone === 'wheelHub' ? 1.04 : 1.02;
            n.vy -= bounce * vn * ny;
            n.vz -= bounce * vn * nz;
            hit = true;
          }
        }
      }
      if (!this.enableWorldObstacles) {
        const backstopZ = wallZ + spec.backstopOffset;
        if (n.z >= backstopZ) {
          n.z = backstopZ;
          if (n.vz > 0) {
            n.vz = -n.vz * 0.14;
            n.vx *= 0.72;
            hit = true;
          }
        }
      }
      return hit;
    }

    if (this.impactType === 'double-wedge') {
      let hit = false;
      const surfY = sampleDoubleWedgeHeight(n.x, n.z, wallZ);
      const clearance = n.zone === 'wheelHub' ? 0.34 : 0.09;
      if (surfY > 0.005 && n.y < surfY + clearance) {
        const eps = 0.08;
        const hZ = sampleDoubleWedgeHeight(n.x, n.z + eps, wallZ);
        const dHdz = Math.max(0, (hZ - surfY) / eps);
        const nLen = Math.sqrt(1 + dHdz * dHdz) || 1;
        const ny = 1 / nLen;
        const nz = -dHdz / nLen;
        n.y = surfY + clearance;
        const vn = n.vy * ny + n.vz * nz;
        if (vn < 0) {
          const bounce = n.zone === 'wheelHub' ? 1.05 : 1.02;
          n.vy -= bounce * vn * ny;
          n.vz -= bounce * vn * nz;
          if (n.vz > 6) {
            n.vy += Math.min(2.0, n.vz * 0.055);
          }
          hit = true;
        }
      }
      if (!this.enableWorldObstacles) {
        const backstopZ = wallZ + OBSTACLE_SPEC['double-wedge'].backstopOffset;
        if (n.z >= backstopZ) {
          n.z = backstopZ;
          if (n.vz > 0) {
            n.vz = -n.vz * 0.14;
            n.vx *= 0.72;
            hit = true;
          }
        }
      }
      return hit;
    }

    if (this.impactType === 'narrow-gate') {
      const spec = OBSTACLE_SPEC['narrow-gate'];
      const zStart = wallZ + spec.zStartOffset;
      const zEnd = zStart + spec.depth;
      let hit = false;
      if (n.z >= zStart && n.z <= zEnd && n.y < spec.height && Math.abs(n.x) >= spec.gapHalfW && Math.abs(n.x) <= spec.outerHalfW + 0.08) {
        const sideSign = n.x >= 0 ? 1 : -1;
        const distFront = n.z - zStart;
        const distSide = Math.abs(n.x) - spec.gapHalfW;
        if (distFront < distSide && n.prevZ < zStart + 0.08) {
          n.z = zStart;
          if (n.vz > 0) {
            const vTang = Math.sqrt(n.vx * n.vx + n.vy * n.vy);
            n.abrasion = Math.min(1, n.abrasion + Math.min(0.6, n.vz * 0.03));
            if (vTang > 10.0) {
              this.emitScrapeSpark(n.x, n.y, n.z, sideSign * 2.0, 2.2, -3.5, clamp(vTang / 22, 0.4, 1.5));
            }
            n.vz = -n.vz * 0.16;
            hit = true;
          }
        } else {
          n.x = sideSign * (spec.gapHalfW - 0.01);
          const vn = n.vx * -sideSign;
          if (vn < 0) {
            n.abrasion = Math.min(1, n.abrasion + Math.min(0.55, Math.abs(vn) * 0.03));
            if (Math.abs(n.vz) > 10.0) {
              this.emitScrapeSpark(n.x, n.y, n.z, -sideSign * 3.8, 1.8, -n.vz * 0.2, clamp(Math.abs(n.vz) / 22, 0.35, 1.4));
            }
            n.vx = -sideSign * Math.abs(vn) * 0.25;
            n.vz *= 0.88;
            hit = true;
          }
        }
      }
      if (!this.enableWorldObstacles) {
        const backstopZ = wallZ + spec.backstopOffset;
        if (n.z >= backstopZ) {
          n.z = backstopZ;
          if (n.vz > 0) {
            n.vz = -n.vz * 0.12;
            n.vx *= 0.72;
            hit = true;
          }
        }
      }
      return hit;
    }

    if (this.impactType === 'step-drop') {
      const spec = OBSTACLE_SPEC['step-drop'];
      let hit = false;
      if (Math.abs(n.x) <= spec.halfW) {
        const clearance = n.zone === 'wheelHub' ? 0.34 : 0.08;
        const steps = spec.steps;
        for (let i = 0; i < steps.length; i++) {
          const st = steps[i];
          const z0 = wallZ + spec.zStartOffset + st.zOff;
          const z1 = z0 + st.length;
          if (n.z >= z0 && n.z <= z1 && n.y < st.height + clearance) {
            if (n.prevZ < z0 + 0.08 && n.y < st.height - 0.10) {
              n.z = z0;
              if (n.vz > 0) {
                const vTang = Math.sqrt(n.vx * n.vx + n.vy * n.vy);
                n.vz = -n.vz * 0.18;
                n.abrasion = Math.min(1, n.abrasion + 0.25);
                if (vTang > 10.0) {
                  this.emitScrapeSpark(n.x, n.y, n.z, 0, 2.0, -3.0, clamp(vTang / 22, 0.35, 1.3));
                }
                hit = true;
              }
            } else {
              n.y = st.height + clearance;
              if (n.vy < 0) {
                n.vy = -n.vy * 0.12;
                hit = true;
              }
            }
          }
        }
      }
      if (!this.enableWorldObstacles) {
        const backstopZ = wallZ + spec.backstopOffset;
        if (n.z >= backstopZ) {
          n.z = backstopZ;
          if (n.vz > 0) {
            n.vz = -n.vz * 0.12;
            n.vx *= 0.72;
            hit = true;
          }
        }
      }
      return hit;
    }

    if (this.impactType === 'pillars') {
      // 3 Staggered Reinforced Concrete Pillars for multi-impact ricochet & panel tearing!
      const spec = OBSTACLE_SPEC.pillars;
      let hit = false;
      const cyls = spec.cylinders;
      for (let i = 0; i < cyls.length; i++) {
        const cyl = cyls[i];
        const pcx = cyl.x;
        const pcz = wallZ + cyl.zOff;
        const r = cyl.r;
        const dx = n.x - pcx;
        const dz = n.z - pcz;
        const dSq = dx * dx + dz * dz;
        if (dSq < r * r && n.y < spec.height) {
          const d = Math.sqrt(dSq);
          const safeD = Math.max(1e-4, d);
          const unx = d > 1e-4 ? dx / safeD : n.rx >= pcx ? 0.5 : -0.5;
          const unz = d > 1e-4 ? dz / safeD : -0.866;
          n.x = pcx + unx * r;
          n.z = pcz + unz * r;
          const vn = n.vx * unx + n.vz * unz;
          if (vn < 0) {
            n.abrasion = Math.min(1, n.abrasion + Math.min(0.55, Math.abs(vn) * 0.026));
            const vtAbs = Math.abs(-n.vx * unz + n.vz * unx);
            if (vtAbs > 10.0) {
              this.emitScrapeSpark(n.x, n.y, n.z, unx * 4.5, 2.5, unz * 4.5, clamp(vtAbs / 20, 0.45, 1.6));
            }
            n.vx -= 1.09 * vn * unx;
            n.vz -= 1.09 * vn * unz;
            n.vy *= 0.82;
            hit = true;
          }
        }
      }
      const backstopZ = wallZ + spec.backstopOffset;
      if (n.z >= backstopZ) {
        n.z = backstopZ;
        if (n.vz > 0) {
          n.vz = -n.vz * 0.12;
          n.vx *= 0.72;
          hit = true;
        }
      }
      return hit;
    }

    if (this.impactType === 'wedge') {
      // Heavy BeamNG Steel Wedge Plow: strictly vertical angled steel faces slice, crush & deflect the car horizontally along the tarmac!
      const spec = OBSTACLE_SPEC.wedge;
      const zStart = wallZ + spec.zStartOffset;
      const zEnd = zStart + spec.length;
      let hit = false;

      if (n.z >= zStart - 0.06 && n.z <= zEnd + 0.08 && n.y < spec.height + 0.12) {
        const u = clamp((n.z - zStart) / spec.length, 0, 1);
        const halfWidthAtZ = 0.08 + u * spec.halfW;
        const dx = n.x - spec.tipX;
        if (Math.abs(dx) < halfWidthAtZ) {
          // Purely horizontal outward cheek normal (zero artificial upward ski-jump lift!)
          const sideSign = dx >= 0 ? 1 : -1;
          const slope = spec.halfW / spec.length;
          const nLen = Math.sqrt(1 + slope * slope);
          const nx = (sideSign * 1.0) / nLen;
          const nz = -slope / nLen;

          const pen = (halfWidthAtZ - Math.abs(dx)) / nLen + 0.008;
          n.x += nx * pen;
          n.z += nz * pen;

          const vn = n.vx * nx + n.vz * nz;
          if (vn < 0) {
            const bounce = n.zone === 'wheelHub' ? 1.07 : 1.03;
            n.vx -= bounce * vn * nx;
            n.vz -= bounce * vn * nz;
            // Keep sliced vehicle realistically grounded instead of launching skyward
            n.vy *= 0.72;
            if (n.vy > 1.6) n.vy = 1.6;

            if (n.zone === 'wheelHub') {
              n.damage = Math.min(1, n.damage + 0.34);
            }
            n.abrasion = Math.min(1, n.abrasion + Math.min(0.55, Math.abs(vn) * 0.026));
            const vtAbs = Math.abs(-n.vx * nz + n.vz * nx);
            if (vtAbs > 10.0) {
              this.emitScrapeSpark(
                n.x,
                Math.max(0.14, n.y),
                n.z,
                nx * 5.2,
                2.2,
                nz * 3.8,
                clamp(vtAbs / 20, 0.45, 1.7)
              );
            }
            hit = true;
          }
        }
      }

      const backstopZ = wallZ + spec.backstopOffset;
      if (n.z >= backstopZ) {
        n.z = backstopZ;
        if (n.vz > 0) {
          n.vz = -n.vz * 0.12;
          n.vx *= 0.72;
          hit = true;
        }
      }
      return hit;
    }

    if (this.impactType === 'bumps') {
      // 4 Staggered Concrete Axle-Breaker Ridges (slams suspension corners out-of-phase!)
      const spec = OBSTACLE_SPEC.bumps;
      let hit = false;
      const ridges = spec.ridges;
      for (let i = 0; i < ridges.length; i++) {
        const ridge = ridges[i];
        const zCenter = wallZ + ridge.zOff;
        const dz = n.z - zCenter;
        if (n.x >= ridge.xMin && n.x <= ridge.xMax && Math.abs(dz) <= ridge.halfD) {
          const u = dz / ridge.halfD; // -1..+1
          const surfY = ridge.height * Math.max(0, 1 - u * u);
          const clearance = n.zone === 'wheelHub' ? 0.33 : 0.06;
          if (surfY > 0.01 && n.y < surfY + clearance) {
            // Analytic derivative of parabola h*(1 - (dz/halfD)^2): dY/dZ = -2*h*dz / halfD^2
            const dYdZ = (-2 * ridge.height * dz) / (ridge.halfD * ridge.halfD);
            const nLen = Math.sqrt(1 + dYdZ * dYdZ);
            const ny = 1 / nLen;
            const nz = -dYdZ / nLen;

            n.y = surfY + clearance;
            const vn = n.vy * ny + n.vz * nz;
            if (vn < 0) {
              const bounce = n.zone === 'wheelHub' ? 1.18 : 1.06;
              n.vy -= bounce * vn * ny;
              n.vz -= bounce * vn * nz;
              if (n.zone === 'wheelHub') {
                n.damage = Math.min(1, n.damage + 0.38);
                n.vy += Math.min(5.4, Math.abs(vn) * 0.28);
              }
              n.abrasion = Math.min(1, n.abrasion + Math.min(0.35, Math.abs(vn) * 0.02));
              const slideSpd = Math.sqrt(n.vx * n.vx + n.vz * n.vz);
              if (slideSpd > 10.0 && n.zone !== 'wheelHub') {
                this.emitScrapeSpark(
                  n.x,
                  surfY + 0.04,
                  n.z,
                  (n.rx >= 0 ? 1 : -1) * 2.0,
                  2.6,
                  -3.2,
                  clamp(slideSpd / 24, 0.4, 1.5)
                );
              }
              hit = true;
            }
          }
        }
      }
      const backstopZ = wallZ + spec.backstopOffset;
      if (n.z >= backstopZ) {
        n.z = backstopZ;
        if (n.vz > 0) {
          n.vz = -n.vz * 0.12;
          n.vx *= 0.72;
          hit = true;
        }
      }
      return hit;
    }

    if (this.impactType === 'offset40-low') {
      // Hugo 2027-01-01 reference image: a yellow wheeled MPDB-style
      // trolley, not a fixed block. True 40% overlap for the GT
      // reference car; only nodes at/below the 0.62 m face engage,
      // so the hood passes over. Contact crushes the honeycomb and
      // transfers momentum into the 1,400 kg trolley, which rolls
      // backward on its wheels with rolling resistance.
      const trolley = this.offsetLowTrolley;
      const edgeX = OFFSET40_LOW_TROLLEY.edgeX;
      const maxX = edgeX + OFFSET40_LOW_TROLLEY.widthM;
      const topY = OFFSET40_LOW_TROLLEY.faceYMax + 0.02;
      const r = BARRIER_SPEC.cornerRadius;
      const frontZ = wallZ + trolley.offsetZ;
      const rearZ = frontZ + OFFSET40_LOW_TROLLEY.lengthM;
      if (n.y > topY) return false;
      if (n.x >= edgeX + r && n.x <= maxX) {
        const faceZ = frontZ + 0.12 + trolley.crushM;
        if (n.z >= frontZ && n.z <= rearZ) {
          if (n.z > faceZ) n.z = faceZ + (n.z - faceZ) * 0.15;
          const relVz = n.vz - trolley.velocityZ;
          if (relVz > 0) {
            n.abrasion = Math.min(1, n.abrasion + Math.min(0.42, relVz * 0.018));
            // Per-node impulse is deliberately small: dozens of
            // nodes contact over many substeps. The cap keeps the
            // trolley heavy and prevents a catapult launch.
            trolley.velocityZ = Math.min(
              7.5,
              trolley.velocityZ + relVz * 0.0016
            );
            trolley.peakVelocityZ = Math.max(trolley.peakVelocityZ, trolley.velocityZ);
            trolley.crushM = Math.min(
              0.38,
              trolley.crushM + Math.min(0.0036, relVz * 0.00011)
            );
            trolley.frameBendRad = Math.min(0.035, trolley.crushM * 0.07);
            n.vz = trolley.velocityZ * 0.92 - relVz * 0.025;
            n.vx *= 0.72;
            n.vy *= 0.76;
            return true;
          }
        }
        return false;
      }
      if (n.z >= frontZ && n.z <= rearZ) {
        if (n.z <= frontZ + r) {
          const cx = edgeX + r;
          const cz = frontZ + r;
          const dx = n.x - cx;
          const dz = n.z - cz;
          const dSq = dx * dx + dz * dz;
          if (dSq < r * r && dSq > 1e-10) {
            const d = Math.sqrt(dSq);
            const nx = dx / d;
            const nz = dz / d;
            n.x = cx + nx * r;
            n.z = cz + nz * r;
            const relVz = n.vz - trolley.velocityZ;
            const vn = n.vx * nx + relVz * nz;
            if (vn < 0) {
              n.abrasion = Math.min(1, n.abrasion + Math.min(0.45, Math.abs(vn) * 0.024));
              trolley.velocityZ = Math.min(
                7.5,
                trolley.velocityZ + Math.max(0, relVz) * 0.0009
              );
              trolley.peakVelocityZ = Math.max(trolley.peakVelocityZ, trolley.velocityZ);
              n.vx -= 1.07 * vn * nx;
              n.vz -= 1.07 * vn * nz;
              n.vy *= 0.8;
              return true;
            }
          }
        } else if (n.x > edgeX) {
          n.x = edgeX;
          if (n.vx > 0) {
            n.vx = -n.vx * 0.12;
            n.vz *= 0.82;
            return true;
          }
        }
      }
      return false;
    }

    if (this.impactType === 'offset40-low-wall') {
      // Hugo 2027-01-01 (21h15): FIXED low offset wall — same true
      // 40% overlap and 0.10-0.62 m honeycomb face as the wheeled
      // trolley, but concrete behind it: the face crushes in place
      // and the wall never recoils (no wheels). Hood passes over.
      const wall = this.offsetLowWall;
      const edgeX = OFFSET40_LOW_WALL.edgeX;
      const maxX = edgeX + OFFSET40_LOW_WALL.faceWidthM;
      const blockLeftX =
        edgeX + OFFSET40_LOW_WALL.faceWidthM / 2 - OFFSET40_LOW_WALL.blockWidthM / 2;
      const blockRightX =
        edgeX + OFFSET40_LOW_WALL.faceWidthM / 2 + OFFSET40_LOW_WALL.blockWidthM / 2;
      const blockFrontZ = wallZ + OFFSET40_LOW_WALL.faceDepthM;
      const rearZ = blockFrontZ + OFFSET40_LOW_WALL.blockDepthM;
      const topY = OFFSET40_LOW_WALL.faceYMax + 0.02;
      const r = BARRIER_SPEC.cornerRadius;
      if (n.y > topY) return false;
      if (n.x >= edgeX + r && n.x <= maxX) {
        const faceZ = wallZ + 0.18 + wall.crushM;
        if (n.z >= wallZ && n.z <= rearZ) {
          if (n.z > faceZ) n.z = faceZ + (n.z - faceZ) * 0.15;
          if (n.vz > 0) {
            n.abrasion = Math.min(1, n.abrasion + Math.min(0.42, n.vz * 0.018));
            wall.crushM = Math.min(
              0.38,
              wall.crushM + Math.min(0.005, n.vz * 0.00016)
            );
            n.vz = -n.vz * 0.025;
            n.vx *= 0.72;
            n.vy *= 0.76;
            return true;
          }
        }
        return false;
      }
      if (n.z >= wallZ && n.z <= rearZ) {
        if (n.z <= wallZ + r && n.x < edgeX + r) {
          // Rounded driver-side corner, same glancing kick as the
          // trolley / rigid offset barriers.
          const cx = edgeX + r;
          const cz = wallZ + r;
          const dx = n.x - cx;
          const dz = n.z - cz;
          const dSq = dx * dx + dz * dz;
          if (dSq < r * r && dSq > 1e-10) {
            const d = Math.sqrt(dSq);
            const nx = dx / d;
            const nz = dz / d;
            n.x = cx + nx * r;
            n.z = cz + nz * r;
            const vn = n.vx * nx + n.vz * nz;
            if (vn < 0) {
              n.abrasion = Math.min(1, n.abrasion + Math.min(0.45, Math.abs(vn) * 0.024));
              n.vx -= 1.07 * vn * nx;
              n.vz -= 1.07 * vn * nz;
              n.vy *= 0.8;
              return true;
            }
          }
        } else if (n.x > edgeX && n.x < maxX) {
          // Side face of the honeycomb/block (car yawed into it).
          n.x = edgeX;
          if (n.vx > 0) {
            n.vx = -n.vx * 0.12;
            n.vz *= 0.82;
            return true;
          }
        } else if (
          n.x >= blockLeftX &&
          n.x <= blockRightX &&
          n.z >= blockFrontZ
        ) {
          // Concrete front beside the honeycomb face: rigid, the
          // nose cannot pass through the block cheeks.
          n.z = blockFrontZ;
          if (n.vz > 0) {
            n.abrasion = Math.min(1, n.abrasion + Math.min(0.42, n.vz * 0.018));
            n.vz = -n.vz * 0.04;
            n.vx *= 0.7;
            n.vy *= 0.76;
            return true;
          }
        }
      }
      return false;
    }

    if (isCrashExtensionType(this.impactType)) {
      // West crash extension: spec-driven OBB/cylinder primitives.
      // Rigid (softness 0) = full positional projection + inelastic
      // normal kill, like the existing barriers. Soft primitives get
      // partial push-out ((1-softness)^2), a penetration spring and a
      // scaled normal kill, so honeycomb/parked-car/barrels give and
      // foam blocks can be plowed through without a catapult.
      const spec = CRASH_EXTENSION_SPEC[this.impactType];
      let hit = false;
      for (const p of spec.primitives) {
        if (n.y < p.yMin - 0.02 || n.y > p.yMax + 0.02) continue;
        const lz = n.z - wallZ;
        let pen = 0;
        let unx = 0;
        let unz = -1;
        if (p.shape === 'cylinder') {
          const dx = n.x - p.cx;
          const dz = lz - p.czOff;
          const d = Math.hypot(dx, dz);
          if (d >= p.halfW) continue;
          pen = p.halfW - d;
          const safeD = Math.max(1e-4, d);
          unx = d > 1e-4 ? dx / safeD : 0;
          unz = d > 1e-4 ? dz / safeD : -1;
        } else {
          const local = crashPrimitiveLocal(p, n.x, lz);
          if (Math.abs(local.lx) >= p.halfW || Math.abs(local.lz) >= p.halfD) continue;
          const penX = p.halfW - Math.abs(local.lx);
          const penZ = p.halfD - Math.abs(local.lz);
          // Prefer the face the node came from: a node that was in
          // front of the box last substep resolves on the front face
          // even if a side face is geometrically nearer (thin rail
          // and angled corner keep their scrape/deflect normals).
          const prevLocal = crashPrimitiveLocal(p, n.prevX, n.prevZ - wallZ);
          const fromFront = prevLocal.lz <= -p.halfD + 0.02;
          const fromSide = Math.abs(prevLocal.lx) >= p.halfW - 0.02;
          let lnx = 0;
          let lnz = 0;
          if (fromFront && !fromSide) {
            pen = penZ;
            lnz = -1;
          } else if (fromSide && !fromFront) {
            pen = penX;
            lnx = local.lx >= 0 ? 1 : -1;
          } else if (penX < penZ) {
            pen = penX;
            lnx = local.lx >= 0 ? 1 : -1;
          } else {
            pen = penZ;
            lnz = local.lz >= 0 ? 1 : -1;
          }
          const a = ((p.angleDeg ?? 0) * Math.PI) / 180;
          const cos = Math.cos(a);
          const sin = Math.sin(a);
          unx = cos * lnx + sin * lnz;
          unz = -sin * lnx + cos * lnz;
        }
        if (pen <= 0) continue;
        const give = 1 - p.softness;
        const pushFactor = give * give;
        n.x += unx * pen * pushFactor;
        n.z += unz * pen * pushFactor;
        const vn = n.vx * unx + n.vz * unz;
        if (vn < 0) {
          n.abrasion = Math.min(1, n.abrasion + Math.min(0.5, Math.abs(vn) * 0.024));
          const vtAbs = Math.abs(-n.vx * unz + n.vz * unx);
          if (vtAbs > 9.0 && p.softness < 0.6) {
            this.emitScrapeSpark(
              n.x, Math.max(0.14, n.y), n.z,
              unx * 4.2, 2.2, unz * 4.2,
              clamp(vtAbs / 21, 0.35, 1.5)
            );
          }
          // Normal response: rigid kills + slight rebound; soft kills
          // in proportion to push-out and adds a penetration spring.
          const kill = 1.04 * pushFactor + 0.08 * (1 - pushFactor) * give;
          n.vx -= kill * vn * unx;
          n.vz -= kill * vn * unz;
          const spring = pen * give * give * 0.35;
          n.vx += unx * spring;
          n.vz += unz * spring;
          // Tangential scrape friction per substep: guardrail keeps
          // sliding (long scrape), frontal faces bite harder.
          const tx = -unz;
          const tz = unx;
          const vt = n.vx * tx + n.vz * tz;
          const friction = p.style === 'guardrail' ? 0.004 : 0.02 * give + 0.004;
          n.vx -= vt * friction * tx;
          n.vz -= vt * friction * tz;
          n.vy *= 0.85;
          hit = true;
        } else if (p.softness > 0.6) {
          // Deep inside foam: drag even when not heading inward, so
          // the wall actually slows the plow-through.
          n.vx *= 0.99985;
          n.vz *= 0.99985;
          hit = true;
        }
      }
      if (!this.enableWorldObstacles) {
        const backstopZ = wallZ + spec.backstopOffset;
        if (n.z >= backstopZ) {
          n.z = backstopZ;
          if (n.vz > 0) {
            n.vz = -n.vz * 0.12;
            n.vx *= 0.72;
            hit = true;
          }
        }
      }
      return hit;
    }

    // 'blocks' — 3 Stepped Beveled Reinforced Concrete Suspension/Axle-Breaker Blocks!
    const spec = OBSTACLE_SPEC.blocks;
    let hit = false;
    const items = spec.items;
    for (let i = 0; i < items.length; i++) {
      const blk = items[i];
      const zCenter = wallZ + blk.zOff;
      const xMin = blk.x - blk.halfW;
      const xMax = blk.x + blk.halfW;
      const zMin = zCenter - blk.halfD;
      const zMax = zCenter + blk.halfD;
      const topY = blk.height;
      const clearance = n.zone === 'wheelHub' ? 0.33 : 0.06;

      if (n.x >= xMin && n.x <= xMax && n.z >= zMin - 0.08 && n.z <= zMax + 0.08 && n.y < topY + clearance) {
        const distFromFront = n.z - zMin;
        if (distFromFront < blk.bevel && n.y < topY + clearance * 0.65) {
          // Leading beveled impact face: delivers violent longitudinal + upward shock straight into wheel hubs & wishbones!
          const bevelT = clamp(distFromFront / Math.max(0.05, blk.bevel), 0, 1);
          const bevelY = bevelT * topY + clearance * 0.65;
          if (n.y < bevelY) {
            const nx = 0;
            const ny = 0.68;
            const nz = -0.73;
            const vn = n.vx * nx + n.vy * ny + n.vz * nz;
            n.y = bevelY;
            if (vn < 0) {
              const bounce = n.zone === 'wheelHub' ? 1.14 : 1.05;
              n.vy -= bounce * vn * ny;
              n.vz -= bounce * vn * nz;
              n.vx *= 0.86;
              // Violent extra hub kick on wheel nodes to bend/snap lower control arms & struts cleanly!
              if (n.zone === 'wheelHub') {
                n.damage = Math.min(1, n.damage + 0.42);
                n.vy += Math.min(5.2, Math.abs(vn) * 0.24);
                n.vz -= Math.min(6.5, Math.abs(vn) * 0.30);
              }
              n.abrasion = Math.min(1, n.abrasion + Math.min(0.45, Math.abs(vn) * 0.022));
              if (Math.abs(n.vx) > 10.0) {
                this.emitScrapeSpark(n.x, Math.max(0.12, n.y - 0.1), n.z, (n.rx >= 0 ? 1 : -1) * 2.5, 3.2, -4.0, clamp(Math.abs(n.vx) / 20, 0.45, 1.6));
              }
              hit = true;
            }
          }
        } else {
          // Top face of concrete block: scrapes undercarriage & kicks chassis airborne
          n.y = topY + clearance;
          if (n.vy < 0) {
            n.vy = -n.vy * 0.18;
          }
          const slideSpd = Math.sqrt(n.vx * n.vx + n.vz * n.vz);
          if (slideSpd > 10.0 && n.zone !== 'wheelHub') {
            n.abrasion = Math.min(1, n.abrasion + 0.018);
            this.emitScrapeSpark(n.x, topY + 0.03, n.z, (n.rx >= 0 ? 1 : -1) * 1.8, 1.5, -n.vz * 0.25, clamp(slideSpd / 24, 0.35, 1.3));
          }
          n.vx *= 0.94;
          n.vz *= 0.94;
          hit = true;
        }
      }
    }
    const backstopZ = wallZ + spec.backstopOffset;
    if (n.z >= backstopZ) {
      n.z = backstopZ;
      if (n.vz > 0) {
        n.vz = -n.vz * 0.12;
        n.vx *= 0.72;
        hit = true;
      }
    }
    return hit;
  }

  public step(dt: number): void {
    if (this.phase === 'idle') return;
    if (this.phase === 'settled') {
      if (this.externalInteractionActive) {
        // Grabber/object is holding the wreck: run the live solver below.
        this.phase = 'impact';
        this.settledCalmTime = 0;
      } else {
      // The wreck can settle while the barrier trolley is still
      // rolling away; keep its wheels/friction alive independently.
      if (this.impactType === 'offset40-low') {
        this.stepOffsetLowTrolley(Math.min(0.05, Math.max(0.0001, dt)));
      }
      // Allow realistic free-revving of S58 engine if car is immobilized (e.g. both rear drive wheels snapped off)
      if (this.engineFireIntensity < 0.35) {
        const targetRpm =
          820 + Math.max(this.drivingControls.throttle, this.drivingControls.brake) * 4800;
        this.driveRpm += (targetRpm - this.driveRpm) * Math.min(1, dt * 8);
      }
      return;
      }
    }
    const clampedDt = Math.min(this.phase === 'driving' ? 0.066 : 0.05, Math.max(0.0001, dt));
    const wallZ = GRID_MAP_SPEC.wallFrontZ;
    const targetMs = this.targetSpeedKmh / 3.6;

    const obstacleEntryZ = isCrashExtensionType(this.impactType)
      ? wallZ + crashExtensionEntryOffset(this.impactType)
      : this.impactType === 'ramp'
        ? wallZ + OBSTACLE_SPEC.ramp.zStartOffset
        : this.impactType === 'stunt-jump'
          ? wallZ + OBSTACLE_SPEC['stunt-jump'].zStartOffset
          : this.impactType === 'half-ramp'
            ? wallZ + OBSTACLE_SPEC['half-ramp'].zStartOffset
            : this.impactType === 'mega-ramp'
              ? wallZ + OBSTACLE_SPEC['mega-ramp'].zStartOffset
              : this.impactType === 'double-wedge'
                ? wallZ + OBSTACLE_SPEC['double-wedge'].kickers[0].zStartOff
                : this.impactType === 'narrow-gate'
                  ? wallZ + OBSTACLE_SPEC['narrow-gate'].zStartOffset
                  : this.impactType === 'step-drop'
                    ? wallZ + OBSTACLE_SPEC['step-drop'].zStartOffset
                    : this.impactType === 'wedge'
                      ? wallZ + OBSTACLE_SPEC.wedge.zStartOffset
                      : this.impactType === 'split-wall'
                        ? wallZ + OBSTACLE_SPEC['split-wall'].zStartOffset
                        : this.impactType === 'bollard'
                          ? wallZ + OBSTACLE_SPEC.bollard.posts[0].zOff - OBSTACLE_SPEC.bollard.posts[0].r
                          : this.impactType === 'bumps'
                            ? wallZ + OBSTACLE_SPEC.bumps.ridges[0].zOff - OBSTACLE_SPEC.bumps.ridges[0].halfD
                            : this.impactType === 'blocks'
                              ? wallZ + OBSTACLE_SPEC.blocks.items[0].zOff - OBSTACLE_SPEC.blocks.items[0].halfD
                              : wallZ;

    // 0. BeamNG Free-Drive Mode (interactive WASD/ZQSD steering + instant 1000Hz impact handoff)
    if (this.phase === 'driving') {
      // Swept free-drive handoff: at 200+ km/h one render frame travels
      // >1 m, so detecting the obstacle only after the full frame spawned
      // the soft body already buried inside the block; the contact
      // projection then catapulted nodes and stretched panels into sheets.
      // Advance in <=10 cm slices and test for contact after each slice.
      const driveSpeedMs = Math.hypot(this.driveVx, this.driveVz);
      const chunks = this.enableWorldObstacles
        ? Math.max(1, Math.min(32, Math.ceil((driveSpeedMs * clampedDt) / 0.1)))
        : 1;
      const chunkDt = clampedDt / chunks;
      let enteredImpact = false;
      for (let c = 0; c < chunks; c++) {
        if (this.stepFreeDrive(chunkDt, wallZ)) {
          enteredImpact = true;
          break;
        }
      }
      if (!enteredImpact) return;
    }

    // 0B. Side trolley pre-impact approach: guided straight run at
    // the chosen speed from the spawn gap (side-mdb arena, or the
    // Side Impact Low lane), free physics from first contact.
    if (
      (this.impactType === 'side-mdb' || this.impactType === 'side-impact-low') &&
      (this.phase === 'accelerating' || this.phase === 'cruising')
    ) {
      const trolley =
        this.impactType === 'side-impact-low' ? this.sideLowTrolley : this.mdb;
      const carCentreX =
        this.impactType === 'side-impact-low' ? this.laneOffsetX : 0;
      const mdbFaceX = trolley.x - trolley.halfX;
      const distToSide = mdbFaceX - (carCentreX + BMW_DIMS.halfWidth);
      if (distToSide > 0.025) {
        const stepX = Math.min(distToSide - 0.005, Math.abs(trolley.vx) * clampedDt);
        trolley.x -= stepX;
        trolley.wheelSpinRad += stepX / trolley.wheelRadiusM;
        this.simTime += clampedDt;
        this.prevCabinVz = 0;
        this.prevWorldCabinVx = 0;
        this.prevWorldCabinVz = 0;
        this.updateCabinReference();
        return;
      }
      this.prevCabinVz = 0;
      this.prevWorldCabinVx = 0;
      this.prevWorldCabinVz = 0;
      this.phase = 'impact';
    }

    // 1. Pre-Impact Proving-Ground Launch down the 100 m Grid Map lane
    if (this.phase === 'accelerating' || this.phase === 'cruising') {
      const isSidePole = this.impactType === 'side-pole';
      let frontZ = -Infinity;
      if (isSidePole) {
        for (let i = 0; i < this.nodes.length; i++) {
          if (this.nodes[i].z > frontZ) frontZ = this.nodes[i].z;
        }
      } else {
        for (let ix = 0; ix < 5; ix++) {
          const zLow = this.getNode(0, 0, ix).z;
          const zUp = this.getNode(1, 0, ix).z;
          if (zLow > frontZ) frontZ = zLow;
          if (zUp > frontZ) frontZ = zUp;
        }
      }
      let distToObstacle = obstacleEntryZ - frontZ;
      if (isSidePole) {
        // Measure approach distance at the actual flank contact point (the
        // sill span crossing the pole axis), not the foremost rotated node.
        // Using max node Z let the rigid approach overshoot ~30 cm into the
        // pole before live physics started, and the contact projection then
        // crushed the flank ~60 cm in a single frame.
        const flankA = this.getNode(0, 4, 4);
        const flankB = this.getNode(0, 5, 4);
        const spanX = flankB.x - flankA.x;
        const crossT = Math.abs(spanX) > 1e-4 ? clamp((this.laneOffsetX - flankA.x) / spanX, 0, 1) : 0.5;
        const crossZ = flankA.z + crossT * (flankB.z - flankA.z);
        const poleFrontZ = wallZ + BARRIER_SPEC.poleRadius - (BARRIER_SPEC.poleRadius + 0.045);
        distToObstacle = poleFrontZ - crossZ;
      }

      if (distToObstacle > 0.025) {
        const launchAccel = Math.max(12.5, (targetMs * targetMs) / 68);
        if (this.currentSpeedMs < targetMs) {
          this.currentSpeedMs = Math.min(targetMs, this.currentSpeedMs + launchAccel * clampedDt);
          this.phase = 'accelerating';
        } else {
          this.currentSpeedMs = targetMs;
          this.phase = 'cruising';
        }

        const stepDist = Math.min(distToObstacle - 0.004, this.currentSpeedMs * clampedDt);
        const vxStep = isSidePole ? 0 : Math.sin(this.launchYawRad) * this.currentSpeedMs;
        const vzStep = isSidePole ? this.currentSpeedMs : Math.cos(this.launchYawRad) * this.currentSpeedMs;
        for (const n of this.nodes) {
          n.prevX = n.x;
          n.prevZ = n.z;
          n.z += stepDist;
          n.vx = vxStep;
          n.vz = vzStep;
        }
        this.rigidTravelZ += stepDist;
        this.simTime += clampedDt;
        this.prevCabinVz = vzStep;
        this.prevWorldCabinVx = vxStep;
        this.prevWorldCabinVz = vzStep;
        this.computeDrivetrainFromSpeed(this.currentSpeedMs, 1.0, clampedDt);
        this.updateCabinReference();
        return;
      }

      // Transition into LIVE 1000-1800 Hz JBeam Node & Beam Physics right at barrier / obstacle surface
      const vxEntry = isSidePole ? 0 : Math.sin(this.launchYawRad) * targetMs;
      const vzEntry = isSidePole ? targetMs : Math.cos(this.launchYawRad) * targetMs;
      for (const n of this.nodes) {
        n.prevX = n.x;
        n.prevZ = n.z;
        n.vx = vxEntry;
        n.vy = 0;
        n.vz = vzEntry;
      }
      this.currentSpeedMs = targetMs;
      this.prevCabinVz = vzEntry;
      this.prevWorldCabinVx = vxEntry;
      this.prevWorldCabinVz = vzEntry;
      this.phase = 'impact';
    }

    // 2. Full 1000–1800 Hz Exact 3D 6-DOF Elasto-Plastic Node & Beam Solver
    // Time-budgeted (see impactSolverPlan): same h, same substep
    // sequence, only fewer of them on a frame that is already slow.
    const plan = impactSolverPlan(clampedDt, this.targetSpeedKmh, this.solverMsPerSubstepEma);
    const solverT0 = performance.now();
    for (let s = 0; s < plan.substeps; s++) {
      this.stepPhysicsSubstep(plan.h, wallZ);
    }
    if (this.impactStartTime >= 0) {
      this.recordSolverCost(performance.now() - solverT0, plan.substeps);
    }
    this.lastSolverSubsteps = plan.substeps;
    this.lastSolverSimDtMs = plan.simDt * 1000;
    this.lastSolverBudgeted = plan.budgeted;

    this.finalizeStepSettle(plan.simDt);
  }

  /**
   * Executes a single 1000-1800 Hz elasto-plastic substep (shared by single-car crashes and coupled Car-to-Car solver).
   */
  private isNodeMissingWheelByCode(supCode: number, wheelMask: number): boolean {
    switch (supCode) {
      case 1: return (wheelMask & 1) !== 0;
      case 2: return (wheelMask & 2) !== 0;
      case 3: return (wheelMask & 3) === 3;
      case 4: return (wheelMask & 4) !== 0;
      case 5: return (wheelMask & 8) !== 0;
      case 6: return (wheelMask & 12) === 12;
      case 7: return (wheelMask & 5) === 5;
      case 8: return (wheelMask & 10) === 10;
      case 9: return wheelMask === 15;
      default: return false;
    }
  }

  private hasNearbyMissingByCode(nearCode: number, wheelMask: number): boolean {
    switch (nearCode) {
      case 1: return (wheelMask & 3) !== 0;
      case 2: return (wheelMask & 12) !== 0;
      case 3: return (wheelMask & 1) !== 0;
      case 4: return (wheelMask & 2) !== 0;
      case 5: return (wheelMask & 5) !== 0;
      case 6: return (wheelMask & 10) !== 0;
      case 7: return (wheelMask & 3) === 3 || (wheelMask & 12) === 12;
      default: return false;
    }
  }

  private countBrokenSuspFast(cornerIdx: number): number {
    const arr = this.suspBeamRefs[cornerIdx];
    let c = 0;
    for (let i = 0; i < arr.length; i++) {
      if (arr[i].broken) c++;
    }
    return c;
  }

  private stepHingePanel(
    p: HingedPanelState,
    evalDt: number,
    targetOpen: number,
    maxOpen: number,
    kSpring: number,
    cDamp: number,
    inertialKick: number
  ): void {
    if (!p.latchBroken || p.hingeBroken) return;
    const acc = kSpring * (targetOpen - p.angleRad) - cDamp * p.angVel + inertialKick;
    p.angVel += acc * evalDt;
    p.angleRad += p.angVel * evalDt;
    if (p.angleRad < 0.04) {
      p.angleRad = 0.04;
      p.angVel = Math.abs(p.angVel) * 0.35;
    } else if (p.angleRad > maxOpen) {
      p.angleRad = maxOpen;
      p.angVel = -Math.abs(p.angVel) * 0.32;
    }
  }

  private substepWallHit = false;
  private substepHitSumX = 0;
  private substepHitSumY = 0;
  private substepHitSumZ = 0;
  private substepHitCount = 0;

  private stepPreContactSubstep(h: number, wallZ: number, impactType: ImpactType): void {
    if (impactType === 'offset40-low') this.stepOffsetLowTrolley(h);
    const nodes = this.nodes;
    const nLen = nodes.length;
    this.simTime += h;
    for (let i = 0; i < nLen; i++) {
      const n = nodes[i];
      n.prevX = n.x;
      n.prevZ = n.z;
      n.x += n.vx * h;
      n.y += n.vy * h;
      n.z += n.vz * h;
    }

    let preHit = false;
    let hitSumX = 0;
    let hitSumY = 0;
    let hitSumZ = 0;
    let hitCount = 0;
    const preDmgInc = impactType === 'ramp' ? 0.012 : 0.055;

    for (let i = 0; i < nLen; i++) {
      const n = nodes[i];
      if (this.collideNodeWithBarrier(n, wallZ)) {
        preHit = true;
        hitSumX += n.x;
        hitSumY += n.y;
        hitSumZ += n.z;
        hitCount++;
        n.damage = Math.min(1, n.damage + preDmgInc);
      }
    }

    const preTrolley =
      impactType === 'side-impact-low'
        ? this.sideLowTrolley
        : impactType === 'side-mdb'
          ? this.mdb
          : null;
    if (preTrolley && preTrolley.active) {
      preTrolley.x += preTrolley.vx * h;
      preTrolley.wheelSpinRad += (-preTrolley.vx * h) / preTrolley.wheelRadiusM;
      const honeyFaceX = preTrolley.x - preTrolley.halfX + preTrolley.crushM * 0.42;
      const mdbMaxX = preTrolley.x + preTrolley.halfX;
      const mdbMinZ = preTrolley.z - preTrolley.halfZ;
      const mdbMaxZ = preTrolley.z + preTrolley.halfZ;
      for (let i = 0; i < nLen; i++) {
        const n = nodes[i];
        if (
          n.z >= mdbMinZ &&
          n.z <= mdbMaxZ &&
          n.y >= preTrolley.faceYMin &&
          n.y <= preTrolley.faceYMax &&
          n.x >= honeyFaceX &&
          n.x <= mdbMaxX
        ) {
          if (preTrolley.impactSpeedKmh === 0) {
            preTrolley.impactSpeedKmh = Math.abs(preTrolley.vx) * 3.6;
          }
          preHit = true;
          hitSumX += honeyFaceX;
          hitSumY += n.y;
          hitSumZ += n.z;
          hitCount++;
        }
      }
    }

    if (preHit) {
      this.impactStartTime = this.simTime;
      this.impactShakeIntensity = clamp(this.targetSpeedKmh / 85, 0.25, 2.1);
      const hitX = hitCount > 0 ? hitSumX / hitCount : this.cabinCenterX;
      const hitY = hitCount > 0 ? clamp(hitSumY / hitCount, 0.25, 1.8) : 0.62;
      const hitZ = hitCount > 0 ? hitSumZ / hitCount : wallZ - 0.08;
      if (!this.hasEmittedImpactBurst && impactType !== 'ramp') {
        this.hasEmittedImpactBurst = true;
        this.pendingBursts.push({
          x: hitX,
          y: hitY,
          z: hitZ,
          intensity: clamp(this.targetSpeedKmh / 90, 0.2, 2.0),
          impactType,
        });
      }
    }

    this.updateCabinReference();
    const cabN0 = this.cabN0;
    const cabN1 = this.cabN1;
    this.prevCabinVz = this.carForwardSpeedMs;
    this.prevWorldCabinVx = 0.5 * (cabN0.vx + cabN1.vx);
    this.prevWorldCabinVz = 0.5 * (cabN0.vz + cabN1.vz);
  }

  private stepNodeForces(
    h: number,
    impactType: ImpactType,
    isBarrierScenario: boolean,
    isLateralMode: boolean,
    uprightWeight: number,
    wheelMask: number,
    impactAgePre: number,
    onRampLaunchGlobal: boolean
  ): void {
    const gravity = -9.81;
    const nodes = this.nodes;
    const nLen = nodes.length;
    const pose = this.livePose;
    const nwCorner = this.nodeWheelCorner;
    const nwRad = this.nodeWheelRadius;
    const nIsAxle = this.nodeIsAxleZone;
    const nSupCode = this.nodeWheelSupportCode;
    const nNearCode = this.nodeNearbyWheelCode;
    const expWheelBrake = Math.exp(-4.8 * h);
    const throttleVal = this.drivingControls.throttle;
    // Parked-car tire grip while the grabber / a thrown object interacts at
    // low speed: without it a capped tether force tows the whole car
    // sideways instead of deforming the panel (velocity damping in the
    // crash solver is tuned for sliding wrecks, not a parked car).
    // Gated on low cabin speed so it never brakes a moving car.
    const externalParked =
      this.externalInteractionActive &&
      this.drivingControls.throttle < 0.05 &&
      this.drivingControls.brake < 0.05 &&
      Math.hypot(this.prevWorldCabinVx, this.prevWorldCabinVz) < 3.0;
    // Static-friction-like curve: very stiff near rest (panel yields before
    // the car slides), easing to rolling drag once genuinely moving.
    const parkedGripK = (v: number) => 55 + 520 * Math.exp(-Math.abs(v) / 0.09);
    const brakeVal = this.drivingControls.brake;
    const steerVal = this.drivingControls.steer;
    const mech = this.impactStartTime >= 0 ? this.getMechanicalDamageState() : null;
    const canDriveWheels =
      this.engineFireIntensity < 0.35 &&
      uprightWeight > 0.65 &&
      (mech ? mech.drivetrainHealth > 0.08 : true) &&
      (throttleVal > 0.05 || brakeVal > 0.05);

    for (let i = 0; i < nLen; i++) {
      const n = nodes[i];
      n.fx = 0;
      n.fy = n.mass * gravity;
      n.fz = 0;

      const cornerIdx = nwCorner[i];
      if (cornerIdx >= 0) {
        if (wheelMask !== 0 && (wheelMask & (1 << cornerIdx)) !== 0) {
          if (n.y <= 0.11) {
            const nm82 = n.mass * 8.2;
            n.fx -= n.vx * nm82;
            n.fz -= n.vz * nm82;
          }
          continue;
        }
        const sagHere = mech ? mech.cornerSagM[cornerIdx] : 0;
        const dragHere = mech ? mech.wheelDrag[cornerIdx] : 0;
        const tireComp = nwRad[i] - sagHere - n.y;
        if (tireComp > 0) {
          // Crushed hub/strut in a severe impact stops holding the corner
          // up at full 95 kN/m (it kept the hogged sill floating).
          const hubSev =
            (impactType === 'full' ||
            impactType === 'offset40' ||
            impactType === 'small25' ||
            impactType === 'pole'
              ? clamp((this.targetSpeedKmh - 85) / 15, 0, 1)
              : 0) * clamp((impactAgePre - 0.2) / 0.3, 0, 1);
          const suspK =
            95_000 *
            (1 - Math.min(0.45, dragHere * 0.5)) *
            (1 - 0.75 * hubSev * clamp((n.damage - 0.15) / 0.6, 0, 1));
          n.fy += tireComp * suspK - n.vy * 1_650;
          if (uprightWeight > 0.25) {
            if (externalParked) {
              n.fx -= n.vx * n.mass * parkedGripK(n.vx) * uprightWeight;
              n.fz -= n.vz * n.mass * parkedGripK(n.vz) * uprightWeight;
            } else {
              n.fx -= n.vx * n.mass * ((onRampLaunchGlobal ? 4.5 : 7.5) * uprightWeight);
            }
            // Post-crash tire grip recovery: once the driver is back on the
            // controls (throttle/brake/steer) the tires bite laterally again
            // instead of the wreck drifting like soap until respawn. Lateral
            // velocity at each hub (rotation included) is damped toward the
            // car's forward axis; damaged corners bite less. Gated on driver
            // input so the initial crash slide / test scenarios are untouched.
            const driverOnControls =
              throttleVal > 0.05 || brakeVal > 0.05 || Math.abs(steerVal) > 0.05;
            if (driverOnControls && impactAgePre > 0.35 && !onRampLaunchGlobal) {
              const vLat = n.vx * pose.rx + n.vz * pose.rz;
              const gripK = 24.0 * (1 - Math.min(0.55, dragHere * 0.6)) * uprightWeight;
              const latF = -vLat * n.mass * gripK;
              n.fx += pose.rx * latF;
              n.fz += pose.rz * latF;
            }
            if (!onRampLaunchGlobal && throttleVal < 0.05 && brakeVal < 0.05 && impactAgePre > 0.14) {
              n.vz *= expWheelBrake;
            }
            // Persistent damaged-wheel asymmetric rolling drag (causes real yaw pull & slower rolling!)
            if (dragHere > 0.04) {
              const dmgDrag = n.mass * dragHere * 5.8 * uprightWeight;
              n.fx -= n.vx * dmgDrag;
              n.fz -= n.vz * dmgDrag;
            }
            const isFrontWheel = cornerIdx < 2;
            const fwdSpdNow = n.vx * pose.fx + n.vz * pose.fz;
            if (isFrontWheel && mech && Math.abs(mech.steeringPullRad) > 0.01 && Math.abs(fwdSpdNow) > 0.25) {
              const pullSpeedFactor = clamp(Math.abs(fwdSpdNow) / 3.0, 0.25, 1.15);
              const pullF =
                mech.steeringPullRad * 4_200 * pullSpeedFactor * uprightWeight *
                (driverOnControls ? 0.3 : 1);
              n.fx += pose.rx * pullF;
              n.fz += pose.rz * pullF;
            }
            // Cyclic bent-wheel wobble: damaged rim/hub oscillates laterally & vertically when rolling/driving post-crash!
            const wobbleHere = mech ? mech.wheelWobble[cornerIdx] : 0;
            if (wobbleHere > 0.015 && Math.abs(fwdSpdNow) > 0.75 && (canDriveWheels || impactAgePre > 0.45)) {
              const wobPhase = this.simTime * (5.5 + Math.abs(fwdSpdNow) * 2.4) + cornerIdx * 1.57;
              const wobSpeedScale = clamp(Math.abs(fwdSpdNow) / 6.0, 0.25, 1.25);
              const wobLat =
                Math.sin(wobPhase) * wobbleHere * 11_500 * wobSpeedScale * uprightWeight *
                (driverOnControls ? 0.3 : 1);
              const wobVert = Math.cos(wobPhase * 2.0) * wobbleHere * 2_400 * wobSpeedScale * uprightWeight;
              n.fx += pose.rx * wobLat;
              n.fz += pose.rz * wobLat;
              n.fy += wobVert;
            }
            if (canDriveWheels) {
              const isRearWheel = !isFrontWheel;
              const driveHealth = mech ? Math.max(0.5, mech.drivetrainHealth) : 1;
              // Damaged engine misfire stutter below 72% drivetrain health until Repair
              const misfireFactor =
                driveHealth < 0.72
                  ? 0.72 + 0.28 * Math.sin(this.simTime * 17.0 + Math.sin(this.simTime * 4.3) * 2.0)
                  : 1.0;
              const wheelTraction = 1 - dragHere * 0.65;
              if (isRearWheel && throttleVal > 0.05) {
                const driveF = throttleVal * 5_600 * driveHealth * misfireFactor * wheelTraction * uprightWeight;
                n.fx += pose.fx * driveF;
                n.fz += pose.fz * driveF;
              }
              if (brakeVal > 0.05) {
                if (fwdSpdNow > 0.4) {
                  const brakeF = brakeVal * 3_400 * uprightWeight;
                  n.fx -= pose.fx * brakeF;
                  n.fz -= pose.fz * brakeF;
                } else if (isRearWheel) {
                  const revF = brakeVal * 5_400 * driveHealth * misfireFactor * wheelTraction * uprightWeight;
                  n.fx -= pose.fx * revF;
                  n.fz -= pose.fz * revF;
                }
              }
              if (isFrontWheel && Math.abs(steerVal) > 0.04) {
                const steerAuth = mech ? mech.steeringHealth : 1;
                const speedFactor = clamp(Math.abs(fwdSpdNow) / 3.5, 0.25, 1.0);
                const steerF = steerVal * 2_600 * steerAuth * speedFactor * uprightWeight;
                n.fx += pose.rx * steerF;
                n.fz += pose.rz * steerF;
              }
            }
          }
        }
        continue;
      }

      if (n.iy === 0 && uprightWeight > 0.01) {
        if (wheelMask !== 0 && this.isNodeMissingWheelByCode(nSupCode[i], wheelMask)) {
          if (impactAgePre > 0.18 && n.y > 0.085) {
            const dropF = Math.min(4_200, (n.y - 0.085) * 30_000); // unsupported corner falls to the tarmac
            n.fy -= (dropF + n.vy * 420) * uprightWeight;
          }
          if (n.y <= 0.135) {
            const scrapeDrag = n.mass * 8.8 * uprightWeight;
            n.fx -= n.vx * scrapeDrag;
            n.fz -= n.vz * scrapeDrag;
          }
          continue;
        }

        const isAxleZone = nIsAxle[i] === 1;
        const nearbyMissing = wheelMask !== 0 && this.hasNearbyMissingByCode(nNearCode[i], wheelMask);
        let cornerSagOffset = 0;
        if (mech && isAxleZone) {
          const isFrontAx = n.iz <= 3;
          const isLeftSide = n.ix >= 3;
          const isRightSide = n.ix <= 1;
          if (isFrontAx) {
            cornerSagOffset = isLeftSide ? mech.cornerSagM[0] : isRightSide ? mech.cornerSagM[1] : 0.5 * (mech.cornerSagM[0] + mech.cornerSagM[1]);
          } else {
            cornerSagOffset = isLeftSide ? mech.cornerSagM[2] : isRightSide ? mech.cornerSagM[3] : 0.5 * (mech.cornerSagM[2] + mech.cornerSagM[3]);
          }
        }
        const comp = n.ry - cornerSagOffset * 0.85 - n.y;
        // Ride-height support collapse in severe impacts. Severity is
        // global for the sill/floor stations iz=2..6 (the unstruck side
        // of an offset crash has little node damage yet arched up the
        // most), damage-gated elsewhere. Fade-back is later and keeps a
        // permanent floor so the belly stays sagged instead of the
        // support springing the wreck back up; pole included.
        const isFrontalSupport =
          impactType === 'full' ||
          impactType === 'offset40' ||
          impactType === 'small25' ||
          impactType === 'pole';
        const sevSupport =
          impactAgePre > 0.12 && isFrontalSupport
            ? clamp((this.targetSpeedKmh - 85) / 15, 0, 1) *
              // Ramp in after the crush phase: support collapse is for
              // the settled arch, it must not soften the load path while
              // the front clip is still absorbing (latch strain / crush
              // monotonicity shifted when it acted from 0.12 s).
              clamp((impactAgePre - 0.3) / 0.4, 0, 1) *
              (n.iz >= 2 && n.iz <= 6
                ? n.iz === 3
                  ? 0.15
                  : 1
                : clamp((n.damage - 0.35) / 0.55, 0, 1))
            : 0;
        const supportFade = isFrontalSupport
          ? sevSupport *
            Math.max(0.45, clamp(1 - (impactAgePre - 1.6) / 1.2, 0, 1))
          : impactAgePre > 0.12
            ? clamp((this.targetSpeedKmh - 85) / 15, 0, 1) *
              clamp((n.damage - 0.35) / 0.55, 0, 1) *
              clamp(1 - (impactAgePre - 1.0) / 0.8, 0, 1)
            : 0;
        if (comp > -0.025) {
          if (nearbyMissing) {
            n.fy += n.mass * (-gravity) * 0.18 * uprightWeight;
          } else if (isAxleZone) {
            const kSusp = (comp > 0.055 ? 64_000 : 34_000) * (1 - 0.88 * supportFade);
            const cSusp = n.vy < 0 ? 1_450 : 950;
            const suspForce = Math.max(0, (comp + 0.025) * kSusp - n.vy * cSusp);
            n.fy += suspForce * uprightWeight;
          } else if (comp > 0) {
            n.fy += (comp * 42_000 * (1 - 0.92 * supportFade) - n.vy * 820) * uprightWeight;
          } else {
            // Near-gravity cancellation held hogged sill nodes floating
            // above rest height; in severe impacts it drops to 0.25 g so
            // gravity pulls the arch back toward the ground.
            n.fy += n.mass * (-gravity) * (0.9 - 0.65 * sevSupport) * uprightWeight;
          }
        }

        if (n.y <= n.ry + 0.05) {
          const latDrag = externalParked
            ? parkedGripK(n.vx)
            : isLateralMode
            ? isAxleZone ? 7.5 : 4.5
            : impactType === 'full'
              ? 4.2
              : onRampLaunchGlobal
                ? isAxleZone ? 6.4 : 3.2
                : isAxleZone ? 8.5 : 4.5;
          // While the driver limps the wreck, the isotropic settle drag
          // would overpower the drive force and keep the car stuck/drifting;
          // the lateral tire-grip model above replaces it.
          const driverLimping =
            impactAgePre > 0.35 &&
            (throttleVal > 0.05 || brakeVal > 0.05 || Math.abs(steerVal) > 0.05);
          n.fx -= n.vx * n.mass * latDrag * (driverLimping ? 0.22 : 1) * uprightWeight;
          if (driverLimping && isAxleZone) {
            // Axle-level lateral grip: kills the yaw spin a damaged wreck
            // otherwise keeps forever (steering pull + wobble + asymmetric
            // drag) so the car tracks where it points while limping.
            const vLat = n.vx * pose.rx + n.vz * pose.rz;
            const latF = -vLat * n.mass * 7.0 * uprightWeight;
            n.fx += pose.rx * latF;
            n.fz += pose.rz * latF;
          }
          if (
            externalParked ||
            (!onRampLaunchGlobal &&
            impactAgePre > 0.14 &&
            throttleVal < 0.05 &&
            brakeVal < 0.05)
          ) {
            const longDrag = externalParked ? parkedGripK(n.vz) : (isAxleZone ? 4.2 : 2.6) * (impactAgePre > 1.0 ? 3.0 : 1.0);
            n.fz -= n.vz * n.mass * longDrag * uprightWeight;
          }
        }

        // Anti-hog guard: floor/sill nodes pushed above rest height are
        // pulled back down. Originally front stations only (iz<=2); in
        // severe frontal impacts it covers the whole sill line (iz<=6)
        // and stiffens, since the door sill arched up behind the axle.
        const hogSev =
          clamp((this.targetSpeedKmh - 85) / 15, 0, 1) *
          clamp((impactAgePre - 0.25) / 0.35, 0, 1);
        if (
          !this.externalInteractionActive &&
          isBarrierScenario &&
          uprightWeight > 0.72 &&
          (n.iz <= 2 || (hogSev > 0 && n.iz <= 6))
        ) {
          const hogY = n.ry + 0.03 - 0.03 * hogSev;
          if (n.y > hogY) {
            const hogK = (n.iz <= 2 ? 18_000 : 18_000 * hogSev) * (1 + (n.iz === 2 ? 8 : 5) * hogSev);
            n.fy -= (n.y - hogY) * hogK + Math.max(0, n.vy) * (420 + 900 * hogSev);
          }
        }
      }
    }
  }

  private stepBeams(canTriggerBeamBreak: boolean, beamBreakIntensity: number): void {
    const beams = this.beams;
    const bCaches = this.beamCaches;
    const bLen = beams.length;
    const brokenGroups = this.brokenGroups;

    for (let i = 0; i < bLen; i++) {
      const b = beams[i];
      if (b.broken) {
        b.stressMPa = 0;
        continue;
      }

      const bc = bCaches[i];
      const na = bc.na;
      const nb = bc.nb;
      const dx = nb.x - na.x;
      const dy = nb.y - na.y;
      const dz = nb.z - na.z;
      const distSq = dx * dx + dy * dy + dz * dz;
      if (distSq < 1e-10) continue;

      const dist = Math.sqrt(distSq);
      const invDist = 1 / dist;
      const nx = dx * invDist;
      const ny = dy * invDist;
      const nz = dz * invDist;

      const initLen = b.initLen;
      const invInitLen = bc.invInitLen;
      const totalStrain = (dist - initLen) * invInitLen;
      b.lastStrain = totalStrain;

      // Tensile tear: sheet metal and structure rip long before the old
      // breakStrain 2.5 (= 3.5x length) let panels stretch into wings.
      // Compression keeps the calibrated breakStrain (accordion crush).
      let tensileBreakStrain = b.breakStrain;
      if (totalStrain > 0.85 && this.targetSpeedKmh >= 120) {
        const role = b.role;
        const tearCap =
          role === 'suspLowerArm' || role === 'suspStrut' ||
          role === 'suspTieRod' || role === 'suspHalfshaft'
            ? 1.9
            : role === 'hoodSkin' || role === 'fenderSkin' ||
                role === 'crashCan' || role === 'radCore' ||
                role === 'fenderBrace' || role === 'hoodSupport'
              ? 1.35
              : 1.65;
        if (tearCap < tensileBreakStrain) tensileBreakStrain = tearCap;
      }
      if (totalStrain > tensileBreakStrain || totalStrain < -b.breakStrain) {
        b.broken = true;
        b.stressMPa = 0;
        b.stressRatio = 1.5;
        na.damage = Math.min(1, na.damage + 0.34);
        nb.damage = Math.min(1, nb.damage + 0.34);
        continue;
      }

      const stiffness = b.stiffness;
      let fElastic = stiffness * (dist - b.restLen);
      const hardenMult = 1 + b.hardening * b.plasticDeform;
      const maxCompF = b.deformForceComp * hardenMult;
      const maxTensF = b.deformForceTens * hardenMult;

      if (fElastic < -maxCompF) {
        const targetRest = Math.max(initLen * 0.11, dist + maxCompF * bc.invStiffness * bc.springbackFrac);
        if (targetRest < b.restLen) {
          const deltaL = b.restLen - targetRest;
          b.restLen = targetRest;
          if (targetRest < b.minRestLen) b.minRestLen = targetRest;
          const dmgInc = Math.min(0.20, deltaL * invInitLen * 1.85);
          na.damage = Math.min(1, na.damage + dmgInc);
          nb.damage = Math.min(1, nb.damage + dmgInc);
        }
        fElastic = clamp(stiffness * (dist - b.restLen), -maxCompF, maxTensF);
      } else if (fElastic > maxTensF) {
        let targetRest = Math.min(initLen * bc.maxTensRatio, dist - maxTensF * bc.invStiffness * bc.springbackFrac);
        // Euro NCAP permanent-set ratchet: sheet metal folded in compression
        // does not unfold when the wreck rebounds. Tensile yield may stretch a
        // beam that was never crushed, but a crushed beam keeps its fold
        // (3% springback allowance). Suspension links are exempt: they must
        // recover so a surviving corner keeps working after a light hit.
        const isSuspRole =
          b.role === 'suspLowerArm' || b.role === 'suspStrut' ||
          b.role === 'suspTieRod' || b.role === 'suspHalfshaft';
        if (!isSuspRole && b.minRestLen < initLen * 0.97) {
          targetRest = Math.min(targetRest, b.minRestLen * 1.03);
        }
        if (targetRest > b.restLen) {
          const deltaL = targetRest - b.restLen;
          b.restLen = targetRest;
          const dmgInc = Math.min(0.16, deltaL * invInitLen * 1.35);
          na.damage = Math.min(1, na.damage + dmgInc);
          nb.damage = Math.min(1, nb.damage + dmgInc);
        }
        fElastic = clamp(stiffness * (dist - b.restLen), -maxCompF, maxTensF);
      }
      b.plasticDeform = Math.abs(b.restLen - initLen) * invInitLen;

      const relVel = (nb.vx - na.vx) * nx + (nb.vy - na.vy) * ny + (nb.vz - na.vz) * nz;
      let stackUpForce = 0;
      if (dist < bc.minStackDist) {
        const pen = bc.minStackDist - dist;
        stackUpForce = Math.max(-55_000, -pen * (stiffness * 0.09) + Math.min(0, relVel) * (b.damping * 2.0));
      }

      const forceMag = clamp(fElastic + b.damping * relVel + stackUpForce, -680_000, 680_000);
      if (forceMag > b.beamStrength || forceMag < -b.beamStrength) {
        b.broken = true;
        b.stressMPa = 0;
        b.stressRatio = 1.6;
        na.damage = Math.min(1, na.damage + 0.25);
        nb.damage = Math.min(1, nb.damage + 0.25);
        if (canTriggerBeamBreak && b.breakGroup && !brokenGroups.has(b.breakGroup)) {
          const mx = 0.5 * (na.x + nb.x);
          const my = 0.5 * (na.y + nb.y);
          const mz = 0.5 * (na.z + nb.z);
          const mvx = 0.5 * (na.vx + nb.vx);
          const mvy = 0.5 * (na.vy + nb.vy);
          const mvz = 0.5 * (na.vz + nb.vz);
          const sideRight = mx >= this.cabinCenterX;
          this.triggerBreakGroup(
            b.breakGroup,
            mx, my, mz,
            mvx + (sideRight ? 2.2 : -2.2),
            Math.max(1.8, mvy + 2.8),
            Math.min(-1.6, mvz * 0.4 - 2.2),
            4.5, sideRight ? 5.2 : -5.2, 3.2,
            beamBreakIntensity
          );
        }
        continue;
      }

      const stressMPa = forceMag * bc.invAreaMm2;
      b.stressMPa = stressMPa;
      const absStress = stressMPa < 0 ? -stressMPa : stressMPa;
      if (absStress > b.peakStressMPa) b.peakStressMPa = absStress;
      const liveRatio = absStress * bc.invYieldStress * 0.85;
      const plastRatio = b.plasticDeform * 3.1;
      b.stressRatio = Math.min(2.0, liveRatio > plastRatio ? liveRatio : plastRatio);

      const fx = forceMag * nx;
      const fy = forceMag * ny;
      const fz = forceMag * nz;
      na.fx += fx; na.fy += fy; na.fz += fz;
      nb.fx -= fx; nb.fy -= fy; nb.fz -= fz;
    }
  }

  private stepBendingJoints(isPoleImpact: boolean): void {
    const pose = this.livePose;
    // Severe down-fold intensification is for frontal barrier impacts;
    // wedge/blocks/ramp lanes keep the previous calibrated behaviour
    // (the stronger fold launched the car off the steel wedge).
    const isFrontalSev =
      this.impactType === 'full' ||
      this.impactType === 'offset40' ||
      this.impactType === 'offset40-low' ||
      this.impactType === 'offset40-low-wall' ||
      this.impactType === 'small25' ||
      this.impactType === 'pole' ||
      this.impactType === 'c2c-headon';
    const joints = this.bendingJoints;
    const jCaches = this.jointCaches;
    const jLen = joints.length;

    for (let i = 0; i < jLen; i++) {
      const j = joints[i];
      const jc = jCaches[i];
      // Added down-fold hinges are completely absent below severe-impact
      // speeds: Euro NCAP calibration must be bit-identical there. Pole
      // impacts join at >=100 km/h (the iz=2 sill spike was worst there).
      if (
        jc.isAddedChassisHinge &&
        (this.targetSpeedKmh < 85 ||
          (this.impactType === 'pole' && this.targetSpeedKmh < 100) ||
          (jc.np.iz === 3 && jc.np.iy === 0 && !isFrontalSev))
      )
        continue;
      const downFoldEff =
        jc.isDownFoldChassis && (isFrontalSev || !jc.isDoorBeltDownFold);
      const na = jc.na;
      const np = jc.np;
      const nb = jc.nb;

      const ux = na.x - np.x;
      const uy = na.y - np.y;
      const uz = na.z - np.z;
      const vx = nb.x - np.x;
      const vy = nb.y - np.y;
      const vz = nb.z - np.z;

      const luSq = ux * ux + uy * uy + uz * uz;
      const lvSq = vx * vx + vy * vy + vz * vz;
      if (luSq < 0.0016 || lvSq < 0.0016) continue;

      const invLu = 1 / Math.sqrt(luSq);
      const invLv = 1 / Math.sqrt(lvSq);
      const uhx = ux * invLu;
      const uhy = uy * invLu;
      const uhz = uz * invLu;
      const vhx = vx * invLv;
      const vhy = vy * invLv;
      const vhz = vz * invLv;

      const cosT = clamp(uhx * vhx + uhy * vhy + uhz * vhz, -0.999999, 0.999999);
      const sinT = Math.sqrt(Math.max(0, 1 - cosT * cosT));
      const theta = Math.acos(cosT);
      j.currentAngle = theta;

      if (sinT > 1e-3) {
        const invSin = 1 / sinT;
        const luSin = invLu * invSin;
        const lvSin = invLv * invSin;
        const gAx = -(vhx - cosT * uhx) * luSin;
        const gAy = -(vhy - cosT * uhy) * luSin;
        const gAz = -(vhz - cosT * uhz) * luSin;
        const gBx = -(uhx - cosT * vhx) * lvSin;
        const gBy = -(uhy - cosT * vhy) * lvSin;
        const gBz = -(uhz - cosT * vhz) * lvSin;
        const gPx = -(gAx + gBx);
        const gPy = -(gAy + gBy);
        const gPz = -(gAz + gBz);

        const omega =
          gAx * na.vx + gAy * na.vy + gAz * na.vz +
          gPx * np.vx + gPy * np.vy + gPz * np.vz +
          gBx * nb.vx + gBy * nb.vy + gBz * nb.vz;

        let effStiff = j.collapsed ? j.stiffnessNm * 0.25 : j.stiffnessNm;
        let yieldScale = 1;
        const sevSpeed = clamp((this.targetSpeedKmh - 85) / 15, 0, 1);
        if (jc.isAddedChassisHinge && sevSpeed < 1) {
          effStiff *= 0.08 + 0.92 * sevSpeed;
          yieldScale *= 0.08 + 0.92 * sevSpeed;
        }
        if (
          downFoldEff &&
          this.impactType !== 'side-mdb' &&
          this.impactType !== 'side-impact-low' &&
          this.impactType !== 'side-pole' &&
          !(this.impactType === 'pole' && !isFrontalSev)
        ) {
          // Hugo 2026-12-26: chassis folded UP at high speed, must fold
          // toward the ground. Stamped rail/sill trigger: the hinge yields
          // easily folding down and resists hogging up, once the member is
          // genuinely crushing. The compression gate is low (0.10) so the
          // unstruck side of an offset impact, whose sill barely shortens,
          // still resists arching up; sevSpeed keeps Euro NCAP identical.
          const upOff =
            (np.x - 0.5 * (na.x + nb.x)) * pose.ux +
            (np.y - 0.5 * (na.y + nb.y)) * pose.uy +
            (np.z - 0.5 * (na.z + nb.z)) * pose.uz;
          const dUp = upOff - jc.restUpOff;
          const spanNow = Math.hypot(nb.x - na.x, nb.y - na.y, nb.z - na.z);
          const compRatio = clamp((jc.restSpan - spanNow) * jc.invRestChordDir, 0, 0.72);
          const asymAge =
            this.impactStartTime >= 0 ? this.simTime - this.impactStartTime : 0;
          const sev = isFrontalSev
            ? sevSpeed *
              clamp((compRatio - 0.1) / 0.18, 0, 1) *
              // Longer hold: the early fade let the sill spring back up
              // after the fold was set (settled wreck arched again).
              clamp(1 - (asymAge - 1.4) / 1.2, 0, 1)
            : sevSpeed *
              clamp((compRatio - 0.28) / 0.22, 0, 1) *
              clamp(1 - (asymAge - 0.8) / 0.6, 0, 1);
          if (sev > 0 && dUp > 0.005) {
            const t = sev * clamp(dUp / 0.09, 0, 1);
            effStiff *= 1 + 2.5 * t;
            yieldScale = 1 + 4.0 * t;
          } else if (sev > 0 && dUp < -0.005) {
            const t = sev * clamp(-dUp / 0.09, 0, 1);
            effStiff *= 1 - 0.25 * t;
            yieldScale = 1 - 0.55 * t;
          }
        }
        let mElastic = effStiff * (theta - j.restAngle);
        const maxMoment = j.yieldMomentNm * yieldScale * (1 + j.hardening * j.plasticBendRad);
        if (mElastic > maxMoment || mElastic < -maxMoment) {
          const signM = mElastic > 0 ? 1 : -1;
          const invEff = 1 / Math.max(100, effStiff);
          const targetRestAngle = clamp(theta - signM * maxMoment * invEff * 0.03, 0.32, Math.PI); // folded hinge keeps its crease (Euro NCAP permanent set)
          const dAngle = Math.abs(targetRestAngle - j.restAngle);
          j.restAngle = targetRestAngle;
          j.plasticBendRad = Math.abs(j.restAngle - j.initAngle);
          j.yielded = j.plasticBendRad > 0.025;
          if (j.plasticBendRad > j.fractureAngleRad) j.collapsed = true;
          if (j.plasticBendRad > np.bendPlasticRad) np.bendPlasticRad = j.plasticBendRad;
          if (dAngle > 1e-4) np.damage = Math.min(1, np.damage + Math.min(0.12, dAngle * 0.85));
          mElastic = clamp(effStiff * (theta - j.restAngle), -maxMoment, maxMoment);
        }

        const dampScale =
          jc.isAddedChassisHinge && sevSpeed < 1 ? 0.08 + 0.92 * sevSpeed : 1;
        const mTotal = clamp(mElastic + j.dampingNms * dampScale * omega, -48_000, 48_000);
        j.momentNm = mTotal;
        const absM = mTotal < 0 ? -mTotal : mTotal;
        if (absM > j.peakMomentNm) j.peakMomentNm = absM;
        j.bendStressMPa = absM * 0.042;

        na.fx -= mTotal * gAx; na.fy -= mTotal * gAy; na.fz -= mTotal * gAz;
        np.fx -= mTotal * gPx; np.fy -= mTotal * gPy; np.fz -= mTotal * gPz;
        nb.fx -= mTotal * gBx; nb.fy -= mTotal * gBy; nb.fz -= mTotal * gBz;
      }

      if (
        j.bucklingGain > 0 &&
        !(
          downFoldEff &&
          (this.impactType === 'side-mdb' ||
            this.impactType === 'side-impact-low' ||
            this.impactType === 'side-pole' ||
            (this.impactType === 'pole' && this.targetSpeedKmh < 100))
        )
      ) {
        const sdx = nb.x - na.x;
        const sdy = nb.y - na.y;
        const sdz = nb.z - na.z;
        const currSpan = Math.sqrt(sdx * sdx + sdy * sdy + sdz * sdz);
        const spanComp = jc.restSpan - currSpan;

        if (spanComp > jc.minSpanComp) {
          let bx = j.biasX * pose.rx + j.biasY * pose.ux + j.biasZ * pose.fx;
          let by = j.biasX * pose.ry + j.biasY * pose.uy + j.biasZ * pose.fy;
          let bz = j.biasX * pose.rz + j.biasY * pose.uz + j.biasZ * pose.fz;
          let sevF = 1;
          if (jc.isFlippedBiasHinge) {
            sevF =
              this.impactType === 'pole' || (jc.isDoorBeltDownFold && !isFrontalSev)
                ? 0
                : clamp((this.targetSpeedKmh - 85) / 15, 0, 1);
            // Blend stamped (base) bias -> severe downward bias. For sill
            // hinges the severe bias is the joint bias; door beltline
            // hinges blend +0.25 up to -0.35 down.
            const sbx = jc.sevBiasX * pose.rx + jc.sevBiasY * pose.ux;
            const sby = jc.sevBiasX * pose.ry + jc.sevBiasY * pose.uy;
            const sbz = jc.sevBiasX * pose.rz + jc.sevBiasY * pose.uz;
            if (sevF < 1) {
              const bbx = jc.baseBiasX * pose.rx + jc.baseBiasY * pose.ux;
              const bby = jc.baseBiasX * pose.ry + jc.baseBiasY * pose.uy;
              const bbz = jc.baseBiasX * pose.rz + jc.baseBiasY * pose.uz;
              bx = bbx + (sbx - bbx) * sevF;
              by = bby + (sby - bby) * sevF;
              bz = bbz + (sbz - bbz) * sevF;
            } else {
              bx = sbx;
              by = sby;
              bz = sbz;
            }
          }

          if (jc.isFenderBend && isPoleImpact && np.iz === 1) {
            bx = -bx * 0.45;
            bz = -bz * 0.45;
          } else if (jc.isFenderBend && isPoleImpact && np.iz === 2) {
            // Subtle upward crown buckle behind the pole wrap so side profile reads clearly without blocking outer corner wrap
            by += 0.24;
          }

          const restChordDir = jc.restSpan > 0.2 ? jc.restSpan : 0.2;
          const compRatio = clamp(spanComp * jc.invRestChordDir, 0, 0.72);
          let targetDeflect = Math.sqrt(Math.max(0, compRatio * (2 - compRatio))) * restChordDir * 0.36 * j.bucklingGain;
          if (
            downFoldEff &&
            this.impactType !== 'side-mdb' &&
            this.impactType !== 'side-impact-low' &&
            this.impactType !== 'side-pole' &&
            !(this.impactType === 'pole' && this.targetSpeedKmh < 100)
          ) {
            // Deep crush: the downward fold target grows so the stacked
            // rails concertina toward the tarmac instead of ejecting up.
            // The multiplier has a 0.55 floor: at >=100 km/h with modest
            // local compression (unstruck offset side, door sill) it used
            // to zero out, leaving those hinges with no downward target.
            const sevB = clamp((this.targetSpeedKmh - 85) / 15, 0, 1);
            targetDeflect *=
              1 -
              sevB +
              sevB *
                (isFrontalSev
                  ? Math.max(
                      0.55,
                      clamp((compRatio - 0.22) / 0.18, 0, 1) *
                        (1 + 0.9 * clamp((compRatio - 0.28) / 0.22, 0, 1))
                    )
                  : clamp((compRatio - 0.22) / 0.18, 0, 1) *
                    (1 + 0.9 * clamp((compRatio - 0.28) / 0.22, 0, 1)));
            // Rocker sill gain 0.18 -> 0.45 in severe impacts so the door
            // sill actually folds down instead of arching over the cabin.
            if (jc.isRockerHinge && isFrontalSev) targetDeflect *= 1 + 1.5 * sevB;
            // Firewall-transition pivot (iz=3) dives to the ground cap if
            // driven as hard as the axle/door stations, recreating the
            // arch peak at iz=2; drive it at half strength.
            if (np.iz === 3 && np.iy === 0 && isFrontalSev) targetDeflect *= 1 - 0.5 * sevB;
            // Axle station (iz=2) is held up by hub/engine structure and
            // peaks above its crushed neighbours; drive its fold harder.
            if (np.iz === 2 && np.iy === 0 && isFrontalSev) targetDeflect *= 1 + 0.9 * sevB;
          }
          if (jc.isUpwardHoodV) {
            const excess = Math.max(0, compRatio - 0.036);
            const ramp = clamp(excess / 0.11, 0, 1);
            targetDeflect *= ramp * ramp * (3 - 2 * ramp);
            if (isPoleImpact) {
              // Dramatic V-tent accordion hood peak above the fenders so pole wrap reads unmistakably from side profile
              targetDeflect *= 1.26;
            }
          }

          const midX = 0.5 * (na.x + nb.x);
          const midY = 0.5 * (na.y + nb.y);
          const midZ = 0.5 * (na.z + nb.z);
          const currOff = (np.x - midX) * bx + (np.y - midY) * by + (np.z - midZ) * bz;
          const restOffEff = jc.isFlippedBiasHinge
            ? jc.baseRestOff + (jc.sevRestOff - jc.baseRestOff) * sevF
            : jc.restOff;
          const deflectErr = restOffEff + targetDeflect - currOff;

          if (deflectErr > 0) {
            const relBiasVel =
              (np.vx - 0.5 * (na.vx + nb.vx)) * bx +
              (np.vy - 0.5 * (na.vy + nb.vy)) * by +
              (np.vz - 0.5 * (na.vz + nb.vz)) * bz;
            // Imperfection force fades once the hinge has plastically folded:
            // a collapsed crease must not keep pushing forever (settling wreck).
            const buckAge =
              this.impactStartTime >= 0 ? this.simTime - this.impactStartTime : 0;
            let buckFade = clamp(
              1 - j.plasticBendRad / 0.55,
              downFoldEff && isFrontalSev && buckAge < 1.2 && this.targetSpeedKmh >= 85
                ? 0.55
                : downFoldEff && buckAge < 0.5 && this.targetSpeedKmh >= 85
                  ? 0.35
                  : 0.12,
              1
            );
            if (downFoldEff && this.targetSpeedKmh >= 85) {
              // Once the fold is plastically set the imperfection force
              // must die, otherwise the wreck creeps and never settles.
              // Frontal death at 1.2-2.2 s: the old 0.5-1.0 s fade
              // released the sill while it could still spring back up.
              buckFade *= isFrontalSev
                ? clamp(1 - (buckAge - 1.2) / 1.0, 0, 1)
                : clamp(1 - (buckAge - 0.5) / 0.5, 0, 1);
            }
            // Down-fold hinges get a stiffer imperfection spring in severe
            // impacts: at the axle station the hub/suspension structure
            // otherwise holds the sill peak up against a ~14 kN/m buckle.
            const kBuckEff =
              jc.kBuck *
              (downFoldEff && isFrontalSev && this.targetSpeedKmh >= 85 && np.iz !== 3
                ? 1 + 2 * clamp((this.targetSpeedKmh - 85) / 15, 0, 1)
                : 1);
            const fBuck =
              clamp(
                deflectErr * kBuckEff - relBiasVel * jc.cBuck,
                0,
                downFoldEff && this.targetSpeedKmh >= 85 ? (isFrontalSev ? 80_000 : 44_000) : 32_000
              ) *
              buckFade *
              (jc.isAddedChassisHinge
                ? clamp((this.targetSpeedKmh - 85) / 15, 0, 1)
                : 1);
            const fbx = fBuck * bx;
            const fby = fBuck * by;
            const fbz = fBuck * bz;
            np.fx += fbx; np.fy += fby; np.fz += fbz;
            na.fx -= 0.5 * fbx; na.fy -= 0.5 * fby; na.fz -= 0.5 * fbz;
            nb.fx -= 0.5 * fbx; nb.fy -= 0.5 * fby; nb.fz -= 0.5 * fbz;
          }
        }
      }
    }
  }

  private stepHoodAndPitchGuards(
    impactType: ImpactType,
    isBarrierScenario: boolean,
    uprightWeight: number,
    impactAgePre: number
  ): void {
    const pose = this.livePose;
    const upX = pose.ux;
    const upY = pose.uy;
    const upZ = pose.uz;
    if (!this.externalInteractionActive && !this.brokenGroups.has('hood_latch') && uprightWeight > 0.45) {
      const hf = this.hoodFrontNodes;
      const nl = this.noseLowNodes;
      for (let k = 0; k < 3; k++) {
        const hFront = hf[k];
        const noseLow = nl[k];
        const upGap =
          (hFront.x - noseLow.x) * upX +
          (hFront.y - noseLow.y) * upY +
          (hFront.z - noseLow.z) * upZ;
        if (upGap > 0.43) {
          const fLatch = (upGap - 0.43) * 24_000;
          hFront.fx -= fLatch * upX; hFront.fy -= fLatch * upY; hFront.fz -= fLatch * upZ;
          noseLow.fx += fLatch * 0.5 * upX; noseLow.fy += fLatch * 0.5 * upY; noseLow.fz += fLatch * 0.5 * upZ;
        }
      }
    }
    const engArr = this.engBayNodes;
    const hoodArr = this.hoodBayNodes;
    for (let k = 0; k < 9; k++) {
      const nEng = engArr[k];
      const nHood = hoodArr[k];
      const clear =
        (nHood.x - nEng.x) * upX +
        (nHood.y - nEng.y) * upY +
        (nHood.z - nEng.z) * upZ;
      if (!this.externalInteractionActive && clear < 0.14) {
        const fClear = (0.14 - clear) * 26_000;
        nEng.fx -= fClear * upX; nEng.fy -= fClear * upY; nEng.fz -= fClear * upZ;
        nHood.fx += fClear * 0.35 * upX; nHood.fy += fClear * 0.35 * upY; nHood.fz += fClear * 0.35 * upZ;
      }
    }

    if (isBarrierScenario && uprightWeight > 0.72) {
      if (impactAgePre >= 0.015 && impactAgePre <= 0.095 && this.carForwardSpeedMs > 2.0) {
        const pitchTorqueScale =
          impactType === 'full' ? 1.0 : impactType === 'pole' ? 0.84 : impactType === 'offset40' ? 0.56 : 0.36;
        const rearLiftPulse =
          clamp((this.targetSpeedKmh - 35) / 85, 0, 1.3) *
          pitchTorqueScale *
          130 *
          clamp((this.targetSpeedKmh - 58) / 75, 0.38, 1); // planted rear at Euro NCAP speeds, lift only in extremes
        const rearLiftPulse60 = rearLiftPulse * 0.60;
        const r7 = this.rearRow7Nodes;
        const r8 = this.rearRow8Nodes;
        for (let ix = 0; ix < 5; ix++) {
          r7[ix].fy += rearLiftPulse60;
          r8[ix].fy += rearLiftPulse;
        }
      }

      const rearNodeC = this.nRear82;
      const currRearLift = rearNodeC.y - rearNodeC.ry;
      if (currRearLift > 0.06) {
        const excess = Math.max(0, currRearLift - 0.16);
        const dampK = 620 + excess * 3_200;
        const pushF = excess * 8_200;
        const rLift = this.rearLiftNodes;
        for (let k = 0; k < 15; k++) {
          const nr = rLift[k];
          if (nr.vy > 0) nr.fy -= nr.vy * dampK;
          if (excess > 0) nr.fy -= pushF;
        }
      }
    }
  }

  private stepIntegrateAndDamp(
    h: number,
    impactType: ImpactType,
    isBarrierScenario: boolean,
    uprightWeight: number,
    impactAgeNow: number
  ): void {
    const nodes = this.nodes;
    const nLen = nodes.length;
    // Stiction/rebound braking glue the wreck to the ground once settled —
    // but they must release the moment the driver tries to limp away,
    // otherwise the car can never move again until respawn.
    const driverOnControls =
      this.drivingControls.throttle > 0.05 ||
      this.drivingControls.brake > 0.05 ||
      Math.abs(this.drivingControls.steer) > 0.05;
    const applyPostCrashStiction =
      !this.externalInteractionActive &&
      !driverOnControls &&
      impactAgeNow > (isBarrierScenario ? 0.78 : 2.0) &&
      this.cabinCenterY < 1.12 &&
      Math.abs(this.carForwardSpeedMs) < 2.8;
    // External interaction: stronger global damping kills the residual
    // high-frequency node vibration a settled wreck carries (stiction /
    // rebound braking normally mask it, and both are off while grabbing).
    const externalCalm =
      this.externalInteractionActive &&
      Math.hypot(this.prevWorldCabinVx, this.prevWorldCabinVz) < 12;
    const drag =
      1 -
      (externalCalm
        ? 2.4
        : isBarrierScenario
          ? this.targetSpeedKmh >= 85 && impactAgeNow > 0.55
            ? 4.5
            : 0.36
          : 0.16) *
        h;
    const doBarrierReboundBrake =
      !this.externalInteractionActive &&
      !driverOnControls &&
      isBarrierScenario &&
      this.impactEndTime >= 0 &&
      uprightWeight > 0.65;
    const isNotFullBarrier = impactType !== 'full';
    const reboundBrake = doBarrierReboundBrake
      ? Math.exp(-(this.targetSpeedKmh >= 120 ? 11.5 : 7.8) * h)
      : 1;
    const slideBrake = doBarrierReboundBrake && isNotFullBarrier ? Math.exp(-3.8 * h) : 1;
    const stictionDecel =
      (isBarrierScenario ? (this.targetSpeedKmh >= 85 ? 17.0 : 5.2) : 4.0) * h;
    // Yaw rate estimate for limp-mode yaw damping (see below).
    let limpYawExcess = 0;
    if (driverOnControls && uprightWeight > 0.65 && impactAgeNow > 0.35) {
      let num = 0;
      let den = 0;
      for (let j = 0; j < nLen; j++) {
        const m = nodes[j];
        const rx = m.x - this.cabinCenterX;
        const rz = m.z - this.cabinCenterZ;
        num += rz * m.vx - rx * m.vz;
        den += rx * rx + rz * rz;
      }
      const yawRate = den > 1e-6 ? num / den : 0;
      const targetYawRate =
        this.drivingControls.steer *
        clamp(Math.abs(this.carForwardSpeedMs) / 9, 0, 1) *
        0.55 *
        (this.carForwardSpeedMs < -0.3 ? -1 : 1);
      limpYawExcess = yawRate - targetYawRate;
    }
    const limpYawDampK = 1 - Math.exp(-8.0 * h);

    for (let i = 0; i < nLen; i++) {
      const n = nodes[i];
      n.vx = (n.vx + n.fx * n.invMass * h) * drag;
      n.vy = (n.vy + n.fy * n.invMass * h) * drag;
      n.vz = (n.vz + n.fz * n.invMass * h) * drag;

      if (doBarrierReboundBrake) {
        // Symmetric longitudinal braking prevents asymmetric node-vibration ratcheting back into the wall
        n.vz *= reboundBrake;
        if (isNotFullBarrier) {
          n.vx *= slideBrake;
        }
      }

      if (applyPostCrashStiction) {
        // Wreck ground friction: a crushed car settles, it does not creep-spin
        // for seconds on residual node oscillation.
        const settleDrag = Math.exp(-(this.targetSpeedKmh >= 85 ? 13.0 : 3.0) * h);
        n.vx *= settleDrag;
        n.vz *= settleDrag;
        if (this.targetSpeedKmh >= 85) {
          // Belly-on-tarmac wreck: vertical node oscillation is damped by
          // ground contact so the chassis can actually lock dead-still.
          n.vy *= Math.exp(-11.0 * h);
        }
        const hSpdSq = n.vx * n.vx + n.vz * n.vz;
        if (hSpdSq > 1e-12 && hSpdSq < 36) {
          const hSpd = Math.sqrt(hSpdSq);
          const nextSpd = hSpd > stictionDecel ? hSpd - stictionDecel : 0;
          const scale = nextSpd / hSpd;
          n.vx *= scale;
          n.vz *= scale;
        }
      }

      if (Math.abs(limpYawExcess) > 0.02) {
        // Yaw damping while limping: drive force through bent/broken
        // suspension otherwise spins the wreck endlessly (Hugo's drift).
        const rx = n.x - this.cabinCenterX;
        const rz = n.z - this.cabinCenterZ;
        n.vx -= limpYawExcess * rz * limpYawDampK;
        n.vz -= -limpYawExcess * rx * limpYawDampK;
      }

      // No node may leave faster than the crash that created it: the old
      // per-axis 110 m/s clamp allowed 190 m/s (684 km/h) catapults.
      // External interaction caps node speed at 10 m/s: a settled wreck
      // carries residual ±35 m/s beam-vibration velocities (positions
      // stable, normally masked by stiction); uncapped they would shake
      // the grabbed panel. A grab/throw never needs faster nodes.
      const nodeSpeedCap = this.externalInteractionActive
        ? Math.max(
            10,
            Math.hypot(this.prevWorldCabinVx, this.prevWorldCabinVz) * 1.35 + 4
          )
        : this.targetSpeedKmh < 120
          ? 110
          : Math.max(56, (this.targetSpeedKmh / 3.6) * 1.45 + 15);
      const nodeSpeedSq = n.vx * n.vx + n.vy * n.vy + n.vz * n.vz;
      if (nodeSpeedSq > nodeSpeedCap * nodeSpeedCap) {
        const vScale = nodeSpeedCap / Math.sqrt(nodeSpeedSq);
        n.vx *= vScale;
        n.vy *= vScale;
        n.vz *= vScale;
      }
      n.prevX = n.x;
      n.prevZ = n.z;
      n.x += n.vx * h;
      n.y += n.vy * h;
      n.z += n.vz * h;
    }

    if (impactAgeNow > 0.085) {
      this.stepAxialDamping(impactAgeNow);
    }
    this.stepNonInversionAndRoof();
  }

  private stepAxialDamping(impactAgeNow: number): void {
    const postEntryT = clamp((impactAgeNow - 0.085) / 0.16, 0, 1);
    const beams = this.beams;
    const bCaches = this.beamCaches;
    const bLen = beams.length;
    for (let i = 0; i < bLen; i++) {
      const b = beams[i];
      if (b.broken) continue;
      const bc = bCaches[i];
      if (bc.isWheelHubBeam) continue;
      const na = bc.na;
      const nb = bc.nb;
      const dx = nb.x - na.x;
      const dy = nb.y - na.y;
      const dz = nb.z - na.z;
      const dSq = dx * dx + dy * dy + dz * dz;
      if (dSq < 1e-8) continue;
      const invD = 1 / Math.sqrt(dSq);
      const nx = dx * invD;
      const ny = dy * invD;
      const nz = dz * invD;
      const relV = (nb.vx - na.vx) * nx + (nb.vy - na.vy) * ny + (nb.vz - na.vz) * nz;
      const baseAlpha = postEntryT * (0.055 + b.plasticDeform * 0.22);
      const alpha = clamp(baseAlpha * (relV > 0 ? 1.5 : 0.65), 0, 0.26);
      if (alpha < 0.005) continue;
      const invSum = na.invMass + nb.invMass;
      if (invSum <= 1e-9) continue;
      const jImp = (relV * alpha) / invSum;
      const da = jImp * na.invMass;
      const db = jImp * nb.invMass;
      na.vx += nx * da; na.vy += ny * da; na.vz += nz * da;
      nb.vx -= nx * db; nb.vy -= ny * db; nb.vz -= nz * db;
    }
  }

  private stepNonInversionAndRoof(): void {
    const pose = this.livePose;
    const extremeT = clamp((this.targetSpeedKmh - 180) / 120, 0, 1);
    const fwdX = pose.fx;
    const fwdY = pose.fy;
    const fwdZ = pose.fz;
    const nonInv = this.nonInvPairs;
    for (let i = 0; i < nonInv.length; i++) {
      const p = nonInv[i];
      const nF = p.nF;
      const nB = p.nB;
      const minGap = p.restGap * (p.baseFrac - extremeT * p.extremeSlope);
      const gap = (nF.x - nB.x) * fwdX + (nF.y - nB.y) * fwdY + (nF.z - nB.z) * fwdZ;
      if (gap < minGap) {
        const corr = minGap - gap;
        const invWSum = 1 / (nF.invMass + nB.invMass);
        const cF = corr * nF.invMass * invWSum;
        const cB = corr * nB.invMass * invWSum;
        nF.x += cF * fwdX; nF.y += cF * fwdY; nF.z += cF * fwdZ;
        nB.x -= cB * fwdX; nB.y -= cB * fwdY; nB.z -= cB * fwdZ;
        const relVf = (nB.vx - nF.vx) * fwdX + (nB.vy - nF.vy) * fwdY + (nB.vz - nF.vz) * fwdZ;
        if (relVf > 0) {
          const jImp = relVf * invWSum;
          const jF = jImp * nF.invMass;
          const jB = jImp * nB.invMass;
          nF.vx += jF * fwdX; nF.vy += jF * fwdY; nF.vz += jF * fwdZ;
          nB.vx -= jB * fwdX; nB.vy -= jB * fwdY; nB.vz -= jB * fwdZ;
        }
      }
    }

    const upX = pose.ux;
    const upY = pose.uy;
    const upZ = pose.uz;
    const rTop = this.roofTopNodes;
    const rBot = this.roofBotNodes;
    const roofExtremeT = clamp((this.targetSpeedKmh - 140) / 100, 0, 1);
    const minEnd = 0.17 - roofExtremeT * 0.07;
    const minMid = 0.22 - roofExtremeT * 0.09;
    for (let k = 0; k < 12; k++) {
      const nTop = rTop[k];
      const nBot = rBot[k];
      const minRoofH = k < 3 || k >= 9 ? minEnd : minMid;
      const hGap = (nTop.x - nBot.x) * upX + (nTop.y - nBot.y) * upY + (nTop.z - nBot.z) * upZ;
      if (hGap < minRoofH) {
        const corr = minRoofH - hGap;
        const invWSum = 1 / (nTop.invMass + nBot.invMass);
        const cT = corr * nTop.invMass * invWSum;
        const cB = corr * nBot.invMass * invWSum;
        nTop.x += cT * upX; nTop.y += cT * upY; nTop.z += cT * upZ;
        nBot.x -= cB * upX; nBot.y -= cB * upY; nBot.z -= cB * upZ;
      }
    }
  }

  private stepGroundAndBarrier(
    h: number,
    wallZ: number,
    impactType: ImpactType,
    uprightWeight: number,
    wheelMask: number
  ): void {
    if (impactType === 'offset40-low') this.stepOffsetLowTrolley(h);
    this.substepWallHit = false;
    this.substepHitSumX = 0;
    this.substepHitSumY = 0;
    this.substepHitSumZ = 0;
    this.substepHitCount = 0;
    if (impactType === 'ramp' && this.cabinCenterY > 1.38) {
      this.rampWasAirborne = true;
    }

    const nodes = this.nodes;
    const nLen = nodes.length;
    const nwCorner = this.nodeWheelCorner;
    const nwRad = this.nodeWheelRadius;
    const nSupCode = this.nodeWheelSupportCode;
    const wallDmgInc = impactType === 'ramp' ? 0.012 : 0.055;
    const h60 = h * 60;
    const powG84 = Math.pow(0.84, h60);
    const powG90 = Math.pow(0.90, h60);
    const powG93 = Math.pow(0.93, h60);

    for (let i = 0; i < nLen; i++) {
      const n = nodes[i];
      if (this.collideNodeWithBarrier(n, wallZ)) {
        this.substepWallHit = true;
        this.substepHitSumX += n.x;
        this.substepHitSumY += n.y;
        this.substepHitSumZ += n.z;
        this.substepHitCount++;
        n.damage = Math.min(1, n.damage + wallDmgInc);
      }

      const cornerIdx = nwCorner[i];
      const missingWheelHere =
        wheelMask !== 0 &&
        (cornerIdx >= 0
          ? (wheelMask & (1 << cornerIdx)) !== 0
          : n.iy === 0 && this.isNodeMissingWheelByCode(nSupCode[i], wheelMask));
      // Impact solver ground: lane heightfield on the Grid (gated to
      // the suspension zone / axle-breaker lane so the 1000+ Hz node
      // loop stays cheap elsewhere), terrain on Lago, flat otherwise.
      const groundY = this.forestMapMode
          ? forestGroundHeightAt(n.x, n.z)
          : this.enableWorldObstacles &&
            ((n.x > 175 && n.x < 282 && n.z > 0 && n.z < 92) ||
              (Math.abs(n.x - PERMANENT_OBSTACLE_LANES.bumps) < 4 &&
                n.z > GRID_MAP_SPEC.wallFrontZ - 8 &&
                n.z < GRID_MAP_SPEC.wallFrontZ + 12))
          ? sampleWorldGroundHeight(n.x, n.z)
          : 0;
      // Severe wreck: floor nodes may sag to ry-0.13 (belly on tarmac)
      // instead of being held at ry-0.08, which capped the downward fold.
      const sagSev =
        this.impactType === 'full' ||
        this.impactType === 'offset40' ||
        this.impactType === 'small25' ||
        this.impactType === 'pole'
          ? clamp((this.targetSpeedKmh - 85) / 15, 0, 1)
          : 0;
      const minY =
        groundY +
        (cornerIdx >= 0
          ? missingWheelHere ? 0.06 : nwRad[i] * 0.72
          : n.iy === 0 && missingWheelHere
            ? 0.055
            : n.iy === 0 && uprightWeight > 0.6
              ? Math.max(0.08 - 0.02 * sagSev, n.ry - (0.08 + 0.035 * sagSev))
              : 0.075);
      if (n.y < minY) {
        const slamDown = -n.vy;
        n.y = minY;
        if (n.vy < 0) {
          n.vy = -n.vy * (n.iy === 2 ? 0.14 : 0.12);
          if (slamDown > 2.2 && this.rampWasAirborne && this.cabinCenterY < 1.32) {
            this.hasGroundSlamAfterRoll = true;
          }
          if (slamDown > 3.2) {
            const impactDmg = clamp((slamDown - 3.0) * 0.055, 0.02, 0.35);
            n.damage = Math.min(1, n.damage + impactDmg);
            n.abrasion = Math.min(1, n.abrasion + impactDmg * 1.4);
            if (n.iy === 2 && slamDown > 4.2) {
              this.impactShakeIntensity = Math.max(this.impactShakeIntensity, clamp(slamDown / 14, 0.35, 1.4));
              const hSpdSq = n.vx * n.vx + n.vz * n.vz;
              if (hSpdSq > 100) {
                this.emitScrapeSpark(n.x, 0.09, n.z, n.vx * 0.4, 2.6, n.vz * 0.4, clamp(Math.sqrt(hSpdSq) / 22, 0.4, 1.5));
              }
            }
          }
        }
        const isScrapingMetal = (cornerIdx < 0 && (n.iy >= 1 || uprightWeight < 0.55)) || missingWheelHere;
        if (isScrapingMetal) {
          const slideSpdSq = n.vx * n.vx + n.vz * n.vz;
          const minScrape = missingWheelHere ? 2.4 : 3.2;
          if (slideSpdSq > minScrape * minScrape) {
            const slideSpeed = Math.sqrt(slideSpdSq);
            n.abrasion = Math.min(1, n.abrasion + Math.min(0.012, slideSpeed * h * 0.14));
            const sparkThresh = missingWheelHere ? 2.5 : 3.4;
            if (slideSpeed > sparkThresh) {
              const excess = slideSpeed - sparkThresh;
              this.emitScrapeSpark(
                n.x,
                groundY + (missingWheelHere ? 0.06 : 0.08),
                n.z,
                -n.vx * 0.3 + (n.rx >= 0 ? 1.2 : -1.2),
                0.85 + Math.min(2.6, excess * 0.16),
                -n.vz * 0.3,
                clamp(excess / 16.0, 0.18, 1.45)
              );
            }
          }
        }
        const dragPow = missingWheelHere
          ? powG84
          : n.iy >= 1 || uprightWeight < 0.55
            ? powG90
            : powG93;
        n.vx *= dragPow;
        n.vz *= dragPow;
      }
    }
  }

  private stepMdbImpact(h: number, trolley: MdbTrolleyState = this.mdb): void {
    // Low face (Side Impact Low): only the sill node row sits in the
    // 0.10-0.62 m band, so the door/B-pillar load path above it and
    // the floor crossmembers carry part of each impulse (below).
    // Without that distribution the sill alone trips the car into a
    // 35 deg roll + 60 deg yaw spin, nothing like the reference.
    const isLowFace = trolley.faceYMax <= 0.65;
    trolley.x += trolley.vx * h;
    trolley.wheelSpinRad += (-trolley.vx * h) / trolley.wheelRadiusM;
    trolley.vx *= Math.exp(-(isLowFace ? 1.55 : 1.1) * h);
    const mdbInvMass = 1 / trolley.mass;
    const honeyFaceX = trolley.x - trolley.halfX + trolley.crushM * 0.42;
    const mdbMaxX = trolley.x + trolley.halfX;
    const mdbMinZ = trolley.z - trolley.halfZ;
    const mdbMaxZ = trolley.z + trolley.halfZ;
    const nodes = this.nodes;
    const nLen = nodes.length;

    for (let i = 0; i < nLen; i++) {
      const n = nodes[i];
      if (n.z >= mdbMinZ && n.z <= mdbMaxZ && n.y >= trolley.faceYMin && n.y <= trolley.faceYMax && n.x >= honeyFaceX && n.x <= mdbMaxX) {
        const pen = n.x - honeyFaceX;
        const honeyYield =
          trolley.crushM < trolley.crushCapM ? (isLowFace ? 0.22 : 0.12) : 0.0;
        n.x -= pen * (1 - honeyYield);
        trolley.x += pen * 0.035;
        const vRel = trolley.vx - n.vx;
        if (vRel < 0) {
          if (trolley.impactSpeedKmh === 0) {
            trolley.impactSpeedKmh = Math.abs(trolley.vx) * 3.6;
          }
          const j = (-1.05 * vRel) / (n.invMass + mdbInvMass);
          n.vx -= j * n.invMass;
          trolley.vx += j * mdbInvMass;
          if (isLowFace && n.iy === 0 && n.ix === 4) {
            // Load path: door frame above + floor crossmember share
            // the sill impulse, so the whole side moves together
            // (intrusion at the door, car slides/pivots credibly).
            const upper = this.getNode(1, n.iz, 4);
            upper.vx -= j * upper.invMass * 0.55;
            upper.x -= pen * 0.3;
            const cross = this.getNode(0, n.iz, 3);
            cross.vx -= j * cross.invMass * 0.3;
          }
          n.vz *= 0.90;
          n.vy *= 0.90;
          trolley.crushM = Math.min(trolley.crushCapM, trolley.crushM + Math.min(isLowFace ? 0.0042 : 0.0028, Math.abs(vRel) * h * (isLowFace ? 0.85 : 0.55)));
          const dmgAdd = Math.min(0.14, Math.abs(vRel) * 0.011);
          n.damage = Math.min(1, n.damage + dmgAdd);
          n.abrasion = Math.min(1, n.abrasion + dmgAdd * 0.95);
          if (Math.abs(n.vz) > 10.0) {
            this.emitScrapeSpark(
              honeyFaceX - 0.03, n.y, n.z,
              -Math.abs(vRel) * 0.32, 1.8, (n.z - trolley.z) * 1.4,
              clamp(Math.abs(n.vz) / 22, 0.4, 1.5)
            );
          }
          this.substepWallHit = true;
          this.substepHitSumX += honeyFaceX;
          this.substepHitSumY += n.y;
          this.substepHitSumZ += n.z;
          this.substepHitCount++;
        }
      }
    }
  }

  private stepPoleConstraints(wallZ: number, impactType: ImpactType): void {
    const poleR = BARRIER_SPEC.poleRadius + 0.045;
    const poleRSq = poleR * poleR;
    const pcx = this.laneOffsetX;
    const pcz = wallZ + BARRIER_SPEC.poleRadius;
    const pNodesA = impactType === 'side-pole' ? this.poleSideNodesA : this.poleCrossNodesA;
    const pNodesB = impactType === 'side-pole' ? this.poleSideNodesB : this.poleCrossNodesB;
    const pLen = pNodesA.length;

    for (let iter = 0; iter < 2; iter++) {
      for (let pi = 0; pi < pLen; pi++) {
        const na = pNodesA[pi];
        const nb = pNodesB[pi];
        const abx = nb.x - na.x;
        const abz = nb.z - na.z;
        const abLenSq = abx * abx + abz * abz;
        if (abLenSq < 1e-6) continue;

        const t = clamp(((pcx - na.x) * abx + (pcz - na.z) * abz) / abLenSq, 0, 1);
        const px = na.x + t * abx;
        const pz = na.z + t * abz;
        const dx = px - pcx;
        const dz = pz - pcz;
        const distSq = dx * dx + dz * dz;

        const straddlesPoleX = (na.x - pcx) * (nb.x - pcx) <= 0;
        let crossZ = pz;
        let crossT = t;
        let crossedBehind = false;
        if (straddlesPoleX && Math.abs(abx) > 1e-4) {
          crossT = clamp((pcx - na.x) / abx, 0, 1);
          crossZ = na.z + crossT * abz;
          const prevCrossZ = na.prevZ + crossT * (nb.prevZ - na.prevZ);
          if (crossZ > pcz - poleR && prevCrossZ <= pcz + 0.25) {
            crossedBehind = true;
          }
        }

        if (distSq < poleRSq || crossedBehind) {
          const dist = Math.sqrt(distSq);
          const useT = crossedBehind ? crossT : t;
          let unx: number;
          let unz: number;
          let pen: number;
          if (crossedBehind && crossZ > pcz - poleR * 0.2) {
            unx = 0;
            unz = -1;
            pen = crossZ - (pcz - poleR);
          } else {
            const safeD = Math.max(1e-4, dist);
            unx = dist > 1e-4 ? dx / safeD : 0;
            unz = dist > 1e-4 ? dz / safeD : -1;
            if (unz > -0.35) {
              unz = -1;
              unx = clamp(dx / poleR, -0.5, 0.5);
              const nL = Math.sqrt(unx * unx + unz * unz) || 1;
              unx /= nL;
              unz /= nL;
            }
            pen = Math.max(0.002, poleR - dist);
          }

          const oneMinusT = 1 - useT;
          const wA = oneMinusT * na.invMass;
          const wB = useT * nb.invMass;
          const wSum = wA + wB;
          if (wSum > 1e-8) {
            const invWSum = 1 / wSum;
            // Side pole: cap the positional correction per substep. The
            // crossedBehind penetration can be tens of cm for a long flank
            // span; projecting it all at once teleported the flank ~60 cm
            // inward in one frame. Bounded correction lets beam forces and
            // whole-car deceleration absorb over the impact duration.
            const penCapped = impactType === 'side-pole' ? Math.min(pen, 0.0055) : pen;
            const corrA = penCapped * wA * invWSum;
            const corrB = penCapped * wB * invWSum;
            na.x += unx * corrA; na.z += unz * corrA;
            nb.x += unx * corrB; nb.z += unz * corrB;

            const vPx = oneMinusT * na.vx + useT * nb.vx;
            const vPz = oneMinusT * na.vz + useT * nb.vz;
            const vn = vPx * unx + vPz * unz;
            const denom = oneMinusT * oneMinusT * na.invMass + useT * useT * nb.invMass;
            if (vn < 0 && denom > 1e-8) {
              const invDenom = 1 / denom;
              const j = -(impactType === 'side-pole' ? 0.90 : 1.02) * vn * invDenom;
              const jA = j * oneMinusT * na.invMass;
              const jB = j * useT * nb.invMass;
              na.vx += jA * unx; na.vz += jA * unz;
              nb.vx += jB * unx; nb.vz += jB * unz;

              const tx = -unz;
              const tz = unx;
              const vt = vPx * tx + vPz * tz;
              const jt = -(impactType === 'side-pole' ? 0.20 : 0.52) * vt * invDenom;
              const jtA = jt * oneMinusT * na.invMass;
              const jtB = jt * useT * nb.invMass;
              na.vx += jtA * tx; na.vz += jtA * tz;
              nb.vx += jtB * tx; nb.vz += jtB * tz;

              const dmgStep = Math.min(0.08, Math.abs(vn) * 0.004);
              na.damage = Math.min(1, na.damage + dmgStep * oneMinusT);
              nb.damage = Math.min(1, nb.damage + dmgStep * useT);
            }
            this.substepWallHit = true;
            this.substepHitSumX += pcx;
            this.substepHitSumY += 0.5 * (na.y + nb.y);
            this.substepHitSumZ += pcz - poleR;
            this.substepHitCount++;
          }
        }
      }
    }

    if (impactType === 'side-pole') {
      this.stepSidePoleInextensibility();
    }
  }

  private stepSidePoleInextensibility(): void {
    const beams = this.beams;
    const bCaches = this.beamCaches;
    const bLen = beams.length;
    for (let iter = 0; iter < 2; iter++) {
      let anyCorrected = false;
      for (let bi = 0; bi < bLen; bi++) {
        const b = beams[bi];
        const bc = bCaches[bi];
        const maxLSq = b.broken ? bc.maxLBrokenSq : bc.maxLIntactSq;
        const na = bc.na;
        const nb = bc.nb;
        const dx = nb.x - na.x;
        const dy = nb.y - na.y;
        const dz = nb.z - na.z;
        const dSq = dx * dx + dy * dy + dz * dz;
        if (dSq > maxLSq && dSq > 1e-10) {
          const wSum = na.invMass + nb.invMass;
          if (wSum <= 1e-8) continue;
          anyCorrected = true;
          const d = Math.sqrt(dSq);
          const excess = d - (b.broken ? bc.maxLBroken : bc.maxLIntact);
          const invD = 1 / d;
          const nx = dx * invD;
          const ny = dy * invD;
          const nz = dz * invD;
          const invWSum = 1 / wSum;
          const cA = excess * na.invMass * invWSum;
          const cB = excess * nb.invMass * invWSum;
          na.x += nx * cA; na.y += ny * cA; na.z += nz * cA;
          nb.x -= nx * cB; nb.y -= ny * cB; nb.z -= nz * cB;
          const relV = (nb.vx - na.vx) * nx + (nb.vy - na.vy) * ny + (nb.vz - na.vz) * nz;
          if (relV > 0) {
            const j = relV * invWSum;
            const jA = j * na.invMass;
            const jB = j * nb.invMass;
            na.vx += jA * nx; na.vy += jA * ny; na.vz += jA * nz;
            nb.vx -= jB * nx; nb.vy -= jB * ny; nb.vz -= jB * nz;
          }
        }
      }
      if (!anyCorrected) break;
    }
  }

  /**
   * Extreme-stretch guard for every impact type (side-pole keeps its
   * stricter 1.18x projection): an intact beam may fold, crush and tear,
   * but it may never exceed 2.2-2.6x its rest length. Without this, a node
   * caught by contact projection stretched its panel into a multi-metre
   * sheet while the beam force alone took frames to pull it back.
   * Positional correction + removal of separating velocity is purely
   * dissipative, so it cannot add energy to the wreck.
   */
  private stepExtremeInextensibility(): void {
    const beams = this.beams;
    const bCaches = this.beamCaches;
    // Three Gauss-Seidel passes: correcting one beam can re-stretch a
    // neighbour corrected earlier in the same pass.
    for (let iter = 0; iter < 3; iter++) {
    for (let bi = 0; bi < beams.length; bi++) {
      const b = beams[bi];
      if (b.broken) continue;
      const bc = bCaches[bi];
      const na = bc.na;
      const nb = bc.nb;
      const dx = nb.x - na.x;
      const dy = nb.y - na.y;
      const dz = nb.z - na.z;
      const dSq = dx * dx + dy * dy + dz * dz;
      const extremeRatio = this.targetSpeedKmh >= 160 ? 2.2 : 2.6;
      const maxL = b.initLen * extremeRatio;
      if (dSq <= maxL * maxL || dSq <= 1e-10) continue;
      const wSum = na.invMass + nb.invMass;
      if (wSum <= 1e-8) continue;
      const d = Math.sqrt(dSq);
      const excess = d - maxL;
      const invD = 1 / d;
      const nx = dx * invD;
      const ny = dy * invD;
      const nz = dz * invD;
      const invWSum = 1 / wSum;
      const cA = excess * na.invMass * invWSum;
      const cB = excess * nb.invMass * invWSum;
      na.x += nx * cA; na.y += ny * cA; na.z += nz * cA;
      nb.x -= nx * cB; nb.y -= ny * cB; nb.z -= nz * cB;
      const relV = (nb.vx - na.vx) * nx + (nb.vy - na.vy) * ny + (nb.vz - na.vz) * nz;
      if (relV > 0) {
        const j = relV * invWSum;
        const jA = j * na.invMass;
        const jB = j * nb.invMass;
        na.vx += jA * nx; na.vy += jA * ny; na.vz += jA * nz;
        nb.vx -= jB * nx; nb.vy -= jB * ny; nb.vz -= jB * nz;
      }
    }
    }
  }

  private stepBreakGroups(evalDt: number, impactAge: number, impactType: ImpactType, isLateralMode: boolean): void {
    const brokenGroups = this.brokenGroups;
    const intensity = clamp(this.targetSpeedKmh / 95, 0.4, 2.0);
    const nNoseC = this.nNoseC;
    const nNoseUp = this.nNoseUp;
    const nNoseL = this.nNoseL;
    const nNoseR = this.nNoseR;
    const nHubL = this.nHubL;
    const nHubR = this.nHubR;
    const nRearHubL = this.nRearHubL;
    const nRearHubR = this.nRearHubR;
    const nMirrorL = this.nMirrorL;
    const nMirrorR = this.nMirrorR;
    const nRoofC = this.nRoofC;
    const nRearC = this.nRearC;

    const ncdx = nNoseUp.x - this.cabinCenterX;
    const ncdz = nNoseUp.z - this.cabinCenterZ;
    const noseCrush = Math.max(0, this.restNoseToCabinDist - Math.sqrt(ncdx * ncdx + ncdz * ncdz));
    const wNodeFL = this.wNodeFL;
    const wNodeFR = this.wNodeFR;
    const wNodeRL = this.wNodeRL;
    const wNodeRR = this.wNodeRR;

    const leftHubDmg = Math.max(nHubL.damage, this.nHubL3.damage, wNodeFL.damage);
    const rightHubDmg = Math.max(nHubR.damage, this.nHubR3.damage, wNodeFR.damage);
    const rearLeftHubDmg = Math.max(nRearHubL.damage, wNodeRL.damage);
    const rearRightHubDmg = Math.max(nRearHubR.damage, wNodeRR.damage);
    const roofDmg = Math.max(nRoofC.damage, this.nRoofR.damage, this.nRoofL.damage);
    const isAnyRamp =
      impactType === 'ramp' ||
      impactType === 'stunt-jump' ||
      impactType === 'half-ramp' ||
      impactType === 'mega-ramp' ||
      impactType === 'double-wedge';
    const isAirborneRamp = isAnyRamp && !this.hasGroundSlamAfterRoll;
    const rolledOver = isAnyRamp ? this.hasGroundSlamAfterRoll && this.maxRollDeg > 78 : this.maxRollDeg > 78;

    if (impactType === 'ramp' && !this.hasEmittedImpactBurst && this.hasGroundSlamAfterRoll) {
      this.hasEmittedImpactBurst = true;
      this.pendingBursts.push({
        x: this.cabinCenterX,
        y: Math.max(0.35, this.cabinCenterY),
        z: this.cabinCenterZ,
        intensity: clamp(this.targetSpeedKmh / 85, 0.65, 1.8),
        impactType: 'ramp',
      });
    }

    const doorLNode = this.doorLNode;
    const doorRNode = this.doorRNode;
    const doorRLNode = this.doorRLNode;
    const doorRRNode = this.doorRRNode;
    const nAPillarL = this.nAPillarL;
    const nAPillarR = this.nAPillarR;
    const doorSideDmgL = Math.max(doorLNode.damage, doorRLNode.damage, this.nDoorL05.damage);
    const doorSideDmgR = Math.max(doorRNode.damage, doorRRNode.damage, this.nDoorR05.damage);
    const doorRearSideDmgL = Math.max(doorRLNode.damage, this.nDoorRL7.damage, this.nDoorRL06.damage);
    const doorRearSideDmgR = Math.max(doorRRNode.damage, this.nDoorRR7.damage, this.nDoorRR06.damage);
    const dmgScale = this.isSuvFrame ? 1.26 : 1.0;
    const rearZoneDmg = Math.max(
      nRearC.damage,
      this.nRear80.damage,
      this.nRear82.damage,
      this.nRear84.damage,
      this.nRear180.damage,
      this.nRear184.damage
    );

    if (!isAirborneRamp && !brokenGroups.has('grille_F') && impactAge > 0.05 && ((noseCrush > 0.62 && this.targetSpeedKmh >= 105) || (this.targetSpeedKmh >= 125 && nNoseC.damage > 0.72 * dmgScale) || (rolledOver && nNoseC.damage > 0.55 * dmgScale))) {
      const grilleSide = impactType === 'offset40' || impactType === 'small25' ? -1.0 : 0.85;
      this.triggerBreakGroup('grille_F', nNoseC.x, nNoseC.y + 0.16, nNoseC.z - 0.06, nNoseC.vx * 0.55 + grilleSide * Math.min(1.2, intensity), Math.max(0.35, nNoseC.vy * 0.4 + 0.65 * Math.min(1.2, intensity)), nNoseC.vz * 0.45 - 0.85 * Math.min(1.2, intensity), 2.2, 1.8, -1.4, intensity);
    }

    // Hugo 2026-12-23: at 64 km/h the bumper must fold, not tear off.
    // Fascia tear-off is an extreme-energy event, not an NCAP-speed one.
    const shouldBumperTear =
      (impactType === 'full' && this.targetSpeedKmh >= 150 && noseCrush > 1.05) ||
      (impactType === 'pillars' && this.targetSpeedKmh >= 110 && nNoseC.damage > 0.72 * dmgScale) ||
      (impactType === 'blocks' && this.targetSpeedKmh >= 130 && nNoseC.damage > 0.68 * dmgScale) ||
      (isAnyRamp && rolledOver && this.maxRollDeg > 150 && nNoseC.damage > 0.55 * dmgScale) ||
      ((impactType === 'offset40' || impactType === 'small25' || impactType === 'pole' || impactType === 'c2c-headon' || impactType === 'c2c-tbone') && this.targetSpeedKmh >= 135 && (noseCrush > 1.05 || nNoseC.damage > 0.78 * dmgScale));
    if (!isAirborneRamp && !brokenGroups.has('bumper_F') && impactAge > 0.08 && shouldBumperTear) {
      const latKick = impactType === 'offset40' || impactType === 'small25' ? -1.05 : 0.95;
      const impScale = Math.min(1.25, intensity);
      this.triggerBreakGroup('bumper_F', nNoseC.x, nNoseC.y + 0.08, nNoseC.z - 0.08, nNoseC.vx * 0.55 + latKick * impScale, Math.max(0.25, nNoseC.vy * 0.35 + 0.55 * impScale), nNoseC.vz * 0.45 - 1.05 * impScale, 1.4, latKick > 0 ? 1.9 : -1.9, 1.0, intensity);
    }

    const isRearDropRamp = isAnyRamp || impactType === 'step-drop';
    if (!isAirborneRamp && !brokenGroups.has('bumper_R') && impactAge > 0.14 && (rearZoneDmg > 0.58 * dmgScale || (rolledOver && rearZoneDmg > 0.14 * dmgScale) || (isRearDropRamp && this.hasGroundSlamAfterRoll && rearZoneDmg > 0.15 * dmgScale))) {
      const impScale = Math.min(1.25, intensity);
      this.triggerBreakGroup('bumper_R', nRearC.x, Math.max(0.32, nRearC.y), nRearC.z, nRearC.vx * 0.6 - 0.9 * impScale, Math.max(0.2, nRearC.vy * 0.35 + 0.5 * impScale), nRearC.vz * 0.5 - 0.75 * impScale, 1.6, -1.9, 1.2, intensity);
    }

    const hoodNode = this.hoodNode;
    // Hood latch (Hugo 2026-12-26): the latch pops when its own mount is
    // crushed, not at a scripted speed. Measured deformation of the latch
    // support: radiator support pushed toward the firewall + front hood
    // segment compression. The front-segment gate (>0.20) keeps small-
    // overlap corner crush (latch centre untouched) from popping it.
    // At 64 km/h (full/offset/small/pole) strain peaks at 0.11-0.70 <
    // 0.74, so the secondary latch holds and nothing detaches (Euro NCAP
    // contract); beyond that the support is destroyed and the hood opens
    // on its rear hinges, still attached (hinge shear stays extreme-only).
    {
      const lt = nNoseUp; // hood front centre (1,0,2), latch striker
      const lf = this.nHoodFront1; // (1,1,2)
      const segLen = Math.sqrt((lt.x - lf.x) ** 2 + (lt.y - lf.y) ** 2 + (lt.z - lf.z) ** 2);
      const segRest = Math.sqrt((lt.rx - lf.rx) ** 2 + (lt.ry - lf.ry) ** 2 + (lt.rz - lf.rz) ** 2) || 1;
      const segComp = Math.max(0, 1 - segLen / segRest);
      const rad = this.radNode;
      const fw = this.fireWallNode;
      const radLen = Math.sqrt((rad.x - fw.x) ** 2 + (rad.y - fw.y) ** 2 + (rad.z - fw.z) ** 2);
      const radRest = Math.sqrt((rad.rx - fw.rx) ** 2 + (rad.ry - fw.ry) ** 2 + (rad.rz - fw.rz) ** 2);
      const radCrush = Math.max(0, radRest - radLen);
      this.hoodLatchStrain = radCrush + 0.5 * segComp;
      if (this.hoodLatchStrain > this.hoodLatchStrainPeak) {
        this.hoodLatchStrainPeak = this.hoodLatchStrain;
      }
      const latchSupportDestroyed = segComp > 0.2 && this.hoodLatchStrain > 0.74 * dmgScale;
      if (!isAirborneRamp && !brokenGroups.has('hood_latch') && impactAge > 0.04 && (latchSupportDestroyed || (rolledOver && this.maxRollDeg > 140 && hoodNode.damage > 0.42))) {
        this.triggerBreakGroup('hood_latch', hoodNode.x, hoodNode.y, hoodNode.z, 0, 0, 0, 0, 0, 0, intensity);
        this.hingedPanels.hood.angVel = 2.4 * intensity;
      }
    }
    const shouldHoodTearOff =
      brokenGroups.has('hood_latch') &&
      ((this.targetSpeedKmh >= 230 && noseCrush > 1.05 && hoodNode.damage > 0.62) ||
        (impactType === 'pillars' && hoodNode.damage > 0.48) ||
        (impactType === 'ramp' && rolledOver && this.maxRollDeg > 135 && hoodNode.damage > 0.28));
    if (!isAirborneRamp && !brokenGroups.has('hood_hinge') && impactAge > 0.14 && shouldHoodTearOff) {
      const impScale = Math.min(1.25, intensity);
      this.triggerBreakGroup('hood_hinge', hoodNode.x, hoodNode.y + 0.10, hoodNode.z, hoodNode.vx * 0.65 + (this.cabinYawRad >= 0 ? -1.1 : 1.1) * impScale, Math.min(2.1, Math.max(0.55, hoodNode.vy * 0.5 + 1.1 * impScale)), hoodNode.vz * 0.55 - 0.9 * impScale, 2.1, 1.4, -1.8, intensity);
    }

    const nFendL = this.nFendL;
    const nFendR = this.nFendR;
    if (!isAirborneRamp && !brokenGroups.has('fender_L') && impactAge > 0.14 && ((impactType === 'small25' && this.targetSpeedKmh >= 125 && nFendL.damage > 0.72) || (this.targetSpeedKmh >= 230 && nFendL.damage > 0.68) || (impactType === 'pillars' && this.targetSpeedKmh >= 110 && nFendL.damage > 0.72) || (rolledOver && this.maxRollDeg > 150 && nFendL.damage > 0.68))) {
      const impScale = Math.min(1.25, intensity);
      this.triggerBreakGroup('fender_L', nFendL.x, nFendL.y, nFendL.z, nFendL.vx * 0.55 + 1.15 * impScale, Math.max(0.25, nFendL.vy * 0.4 + 0.5 * impScale), nFendL.vz * 0.5 - 0.65, 1.5, 1.9, -1.6, intensity);
    }
    if (!isAirborneRamp && !brokenGroups.has('fender_R') && impactAge > 0.14 && ((this.targetSpeedKmh >= 230 && nFendR.damage > 0.68 && impactType !== 'small25') || (impactType === 'pillars' && this.targetSpeedKmh >= 110 && nFendR.damage > 0.72) || (rolledOver && this.maxRollDeg > 150 && nFendR.damage > 0.68))) {
      const impScale = Math.min(1.25, intensity);
      this.triggerBreakGroup('fender_R', nFendR.x, nFendR.y, nFendR.z, nFendR.vx * 0.55 - 1.15 * impScale, Math.max(0.25, nFendR.vy * 0.4 + 0.5 * impScale), nFendR.vz * 0.5 - 0.65, -1.5, -1.9, 1.6, intensity);
    }

    if (!isAirborneRamp && !brokenGroups.has('headlight_L') && impactAge > 0.055 && nNoseL.damage > 0.78 && (this.targetSpeedKmh >= 120 || (rolledOver && this.maxRollDeg > 150))) {
      const impScale = Math.min(1.25, intensity);
      this.triggerBreakGroup('headlight_L', nNoseL.x, nNoseL.y, nNoseL.z, nNoseL.vx * 0.55 + 1.05 * impScale, Math.max(0.3, nNoseL.vy * 0.4 + 0.65 * impScale), nNoseL.vz * 0.45 - 0.75 * impScale, 2.8, 2.4, -2.0, intensity);
    }
    if (!isAirborneRamp && !brokenGroups.has('headlight_R') && impactAge > 0.055 && nNoseR.damage > 0.78 && (this.targetSpeedKmh >= 120 || (rolledOver && this.maxRollDeg > 150)) && impactType !== 'small25') {
      const impScale = Math.min(1.25, intensity);
      this.triggerBreakGroup('headlight_R', nNoseR.x, nNoseR.y, nNoseR.z, nNoseR.vx * 0.55 - 1.05 * impScale, Math.max(0.3, nNoseR.vy * 0.4 + 0.65 * impScale), nNoseR.vz * 0.45 - 0.75 * impScale, -2.6, -2.4, 2.0, intensity);
    }

    if (!isAirborneRamp && !brokenGroups.has('mirror_L') && impactAge > 0.06 && ((this.targetSpeedKmh >= 110 && (nMirrorL.damage > 0.62 || doorSideDmgL > 0.62)) || (rolledOver && this.maxRollDeg > 150 && nMirrorL.damage > 0.45))) {
      const impScale = Math.min(1.25, intensity);
      this.triggerBreakGroup('mirror_L', nMirrorL.x + 0.05, nMirrorL.y + 0.02, nMirrorL.z, nMirrorL.vx * 0.6 + 1.05 * impScale, Math.max(0.25, nMirrorL.vy * 0.4 + 0.65 * impScale), nMirrorL.vz * 0.55 - 0.35 * impScale, 3.4, 2.8, 2.2, intensity);
    }
    if (!isAirborneRamp && !brokenGroups.has('mirror_R') && impactAge > 0.065 && ((this.targetSpeedKmh >= 110 && (nMirrorR.damage > 0.62 || doorSideDmgR > 0.62)) || (rolledOver && this.maxRollDeg > 150 && nMirrorR.damage > 0.45)) && impactType !== 'small25') {
      const impScale = Math.min(1.25, intensity);
      this.triggerBreakGroup('mirror_R', nMirrorR.x - 0.05, nMirrorR.y + 0.02, nMirrorR.z, nMirrorR.vx * 0.6 - 1.05 * impScale, Math.max(0.25, nMirrorR.vy * 0.4 + 0.65 * impScale), nMirrorR.vz * 0.55 - 0.35 * impScale, -3.2, -2.8, -2.2, intensity);
    }

    const brkFL = this.countBrokenSuspFast(0);
    const brkFR = this.countBrokenSuspFast(1);
    const brkRL = this.countBrokenSuspFast(2);
    const brkRR = this.countBrokenSuspFast(3);
    const wheelSnapL = (this.targetSpeedKmh >= 140 && brkFL >= 4) || (impactType === 'blocks' && this.targetSpeedKmh >= 120 && leftHubDmg > 0.78) || (impactType === 'wedge' && this.targetSpeedKmh >= 120 && leftHubDmg > 0.78) || (impactType === 'pillars' && this.targetSpeedKmh >= 120 && leftHubDmg > 0.82) || (impactType === 'small25' && this.targetSpeedKmh >= 130 && leftHubDmg > 0.85) || (impactType === 'offset40' && this.targetSpeedKmh >= 150 && leftHubDmg > 0.88) || (this.targetSpeedKmh >= 215 && leftHubDmg > 0.92);
    if (!isAirborneRamp && !brokenGroups.has('wheel_FL') && impactAge > 0.055 && wheelSnapL) {
      const impScale = Math.min(1.25, intensity);
      this.triggerBreakGroup('wheel_FL', wNodeFL.x, Math.max(BMW_DIMS.frontWheelRadius + 0.02, wNodeFL.y), wNodeFL.z, wNodeFL.vx * 0.5 + 1.15 + impScale * 0.55, Math.max(0.35, wNodeFL.vy * 0.35 + 0.55 * impScale), wNodeFL.vz * 0.45 - 0.75 * impScale, -5.2 * impScale, 1.6, -1.4, intensity);
    }
    const wheelSnapR = (this.targetSpeedKmh >= 140 && brkFR >= 4) || (impactType === 'blocks' && this.targetSpeedKmh >= 120 && rightHubDmg > 0.78) || (impactType === 'wedge' && this.targetSpeedKmh >= 120 && rightHubDmg > 0.78) || (impactType === 'pillars' && this.targetSpeedKmh >= 120 && rightHubDmg > 0.82) || (this.targetSpeedKmh >= 215 && rightHubDmg > 0.92);
    if (!isAirborneRamp && !brokenGroups.has('wheel_FR') && impactAge > 0.06 && wheelSnapR) {
      const impScale = Math.min(1.25, intensity);
      this.triggerBreakGroup('wheel_FR', wNodeFR.x, Math.max(BMW_DIMS.frontWheelRadius + 0.02, wNodeFR.y), wNodeFR.z, wNodeFR.vx * 0.5 - (1.15 + impScale * 0.55), Math.max(0.35, wNodeFR.vy * 0.35 + 0.55 * impScale), wNodeFR.vz * 0.45 - 0.75 * impScale, -5.0 * impScale, -1.6, 1.4, intensity);
    }
    const wheelSnapRL = (this.targetSpeedKmh >= 150 && brkRL >= 4) || (impactType === 'blocks' && this.targetSpeedKmh >= 130 && rearLeftHubDmg > 0.82) || (rolledOver && this.maxRollDeg > 170 && rearLeftHubDmg > 0.82);
    if (!isAirborneRamp && !brokenGroups.has('wheel_RL') && impactAge > 0.085 && wheelSnapRL) {
      const impScale = Math.min(1.25, intensity);
      this.triggerBreakGroup('wheel_RL', wNodeRL.x, Math.max(BMW_DIMS.rearWheelRadius + 0.02, wNodeRL.y), wNodeRL.z, wNodeRL.vx * 0.5 + 1.25 * impScale, Math.max(0.3, wNodeRL.vy * 0.35 + 0.5 * impScale), wNodeRL.vz * 0.45 - 0.65, -4.6, 1.4, -1.5, intensity);
    }
    const wheelSnapRR = (this.targetSpeedKmh >= 150 && brkRR >= 4) || (impactType === 'blocks' && this.targetSpeedKmh >= 130 && rearRightHubDmg > 0.82) || (rolledOver && this.maxRollDeg > 170 && rearRightHubDmg > 0.82);
    if (!isAirborneRamp && !brokenGroups.has('wheel_RR') && impactAge > 0.09 && wheelSnapRR) {
      const impScale = Math.min(1.25, intensity);
      this.triggerBreakGroup('wheel_RR', wNodeRR.x, Math.max(BMW_DIMS.rearWheelRadius + 0.02, wNodeRR.y), wNodeRR.z, wNodeRR.vx * 0.5 - 1.25 * impScale, Math.max(0.3, wNodeRR.vy * 0.35 + 0.5 * impScale), wNodeRR.vz * 0.45 - 0.65, -4.6, -1.4, 1.5, intensity);
    }

    // During an inward lateral strike OR high-speed straight-on frontal/pole crash (135+ km/h),
    // doors buckle & jam inside the crushed A/B-pillar frame instead of cleanly swinging open or shearing away.
    const struckDoorsPinnedInward = isLateralMode && !rolledOver && !this.chassisSplit.active;
    const frontalDoorsJammed =
      (impactType === 'full' || impactType === 'pole') &&
      !rolledOver &&
      !this.chassisSplit.active &&
      this.targetSpeedKmh >= 80;
    if (!isAirborneRamp && !isLateralMode && !frontalDoorsJammed && !brokenGroups.has('door_L_latch') && impactAge > 0.07 && ((this.targetSpeedKmh >= 115 && (doorSideDmgL > 0.55 || nAPillarL.damage > 0.55)) || (rolledOver && this.maxRollDeg > 150 && doorSideDmgL > 0.45))) {
      this.triggerBreakGroup('door_L_latch', nMirrorL.x, nMirrorL.y, nMirrorL.z - 0.5, 0, 0, 0, 0, 0, 0, intensity);
      this.hingedPanels.doorL.angVel = 3.2 * Math.min(1.3, intensity);
    }
    if (!isAirborneRamp && !frontalDoorsJammed && !brokenGroups.has('door_R_latch') && impactAge > 0.075 && ((this.targetSpeedKmh >= 115 && (doorSideDmgR > 0.55 || nAPillarR.damage > 0.55)) || (rolledOver && this.maxRollDeg > 150 && doorSideDmgR > 0.45))) {
      this.triggerBreakGroup('door_R_latch', nMirrorR.x, nMirrorR.y, nMirrorR.z - 0.5, 0, 0, 0, 0, 0, 0, intensity);
      this.hingedPanels.doorR.angVel = 3.0 * Math.min(1.3, intensity);
    }
    // Localized detachment (Hugo 2026-12-28): a side hit must not pop
    // the trunk — no global peakG trigger, only rear-zone damage.
    if (!isAirborneRamp && !brokenGroups.has('trunk_latch') && impactAge > 0.08 && (rearZoneDmg > 0.34 * dmgScale || (isRearDropRamp && this.hasGroundSlamAfterRoll && rearZoneDmg > 0.10 * dmgScale))) {
      this.triggerBreakGroup('trunk_latch', nRearC.x, nRearC.y, nRearC.z, 0, 0, 0, 0, 0, 0, intensity);
      this.hingedPanels.trunk.angVel = 4.2 * Math.min(1.4, intensity);
    }

    const doorLShear = !struckDoorsPinnedInward && !frontalDoorsJammed && this.targetSpeedKmh >= 135 && ((doorSideDmgL > 0.82 && nAPillarL.damage > 0.72) || doorSideDmgL > 0.94 || (impactType === 'pillars' && doorSideDmgL > 0.72) || (impactType === 'ramp' && rolledOver && this.maxRollDeg > 170 && doorSideDmgL > 0.62));
    if (!isAirborneRamp && !brokenGroups.has('door_L_hinge') && impactAge > 0.16 && doorLShear) {
      const impScale = Math.min(1.25, intensity);
      this.triggerBreakGroup('door_L_hinge', doorLNode.x, doorLNode.y, doorLNode.z, doorLNode.vx * 0.6 + 1.05 * impScale, Math.max(0.2, doorLNode.vy * 0.4 + 0.45 * impScale), doorLNode.vz * 0.55 - 0.45, 1.1, 1.7, -1.4, intensity);
    }
    const doorRShear = !frontalDoorsJammed && this.targetSpeedKmh >= 135 && ((doorSideDmgR > 0.82 && nAPillarR.damage > 0.72) || doorSideDmgR > 0.94 || (impactType === 'pillars' && doorSideDmgR > 0.72) || (impactType === 'ramp' && rolledOver && this.maxRollDeg > 190 && doorSideDmgR > 0.62));
    if (!isAirborneRamp && !brokenGroups.has('door_R_hinge') && impactAge > 0.19 && doorRShear) {
      const impScale = Math.min(1.25, intensity);
      this.triggerBreakGroup('door_R_hinge', doorRNode.x, doorRNode.y, doorRNode.z, doorRNode.vx * 0.6 - 1.05 * impScale, Math.max(0.2, doorRNode.vy * 0.4 + 0.45 * impScale), doorRNode.vz * 0.55 - 0.45, -1.1, -1.7, 1.4, intensity);
    }
    const doorRLShear = !struckDoorsPinnedInward && !frontalDoorsJammed && this.targetSpeedKmh >= 150 && (doorRearSideDmgL > 0.88 || (impactType === 'pillars' && doorRearSideDmgL > 0.72) || (impactType === 'ramp' && rolledOver && this.maxRollDeg > 190 && doorRearSideDmgL > 0.62));
    if (!isAirborneRamp && !brokenGroups.has('door_RL_hinge') && impactAge > 0.20 && doorRLShear) {
      const impScale = Math.min(1.25, intensity);
      this.triggerBreakGroup('door_RL_hinge', doorRLNode.x, doorRLNode.y, doorRLNode.z, doorRLNode.vx * 0.6 + 1.0 * impScale, Math.max(0.2, doorRLNode.vy * 0.4 + 0.42 * impScale), doorRLNode.vz * 0.55 - 0.55, 1.0, 1.6, -1.3, intensity);
    }
    const doorRRShear = !frontalDoorsJammed && this.targetSpeedKmh >= 150 && (doorRearSideDmgR > 0.88 || (impactType === 'pillars' && doorRearSideDmgR > 0.72) || (impactType === 'ramp' && rolledOver && this.maxRollDeg > 210 && doorRearSideDmgR > 0.62));
    if (!isAirborneRamp && !brokenGroups.has('door_RR_hinge') && impactAge > 0.23 && doorRRShear) {
      const impScale = Math.min(1.25, intensity);
      this.triggerBreakGroup('door_RR_hinge', doorRRNode.x, doorRRNode.y, doorRRNode.z, doorRRNode.vx * 0.6 - 1.0 * impScale, Math.max(0.2, doorRRNode.vy * 0.4 + 0.42 * impScale), doorRRNode.vz * 0.55 - 0.55, -1.0, -1.6, 1.3, intensity);
    }
    if (!isAirborneRamp && !brokenGroups.has('trunk_hinge') && impactAge > 0.25 && (rearZoneDmg > 0.92 * dmgScale || (isRearDropRamp && rolledOver && this.maxRollDeg > 160 && rearZoneDmg > 0.18 * dmgScale))) {
      const impScale = Math.min(1.25, intensity);
      const latSign = this.cabinYawRad >= 0 ? 1 : -1;
      this.triggerBreakGroup('trunk_hinge', nRearC.x, nRearC.y + 0.14, nRearC.z - 0.12, nRearC.vx * 0.35 + latSign * 0.75, Math.max(1.15, nRearC.vy * 0.35 + 1.45 * impScale), nRearC.vz * 0.35 - 1.35, 3.4, -1.8 * latSign, 1.5 * latSign, intensity);
    }

    this.stepChassisSplit(evalDt, impactAge, impactType, isAirborneRamp);

    const rollKick = clamp(Math.sin(this.cabinRollRad) * 6.5, -6.5, 6.5);
    // Open hood (Hugo 2026-12-26): once the latch support is crushed the
    // hood really opens on its rear hinges — rest angle grows with how far
    // the latch strain went past the pop threshold (0.30 rad just popped,
    // up to 0.70 rad / ~40 deg when the support is flattened; the front
    // edge stays ahead of the windshield, never through it, and the panel
    // keeps its crown instead of standing up as a flat sheet — Hugo
    // 2026-12-26). While the car still moves, airflow makes it flap.
    const hoodOpenTarget = clamp(0.3 + (this.hoodLatchStrainPeak - 0.74) * 1.1, 0.3, 0.7);
    // Aero flutter while the wreck still moves: frequency and
    // amplitude grow with airflow (speed^2 lift under the panel),
    // gravity torque pulls the panel back toward shut so it
    // battens instead of freezing at a scripted angle.
    const hoodAir = clamp(this.currentSpeedMs / 28, 0, 1);
    const hoodFlap =
      Math.sin(this.simTime * (7 + hoodAir * 9)) * hoodAir * hoodAir * 5.2 +
      this.currentG * 0.04 -
      3.0 * Math.sin(this.hingedPanels.hood.angleRad + 0.12);
    this.stepHingePanel(this.hingedPanels.hood, evalDt, hoodOpenTarget, 0.8, 16, 3.4, hoodFlap);
    this.stepHingePanel(this.hingedPanels.doorL, evalDt, clamp(0.22 + (this.targetSpeedKmh - 55) * 0.0035, 0.20, 0.72), 1.15, 14, 3.2, Math.max(0, rollKick));
    this.stepHingePanel(this.hingedPanels.doorR, evalDt, clamp(0.18 + (this.targetSpeedKmh - 65) * 0.0032, 0.16, 0.65), 1.15, 14, 3.2, Math.max(0, -rollKick));
    this.stepHingePanel(this.hingedPanels.trunk, evalDt, clamp(0.32 + (rolledOver ? 0.55 : 0.22), 0.28, 1.05), 1.35, 16, 3.2, Math.abs(rollKick) * 0.65);

    const nFireC = this.nFireC;
    const nRearRoof = this.nRearRoof;
    const wsStress = nFireC.damage * 0.65 + nRoofC.damage * 0.85 + Math.max(0, noseCrush - 0.34) * 1.1;
    if (!isAirborneRamp && !this.glassBroken.windshield && impactAge > 0.042 && (wsStress > 0.56 || roofDmg > 0.24)) {
      this.shatterGlassPane('windshield', nRoofC.x, nRoofC.y - 0.14, nRoofC.z + 0.36, nRoofC.vx * 0.4, nRoofC.vy * 0.3 + 2.2, nRoofC.vz * 0.3 + 1.8, intensity);
    }
    if (!isAirborneRamp && !this.glassBroken.doorGlassL && impactAge > 0.045 && (doorSideDmgL > (isLateralMode ? 0.16 : 0.28) || nAPillarL.damage > 0.24 || (rolledOver && this.maxRollDeg > 95) || brokenGroups.has('door_L_hinge'))) {
      this.shatterGlassPane('doorGlassL', doorLNode.x + 0.12, doorLNode.y + 0.22, doorLNode.z, doorLNode.vx * 0.35 + (isLateralMode ? -2.2 : 2.8), 2.2, doorLNode.vz * 0.35, intensity);
    }
    if (!isAirborneRamp && !this.glassBroken.doorGlassR && impactAge > 0.058 && (doorSideDmgR > 0.28 || nAPillarR.damage > 0.26 || (rolledOver && this.maxRollDeg > 135) || brokenGroups.has('door_R_hinge'))) {
      this.shatterGlassPane('doorGlassR', doorRNode.x - 0.12, doorRNode.y + 0.22, doorRNode.z, doorRNode.vx * 0.35 - 2.8, 2.2, doorRNode.vz * 0.35, intensity);
    }
    if (!isAirborneRamp && !this.glassBroken.rearGlass && impactAge > 0.075 && (nRearRoof.damage > 0.22 || (rolledOver && this.maxRollDeg > 145) || nRearC.damage > 0.36 || (this.targetSpeedKmh >= 145 && nRoofC.damage > 0.12))) {
      this.shatterGlassPane('rearGlass', nRearRoof.x, nRearRoof.y - 0.08, nRearRoof.z - 0.25, nRearRoof.vx * 0.35, 1.45, nRearRoof.vz * 0.35 - 1.9, intensity);
    }

    const radNode = this.radNode;
    const fireWallNode = this.fireWallNode;
    const engBlockDmg = Math.max(radNode.damage, this.engBlock22.damage, this.engBlock23.damage, this.engBlock21.damage);
    const erdx = radNode.x - fireWallNode.x;
    const erdz = radNode.z - fireWallNode.z;
    const engCrushM = Math.max(0, this.restEngineBayDist - Math.sqrt(erdx * erdx + erdz * erdz));
    if (engBlockDmg > 0.26 || engCrushM > 0.22 || noseCrush > 0.38 || (rolledOver && impactAge > 0.35)) {
      const targetSmoke = clamp(Math.max(engBlockDmg * 1.25, noseCrush * 0.95, rolledOver ? 0.72 : 0), 0.25, 1.0);
      this.engineSmokeIntensity += (targetSmoke - this.engineSmokeIntensity) * (1 - Math.exp(-2.4 * evalDt));
    }
    const severeFireTrigger =
      this.targetSpeedKmh >= 120 &&
      (engBlockDmg > 0.48 ||
        engCrushM > 0.44 ||
        (impactType === 'pillars' && engBlockDmg > 0.36) ||
        (impactType === 'ramp' && this.maxRollDeg > 155 && impactAge > 0.65));
    if (severeFireTrigger && impactAge > 0.22) {
      const targetFire = clamp(0.45 + (this.targetSpeedKmh - 120) * 0.015 + engBlockDmg * 0.35, 0.45, 1.0);
      this.engineFireIntensity += (targetFire - this.engineFireIntensity) * (1 - Math.exp(-1.5 * evalDt));
    }
    this.impactShakeIntensity *= Math.exp(-5.2 * evalDt);
  }

  private stepChassisSplit(evalDt: number, impactAge: number, impactType: ImpactType, isAirborneRamp: boolean): void {
    const cs = this.chassisSplit;
    const speedFactor = clamp(this.targetSpeedKmh / 160, 0.7, 1.9);
    const shouldSplit =
      !cs.active &&
      !isAirborneRamp &&
      ((impactType === 'side-pole' && this.targetSpeedKmh >= 135 && impactAge > 0.04) ||
        (impactType === 'pole' && this.targetSpeedKmh >= 185 && impactAge > 0.055) ||
        (impactType === 'wedge' && this.targetSpeedKmh >= 165 && impactAge > 0.05) ||
        ((impactType === 'pillars' || impactType === 'split-wall') && this.targetSpeedKmh >= 175 && impactAge > 0.055));
    if (shouldSplit) {
      cs.active = true;
      cs.splitZRest = impactType === 'side-pole' ? -0.05 : -0.28;
      cs.splitTime = 0;
      const latSign = impactType === 'side-pole' ? 1.0 : this.cabinYawRad >= 0 ? -1.0 : 1.0;
      cs.rearVelX = latSign * (2.6 + speedFactor * 1.45);
      cs.rearVelY = 1.65 + speedFactor * 0.75;
      cs.rearVelZ = -(2.4 + speedFactor * 1.85);
      cs.rearAngVelX = 0.85 * speedFactor;
      cs.rearAngVelY = latSign * (1.75 + speedFactor * 0.65);
      cs.rearAngVelZ = -latSign * 0.95 * speedFactor;
      this.pendingBursts.push({
        x: this.cabinCenterX,
        y: Math.max(0.45, this.cabinCenterY),
        z: this.cabinCenterZ,
        intensity: clamp(1.35 * speedFactor, 1.1, 2.2),
        impactType,
      });
      for (let sp = 0; sp < 10; sp++) {
        this.emitScrapeSpark(
          this.cabinCenterX + (sp - 4.5) * 0.14,
          Math.max(0.32, this.cabinCenterY - 0.1 + (sp % 3) * 0.18),
          this.cabinCenterZ,
          latSign * (1.5 + (sp % 4) * 1.1),
          1.8 + (sp % 3) * 1.3,
          -1.2 - (sp % 5) * 0.7,
          1.6
        );
      }
    }
    if (cs.active) {
      cs.splitTime += evalDt;
      cs.rearVelY -= 9.81 * evalDt;
      cs.rearOffsetX += cs.rearVelX * evalDt;
      cs.rearOffsetY += cs.rearVelY * evalDt;
      cs.rearOffsetZ += cs.rearVelZ * evalDt;
      cs.rearPitch += cs.rearAngVelX * evalDt;
      cs.rearYaw += cs.rearAngVelY * evalDt;
      cs.rearRoll += cs.rearAngVelZ * evalDt;
      if (cs.rearOffsetY < -0.04) {
        cs.rearOffsetY = -0.04;
        if (cs.rearVelY < -0.8) {
          cs.rearVelY = -cs.rearVelY * 0.24;
          this.emitScrapeSpark(this.cabinCenterX + cs.rearOffsetX, 0.08, this.cabinCenterZ + cs.rearOffsetZ, cs.rearVelX * 0.3, 1.2, cs.rearVelZ * 0.3, 0.9);
        } else {
          cs.rearVelY = 0;
        }
        const friction = Math.exp(-3.4 * evalDt);
        cs.rearVelX *= friction;
        cs.rearVelZ *= friction;
        const angFric42 = Math.exp(-4.2 * evalDt);
        cs.rearAngVelX *= angFric42;
        cs.rearAngVelY *= Math.exp(-3.2 * evalDt);
        cs.rearAngVelZ *= angFric42;
        if (cs.rearVelX * cs.rearVelX + cs.rearVelZ * cs.rearVelZ < 1.44) {
          const settleRot = Math.exp(-3.0 * evalDt);
          cs.rearPitch *= settleRot;
          cs.rearRoll *= settleRot;
        }
      } else {
        const airDamp = Math.exp(-0.35 * evalDt);
        cs.rearAngVelX *= airDamp;
        cs.rearAngVelY *= airDamp;
        cs.rearAngVelZ *= airDamp;
      }
      cs.rearOffsetX = clamp(cs.rearOffsetX, -14, 14);
      cs.rearOffsetZ = clamp(cs.rearOffsetZ, -14, 14);
    }
  }

  public stepPhysicsSubstep(h: number, wallZ: number): void {
    const impactType = this.impactType;
    if (this.impactStartTime < 0) {
      this.stepPreContactSubstep(h, wallZ, impactType);
      return;
    }

    this.simTime += h;
    const isOpenWorldMap = this.forestMapMode;
    const isBarrierScenario =
      !isOpenWorldMap &&
      (impactType === 'full' ||
        impactType === 'offset40' ||
        impactType === 'offset40-low' ||
        impactType === 'offset40-low-wall' ||
        impactType === 'small25' ||
        impactType === 'pole' ||
        impactType === 'side-pole');
    const isLateralMode =
      !isOpenWorldMap &&
      (impactType === 'side-mdb' ||
        impactType === 'side-impact-low' ||
        impactType === 'side-pole' ||
        impactType === 'c2c-tbone');
    const uprightWeight = clamp((this.livePose.uy - 0.35) / 0.45, 0, 1);
    const brokenGroups = this.brokenGroups;
    const wheelMask = brokenGroups.size > 0
      ? (brokenGroups.has('wheel_FL') ? 1 : 0) |
        (brokenGroups.has('wheel_FR') ? 2 : 0) |
        (brokenGroups.has('wheel_RL') ? 4 : 0) |
        (brokenGroups.has('wheel_RR') ? 8 : 0)
      : 0;
    const impactAgePre = this.simTime - this.impactStartTime;
    const onRampLaunchGlobal = !isOpenWorldMap && impactType === 'ramp' && !this.hasGroundSlamAfterRoll;

    this.stepNodeForces(h, impactType, isBarrierScenario, isLateralMode, uprightWeight, wheelMask, impactAgePre, onRampLaunchGlobal);
    if (this.externalInteractionActive && this.externalForceHook) {
      this.externalForceHook(h);
    }
    this.stepBeams(!onRampLaunchGlobal, clamp(this.targetSpeedKmh / 100, 0.5, 1.8));
    this.stepBendingJoints(!isOpenWorldMap && impactType === 'pole');
    this.stepHoodAndPitchGuards(impactType, isBarrierScenario, uprightWeight, impactAgePre);
    this.stepIntegrateAndDamp(h, impactType, isBarrierScenario, uprightWeight, impactAgePre);
    this.stepGroundAndBarrier(h, wallZ, impactType, uprightWeight, wheelMask);

    if (!isOpenWorldMap && impactType === 'side-mdb' && this.mdb.active) {
      this.stepMdbImpact(h);
    }
    if (!isOpenWorldMap && impactType === 'side-impact-low' && this.sideLowTrolley.active) {
      this.stepMdbImpact(h, this.sideLowTrolley);
    }
    if (!isOpenWorldMap && (impactType === 'pole' || impactType === 'side-pole')) {
      this.stepPoleConstraints(wallZ, impactType);
    }
    if (impactType !== 'side-pole' && this.targetSpeedKmh >= 120) {
      this.stepExtremeInextensibility();
    }

    if (this.substepWallHit) {
      const hitCount = this.substepHitCount;
      const hitX = hitCount > 0 ? this.substepHitSumX / hitCount : this.cabinCenterX;
      const hitY = hitCount > 0 ? clamp(this.substepHitSumY / hitCount, 0.25, 1.8) : 0.62;
      const hitZ = hitCount > 0 ? this.substepHitSumZ / hitCount : wallZ - 0.12;
      if (!this.hasEmittedImpactBurst && impactType !== 'ramp') {
        this.hasEmittedImpactBurst = true;
        this.pendingBursts.push({ x: hitX, y: hitY, z: hitZ, intensity: clamp(this.targetSpeedKmh / 90, 0.45, 1.7), impactType });
      } else if (!this.hasEmittedSecondaryBurst && impactAgePre > 0.055 && impactType !== 'ramp') {
        this.hasEmittedSecondaryBurst = true;
        this.pendingBursts.push({ x: hitX, y: hitY + 0.15, z: hitZ, intensity: clamp(this.targetSpeedKmh / 110, 0.35, 1.4), impactType });
      }
    }

    if ((this.breakEvalCounter++ & 1) === 0) {
      this.stepBreakGroups(h * 2, impactAgePre, impactType, isLateralMode);
    }

    this.updateCabinReference();
    const cabN0 = this.cabN0;
    const cabN1 = this.cabN1;
    const cabinVx = 0.5 * (cabN0.vx + cabN1.vx);
    const cabinVz = 0.5 * (cabN0.vz + cabN1.vz);
    const dvx = cabinVx - this.prevWorldCabinVx;
    const dvz = cabinVz - this.prevWorldCabinVz;
    const rawDecel = isLateralMode
      ? Math.sqrt(dvx * dvx + dvz * dvz) / h
      : (this.prevCabinVz - this.carForwardSpeedMs) / h;
    const instG = Math.max(0, rawDecel / 9.81);
    const alphaG = 1 - Math.exp(-h / 0.014);
    this.currentG = this.currentG + (instG - this.currentG) * alphaG;
    if (this.currentG > this.peakG) this.peakG = this.currentG;
    if (this.impactEndTime < 0) {
      if (impactType === 'side-mdb' || impactType === 'side-impact-low') {
        const trolleyVx =
          impactType === 'side-impact-low' ? this.sideLowTrolley.vx : this.mdb.vx;
        if (impactAgePre > 0.075 && Math.abs(trolleyVx - cabinVx) < 0.85) this.impactEndTime = this.simTime;
      } else if (impactType === 'side-pole') {
        if (Math.abs(cabinVz) <= 0.35) this.impactEndTime = this.simTime;
      } else if (this.carForwardSpeedMs <= 0.05) {
        this.impactEndTime = this.simTime;
      }
    }
    this.prevCabinVz = this.carForwardSpeedMs;
    this.prevWorldCabinVx = cabinVx;
    this.prevWorldCabinVz = cabinVz;

    if (this.impactEndTime >= 0 && isBarrierScenario && impactType !== 'side-pole') {
      const frontNoseZ = Math.max(this.nNoseC.z, this.nNoseUp.z, this.nNoseLowL.z);
      this.reboundAfterImpact = Math.max(this.reboundAfterImpact, Math.max(0, wallZ - frontNoseZ));
    }
  }

  public finalizeStepSettle(clampedDt: number): void {
    const isBarrierScenario =
      this.impactType === 'full' ||
      this.impactType === 'offset40' ||
      this.impactType === 'offset40-low' ||
      this.impactType === 'offset40-low-wall' ||
      this.impactType === 'small25' ||
      this.impactType === 'pole' ||
      this.impactType === 'side-pole';
    const driverHoldingPedal =
      this.drivingControls.throttle > 0.08 || this.drivingControls.brake > 0.08;

    // Post-impact engine behaviour: the engine keeps idling after an
    // ordinary crash (Hugo: no more permanent silence until respawn). It
    // only dies on truly extreme hits (fire / huge peak G / very high
    // impact speed), and pressing the throttle restarts/revs it.
    if (this.impactStartTime >= 0) {
      const engineKilled =
        this.engineFireIntensity > 0.35 || this.peakG >= 45 || this.targetSpeedKmh >= 170;
      if (driverHoldingPedal && !engineKilled) {
        // Rev from idle with the pedal, blended with road speed so the
        // tachometer and engine sound answer the throttle while limping.
        const roadRpm = 820 + Math.abs(this.carForwardSpeedMs) * 260;
        const targetRpm = Math.min(
          6800,
          Math.max(
            roadRpm,
            820 + Math.max(this.drivingControls.throttle, this.drivingControls.brake) * 4200
          )
        );
        this.driveRpm += (targetRpm - this.driveRpm) * (1 - Math.exp(-7.0 * clampedDt));
        if (this.driveGear <= 0) this.driveGear = 1;
      } else if (!driverHoldingPedal) {
        const targetPostRpm = engineKilled ? 0 : 820;
        const targetPostBoost = engineKilled ? 0 : -0.55;
        this.driveRpm += (targetPostRpm - this.driveRpm) * (1 - Math.exp(-5.5 * clampedDt));
        if (engineKilled && this.driveRpm < 45) this.driveRpm = 0;
        this.driveBoostBar +=
          (targetPostBoost - this.driveBoostBar) * (1 - Math.exp(-9.0 * clampedDt));
        if (engineKilled && Math.abs(this.carForwardSpeedMs) < 1.2) {
          this.driveGear = 0;
        }
      }
    }

    const minSettleAge = isBarrierScenario ? 1.25 : 2.15;
    if (
      !this.externalInteractionActive &&
      !driverHoldingPedal &&
      this.impactStartTime >= 0 &&
      this.simTime - this.impactStartTime > minSettleAge &&
      this.cabinCenterY < 1.15
    ) {
      const invDt = 1 / Math.max(1e-4, clampedDt);
      const dispSpeed =
        Math.hypot(
          this.cabinCenterX - this.prevSettleX,
          this.cabinCenterY - this.prevSettleY,
          this.cabinCenterZ - this.prevSettleZ
        ) * invDt;
      const yawRate = Math.abs(this.cabinYawRad - this.prevSettleYaw) * invDt;
      // A belly-on-tarmac severe wreck carries ±5 mm frame jitter from
      // residual beam vibration; its ground friction locks it dead-still
      // sooner than a lightly damaged car still rolling on its tires.
      const settleDispLimit = this.targetSpeedKmh >= 85 ? 0.68 : 0.28;
      if (dispSpeed < settleDispLimit && yawRate < 0.22 && Math.abs(this.carForwardSpeedMs) < 0.28) {
        this.settledCalmTime += clampedDt;
        if (this.settledCalmTime >= 0.35) {
          // Hard-zero every node velocity so the crashed chassis locks dead-still with 0.00 m/s idle drift!
          for (const n of this.nodes) {
            n.vx = 0;
            n.vy = 0;
            n.vz = 0;
          }
          if (this.mdb.active) {
            this.mdb.vx = 0;
          }
          if (this.sideLowTrolley.active) {
            this.sideLowTrolley.vx = 0;
          }
          this.currentSpeedMs = 0;
          this.prevCabinVz = 0;
          this.prevWorldCabinVx = 0;
          this.prevWorldCabinVz = 0;
          this.currentG = 0;
          // Engine keeps idling on the wreck unless the hit was extreme.
          const engineKilled =
            this.engineFireIntensity > 0.35 || this.peakG >= 45 || this.targetSpeedKmh >= 170;
          this.driveRpm = engineKilled ? 0 : 820;
          this.driveGear = 0;
          this.phase = 'settled';
          this.updateCabinReference();
        }
      } else {
        this.settledCalmTime = 0;
      }
    } else {
      this.settledCalmTime = 0;
    }
    this.prevSettleX = this.cabinCenterX;
    this.prevSettleY = this.cabinCenterY;
    this.prevSettleZ = this.cabinCenterZ;
    this.prevSettleYaw = this.cabinYawRad;
  }

  private registerExternalImpact(hitX: number, hitY: number, hitZ: number): void {
    if (this.impactStartTime < 0) {
      this.impactStartTime = this.simTime;
      this.impactShakeIntensity = clamp(this.targetSpeedKmh / 85, 0.45, 1.85);
    }
    if (!this.hasEmittedImpactBurst) {
      this.hasEmittedImpactBurst = true;
      this.pendingBursts.push({
        x: hitX,
        y: clamp(hitY, 0.28, 1.6),
        z: hitZ,
        intensity: clamp(this.targetSpeedKmh / 85, 0.55, 1.75),
        impactType: this.impactType,
      });
    } else if (!this.hasEmittedSecondaryBurst && this.simTime - this.impactStartTime > 0.055) {
      this.hasEmittedSecondaryBurst = true;
      this.pendingBursts.push({
        x: hitX,
        y: clamp(hitY + 0.14, 0.35, 1.75),
        z: hitZ,
        intensity: clamp(this.targetSpeedKmh / 105, 0.4, 1.45),
        impactType: this.impactType,
      });
    }
  }

  /**
   * Coupled 1000 Hz Dual-BMW Car-to-Car Soft-Body Solver (MPDB 50% Offset Head-On & T-Bone Side Impact).
   * Both BMWs run full 118-node / 650-beam elasto-plastic deformation simultaneously with zero tunneling!
   */
  public static stepCarToCar(
    carA: SoftBodyCarPhysics,
    carB: SoftBodyCarPhysics,
    dt: number
  ): void {
    if (
      (carA.phase === 'idle' || carA.phase === 'settled') &&
      (carB.phase === 'idle' || carB.phase === 'settled')
    ) {
      return;
    }
    const clampedDt = Math.min(0.05, Math.max(0.0001, dt));
    const wallZ = GRID_MAP_SPEC.wallFrontZ;

    // 1. Pre-Impact Coordinated Approach right up to physical surface contact (zero pre-impact gap!)
    const aApproaching = carA.phase === 'accelerating' || carA.phase === 'cruising';
    const bApproaching = carB.phase === 'accelerating' || carB.phase === 'cruising';
    if (aApproaching || bApproaching) {
      let aMinX = Infinity, aMaxX = -Infinity, aMinZ = Infinity, aMaxZ = -Infinity;
      for (let i = 0; i < carA.nodes.length; i++) {
        const n = carA.nodes[i];
        if (n.x < aMinX) aMinX = n.x;
        if (n.x > aMaxX) aMaxX = n.x;
        if (n.z < aMinZ) aMinZ = n.z;
        if (n.z > aMaxZ) aMaxZ = n.z;
      }
      let bMinX = Infinity, bMaxX = -Infinity, bMinZ = Infinity, bMaxZ = -Infinity;
      for (let i = 0; i < carB.nodes.length; i++) {
        const n = carB.nodes[i];
        if (n.x < bMinX) bMinX = n.x;
        if (n.x > bMaxX) bMaxX = n.x;
        if (n.z < bMinZ) bMinZ = n.z;
        if (n.z > bMaxZ) bMaxZ = n.z;
      }
      const gapX = Math.max(0, Math.max(aMinX - bMaxX, bMinX - aMaxX));
      const gapZ = Math.max(0, Math.max(aMinZ - bMaxZ, bMinZ - aMaxZ));
      const gap = Math.hypot(gapX, gapZ);

      // Transition seamlessly right as bumper/door skins meet (gap <= 0.05m) with ZERO phantom overlap jump!
      if (gap > 0.05) {
        const relSpd = Math.max(
          1,
          Math.hypot(carA.approachVx - carB.approachVx, carA.approachVz - carB.approachVz)
        );
        const dtUse = Math.min(clampedDt, Math.max(0.0002, (gap - 0.025) / relSpd));
        const advanceCar = (car: SoftBodyCarPhysics) => {
          const dx = car.approachVx * dtUse;
          const dz = car.approachVz * dtUse;
          for (let i = 0; i < car.nodes.length; i++) {
            const n = car.nodes[i];
            n.prevX = n.x;
            n.prevZ = n.z;
            n.x += dx;
            n.z += dz;
            n.vx = car.approachVx;
            n.vz = car.approachVz;
          }
          car.rigidTravelZ += dz;
          car.simTime += dtUse;
          const spd = Math.hypot(car.approachVx, car.approachVz);
          car.currentSpeedMs = spd;
          car.prevCabinVz = spd;
          car.prevWorldCabinVx = car.approachVx;
          car.prevWorldCabinVz = car.approachVz;
          car.computeDrivetrainFromSpeed(spd, spd > 1 ? 1.0 : 0.0, dtUse);
          car.updateCabinReference();
        };
        advanceCar(carA);
        advanceCar(carB);
        return;
      }

      // Transition BOTH vehicles simultaneously into LIVE 1000-1800 Hz coupled soft-body impact!
      const enterImpact = (car: SoftBodyCarPhysics) => {
        for (let i = 0; i < car.nodes.length; i++) {
          const n = car.nodes[i];
          n.prevX = n.x;
          n.prevZ = n.z;
          n.vx = car.approachVx;
          n.vy = 0;
          n.vz = car.approachVz;
        }
        const spd = Math.hypot(car.approachVx, car.approachVz);
        car.currentSpeedMs = spd;
        car.prevCabinVz = spd;
        car.prevWorldCabinVx = car.approachVx;
        car.prevWorldCabinVz = car.approachVz;
        car.phase = 'impact';
      };
      enterImpact(carA);
      enterImpact(carB);
    }

    // 2. Coupled 1000–1800 Hz Elasto-Plastic Substep Loop + Progressive Mutual Vehicle-to-Vehicle Contact
    // Same time budget as step(): the per-substep cost fed to the plan
    // is both cars summed, so the pair predicts <= ~12 ms together.
    const maxSpdKmh = Math.max(carA.targetSpeedKmh, carB.targetSpeedKmh);
    const plan = impactSolverPlan(
      clampedDt,
      maxSpdKmh,
      carA.solverMsPerSubstepEma + carB.solverMsPerSubstepEma,
      false
    );
    const h = plan.h;
    const solverT0 = performance.now();
    for (let s = 0; s < plan.substeps; s++) {
      if (carA.phase === 'impact') carA.stepPhysicsSubstep(h, wallZ);
      if (carB.phase === 'impact') carB.stepPhysicsSubstep(h, wallZ);
      SoftBodyCarPhysics.resolveVehicleContact(carA, carB, h);
    }
    const solverElapsedMs = performance.now() - solverT0;
    if (carA.impactStartTime >= 0 || carB.impactStartTime >= 0) {
      // Store half the combined cost on each car so their sum stays
      // the measured pair cost for the next plan.
      carA.recordSolverCost(solverElapsedMs / 2, plan.substeps);
      carB.recordSolverCost(solverElapsedMs / 2, plan.substeps);
    }
    carA.lastSolverSubsteps = plan.substeps;
    carB.lastSolverSubsteps = plan.substeps;
    carA.lastSolverSimDtMs = plan.simDt * 1000;
    carB.lastSolverSimDtMs = plan.simDt * 1000;
    carA.lastSolverBudgeted = plan.budgeted;
    carB.lastSolverBudgeted = plan.budgeted;

    if (carA.phase === 'impact') carA.finalizeStepSettle(plan.simDt);
    if (carB.phase === 'impact') carB.finalizeStepSettle(plan.simDt);
  }

  private static resolveVehicleContact(
    carA: SoftBodyCarPhysics,
    carB: SoftBodyCarPhysics,
    h: number
  ): void {
    const nodesA = carA.nodes;
    const nodesB = carB.nodes;
    let aMinX = Infinity, aMaxX = -Infinity, aMinZ = Infinity, aMaxZ = -Infinity;
    for (let i = 0; i < nodesA.length; i++) {
      const n = nodesA[i];
      if (n.x < aMinX) aMinX = n.x;
      if (n.x > aMaxX) aMaxX = n.x;
      if (n.z < aMinZ) aMinZ = n.z;
      if (n.z > aMaxZ) aMaxZ = n.z;
    }
    let bMinX = Infinity, bMaxX = -Infinity, bMinZ = Infinity, bMaxZ = -Infinity;
    for (let i = 0; i < nodesB.length; i++) {
      const n = nodesB[i];
      if (n.x < bMinX) bMinX = n.x;
      if (n.x > bMaxX) bMaxX = n.x;
      if (n.z < bMinZ) bMinZ = n.z;
      if (n.z > bMaxZ) bMaxZ = n.z;
    }
    const pad = 0.22;
    if (
      aMaxX + pad < bMinX ||
      bMaxX + pad < aMinX ||
      aMaxZ + pad < bMinZ ||
      bMaxZ + pad < aMinZ
    ) {
      return;
    }

    let anyContact = false;
    let hitSumX = 0;
    let hitSumY = 0;
    let hitSumZ = 0;
    let hitCount = 0;

    // Layer 1: Progressive Physical Outer-Hull Surface Contact (zero phantom air-gap jump at t=0!)
    // Any node penetrating the other car's live deformed outer skin receives a continuous spring-damper
    // contact force + equal-and-opposite reaction distributed into the nearest touched skin nodes of the other car!
    const resolveHullSurface = (src: SoftBodyCarPhysics, dst: SoftBodyCarPhysics) => {
      const p = dst.livePose;
      let minLx = Infinity, maxLx = -Infinity;
      let minLy = Infinity, maxLy = -Infinity;
      let minLz = Infinity, maxLz = -Infinity;
      const dNodes = dst.nodes;
      for (let i = 0; i < dNodes.length; i++) {
        const dn = dNodes[i];
        if (dn.zone === 'wheelHub') continue;
        const rx = dn.x - p.x;
        const ry = dn.y - p.y;
        const rz = dn.z - p.z;
        const lx = rx * p.rx + ry * p.ry + rz * p.rz;
        const ly = rx * p.ux + ry * p.uy + rz * p.uz;
        const lz = rx * p.fx + ry * p.fy + rz * p.fz;
        if (lx < minLx) minLx = lx;
        if (lx > maxLx) maxLx = lx;
        if (ly < minLy) minLy = ly;
        if (ly > maxLy) maxLy = ly;
        if (lz < minLz) minLz = lz;
        if (lz > maxLz) maxLz = lz;
      }
      // Match real outer skin with tiny 0.015 m inset so contact starts smoothly at pen = 0.000 m!
      minLx += 0.015;
      maxLx -= 0.015;
      minLy += 0.02;
      maxLy -= 0.02;
      minLz += 0.015;
      maxLz -= 0.015;
      if (minLx >= maxLx || minLy >= maxLy || minLz >= maxLz) return;

      const sNodes = src.nodes;
      for (let i = 0; i < sNodes.length; i++) {
        const sn = sNodes[i];
        if (sn.zone === 'wheelHub') continue;
        const rx = sn.x - p.x;
        const ry = sn.y - p.y;
        const rz = sn.z - p.z;
        const lx = rx * p.rx + ry * p.ry + rz * p.rz;
        if (lx <= minLx || lx >= maxLx) continue;
        const ly = rx * p.ux + ry * p.uy + rz * p.uz;
        if (ly <= minLy || ly >= maxLy) continue;
        const lz = rx * p.fx + ry * p.fy + rz * p.fz;
        if (lz <= minLz || lz >= maxLz) continue;

        const dNegX = lx - minLx;
        const dPosX = maxLx - lx;
        const dPosY = maxLy - ly;
        const dNegZ = lz - minLz;
        const dPosZ = maxLz - lz;
        let minPen = dNegX;
        let wnx = -p.rx, wny = -p.ry, wnz = -p.rz;
        if (dPosX < minPen) { minPen = dPosX; wnx = p.rx; wny = p.ry; wnz = p.rz; }
        if (dNegZ < minPen) { minPen = dNegZ; wnx = -p.fx; wny = -p.fy; wnz = -p.fz; }
        if (dPosZ < minPen) { minPen = dPosZ; wnx = p.fx; wny = p.fy; wnz = p.fz; }
        if (dPosY < minPen) { minPen = dPosY; wnx = p.ux; wny = p.uy; wnz = p.uz; }

        // Find the 2 closest nodes on dst right at the impact point for local Newton's-3rd-law panel indentation
        let bestIdx = -1;
        let bestDistSq = Infinity;
        let secondIdx = -1;
        let secondDistSq = Infinity;
        for (let j = 0; j < dNodes.length; j++) {
          const dn = dNodes[j];
          if (dn.zone === 'wheelHub') continue;
          const ddx = sn.x - dn.x;
          const ddy = sn.y - dn.y;
          const ddz = sn.z - dn.z;
          const d2 = ddx * ddx + ddy * ddy + ddz * ddz;
          if (d2 < bestDistSq) {
            secondDistSq = bestDistSq;
            secondIdx = bestIdx;
            bestDistSq = d2;
            bestIdx = j;
          } else if (d2 < secondDistSq) {
            secondDistSq = d2;
            secondIdx = j;
          }
        }
        if (bestIdx < 0) continue;
        const dn0 = dNodes[bestIdx];
        const dn1 = secondIdx >= 0 ? dNodes[secondIdx] : dn0;

        // Relative velocity along outward contact normal against local touched patch of dst
        const dstVx = 0.65 * dn0.vx + 0.35 * dn1.vx;
        const dstVy = 0.65 * dn0.vy + 0.35 * dn1.vy;
        const dstVz = 0.65 * dn0.vz + 0.35 * dn1.vz;
        const rvx = sn.vx - dstVx;
        const rvy = sn.vy - dstVy;
        const rvz = sn.vz - dstVz;
        const vn = rvx * wnx + rvy * wny + rvz * wnz;

        // Strictly inelastic progressive contact force (builds smoothly while closing vn < 0, ZERO artificial trampoline bounce when vn >= 0!)
        const effInvMass = sn.invMass + 0.65 * dn0.invMass + 0.35 * dn1.invMass;
        let jNormal = 0;
        if (vn < 0) {
          const fSpring = minPen * 165_000;
          const fDamp = -vn * 1_950;
          const maxImp = (-0.52 * vn) / Math.max(1e-6, effInvMass);
          jNormal = Math.min((fSpring + fDamp) * h, maxImp);
        }

        if (jNormal > 0) {
          sn.vx += wnx * jNormal * sn.invMass;
          sn.vy += wny * jNormal * sn.invMass;
          sn.vz += wnz * jNormal * sn.invMass;
          dn0.vx -= wnx * jNormal * 0.65 * dn0.invMass;
          dn0.vy -= wny * jNormal * 0.65 * dn0.invMass;
          dn0.vz -= wnz * jNormal * 0.65 * dn0.invMass;
          dn1.vx -= wnx * jNormal * 0.35 * dn1.invMass;
          dn1.vy -= wny * jNormal * 0.35 * dn1.invMass;
          dn1.vz -= wnz * jNormal * 0.35 * dn1.invMass;

          // Tangential steel-on-steel friction
          const tx = rvx - vn * wnx;
          const ty = rvy - vn * wny;
          const tz = rvz - vn * wnz;
          const tMag = Math.hypot(tx, ty, tz);
          if (tMag > 1e-4) {
            const jFric = Math.min(tMag / Math.max(1e-6, effInvMass), jNormal * 0.36);
            const fx = (tx / tMag) * jFric;
            const fy = (ty / tMag) * jFric;
            const fz = (tz / tMag) * jFric;
            sn.vx -= fx * sn.invMass;
            sn.vy -= fy * sn.invMass;
            sn.vz -= fz * sn.invMass;
            dn0.vx += fx * 0.65 * dn0.invMass;
            dn0.vy += fy * 0.65 * dn0.invMass;
            dn0.vz += fz * 0.65 * dn0.invMass;
            dn1.vx += fx * 0.35 * dn1.invMass;
            dn1.vy += fy * 0.35 * dn1.invMass;
            dn1.vz += fz * 0.35 * dn1.invMass;
          }
        }

        // Gentle rate-limited overlap compliance (max 3.5mm/ms -> silky progressive panel cave-in, zero pop!)
        const corr = Math.min(minPen * 0.11, 0.0035);
        const wSrc = sn.invMass / Math.max(1e-6, effInvMass);
        const wDst = 1 - wSrc;
        sn.x += wnx * corr * wSrc;
        sn.y += wny * corr * wSrc;
        sn.z += wnz * corr * wSrc;
        dn0.x -= wnx * corr * wDst * 0.65;
        dn0.y -= wny * corr * wDst * 0.65;
        dn0.z -= wnz * corr * wDst * 0.65;
        dn1.x -= wnx * corr * wDst * 0.35;
        dn1.y -= wny * corr * wDst * 0.35;
        dn1.z -= wnz * corr * wDst * 0.35;

        // Gradual stress/damage accumulation proportional to dt (never pops 0->100% on Frame 1!)
        if (vn < -0.6) {
          const dmgAdd = Math.min(0.020, Math.abs(vn) * h * 2.4);
          sn.damage = Math.min(1, sn.damage + dmgAdd);
          dn0.damage = Math.min(1, dn0.damage + dmgAdd * 0.85);
          dn1.damage = Math.min(1, dn1.damage + dmgAdd * 0.50);
          sn.abrasion = Math.min(1, sn.abrasion + dmgAdd * 0.85);
          dn0.abrasion = Math.min(1, dn0.abrasion + dmgAdd * 0.75);

          const txS = rvx - vn * wnx;
          const tyS = rvy - vn * wny;
          const tzS = rvz - vn * wnz;
          const tSpdSq = txS * txS + tyS * tyS + tzS * tzS;
          if (tSpdSq > 100 && Math.random() < 0.25) {
            const sparkI = clamp(Math.sqrt(tSpdSq) / 24, 0.35, 1.45);
            carA.emitScrapeSpark(sn.x, sn.y, sn.z, wnx * 2.8, 2.1, wnz * 2.8, sparkI);
          }
        }

        anyContact = true;
        hitSumX += sn.x;
        hitSumY += sn.y;
        hitSumZ += sn.z;
        hitCount++;
      }
    };

    resolveHullSurface(carA, carB);
    resolveHullSurface(carB, carA);

    // Layer 2: Localized Node-to-Node Metal Contact (tight 0.16 m radius -> prevents node-pair interpenetration smoothly!)
    const rSphere = 0.16;
    const rSq = rSphere * rSphere;
    for (let i = 0; i < nodesA.length; i++) {
      const na = nodesA[i];
      if (na.x + rSphere < bMinX || na.x - rSphere > bMaxX || na.z + rSphere < bMinZ || na.z - rSphere > bMaxZ) {
        continue;
      }
      for (let j = 0; j < nodesB.length; j++) {
        const nb = nodesB[j];
        const dx = na.x - nb.x;
        const dy = na.y - nb.y;
        const dz = na.z - nb.z;
        const dSq = dx * dx + dy * dy + dz * dz;
        if (dSq >= rSq || dSq < 1e-10) continue;

        const d = Math.sqrt(dSq);
        const nx = dx / d;
        const ny = dy / d;
        const nz = dz / d;
        const pen = rSphere - d;
        const invSum = na.invMass + nb.invMass;
        if (invSum <= 1e-9) continue;

        const wA = na.invMass / invSum;
        const wB = nb.invMass / invSum;
        const corr = Math.min(pen * 0.15, 0.003);
        na.x += nx * corr * wA;
        na.y += ny * corr * wA;
        na.z += nz * corr * wA;
        nb.x -= nx * corr * wB;
        nb.y -= ny * corr * wB;
        nb.z -= nz * corr * wB;

        const rvx = na.vx - nb.vx;
        const rvy = na.vy - nb.vy;
        const rvz = na.vz - nb.vz;
        const vn = rvx * nx + rvy * ny + rvz * nz;
        if (vn < 0) {
          const imp = (-0.42 * vn) / invSum;
          na.vx += imp * na.invMass * nx;
          na.vy += imp * na.invMass * ny;
          na.vz += imp * na.invMass * nz;
          nb.vx -= imp * nb.invMass * nx;
          nb.vy -= imp * nb.invMass * ny;
          nb.vz -= imp * nb.invMass * nz;

          const dmgAdd = Math.min(0.016, Math.abs(vn) * h * 2.0);
          na.damage = Math.min(1, na.damage + dmgAdd);
          nb.damage = Math.min(1, nb.damage + dmgAdd);
          na.abrasion = Math.min(1, na.abrasion + dmgAdd * 0.85);
          nb.abrasion = Math.min(1, nb.abrasion + dmgAdd * 0.85);

          anyContact = true;
          hitSumX += 0.5 * (na.x + nb.x);
          hitSumY += 0.5 * (na.y + nb.y);
          hitSumZ += 0.5 * (na.z + nb.z);
          hitCount++;
        }
      }
    }

    // Layer 3: Inner Survival-Cell Anti-Tunneling Guard (guarantees ZERO car-through-car pass-through at 64-300 km/h!)
    const containCoreOBB = (src: SoftBodyCarPhysics, dst: SoftBodyCarPhysics) => {
      const p = dst.livePose;
      let minLx = Infinity, maxLx = -Infinity;
      let minLy = Infinity, maxLy = -Infinity;
      let minLz = Infinity, maxLz = -Infinity;
      let avgVx = 0, avgVy = 0, avgVz = 0;
      const dNodes = dst.nodes;
      for (let i = 0; i < dNodes.length; i++) {
        const dn = dNodes[i];
        avgVx += dn.vx;
        avgVy += dn.vy;
        avgVz += dn.vz;
        if (dn.zone === 'wheelHub') continue;
        const rx = dn.x - p.x;
        const ry = dn.y - p.y;
        const rz = dn.z - p.z;
        const lx = rx * p.rx + ry * p.ry + rz * p.rz;
        const ly = rx * p.ux + ry * p.uy + rz * p.uz;
        const lz = rx * p.fx + ry * p.fy + rz * p.fz;
        if (lx < minLx) minLx = lx;
        if (lx > maxLx) maxLx = lx;
        if (ly < minLy) minLy = ly;
        if (ly > maxLy) maxLy = ly;
        if (lz < minLz) minLz = lz;
        if (lz > maxLz) maxLz = lz;
      }
      const invN = 1 / dNodes.length;
      avgVx *= invN;
      avgVy *= invN;
      avgVz *= invN;

      // Shrink core OBB inward so outer bumpers/doors/fenders crumple deeply (~26 cm) while inner survival cell never tunnels
      minLx += 0.26;
      maxLx -= 0.26;
      minLy += 0.06;
      maxLy -= 0.06;
      minLz += 0.20;
      maxLz -= 0.20;
      if (minLx >= maxLx || minLy >= maxLy || minLz >= maxLz) return;

      const sNodes = src.nodes;
      const dstCabA = dst.getNode(0, 5, 2);
      const dstCabB = dst.getNode(0, 4, 2);
      for (let i = 0; i < sNodes.length; i++) {
        const sn = sNodes[i];
        const rx = sn.x - p.x;
        const ry = sn.y - p.y;
        const rz = sn.z - p.z;
        const lx = rx * p.rx + ry * p.ry + rz * p.rz;
        if (lx <= minLx || lx >= maxLx) continue;
        const ly = rx * p.ux + ry * p.uy + rz * p.uz;
        if (ly <= minLy || ly >= maxLy) continue;
        const lz = rx * p.fx + ry * p.fy + rz * p.fz;
        if (lz <= minLz || lz >= maxLz) continue;

        const dNegX = lx - minLx;
        const dPosX = maxLx - lx;
        const dPosY = maxLy - ly;
        const dNegZ = lz - minLz;
        const dPosZ = maxLz - lz;
        let minPen = dNegX;
        let wnx = -p.rx, wny = -p.ry, wnz = -p.rz;
        if (dPosX < minPen) { minPen = dPosX; wnx = p.rx; wny = p.ry; wnz = p.rz; }
        if (dNegZ < minPen) { minPen = dNegZ; wnx = -p.fx; wny = -p.fy; wnz = -p.fz; }
        if (dPosZ < minPen) { minPen = dPosZ; wnx = p.fx; wny = p.fy; wnz = p.fz; }
        if (dPosY < minPen) { minPen = dPosY; wnx = p.ux; wny = p.uy; wnz = p.uz; }

        const push = Math.min(minPen * 0.24, 0.008);
        sn.x += wnx * push;
        sn.y += wny * push;
        sn.z += wnz * push;

        const vn = (sn.vx - avgVx) * wnx + (sn.vy - avgVy) * wny + (sn.vz - avgVz) * wnz;
        if (vn < 0) {
          const dv = -0.46 * vn;
          sn.vx += wnx * dv;
          sn.vy += wny * dv;
          sn.vz += wnz * dv;
          const react = dv * (sn.mass / 1725) * 0.55;
          dstCabA.vx -= wnx * react;
          dstCabA.vz -= wnz * react;
          dstCabB.vx -= wnx * react;
          dstCabB.vz -= wnz * react;
          sn.damage = Math.min(1, sn.damage + Math.min(0.018, Math.abs(vn) * h * 2.0));
        }
        anyContact = true;
        hitSumX += sn.x;
        hitSumY += sn.y;
        hitSumZ += sn.z;
        hitCount++;
      }
    };

    containCoreOBB(carA, carB);
    containCoreOBB(carB, carA);

    if (anyContact && hitCount > 0) {
      const hx = hitSumX / hitCount;
      const hy = hitSumY / hitCount;
      const hz = hitSumZ / hitCount;
      carA.registerExternalImpact(hx, hy, hz);
      carB.registerExternalImpact(hx, hy, hz);
    }
  }

  public getNodeRestPositions(): Float32Array {
    const out = new Float32Array(this.nodes.length * 3);
    for (let i = 0; i < this.nodes.length; i++) {
      const n = this.nodes[i];
      const i3 = i * 3;
      out[i3] = n.rx;
      out[i3 + 1] = n.ry;
      out[i3 + 2] = n.rz;
    }
    return out;
  }

  public evaluateDeformedPoint(
    rx: number,
    ry: number,
    rz: number,
    out: { x: number; y: number; z: number }
  ): void {
    let iz0 = 0;
    const lastIz = JBEAM_Z_STATIONS.length - 1;
    if (rz >= JBEAM_Z_STATIONS[0]) {
      iz0 = 0;
    } else if (rz <= JBEAM_Z_STATIONS[lastIz]) {
      iz0 = lastIz - 1;
    } else {
      for (let i = 0; i < lastIz; i++) {
        if (rz <= JBEAM_Z_STATIONS[i] && rz >= JBEAM_Z_STATIONS[i + 1]) {
          iz0 = i;
          break;
        }
      }
    }
    const iz1 = iz0 + 1;
    const zA = JBEAM_Z_STATIONS[iz0];
    const zB = JBEAM_Z_STATIONS[iz1];
    const tz = clamp((zA - rz) / Math.max(1e-5, zA - zB), 0, 1);

    const hw = STATION_HALF_WIDTHS[iz0] + (STATION_HALF_WIDTHS[iz1] - STATION_HALF_WIDTHS[iz0]) * tz;
    const yLow = STATION_LOWER_Y[iz0] + (STATION_LOWER_Y[iz1] - STATION_LOWER_Y[iz0]) * tz;
    const yHigh = STATION_UPPER_Y[iz0] + (STATION_UPPER_Y[iz1] - STATION_UPPER_Y[iz0]) * tz;

    const xNorm = clamp(rx / Math.max(0.2, hw), -1, 1);
    const xIdxF = (xNorm + 1) * 2;
    const ix0 = Math.min(3, Math.max(0, Math.floor(xIdxF)));
    const ix1 = ix0 + 1;
    const tx = clamp(xIdxF - ix0, 0, 1);

    const isGreenhouse = ry > yHigh + 0.02 && iz0 >= 4 && iz1 <= 7;
    if (isGreenhouse) {
      const rY0 = ROOF_STATION_Y[iz0] ?? yHigh;
      const rY1 = ROOF_STATION_Y[iz1] ?? yHigh;
      const yRoof = rY0 + (rY1 - rY0) * tz;
      const ty = clamp((ry - yHigh) / Math.max(0.12, yRoof - yHigh), 0, 1);

      const rIx0 = clamp(ix0, 1, 2);
      const rIx1 = clamp(ix1, 2, 3);
      const rTx = clamp((rx / Math.max(0.25, ROOF_HALF_WIDTH[iz0] ?? 0.55) + 1) * 0.5 * 2 - (rIx0 - 1), 0, 1);

      const b00 = this.getNode(1, iz0, ix0);
      const b10 = this.getNode(1, iz0, ix1);
      const b01 = this.getNode(1, iz1, ix0);
      const b11 = this.getNode(1, iz1, ix1);

      const t00 = this.getNode(2, iz0, rIx0);
      const t10 = this.getNode(2, iz0, rIx1);
      const t01 = this.getNode(2, iz1, rIx0);
      const t11 = this.getNode(2, iz1, rIx1);

      const dxBot = this.bilerp(b00.x - b00.rx, b10.x - b10.rx, b01.x - b01.rx, b11.x - b11.rx, tx, tz);
      const dyBot = this.bilerp(b00.y - b00.ry, b10.y - b10.ry, b01.y - b01.ry, b11.y - b11.ry, tx, tz);
      const dzBot = this.bilerp(b00.z - b00.rz, b10.z - b10.rz, b01.z - b01.rz, b11.z - b11.rz, tx, tz);

      const dxTop = this.bilerp(t00.x - t00.rx, t10.x - t10.rx, t01.x - t01.rx, t11.x - t11.rx, rTx, tz);
      const dyTop = this.bilerp(t00.y - t00.ry, t10.y - t10.ry, t01.y - t01.ry, t11.y - t11.ry, rTx, tz);
      const dzTop = this.bilerp(t00.z - t00.rz, t10.z - t10.rz, t01.z - t01.rz, t11.z - t11.rz, rTx, tz);

      out.x = rx + dxBot + (dxTop - dxBot) * ty;
      out.y = ry + dyBot + (dyTop - dyBot) * ty;
      out.z = rz + dzBot + (dzTop - dzBot) * ty;
      return;
    }

    const ty = clamp((ry - yLow) / Math.max(0.15, yHigh - yLow), 0, 1);

    const n000 = this.getNode(0, iz0, ix0);
    const n100 = this.getNode(0, iz0, ix1);
    const n010 = this.getNode(0, iz1, ix0);
    const n110 = this.getNode(0, iz1, ix1);

    const n001 = this.getNode(1, iz0, ix0);
    const n101 = this.getNode(1, iz0, ix1);
    const n011 = this.getNode(1, iz1, ix0);
    const n111 = this.getNode(1, iz1, ix1);

    const dx0 = this.bilerp(n000.x - n000.rx, n100.x - n100.rx, n010.x - n010.rx, n110.x - n110.rx, tx, tz);
    const dy0 = this.bilerp(n000.y - n000.ry, n100.y - n100.ry, n010.y - n010.ry, n110.y - n110.ry, tx, tz);
    const dz0 = this.bilerp(n000.z - n000.rz, n100.z - n100.rz, n010.z - n010.rz, n110.z - n110.rz, tx, tz);

    const dx1 = this.bilerp(n001.x - n001.rx, n101.x - n101.rx, n011.x - n011.rx, n111.x - n111.rx, tx, tz);
    const dy1 = this.bilerp(n001.y - n001.ry, n101.y - n101.ry, n011.y - n011.ry, n111.y - n111.ry, tx, tz);
    const dz1 = this.bilerp(n001.z - n001.rz, n101.z - n101.rz, n011.z - n011.rz, n111.z - n111.rz, tx, tz);

    out.x = rx + dx0 + (dx1 - dx0) * ty;
    out.y = ry + dy0 + (dy1 - dy0) * ty;
    out.z = rz + dz0 + (dz1 - dz0) * ty;
  }

  /**
   * Precomputes exact 8-node JBeam cage indices and normalized trilinear weights for a rest-pose vertex
   * so CarMeshDeformer can deform 400k+ vertices (100% of body, engine, radiator, headlights, interior)
   * at blazing O(1)-per-vertex typed-array speed with zero search overhead per frame.
   * When zoneHint === 'engineBay', vertices inside the front engine bay bind directly to the dedicated
   * internal 3D engine-block / radiator / strut-tower JBeam nodes (iy = 3) + lower subframe rails (iy = 0)!
   */
  public computeSkinBinding(
    rx: number,
    ry: number,
    rz: number,
    zoneHint: 'exterior' | 'engineBay' = 'exterior'
  ): {
    idx: [number, number, number, number, number, number, number, number];
    w: [number, number, number, number, number, number, number, number];
    dmgA: number;
    dmgB: number;
  } {
    const lastIz = JBEAM_Z_STATIONS.length - 1;
    let iz0 = 0;
    let iz1 = 1;
    let tz = 0;

    if (rz >= JBEAM_Z_STATIONS[0]) {
      iz0 = 0;
      iz1 = 1;
      tz = 0;
    } else if (rz <= JBEAM_Z_STATIONS[lastIz]) {
      iz0 = lastIz - 1;
      iz1 = lastIz;
      tz = 1;
    } else {
      for (let i = 0; i < lastIz; i++) {
        if (rz <= JBEAM_Z_STATIONS[i] && rz >= JBEAM_Z_STATIONS[i + 1]) {
          iz0 = i;
          iz1 = i + 1;
          tz = (JBEAM_Z_STATIONS[i] - rz) / Math.max(1e-5, JBEAM_Z_STATIONS[i] - JBEAM_Z_STATIONS[i + 1]);
          break;
        }
      }
    }

    const hw = STATION_HALF_WIDTHS[iz0] + (STATION_HALF_WIDTHS[iz1] - STATION_HALF_WIDTHS[iz0]) * tz;
    const yLow = STATION_LOWER_Y[iz0] + (STATION_LOWER_Y[iz1] - STATION_LOWER_Y[iz0]) * tz;
    const yHigh = STATION_UPPER_Y[iz0] + (STATION_UPPER_Y[iz1] - STATION_UPPER_Y[iz0]) * tz;

    const xNorm = clamp(rx / Math.max(0.2, hw), -1, 1);
    const xIdxF = (xNorm + 1) * 2;
    const ix0 = Math.min(3, Math.max(0, Math.floor(xIdxF)));
    const ix1 = ix0 + 1;
    const tx = clamp(xIdxF - ix0, 0, 1);

    // Dedicated internal 3D Engine Bay / Radiator / Strut Tower JBeam skinning (iy = 0 <-> iy = 3)
    if (zoneHint === 'engineBay' && iz0 >= 1 && iz1 <= 4) {
      const eHw0 = ENGINE_BAY_HALF_W[iz0] ?? 0.50;
      const eHw1 = ENGINE_BAY_HALF_W[iz1] ?? 0.50;
      const eHw = eHw0 + (eHw1 - eHw0) * tz;
      const eY0 = ENGINE_BAY_Y[iz0] ?? 0.52;
      const eY1 = ENGINE_BAY_Y[iz1] ?? 0.52;
      const eYTop = eY0 + (eY1 - eY0) * tz;

      const eXNorm = clamp(rx / Math.max(0.2, eHw), -1, 1);
      const eIx0 = eXNorm < 0 ? 1 : 2;
      const eIx1 = eIx0 + 1;
      const eTx = clamp(eXNorm < 0 ? eXNorm + 1 : eXNorm, 0, 1);
      const eTy = clamp((ry - yLow) / Math.max(0.18, eYTop - yLow), 0, 1);

      const oneMinusTy = 1 - eTy;
      const oneMinusTz = 1 - tz;
      const oneMinusTx = 1 - eTx;
      const nearIx = eXNorm < -0.33 ? 1 : eXNorm > 0.33 ? 3 : 2;

      return {
        idx: [
          this.getNode(0, iz0, eIx0).id,
          this.getNode(0, iz0, eIx1).id,
          this.getNode(0, iz1, eIx0).id,
          this.getNode(0, iz1, eIx1).id,
          this.getNode(3, iz0, eIx0).id,
          this.getNode(3, iz0, eIx1).id,
          this.getNode(3, iz1, eIx0).id,
          this.getNode(3, iz1, eIx1).id,
        ],
        w: [
          oneMinusTy * oneMinusTz * oneMinusTx,
          oneMinusTy * oneMinusTz * eTx,
          oneMinusTy * tz * oneMinusTx,
          oneMinusTy * tz * eTx,
          eTy * oneMinusTz * oneMinusTx,
          eTy * oneMinusTz * eTx,
          eTy * tz * oneMinusTx,
          eTy * tz * eTx,
        ],
        dmgA: this.getNode(3, iz0, nearIx).id,
        dmgB: this.getNode(0, iz0, nearIx).id,
      };
    }

    const dmgA = this.getNode(0, iz0, Math.round(xIdxF)).id;
    const dmgB = this.getNode(1, iz0, Math.round(xIdxF)).id;

    const isGreenhouse = ry > yHigh + 0.02 && iz0 >= 4 && iz1 <= 7;
    if (isGreenhouse) {
      const rY0 = ROOF_STATION_Y[iz0] ?? yHigh;
      const rY1 = ROOF_STATION_Y[iz1] ?? yHigh;
      const yRoof = rY0 + (rY1 - rY0) * tz;
      const ty = clamp((ry - yHigh) / Math.max(0.12, yRoof - yHigh), 0, 1);

      const rIx0 = clamp(ix0, 1, 2);
      const rIx1 = clamp(ix1, 2, 3);
      const rTx = clamp(
        (rx / Math.max(0.25, ROOF_HALF_WIDTH[iz0] ?? 0.55) + 1) * 0.5 * 2 - (rIx0 - 1),
        0,
        1
      );

      const oneMinusTy = 1 - ty;
      const oneMinusTz = 1 - tz;
      const oneMinusTx = 1 - tx;
      const oneMinusRTx = 1 - rTx;

      return {
        idx: [
          this.getNode(1, iz0, ix0).id,
          this.getNode(1, iz0, ix1).id,
          this.getNode(1, iz1, ix0).id,
          this.getNode(1, iz1, ix1).id,
          this.getNode(2, iz0, rIx0).id,
          this.getNode(2, iz0, rIx1).id,
          this.getNode(2, iz1, rIx0).id,
          this.getNode(2, iz1, rIx1).id,
        ],
        w: [
          oneMinusTy * oneMinusTz * oneMinusTx,
          oneMinusTy * oneMinusTz * tx,
          oneMinusTy * tz * oneMinusTx,
          oneMinusTy * tz * tx,
          ty * oneMinusTz * oneMinusRTx,
          ty * oneMinusTz * rTx,
          ty * tz * oneMinusRTx,
          ty * tz * rTx,
        ],
        // Greenhouse vertices read damage/bend from the roof + belt nodes
        // (A-pillar/roof-rail hinge pivots), not the floor: otherwise the
        // roof crease shading never sees the cabin fold.
        dmgA: this.getNode(2, iz0, clamp(Math.round(xIdxF), 1, 3)).id,
        dmgB: this.getNode(1, iz0, Math.round(xIdxF)).id,
      };
    }

    const ty = clamp((ry - yLow) / Math.max(0.15, yHigh - yLow), 0, 1);
    const oneMinusTy = 1 - ty;
    const oneMinusTz = 1 - tz;
    const oneMinusTx = 1 - tx;

    return {
      idx: [
        this.getNode(0, iz0, ix0).id,
        this.getNode(0, iz0, ix1).id,
        this.getNode(0, iz1, ix0).id,
        this.getNode(0, iz1, ix1).id,
        this.getNode(1, iz0, ix0).id,
        this.getNode(1, iz0, ix1).id,
        this.getNode(1, iz1, ix0).id,
        this.getNode(1, iz1, ix1).id,
      ],
      w: [
        oneMinusTy * oneMinusTz * oneMinusTx,
        oneMinusTy * oneMinusTz * tx,
        oneMinusTy * tz * oneMinusTx,
        oneMinusTy * tz * tx,
        ty * oneMinusTz * oneMinusTx,
        ty * oneMinusTz * tx,
        ty * tz * oneMinusTx,
        ty * tz * tx,
      ],
      dmgA,
      dmgB,
    };
  }

  /**
   * Copies all 118 JBeam node displacements, local damage, plastic hinge bend angles, and surface abrasion
   * into flat L1-cache-friendly Float32Arrays once per frame for ultra-fast full-model vertex skinning.
   */
  public fillNodeStateBuffers(
    dispOut: Float32Array,
    dmgOut: Float32Array,
    bendOut?: Float32Array,
    abrasionOut?: Float32Array
  ): void {
    const nodes = this.nodes;
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      const i3 = i * 3;
      dispOut[i3] = n.x - n.rx;
      dispOut[i3 + 1] = n.y - n.ry;
      dispOut[i3 + 2] = n.z - n.rz;
      dmgOut[i] = n.damage;
      if (bendOut) {
        bendOut[i] = n.bendPlasticRad;
      }
      if (abrasionOut) {
        abrasionOut[i] = n.abrasion;
      }
    }
  }

  private bilerp(v00: number, v10: number, v01: number, v11: number, tx: number, tz: number): number {
    const a = v00 + (v10 - v00) * tx;
    const b = v01 + (v11 - v01) * tx;
    return a + (b - a) * tz;
  }

  public getWheelHubState(
    isFront: boolean,
    side: 1 | -1,
    baseX?: number,
    baseY?: number,
    baseZ?: number
  ): WheelHubState {
    const cornerIdx = isFront ? (side === 1 ? 0 : 1) : (side === 1 ? 2 : 3);
    const iz = isFront ? 2 : 7;
    const ixOuter = side === 1 ? 4 : 0;
    const ixRail = side === 1 ? 3 : 1;

    const nLow = this.getNode(0, iz, ixOuter);
    const nRail = this.getNode(0, iz, ixRail);
    const nUp = this.getNode(1, iz, ixOuter);
    const wNode = this.nodes[this.wheelHubNodeIds[cornerIdx]];

    let brokenArms = 0;
    let bentArms = 0;
    for (const bi of this.suspBeamIndices[cornerIdx]) {
      const sb = this.beams[bi];
      if (!sb) continue;
      if (sb.broken) brokenArms++;
      else if (sb.plasticDeform > 0.03) bentArms++;
    }

    const dx = 0.55 * (nLow.x - nLow.rx) + 0.45 * (nRail.x - nRail.rx);
    const dy = 0.55 * (nLow.y - nLow.ry) + 0.45 * (nRail.y - nRail.ry);
    const dz = 0.55 * (nLow.z - nLow.rz) + 0.45 * (nRail.z - nRail.rz);

    const dmg = clamp(Math.max((nLow.damage + nRail.damage) * 0.55, wNode.damage * 0.85, brokenArms * 0.35), 0, 1);

    // Real physical wheel alignment: ONLY bend camber/toe from ACTUAL car-local strut displacement or bent/broken JBeam suspension arms (zero scripted bending!)
    const p = this.livePose;
    const relUpX = nUp.x - nLow.x;
    const relUpY = nUp.y - nLow.y;
    const relUpZ = nUp.z - nLow.z;
    // Project live upper-vs-lower strut vector onto car-local right axis (invariant to 3D roll/pitch/yaw on ramps!)
    const localStrutLat = relUpX * p.rx + relUpY * p.ry + relUpZ * p.rz;
    const restStrutLat = nUp.rx - nLow.rx;
    const realStrutDeflect = localStrutLat - restStrutLat;

    const suspCollapseExtra = brokenArms > 0 ? brokenArms * 0.22 : bentArms > 0 ? bentArms * 0.08 : 0;
    const extraCamber = suspCollapseExtra;
    const extraToe = suspCollapseExtra * 1.15;

    const mechDmg = this.impactStartTime >= 0 ? this.getMechanicalDamageState() : null;
    const wobbleAmp = mechDmg ? mechDmg.wheelWobble[cornerIdx] : 0;
    const wobblePhase = this.simTime * (3.5 + Math.abs(this.carForwardSpeedMs) * 2.4) + cornerIdx * 1.7;
    const wobbleCamber = wobbleAmp > 0.004 ? Math.sin(wobblePhase) * wobbleAmp : 0;
    const wobbleToe = wobbleAmp > 0.004 ? Math.cos(wobblePhase) * wobbleAmp * 0.85 : 0;

    const activeSteer =
      isFront && (this.phase === 'driving' || (this.phase === 'impact' && brokenArms === 0))
        ? this.driveSteerRad + (mechDmg ? mechDmg.steeringPullRad : 0)
        : 0;
    const tuningCamberRad = -side * ((this.suspensionTuning.camberDeg * Math.PI) / 180);
    const camberRad =
      this.phase === 'driving'
        ? tuningCamberRad - side * this.driveRoll * 0.45
        : this.impactStartTime < 0
          ? tuningCamberRad
          : tuningCamberRad + side * clamp(realStrutDeflect * 0.55 + extraCamber, -0.78, 0.78) + wobbleCamber;
    const toeRad =
      this.phase === 'driving'
        ? activeSteer
        : this.impactStartTime < 0
          ? activeSteer
          : isFront
            ? clamp(side * clamp(extraToe, -0.78, 0.78) + activeSteer + wobbleToe, -0.85, 0.85)
            : side * clamp(suspCollapseExtra * 0.7, -0.52, 0.52) + wobbleToe * 0.7;

    const trackAddM = this.suspensionTuning.trackWidthCm / 100;
    const bx = (baseX ?? side * (isFront ? BMW_DIMS.frontTrackHalf : BMW_DIMS.rearTrackHalf)) + side * trackAddM;
    const by = baseY ?? (isFront ? BMW_DIMS.frontWheelRadius : BMW_DIMS.rearWheelRadius);
    const bz = baseZ ?? (isFront ? BMW_DIMS.frontAxleZ : BMW_DIMS.rearAxleZ);

    let worldX: number;
    let worldY: number;
    let worldZ: number;
    if (this.phase === 'driving') {
      // Keep tires planted squarely on the road/bump surface while the sprung body articulates independently above them!
      const nfx = Math.sin(this.driveYaw);
      const nfz = Math.cos(this.driveYaw);
      const nlx = Math.cos(this.driveYaw);
      const nlz = -Math.sin(this.driveYaw);
      worldX = this.driveX + nlx * bx + nfx * bz;
      if (this.wheelGrounded[cornerIdx]) {
        // Even grounded, the hub cannot stretch past full droop
        // below its arch (one Cascade frame measured 7 m when the
        // patch ground fell away under a still-"grounded" corner).
        const p = this.livePose;
        const sprungDeltaY = p.y - 0.65 + p.ry * bx + p.fy * bz;
        worldY = Math.max(
          by + this.wheelGroundY[cornerIdx],
          by + sprungDeltaY - 0.18
        );
      } else {
        // Hugo 2026-12-31: airborne wheel must HANG at full droop
        // under its arch, not stay glued to the ground far below.
        // Before, worldY always followed wheelGroundY, so on the
        // giant Downhill the visual wheel stretched metres below
        // the body (measured up to 19.7 m on Cascade) and the
        // arch-cap min() in the controller rendered it on the
        // ground, wrecking the bodywork look. Hang from the sprung
        // corner (livePose), never below the actual ground.
        const p = this.livePose;
        const sprungDeltaY = p.y - 0.65 + p.ry * bx + p.fy * bz;
        const droopM = this.isSuvFrame ? 0.16 : 0.11;
        worldY = Math.max(
          by + this.wheelGroundY[cornerIdx],
          by + sprungDeltaY - droopM
        );
      }
      worldZ = this.driveZ + nlz * bx + nfz * bz;
    } else if (this.impactStartTime < 0) {
      // Exact rigid pose before physical impact contact (ZERO pre-impact wheel hub jump, tires stay grounded even when lifted/lowered!)
      const p = this.livePose;
      const oy = by - 0.65;
      worldX = p.x + p.rx * bx + p.ux * oy + p.fx * bz;
      worldY = by;
      worldZ = p.z + p.rz * bx + p.uz * oy + p.fz * bz;
    } else {
      // Blend deformed chassis wheel arch position with live physical wheel hub node!
      const pt = { x: 0, y: 0, z: 0 };
      this.evaluateDeformedPoint(bx, by, bz, pt);
      const hubBlend = this.phase === 'impact' || this.phase === 'settled' ? 0.48 : 0;
      worldX = pt.x + (wNode.x - pt.x) * hubBlend;
      worldY = pt.y + (wNode.y - pt.y) * hubBlend;
      worldZ = pt.z + (wNode.z - pt.z) * hubBlend;
    }

    const breakKey: BreakGroupId = isFront
      ? side === 1
        ? 'wheel_FL'
        : 'wheel_FR'
      : side === 1
        ? 'wheel_RL'
        : 'wheel_RR';
    const detached = this.brokenGroups.has(breakKey);

    const suspensionHealth: SuspensionHealth = detached
      ? 'detached'
      : brokenArms >= 1 || dmg > 0.55
        ? 'collapsed'
        : bentArms >= 1 || dmg > 0.22
          ? 'bent'
          : 'intact';

    return {
      worldX,
      worldY,
      worldZ,
      offsetX: dx,
      offsetY: Math.max(0, dy),
      offsetZ: dz,
      yawRad: this.cabinYawRad,
      pitchRad: this.cabinPitchRad,
      rollRad: this.cabinRollRad,
      camberRad,
      toeRad,
      damage: dmg,
      detached,
      suspensionHealth,
      brokenArms,
    };
  }

  /**
   * Computes persistent post-crash mechanical faults purely from live JBeam suspension, tie-rod,
   * engine-bay, and cabin-frame deformation (automatically resets to 100% healthy on Repair!).
   */
  public getMechanicalDamageState(): MechanicalDamageState {
    if (this.impactStartTime < 0) {
      return {
        steeringPullRad: 0,
        cornerSagM: [0, 0, 0, 0],
        wheelDrag: [0, 0, 0, 0],
        wheelWobble: [0, 0, 0, 0],
        drivetrainHealth: 1,
        steeringHealth: 1,
        doorJammedL: false,
        doorJammedR: false,
      };
    }

    const wheelKeys: [BreakGroupId, BreakGroupId, BreakGroupId, BreakGroupId] = [
      'wheel_FL',
      'wheel_FR',
      'wheel_RL',
      'wheel_RR',
    ];
    const cornerSagM: [number, number, number, number] = [0, 0, 0, 0];
    const wheelDrag: [number, number, number, number] = [0, 0, 0, 0];
    const wheelWobble: [number, number, number, number] = [0, 0, 0, 0];
    let tieRodDefL = 0;
    let tieRodDefR = 0;
    let rearDriveLoss = 0;
    let frontSteerLoss = 0;

    for (let c = 0; c < 4; c++) {
      const detached = this.brokenGroups.has(wheelKeys[c]);
      const wNode = this.nodes[this.wheelHubNodeIds[c]];
      let brokenArms = 0;
      let sumPlastic = 0;
      let strutPlastic = 0;
      let tieRodPlastic = 0;
      let halfshaftLoss = 0;
      for (const bi of this.suspBeamIndices[c]) {
        const sb = this.beams[bi];
        if (!sb) continue;
        if (sb.broken) {
          brokenArms++;
          if (sb.role === 'suspTieRod') tieRodPlastic += 0.35;
          if (sb.role === 'suspStrut') strutPlastic += 0.25;
          if (sb.role === 'suspHalfshaft') halfshaftLoss += 0.45;
        } else if (sb.plasticDeform > 0.015) {
          sumPlastic += sb.plasticDeform;
          if (sb.role === 'suspTieRod') tieRodPlastic += sb.plasticDeform;
          if (sb.role === 'suspStrut') strutPlastic += sb.plasticDeform;
          if (sb.role === 'suspHalfshaft') halfshaftLoss += sb.plasticDeform * 0.8;
        }
      }

      const cornerDmg = wNode ? wNode.damage : 0;
      if (detached) {
        cornerSagM[c] = 0.135;
        wheelDrag[c] = 0.90;
        wheelWobble[c] = 0;
      } else {
        cornerSagM[c] = clamp(strutPlastic * 0.48 + brokenArms * 0.042 + cornerDmg * 0.055, 0, 0.125);
        wheelDrag[c] = clamp(brokenArms * 0.24 + sumPlastic * 0.62 + cornerDmg * 0.36, 0, 0.84);
        wheelWobble[c] = clamp(
          brokenArms * 0.055 + sumPlastic * 0.20 + (cornerDmg > 0.20 ? (cornerDmg - 0.20) * 0.16 : 0),
          0,
          0.18
        );
      }

      if (c === 0) {
        tieRodDefL = tieRodPlastic + (detached ? 0.30 : cornerDmg * 0.24);
        frontSteerLoss += detached ? 0.42 : clamp(tieRodPlastic * 0.85 + brokenArms * 0.14, 0, 0.38);
      } else if (c === 1) {
        tieRodDefR = tieRodPlastic + (detached ? 0.30 : cornerDmg * 0.24);
        frontSteerLoss += detached ? 0.42 : clamp(tieRodPlastic * 0.85 + brokenArms * 0.14, 0, 0.38);
      } else {
        rearDriveLoss += detached ? 0.48 : clamp(halfshaftLoss * 0.75 + brokenArms * 0.15, 0, 0.42);
      }
    }

    // Steering pull: positive = pulls left (+X), negative = pulls right (-X)
    const frontRailAsym = this.getNode(0, 1, 3).damage - this.getNode(0, 1, 1).damage;
    const steeringPullRad = clamp(
      (wheelDrag[0] - wheelDrag[1]) * 0.28 +
        (tieRodDefL - tieRodDefR) * 0.36 +
        frontRailAsym * 0.10,
      -0.34,
      0.34
    );

    const engBlockDmg = Math.max(
      this.radNode.damage * 0.45,
      this.engBlock22.damage,
      this.engBlock23.damage,
      this.engBlock21.damage
    );
    const engineLoss = this.engineFireIntensity > 0.35 ? 1.0 : clamp((engBlockDmg - 0.18) * 0.85, 0, 0.78);
    const drivetrainHealth = clamp(1 - Math.max(engineLoss, rearDriveLoss) - Math.min(engineLoss, rearDriveLoss) * 0.35, 0, 1);
    const steeringHealth = clamp(1 - frontSteerLoss, 0.18, 1);

    // Per-side jam: shared center firewall/roof damage alone must not condemn
    // the far door in a side pole (Euro NCAP: far door stays openable).
    const doorJammedL =
      !this.brokenGroups.has('door_L_hinge') &&
      (this.nAPillarL.damage > 0.45 ||
        this.doorLNode.damage > 0.34 ||
        ((this.nFireC.damage > 0.85 || this.nRoofC.damage > 0.80) && this.doorLNode.damage > 0.12));
    const doorJammedR =
      !this.brokenGroups.has('door_R_hinge') &&
      (this.nAPillarR.damage > 0.45 ||
        this.doorRNode.damage > 0.34 ||
        ((this.nFireC.damage > 0.85 || this.nRoofC.damage > 0.80) && this.doorRNode.damage > 0.12));

    return {
      steeringPullRad,
      cornerSagM,
      wheelDrag,
      wheelWobble,
      drivetrainHealth,
      steeringHealth,
      doorJammedL,
      doorJammedR,
    };
  }

  /**
   * Computes O(1) world-space pose for breakable corner rigid anchors (headlightL/R, mirrorL/R)
   * so 87k-vert headlights & wing mirrors follow live corner crumpling with ZERO CPU vertex loops!
   */
  /**
   * Steering-column offset in car-local axes, driven by the actual
   * firewall/dashboard nodes (driver side ix=3): when the crushed side
   * pushes the firewall into the cabin, the column follows it instead of
   * staying in a rigid cabin shell (Hugo 2026-12-23).
   */
  public getSteeringColumnOffset(): { x: number; y: number; z: number } {
    const pose = this.livePose;
    const nodes = [
      this.nodes[this.gridIndex[1][4][3]],
      this.nodes[this.gridIndex[3][4][3]],
      this.nodes[this.gridIndex[0][4][3]],
    ];
    let ox = 0;
    let oy = 0;
    let oz = 0;
    for (const n of nodes) {
      const lx = (n.x - this.cabinCenterX) * pose.rx + (n.y - this.cabinCenterY) * pose.ry + (n.z - this.cabinCenterZ) * pose.rz;
      const ly = (n.x - this.cabinCenterX) * pose.ux + (n.y - this.cabinCenterY) * pose.uy + (n.z - this.cabinCenterZ) * pose.uz;
      const lz = (n.x - this.cabinCenterX) * pose.fx + (n.y - this.cabinCenterY) * pose.fy + (n.z - this.cabinCenterZ) * pose.fz;
      ox += lx - n.rx;
      oy += ly - (n.ry - 0.65);
      oz += lz - n.rz;
    }
    const scale = 0.85 / nodes.length;
    const clampOff = (v: number) => Math.max(-0.38, Math.min(0.38, v * scale));
    return { x: clampOff(ox), y: clampOff(oy), z: clampOff(oz) };
  }

  public getCornerAnchorPose(
    zone: 'headlightL' | 'headlightR' | 'mirrorL' | 'mirrorR' | 'spoiler',
    restX: number,
    restY: number,
    restZ: number
  ): { x: number; y: number; z: number; pitch: number; yaw: number; roll: number; damage: number } {
    const pt = { x: restX, y: restY, z: restZ };
    if (this.phase === 'idle') {
      return { x: restX, y: restY, z: restZ, pitch: 0, yaw: 0, roll: 0, damage: 0 };
    }
    if (
      this.phase === 'accelerating' ||
      this.phase === 'cruising' ||
      this.phase === 'driving' ||
      this.impactStartTime < 0
    ) {
      const p = this.livePose;
      const oy = restY - 0.65;
      return {
        x: p.x + p.rx * restX + p.ux * oy + p.fx * restZ,
        y: p.y + p.ry * restX + p.uy * oy + p.fy * restZ,
        z: p.z + p.rz * restX + p.uz * oy + p.fz * restZ,
        pitch: this.cabinPitchRad,
        yaw: this.cabinYawRad,
        roll: this.cabinRollRad,
        damage: 0,
      };
    }
    this.evaluateDeformedPoint(restX, restY, restZ, pt);
    const isLeft = zone === 'headlightL' || zone === 'mirrorL';
    const side = isLeft ? 1 : -1;
    const nCorner =
      zone === 'headlightL'
        ? this.getNode(1, 0, 4)
        : zone === 'headlightR'
          ? this.getNode(1, 0, 0)
          : zone === 'mirrorL'
            ? this.getNode(1, 4, 4)
            : this.getNode(1, 4, 0);
    const dmg = nCorner.damage;
    const isHL = zone === 'headlightL' || zone === 'headlightR';
    if (zone === 'spoiler') {
      // Active wing anchor: position rides the deformed rear cage
      // (evaluateDeformedPoint above), orientation keeps the cabin
      // pose plus a damage pitch so a crushed rear deck tilts the wing
      // with the wreck instead of floating level.
      const rearDmg = this.getNode(1, 8, 2).damage;
      return {
        x: pt.x,
        y: pt.y,
        z: pt.z,
        pitch: this.cabinPitchRad + rearDmg * 0.3,
        yaw: this.cabinYawRad,
        roll: this.cabinRollRad,
        damage: rearDmg,
      };
    }
    return {
      x: pt.x,
      y: pt.y,
      z: pt.z,
      pitch: isHL ? dmg * 0.34 : dmg * 0.14,
      yaw: this.cabinYawRad + side * dmg * (isHL ? 0.28 : 0.22),
      roll: side * dmg * (isHL ? -0.22 : -0.16),
      damage: dmg,
    };
  }

  public getTelemetry(): CrashTelemetry {
    const noseLow = this.getNode(0, 0, 2);
    const noseUp = this.getNode(1, 0, 2);
    const noseLeft = this.getNode(1, 0, 4);
    const cabinC = this.getNode(0, 5, 2);
    const firewallC = this.getNode(0, 4, 2);
    const rearC = this.getNode(0, 8, 2);
    const hoodMid = this.getNode(1, 2, 2);
    const hoodMidL = this.getNode(1, 2, 3);
    const hoodMidR = this.getNode(1, 2, 1);
    const fenderL = this.getNode(1, 2, 4);
    const fenderR = this.getNode(1, 2, 0);
    const roofFront = this.getNode(2, 5, 2);

    const noseZ = Math.max(noseLow.z, noseUp.z, noseLeft.z);
    const distToWall = Math.max(0, GRID_MAP_SPEC.wallFrontZ - noseZ);

    // Measure true 3D nose-to-cabin crush (handles Offset 40% & Small Overlap 25% yaw cleanly!)
    const currCenterDist = Math.hypot(noseUp.x - cabinC.x, noseUp.z - cabinC.z);
    const restLeftDist = Math.hypot(noseLeft.rx - this.getNode(0, 5, 4).rx, noseLeft.rz - this.getNode(0, 5, 4).rz);
    const currLeftDist = Math.hypot(noseLeft.x - this.getNode(0, 5, 4).x, noseLeft.z - this.getNode(0, 5, 4).z);

    const hasImpacted = this.impactStartTime >= 0;
    const centerCrushCm = hasImpacted ? Math.max(0, (this.restNoseToCabinDist - currCenterDist) * 100) : 0;
    const leftCrushCm = hasImpacted ? Math.max(0, (restLeftDist - currLeftDist) * 100) : 0;
    const frontalCrushCm =
      this.impactType === 'offset40' || this.impactType === 'small25'
        ? Math.max(centerCrushCm, leftCrushCm)
        : centerCrushCm;

    const cabinYShift = cabinC.y - cabinC.ry;
    const peakHoodY = Math.max(hoodMid.y, hoodMidL.y, hoodMidR.y);
    const hoodPeakLiftCm = hasImpacted ? Math.max(0, (peakHoodY - this.restMidHoodY - cabinYShift) * 100) : 0;

    const refMid = this.getNode(0, 2, 2);
    const distL = Math.hypot(fenderL.x - refMid.x, fenderL.z - refMid.z);
    const distR = Math.hypot(fenderR.x - refMid.x, fenderR.z - refMid.z);
    const maxFenderHalfW =
      this.impactType === 'offset40' || this.impactType === 'small25'
        ? Math.max(distL, distR)
        : 0.5 * (distL + distR);
    const fenderFlareCm = hasImpacted ? Math.max(0, (maxFenderHalfW - this.restFenderHalfW) * 100) : 0;

    // Measure true 3D Euro NCAP side door / B-pillar / sill lateral intrusion relative to live cabin centerline
    let sideCrushCm = 0;
    if (hasImpacted) {
      const lp = this.livePose;
      for (const siz of [4, 5, 6] as const) {
        for (const siy of [0, 1] as const) {
          const cNode = this.getNode(siy, siz, 2);
          for (const six of [0, 4] as const) {
            const sNode = this.getNode(siy, siz, six);
            const sideSign = six === 4 ? 1 : -1;
            const restW = Math.abs(sNode.rx - cNode.rx);
            const liveW =
              ((sNode.x - cNode.x) * lp.rx +
                (sNode.y - cNode.y) * lp.ry +
                (sNode.z - cNode.z) * lp.rz) *
              sideSign;
            const crush = Math.max(0, (restW - liveW) * 100);
            if (crush > sideCrushCm) sideCrushCm = crush;
          }
        }
      }
    }

    const currFirewallToRear = Math.hypot(firewallC.x - rearC.x, firewallC.z - rearC.z);
    const longitudinalIntrusionCm = hasImpacted
      ? Math.max(0, (this.restFirewallToRearDist - currFirewallToRear) * 100)
      : 0;
    const cabinIntrusionCm = Math.max(longitudinalIntrusionCm, sideCrushCm);

    const rearLiftCm = hasImpacted ? Math.max(0, (rearC.y - rearC.ry) * 100) : 0;

    let brokenBeams = 0;
    let deformedBeams = 0;
    let maxBeamStressMPa = 0;
    let frontStressSum = 0;
    let frontStressCount = 0;
    for (const b of this.beams) {
      if (b.broken) brokenBeams++;
      else if (b.plasticDeform > 0.015) deformedBeams++;
      if (b.peakStressMPa > maxBeamStressMPa) {
        maxBeamStressMPa = b.peakStressMPa;
      }
      if (
        b.role === 'crashCan' ||
        b.role === 'frontRail' ||
        b.role === 'radCore' ||
        b.role === 'engineMount' ||
        b.role === 'engineBlock' ||
        b.role === 'strutBrace' ||
        b.role === 'hoodSkin' ||
        b.role === 'fenderSkin'
      ) {
        frontStressSum += b.peakStressMPa;
        frontStressCount++;
      }
    }
    const avgFrontStressMPa = frontStressCount > 0 ? frontStressSum / frontStressCount : 0;

    let bentHinges = 0;
    let maxNodeBendRad = 0;
    let chassisBendRad = 0;
    for (const j of this.bendingJoints) {
      if (j.yielded) bentHinges++;
      if (j.plasticBendRad > maxNodeBendRad) {
        maxNodeBendRad = j.plasticBendRad;
      }
      if (
        (j.role === 'frontRailBend' ||
          j.role === 'engineSubframe' ||
          j.role === 'aPillarBend' ||
          j.role === 'sillBend') &&
        j.plasticBendRad > chassisBendRad
      ) {
        chassisBendRad = j.plasticBendRad;
      }
    }

    // Dedicated internal 3D engine bay longitudinal compression (radiator core -> mid-firewall)
    const radC = this.getNode(3, 1, 2);
    const radL = this.getNode(3, 1, 3);
    const midFireC = this.getNode(3, 4, 2);
    const midFireL = this.getNode(3, 4, 3);
    const engCenterComp = hasImpacted
      ? Math.max(0, this.restEngineBayDist - Math.hypot(radC.x - midFireC.x, radC.z - midFireC.z))
      : 0;
    const engLeftComp = hasImpacted
      ? Math.max(0, this.restEngineBayDist - Math.hypot(radL.x - midFireL.x, radL.z - midFireL.z))
      : 0;
    const engineBayCrushCm = Math.max(engCenterComp, engLeftComp) * 100;

    const leftHeadlightDamage = hasImpacted
      ? clamp((this.getNode(1, 0, 4).damage + this.getNode(0, 0, 3).damage) * 0.85 + leftCrushCm / 32, 0, 1)
      : 0;
    const rightHeadlightDamage = hasImpacted
      ? clamp(
          (this.getNode(1, 0, 0).damage + this.getNode(0, 0, 1).damage) * 0.85 +
            (this.impactType === 'small25' ? 0 : centerCrushCm / 38),
          0,
          1
        )
      : 0;
    const headlightDamage = Math.max(leftHeadlightDamage, rightHeadlightDamage);

    const windshieldDamage = hasImpacted
      ? clamp(firewallC.damage * 0.65 + roofFront.damage * 0.75 + Math.max(0, frontalCrushCm - 36) / 80, 0, 1)
      : 0;

    // Authentic pyrotechnic SRS airbag inflation (triggers at t = 22ms only on >=25 km/h / >=11G crashes, NOT 10 km/h parking bumps!)
    const impactElapsed = this.impactStartTime >= 0 ? this.simTime - this.impactStartTime : -1;
    const airbagTriggered =
      impactElapsed >= 0.022 &&
      ((this.targetSpeedKmh >= 25 && this.peakG >= 10) || this.targetSpeedKmh >= 35 || sideCrushCm >= 8);
    const airbagFront = airbagTriggered ? clamp((impactElapsed - 0.022) / 0.034, 0, 1) : 0;
    const sideTriggered =
      airbagTriggered &&
      (this.impactType === 'offset40' ||
        this.impactType === 'small25' ||
        this.impactType === 'side-mdb' ||
        this.impactType === 'side-impact-low' ||
        this.impactType === 'side-pole' ||
        this.impactType === 'c2c-tbone' ||
        this.impactType === 'c2c-headon' ||
        sideCrushCm >= 10 ||
        this.peakG >= 42);
    const airbagSide = sideTriggered ? clamp((impactElapsed - 0.026) / 0.036, 0, 1) : 0;

    const impactDurationMs =
      this.impactStartTime >= 0
        ? ((this.impactEndTime >= 0 ? this.impactEndTime : this.simTime) - this.impactStartTime) * 1000
        : 0;

    // Measure true 3D roof crush across windshield header / A-pillar & B/C-pillar roof rails along cabin local up vector
    const pose = this.livePose;
    let roofCrushCm = 0;
    if (hasImpacted) {
      for (const riz of [4, 5, 6] as const) {
        for (const rix of [1, 2, 3] as const) {
          const rn = this.getNode(2, riz, rix);
          const fn = this.getNode(0, riz, rix);
          const restH = rn.ry - fn.ry;
          const liveH =
            (rn.x - fn.x) * pose.ux +
            (rn.y - fn.y) * pose.uy +
            (rn.z - fn.z) * pose.uz;
          const crush = Math.max(0, (restH - liveH) * 100);
          if (crush > roofCrushCm) roofCrushCm = crush;
        }
      }
    }

    // Count damaged/collapsed/detached suspension corners (0..4)
    let brokenSuspensions = 0;
    for (let c = 0; c < 4; c++) {
      const isF = c < 2;
      const side: 1 | -1 = c % 2 === 0 ? 1 : -1;
      const breakKey: BreakGroupId = isF
        ? side === 1
          ? 'wheel_FL'
          : 'wheel_FR'
        : side === 1
          ? 'wheel_RL'
          : 'wheel_RR';
      let brk = 0;
      for (const bi of this.suspBeamIndices[c]) {
        if (this.beams[bi]?.broken) brk++;
      }
      if (this.brokenGroups.has(breakKey) || brk >= 1) {
        brokenSuspensions++;
      }
    }

    const shatteredWindows =
      (this.glassBroken.windshield ? 1 : 0) +
      (this.glassBroken.doorGlassL ? 1 : 0) +
      (this.glassBroken.doorGlassR ? 1 : 0) +
      (this.glassBroken.rearGlass ? 1 : 0);

    const rollFlips = Math.floor((this.cumulativeRollRad * 180) / Math.PI / 360);

    const mech = this.getMechanicalDamageState();
    const maxCornerSagCm =
      Math.max(mech.cornerSagM[0], mech.cornerSagM[1], mech.cornerSagM[2], mech.cornerSagM[3]) * 100;

    return {
      phase: this.phase,
      impactType: this.impactType,
      hasImpacted,
      speedKmh:
        this.phase === 'driving'
          ? Math.hypot(this.driveVx, this.driveVz) * 3.6
          : Math.abs(this.carForwardSpeedMs) * 3.6,
      targetSpeedKmh: this.targetSpeedKmh,
      distanceToWallM: distToWall,
      frontalCrushCm,
      sideCrushCm,
      hoodPeakLiftCm,
      fenderFlareCm,
      cabinIntrusionCm,
      rearLiftCm,
      yawDeg: (this.cabinYawRad * 180) / Math.PI,
      rollDeg: (this.cabinRollRad * 180) / Math.PI,
      maxRollDeg: this.maxRollDeg,
      rollFlips,
      roofCrushCm,
      peakG: this.peakG,
      currentG: this.currentG,
      impactDurationMs,
      reboundM: this.reboundAfterImpact,
      windshieldDamage,
      headlightDamage,
      leftHeadlightDamage,
      rightHeadlightDamage,
      airbagFront,
      airbagSide,
      brokenBeams,
      deformedBeams,
      maxBeamStressMPa,
      avgFrontStressMPa,
      bentHinges,
      maxNodeBendDeg: (maxNodeBendRad * 180) / Math.PI,
      engineBayCrushCm,
      chassisBendDeg: (chassisBendRad * 180) / Math.PI,
      detachedParts: this.brokenGroups.size,
      brokenSuspensions,
      shatteredWindows,
      engineSmoke: this.engineSmokeIntensity,
      engineFire: this.engineFireIntensity,
      fireActive: this.engineFireIntensity > 0.12,
      rpm: this.phase === 'idle' ? 820 : this.driveRpm,
      gear: this.phase === 'idle' || this.phase === 'settled' ? 0 : this.driveGear,
      throttle:
        this.phase === 'accelerating' || this.phase === 'cruising'
          ? 1
          : this.drivingControls.throttle,
      brake: this.drivingControls.brake,
      steerRad: this.driveSteerRad,
      isReversing: this.driveIsReversing,
      isBraking: this.driveIsBraking,
      boostBar: this.phase === 'idle' || this.phase === 'settled' ? -0.55 : this.driveBoostBar,
      tireSlip: this.phase === 'driving' ? this.driveTireSlip : 0,
      rearWheelSpin: this.phase === 'driving' ? this.driveRearWheelSpin : 0,
      driftAngleDeg: this.phase === 'driving' ? this.driveDriftAngleDeg : 0,
      latG: this.phase === 'driving' ? this.driveLatG : 0,
      longG: this.phase === 'driving' ? this.driveLongG : -this.currentG,
      handbrake: this.drivingControls.handbrake,
      absActive: this.phase === 'driving' && this.driveAbsActive,
      tcsActive: this.phase === 'driving' && this.driveTcsActive,
      worldX: this.cabinCenterX,
      worldZ: this.cabinCenterZ,
      worldYaw: this.cabinYawRad,
      steeringPullDeg: (mech.steeringPullRad * 180) / Math.PI,
      drivetrainHealth: mech.drivetrainHealth,
      maxCornerSagCm,
      doorJammedL: mech.doorJammedL,
      doorJammedR: mech.doorJammedR,
    };
  }
}
