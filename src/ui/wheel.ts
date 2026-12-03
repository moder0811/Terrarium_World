// 環狀選單（radial menu）：平常隱藏，玩家叫出來才出現，主畫面保持乾淨。
// 兩種操作：
// 1. 按住 Tab 或 Q：選單出現在畫面中央，滑鼠往哪個方向移就選哪一格，放開按鍵即確定（像動作遊戲的武器輪盤）。
// 2. 點右下角圓鈕（滑鼠或手指）：選單出現，再點一格；點中心或外圍關閉。
// 原理：以選單中心為原點，用 Math.atan2 算出游標的角度，角度除以每格的角度就是格子編號。自學關鍵字：radial menu、pie menu、atan2。

export interface WheelItem { key: string; label: string; icon: string }

export class Wheel {
  private root: HTMLElement;
  private items: WheelItem[];
  private onPick: (key: string) => void;
  private hover = -1;
  private holding = false;          // 用鍵盤按住開啟（放開時確定）
  private cx = 0; private cy = 0;   // 選單中心（螢幕座標）
  private sectors: SVGPathElement[] = [];
  private labels: SVGTextElement[] = [];   // 每一格的文字標籤（setLabel 用來顯示開關狀態）
  private center!: SVGTextElement;

  constructor(root: HTMLElement, items: WheelItem[], onPick: (key: string) => void) {
    this.root = root; this.items = items; this.onPick = onPick;
    this.build();
    window.addEventListener('keydown', e => {
      if ((e.key === 'Tab' || e.key === 'q' || e.key === 'Q') && !e.repeat && !(e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement)) {
        e.preventDefault();
        this.holding = true; this.open(innerWidth / 2, innerHeight / 2);
      }
      if (e.key === 'Escape') this.close();
    });
    window.addEventListener('keyup', e => {
      if (!this.holding || !(e.key === 'Tab' || e.key === 'q' || e.key === 'Q')) return;
      this.holding = false;
      const k = this.hover; this.close();
      if (k >= 0) this.onPick(this.items[k].key);
    });
    window.addEventListener('pointermove', e => { if (!this.root.hidden) this.track(e.clientX, e.clientY); });
    this.root.addEventListener('pointerdown', e => {
      e.stopPropagation();
      // 點擊（滑鼠或手指）直接認點到的那一格扇形；點到文字或空隙才退回用角度判斷
      const hit = this.sectors.indexOf(e.target as SVGPathElement);
      if (hit >= 0) this.hover = hit; else this.track(e.clientX, e.clientY);
      const k = this.hover; this.close();
      if (k >= 0) this.onPick(this.items[k].key);
    });
  }

  get isOpen(): boolean { return !this.root.hidden; }

  // open：在指定位置打開選單（手機上一律放在畫面中央，手指才點得到每一格）。
  open(x: number, y: number): void {
    const r = Math.min(170, innerWidth / 2 - 12, innerHeight / 2 - 12);
    this.cx = Math.max(r, Math.min(innerWidth - r, x)); this.cy = Math.max(r, Math.min(innerHeight - r, y));
    this.root.style.left = `${this.cx}px`; this.root.style.top = `${this.cy}px`;
    this.root.style.setProperty('--r', `${r}px`);
    this.root.hidden = false;
    this.setHover(-1);
  }

  close(): void { this.root.hidden = true; this.setHover(-1); }

  // setLabel：改某一格的文字，例如「仰望（開）」，讓玩家打開選單就看得出這個開關目前的狀態。
  setLabel(key: string, label: string): void {
    const i = this.items.findIndex(it => it.key === key);
    if (i < 0) return;
    this.items[i] = { ...this.items[i], label };
    this.labels[i].textContent = label;
    if (this.hover === i) this.center.textContent = label;
  }

  // track：依游標和中心的距離與角度決定指到哪一格；太靠近中心表示「不選」。
  private track(x: number, y: number): void {
    const dx = x - this.cx, dy = y - this.cy;
    const r = this.root.getBoundingClientRect().width / 2;
    if (Math.hypot(dx, dy) < r * 0.3 || Math.hypot(dx, dy) > r * 1.6) { this.setHover(-1); return; }
    // atan2 的 0 度在右邊；這裡轉成「0 度在正上方、順時針」，第 0 格就在 12 點鐘方向
    const deg = (Math.atan2(dy, dx) * 180 / Math.PI + 90 + 360) % 360;
    const step = 360 / this.items.length;
    this.setHover(Math.floor(((deg + step / 2) % 360) / step));
  }

  private setHover(k: number): void {
    this.hover = k;
    this.sectors.forEach((p, i) => p.classList.toggle('on', i === k));
    this.center.textContent = k >= 0 ? this.items[k].label : '選單';
  }

  // build：用 SVG 畫出每一格扇形（外圈弧 + 內圈弧組成的環形扇區）與圖示文字。
  private build(): void {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '-100 -100 200 200');
    const n = this.items.length, step = (Math.PI * 2) / n, R = 96, r0 = 34, gap = 0.02;
    const pt = (a: number, rad: number) => `${(Math.sin(a) * rad).toFixed(2)} ${(-Math.cos(a) * rad).toFixed(2)}`;
    this.items.forEach((it, i) => {
      const a0 = i * step - step / 2 + gap, a1 = i * step + step / 2 - gap;
      const p = document.createElementNS(NS, 'path');
      p.setAttribute('d', `M ${pt(a0, r0)} L ${pt(a0, R)} A ${R} ${R} 0 0 1 ${pt(a1, R)} L ${pt(a1, r0)} A ${r0} ${r0} 0 0 0 ${pt(a0, r0)} Z`);
      p.setAttribute('class', 'sector');
      svg.append(p); this.sectors.push(p);
      const mid = i * step, [tx, ty] = pt(mid, 66).split(' ').map(Number);
      const icon = document.createElementNS(NS, 'text');
      icon.setAttribute('x', String(tx)); icon.setAttribute('y', String(ty - 4)); icon.setAttribute('class', 'icon');
      icon.textContent = it.icon;
      const label = document.createElementNS(NS, 'text');
      label.setAttribute('x', String(tx)); label.setAttribute('y', String(ty + 12)); label.setAttribute('class', 'label');
      label.textContent = it.label;
      svg.append(icon, label); this.labels.push(label);
    });
    this.center = document.createElementNS(NS, 'text');
    this.center.setAttribute('class', 'center'); this.center.setAttribute('y', '5');
    svg.append(this.center);
    this.root.append(svg);
  }
}
