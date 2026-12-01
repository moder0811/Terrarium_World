import { POND_LEVEL } from './env.ts';
import { assignStaff, BUILDINGS, houseVariant } from './era.ts';
import { hash2, rndRange, rndInt } from './rng.ts';
import {
  Act, AREA_NAMES, CELLS, CROP_RIPE, FP, GRID, Kind, RADIUS, RULES_VERSION, START_TICK,
  type Building, type House, type Lot, type Public, type Resident, type World,
} from './types.ts';

// 格子座標與索引互轉。索引 = y * GRID + x。
export const idx = (x: number, y: number) => y * GRID + x;
export const cx = (i: number) => i % GRID;
export const cy = (i: number) => (i / GRID) | 0;

// inDisc：這一格是否在玻璃球的圓形地面內。用 (2x+1-GRID) 讓圓心落在格線正中間，全程整數。
export function inDisc(x: number, y: number): boolean {
  const dx = 2 * x + 1 - GRID, dy = 2 * y + 1 - GRID;
  return dx * dx + dy * dy < (2 * RADIUS) * (2 * RADIUS);
}

// valueNoise：整數版的數值雜訊（value noise），每 2^shift 格一個格點，中間雙線性內插。回傳 -512..511。
function valueNoise(x: number, y: number, seed: number, shift: number): number {
  const span = 1 << shift, mask = span - 1;
  const gx = x >> shift, gy = y >> shift, fx = x & mask, fy = y & mask;
  const a = hash2(gx, gy, seed), b = hash2(gx + 1, gy, seed);
  const c = hash2(gx, gy + 1, seed), d = hash2(gx + 1, gy + 1, seed);
  const top = a * (span - fx) + b * fx, bot = c * (span - fx) + d * fx;
  return (((top * (span - fy) + bot * fy) / (span * span)) | 0) - 512;
}

// baseHeight：沿東西方向的地形剖面（mm，x 是格座標）。西邊是池塘與河灣平原，中間一道坡，東邊是村子所在的高台。
function baseHeight(x: number): number {
  if (x < 12) return 650;
  if (x < 40) return 700 + (x - 12) * 10;         // 平緩的河灣平原，暴雨時水會聚在這裡
  if (x < 56) return 980 + (x - 40) * 110;        // 上坡
  return 2740 + (x - 56) * 60;                    // 高台（往西傾斜，雨水會排向坡下；96×96 時雨水要流的格數變多，坡度要夠）
}

const SURNAMES = ['石', '林', '禾', '江', '葉', '谷', '田', '溪', '岩', '麥', '柳', '竹', '梅', '桑', '泉', '雲', '橋'];
const GIVEN = ['朗', '穗', '苗', '實', '藤', '芽', '桐', '沙', '霖', '楓', '麻', '豆', '杉', '雀', '泉', '栗', '蘆', '果', '陶', '絲',
  '禾', '晴', '秧', '粟', '蔓', '荷', '葵', '藍', '菱', '蓮', '岫', '汀', '湄', '漁', '樵', '耘', '稷', '黍', '芹', '茗'];

export const HOUSE_COUNT = 34;   // 開局的房子數
export const PER_HOUSE = 6;
// 第 6 階段：人口上限由 204 提高到 402。開局仍是 34 戶 204 人，其餘 33 間是預留建地，人口成長時才蓋。
export const MAX_HOUSES = 67;
export const MAX_POP = MAX_HOUSES * PER_HOUSE;
export const PUBLIC_COUNT = 3;   // 公共建築：學校、市集、診所（規則表在 city.ts）
// 廣場、穀倉的位置（格座標；建築是 2×2 格，座標是左上角）。都在東邊高台上；房子依離廣場的遠近自動排。
const PLAZA_POS: [number, number] = [60, 48];
const GRANARY_POS: [number, number] = [62, 40];
const WELL_POS: [number, number] = [55, 48];       // 水井（1 格）
const WOODPILE_POS: [number, number] = [65, 48];   // 柴堆（1 格）

