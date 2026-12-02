// 玻璃球與球外的星空（2026-12-03 使用者決定：整座台北還是裝在玻璃球裡，球外是黑色的太空與星空）。
// 比喻：一顆雪花球飄在太空裡。鏡頭在球裡時看到的是球裡的天空（太陽、月亮、星空，sky.ts）；
// 鏡頭退到球外，天空收起來，背景變成黑色太空，滿天星星與一道銀河，玻璃球只剩邊緣一圈反光。
// [舊代碼備查 2026-12-03] V2.3 的 room.ts（已刪除，git 紀錄裡還有）：玻璃球擺在書桌上，有檯燈、水杯、書本與房間窗戶。
//   這次只沿用玻璃球、球底土壤、木底座與銅環的做法，書桌與房間不放回來；尺寸改成包住 V2.4 的 128 × 128 地圖。
import * as THREE from 'three';
import { CELL_M, MAP_H, MAP_W } from '../sim/consts.ts';
import { COAST } from '../sim/layout.ts';

// 球的尺寸（公尺）。球心在地圖中央的地面以下 drop 公尺；地面（y = 0）切過球，切口是半徑 floorR 的圓。
//   floorR 要大於地圖四個角離中心的距離（約 362 公尺），多出來的一圈補海面與田野；
//   drop 越小球越像一顆完整的半球。玻璃要罩得住東南角的 101（含塔尖約 216 公尺，離中心約 270 公尺）：
//   在水平距離 r 處，玻璃的高度是 √(R² − r²) − drop。r = 280 時約 268 公尺，比 101 高 50 公尺。
export const GLOBE = { cx: MAP_W * CELL_M / 2, cz: MAP_H * CELL_M / 2, floorR: 440, drop: 80 };
export const GLOBE_R = Math.hypot(GLOBE.floorR, GLOBE.drop);   // 球半徑約 447 公尺

// glassHeightAt：水平離球心 r 公尺處，玻璃離地面多高（球外回傳 −Infinity）。測試用來確認球罩得住地圖與 101。
export function glassHeightAt(r: number): number {
  return r >= GLOBE_R ? -Infinity : Math.sqrt(GLOBE_R * GLOBE_R - r * r) - GLOBE.drop;
}

const BASE_H = 70;   // 木底座高度

export class Globe {
  group = new THREE.Group();     // 球、海面圓盤、土壤、底座（固定在世界座標）
  space = new THREE.Group();     // 太空的星星（跟著鏡頭走，永遠在無限遠）
  private glass: THREE.ShaderMaterial;
  private starMat: THREE.ShaderMaterial;

