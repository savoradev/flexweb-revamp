export type PaintId =
  | 'isle-of-man'
  | 'frozen-blue'
  | 'toronto-red'
  | 'sao-paulo'
  | 'twilight-purple'
  | 'fire-orange'
  | 'brooklyn-grey'
  | 'black-sapphire'
  | 'alpine-white';

export type CarModelId =
  | 'bmw-m4-gltf'
  | 'bmw-m4-f82'
  | 'bmw-x7-m60i';
export type CarModelVariant = 'g82' | 'f82' | 'x7';
export type ImpactType =
  | 'full'
  | 'offset40'
  | 'small25'
  | 'pole'
  | 'side-mdb'
  | 'side-pole'
  | 'c2c-headon'
  | 'c2c-tbone'
  | 'ramp'
  | 'stunt-jump'
  | 'half-ramp'
  | 'mega-ramp'
  | 'double-wedge'
  | 'pillars'
  | 'blocks'
  | 'wedge'
  | 'bollard'
  | 'split-wall'
  | 'narrow-gate'
  | 'step-drop'
  | 'bumps';

export interface CarModelSpec {
  id: CarModelId;
  variant: CarModelVariant;
  name: string;
  shortLabel: string;
  subtitle: string;
  modelUrl: string;
}

export const CAR_MODELS: CarModelSpec[] = [
  {
    id: 'bmw-m4-gltf',
    variant: 'g82',
    name: 'Apex GT Coupe',
    shortLabel: 'GT Coupe',
    subtitle: 'Twin-Turbo Performance Coupe · Full Soft-Body Chassis',
    modelUrl: '/models/bmw_m4_g82/scene.gltf',
  },
  {
    id: 'bmw-m4-f82',
    variant: 'f82',
    name: 'Apex CS Coupe',
    shortLabel: 'CS Coupe',
    subtitle: 'Track-Tuned Sport Coupe · Carbon Roof · Full Interior',
    modelUrl: '/models/bmw_m4_f82/scene.gltf',
  },
  {
    id: 'bmw-x7-m60i',
    variant: 'x7',
    name: 'Apex V8 SUV',
    shortLabel: 'V8 SUV',
    subtitle: 'Full-Size Twin-Turbo V8 SUV · Heavy-Duty Frame',
    modelUrl: '/models/bmw_x7_m60i.glb',
  },
];

export interface ImpactTypePreset {
  id: ImpactType;
  label: string;
  tag: string;
  description: string;
  category: 'barrier' | 'side' | 'c2c' | 'beamng';
}

