// 進入點：建立 3D 舞台、啟動模擬 Worker，把兩邊和介面接起來。
import { detectQuality, Stage, type Quality } from './render/scene.ts';
import type { StaticMap } from './render/terrain.ts';
import { timeLabel } from './sim/env.ts';
import type { Snapshot } from './sim/snapshot.ts';
import { AREA_NAMES, GRID, Kind, TICKS_PER_DAY, type ChronicleEvent } from './sim/types.ts';
import { createWorld, MAX_HOUSES } from './sim/world.ts';
import { doingText, whyText } from './ui/describe.ts';
import { Wheel } from './ui/wheel.ts';
import type { CmdNoTick, ToMain, ToWorker } from './worker/protocol.ts';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const SAVE_KEY = 'glass-globe-save-v1';
const AUTO_KEY = 'glass-globe-autosave-v1'; // 自動存檔位（第 6-4 段），和手動存檔分開，不會蓋掉玩家自己存的進度
// 1× = 每秒 1.2 tick（1 tick = 遊戲內 2 分鐘，一天 720 tick，約 10 分鐘）
const BASE_TPS = 1.2;
const SPEEDS: [string, number][] = [['暫停', 0], ['1×', 1], ['8×', 8], ['64×', 64], ['512×', 512], ['2048×', 2048]].map(([l, m]) => [l as string, (m as number) * BASE_TPS]);
const FAST_TPS = 64 * BASE_TPS;   // 64× 以上：個體動畫簡化、地形與面板降頻更新

const stage = new Stage($('stage'));
// 開發模式才有的除錯掛勾：在瀏覽器主控台用 __stage.focusCell(格子編號) 把鏡頭對準某一格（截圖驗收用）。正式版建置時這行會被移除。
if (import.meta.env.DEV) (window as unknown as { __stage: Stage }).__stage = stage;
const worker = new Worker(new URL('./worker/sim.worker.ts', import.meta.url), { type: 'module' });
const send = (m: ToWorker) => worker.postMessage(m);

let map: StaticMap | null = null;
let seed = -1;
let prev: Snapshot | null = null, cur: Snapshot | null = null;
if (import.meta.env.DEV) (window as unknown as { __snap: () => Snapshot | null }).__snap = () => cur; // 除錯用：讀目前的快照
let curAt = 0, interval = 500;       // 最近一張快照的到達時間，與兩張快照的間隔（毫秒）
let stepMs = 0, tpsTarget = BASE_TPS, tpsActual = 0;
let speedIdx = 1;                  // 目前速度檔（SPEEDS 的索引）
const tickHistory: [number, number][] = [];
const events = new Map<number, ChronicleEvent>();
const dailyFood: number[] = [];
let lastDay = -1;
let lastHeavy = 0;                 // 上次重算地形與面板的時間
let heavyDirty = false;            // 有快照被略過、還沒套用到地形與面板

// applyHeavy：重算地形顏色、水面、作物與右側面板（比較花時間的部分）。
function applyHeavy(s: Snapshot, now: number): void {
  lastHeavy = now; heavyDirty = false;
  stage.terrain.update(s); stage.forest.update(s.tree); updatePanels(s);
}

// staticMapFor：主執行緒用同一個種子自己產生一份世界，只取不會變的地形與建築。
// 這也順便證明了確定性：主執行緒和 Worker 各自用同一個種子建出完全相同的地圖。
function staticMapFor(s: number): StaticMap {
  const w = createWorld(s);
  return { h: w.h, kind: w.kind, area: w.area, houses: w.houses, granary: w.granary, plaza: w.plaza, well: w.well, woodpile: w.woodpile };
}

