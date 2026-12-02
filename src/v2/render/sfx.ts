// 音效（T6，SPEC 第 12.7 節）：全部用 Web Audio API 即時合成，不下載任何音檔，也沒有授權問題。
// 比喻：用一台小合成器現場做音效。白噪音（像收音機沒台的沙沙聲）經過濾波器，留低頻就是地鳴，留中頻就是碎裂聲；
// 兩個音高輪流切換就是警笛。
// 瀏覽器規定要等使用者先點過畫面才能出聲，所以 AudioContext 在第一次點擊時才建立（unlock）。
// 自學關鍵字：Web Audio API、AudioContext、BiquadFilterNode、GainNode envelope、autoplay policy。

export class Sfx {
  muted = false;
  private ctx: AudioContext | null = null;
  private noise: AudioBuffer | null = null;
  private master: GainNode | null = null;

  constructor() {
    // 第一次點擊、觸控或按鍵時解鎖音效（之後就不用再解鎖）
    const unlock = () => { this.ensure(); window.removeEventListener('pointerdown', unlock); window.removeEventListener('keydown', unlock); };
    window.addEventListener('pointerdown', unlock); window.addEventListener('keydown', unlock);
  }

  // ensure：建立（或喚醒）AudioContext 與 2 秒的白噪音素材。回傳 null 表示這台裝置不支援。
  private ensure(): AudioContext | null {
    if (!this.ctx) {
      const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) return null;
      this.ctx = new AC();
      this.master = this.ctx.createGain(); this.master.gain.value = 0.8; this.master.connect(this.ctx.destination);
      const n = this.ctx.sampleRate * 2;
      this.noise = this.ctx.createBuffer(1, n, this.ctx.sampleRate);
      const d = this.noise.getChannelData(0);
      for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1;
    }
    if (this.ctx.state === 'suspended') void this.ctx.resume();
    return this.ctx;
  }

  // envelope：音量包絡：attack 秒內升到 peak，持續 hold 秒，release 秒內淡出。回傳接好的 GainNode。
  private envelope(t: number, peak: number, attack: number, hold: number, release: number): GainNode {
    const g = this.ctx!.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + attack);
    g.gain.setValueAtTime(peak, t + attack + hold);
    g.gain.exponentialRampToValueAtTime(0.0001, t + attack + hold + release);
    g.connect(this.master!);
    return g;
  }

  // noiseThrough：白噪音 → 濾波器 → 包絡，從 t 開始播 dur 秒。
  private noiseThrough(t: number, dur: number, type: BiquadFilterType, freq: number, q: number, env: GainNode): void {
    const src = this.ctx!.createBufferSource(); src.buffer = this.noise; src.loop = true;
    const f = this.ctx!.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q;
    src.connect(f).connect(env); src.start(t); src.stop(t + dur);
  }

  // rumble：地鳴。低通 140 Hz 的噪音加一個 38 Hz 的低音，power 0..1 影響音量與長度。
  rumble(power: number): void {
    const c = this.ensure(); if (!c || this.muted) return;
    const t = c.currentTime, dur = 2.5 + power * 2;
    this.noiseThrough(t, dur + 0.5, 'lowpass', 140, 0.7, this.envelope(t, 0.5 + power * 0.4, 0.15, dur - 1.2, 1.4));
    const o = c.createOscillator(); o.type = 'sine'; o.frequency.value = 38;
    o.connect(this.envelope(t, 0.35, 0.3, dur - 1.4, 1.2)); o.start(t); o.stop(t + dur + 0.2);
  }

  // crashes：房子倒塌的碎裂聲，n 聲錯開在 0.4–2.8 秒之間（最多 8 聲）。
  crashes(n: number): void {
    const c = this.ensure(); if (!c || this.muted) return;
    for (let i = 0; i < Math.min(8, n); i++) {
      const t = c.currentTime + 0.4 + Math.random() * 2.4;
      this.noiseThrough(t, 0.9, 'bandpass', 300 + Math.random() * 500, 0.9, this.envelope(t, 0.45, 0.01, 0.05, 0.7));
    }
  }

  // siren：救護車警笛，660／880 Hz 每 0.45 秒交替，約 4 秒，音量小一點。
  siren(): void {
    const c = this.ensure(); if (!c || this.muted) return;
    const t = c.currentTime, o = c.createOscillator(); o.type = 'triangle';
    for (let k = 0; k < 9; k++) o.frequency.setValueAtTime(k % 2 ? 880 : 660, t + k * 0.45);
    o.connect(this.envelope(t, 0.08, 0.2, 3.2, 0.6)); o.start(t); o.stop(t + 4.2);
  }
}
