// V2 建築與樹木繪製：T1.5 起改用中等細節房屋（houseKit.ts），分塊合併繪製。
// 比喻：每個分塊把裡面的房子「黏成一整塊模型」交給顯示卡，一次 draw call 畫完；鏡頭看不到的分塊整塊跳過（視錐剔除）。
// 街屋列（士林老街）例外：每間長得一樣，改用 InstancedMesh（實例化繪製，同一形狀蓋章蓋很多次），
// 這樣鏡頭拉近時可以把個別幾間「藏起來」，換成 Blender 做的紅磚街屋精模（nearHouses.ts）。
// [舊代碼備查 2026-12-01] T1 版本用單一方塊 + 三角柱屋頂的 InstancedMesh，一棟約 20 面，使用者反映比樣品簡陋；
// 換成 houseKit 拼出的門窗、騎樓、招牌、屋頂，一棟約 150–400 面，全城約 50 萬面，仍在預算內。
import * as THREE from 'three';
import { hash2 } from '../../sim/rng.ts';
import { CELL_M, CHUNK, CHUNKS_X, Land, MAP_H, MAP_W } from '../sim/consts.ts';
import type { TaipeiMap } from '../sim/mapgen.ts';
import { Face, Use, type Site, type Town } from '../sim/town.ts';
import { addCracks, buildHouse, buildRubble, GeoBuilder, shopFront, type HouseSpec } from './houseKit.ts';
import { DISTRICTS, PARK_RECT } from '../sim/layout.ts';
import { inPoly } from '../sim/mapgen.ts';
import { SHOP_TYPES, shopLayout, type HouseKind } from '../sim/shops.ts';
import { SITE_CRACKED, SITE_OK, SITE_RUBBLE, SITE_SCAFFOLD } from '../sim/world.ts';
import { SCENERY_RECTS } from './scenery.ts';
import { cellX, cellZ } from './terrain.ts';

// 牆面與屋頂配色（1945 年版）
const HOUSE_WALLS = ['#d8cdb4', '#c9bb9c', '#e2d9c6', '#b8a789', '#cfc3a8'];
const BRICK = ['#9c4a36', '#a8553d', '#8f4433'];
const ROOFS = ['#3e3a3a', '#4a4442', '#5b3c33', '#6a4535'];   // 黑瓦、紅瓦
const SIGNS = ['#b8322a', '#2f5d8a', '#d9b44a', '#2e6b4f', '#f0ead8'];
const TREE_COLORS = ['#3c5a31', '#466b38', '#2f4a2a', '#56753d'];
const TREE_HIDE_M = 1800;     // 樹木超過這個距離不畫（遠處由地形的森林色代表）
// 街屋列的三種外牆：紅磚、洗白灰泥、淡黃灰泥；每種牆色一份幾何
const ROW_WALLS = ['#a24d37', '#ddd5c4', '#d8c79f'];

// state：這間戰後街屋的狀態（S8：近景依狀態換成完好、震裂、半毀或全毀的紅磚街屋精模）
// [舊代碼備查 2026-12-02] 原本沒有 state（只有完好的街屋登記在 rows 裡，震裂、倒塌的畫進分塊的合併網格，近景換不了）
export type RowState = 'intact' | 'cracked' | 'rubble';
export interface RowRef { site: number; mesh: THREE.InstancedMesh; index: number; matrix: THREE.Matrix4; chunk: number; state: RowState }

// siteMatrix：區域座標 → 世界座標。原點放在佔地中心、坐落在佔地最低的那一格上，依正面方向旋轉。
export function siteMatrix(map: TaipeiMap, s: Site): THREE.Matrix4 {
  let base = Infinity;
  for (let y = s.y; y < s.y + s.d; y++) for (let x = s.x; x < s.x + s.w; x++) base = Math.min(base, map.h[y * MAP_W + x] / 1000);
  const X = cellX(s.x) - CELL_M / 2 + s.w * CELL_M / 2, Z = cellZ(s.y) - CELL_M / 2 + s.d * CELL_M / 2;
  // 區域座標的正面是 +Z；朝北轉 180°、朝東轉 +90°、朝西轉 −90°（繞 Y 軸，右手定則）
  const rot = s.face === Face.N ? Math.PI : s.face === Face.E ? Math.PI / 2 : s.face === Face.W ? -Math.PI / 2 : 0;
  return new THREE.Matrix4().makeRotationY(rot).setPosition(X, base, Z);
}

