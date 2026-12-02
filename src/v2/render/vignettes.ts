// 場景單元的畫面（T4，SPEC 第 6 節）：每個角落的道具與臨時演員；外加夜市的「攤販跑警察」動態戲碼。
// 戲碼內容（誰、站哪、做什麼、行業怎麼換代）在 sim/vignettes.ts；這裡只負責擺道具、把演員交給 People 畫（三級 LOD 共用）。
import * as THREE from 'three';
import { CELL_M } from '../sim/consts.ts';
import { NIGHT_MARKET } from '../sim/layout.ts';
import type { TaipeiMap } from '../sim/mapgen.ts';
import { Face, type Town } from '../sim/town.ts';
import { placeVignettes, sceneAt, type Scene, type Vignette } from '../sim/vignettes.ts';
import type { Static } from '../sim/world.ts';
import { GeoBuilder } from './houseKit.ts';
import { EXTRA_ID, type People, type ToyKind } from './people.ts';
import { heightAt } from './terrain.ts';
import { siteMatrix } from './town.ts';

const SHOW_M = 700;   // 鏡頭離角落多遠以內才擺演員（再遠看不到，省下 People 的工作）

// 道具組：每個鍵一個小型零件組合（區域座標，原點在角落中心，+Z 朝街）
const PROPS: Record<string, (g: GeoBuilder) => void> = {
  ride0: g => { g.box(-2.5, 0.3, 1.2, 1.0, 0.6, 1.6, '#6b3a2a'); g.box(-2.5, 1.5, 1.2, 1.1, 0.06, 1.2, '#3f4a3a'); },
  ride1: g => { g.box(-2.8, 0.25, 2.2, 1.8, 0.8, 4.2, '#202020'); g.box(-2.8, 1.05, 2.0, 1.6, 0.6, 2.2, '#2c3238'); },
  ride2: g => { g.box(-2.8, 0.25, 2.2, 1.9, 1.6, 4.6, '#d8d4c8'); g.box(-2.8, 1.2, 2.2, 1.95, 0.5, 4.0, '#2c3238'); },
  ride3: g => { g.box(-2.8, 0.25, 2.2, 1.8, 0.8, 4.3, '#f2c81e'); g.box(-2.8, 1.05, 2.0, 1.6, 0.6, 2.2, '#2c3238'); },
  ride4: g => { for (let i = 0; i < 4; i++) { g.box(-2.6 + i * 0.8, 0.3, 1.6, 0.45, 0.6, 1.5, '#f2f2f2'); g.box(-2.6 + i * 0.8, 0.95, 1.0, 0.5, 0.2, 0.2, '#3a7a5a'); } },
  grocery: g => { g.box(0, 0, -1.8, 3.6, 1.0, 0.7, '#8a6a48'); for (let i = 0; i < 5; i++) g.box(-1.4 + i * 0.7, 1.0, -1.8, 0.4, 0.35, 0.4, ['#d9534f', '#f0ad4e', '#5bc0de', '#5ab06a', '#e8e8e8'][i]); },
  conv: g => { g.box(0, 0, -1.8, 3.6, 1.0, 0.7, '#e8e8e8'); g.box(0, 2.6, -2.4, 4.2, 0.5, 0.12, '#2a9a5a'); g.box(0, 2.45, -2.38, 4.2, 0.14, 0.12, '#f08a2a'); g.box(-2.4, 0, -2.2, 0.9, 2.0, 0.7, '#b8d8e8'); },
  fun0: g => { g.box(0, 0, -1.8, 3.4, 2.4, 0.8, '#b02a22'); g.box(0, 1.2, -1.38, 2.0, 0.9, 0.05, '#2c2c2c'); g.box(0, 2.4, -1.8, 3.8, 0.4, 1.0, '#d8b048'); },
  fun1: g => { g.box(0, 0, 1.5, 1.0, 0.75, 1.0, '#e8e2d6'); g.box(0, 0.75, 1.5, 0.3, 0.2, 0.3, '#e05a8a'); g.box(0, 2.6, -2.4, 3.6, 0.5, 0.1, '#5bc0de'); },
  fun2: g => { for (const x of [-1.6, 1.6]) g.box(x, 0, -1.5, 0.6, 1.6, 1.4, '#6a4a7a'); g.box(0, 2.6, -2.4, 3.6, 0.5, 0.1, '#7d5ba6'); },
  fun3: g => { for (let i = 0; i < 4; i++) { g.box((i - 1.5) * 1.0, 0, -1.2, 0.8, 0.75, 0.6, '#4a4a4a'); g.box((i - 1.5) * 1.0, 0.75, -1.35, 0.5, 0.4, 0.06, '#5ab0ff'); } },
  fun4: g => { g.box(0, 0, -1.6, 2.8, 1.0, 0.6, '#f2e6d0'); g.box(0, 2.5, -2.3, 3.4, 0.6, 0.12, '#f39c12'); for (let i = 0; i < 3; i++) g.box(-0.8 + i * 0.8, 1.0, -1.6, 0.18, 0.35, 0.18, '#c8a070'); },
  deliver0: g => { g.box(1.2, 0, 2.2, 0.5, 0.35, 0.5, '#a8925f'); g.box(1.2, 0, 0.4, 0.5, 0.35, 0.5, '#a8925f'); g.box(1.2, 0.5, 1.3, 0.05, 0.05, 2.0, '#7a5a3a'); },
  deliver1: g => { g.box(2.2, 0.3, 1.2, 0.08, 0.6, 1.5, '#2d2d2d'); g.box(2.2, 0.8, 0.6, 0.5, 0.4, 0.5, '#a8925f'); },
  deliver2: g => { g.box(2.2, 0.3, 1.2, 0.5, 0.55, 1.6, '#c03030'); },
  deliver3: g => { g.box(3.0, 0.25, 1.6, 2.0, 1.9, 4.8, '#e8e8e8'); g.box(3.0, 1.0, 1.6, 2.02, 0.4, 4.82, '#3a6ab0'); },
  deliver4: g => { g.box(2.2, 0.3, 1.2, 0.5, 0.55, 1.6, '#f2f2f2'); g.box(2.2, 0.9, 0.6, 0.55, 0.55, 0.5, '#f05a8a'); },
  cram: g => { g.box(0, 0.8, -2.4, 3.0, 1.4, 0.08, '#2f4a3a'); for (const z of [-0.4, 0.8]) g.box(0, 0, z - 0.45, 3.2, 0.7, 0.4, '#8a6a48'); },
  bikeRepair: g => { g.box(0.6, 0.3, 1.8, 0.08, 0.6, 1.4, '#2d2d2d'); g.box(-0.6, 0, 1.0, 0.7, 0.15, 0.7, '#202020'); g.box(-1.6, 0, -1.6, 1.2, 1.0, 0.6, '#6a5a4a'); },
  scooterRepair: g => { g.box(0.8, 0.3, 1.6, 0.5, 0.55, 1.6, '#3050a0'); g.box(-1.6, 0, -1.6, 1.2, 1.2, 0.6, '#6a6a6a'); g.box(-0.6, 0, 1.0, 0.7, 0.15, 0.7, '#202020'); },
  barber: g => { g.box(0, 0, 0.6, 0.7, 0.5, 0.7, '#8a2a2a'); g.box(0, 1.2, -0.4, 1.0, 1.2, 0.05, '#c8d8e0'); g.box(1.8, 0, -0.8, 0.25, 2.0, 0.25, '#e8e8e8'); g.box(1.8, 0.6, -0.8, 0.27, 0.3, 0.27, '#d9534f'); g.box(1.8, 1.2, -0.8, 0.27, 0.3, 0.27, '#3a6ab0'); },
  table: g => { g.box(0, 0, 1.6, 1.0, 0.7, 1.0, '#7a5a3a'); g.box(0, 0.7, 1.6, 0.9, 0.04, 0.9, '#2a7a4a'); },
  washtub: g => { g.box(0, -0.1, 2.6, 3.4, 0.2, 1.6, '#4a7a8a'); for (const x of [-0.7, 0.7]) g.box(x, 0, 1.8, 0.6, 0.25, 0.6, '#9a8a6a'); },
  laundromat: g => { for (let i = 0; i < 3; i++) g.box(-1.2 + i * 1.2, 0, -1.6, 0.8, 1.0, 0.7, '#e8e8e8'); },
  busker: g => { g.box(0.8, 0, 1.0, 0.4, 0.4, 0.3, '#2c2c2c'); g.box(-0.5, 0, 1.4, 0.4, 0.1, 0.3, '#8a6a48'); },
  storyteller: g => { g.box(0, 0, 0.6, 0.8, 0.8, 0.5, '#8a6a48'); },
  net: g => { g.box(0, 0, 2.6, 2.6, 0.15, 1.2, '#4a5a4a'); g.box(-2.6, 0, 1.0, 0.8, 0.5, 2.6, '#3a6ab0'); },
  seafood: g => { g.box(0, 0, 0.0, 2.0, 0.9, 0.8, '#d8e8f0'); for (let i = 0; i < 5; i++) g.box(-0.8 + i * 0.4, 0.9, 0, 0.3, 0.1, 0.5, '#c87a6a'); g.box(0, 0, 3, 1.0, 0.7, 1.0, '#e8e2d6'); },
  footbath: g => { g.box(0, -0.2, 2.6, 4.2, 0.4, 1.4, '#8d877c'); g.box(0, 0.05, 2.6, 3.8, 0.1, 1.0, '#7ab8c8'); },
  farm: g => { for (let r = 0; r < 4; r++) g.box(0, -0.05, 1.5 + r * 0.6, 4.6, 0.15, 0.25, '#4f7a2e'); for (let i = 0; i < 8; i++) g.box(-2 + i * 0.55, 0.1, 1.5 + (i % 4) * 0.6, 0.15, 0.25, 0.15, '#f4f4f0'); },
  // [舊代碼備查 2026-12-02] 登山客的路標：hike: g => { g.box(-2, 0, 0, 0.12, 1.8, 0.12, '#7a5a3a'); g.box(-2, 1.5, 0, 0.9, 0.35, 0.05, '#e8e2d6'); },
  // 送牛奶（戰後）：腳踏車後座綁兩個鋁製牛奶桶，地上再放一桶
  milkCart: g => {
    g.box(1.6, 0.3, 1.0, 0.08, 0.6, 1.5, '#2d2d2d');
    for (const z of [0.55, 0.95]) { g.box(1.6, 0.75, z, 0.32, 0.5, 0.32, '#c8ccd0'); g.box(1.6, 1.25, z, 0.2, 0.08, 0.2, '#9aa0a6'); }
    g.box(0.9, 0, 1.6, 0.32, 0.5, 0.32, '#c8ccd0');
  },
  // 牧場鮮奶攤（起飛以後）：木頭攤子、白色保冷箱、一排玻璃瓶、乳牛花色的招牌
  milkStand: g => {
    g.box(0, 0, -0.2, 2.4, 0.9, 0.8, '#8a6a48');
    g.box(-0.7, 0.9, -0.2, 0.8, 0.45, 0.6, '#f2f2f2');
    for (let i = 0; i < 6; i++) g.box(0.1 + i * 0.18, 0.9, -0.2, 0.1, 0.3, 0.1, '#f4f4ec');
    for (const x of [-1.1, 1.1]) g.box(x, 0, -0.55, 0.08, 2.2, 0.08, '#6a4a2a');
    g.box(0, 2.2, -0.55, 2.4, 0.5, 0.06, '#f4f4f0');
    for (const x of [-0.8, -0.1, 0.6]) g.box(x, 2.3, -0.52, 0.35, 0.25, 0.04, '#222222');
  },
  banquet: g => { for (const z of [1.8, 4.2]) g.box(0, 0, z, 1.6, 0.75, 1.6, '#c0302a'); g.box(0, 3.0, 3, 5.0, 0.08, 4.4, '#e8e8e8'); for (const [x, z] of [[-2.4, 0.9], [2.4, 0.9], [-2.4, 5.1], [2.4, 5.1]]) g.box(x, 0, z, 0.08, 3.0, 0.08, '#d0d0d0'); },
};

