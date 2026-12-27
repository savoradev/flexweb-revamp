import * as THREE from 'three';

/**
 * Shared uniforms bound to every road material that samples the mirrored
 * below-road planar reflection render target.
 */
export interface RoadPlanarReflectionUniforms {
  uRoadReflMap: { value: THREE.Texture };
  uRoadReflMatrix: { value: THREE.Matrix4 };
  uRoadReflEnabled: { value: number };
  uRoadReflTexel: { value: THREE.Vector2 };
}

/**
 * GLSL snippet defining the anisotropic-blurred wet road reflection sampler.
 *  - Puddles (high `puddleMask`): sharp mirror reflection of the scene.
 *  - Damp asphalt (low `puddleMask`): blurred MUCH more vertically than
 *    horizontally so headlights, taillights, and lamps stretch into long streaks.
 *  - Uses oblique-clipped mirrored camera matrix (`uRoadReflMatrix`).
 */
export const ROAD_PLANAR_REFL_DECLARATIONS = /* glsl */ `
uniform sampler2D uRoadReflMap;
uniform mat4 uRoadReflMatrix;
uniform float uRoadReflEnabled;
uniform vec2 uRoadReflTexel;

vec3 sampleRoadPlanarRefl(vec3 worldPos, float puddleMask, float timeSec) {
  vec4 proj = uRoadReflMatrix * vec4(worldPos, 1.0);
  if (proj.w <= 0.001) return vec3(0.0);
  vec2 baseUv = proj.xy / proj.w;
  // Subtle micro-ripple distortion on damp/puddle surfaces
  float rip = sin(worldPos.x * 7.5 + timeSec * 1.4) * cos(worldPos.z * 6.8 - timeSec * 1.1);
  baseUv.x += rip * uRoadReflTexel.x * mix(0.8, 0.35, puddleMask);

  // Sharp mirror inside puddles; strongly vertically-stretched blur on damp asphalt
  // (vertical radius ~13x horizontal radius -> long wet-road light streaks!)
  float spread = mix(1.0, 0.14, puddleMask);
  float vStep = uRoadReflTexel.y * 9.5 * spread;
  float hStep = uRoadReflTexel.x * 0.75 * spread;

  vec3 acc = texture2D(uRoadReflMap, clamp(baseUv, vec2(0.002), vec2(0.998))).rgb * 0.28;
  acc += texture2D(uRoadReflMap, clamp(baseUv + vec2( hStep * 0.5,  vStep * 1.0), vec2(0.002), vec2(0.998))).rgb * 0.15;
  acc += texture2D(uRoadReflMap, clamp(baseUv + vec2(-hStep * 0.5, -vStep * 1.0), vec2(0.002), vec2(0.998))).rgb * 0.15;
  acc += texture2D(uRoadReflMap, clamp(baseUv + vec2(-hStep * 0.8,  vStep * 2.1), vec2(0.002), vec2(0.998))).rgb * 0.12;
  acc += texture2D(uRoadReflMap, clamp(baseUv + vec2( hStep * 0.8, -vStep * 2.1), vec2(0.002), vec2(0.998))).rgb * 0.12;
  acc += texture2D(uRoadReflMap, clamp(baseUv + vec2( 0.0,          vStep * 3.4), vec2(0.002), vec2(0.998))).rgb * 0.09;
  acc += texture2D(uRoadReflMap, clamp(baseUv + vec2( 0.0,         -vStep * 3.4), vec2(0.002), vec2(0.998))).rgb * 0.09;

  // ES2-safe NaN/Inf guard
  if (!(acc.r >= 0.0)) acc.r = 0.0;
  if (!(acc.g >= 0.0)) acc.g = 0.0;
  if (!(acc.b >= 0.0)) acc.b = 0.0;
  return min(acc, vec3(12.0));
}
`;

const _camWorldPos = new THREE.Vector3();
const _camLookAt = new THREE.Vector3();
const _camForward = new THREE.Vector3();
const _camUp = new THREE.Vector3();
const _planeNormal = new THREE.Vector3(0, 1, 0);
const _planePoint = new THREE.Vector3();
const _reflPlane = new THREE.Plane();
const _clipPlane = new THREE.Vector4();
const _q = new THREE.Vector4();
const _biasMatrix = new THREE.Matrix4().set(
  0.5, 0.0, 0.0, 0.5,
  0.0, 0.5, 0.0, 0.5,
  0.0, 0.0, 0.5, 0.5,
  0.0, 0.0, 0.0, 1.0
);

/**
 * Pure helper computing the mirrored camera position/target/up across
 * the horizontal road plane `y = planeY` (also exported for Node unit tests).
 */
export function computeMirroredCameraPose(
  cameraPos: THREE.Vector3,
  cameraForward: THREE.Vector3,
  cameraUp: THREE.Vector3,
  planeY: number,
  outPos: THREE.Vector3,
  outTarget: THREE.Vector3,
  outUp: THREE.Vector3
): void {
  outPos.set(cameraPos.x, 2 * planeY - cameraPos.y, cameraPos.z);
  const lookX = cameraPos.x + cameraForward.x * 10;
  const lookY = cameraPos.y + cameraForward.y * 10;
  const lookZ = cameraPos.z + cameraForward.z * 10;
  outTarget.set(lookX, 2 * planeY - lookY, lookZ);
  outUp.set(cameraUp.x, -cameraUp.y, cameraUp.z).normalize();
}

/**
 * Renders the scene from a camera mirrored below the road into an offscreen
 * `HalfFloatType` render target, hiding the road meshes themselves during the
 * reflection pass so the road never reflects its own underside.
 */
