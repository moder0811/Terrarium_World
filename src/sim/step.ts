import { addEvent, flowWater, hourlyEnvironment, useWood } from './env.ts';
import { dailyCity, planHouses, planPublics, planRenovation, schoolHour } from './city.ts';
import { burnFuel, checkEra, eraOf } from './era.ts';
import { applyFateCommand, dailyLife, hourlyFate } from './fate.ts';
import { postJobs, postTendJobs, shakeResidents, updateResidents } from './residents.ts';
import { CELLS, FLOW_STEP, TICKS_PER_DAY, TICKS_PER_HOUR, type Command, type World } from './types.ts';

// queueCommand：玩家指令排進待辦，指定在哪個 tick 生效。重播時照同樣的 tick 再排一次就能重現。
export function queueCommand(world: World, cmd: Command): void {
  world.pending.push(cmd);
  world.pending.sort((a, b) => a.tick - b.tick);
}

// applyCommand：執行一道玩家指令。
function applyCommand(world: World, cmd: Command): void {
  if (applyFateCommand(world, cmd)) { /* 第 5 階段的介入與事件卡 */ }
  else if (cmd.type === 'storm') {
    world.storm = { until: world.tick + cmd.hours * TICKS_PER_HOUR, mmPerHour: cmd.mmPerHour, total: cmd.mmPerHour * cmd.hours, event: -1 };
    world.storm.event = addEvent(world, 'storm', `暴雨開始，每小時 ${cmd.mmPerHour} 毫米，預計下 ${cmd.hours} 小時。`);
    world.lastStormEvent = world.storm.event;
  } else {
    addEvent(world, 'shake', '玻璃球劇烈搖晃。所有人停下手邊的事，抬頭望向玻璃外。');
    shakeResidents(world);
  }
  world.cmdLog.push(cmd);
}

// step：世界前進一個 tick（遊戲內 2 分鐘）。更新順序固定：指令 → 水流 → 整點環境與派工 → 居民 → 每日結算。
export function step(world: World): void {
  if (world.ending) return; // 這局已經結束：時間停止
  while (world.pending.length && world.pending[0].tick <= world.tick) applyCommand(world, world.pending.shift()!);

  // 水流每 2 tick（4 遊戲分鐘）算一次：格子是 0.5 單位，步長要夠密，高台上的雨水才排得掉
  if (world.tick % FLOW_STEP === 0) flowWater(world);
  // [舊代碼備查 2026-12-01] 48×48 時每 10 分鐘算一次就夠；改成 96×96 後格子變一半，同樣頻率下高台田也會積水。
  // if (world.tick % SLOW_STEP === 0) flowWater(world);
  if (world.tick % TICKS_PER_HOUR === 0) { hourlyEnvironment(world); postJobs(world); postTendJobs(world); burnFire(world); burnFuel(world); checkEra(world); hourlyFate(world); planHouses(world); planRenovation(world); planPublics(world); schoolHour(world); }
  if (world.tick === world.storm.until) {
    addEvent(world, 'storm-end', `雨停了，這場雨共下了 ${world.storm.total} 毫米。`, world.storm.event);
  }
  updateResidents(world);

  const tod = world.tick % TICKS_PER_DAY;
  if (tod === 0) for (let i = 0; i < CELLS; i++) world.foot[i] = (world.foot[i] * 15) >> 4; // 小路沒人走會慢慢長回草
  if (tod === 6 * TICKS_PER_HOUR) { dailyReport(world); spoilFood(world); dailyUpkeep(world); dailyLife(world); dailyCity(world); } // 每天早上 6 點（dailyCity：空房找人搬進去）
  world.tick++;
}

// [舊代碼備查 2026-12-01] useWood 原本在這裡；第 4 階段施工與工廠也要燒柴，搬到 env.ts 共用。

