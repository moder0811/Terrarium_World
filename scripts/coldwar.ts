// 極寒 → 戰火自毀 的因果檢查（第 6-2 段驗證用）：照 endings.ts 的「工業時代起極寒」策略跑局，
// 記下極寒開始時的人口與存糧、第一次缺糧、緊張度各來源（饑荒、死者、汙染）的累計，看緊張度是不是在缺糧之後才衝到上限。
// 執行：node scripts/coldwar.ts <src 資料夾> <起始種子> <結束種子> [help]
// help：模擬玩家積極介入：極寒之後，存糧低於人口 × 10 時每天投一次糧（介面的 500 份糧食、200 份柴），每 6 天點一次靈感火花。
// src 資料夾可以指向別的版本（例如第 5 階段的原始碼），同一套策略並排比較。
const argv: string[] = (globalThis as { process?: { argv: string[] } }).process?.argv ?? [];
const root = argv[2] ?? new URL('../src', import.meta.url).pathname;
const from = Number(argv[3] ?? 2), to = Number(argv[4] ?? 300);
const help = argv[5] === 'help';
const url = (p: string) => new URL(`file:///${root.replace(/\\/g, '/').replace(/^\/+/, '')}/${p}`).href;
const { createWorld } = await import(url('sim/world.ts'));
const { queueCommand, step } = await import(url('sim/step.ts'));
const { aliveCount } = await import(url('sim/fate.ts'));

const DAY = 720, YEAR = DAY * 24, LIMIT = 30 * YEAR;
for (let seed = from; seed <= to; seed++) {
  if (seed % 7 !== 2) continue; // endings.ts：種子 % 7 === 2 是「工業時代起極寒」
  const rnd = (n: number) => ((seed * 2654435761) >>> 0) % n;
  const w = createWorld(seed);
  let coldDay = -1, coldPop = 0, coldFood = 0, firstFamine = -1, famineDays = 0, deaths0 = 0, tensionFromFamine = 0, tensionFromDeaths = 0, tensionFromSmog = 0;
  let t500 = -1;
  while (!w.ending && w.tick < LIMIT) {
    if (w.tick % DAY === 0) {
      const day = w.tick / DAY;
      if (coldDay < 0 && w.era >= 2 && day % 24 === rnd(24)) {
        queueCommand(w, { type: 'temp', value: -10, tick: w.tick });
        coldDay = day; coldPop = aliveCount(w); coldFood = w.granary.food; deaths0 = w.stats.deaths;
      }
      if (help && coldDay >= 0) {
        if (w.granary.food < aliveCount(w) * 10) queueCommand(w, { type: 'drop', food: 500, wood: 200, tick: w.tick });
        if ((day - coldDay) % 6 === 5) queueCommand(w, { type: 'spark', tick: w.tick });
      }
    }
    // 每天 6 點的結算之前先記下當天的條件，和 dailyLife 的緊張度公式對應
    if (w.tick % DAY === 6 * 30 && coldDay >= 0) {
      const famine = w.granary.food === 0;
      if (famine) { famineDays++; tensionFromFamine += 90; if (firstFamine < 0) firstFamine = w.tick / DAY | 0; }
      tensionFromSmog += Math.max(0, ((w.pollution - 300) / 8) | 0);
      const d0 = w.stats.deaths;
      step(w);
      tensionFromDeaths += (w.stats.deaths - d0) * 3;
    } else step(w);
    if (t500 < 0 && w.tension >= 500) t500 = w.tick / DAY | 0;
  }
  const endDay = (w.tick / DAY) | 0;
  console.log([
    `seed ${seed}`, `結局 ${w.ending?.kind ?? '未結束'}@第${endDay}天`,
    `極寒@第${coldDay}天 人口${coldPop} 存糧${coldFood}（人均 ${(coldFood / Math.max(1, coldPop)).toFixed(1)}）`,
    `首次缺糧 ${firstFamine < 0 ? '無' : `第${firstFamine}天（極寒後 ${firstFamine - coldDay} 天）`}`,
    `緊張≥500 ${t500 < 0 ? '無' : `第${t500}天`}`,
    `缺糧 ${famineDays} 天`, `極寒後死亡 ${w.stats.deaths - deaths0}`,
    `緊張來源 饑荒+${tensionFromFamine} 死者+${tensionFromDeaths} 汙染+${tensionFromSmog}`,
  ].join('｜'));
}
