import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';

/**
 * STRADA-style final grade, reimplemented from the extracted recipe
 * (~/workspace/your_files/strada-recette-graphique.md §10/§14).
 *
 * The revamp pipeline stays PBR + ACES (unlike STRADA's display-referred
 * shaders), so the grade works in display space, where the recipe
 * values apply directly. ACES + sRGB conversion is fused into the
 * grade shader (exact three.js OutputPass math, exposure read live
 * from the renderer) instead of a separate fullscreen OutputPass:
 * one less full-res HalfFloat read/write per frame at 125-150%
 * (2026-12-28 perf), pixel-identical output:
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
 *
 * MSAA: rendering through the composer bypasses the canvas' native
 * antialias, so the composer's render targets must carry their own
 * samples — the default EffectComposer target has 0, which left every
 * edge stair-stepped even at Ultra + 150% resolution (Hugo's preview
 * review 2026-12-22). Caller sets samples per quality tier
 * (medium 2 / auto+high 4 / ultra 8, clamped to the GPU's MAX_SAMPLES).
 */
export class StradaGradePipeline {
  private renderer: THREE.WebGLRenderer | null = null;
  private readonly composer: EffectComposer;
  private readonly bloomPass: UnrealBloomPass;
  private readonly gradePass: ShaderPass;
  private bloomEnabled = true;
  private width: number;
  private height: number;
  private pixelRatio: number;
  private samples: number;
  private readonly maxSamples: number;

