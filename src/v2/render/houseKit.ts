// 中等細節的程式生成房屋（T1.5）：用方塊和三角柱拼出地基、牆、門窗、騎樓、招牌、屋頂。
// 比喻：樂高。每種房子是一張「拼法」，零件只有方塊與屋頂兩種，顏色直接寫在頂點上（vertex color），不用貼圖。
// 一棟約 150–400 個三角面；同一個分塊的房子合併成一個網格，一次 draw call 畫完。
// 區域座標：正面朝 +Z，寬 W 沿 X、深 D 沿 Z，原點在佔地中心的地面。外面再用矩陣轉到世界座標。
import * as THREE from 'three';
import { SHOP_TYPES, type HouseKind } from '../sim/shops.ts';

// GeoBuilder：累積頂點、法線、顏色，最後輸出一個 BufferGeometry。
export class GeoBuilder {
  pos: number[] = []; nor: number[] = []; col: number[] = [];
  private m = new THREE.Matrix4();
  private nm = new THREE.Matrix3();
  private v = new THREE.Vector3();
  private c = new THREE.Color();

  // setTransform：之後加入的零件都套用這個矩陣（只用旋轉 + 平移，法線跟著旋轉）。
  setTransform(m: THREE.Matrix4): void { this.m.copy(m); this.nm.getNormalMatrix(m); }

  // tri：加一個三角形（區域座標），法線用三點外積算。
  private tri(a: number[], b: number[], c: number[], color: THREE.Color): void {
    const ab = new THREE.Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]), ac = new THREE.Vector3(c[0] - a[0], c[1] - a[1], c[2] - a[2]);
    const n = ab.cross(ac).normalize().applyMatrix3(this.nm).normalize();
    for (const p of [a, b, c]) {
      this.v.set(p[0], p[1], p[2]).applyMatrix4(this.m);
      this.pos.push(this.v.x, this.v.y, this.v.z);
      this.nor.push(n.x, n.y, n.z);
      this.col.push(color.r, color.g, color.b);
    }
  }
  private quad(a: number[], b: number[], c: number[], d: number[], color: THREE.Color): void { this.tri(a, b, c, color); this.tri(a, c, d, color); }

  // box：方塊。(cx, cz) 是底面中心，y0 是底面高度；sx、sy、sz 是寬、高、深。skipBottom 省掉看不到的底面。
  box(cx: number, y0: number, cz: number, sx: number, sy: number, sz: number, color: string | THREE.Color, skipBottom = true): void {
    const col = typeof color === 'string' ? this.c.set(color).clone() : color;
    const x0 = cx - sx / 2, x1 = cx + sx / 2, y1 = y0 + sy, z0 = cz - sz / 2, z1 = cz + sz / 2;
    this.quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], col);   // 前 +Z
    this.quad([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], col);   // 後
    this.quad([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], col);   // 右 +X
    this.quad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], col);   // 左
    this.quad([x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], col);   // 頂
    if (!skipBottom) this.quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], col);
  }

  // gable：兩坡屋頂（三角柱）。屋脊沿 X（alongX）或沿 Z；w、d 含屋簷。
  gable(cx: number, y0: number, cz: number, w: number, h: number, d: number, color: string, alongX: boolean): void {
    const col = this.c.set(color).clone(), dark = col.clone().multiplyScalar(0.75);
    const x0 = cx - w / 2, x1 = cx + w / 2, z0 = cz - d / 2, z1 = cz + d / 2, y1 = y0 + h;
    if (alongX) {
      this.quad([x0, y0, z1], [x1, y0, z1], [x1, y1, cz], [x0, y1, cz], col);   // 前坡
      this.quad([x1, y0, z0], [x0, y0, z0], [x0, y1, cz], [x1, y1, cz], col);   // 後坡
      this.tri([x1, y0, z1], [x1, y0, z0], [x1, y1, cz], dark);                  // 山牆
      this.tri([x0, y0, z0], [x0, y0, z1], [x0, y1, cz], dark);
    } else {
      this.quad([x1, y0, z1], [x1, y0, z0], [cx, y1, z0], [cx, y1, z1], col);
      this.quad([x0, y0, z0], [x0, y0, z1], [cx, y1, z1], [cx, y1, z0], col);
      this.tri([x0, y0, z1], [x1, y0, z1], [cx, y1, z1], dark);
      this.tri([x1, y0, z0], [x0, y0, z0], [cx, y1, z0], dark);
    }
  }

  // hip：四坡屋頂（廡殿頂）。底面 w × d、高 h，屋脊沿 X、長 ridge（0 就是四角錐，中正紀念堂的八角頂用它近似）。
  // 前後是梯形坡、左右是三角形坡；宮殿式建築的大屋頂都用它疊幾層。
  hip(cx: number, y0: number, cz: number, w: number, d: number, h: number, ridge: number, color: string): void {
    const col = this.c.set(color).clone(), dark = col.clone().multiplyScalar(0.8);
    const x0 = cx - w / 2, x1 = cx + w / 2, z0 = cz - d / 2, z1 = cz + d / 2, y1 = y0 + h, r0 = cx - ridge / 2, r1 = cx + ridge / 2;
    this.quad([x0, y0, z1], [x1, y0, z1], [r1, y1, cz], [r0, y1, cz], col);    // 前坡
    this.quad([x1, y0, z0], [x0, y0, z0], [r0, y1, cz], [r1, y1, cz], col);    // 後坡
    this.tri([x1, y0, z1], [x1, y0, z0], [r1, y1, cz], dark);                   // 右坡
    this.tri([x0, y0, z0], [x0, y0, z1], [r0, y1, cz], dark);                   // 左坡
  }

  // shed：單坡屋頂，前低後高（街屋一樓騎樓上的雨遮、平房的披水）。
  shed(cx: number, y0: number, cz: number, w: number, hFront: number, hBack: number, d: number, color: string): void {
    const col = this.c.set(color).clone();
    const x0 = cx - w / 2, x1 = cx + w / 2, z0 = cz - d / 2, z1 = cz + d / 2;
    this.quad([x0, y0 + hFront, z1], [x1, y0 + hFront, z1], [x1, y0 + hBack, z0], [x0, y0 + hBack, z0], col);
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.computeBoundingSphere();
    return g;
  }
}

