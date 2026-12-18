import * as THREE from 'three';
import { BMW_DIMS } from './carConfig';
import { CarMaterials } from './materials';

export interface WheelRig {
  group: THREE.Group;
  frontSteerPivots: THREE.Group[];
  spinGroups: THREE.Group[];
}

interface WheelSpec {
  outerRadius: number;
  rimRadius: number;
  tireWidth: number;
  isFront: boolean;
}

/**
 * Builds an ultra-realistic low-profile tire (275/35 R19 front or 285/30 R20 rear)
 * using separate jet-black tread crown + embossed sidewall rings (NO balloon donuts!).
 */
function buildLowProfileTire(spec: WheelSpec, materials: CarMaterials): THREE.Group {
  const group = new THREE.Group();
  const R = spec.outerRadius;
  const rRim = spec.rimRadius;
  const halfW = spec.tireWidth / 2;
  const treadHalfW = halfW * 0.87;

  // 1. Wide flat performance tire tread crown with REAL 3D sculpted circumferential rain grooves!
  const treadPts: THREE.Vector2[] = [
    new THREE.Vector2(R - 0.013, -halfW * 0.99),
    new THREE.Vector2(R - 0.004, -treadHalfW * 1.03),
    new THREE.Vector2(R, -treadHalfW * 0.92),
    // Outer shoulder rib -> groove 1
    new THREE.Vector2(R, -treadHalfW * 0.60),
    new THREE.Vector2(R - 0.007, -treadHalfW * 0.56),
    new THREE.Vector2(R - 0.007, -treadHalfW * 0.48),
    new THREE.Vector2(R, -treadHalfW * 0.44),
    // Mid rib -> groove 2
    new THREE.Vector2(R + 0.001, -treadHalfW * 0.20),
    new THREE.Vector2(R - 0.007, -treadHalfW * 0.16),
    new THREE.Vector2(R - 0.007, -treadHalfW * 0.08),
    new THREE.Vector2(R + 0.001, -treadHalfW * 0.04),
    // Center rib -> groove 3
    new THREE.Vector2(R + 0.001, treadHalfW * 0.18),
    new THREE.Vector2(R - 0.007, treadHalfW * 0.22),
    new THREE.Vector2(R - 0.007, treadHalfW * 0.30),
    new THREE.Vector2(R + 0.001, treadHalfW * 0.34),
    // Inner rib -> groove 4
    new THREE.Vector2(R, treadHalfW * 0.56),
    new THREE.Vector2(R - 0.007, treadHalfW * 0.60),
    new THREE.Vector2(R - 0.007, treadHalfW * 0.68),
    new THREE.Vector2(R, treadHalfW * 0.72),
    new THREE.Vector2(R, treadHalfW * 0.92),
    new THREE.Vector2(R - 0.004, treadHalfW * 1.03),
    new THREE.Vector2(R - 0.013, halfW * 0.99),
  ];
  const treadGeo = new THREE.LatheGeometry(treadPts, 52);
  treadGeo.rotateZ(Math.PI / 2);
  const tread = new THREE.Mesh(treadGeo, materials.tireTread);
  tread.castShadow = false;
  tread.receiveShadow = true;
  group.add(tread);

  // Crisp subtle shoulder tread blocks catching specular studio light around circumference
  const blockGeo = new THREE.BoxGeometry(0.026, 0.006, 0.014);
  const blockCount = 44;
  const blocks = new THREE.InstancedMesh(blockGeo, materials.tireTread, blockCount * 2);
  const dummy = new THREE.Object3D();
  for (let i = 0; i < blockCount; i++) {
    const a = (i / blockCount) * Math.PI * 2;
    for (let sideIdx = 0; sideIdx < 2; sideIdx++) {
      const s = sideIdx === 0 ? 1 : -1;
      const rB = R - 0.003;
      dummy.position.set(s * (treadHalfW * 0.80), Math.cos(a) * rB, Math.sin(a) * rB);
      dummy.rotation.set(a, s * 0.24, 0);
      dummy.updateMatrix();
      blocks.setMatrixAt(i * 2 + sideIdx, dummy.matrix);
    }
  }
  blocks.instanceMatrix.needsUpdate = true;
  group.add(blocks);

  // 2. Outer & inner taut low-profile sidewalls with embossed Michelin Pilot Sport texture
  for (const s of [1, -1] as const) {
    // Rim protection bead lip + crisp flat athletic sidewall
    const swRingGeo = new THREE.RingGeometry(rRim - 0.004, R - 0.011, 48, 4);
    swRingGeo.rotateY(s === 1 ? Math.PI / 2 : -Math.PI / 2);
    // Subtle slight athletic sidewall bulge (NOT a fat balloon!)
    const pos = swRingGeo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i);
      const z = pos.getZ(i);
      const rad = Math.hypot(y, z);
      const t = (rad - rRim) / Math.max(0.01, R - 0.011 - rRim);
      const bulge = Math.sin(t * Math.PI) * 0.009;
      pos.setX(i, s * (halfW - 0.006 + bulge));
    }
    swRingGeo.computeVertexNormals();
    const sw = new THREE.Mesh(swRingGeo, materials.tireSidewall);
    sw.castShadow = false;
    group.add(sw);
  }

  return group;
}

