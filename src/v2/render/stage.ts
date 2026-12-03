// V2 舞台：渲染器、透視鏡頭、地圖式鏡頭控制、日夜光線、霧、畫質檔，以及混合視角（SPEC 第 3.4 節）。
// 混合視角：鏡頭 300 公尺內是寫實街景；越拉越遠，移軸景深（tilt-shift，讓畫面像微縮模型的模糊效果）慢慢加強；
// 1,800 公尺以上玻璃球、書桌、房間浮現，整座台北變成桌上的模型。
import * as THREE from 'three';
import { MapControls } from 'three/examples/jsm/controls/MapControls.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { HorizontalTiltShiftShader } from 'three/examples/jsm/shaders/HorizontalTiltShiftShader.js';
import { VerticalTiltShiftShader } from 'three/examples/jsm/shaders/VerticalTiltShiftShader.js';
import { CELL_M, DAYS_PER_YEAR, MAP_H, MAP_W, TICKS_PER_DAY } from '../sim/consts.ts';
import { NIGHT_MARKET } from '../sim/layout.ts';
import type { TaipeiMap } from '../sim/mapgen.ts';
import { eraOfYear } from '../sim/city.ts';
import { eraTerrain, eraTerrainKey } from '../sim/mapgen.ts';
import { Traffic } from './traffic.ts';
import { Landmarks } from './landmarks.ts';
import { PoliceChase, Vignettes } from './vignettes.ts';
import { Crowd } from './crowd.ts';
import { EventView } from './events.ts';
import { DisasterView } from './disaster.ts';
import { Scenery } from './scenery.ts';
import { SITE_RUBBLE, type Static } from '../sim/world.ts';
import { NearHouses } from './nearHouses.ts';
import { Globe } from './globe.ts';
import { EXTRA_ID, People } from './people.ts';
import { Props } from './props.ts';
// [舊代碼備查 2026-12-02] import { Room } from './room.ts';（玻璃球、書桌、房間；S7 依 SPEC V2.4 第 3.4 節拿掉，改成 sky.ts 的天空與雲海，room.ts 刪除，舊檔見 git 紀錄）
import { Sky } from './sky.ts';
import { heightAt, Terrain } from './terrain.ts';
import { SPECIES, TownView, type Species } from './town.ts';

export type Quality = 'low' | 'mid' | 'high';
// 畫質表（SPEC 第 12.6 節，表驅動）：像素比上限、陰影開關、陰影貼圖大小、陰影涵蓋範圍（公尺）、移軸景深、
// 環境光遮蔽 ao（2026-12-03，牆角、屋簷下、人腳邊變暗，模型感的主要來源；要多畫一次整個場景，只給高畫質）、
// 調色 grade（2026-12-03，微縮攝影的暖色、略提高飽和、四角暗角；只是一道全畫面運算，很便宜）
// [舊代碼備查 2026-12-03] 原本沒有 ao、grade 兩欄
export const QUALITY: Record<Quality, { pr: number; shadow: boolean; shadowMap: number; shadowRange: number; tilt: boolean; ao: boolean; grade: boolean; label: string }> = {
  low: { pr: 1, shadow: false, shadowMap: 1024, shadowRange: 0, tilt: false, ao: false, grade: false, label: '低' },
  mid: { pr: 1, shadow: true, shadowMap: 2048, shadowRange: 260, tilt: true, ao: false, grade: true, label: '中' },
  high: { pr: 1.5, shadow: true, shadowMap: 4096, shadowRange: 520, tilt: true, ao: true, grade: true, label: '高' },
};

// 調色（2026-12-03）：在色調輸出之後（sRGB 畫面上）做。
// 1. 飽和度：和灰階（亮度）拉開距離，sat > 1 更鮮豔。亮度用 Rec.709 的權重 0.2126、0.7152、0.0722。
// 2. 暖色：紅稍微加、藍稍微減，像微縮模型攝影常見的暖色燈光。
// 3. 暗角：離畫面中心越遠越暗（smoothstep 讓中間完全不受影響）。
// 自學關鍵字：color grading、luminance、vignette。
const GradeShader = {
  uniforms: { tDiffuse: { value: null }, sat: { value: 1.12 }, warm: { value: 0.03 }, vig: { value: 0.28 } },
  vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
  fragmentShader: `
    uniform sampler2D tDiffuse; uniform float sat; uniform float warm; uniform float vig; varying vec2 vUv;
    void main() {
      vec4 c = texture2D(tDiffuse, vUv);
      float l = dot(c.rgb, vec3(0.2126, 0.7152, 0.0722));
      vec3 col = mix(vec3(l), c.rgb, sat);
      col += vec3(warm, warm * 0.3, -warm);
      float r = distance(vUv, vec2(0.5));
      col *= 1.0 - vig * smoothstep(0.35, 0.8, r);
      gl_FragColor = vec4(clamp(col, 0.0, 1.0), c.a);
    }`,
};