// ===== Worker 訊息 =====
worker.onmessage = (e: MessageEvent<ToMain>) => {
  const msg = e.data;
  switch (msg.type) {
    case 'reset':
      resumingAuto = false; // 讀檔成功（Worker 重設世界）
      events.clear(); $('log').innerHTML = ''; dailyFood.length = 0; lastDay = -1;
      msg.events.forEach(addEvent);
      if (msg.seed !== seed) { seed = msg.seed; map = staticMapFor(seed); prev = cur = null; }
      break;
    case 'snapshot': {
      const s = msg.snap;
      stepMs = msg.stepMs;
      const now = performance.now();
      tickHistory.push([now, s.tick]);
      while (tickHistory.length > 2 && now - tickHistory[0][0] > 1000) tickHistory.shift();
      if (tickHistory.length > 1) tpsActual = (s.tick - tickHistory[0][1]) / ((now - tickHistory[0][0]) / 1000 || 1);
      if (!cur) { stage.build(map!, s); prev = s; }
      else { prev = cur; interval = interval * 0.7 + (now - curAt) * 0.3; }
      cur = s; curAt = now;
      s.newEvents.forEach(ev => { addEvent(ev); if (TICKER_KINDS.has(ev.kind)) ticker(ev.text, BAD_KINDS.has(ev.kind)); });
      // 64× 以上每秒會收到約 60 張快照，地形與面板改成最多每 0.1 秒重算一次（變化快到眼睛也跟不上），省下主執行緒時間
      if (tpsTarget < FAST_TPS || now - lastHeavy > 100) applyHeavy(s, now); else heavyDirty = true;
      const day = Math.floor(s.tick / TICKS_PER_DAY);
      if (day !== lastDay) { lastDay = day; dailyFood.push(s.food); if (dailyFood.length > 30) dailyFood.shift(); }
      else dailyFood[dailyFood.length - 1] = s.food;
      break;
    }
    case 'saved':
      if (msg.auto) { // 自動存檔：安靜地存，只更新系統面板的一行說明；失敗也不打擾玩家
        try { localStorage.setItem(AUTO_KEY, msg.data); $('autoInfo').textContent = `自動存檔：${timeLabel(msg.time)}（每 60 秒、切換分頁時各存一次）`; }
        catch { $('autoInfo').textContent = '自動存檔失敗：瀏覽器不允許寫入本機儲存空間'; }
        break;
      }
      try { localStorage.setItem(SAVE_KEY, msg.data); toast(`已存檔（${timeLabel(msg.time)}）`); }
      catch { toast('存檔失敗：瀏覽器不允許寫入本機儲存空間', true); }
      break;
    case 'verified':
      toast(msg.ok
        ? `重播驗證通過：從頭重跑 ${msg.ticks} 個 tick，雜湊 ${msg.live} 完全相同（${msg.ms.toFixed(0)} ms）`
        : `重播結果不同：目前 ${msg.live}，重播 ${msg.replay}`, !msg.ok);
      break;
    case 'error':
      toast(msg.text, true);
      // 讀自動存檔失敗（多半是規則版本更新了）：這份自動存檔已經不能用，刪掉免得每次開啟都提示
      if (resumingAuto) { resumingAuto = false; try { localStorage.removeItem(AUTO_KEY); } catch { /* 略過 */ } }
      break;
  }
};

// ===== 年表 =====
function addEvent(ev: ChronicleEvent): void {
  if (events.has(ev.id)) return;
  events.set(ev.id, ev);
  const li = document.createElement('li');
  li.className = ev.kind; li.id = 'ev' + ev.id;
  const t = document.createElement('time'); t.textContent = timeLabel(ev.tick);
  li.append(t, document.createTextNode(ev.text));
  if (ev.cause >= 0) {
    const a = document.createElement('a');
    a.textContent = '← 原因'; a.tabIndex = 0;
    a.addEventListener('click', () => traceCause(ev.cause));
    li.append(a);
  }
  if (ev.area >= 0) li.addEventListener('dblclick', () => focusArea(ev.area));
  $('log').prepend(li);
}

// traceCause：跳到造成這件事的事件並閃一下；那件事若還有原因，可以再點下去。
function traceCause(id: number): void {
  const el = document.getElementById('ev' + id);
  if (!el) { toast('那件事太久以前，已不在年表裡', true); return; }
  el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  el.classList.add('flash');
  setTimeout(() => el.classList.remove('flash'), 1400);
}

function focusArea(a: number): void {
  if (!map) return;
  let sx = 0, sy = 0, n = 0;
  for (let i = 0; i < GRID * GRID; i++) if (map.kind[i] === Kind.Field && map.area[i] === a) { sx += i % GRID; sy += (i / GRID) | 0; n++; }
  if (n) stage.focusCell(Math.round(sy / n) * GRID + Math.round(sx / n), 2.2);
}

