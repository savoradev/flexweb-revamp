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
  | 'bmw-x7-m60i'
  | 'apex-luxury-sedan'
  | 'apex-muscle-demon'
  | 'apex-hyper-gt'
  | 'apex-classic-sedan'
  | 'apex-classic-hatch'
  | 'apex-offroad-pickup';
export type CarModelVariant = 'g82' | 'f82' | 'x7' | 'lux' | 'muscle' | 'hyper' | 'w203' | 'mk2gti' | 'offroad';
export type ImpactType =
  | 'full'
  | 'offset40'
  | 'small25'
  | 'pole'
  | 'side-mdb'
  // Hugo 2027-01-01 (21h15): low yellow mobile-barrier trolley that
  // spawns beside the parked car and charges its driver side.
  | 'side-impact-low'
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
  | 'bumps'
  // Crash-zone west extension (Hugo 2026-12-25: more crash elements,
  // organised like the suspension zone). Spec-driven primitives in
  // CRASH_EXTENSION_SPEC below, shared by physics + geometry.
  | 'deformable-offset'
  | 'offset40-low'
  // Hugo 2027-01-01 (21h15): also a FIXED low offset wall, in
  // addition to the wheeled offset trolley.
  | 'offset40-low-wall'
  | 'truck-underride'
  | 'guardrail'
  | 'corner45'
  | 'parked-car'
  | 'foam-wall'
  | 'barrels';

export interface CarModelSpec {
  id: CarModelId;
  variant: CarModelVariant;
  name: string;
  shortLabel: string;
  subtitle: string;
  modelUrl: string;
  /** Spawn-menu engine tag (generic, no brand). */
  engineLabel: string;
  /** Front indicator switchback: dedicated signal optic = null. */
  frontSignal: 'drl' | 'optic' | null;
  /** Procedural engine-audio profile family. */
  audioProfile: 'i6' | 'v8';
  /** Real overall length/width (m) for traffic obstacle bounds. */
  lengthM: number;
  widthM: number;
  /** Factory paint applied when this car is selected (fan request:
   *  the Classic Hatch is red); other cars keep the chosen paint. */
  defaultPaint?: PaintId;
}