// specOf：依建築用途與佔地決定拼法與配色。區域座標的寬、深要看房子朝哪邊（朝東西時，寬是格子的 d）。
function specOf(s: Site, margin: number): HouseSpec {
  const side = s.face === Face.E || s.face === Face.W;
  const W = (side ? s.d : s.w) * CELL_M - margin, D = (side ? s.w : s.d) * CELL_M - margin;
  const h = hash2(s.x, s.y, 5);
  const kind = s.row ? 'row' : s.use === Use.Shop ? 'shop' : s.use === Use.Workshop ? 'workshop' : s.use === Use.School ? 'school' : 'house';
  const wall = kind === 'school' ? BRICK[0] : kind === 'workshop' ? '#9a958b' : h % 5 === 0 ? BRICK[h % 3] : HOUSE_WALLS[h % HOUSE_WALLS.length];
  return { W, D, floors: s.floors, wall, roof: ROOFS[(h >> 3) % ROOFS.length], kind, sign: SIGNS[(h >> 5) % SIGNS.length], house: houseKindOf(s, h) };
}

// houseKindOf：戰後住宅的種類（S8，SPEC V2.4 第 12.3.1 節）：眷村範圍裡是眷村平房，漁村與草山是紅磚三合院，
// 其他地方三分之一是日式宿舍、其餘是原本的洋樓。只影響一層樓的住家；店家、街屋、學校、工坊照原本畫。
function houseKindOf(s: Site, h: number): HouseKind {
  if (s.use !== Use.House || s.row) return 'plain';
  if (inPoly(s.x, s.y, PARK_RECT)) return 'military';
  const key = DISTRICTS[s.district]?.key;
  if (key === 'village' || key === 'caoshan') return 'farm';
  return (h >> 7) % 3 === 0 ? 'dorm' : 'plain';
}

interface ChunkSet {
  center: THREE.Vector3;
  trees: THREE.InstancedMesh | null;                                    // 佔位樹（樹木精模載入前用）
  cells: [number, Species][];                                           // 這一塊有哪些格子種樹、種什麼
  lods: { near: THREE.InstancedMesh; far: THREE.InstancedMesh }[];      // 樹木精模（每個樹種一組近景／遠景）
}

// 樹種（SPEC V2.3 模型鐵道風樹木）。精模檔名是 plant.<樹種>.default.lod0／lod1
export const SPECIES = ['acacia', 'banyan', 'bamboo', 'camphor'] as const;
export type Species = (typeof SPECIES)[number];
const TREE_NEAR_M = 350;      // 這個距離內的分塊用近景樹（600–1,100 面），再遠用遠景樹（30–50 面）

// speciesAt：依地表與高度決定這一格種什麼樹：山上森林是相思樹與樟樹、聚落裡是榕樹與樟樹、田邊是竹叢。
function speciesAt(land: number, hMm: number, hv: number): Species {
  if (land === Land.Farm) return 'bamboo';
  if (land === Land.Urban) return hv % 2 ? 'banyan' : 'camphor';
  // [舊代碼備查 2026-12-02] 原本 hMm > 90000（90 公尺以上全是相思樹）；山縮小一半後改 45 公尺
  if (land === Land.Forest) return hMm > 45000 || hv % 3 ? 'acacia' : 'camphor';
  return hv % 2 ? 'acacia' : 'camphor';
}

