import * as THREE from 'three';

export interface LiveDashboardCluster {
  /** Analog needle cluster (behind the steering wheel). */
  material: THREE.MeshStandardMaterial;
  /** The single centre infotainment screen. */
  centerMaterial: THREE.MeshStandardMaterial;
  /** Wide curved dash surface: analog cluster on the driver side,
   *  dark gap, centre infotainment — one mesh, Hugo's layout. */
  combinedMaterial: THREE.MeshStandardMaterial;
  texture: THREE.CanvasTexture | null;
  update: (speedKmh: number, rpm: number, gear: string, nowMs?: number, force?: boolean) => void;
  dispose: () => void;
}

export type DashboardVariant = 'g82' | 'f82' | 'x7' | 'lux' | 'muscle' | 'hyper' | 'w203' | 'mk2gti' | 'offroad';

/**
 * Oval-dial correction (Hugo, 2026-12-26): the canvas is bbox-mapped
 * onto a physical screen whose aspect differs from the canvas, so a
 * pixel-circle dial renders as a wide oval. Measured screen sizes
 * (car-local metres, post-normalisation): G82 curved dash screen
 * 0.774 wide, dy 0.075 / dz 0.143 (surface height 0.1615) under the
 * 1280x320 combined canvas -> 1.198x horizontal stretch; X7 curved
 * dashscreen 0.645, dy 0.067 / dz 0.135 (surface 0.1507) -> 1.070x;
 * F82 synthetic cluster plane 0.258x0.098 under the 640x320 analog
 * canvas -> 1.316x. Drawing the dial as an ellipse with
 * rx/ry = 1/stretch cancels it; a further 2.5% squeeze compensates
 * cockpit foreshortening (eye above a raked screen compresses the
 * dial's apparent height). Fonts are NOT scaled, only geometry.
 */
export function dialOvalCorrection(
  meshWidthM: number,
  meshDyM: number,
  meshDzM: number,
  canvasW: number,
  canvasH: number,
  cockpitCompensation = 0.975
): number {
  const surfaceH = Math.hypot(meshDyM, meshDzM);
  if (!(meshWidthM > 0) || !(surfaceH > 0) || !(canvasW > 0) || !(canvasH > 0)) return 1;
  const stretch = canvasH / surfaceH / (canvasW / meshWidthM);
  return Math.max(0.5, Math.min(1, cockpitCompensation / stretch));
}

/** rx/ry for the needle dials per variant (see above): ~0.814/0.741/0.911. */
export const DIAL_CORRECTION: Record<DashboardVariant, number> = {
  g82: dialOvalCorrection(0.774, 0.075, 0.143, 1280, 320),
  f82: dialOvalCorrection(0.258, 0.098, 0, 640, 320),
  x7: dialOvalCorrection(0.645, 0.067, 0.135, 1280, 320),
  // Luxury Sedan: model gauges_screen 0.19x0.09 m behind the wheel.
  lux: dialOvalCorrection(0.19, 0.09, 0.02, 640, 320),
  // Muscle Demon / Hyper GT: rebuilt cluster planes 0.26x0.10 m.
  muscle: dialOvalCorrection(0.26, 0.1, 0, 640, 320),
  hyper: dialOvalCorrection(0.26, 0.1, 0, 640, 320),
  // Classic Sedan: original dial faces + needle stay (no added
  // cluster); entry only sizes the added centre screen artwork.
  w203: dialOvalCorrection(0.24, 0.12, 0, 640, 320),
  // Classic Hatch: original dial faces + needles stay; no added
  // cluster or centre screen (Hugo 2026-12-31 evening).
  mk2gti: dialOvalCorrection(0.22, 0.11, 0, 640, 320),
  // Off-Road Pickup: original dials/screen stay switched OFF (Hugo
  // 2026-12-31 evening rule); entry is a dummy for the exhaustive Record.
  offroad: dialOvalCorrection(0.35, 0.12, 0, 640, 320),
};

