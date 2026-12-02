// T6 地震分級（2026-12-02）：規模 → 震度 → 依年代耐震度決定災情；連震不留永久瓦礫。只新增測試，不改既有斷言。
import { describe, expect, it } from 'vitest';
import { TICKS_PER_DAY, TICKS_PER_HOUR } from '../src/v2/sim/consts.ts';
import { feltRadius, intensityAt, intLabel, toM10, triggerQuake } from '../src/v2/sim/disaster.ts';
import { createWorld, getStatic, runTicks, type World } from '../src/v2/sim/world.ts';

const H = TICKS_PER_HOUR;

// worldAt：開局跑到第 2 天的某個鐘點。
function worldAt(hour: number, seed = 1): World {
  const w = createWorld(seed);
  runTicks(w, TICKS_PER_DAY + hour * H - w.tick);
  return w;
}
// center：士林夜市（慈諴宮）的格子。
function center(): [number, number] {
  const st = getStatic(), s = st.town.sites[st.landmarks.temple];
  return [s.x + 1, s.y + 1];
}

describe('V2 地震分級', () => {
  it('震度隨距離遞減、規模越大有感範圍越大；震度名稱照台灣分級', () => {
    const m = toM10(7);
    expect(intensityAt(m, 0)).toBeGreaterThan(intensityAt(m, 20));
    expect(intensityAt(m, feltRadius(m))).toBe(0);
    expect(feltRadius(toM10(9))).toBeGreaterThan(feltRadius(toM10(7)));
    expect([intLabel(70), intLabel(62), intLabel(57), intLabel(52), intLabel(47), intLabel(40), intLabel(30), intLabel(10)])
      .toEqual(['7', '6強', '6弱', '5強', '5弱', '4', '3', '2']);
    expect(toM10(2)).toBe(63);   // 舊的遊戲級數 2 對應規模 6.3
  });

  it('規模 4.5：房子都不倒也不裂，年表寫「嚇了一跳」並寫出規模與震度', () => {
    const w = worldAt(10), [x, y] = center();
    const q = triggerQuake(getStatic(), w, x, y, 4.5);
    expect(q.collapsed.length).toBe(0);
    expect(q.cracked).toBe(0);
    const c = w.chronicle.find(e => e.id === q.id)!;
    expect(c.text).toContain('規模 4.5');
    expect(c.text).toContain(`最大震度 ${q.maxInt} 級`);
    expect(c.text).toContain('嚇了一跳');
  });

  it('規模越大倒越多：5 < 7 < 9', () => {
    const n = [5, 7, 9].map(m => { const w = worldAt(10), [x, y] = center(); return triggerQuake(getStatic(), w, x, y, m).collapsed.length; });
    expect(n[0]).toBeLessThan(n[1]);
    expect(n[1]).toBeLessThan(n[2]);
  });

  it('耐震度依年代：同一場規模 7，全部換成現代建築時倒的比戰後紅磚少', () => {
    const [x, y] = center();
    const a = worldAt(10), b = worldAt(10);
    for (let i = 0; i < b.style.length; i++) if (b.style[i] >= 0) b.style[i] = 4;
    const old = triggerQuake(getStatic(), a, x, y, 7).collapsed.length;
    const modern = triggerQuake(getStatic(), b, x, y, 7).collapsed.length;
    expect(old).toBeGreaterThan(10);
    expect(modern).toBeLessThan(old / 2);
  });

  it('餘震：已經震裂的房子，同一場地震倒得比完好的房子多', () => {
    const [x, y] = center();
    const a = worldAt(10), b = worldAt(10);
    for (let i = 0; i < b.ruin.length; i++) b.ruin[i] = 1;
    const intact = triggerQuake(getStatic(), a, x, y, 6.5).collapsed.length;
    const cracked = triggerQuake(getStatic(), b, x, y, 6.5).collapsed.length;
    expect(cracked).toBeGreaterThan(intact);
  });

  it('半夜大家在家，同一場規模 8 受傷的人比白天多', () => {
    const [x, y] = center();
    const day = triggerQuake(getStatic(), worldAt(10), x, y, 8).hurt.length;
    const night = triggerQuake(getStatic(), worldAt(3), x, y, 8).hurt.length;
    expect(night).toBeGreaterThan(day);
  });

  it('連震 12 次（地震紀錄只留 8 次）：60 天內所有瓦礫都重建完成', () => {
    const st = getStatic(), w = worldAt(10), [x, y] = center();
    let fell = 0;
    for (let k = 0; k < 12; k++) { fell += triggerQuake(st, w, x + (k % 4) * 25 - 40, y + ((k / 4) | 0) * 25 - 25, 7).collapsed.length; runTicks(w, 5); }
    expect(w.quakes.length).toBe(8);
    expect(fell).toBeGreaterThan(40);
    runTicks(w, 60 * TICKS_PER_DAY);
    expect(w.ruin.filter(r => r === 2).length).toBe(0);
  });
});
