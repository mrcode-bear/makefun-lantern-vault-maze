// Synthesised sound for Lantern of the Sunken Vault: no audio files, just
// oscillators and filtered noise shaped into drips, chimes and cold sighs.
// Everything is created lazily on the first user gesture, as browsers require.

export class VaultAudio {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.muted = false;
    this.ambientNodes = null;
  }

  /** Create (or resume) the context. Safe to call on every gesture. */
  wake() {
    if (typeof window === 'undefined') return;
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      this.ctx = new AC();
      this.master = this.ctx.createGain();
      this.master.gain.value = this.muted ? 0 : 0.5;
      this.master.connect(this.ctx.destination);
    }
    if (this.ctx.state === 'suspended') this.ctx.resume();
  }

  setMuted(muted) {
    this.muted = muted;
    if (this.master) this.master.gain.value = muted ? 0 : 0.5;
    return this.muted;
  }

  tone({ freq, end, type = 'sine', dur = 0.2, gain = 0.2, delay = 0 }) {
    if (!this.ctx || this.muted) return;
    const t0 = this.ctx.currentTime + delay;
    const osc = this.ctx.createOscillator();
    const amp = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    if (end) osc.frequency.exponentialRampToValueAtTime(Math.max(20, end), t0 + dur);
    amp.gain.setValueAtTime(0, t0);
    amp.gain.linearRampToValueAtTime(gain, t0 + 0.012);
    amp.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(amp).connect(this.master);
    osc.start(t0);
    osc.stop(t0 + dur + 0.05);
  }

  noise({ dur = 0.15, gain = 0.12, freq = 900, q = 1, delay = 0 }) {
    if (!this.ctx || this.muted) return;
    const t0 = this.ctx.currentTime + delay;
    const len = Math.max(1, Math.floor(this.ctx.sampleRate * dur));
    const buffer = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = freq;
    filter.Q.value = q;
    const amp = this.ctx.createGain();
    amp.gain.value = gain;
    src.connect(filter).connect(amp).connect(this.master);
    src.start(t0);
  }

  /** A soft wet footstep on stone. */
  step(run = false) {
    this.noise({ dur: 0.07, gain: run ? 0.05 : 0.035, freq: run ? 520 : 380, q: 0.8 });
  }

  /** Shoulder against a wall. */
  bump() {
    this.tone({ freq: 90, end: 55, type: 'triangle', dur: 0.12, gain: 0.16 });
    this.noise({ dur: 0.08, gain: 0.06, freq: 240, q: 0.7 });
  }

  /** A sun shard joins the lantern: a bright little arpeggio. */
  shard(index) {
    const base = [523.25, 587.33, 659.25, 783.99][Math.min(index, 3)];
    this.tone({ freq: base, type: 'sine', dur: 0.5, gain: 0.22 });
    this.tone({ freq: base * 1.5, type: 'sine', dur: 0.55, gain: 0.16, delay: 0.07 });
    this.tone({ freq: base * 2, type: 'triangle', dur: 0.6, gain: 0.1, delay: 0.14 });
  }

  /** The last shard: the gate grinds open somewhere in the dark. */
  gateOpen() {
    this.noise({ dur: 0.9, gain: 0.14, freq: 140, q: 0.6 });
    this.tone({ freq: 65, end: 49, type: 'sawtooth', dur: 0.9, gain: 0.07 });
    [392, 523.25, 659.25].forEach((f, i) =>
      this.tone({ freq: f, type: 'triangle', dur: 0.7, gain: 0.14, delay: 0.35 + i * 0.12 }));
  }

  /** A cold wisp brushes past: five seconds of your life, gone. */
  wispHit() {
    this.tone({ freq: 880, end: 220, type: 'sine', dur: 0.45, gain: 0.2 });
    this.noise({ dur: 0.4, gain: 0.1, freq: 2400, q: 2 });
  }

  /** Dash: a rush of damp air. */
  dash() {
    this.noise({ dur: 0.22, gain: 0.09, freq: 1100, q: 0.7 });
  }

  /** Click / UI confirm. */
  click() {
    this.tone({ freq: 660, type: 'triangle', dur: 0.08, gain: 0.1 });
  }

  /** Depth cleared. */
  clear() {
    [523.25, 659.25, 783.99, 1046.5].forEach((f, i) =>
      this.tone({ freq: f, type: 'triangle', dur: 0.8, gain: 0.16, delay: i * 0.13 }));
  }

  /** The whole vault escaped: a small sunrise in notes. */
  victory() {
    [392, 523.25, 659.25, 783.99, 1046.5, 1318.5].forEach((f, i) =>
      this.tone({ freq: f, type: 'sine', dur: 1.1, gain: 0.18, delay: i * 0.16 }));
    this.tone({ freq: 130.81, type: 'triangle', dur: 1.8, gain: 0.14, delay: 0.1 });
    this.tone({ freq: 196, type: 'triangle', dur: 1.8, gain: 0.1, delay: 0.1 });
  }

  /**
   * A low, slow-breathing drone plus occasional water drips, so the vault
   * feels flooded and enormous. Started once, on the first gesture.
   */
  startAmbient() {
    if (!this.ctx || this.ambientNodes) return;
    const ctx = this.ctx;
    const gain = ctx.createGain();
    gain.gain.value = 0.035;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 320;
    const oscA = ctx.createOscillator();
    oscA.type = 'sine';
    oscA.frequency.value = 55;
    const oscB = ctx.createOscillator();
    oscB.type = 'sine';
    oscB.frequency.value = 82.5;
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 0.07;
    const lfoGain = ctx.createGain();
    lfoGain.gain.value = 0.018;
    lfo.connect(lfoGain).connect(gain.gain);
    oscA.connect(filter);
    oscB.connect(filter);
    filter.connect(gain).connect(this.master);
    oscA.start();
    oscB.start();
    lfo.start();
    const drip = () => {
      if (!this.muted) {
        const f = 900 + Math.random() * 700;
        this.tone({ freq: f, end: f * 0.55, type: 'sine', dur: 0.16, gain: 0.045 });
      }
      this.ambientNodes.dripTimer = setTimeout(drip, 2600 + Math.random() * 5200);
    };
    this.ambientNodes = { gain, oscA, oscB, lfo, dripTimer: setTimeout(drip, 1800) };
  }
}
