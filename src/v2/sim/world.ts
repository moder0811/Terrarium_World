// V2 世界：600 名居民在台北地圖上過日子（T1 第 9 項）。
// 沿用 V1 的 utility AI（效用評分）：每次手上的事做完，就替幾個候選行動打分數，挑最高分的去做。
// 地圖、路網、建築每局固定（見 mapgen.ts、town.ts），存檔只存居民與時間，讀檔時用程式重建靜態資料。
import { hash2, rndInt, rndRange } from '../../sim/rng.ts';
import type { Rng } from '../../sim/types.ts';
import { COMMUTE_PCT, DAYS_PER_YEAR, FP, LIFE_R, MAP_W, POP, RULES_VERSION, START_TICK, TICKS_PER_DAY, TICKS_PER_HOUR, WALK_FP } from './consts.ts';
import { DISTRICTS, LANDMARKS } from './layout.ts';
import { generateMap, type TaipeiMap } from './mapgen.ts';
import { buildGraph, RouteCache, type RoadGraph } from './roads.ts';
import { buildTown, siteCenter, Use, type Town } from './town.ts';
import { cityDay, cityInit, yearOf } from './city.ts';
import { eventsDay, eventsTick, type Chronicle, type Plan, type StreetEvent } from './events.ts';
import { disasterDay, disasterTick, homeOf, hurtStep, type Quake } from './disaster.ts';

// 居民行動（as const 物件代替 enum）
// Event：被叫去參加街頭事件（T5）；Flee：地震後跑去避難（T6）；Hurt：地震受傷（T6，先坐在瓦礫前，再被送去救護站）
// Chore：在家門口做家事（S4，SPEC V2.4 第 7.1 節）：持家的人早上掃地、晾衣服，長輩下午在騎樓乘涼
// [舊代碼備查 2026-12-02] 原本到 Event: 5 為止：export const Act = { Idle: 0, Sleep: 1, Eat: 2, Work: 3, Leisure: 4, Event: 5 } as const;
// Watch：圍觀（S5，SPEC V2.4 第 8.5 節）：好奇的人走到街頭事件現場或倒塌的房子前看熱鬧
// [舊代碼備查 2026-12-02] T6 到 Hurt: 7 為止；S4 加 Chore: 8；S5 加 Watch: 9
export const Act = { Idle: 0, Sleep: 1, Eat: 2, Work: 3, Leisure: 4, Event: 5, Flee: 6, Hurt: 7, Chore: 8, Watch: 9 } as const;
export type ActId = (typeof Act)[keyof typeof Act];
export const ACT_NAMES = ['在家', '睡覺', '吃飯', '上班上學', '逛街', '街頭事件', '避難', '受傷', '做家事', '圍觀'] as const;

// 身分：依年齡決定。持家的大人不上班（戰後很多家庭是一人在外工作）
export const Role = { Child: 0, Student: 1, Worker: 2, Homemaker: 3, Elder: 4 } as const;
export type RoleId = (typeof Role)[keyof typeof Role];

export interface Person {
  id: number; name: string; age: number; role: RoleId;
  home: number; work: number; market: number;  // 建築（town.sites）編號；work = −1 表示沒有工作地點
  shops: number[];                              // 離家第 2、3 近的店（逛街時輪流去，人潮才會分散）
  wake: number; bed: number;                   // 每天幾點起床、幾點上床（當天第幾個 tick）
  x: number; y: number;                        // 定點座標（格 × 256）
  act: ActId;
  at: number;                                  // 目前所在（或正要前往）的建築
  from: number;                                // 這一趟的出發建築（讀檔時重建路線用）
  ri: number;                                  // 走到路線的第幾個轉折點；−1 表示沒有在走路
  until: number;                               // 手上的事做到第幾個 tick
  energy: number; hunger: number;              // 0..1000：體力越低越累；飢餓越高越餓
  evt: number;                                 // 正在參加的街頭事件編號，−1 表示沒有（T5）
  hurt: number;                                // 地震受傷的階段（T6）：0 沒事、1 坐在瓦礫前等救護車、2 在救護站休息
  outDay: number;                              // 最近一次出生活圈去玩是哪一天（S4：不通勤的人每天最多出去一趟），−1 表示沒有
  // 事件連動（S5）：seen 是最近一次反應過的事件或地震編號（同一件事只反應一次）；
  // look 是正在轉頭看的建築、lookUntil 看到第幾個 tick 為止（走路中的人這段時間停下腳步）
  seen: number; look: number; lookUntil: number;
}

