import test from 'node:test';
import assert from 'node:assert/strict';
import { SoftBodyCarPhysics } from './softBodyPhysics';
import {
  ThrowableKind,
  createThrowable,
  stepThrowables,
  supportHeight,
  throwSpeedForPower,
} from './throwables';

/** Mirror of the controller wiring: props step in the solver hook while
 *  external interaction is live, at frame rate otherwise. */
function runWithCar(
  sim: SoftBodyCarPhysics,
  body: ReturnType<typeof createThrowable>,
  seconds: number
) {
  const env = {
    groundY: () => 0,
    carNodes: sim.nodes,
    onCarContact: () => sim.wakeForExternalInteraction(),
  };
  sim.externalForceHook = (h) => stepThrowables([body], h, env);
  const rest = sim.nodes.map((n) => ({ x: n.x, y: n.y, z: n.z }));
  let maxNodeDisp = 0;
  let maxNodeSpeed = 0;
  for (let f = 0; f < seconds * 60; f++) {
    if (sim.phase === 'impact') sim.step(1 / 60);
    else stepThrowables([body], 1 / 60, env);
    sim.nodes.forEach((n, i) => {
      maxNodeDisp = Math.max(
        maxNodeDisp,
        Math.hypot(n.x - rest[i].x, n.y - rest[i].y, n.z - rest[i].z)
      );
      maxNodeSpeed = Math.max(maxNodeSpeed, Math.hypot(n.vx, n.vy, n.vz));
    });
  }
  return { maxNodeDisp, maxNodeSpeed };
}

function throwAtNode(
  kind: ThrowableKind,
  power: number,
  from: { x: number; y: number; z: number },
  iy: number,
  iz: number,
  ix: number
) {
  const sim = new SoftBodyCarPhysics();
  sim.reset();
  const tn = sim.getNode(iy, iz, ix);
  const speed = throwSpeedForPower(power);
  const d = { x: tn.x - from.x, y: tn.y - from.y, z: tn.z - from.z };
  const dl = Math.hypot(d.x, d.y, d.z);
  const t = dl / speed;
  const body = createThrowable(kind, from, {
    x: (d.x / dl) * speed,
    y: (d.y / dl) * speed + 0.5 * 9.81 * t,
    z: (d.z / dl) * speed,
  });
  const result = runWithCar(sim, body, 3);
  return { sim, body, ...result };
}

test('throw speed scales with charge power', () => {
  assert.equal(throwSpeedForPower(0), 6);
  assert.equal(throwSpeedForPower(1), 28);
  assert.ok(throwSpeedForPower(0.65) > 19 && throwSpeedForPower(0.65) < 21);
});

test('wheel bounces and rolls credibly on the ground, rock bounces heavy and stops sooner', () => {
  const wheel = createThrowable('wheel', { x: 0, y: 2.2, z: 0 }, { x: 7, y: 3, z: 0 }, { x: 0, y: 0, z: -6 });
  const rock = createThrowable('rock', { x: 0, y: 2.2, z: 0 }, { x: 7, y: 3, z: 0 }, { x: 0, y: 0, z: -6 });
  let wheelBouncePeak = 0;
  let rockBouncePeak = 0;
  let wheelBounced = false;
  let rockBounced = false;
  let prevWheelVy = wheel.vy;
  let prevRockVy = rock.vy;
  for (let f = 0; f < 360; f++) {
    stepThrowables([wheel, rock], 1 / 60, { groundY: () => 0, carNodes: null });
    if (prevWheelVy < 0 && wheel.vy > 0.5) wheelBounced = true;
    if (prevRockVy < 0 && rock.vy > 0.5) rockBounced = true;
    if (wheelBounced) wheelBouncePeak = Math.max(wheelBouncePeak, wheel.y);
    if (rockBounced) rockBouncePeak = Math.max(rockBouncePeak, rock.y);
    prevWheelVy = wheel.vy;
    prevRockVy = rock.vy;
    assert.ok(wheel.y >= supportHeight(wheel) - 0.02, 'wheel never sinks through ground');
    assert.ok(rock.y >= supportHeight(rock) - 0.02, 'rock never sinks through ground');
  }
  assert.ok(wheelBounced && rockBounced, 'both bounce');
  assert.ok(wheelBouncePeak > rockBouncePeak, 'tire bounces higher than rock');
  assert.ok(wheel.x > rock.x + 3, `wheel rolls further (${wheel.x.toFixed(1)} vs ${rock.x.toFixed(1)} m)`);
  assert.ok(Math.hypot(rock.vx, rock.vz) < 0.6, 'rock nearly stopped after 6 s');
});

test('crate and cone settle and sleep on the ground', () => {
  for (const kind of ['crate', 'cone'] as ThrowableKind[]) {
    const body = createThrowable(kind, { x: 0, y: 1.6, z: 0 }, { x: 3, y: 1, z: 0 });
    for (let f = 0; f < 480; f++) {
      stepThrowables([body], 1 / 60, { groundY: () => 0, carNodes: null });
    }
    assert.equal(body.sleeping, true, `${kind} sleeps`);
    assert.ok(Math.abs(body.y - supportHeight(body)) < 0.03, `${kind} rests on ground`);
  }
});

test('rock thrown at the hood deforms the cage, cone barely dents it (mass matters)', () => {
  const rock = throwAtNode('rock', 0.65, { x: 3.2, y: 1.9, z: 5.2 }, 1, 1, 2);
  assert.ok(
    rock.maxNodeDisp > 0.025,
    `rock should dent hood >2.5cm, got ${(rock.maxNodeDisp * 100).toFixed(1)}cm`
  );
  assert.ok(rock.sim.nodes.every((n) => Number.isFinite(n.x + n.y + n.z)));
  const cone = throwAtNode('cone', 0.65, { x: 3.2, y: 1.9, z: 5.2 }, 1, 1, 2);
  assert.ok(
    cone.maxNodeDisp < rock.maxNodeDisp,
    `4 kg cone dents less than 30 kg rock (${(cone.maxNodeDisp * 100).toFixed(1)} vs ${(rock.maxNodeDisp * 100).toFixed(1)} cm)`
  );
});

test('wheel thrown at the fender deforms softbody and does not explode the cage', () => {
  const { sim, maxNodeDisp, maxNodeSpeed } = throwAtNode(
    'wheel', 0.65, { x: 4, y: 1.4, z: 3.5 }, 1, 2, 4
  );
  assert.ok(maxNodeDisp > 0.04, `fender deformation >4cm, got ${(maxNodeDisp * 100).toFixed(1)}cm`);
  assert.ok(maxNodeSpeed < 20, `no explosion (max node ${maxNodeSpeed.toFixed(1)} m/s)`);
  assert.ok(sim.nodes.every((n) => Number.isFinite(n.x + n.y + n.z) && n.y >= 0.04));
});

test('stronger throw deforms more than a weak throw', () => {
  const weak = throwAtNode('rock', 0.15, { x: 3.2, y: 1.9, z: 5.2 }, 1, 1, 2);
  const strong = throwAtNode('rock', 1, { x: 3.2, y: 1.9, z: 5.2 }, 1, 1, 2);
  assert.ok(
    strong.maxNodeDisp >= weak.maxNodeDisp,
    `full power ${(strong.maxNodeDisp * 100).toFixed(1)}cm >= weak ${(weak.maxNodeDisp * 100).toFixed(1)}cm`
  );
});