// ===== 面板 =====
function updatePanels(s: Snapshot): void {
  $('time').textContent = s.time;
  $('hudEra').textContent = `${s.eraName}時代`;
  const w = $('weather');
  w.textContent = s.raining ? `下雨 ${s.stormMm} mm/h` : (s.hour >= 6 && s.hour < 18 ? '晴' : '夜');
  w.classList.toggle('rain', s.raining);
  $('food').textContent = String(s.food);
  $('foodSub').textContent = `運送中 ${s.inTransit} 份｜累計收成 ${s.stats.harvested}、入倉 ${s.stats.delivered}、吃掉 ${s.stats.eaten}`;
  const pct = s.techNeed ? Math.min(100, Math.round((s.tech / s.techNeed) * 100)) : 100;
  $('era').textContent = `${s.eraName}時代`;
  $('eraSub').textContent = s.techNeed ? `研究 ${s.tech} / ${s.techNeed}（${pct}%）｜上班 ${s.workers} 人` : `最後一個時代｜上班 ${s.workers} 人`;
  $<HTMLMeterElement>('techBar').value = pct;
  $('sites').textContent = s.buildings.filter(b => b.era <= s.era).map(b => b.built ? `${b.name} ✓` : `${b.name} 施工 ${b.progress}/${b.cost}`).join('｜');
  $('society').textContent = `人口 ${s.population}（出生 ${s.births}、過世 ${s.deaths}）｜房子 ${s.houses.length}/${MAX_HOUSES}${s.publics.some(p => p.built) ? `｜公共建築：${s.publics.filter(p => p.built).map(p => p.name).join('、')}` : ''}｜汙染 ${s.pollution}｜緊張度 ${s.tension}｜溫度 ${s.temp > 0 ? '+' : ''}${s.temp}°C${s.statues.length ? `｜雕像：${s.statues.join('、')}` : ''}`;
  // 事件卡依時代解鎖：敵國來襲要現代時代、外星人要太空時代；已有外敵或已經結束時都不能再按
  document.querySelectorAll<HTMLButtonElement>('[data-cmd]').forEach(b => {
    const need = b.dataset.cmd === 'enemy' ? 3 : b.dataset.cmd === 'alien' ? 4 : 0;
    b.disabled = !!s.ending || s.era < need || (need > 0 && !!s.invasion);
    b.title = s.era < need ? `${need === 3 ? '現代' : '太空'}時代才會解鎖` : '';
  });
  showEnding(s);
  $('supply').textContent = `柴堆 ${s.wood} 份｜缺水 ${s.dryHouses} 戶｜今天照顧過的田 ${s.tendedFields} 塊｜排水溝 ${s.stats.ditches} / ${s.ditchPlan} 格`;
  $('areas').innerHTML = s.areas.map((a, k) =>
    `<tr data-area="${k}"><td>${a.name}</td><td>${a.growing}</td><td>${a.ripe}</td><td class="${a.wet ? 'wet' : ''}">${a.wet}</td><td class="${a.dead ? 'dead' : ''}">${a.dead}</td><td>${a.lost} 份</td></tr>`).join('');
  drawSpark();
  updateCard(s);
}

function drawSpark(): void {
  const cv = $<HTMLCanvasElement>('spark'), g = cv.getContext('2d')!;
  const W = cv.width, H = cv.height;
  g.clearRect(0, 0, W, H);
  if (dailyFood.length < 2) return;
  const max = Math.max(...dailyFood, 1);
  const xy = (v: number, k: number) => [(k / (dailyFood.length - 1)) * (W - 8) + 4, H - 6 - (v / max) * (H - 14)] as const;
  g.strokeStyle = 'rgba(241,233,218,0.12)'; g.beginPath(); g.moveTo(0, H - 6); g.lineTo(W, H - 6); g.stroke();
  g.beginPath();
  dailyFood.forEach((v, k) => { const [x, y] = xy(v, k); k ? g.lineTo(x, y) : g.moveTo(x, y); });
  g.strokeStyle = '#e0b867'; g.lineWidth = 2; g.stroke();
  const [lx, ly] = xy(dailyFood[dailyFood.length - 1], dailyFood.length - 1);
  g.fillStyle = '#e0b867'; g.beginPath(); g.arc(lx, ly, 3, 0, 7); g.fill();
  g.fillStyle = '#b3a690'; g.font = '11px sans-serif'; g.fillText(`近 ${dailyFood.length} 天`, 4, 11);
}

