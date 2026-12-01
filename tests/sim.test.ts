import { describe, expect, it } from 'vitest';
import { deserialize, hashWorld, serialize } from '../src/sim/persist.ts';
import { cellOf } from '../src/sim/residents.ts';
import { queueCommand, runTicks, step } from '../src/sim/step.ts';
import { killResident } from '../src/sim/fate.ts';
import { Act, Kind, TICKS_PER_DAY, TICKS_PER_HOUR, type Command, type World } from '../src/sim/types.ts';
import { HOUSE_COST, houseStep, PUBLICS, RENOVATE_COST, renovateStep } from '../src/sim/city.ts';
import { HOUSE_VARIANTS } from '../src/sim/era.ts';
import { hourlyEnvironment } from '../src/sim/env.ts';
import { aliveCount } from '../src/sim/fate.ts';
import { createWorld, HOUSE_COUNT, MAX_HOUSES, MAX_POP, PER_HOUSE } from '../src/sim/world.ts';

const STORM: Command = { tick: TICKS_PER_DAY + 48, type: 'storm', mmPerHour: 14, hours: 16 };
const SHAKE: Command = { tick: TICKS_PER_DAY + 70, type: 'shake' };
const TOTAL = TICKS_PER_DAY * 7;

// 跑一局：指定每批推進幾個 tick（模擬 1× 一次 1 個、512× 一次上千個），回傳最後的雜湊。
function runInBatches(batch: (k: number) => number): string {
  const w = createWorld(42);
  queueCommand(w, { ...STORM }); queueCommand(w, { ...SHAKE });
  let done = 0, k = 0;
  while (done < TOTAL) { const n = Math.min(batch(k++), TOTAL - done); runTicks(w, n); done += n; }
  return hashWorld(w);
}

describe('確定性', () => {
  it('同種子同指令，1×、512× 與不規則批次推進的結果完全相同', () => {
    const one = runInBatches(() => 1);
    expect(runInBatches(() => 1024)).toBe(one);
    expect(runInBatches(k => 1 + ((k * 37) % 200))).toBe(one);
  });

  it('中途存檔再讀檔繼續跑，結果和一路跑到底相同', () => {
    const a = createWorld(7); queueCommand(a, { ...STORM });
    runTicks(a, TOTAL);
    const b = createWorld(7); queueCommand(b, { ...STORM });
    runTicks(b, 300);
    const c = deserialize(serialize(b));
    runTicks(c, TOTAL - 300);
    expect(hashWorld(c)).toBe(hashWorld(a));
  });

  it('用存檔裡的指令紀錄從頭重播，能還原同一個世界', () => {
    const live = createWorld(9);
    // 模擬玩家在不同時間點按下按鈕：指令以「下一個要跑的 tick」為生效時間
    for (let t = 0; t < TOTAL; t++) {
      if (t === 200) queueCommand(live, { tick: live.tick, type: 'storm', mmPerHour: 12, hours: 10 });
      if (t === 333) queueCommand(live, { tick: live.tick, type: 'shake' });
      step(live);
    }
    const replay = createWorld(9);
    for (const cmd of live.cmdLog) queueCommand(replay, { ...cmd });
    runTicks(replay, TOTAL);
    expect(hashWorld(replay)).toBe(hashWorld(live));
  });

  it('不同種子會長出不同的世界', () => {
    expect(hashWorld(createWorld(1))).not.toBe(hashWorld(createWorld(2)));
  });
});

