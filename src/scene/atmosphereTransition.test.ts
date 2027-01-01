import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ATMOSPHERE_TRANSITION_SEC,
  AtmosphereBlender,
  atmosphereEase,
  gridLampLevel,
} from './atmosphereTransition';

// Hugo: changing weather or day/night must be SEEN — clouds covering the
// sky, light dropping, rain starting — over ~2.8 s (5 s read slow/grey
// in Mac playtest), and the Grid needs
// lamps at night. These tests pin the blender contract every rig relies
// on: exact settled state, monotone approach, interruption with no jump.

test('easing: smoothstep bounds and midpoint', () => {
  assert.equal(atmosphereEase(0), 0);
  assert.equal(atmosphereEase(1), 1);
  assert.equal(atmosphereEase(0.5), 0.5);
  assert.equal(atmosphereEase(-2), 0);
  assert.equal(atmosphereEase(3), 1);
  // Frank start (playtest: slow/grey): first 10% of time already
  // covers >5% of value, symmetric settle, monotone.
  assert.ok(atmosphereEase(0.1) > 0.05 && atmosphereEase(0.1) < 0.1);
  assert.ok(atmosphereEase(0.9) > 0.9 && atmosphereEase(0.9) < 0.95);
  assert.ok(
    ATMOSPHERE_TRANSITION_SEC >= 2.5 && ATMOSPHERE_TRANSITION_SEC <= 3.2,
    `transition ${ATMOSPHERE_TRANSITION_SEC} s in the frank band`
  );
});

test('transition: displayed state restored at begin, exact target at end', () => {
  const blender = new AtmosphereBlender();
  let coverage = 0.42; // clear-day cloud coverage
  let keyIntensity = 2.55;
  const zenith = { r: 0.01, g: 0.09, b: 0.40 };
  blender.registerNumber(
    () => coverage,
    (v) => { coverage = v; }
  );
  blender.registerNumber(
    () => keyIntensity,
    (v) => { keyIntensity = v; }
  );
  blender.registerColor(zenith);

  blender.begin(() => {
    coverage = 0.95; // rain deck
    keyIntensity = 1.05;
    zenith.r = 0.05;
    zenith.g = 0.07;
    zenith.b = 0.10;
  });

  // No jump on the click frame.
  assert.equal(coverage, 0.42);
  assert.equal(keyIntensity, 2.55);
  assert.equal(zenith.b, 0.40);
  assert.equal(blender.active, true);

  // Half-way (eased 0.5): values sit between, coverage up, light down.
  blender.step(ATMOSPHERE_TRANSITION_SEC / 2);
  assert.ok(coverage > 0.42 && coverage < 0.95);
  assert.ok(keyIntensity < 2.55 && keyIntensity > 1.05);

  // Settle: EXACT target values, blender inactive.
  const still = blender.step(ATMOSPHERE_TRANSITION_SEC);
  assert.equal(still, false);
  assert.equal(blender.active, false);
  assert.equal(coverage, 0.95);
  assert.equal(keyIntensity, 1.05);
  assert.equal(zenith.r, 0.05);
  assert.equal(zenith.g, 0.07);
  assert.equal(zenith.b, 0.10);
  assert.equal(blender.progress, 1);
});

test('transition: monotone coverage rise and light fall, frame by frame', () => {
  const blender = new AtmosphereBlender();
  let coverage = 0.42;
  let light = 2.55;
  blender.registerNumber(() => coverage, (v) => { coverage = v; });
  blender.registerNumber(() => light, (v) => { light = v; });
  blender.begin(() => {
    coverage = 0.95;
    light = 1.05;
  }, 5);

  let prevCoverage = coverage;
  let prevLight = light;
  // 302 frames: 300 x 1/60 sums to 4.999... in float, just short of
  // the 5 s settle step that writes exact targets.
  for (let i = 0; i < 302; i++) {
    blender.step(1 / 60);
    assert.ok(coverage >= prevCoverage, `coverage regressed at frame ${i}`);
    assert.ok(light <= prevLight, `light rose at frame ${i}`);
    prevCoverage = coverage;
    prevLight = light;
  }
  assert.equal(coverage, 0.95);
  assert.equal(light, 1.05);
});

test('interruption: re-begin mid-transition continues from displayed value', () => {
  const blender = new AtmosphereBlender();
  let coverage = 0.42;
  blender.registerNumber(() => coverage, (v) => { coverage = v; });

  blender.begin(() => { coverage = 0.95; }, 5);
  blender.step(2); // part-way into the rain deck
  const displayed = coverage;
  assert.ok(displayed > 0.42 && displayed < 0.95);

  // Hugo toggles rain back off: no jump at the click, then it eases
  // back down from exactly where it was.
  blender.begin(() => { coverage = 0.42; }, 5);
  assert.equal(coverage, displayed);
  blender.step(1 / 60);
  assert.ok(coverage < displayed && coverage > 0.42);
  blender.step(10);
  assert.equal(coverage, 0.42);
  assert.equal(blender.active, false);
});

