import * as THREE from 'three';
import { CaliperFinish, LightMode, PaintFinish } from './carConfig';
import { ProceduralTextureSet } from './textures';
import { computeDamagedPaintMaterialParams } from './vehicleStateRules';
import { computeMirrorReflectivity } from './carMirrorReflection';
import {
  type RealisticGraphicsConfig,
  type RealisticSharedUniforms,
  type RealisticTextureBundle,
  patchMaterialForRealism,
} from './realisticGraphics';

/**
 * Adds physically-inspired automotive glass Fresnel opacity: clear straight-in view of the cabin
 * interior without any grey/black veil, transitioning smoothly to crisp reflective sky glass at grazing angles.
 * Safe to compose before JBeamGpuSkinningState.patchMaterial().
 */
export function applyAutomotiveGlassFresnel(
  mat: THREE.MeshPhysicalMaterial,
  directOpacity: number,
  grazingOpacity: number
): void {
  const prevCompile = mat.onBeforeCompile;
  const dStr = directOpacity.toFixed(3);
  const gStr = grazingOpacity.toFixed(3);
  mat.onBeforeCompile = (shader, renderer) => {
    if (prevCompile) prevCompile.call(mat, shader, renderer);
    if (shader.fragmentShader.includes('#include <opaque_fragment>')) {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <opaque_fragment>',
        `{
          if (diffuseColor.a < 0.72) {
            float gNdv = abs(dot(normalize(normal), normalize(vViewPosition)));
            float gFres = pow(1.0 - clamp(gNdv, 0.0, 1.0), 2.5);
            diffuseColor.a = clamp(mix(${dStr}, ${gStr}, gFres), 0.14, 0.74);
          }
        }
        #include <opaque_fragment>`
      );
    }
  };
  mat.customProgramCacheKey = () => `auto-glass-fresnel-${dStr}-${gStr}`;
}

/**
 * Shared snow-cover uniform for the procedural GLB tire material
 * (loadGltfCar): setSnowAmount writes it, the tire shader packs snow
 * into the tread grooves and whitens the sidewall shoulder.
 */
export const TIRE_SNOW_UNIFORM = { value: 0 };

export interface CarMaterials {
  paint: THREE.MeshPhysicalMaterial;
  carbon: THREE.MeshPhysicalMaterial;
  carbonRoof: THREE.MeshPhysicalMaterial;
  satinBlackTrim: THREE.MeshStandardMaterial;
  glossBlackTrim: THREE.MeshPhysicalMaterial;
  panelGapDark: THREE.MeshStandardMaterial;
  radiatorDepth: THREE.MeshStandardMaterial;
  blackChrome: THREE.MeshStandardMaterial;
  exhaustSoot: THREE.MeshStandardMaterial;
  chrome: THREE.MeshStandardMaterial;
  windshieldGlass: THREE.MeshPhysicalMaterial;
  tintedGlass: THREE.MeshPhysicalMaterial;
  headlightLens: THREE.MeshPhysicalMaterial;
  headlightCavity: THREE.MeshStandardMaterial;
  drlBlade: THREE.MeshStandardMaterial;
  headlightOptic: THREE.MeshStandardMaterial;
  turnSignalAmber: THREE.MeshStandardMaterial;
  taillightLens: THREE.MeshPhysicalMaterial;
  taillightBlade: THREE.MeshStandardMaterial;
  reverseLight: THREE.MeshStandardMaterial;
  reflectorRed: THREE.MeshStandardMaterial;
  mirrorGlass: THREE.MeshStandardMaterial;
  tireTread: THREE.MeshStandardMaterial;
  tireSidewall: THREE.MeshStandardMaterial;
  alloyMachined: THREE.MeshStandardMaterial;
  alloyForgedDark: THREE.MeshStandardMaterial;
  brakeRotor: THREE.MeshStandardMaterial;
  brakeCaliper: THREE.MeshPhysicalMaterial;
  caliperLogo: THREE.MeshStandardMaterial;
  bmwRoundel: THREE.MeshStandardMaterial;
  m4Badge: THREE.MeshStandardMaterial;
  licensePlate: THREE.MeshStandardMaterial;
  interiorDark: THREE.MeshStandardMaterial;
  interiorTrim: THREE.MeshStandardMaterial;
  ambientAccent: THREE.MeshStandardMaterial;
  applyPaint: (finish: PaintFinish) => void;
  applyCaliper: (finish: CaliperFinish) => void;
  applyLightMode: (mode: LightMode) => void;
  applyCrashDamage: (
    windshieldDamage: number,
    headlightDamage: number,
    bodyCrushRatio?: number,
    fireIntensity?: number
  ) => void;
  setDrivingLights: (braking: boolean, reversing: boolean) => void;
  /** Blink the model's own turn-signal optics (amber emissive on/off). */
  setTurnSignal: (on: boolean) => void;
  /**
   * Front indicator switchback for models with NO dedicated front signal
   * optic in the GLB (verified in the model files): 'drl' = front DRL bars
   * blink amber (X7 running_l/r), 'optic' = headlight projector optic
   * blinks amber (G82 lowhighbeam), null = dedicated signal optic exists
   * (F82 headsignal). Rear/mirror dedicated signals blink in all cases.
   */
  setFrontSignalSwitchback: (mode: 'drl' | 'optic' | null) => void;
  /**
   * Snow on the wheels: tires/rims whiten and roughen with the car
   * snow amount, low parts pick up brown-grey slush dirt. Amount 0
   * restores the exact factory colours/roughness.
   */
  setSnowAmount: (amount: number, dirt: number) => void;
  applyRealisticEffects: (
    config: RealisticGraphicsConfig,
    bundle: RealisticTextureBundle,
    sharedUniforms: RealisticSharedUniforms
  ) => void;
  dispose: () => void;
}

