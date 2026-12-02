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
  after?: number;          // 後續事件的開頭：指回「前情」那筆收尾的編號（例如昨天撲倒搶匪 → 今天里長表揚）
}
// 正在發生的街頭事件
// type 是 ALL_TYPES 的索引（前 10 個是 EVENT_TYPES，後面是 LIFE_TYPES）
export interface StreetEvent { id: number; type: number; site: number; start: number; end: number; roles: number[]; ok: boolean; chron: number }
// 排好的事件；after、cast 只有後續事件才有：前情收尾的年表編號、優先找回的原班人馬
export interface Plan { start: number; type: number; site: number; after?: number; cast?: number[] }
// [舊代碼備查 2026-12-02] interface Plan { start: number; type: number; site: number }（後續事件要帶前情與原班人馬，所以擴充並匯出）

// 地點類型：house 住家門口、school 學校、harbor 漁村的店、plaza 101 廣場（101 完工前退回夜市）
type Place = 'market' | 'temple' | 'shop' | 'store' | 'mountain' | 'tower101' | 'house' | 'school' | 'harbor' | 'plaza';
// 生活事件的演法（render/events.ts）：gather 圍一圈、search 沿街找、parade 隊伍前進、show 表演給人看
export type EventStage = 'gather' | 'search' | 'parade' | 'show';
interface EventType {
  key: string; name: string; eras: [number, number]; place: Place; hours: [number, number]; roles: string[];
  begin: (n: string[], where: string) => string;               // 開頭那筆：n 是各角色的名字
  end: (n: string[], ok: boolean, v: number) => string;       // 收尾那筆：ok 是「好結局」；v 是變化用的雜湊（同一種結局有不同寫法）
  stage?: EventStage;      // 生活事件的演法（原本 10 種各有專屬演法，不用填）
  prop?: 'tables';         // 道具：辦桌的圓桌
  followOnly?: boolean;    // 只當後續事件，不會被每天的導演直接排到
  // 後續：這件事以 when 的結局收尾時，隔天在同一地點接著發生 key；cast 是原本第幾個角色繼續演
  next?: { key: string; when: 'ok' | 'bad'; cast: number[] };
}
// SPEC 8.2 第一版事件清單。eras 是 [從第幾個年代, 到第幾個年代]（0 戰後 … 4 現在）。
export const EVENT_TYPES: EventType[] = [
  { key: 'vendor', name: '攤販跑警察', eras: [0, 4], place: 'market', hours: [18, 23], roles: ['攤販'],
    begin: (n, w) => `${w}，警察來巡邏，攤販${n[0]}推著車就跑`, end: (n, ok) => ok ? `警察走遠了，${n[0]}又推回原位繼續擺攤` : `${n[0]}跑太慢被開了罰單` },
  { key: 'pickpocket', name: '扒手', eras: [0, 4], place: 'market', hours: [10, 22], roles: ['被扒的人', '扒手', '追扒手的人'],
    begin: (n, w) => `${w}，${n[0]}的錢包被扒手${n[1]}扒走`, end: (n, ok) => ok ? `${n[2]}追了兩條街把${n[1]}攔下，警察把人帶走` : `${n[2]}追了兩條街還是追丟了，${n[1]}鑽進人群逃掉，${n[0]}只好去報案`,
    // [舊代碼備查 2026-12-02] 壞結局原本是「${n[1]}鑽進人群逃掉了，${n[0]}只好去報案」：沒寫到追的人 n[2]，年表查不到他為什麼上榜
    next: { key: 'wallet', when: 'bad', cast: [0] } },
  { key: 'robbery', name: '搶劫與追逐', eras: [0, 4], place: 'shop', hours: [9, 21], roles: ['店老闆', '搶匪', '見義勇為的人'],
    begin: (n, w) => `${w}，${n[1]}搶了${n[0]}店裡的錢往巷子裡跑`, end: (n, ok) => ok ? `路過的${n[2]}衝上去把${n[1]}撲倒，街坊一起壓住等警察` : `${n[2]}想追沒追上，${n[1]}騎車逃逸，警察沿路追查`,
    // [舊代碼備查 2026-12-02] 壞結局原本是「${n[1]}騎車逃逸，警察沿路追查」：沒寫到見義勇為的 n[2]
    next: { key: 'hero', when: 'ok', cast: [2] } },
  { key: 'crash', name: '車禍糾紛', eras: [1, 4], place: 'shop', hours: [7, 22], roles: ['駕駛', '另一位駕駛'],
    begin: (n, w) => `${w}的路口，${n[0]}和${n[1]}的車擦撞，兩人下車吵了起來`, end: (n, ok) => ok ? `警察來畫線，${n[0]}和${n[1]}當場和解` : `兩人吵到要上法院，車子堵了半條街`,
    next: { key: 'mediate', when: 'bad', cast: [0, 1] } },
  { key: 'gang', name: '黑道圍事', eras: [0, 2], place: 'temple', hours: [19, 23], roles: ['攤販'],
    begin: (n, w) => `${w}，幾個兄弟來找攤販${n[0]}收保護費`, end: (n, ok) => ok ? `廟方出面講和，兄弟們悻悻離開` : `${n[0]}被砸了攤子，隔天換了地方擺` },
  { key: 'racers', name: '飆車族', eras: [2, 2], place: 'mountain', hours: [21, 24], roles: ['被吵醒的居民'],
    begin: (n, w) => `深夜的${w}山路上，一群飆車族呼嘯而過，把${n[0]}吵醒`, end: (n, ok) => ok ? `警察在下山的路口攔下飆車族` : `飆車族又繞了一圈才散去，${n[0]}整夜沒睡` },
  { key: 'checkpoint', name: '酒駕臨檢', eras: [2, 4], place: 'shop', hours: [20, 24], roles: ['被攔下的駕駛'],
    begin: (n, w) => `${w}的路口設了酒駕臨檢，${n[0]}被攔下來吹氣`, end: (n, ok) => ok ? `${n[0]}酒測值是零，揮揮手放行` : `${n[0]}酒測超標，車子被拖走` },
  { key: 'paparazzi', name: '狗仔跟拍', eras: [3, 4], place: 'tower101', hours: [11, 21], roles: ['被跟拍的人'],
    begin: (n, w) => `${w}，狗仔一路跟拍走出來的${n[0]}`, end: (n, ok) => ok ? `${n[0]}躲進計程車甩掉狗仔` : `隔天週刊封面就是${n[0]}的照片` },
  { key: 'scam', name: '詐騙車手', eras: [4, 4], place: 'store', hours: [10, 20], roles: ['車手', '提醒的店員'],
    begin: (n, w) => `${w}的提款機前，車手${n[0]}一次領走好幾張卡的錢`, end: (n, ok) => ok ? `店員${n[1]}覺得不對勁報警，${n[0]}被當場逮捕` : `店員${n[1]}還來不及反應，${n[0]}領完錢就搭車離開，警方調監視器追查` },
  // [舊代碼備查 2026-12-02] scam 壞結局原本是「${n[0]}領完錢就搭車離開，警方調監視器追查」：沒寫到店員 n[1]
  { key: 'procession', name: '陣頭遶境擋路', eras: [0, 4], place: 'temple', hours: [9, 17], roles: ['陣頭頭家', '被擋路的人'],
    begin: (n, w) => `${w}的媽祖遶境，${n[0]}帶著陣頭敲鑼打鼓，把整條街堵住`, end: (n, ok) => ok ? `${n[1]}乾脆停下來看熱鬧，跟著拜了一拜` : `${n[1]}繞了三條街才回到家，嘴裡一直唸` },
];

