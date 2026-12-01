// 近景街屋替換（T1.5）：鏡頭目標附近的兩層樓街屋，換成 Blender 做的紅磚街屋精模（約 2 萬面，有磚紋與損毀能力）。
// 比喻：拍電影時，主角身邊站真演員，遠處是紙板人。精模很貴，只放在鏡頭附近最多 MAX 間，其餘用程式生成的街屋。
// 做法：精模的每個子網格各建一個 InstancedMesh（11 個子網格 = 11 次 draw call，不論放幾間）；
// 被換掉的程式街屋把實例矩陣縮成 0 藏起來，離開範圍再還原。
import * as THREE from 'three';
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { RowRef, TownView } from './town.ts';

// [舊代碼備查 2026-12-01] 原本 24 間；T1.7 加了近景人物與樹木精模後 1080p 超出預算，降到 16
const MAX = 16;          // 同時最多幾間精模
const RANGE_M = 220;     // 鏡頭目標多遠以內才換
const SCALE = 0.87;      // 精模寬 4.6 公尺，地塊 4 公尺：等比例縮到 4 公尺寬
const FRONT = 5.9 - 5.5 * SCALE;   // 精模正面對齊地塊正面（地塊深 11.8 公尺，正面在 +5.9）
const ZERO = new THREE.Matrix4().makeScale(0, 0, 0);

export class NearHouses {
  group = new THREE.Group();
  active = 0;
  private parts: THREE.InstancedMesh[] = [];
  private view: TownView;
  private seenVersion = -1;
  private shown = new Set<RowRef>();
  private local = new THREE.Matrix4().makeScale(SCALE, SCALE, SCALE).setPosition(0, 0, FRONT);
  private m = new THREE.Matrix4();
  private p = new THREE.Vector3();

  // T2：街屋會改建，TownView 重建分塊時 rows 會換一批，所以每幀直接讀 view.rows（只有戰後的紅磚街屋在裡面）
  constructor(view: TownView) { this.view = view; }

  // load：載入精模；失敗就維持程式街屋（缺檔不會壞畫面，沿用 V1 models.ts 的原則）。
  async load(url: string): Promise<void> {
    try {
      const { GLTFLoader } = await import('three/examples/jsm/loaders/GLTFLoader.js');
      const gltf: GLTF = await new GLTFLoader().loadAsync(url);
      gltf.scene.updateMatrixWorld(true);
      gltf.scene.traverse(o => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh) return;
        const g = mesh.geometry.clone().applyMatrix4(mesh.matrixWorld);
        const im = new THREE.InstancedMesh(g, mesh.material, MAX);
        im.count = 0; im.castShadow = true; im.receiveShadow = true;
        im.frustumCulled = false;   // 實例會散在鏡頭附近，外框球用原點的模型算不準，乾脆不剔除（只有最多 24 間）
        this.parts.push(im); this.group.add(im);
      });
    } catch (err) { console.warn('[nearHouses] 紅磚街屋精模載入失敗，維持程式生成的街屋', err); }
  }

  // update：挑鏡頭目標附近最近的 MAX 間街屋換成精模。只在鏡頭夠近時做（拉遠時全部還原）。
  update(target: THREE.Vector3, camDist: number): void {
    if (!this.parts.length) return;
    // 分塊重建過：舊的對照已失效（舊的 InstancedMesh 已經拿掉），清空重來，不去還原舊的
    if (this.seenVersion !== this.view.rowsVersion) { this.shown.clear(); this.seenVersion = this.view.rowsVersion; }
    const want: RowRef[] = [];
    if (camDist < 400) {
      const cand: [number, RowRef][] = [];
      for (const r of this.view.rows) {
        if (this.floorsOf(r) !== 2) continue;   // 精模是兩層樓
        const d = this.p.setFromMatrixPosition(r.matrix).distanceTo(target);
        if (d < RANGE_M) cand.push([d, r]);
      }
      cand.sort((a, b) => a[0] - b[0]);
      for (let k = 0; k < Math.min(MAX, cand.length); k++) want.push(cand[k][1]);
    }
    const wantSet = new Set(want);
    // 離開範圍的：還原程式街屋
    for (const r of this.shown) if (!wantSet.has(r)) { r.mesh.setMatrixAt(r.index, r.matrix); r.mesh.instanceMatrix.needsUpdate = true; }
    // 範圍內的：藏起程式街屋，擺上精模
    want.forEach((r, k) => {
      if (!this.shown.has(r)) { r.mesh.setMatrixAt(r.index, ZERO); r.mesh.instanceMatrix.needsUpdate = true; }
      this.m.multiplyMatrices(r.matrix, this.local);
      for (const im of this.parts) im.setMatrixAt(k, this.m);
    });
    for (const im of this.parts) { im.count = want.length; im.instanceMatrix.needsUpdate = true; }
    this.shown = wantSet;
    this.active = want.length;
  }

  // floorsOf：街屋的層數（rowGeo 的鍵以層數區分，這裡從幾何高度反推會繞遠路，直接看建築狀態）。
  private floorsOf(r: RowRef): number { return this.view.floorsOf(r.site); }
}