export const CAR_MODELS: CarModelSpec[] = [
  {
    id: 'bmw-m4-gltf',
    variant: 'g82',
    name: 'Apex GT Coupe',
    shortLabel: 'GT Coupe',
    subtitle: 'Twin-Turbo Performance Coupe · Full Soft-Body Chassis',
    modelUrl: '/models/bmw_m4_g82/scene.gltf',
    engineLabel: 'I6',
    frontSignal: 'optic',
    audioProfile: 'i6',
    lengthM: 4.79,
    widthM: 1.89,
  },
  {
    id: 'bmw-m4-f82',
    variant: 'f82',
    name: 'Apex CS Coupe',
    shortLabel: 'CS Coupe',
    subtitle: 'Track-Tuned Sport Coupe · Carbon Roof · Full Interior',
    modelUrl: '/models/bmw_m4_f82/scene.gltf',
    engineLabel: 'I6',
    frontSignal: null,
    audioProfile: 'i6',
    lengthM: 4.68,
    widthM: 1.87,
  },
  {
    id: 'bmw-x7-m60i',
    variant: 'x7',
    name: 'Apex V8 SUV',
    shortLabel: 'V8 SUV',
    subtitle: 'Full-Size Twin-Turbo V8 SUV · Heavy-Duty Frame',
    modelUrl: '/models/bmw_x7_m60i.glb',
    engineLabel: 'V8',
    frontSignal: 'drl',
    audioProfile: 'v8',
    lengthM: 5.15,
    widthM: 2.04,
  },
  {
    id: 'apex-luxury-sedan',
    variant: 'lux',
    name: 'Apex Luxury Sedan',
    shortLabel: 'Luxury Sedan',
    subtitle: 'Turbo Luxury Sedan · Full Interior · Full Soft-Body Chassis',
    modelUrl: '/models/apex_luxury_sedan/scene.gltf',
    engineLabel: 'I4T',
    frontSignal: 'drl',
    audioProfile: 'i6',
    lengthM: 4.75,
    widthM: 1.82,
  },
  {
    id: 'apex-muscle-demon',
    variant: 'muscle',
    name: 'Apex Muscle Demon',
    shortLabel: 'Muscle Demon',
    subtitle: 'Supercharged V8 Muscle Coupe · Drag Radials · Full Soft-Body Chassis',
    modelUrl: '/models/apex_muscle_demon/scene.gltf',
    engineLabel: 'V8 SC',
    frontSignal: null,
    audioProfile: 'v8',
    lengthM: 5.02,
    widthM: 1.98,
  },
  {
    id: 'apex-hyper-gt',
    variant: 'hyper',
    name: 'Apex Hyper GT',
    shortLabel: 'Hyper GT',
    subtitle: 'Quad-Turbo Hyper GT · AWD · Full Soft-Body Chassis',
    modelUrl: '/models/apex_hyper_gt/scene.gltf',
    engineLabel: 'W16',
    frontSignal: 'drl',
    audioProfile: 'v8',
    lengthM: 4.54,
    widthM: 2.04,
  },
  {
    id: 'apex-classic-sedan',
    variant: 'w203',
    name: 'Apex Classic Sedan',
    shortLabel: 'Classic Sedan',
    subtitle: 'Supercharged Classic Sedan · Full Interior · Full Soft-Body Chassis',
    modelUrl: '/models/apex_classic_sedan/scene.gltf',
    engineLabel: 'I4 SC',
    frontSignal: null,
    audioProfile: 'i6',
    lengthM: 4.53,
    widthM: 1.73,
  },
  {
    id: 'apex-classic-hatch',
    variant: 'mk2gti',
    name: 'Apex Classic Hatch',
    shortLabel: 'Classic Hatch',
    subtitle: 'Classic Hot Hatch · 16V · Full Interior · Full Soft-Body Chassis',
    modelUrl: '/models/apex_classic_hatch/scene.gltf',
    engineLabel: 'I4 16V',
    frontSignal: null,
    audioProfile: 'i6',
    lengthM: 3.99,
    widthM: 1.69,
    defaultPaint: 'toronto-red',
  },
  {
    // Off-road pickup (CC-BY-4.0 Speed_Demon6687, debadged offline,
    // police gear removed; see public/models/apex_offroad_pickup/).
    id: 'apex-offroad-pickup',
    variant: 'offroad',
    name: 'Apex Off-Road Pickup',
    shortLabel: 'Off-Road Pickup',
    subtitle: 'Twin-Turbo V6 Off-Road Pickup · 4x4 · Full Soft-Body Chassis',
    modelUrl: '/models/apex_offroad_pickup/scene.gltf',
    engineLabel: 'V6T',
    // Dedicated front/rear indicator optics in the model (rap_indicator_*).
    frontSignal: null,
    // Interim: no V6 audio profile yet, i6 is the closest turbo six.
    audioProfile: 'i6',
    lengthM: 5.91,
    widthM: 2.23,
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
    id: 'side-impact-low',
    label: 'Side Impact Low',
    tag: 'Low Mobile Barrier · 60 km/h',
    description: 'Yellow wheeled trolley charges the driver side low, under the window line (Euro NCAP side speed)',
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
  {
    id: 'deformable-offset',
    label: 'Deformable 40%',
    tag: 'Honeycomb Offset Barrier',
    description: 'Crushable honeycomb offset barrier, softer than rigid',
    category: 'barrier',
  },
  {
    id: 'offset40-low',
    label: '40% Offset Low',
    tag: 'Low Euro NCAP Offset · 64 km/h',
    description: '40% offset, barrier top just below the hood: bumper and low rails take the hit, hood passes over',
    category: 'barrier',
  },
  {
    id: 'offset40-low-wall',
    label: '40% Offset Low Wall',
    tag: 'Fixed Low Offset Wall · 64 km/h',
    description: 'Fixed concrete wall with low honeycomb face: 40% offset, top just below the hood, wall does not move',
    category: 'barrier',
  },
  {
    id: 'truck-underride',
    label: 'Truck Underride',
    tag: 'Trailer Rear Underride',
    description: 'Nose slides under the trailer, cabin meets the box',
    category: 'barrier',
  },
  {
    id: 'guardrail',
    label: 'Guardrail Scrape',
    tag: 'Converging W-Beam Rail',
    description: 'Long steel guardrail converging into the driver side',
    category: 'beamng',
  },
  {
    id: 'corner45',
    label: 'Corner 45°',
    tag: 'Angled Wall Deflection',
    description: 'Concrete wall corner at 45 degrees, deflects the car',
    category: 'beamng',
  },
  {
    id: 'parked-car',
    label: 'Parked Car',
    tag: 'Rear-End Parked Car',
    description: 'Full rear-end impact into a parked car',
    category: 'beamng',
  },
  {
    id: 'foam-wall',
    label: 'Foam Block Wall',
    tag: 'Crash-Through Blocks',
    description: 'Stacked foam blocks you plow straight through',
    category: 'beamng',
  },
  {
    id: 'barrels',
    label: 'Water Barrels',
    tag: 'Barrel Row Plow',
    description: 'Staggered water barrels that slow and scatter',
    category: 'beamng',
  },
];

export type CaliperId = 'm-red' | 'm-gold' | 'm-blue';
export type StudioId = 'daylight' | 'dark' | 'midnight';
export type WeatherId = 'clear' | 'rain' | 'snow';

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
  hoodOpen: boolean;
  trunkOpen: boolean;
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
  // Low-obstacle trio at the east end of the crash row (Hugo
  // 2027-01-01 21h15), compact 9 m rhythm so the suspension zone
  // (border x=180.5, first lane x=186) stays untouched:
  // fixed low wall x=157, wheeled offset trolley x=166 (existing),
  // side-impact parked-car lane x=175 (trolley charges from +X,
  // north of the suspension slab which ends at z=82).
  'offset40-low-wall': 157,
  'side-impact-low': 175,
  'c2c-headon': 0,
  'c2c-tbone': 0,
  // West crash extension: same 18 m rhythm, obstacles aligned z~102.
  'deformable-offset': -166,
  // Hugo 2027-01-01: low Euro NCAP offset, east end of the crash row
  // (same 18 m rhythm after narrow-gate x=148; suspension buffer kept).
  'offset40-low': 166,
  'truck-underride': -184,
  guardrail: -202,
  corner45: -220,
  'parked-car': -238,
  'foam-wall': -256,
  barrels: -274,
};

