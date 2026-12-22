import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

/**
 * STRADA-style final grade, reimplemented from the extracted recipe
 * (~/workspace/your_files/strada-recette-graphique.md §10/§14).
 *
 * The revamp pipeline stays PBR + ACES (unlike STRADA's display-referred
 * shaders), so the grade runs AFTER OutputPass, in display space, where the
 * recipe values apply directly:
 *   contrast 1.087 around 0.345, saturation 0.944, cooled shadows,
 *   soft shoulder above 0.746, vignette ~-21% in the corners, grain ±0.0037.
 * Bloom is a soft UnrealBloom restricted to true HDR sources (sun disc,
 * DRL/headlights, brake and lamp emissives, specular glints): threshold
 * 1.35 linear, strength 0.16, radius 0.35. A lower threshold (0.85, first
 * version) caught whole white bodywork and the light Grid ground under the
 * 2.55 sun + hemi/rim/env, blowing out bright maps — Hugo's preview review
 * 2026-12-22. Diffuse white paint sits around ~0.85-1.0 linear here, so
 * 1.35 keeps it (and sky/clouds) out while emissives at 2-8 still bloom.
 *
 * Quality gating is owned by the caller: `low` quality renders direct
 * (no composer), software GL gets grade-only (no bloom).
 */
export class StradaGradePipeline {
  private readonly composer: EffectComposer;
  private readonly bloomPass: UnrealBloomPass;
  private readonly gradePass: ShaderPass;
  private bloomEnabled = true;

  constructor(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.Camera,
    width: number,
    height: number
  ) {
    this.composer = new EffectComposer(renderer);
    this.composer.addPass(new RenderPass(scene, camera));

    this.bloomPass = new UnrealBloomPass(
      new THREE.Vector2(width, height),
      0.16, // strength: gentle halo, HDR sources only
      0.35, // radius: tight, no wide wash over bright maps
      1.35 // threshold (linear HDR, before ACES): above white diffuse
    );
    this.composer.addPass(this.bloomPass);

    // ACES tone mapping + sRGB conversion (uses renderer settings).
    this.composer.addPass(new OutputPass());

    this.gradePass = new ShaderPass({
      uniforms: {
        tDiffuse: { value: null },
        uTime: { value: 0 },
        uStrength: { value: 1.0 },
        uSaturation: { value: 0.944 },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D tDiffuse;
        uniform float uTime;
        uniform float uStrength;
        uniform float uSaturation;
        varying vec2 vUv;

        float hash12(vec2 p) {
          vec3 p3 = fract(vec3(p.xyx) * 0.1031);
          p3 += dot(p3, p3.yzx + 33.33);
          return fract((p3.x + p3.y) * p3.z);
        }

        void main() {
          vec3 c = texture2D(tDiffuse, vUv).rgb;
          vec3 graded = c;

          // Cooled shadows (recipe: +0.009/+0.011/+0.016 in the darks).
          float luma0 = dot(graded, vec3(0.2126, 0.7152, 0.0722));
          float shadowW = (1.0 - smoothstep(0.0, 0.45, luma0));
          graded += vec3(0.009, 0.011, 0.016) * shadowW;

          // Contrast 1.087 around the 0.345 pivot (recipe §10).
          graded = (graded - 0.345) * 1.087 + 0.351;

          // Saturation (recipe 0.944, lowered further under rain by caller).
          float luma = dot(graded, vec3(0.2126, 0.7152, 0.0722));
          graded = mix(vec3(luma), graded, uSaturation);

          // Soft shoulder above 0.746 (0.65 slope). ACES already rolled
          // highlights off, but the first version's 0.85 slope let the
          // contrast push white paint and bright ground to clipping.
          vec3 over = max(graded - 0.746, 0.0);
          graded = graded - over * 0.35;

          // Vignette: 1.0 - 0.42 * d² (≈ -21% in the corners, centre
          // untouched — the recipe's 1.033 base brightened the centre
          // where the car sits).
          vec2 p = vUv - 0.5;
          graded *= 1.0 - 0.42 * dot(p, p);

          // Fine grain ±0.0037, animated per frame.
          float grain = hash12(vUv * vec2(1920.0, 1080.0) + fract(uTime) * 271.0) - 0.5;
          graded += grain * 0.0074;

          gl_FragColor = vec4(clamp(mix(c, graded, uStrength), 0.0, 1.0), 1.0);
        }
      `,
    });
    this.composer.addPass(this.gradePass);
  }

  /** Bloom on/off (software GL and medium quality run grade-only). */
  public setBloomEnabled(enabled: boolean): void {
    this.bloomEnabled = enabled;
    this.bloomPass.enabled = enabled;
  }

  public get isBloomEnabled(): boolean {
    return this.bloomEnabled;
  }

  /** 1 = full day grade, lower at night so blacks stay black. */
  public setStrength(strength: number): void {
    this.gradePass.uniforms.uStrength.value = strength;
  }

  /** Recipe: saturation 0.944 clear, 0.944 - 0.091 under rain. */
  public setSaturation(saturation: number): void {
    this.gradePass.uniforms.uSaturation.value = saturation;
  }

  public setSize(width: number, height: number): void {
    this.composer.setSize(width, height);
  }

  public setPixelRatio(pixelRatio: number): void {
    this.composer.setPixelRatio(pixelRatio);
  }

  public render(timeSec: number): void {
    this.gradePass.uniforms.uTime.value = timeSec;
    this.composer.render();
  }

  public dispose(): void {
    this.bloomPass.dispose();
    this.gradePass.dispose();
    this.composer.dispose();
  }
}
