import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { hash2 } from '../sim/rng.ts';
import { CELL_SIZE, GRID, Kind } from '../sim/types.ts';
import { BASE_Y, cellX, cellZ, type StaticMap, type Terrain } from './terrain.ts';

export const GLOBE_R = 31;
export const GLOBE_CY = BASE_Y + Math.sqrt(GLOBE_R * GLOBE_R - 23.6 * 23.6);

// makeGlass：雪花玻璃球的玻璃。用自訂 shader 做菲涅耳反光（越斜看越亮），
// 並讓「靠鏡頭那一側」幾乎透明，玻璃才不會擋住裡面的居民。
// 原理：在片段著色器裡算表面法線和視線的夾角（dot(N, V)）；正對鏡頭時接近 1 → 透明，邊緣接近 0 → 反光。
// 自學關鍵字：Fresnel effect、ShaderMaterial、view-dependent transparency。
export function makeGlass(): { mesh: THREE.Mesh; uniforms: { uFade: { value: number }; uTime: { value: number } } } {
  const uniforms = { uFade: { value: 1 }, uTime: { value: 0 } };
  const mat = new THREE.ShaderMaterial({
    uniforms,
    transparent: true, depthWrite: false, side: THREE.DoubleSide,
    vertexShader: /* glsl */`
      varying vec3 vNv; varying vec3 vW;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vW = wp.xyz;
        // 法線轉到「鏡頭空間」：正交鏡頭的視線固定是 +Z，所以 vNv.z 就是表面正對鏡頭的程度
        vNv = normalize(normalMatrix * normal);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`,
    fragmentShader: /* glsl */`
      uniform float uFade; uniform float uTime;
      varying vec3 vNv; varying vec3 vW;
      void main() {
        float facing = abs(normalize(vNv).z);
        float fres = pow(1.0 - facing, 3.0);
        // 前半球（朝向鏡頭）淡出；背面保留一點反光，看得出是一顆球
        float front = gl_FrontFacing ? uFade : 1.0;
        float a = (0.015 + fres * 0.38) * front;
        // 一條細細的斜高光，像桌燈映在玻璃上（只在前半球，避免和背面疊成一大片白）
        float band = gl_FrontFacing ? smoothstep(0.985, 1.0, sin(vW.x * 0.07 + vW.y * 0.09 + 1.3)) * 0.22 * uFade : 0.0;
        vec3 col = mix(vec3(0.75, 0.85, 0.95), vec3(1.0, 0.93, 0.8), band);
        gl_FragColor = vec4(col, clamp(a + band, 0.0, 0.85));
      }`,
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(GLOBE_R, 96, 64), mat);
  mesh.position.y = GLOBE_CY;
  mesh.renderOrder = 5;
  return { mesh, uniforms };
}

// makeBase：木頭底座、黃銅銘牌和書桌桌面。
export function makeBase(): THREE.Group {
  const g = new THREE.Group();
  const wood = new THREE.MeshStandardMaterial({ map: woodTexture(), roughness: 0.55, metalness: 0 });
  const base = new THREE.Mesh(new THREE.CylinderGeometry(25.5, 29, 6.5, 96, 1), wood);
  base.position.y = BASE_Y - 3.25 - 0.05;
  base.castShadow = true; base.receiveShadow = true;
  g.add(base);
  const lip = new THREE.Mesh(new THREE.TorusGeometry(24.4, 0.6, 12, 96), new THREE.MeshStandardMaterial({ color: '#b08d4a', metalness: 0.9, roughness: 0.3 }));
  lip.rotation.x = Math.PI / 2; lip.position.y = BASE_Y;
  g.add(lip);
  const plate = new THREE.Mesh(new THREE.BoxGeometry(9, 2.2, 0.3), new THREE.MeshStandardMaterial({ map: plateTexture(), metalness: 0.85, roughness: 0.35 }));
  plate.position.set(0, BASE_Y - 3.3, 27.25);
  plate.rotation.x = -0.18;
  g.add(plate);
  const desk = new THREE.Mesh(new THREE.PlaneGeometry(400, 400), new THREE.MeshStandardMaterial({ map: deskTexture(), roughness: 0.7 }));
  desk.rotation.x = -Math.PI / 2; desk.position.y = BASE_Y - 6.6;
  desk.receiveShadow = true;
  g.add(desk);
  return g;
}

// Village：房子、穀倉、廣場火堆、樹。窗戶與火光在晚上會亮。
export class Village {
  group = new THREE.Group();
  windows: THREE.MeshStandardMaterial;
  fire: THREE.PointLight;
  woodStack!: THREE.Group;
  flame: THREE.Mesh;
  plaster: THREE.MeshStandardMaterial;
  thatch: THREE.MeshStandardMaterial;
  private era = 0;

  constructor(map: StaticMap, terrain: Terrain) {
    this.plaster = new THREE.MeshStandardMaterial({ color: '#d8c9a8', roughness: 0.9 });
    const thatch = this.thatch = new THREE.MeshStandardMaterial({ color: '#9b7b3f', roughness: 1, map: thatchTexture() });
    const timber = new THREE.MeshStandardMaterial({ color: '#5b3e25', roughness: 0.8 });
    this.windows = new THREE.MeshStandardMaterial({ color: '#2a2418', emissive: new THREE.Color('#ffb24d'), emissiveIntensity: 0 });

    // place：把模型放到某格；big = 2×2 建築（cell 是左上角，模型要放在四格的正中央）
    const place = (o: THREE.Object3D, cell: number, face: number, big = false) => {
      const off = big ? CELL_SIZE / 2 : 0;
      o.position.set(cellX(cell % GRID) + off, terrain.groundY(cell), cellZ((cell / GRID) | 0) + off);
      o.rotation.y = face;
      o.traverse(m => { if ((m as THREE.Mesh).isMesh) { m.castShadow = true; m.receiveShadow = true; } });
      this.group.add(o);
    };
    const faceDoor = (cell: number, door: number) => {
      const dx = (door % GRID) - (cell % GRID), dz = ((door / GRID) | 0) - ((cell / GRID) | 0);
      return Math.atan2(dx, dz);
    };

    // [舊代碼備查 2026-12-01] 第 6-2 段起民房改由 render/houses.ts 的 Houses 畫：每間房子有自己的時代樣式與改建狀態，
    // 不能再全村共用一個模型、只靠換材質顏色換時代。原本的寫法：
    // // 屋頂：把三角形斷面往前後擠出（Extrude）成兩面斜屋頂，屋簷比牆寬一點
    // const tri = new THREE.Shape([new THREE.Vector2(-0.6, 0), new THREE.Vector2(0.6, 0), new THREE.Vector2(0, 0.52)]);
    // const roofGeo = this.roofGeo = new THREE.ExtrudeGeometry(tri, { depth: 1.0, bevelEnabled: false });
    // roofGeo.translate(0, 0, -0.5); roofGeo.rotateY(Math.PI / 2);
    // // [舊代碼備查 2026-12-01] 原本房子模型直接寫在這個迴圈裡；第 6 階段新蓋的房子也要用同一個模型，抽成 houseModel()。
    // for (const h of map.houses) place(this.houseModel(), h.cell, faceDoor(h.cell, h.door), true);

    const g = map.granary;
    const granary = new THREE.Group();
    const silo = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.55, 1.1, 20), new THREE.MeshStandardMaterial({ color: '#c4ab7c', roughness: 0.85, map: plankTexture() }));
    silo.position.y = 0.55;
    const cone = new THREE.Mesh(new THREE.ConeGeometry(0.66, 0.6, 20), thatch); cone.position.y = 1.4;
    const gdoor = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.42, 0.06), timber); gdoor.position.set(0, 0.21, 0.52);
    const stilts = new THREE.Mesh(new THREE.CylinderGeometry(0.6, 0.6, 0.08, 20), timber); stilts.position.y = 0.04;
    granary.add(stilts, silo, cone, gdoor);
    place(granary, g.cell, faceDoor(g.cell, g.door), true);

    // 廣場：石圈和火堆
    const p = map.plaza;
    const ring = new THREE.Group();
    const stoneMat = new THREE.MeshStandardMaterial({ color: '#7d776d', roughness: 0.95, flatShading: true });
    for (let k = 0; k < 9; k++) {
      const s = new THREE.Mesh(new THREE.DodecahedronGeometry(0.09, 0), stoneMat);
      s.position.set(Math.cos(k / 9 * Math.PI * 2) * 0.28, 0.05, Math.sin(k / 9 * Math.PI * 2) * 0.28);
      ring.add(s);
    }
    const logs = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.4, 6), timber); logs.rotation.z = Math.PI / 2.4; logs.position.y = 0.06;
    this.flame = new THREE.Mesh(new THREE.ConeGeometry(0.11, 0.3, 8), new THREE.MeshStandardMaterial({ color: '#ff9a3c', emissive: new THREE.Color('#ff7a1c'), emissiveIntensity: 2.5, transparent: true, opacity: 0.9 }));
    this.flame.position.y = 0.2;
    this.fire = new THREE.PointLight('#ff9a4a', 0, 9, 1.6);
    this.fire.position.y = 0.5;
    ring.add(logs, this.flame, this.fire);
    place(ring, p, 0);

    // 水井：石砌井口、兩根柱子和小屋頂
    const stone = new THREE.MeshStandardMaterial({ color: '#8a8378', roughness: 0.95 });
    const well = new THREE.Group();
    const ringW = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.22, 0.22, 14, 1, true), stone); ringW.position.y = 0.11;
    const waterTop = new THREE.Mesh(new THREE.CircleGeometry(0.18, 14), new THREE.MeshStandardMaterial({ color: '#2b4a55', roughness: 0.1 }));
    waterTop.rotation.x = -Math.PI / 2; waterTop.position.y = 0.12;
    const postA = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.5, 0.04), timber); postA.position.set(0.18, 0.25, 0);
    const postB = postA.clone(); postB.position.x = -0.18;
    const wellRoof = new THREE.Mesh(new THREE.ConeGeometry(0.3, 0.18, 4), thatch); wellRoof.position.y = 0.58; wellRoof.rotation.y = Math.PI / 4;
    well.add(ringW, waterTop, postA, postB, wellRoof);
    place(well, map.well.cell, 0);

    // 柴堆：三層圓木，高度跟著存量變（每幀由 setWood 調整）
    this.woodStack = new THREE.Group();
    for (let row = 0; row < 3; row++) for (let k = 0; k < 4 - row; k++) {
      const log = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.42, 7), timber);
      log.rotation.x = Math.PI / 2; log.position.set((k - (3 - row) / 2) * 0.1, 0.05 + row * 0.09, 0);
      log.castShadow = true;
      this.woodStack.add(log);
    }
    place(this.woodStack, map.woodpile.cell, 0);

    mergeStatic(this.group, new Set<THREE.Object3D>([this.flame, ...this.woodStack.children]));
  }

  // [舊代碼備查 2026-12-01] houseModel() 由 render/houses.ts 的民房模型表取代（每時代 3–4 種）。原本的寫法：
  // // houseModel：一間民房的模型（牆、斜屋頂、門窗、柱子），原點在 2×2 建地中央、門朝 +Z。
  // // 材質和開局的房子共用，所以換時代時新蓋的房子也會一起換顏色、晚上一起亮燈。
  // houseModel(): THREE.Group {
  // const house = new THREE.Group();
  // const walls = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.62, 0.8), this.plaster); walls.position.y = 0.31;
  // const roof = new THREE.Mesh(this.roofGeo, this.thatch); roof.position.y = 0.62;
  // const door = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.36, 0.04), this.timber); door.position.set(0, 0.18, 0.41);
  // const win = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.14, 0.04), this.windows); win.position.set(0.28, 0.38, 0.41);
  // const win2 = win.clone(); win2.position.x = -0.28;
  // const post = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.62, 0.06), this.timber); post.position.set(0.46, 0.31, 0.38);
  // const post2 = post.clone(); post2.position.x = -0.46;
  // house.add(walls, roof, door, win, win2, post, post2);
  // return house;
  // }

  // setEra：換時代時改房子的牆色與屋頂（茅草貼圖只留在石器、農耕時代）。房子是合併過的模型，換材質顏色就全部一起變。
  setEra(era: number, style: [string, string]): void {
    if (era === this.era) return;
    this.era = era;
    this.plaster.color.set(style[0]);
    this.thatch.color.set(style[1]);
    if (era > 1) this.thatch.map = null;
    this.thatch.needsUpdate = true;
  }

  // setWood：柴堆的高度跟著存量變，200 份是滿的；沒柴時只剩一點木屑。
  setWood(wood: number): void { this.woodStack.scale.set(1, Math.max(0.08, Math.min(1, wood / 200)), 1); }

  // setNight：0 = 白天、1 = 深夜。窗戶亮度與火堆跟著變；火光加一點閃爍。
  setNight(night: number, time: number, hasWood = true): void {
    this.windows.emissiveIntensity = night * 2.2;
    this.flame.visible = hasWood && this.era < 3; // 沒柴就沒有火；有電之後廣場不再生火
    const flicker = 0.85 + Math.sin(time * 13) * 0.08 + Math.sin(time * 7.3) * 0.07;
    this.fire.intensity = this.flame.visible ? (0.6 + night * 5) * flicker : 0;
    this.flame.scale.set(1, flicker, 1);
  }
}