describe('物流帳與移動', () => {
  it('每個 tick 都滿足：收成 = 入倉 + 運送中；穀倉 = 初始 + 入倉 − 吃掉；沒有人站在牆裡或建築裡', () => {
    const w = createWorld(3); queueCommand(w, { ...STORM });
    for (let t = 0; t < TOTAL; t++) {
      step(w);
      const inTransit = w.residents.reduce((s, r) => s + r.carry, 0);
      expect(w.stats.harvested).toBe(w.stats.delivered + inTransit);
      expect(w.granary.food).toBe(w.initialFood + w.stats.delivered - w.stats.eaten);
      for (const r of w.residents) {
        const k = w.kind[cellOf(r)];
        expect(k === Kind.Wall || k === Kind.Building).toBe(false);
      }
    }
  });

  it('同一張工作單不會同時被兩個人領走', () => {
    const w = createWorld(5);
    for (let t = 0; t < TICKS_PER_DAY * 2; t++) {
      step(w);
      const owners = w.residents.filter(r => r.jobId >= 0).map(r => r.jobId);
      expect(new Set(owners).size).toBe(owners.length);
    }
  });
});

describe('因果', () => {
  const findChain = (w: World, kind: string) => {
    const byId = new Map(w.events.map(e => [e.id, e]));
    const chain: string[] = [];
    let e = w.events.find(ev => ev.kind === kind);
    while (e) { chain.push(e.kind); e = byId.get(e.cause); }
    return chain;
  };

  it('暴雨後低地田泡水損失、高地田沒事，年表能從損失一路追回暴雨', () => {
    const w = createWorld(11); queueCommand(w, { ...STORM });
    runTicks(w, TOTAL);
    expect(w.stats.lost[0]).toBeGreaterThan(0);
    expect(w.stats.lost[1]).toBe(0);
    expect(findChain(w, 'loss')).toEqual(['loss', 'flood', 'storm']);
    const loss = w.events.find(e => e.kind === 'loss')!;
    expect(loss.area).toBe(0);
    // 入不敷出的穀倉結算要指回作物損失
    runTicks(w, TICKS_PER_DAY * 2);
    expect(w.events.some(e => e.kind === 'granary' && e.cause === loss.id)).toBe(true);
  });

  it('沒有暴雨就沒有泡水損失', () => {
    const w = createWorld(11);
    runTicks(w, TOTAL);
    expect(w.stats.lost[0] + w.stats.lost[1]).toBe(0);
    expect(w.events.some(e => e.kind === 'flood')).toBe(false);
  });

  it('搖晃玻璃球時所有人停下來抬頭，之後恢復活動', () => {
    const w = createWorld(13);
    runTicks(w, 60);
    queueCommand(w, { tick: w.tick, type: 'shake' });
    step(w);
    expect(w.residents.every(r => r.lookUntil > w.tick)).toBe(true);
    const pos = w.residents.map(r => r.x * 10000 + r.y);
    step(w);
    expect(w.residents.map(r => r.x * 10000 + r.y)).toEqual(pos); // 抬頭期間不移動
    runTicks(w, 12);
    expect(w.residents.some(r => r.moving)).toBe(true);
  });
});

describe('第 3 階段：柴、水、排水溝、照顧田', () => {
  it('柴火帳每個 tick 都平衡：初始 + 砍下 = 柴堆 + 燒掉 + 正在搬的柴', () => {
    const w = createWorld(21);
    for (let t = 0; t < TICKS_PER_DAY * 3; t++) {
      step(w);
      const hauling = w.residents.reduce((s, r) => s + (r.loadKind === 1 ? r.load : 0), 0);
      expect(w.initialWood + w.stats.woodCut).toBe(w.wood + w.stats.woodUsed + hauling);
    }
    expect(w.stats.woodCut).toBeGreaterThan(0);
  });

  it('平常沒有人家缺水，也有人在照顧田', () => {
    const w = createWorld(22);
    runTicks(w, TICKS_PER_DAY * 3);
    expect(w.houses.every(h => h.water > 0)).toBe(true);
    expect(w.stats.waterFetched).toBeGreaterThan(0);
    expect(w.tended.some(t => t > w.tick)).toBe(true);
  });

  it('低地田淹過水之後，居民會開始挖排水溝，溝比原本的地面低', () => {
    const w = createWorld(23); queueCommand(w, { ...STORM });
    runTicks(w, TOTAL);
    expect(w.stats.ditches).toBeGreaterThan(0);
    const dug = w.ditchPlan.filter(c => w.kind[c] === Kind.Ditch);
    expect(dug.length).toBe(w.stats.ditches);
    const fresh = createWorld(23);
    expect(dug.every(c => w.h[c] < fresh.h[c])).toBe(true);
    expect(w.events.some(e => e.kind === 'ditch' && e.cause >= 0)).toBe(true);
  });

  it('沒有淹水就不會挖排水溝', () => {
    const w = createWorld(23);
    runTicks(w, TICKS_PER_DAY * 3);
    expect(w.stats.ditches).toBe(0);
  });
});

