import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  CarMirrorReflection,
  computeMirrorReflectivity,
} from './carMirrorReflection';

describe('carMirrorReflection', () => {
  it('gives glossy clearcoat paints crisp balanced reflections with zero bump ripple', () => {
    const mirror = computeMirrorReflectivity(1.0);
    assert.ok(mirror.strength >= 0.45 && mirror.strength <= 0.65);
    assert.equal(mirror.bumpScale, 0);
    assert.ok(mirror.tintMix >= 0.5 && mirror.tintMix <= 0.75);
  });

  it('keeps matte/frozen finishes satin instead of full chrome mirror', () => {
    const matte = computeMirrorReflectivity(0.26);
    assert.ok(matte.strength < 0.15);
    assert.ok(matte.bumpScale > 0);
  });

  it('initializes non-mipmapped HalfFloat cube render target and disposes cleanly', () => {
    const cm = new CarMirrorReflection(128);
    assert.equal(cm.renderTarget.width, 128);
    assert.equal(cm.renderTarget.height, 128);
    assert.equal(cm.renderTarget.texture.generateMipmaps, false);
    assert.equal(cm.isCaptured, false);
    assert.equal(cm.uniforms.uMirrorEnabled.value, 0);
    cm.markDirty();
    assert.equal(cm.isCaptured, false);
    cm.dispose();
  });
});