// ===== 居民小卡片 =====
let selected = -1;
function updateCard(s: Snapshot): void {
  const card = $('card');
  if (selected < 0 || !map) { card.hidden = true; return; }
  const r = s.residents[selected];
  card.hidden = false;
  if (!r.alive) { $('cName').textContent = r.name; $('cMeta').textContent = '已過世'; $('cDoing').textContent = '這位居民已經不在了。'; $('cWhy').textContent = ''; return; }
  const surname = r.name[0];
  $('cName').textContent = r.name;
  $('cMeta').textContent = `${r.age} 歲｜${surname}家（第 ${r.home + 1} 戶）｜${r.prof}${r.workplace >= 0 ? `（${s.buildings[r.workplace].name}）` : ''}${r.carry ? `｜手上 ${r.carry} 份麥子` : ''}`;
  $('cDoing').textContent = doingText(r, s, map.area);
  $('cWhy').textContent = whyText(r, s);
  $<HTMLMeterElement>('nHunger').value = r.hunger;
  $<HTMLMeterElement>('nEnergy').value = r.energy;
  $<HTMLMeterElement>('nSocial').value = r.social;
}

stage.renderer.domElement.addEventListener('click', (e) => {
  if (!cur) return;
  const id = stage.pick(e.clientX, e.clientY);
  if (id >= 0) { selected = id; stage.people.selected = id; updateCard(cur); $('hint').style.opacity = '0'; }
  else openSheet(null); // 點到場景空白處：收起面板，回到乾淨的主畫面
});
$('cardClose').addEventListener('click', () => { selected = -1; stage.people.selected = -1; stage.follow = false; $<HTMLInputElement>('cFollow').checked = false; $('card').hidden = true; });
$<HTMLInputElement>('cFollow').addEventListener('change', (e) => { stage.follow = (e.target as HTMLInputElement).checked; });
document.querySelector('#areas')!.addEventListener('click', (e) => {
  const tr = (e.target as HTMLElement).closest('tr');
  if (tr) focusArea(Number(tr.dataset.area));
});

// ===== 控制列 =====
const speedBox = $('speeds');
SPEEDS.forEach(([label, tps], k) => {
  const b = document.createElement('button');
  b.type = 'button'; b.textContent = label; b.id = 'speed' + k;
  b.setAttribute('aria-pressed', String(tps === tpsTarget));
  b.addEventListener('click', () => setSpeed(k));
  speedBox.append(b);
});

// setSpeed：切換速度（面板按鈕與 HUD 上的速度鈕共用）。
function setSpeed(k: number): void {
  speedIdx = k; tpsTarget = SPEEDS[k][1]; send({ type: 'speed', ticksPerSec: tpsTarget });
  speedBox.querySelectorAll('button').forEach((x, i) => x.setAttribute('aria-pressed', String(i === k)));
  $('hudSpeed').textContent = SPEEDS[k][0];
}
// HUD 速度鈕：點一下換到下一檔（暫停 → 1× → … → 2048× → 暫停）
$('hudSpeed').addEventListener('click', () => setSpeed((speedIdx + 1) % SPEEDS.length));

// ===== 環狀選單與面板 =====
// 面板平常都收著，玩家從環狀選單點了才打開，一次只開一個；每個面板右上角自動加上關閉鈕。
const sheets = [...document.querySelectorAll<HTMLElement>('.sheet')];
sheets.forEach(sh => {
  const x = document.createElement('button');
  x.type = 'button'; x.className = 'x'; x.textContent = '×'; x.setAttribute('aria-label', '關閉');
  x.addEventListener('click', () => openSheet(null));
  sh.prepend(x);
});
let openKey: string | null = null;
// openSheet：打開指定面板（再選一次同一個就收起來）；傳 null 全部收起。
function openSheet(key: string | null): void {
  openKey = key === openKey ? null : key;
  sheets.forEach(sh => (sh.hidden = sh.dataset.sheet !== openKey));
  if (openKey === 'granary') drawSpark(); // 存糧折線圖在面板隱藏時畫不出寬度，打開時補畫
}
const wheel = new Wheel($('wheel'), [
  { key: 'time', label: '時間', icon: '⏱' },
  { key: 'weather', label: '天氣', icon: '☂' },
  { key: 'intervene', label: '介入', icon: '✦' },
  { key: 'cards', label: '事件卡', icon: '⚑' },
  { key: 'civ', label: '文明', icon: '♜' },
  { key: 'granary', label: '穀倉', icon: '▦' },
  { key: 'log', label: '年表', icon: '☰' },
  { key: 'system', label: '系統', icon: '⚙' },
], key => { openSheet(key); $('hint').style.opacity = '0'; });
$('wheelBtn').addEventListener('click', () => (wheel.isOpen ? wheel.close() : wheel.open(innerWidth / 2, innerHeight / 2)));