export const IMPACT_TYPE_PRESETS: ImpactTypePreset[] = [
  {
    id: 'full',
    label: 'Wall 100%',
    tag: 'Full-Width Rigid Barrier',
    description: 'Full-width solid concrete barrier impact',
    category: 'barrier',
  },
  {
    id: 'offset40',
    label: 'Offset 40%',
    tag: '40% Moderate Overlap',
    description: 'Driver-side 40% offset frontal crash',
    category: 'barrier',
  },
  {
    id: 'small25',
    label: 'Overlap 25%',
    tag: '25% Small Overlap',
    description: 'Severe rigid corner impact outside main rail',
    category: 'barrier',
  },
  {
    id: 'pole',
    label: 'Rigid Pole',
    tag: 'Center Pole Impact',
    description: '40 cm rigid steel pole center impact',
    category: 'barrier',
  },
  {
    id: 'side-mdb',
    label: 'Side Barrier',
    tag: '90° Side Impact Sled',
    description: 'Deformable mobile barrier 90° side impact',
    category: 'side',
  },
  {
    id: 'side-pole',
    label: 'Side Pole',
    tag: '75° Oblique Side Pole',
    description: 'Oblique side slide into rigid steel pole',
    category: 'side',
  },
  {
    id: 'c2c-headon',
    label: 'Car vs Car',
    tag: '50% Offset Head-On',
    description: '50% offset head-on collision between two vehicles',
    category: 'c2c',
  },
  {
    id: 'c2c-tbone',
    label: 'T-Bone',
    tag: 'Intersection Side Crash',
    description: 'Two-vehicle 90° intersection T-Bone impact',
    category: 'c2c',
  },
  {
    id: 'ramp',
    label: 'Rollover Ramp',
    tag: 'Corkscrew Launch',
    description: 'Asymmetric launch ramp for full 3D barrel rolls',
    category: 'beamng',
  },
  {
    id: 'stunt-jump',
    label: 'Jump Ramp',
    tag: 'Big Air Launch',
    description: 'Steep full-width curved ramp for massive air & hard tarmac slam',
    category: 'beamng',
  },
  {
    id: 'half-ramp',
    label: 'Kicker Ramp',
    tag: '1-Side Flip Ramp',
    description: 'Narrow steep 1-wheel kicker ramp for violent side flips',
    category: 'beamng',
  },
  {
    id: 'mega-ramp',
    label: 'Mega Ramp',
    tag: 'Extreme Air 4.2m',
    description: 'Giant steep launch ramp for massive airtime & roof slams',
    category: 'beamng',
  },
  {
    id: 'double-wedge',
    label: 'Double Ramp',
    tag: 'Whip-Roll Kickers',
    description: 'Alternating left-right kicker ramps for violent whip-rolls',
    category: 'beamng',
  },
  {
    id: 'pillars',
    label: 'Concrete Pillars',
    tag: 'Multi-Impact Slalom',
    description: 'Staggered concrete pillars for chained impacts',
    category: 'beamng',
  },
  {
    id: 'blocks',
    label: 'Axle Blocks',
    tag: 'Suspension Breaker',
    description: 'Stepped concrete blocks that shear wheels & axles',
    category: 'beamng',
  },
  {
    id: 'wedge',
    label: 'Steel Wedge',
    tag: 'Deflection Wedge',
    description: 'Angled steel wedge for side deflection & shearing',
    category: 'beamng',
  },
  {
    id: 'bollard',
    label: 'Steel Bollards',
    tag: '5-Post Crash Row',
    description: 'Row of rigid steel bollards that rip front & wheel corners',
    category: 'beamng',
  },
  {
    id: 'split-wall',
    label: 'V-Funnel Wall',
    tag: 'Twin Steel Crusher',
    description: 'Twin angled steel walls that crush both front corners inward',
    category: 'beamng',
  },
  {
    id: 'narrow-gate',
    label: 'Narrow Gate',
    tag: 'Side Shearer',
    description: 'Tight concrete gate that shears both fenders, mirrors & doors',
    category: 'beamng',
  },
  {
    id: 'step-drop',
    label: 'Stair Drop',
    tag: '5-Step Concrete Slam',
    description: 'Stepped concrete ledges that slam suspension & chassis repeatedly',
    category: 'beamng',
  },
  {
    id: 'bumps',
    label: 'Speed Bumps',
    tag: 'Chassis Ripper',
    description: '4 staggered concrete bumps at high speed',
    category: 'beamng',
  },
];

export type CaliperId = 'm-red' | 'm-gold' | 'm-blue';
export type StudioId = 'daylight' | 'dark' | 'midnight';
export type WeatherId = 'clear' | 'rain';

export type GraphicsQualityId = 'auto' | 'low' | 'medium' | 'high' | 'ultra';

export type ResolutionScaleId = 'auto' | '0.5' | '0.75' | '1' | '1.25' | '1.5' | '2';

export const GRAPHICS_QUALITY_PRESETS: ReadonlyArray<{ id: GraphicsQualityId; label: string }> = [
  { id: 'auto', label: 'Auto' },
  { id: 'low', label: 'Low' },
  { id: 'medium', label: 'Medium' },
  { id: 'high', label: 'High' },
  { id: 'ultra', label: 'Ultra' },
];

export const RESOLUTION_SCALE_PRESETS: ReadonlyArray<{ id: ResolutionScaleId; label: string }> = [
  { id: 'auto', label: 'Auto' },
  { id: '0.5', label: '50%' },
  { id: '0.75', label: '75%' },
  { id: '1', label: '100%' },
  { id: '1.25', label: '125%' },
  { id: '1.5', label: '150%' },
  { id: '2', label: '200%' },
];
export type CameraPresetId =
  | 'grid100'
  | 'chase'
  | 'cockpit'
  | 'hood'
  | 'wall-side'
  | 'wall-34'
  | 'hero'
  | 'front'
  | 'side'
  | 'rear'
  | 'wheel'
  | 'overview';
