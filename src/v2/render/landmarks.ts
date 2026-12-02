// 第一批地標（T3，SPEC 第 5 節）：101、慈諴宮與士林夜市、台大椰林大道與傅鐘、擎天崗、小油坑、海水浴場。
// 先全部程式生成（T7 換 Blender 精模）。每個地標分兩層：
//   body：地基、柱子、廣場、家具……一直看得到；
//   shell：屋頂與外牆，鏡頭拉近（CUT_M 內）時淡出成半透明，看得到裡面的人——這就是「剖面」（cutaway，SPEC 第 12.3 節）。
// 比喻：娃娃屋。平常看到的是屋頂，想看裡面就把屋頂掀開。
import * as THREE from 'three';
import { CELL_M } from '../sim/consts.ts';
import { LANDMARKS, NIGHT_MARKET, NTU_AVENUE, type Landmark } from '../sim/layout.ts';
import type { TaipeiMap } from '../sim/mapgen.ts';
import { GeoBuilder } from './houseKit.ts';
import { heightAt } from './terrain.ts';

const CUT_M = 140;           // 鏡頭離地標中心多近時掀開屋頂

// lmCenter：地標佔地中心的世界座標（地面高度取中心點）。
export function lmCenter(map: TaipeiMap, lm: Landmark): THREE.Vector3 {
  const [x0, y0, x1, y1] = lm.rect;
  const x = (x0 + x1) / 2 * CELL_M, z = (y0 + y1) / 2 * CELL_M;
  return new THREE.Vector3(x, heightAt(map, x, z), z);
}

interface Cut { center: THREE.Vector3; mat: THREE.MeshStandardMaterial; opacity: number }

// meshOf：把 GeoBuilder 做好的零件變成網格（讀頂點色），並放到世界座標。
function meshOf(g: GeoBuilder, mat: THREE.Material, pos: THREE.Vector3, rotY = 0): THREE.Mesh {
  const m = new THREE.Mesh(g.build(), mat);
  m.position.copy(pos); m.rotation.y = rotY;
  m.castShadow = true; m.receiveShadow = true;
  return m;
}

