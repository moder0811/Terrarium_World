// -*- coding: utf-8 -*-
// V2「平行台北」S4 生活圈與作息的驗收測試（SPEC V2.4 第 7.1、7.2 節）。
// 跑 3 個遊戲日，統計每小時的戶外人數與在路上的人數、抽 20 位居民的圈外移動次數、白天士林街上移動的人是不是短程。
import { describe, expect, it } from 'vitest';
import { MAP_W, TICKS_PER_DAY, TICKS_PER_HOUR } from '../src/v2/sim/consts.ts';
import { DISTRICTS } from '../src/v2/sim/layout.ts';
import { Act, createWorld, getStatic, inCircle, makeSnapshot, runTicks, SNAP_STRIDE, step } from '../src/v2/sim/world.ts';

const DAYS = 3, H = TICKS_PER_HOUR;

// runStats：從第 1 天 0 點起跑 DAYS 天，回傳三項統計。
function runStats(seed: number) {
  const st = getStatic(), w = createWorld(seed);
  runTicks(w, TICKS_PER_DAY - w.tick);
  const outdoor = new Array(24).fill(0), walking = new Array(24).fill(0);
  const sample = Array.from({ length: 20 }, (_, i) => (i * 29) % w.people.length);
  const trips = new Map<number, number>(), lastAt = new Map(w.people.map(p => [p.id, p.at])), lastAct = new Map(w.people.map(p => [p.id, p.act as number]));
  // 被街頭事件叫去、地震避難或受傷造成的移動，以及事後回來的那一趟，都不算日常的圈外移動（S5 的事件連動）
  const special = (a: number) => a === Act.Flee || a === Act.Event || a === Act.Hurt;
  const shilin = DISTRICTS.findIndex(d => d.key === 'shilin');
  let moving = 0, short = 0;
  for (let t = 0; t < DAYS * TICKS_PER_DAY; t++) {
    step(w);
    // 一趟新的移動：所在建築換了。起點或終點在生活圈外就算一趟圈外移動
    for (const p of w.people) {
      const from = lastAt.get(p.id)!, prevAct = lastAct.get(p.id)!;
      lastAct.set(p.id, p.act);
      if (p.at === from) continue;
      lastAt.set(p.id, p.at);
      if (sample.includes(p.id) && !special(p.act) && !special(prevAct) && (!inCircle(st, p, from) || !inCircle(st, p, p.at))) trips.set(p.id, (trips.get(p.id) ?? 0) + 1);
    }
    const tod = w.tick % TICKS_PER_DAY;
    if (tod % H) continue;
    const h = tod / H, snap = makeSnapshot(w).people;
    for (let k = 0; k < w.people.length; k++) {
      const flag = snap[k * SNAP_STRIDE + 3];
      if (flag !== 2) outdoor[h]++;      // 戶外 = 走在路上 + 在戶外做事
      if (flag === 1) walking[h]++;
    }
    // 白天（10–16 點）走在士林的人，起點與終點都在自己的生活圈裡就是短程
    if (h >= 10 && h <= 16) for (const p of w.people) {
      if (p.ri < 0) continue;
      const x = (p.x / 256) | 0, y = (p.y / 256) | 0;
      if (st.map.district[y * MAP_W + x] !== shilin) continue;
      moving++;
      if (inCircle(st, p, p.from) && inCircle(st, p, p.at)) short++;
    }
  }
  return { outdoor: outdoor.map(v => v / DAYS), walking: walking.map(v => v / DAYS), sample, trips, moving, short, pop: w.people.length };
}

describe('V2 生活圈與作息（S4）', () => {
  const s = runStats(71);
  const avg = (arr: number[], ...hs: number[]) => hs.reduce((a, h) => a + arr[h], 0) / hs.length;

  it('白天士林街上移動的人，八成以上是生活圈內的短程移動', () => {
    expect(s.moving).toBeGreaterThan(100);
    expect(s.short / s.moving).toBeGreaterThanOrEqual(0.8);
  });

  it('抽 20 位居民，圈外的移動每人每天不超過 2 趟', () => {
    for (const id of s.sample) expect((s.trips.get(id) ?? 0) / DAYS, `居民 ${id}`).toBeLessThanOrEqual(2);
  });

  it('日出夜歸：在路上的人早上 7–9 點、傍晚 17–19 點各有一個高峰', () => {
    expect(avg(s.walking, 7, 8)).toBeGreaterThan(avg(s.walking, 5, 6));
    expect(avg(s.walking, 7, 8)).toBeGreaterThan(avg(s.walking, 10, 11));
    expect(avg(s.walking, 17, 18)).toBeGreaterThan(avg(s.walking, 14, 15));
    expect(avg(s.walking, 17, 18)).toBeGreaterThan(avg(s.walking, 21, 22));
  });

  it('戶外人數 12–14 點有午間低谷，23–05 點接近零', () => {
    expect(avg(s.outdoor, 12, 13)).toBeLessThan(avg(s.outdoor, 10, 11) * 0.8);
    expect(avg(s.outdoor, 12, 13)).toBeLessThan(avg(s.outdoor, 15, 16) * 0.8);
    for (const h of [23, 0, 1, 2, 3, 4]) expect(s.outdoor[h], `${h} 點`).toBeLessThanOrEqual(s.pop * 0.03);
  });
});