// Forest：模擬裡的樹（可砍、會長回來）。樹幹與樹冠各用一個 InstancedMesh，依可砍量縮放；砍光只剩樹樁。
export class Forest {
  group = new THREE.Group();
  private cells: number[] = [];
  private trunk: THREE.InstancedMesh;
  private crown: THREE.InstancedMesh;
  private base: THREE.Matrix4[] = [];
  private terrain: Terrain;

  constructor(map: StaticMap, terrain: Terrain) {
    this.terrain = terrain;
    for (let i = 0; i < GRID * GRID; i++) if (map.kind[i] === Kind.Tree) this.cells.push(i);
    const trunkGeo = new THREE.CylinderGeometry(0.05, 0.08, 0.5, 6); trunkGeo.translate(0, 0.25, 0);
    const crownGeo = new THREE.IcosahedronGeometry(0.38, 0); crownGeo.translate(0, 0.75, 0);
    this.trunk = new THREE.InstancedMesh(trunkGeo, new THREE.MeshStandardMaterial({ color: '#4d3826', roughness: 1 }), this.cells.length);
    this.crown = new THREE.InstancedMesh(crownGeo, new THREE.MeshStandardMaterial({ color: '#3f6b2e', roughness: 0.9, flatShading: true }), this.cells.length);
    for (const m of [this.trunk, this.crown]) { m.castShadow = true; m.receiveShadow = true; this.group.add(m); }
    // 每棵樹的位置、朝向、大小（用格子雜湊決定，每次都一樣）
    this.cells.forEach(i => {
      const x = i % GRID, y = (i / GRID) | 0;
      const o = new THREE.Object3D();
      o.position.set(cellX(x) + (hash2(x, y, 11) / 1023 - 0.5) * CELL_SIZE, terrain.groundY(i), cellZ(y) + (hash2(x, y, 12) / 1023 - 0.5) * CELL_SIZE);
      o.rotation.y = hash2(x, y, 3) / 160; o.scale.setScalar(0.7 + (hash2(x, y, 5) / 1023) * 0.7);
      o.updateMatrix(); this.base.push(o.matrix.clone());
    });
  }

