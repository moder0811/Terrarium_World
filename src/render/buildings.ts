import * as THREE from 'three';
import type { Snapshot } from '../sim/snapshot.ts';
import { CELL_SIZE, GRID } from '../sim/types.ts';
import type { ModelLibrary } from './models.ts';
import { cellX, cellZ, type Terrain } from './terrain.ts';

// 各時代房子的外觀（牆色、屋頂色）：茅草 → 瓦片 → 紅磚 → 白牆灰頂。只換材質顏色，合併好的房子模型不必重建。
export const HOUSE_STYLE: [string, string][] = [
  ['#d8c9a8', '#9b7b3f'], ['#e2d3b0', '#8e4b32'], ['#a5553e', '#4a4a52'], ['#e9e6df', '#5a5f66'], ['#f2f2f0', '#3d4f63'],
];

// Workplaces：工作場所（工具棚、工坊、工廠、研究所、發射台）。
// 狀態只有三種：還沒到時代（不畫）、施工中（鷹架 + 依進度長高的牆）、蓋好（完整模型）。狀態改變時才重建該棟，平常每幀只動煙和燈。
export class Workplaces {
  group = new THREE.Group();
  private slots: { group: THREE.Group; key: string }[] = [];
  private smoke: THREE.Mesh[] = [];
  windows: THREE.MeshStandardMaterial;
  private terrain: Terrain;
  private mats = {
    wood: new THREE.MeshStandardMaterial({ color: '#6b4a2c', roughness: 0.85 }),
    stone: new THREE.MeshStandardMaterial({ color: '#8d877c', roughness: 0.95, flatShading: true }),
    brick: new THREE.MeshStandardMaterial({ color: '#9c4a35', roughness: 0.9 }),
    concrete: new THREE.MeshStandardMaterial({ color: '#d9d6cf', roughness: 0.7 }),
    metal: new THREE.MeshStandardMaterial({ color: '#b8bcc2', roughness: 0.35, metalness: 0.7 }),
    roof: new THREE.MeshStandardMaterial({ color: '#4a4a52', roughness: 0.8 }),
    scaffold: new THREE.MeshStandardMaterial({ color: '#c9a66b', roughness: 0.9 }),
    smoke: new THREE.MeshStandardMaterial({ color: '#9a9a9a', transparent: true, opacity: 0.45, roughness: 1, depthWrite: false }),
    red: new THREE.MeshStandardMaterial({ color: '#c0392b', roughness: 0.6 }),
  };

  // [舊代碼備查 2026-12-01] 6-1 段曾多收一個 makeHouse 參數畫新房；6-2 段起民房全部交給 render/houses.ts。
  // constructor(terrain: Terrain, windows: THREE.MeshStandardMaterial, makeHouse: () => THREE.Group) { ... this.makeHouse = makeHouse; }
  private lib: ModelLibrary;
  // lib：glTF 模型庫（第 6-4 段），有 workplace.編號 的模型就用它
  constructor(terrain: Terrain, windows: THREE.MeshStandardMaterial, lib: ModelLibrary) {
    this.terrain = terrain; this.windows = windows; this.lib = lib;
  }

  // invalidate：模型庫有新模型時，讓每棟建築下一次更新都重建。
  invalidate(): void { this.slots.forEach(s => (s.key = '')); }