export type LightMode = 'off' | 'drl' | 'full';

export interface CrashSpeedPreset {
  kmh: number;
  label: string;
  tag: string;
}

export const CRASH_SPEED_PRESETS: CrashSpeedPreset[] = [
  { kmh: 10, label: '10 km/h', tag: 'Parking Bump' },
  { kmh: 30, label: '30 km/h', tag: 'Urban' },
  { kmh: 50, label: '50 km/h', tag: 'City Standard' },
  { kmh: 64, label: '64 km/h', tag: 'Lab Standard' },
  { kmh: 100, label: '100 km/h', tag: 'Severe Impact' },
  { kmh: 150, label: '150 km/h', tag: 'Highway' },
  { kmh: 200, label: '200 km/h', tag: 'Extreme' },
  { kmh: 250, label: '250 km/h', tag: 'Top Speed' },
  { kmh: 300, label: '300 km/h', tag: 'Total Destruction' },
];

export const SLOW_MO_PRESETS: Array<{ value: number; label: string }> = [
  { value: 1, label: '1×' },
  { value: 0.25, label: '0.25×' },
  { value: 0.1, label: '0.1×' },
  { value: 0.05, label: '0.05×' },
];

export interface PaintFinish {
  id: PaintId;
  name: string;
  code: string;
  hex: string;
  metalness: number;
  roughness: number;
  clearcoat: number;
  clearcoatRoughness: number;
  sheenColor?: string;
}

export interface CaliperFinish {
  id: CaliperId;
  name: string;
  hex: string;
}

export interface CameraPreset {
  id: CameraPresetId;
  label: string;
  position: [number, number, number];
  target: [number, number, number];
  fov: number;
}

export interface StudioTheme {
  id: StudioId;
  label: string;
  isLightUI: boolean;
  bgHex: string;
  fogHex: string;
  floorHex: string;
  floorRoughness: number;
  floorMetalness: number;
  keyColor: string;
  keyIntensity: number;
  hemiSky: string;
  hemiGround: string;
  hemiIntensity: number;
  rimColor: string;
  rimIntensity: number;
  fillColor: string;
  fillIntensity: number;
  exposure: number;
  envIntensity: number;
}

export interface ShowroomState {
  carModel: CarModelId;
  paint: PaintId;
  caliper: CaliperId;
  studio: StudioId;
  camera: CameraPresetId;
  doorsOpen: boolean;
  lightMode: LightMode;
  hazardsOn: boolean;
  wheelSpin: boolean;
  steerDeg: number;
}

/**
 * Exact 2024 BMW M4 Competition (G82 LCI) real-world dimensions in meters (1:1 scale).
 * Coordinate system: +Z = Front Nose, -Z = Rear Tail, +Y = Up (ground y = 0), +X = Left (driver side LHD).
 * Total length: 4.794 m  (z = -2.397 rear bumper to +2.397 front bumper)
 * Front overhang: 0.870 m -> frontAxleZ = +1.527 m
 * Wheelbase: 2.857 m     -> rearAxleZ  = -1.330 m
 * Rear overhang: 1.067 m -> rearTailZ  = -2.397 m
 * Width (excl. mirrors): 1.887 m -> halfWidth = 0.9435 m
 * Height: 1.393 m
 * Ground clearance: 0.120 m
 * Tires: 275/35 R19 front (OD 0.675 m, r = 0.3375 m), 285/30 R20 rear (OD 0.679 m, r = 0.3395 m)
 */