// ===== 拼法 =====
const FLOOR = 3.3;
const GLASS = '#2c3238', FRAME = '#d9d2c2', DOOR = '#4a3426', STONE = '#8d877c';

// windowsFront：在正面（z = D/2）沿寬度排 n 扇窗，窗台高 sill。
function windowsFront(g: GeoBuilder, W: number, D: number, y: number, n: number, ww = 1.1, wh = 1.3): void {
  for (let k = 0; k < n; k++) {
    const x = -W / 2 + W * (k + 0.5) / n;
    g.box(x, y - 0.08, D / 2 + 0.02, ww + 0.2, 0.1, 0.2, FRAME);          // 窗台
    g.box(x, y, D / 2 + 0.01, ww, wh, 0.08, GLASS);
  }
}
// windowsSide：兩側牆各排 n 扇窗。
function windowsSide(g: GeoBuilder, W: number, D: number, y: number, n: number): void {
  for (let k = 0; k < n; k++) {
    const z = -D / 2 + D * (k + 0.5) / n;
    for (const s of [-1, 1]) g.box(s * (W / 2 + 0.01), y, z, 0.08, 1.2, 1.0, GLASS);
  }
}

export interface HouseSpec {
  W: number; D: number; floors: number; wall: string; roof: string; kind: 'house' | 'shop' | 'workshop' | 'school' | 'row'; sign: string;
  era?: number;        // 樣式年代（T2）：0 戰後（預設）、1 起飛、2 繁華、3 捷運、4 現在
  scaffold?: boolean;  // 搭鷹架改建中
  seed?: number;       // 雜湊種子（決定招牌、冷氣機位置等小變化）
  shop?: number;       // 店面是哪一種店（S8，sim/shops.ts 的 SHOP_TYPES 索引）；−1 或沒有表示不是店面
  house?: HouseKind;   // 戰後住宅的種類（S8）：日式宿舍、紅磚三合院、眷村平房、一般洋樓
}

