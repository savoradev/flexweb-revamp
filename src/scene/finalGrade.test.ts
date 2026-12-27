import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  DEFAULT_FINAL_GRADE,
  FINAL_GRADE_SLIDERS,
  FINAL_GRADE_TOGGLE_KEY,
  getToneMappingConstant,
  normalizeFinalGrade,
} from './finalGrade';

describe('finalGrade', () => {
  it('provides balanced default values with ACES and subtle teal/orange grade enabled', () => {
    assert.equal(DEFAULT_FINAL_GRADE.enabled, true);
    assert.equal(DEFAULT_FINAL_GRADE.toneMapping, 'aces');
    assert.ok(DEFAULT_FINAL_GRADE.shadowTeal > 0 && DEFAULT_FINAL_GRADE.shadowTeal <= 0.6);
    assert.ok(DEFAULT_FINAL_GRADE.highlightWarm > 0 && DEFAULT_FINAL_GRADE.highlightWarm <= 0.6);
    assert.ok(DEFAULT_FINAL_GRADE.contrast > 1.0 && DEFAULT_FINAL_GRADE.contrast <= 1.2);
    assert.ok(DEFAULT_FINAL_GRADE.vignette > 0 && DEFAULT_FINAL_GRADE.vignette <= 0.4);
    assert.ok(DEFAULT_FINAL_GRADE.grain > 0 && DEFAULT_FINAL_GRADE.grain <= 0.35);
    assert.equal(FINAL_GRADE_TOGGLE_KEY, 'k');
  });

  it('exposes sliders for every tunable grade parameter', () => {
    const keys = FINAL_GRADE_SLIDERS.map((s) => s.key);
    assert.deepEqual(keys, [
      'exposure',
      'shadowTeal',
      'highlightWarm',
      'contrast',
      'vignette',
      'grain',
    ]);
    for (const s of FINAL_GRADE_SLIDERS) {
      assert.ok(s.min < s.max);
      assert.ok(s.step > 0);
      assert.equal(typeof s.format(DEFAULT_FINAL_GRADE[s.key]), 'string');
    }
  });

  it('clamps and hydrates partial or invalid persisted configs safely', () => {
    const hydrated = normalizeFinalGrade({
      enabled: false,
      toneMapping: 'agx',
      exposure: 99,
      shadowTeal: -2,
      highlightWarm: Number.NaN,
      contrast: 0.2,
      vignette: 0.55,
      grain: 0.1,
    });
    assert.equal(hydrated.enabled, false);
    assert.equal(hydrated.toneMapping, 'agx');
    assert.equal(hydrated.exposure, 1.6);
    assert.equal(hydrated.shadowTeal, 0);
    assert.equal(hydrated.highlightWarm, DEFAULT_FINAL_GRADE.highlightWarm);
    assert.equal(hydrated.contrast, 0.85);
    assert.equal(hydrated.vignette, 0.55);
    assert.equal(hydrated.grain, 0.1);
  });

  it('maps ACES and AgX to Three.js tone mapping constants', () => {
    assert.equal(getToneMappingConstant('aces', true), THREE.ACESFilmicToneMapping);
    assert.equal(getToneMappingConstant('agx', true), THREE.AgXToneMapping);
    assert.equal(getToneMappingConstant('agx', false), THREE.NoToneMapping);
  });
});
