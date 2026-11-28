import type { AudioFilter } from '../types';

/**
 * Browser-side studio audio monitor with real WebAudio API DSP nodes
 * (Bassboost, Vocal, Radio EQ, Nightcore/Vaporwave speed, live FFT spectrum)
 * and resilient HTML5 audio fallback when a remote stream omits CORS headers.
 */
class StudioAudioEngine {
  private audioEl: HTMLAudioElement | null = null;
  private ctx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private bassNode: BiquadFilterNode | null = null;
  private midNode: BiquadFilterNode | null = null;
  private highNode: BiquadFilterNode | null = null;
  private gainNode: GainNode | null = null;
  private sourceNode: MediaElementAudioSourceNode | null = null;
  private currentUrl = '';
  private corsFallbackMode = false;
  private lastVolume = 72;
  private lastMuted = true;
  private freqBuffer: Uint8Array<ArrayBuffer> = new Uint8Array(new ArrayBuffer(64));

  private computePerceptualGain(volume: number, muted: boolean): number {
    if (muted || volume <= 0) return 0;
    const clamped = Math.max(0, Math.min(100, volume)) / 100;
    // Match Discord logarithmic perceptual curve so low percentages are genuinely quiet
    return Math.pow(clamped, 1.660964);
  }

  public setVolume(volume: number, muted: boolean): void {
    this.lastVolume = Math.max(0, Math.min(100, volume));
    this.lastMuted = Boolean(muted);
    const gain = this.computePerceptualGain(this.lastVolume, this.lastMuted);

    if (this.gainNode && this.ctx && !this.corsFallbackMode) {
      try {
        this.gainNode.gain.setTargetAtTime(gain, this.ctx.currentTime, 0.015);
      } catch {
        this.gainNode.gain.value = gain;
      }
      if (this.audioEl) {
        this.audioEl.muted = this.lastMuted || gain === 0;
        this.audioEl.volume = 1;
      }
    } else if (this.audioEl) {
      this.audioEl.muted = this.lastMuted || gain === 0;
      this.audioEl.volume = gain;
    }
  }

  private ensureAudio(useCors: boolean): HTMLAudioElement {
    if (!this.audioEl) {
      const el = new Audio();
      el.preload = 'none';
      if (useCors) {
        el.crossOrigin = 'anonymous';
      }
      this.audioEl = el;
    }
    return this.audioEl;
  }

  private setupWebAudioGraph(el: HTMLAudioElement): void {
    if (this.corsFallbackMode) return;
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
    if (!this.sourceNode && this.ctx) {
      try {
        this.sourceNode = this.ctx.createMediaElementSource(el);
        this.bassNode = this.ctx.createBiquadFilter();
        this.bassNode.type = 'lowshelf';
        this.bassNode.frequency.value = 130;

        this.midNode = this.ctx.createBiquadFilter();
        this.midNode.type = 'peaking';
        this.midNode.frequency.value = 1400;
        this.midNode.Q.value = 1.1;

        this.highNode = this.ctx.createBiquadFilter();
        this.highNode.type = 'highshelf';
        this.highNode.frequency.value = 5200;

        this.gainNode = this.ctx.createGain();
        this.gainNode.gain.value = this.computePerceptualGain(this.lastVolume, this.lastMuted);

        this.analyser = this.ctx.createAnalyser();
        this.analyser.fftSize = 128;
        this.analyser.smoothingTimeConstant = 0.78;
        this.freqBuffer = new Uint8Array(new ArrayBuffer(this.analyser.frequencyBinCount));

        this.sourceNode.connect(this.bassNode);
        this.bassNode.connect(this.midNode);
        this.midNode.connect(this.highNode);
        this.highNode.connect(this.gainNode);
        this.gainNode.connect(this.analyser);
        this.analyser.connect(this.ctx.destination);
      } catch {
        this.corsFallbackMode = true;
      }
    }
  }

