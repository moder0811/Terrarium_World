// 城市擴建（第 6 階段）：人口快住滿、存糧又夠時，居民在預留的建地蓋新房；蓋好後年輕人從擠滿的家裡分家搬進去，
// 之後在新家生小孩，人口才有空間往上長（上限 MAX_POP = 402）。
// 設計：和工作場所一樣走「工作看板」——這裡只負責決定哪塊建地動工、完成一個工時的效果、誰搬進去；
// 要不要去蓋，仍由居民自己的效用評分決定。自學關鍵字：data-driven design、job board。
import { addEvent, useWood } from './env.ts';
import { BUILD_WOOD, eraOf, yearOf } from './era.ts';
import type { Resident, World } from './types.ts';
import { MAX_POP, PER_HOUSE } from './world.ts';

export const HOUSE_COST = 16;        // 一間民房要幾個工時（每個工時用 BUILD_WOOD = 3 份柴，一間共 48 份）
const FREE_BEDS_TRIGGER = 36;        // 空床位少於這個數（約 6 戶）就動工蓋下一間
const FOOD_PER_HEAD = 15;            // 存糧 ≥ 人口 × 15 才有餘力蓋房（比生小孩的 × 10 嚴一點：先有餘糧才擴建）
const MOVERS = 2;                    // 新房蓋好時從擠滿的家裡搬出幾個大人

export const alivePop = (world: World) => world.residents.reduce((n, r) => n + (r.alive ? 1 : 0), 0);
export const activeLot = (world: World) => world.lots.findIndex(l => l.started && l.house < 0);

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

// houseStep：蓋房子的人完成一個工時：有柴就用掉 BUILD_WOOD 份、進度 +1；進度滿了就變成一間新房，並安排人搬進去。
export function houseStep(world: World, k: number, builder: Resident): void {
  const lot = world.lots[k];
  if (!lot || lot.house >= 0 || world.wood < BUILD_WOOD) return;
  useWood(world, BUILD_WOOD);
  lot.progress++;
  if (lot.progress < HOUSE_COST) return;
  lot.house = world.houses.length;
  world.houses.push({ cell: lot.cell, door: lot.door, water: eraOf(world).piped ? 40 : 20 });
  const movers = moveIn(world, lot.house);
  const who = movers.length ? `${movers.map(r => r.name).join('和')}從家裡搬出來住。` : '還沒有人搬進來。';
  addEvent(world, 'house-built', `${builder.name}和鄰居蓋好第 ${world.houses.length} 間房子，${who}村子現在最多可以住 ${Math.min(MAX_POP, world.houses.length * PER_HOUSE)} 人。`);
}

// moveIn：替一間空房找住戶：從住滿或快住滿（≥ 5 人）的人家挑 18–40 歲的大人，年紀輕的先搬，最多 MOVERS 人。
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

// dailyCity：每天早上 6 點：沒人住的新房（例如蓋好時大家都還小）重新找人搬進去。
export function dailyCity(world: World): void {
  const lived = new Set<number>();
  for (const r of world.residents) if (r.alive) lived.add(r.home);
  for (let hi = 0; hi < world.houses.length; hi++) if (!lived.has(hi)) moveIn(world, hi);
}