// buildHouse：依拼法把一棟房子加進 g（區域座標）。
export function buildHouse(g: GeoBuilder, s: HouseSpec): void {
  // T2：改建中畫鷹架；戰後以外的年代改用 buildModern（住家、店家、街屋）
  if (s.scaffold) { buildScaffold(g, s); return; }
  if ((s.era ?? 0) > 0 && (s.kind === 'house' || s.kind === 'shop' || s.kind === 'row')) { buildModern(g, s); return; }
  const { W, D, floors } = s, H = floors * FLOOR;
  if (s.kind === 'row') { buildRow(g, s); return; }
  g.box(0, -0.6, 0, W, 1.0, D, STONE);                                  // 地基（往地下埋一點，斜坡上不會懸空）
  g.box(0, 0.4, 0, W - 0.3, H, D - 0.3, s.wall);                        // 牆身
  const top = 0.4 + H;
  if (s.kind === 'school') {
    // 學校：紅磚兩層、白色腰帶、整排窗、正中央的門廊
    g.box(0, 0.4 + FLOOR - 0.15, 0, W - 0.1, 0.3, D - 0.1, FRAME);
    for (let f = 0; f < floors; f++) windowsFront(g, W - 0.3, D - 0.3, 1.4 + f * FLOOR, Math.max(2, Math.round(W / 3)));
    g.box(0, 0.4, D / 2, 3.2, 3.0, 1.6, FRAME);
    g.gable(0, top, 0, W + 0.8, 2.6, D + 0.8, s.roof, W >= D);
    return;
  }
  if (s.kind === 'workshop') {
    // 工坊：大門、煙囪、淺灰鐵皮屋頂
    g.box(0, 0.4, D / 2 - 0.1, Math.min(W - 1.5, 4), 3.2, 0.2, '#5d5952');
    g.box(W / 2 - 1.2, top, -D / 4, 0.8, 3.5, 0.8, '#6a5f55');
    windowsSide(g, W - 0.3, D - 0.3, 1.6, Math.max(1, Math.round(D / 4)));
    g.gable(0, top, 0, W + 0.6, 1.6, D + 0.6, '#8b8f93', W >= D);
    return;
  }
  // 住家與店家
  if (s.kind === 'shop') {
    // 店面：一樓正面整片木板門，上面招牌與帆布雨遮
    g.box(0, 0.4, D / 2 - 0.1, W - 0.8, 2.5, 0.2, '#7a5636');
    g.box(0, 3.0, D / 2 + 0.05, W - 1.0, 0.7, 0.12, s.sign);
    // [舊代碼備查 2026-12-02] 雨遮原本一律 '#b9a07c'；S8 依店的種類換色
    g.shed(0, 2.6, D / 2 + 0.7, W - 0.6, 0, 0.4, 1.4, s.shop !== undefined && s.shop >= 0 ? SHOP_TYPES[s.shop].awning : '#b9a07c');
    if (floors > 1) windowsFront(g, W - 0.3, D - 0.3, 1.2 + FLOOR, 2);
  } else if (s.house && s.house !== 'plain' && floors === 1) {
    buildOldHouse(g, s); return;
  } else {
    g.box(0, 0.4, D / 2 - 0.1, 1.0, 2.1, 0.22, DOOR);                     // 門
    g.box(0, 2.6, D / 2 + 0.4, 1.8, 0.1, 0.9, s.roof);                    // 門上的雨遮
    const n = W >= 7 ? 2 : 1;
    for (let k = 0; k < n; k++) {
      const x = (k === 0 ? -1 : 1) * W / 4 + (n === 1 ? W / 4 : 0);
      g.box(x, 1.2, D / 2 - 0.1, 1.2, 1.1, 0.22, GLASS);
    }
    for (let f = 1; f < floors; f++) windowsFront(g, W - 0.3, D - 0.3, 1.2 + f * FLOOR, 2);
  }
  windowsSide(g, W - 0.3, D - 0.3, 1.4, Math.max(1, Math.round(D / 5)));
  for (let f = 0; f < floors; f++) g.box(0, 1.4 + f * FLOOR, -(D - 0.3) / 2 - 0.01, 1.1, 1.1, 0.08, GLASS);   // 背面窗
  if (floors === 1) g.gable(0, top, 0, W + 1.0, 2.1, D + 1.0, s.roof, W >= D);
  else {
    // 兩層樓的洋樓：平頂加女兒牆（屋頂邊緣的矮牆）與水塔
    g.box(0, top, 0, W - 0.1, 0.25, D - 0.1, FRAME);
    for (const [x, z, sx, sz] of [[0, D / 2 - 0.25, W - 0.1, 0.2], [0, -D / 2 + 0.25, W - 0.1, 0.2], [W / 2 - 0.25, 0, 0.2, D - 0.1], [-W / 2 + 0.25, 0, 0.2, D - 0.1]]) g.box(x, top + 0.25, z, sx, 0.9, sz, s.wall);
    g.box(-W / 4, top + 0.25, -D / 4, 1.2, 1.4, 1.2, '#8a8f8c');
  }
}

// buildRow：紅磚街屋（亭仔腳）：一樓正面退縮 2.5 公尺做騎樓，兩根騎樓柱撐起二樓；正面山牆比屋頂高、頂上有線腳。
// 和 Blender 紅磚街屋樣品同一種房子，遠一點看時用它，近看換成樣品（見 nearHouses.ts）。
function buildRow(g: GeoBuilder, s: HouseSpec): void {
  const { W, D, floors } = s, H = floors * FLOOR, ARC = 2.5;
  g.box(0, -0.6, 0, W, 0.8, D, STONE);
  g.box(0, 0.2, -ARC / 2, W - 0.1, FLOOR, D - ARC, s.wall);                 // 一樓（退縮）
  g.box(0, 0.2, ARC / 2 - 0.2, W - 1.2, 2.4, 0.15, '#6f5238');              // 一樓店面木門板（在騎樓深處）
  g.box(0, 0.2, ARC / 2 - 0.25 + 0.2, W - 0.4, 0.05, ARC + 0.4, '#a39886'); // 騎樓地坪
  for (const sx of [-1, 1]) g.box(sx * (W / 2 - 0.3), 0.2, D / 2 - 0.3, 0.55, FLOOR, 0.55, s.wall);   // 騎樓柱
  if (floors > 1) {
    g.box(0, 0.2 + FLOOR, 0, W - 0.1, H - FLOOR, D, s.wall);               // 二樓以上（不退縮，蓋在騎樓上）
    g.box(0, 0.2 + FLOOR - 0.3, D / 2 + 0.02, W, 0.35, 0.1, FRAME);        // 樓層腰帶
    windowsFront(g, W - 0.6, D, 1.1 + FLOOR, 2, 0.9, 1.5);
  } else {
    g.shed(0, 0.2 + FLOOR, 0, W, 0, 0.9, D + 0.6, s.roof);
  }
  // 背面：後門與每層一扇小窗（街屋背對背排列時，從後巷看過去也不會是整片白牆）
  g.box(0, 0.2, -D / 2 - 0.01, 0.9, 2.0, 0.12, DOOR);
  for (let f = 0; f < floors; f++) g.box(W / 4, 1.3 + f * FLOOR, -D / 2 - 0.02, 0.8, 1.0, 0.1, GLASS);
  // 正面山牆：高出屋頂 1.3 公尺，頂上一道白色線腳；招牌掛在騎樓上方
  const top = 0.2 + H;
  g.box(0, top, D / 2 - 0.15, W, 1.3, 0.3, s.wall);
  g.box(0, top + 1.3, D / 2 - 0.15, W + 0.15, 0.18, 0.45, FRAME);
  g.box(0, top, -0.2, W - 0.1, 0.2, D - 0.6, '#77706a');                  // 平頂
  // [舊代碼備查 2026-12-02] 原本一律畫招牌：g.box(0, 0.2 + FLOOR − 0.95, D / 2 + 0.05, W − 0.9, 0.55, 0.1, s.sign)；
  //   S8 街屋列的招牌改由 shopFront 依店的種類畫（共用的街屋幾何不帶招牌，sign 給空字串）
  if (s.sign) g.box(0, 0.2 + FLOOR - 0.95, D / 2 + 0.05, W - 0.9, 0.55, 0.1, s.sign);
}