  // update：依快照更新每棟建築；key 沒變就不動（施工進度每 10% 才重建一次）。
  update(s: Snapshot): void {
    s.buildings.forEach((b, k) => {
      const started = b.era <= s.era;
      const key = !started ? 'none' : b.built ? 'built' : 'site' + Math.floor((b.progress / Math.max(1, b.cost)) * 10);
      let slot = this.slots[k];
      if (!slot) { slot = this.slots[k] = { group: new THREE.Group(), key: '' }; this.group.add(slot.group); }
      if (slot.key === key) return;
      slot.key = key;
      slot.group.clear();
      if (!started) return;
      const ext = b.built ? this.lib.get(`workplace.${b.type}`) : null;
      const g = ext ? new THREE.Group().add(ext) : b.built ? this.model(b.type) : this.site(b.progress / Math.max(1, b.cost));
      const x = b.cell % GRID, y = (b.cell / GRID) | 0;
      g.position.set(cellX(x) + CELL_SIZE / 2, this.terrain.groundY(b.cell), cellZ(y) + CELL_SIZE / 2);
      const dx = (b.door % GRID) - x, dz = ((b.door / GRID) | 0) - y;
      g.rotation.y = Math.atan2(dx - 0.5, dz - 0.5);
      if (b.built && b.type >= 2) g.scale.setScalar(1.25); // 工廠以後的建築比民房大，往外多出一點點，遠看才分得出來
      g.traverse(o => { if ((o as THREE.Mesh).isMesh) { o.castShadow = true; o.receiveShadow = true; } });
      slot.group.add(g);
    });
    this.smoke = [];
    this.group.traverse(o => { if (o.userData.smoke) this.smoke.push(o as THREE.Mesh); });
  }

  // [舊代碼備查 2026-12-01] updateLots（6-1 段的民房建地與新房）改由 render/houses.ts 的 Houses 一起畫，才能和改建、公共建築共用合併繪製。原本的寫法：
  // // updateLots：民房建地。還沒動工不畫（看起來是空地）；施工中畫鷹架與長高的牆；蓋好換成民房模型。
  // // 蓋好的房子把零件依材質合併（mergeStatic），33 間新房也只多出約百次繪製呼叫。
  // private updateLots(s: Snapshot): void {
  // s.lots.forEach((l, k) => {
  // const key = !l.started ? 'none' : l.built ? 'built' : 'site' + Math.floor((l.progress / Math.max(1, l.cost)) * 10);
  // let slot = this.lotSlots[k];
  // if (!slot) { slot = this.lotSlots[k] = { group: new THREE.Group(), key: '' }; this.group.add(slot.group); }
  // if (slot.key === key) return;
  // slot.key = key;
  // slot.group.clear();
  // if (!l.started) return;
  // const g = l.built ? this.makeHouse() : this.site(l.progress / Math.max(1, l.cost));
  // const x = l.cell % GRID, y = (l.cell / GRID) | 0;
  // g.position.set(cellX(x) + CELL_SIZE / 2, this.terrain.groundY(l.cell), cellZ(y) + CELL_SIZE / 2);
  // g.rotation.y = Math.atan2((l.door % GRID) - x, ((l.door / GRID) | 0) - y); // 和開局房子的朝向算法相同（Village 的 faceDoor）
  // g.traverse(o => { if ((o as THREE.Mesh).isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  // slot.group.add(g);
  // if (l.built) mergeStatic(slot.group, new Set());
  // });
  // }

  // animate：工廠煙囪的煙往上飄、變大、變淡，循環播放。
  animate(time: number): void {
    this.smoke.forEach((m, k) => {
      const t = (time * 0.35 + k * 0.33) % 1;
      m.position.y = m.userData.base + t * 0.9;
      m.scale.setScalar(0.6 + t * 1.4);
      (m.material as THREE.MeshStandardMaterial).opacity = 0.45 * (1 - t);
    });
  }