// doorOf：2×2 建築的門口格，取朝向廣場那一側的鄰格。
function doorOf(x: number, y: number): number {
  const dx = PLAZA_POS[0] - (x + 0.5), dy = PLAZA_POS[1] - (y + 0.5);
  return Math.abs(dx) >= Math.abs(dy) ? idx(dx > 0 ? x + 2 : x - 1, y) : idx(x, dy > 0 ? y + 2 : y - 1);
}

// createWorld：用種子產生一個新世界：地形、田、村子、約 200 位居民。
export function createWorld(seed: number): World {
  const h = new Int32Array(CELLS), w = new Int32Array(CELLS), m = new Int32Array(CELLS);
  const kind = new Uint8Array(CELLS), area = new Int8Array(CELLS).fill(-1);
  const crop = new Int32Array(CELLS).fill(-1), flood = new Int32Array(CELLS), foot = new Int32Array(CELLS);
  const rngWorld = { s: seed | 0 }, rngAi = { s: (seed ^ 0x5bd1e995) | 0 };

  for (let y = 0; y < GRID; y++) for (let x = 0; x < GRID; x++) {
    const i = idx(x, y);
    if (!inDisc(x, y)) { kind[i] = Kind.Wall; h[i] = 99999; continue; }
    // 高台的起伏小一點，不然雨水會卡在小窪地裡，讓高地田也泡水
    const amp = x >= 56 ? 30 : 180, amp2 = x >= 56 ? 15 : 40;
    let hh = baseHeight(x) + ((valueNoise(x, y, seed, 4) * amp) >> 9) + ((valueNoise(x, y, seed + 7, 3) * amp2) >> 9);
    // 池塘：西邊一個碗狀窪地，暴雨後的水最後會流到這裡慢慢滲掉
    const pdx = x - 8, pdy = y - 48, d2 = pdx * pdx + pdy * pdy;
    if (d2 < 160) { hh = Math.min(hh, 120 + ((d2 * 7) >> 1)); kind[i] = Kind.Pond; } else kind[i] = Kind.Ground;
    h[i] = Math.max(0, hh);
    m[i] = 50;
    if (kind[i] === Kind.Pond) { w[i] = Math.max(0, POND_LEVEL - h[i]); m[i] = 100; }
  }

  // 田：河灣田在低地，坡上田在高台東側；每 10 行、每 12 列留一條田埂小路
  const makeField = (x0: number, x1: number, y0: number, y1: number, a: number) => {
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const i = idx(x, y);
      if (kind[i] !== Kind.Ground || y % 10 === 0 || x % 12 === 0) continue;
      kind[i] = Kind.Field; area[i] = a;
      crop[i] = rndRange(rngWorld, 150, 1100);
      if (crop[i] >= CROP_RIPE) crop[i] = CROP_RIPE;
    }
  };
  makeField(16, 39, 20, 76, 0);
  makeField(74, 90, 24, 72, 1);

  const plaza = idx(PLAZA_POS[0], PLAZA_POS[1]);
  for (let y = -2; y <= 2; y++) for (let x = -2; x <= 2; x++) kind[idx(PLAZA_POS[0] + x, PLAZA_POS[1] + y)] = Kind.Plaza;

  const occupy = (x: number, y: number) => { for (let k = 0; k < 4; k++) kind[idx(x + (k & 1), y + (k >> 1))] = Kind.Building; };
  occupy(GRANARY_POS[0], GRANARY_POS[1]);
  const granary = { cell: idx(GRANARY_POS[0], GRANARY_POS[1]), door: doorOf(GRANARY_POS[0], GRANARY_POS[1]), food: 1500 };
  // 水井與柴堆各占 1 格，門口取朝廣場的鄰格
  kind[idx(WELL_POS[0], WELL_POS[1])] = Kind.Building;
  kind[idx(WOODPILE_POS[0], WOODPILE_POS[1])] = Kind.Building;
  const well = { cell: idx(WELL_POS[0], WELL_POS[1]), door: idx(WELL_POS[0] + 1, WELL_POS[1]) };
  const woodpile = { cell: idx(WOODPILE_POS[0], WOODPILE_POS[1]), door: idx(WOODPILE_POS[0] - 1, WOODPILE_POS[1]) };

  // 房子：在高台上每 4 格取一個候選位置，挑離廣場最近的 HOUSE_COUNT 個（四格與門口都要是空地）
  const free = (x: number, y: number) => x >= 0 && y >= 0 && x < GRID && y < GRID && kind[idx(x, y)] === Kind.Ground;
  const spots: [number, number, number][] = [];
  for (let y = 10; y <= 84; y += 4) for (let x = 46; x <= 72; x += 4) {
    if (![0, 1, 2, 3].every(k => free(x + (k & 1), y + (k >> 1)))) continue;
    if (Math.abs(x - GRANARY_POS[0]) < 4 && Math.abs(y - GRANARY_POS[1]) < 4) continue;
    const door = doorOf(x, y);
    if (!free(cx(door), cy(door))) continue;
    spots.push([(x - PLAZA_POS[0]) ** 2 + (y - PLAZA_POS[1]) ** 2, x, y]);
  }
  spots.sort((a, b) => a[0] - b[0] || a[2] - b[2] || a[1] - b[1]);
  const houses: House[] = spots.slice(0, HOUSE_COUNT).map(([, x, y]) => {
    occupy(x, y);
    return { cell: idx(x, y), door: doorOf(x, y), water: 20, style: 0, variant: houseVariant(idx(x, y), 0, seed), renov: -1 };
  });
  // 工作場所的地基：接在房子後面，依序挑離廣場最近的空位（開局就預留、不能走，蓋好之前畫成空地）。
  // 跳過貼著別人家門口的位置，免得把門堵住。第 0 棟（工具棚）開局就蓋好了。
  const buildings: Building[] = [];
  for (const [, x, y] of spots.slice(HOUSE_COUNT)) {
    if (buildings.length === BUILDINGS.length) break;
    if (![0, 1, 2, 3].every(k => free(x + (k & 1), y + (k >> 1)))) continue;
    const door = doorOf(x, y);
    if (!free(cx(door), cy(door))) continue;
    occupy(x, y);
    const t = buildings.length;
    buildings.push({ type: t, cell: idx(x, y), door, progress: 0, built: t === 0 });
  }
  // 公共建築的地基（第 6-2 段）：排在工作場所之後、民房建地之前，離廣場比較近。
  const publics: Public[] = [];
  for (const [, x, y] of spots.slice(HOUSE_COUNT)) {
    if (publics.length === PUBLIC_COUNT) break;
    if (![0, 1, 2, 3].every(k => free(x + (k & 1), y + (k >> 1)))) continue;
    const door = doorOf(x, y);
    if (!free(cx(door), cy(door))) continue;
    occupy(x, y);
    publics.push({ type: publics.length, cell: idx(x, y), door, started: false, progress: 0, built: false });
  }
  // 民房建地：工作場所之後，再依離廣場的遠近預留 MAX_HOUSES - HOUSE_COUNT 塊（離廣場越近越先蓋，城市由內往外長）。
  // 和工作場所一樣開局就占住，路線從第一天起就固定，之後動工不會把走在上面的人關進牆裡。
  const lots: Lot[] = [];
  for (const [, x, y] of spots.slice(HOUSE_COUNT)) {
    if (lots.length === MAX_HOUSES - HOUSE_COUNT) break;
    if (![0, 1, 2, 3].every(k => free(x + (k & 1), y + (k >> 1)))) continue;
    const door = doorOf(x, y);
    if (!free(cx(door), cy(door))) continue;
    occupy(x, y);
    lots.push({ cell: idx(x, y), door, started: false, progress: 0, house: -1 });
  }

  // 樹：用格子雜湊決定位置（村子與田以外的空地），每棵樹可砍量 60..99
  const tree = new Int32Array(CELLS).fill(-1);
  for (let y = 0; y < GRID; y++) for (let x = 0; x < GRID; x++) {
    const i = idx(x, y);
    if (kind[i] !== Kind.Ground || hash2(x, y, 99) > 30) continue;
    if (Math.abs(x - PLAZA_POS[0]) < 16 && Math.abs(y - PLAZA_POS[1]) < 34) continue;
    kind[i] = Kind.Tree; tree[i] = 60 + (hash2(x, y, 5) % 40);
  }
  // 排水溝預定線：低地的東西向田埂（每 10 行一條），從靠池塘的西端開始往東挖
  const ditchPlan: number[] = [];
  for (let x = 12; x <= 40; x++) for (let y = 20; y <= 76; y += 10) if (kind[idx(x, y)] === Kind.Ground) ditchPlan.push(idx(x, y));

  // 居民：每間房子 PER_HOUSE 人，同一家人同姓；每家最後兩位各有一半機率是小孩
  const residents: Resident[] = [];
  const usedGiven = new Set<string>();
  houses.forEach((house, hi) => {
    const surname = SURNAMES[hi % SURNAMES.length];
    for (let k = 0; k < PER_HOUSE; k++) {
      let gi = rndInt(rngWorld, GIVEN.length);
      for (let t = 0; t < GIVEN.length && usedGiven.has(surname + GIVEN[gi]); t++) gi = (gi + 1) % GIVEN.length;
      usedGiven.add(surname + GIVEN[gi]);
      const isKid = k >= PER_HOUSE - 2 && rndInt(rngWorld, 2) === 0;
      residents.push({
        id: residents.length, name: surname + GIVEN[gi], age: isKid ? rndRange(rngWorld, 5, 12) : rndRange(rngWorld, 16, 62),
        home: hi, x: cx(house.door) * FP + FP / 2, y: cy(house.door) * FP + FP / 2,
        hunger: rndRange(rngWorld, 100, 300), energy: rndRange(rngWorld, 500, 800), social: rndRange(rngWorld, 100, 500),
        act: Act.Sleep, moving: false, path: [], pathIdx: 0, target: house.door, doLeft: 0,
        jobId: -1, carry: 0, load: 0, loadKind: 0, loadTo: -1, lookUntil: 0, fleeRetry: 0, lastCell: house.door, alive: true, workplace: -1, skill: 0,
      });
    }
  });

  const world: World = {
    version: RULES_VERSION, seed, tick: START_TICK, rngWorld, rngAi,
    h, w, m, kind, area, crop, flood, foot, houses, lots, publics, paved: new Uint8Array(CELLS), granary, plaza, residents,
    jobs: [], nextJobId: 1,
    storm: { until: -1, mmPerHour: 0, total: 0, event: -1 },
    areas: AREA_NAMES.map(() => ({ flooding: false, floodEvent: -1, deadThisFlood: 0, lostThisFlood: 0 })),
    stats: { harvested: 0, delivered: 0, eaten: 0, lost: AREA_NAMES.map(() => 0), dayDelivered: 0, dayEaten: 0, woodCut: 0, woodUsed: 0, waterFetched: 0, ditches: 0, techTotal: 0, deaths: 0, births: 0, foodDropped: 0, woodDropped: 0, paved: 0, spoiled: 0 },
    events: [], nextEventId: 1, lastStormEvent: -1, lastLossEvent: -1, fleeLogged: -1,
    pending: [], cmdLog: [], initialFood: granary.food,
    wood: 120, initialWood: 120, tree, tended: new Int32Array(CELLS), well, woodpile, ditchPlan, woodOut: false,
    era: 0, tech: 0, eraTicks: [START_TICK], eraEvent: -1, inventors: [], buildings,
    pollution: 0, temp: 0, tension: 0, invasion: null, ending: null, deathsToday: [], lastFamineEvent: -1, smogEvent: -1, greenhouseEvent: -1,
  };
  assignStaff(world);
  return world;
}

// passable：居民能不能走進這一格。牆和建築本體不能走（門口可以）。
export function passable(world: World, i: number): boolean {
  const k = world.kind[i];
  return k !== Kind.Wall && k !== Kind.Building;
}