describe('第 4 階段：時代與科技', () => {
  it('開局是石器時代，工具棚已蓋好且有 8 人上班，其餘地基還沒動工', () => {
    const w = createWorld(31);
    expect(w.era).toBe(0);
    expect(w.buildings[0].built).toBe(true);
    expect(w.buildings.slice(1).every(b => !b.built)).toBe(true);
    expect(w.residents.filter(r => r.workplace === 0).length).toBe(8);
    expect(w.residents.every(r => r.workplace < 0 || r.age >= 14)).toBe(true);
  });

  it('上班累積研究點；研究點夠了就進入農耕時代、年表記下發明人，並開始蓋工坊', () => {
    const w = createWorld(32);
    runTicks(w, TICKS_PER_DAY);
    expect(w.tech).toBeGreaterThan(0);
    w.tech = 3000; // 直接把研究點補到門檻，驗證進入新時代之後的連鎖反應
    runTicks(w, TICKS_PER_DAY * 3);
    expect(w.era).toBe(1);
    const ev = w.events.find(e => e.kind === 'era')!;
    expect(ev.text).toContain('農耕時代');
    expect(w.inventors.length).toBe(1);
    expect(w.buildings[1].progress).toBeGreaterThan(0);
    expect(w.events.some(e => e.kind === 'build' && e.cause === ev.id)).toBe(true);
  });

  it('施工與工廠用柴也記進柴火帳，帳每個 tick 都平衡', () => {
    const w = createWorld(33);
    w.tech = 3000;
    for (let t = 0; t < TICKS_PER_DAY * 4; t++) {
      step(w);
      const hauling = w.residents.reduce((s, r) => s + (r.loadKind === 1 ? r.load : 0), 0);
      expect(w.initialWood + w.stats.woodCut).toBe(w.wood + w.stats.woodUsed + hauling);
      for (const r of w.residents) {
        const k = w.kind[cellOf(r)];
        expect(k === Kind.Wall || k === Kind.Building).toBe(false);
      }
    }
  });

  it('進入現代時代後有自來水：沒有人家缺水，也不再有打水工作單', () => {
    const w = createWorld(34);
    w.era = 3; w.tech = 0;
    runTicks(w, TICKS_PER_DAY * 2);
    expect(w.houses.every(h => h.water === 40)).toBe(true);
    expect(w.jobs.some(j => j.kind === 'fetch')).toBe(false);
  });

  it('時代推進同樣具確定性：存讀檔後繼續跑，結果和一路跑到底相同', () => {
    const a = createWorld(35); a.tech = 3000; runTicks(a, TICKS_PER_DAY * 3);
    const b = createWorld(35); b.tech = 3000; runTicks(b, TICKS_PER_DAY);
    const c = deserialize(serialize(b)); runTicks(c, TICKS_PER_DAY * 2);
    expect(hashWorld(c)).toBe(hashWorld(a));
  });
});

