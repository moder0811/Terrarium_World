// 模擬核心共用的常數與資料型別。
// 規則：模擬裡的數值一律是整數（毫米、tick、定點座標），不用 Math.sin 這類跨瀏覽器可能有誤差的浮點函式，
// 這樣同一個種子、同一串指令在任何機器上都會算出一模一樣的世界（確定性，determinism）。

export const RULES_VERSION = 9; // 9：季節生長、溫室減輕寒害、穀倉損耗；8：換時代改建民房、公共建築、道路鋪面；7：人口上限 402、蓋新房與分家；6：生老病死、介入、事件卡、結局；5：時代、科技、工作場所；4：砍柴、打水、排水溝； // 3：地圖 96×96、約 200 人；2：tick 改成 2 分鐘。舊存檔不相容

export const GRID = 96;               // 地圖是 96×96 格，每格 0.5 個世界單位（玻璃球大小不變，格子變細）
export const CELLS = GRID * GRID;
export const RADIUS = 46;             // 玻璃球內的圓形地面半徑（格）
export const CELL_SIZE = 0.5;         // 一格的邊長（世界單位，畫面換算用）
// [舊代碼備查 2026-12-01] 原本 GRID = 48、RADIUS = 23（一格 1 單位）。第 3 階段要容納約 200 人，
// 需要約 4 倍的田地與更細的水流邊界，改成同樣大小的玻璃球切成 96×96。
// export const GRID = 48; export const RADIUS = 23;

export const MINUTES_PER_TICK = 2;    // 1 tick = 遊戲內 2 分鐘（1× 時一天約 10 分鐘，步行看起來自然、遊戲內一趟路也合理）
export const TICKS_PER_HOUR = 60 / MINUTES_PER_TICK;   // 30
export const TICKS_PER_DAY = TICKS_PER_HOUR * 24;      // 720
// 「慢節奏」的規則（水流、需求變化）每 10 遊戲分鐘算一次，和 tick 長度脫鉤；改 tick 長度時這些數值不用重調
export const SLOW_STEP = 10 / MINUTES_PER_TICK;       // 5 個 tick
export const FLOW_STEP = 2;                           // 地表水流每幾個 tick 算一次（和格子大小有關）
// [舊代碼備查 2026-12-01] 原本 1 tick = 10 分鐘（TICKS_PER_HOUR = 6、TICKS_PER_DAY = 144）。
// 為了讓 1× 步行看起來自然，每 tick 只能走 0.8 格，換算成遊戲時間扛一趟麥子要 6 小時；改成 2 分鐘後約 1 小時。
// export const TICKS_PER_HOUR = 6;
// export const TICKS_PER_DAY = 144;
export const DAYS_PER_SEASON = 6;
export const DAYS_PER_YEAR = 24;      // 一年壓縮成 4 季 × 6 天
export const TICKS_PER_YEAR = TICKS_PER_DAY * DAYS_PER_YEAR;

export const FP = 256;                // 定點數比例：位置 256 = 1 格
export const START_TICK = 5 * 60 / MINUTES_PER_TICK;  // 新世界從清晨 5 點開始

// 地格種類（用 as const 物件代替 enum，Node 可以直接執行 TypeScript）
export const Kind = { Wall: 0, Ground: 1, Field: 2, Building: 3, Plaza: 4, Pond: 5, Tree: 6, Ditch: 7 } as const;

// 作物狀態：-1 空地、-2 爛掉、0..999 生長中、1000 成熟
export const CROP_EMPTY = -1;
export const CROP_DEAD = -2;
export const CROP_RIPE = 1000;

// 田區：0 河灣田（低地）、1 坡上田（高地）
export const AREA_NAMES = ['河灣田', '坡上田'] as const;

// 居民行動
export const Act = {
  Idle: 0, Sleep: 1, Eat: 2, Harvest: 3, Sow: 4, Deliver: 5, Chat: 6, Flee: 7, Wander: 8,
  Chop: 9, Fetch: 10, Dig: 11, Haul: 12, Tend: 13,   // 砍柴、打水、挖排水溝、把柴或水送到目的地、照顧田（除草澆水）
  Work: 14, Build: 15,                                 // 在工作場所上班（研究）、蓋新建築
  Defend: 16, Shelter: 17,                             // 外敵來襲時出去守衛、躲在家裡
} as const;
export type ActId = (typeof Act)[keyof typeof Act];

export interface Rng { s: number }