// detectQuality：觸控裝置用低；偵測到獨立顯示卡用高；其他（內顯筆電）用中。
export function detectQuality(renderer: THREE.WebGLRenderer): Quality {
  if (matchMedia('(pointer: coarse)').matches) return 'low';
  const gl = renderer.getContext();
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  const name = ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : '';
  return /nvidia|geforce|rtx|gtx|radeon rx/i.test(name) ? 'high' : 'mid';
}

const MAP_X = MAP_W * CELL_M, MAP_Z = MAP_H * CELL_M;   // 地圖大小（公尺）：V2.4 是 512 × 512
// 三段視角的距離門檻（SPEC 第 3.4 節）
// [舊代碼備查 2026-12-01] 原本 { street: 300, micro: 1800, max: 16000 }，配 512 × 768 的地圖；V2.2 地圖縮小後微縮門檻跟著降
// [舊代碼備查 2026-12-02] V2.3 是 { street: 150, micro: 800, max: 8000 }。
// V2.4：全景約 700–900 公尺剛好看完整座模型台，玻璃球從 900 公尺才開始淡入（S7 拿掉玻璃球前的過渡）；最遠 3,500 公尺
// 太空的顏色：接近黑色、帶一點點藍（純黑在螢幕上會看起來像沒畫出來）
const SPACE = new THREE.Color('#03040a');
export const VIEW = { street: 150, micro: 900, max: 3500 };
// 開場與「全景」的鏡頭距離：開場先從玻璃球外看（S7 改成天空下的模型台），全景剛好看完整座模型台
// [舊代碼備查 2026-12-02] OPENING_DIST 原本 2100（從玻璃球外看）；S7 拿掉玻璃球後開場直接看天空下的整座模型台
export const OPENING_DIST = 1100, OVERVIEW_DIST = 850;
// [舊代碼備查 2026-12-02] const ROOM_COLOR = new THREE.Color('#2a211b');（拉遠時背景漸變成房間的顏色；S7 拿掉房間）

export class Stage {
  renderer: THREE.WebGLRenderer;
  scene = new THREE.Scene();
  camera: THREE.PerspectiveCamera;
  controls: MapControls;
  terrain: Terrain;
  town: TownView;
  near: NearHouses;
  props: Props;
  people: People;
  // [舊代碼備查 2026-12-02] room = new Room();
  // 玻璃球與球外的星空（2026-12-03 使用者決定裝回玻璃球）；out 是鏡頭在球外的程度 0..1
  globe = new Globe();
  private out = 0;
  skyDome = new Sky();             // 天空：太陽、月亮、星空與雲海（S7）
  quality: Quality = 'mid';
  micro = 0;                       // 微縮程度 0..1（效能面板與 HUD 用）
  tiltK = 0;                       // 目前的移軸模糊強度
  private map: TaipeiMap;
  private sun = new THREE.DirectionalLight('#fff1dc', 2.6);
  private hemi = new THREE.HemisphereLight('#c4d8ff', '#4a3d2c', 0.9);
  private fog = new THREE.Fog('#b9c7d3', 900, 4200);
  private sky = new THREE.Color();
  private bg = new THREE.Color();
  private composer: EffectComposer;
  private hTilt: ShaderPass;
  private vTilt: ShaderPass;
  private ao: GTAOPass;            // 環境光遮蔽（2026-12-03，高畫質）
  private grade: ShaderPass;       // 調色與暗角（2026-12-03，中、高畫質）

  traffic: Traffic;
  landmarks: Landmarks;
  vignettes: Vignettes;
  events: EventView;
  disaster: DisasterView;
  scenery: Scenery;
  // 鏡頭震動（T6 地震）：從 shakeAt 開始，持續 shakeMs 毫秒，強度 shakePow 公尺，線性衰減
  private shakeAt = 0; private shakeMs = 0; private shakePow = 0;
  private chase = new PoliceChase();
  private crowd: Crowd;
  hour = 12;                       // 目前遊戲鐘點（夜市開收、居民站位用）
  raining = false;                 // 環狀選單的「天氣」：下雨時光線變暗、天空變灰、畫雨絲
  follow = -1;                     // 跟拍中的居民編號，−1 表示沒有跟拍
  private rain: THREE.LineSegments;
  era = -1;                        // 目前畫面套用的年代
  private terrainKey = 0;          // 目前地形是哪個年代版本（mapgen.ts 的 eraTerrainKey）
  // 天空（S7）：真正的太陽方向（不像燈光那樣夾住高度）、夜色、遊戲日期、年份、模擬時間
  private sunTrue = new THREE.Vector3(0, 1, 0);
  private night = 0; private dayOfYear = 0; private year = 1945; private tick = 0;
  // 仰望（S7，SPEC V2.4 第 12.8 節）：鏡頭站到地面往天空看；拖曳轉方向，再按一次回到原本的視角
  gaze = false;
  private gazeYaw = 0; private gazePitch = 0.65;   // 方位（0 = 朝南）、仰角（弧度）
  private gazeSaved: { pos: THREE.Vector3; target: THREE.Vector3; fov: number } | null = null;
  private gazeDrag: { x: number; y: number } | null = null;

