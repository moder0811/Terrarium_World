// V2 主執行緒與模擬 Worker 之間的訊息格式。兩邊不共用記憶體，只靠這些訊息溝通（沿用 V1 的做法）。
import type { Chronicle, StreetEvent } from '../sim/events.ts';
import type { Quake } from '../sim/disaster.ts';

// 居民名冊（開局、讀檔時送一次）：居民卡片用
export interface RosterEntry { name: string; age: number; role: number; home: number }

// 主執行緒 → Worker
export type ToWorker =
  | { type: 'init'; seed: number }
  | { type: 'speed'; ticksPerSec: number }
  | { type: 'jumpEra' }                       // 開發者模式：直接快轉到下一個年代的第一天（SPEC 第 9.5 節）
  | { type: 'quake'; x: number; y: number; mag: number }   // 開發者模式：在 (x, y) 格引發 mag 級地震（T6，SPEC 第 9.5 節）
  | { type: 'save' }
  | { type: 'load'; data: string };

// Worker → 主執行緒
export type ToMain =
  | { type: 'snapshot'; tick: number; people: Int32Array; stepMs: number; ticksPerSec: number; sites: Int16Array | null;
      chron: Chronicle[];               // 上次之後新增的年表（T5）
      street: StreetEvent[] | null;     // 進行中與剛結束的街頭事件，有變才附上
      roster: RosterEntry[] | null;     // 居民名冊，開局與讀檔時附上
      quakes: Quake[] | null }          // 最近幾次地震（T6），有變才附上
  | { type: 'saved'; data: string; tick: number }
  | { type: 'error'; text: string };
