// 混合視角的「外面」（SPEC 第 3.4 節）：玻璃球、球底的土壤與木底座、書桌、檯燈、水杯、房間的牆與窗。
// 比喻：整座台北其實是書桌上一顆雪花球裡的模型。鏡頭拉到 1,800 公尺以上，這些東西才慢慢浮現。
// 尺度：球裡的地面是半徑 2,000 公尺的圓盤（遊戲尺度）。若把球當成真實世界直徑約 30 公分的擺飾，
// 1 公分 ≈ 146 遊戲公尺，所以書桌有十幾公里寬。T1.5 先用程式幾何代替，T7 換成 Blender 精模（素材規格書）。
import * as THREE from 'three';
import { CELL_M, MAP_H, MAP_W } from '../sim/consts.ts';

export const GLOBE = {
  cx: MAP_W * CELL_M / 2, cz: MAP_H * CELL_M / 2,   // 球心的水平位置 = 地圖中央
  floorR: 2000,                                       // 球裡地面（y = 0）的圓盤半徑：要包住整張地圖的四個角（約 1,846 公尺）
  drop: 900,                                          // 球心在地面以下多深
};
export const GLOBE_R = Math.hypot(GLOBE.floorR, GLOBE.drop);   // 球半徑約 2,193（設計單位）
// 整組房間的縮放：上面的數字是 512 × 768 地圖時的設計尺寸；SPEC V2.2 地圖縮成 320 × 448（對角線約原本的 62%），
// 整個房間（球、桌子、檯燈……）以球心為基準等比例縮到 K 倍，球裡地面的圓盤半徑變成 1,250 公尺，剛好包住新地圖的四個角（約 1,100 公尺）。
// [舊代碼備查 2026-12-01] V2.2 是 1250 / 2000；V2.3 地圖 256 × 384（四個角離中心約 923 公尺），圓盤半徑改 1,000
export const ROOM_K = 1000 / 2000;
const BASE_TOP = -2600, DESK_TOP = -3500;

// Room：球外的一切。fade(t) 依「微縮程度」0..1 調透明度與可見性。
export class Room {
  group = new THREE.Group();
  private glass: THREE.MeshStandardMaterial;
  private window: THREE.MeshBasicMaterial;
  private lampGlow: THREE.MeshBasicMaterial;
  private lampLight = new THREE.PointLight('#ffd9a0', 0, 0, 2);   // decay 2：照度隨距離平方衰減（真實物理）