  private capacity: number;

  // capacity：畫面上最多幾個人（600 名居民 + 場景單元的臨時演員 + 背景路人）
  constructor(host: HTMLElement, st: Static, capacity: number) {
    const { map, town, graph } = st;
    this.capacity = capacity;
    this.map = map;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    // 統計（draw call、三角面）改成每幀手動歸零：後製有好幾道繪製，自動歸零的話只會留下最後一道的數字
    this.renderer.info.autoReset = false;
    host.appendChild(this.renderer.domElement);
    this.scene.fog = this.fog;
    this.scene.background = this.bg;

    this.camera = new THREE.PerspectiveCamera(45, 1, 2, 9000);
    this.controls = new MapControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.minDistance = 20; this.controls.maxDistance = VIEW.max;
    this.controls.maxPolarAngle = 1.3;          // 不讓鏡頭壓到水平線以下
    this.controls.zoomToCursor = true;          // 滾輪往滑鼠指的地方縮放，找東西比較快
    this.controls.listenToKeyEvents(window);    // 方向鍵平移
    // 開場：先看到天空下的整座模型台（SPEC V2.4 第 3.4 節；V2.3 時是書桌上的玻璃球）
    this.lookAt(MAP_X / 2, MAP_Z / 2, OPENING_DIST);   // [舊代碼備查 2026-12-02] 原本距離 5200（V2.3 的大地圖）

    this.sun.castShadow = true;
    this.scene.add(this.sun, this.sun.target, this.hemi);
    this.terrain = new Terrain(map);
    this.town = new TownView(map, town);
    this.near = new NearHouses(this.town);
    this.props = new Props(map, town);
    this.people = new People(map, town, capacity, graph);   // [舊代碼備查 2026-12-03] 原本沒有傳 graph（轉彎內插要知道哪裡是路）
    this.traffic = new Traffic(map, graph);
    this.landmarks = new Landmarks(map);
    this.scene.add(this.landmarks.group);
    this.vignettes = new Vignettes(st);
    this.crowd = new Crowd(map, graph);
    this.scene.add(this.vignettes.group);
    this.events = new EventView(map, town);
    this.scene.add(this.events.group);
    this.disaster = new DisasterView(map, town);   // T6：救護車、傷者、煙塵、連鎖災害、夜裡窗光
    this.disaster.lit = k => this.town.isBuilt(k) && this.town.stateOf(k) !== SITE_RUBBLE;
    this.scene.add(this.disaster.group);
    this.scenery = new Scenery(map);   // 借景地標：圓山飯店、中正紀念堂
    this.scene.add(this.scenery.group);
    // 雨絲：鏡頭目標周圍 240 公尺見方內 2,500 條短線，每幀往下掉，掉到底再從上面出現
    const rp = new Float32Array(2500 * 6);
    for (let i = 0; i < 2500; i++) {
      const x = (Math.random() - 0.5) * 240, y = Math.random() * 120, z = (Math.random() - 0.5) * 240;
      rp.set([x, y, z, x + 0.3, y - 2.2, z], i * 6);
    }
    const rg = new THREE.BufferGeometry(); rg.setAttribute('position', new THREE.BufferAttribute(rp, 3));
    this.rain = new THREE.LineSegments(rg, new THREE.LineBasicMaterial({ color: '#c8d4e0', transparent: true, opacity: 0.45 }));
    this.rain.frustumCulled = false; this.rain.visible = false;
    this.scene.add(this.rain);
    // [舊代碼備查 2026-12-02] 最後一個原本是 this.room.group（玻璃球與房間）
    this.scene.add(this.traffic.group, this.terrain.group, this.town.group, this.near.group, this.props.group, this.people.group, this.skyDome.group, this.globe.group, this.globe.space);
    // [舊代碼備查 2026-12-03] S7 的雲海（this.skyDome.clouds）不再加進場景：城市裝回玻璃球，球外是太空，不需要雲海收邊
    this.bindGaze();

    // 後製：一般繪製 → 環境光遮蔽 → 水平移軸模糊 → 垂直移軸模糊 → 色調輸出 → 調色。
    // 每一道依畫質與鏡頭距離各自開關（render 裡），全部關掉時整條後製跳過，直接畫（省 2–3 ms）。
    // [舊代碼備查 2026-12-03] 原本只有 RenderPass → 移軸 ×2 → OutputPass，模糊強度是 0 就跳過後製
    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    // GTAO（Ground Truth Ambient Occlusion）：從深度與法線估算每個像素周圍被擋住多少天光。
    // radius 是取樣半徑（公尺）：街景尺度 2.5 公尺看得出牆角與騎樓下的陰影；thickness 是物體厚度的假設，太小會漏光
    this.ao = new GTAOPass(this.scene, this.camera, 512, 512);
    this.ao.updateGtaoMaterial({ radius: 2.5, distanceExponent: 1, thickness: 3, scale: 1, samples: 12 });
    this.ao.blendIntensity = 0.85;
    this.ao.enabled = false;
    this.composer.addPass(this.ao);
    this.hTilt = new ShaderPass(HorizontalTiltShiftShader);
    this.vTilt = new ShaderPass(VerticalTiltShiftShader);
    this.hTilt.uniforms.r.value = this.vTilt.uniforms.r.value = 0.5;   // 對焦在畫面中央那條水平帶
    this.composer.addPass(this.hTilt); this.composer.addPass(this.vTilt);
    this.composer.addPass(new OutputPass());
    this.grade = new ShaderPass(GradeShader);
    this.composer.addPass(this.grade);
    window.addEventListener('resize', () => this.resize());
  }

