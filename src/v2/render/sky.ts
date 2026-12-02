// 天空與星空（S7，SPEC V2.4 第 3.4、12.8 節）：拿掉書桌上的玻璃球之後，模型台浮在真正的天空下。
// 比喻：天文館的圓頂。太陽、月亮、星星都貼在一顆以鏡頭為中心的超大球面上，鏡頭走到哪球就跟到哪，看起來就像無限遠。
//
// - 太陽：畫在燈光（Stage 的平行光）照過來的方向，影子和太陽位置一致。
// - 月亮：一顆球，著色器用「太陽在哪個方向」決定哪一半亮，所以月相是自然算出來的：
//   月亮在天空上跟太陽隔多遠，就亮多少（同一側是新月、對面是滿月）。週期 MOON_DAYS 個遊戲日。
// - 星星：約 75 顆亮星的真實赤經、赤緯（J2000），依台北緯度（北緯 25 度）換成地平座標（高度角、方位角）。
//   太陽在星空中的位置隨遊戲年份前進（遊戲一年 24 天），所以夏夜看到天蠍座與夏季大三角、冬夜看到獵戶座；北極星固定在北方約 25 度高。
//   亮度依星等；光害隨年代增加（看得到的最暗星等變小）；停電範圍越大，星星恢復得越多。
// - 星座連線（小熊座、北斗七星、獵戶座、天蠍座、夏季大三角、仙后座）只在「仰望」時顯示。
// - 雲海：模型台四周一圈雲朵加一片雲底，蓋住地圖邊界的斷面。
// 這個模組只管畫面，不動模擬，不影響確定性與存檔。
// 自學關鍵字：celestial sphere（天球）、equatorial to horizontal coordinates（赤道座標轉地平座標）、local sidereal time（地方恆星時）、
//            apparent magnitude（視星等）、limiting magnitude（極限星等）、Bortle scale（光害等級）。
import * as THREE from 'three';
import { CELL_M, MAP_H, MAP_W } from '../sim/consts.ts';

const R = 5000;              // 天球半徑（公尺）：比地圖大很多，又在相機的 far 之內（far = 距離 × 4 + 12000）
const LAT = 25 * Math.PI / 180;   // 台北的緯度
export const MOON_DAYS = 30;      // 月相週期（遊戲日，SPEC V2.4 第 12.8 節）