// 生活事件（2026-12-02）：玩具城市的日常小事，不流血、結局頂多是糗。EVENT_TYPES 維持原本 10 種（既有測試鎖定），
// 新的事件放這張表，兩張表接起來就是 ALL_TYPES（StreetEvent.type 是它的索引）。
// 每件事 = 人物（附近的居民）× 地點（同類地點依雜湊挑）× 情境（季節、時段、天氣）× 結局（好壞各有幾種寫法），
// 所以同一種事件每次讀起來都不太一樣。followOnly 的只當後續事件。
export const LIFE_TYPES: EventType[] = [
  { key: 'lostdog', name: '走失的狗', eras: [0, 4], place: 'house', hours: [7, 19], roles: ['狗主人', '幫忙找的鄰居'], stage: 'search',
    begin: (n, w) => `${w}，${n[0]}家的小黃不見了，${n[1]}幫忙沿街喊`,
    end: (n, ok, v) => ok ? (v % 2 ? `小黃在夜市香腸攤前被找到，${n[0]}抱著牠一直謝${n[1]}` : `小黃自己搖著尾巴走回巷口，${n[0]}和${n[1]}笑成一團`) : `找到天黑都沒找到，${n[0]}在電線桿貼了尋狗啟事`,
    next: { key: 'dogback', when: 'bad', cast: [0, 1] } },
  { key: 'dogback', name: '小黃回家', eras: [0, 4], place: 'house', hours: [7, 12], roles: ['狗主人', '鄰居'], stage: 'gather', followOnly: true,
    begin: (n, w) => `${w}，失蹤一天的小黃自己回到${n[0]}家門口，${n[1]}第一個看到`,
    end: (n, ok, v) => ok || v % 2 ? `${n[0]}煮了一鍋肉燥飯請鄰居，小黃吃最多` : `${n[0]}幫小黃掛上寫著電話的名牌` },
  { key: 'banquet', name: '辦桌', eras: [0, 4], place: 'house', hours: [11, 20], roles: ['主人家', '總舖師'], stage: 'gather', prop: 'tables',
    begin: (n, w) => `${w}門口搭起棚子辦桌，${n[0]}請${n[1]}來掌廚`,
    end: (n, ok, v) => ok ? (v % 2 ? `${n[1]}的佛跳牆一上桌就被搶光，${n[0]}很有面子` : `吃到最後大家上台唱卡拉 OK，${n[0]}唱得最大聲`) : `${n[1]}炒到一半瓦斯沒了，${n[0]}跑了三家店才借到一桶` },
  { key: 'lottery', name: '對中彩券', eras: [0, 4], place: 'store', hours: [9, 21], roles: ['中獎的人'], stage: 'gather',
    begin: (n, w) => `${w}，${n[0]}對獎對到手發抖，旁邊的人都湊過來看`,
    end: (n, ok) => ok ? `${n[0]}真的中了兩千元，說好明天請客` : `${n[0]}再看一次，原來號碼看錯一位`,
    next: { key: 'treat', when: 'ok', cast: [0] } },
  { key: 'treat', name: '請客', eras: [0, 4], place: 'shop', hours: [12, 20], roles: ['請客的人'], stage: 'gather', followOnly: true,
    begin: (n, w) => `${w}，${n[0]}說到做到，請街坊吃剉冰`,
    end: (n, ok, v) => ok ? (v % 2 ? `剉冰攤老闆說這輩子沒一次賣這麼多，${n[0]}笑得合不攏嘴` : `${n[0]}被大家拱上去講兩句，結結巴巴講不出來`) : `來的人太多，${n[0]}的獎金全花光還倒貼` },
  { key: 'kite', name: '風箏卡電線', eras: [0, 3], place: 'school', hours: [15, 18], roles: ['放風箏的人', '拿竹竿的大人'], stage: 'gather',
    begin: (n, w) => `${w}旁，${n[0]}的風箏卡在電線上，${n[1]}找來長竹竿`,
    end: (n, ok) => ok ? `${n[1]}一挑就把風箏挑下來，${n[0]}又跑去放` : `竹竿太短，${n[0]}的風箏在電線上掛了一整季` },
  { key: 'busker', name: '街頭藝人', eras: [1, 4], place: 'plaza', hours: [14, 21], roles: ['街頭藝人'], stage: 'show',
    begin: (n, w) => `${w}，${n[0]}拿出吉他自彈自唱`,
    end: (n, ok, v) => ok ? (v % 2 ? `圍觀的人越來越多，${n[0]}的琴盒裡滿滿是銅板` : `有人點歌點到${n[0]}不會唱，全場一起合唱`) : `唱到一半下起大雨，${n[0]}抱著吉他躲進騎樓` },
  { key: 'tourist', name: '迷路的觀光客', eras: [3, 4], place: 'temple', hours: [10, 21], roles: ['熱心的居民'], stage: 'gather',
    begin: (n, w) => `${w}，一群觀光客拿著地圖迷了路，${n[0]}上前比手畫腳`,
    end: (n, ok) => ok ? `${n[0]}乾脆帶他們走到捷運站，還被拉去合照` : `${n[0]}越講越複雜，觀光客最後自己開導航走了` },
  { key: 'catroof', name: '貓爬上屋頂', eras: [0, 4], place: 'house', hours: [8, 18], roles: ['貓主人', '爬梯子的鄰居'], stage: 'gather',
    begin: (n, w) => `${w}，${n[0]}家的貓爬上屋頂下不來，${n[1]}扛著梯子來救`,
    end: (n, ok) => ok ? `${n[1]}才爬到一半，貓就自己跳下來了` : `貓被救下來後抓了${n[1]}一把，又跑回屋頂` },
  { key: 'bigcatch', name: '漁獲大豐收', eras: [0, 4], place: 'harbor', hours: [5, 10], roles: ['漁夫', '魚販'], stage: 'gather',
    begin: (n, w) => `${w}，${n[0]}的漁船滿載回港，${n[1]}在港邊等著喊價`,
    end: (n, ok) => ok ? `一簍簍的魚當場賣光，${n[0]}晚上請全村喝酒` : `魚太多價錢喊不上去，${n[1]}撿了個大便宜` },
  { key: 'wedding', name: '迎娶', eras: [0, 4], place: 'house', hours: [8, 12], roles: ['新郎', '媒人'], stage: 'parade',
    begin: (n, w) => `${w}，${n[0]}迎娶新娘，${n[1]}走在前面帶路，鞭炮放了一整條街`,
    end: (n, ok) => ok ? `新娘進門踩破瓦片，${n[1]}說這是好兆頭` : `隊伍塞在路口，${n[0]}急得滿頭大汗，晚了一個時辰才到` },
  { key: 'chess', name: '廟口下棋', eras: [0, 4], place: 'temple', hours: [8, 16], roles: ['下棋的阿伯', '對手'], stage: 'gather',
    begin: (n, w) => `${w}廟口，${n[0]}和${n[1]}的象棋殘局下了一個早上，圍了一圈人`,
    end: (n, ok) => ok ? `${n[0]}最後一步將軍，圍觀的人拍手叫好` : `兩人為了悔棋吵起來，隔天又坐在一起下` },
  { key: 'hero', name: '里長表揚', eras: [0, 4], place: 'shop', hours: [9, 17], roles: ['見義勇為的人'], stage: 'gather', followOnly: true,
    begin: (n, w) => `${w}，里長拿著錦旗來表揚昨天撲倒搶匪的${n[0]}`,
    end: (n, ok, v) => ok || v % 2 ? `${n[0]}不好意思地說，換作是誰都會這樣做` : `${n[0]}被記者圍著問了一下午` },
  { key: 'mediate', name: '調解', eras: [0, 4], place: 'shop', hours: [9, 17], roles: ['駕駛', '另一位駕駛'], stage: 'gather', followOnly: true,
    begin: (n, w) => `${w}，${n[0]}和${n[1]}為了昨天的擦撞，坐下來泡茶談賠償`,
    end: (n, ok) => ok ? `${n[0]}和${n[1]}各退一步，握手和解` : `${n[0]}和${n[1]}談不攏，約好下週再談` },
  { key: 'wallet', name: '錢包找回來了', eras: [0, 4], place: 'shop', hours: [9, 17], roles: ['掉錢包的人'], stage: 'gather', followOnly: true,
    begin: (n, w) => `${w}，有人把${n[0]}被扒的錢包送回派出所，證件都還在`,
    end: (n, ok) => ok ? `${n[0]}特地買了一盒鳳梨酥送去派出所` : `錢包裡的錢少了一半，${n[0]}說證件回來就好` },
];
export const ALL_TYPES: EventType[] = [...EVENT_TYPES, ...LIFE_TYPES];
const typeIndex = (key: string): number => ALL_TYPES.findIndex(t => t.key === key);