export class RoadPlanarReflection {
  public readonly renderTarget: THREE.WebGLRenderTarget;
  public readonly mirrorCamera: THREE.PerspectiveCamera;
  public readonly uniforms: RoadPlanarReflectionUniforms;
  private readonly clipBias = 0.004;
  private rendering = false;

  constructor(width = 512, height = 288) {
    this.renderTarget = new THREE.WebGLRenderTarget(width, height, {
      type: THREE.HalfFloatType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: true,
      stencilBuffer: false,
      samples: 0,
    });
    this.renderTarget.texture.name = 'RoadPlanarReflection.rt';
    this.mirrorCamera = new THREE.PerspectiveCamera();

    this.uniforms = {
      uRoadReflMap: { value: this.renderTarget.texture },
      uRoadReflMatrix: { value: new THREE.Matrix4() },
      uRoadReflEnabled: { value: 0.0 },
      uRoadReflTexel: { value: new THREE.Vector2(1 / width, 1 / height) },
    };
  }

  public get isRendering(): boolean {
    return this.rendering;
  }

  /**
   * Executes the mirrored below-road reflection pass.
   * Automatically hides `roadObjects` during rendering and restores them after.
   */
  public render(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    roadObjects: ReadonlyArray<THREE.Object3D>,
    planeY = 0
  ): void {
    if (this.rendering || roadObjects.length === 0) return;

    camera.updateMatrixWorld();
    camera.getWorldPosition(_camWorldPos);
    // Only reflect when the camera is above the road surface
    if (_camWorldPos.y <= planeY + 0.02) {
      this.uniforms.uRoadReflEnabled.value = 0.0;
      return;
    }

    camera.getWorldDirection(_camForward);
    _camUp.set(0, 1, 0).applyQuaternion(camera.quaternion);

    const mirrorCam = this.mirrorCamera;
    computeMirroredCameraPose(
      _camWorldPos,
      _camForward,
      _camUp,
      planeY,
      mirrorCam.position,
      _camLookAt,
      mirrorCam.up
    );
    mirrorCam.fov = camera.fov;
    mirrorCam.aspect = camera.aspect;
    mirrorCam.near = camera.near;
    mirrorCam.far = camera.far;
    mirrorCam.lookAt(_camLookAt);
    mirrorCam.updateMatrixWorld(true);
    mirrorCam.updateProjectionMatrix();

    // Update projective texture matrix BEFORE oblique clip replacement so
    // sampling uses the true mirrored view-projection frustum.
    this.uniforms.uRoadReflMatrix.value
      .copy(_biasMatrix)
      .multiply(mirrorCam.projectionMatrix)
      .multiply(mirrorCam.matrixWorldInverse);

    // Oblique near-plane clipping (Lengyel) so geometry below y = planeY never leaks into the mirror
    _planePoint.set(0, planeY, 0);
    _reflPlane.setFromNormalAndCoplanarPoint(_planeNormal, _planePoint);
    _reflPlane.applyMatrix4(mirrorCam.matrixWorldInverse);
    _clipPlane.set(
      _reflPlane.normal.x,
      _reflPlane.normal.y,
      _reflPlane.normal.z,
      _reflPlane.constant
    );
    const proj = mirrorCam.projectionMatrix;
    _q.x = (Math.sign(_clipPlane.x) + proj.elements[8]) / proj.elements[0];
    _q.y = (Math.sign(_clipPlane.y) + proj.elements[9]) / proj.elements[5];
    _q.z = -1.0;
    _q.w = (1.0 + proj.elements[10]) / proj.elements[14];
    const denom = _clipPlane.dot(_q);
    if (Math.abs(denom) > 1e-5) {
      _clipPlane.multiplyScalar(2.0 / denom);
      proj.elements[2] = _clipPlane.x;
      proj.elements[6] = _clipPlane.y;
      proj.elements[10] = _clipPlane.z + 1.0 - this.clipBias;
      proj.elements[14] = _clipPlane.w;
    }

    // Hide road meshes themselves (and any overlay objects passed in) while rendering reflection
    const savedVisibility: boolean[] = new Array(roadObjects.length);
    for (let i = 0; i < roadObjects.length; i++) {
      savedVisibility[i] = roadObjects[i].visible;
      roadObjects[i].visible = false;
    }

    const prevTarget = renderer.getRenderTarget();
    const prevXr = renderer.xr.enabled;
    const prevShadowAuto = renderer.shadowMap.autoUpdate;
    const prevShadowNeeds = renderer.shadowMap.needsUpdate;

    this.rendering = true;
    try {
      renderer.xr.enabled = false;
      renderer.shadowMap.autoUpdate = false;
      renderer.shadowMap.needsUpdate = false;
      renderer.setRenderTarget(this.renderTarget);
      renderer.state.buffers.depth.setMask(true);
      renderer.clear(true, true, false);
      renderer.render(scene, mirrorCam);
      this.uniforms.uRoadReflEnabled.value = 1.0;
    } finally {
      this.rendering = false;
      renderer.xr.enabled = prevXr;
      renderer.shadowMap.autoUpdate = prevShadowAuto;
      renderer.shadowMap.needsUpdate = prevShadowNeeds;
      renderer.setRenderTarget(prevTarget);
      for (let i = 0; i < roadObjects.length; i++) {
        roadObjects[i].visible = savedVisibility[i];
      }
    }
  }

  public dispose(): void {
    this.renderTarget.dispose();
  }
}