describe('第 5 階段：生老病死、介入、事件卡、結局', () => {
  it('極寒加上存糧見底會鬧饑荒，有人餓死，死亡事件指回饑荒', () => {
    const w = createWorld(41);
    queueCommand(w, { tick: w.tick, type: 'temp', value: -10 });
    w.granary.food = 0; w.initialFood = 0;
    runTicks(w, TICKS_PER_DAY * 8);
    expect(w.stats.deaths).toBeGreaterThan(0);
    const death = w.events.find(e => e.kind === 'death' && e.text.includes('餓死'))!;
    expect(w.events.find(e => e.id === death.cause)?.kind).toBe('famine');
    expect(w.tension).toBeGreaterThan(0);
  });

  it('投下資源後，穀倉與柴火帳仍然平衡', () => {
    const w = createWorld(42);
    for (let t = 0; t < TICKS_PER_DAY * 2; t++) {
      if (t === 100) queueCommand(w, { tick: w.tick, type: 'drop', food: 500, wood: 200 });
      step(w);
      expect(w.granary.food).toBe(w.initialFood + w.stats.foodDropped + w.stats.delivered - w.stats.eaten);
      const hauling = w.residents.reduce((s, r) => s + (r.loadKind === 1 ? r.load : 0), 0);
      expect(w.initialWood + w.stats.woodDropped + w.stats.woodCut).toBe(w.wood + w.stats.woodUsed + hauling);
    }
    expect(w.stats.foodDropped).toBe(500);
  });

  it('事件卡要到對應時代才會發生；敵國來襲一天後有結果，結果指回來襲事件', () => {
    const w = createWorld(43);
    queueCommand(w, { tick: w.tick, type: 'invade', kind: 'enemy' });
    step(w);
    expect(w.invasion).toBeNull();
    expect(w.events.some(e => e.kind === 'invade-no')).toBe(true);
    w.era = 3;
    queueCommand(w, { tick: w.tick, type: 'invade', kind: 'enemy' });
    runTicks(w, 40);
    expect(w.residents.some(r => r.act === Act.Defend)).toBe(true);
    runTicks(w, TICKS_PER_DAY * 2);
    expect(w.invasion).toBeNull();
    const inv = w.events.find(e => e.kind === 'invade')!;
    const result = w.events.find(e => (e.kind === 'repelled' || e.kind === 'ending') && e.cause === inv.id);
    expect(result).toBeDefined();
  });

  it('結局之後時間停止；人口跌破 5 人就是文明消亡', () => {
    const w = createWorld(44);
    for (const r of w.residents.slice(3)) killResident(w, r, '測試');
    runTicks(w, TICKS_PER_HOUR * 2);
    expect(w.ending?.kind).toBe('extinct');
    const t = w.tick;
    runTicks(w, 100);
    expect(w.tick).toBe(t);
  });

  it('有人過世後，有空位的人家會生小孩，小孩跟著家族姓', () => {
    const w = createWorld(45);
    const gone = w.residents.filter(r => r.home < 10 && r.age >= 50);
    gone.forEach(r => killResident(w, r, '測試'));
    runTicks(w, TICKS_PER_DAY * 20);
    expect(w.stats.births).toBeGreaterThan(0);
    const baby = w.residents.find(r => r.alive && r.age === 0)!;
    const family = w.residents.filter(r => r.alive && r.home === baby.home && r !== baby);
    expect(family.some(r => r.name[0] === baby.name[0])).toBe(true);
  });

  it('含第 5 階段指令的對局，用指令紀錄重播得到同一個世界', () => {
    const live = createWorld(46);
    for (let t = 0; t < TICKS_PER_DAY * 3; t++) {
      if (t === 50) queueCommand(live, { tick: live.tick, type: 'temp', value: 6 });
      if (t === 300) queueCommand(live, { tick: live.tick, type: 'spark' });
      if (t === 600) queueCommand(live, { tick: live.tick, type: 'drain' });
      if (t === 900) queueCommand(live, { tick: live.tick, type: 'purify' });
      step(live);
    }
    const replay = createWorld(46);
    for (const c of live.cmdLog) queueCommand(replay, { ...c });
    runTicks(replay, TICKS_PER_DAY * 3);
    expect(hashWorld(replay)).toBe(hashWorld(live));
  });
});

