// V2「平行台北」進入點：建立舞台、啟動模擬 Worker，把快照、HUD 與效能面板接起來。
import { CELL_M, FP, MAP_H, MAP_W, MINUTES_PER_TICK, START_YEAR, TICKS_PER_DAY, TICKS_PER_YEAR } from './sim/consts.ts';
import * as THREE from 'three';
import { Act, ACT_NAMES, getStatic, SNAP_STRIDE } from './sim/world.ts';
import { DISTRICTS } from './sim/layout.ts';
import type { Chronicle } from './sim/events.ts';
import { ERAS, eraOfYear, yearOf } from './sim/city.ts';
import { detectQuality, OVERVIEW_DIST, QUALITY, Stage, type Quality } from './render/stage.ts';
import type { RosterEntry, ToMain, ToWorker } from './worker/protocol.ts';
import { isFemaleName } from './render/people.ts';
import { Wheel, type WheelItem } from '../ui/wheel.ts';
import type { Quake } from './sim/disaster.ts';
import { Sfx } from './render/sfx.ts';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

// trackHudBottom：把 HUD 底邊的位置寫進 CSS 變數 --hud-b，插播、提示、年表依它往下排（style.css）。
// 為什麼：手機上 HUD 會換成三行，固定的 top: 64px 會讓插播蓋住速度按鈕。
// ResizeObserver（尺寸觀察器）在元素大小改變時通知，換行、轉橫向、字型載入後都會重算，不必在每一格畫面裡量。
// 自學關鍵字：ResizeObserver、CSS custom properties。
function trackHudBottom(): void {
  const hud = document.querySelector<HTMLElement>('.hud');
  if (!hud) return;
  const apply = () => document.documentElement.style.setProperty('--hud-b', `${Math.ceil(hud.getBoundingClientRect().bottom)}px`);
  new ResizeObserver(apply).observe(hud);
  apply();
}
trackHudBottom();
const params = new URLSearchParams(location.search);
// 開發者模式（SPEC 第 9.5 節）：本機開發自動開；測試部署用 ?dev=1。正式部署時 T6 會關掉 ?dev=1 這個入口。
const DEV = import.meta.env.DEV || params.get('dev') === '1';
const BASE_TPS = 1.2;   // 1× = 每秒 1.2 tick（沿用 V1）
// 觀察檔（2026-12-02）：1/12 倍 = 每秒 0.1 tick。模擬裡每 tick 走 16 公尺，畫面上就是每秒 1.6 公尺，接近真人步行，
// 近景演員播走路而不是跑步。一天約 2 小時，適合盯著街角看人來人往。
// [舊代碼備查 2026-12-02] const SPEEDS = [['暫停', 0], ['1×', 1], ['8×', 8], ['64×', 64], ['512×', 512], ['2048×', 2048]];
//   原本最慢的 1× 每秒 19 公尺，人用跑的、像殭屍滑過去；新增觀察檔後，其他檔位的索引都往後移一格，改用 speedIndex() 查。
const SPEEDS: [string, number][] = [['暫停', 0], ['觀察', 1 / 12], ['1×', 1], ['8×', 8], ['64×', 64], ['512×', 512], ['2048×', 2048]];
// speedIndex：依標籤找檔位索引（插入新檔位後，寫死的數字索引會指錯檔）。
const speedIndex = (label: string): number => SPEEDS.findIndex(([l]) => l === label);
const SEASONS = ['春', '夏', '秋', '冬'];
// ?hour=12：開發用，把光線固定在某個鐘點（只影響畫面，模擬照常走），截圖驗收時不用等天亮
const FIXED_HOUR = DEV && params.has('hour') ? Number(params.get('hour')) : -1;

// timeLabel：tick → 「1945 年 春 第 1 天 05:00」（一年 4 季 × 6 天）。
function timeLabel(tick: number): string {
  const year = START_YEAR + Math.floor(tick / TICKS_PER_YEAR);
  const doy = Math.floor((tick % TICKS_PER_YEAR) / TICKS_PER_DAY);
  const mins = Math.floor(tick % TICKS_PER_DAY) * MINUTES_PER_TICK;
  return `${year} 年 ${SEASONS[Math.floor(doy / 6)]} 第 ${doy % 6 + 1} 天 ${String(Math.floor(mins / 60)).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`;
}

