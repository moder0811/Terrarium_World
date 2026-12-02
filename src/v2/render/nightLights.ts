// 夜裡的窗光（2026-12-02）：每棟房子門面上一團暖黃色光暈，天黑才亮，深夜大多熄燈；地震停電的範圍整片暗掉。
// 比喻：模型城市裡每棟小房子塞一顆小燈泡，晚上從上面看下去，哪一區停電一眼就看得出來。
// 做法：一個 THREE.Points（一次 draw call），每棟一個點；加法混合（additive blending）下顏色設成黑色就等於不亮，
// 所以「關燈」只要改那個點的頂點顏色，不用增刪幾何。自學關鍵字：additive blending、vertex colors、THREE.Points。
import * as THREE from 'three';
import { CELL_M } from '../sim/consts.ts';
import type { Quake } from '../sim/disaster.ts';
import type { TaipeiMap } from '../sim/mapgen.ts';
import { Face, Use, type Town } from '../sim/town.ts';
import { siteMatrix } from './town.ts';

const WARM = new THREE.Color('#ffc979');

export class NightLights {
  points: THREE.Points;
  private sites: number[] = [];          // 第 k 個點是哪棟建築
  private cells: [number, number][] = []; // 每個點的格子座標（判斷在不在停電範圍）
  private col: Float32Array;
  private mat: THREE.PointsMaterial;
  private key = '';

  constructor(map: TaipeiMap, town: Town, glow: THREE.Texture) {
    const pos: number[] = [];
    town.sites.forEach((s, i) => {
      if (s.use === Use.Field || s.use === Use.Landmark) return;
      const c = new THREE.Vector3().setFromMatrixPosition(siteMatrix(map, s));
      const dirs: Record<number, [number, number]> = { [Face.S]: [0, 1], [Face.N]: [0, -1], [Face.E]: [1, 0], [Face.W]: [-1, 0] };
      const [fx, fz] = dirs[s.face], depth = (s.face === Face.E || s.face === Face.W ? s.w : s.d) * CELL_M;
      pos.push(c.x + fx * (depth / 2 + 0.3), c.y + 2.2, c.z + fz * (depth / 2 + 0.3));   // 一樓窗戶的高度、門面外一點
      this.sites.push(i); this.cells.push([s.x + s.w / 2, s.y + s.d / 2]);
    });
    this.col = new Float32Array(this.sites.length * 3);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(this.col, 3));
    this.mat = new THREE.PointsMaterial({ map: glow, size: 6, vertexColors: true, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending });
    this.points = new THREE.Points(geo, this.mat);
    this.points.frustumCulled = false;
  }

  // update：hour 是遊戲鐘點；tick 是模擬時間；quakes 是最近幾次地震。燈的開關只在「鐘點或停電狀態」改變時重算。
  update(hour: number, tick: number, quakes: Quake[], ruined: (site: number) => boolean): void {
    // 天黑程度：18 點到 19 點漸亮、5 點到 6 點漸暗
    const dark = hour >= 19 || hour < 5 ? 1 : hour >= 18 ? hour - 18 : hour < 6 ? 6 - hour : 0;
    this.mat.opacity = dark * 0.9;
    this.points.visible = dark > 0;
    if (!dark) return;
    const outs = quakes.filter(q => q.outR && tick >= q.tick && tick < q.outUntil);
    const hb = Math.floor(hour);
    const key = hb + '|' + outs.map(q => q.id).join(',') + '|' + quakes.map(q => q.stage).join('');
    if (key === this.key) return;
    this.key = key;
    // 深夜（23 點到 5 點）只剩約兩成的窗戶亮著；哪幾戶亮由建築編號雜湊決定，同一小時內不會閃
    const late = hb >= 23 || hb < 5;
    for (let k = 0; k < this.sites.length; k++) {
      const i = this.sites[k], [x, y] = this.cells[k];
      let on = !ruined(i) && (!late || ((i * 2654435761) >>> 0) % 100 < 20 + (hb === 23 ? 20 : 0));
      if (on) for (const q of outs) { const dx = x - q.x, dy = y - q.y; if (dx * dx + dy * dy < q.outR * q.outR) { on = false; break; } }
      const c = on ? WARM : null;
      this.col[k * 3] = c ? c.r : 0; this.col[k * 3 + 1] = c ? c.g : 0; this.col[k * 3 + 2] = c ? c.b : 0;
    }
    (this.points.geometry.getAttribute('color') as THREE.BufferAttribute).needsUpdate = true;
  }
}
