// 街頭事件與年表（T5，SPEC 第 8 節）：GTA 式的街頭小事件，主角是有名有姓的居民，經過寫進年表，收尾指回開頭（因果）。
// 比喻：城市的社會新聞版。每天早上事件導演排好今天要發生的 3–5 件事（時間、地點、種類），時間到了就從附近挑人上場。
// 全部在模擬裡（Worker）用雜湊決定，確定性不變；畫面只負責把「誰在哪、扮演什麼角色」演出來（render/events.ts）。
import { hash2 } from '../../sim/rng.ts';
import { DAYS_PER_YEAR, FP, MAP_W, TICKS_PER_DAY, TICKS_PER_HOUR } from './consts.ts';
import { eraOfYear, yearOf } from './city.ts';
import { DISTRICTS, LANDMARKS } from './layout.ts';
import { siteCenter, Use } from './town.ts';
import { Act, go, Role, type Static, type World } from './world.ts';

const H = TICKS_PER_HOUR;
const SEASONS = ['春', '夏', '秋', '冬'];

// 年表的一筆
export interface Chronicle {
  id: number; tick: number;
  kind: string;            // 事件種類（EVENT_TYPES 的 key），收尾那筆加上 ':end'
  text: string;
  cause: number;           // 造成這件事的上一筆編號，−1 表示沒有（點「← 原因」往回追）
  people: number[];        // 牽涉到的居民編號（居民卡片列出他上過年表的事）
  site: number;            // 發生地點（建築編號，點一筆就把鏡頭帶過去）
}
// 正在發生的街頭事件
export interface StreetEvent { id: number; type: number; site: number; start: number; end: number; roles: number[]; ok: boolean; chron: number }
interface Plan { start: number; type: number; site: number }

type Place = 'market' | 'temple' | 'shop' | 'store' | 'mountain' | 'tower101';
interface EventType {
  key: string; name: string; eras: [number, number]; place: Place; hours: [number, number]; roles: string[];
  begin: (n: string[], where: string) => string;               // 開頭那筆：n 是各角色的名字
  end: (n: string[], ok: boolean) => string;                  // 收尾那筆：ok 是「好結局」（抓到、和解、順利通過）
}
// SPEC 8.2 第一版事件清單。eras 是 [從第幾個年代, 到第幾個年代]（0 戰後 … 4 現在）。
export const EVENT_TYPES: EventType[] = [
  { key: 'vendor', name: '攤販跑警察', eras: [0, 4], place: 'market', hours: [18, 23], roles: ['攤販'],
    begin: (n, w) => `${w}，警察來巡邏，攤販${n[0]}推著車就跑`, end: (n, ok) => ok ? `警察走遠了，${n[0]}又推回原位繼續擺攤` : `${n[0]}跑太慢被開了罰單` },
  { key: 'pickpocket', name: '扒手', eras: [0, 4], place: 'market', hours: [10, 22], roles: ['被扒的人', '扒手', '追扒手的人'],
    begin: (n, w) => `${w}，${n[0]}的錢包被扒手${n[1]}扒走`, end: (n, ok) => ok ? `${n[2]}追了兩條街把${n[1]}攔下，警察把人帶走` : `${n[1]}鑽進人群逃掉了，${n[0]}只好去報案` },
  { key: 'robbery', name: '搶劫與追逐', eras: [0, 4], place: 'shop', hours: [9, 21], roles: ['店老闆', '搶匪', '見義勇為的人'],
    begin: (n, w) => `${w}，${n[1]}搶了${n[0]}店裡的錢往巷子裡跑`, end: (n, ok) => ok ? `路過的${n[2]}衝上去把${n[1]}撲倒，街坊一起壓住等警察` : `${n[1]}騎車逃逸，警察沿路追查` },
  { key: 'crash', name: '車禍糾紛', eras: [1, 4], place: 'shop', hours: [7, 22], roles: ['駕駛', '另一位駕駛'],
    begin: (n, w) => `${w}的路口，${n[0]}和${n[1]}的車擦撞，兩人下車吵了起來`, end: (n, ok) => ok ? `警察來畫線，${n[0]}和${n[1]}當場和解` : `兩人吵到要上法院，車子堵了半條街` },
  { key: 'gang', name: '黑道圍事', eras: [0, 2], place: 'temple', hours: [19, 23], roles: ['攤販'],
    begin: (n, w) => `${w}，幾個兄弟來找攤販${n[0]}收保護費`, end: (n, ok) => ok ? `廟方出面講和，兄弟們悻悻離開` : `${n[0]}被砸了攤子，隔天換了地方擺` },
  { key: 'racers', name: '飆車族', eras: [2, 2], place: 'mountain', hours: [21, 24], roles: ['被吵醒的居民'],
    begin: (n, w) => `深夜的${w}山路上，一群飆車族呼嘯而過，把${n[0]}吵醒`, end: (n, ok) => ok ? `警察在下山的路口攔下飆車族` : `飆車族又繞了一圈才散去，${n[0]}整夜沒睡` },
  { key: 'checkpoint', name: '酒駕臨檢', eras: [2, 4], place: 'shop', hours: [20, 24], roles: ['被攔下的駕駛'],
    begin: (n, w) => `${w}的路口設了酒駕臨檢，${n[0]}被攔下來吹氣`, end: (n, ok) => ok ? `${n[0]}酒測值是零，揮揮手放行` : `${n[0]}酒測超標，車子被拖走` },
  { key: 'paparazzi', name: '狗仔跟拍', eras: [3, 4], place: 'tower101', hours: [11, 21], roles: ['被跟拍的人'],
    begin: (n, w) => `${w}，狗仔一路跟拍走出來的${n[0]}`, end: (n, ok) => ok ? `${n[0]}躲進計程車甩掉狗仔` : `隔天週刊封面就是${n[0]}的照片` },
  { key: 'scam', name: '詐騙車手', eras: [4, 4], place: 'store', hours: [10, 20], roles: ['車手', '提醒的店員'],
    begin: (n, w) => `${w}的提款機前，車手${n[0]}一次領走好幾張卡的錢`, end: (n, ok) => ok ? `店員${n[1]}覺得不對勁報警，${n[0]}被當場逮捕` : `${n[0]}領完錢就搭車離開，警方調監視器追查` },
  { key: 'procession', name: '陣頭遶境擋路', eras: [0, 4], place: 'temple', hours: [9, 17], roles: ['陣頭頭家', '被擋路的人'],
    begin: (n, w) => `${w}的媽祖遶境，${n[0]}帶著陣頭敲鑼打鼓，把整條街堵住`, end: (n, ok) => ok ? `${n[1]}乾脆停下來看熱鬧，跟著拜了一拜` : `${n[1]}繞了三條街才回到家，嘴裡一直唸` },
];

