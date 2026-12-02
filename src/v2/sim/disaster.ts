// 天災（T6 第一段：地震，SPEC 第 9 節）：玩家選一個震央，附近的房子倒塌或震裂、有人受傷、大家跑去避難，之後一間間重建。
// 比喻：在模型台上用手指敲一下桌面。敲的地方附近積木倒最多，越遠越少；小人先抱頭跑到空地，救護車來載走傷者，
// 隔天開始搭鷹架，重蓋的房子直接換成當下年代的樣式（重建紅利）。
// 調性（2026-12-02 使用者同意）：玩具感，只有受傷、沒有死亡；不寫靈堂、失蹤名單。
// 全部在模擬裡用整數與雜湊決定，確定性不變；畫面只負責演出（render/disaster.ts）。自學關鍵字：deterministic simulation、hash-based randomness。
import { hash2 } from '../../sim/rng.ts';
import { FP, TICKS_PER_DAY, TICKS_PER_HOUR } from './consts.ts';
import { RENOV_DAYS } from './city.ts';
import { addChronicle, placeName, react, timeText } from './events.ts';
import { Use } from './town.ts';
import { Act, go, type Person, type Static, type World } from './world.ts';

const H = TICKS_PER_HOUR;

// 一次地震的紀錄（存進存檔；畫面也用它演出）
export interface Quake {
  id: number;              // 等於年表那筆的編號（一定不重複）
  tick: number;            // 發生的 tick
  x: number; y: number;    // 震央（格）
  // [舊代碼備查 2026-12-02] 原本 mag 是遊戲級數 1–3；分級後改存「規模」（4.0–9.0），另存震央的最大震度
  mag: number;             // 規模（地震釋放的能量，新聞上說的「規模 6.3」）
  maxInt: string;          // 震央的最大震度（台灣震度分級：2、3、4、5弱、5強、6弱、6強、7）
  collapsed: number[];     // 倒塌的建築編號
  cracked: number;         // 震裂幾棟（隔天修好）
  hurt: number[];          // 受傷的居民編號
  shelter: number;         // 傷者送去的臨時救護站（離震央最近、沒倒的學校或廟口）
  stage: number;           // 0 剛發生；1 傷者已送走；2 開始重建；3 重建完成
  // 連鎖災害（2026-12-02）：大地震之後接著發生的事。畫面依這些欄位演出，年表在結束時各記一筆。
  outR: number;            // 停電範圍（格，以震央為圓心）；0 表示沒停電
  outUntil: number;        // 恢復供電的 tick
  fires: number[];         // 起火的建築（都是倒塌的房子，瓦斯管線斷裂）
  fireUntil: number;       // 火勢撲滅的 tick
  blocked: number[];       // 瓦礫倒到馬路上的建築（門口的路被擋住）
  clearUntil: number;      // 工程車清完瓦礫的 tick
  fx: number;              // 已寫年表的連鎖節點（位元：1 火撲滅、2 復電、4 道路清通）
}

// [舊代碼備查 2026-12-02] 原本各級直接查半徑表。分級後半徑由規模推算（feltRadius）；
// 這張表留給舊的遊戲級數 1–3 當上限參考（測試用），1–3 級對應規模 5.5／6.3／7.0（LEGACY_M10）。
export const QUAKE_RADIUS = [0, 30, 45, 60];
const LEGACY_M10 = [0, 55, 63, 70];

// ===== 地震分級（2026-12-02）=====
// 比喻：規模是炸彈的大小，震度是你站的地方搖得多厲害。房子倒不倒、人怎麼反應，看的是當地的震度。
// 遊戲簡化（不是地震學公式）：震度以「十分之一級」的整數表示（例如 55 = 6 弱），從震央往外線性遞減到有感半徑為 0。
// 全部用整數查表與內插，不用 Math.log、Math.exp，維持跨瀏覽器的確定性。
const M_TABLE = [40, 50, 60, 70, 80, 90];          // 規模 × 10
const R_TABLE = [12, 20, 35, 60, 100, 160];        // 有感半徑（格；1 格 4 公尺，規模 9 約 640 公尺，涵蓋大半個地圖）
const I_TABLE = [35, 50, 60, 72, 85, 100];         // 震央的震度峰值（十分之一級；超過 70 的部分代表「7 級的範圍更大」）
// 房子的耐震度依樣式年代：戰後紅磚最脆弱；1996 年以後（捷運、現在）對應 921 之後修訂的耐震規範，最耐震
const CRACK_AT = [38, 42, 45, 50, 53];             // 震度達到這個值開始可能震裂（依年代 0–4）
const FALL_AT = [48, 53, 56, 62, 65];              // 震度達到這個值開始可能倒塌
export const FLEE_AT = 30;                          // 震度 4 以上，附近的人跑去避難
const INT_LABELS: [number, string][] = [[65, '7'], [60, '6強'], [55, '6弱'], [50, '5強'], [45, '5弱'], [35, '4'], [25, '3'], [0, '2']];

