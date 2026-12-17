import * as THREE from 'three';
import { RectAreaLightUniformsLib } from 'three/addons/lights/RectAreaLightUniformsLib.js';
import { BMW_DIMS, GRID_MAP_SPEC, ImpactType, StudioTheme } from './carConfig';
import { BARRIER_SPEC, MdbTrolleyState, OBSTACLE_SPEC, sampleRampHeight } from './softBodyPhysics';
import {
  ProceduralTextureSet,
  createDistanceBoardTexture,
  createLaneMarkerTexture,
} from './textures';

export interface StudioRig {
  group: THREE.Group;
  applyTheme: (theme: StudioTheme, scene: THREE.Scene, renderer: THREE.WebGLRenderer) => void;
  setImpactType: (type: ImpactType) => void;
  updateFloorRotation: (deltaAngle: number) => void;
  updateCarShadow: (
    x: number,
    z: number,
    crushScaleZ: number,
    liftRatio: number,
    yawRad?: number
  ) => void;
  updateSecondCarShadow: (
    visible: boolean,
    x: number,
    z: number,
    crushScaleZ: number,
    liftRatio: number,
    yawRad?: number
  ) => void;
  updateMdbTrolley: (mdb: MdbTrolleyState | null) => void;
  dispose: () => void;
}

/**
 * Generates a dedicated Automotive Photography Softbox Studio Environment Map via PMREMGenerator.
 * Preserves rich Isle of Man Green metallic clearcoat reflections while pairing cleanly with the Grid Map.
 */
function createLinearSoftboxTexture(colorHex: string): THREE.CanvasTexture {
  const w = 256;
  const h = 128;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, w, h);

  const c = new THREE.Color(colorHex);
  const r = Math.round(c.r * 255);
  const g = Math.round(c.g * 255);
  const b = Math.round(c.b * 255);

  // Crisp studio/lab fluorescent light-bar profile with bright hot core & soft feathered rim
  const gradY = ctx.createLinearGradient(0, 0, 0, h);
  gradY.addColorStop(0.0, 'rgba(0,0,0,0)');
  gradY.addColorStop(0.16, `rgba(${r},${g},${b},0.72)`);
  gradY.addColorStop(0.50, `rgba(${r},${g},${b},1.0)`);
  gradY.addColorStop(0.84, `rgba(${r},${g},${b},0.72)`);
  gradY.addColorStop(1.0, 'rgba(0,0,0,0)');
  ctx.fillStyle = gradY;
  ctx.fillRect(10, 0, w - 20, h);

  // Soft end-cap feather
  ctx.globalCompositeOperation = 'destination-in';
  const gradX = ctx.createLinearGradient(0, 0, w, 0);
  gradX.addColorStop(0.0, 'rgba(255,255,255,0)');
  gradX.addColorStop(0.08, 'rgba(255,255,255,1)');
  gradX.addColorStop(0.92, 'rgba(255,255,255,1)');
  gradX.addColorStop(1.0, 'rgba(255,255,255,0)');
  ctx.fillStyle = gradX;
  ctx.fillRect(0, 0, w, h);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Generates a high-dynamic-range Automotive Crash-Lab / Daylight Proving-Ground Environment Map via PMREMGenerator.
 * Combines a sunlit sky-to-horizon dome, dark ground contrast band (for liquid-metal horizon reflections along car flanks),
 * and crisp HDR overhead fluorescent/softbox light strips so clearcoated paint and creased metal gleam photographically!
 */