  // loadModels：載入 Blender 精模（紅磚街屋、人物近景與中景）。缺檔或失敗都維持程式生成的模型。
  async loadModels(base: string): Promise<void> {
    await Promise.all([
      // [舊代碼備查 2026-12-02] 原本 this.near.load(base + 'house.redbrick.intact.lod0.glb')；S8 載入完好、震裂、半毀、全毀四種（Draco 壓縮）
      this.near.load(base),
      // [舊代碼備查 2026-12-02] 原本 this.people.load(base + 'human.man_mid.postwar1.lod0.glb', base + '…lod1.glb', this.capacity)；
      //   S6 改成載入 12 種玩具人物（失敗才退回寫實人物），模型清單在 people.ts 的 TOY_CAST
      this.people.load(base, this.capacity),
      this.traffic.loadModels(base),   // S6：背景車流與捷運換成 Blender 玩具車
      this.loadTrees(base),
    ]);
  }

  // loadTrees：載入四種樹的近景、遠景精模，交給 TownView 換掉佔位樹。任一檔失敗就維持佔位樹。
  private async loadTrees(base: string): Promise<void> {
    try {
      const { GLTFLoader } = await import('three/examples/jsm/loaders/GLTFLoader.js');
      const loader = new GLTFLoader();
      const mesh = async (url: string) => {
        const g = await loader.loadAsync(url);
        let found: THREE.Mesh | null = null;
        g.scene.traverse(o => { if ((o as THREE.Mesh).isMesh && !found) found = o as THREE.Mesh; });
        if (!found) throw new Error(url + ' 裡沒有網格');
        return found as THREE.Mesh;
      };
      const entries = await Promise.all(SPECIES.map(async sp => [sp, await Promise.all([mesh(`${base}plant.${sp}.default.lod0.glb`), mesh(`${base}plant.${sp}.default.lod1.glb`)])] as const));
      this.town.useTreeModels(this.map, Object.fromEntries(entries) as Record<Species, [THREE.Mesh, THREE.Mesh]>);
    } catch (err) { console.warn('[trees] 樹木精模載入失敗，維持佔位樹', err); }
  }

  // lookAt：鏡頭對準世界座標 (x, z)，距離 dist 公尺，從南方斜上方往北看。
  lookAt(x: number, z: number, dist: number): void {
    const y = heightAt(this.map, x, z);
    this.controls.target.set(x, y, z);
    this.camera.position.set(x, y + dist * 0.7, z + dist * 0.71);
    this.controls.update();
  }

  // setQuality：切換畫質檔。
  setQuality(q: Quality): void {
    this.quality = q;
    const Q = QUALITY[q];
    this.renderer.setPixelRatio(Math.min(Q.pr, window.devicePixelRatio));
    this.sun.castShadow = Q.shadow;
    if (Q.shadow) {
      this.sun.shadow.mapSize.set(Q.shadowMap, Q.shadowMap);
      this.sun.shadow.map?.dispose(); this.sun.shadow.map = null;   // 換尺寸要丟掉舊的陰影貼圖，下一幀重建
      const c = this.sun.shadow.camera;
      c.left = c.bottom = -Q.shadowRange; c.right = c.top = Q.shadowRange; c.near = 10; c.far = 3000;
      c.updateProjectionMatrix();
      this.sun.shadow.bias = -0.0005; this.sun.shadow.normalBias = 0.6;
    }
    this.resize();
  }

  resize(): void {
    const el = this.renderer.domElement.parentElement!;
    this.renderer.setSize(el.clientWidth, el.clientHeight);
    this.composer.setPixelRatio(this.renderer.getPixelRatio());
    this.composer.setSize(el.clientWidth, el.clientHeight);
    this.camera.aspect = el.clientWidth / Math.max(1, el.clientHeight);
    this.camera.updateProjectionMatrix();
  }

