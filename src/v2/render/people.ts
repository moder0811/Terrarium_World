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
// 移動呈現（SPEC V2.4 第 12.2.1 節，S2）：
//   - 交通工具：一趟路的直線距離超過 100 公尺，畫成騎車的方塊模型（戰後腳踏車、起飛偉士牌、繁華以後機車），不畫走路的人。
//   - 起步停步：1× 與暫停時，出發先轉身、0.5 秒加速；到達前 0.5 秒減速（easeMoves）。
//   - 平滑換位只在觀察檔（smoothPoses）。
//   - 走路的人只播走路動作，只有避難的人跑。
import * as THREE from 'three';
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { hash2 } from '../../sim/rng.ts';
import { CELL_M, FP, MAP_H, MAP_W } from '../sim/consts.ts';
import type { TaipeiMap } from '../sim/mapgen.ts';
import type { RoadGraph } from '../sim/roads.ts';
import { Face, Use, type Town } from '../sim/town.ts';
import { Act, Role, SNAP_STRIDE } from '../sim/world.ts';
import { LANDMARKS, NIGHT_MARKET, NTU_AVENUE } from '../sim/layout.ts';
import { lmCenter } from './landmarks.ts';
import { heightAt } from './terrain.ts';
import { siteMatrix } from './town.ts';

export const EXTRA_ID = 100000;   // 臨時演員的編號起點
const SHOW_M = 1400;       // 鏡頭離目標超過這個距離就不畫居民
// [舊代碼備查 2026-12-01] NEAR_MAX 原本 40（SPEC 上限）：每個精模 11 個部位，40 人加上陰影約 900 次 draw call，1080p 每幀 27.9 ms，
// 降到 24 人，並且只有 50 公尺內的演員畫陰影（SHADOW_M）。
// S6：近景上限可用網址參數 ?near= 調整（效能測試用），預設值見下方 NEAR_DEFAULT
// [舊代碼備查 2026-12-02] S6 之前是 24（寫實人物每人 11 個網格、2.4 MB）。玩具人物每人 7–10 個網格、中景換成約 800 面的簡模後，
//   1080p 白天士林近景 40 人 + 中景約 670 人：暖機後每幀中位數 10–11 ms、95 百分位 15–19 ms（內建瀏覽器、手動驅動畫面、每幀 gl.finish），
//   達到 SPEC 第 12.5 節「中畫質 ≥ 40 FPS」，所以回到 SPEC 原本的 40 人。
const NEAR_DEFAULT = 40;
const NEAR_MAX = Math.max(1, Math.min(80, Number(typeof location !== 'undefined' ? new URLSearchParams(location.search).get('near') : '') || NEAR_DEFAULT));
const NEAR_M = 120, MID_M = 450, SHADOW_M = 50;
const ACT_COLOR: Record<number, string> = {
  [Act.Idle]: '#c9c2b0', [Act.Sleep]: '#8a8fa3', [Act.Eat]: '#d1a36a', [Act.Work]: '#5f6f86', [Act.Leisure]: '#b5654a',
  [Act.Chore]: '#8fae7a',
};
// [舊代碼備查 2026-12-02] 原本只有 'walk' | 'run' | 'idle' | 'talk' | 'hoe' | 'sit'；S6 玩具人物加 8 段（S4 短程活動與騎車）
type Clip = 'walk' | 'run' | 'idle' | 'talk' | 'hoe' | 'sit' | 'sweep' | 'laundry' | 'carry' | 'squat' | 'walk_dog' | 'walk_kid' | 'ride' | 'scooter';
const CLIPS: Clip[] = ['walk', 'run', 'idle', 'talk', 'hoe', 'sit', 'sweep', 'laundry', 'carry', 'squat', 'walk_dog', 'walk_kid', 'ride', 'scooter'];
// 走路類的動作：起步停步、平滑換位時保留原本的動作，不改回 walk（牽狗、挑擔的人停下來才換成站著）
const WALK_LIKE = new Set<Clip>(['walk', 'carry', 'walk_dog', 'walk_kid']);
// 玩具風人物（S6，art/blender/toy_people.py）：12 種身分，human.man 是動作庫（帶全部動作），其他只有外型
export const TOY_CAST = ['man', 'woman', 'child', 'student', 'elder', 'grandma', 'vendor', 'police', 'fire', 'medic', 'groom', 'bride'] as const;
export type ToyKind = (typeof TOY_CAST)[number];
const CIVIL: ToyKind[] = ['man', 'woman', 'man', 'woman', 'elder', 'grandma', 'child', 'student'];   // 臨時演員沒指定身分時依編號輪流
// 女性的名字（sim/world.ts 的 GIVEN 裡的女性名）：決定居民用男性或女性模型，和年表、居民卡片上的名字一致
const FEMALE_NAMES = ['秀英', '美玉', '阿嬌', '月娥', '淑貞', '玉蘭', '麗珠', '寶珠', '素梅', '碧霞', '阿滿'];
export function isFemaleName(name: string): boolean { return FEMALE_NAMES.some(g => name.endsWith(g)); }
// 移動模式：raw 直接照快照內插畫（8× 以上）；ease 起步停步過渡（1×、暫停）；smooth 平滑換位（觀察檔）
export type MoveMode = 'raw' | 'ease' | 'smooth';
const RIDE_M = 100;       // 一趟路直線距離超過這個（約 25 格）就騎車（SPEC V2.4 第 12.2.1 節）
const EASE_S = 0.5;       // 起步加速、到站減速各花幾秒
const TURN_RATE = 8;      // 轉身速度（弧度／秒）：轉 180° 約 0.4 秒
const SNAP_M = 40;        // 畫面位置落後目標超過這個距離就直接換位（進出室內、讀檔、事件把人拉走）
// 靠右走（2026-12-03）：模擬裡每個人都走在道路中心線上，畫面上依前進方向往右偏一段距離，
// 對向的人才會錯身而過、同向的人不會疊成一個。每人偏多少依編號雜湊固定（下面是範圍，公尺）。
// 一格路寬 4 公尺，中心線離路邊 2 公尺，所以最多偏 1.7 公尺（再加身體半徑仍在路上）。
const LANE_WALK: [number, number] = [0.9, 1.7];
const LANE_RIDE: [number, number] = [0.4, 1.0];
// 近景騎士坐上座墊的位置（2026-12-03）：top 是座墊頂端高度、z 是座墊在車身前後的位置（車頭朝 +Z），
// 數字取自 art/blender/toy_extras.py 的 bicycle()、vespa()、scooter()（Blender 的 −Y 是車頭，匯出後變成 +Z）。
const SEAT_FIT: Record<string, { top: number; z: number; clip: Clip }> = {
  bicycle: { top: 0.84, z: -0.2, clip: 'ride' },
  vespa: { top: 0.72, z: -0.18, clip: 'scooter' },
  scooter: { top: 0.72, z: -0.16, clip: 'scooter' },
};
// 每種玩具人物的髖關節高度（公尺，art/blender/toy_people.py 的 BODIES.leg）：騎車動作不移動骨盆，
// 由遊戲把骨盆放到座墊上，所以要知道骨盆離腳底多高。'real' 是舊的寫實人物（ADULT_LEG）。
const LEG: Record<string, number> = {
  man: 0.76, vendor: 0.76, police: 0.76, fire: 0.76, medic: 0.76, groom: 0.76,
  woman: 0.68, bride: 0.68, elder: 0.70, grandma: 0.64, student: 0.62, child: 0.46, real: 0.92,
};
const HIP_PAD = 0.07;     // 骨盆骨頭到屁股表面的距離（toy_people.py 的 hips 往下 0.07）
const SKIN = '#f2c7a6';   // 中景騎士的臉和手（玩具人物的 SKIN）

