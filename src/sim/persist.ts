import { RULES_VERSION, type World } from './types.ts';

// 型別陣列（Int32Array 等）不能直接轉 JSON，存檔時標上型別再轉成一般陣列。
const TYPED: Record<string, new (a: number[]) => ArrayLike<number>> = { I32: Int32Array, U8: Uint8Array, I8: Int8Array };

// serialize：把整個世界轉成 JSON 字串（存檔）。內容包含規則版本、種子、亂數狀態、指令紀錄，所以可以重播。
export function serialize(world: World): string {
  return JSON.stringify(world, (_k, v) => {
    if (v instanceof Int32Array) return { __t: 'I32', d: Array.from(v) };
    if (v instanceof Uint8Array) return { __t: 'U8', d: Array.from(v) };
    if (v instanceof Int8Array) return { __t: 'I8', d: Array.from(v) };
    return v;
  });
}

// deserialize：讀檔。規則版本不同時拒絕載入，避免用新規則跑舊存檔得到不一樣的結果。
export function deserialize(text: string): World {
  const world = JSON.parse(text, (_k, v) => (v && typeof v === 'object' && typeof v.__t === 'string' ? new TYPED[v.__t](v.d) : v)) as World;
  if (world.version !== RULES_VERSION) throw new Error(`存檔的規則版本是 ${world.version}，目前是 ${RULES_VERSION}，無法載入。`);
  return world;
}

// hashWorld：世界狀態的指紋（FNV-1a 32 位元雜湊）。兩個世界雜湊相同，就代表每個數值都一樣。
// 直接雜湊存檔字串：凡是存檔會記的東西都會算進去，不會漏欄位。自學關鍵字：FNV-1a hash。
export function hashWorld(world: World): string {
  const s = serialize(world);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(16).padStart(8, '0');
}
