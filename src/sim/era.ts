// 時代與科技：五個時代的規則表、工作場所（建築）表，以及「研究累積 → 進入下一個時代」的判定。
// 設計：時代不是寫死的劇本，而是一張參數表。進入新時代時，表裡的數值（收成、步速、作息、自來水、電力）一起換掉，
// 居民還是用同一套「需求 × 工作看板」做決定，所以行為會跟著環境自然改變。自學關鍵字：data-driven design、tech tree。
import { addEvent, hourOf, useWood } from './env.ts';
import { hash2 } from './rng.ts';
import { TICKS_PER_YEAR, type Building, type Resident, type World } from './types.ts';

export interface EraDef {
  name: string;
  invention: string;      // 進入這個時代的關鍵發明（年表用）
  techNeed: number;       // 在這個時代累積多少研究點才能進入下一個時代（最後一個時代填 0）
  yieldBonus: number;     // 成熟的田每格多收幾份（農具、肥料、機械）
  speed: number;          // 步行速度（定點數，每 tick 幾 /256 格）：道路、推車、腳踏車讓大家走得比較快
  sleepHour: number;      // 幾點全村入睡（照明越進步，晚上醒著越久）
  shift: [number, number];// 工作場所的上下班時間 [上班, 下班)
  piped: boolean;         // 自來水：家家戶戶不用再去井邊挑水
  electric: boolean;      // 用電煮飯：每戶每天不再燒 2 份柴
  farmer: string;         // 這個時代「沒有在工作場所上班的大人」的職業名
  crafter: string;        // 在工作場所上班的人的職業名
}

// 時代表。石器時代的數值刻意等於第 3 階段的規則，第 3 階段的平衡與測試都不受影響。
export const ERAS: EraDef[] = [
  { name: '石器', invention: '', techNeed: 3000, yieldBonus: 0, speed: 400, sleepHour: 21, shift: [6, 16], piped: false, electric: false, farmer: '採集者', crafter: '石匠' },
  { name: '農耕', invention: '輪作與鐵犁', techNeed: 16000, yieldBonus: 1, speed: 400, sleepHour: 21, shift: [6, 16], piped: false, electric: false, farmer: '農夫', crafter: '工匠' },
  { name: '工業', invention: '蒸汽機', techNeed: 50000, yieldBonus: 2, speed: 480, sleepHour: 22, shift: [7, 18], piped: false, electric: false, farmer: '農工', crafter: '工人' },
  { name: '現代', invention: '電力網與自來水', techNeed: 110000, yieldBonus: 3, speed: 560, sleepHour: 23, shift: [9, 17], piped: true, electric: true, farmer: '農場技師', crafter: '工程師' },
  { name: '太空', invention: '火箭引擎', techNeed: 40000, yieldBonus: 3, speed: 560, sleepHour: 23, shift: [9, 17], piped: true, electric: true, farmer: '農場技師', crafter: '科學家' },
];

export interface BuildingDef {
  name: string;
  era: number;            // 哪個時代開始蓋
  staff: number;          // 可以容納幾個人上班
  rate: number;           // 每人每上班一小時產生幾點研究
  cost: number;           // 要蓋幾個「工時」（每個工時用掉 BUILD_WOOD 份柴）
  fuel: number;           // 上班時間每小時燒掉幾份柴（工廠的鍋爐）
}

// 工作場所表：每個時代多一種，舊的繼續使用。
export const BUILDINGS: BuildingDef[] = [
  { name: '工具棚', era: 0, staff: 8, rate: 1, cost: 0, fuel: 0 },
  { name: '工坊', era: 1, staff: 16, rate: 1, cost: 30, fuel: 0 },
  { name: '工廠', era: 2, staff: 30, rate: 2, cost: 60, fuel: 2 },
  { name: '研究所', era: 3, staff: 30, rate: 3, cost: 80, fuel: 0 },
  { name: '發射台', era: 4, staff: 20, rate: 3, cost: 120, fuel: 0 },
];
// 每個時代的民房有幾種樣式（第 6-2 段）。畫面依 [時代][樣式] 查模型表；模擬只記編號。
export const HOUSE_VARIANTS = [3, 3, 4, 3, 3];
// houseVariant：某間房子在某個時代蓋成第幾種樣式。用格子位置、時代與種子的雜湊決定，同一個世界每次都一樣，鄰居之間又不會整排相同。
export const houseVariant = (cell: number, era: number, seed: number) => hash2(cell, era + 11, seed) % HOUSE_VARIANTS[era];
export const BUILD_WOOD = 3;
const MIN_FOOD_TO_ADVANCE = 200; // 正在鬧饑荒的時候，沒有餘力把新發明推廣開來

export const eraOf = (world: World) => ERAS[world.era];
export const yearOf = (tick: number) => ((tick / TICKS_PER_YEAR) | 0) + 1;

// profession：居民目前的職業名稱（畫面與年表用）。
export function profession(world: World, r: Resident): string {
  if (r.age < 14) return '小孩';
  return r.workplace >= 0 ? eraOf(world).crafter : eraOf(world).farmer;
}