test('begin with identical target settles immediately (same weather re-click)', () => {
  const blender = new AtmosphereBlender();
  let v = 1;
  blender.registerNumber(() => v, (x) => { v = x; });
  blender.begin(() => { v = 1; }, 5);
  assert.equal(blender.active, false);
  assert.equal(v, 1);
});

test('duration <= 0 applies instantly (boot path)', () => {
  const blender = new AtmosphereBlender();
  let v = 0;
  blender.registerNumber(() => v, (x) => { v = x; });
  blender.begin(() => { v = 7; }, 0);
  assert.equal(v, 7);
  assert.equal(blender.active, false);
});

test('onCrossHalf fires once, at or after eased midpoint', () => {
  const blender = new AtmosphereBlender();
  let v = 0;
  let fires = 0;
  let progressAtFire = -1;
  blender.registerNumber(() => v, (x) => { v = x; });
  blender.begin(
    () => { v = 1; },
    5,
    {
      onCrossHalf: () => {
        fires++;
        progressAtFire = blender.progress;
      },
    }
  );
  blender.step(1);
  assert.equal(fires, 0);
  blender.step(2);
  assert.equal(fires, 1);
  assert.ok(progressAtFire >= 0.5);
  blender.step(10);
  assert.equal(fires, 1);
  assert.equal(v, 1);
});

test('twilight warm: sun colour warms mid-transition, exact at both ends', () => {
  const blender = new AtmosphereBlender();
  const sun = { r: 1.0, g: 0.80, b: 0.52 }; // day sun
  blender.registerColor(sun);
  blender.registerTwilightWarm(sun, { r: 1.0, g: 0.30, b: 0.06 }, 0.45);

  blender.begin(
    () => {
      sun.r = 0.06;
      sun.g = 0.13;
      sun.b = 0.30; // night moon-blue
    },
    5,
    { twilightWarm: true }
  );
  assert.equal(sun.g, 0.80); // restored, no jump
  blender.step(2.5); // mid-transition
  const linearG = 0.80 + (0.13 - 0.80) * 0.5;
  assert.ok(sun.g < linearG, 'mid-transition sun should be warmer (lower g) than linear');
  blender.step(10);
  assert.equal(sun.r, 0.06);
  assert.equal(sun.g, 0.13);
  assert.equal(sun.b, 0.30);
});

test('twilight warm stays off for rain transitions', () => {
  const blender = new AtmosphereBlender();
  const sun = { r: 1.0, g: 0.80, b: 0.52 };
  blender.registerColor(sun);
  blender.registerTwilightWarm(sun, { r: 1.0, g: 0.30, b: 0.06 }, 0.45);
  blender.begin(() => {
    sun.r = 0.5;
    sun.g = 0.55;
    sun.b = 0.6;
  }, 5);
  blender.step(2.5);
  assert.ok(Math.abs(sun.g - (0.80 + (0.55 - 0.80) * 0.5)) < 1e-12);
});

test('rain black-world regression: non-finite captures never reach exposure/light', () => {
  // Hugo: rain turned the world fully black, GUI still visible. A NaN
  // captured into exposure/key/fog would do exactly that; the blender
  // must fall back to the finite end instead of lerping NaN on screen.
  const blender = new AtmosphereBlender();
  let exposure = 0.94;
  let key = 2.55;
  const fog = { r: 0.8, g: 0.85, b: 0.9 };
  blender.registerNumber(() => exposure, (v) => { exposure = v; });
  blender.registerNumber(() => key, (v) => { key = v; });
  blender.registerColor(fog);
  blender.begin(() => {
    exposure = Number.NaN;
    key = Number.POSITIVE_INFINITY;
    fog.r = Number.NaN;
    fog.g = 0.55;
    fog.b = 0.6;
  });
  for (let i = 0; i < 360; i++) {
    blender.step(1 / 60);
    assert.ok(Number.isFinite(exposure) && exposure > 0, `exposure ${exposure}`);
    assert.ok(Number.isFinite(key) && key > 0, `key ${key}`);
    assert.ok(Number.isFinite(fog.r + fog.g + fog.b));
  }
  assert.equal(exposure, 0.94); // fell back to displayed, never black
  assert.equal(key, 2.55);
  assert.equal(fog.g, 0.55);
});

test('grid lamps: off by clear day, faint in day rain, on at dusk/night', () => {
  assert.equal(gridLampLevel('daylight', 'clear'), 0);
  assert.ok(gridLampLevel('daylight', 'rain') > 0);
  assert.ok(gridLampLevel('daylight', 'rain') < 0.5);
  assert.ok(gridLampLevel('dark', 'clear') > 0.5);
  assert.equal(gridLampLevel('midnight', 'clear'), 1);
  assert.equal(gridLampLevel('midnight', 'rain'), 1);
});
