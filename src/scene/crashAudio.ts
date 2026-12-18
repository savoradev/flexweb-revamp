/**
 * Procedural WebAudio BMW M4 Competition (S58 3.0L Twin-Turbo I6) + BeamNG Crash Sound Engine.
 *
 * Synthesizes:
 *  - Multi-order inline-6 engine & dual-formant resonant exhaust (warm soft-clipped harmonics + intake induction)
 *  - Twin-turbo spool whine + pressurized blow-off valve (BOV) flutter on throttle lift
 *  - ZF 8-speed upshift ignition-cut "brap", downshift rev-match blip, & off-throttle overrun exhaust pops
 *  - Dynamic Michelin tire screech / skid driven by real Pacejka tire slip & rear wheelspin
 *  - Speed-scaled road rumble & aerodynamic wind rush up to 300 km/h
 *  - Multi-layer BeamNG crash impact crunch, crystalline multi-grain glass shatter, metallic part snaps,
 *    tarmac scrape sparks, and post-crash radiator steam hiss — all slow-motion pitch/time aware.
 */

export interface EngineAudioState {
  rpm: number;
  throttle: number;
  speedKmh: number;
  boostBar: number;
  tireSlip: number;
  engineSmoke: number;
  slowMoScale: number;
  active: boolean;
}