// ===== T2 年代樣式 =====
// 起飛（1960–79）洗石子透天、繁華（1980–95）磁磚公寓、捷運與現在（1996–）新大樓。
// 素材規格書第六節的五種街屋風格；零件仍是方塊，靠比例、顏色、鐵窗、冷氣機、頂樓加蓋、招牌做出年代感。
const ERA_WALLS = [
  [],
  ['#b9b3a6', '#c8c1b1', '#a9a497'],                 // 起飛：洗石子（灰、米灰）
  ['#9a5a45', '#c9b9a0', '#8a8d93', '#b07a5c'],      // 繁華：二丁掛磁磚（磚紅、米色、灰）
  ['#d6d2ca', '#b9c0c6', '#cbbfa9'],                 // 捷運：石材、淺灰
  ['#e2e0db', '#8fa8b8', '#c9cfd3'],                 // 現在：淺色石材、藍灰玻璃
];

// buildModern：起飛以後的房子。一樓（住家門／店面鐵捲門／街屋騎樓）＋ 每層窗、鐵窗、陽台 ＋ 屋頂（加蓋、水塔）。
function buildModern(g: GeoBuilder, s: HouseSpec): void {
  const era = s.era!, h = s.seed ?? 0, pal = ERA_WALLS[era], wall = pal[h % pal.length];
  const W = s.W, D = s.D, F = Math.max(1, s.floors), H = F * FLOOR, row = s.kind === 'row', ARC = row ? 2.5 : 0;
  g.box(0, -0.6, 0, W, 0.8, D, STONE);
  // 一樓：街屋保留騎樓（台北的騎樓延續到現在）；其他房子一樓整面
  if (row) {
    g.box(0, 0.2, -ARC / 2, W - 0.1, FLOOR, D - ARC, wall);
    for (const sx of [-1, 1]) g.box(sx * (W / 2 - 0.3), 0.2, D / 2 - 0.3, 0.5, FLOOR, 0.5, wall);
    g.box(0, 0.2, D / 2 - ARC - 0.05, W - 1.0, 2.6, 0.12, era >= 2 ? '#8e9296' : '#6f5238');   // 店面：木門板 → 鐵捲門
    if (F > 1) g.box(0, 0.2 + FLOOR, 0, W - 0.1, H - FLOOR, D, wall);
  } else {
    g.box(0, 0.2, 0, W - 0.3, H, D - 0.3, wall);
    if (s.kind === 'shop') g.box(0, 0.2, D / 2 - 0.1, W - 1.0, 2.7, 0.2, era >= 2 ? '#8e9296' : '#7a5636');
    else g.box(0, 0.2, D / 2 - 0.1, 1.1, 2.2, 0.22, era >= 3 ? '#3a4a55' : DOOR);
  }
  const front = row ? D / 2 : (D - 0.3) / 2;
  // 樓層：每層 2 扇窗（新大樓改成整條玻璃帶）；起飛、繁華加鐵窗（窗外一格格的鐵條），每層隨機一台冷氣機
  for (let f = 1; f < F; f++) {
    const y = 0.2 + f * FLOOR;
    if (era >= 3) {
      g.box(0, y + 0.9, front + 0.02, W - 0.8, 1.6, 0.08, era === 4 ? '#5f7f94' : GLASS);
      g.box(0, y + 0.05, front + 0.05, W - 0.2, 0.25, 0.15, FRAME);
    } else {
      const n = W >= 6 ? 2 : 1;
      for (let k = 0; k < n; k++) {
        const x = n === 1 ? 0 : (k ? 1 : -1) * W / 4;
        g.box(x, y + 1.0, front + 0.02, 1.2, 1.3, 0.08, GLASS);
        // 鐵窗：外框 + 3 根直條（起飛是花樣鐵窗，繁華是白色不鏽鋼）
        const bar = era === 1 ? '#3b3b3b' : '#d8d8d4';
        g.box(x, y + 0.95, front + 0.25, 1.4, 0.06, 0.4, bar);
        g.box(x, y + 2.35, front + 0.25, 1.4, 0.06, 0.4, bar);
        for (const bx of [-0.5, 0, 0.5]) g.box(x + bx, y + 0.95, front + 0.42, 0.04, 1.4, 0.04, bar);
      }
      if ((h >> f) % 3 === 0) g.box(W / 2 - 0.7, y + 0.6, front + 0.35, 0.8, 0.55, 0.5, '#e4e4e0');   // 冷氣室外機
    }
  }
  // 招牌：店家與街屋掛直立招牌（繁華以後），起飛是橫招牌
  if (s.kind === 'shop' || row) {
    if (era >= 2) g.box(W / 2 - 0.2, FLOOR * 0.9, front + 0.7, 0.15, Math.min(H - 1.5, FLOOR * 2.2), 1.0, s.sign);
    else g.box(0, FLOOR - 0.6, front + 0.06, W - 0.9, 0.55, 0.1, s.sign);
  }
  // 屋頂：女兒牆；繁華以後加水塔，繁華與捷運有些人家頂樓加蓋（鐵皮屋）
  const top = 0.2 + H;
  for (const [x, z, sx, sz] of [[0, D / 2 - 0.2, W, 0.2], [0, -D / 2 + 0.2, W, 0.2], [W / 2 - 0.15, 0, 0.2, D], [-W / 2 + 0.15, 0, 0.2, D]]) g.box(x, top, z, sx, 0.9, sz, wall);
  if (era >= 2) g.box(-W / 4, top, -D / 4, 1.1, 1.3, 1.1, '#9aa3a6');
  if ((era === 2 || era === 3) && h % 3 === 0) {
    g.box(0, top, -D / 6, W - 0.6, 2.6, D * 0.55, '#a7b7bf');
    g.shed(0, top + 2.6, -D / 6, W - 0.4, 0, 0.5, D * 0.55 + 0.4, '#8b9aa3');
  }
}

