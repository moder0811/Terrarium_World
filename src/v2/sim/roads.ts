// 路網圖（road graph）與尋路（SPEC 第 3.3 節）。
// 比喻：V1 是在棋盤每一格上找路；V2 改成看捷運路線圖找路，只在「路口」之間跳，路口之間的路段已經事先量好長度。
// 做法：把道路中心線（mapgen 畫在格子上的 roadC）追成「節點 + 路段」：上下左右相鄰中心線數量不是 2 的格子
// （路口、轉角分岔、死巷底）是節點，其餘一路連過去的格子屬於某一條路段。尋路只在節點上跑 A*，
// 數量從幾萬格降到幾千個節點。自學關鍵字：graph extraction from raster、A* search、Douglas–Peucker。
import { CELLS, MAP_W } from './consts.ts';
import type { TaipeiMap } from './mapgen.ts';

export interface Edge {
  a: number; b: number;   // 兩端節點
  cells: Int32Array;      // 從 a 到 b 依序經過的格子（含兩端）
}

export interface RoadGraph {
  nodeCell: Int32Array;   // 節點所在的格子
  nodeOf: Int32Array;     // 格子 → 節點編號，-1 表示不是節點
  edgeOf: Int32Array;     // 格子 → 所屬路段編號（只有路段中間的格子有值），-1 表示沒有
  posOf: Int32Array;      // 格子在所屬路段 cells 裡的位置
  edges: Edge[];
  adj: number[][];        // 節點 → 相連的路段編號
  comp: Int32Array;       // 節點 → 連通區塊編號
  mainComp: number;       // 最大的連通區塊（居民的家與工作地點只放在這一塊旁邊）
}

const D4 = [1, -1, MAP_W, -MAP_W];

// neighbors4：中心線格子的上下左右鄰居（也是中心線的）。左右要檢查有沒有跨過地圖邊界換行。
function neighbors4(roadC: Uint8Array, i: number): number[] {
  const out: number[] = [];
  const x = i % MAP_W;
  for (const d of D4) {
    const j = i + d;
    if (j < 0 || j >= CELLS) continue;
    if ((d === 1 && x === MAP_W - 1) || (d === -1 && x === 0)) continue;
    if (roadC[j]) out.push(j);
  }
  return out;
}

// buildGraph：從中心線追出節點與路段。
export function buildGraph(map: TaipeiMap): RoadGraph {
  const { roadC } = map;
  const nodeOf = new Int32Array(CELLS).fill(-1), edgeOf = new Int32Array(CELLS).fill(-1), posOf = new Int32Array(CELLS);
  const nodeCells: number[] = [];
  for (let i = 0; i < CELLS; i++) if (roadC[i] && neighbors4(roadC, i).length !== 2) { nodeOf[i] = nodeCells.length; nodeCells.push(i); }

  const edges: Edge[] = [];
  const adj: number[][] = nodeCells.map(() => []);
  for (let n = 0; n < nodeCells.length; n++) {
    const start = nodeCells[n];
    for (const first of neighbors4(roadC, start)) {
      if (nodeOf[first] >= 0) {
        // 兩個節點緊鄰：只由編號小的那頭建立，避免同一條路段建兩次
        if (n < nodeOf[first]) addEdge(n, nodeOf[first], [start, first]);
        continue;
      }
      if (edgeOf[first] >= 0) continue;   // 這條路段已經從另一頭追過了
      const cells = [start, first];
      let prev = start, cur = first;
      for (;;) {
        const nx = neighbors4(roadC, cur).filter(j => j !== prev);
        // 中間格子剛好有 2 個鄰居，扣掉來的方向只剩 1 個
        const next = nx[0];
        if (next === undefined) break;
        cells.push(next);
        if (nodeOf[next] >= 0) break;
        prev = cur; cur = next;
      }
      const end = cells[cells.length - 1];
      if (nodeOf[end] < 0) continue;      // 沒接到節點的環：不放進路網
      addEdge(n, nodeOf[end], cells);
    }
  }

  // addEdge：登記一條路段，並把中間格子對應回路段。
  function addEdge(a: number, b: number, cells: number[]): void {
    const id = edges.length;
    edges.push({ a, b, cells: Int32Array.from(cells) });
    for (let k = 1; k < cells.length - 1; k++) { edgeOf[cells[k]] = id; posOf[cells[k]] = k; }
    adj[a].push(id); if (b !== a) adj[b].push(id);
  }

  // 連通區塊：從每個還沒標記的節點做廣度優先搜尋（BFS）
  const comp = new Int32Array(nodeCells.length).fill(-1);
  const sizes: number[] = [];
  for (let s = 0; s < nodeCells.length; s++) {
    if (comp[s] >= 0) continue;
    const c = sizes.length, queue = [s];
    comp[s] = c; let size = 0;
    while (queue.length) {
      const n = queue.pop()!; size++;
      for (const e of adj[n]) { const o = edges[e].a === n ? edges[e].b : edges[e].a; if (comp[o] < 0) { comp[o] = c; queue.push(o); } }
    }
    sizes.push(size);
  }
  const mainComp = sizes.indexOf(Math.max(...sizes));
  return { nodeCell: Int32Array.from(nodeCells), nodeOf, edgeOf, posOf, edges, adj, comp, mainComp };
}