// assignStaff：依各工作場所的名額分配上班的人。挑選順序用「居民編號 × 種子」的雜湊固定下來，
// 已經在上班的人優先留在原本的地方（新建築只從還在務農的人裡補），所以每次重新分配都穩定、可重播。
export function assignStaff(world: World): void {
  const adults = world.residents.filter(r => r.alive && r.age >= 14)
    .sort((a, b) => hash2(a.id, 7, world.seed) - hash2(b.id, 7, world.seed) || a.id - b.id);
  const left = world.buildings.map((b, k) => (b.built ? BUILDINGS[b.type].staff : 0) - adults.filter(r => r.workplace === k).length);
  for (const r of adults) {
    if (r.workplace >= 0) continue;
    const k = left.findIndex(n => n > 0);
    if (k < 0) break;
    r.workplace = k; left[k]--;
  }
}

// atWork：現在是不是這位居民的上班時間（有工作場所、建築已蓋好、在上班時段內）。
export function atWork(world: World, r: Resident): boolean {
  if (r.workplace < 0 || !world.buildings[r.workplace].built) return false;
  const [from, to] = eraOf(world).shift, h = hourOf(world.tick);
  return h >= from && h < to;
}

// finishShiftHour：上班滿一小時，依建築的研究效率累積研究點，個人也累積經驗（年表挑發明人用）。
export function finishShiftHour(world: World, r: Resident): void {
  const def = BUILDINGS[world.buildings[r.workplace].type];
  world.tech += def.rate; world.stats.techTotal += def.rate;
  r.skill++;
}

// burnFuel：每整點，工廠在上班時間燒鍋爐用柴。
export function burnFuel(world: World): void {
  const h = hourOf(world.tick), [from, to] = eraOf(world).shift;
  if (h < from || h >= to) return;
  for (const b of world.buildings) if (b.built && BUILDINGS[b.type].fuel) useWood(world, BUILDINGS[b.type].fuel);
}

// buildStep：蓋房子的人完成一個工時：有柴就用掉 BUILD_WOOD 份、進度 +1；進度滿了就完工並重新分配人手。
export function buildStep(world: World, k: number, builder: Resident): void {
  const b = world.buildings[k];
  if (b.built || world.wood < BUILD_WOOD) return;
  useWood(world, BUILD_WOOD);
  b.progress++;
  if (b.progress === 1) addEvent(world, 'build', `${builder.name}帶著大家動工蓋${BUILDINGS[b.type].name}。`, world.eraEvent);
  if (b.progress >= BUILDINGS[b.type].cost) {
    b.built = true;
    addEvent(world, 'built', `${BUILDINGS[b.type].name}蓋好了，${BUILDINGS[b.type].staff} 個人轉去那裡上班。`, world.eraEvent);
    assignStaff(world);
  }
}

// checkEra：每整點檢查研究點是否夠進入下一個時代。進入時記下發明人（上班經驗最多的人），研究點歸零重新累積。
export function checkEra(world: World): void {
  const e = eraOf(world);
  if (world.era >= ERAS.length - 1 || world.tech < e.techNeed || world.granary.food < MIN_FOOD_TO_ADVANCE) return;
  let inventor: Resident | null = null;
  // 經驗相同時（同一批上班的人時數常常一樣）用「編號 × 時代」的雜湊決定，每個時代輪到不同的人，結果仍可重播
  const score = (r: Resident) => r.skill * 1024 + hash2(r.id, world.era, world.seed);
  for (const r of world.residents) if (r.alive && r.workplace >= 0 && !world.inventors.includes(r.id) && (!inventor || score(r) > score(inventor))) inventor = r; // 已經立過雕像的人不重複記功
  // [舊代碼備查 2026-12-01] 原本只比經驗，平手時永遠是編號最小的人，實測同一人連拿三次發明。
  // for (const r of world.residents) if (r.alive && r.workplace >= 0 && (!inventor || r.skill > inventor.skill)) inventor = r;
  world.era++; world.tech = 0;
  world.eraTicks.push(world.tick);
  const next = eraOf(world);
  const who = inventor ? `${e.crafter}${inventor.name}` : '村子裡的人';
  world.eraEvent = addEvent(world, 'era', `第 ${yearOf(world.tick)} 年，${who}發明了${next.invention}，村子進入${next.name}時代。${inventor ? `大家在廣場替${inventor.name}立了一座雕像。` : ''}`);
  if (inventor) world.inventors.push(inventor.id);
  // 經驗只算這個時代的：下一項發明歸功給這個時代最投入的人，不會每次都是同一位老師傅
  for (const r of world.residents) r.skill = 0;
  if (next.piped) for (const h of world.houses) h.water = 40;
}

// buildingSites：一棟建築外圍可以站著施工的格子（2×2 建築的 8 個側邊鄰格裡可以走的）。
export function buildingSites(world: World, b: Building, passable: (i: number) => boolean): number[] {
  const out: number[] = [];
  const G = Math.round(Math.sqrt(world.kind.length));
  const x = b.cell % G, y = (b.cell / G) | 0;
  const ring: [number, number][] = [[0, -1], [1, -1], [2, 0], [2, 1], [1, 2], [0, 2], [-1, 1], [-1, 0]];
  for (const [dx, dy] of ring) {
    const i = (y + dy) * G + (x + dx);
    if (i >= 0 && i < world.kind.length && passable(i)) out.push(i);
  }
  return out;
}
