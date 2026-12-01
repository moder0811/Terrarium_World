import * as THREE from 'three';
import type { Snapshot } from '../sim/snapshot.ts';
import { CELL_SIZE, GRID } from '../sim/types.ts';
import type { ModelLibrary } from './models.ts';
import { mergeStatic } from './props.ts';
import { cellX, cellZ, type Terrain } from './terrain.ts';

// Houses（第 6-2 段）：所有民房、民房建地與公共建築。
// 每間房子依模擬給的「時代樣式 × 第幾種」查模型表；改建時先拆（舊房子變矮、旁邊堆瓦礫），再搭鷹架、依進度長出新牆。
// 效能：任何一間的狀態變了，就把整個村子的零件依材質重新合併（mergeStatic），繪製呼叫數只和材質種類有關（約 20 次），
// 和房子數無關。高速時狀態一直變，所以最多每 0.3 秒重建一次。自學關鍵字：draw call batching、geometry merging。

// 共用材質：同一種材質的零件才能合併成一次繪製，所以材質集中在這裡、全部房子共用。
function makeMats(windows: THREE.MeshStandardMaterial) {
  const m = (color: string, rough = 0.9, extra: THREE.MeshStandardMaterialParameters = {}) => new THREE.MeshStandardMaterial({ color, roughness: rough, ...extra });
  return {
    windows,
    mud: m('#b39468', 1), thatch: m('#9b7b3f', 1, { flatShading: true }), timber: m('#5b3e25', 0.8), plaster: m('#e2d3b0'),
    tile: m('#8e4b32', 0.8), brick: m('#a5553e'), slate: m('#4a4a52', 0.8), white: m('#ecebe6', 0.7), concrete: m('#cfcac0', 0.75),
    glass: m('#9cc3d6', 0.15, { metalness: 0.4 }), solar: m('#22324a', 0.3, { metalness: 0.5 }), metal: m('#b8bcc2', 0.35, { metalness: 0.7 }),
    stone: m('#8d877c', 0.95, { flatShading: true }), scaffold: m('#c9a66b'), red: m('#c0392b', 0.6), cloth: m('#d9a441', 0.9), cloth2: m('#3f7a8c', 0.9),
  };
}
type Mats = ReturnType<typeof makeMats>;

// ===== 小積木：所有模型都用這幾種形狀拼出來，原點在 2×2 地基中央、地面高度 0、門朝 +Z =====
function box(w: number, h: number, d: number, mat: THREE.Material, x = 0, y = 0, z = 0): THREE.Mesh {
  const o = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat); o.position.set(x, y + h / 2, z); return o;
}
// gable：兩面斜屋頂（三角形斷面沿 X 擠出），寬 w、深 d、屋脊高 h，放在高度 y。
function gable(w: number, d: number, h: number, mat: THREE.Material, y: number, x = 0, z = 0): THREE.Mesh {
  const tri = new THREE.Shape([new THREE.Vector2(-d / 2, 0), new THREE.Vector2(d / 2, 0), new THREE.Vector2(0, h)]);
  const g = new THREE.ExtrudeGeometry(tri, { depth: w, bevelEnabled: false });
  g.translate(0, 0, -w / 2); g.rotateY(Math.PI / 2);
  const o = new THREE.Mesh(g, mat); o.position.set(x, y, z); return o;
}
// hip：四坡屋頂（四角錐轉 45 度）
function hip(r: number, h: number, mat: THREE.Material, y: number, sides = 4): THREE.Mesh {
  const o = new THREE.Mesh(new THREE.ConeGeometry(r, h, sides), mat); o.position.y = y + h / 2; if (sides === 4) o.rotation.y = Math.PI / 4; return o;
}
function cyl(r: number, h: number, mat: THREE.Material, y = 0, seg = 14, x = 0, z = 0): THREE.Mesh {
  const o = new THREE.Mesh(new THREE.CylinderGeometry(r, r, h, seg), mat); o.position.set(x, y + h / 2, z); return o;
}
// windowsRow：正面一排窗（晚上會亮，因為用的是共用的窗戶材質）
function windowsRow(g: THREE.Group, m: Mats, n: number, y: number, z: number, span: number, w = 0.13, h = 0.12): void {
  for (let k = 0; k < n; k++) g.add(box(w, h, 0.03, m.windows, n === 1 ? 0 : -span / 2 + (span * k) / (n - 1), y, z));
}
const door = (m: Mats, z: number, mat: THREE.Material = m.timber, w = 0.18, h = 0.32) => box(w, h, 0.04, mat, 0, 0, z);