// glowTexture：柔邊圓點貼圖（硫磺煙、夜市燈泡的光暈用），用 canvas 畫徑向漸層。
function glowTexture(): THREE.Texture {
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const ctx = c.getContext('2d')!;
  const gr = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = gr; ctx.fillRect(0, 0, 64, 64);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// Cow：一頭牛的狀態（畫面層自己動，不進模擬）。clip 對應模型的動作（walk、idle、graze），speed 是公尺／秒（決定走路動作的快慢）。
type Area = [number, number, number, number];   // 能走的範圍：x0, z0, x1, z1（公尺）
export interface Cow { key: string; kind: 'cow' | 'buffalo'; x: number; z: number; h: number; tx: number; tz: number; wait: number; clip: 'walk' | 'idle' | 'graze'; speed: number; area: Area; box: THREE.Mesh }

// 101 完工後塔尖頂端離地多高（公尺）：底座 40 + 8 節 × 15 + 頂樓 16 + 塔尖 40。玻璃球要罩得住它（tests/v2-globe.test.ts）
export const TOWER101_TOP_M = 40 + 8 * 15 + 16 + 40;

export class Landmarks {
  group = new THREE.Group();
  private map: TaipeiMap;
  private body = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8 });
  private cuts: Cut[] = [];
  private tower = new THREE.Group();          // 101：依年份重建
  private towerYear = -1;
  private market = new THREE.Group();         // 夜市攤位：晚上才出現
  private marketEra = -1;
  private steam: THREE.Points;                // 小油坑的硫磺煙
  private steamBase: Float32Array;
  // [舊代碼備查 2026-12-02] 原本 private buffalo: { m; tx; tz }[] 與 qtgRect：擎天崗的水牛是方塊，一直走、不會停下來吃草
  // herd：擎天崗的水牛與山腳小牧場的黃牛。這裡只算每頭牛在哪、在做什麼；有模型時交給 People 畫成會動的牛（見 stage.ts），
  //   模型還沒載入或載入失敗時，畫方塊牛（box）當備用。
  herd: Cow[] = [];
  // 牧場主人：白天在牛舍和水槽之間來回挑草料（stage.ts 把他放進 people.extras）
  ranchHand = { x: 0, z: 0, heading: 0, clip: 'idle' as 'idle' | 'carry', show: false };
  private ranchPath: [THREE.Vector3, THREE.Vector3] = [new THREE.Vector3(), new THREE.Vector3()];
  private boxCows = true;
  private glow = glowTexture();
  private t = 0;
  // 夜市燈泡的光暈與攤位：用 InstancedMesh，數量依年代
  private stallMesh: THREE.InstancedMesh;
  private bulbMesh: THREE.InstancedMesh;

  constructor(map: TaipeiMap) {
    this.map = map;
    const L = (k: string) => LANDMARKS.find(l => l.key === k)!;
    this.buildTemple(L('temple'));
    this.buildNtu(L('ntu'));
    this.buildBeach(L('beach'));
    this.buildQingtiangang(L('qingtiangang'));
    this.buildRanch(L('ranch'));
    const [steam, base] = this.buildXiaoyoukeng(L('xiaoyoukeng'));
    this.steam = steam; this.steamBase = base;
    this.group.add(this.tower, this.market);
    // 夜市攤位（最多 48 攤）：木推車 + 帆布棚 + 一顆燈泡（自發光，晚上看得到）
    const g = new GeoBuilder();
    g.box(0, 0.3, 0, 1.8, 0.9, 1.0, '#8a6a48');
    g.box(0, 1.2, 0, 1.8, 0.05, 1.0, '#6a5236');
    for (const [x, z] of [[-0.85, -0.45], [0.85, -0.45], [-0.85, 0.45], [0.85, 0.45]]) g.box(x, 1.2, z, 0.06, 1.0, 0.06, '#5a4636');
    g.shed(0, 2.2, 0, 2.2, 0, 0.25, 1.4, '#ffffff');
    this.stallMesh = new THREE.InstancedMesh(g.build(), this.body, 48);
    this.stallMesh.count = 0; this.stallMesh.castShadow = true;
    this.bulbMesh = new THREE.InstancedMesh(new THREE.SphereGeometry(0.12, 6, 4), new THREE.MeshBasicMaterial({ color: '#ffd27a' }), 48);
    this.bulbMesh.count = 0;
    this.market.add(this.stallMesh, this.bulbMesh);
  }

  // shellMat：可以淡出的外殼材質，登記到剖面清單。
  private shellMat(center: THREE.Vector3): THREE.MeshStandardMaterial {
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7, transparent: true, opacity: 1 });
    this.cuts.push({ center, mat, opacity: 1 });
    return mat;
  }

  // ===== 慈諴宮：石台基、廟埕（香爐、石獅、燈籠）、紅柱正殿、橘瓦燕尾屋脊 =====
  // 正面朝北（士林大街在廟的北邊），區域座標正面是 +Z，所以整座轉 180°。
  private buildTemple(lm: Landmark): void {
    const c = lmCenter(this.map, lm);
    const body = new GeoBuilder(), shell = new GeoBuilder();
    body.box(0, -0.4, 0, 22, 0.7, 22, '#9a948a');                         // 台基
    body.box(0, 0.3, 6, 18, 0.05, 9, '#b8afa0');                          // 廟埕地坪
    body.box(0, 0.3, 7.5, 1.4, 1.2, 1.4, '#c9a640');                      // 香爐
    body.box(0, 1.5, 7.5, 1.0, 0.5, 1.0, '#b8902e');
    for (const sx of [-1, 1]) {
      body.box(sx * 4, 0.3, 2.8, 0.8, 0.5, 0.8, '#8d877c');               // 石獅底座
      body.box(sx * 4, 0.8, 2.8, 0.6, 0.9, 0.7, '#a7a196');               // 石獅
      body.box(sx * 7.5, 0.3, 9.5, 0.3, 2.6, 0.3, '#5a3a2a');             // 燈籠柱
      body.box(sx * 7.5, 2.4, 9.5, 0.6, 0.8, 0.6, '#d0302a');             // 燈籠
    }
    // 正殿內部：紅磚地、神桌、神像（剖面時看得到）
    body.box(0, 0.3, -3, 15, 0.06, 11, '#a0523e');
    body.box(0, 0.3, -7.2, 6, 1.1, 1.6, '#b8902e');                       // 神桌
    body.box(0, 1.4, -7.9, 1.2, 1.8, 0.9, '#d8b048');                     // 神像
    body.box(0, 1.4, -8.5, 5, 3.4, 0.3, '#8a2a22');                       // 神龕背板
    // 前廊紅柱（不淡出，掀開屋頂後還看得到柱列）
    for (const x of [-6.5, -2.2, 2.2, 6.5]) body.box(x, 0.3, 2.4, 0.5, 4.6, 0.5, '#b02a22');
    // 外殼：牆、兩層屋頂、燕尾（屋脊兩端往上翹的尖角）、屋脊上的剪黏裝飾
    shell.box(0, 0.3, -8.6, 16, 4.6, 0.4, '#b0382c');
    for (const sx of [-1, 1]) shell.box(sx * 7.8, 0.3, -3.2, 0.4, 4.6, 11, '#b0382c');
    shell.box(0, 0.3, 2.0, 16, 1.0, 0.3, '#b0382c');
    shell.box(0, 3.6, 2.0, 16, 1.3, 0.3, '#7a2a22');                       // 前簷下的雕花樑
    shell.gable(0, 4.9, -3.2, 19, 2.4, 14, '#c86a2a', true);
    shell.gable(0, 7.0, -3.2, 13, 1.8, 9, '#c86a2a', true);
    shell.box(0, 8.8, -3.2, 13.5, 0.35, 0.5, '#d88a3a');                   // 屋脊
    for (const sx of [-1, 1]) shell.box(sx * 7.0, 8.9, -3.2, 0.4, 1.6, 0.4, '#d88a3a');   // 燕尾往上翹
    for (const x of [-3, 0, 3]) shell.box(x, 9.15, -3.2, 0.7, 0.7, 0.4, ['#2a8a5a', '#d8b048', '#3a6ab0'][(x / 3 + 1) | 0]);
    const rot = Math.PI;
    this.group.add(meshOf(body, this.body, c, rot), meshOf(shell, this.shellMat(c), c, rot));
  }

  // setMarket：夜市攤位沿士林大街擺（廟的北邊兩側），數量隨年代變多；open 為 false 時（白天）收攤。
  setMarket(era: number, open: boolean): void {
    this.market.visible = open;
    if (era === this.marketEra) return;
    this.marketEra = era;
    // 攤位沿士林大街兩側，每 2 格一對；街多長就擺多少（最多 48 攤）
    // [舊代碼備查 2026-12-02] 原本 x = (112 + (k >> 1) * 2) 格、z = (202 ± 2.6) 格：V2.3 的街寬 5 格，攤位離中線 10.4 公尺；
    //   V2.4 士林大街寬 3 格（12 公尺），攤位改成離中線 4.8 公尺，不然會擺進街屋裡
    const M = NIGHT_MARKET, n = Math.min(48, (M.x1 - M.x0 - 1) & ~1, 14 + era * 8);
    const colors = ['#e05a4a', '#f2c14e', '#4a90d9', '#ffffff', '#5ab06a', '#e07ab0'];
    const m4 = new THREE.Matrix4(), col = new THREE.Color();
    for (let k = 0; k < n; k++) {
      const side = k % 2 ? 1 : -1, x = (M.x0 + 1 + (k >> 1) * 2) * CELL_M, z = (M.y + 0.5) * CELL_M + side * 4.8;
      const y = heightAt(this.map, x, z);
      m4.makeRotationY(side > 0 ? Math.PI : 0).setPosition(x, y, z);
      this.stallMesh.setMatrixAt(k, m4);
      this.stallMesh.setColorAt(k, col.set(colors[k % colors.length]));
      this.bulbMesh.setMatrixAt(k, m4.makeTranslation(x, y + 2.0, z));
    }
    this.stallMesh.count = this.bulbMesh.count = n;
    this.stallMesh.instanceMatrix.needsUpdate = this.bulbMesh.instanceMatrix.needsUpdate = true;
    if (this.stallMesh.instanceColor) this.stallMesh.instanceColor.needsUpdate = true;
  }

  // ===== 101：商場裙樓（剖面看得到逛街的人）+ 塔身 8 節（每節上寬下窄，像竹節）+ 塔尖；1999 動工逐年長高 =====
  setYear(year: number): void {
    if (year === this.towerYear) return;
    this.towerYear = year;
    const lm = LANDMARKS.find(l => l.key === 'tower101')!;
    if (year < lm.from) { this.clearTower(); return; }
    // 同一個施工階段（完工後都一樣）不必重建
    const stage = Math.min(lm.open, year);
    if (this.tower.userData.stage === stage) return;
    this.clearTower();
    this.tower.userData.stage = stage;
    const c = lmCenter(this.map, lm);
    const glass = '#5f8f8a', frame = '#c9d3cf';
    const body = new GeoBuilder();
    const done = year >= lm.open;
    // 進度：1999 地基、之後每年 2 節，2004 完工加塔尖（8 節）
    const segs = done ? 8 : Math.max(0, Math.min(8, (year - lm.from) * 2));
    body.box(0, -0.4, 0, 32, 0.6, 32, '#8d877c');
    body.box(0, 0.2, 0, 30, 0.08, 30, '#c8c2b6');                             // 裙樓地坪（剖面時看得到）
    for (let k = 0; k < 6; k++) body.box(-10 + k * 4, 0.3, -6, 2.2, 0.9, 1.0, '#d8d2c4');   // 商場櫃位
    // 塔身基座
    if (year > lm.from || done) body.box(0, 16, 0, 20, 24, 20, glass);
    const segH = 15, baseY = 40;
    for (let k = 0; k < segs; k++) {
      // 一節：下窄上寬的倒梯形（用 4 邊的圓錐台，轉 45° 變成方形）
      const geo = new THREE.CylinderGeometry(15.5, 13, segH, 4, 1).rotateY(Math.PI / 4).translate(0, baseY + k * segH + segH / 2, 0);
      const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: glass, roughness: 0.25, metalness: 0.4 }));
      mesh.position.copy(c); mesh.castShadow = true; this.tower.add(mesh);
      body.box(0, baseY + (k + 1) * segH - 0.3, 0, 22.5, 0.6, 22.5, frame);
    }
    const top = baseY + segs * segH;
    if (done) {
      body.box(0, top, 0, 14, 10, 14, glass);
      body.box(0, top + 10, 0, 8, 6, 8, frame);
      body.box(0, top + 16, 0, 1.2, 40, 1.2, '#d8d8d8');                     // 塔尖
    } else {
      // 施工中：頂上綠色防塵網與黃色塔式起重機（塔吊）
      body.box(0, Math.max(top, 16), 0, 23, 4, 23, '#3f6b4a');
      body.box(8, Math.max(top, 16), 8, 1.4, 22, 1.4, '#e0b020');
      body.box(-4, Math.max(top, 16) + 21, 8, 30, 1.0, 1.0, '#e0b020');
    }
    this.tower.add(meshOf(body, this.body, c));
    // 裙樓外殼（剖面淡出）
    if (year >= lm.open || year > lm.from) {
      const shell = new GeoBuilder();
      shell.box(0, 0.2, 0, 30, 16, 30, '#7fa6a2');
      for (let f = 1; f < 4; f++) shell.box(0, 0.2 + f * 4, 15.05, 30, 0.3, 0.1, frame);
      const mat = this.cuts.find(x => x.center.equals(c))?.mat ?? this.shellMat(c);
      this.tower.add(meshOf(shell, mat, c));
    }
  }

  private clearTower(): void {
    this.tower.traverse(o => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.tower.clear();
    this.tower.userData.stage = -1;
  }

  // ===== 台大：椰林大道兩側的大王椰子、傅鐘（小亭子）、大道盡頭的圖書館（剖面看得到看書的人）、文學院 =====
  private buildNtu(lm: Landmark): void {
    const [x0, , x1] = lm.rect;
    // [舊代碼備查 2026-12-02] 原本 zRoad = 364 * CELL_M + CELL_M / 2、椰子樹從 x = 82 格種起（寫死 V2.3 的座標）
    const zRoad = NTU_AVENUE.y * CELL_M + CELL_M / 2;
    // 大王椰子：灰白細長樹幹 + 8 片下垂的葉片
    const palm = new GeoBuilder();
    palm.box(0, 0, 0, 0.45, 14, 0.45, '#cfc9bd');
    for (let k = 0; k < 8; k++) {
      const a = k / 8 * Math.PI * 2;
      palm.setTransform(new THREE.Matrix4().makeRotationY(a).multiply(new THREE.Matrix4().makeRotationX(0.5)).setPosition(0, 13.8, 0));
      palm.box(0, 0, 1.6, 0.5, 0.08, 3.4, '#4f7a2e');
    }
    const palmGeo = palm.build();
    const xs: number[] = [];
    for (let x = NTU_AVENUE.x0 + 2; x < x1; x += 2) xs.push(x * CELL_M + 2);
    const palms = new THREE.InstancedMesh(palmGeo, this.body, xs.length * 2);
    const m4 = new THREE.Matrix4();
    xs.forEach((x, k) => {
      for (const side of [0, 1]) {
        const z = zRoad + (side ? 1 : -1) * 10.5;
        palms.setMatrixAt(k * 2 + side, m4.makeTranslation(x, heightAt(this.map, x, z), z));
      }
    });
    palms.castShadow = true; palms.computeBoundingSphere();
    this.group.add(palms);
    // 傅鐘：大道西端北側的小亭子
    const bx = (x0 + 3) * CELL_M, bz = zRoad - 18, bell = new GeoBuilder();
    bell.box(0, 0, 0, 3.4, 0.4, 3.4, '#9a948a');
    for (const [x, z] of [[-1.3, -1.3], [1.3, -1.3], [-1.3, 1.3], [1.3, 1.3]]) bell.box(x, 0.4, z, 0.3, 3.4, 0.3, '#e8e2d6');
    bell.box(0, 3.0, 0, 0.9, 0.9, 0.9, '#6a5a3a');
    bell.gable(0, 3.8, 0, 4.2, 1.4, 4.2, '#3e3a3a', true);
    this.group.add(meshOf(bell, this.body, new THREE.Vector3(bx, heightAt(this.map, bx, bz), bz)));
    // 文學院：大道北側一棟紅磚拱窗長樓（不剖面）
    const ax = (x0 + 11) * CELL_M, az = zRoad - 26, arts = new GeoBuilder();
    arts.box(0, -0.4, 0, 30, 0.6, 12, '#9a948a');
    arts.box(0, 0.2, 0, 29, 8, 11, '#b0603e');
    for (let k = 0; k < 9; k++) { arts.box(-12 + k * 3, 1.2, 5.55, 1.2, 2.2, 0.1, '#2c3238'); arts.box(-12 + k * 3, 4.6, 5.55, 1.2, 2.2, 0.1, '#2c3238'); }
    arts.gable(0, 8.2, 0, 30.5, 2.6, 12.5, '#5b4a42', true);
    this.group.add(meshOf(arts, this.body, new THREE.Vector3(ax, heightAt(this.map, ax, az), az)));
    // 總圖書館：大道東端，正面朝西（剖面）
    const lx = (x1 - 4) * CELL_M, lz = zRoad, lc = new THREE.Vector3(lx, heightAt(this.map, lx, lz), lz);
    const lib = new GeoBuilder(), libShell = new GeoBuilder();
    lib.box(0, -0.4, 0, 22, 0.6, 28, '#9a948a');
    lib.box(0, 0.2, 0, 20, 0.06, 26, '#c9b89a');
    for (let r = 0; r < 4; r++) for (let k = 0; k < 3; k++) lib.box(-5 + k * 5, 0.25, -9 + r * 6, 3, 0.8, 1.6, '#7a5a3a');   // 閱覽桌
    for (const z of [-11, 11]) for (const x of [-8, 8]) lib.box(x, 0.2, z, 0.8, 9, 0.8, '#e2d6c2');
    libShell.box(0, 0.2, 0, 20, 9, 26, '#c4865a');
    for (let k = 0; k < 6; k++) libShell.box(10.05, 2, -10 + k * 4, 0.1, 4, 1.6, '#2c3238');
    libShell.box(0, 9.2, 0, 21, 0.6, 27, '#e2d6c2');
    libShell.box(0, 9.8, 0, 8, 4, 8, '#c4865a');                              // 中央塔樓
    libShell.gable(0, 13.8, 0, 9, 2.4, 9, '#5b4a42', true);
    this.group.add(meshOf(lib, this.body, lc, -Math.PI / 2), meshOf(libShell, this.shellMat(lc), lc, -Math.PI / 2));
  }

  // ===== 海水浴場：沙灘上的彩色陽傘、救生員高腳椅、毛巾 =====
  private buildBeach(lm: Landmark): void {
    const [x0, y0, x1] = lm.rect;
    const g = new GeoBuilder();
    const colors = ['#e05a4a', '#f2c14e', '#4a90d9', '#ffffff', '#5ab06a', '#e07ab0'];
    for (let k = 0; k < 12; k++) {
      const x = (x0 + 1 + k * (x1 - x0 - 2) / 12) * CELL_M, z = (y0 + 1.6 + (k % 2) * 1.2) * CELL_M;
      const y = Math.max(0.3, heightAt(this.map, x, z));
      g.setTransform(new THREE.Matrix4().makeTranslation(x, y, z));
      g.box(0, 0, 0, 0.08, 2.4, 0.08, '#e8e4dc');
      g.gable(0, 2.0, 0, 2.6, 0.6, 2.6, colors[k % colors.length], k % 2 === 0);
      g.box(1.0, 0.02, 0.4, 0.8, 0.03, 1.8, colors[(k + 2) % colors.length]);
    }
    // 救生員高腳椅
    const lx = (x0 + (x1 - x0) / 2) * CELL_M, lz = (y0 + 2.5) * CELL_M;
    g.setTransform(new THREE.Matrix4().makeTranslation(lx, Math.max(0.3, heightAt(this.map, lx, lz)), lz));
    for (const [x, z] of [[-0.6, -0.6], [0.6, -0.6], [-0.6, 0.6], [0.6, 0.6]]) g.box(x, 0, z, 0.12, 2.6, 0.12, '#ffffff');
    g.box(0, 2.6, 0, 1.6, 0.15, 1.6, '#e05a4a');
    g.box(0, 2.75, -0.7, 1.6, 0.9, 0.12, '#e05a4a');
    const m = new THREE.Mesh(g.build(), this.body); m.castShadow = true;
    this.group.add(m);
  }

  // ===== 擎天崗：草原上幾頭水牛慢慢吃草走動、一座小涼亭 =====
  private buildQingtiangang(lm: Landmark): void {
    const [x0, y0, x1, y1] = lm.rect;
    const cow = new GeoBuilder();
    cow.box(0, 0.7, 0, 1.0, 0.9, 2.1, '#3a3530');                 // 身體
    cow.box(0, 0.95, 1.35, 0.6, 0.55, 0.7, '#35302c');            // 頭
    cow.box(0, 1.35, 1.35, 1.3, 0.1, 0.12, '#cfc6b0');            // 牛角
    for (const [x, z] of [[-0.35, -0.75], [0.35, -0.75], [-0.35, 0.75], [0.35, 0.75]]) cow.box(x, 0, z, 0.2, 0.75, 0.2, '#2e2a26');
    const cowGeo = cow.build();
    // [舊代碼備查 2026-12-02] 原本每頭 new THREE.Mesh 後 push 到 this.buffalo（只有方塊）；改成放進 herd，有模型時畫成水牛
    const area: Area = [(x0 + 1) * CELL_M, (y0 + 1) * CELL_M, (x1 - 1) * CELL_M, (y1 - 1) * CELL_M];
    for (let k = 0; k < 7; k++) {
      const x = (x0 + 2 + (k * 2.3) % (x1 - x0 - 4)) * CELL_M, z = (y0 + 2 + (k * 1.7) % (y1 - y0 - 4)) * CELL_M;
      this.addCow('buffalo', x, z, area, cowGeo, k);
    }
    const p = new GeoBuilder(), px = (x0 + 3) * CELL_M, pz = (y1 - 2) * CELL_M;
    p.box(0, -0.3, 0, 5, 0.5, 5, '#9a948a');
    for (const [x, z] of [[-2, -2], [2, -2], [-2, 2], [2, 2]]) p.box(x, 0.2, z, 0.3, 2.8, 0.3, '#7a5a3a');
    p.gable(0, 3.0, 0, 6, 1.6, 6, '#4a4442', true);
    this.group.add(meshOf(p, this.body, new THREE.Vector3(px, heightAt(this.map, px, pz), pz)));
  }

  // addCow：登記一頭牛（kind 決定模型；area 是牠能走的範圍；box 是沒有模型時的方塊牛）。
  private addCow(kind: Cow['kind'], x: number, z: number, area: Area, boxGeo: THREE.BufferGeometry, k: number): void {
    const box = new THREE.Mesh(boxGeo, this.body); box.castShadow = true;
    box.position.set(x, heightAt(this.map, x, z), z);
    this.group.add(box);
    // 一開始錯開：有的在吃草、有的在走，等待時間也不一樣，才不會整群同時動
    this.herd.push({ key: `${kind}${k}`, kind, x, z, h: k * 1.3, tx: x, tz: z, wait: 2 + (k * 3.7) % 9, clip: 'graze', speed: 0, area, box });
  }

  // ===== 山腳小牧場（2026-12-02 縮小山以後加）：木頭圍欄、牛舍、水槽、草捆，五頭黃牛在裡面吃草走動 =====
  // 圍欄沿著地標範圍內縮 0.5 公尺一圈，南邊中間留門；牛舍在北邊，牛只在南邊的草地上走。
  private buildRanch(lm: Landmark): void {
    const [x0, y0, x1, y1] = lm.rect;
    const X0 = x0 * CELL_M + 0.5, X1 = x1 * CELL_M - 0.5, Z0 = y0 * CELL_M + 0.5, Z1 = y1 * CELL_M - 0.5;
    const wood = '#8a6a48', dark = '#6a4a2a';
    // 圍欄：每 2 公尺一根木樁、兩道橫木。圍欄用世界座標畫（地形高低跟著每根樁走），所以 GeoBuilder 不設轉換
    const f = new GeoBuilder();
    const rail = (ax: number, az: number, bx: number, bz: number) => {
      const len = Math.hypot(bx - ax, bz - az), n = Math.max(1, Math.round(len / 2));
      for (let i = 0; i <= n; i++) {
        const x = ax + (bx - ax) * i / n, z = az + (bz - az) * i / n, y = heightAt(this.map, x, z);
        f.box(x, y - 0.2, z, 0.14, 1.5, 0.14, dark);
        if (i === n) break;
        // 橫木：兩根樁之間一段（中點、長度、方向依這段是東西向還是南北向）
        const mx = x + (bx - ax) / n / 2, mz = z + (bz - az) / n / 2, my = heightAt(this.map, mx, mz), seg = len / n;
        const alongX = Math.abs(bx - ax) > Math.abs(bz - az);
        for (const hy of [0.55, 1.05]) f.box(mx, my + hy, mz, alongX ? seg : 0.08, 0.1, alongX ? 0.08 : seg, wood);
      }
    };
    const gateL = (X0 + X1) / 2 - 1.5, gateR = (X0 + X1) / 2 + 1.5;   // 南邊的門（3 公尺寬，不畫圍欄）
    rail(X0, Z0, X1, Z0); rail(X0, Z0, X0, Z1); rail(X1, Z0, X1, Z1);
    rail(X0, Z1, gateL, Z1); rail(gateR, Z1, X1, Z1);
    const fence = new THREE.Mesh(f.build(), this.body); fence.castShadow = true; fence.receiveShadow = true;
    this.group.add(fence);
    // 牛舍：靠北邊圍欄，8 × 4 公尺，南面敞開（三面牆 + 鐵皮斜屋頂），裡面有草料槽
    const sx = X0 + 6, sz = Z0 + 2.4, shed = new GeoBuilder();
    shed.box(0, -0.3, 0, 8.4, 0.4, 4.4, '#9a948a');                           // 水泥地
    shed.box(0, 0, -2.0, 8.0, 2.6, 0.2, '#b8a888');                           // 後牆
    for (const x of [-3.9, 3.9]) shed.box(x, 0, 0, 0.2, 2.6, 4.0, '#b8a888');  // 兩面側牆
    for (const x of [-1.3, 1.3]) shed.box(x, 0, 1.9, 0.18, 2.6, 0.18, dark);  // 前面的柱子
    shed.shed(0, 2.6, 0, 8.8, 0.3, 0.9, 4.8, '#7a8a8e');                       // 鐵皮斜屋頂（前低後高）
    shed.box(0, 0, -1.3, 6.0, 0.6, 0.7, '#6a5a48');                            // 草料槽
    shed.box(0, 0.6, -1.3, 5.8, 0.12, 0.5, '#c8b060');                         // 槽裡的乾草
    for (const x of [3.0, 3.4]) shed.box(x, 0, 1.6, 0.34, 0.55, 0.34, '#c8ccd0');   // 牛奶桶
    this.group.add(meshOf(shed, this.body, new THREE.Vector3(sx, heightAt(this.map, sx, sz), sz)));
    // 水槽與草捆（圍欄裡、牛舍東邊）
    const tx = X1 - 4, tz = Z0 + 3, yard = new GeoBuilder();
    yard.box(0, 0, 0, 3.0, 0.6, 0.9, '#8d877c'); yard.box(0, 0.45, 0, 2.7, 0.1, 0.65, '#6a9ab0');
    for (const [x, z] of [[-1.5, 3.2], [-0.3, 3.4], [-0.9, 3.3]]) yard.box(x, z === 3.3 ? 0.7 : 0, z, 1.1, 0.7, 0.8, '#d0b868');
    this.group.add(meshOf(yard, this.body, new THREE.Vector3(tx, heightAt(this.map, tx, tz), tz)));
    // 牛主人挑草料的路線：草捆 → 水槽旁
    this.ranchPath = [new THREE.Vector3(tx - 1, 0, tz + 4.5), new THREE.Vector3(sx + 2, 0, sz + 3)];
    // 黃牛：方塊備用模型換成黃褐色
    const cow = new GeoBuilder();
    cow.box(0, 0.6, 0, 0.8, 0.75, 1.7, '#b07040');
    cow.box(0, 0.85, 1.1, 0.5, 0.45, 0.6, '#a86838');
    for (const [x, z] of [[-0.28, -0.6], [0.28, -0.6], [-0.28, 0.6], [0.28, 0.6]]) cow.box(x, 0, z, 0.16, 0.65, 0.16, '#8a5530');
    const geo = cow.build();
    const area: Area = [X0 + 1.5, Z0 + 6, X1 - 1.5, Z1 - 1.5];
    for (let k = 0; k < 5; k++) this.addCow('cow', area[0] + 2 + (k * 4.3) % (area[2] - area[0] - 4), area[1] + 1 + (k * 2.9) % (area[3] - area[1] - 2), area, geo, k);
  }

  // useModels：People 有牛的模型以後就收起方塊牛（stage.ts 載入模型後呼叫）。
  useModels(on: boolean): void {
    this.boxCows = !on;
    for (const c of this.herd) c.box.visible = this.boxCows;
  }

  // ===== 小油坑：黃白色的硫磺岩、木棧道觀景台、從 5 個噴氣孔冒出的白煙（粒子） =====
  private buildXiaoyoukeng(lm: Landmark): [THREE.Points, Float32Array] {
    const c = lmCenter(this.map, lm);
    const g = new GeoBuilder();
    for (let k = 0; k < 9; k++) {
      const a = k * 2.3, r = 3 + (k % 3) * 3;
      g.box(Math.cos(a) * r, -0.3, Math.sin(a) * r, 2 + (k % 2), 0.8 + (k % 3) * 0.4, 1.6 + (k % 2), k % 2 ? '#d8cf8a' : '#b9b08a');
    }
    g.box(0, 0.6, 13, 14, 0.25, 3, '#7a5a3a');                    // 觀景木棧道
    for (const x of [-6.5, -2, 2, 6.5]) g.box(x, 0, 14.3, 0.15, 1.6, 0.15, '#6a4a2a');
    g.box(0, 1.5, 14.3, 14, 0.12, 0.12, '#6a4a2a');                // 欄杆
    this.group.add(meshOf(g, this.body, c));
    // 白煙：每個粒子記住自己的噴氣孔與起始相位，update 時往上飄、往旁邊散、越高越淡（用 3 個基準座標 + 相位）
    const n = 260, pos = new Float32Array(n * 3), base = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) {
      const v = i % 5, a = v * 1.3;
      base.set([c.x + Math.cos(a) * 4, c.y, c.z + Math.sin(a) * 4, Math.random()], i * 4);
    }
    const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    const pts = new THREE.Points(geo, new THREE.PointsMaterial({ map: this.glow, size: 7, transparent: true, opacity: 0.35, depthWrite: false, color: '#f4f2ea' }));
    pts.frustumCulled = false;
    this.group.add(pts);
    return [pts, base];
  }

  // update：剖面淡出、夜市開收、硫磺煙飄動、水牛慢慢走。hour 是遊戲鐘點（0–24），dt 是畫面秒數。
  update(camera: THREE.Camera, hour: number, era: number, dt: number): void {
    this.t += dt;
    for (const cut of this.cuts) {
      const d = cut.center.distanceTo(camera.position);
      const target = d < CUT_M ? 0.12 : 1;
      cut.opacity += (target - cut.opacity) * Math.min(1, dt * 4);   // 約 0.5 秒淡入淡出
      cut.mat.opacity = cut.opacity;
      cut.mat.depthWrite = cut.opacity > 0.98;                         // 半透明時不寫深度，裡面的人才不會被擋住
      cut.mat.transparent = cut.opacity < 0.99;
    }
    this.setMarket(era, hour >= 17.5 || hour < 0.5);
    // 硫磺煙：相位 0..1 循環，0 在噴氣孔、1 升到 22 公尺高並散開
    const a = this.steam.geometry.attributes.position as THREE.BufferAttribute, arr = a.array as Float32Array;
    for (let i = 0; i < arr.length / 3; i++) {
      const b = i * 4, ph = (this.steamBase[b + 3] + this.t * 0.12) % 1;
      const drift = ph * 6;
      arr[i * 3] = this.steamBase[b] + Math.sin(i * 7.1) * drift + ph * 3;
      arr[i * 3 + 1] = this.steamBase[b + 1] + ph * 22;
      arr[i * 3 + 2] = this.steamBase[b + 2] + Math.cos(i * 3.7) * drift;
    }
    a.needsUpdate = true;
    // [舊代碼備查 2026-12-02] 原本水牛一直走（每秒 0.4 公尺），到了目標馬上換下一個，從不停下來
    // 牛群：吃草（graze）一段時間 → 走到範圍內的新地點（每秒 0.5 公尺，起步、停下時轉頭）→ 再吃草；偶爾抬頭站著（idle）
    for (const c of this.herd) {
      if (c.wait > 0) {
        c.wait -= dt; c.speed = 0;
        if (c.wait <= 0) {
          const [ax, az, bx, bz] = c.area;
          c.tx = ax + Math.random() * (bx - ax); c.tz = az + Math.random() * (bz - az);
        }
      } else {
        const dx = c.tx - c.x, dz = c.tz - c.z, d = Math.hypot(dx, dz);
        if (d < 0.3) { c.wait = 6 + Math.random() * 14; c.clip = Math.random() < 0.75 ? 'graze' : 'idle'; c.speed = 0; }
        else {
          // 轉向：每秒最多轉 1 弧度，不會瞬間掉頭
          const want = Math.atan2(dx, dz), diff = Math.atan2(Math.sin(want - c.h), Math.cos(want - c.h));
          c.h += Math.max(-dt, Math.min(dt, diff));
          const step = Math.abs(diff) > 0.8 ? 0 : Math.min(d, 0.5 * dt);   // 還沒轉過來先原地轉
          c.x += Math.sin(c.h) * step; c.z += Math.cos(c.h) * step;
          c.clip = 'walk'; c.speed = step / Math.max(dt, 1e-3);
        }
      }
      if (this.boxCows) { c.box.position.set(c.x, heightAt(this.map, c.x, c.z), c.z); c.box.rotation.y = c.h; }
    }
    // 牧場主人：早上 6 點到傍晚 5 點，在草捆和牛舍之間來回挑草料（單程約 12 秒，到了站 4 秒）
    const work = hour >= 6 && hour < 17, [pa, pb] = this.ranchPath, cyc = (this.t % 32) / 32;
    this.ranchHand.show = work;
    if (work) {
      // 0–0.375 去程、0.375–0.5 在牛舍放下、0.5–0.875 回程、0.875–1 在草捆拿草
      const go = cyc < 0.375, back = cyc >= 0.5 && cyc < 0.875;
      const u = go ? cyc / 0.375 : back ? 1 - (cyc - 0.5) / 0.375 : cyc < 0.5 ? 1 : 0;
      this.ranchHand.x = pa.x + (pb.x - pa.x) * u; this.ranchHand.z = pa.z + (pb.z - pa.z) * u;
      this.ranchHand.heading = Math.atan2(pb.x - pa.x, pb.z - pa.z) + (back ? Math.PI : 0);
      this.ranchHand.clip = go || back ? 'carry' : 'idle';
    }
  }
}