interface Corner { v: Vignette; x: number; z: number; y: number; dir: number; m: THREE.Matrix4; props: Map<string, THREE.Mesh>; scene: Scene | null }

export class Vignettes {
  group = new THREE.Group();
  corners: Corner[] = [];
  private map: TaipeiMap;
  private mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.75 });
  private geo = new Map<string, THREE.BufferGeometry>();
  private t = 0;

  constructor(st: Static) {
    this.map = st.map;
    const town: Town = st.town;
    const dirs: Record<number, [number, number]> = { [Face.S]: [0, 1], [Face.N]: [0, -1], [Face.E]: [1, 0], [Face.W]: [-1, 0] };
    for (const v of placeVignettes(st)) {
      const s = town.sites[v.site], c = new THREE.Vector3().setFromMatrixPosition(siteMatrix(st.map, s));
      const [dx, dz] = dirs[s.face], depth = (s.face === Face.E || s.face === Face.W ? s.w : s.d) * CELL_M;
      // 角落中心：建築正面再往街上走 2 公尺（騎樓、門口的空地）
      const x = c.x + dx * (depth / 2 + 2), z = c.z + dz * (depth / 2 + 2), dir = Math.atan2(dx, dz);
      const y = heightAt(st.map, x, z);
      this.corners.push({ v, x, z, y, dir, m: new THREE.Matrix4().makeRotationY(dir).setPosition(x, y, z), props: new Map(), scene: null });
    }
  }

  // propMesh：某個角落的某組道具（第一次用到才建，之後切換顯示）。
  private propMesh(c: Corner, key: string): THREE.Mesh | null {
    if (!PROPS[key]) return null;
    let m = c.props.get(key);
    if (!m) {
      let g = this.geo.get(key);
      if (!g) { const b = new GeoBuilder(); PROPS[key](b); g = b.build(); this.geo.set(key, g); }
      m = new THREE.Mesh(g, this.mat);
      m.matrixAutoUpdate = false; m.matrix.copy(c.m); m.castShadow = true; m.receiveShadow = true;
      c.props.set(key, m); this.group.add(m);
    }
    return m;
  }

  // update：依年代與鐘點換戲、擺道具，把演員站位交給 People（臨時演員編號 EXTRA_ID + 角落 × 16 + 第幾個）。
  // built(site) 告訴我們那棟建築現在還在不在（眷村拆成公園後，那裡的角落就收掉）。
  update(people: People, camera: THREE.Camera, era: number, hour: number, dt: number, built: (site: number) => boolean): void {
    this.t += dt;
    for (const c of this.corners) {
      const near = Math.hypot(camera.position.x - c.x, camera.position.z - c.z) < SHOW_M;
      const scene = built(c.v.site) ? sceneAt(c.v, era, hour) : null;
      c.scene = scene;
      for (const [k, m] of c.props) m.visible = !!scene && k === scene.prop;
      if (scene) { const pm = this.propMesh(c, scene.prop); if (pm) pm.visible = true; }
      for (let i = 0; i < 16; i++) people.extras.delete(EXTRA_ID + c.v.id * 16 + i);
      if (!scene || !near) continue;
      const cos = Math.cos(c.dir), sin = Math.sin(c.dir);
      scene.actors.forEach((a, i) => {
        // 區域座標 → 世界座標：+Z 是朝街方向 (sin, cos)，+X 是面向街時的左手邊 (cos, −sin)
        const x = c.x + a.x * cos + a.z * sin, z = c.z - a.x * sin + a.z * cos;
        // 說話的人輪流講（每 3 秒換一個），其他照劇本
        const clip = a.clip === 'talk' && (Math.floor(this.t / 3) + i) % 3 !== 0 ? 'idle' : a.clip;
        people.extras.set(EXTRA_ID + c.v.id * 16 + i, { x, y: heightAt(this.map, x, z), z, heading: c.dir + a.face, clip, speed: 0, model: a.model as ToyKind | undefined });
      });
    }
  }

  // nearest：離某個地面點最近、正在演出的角落（點擊角落用），超過 r 公尺回傳 null。
  nearest(x: number, z: number, r = 12): Corner | null {
    let best: Corner | null = null, bd = r;
    for (const c of this.corners) {
      if (!c.scene) continue;
      const d = Math.hypot(c.x - x, c.z - z);
      if (d < bd) { bd = d; best = c; }
    }
    return best;
  }
}