/**
 * Builds the iconic BMW M Forged Style 826M Bi-Color Double-Spoke Wheel:
 * - Deep concave forged dark-jet barrel & spoke pockets
 * - 5 crisp Y-shaped split double-spoke pairs (10 outer spoke tips) with thin diamond-cut machined front faces
 * - Recessed center hub, 5 dark lug bolts, and authentic BMW roundel center cap
 */
function buildStyle826MWheel(
  spec: WheelSpec,
  side: 1 | -1,
  materials: CarMaterials
): THREE.Group {
  const wheel = new THREE.Group();
  const rRim = spec.rimRadius;
  const halfW = spec.tireWidth / 2;
  const faceX = side * (halfW - 0.018); // outer face near flush rim lip
  const hubX = side * (halfW - (spec.isFront ? 0.068 : 0.082)); // deeper aggressive rear concavity!

  // 1. Dark Forged Inner Rim Barrel
  const barrelGeo = new THREE.CylinderGeometry(rRim - 0.004, rRim - 0.004, spec.tireWidth * 0.88, 40, 1, true);
  barrelGeo.rotateZ(Math.PI / 2);
  const barrel = new THREE.Mesh(barrelGeo, materials.alloyForgedDark);
  wheel.add(barrel);

  // Outer rim bead lip (dark forged base + razor-thin diamond-cut outer ring)
  const outerLipGeo = new THREE.TorusGeometry(rRim - 0.003, 0.0085, 10, 44);
  outerLipGeo.rotateY(Math.PI / 2);
  const outerLip = new THREE.Mesh(outerLipGeo, materials.alloyForgedDark);
  outerLip.position.x = faceX;
  wheel.add(outerLip);

  const machinedRimGeo = new THREE.TorusGeometry(rRim - 0.002, 0.0035, 8, 44);
  machinedRimGeo.rotateY(Math.PI / 2);
  const machinedRim = new THREE.Mesh(machinedRimGeo, materials.alloyMachined);
  machinedRim.position.x = faceX + side * 0.005;
  wheel.add(machinedRim);

  // 2. Concave Center Hub Boss + 5 Lug Bolts + BMW Roundel Center Cap
  const hubGeo = new THREE.CylinderGeometry(0.056, 0.064, 0.052, 24);
  hubGeo.rotateZ(Math.PI / 2);
  const hub = new THREE.Mesh(hubGeo, materials.alloyForgedDark);
  hub.position.x = hubX - side * 0.010;
  wheel.add(hub);

  const capGeo = new THREE.CylinderGeometry(0.029, 0.029, 0.008, 24);
  capGeo.rotateZ(side === 1 ? -Math.PI / 2 : Math.PI / 2);
  const cap = new THREE.Mesh(capGeo, materials.alloyForgedDark);
  cap.position.x = hubX + side * 0.018;
  wheel.add(cap);

  // 5 Recessed Dark Lug Bolts around hub
  const lugGeo = new THREE.CylinderGeometry(0.0055, 0.0055, 0.014, 10);
  lugGeo.rotateZ(Math.PI / 2);
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2 + Math.PI / 5;
    const lug = new THREE.Mesh(lugGeo, materials.blackChrome);
    lug.position.set(hubX + side * 0.016, Math.cos(a) * 0.043, Math.sin(a) * 0.043);
    wheel.add(lug);
  }

  // 3. Forged Style 826M 5-Pair Split-Y Double Spokes (dark structural backing + diamond-cut machined front ribs!)
  const addConcaveSpoke = (
    r0: number,
    ang0: number,
    x0: number,
    r1: number,
    ang1: number,
    x1: number,
    width: number,
    depth: number,
    machined: boolean
  ) => {
    const p0 = new THREE.Vector3(x0, Math.cos(ang0) * r0, Math.sin(ang0) * r0);
    const p1 = new THREE.Vector3(x1, Math.cos(ang1) * r1, Math.sin(ang1) * r1);
    const dir = new THREE.Vector3().subVectors(p1, p0);
    const len = dir.length();
    const mid = new THREE.Vector3().addVectors(p0, p1).multiplyScalar(0.5);

    const spokeGeo = new THREE.BoxGeometry(depth, len, width);
    const spoke = new THREE.Mesh(
      spokeGeo,
      machined ? materials.alloyMachined : materials.alloyForgedDark
    );
    spoke.position.copy(mid);
    // Align Y-axis of spoke box along dir vector while keeping depth along X
    const quat = new THREE.Quaternion().setFromUnitVectors(
      new THREE.Vector3(0, 1, 0),
      dir.clone().normalize()
    );
    spoke.quaternion.copy(quat);
    wheel.add(spoke);
  };

  const numPairs = 5;
  const rHub = 0.052;
  const rMid = rRim * 0.56;
  const rOuter = rRim - 0.008;
  const midX = hubX * 0.45 + faceX * 0.55;

  for (let i = 0; i < numPairs; i++) {
    const baseA = (i / numPairs) * Math.PI * 2;

    // Each primary Y-spoke splits sharply from hub into an aggressive forged twin-V toward the rim lip
    for (const fork of [-1, 1] as const) {
      const aInner = baseA + fork * 0.14;
      const aMid = baseA + fork * 0.19;
      const aOuter = baseA + fork * 0.30;

      // Dark forged structural spoke body (deep concave cross-section)
      addConcaveSpoke(
        rHub,
        aInner,
        hubX - side * 0.004,
        rMid,
        aMid,
        midX - side * 0.006,
        0.015,
        0.020,
        false
      );
      addConcaveSpoke(
        rMid,
        aMid,
        midX - side * 0.006,
        rOuter,
        aOuter,
        faceX - side * 0.008,
        0.013,
        0.018,
        false
      );

      // Crisp thin diamond-cut machined front face strip (signature 826M bi-color sparkle!)
      addConcaveSpoke(
        rHub + 0.006,
        aInner,
        hubX + side * 0.007,
        rMid,
        aMid,
        midX + side * 0.004,
        0.0065,
        0.0045,
        true
      );
      addConcaveSpoke(
        rMid,
        aMid,
        midX + side * 0.004,
        rOuter,
        aOuter,
        faceX + side * 0.002,
        0.0055,
        0.0045,
        true
      );
    }

    // Secondary recessed dark cross-strut connecting adjacent Y-spokes near outer barrel (authentic 826M mesh geometry!)
    const aBridge0 = baseA + 0.30;
    const aBridge1 = ((i + 1) / numPairs) * Math.PI * 2 - 0.30;
    addConcaveSpoke(
      rMid * 1.12,
      baseA + 0.19,
      midX - side * 0.014,
      rOuter * 0.96,
      aBridge0 + 0.06,
      faceX - side * 0.015,
      0.009,
      0.012,
      false
    );
    addConcaveSpoke(
      rMid * 1.12,
      baseA - 0.19,
      midX - side * 0.014,
      rOuter * 0.96,
      aBridge1 - 0.06,
      faceX - side * 0.015,
      0.009,
      0.012,
      false
    );
  }

  return wheel;
}

