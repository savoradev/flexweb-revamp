import test from 'node:test';
import assert from 'node:assert/strict';
import {
  STEER_RETURN_RATE,
  STEER_RISE_RATE,
  rampSteerInput,
  rampThrottleInput,
  driftSmokeIntensity,
  frontSmokeIntensity,
  skidMarkAlpha,
  skidAgeFade,
  chaseDriftCamera,
  driftAudioParams,
  gradeDriftAmount,
  visualRollPitch,
  tireSmokeProfile,
  photoGradeAmount,
  speedBlurAmount,
} from './driftRealism';

test('drft_realism input ramp: steer attack ~3/s, return ~5/s, format unchanged', () => {
  // Attack: 0 -> +1 (left) takes ~1/3 s, never overshoots.
  let v = 0;
  for (let i = 0; i < 10; i++) v = rampSteerInput(v, 1, 1 / 60);
  assert.ok(Math.abs(v - STEER_RISE_RATE * (10 / 60)) < 1e-9, `attack ${v}`);
  for (let i = 0; i < 60; i++) v = rampSteerInput(v, 1, 1 / 60);
  assert.equal(v, 1);
  // Return to centre is faster than attack.
  let r = rampSteerInput(1, 0, 0.1);
  assert.ok(Math.abs(r - (1 - STEER_RETURN_RATE * 0.1)) < 1e-9, `return ${r}`);
  // Counter-steer unwinds fast through centre, then attacks at rise rate.
  let c = rampSteerInput(0.2, -1, 0.04); // 0.2 of return travel -> exactly centre
  assert.ok(Math.abs(c) < 1e-9, `unwind to centre ${c}`);
  c = rampSteerInput(c, -1, 0.1);
  assert.ok(Math.abs(c + STEER_RISE_RATE * 0.1) < 1e-9, `counter attack ${c}`);
  // Clamps + degenerate dt.
  assert.equal(rampSteerInput(0, 5, 1), 1);
  assert.equal(rampSteerInput(0.5, -1, 0), 0.5);
});

test('drft_realism input ramp: throttle tip-in smoothed, lift-off snappier', () => {
  let v = 0;
  for (let i = 0; i < 6; i++) v = rampThrottleInput(v, 1, 1 / 60);
  assert.ok(v > 0.3 && v < 0.4, `tip-in after 0.1s ${v}`);
  for (let i = 0; i < 60; i++) v = rampThrottleInput(v, 1, 1 / 60);
  assert.equal(v, 1);
  const lifted = rampThrottleInput(1, 0, 0.1);
  assert.ok(Math.abs(lifted - 0.4) < 1e-9, `lift-off ${lifted}`);
  assert.equal(rampThrottleInput(0.5, 2, 1), 1);
  assert.equal(rampThrottleInput(0.5, 0, 0), 0.5);
});

test('drft_realism smoke thresholds: onset ~10deg/0.15 slip, burnout at standstill', () => {
  const base = { driftAngleDeg: 0, tireSlip: 0, rearWheelSpin: 0, speedKmh: 80 };
  assert.equal(driftSmokeIntensity(base), 0);
  assert.equal(driftSmokeIntensity({ ...base, driftAngleDeg: 9 }), 0);
  assert.ok(driftSmokeIntensity({ ...base, driftAngleDeg: 12 }) > 0, 'smoke by 12deg');
  assert.ok(driftSmokeIntensity({ ...base, driftAngleDeg: -24 }) >= 0.99, 'full by 24deg');
  assert.equal(driftSmokeIntensity({ ...base, tireSlip: 0.14 }), 0);
  assert.ok(driftSmokeIntensity({ ...base, tireSlip: 0.3 }) > 0.3, 'slip smoke');
  // Parked angle wiggle: no smoke; parked burnout: smoke.
  assert.equal(driftSmokeIntensity({ ...base, driftAngleDeg: 30, speedKmh: 0 }), 0);
  assert.ok(
    driftSmokeIntensity({ ...base, rearWheelSpin: 0.9, speedKmh: 0 }) > 0.8,
    'burnout smoke at standstill'
  );
  // Front scrub smoke only at big angle.
  assert.equal(frontSmokeIntensity({ ...base, driftAngleDeg: 18 }), 0);
  assert.ok(frontSmokeIntensity({ ...base, driftAngleDeg: 34 }) > 0.6);
});

test('drft_realism skidmarks: alpha follows slip, snow suppresses, age fades', () => {
  assert.equal(skidMarkAlpha(0, 0), 0);
  assert.ok(skidMarkAlpha(0.3, 0) > 0.25 && skidMarkAlpha(0.3, 0) < 0.4);
  assert.ok(skidMarkAlpha(1, 0) <= 0.8 && skidMarkAlpha(1, 0) > skidMarkAlpha(0.3, 0));
  assert.equal(skidMarkAlpha(1, 0.7), 0, 'no black marks on snow');
  assert.ok(skidMarkAlpha(1, 0.3) < skidMarkAlpha(1, 0), 'partial snow fades marks');
  assert.equal(skidAgeFade(10), 1);
  assert.ok(skidAgeFade(42) > 0.4 && skidAgeFade(42) < 0.6);
  assert.equal(skidAgeFade(90), 0);
});