// 民房模型表：[時代][第幾種]。數量要和模擬的 HOUSE_VARIANTS（[3, 3, 4, 3, 3]）一致。
const HOUSE_MODELS: ((m: Mats) => THREE.Group)[][] = [
  [ // 石器
    m => { const g = new THREE.Group(); g.add(cyl(0.4, 0.42, m.mud, 0, 12), hip(0.56, 0.5, m.thatch, 0.4, 10), door(m, 0.4, m.timber, 0.16, 0.28)); return g; },          // 圓形茅屋
    m => { const g = new THREE.Group(); g.add(box(0.95, 0.55, 0.75, m.mud), gable(1.0, 0.95, 0.5, m.thatch, 0.55), door(m, 0.38)); windowsRow(g, m, 2, 0.3, 0.38, 0.56); return g; }, // 茅草長屋
    m => { const g = new THREE.Group(); g.add(box(0.85, 0.22, 0.8, m.mud), hip(0.7, 0.65, m.thatch, 0.2), door(m, 0.41, m.timber, 0.16, 0.2)); return g; },              // 半地穴屋
  ],
  [ // 農耕
    m => { const g = new THREE.Group(); g.add(box(0.95, 0.6, 0.8, m.plaster), gable(1.02, 0.95, 0.45, m.tile, 0.6), door(m, 0.41)); windowsRow(g, m, 2, 0.36, 0.41, 0.56); g.add(box(0.06, 0.6, 0.06, m.timber, 0.46, 0, 0.38), box(0.06, 0.6, 0.06, m.timber, -0.46, 0, 0.38)); return g; }, // 瓦頂木屋
    m => { const g = new THREE.Group(); g.add(box(0.95, 0.55, 0.5, m.plaster, 0, 0, -0.2), gable(1.0, 0.6, 0.35, m.tile, 0.55, 0, -0.2), door(m, 0.06)); windowsRow(g, m, 2, 0.32, 0.06, 0.6); // 院子：前面圍一道矮牆
      g.add(box(0.95, 0.18, 0.05, m.plaster, 0, 0, 0.45), box(0.05, 0.18, 0.4, m.plaster, 0.45, 0, 0.25), box(0.05, 0.18, 0.4, m.plaster, -0.45, 0, 0.25)); return g; },        // 三合院
    m => { const g = new THREE.Group(); g.add(box(0.8, 1.0, 0.72, m.timber), hip(0.68, 0.4, m.tile, 1.0), door(m, 0.37, m.plaster)); windowsRow(g, m, 2, 0.62, 0.37, 0.4); windowsRow(g, m, 2, 0.28, 0.37, 0.5); return g; }, // 兩層木樓
  ],
  [ // 工業
    m => { const g = new THREE.Group(); g.add(box(0.95, 0.7, 0.8, m.brick), gable(1.0, 0.9, 0.35, m.slate, 0.7), box(0.1, 0.35, 0.1, m.brick, 0.3, 0.85, -0.15), door(m, 0.41)); windowsRow(g, m, 2, 0.4, 0.41, 0.56); return g; }, // 紅磚排屋
    m => { const g = new THREE.Group(); g.add(box(0.85, 1.1, 0.75, m.brick), box(0.9, 0.06, 0.8, m.slate, 0, 1.1), box(0.1, 0.3, 0.1, m.brick, -0.3, 1.16, 0), door(m, 0.38)); windowsRow(g, m, 3, 0.72, 0.38, 0.56); windowsRow(g, m, 2, 0.3, 0.38, 0.56); return g; }, // 兩層磚樓
    m => { const g = new THREE.Group(); g.add(box(0.95, 0.55, 0.8, m.timber)); const roof = box(1.0, 0.04, 0.9, m.metal, 0, 0.6); roof.rotation.x = 0.18; g.add(roof, door(m, 0.41, m.slate)); windowsRow(g, m, 3, 0.32, 0.41, 0.6); return g; }, // 木板工寮
    m => { const g = new THREE.Group(); g.add(box(0.8, 0.65, 0.6, m.brick, 0, 0, -0.1), gable(0.85, 0.7, 0.3, m.slate, 0.65, 0, -0.1), box(0.8, 0.04, 0.3, m.timber, 0, 0.42, 0.33), door(m, 0.21));
      for (const x of [-0.38, 0.38]) g.add(box(0.04, 0.42, 0.04, m.timber, x, 0, 0.46)); windowsRow(g, m, 2, 0.34, 0.21, 0.5); return g; }, // 磚屋加前廊
  ],
  [ // 現代
    m => { const g = new THREE.Group(); g.add(box(0.9, 1.0, 0.8, m.white), box(0.95, 0.06, 0.85, m.concrete, 0, 1.0), door(m, 0.41, m.slate)); windowsRow(g, m, 3, 0.68, 0.41, 0.6, 0.18); windowsRow(g, m, 2, 0.3, 0.41, 0.6, 0.18); return g; }, // 白牆平頂
    m => { const g = new THREE.Group(); g.add(box(0.62, 0.7, 0.8, m.white, -0.16), gable(0.66, 0.85, 0.35, m.slate, 0.7, -0.16), box(0.3, 0.42, 0.75, m.concrete, 0.32), box(0.24, 0.32, 0.03, m.metal, 0.32, 0, 0.38), door(m, 0.41)); windowsRow(g, m, 1, 0.4, 0.41, 0, 0.18); return g; }, // 斜頂洋房加車庫
    m => { const g = new THREE.Group(); g.add(box(0.9, 1.5, 0.8, m.concrete), box(0.95, 0.05, 0.85, m.slate, 0, 1.5), door(m, 0.41, m.glass)); for (let f = 0; f < 3; f++) windowsRow(g, m, 3, 0.3 + f * 0.45, 0.41, 0.6, 0.16); return g; }, // 三層公寓
  ],
  [ // 太空
    m => { const g = new THREE.Group(); const d = new THREE.Mesh(new THREE.SphereGeometry(0.48, 18, 10, 0, Math.PI * 2, 0, Math.PI / 2), m.white); g.add(d, cyl(0.5, 0.06, m.metal, 0, 18), door(m, 0.46, m.glass, 0.2, 0.3)); windowsRow(g, m, 2, 0.22, 0.4, 0.5, 0.14, 0.08); return g; }, // 圓頂屋
    m => { const g = new THREE.Group(); g.add(box(0.9, 0.85, 0.8, m.glass), box(0.95, 0.05, 0.85, m.white, 0, 0.85), box(0.95, 0.05, 0.85, m.white)); const p = box(0.7, 0.03, 0.45, m.solar, 0, 0.95); p.rotation.x = -0.4; g.add(p, door(m, 0.41, m.white)); windowsRow(g, m, 3, 0.45, 0.41, 0.6, 0.2, 0.2); return g; }, // 玻璃屋加太陽能板
    m => { const g = new THREE.Group(); g.add(cyl(0.36, 1.8, m.white, 0, 16), cyl(0.37, 0.12, m.glass, 0.6, 16), cyl(0.37, 0.12, m.glass, 1.2, 16), cyl(0.02, 0.4, m.metal, 1.8, 6), door(m, 0.36, m.glass)); return g; }, // 圓柱高塔
  ],
];

