// 天災的演出（T6 第一段：地震）：模擬（sim/disaster.ts）決定哪些房子倒、誰受傷、送去哪裡；這裡把災後的場面演出來。
// 時間軸（遊戲時間，地震發生後）：
//   0–1.5 小時：倒塌的房子冒出煙塵，越飄越高、越散越大
//   0–4 小時：受傷的人坐在瓦礫前（不畫倒地、不畫血，玩具感）
//   0.5–1 小時：救護車沿街開進來、警示燈閃；到了以後兩位救護員蹲在傷者旁
//   4 小時：傷者被送去救護站（模擬把人移走），救護車開走
// 連鎖災害（2026-12-02）：
//   起火：倒塌的房子冒火、黑煙往上竄；0.6 小時消防車到場，火勢漸小，FIRE_H 小時撲滅
//   瓦礫擋路：門口的馬路堆著碎磚、擺三角錐；1 小時後工程車到場，CLEAR_H 小時清完
//   停電：停電範圍內晚上不亮窗光（nightLights.ts）
// 瓦礫、裂縫、鷹架由 town.ts 依建築狀態畫；鏡頭震動與音效由 main.ts 在收到新地震時觸發。
import * as THREE from 'three';
import { CELL_M, TICKS_PER_HOUR } from '../sim/consts.ts';
import { RESCUE_H, type Quake } from '../sim/disaster.ts';
import type { TaipeiMap } from '../sim/mapgen.ts';
import { Face, type Town } from '../sim/town.ts';
import { Act, SNAP_STRIDE } from '../sim/world.ts';
import { GeoBuilder } from './houseKit.ts';
import { EXTRA_ID, type People } from './people.ts';
import { NightLights } from './nightLights.ts';
import { heightAt } from './terrain.ts';
import { siteMatrix } from './town.ts';