export interface Resident {
  id: number;
  name: string;
  age: number;
  home: number;           // 住的房子編號
  x: number; y: number;   // 定點座標（格 × 256）
  hunger: number;         // 0..1000，越高越餓
  energy: number;         // 0..1000，越低越累
  social: number;         // 0..1000，越高越想找人說話
  act: ActId;
  moving: boolean;        // true：還在路上；false：已到達、正在做事
  path: number[];         // 要走的格子序列
  pathIdx: number;
  target: number;         // 目的地格子
  doLeft: number;         // 還要做幾個 tick
  jobId: number;          // 正在做的工作單，-1 表示沒有
  carry: number;          // 手上扛著幾份作物（只記糧食，物流帳用）
  load: number;           // 手上的柴或水（和糧食分開記）
  loadKind: number;       // 0 沒有、1 柴、2 水
  loadTo: number;         // 水要送去哪一戶（房子編號），-1 表示不適用
  lookUntil: number;      // 抬頭看玻璃外到第幾個 tick
  fleeRetry: number;      // 找不到乾地時，到這個 tick 之前不再重找（避免每 tick 都搜一次）
  lastCell: number;
  alive: boolean;         // 過世的人留著位置（之後出生的小孩會用掉這個位置），畫面上不畫
  workplace: number;      // 上班的建築編號（world.buildings 的索引），-1 表示務農
  skill: number;          // 累積上班幾小時（進入新時代時，經驗最多的人記為發明人）
}

export interface Job {
  id: number;
  kind: 'harvest' | 'sow' | 'chop' | 'fetch' | 'dig' | 'tend' | 'build' | 'house' | 'renovate' | 'public';
  cell: number;
  house: number;          // 打水單、改建單：哪一戶；施工單：哪一棟建築；蓋房單：哪一塊建地（world.lots）；公共建築單：world.publics 的索引；其他是 -1
  assignee: number;       // 領走的居民編號，-1 表示還沒人領
}

export interface House {
  cell: number; door: number;
  water: number;          // 水缸裡的水（份）
  style: number;          // 目前蓋成哪個時代的樣式（第 6-2 段：換時代後依序拆掉重蓋）
  variant: number;        // 同一個時代裡的第幾種民房（每時代 3–4 種，依格子雜湊決定）
  renov: number;          // 改建進度（工時），-1 表示沒有在改建
}

// 公共建築（2×2，第 6-2 段）：人口與時代到了才動工，蓋好後有小小的效果（見 city.ts 的 PUBLICS 表）。
export interface Public { type: number; cell: number; door: number; started: boolean; progress: number; built: boolean }

// 民房建地（2×2）。開局就預留好（不能走、不長樹），人口快住滿時才依序動工；蓋好後變成一間 House。
export interface Lot {
  cell: number; door: number;
  started: boolean;       // 已經打地基（施工單只發給動工中的建地）
  progress: number;       // 已完成的工時
  house: number;          // 蓋好後在 world.houses 的索引，-1 表示還沒蓋好
}

// 工作場所（2×2）。地基在開局就預留好（不能走），到了對應的時代才動工。
export interface Building { type: number; cell: number; door: number; progress: number; built: boolean }

export interface ChronicleEvent {
  id: number;
  tick: number;
  kind: string;
  text: string;
  cause: number;          // 造成這件事的上一個事件編號，-1 表示沒有
  area: number;           // 相關田區，-1 表示不限
}

export type Command =
  | { tick: number; type: 'storm'; mmPerHour: number; hours: number }
  | { tick: number; type: 'shake' }
  | { tick: number; type: 'temp'; value: number }            // 恆溫旋鈕：-10..+10°C
  | { tick: number; type: 'drain' }                          // 抽水：抽乾地面積水
  | { tick: number; type: 'drop'; food: number; wood: number } // 投下資源
  | { tick: number; type: 'spark' }                          // 靈感火花：研究點加一大筆
  | { tick: number; type: 'purify' }                         // 淨化空氣
  | { tick: number; type: 'invade'; kind: 'enemy' | 'alien' }; // 劇情事件卡

export interface Ending { kind: 'escape' | 'war' | 'collapse' | 'extinct' | 'occupied' | 'destroyed' | 'contact'; tick: number; text: string; event: number }

// 外敵來襲的進行狀態
export interface Invasion {
  kind: 'enemy' | 'alien'; start: number; until: number;
  strength: number;       // 對方兵力（外星人和平來訪時為 0）
  defense: number;        // 守衛累積的防守力
  point: number;          // 守衛集合點
  event: number;          // 來襲事件編號
  guards: number; refused: number; fallen: number; // 出來守衛、躲在家裡、戰死的人數
}