  // setTime：依一天中的時刻擺太陽、調光線與天空顏色。tick 可以是小數（內插出來的時間）。
  // 太陽角度用 Math.sin/cos 沒關係：這是畫面，不是模擬，不影響確定性。
  setTime(tick: number): void {
    const t = (tick % TICKS_PER_DAY) / TICKS_PER_DAY;          // 0 = 午夜，0.5 = 正午
    this.hour = t * 24;
    const ang = (t - 0.25) * Math.PI * 2;                       // 6 點日出、18 點日落
    const elev = Math.sin(ang);                                 // 太陽高度：−1..1
    const day = THREE.MathUtils.smoothstep(elev, -0.12, 0.25);  // 0 = 夜，1 = 白天，日出日落時平滑過渡
    const dusk = Math.max(0, 1 - Math.abs(elev) / 0.3) * (elev > -0.15 ? 1 : 0);   // 晨昏的橘色
    const wet = this.raining ? 0.4 : 1;   // 下雨：陽光剩四成
    this.sun.intensity = 2.8 * day * wet;
    this.sun.color.setRGB(1, 0.92 - dusk * 0.25, 0.85 - dusk * 0.4);
    this.hemi.intensity = 0.45 + 0.55 * day;   // 夜裡留一點月光天光，城市輪廓還看得出來（T2 再加路燈與窗光）
    this.sky.setRGB(0.07 + 0.66 * day + dusk * 0.2, 0.09 + 0.7 * day + dusk * 0.06, 0.16 + 0.68 * day);
    if (this.raining) this.sky.lerp(new THREE.Color(0.42, 0.45, 0.48).multiplyScalar(0.3 + 0.7 * day), 0.7);   // 雨天的灰天空
    // 太陽跟著鏡頭目標走：陰影只畫鏡頭附近（SPEC 第 12.5 節），範圍外的東西不用進陰影貼圖
    const tg = this.controls.target, sunDir = new THREE.Vector3(Math.cos(ang) * 0.8, Math.max(0.15, elev), -0.45).normalize();
    this.sun.position.copy(tg).addScaledVector(sunDir, 1200);
    this.sun.target.position.copy(tg);
    // 天空用的太陽方向（S7）：和燈光同一條軌跡，但高度不夾住，夜裡太陽真的落到地平線下
    this.sunTrue.set(Math.cos(ang) * 0.8, elev, -0.45).normalize();
    this.night = 1 - day;
    this.dayOfYear = (tick / TICKS_PER_DAY) % DAYS_PER_YEAR;
    this.tick = tick;
    // 月光：滿月的夜裡天光亮一點（上一幀算好的月光亮度）
    this.hemi.intensity += 0.25 * this.skyDome.moonLight;
  }

  // clampTarget：鏡頭目標不能拖出地圖，並貼著地面高度（拖過山時鏡頭跟著升高）；鏡頭本身不能鑽進山裡。
  private clampTarget(): void {
    const tg = this.controls.target, cam = this.camera.position;
    const cx = THREE.MathUtils.clamp(tg.x, 0, MAP_X), cz = THREE.MathUtils.clamp(tg.z, 0, MAP_Z);
    const dx = cx - tg.x, dz = cz - tg.z;
    const gy = heightAt(this.map, cx, cz), dy = gy - tg.y;
    tg.set(cx, tg.y + dy * 0.2, cz);           // 高度慢慢跟上，不會因為拖過一棟樓就跳一下
    cam.x += dx; cam.z += dz; cam.y += dy * 0.2;
    const ground = heightAt(this.map, THREE.MathUtils.clamp(cam.x, 0, MAP_X), THREE.MathUtils.clamp(cam.z, 0, MAP_Z));
    // [舊代碼備查 2026-12-03] if (cam.y < ground + 8) cam.y = ground + 8;
    //   最近距離 20 公尺時，離地 8 公尺等於俯仰角最多約 66°，使用者往水平轉會被頂回去（看起來像彈回）。
    //   改成 2 公尺（大約人站著的眼睛高度），只防鏡頭鑽進地面。
    if (cam.y < ground + 2) cam.y = ground + 2;
  }

