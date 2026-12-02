// V2 居民繪製：三級 LOD（level of detail，依距離切換精細度，SPEC 第 12.2 節）＋ T1.7 的小劇場。
// - 近景（120 公尺內、最多 40 人）：Blender 人物精模，依情境播 walk／run／idle／talk／hoe／sit。
// - 中景（450 公尺內）：停在走路姿勢、約 900 面的靜態簡模，實例化繪製。
// - 遠景：六角柱 + 球的小人，鏡頭越遠放得越大（最多 3 倍）；再遠就不畫。
// 小劇場（SPEC V2.3 第 15 節 T1.7）：模擬只知道「誰在哪棟建築做什麼」，站位由畫面決定：
//   聊天圈：同一處逛街的人圍成一圈、面向圓心，輪流一個人說話（talk），其他人聽（idle）；長輩坐矮凳（sit）。
//   市集：店家的上班族站在店門口叫賣（talk、面向街），逛街的客人在攤前圍成半圈、面向店家。
//   下田：在田裡上班的人散開彎腰揮鋤（hoe），手上有鋤頭。
// [舊代碼備查 2026-12-01] T1.5 版本：近景演員每幀依距離重新分配（同一個演員可能下一幀換人，動作會跳），只有 walk／run，
// 停下來的人一律在室內不畫。T1.7 改成演員固定跟著同一個人，並依情境擺站位、播動作。
import * as THREE from 'three';
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { hash2 } from '../../sim/rng.ts';
import { CELL_M, FP } from '../sim/consts.ts';
import type { TaipeiMap } from '../sim/mapgen.ts';
import { Face, Use, type Town } from '../sim/town.ts';
import { Act, Role, SNAP_STRIDE } from '../sim/world.ts';
import { LANDMARKS } from '../sim/layout.ts';
import { lmCenter } from './landmarks.ts';
import { heightAt } from './terrain.ts';
import { siteMatrix } from './town.ts';

export const EXTRA_ID = 100000;   // 臨時演員的編號起點
const SHOW_M = 1400;       // 鏡頭離目標超過這個距離就不畫居民
// [舊代碼備查 2026-12-01] NEAR_MAX 原本 40（SPEC 上限）：每個精模 11 個部位，40 人加上陰影約 900 次 draw call，1080p 每幀 27.9 ms，
// 降到 24 人，並且只有 50 公尺內的演員畫陰影（SHADOW_M）。
const NEAR_M = 120, NEAR_MAX = 24, MID_M = 450, SHADOW_M = 50;
const ACT_COLOR: Record<number, string> = {
  [Act.Idle]: '#c9c2b0', [Act.Sleep]: '#8a8fa3', [Act.Eat]: '#d1a36a', [Act.Work]: '#5f6f86', [Act.Leisure]: '#b5654a',
};
type Clip = 'walk' | 'run' | 'idle' | 'talk' | 'hoe' | 'sit';
const CLIPS: Clip[] = ['walk', 'run', 'idle', 'talk', 'hoe', 'sit'];

// personGeometry：遠景用的 1.65 公尺佔位小人，腳底在 y = 0。
function personGeometry(): THREE.BufferGeometry {
  const body = new THREE.CylinderGeometry(0.2, 0.25, 1.35, 6).translate(0, 0.675, 0);
  const head = new THREE.SphereGeometry(0.15, 6, 4).translate(0, 1.5, 0);
  return mergeGeometries([body.toNonIndexed(), head.toNonIndexed()])!;
}

