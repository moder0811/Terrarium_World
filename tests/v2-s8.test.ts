// -*- coding: utf-8 -*-
// V2「平行台北」S8 店家與住宅多樣化的驗收測試（SPEC V2.4 第 12.3.1 節）。
import { describe, expect, it } from 'vitest';
import { DISTRICTS } from '../src/v2/sim/layout.ts';
import { isShopFront, SHOP_TYPES, shopLayout, typesOfEra } from '../src/v2/sim/shops.ts';
import { getStatic } from '../src/v2/sim/world.ts';

// 檔案大小用 Node 的 fs 讀。專案沒有裝 Node 的型別定義，照 scripts/endings.ts 的寫法動態載入、自己寫最小的型別
type FS = { readdirSync(p: string): string[]; statSync(p: string): { size: number } };
const fs = await import('node:fs' as string) as FS;
const ROOT = '.';   // vitest 在 repo 根目錄執行
const join = (...p: string[]) => p.join('/');

// streetsOf：士林主舞台開局就有的店面，依「朝向、所在列」分成一條條街，每條由西往東排。
function streetsOf(): number[][] {
  const st = getStatic(), sites = st.town.sites, sh = DISTRICTS.findIndex(d => d.key === 'shilin');
  const m = new Map<string, number[]>();
  sites.forEach((s, i) => {
    if (s.district !== sh || !isShopFront(s) || s.era0 !== 0) return;
    const k = `${s.face}.${s.y}`;
    if (!m.has(k)) m.set(k, []);
    m.get(k)!.push(i);
  });
  return [...m.values()].map(l => l.sort((a, b) => sites[a].x - sites[b].x));
}

describe('V2 店家與住宅多樣化（S8）', () => {
  const sites = getStatic().town.sites;

  it('士林主舞台任取連續 10 間店，每個年代都至少 7 種不同類型', () => {
    let windows = 0;
    for (let era = 0; era < 5; era++) {
      const lay = shopLayout(sites, era);
      for (const list of streetsOf()) for (let j = 0; j + 10 <= list.length; j++) {
        windows++;
        expect(new Set(list.slice(j, j + 10).map(i => lay[i])).size, `年代 ${era} 第 ${j} 間起`).toBeGreaterThanOrEqual(7);
      }
    }
    expect(windows).toBeGreaterThan(50);
  });

  it('同一條街相鄰兩間不是同一種店', () => {
    for (let era = 0; era < 5; era++) {
      const lay = shopLayout(sites, era);
      for (const list of streetsOf()) for (let j = 1; j < list.length; j++) expect(lay[list[j]]).not.toBe(lay[list[j - 1]]);
    }
  });

  it('切換年代後店的類型跟著換代：戰後有柑仔店與打鐵店，現在有便利商店與手搖飲，沒有柑仔店', () => {
    const keys = (era: number) => new Set(Array.from(shopLayout(sites, era)).filter(t => t >= 0).map(t => SHOP_TYPES[t].key));
    const e0 = keys(0), e4 = keys(4);
    expect(e0.has('grocery') && e0.has('smithy')).toBe(true);
    expect(e4.has('conv') && e4.has('drink')).toBe(true);
    expect(e4.has('grocery') || e4.has('smithy')).toBe(false);
    for (let era = 0; era < 5; era++) expect(typesOfEra(era).length).toBeGreaterThanOrEqual(7);
  });

  it('建築精模每個 300 KB 以內；手機第一次開啟下載的模型總量不超過 5 MB', () => {
    const dir = join(ROOT, 'public', 'models', 'v2');
    const files = fs.readdirSync(dir);
    const houses = files.filter((f: string) => f.startsWith('house.'));
    expect(houses.length).toBeGreaterThanOrEqual(4);
    for (const f of houses) expect(fs.statSync(join(dir, f)).size, f).toBeLessThanOrEqual(300 * 1024);
    // 第一次開啟會下載的：玩具人物（近景與中景）、寵物、騎車的三種車、背景車流與捷運、紅磚街屋四種、樹，加上 Draco 解碼器（wasm 版）
    const first = files.filter((f: string) => /^human\.\w+\.toy1\.lod[01]\.glb$/.test(f) || f.startsWith('animal.') || f.startsWith('house.') || f.startsWith('plant.')
      || ['bicycle', 'vespa', 'scooter', 'pedicab', 'bus', 'taxi', 'sedan', 'mrt'].some(k => f.startsWith(`vehicle.${k}.`)));
    const draco = ['draco_wasm_wrapper.js', 'draco_decoder.wasm'].map((f: string) => fs.statSync(join(ROOT, 'public', 'draco', f)).size);
    const total = first.reduce((a: number, f: string) => a + fs.statSync(join(dir, f)).size, 0) + draco.reduce((a, b) => a + b, 0);
    expect(total).toBeLessThanOrEqual(5 * 1024 * 1024);
  });
});