export function createAutomotiveStudioEnvironment(
  renderer: THREE.WebGLRenderer
): THREE.WebGLRenderTarget {
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envScene = new THREE.Scene();
  envScene.background = new THREE.Color('#202a36');

  // Procedural sky-horizon-ground gradient dome inside the IBL cube
  const domeGeo = new THREE.SphereGeometry(28, 32, 20);
  const domeMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {},
    vertexShader: `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      varying vec3 vDir;
      void main() {
        float y = vDir.y;
        vec3 zenith = vec3(0.28, 0.45, 0.70);
        vec3 horizon = vec3(0.58, 0.65, 0.74);
        vec3 groundDark = vec3(0.07, 0.09, 0.12);
        vec3 groundMid = vec3(0.16, 0.19, 0.24);
        vec3 col;
        if (y >= 0.0) {
          float t = pow(clamp(y, 0.0, 1.0), 0.55);
          col = mix(horizon, zenith, t);
          // Balanced horizon specular band for automotive flank reflection
          float band = exp(-abs(y - 0.04) * 24.0);
          col += vec3(0.28, 0.31, 0.35) * band;
        } else {
          float t = clamp(-y * 3.5, 0.0, 1.0);
          col = mix(groundMid, groundDark, t);
        }
        // Directional sun disc in upper front-left quadrant
        vec3 sunDir = normalize(vec3(0.46, 0.66, -0.58));
        float sunDot = max(0.0, dot(normalize(vDir), sunDir));
        col += vec3(2.4, 2.25, 2.0) * pow(sunDot, 56.0);
        col += vec3(0.42, 0.40, 0.36) * pow(sunDot, 8.0) * 0.35;
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  const dome = new THREE.Mesh(domeGeo, domeMat);
  envScene.add(dome);

  const disposableTextures: THREE.Texture[] = [];
  const addHdrLightBar = (
    w: number,
    h: number,
    pos: [number, number, number],
    lookAt: [number, number, number],
    colorHex: string,
    intensity: number
  ) => {
    const tex = createLinearSoftboxTexture(colorHex);
    disposableTextures.push(tex);
    const mat = new THREE.MeshBasicMaterial({
      color: new THREE.Color('#ffffff').multiplyScalar(intensity),
      map: tex,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
    mesh.position.set(...pos);
    mesh.lookAt(...lookAt);
    envScene.add(mesh);
  };

  // Balanced Euro NCAP crash-lab overhead softbox light strips (crisp clearcoat highlights without glare!)
  addHdrLightBar(14.0, 1.8, [0, 10.5, 0], [0, 0.7, 0], '#f2f7ff', 1.65);
  addHdrLightBar(15.0, 1.5, [5.8, 8.6, 0], [0, 0.7, 0], '#fff7ec', 2.05);
  addHdrLightBar(15.0, 1.5, [-5.8, 8.6, 0], [0, 0.7, 0], '#e0eeff', 1.75);
  // Subtle horizontal flank reflection ribbons catching side doors, fenders & crumpled ridges
  addHdrLightBar(16.0, 1.3, [11.5, 2.5, 0], [0, 0.85, 0], '#e8f2ff', 1.45);
  addHdrLightBar(16.0, 1.3, [-11.5, 2.5, 0], [0, 0.85, 0], '#dcebff', 1.30);
  // Front-3/4 key catchlight illuminating nose, hood creases & windshield glass
  addHdrLightBar(8.0, 2.6, [6.5, 6.4, -9.5], [0, 0.65, 0], '#fff3e0', 2.15);
  addHdrLightBar(7.5, 2.2, [-6.5, 4.8, 9.5], [0, 0.65, 0], '#d4e6ff', 1.35);

  const rt = pmrem.fromScene(envScene, 0.024);

  envScene.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      obj.geometry.dispose();
      if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose());
      else obj.material.dispose();
    }
  });
  for (const t of disposableTextures) t.dispose();
  pmrem.dispose();

  return rt;
}

/**
 * Builds the composite multi-part 100 m Automotive Impact & Calibration Wall directly ahead of the BMW (+Z).
 * Seated flush on y = 0 at z = GRID_MAP_SPEC.wallFrontZ (102.397 m -> exact 100.0 m from the car nose!).
 */
function buildImpactWallAt100m(
  textures: ProceduralTextureSet,
  disposables: Array<{ dispose: () => void }>
): THREE.Group {
  const wallGroup = new THREE.Group();
  wallGroup.name = 'Impact_Wall_100m';

  const W = GRID_MAP_SPEC.wallWidth; // 22 m
  const H = GRID_MAP_SPEC.wallHeight; // 6.4 m
  const D = GRID_MAP_SPEC.wallDepth; // 3.2 m
  const frontZ = GRID_MAP_SPEC.wallFrontZ; // 102.397 m
  const centerZ = frontZ + D / 2;

  // Materials with real roughness/metalness contrast across composite architectural parts
  const concreteMat = new THREE.MeshStandardMaterial({
    map: textures.wallConcrete,
    roughness: 0.86,
    metalness: 0.04,
  });
  const frontFaceMat = new THREE.MeshStandardMaterial({
    map: textures.wallFrontFace,
    roughness: 0.72,
    metalness: 0.06,
  });
  const steelMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#232a34'),
    roughness: 0.36,
    metalness: 0.78,
  });
  const hazardAccentMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#f97316'),
    roughness: 0.42,
    metalness: 0.15,
  });
  const beaconMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#f59e0b'),
    emissive: new THREE.Color('#ff8c00'),
    emissiveIntensity: 2.2,
    roughness: 0.2,
    metalness: 0.1,
  });
  const wallShadowMat = new THREE.MeshBasicMaterial({
    map: textures.contactShadow,
    transparent: true,
    opacity: 0.58,
    depthWrite: false,
  });
  disposables.push(
    concreteMat,
    frontFaceMat,
    steelMat,
    hazardAccentMat,
    beaconMat,
    wallShadowMat
  );

  // 1. Primary Reinforced Concrete Barrier Block (BoxGeometry faces: +X, -X, +Y, -Y, +Z, -Z)
  // Note: the wall faces the car toward -Z (index 5 = front face facing the BMW!)
  const blockGeo = new THREE.BoxGeometry(W, H, D);
  const blockMesh = new THREE.Mesh(blockGeo, [
    concreteMat, // +X
    concreteMat, // -X
    concreteMat, // +Y
    concreteMat, // -Y
    concreteMat, // +Z (back)
    frontFaceMat, // -Z (front impact & calibration face looking directly at the car!)
  ]);
  blockMesh.position.set(0, H / 2, centerZ);
  blockMesh.castShadow = true;
  blockMesh.receiveShadow = true;
  wallGroup.add(blockMesh);
  disposables.push(blockGeo);

  // 2. Heavy Structural Steel Side Frame Columns & Top Cap I-Beam
  const colGeo = new THREE.BoxGeometry(0.55, H + 0.18, D + 0.24);
  for (const side of [-1, 1] as const) {
    const col = new THREE.Mesh(colGeo, steelMat);
    col.position.set(side * (W / 2 + 0.22), (H + 0.18) / 2, centerZ);
    col.castShadow = true;
    col.receiveShadow = true;
    wallGroup.add(col);
  }
  const topCapGeo = new THREE.BoxGeometry(W + 1.0, 0.34, D + 0.36);
  const topCap = new THREE.Mesh(topCapGeo, steelMat);
  topCap.position.set(0, H + 0.17, centerZ);
  wallGroup.add(topCap);
  disposables.push(colGeo, topCapGeo);

  // 3. Flush Steel Base Plinth & Orange Trim Rail recessed cleanly along the barrier plane (zero protrusion ahead of wallFrontZ!)
  const apronGeo = new THREE.BoxGeometry(W + 0.8, 0.24, 0.42);
  const apron = new THREE.Mesh(apronGeo, steelMat);
  apron.position.set(0, 0.12, frontZ + 0.22);
  apron.receiveShadow = true;
  wallGroup.add(apron);

  const trimRailGeo = new THREE.BoxGeometry(W + 0.82, 0.06, 0.44);
  const trimRail = new THREE.Mesh(trimRailGeo, hazardAccentMat);
  trimRail.position.set(0, 0.26, frontZ + 0.22);
  wallGroup.add(trimRail);
  disposables.push(apronGeo, trimRailGeo);

  // 4. Five Tapered Extruded Reinforced Concrete Rear Buttresses bracing the barrier
  const buttressShape = new THREE.Shape();
  buttressShape.moveTo(0, 0);
  buttressShape.lineTo(3.8, 0);
  buttressShape.lineTo(3.8, 0.55);
  buttressShape.lineTo(0.8, H - 0.4);
  buttressShape.lineTo(0, H - 0.4);
  buttressShape.closePath();

  const buttressGeo = new THREE.ExtrudeGeometry(buttressShape, {
    depth: 0.72,
    bevelEnabled: true,
    bevelThickness: 0.05,
    bevelSize: 0.05,
    bevelSegments: 2,
  });
  buttressGeo.translate(0, 0, -0.36);
  // Rotate so buttress extends backward (+Z behind the wall)
  buttressGeo.rotateY(-Math.PI / 2);
  disposables.push(buttressGeo);

  for (const bx of [-8.4, -4.2, 0, 4.2, 8.4]) {
    const buttress = new THREE.Mesh(buttressGeo, concreteMat);
    buttress.position.set(bx, 0, frontZ + D - 0.05);
    buttress.castShadow = true;
    buttress.receiveShadow = true;
    wallGroup.add(buttress);
  }

  // 5. Overhead Steel Telemetry / Floodlight Gantry Rail + Dual Amber Warning Beacons
  const postGeo = new THREE.CylinderGeometry(0.11, 0.12, 1.35, 12);
  const gantryBarGeo = new THREE.BoxGeometry(W - 1.2, 0.18, 0.22);
  const beaconGeo = new THREE.CylinderGeometry(0.22, 0.26, 0.36, 16);
  const floodGeo = new THREE.BoxGeometry(0.75, 0.28, 0.36);
  disposables.push(postGeo, gantryBarGeo, beaconGeo, floodGeo);

  for (const px of [-9.0, 0, 9.0]) {
    const post = new THREE.Mesh(postGeo, steelMat);
    post.position.set(px, H + 0.95, frontZ + 0.35);
    wallGroup.add(post);
  }
  const gantryBar = new THREE.Mesh(gantryBarGeo, steelMat);
  gantryBar.position.set(0, H + 1.55, frontZ + 0.35);
  wallGroup.add(gantryBar);

  for (const bx of [-10.4, 10.4]) {
    const beacon = new THREE.Mesh(beaconGeo, beaconMat);
    beacon.position.set(bx, H + 0.52, frontZ + 0.4);
    wallGroup.add(beacon);
  }
  for (const fx of [-5.5, 0, 5.5]) {
    const flood = new THREE.Mesh(floodGeo, steelMat);
    flood.position.set(fx, H + 1.48, frontZ - 0.02);
    flood.rotation.x = 0.28;
    wallGroup.add(flood);
  }

  // 6. Flanking Angled Concrete Jersey Wing Barriers framing the 100 m test impact zone
  const jerseyShape = new THREE.Shape();
  jerseyShape.moveTo(-0.48, 0);
  jerseyShape.lineTo(0.48, 0);
  jerseyShape.lineTo(0.44, 0.28);
  jerseyShape.lineTo(0.24, 0.58);
  jerseyShape.lineTo(0.18, 1.25);
  jerseyShape.lineTo(-0.18, 1.25);
  jerseyShape.lineTo(-0.24, 0.58);
  jerseyShape.lineTo(-0.44, 0.28);
  jerseyShape.closePath();

  const wingGeo = new THREE.ExtrudeGeometry(jerseyShape, {
    depth: 7.5,
    bevelEnabled: true,
    bevelThickness: 0.04,
    bevelSize: 0.04,
    bevelSegments: 2,
  });
  wingGeo.translate(0, 0, -3.75);
  wingGeo.rotateY(Math.PI / 2);
  disposables.push(wingGeo);

  for (const side of [-1, 1] as const) {
    const wing = new THREE.Mesh(wingGeo, concreteMat);
    wing.position.set(side * (W / 2 + 4.0), 0, frontZ - 1.15);
    wing.rotation.y = side * 0.34;
    wing.castShadow = true;
    wing.receiveShadow = true;
    wallGroup.add(wing);
  }

  // 7. Grounded Contact Shadow Pad along the base of the 100 m barrier
  const wallShadowGeo = new THREE.PlaneGeometry(W + 6, D + 5.5);
  wallShadowGeo.rotateX(-Math.PI / 2);
  const wallShadow = new THREE.Mesh(wallShadowGeo, wallShadowMat);
  wallShadow.position.set(0, 0.008, centerZ + 0.2);
  wallShadow.renderOrder = 1;
  wallGroup.add(wallShadow);
  disposables.push(wallShadowGeo);

  return wallGroup;
}

/**
 * Generates crisp yellow/black diagonal hazard stripe texture for Euro NCAP / IIHS crash barriers.
 */
function createHazardBarrierTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#eab308';
  ctx.fillRect(0, 0, 512, 512);

  ctx.fillStyle = '#18181b';
  const stripeW = 48;
  for (let i = -512; i < 1024; i += stripeW * 2) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i + stripeW, 0);
    ctx.lineTo(i + stripeW - 512, 512);
    ctx.lineTo(i - 512, 512);
    ctx.closePath();
    ctx.fill();
  }

  // Subtle calibration crosshair & Euro NCAP / IIHS border framing
  ctx.strokeStyle = 'rgba(255,255,255,0.22)';
  ctx.lineWidth = 6;
  ctx.strokeRect(10, 10, 492, 492);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Builds the 3 toggleable Euro NCAP / IIHS specialized crash barriers right at wallFrontZ:
 *  - offset40: Euro NCAP 40% Offset Deformable Barrier block (driver side +X from -0.06m to +4.5m)
 *  - small25: IIHS 25% Small Overlap Rigid Barrier with rounded steel corner (from +0.44m to +3.6m)
 *  - pole: Euro NCAP / IIHS rigid 40cm vertical steel pole on bolted baseplate at x = 0
 */
function buildSpecialCrashBarriers(
  textures: ProceduralTextureSet,
  disposables: Array<{ dispose: () => void }>
): {
  offset40Barrier: THREE.Group;
  small25Barrier: THREE.Group;
  poleBarrier: THREE.Group;
  rampObstacle: THREE.Group;
  pillarsObstacle: THREE.Group;
  blocksObstacle: THREE.Group;
  wedgeObstacle: THREE.Group;
  bumpsObstacle: THREE.Group;
  mdbTrolley: THREE.Group;
  mdbHoneycomb: THREE.Mesh;
  mdbWheels: THREE.Mesh[];
} {
  const frontZ = GRID_MAP_SPEC.wallFrontZ;
  const concreteMat = new THREE.MeshStandardMaterial({
    map: textures.wallConcrete,
    roughness: 0.84,
    metalness: 0.05,
  });
  const hazardTex = createHazardBarrierTexture();
  const orangeRailMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#f97316'),
    roughness: 0.42,
    metalness: 0.18,
  });
  disposables.push(concreteMat, orangeRailMat);
  const hazardMat = new THREE.MeshStandardMaterial({
    map: hazardTex,
    roughness: 0.48,
    metalness: 0.14,
  });
  const honeycombMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#9ca3af'),
    roughness: 0.42,
    metalness: 0.72,
  });
  const heavySteelMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#1f2937'),
    roughness: 0.36,
    metalness: 0.82,
  });
  const poleSteelMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#334155'),
    roughness: 0.32,
    metalness: 0.86,
  });
  const yellowBandMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#facc15'),
    roughness: 0.4,
    metalness: 0.12,
  });
  disposables.push(hazardTex, hazardMat, honeycombMat, heavySteelMat, poleSteelMat, yellowBandMat);

  // 1. Euro NCAP 40% Offset Barrier (edge at x = BARRIER_SPEC.offset40EdgeX = -0.06m -> extends +X)
  const offset40Barrier = new THREE.Group();
  offset40Barrier.name = 'Barrier_Offset40';
  offset40Barrier.visible = false;
  {
    const edgeX = BARRIER_SPEC.offset40EdgeX;
    const width = 4.56; // -0.06 to +4.50 m
    const height = 1.48;
    const depth = 1.85;
    const centerX = edgeX + width * 0.5;

    const mainBlockGeo = new THREE.BoxGeometry(width, height, depth);
    const mainBlock = new THREE.Mesh(mainBlockGeo, [
      heavySteelMat,
      hazardMat, // -X inner corner face visible to car!
      heavySteelMat,
      heavySteelMat,
      heavySteelMat,
      hazardMat, // -Z front impact face!
    ]);
    mainBlock.position.set(centerX, height * 0.5, frontZ + depth * 0.5 + 0.18);
    mainBlock.castShadow = true;
    mainBlock.receiveShadow = true;
    offset40Barrier.add(mainBlock);

    // Aluminum honeycomb deformable front face flush at z = frontZ
    const honeyGeo = new THREE.BoxGeometry(width - 0.18, 0.72, 0.18);
    const honeyMesh = new THREE.Mesh(honeyGeo, honeycombMat);
    honeyMesh.position.set(centerX + 0.04, 0.56, frontZ + 0.09);
    honeyMesh.castShadow = true;
    honeyMesh.receiveShadow = true;
    offset40Barrier.add(honeyMesh);

    // Steel backing anchor struts
    const braceGeo = new THREE.BoxGeometry(0.28, 1.32, 2.2);
    for (const bx of [edgeX + 0.45, edgeX + 2.1, edgeX + 3.8]) {
      const brace = new THREE.Mesh(braceGeo, heavySteelMat);
      brace.position.set(bx, 0.66, frontZ + depth + 1.1);
      offset40Barrier.add(brace);
    }
    disposables.push(mainBlockGeo, honeyGeo, braceGeo);
  }

  // 2. IIHS 25% Small Overlap Rigid Barrier (rounded 14cm corner at x = BARRIER_SPEC.small25EdgeX = +0.44m)
  const small25Barrier = new THREE.Group();
  small25Barrier.name = 'Barrier_Small25';
  small25Barrier.visible = false;
  {
    const edgeX = BARRIER_SPEC.small25EdgeX;
    const r = BARRIER_SPEC.cornerRadius;
    const width = 3.2; // +0.44 to +3.64 m
    const height = 1.56;
    const depth = 2.0;

    // Rounded vertical steel corner nose matching exact physics cylinder at (edgeX + r, frontZ + r)
    const cornerGeo = new THREE.CylinderGeometry(r, r, height, 24);
    const cornerMesh = new THREE.Mesh(cornerGeo, yellowBandMat);
    cornerMesh.position.set(edgeX + r, height * 0.5, frontZ + r);
    cornerMesh.castShadow = true;
    cornerMesh.receiveShadow = true;
    small25Barrier.add(cornerMesh);

    // Main rigid block behind the rounded corner (flush with frontZ from x = edgeX + r onward)
    const frontBlockGeo = new THREE.BoxGeometry(width - r, height, depth);
    const frontBlock = new THREE.Mesh(frontBlockGeo, [
      heavySteelMat,
      hazardMat,
      heavySteelMat,
      heavySteelMat,
      heavySteelMat,
      hazardMat,
    ]);
    frontBlock.position.set(edgeX + r + (width - r) * 0.5, height * 0.5, frontZ + depth * 0.5);
    frontBlock.castShadow = true;
    frontBlock.receiveShadow = true;
    small25Barrier.add(frontBlock);

    // Side steel cheek behind corner along x = edgeX
    const sideCheekGeo = new THREE.BoxGeometry(r * 2, height, depth - r);
    const sideCheek = new THREE.Mesh(sideCheekGeo, hazardMat);
    sideCheek.position.set(edgeX + r, height * 0.5, frontZ + r + (depth - r) * 0.5);
    small25Barrier.add(sideCheek);

    // Heavy steel floor anchor plate
    const plateGeo = new THREE.BoxGeometry(width + 0.5, 0.08, depth + 0.6);
    const plate = new THREE.Mesh(plateGeo, heavySteelMat);
    plate.position.set(edgeX + width * 0.5 + 0.1, 0.04, frontZ + depth * 0.5 + 0.2);
    small25Barrier.add(plate);

    disposables.push(cornerGeo, frontBlockGeo, sideCheekGeo, plateGeo);
  }

  // 3. Euro NCAP Rigid Vertical Steel Pole centered at (0, wallFrontZ + poleRadius)
  const poleBarrier = new THREE.Group();
  poleBarrier.name = 'Barrier_Pole';
  poleBarrier.visible = false;
  {
    const poleR = BARRIER_SPEC.poleRadius;
    const poleH = 4.2;
    const poleCenterZ = frontZ + poleR;

    const poleGeo = new THREE.CylinderGeometry(poleR, poleR, poleH, 28);
    const poleMesh = new THREE.Mesh(poleGeo, poleSteelMat);
    poleMesh.position.set(0, poleH * 0.5, poleCenterZ);
    poleMesh.castShadow = true;
    poleMesh.receiveShadow = true;
    poleBarrier.add(poleMesh);

    // High-contrast yellow/black calibration rings on the pole
    const ringGeo = new THREE.CylinderGeometry(poleR + 0.008, poleR + 0.008, 0.24, 28);
    for (const ry of [0.65, 1.35, 2.05]) {
      const ring = new THREE.Mesh(ringGeo, ry === 1.35 ? hazardMat : yellowBandMat);
      ring.position.set(0, ry, poleCenterZ);
      poleBarrier.add(ring);
    }

    // Bolted steel baseplate flush on y = 0
    const baseGeo = new THREE.BoxGeometry(1.15, 0.1, 1.15);
    const baseMesh = new THREE.Mesh(baseGeo, heavySteelMat);
    baseMesh.position.set(0, 0.05, poleCenterZ);
    baseMesh.receiveShadow = true;
    poleBarrier.add(baseMesh);

    disposables.push(poleGeo, ringGeo, baseGeo);
  }

  // 4. BeamNG Corkscrew Barrel-Roll Launch Ramp (exact parametric match to sampleRampHeight!)
  const rampObstacle = new THREE.Group();
  rampObstacle.name = 'Obstacle_BeamNG_Ramp';
  rampObstacle.visible = false;
  {
    const spec = OBSTACLE_SPEC.ramp;
    const zStart = frontZ + spec.zStartOffset;
    const zSegs = 24;
    const xSegs = 8;

    // Build closed top deck + side cheeks + back plate BufferGeometry matching sampleRampHeight(x, z, frontZ)
    const positions: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];

    const gridCols = xSegs + 1;
    const gridRows = zSegs + 1;
    for (let iz = 0; iz <= zSegs; iz++) {
      const tz = iz / zSegs;
      const wz = zStart + tz * spec.length;
      for (let ix = 0; ix <= xSegs; ix++) {
        const tx = ix / xSegs;
        const wx = spec.xMin + tx * (spec.xMax - spec.xMin);
        const wy = Math.max(0.015, sampleRampHeight(wx, wz, frontZ));
        positions.push(wx, wy, wz);
        uvs.push(tx * 2, tz * 4);
      }
    }
    for (let iz = 0; iz < zSegs; iz++) {
      for (let ix = 0; ix < xSegs; ix++) {
        const a = iz * gridCols + ix;
        const b = a + 1;
        const c = a + gridCols;
        const d = c + 1;
        indices.push(a, c, b, b, c, d);
      }
    }
    const deckGeo = new THREE.BufferGeometry();
    deckGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    deckGeo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    deckGeo.setIndex(indices);
    deckGeo.computeVertexNormals();

    const deckMat = new THREE.MeshStandardMaterial({
      map: hazardTex,
      roughness: 0.46,
      metalness: 0.34,
      side: THREE.DoubleSide,
    });
    const deckMesh = new THREE.Mesh(deckGeo, deckMat);
    deckMesh.castShadow = true;
    deckMesh.receiveShadow = true;
    rampObstacle.add(deckMesh);

    // Side structural steel truss walls + rear vertical steel backplate grounding the ramp solidly onto y = 0
    const buildSideWall = (wx: number, flip: boolean) => {
      const sPos: number[] = [];
      const sIdx: number[] = [];
      for (let iz = 0; iz <= zSegs; iz++) {
        const tz = iz / zSegs;
        const wz = zStart + tz * spec.length;
        const wy = Math.max(0.015, sampleRampHeight(wx, wz, frontZ));
        sPos.push(wx, 0, wz, wx, wy, wz);
      }
      for (let iz = 0; iz < zSegs; iz++) {
        const i0 = iz * 2;
        if (!flip) {
          sIdx.push(i0, i0 + 1, i0 + 2, i0 + 2, i0 + 1, i0 + 3);
        } else {
          sIdx.push(i0, i0 + 2, i0 + 1, i0 + 2, i0 + 3, i0 + 1);
        }
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(sPos, 3));
      g.setIndex(sIdx);
      g.computeVertexNormals();
      disposables.push(g);
      return g;
    };

    const sideWallL = new THREE.Mesh(buildSideWall(spec.xMax, true), heavySteelMat);
    sideWallL.castShadow = true;
    sideWallL.receiveShadow = true;
    const sideWallR = new THREE.Mesh(buildSideWall(spec.xMin, false), heavySteelMat);
    sideWallR.castShadow = true;
    sideWallR.receiveShadow = true;
    rampObstacle.add(sideWallL, sideWallR);

    // Rear closing bulkhead at z = zStart + spec.length
    const backPos: number[] = [];
    const backIdx: number[] = [];
    const zBack = zStart + spec.length;
    for (let ix = 0; ix <= xSegs; ix++) {
      const tx = ix / xSegs;
      const wx = spec.xMin + tx * (spec.xMax - spec.xMin);
      const wy = Math.max(0.015, sampleRampHeight(wx, zBack, frontZ));
      backPos.push(wx, 0, zBack, wx, wy, zBack);
    }
    for (let ix = 0; ix < xSegs; ix++) {
      const i0 = ix * 2;
      backIdx.push(i0, i0 + 1, i0 + 2, i0 + 2, i0 + 1, i0 + 3);
    }
    const backGeo = new THREE.BufferGeometry();
    backGeo.setAttribute('position', new THREE.Float32BufferAttribute(backPos, 3));
    backGeo.setIndex(backIdx);
    backGeo.computeVertexNormals();
    const backWall = new THREE.Mesh(backGeo, heavySteelMat);
    backWall.castShadow = true;
    backWall.receiveShadow = true;
    rampObstacle.add(backWall);

    // Heavy bolted steel floor baseplate & orange outer curb rail along the ramp crest
    const rampW = spec.xMax - spec.xMin;
    const rampBaseGeo = new THREE.BoxGeometry(rampW + 0.45, 0.06, spec.length + 0.5);
    const rampBase = new THREE.Mesh(rampBaseGeo, heavySteelMat);
    rampBase.position.set(0.5 * (spec.xMin + spec.xMax), 0.03, zStart + spec.length * 0.5);
    rampBase.receiveShadow = true;
    rampObstacle.add(rampBase);

    const pillarSupportGeo = new THREE.BoxGeometry(0.18, 1.0, 0.18);
    for (const tz of [0.35, 0.68, 0.96]) {
      const wz = zStart + tz * spec.length;
      const hOuter = sampleRampHeight(spec.xMax - 0.1, wz, frontZ);
      if (hOuter > 0.25) {
        const strut = new THREE.Mesh(pillarSupportGeo, orangeRailMat);
        strut.scale.set(1, hOuter, 1);
        strut.position.set(spec.xMax + 0.06, hOuter * 0.5, wz);
        strut.castShadow = true;
        rampObstacle.add(strut);
      }
    }
    disposables.push(deckGeo, deckMat, backGeo, rampBaseGeo, pillarSupportGeo);
  }

  // 5. BeamNG Staggered Concrete Pillars (3 heavy columns matching OBSTACLE_SPEC.pillars!)
  const pillarsObstacle = new THREE.Group();
  pillarsObstacle.name = 'Obstacle_BeamNG_Pillars';
  pillarsObstacle.visible = false;
  {
    const spec = OBSTACLE_SPEC.pillars;
    for (const cyl of spec.cylinders) {
      const pz = frontZ + cyl.zOff;
      const colGeo = new THREE.CylinderGeometry(cyl.r, cyl.r, spec.height, 28);
      const colMesh = new THREE.Mesh(colGeo, concreteMat);
      colMesh.position.set(cyl.x, spec.height * 0.5, pz);
      colMesh.castShadow = true;
      colMesh.receiveShadow = true;
      pillarsObstacle.add(colMesh);

      const collarGeo = new THREE.CylinderGeometry(cyl.r + 0.10, cyl.r + 0.16, 0.24, 24);
      const collar = new THREE.Mesh(collarGeo, heavySteelMat);
      collar.position.set(cyl.x, 0.12, pz);
      collar.receiveShadow = true;
      pillarsObstacle.add(collar);

      const bandGeo = new THREE.CylinderGeometry(cyl.r + 0.012, cyl.r + 0.012, 0.42, 28);
      const bandA = new THREE.Mesh(bandGeo, hazardMat);
      bandA.position.set(cyl.x, 0.95, pz);
      const bandB = new THREE.Mesh(bandGeo, orangeRailMat);
      bandB.position.set(cyl.x, 2.35, pz);
      pillarsObstacle.add(bandA, bandB);

      const capGeo = new THREE.CylinderGeometry(cyl.r + 0.06, cyl.r + 0.06, 0.14, 24);
      const cap = new THREE.Mesh(capGeo, heavySteelMat);
      cap.position.set(cyl.x, spec.height + 0.07, pz);
      pillarsObstacle.add(cap);

      disposables.push(colGeo, collarGeo, bandGeo, capGeo);
    }
  }

  // 6. BeamNG Stepped Beveled Concrete Suspension/Axle-Breaker Blocks (matching OBSTACLE_SPEC.blocks!)
  const blocksObstacle = new THREE.Group();
  blocksObstacle.name = 'Obstacle_BeamNG_Blocks';
  blocksObstacle.visible = false;
  {
    const spec = OBSTACLE_SPEC.blocks;
    for (const blk of spec.items) {
      const zCenter = frontZ + blk.zOff;
      const shape = new THREE.Shape();
      // Profile in (Z_local, Y) where Z_local goes from -halfD (leading front) to +halfD (trailing rear)
      shape.moveTo(-blk.halfD, 0);
      shape.lineTo(blk.halfD, 0);
      shape.lineTo(blk.halfD, blk.height);
      shape.lineTo(-blk.halfD + blk.bevel, blk.height);
      shape.closePath();

      const blockGeo = new THREE.ExtrudeGeometry(shape, {
        depth: blk.halfW * 2,
        bevelEnabled: false,
      });
      blockGeo.translate(0, 0, -blk.halfW);
      // Rotate around Y so shape +X maps to world +Z and extrude depth maps to world X
      blockGeo.rotateY(-Math.PI / 2);

      const blockMesh = new THREE.Mesh(blockGeo, concreteMat);
      blockMesh.position.set(blk.x, 0, zCenter);
      blockMesh.castShadow = true;
      blockMesh.receiveShadow = true;
      blocksObstacle.add(blockMesh);

      // High-visibility yellow/black steel leading strike plate flush with leading bevel!
      const bevelLen = Math.hypot(blk.bevel, blk.height);
      const bevelAngle = Math.atan2(blk.height, blk.bevel);
      const strikeGeo = new THREE.BoxGeometry(blk.halfW * 2 + 0.02, 0.04, bevelLen);
      const strikePlate = new THREE.Mesh(strikeGeo, hazardMat);
      strikePlate.position.set(blk.x, blk.height * 0.5 + 0.015, zCenter - blk.halfD + blk.bevel * 0.5 - 0.01);
      strikePlate.rotation.x = -bevelAngle;
      blocksObstacle.add(strikePlate);

      // Steel anchor curb plate at base
      const plateGeo = new THREE.BoxGeometry(blk.halfW * 2 + 0.36, 0.05, blk.halfD * 2 + 0.36);
      const plate = new THREE.Mesh(plateGeo, heavySteelMat);
      plate.position.set(blk.x, 0.025, zCenter);
      plate.receiveShadow = true;
      blocksObstacle.add(plate);

      disposables.push(blockGeo, strikeGeo, plateGeo);
    }
  }

  // 7. BeamNG Heavy Steel Wedge Plow (matching OBSTACLE_SPEC.wedge!)
  const wedgeObstacle = new THREE.Group();
  wedgeObstacle.name = 'Obstacle_BeamNG_Wedge';
  wedgeObstacle.visible = false;
  {
    const spec = OBSTACLE_SPEC.wedge;
    const zStart = frontZ + spec.zStartOffset;
    const shape = new THREE.Shape();
    // Triangular plow footprint in (X_local, Z_local) extruded vertically by spec.height
    shape.moveTo(0, 0);
    shape.lineTo(spec.halfW, spec.length);
    shape.lineTo(-spec.halfW, spec.length);
    shape.closePath();

    const wedgeGeo = new THREE.ExtrudeGeometry(shape, {
      depth: spec.height,
      bevelEnabled: false,
    });
    // Extrude is along +Z; rotateX(+PI/2) maps shape (x, y) -> (x, 0, y) and extrude depth -> -Y, so rotateX(-PI/2) maps (x, y) -> (x, 0, -y)!
    // Easier & exact: build prism directly by rotating shape so y->+Z, depth->+Y:
    wedgeGeo.rotateX(Math.PI / 2);
    wedgeGeo.translate(0, spec.height, 0);

    const wedgeMesh = new THREE.Mesh(wedgeGeo, heavySteelMat);
    wedgeMesh.position.set(spec.tipX, 0, zStart);
    wedgeMesh.castShadow = true;
    wedgeMesh.receiveShadow = true;
    wedgeObstacle.add(wedgeMesh);

    // Hazard-striped steel cheek bumper strips along both leading angled blades
    const cheekLen = Math.hypot(spec.halfW, spec.length);
    const cheekAngle = Math.atan2(spec.halfW, spec.length);
    const stripGeo = new THREE.BoxGeometry(0.06, 0.42, cheekLen);
    for (const side of [-1, 1] as const) {
      const strip = new THREE.Mesh(stripGeo, hazardMat);
      strip.position.set(
        spec.tipX + side * (spec.halfW * 0.5 + 0.025),
        0.52,
        zStart + spec.length * 0.5
      );
      strip.rotation.y = side * cheekAngle;
      strip.castShadow = true;
      wedgeObstacle.add(strip);
    }

    // Orange high-visibility nose blade & steel floor anchor base
    const nosePostGeo = new THREE.CylinderGeometry(0.08, 0.11, spec.height + 0.12, 16);
    const nosePost = new THREE.Mesh(nosePostGeo, orangeRailMat);
    nosePost.position.set(spec.tipX, (spec.height + 0.12) * 0.5, zStart + 0.04);
    nosePost.castShadow = true;
    wedgeObstacle.add(nosePost);

    const baseGeo = new THREE.BoxGeometry(spec.halfW * 2 + 0.5, 0.06, spec.length + 0.5);
    const base = new THREE.Mesh(baseGeo, heavySteelMat);
    base.position.set(spec.tipX, 0.03, zStart + spec.length * 0.5);
    base.receiveShadow = true;
    wedgeObstacle.add(base);

    disposables.push(wedgeGeo, stripGeo, nosePostGeo, baseGeo);
  }

  // 8. BeamNG Staggered Concrete Axle-Breaker Ridges (matching OBSTACLE_SPEC.bumps!)
  const bumpsObstacle = new THREE.Group();
  bumpsObstacle.name = 'Obstacle_BeamNG_Bumps';
  bumpsObstacle.visible = false;
  {
    const spec = OBSTACLE_SPEC.bumps;
    for (const ridge of spec.ridges) {
      const zCenter = frontZ + ridge.zOff;
      const width = ridge.xMax - ridge.xMin;
      const xCenter = 0.5 * (ridge.xMin + ridge.xMax);

      // Parabolic ridge cross-section matching exact physics formula: y = height * (1 - (dz/halfD)^2)
      const shape = new THREE.Shape();
      const segs = 12;
      shape.moveTo(-ridge.halfD, 0);
      for (let i = 0; i <= segs; i++) {
        const u = -1 + (2 * i) / segs;
        shape.lineTo(u * ridge.halfD, ridge.height * Math.max(0, 1 - u * u));
      }
      shape.lineTo(ridge.halfD, 0);
      shape.closePath();

      const ridgeGeo = new THREE.ExtrudeGeometry(shape, {
        depth: width,
        bevelEnabled: false,
      });
      ridgeGeo.translate(0, 0, -width * 0.5);
      ridgeGeo.rotateY(-Math.PI / 2);

      const ridgeMesh = new THREE.Mesh(ridgeGeo, concreteMat);
      ridgeMesh.position.set(xCenter, 0, zCenter);
      ridgeMesh.castShadow = true;
      ridgeMesh.receiveShadow = true;
      bumpsObstacle.add(ridgeMesh);

      // High-visibility hazard crest stripe across top of each ridge
      const crestGeo = new THREE.BoxGeometry(width + 0.02, 0.035, 0.24);
      const crest = new THREE.Mesh(crestGeo, hazardMat);
      crest.position.set(xCenter, ridge.height - 0.01, zCenter);
      bumpsObstacle.add(crest);

      disposables.push(ridgeGeo, crestGeo);
    }
  }

  // 9. Euro NCAP 1,400 kg AE-MDB Mobile Deformable Barrier Trolley (4 rolling wheels + crushable honeycomb nose!)
  const mdbTrolley = new THREE.Group();
  mdbTrolley.name = 'EuroNCAP_AE_MDB_Trolley';
  mdbTrolley.visible = false;
  let mdbHoneycomb!: THREE.Mesh;
  const mdbWheels: THREE.Mesh[] = [];
  {
    const sledMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#27313e'),
      roughness: 0.42,
      metalness: 0.72,
    });
    const tireMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#14161a'),
      roughness: 0.84,
      metalness: 0.06,
    });
    const rimMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#cbd5e1'),
      roughness: 0.34,
      metalness: 0.78,
    });
    const fiducialRedMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#ef4444'),
      roughness: 0.38,
      metalness: 0.14,
    });
    disposables.push(sledMat, tireMat, rimMat, fiducialRedMat);

    // Main steel test sled frame (shifted slightly +X behind the -X honeycomb block)
    const chassisGeo = new THREE.BoxGeometry(2.35, 0.36, 1.54);
    const chassis = new THREE.Mesh(chassisGeo, sledMat);
    chassis.position.set(0.32, 0.46, 0);
    chassis.castShadow = true;
    chassis.receiveShadow = true;
    mdbTrolley.add(chassis);

    // Upper Euro NCAP yellow/black hazard calibration cowling + steel ballast box
    const cowlGeo = new THREE.BoxGeometry(2.1, 0.44, 1.48);
    const cowl = new THREE.Mesh(cowlGeo, [
      sledMat,
      heavySteelMat,
      hazardMat,
      sledMat,
      hazardMat,
      hazardMat,
    ]);
    cowl.position.set(0.42, 0.84, 0);
    cowl.castShadow = true;
    cowl.receiveShadow = true;
    mdbTrolley.add(cowl);

    // Rear calibration mast & high-speed camera fiducial beacons
    const mastGeo = new THREE.BoxGeometry(0.14, 0.55, 1.38);
    const mast = new THREE.Mesh(mastGeo, orangeRailMat);
    mast.position.set(1.36, 1.24, 0);
    mast.castShadow = true;
    mdbTrolley.add(mast);

    const markerGeo = new THREE.CylinderGeometry(0.09, 0.09, 0.04, 16);
    markerGeo.rotateX(Math.PI / 2);
    for (const sz of [-0.75, 0.75]) {
      const mk = new THREE.Mesh(markerGeo, fiducialRedMat);
      mk.position.set(0.42, 0.88, sz);
      mdbTrolley.add(mk);
    }

    // Backing steel mounting plate directly behind the deformable aluminum honeycomb face
    const mountPlateGeo = new THREE.BoxGeometry(0.12, 0.76, 1.66);
    const mountPlate = new THREE.Mesh(mountPlateGeo, heavySteelMat);
    mountPlate.position.set(-0.92, 0.62, 0);
    mountPlate.castShadow = true;
    mdbTrolley.add(mountPlate);

    // Crushable Multi-Cell Aluminum Honeycomb Deformable Block on the -X strike face
    // Pivoted cleanly at its rear mounting face (x = -0.98) so scaling X compresses the nose naturally!
    const honeyDepth = 0.56;
    const honeyGeo = new THREE.BoxGeometry(honeyDepth, 0.62, 1.66);
    honeyGeo.translate(-honeyDepth * 0.5, 0, 0);
    mdbHoneycomb = new THREE.Mesh(honeyGeo, honeycombMat);
    mdbHoneycomb.position.set(-0.96, 0.58, 0);
    mdbHoneycomb.castShadow = true;
    mdbHoneycomb.receiveShadow = true;
    mdbTrolley.add(mdbHoneycomb);

    // 4 heavy rolling rubber tires + metallic hubs (radius = 0.34 m)
    const wheelGeo = new THREE.CylinderGeometry(0.34, 0.34, 0.24, 22);
    wheelGeo.rotateX(Math.PI / 2);
    const hubGeo = new THREE.CylinderGeometry(0.16, 0.16, 0.255, 14);
    hubGeo.rotateX(Math.PI / 2);
    for (const [wx, wz] of [
      [-0.58, 0.82],
      [-0.58, -0.82],
      [1.06, 0.82],
      [1.06, -0.82],
    ] as Array<[number, number]>) {
      const wheel = new THREE.Mesh(wheelGeo, tireMat);
      wheel.position.set(wx, 0.34, wz);
      wheel.castShadow = true;
      const hub = new THREE.Mesh(hubGeo, rimMat);
      wheel.add(hub);
      mdbTrolley.add(wheel);
      mdbWheels.push(wheel);
    }

    disposables.push(
      chassisGeo,
      cowlGeo,
      mastGeo,
      markerGeo,
      mountPlateGeo,
      honeyGeo,
      wheelGeo,
      hubGeo
    );
  }

  return {
    offset40Barrier,
    small25Barrier,
    poleBarrier,
    rampObstacle,
    pillarsObstacle,
    blocksObstacle,
    wedgeObstacle,
    bumpsObstacle,
    mdbTrolley,
    mdbHoneycomb,
    mdbWheels,
  };
}

export function buildAutomotiveStudio(
  scene: THREE.Scene,
  textures: ProceduralTextureSet,
  isSoftwareGl: boolean,
  maxAnisotropy = 8
): StudioRig {
  const group = new THREE.Group();
  group.name = 'BMW_GridMap_ProvingGround';
  scene.add(group);

  const disposables: Array<{ dispose: () => void }> = [];

  // 1. Expansive 600m x 600m Proving-Ground Grid Map Floor (exact 10m major / 1m minor squares!)
  const floorMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#ffffff'),
    map: textures.gridMapLight,
    bumpMap: textures.floorGrainBump,
    bumpScale: 0.0025,
    roughness: 0.68,
    metalness: 0.04,
    envMapIntensity: 0.45,
  });

  const floorGeo = new THREE.PlaneGeometry(GRID_MAP_SPEC.floorSize, GRID_MAP_SPEC.floorSize);
  floorGeo.rotateX(-Math.PI / 2);
  const floorMesh = new THREE.Mesh(floorGeo, floorMat);
  floorMesh.position.set(0, 0, 50); // Centered around the 100m test corridor so 250m+ extends behind AND past the wall!
  floorMesh.receiveShadow = true;
  group.add(floorMesh);
  disposables.push(floorGeo, floorMat);

  // 2. Crisp 100m Proving-Ground Test Lane Leading Straight from Car Nose (+2.397m) to Wall (+102.397m)
  const laneLength = GRID_MAP_SPEC.wallClearDistanceM + 14; // -11.6m to +102.4m
  const laneCenterZ = GRID_MAP_SPEC.wallFrontZ - laneLength / 2;

  const laneLineMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#f97316'),
    roughness: 0.55,
    metalness: 0.05,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  const centerDashMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#334155'),
    roughness: 0.6,
    metalness: 0.05,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  disposables.push(laneLineMat, centerDashMat);

  // Left & Right continuous orange corridor edge stripes (x = +/-3.2 m)
  const edgeStripeGeo = new THREE.PlaneGeometry(0.14, laneLength);
  edgeStripeGeo.rotateX(-Math.PI / 2);
  disposables.push(edgeStripeGeo);
  for (const side of [-1, 1] as const) {
    const stripe = new THREE.Mesh(edgeStripeGeo, laneLineMat);
    stripe.position.set(side * GRID_MAP_SPEC.laneHalfWidth, 0.014, laneCenterZ);
    group.add(stripe);
  }

  // Crisp Start-Line Transverse Bar at 0 m directly in front of BMW nose (z = +2.40 m)
  const startBarGeo = new THREE.PlaneGeometry(GRID_MAP_SPEC.laneHalfWidth * 2, 0.22);
  startBarGeo.rotateX(-Math.PI / 2);
  const startBar = new THREE.Mesh(startBarGeo, laneLineMat);
  startBar.position.set(0, 0.015, BMW_DIMS.halfLength + 0.12);
  group.add(startBar);
  disposables.push(startBarGeo);

  // Instanced dashed centerline leading cleanly from car nose to the 100 m wall
  const dashGeo = new THREE.PlaneGeometry(0.10, 2.2);
  dashGeo.rotateX(-Math.PI / 2);
  const dashCount = 19;
  const dashInst = new THREE.InstancedMesh(dashGeo, centerDashMat, dashCount);
  const dummy = new THREE.Object3D();
  for (let i = 0; i < dashCount; i++) {
    const zPos = BMW_DIMS.halfLength + 4.5 + i * 5.0;
    dummy.position.set(0, 0.014, zPos);
    dummy.rotation.set(0, 0, 0);
    dummy.updateMatrix();
    dashInst.setMatrixAt(i, dummy.matrix);
  }
  dashInst.instanceMatrix.needsUpdate = true;
  dashInst.computeBoundingSphere();
  group.add(dashInst);
  disposables.push(dashGeo);

  // Painted Ground Distance Stencils every 20 m (20m, 40m, 60m, 80m) along the 100 m runway
  const laneMarkerGeo = new THREE.PlaneGeometry(3.2, 1.6);
  laneMarkerGeo.rotateX(-Math.PI / 2);
  disposables.push(laneMarkerGeo);

  const laneMarkerMats: Array<{
    mat: THREE.MeshBasicMaterial;
    lightTex: THREE.CanvasTexture;
    darkTex: THREE.CanvasTexture;
  }> = [];

  for (const distM of [20, 40, 60, 80]) {
    const lightTex = createLaneMarkerTexture(`${distM}m`, maxAnisotropy, true);
    const darkTex = createLaneMarkerTexture(`${distM}m`, maxAnisotropy, false);
    const mat = new THREE.MeshBasicMaterial({
      map: lightTex,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    const marker = new THREE.Mesh(laneMarkerGeo, mat);
    // Rotate 180 deg around Y so text reads right-side-up when looking from car toward the +Z wall!
    marker.rotation.y = Math.PI;
    marker.position.set(0, 0.018, BMW_DIMS.halfLength + distM);
    marker.renderOrder = 2;
    group.add(marker);
    laneMarkerMats.push({ mat, lightTex, darkTex });
    disposables.push(lightTex, darkTex, mat);
  }

  // Roadside Calibration Distance Marker Boards (25m, 50m, 75m, 100m) along both sides of the corridor
  const postMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#27303d'),
    roughness: 0.42,
    metalness: 0.72,
  });
  const basePlateGeo = new THREE.BoxGeometry(0.45, 0.06, 0.45);
  const signPostGeo = new THREE.CylinderGeometry(0.045, 0.05, 1.55, 10);
  const signBoardGeo = new THREE.BoxGeometry(1.35, 0.68, 0.07);
  disposables.push(postMat, basePlateGeo, signPostGeo, signBoardGeo);

  for (const distM of [25, 50, 75, 100]) {
    const signTex = createDistanceBoardTexture(`${distM}m`, maxAnisotropy);
    const signFaceMat = new THREE.MeshStandardMaterial({
      map: signTex,
      roughness: 0.45,
      metalness: 0.08,
    });
    disposables.push(signTex, signFaceMat);

    const zPos = Math.min(GRID_MAP_SPEC.wallFrontZ - 1.2, BMW_DIMS.halfLength + distM);
    const pylonX = distM === 100 ? 11.4 : 5.6;
    for (const side of [-1, 1] as const) {
      const pylon = new THREE.Group();
      pylon.position.set(side * pylonX, 0, zPos);

      const basePlate = new THREE.Mesh(basePlateGeo, postMat);
      basePlate.position.y = 0.03;
      pylon.add(basePlate);

      const post = new THREE.Mesh(signPostGeo, postMat);
      post.position.y = 0.80;
      pylon.add(post);

      // Face index 5 (-Z) looks back toward the car!
      const board = new THREE.Mesh(signBoardGeo, [
        postMat,
        postMat,
        postMat,
        postMat,
        signFaceMat,
        signFaceMat,
      ]);
      board.position.y = 1.48;
      pylon.add(board);

      group.add(pylon);
    }
  }

  // 3. Composite Architectural 100 m Impact & Calibration Wall + Euro NCAP/IIHS Specialized Barriers!
  const impactWall = buildImpactWallAt100m(textures, disposables);
  group.add(impactWall);

  const {
    offset40Barrier,
    small25Barrier,
    poleBarrier,
    rampObstacle,
    pillarsObstacle,
    blocksObstacle,
    wedgeObstacle,
    bumpsObstacle,
    mdbTrolley,
    mdbHoneycomb,
    mdbWheels,
  } = buildSpecialCrashBarriers(textures, disposables);
  group.add(offset40Barrier);
  group.add(small25Barrier);
  group.add(poleBarrier);
  group.add(rampObstacle);
  group.add(pillarsObstacle);
  group.add(blocksObstacle);
  group.add(wedgeObstacle);
  group.add(bumpsObstacle);
  group.add(mdbTrolley);

  // 4. Soft Grounded Radial Contact Shadow beneath chassis + per-wheel tire contact patches (tracks car!)
  const carShadowGroup = new THREE.Group();
  carShadowGroup.name = 'BMW_Contact_Shadow_Group';
  group.add(carShadowGroup);

  const mainShadowMat = new THREE.MeshBasicMaterial({
    map: textures.contactShadow,
    transparent: true,
    opacity: 0.62,
    depthWrite: false,
  });
  const mainShadowGeo = new THREE.PlaneGeometry(2.55, 5.25);
  mainShadowGeo.rotateX(-Math.PI / 2);
  const mainShadow = new THREE.Mesh(mainShadowGeo, mainShadowMat);
  mainShadow.position.set(0, 0.008, 0.0);
  mainShadow.renderOrder = 2;
  carShadowGroup.add(mainShadow);
  disposables.push(mainShadowGeo, mainShadowMat);

  const wheelShadowMat = new THREE.MeshBasicMaterial({
    map: textures.wheelShadow,
    transparent: true,
    opacity: 0.72,
    depthWrite: false,
  });
  const wheelShadowGeo = new THREE.PlaneGeometry(0.52, 0.86);
  wheelShadowGeo.rotateX(-Math.PI / 2);
  const wheelCoords: Array<[number, number]> = [
    [BMW_DIMS.frontTrackHalf, BMW_DIMS.frontAxleZ],
    [-BMW_DIMS.frontTrackHalf, BMW_DIMS.frontAxleZ],
    [BMW_DIMS.rearTrackHalf, BMW_DIMS.rearAxleZ],
    [-BMW_DIMS.rearTrackHalf, BMW_DIMS.rearAxleZ],
  ];
  for (const [wx, wz] of wheelCoords) {
    const ws = new THREE.Mesh(wheelShadowGeo, wheelShadowMat);
    ws.position.set(wx, 0.010, wz);
    ws.renderOrder = 2;
    carShadowGroup.add(ws);
  }
  disposables.push(wheelShadowGeo, wheelShadowMat);

  // Second BMW Contact Shadow (for Dual-BMW Car-to-Car crashes!)
  const secondCarShadowGroup = new THREE.Group();
  secondCarShadowGroup.name = 'BMW_Second_Contact_Shadow_Group';
  secondCarShadowGroup.visible = false;
  group.add(secondCarShadowGroup);
  const secondMainShadowMat = mainShadowMat.clone();
  const secondWheelShadowMat = wheelShadowMat.clone();
  disposables.push(secondMainShadowMat, secondWheelShadowMat);
  const secondMainShadow = new THREE.Mesh(mainShadowGeo, secondMainShadowMat);
  secondMainShadow.position.set(0, 0.008, 0.0);
  secondMainShadow.renderOrder = 2;
  secondCarShadowGroup.add(secondMainShadow);
  for (const [wx, wz] of wheelCoords) {
    const ws = new THREE.Mesh(wheelShadowGeo, secondWheelShadowMat);
    ws.position.set(wx, 0.010, wz);
    ws.renderOrder = 2;
    secondCarShadowGroup.add(ws);
  }

  let baseMainShadowOpacity = 0.56;
  let baseWheelShadowOpacity = 0.68;

  // 5. Seamless Procedural Atmospheric Sky Dome (soft natural horizon gradient + solar glow, zero map layout change!)
  const skyGeo = new THREE.SphereGeometry(480, 32, 20);
  const skyUniforms = {
    uZenith: { value: new THREE.Color('#6fa3dc') },
    uHorizon: { value: new THREE.Color('#d8e4f0') },
    uGround: { value: new THREE.Color('#bcc7d4') },
    uSunColor: { value: new THREE.Color('#fff5df') },
    uSunStrength: { value: 0.55 },
  };
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: skyUniforms,
    vertexShader: `
      varying vec3 vWorldDir;
      void main() {
        vWorldDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 uZenith;
      uniform vec3 uHorizon;
      uniform vec3 uGround;
      uniform vec3 uSunColor;
      uniform float uSunStrength;
      varying vec3 vWorldDir;
      void main() {
        vec3 d = normalize(vWorldDir);
        float y = d.y;
        vec3 col;
        if (y >= 0.0) {
          float t = pow(clamp(y, 0.0, 1.0), 0.58);
          col = mix(uHorizon, uZenith, t);
        } else {
          float t = clamp(-y * 5.0, 0.0, 1.0);
          col = mix(uHorizon, uGround, t);
        }
        vec3 sunDir = normalize(vec3(0.48, 0.64, -0.52));
        float sDot = max(0.0, dot(d, sunDir));
        col += uSunColor * (pow(sDot, 160.0) * 1.15 + pow(sDot, 14.0) * 0.24) * uSunStrength;
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  const skyDome = new THREE.Mesh(skyGeo, skyMat);
  skyDome.position.set(0, 0, 50);
  skyDome.frustumCulled = false;
  skyDome.renderOrder = -10;
  group.add(skyDome);
  disposables.push(skyGeo, skyMat);

  // 6. Calibrated Dynamic Car-Tracking Proving-Ground Lighting & 2048x2048 Real-Time Shadow Rig!
  const keyLightOffset = new THREE.Vector3(12.5, 21.5, -10.5);
  const keyLight = new THREE.DirectionalLight('#fff6e8', 2.55);
  keyLight.position.copy(keyLightOffset);
  keyLight.target.position.set(0, 0.5, 0);
  keyLight.castShadow = !isSoftwareGl;
  keyLight.shadow.mapSize.set(2048, 2048);
  keyLight.shadow.camera.near = 2;
  keyLight.shadow.camera.far = 65;
  keyLight.shadow.camera.left = -9.5;
  keyLight.shadow.camera.right = 9.5;
  keyLight.shadow.camera.top = 9.5;
  keyLight.shadow.camera.bottom = -9.5;
  keyLight.shadow.bias = -0.00035;
  keyLight.shadow.normalBias = 0.018;
  scene.add(keyLight);
  scene.add(keyLight.target);

  const hemiLight = new THREE.HemisphereLight('#d8eaff', '#6c7785', 1.05);
  hemiLight.position.set(0, 30, 0);
  scene.add(hemiLight);

  const rimLight = new THREE.DirectionalLight('#e2eeff', 1.15);
  rimLight.position.set(-14, 12, 22);
  scene.add(rimLight);

  const fillLight = new THREE.DirectionalLight('#d4e4f7', 0.82);
  fillLight.position.set(-9, 4.5, 9);
  scene.add(fillLight);

  const rearDiffuserFill = new THREE.DirectionalLight('#dce6f2', 0.28);
  rearDiffuserFill.position.set(0.4, 2.2, -11.5);
  scene.add(rearDiffuserFill);

  const rectLights: THREE.RectAreaLight[] = [];
  if (!isSoftwareGl) {
    RectAreaLightUniformsLib.init();
    const flankSoftboxL = new THREE.RectAreaLight('#f0f6ff', 0.55, 6.2, 1.3);
    flankSoftboxL.position.set(4.8, 2.3, 0.4);
    flankSoftboxL.lookAt(0, 0.68, 0);
    scene.add(flankSoftboxL);
    rectLights.push(flankSoftboxL);

    const flankSoftboxR = new THREE.RectAreaLight('#e2efff', 0.45, 6.2, 1.3);
    flankSoftboxR.position.set(-4.8, 2.3, -0.4);
    flankSoftboxR.lookAt(0, 0.68, 0);
    scene.add(flankSoftboxR);
    rectLights.push(flankSoftboxR);
  }

  return {
    group,
    applyTheme(theme: StudioTheme, targetScene: THREE.Scene, renderer: THREE.WebGLRenderer) {
      targetScene.background = new THREE.Color(theme.bgHex);
      // Long-range atmospheric horizon haze starting well past the 100m wall (165m -> 430m)
      targetScene.fog = new THREE.Fog(theme.fogHex, 165, 430);

      if (theme.id === 'daylight') {
        skyUniforms.uZenith.value.set('#4f80b8');
        skyUniforms.uHorizon.value.set('#b2c3d6');
        skyUniforms.uGround.value.set('#9aa8b8');
        skyUniforms.uSunColor.value.set('#fff1d6');
        skyUniforms.uSunStrength.value = 0.24;
      } else if (theme.id === 'dark') {
        skyUniforms.uZenith.value.set('#0b1019');
        skyUniforms.uHorizon.value.set('#182232');
        skyUniforms.uGround.value.set('#0b0e14');
        skyUniforms.uSunColor.value.set('#d8e6f8');
        skyUniforms.uSunStrength.value = 0.14;
      } else {
        skyUniforms.uZenith.value.set('#03060f');
        skyUniforms.uHorizon.value.set('#0c1830');
        skyUniforms.uGround.value.set('#050811');
        skyUniforms.uSunColor.value.set('#80b4ff');
        skyUniforms.uSunStrength.value = 0.22;
      }

      floorMat.map = theme.isLightUI ? textures.gridMapLight : textures.gridMapDark;
      floorMat.color.set(theme.floorHex);
      floorMat.roughness = theme.floorRoughness;
      floorMat.metalness = theme.floorMetalness;
      floorMat.needsUpdate = true;

      centerDashMat.color.set(theme.isLightUI ? '#334155' : '#94a3b8');
      for (const item of laneMarkerMats) {
        item.mat.map = theme.isLightUI ? item.lightTex : item.darkTex;
        item.mat.needsUpdate = true;
      }

      baseMainShadowOpacity = theme.isLightUI ? 0.64 : 0.88;
      baseWheelShadowOpacity = theme.isLightUI ? 0.76 : 0.92;
      mainShadowMat.opacity = baseMainShadowOpacity;
      wheelShadowMat.opacity = baseWheelShadowOpacity;

      keyLight.color.set(theme.keyColor);
      keyLight.intensity = theme.keyIntensity;

      hemiLight.color.set(theme.hemiSky);
      hemiLight.groundColor.set(theme.hemiGround);
      hemiLight.intensity = theme.hemiIntensity;

      rimLight.color.set(theme.rimColor);
      rimLight.intensity = theme.rimIntensity;

      fillLight.color.set(theme.fillColor);
      fillLight.intensity = theme.fillIntensity;

      for (const rl of rectLights) {
        rl.color.set(theme.keyColor);
      }

      targetScene.environmentIntensity = theme.envIntensity;
      renderer.toneMappingExposure = theme.exposure;
    },
    setImpactType(type: ImpactType) {
      offset40Barrier.visible = type === 'offset40';
      small25Barrier.visible = type === 'small25';
      poleBarrier.visible = type === 'pole' || type === 'side-pole';
      rampObstacle.visible = type === 'ramp';
      pillarsObstacle.visible = type === 'pillars';
      blocksObstacle.visible = type === 'blocks';
      wedgeObstacle.visible = type === 'wedge';
      bumpsObstacle.visible = type === 'bumps';
      mdbTrolley.visible = type === 'side-mdb';
      if (type === 'side-mdb') {
        mdbTrolley.position.set(7.8, 0, 50.1);
        mdbHoneycomb.scale.set(1, 1, 1);
      }
      if (type === 'full') {
        impactWall.position.z = 0;
      } else if (type === 'pole' || type === 'side-pole') {
        impactWall.position.z = 5.0;
      } else if (type === 'ramp') {
        impactWall.position.z = OBSTACLE_SPEC.ramp.backstopOffset;
      } else if (type === 'pillars') {
        impactWall.position.z = OBSTACLE_SPEC.pillars.backstopOffset;
      } else if (type === 'blocks') {
        impactWall.position.z = OBSTACLE_SPEC.blocks.backstopOffset;
      } else if (type === 'wedge') {
        impactWall.position.z = OBSTACLE_SPEC.wedge.backstopOffset;
      } else if (type === 'bumps') {
        impactWall.position.z = OBSTACLE_SPEC.bumps.backstopOffset;
      } else {
        impactWall.position.z = 4.5;
      }
    },
    updateFloorRotation(_deltaAngle: number) {
      // Static proving-ground Grid Map floor (wheels still spin cleanly in place)
    },
    updateCarShadow(
      x: number,
      z: number,
      crushScaleZ: number,
      liftRatio: number,
      yawRad = 0
    ) {
      carShadowGroup.position.set(x, 0, z);
      carShadowGroup.rotation.y = yawRad;
      const spread = 1 + Math.min(0.45, liftRatio * 0.22);
      carShadowGroup.scale.set(spread, 1, Math.max(0.64, Math.min(1.25, crushScaleZ * spread)));
      const fade = Math.max(0.12, 1 - liftRatio * 0.78);
      mainShadowMat.opacity = baseMainShadowOpacity * fade;
      wheelShadowMat.opacity = baseWheelShadowOpacity * fade;

      // Dynamically follow the car down the entire 100 m track so real-time 2048px shadows & softbox reflections
      // stay razor-sharp at BOTH start (z=0m) and impact wall (z=100m)!
      keyLight.target.position.set(x, 0.5, z);
      keyLight.position.set(x + keyLightOffset.x, keyLightOffset.y, z + keyLightOffset.z);
      keyLight.target.updateMatrixWorld();

      if (rectLights.length >= 2) {
        rectLights[0].position.set(x + 4.8, 2.3, z + 0.4);
        rectLights[0].lookAt(x, 0.68, z);
        rectLights[1].position.set(x - 4.8, 2.3, z - 0.4);
        rectLights[1].lookAt(x, 0.68, z);
      }
    },
    updateSecondCarShadow(
      visible: boolean,
      x: number,
      z: number,
      crushScaleZ: number,
      liftRatio: number,
      yawRad = 0
    ) {
      secondCarShadowGroup.visible = visible;
      if (!visible) return;
      secondCarShadowGroup.position.set(x, 0, z);
      secondCarShadowGroup.rotation.y = yawRad;
      const spread = 1 + Math.min(0.45, liftRatio * 0.22);
      secondCarShadowGroup.scale.set(spread, 1, Math.max(0.64, Math.min(1.25, crushScaleZ * spread)));
      const fade = Math.max(0.12, 1 - liftRatio * 0.78);
      secondMainShadowMat.opacity = baseMainShadowOpacity * fade;
      secondWheelShadowMat.opacity = baseWheelShadowOpacity * fade;
    },
    updateMdbTrolley(mdb: MdbTrolleyState | null) {
      if (!mdb || !mdb.active) {
        return;
      }
      mdbTrolley.visible = true;
      mdbTrolley.position.set(mdb.x, 0, mdb.z);
      // Visually compress the front aluminum honeycomb block in sync with 1000 Hz impact crush!
      const crushScale = Math.max(0.24, 1 - mdb.crushM / 0.54);
      mdbHoneycomb.scale.set(crushScale, 1 + (1 - crushScale) * 0.08, 1 + (1 - crushScale) * 0.05);
      for (let i = 0; i < mdbWheels.length; i++) {
        mdbWheels[i].rotation.z = mdb.wheelSpinRad;
      }
    },
    dispose() {
      for (const d of disposables) {
        d.dispose();
      }
    },
  };
}
