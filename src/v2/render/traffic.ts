// 背景車流與捷運高架（T2，SPEC 第 4、7 節）：純畫面，不進模擬、不進存檔（SPEC 第 7 節的「背景車流」）。
// 比喻：電影裡的臨時演員。車子只沿路網亂逛，到路口隨機轉彎，車種與數量依年代換：
// 戰後三輪車、腳踏車、牛車 → 起飛公車、計程車、偉士牌 → 繁華機車潮與轎車 → 捷運年代加上木柵線高架 → 現在的外送機車與共享單車。
// 每種車一個 InstancedMesh（實例化繪製），車子的零件顏色寫在頂點上；騎士用簡單的人形一起合併進車子的幾何。
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { CELL_M, MAP_W } from '../sim/consts.ts';
import { MRT_LINE, MRT_YEAR } from '../sim/layout.ts';
import type { TaipeiMap } from '../sim/mapgen.ts';
import type { RoadGraph } from '../sim/roads.ts';
import { heightAt } from './terrain.ts';

type Kind = 'tricycle' | 'bicycle' | 'oxcart' | 'bus' | 'taxi' | 'car' | 'scooter' | 'delivery';
// 每個年代的車種組成（重複出現的種類比例較高）與總數。地圖是微縮版，數量比 SPEC 第 7 節的 300–600 輛少。
const ERA_MIX: { kinds: Kind[]; count: number }[] = [
  { kinds: ['tricycle', 'bicycle', 'bicycle', 'oxcart'], count: 24 },
  { kinds: ['bus', 'taxi', 'scooter', 'bicycle', 'tricycle'], count: 40 },
  { kinds: ['scooter', 'scooter', 'scooter', 'car', 'car', 'taxi', 'bus'], count: 80 },
  { kinds: ['scooter', 'scooter', 'car', 'car', 'taxi', 'bus'], count: 90 },
  { kinds: ['scooter', 'delivery', 'car', 'car', 'bicycle', 'taxi', 'bus'], count: 100 },
];
// 行駛速度（公尺／秒，畫面時間）
const SPEED: Record<Kind, number> = { tricycle: 3, bicycle: 4, oxcart: 1.2, bus: 8, taxi: 10, car: 10, scooter: 9, delivery: 9 };
const MAX_PER_KIND = 100;

// part：一個方塊零件，整塊塗同一色。
function part(w: number, h: number, d: number, x: number, y: number, z: number, color: string): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d).translate(x, y + h / 2, z).toNonIndexed();
  const c = new THREE.Color(color), n = g.attributes.position.count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
// rider：騎士（坐姿的簡單人形），y 是座椅高度。
const rider = (y: number, z: number, shirt: string) => [part(0.4, 0.6, 0.3, 0, y, z, shirt), part(0.24, 0.24, 0.24, 0, y + 0.62, z, '#c9a27e')];