/**
 * Horizontal squeeze for the centre-screen artwork so map/text are not
 * stretched either. G82/F82 centre content shares the dial surface
 * correction; the X7 centre screen is its own 0.34x0.13 plane under
 * the 640x320 centre canvas (1.308x stretch -> ~0.746).
 */
export const CENTER_SCREEN_CORRECTION: Record<DashboardVariant, number> = {
  g82: DIAL_CORRECTION.g82,
  f82: DIAL_CORRECTION.f82,
  x7: dialOvalCorrection(0.34, 0.13, 0, 640, 320),
  lux: DIAL_CORRECTION.lux,
  muscle: DIAL_CORRECTION.muscle,
  hyper: DIAL_CORRECTION.hyper,
  w203: DIAL_CORRECTION.w203,
  mk2gti: DIAL_CORRECTION.mk2gti,
  offroad: DIAL_CORRECTION.offroad,
};

export interface AirbagTextileTextures {
  map: THREE.CanvasTexture | null;
  bumpMap: THREE.CanvasTexture | null;
}

/**
 * Interior instruments. Hugo 2026-12-27: "n'ajoute pas de speedmeter
 * pour les voitures qui en ont un dans leur modele 3D". Visual audit
 * (cockpit captures with every added cluster removed, 2026-12-27):
 *  - F82: complete original dial faces in the interior geometry plus
 *    4 separate needle nodes (etk_gauges) whose group origins are the
 *    dial pivots -> NO added cluster; the original speedo/tacho
 *    needles are rotated live (see loadGltfCar).
 *  - X7: original dashscreen carries a real instrument texture
 *    (digital speedo/tacho, centre "0 km/h") -> NO added cluster over
 *    it; the centre digit is composited live onto the model's own
 *    texture (see loadGltfCar). The single added centre screen stays
 *    on the dash centre, clear of the original cluster.
 *  - G82: dash_screen is a plain black surface (no instrument
 *    texture), speedUI a blank grey quad, needle/tach fragments with
 *    no dial faces -> nothing exploitable, so the live cluster is
 *    drawn on the model's own dash_screen surface.
 *  - Luxury Sedan: blank binnacle (no gauges_screen node at all),
 *    centre w206_screen plain black -> added needle plane, centre
 *    drawn on the model screen.
 *  - Muscle Demon / Hyper GT: no instruments (blank dash / carbon
 *    cluster surround only) -> added needle plane + centre screen.
 *  - Classic Sedan: original dial strip + speedo needle node in the
 *    model -> NO added cluster; the original needle is rotated live
 *    and only the single centre screen is added (see loadGltfCar).
 * Canvas textures are dirty-throttled to <= 12 Hz (zero FPS impact).
 */

/**
 * Rotation (rad) for an original F82 needle, applied around the
 * dial normal pointing at the driver (the dial plane is raked, so
 * rotating around plain Z buries the needle tip behind the dial
 * face at some angles - verified in cockpit captures). The model
 * needles rest pointing straight up; the dial faces put 0 at
 * lower-left and full scale at lower-right, a 270-degree sweep, so
 * frac 0 -> +135deg around the driver-facing normal (lower-left on
 * screen), 0.5 -> up, 1 -> -135deg (lower-right).
 */
