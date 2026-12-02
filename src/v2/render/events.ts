// 街頭事件的演出（T5，SPEC 第 8 節）：模擬（sim/events.ts）決定誰、在哪、什麼事、結局好壞；這裡把它演出來。
// 主角是有名有姓的居民：他們走到現場後，站位由這裡接手（people.overrides）；
// 圍觀的人、警察、兄弟、陣頭、狗仔、飆車族是臨時演員（people.extras），道具（擦撞的車、三角錐、旗子）跟著事件生滅。
// 進度 p 是事件從開始到結束的比例（0..1），每種事件照 p 排戲：例如扒手 0.15 開跑、0.55 被攔下或逃掉、0.6 警察到場。
import * as THREE from 'three';
import { CELL_M } from '../sim/consts.ts';
import { ALL_TYPES, type StreetEvent } from '../sim/events.ts';
import { LANDMARKS, NIGHT_MARKET } from '../sim/layout.ts';
import type { TaipeiMap } from '../sim/mapgen.ts';
import { Face, type Town } from '../sim/town.ts';
import { Act, SNAP_STRIDE } from '../sim/world.ts';
import { GeoBuilder } from './houseKit.ts';
import { EXTRA_ID, type People, type Pose, type ToyKind } from './people.ts';
import { heightAt } from './terrain.ts';
import { siteMatrix } from './town.ts';

const ID0 = EXTRA_ID + 30000;
type Clip = Pose['clip'];
interface Anchor { x: number; z: number; fx: number; fz: number; sx: number; sz: number }   // 現場中心、朝街方向、沿街方向