  public sync(params: {
    streamUrl: string;
    shouldPlay: boolean;
    volume: number;
    muted: boolean;
    filter: AudioFilter;
    positionSec: number;
    isLive: boolean;
  }): void {
    const { streamUrl, shouldPlay, volume, muted, filter, positionSec, isLive } = params;

    if (!streamUrl) {
      this.stop();
      return;
    }

    const urlChanged = streamUrl !== this.currentUrl;
    if (urlChanged) {
      this.currentUrl = streamUrl;
      this.corsFallbackMode = false;
      if (this.audioEl) {
        this.audioEl.pause();
        this.audioEl.src = '';
      }
      if (!this.audioEl) {
        this.ensureAudio(true);
      }
      const el = this.audioEl!;
      el.crossOrigin = 'anonymous';
      el.src = streamUrl;

      // Fallback without CORS if stream server refuses anonymous CORS
      el.onerror = () => {
        if (!this.corsFallbackMode && this.currentUrl === streamUrl) {
          this.corsFallbackMode = true;
          this.teardownGraph();
          const plain = new Audio();
          plain.preload = 'auto';
          plain.src = streamUrl;
          this.audioEl = plain;
          this.setVolume(this.lastVolume, this.lastMuted);
          if (shouldPlay && !this.lastMuted) {
            void plain.play().catch(() => {});
          }
        }
      };
    }

    const el = this.ensureAudio(!this.corsFallbackMode);

    // Apply DSP filter settings
    this.applyFilter(filter, el);

    if (!isLive && Number.isFinite(el.duration) && el.duration > 0) {
      const drift = Math.abs(el.currentTime - positionSec);
      if (drift > 3.5 && positionSec < el.duration) {
        try {
          el.currentTime = positionSec;
        } catch {
          // ignore seek error before metadata loaded
        }
      }
    }

    if (shouldPlay && !muted) {
      if (!this.corsFallbackMode) {
        this.setupWebAudioGraph(el);
      }
      this.setVolume(volume, muted);
      if (el.paused) {
        void el.play().catch(() => {
          // Autoplay may wait for user click interaction
        });
      }
    } else {
      this.setVolume(volume, true);
      if (!el.paused) {
        el.pause();
      }
    }
  }

  private applyFilter(filter: AudioFilter, el: HTMLAudioElement): void {
    const rate = filter === 'nightcore' ? 1.22 : filter === 'vaporwave' ? 0.84 : 1.0;
    if (Math.abs(el.playbackRate - rate) > 0.01) {
      el.playbackRate = rate;
    }
    if (!this.bassNode || !this.midNode || !this.highNode) return;
    switch (filter) {
      case 'bassboost':
        this.bassNode.gain.value = 10;
        this.midNode.gain.value = -1;
        this.highNode.gain.value = 2;
        break;
      case 'vocal':
        this.bassNode.gain.value = -3;
        this.midNode.gain.value = 7;
        this.highNode.gain.value = 2;
        break;
      case 'radio':
        this.bassNode.gain.value = -8;
        this.midNode.gain.value = 5;
        this.highNode.gain.value = -6;
        break;
      case 'vaporwave':
        this.bassNode.gain.value = 5;
        this.midNode.gain.value = -2;
        this.highNode.gain.value = -3;
        break;
      default:
        this.bassNode.gain.value = 0;
        this.midNode.gain.value = 0;
        this.highNode.gain.value = 0;
    }
  }

  public getSpectrumBars(barCount = 32): number[] {
    if (this.analyser && !this.corsFallbackMode && this.audioEl && !this.audioEl.paused) {
      this.analyser.getByteFrequencyData(this.freqBuffer);
      const out: number[] = [];
      const step = Math.max(1, Math.floor(this.freqBuffer.length / barCount));
      for (let i = 0; i < barCount; i++) {
        const val = this.freqBuffer[Math.min(this.freqBuffer.length - 1, i * step)] || 0;
        out.push(val / 255);
      }
      return out;
    }
    return new Array(barCount).fill(0);
  }

  public hasLiveAnalyser(): boolean {
    return Boolean(this.analyser && !this.corsFallbackMode && this.audioEl && !this.audioEl.paused);
  }

  private teardownGraph(): void {
    try {
      this.sourceNode?.disconnect();
      this.bassNode?.disconnect();
      this.midNode?.disconnect();
      this.highNode?.disconnect();
      this.gainNode?.disconnect();
      this.analyser?.disconnect();
    } catch {
      // ignore
    }
    this.sourceNode = null;
    this.bassNode = null;
    this.midNode = null;
    this.highNode = null;
    this.gainNode = null;
    this.analyser = null;
  }

  public stop(): void {
    this.currentUrl = '';
    if (this.audioEl) {
      this.audioEl.pause();
      this.audioEl.src = '';
    }
  }
}

export const studioAudioEngine = new StudioAudioEngine();
