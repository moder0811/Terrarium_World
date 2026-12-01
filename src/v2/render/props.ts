// 路邊小物（T1.5）：電線桿、店門口的攤車。分塊實例化繪製，遠處分塊整組不畫。
// 1945 年版：木電線桿、木頭攤車加帆布棚；T2 起依年代換成水泥電線桿、路燈、機車。
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { hash2 } from '../../sim/rng.ts';
import { CELL_M, CHUNK, CHUNKS_X, Land, MAP_H, MAP_W } from '../sim/consts.ts';
import type { TaipeiMap } from '../sim/mapgen.ts';
import { Use, type Town } from '../sim/town.ts';
import { cellX, cellZ } from './terrain.ts';
import { siteMatrix } from './town.ts';

const HIDE_M = 1200;   // 超過這個距離的分塊不畫小物

// colored：把幾何體整個塗成同一個頂點色（合併多個零件時各自保留顏色）。
function colored(g: THREE.BufferGeometry, color: string): THREE.BufferGeometry {
  const c = new THREE.Color(color), n = g.attributes.position.count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g.index ? g.toNonIndexed() : g;
}

// poleGeometry：木電線桿，高 7.5 公尺，頂上一根橫擔和兩個礙子（白色絕緣瓷）。
function poleGeometry(): THREE.BufferGeometry {
  return mergeGeometries([
    colored(new THREE.CylinderGeometry(0.11, 0.15, 7.5, 6).translate(0, 3.75, 0), '#5a4636'),
    colored(new THREE.BoxGeometry(1.6, 0.12, 0.12).translate(0, 6.9, 0), '#4b3a2c'),
    colored(new THREE.CylinderGeometry(0.06, 0.06, 0.2, 5).translate(-0.6, 7.06, 0), '#e8e4dc'),
    colored(new THREE.CylinderGeometry(0.06, 0.06, 0.2, 5).translate(0.6, 7.06, 0), '#e8e4dc'),
  ])!;
}

// stallGeometry：木頭攤車（車台、兩個輪子、四根棚柱、帆布棚），正面朝 +Z。
function stallGeometry(): THREE.BufferGeometry {
  const parts = [
    colored(new THREE.BoxGeometry(1.8, 0.8, 0.9).translate(0, 0.75, 0), '#8a6a48'),
    colored(new THREE.CylinderGeometry(0.32, 0.32, 0.08, 10).rotateX(Math.PI / 2).rotateY(Math.PI / 2).translate(-0.95, 0.32, 0), '#3f342b'),
    colored(new THREE.CylinderGeometry(0.32, 0.32, 0.08, 10).rotateX(Math.PI / 2).rotateY(Math.PI / 2).translate(0.95, 0.32, 0), '#3f342b'),
    colored(new THREE.BoxGeometry(2.2, 0.05, 1.4).rotateX(-0.12).translate(0, 2.1, 0.05), '#c9b48a'),
  ];
  for (const [x, z] of [[-0.85, -0.4], [0.85, -0.4], [-0.85, 0.4], [0.85, 0.4]]) parts.push(colored(new THREE.BoxGeometry(0.06, 1.0, 0.06).translate(x, 1.65, z), '#5a4636'));
  return mergeGeometries(parts)!;
}

export class Props {
  group = new THREE.Group();
  private sets: { center: THREE.Vector3; meshes: THREE.Object3D[] }[] = [];

  constructor(map: TaipeiMap, town: Town) {
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85 });
    const pole = poleGeometry(), stall = stallGeometry();
    const n = CHUNKS_X * (MAP_H / CHUNK);
    const poles: THREE.Matrix4[][] = Array.from({ length: n }, () => []), stalls: THREE.Matrix4[][] = Array.from({ length: n }, () => []);
    const chunkOf = (x: number, y: number) => ((y / CHUNK) | 0) * CHUNKS_X + ((x / CHUNK) | 0);

    // 電線桿：在道路邊緣（旁邊就是非道路、非水的格子）每隔一段立一根，往路外側偏 1.5 公尺
    const D4 = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    for (let y = 1; y < MAP_H - 1; y++) for (let x = 1; x < MAP_W - 1; x++) {
      const i = y * MAP_W + x;
      if (map.land[i] !== Land.Road || map.district[i] < 0 && map.h[i] > 60000) continue;
      if (hash2(x, y, 41) % 100 >= 9) continue;   // 約每 11 格路邊一根
      const side = D4.find(([dx, dy]) => { const l = map.land[i + dx + dy * MAP_W]; return l !== Land.Road && l !== Land.River && l !== Land.Sea; });
      if (!side) continue;
      const wx = cellX(x) + side[0] * 1.5, wz = cellZ(y) + side[1] * 1.5;
      poles[chunkOf(x, y)].push(new THREE.Matrix4().makeRotationY(side[0] ? 0 : Math.PI / 2).setPosition(wx, map.h[i] / 1000 - 0.2, wz));
    }
    // 攤車：店家正門口一半有攤車（騎樓前、靠路邊）
    for (const s of town.sites) {
      if (s.use !== Use.Shop || hash2(s.x, s.y, 43) % 2) continue;
      const depth = (s.face === 2 || s.face === 3 ? s.w : s.d) * CELL_M;
      const m = siteMatrix(map, s).multiply(new THREE.Matrix4().makeTranslation((hash2(s.x, s.y, 44) % 3 - 1) * 1.2, 0, depth / 2 + 1.3));
      stalls[chunkOf(s.x, s.y)].push(m);
    }

    for (let c = 0; c < n; c++) {
      const cx = c % CHUNKS_X, cy = (c / CHUNKS_X) | 0, meshes: THREE.Object3D[] = [];
      for (const [geo, list] of [[pole, poles[c]], [stall, stalls[c]]] as const) {
        if (!list.length) continue;
        const im = new THREE.InstancedMesh(geo, mat, list.length);
        list.forEach((m, k) => im.setMatrixAt(k, m));
        im.castShadow = true; im.computeBoundingSphere();
        meshes.push(im); this.group.add(im);
      }
      this.sets.push({ center: new THREE.Vector3((cx + 0.5) * CHUNK * CELL_M, 0, (cy + 0.5) * CHUNK * CELL_M), meshes });
    }
  }

  // update：遠處分塊的小物不畫（太小看不到，省 draw call）。
  update(camera: THREE.Camera): void {
    for (const s of this.sets) { const v = s.center.distanceTo(camera.position) < HIDE_M; for (const m of s.meshes) m.visible = v; }
  }
}
