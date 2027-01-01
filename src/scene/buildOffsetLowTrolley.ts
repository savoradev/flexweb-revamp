import * as THREE from 'three';
import {
  GRID_MAP_SPEC,
  OFFSET40_LOW_TROLLEY,
  OFFSET40_LOW_WALL,
  PERMANENT_OBSTACLE_LANES,
} from './carConfig';
import type {
  MdbTrolleyState,
  OffsetLowTrolleyState,
  OffsetLowWallState,
} from './softBodyPhysics';

/**
 * Hugo 2027-01-01 reference image: the 40% Offset Low obstacle is a
 * yellow mobile deformable-barrier trolley. Original procedural
 * geometry (no copied game asset): open welded tube cage, four steel
 * wheels, black ballast blocks and a blue/grey honeycomb face whose
 * top stays at 0.62 m, below the hood.
 *
 * Local frame: x is lane-local (+X driver side), z=0 is the impact
 * face on GRID_MAP_SPEC.wallFrontZ, +Z runs into the trolley.
 */
export interface OffsetLowTrolleyVisual {
  group: THREE.Group;
  update: (state: OffsetLowTrolleyState | null) => void;
}

export interface SideLowTrolleyVisual {
  group: THREE.Group;
  update: (state: MdbTrolleyState | null) => void;
}

export interface OffsetLowWallVisual {
  group: THREE.Group;
  update: (state: OffsetLowWallState | null) => void;
}

