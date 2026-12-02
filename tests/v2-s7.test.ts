// -*- coding: utf-8 -*-
// V2「平行台北」S7 天空與星空的驗收測試（SPEC V2.4 第 12.8 節）：天文計算、季節星空、光害、停電星空、月相。
// 遊戲一年 24 天：春 0–5、夏 6–11、秋 12–17、冬 18–23；第 0 天是春分。
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { limitMag, MOON_DAYS, Sky, siderealTime, starDir } from '../src/v2/render/sky.ts';

const SUMMER = 9, WINTER = 21;   // 夏至、冬至附近的遊戲日
const deg = (rad: number) => rad * 180 / Math.PI;
const alt = (v: THREE.Vector3) => deg(Math.asin(v.y));

describe('V2 天空與星空（S7）', () => {
  it('北極星一整年、一整夜都在北方約 25 度高（台北緯度）', () => {
    for (const day of [0, SUMMER, 15, WINTER]) for (const hour of [0, 6, 20, 23]) {
      const v = starDir(2.530, 89.26, siderealTime(day, hour));
      expect(alt(v)).toBeGreaterThan(23.5);
      expect(alt(v)).toBeLessThan(26.5);
      expect(v.z).toBeLessThan(0);              // 北方（世界座標 −Z）
      expect(Math.abs(v.x)).toBeLessThan(0.05);
    }
  });

  it('夏天晚上 22 點：天蠍座心宿二在南方天空、織女星高掛；獵戶座在地平線下', () => {
    const sky = new Sky();
    const antares = sky.dirOf('Antares', SUMMER, 22)!, vega = sky.dirOf('Vega', SUMMER, 22)!, betel = sky.dirOf('Betelgeuse', SUMMER, 22)!;
    expect(alt(antares)).toBeGreaterThan(10);
    expect(antares.z).toBeGreaterThan(0);       // 南方（+Z）
    expect(alt(vega)).toBeGreaterThan(40);
    expect(alt(betel)).toBeLessThan(0);
  });

  it('冬天晚上 22 點：獵戶座參宿四在天空；心宿二在地平線下', () => {
    const sky = new Sky();
    expect(alt(sky.dirOf('Betelgeuse', WINTER, 22)!)).toBeGreaterThan(30);
    expect(alt(sky.dirOf('Antares', WINTER, 22)!)).toBeLessThan(0);
  });

  it('光害隨年代增加：看得到的最暗星等從 1945 年的 6 等一路降到 2026 年不到 2 等', () => {
    const years = [1945, 1960, 1980, 1996, 2010, 2026];
    const lims = years.map(limitMag);
    expect(lims[0]).toBe(6);
    for (let i = 1; i < lims.length; i++) expect(lims[i]).toBeLessThanOrEqual(lims[i - 1]);
    expect(lims[lims.length - 1]).toBeLessThan(2);
  });

  it('同一個夏夜：1945 年的星星比 2026 年多很多；2026 年大停電時星星又變多', () => {
    const sky = new Sky(), cam = new THREE.Vector3(), sun = new THREE.Vector3(0, -1, 0);
    const count = (year: number, outage: number) => { sky.update(cam, sun, SUMMER, 22, 1, year, outage, false, 1); return sky.visibleStars; };
    const y1945 = count(1945, 0), y2026 = count(2026, 0), out = count(2026, 1);
    expect(y1945).toBeGreaterThan(y2026 * 3);
    expect(out).toBeGreaterThan(y2026 * 3);
    expect(out).toBe(y1945);
  });

  it('月相：滿月的夜裡月光最亮，新月沒有月光；週期 30 個遊戲日', () => {
    expect(MOON_DAYS).toBe(30);
    const sky = new Sky(), cam = new THREE.Vector3();
    // 午夜：太陽在正下方偏北（燈光的同一條軌跡），滿月在對面、高掛天空
    const sun = new THREE.Vector3(Math.cos(-Math.PI / 2) * 0.8, -1, -0.45).normalize();
    sky.update(cam, sun, MOON_DAYS / 2 - 0.5, 0, 1, 1945, 0, false, 1);   // 相位 0.5 = 滿月
    const fullLight = sky.moonLight;
    sky.update(cam, sun, MOON_DAYS - 0.5, 0, 1, 1945, 0, false, 1);       // 相位 0 = 新月
    expect(fullLight).toBeGreaterThan(0.9);
    expect(sky.moonLight).toBeLessThan(0.05);
  });
});
