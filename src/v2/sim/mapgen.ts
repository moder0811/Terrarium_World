// 地圖產生器：把 layout.ts 的手寫底稿變成整張 MAP_W × MAP_H（V2.4 是 128 × 128）的格子資料（高度、地表種類、水面、道路中心線、所屬城區）。
// 地圖每一局都一樣（台北不會因為換種子就換形狀），所以不吃種子；主執行緒與 Worker 各算一次，結果必定相同。
// 確定性：只用 + − × ÷ 與整數雜湊，不用 Math.sin、Math.exp（見 consts.ts 開頭）。
import { hash2 } from '../../sim/rng.ts';
import { CELLS, Land, MAP_H, MAP_W } from './consts.ts';
import {
  BEACH_W, CANAL_COVER_YEAR, CANAL_LIUGONG, COAST, DISTRICTS, HILLS, PARK_RECT, PARK_YEAR, PLAIN_M, RIVER_CUT_YEAR,
  RIVER_KEELUNG_1945, RIVER_KEELUNG_1991, ROADS, SEA_DEPTH_M, SHORE_RAMP, WATERWAYS_1945, ZONES,
  type Pt, type Waterway,
} from './layout.ts';

export const NO_WATER = -1_000_000_000;   // 水面高度的「沒有水」標記

export interface TaipeiMap {
  h: Int32Array;        // 地面高度（毫米）
  land: Uint8Array;     // 地表種類（Land）
  water: Int32Array;    // 水面高度（毫米），沒有水是 NO_WATER
  roadC: Uint8Array;    // 1 = 道路中心線（路網圖由它追出來）
  district: Int8Array;  // 所屬城區（DISTRICTS 的索引），-1 表示不在城區
}

const NOISE_SEED = 1945;                  // 地形雜訊固定種子：地圖不隨遊戲種子改變

// smooth：平滑階梯函數 3t² − 2t³，0..1 之間慢進慢出，用來讓插值和過渡不出現折角。自學關鍵字：smoothstep。
function smooth(t: number): number { return t * t * (3 - 2 * t); }

// valueNoise：數值雜訊（value noise），回傳 −1..1。
// 原理：每 s 格放一個隨機值（用整數雜湊算，不耗亂數流），中間用平滑雙線性插值，得到連續起伏。自學關鍵字：value noise、bilinear interpolation。
export function valueNoise(x: number, y: number, s: number, seed: number): number {
  const gx = Math.floor(x / s), gy = Math.floor(y / s);
  const u = smooth((x - gx * s) / s), v = smooth((y - gy * s) / s);
  const c = (i: number, j: number) => hash2(gx + i, gy + j, seed) / 511.5 - 1;
  const a = c(0, 0) + (c(1, 0) - c(0, 0)) * u;
  const b = c(0, 1) + (c(1, 1) - c(0, 1)) * u;
  return a + (b - a) * v;
}

// fbm：三層不同尺度的雜訊疊加（大起伏 + 中起伏 + 小紋理），回傳約 −1..1。自學關鍵字：fractal Brownian motion。
function fbm(x: number, y: number): number {
  return valueNoise(x, y, 40, NOISE_SEED) * 0.6 + valueNoise(x, y, 13, NOISE_SEED + 1) * 0.3 + valueNoise(x, y, 5, NOISE_SEED + 2) * 0.1;
}

// coastY：海岸線在 x 這一欄的 y 值（線性內插）。y 小於它就是海。
export function coastY(x: number): number {
  for (let i = 1; i < COAST.length; i++) {
    const [x0, y0] = COAST[i - 1], [x1, y1] = COAST[i];
    if (x <= x1) return y0 + (y1 - y0) * (x - x0) / (x1 - x0);
  }
  return COAST[COAST.length - 1][1];
}

// inPoly：點是否在凸多邊形內（每條邊的外積同號）。自學關鍵字：point in convex polygon、cross product。
export function inPoly(x: number, y: number, poly: readonly Pt[]): boolean {
  let sign = 0;
  for (let i = 0; i < poly.length; i++) {
    const [ax, ay] = poly[i], [bx, by] = poly[(i + 1) % poly.length];
    const cr = (bx - ax) * (y - ay) - (by - ay) * (x - ax);
    if (cr !== 0) { const s = cr > 0 ? 1 : -1; if (sign && s !== sign) return false; sign = s; }
  }
  return true;
}

// segDist2：點到線段的距離平方（格²）。
function segDist2(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
  let t = l2 ? ((px - ax) * dx + (py - ay) * dy) / l2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const ex = px - (ax + t * dx), ey = py - (ay + t * dy);
  return ex * ex + ey * ey;
}

