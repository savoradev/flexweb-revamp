import test from 'node:test';
import assert from 'node:assert/strict';
import { SoftBodyCarPhysics } from './softBodyPhysics';
import {
  CAR_MODELS,
  CRASH_EXTENSION_SPEC,
  GRID_MAP_SPEC,
  IMPACT_TYPE_PRESETS,
  OFFSET40_LOW_TROLLEY,
  PERMANENT_OBSTACLE_LANES,
} from './carConfig';

/**
 * Hugo 2027-01-01: "ajouter un obstacle appeler 40 pourcentage offset
 * low donc le mur doit etre juste en dessous du capot quand je crash
 * et que sa sit en offset comme dans euro ncap", then supplied a
 * reference image: not a solid block, but a yellow wheeled MPDB-style
 * trolley with an open tube cage, ballast and a low honeycomb face.
 * True 40% overlap for the GT reference car, face top at 0.62 m,
 * advised 64 km/h, trolley rolls backward after impact.
 */

const SPEC = CRASH_EXTENSION_SPEC['offset40-low'];
const FACE = SPEC.primitives[0];

test('40% Offset Low: preset, lane and true 40% trolley alignment', () => {
  const preset = IMPACT_TYPE_PRESETS.find((p) => p.id === 'offset40-low');
  assert.ok(preset, 'preset exists');
  assert.equal(preset.label, '40% Offset Low');
  assert.equal(SPEC.advisedKmh, 64);
  // East end of the crash row, same 18 m rhythm after narrow-gate.
  assert.equal(PERMANENT_OBSTACLE_LANES['offset40-low'], 166);
  assert.equal(
    PERMANENT_OBSTACLE_LANES['offset40-low'] - PERMANENT_OBSTACLE_LANES['narrow-gate'],
    18
  );
  // True geometric 40% overlap for the GT reference car.
  const edgeX = FACE.cx - FACE.halfW;
  assert.ok(Math.abs(edgeX - OFFSET40_LOW_TROLLEY.edgeX) < 1e-9);
  const referenceOverlap =
    (OFFSET40_LOW_TROLLEY.referenceWidthM / 2 - edgeX) /
    OFFSET40_LOW_TROLLEY.referenceWidthM;
  assert.ok(Math.abs(referenceOverlap - 0.4) < 1e-9, `overlap ${referenceOverlap}`);
  assert.equal(OFFSET40_LOW_TROLLEY.lengthM, 3.8);
  assert.equal(OFFSET40_LOW_TROLLEY.widthM, 1.7);
  // Face front sits on the shared obstacle line.
  assert.ok(Math.abs(FACE.czOff - FACE.halfD) < 1e-9, 'face front at wallFrontZ');
  assert.equal(FACE.style, 'honeycomb');
  assert.ok(FACE.softness > 0 && FACE.softness < 1, 'deformable face');
});

test('40% Offset Low: barrier top stays below the hood on Golf, GT and SUV', () => {
  assert.equal(FACE.yMax, 0.62);
  for (const id of ['apex-classic-hatch', 'bmw-m4-gltf', 'bmw-x7-m60i'] as const) {
    const sim = new SoftBodyCarPhysics();
    sim.setVehicleModel(id);
    sim.reset();
    // Hood/nose leading-edge height: highest node in the front clip
    // centre band (the part that first reaches the barrier).
    const nose = sim.nodes.filter((n) => n.z > 2.0 && Math.abs(n.x) < 0.7);
    const hoodFront = sim.nodes.filter(
      (n) => n.zone === 'hoodFront' || n.zone === 'hoodRear'
    );
    const noseY = Math.max(...nose.map((n) => n.y));
    const hoodY = Math.max(...hoodFront.map((n) => n.y));
    assert.ok(
      FACE.yMax < noseY,
      `${id} barrier top ${FACE.yMax} must be below nose/hood edge ${noseY.toFixed(2)}`
    );
    assert.ok(FACE.yMax < hoodY - 0.2, `${id} hood ${hoodY.toFixed(2)} clears barrier`);
    const model = CAR_MODELS.find((m) => m.id === id)!;
    const overlap = (model.widthM / 2 - (FACE.cx - FACE.halfW)) / model.widthM;
    console.log(
      `[offset40-low] ${id} width=${model.widthM} overlap=${(overlap * 100).toFixed(0)}% ` +
        `noseY=${noseY.toFixed(2)} hoodY=${hoodY.toFixed(2)} barrierTop=${FACE.yMax}`
    );
  }
});

