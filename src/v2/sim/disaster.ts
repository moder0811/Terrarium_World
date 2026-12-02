// 天災（T6 第一段：地震，SPEC 第 9 節）：玩家選一個震央，附近的房子倒塌或震裂、有人受傷、大家跑去避難，之後一間間重建。
// 比喻：在模型台上用手指敲一下桌面。敲的地方附近積木倒最多，越遠越少；小人先抱頭跑到空地，救護車來載走傷者，
// 隔天開始搭鷹架，重蓋的房子直接換成當下年代的樣式（重建紅利）。
// 調性（2026-12-02 使用者同意）：玩具感，只有受傷、沒有死亡；不寫靈堂、失蹤名單。
// 全部在模擬裡用整數與雜湊決定，確定性不變；畫面只負責演出（render/disaster.ts）。自學關鍵字：deterministic simulation、hash-based randomness。
import { hash2 } from '../../sim/rng.ts';
import { FP, TICKS_PER_DAY, TICKS_PER_HOUR } from './consts.ts';
import { RENOV_DAYS } from './city.ts';
import { addChronicle, placeName, timeText } from './events.ts';
import { Use } from './town.ts';
import { Act, go, type Person, type Static, type World } from './world.ts';

const H = TICKS_PER_HOUR;

// 一次地震的紀錄（存進存檔；畫面也用它演出）
export interface Quake {
  id: number;              // 等於年表那筆的編號（一定不重複）
  tick: number;            // 發生的 tick
  x: number; y: number;    // 震央（格）
  mag: number;             // 級數 1–3（影響範圍與倒塌比例）
  collapsed: number[];     // 倒塌的建築編號
  cracked: number;         // 震裂幾棟（隔天修好）
  hurt: number[];          // 受傷的居民編號
  shelter: number;         // 傷者送去的臨時救護站（離震央最近、沒倒的學校或廟口）
  stage: number;           // 0 剛發生；1 傷者已送走；2 開始重建；3 重建完成
}

export const QUAKE_RADIUS = [0, 30, 45, 60];   // 各級的影響半徑（格，1 格 4 公尺）：2 級約 180 公尺
export const RESCUE_H = 4;                      // 傷者在現場等幾個遊戲小時，救護車來把人載去救護站
export const HURT_DAYS = 1;                     // 在救護站待幾天才回家
export const FLEE_H = 3;                        // 逃難的人在避難處待幾個遊戲小時
export const REBUILD_PER_DAY = 6;               // 震災重建每天最多開工幾間（比平常改建的 2 間多，政府優先撥款）

// shelters：可以避難的地點（學校、士林的廟口），扣掉已經倒塌的。
function shelters(st: Static, w: World): number[] {
  return [...st.schools, st.landmarks.temple].filter(i => i >= 0 && w.style[i] >= 0 && w.ruin[i] !== 2);
}

// nearestShelter：離某一格最近的避難處（距離相同取編號小的）。
export function nearestShelter(st: Static, w: World, cx: number, cy: number): number {
  let best = -1, bd = Infinity;
  for (const i of shelters(st, w)) {
    const s = st.town.sites[i], dx = s.x + s.w / 2 - cx, dy = s.y + s.d / 2 - cy, d = dx * dx + dy * dy;
    if (d < bd || (d === bd && i < best)) { bd = d; best = i; }
  }
  return best;
}

// homeOf：居民現在的「家」。房子倒了、還沒重建好之前，晚上睡在離家最近的避難處（world.ts 的 decide 用）。
export function homeOf(st: Static, w: World, p: Person): number {
  if (w.ruin[p.home] !== 2) return p.home;
  const h = st.town.sites[p.home];
  const s = nearestShelter(st, w, h.x + h.w / 2, h.y + h.d / 2);
  return s >= 0 ? s : p.home;
}