export function createCarMaterials(textures: ProceduralTextureSet): CarMaterials {
  // Liquid-mirror metallic clearcoat automotive paint (reflects live CubeCamera cleanly with zero bump ripple)
  const paint = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color('#095a3f'),
    bumpMap: textures.paintFlakeBump,
    bumpScale: 0,
    metalness: 0.94,
    roughness: 0.020,
    ior: 1.52,
    reflectivity: 1.0,
    specularIntensity: 1.0,
    clearcoat: 1.0,
    clearcoatRoughness: 0.006,
    envMapIntensity: 2.15,
  });

  // Rich dark 2x2 twill carbon fiber for mirrors, splitter, skirts & bladed diffuser (readable weave & sculpting!)
  const carbon = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color('#9ea9b8'),
    map: textures.carbonColor,
    bumpMap: textures.carbonBump,
    bumpScale: 0.010,
    metalness: 0.14,
    roughness: 0.34,
    specularIntensity: 0.55,
    clearcoat: 0.65,
    clearcoatRoughness: 0.065,
    envMapIntensity: 1.05,
  });

  // Dedicated near-black woven carbon-fiber roof panel with crisp glossy clearcoat (readable 2x2 twill weave + sky reflection!)
  const carbonRoof = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color('#a8b4c4'),
    map: textures.carbonColor,
    bumpMap: textures.carbonBump,
    bumpScale: 0.013,
    metalness: 0.20,
    roughness: 0.30,
    specularIntensity: 0.80,
    clearcoat: 0.96,
    clearcoatRoughness: 0.030,
    envMapIntensity: 1.38,
  });

  // Identical satin-black kidney grille / window rubber seals (strictly symmetrical, never silvery)
  const satinBlackTrim = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#0a0c10'),
    metalness: 0.05,
    roughness: 0.52,
    envMapIntensity: 0.40,
  });

  // Gloss-black Shadowline window surround, roof ditch mouldings & slim B-pillars (crisp dark graphite gloss!)
  const glossBlackTrim = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color('#10151d'),
    metalness: 0.05,
    roughness: 0.12,
    specularIntensity: 0.85,
    clearcoat: 0.96,
    clearcoatRoughness: 0.04,
    envMapIntensity: 1.05,
  });

  // Ultra-dark panel shutline gaps & wheel-well liners (zero light gray plastic!)
  const panelGapDark = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#040507'),
    metalness: 0.04,
    roughness: 0.90,
  });

  // Deep dark radiator & lower air intake interior backing
  const radiatorDepth = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#ffffff'),
    map: textures.darkRadiatorMesh,
    metalness: 0.18,
    roughness: 0.72,
  });

  // Authentic BMW M Competition Black-Chrome quad exhaust tips (rich smoked metallic inner-tube depth!)
  const blackChrome = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#788496'),
    metalness: 0.88,
    roughness: 0.18,
    envMapIntensity: 1.55,
  });

  const exhaustSoot = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#161a22'),
    metalness: 0.48,
    roughness: 0.54,
    side: THREE.DoubleSide,
  });

  const chrome = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#e8eef6'),
    metalness: 0.96,
    roughness: 0.065,
    envMapIntensity: 1.65,
  });

  // Realistic laminated optical windshield glass: crystal-clear view of cabin straight-on + crisp sky Fresnel reflections
  const windshieldGlass = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color('#16242e'),
    metalness: 0.0,
    roughness: 0.016,
    ior: 1.52,
    reflectivity: 1.0,
    specularIntensity: 1.0,
    clearcoat: 1.0,
    clearcoatRoughness: 0.014,
    transparent: true,
    opacity: 0.18,
    depthWrite: false,
    envMapIntensity: 1.25,
    side: THREE.DoubleSide,
  });
  applyAutomotiveGlassFresnel(windshieldGlass, 0.16, 0.68); // direct: cabin/cockpit readable; grazing: near-black reflective like the reference

  const tintedGlass = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color('#101c24'),
    metalness: 0.0,
    roughness: 0.016,
    ior: 1.52,
    reflectivity: 1.0,
    specularIntensity: 1.0,
    clearcoat: 1.0,
    clearcoatRoughness: 0.014,
    transparent: true,
    opacity: 0.24,
    depthWrite: false,
    envMapIntensity: 1.30,
    side: THREE.DoubleSide,
  });
  applyAutomotiveGlassFresnel(tintedGlass, 0.24, 0.74);

  // Crystal-clear flush curved polycarbonate headlight outer cover revealing sculpted inner projectors & reflectors
  const headlightLens = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color('#eaf3ff'),
    metalness: 0.0,
    roughness: 0.016,
    ior: 1.52,
    clearcoat: 1.0,
    clearcoatRoughness: 0.015,
    transparent: true,
    opacity: 0.14,
    depthWrite: false,
    envMapIntensity: 1.20,
  });

  const headlightCavity = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#0a0d12'),
    metalness: 0.42,
    roughness: 0.24,
    envMapIntensity: 0.95,
  });

  // Razor-sharp glowing pure-white DRL blades (vibrant in daylight & pitch night!)
  const drlBlade = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#ffffff'),
    emissive: new THREE.Color('#f5f9ff'),
    emissiveIntensity: 4.5,
    roughness: 0.08,
    toneMapped: false,
  });

  const headlightOptic = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#eef6ff'),
    emissive: new THREE.Color('#f0f7ff'),
    emissiveIntensity: 0.42,
    roughness: 0.06,
    metalness: 0.68,
    envMapIntensity: 1.65,
    toneMapped: false,
  });

  const turnSignalAmber = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#ff9500'),
    emissive: new THREE.Color('#ff7b00'),
    emissiveIntensity: 0.0,
    roughness: 0.14,
    toneMapped: false,
  });

  // Jewel-like lightly smoked polycarbonate taillight lens revealing deep 3D LED/OLED signature blades
  const taillightLens = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color('#3a060b'),
    emissive: new THREE.Color('#000000'),
    emissiveIntensity: 0.0,
    metalness: 0.0,
    roughness: 0.018,
    ior: 1.52,
    clearcoat: 1.0,
    clearcoatRoughness: 0.016,
    transparent: true,
    opacity: 0.14,
    depthWrite: false,
    envMapIntensity: 1.10,
  });

  // High-intensity pure spectral crimson 3D OLED / Laserlight LED signature tubes (ZERO green channel so it NEVER shifts orange!)
  const taillightBlade = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#ff0000'),
    emissive: new THREE.Color('#ff0004'),
    emissiveIntensity: 1.9,
    roughness: 0.08,
    toneMapped: false,
  });

  const reverseLight = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#dce4ee'),
    emissive: new THREE.Color('#e2e8f0'),
    emissiveIntensity: 0.3,
    roughness: 0.16,
    metalness: 0.35,
  });

  const reflectorRed = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#7f0d14'),
    emissive: new THREE.Color('#3f0306'),
    emissiveIntensity: 0.45,
    roughness: 0.20,
    metalness: 0.22,
  });

  const mirrorGlass = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color('#eef5fc'),
    metalness: 0.98,
    roughness: 0.018,
    clearcoat: 1.0,
    clearcoatRoughness: 0.012,
    reflectivity: 1.0,
    envMapIntensity: 1.9,
    side: THREE.DoubleSide,
  });

  // Low-profile Michelin Pilot Sport performance rubber with visible tread pattern & subtle sidewall markings
  const tireTread = new THREE.MeshStandardMaterial({
    // Dusty warm tint over the tread texture: real rubber is grey-brown, never blue-black
    color: new THREE.Color('#a89e92'),
    map: textures.tireTreadColor,
    bumpMap: textures.tireTreadBump,
    bumpScale: 0.028,
    metalness: 0.0,
    roughness: 0.94,
    envMapIntensity: 0.18,
  });

  const tireSidewall = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#b3aa9e'),
    map: textures.tireSidewallColor,
    bumpMap: textures.tireSidewallBump,
    bumpScale: 0.015,
    metalness: 0.0,
    roughness: 0.90,
    envMapIntensity: 0.18,
  });

  // Bi-Color Forged Performance Wheels: diamond-cut metallic spoke faces + rich satin gunmetal barrels
  const alloyMachined = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color('#dce3ec'),
    metalness: 0.94,
    roughness: 0.21,
    clearcoat: 0.55,
    clearcoatRoughness: 0.08,
    envMapIntensity: 1.15,
  });

  const alloyForgedDark = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color('#667182'),
    metalness: 0.88,
    roughness: 0.28,
    clearcoat: 0.52,
    clearcoatRoughness: 0.10,
    envMapIntensity: 1.15,
  });
  alloyForgedDark.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vAlloyObjNorm;
        varying vec3 vAlloyObjPos;`
      )
      .replace(
        '#include <beginnormal_vertex>',
        `#include <beginnormal_vertex>
        vAlloyObjNorm = normalize(objectNormal);
        vAlloyObjPos = position;`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vAlloyObjNorm;
        varying vec3 vAlloyObjPos;`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        // Bi-color diamond-cut machined outer spoke faces over darker recessed gunmetal barrels & pockets
        float faceAlign = smoothstep(0.54, 0.86, abs(normalize(vAlloyObjNorm).x));
        vec3 darkGunmetal = diffuseColor.rgb * 0.56;
        vec3 diamondCut = vec3(0.78, 0.82, 0.88);
        diffuseColor.rgb = mix(darkGunmetal, diamondCut, faceAlign * 0.72);`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        float faceRough = smoothstep(0.54, 0.86, abs(normalize(vAlloyObjNorm).x));
        roughnessFactor = mix(0.34, 0.20, faceRough);`
      );
  };
  alloyForgedDark.customProgramCacheKey = () => 'alloy-bicolor-forged-v1';

  const brakeRotor = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#e6ecf4'),
    map: textures.brakeRotorColor,
    bumpMap: textures.brakeRotorBump,
    bumpScale: 0.0085,
    metalness: 0.90,
    roughness: 0.26,
    envMapIntensity: 1.42,
  });

  const brakeCaliper = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color('#d81822'),
    metalness: 0.34,
    roughness: 0.18,
    clearcoat: 1.0,
    clearcoatRoughness: 0.05,
    envMapIntensity: 1.38,
  });

  const caliperLogo = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#ffffff'),
    map: textures.caliperLogo,
    transparent: true,
    alphaTest: 0.15,
    metalness: 0.35,
    roughness: 0.25,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });

  const bmwRoundel = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#ffffff'),
    map: textures.bmwRoundel,
    metalness: 0.30,
    roughness: 0.18,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });

  const m4Badge = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#ffffff'),
    map: textures.m4Badge,
    metalness: 0.45,
    roughness: 0.24,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });

  const licensePlate = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#ffffff'),
    map: textures.licensePlate,
    metalness: 0.14,
    roughness: 0.38,
  });

  // Readable sculpted charcoal-anthracite leather seats & tactile cabin trim visible clearly through optical glass
  const interiorDark = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#2a323e'),
    metalness: 0.05,
    roughness: 0.64,
    envMapIntensity: 0.78,
  });

  const interiorTrim = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#202732'),
    metalness: 0.18,
    roughness: 0.54,
    envMapIntensity: 0.72,
  });

  const ambientAccent = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#2596f3'),
    emissive: new THREE.Color('#1d84e8'),
    emissiveIntensity: 1.2,
    roughness: 0.25,
  });

  const all: THREE.Material[] = [
    paint,
    carbon,
    carbonRoof,
    satinBlackTrim,
    glossBlackTrim,
    panelGapDark,
    radiatorDepth,
    blackChrome,
    exhaustSoot,
    chrome,
    windshieldGlass,
    tintedGlass,
    headlightLens,
    headlightCavity,
    drlBlade,
    headlightOptic,
    turnSignalAmber,
    taillightLens,
    taillightBlade,
    reverseLight,
    reflectorRed,
    mirrorGlass,
    tireTread,
    tireSidewall,
    alloyMachined,
    alloyForgedDark,
    brakeRotor,
    brakeCaliper,
    caliperLogo,
    bmwRoundel,
    m4Badge,
    licensePlate,
    interiorDark,
    interiorTrim,
    ambientAccent,
  ];

  let currentLightMode: LightMode = 'drl';
  let isWindshieldCracked = false;
  let lastHeadlightDmg = 0;
  let isBraking = false;
  let isReversing = false;
  let turnSignalOn = false;
  let frontSignalSwitchback: 'drl' | 'optic' | null = null;
  const DRL_EMISSIVE = new THREE.Color('#f5f9ff');
  const OPTIC_EMISSIVE = new THREE.Color('#f0f7ff');
  const SIGNAL_AMBER = new THREE.Color('#ff7b00');

  const syncLightIntensities = (mode: LightMode, headlightDamage: number) => {
    const alive = headlightDamage > 0.72 ? 0 : Math.max(0, 1 - headlightDamage * 1.15);
    const brakeBoost = isBraking ? 2.0 : 0;
    if (mode === 'off') {
      drlBlade.emissiveIntensity = 0.02 * alive;
      headlightOptic.emissiveIntensity = 0.02 * alive;
      taillightBlade.emissiveIntensity = isBraking ? 3.2 : 0.06;
      taillightLens.emissiveIntensity = 0.0;
      turnSignalAmber.emissiveIntensity = turnSignalOn ? 5.5 * alive : 0.0;
      ambientAccent.emissiveIntensity = 0.1;
    } else if (mode === 'drl') {
      // Daylight DRL: bright signature, not a bloom torch (threshold stays 1.35)
      drlBlade.emissiveIntensity = 4.5 * alive;
      headlightOptic.emissiveIntensity = 0.14 * alive;
      taillightBlade.emissiveIntensity = 1.9 + brakeBoost;
      taillightLens.emissiveIntensity = 0.0;
      turnSignalAmber.emissiveIntensity = turnSignalOn ? 5.5 * alive : 0.0;
      ambientAccent.emissiveIntensity = 1.0;
    } else {
      drlBlade.emissiveIntensity = 6.5 * alive;
      headlightOptic.emissiveIntensity = 9.0 * alive;
      taillightBlade.emissiveIntensity = 2.6 + brakeBoost;
      taillightLens.emissiveIntensity = 0.0;
      turnSignalAmber.emissiveIntensity = turnSignalOn ? 5.5 * alive : 0.0;
      ambientAccent.emissiveIntensity = 1.6;
    }
    // Front switchback: models without a dedicated front signal optic blink
    // amber INSIDE their headlight (DRL bars on X7, projector optic on G82).
    drlBlade.emissive.copy(DRL_EMISSIVE);
    headlightOptic.emissive.copy(OPTIC_EMISSIVE);
    if (turnSignalOn && frontSignalSwitchback === 'drl') {
      drlBlade.emissive.copy(SIGNAL_AMBER);
      drlBlade.emissiveIntensity = 5.5 * alive;
    } else if (turnSignalOn && frontSignalSwitchback === 'optic') {
      headlightOptic.emissive.copy(SIGNAL_AMBER);
      headlightOptic.emissiveIntensity = 5.5 * alive;
    }
    reverseLight.emissiveIntensity = isReversing ? 6.5 : 0.08;
    headlightLens.opacity = headlightDamage > 0.3 ? Math.min(0.62, 0.20 + headlightDamage * 0.36) : 0.16;
    headlightLens.roughness = headlightDamage > 0.3 ? 0.02 + headlightDamage * 0.42 : 0.015;
  };

  // Snow wheel/dirt state (base colours captured for exact restore).
  let lastSnowAmount = -1;
  let realisticPatched = false;
  let lastSnowDirt = -1;
  const TIRE_TREAD_BASE = tireTread.color.clone();
  const TIRE_SIDE_BASE = tireSidewall.color.clone();
  const ALLOY_MACHINED_BASE = alloyMachined.color.clone();
  const ALLOY_DARK_BASE = alloyForgedDark.color.clone();
  const ROTOR_BASE = brakeRotor.color.clone();
  const SATIN_BASE = satinBlackTrim.color.clone();
  const PANEL_GAP_BASE = panelGapDark.color.clone();
  const SNOW_TINT = new THREE.Color('#f2f5f8');
  const SLUSH_TINT = new THREE.Color('#6b5f4e');

  let baseRoughness = 0.16;
  let baseClearcoat = 1.0;
  let baseClearcoatRoughness = 0.070;
  let lastWindshieldDmg = -1;
  let lastBodyCrushRatio = -1;
  let lastAppliedHeadlightDmg = -1;

  return {
    paint,
    carbon,
    carbonRoof,
    satinBlackTrim,
    glossBlackTrim,
    panelGapDark,
    radiatorDepth,
    blackChrome,
    exhaustSoot,
    chrome,
    windshieldGlass,
    tintedGlass,
    headlightLens,
    headlightCavity,
    drlBlade,
    headlightOptic,
    turnSignalAmber,
    taillightLens,
    taillightBlade,
    reverseLight,
    reflectorRed,
    mirrorGlass,
    tireTread,
    tireSidewall,
    alloyMachined,
    alloyForgedDark,
    brakeRotor,
    brakeCaliper,
    caliperLogo,
    bmwRoundel,
    m4Badge,
    licensePlate,
    interiorDark,
    interiorTrim,
    ambientAccent,
    applyPaint(finish: PaintFinish) {
      baseRoughness = finish.roughness;
      baseClearcoat = finish.clearcoat;
      baseClearcoatRoughness = finish.clearcoatRoughness;
      lastBodyCrushRatio = -1;
      const cleanParams = computeDamagedPaintMaterialParams(finish, 0);
      const mirrorSpec = computeMirrorReflectivity(finish.clearcoat);
      paint.color.set(finish.hex);
      paint.metalness = finish.metalness;
      paint.roughness = cleanParams.roughness;
      paint.clearcoat = cleanParams.clearcoat;
      paint.clearcoatRoughness = cleanParams.clearcoatRoughness;
      paint.specularIntensity = cleanParams.specularIntensity;
      paint.envMapIntensity = cleanParams.envMapIntensity;
      paint.bumpScale = mirrorSpec.bumpScale;
      paint.needsUpdate = true;
    },
    applyCaliper(finish: CaliperFinish) {
      brakeCaliper.color.set(finish.hex);
      brakeCaliper.needsUpdate = true;
    },
    applyLightMode(mode: LightMode) {
      currentLightMode = mode;
      syncLightIntensities(mode, lastHeadlightDmg);
    },
    setTurnSignal(on: boolean) {
      if (on === turnSignalOn) return;
      turnSignalOn = on;
      syncLightIntensities(currentLightMode, lastHeadlightDmg);
    },
    setFrontSignalSwitchback(mode: 'drl' | 'optic' | null) {
      if (mode === frontSignalSwitchback) return;
      frontSignalSwitchback = mode;
      syncLightIntensities(currentLightMode, lastHeadlightDmg);
    },
    setDrivingLights(braking: boolean, reversing: boolean) {
      if (braking === isBraking && reversing === isReversing) return;
      isBraking = braking;
      isReversing = reversing;
      syncLightIntensities(currentLightMode, lastHeadlightDmg);
    },
    applyCrashDamage(
      windshieldDamage: number,
      headlightDamage: number,
      bodyCrushRatio = 0,
      _fireIntensity = 0
    ) {
      if (
        Math.abs(windshieldDamage - lastWindshieldDmg) < 0.002 &&
        Math.abs(headlightDamage - lastAppliedHeadlightDmg) < 0.002 &&
        Math.abs(bodyCrushRatio - lastBodyCrushRatio) < 0.002
      ) {
        return;
      }
      lastWindshieldDmg = windshieldDamage;
      lastAppliedHeadlightDmg = headlightDamage;
      lastBodyCrushRatio = bodyCrushRatio;
      lastHeadlightDmg = headlightDamage;
      syncLightIntensities(currentLightMode, headlightDamage);

      // Keep crumpled clearcoat glossy while preserving exact factory gloss/matte finish when repaired (crush = 0)
      const paintParams = computeDamagedPaintMaterialParams(
        {
          roughness: baseRoughness,
          clearcoat: baseClearcoat,
          clearcoatRoughness: baseClearcoatRoughness,
        },
        bodyCrushRatio
      );
      paint.roughness = paintParams.roughness;
      paint.clearcoat = paintParams.clearcoat;
      paint.clearcoatRoughness = paintParams.clearcoatRoughness;
      paint.specularIntensity = paintParams.specularIntensity;
      paint.envMapIntensity = paintParams.envMapIntensity;

      const shouldCrack = windshieldDamage > 0.08;
      if (shouldCrack !== isWindshieldCracked) {
        isWindshieldCracked = shouldCrack;
        windshieldGlass.map = shouldCrack ? textures.crackedWindshield : null;
        windshieldGlass.emissiveMap = shouldCrack ? textures.crackedWindshield : null;
        windshieldGlass.emissive.set(shouldCrack ? '#dce8f6' : '#000000');
        windshieldGlass.color.set(shouldCrack ? '#ffffff' : '#16242e');
        windshieldGlass.opacity = shouldCrack ? 0.94 : 0.18;
        windshieldGlass.needsUpdate = true;
      }
      if (shouldCrack) {
        windshieldGlass.emissiveIntensity = Math.min(0.55, 0.18 + windshieldDamage * 0.36);
        windshieldGlass.roughness = Math.min(0.32, 0.06 + windshieldDamage * 0.24);
      } else {
        windshieldGlass.emissiveIntensity = 0;
        windshieldGlass.roughness = 0.016;
      }
    },
    setSnowAmount(amount: number, dirt: number) {
      const a = Math.max(0, Math.min(1, amount));
      const d = Math.max(0, Math.min(1, dirt));
      if (Math.abs(a - lastSnowAmount) < 0.004 && Math.abs(d - lastSnowDirt) < 0.004) return;
      lastSnowAmount = a;
      lastSnowDirt = d;
      TIRE_SNOW_UNIFORM.value = a;
      // Tire maps are dark; pushing the tint to near-white lifts the
      // rubber to packed-snow grey while the tread pattern still reads.
      tireTread.color.copy(TIRE_TREAD_BASE).lerp(SNOW_TINT, a * 0.92);
      tireSidewall.color.copy(TIRE_SIDE_BASE).lerp(SNOW_TINT, a * 0.88);
      tireTread.roughness = 0.94 + a * 0.05;
      tireSidewall.roughness = 0.90 + a * 0.08;
      // Rims: snow packed in the spokes = pale, matte, less metallic.
      alloyMachined.color.copy(ALLOY_MACHINED_BASE).lerp(SNOW_TINT, a * 0.55);
      alloyMachined.roughness = 0.21 + a * 0.42;
      alloyMachined.metalness = 0.94 - a * 0.45;
      alloyForgedDark.color.copy(ALLOY_DARK_BASE).lerp(SNOW_TINT, a * 0.62);
      alloyForgedDark.roughness = 0.28 + a * 0.4;
      alloyForgedDark.metalness = 0.88 - a * 0.42;
      brakeRotor.color.copy(ROTOR_BASE).lerp(SLUSH_TINT, Math.max(a * 0.35, d * 0.4));
      // Slush dirt low on the car (sills / arch liners / splitter).
      satinBlackTrim.color.copy(SATIN_BASE).lerp(SLUSH_TINT, d * 0.5);
      panelGapDark.color.copy(PANEL_GAP_BASE).lerp(SLUSH_TINT, d * 0.45);
    },
    applyRealisticEffects(config, bundle, sharedUniforms) {
      if (!realisticPatched) {
        realisticPatched = true;
        patchMaterialForRealism(paint, sharedUniforms, {
          key: 'car-paint',
          noiseScale: 1.6,
          noiseAmp: 0.02,
          cavityAmp: 0.08,
          rimAmp: 0.34,
          rimPower: 3.6,
        });
        patchMaterialForRealism(carbonRoof, sharedUniforms, {
          key: 'car-carbon',
          noiseScale: 1.2,
          noiseAmp: 0.05,
          cavityAmp: 0.30,
          rimAmp: 0.28,
          rimPower: 3.5,
        });
        // Bind roughness maps once so toggling swaps 1x1 neutral with 0 shader recompile
        satinBlackTrim.roughnessMap = bundle.roughnessMap;
        interiorDark.roughnessMap = bundle.roughnessMap;
      }
      // Normal / bump relief toggles (zero recompile) — keep glossy mirror finishes glass-flat!
      paint.bumpScale = config.normalMapping
        ? computeMirrorReflectivity(baseClearcoat).bumpScale
        : 0;
      carbon.bumpScale = config.normalMapping ? 0.012 : 0;
      carbonRoof.bumpScale = config.normalMapping ? 0.015 : 0;
      tireTread.bumpScale = config.normalMapping ? 0.032 : 0;
      tireSidewall.bumpScale = config.normalMapping ? 0.018 : 0;
      brakeRotor.bumpScale = config.normalMapping ? 0.010 : 0;

      // Roughness map breakup toggle (zero recompile)
      const desiredRough = config.roughnessMaps
        ? bundle.roughnessMap
        : bundle.neutralRoughnessMap;
      if (satinBlackTrim.roughnessMap !== desiredRough) {
        satinBlackTrim.roughnessMap = desiredRough;
      }
      if (interiorDark.roughnessMap !== desiredRough) {
        interiorDark.roughnessMap = desiredRough;
      }

      // Cheap emissive tint lift for lens SSS without costly MeshPhysicalMaterial sheen BRDF
      taillightLens.sheen = 0;
      headlightLens.sheen = 0;
      if (config.subsurfaceScattering) {
        taillightLens.attenuationColor.set('#d92626');
        taillightLens.attenuationDistance = 0.25;
      } else {
        taillightLens.attenuationColor.set('#ffffff');
        taillightLens.attenuationDistance = Infinity;
      }
    },
    dispose() {
      for (const m of all) m.dispose();
    },
  };
}
