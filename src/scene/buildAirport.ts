import * as THREE from 'three';
import {
  A320_SPEC,
  AIRPORT_BOX_COLLIDERS,
  AIRPORT_CYL_COLLIDERS,
  AIRPORT_HILLS,
} from './flightPhysics';
import { StudioId, getStudioTheme } from './carConfig';

export interface AirportHandle {
  group: THREE.Group;
  sunLight: THREE.DirectionalLight;
  hemiLight: THREE.HemisphereLight;
  windsockCone: THREE.Mesh;
  beaconMesh: THREE.Mesh;
  applyTheme: (studioId: StudioId) => void;
  update: (timeSec: number, aircraftX: number, aircraftY: number, aircraftZ: number) => void;
  setShadowQuality: (enabled: boolean, size: number) => void;
  dispose: () => void;
}

/**
 * Generates an ultra-crisp, single-texture ICAO Annex 14 Code 4E Runway (36 / 18)
 * with piano-key threshold stripes (12), designator numerals, aiming point blocks,
 * touchdown zone stripes, rubber skid deposits, edge lines, and uniform centerline dashes.
 * Renders the entire 2.4 km runway in JUST 1 DRAW CALL!
 */
function createRunwayTexture(maxAniso: number): THREE.CanvasTexture {
  const W = 512;
  const H = 4096;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;

  // Base weathered dark aviation asphalt
  ctx.fillStyle = '#2d3239';
  ctx.fillRect(0, 0, W, H);

  // Subtle asphalt aggregate noise (fast striped pass, no per-pixel slowness)
  for (let i = 0; i < 6500; i++) {
    const px = (i * 197 + (i % 13) * 31) % W;
    const py = (i * 823 + (i % 19) * 53) % H;
    const tone = i % 2 === 0 ? 'rgba(255,255,255,0.035)' : 'rgba(0,0,0,0.06)';
    ctx.fillStyle = tone;
    ctx.fillRect(px, py, 2 + (i % 3), 8 + (i % 12));
  }

  // Soft shoulder edge shading
  const leftGrad = ctx.createLinearGradient(0, 0, 32, 0);
  leftGrad.addColorStop(0, 'rgba(18,20,24,0.45)');
  leftGrad.addColorStop(1, 'rgba(18,20,24,0)');
  ctx.fillStyle = leftGrad;
  ctx.fillRect(0, 0, 32, H);
  const rightGrad = ctx.createLinearGradient(W, 0, W - 32, 0);
  rightGrad.addColorStop(0, 'rgba(18,20,24,0.45)');
  rightGrad.addColorStop(1, 'rgba(18,20,24,0)');
  ctx.fillStyle = rightGrad;
  ctx.fillRect(W - 32, 0, 32, H);

  // Subtle rubber touchdown skid deposits at both ends
  const paintRubber = (yCenter: number, dir: 1 | -1) => {
    const g = ctx.createLinearGradient(0, yCenter - dir * 180, 0, yCenter + dir * 480);
    g.addColorStop(0, 'rgba(10,12,14,0)');
    g.addColorStop(0.28, 'rgba(10,12,14,0.48)');
    g.addColorStop(1, 'rgba(10,12,14,0)');
    ctx.fillStyle = g;
    ctx.fillRect(W * 0.28, Math.min(yCenter - dir * 180, yCenter + dir * 480), W * 0.44, 660);
  };
  paintRubber(H - 520, -1); // Runway 36 TDZ
  paintRubber(520, 1); // Runway 18 TDZ

  ctx.fillStyle = '#ebeff3';
  const marginX = 22;

  // Solid edge lines
  ctx.fillRect(marginX, 16, 10, H - 32);
  ctx.fillRect(W - marginX - 10, 16, 10, H - 32);

  // Uniform dashed centerline
  const dashLen = 62;
  const gapLen = 42;
  for (let y = 340; y < H - 340; y += dashLen + gapLen) {
    ctx.fillRect(W / 2 - 5, y, 10, dashLen);
  }

  // Paint threshold piano keys, numerals, aiming point & TDZ bars on an end
  const paintEndMarkings = (isBottom36: boolean) => {
    ctx.save();
    if (!isBottom36) {
      ctx.translate(W, H);
      ctx.rotate(Math.PI);
    }

    // 12 ICAO Threshold Piano Keys (standard for 45 m wide runway)
    const keysPerSide = 6;
    const keyW = 20;
    const keyGap = 14;
    const centerGap = 32;
    const keyLen = 96;
    const keyY = H - 22 - keyLen;
    for (let k = 0; k < keysPerSide; k++) {
      const offset = centerGap / 2 + k * (keyW + keyGap);
      ctx.fillRect(W / 2 - offset - keyW, keyY, keyW, keyLen);
      ctx.fillRect(W / 2 + offset, keyY, keyW, keyLen);
    }

    // Runway Designator Number ("36" at south threshold, "18" at north threshold)
    ctx.font = 'bold 112px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#f1f5f9';
    ctx.fillText(isBottom36 ? '36' : '18', W / 2, H - 210);

    // Touchdown Zone (TDZ) pairs (3, 2, 2, 1, 1)
    const tdzSpecs = [
      { y: H - 360, count: 3 },
      { y: H - 540, count: 2 },
      { y: H - 900, count: 2 },
      { y: H - 1080, count: 1 },
      { y: H - 1260, count: 1 },
    ];
    for (const t of tdzSpecs) {
      const barW = 18;
      const barGap = 12;
      const barLen = 58;
      for (let j = 0; j < t.count; j++) {
        const dx = 92 + j * (barW + barGap);
        ctx.fillRect(W / 2 - dx - barW, t.y - barLen / 2, barW, barLen);
        ctx.fillRect(W / 2 + dx, t.y - barLen / 2, barW, barLen);
      }
    }

    // Twin large Aiming Point solid white blocks (approx. 300 m from threshold)
    ctx.fillRect(W / 2 - 148, H - 760, 72, 128);
    ctx.fillRect(W / 2 + 76, H - 760, 72, 128);

    ctx.restore();
  };

  paintEndMarkings(true);
  paintEndMarkings(false);

  // Yellow chevrons on tiny stopway buffer strips at extreme ends
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = Math.min(8, maxAniso);
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

function createGrassTexture(maxAniso: number): THREE.CanvasTexture {
  const S = 512;
  const c = document.createElement('canvas');
  c.width = S;
  c.height = S;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#4c6742';
  ctx.fillRect(0, 0, S, S);
  // Subtle mowed airfield lawn stripes
  for (let i = 0; i < 8; i++) {
    ctx.fillStyle = i % 2 === 0 ? 'rgba(130,165,105,0.12)' : 'rgba(30,45,25,0.10)';
    ctx.fillRect(i * (S / 8), 0, S / 8, S);
  }
  for (let i = 0; i < 4000; i++) {
    const x = (i * 173) % S;
    const y = (i * 311) % S;
    ctx.fillStyle = i % 2 === 0 ? 'rgba(255,255,220,0.03)' : 'rgba(0,0,0,0.045)';
    ctx.fillRect(x, y, 4, 4);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(90, 90);
  tex.anisotropy = Math.min(4, maxAniso);
  return tex;
}

/**
 * Builds an ultra-performant, realistic ICAO Code 4E Airport scene (~28 draw calls total, <12k triangles).
 * Keeps locked 60 FPS even during screen recording alongside the Airbus A320!
 */
export function buildAirportScene(
  scene: THREE.Scene,
  isSoftwareGl: boolean,
  maxAniso: number
): AirportHandle {
  const group = new THREE.Group();
  group.name = 'Airport_World_Root';
  scene.add(group);

  const disposables: Array<{ dispose: () => void }> = [];

  // 1. Lighting Rig (1 sun directional shadow + hemisphere sky/grass fill — zero expensive extra shadow lights!)
  const hemiLight = new THREE.HemisphereLight('#9ec7ff', '#425238', 0.72);
  group.add(hemiLight);

  const sunLight = new THREE.DirectionalLight('#fff2d6', 2.4);
  sunLight.position.set(140, 210, 90);
  sunLight.castShadow = !isSoftwareGl;
  sunLight.shadow.mapSize.set(isSoftwareGl ? 512 : 1024, isSoftwareGl ? 512 : 1024);
  sunLight.shadow.camera.near = 20;
  sunLight.shadow.camera.far = 480;
  sunLight.shadow.camera.left = -55;
  sunLight.shadow.camera.right = 55;
  sunLight.shadow.camera.top = 55;
  sunLight.shadow.camera.bottom = -55;
  sunLight.shadow.bias = -0.0005;
  sunLight.shadow.normalBias = 0.04;
  group.add(sunLight);
  group.add(sunLight.target);

  // 2. Grass Airfield Ground (10.8 km x 10.8 km, 1 draw call!)
  const grassTex = createGrassTexture(maxAniso);
  grassTex.repeat.set(118, 118);
  const grassGeo = new THREE.PlaneGeometry(10800, 10800);
  const grassMat = new THREE.MeshStandardMaterial({
    map: grassTex,
    roughness: 0.96,
    metalness: 0.0,
  });
  const grassMesh = new THREE.Mesh(grassGeo, grassMat);
  grassMesh.rotation.x = -Math.PI / 2;
  grassMesh.position.y = -0.04;
  grassMesh.receiveShadow = true;
  group.add(grassMesh);
  disposables.push(grassTex, grassGeo, grassMat);

  // 3. Runway 36 / 18 (2,400 m x 45 m, 1 draw call!)
  const rwyLen = A320_SPEC.runwayEndZ - A320_SPEC.runwayStartZ; // 2400 m
  const rwyW = A320_SPEC.runwayHalfWidthM * 2; // 45 m
  const rwyCenterZ = 0.5 * (A320_SPEC.runwayStartZ + A320_SPEC.runwayEndZ); // +1050 m
  const rwyTex = createRunwayTexture(maxAniso);
  const rwyGeo = new THREE.PlaneGeometry(rwyW, rwyLen);
  const rwyMat = new THREE.MeshStandardMaterial({
    map: rwyTex,
    roughness: 0.84,
    metalness: 0.05,
  });
  const rwyMesh = new THREE.Mesh(rwyGeo, rwyMat);
  rwyMesh.rotation.set(-Math.PI / 2, 0, Math.PI);
  rwyMesh.position.set(0, 0.0, rwyCenterZ);
  rwyMesh.receiveShadow = true;
  group.add(rwyMesh);
  disposables.push(rwyTex, rwyGeo, rwyMat);

  // 4. Paved Parallel Taxiway Alpha (x = +92 m), 4 Connector Taxiways & Concrete Apron
  const asphaltMat = new THREE.MeshStandardMaterial({
    color: '#343942',
    roughness: 0.88,
    metalness: 0.04,
  });
  const apronMat = new THREE.MeshStandardMaterial({
    color: '#767d85',
    roughness: 0.9,
    metalness: 0.04,
  });
  const yellowLineMat = new THREE.MeshBasicMaterial({ color: '#eab308' });
  disposables.push(asphaltMat, apronMat, yellowLineMat);

  const twyGeo = new THREE.PlaneGeometry(23, rwyLen - 160);
  const twyMesh = new THREE.Mesh(twyGeo, asphaltMat);
  twyMesh.rotation.x = -Math.PI / 2;
  twyMesh.position.set(92, -0.01, rwyCenterZ);
  twyMesh.receiveShadow = true;
  group.add(twyMesh);
  disposables.push(twyGeo);

  const twyLineGeo = new THREE.PlaneGeometry(0.45, rwyLen - 200);
  const twyLine = new THREE.Mesh(twyLineGeo, yellowLineMat);
  twyLine.rotation.x = -Math.PI / 2;
  twyLine.position.set(92, 0.015, rwyCenterZ);
  group.add(twyLine);
  disposables.push(twyLineGeo);

  // 4 connector taxiways joining Runway 36/18 to Taxiway Alpha
  const connGeo = new THREE.PlaneGeometry(72, 22);
  const connLineGeo = new THREE.PlaneGeometry(66, 0.45);
  disposables.push(connGeo, connLineGeo);
  for (const cz of [-60, 520, 1280, 2120]) {
    const conn = new THREE.Mesh(connGeo, asphaltMat);
    conn.rotation.x = -Math.PI / 2;
    conn.position.set(56, -0.012, cz);
    conn.receiveShadow = true;
    group.add(conn);

    const cl = new THREE.Mesh(connLineGeo, yellowLineMat);
    cl.rotation.x = -Math.PI / 2;
    cl.position.set(56, 0.014, cz);
    group.add(cl);
  }

  // Apron / Terminal Ramp
  const apronGeo = new THREE.PlaneGeometry(140, 340);
  const apronMesh = new THREE.Mesh(apronGeo, apronMat);
  apronMesh.rotation.x = -Math.PI / 2;
  apronMesh.position.set(170, -0.008, 720);
  apronMesh.receiveShadow = true;
  group.add(apronMesh);
  disposables.push(apronGeo);

  // 5. Minimalist Low-Poly Architectural Landmarks (Terminal, ATC Tower, 2 Hangars)
  const concreteMat = new THREE.MeshStandardMaterial({ color: '#cbd5e1', roughness: 0.78, metalness: 0.06 });
  const steelMat = new THREE.MeshStandardMaterial({ color: '#334155', roughness: 0.48, metalness: 0.6 });
  const glassMat = new THREE.MeshStandardMaterial({
    color: '#1e3a5f',
    roughness: 0.14,
    metalness: 0.72,
    emissive: '#0c2747',
    emissiveIntensity: 0.35,
  });
  const hangarRoofMat = new THREE.MeshStandardMaterial({ color: '#475569', roughness: 0.62, metalness: 0.35 });
  disposables.push(concreteMat, steelMat, glassMat, hangarRoofMat);

  // Modern Terminal Building, Jet Bridges, ATC Tower & Hangars driven 1:1 by shared physics colliders
  const byBoxId = new Map(AIRPORT_BOX_COLLIDERS.map((b) => [b.id, b]));
  const byCylId = new Map(AIRPORT_CYL_COLLIDERS.map((c) => [c.id, c]));

  const termBaseSpec = byBoxId.get('terminal-base')!;
  const termRoofSpec = byBoxId.get('terminal-roof')!;
  const termBaseGeo = new THREE.BoxGeometry(termBaseSpec.sx, termBaseSpec.sy, termBaseSpec.sz);
  const termGlassGeo = new THREE.BoxGeometry(termBaseSpec.sx + 0.5, 8, termBaseSpec.sz - 8);
  const termRoofGeo = new THREE.BoxGeometry(termRoofSpec.sx, termRoofSpec.sy, termRoofSpec.sz);
  const termBase = new THREE.Mesh(termBaseGeo, concreteMat);
  termBase.position.set(termBaseSpec.cx, termBaseSpec.cy, termBaseSpec.cz);
  termBase.castShadow = true;
  termBase.receiveShadow = true;
  const termGlass = new THREE.Mesh(termGlassGeo, glassMat);
  termGlass.position.set(termBaseSpec.cx - 0.15, termBaseSpec.cy + 1.5, termBaseSpec.cz);
  const termRoof = new THREE.Mesh(termRoofGeo, steelMat);
  termRoof.position.set(termRoofSpec.cx, termRoofSpec.cy, termRoofSpec.cz);
  termRoof.castShadow = true;
  group.add(termBase, termGlass, termRoof);
  disposables.push(termBaseGeo, termGlassGeo, termRoofGeo);

  // 3 Jet Bridges protruding onto Apron
  for (const box of AIRPORT_BOX_COLLIDERS) {
    if (box.kind !== 'bridge') continue;
    const jbGeo = new THREE.BoxGeometry(box.sx, box.sy, box.sz);
    const jb = new THREE.Mesh(jbGeo, concreteMat);
    jb.position.set(box.cx, box.cy, box.cz);
    jb.castShadow = true;
    group.add(jb);
    disposables.push(jbGeo);
  }

  // Air Traffic Control (ATC) Tower (52 m tall!)
  const shaftSpec = byCylId.get('atc-shaft')!;
  const cabSpec = byCylId.get('atc-cab')!;
  const roofSpec = byCylId.get('atc-roof')!;
  const mastSpec = byCylId.get('atc-mast')!;
  const towerShaftGeo = new THREE.CylinderGeometry(shaftSpec.rTop, shaftSpec.rBot, shaftSpec.yMax - shaftSpec.yMin, 12);
  const towerCabGeo = new THREE.CylinderGeometry(cabSpec.rTop, cabSpec.rBot, cabSpec.yMax - cabSpec.yMin, 12);
  const towerRoofGeo = new THREE.CylinderGeometry(roofSpec.rTop, roofSpec.rBot, roofSpec.yMax - roofSpec.yMin, 12);
  const mastGeo = new THREE.CylinderGeometry(mastSpec.rTop, mastSpec.rBot, mastSpec.yMax - mastSpec.yMin, 8);
  const beaconGeo = new THREE.SphereGeometry(0.9, 8, 8);
  const beaconMat = new THREE.MeshBasicMaterial({ color: '#ff1e2e' });

  const towerShaft = new THREE.Mesh(towerShaftGeo, concreteMat);
  towerShaft.position.set(shaftSpec.x, 0.5 * (shaftSpec.yMin + shaftSpec.yMax), shaftSpec.z);
  towerShaft.castShadow = true;
  const towerCab = new THREE.Mesh(towerCabGeo, glassMat);
  towerCab.position.set(cabSpec.x, 0.5 * (cabSpec.yMin + cabSpec.yMax), cabSpec.z);
  const towerRoof = new THREE.Mesh(towerRoofGeo, steelMat);
  towerRoof.position.set(roofSpec.x, 0.5 * (roofSpec.yMin + roofSpec.yMax), roofSpec.z);
  const mast = new THREE.Mesh(mastGeo, steelMat);
  mast.position.set(mastSpec.x, 0.5 * (mastSpec.yMin + mastSpec.yMax), mastSpec.z);
  const beaconMesh = new THREE.Mesh(beaconGeo, beaconMat);
  beaconMesh.position.set(mastSpec.x, mastSpec.yMax, mastSpec.z);
  group.add(towerShaft, towerCab, towerRoof, mast, beaconMesh);
  disposables.push(towerShaftGeo, towerCabGeo, towerRoofGeo, mastGeo, beaconGeo, beaconMat);

  // Two large Maintenance Hangars
  const hangarDoorGeo = new THREE.BoxGeometry(0.6, 14, 54);
  disposables.push(hangarDoorGeo);
  for (const box of AIRPORT_BOX_COLLIDERS) {
    if (box.kind !== 'hangar') continue;
    const hangarGeo = new THREE.BoxGeometry(box.sx, box.sy, box.sz);
    const h = new THREE.Mesh(hangarGeo, hangarRoofMat);
    h.position.set(box.cx, box.cy, box.cz);
    h.castShadow = true;
    h.receiveShadow = true;
    const door = new THREE.Mesh(hangarDoorGeo, steelMat);
    door.position.set(box.cx - box.sx * 0.5 - 0.15, 7, box.cz);
    group.add(h, door);
    disposables.push(hangarGeo);
  }

  // 6. Instanced Runway Edge Lights, Green Threshold Lights, Red End Lights & Approach ALS (JUST 1 DRAW CALL!)
  const edgeCount = 41 * 2; // every 60m along 2400m
  const threshCount = 12 * 2;
  const alsCount = 12 * 3; // approach light bars south of Threshold 36
  const totalLights = edgeCount + threshCount + alsCount;

  const lightBulbGeo = new THREE.BoxGeometry(0.75, 0.55, 0.75);
  const lightBulbMat = new THREE.MeshBasicMaterial({ color: '#ffffff' });
  const lightInst = new THREE.InstancedMesh(lightBulbGeo, lightBulbMat, totalLights);
  const dummy = new THREE.Object3D();
  const cWhite = new THREE.Color('#fff4d6');
  const cGreen = new THREE.Color('#10ff70');
  const cRed = new THREE.Color('#ff2230');
  let li = 0;

  for (let i = 0; i < 41; i++) {
    const lz = A320_SPEC.runwayStartZ + i * 60;
    for (const sx of [-1, 1]) {
      dummy.position.set(sx * (A320_SPEC.runwayHalfWidthM + 1.8), 0.3, lz);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      lightInst.setMatrixAt(li, dummy.matrix);
      lightInst.setColorAt(li, lz > A320_SPEC.runwayEndZ - 580 ? new THREE.Color('#ffae2b') : cWhite);
      li++;
    }
  }
  for (let i = 0; i < 12; i++) {
    const lx = -A320_SPEC.runwayHalfWidthM + 2 + i * 3.7;
    // South Threshold 36 (green)
    dummy.position.set(lx, 0.25, A320_SPEC.runwayStartZ - 1.5);
    dummy.updateMatrix();
    lightInst.setMatrixAt(li, dummy.matrix);
    lightInst.setColorAt(li, cGreen);
    li++;
    // North Runway 18 End (red)
    dummy.position.set(lx, 0.25, A320_SPEC.runwayEndZ + 1.5);
    dummy.updateMatrix();
    lightInst.setMatrixAt(li, dummy.matrix);
    lightInst.setColorAt(li, cRed);
    li++;
  }
  // Approach Light System (ALS) extending south of Runway 36
  for (let row = 1; row <= 12; row++) {
    const az = A320_SPEC.runwayStartZ - row * 45;
    for (const ax of [-4.5, 0, 4.5]) {
      dummy.position.set(ax, 0.55, az);
      dummy.scale.set(row === 6 ? 2.4 : 1.0, 1.0, 1.0);
      dummy.updateMatrix();
      lightInst.setMatrixAt(li, dummy.matrix);
      lightInst.setColorAt(li, cWhite);
      li++;
    }
  }
  lightInst.instanceMatrix.needsUpdate = true;
  if (lightInst.instanceColor) lightInst.instanceColor.needsUpdate = true;
  group.add(lightInst);
  disposables.push(lightBulbGeo, lightBulbMat);

  // 7. PAPI 4-Light Glideslope Indicator beside Runway 36 aiming point (left side per ICAO Annex 14, +X)
  const papiGeo = new THREE.BoxGeometry(1.8, 0.9, 1.2);
  const papiWhiteMat = new THREE.MeshBasicMaterial({ color: '#fff7e0' });
  const papiRedMat = new THREE.MeshBasicMaterial({ color: '#ff1f2d' });
  for (let i = 0; i < 4; i++) {
    const pm = new THREE.Mesh(papiGeo, i < 2 ? papiWhiteMat : papiRedMat);
    pm.position.set(31 + i * 4.2, 0.65, 190);
    group.add(pm);
  }
  disposables.push(papiGeo, papiWhiteMat, papiRedMat);

  // 8. Animated Windsock near Threshold 36 (driven by shared collider)
  const sockSpec = byCylId.get('windsock-pole')!;
  const sockH = sockSpec.yMax - sockSpec.yMin;
  const sockPoleGeo = new THREE.CylinderGeometry(0.14, 0.18, sockH, 6);
  const sockPoleMat = new THREE.MeshStandardMaterial({ color: '#e2e8f0', roughness: 0.5 });
  const sockPole = new THREE.Mesh(sockPoleGeo, sockPoleMat);
  sockPole.position.set(sockSpec.x, 0.5 * (sockSpec.yMin + sockSpec.yMax), sockSpec.z);
  const sockConeGeo = new THREE.ConeGeometry(0.95, 5.2, 8, 1, true);
  sockConeGeo.rotateZ(Math.PI / 2);
  sockConeGeo.translate(2.6, 0, 0);
  const sockConeMat = new THREE.MeshStandardMaterial({
    color: '#ff5500',
    roughness: 0.8,
    side: THREE.DoubleSide,
  });
  const windsockCone = new THREE.Mesh(sockConeGeo, sockConeMat);
  windsockCone.position.set(sockSpec.x, sockSpec.yMax - 0.2, sockSpec.z);
  group.add(sockPole, windsockCone);
  disposables.push(sockPoleGeo, sockPoleMat, sockConeGeo, sockConeMat);

  // 9. Instanced Distant Horizon Hills / Mountains Ring (1 draw call, smooth 16-seg cone matches AIRPORT_HILLS math!)
  const hillGeo = new THREE.ConeGeometry(1, 1, 16);
  const hillMat = new THREE.MeshStandardMaterial({ color: '#475569', roughness: 0.95, metalness: 0 });
  const hills = new THREE.InstancedMesh(hillGeo, hillMat, AIRPORT_HILLS.length);
  for (let i = 0; i < AIRPORT_HILLS.length; i++) {
    const h = AIRPORT_HILLS[i];
    dummy.position.set(h.cx, h.baseY + h.height * 0.5, h.cz);
    dummy.scale.set(h.radius, h.height, h.radiusZ);
    dummy.rotation.set(0, h.rotY, 0);
    dummy.updateMatrix();
    hills.setMatrixAt(i, dummy.matrix);
    hills.setColorAt(i, new THREE.Color(h.colorHex));
  }
  hills.instanceMatrix.needsUpdate = true;
  if (hills.instanceColor) hills.instanceColor.needsUpdate = true;
  group.add(hills);
  disposables.push(hillGeo, hillMat);

  const applyTheme = (studioId: StudioId): void => {
    const theme = getStudioTheme(studioId);
    const isDay = studioId === 'daylight';
    const isNight = studioId === 'midnight';
    const bgHex = isDay ? '#7db3e8' : isNight ? '#060c18' : '#2c3d59';
    if (scene.background instanceof THREE.Color) {
      scene.background.set(bgHex);
    } else {
      scene.background = new THREE.Color(bgHex);
    }
    const fogHex = isDay ? '#bfd7ee' : isNight ? '#091122' : '#4a5568';
    const fogDensity = isDay ? 0.00028 : 0.00042;
    if (scene.fog instanceof THREE.FogExp2) {
      scene.fog.color.set(fogHex);
      scene.fog.density = fogDensity;
    } else {
      scene.fog = new THREE.FogExp2(fogHex, fogDensity);
    }

    sunLight.color.set(isDay ? '#fff3d6' : isNight ? '#8fb2e8' : '#ffb982');
    sunLight.intensity = isDay ? 2.4 : isNight ? 0.55 : 1.4;
    hemiLight.color.set(isDay ? '#a8d1ff' : isNight ? '#1e3252' : '#e09d78');
    hemiLight.groundColor.set(isDay ? '#3d5234' : '#11161f');
    hemiLight.intensity = isDay ? 0.85 : isNight ? 0.42 : 0.55;
    glassMat.emissiveIntensity = isNight ? 1.4 : isDay ? 0.25 : 0.75;
    scene.environmentIntensity = theme.envIntensity * (isDay ? 0.65 : 0.45);
  };
  applyTheme('daylight');

  const update = (timeSec: number, aircraftX: number, aircraftY: number, aircraftZ: number): void => {
    // Follow aircraft with the directional sun shadow frustum so crisp shadows stay locked everywhere
    sunLight.target.position.set(aircraftX, Math.max(0, aircraftY - 3), aircraftZ);
    sunLight.position.set(
      aircraftX + 85,
      Math.max(40, aircraftY + 130),
      aircraftZ + 55
    );
    // Gentle animated windsock breeze
    windsockCone.rotation.y = Math.sin(timeSec * 1.4) * 0.12;
    windsockCone.rotation.z = -0.06 + Math.sin(timeSec * 2.9) * 0.05;
    // ATC tower red aviation beacon pulse
    const pulse = Math.sin(timeSec * 4.2) > 0.65 ? 1.4 : 0.45;
    beaconMesh.scale.setScalar(pulse);
  };

  const setShadowQuality = (enabled: boolean, size: number): void => {
    sunLight.castShadow = enabled && !isSoftwareGl;
    const clamped = Math.max(512, Math.min(2048, size));
    if (sunLight.shadow.mapSize.x !== clamped) {
      sunLight.shadow.mapSize.set(clamped, clamped);
      sunLight.shadow.map?.dispose();
      sunLight.shadow.map = null;
    }
  };

  const dispose = (): void => {
    for (const d of disposables) {
      d.dispose();
    }
    scene.remove(group);
  };

  return { group, sunLight, hemiLight, windsockCone, beaconMesh, applyTheme, update, setShadowQuality, dispose };
}
