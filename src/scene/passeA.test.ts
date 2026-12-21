import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  sampleLocalHullPoints,
  sampleBoxHullPoints,
  computeRotatedMinLocalY,
  computeExactGroundCentroidY,
  getDetachedPartRestAngles,
  resolvePoleCylinderBounce,
} from './debrisGrounding';
import {
  getModelWheelFitment,
  computeArchSafeWheelPose,
  computeTireOuterProtrusionM,
} from './wheelFitment';
import type { CarModelId } from './carConfig';

function makeRotationMatrix(rx: number, ry: number, rz: number): THREE.Matrix4 {
  const euler = new THREE.Euler(rx, ry, rz, 'YXZ');
  return new THREE.Matrix4().makeRotationFromEuler(euler);
}

test('debrisGrounding: U-shaped curved bumper hull places lowest vertex flush on ground across arbitrary orientations', () => {
  // Build a realistic U-shaped front bumper fascia centered around local origin
  const verts: number[] = [];
  for (let i = 0; i <= 24; i++) {
    const t = (i / 24) * 2 - 1; // -1 .. +1 across width
    const x = t * 0.92;
    const z = 0.28 - t * t * 0.48; // wraps backward around fenders
    for (const y of [-0.18, 0.0, 0.22]) {
      verts.push(x, y, z);
    }
  }
  const arr = new Float32Array(verts);
  const hull = sampleLocalHullPoints([arr], 48);
  assert.ok(hull.length >= 18, `expected rich extremal hull, got ${hull.length / 3} pts`);

  const orientations: Array<[number, number, number]> = [
    [0, 0, 0],
    [0.35, 1.1, -0.2],
    [Math.PI / 2, 0.4, 0.15],
    [-0.8, 2.3, 0.65],
    [Math.PI, -1.7, 0.4],
  ];

  const terrainY = 0.12;
  const skin = 0.006;

  for (const [rx, ry, rz] of orientations) {
    const mat = makeRotationMatrix(rx, ry, rz);
    const centroidY = computeExactGroundCentroidY(terrainY, hull, mat.elements, skin);

    // Brute-force verify EVERY vertex of the original curved bumper!
    let trueMinWorldY = Infinity;
    const v = new THREE.Vector3();
    for (let i = 0; i < arr.length; i += 3) {
      v.set(arr[i], arr[i + 1], arr[i + 2]).applyMatrix4(mat);
      const wy = centroidY + v.y;
      if (wy < trueMinWorldY) trueMinWorldY = wy;
    }

    // Zero hover (> +1.5cm) and zero ground penetration (< -0.5cm)
    assert.ok(
      trueMinWorldY >= terrainY - 0.005 && trueMinWorldY <= terrainY + skin + 0.012,
      `orientation (${rx.toFixed(2)},${ry.toFixed(2)},${rz.toFixed(2)}) minWorldY=${trueMinWorldY.toFixed(4)} expected near ${(terrainY + skin).toFixed(4)}`
    );
  }
});

test('debrisGrounding: box hull for rigid anchors (headlights/mirrors) rests exact on ground', () => {
  const hull = sampleBoxHullPoints(-0.14, -0.09, -0.18, 0.14, 0.09, 0.18);
  assert.equal(hull.length, 24);
  const mat = makeRotationMatrix(0.5, 0.9, -0.4);
  const minLocalY = computeRotatedMinLocalY(hull, mat.elements);
  assert.ok(minLocalY < -0.1, `rotated box should have negative minLocalY, got ${minLocalY}`);
  const cy = computeExactGroundCentroidY(0, hull, mat.elements, 0.005);
  assert.ok(Math.abs(cy + minLocalY - 0.005) < 1e-6);
});

test('debrisGrounding: rest angles lay front/rear fascias flat painted-side up and side panels flat on broad face', () => {
  const bumperRest = getDetachedPartRestAngles('bumper_F', 0.4, -0.3);
  assert.ok(Math.abs(bumperRest.targetRx - -Math.PI * 0.5) < 1e-6);
  assert.equal(bumperRest.targetRz, 0);

  const grilleRest = getDetachedPartRestAngles('grille_F', -0.25, 0.2);
  assert.ok(Math.abs(grilleRest.targetRx - -Math.PI * 0.5) < 1e-6);
  assert.equal(grilleRest.targetRz, 0);

  const rearBumperRest = getDetachedPartRestAngles('bumper_R', 0.2, 0.1);
  assert.ok(Math.abs(rearBumperRest.targetRx - Math.PI * 0.5) < 1e-6);
  assert.equal(rearBumperRest.targetRz, 0);

  const doorRest = getDetachedPartRestAngles('door_L_hinge', 0.1, 0.4);
  assert.ok(Math.abs(Math.abs(doorRest.targetRz) - Math.PI * 0.5) < 1e-6);

  const hoodRest = getDetachedPartRestAngles('hood_latch', 0.2, -0.1);
  assert.equal(hoodRest.targetRx, 0);
  assert.equal(hoodRest.targetRz, 0);
});

