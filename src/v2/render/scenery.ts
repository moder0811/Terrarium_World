// 借景地標（2026-12-02）：圓山飯店、中正紀念堂。只是畫面上的景，不是模擬裡的建築（居民不會走進去、地震不會倒）。
// 比喻：模型台邊上擺的兩座大模型，讓人一眼認出「這是台北」，但不佔小鎮的地塊。
// 為什麼不加進 LANDMARKS：那會改變城鎮生成（地塊、路網、場景單元的位置），既有測試鎖住的數量會跟著變。
// 位置挑地圖上的空地（見下方 SPOTS，V2.4 重新擺位）。依年份出現（1973、1980）。
import * as THREE from 'three';
import { CELL_M } from '../sim/consts.ts';
import type { TaipeiMap } from '../sim/mapgen.ts';
import { GeoBuilder } from './houseKit.ts';
import { heightAt } from './terrain.ts';

// scale：整座模型等比例縮放（V2.4 模型台變小後加入）
interface Spot { key: string; name: string; x: number; z: number; from: number; rotY: number; scale: number; build: (g: GeoBuilder) => void }

// grandHotel：圓山飯店。紅柱黃瓦的宮殿式大樓：石砌台基、紅色主樓、三層金黃色廡殿屋頂，左右兩翼較矮。
function grandHotel(g: GeoBuilder): void {
  g.box(0, -2, 0, 60, 4, 22, '#c8bca8');                         // 台基（往下埋 2 公尺，坡地上不會懸空）
  g.box(0, 2, 0, 56, 1.2, 18, '#e8e0d0');                        // 一樓平台
  const RED = '#b8302a', WIN = '#f0d8a0', ROOF = '#e0a030';
  g.box(0, 3.2, 0, 36, 20, 12, RED);                             // 主樓
  for (let f = 0; f < 6; f++) for (let k = 0; k < 11; k++) g.box(-15 + k * 3, 5 + f * 3, 6.05, 1.4, 1.6, 0.1, WIN);   // 窗（正面）
  for (const x of [-25, 25]) {                                   // 兩翼
    g.box(x, 3.2, 0, 12, 12, 10, RED);
    for (let f = 0; f < 3; f++) for (let k = 0; k < 3; k++) g.box(x - 3.5 + k * 3.5, 5 + f * 3, 5.05, 1.4, 1.6, 0.1, WIN);
    g.hip(x, 15.2, 0, 15, 13, 3.5, 7, ROOF);
  }
  g.hip(0, 23.2, 0, 42, 17, 3, 30, ROOF);                        // 主樓下層屋頂（屋簷挑出）
  g.box(0, 26.2, 0, 26, 4, 9, RED);
  g.hip(0, 30.2, 0, 32, 14, 4, 18, ROOF);                        // 上層屋頂
  for (let k = 0; k < 10; k++) g.box(-13.5 + k * 3, 3.2, 6.8, 0.8, 4, 0.8, '#c83a2a');   // 門廊紅柱
}