// placeOf：事件地點類型 → 一棟建築（依當天的雜湊挑）。101 完工前、山上沒有房子時退回一般店家。
function placeOf(st: Static, w: World, place: Place, h: number): number {
  const sites = st.town.sites, L = st.landmarks, year = yearOf(w.tick);
  if (place === 'market' || place === 'temple') return L.temple;
  if (place === 'tower101' && year >= LANDMARKS.find(l => l.key === 'tower101')!.open) return L.tower101;
  const pool = sites.map((s, i) => [s, i] as const).filter(([s, i]) => w.style[i] >= 0 && s.use === Use.Shop && s.era0 === 0
    && (place !== 'mountain' || DISTRICTS[s.district].key === 'caoshan'));
  if (!pool.length) return L.qingtiangang;
  return pool[h % pool.length][1];
}

// placeName：地點的名字（寫進年表）。
export function placeName(st: Static, site: number): string {
  const s = st.town.sites[site];
  if (s.lm !== undefined) return LANDMARKS[s.lm].key === 'temple' ? '士林夜市' : LANDMARKS[s.lm].name;
  return `${DISTRICTS[s.district].name}的${['住家', '店家', '工坊', '學校', '田邊', ''][s.use]}`;
}

// timeText：「1983 年夏 第 2 天」（T6 地震的年表也用，所以匯出）
export function timeText(tick: number): string {
  const doy = Math.floor((tick % (TICKS_PER_DAY * DAYS_PER_YEAR)) / TICKS_PER_DAY);
  return `${yearOf(tick)} 年${SEASONS[(doy / 6) | 0]} 第 ${doy % 6 + 1} 天`;
}

// addChronicle：記一筆年表，回傳編號。
export function addChronicle(w: World, kind: string, text: string, cause: number, people: number[], site: number): number {
  const id = w.nextCid++;
  w.chronicle.push({ id, tick: w.tick, kind, text, cause, people, site });
  if (w.chronicle.length > 400) w.chronicle.splice(0, w.chronicle.length - 400);   // 年表只留最近 400 筆（存檔不會無限長大）
  return id;
}

