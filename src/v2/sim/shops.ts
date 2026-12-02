// 店家種類與排列（S8，SPEC V2.4 第 12.3.1 節）：聚落雖然密集，店家的種類要多樣，密集但重複會像複製貼上。
// 比喻：逛老街時，柑仔店隔壁是中藥行、再隔壁是理髮店，不會連三間都是同一種店。
// 這份檔案只放資料與排列規則（純函式、不碰 three.js），畫面依它畫招牌、店面擺設、騎樓雜物（render/houseKit.ts 的 shopFront）。
// 和場景單元的行業換代（sim/vignettes.ts、SPEC 第 6.2 節）共用：店名由這張表提供。
// 排列只依建築位置與年代（雜湊），不耗亂數流、不進存檔，模擬的確定性不變。
import { hash2 } from '../../sim/rng.ts';
import { Use, type Site } from './town.ts';

// 一種店：key、中文名、出現的年代範圍（0 戰後 … 4 現在，含頭尾）、招牌顏色與形式、雨遮顏色、騎樓雜物
//   sign：'board' 橫招牌、'vertical' 直立招牌、'lantern' 掛燈籠或布幔
//   clutter：騎樓下擺什麼（'bike' 腳踏車、'scooter' 機車、'pots' 盆栽、'chairs' 紅色塑膠椅、'crates' 木箱貨物、'none'）
export interface ShopType {
  key: string; name: string; eras: [number, number];
  sign: string; signShape: 'board' | 'vertical' | 'lantern'; awning: string; clutter: 'bike' | 'scooter' | 'pots' | 'chairs' | 'crates' | 'none';
}
// SPEC V2.4 第 12.3.1 節的表：戰後 7 種、起飛加 5 種、繁華加 5 種、捷運加 3 種、現在加 4 種；舊行業依年代退場。
export const SHOP_TYPES: ShopType[] = [
  { key: 'grocery', name: '柑仔店', eras: [0, 1], sign: '#c8302a', signShape: 'board', awning: '#d9c49a', clutter: 'crates' },
  { key: 'rice', name: '米店', eras: [0, 2], sign: '#f0e6c8', signShape: 'board', awning: '#b9a07c', clutter: 'crates' },
  { key: 'herbal', name: '中藥行', eras: [0, 4], sign: '#2a2a2a', signShape: 'board', awning: '#6b4a2e', clutter: 'pots' },
  { key: 'smithy', name: '打鐵店', eras: [0, 1], sign: '#4a4a4c', signShape: 'board', awning: '#5a5550', clutter: 'crates' },
  { key: 'cloth', name: '布莊', eras: [0, 2], sign: '#2f5d8a', signShape: 'lantern', awning: '#a8b8c8', clutter: 'none' },
  { key: 'barber', name: '理髮店', eras: [0, 4], sign: '#e8e8e8', signShape: 'vertical', awning: '#c84040', clutter: 'chairs' },
  { key: 'teahouse', name: '茶室', eras: [0, 1], sign: '#7a2a2a', signShape: 'lantern', awning: '#5b3c33', clutter: 'chairs' },
  { key: 'icecafe', name: '冰果室', eras: [1, 3], sign: '#5bc0de', signShape: 'board', awning: '#f2a0a8', clutter: 'chairs' },
  { key: 'photo', name: '照相館', eras: [1, 3], sign: '#d9b44a', signShape: 'vertical', awning: '#3a3a3a', clutter: 'pots' },
  { key: 'pharmacy', name: '西藥房', eras: [1, 4], sign: '#2e8b57', signShape: 'vertical', awning: '#e8e8e0', clutter: 'pots' },
  { key: 'billiards', name: '撞球間', eras: [1, 2], sign: '#1f5f3a', signShape: 'vertical', awning: '#2a2a2a', clutter: 'scooter' },
  { key: 'tailor', name: '裁縫店', eras: [1, 2], sign: '#8a5aa6', signShape: 'board', awning: '#d8c8e0', clutter: 'none' },
  { key: 'video', name: '錄影帶店', eras: [2, 3], sign: '#e0402a', signShape: 'vertical', awning: '#202020', clutter: 'scooter' },
  { key: 'arcade', name: '電動間', eras: [2, 3], sign: '#ff5ab4', signShape: 'vertical', awning: '#3a1a5a', clutter: 'scooter' },
  { key: 'gold', name: '金飾店', eras: [2, 4], sign: '#e8c040', signShape: 'vertical', awning: '#a02020', clutter: 'none' },
  { key: 'buffet', name: '自助餐', eras: [2, 4], sign: '#f0a020', signShape: 'board', awning: '#e8e0c8', clutter: 'chairs' },
  { key: 'betel', name: '檳榔攤', eras: [2, 4], sign: '#30d050', signShape: 'board', awning: '#e8e030', clutter: 'scooter' },
  { key: 'conv', name: '便利商店', eras: [2, 4], sign: '#2a9a5a', signShape: 'board', awning: '#f08030', clutter: 'scooter' },
  { key: 'fastfood', name: '連鎖速食', eras: [3, 4], sign: '#d82020', signShape: 'vertical', awning: '#f0c020', clutter: 'none' },
  { key: 'books', name: '書店', eras: [3, 4], sign: '#3a5a7a', signShape: 'board', awning: '#c8d0d8', clutter: 'bike' },
  { key: 'netcafe', name: '網咖', eras: [3, 4], sign: '#2040c0', signShape: 'vertical', awning: '#101830', clutter: 'scooter' },
  { key: 'drink', name: '手搖飲', eras: [4, 4], sign: '#f6a8c0', signShape: 'board', awning: '#ffffff', clutter: 'scooter' },
  { key: 'claw', name: '夾娃娃機', eras: [4, 4], sign: '#ffd040', signShape: 'vertical', awning: '#e05090', clutter: 'scooter' },
  { key: 'pet', name: '寵物店', eras: [4, 4], sign: '#60b0e0', signShape: 'board', awning: '#f0e8d8', clutter: 'pots' },
];
const BY_KEY = new Map(SHOP_TYPES.map((t, i) => [t.key, i]));