// ===== 建立舞台（主執行緒自己產生一份地圖：地圖不吃種子，和 Worker 算出來的一定相同）=====
const t0 = performance.now();
const st = getStatic();
// 畫面容量 1,200 人：600 名居民 + 約 250 個場景單元的臨時演員 + 約 200 個背景路人（T4）
const stage = new Stage($('stage'), st, 1200);
const buildMs = performance.now() - t0;
const qSel = $<HTMLSelectElement>('quality');
for (const q of Object.keys(QUALITY) as Quality[]) qSel.add(new Option(`畫質：${QUALITY[q].label}`, q));
const q0 = (params.get('q') as Quality) || detectQuality(stage.renderer);
qSel.value = q0; stage.setQuality(q0);
qSel.onchange = () => stage.setQuality(qSel.value as Quality);
if (DEV) (window as unknown as { __stage: Stage }).__stage = stage;   // 除錯用：主控台可以直接操作鏡頭
// Blender 精模（紅磚街屋、人物）在背景載入；載入前先用程式生成的模型，不擋開場
void stage.loadModels(import.meta.env.BASE_URL + 'models/v2/');

// ===== Worker =====
const worker = new Worker(new URL('./worker/sim.worker.ts', import.meta.url), { type: 'module' });
const send = (m: ToWorker) => worker.postMessage(m);
let prev: Int32Array | null = null, cur: Int32Array | null = null;
let prevTick = 0, curTick = 0, curAt = 0, interval = 100, stepMs = 0, rebuilt = 0;
worker.onmessage = (e: MessageEvent<ToMain>) => {
  const msg = e.data;
  if (msg.type === 'snapshot') {
    const now = performance.now();
    // 內插時間：已知速度時直接用「這張快照前進幾個 tick ÷ 每秒幾 tick」，切換速度後第一張就對；
    // [舊代碼備查 2026-12-02] if (cur) interval = interval * 0.7 + (now - curAt) * 0.3;
    //   只靠實測間隔的移動平均：從 1× 切到觀察檔時要好幾張快照才追上，人會走一下停一下。
    if (cur && msg.ticksPerSec > 0 && msg.tick > curTick) interval = (msg.tick - curTick) / msg.ticksPerSec * 1000;
    else if (cur) interval = interval * 0.7 + (now - curAt) * 0.3;
    prev = cur ?? msg.people; prevTick = cur ? curTick : msg.tick;
    cur = msg.people; curTick = msg.tick; curAt = now; stepMs = msg.stepMs;
    if (msg.roster) {
      roster = msg.roster;
      // 依名字決定男女（S6 玩具人物分男女模型），和年表、居民卡片上的名字一致
      stage.people.female = Uint8Array.from(roster, r => (isFemaleName(r.name) ? 1 : 0));
    }
    if (msg.street) stage.events.setEvents(msg.street);
    if (msg.quakes) onQuakes(msg.quakes, msg.tick);
    for (const c of msg.chron) addChron(c);
    if (msg.sites) rebuilt += stage.town.applySites(msg.sites);   // 建築有改建、新蓋、拆除：只重建變動的分塊
    stage.setYear(yearOf(curTick));
    updateCensus(cur, curTick);
  } else if (msg.type === 'error') toast(msg.text);
};
send({ type: 'init', seed: Number(params.get('seed') ?? 1) });

// ===== 速度 =====
let speedIdx = Number(params.get('speed') ?? speedIndex('64×'));   // 預設 64×（SPEC 第 4.1 節：放著長的速度）
const speedsEl = $('speeds');
SPEEDS.forEach(([label], k) => {
  const b = document.createElement('button');
  b.type = 'button'; b.textContent = label;
  b.onclick = () => setSpeed(k);
  speedsEl.append(b);
});
// setSpeed：切換速度檔並通知 Worker。
function setSpeed(k: number): void {
  speedIdx = k;
  [...speedsEl.children].forEach((b, i) => b.setAttribute('aria-pressed', String(i === k)));
  send({ type: 'speed', ticksPerSec: SPEEDS[k][1] * BASE_TPS });
}
setSpeed(speedIdx);