export interface World {
  version: number; seed: number; tick: number;
  rng: Rng;
  people: Person[];
  // 年代與改建（T2，city.ts）：每棟建築（town.sites 編號）的樣式年代、層數、改建完工 tick
  era: number;
  style: number[];        // −1 還沒蓋、−2 拆掉（眷村變公園）、0..4 是哪個年代的樣式
  floors: number[];
  renov: number[];        // 搭鷹架中：完工的 tick；0 表示沒有在改建
  parkDone: boolean;      // 眷村是否已經拆成公園
  siteVer: number;        // 建築狀態每改一次就 +1，Worker 用它判斷要不要把建築狀態送給畫面
  // 街頭事件與年表（T5，events.ts）
  chronicle: Chronicle[]; nextCid: number;
  plans: Plan[];
  street: StreetEvent[]; streetVer: number;
  evLog: [number, number, number][];   // 最近幾天排過的事件 [第幾天, 種類, 建築]：冷卻用（2026-12-02）
  // 天災（T6，disaster.ts）：每棟建築的損毀（0 完好、1 震裂、2 倒塌）、最近幾次地震、版本號（有變才送給畫面）
  ruin: number[];
  quakes: Quake[]; disVer: number;
}

// 靜態資料：地圖、路網、建築、路線快取。每個執行緒只建一次（約 0.3 秒）。
// deliver：每棟店家、工坊附近 5–15 格（20–60 公尺）的其他店家，挑擔送貨的目的地（S4）；其他建築是空陣列
export interface Static { map: TaipeiMap; graph: RoadGraph; town: Town; cache: RouteCache; schools: number[]; landmarks: Record<string, number>; deliver: number[][] }
let STATIC: Static | null = null;

// getStatic：取得（必要時建立）靜態資料。
export function getStatic(): Static {
  if (STATIC) return STATIC;
  const map = generateMap();
  const graph = buildGraph(map);
  const town = buildTown(map, graph);
  const schools = DISTRICTS.map((_, d) => town.sites.findIndex(s => s.district === d && s.use === Use.School));
  // 地標的建築編號（依 LANDMARKS 的 key 查）
  const landmarks = Object.fromEntries(LANDMARKS.map((lm, k) => [lm.key, town.sites.findIndex(s => s.lm === k)]));
  // 挑擔送貨的目的地：開局就有的店家，距離 5–15 格（太近像原地踏步，太遠就出了生活圈）
  const shopIds = town.sites.map((_, i) => i).filter(i => town.sites[i].use === Use.Shop && town.sites[i].era0 === 0);
  const deliver = town.sites.map((s, i) => {
    if (s.use !== Use.Shop && s.use !== Use.Workshop) return [];
    return shopIds.filter(j => { const t = town.sites[j], d2 = (t.x - s.x) ** 2 + (t.y - s.y) ** 2; return j !== i && d2 >= 25 && d2 <= 225; });
  });
  STATIC = { map, graph, town, cache: new RouteCache(graph), schools, landmarks, deliver };
  return STATIC;
}

// inCircle：建築 site 在不在 p 的生活圈裡（離家 LIFE_R 格以內，SPEC V2.4 第 7.1 節）。
export function inCircle(st: Static, p: Person, site: number): boolean {
  return dist2(st, p.home, site) <= LIFE_R * LIFE_R;
}

const SURNAMES = ['陳', '林', '黃', '張', '李', '王', '吳', '劉', '蔡', '楊', '許', '鄭', '謝', '郭', '洪', '曾', '邱', '廖', '賴', '周'];
const GIVEN = ['金水', '春木', '阿土', '火旺', '添丁', '進財', '秀英', '美玉', '阿嬌', '月娥', '文雄', '國華', '淑貞', '玉蘭', '清風', '明德', '麗珠', '寶珠', '天賜', '素梅', '建國', '振興', '碧霞', '阿滿'];

// dist2：兩棟建築中心的距離平方（格²）。
function dist2(s: Static, a: number, b: number): number {
  const A = s.town.sites[a], B = s.town.sites[b];
  return (A.x - B.x) * (A.x - B.x) + (A.y - B.y) * (A.y - B.y);
}