// 每種車的模型（正面朝 +Z，車長方向沿 Z）。顏色是年代通用的配色，個別車子再用實例顏色微調。
function vehicleGeometry(k: Kind): THREE.BufferGeometry {
  const wheel = (x: number, z: number, r = 0.32) => part(0.1, r * 2, r * 2, x, 0, z, '#222');
  const parts: THREE.BufferGeometry[] = [];
  switch (k) {
    case 'tricycle':   // 三輪車：前面一輪、後面車夫，乘客座有帆布篷
      parts.push(part(1.1, 0.5, 1.0, 0, 0.5, 0.4, '#6b3a2a'), part(1.1, 0.06, 1.1, 0, 1.6, 0.4, '#3f4a3a'), wheel(-0.5, 0.4), wheel(0.5, 0.4), wheel(0, -0.7), ...rider(0.9, -0.6, '#e8e2d2'));
      break;
    case 'bicycle':
      parts.push(part(0.08, 0.5, 1.4, 0, 0.35, 0, '#2d2d2d'), wheel(0, 0.55), wheel(0, -0.55), ...rider(0.9, -0.15, '#d8d2c2'));
      break;
    case 'oxcart':     // 牛車：牛在前、木板車在後
      parts.push(part(0.7, 0.9, 1.8, 0, 0.6, 1.3, '#5a4632'), part(0.4, 0.4, 0.5, 0, 1.1, 2.3, '#4e3d2b'), part(1.4, 0.3, 2.0, 0, 0.6, -0.8, '#8a6a46'), wheel(-0.75, -0.8, 0.5), wheel(0.75, -0.8, 0.5));
      break;
    case 'bus':        // 公車：長車身、一圈車窗帶
      parts.push(part(2.4, 2.4, 10, 0, 0.35, 0, '#d8c26a'), part(2.42, 0.9, 9.4, 0, 1.6, 0, '#2c3238'), wheel(-1.1, 3.4, 0.45), wheel(1.1, 3.4, 0.45), wheel(-1.1, -3.4, 0.45), wheel(1.1, -3.4, 0.45));
      break;
    case 'taxi': case 'car':
      parts.push(part(1.75, 0.75, 4.3, 0, 0.3, 0, '#ffffff'), part(1.55, 0.6, 2.2, 0, 1.05, -0.2, '#2c3238'), wheel(-0.85, 1.4), wheel(0.85, 1.4), wheel(-0.85, -1.4), wheel(0.85, -1.4));
      break;
    case 'scooter':    // 機車：車身 + 騎士 + 安全帽
      parts.push(part(0.5, 0.55, 1.6, 0, 0.3, 0, '#ffffff'), wheel(0, 0.6, 0.25), wheel(0, -0.6, 0.25), ...rider(0.8, -0.2, '#4a5a7a'), part(0.3, 0.26, 0.3, 0, 1.6, -0.2, '#e6e6e6'));
      break;
    case 'delivery':   // 外送機車：後座一個大保溫箱
      parts.push(part(0.5, 0.55, 1.6, 0, 0.3, 0, '#ffffff'), wheel(0, 0.6, 0.25), wheel(0, -0.6, 0.25), ...rider(0.8, -0.1, '#ffffff'), part(0.55, 0.55, 0.5, 0, 0.95, -0.65, '#ffffff'));
      break;
  }
  return mergeGeometries(parts)!;
}
// 每個年代每種車的顏色（實例顏色，乘在頂點色上）
const PAINT: Record<Kind, string[][]> = {
  tricycle: [['#ffffff']], bicycle: [['#ffffff']], oxcart: [['#ffffff']],
  bus: [['#ffffff'], ['#e9e1b0', '#c9d6c8'], ['#ffffff', '#c9e0f0'], ['#ffffff', '#e0e8f0'], ['#ffffff', '#d8f0e0']],
  taxi: [['#202020'], ['#202020'], ['#f2c81e'], ['#f2c81e'], ['#f2c81e']],
  car: [['#202020'], ['#202020', '#7a1f1f'], ['#e8e8e8', '#7a1f1f', '#1f3a7a', '#c0c0c0'], ['#e8e8e8', '#c0c0c0', '#303030', '#7a8a9a'], ['#ffffff', '#c0c0c0', '#303030', '#4a6a8a']],
  scooter: [['#ffffff'], ['#c9e0d0', '#e0d0b0'], ['#e8e8e8', '#c03030', '#3050a0'], ['#e8e8e8', '#303030', '#c0c0c0'], ['#ffffff', '#303030', '#a0c0e0']],
  delivery: [['#f05a8a', '#2fb36b']],
};

interface Car { kind: Kind; edge: number; pos: number; dir: number; color: THREE.Color }

// bakeColors：把 glTF 場景裡每個網格的材質顏色寫成頂點色，套上它在場景裡的位置，合併成一份幾何（只留位置、法線、顏色）。
// 材質名 paint 的車身漆寫成白色（實例顏色決定車身顏色）。自學關鍵字：vertex colors、geometry merging、draw call batching。
function bakeColors(scene: THREE.Object3D): THREE.BufferGeometry {
  scene.updateMatrixWorld(true);
  const parts: THREE.BufferGeometry[] = [];
  scene.traverse(o => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    const mat = m.material as THREE.MeshStandardMaterial;
    const g = m.geometry.clone().applyMatrix4(m.matrixWorld).toNonIndexed();
    for (const name of Object.keys(g.attributes)) if (name !== 'position' && name !== 'normal') g.deleteAttribute(name);
    const c = mat.name === 'paint' ? new THREE.Color('#fff') : mat.color, n = g.attributes.position.count, a = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(a, 3));
    parts.push(g);
  });
  return mergeGeometries(parts)!;
}

export class Traffic {
  group = new THREE.Group();
  private graph: RoadGraph;
  private map: TaipeiMap;
  private meshes = new Map<Kind, THREE.InstancedMesh>();
  private cars: Car[] = [];
  private era = -1;
  private mrt = new THREE.Group();
  private train: THREE.Mesh;
  private mrtLen: number;
  private m4 = new THREE.Matrix4(); private q = new THREE.Quaternion(); private p = new THREE.Vector3(); private s = new THREE.Vector3(1, 1, 1);
  private up = new THREE.Vector3(0, 1, 0);
  private t = 0;