export interface AreaState {
  flooding: boolean;
  floodEvent: number;     // 這次積水的事件編號
  deadThisFlood: number;  // 這次積水爛掉幾塊田
  lostThisFlood: number;  // 這次少收幾份
}

export interface Stats {
  harvested: number;      // 從田裡收下來的總份數
  delivered: number;      // 送進穀倉的總份數
  eaten: number;
  lost: number[];         // 各田區因泡水損失的份數
  dayDelivered: number;
  dayEaten: number;
  woodCut: number;        // 砍下的柴（份）
  woodUsed: number;       // 燒掉的柴
  waterFetched: number;   // 挑回家的水
  ditches: number;        // 挖好的排水溝格數
  techTotal: number;      // 累計研究點
  deaths: number; births: number;
  foodDropped: number; woodDropped: number; // 玩家投下的資源（物流帳要算進去）
  spoiled: number;        // 穀倉放太久壞掉的糧食（第 6-4 段；物流帳：穀倉 = 初始 + 投下 + 入倉 − 吃掉 − 壞掉）
  paved: number;          // 目前鋪到哪一級路面（0 泥土、1 碎石、2 石板、3 柏油；年表只在升級時記一筆）
}

export interface World {
  version: number;
  seed: number;
  tick: number;
  rngWorld: Rng;
  rngAi: Rng;
  h: Int32Array;          // 地面高度（mm）
  w: Int32Array;          // 地表積水（mm）
  m: Int32Array;          // 土壤含水（mm，上限 100）
  kind: Uint8Array;
  area: Int8Array;        // 田區編號，-1 表示不是田
  crop: Int32Array;
  flood: Int32Array;      // 這塊田連續泡水幾小時
  foot: Int32Array;       // 踩踏量，用來畫出自然形成的小路
  houses: House[];        // 已經蓋好的民房（開局 34 間，之後蓋好的接在後面，索引不會變）
  lots: Lot[];            // 預留的民房建地（第 6 階段：人口成長時城市往外擴建）
  publics: Public[];      // 公共建築（學校、市集、診所）
  paved: Uint8Array;      // 道路鋪面：0 泥土、1 碎石、2 石板、3 柏油（走的人多的地方，跟著時代鋪）
  granary: { cell: number; door: number; food: number };
  plaza: number;
  residents: Resident[];
  jobs: Job[];
  nextJobId: number;
  storm: { until: number; mmPerHour: number; total: number; event: number };
  areas: AreaState[];
  stats: Stats;
  events: ChronicleEvent[];
  nextEventId: number;
  lastStormEvent: number;
  lastLossEvent: number;
  fleeLogged: number;     // 這場暴雨是否已記過「有人逃難」（存的是暴雨事件編號）
  pending: Command[];     // 還沒執行的玩家指令
  cmdLog: Command[];      // 已執行過的指令（重播用）
  initialFood: number;
  wood: number;           // 柴堆裡的柴
  initialWood: number;
  tree: Int32Array;       // 每格樹木的可砍量 0..100，-1 表示不是樹
  tended: Int32Array;     // 田照顧過的效果持續到第幾個 tick（之前生長較快）
  well: { cell: number; door: number };
  woodpile: { cell: number; door: number };
  ditchPlan: number[];    // 預定要挖排水溝的格子（低地田埂，從池塘那頭往東）
  woodOut: boolean;       // 目前是否處於柴火用完的狀態（避免重複記事件）
  era: number;            // 目前的時代（ERAS 的索引）
  tech: number;           // 這個時代累積的研究點
  eraTicks: number[];     // 進入每個時代的 tick（第 0 個是開局）
  eraEvent: number;       // 最近一次進入新時代的事件編號（施工事件的原因）
  inventors: number[];    // 每次進入新時代的發明人編號（第 5 階段立雕像用）
  buildings: Building[];
  pollution: number;      // 汙染 0..1000（到 1000 是環境崩潰）
  temp: number;           // 恆溫旋鈕的偏移（°C）
  tension: number;        // 緊張度 0..1000（工業時代以後到 1000 是戰火自毀）
  invasion: Invasion | null;
  ending: Ending | null;  // 有值表示這局結束了，時間停止
  deathsToday: string[];  // 今天的死因（每日結算用）
  lastFamineEvent: number;
  smogEvent: number;
  greenhouseEvent: number; // 第一次搭溫室的事件編號（第 6-4 段），-1 表示還沒有
}