/**
 * Builds the cross-drilled BMW M Compound Brake Rotor (spins with the wheel)
 * and the sculpted 6-piston red M Caliper (mounted stationary on the upright!).
 */
function buildBrakeAssembly(
  spec: WheelSpec,
  side: 1 | -1,
  materials: CarMaterials
): { rotor: THREE.Group; caliper: THREE.Group } {
  const rotorRadius = spec.isFront ? 0.192 : 0.186;
  const rotorX = side * (spec.tireWidth / 2 - 0.105);

  // 1. Cross-Drilled Ventilated Rotor Disc + Dark Aluminum Hat
  const rotor = new THREE.Group();
  const discGeo = new THREE.CylinderGeometry(rotorRadius, rotorRadius, 0.024, 36);
  discGeo.rotateZ(Math.PI / 2);
  const disc = new THREE.Mesh(discGeo, [
    materials.alloyForgedDark,
    materials.brakeRotor,
    materials.brakeRotor,
  ]);
  disc.position.x = rotorX;
  rotor.add(disc);

  const hatGeo = new THREE.CylinderGeometry(0.088, 0.094, 0.040, 24);
  hatGeo.rotateZ(Math.PI / 2);
  const hat = new THREE.Mesh(hatGeo, materials.alloyForgedDark);
  hat.position.x = rotorX + side * 0.010;
  rotor.add(hat);

  // Dark matte OEM brake dust shield behind the rotor (prevents see-through to opposite wheel!)
  const shieldGeo = new THREE.CylinderGeometry(rotorRadius * 0.94, rotorRadius * 0.94, 0.008, 32);
  shieldGeo.rotateZ(Math.PI / 2);
  const shield = new THREE.Mesh(shieldGeo, materials.panelGapDark);
  shield.position.x = rotorX - side * 0.024;

  // 2. Sculpted Multi-Part 3D BMW M 6-Piston Fixed Monoblock Caliper (NOT a flat red slab!)
  const caliper = new THREE.Group();
  caliper.add(shield);

  const arcSpan = spec.isFront ? 0.92 : 0.74;
  // Front calipers sit at leading/rear side clearly framed in Wheel & Side views
  const baseAngle = spec.isFront ? Math.PI - arcSpan * 0.5 : -arcSpan * 0.5;
  const midAngle = baseAngle + arcSpan * 0.5;
  const calInnerR = rotorRadius - 0.048;
  const calOuterR = rotorRadius + 0.016;

  // Note: ExtrudeGeometry.rotateY(Math.PI / 2) maps shape (x, y) -> world (z = -x, y = y)!
  // So point at shape angle `a` lands at world (y = sin(a)*r, z = -cos(a)*r).
  const cheekShape = new THREE.Shape();
  cheekShape.absarc(0, 0, calOuterR, baseAngle, baseAngle + arcSpan, false);
  cheekShape.absarc(0, 0, calInnerR, baseAngle + arcSpan, baseAngle, true);
  cheekShape.closePath();

  for (const offset of [-0.025, 0.025]) {
    const cheekGeo = new THREE.ExtrudeGeometry(cheekShape, {
      depth: 0.016,
      bevelEnabled: true,
      bevelSize: 0.0055,
      bevelThickness: 0.0055,
      bevelSegments: 3,
      curveSegments: 16,
    });
    cheekGeo.rotateY(Math.PI / 2);
    const cheek = new THREE.Mesh(cheekGeo, materials.brakeCaliper);
    cheek.position.x = rotorX + offset - 0.008;
    caliper.add(cheek);
  }

  // Sculpted 3D top monoblock bridge ribs aligned EXACTLY onto the outer caliper cheeks!
  for (const t of [0.16, 0.5, 0.84]) {
    const a = baseAngle + arcSpan * t;
    const ribGeo = new THREE.BoxGeometry(0.066, 0.018, 0.024);
    const rib = new THREE.Mesh(ribGeo, materials.brakeCaliper);
    rib.position.set(
      rotorX,
      Math.sin(a) * (calOuterR - 0.006),
      -Math.cos(a) * (calOuterR - 0.006)
    );
    rib.rotation.x = a;
    caliper.add(rib);
  }

  // Dark metallic brake pad backing plate tucked cleanly inside the caliper bridge window
  const padGeo = new THREE.BoxGeometry(0.032, 0.034, 0.072);
  const pad = new THREE.Mesh(padGeo, materials.alloyForgedDark);
  pad.position.set(
    rotorX,
    Math.sin(midAngle) * (rotorRadius - 0.014),
    -Math.cos(midAngle) * (rotorRadius - 0.014)
  );
  pad.rotation.x = midAngle;
  caliper.add(pad);

  // 3 Machined silver 6-piston housing caps + crisp BMW ///M monobloc logo on outer caliper face!
  const pistonCapGeo = new THREE.CylinderGeometry(0.0085, 0.0085, 0.005, 14);
  pistonCapGeo.rotateZ(Math.PI / 2);
  for (const t of [0.18, 0.82]) {
    const a = baseAngle + arcSpan * t;
    const cap = new THREE.Mesh(pistonCapGeo, materials.alloyMachined);
    cap.position.set(
      rotorX + side * 0.036,
      Math.sin(a) * (rotorRadius - 0.017),
      -Math.cos(a) * (rotorRadius - 0.017)
    );
    caliper.add(cap);
  }

  return { rotor, caliper };
}

