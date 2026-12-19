import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { BMW_DIMS } from './carConfig';
import { CarMaterials } from './materials';

export type GltfCarVariant = 'g82' | 'f82' | 'x7';

export type PanelKind =
  | 'hood'
  | 'fenderL'
  | 'fenderR'
  | 'bumperF'
  | 'bumperR'
  | 'grilleF'
  | 'engine'
  | 'radSupport'
  | 'headlightL'
  | 'headlightR'
  | 'mirrorL'
  | 'mirrorR'
  | 'body'
  | 'doorL'
  | 'doorR'
  | 'doorRL'
  | 'doorRR'
  | 'doorGlassL'
  | 'doorGlassR'
  | 'windshield'
  | 'rearGlass'
  | 'roof'
  | 'trunk'
  | 'rear'
  | 'interior'
  | 'other';

export type RigidAnchorZone = 'cabin' | 'headlightL' | 'headlightR' | 'mirrorL' | 'mirrorR';

export interface WheelAssemblyRecord {
  pivot: THREE.Group;
  spinGroup: THREE.Group;
  baseX: number;
  baseY: number;
  baseZ: number;
  radius: number;
  isFront: boolean;
  side: 1 | -1;
  detached: boolean;
  vel: THREE.Vector3;
  angVel: THREE.Vector3;
}

export interface RigidAnchorRecord {
  zone: RigidAnchorZone;
  group: THREE.Group;
  restPos: THREE.Vector3;
  breakable: boolean;
  detached: boolean;
  vel: THREE.Vector3;
  angVel: THREE.Vector3;
}

export interface AirbagRig {
  driverBag: THREE.Mesh;
  passengerBag: THREE.Mesh;
  sideCurtainL: THREE.Mesh;
  sideCurtainR: THREE.Mesh;
  setDeploy: (frontRatio: number, sideRatio: number) => void;
}

export interface AirbagAnchors {
  steerPos?: THREE.Vector3;
  dashPos?: THREE.Vector3;
}

export interface HazardLightRig {
  setState: (blinkOn: boolean) => void;
}

export interface HazardLightCoords {
  frontX: number;
  frontY: number;
  frontZ: number;
  rearX: number;
  rearY: number;
  rearZ: number;
}

export interface AdaptedCarRig {
  root: THREE.Group;
  bodyAssembly: THREE.Group;
  carScale: { sx: number; sy: number; sz: number };
  deformableMeshes: Array<{ mesh: THREE.Mesh; panel: PanelKind }>;
  rigidAnchors: RigidAnchorRecord[];
  wheels: WheelAssemblyRecord[];
  leftDoorPivots: THREE.Group[];
  rightDoorPivots: THREE.Group[];
  steeringWheel: THREE.Object3D | null;
  airbags: AirbagRig;
  hazardLights: HazardLightRig;
  ownedMaterials: THREE.Material[];
  ownedGeometries: THREE.BufferGeometry[];
  ownedTextures: THREE.Texture[];
  dispose: () => void;
}

/**
 * Sculpts a realistic flattened, radially creased/pleated SRS nylon airbag pillow (zero smooth glowing spheres!).
 */
function buildSculptedAirbagGeo(
  radius: number,
  sx: number,
  sy: number,
  sz: number,
  pleats = 7
): THREE.BufferGeometry {
  const geo = new THREE.SphereGeometry(radius, 24, 16);
  const pos = geo.getAttribute('position');
  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i);
    let y = pos.getY(i);
    let z = pos.getZ(i);
    const len = Math.max(1e-5, Math.hypot(x, y, z));
    const nx = x / len;
    const ny = y / len;
    const nz = z / len;
    const theta = Math.atan2(ny, nx);
    const radial = Math.hypot(nx, ny);
    // Center stitching dimple on the driver-facing surface + subtle radial fabric tension folds
    const centerDimple = nz < 0 ? -0.14 * Math.exp(-radial * radial * 5.2) : 0;
    const pleat = Math.sin(theta * pleats) * 0.045 * radial * (1 - radial * 0.35);
    const rMod = 1.0 + centerDimple + pleat;
    x *= sx * rMod;
    y *= sy * rMod;
    z *= sz * (1.0 + centerDimple * 1.4);
    pos.setXYZ(i, x, y, z);
  }
  geo.computeVertexNormals();
  return geo;
}

/**
 * Builds crisp matte pleated cream-white nylon SRS airbags (driver steering-wheel hub, passenger upper dash,
 * and dual left + right upper window-rail side curtains) aligned snugly inside the car's cockpit!
 */
export function buildAirbagRig(
  cabinParent: THREE.Group,
  ownedGeos: THREE.BufferGeometry[],
  ownedMats: THREE.Material[],
  anchors?: AirbagAnchors
): AirbagRig {
  const bagMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#e4e0d6'),
    roughness: 0.92,
    metalness: 0.0,
    envMapIntensity: 0.32,
  });
  ownedMats.push(bagMat);

  const xOff = cabinParent.position.x;
  const yOff = cabinParent.position.y;
  const zOff = cabinParent.position.z;

  const steerX = anchors?.steerPos ? anchors.steerPos.x : 0.34;
  const steerY = anchors?.steerPos ? anchors.steerPos.y : 0.79;
  const steerZ = anchors?.steerPos ? anchors.steerPos.z : 0.26;
  const dashZ = anchors?.dashPos ? anchors.dashPos.z : steerZ + 0.16;

  // Driver steering-wheel SRS cushion: flat pleated nylon pillow seated cleanly on the steering wheel hub
  const driverGeo = buildSculptedAirbagGeo(0.142, 1.04, 0.96, 0.44, 8);
  const driverBag = new THREE.Mesh(driverGeo, bagMat);
  driverBag.position.set(steerX - xOff, steerY + 0.005 - yOff, steerZ - 0.075 - zOff);
  driverBag.visible = false;
  driverBag.frustumCulled = false;
  cabinParent.add(driverBag);

  // Passenger upper-dashboard SRS cushion: deploys snugly from the passenger upper dash
  const passGeo = buildSculptedAirbagGeo(0.168, 1.14, 0.88, 0.56, 7);
  const passengerBag = new THREE.Mesh(passGeo, bagMat);
  const passZ = Math.max(steerZ + 0.06, Math.min(dashZ - 0.03, steerZ + 0.15));
  passengerBag.position.set(-steerX - xOff, steerY + 0.04 - yOff, passZ - zOff);
  passengerBag.visible = false;
  passengerBag.frustumCulled = false;
  cabinParent.add(passengerBag);

  // Dual slim pleated upper side-curtain airbags tucked neatly inside the left & right roof window rails
  const curtainGeo = buildSculptedAirbagGeo(0.118, 0.12, 0.42, 1.92, 6);
  const curtainZ = steerZ - 0.24;
  const curtainY = Math.max(1.07, steerY + 0.29);

  const sideCurtainL = new THREE.Mesh(curtainGeo, bagMat);
  sideCurtainL.position.set(0.53 - xOff, curtainY - yOff, curtainZ - zOff);
  sideCurtainL.visible = false;
  sideCurtainL.frustumCulled = false;
  cabinParent.add(sideCurtainL);

  const sideCurtainR = new THREE.Mesh(curtainGeo, bagMat);
  sideCurtainR.position.set(-0.53 - xOff, curtainY - yOff, curtainZ - zOff);
  sideCurtainR.visible = false;
  sideCurtainR.frustumCulled = false;
  cabinParent.add(sideCurtainR);

  ownedGeos.push(driverGeo, passGeo, curtainGeo);

  return {
    driverBag,
    passengerBag,
    sideCurtainL,
    sideCurtainR,
    setDeploy(frontRatio: number, sideRatio: number) {
      const f = Math.max(0, Math.min(1, frontRatio));
      if (f > 0.01) {
        driverBag.visible = true;
        passengerBag.visible = true;
        const s = 0.20 + f * 0.80;
        driverBag.scale.set(s, s, 0.24 + f * 0.76);
        passengerBag.scale.set(s, s, 0.24 + f * 0.76);
      } else {
        driverBag.visible = false;
        passengerBag.visible = false;
      }

      const sd = Math.max(0, Math.min(1, sideRatio));
      if (sd > 0.01) {
        sideCurtainL.visible = true;
        sideCurtainR.visible = true;
        const sx = 0.32 + sd * 0.68;
        const sy = 0.22 + sd * 0.78;
        sideCurtainL.scale.set(sx, sy, 1);
        sideCurtainR.scale.set(sx, sy, 1);
      } else {
        sideCurtainL.visible = false;
        sideCurtainR.visible = false;
      }
    },
  };
}

function createAmberGlowSpriteTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const cx = size / 2;
    const g = ctx.createRadialGradient(cx, cx, 0, cx, cx, cx);
    g.addColorStop(0.0, 'rgba(255, 245, 200, 1.0)');
    g.addColorStop(0.18, 'rgba(255, 168, 28, 0.92)');
    g.addColorStop(0.45, 'rgba(255, 118, 0, 0.38)');
    g.addColorStop(0.76, 'rgba(255, 92, 0, 0.09)');
    g.addColorStop(1.0, 'rgba(255, 80, 0, 0.0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Builds crisp 6-point amber hazard warning lights (recessed LED strips + soft radial additive light halos
 * + real front/rear amber PointLights casting orange spill onto dark pavement) anchored to the car!
 */
export function buildHazardLightRig(
  frontParentL: THREE.Group,
  frontParentR: THREE.Group,
  rearParent: THREE.Group,
  ownedGeos: THREE.BufferGeometry[],
  ownedMats: THREE.Material[],
  coords?: HazardLightCoords,
  mirrorParentL?: THREE.Group,
  mirrorParentR?: THREE.Group,
  ownedTextures?: THREE.Texture[]
): HazardLightRig {
  const amberMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#ff8000'),
    emissive: new THREE.Color('#ff5e00'),
    emissiveIntensity: 6.2,
    roughness: 0.12,
    metalness: 0.02,
    toneMapped: false,
  });
  const glowTex = createAmberGlowSpriteTexture();
  if (ownedTextures) ownedTextures.push(glowTex);
  const spriteMat = new THREE.SpriteMaterial({
    map: glowTex,
    color: new THREE.Color('#ff7b00'),
    transparent: true,
    opacity: 0.9,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    toneMapped: false,
  });
  ownedMats.push(amberMat, spriteMat);

  const frontGeo = new THREE.BoxGeometry(0.095, 0.016, 0.014);
  const rearGeo = new THREE.BoxGeometry(0.135, 0.016, 0.014);
  const mirrorGeo = new THREE.BoxGeometry(0.085, 0.012, 0.016);
  ownedGeos.push(frontGeo, rearGeo, mirrorGeo);

  const visualNodes: THREE.Object3D[] = [];
  const addHazardCorner = (
    parent: THREE.Group,
    geo: THREE.BufferGeometry,
    wx: number,
    wy: number,
    wz: number,
    haloSize: number,
    haloOffsetZ: number
  ) => {
    const lx = wx - parent.position.x;
    const ly = wy - parent.position.y;
    const lz = wz - parent.position.z;

    const core = new THREE.Mesh(geo, amberMat);
    core.position.set(lx, ly, lz);
    core.visible = false;
    core.frustumCulled = false;
    parent.add(core);
    visualNodes.push(core);
    void haloSize;
    void haloOffsetZ;
  };

  const c = coords ?? {
    frontX: 0.69,
    frontY: 0.68,
    frontZ: 2.04,
    rearX: 0.63,
    rearY: 0.85,
    rearZ: -2.18,
  };

  // Place outer corner amber turn signals + soft light coronas neatly tucked inside headlight/taillight housings
  addHazardCorner(frontParentL, frontGeo, c.frontX - 0.01, c.frontY - 0.01, c.frontZ + 0.02, 0.44, 0.035);
  addHazardCorner(frontParentR, frontGeo, -(c.frontX - 0.01), c.frontY - 0.01, c.frontZ + 0.02, 0.44, 0.035);
  addHazardCorner(rearParent, rearGeo, c.rearX - 0.05, c.rearY - 0.008, c.rearZ - 0.015, 0.42, -0.04);
  addHazardCorner(rearParent, rearGeo, -(c.rearX - 0.05), c.rearY - 0.008, c.rearZ - 0.015, 0.42, -0.04);

  if (mirrorParentL) {
    addHazardCorner(
      mirrorParentL,
      mirrorGeo,
      mirrorParentL.position.x + 0.052,
      mirrorParentL.position.y + 0.008,
      mirrorParentL.position.z + 0.055,
      0.22,
      0.03
    );
  }
  if (mirrorParentR) {
    addHazardCorner(
      mirrorParentR,
      mirrorGeo,
      mirrorParentR.position.x - 0.052,
      mirrorParentR.position.y + 0.008,
      mirrorParentR.position.z + 0.055,
      0.22,
      0.03
    );
  }

  // Forward- & rear-facing amber SpotLights cast warm orange spill onto dark asphalt with ZERO hotspot on hood or trunk!
  const frontAmberLight = new THREE.SpotLight('#ff7e00', 0, 18, Math.PI * 0.48, 0.78, 1.35);
  frontAmberLight.position.set(
    0 - frontParentL.position.x,
    c.frontY - 0.05 - frontParentL.position.y,
    c.frontZ + 0.18 - frontParentL.position.z
  );
  frontAmberLight.target.position.set(
    0 - frontParentL.position.x,
    -0.5 - frontParentL.position.y,
    c.frontZ + 7.5 - frontParentL.position.z
  );
  frontParentL.add(frontAmberLight);
  frontParentL.add(frontAmberLight.target);

  const rearAmberLight = new THREE.SpotLight('#ff7600', 0, 18, Math.PI * 0.48, 0.78, 1.35);
  rearAmberLight.position.set(
    0 - rearParent.position.x,
    c.rearY - 0.12 - rearParent.position.y,
    c.rearZ - 0.18 - rearParent.position.z
  );
  rearAmberLight.target.position.set(
    0 - rearParent.position.x,
    -0.55 - rearParent.position.y,
    c.rearZ - 7.5 - rearParent.position.z
  );
  rearParent.add(rearAmberLight);
  rearParent.add(rearAmberLight.target);

  return {
    setState(blinkOn: boolean) {
      for (const n of visualNodes) {
        n.visible = blinkOn;
      }
      frontAmberLight.intensity = blinkOn ? 24.0 : 0;
      rearAmberLight.intensity = blinkOn ? 22.0 : 0;
    },
  };
}

// Variant/duplicate/glitched/badge nodes stripped per car model
const SKIP_PATTERNS_G82: RegExp[] = [
  /^M4_2024_caliper_F[LR]_(blue|gold|red|white)/,
  /^M4_2024_caliper_FR_yellow/,
  /^M4_2024_brakedisc_[FR]_carbon/,
  /^M4_2024_brakedisc_R(\.|$)/,
  /^M4_2024_tire_michelin/,
  /^M4_2024_LED_[LR]_(red|yellow)/,
  /^M4_2024_roof$/,
  /^M4_2024_shifter_console_A_csl/,
  /^M4_2024_fender_lettering_/,
  /^M4_2024_lettering_comp/,
  /^M4_2024_v8_/,
  /^M4_2024_unused/,
  /^M4_2024_needle_speedo/,
];

const SKIP_PATTERNS_F82: RegExp[] = [
  /^ARm4_F_logo_M$/,
  /^ARm4_R_logo_M$/,
  /^ARm4_m4_badge_black$/,
  /^ARm4_interior_mirror$/,
  /^ARm4_interior_mirror_forged$/,
  /^ARm4_interior_console_trim$/,
  /^ARm4_interior_console_trim_forged$/,
  /^ARm4_interior_upper_trim_black$/,
  /^ARm4_interior_upper_trim_forged$/,
  /^ARm4_interior_trim_black$/,
  /^ARm4_interior_trim_forged$/,
  /^ARm4_fender_trim_R$/,
  /^ARm4_header_i6$/,
  /^ARm4_gts_pad$/,
];

const SKIP_PATTERNS_X7: RegExp[] = [
  /^inmx7m60i_lettering$/,
];