// updateCensus：HUD 上的居民統計（睡覺、上班、在路上）。
// T6：地震後多顯示受傷、避難人數；開發者模式在時間前面加標籤（SPEC 第 9.5 節：避免和正常遊玩搞混）
function updateCensus(a: Int32Array, tick: number): void {
  let sleep = 0, work = 0, walking = 0, hurt = 0, flee = 0;
  for (let o = 0; o < a.length; o += SNAP_STRIDE) {
    if (a[o + 2] === Act.Hurt) hurt++;
    else if (a[o + 2] === Act.Flee) flee++;
    if (a[o + 3] === 1) walking++;
    else if (a[o + 2] === Act.Sleep) sleep++;
    else if (a[o + 2] === Act.Work) work++;
  }
  $('time').textContent = `${DEV ? '［開發者模式］' : ''}${timeLabel(tick)}（${ERAS[eraOfYear(yearOf(tick))].name}）`;
  // [舊代碼備查 2026-12-02] 原本只有居民、睡覺、上班上學、在路上四項
  $('census').textContent = `居民 ${a.length / SNAP_STRIDE}｜睡覺 ${sleep}｜上班上學 ${work}｜在路上 ${walking}` + (hurt ? `｜受傷 ${hurt}` : '') + (flee ? `｜避難 ${flee}` : '');
}

// ===== 天災（T6 第一段：地震）=====
// 開發者模式下，環狀選單選「地震」後點地圖選震央；收到 Worker 送來的新地震時：鏡頭推到震央、切 1×、晃鏡頭、播地鳴與碎裂聲。
const sfx = new Sfx();
const seenQuakes = new Set<number>();
// [舊代碼備查 2026-12-02] 原本 armed 存遊戲級數 1–3；分級後改存規模，選單依序切換 MAGS
const MAGS = [5, 6, 7, 8, 9];   // 開發者模式可選的規模（之後一般玩家依天災計解鎖，8、9 是傳說級）
let armed = 0;   // 選了地震、等玩家點震央：0 沒有，其餘是規模
stage.disaster.onArrive = () => sfx.siren();

// onQuakes：Worker 送來最近幾次地震；第一次看到、而且是剛發生的（讀檔帶進來的舊地震不重播）才演開場。
function onQuakes(list: Quake[], tick: number): void {
  stage.disaster.setQuakes(list);
  for (const q of list) {
    if (seenQuakes.has(q.id)) continue;
    seenQuakes.add(q.id);
    if (tick - q.tick > 30) continue;
    intro = null; stage.follow = -1;
    // 規模越大，鏡頭拉得越遠（看得到整片災區）、晃得越久越大、地鳴越響。k：規模 4 → 0、規模 9 → 1
    const k = Math.max(0, Math.min(1, (q.mag - 4) / 5));
    stage.lookAt((q.x + 0.5) * CELL_M, (q.y + 0.5) * CELL_M, 120 + k * 380);
    setSpeed(speedIndex('1×'));   // 慢下來看災情：1× 時煙塵約 40 秒、救護車約 25 秒後到
    // [舊代碼備查 2026-12-02] 原本依遊戲級數：stage.shake(0.6 + q.mag * 0.35, 2500 + q.mag * 700); sfx.rumble(q.mag / 3);
    stage.shake(0.3 + k * 1.8, 1500 + k * 4500);
    sfx.rumble(k); sfx.crashes(q.collapsed.length);
  }
}

// quakeAt：在世界座標 (x, z) 引發規模 mag 的地震（換成格子後送給 Worker）。
function quakeAt(x: number, z: number, mag: number): void {
  send({ type: 'quake', x: Math.floor(x / CELL_M), y: Math.floor(z / CELL_M), mag });
}
// 除錯用：在畫面中心震，參數是規模（例如 __quake(7.3)）
if (DEV) (window as unknown as { __quake: (mag?: number) => void }).__quake = (mag = 6) => quakeAt(stage.controls.target.x, stage.controls.target.z, mag);