// buildScaffold：改建中的鷹架：竹（戰後、起飛）或鐵管鷹架的格子，外面罩一層綠色防塵網（只罩正面與兩側）。
function buildScaffold(g: GeoBuilder, s: HouseSpec): void {
  const W = s.W, D = s.D, F = Math.max(1, s.floors), H = F * FLOOR + 1;
  const pole = (s.era ?? 0) <= 1 ? '#a8925f' : '#8d8f91';
  g.box(0, -0.6, 0, W, 0.8, D, STONE);
  g.box(0, 0.2, 0, W - 1.2, H * 0.6, D - 1.2, '#9a948a');                 // 拆到一半的舊房子
  for (const x of [-W / 2, 0, W / 2]) for (const z of [-D / 2, D / 2]) g.box(x, 0.2, z, 0.12, H, 0.12, pole);
  for (let y = 2; y < H; y += 2) {
    g.box(0, y, D / 2, W, 0.08, 0.08, pole); g.box(0, y, -D / 2, W, 0.08, 0.08, pole);
    g.box(W / 2, y, 0, 0.08, 0.08, D, pole); g.box(-W / 2, y, 0, 0.08, 0.08, D, pole);
  }
  g.box(0, 0.6, D / 2 + 0.1, W + 0.1, H - 0.8, 0.05, '#3f6b4a');
  g.box(W / 2 + 0.1, 0.6, 0, 0.05, H - 0.8, D * 0.7, '#3f6b4a');
}

// ===== T6 地震：瓦礫與震裂（SPEC 第 9 節）=====
// 玩具感的倒塌：房子變成一堆積木碎塊，殘留一角斷牆和一片歪掉的屋頂；不畫人被壓在下面。
// 碎塊位置與大小用 seed 推出的簡單亂數（LCG，線性同餘產生器），同一棟每次重建分塊都長一樣。自學關鍵字：LCG、procedural debris。

// lcg：回傳一個 0..1 的亂數產生器（只給畫面用，不影響模擬的確定性）。
function lcg(seed: number): () => number {
  let x = (seed >>> 0) || 1;
  return () => { x = (Math.imul(x, 1664525) + 1013904223) >>> 0; return x / 4294967296; };
}

// buildRubble：倒塌的房子。中間堆高、四周散開；顏色取牆色、屋頂色和灰色水泥塊。
export function buildRubble(g: GeoBuilder, s: HouseSpec): void {
  const { W, D } = s, r = lcg(s.seed ?? 1);
  g.box(0, -0.6, 0, W, 0.9, D, STONE);                                   // 地基還在
  const cols = [s.wall, s.wall, s.roof, '#9b958a', '#6f6a62'];
  for (let i = 0; i < 18; i++) {
    const ax = (r() - 0.5) * W * 0.9, az = (r() - 0.5) * D * 0.9;
    const near = 1 - Math.min(1, Math.hypot(ax / W, az / D) * 1.6);    // 越靠中間堆越高
    const sx = 0.5 + r() * 1.8, sz = 0.5 + r() * 1.8, sy = 0.25 + r() * (0.5 + near * 1.4);
    g.box(ax, 0.3 + r() * near * 0.6, az, sx, sy, sz, cols[(r() * cols.length) | 0]);
  }
  g.box(-W / 2 + 0.4, 0.3, -D / 2 + 0.4, 0.5, 1.6 + r() * 1.6, D * 0.45, s.wall);   // 一角斷牆
  g.gable(W * 0.12, 0.9, D * 0.05, W * 0.6, 0.8, D * 0.5, s.roof, r() < 0.5);       // 塌下來的一片屋頂
}