// nearest：在候選建築中找離 from 最近的 k 棟，回傳編號陣列（距離相同取編號小的）。
function nearest(s: Static, from: number, cand: number[], k: number): number[] {
  return cand.map(c => [dist2(s, from, c), c]).sort((p, q) => p[0] - q[0] || p[1] - q[1]).slice(0, k).map(p => p[1]);
}

// createWorld：依種子安排 600 名居民：各城區照比例分配住家，一戶 3–6 人，依年齡決定身分，再配工作地點與常去的店。
export function createWorld(seed: number): World {
  const st = getStatic();
  const rng: Rng = { s: seed };
  const sites = st.town.sites;
  // 開局只用 1945 年就有的建築（era0 = 0）；之後年代才蓋的地塊不當住家、工作地點或常去的店
  const shops = sites.map((_, i) => i).filter(i => sites[i].use === Use.Shop && sites[i].era0 === 0);
  const jobs = sites.map((_, i) => i).filter(i => (sites[i].use === Use.Shop || sites[i].use === Use.Workshop || sites[i].use === Use.Field) && sites[i].era0 === 0);
  const people: Person[] = [];
  let left = POP;
  DISTRICTS.forEach((ds, d) => {
    // 這區的住家，用亂數洗牌（Fisher–Yates）決定哪幾戶有人住
    const homes = sites.map((_, i) => i).filter(i => sites[i].district === d && sites[i].use === Use.House && sites[i].era0 === 0);
    // 這區一間住家都沒有（地形改了蓋不下）：名額留給下一區，最後一區吃下剩餘名額
    if (!homes.length) return;
    const quota = d === DISTRICTS.length - 1 ? left : Math.min(left, Math.round(POP * ds.homeShare / 100));
    left -= quota;
    for (let i = homes.length - 1; i > 0; i--) { const j = rndInt(rng, i + 1); [homes[i], homes[j]] = [homes[j], homes[i]]; }
    let placed = 0, hk = 0;
    while (placed < quota) {
      const home = homes[hk++ % homes.length];
      const size = Math.min(quota - placed, rndRange(rng, 3, 6));
      const surname = SURNAMES[rndInt(rng, SURNAMES.length)];
      for (let m = 0; m < size; m++) {
        // 前兩位是大人，其餘年齡隨機（小孩、青少年、長輩都有）
        const age = m < 2 ? rndRange(rng, 24, 55) : rndRange(rng, 0, 80);
        let role: RoleId = age < 6 ? Role.Child : age < 18 ? Role.Student : age >= 65 ? Role.Elder : Role.Worker;
        if (role === Role.Worker && m === 1 && rndInt(rng, 100) < 60) role = Role.Homemaker;
        let work = -1;
        // 工作地點（S4，SPEC V2.4 第 7.1 節）：七成在生活圈裡（離家最近的 8 個工作地點中、圈內的那些挑一個）；
        // 三成遠程通勤（圈外最近的 8 個挑一個）。哪一邊沒有候選就用另一邊。
        // [舊代碼備查 2026-12-02] 原本一律 const near = nearest(st, home, jobs, 8); work = near[rndInt(rng, near.length)];
        if (role === Role.Worker) {
          const R2 = LIFE_R * LIFE_R;
          const inside = jobs.filter(j => dist2(st, home, j) <= R2), outside = jobs.filter(j => dist2(st, home, j) > R2);
          const commute = rndInt(rng, 100) < COMMUTE_PCT;
          const pool = (commute && outside.length) || !inside.length ? outside : inside;
          const near = nearest(st, home, pool, 8);
          work = near[rndInt(rng, near.length)];
        }
        if (role === Role.Student) work = st.schools[d];
        const near3 = nearest(st, home, shops, 3);
        const market = near3[0] ?? home;
        const c = siteCenter(sites[home]);
        people.push({
          id: people.length, name: surname + GIVEN[rndInt(rng, GIVEN.length)], age, role, home, work, market, shops: near3.slice(1),
          // [舊代碼備查 2026-12-02] 原本 bed: 21 點 + rndInt(2 小時 + 15 tick)，最晚 23:30 才上床：23 點街上還有上百人。
          //   S4 日出夜歸（SPEC V2.4 第 7.2 節）要 23–05 點街上接近零，改成 21:00–22:30 上床
          wake: 5 * TICKS_PER_HOUR + rndInt(rng, 2 * TICKS_PER_HOUR), bed: 21 * TICKS_PER_HOUR + rndInt(rng, TICKS_PER_HOUR + TICKS_PER_HOUR / 2),
          x: (c % MAP_W) * FP + FP / 2, y: ((c / MAP_W) | 0) * FP + FP / 2,
          act: Act.Sleep, at: home, from: home, ri: -1, until: 0, energy: 700, hunger: 300, evt: -1, hurt: 0, outDay: -1,
          seen: -1, look: -1, lookUntil: 0,
        });
        placed++;
      }
    }
  });
  const w: World = { version: RULES_VERSION, seed, tick: START_TICK, rng, people, era: 0, ...cityInit(st), parkDone: false, siteVer: 0,
    chronicle: [], nextCid: 1, plans: [], street: [], streetVer: 0, evLog: [], ruin: st.town.sites.map(() => 0), quakes: [], disVer: 0 };
  for (const p of people) p.until = START_TICK + ((p.wake - START_TICK + TICKS_PER_DAY) % TICKS_PER_DAY);
  eventsDay(st, w);   // 開局當天也排街頭事件（之後每天 0 點排）
  return w;
}

