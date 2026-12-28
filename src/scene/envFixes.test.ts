import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Hugo 2026-12-26: "fix les inconvénients que tu viens de voir" —
// foliage too saturated at night, red ground halo excessive, car
// floating (contact shadow), G82 cockpit visor/dials, HUD at 960 px,
// debris hovering after a 160, headless-looking lamp pole.

const read = (name: string) =>
  readFileSync(new URL(name, import.meta.url), 'utf8');

test('Lago foliage is desaturated/cooled per condition, strongest at night', () => {
  const lago = read('./buildLago.ts');
  const desats = [...lago.matchAll(/uLeafDesat\.value = ([\d.]+)/g)].map((m) =>
    Number(m[1])
  );
  // night, snow, rain, frank daylight (was blue-hour dusk)
  assert.deepEqual(desats, [0.55, 0.45, 0.38, 0.08]);
  assert.ok(lago.includes('uLeafTint'));
  assert.ok(lago.includes("diffuseColor.rgb =\n               mix(diffuseColor.rgb, vec3(leafLuma), uLeafDesat) * uLeafTint;"));
  // Canopy env reflection contained (was full scene env = bright at night).
  assert.ok(lago.includes('envMapIntensity: 0.35'));
});

test('taillight ground halo is contained, wet streaks stay', () => {
  const ctrl = read('./BMWSceneController.ts');
  assert.ok(ctrl.includes("mode === 'full' ? 15"));
  assert.ok(ctrl.includes('Math.PI * 0.30'));
  assert.ok(!ctrl.includes("mode === 'full' ? 28"));
  const lago = read('./buildLago.ts');
  assert.ok(lago.includes('tailMat.opacity = 0.36'));
  assert.ok(!lago.includes('tailMat.opacity = 0.72'));
  // Wet reflection streaks still exist, narrower and longer.
  assert.ok(ctrl.includes('new THREE.PlaneGeometry(1.35, 6.4)'));
});

test('contact shadow: Highway gets per-tire patches like Lago', () => {
  const highway = read('./buildHighway.ts');
  assert.ok(highway.includes('updateCarWheelShadows(wheels'));
  assert.ok(highway.includes('map: textures.wheelShadow'));
});

test('cockpit eye sits lower and further back, gaze raised', () => {
  const loader = read('./loadGltfCar.ts');
  assert.ok(loader.includes('steer.y + 0.27'));
  assert.ok(loader.includes('steer.z - 0.58'));
  const ctrl = read('./BMWSceneController.ts');
  assert.ok(ctrl.includes('eye.y - 0.14'));
});

test('HUD dock scrolls and reserves the cluster column below lg', () => {
  const hud = read('../components/ShowroomHUD.tsx');
  assert.ok(hud.includes('max-h-[48vh] overflow-y-auto'));
  assert.ok(hud.includes('pr-[158px]'));
  const cluster = read('../components/MotorsportCluster.tsx');
  assert.ok(cluster.includes('h-[140px] w-[140px] lg:h-[196px]'));
  assert.ok(!cluster.includes('bottom-[260px]'));
});

test('detached panels get late settle damping, lamp head is readable', () => {
  const deformer = read('./meshDeformer.ts');
  assert.ok(deformer.includes('ageSec > 2.5'));
  assert.ok(deformer.includes('lateSettle ? 1.6 : 1.0'));
  const studio = read('./buildStudio.ts');
  assert.ok(studio.includes('new THREE.BoxGeometry(0.8, 0.17, 0.36)'));
});

test('Mac playtest env fixes: droplets, headlight hotspot, Lago day, gantry signs', () => {
  const skin = read('./jbeamGpuSkinning.ts');
  // Windshield droplets raise local glass alpha (were ~3% blend in cockpit).
  assert.ok(skin.includes('jbRainMask * 0.85'), 'droplet alpha on transparent glass (raised for rain/night cockpit)');
  assert.ok(skin.includes('diffuseColor.a < 0.72'), 'opaque trim untouched');

  const ctrl = read('./BMWSceneController.ts');
  // Headlight hotspot contained without touching bloom threshold 1.35.
  // Iteration 4: fill spot folded into the pair (165 = 140 +18%,
  // wider cone); one less spot paid by every lit fragment.
  assert.ok(ctrl.includes("mode === 'full' ? 165"), 'beam base with folded fill');
  assert.ok(!ctrl.includes('headlightFillSpot'), 'fill spot removed');
  const grade = read('./stradaGrade.ts');
  assert.ok(/1\.35/.test(grade), 'bloom threshold 1.35 kept');

  const lago = read('./buildLago.ts');
  // Day lifted, road/barrier contained.
  assert.ok(lago.includes('hemiLight.intensity = 1.45'), 'Lago frank-day hemi');
  assert.ok(lago.includes("color: '#8d97a1'"), 'rail no longer near-white');
  assert.ok(lago.includes('currentNight ? 0.68 : 0.22'), 'day road wetness contained');

  const highway = read('./buildHighway.ts');
  // Gantry sign: plain back (no mirrored EXIT), contained env wash.
  assert.ok(highway.includes('signBackMat'), 'plain sign back/edges');
  assert.ok(highway.includes('envMapIntensity: 0.25'), 'sign face env contained');
  assert.ok(highway.includes('c.width = 2048'), 'sign texture resolution up');
});