// addCracks：震裂的房子：正面牆上一道黑色裂縫（三段折線），牆角掉一小堆碎塊。房子本身照常畫。
export function addCracks(g: GeoBuilder, s: HouseSpec): void {
  const { W, D } = s, r = lcg((s.seed ?? 1) + 7), z = D / 2 - 0.1;
  let x = (r() - 0.5) * W * 0.5, y = 0.6 + r() * 0.8;
  for (let k = 0; k < 3; k++) {
    const dx = (r() - 0.5) * 1.2, dy = 0.8 + r() * 0.6;
    g.box(x + dx / 2, y, z, Math.abs(dx) + 0.12, dy, 0.08, '#1d1b19');
    x += dx; y += dy;
  }
  for (let i = 0; i < 4; i++) g.box(W / 2 - 0.3 + (r() - 0.5) * 0.9, 0.3, D / 2 + 0.5 + r() * 0.8, 0.3 + r() * 0.5, 0.2 + r() * 0.3, 0.3 + r() * 0.5, i % 2 ? s.wall : '#8a847a');
}

// ===== S8：戰後住宅種類 =====
// buildOldHouse：日式宿舍（深色雨淋板木牆、架高地板、黑瓦、緣側）、紅磚三合院（正身加兩側護龍，紅瓦）、
// 眷村平房（灰色矮牆、單坡水泥瓦、門口一排盆栽）。都是一層樓；兩層樓的房子照原本的洋樓畫。
function buildOldHouse(g: GeoBuilder, s: HouseSpec): void {
  const { W, D } = s;
  if (s.house === 'dorm') {
    g.box(0, -0.6, 0, W, 1.2, D, STONE);                                   // 架高的地基
    g.box(0, 0.6, 0, W - 0.4, 2.6, D - 0.4, '#5a4632');                    // 雨淋板木牆
    g.box(0, 0.6, D / 2 - 0.15, W - 0.6, 0.35, 0.8, '#7a6248');             // 緣側（木板走廊）
    g.box(-W / 4, 1.2, D / 2 - 0.19, 1.6, 1.4, 0.06, '#e8e0cc');            // 紙拉門
    g.box(W / 4, 1.4, D / 2 - 0.19, 1.2, 1.0, 0.06, GLASS);
    g.gable(0, 3.2, 0, W + 1.2, 2.2, D + 1.2, '#2e2c2c', W >= D);           // 黑瓦
    return;
  }
  if (s.house === 'farm') {
    // 三合院：正身在後、兩側護龍往前伸，中間是曬穀場（禾埕）
    const wing = Math.min(2.6, W * 0.25);
    g.box(0, -0.6, 0, W, 0.8, D, STONE);
    g.box(0, 0.2, -D / 4, W - 0.3, 2.8, D / 2 - 0.2, '#a2503a');                       // 正身
    for (const sx of [-1, 1]) g.box(sx * (W / 2 - wing / 2 - 0.15), 0.2, D / 6, wing, 2.4, D * 0.6, '#a85a40');   // 護龍
    g.box(0, 0.2, D / 4, W - 2 * wing - 0.4, 0.05, D / 2 - 0.4, '#c8b896');            // 禾埕
    g.box(0, 0.2, -0.05, 1.1, 2.1, 0.2, DOOR);
    g.gable(0, 3.0, -D / 4, W + 0.6, 1.8, D / 2 + 0.6, '#9a4a32', true);
    for (const sx of [-1, 1]) g.gable(sx * (W / 2 - wing / 2 - 0.15), 2.6, D / 6, wing + 0.5, 1.3, D * 0.6 + 0.4, '#9a4a32', false);
    return;
  }
  // 眷村平房
  g.box(0, -0.6, 0, W, 0.8, D, STONE);
  g.box(0, 0.2, 0, W - 0.3, 2.6, D - 0.3, '#9c9a92');
  g.box(0, 0.2, D / 2 - 0.1, 0.95, 2.1, 0.22, '#3f5a6a');                     // 綠漆木門
  g.box(W / 4, 1.2, D / 2 - 0.1, 1.1, 1.0, 0.22, GLASS);
  g.shed(0, 2.8, 0, W + 0.6, 0, 0.8, D + 0.6, '#6e6a64');
  for (let k = 0; k < 3; k++) g.box(-W / 2 + 0.6 + k * 0.6, 0.2, D / 2 + 0.4, 0.35, 0.4, 0.35, '#3f6a3a');   // 門口盆栽
}