function shouldSkipNode(name: string, variant: GltfCarVariant): boolean {
  const list =
    variant === 'f82' ? SKIP_PATTERNS_F82 : variant === 'x7' ? SKIP_PATTERNS_X7 : SKIP_PATTERNS_G82;
  return list.some((rx) => rx.test(name));
}

function isBadgeMesh(mesh: THREE.Mesh, variant: GltfCarVariant): boolean {
  const matName = (mesh.material as THREE.Material | undefined)?.name ?? '';
  if (variant === 'g82') {
    return /badge/i.test(mesh.name) || /badge/i.test(matName);
  }
  return /badge|logo|lettering/i.test(mesh.name) || /badge|logo/i.test(matName);
}

function isTireNode(name: string, variant: GltfCarVariant): boolean {
  if (variant === 'f82') return /^Object_4(\.?\d+)?$/.test(name);
  if (variant === 'x7') return /^m_m_tire_f(\.?\d+)?$/.test(name);
  return /^M4_2024_tire_pzero/.test(name);
}

function isBodyMeasureNode(name: string, variant: GltfCarVariant): boolean {
  if (variant === 'f82') {
    return /^ARm4_(body|bumper_F|bumper_R|fender_L|fender_R|hood|roof|trunk)$/.test(name);
  }
  if (variant === 'x7') {
    return /^inmx7m60i_(bodyshell|f_bump1|r_bump1|fender_l|fender_r|hood|tailgate|misc_a)$/.test(name);
  }
  return /^M4_2024_(body|bumper_F|bumper_R|fender_|hood|roof_carbon)/.test(name);
}

function classifyPanel(nodeName: string, variant: GltfCarVariant, centerX = 0): PanelKind {
  if (variant === 'f82') {
    if (/^ARm4_hood$/.test(nodeName)) return 'hood';
    if (/^ARm4_(fender_L|dender_trim_L|mudflaps_F_L)/.test(nodeName)) return 'fenderL';
    if (/^ARm4_(fender_R|fender_trim_R|mudflaps_F_R)/.test(nodeName)) return 'fenderR';
    if (/^ARm4_(bumper_F|splitter_street_carbon|canards_carbon|lip_carbon)/.test(nodeName)) return 'bumperF';
    if (/^ARm4_grille_carbon/.test(nodeName)) return 'grilleF';
    if (/^ARm4_bumper_Support/.test(nodeName)) return 'radSupport';
    if (
      /^ARm4_(engine|enginebay|engine_i6|header_i6|transmission|transfercase|subframe_F|strut_F|steeringbox|swaybar_F|lowerarm_F|tierod_F|hub_F|halfshaft_F|diff_F|driveshaft)/.test(
        nodeName
      )
    ) {
      return 'engine';
    }
    if (/^ARm4_(headlight_L|headlightglass_L)/.test(nodeName)) return 'headlightL';
    if (/^ARm4_(headlight_R|headlightglass_R)/.test(nodeName)) return 'headlightR';
    if (/^ARm4_mirror_L/.test(nodeName)) return 'mirrorL';
    if (/^ARm4_mirror_R/.test(nodeName)) return 'mirrorR';
    if (/^ARm4_doorglass_L/.test(nodeName)) return 'doorGlassL';
    if (/^ARm4_doorglass_R/.test(nodeName)) return 'doorGlassR';
    if (/^ARm4_(door_L|doorpanel_L)/.test(nodeName)) return 'doorL';
    if (/^ARm4_(door_R|doorpanel_R)/.test(nodeName)) return 'doorR';
    if (/^ARm4_windshield$/.test(nodeName)) return 'windshield';
    if (/^ARm4_(sideglass_|backlight_)/.test(nodeName)) return 'rearGlass';
    if (/^ARm4_roof$/.test(nodeName)) return 'roof';
    if (/^ARm4_(trunk$|trunklight_)/.test(nodeName)) return 'trunk';
    if (/^ARm4_(bumper_R|rear_diffuser)/.test(nodeName)) return 'bumperR';
    if (/^ARm4_(body$|underbody|skirt_race|ariel|mudflaps_R)/.test(nodeName)) return 'body';
    if (
      /^ARm4_(taillight|exhaust|subframe_R|shock_R|spring_R|lowerarm_R|upperarm_R|halfshaft_R|diff$|heatshield)/.test(
        nodeName
      )
    ) {
      return 'rear';
    }
    return 'interior';
  }

  if (variant === 'x7') {
    if (/^inmx7m60i_hood$/.test(nodeName)) return 'hood';
    if (/^inmx7m60i_fender_l$/.test(nodeName)) return 'fenderL';
    if (/^inmx7m60i_fender_r$/.test(nodeName)) return 'fenderR';
    if (/^inmx7m60i_f_bump1$/.test(nodeName)) return 'bumperF';
    if (/^inmx7m60i_f_grille$/.test(nodeName)) return 'grilleF';
    if (/^inmx7m60i_(radsupport|radiator|intercooler|bumperbar_F)$/.test(nodeName)) return 'radSupport';
    if (
      /^inmx7m60i_(subframe_F|transmission|transfercase|strut_F|hub_F|halfshaft_F|lowerarm_F|tierod_F|diff_F|swaybar_F|steeringbox|driveshaft_F|engine_undertray)/.test(
        nodeName
      )
    ) {
      return 'engine';
    }
    if (/^inmx7m60i_(headlights1|headlightglass)/.test(nodeName)) {
      return centerX >= 0 ? 'headlightL' : 'headlightR';
    }
    if (/^inmx7m60i_doorfl$/.test(nodeName)) return 'doorL';
    if (/^inmx7m60i_doorfr$/.test(nodeName)) return 'doorR';
    if (/^inmx7m60i_doorrl$/.test(nodeName)) return 'doorRL';
    if (/^inmx7m60i_doorrr$/.test(nodeName)) return 'doorRR';
    if (/^inmx7m60i_windscreen$/.test(nodeName)) return 'windshield';
    if (/^inmx7m60i_(window_lm|window_rm)$/.test(nodeName)) return 'rearGlass';
    if (/^inmx7m60i_misc_a$/.test(nodeName)) return 'roof';
    if (/^inmx7m60i_(tailgate|tailgatelights|gateglass)$/.test(nodeName)) return 'trunk';
    if (/^inmx7m60i_r_bump1$/.test(nodeName)) return 'bumperR';
    if (/^inmx7m60i_(bodyshell|chassis|body2|tubs)/.test(nodeName)) return 'body';
    // Note: inmx7m60i_engineblock(.001) in this GLB are rear exhaust tips at z ~ -2.15m!
    if (
      /^inmx7m60i_(engineblock|exhaust|ltaillight|rtaillight|ltailglass|rtailglass|subframe_R|hub_R|shock_R|spring_R|lowerarm_R|upperarm_R|tierod_R|halfshaft_R|swaybar_R|diff$|driveshaft$|heatshield|fueltank)/.test(
        nodeName
      )
    ) {
      return 'rear';
    }
    return 'interior';
  }

  // Default: 2024 BMW M4 G82
  if (/^M4_2024_hood$/.test(nodeName)) return 'hood';
  if (/^M4_2024_fender_L/.test(nodeName) || /^M4_2024_fender_lettering_L/.test(nodeName)) return 'fenderL';
  if (/^M4_2024_fender_R/.test(nodeName) || /^M4_2024_fender_lettering_R/.test(nodeName)) return 'fenderR';
  if (/^M4_2024_bumper_F$/.test(nodeName)) return 'bumperF';
  if (/^M4_2024_grille_F/.test(nodeName)) return 'grilleF';
  if (/^M4_2024_(radiator|radfan|radsupport|bumperbar_F|intercooler)/.test(nodeName)) {
    return 'radSupport';
  }
  if (
    /^M4_2024_(engine|enginebay|enginecover|intake|strutbrace_F|strut_F|subframe_F|steeringbox|swaybar_F|swaybar_links_F|lowerarm_F|tierod_F|hub_F|halfshaft_F|diff_F|driveshaft_F)/.test(
      nodeName
    )
  ) {
    return 'engine';
  }
  if (/^M4_2024_(headlight|LED_)/.test(nodeName)) {
    if (/_R(\b|_|\.)/.test(nodeName)) return 'headlightR';
    if (/_L(\b|_|\.)/.test(nodeName)) return 'headlightL';
    return 'headlightL';
  }
  if (/^M4_2024_mirror_R/.test(nodeName)) return 'mirrorR';
  if (/^M4_2024_mirror_L/.test(nodeName)) return 'mirrorL';
  if (/^M4_2024_body$|^M4_2024_body_ground$|^M4_2024_sideskirt$|^M4_2024_fenderint$|^M4_2024_tubs$|^M4_2024_undertray$/.test(nodeName)) {
    return 'body';
  }
  if (/^M4_2024_doorglass_FL/.test(nodeName)) return 'doorGlassL';
  if (/^M4_2024_doorglass_FR/.test(nodeName)) return 'doorGlassR';
  if (/^M4_2024_(door_FL|doorpanel_FL)/.test(nodeName)) return 'doorL';
  if (/^M4_2024_(door_FR|doorpanel_FR)/.test(nodeName)) return 'doorR';
  if (/^M4_2024_windshield$/.test(nodeName)) return 'windshield';
  if (/^M4_2024_(backlight|rearwindow|glass_R|quarterglass)/.test(nodeName)) return 'rearGlass';
  if (/^M4_2024_roof_carbon$/.test(nodeName)) return 'roof';
  if (/^M4_2024_trunk/.test(nodeName)) return 'trunk';
  if (/^M4_2024_bumper_R/.test(nodeName)) return 'bumperR';
  if (/^M4_2024_(diffuser|reinforcement_R|taillight|exhaust|subframe_R|strut_R|lowerarm_R|diff_R|halfshaft_R)/.test(nodeName)) {
    return 'rear';
  }
  return 'interior';
}

