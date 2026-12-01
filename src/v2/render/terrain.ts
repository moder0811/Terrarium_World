// V2 地形繪製（T1 第 7 項）：整張 512×768 的地圖切成 8×12 塊（每塊 64×64 格），每塊三種精細度（LOD）。
// 比喻：像看地圖 App，鏡頭近的地方用高解析度圖磚，遠的地方用模糊的圖磚，看不到的圖磚不畫。
// 世界座標：1 單位 = 1 公尺；x 往東、z 往南（格子 y 往南）、y 往上。格子 (cx, cy) 的中心在 (cx·4+2, 高度, cy·4+2)。
import * as THREE from 'three';
import { CELL_M, CHUNK, CHUNKS_X, CHUNKS_Y, Land, MAP_H, MAP_W } from '../sim/consts.ts';
import { NO_WATER, valueNoise, type TaipeiMap } from '../sim/mapgen.ts';

// 地表顏色（1945 年版）：泥土路、稻田、相思樹林、海灘……T2 會依年代換色
const LAND_COLOR: Record<number, string> = {
  [Land.Sea]: '#6f7d68', [Land.Beach]: '#d6c69b', [Land.Grass]: '#7d9655', [Land.Forest]: '#3d5c33',
  [Land.Urban]: '#9a8f7c', [Land.Road]: '#8a7d68', [Land.River]: '#5d5242', [Land.Park]: '#6f9150',
  [Land.Farm]: '#93a94e', [Land.Rock]: '#c2b47c', [Land.Building]: '#857a69',
};
const ROCK = new THREE.Color('#7b7260');
// LOD：每隔幾格取一個頂點、從多遠（公尺）開始用這一級
const LODS: { step: number; dist: number }[] = [{ step: 1, dist: 0 }, { step: 2, dist: 700 }, { step: 8, dist: 1600 }];
const SKIRT_M = 10;   // 邊緣往下垂的「裙邊」深度：相鄰兩塊精細度不同時，接縫的小裂縫會被裙邊擋住

// cellX、cellZ：格子座標 → 世界座標（格子中心）
export const cellX = (x: number) => x * CELL_M + CELL_M / 2;
export const cellZ = (y: number) => y * CELL_M + CELL_M / 2;

// heightAt：世界座標 (wx, wz) 的地面高度（公尺），用相鄰 4 格雙線性內插，居民和鏡頭貼地用。
export function heightAt(map: TaipeiMap, wx: number, wz: number): number {
  const fx = Math.max(0, Math.min(MAP_W - 1.001, wx / CELL_M - 0.5)), fz = Math.max(0, Math.min(MAP_H - 1.001, wz / CELL_M - 0.5));
  const x = Math.floor(fx), z = Math.floor(fz), u = fx - x, v = fz - z, i = z * MAP_W + x;
  const a = map.h[i] + (map.h[i + 1] - map.h[i]) * u, b = map.h[i + MAP_W] + (map.h[i + MAP_W + 1] - map.h[i + MAP_W]) * u;
  return (a + (b - a) * v) / 1000;
}

