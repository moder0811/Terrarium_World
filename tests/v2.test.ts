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

  // [2026-12-02 使用者同意修改] V2.4 模型台的火山約 122 公尺：最高峰下限由 200 公尺改成 100 公尺，上限 400 公尺不變
  // [2026-12-02 使用者再次同意修改] 縮小山的規模（山腳改小牧場）：最高峰下限由 100 公尺改成 40 公尺，上限不變
  it('地形高度：海在海平面以下、最高峰在 40–400 公尺、大安平地在 1–30 公尺', () => {
    const m = generateMap();
    let max = -Infinity, flat = 0, daan = 0;
    const d0 = DISTRICTS.findIndex(d => d.key === 'daan');
    for (let i = 0; i < CELLS; i++) {
      if (m.land[i] === Land.Sea) expect(m.h[i]).toBeLessThan(0);
      max = Math.max(max, m.h[i]);
      if (m.district[i] === d0) { daan++; if (m.h[i] >= 1000 && m.h[i] <= 30000) flat++; }
    }
    // [舊測試備查 2026-12-02] 原本 expect(max).toBeGreaterThan(200_000);（V2.3 大地圖）
    // [舊測試備查 2026-12-02] V2.4 S3 版本 expect(max).toBeGreaterThan(100_000);
    expect(max).toBeGreaterThan(40_000);   // 陽明山要有山的樣子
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

// ===== T2 年代系統 =====
import { ERAS, eraOfYear, STYLE_GONE, yearOf } from '../src/v2/sim/city.ts';
import { eraTerrain, forBand, NO_WATER as NW } from '../src/v2/sim/mapgen.ts';
import { CANAL_LIUGONG, PARK_RECT, RIVER_KEELUNG_1945 } from '../src/v2/sim/layout.ts';
import { TICKS_PER_YEAR } from '../src/v2/sim/consts.ts';

// runToYear：跑到某一年的年初再多 d 天。
function runToYear(w: World, year: number, d = 0): void { runTicks(w, (year - 1945) * TICKS_PER_YEAR + d * TICKS_PER_DAY - w.tick); }
// cellAt：折線第 k 個點附近的格子編號。
const cellAt = (pts: readonly (readonly [number, number])[], k: number) => pts[k][1] * MAP_W + pts[k][0];

describe('V2 年代系統（T2）', () => {
  it('年份對應年代：1945 戰後、1960 起飛、1980 繁華、1996 捷運、2010 之後是現在', () => {
    expect([1945, 1959, 1960, 1979, 1980, 1995, 1996, 2009, 2010, 2026].map(eraOfYear)).toEqual([0, 0, 1, 1, 2, 2, 3, 3, 4, 4]);
    expect(ERAS.map(e => e.name)).toEqual(['戰後', '起飛', '繁華', '捷運', '現在']);
  });

  it('換到起飛年代後依序改建：一次只有幾間搭鷹架，改好的房子比較高；之後年代的地塊開始蓋', () => {
    const w = createWorld(21);
    runToYear(w, 1961);   // 一年只有 24 個遊戲日：1960 開始的改建約 4.5 年換完一輪，1961 年正在進行
    expect(yearOf(w.tick)).toBe(1961);
    expect(w.era).toBe(1);
    const st = getStatic();
    const renov = w.renov.filter(Boolean).length;
    expect(renov).toBeGreaterThan(0);
    expect(renov).toBeLessThanOrEqual(12);                 // 每天最多 2 間 × 6 天
    const done = w.style.map((_, i) => i).filter(i => w.style[i] === 1);
    expect(done.length).toBeGreaterThan(30);
    const avg = (ids: number[], f: (i: number) => number) => ids.reduce((s, i) => s + f(i), 0) / ids.length;
    expect(avg(done, i => w.floors[i])).toBeGreaterThan(avg(done, i => st.town.sites[i].floors));
    expect(st.town.sites.some((s, i) => s.era0 === 1 && w.style[i] >= 0)).toBe(true);
  });

  it('1994 眷村拆成公園：公園範圍的房子拆除，沒有人還住在被拆的房子裡', () => {
    const w = createWorld(22);
    runToYear(w, 1995);
    expect(w.parkDone).toBe(true);
    const st = getStatic();
    const gone = w.style.map((_, i) => i).filter(i => w.style[i] === STYLE_GONE);
    expect(gone.length).toBeGreaterThan(0);
    for (const i of gone) expect(inPoly(st.town.sites[i].x, st.town.sites[i].y, PARK_RECT)).toBe(true);
    for (const p of w.people) expect(w.style[p.home]).toBeGreaterThanOrEqual(0);
  });

  it('地形依年代改變：1970 瑠公圳加蓋、1991 基隆河截彎取直、1994 眷村變公園', () => {
    const base = getStatic().map;
    // 圳上找一格開局真的有水的（道路經過的地方是橋，本來就沒有水）
    let canal = -1;
    forBand(CANAL_LIUGONG.pts, CANAL_LIUGONG.w / 2, i => { if (canal < 0 && base.water[i] !== NW) canal = i; });
    expect(canal).toBeGreaterThanOrEqual(0);
    const oldRiver = cellAt(RIVER_KEELUNG_1945.pts, 2), newRiver = cellAt(RIVER_KEELUNG_1991.pts, 1);
    expect(eraTerrain(base, 1950).water[canal]).not.toBe(NW);
    const m71 = eraTerrain(base, 1971);
    expect(m71.water[canal]).toBe(NW);
    expect(m71.land[canal]).toBe(Land.Road);
    const m92 = eraTerrain(base, 1992);
    if (base.land[oldRiver] === Land.River) expect(m92.land[oldRiver]).toBe(Land.Park);
    expect(m92.water[newRiver] !== NW || m92.land[newRiver] === Land.Road).toBe(true);
    const m95 = eraTerrain(base, 1995);
    const [px, py] = [PARK_RECT[0][0] + 8, PARK_RECT[0][1] + 8];
    const pc = py * MAP_W + px;
    expect([Land.Park, Land.Road]).toContain(m95.land[pc]);
    expect(base.water[canal]).not.toBe(NW);   // 原本的地圖不能被改到（模擬用的那份）
  });

  it('跨過改建期間存檔再讀檔，結果和一路跑到底相同', () => {
    const a = createWorld(23); runToYear(a, 1961, 20);
    const b = createWorld(23); runToYear(b, 1961, 3);
    expect(b.renov.some(Boolean)).toBe(true);
    const c = deserialize(serialize(b));
    runTicks(c, a.tick - c.tick);
    expect(hashWorld(c)).toBe(hashWorld(a));
  });
});

// ===== T3 第一批地標 =====
describe('V2 第一批地標（T3）', () => {
  const st = getStatic();
  const L = st.landmarks;
  const at = (w: World, site: number) => w.people.filter(p => p.at === site && p.ri < 0 && p.act === Act.Leisure).length;

  it('6 個地標都登記成建築、門口接上路網', () => {
    for (const key of ['tower101', 'temple', 'ntu', 'qingtiangang', 'xiaoyoukeng', 'beach']) {
      expect(L[key], key).toBeGreaterThanOrEqual(0);
      expect(componentOfCell(st.graph, st.town.sites[L[key]].door), key).toBe(st.graph.mainComp);
    }
  });

  it('晚上 8 點士林夜市（慈諴宮）有人潮，夏天白天海水浴場有人', () => {
    const w = createWorld(31);
    runTo(w, 2, 20);
    expect(at(w, L.temple)).toBeGreaterThan(10);
    // 夏天是一年的第 7–12 天（一季 6 天）：跑到第 8 天上午 11 點
    runTo(w, 8, 11);
    expect(at(w, L.beach)).toBeGreaterThan(0);
  });

  it('101 在 2004 年完工前沒有人去逛，完工後有人去', () => {
    const w = createWorld(32);
    let before = 0;
    while (yearOf(w.tick) < 2004) { runTicks(w, TICKS_PER_DAY / 2); before += at(w, L.tower101); }
    expect(before).toBe(0);
    let after = 0;
    for (let k = 0; k < 40; k++) { runTicks(w, TICKS_PER_HOUR * 3); after += at(w, L.tower101); }
    expect(after).toBeGreaterThan(0);
  });
});

// ===== T4 場景單元 =====
import { placeVignettes, sceneAt, TEMPLATES } from '../src/v2/sim/vignettes.ts';

describe('V2 場景單元（T4）', () => {
  const st = getStatic();
  const vs = placeVignettes(st);

  // [2026-12-02 使用者同意修改] V2.4 模型台：總數維持 50，配額改成士林 22、大安 18、海岸與陽明山合計 10，間隔由 6 格改成 4 格。
  // [舊測試備查 2026-12-02] 原本：大安 20、士林 20、海岸與陽明山合計 10；間隔 toBeGreaterThanOrEqual(36)（6 格）
  it('50 個角落：士林 22、大安 18、海岸與陽明山合計 10；每棟建築最多一個、彼此至少隔 4 格', () => {
    expect(vs.length).toBe(50);
    const count = (a: string) => vs.filter(v => v.area === a).length;
    expect(count('daan')).toBe(18);
    expect(count('shilin')).toBe(22);
    expect(count('coast') + count('mountain')).toBe(10);
    expect(new Set(vs.map(v => v.site)).size).toBe(50);
    for (const a of vs) for (const b of vs) {
      if (a === b) continue;
      const A = st.town.sites[a.site], B = st.town.sites[b.site];
      expect((A.x - B.x) ** 2 + (A.y - B.y) ** 2).toBeGreaterThanOrEqual(16);
    }
  });

  it('隨機抽 10 個角落都有戲：下午 3 點到晚上 8 點之間都在演、至少 2 個角色、卡片有誰／做什麼／為什麼', () => {
    for (let k = 0; k < 10; k++) {
      const v = vs[(k * 37 + 11) % vs.length];
      for (const era of [0, 2, 4]) {
        const scenes = [15, 16, 17, 18, 19, 20].map(h => sceneAt(v, era, h)).filter(s => s);
        expect(scenes.length, `${TEMPLATES[v.tpl].key} 年代 ${era}`).toBeGreaterThan(0);
        const s = scenes[0]!;
        expect(s.actors.length).toBeGreaterThanOrEqual(2);
        expect(s.name && s.card.who && s.card.what && s.card.why).toBeTruthy();
      }
    }
  });

  it('行業隨年代換代：柑仔店 → 便利商店、三輪車伕 → 共享機車、布袋戲棚 → 手搖飲店', () => {
    const at = (key: string, era: number) => TEMPLATES.find(t => t.key === key)!.scene(era, 1).name;
    expect(at('store', 0)).toBe('柑仔店');
    expect(at('store', 2)).toBe('便利商店');
    expect(at('ride', 0)).toContain('三輪車');
    expect(at('ride', 4)).toContain('共享機車');
    expect(at('fun', 0)).toBe('布袋戲棚');
    expect(at('fun', 4)).toBe('手搖飲店');
  });
});

// ===== T5 街頭事件 =====
import { EVENT_TYPES } from '../src/v2/sim/events.ts';

describe('V2 街頭事件（T5）', () => {
  it('連續 4 個遊戲日，每天至少 3 件街頭事件；每件收尾都能從年表追回開頭（因果），牽涉的人一致', () => {
    const w = createWorld(41);
    runTicks(w, TICKS_PER_DAY * 4 + TICKS_PER_DAY / 2);
    const starts = w.chronicle.filter(c => c.cause < 0);
    for (let d = 0; d < 4; d++) {
      const n = starts.filter(c => ((c.tick / TICKS_PER_DAY) | 0) === d).length;
      expect(n, `第 ${d} 天`).toBeGreaterThanOrEqual(3);
    }
    const byId = new Map(w.chronicle.map(c => [c.id, c]));
    const ends = w.chronicle.filter(c => c.cause >= 0);
    expect(ends.length).toBeGreaterThan(8);
    for (const e of ends) {
      const s = byId.get(e.cause)!;
      expect(s, `收尾 ${e.id} 找不到開頭`).toBeTruthy();
      expect(e.kind).toBe(s.kind + ':end');
      expect(e.people).toEqual(s.people);
      expect(e.tick).toBeGreaterThan(s.tick);
      for (const k of s.people) expect(s.text.includes(w.people[k].name) || e.text.includes(w.people[k].name)).toBe(true);   // 年表寫得出人名
    }
  });

  it('事件進行到一半時，主角已經走到現場', () => {
    const w = createWorld(42);
    let checked = 0, arrived = 0;
    for (let t = 0; t < TICKS_PER_DAY * 3; t++) {
      runTicks(w, 1);
      for (const e of w.street) if (w.tick === Math.floor((e.start + e.end) / 2)) {
        checked++;
        if (e.roles.some(k => w.people[k].at === e.site && w.people[k].ri < 0)) arrived++;
      }
    }
    expect(checked).toBeGreaterThan(5);
    expect(arrived / checked).toBeGreaterThan(0.8);
  });

  it('事件種類照年代出現：詐騙車手只在現在、黑道圍事到繁華為止、狗仔要捷運以後', () => {
    const at = (key: string) => EVENT_TYPES.find(t => t.key === key)!.eras;
    expect(at('scam')).toEqual([4, 4]);
    expect(at('gang')).toEqual([0, 2]);
    expect(at('paparazzi')[0]).toBe(3);
    expect(EVENT_TYPES.length).toBe(10);
  });
});