// 冷卻：同一種事件 COOL_TYPE 天內不重複（今天、昨天出現過的不排）；同一棟建築 COOL_SITE 天內不再出事（夜市、廟這類固定地點不受限）。
// 戰後年代可排的種類約 13 種、每天 4–5 件，冷卻 3 天會不夠挑，所以定 2 天。
const COOL_TYPE = 2, COOL_SITE = 4;

// placeOf：事件地點類型 → 一棟建築（依當天的雜湊挑）。101 完工前、山上沒有房子時退回一般店家。
// [舊代碼備查 2026-12-02] 原本只有夜市、廟、101 與一般店家（山上限草山），而且只看一個雜湊：
//   同一棟店可能連續幾天都出事。現在多了住家、學校、漁港、廣場，並避開 COOL_SITE 天內出過事、已經倒塌的建築。
// recent 是近幾天出過事的建築（由 eventsDay 傳入）。
function placeOf(st: Static, w: World, place: Place, h: number, recent: Set<number> = new Set()): number {
  const sites = st.town.sites, L = st.landmarks, year = yearOf(w.tick);
  if (place === 'market' || place === 'temple') return L.temple;
  const open101 = year >= LANDMARKS.find(l => l.key === 'tower101')!.open;
  if (place === 'tower101' && open101) return L.tower101;
  if (place === 'plaza') return open101 ? L.tower101 : L.temple;
  // firstFresh：依雜湊起點往後找第一棟最近沒出過事的；全都出過事回傳 −1
  const firstFresh = (ids: number[]) => { for (let k = 0; k < ids.length; k++) { const i = ids[(h + k * 7919) % ids.length]; if (!recent.has(i)) return i; } return -1; };
  if (place === 'school') {
    // [舊代碼備查 2026-12-02] 原本 if (ok.length) return ok[h % ok.length];：學校不看冷卻，同一所學校可能連兩天出事
    const ok = st.schools.filter(i => i >= 0 && w.ruin[i] !== 2);
    const i = firstFresh(ok);
    if (i >= 0) return i;
  }
  const use = place === 'house' ? Use.House : Use.Shop;
  // area：這一區開局就有、沒倒的建築（山上限草山、漁港限漁村）
  const area = sites.map((s, i) => [s, i] as const).filter(([s, i]) => w.style[i] >= 0 && s.era0 === 0 && w.ruin[i] !== 2
    && (place !== 'mountain' || DISTRICTS[s.district].key === 'caoshan') && (place !== 'harbor' || DISTRICTS[s.district].key === 'village'));
  const pool = area.filter(([s]) => s.use === use).map(([, i]) => i);
  if (!pool.length) return L.qingtiangang;
  // 先找同用途的；都在冷卻中就退到同一區的住家或店家（V2.4 模型台的漁村、草山各只有 1 間店，
  // 「漁獲豐收」會隔 3 天又落在同一間，違反 COOL_SITE）
  // [舊代碼備查 2026-12-02] 原本同用途都出過事就直接 return pool[h % pool.length][1]（用起點那棟）
  const i = firstFresh(pool);
  if (i >= 0) return i;
  const j = firstFresh(area.filter(([s]) => s.use === Use.House || s.use === Use.Shop).map(([, k]) => k));
  return j >= 0 ? j : pool[h % pool.length];
}

