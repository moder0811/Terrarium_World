// V2「平行台北」T1 地圖骨架的測試：地圖可重現、底稿合理、路網連通、600 人都有家、晚上回家睡覺、確定性。
import { describe, expect, it } from 'vitest';
import { CELLS, Land, MAP_H, MAP_W, POP, TICKS_PER_DAY, TICKS_PER_HOUR } from '../src/v2/sim/consts.ts';
import { DISTRICTS, HILLS, ROADS, WATERWAYS_1945, RIVER_KEELUNG_1991 } from '../src/v2/sim/layout.ts';
import { generateMap, inPoly, mapHash } from '../src/v2/sim/mapgen.ts';
import { componentOfCell, findRoute } from '../src/v2/sim/roads.ts';
import { Use } from '../src/v2/sim/town.ts';
import { Act, createWorld, deserialize, getStatic, hashWorld, Role, runTicks, serialize, type World } from '../src/v2/sim/world.ts';

// at：跑到「第 day 天的 hour 點」（day 從 0 起算）。
function runTo(w: World, day: number, hour: number): void { runTicks(w, day * TICKS_PER_DAY + hour * TICKS_PER_HOUR - w.tick); }

describe('V2 地圖', () => {
  it('同一份底稿產生兩次，地圖完全相同（不吃種子、可重現）', () => {
    expect(mapHash(generateMap())).toBe(mapHash(generateMap()));
  });

  it('底稿座標都在地圖內，城區多邊形互不重疊', () => {
    const inside = (x: number, y: number) => x >= 0 && x <= MAP_W && y >= 0 && y <= MAP_H;
    for (const h of HILLS) expect(inside(h.x, h.y), h.name).toBe(true);
    for (const r of ROADS) for (const [x, y] of r.pts) expect(inside(x, y), r.name).toBe(true);
    for (const w of [...WATERWAYS_1945, RIVER_KEELUNG_1991]) for (const [x, y] of w.pts) expect(inside(x, y), w.name).toBe(true);
    for (const d of DISTRICTS) for (const [x, y] of d.poly) expect(inside(x, y), d.name).toBe(true);
    // 每隔 4 格抽查：同一格不能同時落在兩個城區裡（邊界線上的格子允許，所以多邊形之間至少留 1 格）
    for (let y = 0; y < MAP_H; y += 4) for (let x = 0; x < MAP_W; x += 4) {
      expect(DISTRICTS.filter(d => inPoly(x, y, d.poly)).length).toBeLessThanOrEqual(1);
    }
    expect(DISTRICTS.reduce((s, d) => s + d.homeShare, 0)).toBe(100);
  });

  it('地形高度：海在海平面以下、最高峰在 400 公尺內、大安平地在 1–30 公尺', () => {
    const m = generateMap();
    let max = -Infinity, flat = 0, daan = 0;
    const d0 = DISTRICTS.findIndex(d => d.key === 'daan');
    for (let i = 0; i < CELLS; i++) {
      if (m.land[i] === Land.Sea) expect(m.h[i]).toBeLessThan(0);
      max = Math.max(max, m.h[i]);
      if (m.district[i] === d0) { daan++; if (m.h[i] >= 1000 && m.h[i] <= 30000) flat++; }
    }
    expect(max).toBeGreaterThan(200_000);   // 陽明山要有山的樣子
    expect(max).toBeLessThan(400_000);
    expect(flat / daan).toBeGreaterThan(0.95);
  });
});

describe('V2 路網與地塊', () => {
  const st = getStatic();

  it('路網是單一連通區塊，所有建築的門口都接在上面', () => {
    const comps = new Set(st.graph.comp);
    expect(comps.size).toBe(1);
    for (const s of st.town.sites) expect(componentOfCell(st.graph, s.door)).toBe(st.graph.mainComp);
  });

  it('任兩棟建築之間都找得到路，路線長度合理（不超過直線距離的 3 倍 + 40 格）', () => {
    const sites = st.town.sites;
    for (let k = 0; k < 60; k++) {
      const a = sites[(k * 97) % sites.length], b = sites[(k * 389 + 13) % sites.length];
      const r = findRoute(st.graph, a.door, b.door);
      expect(r).not.toBeNull();
      const ax = a.door % MAP_W, ay = (a.door / MAP_W) | 0, bx = b.door % MAP_W, by = (b.door / MAP_W) | 0;
      const straight = Math.hypot(ax - bx, ay - by);
      expect(r!.length - 1).toBeLessThanOrEqual(straight * 3 + 40);
      // 路線是一格接一格（上下左右相鄰），不會跳格
      for (let j = 1; j < r!.length; j++) expect([1, MAP_W]).toContain(Math.abs(r![j] - r![j - 1]));
    }
  });

  it('每個城區都有學校，600 人都有家、上班的人都有工作地點、學生都有學校', () => {
    expect(st.schools.every(s => s >= 0)).toBe(true);
    const w = createWorld(3);
    expect(w.people.length).toBe(POP);
    for (const p of w.people) {
      expect(st.town.sites[p.home].use).toBe(Use.House);
      if (p.role === Role.Worker) expect(p.work).toBeGreaterThanOrEqual(0);
      if (p.role === Role.Student) expect(st.town.sites[p.work].use).toBe(Use.School);
    }
  });
});

describe('V2 居民作息', () => {
  it('深夜 3 點，九成五以上的居民在自己家裡睡覺（連續 3 天）', () => {
    const w = createWorld(11);
    for (let d = 1; d <= 3; d++) {
      runTo(w, d, 3);
      const home = w.people.filter(p => p.act === Act.Sleep && p.at === p.home && p.ri < 0).length;
      expect(home / w.people.length, `第 ${d} 天`).toBeGreaterThanOrEqual(0.95);
    }
  });

  it('上午 10 點，一半以上的上班族在工作地點（扣掉輪休的人）', () => {
    const w = createWorld(12);
    runTo(w, 1, 10);
    const workers = w.people.filter(p => p.role === Role.Worker);
    const atWork = workers.filter(p => p.act === Act.Work && p.at === p.work && p.ri < 0).length;
    expect(atWork / workers.length).toBeGreaterThan(0.5);
  });
});

describe('V2 確定性', () => {
  it('同種子，一次推進 1 tick 與一次推進 500 tick 的結果完全相同', () => {
    const a = createWorld(5), b = createWorld(5);
    for (let k = 0; k < TICKS_PER_DAY * 2; k++) runTicks(a, 1);
    for (let k = 0; k < TICKS_PER_DAY * 2; k += 480) runTicks(b, 480);
    expect(hashWorld(a)).toBe(hashWorld(b));
  });

  it('走路走到一半存檔再讀檔繼續跑，結果和一路跑到底相同', () => {
    const a = createWorld(8); runTicks(a, TICKS_PER_DAY * 2);
    const b = createWorld(8); runTo(b, 0, 8);   // 早上 8 點，很多人正在上班的路上
    expect(b.people.some(p => p.ri >= 0)).toBe(true);
    const c = deserialize(serialize(b));
    runTicks(c, a.tick - c.tick);
    expect(hashWorld(c)).toBe(hashWorld(a));
  });

  it('規則版本不同的存檔拒絕讀取', () => {
    const w = createWorld(1);
    expect(() => deserialize(JSON.stringify({ ...w, version: 9 }))).toThrow();
  });
});
