import {
  AREA_NAMES, CELLS, CROP_DEAD, CROP_EMPTY, CROP_RIPE, DAYS_PER_SEASON, DAYS_PER_YEAR, GRID, Kind,
  MINUTES_PER_TICK, TICKS_PER_DAY, TICKS_PER_HOUR, TICKS_PER_YEAR, type World,
} from './types.ts';
import { ERAS } from './era.ts';

// 池塘的常態水面高度（mm）
export const POND_LEVEL = 560;

// ===== 時間 =====
export const hourOf = (tick: number) => ((tick % TICKS_PER_DAY) / TICKS_PER_HOUR) | 0;
const SEASONS = ['春', '夏', '秋', '冬'];

// timeLabel：把 tick 轉成「第 1 年 春 第 3 天 06:40」這種可讀時間。
export function timeLabel(tick: number): string {
  const year = ((tick / TICKS_PER_YEAR) | 0) + 1;
  const dayOfYear = ((tick % TICKS_PER_YEAR) / TICKS_PER_DAY) | 0;
  const season = SEASONS[(dayOfYear / DAYS_PER_SEASON) | 0];
  const day = (dayOfYear % DAYS_PER_SEASON) + 1;
  const mins = (tick % TICKS_PER_DAY) * MINUTES_PER_TICK;
  const hh = String((mins / 60) | 0).padStart(2, '0'), mm = String(mins % 60).padStart(2, '0');
  return `第 ${year} 年 ${season} 第 ${day} 天 ${hh}:${mm}`;
}

// ===== 年表 =====
// addEvent：記一筆事件，回傳事件編號；cause 指向造成它的事件，畫面上可以一路往回追。
export function addEvent(world: World, kind: string, text: string, cause = -1, area = -1): number {
  const id = world.nextEventId++;
  world.events.push({ id, tick: world.tick, kind, text, cause, area });
  if (world.events.length > 400) world.events.splice(0, world.events.length - 400);
  return id;
}

// useWood：用掉柴；不夠就用到 0，並在剛用完時記一筆事件。所有燒柴的地方（煮飯、火堆、施工、工廠）都走這裡，柴火帳才對得起來。
export function useWood(world: World, n: number): void {
  const used = Math.min(world.wood, n);
  world.wood -= used; world.stats.woodUsed += used;
  if (world.wood === 0 && !world.woodOut) {
    world.woodOut = true;
    addEvent(world, 'wood-out', '柴火燒光了。沒柴可以煮飯，大家只能吃冷的，吃了也不太飽。');
  } else if (world.wood > 0) world.woodOut = false;
}

// ===== 水 =====
const delta = new Int32Array(CELLS);

// flowWater：每個 tick 讓地表水往低處流一次。
// 做法：先根據「目前」的水面高度算出每一格要流出多少（記在 delta），全部算完才一起套用，
// 所以結果跟掃描順序無關。流量 = 水面高差的 1/5（4 個鄰居都流也不會流過頭）；流出總量超過現有水量就等比例縮小。
export function flowWater(world: World): void {
  const { h, w, kind } = world;
  delta.fill(0);
  for (let i = 0; i < CELLS; i++) {
    const wi = w[i];
    if (wi <= 0 || kind[i] === Kind.Wall) continue;
    const s = h[i] + wi;
    const x = i % GRID;
    // 四個鄰居的流出量（右、左、下、上）；圓外的牆和地圖邊界不流
    const o0 = x < GRID - 1 && kind[i + 1] !== Kind.Wall ? Math.max(0, ((s - h[i + 1] - w[i + 1]) / 5) | 0) : 0;
    const o1 = x > 0 && kind[i - 1] !== Kind.Wall ? Math.max(0, ((s - h[i - 1] - w[i - 1]) / 5) | 0) : 0;
    const o2 = i + GRID < CELLS && kind[i + GRID] !== Kind.Wall ? Math.max(0, ((s - h[i + GRID] - w[i + GRID]) / 5) | 0) : 0;
    const o3 = i - GRID >= 0 && kind[i - GRID] !== Kind.Wall ? Math.max(0, ((s - h[i - GRID] - w[i - GRID]) / 5) | 0) : 0;
    const sum = o0 + o1 + o2 + o3;
    if (sum === 0) continue;
    // 流出總量超過現有水量就等比例縮小
    const k = sum > wi;
    const f0 = k ? ((o0 * wi) / sum) | 0 : o0, f1 = k ? ((o1 * wi) / sum) | 0 : o1;
    const f2 = k ? ((o2 * wi) / sum) | 0 : o2, f3 = k ? ((o3 * wi) / sum) | 0 : o3;
    delta[i] -= f0 + f1 + f2 + f3;
    delta[i + 1] += f0; delta[i - 1] += f1; delta[i + GRID] += f2; delta[i - GRID] += f3;
  }
  for (let i = 0; i < CELLS; i++) if (delta[i] !== 0) w[i] += delta[i];
  // [舊代碼備查 2026-12-01] 原本用 out[4] 陣列與 NB 位移表跑內迴圈，96×96 大雨時占模擬時間 18%；
  // 改成四個方向展開寫，少了陣列存取與邊界判斷的分支，結果完全相同（同樣是高差的 1/5、同樣的等比例縮小）。
}

