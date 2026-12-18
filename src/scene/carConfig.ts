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
  | 'pillars'
  | 'blocks'
  | 'wedge'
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
    name: 'BMW M4 G82 Competition',
    shortLabel: 'M4 G82',
    subtitle: '2024 M4 G82 3D HD · Moteur S58 · Intérieur complet',
    modelUrl: '/models/bmw_m4_g82/scene.gltf',
  },
  {
    id: 'bmw-m4-f82',
    variant: 'f82',
    name: 'BMW M4 F82 Coupé',
    shortLabel: 'M4 F82',
    subtitle: 'M4 F82 3D HD · Moteur S55 Biturbo · Toit Carbone',
    modelUrl: '/models/bmw_m4_f82/scene.gltf',
  },
  {
    id: 'bmw-x7-m60i',
    variant: 'x7',
    name: 'BMW X7 M60i xDrive',
    shortLabel: 'X7 M60i',
    subtitle: 'SUV X7 M60i 3D HD · V8 Biturbo · Châssis complet',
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
    label: 'Mur 100%',
    tag: 'Euro NCAP FWRB',
    description: 'Barrière rigide pleine largeur',
    category: 'barrier',
  },
  {
    id: 'offset40',
    label: 'Décalé 40%',
    tag: 'Euro NCAP / IIHS',
    description: 'Choc frontal décalé côté conducteur',
    category: 'barrier',
  },
  {
    id: 'small25',
    label: 'Overlap 25%',
    tag: 'IIHS Small Overlap',
    description: 'Choc coin rigide hors longeron',
    category: 'barrier',
  },
  {
    id: 'pole',
    label: 'Poteau',
    tag: 'Choc Poteau Central',
    description: 'Poteau acier rigide Ø 40 cm',
    category: 'barrier',
  },
  {
    id: 'side-mdb',
    label: 'Latéral MDB',
    tag: 'Euro NCAP AE-MDB',
    description: 'Chariot barrière déformable choc latéral 90°',
    category: 'side',
  },
  {
    id: 'side-pole',
    label: 'Poteau Latéral',
    tag: 'Euro NCAP Pole 75°',
    description: 'Choc latéral oblique contre poteau acier rigide',
    category: 'side',
  },
  {
    id: 'c2c-headon',
    label: 'BMW vs BMW',
    tag: 'Euro NCAP MPDB 50%',
    description: 'Choc frontal décalé 50% entre deux BMW 3D HD',
    category: 'c2c',
  },
  {
    id: 'c2c-tbone',
    label: 'T-Bone BMW',
    tag: 'Intersection Latéral',
    description: 'Collision latérale T-Bone entre deux BMW 3D HD',
    category: 'c2c',
  },
  {
    id: 'ramp',
    label: 'Rampe Tonneau',
    tag: 'BeamNG Corkscrew',
    description: 'Rampe asymétrique d’envol et tonneaux 3D complets',
    category: 'beamng',
  },
  {
    id: 'pillars',
    label: 'Piliers Béton',
    tag: 'BeamNG Slalom',
    description: 'Piliers béton décalés à impacts multiples',
    category: 'beamng',
  },
  {
    id: 'blocks',
    label: 'Blocs Béton',
    tag: 'BeamNG Essieux',
    description: 'Blocs étagés brise-suspensions et essieux',
    category: 'beamng',
  },
  {
    id: 'wedge',
    label: 'Coin Acier',
    tag: 'BeamNG Wedge',
    description: 'Éperon acier triangulaire : arrachement latéral et tonneaux',
    category: 'beamng',
  },
  {
    id: 'bumps',
    label: 'Casse-Essieux',
    tag: 'BeamNG Bumps',
    description: '4 dos-d’âne béton décalés qui brisent les suspensions',
    category: 'beamng',
  },
];

export type CaliperId = 'm-red' | 'm-gold' | 'm-blue';
export type StudioId = 'daylight' | 'dark' | 'midnight';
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
  { kmh: 10, label: '10 km/h', tag: 'Choc Parking' },
  { kmh: 30, label: '30 km/h', tag: 'Urbain' },
  { kmh: 50, label: '50 km/h', tag: 'Euro NCAP' },
  { kmh: 64, label: '64 km/h', tag: 'IIHS' },
  { kmh: 100, label: '100 km/h', tag: 'Crash Sévère' },
  { kmh: 150, label: '150 km/h', tag: 'Autoroute +' },
  { kmh: 200, label: '200 km/h', tag: 'BeamNG Extrême' },
  { kmh: 250, label: '250 km/h', tag: 'V-Max' },
  { kmh: 300, label: '300 km/h', tag: 'Destruction Totale' },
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
  wallWidth: 22,
  wallHeight: 6.4,
  wallDepth: 3.2,
  laneHalfWidth: 3.2,
} as const;

