import * as THREE from 'three';
import { CELL_SIZE, CROP_DEAD, CROP_RIPE, GRID, Kind, RADIUS } from '../sim/types.ts';
import type { World } from '../sim/types.ts';
import type { Snapshot } from '../sim/snapshot.ts';

// ===== 座標換算 =====
// 一格 = CELL_SIZE（0.5）個 three.js 單位；地圖中心在原點。高度：模擬的毫米 × VS 再除以 1000。
export const VS = 1.6;
export const BASE_Y = -1.5;            // 地面切面底部（土壤側面的下緣）
export const cellX = (x: number) => (x - GRID / 2 + 0.5) * CELL_SIZE;
export const cellZ = (y: number) => (y - GRID / 2 + 0.5) * CELL_SIZE;
// fpToWorld：模擬的定點座標（格 × 256）換成世界座標
export const fpToWorld = (v: number) => (v / 256 - GRID / 2) * CELL_SIZE;
export const mmToY = (mm: number) => (mm / 1000) * VS;
const EDGE_R = (RADIUS + 0.3) * CELL_SIZE; // 地面圓盤的實際半徑（世界單位）

// 地形資料只在建立時讀一次（高度、地格種類不會變）
export interface StaticMap {
  h: Int32Array; kind: Uint8Array; area: Int8Array; houses: World['houses']; granary: World['granary']; plaza: number;
  well: World['well']; woodpile: World['woodpile'];
}

// cornerHeight：格線交點的高度 = 周圍四格（在圓內的）平均；頂點在交點上，地面才會連續不破洞。
function cornerHeight(map: StaticMap, gx: number, gy: number, arr: Int32Array, add?: Int32Array): number {
  let s = 0, n = 0;
  for (let dy = -1; dy <= 0; dy++) for (let dx = -1; dx <= 0; dx++) {
    const x = gx + dx, y = gy + dy;
    if (x < 0 || y < 0 || x >= GRID || y >= GRID) continue;
    const i = y * GRID + x;
    if (map.kind[i] === Kind.Wall) continue;
    s += arr[i] + (add ? add[i] : 0); n++;
  }
  return n ? s / n : -1;
}

// nearestInside：圓外的交點找沿半徑方向最近的圓內格，讓邊緣高度合理。
function nearestInside(map: StaticMap, px: number, pz: number): number {
  const r = Math.hypot(px, pz) || 1;
  const ux = px / r, uz = pz / r;
  for (let rr = RADIUS - 0.5; rr > 0; rr -= 0.5) { // rr 以格為單位，px/pz 只用來取方向
    const x = Math.floor(ux * rr + GRID / 2), y = Math.floor(uz * rr + GRID / 2);
    const i = y * GRID + x;
    if (map.kind[i] !== Kind.Wall) return i;
  }
  return (GRID / 2) * GRID + GRID / 2;
}

// 地面配色（線性色彩空間前的 sRGB 值）
const C = {
  grass: new THREE.Color('#5d7f3a'), grassDry: new THREE.Color('#8a8048'),
  soil: new THREE.Color('#6b4a2e'), soilWet: new THREE.Color('#3b2817'),
  path: new THREE.Color('#9a7f5c'), plaza: new THREE.Color('#8c8478'), pondBed: new THREE.Color('#4a4636'),
  mud: new THREE.Color('#57432c'), ditch: new THREE.Color('#3a2a1a'),
};
// 道路鋪面（第 6-2 段）：索引對應模擬的 paved 等級 1 碎石、2 石板、3 柏油
const PAVE_C = [new THREE.Color(), new THREE.Color('#a79d8a'), new THREE.Color('#8f8a82'), new THREE.Color('#4a4b4f')];

const TUFTS = 3; // 每格 3 叢（一格只有 0.5×0.5，比舊版每格 5 叢的密度還高一點）

// 作物顏色預先建好；每次更新上千叢作物時不再重新配置 Color 物件（減少垃圾回收造成的卡頓）
const CROP_C = { dead: new THREE.Color('#5a4a2a'), green: new THREE.Color('#6f9e35'), ripe: new THREE.Color('#d9b54a'), soaked: new THREE.Color('#6b6a3a') };

// Terrain：地面、土壤側面、積水、作物。地面與水面依快照更新顏色與高度。
export class Terrain {
  group = new THREE.Group();
  private ground: THREE.Mesh;
  private water: THREE.Mesh;
  private crops: THREE.InstancedMesh;
  private cropCells: number[] = [];
  private vCells: number[][] = [];        // 每個頂點周圍的圓內格子（算顏色用）
  private outside: boolean[] = [];
  private tmpColor = new THREE.Color();
  private dummy = new THREE.Object3D();
  private map: StaticMap;