// ===== 路線 =====
// 一趟路 = 出發建築中心 → 出發門口 → 路網 → 目的地門口 → 目的地中心。中間那段從快取拿，前後各補一格。
const routes = new WeakMap<Person, Int32Array>();   // 正在走的路線不存進存檔，讀檔時用 from、at 重算

// routeOf：取得居民這一趟的轉折點序列（格子編號）。
function routeOf(st: Static, p: Person): Int32Array {
  let r = routes.get(p);
  if (r) return r;
  const A = st.town.sites[p.from], B = st.town.sites[p.at];
  const mid = st.cache.get(A.door, B.door) ?? new Int32Array([A.door, B.door]); // 理論上都連通（門口只接主連通區塊）
  r = new Int32Array(mid.length + 2);
  r[0] = siteCenter(A); r.set(mid, 1); r[r.length - 1] = siteCenter(B);
  routes.set(p, r);
  return r;
}

// go：出發前往某棟建築，到了之後做 act 直到 until。已經在那裡就直接開始做。
export function go(p: Person, site: number, act: ActId, until: number): void {
  p.act = act; p.until = until;
  if (p.at === site && p.ri < 0) return;
  p.from = p.at; p.at = site; p.ri = 0;
  routes.delete(p);
}

// walk：沿路線走一個 tick 的距離（WALK_FP），走完整條路線就把 ri 設回 −1。
function walk(st: Static, p: Person): void {
  const r = routeOf(st, p);
  // 避難時用跑的（兩倍步速，畫面上自動換成跑步動作）
  // [舊代碼備查 2026-12-02] 原本一律 let budget = WALK_FP;
  let budget = p.act === Act.Flee ? WALK_FP * 2 : WALK_FP;
  while (budget > 0 && p.ri < r.length) {
    const c = r[p.ri];
    const tx = (c % MAP_W) * FP + FP / 2, ty = ((c / MAP_W) | 0) * FP + FP / 2;
    const dx = tx - p.x, dy = ty - p.y, d = Math.sqrt(dx * dx + dy * dy);
    if (d <= budget) { p.x = tx; p.y = ty; budget -= Math.floor(d); p.ri++; }
    else { p.x += Math.round(dx * budget / d); p.y += Math.round(dy * budget / d); budget = 0; }
  }
  if (p.ri >= r.length) { p.ri = -1; routes.delete(p); }
}

// ===== 決策（utility AI）=====
const H = TICKS_PER_HOUR;
// 上班時段（當天第幾個 tick）：學生 7:30–15:30，農夫 6:00–16:00，其他 8:00–17:00
function shift(st: Static, p: Person): [number, number] {
  if (p.role === Role.Student) return [7 * H + H / 2, 15 * H + H / 2];
  if (p.work >= 0 && st.town.sites[p.work].use === Use.Field) return [6 * H, 16 * H];
  return [8 * H, 17 * H];
}