let toastTimer = 0;
// toast：畫面上方短暫顯示一行訊息。
function toast(text: string): void {
  const el = $('toast'); el.textContent = text; el.classList.add('on');
  clearTimeout(toastTimer); toastTimer = window.setTimeout(() => el.classList.remove('on'), 3000);
}

// ===== 效能量測與跑測（?bench=1）=====
// 跑測：鏡頭從最北的海岸一路平移到最南的大安，記錄每一幀的耗時，結束後算平均 FPS 與最差 1% 的 FPS。
// 這就是 T1 驗收的「鏡頭可從海岸一路平移到大安」與「內顯 1080p 中畫質 ≥ 40 FPS」。
const frames: number[] = [];
let bench: { t0: number; dur: number; times: number[] } | null = params.get('bench') === '1' ? { t0: -1, dur: 40000, times: [] } : null;
export interface BenchResult { avgFps: number; low1Fps: number; frames: number; width: number; height: number; quality: Quality; maxCalls: number; maxTris: number }
let benchMax = { calls: 0, tris: 0 };

function runBench(now: number, dt: number): void {
  if (!bench) return;
  if (bench.t0 < 0) { if (cur) bench.t0 = now; else return; }   // 等第一張快照到了才開始
  const k = Math.min(1, (now - bench.t0) / bench.dur);
  // [舊代碼備查 2026-12-02] V2.3：z = 250 + (地圖長 − 350) × k、左右擺 150 公尺、距離 500；V2.4 地圖只有 512 公尺見方，跟著縮小
  const z = 40 + (MAP_H * CELL_M - 80) * k;   // 北 → 南
  stage.lookAt(MAP_W * CELL_M / 2 + Math.sin(k * 9) * 60, z, 300);
  if (now - bench.t0 > 1000) {   // 頭一秒是暖機（著色器編譯、陰影貼圖配置），不計
    bench.times.push(dt);
    benchMax.calls = Math.max(benchMax.calls, stage.renderer.info.render.calls);
    benchMax.tris = Math.max(benchMax.tris, stage.renderer.info.render.triangles);
  }
  if (k >= 1) {
    const ts = bench.times.slice().sort((a, b) => b - a);
    const avg = ts.reduce((s, v) => s + v, 0) / ts.length;
    const worst = ts.slice(0, Math.max(1, Math.floor(ts.length / 100)));
    const r: BenchResult = {
      avgFps: +(1000 / avg).toFixed(1), low1Fps: +(1000 / (worst.reduce((s, v) => s + v, 0) / worst.length)).toFixed(1), frames: ts.length,
      width: stage.renderer.domElement.width, height: stage.renderer.domElement.height, quality: stage.quality,
      maxCalls: benchMax.calls, maxTris: benchMax.tris,
    };
    (window as unknown as { __bench: BenchResult }).__bench = r;
    console.log('[bench]', JSON.stringify(r));
    toast(`跑測完成：平均 ${r.avgFps} FPS、最差 1% ${r.low1Fps} FPS（${r.width}×${r.height}，畫質${QUALITY[r.quality].label}）`);
    bench = null;
  }
}

