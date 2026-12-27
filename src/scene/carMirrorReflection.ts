import * as THREE from 'three';

export interface CarMirrorUniforms {
  uMirrorCube: { value: THREE.CubeTexture };
  uMirrorEnabled: { value: number };
  uMirrorStrength: { value: number };
  uMirrorTintMix: { value: number };
}

/**
 * Pure helper computing mirror-finish reflectivity settings from a paint's
 * clearcoat amount. Glossy paints (clearcoat >= 0.9) become razor-sharp
 * liquid mirrors; matte/frozen finishes stay realistically satin.
 */
export function computeMirrorReflectivity(clearcoat: number): {
  strength: number;
  tintMix: number;
  bumpScale: number;
} {
  const c = Math.max(0, Math.min(1, clearcoat));
  if (c < 0.5) {
    // Matte / frozen finish: subtle real-scene reflection only
    return { strength: 0.08, tintMix: 0.65, bumpScale: 0.00032 };
  }
  const t = Math.max(0, Math.min(1, (c - 0.5) / 0.5));
  return {
    // 0.54 => crisp real-scene clearcoat reflection without turning paint into chrome
    strength: 0.30 + t * 0.24,
    // Strong paint-color tint so each finish preserves its real automotive hue
    tintMix: 0.62,
    // Zero micro-flake bump on glossy clearcoat so reflection lines stay glass-smooth
    bumpScale: 0,
  };
}

/**
 * Real-time CubeCamera capture used EXCLUSIVELY by the car bodywork shader
 * so reflections sample MIP 0 directly with `textureCube(uMirrorCube, R)` —
 * bypassing Three.js' automatic PMREM blur that softens `material.envMap`.
 */
export class CarMirrorReflection {
  public readonly renderTarget: THREE.WebGLCubeRenderTarget;
  public readonly cubeCamera: THREE.CubeCamera;
  public readonly uniforms: CarMirrorUniforms;
  private readonly lastCapturePos = new THREE.Vector3(1e9, 1e9, 1e9);
  private hasCaptured = false;
  private updating = false;
  private frameCounter = 0;

  constructor(size = 256) {
    const safeSize = Math.max(64, size);
    this.renderTarget = new THREE.WebGLCubeRenderTarget(safeSize, {
      type: THREE.HalfFloatType,
      generateMipmaps: false,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: true,
      stencilBuffer: false,
    });
    this.renderTarget.texture.name = 'CarMirrorReflection.cube';
    this.cubeCamera = new THREE.CubeCamera(0.25, 620, this.renderTarget);
    this.uniforms = {
      uMirrorCube: { value: this.renderTarget.texture },
      uMirrorEnabled: { value: 0.0 },
      uMirrorStrength: { value: 0.94 },
      uMirrorTintMix: { value: 0.34 },
    };
  }

  public get isCaptured(): boolean {
    return this.hasCaptured;
  }

  /** Marks the cube map dirty so the next frame captures all 6 faces immediately. */
  public markDirty(): void {
    this.hasCaptured = false;
    this.lastCapturePos.set(1e9, 1e9, 1e9);
  }

  /**
   * Captures the real 3D scene around the car into the cube map.
   * Skips re-rendering when parked and already captured (0 ms cost when idle),
   * and throttles updates while driving to preserve smooth FPS.
   */
  public update(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    worldX: number,
    worldY: number,
    worldZ: number,
    hiddenObjects: ReadonlyArray<THREE.Object3D | null | undefined>,
    isMoving: boolean,
    frameStride = 2
  ): boolean {
    if (this.updating) return false;
    const dx = worldX - this.lastCapturePos.x;
    const dy = worldY - this.lastCapturePos.y;
    const dz = worldZ - this.lastCapturePos.z;
    const movedSq = dx * dx + dy * dy + dz * dz;

    if (this.hasCaptured) {
      if (!isMoving && movedSq < 0.06) return false;
      this.frameCounter++;
      if (movedSq < 25.0 && this.frameCounter % Math.max(1, frameStride) !== 0) {
        return false;
      }
    }

    const validHidden: Array<{ obj: THREE.Object3D; vis: boolean }> = [];
    for (let i = 0; i < hiddenObjects.length; i++) {
      const obj = hiddenObjects[i];
      if (!obj) continue;
      validHidden.push({ obj, vis: obj.visible });
      obj.visible = false;
    }

    const prevTarget = renderer.getRenderTarget();
    const prevShadowAuto = renderer.shadowMap.autoUpdate;
    const prevShadowNeeds = renderer.shadowMap.needsUpdate;
    const prevXr = renderer.xr.enabled;

    this.updating = true;
    try {
      this.cubeCamera.position.set(worldX, worldY, worldZ);
      this.cubeCamera.updateMatrixWorld(true);
      renderer.xr.enabled = false;
      renderer.shadowMap.autoUpdate = false;
      renderer.shadowMap.needsUpdate = false;
      this.cubeCamera.update(renderer, scene);
      this.lastCapturePos.set(worldX, worldY, worldZ);
      this.hasCaptured = true;
      this.uniforms.uMirrorEnabled.value = 1.0;
      return true;
    } finally {
      this.updating = false;
      renderer.xr.enabled = prevXr;
      renderer.shadowMap.autoUpdate = prevShadowAuto;
      renderer.shadowMap.needsUpdate = prevShadowNeeds;
      renderer.setRenderTarget(prevTarget);
      for (let i = 0; i < validHidden.length; i++) {
        validHidden[i].obj.visible = validHidden[i].vis;
      }
    }
  }