// burnFire：傍晚 6 點到晚上 10 點，廣場的火堆每小時燒掉 2 份柴。有電之後改點路燈，不再生火。
function burnFire(world: World): void {
  if (eraOf(world).electric) return;
  const hour = ((world.tick % TICKS_PER_DAY) / TICKS_PER_HOUR) | 0;
  if (hour >= 18 && hour < 22) useWood(world, 2);
}

// dailyUpkeep：每天早上 6 點，每戶煮飯用掉 2 份柴、每人用掉 3 份水；水缸見底的戶數寫進年表。
// 有電之後用電煮飯，不再燒柴；有自來水之後水缸一直是滿的，不用再挑水。
function dailyUpkeep(world: World): void {
  const era = eraOf(world);
  if (!era.electric) useWood(world, world.houses.length * 2);
  let dry = 0;
  for (const h of world.houses) { h.water = era.piped ? 40 : Math.max(0, h.water - 18); if (h.water === 0) dry++; }
  if (dry > 0) addEvent(world, 'water-out', `${dry} 戶人家的水缸見底了，晚上睡不好。`);
}

// 穀倉損耗（第 6-4 段）：存糧超過「人口 × SPOIL_FREE」的部分，每天壞掉 SPOIL_PCT[時代]%（現代以後有冷藏，壞得慢）。
// 為什麼：原本存糧只進不出，後期堆到 5 萬份以上，任何災害都撐得過去，玩家投下的糧食也顯得沒意義。
// 有損耗之後，存糧會停在「每天的盈餘 ÷ 損耗率」附近（約每人 30–40 份），後期遇到極寒或暴雨才會真的吃緊。
// 存糧在門檻以下完全不壞，所以開局與鬧饑荒時不受影響。自學關鍵字：equilibrium、stock and flow。
const SPOIL_FREE = 20;
const SPOIL_PCT = [3, 3, 3, 2, 2];
function spoilFood(world: World): void {
  const alive = world.residents.reduce((n, r) => n + (r.alive ? 1 : 0), 0);
  const extra = world.granary.food - alive * SPOIL_FREE;
  if (extra <= 0) return;
  const lost = ((extra * SPOIL_PCT[world.era]) / 100) | 0;
  if (lost <= 0) return;
  if (world.stats.spoiled === 0) addEvent(world, 'spoil', `穀倉堆得太滿，放久的糧食開始發霉，今天壞掉 ${lost} 份。存糧超過每人 ${SPOIL_FREE} 份的部分每天會壞掉一些。`);
  world.granary.food -= lost; world.stats.spoiled += lost;
}

// dailyReport：每天早上 6 點記一筆穀倉結算；入不敷出且最近有作物損失時，把原因指回那筆損失。
function dailyReport(world: World): void {
  const s = world.stats, food = world.granary.food;
  const deficit = s.dayEaten > s.dayDelivered;
  const cause = deficit && world.lastLossEvent >= 0 ? world.lastLossEvent : -1;
  const trend = deficit ? `入不敷出 ${s.dayEaten - s.dayDelivered} 份` : `多存了 ${s.dayDelivered - s.dayEaten} 份`;
  const days = s.dayEaten > s.dayDelivered ? Math.floor(food / Math.max(1, s.dayEaten - s.dayDelivered)) : -1;
  const tail = days > 0 ? `照這樣下去約可撐 ${days} 天。` : days === 0 ? '照這樣下去撐不到 1 天。' : '';
  const ev = addEvent(world, food === 0 ? 'famine' : 'granary',
    food === 0 ? '穀倉見底了，大家開始挨餓。' : `穀倉存糧 ${food} 份。昨天入倉 ${s.dayDelivered}、吃掉 ${s.dayEaten}，${trend}。${tail}`, cause);
  if (food === 0 && (world.lastFamineEvent < 0 || world.events.every(e => e.id !== world.lastFamineEvent || e.tick < world.tick - TICKS_PER_DAY * 2))) world.lastFamineEvent = ev;
  s.dayDelivered = 0; s.dayEaten = 0;
}

// runTicks：連續推進 n 個 tick。
export function runTicks(world: World, n: number): void {
  for (let k = 0; k < n; k++) step(world);
}