  // applyView：依鏡頭距離套用混合視角：深度範圍、霧、背景、移軸強度、玻璃球與房間的淡入。
  private applyView(): void {
    const d = this.distance();
    this.micro = THREE.MathUtils.smoothstep(d, VIEW.micro, VIEW.micro * 2.2);
    // 深度範圍跟著距離縮放：近看時 near 小（不會切到眼前的房子），拉到十幾公里時 near 變大，深度緩衝的精度才夠
    this.camera.near = Math.max(1, d / 250);
    this.camera.far = d * 4 + 12000;
    this.camera.updateProjectionMatrix();
    // 霧：街景與城市視角照常有遠霧；拉遠到微縮時霧往後退到看不見（桌上的模型不會起霧）
    // [舊代碼備查 2026-12-02] 原本 fog.near/far 再加 micro × 1e6（拉遠看桌上的模型時不起霧）、bg 往房間顏色漸變；
    //   S7 模型台浮在天空下，遠處的雲海要融進霧裡，背景就是天空的顏色
    // 2026-12-03：鏡頭退到玻璃球外時，背景與霧換成黑色太空，霧往後退到看不見（太空裡沒有空氣），球裡的天空收起來
    this.out = Globe.outside(this.camera.position);
    this.fog.near = 900 + d * 0.8 + this.out * 1e5;
    this.fog.far = 4200 + d * 1.5 + this.out * 1e5;
    this.bg.copy(this.sky).lerp(SPACE, this.out);
    this.fog.color.copy(this.bg);
    this.skyDome.group.visible = this.out < 0.5;
    // 移軸：300 公尺內不開；之後依距離加強，微縮視角最強
    // [舊代碼備查 2026-12-01] 原本 clamp((d − 300) / 2500) × 2.6：2,600 公尺時整個畫面糊成一片，城市視角看不清楚；
    // 改成 600 公尺才開始、到 6,000 公尺才最強，最強也降到 1.8。
    // [舊代碼備查 2026-12-01] V2.2 是「越遠越強」：smoothstep(d, 300, 3200) × 1.8，近看完全清晰。
    // V2.3 改成微距攝影的淺景深：鏡頭越近模糊越強（近拍模型的質感），拉遠看全景時減弱；看玻璃球時維持中等。
    this.tiltK = !QUALITY[this.quality].tilt || this.gaze ? 0   // 仰望時不開移軸，星星才不會糊掉
      : d < VIEW.micro ? THREE.MathUtils.lerp(1.6, 0.6, THREE.MathUtils.smoothstep(d, 40, VIEW.micro)) : 1.0;
    const w = this.renderer.domElement.width, h = this.renderer.domElement.height;
    this.hTilt.uniforms.h.value = this.tiltK / w;
    this.vTilt.uniforms.v.value = this.tiltK / h;
    // [舊代碼備查 2026-12-02] const hour = new Date().getHours(); this.room.update(this.micro, hour);（房間窗外的天色跟真實時間）
  }

  // render：每幀呼叫。people 的內插在 main 裡先做好。
  // setYear：套用某一年的年代外觀：車流與衣服換代、捷運高架出現、地形在 1970／1991／1994 重建。
  setYear(year: number): void {
    this.year = year;
    const era = eraOfYear(year);
    this.traffic.setEra(era, year);
    this.landmarks.setYear(year);
    this.scenery.setYear(year);
    if (era !== this.era) { this.era = era; this.people.era = era; }
    const key = eraTerrainKey(year);
    if (key !== this.terrainKey) { this.terrainKey = key; this.terrain.rebuild(eraTerrain(this.map, year)); }
  }

  // tickFx：每幀推進純畫面的動態（車流、捷運）。dt 是秒，flow 是速度倍率。
  tickFx(dt: number, flow: number): void {
    this.traffic.update(dt, flow, this.distance() < 1400);
    this.landmarks.update(this.camera, this.hour, Math.max(0, this.era), dt * Math.max(0.3, Math.min(3, flow)));
    // 牛群與牧場主人（2026-12-02）：有牛的模型就交給 People 畫成會動的牛，否則地標自己畫方塊牛
    const cows = this.people.hasPet('cow');
    this.landmarks.useModels(cows);
    this.people.herd = cows ? this.landmarks.herd : [];
    const rh = this.landmarks.ranchHand, rid = EXTRA_ID + 9100;
    if (rh.show && Math.hypot(this.camera.position.x - rh.x, this.camera.position.z - rh.z) < 700) {
      this.people.extras.set(rid, { x: rh.x, y: heightAt(this.map, rh.x, rh.z), z: rh.z, heading: rh.heading, clip: rh.clip, speed: rh.clip === 'carry' ? 1 : 0, model: 'man' });
    } else this.people.extras.delete(rid);
    this.people.hour = this.hour;
    // 場景單元、夜市跑警察、背景路人（T4）：都是臨時演員，填進 people.extras
    const ft = dt * Math.max(0, Math.min(3, flow));
    this.vignettes.update(this.people, this.camera, Math.max(0, this.era), this.hour, ft, k => this.town.isBuilt(k));
    const tg = this.controls.target;
    // [舊代碼備查 2026-12-02] 原本 Math.hypot(tg.x − 540, tg.z − 808) < 500：寫死 V2.3 地圖的夜市位置，S3 改地圖時漏改，夜市跑警察不會演
    const nmx = (NIGHT_MARKET.x0 + NIGHT_MARKET.x1) / 2 * CELL_M, nmz = (NIGHT_MARKET.y + 0.5) * CELL_M;
    this.chase.update(this.people, this.map, this.hour, ft, Math.hypot(tg.x - nmx, tg.z - nmz) < 200 && this.distance() < 700);
    this.crowd.update(this.people, this.hour, dt, Math.min(flow, 4), this.distance() < 900);
    this.rain.visible = this.raining && this.distance() < 800;
    if (this.rain.visible) {
      // 雨絲跟著鏡頭目標走；每條往下掉，掉出底部就繞回頂部（取餘數）
      this.rain.position.set(this.controls.target.x, this.controls.target.y, this.controls.target.z);
      const a = this.rain.geometry.attributes.position as THREE.BufferAttribute, arr = a.array as Float32Array;
      const fall = 60 * dt * Math.max(0.3, Math.min(2, flow));
      for (let i = 0; i < arr.length; i += 6) {
        let y = arr[i + 1] - fall; if (y < 0) y += 120;
        arr[i + 1] = y; arr[i + 4] = y - 2.2;
      }
      a.needsUpdate = true;
    }
    // 跟拍：鏡頭目標慢慢追上那個人，鏡頭跟著平移（保持原本的角度與距離）
    const ps = this.follow >= 0 ? this.people.poseOf(this.follow) : null;
    if (ps) {
      const tg = this.controls.target, dx = (ps.x - tg.x) * 0.12, dz = (ps.z - tg.z) * 0.12;
      tg.x += dx; tg.z += dz; this.camera.position.x += dx; this.camera.position.z += dz;
    }
  }