// forBand：對折線周圍 r 格內的每一格呼叫 fn（每格只呼叫一次）。道路寬度與河道寬度都用它畫。
export function forBand(pts: readonly Pt[], r: number, fn: (i: number) => void): void {
  const done = new Set<number>();
  for (let k = 1; k < pts.length; k++) {
    const [ax, ay] = pts[k - 1], [bx, by] = pts[k];
    const x0 = Math.max(0, Math.floor(Math.min(ax, bx) - r)), x1 = Math.min(MAP_W - 1, Math.ceil(Math.max(ax, bx) + r));
    const y0 = Math.max(0, Math.floor(Math.min(ay, by) - r)), y1 = Math.min(MAP_H - 1, Math.ceil(Math.max(ay, by) + r));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const i = y * MAP_W + x;
      if (!done.has(i) && segDist2(x, y, ax, ay, bx, by) <= r * r) { done.add(i); fn(i); }
    }
  }
}

// line4：四連通直線（每一步只走上下左右），把折線的中心線畫到格子上。
// 為什麼要四連通：八連通（斜走）的線，兩條斜線交叉時可能「穿過去」卻沒有共用任何一格，路網就斷了。
// 原理是 Bresenham 直線演算法的變體：每步比較 x、y 方向累積的誤差，誤差大的那個方向先走。自學關鍵字：supercover line、4-connected Bresenham。
function line4(ax: number, ay: number, bx: number, by: number, fn: (x: number, y: number) => void): void {
  let x = Math.round(ax), y = Math.round(ay);
  const tx = Math.round(bx), ty = Math.round(by);
  const dx = Math.abs(tx - x), dy = Math.abs(ty - y), sx = tx > x ? 1 : -1, sy = ty > y ? 1 : -1;
  let ex = 0, ey = 0;  // 已走的 x、y 步數
  fn(x, y);
  while (x !== tx || y !== ty) {
    // 比較 (ex+1)/dx 與 (ey+1)/dy（交叉相乘避免除法）：落後比較多的方向先走
    if (y === ty || (x !== tx && (ex + 1) * dy <= (ey + 1) * dx)) { x += sx; ex++; } else { y += sy; ey++; }
    fn(x, y);
  }
}

// 海拔超過幾公尺是森林（以下是草地）
const FOREST_M = 30;

