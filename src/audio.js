// Procedural sound effects. No audio files: everything is synthesised on the
// fly so the project stays self-contained. The context is created lazily on
// the first gesture because browsers refuse to start one earlier.

const NOISE_SEED = 48271;

export class Audio {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.noise = null;
    this.muted = false;
  }

  ensure() {
    if (!this.ctx) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return null;
      this.ctx = new Ctx();
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.5;
      this.master.connect(this.ctx.destination);
      this.noise = this._makeNoise();
    }
    if (this.ctx.state === 'suspended') this.ctx.resume();
    return this.ctx;
  }

  _makeNoise() {
    const length = Math.floor(this.ctx.sampleRate * 0.5);
    const buffer = this.ctx.createBuffer(1, length, this.ctx.sampleRate);
    const data = buffer.getChannelData(0);
    let seed = NOISE_SEED;
    for (let i = 0; i < length; i++) {
      seed = (seed * 16807) % 2147483647;
      data[i] = seed / 1073741823 - 1;
    }
    return buffer;
  }

  setMuted(muted) {
    this.muted = muted;
    if (this.master) this.master.gain.value = muted ? 0 : 0.5;
  }

  _ready() {
    const ctx = this.ensure();
    return ctx && !this.muted ? ctx : null;
  }

  /** Wooden clack of two pieces meeting. `strength` is roughly 0..1. */
  clack(strength = 0.5) {
    const ctx = this._ready();
    if (!ctx) return;
    const t = ctx.currentTime;
    const s = Math.max(0.08, Math.min(1, strength));
    const amp = 0.08 + s * 0.26;

    for (const [freq, gain, decay] of [
      [196, amp * 0.55, 0.1],
      [523, amp * 0.3, 0.06],
      [892, amp * 0.13, 0.036],
    ]) {
      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq * (0.96 + s * 0.09), t);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(gain, t + 0.004);
      g.gain.exponentialRampToValueAtTime(0.0001, t + decay);
      osc.connect(g).connect(this.master);
      osc.start(t);
      osc.stop(t + decay + 0.03);
    }

    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 2200 + s * 1800;
    bp.Q.value = 1.1;
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(amp * 0.45, t);
    ng.gain.exponentialRampToValueAtTime(0.0001, t + 0.05);
    src.connect(bp).connect(ng).connect(this.master);
    src.start(t);
    src.stop(t + 0.07);
  }

  /** Air rush as a piece is launched. */
  whoosh(power = 0.5) {
    const ctx = this._ready();
    if (!ctx) return;
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    src.loop = true;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.value = 1.5;
    bp.frequency.setValueAtTime(360, t);
    bp.frequency.exponentialRampToValueAtTime(1300 + power * 1000, t + 0.15);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.05 + power * 0.08, t + 0.05);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.24);
    src.connect(bp).connect(g).connect(this.master);
    src.start(t);
    src.stop(t + 0.26);
  }

  /** Dull thump when a piece leaves the board. */
  thud() {
    const ctx = this._ready();
    if (!ctx) return;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(128, t);
    osc.frequency.exponentialRampToValueAtTime(40, t + 0.3);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.26, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.34);
    osc.connect(g).connect(this.master);
    osc.start(t);
    osc.stop(t + 0.36);
  }

  blip(freq = 720, duration = 0.06, gain = 0.07) {
    const ctx = this._ready();
    if (!ctx) return;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, t);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(gain, t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t + duration);
    osc.connect(g).connect(this.master);
    osc.start(t);
    osc.stop(t + duration + 0.02);
  }

  fanfare(won) {
    const ctx = this._ready();
    if (!ctx) return;
    const t = ctx.currentTime;
    const notes = won ? [523.25, 659.25, 783.99, 1046.5] : [392, 349.23, 293.66];
    notes.forEach((freq, i) => {
      const start = t + i * 0.11;
      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, start);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, start);
      g.gain.linearRampToValueAtTime(0.13, start + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, start + 0.42);
      osc.connect(g).connect(this.master);
      osc.start(start);
      osc.stop(start + 0.46);
    });
  }

  dispose() {
    this.ctx?.close();
    this.ctx = null;
  }
}