// mood：開頭那筆的情境（季節 × 時段 × 天氣），一半的事件會加上，例如「雷陣雨剛停的傍晚，」。
function mood(tick: number, h: number): string {
  if (h % 2) return '';
  const doy = Math.floor((tick % (TICKS_PER_DAY * DAYS_PER_YEAR)) / TICKS_PER_DAY), season = (doy / 6) | 0;
  const hour = Math.floor((tick % TICKS_PER_DAY) / H);
  const part = hour < 9 ? '早上' : hour < 12 ? '上午' : hour < 14 ? '中午' : hour < 17 ? '午後' : hour < 19 ? '傍晚' : '晚上';
  const weather = [['春雨綿綿的', '杜鵑花開的', '起了霧的'], ['悶熱的', '雷陣雨剛停的', '蟬聲很吵的'], ['涼風習習的', '中秋前夕的', '颱風剛走的'], ['冷氣團來襲的', '年關將近的', '細雨綿綿的']][season];
  return `${weather[(h >> 3) % 3]}${part}，`;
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
// after 只有後續事件的開頭才給（指回前情）；沒有就不寫進物件，存檔不變大。
export function addChronicle(w: World, kind: string, text: string, cause: number, people: number[], site: number, after?: number): number {
  const id = w.nextCid++;
  w.chronicle.push(after === undefined ? { id, tick: w.tick, kind, text, cause, people, site } : { id, tick: w.tick, kind, text, cause, people, site, after });
  if (w.chronicle.length > 400) w.chronicle.splice(0, w.chronicle.length - 400);   // 年表只留最近 400 筆（存檔不會無限長大）
  return id;
}

// eventsDay：每天開頭排今天的街頭事件：4–5 件，種類從這個年代可用的清單依雜湊挑，時間落在各自的時段內。
// [舊代碼備查 2026-12-02] 原本每天 4–5 件、直接用雜湊從 10 種裡挑：同一種事件可能連三天出現、同一天出現兩次。
//   現在從原本 10 種加生活事件一起挑，COOL_TYPE 天內出現過的種類跳過；全部都在冷卻時挑最久沒出現的。
// w.evLog 每筆是 [第幾天, 種類, 建築]，只留冷卻期內的紀錄（存檔裡最多十幾筆）。
export function eventsDay(st: Static, w: World): void {
  const day = (w.tick / TICKS_PER_DAY) | 0, era = eraOfYear(yearOf(w.tick));
  w.evLog = w.evLog.filter(r => r[0] > day - Math.max(COOL_TYPE, COOL_SITE));
  const types = ALL_TYPES.map((t, i) => [t, i] as const).filter(([t]) => !t.followOnly && era >= t.eras[0] && era <= t.eras[1]);
  // lastDay：這種事件最近一次是哪天（沒紀錄 = 很久以前）
  const lastDay = (ti: number) => w.evLog.reduce((m, r) => r[1] === ti ? Math.max(m, r[0]) : m, -999);
  const n = 4 + hash2(day, 0, 201) % 2;
  const base = w.tick - w.tick % TICKS_PER_DAY;   // 當天 0 點（開局是清晨 5 點，也要從 0 點算）
  for (let k = 0; k < n; k++) {
    const fresh = types.filter(([, i]) => lastDay(i) <= day - COOL_TYPE);
    const pool = fresh.length ? fresh : types.slice().sort((a, b) => lastDay(a[1]) - lastDay(b[1]) || a[1] - b[1]).slice(0, 1);
    const [t, ti] = pool[hash2(day, k, 202) % pool.length];
    const [h0, h1] = t.hours;
    const hour = h0 + hash2(day, k, 203) % Math.max(1, h1 - h0 - 2);
    const start = base + hour * H + hash2(day, k, 204) % H;
    const rec: [number, number, number] = [day, ti, -1];
    w.evLog.push(rec);   // 開局當天沒排上的也算用過，避免下一個 k 又挑到同一種
    if (start <= w.tick) continue;   // 開局當天已經過去的時段就不排
    const recent = new Set(w.evLog.filter(r => r[0] > day - COOL_SITE).map(r => r[2]));
    rec[2] = placeOf(st, w, t.place, hash2(day, k, 205), recent);
    w.plans.push({ start, type: ti, site: rec[2] });
  }
  w.plans.sort((a, b) => a.start - b.start || a.type - b.type);
}

// ===== 事件連動（S5，SPEC V2.4 第 8.5 節）=====
// 比喻：街上有人吵架，附近的人會停下來看一眼；愛湊熱鬧的人走過去圍觀，膽小的人躲回屋裡；吵完了大家散開。
// 性格由編號雜湊決定（不耗亂數流，確定性不變）：四成好奇、三成五普通、兩成五膽小。
export const Temper = { Curious: 0, Normal: 1, Timid: 2 } as const;
export function temperOf(id: number): number {
  const h = hash2(id, 0, 301) % 100;
  return h < 40 ? Temper.Curious : h < 75 ? Temper.Normal : Temper.Timid;
}
const NEAR_M = 15, FAR_M = 40;   // 15 公尺內一定轉頭看；40 公尺內才有反應
export const WATCH_MAX = 12;     // 每件事最多幾位真正的居民圍觀（不夠的由畫面用臨時演員補）

// react：一位居民對一個現場（事件或倒塌的房子）的反應。key 是事件或地震的編號，同一件事只反應一次。
//   好奇：還有名額就走過去圍觀到 until（之後 0–4 個 tick 內陸續散開，約 10 遊戲分鐘）；名額滿了就轉頭看。
//   普通：轉頭看一個 tick（2 遊戲分鐘），走路中的人這段時間停下腳步。
//   膽小：15 公尺內也會轉頭看；更遠就避開：在戶外做事、逛街的人回屋裡待半小時（走路中的人照常走，繞路留待之後）。
// 回傳 'watch' | 'look' | 'avoid' | ''（測試用）。
export function react(w: World, p: World['people'][number], key: number, site: number, distM: number, watchers: number, until: number): string {
  p.seen = key;
  const tp = temperOf(p.id);
  if (tp === Temper.Curious && watchers < WATCH_MAX) {
    go(p, site, Act.Watch, until + hash2(p.id, key, 302) % 5);
    return 'watch';
  }
  if (tp !== Temper.Timid || distM <= NEAR_M) {
    p.look = site; p.lookUntil = w.tick + 1;
    return 'look';
  }
  if (p.ri < 0 && (p.act === Act.Leisure || p.act === Act.Chore || p.act === Act.Work)) {
    // 在店裡上班的人躲回店裡（同一棟，室內）；逛街、做家事的人回家
    go(p, p.act === Act.Work ? p.at : p.home, Act.Idle, w.tick + H / 2);
    return 'avoid';
  }
  return '';
}

// reactLog：測試用的觀察點（誰對哪件事有什麼反應）；遊戲裡不設，不影響模擬。
export const reactLog: { fn?: (p: number, e: number, how: string) => void } = {};

// reactTick：每個 tick 讓進行中的街頭事件附近 40 公尺內、醒著、還沒反應過的居民反應一次。
// 事件主角、睡著、受傷、避難、已經在圍觀的人不算。cost：進行中的事件 × 600 人，平常只有 0–2 件，很便宜。
// 效能（2026-12-02 量到模擬慢了 57%，T3 的 101 測試跑超過 60 秒）：先用方框排除太遠的人、用距離平方比較，
//   圍觀人數等到真的有人要走過去才數。
// [舊代碼備查 2026-12-02] 第一版每個事件每 tick 先數一遍圍觀人數，再對每個人開根號算距離：
//   let watchers = 0; for (const p of w.people) if (...) watchers++;
//   for (const p of w.people) { ...; const distM = Math.sqrt(dx * dx + dy * dy) / FP * 4; if (distM > FAR_M) continue; ... }
export function reactTick(st: Static, w: World, log = reactLog.fn): void {
  const R = FAR_M / 4 * FP, R2 = R * R;   // 40 公尺換成定點座標
  for (const e of w.street) {
    if (w.tick < e.start || w.tick >= e.end) continue;
    const c = siteCenter(st.town.sites[e.site]), cx = (c % MAP_W) * FP + FP / 2, cy = ((c / MAP_W) | 0) * FP + FP / 2;
    let watchers = -1;   // −1 表示還沒數
    for (const p of w.people) {
      const dx = p.x - cx, dy = p.y - cy;
      if (dx > R || dx < -R || dy > R || dy < -R) continue;
      const d2 = dx * dx + dy * dy;
      if (d2 > R2) continue;
      if (p.seen === e.id || p.evt >= 0 || p.act === Act.Sleep || p.act === Act.Hurt || p.act === Act.Flee || p.act === Act.Watch) continue;
      if (watchers < 0) { watchers = 0; for (const q of w.people) if (q.act === Act.Watch && q.at === e.site) watchers++; }
      const how = react(w, p, e.id, e.site, Math.sqrt(d2) / FP * 4, watchers, e.end);
      if (how === 'watch') watchers++;
      log?.(p.id, e.id, how);
    }
  }
}

// eventsTick：每個 tick 檢查有沒有事件要開始或收尾（只看清單頭尾，平常幾乎不花時間）；S5 起也讓附近的人反應。
export function eventsTick(st: Static, w: World): void {
  while (w.plans.length && w.plans[0].start <= w.tick) startEvent(st, w, w.plans.shift()!);
  // 每 2 個 tick（4 遊戲分鐘）檢查一次附近的人就夠：走進 40 公尺內的人最晚 4 分鐘內反應（CPU 剖析：每 tick 檢查占模擬 12%）
  if (w.tick % 2 === 0) reactTick(st, w);
  for (const e of w.street) if (e.end === w.tick) endEvent(w, e);
  if (w.street.length && w.street[0].end < w.tick - TICKS_PER_DAY) { w.street.shift(); w.streetVer++; }   // 結束一天以上的就清掉
}

// startEvent：從離地點最近、醒著、不是小孩、沒在別的事件裡的居民挑主角，叫他們過去，寫開頭那筆年表。
function startEvent(st: Static, w: World, plan: Plan): void {
  const t = ALL_TYPES[plan.type];
  if (w.ruin[plan.site] === 2) return;   // 排好之後房子被地震震倒了：這件事不發生
  const c = siteCenter(st.town.sites[plan.site]), cx = (c % MAP_W) * FP, cy = ((c / MAP_W) | 0) * FP;
  type P = World['people'][number];
  // T6：受傷、避難中的人不會被叫去演街頭事件
  // [舊代碼備查 2026-12-02] 原本：w.people.filter(p => p.act !== Act.Sleep && p.role !== Role.Child && p.evt < 0)
  const free = (p: P) => p.act !== Act.Sleep && p.act !== Act.Hurt && p.act !== Act.Flee && p.hurt === 0 && p.role !== Role.Child && p.evt < 0;
  const d2 = (p: P) => (p.x - cx) * (p.x - cx) + (p.y - cy) * (p.y - cy);
  // 後續事件先找原班人馬（醒著、沒在忙、離現場 100 格內，才走得到），其他角色再從附近的人補
  const cast = (plan.cast ?? []).map(id => w.people[id]).filter(p => p && free(p) && d2(p) < (100 * FP) ** 2);
  const others = w.people.filter(p => free(p) && !cast.includes(p))
    .map(p => [d2(p), p] as const)
    .sort((a, b) => a[0] - b[0] || a[1].id - b[1].id).slice(0, t.roles.length - cast.length).map(a => a[1]);
  const cand = [...cast, ...others];
  if (!cand.length) return;   // 深夜大家都睡了：這件事沒發生
  const dur = 2 * H + hash2(plan.start, plan.type, 206) % H;   // 2–3 遊戲小時
  const ok = hash2(plan.start, plan.type, 207) % 100 < 60;     // 六成是好結局
  const names = cand.map(p => p.name);
  while (names.length < t.roles.length) names.push('路人');
  // 情境只加在沒有自帶時段的句子（「深夜的山路上」再加「悶熱的晚上」會重複）
  const text = t.begin(names, placeName(st, plan.site));
  const md = text.includes('深夜') ? '' : mood(w.tick, hash2(plan.start, plan.type, 208));
  const chron = addChronicle(w, t.key, `${timeText(w.tick)}，${md}${text}`, -1, cand.map(p => p.id), plan.site, plan.after);
  const id = chron;   // 事件編號直接用開頭那筆年表的編號（一定不重複）
  w.street.push({ id, type: plan.type, site: plan.site, start: w.tick, end: w.tick + dur, roles: cand.map(p => p.id), ok, chron });
  for (const p of cand) { p.evt = id; go(p, plan.site, Act.Event, w.tick + dur); }
  w.streetVer++;
}

// endEvent：收尾，寫一筆指回開頭的年表（因果），放主角回去過日子。
function endEvent(w: World, e: StreetEvent): void {
  const t = ALL_TYPES[e.type];
  const ps = e.roles.map(id => w.people[id]);
  const names = ps.map(p => p.name);
  while (names.length < t.roles.length) names.push('路人');
  const endId = addChronicle(w, t.key + ':end', t.end(names, e.ok, hash2(e.start, e.type, 209)), e.chron, e.roles, e.site);
  for (const p of ps) if (p.evt === e.id) { p.evt = -1; p.until = w.tick; }
  w.streetVer++;
  // 後續事件：結局符合時，隔天在同一地點接著發生（年表的「← 前情」指回這筆收尾）
  if (t.next && (t.next.when === 'ok') === e.ok) {
    const cast = t.next.cast.map(i => e.roles[i]).filter(id => id !== undefined);
    const ni = typeIndex(t.next.key);
    if (cast.length && ni >= 0) {
      const nt = ALL_TYPES[ni];
      const base = w.tick - w.tick % TICKS_PER_DAY + TICKS_PER_DAY;   // 隔天 0 點
      const start = base + nt.hours[0] * H + hash2(e.start, ni, 210) % (Math.max(1, nt.hours[1] - nt.hours[0] - 3) * H);
      w.plans.push({ start, type: ni, site: e.site, after: endId, cast });
      w.plans.sort((a, b) => a.start - b.start || a.type - b.type);
    }
  }
}
