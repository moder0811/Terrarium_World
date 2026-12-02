// -*- coding: utf-8 -*-
// 玻璃球（2026-12-03 使用者決定裝回玻璃球、球外是星空）的驗收測試：球要罩得住整張地圖、所有山與 101。
import { describe, expect, it } from 'vitest';
import { CELL_M, MAP_H, MAP_W } from '../src/v2/sim/consts.ts';
import { generateMap } from '../src/v2/sim/mapgen.ts';
import { LANDMARKS } from '../src/v2/sim/layout.ts';
import { GLOBE, glassHeightAt } from '../src/v2/render/globe.ts';
import { TOWER101_TOP_M } from '../src/v2/render/landmarks.ts';

const rOf = (x: number, z: number) => Math.hypot(x - GLOBE.cx, z - GLOBE.cz);

describe('玻璃球', () => {
  it('球裡的地面圓盤包得住地圖四個角', () => {
    for (const [x, z] of [[0, 0], [MAP_W * CELL_M, 0], [0, MAP_H * CELL_M], [MAP_W * CELL_M, MAP_H * CELL_M]]) expect(rOf(x, z)).toBeLessThan(GLOBE.floorR);
  });

  it('每一格地形頂上都還有 30 公尺以上的玻璃空間（山不會穿出球外）', () => {
    const m = generateMap();
    let worst = Infinity;
    for (let y = 0; y < MAP_H; y++) for (let x = 0; x < MAP_W; x++) {
      const room = glassHeightAt(rOf((x + 0.5) * CELL_M, (y + 0.5) * CELL_M)) - m.h[y * MAP_W + x] / 1000;
      worst = Math.min(worst, room);
    }
    expect(worst).toBeGreaterThan(30);
  });

  it('101 的塔尖在玻璃底下，至少留 20 公尺', () => {
    const [x0, y0, x1, y1] = LANDMARKS.find(l => l.key === 'tower101')!.rect;
    // 取 101 佔地離球心最遠的角（最靠近玻璃的地方）
    const r = Math.max(...[[x0, y0], [x1, y0], [x0, y1], [x1, y1]].map(([x, y]) => rOf(x * CELL_M, y * CELL_M)));
    expect(glassHeightAt(r) - (TOWER101_TOP_M + 10)).toBeGreaterThan(20);   // +10：101 所在的地面高度上限
  });
});
