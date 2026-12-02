// V2 模擬 Worker：在背景執行緒跑 600 名居民，畫面卡頓不影響模擬，模擬很忙時畫面也不掉格（沿用 V1 的架構）。
import { ERAS, eraOfYear, yearOf } from '../sim/city.ts';
import { TICKS_PER_DAY, TICKS_PER_YEAR, START_YEAR } from '../sim/consts.ts';
import { createWorld, deserialize, getStatic, makeSnapshot, runTicks, serialize, siteSnapshot, type World } from '../sim/world.ts';
import { triggerQuake } from '../sim/disaster.ts';
import type { ToMain, ToWorker } from './protocol.ts';

// Worker 的全域物件型別。tsconfig 用的是 DOM 型別，這裡只宣告會用到的兩個成員。
const ctx = self as unknown as {
  postMessage(msg: ToMain, transfer?: Transferable[]): void;
  onmessage: ((e: MessageEvent<ToWorker>) => void) | null;
};

let world: World | null = null;
let ticksPerSec = 0;
let owed = 0;                 // 累積欠下、還沒跑的 tick（小數），低速時也能平均推進
let last = performance.now();
let stepMs = 0;               // 每個 tick 的平均耗時（毫秒），效能面板顯示用
let sentVer = -1;             // 上次送給畫面的建築狀態版本
let sentCid = 0, sentStreet = -1, sentRoster = false;   // 上次送到第幾筆年表、街頭事件版本、名冊送過沒
let sentDis = -1;             // 上次送給畫面的地震紀錄版本（T6）

// send：送一張快照給主執行緒，型別陣列的記憶體直接轉交（transfer），不用複製。
function send(): void {
  if (!world) return;
  const s = makeSnapshot(world);
  const sites = world.siteVer !== sentVer ? siteSnapshot(world) : null;
  sentVer = world.siteVer;
  const chron = world.chronicle.filter(c => c.id > sentCid);
  if (chron.length) sentCid = chron[chron.length - 1].id;
  const street = world.streetVer !== sentStreet ? world.street : null;
  sentStreet = world.streetVer;
  const roster = sentRoster ? null : world.people.map(p => ({ name: p.name, age: p.age, role: p.role, home: p.home }));
  sentRoster = true;
  const quakes = world.disVer !== sentDis ? world.quakes : null;
  sentDis = world.disVer;
  ctx.postMessage({ type: 'snapshot', tick: s.tick, people: s.people, stepMs, ticksPerSec, sites, chron, street, roster, quakes }, sites ? [s.people.buffer, sites.buffer] : [s.people.buffer]);
}

ctx.onmessage = (e) => {
  const msg = e.data;
  switch (msg.type) {
    case 'init': world = createWorld(msg.seed); owed = 0; sentVer = -1; sentCid = 0; sentStreet = -1; sentRoster = false; sentDis = -1; send(); break;
    case 'speed': ticksPerSec = msg.ticksPerSec; break;
    case 'jumpEra': {
      // 開發者模式：一路推進到下一個年代的第一天（照樣逐 tick 跑，確定性不變；約 15 年要幾秒）
      if (!world) break;
      const next = ERAS[Math.min(ERAS.length - 1, eraOfYear(yearOf(world.tick)) + 1)].from;
      const target = Math.max(world.tick, (next - START_YEAR) * TICKS_PER_YEAR + TICKS_PER_DAY / 2);
      runTicks(world, target - world.tick); send();
      break;
    }
    // 開發者模式的地震（T6）：在模擬目前的 tick 立刻發生，馬上送一張快照，畫面不用等下一輪
    case 'quake': if (world) { triggerQuake(getStatic(), world, msg.x, msg.y, msg.mag); send(); } break;
    case 'save': if (world) ctx.postMessage({ type: 'saved', data: serialize(world), tick: world.tick }); break;
    case 'load':
      try { world = deserialize(msg.data); owed = 0; sentVer = -1; sentCid = 0; sentStreet = -1; sentRoster = false; sentDis = -1; send(); }
      catch (err) { ctx.postMessage({ type: 'error', text: (err as Error).message }); }
      break;
  }
};

// 主迴圈：每 16 毫秒醒來一次，依速度補跑該跑的 tick；一次最多 4096 個，避免分頁切回來時一口氣塞爆。
setInterval(() => {
  const now = performance.now();
  const dt = Math.min(0.25, (now - last) / 1000); last = now;
  if (!world || ticksPerSec === 0) return;
  owed += dt * ticksPerSec;
  const n = Math.min(4096, Math.floor(owed));
  if (n <= 0) return;
  owed -= n;
  const t0 = performance.now();
  runTicks(world, n);
  stepMs = stepMs * 0.8 + ((performance.now() - t0) / n) * 0.2;
  send();
}, 16);