// generateMap：產生整張地圖。約 40 萬格，每格算十幾個山頭，總共幾千萬次加減乘除，約 0.1–0.3 秒。
export function generateMap(waterways: Waterway[] = WATERWAYS_1945): TaipeiMap {
  const h = new Int32Array(CELLS), land = new Uint8Array(CELLS), water = new Int32Array(CELLS).fill(NO_WATER);
  const roadC = new Uint8Array(CELLS), district = new Int8Array(CELLS).fill(-1);

  // 1. 地形：平地 + 山頭 + 雜訊，再用海岸線收邊
  for (let y = 0; y < MAP_H; y++) for (let x = 0; x < MAP_W; x++) {
    const i = y * MAP_W + x;
    let relief = 0;  // 山頭疊起來的高度（公尺）
    for (const hl of HILLS) {
      const dx = x - hl.x, dy = y - hl.y, t2 = (dx * dx + dy * dy) / (hl.r * hl.r);
      if (t2 < 1) relief += hl.h * (hl.shape === 'peak' ? (1 - t2) * (1 - t2) : 1 - t2);
    }
    // 雜訊幅度隨山勢加大：平地只有 ±0.6 公尺的緩坡，山上有 ±(2 + 15%) 的稜線起伏
    let m = PLAIN_M + relief + fbm(x, y) * (0.6 + relief * 0.15);
    const dc = y - coastY(x);   // 離海岸線幾格（正數是陸地）
    if (dc < 0) { m = -Math.min(SEA_DEPTH_M, 0.5 - dc * 0.4); land[i] = Land.Sea; }
    else if (dc < BEACH_W) { m = 0.3 + dc * 0.25; land[i] = Land.Beach; }
    else {
      // [舊代碼備查 2026-12-02] 原本寫死 40 格：模型台上海和火山只隔十幾格，40 格會把山腳整片壓平
      const r = Math.min(1, (dc - BEACH_W) / SHORE_RAMP);
      m = 1.8 + (m - 1.8) * smooth(r);   // 沙灘往內陸 SHORE_RAMP 格內慢慢爬升到原本的地形
      // [舊代碼備查 2026-12-02] 原本 m > 70 才是森林；山縮小一半後最高只剩 65 公尺左右，門檻跟著降到 30 公尺，山上才有樹林
      land[i] = m > FOREST_M ? Land.Forest : Land.Grass;
    }
    h[i] = Math.round(m * 1000);
  }

  // 2. 地表特區（竹子湖、擎天崗、小油坑）
  const zoneLand = { farm: Land.Farm, grass: Land.Grass, rock: Land.Rock } as const;
  for (const z of ZONES) forBand([[z.x, z.y], [z.x, z.y]], z.r, i => { if (land[i] !== Land.Sea) land[i] = zoneLand[z.land]; });

  // 3. 城區：多邊形內的陸地標成城區；城區外的平地是 1945 年的稻田
  // 山上的城區（草山）整地成緩坡台地：起伏壓到原本的 25%，離多邊形邊緣 10 格內慢慢接回原地形，不會出現斷崖
  const level = DISTRICTS.map(ds => {
    const cx = Math.round(ds.poly.reduce((s, p) => s + p[0], 0) / ds.poly.length), cy = Math.round(ds.poly.reduce((s, p) => s + p[1], 0) / ds.poly.length);
    return h[cy * MAP_W + cx];
  });
  for (let y = 0; y < MAP_H; y++) for (let x = 0; x < MAP_W; x++) {
    const i = y * MAP_W + x;
    if (land[i] === Land.Sea || land[i] === Land.Beach) continue;
    const d = DISTRICTS.findIndex(ds => inPoly(x, y, ds.poly));
    if (d >= 0) {
      district[i] = d; land[i] = Land.Urban;
      const poly = DISTRICTS[d].poly;
      let e2 = Infinity;   // 到多邊形邊緣的距離平方
      for (let k = 0; k < poly.length; k++) { const [ax, ay] = poly[k], [bx, by] = poly[(k + 1) % poly.length]; e2 = Math.min(e2, segDist2(x, y, ax, ay, bx, by)); }
      // [舊代碼備查 2026-12-01] 原本離邊緣 10 格才完全整地：V2.2 聚落變小（草山只有 34 × 20 格），中間幾乎沒有平地、一棟都蓋不了，改成 5 格
      // [舊代碼備查 2026-12-02] 原本 smooth(Math.min(1, Math.sqrt(e2) / 5)) * 0.9：V2.4 漁村、草山只有 8–12 格高，
      //   離邊緣 5 格才整平的話，聚落裡幾乎每格都還是斜坡（漁村 153 格有 128 格太陡）。改成 3 格內接回原地形、整平 95%。
      const f = smooth(Math.min(1, Math.sqrt(e2) / 3)) * 0.95;   // 0 = 保留原地形，0.95 = 壓掉 95% 起伏
      h[i] = Math.round(h[i] + (level[d] - h[i]) * f);
    }
    else if (land[i] === Land.Grass && h[i] < 20000 && valueNoise(x, y, 18, NOISE_SEED + 7) > -0.2) land[i] = Land.Farm;
  }

  // 4. 水道：河岸墊高到至少水面上 1.5 公尺，河道挖下去，水面高度固定（平地上的河，水面不會忽高忽低）
  for (const ww of waterways) {
    const level = Math.round((PLAIN_M - ww.drop) * 1000);
    forBand(ww.pts, ww.w / 2 + 4, i => { if (h[i] < level + 1500) h[i] = level + 1500; });
    forBand(ww.pts, ww.w / 2, i => {
      if (land[i] === Land.Sea) return;
      water[i] = level; h[i] = level - ww.depth * 1000; land[i] = Land.River; district[i] = -1;
    });
  }

  // 5. 道路：先畫寬度（地表改成道路；跨過河的部分是橋，拿掉水面、路面墊到河岸高度），再畫中心線
  const bridgeH = Math.round(PLAIN_M * 1000);
  const paint = (i: number) => {
    if (land[i] === Land.Sea) return;
    if (water[i] !== NO_WATER) { water[i] = NO_WATER; h[i] = bridgeH; }
    land[i] = Land.Road;
  };
  for (const rd of ROADS) forBand(rd.pts, rd.w / 2, paint);
  for (const rd of ROADS) for (let k = 1; k < rd.pts.length; k++) {
    const [ax, ay] = rd.pts[k - 1], [bx, by] = rd.pts[k];
    line4(ax, ay, bx, by, (x, y) => { const i = y * MAP_W + x; if (land[i] === Land.Road) roadC[i] = 1; });
  }

  // 6. 城區小巷：棋盤狀，寬 2 格。離主幹道太近（4 格內平行）的那條小巷整條不鋪，避免兩條路黏在一起
  DISTRICTS.forEach((ds) => {
    if (!ds.grid) return;
    const xs = ds.poly.map(p => p[0]), ys = ds.poly.map(p => p[1]);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    const off = (ds.grid / 2) | 0;
    // nearRoad：這條小巷附近是否已有平行的中心線（抽查整條線，超過三成格子的旁邊有中心線就算）
    const nearRoad = (vertical: boolean, c: number) => {
      let hit = 0, n = 0;
      for (let t = vertical ? y0 : x0; t <= (vertical ? y1 : x1); t++) {
        n++;
        for (let k = -4; k <= 4; k++) {
          const x = vertical ? c + k : t, y = vertical ? t : c + k;
          if (x >= 0 && x < MAP_W && y >= 0 && y < MAP_H && roadC[y * MAP_W + x]) { hit++; break; }
        }
      }
      return hit * 10 > n * 3;
    };
    const lay = (x: number, y: number, cx: number, cy: number) => {
      const i = y * MAP_W + x;
      // 用多邊形判斷而不是 district：瑠公圳那幾格的 district 是 −1，舊寫法會讓小巷在圳邊斷掉、圳的另一邊變成孤島。
      // 現在小巷直接跨過圳（paint 會把那格變成小橋）。[舊代碼備查 2026-12-01] if (district[i] !== d || land[i] === Land.Sea) return;
      if (!inPoly(x, y, ds.poly) || land[i] === Land.Sea) return;   // 聚落多邊形不含基隆河，只會跨過瑠公圳
      paint(i); paint(i + cx + cy * MAP_W);  // 寬 2 格：中心線那格 + 旁邊一格
      roadC[i] = 1;
    };
    for (let gx = x0 + off; gx < x1 - 1; gx += ds.grid) if (!nearRoad(true, gx)) for (let y = y0; y <= y1; y++) lay(gx, y, 1, 0);
    for (let gy = y0 + off; gy < y1 - 1; gy += ds.grid) if (!nearRoad(false, gy)) for (let x = x0; x <= x1; x++) lay(x, gy, 0, 1);
  });

  return { h, land, water, roadC, district };
}

