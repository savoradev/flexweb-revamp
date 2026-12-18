import * as THREE from 'three';
import { CaliperFinish, LightMode, PaintFinish } from './carConfig';
import { ProceduralTextureSet } from './textures';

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
  dispose: () => void;
}

export function createCarMaterials(textures: ProceduralTextureSet): CarMaterials {
  // Deep metallic clearcoat BMW M paint (micro-flake & Fresnel shaded on GPU via JBeamGpuSkinningState)
  const paint = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color('#07583d'),
    bumpMap: textures.paintFlakeBump,
    bumpScale: 0.00055,
    metalness: 0.76,
    roughness: 0.085,
    reflectivity: 1.0,
    specularIntensity: 1.0,
    clearcoat: 1.0,
    clearcoatRoughness: 0.014,
    envMapIntensity: 2.02,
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
    clearcoatRoughness: 0.10,
    envMapIntensity: 0.85,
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
    metalness: 0.12,
    roughness: 0.36,
    envMapIntensity: 0.62,
  });

  // Gloss-black Shadowline window surround, roof ditch mouldings & slim B-pillars (crisp dark graphite gloss!)
  const glossBlackTrim = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color('#10151d'),
    metalness: 0.26,
    roughness: 0.12,
    specularIntensity: 0.85,
    clearcoat: 0.96,
    clearcoatRoughness: 0.04,
    envMapIntensity: 1.35,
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
    color: new THREE.Color('#d8dee6'),
    metalness: 0.96,
    roughness: 0.08,
    envMapIntensity: 1.45,
  });

  // Photorealistic deep-smoked laminated optical glass (visible cabin + razor-sharp UE5 sky/horizon Fresnel reflection!)
  const windshieldGlass = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color('#0d161e'),
    metalness: 0.10,
    roughness: 0.012,
    reflectivity: 1.0,
    specularIntensity: 1.0,
    clearcoat: 1.0,
    clearcoatRoughness: 0.010,
    transparent: true,
    opacity: 0.38,
    depthWrite: false,
    envMapIntensity: 2.35,
    side: THREE.DoubleSide,
  });

  const tintedGlass = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color('#0a121a'),
    metalness: 0.10,
    roughness: 0.012,
    reflectivity: 1.0,
    specularIntensity: 1.0,
    clearcoat: 1.0,
    clearcoatRoughness: 0.010,
    transparent: true,
    opacity: 0.50,
    depthWrite: false,
    envMapIntensity: 2.30,
    side: THREE.DoubleSide,
  });

  // Crystal-clear flush curved polycarbonate headlight outer cover
  const headlightLens = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color('#e2eefc'),
    metalness: 0.08,
    roughness: 0.02,
    clearcoat: 1.0,
    clearcoatRoughness: 0.02,
    transparent: true,
    opacity: 0.20,
    depthWrite: false,
    envMapIntensity: 1.8,
  });

  const headlightCavity = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#07090d'),
    metalness: 0.35,
    roughness: 0.25,
  });

  // Razor-sharp glowing pure-white DRL blades (vibrant in daylight & pitch night!)
  const drlBlade = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#ffffff'),
    emissive: new THREE.Color('#f5f9ff'),
    emissiveIntensity: 6.2,
    roughness: 0.08,
    toneMapped: false,
  });

  const headlightOptic = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#e8f2ff'),
    emissive: new THREE.Color('#f0f7ff'),
    emissiveIntensity: 0.35,
    roughness: 0.06,
    metalness: 0.45,
    toneMapped: false,
  });

  const turnSignalAmber = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#ff9500'),
    emissive: new THREE.Color('#ff7b00'),
    emissiveIntensity: 0.0,
    roughness: 0.14,
    toneMapped: false,
  });

  // Crisp sculpted ruby taillight housing & inner LED blades (vivid pure-red LED emission, zero hazy glow blob!)
  const taillightLens = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color('#c80012'),
    emissive: new THREE.Color('#ff0012'),
    emissiveIntensity: 3.4,
    metalness: 0.06,
    roughness: 0.04,
    clearcoat: 1.0,
    clearcoatRoughness: 0.02,
    transparent: true,
    opacity: 0.72,
    depthWrite: false,
    envMapIntensity: 1.1,
    toneMapped: false,
  });

  // Vivid pure-crimson glowing LED rear light tubes (toneMapped: false guarantees razor-sharp bright LED red!)
  const taillightBlade = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#ff0616'),
    emissive: new THREE.Color('#ff000f'),
    emissiveIntensity: 8.5,
    roughness: 0.08,
    toneMapped: false,
  });

  const reverseLight = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#cbd5e1'),
    emissive: new THREE.Color('#e2e8f0'),
    emissiveIntensity: 0.3,
    roughness: 0.2,
  });

  const reflectorRed = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#7f0d14'),
    emissive: new THREE.Color('#3f0306'),
    emissiveIntensity: 0.45,
    roughness: 0.20,
    metalness: 0.22,
  });

  const mirrorGlass = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#c8d4e0'),
    metalness: 1.0,
    roughness: 0.03,
    envMapIntensity: 1.5,
  });

  // Low-profile Michelin Pilot Sport performance rubber with visible tread pattern & subtle sidewall markings
  const tireTread = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#ffffff'),
    map: textures.tireTreadColor,
    bumpMap: textures.tireTreadBump,
    bumpScale: 0.028,
    metalness: 0.04,
    roughness: 0.84,
  });

  const tireSidewall = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#ffffff'),
    map: textures.tireSidewallColor,
    bumpMap: textures.tireSidewallBump,
    bumpScale: 0.015,
    metalness: 0.06,
    roughness: 0.70,
  });

  // Style 826M Bi-Color Forged Wheels: crisp diamond-cut machined faces over deep jet-black barrels
  const alloyMachined = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#d4dae2'),
    metalness: 0.94,
    roughness: 0.18,
    envMapIntensity: 1.25,
  });

  const alloyForgedDark = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#2a313d'),
    metalness: 0.90,
    roughness: 0.20,
    envMapIntensity: 1.65,
  });

  const brakeRotor = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#ffffff'),
    map: textures.brakeRotorColor,
    bumpMap: textures.brakeRotorBump,
    bumpScale: 0.004,
    metalness: 0.88,
    roughness: 0.34,
    envMapIntensity: 1.0,
  });

  const brakeCaliper = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color('#b8141c'),
    metalness: 0.40,
    roughness: 0.22,
    clearcoat: 0.95,
    clearcoatRoughness: 0.08,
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

  // Readable sculpted leather/Alcantara cabin interior visible through real automotive glass
  const interiorDark = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#141820'),
    metalness: 0.04,
    roughness: 0.84,
    envMapIntensity: 0.45,
  });

  const interiorTrim = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#1c222d'),
    metalness: 0.16,
    roughness: 0.64,
    envMapIntensity: 0.55,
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

  const syncLightIntensities = (mode: LightMode, headlightDamage: number) => {
    const alive = headlightDamage > 0.72 ? 0 : Math.max(0, 1 - headlightDamage * 1.15);
    const brakeBoost = isBraking ? 7.5 : 0;
    const lensBrakeBoost = isBraking ? 1.65 : 0;
    if (mode === 'off') {
      drlBlade.emissiveIntensity = 0.02 * alive;
      headlightOptic.emissiveIntensity = 0.02 * alive;
      taillightBlade.emissiveIntensity = isBraking ? 10.5 : 0.08;
      taillightLens.emissiveIntensity = isBraking ? 2.2 : 0.02;
      turnSignalAmber.emissiveIntensity = 0.0;
      ambientAccent.emissiveIntensity = 0.1;
    } else if (mode === 'drl') {
      drlBlade.emissiveIntensity = 6.2 * alive;
      headlightOptic.emissiveIntensity = 0.4 * alive;
      taillightBlade.emissiveIntensity = 7.8 + brakeBoost;
      taillightLens.emissiveIntensity = 3.4 + lensBrakeBoost * 1.5;
      turnSignalAmber.emissiveIntensity = 0.0;
      ambientAccent.emissiveIntensity = 1.0;
    } else {
      drlBlade.emissiveIntensity = 8.8 * alive;
      headlightOptic.emissiveIntensity = 8.0 * alive;
      taillightBlade.emissiveIntensity = 10.5 + brakeBoost;
      taillightLens.emissiveIntensity = 5.4 + lensBrakeBoost * 1.8;
      turnSignalAmber.emissiveIntensity = 0.0;
      ambientAccent.emissiveIntensity = 1.6;
    }
    reverseLight.emissiveIntensity = isReversing ? 5.2 : 0.12;
    headlightLens.opacity = headlightDamage > 0.3 ? Math.min(0.62, 0.20 + headlightDamage * 0.36) : 0.16;
    headlightLens.roughness = headlightDamage > 0.3 ? 0.02 + headlightDamage * 0.42 : 0.015;
  };

  let baseRoughness = 0.16;
  let baseClearcoat = 1.0;
  let baseClearcoatRoughness = 0.045;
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
      paint.color.set(finish.hex);
      paint.metalness = finish.metalness;
      paint.roughness = baseRoughness;
      paint.clearcoat = baseClearcoat;
      paint.clearcoatRoughness = baseClearcoatRoughness;
      paint.specularIntensity = finish.clearcoat > 0.5 ? 1.0 : 0.62;
      paint.envMapIntensity = finish.clearcoat > 0.5 ? 1.94 : 1.18;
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

      // Keep crumpled clearcoat glossy so sharp metallic fold creases catch photographic studio highlights!
      const crushT = Math.max(0, Math.min(1, bodyCrushRatio));
      paint.roughness = Math.min(0.26, baseRoughness + crushT * 0.07);
      paint.clearcoat = Math.max(0.72, baseClearcoat * (1 - crushT * 0.14));
      paint.clearcoatRoughness = Math.min(0.15, baseClearcoatRoughness + crushT * 0.06);
      paint.specularIntensity = Math.max(0.80, 1.0 * (1 - crushT * 0.12));
      paint.envMapIntensity = Math.max(1.48, 1.94 * (1 - crushT * 0.14));

      const shouldCrack = windshieldDamage > 0.08;
      if (shouldCrack !== isWindshieldCracked) {
        isWindshieldCracked = shouldCrack;
        windshieldGlass.map = shouldCrack ? textures.crackedWindshield : null;
        windshieldGlass.emissiveMap = shouldCrack ? textures.crackedWindshield : null;
        windshieldGlass.emissive.set(shouldCrack ? '#dce8f6' : '#000000');
        windshieldGlass.color.set(shouldCrack ? '#ffffff' : '#0d161e');
        windshieldGlass.opacity = shouldCrack ? 0.94 : 0.38;
        windshieldGlass.needsUpdate = true;
      }
      if (shouldCrack) {
        windshieldGlass.emissiveIntensity = Math.min(0.55, 0.18 + windshieldDamage * 0.36);
        windshieldGlass.roughness = Math.min(0.32, 0.06 + windshieldDamage * 0.24);
      } else {
        windshieldGlass.emissiveIntensity = 0;
        windshieldGlass.roughness = 0.012;
      }
    },
    dispose() {
      for (const m of all) m.dispose();
    },
  };
}