  public dispose(): void {
    this.renderTarget.dispose();
  }
}

const mirrorPatchedMaterials = new WeakSet<THREE.Material>();

/**
 * Patches a car bodywork `MeshPhysicalMaterial` to sample the live `CubeCamera`
 * directly with world-space `reflect(-V, N)` — razor-sharp mirror reflections
 * that bend cleanly around curved panels, JBeam crash dents, and raindrops.
 * Chains safely with `jbeamGpuSkinning` and `realisticGraphics`.
 */
export function patchCarPaintWithMirror(
  mat: THREE.MeshPhysicalMaterial,
  uniforms: CarMirrorUniforms
): void {
  if (mirrorPatchedMaterials.has(mat)) return;
  mirrorPatchedMaterials.add(mat);

  const prevCompile = mat.onBeforeCompile;
  const prevCacheKey = mat.customProgramCacheKey?.bind(mat);

  mat.onBeforeCompile = (shader, renderer) => {
    if (prevCompile) prevCompile.call(mat, shader, renderer);

    shader.uniforms.uMirrorCube = uniforms.uMirrorCube;
    shader.uniforms.uMirrorEnabled = uniforms.uMirrorEnabled;
    shader.uniforms.uMirrorStrength = uniforms.uMirrorStrength;
    shader.uniforms.uMirrorTintMix = uniforms.uMirrorTintMix;

    if (!shader.fragmentShader.includes('uniform samplerCube uMirrorCube;')) {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <common>',
        `#include <common>
        uniform samplerCube uMirrorCube;
        uniform float uMirrorEnabled;
        uniform float uMirrorStrength;
        uniform float uMirrorTintMix;`
      );
    }

    if (shader.fragmentShader.includes('#include <opaque_fragment>')) {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <opaque_fragment>',
        `{
          if (uMirrorEnabled > 0.5 && uMirrorStrength > 0.01) {
            // Convert view-space normal (includes JBeam crumple, creases & raindrops)
            // and view ray back to world space using orthonormal transpose(mat3(viewMatrix)).
            vec3 mWorldN = normalize((vec4(normalize(normal), 0.0) * viewMatrix).xyz);
            vec3 mWorldV = normalize((vec4(normalize(vViewPosition), 0.0) * viewMatrix).xyz);
            vec3 mWorldR = reflect(-mWorldV, mWorldN);

            vec3 mCube = textureCube(uMirrorCube, mWorldR).rgb;
            // ES2-safe NaN/Inf guard + gentle HDR cap so sky/lamps sparkle cleanly
            if (!(mCube.r >= 0.0)) mCube.r = 0.0;
            if (!(mCube.g >= 0.0)) mCube.g = 0.0;
            if (!(mCube.b >= 0.0)) mCube.b = 0.0;
            mCube = min(mCube, vec3(10.0));

            // Keep soot/crushed matte areas un-mirrored if roughness was pushed high
            float mGlossGate = 1.0 - smoothstep(0.18, 0.72, roughnessFactor);
            float mNdv = clamp(dot(mWorldN, mWorldV), 0.0, 1.0);
            // Natural automotive clearcoat Fresnel: rich paint color head-on, crisp mirror at grazing angles
            float mFres = 0.30 + 0.70 * pow(1.0 - mNdv, 3.2);

            // Preserve the car's paint color inside the reflection
            vec3 mPaintTint = mix(
              vec3(1.0),
              clamp(diffuseColor.rgb * 1.35 + vec3(0.28), vec3(0.32), vec3(1.0)),
              uMirrorTintMix
            );

            float mBlend = clamp(uMirrorStrength * mFres * mGlossGate, 0.0, 0.62);
            outgoingLight = mix(outgoingLight * 0.85, mCube * mPaintTint * 1.02, mBlend);
          }
        }
        #include <opaque_fragment>`
      );
    }
  };

  mat.customProgramCacheKey = () =>
    `${prevCacheKey ? prevCacheKey() : 'phys'}-mirror-cube-v1`;
  mat.needsUpdate = true;
}