export function originalNeedleAngleRad(frac: number): number {
  const f = Math.max(0, Math.min(1, frac));
  return ((135 - f * 270) * Math.PI) / 180;
}
export function createLiveDashboardCluster(maxAniso = 4, variant: DashboardVariant = 'g82'): LiveDashboardCluster {
  const fallback = () =>
    new THREE.MeshStandardMaterial({
      color: new THREE.Color('#0c121c'),
      emissive: new THREE.Color('#1e293b'),
      emissiveIntensity: 0.9,
      roughness: 0.22,
      metalness: 0.08,
      side: THREE.DoubleSide,
    });
  if (typeof document === 'undefined') {
    const material = fallback();
    const centerMaterial = fallback();
    const combinedMaterial = fallback();
    return {
      material,
      centerMaterial,
      combinedMaterial,
      texture: null,
      update: () => {},
      dispose: () => {
        material.dispose();
        centerMaterial.dispose();
        combinedMaterial.dispose();
      },
    };
  }

  const makeCanvas = (w: number, h: number) => {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = Math.min(4, maxAniso);
    texture.minFilter = THREE.LinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.generateMipmaps = false;
    const material = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#090d14'),
      map: texture,
      emissive: new THREE.Color('#ffffff'),
      emissiveMap: texture,
      emissiveIntensity: 1.15,
      roughness: 0.18,
      metalness: 0.05,
      envMapIntensity: 0.5,
      side: THREE.DoubleSide,
    });
    return { canvas, ctx: canvas.getContext('2d'), texture, material };
  };

  const analog = makeCanvas(640, 320);
  const center = makeCanvas(640, 320);
  const combined = makeCanvas(1280, 320);

  type Ctx = CanvasRenderingContext2D;
  // Dial sweep: 0 at lower-left (135°), full at lower-right (405°).
  const dialAngle = (frac: number) => Math.PI * (0.75 + Math.max(0, Math.min(1, frac)) * 1.5);

  const drawDial = (
    ctx: Ctx,
    cx: number,
    cy: number,
    r: number,
    frac: number,
    majorTicks: number,
    label: (i: number) => string,
    unit: string,
    redFrom: number,
    corr = 1
  ) => {
    // Ellipse radii: rx is pre-squeezed so the dial is round on the
    // physical screen (see DIAL_CORRECTION); ry/font sizes unchanged.
    const rx = r * corr;
    const ry = r;
    // Recessed black dial face with a machined ring, like the originals.
    const face = ctx.createRadialGradient(cx, cy, r * 0.1, cx, cy, r);
    face.addColorStop(0, '#171b21');
    face.addColorStop(0.8, '#0b0e13');
    face.addColorStop(1, '#05070a');
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
    ctx.fillStyle = face;
    ctx.fill();
    ctx.lineWidth = Math.max(2, r * 0.035);
    ctx.strokeStyle = 'rgba(203,213,225,0.55)';
    ctx.stroke();
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx * 0.92, ry * 0.92, 0, 0, Math.PI * 2);
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(148,163,184,0.25)';
    ctx.stroke();

    // Red zone arc.
    if (redFrom < 1) {
      ctx.beginPath();
      ctx.ellipse(cx, cy, rx * 0.86, ry * 0.86, 0, dialAngle(redFrom), dialAngle(1));
      ctx.lineWidth = r * 0.07;
      ctx.strokeStyle = 'rgba(225,29,72,0.85)';
      ctx.stroke();
    }
    // Ticks + numerals.
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let i = 0; i <= majorTicks * 2; i++) {
      const f = i / (majorTicks * 2);
      const a = dialAngle(f);
      const major = i % 2 === 0;
      const f0 = major ? 0.78 : 0.83;
      const f1 = 0.9;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * rx * f0, cy + Math.sin(a) * ry * f0);
      ctx.lineTo(cx + Math.cos(a) * rx * f1, cy + Math.sin(a) * ry * f1);
      ctx.lineWidth = major ? Math.max(2, r * 0.03) : 1;
      ctx.strokeStyle = f >= redFrom ? '#fb7185' : 'rgba(226,232,240,0.9)';
      ctx.stroke();
      if (major) {
        ctx.font = `700 ${Math.round(r * 0.19)}px Inter, system-ui, sans-serif`;
        ctx.fillStyle = f >= redFrom ? '#fb7185' : '#e2e8f0';
        ctx.fillText(label(i / 2), cx + Math.cos(a) * rx * 0.62, cy + Math.sin(a) * ry * 0.62);
      }
    }
    ctx.font = `600 ${Math.round(r * 0.13)}px Inter, system-ui, sans-serif`;
    ctx.fillStyle = 'rgba(148,163,184,0.9)';
    ctx.fillText(unit, cx, cy + ry * 0.42);

    // Needle with counterweight tail and centre cap.
    const a = dialAngle(frac);
    ctx.beginPath();
    ctx.moveTo(cx - Math.cos(a) * rx * 0.18, cy - Math.sin(a) * ry * 0.18);
    ctx.lineTo(cx + Math.cos(a) * rx * 0.84, cy + Math.sin(a) * ry * 0.84);
    ctx.lineWidth = Math.max(2.5, r * 0.045);
    ctx.lineCap = 'round';
    ctx.strokeStyle = '#f43f5e';
    ctx.stroke();
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx * 0.09, ry * 0.09, 0, 0, Math.PI * 2);
    ctx.fillStyle = '#1f2937';
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = 'rgba(203,213,225,0.7)';
    ctx.stroke();
  };

  const drawAnalog = (ctx: Ctx, x: number, y: number, w: number, h: number, speed: number, rpm: number, gear: string, corr = DIAL_CORRECTION[variant]) => {
    ctx.fillStyle = '#05070a';
    ctx.fillRect(x, y, w, h);
    // F82 dials shrink a touch so the corrected ellipse clears the bezel.
    const r = Math.min(w * 0.235, h * 0.46) * (variant === 'f82' ? 0.94 : 1);
    const cy = y + h * 0.52;
    // Original layout: speedometer left, tachometer right, gear between.
    drawDial(ctx, x + w * 0.27, cy, r, speed / 280, 7, (i) => String(i * 40), 'km/h', 0.86, corr);
    drawDial(ctx, x + w * 0.73, cy, r, rpm / 8000, 8, (i) => String(i), 'x1000/min', 0.875, corr);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `800 ${Math.round(h * 0.16)}px Inter, system-ui, sans-serif`;
    ctx.fillStyle = rpm >= 6900 ? '#fb7185' : '#f8fafc';
    ctx.fillText(gear || 'N', x + w * 0.5, cy + h * 0.3);
  };

  const drawCenter = (ctx: Ctx, x: number, y: number, w: number, h: number, gear: string, squeeze = CENTER_SCREEN_CORRECTION[variant]) => {
    // Background fills the full sub-rect; artwork is pre-squeezed
    // horizontally around the sub-rect centre so it is not stretched
    // by the physical screen aspect (same correction as the dials).
    ctx.fillStyle = '#070d16';
    ctx.fillRect(x, y, w, h);
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.clip();
    ctx.translate(x + w / 2, 0);
    ctx.scale(squeeze, 1);
    ctx.translate(-(x + w / 2), 0);
    // The ONE centre screen: navigation-style infotainment, no speedo.
    const bg = ctx.createLinearGradient(x, y, x, y + h);
    bg.addColorStop(0, '#0d1622');
    bg.addColorStop(1, '#070d16');
    ctx.fillStyle = bg;
    ctx.fillRect(x, y, w, h);
    // Stylised road map.
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.clip();
    ctx.strokeStyle = 'rgba(71,85,105,0.55)';
    ctx.lineWidth = Math.max(2, h * 0.012);
    for (let i = -2; i < 8; i++) {
      ctx.beginPath();
      ctx.moveTo(x + (i * w) / 6, y + h);
      ctx.lineTo(x + (i * w) / 6 + w * 0.18, y);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(x, y + (i * h) / 5);
      ctx.lineTo(x + w, y + (i * h) / 5 - h * 0.12);
      ctx.stroke();
    }
    // Route.
    ctx.beginPath();
    ctx.moveTo(x + w * 0.16, y + h * 0.92);
    ctx.bezierCurveTo(x + w * 0.34, y + h * 0.62, x + w * 0.44, y + h * 0.72, x + w * 0.58, y + h * 0.42);
    ctx.bezierCurveTo(x + w * 0.68, y + h * 0.2, x + w * 0.8, y + h * 0.26, x + w * 0.88, y + h * 0.12);
    ctx.lineWidth = Math.max(4, h * 0.028);
    ctx.lineCap = 'round';
    ctx.strokeStyle = '#38bdf8';
    ctx.stroke();
    // Car marker.
    ctx.beginPath();
    ctx.arc(x + w * 0.16, y + h * 0.92, h * 0.045, 0, Math.PI * 2);
    ctx.fillStyle = '#f8fafc';
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#0284c7';
    ctx.stroke();
    ctx.restore();
    // Header + footer bars.
    ctx.fillStyle = 'rgba(2,6,12,0.72)';
    ctx.fillRect(x, y, w, h * 0.14);
    ctx.fillRect(x, y + h * 0.86, w, h * 0.14);
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.font = `700 ${Math.round(h * 0.075)}px Inter, system-ui, sans-serif`;
    ctx.fillStyle = '#e2e8f0';
    ctx.fillText('Navigation', x + w * 0.04, y + h * 0.07);
    ctx.textAlign = 'right';
    ctx.fillStyle = 'rgba(148,163,184,0.95)';
    ctx.fillText('SPORT', x + w * 0.96, y + h * 0.07);
    ctx.textAlign = 'left';
    ctx.fillStyle = '#38bdf8';
    ctx.fillText('12.4 km', x + w * 0.04, y + h * 0.93);
    ctx.textAlign = 'right';
    ctx.fillStyle = '#e2e8f0';
    ctx.fillText(`Gear ${gear || 'N'}`, x + w * 0.96, y + h * 0.93);
    ctx.restore();
  };

  let lastSpeed = -1;
  let lastRpmStep = -1;
  let lastGear = '';
  let lastDrawMs = -9999;

  const drawAll = (speedKmh: number, rpm: number, gear: string) => {
    const speed = Math.max(0, Math.min(399, Math.round(speedKmh)));
    const revs = Math.max(0, Math.min(8200, Math.round(rpm)));
    // F82/X7 keep their original model clusters (Hugo 2026-12-27):
    // only the centre-screen canvas is live there.
    const originalCluster = variant === 'f82' || variant === 'x7';
    if (!originalCluster && analog.ctx) drawAnalog(analog.ctx, 0, 0, 640, 320, speed, revs, gear);
    if (center.ctx) drawCenter(center.ctx, 0, 0, 640, 320, gear);
    if (!originalCluster && combined.ctx) {
      const ctx = combined.ctx;
      ctx.fillStyle = '#04060a';
      ctx.fillRect(0, 0, 1280, 320);
      // Driver side: needle cluster. Centre: the one screen. Dark
      // dashboard gap between them, like separate original units.
      // (Only the G82 still uses this combined surface, drawn on its
      // own blank dash_screen; F82/X7 keep their original clusters.)
      drawAnalog(ctx, 0, 0, 560, 320, speed, revs, gear);
      drawCenter(ctx, 640, 6, 600, 308, gear);
    }
    analog.texture.needsUpdate = true;
    center.texture.needsUpdate = true;
    combined.texture.needsUpdate = true;
  };

  drawAll(0, 820, 'N');

  return {
    material: analog.material,
    centerMaterial: center.material,
    combinedMaterial: combined.material,
    texture: analog.texture,
    update(speedKmh: number, rpm: number, gear: string, nowMs = 0, force = false) {
      const s = Math.round(speedKmh);
      const rStep = Math.round(rpm / 50) * 50;
      const g = gear || 'N';
      if (!force) {
        if (s === lastSpeed && rStep === lastRpmStep && g === lastGear) return;
        const largeDelta = Math.abs(s - lastSpeed) >= 4 || g !== lastGear;
        if (!largeDelta && nowMs > 0 && nowMs - lastDrawMs < 80) return;
      }
      lastSpeed = s;
      lastRpmStep = rStep;
      lastGear = g;
      lastDrawMs = nowMs;
      drawAll(s, rpm, g);
    },
    dispose() {
      for (const part of [analog, center, combined]) {
        part.texture.dispose();
        part.material.dispose();
      }
    },
  };
}