// ===== 重要事件提示條 =====
// 年表收起來時，玩家仍要知道大事發生了：新時代、外敵、結局、饑荒等在畫面上方淡入幾秒。
// 2048× 時事件會連發，只顯示最新一筆。
// [舊代碼備查 2026-12-01] 原本只有大事與暴雨、靈感火花會跳提示；投糧、抽水、淨化、恆溫、搖晃只寫進年表，
// 年表收著時畫面看起來像按了沒反應（使用者回報「一開始沒反應」）。改成玩家每個主動操作的回應都跳提示。
// const TICKER_KINDS = new Set(['era', 'built', 'invade', 'repelled', 'ending', 'famine', 'flood', 'smog', 'wood-out', 'spark', 'storm']);
// const BAD_KINDS = new Set(['famine', 'flood', 'smog', 'wood-out', 'invade', 'ending']);
// 會跳到畫面上方的事件：大事，以及玩家每個操作的回應（PLAYER_KINDS），讓按下去一定看得到結果。
const PLAYER_KINDS = ['storm', 'shake', 'temp', 'drain', 'drop', 'spark', 'purify', 'invade', 'invade-no', 'greenhouse'];
const TICKER_KINDS = new Set(['era', 'built', 'repelled', 'ending', 'famine', 'flood', 'smog', 'wood-out', ...PLAYER_KINDS]);
const BAD_KINDS = new Set(['famine', 'flood', 'smog', 'wood-out', 'invade', 'invade-no', 'ending']);
let tickerTimer = 0;
function ticker(text: string, bad = false): void {
  const t = $('ticker'); t.textContent = text; t.classList.toggle('bad', bad); t.classList.add('show');
  clearTimeout(tickerTimer); tickerTimer = window.setTimeout(() => t.classList.remove('show'), 5000);
}
$('btnStorm').addEventListener('click', () => {
  const [mm, hours] = $<HTMLSelectElement>('stormKind').value.split(',').map(Number);
  send({ type: 'storm', mmPerHour: mm, hours });
});
$('btnShake').addEventListener('click', () => { send({ type: 'shake' }); stage.snow.shake(); });
$('btnSave').addEventListener('click', () => send({ type: 'save' }));
// 第 5 階段的介入：每個按鈕對應一道指令
const CMDS: Record<string, CmdNoTick> = {
  drain: { type: 'drain' }, drop: { type: 'drop', food: 500, wood: 200 }, spark: { type: 'spark' }, purify: { type: 'purify' },
  enemy: { type: 'invade', kind: 'enemy' }, alien: { type: 'invade', kind: 'alien' },
};
document.querySelectorAll<HTMLButtonElement>('[data-cmd]').forEach(b => b.addEventListener('click', () => send({ type: 'cmd', cmd: CMDS[b.dataset.cmd!] })));
const temp = $<HTMLInputElement>('temp');
temp.addEventListener('input', () => { $('tempOut').textContent = `${Number(temp.value) > 0 ? '+' : ''}${temp.value}°C`; });
temp.addEventListener('change', () => send({ type: 'cmd', cmd: { type: 'temp', value: Number(temp.value) } }));
$('btnRestart').addEventListener('click', () => {
  $('ending').hidden = true; endingShown = false;
  temp.value = '0'; $('tempOut').textContent = '0°C';
  send({ type: 'init', seed: (Math.random() * 1e9) | 0 });
});
let endingShown = false;
// showEnding：這局結束時跳出結局畫面（只跳一次）。
function showEnding(s: Snapshot): void {
  if (!s.ending || endingShown) { if (!s.ending) $('ending').hidden = true; return; }
  endingShown = true;
  $('endTitle').textContent = s.ending.title;
  $('endText').textContent = s.ending.text;
  $('endStats').textContent = `第 ${s.ending.year} 年・${s.eraName}時代・人口 ${s.population}・出生 ${s.births}、過世 ${s.deaths}${s.statues.length ? `・雕像 ${s.statues.length} 座` : ''}`;
  $('ending').hidden = false;
}
$('btnLoad').addEventListener('click', () => {
  let data: string | null = null;
  try { data = localStorage.getItem(SAVE_KEY); } catch { /* 無法讀取本機儲存空間 */ }
  if (!data) { toast('還沒有存檔', true); return; }
  send({ type: 'load', data }); toast('已讀檔');
});
$('btnVerify').addEventListener('click', () => { toast('重播中…'); send({ type: 'verify' }); });