/**
 * Crash-zone west extension (Hugo 2026-12-25: "ajoute encore plus de
 * trucs de crash, bien organisés aussi"). Seven new permanent lanes
 * continuing the existing crash row westward at the same 18 m spacing
 * (x=-166..-274, obstacles aligned on the z~102 line, approach lanes
 * parallel) — the east suspension zone (x=186..271) and its 38 m
 * buffer after narrow-gate (x=+148) are untouched.
 *
 * Declarative primitives shared by the contact solver
 * (softBodyPhysics.ts) and the geometry (buildStudio.ts) so visual and
 * collision cannot drift. Coordinates are lane-local: cx = lateral
 * offset from lane centre (+X = driver side), czOff = centre offset
 * from GRID_MAP_SPEC.wallFrontZ. softness 0 = rigid concrete/steel,
 * 1 = pass-through foam; the solver derives push-out, normal-velocity
 * kill and spring resistance from it.
 */
export type CrashExtensionType =
  | 'deformable-offset'
  | 'offset40-low'
  | 'offset40-low-wall'
  | 'truck-underride'
  | 'guardrail'
  | 'corner45'
  | 'parked-car'
  | 'foam-wall'
  | 'barrels';

export interface CrashPrimitive {
  shape: 'box' | 'cylinder';
  cx: number;
  czOff: number;
  halfW: number; // box half width (cylinder: radius)
  halfD: number; // box half depth (cylinder: radius)
  yMin: number;
  yMax: number;
  angleDeg?: number; // box yaw, THREE rotation.y convention
  softness: number;
  style:
    | 'honeycomb'
    | 'trailer'
    | 'underride-bar'
    | 'guardrail'
    | 'concrete'
    | 'car-body'
    | 'car-cabin'
    | 'foam'
    | 'barrel'
    | 'trailer-wheel'
    | 'landing-gear'
    | 'side-guard';
}

export interface CrashExtensionSpec {
  primitives: readonly CrashPrimitive[];
  backstopOffset: number;
  /** Recommended test speed shown in reports/HUD copy. */
  advisedKmh: number;
}

export const CRASH_ZONE = {
  // Painted organisation border around the whole crash field (existing
  // row + west extension). Suspension zone east stays separate.
  xMin: -283,
  // East edge now covers the low-obstacle trio (wall 157 / trolley
  // 166 / side lane 175); suspension border stays at x=180.5.
  xMax: 179.5,
  zMin: -8,
  zMax: 118,
  laneSpacing: 18,
} as const;

/**
 * Hugo 2027-01-01 reference image: the 40% Offset Low obstacle is a
 * yellow mobile deformable-barrier trolley (MPDB-like), not a solid
 * block. Lane-local coordinates: +X is the driver side, z=0 is
 * GRID_MAP_SPEC.wallFrontZ and the trolley extends toward +Z.
 * The impact edge gives a true 40% overlap for the 1.89 m-wide GT
 * reference car: 0.945 - 0.40 * 1.89 = 0.189 m.
 */