type AttachmentRole = 'wheelSpin' | 'wheelCaliper' | 'wheelBrakeAssembly' | 'doorL' | 'doorR' | 'doorRL' | 'doorRR' | 'steer' | 'body';

function classifyAttachmentRole(nodeName: string, variant: GltfCarVariant): AttachmentRole {
  if (variant === 'f82') {
    if (/^(Object_4|ARm4_vt_wheel)(\.?\d+)?$/.test(nodeName)) return 'wheelSpin';
    if (/^amdb11_brakedisc_FR/.test(nodeName)) return 'wheelBrakeAssembly';
    if (/^ARm4_(door_L|doorglass_L|doorpanel_L)/.test(nodeName)) return 'doorL';
    if (/^ARm4_(door_R|doorglass_R|doorpanel_R)/.test(nodeName)) return 'doorR';
    if (/^ARm4_steer_carbon$/.test(nodeName)) return 'steer';
    return 'body';
  }
  if (variant === 'x7') {
    if (/^(m_m_tire_f|inmx7m60i_wheel)(\.?\d+)?$/.test(nodeName)) return 'wheelSpin';
    if (/^inmx7m60i_doorfl$/.test(nodeName)) return 'doorL';
    if (/^inmx7m60i_doorfr$/.test(nodeName)) return 'doorR';
    if (/^inmx7m60i_doorrl$/.test(nodeName)) return 'doorRL';
    if (/^inmx7m60i_doorrr$/.test(nodeName)) return 'doorRR';
    if (/^inmx7m60i_steeringwheel$/.test(nodeName)) return 'steer';
    return 'body';
  }
  if (/^M4_2024_(wheels_m_black|tire_pzero|brakedisc_F)/.test(nodeName)) return 'wheelSpin';
  if (/^M4_2024_caliper_FL_yellow/.test(nodeName)) return 'wheelCaliper';
  if (/^M4_2024_(door_FL|doorglass_FL|doorpanel_FL)/.test(nodeName)) return 'doorL';
  if (/^M4_2024_(door_FR|doorglass_FR|doorpanel_FR)/.test(nodeName)) return 'doorR';
  if (/^M4_2024_steer_comp/.test(nodeName)) return 'steer';
  return 'body';
}

function applyPlanarWindshieldUVs(mesh: THREE.Mesh): void {
  const pos = mesh.geometry.getAttribute('position');
  if (!pos) return;
  mesh.geometry.computeBoundingBox();
  const bb = mesh.geometry.boundingBox;
  if (!bb) return;
  const dx = Math.max(1e-4, bb.max.x - bb.min.x);
  const dy = Math.max(1e-4, bb.max.y - bb.min.y);
  const dz = Math.max(1e-4, bb.max.z - bb.min.z);
  const uvs = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    const px = (pos.getX(i) - bb.min.x) / dx;
    const py = (pos.getY(i) - bb.min.y) / dy;
    const pz = (pos.getZ(i) - bb.min.z) / dz;
    uvs[i * 2] = px;
    uvs[i * 2 + 1] = dy >= dz ? py : pz;
  }
  mesh.geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
}

function createSideTintedGlass(ownedMaterials: THREE.Material[], opacity = 0.48): THREE.MeshPhysicalMaterial {
  const sideGlass = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color('#0c141c'),
    metalness: 0.10,
    roughness: 0.014,
    reflectivity: 1.0,
    specularIntensity: 1.0,
    clearcoat: 1.0,
    clearcoatRoughness: 0.012,
    transparent: true,
    opacity: Math.min(0.52, opacity),
    depthWrite: false,
    envMapIntensity: 2.35,
    side: THREE.DoubleSide,
  });
  ownedMaterials.push(sideGlass);
  return sideGlass;
}

function createPerformanceTireMaterial(ownedMaterials: THREE.Material[]): THREE.MeshStandardMaterial {
  const tireMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#121418'),
    roughness: 0.80,
    metalness: 0.04,
    envMapIntensity: 0.42,
  });
  ownedMaterials.push(tireMat);
  return tireMat;
}

