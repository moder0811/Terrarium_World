// 無頭批次跑局：不開畫面，直接用模擬核心跑很多個種子，印出平衡數據與每步耗時。
// 執行：npm run batch -- [局數] [天數] [nostorm]（Node 22.6 以上可直接執行 TypeScript）
import { ERAS } from '../src/sim/era.ts';
import { timeLabel } from '../src/sim/env.ts';
import { hashWorld } from '../src/sim/persist.ts';
import { queueCommand, step } from '../src/sim/step.ts';
import { TICKS_PER_DAY, TICKS_PER_HOUR, TICKS_PER_YEAR } from '../src/sim/types.ts';
import { createWorld } from '../src/sim/world.ts';

// 不安裝 @types/node，只宣告用得到的 process.argv
const argv: string[] = (globalThis as { process?: { argv: string[] } }).process?.argv ?? [];
const runs = Number(argv[2] ?? 20);
const days = Number(argv[3] ?? 8);
const verbose = runs === 1;

let totalMs = 0, totalTicks = 0;
const rows: string[] = [];
for (let seed = 1; seed <= runs; seed++) {
  const world = createWorld(seed);
  // 第 2 天早上 8 點下一場暴雨：每小時 14 毫米，連下 16 小時
  if (argv[4] !== 'nostorm') queueCommand(world, { tick: TICKS_PER_DAY + 8 * TICKS_PER_HOUR, type: 'storm', mmPerHour: 14, hours: 16 });
  let minFood = world.granary.food, maxWet = 0;
  const t0 = performance.now();
  for (let t = 0; t < days * TICKS_PER_DAY; t++) {
    step(world);
    minFood = Math.min(minFood, world.granary.food);
    if (t % TICKS_PER_HOUR === 0) { // 統計每小時算一次，不要把統計本身的成本算進模擬耗時太多
      let wet = 0;
      for (let i = 0; i < world.w.length; i++) if (world.w[i] > 40 && world.kind[i] === 2) wet++;
      maxWet = Math.max(maxWet, wet);
    }
  }
  const ms = performance.now() - t0;
  totalMs += ms; totalTicks += days * TICKS_PER_DAY;
  const s = world.stats;
  rows.push(`seed ${seed}: 存糧最低 ${minFood} 最後 ${world.granary.food}｜收 ${s.harvested} 入倉 ${s.delivered} 吃 ${s.eaten}｜損失 河灣 ${s.lost[0]} 坡上 ${s.lost[1]}｜最多泡水田 ${maxWet}｜時代 ${world.eraTicks.map((t, k) => `${ERAS[k].name}@${(t / TICKS_PER_YEAR).toFixed(1)}年`).join(' ')}｜柴 ${world.wood}｜hash ${hashWorld(world)}`);
  if (verbose) for (const e of world.events) console.log(`${timeLabel(e.tick)}  [${e.kind}#${e.id}←${e.cause}] ${e.text}`);
}
console.log(rows.join('\n'));
const maxTps = 2048 * 1.2; // 最高速 2048×，1× = 每秒 1.2 tick
console.log(`平均每 tick ${(totalMs / totalTicks).toFixed(4)} ms；2048× 需要每秒 ${maxTps.toFixed(0)} tick，約占 ${(totalMs / totalTicks * maxTps / 10).toFixed(1)}% 的單核時間`);