  // update：依可砍量調整每棵樹的樹冠大小；被砍掉的樹只留矮樹樁。
  update(tree: Int32Array): void {
    const m = new THREE.Matrix4(), sc = new THREE.Matrix4();
    this.cells.forEach((i, k) => {
      const t = Math.max(0, tree[i]) / 100;
      const stump = t < 0.05;
      this.trunk.setMatrixAt(k, m.copy(this.base[k]).multiply(sc.makeScale(1, stump ? 0.25 : 0.6 + t * 0.4, 1)));
      this.crown.setMatrixAt(k, m.copy(this.base[k]).multiply(sc.makeScale(stump ? 0 : 0.3 + t * 0.7, stump ? 0 : 0.3 + t * 0.7, stump ? 0 : 0.3 + t * 0.7)));
    });
    this.trunk.instanceMatrix.needsUpdate = true; this.crown.instanceMatrix.needsUpdate = true;
    void this.terrain;
  }
}

// mergeStatic：把不會動的模型依材質合併成少數幾個大模型。
// 為什麼：每個 Mesh 每一幀都要一次繪製呼叫（draw call），陰影與 AO 還要各再畫一次；
// 230 個小房子零件、樹合併後只剩十來個，CPU 負擔大幅下降。代價是合併後不能再單獨移動某個零件。
// 做法：先把每個零件的世界矩陣「烤」進頂點座標（applyMatrix4），再用 mergeGeometries 接成一個幾何體。
// 自學關鍵字：draw call batching、static batching、BufferGeometryUtils.mergeGeometries。
export function mergeStatic(group: THREE.Group, keep: Set<THREE.Object3D>): void {
  group.updateMatrixWorld(true);
  const inv = group.matrixWorld.clone().invert();
  const byMat = new Map<THREE.Material, THREE.BufferGeometry[]>();
  const remove: THREE.Mesh[] = [];
  group.traverse(o => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || keep.has(m) || Array.isArray(m.material)) return;
    // 統一成「非索引、只有位置／法線／UV」的格式，不同來源的幾何體才接得起來
    let g = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone();
    for (const name of Object.keys(g.attributes)) if (!['position', 'normal', 'uv'].includes(name)) g.deleteAttribute(name);
    if (!g.attributes.uv) g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
    g = g.applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, m.matrixWorld));
    const list = byMat.get(m.material) ?? [];
    list.push(g); byMat.set(m.material, list);
    remove.push(m);
  });
  remove.forEach(m => m.removeFromParent());
  // 移掉零件後留下的空 Group 也清掉（火堆的 Group 因為還有火焰與光源會留著）
  for (const child of [...group.children]) if (child.children.length === 0 && !(child as THREE.Mesh).isMesh) child.removeFromParent();
  for (const [mat, geos] of byMat) {
    const merged = new THREE.Mesh(mergeGeometries(geos, false)!, mat);
    merged.castShadow = true; merged.receiveShadow = true;
    group.add(merged);
  }
}