describe('第 6 階段：人口上限 402 與城市擴建', () => {
  // richWorld：存糧充足的世界（初始存糧一起改，穀倉帳才平衡）
  const richWorld = (seed: number, food = 20000) => { const w = createWorld(seed); w.granary.food = food; w.initialFood = food; return w; };

  it('開局 34 間房 204 人；另外預留 33 塊建地，開局就不能走、不長樹，上限 402 人', () => {
    const w = createWorld(61);
    expect(w.houses.length).toBe(HOUSE_COUNT);
    expect(w.residents.length).toBe(HOUSE_COUNT * PER_HOUSE);
    expect(w.lots.length).toBe(MAX_HOUSES - HOUSE_COUNT);
    expect(MAX_POP).toBe(402);
    for (const l of w.lots) {
      expect(l.started).toBe(false);
      for (let k = 0; k < 4; k++) expect(w.kind[l.cell + (k & 1) + (k >> 1) * 96]).toBe(Kind.Building);
      expect(w.kind[l.door] === Kind.Building || w.kind[l.door] === Kind.Wall).toBe(false);
    }
  });

  it('床位不夠、存糧夠時動工蓋房；蓋好後有年輕人分家搬進去；柴火帳平衡、沒有人站在建築裡', () => {
    const w = richWorld(62);
    let sawJob = false;
    for (let t = 0; t < TICKS_PER_DAY * 3; t++) {
      step(w);
      if (w.jobs.some(j => j.kind === 'house')) sawJob = true;
      const hauling = w.residents.reduce((s, r) => s + (r.loadKind === 1 ? r.load : 0), 0);
      expect(w.initialWood + w.stats.woodCut).toBe(w.wood + w.stats.woodUsed + hauling);
      for (const r of w.residents) if (r.alive) expect(w.kind[cellOf(r)] === Kind.Building || w.kind[cellOf(r)] === Kind.Wall).toBe(false);
    }
    expect(sawJob).toBe(true);
    expect(w.houses.length).toBeGreaterThan(HOUSE_COUNT);
    const first = w.lots[0];
    expect(first.house).toBe(HOUSE_COUNT);
    expect(first.progress).toBe(HOUSE_COST);
    const movers = w.residents.filter(r => r.alive && r.home === HOUSE_COUNT);
    expect(movers.length).toBeGreaterThan(0);
    expect(movers.every(r => r.age >= 18 && r.age <= 40)).toBe(true);
    expect(w.events.some(e => e.kind === 'house-built')).toBe(true);
  });

  it('存糧少時不蓋房（存糧 < 人口 × 15）', () => {
    const w = createWorld(63);
    runTicks(w, TICKS_PER_DAY * 2);
    expect(w.lots.every(l => !l.started)).toBe(true);
    expect(w.houses.length).toBe(HOUSE_COUNT);
  });

  it('房子蓋滿 67 間、存糧充足時，人口突破 204，但不會超過 402', () => {
    const w = richWorld(64, 1_000_000);
    w.wood = 100000; w.initialWood = 100000;
    // 直接把 33 塊建地蓋好（略過施工過程，只測人口上限）
    w.lots.forEach((l, k) => { l.started = true; for (let n = 0; n < HOUSE_COST; n++) houseStep(w, k, w.residents[0]); });
    expect(w.houses.length).toBe(MAX_HOUSES);
    runTicks(w, TICKS_PER_DAY * 30);
    const alive = aliveCount(w);
    expect(alive).toBeGreaterThan(HOUSE_COUNT * PER_HOUSE);
    expect(alive).toBeLessThanOrEqual(MAX_POP);
    expect(w.residents.length).toBeLessThanOrEqual(MAX_POP);
    for (let hi = 0; hi < w.houses.length; hi++) expect(w.residents.filter(r => r.alive && r.home === hi).length).toBeLessThanOrEqual(PER_HOUSE);
  });

  it('蓋房與人口成長同樣具確定性：施工中存讀檔後繼續跑，結果和一路跑到底相同', () => {
    const a = richWorld(65); runTicks(a, TICKS_PER_DAY * 3);
    const b = richWorld(65); runTicks(b, TICKS_PER_HOUR * 9);
    expect(b.lots[0].started).toBe(true);
    const c = deserialize(serialize(b)); runTicks(c, TICKS_PER_DAY * 3 - TICKS_PER_HOUR * 9);
    expect(hashWorld(c)).toBe(hashWorld(a));
  });
});

