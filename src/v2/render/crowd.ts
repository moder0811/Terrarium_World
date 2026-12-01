// 背景路人（ambient crowd，SPEC 第 7 節，T4）：沒有 AI、不進模擬、不進存檔，只用來撐人氣。
// 比喻：電影裡走過鏡頭的臨時演員。沿聚落裡的路網在人行道上走，到路口隨機轉彎；白天多、深夜少。
// 畫法交給 People（臨時演員，三級 LOD 共用），所以近看是會走路的精模，遠看是小人。
import { CELL_M, MAP_W } from '../sim/consts.ts';
import type { TaipeiMap } from '../sim/mapgen.ts';
import type { RoadGraph } from '../sim/roads.ts';
import { EXTRA_ID, type People } from './people.ts';
import { heightAt } from './terrain.ts';

const COUNT = 200;
const ID0 = EXTRA_ID + 20000;
const SPEED = 1.3;     // 步行速度（公尺／秒，畫面時間）

interface Walker { edge: number; pos: number; dir: number; side: number }

export class Crowd {
  private graph: RoadGraph;
  private map: TaipeiMap;
  private walkers: Walker[] = [];
  private urban: number[];        // 至少有一格在聚落裡的路段（路人只在這些路段出生）
  private urbanSet: Set<number>;

  constructor(map: TaipeiMap, graph: RoadGraph) {
    this.map = map; this.graph = graph;
    // 用 Set 查詢：路人每到一個路口都要判斷，陣列 includes 會越查越慢
    this.urban = graph.edges.map((e, i) => [e, i] as const).filter(([e]) => Array.from(e.cells).some(c => map.district[c] >= 0)).map(([, i]) => i);
    this.urbanSet = new Set(this.urban);
    for (let i = 0; i < COUNT; i++) this.walkers.push({ edge: this.urban[Math.floor(Math.random() * this.urban.length)], pos: Math.random() * 4, dir: Math.random() < 0.5 ? 1 : -1, side: Math.random() < 0.5 ? 1 : -1 });
  }

  // update：hour 決定上街的人數（白天全部、深夜一成）；flow 是速度倍率（暫停 0）。
  update(people: People, hour: number, dt: number, flow: number, show: boolean): void {
    const active = !show ? 0 : Math.round(COUNT * (hour >= 6 && hour < 22 ? 1 : hour >= 22 || hour < 1 ? 0.35 : 0.1));
    this.walkers.forEach((w, i) => {
      if (i >= active) { people.extras.delete(ID0 + i); return; }
      let e = this.graph.edges[w.edge];
      w.pos += w.dir * SPEED * dt * flow / CELL_M;
      while (w.pos < 0 || w.pos > e.cells.length - 1) {
        const node = w.pos < 0 ? e.a : e.b;
        // 優先轉進聚落裡的路段，路人才不會散到山上
        const opts = this.graph.adj[node].filter(x => x !== w.edge);
        const inTown = opts.filter(x => this.urbanSet.has(x));
        const pool = inTown.length ? inTown : opts.length ? opts : [w.edge];
        const next = pool[Math.floor(Math.random() * pool.length)];
        const over = w.pos < 0 ? -w.pos : w.pos - (e.cells.length - 1);
        w.edge = next; e = this.graph.edges[next];
        if (e.a === node) { w.dir = 1; w.pos = over; } else { w.dir = -1; w.pos = e.cells.length - 1 - over; }
      }
      const i0 = Math.floor(w.pos), i1 = Math.min(e.cells.length - 1, i0 + 1), f = w.pos - i0;
      const a = e.cells[i0], b = e.cells[i1];
      const ax = (a % MAP_W) * CELL_M + 2, az = ((a / MAP_W) | 0) * CELL_M + 2, bx = (b % MAP_W) * CELL_M + 2, bz = ((b / MAP_W) | 0) * CELL_M + 2;
      let dx = (bx - ax) * w.dir, dz = (bz - az) * w.dir;
      if (!dx && !dz) dz = 1;
      const len = Math.hypot(dx, dz);
      // 人行道：道路中心往旁邊 4 公尺（左右兩側都有人走）
      const x = ax + (bx - ax) * f + (-dz / len) * 4 * w.side, z = az + (bz - az) * f + (dx / len) * 4 * w.side;
      people.extras.set(ID0 + i, { x, y: heightAt(this.map, x, z), z, heading: Math.atan2(dx, dz), clip: flow > 0 ? 'walk' : 'idle', speed: SPEED * Math.min(flow, 2) });
    });
  }
}
