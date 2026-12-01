import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { ResidentView, Snapshot } from '../sim/snapshot.ts';
import { Act, FP, GRID } from '../sim/types.ts';
import { MAX_POP } from '../sim/world.ts';
import { cellX, cellZ, fpToWorld, mmToY } from './terrain.ts';

// 每一家的衣服顏色（同一間房子同色，遠看就分得出是一家人）
// [舊代碼備查 2026-12-01] 第 6-3 段起衣服顏色依時代換一組（ERA_CLOTHES），這組改當農耕時代的配色。
// const SHIRTS = ['#a6493a', '#3f6a8f', '#c29a3b', '#5d7d4a', '#7a4f7f', '#b06a3a', '#4f7c7a', '#8a3f55', '#6b6f3a', '#3f4f7f'];
// 時代服裝（第 6-3 段）：每個時代一組上衣色（同一家人仍同色）、一個褲子色，以及大人戴的帽子。
// 帽子種類：0 沒有、1 斗笠、2 鴨舌帽、3 工程帽、4 太空頭盔。[時代][0 = 務農、1 = 在工作場所上班]
const ERA_CLOTHES: { shirts: string[]; pants: string; hat: [number, number]; cap: string }[] = [
  { shirts: ['#7a5a3a', '#8a6a45', '#6b4f33', '#9a7a50', '#5e4a36', '#84603c'], pants: '#4a3a2a', hat: [0, 0], cap: '#000' },             // 石器：獸皮與麻布
  { shirts: ['#a6493a', '#3f6a8f', '#c29a3b', '#5d7d4a', '#7a4f7f', '#b06a3a', '#4f7c7a', '#8a3f55', '#6b6f3a', '#3f4f7f'], pants: '#4a3f33', hat: [1, 0], cap: '#000' }, // 農耕：染布，下田戴斗笠
  { shirts: ['#4a4f5a', '#6b5a48', '#5a3f3a', '#3f4a3f', '#7a6a55', '#2f3a4f'], pants: '#2e2a28', hat: [2, 2], cap: '#4a4238' },            // 工業：深色羊毛，人人戴鴨舌帽
  { shirts: ['#d94f3a', '#3f7fd9', '#f0c040', '#4fae6a', '#e0e0e0', '#9a5fd0', '#ff8a3a'], pants: '#2f3f6a', hat: [2, 3], cap: '#c0392b' }, // 現代：鮮豔上衣、牛仔褲；工程師戴工程帽
  { shirts: ['#e8ecf0', '#c8d0da', '#4fb8c8', '#dfe6ee', '#8fa8c0'], pants: '#cfd6de', hat: [2, 4], cap: '#3f7fd9' },                        // 太空：白與銀；科學家戴頭盔
];
const HAT_COLORS = ['#000', '#c8a85a', '', '#f2c230', '#bfe6ff']; // 鴨舌帽的顏色依時代（ERA_CLOTHES.cap）
const SKINS = ['#e8c09a', '#d6a57c', '#c18a62', '#f0cfae'];

// Figure：一個居民的「骨架」。只有空的節點（Object3D），不含模型；
// 動畫照樣轉這些節點，最後把每個部位節點的世界矩陣抄進 InstancedMesh，40 個人每種部位只要一次繪製。
// 關節點放在肩膀與髖部，旋轉時才像在擺動。
class Figure {
  root = new THREE.Group();     // 位置與朝向
  body = new THREE.Group();     // 上半身（彎腰時轉這個）
  head = new THREE.Group();
  armL = new THREE.Group(); armR = new THREE.Group();
  legL = new THREE.Group(); legR = new THREE.Group();
  // 各部位的錨點：模型實際畫在這些位置
  torsoA = new THREE.Object3D(); skullA = new THREE.Object3D(); hairA = new THREE.Object3D();
  armLA = new THREE.Object3D(); armRA = new THREE.Object3D(); legLA = new THREE.Object3D(); legRA = new THREE.Object3D();
  sack = new THREE.Object3D();
  hatA = new THREE.Object3D();   // 帽子錨點（第 6-3 段），掛在頭上
  hat = -1; look = '';          // 目前戴哪種帽子、目前衣服配色的鍵（變了才重設顏色）
  bubble: THREE.Sprite;
  phase = Math.random() * 6;
  yaw = 0;
  px = 0; pz = 0; py = 0;        // 上一幀的位置，用來算走了多遠
  lookT = 0;                      // 抬頭動作的混合比例 0..1，平滑進出