// ===== S8：店面（招牌、店面擺設、騎樓雜物）=====
// 每種店的擺設：在店門口排幾個方塊（x 沿店寬、y 離地、z 從店門往外、寬高深、顏色），表驅動，新增店種只要加一行。
type Item = [number, number, number, number, number, number, string];
const GOODS: Record<string, Item[]> = {
  grocery: [[-0.9, 0, 0.3, 0.9, 1.2, 0.4, '#8a6a46'], [-0.9, 0.9, 0.5, 0.8, 0.25, 0.25, '#e8b84a'], [0.6, 0, 0.4, 0.8, 0.6, 0.6, '#c8a070'], [0.6, 0.6, 0.4, 0.5, 0.3, 0.4, '#d84a3a']],
  rice: [[-0.8, 0, 0.5, 0.6, 0.7, 0.5, '#e4d6b0'], [0, 0, 0.5, 0.6, 0.7, 0.5, '#e4d6b0'], [0.8, 0, 0.5, 0.6, 0.55, 0.5, '#d8c8a0'], [0, 0.7, 0.5, 0.5, 0.35, 0.4, '#e4d6b0']],
  herbal: [[0, 0, 0.2, 2.2, 1.9, 0.4, '#6b4a2e'], [-0.6, 0.9, 0.45, 0.25, 0.3, 0.15, '#c8b070'], [0.6, 0.9, 0.45, 0.25, 0.3, 0.15, '#c8b070']],
  smithy: [[0.4, 0, 0.7, 0.7, 0.6, 0.4, '#2a2a2c'], [-0.7, 0, 0.4, 0.8, 0.9, 0.8, '#5a3a2a'], [-0.7, 0.9, 0.4, 0.4, 0.15, 0.4, '#e05a20']],
  cloth: [[-0.8, 0, 0.4, 0.3, 1.4, 0.3, '#c84a4a'], [-0.3, 0, 0.4, 0.3, 1.4, 0.3, '#4a7ac8'], [0.2, 0, 0.4, 0.3, 1.4, 0.3, '#e8c84a'], [0.7, 0, 0.4, 0.3, 1.4, 0.3, '#5aa05a']],
  barber: [[-1.0, 0, 0.9, 0.18, 1.8, 0.18, '#f0f0f0'], [-1.0, 0.4, 0.9, 0.2, 0.25, 0.2, '#d02020'], [-1.0, 1.0, 0.9, 0.2, 0.25, 0.2, '#2040c0'], [0.4, 0, 0.3, 0.6, 0.9, 0.6, '#b02a2a']],
  teahouse: [[0, 0, 0.8, 0.9, 0.7, 0.9, '#6a4a2a'], [-0.8, 0, 0.8, 0.35, 0.45, 0.35, '#5a3a22'], [0.8, 0, 0.8, 0.35, 0.45, 0.35, '#5a3a22']],
  icecafe: [[-0.6, 0, 0.3, 1.0, 1.0, 0.6, '#f0f4f8'], [-0.6, 1.0, 0.3, 0.9, 0.1, 0.5, '#9ad0f0'], [0.8, 0, 0.9, 0.7, 0.7, 0.7, '#e8e8e8']],
  photo: [[-0.6, 0.6, 0.15, 0.7, 0.9, 0.1, '#e8d8a8'], [0.4, 0.8, 0.15, 0.5, 0.6, 0.1, '#d8c890'], [0.9, 0, 0.6, 0.4, 1.1, 0.4, '#2a2a2a']],
  pharmacy: [[0, 0, 0.3, 2.0, 1.0, 0.5, '#e8f0f0'], [0, 1.0, 0.3, 2.0, 0.6, 0.45, '#9ac8d8'], [0.9, 1.7, 0.1, 0.4, 0.4, 0.1, '#2e8b57']],
  billiards: [[0, 0, 0.9, 1.6, 0.8, 0.9, '#1f6a3a']],
  tailor: [[-0.6, 0, 0.5, 0.35, 1.6, 0.3, '#d8c0a0'], [-0.6, 1.0, 0.5, 0.5, 0.5, 0.35, '#8a5aa6'], [0.6, 0, 0.4, 1.0, 0.8, 0.6, '#7a5a3a']],
  video: [[-0.5, 0, 0.2, 1.2, 1.8, 0.35, '#2a2a30'], [-0.5, 0.4, 0.4, 1.1, 0.25, 0.05, '#e04040'], [-0.5, 1.0, 0.4, 1.1, 0.25, 0.05, '#40a0e0']],
  arcade: [[-0.7, 0, 0.4, 0.6, 1.6, 0.6, '#3a1a5a'], [0.1, 0, 0.4, 0.6, 1.6, 0.6, '#1a3a5a'], [-0.7, 1.0, 0.72, 0.5, 0.35, 0.04, '#ff5ab4']],
  gold: [[0, 0, 0.3, 2.0, 1.0, 0.5, '#5a1a1a'], [0, 1.0, 0.3, 2.0, 0.45, 0.45, '#f0d060']],
  buffet: [[0, 0, 0.3, 2.0, 0.9, 0.7, '#c0c4c8'], [-0.5, 0.9, 0.3, 0.5, 0.12, 0.4, '#e8a040'], [0.3, 0.9, 0.3, 0.5, 0.12, 0.4, '#60a040']],
  betel: [[0, 0, 0.8, 1.2, 1.3, 0.9, '#e8f8e8'], [0, 1.3, 0.8, 1.3, 0.15, 1.0, '#30d050']],
  conv: [[0, 0.1, 0.05, 2.4, 2.2, 0.08, '#d8eef0'], [-0.9, 0, 0.6, 0.6, 1.8, 0.5, '#f0f4f8'], [0.7, 0, 0.7, 0.8, 0.9, 0.4, '#e04040']],
  fastfood: [[0, 0, 0.4, 2.0, 1.0, 0.5, '#d82020'], [0, 1.6, 0.1, 1.8, 0.5, 0.1, '#f0c020']],
  books: [[-0.7, 0, 0.25, 0.9, 1.8, 0.35, '#6a4a2e'], [0.6, 0, 0.6, 1.0, 0.8, 0.6, '#c8b08a'], [0.6, 0.8, 0.6, 0.9, 0.12, 0.5, '#4a6a9a']],
  netcafe: [[0, 0.1, 0.05, 2.4, 2.2, 0.08, '#202838'], [0, 2.0, 0.1, 1.6, 0.3, 0.1, '#40a0ff']],
  drink: [[0, 0, 0.5, 1.8, 1.0, 0.6, '#f8d8e4'], [-0.5, 1.0, 0.5, 0.2, 0.35, 0.2, '#e8c080'], [0.2, 1.0, 0.5, 0.2, 0.35, 0.2, '#a8e0a0']],
  claw: [[-0.8, 0, 0.6, 0.8, 1.7, 0.8, '#ffd040'], [0.2, 0, 0.6, 0.8, 1.7, 0.8, '#60c0f0'], [-0.8, 0.8, 1.0, 0.6, 0.6, 0.05, '#f0f0ff']],
  pet: [[-0.6, 0, 0.6, 0.6, 0.5, 0.5, '#c8c8c0'], [0.2, 0, 0.6, 0.6, 0.5, 0.5, '#c8c8c0'], [-0.2, 0.5, 0.6, 0.6, 0.5, 0.5, '#d8d0b8']],
};
// 騎樓雜物：放在店門口外側（街屋在騎樓柱子之間，其他店在人行道上）
const CLUTTER: Record<string, Item[]> = {
  bike: [[0, 0.3, 0, 0.06, 0.5, 1.4, '#2d2d2d'], [0, 0, 0.55, 0.06, 0.6, 0.06, '#202020'], [0, 0, -0.55, 0.06, 0.6, 0.06, '#202020']],
  scooter: [[0, 0.15, 0, 0.45, 0.6, 1.5, '#d8d8d8'], [0, 0.75, -0.25, 0.4, 0.15, 0.6, '#2a2a2a'], [0, 0.6, 0.55, 0.5, 0.5, 0.2, '#c03030']],
  pots: [[-0.3, 0, 0, 0.4, 0.4, 0.4, '#a0603a'], [-0.3, 0.4, 0, 0.5, 0.5, 0.5, '#3f7a3a'], [0.4, 0, 0.1, 0.35, 0.35, 0.35, '#a0603a'], [0.4, 0.35, 0.1, 0.45, 0.4, 0.45, '#4a8a3a']],
  chairs: [[-0.4, 0, 0, 0.4, 0.45, 0.4, '#d42a2a'], [0.3, 0, 0.1, 0.4, 0.45, 0.4, '#d42a2a'], [-0.05, 0, 0.6, 0.6, 0.7, 0.6, '#e8e0d0']],
  crates: [[-0.3, 0, 0, 0.6, 0.45, 0.5, '#9a7a4a'], [0.4, 0, 0.1, 0.5, 0.4, 0.45, '#8a6a3a'], [-0.3, 0.45, 0, 0.5, 0.35, 0.45, '#b08a5a']],
  none: [],
};