/**
 * Generates procedural matte woven ripstop nylon SRS airbag fabric textures (albedo + bump)
 * with subtle cross-weave micro-fibers and stitched perimeter seam accents.
 */
export function createAirbagTextileTextures(): AirbagTextileTextures {
  if (typeof document === 'undefined') {
    return { map: null, bumpMap: null };
  }

  const size = 256;
  const colorCanvas = document.createElement('canvas');
  colorCanvas.width = size;
  colorCanvas.height = size;
  const cCtx = colorCanvas.getContext('2d');

  const bumpCanvas = document.createElement('canvas');
  bumpCanvas.width = size;
  bumpCanvas.height = size;
  const bCtx = bumpCanvas.getContext('2d');

  if (cCtx && bCtx) {
    // Base warm off-white/stone matte nylon tone (not glowing pure white!)
    cCtx.fillStyle = '#d7d2c6';
    cCtx.fillRect(0, 0, size, size);

    bCtx.fillStyle = '#808080';
    bCtx.fillRect(0, 0, size, size);

    // Fine woven nylon crosshatch pattern (4px threads)
    for (let y = 0; y < size; y += 4) {
      const oddRow = (y / 4) % 2 === 0;
      for (let x = 0; x < size; x += 4) {
        const oddCol = (x / 4) % 2 === 0;
        const raised = oddRow !== oddCol;
        cCtx.fillStyle = raised ? 'rgba(255, 252, 245, 0.18)' : 'rgba(92, 86, 74, 0.12)';
        cCtx.fillRect(x, y, 3, 3);

        bCtx.fillStyle = raised ? '#a4a4a4' : '#5e5e5e';
        bCtx.fillRect(x, y, 3, 3);
      }
    }

    // Subtle ripstop reinforcement grid every 32px
    cCtx.strokeStyle = 'rgba(110, 104, 92, 0.16)';
    cCtx.lineWidth = 1;
    bCtx.strokeStyle = '#bcbcbc';
    bCtx.lineWidth = 1;
    for (let p = 0; p < size; p += 32) {
      cCtx.beginPath();
      cCtx.moveTo(p + 0.5, 0);
      cCtx.lineTo(p + 0.5, size);
      cCtx.moveTo(0, p + 0.5);
      cCtx.lineTo(size, p + 0.5);
      cCtx.stroke();

      bCtx.beginPath();
      bCtx.moveTo(p + 0.5, 0);
      bCtx.lineTo(p + 0.5, size);
      bCtx.moveTo(0, p + 0.5);
      bCtx.lineTo(size, p + 0.5);
      bCtx.stroke();
    }

    // Subtle circular center tether seam ring (visible in UV space around airbag poles/seams)
    cCtx.strokeStyle = 'rgba(108, 102, 92, 0.28)';
    cCtx.setLineDash([5, 4]);
    cCtx.lineWidth = 1.5;
    cCtx.strokeRect(10, 10, size - 20, size - 20);
    bCtx.strokeStyle = '#404040';
    bCtx.setLineDash([5, 4]);
    bCtx.lineWidth = 2;
    bCtx.strokeRect(10, 10, size - 20, size - 20);
  }

  const map = new THREE.CanvasTexture(colorCanvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(3, 3);
  map.needsUpdate = true;

  const bumpMap = new THREE.CanvasTexture(bumpCanvas);
  bumpMap.wrapS = THREE.RepeatWrapping;
  bumpMap.wrapT = THREE.RepeatWrapping;
  bumpMap.repeat.set(3, 3);
  bumpMap.needsUpdate = true;

  return { map, bumpMap };
}