test('debrisGrounding: resolvePoleCylinderBounce pushes overlapping debris cleanly out of pole and deflects velocity', () => {
  const poleX = 0;
  const poleZ = 100.2;
  const combinedRadius = 0.42;
  const state = { x: 0.08, z: 100.05, vx: 0.2, vz: 8.0 };

  const hit = resolvePoleCylinderBounce(state, poleX, poleZ, combinedRadius, 0.3);
  assert.equal(hit, true);

  const distAfter = Math.hypot(state.x - poleX, state.z - poleZ);
  assert.ok(
    Math.abs(distAfter - combinedRadius) < 1e-5,
    `expected distance ${combinedRadius}, got ${distAfter}`
  );
  // Velocity must now point outward from the pole (normal dot v >= 0)
  const nx = (state.x - poleX) / distAfter;
  const nz = (state.z - poleZ) / distAfter;
  const vnAfter = state.vx * nx + state.vz * nz;
  assert.ok(vnAfter >= 0, `expected outward normal velocity, got ${vnAfter}`);

  // Non-overlapping piece must remain untouched
  const far = { x: 2.0, z: 100.2, vx: -1, vz: 0 };
  assert.equal(resolvePoleCylinderBounce(far, poleX, poleZ, combinedRadius), false);
  assert.equal(far.x, 2.0);
});

test('wheelFitment: all 3 models clear fender arch at max left/right steer, bump compression, and crash deformation', () => {
  const models: Array<{ id: CarModelId; radius: number }> = [
    { id: 'bmw-m4-gltf', radius: 0.345 },
    { id: 'bmw-m4-f82', radius: 0.342 },
    { id: 'bmw-x7-m60i', radius: 0.388 },
  ];

  const maxRawSteerRad = (28 * Math.PI) / 180;

  for (const { id, radius } of models) {
    const spec = getModelWheelFitment(id);
    for (const side of [1, -1] as const) {
      // 1. Straight-ahead baseline outer edge
      const straight = computeArchSafeWheelPose({
        modelId: id,
        isFront: true,
        side,
        radius,
        rawSteerRad: 0,
        rawCamberRad: 0,
        bumpCompressionM: 0,
        isDeformed: false,
        suspensionCollapsed: false,
      });
      const straightEdge = computeTireOuterProtrusionM(
        straight,
        side,
        radius,
        spec.frontHalfWidthM
      );
      assert.ok(
        straightEdge < spec.frontHalfWidthM,
        `${id} straight stance should sit slightly inside nominal fender lip`
      );

      // 2. Full left AND full right steering lock + full bump compression
      for (const dir of [-1, 1] as const) {
        const steered = computeArchSafeWheelPose({
          modelId: id,
          isFront: true,
          side,
          radius,
          rawSteerRad: dir * maxRawSteerRad,
          rawCamberRad: 0,
          bumpCompressionM: 0.14, // extreme bump
          isDeformed: false,
          suspensionCollapsed: false,
        });

        // Bump must be capped strictly at maxBumpTravelM
        assert.ok(
          steered.clampedBumpM <= spec.maxBumpTravelM + 1e-6,
          `${id} bump compression ${steered.clampedBumpM} exceeded cap ${spec.maxBumpTravelM}`
        );

        // Outer protrusion at max lock must stay tightly bounded (<= straight + 1.5 cm)
        const steeredEdge = computeTireOuterProtrusionM(
          steered,
          side,
          radius,
          spec.frontHalfWidthM
        );
        assert.ok(
          steeredEdge <= spec.frontHalfWidthM + 0.015,
          `${id} side=${side} dir=${dir} steeredEdge=${steeredEdge.toFixed(4)} > safe limit ${(spec.frontHalfWidthM + 0.015).toFixed(4)}`
        );
      }

      // 3. Ackermann geometry: outer wheel steers less than inner wheel
      const innerLeft = computeArchSafeWheelPose({
        modelId: id,
        isFront: true,
        side: 1,
        radius,
        rawSteerRad: maxRawSteerRad,
        rawCamberRad: 0,
        bumpCompressionM: 0,
        isDeformed: false,
        suspensionCollapsed: false,
      });
      const outerRight = computeArchSafeWheelPose({
        modelId: id,
        isFront: true,
        side: -1,
        radius,
        rawSteerRad: maxRawSteerRad,
        rawCamberRad: 0,
        bumpCompressionM: 0,
        isDeformed: false,
        suspensionCollapsed: false,
      });
      assert.ok(
        Math.abs(outerRight.steerRad) < Math.abs(innerLeft.steerRad),
        `${id} outer wheel must steer less than inner wheel (Ackermann)`
      );

      // 4. Post-crash deformation: vertical excursion capped + extra inboard tuck
      const crashed = computeArchSafeWheelPose({
        modelId: id,
        isFront: true,
        side,
        radius,
        rawSteerRad: 0,
        rawCamberRad: 0,
        bumpCompressionM: 0.20,
        isDeformed: true,
        suspensionCollapsed: false,
      });
      assert.ok(crashed.clampedBumpM <= spec.postCrashMaxUpM + 1e-6);
      assert.ok(
        Math.abs(crashed.localOffsetX) > Math.abs(straight.localOffsetX),
        `${id} post-crash intact wheel should tuck slightly further inboard`
      );
    }
  }
});