export class CrashAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private muted = false;

  private lastImpactMs = 0;
  private lastSnapMs = 0;
  private lastGlassMs = 0;
  private lastScrapeMs = 0;
  private lastBovMs = 0;
  private lastPopMs = 0;

  // Continuous BMW S58 Inline-6 + Turbo + Intake + Tire + Wind + Steam graph
  private synthReady = false;
  private engOscSub: OscillatorNode | null = null;
  private engOscFund: OscillatorNode | null = null;
  private engOscHarm: OscillatorNode | null = null;
  private engOscRasp: OscillatorNode | null = null;
  private engIdleLfo: OscillatorNode | null = null;
  private engIdleLfoGain: GainNode | null = null;
  private engRaspGain: GainNode | null = null;
  private engRaspFilter: BiquadFilterNode | null = null;
  private engBodyFilter: BiquadFilterNode | null = null;
  private engMainFilter: BiquadFilterNode | null = null;
  private engMasterGain: GainNode | null = null;

  private intakeFilter: BiquadFilterNode | null = null;
  private intakeGain: GainNode | null = null;

  private turboOsc: OscillatorNode | null = null;
  private turboGain: GainNode | null = null;

  private tireFilterA: BiquadFilterNode | null = null;
  private tireFilterB: BiquadFilterNode | null = null;
  private tireGain: GainNode | null = null;

  private windFilter: BiquadFilterNode | null = null;
  private windGain: GainNode | null = null;

  private steamFilter: BiquadFilterNode | null = null;
  private steamGain: GainNode | null = null;

  private loopSources: AudioBufferSourceNode[] = [];

  public isMuted(): boolean {
    return this.muted;
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.ctx && this.masterGain) {
      this.masterGain.gain.setTargetAtTime(muted ? 0.0001 : 0.85, this.ctx.currentTime, 0.03);
    }
  }

  public unlock(): void {
    try {
      if (typeof window === 'undefined') return;
      const AudioCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtor) return;
      if (!this.ctx) {
        this.ctx = new AudioCtor();
        this.noiseBuffer = this.buildNoiseBuffer(this.ctx);
        this.compressor = this.ctx.createDynamicsCompressor();
        this.compressor.threshold.value = -10;
        this.compressor.knee.value = 14;
        this.compressor.ratio.value = 4.5;
        this.compressor.attack.value = 0.004;
        this.compressor.release.value = 0.14;

        this.masterGain = this.ctx.createGain();
        this.masterGain.gain.value = this.muted ? 0.0001 : 0.85;
        this.masterGain.connect(this.compressor);
        this.compressor.connect(this.ctx.destination);
      }
      if (this.ctx.state === 'suspended') {
        void this.ctx.resume().catch(() => {});
      }
    } catch {
      // Ignore audio errors on headless/restricted browsers
    }
  }

  private getDest(): AudioNode | null {
    return this.masterGain ?? this.ctx?.destination ?? null;
  }

  private buildSaturationCurve(drive = 2.6): Float32Array<ArrayBuffer> {
    const samples = 512;
    const curve = new Float32Array(new ArrayBuffer(samples * 4));
    for (let i = 0; i < samples; i++) {
      const x = (i * 2) / samples - 1;
      // Warm asymmetric exhaust manifold saturation (adds even + odd harmonics naturally)
      curve[i] = Math.tanh((x + 0.14 * x * x) * drive) / Math.tanh(drive);
    }
    return curve;
  }

  private createLoopNoiseSource(ctx: AudioContext): AudioBufferSourceNode {
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.loop = true;
    src.start(ctx.currentTime);
    this.loopSources.push(src);
    return src;
  }

  private ensureContinuousSynth(): void {
    if (!this.ctx || !this.noiseBuffer || this.ctx.state !== 'running' || this.synthReady) return;
    const dest = this.getDest();
    if (!dest) return;
    try {
      const ctx = this.ctx;
      const t0 = ctx.currentTime;

      // 1. BMW S58 3.0L Twin-Turbo Inline-6 Exhaust & Engine Bus
      const shaper = ctx.createWaveShaper();
      shaper.curve = this.buildSaturationCurve(2.4);
      shaper.oversample = '2x';

      // Dual-formant muffler resonators (deep chest body + dynamic main exhaust lowpass)
      const bodyFilter = ctx.createBiquadFilter();
      bodyFilter.type = 'bandpass';
      bodyFilter.frequency.setValueAtTime(125, t0);
      bodyFilter.Q.value = 1.45;
      const bodyGain = ctx.createGain();
      bodyGain.gain.value = 0.72;

      const mainFilter = ctx.createBiquadFilter();
      mainFilter.type = 'lowpass';
      mainFilter.frequency.setValueAtTime(260, t0);
      mainFilter.Q.value = 1.25;

      const engMasterGain = ctx.createGain();
      engMasterGain.gain.setValueAtTime(0.0001, t0);

      // Oscillators: 0.5x sub rumble, 1x firing order (3 pulses/rev), 2x silky I6 harmonic, 3x M rasp
      const oscSub = ctx.createOscillator();
      oscSub.type = 'sine';
      oscSub.frequency.setValueAtTime(21, t0);
      const subG = ctx.createGain();
      subG.gain.value = 0.42;

      const oscFund = ctx.createOscillator();
      oscFund.type = 'sawtooth';
      oscFund.frequency.setValueAtTime(42, t0);
      const fundG = ctx.createGain();
      fundG.gain.value = 0.36;

      const oscHarm = ctx.createOscillator();
      oscHarm.type = 'triangle';
      oscHarm.frequency.setValueAtTime(84, t0);
      const harmG = ctx.createGain();
      harmG.gain.value = 0.28;

      const oscRasp = ctx.createOscillator();
      oscRasp.type = 'sawtooth';
      oscRasp.frequency.setValueAtTime(126.4, t0);
      const raspFilter = ctx.createBiquadFilter();
      raspFilter.type = 'bandpass';
      raspFilter.frequency.setValueAtTime(620, t0);
      raspFilter.Q.value = 2.1;
      const raspGain = ctx.createGain();
      raspGain.gain.value = 0.08;

      // Subtle idle combustion throb LFO
      const idleLfo = ctx.createOscillator();
      idleLfo.type = 'sine';
      idleLfo.frequency.setValueAtTime(13.5, t0);
      const idleLfoGain = ctx.createGain();
      idleLfoGain.gain.value = 0.04;
      idleLfo.connect(idleLfoGain);
      idleLfoGain.connect(fundG.gain);

      oscSub.connect(subG);
      oscFund.connect(fundG);
      oscHarm.connect(harmG);
      oscRasp.connect(raspFilter);
      raspFilter.connect(raspGain);

      subG.connect(shaper);
      fundG.connect(shaper);
      harmG.connect(shaper);
      raspGain.connect(shaper);

      shaper.connect(bodyFilter);
      bodyFilter.connect(bodyGain);
      bodyGain.connect(engMasterGain);

      shaper.connect(mainFilter);
      mainFilter.connect(engMasterGain);
      engMasterGain.connect(dest);

      // 2. Intake Airbox Induction Whoosh
      const intakeSrc = this.createLoopNoiseSource(ctx);
      const intakeFilter = ctx.createBiquadFilter();
      intakeFilter.type = 'bandpass';
      intakeFilter.frequency.setValueAtTime(550, t0);
      intakeFilter.Q.value = 0.9;
      const intakeGain = ctx.createGain();
      intakeGain.gain.setValueAtTime(0.0001, t0);
      intakeSrc.connect(intakeFilter);
      intakeFilter.connect(intakeGain);
      intakeGain.connect(dest);

      // 3. Twin-Turbo Spool Whine
      const turboOsc = ctx.createOscillator();
      turboOsc.type = 'sine';
      turboOsc.frequency.setValueAtTime(1750, t0);
      const turboGain = ctx.createGain();
      turboGain.gain.setValueAtTime(0.0001, t0);
      turboOsc.connect(turboGain);
      turboGain.connect(dest);

      // 4. Dual-Resonance Michelin Tire Squeal / Skid Synthesizer
      const tireSrc = this.createLoopNoiseSource(ctx);
      const tireFilterA = ctx.createBiquadFilter();
      tireFilterA.type = 'bandpass';
      tireFilterA.frequency.setValueAtTime(890, t0);
      tireFilterA.Q.value = 9.5;

      const tireFilterB = ctx.createBiquadFilter();
      tireFilterB.type = 'bandpass';
      tireFilterB.frequency.setValueAtTime(1620, t0);
      tireFilterB.Q.value = 10.5;

      const tireGain = ctx.createGain();
      tireGain.gain.setValueAtTime(0.0001, t0);
      const tireMixB = ctx.createGain();
      tireMixB.gain.value = 0.55;

      tireSrc.connect(tireFilterA);
      tireSrc.connect(tireFilterB);
      tireFilterA.connect(tireGain);
      tireFilterB.connect(tireMixB);
      tireMixB.connect(tireGain);
      tireGain.connect(dest);

      // 5. Road & Aerodynamic Wind Rush (scales smoothly 40–300 km/h)
      const windSrc = this.createLoopNoiseSource(ctx);
      const windFilter = ctx.createBiquadFilter();
      windFilter.type = 'bandpass';
      windFilter.frequency.setValueAtTime(320, t0);
      windFilter.Q.value = 0.55;
      const windGain = ctx.createGain();
      windGain.gain.setValueAtTime(0.0001, t0);
      windSrc.connect(windFilter);
      windFilter.connect(windGain);
      windGain.connect(dest);

      // 6. Post-Crash Radiator Steam Hiss
      const steamSrc = this.createLoopNoiseSource(ctx);
      const steamFilter = ctx.createBiquadFilter();
      steamFilter.type = 'bandpass';
      steamFilter.frequency.setValueAtTime(3600, t0);
      steamFilter.Q.value = 1.4;
      const steamGain = ctx.createGain();
      steamGain.gain.setValueAtTime(0.0001, t0);
      steamSrc.connect(steamFilter);
      steamFilter.connect(steamGain);
      steamGain.connect(dest);

      oscSub.start(t0);
      oscFund.start(t0);
      oscHarm.start(t0);
      oscRasp.start(t0);
      idleLfo.start(t0);
      turboOsc.start(t0);

      this.engOscSub = oscSub;
      this.engOscFund = oscFund;
      this.engOscHarm = oscHarm;
      this.engOscRasp = oscRasp;
      this.engIdleLfo = idleLfo;
      this.engIdleLfoGain = idleLfoGain;
      this.engRaspGain = raspGain;
      this.engRaspFilter = raspFilter;
      this.engBodyFilter = bodyFilter;
      this.engMainFilter = mainFilter;
      this.engMasterGain = engMasterGain;
      this.intakeFilter = intakeFilter;
      this.intakeGain = intakeGain;
      this.turboOsc = turboOsc;
      this.turboGain = turboGain;
      this.tireFilterA = tireFilterA;
      this.tireFilterB = tireFilterB;
      this.tireGain = tireGain;
      this.windFilter = windFilter;
      this.windGain = windGain;
      this.steamFilter = steamFilter;
      this.steamGain = steamGain;
      this.synthReady = true;
    } catch {
      // Non-fatal fallback
    }
  }

  public updateContinuousAudio(s: EngineAudioState): void {
    try {
      if (!this.ctx || this.ctx.state !== 'running') return;
      const anyNeed = s.active || s.tireSlip > 0.05 || s.speedKmh > 15 || s.engineSmoke > 0.25;
      if (anyNeed && !this.synthReady) {
        this.ensureContinuousSynth();
      }
      if (!this.synthReady) return;

      const t = this.ctx.currentTime;
      const pitchScale = Math.max(0.32, Math.min(1, Math.pow(s.slowMoScale, 0.55)));

      // 1. S58 Inline-6 Engine & Exhaust
      if (s.active && this.engMasterGain && this.engOscSub && this.engOscFund && this.engOscHarm && this.engOscRasp) {
        const clampedRpm = Math.max(780, Math.min(7600, s.rpm));
        const load = Math.max(0, Math.min(1, s.throttle));
        const rpmFrac = (clampedRpm - 800) / 6600;
        // Inline-6 4-stroke primary firing frequency = (RPM / 60) * 3 Hz
        const firingHz = ((clampedRpm / 60) * 3.0) * pitchScale;

        this.engOscSub.frequency.setTargetAtTime(Math.max(18, firingHz * 0.5), t, 0.03);
        this.engOscFund.frequency.setTargetAtTime(Math.max(30, firingHz), t, 0.03);
        this.engOscHarm.frequency.setTargetAtTime(Math.max(60, firingHz * 2.0), t, 0.03);
        this.engOscRasp.frequency.setTargetAtTime(Math.max(90, firingHz * 3.01), t, 0.03);

        // Idle purr fades smoothly out as RPM climbs
        this.engIdleLfo?.frequency.setTargetAtTime((13 + rpmFrac * 18) * pitchScale, t, 0.05);
        this.engIdleLfoGain?.gain.setTargetAtTime(Math.max(0.005, 0.055 * (1 - rpmFrac * 1.4)), t, 0.06);

        // Dual-formant exhaust roar opens richly with RPM & throttle load
        const bodyFreq = (112 + rpmFrac * 95 + load * 35) * pitchScale;
        this.engBodyFilter?.frequency.setTargetAtTime(bodyFreq, t, 0.04);

        const mainCutoff = (240 + rpmFrac * 1350 + load * 980) * pitchScale;
        this.engMainFilter?.frequency.setTargetAtTime(mainCutoff, t, 0.04);

        // Signature BMW M metallic rasp rises above 3,000 RPM under load
        const raspAmt = Math.max(0, rpmFrac - 0.25) * (0.14 + load * 0.26);
        this.engRaspFilter?.frequency.setTargetAtTime((520 + rpmFrac * 860) * pitchScale, t, 0.04);
        this.engRaspGain?.gain.setTargetAtTime(0.03 + raspAmt, t, 0.04);

        const engVol = 0.055 + load * 0.085 + rpmFrac * 0.065;
        this.engMasterGain.gain.setTargetAtTime(engVol, t, 0.04);

        // Intake induction air roar
        const intakeVol = (0.004 + load * (0.025 + rpmFrac * 0.055)) * pitchScale;
        this.intakeFilter?.frequency.setTargetAtTime((460 + rpmFrac * 1450 + load * 320) * pitchScale, t, 0.045);
        this.intakeGain?.gain.setTargetAtTime(intakeVol, t, 0.045);

        // Twin-turbo spool whine (audible under positive boost!)
        const posBoost = Math.max(0, Math.min(1.8, s.boostBar));
        const turboFreq = (1750 + posBoost * 1850 + rpmFrac * 850) * pitchScale;
        const turboVol = posBoost > 0.08 ? Math.min(0.028, posBoost * 0.015 * (0.4 + load * 0.6)) : 0.0001;
        this.turboOsc?.frequency.setTargetAtTime(turboFreq, t, 0.05);
        this.turboGain?.gain.setTargetAtTime(turboVol, t, 0.06);
      } else {
        this.engMasterGain?.gain.setTargetAtTime(0.0001, t, 0.07);
        this.intakeGain?.gain.setTargetAtTime(0.0001, t, 0.07);
        this.turboGain?.gain.setTargetAtTime(0.0001, t, 0.06);
      }

      // 2. Michelin Tire Screech / Skid
      const slip = Math.max(0, Math.min(1, s.tireSlip));
      if (slip > 0.08 && this.tireGain && this.tireFilterA && this.tireFilterB) {
        const spdNorm = Math.min(1, s.speedKmh / 140);
        this.tireFilterA.frequency.setTargetAtTime((820 + slip * 210 + spdNorm * 95) * pitchScale, t, 0.04);
        this.tireFilterB.frequency.setTargetAtTime((1520 + slip * 360 + spdNorm * 140) * pitchScale, t, 0.04);
        this.tireGain.gain.setTargetAtTime(Math.pow(slip, 1.35) * 0.14, t, 0.035);
      } else {
        this.tireGain?.gain.setTargetAtTime(0.0001, t, 0.05);
      }

      // 3. Road & Aerodynamic Wind Rush (40–300 km/h)
      const windNorm = Math.max(0, Math.min(1, (s.speedKmh - 25) / 265));
      if (windNorm > 0.01 && this.windGain && this.windFilter) {
        this.windFilter.frequency.setTargetAtTime((240 + windNorm * 980) * pitchScale, t, 0.08);
        this.windGain.gain.setTargetAtTime(windNorm * windNorm * 0.095, t, 0.08);
      } else {
        this.windGain?.gain.setTargetAtTime(0.0001, t, 0.08);
      }

      // 4. Post-Crash Radiator Steam Hiss
      const steamNorm = Math.max(0, Math.min(1, (s.engineSmoke - 0.25) / 0.75));
      if (steamNorm > 0.02 && this.steamGain && this.steamFilter) {
        this.steamFilter.frequency.setTargetAtTime(3400 * pitchScale, t, 0.1);
        this.steamGain.gain.setTargetAtTime(steamNorm * 0.032, t, 0.12);
      } else {
        this.steamGain?.gain.setTargetAtTime(0.0001, t, 0.12);
      }
    } catch {
      // Ignore audio update errors
    }
  }

  // Backward-compatible wrapper
  public updateEngineSound(rpm: number, throttle: number, active: boolean): void {
    this.updateContinuousAudio({
      rpm,
      throttle,
      speedKmh: 0,
      boostBar: throttle > 0.4 ? throttle * 1.2 : -0.5,
      tireSlip: 0,
      engineSmoke: 0,
      slowMoScale: 1,
      active,
    });
  }

  public playShiftBrap(intensity = 0.85): void {
    try {
      const dest = this.getDest();
      if (!this.ctx || !this.noiseBuffer || !dest || this.ctx.state !== 'running') return;
      const t0 = this.ctx.currentTime;
      const pwr = Math.max(0.3, Math.min(1.3, intensity));

      // Signature ZF8 BMW M Competition upshift ignition-cut "BRAP"
      const osc = this.ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(118, t0);
      osc.frequency.exponentialRampToValueAtTime(62, t0 + 0.085);

      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(210, t0);
      bp.Q.value = 1.4;

      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.001, t0);
      g.gain.linearRampToValueAtTime(0.16 * pwr, t0 + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0008, t0 + 0.095);

      osc.connect(bp);
      bp.connect(g);
      g.connect(dest);
      osc.start(t0);
      osc.stop(t0 + 0.105);

      // Crisp exhaust crackle transient
      const noise = this.ctx.createBufferSource();
      noise.buffer = this.noiseBuffer;
      const nBp = this.ctx.createBiquadFilter();
      nBp.type = 'bandpass';
      nBp.frequency.setValueAtTime(340, t0);
      nBp.Q.value = 1.6;
      const ng = this.ctx.createGain();
      ng.gain.setValueAtTime(0.001, t0);
      ng.gain.linearRampToValueAtTime(0.11 * pwr, t0 + 0.006);
      ng.gain.exponentialRampToValueAtTime(0.0008, t0 + 0.075);
      noise.connect(nBp);
      nBp.connect(ng);
      ng.connect(dest);
      noise.start(t0);
      noise.stop(t0 + 0.085);
    } catch {
      // Non-fatal
    }
  }

  public playDownshiftBlip(intensity = 0.75): void {
    try {
      const dest = this.getDest();
      if (!this.ctx || !dest || this.ctx.state !== 'running') return;
      const t0 = this.ctx.currentTime;
      const pwr = Math.max(0.3, Math.min(1.2, intensity));

      const osc = this.ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(140, t0);
      osc.frequency.exponentialRampToValueAtTime(240, t0 + 0.055);
      osc.frequency.exponentialRampToValueAtTime(155, t0 + 0.15);

      const lp = this.ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(680, t0);

      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.001, t0);
      g.gain.linearRampToValueAtTime(0.095 * pwr, t0 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0008, t0 + 0.16);

      osc.connect(lp);
      lp.connect(g);
      g.connect(dest);
      osc.start(t0);
      osc.stop(t0 + 0.17);
    } catch {
      // Non-fatal
    }
  }

  public playBovFlutter(intensity = 0.85): void {
    try {
      const dest = this.getDest();
      if (!this.ctx || !this.noiseBuffer || !dest || this.ctx.state !== 'running') return;
      const nowMs = performance.now();
      if (nowMs - this.lastBovMs < 240) return;
      this.lastBovMs = nowMs;

      const t0 = this.ctx.currentTime;
      const pwr = Math.max(0.3, Math.min(1.3, intensity));
      // 3 rapid twin-turbo flutter pulses ("pssssh-tu-tu")
      const pulses = [
        { off: 0.0, dur: 0.075, freq: 3400, amp: 1.0 },
        { off: 0.068, dur: 0.065, freq: 2750, amp: 0.65 },
        { off: 0.132, dur: 0.06, freq: 2250, amp: 0.38 },
      ];
      for (const p of pulses) {
        const src = this.ctx.createBufferSource();
        src.buffer = this.noiseBuffer;
        const bp = this.ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.setValueAtTime(p.freq, t0 + p.off);
        bp.frequency.exponentialRampToValueAtTime(p.freq * 0.62, t0 + p.off + p.dur);
        bp.Q.value = 3.2;

        const g = this.ctx.createGain();
        g.gain.setValueAtTime(0.0008, t0 + p.off);
        g.gain.linearRampToValueAtTime(0.055 * pwr * p.amp, t0 + p.off + 0.012);
        g.gain.exponentialRampToValueAtTime(0.0006, t0 + p.off + p.dur);

        src.connect(bp);
        bp.connect(g);
        g.connect(dest);
        src.start(t0 + p.off);
        src.stop(t0 + p.off + p.dur + 0.01);
      }
    } catch {
      // Non-fatal
    }
  }

  public playExhaustPop(intensity = 0.8): void {
    try {
      const dest = this.getDest();
      if (!this.ctx || !this.noiseBuffer || !dest || this.ctx.state !== 'running') return;
      const nowMs = performance.now();
      if (nowMs - this.lastPopMs < 75) return;
      this.lastPopMs = nowMs;

      const t0 = this.ctx.currentTime;
      const pwr = Math.max(0.25, Math.min(1.2, intensity));

      const osc = this.ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(145 + Math.random() * 45, t0);
      osc.frequency.exponentialRampToValueAtTime(48, t0 + 0.055);

      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.001, t0);
      g.gain.linearRampToValueAtTime(0.11 * pwr, t0 + 0.004);
      g.gain.exponentialRampToValueAtTime(0.0008, t0 + 0.065);
      osc.connect(g);
      g.connect(dest);
      osc.start(t0);
      osc.stop(t0 + 0.075);

      const src = this.ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(520 + Math.random() * 240, t0);
      bp.Q.value = 1.8;
      const ng = this.ctx.createGain();
      ng.gain.setValueAtTime(0.001, t0);
      ng.gain.linearRampToValueAtTime(0.075 * pwr, t0 + 0.004);
      ng.gain.exponentialRampToValueAtTime(0.0008, t0 + 0.055);
      src.connect(bp);
      bp.connect(ng);
      ng.connect(dest);
      src.start(t0);
      src.stop(t0 + 0.065);
    } catch {
      // Non-fatal
    }
  }

  private buildNoiseBuffer(ctx: AudioContext): AudioBuffer {
    const length = Math.floor(ctx.sampleRate * 2.0);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    let seed = 0x51a7c3d1;
    for (let i = 0; i < length; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      data[i] = (seed / 0xffffffff) * 2 - 1;
    }
    return buffer;
  }

  public playImpact(intensity: number, includeGlass = false, slowMoScale = 1): void {
    try {
      const dest = this.getDest();
      if (!this.ctx || !this.noiseBuffer || !dest || this.ctx.state !== 'running') return;
      const nowMs = performance.now();
      if (nowMs - this.lastImpactMs < 65) return;
      this.lastImpactMs = nowMs;

      const power = Math.max(0.16, Math.min(1.85, intensity));
      const tStretch = Math.min(2.6, 1 / Math.max(0.35, Math.pow(slowMoScale, 0.55)));
      const pScale = 1 / tStretch;
      const t0 = this.ctx.currentTime;

      // 1. Visceral structural sub-bass barrier impact punch (98 Hz -> 26 Hz)
      const subOsc = this.ctx.createOscillator();
      const subGain = this.ctx.createGain();
      subOsc.type = 'triangle';
      subOsc.frequency.setValueAtTime(98 * pScale, t0);
      subOsc.frequency.exponentialRampToValueAtTime(Math.max(18, 26 * pScale), t0 + 0.26 * tStretch);
      subGain.gain.setValueAtTime(0.001, t0);
      subGain.gain.linearRampToValueAtTime(0.42 * Math.min(1.15, power), t0 + 0.01);
      subGain.gain.exponentialRampToValueAtTime(0.0008, t0 + 0.44 * tStretch);
      subOsc.connect(subGain);
      subGain.connect(dest);
      subOsc.start(t0);
      subOsc.stop(t0 + 0.48 * tStretch);

      // 2. Heavy chassis crumple & folding steel crunch (swept resonant bandpass noise)
      const crunch = this.ctx.createBufferSource();
      crunch.buffer = this.noiseBuffer;
      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime((780 + power * 480) * pScale, t0);
      bp.frequency.exponentialRampToValueAtTime(Math.max(90, 175 * pScale), t0 + 0.48 * tStretch);
      bp.Q.value = 1.25;

      const crunchGain = this.ctx.createGain();
      crunchGain.gain.setValueAtTime(0.001, t0);
      crunchGain.gain.linearRampToValueAtTime(0.36 * Math.min(1.25, power), t0 + 0.014);
      crunchGain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.58 * tStretch);
      crunch.connect(bp);
      bp.connect(crunchGain);
      crunchGain.connect(dest);
      crunch.start(t0);
      crunch.stop(t0 + 0.62 * tStretch);

      // 3. Sharp sheet-metal tearing / accordion buckling crackle
      const tear = this.ctx.createBufferSource();
      tear.buffer = this.noiseBuffer;
      const tearBp = this.ctx.createBiquadFilter();
      tearBp.type = 'bandpass';
      tearBp.frequency.setValueAtTime((1950 + power * 650) * pScale, t0);
      tearBp.frequency.exponentialRampToValueAtTime(Math.max(240, 560 * pScale), t0 + 0.34 * tStretch);
      tearBp.Q.value = 2.4;

      const tearGain = this.ctx.createGain();
      tearGain.gain.setValueAtTime(0.001, t0 + 0.015);
      tearGain.gain.linearRampToValueAtTime(0.18 * Math.min(1.2, power), t0 + 0.032);
      tearGain.gain.exponentialRampToValueAtTime(0.0008, t0 + 0.38 * tStretch);
      tear.connect(tearBp);
      tearBp.connect(tearGain);
      tearGain.connect(dest);
      tear.start(t0 + 0.012);
      tear.stop(t0 + 0.42 * tStretch);

      // 4. Secondary delayed structural collapse groan (BeamNG frame rail buckling echo)
      if (power > 0.45) {
        const groan = this.ctx.createOscillator();
        groan.type = 'sawtooth';
        groan.frequency.setValueAtTime(165 * pScale, t0 + 0.06 * tStretch);
        groan.frequency.exponentialRampToValueAtTime(Math.max(32, 54 * pScale), t0 + 0.32 * tStretch);
        const groanLp = this.ctx.createBiquadFilter();
        groanLp.type = 'lowpass';
        groanLp.frequency.setValueAtTime(420 * pScale, t0 + 0.06 * tStretch);
        const groanGain = this.ctx.createGain();
        groanGain.gain.setValueAtTime(0.0008, t0 + 0.06 * tStretch);
        groanGain.gain.linearRampToValueAtTime(0.12 * Math.min(1.1, power), t0 + 0.095 * tStretch);
        groanGain.gain.exponentialRampToValueAtTime(0.0008, t0 + 0.36 * tStretch);
        groan.connect(groanLp);
        groanLp.connect(groanGain);
        groanGain.connect(dest);
        groan.start(t0 + 0.06 * tStretch);
        groan.stop(t0 + 0.38 * tStretch);
      }

      if (includeGlass || power > 0.65) {
        this.playGlassShatter(power * 0.85, slowMoScale);
      }
    } catch {
      // Non-fatal audio playback fallback
    }
  }

  public playGlassShatter(intensity = 0.85, slowMoScale = 1): void {
    try {
      const dest = this.getDest();
      if (!this.ctx || !this.noiseBuffer || !dest || this.ctx.state !== 'running') return;
      const nowMs = performance.now();
      if (nowMs - this.lastGlassMs < 70) return;
      this.lastGlassMs = nowMs;

      const power = Math.max(0.25, Math.min(1.5, intensity));
      const tStretch = Math.min(2.4, 1 / Math.max(0.4, Math.pow(slowMoScale, 0.5)));
      const pScale = 1 / tStretch;
      const t0 = this.ctx.currentTime;

      // Primary laminated glass crack burst
      const crack = this.ctx.createBufferSource();
      crack.buffer = this.noiseBuffer;
      const hp = this.ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.setValueAtTime(3200 * pScale, t0);
      const cGain = this.ctx.createGain();
      cGain.gain.setValueAtTime(0.0008, t0);
      cGain.gain.linearRampToValueAtTime(0.15 * Math.min(1.1, power), t0 + 0.012);
      cGain.gain.exponentialRampToValueAtTime(0.0008, t0 + 0.24 * tStretch);
      crack.connect(hp);
      hp.connect(cGain);
      cGain.connect(dest);
      crack.start(t0);
      crack.stop(t0 + 0.28 * tStretch);

      // Staggered crystalline glass shard tinkles raining onto concrete
      const shardCount = Math.min(12, Math.round(6 + power * 5));
      for (let i = 0; i < shardCount; i++) {
        const delay = (0.02 + i * 0.024 + Math.random() * 0.03) * tStretch;
        const osc = this.ctx.createOscillator();
        osc.type = 'sine';
        const baseFreq = (3100 + Math.random() * 4400) * pScale;
        osc.frequency.setValueAtTime(baseFreq, t0 + delay);
        osc.frequency.exponentialRampToValueAtTime(baseFreq * 0.84, t0 + delay + 0.06 * tStretch);

        const g = this.ctx.createGain();
        g.gain.setValueAtTime(0.0005, t0 + delay);
        g.gain.linearRampToValueAtTime((0.022 + Math.random() * 0.018) * Math.min(1.1, power), t0 + delay + 0.004);
        g.gain.exponentialRampToValueAtTime(0.0004, t0 + delay + (0.045 + Math.random() * 0.04) * tStretch);

        osc.connect(g);
        g.connect(dest);
        osc.start(t0 + delay);
        osc.stop(t0 + delay + 0.1 * tStretch);
      }
    } catch {
      // Non-fatal
    }
  }

  public playScrape(intensity = 0.6, slowMoScale = 1): void {
    try {
      const dest = this.getDest();
      if (!this.ctx || !this.noiseBuffer || !dest || this.ctx.state !== 'running') return;
      const nowMs = performance.now();
      if (nowMs - this.lastScrapeMs < 95) return;
      this.lastScrapeMs = nowMs;

      const power = Math.max(0.2, Math.min(1.3, intensity));
      const pScale = Math.max(0.45, Math.pow(slowMoScale, 0.5));
      const t0 = this.ctx.currentTime;

      const src = this.ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime((2400 + Math.random() * 1100) * pScale, t0);
      bp.Q.value = 3.8;
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.0008, t0);
      g.gain.linearRampToValueAtTime(0.045 * power, t0 + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0006, t0 + 0.11);
      src.connect(bp);
      bp.connect(g);
      g.connect(dest);
      src.start(t0);
      src.stop(t0 + 0.125);
    } catch {
      // Non-fatal
    }
  }

  public playPartSnap(intensity: number, slowMoScale = 1): void {
    try {
      const dest = this.getDest();
      if (!this.ctx || !this.noiseBuffer || !dest || this.ctx.state !== 'running') return;
      const nowMs = performance.now();
      if (nowMs - this.lastSnapMs < 55) return;
      this.lastSnapMs = nowMs;

      const power = Math.max(0.2, Math.min(1.35, intensity));
      const tStretch = Math.min(2.2, 1 / Math.max(0.45, Math.pow(slowMoScale, 0.5)));
      const pScale = 1 / tStretch;
      const t0 = this.ctx.currentTime;

      // Sharp metallic bolt shear + resonant panel bounce clatter
      const ping = this.ctx.createOscillator();
      const pingGain = this.ctx.createGain();
      ping.type = 'sawtooth';
      ping.frequency.setValueAtTime((860 + power * 360) * pScale, t0);
      ping.frequency.exponentialRampToValueAtTime(Math.max(80, 175 * pScale), t0 + 0.14 * tStretch);
      pingGain.gain.setValueAtTime(0.001, t0);
      pingGain.gain.linearRampToValueAtTime(0.12 * power, t0 + 0.006);
      pingGain.gain.exponentialRampToValueAtTime(0.0008, t0 + 0.18 * tStretch);

      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(1380 * pScale, t0);
      bp.Q.value = 2.6;

      ping.connect(bp);
      bp.connect(pingGain);
      pingGain.connect(dest);
      ping.start(t0);
      ping.stop(t0 + 0.2 * tStretch);
    } catch {
      // Non-fatal
    }
  }

  public dispose(): void {
    try {
      this.engOscSub?.stop();
      this.engOscFund?.stop();
      this.engOscHarm?.stop();
      this.engOscRasp?.stop();
      this.engIdleLfo?.stop();
      this.turboOsc?.stop();
      for (const src of this.loopSources) {
        try {
          src.stop();
        } catch {
          // ignore
        }
      }
      this.loopSources = [];
      this.synthReady = false;
      this.engOscSub = null;
      this.engOscFund = null;
      this.engOscHarm = null;
      this.engOscRasp = null;
      this.engIdleLfo = null;
      this.turboOsc = null;
      this.engMasterGain = null;
      if (this.ctx) {
        void this.ctx.close().catch(() => {});
        this.ctx = null;
      }
      this.masterGain = null;
      this.compressor = null;
      this.noiseBuffer = null;
    } catch {
      // Ignore
    }
  }
}
