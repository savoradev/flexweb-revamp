import * as THREE from 'three';
import { CaliperFinish, LightMode, PaintFinish } from './carConfig';
import { ProceduralTextureSet } from './textures';
import { computeDamagedPaintMaterialParams } from './vehicleStateRules';

/**
 * Adds physically-inspired automotive glass Fresnel opacity: clear straight-in view of the cabin
 * interior without any grey/black veil, transitioning smoothly to crisp reflective sky glass at grazing angles.
 * Safe to compose before JBeamGpuSkinningState.patchMaterial().
 */
export function applyAutomotiveGlassFresnel(
  mat: THREE.MeshStandardMaterial,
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
  carbon: THREE.MeshStandardMaterial;
  carbonRoof: THREE.MeshPhysicalMaterial;
  satinBlackTrim: THREE.MeshStandardMaterial;
  glossBlackTrim: THREE.MeshStandardMaterial;
  panelGapDark: THREE.MeshStandardMaterial;
  radiatorDepth: THREE.MeshStandardMaterial;
  blackChrome: THREE.MeshStandardMaterial;
  exhaustSoot: THREE.MeshStandardMaterial;
  chrome: THREE.MeshStandardMaterial;
  windshieldGlass: THREE.MeshStandardMaterial;
  tintedGlass: THREE.MeshStandardMaterial;
  headlightLens: THREE.MeshStandardMaterial;
  headlightCavity: THREE.MeshStandardMaterial;
  drlBlade: THREE.MeshStandardMaterial;
  headlightOptic: THREE.MeshStandardMaterial;
  /**
   * Soft (dimmer) light optics for models whose emissive meshes are
   * whole lenses / full-width bars (Luxury Sedan, Muscle Demon): the
   * shared blade intensities on that much emissive area blew past the
   * 1.35 bloom threshold into a halo (Mac playtest). Same colours and
   * mode/brake/switchback behaviour, scaled emissive (see
   * SOFT_LIGHT_SCALE in syncLightIntensities). Bloom threshold intact.
   */
  drlBladeSoft: THREE.MeshStandardMaterial;
  headlightOpticSoft: THREE.MeshStandardMaterial;
  taillightBladeSoft: THREE.MeshStandardMaterial;
  turnSignalAmber: THREE.MeshStandardMaterial;
  taillightLens: THREE.MeshStandardMaterial;
  taillightBlade: THREE.MeshStandardMaterial;
  reverseLight: THREE.MeshStandardMaterial;
  reflectorRed: THREE.MeshStandardMaterial;
  mirrorGlass: THREE.MeshStandardMaterial;
  tireTread: THREE.MeshStandardMaterial;
  tireSidewall: THREE.MeshStandardMaterial;
  alloyMachined: THREE.MeshStandardMaterial;
  alloyForgedDark: THREE.MeshStandardMaterial;
  brakeRotor: THREE.MeshStandardMaterial;
  brakeCaliper: THREE.MeshStandardMaterial;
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
  dispose: () => void;
}

/**
 * Iteration 5 (GPU fragment): clearcoat is reserved for the hero
 * surfaces (paint + carbon roof). Every other former
 * MeshPhysicalMaterial is now MeshStandardMaterial: clearcoat adds a
 * second GGX lobe evaluated for EVERY dynamic light (~10/fragment)
 * plus a second env sample, and on glass/lenses/mirrors/alloy the
 * base layer already is a near-mirror dielectric/metal (standard F0
 * 0.04 ~= ior 1.52), so the second lobe was paying full price for a
 * highlight the base layer already produces. Roughness/env nudges
 * below compensate the lost lobe. Bloom threshold (1.35) untouched.
 */
