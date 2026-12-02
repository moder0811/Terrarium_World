// T6 第一段：地震（SPEC 第 9 節）。只新增測試，不改 tests/v2.test.ts 既有的斷言。
import { describe, expect, it } from 'vitest';
import { TICKS_PER_DAY, TICKS_PER_HOUR } from '../src/v2/sim/consts.ts';
import { QUAKE_RADIUS, triggerQuake } from '../src/v2/sim/disaster.ts';
import { Use } from '../src/v2/sim/town.ts';
import { Act, createWorld, deserialize, getStatic, hashWorld, runTicks, serialize, siteSnapshot, SITE_RUBBLE, type World } from '../src/v2/sim/world.ts';

const H = TICKS_PER_HOUR;

// shilin：震央放在士林夜市（慈諴宮）的格子，房子最密的地方。
function shilin(): [number, number] {
  const st = getStatic(), s = st.town.sites[st.landmarks.temple];
  return [s.x + 1, s.y + 1];
}

// quakeAt：開局跑到第 2 天上午 10 點（大家醒著、在外面）再震，回傳世界與地震紀錄。
function quakeAt(seed = 1, mag = 2): { w: World; q: ReturnType<typeof triggerQuake> } {
  const w = createWorld(seed);
  runTicks(w, TICKS_PER_DAY + 10 * H - w.tick);
  const [x, y] = shilin();
  const q = triggerQuake(getStatic(), w, x, y, mag);
  return { w, q };
}

describe('V2 天災：地震（T6）', () => {
  it('震央附近有房子倒塌與震裂、有人受傷；範圍外的房子都沒事，田與地標不倒', () => {
    const { w, q } = quakeAt();
    const st = getStatic(), R = QUAKE_RADIUS[2];
    expect(q.collapsed.length).toBeGreaterThan(3);
    expect(q.cracked).toBeGreaterThan(0);
    expect(q.hurt.length).toBeGreaterThan(0);
    st.town.sites.forEach((s, i) => {
      const dx = s.x + s.w / 2 - q.x, dy = s.y + s.d / 2 - q.y;
      if (dx * dx + dy * dy >= R * R) expect(w.ruin[i]).toBe(0);
      if (s.use === Use.Field || s.use === Use.Landmark) expect(w.ruin[i]).toBe(0);
    });
    // 建築快照把倒塌標成瓦礫，畫面才畫得出來
    const a = siteSnapshot(w);
    for (const i of q.collapsed) expect(a[i * 3 + 2]).toBe(SITE_RUBBLE);
  });

  it('受傷的人坐在倒塌的房子前；附近其他人跑去避難；年表第一筆寫出倒塌與受傷人數', () => {
    const { w, q } = quakeAt();
    for (const k of q.hurt) { const p = w.people[k]; expect(p.act).toBe(Act.Hurt); expect(p.hurt).toBe(1); expect(q.collapsed).toContain(p.at); }
    expect(w.people.filter(p => p.act === Act.Flee).length).toBeGreaterThan(20);
    const c = w.chronicle.find(e => e.id === q.id)!;
    expect(c.kind).toBe('quake');
    expect(c.text).toContain(`倒了 ${q.collapsed.length} 棟`);
    expect(c.text).toContain(`${q.hurt.length} 人受傷`);
    expect(c.text).not.toMatch(/死|罹難|失蹤/);   // 玩具感：只有受傷，沒有死亡
  });

  it('4 小時後救護車把傷者送到救護站；隔天休息完回家；年表的救援、重建、完成都指回地震那筆', () => {
    const { w, q } = quakeAt();
    runTicks(w, 4 * H + 2);
    for (const k of q.hurt) { const p = w.people[k]; expect(p.hurt).toBe(2); expect(p.at).toBe(q.shelter); }
    runTicks(w, 30 * TICKS_PER_DAY);
    for (const k of q.hurt) expect(w.people[k].hurt).toBe(0);
    const kids = w.chronicle.filter(e => e.cause === q.id).map(e => e.kind);
    expect(kids).toEqual(['quake:rescue', 'quake:rebuild', 'quake:done']);
  });

  it('倒塌的房子隔天開始搭鷹架、30 天內全部重建好，換成當下年代的樣式；房子倒了的人晚上睡在避難處', () => {
    const { w, q } = quakeAt();
    const homeless = w.people.filter(p => q.collapsed.includes(p.home)).map(p => p.id);
    expect(homeless.length).toBeGreaterThan(0);
    // 當晚凌晨 3 點：房子倒了的人都不在自己的瓦礫裡過夜
    runTicks(w, TICKS_PER_DAY - 10 * H + 3 * H);
    for (const k of homeless) expect(w.people[k].at === w.people[k].home && w.people[k].ri < 0 && w.people[k].act === Act.Sleep).toBe(false);
    expect(q.collapsed.some(i => w.renov[i] > 0)).toBe(true);
    runTicks(w, 30 * TICKS_PER_DAY);
    for (const i of q.collapsed) { expect(w.ruin[i]).toBe(0); expect(w.style[i]).toBe(w.era); }
    expect(q.stage).toBe(3);
  });

  it('確定性：同種子同時間同震央，兩局結果相同；重建期間存檔再讀檔，結果和一路跑到底相同', () => {
    const a = quakeAt(3).w, b = quakeAt(3).w;
    runTicks(a, 5 * TICKS_PER_DAY); runTicks(b, 5 * TICKS_PER_DAY);
    expect(hashWorld(a)).toBe(hashWorld(b));
    const c = deserialize(serialize(b));
    runTicks(b, 3 * TICKS_PER_DAY); runTicks(c, 3 * TICKS_PER_DAY);
    expect(hashWorld(c)).toBe(hashWorld(b));
    // 地震真的改變了世界：和沒震的同種子世界不同
    const d = createWorld(3); runTicks(d, a.tick - d.tick);
    expect(hashWorld(d)).not.toBe(hashWorld(a));
  });

  it('級數越大，倒的房子越多', () => {
    const n = [1, 2, 3].map(m => quakeAt(1, m).q.collapsed.length);
    expect(n[0]).toBeLessThan(n[1]);
    expect(n[1]).toBeLessThan(n[2]);
  });
});
