// 模擬 Worker：在背景執行緒跑模擬，畫面卡頓也不影響模擬；模擬很忙時畫面也不會掉格。
// 主執行緒送「指令」進來，Worker 定時送「快照」出去。兩邊不共用記憶體，只靠訊息溝通。
import { deserialize, hashWorld, serialize } from '../sim/persist.ts';
import { makeSnapshot } from '../sim/snapshot.ts';
import { queueCommand, runTicks, step } from '../sim/step.ts';
import { START_TICK, type Command, type World } from '../sim/types.ts';
import { createWorld } from '../sim/world.ts';
import type { ToMain, ToWorker } from './protocol.ts';

// Worker 的全域物件型別。tsconfig 用的是 DOM 型別，這裡只宣告會用到的兩個成員。
const ctx = self as unknown as {
  postMessage(msg: ToMain, transfer?: Transferable[]): void;
  onmessage: ((e: MessageEvent<ToWorker>) => void) | null;
};

let world: World = createWorld(1);
let ticksPerSec = 1.2;
let owed = 0;               // 累積欠下、還沒跑的 tick（小數），速度低時也能平均推進
let lastEventSent = 0;
let last = performance.now();
let stepMs = 0;              // 最近每個 tick 的平均耗時（毫秒），用來決定要不要改寫成 Rust

function send(): void {
  const snap = makeSnapshot(world, lastEventSent);
  if (snap.newEvents.length) lastEventSent = snap.newEvents[snap.newEvents.length - 1].id;
  // 型別陣列的底層記憶體直接「轉交」給主執行緒（transfer），不用複製
  ctx.postMessage({ type: 'snapshot', snap, stepMs, ticksPerSec }, [snap.w.buffer, snap.m.buffer, snap.crop.buffer, snap.foot.buffer, snap.tree.buffer, snap.h.buffer]);
}

function reset(w: World): void {
  world = w; owed = 0; lastEventSent = 0;
  ctx.postMessage({ type: 'reset', seed: w.seed, events: w.events });
  lastEventSent = w.events.length ? w.events[w.events.length - 1].id : 0;
  send();
}

ctx.onmessage = (e) => {
  const msg = e.data;
  switch (msg.type) {
    case 'init': reset(createWorld(msg.seed)); break;
    case 'speed': ticksPerSec = msg.ticksPerSec; break;
    case 'storm': case 'shake': {
      // 指令一律在「下一個要跑的 tick」生效，並記進指令紀錄，重播時照同樣時間點執行
      const cmd: Command = msg.type === 'storm'
        ? { tick: world.tick, type: 'storm', mmPerHour: msg.mmPerHour, hours: msg.hours }
        : { tick: world.tick, type: 'shake' };
      queueCommand(world, cmd);
      if (ticksPerSec === 0) { step(world); send(); } // 暫停中也讓指令立刻看得到
      break;
    }
    case 'cmd':
      queueCommand(world, { ...msg.cmd, tick: world.tick } as Command);
      if (ticksPerSec === 0) { step(world); send(); }
      break;
    case 'save': ctx.postMessage({ type: 'saved', data: serialize(world), time: world.tick, auto: msg.auto }); break;
    case 'load':
      try { reset(deserialize(msg.data)); }
      catch (err) { ctx.postMessage({ type: 'error', text: (err as Error).message }); }
      break;
    case 'verify': {
      // 重播驗證：用同一個種子和指令紀錄從頭跑到現在，比對雜湊值
      const t0 = performance.now();
      const replay = createWorld(world.seed);
      for (const c of world.cmdLog) queueCommand(replay, { ...c });
      // 還沒輪到執行的指令（例如剛按下搖晃就暫停）也要排進去，否則兩邊的待辦清單不同、雜湊必然不同
      for (const c of world.pending) queueCommand(replay, { ...c });
      runTicks(replay, world.tick - START_TICK);
      const a = hashWorld(world), b = hashWorld(replay);
      ctx.postMessage({ type: 'verified', ok: a === b, live: a, replay: b, ticks: world.tick - START_TICK, ms: performance.now() - t0 });
      break;
    }
  }
};

// 主迴圈：每 16 毫秒醒來一次，依速度補跑該跑的 tick；一次最多跑 2048 個，避免分頁切回來時一口氣塞爆。
setInterval(() => {
  const now = performance.now();
  const dt = Math.min(0.25, (now - last) / 1000); last = now;
  if (ticksPerSec === 0 || world.ending) { if (world.ending && owed >= 0) { owed = -1; send(); } return; } // 結局後時間停止，只補送一次快照
  owed += dt * ticksPerSec;
  const n = Math.min(2048, Math.floor(owed));
  if (n <= 0) return;
  owed -= n;
  const t0 = performance.now();
  runTicks(world, n);
  stepMs = stepMs * 0.8 + ((performance.now() - t0) / n) * 0.2;
  send();
}, 16);