describe('第 6-2 段：換時代改建、公共建築、道路鋪面', () => {
  const richWorld = (seed: number, food = 20000, wood = 5000) => {
    const w = createWorld(seed); w.granary.food = food; w.initialFood = food; w.wood = wood; w.initialWood = wood; return w;
  };

  it('開局房子都是石器樣式，樣式編號在該時代的種類數以內', () => {
    const w = createWorld(71);
    expect(w.houses.every(h => h.style === 0 && h.renov === -1 && h.variant >= 0 && h.variant < HOUSE_VARIANTS[0])).toBe(true);
    expect(new Set(w.houses.map(h => h.variant)).size).toBeGreaterThan(1);
  });

  it('進入新時代後由編號小的房子開始一次改建一間；柴火帳平衡、沒有人站在建築裡', () => {
    const w = richWorld(72);
    w.era = 1;
    for (let t = 0; t < TICKS_PER_DAY * 2; t++) {
      step(w);
      expect(w.houses.filter(h => h.renov >= 0).length).toBeLessThanOrEqual(1);
      const hauling = w.residents.reduce((s, r) => s + (r.loadKind === 1 ? r.load : 0), 0);
      expect(w.initialWood + w.stats.woodCut).toBe(w.wood + w.stats.woodUsed + hauling);
      for (const r of w.residents) if (r.alive) expect(w.kind[cellOf(r)] === Kind.Building || w.kind[cellOf(r)] === Kind.Wall).toBe(false);
    }
    const done = w.houses.filter(h => h.style === 1);
    expect(done.length).toBeGreaterThan(2);
    expect(w.houses[0].style).toBe(1); // 由內往外：第 0 間（離廣場最近）先改
    expect(done.every(h => h.variant < HOUSE_VARIANTS[1])).toBe(true);
    expect(w.events.some(e => e.kind === 'renovate-plan' && e.cause === w.eraEvent)).toBe(true);
  });

  it('改建前兩個工時是拆除，不用柴', () => {
    // 直接呼叫一個工時的效果：跑 tick 的話，砍柴的人會把柴送回來，測不出「沒柴」的情況
    const w = richWorld(73);
    w.era = 1; w.wood = 0; w.initialWood = 0;
    const h = w.houses[0], who = w.residents[0];
    h.renov = 0;
    renovateStep(w, 0, who); renovateStep(w, 0, who);
    expect(h.renov).toBe(2);
    expect(w.stats.woodUsed).toBe(0);
    renovateStep(w, 0, who);
    expect(h.renov).toBe(2); // 拆完了，沒柴就停在這裡
    w.wood = 3;
    renovateStep(w, 0, who);
    expect(h.renov).toBe(3);
    expect(w.stats.woodUsed).toBe(3);
    for (let n = 3; n < RENOVATE_COST; n++) { w.wood = 3; renovateStep(w, 0, who); }
    expect(h.renov).toBe(-1);
    expect(h.style).toBe(1);
  });

  it('人口與時代到了才蓋公共建築：學校、市集；工業時代人口 300 以上再蓋診所', () => {
    const w = richWorld(74, 1_000_000, 100000);
    w.era = 1;
    w.lots.forEach((l, k) => { l.started = true; for (let n = 0; n < HOUSE_COST; n++) houseStep(w, k, w.residents[0]); });
    runTicks(w, TICKS_PER_DAY * 30);
    const built = w.publics.filter(p => p.built).map(p => PUBLICS[p.type].name);
    expect(built).toContain('學校');
    expect(aliveCount(w) < PUBLICS[1].pop || built.includes('市集')).toBe(true);
    expect(built).not.toContain('診所'); // 還在農耕時代
    expect(w.events.some(e => e.kind === 'public-built')).toBe(true);
  });

  it('常走的路依時代鋪路：農耕碎石，現代升級成柏油，年表各記一筆', () => {
    const w = createWorld(75);
    const cell = w.houses[0].door;
    w.era = 1; w.foot[cell] = 3900;
    runTicks(w, TICKS_PER_DAY);
    expect(w.paved[cell]).toBe(1);
    w.era = 3;
    runTicks(w, TICKS_PER_DAY);
    expect(w.paved[cell]).toBe(3);
    expect(w.events.filter(e => e.kind === 'pave').length).toBe(2);
  });

  it('改建中存讀檔後繼續跑，結果和一路跑到底相同', () => {
    const a = richWorld(76); a.era = 2; runTicks(a, TICKS_PER_DAY * 2);
    const b = richWorld(76); b.era = 2; runTicks(b, TICKS_PER_HOUR * 10);
    expect(b.houses.some(h => h.renov >= 0)).toBe(true);
    const c = deserialize(serialize(b)); runTicks(c, TICKS_PER_DAY * 2 - TICKS_PER_HOUR * 10);
    expect(hashWorld(c)).toBe(hashWorld(a));
  });
});