  constructor(r: ResidentView) {
    const kid = r.age < 14;
    this.torsoA.position.y = 0.1;
    this.body.position.y = 0.2; this.body.add(this.torsoA);
    this.hairA.rotation.x = -0.25;
    this.hatA.position.y = 0.04;
    this.head.position.y = 0.27; this.head.add(this.skullA, this.hairA, this.hatA);
    this.body.add(this.head);
    // 手腳的模型中心在關節下方半根的位置
    this.armLA.position.y = -0.05 - 0.024; this.armRA.position.y = -0.05 - 0.024;
    this.legLA.position.y = -0.06 - 0.03; this.legRA.position.y = -0.06 - 0.03;
    this.armL.position.set(0.1, 0.19, 0); this.armL.add(this.armLA);
    this.armR.position.set(-0.1, 0.19, 0); this.armR.add(this.armRA);
    this.body.add(this.armL, this.armR);
    this.legL.position.set(0.04, 0.2, 0); this.legL.add(this.legLA);
    this.legR.position.set(-0.04, 0.2, 0); this.legR.add(this.legRA);
    // 扛在胸前的麥子袋
    this.sack.scale.set(1.2, 0.9, 0.9); this.sack.position.set(0, 0.12, 0.1);
    this.body.add(this.sack);
    this.root.add(this.body, this.legL, this.legR);
    this.root.scale.setScalar(kid ? 1.0 : 1.35); // 比例略為放大，遠看也認得出動作
    this.bubble = new THREE.Sprite(new THREE.SpriteMaterial({ transparent: true, depthTest: false, alphaTest: 0.1 })); // alphaTest：透明的角落直接不畫，泡泡才不會變成灰色方塊
    this.bubble.scale.set(0.42, 0.42, 1); this.bubble.position.y = 0.8; this.bubble.visible = false;
    this.bubble.renderOrder = 10;
    this.root.add(this.bubble);
  }
}

// brimmed：帽頂（半球）加帽緣合成一個幾何體；z 是帽緣往前伸的距離（鴨舌帽的帽舌）。
// mergeGeometries 要求每個幾何體有同樣的屬性，球與方塊、圓柱都有 position、normal、uv 與索引，可以直接合。
function brimmed(top: THREE.BufferGeometry, brim: THREE.BufferGeometry, z: number): THREE.BufferGeometry {
  brim.translate(0, 0.004, z);
  return mergeGeometries([top, brim], false)!;
}

// 身體部位表（表驅動）：每種部位一個 InstancedMesh。per = 每人幾個（手腳各 2），anchors 取出該部位的錨點。
interface Part { mesh: THREE.InstancedMesh; per: number; anchors: (f: Figure) => THREE.Object3D[]; hat?: number } // hat：帽子部位只畫給戴這種帽子的人

const LOAD_COLORS = [new THREE.Color('#d9b25a'), new THREE.Color('#7a5532'), new THREE.Color('#5a8fb8')];

// 表情泡泡：用 canvas 畫字，做成貼圖給 Sprite（永遠面向鏡頭的平面）
const bubbleCache = new Map<string, THREE.Texture>();
function bubbleTex(text: string, color: string): THREE.Texture {
  const key = text + color;
  let t = bubbleCache.get(key);
  if (t) return t;
  const cv = document.createElement('canvas'); cv.width = cv.height = 128;
  const g = cv.getContext('2d')!;
  g.fillStyle = 'rgba(255,250,240,0.94)'; g.beginPath(); g.arc(64, 56, 46, 0, 7); g.fill();
  g.beginPath(); g.moveTo(52, 96); g.lineTo(64, 122); g.lineTo(76, 96); g.fill();
  g.fillStyle = color; g.font = 'bold 60px "Segoe UI Symbol", "Microsoft JhengHei", sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(text, 64, 60);
  t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace;
  bubbleCache.set(key, t);
  return t;
}

// People：所有居民的模型與動畫。位置在兩張快照之間內插，動作完全由程式計算（程序動畫，procedural animation）。
export class People {
  group = new THREE.Group();
  figures: Figure[] = [];
  private parts!: Record<'torso' | 'skull' | 'hair' | 'arm' | 'leg' | 'sack' | 'straw' | 'cap' | 'hard' | 'helm', Part>;
  private h: Int32Array;
  private plaza: number;
  private ring: THREE.Mesh;
  selected = -1;