// eventsDay：每天開頭排今天的街頭事件：4–5 件，種類從這個年代可用的清單依雜湊挑，時間落在各自的時段內。
export function eventsDay(st: Static, w: World): void {
  const day = (w.tick / TICKS_PER_DAY) | 0, era = eraOfYear(yearOf(w.tick));
  const types = EVENT_TYPES.map((t, i) => [t, i] as const).filter(([t]) => era >= t.eras[0] && era <= t.eras[1]);
  const n = 4 + hash2(day, 0, 201) % 2;
  const base = w.tick - w.tick % TICKS_PER_DAY;   // 當天 0 點（開局是清晨 5 點，也要從 0 點算）
  for (let k = 0; k < n; k++) {
    const [t, ti] = types[hash2(day, k, 202) % types.length];
    const [h0, h1] = t.hours;
    const hour = h0 + hash2(day, k, 203) % Math.max(1, h1 - h0 - 2);
    const start = base + hour * H + hash2(day, k, 204) % H;
    if (start <= w.tick) continue;   // 開局當天已經過去的時段就不排
    w.plans.push({ start, type: ti, site: placeOf(st, w, t.place, hash2(day, k, 205)) });
  }
  w.plans.sort((a, b) => a.start - b.start || a.type - b.type);
}

// eventsTick：每個 tick 檢查有沒有事件要開始或收尾（只看清單頭尾，平常幾乎不花時間）。
export function eventsTick(st: Static, w: World): void {
  while (w.plans.length && w.plans[0].start <= w.tick) startEvent(st, w, w.plans.shift()!);
  for (const e of w.street) if (e.end === w.tick) endEvent(w, e);
  if (w.street.length && w.street[0].end < w.tick - TICKS_PER_DAY) { w.street.shift(); w.streetVer++; }   // 結束一天以上的就清掉
}

// startEvent：從離地點最近、醒著、不是小孩、沒在別的事件裡的居民挑主角，叫他們過去，寫開頭那筆年表。
function startEvent(st: Static, w: World, plan: Plan): void {
  const t = EVENT_TYPES[plan.type];
  const c = siteCenter(st.town.sites[plan.site]), cx = (c % MAP_W) * FP, cy = ((c / MAP_W) | 0) * FP;
  // T6：受傷、避難中的人不會被叫去演街頭事件
  // [舊代碼備查 2026-12-02] 原本：w.people.filter(p => p.act !== Act.Sleep && p.role !== Role.Child && p.evt < 0)
  const cand = w.people.filter(p => p.act !== Act.Sleep && p.act !== Act.Hurt && p.act !== Act.Flee && p.hurt === 0 && p.role !== Role.Child && p.evt < 0)
    .map(p => [(p.x - cx) * (p.x - cx) + (p.y - cy) * (p.y - cy), p] as const)
    .sort((a, b) => a[0] - b[0] || a[1].id - b[1].id).slice(0, t.roles.length).map(a => a[1]);
  if (!cand.length) return;   // 深夜大家都睡了：這件事沒發生
  const dur = 2 * H + hash2(plan.start, plan.type, 206) % H;   // 2–3 遊戲小時
  const ok = hash2(plan.start, plan.type, 207) % 100 < 60;     // 六成是好結局
  const names = cand.map(p => p.name);
  while (names.length < t.roles.length) names.push('路人');
  const chron = addChronicle(w, t.key, `${timeText(w.tick)}，${t.begin(names, placeName(st, plan.site))}`, -1, cand.map(p => p.id), plan.site);
  const id = chron;   // 事件編號直接用開頭那筆年表的編號（一定不重複）
  w.street.push({ id, type: plan.type, site: plan.site, start: w.tick, end: w.tick + dur, roles: cand.map(p => p.id), ok, chron });
  for (const p of cand) { p.evt = id; go(p, plan.site, Act.Event, w.tick + dur); }
  w.streetVer++;
}

// endEvent：收尾，寫一筆指回開頭的年表（因果），放主角回去過日子。
function endEvent(w: World, e: StreetEvent): void {
  const t = EVENT_TYPES[e.type];
  const ps = e.roles.map(id => w.people[id]);
  const names = ps.map(p => p.name);
  while (names.length < t.roles.length) names.push('路人');
  addChronicle(w, t.key + ':end', t.end(names, e.ok), e.chron, e.roles, e.site);
  for (const p of ps) if (p.evt === e.id) { p.evt = -1; p.until = w.tick; }
  w.streetVer++;
}
