// 天災的演出（T6 第一段：地震）：模擬（sim/disaster.ts）決定哪些房子倒、誰受傷、送去哪裡；這裡把災後的場面演出來。
// 時間軸（遊戲時間，地震發生後）：
//   0–1.5 小時：倒塌的房子冒出煙塵，越飄越高、越散越大
//   0–4 小時：受傷的人坐在瓦礫前（不畫倒地、不畫血，玩具感）
//   0.5–1 小時：救護車沿街開進來、警示燈閃；到了以後兩位救護員蹲在傷者旁
//   4 小時：傷者被送去救護站（模擬把人移走），救護車開走
// 瓦礫、裂縫、鷹架由 town.ts 依建築狀態畫；鏡頭震動與音效由 main.ts 在收到新地震時觸發。
import * as THREE from 'three';
import { CELL_M, TICKS_PER_HOUR } from '../sim/consts.ts';
import { RESCUE_H, type Quake } from '../sim/disaster.ts';
import type { TaipeiMap } from '../sim/mapgen.ts';
import { Face, type Town } from '../sim/town.ts';
import { Act, SNAP_STRIDE } from '../sim/world.ts';
import { GeoBuilder } from './houseKit.ts';
import { EXTRA_ID, type People } from './people.ts';
import { heightAt } from './terrain.ts';
import { siteMatrix } from './town.ts';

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
  private fronts = new Map<number, Front>();
  private ambs: { mesh: THREE.Group; lights: THREE.Mesh[] }[] = [];
  private dust: THREE.InstancedMesh;
  private used = new Set<number>();
  private arrived = new Set<number>();         // 已經播過警笛的地震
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
  }

  // setQuakes：Worker 送來最近幾次地震（有變才送）。
  setQuakes(list: Quake[]): void { this.quakes = list; }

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
          people.extras.set(id, { x: px, y: heightAt(this.map, px, pz), z: pz, heading: Math.atan2(-f.fx, -f.fz), clip: j ? 'talk' : 'idle', speed: 0 });
        }
      }
    }
    this.dust.count = nd;
    this.dust.instanceMatrix.needsUpdate = true;
  }
}
