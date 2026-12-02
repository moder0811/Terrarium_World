// 年代與依序改建（T2，SPEC 第 4 節）：年份照日曆走，換年代後舊房子一間一間拆掉重蓋，聚落也依年代往外長。
// 比喻：都市更新不是一夜之間整條街換掉，而是今天這間搭鷹架、下週那間搭鷹架，十幾年下來整區才換一輪。
// 每個遊戲日結算一次（不逐 tick），2048× 快轉 81 年也不會拖慢模擬。全部只用整數與雜湊，維持確定性。
import { hash2 } from '../../sim/rng.ts';
import { START_YEAR, TICKS_PER_DAY, TICKS_PER_YEAR } from './consts.ts';
import { DISTRICTS, PARK_RECT, PARK_YEAR } from './layout.ts';
import { inPoly } from './mapgen.ts';
import { Use, type Site } from './town.ts';
import type { Static, World } from './world.ts';

// 五個年代（SPEC 第 4 節）。from 是起始年份。
export const ERAS = [
  { name: '戰後', from: 1945 }, { name: '起飛', from: 1960 }, { name: '繁華', from: 1980 },
  { name: '捷運', from: 1996 }, { name: '現在', from: 2010 },
] as const;

export const RENOV_DAYS = 6;        // 一間房子搭鷹架改建要幾天
export const RENOV_PER_DAY = 2;     // 每天最多幾間同時開工（215 間約 4.5 年換完一輪，在一個年代 14–20 年內）
export const STYLE_NONE = -1;       // 還沒蓋（之後年代才開放的地塊）
export const STYLE_GONE = -2;       // 拆掉了（眷村變公園）

// yearOf：tick → 西元年。
export function yearOf(tick: number): number { return START_YEAR + Math.floor(tick / TICKS_PER_YEAR); }

// eraOfYear：西元年 → 年代編號（0 戰後 … 4 現在）。
export function eraOfYear(year: number): number {
  let e = 0;
  for (let k = 0; k < ERAS.length; k++) if (year >= ERAS[k].from) e = k;
  return e;
}

// floorsFor：某個年代蓋的房子有幾層。街屋列（士林）長得慢；山上與海邊的聚落最多 3 層；學校 3–4 層；工坊 1–2 層。
// 層數用地塊座標的雜湊決定，同一塊地每次算都一樣。
export function floorsFor(era: number, s: Site): number {
  const h = hash2(s.x, s.y, 61);
  if (era === 0) return s.floors;
  if (s.use === Use.Workshop) return 1 + h % 2;
  if (s.use === Use.School) return 3 + h % 2;
  const rural = ['caoshan', 'tianmu', 'village'].includes(DISTRICTS[s.district].key);
  let f = s.row ? [2, 3, 4, 4, 5][era] : [2, 2 + h % 2, 4 + h % 2, 5 + h % 4, 6 + h % 7][era];
  if (rural) f = Math.min(f, 3);
  return f;
}

// cityInit：開局的每棟建築狀態（樣式、層數、改建完工時間）。
export function cityInit(st: Static): { style: number[]; floors: number[]; renov: number[] } {
  const sites = st.town.sites;
  return { style: sites.map(s => (s.era0 === 0 ? 0 : STYLE_NONE)), floors: sites.map(s => s.floors), renov: sites.map(() => 0) };
}

// 開工順序：依地塊編號的雜湊排一次（每局一樣），每天從頭找還沒輪到的。田地不是建築，不改建。
let ORDER: number[] | null = null;
function order(st: Static): number[] {
  if (!ORDER) ORDER = st.town.sites.map((_, i) => i).filter(i => st.town.sites[i].use !== Use.Field && st.town.sites[i].use !== Use.Landmark)
    .sort((a, b) => hash2(a, 0, 51) % 1000 - hash2(b, 0, 51) % 1000 || a - b);
  return ORDER;
}

// cityDay：每個遊戲日開頭結算一次：換年代、完工、拆眷村、開工。回傳這天有沒有任何建築狀態改變。
export function cityDay(st: Static, w: World): boolean {
  const sites = st.town.sites, year = yearOf(w.tick), era = eraOfYear(year);
  let changed = false;
  w.era = era;
  // 1. 完工：鷹架拆掉，換成當下年代的樣式與層數
  for (let i = 0; i < sites.length; i++) {
    if (sites[i].use === Use.Landmark) continue;   // 地標不參加改建（有自己的年份，見 LANDMARKS）
    // T6：震倒的房子（ruin = 2）重建完工時一併清掉損毀標記，換成當下年代的樣式（重建紅利）
    // [舊代碼備查 2026-12-02] 原本只換樣式、層數、清鷹架：if (w.renov[i] && w.renov[i] <= w.tick) { w.style[i] = era; w.floors[i] = floorsFor(era, sites[i]); w.renov[i] = 0; changed = true; }
    if (w.renov[i] && w.renov[i] <= w.tick) { w.style[i] = era; w.floors[i] = floorsFor(era, sites[i]); w.renov[i] = 0; w.ruin[i] = 0; changed = true; }
  }
  // 2. 眷村變公園（1994）：矩形裡的房子拆除，住在裡面的人搬到大安最近的一間還在的住家
  if (year >= PARK_YEAR && !w.parkDone) {
    w.parkDone = true; changed = true;
    const gone = new Set<number>();
    sites.forEach((s, i) => { if (s.use !== Use.Field && s.use !== Use.Landmark && w.style[i] !== STYLE_NONE && inPoly(s.x, s.y, PARK_RECT)) { w.style[i] = STYLE_GONE; w.renov[i] = 0; gone.add(i); } });
    for (const p of w.people) {
      if (!gone.has(p.home)) continue;
      const h = sites[p.home];
      let best = -1, bd = Infinity;
      sites.forEach((s, i) => {
        if (s.use !== Use.House || w.style[i] < 0 || gone.has(i) || s.district !== h.district) return;
        const d = (s.x - h.x) * (s.x - h.x) + (s.y - h.y) * (s.y - h.y);
        if (d < bd) { bd = d; best = i; }
      });
      if (best >= 0) p.home = best;
    }
  }
  // 3. 開工：先蓋這個年代開放的新地塊，再改建還是舊樣式的房子；每天最多 RENOV_PER_DAY 間
  let budget = RENOV_PER_DAY;
  for (const pass of [0, 1]) for (const i of order(st)) {
    if (!budget) break;
    if (w.renov[i]) continue;
    const s = sites[i], st0 = w.style[i];
    const want = pass === 0 ? st0 === STYLE_NONE && s.era0 <= era : st0 >= 0 && st0 < era;
    if (!want) continue;
    w.renov[i] = w.tick + RENOV_DAYS * TICKS_PER_DAY; budget--; changed = true;
  }
  if (changed) w.siteVer++;
  return changed;
}
