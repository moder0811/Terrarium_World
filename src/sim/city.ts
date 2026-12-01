// 城市演進（第 6 階段）：
// - 6-1 擴建：人口快住滿、存糧又夠時，居民在預留的建地蓋新房；蓋好後年輕人從擠滿的家裡分家搬進去，
//   之後在新家生小孩，人口才有空間往上長（上限 MAX_POP = 402）。
// - 6-2 改建：進入新時代後，從廣場附近開始，一次一間把舊房子拆掉、搭鷹架、蓋成新時代的樣式。
// - 6-2 公共建築：人口與時代到了，蓋學校、市集、診所，各有一個小效果。
// - 6-2 道路鋪面：每天早上，走的人多的小路依時代鋪上碎石、石板、柏油。
// 設計：三種施工都走同一張「工作看板」——這裡只決定哪裡動工、完成一個工時的效果；要不要去蓋，仍由居民的效用評分決定。
// 施工種類用表驅動（constructionSites 回傳統一格式），派工那邊不用為每種施工各寫一段。自學關鍵字：data-driven design、job board。
import { addEvent, useWood } from './env.ts';
import { BUILD_WOOD, eraOf, houseVariant, yearOf } from './era.ts';
import { hourOf } from './env.ts';
import { CELLS, Kind, type Job, type Resident, type World } from './types.ts';
import { MAX_POP, PER_HOUSE } from './world.ts';

export const HOUSE_COST = 16;        // 一間民房要幾個工時（每個工時用 BUILD_WOOD = 3 份柴，一間共 48 份）
const FREE_BEDS_TRIGGER = 36;        // 空床位少於這個數（約 6 戶）就動工蓋下一間
const FOOD_PER_HEAD = 15;            // 存糧 ≥ 人口 × 15 才有餘力蓋房（比生小孩的 × 10 嚴一點：先有餘糧才擴建）
const MOVERS = 2;                    // 新房蓋好時從擠滿的家裡搬出幾個大人
export const RENOVATE_COST = 8;      // 改建一間民房的工時：前 DEMOLISH 個工時是拆除（不用柴），之後每個工時用 BUILD_WOOD 份柴
export const DEMOLISH = 2;
const PAVE_FOOT = 3000;              // 踩踏量到這個值的格子算是常走的路（每天約 12 人次以上經過；2000 時第 2 年就鋪掉約 1,100 格，太多）
const PAVE_NAMES = ['', '碎石', '石板', '柏油'];

// 公共建築表：哪個時代、人口多少以上才蓋，要幾個工時，以及效果（效果寫在使用的地方，這裡只是說明）。
export const PUBLICS = [
  { name: '學校', era: 1, pop: 230, cost: 30, effect: '上課時間每小時研究 +3' },
  { name: '市集', era: 1, pop: 260, cost: 24, effect: '傍晚有一半的人改去市集聊天' },
  { name: '診所', era: 2, pop: 300, cost: 40, effect: '老死機率降為 6 成' },
];
export const PUBLIC_SCHOOL = 0, PUBLIC_MARKET = 1, PUBLIC_CLINIC = 2;

export const alivePop = (world: World) => world.residents.reduce((n, r) => n + (r.alive ? 1 : 0), 0);
export const activeLot = (world: World) => world.lots.findIndex(l => l.started && l.house < 0);
export const activeRenovation = (world: World) => world.houses.findIndex(h => h.renov >= 0);
export const hasPublic = (world: World, type: number) => world.publics.some(p => p.type === type && p.built);

// ===== 6-1 擴建 =====
// planHouses：每整點檢查要不要動工下一間房子。一次只蓋一間，依建地順序（離廣場由近到遠）。
// 條件：空床位不多、存糧夠、柴夠一個工時、沒有外敵、還沒到上限。
export function planHouses(world: World): void {
  if (world.ending || world.invasion || activeLot(world) >= 0) return;
  const next = world.lots.findIndex(l => !l.started);
  if (next < 0) return;
  const alive = alivePop(world);
  const beds = world.houses.length * PER_HOUSE;
  if (beds - alive >= FREE_BEDS_TRIGGER || world.granary.food < alive * FOOD_PER_HEAD || world.wood < BUILD_WOOD) return;
  world.lots[next].started = true;
  addEvent(world, 'house-plan', `第 ${yearOf(world.tick)} 年，村子有 ${alive} 人、${beds} 張床，快住不下了。大家在村子外圍打地基，準備蓋第 ${world.houses.length + 1} 間房子。`);
}