export const BMW_DIMS = {
  length: 4.794,
  halfLength: 2.397,
  width: 1.887,
  halfWidth: 0.9435,
  height: 1.393,
  wheelbase: 2.857,
  frontOverhang: 0.870,
  rearOverhang: 1.067,
  frontAxleZ: 1.527,
  rearAxleZ: -1.330,
  // Tires sit DEAD FLUSH with the muscular widebody arches (exact 1.887m body width -> halfW 0.9435m)
  frontTrackHalf: 0.785, // outer face = 0.785 + 0.1375 = 0.9225m (flush 5.5mm inside 0.928m front fender!)
  rearTrackHalf: 0.796, // outer face = 0.796 + 0.1425 = 0.9385m (flush 5.0mm inside 0.9435m rear haunch!)
  frontWheelRadius: 0.3375, // 275/35 R19
  rearWheelRadius: 0.3395, // 285/30 R20
  frontRimRadius: 0.270, // crisp 19" forged wheel with razor-thin low-profile 67mm sidewall
  rearRimRadius: 0.278, // crisp 20" forged wheel with ultra low-profile 61mm sidewall
  frontTireWidth: 0.275,
  rearTireWidth: 0.285,
  frontArchRadius: 0.364, // tight 26.5mm M-sport fender arch gap
  rearArchRadius: 0.366, // tight 26.5mm M-sport fender arch gap
  groundClearance: 0.120,
  doorFrontZ: 0.56,
  doorRearZ: -0.60,
  maxDoorAngleRad: 0.92,
  maxSteerDeg: 26,
} as const;

/**
 * Proving-Ground Grid Map & 100 m Impact Wall layout (exact meters).
 * Car nose is at z = +2.397m -> Wall front face at z = +102.397m gives exact 100.0 m clear distance!
 */
export const GRID_MAP_SPEC = {
  floorSize: 600,
  tileMeters: 10,
  wallClearDistanceM: 100,
  wallFrontZ: BMW_DIMS.halfLength + 100, // 102.397 m
  wallWidth: 12,
  wallHeight: 6.4,
  wallDepth: 3.2,
  laneHalfWidth: 3.2,
} as const;

/**
 * Permanent open-world proving-ground lanes (ALL obstacles stay permanently built side-by-side — zero pop-in!).
 * Center x=0: 100% Wall (12m wide + compact wings to ±9.5m, leaving 12.5m clear tarmac buffer on both sides!).
 * Right side: Pole (+22m), Offset 40% (+40m), Overlap 25% (+58m).
 * Left side: Speed Bumps & Suspension Course (-22m), Rollover Ramp (-40m), Pillars (-58m), Blocks (-76m), Steel Wedge (-94m).
 */
export const PERMANENT_OBSTACLE_LANES: Record<ImpactType, number> = {
  full: 0,
  pole: 22,
  'side-pole': 22,
  offset40: 40,
  small25: 58,
  'stunt-jump': 76,
  'half-ramp': 94,
  bollard: 112,
  'mega-ramp': 130,
  'narrow-gate': 148,
  bumps: -22,
  ramp: -40,
  pillars: -58,
  blocks: -76,
  wedge: -94,
  'split-wall': -112,
  'step-drop': -130,
  'double-wedge': -148,
  'side-mdb': 0,
  'c2c-headon': 0,
  'c2c-tbone': 0,
};

/**
 * Permanent Suspension Articulation & Speed-Bump Test Strip (cleanly spaced on the left at x = -22 m)
 * so drivers can test 4-wheel spring/damper travel, bounce, and sway-bar roll in Free Drive with full clearance from the center wall.
 */
export const SUSPENSION_COURSE_SPEC = {
  laneX: -22,
  bumps: [
    // Asymmetric alternating articulation rollers (left / right / left / right)
    { xMin: -25.0, xMax: -22.1, z: 22.0, halfD: 0.72, height: 0.22, kind: 'roller' as const },
    { xMin: -21.9, xMax: -19.0, z: 27.5, halfD: 0.72, height: 0.24, kind: 'roller' as const },
    { xMin: -25.0, xMax: -22.1, z: 33.0, halfD: 0.72, height: 0.26, kind: 'roller' as const },
    { xMin: -21.9, xMax: -19.0, z: 38.5, halfD: 0.72, height: 0.26, kind: 'roller' as const },
    // Full-width speed bumps (test pitch, rebound & bottoming out!)
    { xMin: -25.2, xMax: -18.8, z: 46.0, halfD: 0.62, height: 0.20, kind: 'speedbump' as const },
    { xMin: -25.2, xMax: -18.8, z: 53.0, halfD: 0.68, height: 0.25, kind: 'speedbump' as const },
    { xMin: -25.2, xMax: -18.8, z: 60.5, halfD: 0.76, height: 0.30, kind: 'speedbump' as const },
    // Fast washboard rumble strips
    { xMin: -25.0, xMax: -19.0, z: 68.0, halfD: 0.34, height: 0.11, kind: 'washboard' as const },
    { xMin: -25.0, xMax: -19.0, z: 70.4, halfD: 0.34, height: 0.11, kind: 'washboard' as const },
    { xMin: -25.0, xMax: -19.0, z: 72.8, halfD: 0.34, height: 0.11, kind: 'washboard' as const },
    { xMin: -25.0, xMax: -19.0, z: 75.2, halfD: 0.34, height: 0.11, kind: 'washboard' as const },
  ],
} as const;