export const PAINT_FINISHES: PaintFinish[] = [
  {
    id: 'isle-of-man',
    name: 'Isle of Man Green',
    code: 'C4G',
    // Deep saturated BMW Isle of Man Green Metallic with mirror-wet factory clearcoat
    hex: '#085b40',
    metalness: 0.68,
    roughness: 0.14,
    clearcoat: 1.0,
    clearcoatRoughness: 0.035,
  },
  {
    id: 'frozen-blue',
    name: 'Frozen Portimao Blue',
    code: 'C4W',
    hex: '#164690',
    metalness: 0.58,
    roughness: 0.42,
    clearcoat: 0.24,
    clearcoatRoughness: 0.34,
  },
  {
    id: 'toronto-red',
    name: 'Toronto Red',
    code: 'C3G',
    hex: '#a81216',
    metalness: 0.64,
    roughness: 0.16,
    clearcoat: 1.0,
    clearcoatRoughness: 0.045,
  },
  {
    id: 'sao-paulo',
    name: 'Sao Paulo Yellow',
    code: 'C4H',
    hex: '#c4d118',
    metalness: 0.24,
    roughness: 0.15,
    clearcoat: 1.0,
    clearcoatRoughness: 0.045,
  },
  {
    id: 'twilight-purple',
    name: 'Twilight Purple',
    code: 'P28',
    hex: '#572285',
    metalness: 0.68,
    roughness: 0.15,
    clearcoat: 1.0,
    clearcoatRoughness: 0.04,
  },
  {
    id: 'fire-orange',
    name: 'Fire Orange',
    code: 'U94',
    hex: '#e84f10',
    metalness: 0.38,
    roughness: 0.15,
    clearcoat: 1.0,
    clearcoatRoughness: 0.045,
  },
  {
    id: 'brooklyn-grey',
    name: 'Brooklyn Grey',
    code: 'C4P',
    hex: '#737f8c',
    metalness: 0.46,
    roughness: 0.17,
    clearcoat: 1.0,
    clearcoatRoughness: 0.05,
  },
  {
    id: 'black-sapphire',
    name: 'Black Sapphire',
    code: '475',
    hex: '#0e1116',
    metalness: 0.74,
    roughness: 0.14,
    clearcoat: 1.0,
    clearcoatRoughness: 0.04,
  },
  {
    id: 'alpine-white',
    name: 'Alpine White',
    code: '300',
    hex: '#e4e9ef',
    metalness: 0.12,
    roughness: 0.16,
    clearcoat: 1.0,
    clearcoatRoughness: 0.045,
  },
];

export const CALIPER_FINISHES: CaliperFinish[] = [
  { id: 'm-red', name: 'M Red', hex: '#c8161e' },
  { id: 'm-gold', name: 'M Carbon Gold', hex: '#c99624' },
  { id: 'm-blue', name: 'M Blue', hex: '#1054b8' },
];

export const STUDIO_THEMES: StudioTheme[] = [
  {
    id: 'daylight',
    label: 'Grid Daylight',
    isLightUI: true,
    bgHex: '#9cb5cf',
    fogHex: '#b2c2d4',
    floorHex: '#cfd6de',
    floorRoughness: 0.86,
    floorMetalness: 0.02,
    keyColor: '#fff5e6',
    keyIntensity: 1.55,
    hemiSky: '#c6ddf7',
    hemiGround: '#4a5562',
    hemiIntensity: 0.52,
    rimColor: '#d4e4f7',
    rimIntensity: 0.55,
    fillColor: '#c4d6ec',
    fillIntensity: 0.32,
    exposure: 0.86,
    envIntensity: 0.82,
  },
  {
    id: 'dark',
    label: 'Dark Grid',
    isLightUI: false,
    bgHex: '#0b0e14',
    fogHex: '#0c1018',
    floorHex: '#d4dce6',
    floorRoughness: 0.56,
    floorMetalness: 0.14,
    keyColor: '#fff6ea',
    keyIntensity: 1.65,
    hemiSky: '#a2bce4',
    hemiGround: '#1a2028',
    hemiIntensity: 0.58,
    rimColor: '#a2c2ec',
    rimIntensity: 0.78,
    fillColor: '#c0d2e8',
    fillIntensity: 0.55,
    exposure: 0.94,
    envIntensity: 0.88,
  },
  {
    id: 'midnight',
    label: 'Midnight Grid',
    isLightUI: false,
    bgHex: '#050811',
    fogHex: '#060a15',
    floorHex: '#9eb4cf',
    floorRoughness: 0.46,
    floorMetalness: 0.20,
    keyColor: '#dceaff',
    keyIntensity: 1.52,
    hemiSky: '#6890cc',
    hemiGround: '#080c16',
    hemiIntensity: 0.48,
    rimColor: '#72b4ff',
    rimIntensity: 0.95,
    fillColor: '#8eb2de',
    fillIntensity: 0.48,
    exposure: 0.94,
    envIntensity: 0.86,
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
    label: 'Chase Crash',
    position: [-4.4, 1.95, -6.8],
    target: [0.0, 0.72, 2.2],
    fov: 38,
  },
  {
    id: 'cockpit',
    label: 'Cockpit',
    position: [0.34, 1.06, -0.34],
    target: [0.24, 0.86, 2.8],
    fov: 56,
  },
  {
    id: 'hood',
    label: 'Capot',
    position: [0.0, 1.38, 0.35],
    target: [0.0, 0.72, 6.2],
    fov: 50,
  },
  {
    id: 'wall-side',
    label: 'Mur Profil',
    position: [9.4, 1.38, 100.8],
    target: [0.0, 0.68, 101.0],
    fov: 35,
  },
  {
    id: 'wall-34',
    label: 'Mur 3/4',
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
  camera: 'grid100',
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
