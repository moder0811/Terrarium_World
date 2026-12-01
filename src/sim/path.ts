import { CELLS, GRID, Kind, type World } from './types.ts';
import { passable } from './world.ts';

// 8 個方向的位移與基本步長（直走 10、斜走 14，約等於 √2 倍，整數版的歐式距離）
const DX = [1, -1, 0, 0, 1, 1, -1, -1];
const DY = [0, 0, 1, -1, 1, -1, 1, -1];
const STEP = [10, 10, 10, 10, 14, 14, 14, 14];

// 尋路統計：效能面板與除錯用，不影響模擬結果
export const pathStats = { calls: 0, expanded: 0, fails: 0 };

const MAX_EXPAND = 3000; // 單次搜尋最多展開幾格（全圖約 6,700 格可走）

// 重複使用的工作陣列，避免每次尋路都配置記憶體。用「世代編號」代替清空陣列。
const gScore = new Int32Array(CELLS);
const came = new Int32Array(CELLS);
const seen = new Int32Array(CELLS);
const closed = new Int32Array(CELLS);
let gen = 0;

// 二元最小堆積（binary heap）：依 f 值取出下一個要展開的格子；f 相同時比格子編號，確保結果固定。
const heapCell = new Int32Array(CELLS * 8);
const heapF = new Int32Array(CELLS * 8);
let heapSize = 0;
function push(cell: number, f: number) {
  let i = heapSize++;
  while (i > 0) {
    const p = (i - 1) >> 1;
    if (heapF[p] < f || (heapF[p] === f && heapCell[p] <= cell)) break;
    heapCell[i] = heapCell[p]; heapF[i] = heapF[p]; i = p;
  }
  heapCell[i] = cell; heapF[i] = f;
}
function pop(): number {
  const top = heapCell[0];
  const lastC = heapCell[--heapSize], lastF = heapF[heapSize];
  let i = 0;
  for (;;) {
    let c = 2 * i + 1;
    if (c >= heapSize) break;
    if (c + 1 < heapSize && (heapF[c + 1] < heapF[c] || (heapF[c + 1] === heapF[c] && heapCell[c + 1] < heapCell[c]))) c++;
    if (heapF[c] > lastF || (heapF[c] === lastF && heapCell[c] >= lastC)) break;
    heapCell[i] = heapCell[c]; heapF[i] = heapF[c]; i = c;
  }
  heapCell[i] = lastC; heapF[i] = lastF;
  return top;
}

// stepCost：走進某格的代價。積水越深越難走；田裡會避開（不踩作物）；常有人走的地方比較好走，久了就踩出小路。
export function stepCost(world: World, i: number): number {
  // 涉水加成封頂 8：仍會優先走乾路，但不會讓 A* 為了繞開一片淹水區搜遍整個高台（封頂 40 時一次失敗搜尋要展開 3,000 格）
  let c = Math.min(world.w[i] >> 4, 8);
  if (world.kind[i] === Kind.Field) c += 6;
  c -= Math.min(world.foot[i] >> 6, 4);
  return c;
}

// findPath：A* 尋路，回傳從起點（不含）到終點（含）的格子序列；走不到回傳 null。
// 啟發函數用八方向距離；遇到踩出來的小路（代價打折）時會略為高估，路線可能不是最短但很接近，換來搜尋快很多。
// 自學關鍵字：A* search、octile distance、admissible heuristic、weighted A*。
export function findPath(world: World, start: number, goal: number): number[] | null {
  if (start === goal) return [];
  if (!passable(world, goal)) return null;
  pathStats.calls++;
  gen++; heapSize = 0;
  const gx = goal % GRID, gy = (goal / GRID) | 0;
  const heur = (i: number) => {
    const dx = Math.abs(i % GRID - gx), dy = Math.abs(((i / GRID) | 0) - gy);
    return Math.min(dx, dy) * 14 + Math.abs(dx - dy) * 10;
    // [舊代碼備查 2026-12-01] 原本乘 0.6（每步最低代價 6），保證找到最短路徑，但 96×96 地圖上每次尋路要展開將近半張地圖，
    // 占模擬時間 51%。改用完整的八方向距離：小路有折扣時可能略高估，路線偶爾不是最短，但展開的格子少很多。
    // return (Math.min(dx, dy) * 14 + Math.abs(dx - dy) * 10) * 6 / 10 | 0;
  };
  gScore[start] = 0; seen[start] = gen; came[start] = -1;
  push(start, heur(start));
  let expanded = 0;
  while (heapSize > 0) {
    const cur = pop();
    if (closed[cur] === gen) continue;
    closed[cur] = gen;
    if (cur === goal) break;
    pathStats.expanded++;
    if (++expanded > MAX_EXPAND) { pathStats.fails++; return null; } // 展開太多格還找不到，視為走不到，避免單次尋路拖垮整個 tick
    const x = cur % GRID, y = (cur / GRID) | 0;
    for (let d = 0; d < 8; d++) {
      const nx = x + DX[d], ny = y + DY[d];
      if (nx < 0 || ny < 0 || nx >= GRID || ny >= GRID) continue;
      const n = ny * GRID + nx;
      if (!passable(world, n) || closed[n] === gen) continue;
      // 斜走時兩側都要能走，避免從建築的角落穿過去
      if (d >= 4 && (!passable(world, y * GRID + nx) || !passable(world, ny * GRID + x))) continue;
      const g = gScore[cur] + STEP[d] + stepCost(world, n);
      if (seen[n] === gen && g >= gScore[n]) continue;
      seen[n] = gen; gScore[n] = g; came[n] = cur;
      push(n, g + heur(n));
    }
  }
  if (closed[goal] !== gen) { pathStats.fails++; return null; }
  const path: number[] = [];
  for (let c = goal; c !== start; c = came[c]) path.push(c);
  return path.reverse();
}

// findNearest：從起點往外找最近一個符合條件的格子（Dijkstra 擴散），找不到回傳 -1。逃難時用來找最近的乾地。
export function findNearest(world: World, start: number, ok: (i: number) => boolean, maxCost = 400): number {
  gen++; heapSize = 0;
  gScore[start] = 0; seen[start] = gen;
  push(start, 0);
  let expanded = 0;
  while (heapSize > 0) {
    const cur = pop();
    if (closed[cur] === gen) continue;
    closed[cur] = gen;
    if (++expanded > MAX_EXPAND) return -1;
    if (cur !== start && ok(cur)) return cur;
    const x = cur % GRID, y = (cur / GRID) | 0;
    for (let d = 0; d < 8; d++) {
      const nx = x + DX[d], ny = y + DY[d];
      if (nx < 0 || ny < 0 || nx >= GRID || ny >= GRID) continue;
      const n = ny * GRID + nx;
      if (!passable(world, n) || closed[n] === gen) continue;
      const g = gScore[cur] + STEP[d];
      if (g > maxCost || (seen[n] === gen && g >= gScore[n])) continue;
      seen[n] = gen; gScore[n] = g;
      push(n, g);
    }
  }
  return -1;
}

// octile：兩格之間的八方向距離（直 10、斜 14），派工時估算遠近用。
export function octile(a: number, b: number): number {
  const dx = Math.abs(a % GRID - b % GRID), dy = Math.abs(((a / GRID) | 0) - ((b / GRID) | 0));
  return Math.min(dx, dy) * 14 + Math.abs(dx - dy) * 10;
}