  private origH: Int32Array;     // 開局時的地面高度（判斷哪裡挖過溝）

  constructor(map: StaticMap) {
    this.map = map;
    this.origH = map.h.slice();
    const N = GRID + 1;
    const pos = new Float32Array(N * N * 3), col = new Float32Array(N * N * 3);
    const wpos = new Float32Array(N * N * 3), wcol = new Float32Array(N * N * 4);
    const uv = new Float32Array(N * N * 2); // 貼圖座標：顆粒紋理要靠它才知道怎麼鋪
    for (let gy = 0; gy < N; gy++) for (let gx = 0; gx < N; gx++) {
      const v = gy * N + gx;
      let px = (gx - GRID / 2) * CELL_SIZE, pz = (gy - GRID / 2) * CELL_SIZE;
      const r = Math.hypot(px, pz);
      const out = r > EDGE_R;
      let hmm = cornerHeight(map, gx, gy, map.h);
      if (out || hmm < 0) {
        // 圓外的交點投影到圓周上，地面邊緣就是一個漂亮的圓
        const k = EDGE_R / (r || 1);
        if (out) { px *= k; pz *= k; }
        hmm = map.h[nearestInside(map, px, pz)];
      }
      this.outside[v] = out;
      pos[v * 3] = px; pos[v * 3 + 1] = mmToY(hmm); pos[v * 3 + 2] = pz;
      wpos[v * 3] = px; wpos[v * 3 + 1] = mmToY(hmm) - 0.2; wpos[v * 3 + 2] = pz;
      uv[v * 2] = px / (GRID * CELL_SIZE) + 0.5; uv[v * 2 + 1] = pz / (GRID * CELL_SIZE) + 0.5;
      const cells: number[] = [];
      for (let dy = -1; dy <= 0; dy++) for (let dx = -1; dx <= 0; dx++) {
        const x = gx + dx, y = gy + dy;
        if (x >= 0 && y >= 0 && x < GRID && y < GRID && map.kind[y * GRID + x] !== Kind.Wall) cells.push(y * GRID + x);
      }
      if (!cells.length) cells.push(nearestInside(map, px, pz));
      this.vCells[v] = cells;
    }
    const index: number[] = [];
    for (let y = 0; y < GRID; y++) for (let x = 0; x < GRID; x++) {
      const a = y * N + x, b = a + 1, c = a + N, d = c + 1;
      // 四個角都在圓外的格子不畫（全部疊在圓周上）
      if (this.outside[a] && this.outside[b] && this.outside[c] && this.outside[d]) continue;
      index.push(a, c, b, b, c, d);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    g.setIndex(index); g.computeVertexNormals();
    this.ground = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0, map: grainTexture() }));
    this.ground.receiveShadow = true;
    this.group.add(this.ground);

    // 土壤側面：沿圓周把地面邊緣往下接到底部，看起來像切開的一塊土
    this.group.add(this.makeSkirt(pos));

    const wg = new THREE.BufferGeometry();
    wg.setAttribute('position', new THREE.BufferAttribute(wpos, 3));
    wg.setAttribute('color', new THREE.BufferAttribute(wcol, 4));
    wg.setIndex(index);
    this.water = new THREE.Mesh(wg, new THREE.MeshPhysicalMaterial({
      vertexColors: true, transparent: true, roughness: 0.08, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.05, depthWrite: false,
    }));
    this.water.renderOrder = 1;
    this.water.receiveShadow = true;
    this.group.add(this.water);

    // 作物：每塊田 TUFTS 叢，全部用一個 InstancedMesh 畫（一次繪製上千叢，效能好）
    for (let i = 0; i < GRID * GRID; i++) if (map.kind[i] === Kind.Field) this.cropCells.push(i);
    const stalk = new THREE.ConeGeometry(0.09, 1, 4); // 四角錐就夠，5,000 多叢作物時面數要省
    stalk.translate(0, 0.5, 0);
    this.crops = new THREE.InstancedMesh(stalk, new THREE.MeshStandardMaterial({ roughness: 0.8 }), this.cropCells.length * TUFTS);
    this.crops.castShadow = true; this.crops.receiveShadow = true;
    this.crops.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.group.add(this.crops);
  }

  private makeSkirt(pos: Float32Array): THREE.Mesh {
    const N = GRID + 1;
    const ring: { a: number; x: number; y: number; z: number }[] = [];
    for (let v = 0; v < N * N; v++) if (this.outside[v]) ring.push({ a: Math.atan2(pos[v * 3 + 2], pos[v * 3]), x: pos[v * 3], y: pos[v * 3 + 1], z: pos[v * 3 + 2] });
    ring.sort((p, q) => p.a - q.a);
    const verts: number[] = [], idx: number[] = [], uvs: number[] = [];
    ring.forEach((p, k) => {
      verts.push(p.x, p.y, p.z, p.x, BASE_Y, p.z);
      const u = ((p.a + Math.PI) / (Math.PI * 2)) * 6;
      uvs.push(u, 1, u, 1 - (p.y - BASE_Y) / 8);
      const n = (k + 1) % ring.length;
      idx.push(k * 2, n * 2, k * 2 + 1, k * 2 + 1, n * 2, n * 2 + 1);
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    g.setIndex(idx); g.computeVertexNormals();
    const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: '#4b3523', roughness: 1, side: THREE.DoubleSide, map: strataTexture() }));
    m.receiveShadow = true;
    return m;
  }

  // cellColor：一格地面的顏色：田是土色（越濕越深），草地依含水變黃或綠，常有人走的地方露出小路。
  private cellColor(i: number, s: Snapshot, out: THREE.Color): THREE.Color {
    const k = this.map.kind[i];
    const wet = Math.min(1, Math.max(0, (s.m[i] - 35) / 65));
    if (k === Kind.Field) out.copy(C.soil).lerp(C.soilWet, wet);
    else if (s.h[i] < this.origH[i] - 100) out.copy(C.ditch); // 比原始地面低 10 公分以上 = 挖過的排水溝
    else if (s.paved[i] > 0) { out.copy(PAVE_C[s.paved[i]]); if (s.w[i] > 5) out.lerp(C.mud, 0.3); } // 鋪過的路（廣場也會鋪）
    else if (k === Kind.Plaza) out.copy(C.plaza);
    else if (k === Kind.Pond) out.copy(C.pondBed);
    else {
      out.copy(C.grassDry).lerp(C.grass, Math.min(1, s.m[i] / 60));
      out.lerp(C.path, Math.min(0.85, s.foot[i] / 900));
      if (s.w[i] > 5) out.lerp(C.mud, 0.6);
    }
    return out;
  }

  // update：套用新快照：地面顏色、水面高度與顏色、作物高度與顏色。
  private lastDitches = 0;

  // refreshHeights：挖了排水溝（地面變低）之後，重算圓內頂點的高度與法線。
  private refreshHeights(s: Snapshot): void {
    this.map.h.set(s.h); // 共用同一個陣列，居民與作物擺放的高度也一起更新
    const N = GRID + 1;
    const gpos = this.ground.geometry.getAttribute('position') as THREE.BufferAttribute;
    for (let gy = 0; gy < N; gy++) for (let gx = 0; gx < N; gx++) {
      const v = gy * N + gx;
      if (this.outside[v]) continue;
      const hmm = cornerHeight(this.map, gx, gy, this.map.h);
      if (hmm >= 0) gpos.setY(v, mmToY(hmm));
    }
    gpos.needsUpdate = true;
    this.ground.geometry.computeVertexNormals();
  }

  update(s: Snapshot): void {
    if (s.stats.ditches !== this.lastDitches) { this.lastDitches = s.stats.ditches; this.refreshHeights(s); }
    const N = GRID + 1;
    const col = this.ground.geometry.getAttribute('color') as THREE.BufferAttribute;
    const wpos = this.water.geometry.getAttribute('position') as THREE.BufferAttribute;
    const wcol = this.water.geometry.getAttribute('color') as THREE.BufferAttribute;
    const gpos = this.ground.geometry.getAttribute('position') as THREE.BufferAttribute;
    const c = this.tmpColor;
    for (let v = 0; v < N * N; v++) {
      const cells = this.vCells[v];
      let r = 0, g = 0, b = 0, depth = 0, pond = false;
      for (const i of cells) {
        this.cellColor(i, s, c); r += c.r; g += c.g; b += c.b; depth = Math.max(depth, s.w[i]);
        if (this.map.kind[i] === Kind.Pond) pond = true;
      }
      col.setXYZ(v, r / cells.length, g / cells.length, b / cells.length);
      // 水面：周圍有積水就抬到「地面 + 水深」，沒有就藏在地面下
      const gy = gpos.getY(v);
      // 超過 15mm 才算看得見的積水（下雨時地面那層薄水膜不畫，否則整片地都會變成泥水色）
      const show = depth > 15 && !this.outside[v];
      wpos.setY(v, show ? Math.max(gy + 0.02, mmToY(this.maxSurface(cells, s))) : gy - 0.3);
      const t = Math.min(1, (depth - 15) / 350);
      // 池塘是清澈的藍綠色；淹水是混濁的泥色、半透明，越深越偏灰藍、越不透明
      if (pond) wcol.setXYZW(v, 0.16, 0.30, 0.34, show ? 0.82 : 0);
      else wcol.setXYZW(v, 0.40 - t * 0.2, 0.38 - t * 0.1, 0.30 + t * 0.02, show ? 0.3 + t * 0.55 : 0);
    }
    col.needsUpdate = true; wpos.needsUpdate = true; wcol.needsUpdate = true;
    this.water.geometry.computeVertexNormals();

    // 作物
    const d = this.dummy;
    this.cropCells.forEach((i, ci) => {
      const cr = s.crop[i];
      const x = cellX(i % GRID), z = cellZ((i / GRID) | 0);
      const baseY = mmToY(this.map.h[i]);
      for (let k = 0; k < TUFTS; k++) {
        const ox = (((k * 37 + i * 13) % 7) / 7 - 0.43) * CELL_SIZE, oz = (((k * 53 + i * 29) % 7) / 7 - 0.43) * CELL_SIZE;
        let hgt = 0;
        if (cr === CROP_DEAD) { hgt = 0.18; c.copy(CROP_C.dead); }
        else if (cr >= 0) {
          hgt = 0.08 + (Math.min(cr, CROP_RIPE) / CROP_RIPE) * 0.62;
          c.copy(CROP_C.green).lerp(CROP_C.ripe, Math.max(0, (cr - 600) / 400));
          if (s.w[i] > 40) c.lerp(CROP_C.soaked, 0.5);
        }
        d.position.set(x + ox, baseY, z + oz);
        d.rotation.set(cr === CROP_DEAD ? 0.9 : ((k * 7 + i) % 5) * 0.05 - 0.1, (k * 1.3 + i) % 6.28, 0);
        d.scale.set(0.8, Math.max(0.0001, hgt), 0.8);
        d.updateMatrix();
        this.crops.setMatrixAt(ci * TUFTS + k, d.matrix);
        this.crops.setColorAt(ci * TUFTS + k, c);
      }
    });
    this.crops.instanceMatrix.needsUpdate = true;
    if (this.crops.instanceColor) this.crops.instanceColor.needsUpdate = true;
  }

  private maxSurface(cells: number[], s: Snapshot): number {
    let m = -1e9;
    for (const i of cells) if (s.w[i] > 15) m = Math.max(m, this.map.h[i] + s.w[i]);
    return m;
  }

  // groundY：某一格的地面高度（three.js 單位），擺放建築與居民用。
  groundY(i: number): number { return mmToY(this.map.h[i]); }
}