export type SuspensionPresetId = 'stock' | 'track' | 'stance' | 'offroad' | 'lifted' | 'bouncy';

export interface SuspensionTuning {
  preset: SuspensionPresetId;
  rideHeightCm: number; // -5 .. +18 cm
  springStiffness: number; // 0.35 .. 2.40 (1.0 = stock)
  bumpDamping: number; // 0.20 .. 2.20 (1.0 = stock)
  reboundDamping: number; // 0.20 .. 2.20 (1.0 = stock)
  swayBarStiffness: number; // 0.0 .. 2.20 (1.0 = stock; 0 = disconnected off-road)
  camberDeg: number; // -10 .. +3 deg
  trackWidthCm: number; // -3 .. +10 cm per side
}

export const SUSPENSION_PRESETS: Array<{
  id: SuspensionPresetId;
  label: string;
  tag: string;
  tuning: SuspensionTuning;
}> = [
  {
    id: 'stock',
    label: 'Stock',
    tag: 'Factory',
    tuning: {
      preset: 'stock',
      rideHeightCm: 0,
      springStiffness: 1.0,
      bumpDamping: 1.0,
      reboundDamping: 1.0,
      swayBarStiffness: 1.0,
      camberDeg: -1.6,
      trackWidthCm: 0,
    },
  },
  {
    id: 'track',
    label: 'Track',
    tag: 'Circuit',
    tuning: {
      preset: 'track',
      rideHeightCm: -2.5,
      springStiffness: 1.85,
      bumpDamping: 1.55,
      reboundDamping: 1.65,
      swayBarStiffness: 1.8,
      camberDeg: -3.4,
      trackWidthCm: 2.5,
    },
  },
  {
    id: 'stance',
    label: 'Stance',
    tag: 'Slammed',
    tuning: {
      preset: 'stance',
      rideHeightCm: -4.5,
      springStiffness: 2.25,
      bumpDamping: 1.7,
      reboundDamping: 1.5,
      swayBarStiffness: 1.6,
      camberDeg: -8.5,
      trackWidthCm: 4.5,
    },
  },
  {
    id: 'offroad',
    label: 'Off-Road',
    tag: 'Trail',
    tuning: {
      preset: 'offroad',
      rideHeightCm: 11.0,
      springStiffness: 0.62,
      bumpDamping: 0.85,
      reboundDamping: 0.78,
      swayBarStiffness: 0.22,
      camberDeg: 0.0,
      trackWidthCm: 5.0,
    },
  },
  {
    id: 'lifted',
    label: 'Lifted',
    tag: 'High Lift',
    tuning: {
      preset: 'lifted',
      rideHeightCm: 16.5,
      springStiffness: 0.55,
      bumpDamping: 0.72,
      reboundDamping: 0.68,
      swayBarStiffness: 0.15,
      camberDeg: 0.5,
      trackWidthCm: 7.5,
    },
  },
  {
    id: 'bouncy',
    label: 'Bouncy',
    tag: 'Soft Coil',
    tuning: {
      preset: 'bouncy',
      rideHeightCm: 4.0,
      springStiffness: 0.58,
      bumpDamping: 0.22,
      reboundDamping: 0.20,
      swayBarStiffness: 0.35,
      camberDeg: -1.0,
      trackWidthCm: 1.0,
    },
  },
];

export const DEFAULT_SUSPENSION_TUNING: SuspensionTuning = { ...SUSPENSION_PRESETS[0].tuning };