// Terrain：所有地形分塊 + 水面。
export class Terrain {
  group = new THREE.Group();
  chunks: THREE.LOD[] = [];
  private mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0 });
  private colors: Float32Array;      // 每格的顏色（預先算好，三種精細度共用）
  private readonlyMap: TaipeiMap;

  constructor(map: TaipeiMap) {
    this.readonlyMap = map;
    this.colors = this.cellColors();
    this.build();
  }

  // build：建立所有分塊（三種精細度）與水面。
  private build(): void {
    for (let cy = 0; cy < CHUNKS_Y; cy++) for (let cx = 0; cx < CHUNKS_X; cx++) {
      const lod = new THREE.LOD();
      for (const L of LODS) {
        const mesh = new THREE.Mesh(this.chunkGeometry(cx, cy, L.step), this.mat);
        mesh.receiveShadow = true;
        mesh.matrixAutoUpdate = false;   // 地形不會動，省掉每幀重算矩陣
        lod.addLevel(mesh, L.dist);
      }
      // LOD 用物件位置量距離，所以把 LOD 物件放在分塊中心，網格再反向位移回去
      const ox = (cx + 0.5) * CHUNK * CELL_M, oz = (cy + 0.5) * CHUNK * CELL_M;
      lod.position.set(ox, 0, oz);
      for (const lv of lod.levels) { lv.object.position.set(-ox, 0, -oz); lv.object.updateMatrix(); }
      this.chunks.push(lod);
      this.group.add(lod);
    }
    this.group.add(this.waterMesh());
  }

  // rebuild：換年代時地形改變（瑠公圳加蓋、基隆河截彎取直、眷村變公園，見 mapgen.ts 的 eraTerrain），整張重建。
  // 一局只會發生三次，約 0.1–0.2 秒，不必只重建變動的分塊。
  rebuild(map: TaipeiMap): void {
    this.group.traverse(o => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.group.clear();
    this.chunks = [];
    this.readonlyMap = map;
    this.colors = this.cellColors();
    this.build();
  }

  private cellColors(): Float32Array {
    const m = this.readonlyMap, out = new Float32Array(MAP_W * MAP_H * 3), c = new THREE.Color();
    const palette = new Map<number, THREE.Color>();
    for (const k in LAND_COLOR) palette.set(Number(k), new THREE.Color(LAND_COLOR[k]));
    for (let y = 0; y < MAP_H; y++) for (let x = 0; x < MAP_W; x++) {
      const i = y * MAP_W + x;
      c.copy(palette.get(m.land[i])!);
      const hr = m.h[Math.min(i + 1, i - x + MAP_W - 1)], hd = m.h[Math.min(i + MAP_W, MAP_W * MAP_H - 1)];
      const slope = Math.max(Math.abs(hr - m.h[i]), Math.abs(hd - m.h[i])) / 1000 / CELL_M;   // 坡度（高低差 ÷ 水平距離）
      if (m.land[i] === Land.Forest || m.land[i] === Land.Grass) c.lerp(ROCK, Math.min(0.6, Math.max(0, slope - 0.5)));
      const n = 1 + valueNoise(x, y, 6, 11) * 0.07 + valueNoise(x, y, 23, 12) * 0.06;   // 明暗雜訊，避免大片同一個顏色
      out[i * 3] = c.r * n; out[i * 3 + 1] = c.g * n; out[i * 3 + 2] = c.b * n;
    }
    return out;
  }

  // chunkGeometry：一塊地形的網格。頂點在格子中心，每 step 格一個；法線直接由高度圖算（相鄰分塊的接縫光影才會一致）。
  private chunkGeometry(cx: number, cy: number, step: number): THREE.BufferGeometry {
    const m = this.readonlyMap;
    const n = CHUNK / step + 1;                    // 每邊頂點數（多 1 個，和下一塊共用邊界）
    const pos: number[] = [], nor: number[] = [], col: number[] = [], idx: number[] = [];
    const H = (x: number, y: number) => m.h[Math.min(MAP_H - 1, Math.max(0, y)) * MAP_W + Math.min(MAP_W - 1, Math.max(0, x))] / 1000;
    const vert = (x: number, y: number, dy: number) => {
      const gx = Math.min(MAP_W - 1, x), gy = Math.min(MAP_H - 1, y), i = gy * MAP_W + gx;
      pos.push(cellX(gx), H(gx, gy) + dy, cellZ(gy));
      // 中央差分法線：(−∂h/∂x, 1, −∂h/∂z)，自學關鍵字：heightmap normal、central difference
      const sx = (H(gx + step, gy) - H(gx - step, gy)) / (2 * step * CELL_M), sz = (H(gx, gy + step) - H(gx, gy - step)) / (2 * step * CELL_M);
      const l = Math.hypot(sx, 1, sz);
      nor.push(-sx / l, 1 / l, -sz / l);
      col.push(this.colors[i * 3], this.colors[i * 3 + 1], this.colors[i * 3 + 2]);
    };
    const x0 = cx * CHUNK, y0 = cy * CHUNK;
    for (let j = 0; j < n; j++) for (let k = 0; k < n; k++) vert(x0 + k * step, y0 + j * step, 0);
    for (let j = 0; j < n - 1; j++) for (let k = 0; k < n - 1; k++) {
      const a = j * n + k, b = a + 1, c = a + n, d = c + 1;
      idx.push(a, c, b, b, c, d);
    }
    // 裙邊：沿四條邊各加一排往下垂的頂點，和邊上的頂點連成一圈牆
    const ring: number[] = [];
    for (let k = 0; k < n - 1; k++) ring.push(k);                 // 北邊
    for (let j = 0; j < n - 1; j++) ring.push(j * n + n - 1);     // 東邊
    for (let k = n - 1; k > 0; k--) ring.push((n - 1) * n + k);   // 南邊
    for (let j = n - 1; j > 0; j--) ring.push(j * n);             // 西邊
    const base = pos.length / 3;
    for (const v of ring) {
      pos.push(pos[v * 3], pos[v * 3 + 1] - SKIRT_M, pos[v * 3 + 2]);
      nor.push(nor[v * 3], nor[v * 3 + 1], nor[v * 3 + 2]);
      col.push(col[v * 3] * 0.7, col[v * 3 + 1] * 0.7, col[v * 3 + 2] * 0.7);
    }
    for (let r = 0; r < ring.length; r++) {
      const a = ring[r], b = ring[(r + 1) % ring.length], a2 = base + r, b2 = base + (r + 1) % ring.length;
      idx.push(a, b, a2, b, b2, a2);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.setIndex(idx);
    g.computeBoundingSphere();
    return g;
  }

  // waterMesh：河、圳的水面（每格一個方塊面，高度是那格的水面高度）。海用 Stage 裡的大平面。
  private waterMesh(): THREE.Mesh {
    const m = this.readonlyMap, pos: number[] = [];
    const s = CELL_M / 2 + 0.05;   // 稍微放大一點點，相鄰水格之間不會有細縫
    for (let y = 0; y < MAP_H; y++) for (let x = 0; x < MAP_W; x++) {
      const w = m.water[y * MAP_W + x];
      if (w === NO_WATER) continue;
      const X = cellX(x), Z = cellZ(y), Y = w / 1000;
      pos.push(X - s, Y, Z - s, X - s, Y, Z + s, X + s, Y, Z - s, X + s, Y, Z - s, X - s, Y, Z + s, X + s, Y, Z + s);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.computeVertexNormals();
    const mesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: '#3e6a72', roughness: 0.15, metalness: 0.1, transparent: true, opacity: 0.88 }));
    mesh.receiveShadow = true;
    return mesh;
  }
}