// 公共建築模型：學校、市集、診所
const PUBLIC_MODELS: ((m: Mats) => THREE.Group)[] = [
  m => { const g = new THREE.Group(); g.add(box(0.98, 0.7, 0.8, m.plaster), gable(1.02, 0.9, 0.35, m.tile, 0.7), box(0.22, 0.4, 0.22, m.plaster, 0, 0.95, 0), hip(0.2, 0.25, m.tile, 1.35), door(m, 0.41));
    windowsRow(g, m, 4, 0.38, 0.41, 0.7); g.add(cyl(0.012, 0.7, m.metal, 0, 6, 0.45, 0.45), box(0.18, 0.11, 0.01, m.red, 0.54, 0.56, 0.45)); return g; }, // 學校：鐘樓與旗桿
  m => { const g = new THREE.Group(); const cloth = [m.cloth, m.cloth2, m.red]; // 市集：三個帳篷攤位
    for (let k = 0; k < 3; k++) { const x = -0.32 + k * 0.32; for (const [dx, dz] of [[-0.12, -0.3], [0.12, -0.3], [-0.12, 0.3], [0.12, 0.3]]) g.add(box(0.025, 0.4, 0.025, m.timber, x + dx, 0, dz)); g.add(gable(0.7, 0.3, 0.12, cloth[k], 0.4, x).rotateY(Math.PI / 2), box(0.26, 0.14, 0.5, m.timber, x)); }
    return g; },
  m => { const g = new THREE.Group(); g.add(box(0.95, 0.75, 0.8, m.white), box(1.0, 0.06, 0.85, m.concrete, 0, 0.75), box(0.3, 0.08, 0.02, m.red, 0, 0.55, 0.41), box(0.08, 0.3, 0.02, m.red, 0, 0.44, 0.41), door(m, 0.41, m.glass)); windowsRow(g, m, 2, 0.3, 0.41, 0.6); return g; }, // 診所：紅十字
];

export class Houses {
  group = new THREE.Group();
  private mats: Mats;
  private terrain: Terrain;
  private key = '';
  private lastBuild = 0;

  private lib: ModelLibrary;

  // lib：glTF 模型庫（第 6-4 段）。有對應的模型就用，沒有就用這裡的程式生成模型。
  constructor(terrain: Terrain, windows: THREE.MeshStandardMaterial, lib: ModelLibrary) {
    this.terrain = terrain; this.mats = makeMats(windows); this.lib = lib;
  }

