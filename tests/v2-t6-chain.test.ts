// T6 連鎖災害（2026-12-02）：大地震後停電、起火、瓦礫擋路，各自結束時寫一筆年表並以「前情」指回地震。只新增測試。
import { describe, expect, it } from 'vitest';
import { TICKS_PER_DAY, TICKS_PER_HOUR } from '../src/v2/sim/consts.ts';
import { CLEAR_H, FIRE_H, outageHours, toM10, triggerQuake } from '../src/v2/sim/disaster.ts';
import { createWorld, getStatic, runTicks, type World } from '../src/v2/sim/world.ts';

const H = TICKS_PER_HOUR;
function setup(): [World, number, number] {
  const w = createWorld(1);
  runTicks(w, TICKS_PER_DAY + 10 * H - w.tick);
  const st = getStatic(), s = st.town.sites[st.landmarks.temple];
  return [w, s.x + 1, s.y + 1];
}

describe('V2 連鎖災害', () => {
  it('規模 4.5 沒有連鎖災害；規模 8 會停電、起火、瓦礫擋路，年表寫出來', () => {
    const [a, x, y] = setup();
    const small = triggerQuake(getStatic(), a, x, y, 4.5);
    expect(small.outR).toBe(0);
    expect(small.fires.length + small.blocked.length).toBe(0);
    const [b] = setup();
    const big = triggerQuake(getStatic(), b, x, y, 8);
    expect(big.outR).toBeGreaterThan(0);
    expect(big.outUntil - big.tick).toBe(outageHours(toM10(8)) * H);
    expect(big.fires.length).toBeGreaterThan(0);
    expect(big.blocked.length).toBeGreaterThan(0);
    for (const i of [...big.fires, ...big.blocked]) expect(big.collapsed).toContain(i);   // 都發生在倒塌的房子
    const c = b.chronicle.find(e => e.id === big.id)!;
    expect(c.text).toContain('火警');
    expect(c.text).toContain('停電');
  });

  it('停電時數隨規模增加；火 3 小時撲滅、路 6 小時清通、電到時恢復，三筆年表都以前情指回地震', () => {
    expect(outageHours(toM10(9))).toBeGreaterThan(outageHours(toM10(7)));
    expect(outageHours(toM10(7))).toBeGreaterThan(outageHours(toM10(6)));
    const [w, x, y] = setup();
    const q = triggerQuake(getStatic(), w, x, y, 8);
    runTicks(w, Math.max(FIRE_H, CLEAR_H, outageHours(toM10(8))) * H + 2);
    const kids = w.chronicle.filter(e => e.after === q.id).map(e => e.kind).sort();
    expect(kids).toEqual(['quake:fire', 'quake:power', 'quake:road']);
    expect(q.fx).toBe(7);
  });
});
