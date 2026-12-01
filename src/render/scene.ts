import * as THREE from 'three';
import { HOUSE_STYLE, Workplaces } from './buildings.ts';
import { Houses } from './houses.ts';
import { Sky } from './sky.ts';
import { ModelLibrary } from './models.ts';
import { FateFx } from './fate.ts';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { HorizontalTiltShiftShader } from 'three/examples/jsm/shaders/HorizontalTiltShiftShader.js';
import { VerticalTiltShiftShader } from 'three/examples/jsm/shaders/VerticalTiltShiftShader.js';
import type { Snapshot } from '../sim/snapshot.ts';
import { CELL_SIZE, GRID } from '../sim/types.ts';
import { Rain, Snow } from './fx.ts';
import { People } from './people.ts';
import { Forest, makeBase, makeGlass, Village } from './props.ts';
import { cellX, cellZ, mmToY, Terrain, type StaticMap } from './terrain.ts';

export type Quality = 'low' | 'high' | 'ultra';

// 畫質表（表驅動）：像素比上限、AO 開關／解析度比例／取樣數、陰影貼圖大小
const QUALITY: Record<Quality, { pr: number; ao: boolean; aoScale: number; aoSamples: number; shadow: number }> = {
  low: { pr: 1, ao: false, aoScale: 0.5, aoSamples: 8, shadow: 1024 },
  high: { pr: 1, ao: true, aoScale: 0.5, aoSamples: 8, shadow: 2048 },   // 內建顯示晶片實測：像素比 1.5 → 1 每幀省約 4 ms，移軸模糊下看不太出差別
  ultra: { pr: 2, ao: true, aoScale: 1, aoSamples: 16, shadow: 4096 },
};

// detectQuality：偵測到獨立顯示卡（NVIDIA、AMD）才預設極高；內建顯示晶片預設高。查不到顯示卡名稱時保守用高。
export function detectQuality(renderer: THREE.WebGLRenderer): Quality {
  // 手機、平板（主要輸入是觸控）一律用低畫質：GTAO 與大陰影貼圖在行動 GPU 上太重，也比較耗電發熱
  if (matchMedia('(pointer: coarse)').matches) return 'low';
  const gl = renderer.getContext();
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  const name = ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : '';
  return /nvidia|geforce|rtx|gtx|radeon rx|amd radeon(?! graphics)/i.test(name) ? 'ultra' : 'high';
}

// Stage：整個 3D 舞台。負責渲染器、鏡頭、燈光、後製，以及把快照交給各個子物件。
export class Stage {
  renderer: THREE.WebGLRenderer;
  scene = new THREE.Scene();
  camera: THREE.OrthographicCamera;
  controls: OrbitControls;
  private composer: EffectComposer;
  private gtao: GTAOPass;
  private hTilt: ShaderPass;
  private vTilt: ShaderPass;
  private sun: THREE.DirectionalLight;
  private hemi: THREE.HemisphereLight;
  private lamp: THREE.SpotLight;
  private glass = makeGlass();
  private world = new THREE.Group();     // 隨存檔種子重建的部分
  terrain!: Terrain;
  village!: Village;
  forest!: Forest;
  workplaces!: Workplaces;
  houses!: Houses;          // 民房、建地、公共建築（第 6-2 段）
  models!: ModelLibrary;    // glTF 模型替換接口（第 6-4 段）
  fate!: FateFx;
  people!: People;
  rain = new Rain();
  sky = new Sky();           // 太陽、月亮與季節日照（第 6-3 段）
  snow!: Snow;
  private map!: StaticMap;
  quality: Quality = 'high';
  follow = false;
  private viewH = 84;
  private host: HTMLElement;