// 亮星表：[名稱, 赤經（小時）, 赤緯（度）, 視星等]。數值是天文事實（J2000），手動輸入，不另外下載星表。
const STARS: [string, number, number, number][] = [
  ['Sirius', 6.752, -16.716, -1.46], ['Canopus', 6.399, -52.70, -0.74], ['Arcturus', 14.261, 19.18, -0.05], ['Vega', 18.616, 38.78, 0.03],
  ['Capella', 5.278, 46.00, 0.08], ['Rigel', 5.242, -8.20, 0.13], ['Procyon', 7.655, 5.22, 0.34], ['Betelgeuse', 5.919, 7.41, 0.42],
  ['Altair', 19.846, 8.87, 0.76], ['Aldebaran', 4.599, 16.51, 0.86], ['Antares', 16.490, -26.43, 0.96], ['Spica', 13.420, -11.16, 0.97],
  ['Pollux', 7.755, 28.03, 1.14], ['Fomalhaut', 22.961, -29.62, 1.16], ['Deneb', 20.690, 45.28, 1.25], ['Regulus', 10.140, 11.97, 1.35],
  ['Adhara', 6.977, -28.97, 1.50], ['Castor', 7.577, 31.89, 1.58], ['Shaula', 17.560, -37.10, 1.62], ['Bellatrix', 5.419, 6.35, 1.64],
  ['Elnath', 5.438, 28.61, 1.65], ['Alnilam', 5.604, -1.20, 1.69], ['Alnitak', 5.679, -1.94, 1.77], ['Mintaka', 5.533, -0.30, 2.23],
  ['Saiph', 5.796, -9.67, 2.06], ['Alioth', 12.900, 55.96, 1.77], ['Dubhe', 11.062, 61.75, 1.79], ['Merak', 11.031, 56.38, 2.37],
  ['Phecda', 11.897, 53.69, 2.44], ['Megrez', 12.257, 57.03, 3.31], ['Mizar', 13.399, 54.93, 2.23], ['Alkaid', 13.792, 49.31, 1.86],
  ['Polaris', 2.530, 89.26, 1.98], ['Kochab', 14.845, 74.16, 2.08], ['Pherkad', 15.345, 71.83, 3.05], ['Yildun', 17.537, 86.59, 4.35],
  ['epsUMi', 16.766, 82.04, 4.21], ['zetaUMi', 15.734, 77.79, 4.32], ['etaUMi', 16.292, 75.76, 4.95],
  ['Caph', 0.153, 59.15, 2.27], ['Schedar', 0.675, 56.54, 2.24], ['gammaCas', 0.945, 60.72, 2.47], ['Ruchbah', 1.430, 60.24, 2.68], ['Segin', 1.907, 63.67, 3.37],
  ['Dschubba', 16.006, -22.62, 2.29], ['Acrab', 16.091, -19.81, 2.62], ['piSco', 15.981, -26.11, 2.89], ['sigmaSco', 16.353, -25.59, 2.88],
  ['tauSco', 16.598, -28.22, 2.82], ['epsSco', 16.836, -34.29, 2.29], ['mu1Sco', 16.864, -38.05, 3.0], ['zeta2Sco', 16.909, -42.36, 3.62],
  ['etaSco', 17.202, -43.24, 3.33], ['Sargas', 17.622, -43.00, 1.86], ['iota1Sco', 17.793, -40.13, 2.99], ['kappaSco', 17.708, -39.03, 2.39],
  ['Mirfak', 3.405, 49.86, 1.79], ['Alpheratz', 0.140, 29.09, 2.06], ['Hamal', 2.120, 23.46, 2.0], ['Denebola', 11.818, 14.57, 2.13],
  ['Algieba', 10.333, 19.84, 2.08], ['Alphecca', 15.578, 26.71, 2.23], ['Rasalhague', 17.582, 12.56, 2.08], ['Nunki', 18.921, -26.30, 2.05],
  ['KausAustralis', 18.403, -34.38, 1.85], ['Enif', 21.736, 9.88, 2.39], ['Markab', 23.079, 15.21, 2.48], ['Scheat', 23.063, 28.08, 2.42],
  ['Mirach', 1.163, 35.62, 2.05], ['Almach', 2.065, 42.33, 2.1], ['Algol', 3.136, 40.96, 2.1], ['Menkalinan', 5.992, 44.95, 1.9],
  ['Alhena', 6.629, 16.40, 1.92], ['Wezen', 7.140, -26.39, 1.83], ['Mirzam', 6.378, -17.96, 1.98], ['Alphard', 9.460, -8.66, 1.98],
  ['Diphda', 0.727, -17.99, 2.04], ['Eltanin', 17.943, 51.49, 2.23], ['Sadr', 20.370, 40.26, 2.23], ['Albireo', 19.512, 27.96, 3.05],
  ['GienahCyg', 20.770, 33.97, 2.48], ['deltaCyg', 19.750, 45.13, 2.87], ['Tarazed', 19.771, 10.61, 2.72], ['Zubenelgenubi', 14.848, -16.04, 2.75],
];
// 星座連線（只在仰望時顯示）
const LINES: [string, string][] = [
  // 小熊座（小北斗），北極星在杓柄末端
  ['Polaris', 'Yildun'], ['Yildun', 'epsUMi'], ['epsUMi', 'zetaUMi'], ['zetaUMi', 'Kochab'], ['Kochab', 'Pherkad'], ['Pherkad', 'etaUMi'], ['etaUMi', 'zetaUMi'],
  // 北斗七星
  ['Dubhe', 'Merak'], ['Merak', 'Phecda'], ['Phecda', 'Megrez'], ['Megrez', 'Dubhe'], ['Megrez', 'Alioth'], ['Alioth', 'Mizar'], ['Mizar', 'Alkaid'],
  // 獵戶座
  ['Betelgeuse', 'Bellatrix'], ['Betelgeuse', 'Alnitak'], ['Bellatrix', 'Mintaka'], ['Mintaka', 'Alnilam'], ['Alnilam', 'Alnitak'], ['Alnitak', 'Saiph'], ['Mintaka', 'Rigel'], ['Saiph', 'Rigel'],
  // 天蠍座
  ['Acrab', 'Dschubba'], ['Dschubba', 'piSco'], ['Dschubba', 'sigmaSco'], ['sigmaSco', 'Antares'], ['Antares', 'tauSco'], ['tauSco', 'epsSco'], ['epsSco', 'mu1Sco'],
  ['mu1Sco', 'zeta2Sco'], ['zeta2Sco', 'etaSco'], ['etaSco', 'Sargas'], ['Sargas', 'iota1Sco'], ['iota1Sco', 'kappaSco'], ['kappaSco', 'Shaula'],
  // 夏季大三角
  ['Vega', 'Deneb'], ['Deneb', 'Altair'], ['Altair', 'Vega'],
  // 仙后座（W 字）
  ['Caph', 'Schedar'], ['Schedar', 'gammaCas'], ['gammaCas', 'Ruchbah'], ['Ruchbah', 'Segin'],
];

