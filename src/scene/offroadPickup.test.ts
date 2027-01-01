import test from 'node:test';
import assert from 'node:assert/strict';
import { SoftBodyCarPhysics } from './softBodyPhysics';
import {
  OFFROAD_PICKUP_VF_SETTINGS,
  VehicleFundamentalsSim,
  getVehicleVFSettings,
} from './vehicleFundamentals';
import { CAR_MODELS, DEFAULT_SUSPENSION_TUNING } from './carConfig';
import { getModelWheelFitment } from './wheelFitment';

/**
 * Apex Off-Road Pickup (2027-01-01): twin-turbo V6 450 PS / 691 N·m,
 * 10-speed auto, 4x4 42/58, 2,650 kg, 37-inch all-terrain tires,
 * 185 km/h limiter. Axles at the measured arch centres of the
 * prepared model (front z=1.417, rear z=-2.266 after loader
 * normalisation, wheelbase 3.68 m).
 */

const DT = 1 / 60;
const tuning = { ...DEFAULT_SUSPENSION_TUNING };

test('Off-Road Pickup: garage entry and VF settings sanity', () => {
  const model = CAR_MODELS.find((m) => m.id === 'apex-offroad-pickup')!;
  assert.ok(model, 'garage entry exists');
  assert.equal(model.variant, 'offroad');
  assert.equal(model.name, 'Apex Off-Road Pickup');
  assert.equal(model.lengthM, 5.91);
  assert.equal(model.widthM, 2.23);
  assert.equal(model.frontSignal, null, 'dedicated indicator optics');
  const s = getVehicleVFSettings('apex-offroad-pickup');
  assert.equal(s, OFFROAD_PICKUP_VF_SETTINGS);
  assert.equal(s.mass, 2650);
  assert.equal(s.engine.maxTorque, 691);
  assert.equal(s.gearbox.gearRatios.length, 10, '10-speed auto');
  assert.ok(
    Math.abs(s.frontAxle.driveShare + s.rearAxle.driveShare - 1) < 1e-9,
    'drive shares sum to 1'
  );
  assert.equal(s.frontAxle.driveShare, 0.42);
  assert.equal(s.speedLimit, 185);
  assert.ok(
    Math.abs(s.frontAxle.position - s.rearAxle.position - 3.683) < 0.01,
    `wheelbase ${(s.frontAxle.position - s.rearAxle.position).toFixed(3)} m`
  );
  assert.equal(s.frontAxle.wheelRadius, 0.465);
  const fit = getModelWheelFitment('apex-offroad-pickup');
  assert.equal(fit.frontHalfWidthM, 0.176);
  assert.equal(fit.maxBumpTravelM, s.maxBumpTravelM);
});

test('Off-Road Pickup: 0-100 km/h near the real truck (~5.7 s)', () => {
  const sim = new VehicleFundamentalsSim(OFFROAD_PICKUP_VF_SETTINGS);
  sim.resetPose(0, 0, 0, 0, 0.1, 0, 0, 0);
  let t = 0;
  let out: ReturnType<typeof sim.step> | undefined;
  while (t < 20) {
    out = sim.step(
      DT,
      { throttle: 1, brake: 0, steer: 0, handbrake: false },
      tuning,
      () => 0,
      500,
      -500,
      5000
    );
    t += DT;
    if (out.speedForward >= 27.78) break;
  }
  console.log(`[offroad-pickup] 0-100 in ${t.toFixed(2)} s`);
  assert.ok(t > 5.1 && t < 6.3, `0-100 in ${t.toFixed(2)} s (target ~5.7)`);
});

test('Off-Road Pickup: top speed held at the 185 km/h limiter', () => {
  const sim = new VehicleFundamentalsSim(OFFROAD_PICKUP_VF_SETTINGS);
  sim.resetPose(0, 0, 0, 0, 0.1, 0, 0, 0);
  let peak = 0;
  for (let t = 0; t < 90; t += DT) {
    const out = sim.step(
      DT,
      { throttle: 1, brake: 0, steer: 0, handbrake: false },
      tuning,
      () => 0,
      500,
      -500,
      5000
    );
    peak = Math.max(peak, out.speedForward * 3.6);
  }
  console.log(`[offroad-pickup] top speed ${peak.toFixed(1)} km/h`);
  assert.ok(peak > 175 && peak < 192, `top speed ${peak.toFixed(1)} km/h`);
});

test('Off-Road Pickup: offset40 64 km/h crush, no detachment, no NaN, one wreck', () => {
  const sim = new SoftBodyCarPhysics();
  sim.setVehicleModel('apex-offroad-pickup');
  assert.equal(sim.isSuvFrame, true, 'heavy-duty frame class like the SUV');
  sim.launchCrash(64, 1.0, 'offset40', 7);
  let peakCrush = 0;
  for (let f = 0; f < 300; f++) {
    sim.step(DT);
    peakCrush = Math.max(peakCrush, sim.getTelemetry().frontalCrushCm);
  }
  const t = sim.getTelemetry();
  console.log(
    `[offroad-pickup] offset40 64 crush peak=${peakCrush.toFixed(1)}cm ` +
      `final=${t.frontalCrushCm.toFixed(1)}cm detached=${t.detachedParts} ` +
      `peakG=${t.peakG.toFixed(1)} cabinIntrusion=${t.cabinIntrusionCm.toFixed(1)}cm`
  );
  assert.ok(peakCrush > 10, `frontal crush ${peakCrush.toFixed(1)} cm`);
  assert.equal(t.detachedParts, 0, 'nothing tears off at 64 km/h');
  for (const n of sim.nodes) {
    assert.ok(
      Number.isFinite(n.x) && Number.isFinite(n.y) && Number.isFinite(n.z),
      'no NaN node positions'
    );
  }
  // One connected wreck: every node stays within a sane radius of the
  // cabin (no part flung away from the body).
  const cx = sim.cabinCenterX;
  const cy = sim.cabinCenterY;
  const cz = sim.cabinCenterZ;
  for (const n of sim.nodes) {
    const d = Math.hypot(n.x - cx, n.y - cy, n.z - cz);
    assert.ok(d < 6, `node ${d.toFixed(2)} m from cabin (wreck must stay connected)`);
  }
});