  constructor(host: HTMLElement) {
    this.host = host;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    host.appendChild(this.renderer.domElement);

    this.scene.background = new THREE.Color('#15110d');

    // 正交鏡頭：沒有透視變形，像從高處看一座模型，比例最好讀。zoom 由 OrbitControls 控制。
    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 1000);
    this.camera.position.set(95, 105, 125);
    this.camera.zoom = 1.35;
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.target.set(0, 10, 0);
    this.controls.enableDamping = true;
    this.controls.minZoom = 0.8; this.controls.maxZoom = 16;
    this.controls.maxPolarAngle = Math.PI * 0.46; this.controls.minPolarAngle = Math.PI * 0.08;
    this.controls.screenSpacePanning = true;

    // 燈光：太陽（隨模擬時間轉動、會投影）、天光、窗外桌燈（固定暖光）
    this.sun = new THREE.DirectionalLight('#fff4e0', 2.4);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    const sc = this.sun.shadow.camera;
    sc.left = -30; sc.right = 30; sc.top = 30; sc.bottom = -30; sc.near = 1; sc.far = 200;
    this.sun.shadow.bias = -0.0004; this.sun.shadow.normalBias = 0.03; this.sun.shadow.radius = 3;
    this.scene.add(this.sun, this.sun.target);
    this.hemi = new THREE.HemisphereLight('#bcd4ff', '#3a2a1a', 0.6);
    this.scene.add(this.hemi);
    this.lamp = new THREE.SpotLight('#ffcf8a', 2200, 0, 0.55, 0.6, 1.6);
    this.lamp.position.set(-70, 95, 40);
    this.scene.add(this.lamp, this.lamp.target);

    this.scene.add(makeBase(), this.world, this.glass.mesh, this.sky.group);
    this.world.add(this.rain.mesh);

    // 後製：一般繪製 → 環境光遮蔽（接縫與角落變暗，模型感更強）→ 移軸模糊（水平、垂直各一次）→ 色調輸出
    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    // 一開始就給實際尺寸：給 1×1 的話，內部縮半的緩衝區會變成 0×0，WebGL 會一直警告
    this.gtao = new GTAOPass(this.scene, this.camera, Math.max(2, host.clientWidth), Math.max(2, host.clientHeight));
    // 效能：AO 只用 8 個取樣、在半解析度計算（見 resize），實測 1280×720 從約 16.6 ms 降到約 3 ms；AO 本來就是柔和的暗影，半解析度看不出差別
    this.gtao.updateGtaoMaterial({ radius: 0.9, distanceExponent: 1.4, thickness: 1.5, scale: 1.1, samples: 8 });
    this.gtao.updatePdMaterial({ samples: 8 });
    this.gtao.blendIntensity = 0.9;
    // 算遮蔽時先把玻璃、雨、雪藏起來，不然透明的玻璃會被當成牆，整顆球裡面一片黑
    const gtaoRender = this.gtao.render.bind(this.gtao);
    this.gtao.render = (...args: Parameters<GTAOPass['render']>) => {
      // 表情泡泡也要藏：它是永遠面向鏡頭的平面，AO 會把它當成一塊實心板子，在周圍壓出灰色方框
      const hide = [this.glass.mesh, this.rain.mesh, this.snow?.points, ...(this.people?.figures.map(f => f.bubble) ?? [])].filter(Boolean) as THREE.Object3D[];
      const was = hide.map(o => o.visible);
      hide.forEach(o => (o.visible = false));
      gtaoRender(...args);
      hide.forEach((o, k) => (o.visible = was[k]));
    };
    this.composer.addPass(this.gtao);
    this.hTilt = new ShaderPass(HorizontalTiltShiftShader);
    this.vTilt = new ShaderPass(VerticalTiltShiftShader);
    this.composer.addPass(this.hTilt); this.composer.addPass(this.vTilt);
    this.composer.addPass(new OutputPass());

