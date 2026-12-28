import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CENTER_SCREEN_CORRECTION,
  DIAL_CORRECTION,
  dialOvalCorrection,
  originalNeedleAngleRad,
} from './dashboardCluster';

// Hugo 2026-12-26: oval speedometer. Canvas bbox-mapped onto a screen
// of different aspect stretches dials horizontally; the ellipse
// rx/ry correction must cancel the measured stretch (x0.975 cockpit).

test('dial correction cancels measured oval stretch per variant', () => {
  // G82: 0.774 m wide, surface height hypot(0.075, 0.143)=0.1615,
  // 1280x320 canvas -> 1.198x oval -> corr ~0.814 with cockpit comp.
  assert.ok(Math.abs(DIAL_CORRECTION.g82 - 0.814) < 0.005, `g82 ${DIAL_CORRECTION.g82}`);
  // X7: 0.645 m, hypot(0.067, 0.135)=0.1507 -> 1.070x oval -> ~0.911.
  assert.ok(Math.abs(DIAL_CORRECTION.x7 - 0.911) < 0.005, `x7 ${DIAL_CORRECTION.x7}`);
  // F82: 0.258x0.098 plane, 640x320 canvas -> 1.316x oval -> ~0.741.
  assert.ok(Math.abs(DIAL_CORRECTION.f82 - 0.741) < 0.005, `f82 ${DIAL_CORRECTION.f82}`);
  for (const corr of Object.values(DIAL_CORRECTION)) {
    assert.ok(corr > 0.6 && corr < 1, `corr sane ${corr}`);
  }
  // Without cockpit compensation the correction is exactly 1/stretch:
  // physical dial width (rx * m/px horizontally) equals its height.
  const bare = dialOvalCorrection(0.774, 0.075, 0.143, 1280, 320, 1);
  const physW = bare * (0.774 / 1280);
  const physH = Math.hypot(0.075, 0.143) / 320;
  assert.ok(Math.abs(physW - physH) < 1e-9, `round on screen ${physW} vs ${physH}`);
});

test('centre screen correction matches its own surface', () => {
  // X7 centre plane 0.34x0.13 under 640x320 -> 1.308x -> ~0.746.
  assert.ok(Math.abs(CENTER_SCREEN_CORRECTION.x7 - 0.746) < 0.005);
  assert.equal(CENTER_SCREEN_CORRECTION.g82, DIAL_CORRECTION.g82);
  assert.equal(CENTER_SCREEN_CORRECTION.f82, DIAL_CORRECTION.f82);
  // Degenerate inputs fall back to no correction, never NaN.
  assert.equal(dialOvalCorrection(0, 0, 0, 0, 0), 1);
  assert.ok(Number.isFinite(dialOvalCorrection(1, 0, 0, 640, 320)));
});

// Hugo 2026-12-27: cars with an original cluster keep it (no added
// speedometer). F82 original needles rest pointing up; the dial
// faces sweep 270deg from lower-left (0) to lower-right (full).
test('original F82 needle angle maps rest-up needles onto the dial sweep', () => {
  const deg = (r: number) => (r * 180) / Math.PI;
  assert.ok(Math.abs(deg(originalNeedleAngleRad(0)) - 135) < 1e-9);
  assert.ok(Math.abs(deg(originalNeedleAngleRad(0.5))) < 1e-9);
  assert.ok(Math.abs(deg(originalNeedleAngleRad(1)) + 135) < 1e-9);
  // Clamped, never wraps past the dial stops.
  assert.equal(originalNeedleAngleRad(-1), originalNeedleAngleRad(0));
  assert.equal(originalNeedleAngleRad(2), originalNeedleAngleRad(1));
});