  // invalidate：模型庫有新模型載入時呼叫，下一幀整村重建。
  invalidate(): void { this.key = ''; this.lastBuild = 0; }

  // update：依快照算出整個村子的狀態字串；和上次不同才重建（高速時最多每 0.3 秒一次）。
  // 狀態字串只取「看得出差別」的資訊：樣式、改建進度每 1/8、建地與公共建築的進度每 1/10。
  update(s: Snapshot, now: number): void {
    const key = s.houses.map(h => `${h.style}.${h.variant}.${h.renov < 0 ? '' : Math.floor(h.renov * 8)}`).join(',')
      + '|' + s.lots.map(l => (!l.started || l.built ? '' : Math.floor((l.progress / Math.max(1, l.cost)) * 10))).join(',')
      + '|' + s.publics.map(p => (!p.started ? '' : p.built ? 'b' : Math.floor(p.progress * 10))).join(',');
    if (key === this.key || (this.key !== '' && now - this.lastBuild < 300)) return;
    // （invalidate 把 key 清空，所以模型載入後不受 0.3 秒限制，立刻重建）
    this.key = key; this.lastBuild = now;
    this.rebuild(s);
  }

  private rebuild(s: Snapshot): void {
    // 舊的合併幾何體要釋放 GPU 記憶體（材質是共用的，不釋放）
    this.group.traverse(o => { if ((o as THREE.Mesh).isMesh) (o as THREE.Mesh).geometry.dispose(); });
    this.group.clear();
    const m = this.mats;
    for (const h of s.houses) {
      let g: THREE.Group;
      if (h.renov < 0) g = this.house(h.style, h.variant);
      else if (h.renov < 0.25) { // 拆除中：舊房子一路變矮，旁邊堆起瓦礫
        g = this.house(h.style, h.variant);
        g.scale.y = 1 - (h.renov / 0.25) * 0.75;
        const rubble = new THREE.Group(); rubble.add(this.rubble(h.renov / 0.25)); g = new THREE.Group().add(g, rubble);
      } else g = this.site((h.renov - 0.25) / 0.75);
      this.place(g, h.cell, h.door);
    }
    for (const l of s.lots) if (l.started && !l.built) this.place(this.site(l.progress / Math.max(1, l.cost)), l.cell, l.door);
    for (const p of s.publics) if (p.started) this.place(p.built ? (this.lib.get(`public.${p.type}`) ?? PUBLIC_MODELS[p.type](m)) as THREE.Group : this.site(p.progress), p.cell, p.door);
    mergeStatic(this.group, new Set());
  }

  // house：某時代某一種民房；模型庫有 Blender 模型就用它，否則用程式生成的。
  private house(style: number, variant: number): THREE.Group {
    const ext = this.lib.get(`house.${style}.${variant}`);
    if (ext) return new THREE.Group().add(ext);
    return HOUSE_MODELS[style][variant](this.mats);
  }

  // place：放到 2×2 地基中央，轉向門口（和第 5 階段房子的朝向算法相同）。
  private place(g: THREE.Object3D, cell: number, door: number): void {
    const x = cell % GRID, y = (cell / GRID) | 0;
    g.position.set(cellX(x) + CELL_SIZE / 2, this.terrain.groundY(cell), cellZ(y) + CELL_SIZE / 2);
    g.rotation.y = Math.atan2((door % GRID) - x, ((door / GRID) | 0) - y);
    this.group.add(g);
  }

  // site：施工中：四根鷹架柱、頂上一圈橫桿、依進度長高的牆。
  private site(p: number): THREE.Group {
    const g = new THREE.Group(), m = this.mats;
    for (const [x, z] of [[-0.45, -0.45], [0.45, -0.45], [-0.45, 0.45], [0.45, 0.45]]) g.add(box(0.04, 0.9, 0.04, m.scaffold, x, 0, z));
    g.add(box(0.94, 0.03, 0.04, m.scaffold, 0, 0.86, 0.45), box(0.94, 0.03, 0.04, m.scaffold, 0, 0.86, -0.45), box(0.94, 0.03, 0.04, m.scaffold, 0, 0.45, 0.45));
    g.add(box(0.8, Math.max(0.05, 0.8 * p), 0.7, m.stone));
    return g;
  }

  // rubble：拆下來的瓦礫堆，拆得越多堆得越高。
  private rubble(p: number): THREE.Group {
    const g = new THREE.Group();
    for (let k = 0; k < 6; k++) {
      const s = new THREE.Mesh(new THREE.DodecahedronGeometry(0.06 + (k % 3) * 0.02, 0), this.mats.stone);
      s.position.set(0.32 + (k % 2) * 0.1, 0.04 + Math.floor(k / 2) * 0.05 * p, 0.3 - (k % 3) * 0.08);
      g.add(s);
    }
    return g;
  }
}