// ===== 環狀選單（沿用 V1 src/ui/wheel.ts；SPEC 第 10 節，T2 先放天氣、跟拍、速度、全景，天災 T6 再補）=====
const wheelItems: WheelItem[] = [
  { key: 'speed', label: '速度', icon: '⏱' },
  { key: 'weather', label: '天氣', icon: '☂' },
  { key: 'follow', label: '跟拍', icon: '◉' },
  { key: 'overview', label: '全景', icon: '◍' },
  { key: 'gaze', label: '仰望（關）', icon: '☾' },   // S7：鏡頭轉向天空看星星，再按一次回到原本的視角
  { key: 'log', label: '年表', icon: '☰' },
  { key: 'sound', label: '聲音', icon: '♪' },   // T6：音效開關
];
if (DEV) wheelItems.push({ key: 'jumpEra', label: '下個年代', icon: '⏭' });   // 開發者模式（SPEC 第 9.5 節）
// T6：開發者模式可隨時引發地震（SPEC 第 9.5 節）；一般玩家的天災計與解鎖之後再做
if (DEV) wheelItems.push({ key: 'quake', label: '地震', icon: '≋' });
const wheel = new Wheel($('wheel'), wheelItems, key => {
  intro = null;   // 玩家自己操作了，取消開場推近
  if (key === 'speed') { setSpeed((speedIdx + 1) % SPEEDS.length); toast(`速度：${SPEEDS[speedIdx][0]}`); }
  else if (key === 'weather') { stage.raining = !stage.raining; toast(stage.raining ? '下雨了' : '放晴'); }
  else if (key === 'follow') {
    if (stage.follow >= 0) { stage.follow = -1; toast('停止跟拍'); }
    else { stage.follow = stage.people.nearest(); toast(stage.follow >= 0 ? '跟拍最近的居民（再選一次停止）' : '附近沒有人可以跟拍，先拉近一點'); }
  // [舊代碼備查 2026-12-02] 原本全景距離 5200（V2.3 看玻璃球），V2.4 全景是剛好看完整座模型台
  // [舊代碼備查 2026-12-03] 原本只跳提示，選單上一律寫「仰望」：手機上打開仰望後地圖不能平移旋轉，玩家不知道要回選單關掉。
  //   改成選單標籤顯示（開）／（關），提示也寫明怎麼回去。
  } else if (key === 'gaze') {
    stage.follow = -1; intro = null;
    const on = stage.toggleGaze();
    wheel.setLabel('gaze', on ? '仰望（開）' : '仰望（關）');
    toast(on ? '仰望開啟：拖曳畫面轉方向。要回到地圖，再從選單點「仰望（開）」關掉' : '仰望關閉，回到原本的視角');
  } else if (key === 'overview') { stage.follow = -1; stage.lookAt(MAP_W * CELL_M / 2, MAP_H * CELL_M / 2, OVERVIEW_DIST); }
  else if (key === 'log') $('logSheet').hidden = !$('logSheet').hidden;
  else if (key === 'jumpEra') { send({ type: 'jumpEra' }); toast('快轉到下一個年代（幾秒）'); }
  else if (key === 'sound') { sfx.muted = !sfx.muted; toast(sfx.muted ? '音效關閉' : '音效開啟'); }
  else if (key === 'quake') {
    // 連續選「地震」會換規模：6 → 7 → 8 → 9 → 5 → 6…（第一次選是規模 6）
    // [舊代碼備查 2026-12-02] 原本換遊戲級數：armed = armed ? armed % 3 + 1 : 2;
    armed = armed ? MAGS[(MAGS.indexOf(armed) + 1) % MAGS.length] : 6;
    toast(`點地圖選震央（規模 ${armed}${armed >= 8 ? '，傳說級' : ''}）；再選一次「地震」換規模`);
  }
});
if (DEV) (window as unknown as { __jumpEra: () => void }).__jumpEra = () => send({ type: 'jumpEra' });   // 除錯用：主控台跳下一個年代
$('wheelBtn').addEventListener('click', () => (wheel.isOpen ? wheel.close() : wheel.open(innerWidth / 2, innerHeight / 2)));

// ===== 點角落看卡片（SPEC 第 6.1 節）=====
// 在畫面上點一下（不是拖曳）：找離點擊位置最近、正在演出的角落，鏡頭拉近，跳出「誰、在做什麼、為什麼」。
let downAt: [number, number] | null = null;
stage.renderer.domElement.addEventListener('pointerdown', e => { downAt = [e.clientX, e.clientY]; });
stage.renderer.domElement.addEventListener('pointerup', e => {
  if (!downAt || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 5) return;   // 移動超過 5 像素算拖曳
  const p = stage.pickGround(e.clientX, e.clientY);
  // T6：選了地震之後的第一次點擊就是震央（點到地圖外就繼續等）
  if (armed && p) { quakeAt(p.x, p.z, armed); armed = 0; $('card').hidden = true; return; }
  const c = p ? stage.vignettes.nearest(p.x, p.z) : null;
  if (!c || !c.scene) {
    // 沒點到角落：看看有沒有點到居民（地面點 2.5 公尺內最近的人），有就跟拍並跳出居民卡片（SPEC 第 8.3 節）
    const k = p ? nearestResident(p.x, p.z) : -1;
    if (k < 0) { $('card').hidden = true; stage.follow = -1; return; }   // 點空地：關卡片、停止跟拍
    intro = null;
    stage.follow = k;
    showPerson(k);
    return;
  }
  intro = null;
  stage.follow = -1;
  stage.lookAt(c.x, c.z, 45);
  $('cName').textContent = c.scene.name;
  $('cWho').textContent = c.scene.card.who;
  $('cWhat').textContent = c.scene.card.what;
  $('cWhy').textContent = c.scene.card.why;
  $('card').hidden = false;
});
$('cardClose').addEventListener('click', () => { $('card').hidden = true; });