test('40% Offset Low 64 km/h: hood passes over, trolley rolls back, no detachment, dash pushed driver side', () => {
  const sim = new SoftBodyCarPhysics();
  sim.launchCrash(64, 1.0, 'offset40-low', 7, PERMANENT_OBSTACLE_LANES['offset40-low']);
  const wallZ = GRID_MAP_SPEC.wallFrontZ;
  let peakCrush = 0;
  let hoodOverBarrierM = 0;
  for (let f = 0; f < 600; f++) {
    sim.step(1 / 60);
    peakCrush = Math.max(peakCrush, sim.getTelemetry().frontalCrushCm);
    for (const n of sim.nodes) {
      if ((n.zone === 'hoodFront' || n.zone === 'hoodRear') && n.y > FACE.yMax) {
        hoodOverBarrierM = Math.max(hoodOverBarrierM, n.z - wallZ);
      }
    }
  }
  const t = sim.getTelemetry();
  const node = (iy: number, iz: number, ix: number) =>
    sim.nodes.find((n) => n.iy === iy && n.iz === iz && n.ix === ix)!;
  const shorten = (iy: number, ix: number) => {
    const a = node(iy, 4, ix);
    const b = node(iy, 6, ix);
    return (
      (Math.hypot(a.rx - b.rx, a.ry - b.ry, a.rz - b.rz) -
        Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)) *
      100
    );
  };
  const dashL = shorten(1, 4);
  const dashR = shorten(1, 0);
  const trolley = sim.getOffsetLowTrolleyState();
  console.log(
    `[offset40-low] 64km/h crush=${t.frontalCrushCm.toFixed(1)} peak=${peakCrush.toFixed(1)} ` +
      `hoodLift=${t.hoodPeakLiftCm.toFixed(1)} hoodOver=${hoodOverBarrierM.toFixed(2)}m ` +
      `yaw=${t.yawDeg.toFixed(1)} cabin=${t.cabinIntrusionCm.toFixed(1)} ` +
      `dashL=${dashL.toFixed(1)} dashR=${dashR.toFixed(1)} detached=${t.detachedParts} ` +
      `trolleyBack=${trolley.offsetZ.toFixed(2)}m peakV=${trolley.peakVelocityZ.toFixed(2)}m/s ` +
      `faceCrush=${(trolley.crushM * 100).toFixed(0)}cm wheelSpin=${trolley.wheelSpinRad.toFixed(1)}rad`
  );
  assert.ok(sim.hasImpacted, 'must impact');
  assert.ok(hoodOverBarrierM > 0.5, `hood passes over barrier by ${hoodOverBarrierM.toFixed(2)}m`);
  assert.ok(t.hoodPeakLiftCm >= 10, `hood folds up after passing over, lift ${t.hoodPeakLiftCm.toFixed(1)}cm`);
  assert.ok(peakCrush >= 30, `low structure crushes, peak ${peakCrush.toFixed(1)}cm`);
  assert.equal(t.detachedParts, 0, 'zero detached at 64');
  assert.ok(Math.abs(t.yawDeg) <= 30, `contained yaw ${t.yawDeg.toFixed(1)}deg`);
  assert.ok(t.cabinIntrusionCm <= 6, `cell preserved ${t.cabinIntrusionCm.toFixed(1)}cm`);
  assert.ok(dashL >= dashR + 1.0, `dashboard pushed driver side L=${dashL.toFixed(1)} R=${dashR.toFixed(1)}`);
  assert.ok(trolley.offsetZ >= 2 && trolley.offsetZ <= 9, `trolley rolls back credibly ${trolley.offsetZ.toFixed(2)}m`);
  assert.ok(trolley.peakVelocityZ >= 1.5 && trolley.peakVelocityZ <= 7.5, `trolley peak speed ${trolley.peakVelocityZ.toFixed(2)}m/s`);
  assert.equal(trolley.velocityZ, 0, 'trolley settles after rolling');
  assert.ok(trolley.crushM >= 0.06, `honeycomb crushes ${(trolley.crushM * 100).toFixed(0)}cm`);
  assert.ok(trolley.wheelSpinRad > 5, `wheels roll ${trolley.wheelSpinRad.toFixed(1)}rad`);
  // Repair/reset clean, trolley back on its start line.
  sim.reset();
  assert.equal(sim.getTelemetry().frontalCrushCm, 0, 'Repair crush');
  assert.equal(sim.getTelemetry().detachedParts, 0, 'Repair detached');
  assert.deepEqual(sim.getOffsetLowTrolleyState(), {
    active: true,
    offsetZ: 0,
    velocityZ: 0,
    crushM: 0,
    wheelSpinRad: 0,
    frameBendRad: 0,
    peakVelocityZ: 0,
  });
});

test('40% Offset Low: free drive detects the lane, 30 km/h detaches nothing', () => {
  const sim = new SoftBodyCarPhysics();
  sim.enableWorldObstacles = true;
  sim.spawnAt(PERMANENT_OBSTACLE_LANES['offset40-low'], GRID_MAP_SPEC.wallFrontZ - 30, 0);
  sim.setDrivingControls({ throttle: 1.0, brake: 0, steer: 0, handbrake: false });
  for (let f = 0; f < 300; f++) sim.step(1 / 60);
  assert.equal(sim.impactType, 'offset40-low', `free drive got ${sim.impactType}`);
  assert.ok(sim.hasImpacted, 'free drive must impact');
  assert.ok(sim.getOffsetLowTrolleyState().offsetZ > 0.5, 'free drive pushes trolley back');

  const slow = new SoftBodyCarPhysics();
  slow.launchCrash(30, 1.0, 'offset40-low', 7, PERMANENT_OBSTACLE_LANES['offset40-low']);
  for (let f = 0; f < 300; f++) slow.step(1 / 60);
  assert.equal(slow.getTelemetry().detachedParts, 0, '30 km/h zero detached');
});
