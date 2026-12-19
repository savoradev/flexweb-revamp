/**
 * Realistic Procedural WebAudio Automotive Sound Engine (Twin-Turbo I6 & Cross-Plane V8).
 *
 * Designed to avoid harsh buzzy raw sawtooth waves:
 *  - Custom Fourier `PeriodicWave` combustion tables (authentic I6 & V8 harmonic spectra)
 *  - Warm asymmetric exhaust manifold saturation + dual-cavity Helmholtz muffler resonators
 *  - Dynamic throttle-linked airbox induction roar + subtle mechanical valvetrain hum
 *  - Twin-turbo spool whistle + realistic multi-pulse BOV flutter on throttle lift
 *  - Crisp upshift ignition-cut "brap", downshift rev-match blip, & overrun exhaust burbles
 *  - Suspension bump/landing thump, dynamic tire scrub/screech, road/wind rush, & multi-layer crash audio
 */

export type EngineProfile = 'i6' | 'v8';

export interface EngineAudioState {
  rpm: number;
  throttle: number;
  speedKmh: number;
  boostBar: number;
  tireSlip: number;
  engineSmoke: number;
  slowMoScale: number;
  active: boolean;
  profile?: EngineProfile;
}

export class CrashAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private pinkNoiseBuffer: AudioBuffer | null = null;
  private muted = false;

  private lastImpactMs = 0;
  private lastSnapMs = 0;
  private lastGlassMs = 0;
  private lastScrapeMs = 0;
  private lastBovMs = 0;
  private lastPopMs = 0;
  private lastBumpMs = 0;

  private synthReady = false;
  private currentProfile: EngineProfile = 'i6';
  private waveI6: PeriodicWave | null = null;
  private waveV8: PeriodicWave | null = null;

  // Multi-layer combustion & exhaust synthesis nodes
  private oscSub: OscillatorNode | null = null;
  private oscCombustionA: OscillatorNode | null = null;
  private oscCombustionB: OscillatorNode | null = null;
  private oscUpper: OscillatorNode | null = null;
  private idleLfo: OscillatorNode | null = null;
  private idleLfoGain: GainNode | null = null;

  private subGain: GainNode | null = null;
  private combBGain: GainNode | null = null;
  private upperFilter: BiquadFilterNode | null = null;
  private upperGain: GainNode | null = null;

  private mufflerLowFilter: BiquadFilterNode | null = null;
  private mufflerMidFilter: BiquadFilterNode | null = null;
  private exhaustMainLp: BiquadFilterNode | null = null;
  private engMasterGain: GainNode | null = null;

  // Combustion texture (RPM-modulated filtered pink noise for authentic air/exhaust grit)
  private exhaustAirFilter: BiquadFilterNode | null = null;
  private exhaustAirGain: GainNode | null = null;

  private intakeFilter: BiquadFilterNode | null = null;
  private intakeGain: GainNode | null = null;

  private turboOsc: OscillatorNode | null = null;
  private turboFilter: BiquadFilterNode | null = null;
  private turboGain: GainNode | null = null;

  private tireFilterA: BiquadFilterNode | null = null;
  private tireFilterB: BiquadFilterNode | null = null;
  private tireGain: GainNode | null = null;

  private roadFilter: BiquadFilterNode | null = null;
  private roadGain: GainNode | null = null;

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
      this.masterGain.gain.setTargetAtTime(muted ? 0.0001 : 0.88, this.ctx.currentTime, 0.03);
    }
  }

  public setEngineProfile(profile: EngineProfile): void {
    if (this.currentProfile === profile) return;
    this.currentProfile = profile;
    const wave = profile === 'v8' ? this.waveV8 : this.waveI6;
    if (wave && this.oscCombustionA && this.oscCombustionB) {
      this.oscCombustionA.setPeriodicWave(wave);
      this.oscCombustionB.setPeriodicWave(wave);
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
        this.noiseBuffer = this.buildWhiteNoiseBuffer(this.ctx);
        this.pinkNoiseBuffer = this.buildPinkNoiseBuffer(this.ctx);

        this.compressor = this.ctx.createDynamicsCompressor();
        this.compressor.threshold.value = -12;
        this.compressor.knee.value = 18;
        this.compressor.ratio.value = 4.0;
        this.compressor.attack.value = 0.005;
        this.compressor.release.value = 0.16;

        this.masterGain = this.ctx.createGain();
        this.masterGain.gain.value = this.muted ? 0.0001 : 0.88;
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

  private buildSaturationCurve(drive = 1.9): Float32Array<ArrayBuffer> {
    const samples = 512;
    const curve = new Float32Array(new ArrayBuffer(samples * 4));
    for (let i = 0; i < samples; i++) {
      const x = (i * 2) / samples - 1;
      // Smooth warm tube-like manifold saturation (rich low-mids, zero harsh digital clipping)
      curve[i] = Math.tanh((x + 0.12 * x * x - 0.05 * x * x * x) * drive) / Math.tanh(drive);
    }
    return curve;
  }

  private buildCombustionWave(ctx: AudioContext, profile: EngineProfile): PeriodicWave {
    // Custom Fourier harmonic spectrum modeled after real automotive firing orders
    // (avoids raw sawtooth buzzer artifacts by rolling off harsh upper partials naturally)
    const size = 18;
    const real = new Float32Array(size);
    const imag = new Float32Array(size);
    if (profile === 'v8') {
      // Deep cross-plane BMW V8 rumble: heavy sub, warm chesty low-mids, rolled-off highs
      const amps = [0, 1.0, 0.72, 0.44, 0.28, 0.14, 0.09, 0.05, 0.028, 0.015, 0.008, 0.004, 0.002, 0.001, 0, 0, 0, 0];
      for (let i = 1; i < size; i++) {
        imag[i] = amps[i];
        real[i] = amps[i] * (i % 2 === 0 ? 0.20 : -0.14);
      }
    } else {
      // Deep muscular BMW Twin-Turbo Inline-6 baritone: strong 1st-3rd orders, gentle highs
      const amps = [0, 1.0, 0.68, 0.46, 0.22, 0.10, 0.09, 0.04, 0.025, 0.015, 0.008, 0.004, 0.002, 0.001, 0, 0, 0, 0];
      for (let i = 1; i < size; i++) {
        imag[i] = amps[i];
        real[i] = amps[i] * (i % 3 === 0 ? 0.16 : -0.08);
      }
    }
    return ctx.createPeriodicWave(real, imag, { disableNormalization: false });
  }

  private createLoopSource(ctx: AudioContext, buf: AudioBuffer): AudioBufferSourceNode {
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    src.start(ctx.currentTime);
    this.loopSources.push(src);
    return src;
  }

  private ensureContinuousSynth(): void {
    if (!this.ctx || !this.noiseBuffer || !this.pinkNoiseBuffer || this.ctx.state !== 'running' || this.synthReady) {
      return;
    }
    const dest = this.getDest();
    if (!dest) return;
    try {
      const ctx = this.ctx;
      const t0 = ctx.currentTime;

      this.waveI6 = this.buildCombustionWave(ctx, 'i6');
      this.waveV8 = this.buildCombustionWave(ctx, 'v8');

      // 1. Multi-layer Organic Combustion & Dual-Cavity Exhaust Resonator Bus
      const shaper = ctx.createWaveShaper();
      shaper.curve = this.buildSaturationCurve(1.85);
      shaper.oversample = '2x';

      // Helmholtz low-chest exhaust body resonator (~72 Hz)
      const mufflerLowFilter = ctx.createBiquadFilter();
      mufflerLowFilter.type = 'bandpass';
      mufflerLowFilter.frequency.setValueAtTime(72, t0);
      mufflerLowFilter.Q.value = 1.05;
      const mufflerLowGain = ctx.createGain();
      mufflerLowGain.gain.value = 1.15;

      // Secondary throat/mid-pipe resonance (~175 Hz)
      const mufflerMidFilter = ctx.createBiquadFilter();
      mufflerMidFilter.type = 'peaking';
      mufflerMidFilter.frequency.setValueAtTime(175, t0);
      mufflerMidFilter.Q.value = 1.25;
      mufflerMidFilter.gain.value = 5.0;

      // Main warm exhaust lowpass that smoothly opens with RPM and throttle load
      const exhaustMainLp = ctx.createBiquadFilter();
      exhaustMainLp.type = 'lowpass';
      exhaustMainLp.frequency.setValueAtTime(165, t0);
      exhaustMainLp.Q.value = 0.85;

      const engMasterGain = ctx.createGain();
      engMasterGain.gain.setValueAtTime(0.0001, t0);

      // Sub-harmonic crank thrum (sine)
      const oscSub = ctx.createOscillator();
      oscSub.type = 'sine';
      oscSub.frequency.setValueAtTime(22, t0);
      const subGain = ctx.createGain();
      subGain.gain.value = 0.72;

      // Primary combustion bank A (custom Fourier PeriodicWave)
      const oscCombustionA = ctx.createOscillator();
      oscCombustionA.setPeriodicWave(this.waveI6);
      oscCombustionA.frequency.setValueAtTime(36, t0);
      const combAGain = ctx.createGain();
      combAGain.gain.value = 0.48;

      // Detuned secondary exhaust bank B (creates authentic dual-pipe beating & richness!)
      const oscCombustionB = ctx.createOscillator();
      oscCombustionB.setPeriodicWave(this.waveI6);
      oscCombustionB.frequency.setValueAtTime(36.3, t0);
      const combBGain = ctx.createGain();
      combBGain.gain.value = 0.34;

      // Upper metallic valvetrain / high-RPM exhaust texture (kept subtle & warm)
      const oscUpper = ctx.createOscillator();
      oscUpper.type = 'triangle';
      oscUpper.frequency.setValueAtTime(84, t0);
      const upperFilter = ctx.createBiquadFilter();
      upperFilter.type = 'bandpass';
      upperFilter.frequency.setValueAtTime(300, t0);
      upperFilter.Q.value = 1.4;
      const upperGain = ctx.createGain();
      upperGain.gain.value = 0.02;

      // Organic idle cam lope / combustion pulse modulation
      const idleLfo = ctx.createOscillator();
      idleLfo.type = 'sine';
      idleLfo.frequency.setValueAtTime(11.5, t0);
      const idleLfoGain = ctx.createGain();
      idleLfoGain.gain.value = 0.065;
      idleLfo.connect(idleLfoGain);
      idleLfoGain.connect(combAGain.gain);

      oscSub.connect(subGain);
      oscCombustionA.connect(combAGain);
      oscCombustionB.connect(combBGain);
      oscUpper.connect(upperFilter);
      upperFilter.connect(upperGain);

      subGain.connect(shaper);
      combAGain.connect(shaper);
      combBGain.connect(shaper);
      upperGain.connect(shaper);

      shaper.connect(mufflerLowFilter);
      mufflerLowFilter.connect(mufflerLowGain);
      mufflerLowGain.connect(engMasterGain);

      shaper.connect(mufflerMidFilter);
      mufflerMidFilter.connect(exhaustMainLp);
      exhaustMainLp.connect(engMasterGain);
      engMasterGain.connect(dest);

      // 1B. Pink-noise exhaust gas pulse texture (gives real throaty air turbulence instead of clean synth tone!)
      const airSrc = this.createLoopSource(ctx, this.pinkNoiseBuffer);
      const exhaustAirFilter = ctx.createBiquadFilter();
      exhaustAirFilter.type = 'bandpass';
      exhaustAirFilter.frequency.setValueAtTime(240, t0);
      exhaustAirFilter.Q.value = 0.85;
      const exhaustAirGain = ctx.createGain();
      exhaustAirGain.gain.setValueAtTime(0.0001, t0);
      airSrc.connect(exhaustAirFilter);
      exhaustAirFilter.connect(exhaustAirGain);
      exhaustAirGain.connect(dest);

      // 2. Throttle-Linked Airbox Induction Roar (pink noise through warm mid-band filter)
      const intakeSrc = this.createLoopSource(ctx, this.pinkNoiseBuffer);
      const intakeFilter = ctx.createBiquadFilter();
      intakeFilter.type = 'bandpass';
      intakeFilter.frequency.setValueAtTime(580, t0);
      intakeFilter.Q.value = 1.1;
      const intakeGain = ctx.createGain();
      intakeGain.gain.setValueAtTime(0.0001, t0);
      intakeSrc.connect(intakeFilter);
      intakeFilter.connect(intakeGain);
      intakeGain.connect(dest);

      // 3. Subtle Twin-Turbo Compressor Spool Whine (softened through bandpass so it never sounds piercing)
      const turboOsc = ctx.createOscillator();
      turboOsc.type = 'sine';
      turboOsc.frequency.setValueAtTime(1900, t0);
      const turboFilter = ctx.createBiquadFilter();
      turboFilter.type = 'bandpass';
      turboFilter.frequency.setValueAtTime(2600, t0);
      turboFilter.Q.value = 2.0;
      const turboGain = ctx.createGain();
      turboGain.gain.setValueAtTime(0.0001, t0);
      turboOsc.connect(turboFilter);
      turboFilter.connect(turboGain);
      turboGain.connect(dest);

      // 4. Realistic Asphalt Tire Scrub + Dual-Resonance Screech
      const tireSrc = this.createLoopSource(ctx, this.pinkNoiseBuffer);
      const tireFilterA = ctx.createBiquadFilter();
      tireFilterA.type = 'bandpass';
      tireFilterA.frequency.setValueAtTime(840, t0);
      tireFilterA.Q.value = 7.5;

      const tireFilterB = ctx.createBiquadFilter();
      tireFilterB.type = 'bandpass';
      tireFilterB.frequency.setValueAtTime(1560, t0);
      tireFilterB.Q.value = 8.5;

      const tireGain = ctx.createGain();
      tireGain.gain.setValueAtTime(0.0001, t0);
      const tireMixB = ctx.createGain();
      tireMixB.gain.value = 0.45;

      tireSrc.connect(tireFilterA);
      tireSrc.connect(tireFilterB);
      tireFilterA.connect(tireGain);
      tireFilterB.connect(tireMixB);
      tireMixB.connect(tireGain);
      tireGain.connect(dest);

      // 5. Rolling Tire-on-Concrete Road Rumble (low-frequency rumble scales naturally with speed)
      const roadSrc = this.createLoopSource(ctx, this.pinkNoiseBuffer);
      const roadFilter = ctx.createBiquadFilter();
      roadFilter.type = 'lowpass';
      roadFilter.frequency.setValueAtTime(140, t0);
      roadFilter.Q.value = 0.7;
      const roadGain = ctx.createGain();
      roadGain.gain.setValueAtTime(0.0001, t0);
      roadSrc.connect(roadFilter);
      roadFilter.connect(roadGain);
      roadGain.connect(dest);

      // 6. Aerodynamic Wind Rush (high-speed air shear)
      const windSrc = this.createLoopSource(ctx, this.pinkNoiseBuffer);
      const windFilter = ctx.createBiquadFilter();
      windFilter.type = 'bandpass';
      windFilter.frequency.setValueAtTime(420, t0);
      windFilter.Q.value = 0.6;
      const windGain = ctx.createGain();
      windGain.gain.setValueAtTime(0.0001, t0);
      windSrc.connect(windFilter);
      windFilter.connect(windGain);
      windGain.connect(dest);

      // 7. Post-Crash Radiator Steam Hiss
      const steamSrc = this.createLoopSource(ctx, this.noiseBuffer);
      const steamFilter = ctx.createBiquadFilter();
      steamFilter.type = 'bandpass';
      steamFilter.frequency.setValueAtTime(3400, t0);
      steamFilter.Q.value = 1.4;
      const steamGain = ctx.createGain();
      steamGain.gain.setValueAtTime(0.0001, t0);
      steamSrc.connect(steamFilter);
      steamFilter.connect(steamGain);
      steamGain.connect(dest);

      oscSub.start(t0);
      oscCombustionA.start(t0);
      oscCombustionB.start(t0);
      oscUpper.start(t0);
      idleLfo.start(t0);
      turboOsc.start(t0);

      this.oscSub = oscSub;
      this.oscCombustionA = oscCombustionA;
      this.oscCombustionB = oscCombustionB;
      this.oscUpper = oscUpper;
      this.idleLfo = idleLfo;
      this.idleLfoGain = idleLfoGain;
      this.subGain = subGain;
      this.combBGain = combBGain;
      this.upperFilter = upperFilter;
      this.upperGain = upperGain;
      this.mufflerLowFilter = mufflerLowFilter;
      this.mufflerMidFilter = mufflerMidFilter;
      this.exhaustMainLp = exhaustMainLp;
      this.engMasterGain = engMasterGain;
      this.exhaustAirFilter = exhaustAirFilter;
      this.exhaustAirGain = exhaustAirGain;
      this.intakeFilter = intakeFilter;
      this.intakeGain = intakeGain;
      this.turboOsc = turboOsc;
      this.turboFilter = turboFilter;
      this.turboGain = turboGain;
      this.tireFilterA = tireFilterA;
      this.tireFilterB = tireFilterB;
      this.tireGain = tireGain;
      this.roadFilter = roadFilter;
      this.roadGain = roadGain;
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
      const anyNeed = s.active || s.tireSlip > 0.05 || s.speedKmh > 12 || s.engineSmoke > 0.25;
      if (anyNeed && !this.synthReady) {
        this.ensureContinuousSynth();
      }
      if (!this.synthReady) return;

      const t = this.ctx.currentTime;
      const pitchScale = Math.max(0.32, Math.min(1, Math.pow(s.slowMoScale, 0.55)));
      const nextProfile: EngineProfile = s.profile ?? 'i6';

      if (nextProfile !== this.currentProfile && this.oscCombustionA && this.oscCombustionB) {
        this.currentProfile = nextProfile;
        const w = nextProfile === 'v8' ? this.waveV8 : this.waveI6;
        if (w) {
          this.oscCombustionA.setPeriodicWave(w);
          this.oscCombustionB.setPeriodicWave(w);
        }
      }

      const isV8 = this.currentProfile === 'v8';

      // 1. Realistic Multi-Order Engine & Exhaust
      if (
        s.active &&
        this.engMasterGain &&
        this.oscSub &&
        this.oscCombustionA &&
        this.oscCombustionB &&
        this.oscUpper
      ) {
        const clampedRpm = Math.max(760, Math.min(7600, s.rpm));
        const load = Math.max(0, Math.min(1, s.throttle));
        const rpmFrac = (clampedRpm - 780) / 6600;

        // V8 cross-plane has deep 1.35-order rumble; I6 S58 has muscular 1.75-order baritone growl (not high-pitched)
        const firingHz = ((clampedRpm / 60) * (isV8 ? 1.35 : 1.75)) * pitchScale;
        const detuneRatio = isV8 ? 1.503 : 1.007; // V8 uneven firing bank vs I6 dual-pipe shimmer

        this.oscSub.frequency.setTargetAtTime(Math.max(18, firingHz * 0.5), t, 0.03);
        this.oscCombustionA.frequency.setTargetAtTime(Math.max(22, firingHz), t, 0.028);
        this.oscCombustionB.frequency.setTargetAtTime(Math.max(22, firingHz * detuneRatio), t, 0.028);
        this.oscUpper.frequency.setTargetAtTime(Math.max(48, firingHz * (isV8 ? 2.0 : 1.5)), t, 0.03);

        this.subGain?.gain.setTargetAtTime(isV8 ? 0.88 : 0.72, t, 0.06);
        this.combBGain?.gain.setTargetAtTime(isV8 ? 0.44 : 0.36, t, 0.06);

        // Organic idle cam lope fades smoothly out above 2,200 RPM
        const idleAmount = Math.max(0, 1 - rpmFrac * 2.8);
        this.idleLfo?.frequency.setTargetAtTime((isV8 ? 8.2 : 10.5) * pitchScale, t, 0.05);
        this.idleLfoGain?.gain.setTargetAtTime(0.01 + idleAmount * (isV8 ? 0.10 : 0.06), t, 0.05);

        // Dual-cavity exhaust muffler formants stay deep and chesty across the rev range
        const lowBodyHz = ((isV8 ? 58 : 70) + rpmFrac * 48 + load * 20) * pitchScale;
        this.mufflerLowFilter?.frequency.setTargetAtTime(lowBodyHz, t, 0.04);

        const midThroatHz = ((isV8 ? 135 : 175) + rpmFrac * 190 + load * 70) * pitchScale;
        this.mufflerMidFilter?.frequency.setTargetAtTime(midThroatHz, t, 0.04);

        const mainCutoff = ((isV8 ? 140 : 165) + rpmFrac * 460 + load * 340) * pitchScale;
        this.exhaustMainLp?.frequency.setTargetAtTime(mainCutoff, t, 0.035);

        // Subtle warm upper texture (kept restrained so the exhaust never sounds shrill)
        const upperAmt = Math.max(0, rpmFrac - 0.30) * (0.035 + load * 0.085);
        this.upperFilter?.frequency.setTargetAtTime((260 + rpmFrac * 420) * pitchScale, t, 0.04);
        this.upperGain?.gain.setTargetAtTime(0.008 + upperAmt, t, 0.04);

        const engVol = 0.075 + load * 0.10 + rpmFrac * 0.06;
        this.engMasterGain.gain.setTargetAtTime(engVol, t, 0.04);

        // Filtered pink-noise exhaust air turbulence (deep booming airflow)
        const airHz = ((isV8 ? 115 : 145) + rpmFrac * 240 + load * 120) * pitchScale;
        const airVol = (0.020 + load * 0.055 + rpmFrac * 0.036) * pitchScale;
        this.exhaustAirFilter?.frequency.setTargetAtTime(airHz, t, 0.04);
        this.exhaustAirGain?.gain.setTargetAtTime(airVol, t, 0.04);

        // Intake airbox induction roar on throttle (lower, warmer throat)
        const intakeVol = (0.004 + load * (0.026 + rpmFrac * 0.048)) * pitchScale;
        this.intakeFilter?.frequency.setTargetAtTime((260 + rpmFrac * 620 + load * 180) * pitchScale, t, 0.045);
        this.intakeGain?.gain.setTargetAtTime(intakeVol, t, 0.045);

        // Subtle twin-turbo spool whisper under positive boost (warm, never piercing)
        const posBoost = Math.max(0, Math.min(1.8, s.boostBar));
        const turboFreq = (1150 + posBoost * 900 + rpmFrac * 420) * pitchScale;
        const turboVol =
          posBoost > 0.18 ? Math.min(0.009, (posBoost - 0.14) * 0.006 * (0.35 + load * 0.65)) : 0.0001;
        this.turboOsc?.frequency.setTargetAtTime(turboFreq, t, 0.05);
        this.turboFilter?.frequency.setTargetAtTime(turboFreq, t, 0.05);
        this.turboGain?.gain.setTargetAtTime(turboVol, t, 0.06);
      } else {
        this.engMasterGain?.gain.setTargetAtTime(0.0001, t, 0.08);
        this.exhaustAirGain?.gain.setTargetAtTime(0.0001, t, 0.08);
        this.intakeGain?.gain.setTargetAtTime(0.0001, t, 0.07);
        this.turboGain?.gain.setTargetAtTime(0.0001, t, 0.06);
      }

      // 2. Dynamic Tire Screech / Rubber Scrub
      const slip = Math.max(0, Math.min(1, s.tireSlip));
      if (slip > 0.08 && this.tireGain && this.tireFilterA && this.tireFilterB) {
        const spdNorm = Math.min(1, s.speedKmh / 140);
        this.tireFilterA.frequency.setTargetAtTime((780 + slip * 190 + spdNorm * 85) * pitchScale, t, 0.04);
        this.tireFilterB.frequency.setTargetAtTime((1460 + slip * 320 + spdNorm * 130) * pitchScale, t, 0.04);
        this.tireGain.gain.setTargetAtTime(Math.pow(slip, 1.35) * 0.11, t, 0.035);
      } else {
        this.tireGain?.gain.setTargetAtTime(0.0001, t, 0.05);
      }

      // 3. Tire-on-Concrete Rolling Road Rumble (starts naturally from 10 km/h)
      const roadNorm = Math.max(0, Math.min(1, (s.speedKmh - 8) / 180));
      if (roadNorm > 0.01 && this.roadGain && this.roadFilter) {
        this.roadFilter.frequency.setTargetAtTime((95 + roadNorm * 165) * pitchScale, t, 0.07);
        this.roadGain.gain.setTargetAtTime(roadNorm * 0.065, t, 0.07);
      } else {
        this.roadGain?.gain.setTargetAtTime(0.0001, t, 0.07);
      }

      // 4. High-Speed Aerodynamic Wind Rush
      const windNorm = Math.max(0, Math.min(1, (s.speedKmh - 35) / 255));
      if (windNorm > 0.01 && this.windGain && this.windFilter) {
        this.windFilter.frequency.setTargetAtTime((280 + windNorm * 820) * pitchScale, t, 0.08);
        this.windGain.gain.setTargetAtTime(windNorm * windNorm * 0.08, t, 0.08);
      } else {
        this.windGain?.gain.setTargetAtTime(0.0001, t, 0.08);
      }

      // 5. Post-Crash Radiator Steam Hiss
      const steamNorm = Math.max(0, Math.min(1, (s.engineSmoke - 0.25) / 0.75));
      if (steamNorm > 0.02 && this.steamGain && this.steamFilter) {
        this.steamFilter.frequency.setTargetAtTime(3400 * pitchScale, t, 0.1);
        this.steamGain.gain.setTargetAtTime(steamNorm * 0.03, t, 0.12);
      } else {
        this.steamGain?.gain.setTargetAtTime(0.0001, t, 0.12);
      }
    } catch {
      // Ignore audio update errors
    }
  }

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

  public playSuspensionThump(intensity = 0.65): void {
    try {
      const dest = this.getDest();
      if (!this.ctx || !this.pinkNoiseBuffer || !dest || this.ctx.state !== 'running') return;
      const nowMs = performance.now();
      if (nowMs - this.lastBumpMs < 85) return;
      this.lastBumpMs = nowMs;

      const t0 = this.ctx.currentTime;
      const pwr = Math.max(0.18, Math.min(1.25, intensity));

      // Deep rubber-bushing & tire-wall suspension thump (78 Hz -> 32 Hz)
      const osc = this.ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(78 + pwr * 22, t0);
      osc.frequency.exponentialRampToValueAtTime(30, t0 + 0.09);

      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.001, t0);
      g.gain.linearRampToValueAtTime(0.22 * pwr, t0 + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0008, t0 + 0.11);

      osc.connect(g);
      g.connect(dest);
      osc.start(t0);
      osc.stop(t0 + 0.12);

      // Subtle chassis strut knock transient
      const n = this.ctx.createBufferSource();
      n.buffer = this.pinkNoiseBuffer;
      const lp = this.ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(240 + pwr * 180, t0);
      const ng = this.ctx.createGain();
      ng.gain.setValueAtTime(0.001, t0);
      ng.gain.linearRampToValueAtTime(0.08 * pwr, t0 + 0.006);
      ng.gain.exponentialRampToValueAtTime(0.0008, t0 + 0.075);
      n.connect(lp);
      lp.connect(ng);
      ng.connect(dest);
      n.start(t0);
      n.stop(t0 + 0.085);
    } catch {
      // Non-fatal
    }
  }

  public playShiftBrap(intensity = 0.85): void {
    try {
      const dest = this.getDest();
      if (!this.ctx || !this.pinkNoiseBuffer || !dest || this.ctx.state !== 'running') return;
      const t0 = this.ctx.currentTime;
      const pwr = Math.max(0.3, Math.min(1.3, intensity));

      // Warm ignition-cut dual-clutch exhaust bark
      const osc = this.ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(106, t0);
      osc.frequency.exponentialRampToValueAtTime(54, t0 + 0.085);

      const lp = this.ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(280, t0);

      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.001, t0);
      g.gain.linearRampToValueAtTime(0.15 * pwr, t0 + 0.009);
      g.gain.exponentialRampToValueAtTime(0.0008, t0 + 0.095);

      osc.connect(lp);
      lp.connect(g);
      g.connect(dest);
      osc.start(t0);
      osc.stop(t0 + 0.105);

      const noise = this.ctx.createBufferSource();
      noise.buffer = this.pinkNoiseBuffer;
      const nBp = this.ctx.createBiquadFilter();
      nBp.type = 'bandpass';
      nBp.frequency.setValueAtTime(280, t0);
      nBp.Q.value = 1.4;
      const ng = this.ctx.createGain();
      ng.gain.setValueAtTime(0.001, t0);
      ng.gain.linearRampToValueAtTime(0.11 * pwr, t0 + 0.007);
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
      if (this.waveI6) osc.setPeriodicWave(this.currentProfile === 'v8' && this.waveV8 ? this.waveV8 : this.waveI6);
      else osc.type = 'triangle';
      osc.frequency.setValueAtTime(115, t0);
      osc.frequency.exponentialRampToValueAtTime(195, t0 + 0.055);
      osc.frequency.exponentialRampToValueAtTime(132, t0 + 0.15);

      const lp = this.ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(520, t0);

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
      if (!this.ctx || !this.pinkNoiseBuffer || !dest || this.ctx.state !== 'running') return;
      const nowMs = performance.now();
      if (nowMs - this.lastBovMs < 240) return;
      this.lastBovMs = nowMs;

      const t0 = this.ctx.currentTime;
      const pwr = Math.max(0.3, Math.min(1.3, intensity));
      const pulses = [
        { off: 0.0, dur: 0.075, freq: 3100, amp: 1.0 },
        { off: 0.068, dur: 0.065, freq: 2550, amp: 0.62 },
        { off: 0.132, dur: 0.058, freq: 2100, amp: 0.36 },
      ];
      for (const p of pulses) {
        const src = this.ctx.createBufferSource();
        src.buffer = this.pinkNoiseBuffer;
        const bp = this.ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.setValueAtTime(p.freq, t0 + p.off);
        bp.frequency.exponentialRampToValueAtTime(p.freq * 0.64, t0 + p.off + p.dur);
        bp.Q.value = 3.0;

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
      if (!this.ctx || !this.pinkNoiseBuffer || !dest || this.ctx.state !== 'running') return;
      const nowMs = performance.now();
      if (nowMs - this.lastPopMs < 75) return;
      this.lastPopMs = nowMs;

      const t0 = this.ctx.currentTime;
      const pwr = Math.max(0.25, Math.min(1.2, intensity));

      const osc = this.ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(128 + Math.random() * 40, t0);
      osc.frequency.exponentialRampToValueAtTime(42, t0 + 0.055);

      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.001, t0);
      g.gain.linearRampToValueAtTime(0.11 * pwr, t0 + 0.005);
      g.gain.exponentialRampToValueAtTime(0.0008, t0 + 0.065);
      osc.connect(g);
      g.connect(dest);
      osc.start(t0);
      osc.stop(t0 + 0.075);

      const src = this.ctx.createBufferSource();
      src.buffer = this.pinkNoiseBuffer;
      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(440 + Math.random() * 200, t0);
      bp.Q.value = 1.6;
      const ng = this.ctx.createGain();
      ng.gain.setValueAtTime(0.001, t0);
      ng.gain.linearRampToValueAtTime(0.08 * pwr, t0 + 0.004);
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

  private buildWhiteNoiseBuffer(ctx: AudioContext): AudioBuffer {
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

  private buildPinkNoiseBuffer(ctx: AudioContext): AudioBuffer {
    // Paul Kellet pink-noise filter (-3 dB/octave natural acoustic spectrum for exhaust/wind/tires)
    const length = Math.floor(ctx.sampleRate * 2.5);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    let seed = 0x29c5a71b;
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    let b3 = 0;
    let b4 = 0;
    let b5 = 0;
    let b6 = 0;
    for (let i = 0; i < length; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      const white = (seed / 0xffffffff) * 2 - 1;
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.96900 * b2 + white * 0.1538520;
      b3 = 0.86650 * b3 + white * 0.3104856;
      b4 = 0.55000 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.0168980;
      const pink = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.14;
      b6 = white * 0.115926;
      data[i] = Math.max(-1, Math.min(1, pink));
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

      // 1. Deep structural sub-bass impact thud
      const subOsc = this.ctx.createOscillator();
      const subGain = this.ctx.createGain();
      subOsc.type = 'sine';
      subOsc.frequency.setValueAtTime(92 * pScale, t0);
      subOsc.frequency.exponentialRampToValueAtTime(Math.max(18, 24 * pScale), t0 + 0.28 * tStretch);
      subGain.gain.setValueAtTime(0.001, t0);
      subGain.gain.linearRampToValueAtTime(0.46 * Math.min(1.15, power), t0 + 0.009);
      subGain.gain.exponentialRampToValueAtTime(0.0008, t0 + 0.45 * tStretch);
      subOsc.connect(subGain);
      subGain.connect(dest);
      subOsc.start(t0);
      subOsc.stop(t0 + 0.48 * tStretch);

      // 2. Heavy chassis crumple & folding steel crunch
      const crunch = this.ctx.createBufferSource();
      crunch.buffer = this.pinkNoiseBuffer ?? this.noiseBuffer;
      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime((720 + power * 420) * pScale, t0);
      bp.frequency.exponentialRampToValueAtTime(Math.max(85, 160 * pScale), t0 + 0.48 * tStretch);
      bp.Q.value = 1.15;

      const crunchGain = this.ctx.createGain();
      crunchGain.gain.setValueAtTime(0.001, t0);
      crunchGain.gain.linearRampToValueAtTime(0.42 * Math.min(1.25, power), t0 + 0.014);
      crunchGain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.58 * tStretch);
      crunch.connect(bp);
      bp.connect(crunchGain);
      crunchGain.connect(dest);
      crunch.start(t0);
      crunch.stop(t0 + 0.62 * tStretch);

      // 3. Sharp sheet-metal tearing crackle
      const tear = this.ctx.createBufferSource();
      tear.buffer = this.noiseBuffer;
      const tearBp = this.ctx.createBiquadFilter();
      tearBp.type = 'bandpass';
      tearBp.frequency.setValueAtTime((1850 + power * 600) * pScale, t0);
      tearBp.frequency.exponentialRampToValueAtTime(Math.max(220, 520 * pScale), t0 + 0.34 * tStretch);
      tearBp.Q.value = 2.2;

      const tearGain = this.ctx.createGain();
      tearGain.gain.setValueAtTime(0.001, t0 + 0.015);
      tearGain.gain.linearRampToValueAtTime(0.18 * Math.min(1.2, power), t0 + 0.03);
      tearGain.gain.exponentialRampToValueAtTime(0.0008, t0 + 0.38 * tStretch);
      tear.connect(tearBp);
      tearBp.connect(tearGain);
      tearGain.connect(dest);
      tear.start(t0 + 0.012);
      tear.stop(t0 + 0.42 * tStretch);

      if (includeGlass || power > 0.65) {
        this.playGlassShatter(power * 0.85, slowMoScale);
      }
    } catch {
      // Non-fatal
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

      const crack = this.ctx.createBufferSource();
      crack.buffer = this.noiseBuffer;
      const hp = this.ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.setValueAtTime(3200 * pScale, t0);
      const cGain = this.ctx.createGain();
      cGain.gain.setValueAtTime(0.0008, t0);
      cGain.gain.linearRampToValueAtTime(0.14 * Math.min(1.1, power), t0 + 0.012);
      cGain.gain.exponentialRampToValueAtTime(0.0008, t0 + 0.24 * tStretch);
      crack.connect(hp);
      hp.connect(cGain);
      cGain.connect(dest);
      crack.start(t0);
      crack.stop(t0 + 0.28 * tStretch);

      const shardCount = Math.min(10, Math.round(5 + power * 4));
      for (let i = 0; i < shardCount; i++) {
        const delay = (0.02 + i * 0.024 + Math.random() * 0.03) * tStretch;
        const osc = this.ctx.createOscillator();
        osc.type = 'sine';
        const baseFreq = (3100 + Math.random() * 4200) * pScale;
        osc.frequency.setValueAtTime(baseFreq, t0 + delay);
        osc.frequency.exponentialRampToValueAtTime(baseFreq * 0.84, t0 + delay + 0.06 * tStretch);

        const g = this.ctx.createGain();
        g.gain.setValueAtTime(0.0005, t0 + delay);
        g.gain.linearRampToValueAtTime((0.02 + Math.random() * 0.016) * Math.min(1.1, power), t0 + delay + 0.004);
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
      bp.frequency.setValueAtTime((2300 + Math.random() * 1000) * pScale, t0);
      bp.Q.value = 3.5;
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.0008, t0);
      g.gain.linearRampToValueAtTime(0.042 * power, t0 + 0.012);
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

      const ping = this.ctx.createOscillator();
      const pingGain = this.ctx.createGain();
      ping.type = 'triangle';
      ping.frequency.setValueAtTime((780 + power * 320) * pScale, t0);
      ping.frequency.exponentialRampToValueAtTime(Math.max(80, 165 * pScale), t0 + 0.14 * tStretch);
      pingGain.gain.setValueAtTime(0.001, t0);
      pingGain.gain.linearRampToValueAtTime(0.11 * power, t0 + 0.006);
      pingGain.gain.exponentialRampToValueAtTime(0.0008, t0 + 0.18 * tStretch);

      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(1250 * pScale, t0);
      bp.Q.value = 2.4;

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
      this.oscSub?.stop();
      this.oscCombustionA?.stop();
      this.oscCombustionB?.stop();
      this.oscUpper?.stop();
      this.idleLfo?.stop();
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
      this.oscSub = null;
      this.oscCombustionA = null;
      this.oscCombustionB = null;
      this.oscUpper = null;
      this.idleLfo = null;
      this.turboOsc = null;
      this.engMasterGain = null;
      if (this.ctx) {
        void this.ctx.close().catch(() => {});
        this.ctx = null;
      }
      this.masterGain = null;
      this.compressor = null;
      this.noiseBuffer = null;
      this.pinkNoiseBuffer = null;
    } catch {
      // Ignore
    }
  }
}