// ===== 程式產生的貼圖 =====
function canvas(w: number, h: number, draw: (g: CanvasRenderingContext2D) => void, repeat = 1): THREE.CanvasTexture {
  const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
  draw(cv.getContext('2d')!);
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(repeat, repeat);
  t.anisotropy = 8;
  return t;
}

// woodTexture：胡桃木紋（底座用）。
function woodTexture() {
  return canvas(1024, 256, g => {
    g.fillStyle = '#5a3820'; g.fillRect(0, 0, 1024, 256);
    for (let k = 0; k < 160; k++) {
      const y = Math.random() * 256;
      g.strokeStyle = `rgba(${30 + Math.random() * 30},${15 + Math.random() * 15},5,${0.15 + Math.random() * 0.3})`;
      g.lineWidth = 0.5 + Math.random() * 2;
      g.beginPath(); g.moveTo(0, y);
      for (let x = 0; x <= 1024; x += 32) g.lineTo(x, y + Math.sin(x * 0.01 + k) * 4);
      g.stroke();
    }
  });
}

// deskTexture：書桌桌面的木紋，比底座淺。
function deskTexture() {
  return canvas(1024, 1024, g => {
    g.fillStyle = '#3a2a1e'; g.fillRect(0, 0, 1024, 1024);
    for (let k = 0; k < 260; k++) {
      const x = Math.random() * 1024;
      g.strokeStyle = `rgba(${70 + Math.random() * 40},${45 + Math.random() * 25},${25 + Math.random() * 15},${0.15 + Math.random() * 0.25})`;
      g.lineWidth = 0.6 + Math.random() * 3;
      g.beginPath(); g.moveTo(x, 0);
      for (let y = 0; y <= 1024; y += 32) g.lineTo(x + Math.sin(y * 0.006 + k) * 6, y);
      g.stroke();
    }
  }, 4);
}