// lerp：在 M_TABLE 上依規模內插另一張表（整數運算）。
function lerp(m10: number, table: number[]): number {
  if (m10 <= M_TABLE[0]) return table[0];
  for (let k = 1; k < M_TABLE.length; k++) {
    if (m10 <= M_TABLE[k]) return table[k - 1] + Math.floor((table[k] - table[k - 1]) * (m10 - M_TABLE[k - 1]) / (M_TABLE[k] - M_TABLE[k - 1]));
  }
  return table[table.length - 1];
}

// toM10：輸入轉成「規模 × 10」的整數。1–3 是舊的遊戲級數（主控台與既有測試用），其餘當作規模（4.0–9.0）。
export function toM10(mag: number): number {
  if (mag >= 1 && mag <= 3 && Number.isInteger(mag)) return LEGACY_M10[mag];
  return Math.max(40, Math.min(90, Math.round(mag * 10)));
}

// feltRadius：這個規模的有感半徑（格）。
export function feltRadius(m10: number): number { return lerp(m10, R_TABLE); }

// intensityAt：距離震央 d 格處的震度（十分之一級，0..70）。
export function intensityAt(m10: number, d: number): number {
  const R = feltRadius(m10);
  if (d >= R) return 0;
  return Math.min(70, Math.floor(lerp(m10, I_TABLE) * (R - d) / R));
}

// intLabel：震度數值 → 台灣震度分級的名稱。
export function intLabel(i10: number): string { return INT_LABELS.find(([at]) => i10 >= at)![1]; }
export const RESCUE_H = 4;                      // 傷者在現場等幾個遊戲小時，救護車來把人載去救護站
export const HURT_DAYS = 1;                     // 在救護站待幾天才回家
export const FLEE_H = 3;                        // 逃難的人在避難處待幾個遊戲小時
export const REBUILD_PER_DAY = 6;               // 震災重建每天最多開工幾間（比平常改建的 2 間多，政府優先撥款）

// ===== 連鎖災害（2026-12-02）=====
// 震央震度達 5 強（50）以上才會停電；停電時數隨規模增加（規模 6 約 9 小時、規模 7 約 19 小時、規模 9 約 39 小時）。
// 倒塌的房子依年代有機率起火（老房子木造、用桶裝瓦斯，比較容易），一次最多 MAX_FIRES 處，消防隊 FIRE_H 小時內撲滅、不延燒。
// 倒塌的房子有四成會把瓦礫倒到門口的馬路上，工程車 CLEAR_H 小時清完。
// 道路阻斷目前只有畫面與年表，居民的路線規劃沒有改變（路網重算的代價較高，留待後續）。
export const OUTAGE_AT = 50;
export const FIRE_H = 3, CLEAR_H = 6, MAX_FIRES = 6;
const FIRE_PCT = [25, 20, 15, 10, 5];               // 倒塌後起火的機率（%），依樣式年代 0–4
// outageHours：規模 → 停電時數（整數）。
export function outageHours(m10: number): number { return Math.max(4, Math.min(40, 4 + (m10 - 55))); }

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