// 交通工具的顏色，依年代（戰後腳踏車多半黑色；起飛偉士牌粉彩色；之後機車五顏六色）
const RIDE_COLOR: string[][] = [
  ['#2b2b2b', '#3b3226', '#2f3a2f'],
  ['#9fc5b0', '#e8d8a8', '#c94c4c', '#7fa7c9'],
  ['#d23c3c', '#eeeeee', '#333333', '#2a62b0', '#f0c040'],
  ['#d23c3c', '#eeeeee', '#333333', '#2a62b0', '#9a9a9a'],
  ['#ffffff', '#333333', '#2ecc71', '#2a62b0', '#e67e22'],
];

// angleDiff：兩個角度相差多少，換算到 −π..π（例如 350° 和 10° 相差 20°，不是 340°）。自學關鍵字：angle wrapping。
function angleDiff(a: number, b: number): number {
  return Math.atan2(Math.sin(b - a), Math.cos(b - a));
}
// turnToward：從角度 from 往 to 轉，這一次最多轉 maxStep 弧度（走最短的方向）。
function turnToward(from: number, to: number, maxStep: number): number {
  const d = angleDiff(from, to);
  return Math.abs(d) <= maxStep ? to : from + Math.sign(d) * maxStep;
}

// limb：從 a 到 b 的一段圓柱（手臂、大腿、小腿用）。
// 原理：先做一根沿 Y 軸、長度 = 兩點距離的圓柱，用四元數把 Y 軸轉到 a→b 的方向，再移到兩點中間。
// 自學關鍵字：Quaternion.setFromUnitVectors。
function limb(a: [number, number, number], b: [number, number, number], r: number): THREE.BufferGeometry {
  const A = new THREE.Vector3(...a), B = new THREE.Vector3(...b), dir = B.clone().sub(A);
  const g = new THREE.CylinderGeometry(r, r * 0.9, dir.length(), 6);
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(THREE.Object3D.DEFAULT_UP, dir.normalize()));
  return g.translate((A.x + B.x) / 2, (A.y + B.y) / 2, (A.z + B.z) / 2);
}

// rideGeometry：騎車的方塊模型（S2 先用方塊代替，S6 再換 Blender 精模）。車頭朝 +Z，地面 y = 0。
// 回傳 [車身, 騎士上衣（身體 + 兩隻手臂）, 騎士褲子（大腿 + 小腿）, 皮膚（頭 + 兩隻手）]，分組才能各自上色。
// [舊代碼備查 2026-12-03] 原本騎士只有一根圓柱加一顆球、整個塗上衣顏色：
//   const torso = new THREE.CylinderGeometry(0.17, 0.21, 0.62, 6).translate(0, 1.1, -0.1);
//   const head = new THREE.SphereGeometry(0.14, 6, 4).translate(0, 1.55, -0.05);
//   return [vehicle, mergeGeometries([torso, head])];
//   上衣是白色時遠看就是一個白色人形，沒有手腳。改成有手腳的坐姿，褲子和臉另外上色。
function rideGeometry(): THREE.BufferGeometry[] {
  const wheel = () => new THREE.CylinderGeometry(0.26, 0.26, 0.1, 10).rotateZ(Math.PI / 2);
  const frame = new THREE.BoxGeometry(0.34, 0.32, 1.25).translate(0, 0.5, 0);
  const shield = new THREE.BoxGeometry(0.4, 0.5, 0.12).translate(0, 0.75, 0.5);   // 車頭擋板
  const vehicle = mergeGeometries([frame, shield, wheel().translate(0, 0.26, 0.55), wheel().translate(0, 0.26, -0.55)]
    .map(g => g.toNonIndexed()))!;
  const merge = (gs: THREE.BufferGeometry[]) => mergeGeometries(gs.map(g => g.index ? g.toNonIndexed() : g))!;
  // 上身微微前傾（繞 X 軸轉 0.2 弧度，頭往車頭方向），屁股在座墊上（y ≈ 0.8、z = −0.1）
  const torso = new THREE.CylinderGeometry(0.15, 0.19, 0.56, 6).rotateX(0.2).translate(0, 1.1, -0.05);
  const shirt = merge([torso,
    limb([-0.19, 1.32, 0.02], [-0.23, 1.02, 0.4], 0.055), limb([0.19, 1.32, 0.02], [0.23, 1.02, 0.4], 0.055)]);
  const pants = merge([
    limb([-0.1, 0.84, -0.1], [-0.12, 0.88, 0.26], 0.075), limb([0.1, 0.84, -0.1], [0.12, 0.88, 0.26], 0.075),
    limb([-0.12, 0.88, 0.26], [-0.12, 0.38, 0.18], 0.06), limb([0.12, 0.88, 0.26], [0.12, 0.38, 0.18], 0.06)]);
  const skin = merge([new THREE.SphereGeometry(0.13, 8, 6).translate(0, 1.53, 0.06),
    new THREE.SphereGeometry(0.045, 5, 4).translate(-0.23, 1.0, 0.42), new THREE.SphereGeometry(0.045, 5, 4).translate(0.23, 1.0, 0.42)]);
  // 頭髮：比頭大一點的上半球，稍微往後蓋（露出臉）
  const hair = new THREE.SphereGeometry(0.14, 8, 4, 0, Math.PI * 2, 0, Math.PI * 0.55).rotateX(-0.35).translate(0, 1.55, 0.04);
  return [vehicle, shirt, pants, skin, hair];
}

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

// lerpRoute（匯出給測試用）：兩張快照之間的位置內插（定點座標），回傳 [x, y, 這一段的前進方向 dx, dy]。
// 為什麼不用直線：模擬沿道路中心線走，道路只有上下左右（roads.ts 的 neighbors4），所以兩張快照之間
// x、y 都變了，就代表中間轉了一個彎。直線內插會斜切過街角的房子，改成 L 形：先判斷轉角在哪。
// 轉角只有兩個可能：(x1, y0)（先走 x 再走 y）或 (x0, y1)（先走 y 再走 x），哪一個是道路就走哪一個。
// 兩個都不是道路時（從建築中心斜走到門口那一段）維持直線。a 是 0..1，換算成沿 L 形走了多長。
export function lerpRoute(roadC: Uint8Array | null, x0: number, y0: number, x1: number, y1: number, a: number): [number, number, number, number] {
  const dx = x1 - x0, dy = y1 - y0, ax = Math.abs(dx), ay = Math.abs(dy);
  const straight: [number, number, number, number] = [x0 + dx * a, y0 + dy * a, dx, dy];
  if (!roadC || ax < FP / 8 || ay < FP / 8) return straight;
  const cell = (x: number, y: number) => ((y / FP) | 0) * MAP_W + ((x / FP) | 0);
  const xFirst = roadC[cell(x1, y0)] === 1, yFirst = roadC[cell(x0, y1)] === 1;
  if (!xFirst && !yFirst) return straight;
  const t = a * (ax + ay), sx = Math.sign(dx), sy = Math.sign(dy);
  if (xFirst) return t <= ax ? [x0 + sx * t, y0, dx, 0] : [x1, y0 + sy * (t - ax), 0, dy];
  return t <= ay ? [x0, y0 + sy * t, 0, dy] : [x0 + sx * (t - ay), y1, dx, 0];
}