// triggerQuake：在 (cx, cy) 格發生 mag 級地震。回傳這次地震的紀錄。
// 倒塌機率：離震央越近越高。severity = 1 −（距離 ÷ 半徑），在 0..100 之間；
// 雜湊值 < severity × 0.6 倒塌，< severity 震裂，其餘沒事。雜湊用建築編號與 tick，不耗亂數流。
export function triggerQuake(st: Static, w: World, cx: number, cy: number, mag: number): Quake {
  const R = QUAKE_RADIUS[Math.max(1, Math.min(3, mag))];
  const sites = st.town.sites;
  const collapsed: number[] = [];
  let cracked = 0;
  for (let i = 0; i < sites.length; i++) {
    const s = sites[i];
    if (s.use === Use.Field || s.use === Use.Landmark || w.style[i] < 0 || w.ruin[i] === 2) continue;   // 田與地標不倒（地標有自己的精模，T7 再做損毀）
    const dx = s.x + s.w / 2 - cx, dy = s.y + s.d / 2 - cy, d = Math.sqrt(dx * dx + dy * dy);
    if (d >= R) continue;
    const sev = Math.floor((R - d) * 100 / R), h = hash2(i, w.tick, 301) % 100;
    if (h * 10 < sev * 6) { w.ruin[i] = 2; w.renov[i] = 0; collapsed.push(i); }   // 倒塌：鷹架也一起倒，之後重新開工
    else if (h < sev && w.ruin[i] === 0) { w.ruin[i] = 1; cracked++; }
  }
  if (collapsed.length || cracked) w.siteVer++;
  const ruined = new Set(collapsed);
  const shelter = nearestShelter(st, w, cx, cy);
  const hurt: number[] = [];
  // 居民：倒塌的房子裡（不在路上）的人一半受傷，坐在瓦礫前等救護車；震央附近的其他人（包括睡著的人）跑去最近的避難處
  for (const p of w.people) {
    const px = p.x / FP, py = p.y / FP, dx = px - cx, dy = py - cy;
    if (dx * dx + dy * dy >= R * R * 1.69) continue;    // 半徑 1.3 倍以外的人只覺得晃一下
    if (p.evt >= 0) p.evt = -1;                          // 地震中斷街頭事件，事件收尾時不再動到他
    if (p.ri < 0 && ruined.has(p.at) && hash2(p.id, w.tick, 302) % 2 === 0) {
      p.act = Act.Hurt; p.hurt = 1; p.until = w.tick + RESCUE_H * H;
      hurt.push(p.id);
      continue;
    }
    const to = nearestShelter(st, w, px, py);
    if (to >= 0) go(p, to, Act.Flee, w.tick + FLEE_H * H);
  }
  const where = placeName(st, nearestSite(st, cx, cy));
  const text = `${timeText(w.tick)}，${where}一帶發生 ${mag} 級地震，倒了 ${collapsed.length} 棟房子、震裂 ${cracked} 棟，${hurt.length} 人受傷，附近的人都跑到空地避難`;
  const id = addChronicle(w, 'quake', text, -1, hurt.slice(0, 12), shelter >= 0 ? shelter : nearestSite(st, cx, cy));
  const q: Quake = { id, tick: w.tick, x: cx, y: cy, mag, collapsed, cracked, hurt, shelter, stage: 0 };
  w.quakes.push(q);
  if (w.quakes.length > 8) w.quakes.shift();   // 只留最近 8 次（存檔不會無限長大）
  w.disVer++;
  return q;
}

// nearestSite：離某一格最近的建築（年表寫地名用）。
function nearestSite(st: Static, cx: number, cy: number): number {
  let best = 0, bd = Infinity;
  st.town.sites.forEach((s, i) => { const dx = s.x - cx, dy = s.y - cy, d = dx * dx + dy * dy; if (d < bd) { bd = d; best = i; } });
  return best;
}

// hurtStep：受傷的人時間到了換下一個階段。回傳 true 表示已經處理（world.ts 的 step 就不再替他 decide）。
// 第 1 階段（坐在瓦礫前）→ 救護車載去救護站（第 2 階段，室內，畫面不畫）→ 待滿 HURT_DAYS 天回家過日子。
export function hurtStep(st: Static, w: World, p: Person): boolean {
  if (p.act !== Act.Hurt) return false;
  if (p.hurt === 1) {
    const q = w.quakes.find(k => k.hurt.includes(p.id));
    const to = q && q.shelter >= 0 && w.ruin[q.shelter] !== 2 ? q.shelter : homeOf(st, w, p);
    p.hurt = 2; go(p, to, Act.Hurt, w.tick + HURT_DAYS * TICKS_PER_DAY);
    return true;
  }
  p.hurt = 0;
  return false;   // 第 2 階段結束：交給 decide 照常過日子
}

// disasterTick：每個 tick 檢查進行中的地震有沒有要寫年表的節點（只看最近幾次，平常幾乎不花時間）。
export function disasterTick(w: World): void {
  for (const q of w.quakes) {
    if (q.stage === 0 && w.tick >= q.tick + RESCUE_H * H) {
      q.stage = 1; w.disVer++;
      if (q.hurt.length) addChronicle(w, 'quake:rescue', `救護車把 ${q.hurt.length} 位傷者載到臨時救護站，大家輕傷，休息一天就能回家`, q.id, q.hurt.slice(0, 12), q.shelter);
    }
  }
}

// disasterDay：每天開頭（在 cityDay 之後）：震裂的房子修好；倒塌的房子依序搭鷹架重建；全部蓋好時寫一筆重建完成。
// 重建完工由 city.ts 的 cityDay 處理（換成當下年代的樣式與層數，並清掉 ruin），這裡只負責開工與年表。
export function disasterDay(w: World): void {
  let changed = false;
  for (const q of w.quakes) {
    if (q.stage >= 3 || w.tick < q.tick + TICKS_PER_DAY / 2) continue;   // 當天半夜才剛震完的，等隔天
    if (q.stage < 2) {
      for (let i = 0; i < w.ruin.length; i++) if (w.ruin[i] === 1) { w.ruin[i] = 0; changed = true; }
      if (q.collapsed.length) addChronicle(w, 'quake:rebuild', `倒塌的 ${q.collapsed.length} 棟房子開始搭鷹架重建，房子倒了的人家先住在避難處`, q.id, [], q.collapsed[0]);
      q.stage = 2; w.disVer++;
    }
    let budget = REBUILD_PER_DAY;
    for (const i of q.collapsed) {
      if (!budget) break;
      if (w.ruin[i] !== 2 || w.renov[i]) continue;
      w.renov[i] = w.tick + RENOV_DAYS * TICKS_PER_DAY; budget--; changed = true;
    }
    if (q.collapsed.every(i => w.ruin[i] !== 2)) {
      q.stage = 3; w.disVer++;
      if (q.collapsed.length) addChronicle(w, 'quake:done', `震災重建完成，${q.collapsed.length} 棟新房子都換成這個年代的樣式`, q.id, [], q.collapsed[0]);
    }
  }
  if (changed) w.siteVer++;
}