export function createCarMaterials(textures: ProceduralTextureSet): CarMaterials {
  // Two-stage metallic clearcoat automotive paint (balanced base metallic flop + crisp dielectric clearcoat)
  const paint = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color('#095a3f'),
    bumpMap: textures.paintFlakeBump,
    bumpScale: 0.00032,
    metalness: 0.12,
    roughness: 0.19,
    ior: 1.50,
    reflectivity: 0.92,
    specularIntensity: 1.0,
    clearcoat: 1.0,
    clearcoatRoughness: 0.070,
    envMapIntensity: 1.15,
  });

  // Rich dark 2x2 twill carbon fiber for mirrors, splitter, skirts & bladed diffuser (readable weave & sculpting!)
  const carbon = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#9ea9b8'),
    map: textures.carbonColor,
    bumpMap: textures.carbonBump,
    bumpScale: 0.010,
    metalness: 0.14,
    roughness: 0.30, // was 0.34 + clearcoat 0.65: tighter base lobe replaces it
    envMapIntensity: 1.02, // was 0.85: sky streak the clearcoat used to add
  });

  // Dedicated near-black woven carbon-fiber roof panel with crisp glossy clearcoat (readable 2x2 twill weave + sky reflection!)
  const carbonRoof = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color('#a8b4c4'),
    map: textures.carbonColor,
    bumpMap: textures.carbonBump,
    bumpScale: 0.013,
    metalness: 0.16,
    roughness: 0.34,
    specularIntensity: 0.65,
    clearcoat: 0.88,
    clearcoatRoughness: 0.055,
    envMapIntensity: 1.08,
  });

  // Identical satin-black kidney grille / window rubber seals (strictly symmetrical, never silvery)
  const satinBlackTrim = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#0a0c10'),
    metalness: 0.05,
    roughness: 0.52,
    envMapIntensity: 0.40,
  });

  // Gloss-black Shadowline window surround, roof ditch mouldings & slim B-pillars (crisp dark graphite gloss!)
  const glossBlackTrim = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#10151d'),
    metalness: 0.05,
    roughness: 0.10, // was 0.12 + clearcoat 0.96 (thin trim: lobe was invisible)
    envMapIntensity: 1.12,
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
  const windshieldGlass = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#16242e'),
    metalness: 0.0,
    roughness: 0.016,
    transparent: true,
    opacity: 0.18,
    depthWrite: false,
    envMapIntensity: 1.42,
    side: THREE.DoubleSide,
  });
  applyAutomotiveGlassFresnel(windshieldGlass, 0.16, 0.68); // direct: cabin/cockpit readable; grazing: near-black reflective like the reference

  const tintedGlass = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#101c24'),
    metalness: 0.0,
    roughness: 0.016,
    transparent: true,
    opacity: 0.24,
    depthWrite: false,
    envMapIntensity: 1.46,
    side: THREE.DoubleSide,
  });
  applyAutomotiveGlassFresnel(tintedGlass, 0.24, 0.74);

  // Crystal-clear flush curved polycarbonate headlight outer cover revealing sculpted inner projectors & reflectors
  const headlightLens = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#eaf3ff'),
    metalness: 0.0,
    roughness: 0.016,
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

  // Smoked lens when off: a bright orange diffuse made the model's own
  // flash optics (Luxury mirror/rear) read as permanently orange lights;
  // the amber comes from the emissive while blinking.
  const turnSignalAmber = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#2e1c08'),
    emissive: new THREE.Color('#ff7b00'),
    emissiveIntensity: 0.0,
    roughness: 0.14,
    toneMapped: false,
  });

  // Jewel-like lightly smoked polycarbonate taillight lens revealing deep 3D LED/OLED signature blades
  const taillightLens = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#3a060b'),
    emissive: new THREE.Color('#000000'),
    emissiveIntensity: 0.0,
    metalness: 0.0,
    roughness: 0.018,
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

  const drlBladeSoft = drlBlade.clone();
  const headlightOpticSoft = headlightOptic.clone();
  const taillightBladeSoft = taillightBlade.clone();
  drlBladeSoft.emissiveIntensity *= 0.38;
  headlightOpticSoft.emissiveIntensity *= 0.38;
  taillightBladeSoft.emissiveIntensity *= 0.38;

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

  const mirrorGlass = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#eef5fc'),
    metalness: 0.98,
    roughness: 0.018,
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
    roughness: 0.92,
    envMapIntensity: 0.24,
  });

  const tireSidewall = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#b3aa9e'),
    map: textures.tireSidewallColor,
    bumpMap: textures.tireSidewallBump,
    bumpScale: 0.015,
    metalness: 0.0,
    roughness: 0.88,
    envMapIntensity: 0.24,
  });

  // Bi-Color Forged Performance Wheels: diamond-cut metallic spoke faces + rich satin gunmetal barrels
  const alloyMachined = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#dce3ec'),
    metalness: 0.94,
    roughness: 0.18, // was 0.21 + clearcoat 0.55 over metal (redundant lobe)
    envMapIntensity: 1.15,
  });

  const alloyForgedDark = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#667182'),
    metalness: 0.88,
    roughness: 0.25, // was 0.28 + clearcoat 0.52 over metal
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
        roughnessFactor = mix(0.31, 0.17, faceRough);`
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

  const brakeCaliper = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#d81822'),
    metalness: 0.34,
    roughness: 0.15, // was 0.18 + clearcoat 1.0 (small part behind spokes)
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
    drlBladeSoft,
    headlightOpticSoft,
    taillightBladeSoft,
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
    // Soft optics mirror the shared ones at reduced emissive so large
    // Luxury/Demon lens/bar meshes stay contained under bloom.
    const SOFT_LIGHT_SCALE = 0.38;
    drlBladeSoft.emissive.copy(drlBlade.emissive);
    drlBladeSoft.emissiveIntensity = drlBlade.emissiveIntensity * SOFT_LIGHT_SCALE;
    headlightOpticSoft.emissive.copy(headlightOptic.emissive);
    headlightOpticSoft.emissiveIntensity =
      headlightOptic.emissiveIntensity * SOFT_LIGHT_SCALE;
    taillightBladeSoft.emissive.copy(taillightBlade.emissive);
    taillightBladeSoft.emissiveIntensity =
      taillightBlade.emissiveIntensity * SOFT_LIGHT_SCALE;
    headlightLens.opacity = headlightDamage > 0.3 ? Math.min(0.62, 0.20 + headlightDamage * 0.36) : 0.16;
    headlightLens.roughness = headlightDamage > 0.3 ? 0.02 + headlightDamage * 0.42 : 0.015;
  };

  // Snow wheel/dirt state (base colours captured for exact restore).
  let lastSnowAmount = -1;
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
    drlBladeSoft,
    headlightOpticSoft,
    taillightBladeSoft,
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
      paint.color.set(finish.hex);
      paint.metalness = finish.metalness;
      paint.roughness = cleanParams.roughness;
      paint.clearcoat = cleanParams.clearcoat;
      paint.clearcoatRoughness = cleanParams.clearcoatRoughness;
      paint.specularIntensity = cleanParams.specularIntensity;
      paint.envMapIntensity = cleanParams.envMapIntensity;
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
      tireTread.roughness = 0.92 + a * 0.05;
      tireSidewall.roughness = 0.88 + a * 0.08;
      // Rims: snow packed in the spokes = pale, matte, less metallic.
      alloyMachined.color.copy(ALLOY_MACHINED_BASE).lerp(SNOW_TINT, a * 0.72);
      alloyMachined.roughness = 0.18 + a * 0.42;
      alloyMachined.metalness = 0.94 - a * 0.45;
      alloyForgedDark.color.copy(ALLOY_DARK_BASE).lerp(SNOW_TINT, a * 0.78);
      alloyForgedDark.roughness = 0.25 + a * 0.4;
      alloyForgedDark.metalness = 0.88 - a * 0.42;
      brakeRotor.color.copy(ROTOR_BASE).lerp(SLUSH_TINT, Math.max(a * 0.35, d * 0.4));
      // Slush dirt low on the car (sills / arch liners / splitter).
      satinBlackTrim.color.copy(SATIN_BASE).lerp(SLUSH_TINT, d * 0.5);
      panelGapDark.color.copy(PANEL_GAP_BASE).lerp(SLUSH_TINT, d * 0.45);
    },
    dispose() {
      for (const m of all) m.dispose();
    },
  };
}