// shopFront：在店門口畫這種店的招牌、擺設與騎樓雜物（區域座標，正面朝 +Z）。
// row：戰後街屋（店門在騎樓深處、離正面 2.5 公尺，招牌掛在騎樓上緣）；withSign：要不要畫招牌（年代樣式自己有招牌時不畫）。
export function shopFront(g: GeoBuilder, s: HouseSpec, row: boolean, withSign: boolean): void {
  if (s.shop === undefined || s.shop < 0) return;
  const t = SHOP_TYPES[s.shop], W = s.W, D = s.D, h = s.seed ?? 0;
  const doorZ = row ? D / 2 - 2.5 + 0.1 : D / 2 + 0.05;          // 店門所在的 z
  const y0 = row ? 0.2 : 0.4;
  if (withSign) {
    if (t.signShape === 'vertical') g.box(W / 2 - 0.25, FLOOR * 0.75, D / 2 + 0.5, 0.12, 1.8, 0.8, t.sign);   // 直立招牌（突出在騎樓外）
    else if (t.signShape === 'lantern') {
      g.box(0, FLOOR - 0.75, D / 2 + 0.06, W - 0.9, 0.5, 0.1, t.sign);
      for (const x of [-W / 4, W / 4]) g.box(x, FLOOR - 1.35, D / 2 - 0.3, 0.32, 0.42, 0.32, '#d8302a');      // 兩盞紅燈籠
    } else g.box(0, FLOOR - 0.75, D / 2 + 0.06, W - 0.9, 0.55, 0.1, t.sign);                                 // 橫招牌
  }
  for (const [x, y, z, sx, sy, sz, c] of GOODS[t.key] ?? []) g.box(x * Math.min(1, (W - 0.6) / 2.4), y0 + y, doorZ + z, sx * Math.min(1, (W - 0.4) / 2.4), sy, sz, c);
  // 雜物：一半的店有（依雜湊），放在店門外 1.5 公尺（街屋在騎樓前緣）
  const clz = row ? D / 2 - 0.7 : D / 2 + 1.4;
  if ((h >> 2) % 2 === 0) for (const [x, y, z, sx, sy, sz, c] of CLUTTER[s.era && s.era >= 2 && t.clutter === 'bike' ? 'scooter' : t.clutter] ?? []) g.box(x + ((h >> 4) % 3 - 1) * 0.5, y0 + y, clz + z, sx, sy, sz, c);
}