  private box(w: number, h: number, d: number, mat: THREE.Material, x = 0, y = 0, z = 0): THREE.Mesh {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat); m.position.set(x, y + h / 2, z); return m;
  }

  // site：施工中：四根鷹架柱 + 依進度長高的牆。
  private site(p: number): THREE.Group {
    const g = new THREE.Group(), m = this.mats;
    for (const [x, z] of [[-0.45, -0.45], [0.45, -0.45], [-0.45, 0.45], [0.45, 0.45]]) g.add(this.box(0.04, 0.9, 0.04, m.scaffold, x, 0, z));
    g.add(this.box(0.94, 0.03, 0.94, m.scaffold, 0, 0.88, 0));
    g.add(this.box(0.8, Math.max(0.05, 0.8 * p), 0.8, m.stone));
    return g;
  }

  // model：蓋好的建築外觀，依種類表驅動。
  private model(type: number): THREE.Group {
    const g = new THREE.Group(), m = this.mats;
    const win = (x: number, y: number, z: number) => g.add(this.box(0.14, 0.12, 0.03, this.windows, x, y, z));
    switch (type) {
      case 0: { // 工具棚：單斜屋頂的木棚，旁邊一堆石料
        g.add(this.box(0.04, 0.5, 0.04, m.wood, -0.4, 0, -0.3), this.box(0.04, 0.5, 0.04, m.wood, 0.4, 0, -0.3));
        g.add(this.box(0.04, 0.35, 0.04, m.wood, -0.4, 0, 0.3), this.box(0.04, 0.35, 0.04, m.wood, 0.4, 0, 0.3));
        const roof = this.box(0.95, 0.04, 0.8, m.wood, 0, 0.42, 0); roof.rotation.x = 0.2; g.add(roof);
        for (let k = 0; k < 5; k++) { const s = new THREE.Mesh(new THREE.DodecahedronGeometry(0.08, 0), m.stone); s.position.set(-0.15 + (k % 3) * 0.13, 0.06 + (k > 2 ? 0.1 : 0), 0.05); g.add(s); }
        break;
      }
      case 1: { // 工坊：瓦頂木屋 + 磚砌煙囪
        g.add(this.box(0.9, 0.55, 0.8, m.wood));
        const roof = new THREE.Mesh(new THREE.ConeGeometry(0.72, 0.4, 4), m.red); roof.position.y = 0.75; roof.rotation.y = Math.PI / 4; g.add(roof);
        g.add(this.box(0.12, 0.5, 0.12, m.brick, 0.25, 0.55, -0.2));
        win(0.22, 0.3, 0.41); win(-0.22, 0.3, 0.41);
        break;
      }
      case 2: { // 工廠：紅磚廠房、鋸齒屋頂、高煙囪冒煙
        g.add(this.box(0.98, 0.6, 0.9, m.brick));
        for (let k = 0; k < 3; k++) { const t = this.box(0.3, 0.18, 0.9, m.roof, -0.32 + k * 0.32, 0.6, 0); t.rotation.z = 0.35; g.add(t); }
        const chim = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.09, 1.3, 10), m.brick); chim.position.set(0.38, 0.65, -0.35); g.add(chim);
        for (let k = 0; k < 3; k++) {
          const puff = new THREE.Mesh(new THREE.SphereGeometry(0.1, 8, 6), m.smoke.clone());
          puff.position.set(0.38, 1.35, -0.35); puff.userData = { smoke: true, base: 1.35 }; puff.castShadow = false;
          g.add(puff);
        }
        for (let k = 0; k < 4; k++) win(-0.36 + k * 0.24, 0.3, 0.46);
        break;
      }
      case 3: { // 研究所：白色水泥樓、圓頂天文台
        g.add(this.box(0.9, 0.9, 0.8, m.concrete));
        const dome = new THREE.Mesh(new THREE.SphereGeometry(0.28, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2), m.metal); dome.position.y = 0.9; g.add(dome);
        for (let r = 0; r < 2; r++) for (let k = 0; k < 3; k++) win(-0.26 + k * 0.26, 0.25 + r * 0.32, 0.41);
        break;
      }
      case 4: { // 發射台：水泥台座、鐵塔、火箭
        g.add(this.box(1.0, 0.1, 1.0, m.concrete));
        g.add(this.box(0.1, 1.9, 0.1, m.red, -0.3, 0.1, 0));
        const body = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 1.3, 16), m.concrete); body.position.set(0.05, 0.85, 0); g.add(body);
        const nose = new THREE.Mesh(new THREE.ConeGeometry(0.12, 0.35, 16), m.red); nose.position.set(0.05, 1.67, 0); g.add(nose);
        for (let k = 0; k < 4; k++) { const fin = this.box(0.02, 0.22, 0.14, m.red, 0.05, 0.15, 0); fin.rotation.y = k * Math.PI / 2; fin.position.x += Math.sin(k * Math.PI / 2) * 0.12; fin.position.z += Math.cos(k * Math.PI / 2) * 0.12; g.add(fin); }
        break;
      }
    }
    return g;
  }
}