export class EventView {
  group = new THREE.Group();
  private map: TaipeiMap; private town: Town;
  private events: StreetEvent[] = [];
  private props = new Map<number, THREE.Group>();
  private mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6 });
  private used = new Set<number>();
  private anchorCache = new Map<number, Anchor>();

  constructor(map: TaipeiMap, town: Town) { this.map = map; this.town = town; }

  // setEvents：Worker 送來新的事件清單（有變才送）；結束的事件道具收掉。
  setEvents(list: StreetEvent[]): void {
    this.events = list;
    const ids = new Set(list.map(e => e.id));
    for (const [id, g] of this.props) if (!ids.has(id)) { this.group.remove(g); this.props.delete(id); }
  }

  // anchor：事件現場。夜市與廟的事件在士林大街上；其他在建築門口往街上 3 公尺。
  private anchor(site: number): Anchor {
    let a = this.anchorCache.get(site);
    if (a) return a;
    const s = this.town.sites[site];
    // [舊代碼備查 2026-12-02] 原本用寫死的 V2.3 座標認廟：s.x === 128 && s.y === 204，現場在 (131, 202) 格。
    //   改成看地標的 key，現場是廟正前方的士林大街中線（跟著 layout 走，改地圖不會認不出廟）
    if (s.lm !== undefined && LANDMARKS[s.lm].key === 'temple') {
      const [x0, , x1] = LANDMARKS[s.lm].rect;
      a = { x: (x0 + x1) / 2 * CELL_M, z: (NIGHT_MARKET.y + 0.5) * CELL_M, fx: 0, fz: 1, sx: 1, sz: 0 };
    }
    else {
      const c = new THREE.Vector3().setFromMatrixPosition(siteMatrix(this.map, s));
      const dirs: Record<number, [number, number]> = { [Face.S]: [0, 1], [Face.N]: [0, -1], [Face.E]: [1, 0], [Face.W]: [-1, 0] };
      const [fx, fz] = dirs[s.face], depth = (s.face === Face.E || s.face === Face.W ? s.w : s.d) * CELL_M;
      a = { x: c.x + fx * (depth / 2 + 3), z: c.z + fz * (depth / 2 + 3), fx, fz, sx: fz, sz: -fx };
    }
    this.anchorCache.set(site, a);
    return a;
  }

  // update：tick 是內插後的模擬時間；cur 是最新快照（判斷主角到場了沒）；now 是畫面毫秒（說話輪流用）。
  update(people: People, cur: Int32Array, tick: number, now: number): void {
    for (const id of this.used) people.extras.delete(id);
    this.used.clear();
    people.overrides.clear();
    for (const e of this.events) {
      if (tick < e.start || tick > e.end) { const g = this.props.get(e.id); if (g) g.visible = false; continue; }
      // [舊代碼備查 2026-12-02] key = EVENT_TYPES[e.type].key：生活事件的索引在 10 以後，要查合併後的 ALL_TYPES
      const p = (tick - e.start) / (e.end - e.start), A = this.anchor(e.site), key = ALL_TYPES[e.type].key;
      const base = ID0 + (e.id % 200) * 40;
      let n = 0;
      // model：臨時演員穿哪一種玩具人物（S6，例如警察）；沒給就依編號輪流用一般居民的模型
      const extra = (x: number, z: number, heading: number, clip: Clip, speed = 0, model?: ToyKind) => { const id = base + n++; this.used.add(id); people.extras.set(id, { x, y: heightAt(this.map, x, z), z, heading, clip, speed, model }); };
      // 主角到場了（快照裡不是走路中、而且在這棟建築）才接手站位
      const role = (i: number, x: number, z: number, heading: number, clip: Clip, speed = 0, dy = 0, model?: ToyKind) => {
        const k = e.roles[i];
        if (k === undefined) return;
        const o = k * SNAP_STRIDE;
        if (cur[o + 3] === 1 || cur[o + 4] !== e.site) return;
        people.overrides.set(k, { x, y: heightAt(this.map, x, z) + dy, z, heading, clip, speed, model });
      };
      const at = (along: number, out: number) => [A.x + A.sx * along + A.fx * out, A.z + A.sz * along + A.fz * out] as const;
      const face = (fromX: number, fromZ: number, toX: number, toZ: number) => Math.atan2(toX - fromX, toZ - fromZ);
      const alongH = Math.atan2(A.sx, A.sz);                      // 沿街前進的方向
      const talkTurn = (i: number) => (Math.floor(now / 2500) + i) % 2 === 0 ? 'talk' : 'idle';
      // 真正的圍觀居民（S5，SPEC V2.4 第 8.5 節）：快照裡在這個現場「圍觀」、已經走到的人，站成半徑 5.5 公尺的一圈面向現場，
      // 輪流有人說話；這幾位會從下面臨時演員的人數裡扣掉（不夠的才用臨時演員補）
      let spare = 0;
      for (let o = 0, k = 0; o < cur.length; o += SNAP_STRIDE, k++) {
        if (cur[o + 2] !== Act.Watch || cur[o + 4] !== e.site || cur[o + 3] === 1) continue;
        const a = spare * 0.7 + e.id, x = A.x + Math.sin(a) * 5.5, z = A.z + Math.cos(a) * 5.5;
        people.overrides.set(k, { x, y: heightAt(this.map, x, z), z, heading: face(x, z, A.x, A.z), clip: (Math.floor(now / 3000) + spare) % 4 === 0 ? 'talk' : 'idle', speed: 0 });
        spare++;
      }
      // [舊代碼備查 2026-12-02] 原本 crowd 一律畫 count 個臨時演員；S5 先扣掉真正圍觀的居民
      const crowd = (cx: number, cz: number, want: number) => {
        const count = Math.max(0, want - spare);
        spare = Math.max(0, spare - want);
        for (let i = 0; i < count; i++) {
          const a = i / count * Math.PI * 2 + e.id, x = cx + Math.sin(a) * 3.6, z = cz + Math.cos(a) * 3.6;
          extra(x, z, face(x, z, cx, cz), i % 3 === 0 ? 'talk' : 'idle');
        }
      };
      const police = (tx: number, tz: number, from: number) => {
        // 警察從 25 公尺外沿街走過來，到了就站在現場
        const q = Math.min(1, Math.max(0, (p - from) / 0.15));
        if (p < from) return;
        const [sx, sz] = [tx + A.sx * 25 * (1 - q), tz + A.sz * 25 * (1 - q)];
        extra(sx, sz, q < 1 ? alongH + Math.PI : face(sx, sz, A.x, A.z), q < 1 ? 'walk' : 'talk', q < 1 ? 1.4 : 0, 'police');
        extra(sx + A.fx * 1.2, sz + A.fz * 1.2, q < 1 ? alongH + Math.PI : face(sx, sz, A.x, A.z), q < 1 ? 'walk' : 'idle', q < 1 ? 1.4 : 0, 'police');
      };
      switch (key) {
        case 'vendor': {   // 攤販推車跑走（0–0.3）、躲著（0.3–0.7）、走回來（0.7–1）；警察走過現場
          const off = p < 0.3 ? p / 0.3 * 16 : p < 0.7 ? 16 : (1 - p) / 0.3 * 16;
          const [x, z] = at(-off, 0);
          role(0, x, z, p < 0.3 ? alongH + Math.PI : p < 0.7 ? 0 : alongH, p < 0.3 ? 'run' : p < 0.7 ? 'idle' : 'walk', p < 0.3 ? 4 : 1.2);
          const [px, pz] = at(20 - p * 40, 1.5); extra(px, pz, alongH + Math.PI, 'walk', 1.4);
          break;
        }
        case 'pickpocket': case 'robbery': {   // 受害者、扒手／搶匪、追的人
          const run = Math.min(1, Math.max(0, (p - 0.15) / 0.4)), dist = 36 * run;
          const [vx, vz] = at(0, 0); role(0, vx, vz, alongH, p > 0.15 ? talkTurn(0) : 'idle');
          const gone = !e.ok && p > 0.6;
          const [tx, tz] = at(1 + dist + (gone ? 40 : 0), 0.5);
          role(1, tx, tz, alongH, run > 0 && run < 1 ? 'run' : e.ok && p > 0.55 ? 'sit' : 'idle', run > 0 && run < 1 ? 5 : 0, gone ? -50 : 0);
          const [hx, hz] = at(Math.max(0, dist - 3), 0.5);
          role(2, hx, hz, alongH, run > 0.1 && run < 1 ? 'run' : 'talk', run > 0.1 && run < 1 ? 5 : 0);
          if (p > 0.55) { const [cx, cz] = at(dist, 0.5); crowd(cx, cz, 5); police(cx, cz, 0.6); }
          else if (p > 0.05) crowd(vx, vz, 3);
          break;
        }
        case 'crash': {   // 兩台車擦撞停在路中，兩位駕駛面對面吵，旁邊圍觀，警察來畫線
          this.ensureProps(e, A, g => {
            g.box(-1.6, 0.25, 5.5, 1.8, 0.8, 4.2, '#c0c0c0'); g.box(-1.6, 1.05, 5.3, 1.6, 0.6, 2.2, '#2c3238');
            g.setTransform(new THREE.Matrix4().makeRotationY(0.5).setPosition(1.4, 0, 7.5));
            g.box(0, 0.25, 0, 1.8, 0.8, 4.2, '#7a1f1f'); g.box(0, 1.05, -0.2, 1.6, 0.6, 2.2, '#2c3238');
          });
          const [ax, az] = at(-1, 2.5), [bx, bz] = at(1, 2.5);
          role(0, ax, az, face(ax, az, bx, bz), talkTurn(0)); role(1, bx, bz, face(bx, bz, ax, az), talkTurn(1));
          crowd(A.x + A.fx * 2.5, A.z + A.fz * 2.5, 6); police(A.x + A.fx * 4, A.z + A.fz * 4, 0.5);
          break;
        }
        case 'gang': {   // 三個兄弟圍著攤販；好結局時 0.6 之後散去
          const [vx, vz] = at(0, -1); role(0, vx, vz, 0, talkTurn(0));
          const leave = e.ok && p > 0.6 ? (p - 0.6) / 0.4 * 30 : 0;
          for (let i = 0; i < 3; i++) {
            const [x, z] = at((i - 1) * 1.3 + leave, 1.4);
            extra(x, z, leave ? alongH : face(x, z, vx, vz), leave ? 'walk' : (i === 1 ? 'talk' : 'idle'), leave ? 1.4 : 0);
          }
          break;
        }
        case 'racers': {   // 5 台機車在山路上來回飆（騎士用跑步動作當壓車姿勢），被吵醒的居民站在門口看
          role(0, A.x, A.z, alongH + Math.PI / 2, 'idle');
          if (p < 0.7) for (let i = 0; i < 5; i++) {
            const ph = ((now / 1000) * 0.5 + i * 0.2) % 1, along = (ph < 0.5 ? ph * 2 : 2 - ph * 2) * 80 - 40;
            const [x, z] = at(along, 3 + (i % 2) * 1.5);
            extra(x, z, ph < 0.5 ? alongH : alongH + Math.PI, 'run', 8);
          }
          if (e.ok && p > 0.7) police(A.x + A.fx * 3, A.z + A.fz * 3, 0.7);
          break;
        }
        case 'checkpoint': {   // 三角錐一排、警車，兩位警察，被攔下的駕駛站在車旁
          this.ensureProps(e, A, g => {
            for (let i = 0; i < 6; i++) { g.box(-6 + i * 2.2, 0, 4, 0.4, 0.7, 0.4, '#f06a2a'); g.box(-6 + i * 2.2, 0.35, 4, 0.42, 0.12, 0.42, '#f4f4f0'); }
            g.box(6, 0.25, 6, 1.8, 0.8, 4.3, '#f4f4f0'); g.box(6, 1.05, 5.8, 1.6, 0.6, 2.2, '#2c3238'); g.box(6, 1.65, 5.8, 0.9, 0.15, 0.3, '#3060e0');
            g.box(-1, 0.25, 6.5, 1.8, 0.8, 4.3, '#303030');
          });
          const [dx, dz] = at(1.4, 6.5); role(0, dx, dz, face(dx, dz, A.x, A.z), talkTurn(0));
          for (let i = 0; i < 2; i++) { const [x, z] = at(-0.2 - i * 1.4, 5.2); extra(x, z, face(x, z, dx, dz), i ? 'idle' : 'talk'); }
          break;
        }
        case 'paparazzi': {   // 被跟拍的人沿街慢慢走，三個狗仔跟在後面
          const along = (p < 0.5 ? p * 2 : 2 - p * 2) * 30 - 15, dir = p < 0.5 ? alongH : alongH + Math.PI;
          const [x, z] = at(along, 0); role(0, x, z, dir, 'walk', 1.2);
          for (let i = 0; i < 3; i++) { const [px, pz] = at(along - (p < 0.5 ? 1 : -1) * (2.5 + i * 0.9), (i - 1) * 0.8); extra(px, pz, dir, 'walk', 1.2); }
          break;
        }
        case 'scam': {   // 車手在提款機（店門口）前，店員提醒；好結局時警察到場、車手被壓制
          const [mx, mz] = at(0, -1); role(0, mx, mz, Math.atan2(-A.fx, -A.fz), e.ok && p > 0.75 ? 'sit' : 'idle');
          const [cx, cz] = at(-1.6, -0.6); role(1, cx, cz, face(cx, cz, mx, mz), talkTurn(1));
          if (e.ok) police(mx, mz, 0.55);
          break;
        }
        case 'procession': {   // 陣頭：12 人兩排沿街前進，頭家走最前面，被擋路的人站在門口
          const front = p * 80 - 40;
          const [lx, lz] = at(front + 2, 2); role(0, lx, lz, alongH, 'walk', 1.2);
          for (let i = 0; i < 12; i++) { const [x, z] = at(front - (i >> 1) * 1.6, 1.2 + (i % 2) * 1.6); extra(x, z, alongH, 'walk', 1.2); }
          role(1, A.x, A.z, Math.atan2(A.fx, A.fz), talkTurn(1));
          this.ensureProps(e, A, g => { g.box(0, 0, 0, 0.06, 3.2, 0.06, '#7a5a3a'); g.box(0.4, 2.2, 0, 0.8, 1.0, 0.05, '#d02a22'); });
          const fl = this.props.get(e.id)!; const [fx, fz] = at(front - 1, 2.8);
          fl.position.set(fx, heightAt(this.map, fx, fz), fz); fl.rotation.y = alongH;
          break;
        }
        default: {   // 生活事件（2026-12-02）：依 stage 套四種通用演法
          const t = ALL_TYPES[e.type];
          const grow = Math.min(1, p / 0.3);   // 前三成時間，圍觀的人一個個聚過來
          if (t.stage === 'search') {
            // 兩人沿街往反方向來回找（正弦擺動 ±18 公尺），最後兩成回到門口會合
            const ph = p * Math.PI * 4, sw = p < 0.8 ? Math.sin(ph) * 18 : 0, moving = p < 0.8;
            const dir = Math.cos(ph) > 0 ? alongH : alongH + Math.PI;
            const [ax, az] = at(sw, 0.5), [bx, bz] = at(-sw, 1.8);
            role(0, ax, az, moving ? dir : face(ax, az, bx, bz), moving ? 'walk' : 'talk', moving ? 1.3 : 0);
            role(1, bx, bz, moving ? dir + Math.PI : face(bx, bz, ax, az), moving ? 'walk' : 'talk', moving ? 1.3 : 0);
          } else if (t.stage === 'parade') {
            // 迎娶隊伍：媒人帶頭、新郎在後，8 個親友兩排跟著沿街前進
            const front = p * 70 - 35;
            const [mx, mz] = at(front + 2, 2); role(1, mx, mz, alongH, 'walk', 1.2);
            // S6：新郎穿西裝、旁邊多一位穿白紗的新娘（臨時演員）
            const [gx, gz] = at(front, 2); role(0, gx, gz, alongH, 'walk', 1.2, 0, 'groom');
            const [bx2, bz2] = at(front, 3.1); extra(bx2, bz2, alongH, 'walk', 1.2, 'bride');
            for (let i = 0; i < 8; i++) { const [x, z] = at(front - 2 - (i >> 1) * 1.5, 1.3 + (i % 2) * 1.5); extra(x, z, alongH, 'walk', 1.2); }
          } else if (t.stage === 'show') {
            // 表演：藝人面向街，觀眾在前方 4–6 公尺排成半圈；壞結局（下大雨）後半段觀眾散掉
            const [sx, sz] = at(0, 0.5); role(0, sx, sz, Math.atan2(A.fx, A.fz), talkTurn(0));
            const count = Math.round(2 + grow * 9 * (e.ok || p < 0.6 ? 1 : 0.2));
            for (let i = 0; i < count; i++) {
              const ang = (i / Math.max(1, count - 1) - 0.5) * 2.2, r = 4.5 + (i % 2) * 1.3;
              const x = sx + (A.fx * Math.cos(ang) + A.sx * Math.sin(ang)) * r, z = sz + (A.fz * Math.cos(ang) + A.sz * Math.sin(ang)) * r;
              extra(x, z, face(x, z, sx, sz), i % 4 === 0 ? 'talk' : 'idle');
            }
          } else {
            // 圍一圈（gather）：主角面對面說話，旁邊的人越聚越多（最多 7 人）
            const [ax, az] = at(-0.8, 1.2), [bx, bz] = at(0.8, 1.2);
            if (e.roles.length > 1) { role(0, ax, az, face(ax, az, bx, bz), talkTurn(0)); role(1, bx, bz, face(bx, bz, ax, az), talkTurn(1)); }
            else { const [cx, cz] = at(0, 1.2); role(0, cx, cz, Math.atan2(A.fx, A.fz), talkTurn(0)); }
            crowd(A.x + A.fx * 1.2, A.z + A.fz * 1.2, Math.round(grow * 7));
          }
          if (t.prop === 'tables') this.ensureProps(e, A, g => {
            // 辦桌：紅白棚、三張紅桌巾圓桌（方塊近似），棚子搭在門前空地
            for (let i = 0; i < 3; i++) { const x = -5 + i * 5; g.box(x, 0, 7, 0.3, 0.75, 0.3, '#6a4a2a'); g.box(x, 0.75, 7, 1.8, 0.08, 1.8, '#c8302a'); }
            for (const [x, z] of [[-8, 4.5], [8, 4.5], [-8, 9.5], [8, 9.5]]) g.box(x, 0, z, 0.12, 3, 0.12, '#d8d8d0');
            g.box(0, 3, 7, 16.4, 0.08, 5.4, '#e8e4dc'); g.box(0, 3.05, 7, 16.4, 0.06, 1.2, '#c8302a');
          });
          break;
        }
      }
    }
  }

  // ensureProps：事件的道具組（第一次用到才建，之後只切換顯示）。
  private ensureProps(e: StreetEvent, A: Anchor, build: (g: GeoBuilder) => void): void {
    let g = this.props.get(e.id);
    if (!g) {
      const b = new GeoBuilder(); build(b);
      const m = new THREE.Mesh(b.build(), this.mat); m.castShadow = true;
      g = new THREE.Group(); g.add(m);
      g.position.set(A.x, heightAt(this.map, A.x, A.z), A.z);
      g.rotation.y = Math.atan2(A.fx, A.fz);
      this.props.set(e.id, g); this.group.add(g);
    }
    g.visible = true;
  }
}