// 時代服裝（T2，SPEC 第 12.2 節）：先用上衣（cotton 材質）與褲子（twill 材質）換色區分年代，新服裝模型留到 T7。
// 戰後白汗衫深色褲 → 起飛卡其 → 繁華鮮豔與牛仔褲 → 捷運黑白灰 → 現在淺色、外送綠
const ERA_CLOTHES: { shirt: string[]; pants: string[] }[] = [
  { shirt: ['#f2efe6', '#ddd6c4', '#cbc3aa'], pants: ['#3c3c40', '#4a4339', '#2f3640'] },
  { shirt: ['#e8e0cc', '#b9bf9a', '#d8d0b8', '#9fb0c2'], pants: ['#6b6450', '#3b4452', '#5a5446'] },
  { shirt: ['#d9534f', '#f0ad4e', '#5bc0de', '#eeeeee', '#7d5ba6'], pants: ['#3a5a8a', '#2d2d2d', '#8a6a4a'] },
  { shirt: ['#2f2f2f', '#f5f5f5', '#6c7a89', '#a3c1ad'], pants: ['#1f2a44', '#3d3d3d', '#c2b280'] },
  { shirt: ['#ffffff', '#f7c6c7', '#89c4f4', '#2ecc71', '#f39c12'], pants: ['#222222', '#4a6fa5', '#b8b8b8'] },
];

// clothesOf：某人在某年代穿什麼顏色（依編號雜湊，同一個人整個年代穿同一套）。
function clothesOf(era: number, k: number): [string, string] {
  const c = ERA_CLOTHES[era], h = hash2(k, era, 81);
  return [c.shirt[h % c.shirt.length], c.pants[(h >> 4) % c.pants.length]];
}

interface Actor {
  root: THREE.Object3D; mixer: THREE.AnimationMixer; acts: Record<Clip, THREE.AnimationAction>;
  clip: Clip | null; who: number;
  handL: THREE.Object3D | null; handR: THREE.Object3D | null;
  hoe: THREE.Mesh; stool: THREE.Mesh;
  shirt: THREE.MeshStandardMaterial[]; pants: THREE.MeshStandardMaterial[];   // 這個演員自己的衣服材質（複製出來才能各自換色）
  dressed: string;   // 目前穿的是「誰、哪個年代」，換人或換年代才重新上色
}
// 一個人這一幀要畫在哪、面向哪、播什麼
export interface Pose { x: number; y: number; z: number; heading: number; clip: Clip; speed: number }

export class People {
  group = new THREE.Group();
  private far: THREE.InstancedMesh;
  private mid: THREE.InstancedMesh[] = [];
  private actors: Actor[] = [];
  private byPerson = new Map<number, Actor>();   // 人 → 正在演他的近景演員（固定配對）
  private map: TaipeiMap;
  private town: Town;
  private anchors: { x: number; z: number; dx: number; dz: number; depth: number }[];   // 每棟建築的正面中心與朝向
  private m4 = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private col = new THREE.Color();
  private p = new THREE.Vector3();   // 重複使用的暫存向量，避免每幀幾百次配置記憶體
  private s = new THREE.Vector3();
  private heading: Float32Array;     // 每個人面向的角度（走路時轉向前進方向）
  private last = performance.now();
  private poses = new Map<number, Pose>();   // 上一幀每個人的站位（跟拍用）
  // 臨時演員（T4）：場景單元的固定角色與背景路人，不進模擬，由 Vignettes、Crowd 每幀填入；編號從 EXTRA_ID 起跳，不會和居民撞號
  extras = new Map<number, Pose>();
  // 街頭事件的主角（T5）：到場之後由 EventView 指定站位，蓋過一般的小劇場站位
  overrides = new Map<number, Pose>();
  visible = 0; nearCount = 0; midCount = 0;   // 這一幀各級畫了幾個人（效能面板用）
  era = 0;                                     // 目前年代（決定衣服配色）
  hour = 12;                                   // 目前遊戲鐘點（夜市站位用，Stage 每幀設定）
  private midShirt: THREE.InstancedMesh[] = []; private midPants: THREE.InstancedMesh[] = [];
  private col2 = new THREE.Color();