// componentOfCell：中心線格子屬於哪個連通區塊；不在路網上回傳 -1。
export function componentOfCell(g: RoadGraph, cell: number): number {
  if (g.nodeOf[cell] >= 0) return g.comp[g.nodeOf[cell]];
  if (g.edgeOf[cell] >= 0) return g.comp[g.edges[g.edgeOf[cell]].a];
  return -1;
}

// ===== 尋路 =====
// 代價單位：沿中心線走一格 = 10。啟發函數用直線距離 × 10，因為沿四連通格子走的距離一定 ≥ 直線距離，
// 所以啟發值不會高估，A* 找到的一定是最短路（admissible heuristic）。

export const pathStats = { calls: 0, cacheHits: 0, expanded: 0, fails: 0 };

// 最小堆積（binary heap）：f 值小的先出來；f 相同比節點編號，確保每台機器展開順序一樣（確定性）
class Heap {
  n: number[] = []; f: number[] = [];
  push(node: number, f: number): void {
    let i = this.n.length; this.n.push(node); this.f.push(f);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.f[p] < f || (this.f[p] === f && this.n[p] <= node)) break;
      this.n[i] = this.n[p]; this.f[i] = this.f[p]; i = p;
    }
    this.n[i] = node; this.f[i] = f;
  }
  pop(): number {
    const top = this.n[0], ln = this.n.pop()!, lf = this.f.pop()!;
    if (!this.n.length) return top;
    let i = 0;
    for (;;) {
      let c = 2 * i + 1;
      if (c >= this.n.length) break;
      if (c + 1 < this.n.length && (this.f[c + 1] < this.f[c] || (this.f[c + 1] === this.f[c] && this.n[c + 1] < this.n[c]))) c++;
      if (this.f[c] > lf || (this.f[c] === lf && this.n[c] >= ln)) break;
      this.n[i] = this.n[c]; this.f[i] = this.f[c]; i = c;
    }
    this.n[i] = ln; this.f[i] = lf;
    return top;
  }
  get size(): number { return this.n.length; }
  peekF(): number { return this.f[0]; }
}

// anchorsOf：路網上一格可以從哪些節點進出、各要走多遠。節點本身代價 0；路段中間的格子可以往兩頭走。
function anchorsOf(g: RoadGraph, cell: number): { node: number; cost: number }[] {
  if (g.nodeOf[cell] >= 0) return [{ node: g.nodeOf[cell], cost: 0 }];
  const e = g.edges[g.edgeOf[cell]], k = g.posOf[cell];
  return [{ node: e.a, cost: k * 10 }, { node: e.b, cost: (e.cells.length - 1 - k) * 10 }];
}

// cellsAlong：把路段上 from 位置到 to 位置之間的格子依序推進 out（不含 from 那格）。
function cellsAlong(e: Edge, from: number, to: number, out: number[]): void {
  if (to > from) for (let k = from + 1; k <= to; k++) out.push(e.cells[k]);
  else for (let k = from - 1; k >= to; k--) out.push(e.cells[k]);
}