function honeycombTexture(disposables: Array<{ dispose: () => void }>): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 192;
  const g = canvas.getContext('2d')!;
  g.fillStyle = '#7f97a8';
  g.fillRect(0, 0, canvas.width, canvas.height);
  const cellW = 32;
  const cellH = 24;
  for (let y = 0; y < canvas.height / cellH; y++) {
    for (let x = 0; x < canvas.width / cellW; x++) {
      const px = x * cellW;
      const py = y * cellH;
      const shade = (x + y) % 2 === 0 ? '#8fa9ba' : '#71899b';
      g.fillStyle = shade;
      g.fillRect(px + 2, py + 2, cellW - 4, cellH - 4);
      g.strokeStyle = 'rgba(35,48,58,0.72)';
      g.lineWidth = 3;
      g.strokeRect(px + 2, py + 2, cellW - 4, cellH - 4);
      g.fillStyle = 'rgba(226,238,246,0.20)';
      g.fillRect(px + 5, py + 4, cellW - 10, 3);
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  disposables.push(tex);
  return tex;
}

interface LowTrolleyPose {
  group: THREE.Group;
  /** Place the trolley body centre at world (x, z) with yaw rotY. */
  setPose: (
    x: number,
    z: number,
    rotY: number,
    crushM: number,
    wheelSpinRad: number,
    frameBendRad?: number
  ) => void;
}

function buildLowTrolley(
  disposables: Array<{ dispose: () => void }>,
  name: string
): LowTrolleyPose {
  const spec = OFFSET40_LOW_TROLLEY;
  const group = new THREE.Group();
  group.name = name;

  const body = new THREE.Group();
  body.name = 'OffsetLowTrolleyBody';
  group.add(body);

  const yellowMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#e5a812'),
    roughness: 0.46,
    metalness: 0.28,
  });
  const darkMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#20242a'),
    roughness: 0.72,
    metalness: 0.35,
  });
  const ballastMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#111418'),
    roughness: 0.88,
    metalness: 0.12,
  });
  const tireMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#15171a'),
    roughness: 0.92,
    metalness: 0.02,
  });
  const rimMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#9aa1a8'),
    roughness: 0.42,
    metalness: 0.72,
  });
  const honeycombMat = new THREE.MeshStandardMaterial({
    map: honeycombTexture(disposables),
    color: new THREE.Color('#d7e4ec'),
    roughness: 0.58,
    metalness: 0.42,
  });
  disposables.push(yellowMat, darkMat, ballastMat, tireMat, rimMat, honeycombMat);

  const x0 = spec.edgeX;
  const x1 = spec.edgeX + spec.widthM;
  const z0 = spec.faceDepthM;
  const z1 = spec.lengthM;
  const yLow = 0.2;
  const yHigh = spec.frameTopY - 0.035;

  // Welded square-tube cage as one instanced mesh. Each instance is
  // a unit box stretched between two points, so the whole open frame
  // costs one draw call.
  const tubeSegments: Array<[THREE.Vector3, THREE.Vector3, number]> = [];
  const tube = (
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    thickness = 0.07
  ) => {
    tubeSegments.push([
      new THREE.Vector3(ax, ay, az),
      new THREE.Vector3(bx, by, bz),
      thickness,
    ]);
  };

  const postZ = [z0, 1.25, 1.95, 2.65, 3.35, z1];
  for (const x of [x0 + 0.035, x1 - 0.035]) {
    tube(x, yLow, z0, x, yLow, z1, 0.075);
    tube(x, yHigh, z0, x, yHigh, z1, 0.075);
    for (const z of postZ) tube(x, yLow, z, x, yHigh, z, 0.07);
    // One restrained rear diagonal; Hugo's reference cage is mostly
    // open rectangles, not a dense truss.
    tube(x, yLow, 2.65, x, yHigh, z1, 0.045);
  }
  for (const z of postZ) {
    tube(x0, yHigh, z, x1, yHigh, z);
    tube(x0, yLow, z, x1, yLow, z, 0.06);
  }
  // Rear face frame and face-support diagonals.
  tube(x0, yLow, z1, x1, yHigh, z1, 0.05);
  tube(x1, yLow, z1, x0, yHigh, z1, 0.05);
  tube(x0 + 0.05, yLow, z0, x0 + 0.05, 0.12, 0.08, 0.055);
  tube(x1 - 0.05, yLow, z0, x1 - 0.05, 0.12, 0.08, 0.055);
  tube(x0 + 0.05, yHigh, z0, x0 + 0.05, spec.faceYMax - 0.04, 0.08, 0.055);
  tube(x1 - 0.05, yHigh, z0, x1 - 0.05, spec.faceYMax - 0.04, 0.08, 0.055);

  const tubeGeo = new THREE.BoxGeometry(1, 1, 1);
  const tubes = new THREE.InstancedMesh(tubeGeo, yellowMat, tubeSegments.length);
  tubes.name = 'OffsetLowTrolleyTubeCage';
  tubes.castShadow = true;
  tubes.receiveShadow = true;
  const dummy = new THREE.Object3D();
  const up = new THREE.Vector3(0, 1, 0);
  const dir = new THREE.Vector3();
  tubeSegments.forEach(([a, b, thickness], i) => {
    dir.subVectors(b, a);
    const len = dir.length();
    dummy.position.copy(a).add(b).multiplyScalar(0.5);
    dummy.quaternion.setFromUnitVectors(up, dir.normalize());
    dummy.scale.set(thickness, len, thickness);
    dummy.updateMatrix();
    tubes.setMatrixAt(i, dummy.matrix);
  });
  tubes.instanceMatrix.needsUpdate = true;
  tubes.computeBoundingSphere();
  body.add(tubes);
  disposables.push(tubeGeo);

  const addBox = (
    material: THREE.Material,
    w: number, h: number, d: number,
    x: number, y: number, z: number
  ): THREE.Mesh => {
    const geo = new THREE.BoxGeometry(w, h, d);
    disposables.push(geo);
    const mesh = new THREE.Mesh(geo, material);
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    body.add(mesh);
    return mesh;
  };

  // Honeycomb face, pivoted at its rear mounting plate so crush
  // scaling recedes the strike face exactly like the physics state.
  const faceH = spec.faceYMax - spec.faceYMin;
  const faceGeo = new THREE.BoxGeometry(spec.widthM, faceH, spec.faceDepthM);
  faceGeo.translate(0, 0, -spec.faceDepthM / 2);
  disposables.push(faceGeo);
  const honeycomb = new THREE.Mesh(faceGeo, honeycombMat);
  honeycomb.name = 'OffsetLowHoneycombFace';
  honeycomb.position.set(
    spec.edgeX + spec.widthM / 2,
    (spec.faceYMin + spec.faceYMax) / 2,
    spec.faceDepthM
  );
  honeycomb.castShadow = true;
  honeycomb.receiveShadow = true;
  body.add(honeycomb);

  // Steel backing plate and black ballast masses inside the cage.
  addBox(darkMat, spec.widthM - 0.06, faceH - 0.04, 0.07,
    spec.edgeX + spec.widthM / 2, (spec.faceYMin + spec.faceYMax) / 2, spec.faceDepthM + 0.035);
  addBox(ballastMat, 0.92, 0.24, 1.15, spec.edgeX + spec.widthM / 2, 0.34, 2.05);
  addBox(ballastMat, 0.78, 0.3, 0.62, spec.edgeX + spec.widthM / 2, 0.38, 3.28);

  // Axles and four rolling steel wheels. Wheel groups spin around X;
  // dark rim holes make the rotation readable in captures/replay.
  const wheels: THREE.Group[] = [];
  const tireGeo = new THREE.CylinderGeometry(spec.wheelRadiusM, spec.wheelRadiusM, spec.wheelWidthM, 28);
  tireGeo.rotateZ(Math.PI / 2);
  const rimGeo = new THREE.CylinderGeometry(0.165, 0.165, spec.wheelWidthM + 0.012, 24);
  rimGeo.rotateZ(Math.PI / 2);
  const hubGeo = new THREE.CylinderGeometry(0.055, 0.055, spec.wheelWidthM + 0.035, 14);
  hubGeo.rotateZ(Math.PI / 2);
  const holeGeo = new THREE.CylinderGeometry(0.032, 0.032, spec.wheelWidthM + 0.04, 10);
  holeGeo.rotateZ(Math.PI / 2);
  const axleGeo = new THREE.CylinderGeometry(0.035, 0.035, spec.widthM - 0.02, 12);
  axleGeo.rotateZ(Math.PI / 2);
  disposables.push(tireGeo, rimGeo, hubGeo, holeGeo, axleGeo);

  for (const axleZ of [spec.frontAxleZ, spec.rearAxleZ]) {
    const axle = new THREE.Mesh(axleGeo, darkMat);
    axle.position.set(spec.edgeX + spec.widthM / 2, spec.wheelRadiusM, axleZ);
    axle.castShadow = true;
    group.add(axle);
    for (const x of [spec.edgeX + 0.06, spec.edgeX + spec.widthM - 0.06]) {
      const wheel = new THREE.Group();
      wheel.name = 'OffsetLowTrolleyWheel';
      wheel.position.set(x, spec.wheelRadiusM, axleZ);
      const tire = new THREE.Mesh(tireGeo, tireMat);
      tire.castShadow = true;
      tire.receiveShadow = true;
      wheel.add(tire);
      const rim = new THREE.Mesh(rimGeo, rimMat);
      rim.castShadow = true;
      wheel.add(rim);
      const hub = new THREE.Mesh(hubGeo, darkMat);
      wheel.add(hub);
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2;
        const hole = new THREE.Mesh(holeGeo, darkMat);
        hole.position.set(0, Math.cos(a) * 0.104, Math.sin(a) * 0.104);
        wheel.add(hole);
      }
      group.add(wheel);
      wheels.push(wheel);
    }
  }

  // Local body centre (face width centre x length centre); setPose
  // offsets the group origin so the caller thinks in body centres.
  const centreX = spec.edgeX + spec.widthM / 2;
  const centreZ = spec.lengthM / 2;
  return {
    group,
    setPose(x, z, rotY, crushM, wheelSpinRad, frameBendRad = 0) {
      group.rotation.y = rotY;
      const cos = Math.cos(rotY);
      const sin = Math.sin(rotY);
      group.position.set(
        x - (centreX * cos + centreZ * sin),
        0,
        z - (-centreX * sin + centreZ * cos)
      );
      honeycomb.scale.z = Math.max(0.22, 1 - crushM / spec.faceDepthM);
      honeycomb.scale.y = 1 + Math.min(0.08, crushM * 0.12);
      body.rotation.x = -frameBendRad;
      body.position.y = Math.min(0.012, crushM * 0.02);
      for (const wheel of wheels) {
        wheel.rotation.x = wheelSpinRad;
      }
    },
  };
}