function upgradeGltfMaterial(
  mesh: THREE.Mesh,
  nodeName: string,
  role: AttachmentRole,
  variant: GltfCarVariant,
  materials: CarMaterials,
  ownedMaterials: THREE.Material[],
  ownedTextures: THREE.Texture[],
  maxAniso: number
): void {
  const srcMat = mesh.material as THREE.MeshStandardMaterial | undefined;
  const matName = srcMat?.name ?? '';

  if (variant === 'f82') {
    // 1. Forged wheels & tires (NEVER bind wheel ARm4_main to body paint!)
    if (role === 'wheelSpin') {
      if (/^Object_4/.test(nodeName) || matName === 'Scene_-_Root.002' || /michelin/i.test(matName)) {
        mesh.material = createPerformanceTireMaterial(ownedMaterials);
      } else {
        mesh.material = materials.alloyForgedDark;
      }
      return;
    }
    if (role === 'wheelBrakeAssembly') {
      if (matName === 'amdb11_brake.002') {
        mesh.material = materials.brakeRotor;
      } else if (matName === 'amdb11_caliper.002') {
        mesh.material = materials.brakeCaliper;
      } else {
        mesh.material = materials.alloyForgedDark;
      }
      return;
    }
    // 2. Live interactive car paint
    if (matName === 'ARm4_main') {
      mesh.material = materials.paint;
      return;
    }
    // 3. Woven 2x2 carbon fiber roof & carbon aero trim
    if (nodeName === 'ARm4_roof') {
      mesh.material = materials.carbonRoof;
      return;
    }
    if (matName === 'ARm4_common_carbon' || matName === 'ARm4_forged_carbon') {
      mesh.material = materials.carbon;
      return;
    }
    // 4. Live dynamic windshield with planar [0..1] UVs
    if (nodeName === 'ARm4_windshield') {
      applyPlanarWindshieldUVs(mesh);
      mesh.material = materials.windshieldGlass;
      return;
    }
    // 5. Headlight crystal covers, iconic hexagonal angel-eye DRL signature & projectors
    if (/^ARm4_headlightglass/.test(nodeName)) {
      mesh.material = materials.headlightLens;
      return;
    }
    if (matName === 'ARm4_runninglight') {
      mesh.material = materials.drlBlade;
      return;
    }
    if (matName === 'ARm4_lowbeam' || matName === 'ARm4_highbeam') {
      mesh.material = materials.headlightOptic;
      return;
    }
    if (
      matName === 'ARm4_headsignal_L' ||
      matName === 'ARm4_headsignal_L_alt.001' ||
      matName === 'ARm4_tailsignal_L' ||
      matName === 'ARm4_signal_L' ||
      matName === 'ARm4_signal_R'
    ) {
      mesh.material = materials.turnSignalAmber;
      return;
    }
    if (matName === 'ARm4_rev.001') {
      mesh.material = materials.reverseLight;
      return;
    }
    // 6. Taillights: ONLY the 3D GTS/CS OLED signature blades glow crimson inside dark smoked glass!
    if (matName === 'ARm4_taillight_alt.001' || matName === 'ARm4_chmsl') {
      mesh.material = materials.taillightBlade;
      return;
    }
    if (/^ARm4_(taillightglass|trunklight_.*tinted)/.test(nodeName) || matName === 'ARm4_glass_head_tinted') {
      mesh.material = /headlight/i.test(nodeName) ? materials.headlightLens : materials.taillightLens;
      return;
    }
    // 7. Side & rear tinted glass
    if (matName === 'ARm4_glass' || matName === 'ARm4_glass_tinted' || /doorglass|sideglass|backlight/i.test(nodeName)) {
      mesh.material = createSideTintedGlass(ownedMaterials, 0.62);
      return;
    }
    // 8. Gloss black Shadowline & matte interior trims
    if (/^ARm4_common_black/.test(matName)) {
      const isExt = /grille|bumper|diffuser|skirt|fender|door_|mirror|body|exhaust|headlight/i.test(nodeName);
      mesh.material = isExt ? materials.glossBlackTrim : materials.interiorTrim;
      return;
    }
    if (matName === 'ARm4_common_chrome' || matName === 'ARm4_common_alum' || matName === 'ARm4_common_metal') {
      const m = new THREE.MeshStandardMaterial({
        color: new THREE.Color(matName === 'ARm4_common_chrome' ? '#c8d0da' : '#858f9c'),
        metalness: 0.85,
        roughness: 0.28,
        envMapIntensity: 1.05,
      });
      ownedMaterials.push(m);
      mesh.material = m;
      return;
    }
    if (matName === 'ARm4_common_engine' || matName === 'etk_engine_i6' || matName === 'ARm4_Mpower_en') {
      const engMat = new THREE.MeshStandardMaterial({
        color: new THREE.Color('#1d222b'),
        roughness: 0.44,
        metalness: 0.46,
        envMapIntensity: 0.78,
      });
      ownedMaterials.push(engMat);
      mesh.material = engMat;
      return;
    }
  } else if (variant === 'x7') {
    // 1. Tires & forged alloy wheels
    if (role === 'wheelSpin') {
      if (/^m_m_tire_f/.test(nodeName) || /mm_tire/i.test(matName)) {
        mesh.material = createPerformanceTireMaterial(ownedMaterials);
      } else {
        mesh.material = materials.alloyForgedDark;
      }
      return;
    }
    // 2. Live interactive SUV body paint
    if (matName === 'inmx7m60i_body') {
      mesh.material = materials.paint;
      return;
    }
    // 3. Live dynamic windshield
    if (nodeName === 'inmx7m60i_windscreen') {
      applyPlanarWindshieldUVs(mesh);
      mesh.material = materials.windshieldGlass;
      return;
    }
    // 4. Headlights: iconic split-level DRL signature bars vs main projectors
    if (/^inmx7m60i_headlightglass/.test(nodeName)) {
      mesh.material = materials.headlightLens;
      return;
    }
    if (matName === 'inmx7m60i_running_l' || matName === 'inmx7m60i_running_r') {
      mesh.material = materials.drlBlade;
      return;
    }
    if (
      matName === 'inmx7m60i_highbeam' ||
      matName === 'inmx7m60i_headlight' ||
      matName === 'inmx7m60i_headlight2' ||
      matName === 'inmx7m60i_fog'
    ) {
      mesh.material = materials.headlightOptic;
      return;
    }
    if (matName === 'inmx7m60i_signalL' || matName === 'inmx7m60i_signalR') {
      mesh.material = materials.turnSignalAmber;
      return;
    }
    // 5. Taillights: ONLY the 3D sculpted L-bar LED tubes glow crimson; passive reflectors stay dark glossy ruby
    if (
      matName === 'inmx7m60i_taillight' ||
      matName === 'inmx7m60i_taillight2' ||
      matName === 'inmx7m60i_taillight3' ||
      matName === 'inmx7m60i_rearlights' ||
      matName === 'inmx7m60i_chmsl'
    ) {
      mesh.material = materials.taillightBlade;
      return;
    }
    if (matName === 'inmx7m60i_red') {
      mesh.material = materials.reflectorRed;
      return;
    }
    if (/^inmx7m60i_(ltailglass|rtailglass|gateglass)$/.test(nodeName)) {
      mesh.material = materials.taillightLens;
      return;
    }
    // 6. Side, panoramic roof & rear tinted glass
    if (matName === 'inmx7m60i_glass' || /^inmx7m60i_(window_lm|window_rm)$/.test(nodeName)) {
      mesh.material = createSideTintedGlass(ownedMaterials, 0.66);
      return;
    }
    // 7. Carbon interior trim
    if (matName === 'inmx7m60i_carbon_interior') {
      mesh.material = materials.carbon;
      return;
    }
    // 8. Gloss black Shadowline exterior vs matte interior black
    if (matName === 'inmx7m60i_black') {
      const isExt = /grille|bump|body|fender|door|hood|tailgate|misc_a|headlight|taillight/i.test(nodeName);
      mesh.material = isExt ? materials.glossBlackTrim : materials.interiorTrim;
      return;
    }
    // 9. Underbody mechanical steel
    if (matName === 'bmwx72') {
      const mechMat = new THREE.MeshStandardMaterial({
        color: new THREE.Color('#343c47'),
        metalness: 0.72,
        roughness: 0.42,
        envMapIntensity: 0.85,
      });
      ownedMaterials.push(mechMat);
      mesh.material = mechMat;
      return;
    }
  } else {
    // Default G82 2024 BMW M4 LCI
    if (matName === 'M4_2024_paint') {
      mesh.material = materials.paint;
      return;
    }
    if (nodeName === 'M4_2024_roof_carbon') {
      mesh.material = materials.carbonRoof;
      return;
    }
    if (nodeName === 'M4_2024_windshield') {
      applyPlanarWindshieldUVs(mesh);
      mesh.material = materials.windshieldGlass;
      return;
    }
    if (/^M4_2024_headlightglass/.test(nodeName)) {
      mesh.material = materials.headlightLens;
      return;
    }
    if (matName === 'M4_2024_glass_red') {
      mesh.material = materials.taillightLens;
      return;
    }
    // G82 2024 LCI Laserlight 3D fiber-optic taillight signature blades (mesh names end with _taillight_2025_0, _LS5_0, _RS3_0)
    if (
      matName === 'M4_2024_fogred' ||
      /taillight/i.test(matName) ||
      /_taillight_2025_|_LS5_|_RS3_/i.test(mesh.name) ||
      (/^M4_2024_tail/i.test(nodeName) && /led|light|red|running|brake|glow/i.test(matName))
    ) {
      mesh.material = materials.taillightBlade;
      return;
    }
    // G82 iconic vertical twin-fang DRL signature blades vs main projectors
    if (/^M4_2024_LED_/.test(nodeName) && /running/i.test(mesh.name)) {
      mesh.material = materials.drlBlade;
      return;
    }
    if (/^M4_2024_LED_/.test(nodeName) && /signal/i.test(mesh.name)) {
      mesh.material = materials.turnSignalAmber;
      return;
    }
    if (/lowhighbeam/i.test(mesh.name)) {
      mesh.material = materials.headlightOptic;
      return;
    }
    if (/^M4_2024_LED_/.test(nodeName) || /running/i.test(matName)) {
      mesh.material = materials.drlBlade;
      return;
    }
    if (/signal/i.test(matName)) {
      mesh.material = materials.turnSignalAmber;
      return;
    }
    if (matName === 'M4_2024_glass') {
      mesh.material = createSideTintedGlass(ownedMaterials, 0.64);
      return;
    }
    if (/^M4_2024_caliper_/.test(nodeName) && matName === 'M4_2024_yellow') {
      mesh.material = materials.brakeCaliper;
      return;
    }
    if (matName === 'M4_2024_brakedisc_front') {
      mesh.material = materials.brakeRotor;
      return;
    }
    if (/^M4_2024_tire_/.test(nodeName)) {
      mesh.material = createPerformanceTireMaterial(ownedMaterials);
      return;
    }
    if (/^M4_2024_wheels_/.test(nodeName) && matName === 'M4_2024_Black') {
      mesh.material = materials.alloyForgedDark;
      return;
    }
    if (matName === 'M4_2024_Black') {
      const isExteriorTrim = /grille|bumper|diffuser|sideskirt|fender|door_F|mirror|body|exhaust/i.test(nodeName);
      mesh.material = isExteriorTrim ? materials.glossBlackTrim : materials.interiorTrim;
      return;
    }
    if (/console_carbon/i.test(nodeName)) {
      mesh.material = materials.carbon;
      return;
    }
    if (matName === 'M4_2024_engineB') {
      const engMat = new THREE.MeshStandardMaterial({
        color: new THREE.Color('#1b2028'),
        roughness: 0.44,
        metalness: 0.42,
        envMapIntensity: 0.75,
      });
      ownedMaterials.push(engMat);
      mesh.material = engMat;
      return;
    }
    if (matName === 'M4_2024_mechanical_main' || matName === 'M4_2024_dark_silver' || matName === 'M4_2024_mechanical') {
      const metalMat = new THREE.MeshStandardMaterial({
        color: new THREE.Color(matName === 'M4_2024_mechanical' ? '#2c323c' : '#8c96a4'),
        metalness: 0.82,
        roughness: 0.32,
        envMapIntensity: 1.05,
      });
      ownedMaterials.push(metalMat);
      mesh.material = metalMat;
      return;
    }
  }

  // Preserve textured/standard materials with crisp sRGB & anisotropy
  if (srcMat && srcMat.isMeshStandardMaterial) {
    if (srcMat.map) {
      srcMat.map.colorSpace = THREE.SRGBColorSpace;
      srcMat.map.anisotropy = maxAniso;
      ownedTextures.push(srcMat.map);
      srcMat.roughness = 0.38;
      srcMat.metalness = 0.25;
      srcMat.envMapIntensity = 0.85;
    } else {
      srcMat.roughness = Math.min(srcMat.roughness, 0.72);
      srcMat.envMapIntensity = 0.7;
    }
    ownedMaterials.push(srcMat);
  }
}

