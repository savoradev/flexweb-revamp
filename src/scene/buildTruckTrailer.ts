import * as THREE from 'three';

// ------------------------------------------------------------------
// Realistic semi-trailer for the Truck Underride crash lane
// (Hugo 2026-12-26: the old white box read as a floating crate).
//
// A parked 13.6 m curtain/box semi-trailer on its landing gear, no
// tractor: ribbed aluminium sides with rivets and road grime,
// twin rear doors with lock rods / hinges / handles, light clusters,
// plate, red-white rear underride guard with supports, tandem dual
// wheels with mudflaps and spray guards, side guards, chassis rails,
// air suspension, kingpin plate. All textures are procedural canvas
// (no copied assets, no logos).
//
// Frame: group origin at (laneX, 0, wallFrontZ), +z runs INTO the
// trailer (the car approaches from -z). Dimensions match the
// collision primitives in CRASH_EXTENSION_SPEC['truck-underride']:
// rear face z=-0.25, floor y=1.02, roof y=3.95, width 2.55,
// underride bar y 0.42..0.64 at z~0, tandem duals z=1.95/3.25,
// side guards x=+-1.24, landing gear z=11.6. Visual = collision.
// ------------------------------------------------------------------

export const TRUCK = {
  width: 2.55,
  rearZ: -0.25,
  frontZ: 13.35,
  floorY: 1.02,
  roofY: 3.95,
  axleZ: [1.95, 3.25],
  wheelR: 0.52,
  gearZ: 11.6,
} as const;

function canvasTexture(
  w: number,
  h: number,
  draw: (g: CanvasRenderingContext2D, w: number, h: number) => void,
  srgb = true
): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d')!;
  draw(g, w, h);
  const tex = new THREE.CanvasTexture(c);
  if (srgb) tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

// Deterministic pseudo-random for grime speckle (stable per load).
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function grime(g: CanvasRenderingContext2D, w: number, h: number, seed: number, strength = 1) {
  const rand = rng(seed);
  // Bottom-up road film.
  const grad = g.createLinearGradient(0, h * 0.55, 0, h);
  grad.addColorStop(0, 'rgba(74,66,54,0)');
  grad.addColorStop(0.75, `rgba(74,66,54,${0.16 * strength})`);
  grad.addColorStop(1, `rgba(52,46,38,${0.42 * strength})`);
  g.fillStyle = grad;
  g.fillRect(0, h * 0.55, w, h * 0.45);
  // Spray streaks + speckle low on the panel.
  for (let i = 0; i < 900 * strength; i++) {
    const x = rand() * w;
    const y = h * (0.62 + 0.38 * Math.pow(rand(), 0.6));
    const r = 0.6 + rand() * 2.6;
    g.fillStyle = `rgba(${40 + rand() * 40},${36 + rand() * 30},${28 + rand() * 22},${0.05 + rand() * 0.16})`;
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
    g.fill();
  }
  for (let i = 0; i < 70 * strength; i++) {
    const x = rand() * w;
    const y0 = h * (0.7 + rand() * 0.25);
    g.strokeStyle = `rgba(60,52,42,${0.05 + rand() * 0.1})`;
    g.lineWidth = 1 + rand() * 2;
    g.beginPath();
    g.moveTo(x, y0);
    g.lineTo(x + (rand() - 0.5) * 14, h);
    g.stroke();
  }
}

function conspicuityBand(
  g: CanvasRenderingContext2D,
  x0: number, y: number, w: number, h: number, seg: number
) {
  for (let x = x0, i = 0; x < x0 + w; x += seg, i++) {
    g.fillStyle = i % 2 === 0 ? '#c81e1e' : '#e8e9ea';
    g.fillRect(x, y, Math.min(seg, x0 + w - x), h);
  }
  g.fillStyle = 'rgba(0,0,0,0.18)';
  g.fillRect(x0, y + h - 2, w, 2);
}

