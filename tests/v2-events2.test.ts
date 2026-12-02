// 街頭事件多樣化（2026-12-02）：生活事件、同種冷卻、地點冷卻、後續事件（前情）、居民集中。只新增測試，不改既有斷言。
import { describe, expect, it } from 'vitest';
import { POP, TICKS_PER_DAY } from '../src/v2/sim/consts.ts';
import { ALL_TYPES, EVENT_TYPES, LIFE_TYPES } from '../src/v2/sim/events.ts';
import { DISTRICTS } from '../src/v2/sim/layout.ts';
import { createWorld, getStatic, runTicks } from '../src/v2/sim/world.ts';

// 跑 days 天，回傳所有事件開頭（cause < 0）與它的種類、第幾天
function run(seed: number, days: number) {
  const w = createWorld(seed);
  runTicks(w, TICKS_PER_DAY * days);
  const starts = w.chronicle.filter(c => c.cause < 0).map(c => ({ c, day: (c.tick / TICKS_PER_DAY) | 0, key: c.kind }));
  return { w, starts };
}

describe('V2 街頭事件多樣化', () => {
  it('生活事件接在原本 10 種後面，key 不重複；後續事件的 key 都查得到', () => {
    expect(ALL_TYPES.length).toBe(EVENT_TYPES.length + LIFE_TYPES.length);
    expect(new Set(ALL_TYPES.map(t => t.key)).size).toBe(ALL_TYPES.length);
    for (const t of ALL_TYPES) if (t.next) expect(ALL_TYPES.some(u => u.key === t.next!.key && u.followOnly)).toBe(true);
  });

  it('每種事件不論好壞結局，所有角色的名字都會出現在開頭或收尾', () => {
    for (const t of ALL_TYPES) {
      const n = t.roles.map((_, i) => `［角色${i}］`);
      const begin = t.begin(n, '某處');
      for (const ok of [true, false]) for (const v of [0, 1]) {
        const end = t.end(n, ok, v);
        for (const name of n) expect(begin.includes(name) || end.includes(name), `${t.key} ${ok ? '好' : '壞'}結局 ${v} 缺 ${name}`).toBe(true);
      }
    }
  });

  it('同一種事件不會連續兩天出現，也不會同一天出現兩次（後續事件除外）', () => {
    const { starts } = run(51, 12);
    const follow = new Set(ALL_TYPES.filter(t => t.followOnly).map(t => t.key));
    const last = new Map<string, number>();
    for (const s of starts.filter(s => !follow.has(s.key)).sort((a, b) => a.c.tick - b.c.tick)) {
      const prev = last.get(s.key);
      if (prev !== undefined) expect(s.day - prev, `${s.key} 第 ${prev} 天與第 ${s.day} 天`).toBeGreaterThanOrEqual(2);
      last.set(s.key, s.day);
    }
  });

  it('12 天內至少出現 10 種不同事件，其中有生活事件', () => {
    const { starts } = run(52, 12);
    const kinds = new Set(starts.map(s => s.key));
    expect(kinds.size).toBeGreaterThanOrEqual(10);
    expect(LIFE_TYPES.some(t => kinds.has(t.key))).toBe(true);
  });

  it('非固定地點的事件，同一棟建築 4 天內不會再出事', () => {
    const st = getStatic(), L = st.landmarks;
    const fixed = new Set([L.temple, L.tower101, L.qingtiangang]);
    const { starts } = run(53, 12);
    const follow = new Set(ALL_TYPES.filter(t => t.followOnly).map(t => t.key));
    const last = new Map<number, number>();
    for (const s of starts.filter(s => !fixed.has(s.c.site) && !follow.has(s.key)).sort((a, b) => a.c.tick - b.c.tick)) {
      const prev = last.get(s.c.site);
      if (prev !== undefined) expect(s.day - prev, `建築 ${s.c.site}`).toBeGreaterThanOrEqual(4);
      last.set(s.c.site, s.day);
    }
  });

  it('後續事件：開頭帶 after 指回前情的收尾，種類對得上 next，而且發生在隔天', () => {
    let found = 0;
    for (const seed of [61, 62, 63]) {
      const { w } = run(seed, 20);
      const byId = new Map(w.chronicle.map(c => [c.id, c]));
      for (const c of w.chronicle) {
        if (c.after === undefined) continue;
        const prevEnd = byId.get(c.after);
        if (!prevEnd) continue;   // 前情已被擠出年表
        const prevType = ALL_TYPES.find(t => t.key + ':end' === prevEnd.kind)!;
        expect(prevType.next?.key).toBe(c.kind);
        expect(((c.tick / TICKS_PER_DAY) | 0) - ((prevEnd.tick / TICKS_PER_DAY) | 0)).toBe(1);
        found++;
      }
    }
    expect(found).toBeGreaterThan(0);
  });

  it('居民集中：士林住一半人，士林加大安超過七成五', () => {
    const w = createWorld(1), st = getStatic();
    const di = (key: string) => DISTRICTS.findIndex(d => d.key === key);
    const count = (key: string) => w.people.filter(p => st.town.sites[p.home].district === di(key)).length;
    expect(count('shilin')).toBeGreaterThanOrEqual(POP * 0.45);
    expect(count('shilin') + count('daan')).toBeGreaterThan(POP * 0.75);
  });
});