// ===== 自動存檔（第 6-4 段）=====
// 每 60 秒存一次；切到別的分頁或關閉頁面前再存一次（瀏覽器不保證關閉前一定來得及，所以平常的定時存檔才是主力）。
// 時間沒有前進（暫停中）就不重存，避免一直寫入同樣的內容。
let autoTick = -1;
function autoSave(): void {
  if (!cur || cur.tick === autoTick) return;
  autoTick = cur.tick;
  send({ type: 'save', auto: true });
}
window.setInterval(autoSave, 60_000);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') autoSave(); });
// 開啟時有自動存檔，就在系統面板顯示「繼續上次」；點了才讀，不自動蓋掉新開的一局。
// 規則版本不同的舊自動存檔讀不進來（Worker 會回報錯誤），這時就刪掉它。
let autoData: string | null = null, resumingAuto = false;
try { autoData = localStorage.getItem(AUTO_KEY); } catch { /* 無法讀取本機儲存空間 */ }
if (autoData) {
  $('btnResume').hidden = false;
  // 等整個模組載入完再提示：toast() 用到的計時器變數宣告在檔案後面，太早呼叫會碰到「宣告前不能存取」（TDZ）錯誤，整個程式停住
  window.setTimeout(() => toast('有上次的自動存檔，可以在「系統」選單點「繼續上次」'), 0);
}
$('btnResume').addEventListener('click', () => {
  if (!autoData) return;
  resumingAuto = true;
  send({ type: 'load', data: autoData }); toast('已讀取自動存檔');
  $('btnResume').hidden = true;
});
const QUALITY_ORDER: Quality[] = ['low', 'high', 'ultra'];
const QUALITY_LABEL: Record<Quality, string> = { low: '低', high: '高', ultra: '極高' };
// 開場依顯示卡自動選畫質；按鈕依 低 → 高 → 極高 循環
const applyQuality = (q: Quality) => { stage.setQuality(q); $('btnQuality').textContent = `畫質：${QUALITY_LABEL[q]}`; };
applyQuality(detectQuality(stage.renderer));
$('btnQuality').addEventListener('click', () => {
  applyQuality(QUALITY_ORDER[(QUALITY_ORDER.indexOf(stage.quality) + 1) % QUALITY_ORDER.length]);
});

let toastTimer = 0;
// toast：操作結果（存檔、讀檔、重播驗證）也走提示條，系統面板收著時一樣看得到。
function toast(text: string, bad = false): void {
  ticker(text, bad);
  const t = $('toast'); t.textContent = text; t.classList.toggle('bad', bad);
  clearTimeout(toastTimer); toastTimer = window.setTimeout(() => (t.textContent = ''), 6000);
}

// ===== 繪製迴圈 =====
let last = performance.now(), fps = 60, perfTimer = 0;
function loop(now: number): void {
  const dt = Math.min(0.1, (now - last) / 1000); last = now;
  fps = fps * 0.95 + (1 / Math.max(dt, 1e-3)) * 0.05;
  // 被略過的最後一張快照要補上，例如從 512× 按暫停後，畫面才會停在正確的狀態
  if (heavyDirty && cur && now - lastHeavy > 100) applyHeavy(cur, now);
  if (prev && cur) {
    // 兩張快照之間的進度：用實際到達間隔估計，讓走路動作平順而不是一格一格跳
    const alpha = Math.min(1, (now - curAt) / Math.max(16, interval));
    stage.frame(prev, cur, alpha, dt, now / 1000, tpsTarget >= FAST_TPS);
  }
  perfTimer += dt;
  if (perfTimer > 0.5) {
    perfTimer = 0;
    const share = (stepMs * tpsActual) / 10;
    $('perf').textContent = `${fps.toFixed(0)} FPS｜模擬每 tick ${stepMs.toFixed(3)} ms｜實際 ${tpsActual.toFixed(0)} tick/秒｜Worker 占用 ${share.toFixed(1)}%｜${AREA_NAMES.length} 個田區、${cur?.residents.length ?? 0} 位居民`;
  }
  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);
setTimeout(() => ($('hint').style.opacity = '0'), 12000);

send({ type: 'init', seed: 20261201 });
send({ type: 'speed', ticksPerSec: tpsTarget });

// 開發模式下把舞台掛到 window，方便在瀏覽器主控台檢查（正式打包不會帶出去）
if (import.meta.env.DEV) Object.assign(window, { __stage: stage });