// mapHash：整張地圖的雜湊（FNV-1a），測試用來確認兩次產生的地圖完全相同。自學關鍵字：FNV hash。
export function mapHash(m: TaipeiMap): string {
  let x = 0x811c9dc5;
  const mix = (v: number) => { x ^= v; x = Math.imul(x, 0x01000193); };
  for (let i = 0; i < CELLS; i++) { mix(m.h[i]); mix(m.land[i]); mix(m.water[i]); mix(m.roadC[i]); mix(m.district[i]); }
  return (x >>> 0).toString(16).padStart(8, '0');
}

// eraTerrain：依年份改地形（T2，SPEC 第 4 節）。從開局的地圖（已含建築）複製一份再改，不動原本那份（模擬用的路網與建築不變）。
// - 1970 瑠公圳加蓋：明渠的水面拿掉，變成道路
// - 1991 基隆河截彎取直：舊河道填平成河濱公園，沿新河道挖出河床（道路經過的地方保留成橋）
// - 1994 眷村變公園：PARK_RECT 裡除了道路以外的格子都變成公園
export function eraTerrain(base: TaipeiMap, year: number): TaipeiMap {
  const m: TaipeiMap = { h: base.h.slice(), land: base.land.slice(), water: base.water.slice(), roadC: base.roadC, district: base.district };
  if (year >= CANAL_COVER_YEAR) {
    forBand(CANAL_LIUGONG.pts, CANAL_LIUGONG.w / 2, i => {
      if (m.water[i] === NO_WATER) return;
      m.water[i] = NO_WATER; m.land[i] = Land.Road; m.h[i] = Math.round(PLAIN_M * 1000);
    });
  }
  if (year >= RIVER_CUT_YEAR) {
    const ww = RIVER_KEELUNG_1991, level = Math.round((PLAIN_M - ww.drop) * 1000);
    forBand(RIVER_KEELUNG_1945.pts, RIVER_KEELUNG_1945.w / 2, i => {
      if (m.land[i] !== Land.River) return;
      m.water[i] = NO_WATER; m.land[i] = Land.Park; m.h[i] = level + 1500;
    });
    forBand(ww.pts, ww.w / 2, i => {
      if (m.land[i] === Land.Road || m.land[i] === Land.Sea) return;
      m.water[i] = level; m.h[i] = level - ww.depth * 1000; m.land[i] = Land.River;
    });
  }
  if (year >= PARK_YEAR) {
    for (let y = 0; y < MAP_H; y++) for (let x = 0; x < MAP_W; x++) {
      const i = y * MAP_W + x;
      if (m.land[i] !== Land.Road && inPoly(x, y, PARK_RECT)) m.land[i] = Land.Park;
    }
  }
  return m;
}

// eraTerrainKey：這一年的地形是哪一個版本（年份跨過 1970、1991、1994 時才會變，畫面用它判斷要不要重建地形）。
export function eraTerrainKey(year: number): number {
  return (year >= CANAL_COVER_YEAR ? 1 : 0) + (year >= RIVER_CUT_YEAR ? 2 : 0) + (year >= PARK_YEAR ? 4 : 0);
}