// limitMag：某一年在城市裡看得到的最暗星等（光害隨年代增加，SPEC V2.4 第 12.8 節）。
// 1945 年滿天星斗（6 等星都看得到）→ 起飛年代 4.5 → 繁華 3 → 捷運 2.2 → 現在只剩約 1.6 等以上的亮星。年份之間線性內插。
export function limitMag(year: number): number {
  const T: [number, number][] = [[1945, 6.0], [1960, 4.5], [1980, 3.0], [1996, 2.2], [2010, 1.6]];
  if (year <= T[0][0]) return T[0][1];
  for (let i = 1; i < T.length; i++) if (year <= T[i][0]) {
    const [y0, m0] = T[i - 1], [y1, m1] = T[i];
    return m0 + (m1 - m0) * (year - y0) / (y1 - y0);
  }
  return T[T.length - 1][1];
}

// starDir：赤經 ra（小時）、赤緯 dec（度）的星，在地方恆星時 lst（小時）時的方向（世界座標單位向量）。
// 世界座標：東 = +X、上 = +Y、北 = −Z（地圖 y 往南增加，所以南是 +Z）。
// 公式：時角 H = LST − RA；高度角 sin(alt) = sinφ sinδ + cosφ cosδ cosH；方位角由北往東量。
export function starDir(ra: number, dec: number, lst: number, out = new THREE.Vector3()): THREE.Vector3 {
  const H = (lst - ra) * 15 * Math.PI / 180, d = dec * Math.PI / 180;
  const sinAlt = Math.sin(LAT) * Math.sin(d) + Math.cos(LAT) * Math.cos(d) * Math.cos(H);
  const alt = Math.asin(Math.max(-1, Math.min(1, sinAlt)));
  const cosAz = (Math.sin(d) - sinAlt * Math.sin(LAT)) / (Math.cos(alt) * Math.cos(LAT) || 1e-9);
  const sinAz = -Math.cos(d) * Math.sin(H) / (Math.cos(alt) || 1e-9);
  const az = Math.atan2(sinAz, cosAz);
  return out.set(Math.cos(alt) * Math.sin(az), Math.sin(alt), -Math.cos(alt) * Math.cos(az));
}

// siderealTime：遊戲時間的地方恆星時（小時）。遊戲一年 24 天，第 0 天是春分（太陽赤經 0 時）；
// 午夜的恆星時 = 太陽赤經 + 12 小時，之後每小時加 1（忽略恆星日與太陽日的 4 分鐘差，遊戲用不到）。
export function siderealTime(dayOfYear: number, hour: number, daysPerYear = 24): number {
  const sunRA = 24 * (dayOfYear / daysPerYear);
  return (((sunRA + hour - 12) % 24) + 24) % 24;
}

