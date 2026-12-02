// -*- coding: utf-8 -*-
// V2「平行台北」S5 事件連動的驗收測試（SPEC V2.4 第 8.5 節）：
// 街頭事件附近的真正居民會轉頭看、好奇的走過去圍觀、膽小的避開；事件結束後圍觀的人散開；地震後有人走到瓦礫前看。
import { afterAll, describe, expect, it } from 'vitest';
import { FP, MAP_W, TICKS_PER_DAY, TICKS_PER_HOUR } from '../src/v2/sim/consts.ts';
import { triggerQuake } from '../src/v2/sim/disaster.ts';
import { reactLog, Temper, temperOf, WATCH_MAX } from '../src/v2/sim/events.ts';
import { siteCenter } from '../src/v2/sim/town.ts';
import { Act, createWorld, getStatic, runTicks, step } from '../src/v2/sim/world.ts';

const H = TICKS_PER_HOUR;
afterAll(() => { reactLog.fn = undefined; });

describe('V2 事件連動（S5）', () => {
  it('性格分布：約四成好奇、三成五普通、兩成五膽小', () => {
    const n = [0, 0, 0];
    for (let id = 0; id < 600; id++) n[temperOf(id)]++;
    expect(n[Temper.Curious] / 600).toBeGreaterThan(0.3);
    expect(n[Temper.Normal] / 600).toBeGreaterThan(0.25);
    expect(n[Temper.Timid] / 600).toBeGreaterThan(0.15);
  });

  it('事件開始後 1 小時內，現場 40 公尺內醒著的居民至少一半轉頭或走過去；圍觀不超過上限；結束後 20 分鐘內都散開', () => {
    const st = getStatic(), w = createWorld(81);
    const how = new Map<string, string>();   // `${事件}:${居民}` → 反應
    reactLog.fn = (p, e, h) => how.set(`${e}:${p}`, h);
    const near = new Map<number, Set<number>>();   // 事件 → 開始後 1 小時內出現在 40 公尺內、醒著、不是主角的居民
    const watchedBy = new Map<number, Set<number>>();
    let maxWatch = 0, checked = 0;
    for (let t = 0; t < TICKS_PER_DAY * 3; t++) {
      step(w);
      for (const e of w.street) {
        const c = siteCenter(st.town.sites[e.site]), cx = (c % MAP_W) * FP + FP / 2, cy = ((c / MAP_W) | 0) * FP + FP / 2;
        if (w.tick >= e.start && w.tick < Math.min(e.end, e.start + H)) {
          const set = near.get(e.id) ?? new Set<number>(); near.set(e.id, set);
          for (const p of w.people) {
            if (p.act === Act.Sleep || p.evt === e.id || e.roles.includes(p.id) || p.act === Act.Flee || p.act === Act.Hurt) continue;
            if (Math.hypot(p.x - cx, p.y - cy) / FP * 4 <= 40) set.add(p.id);
          }
        }
        if (w.tick >= e.start && w.tick < e.end) {
          const ws = w.people.filter(p => p.act === Act.Watch && p.at === e.site);
          maxWatch = Math.max(maxWatch, ws.length);
          const s = watchedBy.get(e.id) ?? new Set<number>(); watchedBy.set(e.id, s);
          for (const p of ws) s.add(p.id);
        }
        // 結束後 10 個 tick（20 遊戲分鐘）：圍觀過這件事的人都不在現場圍觀這件事了
        // （夜市、廟口這類固定地點可能接著有下一件事，改看下一件的人 seen 會換成新事件，不算沒散開）
        if (w.tick === e.end + 10) {
          checked++;
          for (const id of watchedBy.get(e.id) ?? []) {
            const p = w.people[id];
            expect(p.act === Act.Watch && p.at === e.site && p.seen === e.id, `事件 ${e.id} 的圍觀者 ${id} 還沒散開`).toBe(false);
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(5);
    expect(maxWatch).toBeLessThanOrEqual(WATCH_MAX);
    let events = 0;
    for (const [eid, set] of near) {
      if (set.size < 4) continue;   // 附近不到 4 個人（深夜、山上）不判斷
      events++;
      const reacted = [...set].filter(id => { const h = how.get(`${eid}:${id}`); return h === 'look' || h === 'watch'; }).length;
      expect(reacted / set.size, `事件 ${eid}：${reacted}/${set.size}`).toBeGreaterThanOrEqual(0.5);
    }
    expect(events).toBeGreaterThan(3);
    expect([...watchedBy.values()].some(s => s.size > 0)).toBe(true);   // 真的有人走過去圍觀
  });

  it('地震避難結束後的 2 小時內，有人走到倒塌的房子前圍觀，之後散開', () => {
    const st = getStatic(), w = createWorld(82);
    runTicks(w, TICKS_PER_DAY + 10 * H - w.tick);   // 第 2 天上午 10 點，大家醒著
    const L = st.town.sites[st.landmarks.temple];
    const q = triggerQuake(st, w, L.x, L.y, 7);   // 規模 7，震央在慈諴宮
    expect(q.collapsed.length).toBeGreaterThan(0);
    let watched = 0;
    for (let t = 0; t < 6 * H; t++) {
      step(w);
      watched = Math.max(watched, w.people.filter(p => p.act === Act.Watch && q.collapsed.includes(p.at)).length);
    }
    expect(watched).toBeGreaterThan(0);
    runTicks(w, H);
    expect(w.people.filter(p => p.act === Act.Watch && q.collapsed.includes(p.at)).length).toBe(0);
  });
});