// decide：手上的事做完了，替候選行動打分數，挑最高分的。分數表見下方註解。
function decide(st: Static, w: World, p: Person): void {
  const tod = w.tick % TICKS_PER_DAY, day = (w.tick / TICKS_PER_DAY) | 0, base = w.tick - tod;
  const night = tod >= p.bed || tod < p.wake;
  // 睡覺：時間到了 1000 分；白天體力見底也會想補眠
  const sSleep = night ? 1000 : p.energy < 150 ? 600 : 0;
  // 上班上學：在時段內 800 分；每 6 天輪休 1 天（依編號錯開，街上不會整城同一天放假）
  const [s0, s1] = shift(st, p);
  const dayOff = (day + p.id) % 6 === 0 && p.role === Role.Worker;
  // T6：上班的地方震倒了，重建好之前不用上班（停工）
  // [舊代碼備查 2026-12-02] 原本：const sWork = p.work >= 0 && !dayOff && tod >= s0 && tod < s1 - H / 2 ? 800 : 0;
  const sWork = p.work >= 0 && w.ruin[p.work] !== 2 && !dayOff && tod >= s0 && tod < s1 - H / 2 ? 800 : 0;
  // 吃飯：越餓分數越高
  const sEat = p.hunger > 550 ? p.hunger - 100 : 0;
  // 逛街：傍晚與放假時想出門走走，加一點每天不同的隨機性（hash，不耗亂數流）
  const evening = tod >= 17 * H && tod < p.bed - H / 2;
  // 午休（S4，SPEC V2.4 第 7.2 節）：12–14 點大家回家或在店裡吃飯休息，不出門逛街，街上出現午間低谷
  // [舊代碼備查 2026-12-02] 原本白天任何時段都可以逛街（沒有 && !noon）
  const noon = tod >= 12 * H && tod < 14 * H;
  const sLeisure = (evening || (!night && !noon && (dayOff || p.role === Role.Elder || p.role === Role.Homemaker))) ? 300 + hash2(p.id, day, tod >> 4) % 300 : 0;
  const sIdle = 250;

  // 午休（S4，SPEC V2.4 第 7.2 節）：上班時段裡的 12–13 點，在工作的地方（室內）吃飯，街上因此出現午間低谷
  const atWork = p.work >= 0 && p.at === p.work && p.ri < 0;
  const sLunch = atWork && tod >= 12 * H && tod < 13 * H && tod < s1 ? 900 : 0;
  // 做家事（S4，SPEC V2.4 第 7.1 節）：每人每天一段，起點依雜湊錯開。持家的人 7–9 點在家門口掃地、晾衣服；
  // 一半的長輩 14–17 點在騎樓乘涼。分數蓋過逛街（300–599），時段一過就不再做。
  let sChore = 0, choreEnd = 0;
  if (!night) {
    const [c0, span, dur] = p.role === Role.Homemaker ? [7 * H, H, H] : p.role === Role.Elder && hash2(p.id, day, 211) % 2 === 0 ? [14 * H, 2 * H, H] : [-1, 0, 0];
    if (c0 >= 0) {
      const cs = c0 + hash2(p.id, day, 212) % span;
      if (tod >= cs && tod < cs + dur) { sChore = 700; choreEnd = base + cs + dur; }
    }
  }

  const best = Math.max(sSleep, sWork, sEat, sLeisure, sIdle, sLunch, sChore);
  // T6：房子震倒、還沒重建好的人家，「回家」改成去避難處（disaster.ts 的 homeOf）
  // [舊代碼備查 2026-12-02] 原本下面三處都直接用 p.home
  const home = homeOf(st, w, p);
  if (best === sSleep) {
    const wakeAt = base + p.wake + (tod >= p.wake ? TICKS_PER_DAY : 0);
    go(p, home, Act.Sleep, night ? wakeAt : w.tick + 2 * H);
  } else if (best === sLunch) go(p, p.work, Act.Eat, base + 13 * H);
  else if (best === sWork) {
    // 上班分成一小時一段（S4）：每段結束重新決定，才排得進午休與挑擔送貨；上午的班做到 12 點為止
    // [舊代碼備查 2026-12-02] 原本一口氣做到下班：go(p, p.work, Act.Work, base + s1);
    const end = Math.min(base + s1, tod < 12 * H ? base + 12 * H : base + s1, w.tick + H);
    // 挑擔送貨（S4，SPEC V2.4 第 7.1 節）：在生活圈裡上班的店家、工坊，每段有四分之一的機會把貨送到附近 20–60 公尺的店，
    // 半小時後回來（下一段 decide 會把人叫回工作地點）
    // 目的地也要在送貨人自己的生活圈裡：工作地點在圈的邊緣時，離店 15 格的地方可能已經出圈（測試抓到一天出圈 5 趟）
    // [舊代碼備查 2026-12-02] 原本 const dl = st.deliver[p.work];（沒有再看生活圈）
    const dl = atWork ? st.deliver[p.work].filter(j => inCircle(st, p, j)) : [];
    if (atWork && dl.length && inCircle(st, p, p.work) && hash2(p.id, w.tick, 213) % 4 === 0 && tod + H / 2 < s1) {
      go(p, dl[hash2(p.id, w.tick, 214) % dl.length], Act.Work, w.tick + H / 2);
    } else go(p, p.work, Act.Work, end);
  } else if (best === sChore) go(p, home, Act.Chore, choreEnd);
  else if (best === sEat) {
    // 在家附近就回家吃，在外面就去常去的店吃；人在生活圈外（通勤上班、去遠處玩）就在原地吃，不多跑一趟（S4）
    // [舊代碼備查 2026-12-02] 原本 const where = p.at === home || p.ri >= 0 ? home : p.market;
    const where = p.at === home || p.ri >= 0 ? home : !inCircle(st, p, p.at) ? p.at : p.market;
    go(p, where, Act.Eat, w.tick + 15);
  } else if (best === sLeisure) {
    // 逛街地點：常去的店、離家近的另外兩間店之一，或學校前的空地（每天依雜湊換，不耗亂數流）
    // [舊代碼備查 2026-12-01] 原本三分之二去學校：整區的人擠到同一所學校前，畫面上圍成一個大圓圈
    const pick = pickLeisure(st, w, p, day, tod, dayOff);
    const to = pick >= 0 ? pick : p.market;
    if (!inCircle(st, p, to)) p.outDay = day;   // 今天出過生活圈了（S4）
    go(p, to, Act.Leisure, Math.min(w.tick + H + rndInt(w.rng, H), base + p.bed));
  } else go(p, home, Act.Idle, w.tick + H / 2 + rndInt(w.rng, H / 2));
}

