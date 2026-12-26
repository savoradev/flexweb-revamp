import test from 'node:test';
import assert from 'node:assert/strict';
import { SoftBodyCarPhysics } from './softBodyPhysics';
import {
  GRABBER_MAX_DRAG_M,
  GRABBER_MAX_FORCE_N,
  applyGrabberForce,
  clampGrabTarget,
  grabberSpringForce,
  pickNodeAlongRay,
} from './nodeGrabber';

function pullNode(
  sim: SoftBodyCarPhysics,
  iy: number,
  iz: number,
  ix: number,
  dx: number,
  dy: number,
  dz: number,
  holdSec = 1.2
) {
  const node = sim.getNode(iy, iz, ix);
  const start = { x: node.x, y: node.y, z: node.z };
  const cabinStart = { x: sim.cabinCenterX, y: sim.cabinCenterY, z: sim.cabinCenterZ };
  const target = { x: start.x + dx, y: start.y + dy, z: start.z + dz };
  sim.externalForceHook = () => {
    applyGrabberForce(node, target);
  };
  assert.equal(sim.wakeForExternalInteraction(), true);
  let maxNodeSpeed = 0;
  for (let f = 0; f < holdSec * 60; f++) {
    sim.step(1 / 60);
    for (const n of sim.nodes) {
      maxNodeSpeed = Math.max(maxNodeSpeed, Math.hypot(n.vx, n.vy, n.vz));
    }
  }
  const disp = Math.hypot(node.x - start.x, node.y - start.y, node.z - start.z);
  const cabinDisp = Math.hypot(
    sim.cabinCenterX - cabinStart.x,
    sim.cabinCenterY - cabinStart.y,
    sim.cabinCenterZ - cabinStart.z
  );
  return { node, start, disp, cabinDisp, maxNodeSpeed };
}

function releaseAndSettle(sim: SoftBodyCarPhysics) {
  sim.externalForceHook = null;
  sim.endExternalInteraction();
  for (let f = 0; f < 240; f++) sim.step(1 / 60);
}

test('grabber picking finds the node under the ray and misses empty space', () => {
  const sim = new SoftBodyCarPhysics();
  sim.reset();
  const fender = sim.getNode(1, 2, 4);
  const pick = pickNodeAlongRay(
    sim.nodes,
    { x: fender.x + 4, y: fender.y + 1, z: fender.z },
    { x: -4, y: -1, z: 0 }
  );
  assert.equal(pick?.nodeId, fender.id);
  const miss = pickNodeAlongRay(sim.nodes, { x: 0, y: 8, z: 0 }, { x: 0, y: 1, z: 0 });
  assert.equal(miss, null);
});

test('grabber target clamp and force cap are hard limits', () => {
  const clamped = clampGrabTarget({ x: 10, y: -5, z: 0 }, { x: 0, y: 1, z: 0 });
  assert.ok(Math.hypot(clamped.x, clamped.y - 1, clamped.z) <= GRABBER_MAX_DRAG_M + 1e-9);
  assert.ok(clamped.y >= 0.06);
  const sim = new SoftBodyCarPhysics();
  const node = sim.getNode(1, 2, 2);
  const f = grabberSpringForce(node, { x: node.x + 5, y: node.y + 5, z: node.z });
  assert.ok(Math.hypot(f.x, f.y, f.z) <= GRABBER_MAX_FORCE_N + 1e-9);
});

test('grabber pulls hood and fender nodes into real deformation without exploding', () => {
  const hoodSim = new SoftBodyCarPhysics();
  hoodSim.reset();
  const hood = pullNode(hoodSim, 1, 1, 2, 0, 0.9, 0);
  assert.ok(hood.disp > 0.15, `hood node should lift >15cm, got ${hood.disp.toFixed(3)}m`);
  assert.ok(hood.maxNodeSpeed < 12, `no explosion: max node speed ${hood.maxNodeSpeed.toFixed(1)}`);
  assert.ok(hoodSim.nodes.every((n) => Number.isFinite(n.x + n.y + n.z)));

  const fenderSim = new SoftBodyCarPhysics();
  fenderSim.reset();
  const fender = pullNode(fenderSim, 1, 2, 4, 0.9, 0.25, 0);
  assert.ok(fender.disp > 0.25, `fender node should pull >25cm, got ${fender.disp.toFixed(3)}m`);
  assert.ok(
    fender.cabinDisp < fender.disp * 0.6,
    `panel must deform more than the car slides (cabin ${fender.cabinDisp.toFixed(2)} vs node ${fender.disp.toFixed(2)})`
  );
  assert.ok(fender.maxNodeSpeed < 12);
});

test('release lets physics settle and Repair restores the clean car', () => {
  const sim = new SoftBodyCarPhysics();
  sim.reset();
  const { node, start } = pullNode(sim, 1, 2, 4, 0.9, 0.25, 0);
  releaseAndSettle(sim);
  assert.equal(sim.phase, 'settled');
  assert.ok(sim.nodes.every((n) => Number.isFinite(n.x + n.y + n.z) && n.y >= 0.05));
  sim.reset();
  assert.equal(sim.phase, 'idle');
  assert.ok(Math.hypot(node.x - start.x, node.y - start.y, node.z - start.z) < 0.01);
  assert.equal(sim.externalInteractionActive, false);
});

test('grabber works on a settled 64 km/h wreck and wakes it', () => {
  const sim = new SoftBodyCarPhysics();
  sim.launchCrash(64, 1.0, 'full');
  for (let f = 0; f < 300; f++) sim.step(1 / 60);
  assert.equal(sim.phase, 'settled');
  const { disp, maxNodeSpeed } = pullNode(sim, 1, 8, 2, 0, 0.7, -0.5);
  assert.ok(disp > 0.08, `wreck rear node should move, got ${disp.toFixed(3)}m`);
  assert.ok(maxNodeSpeed < 15, `wreck grab must not explode (${maxNodeSpeed.toFixed(1)} m/s)`);
  assert.ok(sim.nodes.every((n) => Number.isFinite(n.x + n.y + n.z)));
});

test('grabber cannot hijack a crash launch approach', () => {
  const sim = new SoftBodyCarPhysics();
  sim.launchCrash(64, 30, 'full');
  assert.ok(sim.phase === 'accelerating' || sim.phase === 'cruising');
  assert.equal(sim.wakeForExternalInteraction(), false);
  assert.equal(sim.externalInteractionActive, false);
});