// cksMemorial：中正紀念堂。白色正堂在三層白色台基上、藍色琉璃瓦頂（兩層，八角頂用四角錐近似），
// 正前方是大廣場，廣場另一頭是白牆藍瓦的五開間牌樓（自由廣場）。
function cksMemorial(g: GeoBuilder): void {
  const WHITE = '#f2f0ea', BLUE = '#2a4a9a';
  g.box(0, -1, 0, 200, 1.15, 110, '#d8d4c8');                    // 廣場鋪面
  for (const z of [-30, 30]) for (let k = 0; k < 14; k++) { const x = -40 + k * 8; g.box(x, 0, z, 0.5, 1.6, 0.5, '#6a4a2a'); g.hip(x, 1.6, z, 3.4, 3.4, 4, 0, '#4a7a3a'); }   // 兩側樹列（樹幹＋錐形樹冠）
  // 正堂（西側）
  const hx = -62;
  g.box(hx, 0, 0, 40, 3, 40, WHITE); g.box(hx, 3, 0, 34, 3, 34, WHITE); g.box(hx, 6, 0, 28, 3, 28, WHITE);
  g.box(hx + 22, 0, 0, 10, 6, 14, WHITE);                        // 正面的長階梯（近似成斜方塊）
  g.box(hx, 9, 0, 20, 14, 20, WHITE);
  g.box(hx + 10.05, 9, 0, 0.1, 9, 5, '#8a6a3a');                 // 大門
  g.hip(hx, 23, 0, 26, 26, 4, 0, BLUE);
  g.box(hx, 25, 0, 12, 3, 12, WHITE);
  g.hip(hx, 28, 0, 17, 17, 7, 0, BLUE);
  g.box(hx, 35, 0, 1, 2, 1, '#d8b040');                          // 寶頂
  // 牌樓（東側）：五個門洞的白牆，上面一排藍瓦頂。hip 的屋脊只沿 X，所以先在區域座標沿 X 蓋好，
  // 再用 setTransform 轉 90° 放到廣場東端（牌樓牆面朝西，正對正堂）。
  // [舊代碼備查 2026-12-02] 原本直接沿 Z 排、屋頂用 hip(px, 17, 0, 8, 62, 4, 0)：屋脊方向錯，屋頂變成一面斜斜的藍牆。
  g.setTransform(new THREE.Matrix4().makeRotationY(Math.PI / 2).setPosition(70, 0, 0));
  for (let k = 0; k < 6; k++) g.box(-27.5 + k * 11, 0, 0, 3, 14, 4, WHITE);
  g.box(0, 14, 0, 58, 3, 4, WHITE);
  g.hip(0, 17, 0, 62, 8, 4, 54, BLUE);
  for (const x of [-22, -11, 0, 11, 22]) g.hip(x, 9.5, 0, 9, 6, 2, 5, BLUE);
  g.setTransform(new THREE.Matrix4());
}

// 借景佔用的格子範圍 [x0, y0, x1, y1]（town.ts 種樹時跳過，免得樹從廣場、屋頂長出來）
// V2.4 模型台（SPEC 第 3.1 節）：圓山飯店在基隆河北岸、士林東邊的圓山上；中正紀念堂放在南緣當天際線（台大東邊）。
// 兩座都照原本的模型縮小（scale），不然在 512 公尺見方的模型台上會太大：中正紀念堂原寸 200 × 110 公尺。
// [舊代碼備查 2026-12-02] V2.3：圓山飯店 (86, 220) 格、範圍 [77,215,95,225]；中正紀念堂 (46, 293) 格、範圍 [20,278,72,308]，都是原寸
export const SCENERY_RECTS: [number, number, number, number][] = [[107, 70, 117, 75], [74, 113, 98, 127]];

const SPOTS: Spot[] = [
  { key: 'grandhotel', name: '圓山飯店', x: 112 * CELL_M, z: 72.5 * CELL_M, from: 1973, rotY: 0, scale: 0.7, build: grandHotel },
  { key: 'cks', name: '中正紀念堂', x: 86 * CELL_M, z: 120 * CELL_M, from: 1980, rotY: 0, scale: 0.45, build: cksMemorial },
];

export class Scenery {
  group = new THREE.Group();
  private items: { spot: Spot; mesh: THREE.Mesh }[] = [];

  constructor(map: TaipeiMap) {
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.75 });
    for (const spot of SPOTS) {
      const g = new GeoBuilder(); spot.build(g);
      const mesh = new THREE.Mesh(g.build(), mat);
      mesh.castShadow = true; mesh.receiveShadow = true;
      // 放在中心點的地面高度；台基與廣場往下埋 1–2 公尺，緩坡上不會懸空
      mesh.position.set(spot.x, heightAt(map, spot.x, spot.z), spot.z);
      mesh.rotation.y = spot.rotY;
      mesh.scale.setScalar(spot.scale);
      mesh.name = spot.name; mesh.visible = false;
      this.group.add(mesh); this.items.push({ spot, mesh });
    }
  }

  // setYear：蓋好的年份以後才出現。
  setYear(year: number): void { for (const it of this.items) it.mesh.visible = year >= it.spot.from; }
}