export const OFFSET40_LOW_TROLLEY = {
  referenceWidthM: 1.89,
  overlap: 0.4,
  edgeX: 0.189,
  widthM: 1.7,
  lengthM: 3.8,
  faceDepthM: 0.55,
  faceYMin: 0.1,
  faceYMax: 0.62,
  frameTopY: 0.62,
  wheelRadiusM: 0.28,
  wheelWidthM: 0.2,
  frontAxleZ: 0.95,
  rearAxleZ: 3.15,
  massKg: 1400,
} as const;

/**
 * Hugo 2027-01-01 (21h15) reference image: the SAME yellow wheeled
 * trolley, but for a low SIDE impact — it spawns east of the parked
 * car (driver side, +X), honeycomb face toward the doors, and
 * charges at the chosen test speed (preset 60 km/h, Euro NCAP side
 * MDB speed). Face band identical to the offset trolley
 * (0.10-0.62 m: sill / lower doors, below the window line). The
 * parked car sits in its lane facing +Z with its centre this far
 * south of the obstacle line, so the trolley run (z ~99) crosses no
 * permanent obstacle and stays north of the suspension slab.
 */
export const SIDE_IMPACT_LOW = {
  advisedKmh: 60,
  /** Parked-car centre z = wallFrontZ - carCentreSouthM. */
  carCentreSouthM: 3.4,
  /** Face centre offset from car centre toward the front doors. */
  faceCentreForwardM: 0.0,
  /** Spawn gap between trolley face and the car flank (m): far
   *  enough to see it coming at speed, body still clear of the
   *  suspension border. */
  spawnGapM: 14,
  faceYMin: OFFSET40_LOW_TROLLEY.faceYMin,
  faceYMax: OFFSET40_LOW_TROLLEY.faceYMax,
  massKg: OFFSET40_LOW_TROLLEY.massKg,
} as const;

/**
 * Hugo 2027-01-01 (21h15): the fixed version of the low offset —
 * a concrete wall (no wheels, never moves) carrying the same
 * 0.10-0.62 m honeycomb face at a true 40% overlap, preset
 * 64 km/h. Lane-local like OFFSET40_LOW_TROLLEY.
 */
export const OFFSET40_LOW_WALL = {
  edgeX: OFFSET40_LOW_TROLLEY.edgeX,
  faceWidthM: OFFSET40_LOW_TROLLEY.widthM,
  faceDepthM: OFFSET40_LOW_TROLLEY.faceDepthM,
  faceYMin: OFFSET40_LOW_TROLLEY.faceYMin,
  faceYMax: OFFSET40_LOW_TROLLEY.faceYMax,
  /** Concrete block behind the face (wider than the face). */
  blockWidthM: 2.6,
  blockDepthM: 1.5,
  blockTopY: OFFSET40_LOW_TROLLEY.faceYMax,
} as const;