// plateTexture：黃銅銘牌上的刻字。
function plateTexture() {
  return canvas(512, 128, g => {
    const gr = g.createLinearGradient(0, 0, 512, 128);
    gr.addColorStop(0, '#c9a55a'); gr.addColorStop(0.5, '#e8cf8a'); gr.addColorStop(1, '#a8843e');
    g.fillStyle = gr; g.fillRect(0, 0, 512, 128);
    g.strokeStyle = '#6e5424'; g.lineWidth = 4; g.strokeRect(8, 8, 496, 112);
    g.fillStyle = '#4a3814'; g.font = 'bold 54px "Microsoft JhengHei", "PingFang TC", serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText('玻 璃 球 紀 元', 256, 66);
  });
}

// thatchTexture：茅草屋頂的條紋。
function thatchTexture() {
  return canvas(128, 128, g => {
    g.fillStyle = '#9b7b3f'; g.fillRect(0, 0, 128, 128);
    for (let k = 0; k < 300; k++) {
      g.strokeStyle = `rgba(${90 + Math.random() * 80},${70 + Math.random() * 50},${30 + Math.random() * 20},0.6)`;
      const x = Math.random() * 128, y = Math.random() * 128;
      g.beginPath(); g.moveTo(x, y); g.lineTo(x + (Math.random() - 0.5) * 3, y + 10 + Math.random() * 10); g.stroke();
    }
  }, 2);
}

// plankTexture：穀倉的直木板。
function plankTexture() {
  return canvas(256, 128, g => {
    for (let x = 0; x < 256; x += 16) {
      g.fillStyle = `rgb(${180 + Math.random() * 30},${150 + Math.random() * 25},${105 + Math.random() * 20})`; g.fillRect(x, 0, 16, 128);
      g.fillStyle = 'rgba(60,40,20,0.5)'; g.fillRect(x, 0, 1.5, 128);
    }
  }, 2);
}
