import type { Rng } from './types.ts';

// rnd：有種子的亂數產生器（mulberry32），回傳 0..2^32-1 的整數。
// 為什麼不用 Math.random：Math.random 無法指定種子，重播時會得到不同結果。
// 原理：每次把狀態加上一個奇數常數，再用 Math.imul（32 位元整數乘法）和位移把位元打散。
// 只用整數運算，所以任何 JavaScript 引擎算出來都一樣。自學關鍵字：mulberry32、PRNG、seeded random。
export function rnd(r: Rng): number {
  r.s = (r.s + 0x6d2b79f5) | 0;
  let t = r.s;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return (t ^ (t >>> 14)) >>> 0;
}

// rndInt：0..n-1 的整數亂數。
export function rndInt(r: Rng, n: number): number {
  return rnd(r) % n;
}

// rndRange：a..b（含）的整數亂數。
export function rndRange(r: Rng, a: number, b: number): number {
  return a + rndInt(r, b - a + 1);
}

// hash2：把格子座標和種子混成一個 0..1023 的固定值，地形雜訊用它，不消耗亂數流。
export function hash2(x: number, y: number, seed: number): number {
  let t = Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 1442695041);
  t = Math.imul(t ^ (t >>> 13), 1274126177);
  t ^= t >>> 16;
  return (t >>> 0) & 1023;
}