export const CRASH_EXTENSION_SPEC: Record<CrashExtensionType, CrashExtensionSpec> = {
  'deformable-offset': {
    advisedKmh: 64,
    backstopOffset: 14,
    primitives: [
      // Honeycomb block, driver-side 40% face at z=wallFrontZ.
      { shape: 'box', cx: 1.55, czOff: 0.75, halfW: 1.5, halfD: 0.75, yMin: 0, yMax: 1.5, softness: 0.45, style: 'honeycomb' },
    ],
  },
  'offset40-low': {
    // Hugo 2027-01-01 reference: yellow wheeled MPDB-style trolley.
    // True 40% overlap for the GT reference car, deformable face
    // 0.10-0.62 m so the hood passes over it, then the open tubular
    // chassis behind the face. Physics moves this whole assembly
    // backward on its wheels; buildStudio renders the same bounds.
    advisedKmh: 64,
    backstopOffset: 12,
    primitives: [
      {
        shape: 'box',
        cx: OFFSET40_LOW_TROLLEY.edgeX + OFFSET40_LOW_TROLLEY.widthM / 2,
        czOff: OFFSET40_LOW_TROLLEY.faceDepthM / 2,
        halfW: OFFSET40_LOW_TROLLEY.widthM / 2,
        halfD: OFFSET40_LOW_TROLLEY.faceDepthM / 2,
        yMin: OFFSET40_LOW_TROLLEY.faceYMin,
        yMax: OFFSET40_LOW_TROLLEY.faceYMax,
        softness: 0.45,
        style: 'honeycomb',
      },
      {
        shape: 'box',
        cx: OFFSET40_LOW_TROLLEY.edgeX + OFFSET40_LOW_TROLLEY.widthM / 2,
        czOff: (OFFSET40_LOW_TROLLEY.faceDepthM + OFFSET40_LOW_TROLLEY.lengthM) / 2,
        halfW: OFFSET40_LOW_TROLLEY.widthM / 2,
        halfD: (OFFSET40_LOW_TROLLEY.lengthM - OFFSET40_LOW_TROLLEY.faceDepthM) / 2,
        yMin: 0.16,
        yMax: OFFSET40_LOW_TROLLEY.frameTopY,
        softness: 0.16,
        style: 'honeycomb',
      },
    ],
  },
  'offset40-low-wall': {
    // Hugo 2027-01-01 (21h15): fixed low offset WALL next to the
    // wheeled trolley — same true-40% low honeycomb face, concrete
    // block behind it, no wheels and no recoil. The dedicated
    // solver branch in softBodyPhysics crushes the face in place;
    // these primitives drive free-drive detection + backstop.
    advisedKmh: 64,
    backstopOffset: 12,
    primitives: [
      {
        shape: 'box',
        cx: OFFSET40_LOW_WALL.edgeX + OFFSET40_LOW_WALL.faceWidthM / 2,
        czOff: OFFSET40_LOW_WALL.faceDepthM / 2,
        halfW: OFFSET40_LOW_WALL.faceWidthM / 2,
        halfD: OFFSET40_LOW_WALL.faceDepthM / 2,
        yMin: OFFSET40_LOW_WALL.faceYMin,
        yMax: OFFSET40_LOW_WALL.faceYMax,
        softness: 0.45,
        style: 'honeycomb',
      },
      {
        shape: 'box',
        cx: OFFSET40_LOW_WALL.edgeX + OFFSET40_LOW_WALL.faceWidthM / 2,
        czOff: OFFSET40_LOW_WALL.faceDepthM + OFFSET40_LOW_WALL.blockDepthM / 2,
        halfW: OFFSET40_LOW_WALL.blockWidthM / 2,
        halfD: OFFSET40_LOW_WALL.blockDepthM / 2,
        yMin: 0,
        yMax: OFFSET40_LOW_WALL.blockTopY,
        softness: 0.05,
        style: 'concrete',
      },
    ],
  },
  'truck-underride': {
    advisedKmh: 50,
    backstopOffset: 18,
    primitives: [
      // Real 13.6 m semi-trailer (Hugo 2026-12-26 refonte, visual in
      // buildTruckTrailer.ts): rear face z=wallFrontZ-0.25, floor at
      // y=1.02 so the nose/hood slide under and the cabin meets the
      // box, roof 3.95, width 2.55. Collision = visual.
      { shape: 'box', cx: 0, czOff: 6.55, halfW: 1.275, halfD: 6.8, yMin: 1.02, yMax: 3.95, softness: 0.05, style: 'trailer' },
      // Rear underride guard bar the bumper hits first (holds at
      // 50 km/h; the cabin engages the box higher up).
      { shape: 'box', cx: 0, czOff: 0.0, halfW: 1.15, halfD: 0.12, yMin: 0.42, yMax: 0.64, softness: 0.3, style: 'underride-bar' },
      // Tandem dual wheels: what the nose reaches if it gets deep
      // under the trailer at high speed.
      { shape: 'box', cx: -1.0, czOff: 1.95, halfW: 0.28, halfD: 0.52, yMin: 0, yMax: 1.04, softness: 0.18, style: 'trailer-wheel' },
      { shape: 'box', cx: 1.0, czOff: 1.95, halfW: 0.28, halfD: 0.52, yMin: 0, yMax: 1.04, softness: 0.18, style: 'trailer-wheel' },
      { shape: 'box', cx: -1.0, czOff: 3.25, halfW: 0.28, halfD: 0.52, yMin: 0, yMax: 1.04, softness: 0.18, style: 'trailer-wheel' },
      { shape: 'box', cx: 1.0, czOff: 3.25, halfW: 0.28, halfD: 0.52, yMin: 0, yMax: 1.04, softness: 0.18, style: 'trailer-wheel' },
      // Cyclist side guards between tandem and landing gear.
      { shape: 'box', cx: -1.24, czOff: 7.75, halfW: 0.04, halfD: 3.3, yMin: 0.36, yMax: 0.74, softness: 0.35, style: 'side-guard' },
      { shape: 'box', cx: 1.24, czOff: 7.75, halfW: 0.04, halfD: 3.3, yMin: 0.36, yMax: 0.74, softness: 0.35, style: 'side-guard' },
      // Landing gear legs (parked trailer, no tractor).
      { shape: 'box', cx: -0.95, czOff: 11.6, halfW: 0.1, halfD: 0.1, yMin: 0, yMax: 1.02, softness: 0.1, style: 'landing-gear' },
      { shape: 'box', cx: 0.95, czOff: 11.6, halfW: 0.1, halfD: 0.1, yMin: 0, yMax: 1.02, softness: 0.1, style: 'landing-gear' },
    ],
  },
  guardrail: {
    advisedKmh: 80,
    backstopOffset: 34,
    primitives: [
      // W-beam rail converging into the driver side: clear of the
      // mirror at entry (z=wallFrontZ-7, x~+1.95), biting the flank
      // by z=wallFrontZ+15 (x~+0.75). Posts are visual, behind rail.
      { shape: 'box', cx: 1.35, czOff: 4, halfW: 0.16, halfD: 11, yMin: 0.32, yMax: 0.88, angleDeg: -3.15, softness: 0, style: 'guardrail' },
    ],
  },
  corner45: {
    advisedKmh: 64,
    backstopOffset: 20,
    primitives: [
      { shape: 'box', cx: 0.9, czOff: 1.4, halfW: 3.4, halfD: 0.55, yMin: 0, yMax: 2.2, angleDeg: 45, softness: 0, style: 'concrete' },
    ],
  },
  'parked-car': {
    advisedKmh: 50,
    backstopOffset: 16,
    primitives: [
      { shape: 'box', cx: 0, czOff: 2.4, halfW: 0.92, halfD: 2.35, yMin: 0.26, yMax: 0.92, softness: 0.85, style: 'car-body' },
      { shape: 'box', cx: 0, czOff: 2.15, halfW: 0.8, halfD: 1.15, yMin: 0.92, yMax: 1.42, softness: 0.75, style: 'car-cabin' },
    ],
  },
  'foam-wall': {
    advisedKmh: 64,
    backstopOffset: 30,
    primitives: [
      { shape: 'box', cx: 0, czOff: 0.9, halfW: 2.6, halfD: 0.9, yMin: 0, yMax: 1.8, softness: 0.97, style: 'foam' },
    ],
  },
  barrels: {
    advisedKmh: 64,
    backstopOffset: 20,
    primitives: [
      { shape: 'cylinder', cx: -1.5, czOff: 0.0, halfW: 0.32, halfD: 0.32, yMin: 0, yMax: 0.92, softness: 0.55, style: 'barrel' },
      { shape: 'cylinder', cx: -0.5, czOff: 0.0, halfW: 0.32, halfD: 0.32, yMin: 0, yMax: 0.92, softness: 0.55, style: 'barrel' },
      { shape: 'cylinder', cx: 0.5, czOff: 0.0, halfW: 0.32, halfD: 0.32, yMin: 0, yMax: 0.92, softness: 0.55, style: 'barrel' },
      { shape: 'cylinder', cx: 1.5, czOff: 0.0, halfW: 0.32, halfD: 0.32, yMin: 0, yMax: 0.92, softness: 0.55, style: 'barrel' },
      { shape: 'cylinder', cx: -1.0, czOff: 1.5, halfW: 0.32, halfD: 0.32, yMin: 0, yMax: 0.92, softness: 0.55, style: 'barrel' },
      { shape: 'cylinder', cx: 0.0, czOff: 1.5, halfW: 0.32, halfD: 0.32, yMin: 0, yMax: 0.92, softness: 0.55, style: 'barrel' },
      { shape: 'cylinder', cx: 1.0, czOff: 1.5, halfW: 0.32, halfD: 0.32, yMin: 0, yMax: 0.92, softness: 0.55, style: 'barrel' },
      { shape: 'cylinder', cx: -0.5, czOff: 3.0, halfW: 0.32, halfD: 0.32, yMin: 0, yMax: 0.92, softness: 0.55, style: 'barrel' },
      { shape: 'cylinder', cx: 0.5, czOff: 3.0, halfW: 0.32, halfD: 0.32, yMin: 0, yMax: 0.92, softness: 0.55, style: 'barrel' },
    ],
  },
};