export const PAINT_FINISHES: PaintFinish[] = [
  {
    id: 'isle-of-man',
    name: 'Emerald Green',
    code: 'G01',
    hex: '#095a3f',
    metalness: 0.12,
    roughness: 0.22,
    clearcoat: 1.0,
    clearcoatRoughness: 0.060,
  },
  {
    id: 'frozen-blue',
    name: 'Frozen Blue',
    code: 'B02',
    hex: '#1a4c98',
    metalness: 0.08,
    roughness: 0.42,
    clearcoat: 0.26,
    clearcoatRoughness: 0.300,
  },
  {
    id: 'toronto-red',
    name: 'Crimson Red',
    code: 'R03',
    hex: '#b0141a',
    metalness: 0.12,
    roughness: 0.22,
    clearcoat: 1.0,
    clearcoatRoughness: 0.060,
  },
  {
    id: 'sao-paulo',
    name: 'Acid Yellow',
    code: 'Y04',
    hex: '#c4cf1c',
    metalness: 0.05,
    roughness: 0.20,
    clearcoat: 1.0,
    clearcoatRoughness: 0.060,
  },
  {
    id: 'twilight-purple',
    name: 'Twilight Purple',
    code: 'P05',
    hex: '#572485',
    metalness: 0.14,
    roughness: 0.22,
    clearcoat: 1.0,
    clearcoatRoughness: 0.060,
  },
  {
    id: 'fire-orange',
    name: 'Solar Orange',
    code: 'O06',
    hex: '#e04e14',
    metalness: 0.08,
    roughness: 0.22,
    clearcoat: 1.0,
    clearcoatRoughness: 0.060,
  },
  {
    id: 'brooklyn-grey',
    name: 'Storm Grey',
    code: 'S07',
    hex: '#74808e',
    metalness: 0.15,
    roughness: 0.23,
    clearcoat: 1.0,
    clearcoatRoughness: 0.065,
  },
  {
    id: 'black-sapphire',
    name: 'Obsidian Black',
    code: 'K08',
    hex: '#10141b',
    metalness: 0.15,
    roughness: 0.19,
    clearcoat: 1.0,
    clearcoatRoughness: 0.055,
  },
  {
    id: 'alpine-white',
    name: 'Glacier White',
    code: 'W09',
    hex: '#e4e8ee',
    metalness: 0.03,
    roughness: 0.20,
    clearcoat: 1.0,
    clearcoatRoughness: 0.060,
  },
];

export const CALIPER_FINISHES: CaliperFinish[] = [
  { id: 'm-red', name: 'Red', hex: '#c8161e' },
  { id: 'm-gold', name: 'Gold', hex: '#c99624' },
  { id: 'm-blue', name: 'Blue', hex: '#1054b8' },
];

export const STUDIO_THEMES: StudioTheme[] = [
  {
    id: 'daylight',
    label: 'Daylight',
    isLightUI: true,
    bgHex: '#7da8dc',
    fogHex: '#e2e8ef',
    floorHex: '#dfdcd5',
    floorRoughness: 0.72,
    floorMetalness: 0.0,
    keyColor: '#ffeed2',
    keyIntensity: 2.55,
    hemiSky: '#8bb8ef',
    hemiGround: '#302c28',
    hemiIntensity: 0.46,
    rimColor: '#d2e5ff',
    rimIntensity: 0.20, // real life: one sun + sky; rim is only a faint sky bounce, not a second sun
    fillColor: '#b8cde6',
    fillIntensity: 0.0,
    exposure: 0.94,
    envIntensity: 1.72,
  },
  {
    id: 'dark',
    label: 'Dusk',
    isLightUI: false,
    bgHex: '#080d16',
    fogHex: '#101826',
    floorHex: '#3f4754',
    floorRoughness: 0.96,
    floorMetalness: 0.0,
    keyColor: '#7d9ac4',
    keyIntensity: 0.24,
    hemiSky: '#3b547c',
    hemiGround: '#080b10',
    hemiIntensity: 0.14,
    rimColor: '#5c7da8',
    rimIntensity: 0.14,
    fillColor: '#4e6990',
    fillIntensity: 0.0,
    exposure: 0.90,
    envIntensity: 0.28,
  },
  {
    id: 'midnight',
    label: 'Midnight',
    isLightUI: false,
    bgHex: '#010205',
    fogHex: '#03060c',
    floorHex: '#464f5c',
    floorRoughness: 0.96,
    floorMetalness: 0.0,
    keyColor: '#8eaad4',
    keyIntensity: 0.09,
    hemiSky: '#16253e',
    hemiGround: '#020306',
    hemiIntensity: 0.05,
    rimColor: '#486898',
    rimIntensity: 0.06,
    fillColor: '#36507a',
    fillIntensity: 0.0,
    exposure: 0.92,
    envIntensity: 0.14,
  },
];