// findRoute：從路網上的格子 A 走到格子 B，回傳依序經過的中心線格子（含 A、B）；走不通回傳 null。
export function findRoute(g: RoadGraph, A: number, B: number): number[] | null {
  pathStats.calls++;
  if (A === B) return [A];
  const xy = (c: number) => [c % MAP_W, (c / MAP_W) | 0];
  const [bx, by] = xy(B);
  const hOf = (n: number) => { const [x, y] = xy(g.nodeCell[n]); return Math.floor(Math.sqrt((x - bx) * (x - bx) + (y - by) * (y - by)) * 10); };

  // 同一條路段上：直接沿路段走也是一個候選答案
  let best = Infinity, bestEnd = -1;
  let direct: number[] | null = null;
  if (g.edgeOf[A] >= 0 && g.edgeOf[A] === g.edgeOf[B]) {
    const e = g.edges[g.edgeOf[A]];
    best = Math.abs(g.posOf[A] - g.posOf[B]) * 10;
    direct = [A]; cellsAlong(e, g.posOf[A], g.posOf[B], direct);
  }

  const goal = new Map<number, number>();   // 終點路段的兩頭節點 → 再走多遠到 B
  for (const an of anchorsOf(g, B)) goal.set(an.node, Math.min(goal.get(an.node) ?? Infinity, an.cost));
  const gs = new Map<number, number>(), came = new Map<number, number>();   // came：節點 → 走哪條路段來的（起點是 −1）
  const heap = new Heap();
  for (const an of anchorsOf(g, A)) {
    if (an.cost < (gs.get(an.node) ?? Infinity)) { gs.set(an.node, an.cost); came.set(an.node, -1); heap.push(an.node, an.cost + hOf(an.node)); }
  }
  const closed = new Set<number>();
  while (heap.size && heap.peekF() < best) {
    const n = heap.pop();
    if (closed.has(n)) continue;
    closed.add(n); pathStats.expanded++;
    const gn = gs.get(n)!;
    const gl = goal.get(n);
    if (gl !== undefined && gn + gl < best) { best = gn + gl; bestEnd = n; }
    for (const ei of g.adj[n]) {
      const e = g.edges[ei], o = e.a === n ? e.b : e.a;
      const ng = gn + (e.cells.length - 1) * 10;
      if (ng < (gs.get(o) ?? Infinity)) { gs.set(o, ng); came.set(o, ei); heap.push(o, ng + hOf(o)); }
    }
  }
  if (bestEnd < 0) { if (direct) return direct; pathStats.fails++; return null; }

  // 從終點節點沿 came 倒推回起點節點，得到依序經過的路段
  const chain: number[] = [];
  for (let n = bestEnd; came.get(n)! >= 0;) { const ei = came.get(n)!; chain.push(ei); const e = g.edges[ei]; n = e.a === n ? e.b : e.a; }
  chain.reverse();
  let n0 = bestEnd;
  for (const ei of [...chain].reverse()) { const e = g.edges[ei]; n0 = e.a === n0 ? e.b : e.a; }

  const out: number[] = [A];
  // 起點格子 → 起點節點
  if (g.nodeOf[A] < 0) { const e = g.edges[g.edgeOf[A]]; cellsAlong(e, g.posOf[A], e.a === n0 ? 0 : e.cells.length - 1, out); }
  // 節點 → 節點（沿每條路段）
  let n = n0;
  for (const ei of chain) {
    const e = g.edges[ei];
    if (e.a === n) { cellsAlong(e, 0, e.cells.length - 1, out); n = e.b; } else { cellsAlong(e, e.cells.length - 1, 0, out); n = e.a; }
  }
  // 終點節點 → 終點格子
  if (g.nodeOf[B] < 0) { const e = g.edges[g.edgeOf[B]]; cellsAlong(e, e.a === n ? 0 : e.cells.length - 1, g.posOf[B], out); }
  return out;
}

// simplify：把階梯狀的格子序列化簡成少數幾個轉折點（Douglas–Peucker 演算法，容許偏差 tol 格）。
// 原理：連起頭尾，找離這條直線最遠的點；超過容許偏差就在那裡切成兩段、各自遞迴，否則中間的點全部丟掉。
// 走在化簡後的折線上，斜向道路才不會一格一格鋸齒狀前進。
export function simplify(cells: number[], tol = 0.8): number[] {
  if (cells.length <= 2) return cells.slice();
  const keep = new Uint8Array(cells.length); keep[0] = keep[cells.length - 1] = 1;
  const stack: [number, number][] = [[0, cells.length - 1]];
  while (stack.length) {
    const [s, e] = stack.pop()!;
    const ax = cells[s] % MAP_W, ay = (cells[s] / MAP_W) | 0, bx = cells[e] % MAP_W, by = (cells[e] / MAP_W) | 0;
    const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy || 1;
    let far = -1, fd = tol * tol * len2;
    for (let k = s + 1; k < e; k++) {
      const px = cells[k] % MAP_W - ax, py = ((cells[k] / MAP_W) | 0) - ay;
      const cr = dx * py - dy * px;               // 外積 = 點到直線距離 × 線段長
      if (cr * cr > fd) { fd = cr * cr; far = k; }
    }
    if (far >= 0) { keep[far] = 1; stack.push([s, far], [far, e]); }
  }
  return cells.filter((_, k) => keep[k]);
}

// RouteCache：路線快取。居民每天往返的地點固定（家、工作地點、市場），同一段路一天會走很多次，
// 算過一次就記下來。快取只影響速度、不影響結果（同樣的起訖點永遠算出同樣的路線），所以不會破壞確定性。
export class RouteCache {
  private map = new Map<number, Int32Array | null>();
  private g: RoadGraph;
  private limit: number;
  // 不用 constructor(private g ...) 的簡寫：tsconfig 開了 erasableSyntaxOnly，只允許「拿掉型別就是合法 JS」的語法
  constructor(g: RoadGraph, limit = 50000) { this.g = g; this.limit = limit; }
  // get：取得 A → B 的化簡後轉折點序列（格子編號），走不通回傳 null。
  get(A: number, B: number): Int32Array | null {
    const key = A * CELLS + B;   // 兩個格子編號合成一個數字當鍵（CELLS² ≈ 1.5e11，仍在安全整數範圍內）
    const hit = this.map.get(key);
    if (hit !== undefined) { pathStats.cacheHits++; return hit; }
    if (this.map.size >= this.limit) this.map.clear();
    const r = findRoute(this.g, A, B);
    const v = r ? Int32Array.from(simplify(r)) : null;
    this.map.set(key, v);
    return v;
  }
}