// glow：柔邊圓點貼圖（窗光用），canvas 畫徑向漸層。
function glow(): THREE.Texture {
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const ctx = c.getContext('2d')!, gr = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.35, 'rgba(255,255,255,0.5)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = gr; ctx.fillRect(0, 0, 64, 64);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
const MAX_TRUCK = 3;               // 一次地震最多幾台消防車
const FIRE_TRUCK_H = 0.6;          // 消防車幾小時後到場

const H = TICKS_PER_HOUR;
const ID0 = EXTRA_ID + 40000;      // 救護員（臨時演員）的編號起點
const MAX_AMB = 3;                  // 一次地震最多幾台救護車（挑傷者最多的倒塌房子）
const DUST_H = 1.5;                 // 煙塵持續幾個遊戲小時

interface Front { x: number; z: number; fx: number; fz: number; sx: number; sz: number }   // 房子正面門口、朝街方向、沿街方向

export class DisasterView {
  group = new THREE.Group();
  onArrive: (() => void) | null = null;        // 救護車到場時（main.ts 播警笛）
  private map: TaipeiMap; private town: Town;
  private quakes: Quake[] = [];

  // outageAt：某個世界座標（公尺）此刻是不是在停電範圍裡，回傳 0..1（S7：停電夜的星空）。
  // 停電範圍越大（規模越大）越接近 1：半徑 40 格以上算 1。不在任何停電範圍裡回傳 0。
  outageAt(tick: number, x: number, z: number): number {
    let best = 0;
    for (const q of this.quakes) {
      if (!q.outR || tick < q.tick || tick >= q.outUntil) continue;
      const dx = x / CELL_M - q.x, dz = z / CELL_M - q.y;
      if (dx * dx + dz * dz < q.outR * q.outR) best = Math.max(best, Math.min(1, q.outR / 40));
    }
    return best;
  }
  private fronts = new Map<number, Front>();
  private ambs: { mesh: THREE.Group; lights: THREE.Mesh[] }[] = [];
  private dust: THREE.InstancedMesh;
  private used = new Set<number>();
  private arrived = new Set<number>();         // 已經播過警笛的地震
  private trucks: { mesh: THREE.Group; lights: THREE.Mesh[] }[] = [];
  private flames: THREE.InstancedMesh;          // 火焰（每處 4 個錐體）
  private smoke: THREE.InstancedMesh;           // 黑煙（每處 6 團）
  private roads = new Map<number, THREE.Group>();   // 每次地震的擋路瓦礫與工程車（第一次用到才建）
  private roadMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9 });
  lights: NightLights;
  lit: (site: number) => boolean = () => true;  // 這棟房子還在不在（倒塌、還沒蓋的不亮燈）；stage 設定
  private m4 = new THREE.Matrix4(); private q = new THREE.Quaternion(); private v = new THREE.Vector3(); private s = new THREE.Vector3();

  constructor(map: TaipeiMap, town: Town) {
    this.map = map; this.town = town;
    // 救護車：白色車身、紅色腰線、駕駛艙、車頂一紅一藍兩顆警示燈（燈另外做成網格，才能輪流閃）
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.5 });
    for (let i = 0; i < MAX_AMB; i++) {
      const b = new GeoBuilder();
      b.box(0, 0.35, 0, 2.0, 1.9, 4.8, '#f4f4f0'); b.box(0, 1.0, 0, 2.02, 0.25, 4.82, '#c8281e');
      b.box(0, 0.35, 2.55, 1.9, 1.3, 0.4, '#f4f4f0'); b.box(0, 1.15, 2.6, 1.7, 0.45, 0.3, '#2c3238');
      for (const [x, z] of [[-0.9, 1.6], [0.9, 1.6], [-0.9, -1.6], [0.9, -1.6]]) b.box(x, 0, z, 0.3, 0.6, 0.7, '#1e1e1e');
      const body = new THREE.Mesh(b.build(), mat); body.castShadow = true;
      const red = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.22, 0.35), new THREE.MeshBasicMaterial({ color: '#ff2a1a' }));
      const blue = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.22, 0.35), new THREE.MeshBasicMaterial({ color: '#2a6aff' }));
      red.position.set(-0.4, 2.4, 1.2); blue.position.set(0.4, 2.4, 1.2);
      const g = new THREE.Group(); g.add(body, red, blue); g.visible = false;
      this.group.add(g); this.ambs.push({ mesh: g, lights: [red, blue] });
    }
    // 煙塵：每棟倒塌的房子 3 團，半透明、不寫深度（不會擋住後面的東西），一次 draw call 畫完
    const dmat = new THREE.MeshStandardMaterial({ color: '#b8a68c', transparent: true, opacity: 0.45, depthWrite: false, roughness: 1 });
    this.dust = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 1), dmat, 90);
    this.dust.count = 0; this.dust.frustumCulled = false;
    this.group.add(this.dust);
    // 消防車：紅色車身、白色腰線、車頂銀色雲梯、兩顆紅色警示燈
    for (let i = 0; i < MAX_TRUCK; i++) {
      const b = new GeoBuilder();
      b.box(0, 0.35, 0, 2.2, 1.9, 6.2, '#c8281e'); b.box(0, 1.0, 0, 2.22, 0.2, 6.22, '#f4f4f0');
      b.box(0, 0.35, 3.2, 2.1, 1.5, 0.5, '#c8281e'); b.box(0, 1.25, 3.3, 1.9, 0.5, 0.3, '#2c3238');
      b.box(0, 2.25, -0.5, 0.8, 0.25, 5.2, '#c0c4c8');
      for (const [x, z] of [[-1, 2.2], [1, 2.2], [-1, -2.2], [1, -2.2]]) b.box(x, 0, z, 0.3, 0.65, 0.75, '#1e1e1e');
      const body = new THREE.Mesh(b.build(), mat); body.castShadow = true;
      const l1 = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.22, 0.35), new THREE.MeshBasicMaterial({ color: '#ff2a1a' }));
      const l2 = l1.clone(); l1.position.set(-0.5, 2.35, 2.9); l2.position.set(0.5, 2.35, 2.9);
      const g = new THREE.Group(); g.add(body, l1, l2); g.visible = false;
      this.group.add(g); this.trucks.push({ mesh: g, lights: [l1, l2] });
    }
    // 火焰：亮橘色、不受光照（MeshBasicMaterial），每幀依時間縮放閃動；黑煙半透明往上竄
    this.flames = new THREE.InstancedMesh(new THREE.ConeGeometry(1, 2.6, 6), new THREE.MeshBasicMaterial({ color: '#ff7a1a', transparent: true, opacity: 0.85, depthWrite: false }), 24);
    this.smoke = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 1), new THREE.MeshStandardMaterial({ color: '#3a3836', transparent: true, opacity: 0.5, depthWrite: false, roughness: 1 }), 36);
    for (const m of [this.flames, this.smoke]) { m.count = 0; m.frustumCulled = false; this.group.add(m); }
    this.lights = new NightLights(map, town, glow());
    this.group.add(this.lights.points);
  }

  // setQuakes：Worker 送來最近幾次地震（有變才送）。
  setQuakes(list: Quake[]): void {
    this.quakes = list;
    const ids = new Set(list.map(q => q.id));
    for (const [id, g] of this.roads) if (!ids.has(id)) { this.group.remove(g); g.traverse(o => (o as THREE.Mesh).geometry?.dispose()); this.roads.delete(id); }
  }

  // front：房子正面門口往街上 2 公尺的位置與方向（傷者坐的地方、救護車停的地方都從這裡算）。
  private front(site: number): Front {
    let f = this.fronts.get(site);
    if (f) return f;
    const s = this.town.sites[site];
    const c = new THREE.Vector3().setFromMatrixPosition(siteMatrix(this.map, s));
    const dirs: Record<number, [number, number]> = { [Face.S]: [0, 1], [Face.N]: [0, -1], [Face.E]: [1, 0], [Face.W]: [-1, 0] };
    const [fx, fz] = dirs[s.face], depth = (s.face === Face.E || s.face === Face.W ? s.w : s.d) * CELL_M;
    f = { x: c.x + fx * (depth / 2 + 2), z: c.z + fz * (depth / 2 + 2), fx, fz, sx: fz, sz: -fx };
    this.fronts.set(site, f);
    return f;
  }

  // update：tick 是內插後的模擬時間；cur 是最新快照（誰還坐在瓦礫前）；now 是畫面毫秒（警示燈閃爍用）。
  update(people: People, cur: Int32Array, tick: number, now: number): void {
    for (const id of this.used) people.extras.delete(id);
    this.used.clear();
    for (const a of this.ambs) a.mesh.visible = false;
    let nd = 0, na = 0, ne = 0;
    for (const q of this.quakes) {
      const age = tick - q.tick;
      if (age < 0 || age > (RESCUE_H + 1) * H) continue;
      // 煙塵：越飄越高、越來越大，1.5 小時後散掉
      if (age < DUST_H * H) {
        const k = age / (DUST_H * H);
        for (const site of q.collapsed.slice(0, 30)) {
          const f = this.front(site), c = new THREE.Vector3().setFromMatrixPosition(siteMatrix(this.map, this.town.sites[site]));
          for (let j = 0; j < 3 && nd < 90; j++) {
            const r = (2 + k * 7) * (1 - k * 0.35) * (0.8 + j * 0.2);
            this.m4.compose(this.v.set(c.x + (j - 1) * 2 + f.sx * k * 4, c.y + 1 + k * 10 + j * 1.5, c.z + (j - 1) * 1.5 + f.sz * k * 4), this.q.identity(), this.s.set(r, r * 0.8, r));
            this.dust.setMatrixAt(nd++, this.m4);
          }
        }
      }
      // 傷者：還坐在瓦礫前的人（快照裡是受傷、在戶外），沿房子正面排成一排
      const bySite = new Map<number, number[]>();
      for (const k of q.hurt) {
        const o = k * SNAP_STRIDE;
        if (cur[o + 2] !== Act.Hurt || cur[o + 3] !== 0) continue;
        const site = cur[o + 4];
        if (!bySite.has(site)) bySite.set(site, []);
        bySite.get(site)!.push(k);
      }
      for (const [site, list] of bySite) {
        const f = this.front(site);
        list.forEach((k, i) => {
          const along = (i - (list.length - 1) / 2) * 1.3, x = f.x + f.sx * along, z = f.z + f.sz * along;
          people.overrides.set(k, { x, y: heightAt(this.map, x, z), z, heading: Math.atan2(f.fx, f.fz), clip: 'sit', speed: 0 });
        });
      }
      // 救護車：挑傷者最多的幾棟，0.5 小時從 40 公尺外開進來，1 小時到場，4 小時載走傷者後離開
      const t0 = 0.5 * H, t1 = 1 * H, t2 = RESCUE_H * H, t3 = (RESCUE_H + 0.5) * H;
      if (age >= t1 && !this.arrived.has(q.id)) { this.arrived.add(q.id); if (age < t1 + H) this.onArrive?.(); }
      const spots = [...bySite.entries()].sort((a, b) => b[1].length - a[1].length || a[0] - b[0]).slice(0, MAX_AMB);
      if (age > t2) spots.length = 0;   // 傷者被載走了：快照裡已經沒有人坐在瓦礫前，救護車跟著離開
      for (const [site, list] of spots) {
        if (na >= MAX_AMB || age < t0) break;
        const f = this.front(site), A = this.ambs[na++];
        const drive = age < t1 ? 1 - (age - t0) / (t1 - t0) : age > t2 ? Math.min(1, (age - t2) / (t3 - t2)) : 0;
        const x = f.x + f.fx * 3 + f.sx * (4 + drive * 40), z = f.z + f.fz * 3 + f.sz * (4 + drive * 40);
        A.mesh.position.set(x, heightAt(this.map, x, z), z);
        A.mesh.rotation.y = Math.atan2(-f.sx, -f.sz);
        A.mesh.visible = true;
        const blink = Math.floor(now / 250) % 2;
        A.lights[0].visible = blink === 0; A.lights[1].visible = blink === 1;
        // 救護員：到場後兩位，蹲在第一位傷者旁邊（用坐姿代替蹲）
        if (drive === 0) for (let j = 0; j < 2; j++) {
          const along = (-(list.length - 1) / 2) * 1.3 + (j ? 0.9 : -0.9), px = f.x + f.sx * along + f.fx * 1.1, pz = f.z + f.sz * along + f.fz * 1.1;
          const id = ID0 + ne++; this.used.add(id);
          // S6：救護員穿救護員制服；其中一位蹲在傷者旁（原本用坐姿代替蹲）
          people.extras.set(id, { x: px, y: heightAt(this.map, px, pz), z: pz, heading: Math.atan2(-f.fx, -f.fz), clip: j ? 'talk' : 'squat', speed: 0, model: 'medic' });
        }
      }
    }
    this.dust.count = nd;
    this.dust.instanceMatrix.needsUpdate = true;
    this.chain(people, tick, now, ne);
    const hour = ((tick % (24 * H)) + 24 * H) % (24 * H) / H;
    this.lights.update(hour, tick, this.quakes, this.lit);
  }

  // chain：連鎖災害的演出（起火、消防車、擋路瓦礫、工程車）。ne 是救護員已經用掉幾個臨時演員編號。
  private chain(people: People, tick: number, now: number, ne: number): void {
    for (const t of this.trucks) t.mesh.visible = false;
    let nf = 0, ns = 0, nt = 0;
    for (const q of this.quakes) {
      const age = tick - q.tick;
      if (age < 0) continue;
      // 起火：到場前火最大，消防車到了以後線性變小，撲滅後再冒半小時白煙
      if (q.fires?.length && tick < q.fireUntil + 0.5 * H) {
        const t0 = FIRE_TRUCK_H * H, end = q.fireUntil - q.tick;
        const power = age < t0 ? Math.min(1, age / (0.15 * H) + 0.3) : Math.max(0, 1 - (age - t0) / (end - t0));
        for (const site of q.fires) {
          const c = new THREE.Vector3().setFromMatrixPosition(siteMatrix(this.map, this.town.sites[site])), f = this.front(site);
          for (let j = 0; j < 4 && power > 0 && nf < 24; j++) {
            const fl = power * (0.8 + 0.35 * Math.sin(now / 90 + j * 1.7 + site)), ox = (j % 2 - 0.5) * 3, oz = ((j >> 1) - 0.5) * 3;
            this.m4.compose(this.v.set(c.x + ox, c.y + 1.2 * fl + 0.3, c.z + oz), this.q.identity(), this.s.set(fl * 1.3, fl * 1.6, fl * 1.3));
            this.flames.setMatrixAt(nf++, this.m4);
          }
          for (let j = 0; j < 6 && ns < 36; j++) {
            const ph = ((now / 4000) + j / 6 + site * 0.13) % 1, r = (1.2 + ph * 3) * Math.max(0.35, power);
            this.m4.compose(this.v.set(c.x + f.sx * ph * 5, c.y + 3 + ph * 22, c.z + f.sz * ph * 5), this.q.identity(), this.s.set(r, r, r));
            this.smoke.setMatrixAt(ns++, this.m4);
          }
          // 消防車：0.4 小時從 40 公尺外開進來，0.6 小時到場，撲滅後半小時開走；兩位消防員站在車旁面向火場
          if (nt < MAX_TRUCK && age >= 0.4 * H) {
            const drive = age < t0 ? 1 - (age - 0.4 * H) / (t0 - 0.4 * H) : age > end ? Math.min(1, (age - end) / (0.5 * H)) : 0;
            const x = f.x + f.fx * 4 + f.sx * (-6 - drive * 40), z = f.z + f.fz * 4 + f.sz * (-6 - drive * 40);
            const T = this.trucks[nt++];
            T.mesh.position.set(x, heightAt(this.map, x, z), z);
            T.mesh.rotation.y = Math.atan2(f.sx, f.sz);
            T.mesh.visible = true;
            const blink = Math.floor(now / 300) % 2; T.lights[0].visible = blink === 0; T.lights[1].visible = blink === 1;
            if (drive === 0 && age < end) for (let j = 0; j < 2; j++) {
              const px = f.x + f.fx * 1.5 + f.sx * (j ? 1.2 : -1.2), pz = f.z + f.fz * 1.5 + f.sz * (j ? 1.2 : -1.2);
              const id = ID0 + ne++; this.used.add(id);
              people.extras.set(id, { x: px, y: heightAt(this.map, px, pz), z: pz, heading: Math.atan2(-f.fx, -f.fz), clip: 'idle', speed: 0, model: 'fire' });   // S6：消防員制服
            }
          }
        }
      }
      // 擋路瓦礫：碎磚堆在門口的馬路上、前後各一個三角錐；1 小時後工程車停在旁邊，清完就收掉
      const g = this.roadsOf(q);
      if (g) {
        g.visible = tick < q.clearUntil;
        const truck = g.getObjectByName('loader');
        if (truck) truck.visible = age > H && tick < q.clearUntil;
      }
    }
    this.flames.count = nf; this.flames.instanceMatrix.needsUpdate = true;
    this.smoke.count = ns; this.smoke.instanceMatrix.needsUpdate = true;
  }

  // roadsOf：某次地震的擋路瓦礫（第一次用到才建成一個網格；沒有擋路就回傳 null）。
  private roadsOf(q: Quake): THREE.Group | null {
    if (!q.blocked?.length) return null;
    let g = this.roads.get(q.id);
    if (g) return g;
    const b = new GeoBuilder(), lb = new GeoBuilder();
    let seed = q.id * 9301 + 49297;
    const rnd = () => { seed = (seed * 9301 + 49297) % 233280; return seed / 233280; };   // 畫面用的小亂數，同一次地震每次建出來都一樣
    q.blocked.forEach((site, n) => {
      const f = this.front(site), y = heightAt(this.map, f.x, f.z);
      for (let k = 0; k < 14; k++) {
        const out = 1 + rnd() * 5, along = (rnd() - 0.5) * 6, s = 0.4 + rnd() * 0.9;
        const x = f.x + f.fx * out + f.sx * along, z = f.z + f.fz * out + f.sz * along;
        b.box(x, y, z, s * 1.4, s * 0.6, s, rnd() < 0.5 ? '#9a8a78' : '#7a6a5a');
      }
      for (const along of [-4.5, 4.5]) {
        const x = f.x + f.fx * 3 + f.sx * along, z = f.z + f.fz * 3 + f.sz * along;
        b.box(x, y, z, 0.4, 0.7, 0.4, '#f06a2a'); b.box(x, y + 0.35, z, 0.42, 0.12, 0.42, '#f4f4f0');
      }
      if (n < 2) {   // 工程車（黃色小山貓）：只停在前兩處
        const x = f.x + f.fx * 4 + f.sx * 7, z = f.z + f.fz * 4 + f.sz * 7;
        lb.box(x, y + 0.3, z, 1.8, 1.2, 2.6, '#e8b020'); lb.box(x, y + 1.5, z - 0.3, 1.4, 1.0, 1.2, '#2c3238');
        lb.box(x, y + 0.1, z + 1.8, 2.0, 0.5, 0.6, '#c09018');
      }
    });
    g = new THREE.Group();
    const m = new THREE.Mesh(b.build(), this.roadMat); m.castShadow = true; m.receiveShadow = true; g.add(m);
    const loader = new THREE.Mesh(lb.build(), this.roadMat); loader.name = 'loader'; loader.castShadow = true; g.add(loader);
    this.roads.set(q.id, g); this.group.add(g);
    return g;
  }
}