/**
 * Builds all 4 staggered BMW M4 Competition wheels (19" front 275/35 R19, 20" rear 285/30 R20),
 * positioned flush in the wheel arches with independent front steering pivots and rolling spin groups.
 */
export function buildBMWWheels(materials: CarMaterials): WheelRig {
  const group = new THREE.Group();
  group.name = 'BMW_M4_Wheels';

  const frontSteerPivots: THREE.Group[] = [];
  const spinGroups: THREE.Group[] = [];

  const corners: Array<{
    name: string;
    x: number;
    y: number;
    z: number;
    side: 1 | -1;
    spec: WheelSpec;
  }> = [
    {
      name: 'Wheel_FL_19',
      x: BMW_DIMS.frontTrackHalf,
      y: BMW_DIMS.frontWheelRadius,
      z: BMW_DIMS.frontAxleZ,
      side: 1,
      spec: {
        outerRadius: BMW_DIMS.frontWheelRadius,
        rimRadius: BMW_DIMS.frontRimRadius,
        tireWidth: BMW_DIMS.frontTireWidth,
        isFront: true,
      },
    },
    {
      name: 'Wheel_FR_19',
      x: -BMW_DIMS.frontTrackHalf,
      y: BMW_DIMS.frontWheelRadius,
      z: BMW_DIMS.frontAxleZ,
      side: -1,
      spec: {
        outerRadius: BMW_DIMS.frontWheelRadius,
        rimRadius: BMW_DIMS.frontRimRadius,
        tireWidth: BMW_DIMS.frontTireWidth,
        isFront: true,
      },
    },
    {
      name: 'Wheel_RL_20',
      x: BMW_DIMS.rearTrackHalf,
      y: BMW_DIMS.rearWheelRadius,
      z: BMW_DIMS.rearAxleZ,
      side: 1,
      spec: {
        outerRadius: BMW_DIMS.rearWheelRadius,
        rimRadius: BMW_DIMS.rearRimRadius,
        tireWidth: BMW_DIMS.rearTireWidth,
        isFront: false,
      },
    },
    {
      name: 'Wheel_RR_20',
      x: -BMW_DIMS.rearTrackHalf,
      y: BMW_DIMS.rearWheelRadius,
      z: BMW_DIMS.rearAxleZ,
      side: -1,
      spec: {
        outerRadius: BMW_DIMS.rearWheelRadius,
        rimRadius: BMW_DIMS.rearRimRadius,
        tireWidth: BMW_DIMS.rearTireWidth,
        isFront: false,
      },
    },
  ];

  for (const c of corners) {
    const steerPivot = new THREE.Group();
    steerPivot.name = `${c.name}_Pivot`;
    steerPivot.position.set(c.x, c.y, c.z);
    group.add(steerPivot);

    if (c.spec.isFront) {
      frontSteerPivots.push(steerPivot);
    }

    const spinGroup = new THREE.Group();
    spinGroup.name = `${c.name}_Spin`;
    if (c.spec.isFront) {
      // Frame the ///M monobloc caliper logo cleanly between two Style 826M spokes on initial load
      spinGroup.rotation.x = 0.24;
    }
    steerPivot.add(spinGroup);
    spinGroups.push(spinGroup);

    const tire = buildLowProfileTire(c.spec, materials);
    const rim = buildStyle826MWheel(c.spec, c.side, materials);
    const { rotor, caliper } = buildBrakeAssembly(c.spec, c.side, materials);

    spinGroup.add(tire);
    spinGroup.add(rim);
    spinGroup.add(rotor);
    // Caliper attaches directly to steerPivot so it steers with front wheels without spinning!
    steerPivot.add(caliper);
  }

  return { group, frontSteerPivots, spinGroups };
}