test('drft_realism chase camera: banking/offset/FOV clamps, speed gated', () => {
  const straight = chaseDriftCamera(0, 0, 100);
  assert.deepEqual(straight, {
    bankingDeg: 0, lateralOffsetM: 0, fovKickDeg: 0,
    distKickM: 0, lookVelBlend: 0, scrubShakeM: 0,
  });
  const big = chaseDriftCamera(45, 1, 120);
  assert.ok(Math.abs(big.bankingDeg) <= 3.2 && big.bankingDeg < 0);
  assert.ok(big.lateralOffsetM > 1.0 && big.lateralOffsetM <= 1.7);
  assert.ok(big.fovKickDeg > 3 && big.fovKickDeg <= 4);
  assert.ok(big.distKickM <= 0.55 && big.lookVelBlend > 0.5 && big.lookVelBlend <= 0.62);
  assert.ok(big.scrubShakeM <= 0.006);
  const mirror = chaseDriftCamera(-45, 1, 120);
  assert.ok(mirror.bankingDeg > 0 && mirror.lateralOffsetM < 0, 'signs mirror');
  const parked = chaseDriftCamera(40, 1, 5);
  assert.equal(parked.bankingDeg, 0);
  assert.equal(parked.fovKickDeg, 0);
});

test('drft_realism audio/grade: pan mirrors slide, pitch rises, snow muffles', () => {
  const straight = driftAudioParams(0, 0);
  assert.equal(straight.pan, 0);
  assert.equal(straight.pitchMul, 1);
  const left = driftAudioParams(35, 0);
  assert.ok(left.pan < -0.4 && left.pan >= -0.55, `pan ${left.pan}`);
  assert.ok(left.pitchMul > 1.1 && left.pitchMul <= 1.18);
  assert.ok(driftAudioParams(-35, 0).pan > 0.4, 'pan mirrors');
  const snow = driftAudioParams(35, 1);
  assert.ok(Math.abs(snow.freqMul - 0.55) < 1e-9);
  assert.ok(Math.abs(snow.gainMul - 0.65) < 1e-9);
  assert.equal(gradeDriftAmount(0, 0), 0);
  assert.ok(gradeDriftAmount(30, 0) > 0.8);
  assert.ok(gradeDriftAmount(0, 0.6) > 0.7);
  assert.ok(gradeDriftAmount(90, 1) <= 1);
});

test('drft_realism visual roll/pitch: x1.3 small angles, fades to 1.0 large', () => {
  const small = visualRollPitch(0.05, -0.04);
  assert.ok(Math.abs(small.gain - 1.3) < 1e-9);
  assert.ok(Math.abs(small.roll - 0.065) < 1e-9);
  assert.ok(Math.abs(small.pitch + 0.052) < 1e-9);
  const mid = visualRollPitch(0.16, 0);
  assert.ok(mid.gain > 1.1 && mid.gain < 1.2, `mid gain ${mid.gain}`);
  const big = visualRollPitch(0.5, 0.3);
  assert.equal(big.gain, 1);
  assert.equal(big.roll, 0.5);
  assert.equal(visualRollPitch(0, 0).gain, 1.3);
});

test('drft_realism pass2 smoke: dry huge/persistent, wet+snow nearly cut to spray', () => {
  const dry = tireSmokeProfile(1, false, 0, 0, 1);
  // Pool budget: 2 rear wheels at this rate/life stay inside 192.
  assert.ok(2 * dry.ratePerSec * dry.lifeSec <= 200, `alive ${2 * dry.ratePerSec * dry.lifeSec}`);
  assert.ok(dry.peakAlpha >= 0.45 && dry.sizeM > 0.85 && dry.growthM > 2);
  const wet = tireSmokeProfile(1, false, 1, 0, 1);
  assert.ok(wet.peakAlpha < dry.peakAlpha * 0.3, 'wet smoke nearly cut');
  assert.ok(wet.lifeSec < dry.lifeSec * 0.5 && wet.sizeM < dry.sizeM * 0.6, 'fine spray');
  const snow = tireSmokeProfile(1, false, 0, 1, 1);
  assert.ok(snow.peakAlpha < dry.peakAlpha * 0.4, 'snow smoke cut');
  assert.equal(tireSmokeProfile(1, false, 0, 0, 0).ratePerSec, 0, 'quality off');
  assert.ok(tireSmokeProfile(1, true, 0, 0, 1).ratePerSec < dry.ratePerSec, 'front less');
});

test('drft_realism pass2 grade/blur: photo amount by weather, blur speed+quality gated', () => {
  assert.ok(photoGradeAmount('daylight', 'rain') > photoGradeAmount('daylight', 'clear'));
  assert.ok(photoGradeAmount('daylight', 'snow') < photoGradeAmount('daylight', 'clear'));
  assert.ok(photoGradeAmount('midnight', 'rain') <= 1);
  assert.equal(speedBlurAmount(50, 0, 1), 0);
  assert.ok(speedBlurAmount(160, 0, 1) >= 0.99);
  assert.ok(speedBlurAmount(90, 1, 1) > speedBlurAmount(90, 0, 1), 'drift adds blur');
  assert.equal(speedBlurAmount(200, 1, 0), 0, 'quality off');
  assert.ok(speedBlurAmount(200, 0, 0.45) <= 0.45);
});