// grainTexture：程式產生的細顆粒紋理，讓地面近看有土粒感，不是一片平滑的顏色。
function grainTexture(): THREE.Texture {
  const cv = document.createElement('canvas'); cv.width = cv.height = 256;
  const g = cv.getContext('2d')!;
  const img = g.createImageData(256, 256);
  for (let i = 0; i < 256 * 256; i++) {
    const n = 200 + Math.random() * 55;
    img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = n; img.data[i * 4 + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(cv);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(6, 6); t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// strataTexture：土壤側面的地層紋理（一層層深淺不同的土和石子）。
function strataTexture(): THREE.Texture {
  const cv = document.createElement('canvas'); cv.width = 512; cv.height = 128;
  const g = cv.getContext('2d')!;
  const bands = ['#5a4029', '#4a3320', '#6a4c30', '#3f2b1b', '#55402c'];
  let y = 0;
  while (y < 128) { const hh = 6 + Math.random() * 22; g.fillStyle = bands[(Math.random() * bands.length) | 0]; g.fillRect(0, y, 512, hh); y += hh; }
  for (let k = 0; k < 400; k++) { g.fillStyle = `rgba(${150 + Math.random() * 60},${130 + Math.random() * 50},${110 + Math.random() * 40},0.6)`; g.beginPath(); g.arc(Math.random() * 512, Math.random() * 128, 0.8 + Math.random() * 2, 0, 7); g.fill(); }
  const t = new THREE.CanvasTexture(cv);
  t.wrapS = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