  constructor(residents: ResidentView[], h: Int32Array, plaza: number) {
    this.h = h; this.plaza = plaza;
    // 第 6 階段人口會從 204 長到最多 MAX_POP（402）：InstancedMesh 一開始就配足上限的容量，
    // 實際要畫幾個由 mesh.count 控制（多出來的實例不送進 GPU），新生兒出現時才補上骨架與顏色。
    // [舊代碼備查 2026-12-01] 原本容量 = 開局人數，人口不會超過開局，所以不用預留。
    // const n = residents.length;
    const n = Math.max(MAX_POP, residents.length);
    // 所有部位共用一個白色材質，顏色改由每個實例的 instanceColor 決定
    const mat = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.85 });
    const make = (geo: THREE.BufferGeometry, per: number, anchors: (f: Figure) => THREE.Object3D[], hat?: number, own?: THREE.Material): Part => {
      const mesh = new THREE.InstancedMesh(geo, own ?? mat, n * per);
      mesh.count = 0; // 由 addFigures 依實際人數調高
      mesh.castShadow = true;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.frustumCulled = false; // 實例會到處走，用整體包圍盒裁切會誤判
      this.group.add(mesh);
      return { mesh, per, anchors, hat };
    };
    this.parts = {
      // 面數依畫面上的實際大小取：近拉時一顆頭只有十幾個像素，8×6 段已經看起來是圓的（200 人時省下約 60% 的三角形）
      torso: make(new THREE.CapsuleGeometry(0.075, 0.13, 2, 7), 1, f => [f.torsoA]),
      skull: make(new THREE.SphereGeometry(0.068, 8, 6), 1, f => [f.skullA]),
      hair: make(new THREE.SphereGeometry(0.071, 8, 4, 0, Math.PI * 2, 0, Math.PI * 0.55), 1, f => [f.hairA]),
      arm: make(new THREE.CapsuleGeometry(0.024, 0.1, 1, 4), 2, f => [f.armLA, f.armRA]),
      leg: make(new THREE.CapsuleGeometry(0.03, 0.12, 1, 5), 2, f => [f.legLA, f.legRA]),
      sack: make(new THREE.SphereGeometry(0.075, 6, 4), 1, f => [f.sack]),
      // 帽子（第 6-3 段）：每種一個 InstancedMesh，沒戴的人寫入縮放 0 的矩陣。帽緣用 mergeGeometries 和帽頂合成一個幾何體。
      straw: make(new THREE.CylinderGeometry(0.015, 0.14, 0.065, 10), 1, f => [f.hatA], 1),
      cap: make(brimmed(new THREE.SphereGeometry(0.074, 8, 4, 0, Math.PI * 2, 0, Math.PI / 2), new THREE.BoxGeometry(0.1, 0.01, 0.07), 0.07), 1, f => [f.hatA], 2),
      hard: make(brimmed(new THREE.SphereGeometry(0.082, 8, 4, 0, Math.PI * 2, 0, Math.PI / 2), new THREE.CylinderGeometry(0.1, 0.1, 0.012, 10), 0), 1, f => [f.hatA], 3),
      helm: make(new THREE.SphereGeometry(0.115, 10, 8), 1, f => [f.hatA], 4,
        new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.05, metalness: 0.2, transparent: true, opacity: 0.4, depthWrite: false })),
      // [舊代碼備查 2026-12-01] 原本頭 12×10 段、軀幹 4×8、手腳 3×6；40 人時無所謂，204 人時居民占全場約 20 萬個三角形。
      // torso (0.075, 0.13, 4, 8)、skull (12, 10)、hair (12, 8)、arm (3, 6)、leg (3, 6)、sack (8, 6)
    };
    this.addFigures(residents);
    this.ring = new THREE.Mesh(new THREE.RingGeometry(0.28, 0.36, 32), new THREE.MeshBasicMaterial({ color: '#ffd27a', transparent: true, opacity: 0.9, depthTest: false }));
    this.ring.rotation.x = -Math.PI / 2; this.ring.visible = false; this.ring.renderOrder = 9;
    this.group.add(this.ring);
  }

  // addFigures：替還沒有骨架的居民（開局全部、之後是新生兒）建立骨架與各部位顏色，並把每種部位的繪製數量調到目前人數。
  // 顏色寫在 instanceColor 裡，同一個位置之後換人（過世者的位置給新生兒）不會重設，和第 5 階段一樣。
  private addFigures(residents: ResidentView[]): void {
    const hairs = ['#2b1d14', '#4a3020', '#1c1c1c', '#6b4a2b', '#8c8070'];
    const c = new THREE.Color();
    for (let i = this.figures.length; i < residents.length; i++) {
      const r = residents[i];
      const f = new Figure(r);
      this.figures.push(f);
      this.group.add(f.root);
      const shirt = ERA_CLOTHES[1].shirts[r.home % ERA_CLOTHES[1].shirts.length]; // 只是初值，dress() 會依時代重設
      this.parts.torso.mesh.setColorAt(i, c.set(shirt));
      this.parts.arm.mesh.setColorAt(i * 2, c); this.parts.arm.mesh.setColorAt(i * 2 + 1, c);
      this.parts.skull.mesh.setColorAt(i, c.set(SKINS[r.id % SKINS.length]));
      this.parts.hair.mesh.setColorAt(i, c.set(r.age > 52 ? hairs[4] : hairs[r.id % 4]));
      this.parts.leg.mesh.setColorAt(i * 2, c.set('#4a3f33')); this.parts.leg.mesh.setColorAt(i * 2 + 1, c);
      this.parts.sack.mesh.setColorAt(i, c.set('#d9b25a'));
    }
    for (const part of Object.values(this.parts)) {
      part.mesh.count = this.figures.length * part.per;
      if (part.mesh.instanceColor) part.mesh.instanceColor.needsUpdate = true;
    }
  }

  // dress：依時代與職業決定每個人的上衣、褲子與帽子；只有配色鍵變了才重寫顏色（換時代、換工作、長大、搬家時）。
  // 為什麼不每幀重寫：402 人 × 7 個部位的顏色上傳到 GPU 不便宜，大部分時間沒有人換衣服。
  private dress(cur: Snapshot): void {
    const era = ERA_CLOTHES[cur.era];
    const c = new THREE.Color();
    let dirty = false;
    cur.residents.forEach((r, i) => {
      const f = this.figures[i];
      const hat = r.age < 14 ? 0 : era.hat[r.workplace >= 0 ? 1 : 0];
      const look = `${cur.era}.${r.home}.${hat}`;
      if (look === f.look) return;
      f.look = look; f.hat = hat; dirty = true;
      const shirt = era.shirts[r.home % era.shirts.length];
      this.parts.torso.mesh.setColorAt(i, c.set(shirt));
      this.parts.arm.mesh.setColorAt(i * 2, c); this.parts.arm.mesh.setColorAt(i * 2 + 1, c);
      this.parts.leg.mesh.setColorAt(i * 2, c.set(era.pants)); this.parts.leg.mesh.setColorAt(i * 2 + 1, c);
      if (hat === 2) this.parts.cap.mesh.setColorAt(i, c.set(era.cap));
      else if (hat > 0) this.parts[(['', 'straw', '', 'hard', 'helm'] as const)[hat] as 'straw'].mesh.setColorAt(i, c.set(HAT_COLORS[hat]));
    });
    if (dirty) for (const part of Object.values(this.parts)) if (part.mesh.instanceColor) part.mesh.instanceColor.needsUpdate = true;
  }

  private worldPos(r: ResidentView, out: THREE.Vector3): THREE.Vector3 {
    const fx = r.x / FP - 0.5, fz = r.y / FP - 0.5;
    // 地面高度：在所在格與相鄰格之間雙線性內插，走上坡時才會平順
    const x0 = Math.max(0, Math.min(GRID - 2, Math.floor(fx))), z0 = Math.max(0, Math.min(GRID - 2, Math.floor(fz)));
    const tx = Math.min(1, Math.max(0, fx - x0)), tz = Math.min(1, Math.max(0, fz - z0));
    const hh = (i: number) => this.h[i] > 50000 ? this.h[z0 * GRID + x0] : this.h[i];
    const a = hh(z0 * GRID + x0), b = hh(z0 * GRID + x0 + 1), c = hh((z0 + 1) * GRID + x0), d = hh((z0 + 1) * GRID + x0 + 1);
    const y = (a * (1 - tx) + b * tx) * (1 - tz) + (c * (1 - tx) + d * tx) * tz;
    return out.set(fpToWorld(r.x), mmToY(y), fpToWorld(r.y));
  }

  // update：每一幀呼叫。prev / cur 是最近兩張快照，alpha 是兩者之間的進度（0..1），camYaw 是鏡頭的水平角度。
  update(prev: Snapshot, cur: Snapshot, alpha: number, dt: number, time: number, camYaw: number, fast: boolean): void {
    const a = new THREE.Vector3(), b = new THREE.Vector3();
    const plaza = new THREE.Vector3(cellX(this.plaza % GRID), 0, cellZ((this.plaza / GRID) | 0));
    if (cur.residents.length > this.figures.length) this.addFigures(cur.residents);
    this.dress(cur);
    cur.residents.forEach((r, i) => {
      const f = this.figures[i];
      const p = prev.residents[i] ?? r; // 剛出生、上一張快照還沒有這個人：直接用這一張的位置
      // 睡覺、在工作場所裡上班的人都在屋內，不畫
      const asleep = !r.alive || ((r.act === Act.Sleep || r.act === Act.Work || r.act === Act.Shelter) && !r.moving && !r.looking);
      f.root.visible = !asleep;
      if (asleep) return;
      f.root.scale.setScalar(r.age < 14 ? 0.75 + r.age * 0.018 : 1.35); // 小孩會長大（出生時最小）
      this.worldPos(p, a); this.worldPos(r, b);
      a.lerp(b, fast ? 1 : alpha);
      // 涉水：水面高於地面時，身體往下沉一點
      const cell = ((r.y / FP) | 0) * GRID + ((r.x / FP) | 0);
      const wade = Math.min(0.18, mmToY(cur.w[cell]) * 0.6);
      const moved = Math.hypot(a.x - f.px, a.z - f.pz);
      f.root.position.set(a.x, a.y - wade, a.z);

      // 朝向：有在移動就面向前進方向；聊天面向廣場中心；抬頭時面向鏡頭
      let targetYaw = f.yaw;
      if (moved > 0.002) targetYaw = Math.atan2(a.x - f.px, a.z - f.pz);
      else if (r.act === Act.Chat && !r.moving) targetYaw = Math.atan2(plaza.x - a.x, plaza.z - a.z);
      f.lookT += ((r.looking ? 1 : 0) - f.lookT) * Math.min(1, dt * 5);
      if (r.looking) targetYaw = camYaw;
      let dy = targetYaw - f.yaw;
      while (dy > Math.PI) dy -= Math.PI * 2;
      while (dy < -Math.PI) dy += Math.PI * 2;
      f.yaw += dy * Math.min(1, dt * 8);
      f.root.rotation.y = f.yaw;
      f.px = a.x; f.pz = a.z;

      // 走路：依實際移動距離推進步伐相位，速度越快擺得越快；逃難時跨大步
      const walking = moved > 0.002 && !fast;
      if (walking) f.phase += moved * (r.act === Act.Flee ? 30 : 38);
      const swing = walking ? Math.sin(f.phase) * (r.act === Act.Flee ? 0.9 : 0.6) : 0;
      f.legL.rotation.x = swing; f.legR.rotation.x = -swing;

      const doing = !r.moving && !walking;
      const carrying = r.carry > 0 || r.load > 0;
      let bend = 0, armL = -swing * 0.8, armR = swing * 0.8, headPitch = 0, headYaw = 0, bob = walking ? Math.abs(Math.sin(f.phase)) * 0.025 : 0;
      if (carrying) { armL = armR = -1.25; bend = 0.15; }                         // 扛著袋子：手往前抱、身體前傾
      if (r.act === Act.Flee) { armL = -2.6 + Math.sin(f.phase * 2) * 0.4; armR = -2.6 - Math.sin(f.phase * 2) * 0.4; bend = 0.1; }
      if (doing) {
        const t = time + i * 0.7;
        if (r.act === Act.Harvest) { bend = 0.75 + Math.sin(t * 5) * 0.2; armL = armR = -1.1 + Math.sin(t * 5) * 0.5; }
        else if (r.act === Act.Defend) { armL = armR = -2.8 + Math.sin(t * 2) * 0.1; headPitch = -0.1; } // 守衛：舉起雙手站崗
        else if (r.act === Act.Build || r.act === Act.Chop || r.act === Act.Dig) { bend = 0.3; armR = -2.2 + Math.max(0, Math.sin(t * 6)) * 1.6; armL = -0.6; } // 揮槌子、斧頭、鋤頭
        else if (r.act === Act.Sow) { bend = 0.55; armR = -0.8 + Math.sin(t * 6) * 0.6; armL = -0.3; }
        else if (r.act === Act.Eat) { armR = -2.0 + Math.max(0, Math.sin(t * 3)) * 0.7; headPitch = 0.15; }
        else if (r.act === Act.Chat) { headPitch = Math.sin(t * 4) * 0.12; armR = -0.6 - Math.max(0, Math.sin(t * 2.3)) * 0.9; headYaw = Math.sin(t * 0.9) * 0.4; }
        else if (r.act === Act.Wander || r.act === Act.Idle) { headYaw = Math.sin(t * 0.8) * 0.7; }
      }
      // 抬頭看玻璃外：頭往後仰、身體微微後傾，手垂下
      headPitch = headPitch * (1 - f.lookT) - 0.75 * f.lookT;
      bend = bend * (1 - f.lookT) - 0.12 * f.lookT;
      armL = armL * (1 - f.lookT); armR = armR * (1 - f.lookT);
      f.body.rotation.x = bend;
      f.body.position.y = 0.2 + bob;
      f.head.rotation.set(headPitch, headYaw * (1 - f.lookT), 0);
      f.armL.rotation.x = armL; f.armR.rotation.x = armR;
      f.sack.visible = carrying;

      // 表情泡泡：只在近距離有意義的時刻出現
      let bubble: [string, string] | null = null;
      if (r.looking) bubble = ['!', '#c0392b'];
      else if (r.act === Act.Flee) bubble = ['!!', '#c0392b'];
      else if (r.hunger > 900) bubble = ['餓', '#b9770e'];
      else if (r.act === Act.Chat && doing && Math.sin(time * 0.7 + i) > 0.6) bubble = ['♪', '#2e86c1'];
      f.bubble.visible = !!bubble && !fast;
      if (bubble) (f.bubble.material as THREE.SpriteMaterial).map = bubbleTex(bubble[0], bubble[1]);
    });

    this.syncInstances(cur);

    if (this.selected >= 0 && this.figures[this.selected].root.visible) {
      const f = this.figures[this.selected];
      this.ring.visible = true;
      this.ring.position.set(f.root.position.x, f.root.position.y + 0.03, f.root.position.z);
      this.ring.scale.setScalar(1 + Math.sin(time * 4) * 0.08);
    } else this.ring.visible = false;
  }

  // syncInstances：把每個人各部位錨點的世界矩陣抄進對應的 InstancedMesh；睡著或沒扛東西的部位寫入縮放為 0 的矩陣（等於不畫）。
  private syncInstances(cur?: Snapshot): void {
    const zero = new THREE.Matrix4().makeScale(0, 0, 0);
    // 扛的東西依種類換顏色：麥子金黃、柴是木頭色、水是藍色
    if (cur) {
      const sack = this.parts.sack.mesh;
      cur.residents.forEach((r, i) => sack.setColorAt(i, LOAD_COLORS[r.carry > 0 ? 0 : r.loadKind === 1 ? 1 : 2]));
      if (sack.instanceColor) sack.instanceColor.needsUpdate = true;
    }
    this.figures.forEach(f => f.root.updateMatrixWorld(true));
    for (const part of Object.values(this.parts)) {
      this.figures.forEach((f, i) => {
        part.anchors(f).forEach((a, k) => {
          const show = f.root.visible && (a !== f.sack || f.sack.visible) && (part.hat === undefined || part.hat === f.hat);
          part.mesh.setMatrixAt(i * part.per + k, show ? a.matrixWorld : zero);
        });
      });
      part.mesh.instanceMatrix.needsUpdate = true;
    }
  }

  // pick：射線點選，回傳被點到的居民編號，沒點到回傳 -1。InstancedMesh 的命中結果會帶 instanceId，除以每人部位數就是居民編號。
  pick(ray: THREE.Raycaster): number {
    const list = Object.values(this.parts);
    // InstancedMesh 的射線檢測會先用整體包圍球過濾；居民一直在走，包圍球要先重算，不然會點不到
    list.forEach(p => p.mesh.computeBoundingSphere());
    const hits = ray.intersectObjects(list.map(p => p.mesh), false);
    for (const h of hits) {
      const part = list.find(p => p.mesh === h.object);
      if (part && h.instanceId !== undefined) {
        const id = Math.floor(h.instanceId / part.per);
        if (this.figures[id].root.visible) return id;
      }
    }
    return -1;
  }

  position(id: number): THREE.Vector3 { return this.figures[id].root.position; }
}