export function buildOffsetLowTrolley(
  disposables: Array<{ dispose: () => void }>
): OffsetLowTrolleyVisual {
  const spec = OFFSET40_LOW_TROLLEY;
  const trolley = buildLowTrolley(disposables, 'Obstacle_offset40-low_trolley');
  const centreX = PERMANENT_OBSTACLE_LANES['offset40-low'] + spec.edgeX + spec.widthM / 2;
  const centreZ = GRID_MAP_SPEC.wallFrontZ + spec.lengthM / 2;
  trolley.setPose(centreX, centreZ, 0, 0, 0);
  return {
    group: trolley.group,
    update(state: OffsetLowTrolleyState | null) {
      trolley.setPose(
        centreX,
        centreZ + (state?.offsetZ ?? 0),
        0,
        state?.crushM ?? 0,
        state?.wheelSpinRad ?? 0,
        state?.frameBendRad ?? 0
      );
    },
  };
}

/**
 * Side Impact Low trolley: the same yellow cage rotated so its
 * honeycomb face points at the parked car's driver side (-X) and
 * the body trails east. Parked at its spawn pose between tests.
 */
export function buildSideLowTrolley(
  disposables: Array<{ dispose: () => void }>
): SideLowTrolleyVisual {
  const trolley = buildLowTrolley(disposables, 'Obstacle_side-impact-low_trolley');
  return {
    group: trolley.group,
    update(state: MdbTrolleyState | null) {
      if (!state) return;
      // Local +Z (into the body) -> world +X; rolling toward the
      // face is local -Z, hence the negated wheel spin.
      trolley.setPose(
        state.x,
        state.z,
        Math.PI / 2,
        state.crushM,
        -state.wheelSpinRad
      );
    },
  };
}