  constructor(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.Camera,
    width: number,
    height: number
  ) {
    this.width = width;
    this.height = height;
    this.pixelRatio = renderer.getPixelRatio();
    const gl = renderer.getContext();
    this.maxSamples =
      typeof WebGL2RenderingContext !== 'undefined' &&
      gl instanceof WebGL2RenderingContext
        ? gl.getParameter(gl.MAX_SAMPLES)
        : 0;
    this.samples = this.clampSamples(4);
    this.composer = new EffectComposer(
      renderer,
      this.createRenderTarget(this.samples)
    );
    this.composer.addPass(new RenderPass(scene, camera));

    this.bloomPass = new UnrealBloomPass(
      new THREE.Vector2(width, height),
      0.16, // strength: gentle halo, HDR sources only
      0.35, // radius: tight, no wide wash over bright maps
      1.35 // threshold (linear HDR, before ACES): above white diffuse
    );
    this.composer.addPass(this.bloomPass);
    this.renderer = renderer;

    this.gradePass = new ShaderPass({
      uniforms: {
        tDiffuse: { value: null },
        uTime: { value: 0 },
        uStrength: { value: 1.0 },
        uSaturation: { value: 0.944 },
        // drft_realism: 0..1 slide amount, deepens vignette + saturation
        // a touch inside this same pass (no extra pass, bloom untouched).
        uDrift: { value: 0 },
        // DRFT photo grade 0..1 (weather-driven, animated by caller).
        uPhoto: { value: 0.5 },
        // Peripheral speed blur 0..1 (radial taps, same pass).
        uSpeedBlur: { value: 0 },
        // Photoreal condition grade (photorealGrade.ts): amber sunset
        // highlights, lifted night blacks, quality-gated clarity, grain.
        uWarm: { value: 0.2 },
        uNight: { value: 0 },
        uClarity: { value: 0.12 },
        uGrain: { value: 0.0022 },
        uTexel: { value: new THREE.Vector2(1 / 1920, 1 / 1080) },
        uExposure: { value: 1.02 },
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
        uniform float uDrift;
        uniform float uPhoto;
        uniform float uSpeedBlur;
        uniform float uWarm;
        uniform float uNight;
        uniform float uClarity;
        uniform float uGrain;
        uniform vec2 uTexel;
        uniform float uExposure;
        varying vec2 vUv;

        // Exact three.js ACESFilmicToneMapping + sRGBTransferOETF
        // (OutputPass math, fused into this pass 2026-12-28).
        vec3 rrtAndOdtFit(vec3 v) {
          vec3 a = v * (v + 0.0245786) - 0.000090537;
          vec3 b = v * (0.983729 * v + 0.4329510) + 0.238081;
          return a / b;
        }
        vec3 toDisplay(vec3 color) {
          color = max(color, vec3(0.0));
          color *= uExposure / 0.6;
          color = mat3(
            vec3(0.59719, 0.07600, 0.02840),
            vec3(0.35458, 0.90834, 0.13383),
            vec3(0.04823, 0.01566, 0.83777)
          ) * color;
          color = rrtAndOdtFit(color);
          color = mat3(
            vec3(1.60475, -0.10208, -0.00327),
            vec3(-0.53108, 1.10813, -0.07276),
            vec3(-0.07367, -0.00605, 1.07602)
          ) * color;
          color = clamp(color, 0.0, 1.0);
          return mix(
            pow(color, vec3(0.41666)) * 1.055 - vec3(0.055),
            color * 12.92,
            vec3(lessThanEqual(color, vec3(0.0031308)))
          );
        }

        float hash12(vec2 p) {
          vec3 p3 = fract(vec3(p.xyx) * 0.1031);
          p3 += dot(p3, p3.yzx + 33.33);
          return fract((p3.x + p3.y) * p3.z);
        }

        void main() {
          vec3 c = toDisplay(texture2D(tDiffuse, vUv).rgb);
          // Peripheral speed blur (DRFT motion-blurred edges): 4 radial
          // taps toward frame centre, weighted to the corners only.
          // Uniform branch is coherent; zero taps when parked/slow.
          if (uSpeedBlur > 0.003) {
            vec2 pc = vUv - 0.5;
            float edge = smoothstep(0.18, 0.55, dot(pc, pc));
            vec2 stepUv = pc * (uSpeedBlur * 0.055 * edge);
            // Taps averaged in linear HDR, one toDisplay at the end
            // (iteration 3: was 5x ACES+pow per pixel fullscreen).
            // 3 taps (was 4, iteration 4): same span/centroid, the
            // peripheral streak is already edge-weighted and soft.
            vec3 radialLin = texture2D(tDiffuse, vUv).rgb;
            radialLin += texture2D(tDiffuse, vUv - stepUv * 0.55).rgb;
            radialLin += texture2D(tDiffuse, vUv - stepUv * 1.10).rgb;
            radialLin += texture2D(tDiffuse, vUv - stepUv * 1.40).rgb * 0.5;
            c = mix(c, toDisplay(radialLin / 3.5), edge * min(1.0, uSpeedBlur * 1.15));
          }
          // NaN/Inf guard: one poisoned HDR pixel (undefined GLSL pow,
          // driver quirk) must not black out the whole world. NaN
          // comparisons are false, so !(x >= 0) catches NaN and
          // negatives; min() caps +Inf. ES2-safe (no isnan()).
          if (!(c.r >= 0.0)) c.r = 0.0;
          if (!(c.g >= 0.0)) c.g = 0.0;
          if (!(c.b >= 0.0)) c.b = 0.0;
          c = min(c, vec3(1.0));
          vec3 graded = c;

          // Local clarity (unsharp mask, 4 taps): real-camera detail
          // without raising exposure or bloom. Amount is small enough
          // to avoid halos on bodywork edges.
          if (uClarity > 0.003) {
            // 2 diagonal taps (was 4 axis taps, iteration 4): same
            // unsharp radius/amount, half the fullscreen fetches.
            vec3 blur = toDisplay((
              texture2D(tDiffuse, vUv + uTexel).rgb +
              texture2D(tDiffuse, vUv - uTexel).rgb
            ) * 0.5);
            blur = clamp(blur, 0.0, 1.0);
            // Midtone-weighted clarity: detail without haloing sky or
            // crushing blacks (photo local contrast, not sharpening).
            float midW = 1.0 - abs(dot(graded, vec3(0.2126, 0.7152, 0.0722)) - 0.42) * 1.35;
            graded += (graded - blur) * uClarity * clamp(midW, 0.25, 1.0);
          }

          // Teal-and-amber split tone (Hugo's dusk-forest reference,
          // 2026-12-25): teal/blue-night shadows, warm amber highlights,
          // neutrals near-untouched. Pure ALU in the existing grade pass.
          float luma0 = dot(graded, vec3(0.2126, 0.7152, 0.0722));
          float shadowW = (1.0 - smoothstep(0.0, 0.45, luma0));
          graded += vec3(-0.004, 0.010, 0.020) * shadowW;
          graded = mix(graded, graded * vec3(0.94, 1.02, 1.08), shadowW * 0.55);

          float highW = smoothstep(0.50, 1.0, luma0);
          graded += vec3(0.020, 0.008, -0.014) * highW;
          // Sunset / blue-hour amber: highlights warm toward orange,
          // strongest where the pixel is already warm (sun, lamps,
          // lit bodywork) so teal shadows stay teal — DRFT split.
          float warmPix = clamp((graded.r - graded.b) * 3.2, 0.0, 1.0);
          graded += vec3(0.045, 0.016, -0.030) * highW * uWarm * (0.35 + 0.65 * warmPix);
          graded = mix(graded, graded * vec3(1.10, 0.99, 0.86),
            highW * uWarm * warmPix * 0.55);

          // DRFT photo look: colder teal shadows + sky highlights a
          // touch hotter (photo exposure). Sky lift only on bright,
          // low-chroma, blue-leaning pixels so white bodywork (neutral,
          // shoulder-clamped below) is not blown out — Hugo guardrail.
          graded = mix(graded, graded * vec3(0.93, 1.01, 1.09),
            shadowW * uPhoto * 0.45);
          float chroma0 = max(graded.r, max(graded.g, graded.b))
                        - min(graded.r, min(graded.g, graded.b));
          float skyW = smoothstep(0.70, 0.96, luma0)
                     * (1.0 - smoothstep(0.05, 0.18, chroma0))
                     * clamp((graded.b - graded.r) * 7.0, 0.0, 1.0);
          graded += vec3(0.042, 0.047, 0.052) * skyW * uPhoto * (1.0 - uWarm * 0.55);

          // Greens pulled down toward dark blue-green (forest at dusk):
          // only pixels where green clearly dominates are shifted, so
          // paint/amber/reds keep their hue.
          float greenness = clamp(graded.g - max(graded.r, graded.b), 0.0, 1.0);
          float greenW = clamp(greenness * 2.8, 0.0, 0.68);
          graded = mix(graded,
            vec3(graded.r * 0.88, graded.g * 0.90, graded.b * 1.08 + greenness * 0.34),
            greenW);

          // Contrast around the 0.345 pivot + gentle filmic S-curve:
          // deep but readable blacks, contained highlights.
          graded = (graded - 0.345) * 1.10 + 0.349;
          vec3 sCurve = graded * graded * (3.0 - 2.0 * graded);
          graded = mix(graded, sCurve, 0.20);
          // Teal toe lift so the deepest blacks stay readable, not crushed.
          float toeW = 1.0 - smoothstep(0.0, 0.20, luma0);
          graded += vec3(0.002, 0.007, 0.011) * toeW;
          // Night: lifted readable blue blacks (DRFT night), never a
          // grey wash — toe + low-mid lift only, highlights untouched.
          float nightLiftW = (1.0 - smoothstep(0.0, 0.42, luma0));
          graded += vec3(0.004, 0.009, 0.018) * nightLiftW * uNight;
          graded = mix(graded, graded * vec3(0.94, 1.0, 1.10),
            nightLiftW * uNight * 0.5);

          // Saturation: decor contained at uSaturation (0.944 clear,
          // lowered under rain by caller) while already-saturated
          // pixels (the car paint) are protected toward 1.0, like the
          // reference footage: desaturated test pad, saturated car as
          // the focal point. One extra smoothstep, zero extra passes.
          float luma = dot(graded, vec3(0.2126, 0.7152, 0.0722));
          float chroma = max(graded.r, max(graded.g, graded.b))
                       - min(graded.r, min(graded.g, graded.b));
          float satProtect = smoothstep(0.10, 0.38, chroma);
          float satAmount = mix(uSaturation, 1.0, satProtect * 0.85) + uDrift * 0.05;
          graded = mix(vec3(luma), graded, satAmount);

          // Soft shoulder above 0.746 (0.65 slope). ACES already rolled
          // highlights off, but the first version's 0.85 slope let the
          // contrast push white paint and bright ground to clipping.
          vec3 over = max(graded - 0.746, 0.0);
          graded = graded - over * 0.35;

          // Vignette: 1.0 - 0.42 * d² (≈ -21% in the corners, centre
          // untouched — the recipe's 1.033 base brightened the centre
          // where the car sits).
          vec2 p = vUv - 0.5;
          graded *= 1.0 - (0.22 + uDrift * 0.16) * dot(p, p); // light vignette, deepens slightly in a slide

          // Fine grain ±0.0037, animated per frame.
          float grain = hash12(vUv * vec2(1920.0, 1080.0) + fract(uTime) * 271.0) - 0.5;
          graded += grain * uGrain;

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

  /** DRFT photo-grade amount 0..1 (caller animates with weather). */
  public setPhoto(photo: number): void {
    this.gradePass.uniforms.uPhoto.value = Math.max(0, Math.min(1, photo));
  }

  /** Photoreal condition grade (caller animates with weather). */
  public setPhotoreal(warm: number, night: number, grain: number): void {
    this.gradePass.uniforms.uWarm.value = Math.max(0, Math.min(1, warm));
    this.gradePass.uniforms.uNight.value = Math.max(0, Math.min(1, night));
    this.gradePass.uniforms.uGrain.value = Math.max(0, Math.min(0.01, grain));
  }

  /** Quality-gated local contrast amount. */
  public setClarity(clarity: number): void {
    this.gradePass.uniforms.uClarity.value = Math.max(0, Math.min(0.3, clarity));
  }

  /** Peripheral speed blur 0..1 (caller gates camera/quality). */
  public setSpeedBlur(blur: number): void {
    this.gradePass.uniforms.uSpeedBlur.value = Math.max(0, Math.min(1, blur));
  }

  /** drft_realism slide amount 0..1 (caller smooths). */
  public setDrift(drift: number): void {
    this.gradePass.uniforms.uDrift.value = Math.max(0, Math.min(1, drift));
  }

  // Last applied (width, height, pixelRatio): re-applying the same size
  // (weather/quality changes call setSize+setPixelRatio every time) used
  // to realloc every composer/bloom render target — a visible hitch and
  // a black flash on some GPUs. Skip no-op resizes entirely.
  private appliedSizeKey = '';
  private appliedPixelRatio = -1;
  private composerWidth = -1;
  private composerHeight = -1;

  private applySize(): void {
    const key = `${this.width}x${this.height}@${this.pixelRatio}`;
    if (key === this.appliedSizeKey) return;
    this.appliedSizeKey = key;
    // setPixelRatio already re-sizes the composer internally; calling
    // setSize right after would realloc the same targets twice.
    if (this.pixelRatio !== this.appliedPixelRatio) {
      this.appliedPixelRatio = this.pixelRatio;
      this.composer.setPixelRatio(this.pixelRatio);
      if (this.width !== this.composerWidth || this.height !== this.composerHeight) {
        this.composer.setSize(this.width, this.height);
      }
    } else {
      this.composer.setSize(this.width, this.height);
    }
    this.composerWidth = this.width;
    this.composerHeight = this.height;
    (this.gradePass.uniforms.uTexel.value as THREE.Vector2).set(
      1 / Math.max(1, this.width * this.pixelRatio),
      1 / Math.max(1, this.height * this.pixelRatio)
    );
    // Bloom at quarter render resolution (iteration 4, was 0.35):
    // threshold 1.35 / strength 0.16 / radius 0.35 unchanged — only
    // the mip chain's working size shrinks. The halo is a soft
    // low-frequency glow; at 0.25x its internal targets sit at
    // ~1/16 render pixels and the composite is indistinguishable,
    // while the chain costs ~half of the 0.35 version.
    this.bloomPass.setSize(
      Math.max(1, Math.round(this.width * this.pixelRatio * 0.25)),
      Math.max(1, Math.round(this.height * this.pixelRatio * 0.25))
    );
  }

  public setSize(width: number, height: number): void {
    this.width = width;
    this.height = height;
    this.applySize();
  }

  public setPixelRatio(pixelRatio: number): void {
    this.pixelRatio = pixelRatio;
    this.applySize();
  }

  /**
   * MSAA samples for the composer's render targets (0 = off, software GL).
   * Changing samples needs fresh framebuffers, so the composer buffers are
   * reset with a new target; passes and their sizes are untouched.
   */
  public setSamples(samples: number): void {
    const next = this.clampSamples(samples);
    if (next === this.samples) return;
    this.samples = next;
    this.composer.reset(this.createRenderTarget(next));
  }

  public get currentSamples(): number {
    return this.samples;
  }

  private clampSamples(samples: number): number {
    return Math.max(0, Math.min(Math.floor(samples), this.maxSamples));
  }

  private createRenderTarget(samples: number): THREE.WebGLRenderTarget {
    const target = new THREE.WebGLRenderTarget(
      Math.max(1, Math.round(this.width * this.pixelRatio)),
      Math.max(1, Math.round(this.height * this.pixelRatio)),
      { type: THREE.HalfFloatType, samples }
    );
    target.texture.name = 'StradaGrade.rt';
    return target;
  }

  public render(timeSec: number): void {
    this.gradePass.uniforms.uTime.value = timeSec;
    // Atmosphere animates renderer.toneMappingExposure; the fused
    // ACES in the grade shader must track it exactly (OutputPass did).
    if (this.renderer) {
      this.gradePass.uniforms.uExposure.value =
        this.renderer.toneMappingExposure;
    }
    this.composer.render();
  }

  public dispose(): void {
    this.bloomPass.dispose();
    this.gradePass.dispose();
    this.composer.dispose();
  }
}
