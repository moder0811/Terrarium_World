import * as THREE from 'three';
import type { Snapshot } from '../sim/snapshot.ts';
import { GRID } from '../sim/types.ts';
import { GLOBE_R, GLOBE_CY } from './props.ts';
import { cellX, cellZ, type Terrain } from './terrain.ts';

// FateFx：第 5 階段的畫面：外來軍隊、飛碟、廣場雕像、汙染霧霾。
export class FateFx {
  group = new THREE.Group();
  private soldiers: THREE.InstancedMesh;
  private ufo = new THREE.Group();
  private beam: THREE.Mesh;
  private statues = new THREE.Group();
  private statueCount = -1;
  private haze: THREE.Mesh;
  private terrain: Terrain;
  private plaza: number;

  constructor(terrain: Terrain, plaza: number) {
    this.terrain = terrain; this.plaza = plaza;
    // 敵軍：48 個紅色小兵（一個 InstancedMesh，一次繪製）
    // 比居民大一號、亮紅色帶一點自發光，夜裡在作物中間也看得出來
    const body = new THREE.CapsuleGeometry(0.12, 0.34, 2, 6); body.translate(0, 0.3, 0);
    this.soldiers = new THREE.InstancedMesh(body, new THREE.MeshStandardMaterial({ color: '#e0412f', emissive: new THREE.Color('#5a0f08'), roughness: 0.6 }), 48);
    this.soldiers.castShadow = true; this.soldiers.visible = false; this.soldiers.frustumCulled = false;
    // 飛碟：金屬圓盤 + 玻璃罩 + 一圈燈，底下一道光束
    const disc = new THREE.Mesh(new THREE.CylinderGeometry(1.1, 0.4, 0.25, 32), new THREE.MeshStandardMaterial({ color: '#aeb6bf', metalness: 0.85, roughness: 0.25 }));
    const dome = new THREE.Mesh(new THREE.SphereGeometry(0.45, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2), new THREE.MeshStandardMaterial({ color: '#7fd1c9', transparent: true, opacity: 0.6, emissive: new THREE.Color('#2a8f88'), emissiveIntensity: 0.6 }));
    dome.position.y = 0.1;
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.9, 0.05, 8, 32), new THREE.MeshStandardMaterial({ color: '#9ef7ff', emissive: new THREE.Color('#9ef7ff'), emissiveIntensity: 3 }));
    ring.rotation.x = Math.PI / 2;
    this.beam = new THREE.Mesh(new THREE.ConeGeometry(1.0, 4, 24, 1, true), new THREE.MeshBasicMaterial({ color: '#bffcff', transparent: true, opacity: 0.18, depthWrite: false, side: THREE.DoubleSide }));
    this.beam.position.y = -2;
    this.ufo.add(disc, dome, ring, this.beam);
    this.ufo.visible = false;
    // 汙染霧霾：玻璃球內側一層灰色半透明球殼，汙染越高越濃
    this.haze = new THREE.Mesh(new THREE.SphereGeometry(GLOBE_R - 0.6, 48, 32), new THREE.MeshBasicMaterial({ color: '#77716a', transparent: true, opacity: 0, depthWrite: false, side: THREE.BackSide }));
    this.haze.position.y = GLOBE_CY;
    this.group.add(this.soldiers, this.ufo, this.statues, this.haze);
  }

  // update：每幀依快照更新。progress = 來襲已經過的比例（0..1），用來讓軍隊逼近、飛碟降落。
  update(s: Snapshot, time: number): void {
    const inv = s.invasion;
    const at = (cell: number) => new THREE.Vector3(cellX(cell % GRID), this.terrain.groundY(cell), cellZ((cell / GRID) | 0));
    this.soldiers.visible = !!inv && inv.kind === 'enemy';
    if (inv && inv.kind === 'enemy') {
      const p = at(inv.point), o = new THREE.Object3D();
      for (let k = 0; k < 48; k++) {
        const row = (k / 8) | 0, col = k % 8;
        // 從東邊 6 單位外逼近到集合點東側 1.5 單位
        const x = p.x + 1.5 + row * 0.35 + (1 - Math.min(1, inv.progress * 4)) * 5;
        const z = p.z - 1.4 + col * 0.4;
        o.position.set(x, p.y + Math.abs(Math.sin(time * 6 + k)) * 0.03, z);
        o.rotation.y = -Math.PI / 2; o.updateMatrix();
        this.soldiers.setMatrixAt(k, o.matrix);
      }
      this.soldiers.instanceMatrix.needsUpdate = true;
    }
    this.ufo.visible = !!inv && inv.kind === 'alien';
    if (inv && inv.kind === 'alien') {
      const p = at(inv.point);
      const land = Math.min(1, inv.progress * 8); // 前 1/8 的時間從玻璃頂降下來
      this.ufo.position.set(p.x, p.y + 2.2 + (1 - land) * 22, p.z);
      this.ufo.rotation.y = time * 0.8;
      (this.beam.material as THREE.MeshBasicMaterial).opacity = 0.1 + Math.sin(time * 3) * 0.06;
    }
    (this.haze.material as THREE.MeshBasicMaterial).opacity = Math.min(0.45, s.pollution / 1600);
    if (s.statues.length !== this.statueCount) this.buildStatues(s.statues.length);
  }

  // buildStatues：每位發明人一座雕像，排在廣場四角（石座 + 灰色人像）。
  private buildStatues(n: number): void {
    this.statueCount = n;
    this.statues.clear();
    const stone = new THREE.MeshStandardMaterial({ color: '#a7a39a', roughness: 0.8 });
    const c = new THREE.Vector3(cellX(this.plaza % GRID), this.terrain.groundY(this.plaza), cellZ((this.plaza / GRID) | 0));
    const corners: [number, number][] = [[-1.4, -1.4], [1.4, -1.4], [-1.4, 1.4], [1.4, 1.4]];
    for (let k = 0; k < Math.min(n, 4); k++) {
      const g = new THREE.Group();
      const base = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.2, 0.3), stone); base.position.y = 0.1;
      const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.07, 0.22, 2, 8), stone); body.position.y = 0.38;
      const head = new THREE.Mesh(new THREE.SphereGeometry(0.07, 10, 8), stone); head.position.y = 0.6;
      const arm = new THREE.Mesh(new THREE.CapsuleGeometry(0.025, 0.16, 1, 4), stone); arm.position.set(0.09, 0.55, 0); arm.rotation.z = -2.6; // 舉手指向天空
      g.add(base, body, head, arm);
      g.traverse(o => { o.castShadow = true; o.receiveShadow = true; });
      g.position.set(c.x + corners[k][0], c.y, c.z + corners[k][1]);
      g.lookAt(c.x, c.y, c.z);
      this.statues.add(g);
    }
  }
}