// pickLeisure：逛街去哪裡（T3 加入地標）。每個候選地點有權重，依時段、季節、年份、住哪一區決定；
// 用雜湊在權重裡抽一個（每人每天每 16 tick 一個固定結果，不耗亂數流，確定性不變）。
//   夜市：晚上 6–11 點，士林、天母的人特別愛去      廟：清晨與傍晚，長輩與持家的人
//   海水浴場：夏天白天                              擎天崗、小油坑：白天、放假或長輩
//   台大：白天，大安的人                            101：2004 年完工後的白天到晚上
//   其他：常去的店、附近兩間店、學校前的空地（T1 原本的選項）
function pickLeisure(st: Static, w: World, p: Person, day: number, tod: number, dayOff: boolean): number {
  const L = st.landmarks, year = yearOf(w.tick), season = ((day % DAYS_PER_YEAR) / 6) | 0, hr = tod / H;
  const dkey = DISTRICTS[st.town.sites[p.home].district].key, free = dayOff || p.role === Role.Elder;
  const cand: [number, number][] = [
    [p.market, 3], [p.shops[0] ?? p.market, 2], [p.shops[1] ?? p.market, 2], [st.schools[st.town.sites[p.home].district], 2],
  ];
  if (hr >= 18 && hr < 23) cand.push([L.temple, dkey === 'shilin' || dkey === 'tianmu' ? 8 : 3]);
  if ((hr >= 6 && hr < 9) || (hr >= 17 && hr < 19)) cand.push([L.temple, p.role === Role.Elder || p.role === Role.Homemaker ? 4 : 1]);
  if (season === 1 && hr >= 9 && hr < 17) cand.push([L.beach, dkey === 'village' ? 6 : 3]);
  // [舊代碼備查 2026-12-02] 原本只有擎天崗與小油坑：cand.push([L.qingtiangang, 2], [L.xiaoyoukeng, 2]);
  //   山縮小後加山腳小牧場（看牛、買鮮奶），帶小孩的家庭最常去
  if (free && hr >= 8 && hr < 16) cand.push([L.qingtiangang, 2], [L.xiaoyoukeng, 2], [L.ranch, p.role === Role.Homemaker || p.role === Role.Elder ? 2 : 1]);
  if (hr >= 9 && hr < 17) cand.push([L.ntu, dkey === 'daan' ? 3 : 1]);
  if (year >= LANDMARKS[st.town.sites[L.tower101].lm!].open && hr >= 10 && hr < 22) cand.push([L.tower101, 3]);
  // 生活圈（S4，SPEC V2.4 第 7.1 節）：圈外的地點只給「不通勤、今天還沒出去過、而且人現在在圈內」的人。
  //   通勤的人上下班已經用掉 2 趟圈外移動；出去過的人回程也算 1 趟。
  // [舊代碼備查 2026-12-02] 原本 const valid = cand.filter(c => c[0] >= 0);（不看距離）
  const commuter = p.work >= 0 && !inCircle(st, p, p.work);
  const mayGoOut = !commuter && p.outDay !== day && (p.ri >= 0 || inCircle(st, p, p.at));
  const valid = cand.filter(c => c[0] >= 0 && (mayGoOut || inCircle(st, p, c[0])));
  if (!valid.length) return p.market;
  let r = hash2(p.id, day, tod >> 4) % valid.reduce((s, c) => s + c[1], 0);
  for (const [site, wgt] of valid) { if (r < wgt) return site; r -= wgt; }
  return p.market;
}

