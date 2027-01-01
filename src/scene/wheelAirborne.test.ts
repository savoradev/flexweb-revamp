import test from 'node:test';
import assert from 'node:assert/strict';
import { SoftBodyCarPhysics } from './softBodyPhysics';
import { SUSPENSION_LANES_SPEC } from './carConfig';

// Hugo 2026-12-31: "les roues reste accroché au sol et ça fait buguer
// la carrosserie" (reported on Downhill, fixed as a general physics
// bug, validated here on the remaining Grid + Forest maps after
// Downhill/Lago/Highway removal). Cause: the driving hub Y always
// followed wheelGroundY even airborne, so the visual wheel stretched
// metres below its arch (measured up to 19.7 m on the old Cascade)
// and rendered glued to the ground. Hub must hang at droop.
test('wheels hang at droop airborne, never glued to ground (Grid lanes)', () => {
  const corners: Array<[boolean, 1 | -1, number, number, number]> = [
    [true, 1, 0.8, 0.34, 1.45],
    [true, -1, -0.8, 0.34, 1.45],
    [false, 1, 0.8, 0.34, -1.4],
    [false, -1, -0.8, 0.34, -1.4],
  ];
  for (const id of ['whoops', 'drop', 'ribs']) {
    const lane = SUSPENSION_LANES_SPEC.find((l) => l.id === id)!;
    const sim = new SoftBodyCarPhysics();
    sim.enableWorldObstacles = true;
    sim.setVehicleModel('bmw-m4-gltf');
    sim.teleportFreeDrive(lane.laneX, 0, 0);
    sim.setDrivingControls({ throttle: 1, brake: 0, handbrake: false, steer: 0 });
    let airFrames = 0;
    let maxStretch = 0;
    for (let i = 0; i < 60 * 20; i++) {
      sim.step(1 / 60);
      const p = sim.livePose;
      corners.forEach(([f, side, bx, by, bz], c) => {
        const hub = sim.getWheelHubState(f, side, bx, by, bz);
        const sprung = p.y - 0.65 + p.ry * bx + p.fy * bz;
        maxStretch = Math.max(maxStretch, by + sprung - hub.worldY);
        if (!sim.wheelGrounded[c]) {
          airFrames++;
          assert.equal(sim.wheelLoadN[c], 0, `${id} airborne load zero`);
        }
      });
    }
    assert.ok(airFrames > 10, `${id} really leaves the ground (${airFrames})`);
    assert.ok(maxStretch < 0.25, `${id} wheel below arch max ${maxStretch.toFixed(2)} m`);
  }
});