export const CRASH_EXTENSION_TYPES = Object.keys(
  CRASH_EXTENSION_SPEC
) as CrashExtensionType[];

export function isCrashExtensionType(type: ImpactType): type is CrashExtensionType {
  return type in CRASH_EXTENSION_SPEC;
}

/** Front-most z offset (rel. wallFrontZ) of an extension obstacle. */
export function crashExtensionEntryOffset(type: CrashExtensionType): number {
  let entry = Infinity;
  for (const p of CRASH_EXTENSION_SPEC[type].primitives) {
    const a = ((p.angleDeg ?? 0) * Math.PI) / 180;
    const zExtent = Math.abs(Math.cos(a)) * p.halfD + Math.abs(Math.sin(a)) * p.halfW;
    entry = Math.min(entry, p.czOff - zExtent);
  }
  return entry;
}

/**
 * Permanent BeamNG-style suspension test lanes (Hugo's reference videos
 * 2026-12-24, reorganised 2026-12-25 at his request: more elements,
 * every lane aligned, far from the crash lanes). Declarative spec
 * shared by the analytic ground height (suspensionLanes.ts, per-tire
 * collision) and the instanced geometry (buildStudio.ts) so visual and
 * collision cannot drift.
 *
 * Dedicated suspension zone east of the proving ground: crash lanes run
 * x=-148..+148 (obstacles at z~102, untouched); the 11 suspension lanes
 * sit at x=186..271 in regular 8.5 m steps — 38 m clear of the nearest
 * crash lane (narrow-gate, x=+148) — all parallel, same start line
 * (slab z=10), first element z=20, elements end z~65-68, flat exit to
 * z=82. Flat entry/exit on every lane.
 *  1. ribs       trapezoidal full-width ribs + half-height teeth.
 *  2. slats      low rectangular washboard.
 *  3. logs       staggered half-cylinders, alternating sides.
 *  4. whoops     smooth rounded cosine domes.
 *  5. twist      continuous anti-phase sine surface, slow articulation.
 *  6. speedbumps full-width rounded speed bumps in series.
 *  7. altbumps   one-wheel domes alternating left/right.
 *  8. potholes   raised plateau with alternating wheel-track dips.
 *  9. cobbles    cobblestone pavé dome grid.
 * 10. rumble     fine transverse rumble strips.
 * 11. drop       ramp up, plateau, stepped drop back to flat.
 */