// triggerQuake：在 (cx, cy) 格發生地震。mag 是規模（4.0–9.0）；1–3 的整數是舊的遊戲級數（見 toM10）。回傳這次地震的紀錄。
// 每棟房子先算當地震度 I，再依樣式年代的耐震門檻判斷：
//   I ≥ 倒塌門檻：倒塌機率 = 20% + 每超過 1 點加 8%（最高 90%）；已震裂的房子門檻低 8 點（餘震時接著倒）
//   I ≥ 震裂門檻：震裂機率 = 30% + 每超過 1 點加 10%（最高 95%）
// 機率用建築編號與 tick 的雜湊決定，不耗亂數流，維持確定性。
// [舊代碼備查 2026-12-02] 原本依「1 −（距離 ÷ 半徑）」的 severity 一律判斷，不分年代：
//   if (h * 10 < sev * weak) 倒塌；else if (h < sev) 震裂。半徑查 QUAKE_RADIUS[級數]，半徑 1.3 倍內的人全部去避難。
export function triggerQuake(st: Static, w: World, cx: number, cy: number, mag: number): Quake {
  const m10 = toM10(mag);
  const sites = st.town.sites;
  const collapsed: number[] = [];
  let cracked = 0;
  for (let i = 0; i < sites.length; i++) {
    const s = sites[i];
    if (s.use === Use.Field || s.use === Use.Landmark || w.style[i] < 0 || w.ruin[i] === 2) continue;   // 田與地標不倒（地標有自己的精模，T7 再做損毀）
    const dx = s.x + s.w / 2 - cx, dy = s.y + s.d / 2 - cy, I = intensityAt(m10, Math.sqrt(dx * dx + dy * dy));
    if (!I) continue;
    const era = Math.max(0, Math.min(4, w.style[i])), h = hash2(i, w.tick, 301) % 100;
    const fall = FALL_AT[era] - (w.ruin[i] === 1 ? 8 : 0);
    if (I >= fall && h < Math.min(90, 20 + (I - fall) * 8)) { w.ruin[i] = 2; w.renov[i] = 0; collapsed.push(i); }   // 倒塌：鷹架也一起倒，之後重新開工
    else if (I >= CRACK_AT[era] && w.ruin[i] === 0 && h < Math.min(95, 30 + (I - CRACK_AT[era]) * 10)) { w.ruin[i] = 1; cracked++; }
  }
  if (collapsed.length || cracked) w.siteVer++;
  const ruined = new Set(collapsed);
  const shelter = nearestShelter(st, w, cx, cy);
  const hurt: number[] = [];
  let fled = 0;
  // 居民：倒塌的房子裡（不在路上）的人一半受傷，坐在瓦礫前等救護車；當地震度 4 以上的其他人（包括睡著的人）跑去最近的避難處。
  // 半夜大家在家睡覺，倒塌的房子裡人比較多，受傷的人自然比白天多。
  for (const p of w.people) {
    const px = p.x / FP, py = p.y / FP, dx = px - cx, dy = py - cy;
    const I = intensityAt(m10, Math.sqrt(dx * dx + dy * dy));
    if (I < FLEE_AT && !(p.ri < 0 && ruined.has(p.at))) continue;   // 震度 3 以下：只覺得晃一下
    if (p.evt >= 0) p.evt = -1;                                     // 地震中斷街頭事件，事件收尾時不再動到他
    if (p.ri < 0 && ruined.has(p.at) && hash2(p.id, w.tick, 302) % 2 === 0) {
      p.act = Act.Hurt; p.hurt = 1; p.until = w.tick + RESCUE_H * H;
      hurt.push(p.id);
      continue;
    }
    const to = nearestShelter(st, w, px, py);
    if (to >= 0) { go(p, to, Act.Flee, w.tick + FLEE_H * H); fled++; }
  }
  const where = placeName(st, nearestSite(st, cx, cy));
  const M = (m10 / 10).toFixed(1), maxInt = intLabel(intensityAt(m10, 0));
  // 連鎖災害：停電、起火、瓦礫擋路（都用雜湊決定，不耗亂數流）
  const peak = Math.min(70, lerp(m10, I_TABLE));
  const outR = peak >= OUTAGE_AT ? Math.floor(feltRadius(m10) * 6 / 10) : 0;
  const fires = collapsed.filter(i => hash2(i, w.tick, 303) % 100 < FIRE_PCT[Math.max(0, Math.min(4, w.style[i]))]).slice(0, MAX_FIRES);
  const blocked = collapsed.filter(i => hash2(i, w.tick, 304) % 100 < 40);
  const chain = [fires.length ? `引發 ${fires.length} 處火警` : '', outR ? '附近停電' : '', blocked.length ? `${blocked.length} 處瓦礫倒在馬路上` : ''].filter(Boolean).join('、');
  const harm = collapsed.length || cracked || hurt.length
    ? `倒了 ${collapsed.length} 棟房子、震裂 ${cracked} 棟，${hurt.length} 人受傷` : '房子都沒事，大家只是嚇了一跳';
  // [舊代碼備查 2026-12-02] const text = `…${harm}` + (fled ? `，${fled} 人跑到空地避難` : '');（沒有連鎖災害那一句）
  const text = `${timeText(w.tick)}，${where}一帶發生規模 ${M} 地震，震央最大震度 ${maxInt} 級，${harm}` + (chain ? `，${chain}` : '') + (fled ? `，${fled} 人跑到空地避難` : '');
  const id = addChronicle(w, 'quake', text, -1, hurt.slice(0, 12), shelter >= 0 ? shelter : nearestSite(st, cx, cy));
  const q: Quake = { id, tick: w.tick, x: cx, y: cy, mag: m10 / 10, maxInt, collapsed, cracked, hurt, shelter, stage: 0,
    outR, outUntil: outR ? w.tick + outageHours(m10) * H : 0, fires, fireUntil: fires.length ? w.tick + FIRE_H * H : 0,
    blocked, clearUntil: blocked.length ? w.tick + CLEAR_H * H : 0, fx: 0 };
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
// S5：避難結束後的 2 小時內，倒塌的房子附近 40 公尺的居民會反應一次（好奇的人走到瓦礫前看 10–20 分鐘）。
//   SPEC V2.4 第 8.5 節寫「震後頭兩小時」，但倒塌範圍裡的人都在避難處待 FLEE_H（3）小時，
//   所以改成「避難結束後的兩小時」，回家路上經過瓦礫的人才會停下來看。
// [舊代碼備查 2026-12-02] 原本是 disasterTick(w: World)，S5 要查建築位置所以多傳 st
export function disasterTick(st: Static, w: World): void {
  for (const q of w.quakes) {
    if (q.collapsed.length && w.tick >= q.tick + FLEE_H * H && w.tick < q.tick + (FLEE_H + 2) * H) rubberneck(st, w, q);
    if (q.stage === 0 && w.tick >= q.tick + RESCUE_H * H) {
      q.stage = 1; w.disVer++;
      if (q.hurt.length) addChronicle(w, 'quake:rescue', `救護車把 ${q.hurt.length} 位傷者載到臨時救護站，大家輕傷，休息一天就能回家`, q.id, q.hurt.slice(0, 12), q.shelter);
    }
    // 連鎖災害的收尾（舊存檔沒有 fx 欄位時當作 0；版本號已換，實際上讀不到舊檔）
    const fx = q.fx ?? 0;
    if (q.fires?.length && !(fx & 1) && w.tick >= q.fireUntil) {
      q.fx = (q.fx ?? 0) | 1; w.disVer++;
      addChronicle(w, 'quake:fire', `消防隊撲滅了 ${q.fires.length} 處火警，火勢沒有延燒`, -1, [], q.fires[0], q.id);
    }
    if (q.outR && !(fx & 2) && w.tick >= q.outUntil) {
      q.fx = (q.fx ?? 0) | 2; w.disVer++;
      addChronicle(w, 'quake:power', `台電搶修完成，震央附近停電 ${Math.round((q.outUntil - q.tick) / H)} 小時後恢復供電`, -1, [], q.shelter >= 0 ? q.shelter : q.collapsed[0] ?? 0, q.id);
    }
    if (q.blocked?.length && !(fx & 4) && w.tick >= q.clearUntil) {
      q.fx = (q.fx ?? 0) | 4; w.disVer++;
      addChronicle(w, 'quake:road', `工程車清走倒在馬路上的瓦礫，${q.blocked.length} 處道路恢復通行`, -1, [], q.blocked[0], q.id);
    }
  }
}

// rubberneck：倒塌的房子附近 40 公尺內、醒著、沒在忙特別的事、還沒對這次地震反應過的居民，反應一次（events.ts 的 react）。
// 圍觀的對象是離他最近的那棟瓦礫，看 10–20 分鐘；每棟瓦礫最多 WATCH_MAX 人。
function rubberneck(st: Static, w: World, q: Quake): void {
  const sites = st.town.sites;
  const watchers = new Map<number, number>();
  for (const p of w.people) if (p.act === Act.Watch) watchers.set(p.at, (watchers.get(p.at) ?? 0) + 1);
  for (const p of w.people) {
    if (p.seen === q.id || p.evt >= 0 || p.act === Act.Sleep || p.act === Act.Hurt || p.act === Act.Flee || p.act === Act.Watch) continue;
    let best = -1, bd = Infinity;
    for (const i of q.collapsed) {
      if (w.ruin[i] !== 2) continue;
      const s = sites[i], dx = p.x / FP - (s.x + s.w / 2), dy = p.y / FP - (s.y + s.d / 2), d = dx * dx + dy * dy;
      if (d < bd) { bd = d; best = i; }
    }
    if (best < 0) continue;
    const distM = Math.sqrt(bd) * 4;
    if (distM > 40) continue;
    const how = react(w, p, q.id, best, distM, watchers.get(best) ?? 0, w.tick + 5);
    if (how === 'watch') watchers.set(best, (watchers.get(best) ?? 0) + 1);
  }
}

// disasterDay：每天開頭（在 cityDay 之後）：震裂的房子修好；倒塌的房子依序搭鷹架重建；全部蓋好時寫一筆重建完成。
// 重建完工由 city.ts 的 cityDay 處理（換成當下年代的樣式與層數，並清掉 ruin），這裡只負責開工與年表。
// [舊代碼備查 2026-12-02] 原本只依 w.quakes 裡每次地震的 collapsed 清單排重建；地震紀錄只留 8 次，
// 連震 12 次時被擠掉的那幾次，倒塌的房子永遠沒人排重建（實測 60 天後還有 51 棟瓦礫）。
// 改成每天直接掃描整張地圖的瓦礫，年表節點才看地震紀錄，紀錄被擠掉也不影響重建。
export function disasterDay(w: World): void {
  let changed = false;
  // 「剛震完」：半天內發生的地震，它倒的房子等隔天才開工，震裂的也先不修（避免當天震裂、當天就修好）
  const fresh = new Set<number>();
  for (const q of w.quakes) if (w.tick < q.tick + TICKS_PER_DAY / 2) for (const i of q.collapsed) fresh.add(i);
  const anyFresh = w.quakes.some(q => w.tick < q.tick + TICKS_PER_DAY / 2);
  if (!anyFresh) for (let i = 0; i < w.ruin.length; i++) if (w.ruin[i] === 1) { w.ruin[i] = 0; changed = true; }
  for (const q of w.quakes) {
    if (q.stage >= 2 || w.tick < q.tick + TICKS_PER_DAY / 2) continue;
    if (q.collapsed.length) addChronicle(w, 'quake:rebuild', `倒塌的 ${q.collapsed.length} 棟房子開始搭鷹架重建，房子倒了的人家先住在避難處`, q.id, [], q.collapsed[0]);
    q.stage = 2; w.disVer++;
  }
  // 重建開工：整張地圖的瓦礫依建築編號排隊，每天最多 REBUILD_PER_DAY 間
  let budget = REBUILD_PER_DAY;
  for (let i = 0; i < w.ruin.length && budget; i++) {
    if (w.ruin[i] !== 2 || w.renov[i] || fresh.has(i)) continue;
    w.renov[i] = w.tick + RENOV_DAYS * TICKS_PER_DAY; budget--; changed = true;
  }
  for (const q of w.quakes) {
    if (q.stage !== 2 || !q.collapsed.every(i => w.ruin[i] !== 2)) continue;
    q.stage = 3; w.disVer++;
    if (q.collapsed.length) addChronicle(w, 'quake:done', `震災重建完成，${q.collapsed.length} 棟新房子都換成這個年代的樣式`, q.id, [], q.collapsed[0]);
  }
  if (changed) w.siteVer++;
}