// step：模擬往前推進 1 個 tick。
export function step(w: World): void {
  const st = getStatic();
  w.tick++;
  // 每天開頭：年代與改建（city.ts）、震災修復與重建開工（disaster.ts，要在 cityDay 完工之後）、排今天的街頭事件（events.ts）
  // [舊代碼備查 2026-12-02] 原本沒有 disasterDay：if (w.tick % TICKS_PER_DAY === 0) { cityDay(st, w); eventsDay(st, w); }
  if (w.tick % TICKS_PER_DAY === 0) { cityDay(st, w); disasterDay(w); eventsDay(st, w); }
  eventsTick(st, w);
  disasterTick(st, w);   // [舊代碼備查 2026-12-02] 原本 disasterTick(w)，S5 起要查建築位置
  for (const p of w.people) {
    // 需求：每 tick 餓一點；睡著時體力回升，醒著時下降；吃飯時飢餓快速下降
    p.hunger = Math.min(1000, p.hunger + 1);
    // 走路中的人在轉頭看熱鬧（S5）的那一兩分鐘停下腳步
    // [舊代碼備查 2026-12-02] 原本 if (p.ri >= 0) { walk(st, p); ... }（不會停下來）
    if (p.ri >= 0) { if (p.lookUntil <= w.tick) walk(st, p); p.energy = Math.max(0, p.energy - 1); continue; }
    if (p.act === Act.Sleep) p.energy = Math.min(1000, p.energy + 2); else p.energy = Math.max(0, p.energy - 1);
    if (p.act === Act.Eat) p.hunger = Math.max(0, p.hunger - 40);
    // 受傷的人時間到了先換受傷階段（送救護站），處理過就不再 decide
    if (w.tick >= p.until && !hurtStep(st, w, p)) decide(st, w, p);
  }
}

// runTicks：連續推進 n 個 tick。
export function runTicks(w: World, n: number): void { for (let k = 0; k < n; k++) step(w); }

// ===== 存檔、雜湊、快照 =====
// serialize：只存會變的部分（時間、亂數狀態、居民），地圖與建築讀檔時重建。
export function serialize(w: World): string { return JSON.stringify(w); }

// deserialize：讀檔；規則版本不同直接拒絕（V1 存檔、舊版 V2 存檔都不相容）。
export function deserialize(text: string): World {
  const w = JSON.parse(text) as World;
  if (w.version !== RULES_VERSION) throw new Error(`存檔的規則版本是 ${w.version}，目前是 ${RULES_VERSION}，無法讀取`);
  return w;
}