  render(): void {
    if (this.gaze) this.applyGaze();
    else {
      this.controls.update();
      this.clampTarget();
      this.autoTilt();
    }
    this.applyView();
    const tgt = this.controls.target;
    this.skyDome.update(this.camera.position, this.sunTrue, this.dayOfYear, this.hour, this.night, this.year,
      this.disaster.outageAt(this.tick, tgt.x, tgt.z), this.gaze, this.renderer.getPixelRatio());
    this.globe.update(this.camera.position, this.out, this.sunTrue, this.renderer.getPixelRatio());
    this.town.update(this.camera);
    this.props.update(this.camera);
    this.near.update(this.controls.target, this.distance());
    this.renderer.info.reset();
    // 地震時鏡頭晃動：畫之前把鏡頭推離原位，畫完再放回去，不影響鏡頭控制器記住的位置
    const off = this.shakeOffset();
    this.camera.position.add(off);
    // 後製開關（2026-12-03）：環境光遮蔽只在街景到城市視角（模型台全景時一個像素涵蓋好幾公尺，算出來是雜訊）、
    // 仰望與球外不開；調色在球外不開（太空的黑色不要被染暖）
    // [舊代碼備查 2026-12-03] if (this.tiltK > 0.01) this.composer.render(); else this.renderer.render(this.scene, this.camera);
    const Q = QUALITY[this.quality], d = this.distance();
    this.ao.enabled = Q.ao && !this.gaze && this.out < 0.5 && d < VIEW.micro;
    this.hTilt.enabled = this.vTilt.enabled = this.tiltK > 0.01;
    this.grade.enabled = Q.grade && this.out < 0.5;
    if (this.ao.enabled || this.hTilt.enabled || this.grade.enabled) this.composer.render(); else this.renderer.render(this.scene, this.camera);
    this.camera.position.sub(off);
  }

  // autoTilt：鏡頭拉到很近（45 公尺內）時自動往上抬，越近越接近水平，看得到街道後面的地平線與天空（SPEC V2.4 第 12.8 節）。
  // 原理：把「鏡頭相對目標的位置」換成球座標（距離、俯仰角 phi、方位角 theta），只把 phi 慢慢推向接近水平，距離與方位不變。
  // 自學關鍵字：spherical coordinates、polar angle、camera orbit。
  // [舊代碼備查 2026-12-03] 原本每一幀都把 phi 往接近水平推、並依距離調低俯仰上限：
  //   const k = smoothstep(d, 45, 18); this.controls.maxPolarAngle = lerp(1.3, 1.48, k); if (k <= 0) return;
  //   sph.phi += (maxPolarAngle * 0.97 − sph.phi) * 0.04 * k;
  //   使用者在 45 公尺內自己轉的角度會被慢慢拉回去；從近處拉遠時上限變小，鏡頭也會被彈回。
  //   改成只在「這一幀拉近了」時才抬，抬多少和拉近的量成正比；只旋轉、平移時完全不動。
  //   上限只放寬不收緊（取「依距離的上限」和「目前角度」的較大值），拉遠時不會把鏡頭彈回去。
  private lastDist = 0;
  private autoTilt(): void {
    const d = this.distance(), closer = this.lastDist - d;   // 這一幀拉近了幾公尺（正數 = 拉近）
    this.lastDist = d;
    const k = THREE.MathUtils.smoothstep(d, 45, 18);   // 0：45 公尺外不動；1：18 公尺內抬到最高
    const off = this.camera.position.clone().sub(this.controls.target);
    const sph = new THREE.Spherical().setFromVector3(off);
    this.controls.maxPolarAngle = Math.max(THREE.MathUtils.lerp(1.3, 1.48, k), Math.min(1.48, sph.phi));
    if (k <= 0 || closer <= 0.001 || closer > 30) return;   // 沒拉近（或一次跳很遠，例如跟拍、讀檔）就不動
    // 每拉近 1 公尺，往目標角度靠 8%（從 45 公尺一路滾到 18 公尺，大約會抬到目標角度）
    const target = THREE.MathUtils.lerp(1.3, 1.48, k) * 0.97;
    if (sph.phi >= target) return;
    sph.phi += (target - sph.phi) * Math.min(1, 0.08 * closer * k);
    this.camera.position.copy(this.controls.target).add(off.setFromSpherical(sph));
    this.camera.lookAt(this.controls.target);
  }