describe('第 6-4 段：季節、溫室、穀倉損耗', () => {
  // growthAt：在指定的日子正午，讓一塊含水適中、沒人照顧的田長一小時，回傳長了多少
  const growthAt = (day: number, temp = 0, era = 0) => {
    const w = createWorld(81);
    const cell = w.kind.findIndex(k => k === Kind.Field);
    w.tick = day * TICKS_PER_DAY + 12 * TICKS_PER_HOUR; w.temp = temp; w.era = era;
    w.crop[cell] = 100; w.m[cell] = 50; w.w[cell] = 0; w.tended[cell] = 0;
    hourlyEnvironment(w);
    return { g: w.crop[cell] - 100, w };
  };

  it('夏天作物長得比春天快，冬天比較慢', () => {
    expect(growthAt(2).g).toBe(8);   // 春
    expect(growthAt(8).g).toBe(9);   // 夏 +1
    expect(growthAt(20).g).toBe(6);  // 冬 −2
  });

  it('極寒時，工業時代起有溫室，寒害依時代減輕；第一次搭溫室記進年表', () => {
    expect(growthAt(2, -10, 0).g).toBe(1);   // 石器：寒害全吃，8 − 7
    expect(growthAt(2, -10, 2).g).toBe(3);   // 工業：7 × 0.7 ≈ 5
    expect(growthAt(2, -10, 4).g).toBe(5);   // 太空：7 × 0.4 ≈ 3
    expect(growthAt(2, 10, 4).g).toBe(1);    // 熱浪不受溫室影響
    const { w } = growthAt(2, -10, 2);
    expect(w.events.filter(e => e.kind === 'greenhouse').length).toBe(1);
  });

  it('存糧超過每人 20 份的部分每天會壞掉一些，物流帳每個 tick 都平衡', () => {
    const w = createWorld(82);
    w.granary.food = 30000; w.initialFood = 30000;
    for (let t = 0; t < TICKS_PER_DAY * 3; t++) {
      step(w);
      expect(w.granary.food).toBe(w.initialFood + w.stats.foodDropped + w.stats.delivered - w.stats.eaten - w.stats.spoiled);
    }
    expect(w.stats.spoiled).toBeGreaterThan(0);
    expect(w.events.filter(e => e.kind === 'spoil').length).toBe(1);
  });

  it('存糧在每人 20 份以下完全不壞', () => {
    const w = createWorld(83);
    runTicks(w, TICKS_PER_DAY * 3);
    expect(w.granary.food).toBeLessThan(aliveCount(w) * 20);
    expect(w.stats.spoiled).toBe(0);
  });
});
