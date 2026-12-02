// 街廓與地塊（T1 第 5 項）：在城區裡沿道路切出地塊、放戰後的佔位建築，再挑出住家、店家、學校與田地。
// 和地圖一樣每局固定，不吃種子（台北的街道不會因為換種子就重排）；居民住哪一戶才由種子決定。
import { hash2 } from '../../sim/rng.ts';
import { CELLS, Land, MAP_H, MAP_W } from './consts.ts';
import { DISTRICTS, LANDMARKS } from './layout.ts';
import type { TaipeiMap } from './mapgen.ts';
import { componentOfCell, type RoadGraph } from './roads.ts';

// 建築用途：住家、店家（市場、柑仔店）、工坊、學校、田地（沒有房子，只是一塊工作地點）
export const Use = { House: 0, Shop: 1, Workshop: 2, School: 3, Field: 4, Landmark: 5 } as const;
export type UseId = (typeof Use)[keyof typeof Use];
export const USE_NAMES = ['住家', '店家', '工坊', '學校', '田', '地標'] as const;

export interface Site {
  x: number; y: number;   // 左上角格子
  w: number; d: number;   // 佔地（格）
  floors: number;         // 樓層數（田是 0）
  use: UseId;
  district: number;       // DISTRICTS 索引；城區外的田是最近的城區
  door: number;           // 門口接到的道路中心線格子
  face: Face;             // 正面朝哪個方向（畫面用：門、騎樓、招牌都在正面）
  row: boolean;           // 是不是街屋列裡的一間（1 × 3 格、左右緊貼）
  era0: number;           // 第幾個年代才蓋（0 = 1945 開局就有；1–4 是聚落往外長的地塊，T2）
  lm?: number;            // 地標編號（LANDMARKS 的索引，T3）；一般建築沒有
}

// 方位：S 朝南（格子 y 增加的方向）、N 朝北、E 朝東（x 增加）、W 朝西
export const Face = { S: 0, N: 1, E: 2, W: 3 } as const;
export type Face = (typeof Face)[keyof typeof Face];

export interface Town { sites: Site[] }

const TOWN_SEED = 7;

// slopeOk：這一格和右邊、下面的高低差都在 2.5 公尺內（太陡的地方不蓋房子）。
// [舊代碼備查 2026-12-01] 原本 1.2 公尺：V2.2 地圖縮小後山坡變陡，草山、天母幾乎蓋不了房子；山城的房子本來就沿坡蓋，地基會埋進高的那一側。
function slopeOk(map: TaipeiMap, x: number, y: number): boolean {
  const i = y * MAP_W + x, h = map.h[i];
  return Math.abs(map.h[i + 1] - h) < 2500 && Math.abs(map.h[i + MAP_W] - h) < 2500;
}

// findDoor：從 (cx, cy) 往外找最近的主連通區塊中心線格子，最遠找 r 格；找不到回傳 -1。
// 距離相同時取格子編號小的，結果固定。
export function findDoor(map: TaipeiMap, g: RoadGraph, cx: number, cy: number, r: number): number {
  let best = -1, bd = Infinity;
  for (let y = Math.max(0, cy - r); y <= Math.min(MAP_H - 1, cy + r); y++) for (let x = Math.max(0, cx - r); x <= Math.min(MAP_W - 1, cx + r); x++) {
    const i = y * MAP_W + x;
    if (!map.roadC[i]) continue;
    const d = (x - cx) * (x - cx) + (y - cy) * (y - cy);
    if (d < bd && componentOfCell(g, i) === g.mainComp) { bd = d; best = i; }
  }
  return best;
}