  constructor() {
    const { cx, cz, floorR, drop } = GLOBE, R = GLOBE_R;
    const add = (geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number) => {
      const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); this.group.add(m); return m;
    };
    const std = (color: string, rough = 0.8, metal = 0) => new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: metal });

    // 1. 球裡地面在地圖以外的部分（方形地圖和圓形切口之間）：北邊接海，其他三邊是田野。
    //   海面整個圓盤鋪在海平面；田野是海岸線以南的部分，高度和平地差不多，接在地圖邊緣外面。
    const coastZ = (Math.max(...COAST.map(p => p[1])) + 2) * CELL_M;   // 海岸線最南的地方再往南 2 格：田野從這裡開始
    const disc = (y: number, color: string, keep: (z: number) => boolean, rough: number) => {
      const pts: THREE.Vector2[] = [];
      for (let k = 0; k <= 160; k++) {
        const a = k / 160 * Math.PI * 2, x = Math.cos(a) * floorR, z = Math.sin(a) * floorR;
        // 被切掉的部分用直線接起來（Shape 會自動把相鄰的點連成邊）
        pts.push(new THREE.Vector2(x, -(keep(cz + z) ? z : coastZ - cz)));   // Shape 在 XY 平面，轉到 XZ 時 y → −z
      }
      // 中間挖掉地圖那塊方形（Shape 的 holes）：地圖裡的沙灘、河道比圓盤低，不挖的話圓盤會從底下冒出來蓋住
      const shape = new THREE.Shape(pts), hw = MAP_W * CELL_M / 2, hh = MAP_H * CELL_M / 2;
      shape.holes.push(new THREE.Path([new THREE.Vector2(-hw, -hh), new THREE.Vector2(hw, -hh), new THREE.Vector2(hw, hh), new THREE.Vector2(-hw, hh)]));
      const m = add(new THREE.ShapeGeometry(shape, 1).rotateX(-Math.PI / 2), std(color, rough), cx, y, cz);
      m.receiveShadow = true;
    };
    disc(-0.6, '#3e6a72', () => true, 0.25);          // 海（顏色跟地圖的水面一樣）
    // [舊代碼備查 2026-12-03] 第一版 '#8ea24e'：太陽下偏淡黃，和地圖裡的田差太多，一眼看出是兩塊
    disc(4.8, '#6d8a45', z => z >= coastZ, 1);         // 田野（比平地 6 公尺低一點，不會蓋到地圖邊緣的地形）

    // 2. 球底的土壤：地面以下的半顆球填滿深色土，從球外看是一碗土，球裡的城市像種在上面
    const below = Math.acos(drop / R);                 // 地面切口在球上的極角（從球心往上量）
    // 土壤的表面朝下、太陽從上面照不到，會黑成一片和太空分不出來：加一點自發光（emissive），在太空裡也看得出是棕色的土
    // [舊代碼備查 2026-12-03] 第一版只有 std('#4a3a2a', 1)
    const soil = std('#5a4430', 1); soil.emissive.set('#2e2116');
    add(new THREE.SphereGeometry(R * 0.997, 96, 24, 0, Math.PI * 2, below, Math.PI - below), soil, cx, -drop, cz);
    // 土壤頂面的邊（地面切口那一圈）從球外看會露出斷面：加一圈稍深的土色環，看起來像土層
    add(new THREE.CylinderGeometry(floorR + 1, floorR + 1, 8, 128, 1, true), std('#3a2c1f', 1), cx, -4, cz);

    // 3. 木底座與銅環：球底坐在一個木頭圓台上
    const baseTop = -drop - R * 0.86;
    add(new THREE.CylinderGeometry(R * 0.62, R * 0.78, BASE_H, 96), std('#3b2618', 0.5), cx, baseTop - BASE_H / 2, cz);
    add(new THREE.CylinderGeometry(R * 0.8, R * 0.8, 10, 96), std('#2e1d12', 0.6), cx, baseTop - BASE_H - 5, cz);
    add(new THREE.TorusGeometry(R * 0.63, 6, 12, 96).rotateX(Math.PI / 2), std('#b08a4a', 0.3, 0.9), cx, baseTop, cz);

    // 4. 玻璃：只畫邊緣的反光（菲涅耳效應：視線越斜著擦過玻璃，反射越強，所以球的輪廓亮、正面幾乎透明）
    //   加上太陽的一個小亮點。不寫深度，裡面的城市照常看得到。
    //   自學關鍵字：Fresnel effect、Schlick approximation、rim lighting。
    this.glass = new THREE.ShaderMaterial({
      uniforms: { sunDir: { value: new THREE.Vector3(0, 1, 0) }, fade: { value: 0 } },
      vertexShader: [
        'varying vec3 vN; varying vec3 vV;',
        'void main(){',
        '  vec4 wp = modelMatrix * vec4(position, 1.0);',
        '  vN = normalize(mat3(modelMatrix) * normal);',
        '  vV = normalize(cameraPosition - wp.xyz);',
        '  gl_Position = projectionMatrix * viewMatrix * wp;',
        '}',
      ].join('\n'),
      fragmentShader: [
        'uniform vec3 sunDir; uniform float fade; varying vec3 vN; varying vec3 vV;',
        'void main(){',
        '  vec3 n = normalize(vN), v = normalize(vV);',
        '  float rim = pow(1.0 - abs(dot(n, v)), 3.0);',                     // 邊緣 1、正面 0
        '  float spec = pow(max(dot(reflect(-normalize(sunDir), n), v), 0.0), 120.0);',
        '  float a = (0.03 + 0.55 * rim + 0.8 * spec) * fade;',
        '  gl_FragColor = vec4(mix(vec3(0.78, 0.88, 0.96), vec3(1.0), spec), a);',
        '}',
      ].join('\n'),
      transparent: true, depthWrite: false,
    });
    const shell = add(new THREE.SphereGeometry(R, 128, 64), this.glass, cx, -drop, cz);
    shell.renderOrder = 10;   // 透明的東西最後畫，才疊得上去
    this.group.traverse(o => { const m = o as THREE.Mesh; if (m.isMesh) { m.castShadow = false; } });

    // 5. 太空的星星：3,500 顆，四成擠在一條傾斜的帶子上（銀河），其餘均勻散在天上。
    //   點大小與亮度依隨機的「星等」：暗星多、亮星少（亮度分布用 u^4，大部分接近暗的那頭）。
    //   顏色有點藍白、有點偏黃，像真的星空。固定種子，每次開都一樣。
    let seed = 11;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    const n = 3500, pos = new Float32Array(n * 3), col = new Float32Array(n * 3), size = new Float32Array(n);
    const band = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.9, 0.3, 0.5));   // 銀河的傾斜方向
    const v = new THREE.Vector3();
    for (let i = 0; i < n; i++) {
      if (i < n * 0.4) {
        // 銀河：在赤道附近（緯度呈常態分布，用兩個亂數相加近似），再整條轉斜
        const lon = rnd() * Math.PI * 2, lat = (rnd() + rnd() + rnd() - 1.5) * 0.18;
        v.set(Math.cos(lat) * Math.cos(lon), Math.sin(lat), Math.cos(lat) * Math.sin(lon)).applyQuaternion(band);
      } else {
        // 均勻分布在球面上：z 均勻、角度均勻（直接用經緯度均勻取會擠在兩極）
        const z = rnd() * 2 - 1, a = rnd() * Math.PI * 2, r = Math.sqrt(1 - z * z);
        v.set(r * Math.cos(a), z, r * Math.sin(a));
      }
      pos.set([v.x * 4000, v.y * 4000, v.z * 4000], i * 3);
      const b = Math.pow(rnd(), 4), t = rnd();
      size[i] = 1.2 + b * 4.5;
      const c = new THREE.Color().setRGB(0.85 + 0.15 * t, 0.88, 1.0 - 0.2 * t).multiplyScalar(0.45 + 0.55 * b);
      col.set([c.r, c.g, c.b], i * 3);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    g.setAttribute('size', new THREE.BufferAttribute(size, 1));
    this.starMat = new THREE.ShaderMaterial({
      uniforms: { fade: { value: 0 }, px: { value: 1 } },
      vertexShader: [
        'attribute float size; attribute vec3 color; uniform float px; varying vec3 vC;',
        'void main(){ vC = color; gl_PointSize = size * px; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      ].join('\n'),
      fragmentShader: 'uniform float fade; varying vec3 vC; void main(){ float r = length(gl_PointCoord - 0.5); if (r > 0.5) discard; gl_FragColor = vec4(vC, fade * smoothstep(0.5, 0.1, r)); }',
      transparent: true, depthWrite: false,
    });
    const stars = new THREE.Points(g, this.starMat);
    stars.frustumCulled = false; stars.renderOrder = -20;
    this.space.add(stars);
  }

  // outside：鏡頭在球外的程度 0..1（球裡 0；退到球外 1；在玻璃附近平滑過渡，不會一下子切換）。
  static outside(cam: THREE.Vector3): number {
    const d = Math.hypot(cam.x - GLOBE.cx, cam.y + GLOBE.drop, cam.z - GLOBE.cz);
    return THREE.MathUtils.smoothstep(d, GLOBE_R * 0.92, GLOBE_R * 1.08);
  }

  // update：每幀呼叫。out 是 outside() 的值；sunDir 是太陽方向（玻璃上的亮點）；pxRatio 是螢幕像素比。
  update(cam: THREE.Vector3, out: number, sunDir: THREE.Vector3, pxRatio: number): void {
    this.space.position.copy(cam);          // 星星跟著鏡頭走：怎麼移動都在無限遠
    this.starMat.uniforms.fade.value = out;
    this.starMat.uniforms.px.value = pxRatio;
    this.space.visible = out > 0.01;
    // 玻璃：在球裡時幾乎看不到（只留很淡的反光，貼近玻璃時才看得出有一層殼）
    this.glass.uniforms.fade.value = 0.25 + 0.75 * out;
    this.glass.uniforms.sunDir.value.copy(sunDir);
  }
}