export function buildTruckTrailer(
  laneX: number,
  wallFrontZ: number,
  disposables: { dispose: () => void }[]
): THREE.Group {
  const group = new THREE.Group();
  group.name = 'TruckTrailer';
  group.position.set(laneX, 0, wallFrontZ);

  const track = <T extends { dispose: () => void }>(t: T): T => {
    disposables.push(t);
    return t;
  };
  const std = (opts: THREE.MeshStandardMaterialParameters) =>
    track(new THREE.MeshStandardMaterial(opts));

  // ---- Procedural panel textures ---------------------------------
  const sideTex = track(canvasTexture(2048, 448, (g, w, h) => {
    const grad = g.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, '#eef0f1');
    grad.addColorStop(0.5, '#dde1e4');
    grad.addColorStop(1, '#c9ced3');
    g.fillStyle = grad;
    g.fillRect(0, 0, w, h);
    // Horizontal pressed ribs.
    for (let y = 26; y < h - 40; y += 34) {
      g.fillStyle = 'rgba(255,255,255,0.55)';
      g.fillRect(0, y, w, 3);
      g.fillStyle = 'rgba(90,100,110,0.35)';
      g.fillRect(0, y + 3, w, 4);
      g.fillStyle = 'rgba(120,130,140,0.16)';
      g.fillRect(0, y + 7, w, 10);
    }
    // Vertical panel seams + rivets.
    const rand = rng(7);
    for (let x = 128; x < w; x += 256) {
      g.fillStyle = 'rgba(80,90,100,0.4)';
      g.fillRect(x, 8, 2, h - 60);
      g.fillStyle = 'rgba(255,255,255,0.5)';
      g.fillRect(x + 2, 8, 2, h - 60);
      for (let y = 20; y < h - 56; y += 30) {
        g.fillStyle = 'rgba(70,78,86,0.65)';
        g.beginPath(); g.arc(x - 9, y, 2.4, 0, Math.PI * 2); g.fill();
        g.beginPath(); g.arc(x + 13, y, 2.4, 0, Math.PI * 2); g.fill();
      }
    }
    // Faint vertical weather streaks.
    for (let i = 0; i < 90; i++) {
      const x = rand() * w;
      g.fillStyle = `rgba(105,112,118,${0.03 + rand() * 0.05})`;
      g.fillRect(x, 0, 2 + rand() * 6, h * (0.3 + rand() * 0.7));
    }
    // Top + bottom rails.
    g.fillStyle = '#aeb6bd';
    g.fillRect(0, 0, w, 14);
    g.fillStyle = '#98a1a9';
    g.fillRect(0, h - 52, w, 16);
    grime(g, w, h, 11, 1);
    conspicuityBand(g, 0, h - 34, w, 20, 128);
  }));

  const rearTex = track(canvasTexture(1024, 1180, (g, w, h) => {
    const grad = g.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, '#eceef0');
    grad.addColorStop(0.55, '#d9dde0');
    grad.addColorStop(1, '#c3c9ce');
    g.fillStyle = grad;
    g.fillRect(0, 0, w, h);
    // Door panels: pressed rectangles per door.
    for (const dx of [26, w / 2 + 14]) {
      const dw = w / 2 - 40;
      for (let r = 0; r < 4; r++) {
        const y = 46 + r * 252;
        g.strokeStyle = 'rgba(95,105,115,0.5)';
        g.lineWidth = 4;
        g.strokeRect(dx, y, dw, 222);
        g.strokeStyle = 'rgba(255,255,255,0.55)';
        g.lineWidth = 2;
        g.strokeRect(dx + 5, y + 5, dw - 10, 212);
      }
    }
    // Centre seal + frame.
    g.fillStyle = '#2c3034';
    g.fillRect(w / 2 - 7, 0, 14, h);
    g.fillStyle = '#9aa3ab';
    g.fillRect(0, 0, w, 26);
    g.fillRect(0, h - 64, w, 26);
    g.fillRect(0, 0, 20, h);
    g.fillRect(w - 20, 0, 20, h);
    grime(g, w, h, 23, 1.25);
    conspicuityBand(g, 20, h - 118, w - 40, 34, 118);
  }));

  const roofTex = track(canvasTexture(1024, 256, (g, w, h) => {
    g.fillStyle = '#d7dbde';
    g.fillRect(0, 0, w, h);
    for (let x = 0; x < w; x += 42) {
      g.fillStyle = 'rgba(255,255,255,0.5)';
      g.fillRect(x, 0, 4, h);
      g.fillStyle = 'rgba(100,110,118,0.35)';
      g.fillRect(x + 4, 0, 5, h);
    }
    const rand = rng(31);
    for (let i = 0; i < 260; i++) {
      g.fillStyle = `rgba(90,96,100,${0.04 + rand() * 0.08})`;
      g.beginPath();
      g.arc(rand() * w, rand() * h, 2 + rand() * 12, 0, Math.PI * 2);
      g.fill();
    }
  }));
  roofTex.wrapS = roofTex.wrapT = THREE.RepeatWrapping;
  roofTex.repeat.set(3, 1);

  const plateTex = track(canvasTexture(512, 128, (g, w, h) => {
    g.fillStyle = '#f4f5f6';
    g.fillRect(0, 0, w, h);
    g.fillStyle = '#1d4e9e';
    g.fillRect(0, 0, 62, h);
    g.fillStyle = '#f7c948';
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      g.beginPath();
      g.arc(31 + Math.cos(a) * 17, 46 + Math.sin(a) * 17, 3.4, 0, Math.PI * 2);
      g.fill();
    }
    g.fillStyle = '#14181d';
    g.font = 'bold 74px Arial, sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText('FW-184', w / 2 + 28, h / 2 + 4);
    g.strokeStyle = '#22262b';
    g.lineWidth = 6;
    g.strokeRect(3, 3, w - 6, h - 6);
  }));

  const stripeTex = track(canvasTexture(1024, 96, (g, w, h) => {
    for (let x = 0, i = 0; x < w; x += 128, i++) {
      g.fillStyle = i % 2 === 0 ? '#c81e1e' : '#eceef0';
      g.fillRect(x, 0, 128, h);
    }
    grime(g, w, h, 41, 0.8);
  }));

  const sprayTex = track(canvasTexture(256, 256, (g, w, h) => {
    g.clearRect(0, 0, w, h);
    const rand = rng(53);
    for (let i = 0; i < 1400; i++) {
      const x = w * Math.pow(rand(), 1.6);
      const y = h * (0.25 + 0.75 * Math.pow(rand(), 0.7));
      g.fillStyle = `rgba(46,42,36,${0.05 + rand() * 0.22})`;
      g.beginPath();
      g.arc(x, y, 0.8 + rand() * 3.2, 0, Math.PI * 2);
      g.fill();
    }
  }));

  // ---- Materials --------------------------------------------------
  const sideMat = std({ map: sideTex, bumpMap: sideTex, bumpScale: 0.6, roughness: 0.52, metalness: 0.18 });
  const rearMat = std({ map: rearTex, bumpMap: rearTex, bumpScale: 0.5, roughness: 0.52, metalness: 0.18 });
  const roofMat = std({ map: roofTex, bumpMap: roofTex, bumpScale: 0.4, roughness: 0.62, metalness: 0.12 });
  const underMat = std({ color: '#191b1e', roughness: 0.96, metalness: 0.05 });
  const chassisMat = std({ color: '#26292e', roughness: 0.62, metalness: 0.55 });
  const galvMat = std({ color: '#9aa1a7', roughness: 0.42, metalness: 0.8 });
  const darkSteel = std({ color: '#3a3e43', roughness: 0.55, metalness: 0.7 });
  const aluMat = std({ color: '#b9c0c6', roughness: 0.38, metalness: 0.75 });
  const tireMat = std({ color: '#151619', roughness: 0.94, metalness: 0 });
  const rimMat = std({ color: '#8f969d', roughness: 0.46, metalness: 0.82 });
  const plasticMat = std({ color: '#1d1f22', roughness: 0.85, metalness: 0.05 });
  const stripeMat = std({ map: stripeTex, roughness: 0.5, metalness: 0.2 });
  const redLens = std({ color: '#7f1010', emissive: '#c81e1e', emissiveIntensity: 0.55, roughness: 0.3 });
  const amberLens = std({ color: '#7a4a08', emissive: '#e8930c', emissiveIntensity: 0.5, roughness: 0.3 });
  const whiteLens = std({ color: '#c9ced2', emissive: '#e8ecef', emissiveIntensity: 0.35, roughness: 0.3 });
  const plateMat = std({ map: plateTex, roughness: 0.45, metalness: 0.1 });

  // ---- Small builders ---------------------------------------------
  const box = (
    mat: THREE.Material, w: number, h: number, d: number,
    x: number, y: number, z: number,
    rx = 0, ry = 0, rz = 0
  ) => {
    const geo = track(new THREE.BoxGeometry(w, h, d));
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.rotation.set(rx, ry, rz);
    m.castShadow = true;
    m.receiveShadow = true;
    group.add(m);
    return m;
  };
  const cyl = (
    mat: THREE.Material, r: number, len: number,
    x: number, y: number, z: number,
    rx = 0, ry = 0, rz = 0, seg = 20
  ) => {
    const geo = track(new THREE.CylinderGeometry(r, r, len, seg));
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.rotation.set(rx, ry, rz);
    m.castShadow = true;
    m.receiveShadow = true;
    group.add(m);
    return m;
  };

  const { width: W, rearZ, frontZ, floorY, roofY } = TRUCK;
  const boxH = roofY - floorY;
  const boxLen = frontZ - rearZ;
  const boxCz = (rearZ + frontZ) / 2;

  // ---- Cargo box: one mesh, per-face materials --------------------
  // BoxGeometry material order: +x, -x, +y, -y, +z, -z.
  const cargoGeo = track(new THREE.BoxGeometry(W, boxH, boxLen));
  const cargo = new THREE.Mesh(cargoGeo, [sideMat, sideMat, roofMat, underMat, sideMat, rearMat]);
  cargo.position.set(0, floorY + boxH / 2, boxCz);
  cargo.castShadow = true;
  cargo.receiveShadow = true;
  group.add(cargo);

  // Corner posts + top/bottom side rails (aluminium extrusions).
  for (const s of [-1, 1] as const) {
    box(aluMat, 0.09, boxH, 0.09, s * (W / 2 - 0.02), floorY + boxH / 2, rearZ + 0.02);
    box(aluMat, 0.09, boxH, 0.09, s * (W / 2 - 0.02), floorY + boxH / 2, frontZ - 0.02);
    box(aluMat, 0.05, 0.09, boxLen, s * (W / 2 + 0.005), roofY - 0.05, boxCz);
    box(darkSteel, 0.06, 0.14, boxLen, s * (W / 2 + 0.005), floorY + 0.07, boxCz);
  }
  box(aluMat, W, 0.09, 0.06, 0, roofY - 0.045, rearZ - 0.01);

  // ---- Rear doors hardware (3D over the painted doors) ------------
  const doorZ = rearZ - 0.035;
  for (const rx of [-1.02, -0.28, 0.28, 1.02]) {
    cyl(galvMat, 0.021, boxH - 0.24, rx, floorY + boxH / 2, doorZ, 0, 0, 0, 10);
    for (const hy of [floorY + 0.32, floorY + boxH / 2, roofY - 0.32]) {
      box(darkSteel, 0.075, 0.11, 0.05, rx, hy, doorZ + 0.012);
    }
  }
  for (const s of [-1, 1] as const) {
    // Hinges on the outer edges.
    for (let i = 0; i < 4; i++) {
      const hy = floorY + 0.35 + i * ((boxH - 0.7) / 3);
      box(darkSteel, 0.16, 0.13, 0.06, s * (W / 2 - 0.09), hy, doorZ);
      cyl(galvMat, 0.026, 0.17, s * (W / 2 - 0.015), hy, doorZ, 0, 0, 0, 10);
    }
    // Lock handle at waist height.
    box(darkSteel, 0.2, 0.055, 0.045, s * 0.28 + s * 0.1, 1.38, doorZ - 0.03, 0, 0, s * -0.18);
    box(plasticMat, 0.09, 0.07, 0.07, s * 0.28, 1.38, doorZ - 0.015);
    // Top rear marker + door stay.
    box(redLens, 0.16, 0.06, 0.04, s * 1.12, roofY - 0.14, doorZ);
  }

  // ---- Chassis, floor underside, kingpin --------------------------
  for (const s of [-1, 1] as const) {
    box(chassisMat, 0.14, 0.3, boxLen - 0.4, s * 0.46, floorY - 0.17, boxCz);
  }
  for (let z = rearZ + 0.7; z < frontZ - 0.4; z += 1.25) {
    box(chassisMat, 1.9, 0.12, 0.12, 0, floorY - 0.1, z);
  }
  box(underMat, W - 0.3, 0.05, boxLen - 0.2, 0, floorY - 0.035, boxCz);
  // Kingpin plate + pin (front underside, where the tractor couples).
  box(darkSteel, 1.7, 0.06, 2.2, 0, floorY - 0.06, frontZ - 1.5);
  cyl(darkSteel, 0.045, 0.16, 0, floorY - 0.16, frontZ - 1.35, 0, 0, 0, 12);
  // Spare wheel slung under the middle.
  cyl(tireMat, 0.5, 0.26, 0, 0.55, 7.4, 0, 0, 0, 28);
  cyl(rimMat, 0.27, 0.28, 0, 0.55, 7.4, 0, 0, 0, 20);
  box(chassisMat, 0.08, 0.3, 0.08, 0.4, 0.85, 7.4);
  box(chassisMat, 0.08, 0.3, 0.08, -0.4, 0.85, 7.4);

  // ---- Tandem dual wheels, axles, air suspension ------------------
  const wheel = (x: number, z: number) => {
    const outer = Math.sign(x);
    cyl(tireMat, TRUCK.wheelR, 0.26, x, TRUCK.wheelR, z, 0, 0, Math.PI / 2, 32);
    // Shoulder rounding.
    const torusGeo = track(new THREE.TorusGeometry(TRUCK.wheelR - 0.045, 0.05, 10, 32));
    const torus = new THREE.Mesh(torusGeo, tireMat);
    torus.position.set(x + outer * 0.1, TRUCK.wheelR, z);
    torus.rotation.y = Math.PI / 2;
    torus.castShadow = true;
    group.add(torus);
    // Rim, hub, lug nuts, hand holes on the outer face.
    cyl(rimMat, 0.29, 0.27, x, TRUCK.wheelR, z, 0, 0, Math.PI / 2, 24);
    cyl(darkSteel, 0.115, 0.3, x, TRUCK.wheelR, z, 0, 0, Math.PI / 2, 16);
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      cyl(galvMat, 0.021, 0.05,
        x + outer * 0.145,
        TRUCK.wheelR + Math.cos(a) * 0.165,
        z + Math.sin(a) * 0.165,
        0, 0, Math.PI / 2, 8);
      cyl(plasticMat, 0.045, 0.02,
        x + outer * 0.138,
        TRUCK.wheelR + Math.cos(a + 0.39) * 0.235,
        z + Math.sin(a + 0.39) * 0.235,
        0, 0, Math.PI / 2, 10);
    }
  };
  for (const az of TRUCK.axleZ) {
    cyl(darkSteel, 0.07, 2.0, 0, TRUCK.wheelR, az, 0, 0, Math.PI / 2, 14);
    for (const s of [-1, 1] as const) {
      wheel(s * 0.86, az); // inner dual
      wheel(s * 1.14, az); // outer dual, face flush with the box side
      // Air bag + trailing arm + shock.
      cyl(plasticMat, 0.16, 0.34, s * 0.92, 0.78, az + 0.42, 0, 0, 0, 16);
      box(chassisMat, 0.1, 0.16, 1.15, s * 0.92, 0.5, az + 0.18);
      cyl(darkSteel, 0.035, 0.55, s * 0.98, 0.68, az - 0.32, 0.5, 0, 0, 10);
    }
  }
  // Spray guards over the tandem + mudflaps behind it.
  for (const s of [-1, 1] as const) {
    // Flat mudguard plate over the tandem with an outer lip.
    box(plasticMat, 0.68, 0.045, 2.75, s * 1.0, 1.09, (TRUCK.axleZ[0] + TRUCK.axleZ[1]) / 2);
    box(plasticMat, 0.04, 0.2, 2.75, s * 1.32, 0.99, (TRUCK.axleZ[0] + TRUCK.axleZ[1]) / 2);
    box(plasticMat, 0.62, 0.58, 0.04, s * 1.0, 0.34, TRUCK.axleZ[0] - 0.68, 0.06);
    // Dirt spray fan on the lower side behind the wheels.
    const sprayMat = std({
      map: sprayTex, transparent: true, roughness: 0.95, metalness: 0,
      depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1,
    });
    const sprayGeo = track(new THREE.PlaneGeometry(2.4, 1.0));
    const spray = new THREE.Mesh(sprayGeo, sprayMat);
    spray.position.set(s * (W / 2 + 0.012), 0.55, TRUCK.axleZ[0] - 0.9);
    spray.rotation.y = s * Math.PI / 2;
    group.add(spray);
  }

  // ---- Side guards (cyclist bars) ---------------------------------
  for (const s of [-1, 1] as const) {
    const x = s * 1.24;
    box(galvMat, 0.045, 0.11, 6.6, x, 0.68, 7.75);
    box(galvMat, 0.045, 0.11, 6.6, x, 0.42, 7.75);
    for (const pz of [4.7, 6.7, 8.7, 10.8]) {
      box(galvMat, 0.04, 0.62, 0.06, x, 0.55, pz);
      box(darkSteel, 0.3, 0.05, 0.05, s * 1.1, 0.86, pz);
    }
    // Amber side markers.
    for (const mz of [0.5, 6.6, 12.7]) {
      box(amberLens, 0.035, 0.07, 0.16, s * (W / 2 + 0.02), 1.14, mz);
    }
  }
  // Toolbox slung on the left side.
  box(darkSteel, 0.5, 0.55, 1.3, -1.0, 0.62, 9.6);
  box(galvMat, 0.03, 0.44, 1.16, -1.26, 0.62, 9.6);
  box(plasticMat, 0.04, 0.05, 0.2, -1.28, 0.66, 9.6);

  // ---- Landing gear ------------------------------------------------
  for (const s of [-1, 1] as const) {
    const x = s * 0.95;
    box(darkSteel, 0.19, 0.62, 0.19, x, 0.74, TRUCK.gearZ); // outer leg
    box(galvMat, 0.145, 0.5, 0.145, x, 0.28, TRUCK.gearZ); // inner leg
    box(darkSteel, 0.36, 0.05, 0.36, x, 0.035, TRUCK.gearZ); // foot
    box(chassisMat, 0.24, 0.3, 0.24, x, 0.98, TRUCK.gearZ); // gearbox
    // Diagonal brace back to the chassis.
    box(darkSteel, 0.06, 0.06, 1.35, x, 0.62, TRUCK.gearZ - 0.62, -0.62);
  }
  cyl(galvMat, 0.03, 1.9, 0, 0.98, TRUCK.gearZ, 0, 0, Math.PI / 2, 10); // cross shaft
  // Crank handle on the right leg.
  cyl(galvMat, 0.018, 0.34, 1.16, 0.98, TRUCK.gearZ, 0, 0, Math.PI / 2, 8);
  cyl(plasticMat, 0.024, 0.2, 1.32, 0.86, TRUCK.gearZ, 0, 0, 0, 8);

  // ---- Rear underride guard + light bar + plate --------------------
  // Guard beam exactly on the collider (y 0.42..0.64, z -0.12..0.12).
  const beamGeo = track(new THREE.BoxGeometry(2.3, 0.22, 0.24));
  const beam = new THREE.Mesh(beamGeo, [darkSteel, darkSteel, darkSteel, darkSteel, stripeMat, stripeMat]);
  beam.position.set(0, 0.53, 0);
  beam.castShadow = true;
  beam.receiveShadow = true;
  group.add(beam);
  for (const s of [-1, 1] as const) {
    box(darkSteel, 0.09, 0.5, 0.09, s * 0.85, 0.85, 0.05); // uprights
    box(darkSteel, 0.07, 0.07, 0.95, s * 0.85, 0.68, 0.48, 0.42); // diagonal braces
    box(redLens, 0.1, 0.16, 0.03, s * 1.18, 0.53, -0.13); // end reflectors
  }
  // Light bar under the doors.
  box(plasticMat, 2.34, 0.24, 0.1, 0, 0.9, rearZ + 0.02);
  for (const s of [-1, 1] as const) {
    const cx = s * 0.92;
    box(redLens, 0.3, 0.17, 0.04, cx - s * 0.1, 0.9, rearZ - 0.045);
    box(amberLens, 0.13, 0.17, 0.04, cx + s * 0.13, 0.9, rearZ - 0.045);
    box(whiteLens, 0.1, 0.08, 0.04, cx - s * 0.1, 0.795, rearZ - 0.045);
  }
  box(darkSteel, 0.54, 0.15, 0.02, -0.32, 0.9, rearZ - 0.035);
  const plateGeo = track(new THREE.PlaneGeometry(0.52, 0.13));
  const plate = new THREE.Mesh(plateGeo, plateMat);
  plate.position.set(-0.32, 0.9, rearZ - 0.047);
  plate.rotation.y = Math.PI; // face the approaching car, text unmirrored
  group.add(plate);
  box(whiteLens, 0.09, 0.05, 0.03, -0.32, 1.0, rearZ - 0.04); // plate lamp
  // Rear step / bumper pads either side of the guard.
  for (const s of [-1, 1] as const) {
    box(darkSteel, 0.34, 0.05, 0.3, s * 1.08, 0.72, rearZ + 0.05);
  }

  return group;
}
