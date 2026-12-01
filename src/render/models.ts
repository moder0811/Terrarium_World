import * as THREE from 'three';

// ModelLibrary（第 6-4 段）：glTF 模型替換接口。
// 畫面裡的建築預設都是程式生成的積木模型；在 `models/manifest.json` 列出「模型鍵 → .glb 檔名」後，
// 載入成功的鍵就改用 Blender 做的模型，沒列、載入失敗或還在載入中的鍵照樣用程式生成的模型，所以缺檔也不會壞畫面。
// 模型鍵與製作規格見 docs/模型清單.md。自學關鍵字：glTF、GLTFLoader、asset pipeline、graceful fallback。
//
// 座標約定（和程式生成的模型相同）：原點在 2×2 地基的中央、地面高度 0；門朝 +Z；1 單位 = 2 格，地基是 1×1。
// Blender 匯出 glTF 時預設 +Y Up，Blender 的 −Y（前視圖看到的那一面）會變成這裡的 +Z，所以門要朝 Blender 的 −Y。

// 所有可替換的模型鍵（說明文件與檢查用）。民房：house.時代.第幾種；公共建築：public.編號；工作場所：workplace.編號。
export const MODEL_KEYS: string[] = [
  ...[3, 3, 4, 3, 3].flatMap((n, era) => Array.from({ length: n }, (_, v) => `house.${era}.${v}`)),
  'public.0', 'public.1', 'public.2',
  'workplace.0', 'workplace.1', 'workplace.2', 'workplace.3', 'workplace.4',
];

const MAX_FOOTPRINT = 1.1; // 模型的長寬超過這個值（單位）就等比例縮小到 1，免得蓋到鄰居或路上

export class ModelLibrary {
  private loaded = new Map<string, THREE.Object3D>();
  private windows: THREE.Material;
  onChange: (() => void) | null = null; // 有模型載入完成時通知畫面重建

  // windows：晚上會亮的共用窗戶材質。glTF 裡名稱含 window 的材質會換成它，Blender 做的房子晚上才會一起亮燈。
  constructor(windows: THREE.Material) { this.windows = windows; }

  // load：讀取對照表並逐一載入。對照表不存在或格式不對就安靜地維持程式生成的模型。
  async load(base = 'models/'): Promise<void> {
    let manifest: { models?: Record<string, string> };
    try {
      const res = await fetch(base + 'manifest.json');
      if (!res.ok) return;
      manifest = await res.json();
    } catch { return; }
    const entries = Object.entries(manifest.models ?? {});
    if (!entries.length) return;
    // GLTFLoader 用動態匯入：沒有登記任何模型時不下載它，主程式包也不會超過 800 KB 的警告線（GLTFLoader 約 45 KB，拆成獨立檔案）
    const { GLTFLoader } = await import('three/examples/jsm/loaders/GLTFLoader.js');
    const loader = new GLTFLoader();
    await Promise.all(entries.map(async ([key, file]) => {
      if (!MODEL_KEYS.includes(key)) { console.warn(`[models] 不認得的模型鍵 ${key}，略過`); return; }
      try { this.add(key, (await loader.loadAsync(base + file)).scene); }
      catch (err) { console.warn(`[models] ${key} 載入失敗（${file}），改用程式生成的模型`, err); }
    }));
  }

  // add：登記一個模型（load 用；測試時也可以直接傳入程式建好的物件）。會做尺寸檢查、換窗戶材質、開陰影。
  add(key: string, scene: THREE.Object3D): void {
    const box = new THREE.Box3().setFromObject(scene);
    const size = box.getSize(new THREE.Vector3());
    const wide = Math.max(size.x, size.z);
    if (wide > MAX_FOOTPRINT) {
      scene.scale.multiplyScalar(1 / wide);
      console.warn(`[models] ${key} 寬 ${wide.toFixed(2)} 單位，超過地基，已等比例縮成 1`);
    }
    scene.traverse(o => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      m.castShadow = true; m.receiveShadow = true;
      if (!Array.isArray(m.material) && /window/i.test(m.material.name)) m.material = this.windows;
    });
    this.loaded.set(key, scene);
    this.onChange?.();
  }

  // get：取得一份可以放進場景的複本（clone 共用幾何體與材質，不另佔記憶體）；沒有這個鍵就回傳 null。
  get(key: string): THREE.Object3D | null {
    const m = this.loaded.get(key);
    return m ? m.clone(true) : null;
  }

  get size(): number { return this.loaded.size; }
}
