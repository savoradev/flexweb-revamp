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
  // Deep metallic clearcoat BMW M paint (deformed & fire-soot shaded on GPU via JBeamGpuSkinningState)
  const paint = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color('#0d6e4e'),
    bumpMap: textures.paintFlakeBump,
    bumpScale: 0.00045,
    metalness: 0.64,
    roughness: 0.16,
    specularIntensity: 0.96,
    clearcoat: 1.0,
    clearcoatRoughness: 0.04,
    envMapIntensity: 1.15,
  });

  // Rich dark 2x2 twill carbon fiber for mirrors, splitter, skirts & bladed diffuser (readable weave & sculpting!)
  const carbon = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color('#a4aebc'),
    map: textures.carbonColor,
    bumpMap: textures.carbonBump,
    bumpScale: 0.010,
    metalness: 0.12,
    roughness: 0.42,
    specularIntensity: 0.28,
    clearcoat: 0.14,
    clearcoatRoughness: 0.34,
    envMapIntensity: 0.38,
  });

  // Dedicated near-black woven carbon-fiber roof panel (crisp readable 2x2 twill weave, NEVER white/silver!)
  const carbonRoof = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color('#c2cedd'),
    map: textures.carbonColor,
    bumpMap: textures.carbonBump,
    bumpScale: 0.014,
    metalness: 0.14,
    roughness: 0.40,
    specularIntensity: 0.22,
    clearcoat: 0.0,
    envMapIntensity: 0.34,
  });

  // Identical satin-black kidney grille / window rubber seals (strictly symmetrical, never silvery)
  const satinBlackTrim = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#0a0c10'),
    metalness: 0.12,
    roughness: 0.36,
    envMapIntensity: 0.58,
  });

  // Gloss-black Shadowline window surround, roof ditch mouldings & slim B-pillars (crisp dark graphite gloss!)
  const glossBlackTrim = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color('#131820'),
    metalness: 0.24,
    roughness: 0.18,
    specularIntensity: 0.45,
    clearcoat: 0.58,
    clearcoatRoughness: 0.18,
    envMapIntensity: 0.72,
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
    roughness: 0.22,
    envMapIntensity: 1.48,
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
    roughness: 0.10,
    envMapIntensity: 1.2,
  });

  // Photorealistic translucent laminated automotive safety glass (visible cockpit + crisp sky/studio Fresnel reflection!)
  const windshieldGlass = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color('#192832'),
    metalness: 0.06,
    roughness: 0.025,
    reflectivity: 0.96,
    specularIntensity: 1.0,
    clearcoat: 1.0,
    clearcoatRoughness: 0.02,
    transparent: true,
    opacity: 0.38,
    depthWrite: false,
    envMapIntensity: 1.48,
    side: THREE.DoubleSide,
  });

  const tintedGlass = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color('#142029'),
    metalness: 0.08,
    roughness: 0.025,
    reflectivity: 0.95,
    specularIntensity: 1.0,
    clearcoat: 1.0,
    clearcoatRoughness: 0.02,
    transparent: true,
    opacity: 0.48,
    depthWrite: false,
    envMapIntensity: 1.38,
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

  // 2024 G82 LCI crisp white L-shaped DRL light blades
  const drlBlade = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#ffffff'),
    emissive: new THREE.Color('#eef6ff'),
    emissiveIntensity: 3.6,
    roughness: 0.10,
  });

  const headlightOptic = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#182230'),
    emissive: new THREE.Color('#cfe6ff'),
    emissiveIntensity: 0.08,
    roughness: 0.08,
    metalness: 0.65,
  });

  const turnSignalAmber = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#f59e0b'),
    emissive: new THREE.Color('#f59e0b'),
    emissiveIntensity: 0.9,
    roughness: 0.2,
  });

  // Smoked ruby LCI taillight glass cover
  const taillightLens = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color('#280306'),
    metalness: 0.12,
    roughness: 0.04,
    clearcoat: 1.0,
    clearcoatRoughness: 0.02,
    transparent: true,
    opacity: 0.54,
    depthWrite: false,
    envMapIntensity: 1.5,
  });

  // Vivid deep ruby-red slim L-shaped Laser/LED rear light blades (stays deep red under ACES!)
  const taillightBlade = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#cc0010'),
    emissive: new THREE.Color('#d90010'),
    emissiveIntensity: 2.1,
    roughness: 0.12,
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
    color: new THREE.Color('#242a34'),
    metalness: 0.86,
    roughness: 0.22,
    envMapIntensity: 1.42,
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
    const brakeBoost = isBraking ? 3.2 : 0;
    if (mode === 'off') {
      drlBlade.emissiveIntensity = 0.05 * alive;
      headlightOptic.emissiveIntensity = 0.04 * alive;
      taillightBlade.emissiveIntensity = 0.14 + brakeBoost;
      turnSignalAmber.emissiveIntensity = 0.04 * alive;
      ambientAccent.emissiveIntensity = 0.1;
    } else if (mode === 'drl') {
      drlBlade.emissiveIntensity = 3.6 * alive;
      headlightOptic.emissiveIntensity = 0.08 * alive;
      taillightBlade.emissiveIntensity = 2.4 + brakeBoost;
      turnSignalAmber.emissiveIntensity = 0.55 * alive;
      ambientAccent.emissiveIntensity = 0.9;
    } else {
      drlBlade.emissiveIntensity = 3.8 * alive;
      headlightOptic.emissiveIntensity = 1.6 * alive;
      taillightBlade.emissiveIntensity = 2.6 + brakeBoost;
      turnSignalAmber.emissiveIntensity = 0.85 * alive;
      ambientAccent.emissiveIntensity = 1.4;
    }
    reverseLight.emissiveIntensity = isReversing ? 3.6 : 0.3;
    headlightLens.opacity = headlightDamage > 0.3 ? Math.min(0.62, 0.20 + headlightDamage * 0.36) : 0.20;
    headlightLens.roughness = headlightDamage > 0.3 ? 0.02 + headlightDamage * 0.42 : 0.02;
  };

  let baseRoughness = 0.16;
  let baseClearcoat = 1.0;
  let baseClearcoatRoughness = 0.045;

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
      paint.color.set(finish.hex);
      paint.metalness = finish.metalness;
      paint.roughness = baseRoughness;
      paint.clearcoat = baseClearcoat;
      paint.clearcoatRoughness = baseClearcoatRoughness;
      paint.specularIntensity = finish.clearcoat > 0.5 ? 0.96 : 0.55;
      paint.envMapIntensity = finish.clearcoat > 0.5 ? 1.52 : 1.05;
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
      lastHeadlightDmg = headlightDamage;
      syncLightIntensities(currentLightMode, headlightDamage);

      // Keep crumpled clearcoat glossy so sharp metallic fold creases catch photographic studio highlights!
      const crushT = Math.max(0, Math.min(1, bodyCrushRatio));
      paint.roughness = Math.min(0.28, baseRoughness + crushT * 0.08);
      paint.clearcoat = Math.max(0.68, baseClearcoat * (1 - crushT * 0.16));
      paint.clearcoatRoughness = Math.min(0.18, baseClearcoatRoughness + crushT * 0.08);
      paint.specularIntensity = Math.max(0.74, 0.96 * (1 - crushT * 0.14));
      paint.envMapIntensity = Math.max(1.22, 1.52 * (1 - crushT * 0.14));

      const shouldCrack = windshieldDamage > 0.08;
      if (shouldCrack !== isWindshieldCracked) {
        isWindshieldCracked = shouldCrack;
        windshieldGlass.map = shouldCrack ? textures.crackedWindshield : null;
        windshieldGlass.emissiveMap = shouldCrack ? textures.crackedWindshield : null;
        windshieldGlass.emissive.set(shouldCrack ? '#dce8f6' : '#000000');
        windshieldGlass.color.set(shouldCrack ? '#ffffff' : '#192832');
        windshieldGlass.opacity = shouldCrack ? 0.94 : 0.36;
        windshieldGlass.needsUpdate = true;
      }
      if (shouldCrack) {
        windshieldGlass.emissiveIntensity = Math.min(0.55, 0.18 + windshieldDamage * 0.36);
        windshieldGlass.roughness = Math.min(0.32, 0.06 + windshieldDamage * 0.24);
      } else {
        windshieldGlass.emissiveIntensity = 0;
        windshieldGlass.roughness = 0.025;
      }
    },
    dispose() {
      for (const m of all) m.dispose();
    },
  };
}
