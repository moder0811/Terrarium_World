// 轉彎內插（2026-12-03）：兩張快照之間轉了彎，畫面要沿道路走 L 形，不能斜切過街角的房子。
import { describe, expect, it } from 'vitest';
import { lerpRoute } from '../src/v2/render/people.ts';
import { FP, MAP_H, MAP_W } from '../src/v2/sim/consts.ts';

// 格子中心的定點座標
const C = (cx: number, cy: number): [number, number] => [cx * FP + FP / 2, cy * FP + FP / 2];

// road：把一串格子標成道路中心線
function road(cells: [number, number][]): Uint8Array {
  const r = new Uint8Array(MAP_W * MAP_H);
  for (const [x, y] of cells) r[y * MAP_W + x] = 1;
  return r;
}

describe('lerpRoute 轉彎內插', () => {
  // 路從 (10,10) 往東到 (12,10)，再往南到 (12,12)；轉角 (12,10) 是路，(10,12) 不是
  const r = road([[10, 10], [11, 10], [12, 10], [12, 11], [12, 12]]);
  const [x0, y0] = C(10, 10), [x1, y1] = C(12, 12);

  it('先沿 x 走到轉角，再沿 y 走，每一點都在道路格子上', () => {
    for (let i = 0; i <= 20; i++) {
      const [x, y] = lerpRoute(r, x0, y0, x1, y1, i / 20);
      const cell = ((y / FP) | 0) * MAP_W + ((x / FP) | 0);
      expect(r[cell]).toBe(1);
    }
    // 走到一半剛好在轉角
    const [mx, my] = lerpRoute(r, x0, y0, x1, y1, 0.5);
    expect([mx, my]).toEqual(C(12, 10));
  });

  it('前進方向跟著目前這一段（先朝東、轉彎後朝南）', () => {
    const [, , hx1, hy1] = lerpRoute(r, x0, y0, x1, y1, 0.25);
    expect(hx1).toBeGreaterThan(0); expect(hy1).toBe(0);
    const [, , hx2, hy2] = lerpRoute(r, x0, y0, x1, y1, 0.75);
    expect(hx2).toBe(0); expect(hy2).toBeGreaterThan(0);
  });

  it('只沿一個方向走、或兩個轉角都不是路時，維持直線', () => {
    const [sx, sy] = lerpRoute(r, ...C(10, 10), ...C(12, 10), 0.5);
    expect([sx, sy]).toEqual(C(11, 10));
    const none = road([]);
    const [dx, dy] = lerpRoute(none, x0, y0, x1, y1, 0.5);
    expect([dx, dy]).toEqual(C(11, 11));
    const [nx, ny] = lerpRoute(null, x0, y0, x1, y1, 0.5);
    expect([nx, ny]).toEqual(C(11, 11));
  });
});
