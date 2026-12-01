// V2 無頭批次跑局：不開畫面，直接用模擬核心跑多個種子，印出作息統計、每 tick 耗時與 2048× 的單核占用。
// 執行：npm run batch:v2 -- [局數] [天數]（Node 22.6 以上可直接執行 TypeScript）
import { TICKS_PER_DAY, TICKS_PER_HOUR } from '../src/v2/sim/consts.ts';
import { pathStats } from '../src/v2/sim/roads.ts';
import { Act, createWorld, getStatic, hashWorld, Role, step } from '../src/v2/sim/world.ts';

// 不安裝 @types/node，只宣告用得到的 process.argv
const argv: string[] = (globalThis as { process?: { argv: string[] } }).process?.argv ?? [];
const runs = Number(argv[2] ?? 5);
const days = Number(argv[3] ?? 6);

const t0 = performance.now();
const st = getStatic();
console.log(`靜態資料建置 ${(performance.now() - t0).toFixed(0)} ms：建築 ${st.town.sites.length}、路網節點 ${st.graph.nodeCell.length}、路段 ${st.graph.edges.length}`);

let totalMs = 0, totalTicks = 0, worstNight = 1;
for (let seed = 1; seed <= runs; seed++) {
  const w = createWorld(seed);
  const nights: string[] = [], mornings: string[] = [];
  const t = performance.now();
  for (let d = 1; d <= days; d++) {
    // 推進到第 d 天 03:00，統計在家睡覺的比例；再推進到 10:00，統計上班族在工作地點的比例
    while (w.tick < d * TICKS_PER_DAY + 3 * TICKS_PER_HOUR) step(w);
    const home = w.people.filter(p => p.act === Act.Sleep && p.at === p.home && p.ri < 0).length / w.people.length;
    worstNight = Math.min(worstNight, home);
    nights.push((home * 100).toFixed(0));
    while (w.tick < d * TICKS_PER_DAY + 10 * TICKS_PER_HOUR) step(w);
    const workers = w.people.filter(p => p.role === Role.Worker);
    mornings.push((workers.filter(p => p.act === Act.Work && p.ri < 0).length / workers.length * 100).toFixed(0));
  }
  const ms = performance.now() - t, ticks = w.tick;
  totalMs += ms; totalTicks += ticks;
  console.log(`seed ${seed}：深夜在家睡 ${nights.join('/')}%｜10 點在上班 ${mornings.join('/')}%｜${(ms / ticks).toFixed(4)} ms/tick｜hash ${hashWorld(w)}`);
}
if (totalTicks) {
const msPerTick = totalMs / totalTicks;
const tps2048 = 2048 * 1.2;   // 最高速 2048×，1× = 每秒 1.2 tick
console.log(`平均 ${msPerTick.toFixed(4)} ms/tick；2048× 每秒 ${tps2048} tick，約占單核 ${(msPerTick * tps2048 / 10).toFixed(1)}%（V1 門檻 50%）`);
console.log(`最差的一晚：${(worstNight * 100).toFixed(1)}% 在家睡覺；尋路 ${pathStats.calls} 次、快取命中 ${pathStats.cacheHits} 次、失敗 ${pathStats.fails} 次`);
}

// ===== T2：1945 一路跑到 2026（SPEC 第 15 節 T2 驗收「1945 快轉到 2026 不卡住」）=====
// 執行：npm run batch:v2 -- 0 0 era（前兩個參數設 0 跳過上面的作息統計）
if (argv[4] === 'era') {
  const { ERAS, eraOfYear, yearOf } = await import('../src/v2/sim/city.ts');
  const { TICKS_PER_YEAR: TPY } = await import('../src/v2/sim/consts.ts');
  const w = createWorld(1);
  const t0 = performance.now();
  let lastEra = -1, maxRenov = 0;
  const end = (2026 - 1945 + 1) * TPY;
  while (w.tick < end) {
    step(w);
    if (w.tick % TICKS_PER_DAY === 0) {
      maxRenov = Math.max(maxRenov, w.renov.filter(Boolean).length);
      const era = eraOfYear(yearOf(w.tick));
      if (era !== lastEra || w.tick >= end) {
        lastEra = era;
        const built = w.style.filter(s => s >= 0).length, gone = w.style.filter(s => s === -2).length;
        const home = w.people.filter(p => w.style[p.home] < 0).length;
        console.log(`${w.tick >= end ? '跑完' : yearOf(w.tick) + ' 進入' + ERAS[era].name}：已蓋 ${built}、拆除 ${gone}、最高 ${Math.max(...w.floors)} 層、住在拆掉房子的人 ${home}｜累計 ${((performance.now() - t0) / 1000).toFixed(1)} 秒`);
      }
    }
  }
  const sec = (performance.now() - t0) / 1000, ticks = w.tick;
  const hist = [0, 1, 2, 3, 4].map(k => w.style.filter(s => s === k).length);
  console.log(`2026 年底：樣式分布 戰後/起飛/繁華/捷運/現在 = ${hist.join('/')}；同時搭鷹架最多 ${maxRenov} 間`);
  console.log(`81 年共 ${ticks} tick，模擬耗時 ${sec.toFixed(1)} 秒（${(sec * 1000 / ticks).toFixed(4)} ms/tick）；2048× 實際播放約 ${(ticks / (2048 * 1.2) / 60).toFixed(1)} 分鐘，模擬占單核 ${(sec * 1000 / ticks * 2048 * 1.2 / 10).toFixed(1)}%`);
  console.log(`hash ${hashWorld(w)}`);
}
