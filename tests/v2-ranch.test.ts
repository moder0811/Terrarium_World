// -*- coding: utf-8 -*-
// 縮小山的規模、山腳小牧場（2026-12-02 使用者決定）的驗收測試。
import { describe, expect, it } from 'vitest';
import { CELLS, Land, MAP_W } from '../src/v2/sim/consts.ts';
import { LANDMARKS } from '../src/v2/sim/layout.ts';
import { placeVignettes, sceneAt, TEMPLATES } from '../src/v2/sim/vignettes.ts';
import { getStatic } from '../src/v2/sim/world.ts';

describe('縮小的山與山腳小牧場', () => {
  const st = getStatic(), m = st.map;

  it('山約砍半：最高峰在 40–80 公尺之間（原本約 122 公尺）', () => {
    let max = -Infinity;
    for (let i = 0; i < CELLS; i++) max = Math.max(max, m.h[i]);
    expect(max).toBeGreaterThan(40_000);
    expect(max).toBeLessThan(80_000);
  });

  it('牧場在山腳的平地上：範圍內是草地，高低差 2 公尺以內，門口接得到路', () => {
    const k = LANDMARKS.findIndex(l => l.key === 'ranch');
    expect(k).toBeGreaterThanOrEqual(0);
    const [x0, y0, x1, y1] = LANDMARKS[k].rect;
    let lo = Infinity, hi = -Infinity, grass = 0, n = 0;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const i = y * MAP_W + x;
      n++; if (m.land[i] === Land.Grass) grass++;
      lo = Math.min(lo, m.h[i]); hi = Math.max(hi, m.h[i]);
    }
    expect(grass / n).toBeGreaterThan(0.9);
    expect(hi - lo).toBeLessThan(2000);
    const site = st.town.sites[st.landmarks.ranch];
    expect(site.lm).toBe(k);
    expect(site.door).toBeGreaterThanOrEqual(0);
  });

  it('山上不再有登山客；早上的山區角落有送牛奶，起飛以後變牧場鮮奶攤', () => {
    expect(TEMPLATES.some(t => t.key === 'hike')).toBe(false);
    const milk = TEMPLATES.findIndex(t => t.key === 'milk');
    expect(milk).toBeGreaterThanOrEqual(0);
    const vs = placeVignettes(st).filter(v => v.tpl === milk);
    expect(vs.length).toBeGreaterThan(0);
    expect(sceneAt(vs[0], 0, 8)?.prop).toBe('milkCart');
    expect(sceneAt(vs[0], 3, 8)?.prop).toBe('milkStand');
    // 小孩要用小孩的模型，不能畫成大人
    expect(sceneAt(vs[0], 3, 8)?.actors.find(a => a.role === '小孩')?.model).toBe('child');
  });
});