// ===== 夜市的「攤販跑警察」（SPEC 6.1 的例子）=====
// 警察沿士林大街來回巡邏；巡到哪，那附近的攤販就推著車往反方向跑，警察走過去之後再回來原位擺攤。
export class PoliceChase {
  private t = 0;
  // [舊代碼備查 2026-12-02] 原本寫死 V2.3 座標：x0 = 112、x1 = 160、z = 202 格，攤販在 116 + i × 11 格；改成跟著 layout 的 NIGHT_MARKET
  private x0 = NIGHT_MARKET.x0 * CELL_M; private x1 = NIGHT_MARKET.x1 * CELL_M; private z = (NIGHT_MARKET.y + 0.5) * CELL_M;
  vendors = [0, 1, 2, 3].map(i => { const x = this.x0 + (this.x1 - this.x0) * (0.08 + i * 0.23); return { home: x, x, fleeing: false }; });
  police = 0;

  // update：只在夜市時段演（傍晚 6 點到午夜）。
  update(people: People, map: TaipeiMap, hour: number, dt: number, camNear: boolean): void {
    const id = EXTRA_ID + 9000;
    for (let i = 0; i < 6; i++) people.extras.delete(id + i);
    if (!(hour >= 18 || hour < 0.5) || !camNear) return;
    this.t += dt;
    // 警察：來回一趟 80 秒（畫面時間），每秒約 2.4 公尺
    const span = this.x1 - this.x0, ph = (this.t / 80) % 1, fwd = ph < 0.5;
    this.police = this.x0 + span * (fwd ? ph * 2 : 2 - ph * 2);
    const pz = this.z + 1;
    people.extras.set(id, { x: this.police, y: heightAt(map, this.police, pz), z: pz, heading: fwd ? Math.PI / 2 : -Math.PI / 2, clip: 'walk', speed: 2.4 });
    this.vendors.forEach((v, i) => {
      const d = this.police - v.home;
      v.fleeing = Math.abs(d) < 14;
      // 跑：離開原位到警察的反方向 16 公尺；安全了就走回來
      const target = v.fleeing ? v.home - Math.sign(d || 1) * 16 : v.home;
      const step = (v.fleeing ? 5 : 1.2) * dt, gap = target - v.x;
      v.x += Math.abs(gap) < step ? gap : Math.sign(gap) * step;
      const vz = this.z - 4;   // 攤車在北側攤位旁（V2.3 街寬 5 格時是 −6 公尺）
      const moving = Math.abs(gap) > 0.1;
      people.extras.set(id + 1 + i, { x: v.x, y: heightAt(map, v.x, vz), z: vz, heading: moving ? (gap > 0 ? Math.PI / 2 : -Math.PI / 2) : 0, clip: moving ? (v.fleeing ? 'run' : 'walk') : 'talk', speed: moving ? (v.fleeing ? 5 : 1.2) : 0 });
    });
  }
}