// Camera presets framing the BMW M4 Competition AND the 100m Grid Map + Impact Wall cleanly
export const CAMERA_PRESETS: CameraPreset[] = [
  {
    id: 'grid100',
    label: 'Grid 100m',
    position: [-4.75, 2.05, -8.2],
    target: [0.15, 0.92, 10.5],
    fov: 40,
  },
  {
    id: 'chase',
    label: 'Chase Follow',
    position: [0.0, 2.02, -5.55],
    target: [0.0, 0.71, 4.4],
    fov: 55,
  },
  {
    id: 'cockpit',
    label: 'Cockpit',
    position: [0.34, 1.06, -0.34],
    target: [0.24, 0.86, 2.8],
    fov: 58,
  },
  {
    id: 'hood',
    label: 'Hood',
    position: [0.0, 1.38, 0.35],
    target: [0.0, 0.72, 6.2],
    fov: 54,
  },
  {
    id: 'wall-side',
    label: 'Wall Side',
    position: [9.4, 1.38, 100.8],
    target: [0.0, 0.68, 101.0],
    fov: 35,
  },
  {
    id: 'wall-34',
    label: 'Wall 3/4',
    position: [5.95, 2.05, 97.6],
    target: [0.15, 0.72, 101.6],
    fov: 40,
  },
  {
    id: 'hero',
    label: 'Hero 3/4',
    position: [4.85, 1.42, 4.75],
    target: [0, 0.44, 0.04],
    fov: 32,
  },
  {
    id: 'front',
    label: 'Front',
    position: [0.0, 0.94, 5.95],
    target: [0, 0.36, 0.55],
    fov: 30,
  },
  {
    id: 'side',
    label: 'Side',
    position: [6.55, 1.02, 0.02],
    target: [0, 0.46, 0.0],
    fov: 30,
  },
  {
    id: 'rear',
    label: 'Rear',
    position: [0.0, 1.32, -6.35],
    target: [0.0, 0.52, 4.5],
    fov: 32,
  },
  {
    id: 'wheel',
    label: 'Wheel',
    position: [2.56, 0.56, 2.46],
    target: [0.80, 0.34, 1.46],
    fov: 31,
  },
  {
    id: 'overview',
    label: '100m Track',
    position: [-26.0, 17.5, -24.5],
    target: [0.0, 1.2, 42.0],
    fov: 42,
  },
];

export const DEFAULT_SHOWROOM_STATE: ShowroomState = {
  carModel: 'bmw-m4-gltf',
  paint: 'isle-of-man',
  caliper: 'm-red',
  studio: 'daylight',
  camera: 'chase',
  doorsOpen: false,
  lightMode: 'drl',
  hazardsOn: false,
  wheelSpin: false,
  steerDeg: 0,
};

export function getCarModel(id: CarModelId): CarModelSpec {
  return CAR_MODELS.find((m) => m.id === id) ?? CAR_MODELS[0];
}

export function getPaintFinish(id: PaintId): PaintFinish {
  return PAINT_FINISHES.find((p) => p.id === id) ?? PAINT_FINISHES[0];
}

export function getCaliperFinish(id: CaliperId): CaliperFinish {
  return CALIPER_FINISHES.find((c) => c.id === id) ?? CALIPER_FINISHES[0];
}

export function getStudioTheme(id: StudioId): StudioTheme {
  return STUDIO_THEMES.find((s) => s.id === id) ?? STUDIO_THEMES[0];
}

export function getCameraPreset(id: CameraPresetId): CameraPreset {
  return CAMERA_PRESETS.find((c) => c.id === id) ?? CAMERA_PRESETS[0];
}
