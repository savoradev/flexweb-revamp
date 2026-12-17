/**
 * Zero-dependency procedural WebAudio BeamNG-style crash sound synthesizer:
 *  - Low-frequency structural sub-bass thud (42-115 Hz pitch drop)
 *  - Layered bandpassed metallic crumple / tearing steel noise bursts
 *  - High-frequency laminated windshield glass shatter crackle
 *  - Sharp metallic shear + part clatter transient when breakGroups detach
 * Fails silently in headless or restricted audio environments.
 */
export class CrashAudioEngine {
  private ctx: AudioContext | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private lastImpactMs = 0;
  private lastSnapMs = 0;

  // Continuous procedural BMW S58 3.0L inline-6 twin-turbo synth nodes
  private engOscMain: OscillatorNode | null = null;
  private engOscHarm: OscillatorNode | null = null;
  private engOscSub: OscillatorNode | null = null;
  private engFilter: BiquadFilterNode | null = null;
  private engGain: GainNode | null = null;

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
      }
      if (this.ctx.state === 'suspended') {
        void this.ctx.resume().catch(() => {});
      }
    } catch {
      // Ignore audio errors on headless/restricted browsers
    }
  }

  private ensureEngineSynth(): void {
    if (!this.ctx || this.ctx.state !== 'running' || this.engGain) return;
    try {
      const t0 = this.ctx.currentTime;
      const filter = this.ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(240, t0);
      filter.Q.value = 1.6;

      const masterGain = this.ctx.createGain();
      masterGain.gain.setValueAtTime(0.0001, t0);

      // Inline-6 firing order = 3 pulses/rev (fundamental) + 6 pulses/rev metallic rasp + deep 1.5x exhaust rumble
      const oscMain = this.ctx.createOscillator();
      oscMain.type = 'sawtooth';
      oscMain.frequency.setValueAtTime(42, t0);
      const mainGain = this.ctx.createGain();
      mainGain.gain.value = 0.52;

      const oscHarm = this.ctx.createOscillator();
      oscHarm.type = 'triangle';
      oscHarm.frequency.setValueAtTime(84, t0);
      const harmGain = this.ctx.createGain();
      harmGain.gain.value = 0.34;

      const oscSub = this.ctx.createOscillator();
      oscSub.type = 'sine';
      oscSub.frequency.setValueAtTime(21, t0);
      const subGain = this.ctx.createGain();
      subGain.gain.value = 0.45;

      oscMain.connect(mainGain);
      oscHarm.connect(harmGain);
      oscSub.connect(subGain);
      mainGain.connect(filter);
      harmGain.connect(filter);
      subGain.connect(filter);
      filter.connect(masterGain);
      masterGain.connect(this.ctx.destination);

      oscMain.start(t0);
      oscHarm.start(t0);
      oscSub.start(t0);

      this.engOscMain = oscMain;
      this.engOscHarm = oscHarm;
      this.engOscSub = oscSub;
      this.engFilter = filter;
      this.engGain = masterGain;
    } catch {
      // Non-fatal audio synth fallback
    }
  }

  public updateEngineSound(rpm: number, throttle: number, active: boolean): void {
    try {
      if (!this.ctx || this.ctx.state !== 'running') return;
      if (active && !this.engGain) {
        this.ensureEngineSynth();
      }
      if (!this.engGain || !this.engOscMain || !this.engOscHarm || !this.engOscSub || !this.engFilter) {
        return;
      }

      const t = this.ctx.currentTime;
      if (!active) {
        this.engGain.gain.setTargetAtTime(0.0001, t, 0.08);
        return;
      }

      const clampedRpm = Math.max(780, Math.min(7600, rpm));
      const load = Math.max(0, Math.min(1, throttle));
      // 4-stroke inline-6 firing frequency = (RPM / 60) * 3 Hz
      const firingHz = (clampedRpm / 60) * 3.0;
      const rpmFrac = (clampedRpm - 800) / 6600;

      this.engOscMain.frequency.setTargetAtTime(firingHz, t, 0.045);
      this.engOscHarm.frequency.setTargetAtTime(firingHz * 2.0, t, 0.045);
      this.engOscSub.frequency.setTargetAtTime(firingHz * 0.5, t, 0.045);

      const cutoff = 180 + rpmFrac * 920 + load * 560;
      this.engFilter.frequency.setTargetAtTime(cutoff, t, 0.05);

      const targetVol = 0.022 + load * 0.042 + rpmFrac * 0.032;
      this.engGain.gain.setTargetAtTime(targetVol, t, 0.05);
    } catch {
      // Ignore audio update errors
    }
  }

  private buildNoiseBuffer(ctx: AudioContext): AudioBuffer {
    const length = Math.floor(ctx.sampleRate * 1.4);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    let seed = 0x51a7c3d1;
    for (let i = 0; i < length; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      data[i] = (seed / 0xffffffff) * 2 - 1;
    }
    return buffer;
  }

  public playImpact(intensity: number, includeGlass = false): void {
    try {
      if (!this.ctx || !this.noiseBuffer || this.ctx.state !== 'running') return;
      const nowMs = performance.now();
      if (nowMs - this.lastImpactMs < 70) return;
      this.lastImpactMs = nowMs;

      const power = Math.max(0.15, Math.min(1.4, intensity));
      const t0 = this.ctx.currentTime;

      // 1. Heavy structural sub-bass barrier thud (115 Hz -> 34 Hz)
      const osc = this.ctx.createOscillator();
      const subGain = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(112, t0);
      osc.frequency.exponentialRampToValueAtTime(34, t0 + 0.24);
      subGain.gain.setValueAtTime(0.001, t0);
      subGain.gain.linearRampToValueAtTime(0.32 * Math.min(1, power), t0 + 0.012);
      subGain.gain.exponentialRampToValueAtTime(0.0008, t0 + 0.38);
      osc.connect(subGain);
      subGain.connect(this.ctx.destination);
      osc.start(t0);
      osc.stop(t0 + 0.4);

      // 2. Bandpassed metallic crumple / chassis crunch
      const crunch = this.ctx.createBufferSource();
      crunch.buffer = this.noiseBuffer;
      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(680 + power * 420, t0);
      bp.frequency.exponentialRampToValueAtTime(220, t0 + 0.42);
      bp.Q.value = 1.1;

      const crunchGain = this.ctx.createGain();
      crunchGain.gain.setValueAtTime(0.001, t0);
      crunchGain.gain.linearRampToValueAtTime(0.28 * Math.min(1.1, power), t0 + 0.015);
      crunchGain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.48);

      crunch.connect(bp);
      bp.connect(crunchGain);
      crunchGain.connect(this.ctx.destination);
      crunch.start(t0);
      crunch.stop(t0 + 0.5);

      // 3. Laminated glass crackle burst on high-energy hits
      if (includeGlass || power > 0.55) {
        const glass = this.ctx.createBufferSource();
        glass.buffer = this.noiseBuffer;
        const hp = this.ctx.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.setValueAtTime(3400, t0);

        const gGain = this.ctx.createGain();
        gGain.gain.setValueAtTime(0.0008, t0 + 0.02);
        gGain.gain.linearRampToValueAtTime(0.14 * Math.min(1, power), t0 + 0.045);
        gGain.gain.exponentialRampToValueAtTime(0.0008, t0 + 0.34);

        glass.connect(hp);
        hp.connect(gGain);
        gGain.connect(this.ctx.destination);
        glass.start(t0 + 0.02);
        glass.stop(t0 + 0.36);
      }
    } catch {
      // Non-fatal audio playback fallback
    }
  }

  public playPartSnap(intensity: number): void {
    try {
      if (!this.ctx || !this.noiseBuffer || this.ctx.state !== 'running') return;
      const nowMs = performance.now();
      if (nowMs - this.lastSnapMs < 55) return;
      this.lastSnapMs = nowMs;

      const power = Math.max(0.2, Math.min(1.2, intensity));
      const t0 = this.ctx.currentTime;

      // Sharp metallic bolt shear + panel clatter ping
      const ping = this.ctx.createOscillator();
      const pingGain = this.ctx.createGain();
      ping.type = 'sawtooth';
      ping.frequency.setValueAtTime(920 + power * 380, t0);
      ping.frequency.exponentialRampToValueAtTime(190, t0 + 0.13);
      pingGain.gain.setValueAtTime(0.001, t0);
      pingGain.gain.linearRampToValueAtTime(0.11 * power, t0 + 0.006);
      pingGain.gain.exponentialRampToValueAtTime(0.0008, t0 + 0.16);

      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(1450, t0);
      bp.Q.value = 2.4;

      ping.connect(bp);
      bp.connect(pingGain);
      pingGain.connect(this.ctx.destination);
      ping.start(t0);
      ping.stop(t0 + 0.18);
    } catch {
      // Non-fatal
    }
  }

  public dispose(): void {
    try {
      this.engOscMain?.stop();
      this.engOscHarm?.stop();
      this.engOscSub?.stop();
      this.engOscMain = null;
      this.engOscHarm = null;
      this.engOscSub = null;
      this.engFilter = null;
      this.engGain = null;
      if (this.ctx) {
        void this.ctx.close().catch(() => {});
        this.ctx = null;
      }
      this.noiseBuffer = null;
    } catch {
      // Ignore
    }
  }
}
