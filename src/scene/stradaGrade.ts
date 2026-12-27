import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { VolumetricSunShaftsShader } from './realisticGraphics';
import { DEFAULT_FINAL_GRADE, type FinalGradeConfig } from './finalGrade';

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
 *
 * MSAA: rendering through the composer bypasses the canvas' native
 * antialias, so the composer's render targets must carry their own
 * samples — the default EffectComposer target has 0, which left every
 * edge stair-stepped even at Ultra + 150% resolution (Hugo's preview
 * review 2026-12-22). Caller sets samples per quality tier
 * (medium 2 / auto+high 4 / ultra 8, clamped to the GPU's MAX_SAMPLES).
 */
export class StradaGradePipeline {
  private readonly composer: EffectComposer;
  private readonly gtaoPass: GTAOPass;
  private readonly bloomPass: UnrealBloomPass;
  private readonly sunShaftsPass: ShaderPass;
  private readonly gradePass: ShaderPass;
  private bloomEnabled = true;
  private gtaoEnabled = true;
  private sunShaftsEnabled = false;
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

    // Real ground-truth ambient occlusion (radius ~0.5 m) grounds tires, bumpers,
    // barriers, walls, and objects cleanly. Runs at half-res with Poisson denoise.
    this.gtaoPass = new GTAOPass(
      scene,
      camera,
      Math.max(1, Math.round(width * 0.5)),
      Math.max(1, Math.round(height * 0.5))
    );
    this.gtaoPass.output = GTAOPass.OUTPUT.Default;
    this.gtaoPass.blendIntensity = 0.72;
    this.gtaoPass.updateGtaoMaterial({
      radius: 0.5,
      distanceExponent: 1.5,
      thickness: 1.0,
      scale: 1.0,
      samples: 12,
      distanceFallOff: 1.0,
    });
    this.gtaoPass.updatePdMaterial({
      lumaPhi: 10,
      depthPhi: 2,
      normalPhi: 3,
      radius: 6,
      radiusExponent: 2,
      rings: 2,
      samples: 8,
    });
    this.composer.addPass(this.gtaoPass);

    this.bloomPass = new UnrealBloomPass(
      new THREE.Vector2(width, height),
      0.18, // strength: restrained HDR halo so sign lettering stays crisp & readable
      0.45, // radius: multi-mip spread for lamps, tail lights & windows
      1.02 // threshold (linear HDR, HalfFloatType target): only pixels brighter than 1.0
    );
    this.composer.addPass(this.bloomPass);

    // Volumetric fog haze + screen-space sun shafts (runs in linear HDR before ACES)
    this.sunShaftsPass = new ShaderPass(VolumetricSunShaftsShader);
    this.sunShaftsPass.enabled = false;
    this.composer.addPass(this.sunShaftsPass);

    // ACES tone mapping + sRGB conversion (uses renderer settings).
    this.composer.addPass(new OutputPass());

    this.gradePass = new ShaderPass({
      uniforms: {
        tDiffuse: { value: null },
        uTime: { value: 0 },
        uStrength: { value: 1.0 },
        uSaturation: { value: 0.944 },
        uGradeEnabled: { value: DEFAULT_FINAL_GRADE.enabled ? 1.0 : 0.0 },
        uShadowTeal: { value: DEFAULT_FINAL_GRADE.shadowTeal },
        uHighlightWarm: { value: DEFAULT_FINAL_GRADE.highlightWarm },
        uContrast: { value: DEFAULT_FINAL_GRADE.contrast },
        uVignette: { value: DEFAULT_FINAL_GRADE.vignette },
        uGrain: { value: DEFAULT_FINAL_GRADE.grain },
        // drft_realism: 0..1 slide amount, deepens vignette + saturation
        // a touch inside this same pass (no extra pass, bloom untouched).
        uDrift: { value: 0 },
        // DRFT photo grade 0..1 (weather-driven, animated by caller).
        uPhoto: { value: 0.5 },
        // Peripheral speed blur 0..1 (radial taps, same pass).
        uSpeedBlur: { value: 0 },
        // Screen-space micro crevice AO 0..1 (reuses blur taps, zero extra cost).
        uScreenAo: { value: 1.0 },
        uTexel: { value: new THREE.Vector2(1 / 1920, 1 / 1080) },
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
        uniform float uGradeEnabled;
        uniform float uShadowTeal;
        uniform float uHighlightWarm;
        uniform float uContrast;
        uniform float uVignette;
        uniform float uGrain;
        uniform float uDrift;
        uniform float uPhoto;
        uniform float uSpeedBlur;
        uniform float uScreenAo;
        uniform vec2 uTexel;
        varying vec2 vUv;

        float hash12(vec2 p) {
          vec3 p3 = fract(vec3(p.xyx) * 0.1031);
          p3 += dot(p3, p3.yzx + 33.33);
          return fract((p3.x + p3.y) * p3.z);
        }

        void main() {
          vec3 c = texture2D(tDiffuse, vUv).rgb;
          // NaN/Inf guard: one poisoned HDR pixel must not black out the frame.
          if (!(c.r >= 0.0)) c.r = 0.0;
          if (!(c.g >= 0.0)) c.g = 0.0;
          if (!(c.b >= 0.0)) c.b = 0.0;
          c = min(c, vec3(64.0));

          // Instant A/B bypass: shows raw ACES/AgX tone-mapped HDR + bloom.
          if (uGradeEnabled < 0.5) {
            gl_FragColor = vec4(clamp(c, 0.0, 1.0), 1.0);
            return;
          }

          // Peripheral speed blur (DRFT motion-blurred edges): 4 radial
          // taps toward frame centre, weighted to the corners only.
          if (uSpeedBlur > 0.003) {
            vec2 pc = vUv - 0.5;
            float edge = smoothstep(0.18, 0.55, dot(pc, pc));
            vec2 stepUv = pc * (uSpeedBlur * 0.055 * edge);
            vec3 radial = c;
            radial += texture2D(tDiffuse, vUv - stepUv * 0.35).rgb;
            radial += texture2D(tDiffuse, vUv - stepUv * 0.70).rgb;
            radial += texture2D(tDiffuse, vUv - stepUv * 1.05).rgb;
            radial += texture2D(tDiffuse, vUv - stepUv * 1.40).rgb;
            c = mix(c, radial * 0.2, edge * min(1.0, uSpeedBlur * 1.15));
          }

          vec3 graded = c;

          // Local clarity (unsharp mask, 4 taps) + micro crevice AO
          vec3 blur = (
            texture2D(tDiffuse, vUv + vec2(uTexel.x, 0.0)).rgb +
            texture2D(tDiffuse, vUv - vec2(uTexel.x, 0.0)).rgb +
            texture2D(tDiffuse, vUv + vec2(0.0, uTexel.y)).rgb +
            texture2D(tDiffuse, vUv - vec2(0.0, uTexel.y)).rgb
          ) * 0.25;
          blur = clamp(blur, 0.0, 1.0);
          graded += (graded - blur) * 0.14 * uStrength;
          float localCrevice = max(dot(blur - c, vec3(0.2126, 0.7152, 0.0722)), 0.0);
          graded *= 1.0 - clamp(localCrevice * 1.45, 0.0, 0.22) * uScreenAo;

          // Auto day/weather photo tint & forest-green shift (modulated by uStrength)
          float luma0 = dot(graded, vec3(0.2126, 0.7152, 0.0722));
          float shadowW = (1.0 - smoothstep(0.0, 0.45, luma0));
          graded = mix(graded, graded * vec3(0.93, 1.01, 1.09),
            shadowW * uPhoto * 0.35 * uStrength);
          float chroma0 = max(graded.r, max(graded.g, graded.b))
                        - min(graded.r, min(graded.g, graded.b));
          float skyW = smoothstep(0.70, 0.96, luma0)
                     * (1.0 - smoothstep(0.05, 0.18, chroma0))
                     * clamp((graded.b - graded.r) * 7.0, 0.0, 1.0);
          graded += vec3(0.030, 0.034, 0.038) * skyW * uPhoto * uStrength;

          float greenness = clamp(graded.g - max(graded.r, graded.b), 0.0, 1.0);
          float greenW = clamp(greenness * 2.4, 0.0, 0.55) * uStrength;
          graded = mix(graded,
            vec3(graded.r * 0.90, graded.g * 0.93, graded.b * 1.05 + greenness * 0.30),
            greenW);

          // User-controlled final grade: shadows -> teal, highlights -> warm orange
          float tealAmt = uShadowTeal * 2.22;
          graded += vec3(-0.005, 0.011, 0.022) * shadowW * tealAmt;
          graded = mix(graded, graded * vec3(0.93, 1.02, 1.09), clamp(shadowW * 0.50 * tealAmt, 0.0, 0.85));

          float highW = smoothstep(0.50, 1.0, luma0);
          float warmAmt = uHighlightWarm * 2.22;
          graded += vec3(0.024, 0.009, -0.016) * highW * warmAmt;

          // Contrast around 0.34 pivot + gentle filmic S-curve + readable toe lift
          graded = (graded - 0.340) * uContrast + 0.345;
          vec3 sCurve = graded * graded * (3.0 - 2.0 * graded);
          graded = mix(graded, sCurve, 0.22 * uStrength);
          float toeW = 1.0 - smoothstep(0.0, 0.18, luma0);
          graded += vec3(0.002, 0.005, 0.008) * toeW * uStrength;

          // Saturation containment on decor while protecting car paint chroma
          float luma = dot(graded, vec3(0.2126, 0.7152, 0.0722));
          float chroma = max(graded.r, max(graded.g, graded.b))
                       - min(graded.r, min(graded.g, graded.b));
          float satProtect = smoothstep(0.10, 0.38, chroma);
          float satAmount = mix(uSaturation, 1.0, satProtect * 0.88) + uDrift * 0.05;
          graded = mix(vec3(luma), graded, mix(1.0, satAmount, uStrength));

          // Soft highlight shoulder so clearcoat reflections sparkle cleanly
          vec3 over = max(graded - 0.860, 0.0);
          graded = graded - over * 0.22;

          // Light edge vignette (centre untouched)
          vec2 p = vUv - 0.5;
          graded *= 1.0 - (uVignette * 0.78 + uDrift * 0.16) * dot(p, p);

          // Very fine resolution-matched animated film grain (1 pixel per grain cell)
          vec2 grainCoord = vUv / max(uTexel, vec2(0.0001));
          float grain = hash12(grainCoord + fract(uTime) * 271.0) - 0.5;
          graded += grain * (uGrain * 0.012);

          gl_FragColor = vec4(clamp(graded, 0.0, 1.0), 1.0);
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

  /** Volumetric fog haze + screen-space sun shafts on/off. */
  public setSunShaftsEnabled(enabled: boolean): void {
    this.sunShaftsEnabled = enabled;
    this.sunShaftsPass.enabled = enabled;
  }

  public get isSunShaftsEnabled(): boolean {
    return this.sunShaftsEnabled;
  }

  public setSunShaftsParams(
    x: number,
    y: number,
    visibility: number,
    sunColor: THREE.Color,
    fogColor: THREE.Color,
    hazeStrength: number,
    timeSec: number
  ): void {
    const active =
      this.sunShaftsEnabled && (visibility > 0.01 || hazeStrength > 0.005);
    this.sunShaftsPass.enabled = active;
    if (!active) return;
    const u = this.sunShaftsPass.uniforms;
    (u.uSunScreenPos.value as THREE.Vector2).set(x, y);
    u.uSunVisibility.value = visibility;
    (u.uSunColor.value as THREE.Color).copy(sunColor);
    (u.uFogColor.value as THREE.Color).copy(fogColor);
    u.uHazeStrength.value = hazeStrength;
    u.uTime.value = timeSec;
  }

  /** Real GTAO (0.5 m radius) + subtle micro crevice AO on/off. */
  public setScreenAoEnabled(enabled: boolean): void {
    this.gtaoEnabled = enabled;
    this.gtaoPass.enabled = enabled;
    this.gradePass.uniforms.uScreenAo.value = enabled ? 0.35 : 0.0;
  }

  public get isGtaoEnabled(): boolean {
    return this.gtaoEnabled;
  }

  /** 1 = full day grade, lower at night so blacks stay black. */
  public setStrength(strength: number): void {
    this.gradePass.uniforms.uStrength.value = strength;
  }

  /** Updates the single-pass final grade controls (on/off, split-tone, contrast, vignette, grain). */
  public setFinalGrade(cfg: FinalGradeConfig): void {
    const u = this.gradePass.uniforms;
    u.uGradeEnabled.value = cfg.enabled ? 1.0 : 0.0;
    u.uShadowTeal.value = Math.max(0, Math.min(1, cfg.shadowTeal));
    u.uHighlightWarm.value = Math.max(0, Math.min(1, cfg.highlightWarm));
    u.uContrast.value = Math.max(0.85, Math.min(1.35, cfg.contrast));
    u.uVignette.value = Math.max(0, Math.min(1, cfg.vignette));
    u.uGrain.value = Math.max(0, Math.min(1, cfg.grain));
  }

  /** Recipe: saturation 0.944 clear, 0.944 - 0.091 under rain. */
  public setSaturation(saturation: number): void {
    this.gradePass.uniforms.uSaturation.value = saturation;
  }

  /** DRFT photo-grade amount 0..1 (caller animates with weather). */
  public setPhoto(photo: number): void {
    this.gradePass.uniforms.uPhoto.value = Math.max(0, Math.min(1, photo));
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
    (this.sunShaftsPass.uniforms.uResolution.value as THREE.Vector2).set(
      Math.max(1, this.width * this.pixelRatio),
      Math.max(1, this.height * this.pixelRatio)
    );
    // Bloom & GTAO at half render resolution (~4x lower fill cost with zero banding)
    const halfW = Math.max(1, Math.round(this.width * this.pixelRatio * 0.5));
    const halfH = Math.max(1, Math.round(this.height * this.pixelRatio * 0.5));
    this.gtaoPass.setSize(halfW, halfH);
    this.bloomPass.setSize(halfW, halfH);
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
    this.composer.render();
  }

  public dispose(): void {
    this.gtaoPass.dispose();
    this.bloomPass.dispose();
    this.sunShaftsPass.dispose();
    this.gradePass.dispose();
    this.composer.dispose();
  }
}