// buildTown：切地塊、放建築（會把建築佔的格子改成 Land.Building），再分配用途。
export function buildTown(map: TaipeiMap, g: RoadGraph): Town {
  const sites: Site[] = [];
  const taken = new Uint8Array(CELLS);
  const growth: Site[] = [];   // 之後年代才蓋的地塊
  // 地標（T3）：先保留格子，切地塊時不會蓋民房；廟與 101 的地面標成建築，台大校園是草地（公園色）
  for (const lm of LANDMARKS) {
    const [x0, y0, x1, y1] = lm.rect;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const i = y * MAP_W + x;
      taken[i] = 1;
      if (map.land[i] === Land.Road || map.land[i] === Land.Sea || map.land[i] === Land.Beach || map.land[i] === Land.River) continue;
      if (lm.key === 'temple' || lm.key === 'tower101') map.land[i] = Land.Building;
      else if (lm.key === 'ntu') map.land[i] = Land.Park;
      else if (lm.key === 'ranch') map.land[i] = Land.Grass;   // 牧場是草地（原本是山腳的稻田）
    }
  }

  const isRoad = (x: number, y: number) => x >= 0 && x < MAP_W && y >= 0 && y < MAP_H && map.land[y * MAP_W + x] === Land.Road;
  DISTRICTS.forEach((ds, d) => {
    const xs = ds.poly.map(p => p[0]), ys = ds.poly.map(p => p[1]);
    // 街屋列（row）：地塊 1 格寬 × 3 格深（4 × 12 公尺，接近紅磚街屋樣品的 4.6 × 11 公尺），左右緊貼不留縫；
    // 一般地塊：L × L，3 格以上的地塊之間留 1 格巷弄
    const W = ds.row ? 1 : ds.lot, D = ds.row ? 3 : ds.lot;
    const gapX = ds.row ? 0 : ds.lot >= 3 ? 1 : 0, gapY = ds.row ? 0 : gapX;
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    const before = sites.length;
    const cand: Site[] = [];   // 這個聚落所有合格的地塊（還沒決定蓋不蓋）
    for (let ly = y0; ly + D <= y1; ly += D + gapY) for (let lx = x0; lx + W <= x1; lx += W + gapX) {
      // 地塊的每一格都要是這個城區的空地、坡度平緩、還沒被佔
      let ok = true;
      for (let y = ly; y < ly + D && ok; y++) for (let x = lx; x < lx + W && ok; x++) {
        const i = y * MAP_W + x;
        ok = map.district[i] === d && map.land[i] === Land.Urban && !taken[i] && slopeOk(map, x, y);
      }
      if (!ok) continue;
      let face: Face;
      if (ds.row) {
        // 街屋只朝南北向的街開門：正前方（北邊或南邊）2 格內要是道路，不然這塊不蓋
        if (isRoad(lx, ly - 1) || isRoad(lx, ly - 2)) face = Face.N;
        else if (isRoad(lx, ly + D) || isRoad(lx, ly + D + 1)) face = Face.S;
        else continue;
      } else {
        // 臨街：地塊外圍 2 格內要有道路，戰後的房子都沿街蓋，街廓中間留給菜園和空地
        let front = false;
        for (let y = ly - 2; y < ly + D + 2 && !front; y++) for (let x = lx - 2; x < lx + W + 2 && !front; x++) front = isRoad(x, y);
        if (!front) continue;
        face = Face.S;   // 先暫定，找到門口後依門口方向改
      }
      if (hash2(lx, ly, TOWN_SEED) % 100 >= ds.density) continue;
      const door = findDoor(map, g, lx + (W >> 1), ly + (D >> 1), 8);
      if (door < 0) continue;
      if (!ds.row) {
        // 門口在哪個方向，房子就朝哪個方向（比較水平與垂直位移哪個大）
        const dx = door % MAP_W - (lx + W / 2), dy = ((door / MAP_W) | 0) - (ly + D / 2);
        face = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? Face.E : Face.W) : (dy > 0 ? Face.S : Face.N);
      }
      const [f0, f1] = ds.floors;
      cand.push({ x: lx, y: ly, w: W, d: D, floors: f0 + hash2(lx, ly, TOWN_SEED + 1) % (f1 - f0 + 1), use: Use.House, district: d, door, face, row: !!ds.row, era0: 0 });
    }
    // 聚落（SPEC 第 3.5 節）：離聚落中心近的地塊先蓋，最多 cap 棟，房子會集中成一團，外圍留給田和空地。
    // [舊代碼備查 2026-12-01] 原本每個合格地塊都直接蓋（sites.push），大安一區就上千棟；V2.2 改成微縮世界，房子要少而集中。
    const ccx = (x0 + x1) / 2, ccy = (y0 + y1) / 2;
    const dist = (s: Site) => (s.x - ccx) * (s.x - ccx) + (s.y - ccy) * (s.y - ccy);
    cand.sort((p, q) => dist(p) - dist(q) || p.y - q.y || p.x - q.x);
    for (const s of cand.slice(0, ds.cap)) {
      sites.push(s);
      for (let y = s.y; y < s.y + s.d; y++) for (let x = s.x; x < s.x + s.w; x++) { const i = y * MAP_W + x; taken[i] = 1; map.land[i] = Land.Building; }
    }
    // 往外長的地塊（T2，SPEC 第 3.5 節）：排在 cap 之後的候選地塊，每個年代多開放約 cap 的 25%，
    // 到「現在」最多長到 2 倍。先收在 growth，田地之後才接到 sites 尾端，開局那些建築的編號不會變。
    const per = Math.max(1, Math.ceil(ds.cap * 0.25));
    cand.slice(ds.cap, ds.cap * 2).forEach((s, k) => {
      s.era0 = 1 + Math.min(3, Math.floor(k / per));
      const hv = hash2(s.x, s.y, TOWN_SEED + 2) % 100;
      s.use = hv < 20 ? Use.Shop : Use.House;
      growth.push(s);
    });
    // 用途：離城區中心最近的一棟是學校；臨主幹道的每 6 棟有 1 棟店家；其餘每 15 棟有 1 間工坊
    const mine = sites.slice(before);
    if (!mine.length) return;
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    let school = mine[0], sd = Infinity;
    for (const s of mine) { const dd = (s.x - cx) * (s.x - cx) + (s.y - cy) * (s.y - cy); if (dd < sd) { sd = dd; school = s; } }
    school.use = Use.School;
    mine.forEach((s, k) => {
      if (s.use !== Use.House) return;
      const hv = hash2(s.x, s.y, TOWN_SEED + 2) % 100;
      if (hv < 16) s.use = Use.Shop;
      else if (hv < 16 + 7 || k % 15 === 7) s.use = Use.Workshop;
    });
  });

  // 街廓深處（離房子、道路都超過 2 格）在 1945 年還是菜園與稻田，不是一整片泥土地。
  // 先算每格離「房子或道路」的距離是否 ≤ 2（用 5×5 視窗），再把城區裡的其餘空地改成田或草地。
  const near = new Uint8Array(CELLS);
  for (let y = 0; y < MAP_H; y++) for (let x = 0; x < MAP_W; x++) {
    const l = map.land[y * MAP_W + x];
    if (l !== Land.Building && l !== Land.Road) continue;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      const xx = x + dx, yy = y + dy;
      if (xx >= 0 && xx < MAP_W && yy >= 0 && yy < MAP_H) near[yy * MAP_W + xx] = 1;
    }
  }
  for (let i = 0; i < CELLS; i++) {
    if (map.land[i] !== Land.Urban || near[i]) continue;
    map.land[i] = hash2(i % MAP_W >> 3, (i / MAP_W) >> 3, TOWN_SEED + 3) % 100 < 70 ? Land.Farm : Land.Grass;   // 8×8 格一塊，七成是田
  }

  // 田地：城區外的稻田與竹子湖海芋田，每 10 格取樣一塊、6 格內要有道路，當作農夫的工作地點
  for (let y = 5; y < MAP_H - 5; y += 10) for (let x = 5; x < MAP_W - 5; x += 10) {
    const i = y * MAP_W + x;
    if (map.land[i] !== Land.Farm) continue;
    const door = findDoor(map, g, x, y, 6);
    if (door < 0) continue;
    let dn = 0, best = Infinity;
    DISTRICTS.forEach((ds, d) => {
      const cx = ds.poly.reduce((s, p) => s + p[0], 0) / ds.poly.length, cy = ds.poly.reduce((s, p) => s + p[1], 0) / ds.poly.length;
      const dd = (x - cx) * (x - cx) + (y - cy) * (y - cy); if (dd < best) { best = dd; dn = d; }
    });
    sites.push({ x, y, w: 1, d: 1, floors: 0, use: Use.Field, district: dn, door, face: Face.S, row: false, era0: 0 });
  }
  // 地標排在最後（開局建築、之後年代的地塊的編號都不變）
  const marks: Site[] = LANDMARKS.map((lm, k) => {
    const [x0, y0, x1, y1] = lm.rect;
    const door = findDoor(map, g, (x0 + x1) >> 1, (y0 + y1) >> 1, 14);
    let dn = 0, best = Infinity;
    DISTRICTS.forEach((ds, d) => {
      const cx = ds.poly.reduce((s, p) => s + p[0], 0) / ds.poly.length, cy = ds.poly.reduce((s, p) => s + p[1], 0) / ds.poly.length;
      const dd = (x0 - cx) * (x0 - cx) + (y0 - cy) * (y0 - cy); if (dd < best) { best = dd; dn = d; }
    });
    return { x: x0, y: y0, w: x1 - x0, d: y1 - y0, floors: 0, use: Use.Landmark, district: dn, door, face: Face.S, row: false, era0: 0, lm: k };
  });
  return { sites: sites.concat(growth, marks) };
}

// siteCenter：建築中心所在的格子（居民在家、上班時站的位置）。
export function siteCenter(s: Site): number {
  return (s.y + (s.d >> 1)) * MAP_W + s.x + (s.w >> 1);
}