export const SUSPENSION_ZONE = {
  xMin: 180.5,
  xMax: 276.5,
  zMin: 10,
  zMax: 82,
  laneSpacing: 8.5,
  firstLaneX: 186,
} as const;

export type SuspensionLaneKind =
  | 'ribs' | 'slats' | 'logs' | 'whoops' | 'twist'
  | 'speedbumps' | 'altbumps' | 'potholes' | 'cobbles' | 'rumble' | 'drop';

export interface SuspensionLaneSpec {
  id: string;
  kind: SuspensionLaneKind;
  laneX: number;
  /** Slab / surface extent along z (also the collision gate). */
  zMin: number;
  zMax: number;
  /** Element width across x (twist/potholes/cobbles/drop: surface width). */
  width: number;
  /** Centre z of the first element (twist: start of the sine waves). */
  firstZ: number;
  count: number;
  /** Element spacing along z (twist: wavelength). */
  pitch: number;
  /** Element height (logs: half-cylinder radius; twist: sine amplitude;
   *  potholes: dip depth below the plateau). */
  height: number;
  /** Ribs only: triangular tooth height between ribs. */
  toothHeight?: number;
  /** Logs only: segment length and |centre offset| from lane centre. */
  segmentLength?: number;
  segmentOffset?: number;
  /** Twist/potholes: platform base height the surface sits on. */
  baseHeight?: number;
}

const lane = (
  index: number,
  spec: Omit<SuspensionLaneSpec, 'laneX' | 'zMin' | 'zMax' | 'firstZ'>
): SuspensionLaneSpec => ({
  ...spec,
  laneX: SUSPENSION_ZONE.firstLaneX + index * SUSPENSION_ZONE.laneSpacing,
  zMin: SUSPENSION_ZONE.zMin,
  zMax: SUSPENSION_ZONE.zMax,
  firstZ: 20,
});

export const SUSPENSION_LANES_SPEC: readonly SuspensionLaneSpec[] = [
  lane(0, { id: 'ribs', kind: 'ribs', width: 2.9, count: 40, pitch: 1.15, height: 0.28, toothHeight: 0.14 }),
  lane(1, { id: 'slats', kind: 'slats', width: 2.9, count: 64, pitch: 0.75, height: 0.12 }),
  lane(2, { id: 'logs', kind: 'logs', width: 3.2, count: 36, pitch: 1.35, height: 0.15, segmentLength: 1.55, segmentOffset: 0.82 }),
  lane(3, { id: 'whoops', kind: 'whoops', width: 3.0, count: 14, pitch: 3.6, height: 0.30 }),
  lane(4, { id: 'twist', kind: 'twist', width: 4.6, count: 9, pitch: 5.0, height: 0.33, baseHeight: 0.32 }),
  lane(5, { id: 'speedbumps', kind: 'speedbumps', width: 3.2, count: 11, pitch: 4.5, height: 0.16 }),
  lane(6, { id: 'altbumps', kind: 'altbumps', width: 3.2, count: 21, pitch: 2.3, height: 0.18 }),
  lane(7, { id: 'potholes', kind: 'potholes', width: 3.6, count: 14, pitch: 3.4, height: 0.12, baseHeight: 0.14 }),
  lane(8, { id: 'cobbles', kind: 'cobbles', width: 3.4, count: 86, pitch: 0.55, height: 0.08 }),
  lane(9, { id: 'rumble', kind: 'rumble', width: 3.0, count: 157, pitch: 0.30, height: 0.04 }),
  lane(10, { id: 'drop', kind: 'drop', width: 3.4, count: 3, pitch: 10, height: 0.45 }),
];