export class Sky {
  group = new THREE.Group();       // 跟著鏡頭走的天球（太陽、月亮、星星）
  clouds = new THREE.Group();      // 固定在世界裡的雲海（模型台四周）
  private sun: THREE.Mesh;
  private moon: THREE.Mesh;
  private moonMat: THREE.ShaderMaterial;
  private stars: THREE.Points;
  private starMat: THREE.ShaderMaterial;
  private lines: THREE.LineSegments;
  private lineMat: THREE.LineBasicMaterial;
  private v = new THREE.Vector3();
  moonLight = 0;                   // 這一刻月光的亮度 0..1（Stage 用來加一點夜裡的天光）
  visibleStars = 0;                // 這一刻看得到幾顆星（測試、效能面板用）

  constructor() {
    // 太陽：發光的圓盤（不受霧與燈光影響），外圈一層淡淡的光暈
    this.sun = new THREE.Mesh(new THREE.CircleGeometry(110, 32), new THREE.MeshBasicMaterial({ color: '#fff3c4', fog: false, depthWrite: false }));
    const halo = new THREE.Mesh(new THREE.CircleGeometry(260, 32), new THREE.MeshBasicMaterial({ color: '#ffe6a0', transparent: true, opacity: 0.25, fog: false, depthWrite: false }));
    halo.position.z = -1; this.sun.add(halo);
    // 月亮：球體 + 著色器，亮面朝太陽（sunDir 是太陽方向的世界向量），暗面留一點地球反照的微光
    this.moonMat = new THREE.ShaderMaterial({
      uniforms: { sunDir: { value: new THREE.Vector3(0, 1, 0) }, fade: { value: 1 } },
      vertexShader: 'varying vec3 vN; void main(){ vN = normalize(mat3(modelMatrix) * normal); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
      fragmentShader: 'uniform vec3 sunDir; uniform float fade; varying vec3 vN; void main(){ float l = smoothstep(-0.05, 0.15, dot(normalize(vN), sunDir)); vec3 c = mix(vec3(0.06,0.07,0.09), vec3(0.96,0.95,0.88), l); gl_FragColor = vec4(c, fade); }',
      transparent: true, depthWrite: false, fog: false,
    });
    this.moon = new THREE.Mesh(new THREE.SphereGeometry(70, 24, 16), this.moonMat);
    // 星星：每顆一個點，大小與亮度依星等（越亮的星等數字越小），透明度由極限星等與夜色決定
    const n = STARS.length, pos = new Float32Array(n * 3), mag = new Float32Array(n);
    STARS.forEach((s, i) => { mag[i] = s[3]; });
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('mag', new THREE.BufferAttribute(mag, 1));
    this.starMat = new THREE.ShaderMaterial({
      uniforms: { limit: { value: 6 }, night: { value: 0 }, px: { value: 1 } },
      vertexShader: [
        'attribute float mag; uniform float limit; uniform float night; uniform float px; varying float vA;',
        'void main(){',
        '  vA = clamp((limit - mag) / 0.8, 0.0, 1.0) * night;',          // 比極限星等亮 0.8 等以上才完整亮，邊界的星淡淡的
        '  gl_PointSize = px * clamp(5.0 - mag * 1.1, 1.6, 7.5);',        // 天狼星約 7 像素、5 等星約 1.6 像素
        '  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);',
        '}',
      ].join('\n'),
      fragmentShader: 'varying float vA; void main(){ vec2 d = gl_PointCoord - 0.5; float r = length(d); if (r > 0.5) discard; gl_FragColor = vec4(1.0, 0.97, 0.9, vA * smoothstep(0.5, 0.15, r)); }',
      transparent: true, depthWrite: false, fog: false,
    });
    this.stars = new THREE.Points(g, this.starMat);
    this.stars.frustumCulled = false;
    // 星座連線
    const idx = new Map(STARS.map((s, i) => [s[0], i]));
    const lp = new Float32Array(LINES.length * 6);
    const lg = new THREE.BufferGeometry();
    lg.setAttribute('position', new THREE.BufferAttribute(lp, 3));
    this.lineMat = new THREE.LineBasicMaterial({ color: '#9fc4ff', transparent: true, opacity: 0, fog: false, depthWrite: false });
    this.lines = new THREE.LineSegments(lg, this.lineMat);
    this.lines.frustumCulled = false;
    this.lines.userData.pairs = LINES.map(([a, b]) => [idx.get(a)!, idx.get(b)!]);
    for (const o of [this.sun, this.moon, this.stars, this.lines]) { o.renderOrder = -10; this.group.add(o); }
    this.buildClouds();
  }

