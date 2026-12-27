import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  SURFACE_VARIATION_GLSL,
  evaluateSurfaceWeathering,
  evaluateLanePaintWear,
} from './surfaceVariation';

describe('surfaceVariation', () => {
  it('collects dirt near ground and fades smoothly above ground height', () => {
    const base = evaluateSurfaceWeathering(0.0, 0.0, 0.5, {
      groundDirtStrength: 0.24,
      groundDirtHeight: 1.35,
    });
    const mid = evaluateSurfaceWeathering(0.65, 0.0, 0.5, {
      groundDirtStrength: 0.24,
      groundDirtHeight: 1.35,
    });
    const high = evaluateSurfaceWeathering(2.5, 0.0, 0.5, {
      groundDirtStrength: 0.24,
      groundDirtHeight: 1.35,
    });
    assert.ok(base.groundDirt > mid.groundDirt);
    assert.ok(mid.groundDirt > high.groundDirt);
    assert.equal(high.groundDirt, 0);
    assert.ok(Math.abs(base.groundDirt - 0.24) < 1e-6);
  });

  it('collects soot/grime on downward-facing surfaces under ledges', () => {
    const upward = evaluateSurfaceWeathering(4.0, 1.0, 0.5);
    const vertical = evaluateSurfaceWeathering(4.0, 0.0, 0.5);
    const underLedge = evaluateSurfaceWeathering(4.0, -0.8, 0.5);
    assert.equal(upward.ledgeDirt, 0);
    assert.ok(underLedge.ledgeDirt > vertical.ledgeDirt);
    assert.ok(underLedge.ledgeDirt > 0.2);
  });

  it('keeps large-scale color and roughness variation subtle and centered', () => {
    const lo = evaluateSurfaceWeathering(5.0, 1.0, 0.0);
    const mid = evaluateSurfaceWeathering(5.0, 1.0, 0.5);
    const hi = evaluateSurfaceWeathering(5.0, 1.0, 1.0);
    assert.equal(mid.macroColorDelta, 0);
    assert.equal(mid.macroRoughDelta, 0);
    assert.ok(Math.abs(hi.macroColorDelta) <= 0.06);
    assert.ok(Math.abs(lo.macroRoughDelta) <= 0.08);
    assert.equal(lo.macroColorDelta, -hi.macroColorDelta);
  });

  it('evaluates worn lane paint subtly with zero wear below threshold', () => {
    assert.equal(evaluateLanePaintWear(0.2, 0.3), 0);
    const midWear = evaluateLanePaintWear(0.68, 0.3);
    const maxWear = evaluateLanePaintWear(1.0, 0.3);
    assert.ok(midWear > 0 && midWear < maxWear);
    assert.ok(Math.abs(maxWear - 0.3) < 1e-6);
  });

  it('exports GLSL helpers for cracks, tyre tracks, and FBM noise', () => {
    assert.ok(SURFACE_VARIATION_GLSL.includes('float svFbm2('));
    assert.ok(SURFACE_VARIATION_GLSL.includes('float svRoadCracks('));
    assert.ok(SURFACE_VARIATION_GLSL.includes('float svLaneTyrePair('));
    assert.ok(SURFACE_VARIATION_GLSL.includes('float svRoadScuffs('));
  });
});