  constructor(map: TaipeiMap, graph: RoadGraph) {
    this.map = map; this.graph = graph;
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6 });
    for (const k of ['tricycle', 'bicycle', 'oxcart', 'bus', 'taxi', 'car', 'scooter', 'delivery'] as Kind[]) {
      const im = new THREE.InstancedMesh(vehicleGeometry(k), mat, MAX_PER_KIND);
      im.count = 0; im.castShadow = true; im.frustumCulled = false;
      for (let i = 0; i < MAX_PER_KIND; i++) im.setColorAt(i, new THREE.Color('#fff'));
      this.meshes.set(k, im); this.group.add(im);
    }
    // 木柵線高架（1996）：沿 MRT_LINE 每 24 公尺一根橋墩，橋面離地 8 公尺；兩節白色車廂來回跑
    const [[ax, ay], [, by]] = MRT_LINE;   // 沿復興路南北向，只用起點的 x
    const x = ax * CELL_M + CELL_M / 2, z0 = ay * CELL_M, z1 = by * CELL_M;
    this.mrtLen = z1 - z0;
    const concrete = new THREE.MeshStandardMaterial({ color: '#b8b4aa', roughness: 0.9 });
    for (let z = z0; z <= z1; z += 24) {
      const g = heightAt(map, x, z);
      const pier = new THREE.Mesh(new THREE.BoxGeometry(1.4, 8, 1.4), concrete);
      pier.position.set(x, g + 4, z); pier.castShadow = true; this.mrt.add(pier);
    }
    const deck = new THREE.Mesh(new THREE.BoxGeometry(6, 1.2, this.mrtLen), concrete);
    deck.position.set(x, heightAt(map, x, (z0 + z1) / 2) + 8.6, (z0 + z1) / 2); deck.castShadow = deck.receiveShadow = true;
    this.mrt.add(deck);
    this.train = new THREE.Mesh(new THREE.BoxGeometry(2.6, 3, 26), new THREE.MeshStandardMaterial({ color: '#f2f0ea', roughness: 0.4 }));
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(2.62, 0.4, 26.02), new THREE.MeshStandardMaterial({ color: '#8a5a3a' }));
    stripe.position.y = -0.4; this.train.add(stripe);
    this.train.castShadow = true;
    this.train.position.set(x, deck.position.y + 2.1, z0 + 20);
    this.mrt.add(this.train);
    this.mrt.visible = false;
    this.group.add(this.mrt);
  }

  // loadModels：把方塊車換成 Blender 玩具車（S6，art/blender/toy_extras.py）。失敗就維持方塊車。
  // 做法：模型的每個零件把材質顏色寫進頂點色、合併成一份幾何，換掉同一個 InstancedMesh 的幾何——
  //   原本「頂點色 × 實例顏色」的上色方式不變。車身漆（材質名 paint）寫成白色，顏色交給每台車的實例顏色（PAINT 表）。
  //   牛車、外送機車沒有新模型，維持方塊。捷運用兩節車廂模型前後接成一列（約 25.6 公尺，和原本的方塊一樣長）。
  async loadModels(base: string): Promise<void> {
    const files: [Kind | 'mrt', string][] = [['tricycle', 'vehicle.pedicab.postwar1.lod0.glb'], ['bicycle', 'vehicle.bicycle.postwar1.lod0.glb'],
      ['bus', 'vehicle.bus.boom1.lod0.glb'], ['taxi', 'vehicle.taxi.boom2.lod0.glb'], ['car', 'vehicle.sedan.boom2.lod0.glb'],
      ['scooter', 'vehicle.scooter.boom2.lod0.glb'], ['mrt', 'vehicle.mrt.mrt1.lod0.glb']];
    try {
      const { GLTFLoader } = await import('three/examples/jsm/loaders/GLTFLoader.js');
      const loader = new GLTFLoader();
      const gl = await Promise.all(files.map(([, f]) => loader.loadAsync(base + f)));
      files.forEach(([kind], i) => {
        const geo = bakeColors(gl[i].scene);
        if (kind === 'mrt') {
          // 兩節車廂前後接（模型原點在車底，所以列車放在橋面上：橋面頂 = 橋面中心 + 0.6）
          const len = new THREE.Box3().setFromBufferAttribute(geo.getAttribute('position') as THREE.BufferAttribute).getSize(new THREE.Vector3()).z;
          const two = mergeGeometries([geo.clone().translate(0, 0, len / 2 + 0.3), geo.clone().translate(0, 0, -len / 2 - 0.3)])!;
          const deckY = this.train.position.y - 2.1;
          this.train.clear();
          this.train.geometry.dispose();
          this.train.geometry = two;
          this.train.material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.45 });
          this.train.position.y = deckY + 0.6;
          return;
        }
        const im = this.meshes.get(kind)!;
        im.geometry.dispose();
        im.geometry = geo;
      });
    } catch (err) { console.warn('[traffic] 玩具車模型載入失敗，維持方塊車', err); }
  }

  // setEra：換年代時重新派車（車種、數量、顏色），並決定捷運高架要不要出現。
  setEra(era: number, year: number): void {
    this.mrt.visible = year >= MRT_YEAR;
    if (era === this.era) return;
    this.era = era;
    const mix = ERA_MIX[era];
    this.cars = [];
    for (let i = 0; i < mix.count; i++) {
      const kind = mix.kinds[i % mix.kinds.length];
      const pal = PAINT[kind][Math.min(era, PAINT[kind].length - 1)];
      this.cars.push({ kind, edge: Math.floor(Math.random() * this.graph.edges.length), pos: 0, dir: Math.random() < 0.5 ? 1 : -1, color: new THREE.Color(pal[i % pal.length]) });
    }
  }

  // update：dt 是畫面經過的秒數，flow 是速度倍率（暫停時 0、快轉時加快但有上限）；show 為 false 時（鏡頭太遠）不畫。
  update(dt: number, flow: number, show: boolean): void {
    this.group.visible = show;
    if (!show) return;
    this.t += dt * flow;
    // 捷運：來回跑，單程約 25 秒（畫面時間），到端點停 3 秒
    const period = 56, ph = this.t % period, run = Math.min(1, Math.max(0, (ph < 28 ? ph : period - ph) - 1.5) / 25);
    this.train.position.z = MRT_LINE[0][1] * CELL_M + 20 + run * (this.mrtLen - 40);
    const counts = new Map<Kind, number>();
    for (const c of this.cars) {
      // 沿路段的格子前進；走到盡頭就在那個節點隨機選下一條路段（不回頭，除非是死巷）
      let e = this.graph.edges[c.edge];
      c.pos += c.dir * SPEED[c.kind] * dt * flow / CELL_M;
      while (c.pos < 0 || c.pos > e.cells.length - 1) {
        const node = c.pos < 0 ? e.a : e.b;
        const opts = this.graph.adj[node].filter(x => x !== c.edge);
        const next = opts.length ? opts[Math.floor(Math.random() * opts.length)] : c.edge;
        const over = c.pos < 0 ? -c.pos : c.pos - (e.cells.length - 1);
        c.edge = next; e = this.graph.edges[next];
        if (e.a === node) { c.dir = 1; c.pos = over; } else { c.dir = -1; c.pos = e.cells.length - 1 - over; }
      }
      // 在兩格中心之間內插位置；靠路的右側行駛（往前方向的右邊 1.2 公尺）
      const i0 = Math.floor(c.pos), i1 = Math.min(e.cells.length - 1, i0 + 1), f = c.pos - i0;
      const a = e.cells[i0], b = e.cells[i1];
      const ax = (a % MAP_W) * CELL_M + 2, az = ((a / MAP_W) | 0) * CELL_M + 2, bx = (b % MAP_W) * CELL_M + 2, bz = ((b / MAP_W) | 0) * CELL_M + 2;
      let dx = (bx - ax) * c.dir, dz = (bz - az) * c.dir;
      if (!dx && !dz) { dx = 0; dz = 1; }
      // 右手邊：面向 (dx, dz) 時，three.js 右手座標系的右方是 (−dz, dx)
      const len = Math.hypot(dx, dz), rx = -dz / len, rz = dx / len;
      const x = ax + (bx - ax) * f + rx * 1.2, z = az + (bz - az) * f + rz * 1.2;
      this.q.setFromAxisAngle(this.up, Math.atan2(dx, dz));
      this.m4.compose(this.p.set(x, heightAt(this.map, x, z), z), this.q, this.s);
      const im = this.meshes.get(c.kind)!, n = counts.get(c.kind) ?? 0;
      if (n >= MAX_PER_KIND) continue;
      im.setMatrixAt(n, this.m4); im.setColorAt(n, c.color);
      counts.set(c.kind, n + 1);
    }
    for (const [k, im] of this.meshes) {
      im.count = counts.get(k) ?? 0;
      im.instanceMatrix.needsUpdate = true;
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
    }
  }
}