  constructor(map: TaipeiMap, town: Town, count: number) {
    this.map = map; this.town = town;
    this.far = new THREE.InstancedMesh(personGeometry(), new THREE.MeshStandardMaterial({ roughness: 0.8 }), count);
    this.far.castShadow = true;
    this.far.frustumCulled = false;   // 人散在整張地圖，整群的外框球很大，剔除沒有意義
    for (let k = 0; k < count; k++) this.far.setColorAt(k, this.col.set('#ccc'));
    this.group.add(this.far);
    this.heading = new Float32Array(count);
    // 建築的正面中心：佔地中心往正面方向走半個深度；朝向用格子方位換成世界座標的單位向量
    const dirs: Record<number, [number, number]> = { [Face.S]: [0, 1], [Face.N]: [0, -1], [Face.E]: [1, 0], [Face.W]: [-1, 0] };
    this.anchors = town.sites.map(s => {
      const c = new THREE.Vector3().setFromMatrixPosition(siteMatrix(map, s));
      const [dx, dz] = dirs[s.face];
      const depth = (s.face === Face.E || s.face === Face.W ? s.w : s.d) * CELL_M;
      return { x: c.x, z: c.z, dx, dz, depth };
    });
  }

  // load：載入近景（有骨架、有動作）與中景（靜態簡模）。失敗就一直用遠景小人。
  async load(nearUrl: string, midUrl: string, count: number): Promise<void> {
    try {
      const { GLTFLoader } = await import('three/examples/jsm/loaders/GLTFLoader.js');
      const loader = new GLTFLoader();
      const [near, mid]: GLTF[] = await Promise.all([loader.loadAsync(nearUrl), loader.loadAsync(midUrl)]);
      mid.scene.updateMatrixWorld(true);
      mid.scene.traverse(o => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh) return;
        const im = new THREE.InstancedMesh(mesh.geometry.clone().applyMatrix4(mesh.matrixWorld), mesh.material, count);
        im.count = 0; im.castShadow = true; im.frustumCulled = false;
        const mname = (mesh.material as THREE.Material).name;
        if (mname === 'cotton' || mname === 'twill') for (let i = 0; i < count; i++) im.setColorAt(i, this.col.set('#fff'));
        if (mname === 'cotton') this.midShirt.push(im); if (mname === 'twill') this.midPants.push(im);
        this.mid.push(im); this.group.add(im);
      });
      const clips = Object.fromEntries(CLIPS.map(n => [n, near.animations.find(a => a.name === n)])) as Record<Clip, THREE.AnimationClip | undefined>;
      if (!clips.walk || !clips.run) throw new Error('近景人物缺少 walk 或 run 動作');
      // 道具：鋤頭（木柄 + 鐵刃）與矮凳，每個演員各一份
      const wood = new THREE.MeshStandardMaterial({ color: '#7a5a3a', roughness: 0.8 });
      const iron = new THREE.MeshStandardMaterial({ color: '#4a4a4c', roughness: 0.5, metalness: 0.6 });
      const hoeGeo = new THREE.CylinderGeometry(0.018, 0.018, 1, 5).translate(0, 0.5, 0);   // 長度 1，用縮放拉到實際長
      const bladeGeo = new THREE.BoxGeometry(0.2, 0.02, 0.16).translate(0, 0, 0.06);
      const stoolGeo = new THREE.BoxGeometry(0.42, 0.4, 0.34).translate(0, 0.2, 0);
      // 近景演員：同一個模型複製 40 份（SkeletonUtils.clone 會連骨架一起複製，每份可以各自播動作）
      for (let k = 0; k < NEAR_MAX; k++) {
        const root = cloneSkinned(near.scene);
        const shirt: THREE.MeshStandardMaterial[] = [], pants: THREE.MeshStandardMaterial[] = [];
        root.traverse(o => {
          const m = o as THREE.Mesh;
          if (!m.isMesh) return;
          m.frustumCulled = false;
          const mat = m.material as THREE.MeshStandardMaterial;
          if (mat.name === 'cotton' || mat.name === 'twill') { const c = mat.clone(); m.material = c; (mat.name === 'cotton' ? shirt : pants).push(c); }
        });
        root.visible = false;
        const mixer = new THREE.AnimationMixer(root);
        const acts = {} as Record<Clip, THREE.AnimationAction>;
        for (const n of CLIPS) { const c = clips[n] ?? clips.walk!; acts[n] = mixer.clipAction(c); }
        const hoe = new THREE.Mesh(hoeGeo, wood); hoe.add(new THREE.Mesh(bladeGeo, iron)); hoe.visible = false; hoe.castShadow = true;
        const stool = new THREE.Mesh(stoolGeo, wood); stool.visible = false; stool.castShadow = true;
        this.actors.push({ root, mixer, acts, clip: null, who: -1, handL: root.getObjectByName('hand_l') ?? null, handR: root.getObjectByName('hand_r') ?? null, hoe, stool, shirt, pants, dressed: '' });
        this.group.add(root, hoe, stool);
      }
    } catch (err) { console.warn('[people] 人物精模載入失敗，全部用遠景小人', err); }
  }

  // stage：把在同一棟建築戶外做事的人排成小劇場，回傳每個人的站位。now 是毫秒（決定聊天輪到誰說話）。
  private stage(cur: Int32Array, now: number): Map<number, Pose> {
    const groups = new Map<number, number[]>();
    const n = cur.length / SNAP_STRIDE;
    for (let k = 0; k < n; k++) {
      const o = k * SNAP_STRIDE;
      if (cur[o + 3] !== 0) continue;
      const site = cur[o + 4];
      if (!groups.has(site)) groups.set(site, []);
      groups.get(site)!.push(k);
    }
    const out = new Map<number, Pose>();
    // dy：在地面高度上再加多少（101 商場地坪、小油坑木棧道、泡在海裡的負值）
    const put = (k: number, x: number, z: number, heading: number, clip: Clip, dy = 0) => out.set(k, { x, y: heightAt(this.map, x, z) + dy, z, heading, clip, speed: 0 });
    for (const [site, list] of groups) {
      const a = this.anchors[site], use = this.town.sites[site].use;
      const fx = a.x + a.dx * (a.depth / 2), fz = a.z + a.dz * (a.depth / 2);   // 正面牆的中心
      const workers = list.filter(k => cur[k * SNAP_STRIDE + 2] === Act.Work);
      const guests = list.filter(k => cur[k * SNAP_STRIDE + 2] !== Act.Work);
      if (use === Use.Landmark) { this.stageLandmark(site, list, put, now); continue; }
      if (use === Use.Field) {
        // 下田：在田格附近散開，每人位置與面向由編號雜湊決定（不會每幀亂跳）
        for (const k of workers) {
          const h = hash2(k, site, 3);
          put(k, a.x + ((h % 17) - 8) * 0.7, a.z + (((h >> 5) % 17) - 8) * 0.7, (h % 628) / 100, 'hoe');
        }
      } else if (use === Use.Shop) {
        // 攤販站在店門口 1.5 公尺、面向街；客人在攤前 3.5 公尺處圍成半圈、面向店
        workers.forEach((k, i) => put(k, fx + a.dx * 1.5 + a.dz * (i - (workers.length - 1) / 2) * 1.2, fz + a.dz * 1.5 - a.dx * (i - (workers.length - 1) / 2) * 1.2, Math.atan2(a.dx, a.dz), 'talk'));
        guests.forEach((k, i) => {
          const t = guests.length > 1 ? i / (guests.length - 1) - 0.5 : 0;     // −0.5..0.5 在半圈上的位置
          const ox = a.dx * 3.5 + a.dz * t * 3, oz = a.dz * 3.5 - a.dx * t * 3;
          put(k, fx + ox, fz + oz, Math.atan2(-ox, -oz), (Math.floor(now / 3500) + i) % 4 === 0 ? 'talk' : 'idle');
        });
      } else {
        // 聊天圈：一大群人拆成每圈最多 5 人的小圈，小圈沿黃金角螺旋散開在門前空地（圈心間距約 5.5 公尺）；
        // 每圈每 4 秒換一個人說話，長輩坐矮凳。
        // [舊代碼備查 2026-12-01] 原本整群圍成一個圈、半徑隨人數變大：上百人逛到同一所學校時圍成半徑 30 公尺的大圓。
        const gx = fx + a.dx * 6, gz = fz + a.dz * 6;
        const sorted = list.slice().sort((p, q) => p - q);   // 依編號分圈：同一批人每幀分到同一圈，不會跳來跳去
        for (let c = 0; c * 5 < sorted.length; c++) {
          const ring = sorted.slice(c * 5, c * 5 + 5);
          const sa = c * 2.39996, sr = 5.5 * Math.sqrt(c);     // 黃金角螺旋：點與點的距離大致相等。自學關鍵字：golden angle、phyllotaxis
          const cx = gx + Math.sin(sa) * sr, cz = gz + Math.cos(sa) * sr, r = 0.8 + 0.25 * ring.length;
          const talker = (Math.floor(now / 4000) + c) % ring.length;
          ring.forEach((k, i) => {
            const ang = i / ring.length * Math.PI * 2 + c;
            const x = cx + Math.sin(ang) * r, z = cz + Math.cos(ang) * r;
            const elder = cur[k * SNAP_STRIDE + 5] === Role.Elder;
            put(k, x, z, Math.atan2(cx - x, cz - z), elder ? 'sit' : i === talker ? 'talk' : 'idle');
          });
        }
      }
    }
    return out;
  }

  // stageLandmark：地標的站位（T3）。每人的位置由編號雜湊決定，同一個人每幀站同一處。
  private stageLandmark(site: number, list: number[], put: (k: number, x: number, z: number, h: number, clip: Clip, dy?: number) => void, now: number): void {
    const lm = LANDMARKS[this.town.sites[site].lm!], [x0, y0, x1, y1] = lm.rect, C = CELL_M;
    const c = lmCenter(this.map, lm);
    const r = (k: number, salt: number) => (hash2(k, site, salt) % 1000) / 1000;   // 0..1 的固定亂數
    list.forEach((k, i) => {
      const talk = (Math.floor(now / 3500) + i) % 5 === 0 ? 'talk' : 'idle';
      switch (lm.key) {
        case 'temple':
          if (this.hour >= 17.5 || this.hour < 0.5) {
            // 夜市：沿士林大街兩側的攤位，面向攤子
            const side = i % 2 ? 1 : -1, x = (112 + r(k, 1) * 26) * C, z = 202 * C + side * 6;
            put(k, x, z, side > 0 ? 0 : Math.PI, talk);
          } else if (i % 3 === 0) {
            // 正殿裡參拜（剖面時看得到）：廟轉了 180°，所以區域座標的神桌方向在世界的 +Z
            put(k, c.x + (r(k, 2) - 0.5) * 10, c.z + 3 + r(k, 3) * 4, 0, 'idle');
          } else {
            put(k, c.x + (r(k, 2) - 0.5) * 14, c.z - 3 - r(k, 3) * 6, 0, talk);   // 廟埕
          }
          break;
        case 'tower101':   // 商場裙樓裡逛街（剖面時看得到）
          put(k, c.x + (r(k, 1) - 0.5) * 24, c.z + (r(k, 2) - 0.5) * 24, r(k, 3) * 6.28, talk, 0.25);
          break;
        case 'ntu': {
          const zRoad = 364 * C + C / 2;
          if (i % 3 === 0) {   // 圖書館裡看書（剖面時看得到）
            const lx = (x1 - 4) * C;
            put(k, lx + (r(k, 1) - 0.5) * 14, zRoad + (r(k, 2) - 0.5) * 18, r(k, 3) * 6.28, 'sit');
          } else put(k, (x0 + r(k, 1) * (x1 - x0)) * C, zRoad + (i % 2 ? 6 : -6), (i % 2 ? Math.PI : 0) + (r(k, 2) - 0.5), talk);
          break;
        }
        case 'qingtiangang':
          put(k, (x0 + 1 + r(k, 1) * (x1 - x0 - 2)) * C, (y0 + 1 + r(k, 2) * (y1 - y0 - 2)) * C, r(k, 3) * 6.28, i % 4 === 0 ? 'sit' : talk);
          break;
        case 'xiaoyoukeng':   // 站在觀景木棧道上，面向噴氣孔
          put(k, c.x + (r(k, 1) - 0.5) * 12, c.z + 13 + (r(k, 2) - 0.5), Math.PI, talk, 0.85);
          break;
        case 'beach':
          if (i % 2) put(k, (x0 + r(k, 1) * (x1 - x0)) * C, (y0 + 0.6 + r(k, 2) * 2.4) * C, r(k, 3) * 6.28, i % 4 === 1 ? 'sit' : talk);
          else put(k, (x0 + r(k, 1) * (x1 - x0)) * C, (y0 - 2 - r(k, 2) * 3) * C, r(k, 3) * 6.28, 'idle', -1.1 - heightAt(this.map, (x0 + r(k, 1) * (x1 - x0)) * C, (y0 - 2 - r(k, 2) * 3) * C));   // 泡在海裡，只露出上半身
          break;
      }
    });
  }

  // 每個人上一幀實際畫在哪（平滑換位用，見 update 的 smooth）
  private disp = new Map<number, { x: number; z: number }>();

  // update：用前後兩張快照內插出現在的位置，再依距離分配到三級。a 是 0..1 的內插比例；interval 是快照間隔（毫秒）。
  // smooth（1× 以下才開）：目標位置一下跳了幾公尺到 40 公尺內（走到店門口後換成攤前站位、聊天圈換人），
  // 改成以步行速度走過去，不再瞬移；超過 40 公尺（進出室內、讀檔）照舊直接換位。
  update(prev: Int32Array, cur: Int32Array, a: number, camera: THREE.Camera, camDist: number, interval: number, smooth = false): void {
    const now = performance.now(), dt = Math.min(0.1, (now - this.last) / 1000); this.last = now;
    const n = cur.length / SNAP_STRIDE;
    const poses = new Map<number, Pose>();
    if (camDist <= SHOW_M) {
      for (const [k, ps] of this.stage(cur, now)) poses.set(k, ps);
      for (let k = 0; k < n; k++) {
        const o = k * SNAP_STRIDE;
        if (cur[o + 3] !== 1) continue;   // 只處理走在路上的人（戶外做事的人已由 stage 排好，室內的不畫）
        const x0 = prev[o], y0 = prev[o + 1], x1 = cur[o], y1 = cur[o + 1];
        // 兩張快照之間移動太遠（讀檔、瞬移）就不內插，直接用新位置
        const far = Math.abs(x1 - x0) + Math.abs(y1 - y0) > 64 * FP;
        const fx = far ? x1 : x0 + (x1 - x0) * a, fy = far ? y1 : y0 + (y1 - y0) * a;
        const wx = fx / FP * CELL_M, wz = fy / FP * CELL_M;
        if (x1 !== x0 || y1 !== y0) this.heading[k] = Math.atan2(x1 - x0, y1 - y0);
        // 畫面上的速度：只有內插還在進行（a < 1）時才算在移動（暫停或等下一張快照時不會原地跑）
        const v = far || a >= 1 ? 0 : Math.hypot(x1 - x0, y1 - y0) / FP * CELL_M / Math.max(0.016, interval / 1000);
        poses.set(k, { x: wx, y: heightAt(this.map, wx, wz), z: wz, heading: this.heading[k], clip: v > 4 ? 'run' : v < 0.2 ? 'idle' : 'walk', speed: v });
      }
    }

    if (camDist <= SHOW_M) {
      for (const [k, ps] of this.overrides) poses.set(k, ps);
      for (const [k, ps] of this.extras) poses.set(k, ps);
    }
    if (smooth) this.smoothPoses(poses, dt);
    else { this.disp.clear(); for (const [k, ps] of poses) this.disp.set(k, { x: ps.x, z: ps.z }); }
    this.poses = poses;
    // 依距離分級：近景候選依距離排序取前 40，已經在演的人優先保留（演員固定配對，動作不會跳）
    const dist = new Map<number, number>();
    for (const [k, ps] of poses) dist.set(k, this.p.set(ps.x, ps.y, ps.z).distanceTo(camera.position));
    const nearSet = new Set<number>();
    if (this.actors.length) {
      const cand = [...dist].filter(([, d]) => d < NEAR_M).sort((p, q) => p[1] - q[1]).slice(0, this.actors.length);
      for (const [k] of cand) nearSet.add(k);
    }
    for (const [k, act] of this.byPerson) if (!nearSet.has(k)) { act.who = -1; act.root.visible = act.hoe.visible = act.stool.visible = false; this.byPerson.delete(k); }
    const free = this.actors.filter(x => x.who < 0);
    for (const k of nearSet) if (!this.byPerson.has(k)) { const act = free.pop()!; act.who = k; act.clip = null; this.byPerson.set(k, act); }

    let nf = 0, nm = 0;
    const farScale = Math.max(1, Math.min(3, camDist / 300));   // 300 公尺內真實比例，之後跟著距離放大
    for (const [k, ps] of poses) {
      this.q.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, ps.heading);
      const act = this.byPerson.get(k);
      if (act) {
        // 陰影只給最近的演員：每個演員的 11 個部位在陰影貼圖裡還要再畫一次
        const sh = dist.get(k)! < SHADOW_M;
        act.root.traverse(o => { const m = o as THREE.Mesh; if (m.isMesh) m.castShadow = sh; });
        this.drive(act, ps, dt); continue;
      }
      this.p.set(ps.x, ps.y, ps.z);
      if (this.mid.length && dist.get(k)! < MID_M) {
        this.m4.compose(this.p, this.q, this.s.set(1, 1, 1));
        for (const im of this.mid) im.setMatrixAt(nm, this.m4);
        const [sc, pc] = clothesOf(this.era, k);
        for (const im of this.midShirt) im.setColorAt(nm, this.col2.set(sc));
        for (const im of this.midPants) im.setColorAt(nm, this.col2.set(pc));
        nm++;
      } else {
        this.m4.compose(this.p, this.q, this.s.set(farScale, farScale, farScale));
        this.far.setMatrixAt(nf, this.m4);
        this.far.setColorAt(nf, this.col.set(ACT_COLOR[cur[k * SNAP_STRIDE + 2]] ?? '#ccc'));
        nf++;
      }
    }
    this.far.count = nf; this.far.instanceMatrix.needsUpdate = true;
    if (this.far.instanceColor) this.far.instanceColor.needsUpdate = true;
    for (const im of this.mid) { im.count = nm; im.instanceMatrix.needsUpdate = true; if (im.instanceColor) im.instanceColor.needsUpdate = true; }
    this.nearCount = this.byPerson.size; this.midCount = nm; this.visible = this.byPerson.size + nm + nf;
  }

  // smoothPoses：把每個人的畫面位置朝目標推進，一幀最多走「步行速度 × dt」。
  // 原理：一階追蹤加速度上限（rate limiter），目標每張快照才更新一次，畫面位置每幀追一點，看起來就是走過去。
  // 只換掉 poses 裡的物件，不改原本的 Pose（overrides、extras 是別的模組持有的物件，改了會污染它們的狀態）。
  // 自學關鍵字：rate limiter、critically damped、lerp toward target。
  private smoothPoses(poses: Map<number, Pose>, dt: number): void {
    for (const k of this.disp.keys()) if (!poses.has(k)) this.disp.delete(k);
    for (const [k, ps] of poses) {
      const d = this.disp.get(k);
      if (!d) { this.disp.set(k, { x: ps.x, z: ps.z }); continue; }
      const dx = ps.x - d.x, dz = ps.z - d.z, dist = Math.hypot(dx, dz);
      // 原本就在走路的人用自己的速度再加一點餘裕追；原地做事的人以 1.6 公尺／秒走到站位
      const maxV = ps.speed > 0.2 ? ps.speed * 1.3 + 1 : 1.6, step = maxV * dt;
      if (dist <= step || dist > 40) { d.x = ps.x; d.z = ps.z; continue; }
      d.x += dx / dist * step; d.z += dz / dist * step;
      poses.set(k, { ...ps, x: d.x, z: d.z, y: heightAt(this.map, d.x, d.z) + (ps.y - heightAt(this.map, ps.x, ps.z)),
        heading: Math.atan2(dx, dz), clip: ps.speed > 4 ? 'run' : 'walk', speed: Math.max(ps.speed, 1.6) });
    }
  }

  // poseOf：某人上一幀畫在哪（跟拍用）；不在畫面上（室內、太遠）回傳 null。
  poseOf(k: number): Pose | null { return this.poses.get(k) ?? null; }

  // nearest：目前最近的近景演員在演誰（跟拍挑人用），沒有就回傳 −1。
  nearest(): number { const it = this.byPerson.keys().next(); return it.done ? -1 : it.value; }

  // drive：讓近景演員站到位、播對的動作（換動作時 0.3 秒交叉淡入），並擺好鋤頭與矮凳。
  private drive(act: Actor, ps: Pose, dt: number): void {
    act.root.visible = true;
    const key = `${act.who}.${this.era}`;
    if (act.dressed !== key) {
      const [sc, pc] = clothesOf(this.era, act.who);
      for (const m of act.shirt) m.color.set(sc);
      for (const m of act.pants) m.color.set(pc);
      act.dressed = key;
    }
    act.root.position.set(ps.x, ps.y, ps.z);
    act.root.quaternion.copy(this.q);
    if (act.clip !== ps.clip) {
      const next = act.acts[ps.clip];
      next.reset().play();
      if (act.clip) act.acts[act.clip].crossFadeTo(next, 0.3, false); else next.setEffectiveWeight(1);
      // 每個人的動作起點錯開，同一圈的人不會整齊劃一地動
      next.time = (act.who * 0.37) % next.getClip().duration;
      act.clip = ps.clip;
    }
    // 走路、跑步依速度調播放速度（真實步行約 1.4 公尺／秒），其他動作照原速
    const v = ps.speed;
    act.mixer.timeScale = ps.clip === 'walk' ? Math.min(3, Math.max(0.6, v / 1.4)) : ps.clip === 'run' ? Math.min(3, Math.max(0.8, v / 4)) : 1;
    act.mixer.update(dt);
    act.stool.visible = ps.clip === 'sit';
    if (act.stool.visible) { act.stool.position.set(ps.x, ps.y, ps.z); act.stool.quaternion.copy(this.q); }
    act.hoe.visible = ps.clip === 'hoe' && !!act.handL && !!act.handR;
    if (act.hoe.visible) {
      // 鋤頭：木柄穿過兩隻手，從低的那隻手往下再延伸 0.9 公尺，鐵刃在下端（不必知道手骨的區域座標軸）
      act.root.updateMatrixWorld(true);
      const a = act.handL!.getWorldPosition(new THREE.Vector3()), b = act.handR!.getWorldPosition(new THREE.Vector3());
      const lo = a.y < b.y ? a : b, hi = a.y < b.y ? b : a;
      const dir = hi.clone().sub(lo).normalize();
      const start = lo.clone().addScaledVector(dir, -0.9), len = 1.3;
      act.hoe.position.copy(start);
      act.hoe.quaternion.setFromUnitVectors(THREE.Object3D.DEFAULT_UP, dir);
      act.hoe.scale.set(1, len, 1);
      act.hoe.children[0].scale.set(1, 1 / len, 1);   // 鐵刃不要跟著柄被拉長
    }
  }
}