interface Actor {
  // [舊代碼備查 2026-12-02] acts 原本是建立演員時一次建好的 Record<Clip, AnimationAction>；S6 改成用到才從動作庫建（13 段 × 幾十個演員）
  root: THREE.Object3D; mixer: THREE.AnimationMixer; acts: Partial<Record<Clip, THREE.AnimationAction>>;
  type: string;                 // 用哪一種模型（玩具人物的身分，或舊的寫實人物 'real'）
  clip: Clip | null; who: number;
  handL: THREE.Object3D | null; handR: THREE.Object3D | null;
  hoe: THREE.Mesh; stool: THREE.Mesh;
  shirt: THREE.MeshStandardMaterial[]; pants: THREE.MeshStandardMaterial[];   // 這個演員自己的衣服材質（複製出來才能各自換色）
  dressed: string;   // 目前穿的是「誰、哪個年代」，換人或換年代才重新上色
}
// 一個人這一幀要畫在哪、面向哪、播什麼；ride 為 true 時畫成騎車（S2）；model 指定臨時演員用哪一種玩具人物（S6，例如警察）
export interface Pose { x: number; y: number; z: number; heading: number; clip: Clip; speed: number; ride?: boolean; model?: ToyKind }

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
  // [舊代碼備查 2026-12-02] private midShirt: THREE.InstancedMesh[] = []; private midPants: THREE.InstancedMesh[] = [];
  //   中景只有一組時的上衣、褲子清單；S6 改成每組各自一份（midSets 的 shirt、pants）
  // 中景分組（S6）：玩具人物有男、女兩種簡模（human.man／woman.toy1.lod1），每組各自的實例化網格與這一幀畫了幾個
  private midSets: { meshes: THREE.InstancedMesh[]; shirt: THREE.InstancedMesh[]; pants: THREE.InstancedMesh[]; n: number }[] = [];
  private col2 = new THREE.Color();
  // 騎車的人（S2）：車身與騎士各一組實例化網格
  // [舊代碼備查 2026-12-03] private rideMan: THREE.InstancedMesh;（騎士只有一組、塗上衣顏色）；改成上衣、褲子、皮膚、頭髮四組
  private rideBody: THREE.InstancedMesh; private rideShirt: THREE.InstancedMesh; private ridePants: THREE.InstancedMesh;
  private rideSkin: THREE.InstancedMesh; private rideHair: THREE.InstancedMesh;
  // 道路中心線格子（1 = 是）：內插轉彎用；建築佔地格子（1 = 是）：走在建築裡面的那一段（從建築中心走到門口）不畫
  private roadC: Uint8Array | null = null;
  private solid: Uint8Array;
  // 每個走在路上的人這一趟要去哪、要不要騎車（出發時判斷一次，同一趟路不會中途換）
  private trips = new Map<number, { dest: number; ride: boolean }>();
  // 起步停步過渡的狀態：畫面位置、目前速度、巡航速度（這一趟走路的速度）、面向、是否騎車
  private ease = new Map<number, { x: number; z: number; v: number; cruise: number; h: number; ride: boolean }>();
  rideCount = 0;   // 這一幀畫了幾台車（效能面板用）
  // 騎車的 Blender 交通工具（S6）：每種車的每個材質一個實例化網格；paint 是車身漆（每台換色）；seat 是騎士要抬高多少
  private rides = new Map<string, { meshes: THREE.InstancedMesh[]; paint: THREE.InstancedMesh[]; n: number; seat: number }>();

  // graph：道路網（2026-12-03 加，用來判斷轉彎時先走哪個方向）；沒給就維持直線內插
  constructor(map: TaipeiMap, town: Town, count: number, graph?: RoadGraph) {
    this.map = map; this.town = town;
    this.far = new THREE.InstancedMesh(personGeometry(), new THREE.MeshStandardMaterial({ roughness: 0.8 }), count);
    this.far.castShadow = true;
    this.far.frustumCulled = false;   // 人散在整張地圖，整群的外框球很大，剔除沒有意義
    for (let k = 0; k < count; k++) this.far.setColorAt(k, this.col.set('#ccc'));
    this.group.add(this.far);
    // [舊代碼備查 2026-12-03] const [vg, rg] = rideGeometry(); this.rideMan = new THREE.InstancedMesh(rg, …)
    const [vg, sg, pg, kg, hg] = rideGeometry();
    this.rideBody = new THREE.InstancedMesh(vg, new THREE.MeshStandardMaterial({ roughness: 0.5, metalness: 0.2 }), count);
    this.rideShirt = new THREE.InstancedMesh(sg, new THREE.MeshStandardMaterial({ roughness: 0.85 }), count);
    this.ridePants = new THREE.InstancedMesh(pg, new THREE.MeshStandardMaterial({ roughness: 0.85 }), count);
    this.rideSkin = new THREE.InstancedMesh(kg, new THREE.MeshStandardMaterial({ color: SKIN, roughness: 0.7 }), count);
    this.rideHair = new THREE.InstancedMesh(hg, new THREE.MeshStandardMaterial({ color: '#1c1714', roughness: 0.9 }), count);
    for (const im of [this.rideBody, this.rideShirt, this.ridePants, this.rideSkin, this.rideHair]) {
      im.count = 0; im.castShadow = true; im.frustumCulled = false;
      this.group.add(im);
    }
    // 先建好 instanceColor（之後每幀改色）；皮膚和頭髮全部同色，不需要
    for (const im of [this.rideBody, this.rideShirt, this.ridePants]) for (let k = 0; k < count; k++) im.setColorAt(k, this.col.set('#fff'));
    if (graph) {
      this.roadC = new Uint8Array(MAP_W * MAP_H);
      for (let i = 0; i < this.roadC.length; i++) this.roadC[i] = graph.nodeOf[i] >= 0 || graph.edgeOf[i] >= 0 ? 1 : 0;
    }
    // 建築佔地：住家、店家、工坊、學校（田和地標是空地，人可以走在上面）
    this.solid = new Uint8Array(MAP_W * MAP_H);
    for (const s of town.sites) {
      if (s.use === Use.Field || s.use === Use.Landmark) continue;
      for (let y = s.y; y < s.y + s.d; y++) for (let x = s.x; x < s.x + s.w; x++) this.solid[y * MAP_W + x] = 1;
    }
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

  // ===== 模型載入（S6：玩具風人物）=====
  // templates：每種模型的原型（複製出演員用）；clipLib：動作庫（全部模型共用同一副骨架，AnimationMixer 依骨頭名稱綁定）
  private templates = new Map<string, THREE.Object3D>();
  private clipLib: Partial<Record<Clip, THREE.AnimationClip>> = {};
  private toy = false;                 // 玩具人物載入成功（否則用舊的寫實人物 'real'）
  private propKit: { hoeGeo: THREE.BufferGeometry; bladeGeo: THREE.BufferGeometry; stoolGeo: THREE.BufferGeometry; wood: THREE.Material; iron: THREE.Material } | null = null;
  // female[k]：第 k 位居民是不是女性（main 依名字設定，見 isFemaleName）；還沒設定時用編號雜湊
  female: Uint8Array | null = null;

  // load：載入近景玩具人物（12 種身分 + 動作庫）與中景簡模（玩具男性的外型，靜態實例化）。
  // 玩具人物載入失敗就退回舊的寫實人物（human.man_mid.postwar1），再失敗就一直用遠景小人。
  // [舊代碼備查 2026-12-02] 原本 load(nearUrl, midUrl, count)：只有一種寫實人物，一次複製 NEAR_MAX 份；
  //   S6 改成依身分挑模型、用到才複製（makeActor），動作從動作庫拿。
  async load(base: string, count: number): Promise<void> {
    const { GLTFLoader } = await import('three/examples/jsm/loaders/GLTFLoader.js');
    const loader = new GLTFLoader();
    const wood = new THREE.MeshStandardMaterial({ color: '#7a5a3a', roughness: 0.8 });
    const iron = new THREE.MeshStandardMaterial({ color: '#4a4a4c', roughness: 0.5, metalness: 0.6 });
    this.propKit = {
      hoeGeo: new THREE.CylinderGeometry(0.018, 0.018, 1, 5).translate(0, 0.5, 0),   // 長度 1，用縮放拉到實際長
      bladeGeo: new THREE.BoxGeometry(0.2, 0.02, 0.16).translate(0, 0, 0.06),
      stoolGeo: new THREE.BoxGeometry(0.42, 0.4, 0.34).translate(0, 0.2, 0), wood, iron,
    };
    let mid: GLTF;
    try {
      const all: GLTF[] = await Promise.all(TOY_CAST.map(k => loader.loadAsync(`${base}human.${k}.toy1.lod0.glb`)));
      TOY_CAST.forEach((k, i) => this.templates.set(k, all[i].scene));
      for (const n of CLIPS) this.clipLib[n] = all[0].animations.find(a => a.name === n);   // all[0] 是 man（動作庫）
      if (!this.clipLib.walk || !this.clipLib.run) throw new Error('動作庫缺少 walk 或 run');
      mid = all[0];
      this.toy = true;
      await this.loadPets(loader, base);
    } catch (err) {
      console.warn('[people] 玩具人物載入失敗，改用寫實人物', err);
      try {
        const [near, m2]: GLTF[] = await Promise.all([loader.loadAsync(base + 'human.man_mid.postwar1.lod0.glb'), loader.loadAsync(base + 'human.man_mid.postwar1.lod1.glb')]);
        this.templates.set('real', near.scene);
        for (const n of CLIPS) this.clipLib[n] = near.animations.find(a => a.name === n);
        mid = m2;
      } catch (err2) { console.warn('[people] 人物精模載入失敗，全部用遠景小人', err2); return; }
    }
    // 中景：每個簡模的每個網格各做一個實例化網格（不需要骨架動畫）；上衣、褲子的顏色每人不同。
    // [舊代碼備查 2026-12-02] 原本只有一組（寫實人物 lod1）；S6 玩具人物分男、女兩組，用 lod1 簡模（約 800 面，近景模型約 3,300 面，
    //   中景 500 多人直接用近景模型時畫面三角面從 2.1M 漲到 4.4M）
    let mids: GLTF[] = [mid];
    if (this.toy) {
      try { mids = await Promise.all(['man', 'woman'].map(k => loader.loadAsync(`${base}human.${k}.toy1.lod1.glb`))); }
      catch (err) { console.warn('[people] 中景簡模載入失敗，用近景模型', err); }
    }
    for (const g of mids) {
      const set = { meshes: [] as THREE.InstancedMesh[], shirt: [] as THREE.InstancedMesh[], pants: [] as THREE.InstancedMesh[], n: 0 };
      g.scene.updateMatrixWorld(true);
      g.scene.traverse(o => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh) return;
        const im = new THREE.InstancedMesh(mesh.geometry.clone().applyMatrix4(mesh.matrixWorld), mesh.material, count);
        im.count = 0; im.castShadow = true; im.frustumCulled = false;
        const mname = (mesh.material as THREE.Material).name;
        if (mname === 'cotton' || mname === 'twill') for (let i = 0; i < count; i++) im.setColorAt(i, this.col.set('#fff'));
        if (mname === 'cotton') set.shirt.push(im); if (mname === 'twill') set.pants.push(im);
        set.meshes.push(im); this.mid.push(im); this.group.add(im);
      });
      this.midSets.push(set);
    }
  }

  // ===== 寵物（S6）：牽狗散步的狗、店門口的貓 =====
  private petTpl = new Map<string, GLTF>();
  private pets: { root: THREE.Object3D; mixer: THREE.AnimationMixer; acts: Map<string, THREE.AnimationAction>; kind: string; key: string; clip: string }[] = [];
  petCount = 0;   // 這一幀畫了幾隻（效能面板用）
  // herd：外面（地標）算好的牛群站位；updatePets 只畫鏡頭附近的（2026-12-02 加，山腳小牧場與擎天崗）
  herd: { key: string; kind: string; x: number; z: number; h: number; clip: string; speed: number }[] = [];
  // hasPet：這種動物的模型載入了沒（地標據此決定要不要收起方塊牛）
  hasPet(kind: string): boolean { return this.petTpl.has(kind); }

  // loadPets：載入狗、貓與騎車用的交通工具（失敗就不畫寵物、騎車維持方塊模型）。
  private async loadPets(loader: { loadAsync(url: string): Promise<GLTF> }, base: string): Promise<void> {
    try {
      // [舊代碼備查 2026-12-02] 原本只載入狗、貓；山腳小牧場的黃牛、擎天崗的水牛也一起載入
      const kinds = ['dog', 'cat', 'cow', 'buffalo'];
      const all = await Promise.all(kinds.map(k => loader.loadAsync(`${base}animal.${k}.toy1.lod0.glb`)));
      kinds.forEach((k, i) => this.petTpl.set(k, all[i]));
    } catch (err) { console.warn('[people] 寵物模型載入失敗', err); }
    try {
      // 騎車：戰後腳踏車、起飛偉士牌、繁華以後機車（seat 是座墊比方塊模型的座墊高多少，騎士跟著上下移）
      const kinds: [string, string, number][] = [['bicycle', 'vehicle.bicycle.postwar1.lod0.glb', 0.05], ['vespa', 'vehicle.vespa.boom1.lod0.glb', -0.1], ['scooter', 'vehicle.scooter.boom2.lod0.glb', -0.05]];
      const gl = await Promise.all(kinds.map(([, f]) => loader.loadAsync(base + f)));
      kinds.forEach(([kind, , seat], i) => {
        const meshes: THREE.InstancedMesh[] = [], paint: THREE.InstancedMesh[] = [];
        gl[i].scene.updateMatrixWorld(true);
        gl[i].scene.traverse(o => {
          const m = o as THREE.Mesh;
          if (!m.isMesh) return;
          let mat = m.material as THREE.MeshStandardMaterial;
          // 車身漆（paint）每台不同顏色：材質改成白色，顏色交給每個實例
          if (mat.name === 'paint') { mat = mat.clone(); mat.color.set('#fff'); }
          const im = new THREE.InstancedMesh(m.geometry.clone().applyMatrix4(m.matrixWorld), mat, this.heading.length);
          im.count = 0; im.castShadow = true; im.frustumCulled = false;
          if (mat.name === 'paint') { for (let k = 0; k < this.heading.length; k++) im.setColorAt(k, this.col.set('#fff')); paint.push(im); }
          meshes.push(im); this.group.add(im);
        });
        this.rides.set(kind, { meshes, paint, n: 0, seat });
      });
      this.rideBody.visible = false;
    } catch (err) { console.warn('[people] 交通工具模型載入失敗，騎車維持方塊模型', err); }
  }

  // updatePets：牽狗的人身邊畫一隻狗（在主人左前方 0.9 公尺，跟著走或站著搖尾巴）；鏡頭附近四分之一的店門口白天坐一隻貓。
  private updatePets(camera: THREE.Camera, dt: number): void {
    const want: { key: string; kind: string; x: number; z: number; h: number; clip: string; speed: number }[] = [];
    for (const [k, act] of this.byPerson) {
      if (act.clip !== 'walk_dog') continue;
      const ps = this.poses.get(k);
      if (!ps) continue;
      const fx = Math.sin(ps.heading), fz = Math.cos(ps.heading);
      want.push({ key: `d${k}`, kind: 'dog', x: ps.x + fx * 0.9 + fz * 0.5, z: ps.z + fz * 0.9 - fx * 0.5, h: ps.heading, clip: ps.speed > 0.2 ? 'walk' : 'idle', speed: ps.speed });
    }
    if (this.hour >= 6 && this.hour < 19) this.town.sites.forEach((s, i) => {
      if (s.use !== Use.Shop || hash2(i, 0, 92) % 4 !== 0 || want.length >= 12) return;
      const a = this.anchors[i], x = a.x + a.dx * (a.depth / 2 + 0.6) + a.dz * 1.3, z = a.z + a.dz * (a.depth / 2 + 0.6) - a.dx * 1.3;
      if (this.p.set(x, 0, z).distanceTo(camera.position) > NEAR_M) return;
      want.push({ key: `c${i}`, kind: 'cat', x, z, h: Math.atan2(a.dx, a.dz) + (hash2(i, 1, 92) % 100) / 100 - 0.5, clip: 'sit', speed: 0 });
    });
    // 牛群：只畫鏡頭 NEAR_M × 2 以內的（牛比人大，遠一點也看得出在動）
    for (const c of this.herd) if (this.p.set(c.x, 0, c.z).distanceTo(camera.position) < NEAR_M * 2) want.push(c);
    const keep = new Set(want.map(w => w.key));
    for (const p of this.pets) if (!keep.has(p.key)) { p.key = ''; p.root.visible = false; }
    for (const w of want) {
      let pet = this.pets.find(p => p.key === w.key);
      if (!pet) {
        pet = this.pets.find(p => !p.key && p.kind === w.kind);
        if (!pet) {
          const tpl = this.petTpl.get(w.kind);
          if (!tpl) continue;
          const root = cloneSkinned(tpl.scene);
          root.traverse(o => { const m = o as THREE.Mesh; if (m.isMesh) { m.frustumCulled = false; m.castShadow = true; } });
          const mixer = new THREE.AnimationMixer(root), acts = new Map<string, THREE.AnimationAction>();
          for (const c of tpl.animations) acts.set(c.name, mixer.clipAction(c));
          pet = { root, mixer, acts, kind: w.kind, key: '', clip: '' };
          this.pets.push(pet); this.group.add(root);
        }
        pet.key = w.key; pet.clip = '';
      }
      pet.root.visible = true;
      pet.root.position.set(w.x, heightAt(this.map, w.x, w.z), w.z);
      pet.root.quaternion.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, w.h);
      if (pet.clip !== w.clip) {
        const next = pet.acts.get(w.clip) ?? pet.acts.get('idle');
        if (next) { const prev = pet.acts.get(pet.clip); next.reset().play(); if (prev) prev.crossFadeTo(next, 0.25, false); }
        pet.clip = w.clip;
      }
      // 走路動作的快慢跟著實際速度（狗 1.2 公尺／秒是原速；牛步伐大，0.5 公尺／秒就是原速）
      const pace = w.kind === 'cow' || w.kind === 'buffalo' ? 0.5 : 1.2;
      pet.mixer.timeScale = w.clip === 'walk' ? Math.min(3, Math.max(0.6, w.speed / pace)) : 1;
      pet.mixer.update(dt);
    }
    this.petCount = want.length;
  }

  // makeActor：複製一份某種模型當近景演員（SkeletonUtils.clone 連骨架一起複製，每份可以各自播動作）。
  private makeActor(type: string): Actor {
    const root = cloneSkinned(this.templates.get(type)!);
    const shirt: THREE.MeshStandardMaterial[] = [], pants: THREE.MeshStandardMaterial[] = [];
    root.traverse(o => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      m.frustumCulled = false;
      const mat = m.material as THREE.MeshStandardMaterial;
      // 只有 cotton／twill 換色；制服（uniform）不換
      if (mat.name === 'cotton' || mat.name === 'twill') { const c = mat.clone(); m.material = c; (mat.name === 'cotton' ? shirt : pants).push(c); }
    });
    root.visible = false;
    const k = this.propKit!;
    const hoe = new THREE.Mesh(k.hoeGeo, k.wood); hoe.add(new THREE.Mesh(k.bladeGeo, k.iron)); hoe.visible = false; hoe.castShadow = true;
    const stool = new THREE.Mesh(k.stoolGeo, k.wood); stool.visible = false; stool.castShadow = true;
    const act: Actor = { root, mixer: new THREE.AnimationMixer(root), acts: {}, type, clip: null, who: -1,
      handL: root.getObjectByName('hand_l') ?? null, handR: root.getObjectByName('hand_r') ?? null, hoe, stool, shirt, pants, dressed: '' };
    this.actors.push(act);
    this.group.add(root, hoe, stool);
    return act;
  }

  // action：演員的某段動作（用到才從動作庫建；動作庫沒有的退回 idle）。
  private action(act: Actor, clip: Clip): THREE.AnimationAction {
    let a = act.acts[clip];
    if (!a) { a = act.mixer.clipAction(this.clipLib[clip] ?? this.clipLib.idle ?? this.clipLib.walk!); act.acts[clip] = a; }
    return a;
  }

  // castOf：第 k 個人（或臨時演員）該用哪一種模型。居民依身分、性別與正在做的事；臨時演員依 Pose.model，沒指定就依編號輪流。
  //   小孩 → child；學生 → student；長輩 → elder／grandma；在店門口顧攤的 → vendor（男）；其他大人 → man／woman。
  private castOf(k: number, cur: Int32Array, ps: Pose): string {
    if (!this.toy) return 'real';
    if (ps.model) return ps.model;
    if (k >= EXTRA_ID) return CIVIL[k % CIVIL.length];
    const o = k * SNAP_STRIDE, role = cur[o + 5];
    const f = this.female ? this.female[k] === 1 : hash2(k, 0, 77) % 2 === 0;
    if (role === Role.Child) return 'child';
    if (role === Role.Student) return 'student';
    if (role === Role.Elder) return f ? 'grandma' : 'elder';
    if (!f && cur[o + 2] === Act.Work && cur[o + 3] !== 1 && this.town.sites[cur[o + 4]]?.use === Use.Shop) return 'vendor';
    return f ? 'woman' : 'man';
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
      // 做家事（S4）：站在自家門口 1.2 公尺處，沿著正面一字排開。長輩在騎樓坐矮凳乘涼；
      // 持家的人掃地、晾衣服，S6 做好動作之前先用「站著」代替。
      const chores = list.filter(k => cur[k * SNAP_STRIDE + 2] === Act.Chore);
      chores.forEach((k, i) => {
        const t = (i - (chores.length - 1) / 2) * 1.1, elder = cur[k * SNAP_STRIDE + 5] === Role.Elder;
        // [舊代碼備查 2026-12-02] 持家的人原本播 'idle'（S6 之前沒有掃地、晾衣服的動作）
        put(k, fx + a.dx * 1.2 + a.dz * t, fz + a.dz * 1.2 - a.dx * t, elder ? Math.atan2(a.dx, a.dz) : (hash2(k, site, 5) % 628) / 100,
          elder ? 'sit' : hash2(k, site, 6) % 2 ? 'sweep' : 'laundry');
      });
      if (chores.length === list.length) continue;
      const rest = chores.length ? list.filter(k => cur[k * SNAP_STRIDE + 2] !== Act.Chore) : list;
      const workers = rest.filter(k => cur[k * SNAP_STRIDE + 2] === Act.Work);
      const guests = rest.filter(k => cur[k * SNAP_STRIDE + 2] !== Act.Work);
      if (use === Use.Landmark) { this.stageLandmark(site, rest, put, now); continue; }
      if (use === Use.Field) {
        // 下田：在田格附近散開，每人位置與面向由編號雜湊決定（不會每幀亂跳）
        for (const k of workers) {
          const h = hash2(k, site, 3);
          put(k, a.x + ((h % 17) - 8) * 0.7, a.z + (((h >> 5) % 17) - 8) * 0.7, (h % 628) / 100, 'hoe');
        }
      } else if (use === Use.Shop) {
        // 攤販站在店門口 1.5 公尺、面向街；客人在攤前 3.5 公尺處圍成半圈、面向店
        workers.forEach((k, i) => put(k, fx + a.dx * 1.5 + a.dz * (i - (workers.length - 1) / 2) * 1.2, fz + a.dz * 1.5 - a.dx * (i - (workers.length - 1) / 2) * 1.2, Math.atan2(a.dx, a.dz),
          hash2(k, site, 8) % 3 === 0 ? 'squat' : 'talk'));   // 三分之一的攤販蹲著顧攤（S6）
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
        const sorted = rest.slice().sort((p, q) => p - q);   // [舊代碼備查 2026-12-02] 原本 list（S4 起扣掉做家事的人）   // 依編號分圈：同一批人每幀分到同一圈，不會跳來跳去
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
            // [舊代碼備查 2026-12-02] 原本 x = (112 + r * 26) 格、z = 202 格 ± 6 公尺（V2.3 座標、攤位在 ±10.4 公尺）
            const M = NIGHT_MARKET, side = i % 2 ? 1 : -1, x = (M.x0 + 1 + r(k, 1) * (M.x1 - M.x0 - 2)) * C, z = (M.y + 0.5) * C + side * 2.4;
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
          const zRoad = NTU_AVENUE.y * C + C / 2;   // [舊代碼備查 2026-12-02] 原本 364 * C + C / 2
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
  // mode（SPEC V2.4 第 12.2.1 節）：
  //   smooth（觀察檔）：目標位置一下跳了幾公尺到 40 公尺內（走到店門口後換成攤前站位、聊天圈換人），改成以步行速度走過去。
  //   ease（1×、暫停）：起步先轉身再 0.5 秒加速、到站前 0.5 秒減速（easeMoves）。
  //   raw（8× 以上）：直接照快照內插畫。
  // [舊代碼備查 2026-12-02] 原本最後一個參數是 smooth = false（1× 以下都開平滑換位），1× 時會出現追趕式加速。
  update(prev: Int32Array, cur: Int32Array, a: number, camera: THREE.Camera, camDist: number, interval: number, mode: MoveMode = 'raw'): void {
    const now = performance.now(), dt = Math.min(0.1, (now - this.last) / 1000); this.last = now;
    const n = cur.length / SNAP_STRIDE;
    const poses = new Map<number, Pose>();
    if (camDist <= SHOW_M) {
      for (const [k, ps] of this.stage(cur, now)) poses.set(k, ps);
      for (let k = 0; k < n; k++) {
        const o = k * SNAP_STRIDE;
        if (cur[o + 3] !== 1) { this.trips.delete(k); continue; }   // 只處理走在路上的人（戶外做事的人已由 stage 排好，室內的不畫）
        const x0 = prev[o], y0 = prev[o + 1], x1 = cur[o], y1 = cur[o + 1];
        // 兩張快照之間移動太遠（讀檔、瞬移）就不內插，直接用新位置
        const far = Math.abs(x1 - x0) + Math.abs(y1 - y0) > 64 * FP;
        // [舊代碼備查 2026-12-03] 原本直線內插：
        //   const fx = far ? x1 : x0 + (x1 - x0) * a, fy = far ? y1 : y0 + (y1 - y0) * a;
        //   if (x1 !== x0 || y1 !== y0) this.heading[k] = Math.atan2(x1 - x0, y1 - y0);
        //   兩張快照之間轉了彎時，直線會斜切過街角的房子（騎車的人看起來像穿過建築）。改用 lerpRoute 沿路轉彎。
        const [fx, fy, hx, hy] = far ? [x1, y1, 0, 0] : lerpRoute(this.roadC, x0, y0, x1, y1, a);
        // 還在建築裡面（從建築中心走到門口、或到了目的地走進去的那一段）：當作在室內，不畫
        if (this.solid[((fy / FP) | 0) * MAP_W + ((fx / FP) | 0)]) continue;
        if (hx !== 0 || hy !== 0) this.heading[k] = Math.atan2(hx, hy);
        // 這一趟要不要騎車（下面算）會用到中心線上的位置；畫的位置再往右偏（靠右走）
        let wx = fx / FP * CELL_M, wz = fy / FP * CELL_M;
        // 畫面上的速度：只有內插還在進行（a < 1）時才算在移動（暫停或等下一張快照時不會原地跑）
        const v = far || a >= 1 ? 0 : Math.hypot(x1 - x0, y1 - y0) / FP * CELL_M / Math.max(0.016, interval / 1000);
        const flee = cur[o + 2] === Act.Flee;
        // 這一趟要不要騎車：目的地換了才重新判斷，用「現在位置到目的地正門」的直線距離；避難的人一律用跑的
        const dest = cur[o + 4];
        let trip = this.trips.get(k);
        if (!trip || trip.dest !== dest) {
          const d = this.anchors[dest];
          trip = { dest, ride: !flee && Math.hypot(d.x - wx, d.z - wz) > RIDE_M };
          this.trips.set(k, trip);
        }
        // 靠右走：前進方向 (sin h, cos h) 的右手邊是 (−cos h, sin h)（從上往下看、y 軸朝上）
        const [l0, l1] = trip.ride ? LANE_RIDE : LANE_WALK, lane = l0 + (hash2(k, 0, 95) % 100) / 100 * (l1 - l0), h = this.heading[k];
        wx -= Math.cos(h) * lane; wz += Math.sin(h) * lane;
        // 只有避難的人播跑步，其他人再快也播走路（SPEC V2.4 第 12.2.1 節）
        // [舊代碼備查 2026-12-02] 原本 clip: v > 4 ? 'run' : v < 0.2 ? 'idle' : 'walk'：1× 時每個走路的人都在跑
        // 走路的動作（S6）：去店家上班、送貨的人挑擔；三分之一的長輩、持家的人逛街時牽狗（狗由 updatePets 畫在身邊）
        const act = cur[o + 2], role = cur[o + 5];
        const walkClip: Clip = act === Act.Work && this.town.sites[dest]?.use === Use.Shop && hash2(k, 0, 93) % 2 === 0 ? 'carry'
          : act === Act.Leisure && (role === Role.Elder || role === Role.Homemaker) && hash2(k, 0, 91) % 3 === 0 ? 'walk_dog' : 'walk';
        poses.set(k, { x: wx, y: heightAt(this.map, wx, wz), z: wz, heading: this.heading[k],
          clip: v < 0.2 ? 'idle' : flee && v > 4 ? 'run' : walkClip, speed: v, ride: trip.ride });
      }
    }

    // 轉頭看熱鬧（S5）：快照第 7 個整數是正在看的建築，人面向那棟建築的正門；走路中的人停下來站著看
    if (camDist <= SHOW_M) for (let k = 0; k < n; k++) {
      const lk = cur[k * SNAP_STRIDE + 6], ps = lk >= 0 ? poses.get(k) : undefined;
      if (!ps) continue;
      const t = this.anchors[lk], tx = t.x + t.dx * (t.depth / 2), tz = t.z + t.dz * (t.depth / 2);
      ps.heading = Math.atan2(tx - ps.x, tz - ps.z);
      if (ps.clip === 'walk') { ps.clip = 'idle'; ps.speed = 0; }
    }
    // 起步停步只套在居民自己的站位上；事件主角與臨時演員由別的模組擺位，不套（並清掉狀態，回來時直接換位）
    if (mode === 'ease') this.easeMoves(poses, dt); else this.ease.clear();
    if (camDist <= SHOW_M) {
      for (const [k, ps] of this.overrides) { poses.set(k, ps); this.ease.delete(k); }
      for (const [k, ps] of this.extras) poses.set(k, ps);
    }
    if (mode === 'smooth') this.smoothPoses(poses, dt);
    else { this.disp.clear(); for (const [k, ps] of poses) this.disp.set(k, { x: ps.x, z: ps.z }); }
    this.poses = poses;
    // 依距離分級：近景候選依距離排序取前 40，已經在演的人優先保留（演員固定配對，動作不會跳）；騎車的人不進近景
    const dist = new Map<number, number>();
    for (const [k, ps] of poses) dist.set(k, this.p.set(ps.x, ps.y, ps.z).distanceTo(camera.position));
    const nearSet = new Set<number>();
    const want = new Map<number, string>();   // 近景的人各要哪一種模型
    const farScale = Math.max(1, Math.min(3, camDist / 300));   // 300 公尺內真實比例，之後跟著距離放大
    if (this.templates.size) {
      // [舊代碼備查 2026-12-02] 原本 slice(0, this.actors.length)（演員一開始就複製好 NEAR_MAX 份）；S6 改成上限 NEAR_MAX、用到才複製
      // [舊代碼備查 2026-12-03] 原本 filter(… && !poses.get(k)!.ride)：騎車的人不進近景，近看也只是方塊騎士。
      //   改成真實比例時（farScale = 1）騎車的人也由近景演員演，播踩踏板（ride）或騎機車（scooter）的動作。
      const cand = [...dist].filter(([k, d]) => d < NEAR_M && (!poses.get(k)!.ride || (farScale === 1 && this.toy))).sort((p, q) => p[1] - q[1]).slice(0, NEAR_MAX);
      for (const [k] of cand) { nearSet.add(k); want.set(k, this.castOf(k, cur, poses.get(k)!)); }
    }
    // 離開近景、或身分換了（例如攤販收攤走回家，模型由 vendor 換成 man）的人放掉演員
    for (const [k, act] of this.byPerson) if (!nearSet.has(k) || want.get(k) !== act.type) { act.who = -1; act.root.visible = act.hoe.visible = act.stool.visible = false; this.byPerson.delete(k); }
    for (const k of nearSet) if (!this.byPerson.has(k)) {
      const type = want.get(k)!;
      const act = this.actors.find(x => x.who < 0 && x.type === type) ?? this.makeActor(type);
      act.who = k; act.clip = null; act.dressed = ''; this.byPerson.set(k, act);
    }

    // nf 遠景、nm 中景、nb 方塊車、nr 方塊騎士、rides 騎車的總人數
    let nf = 0, nm = 0, nb = 0, nr = 0, rides = 0;
    const rideColors = RIDE_COLOR[this.era] ?? RIDE_COLOR[0];
    for (const [k, ps] of poses) {
      this.q.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, ps.heading);
      if (ps.ride) {
        // 騎車：車身依年代與編號挑顏色，騎士穿這個人的衣服顏色。S6 起車子是 Blender 模型（戰後腳踏車、起飛偉士牌、繁華以後機車），
        // 載入失敗才用方塊車（戰後腳踏車把車身壓扁成細車架）。
        const sc = farScale, bike = this.era === 0, kind = this.era === 0 ? 'bicycle' : this.era === 1 ? 'vespa' : 'scooter';
        const rk = this.rides.get(kind);
        this.p.set(ps.x, ps.y, ps.z);
        rides++;
        if (rk) {
          this.m4.compose(this.p, this.q, this.s.set(sc, sc, sc));
          for (const im of rk.meshes) im.setMatrixAt(rk.n, this.m4);
          for (const im of rk.paint) im.setColorAt(rk.n, this.col.set(rideColors[hash2(k, this.era, 7) % rideColors.length]));
          rk.n++;
        } else {
          this.m4.compose(this.p, this.q, this.s.set(sc * (bike ? 0.35 : 1), sc, sc));
          this.rideBody.setMatrixAt(nb, this.m4);
          this.rideBody.setColorAt(nb, this.col.set(rideColors[hash2(k, this.era, 7) % rideColors.length]));
          nb++;
        }
        const act = this.byPerson.get(k);
        if (act) {
          // 近景（2026-12-03）：玩具人物坐上座墊。骨盆放在「座墊頂 + 屁股厚度」的高度，前後對齊座墊
          const fit = SEAT_FIT[kind], fx = Math.sin(ps.heading), fz = Math.cos(ps.heading);
          const sh = dist.get(k)! < SHADOW_M;
          act.root.traverse(o => { const m = o as THREE.Mesh; if (m.isMesh) m.castShadow = sh; });
          this.drive(act, { ...ps, x: ps.x + fx * fit.z, y: ps.y + fit.top + HIP_PAD - (LEG[act.type] ?? 0.76), z: ps.z + fz * fit.z, clip: fit.clip }, dt);
          continue;
        }
        if (rk) this.p.y += rk.seat * sc;
        // [舊代碼備查 2026-12-03] this.rideMan.setMatrixAt(nr, this.m4); this.rideMan.setColorAt(nr, 上衣顏色);（只有一組騎士）
        this.m4.compose(this.p, this.q, this.s.set(sc, sc, sc));
        const [shirtC, pantsC] = clothesOf(this.era, k);
        for (const im of [this.rideShirt, this.ridePants, this.rideSkin, this.rideHair]) im.setMatrixAt(nr, this.m4);
        this.rideShirt.setColorAt(nr, this.col.set(shirtC));
        this.ridePants.setColorAt(nr, this.col.set(pantsC));
        nr++; continue;
      }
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
        // [舊代碼備查 2026-12-02] 原本只有一組：for (const im of this.mid) im.setMatrixAt(nm, …)；S6 依性別挑男、女簡模
        const female = this.midSets.length > 1 && (k >= EXTRA_ID ? k % 2 === 1 : this.female ? this.female[k] === 1 : hash2(k, 0, 77) % 2 === 0);
        const set = this.midSets[female ? 1 : 0];
        for (const im of set.meshes) im.setMatrixAt(set.n, this.m4);
        const [sc, pc] = clothesOf(this.era, k);
        for (const im of set.shirt) im.setColorAt(set.n, this.col2.set(sc));
        for (const im of set.pants) im.setColorAt(set.n, this.col2.set(pc));
        set.n++; nm++;
      } else {
        this.m4.compose(this.p, this.q, this.s.set(farScale, farScale, farScale));
        this.far.setMatrixAt(nf, this.m4);
        this.far.setColorAt(nf, this.col.set(ACT_COLOR[cur[k * SNAP_STRIDE + 2]] ?? '#ccc'));
        nf++;
      }
    }
    this.far.count = nf; this.far.instanceMatrix.needsUpdate = true;
    if (this.far.instanceColor) this.far.instanceColor.needsUpdate = true;
    for (const set of this.midSets) {
      for (const im of set.meshes) { im.count = set.n; im.instanceMatrix.needsUpdate = true; if (im.instanceColor) im.instanceColor.needsUpdate = true; }
      set.n = 0;
    }
    // [舊代碼備查 2026-12-03] for (const im of [this.rideBody, this.rideMan]) { im.count = nr; … }（車和騎士共用一個計數）
    this.rideBody.count = nb;
    for (const im of [this.rideShirt, this.ridePants, this.rideSkin, this.rideHair]) im.count = nr;
    for (const im of [this.rideBody, this.rideShirt, this.ridePants, this.rideSkin, this.rideHair]) { im.instanceMatrix.needsUpdate = true; if (im.instanceColor) im.instanceColor.needsUpdate = true; }
    for (const rk of this.rides.values()) {
      for (const im of rk.meshes) { im.count = rk.n; im.instanceMatrix.needsUpdate = true; if (im.instanceColor) im.instanceColor.needsUpdate = true; }
      rk.n = 0;
    }
    if (this.petTpl.size) this.updatePets(camera, dt);
    // [舊代碼備查 2026-12-03] this.rideCount = nr; this.visible = this.byPerson.size + nm + nf + nr;（騎車的近景演員會被算兩次）
    this.nearCount = this.byPerson.size; this.midCount = nm; this.rideCount = rides; this.visible = this.byPerson.size + nm + nf + nr;
  }

  // easeMoves：起步停步過渡（SPEC V2.4 第 12.2.1 節，1× 與暫停時用）。
  // 比喻：開車起步踩油門、到站前慢慢煞車，而不是瞬間從 0 變全速。
  // 原理：每個人有一個「畫面位置」追著模擬的目標位置跑，速度受三個上限限制，取最小值：
  //   1. 加速度上限：0.5 秒內從 0 加到巡航速度（a = 巡航速度 ÷ 0.5）。
  //   2. 巡航速度：走路中就是這一趟的速度，不追趕。
  //   3. 煞車上限 √(2·a·剩餘距離)：用等加速度公式 v² = 2·a·d 倒推「離目標這麼近時最多還能多快」，到站時速度剛好降到 0。
  // 為什麼不用追趕：加速 0.5 秒會落後 0.25 秒的路（½·v·0.5），到站減速 0.5 秒剛好吃掉同樣 0.25 秒的路，兩者抵銷。
  // 出發前若要轉超過約 40°，先原地轉身再起步；到站後轉向站位的面向。
  // 落後超過 40 公尺（進出室內、讀檔）或從來沒走過（原地做事的人換站位）就直接換位，維持原本 1× 的行為。
  // 自學關鍵字：kinematic equations、braking distance、rate limiter、angle wrapping。
  private easeMoves(poses: Map<number, Pose>, dt: number): void {
    for (const k of this.ease.keys()) if (!poses.has(k)) this.ease.delete(k);
    for (const [k, ps] of poses) {
      const e = this.ease.get(k);
      if (!e) { this.ease.set(k, { x: ps.x, z: ps.z, v: 0, cruise: ps.speed, h: ps.heading, ride: !!ps.ride }); continue; }
      const moving = ps.speed > 0.2;
      if (moving) { e.cruise = ps.speed; e.ride = !!ps.ride; }
      const dx = ps.x - e.x, dz = ps.z - e.z, dist = Math.hypot(dx, dz);
      if (dist > SNAP_M || (e.cruise <= 0.2 && !moving)) {
        e.x = ps.x; e.z = ps.z; e.v = moving ? ps.speed : 0; e.h = ps.heading; e.ride = !!ps.ride;
        continue;   // 直接換位，pose 不變
      }
      if (dist < 0.02 && !moving) {
        // 已經到站：慢慢轉向站位的面向，動作照站位的（聊天、顧攤…）
        e.v = 0; e.h = turnToward(e.h, ps.heading, TURN_RATE * dt);
        poses.set(k, { ...ps, heading: e.h });
        continue;
      }
      // 還在路上：先轉身，再依三個上限決定這一幀的速度
      const want = dist > 0.05 ? Math.atan2(dx, dz) : ps.heading;
      e.h = turnToward(e.h, want, TURN_RATE * dt);
      const acc = e.cruise / EASE_S;
      const facing = Math.abs(angleDiff(e.h, want)) < 0.7;
      const vCap = moving ? ps.speed : e.cruise;
      e.v = (e.v < 0.2 && !facing) ? 0 : Math.min(e.v + acc * dt, vCap, Math.sqrt(2 * acc * dist));
      const step = Math.min(dist, e.v * dt);
      if (dist > 0) { e.x += dx / dist * step; e.z += dz / dist * step; }
      const y = heightAt(this.map, e.x, e.z) + (ps.y - heightAt(this.map, ps.x, ps.z));
      poses.set(k, { ...ps, x: e.x, y, z: e.z, heading: e.h, speed: e.v, ride: e.ride,
        clip: e.v < 0.2 ? 'idle' : ps.clip === 'run' ? 'run' : WALK_LIKE.has(ps.clip) ? ps.clip : 'walk' });   // 牽狗、挑擔照原本的動作（S6）
    }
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
        heading: Math.atan2(dx, dz), clip: ps.clip === 'run' ? 'run' : WALK_LIKE.has(ps.clip) ? ps.clip : 'walk', speed: Math.max(ps.speed, 1.6) });
      // [舊代碼備查 2026-12-02] 原本 clip: ps.speed > 4 ? 'run' : 'walk'；V2.4 改成只有避難（walker 已標 run）才跑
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
      // [舊代碼備查 2026-12-02] 原本 act.acts[ps.clip]（建立演員時就建好全部動作）；S6 改成用到才從動作庫建
      const next = this.action(act, ps.clip);
      next.reset().play();
      if (act.clip) this.action(act, act.clip).crossFadeTo(next, 0.3, false); else next.setEffectiveWeight(1);
      // 每個人的動作起點錯開，同一圈的人不會整齊劃一地動
      next.time = (act.who * 0.37) % next.getClip().duration;
      act.clip = ps.clip;
    }
    // 走路、跑步依速度調播放速度（真實步行約 1.4 公尺／秒），其他動作照原速
    const v = ps.speed;
    // [舊代碼備查 2026-12-02] 原本只看 ps.clip === 'walk'；S6 牽狗、挑擔、牽小孩也照走路速度播
    // 踩踏板（2026-12-03）：腳踏車約 4 公尺／秒時踩一圈的速度是原速，停下來時幾乎不踩
    act.mixer.timeScale = WALK_LIKE.has(ps.clip) ? Math.min(3, Math.max(0.6, v / 1.4)) : ps.clip === 'run' ? Math.min(3, Math.max(0.8, v / 4))
      : ps.clip === 'ride' ? Math.min(2, Math.max(0.15, v / 4)) : 1;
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
