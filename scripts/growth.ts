// 人口成長批次（第 6 階段）：不介入跑一局，每年印一行人口、房子數、存糧、時代、汙染、緊張度與該年的模擬耗時。
// 執行：npm run growth -- [種子] [年數]（Node 22.6 以上可直接執行 TypeScript）
import { ERAS } from '../src/sim/era.ts';
import { aliveCount, ENDINGS } from '../src/sim/fate.ts';
import { step } from '../src/sim/step.ts';
import { TICKS_PER_YEAR } from '../src/sim/types.ts';
import { createWorld } from '../src/sim/world.ts';

const argv: string[] = (globalThis as { process?: { argv: string[] } }).process?.argv ?? [];
const seed = Number(argv[2] ?? 1), years = Number(argv[3] ?? 16);
const w = createWorld(seed);
const maxTps = 2048 * 1.2; // 最高速 2048×，1× = 每秒 1.2 tick
let totalMs = 0;
for (let y = 1; y <= years && !w.ending; y++) {
  const t0 = performance.now();
  let famineDays = 0;
  for (let t = 0; t < TICKS_PER_YEAR && !w.ending; t++) { step(w); if (t % 720 === 0 && w.granary.food === 0) famineDays++; }
  const ms = performance.now() - t0; totalMs += ms;
  const perTick = ms / TICKS_PER_YEAR;
  console.log(`seed ${seed} 第 ${y} 年末｜${ERAS[w.era].name}｜人口 ${aliveCount(w)}｜房子 ${w.houses.length}（施工中 ${w.lots.some(l => l.started && l.house < 0) ? '有' : '無'}）｜存糧 ${w.granary.food}｜缺糧 ${famineDays} 天｜柴 ${w.wood}｜汙染 ${w.pollution}｜緊張 ${w.tension}｜出生 ${w.stats.births} 過世 ${w.stats.deaths}｜新樣式 ${w.houses.filter(h => h.style === w.era).length}/${w.houses.length}｜公共 ${w.publics.filter(p => p.built).length}｜鋪路 ${w.paved.reduce((n, v) => n + (v > 0 ? 1 : 0), 0)} 格｜每 tick ${perTick.toFixed(3)} ms（2048× 約占單核 ${(perTick * maxTps / 10).toFixed(0)}%）`);
}
console.log(`seed ${seed} 結局：${w.ending ? `${ENDINGS[w.ending.kind]}（第 ${((w.ending.tick / TICKS_PER_YEAR) | 0) + 1} 年）` : '未結束'}｜平均每 tick ${(totalMs / w.tick).toFixed(3)} ms`);
