import type { Snapshot } from '../sim/snapshot.ts';
import type { ChronicleEvent, Command } from '../sim/types.ts';

// 不帶 tick 的指令（tick 由 Worker 依目前時間補上）。分配條件型別：聯集裡每一種各自拿掉 tick。
export type CmdNoTick = Command extends infer C ? (C extends Command ? Omit<C, 'tick'> : never) : never;

// 主執行緒 → Worker 的訊息
export type ToWorker =
  | { type: 'init'; seed: number }
  | { type: 'speed'; ticksPerSec: number }
  | { type: 'storm'; mmPerHour: number; hours: number }
  | { type: 'shake' }
  | { type: 'save' }
  | { type: 'load'; data: string }
  | { type: 'verify' }
  | { type: 'cmd'; cmd: CmdNoTick };          // 第 5 階段的介入與事件卡

// Worker → 主執行緒的訊息
export type ToMain =
  | { type: 'snapshot'; snap: Snapshot; stepMs: number; ticksPerSec: number }
  | { type: 'reset'; seed: number; events: ChronicleEvent[] }
  | { type: 'saved'; data: string; time: number }
  | { type: 'verified'; ok: boolean; live: string; replay: string; ticks: number; ms: number }
  | { type: 'error'; text: string };