// ===== 年表、插播、居民卡片（T5，SPEC 第 8.1、8.3 節）=====
let roster: RosterEntry[] = [];
const chronicle = new Map<number, Chronicle>();
let newsSite = -1, newsTimer = 0;

// siteSpot：建築門口的世界座標（鏡頭帶過去用）。
function siteSpot(site: number): [number, number] {
  const s = st.town.sites[site];
  return [(s.x + s.w / 2) * CELL_M, (s.y + s.d / 2) * CELL_M];
}

// addChron：年表加一筆（最新的在最上面）；開頭那筆同時跳插播。收尾那筆有「← 原因」連到開頭。
function addChron(c: Chronicle): void {
  if (chronicle.has(c.id)) return;
  chronicle.set(c.id, c);
  const li = document.createElement('li');
  li.id = 'chron' + c.id;
  if (c.cause >= 0) li.className = 'end';
  li.textContent = c.text;
  if (c.cause >= 0) {
    const a = document.createElement('a');
    a.textContent = '← 原因';
    a.addEventListener('click', ev => {
      ev.stopPropagation();
      const el = document.getElementById('chron' + c.cause);
      if (!el) { toast('那件事太久以前，已不在年表裡'); return; }
      el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      el.classList.add('flash'); setTimeout(() => el.classList.remove('flash'), 1400);
    });
    li.append(a);
  }
  // 後續事件的開頭：「← 前情」指回昨天那件事的收尾（例如撲倒搶匪 → 里長表揚）
  if (c.after !== undefined) {
    const a = document.createElement('a');
    a.textContent = '← 前情';
    a.addEventListener('click', ev => {
      ev.stopPropagation();
      const el = document.getElementById('chron' + c.after);
      if (!el) { toast('那件事太久以前，已不在年表裡'); return; }
      el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      el.classList.add('flash'); setTimeout(() => el.classList.remove('flash'), 1400);
    });
    li.append(a);
  }
  li.addEventListener('click', () => { const [x, z] = siteSpot(c.site); intro = null; stage.follow = -1; stage.lookAt(x, z, 70); });
  $('log').prepend(li);
  while ($('log').children.length > 200) $('log').lastElementChild!.remove();
  if (c.cause < 0 && !bench) {
    newsSite = c.site;
    $('newsText').textContent = c.text;
    $('news').hidden = false;
    clearTimeout(newsTimer); newsTimer = window.setTimeout(() => { $('news').hidden = true; }, 8000);
  }
}
$('newsGo').addEventListener('click', () => { if (newsSite >= 0) { const [x, z] = siteSpot(newsSite); intro = null; stage.follow = -1; stage.lookAt(x, z, 70); } $('news').hidden = true; });
$('logClose').addEventListener('click', () => { $('logSheet').hidden = true; });

// nearestResident：離地面點 2.5 公尺內最近的居民（只找有名有姓的 600 人，不含臨時演員）。
function nearestResident(x: number, z: number): number {
  let best = -1, bd = 2.5;
  for (let k = 0; k < roster.length; k++) {
    const ps = stage.people.poseOf(k);
    if (!ps) continue;
    const d = Math.hypot(ps.x - x, ps.z - z);
    if (d < bd) { bd = d; best = k; }
  }
  return best;
}