// TownView：所有建築、樹木。
export class TownView {
  group = new THREE.Group();
  rows: RowRef[] = [];            // 每一間戰後紅磚街屋在哪個 InstancedMesh 的第幾個（近景替換用）
  rowsVersion = 0;                // rows 每重建一次就 +1（NearHouses 用來知道舊的對照已失效）
  triangles = 0;                  // 建築總三角面數（效能面板用）
  private sets: ChunkSet[] = [];
  // T2：每棟建築的目前狀態（樣式年代、層數、是否搭鷹架），由 Worker 的建築快照更新；建築依分塊重建
  private style: number[]; private floors: number[]; private scaffold: number[];
  private bySite: number[][] = [];
  private chunkMeshes: THREE.Object3D[][] = [];
  private map: TaipeiMap; private town: Town;
  private mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85 });
  private rowGeo = new Map<string, THREE.BufferGeometry>();
  // 每個年代每棟建築是哪一種店（S8，sim/shops.ts 的 shopLayout；用到才算，算一次就留著）
  private shopsByEra = new Map<number, Int16Array>();
  // rowGeometry：戰後街屋的共用幾何。完好的在建構時就做好；震裂（cracked.牆色.層數）與倒塌（rubble）用到才做。
  private rowGeometry(key: string): THREE.BufferGeometry {
    let geo = this.rowGeo.get(key);
    if (geo) return geo;
    const g = new GeoBuilder();
    const [w, fl] = key.replace('cracked.', '').split('.').map(Number);
    const spec: HouseSpec = { W: CELL_M, D: 3 * CELL_M - 0.2, floors: fl || 2, wall: ROW_WALLS[w || 0], roof: ROOFS[1], kind: 'row', sign: '', seed: 12345 };
    if (key === 'rubble') buildRubble(g, spec);
    else { buildHouse(g, spec); addCracks(g, spec); }
    geo = g.build();
    this.rowGeo.set(key, geo);
    return geo;
  }

  private shopOf(k: number, era: number): number {
    let lay = this.shopsByEra.get(era);
    if (!lay) { lay = shopLayout(this.town.sites, era); this.shopsByEra.set(era, lay); }
    return lay[k];
  }

  constructor(map: TaipeiMap, town: Town) {
    this.map = map; this.town = town;
    this.style = town.sites.map(s => (s.era0 === 0 ? 0 : -1));
    this.floors = town.sites.map(s => s.floors);
    this.scaffold = town.sites.map(() => 0);
    const tree = new THREE.IcosahedronGeometry(1, 0).scale(1, 1.25, 1).translate(0, 1.6, 0);
    const treeMat = new THREE.MeshStandardMaterial({ roughness: 0.9, flatShading: true });

    // 街屋幾何：每種牆色 × 1、2 層樓各做一份（區域座標，之後用實例矩陣擺到各地塊）
    const rowGeo = this.rowGeo;
    for (let w = 0; w < ROW_WALLS.length; w++) for (const fl of [1, 2]) {
      const g = new GeoBuilder();
      // [舊代碼備查 2026-12-02] 原本 sign: SIGNS[(w + fl) % SIGNS.length]（同牆色同層數的街屋招牌都一樣）；
      //   S8 共用的街屋幾何不帶招牌，招牌與店面依每間的店種另外畫（buildChunk 的 shopFront）
      buildHouse(g, { W: CELL_M, D: 3 * CELL_M - 0.2, floors: fl, wall: ROW_WALLS[w], roof: ROOFS[1], kind: 'row', sign: '' });
      rowGeo.set(`${w}.${fl}`, g.build());
    }

    const nChunks = CHUNKS_X * (MAP_H / CHUNK);
    const bySite: number[][] = this.bySite = Array.from({ length: nChunks }, () => []);
    // [舊代碼備查 2026-12-02] 原本只排除田：if (s.use !== Use.Field)。地標也被當成 0 層樓的房子畫，
    //   整片地標範圍蓋上一塊灰白地基和一排窗戶（山腳小牧場看得最清楚）。地標由 landmarks.ts 自己畫，這裡排除
    town.sites.forEach((s, k) => { if (s.use !== Use.Field && s.use !== Use.Landmark) bySite[((s.y / CHUNK) | 0) * CHUNKS_X + ((s.x / CHUNK) | 0)].push(k); });
    const byTree: number[][] = Array.from({ length: nChunks }, () => []);
    const treeCells: [number, Species][][] = Array.from({ length: nChunks }, () => []);
    for (let y = 0; y < MAP_H; y++) for (let x = 0; x < MAP_W; x++) {
      const i = y * MAP_W + x, l = map.land[i], hv = hash2(x, y, 31) % 100;
      if (SCENERY_RECTS.some(([x0, y0, x1, y1]) => x >= x0 && x < x1 && y >= y0 && y < y1)) continue;   // 借景地標的範圍不種樹（scenery.ts）
      // 森林每格 22% 機率有一棵樹；草地、城區空地零星幾棵
      if ((l === Land.Forest && hv < 22) || (l === Land.Grass && hv < 3) || (l === Land.Urban && hv < 4)) byTree[((y / CHUNK) | 0) * CHUNKS_X + ((x / CHUNK) | 0)].push(i);
      // 樹木精模比佔位樹大（樹冠 6–12 公尺），森林密度降到 13%；田邊零星種竹叢
      const c = ((y / CHUNK) | 0) * CHUNKS_X + ((x / CHUNK) | 0);
      if ((l === Land.Forest && hv < 13) || (l === Land.Grass && hv < 2) || (l === Land.Urban && hv < 3) || (l === Land.Farm && hv < 1)) treeCells[c].push([i, speciesAt(l, map.h[i], hash2(x, y, 37))]);
    }

    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), sc = new THREE.Vector3(), col = new THREE.Color();
    for (let c = 0; c < nChunks; c++) {
      const cx = c % CHUNKS_X, cy = (c / CHUNKS_X) | 0;
      const center = new THREE.Vector3((cx + 0.5) * CHUNK * CELL_M, 0, (cy + 0.5) * CHUNK * CELL_M);
      this.chunkMeshes.push([]);
      this.buildChunk(c);

      let trees: THREE.InstancedMesh | null = null;
      if (byTree[c].length) {
        trees = new THREE.InstancedMesh(tree, treeMat, byTree[c].length);
        byTree[c].forEach((i, n) => {
          const x = i % MAP_W, y = (i / MAP_W) | 0, hv = hash2(x, y, 33);
          const s = 2.2 + (hv % 100) / 40;   // 樹冠半徑 2.2–4.7 公尺
          // 在格子內隨機偏移，避免排成整齊的方陣
          m4.compose(p.set(cellX(x) + ((hv >> 3) % 7 - 3) * 0.4, map.h[i] / 1000 - 0.3, cellZ(y) + ((hv >> 6) % 7 - 3) * 0.4), q.identity(), sc.set(s, s, s));
          trees!.setMatrixAt(n, m4);
          trees!.setColorAt(n, col.set(TREE_COLORS[hv % TREE_COLORS.length]));
        });
        trees.castShadow = true; trees.receiveShadow = true;
        trees.computeBoundingSphere();
        this.group.add(trees);
      }
      this.sets.push({ center, trees, cells: treeCells[c], lods: [] });
    }
  }

  // buildChunk：（重新）建立一個分塊的建築。一般房子合併成一個網格；戰後兩層紅磚街屋用 InstancedMesh（近景可換精模）。
  // 搭鷹架、還沒蓋、拆掉的地塊各自處理。T2 改建時只重建變動的分塊。
  private buildChunk(c: number): void {
    // 拿掉舊的：合併網格的幾何是這塊專用的，可以釋放；街屋 InstancedMesh 的幾何是共用的，只釋放實例資料
    for (const o of this.chunkMeshes[c]) {
      this.group.remove(o);
      this.triangles -= o.userData.tris ?? 0;
      if (o instanceof THREE.InstancedMesh) o.dispose(); else (o as THREE.Mesh).geometry.dispose();
    }
    this.chunkMeshes[c] = [];
    this.rows = this.rows.filter(r => r.chunk !== c);
    const { map, town } = this;
    const g = new GeoBuilder();
    const rowsHere = new Map<string, number[]>();
    for (const k of this.bySite[c]) {
      const s = town.sites[k], st = this.style[k];
      if (st < 0) continue;                            // 還沒蓋或已拆（眷村變公園）
      const sc = this.scaffold[k];                     // 狀態：0 完好、1 鷹架、2 震裂、3 瓦礫（world.ts 的 SITE_*）
      // T6：倒塌的房子畫瓦礫；震裂的照常畫房子，再加裂縫與碎塊（街屋列的震裂間改用一般拼法，才加得上裂縫）
      // S8：戰後街屋的震裂、倒塌也做成實例（下面的 rowKey），近景才能個別換成損毀版精模；其他房子照舊畫進合併網格
      if (sc === SITE_RUBBLE && !(s.row && st === 0)) { g.setTransform(siteMatrix(map, s)); buildRubble(g, { ...specOf(s, 0.8), seed: hash2(s.x, s.y, 71) }); continue; }
      // [舊代碼備查 2026-12-02] 原本：if (s.row && st === 0 && !this.scaffold[k]) {（scaffold 只有 0/1 兩種）
      // [舊代碼備查 2026-12-02] T6 版本只收完好的：if (s.row && st === 0 && sc === SITE_OK) {
      if (s.row && st === 0 && (sc === SITE_OK || sc === SITE_CRACKED || sc === SITE_RUBBLE)) {
        const base = `${hash2(s.x, s.y, 9) % ROW_WALLS.length}.${Math.min(2, this.floors[k])}`;
        const key = sc === SITE_RUBBLE ? 'rubble' : sc === SITE_CRACKED ? `cracked.${base}` : base;
        if (!rowsHere.has(key)) rowsHere.set(key, []);
        rowsHere.get(key)!.push(k);
        if (sc === SITE_RUBBLE) continue;   // 瓦礫沒有店面
        if (!rowsHere.has(key)) rowsHere.set(key, []);
        rowsHere.get(key)!.push(k);
        // S8：這間街屋的招牌、店面擺設、騎樓雜物（依店的種類），畫進分塊的合併網格
        g.setTransform(siteMatrix(map, s));
        shopFront(g, { W: CELL_M, D: 3 * CELL_M - 0.2, floors: this.floors[k], wall: '', roof: '', kind: 'row', sign: '', era: 0, seed: hash2(s.x, s.y, 71), shop: this.shopOf(k, 0) }, true, true);
        continue;
      }
      g.setTransform(siteMatrix(map, s));
      // [舊代碼備查 2026-12-02] 原本 scaffold: !!this.scaffold[k]；T6 狀態多了震裂（2）與瓦礫（3），只有 1 是鷹架
      const spec: HouseSpec = { ...specOf(s, 0.8), floors: this.floors[k], era: st, scaffold: sc === SITE_SCAFFOLD, seed: hash2(s.x, s.y, 71) };
      // S8：店面依店的種類換招牌顏色並加擺設。戰後街屋（震裂時才會走到這裡）招牌由 shopFront 畫；其他樣式自己畫招牌，shopFront 只加擺設
      spec.shop = this.shopOf(k, st);
      const oldRow = s.row && st === 0;
      if (spec.shop >= 0) spec.sign = oldRow ? '' : SHOP_TYPES[spec.shop].sign;
      buildHouse(g, spec);
      if (spec.shop >= 0 && !spec.scaffold) shopFront(g, spec, s.row, oldRow);
      if (sc === SITE_CRACKED) addCracks(g, spec);
    }
    if (g.pos.length) {
      const mesh = new THREE.Mesh(g.build(), this.mat);
      mesh.castShadow = true; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false;
      mesh.userData.tris = g.pos.length / 9;
      this.triangles += mesh.userData.tris;
      this.group.add(mesh); this.chunkMeshes[c].push(mesh);
    }
    for (const [key, list] of rowsHere) {
      const geo = this.rowGeometry(key);
      const im = new THREE.InstancedMesh(geo, this.mat, list.length);
      list.forEach((k, n) => {
        const mtx = siteMatrix(map, town.sites[k]);
        im.setMatrixAt(n, mtx);
        this.rows.push({ site: k, mesh: im, index: n, matrix: mtx, chunk: c, state: key === 'rubble' ? 'rubble' : key.startsWith('cracked.') ? 'cracked' : 'intact' });
      });
      im.castShadow = true; im.receiveShadow = true;
      im.computeBoundingSphere();
      im.userData.tris = geo.attributes.position.count / 3 * list.length;
      this.triangles += im.userData.tris;
      this.group.add(im); this.chunkMeshes[c].push(im);
    }
    this.rowsVersion++;
  }

  // applySites：收到 Worker 的建築快照（每棟 3 個整數：樣式、層數、搭鷹架），只重建有變動的分塊。回傳重建了幾塊。
  applySites(a: Int16Array): number {
    const dirty = new Set<number>();
    for (let k = 0; k < this.style.length; k++) {
      const st = a[k * 3], fl = a[k * 3 + 1], sc = a[k * 3 + 2];
      if (st === this.style[k] && fl === this.floors[k] && sc === this.scaffold[k]) continue;
      this.style[k] = st; this.floors[k] = fl; this.scaffold[k] = sc;
      const s = this.town.sites[k];
      if (s.use !== Use.Field) dirty.add(((s.y / CHUNK) | 0) * CHUNKS_X + ((s.x / CHUNK) | 0));
    }
    for (const c of dirty) this.buildChunk(c);
    return dirty.size;
  }

  // floorsOf：某棟建築目前的層數。
  floorsOf(k: number): number { return this.floors[k]; }

  // stateOf：某棟建築目前的狀態（SITE_OK、SITE_SCAFFOLD、SITE_CRACKED、SITE_RUBBLE；夜裡窗光用）。
  stateOf(k: number): number { return this.scaffold[k]; }

  // isBuilt：某棟建築目前有沒有蓋好（攤車、居民站位用）。
  isBuilt(k: number): boolean { return this.style[k] >= 0; }

  // update：依鏡頭距離決定遠處的樹要不要畫（建築一律畫，遠處的城市輪廓靠它們）。
  update(camera: THREE.Camera): void {
    for (const s of this.sets) {
      const d = s.center.distanceTo(camera.position);
      if (s.trees) s.trees.visible = d < TREE_HIDE_M;
      for (const l of s.lods) { l.near.visible = d < TREE_NEAR_M; l.far.visible = d >= TREE_NEAR_M && d < TREE_HIDE_M; }
    }
  }

  // useTreeModels：樹木精模載入後，拿掉佔位樹，每個分塊每個樹種各建一組近景／遠景 InstancedMesh。
  // models[樹種] = [近景網格, 遠景網格]（幾何 + 讀頂點色的材質）。每棵樹隨機轉向、大小 0.8–1.2 倍。
  useTreeModels(map: TaipeiMap, models: Record<Species, [THREE.Mesh, THREE.Mesh]>): void {
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), sc = new THREE.Vector3();
    const up = new THREE.Vector3(0, 1, 0);
    for (const s of this.sets) {
      if (s.trees) { this.group.remove(s.trees); s.trees.dispose(); s.trees = null; }
      for (const sp of SPECIES) {
        const list = s.cells.filter(c => c[1] === sp).map(c => c[0]);
        if (!list.length) continue;
        const [nm, fm] = models[sp];
        const near = new THREE.InstancedMesh(nm.geometry, nm.material, list.length), far = new THREE.InstancedMesh(fm.geometry, fm.material, list.length);
        list.forEach((i, k) => {
          const x = i % MAP_W, y = (i / MAP_W) | 0, hv = hash2(x, y, 33);
          const size = 0.8 + (hv % 100) / 250;
          m4.compose(p.set(cellX(x) + ((hv >> 3) % 7 - 3) * 0.4, map.h[i] / 1000 - 0.15, cellZ(y) + ((hv >> 6) % 7 - 3) * 0.4), q.setFromAxisAngle(up, (hv % 628) / 100), sc.set(size, size, size));
          near.setMatrixAt(k, m4); far.setMatrixAt(k, m4);
        });
        for (const im of [near, far]) { im.castShadow = true; im.receiveShadow = true; im.computeBoundingSphere(); this.group.add(im); }
        far.castShadow = false;   // 遠景樹不進陰影貼圖（陰影只畫鏡頭附近）
        s.lods.push({ near, far });
      }
    }
  }
}