export async function loadAdaptedGltfBMW(
  url: string,
  materials: CarMaterials,
  maxAniso: number,
  variant: GltfCarVariant = 'g82'
): Promise<AdaptedCarRig> {
  const loader = new GLTFLoader();
  const gltf = await new Promise<{ scene: THREE.Group }>((resolve, reject) => {
    loader.load(url, (res) => resolve(res as unknown as { scene: THREE.Group }), undefined, reject);
  });

  const root = new THREE.Group();
  root.name = `BMW_${variant.toUpperCase()}_GLTF_Adapted`;

  const ownedMaterials: THREE.Material[] = [];
  const ownedGeometries: THREE.BufferGeometry[] = [];
  const ownedTextures: THREE.Texture[] = [];

  const rawScene = gltf.scene;
  rawScene.updateMatrixWorld(true);

  const rootNode = rawScene.getObjectByName('RootNode') ?? rawScene;

  // Step 0 (X7 hierarchy flatten): X7 packs 47 named body/door/wheel/headlight groups under `inmx7m60i_chassis`!
  // Promote all non-Mesh sub-groups of `inmx7m60i_chassis` onto `rootNode` preserving exact world transforms.
  if (variant === 'x7') {
    const chassisNode = rootNode.getObjectByName('inmx7m60i_chassis');
    if (chassisNode) {
      chassisNode.updateMatrixWorld(true);
      rootNode.updateMatrixWorld(true);
      for (const ch of [...chassisNode.children]) {
        if (!(ch instanceof THREE.Mesh)) {
          rootNode.attach(ch);
        }
      }
    }
  }

  // Step 1: Remove skipped variant/duplicate/badge nodes immediately
  const toRemove: THREE.Object3D[] = [];
  for (const child of [...rootNode.children]) {
    if (shouldSkipNode(child.name, variant)) {
      toRemove.push(child);
    }
  }
  for (const rem of toRemove) {
    rem.parent?.remove(rem);
    rem.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        o.geometry?.dispose();
      }
    });
  }

  // Step 2: Measure exact ground alignment (lowest tire Y) & nose Z alignment (+2.397 m)
  rawScene.updateMatrixWorld(true);
  const tireBox = new THREE.Box3();
  const bodyBox = new THREE.Box3();
  const tmpBox = new THREE.Box3();

  for (const child of rootNode.children) {
    tmpBox.setFromObject(child);
    if (tmpBox.isEmpty()) continue;
    if (isTireNode(child.name, variant)) {
      tireBox.union(tmpBox);
    }
    if (isBodyMeasureNode(child.name, variant)) {
      bodyBox.union(tmpBox);
    }
  }

  if (bodyBox.isEmpty()) {
    bodyBox.setFromObject(rootNode);
  }

  const targetLengthM = variant === 'x7' ? 5.15 : variant === 'f82' ? 4.68 : BMW_DIMS.length;
  const rawLenZ = Math.max(0.1, bodyBox.max.z - bodyBox.min.z);
  const uniformScale = targetLengthM / rawLenZ;
  const rawCenterX = (bodyBox.min.x + bodyBox.max.x) * 0.5;
  const rawMinY = Number.isFinite(tireBox.min.y) ? tireBox.min.y : bodyBox.min.y;
  const rawMaxZ = bodyBox.max.z;

  // Apply clean normalization transform onto rawScene so nose sits at exact +2.397 m and tires touch y = 0.000 m!
  rawScene.scale.multiplyScalar(uniformScale);
  rawScene.position.set(
    -rawCenterX * uniformScale,
    -rawMinY * uniformScale,
    BMW_DIMS.halfLength - rawMaxZ * uniformScale
  );
  rawScene.updateMatrixWorld(true);

  // Measure normalized body dimensions for proportional JBeam cage mapping (crucial for taller/longer X7 SUV!)
  const normBodyBox = new THREE.Box3();
  let doorLBox = new THREE.Box3();
  let doorRBox = new THREE.Box3();
  let doorRLBox = new THREE.Box3();
  let doorRRBox = new THREE.Box3();
  const frontLightBox = new THREE.Box3();
  const rearLightBox = new THREE.Box3();

  for (const child of rootNode.children) {
    tmpBox.setFromObject(child);
    if (tmpBox.isEmpty()) continue;
    if (isBodyMeasureNode(child.name, variant)) {
      normBodyBox.union(tmpBox);
    }
    const rolePre = classifyAttachmentRole(child.name, variant);
    if (rolePre === 'doorL') doorLBox.union(tmpBox);
    if (rolePre === 'doorR') doorRBox.union(tmpBox);
    if (rolePre === 'doorRL') doorRLBox.union(tmpBox);
    if (rolePre === 'doorRR') doorRRBox.union(tmpBox);
    if (/headlight/i.test(child.name)) frontLightBox.union(tmpBox);
    if (/^(M4_2024_taillight|ARm4_taillight|inmx7m60i_[lr]taillight)/i.test(child.name)) {
      rearLightBox.union(tmpBox);
    }
  }

  const normW = Math.max(1.4, normBodyBox.max.x - normBodyBox.min.x);
  const normH = Math.max(1.1, normBodyBox.max.y);
  const normL = Math.max(3.5, normBodyBox.max.z - normBodyBox.min.z);
  const carScale =
    variant === 'x7'
      ? {
          sx: Math.min(1.05, BMW_DIMS.width / normW),
          sy: Math.min(1.0, BMW_DIMS.height / normH),
          sz: Math.min(1.0, BMW_DIMS.length / normL),
        }
      : { sx: 1, sy: 1, sz: 1 };

  // Step 3: Build structured rig containers — 100% of non-wheel parts live inside bodyAssembly & deform on GPU!
  const bodyAssembly = new THREE.Group();
  bodyAssembly.name = 'GLTF_Deformable_BodyAssembly';
  root.add(bodyAssembly);

  const deformableGroup = new THREE.Group();
  deformableGroup.name = 'GLTF_Deformable_AllParts';
  bodyAssembly.add(deformableGroup);

  const doorLX = !doorLBox.isEmpty() ? doorLBox.max.x - 0.06 : 0.85;
  const doorLY = !doorLBox.isEmpty() ? (doorLBox.min.y + doorLBox.max.y) * 0.5 : 0.72;
  const doorLZ = !doorLBox.isEmpty() ? doorLBox.max.z - 0.04 : 0.76;
  const doorRX = !doorRBox.isEmpty() ? doorRBox.min.x + 0.06 : -0.85;
  const doorRY = !doorRBox.isEmpty() ? (doorRBox.min.y + doorRBox.max.y) * 0.5 : 0.72;
  const doorRZ = !doorRBox.isEmpty() ? doorRBox.max.z - 0.04 : 0.76;

  const leftDoorPivot = new THREE.Group();
  leftDoorPivot.name = 'GLTF_Door_Pivot_L';
  leftDoorPivot.position.set(doorLX, doorLY, doorLZ);
  bodyAssembly.add(leftDoorPivot);

  const rightDoorPivot = new THREE.Group();
  rightDoorPivot.name = 'GLTF_Door_Pivot_R';
  rightDoorPivot.position.set(doorRX, doorRY, doorRZ);
  bodyAssembly.add(rightDoorPivot);

  let leftRearDoorPivot: THREE.Group | null = null;
  if (!doorRLBox.isEmpty()) {
    leftRearDoorPivot = new THREE.Group();
    leftRearDoorPivot.name = 'GLTF_Door_Pivot_RL';
    leftRearDoorPivot.position.set(
      doorRLBox.max.x - 0.06,
      (doorRLBox.min.y + doorRLBox.max.y) * 0.5,
      doorRLBox.max.z - 0.04
    );
    bodyAssembly.add(leftRearDoorPivot);
  }

  let rightRearDoorPivot: THREE.Group | null = null;
  if (!doorRRBox.isEmpty()) {
    rightRearDoorPivot = new THREE.Group();
    rightRearDoorPivot.name = 'GLTF_Door_Pivot_RR';
    rightRearDoorPivot.position.set(
      doorRRBox.min.x + 0.06,
      (doorRRBox.min.y + doorRRBox.max.y) * 0.5,
      doorRRBox.max.z - 0.04
    );
    bodyAssembly.add(rightRearDoorPivot);
  }

  const cabinGroup = new THREE.Group();
  cabinGroup.name = 'GLTF_Anchor_cabin';
  cabinGroup.position.set(0, 0.65, 0);
  root.add(cabinGroup);

  const makeCornerAnchor = (zone: RigidAnchorZone, x: number, y: number, z: number): RigidAnchorRecord => {
    const g = new THREE.Group();
    g.name = `GLTF_Anchor_${zone}`;
    g.position.set(x, y, z);
    root.add(g);
    return {
      zone,
      group: g,
      restPos: new THREE.Vector3(x, y, z),
      breakable: true,
      detached: false,
      vel: new THREE.Vector3(),
      angVel: new THREE.Vector3(),
    };
  };

  const hlY = !frontLightBox.isEmpty() ? (frontLightBox.min.y + frontLightBox.max.y) * 0.5 : 0.68;
  const hlZ = !frontLightBox.isEmpty() ? frontLightBox.max.z - 0.05 : 2.08;
  const hlX = !frontLightBox.isEmpty() ? Math.max(0.55, Math.min(0.86, frontLightBox.max.x - 0.14)) : 0.68;

  const anchorHL = makeCornerAnchor('headlightL', hlX, hlY, hlZ);
  const anchorHR = makeCornerAnchor('headlightR', -hlX, hlY, hlZ);
  const anchorML = makeCornerAnchor('mirrorL', 0.94, variant === 'x7' ? 1.24 : 0.96, 0.56);
  const anchorMR = makeCornerAnchor('mirrorR', -0.94, variant === 'x7' ? 1.24 : 0.96, 0.56);

  const rigidAnchors: RigidAnchorRecord[] = [
    {
      zone: 'cabin',
      group: cabinGroup,
      restPos: new THREE.Vector3(0, 0.65, 0),
      breakable: false,
      detached: false,
      vel: new THREE.Vector3(),
      angVel: new THREE.Vector3(),
    },
    anchorHL,
    anchorHR,
    anchorML,
    anchorMR,
  ];

  // Create 4 wheel corner hubs (FL, FR, RL, RR) using actual GLTF tire center coordinates!
  const cornerCenters: Array<{
    key: string;
    isFront: boolean;
    side: 1 | -1;
    pos: THREE.Vector3;
    radius: number;
    pivot: THREE.Group;
    spinGroup: THREE.Group;
  }> = [];

  for (const child of rootNode.children) {
    if (!isTireNode(child.name, variant)) continue;
    tmpBox.setFromObject(child);
    if (tmpBox.isEmpty()) continue;
    const center = tmpBox.getCenter(new THREE.Vector3());
    const size = tmpBox.getSize(new THREE.Vector3());
    const isFront = center.z > 0;
    const side: 1 | -1 = center.x >= 0 ? 1 : -1;
    const radius = Math.max(0.30, Math.min(0.45, size.y * 0.5));
    const pivot = new THREE.Group();
    pivot.name = `GLTF_WheelPivot_${isFront ? 'F' : 'R'}${side > 0 ? 'L' : 'R'}`;
    pivot.position.set(center.x, center.y, center.z);
    const spinGroup = new THREE.Group();
    spinGroup.name = `GLTF_WheelSpin_${isFront ? 'F' : 'R'}${side > 0 ? 'L' : 'R'}`;
    pivot.add(spinGroup);
    root.add(pivot);
    cornerCenters.push({
      key: `${isFront ? 'F' : 'R'}${side > 0 ? 'L' : 'R'}`,
      isFront,
      side,
      pos: center,
      radius,
      pivot,
      spinGroup,
    });
  }

  const findNearestWheelCorner = (obj: THREE.Object3D) => {
    tmpBox.setFromObject(obj);
    const c = tmpBox.getCenter(new THREE.Vector3());
    let best = cornerCenters[0];
    let bestD = Infinity;
    for (const cc of cornerCenters) {
      const d = (c.x - cc.pos.x) ** 2 + (c.z - cc.pos.z) ** 2;
      if (d < bestD) {
        bestD = d;
        best = cc;
      }
    }
    return best;
  };

  // Step 4: Bake & re-parent 100% of cleaned non-wheel parts into deformableMeshes for GPU skinning!
  const deformableMeshes: Array<{ mesh: THREE.Mesh; panel: PanelKind }> = [];
  const usedGeometries = new Set<THREE.BufferGeometry>();
  const bakeMat = new THREE.Matrix4();
  const invParentMat = new THREE.Matrix4();
  let steeringWheel: THREE.Object3D | null = null;
  let measuredSteerPos: THREE.Vector3 | undefined;
  let measuredDashPos: THREE.Vector3 | undefined;

  const addBakedDeformablePart = (
    partObj: THREE.Object3D,
    targetParent: THREE.Group,
    panelKind: PanelKind,
    partName: string
  ) => {
    partObj.updateMatrixWorld(true);
    targetParent.updateMatrixWorld(true);
    invParentMat.copy(targetParent.matrixWorld).invert();

    const collected: THREE.Mesh[] = [];
    partObj.traverse((o) => {
      if (o instanceof THREE.Mesh && o.visible) {
        collected.push(o);
      }
    });

    for (const m of collected) {
      let geom = m.geometry;
      if (usedGeometries.has(geom)) {
        geom = geom.clone();
        m.geometry = geom;
        ownedGeometries.push(geom);
      } else {
        usedGeometries.add(geom);
      }

      bakeMat.multiplyMatrices(invParentMat, m.matrixWorld);
      geom.applyMatrix4(bakeMat);
      geom.computeBoundingSphere();

      m.position.set(0, 0, 0);
      m.rotation.set(0, 0, 0);
      m.quaternion.identity();
      m.scale.set(1, 1, 1);
      m.updateMatrix();
      targetParent.add(m);

      let effectivePanel = panelKind;
      const mat = m.material as THREE.Material | undefined;
      const isTransparentGlass =
        mat !== undefined && (mat as THREE.MeshPhysicalMaterial).transparent === true;
      if (isTransparentGlass) {
        if (effectivePanel === 'doorL') {
          effectivePanel = 'doorGlassL';
        } else if (effectivePanel === 'doorR') {
          effectivePanel = 'doorGlassR';
        } else if (effectivePanel === 'other' && /glass/i.test(partName)) {
          effectivePanel = 'rearGlass';
        }
      }
      deformableMeshes.push({ mesh: m, panel: effectivePanel });
    }
  };

  root.updateMatrixWorld(true);
  const parts = [...rootNode.children];

  for (const part of parts) {
    const name = part.name;
    tmpBox.setFromObject(part);
    const partCenter = tmpBox.isEmpty() ? new THREE.Vector3() : tmpBox.getCenter(new THREE.Vector3());
    const panel = classifyPanel(name, variant, partCenter.x);
    const role = classifyAttachmentRole(name, variant);

    if (/^(M4_2024_dash|inmx7m60i_dash|ARm4_interior)$/i.test(name) && !tmpBox.isEmpty()) {
      measuredDashPos = partCenter.clone();
    }

    const castsExteriorShadow =
      panel !== 'interior' &&
      panel !== 'engine' &&
      panel !== 'radSupport' &&
      panel !== 'grilleF' &&
      panel !== 'headlightL' &&
      panel !== 'headlightR' &&
      panel !== 'rear' &&
      panel !== 'windshield' &&
      panel !== 'doorGlassL' &&
      panel !== 'doorGlassR' &&
      panel !== 'rearGlass' &&
      role !== 'wheelSpin' &&
      role !== 'wheelCaliper' &&
      role !== 'wheelBrakeAssembly' &&
      role !== 'steer';

    // Track original material names before upgrading (used for F82 brake rotor vs caliper split)
    const rawMatNameMap = new WeakMap<THREE.Mesh, string>();
    part.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        const origMatName = (o.material as THREE.Material | undefined)?.name ?? '';
        rawMatNameMap.set(o, origMatName);
        o.frustumCulled = false;
        ownedGeometries.push(o.geometry);
        if (isBadgeMesh(o, variant)) {
          if (role === 'wheelSpin') {
            o.material = materials.alloyForgedDark;
            o.castShadow = false;
            o.receiveShadow = true;
          } else {
            o.visible = false;
            o.castShadow = false;
            o.receiveShadow = false;
          }
          return;
        }
        o.castShadow = castsExteriorShadow;
        o.receiveShadow =
          castsExteriorShadow ||
          role === 'wheelSpin' ||
          role === 'wheelCaliper' ||
          panel === 'grilleF' ||
          panel === 'headlightL' ||
          panel === 'headlightR' ||
          panel === 'rear' ||
          panel === 'windshield' ||
          panel === 'doorGlassL' ||
          panel === 'doorGlassR' ||
          panel === 'rearGlass';
        upgradeGltfMaterial(o, name, role, variant, materials, ownedMaterials, ownedTextures, maxAniso);
      }
    });

    if (role === 'wheelSpin') {
      const corner = findNearestWheelCorner(part);
      if (corner) {
        corner.spinGroup.attach(part);
      }
    } else if (role === 'wheelCaliper') {
      const corner = findNearestWheelCorner(part);
      if (corner) {
        corner.pivot.attach(part);
      }
    } else if (role === 'wheelBrakeAssembly') {
      // Split combined F82 brake disc + caliper node so rotor spins with wheel while caliper stays fixed!
      const corner = findNearestWheelCorner(part);
      if (corner) {
        const subMeshes: THREE.Mesh[] = [];
        part.traverse((o) => {
          if (o instanceof THREE.Mesh && o.visible) subMeshes.push(o);
        });
        for (const m of subMeshes) {
          const origName = rawMatNameMap.get(m) ?? '';
          if (origName === 'amdb11_brake.002') {
            corner.spinGroup.attach(m);
          } else {
            corner.pivot.attach(m);
          }
        }
      }
    } else if (role === 'steer') {
      measuredSteerPos = partCenter.clone();
      const steerPivot = new THREE.Group();
      steerPivot.name = 'GLTF_Steering_Pivot';
      steerPivot.position.set(partCenter.x, partCenter.y - 0.65, partCenter.z);
      cabinGroup.add(steerPivot);
      cabinGroup.updateMatrixWorld(true);
      steerPivot.updateMatrixWorld(true);
      steerPivot.attach(part);
      steeringWheel = steerPivot;
    } else if (role === 'doorL') {
      const doorPanelKind: PanelKind = panel === 'doorGlassL' ? 'doorGlassL' : 'doorL';
      addBakedDeformablePart(part, leftDoorPivot, doorPanelKind, name);
    } else if (role === 'doorR') {
      const doorPanelKind: PanelKind = panel === 'doorGlassR' ? 'doorGlassR' : 'doorR';
      addBakedDeformablePart(part, rightDoorPivot, doorPanelKind, name);
    } else if (role === 'doorRL' && leftRearDoorPivot) {
      addBakedDeformablePart(part, leftRearDoorPivot, 'doorRL', name);
    } else if (role === 'doorRR' && rightRearDoorPivot) {
      addBakedDeformablePart(part, rightRearDoorPivot, 'doorRR', name);
    } else {
      addBakedDeformablePart(part, deformableGroup, panel, name);
    }
  }

  // Attach accurately aligned SRS Airbags & 4-corner Hazard Lights inside the rigid cabin/headlight anchors
  const airbags = buildAirbagRig(cabinGroup, ownedGeometries, ownedMaterials, {
    steerPos: measuredSteerPos,
    dashPos: measuredDashPos,
  });

  const rearY = !rearLightBox.isEmpty() ? (rearLightBox.min.y + rearLightBox.max.y) * 0.5 : variant === 'x7' ? 1.12 : 0.85;
  const rearZ = !rearLightBox.isEmpty() ? rearLightBox.min.z + 0.04 : normBodyBox.min.z + 0.14;
  const rearX = !rearLightBox.isEmpty() ? Math.max(0.55, Math.min(0.84, rearLightBox.max.x - 0.14)) : 0.63;
  const hazardLights = buildHazardLightRig(
    anchorHL.group,
    anchorHR.group,
    cabinGroup,
    ownedGeometries,
    ownedMaterials,
    {
      frontX: hlX,
      frontY: hlY,
      frontZ: hlZ,
      rearX,
      rearY,
      rearZ,
    },
    anchorML.group,
    anchorMR.group,
    ownedTextures
  );

  // Order wheels consistently: FL, FR, RL, RR
  cornerCenters.sort((a, b) => {
    if (a.isFront !== b.isFront) return a.isFront ? -1 : 1;
    return b.side - a.side;
  });

  const wheels: WheelAssemblyRecord[] = cornerCenters.map((cc) => ({
    pivot: cc.pivot,
    spinGroup: cc.spinGroup,
    baseX: cc.pivot.position.x,
    baseY: cc.pivot.position.y,
    baseZ: cc.pivot.position.z,
    radius: cc.radius,
    isFront: cc.isFront,
    side: cc.side,
    detached: false,
    vel: new THREE.Vector3(),
    angVel: new THREE.Vector3(),
  }));

  root.updateMatrixWorld(true);

  return {
    root,
    bodyAssembly,
    carScale,
    deformableMeshes,
    rigidAnchors,
    wheels,
    leftDoorPivots: leftRearDoorPivot ? [leftDoorPivot, leftRearDoorPivot] : [leftDoorPivot],
    rightDoorPivots: rightRearDoorPivot ? [rightDoorPivot, rightRearDoorPivot] : [rightDoorPivot],
    steeringWheel,
    airbags,
    hazardLights,
    ownedMaterials,
    ownedGeometries,
    ownedTextures,
    dispose() {
      for (const g of ownedGeometries) g.dispose();
      for (const m of ownedMaterials) m.dispose();
      for (const t of ownedTextures) t.dispose();
    },
  };
}