// houseStep：蓋房子的人完成一個工時：有柴就用掉 BUILD_WOOD 份、進度 +1；進度滿了就變成一間新房（直接蓋成目前時代的樣式），並安排人搬進去。
export function houseStep(world: World, k: number, builder: Resident): void {
  const lot = world.lots[k];
  if (!lot || lot.house >= 0 || world.wood < BUILD_WOOD) return;
  useWood(world, BUILD_WOOD);
  lot.progress++;
  if (lot.progress < HOUSE_COST) return;
  lot.house = world.houses.length;
  world.houses.push({ cell: lot.cell, door: lot.door, water: eraOf(world).piped ? 40 : 20, style: world.era, variant: houseVariant(lot.cell, world.era, world.seed), renov: -1 });
  const movers = moveIn(world, lot.house);
  const who = movers.length ? `${movers.map(r => r.name).join('和')}從家裡搬出來住。` : '還沒有人搬進來。';
  addEvent(world, 'house-built', `${builder.name}和鄰居蓋好第 ${world.houses.length} 間房子，${who}村子現在最多可以住 ${Math.min(MAX_POP, world.houses.length * PER_HOUSE)} 人。`);
}

// moveIn：替一間空房找住戶：從住滿或快住滿（≥ 5 人）的人家挑 18–40 歲的大人，年紀輕的先搬，一家最多搬一人，共 MOVERS 人。
// 挑選順序只看年齡與編號，結果固定、可重播。回傳搬進去的人。
export function moveIn(world: World, hi: number): Resident[] {
  const size = new Map<number, number>();
  for (const r of world.residents) if (r.alive) size.set(r.home, (size.get(r.home) ?? 0) + 1);
  const picks: Resident[] = [];
  const cands = world.residents
    .filter(r => r.alive && r.home !== hi && r.age >= 18 && r.age <= 40 && (size.get(r.home) ?? 0) >= PER_HOUSE - 1)
    .sort((a, b) => a.age - b.age || a.id - b.id);
  for (const r of cands) {
    if (picks.length === MOVERS) break;
    if ((size.get(r.home) ?? 0) < PER_HOUSE - 1) continue; // 同一家已經搬走一個，就留下來照顧家裡
    size.set(r.home, (size.get(r.home) ?? 0) - 1);
    r.home = hi;
    picks.push(r);
  }
  return picks;
}

// ===== 6-2 改建 =====
// planRenovation：每整點檢查：有房子還是舊時代的樣式、目前沒有房子在改建，就挑編號最小的一間開工（開局的房子依離廣場遠近編號，所以由內往外改建）。
// 一次只改一間：街景是一間一間慢慢變的，不會換時代那一刻全村瞬間變樣。住戶在改建期間照常進出（模擬不處理暫住）。
export function planRenovation(world: World): void {
  if (world.ending || world.invasion || world.era === 0 || activeRenovation(world) >= 0 || world.wood < BUILD_WOOD) return;
  const hi = world.houses.findIndex(h => h.style < world.era);
  if (hi < 0) return;
  if (!world.houses.some(h => h.style === world.era))
    addEvent(world, 'renovate-plan', `進入${eraOf(world).name}時代後，大家從廣場附近開始，把舊房子一間一間拆掉，改蓋成新的樣式。`, world.eraEvent);
  world.houses[hi].renov = 0;
}

// renovateStep：改建的人完成一個工時。前 DEMOLISH 個工時是拆舊房（不用柴），之後每個工時用 BUILD_WOOD 份柴；滿了就換成這個時代的樣式。
export function renovateStep(world: World, hi: number, builder: Resident): void {
  const h = world.houses[hi];
  if (!h || h.renov < 0) return;
  if (h.renov >= DEMOLISH) { if (world.wood < BUILD_WOOD) return; useWood(world, BUILD_WOOD); }
  h.renov++;
  if (h.renov < RENOVATE_COST) return;
  h.style = world.era; h.variant = houseVariant(h.cell, world.era, world.seed); h.renov = -1;
  if (world.houses.every(x => x.style === world.era))
    addEvent(world, 'renovate-done', `${builder.name}和鄰居改建好最後一間房子，全村 ${world.houses.length} 間房子都換成${eraOf(world).name}時代的樣式了。`, world.eraEvent);
}