// 季節表（第 6-4 段）：[日出, 日落, 生長加減]。日照時數和畫面的太陽（render/sky.ts）大致一致；冬天作物每小時少長 2，夏天多長 1。
// 這是後期壓力的來源之一：冬天產量低，人口多的時候存糧會先被吃掉一截，春天才回升。
export const SEASON: [number, number, number][] = [[6, 18, 0], [5, 19, 1], [6, 18, 0], [7, 17, -2]];
export const seasonOf = (tick: number) => (((tick / TICKS_PER_DAY) | 0) % DAYS_PER_YEAR / DAYS_PER_SEASON) | 0;
// 溫室（第 6-4 段）：低溫寒害的保留比例（十分之幾），依時代：石器、農耕全吃；工業用鍋爐廢熱搭溫室減半；現代 4 成；太空水耕 3 成。
// 只減輕寒害，熱浪與汙染不受影響。
export const COLD_SHIELD = [10, 10, 7, 5, 4];

// hourlyEnvironment：每整點執行一次：下雨、滲入土壤、蒸發、池塘滲漏、作物生長與泡水損害。
export function hourlyEnvironment(world: World): void {
  const { w, m, kind, crop, flood, area } = world;
  const hour = hourOf(world.tick);
  const raining = world.tick < world.storm.until;
  // [舊代碼備查 2026-12-01] 第 5 階段一年四季都是 6–18 點有日照、寒害沒有減免：
  // const sunny = hour >= 6 && hour < 18;
  // const penalty = Math.max(0, Math.abs(world.temp) - 3) + ((world.pollution / 200) | 0);
  // 第 6-4 段：季節（日照長短、冬天長得慢）與溫室（工業時代起減輕寒害），見 SEASON 與 COLD_SHIELD。
  const season = seasonOf(world.tick);
  const [riseH, setH, seasonG] = SEASON[season];
  const sunny = hour >= riseH && hour < setH;
  const off = Math.max(0, Math.abs(world.temp) - 3);
  const shield = world.temp < 0 ? COLD_SHIELD[world.era] : 10;
  const penalty = ((off * shield + 5) / 10 | 0) + ((world.pollution / 200) | 0) - seasonG;
  if (off > 0 && world.temp < 0 && shield < 10 && world.greenhouseEvent < 0)
    world.greenhouseEvent = addEvent(world, 'greenhouse', `天氣變冷了。大家用${ERAS[world.era].name}時代的技術在田邊搭起溫室，作物只少長一部分（寒害減為 ${shield * 10}%）。`);

  for (let i = 0; i < CELLS; i++) {
    const k = kind[i];
    if (k === Kind.Wall) continue;
    if (raining) w[i] += world.storm.mmPerHour;
    // 滲入：土壤每小時最多吸 5mm，吸滿 100mm 就飽和，多的水留在地表形成積水
    const inf = Math.min(5, 100 - m[i], w[i]);
    if (inf > 0) { m[i] += inf; w[i] -= inf; }
    // 蒸發與排水。池塘有一個常態水位（POND_LEVEL），只把高出常態水位的部分慢慢滲掉，平常不會乾。
    if (k === Kind.Pond) {
      const base = Math.max(0, POND_LEVEL - world.h[i]);
      if (w[i] > base) w[i] -= Math.min(w[i] - base, 30);
    } else if (w[i] > 0 && !raining) w[i] -= Math.min(w[i], sunny ? 2 : 1);
    // [舊代碼備查 2026-12-01] 原本池塘和一般地面一樣會蒸發，且每小時滲掉 30mm，池塘最後會乾掉，畫面上變成一個空坑。
    // 改成保留常態水位，池塘一直有水，暴雨後多的水照樣慢慢退。
    // if (w[i] > 0 && !raining) w[i] -= Math.min(w[i], sunny ? 2 : 1);
    // if (k === Kind.Pond && w[i] > 0) w[i] -= Math.min(w[i], 30);
    if (m[i] > 35 && !raining) m[i] -= sunny ? 2 : 1;

    if (k === Kind.Ditch && w[i] > 0) w[i] -= Math.min(w[i], 60);          // 排水溝：底下鋪了碎石，每小時可排掉 6 公分的水
    if (k === Kind.Tree && world.tree[i] < 100) world.tree[i] = Math.min(100, world.tree[i] + 2); // 砍過的樹慢慢長回來（約 2 天可再砍）
    if (k !== Kind.Field) continue;
    const c = crop[i];
    if (w[i] > 40) {
      flood[i]++;
      // 泡水超過一天，根會爛掉，這塊田的收成就沒了
      if (flood[i] > 24 && c >= 0) {
        const loss = cropYield(c, ERAS[world.era].yieldBonus);
        world.stats.lost[area[i]] += loss;
        world.areas[area[i]].lostThisFlood += loss;
        world.areas[area[i]].deadThisFlood++;
        crop[i] = CROP_DEAD;
      }
    } else {
      flood[i] = 0;
      if (c >= 0 && c < CROP_RIPE && sunny) {
        // 每小時生長量：含水適中 8、太乾 3、太濕 4；當天有人照顧過（除草澆水）再加 3
        // 第 5 階段：恆溫旋鈕偏離 ±3°C 以上、空氣髒，每小時都少長一點
        const g = Math.max(0, (m[i] >= 30 && m[i] <= 90 ? 8 : m[i] < 30 ? 3 : 4) + (world.tended[i] > world.tick ? 3 : 0) - penalty);
        crop[i] = Math.min(CROP_RIPE, c + g);
      }
    }
  }
  floodReport(world);
}