  // buildClouds：雲海。模型台（地圖）四邊外側排一圈雲朵（扁平的多面體球，水平大小 22–83 公尺；最內側離地圖外框至少 4 公尺），
  // 再在海平面下 18 公尺鋪一大片雲底；遠處融進霧裡，看不出地圖是一塊切下來的方塊。
  private buildClouds(): void {
    const W = MAP_W * CELL_M, H = MAP_H * CELL_M;
    const geo = new THREE.IcosahedronGeometry(1, 2);
    const mat = new THREE.MeshStandardMaterial({ color: '#f4f6fa', roughness: 1, flatShading: true });
    const count = 260, im = new THREE.InstancedMesh(geo, mat, count);
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), s = new THREE.Vector3();
    let seed = 7;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };   // 固定種子的亂數：每次開都一樣
    for (let i = 0; i < count; i++) {
      // 沿著地圖外框繞一圈：t 是周長上的位置，往外推 5–60 公尺
      // [舊代碼備查 2026-12-02] 第一版往外 5–60 公尺、半徑 18–45 公尺、高度 −14～+2：實看雲朵太大，前景的雲蓋住大安與台大
      // [舊代碼備查 2026-12-03] S7 版本：中心往外 6–40 公尺，但雲朵水平半寬可達 40 公尺，雲會伸進地圖裡 30 多公尺，
      //   把北邊只有約 40 公尺寬的海整條蓋住（使用者遠看以為海不見了）。原本寫法：
      //   const t = rnd() * 2 * (W + H), out = 6 + rnd() * 34; …; const r = 9 + rnd() * 14; p.y = -12 + rnd() * 8; s.set(…)
      // 改成先決定雲朵大小，再把中心推到「半寬 + 4 公尺」以外：雲朵最內側一定在地圖外框外面，不會蓋到海岸與聚落。
      const t = rnd() * 2 * (W + H), r = 9 + rnd() * 14;
      s.set(r * (1.2 + rnd() * 0.6), r * (0.45 + rnd() * 0.25), r * (1.2 + rnd() * 0.6));
      const out = 4 + Math.max(s.x, s.z) + rnd() * 30;   // 雲朵會隨機轉向，用較長的半軸算才保險
      if (t < W) p.set(t, 0, -out); else if (t < W + H) p.set(W + out, 0, t - W); else if (t < 2 * W + H) p.set(2 * W + H - t, 0, H + out); else p.set(-out, 0, 2 * (W + H) - t);
      // 高度：雲頂最多比海平面高約 4 公尺（原本可到 +12 公尺，遠看會擋住地圖邊緣）
      p.y = -2 - s.y * 0.6 - rnd() * 4;
      q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), rnd() * Math.PI);
      im.setMatrixAt(i, m4.compose(p, q, s));
    }
    im.receiveShadow = true;
    const floor = new THREE.Mesh(new THREE.CircleGeometry(6000, 48).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: '#e9eef5', roughness: 1 }));
    floor.position.set(W / 2, -18, H / 2);
    this.clouds.add(im, floor);
  }

  // update：每幀呼叫。cam 是鏡頭位置；sunDir 是燈光的太陽方向（世界單位向量）；dayOfYear、hour 是遊戲日期與鐘點；
  // night 是夜色 0..1；year 決定光害；outage 是鏡頭附近停電的程度 0..1；gaze 是不是在仰望（顯示星座連線）；pxRatio 是螢幕像素比。
  update(cam: THREE.Vector3, sunDir: THREE.Vector3, dayOfYear: number, hour: number, night: number, year: number, outage: number, gaze: boolean, pxRatio: number): void {
    this.group.position.copy(cam);
    // 太陽
    this.sun.position.copy(sunDir).multiplyScalar(R * 0.95);
    this.sun.lookAt(cam);
    this.sun.visible = sunDir.y > -0.08;
    // 月亮：沿太陽的同一條軌跡，往後落 phase × 360 度（新月在太陽旁、滿月在對面）；只在地平線上時畫
    const phase = (((dayOfYear + 0.5) % MOON_DAYS) + MOON_DAYS) % MOON_DAYS / MOON_DAYS;
    const sunAng = Math.atan2(sunDir.y, sunDir.x), off = phase * Math.PI * 2;
    const ma = sunAng - off;
    this.v.set(Math.cos(ma) * Math.hypot(sunDir.x, sunDir.y), Math.sin(ma) * Math.hypot(sunDir.x, sunDir.y), sunDir.z).normalize();
    this.moon.position.copy(this.v).multiplyScalar(R * 0.9);
    this.moon.visible = this.v.y > -0.05;
    this.moonMat.uniforms.sunDir.value.copy(sunDir);
    this.moonMat.uniforms.fade.value = 0.35 + 0.65 * night;     // 白天的月亮淡淡的
    const full = (1 - Math.cos(off)) / 2;                        // 0 新月 … 1 滿月
    this.moonLight = this.moon.visible ? full * night : 0;
    // 星星：依恆星時擺位置；停電時極限星等往 6 等回升（停電範圍越大越多）
    const lst = siderealTime(dayOfYear, hour);
    const pos = this.stars.geometry.getAttribute('position') as THREE.BufferAttribute;
    STARS.forEach((s, i) => { starDir(s[1], s[2], lst, this.v); pos.setXYZ(i, this.v.x * R * 0.85, this.v.y * R * 0.85, this.v.z * R * 0.85); });
    pos.needsUpdate = true;
    const lim = limitMag(year) + (6 - limitMag(year)) * Math.max(0, Math.min(1, outage));
    this.starMat.uniforms.limit.value = lim;
    this.starMat.uniforms.night.value = night;
    this.starMat.uniforms.px.value = pxRatio;
    this.visibleStars = night > 0.3 ? STARS.filter((s, i) => s[3] < lim && pos.getY(i) > 0).length : 0;
    // 星座連線：仰望時才淡入；兩端都在地平線上、而且至少一端看得到才畫
    const lp = this.lines.geometry.getAttribute('position') as THREE.BufferAttribute;
    (this.lines.userData.pairs as [number, number][]).forEach(([a, b], k) => {
      const ok = pos.getY(a) > 0 && pos.getY(b) > 0 && Math.min(STARS[a][3], STARS[b][3]) < lim;
      for (const [j, i] of [[0, a], [1, b]]) lp.setXYZ(k * 2 + j, ok ? pos.getX(i) : 0, ok ? pos.getY(i) : 0, ok ? pos.getZ(i) : 0);
    });
    lp.needsUpdate = true;
    this.lineMat.opacity += ((gaze ? 0.55 * night : 0) - this.lineMat.opacity) * 0.1;
  }

  // dirOf：某顆星此刻的方向（測試用）。
  dirOf(name: string, dayOfYear: number, hour: number): THREE.Vector3 | null {
    const s = STARS.find(x => x[0] === name);
    return s ? starDir(s[1], s[2], siderealTime(dayOfYear, hour)) : null;
  }
}