// ===== 6-2 公共建築 =====
// planPublics：每整點檢查：時代與人口都到了、還沒動工的公共建築，就動工（同時可以有一棟在蓋）。
export function planPublics(world: World): void {
  if (world.ending || world.invasion || world.publics.some(p => p.started && !p.built)) return;
  const alive = alivePop(world);
  const p = world.publics.find(x => !x.started && PUBLICS[x.type].era <= world.era && alive >= PUBLICS[x.type].pop);
  if (!p) return;
  p.started = true;
  addEvent(world, 'public-plan', `村子有 ${alive} 人了，大家決定在廣場附近蓋一座${PUBLICS[p.type].name}。`);
}

// publicStep：公共建築完成一個工時（每個工時用 BUILD_WOOD 份柴）；滿了就啟用效果。
export function publicStep(world: World, k: number, builder: Resident): void {
  const p = world.publics[k];
  if (!p || p.built || world.wood < BUILD_WOOD) return;
  useWood(world, BUILD_WOOD);
  p.progress++;
  if (p.progress < PUBLICS[p.type].cost) return;
  p.built = true;
  addEvent(world, 'public-built', `${builder.name}帶著大家蓋好${PUBLICS[p.type].name}（${PUBLICS[p.type].effect}）。`);
}

// schoolHour：每整點，學校在工作場所的上班時段內上課，研究 +3（小孩的好奇心也算進文明的進步）。
export function schoolHour(world: World): void {
  if (!hasPublic(world, PUBLIC_SCHOOL)) return;
  const [from, to] = eraOf(world).shift, h = hourOf(world.tick);
  if (h >= from && h < to) { world.tech += 3; world.stats.techTotal += 3; }
}

// ===== 工地總表 =====
export interface Site { kind: Extract<Job['kind'], 'house' | 'renovate' | 'public'>; index: number; cell: number; door: number }

// constructionSites：目前所有動工中的工地（新房、改建、公共建築），派工時統一在四周發施工單。
export function constructionSites(world: World): Site[] {
  const out: Site[] = [];
  const lk = activeLot(world);
  if (lk >= 0) out.push({ kind: 'house', index: lk, cell: world.lots[lk].cell, door: world.lots[lk].door });
  const rk = activeRenovation(world);
  if (rk >= 0) out.push({ kind: 'renovate', index: rk, cell: world.houses[rk].cell, door: world.houses[rk].door });
  world.publics.forEach((p, k) => { if (p.started && !p.built) out.push({ kind: 'public', index: k, cell: p.cell, door: p.door }); });
  return out;
}

// siteValid：施工單還有沒有意義（工地完工後，剩下的單由派工撤掉）。
export function siteValid(world: World, kind: Site['kind'], index: number): boolean {
  if (kind === 'house') return world.lots[index].house < 0;
  if (kind === 'renovate') return world.houses[index].renov >= 0;
  return !world.publics[index].built;
}

// siteStep：施工的人完成一個工時，依工地種類交給對應的函式（表驅動）。
export const SITE_STEP: Record<Site['kind'], (world: World, k: number, builder: Resident) => void> = {
  house: houseStep, renovate: renovateStep, public: publicStep,
};

// ===== 每天 =====
// dailyCity：每天早上 6 點：沒人住的新房（例如蓋好時大家都還小）重新找人搬進去；常走的小路依時代鋪路。
export function dailyCity(world: World): void {
  const lived = new Set<number>();
  for (const r of world.residents) if (r.alive) lived.add(r.home);
  for (let hi = 0; hi < world.houses.length; hi++) if (!lived.has(hi)) moveIn(world, hi);
  pave(world);
}

// pave：鋪路。農耕時代鋪碎石、工業時代鋪石板、現代以後鋪柏油；已經鋪過的路在新時代會升級。
// 只看踩踏量（居民自己走出來的路），所以道路網是居民的生活動線長出來的，不是預先畫好的。
function pave(world: World): void {
  const level = Math.min(3, world.era);
  if (level === 0) return;
  let added = 0;
  for (let i = 0; i < CELLS; i++) {
    const k = world.kind[i];
    if (world.paved[i] >= level || (k !== Kind.Ground && k !== Kind.Plaza)) continue;
    if (world.paved[i] === 0 && world.foot[i] < PAVE_FOOT) continue; // 沒鋪過的要夠常走才鋪；鋪過的直接升級
    world.paved[i] = level; added++;
  }
  if (added > 0 && world.stats.paved < level) {
    world.stats.paved = level;
    addEvent(world, 'pave', `第 ${yearOf(world.tick)} 年，大家把村子裡最常走的 ${added} 格小路鋪上${PAVE_NAMES[level]}。`, world.eraEvent);
  }
}