/**
 * 40% Offset Low Wall: fixed concrete block carrying the same low
 * honeycomb face as the trolley. No wheels, no recoil — only the
 * face crushes (scale toward its steel backing plate).
 */
export function buildOffsetLowWall(
  disposables: Array<{ dispose: () => void }>
): OffsetLowWallVisual {
  const spec = OFFSET40_LOW_WALL;
  const group = new THREE.Group();
  group.name = 'Obstacle_offset40-low-wall';
  group.position.set(
    PERMANENT_OBSTACLE_LANES['offset40-low-wall'],
    0,
    GRID_MAP_SPEC.wallFrontZ
  );

  const concreteMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#8b9299'),
    roughness: 0.88,
    metalness: 0.04,
  });
  const concreteDarkMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#6e757c'),
    roughness: 0.92,
    metalness: 0.03,
  });
  const steelMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#2b3036'),
    roughness: 0.55,
    metalness: 0.55,
  });
  const hazardMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#e5a812'),
    roughness: 0.5,
    metalness: 0.15,
  });
  const honeycombMat = new THREE.MeshStandardMaterial({
    map: honeycombTexture(disposables),
    color: new THREE.Color('#d7e4ec'),
    roughness: 0.58,
    metalness: 0.42,
  });
  disposables.push(concreteMat, concreteDarkMat, steelMat, hazardMat, honeycombMat);

  const addBox = (
    material: THREE.Material,
    w: number, h: number, d: number,
    x: number, y: number, z: number
  ): THREE.Mesh => {
    const geo = new THREE.BoxGeometry(w, h, d);
    disposables.push(geo);
    const mesh = new THREE.Mesh(geo, material);
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
    return mesh;
  };

  const cx = spec.edgeX + spec.faceWidthM / 2;
  const blockCz = spec.faceDepthM + spec.blockDepthM / 2;
  // Foundation slab + main concrete block (top = face top, 0.62 m,
  // so the hood passes over the whole wall).
  addBox(concreteDarkMat, spec.blockWidthM + 0.36, 0.09, spec.blockDepthM + 0.55,
    cx, 0.045, blockCz - 0.2);
  addBox(concreteMat, spec.blockWidthM, spec.blockTopY, spec.blockDepthM,
    cx, spec.blockTopY / 2, blockCz);
  // Slightly proud top cap + hazard stripe along the top front edge
  // so the low wall reads as a fixed barrier, not a kerb.
  addBox(concreteDarkMat, spec.blockWidthM + 0.05, 0.05, spec.blockDepthM + 0.05,
    cx, spec.blockTopY + 0.025, blockCz);
  for (let i = 0; i < 7; i++) {
    addBox(i % 2 === 0 ? hazardMat : steelMat,
      spec.blockWidthM / 7 - 0.03, 0.09, 0.05,
      cx - spec.blockWidthM / 2 + ((i + 0.5) * spec.blockWidthM) / 7,
      spec.blockTopY + 0.025, spec.faceDepthM - 0.04);
  }
  // Anchor bolts / steel end plates tying face to block.
  for (const sx of [-1, 1] as const) {
    addBox(steelMat, 0.07, spec.faceYMax - spec.faceYMin, spec.faceDepthM + 0.1,
      cx + sx * (spec.faceWidthM / 2 + 0.035),
      (spec.faceYMin + spec.faceYMax) / 2, spec.faceDepthM / 2);
  }

  // Honeycomb face, pivoted at its rear mounting plate.
  const faceH = spec.faceYMax - spec.faceYMin;
  const faceGeo = new THREE.BoxGeometry(spec.faceWidthM, faceH, spec.faceDepthM);
  faceGeo.translate(0, 0, -spec.faceDepthM / 2);
  disposables.push(faceGeo);
  const honeycomb = new THREE.Mesh(faceGeo, honeycombMat);
  honeycomb.name = 'OffsetLowWallHoneycombFace';
  honeycomb.position.set(cx, (spec.faceYMin + spec.faceYMax) / 2, spec.faceDepthM);
  honeycomb.castShadow = true;
  honeycomb.receiveShadow = true;
  group.add(honeycomb);
  addBox(steelMat, spec.faceWidthM - 0.06, faceH - 0.04, 0.07,
    cx, (spec.faceYMin + spec.faceYMax) / 2, spec.faceDepthM + 0.035);

  return {
    group,
    update(state: OffsetLowWallState | null) {
      const crushM = state?.crushM ?? 0;
      honeycomb.scale.z = Math.max(0.22, 1 - crushM / spec.faceDepthM);
      honeycomb.scale.y = 1 + Math.min(0.08, crushM * 0.12);
    },
  };
}