// shopName：某種店的中文名（場景單元共用這張表）。
export function shopName(key: string): string { return SHOP_TYPES[BY_KEY.get(key)!].name; }

// typesOfEra：某個年代有哪幾種店（SHOP_TYPES 的索引）。
export function typesOfEra(era: number): number[] {
  return SHOP_TYPES.map((t, i) => [t, i] as const).filter(([t]) => era >= t.eras[0] && era <= t.eras[1]).map(([, i]) => i);
}

// isShopFront：這棟建築一樓是不是店面。士林老街的街屋列一樓都是店（店屋），其他地方只有用途是店家的才是。
export function isShopFront(s: Site): boolean {
  if (s.use === Use.School || s.use === Use.Field || s.use === Use.Landmark) return false;
  return s.row || s.use === Use.Shop;
}

const AVOID = 5;   // 同一條街往前看幾間：這幾間用過的種類不再用（種類不夠時自動減少）

// shopLayout：某個年代每棟建築是哪一種店（SHOP_TYPES 的索引；不是店面的是 −1）。
// 規則：店面依「所在聚落、朝向、所在列、由西往東」排成一條條街；每間從雜湊起點開始挑，
// 跳過同一條街前 AVOID 間已經用過的種類（相鄰不重複，SPEC V2.4 第 12.3.1 節），所以連續 10 間會有很多種。
// 夜市的攤位不在這裡（那是 landmarks.ts 的攤車）。
export function shopLayout(sites: Site[], era: number): Int16Array {
  const out = new Int16Array(sites.length).fill(-1);
  const pool = typesOfEra(era);
  const avoid = Math.max(0, Math.min(AVOID, pool.length - 2));
  const fronts = sites.map((s, i) => [s, i] as const).filter(([s]) => isShopFront(s));
  // 一條街 = 同聚落、同朝向、同一列（街屋列用 y；其他店家用 y 也一樣，同一列臨同一條路）
  fronts.sort(([a, ia], [b, ib]) => a.district - b.district || a.face - b.face || a.y - b.y || a.x - b.x || ia - ib);
  let street = '', recent: number[] = [];
  for (const [s, i] of fronts) {
    const key = `${s.district}.${s.face}.${s.y}`;
    if (key !== street) { street = key; recent = []; }
    const start = hash2(i, era, 401) % pool.length;
    let pick = pool[start];
    for (let k = 0; k < pool.length; k++) {
      const t = pool[(start + k) % pool.length];
      if (!recent.slice(-avoid).includes(t)) { pick = t; break; }
    }
    out[i] = pick;
    recent.push(pick);
  }
  return out;
}

// ===== 住宅種類（戰後）=====
// 戰後的住宅：日式宿舍（深色木板牆、黑瓦）、紅磚三合院（鄉下聚落）、眷村平房（灰色矮房，在眷村範圍）、一般洋樓（原本的樣子）。
// 起飛以後的透天厝、公寓、電梯大樓由 render/houseKit.ts 的 buildModern 依年代與層數畫，不在這裡分。
export type HouseKind = 'plain' | 'dorm' | 'farm' | 'military';