// showPerson：居民卡片：名字、年紀、身分、正在做什麼，以及他上過年表的事（最近 4 件）。
function showPerson(k: number): void {
  const r = roster[k], act = cur ? cur[k * SNAP_STRIDE + 2] : 0;
  $('cName').textContent = `${r.name}（${r.age} 歲）`;
  $('cWho').textContent = `${['小孩', '學生', '上班族', '持家', '長輩'][r.role]}，住在${DISTRICTS[st.town.sites[r.home].district].name}｜跟拍中，點空地停止`;
  $('cWhat').textContent = `正在${ACT_NAMES[act] ?? '走動'}`;
  const mine = [...chronicle.values()].filter(c => c.people.includes(k)).slice(-4).map(c => c.text);
  $('cWhy').textContent = mine.length ? mine.join('；') : '還沒上過年表';
  $('card').hidden = false;
}

// ===== 開場推近（SPEC V2.3 第 3.4 節）=====
// 先停在書桌上的玻璃球 2.5 秒，再用 3.5 秒推近到「戶外人最多」的建築前（市集、田、聊天圈），停在 90 公尺，並切到 1×，
// 人的互動才看得清楚。使用者一碰滑鼠、觸控或鍵盤就取消推近（不跟玩家搶鏡頭）。?bench=1 跑測時不推近。
let intro: { t0: number; from?: [THREE.Vector3, THREE.Vector3]; to?: [THREE.Vector3, THREE.Vector3] } | null = bench ? null : { t0: performance.now() };
for (const ev of ['pointerdown', 'wheel', 'keydown'] as const) window.addEventListener(ev, () => { intro = null; }, { once: true });

// busiestSpot：目前戶外人最多的建築，回傳那群人的平均位置（世界座標）；沒有人在戶外就回傳士林的中心。
function busiestSpot(a: Int32Array): THREE.Vector3 {
  const count = new Map<number, [number, number, number]>();
  for (let o = 0; o < a.length; o += SNAP_STRIDE) {
    if (a[o + 3] !== 0) continue;
    const c = count.get(a[o + 4]) ?? [0, 0, 0];
    c[0]++; c[1] += a[o]; c[2] += a[o + 1];
    count.set(a[o + 4], c);
  }
  let best: [number, number, number] | null = null;
  for (const c of count.values()) if (!best || c[0] > best[0]) best = c;
  if (!best) return new THREE.Vector3(MAP_W * CELL_M / 2, 0, MAP_H * CELL_M / 2);   // [舊代碼備查 2026-12-02] 原本 (560, 0, 810)，V2.3 的士林
  const x = best[1] / best[0] / FP * CELL_M, z = best[2] / best[0] / FP * CELL_M;
  return new THREE.Vector3(x, 0, z);
}

// runIntro：每幀推進開場鏡頭。
function runIntro(now: number): void {
  if (!intro || !cur) return;
  const t = (now - intro.t0) / 1000;
  // 開局是清晨 5 點、大家都在睡：先用 64× 快轉到白天 9 點以後（約 1.6 秒），街上有人了才推近
  const tod = curTick % TICKS_PER_DAY;
  if (!intro.to && (t < 2.5 || tod < 9 * TICKS_PER_DAY / 24 || tod > 16 * TICKS_PER_DAY / 24)) return;
  if (!intro.to) {
    setSpeed(speedIndex('1×'));   // 推近一開始就切到 1×：推近要 3.5 秒，64× 會直接快轉到晚上
    intro.t0 = now - 2500;
    const spot = busiestSpot(cur);
    const tg = new THREE.Vector3(spot.x, 0, spot.z);
    intro.from = [stage.camera.position.clone(), stage.controls.target.clone()];
    intro.to = [tg.clone().add(new THREE.Vector3(0, 55, 72)), tg];
    return;   // 推近從下一幀開始算時間，避免第一幀跳一大段
  }
  const k = THREE.MathUtils.smoothstep(t, 2.5, 6);
  stage.camera.position.lerpVectors(intro.from![0], intro.to[0], k);
  stage.controls.target.lerpVectors(intro.from![1], intro.to[1], k);
  if (k >= 1) intro = null;
}

