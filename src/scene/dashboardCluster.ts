import * as THREE from 'three';

export interface LiveDashboardCluster {
  material: THREE.MeshStandardMaterial;
  texture: THREE.CanvasTexture | null;
  update: (speedKmh: number, rpm: number, gear: string, nowMs?: number, force?: boolean) => void;
  dispose: () => void;
}

export interface AirbagTextileTextures {
  map: THREE.CanvasTexture | null;
  bumpMap: THREE.CanvasTexture | null;
}

/**
 * Generates a crisp, zero-cost live digital instrument cluster (Speed km/h, RPM bar & readout, Gear)
 * rendered onto a 512x256 CanvasTexture and dirty-throttled to <= 12 Hz so it has zero FPS impact.
 */
export function createLiveDashboardCluster(maxAniso = 4): LiveDashboardCluster {
  if (typeof document === 'undefined') {
    const fallbackMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#0c121c'),
      emissive: new THREE.Color('#1e293b'),
      emissiveIntensity: 0.9,
      roughness: 0.22,
      metalness: 0.08,
      side: THREE.DoubleSide,
    });
    return {
      material: fallbackMat,
      texture: null,
      update: () => {},
      dispose: () => fallbackMat.dispose(),
    };
  }

  const W = 512;
  const H = 256;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');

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
    emissiveIntensity: 1.25,
    roughness: 0.16,
    metalness: 0.06,
    envMapIntensity: 0.55,
    side: THREE.DoubleSide,
  });

  let lastSpeed = -1;
  let lastRpmStep = -1;
  let lastGear = '';
  let lastDrawMs = -9999;

  const draw = (speedKmh: number, rpm: number, gear: string) => {
    if (!ctx) return;
    const clampedSpeed = Math.max(0, Math.min(399, Math.round(speedKmh)));
    const clampedRpm = Math.max(0, Math.min(8200, Math.round(rpm)));
    const rpmFrac = Math.max(0, Math.min(1, clampedRpm / 8000));
    const isRedline = clampedRpm >= 6900;
    const isShiftZone = clampedRpm >= 6200;

    // 1. Deep OLED anti-glare obsidian backdrop
    const bgGrad = ctx.createLinearGradient(0, 0, 0, H);
    bgGrad.addColorStop(0, '#070b13');
    bgGrad.addColorStop(0.55, '#0b1220');
    bgGrad.addColorStop(1, '#06090f');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, W, H);

    // Subtle brushed framing bezel & M tri-color accent strip
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.22)';
    ctx.lineWidth = 2;
    ctx.strokeRect(8, 8, W - 16, H - 16);

    ctx.fillStyle = '#0ea5e9';
    ctx.fillRect(16, 12, 46, 5);
    ctx.fillStyle = '#1d4ed8';
    ctx.fillRect(62, 12, 46, 5);
    ctx.fillStyle = '#e11d48';
    ctx.fillRect(108, 12, 46, 5);

    // Top telemetry status header
    ctx.font = '700 13px Inter, system-ui, sans-serif';
    ctx.fillStyle = 'rgba(148, 163, 184, 0.85)';
    ctx.textAlign = 'right';
    ctx.fillText('M TRACK  •  LIVE CLUSTER', W - 20, 25);

    // 2. Left Zone: Digital Speedometer + arc gauge (positioned high to clear steering wheel hub)
    const speedCx = 122;
    const speedCy = 114;
    const speedFrac = Math.min(1, clampedSpeed / 280);

    // Background speed arc
    ctx.beginPath();
    ctx.arc(speedCx, speedCy, 70, Math.PI * 0.78, Math.PI * 2.22, false);
    ctx.strokeStyle = 'rgba(51, 65, 85, 0.55)';
    ctx.lineWidth = 10;
    ctx.lineCap = 'round';
    ctx.stroke();

    // Active speed arc
    if (speedFrac > 0.005) {
      ctx.beginPath();
      ctx.arc(
        speedCx,
        speedCy,
        70,
        Math.PI * 0.78,
        Math.PI * (0.78 + speedFrac * 1.44),
        false
      );
      ctx.strokeStyle = clampedSpeed > 180 ? '#f43f5e' : '#38bdf8';
      ctx.lineWidth = 10;
      ctx.lineCap = 'round';
      ctx.stroke();
    }

    ctx.textAlign = 'center';
    ctx.fillStyle = '#f8fafc';
    ctx.font = '800 56px Inter, system-ui, sans-serif';
    ctx.fillText(String(clampedSpeed), speedCx, speedCy + 14);

    ctx.fillStyle = '#94a3b8';
    ctx.font = '700 15px Inter, system-ui, sans-serif';
    ctx.fillText('KM/H', speedCx, speedCy + 37);

    // 3. Center Zone: Gear Indicator Box
    const gearX = 256;
    const gearY = 108;
    ctx.fillStyle = isRedline ? 'rgba(225, 29, 72, 0.25)' : 'rgba(15, 23, 42, 0.92)';
    ctx.strokeStyle = isRedline ? '#f43f5e' : isShiftZone ? '#f59e0b' : '#38bdf8';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.roundRect(gearX - 38, gearY - 48, 76, 92, 12);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#94a3b8';
    ctx.font = '700 12px Inter, system-ui, sans-serif';
    ctx.fillText('GEAR', gearX, gearY - 26);

    ctx.fillStyle = isRedline ? '#fb7185' : isShiftZone ? '#fbbf24' : '#ffffff';
    ctx.font = '900 52px Inter, system-ui, sans-serif';
    ctx.fillText(gear || 'N', gearX, gearY + 26);

    // 4. Right Zone: Progressive M-Style Tachometer (0..8 x1000 RPM)
    const rpmLeft = 318;
    const rpmRight = W - 24;
    const rpmBarY = 142;
    const barCount = 24;
    const gap = 3;
    const barW = (rpmRight - rpmLeft - gap * (barCount - 1)) / barCount;

    ctx.textAlign = 'left';
    ctx.fillStyle = '#94a3b8';
    ctx.font = '700 13px Inter, system-ui, sans-serif';
    ctx.fillText('RPM', rpmLeft, 66);

    ctx.textAlign = 'right';
    ctx.fillStyle = isRedline ? '#fb7185' : '#f8fafc';
    ctx.font = '800 32px Inter, system-ui, sans-serif';
    ctx.fillText(String(clampedRpm), rpmRight, 72);

    for (let i = 0; i < barCount; i++) {
      const segFrac = (i + 1) / barCount;
      const lit = rpmFrac >= i / barCount && clampedRpm > 50;
      const h = 24 + segFrac * 44;
      const bx = rpmLeft + i * (barW + gap);
      const by = rpmBarY - h;
      if (!lit) {
        ctx.fillStyle = segFrac > 0.84 ? 'rgba(225, 29, 72, 0.22)' : 'rgba(51, 65, 85, 0.45)';
      } else if (segFrac > 0.84) {
        ctx.fillStyle = '#f43f5e';
      } else if (segFrac > 0.72) {
        ctx.fillStyle = '#f59e0b';
      } else {
        ctx.fillStyle = '#38bdf8';
      }
      ctx.fillRect(bx, by, barW, h);
    }

    // RPM scale ticks 1..8
    ctx.fillStyle = '#94a3b8';
    ctx.font = '700 12px Inter, system-ui, sans-serif';
    ctx.textAlign = 'center';
    for (let n = 1; n <= 8; n++) {
      const tx = rpmLeft + ((n / 8) * (rpmRight - rpmLeft));
      ctx.fillStyle = n >= 7 ? '#fb7185' : '#94a3b8';
      ctx.fillText(String(n), tx - 4, rpmBarY + 18);
    }

    // Bottom auxiliary telemetry strip (oil temp / coolant / mode)
    ctx.fillStyle = 'rgba(30, 41, 59, 0.75)';
    ctx.fillRect(22, H - 36, W - 44, 20);
    ctx.font = '700 11px Inter, system-ui, sans-serif';
    ctx.fillStyle = '#38bdf8';
    ctx.textAlign = 'left';
    ctx.fillText('OIL 94°C', 32, H - 22);
    ctx.fillStyle = '#94a3b8';
    ctx.textAlign = 'center';
    ctx.fillText('SPORT PLUS  •  SHIFT READY', W * 0.5, H - 22);
    ctx.fillStyle = '#34d399';
    ctx.textAlign = 'right';
    ctx.fillText('FUEL 82%', W - 32, H - 22);

    texture.needsUpdate = true;
  };

  // Initial crisp idle render
  draw(0, 820, 'N');

  return {
    material,
    texture,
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
      draw(s, rpm, g);
    },
    dispose() {
      texture.dispose();
      material.dispose();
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