  // toggleGaze：切換「仰望」。打開時記住原本的鏡頭，鏡頭站到目標點的地面上（眼睛高度 1.7 公尺）往南方天空看；再按一次回到原本的視角。
  toggleGaze(): boolean {
    if (!this.gaze) {
      this.gazeSaved = { pos: this.camera.position.clone(), target: this.controls.target.clone(), fov: this.camera.fov };
      this.gaze = true; this.controls.enabled = false;
      this.gazeYaw = 0; this.gazePitch = 0.65;
      this.camera.fov = 70; this.camera.updateProjectionMatrix();
    } else {
      const sv = this.gazeSaved!;
      this.gaze = false; this.controls.enabled = true;
      this.camera.position.copy(sv.pos); this.controls.target.copy(sv.target);
      this.camera.fov = sv.fov; this.camera.updateProjectionMatrix();
      this.controls.update();
    }
    return this.gaze;
  }

  // applyGaze：仰望時每幀擺鏡頭：站在原本目標點的地面上，依方位與仰角看出去（方位 0 = 南，正值往西轉）。
  private applyGaze(): void {
    const tg = this.gazeSaved!.target, g = heightAt(this.map, tg.x, tg.z);
    this.camera.position.set(tg.x, g + 1.7, tg.z);
    const c = Math.cos(this.gazePitch);
    this.camera.lookAt(tg.x - Math.sin(this.gazeYaw) * c, g + 1.7 + Math.sin(this.gazePitch), tg.z + Math.cos(this.gazeYaw) * c);
  }

  // gazeTo：仰望時直接轉到某個方向（測試、跳到北極星用）。yaw 0 = 南、π = 北；pitch 是仰角。
  gazeTo(yaw: number, pitch: number): void { this.gazeYaw = yaw; this.gazePitch = THREE.MathUtils.clamp(pitch, 0.05, 1.5); }

  // bindGaze：仰望時拖曳畫面轉方向（左右拖改方位、上下拖改仰角）；平常交給地圖控制器。
  private bindGaze(): void {
    const el = this.renderer.domElement;
    el.addEventListener('pointerdown', e => { if (this.gaze) this.gazeDrag = { x: e.clientX, y: e.clientY }; });
    window.addEventListener('pointerup', () => { this.gazeDrag = null; });
    el.addEventListener('pointermove', e => {
      if (!this.gaze || !this.gazeDrag) return;
      this.gazeYaw += (e.clientX - this.gazeDrag.x) * 0.005;
      this.gazePitch = THREE.MathUtils.clamp(this.gazePitch + (e.clientY - this.gazeDrag.y) * 0.004, 0.05, 1.5);
      this.gazeDrag = { x: e.clientX, y: e.clientY };
    });
  }

  // shake：開始一段鏡頭震動。power 是最大位移（公尺，會乘上鏡頭距離的比例，拉遠時晃動看起來一樣大），ms 是持續毫秒。
  shake(power: number, ms: number): void { this.shakeAt = performance.now(); this.shakeMs = ms; this.shakePow = power; }

  // shakeOffset：這一幀的晃動位移。用三個不同頻率的 sin 疊起來，看起來不規則；強度隨時間線性衰減到 0。
  private shakeOffset(): THREE.Vector3 {
    const t = performance.now() - this.shakeAt;
    if (t > this.shakeMs) return new THREE.Vector3();
    const k = (1 - t / this.shakeMs) * this.shakePow * Math.max(0.3, this.distance() / 150), s = t / 1000;
    return new THREE.Vector3(Math.sin(s * 47) * k, Math.sin(s * 31 + 1) * k * 0.5, Math.sin(s * 39 + 2) * k);
  }

  // pickGround：螢幕上的一點對應到地面的哪裡（射線打到地形網格），打不到回傳 null。自學關鍵字：raycasting、NDC。
  pickGround(clientX: number, clientY: number): THREE.Vector3 | null {
    const r = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);   // 換成 −1..1 的裝置座標
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, this.camera);
    const hit = ray.intersectObject(this.terrain.group, true)[0];
    return hit ? hit.point : null;
  }

  // distance：鏡頭到目標的距離（公尺）。
  distance(): number { return this.camera.position.distanceTo(this.controls.target); }
}