// hashWorld：世界狀態的雜湊（FNV-1a），重播驗證與測試用。
export function hashWorld(w: World): string {
  let x = 0x811c9dc5;
  const mix = (v: number) => { x ^= v | 0; x = Math.imul(x, 0x01000193); };
  mix(w.tick); mix(w.rng.s); mix(w.era); mix(w.siteVer); mix(w.nextCid); mix(w.streetVer);
  for (const p of w.people) { mix(p.evt); mix(p.hurt); mix(p.outDay); mix(p.seen); mix(p.look); mix(p.lookUntil); }   // S4 加 outDay；S5 加 seen、look、lookUntil
  // T6：損毀與地震紀錄也納入雜湊（重播驗證要能抓到地震造成的差異）
  // [舊代碼備查 2026-12-02] 原本只有 for (const p of w.people) mix(p.evt); 與樣式、層數、鷹架
  mix(w.disVer); mix(w.quakes.length); mix(w.plans.length);
  for (let i = 0; i < w.style.length; i++) { mix(w.style[i]); mix(w.floors[i]); mix(w.renov[i]); mix(w.ruin[i]); }
  for (const p of w.people) { mix(p.x); mix(p.y); mix(p.act); mix(p.at); mix(p.from); mix(p.ri); mix(p.until); mix(p.energy); mix(p.hunger); }
  return (x >>> 0).toString(16).padStart(8, '0');
}

// [舊代碼備查 2026-12-02] 原本 SNAP_STRIDE = 6；S5 多傳「正在轉頭看哪棟建築」（−1 表示沒有），畫面才知道要面向哪裡
export const SNAP_STRIDE = 7;   // 快照裡每位居民佔幾個整數：x、y、行動、旗標、所在建築、身分、轉頭看的建築
// 旗標：1 = 走在路上；2 = 在室內（畫面不畫）；0 = 在戶外做事（畫面依行動與建築擺出聊天圈、攤販、下田）
// [舊代碼備查 2026-12-01] 原本 SNAP_STRIDE = 4（x、y、行動、旗標），上班一律算室內；T1.7 要畫出下田、顧攤、聊天，
// 所以多傳所在建築與身分，下田與顧攤改成戶外。

// makeSnapshot：把畫面需要的資料打包成一個型別陣列，傳給主執行緒時可以「轉交」不用複製。
export function makeSnapshot(w: World): { tick: number; people: Int32Array } {
  // 建築狀態另外由 siteSnapshot 送（有變才送），這裡只打包居民
  const sites = getStatic().town.sites;
  const a = new Int32Array(w.people.length * SNAP_STRIDE);
  w.people.forEach((p, k) => {
    const o = k * SNAP_STRIDE, use = sites[p.at].use;
    const outdoorWork = p.act === Act.Work && (use === Use.Field || use === Use.Shop);
    a[o] = p.x; a[o + 1] = p.y; a[o + 2] = p.act;
    // T6：避難的人在空地上、受傷第 1 階段坐在瓦礫前，都算戶外（畫面要畫出來）
    // [舊代碼備查 2026-12-02] 原本：a[o + 3] = p.ri >= 0 ? 1 : (p.act === Act.Leisure || p.act === Act.Event || outdoorWork) ? 0 : 2;
    // S4：在家門口做家事也算戶外；S5：圍觀也是
    const outdoor = p.act === Act.Leisure || p.act === Act.Event || p.act === Act.Flee || (p.act === Act.Hurt && p.hurt === 1) || p.act === Act.Chore || p.act === Act.Watch || outdoorWork;
    a[o + 3] = p.ri >= 0 ? 1 : outdoor ? 0 : 2;
    a[o + 4] = p.at; a[o + 5] = p.role;
    a[o + 6] = p.lookUntil > w.tick ? p.look : -1;
  });
  return { tick: w.tick, people: a };
}

// siteSnapshot：建築狀態打包成型別陣列（每棟 3 個整數：樣式、層數、狀態），建築一有變動 Worker 就送一次。
// 狀態（SITE_*）：0 完好、1 搭鷹架、2 震裂、3 倒塌成瓦礫。T6 把原本「是否搭鷹架」的 0/1 擴充成四種，陣列格式不變。
export const SITE_OK = 0, SITE_SCAFFOLD = 1, SITE_CRACKED = 2, SITE_RUBBLE = 3;
export function siteSnapshot(w: World): Int16Array {
  const a = new Int16Array(w.style.length * 3);
  // [舊代碼備查 2026-12-02] 原本：a[i * 3 + 2] = w.renov[i] ? 1 : 0;
  for (let i = 0; i < w.style.length; i++) {
    a[i * 3] = w.style[i]; a[i * 3 + 1] = w.floors[i];
    a[i * 3 + 2] = w.renov[i] ? SITE_SCAFFOLD : w.ruin[i] === 2 ? SITE_RUBBLE : w.ruin[i] === 1 ? SITE_CRACKED : SITE_OK;
  }
  return a;
}