/**
 * Direct zone access (2026-12-26): the suspension zone (east,
 * x=186..271) and the crash-zone west extension (x=-166..-274) sit
 * ~220 m from the spawn, so the HUD offers one-click teleports to each
 * zone entry instead of a long drive to find them. Entries are derived
 * from the zone specs so they cannot drift from the painted borders:
 * car centred on the zone, on the spawn line (z=0), facing +Z down the
 * lanes — suspension: 10 m flat to the slab, 20 m to the first
 * element; crash: the full ~102 m approach to the obstacle row.
 * Both spots are flat tarmac clear of lamps and obstacles.
 */
export type ZoneId = 'suspension' | 'crash';

export interface ZoneEntry {
  id: ZoneId;
  label: string;
  tag: string;
  x: number;
  z: number;
  yawRad: number;
}

export const ZONE_ENTRIES: Record<ZoneId, ZoneEntry> = {
  suspension: {
    id: 'suspension',
    label: 'Suspension Zone',
    tag: 'Teleport to the 11 suspension lanes (east), car repaired',
    x: (SUSPENSION_ZONE.xMin + SUSPENSION_ZONE.xMax) / 2,
    z: 0,
    yawRad: 0,
  },
  crash: {
    id: 'crash',
    label: 'Crash Zone',
    tag: 'Teleport to the west crash lanes, car repaired',
    x:
      (CRASH_ZONE.xMin +
        (PERMANENT_OBSTACLE_LANES['double-wedge'] - CRASH_ZONE.laneSpacing / 2)) /
      2,
    z: 0,
    yawRad: 0,
  },
};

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
    clearcoatRoughness: 0.075,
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
    clearcoatRoughness: 0.075,
  },
  {
    id: 'sao-paulo',
    name: 'Acid Yellow',
    code: 'Y04',
    hex: '#c4cf1c',
    metalness: 0.05,
    roughness: 0.20,
    clearcoat: 1.0,
    clearcoatRoughness: 0.075,
  },
  {
    id: 'twilight-purple',
    name: 'Twilight Purple',
    code: 'P05',
    hex: '#572485',
    metalness: 0.14,
    roughness: 0.22,
    clearcoat: 1.0,
    clearcoatRoughness: 0.075,
  },
  {
    id: 'fire-orange',
    name: 'Solar Orange',
    code: 'O06',
    hex: '#e04e14',
    metalness: 0.08,
    roughness: 0.22,
    clearcoat: 1.0,
    clearcoatRoughness: 0.075,
  },
  {
    id: 'brooklyn-grey',
    name: 'Storm Grey',
    code: 'S07',
    hex: '#74808e',
    metalness: 0.15,
    roughness: 0.23,
    clearcoat: 1.0,
    clearcoatRoughness: 0.080,
  },
  {
    id: 'black-sapphire',
    name: 'Obsidian Black',
    code: 'K08',
    hex: '#10141b',
    metalness: 0.15,
    roughness: 0.19,
    clearcoat: 1.0,
    clearcoatRoughness: 0.070,
  },
  {
    id: 'alpine-white',
    name: 'Glacier White',
    code: 'W09',
    hex: '#e4e8ee',
    metalness: 0.03,
    roughness: 0.20,
    clearcoat: 1.0,
    clearcoatRoughness: 0.075,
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
    fogHex: '#e8eef2',
    floorHex: '#dfdcd5',
    floorRoughness: 0.88,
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
    hemiIntensity: 0.20,
    rimColor: '#5c7da8',
    rimIntensity: 0.22,
    fillColor: '#4e6990',
    fillIntensity: 0.0,
    exposure: 0.90,
    envIntensity: 0.38,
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
    keyIntensity: 0.16,
    hemiSky: '#16253e',
    hemiGround: '#020306',
    hemiIntensity: 0.13,
    rimColor: '#486898',
    rimIntensity: 0.12,
    fillColor: '#36507a',
    fillIntensity: 0.0,
    exposure: 0.92,
    envIntensity: 0.30,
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
  hoodOpen: false,
  trunkOpen: false,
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
