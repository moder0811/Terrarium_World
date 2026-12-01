// 中等細節的程式生成房屋（T1.5）：用方塊和三角柱拼出地基、牆、門窗、騎樓、招牌、屋頂。
// 比喻：樂高。每種房子是一張「拼法」，零件只有方塊與屋頂兩種，顏色直接寫在頂點上（vertex color），不用貼圖。
// 一棟約 150–400 個三角面；同一個分塊的房子合併成一個網格，一次 draw call 畫完。
// 區域座標：正面朝 +Z，寬 W 沿 X、深 D 沿 Z，原點在佔地中心的地面。外面再用矩陣轉到世界座標。
import * as THREE from 'three';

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

export interface HouseSpec { W: number; D: number; floors: number; wall: string; roof: string; kind: 'house' | 'shop' | 'workshop' | 'school' | 'row'; sign: string }

// buildHouse：依拼法把一棟房子加進 g（區域座標）。
export function buildHouse(g: GeoBuilder, s: HouseSpec): void {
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
    g.shed(0, 2.6, D / 2 + 0.7, W - 0.6, 0, 0.4, 1.4, '#b9a07c');
    if (floors > 1) windowsFront(g, W - 0.3, D - 0.3, 1.2 + FLOOR, 2);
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
  g.box(0, 0.2 + FLOOR - 0.95, D / 2 + 0.05, W - 0.9, 0.55, 0.1, s.sign);
}