  constructor() {
    const { cx, cz, floorR, drop } = GLOBE;
    const add = (geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number) => {
      const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); this.group.add(m); return m;
    };
    const std = (color: string, rough = 0.7, metal = 0) => new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: metal, fog: false });

    // 球裡地面以外的部分：北邊是海，其他是遠方田野（圓盤，被球壁切齊）
    const disc = (y: number, color: string, filter: (z: number) => boolean) => {
      const pts: THREE.Vector2[] = [];
      for (let k = 0; k <= 128; k++) {
        const a = k / 128 * Math.PI * 2, x = Math.cos(a) * floorR, z = Math.sin(a) * floorR;
        if (filter(cz + z * ROOM_K)) pts.push(new THREE.Vector2(x, -z));   // Shape 在 XY 平面，轉成 XZ 時 y → −z
      }
      const shape = new THREE.Shape(pts);
      const m = add(new THREE.ShapeGeometry(shape, 1).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color, roughness: color === '#36606c' ? 0.2 : 1 }), cx, y, cz);
      m.receiveShadow = true;
    };
    disc(-0.2, '#36606c', () => true);                 // 海：整個圓盤，被陸地蓋住的部分看不到
    disc(5.5, '#6f8452', z => z >= 200);                // 陸地：海岸線以南（世界座標，V2.3 地圖的海岸約在 60–200 公尺）
    // 球底的土壤：球在地面以下的部分填滿深色土（從外面看是一層一層的剖面）
    const below = Math.acos(drop / GLOBE_R);            // 地面圓周在球上的極角
    add(new THREE.SphereGeometry(GLOBE_R * 0.998, 96, 32, 0, Math.PI * 2, Math.PI - (Math.PI - below), Math.PI - below), std('#4a3a2a', 1), cx, -drop, cz);
    // 木底座與銅環
    add(new THREE.CylinderGeometry(1500, 1850, BASE_TOP - DESK_TOP, 96), std('#3b2618', 0.5), cx, (BASE_TOP + DESK_TOP) / 2, cz);
    add(new THREE.TorusGeometry(1520, 45, 12, 96).rotateX(Math.PI / 2), std('#b08a4a', 0.3, 0.9), cx, BASE_TOP, cz);
    // 玻璃球：很淡的半透明殼，正面反光（只畫外側，不寫深度，裡面的城市照常看得到）
    this.glass = new THREE.MeshStandardMaterial({ color: '#dfeaf2', roughness: 0.05, metalness: 0.2, transparent: true, opacity: 0, depthWrite: false, fog: false });
    add(new THREE.SphereGeometry(GLOBE_R, 96, 64), this.glass, cx, -drop, cz).renderOrder = 10;

    // 書桌：木頭桌面
    add(new THREE.BoxGeometry(32000, 900, 20000), std('#6b4a32', 0.6), cx, DESK_TOP - 450, cz + 2000).receiveShadow = true;
    // 檯燈（桌子左後方）：底座、燈桿、燈罩，燈罩內側發光
    const lx = cx - 7000, lz = cz - 3500;
    add(new THREE.CylinderGeometry(900, 1100, 300, 32), std('#2d2d30', 0.4, 0.6), lx, DESK_TOP + 150, lz);
    add(new THREE.CylinderGeometry(90, 90, 7000, 12), std('#2d2d30', 0.4, 0.6), lx, DESK_TOP + 3600, lz);
    add(new THREE.ConeGeometry(1600, 1800, 32, 1, true), std('#2f5d4a', 0.5), lx + 600, DESK_TOP + 7200, lz + 600);
    this.lampGlow = new THREE.MeshBasicMaterial({ color: '#ffe2a8', side: THREE.BackSide, fog: false });
    add(new THREE.ConeGeometry(1550, 1750, 32, 1, true), this.lampGlow, lx + 600, DESK_TOP + 7180, lz + 600);
    this.lampLight.position.set(lx + 600, DESK_TOP + 6000, lz + 600);
    this.group.add(this.lampLight);
    // 水杯（桌子右前方）：半透明玻璃杯，裡面半杯水
    const ux = cx + 5200, uz = cz + 3200;
    add(new THREE.CylinderGeometry(700, 600, 2000, 32, 1, true), new THREE.MeshStandardMaterial({ color: '#e8f2f6', transparent: true, opacity: 0.25, roughness: 0.05, side: THREE.DoubleSide, depthWrite: false, fog: false }), ux, DESK_TOP + 1000, uz);
    add(new THREE.CylinderGeometry(640, 600, 1100, 32), new THREE.MeshStandardMaterial({ color: '#9cc6d4', transparent: true, opacity: 0.45, roughness: 0.1, fog: false }), ux, DESK_TOP + 550, uz);
    // 書本：兩本疊在右後方
    add(new THREE.BoxGeometry(4200, 500, 3000), std('#7a2f2a'), cx + 6500, DESK_TOP + 250, cz - 3000).rotation.y = 0.2;
    add(new THREE.BoxGeometry(3800, 450, 2700), std('#2f4a6a'), cx + 6450, DESK_TOP + 725, cz - 2950).rotation.y = 0.05;
    // 房間：後牆、窗戶（窗外天色跟真實時間走）、側牆
    add(new THREE.PlaneGeometry(60000, 40000), std('#d9cfbf', 0.95), cx, DESK_TOP + 12000, cz - 9000);
    this.window = new THREE.MeshBasicMaterial({ color: '#9cc4e4', fog: false });
    add(new THREE.PlaneGeometry(14000, 10000), this.window, cx + 4000, DESK_TOP + 11000, cz - 8990);
    add(new THREE.BoxGeometry(14800, 600, 600), std('#f1ece2'), cx + 4000, DESK_TOP + 5700, cz - 8900);   // 窗台
    add(new THREE.PlaneGeometry(60000, 40000).rotateY(Math.PI / 2), std('#cfc4b2', 0.95), cx - 16000, DESK_TOP + 12000, cz);
    // 以球心為基準縮放：世界座標 = 球心 + K × (設計座標 − 球心)，寫成 position = 球心 × (1 − K)、scale = K
    this.group.position.set(cx * (1 - ROOM_K), 0, cz * (1 - ROOM_K));
    this.group.scale.setScalar(ROOM_K);
    this.group.traverse(o => { const m = o as THREE.Mesh; if (m.isMesh && m.material !== this.glass) m.castShadow = false; });
  }

  // update：t 是微縮程度（0 = 街景，1 = 完全拉遠看到書桌）；realHour 是真實世界的鐘點（窗外天色用）。
  update(t: number, realHour: number): void {
    this.glass.opacity = 0.18 * t;
    this.glass.visible = t > 0.01;
    this.lampLight.intensity = t * 1.2e8 * ROOM_K * ROOM_K;   // 距離縮成 K 倍，平方反比下強度要乘 K² 才維持一樣亮  // 平方反比衰減下，燈到桌面約 8 公里（遊戲尺度），需要很大的強度才有約 2 的照度
    this.lampLight.visible = t > 0.01;
    // 窗外：白天藍、黃昏橘、晚上深藍（真實時間，不是遊戲時間）
    const day = realHour >= 6 && realHour < 17, dusk = realHour >= 17 && realHour < 19;
    this.window.color.set(day ? '#a9cbe6' : dusk ? '#e6a26c' : '#1b2440');
  }
}