// ===== 每幀 =====
let last = performance.now();
function frame(now: number): void {
  const dt = now - last; last = now;
  frames.push(dt); if (frames.length > 120) frames.shift();
  runBench(now, dt);
  runIntro(now);
  if (cur && prev) {
    const a = Math.min(1, (now - curAt) / Math.max(16, interval));
    stage.setTime(FIXED_HOUR >= 0 ? FIXED_HOUR * TICKS_PER_DAY / 24 : prevTick + (curTick - prevTick) * a);
    stage.events.update(stage.people, cur, prevTick + (curTick - prevTick) * a, now);   // 街頭事件的主角與臨時演員（T5）
    stage.disaster.update(stage.people, cur, prevTick + (curTick - prevTick) * a, now); // 地震的傷者、救護車、煙塵（T6，要在 events 之後，才不會被清掉）
    // 移動呈現（SPEC V2.4 第 12.2.1 節）：觀察檔用平滑換位；1× 與暫停用起步停步過渡；更快的檔位直接照內插畫
    // [舊代碼備查 2026-12-02] 原本 1× 以下都開平滑換位：stage.people.update(..., interval, SPEEDS[speedIdx][1] <= 1);
    //   1× 時平滑換位會以「速度 × 1.3 + 1」追趕落後的畫面位置，看起來像突然加速，所以改成只在觀察檔開。
    const spd = SPEEDS[speedIdx][1];
    stage.people.update(prev, cur, a, stage.camera, stage.distance(), interval, spd > 0 && spd < 1 ? 'smooth' : spd <= 1 ? 'ease' : 'raw');
  }
  // 車流與捷運：暫停時停住；快轉時跟著加快，但最多 4 倍（再快只會變成一片殘影）
  // 觀察檔時車流照 1 倍跑（再慢車子會像停著）
  const sp = SPEEDS[speedIdx][1];
  stage.tickFx(Math.min(0.1, dt / 1000), sp === 0 ? 0 : Math.min(4, Math.max(1, sp)));
  stage.render();
  if (DEV) perfPanel();
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
// 除錯用（開發者模式）：手動推進一幀但不排下一幀。內建瀏覽器窗格在背景時 requestAnimationFrame 會停，效能測試用它驅動畫面
if (DEV) (window as unknown as { __frame: () => void }).__frame = () => { const raf = window.requestAnimationFrame; window.requestAnimationFrame = () => 0; try { frame(performance.now()); } finally { window.requestAnimationFrame = raf; } };

// perfPanel：開發者模式的效能面板。
let perfAt = 0;
function perfPanel(): void {
  const now = performance.now();
  if (now - perfAt < 250) return;
  perfAt = now;
  const el = $('perf'); el.hidden = false;
  const avg = frames.reduce((s, v) => s + v, 0) / frames.length;
  const info = stage.renderer.info.render, c = stage.renderer.domElement;
  el.textContent = [
    `FPS ${(1000 / avg).toFixed(1)}（${avg.toFixed(1)} ms）  ${c.width}×${c.height}  畫質${QUALITY[stage.quality].label}`,
    `draw call ${info.calls}  三角面 ${(info.triangles / 1000).toFixed(0)}k  居民 近 ${stage.people.nearCount}／中 ${stage.people.midCount}／騎車 ${stage.people.rideCount}／共 ${stage.people.visible}  精模街屋 ${stage.near.active}`,
    `視角 ${stage.micro > 0.5 ? '微縮' : stage.distance() > 300 ? '城市' : '街景'}  移軸 ${stage.tiltK.toFixed(2)}`,
    `建築重建分塊累計 ${rebuilt}  模擬 ${stepMs.toFixed(3)} ms/tick  速度 ${SPEEDS[speedIdx][0]}  地圖建置 ${buildMs.toFixed(0)} ms`,
    `鏡頭距離 ${stage.distance().toFixed(0)} m  目標 (${stage.controls.target.x.toFixed(0)}, ${stage.controls.target.z.toFixed(0)})`,
  ].join('\n');
}