// cropYield：一塊田收成幾份。成熟給 2 份（一格是 0.5×0.5 單位）再加上時代的農具加成；
// 還沒長好的依生長程度折算（爛掉時用來估損失）。bonus 由呼叫端依目前時代傳入。
export function cropYield(growth: number, bonus = 0): number {
  const full = 2 + bonus;
  return growth >= CROP_RIPE ? full : ((growth * full) / CROP_RIPE) | 0;
}
// [舊代碼備查 2026-12-01] 第 3 階段只有一種收成量；第 4 階段每個時代的農具不同，改成可加成。
// export function cropYield(growth: number): number { return growth >= CROP_RIPE ? 2 : ((growth * 2) / CROP_RIPE) | 0; }

// floodReport：每小時檢查各田區積水比例，開始積水、水退、損失都寫進年表，並串好因果。
function floodReport(world: World): void {
  const { w, kind, area } = world;
  const total = [0, 0], wet = [0, 0];
  for (let i = 0; i < CELLS; i++) {
    if (kind[i] !== Kind.Field) continue;
    total[area[i]]++;
    if (w[i] > 40) wet[area[i]]++;
  }
  for (let a = 0; a < AREA_NAMES.length; a++) {
    const st = world.areas[a];
    if (!st.flooding && total[a] > 0 && wet[a] * 4 >= total[a]) {
      st.flooding = true; st.deadThisFlood = 0; st.lostThisFlood = 0;
      st.floodEvent = addEvent(world, 'flood', `${AREA_NAMES[a]}開始積水，${wet[a]} 塊田泡在水裡。`, world.lastStormEvent, a);
    } else if (st.flooding && wet[a] * 50 <= total[a]) {
      // 泡水的田降到 2% 以下就算「水退了」；剩下零星小窪地的水會慢慢滲掉，不必等到每一格都乾
      // [舊代碼備查 2026-12-01] 原本要等 wet === 0；96×96 地形較細，幾個小窪地會讓「水退了」晚將近兩天才記錄。
      // } else if (st.flooding && wet[a] === 0) {
      st.flooding = false;
      const text = st.deadThisFlood > 0
        ? `${AREA_NAMES[a]}的水退了。${st.deadThisFlood} 塊田泡水超過一天，作物爛根，少收約 ${st.lostThisFlood} 份。`
        : `${AREA_NAMES[a]}的水退了，作物撐過來了。`;
      const id = addEvent(world, st.deadThisFlood > 0 ? 'loss' : 'recover', text, st.floodEvent, a);
      if (st.deadThisFlood > 0) world.lastLossEvent = id;
    }
  }
}

// countFields：統計某田區各種狀態的田數，給畫面與測試用。
export function countFields(world: World, a: number) {
  let growing = 0, ripe = 0, dead = 0, empty = 0, wet = 0;
  for (let i = 0; i < CELLS; i++) {
    if (world.kind[i] !== Kind.Field || world.area[i] !== a) continue;
    const c = world.crop[i];
    if (c === CROP_DEAD) dead++; else if (c === CROP_EMPTY) empty++; else if (c >= CROP_RIPE) ripe++; else growing++;
    if (world.w[i] > 40) wet++;
  }
  return { growing, ripe, dead, empty, wet };
}