    window.addEventListener('resize', () => this.resize());
    this.resize();
  }

  // build：依世界的靜態資料（地形、房子）建立場景；讀到不同種子的存檔時會重建。
  build(map: StaticMap, first: Snapshot): void {
    this.world.clear();
    this.map = map;
    this.terrain = new Terrain(map);
    this.village = new Village(map, this.terrain);
    this.forest = new Forest(map, this.terrain);
    // glTF 模型庫（第 6-4 段）：每次建場景都重新讀對照表；載入完成就讓房子與工作場所重建
    this.models = new ModelLibrary(this.village.windows);
    this.workplaces = new Workplaces(this.terrain, this.village.windows, this.models);
    this.houses = new Houses(this.terrain, this.village.windows, this.models);
    this.models.onChange = () => { this.houses.invalidate(); this.workplaces.invalidate(); };
    void this.models.load();
    this.fate = new FateFx(this.terrain, map.plaza);
    this.people = new People(first.residents, map.h, map.plaza);
    this.snow = new Snow((x, z) => this.groundAt(x, z));
    this.world.add(this.terrain.group, this.village.group, this.houses.group, this.workplaces.group, this.fate.group, this.forest.group, this.people.group, this.rain.mesh, this.snow.points);
    this.terrain.update(first); this.forest.update(first.tree);
  }

  // groundAt：任意 x, z 位置的地面高度（雪花落地用）。
  groundAt(x: number, z: number): number {
    const gx = Math.max(0, Math.min(GRID - 1, Math.floor(x / CELL_SIZE + GRID / 2))), gz = Math.max(0, Math.min(GRID - 1, Math.floor(z / CELL_SIZE + GRID / 2)));
    const h = this.map.h[gz * GRID + gx];
    return h > 50000 ? 0 : mmToY(h);
  }

  setQuality(q: Quality): void {
    this.quality = q;
    const Q = QUALITY[q];
    this.gtao.enabled = Q.ao;
    this.gtao.updateGtaoMaterial({ samples: Q.aoSamples }); this.gtao.updatePdMaterial({ samples: Q.aoSamples });
    this.renderer.setPixelRatio(Math.min(Q.pr, window.devicePixelRatio));
    this.sun.shadow.mapSize.set(Q.shadow, Q.shadow);
    this.sun.shadow.map?.dispose(); (this.sun.shadow as { map: THREE.WebGLRenderTarget | null }).map = null;
    this.resize();
  }

  resize(): void {
    const w = this.host.clientWidth, h = this.host.clientHeight;
    if (w < 2 || h < 2) return; // 視窗被縮到看不見時不重設尺寸，避免建立 0 大小的緩衝區
    const aspect = w / Math.max(1, h);
    // 直式螢幕（手機）：取景高度固定時左右會切掉玻璃球，所以至少保留 70 單位的寬度，高度跟著放大
    const vh = Math.max(this.viewH, 70 / aspect);
    this.camera.left = -vh * aspect / 2; this.camera.right = vh * aspect / 2;
    this.camera.top = vh / 2; this.camera.bottom = -vh / 2;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    this.composer.setSize(w, h);
    const pr = this.renderer.getPixelRatio();
    const k = QUALITY[this.quality].aoScale; // 高畫質 AO 用半解析度，極高用全解析度
    this.gtao.setSize(Math.max(2, w * pr * k), Math.max(2, h * pr * k));
  }

  // setTime：依遊戲內時刻與季節擺太陽、月亮（計算在 sky.ts）；回傳夜晚程度（0 白天、1 深夜）。
  // [舊代碼備查 2026-12-01] 原本一年四季都是 6 點日出、18 點日落，太陽軌跡固定；第 6-3 段改成依季節變化，並畫出太陽與月亮。
  // private setTime(minuteOfDay: number, raining: boolean): number {
  // const t = minuteOfDay / 1440;
  // const elev = Math.sin((t - 0.25) * Math.PI * 2);           // 6 點日出、12 點最高、18 點日落
  // const az = (t - 0.25) * Math.PI * 2;
  // const up = Math.max(0, elev);
  // this.sun.position.set(Math.cos(az) * 60, 10 + up * 80, Math.sin(az) * 25 + 30);
  // const warm = 1 - Math.min(1, up * 3);
  // this.sun.color.set('#fff4e0').lerp(new THREE.Color('#ff9a5a'), warm * 0.8);
  // this.sun.intensity = up > 0 ? (0.4 + up * 2.6) * (raining ? 0.35 : 1) : 0;
  // const night = 1 - Math.min(1, Math.max(0, (elev + 0.08) * 5));
  // this.hemi.intensity = 0.18 + (1 - night) * 0.5 * (raining ? 0.7 : 1);
  // this.hemi.color.set('#bcd4ff').lerp(new THREE.Color('#2a3558'), night);
  // this.lamp.intensity = 2500 + night * 2500;
  // return night;
  // }
  private setTime(tick: number, minuteOfDay: number, raining: boolean): number {
    const { up, night, dir } = this.sky.update(tick, minuteOfDay);
    this.sky.group.visible = !raining; // 下雨天看不到太陽和月亮（月光也一起關掉）
    this.sun.position.set(dir.x * 60, 10 + up * 80, 30 + dir.z * 25);
    const warm = 1 - Math.min(1, up * 3);
    this.sun.color.set('#fff4e0').lerp(new THREE.Color('#ff9a5a'), warm * 0.8);
    this.sun.intensity = up > 0 ? (0.4 + up * 2.6) * (raining ? 0.35 : 1) : 0;
    this.hemi.intensity = 0.18 + (1 - night) * 0.5 * (raining ? 0.7 : 1);
    this.hemi.color.set('#bcd4ff').lerp(new THREE.Color('#2a3558'), night);
    this.lamp.intensity = 2500 + night * 2500;
    return night;
  }

  // frame：每一幀繪製。
  frame(prev: Snapshot, cur: Snapshot, alpha: number, dt: number, time: number, fast: boolean): void {
    const night = this.setTime(cur.tick, cur.minuteOfDay, cur.raining);
    this.village.setNight(night, time, cur.wood > 0);
    this.village.setWood(cur.wood);
    this.village.setEra(cur.era, HOUSE_STYLE[cur.era]);
    this.workplaces.update(cur); this.workplaces.animate(time);
    this.houses.update(cur, performance.now());
    this.fate.update(cur, time);
    const camYaw = Math.atan2(this.camera.position.x - this.controls.target.x, this.camera.position.z - this.controls.target.z);
    this.people.update(prev, cur, alpha, dt, time, camYaw, fast);
    this.rain.intensity = cur.raining ? cur.stormMm : 0;
    this.rain.update(dt);
    this.snow.update(dt);
    if (this.follow && this.people.selected >= 0) {
      const p = this.people.position(this.people.selected);
      const off = this.camera.position.clone().sub(this.controls.target);
      this.controls.target.lerp(p, Math.min(1, dt * 3));
      this.camera.position.copy(this.controls.target).add(off);
    }
    this.controls.update();

    // 移軸景深：對焦帶放在鏡頭注視點的螢幕高度；越拉近越模糊，模型感越強
    const h = this.renderer.domElement.height;
    const focus = this.controls.target.clone().project(this.camera);
    const r = (focus.y + 1) / 2;
    const amount = (0.5 + Math.min(this.camera.zoom, 4) * 0.45) / h;
    this.hTilt.uniforms.h.value = amount * (h / this.renderer.domElement.width); this.hTilt.uniforms.r.value = r;
    this.vTilt.uniforms.v.value = amount; this.vTilt.uniforms.r.value = r;
    this.glass.uniforms.uFade.value = this.camera.zoom > 2.2 ? 0.15 : 0.55;
    this.composer.render(dt);
  }

  // pick：把螢幕座標換成射線，看點到哪位居民。
  pick(clientX: number, clientY: number): number {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, this.camera);
    return this.people.pick(ray);
  }

  // focusCell：把鏡頭平移到某一格並拉近（從年表點田區時用）。
  focusCell(cell: number, zoom = 2.4): void {
    const target = new THREE.Vector3(cellX(cell % GRID), this.terrain.groundY(cell), cellZ((cell / GRID) | 0));
    const off = this.camera.position.clone().sub(this.controls.target);
    this.controls.target.copy(target);
    this.camera.position.copy(target).add(off);
    this.camera.zoom = zoom; this.camera.updateProjectionMatrix();
  }
}
