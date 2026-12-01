// 結局批次：不開畫面跑很多局，每局依種子套一種「玩家策略」，統計各結局出現幾次、平均第幾年、有沒有卡住。
// 執行：npm run endings -- [局數] [執行緒數]
// 平行做法：Node 內建的 worker_threads，同一個檔案既是主程式也是工作執行緒（isMainThread 判斷）；每個執行緒各跑一段種子。
// 自學關鍵字：worker_threads、embarrassingly parallel。
import { ERAS, yearOf } from '../src/sim/era.ts';
import { aliveCount, ENDINGS } from '../src/sim/fate.ts';
import { queueCommand, step } from '../src/sim/step.ts';
import { TICKS_PER_DAY, TICKS_PER_YEAR, type Command, type World } from '../src/sim/types.ts';
import { createWorld } from '../src/sim/world.ts';

// 不安裝 @types/node：用動態匯入取得 worker_threads，型別自己宣告最小集合
interface WT {
  isMainThread: boolean; workerData: { from: number; to: number } | null;
  parentPort: { postMessage(m: unknown): void } | null;
  Worker: new (url: URL, o: { workerData: unknown }) => { on(ev: 'message' | 'error', f: (m: never) => void): void };
}
const wt = await import('node:worker_threads' as string) as WT;
const argv: string[] = (globalThis as { process?: { argv: string[] } }).process?.argv ?? [];
const LIMIT_YEARS = 30;
const STRATEGIES = ['不介入', '開局就極寒', '工業時代起極寒', '工業時代起熱浪', '現代時代敵國來襲', '太空時代外星人', '隨機介入'] as const;

interface Result { seed: number; strategy: string; ending: string; year: number; era: string; alive: number; pollution: number; tension: number; ms: number }

// runOne：跑一局。策略在特定條件成立時下指令（指令和玩家按按鈕一樣，從下一個 tick 生效）。
function runOne(seed: number): Result {
  const w: World = createWorld(seed);
  const s = seed % STRATEGIES.length;
  const rnd = (n: number) => ((seed * 2654435761) >>> 0) % n; // 策略參數用種子決定，可重現
  // CmdNoTick：把聯集型別的每一種都拿掉 tick 欄位（分配條件型別，distributive conditional type）
  type CmdNoTick = Command extends infer C ? (C extends Command ? Omit<C, 'tick'> : never) : never;
  const cmd = (c: CmdNoTick) => queueCommand(w, { ...c, tick: w.tick } as Command);
  const done = new Set<string>();
  const once = (key: string, cond: boolean, f: () => void) => { if (cond && !done.has(key)) { done.add(key); f(); } };
  const t0 = performance.now();
  const limit = LIMIT_YEARS * TICKS_PER_YEAR;
  while (!w.ending && w.tick < limit) {
    if (w.tick % TICKS_PER_DAY === 0) {
      const day = (w.tick / TICKS_PER_DAY) | 0;
      if (s === 1) once('cold', day >= 1, () => cmd({ type: 'temp', value: -10 }));
      if (s === 2) once('cold', w.era >= 2 && day % 24 === rnd(24), () => cmd({ type: 'temp', value: -10 }));
      if (s === 3) once('heat', w.era >= 2, () => cmd({ type: 'temp', value: 10 }));
      if (s === 4) {
        // 一半的局先讓村子陷入困境（極寒），另一半在承平時期迎戰
        if (rnd(2) === 0) once('cold', w.era >= 3, () => cmd({ type: 'temp', value: -10 }));
        once('enemy', w.era >= 3 && day % 24 === 12 && (rnd(2) === 1 || w.tension > 200 + rnd(600)), () => cmd({ type: 'invade', kind: 'enemy' }));
      }
      if (s === 5) {
        // 一半的局在飛碟來之前先淨化空氣、投下糧食（玩家想促成和平接觸），另一半直接迎戰
        once('alien', w.era >= 4 && day % 6 === 3, () => {
          if (rnd(2) === 0) { cmd({ type: 'purify' }); cmd({ type: 'drop', food: 3000, wood: 0 }); }
          cmd({ type: 'invade', kind: 'alien' });
        });
      }
      if (s === 6 && day % 30 === rnd(30)) {
        const pick = (day * 7 + seed) % 5;
        cmd(pick === 0 ? { type: 'storm', mmPerHour: 14, hours: 16 } : pick === 1 ? { type: 'spark' } : pick === 2 ? { type: 'purify' } : pick === 3 ? { type: 'drop', food: 500, wood: 200 } : { type: 'drain' });
      }
    }
    step(w);
  }
  return {
    seed, strategy: STRATEGIES[s], ending: w.ending ? ENDINGS[w.ending.kind] : '時限內未結束', year: yearOf(w.tick), era: ERAS[w.era].name,
    alive: aliveCount(w), pollution: w.pollution, tension: w.tension, ms: performance.now() - t0,
  };
}

if (wt.isMainThread) {
  const runs = Number(argv[2] ?? 60), threads = Number(argv[3] ?? 12);
  const results: Result[] = [];
  const per = Math.ceil(runs / threads);
  const t0 = performance.now();
  await Promise.all(Array.from({ length: threads }, (_, k) => new Promise<void>((resolve, reject) => {
    const from = 1 + k * per, to = Math.min(runs, (k + 1) * per);
    if (from > to) { resolve(); return; }
    const worker = new wt.Worker(new URL(import.meta.url), { workerData: { from, to } });
    worker.on('message', (m: Result | 'done') => { if (m === 'done') resolve(); else results.push(m); });
    worker.on('error', reject);
  })));
  results.sort((a, b) => a.seed - b.seed);
  if (argv.includes('-v')) for (const r of results) console.log(`seed ${r.seed}｜${r.strategy}｜${r.ending}｜第 ${r.year} 年 ${r.era}｜剩 ${r.alive} 人｜汙染 ${r.pollution}｜緊張 ${r.tension}`);
  // 統計：策略 × 結局
  const table = new Map<string, Map<string, number>>();
  for (const r of results) {
    const row = table.get(r.strategy) ?? new Map<string, number>();
    row.set(r.ending, (row.get(r.ending) ?? 0) + 1); table.set(r.strategy, row);
  }
  for (const [st, row] of table) console.log(`${st}：${[...row].map(([e, n]) => `${e} ${n}`).join('、')}`);
  const total = new Map<string, number[]>();
  for (const r of results) total.set(r.ending, [...(total.get(r.ending) ?? []), r.year]);
  console.log('—— 結局分布 ——');
  for (const [e, ys] of total) console.log(`${e}：${ys.length} 局，平均第 ${(ys.reduce((a, b) => a + b, 0) / ys.length).toFixed(1)} 年`);
  const missing = Object.values(ENDINGS).filter(e => !total.has(e));
  console.log(`缺少的結局：${missing.length ? missing.join('、') : '無'}｜時限內未結束：${total.get('時限內未結束')?.length ?? 0} 局｜${results.length} 局共 ${((performance.now() - t0) / 1000).toFixed(0)} 秒`);
} else {
  const { from, to } = wt.workerData!;
  for (let seed = from; seed <= to; seed++) wt.parentPort!.postMessage(runOne(seed));
  wt.parentPort!.postMessage('done');
}
