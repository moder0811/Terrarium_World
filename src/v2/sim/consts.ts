// V2「平行台北」模擬核心的常數。時間制度沿用 V1（1 tick = 2 遊戲分鐘、一天 720 tick、一年 24 天），
// 直接從 V1 匯入，避免兩邊各寫一份、改一邊忘了另一邊。
// 確定性規則同 V1：模擬裡只用整數與 + − × ÷ 開根號（IEEE 754 保證這幾個運算每台機器結果相同），不用 Math.sin、Math.exp。
export { DAYS_PER_YEAR, MINUTES_PER_TICK, TICKS_PER_DAY, TICKS_PER_HOUR, TICKS_PER_YEAR } from '../../sim/types.ts';
import { TICKS_PER_HOUR } from '../../sim/types.ts';

// [舊代碼備查 2026-12-02] 原本是 10：V2 平行台北（地圖 256×384、路網、600 人）。V1 存檔（9 以前）不相容
// [舊代碼備查 2026-12-02] 原本是 12；V2.4 模型台地圖（128 × 128、建築與居民分布全換），12 的存檔不相容
// [舊代碼備查 2026-12-02] 13 是 S3 模型台地圖；S4 居民多了 outDay 欄位、工作改成生活圈優先，13 的存檔不相容
// [舊代碼備查 2026-12-02] 14 是 S4；S5 居民多了 seen、look、lookUntil 欄位，14 的存檔不相容
export const RULES_VERSION = 16;   // 16：山縮小一半、山腳小牧場（地形與地標變了）；15：S5 事件連動；14：S4 生活圈與作息；13：V2.4 模型台地圖；12：居民集中士林、生活事件與冷卻、後續事件（世界多了 evLog），11 的存檔不相容；11：T6 地震（世界多了損毀、地震紀錄，居民多了受傷階段），10 的存檔不相容

// ===== 地圖尺寸（SPEC 第 3.2 節）=====
// [舊代碼備查 2026-12-01] 原本 MAP_W = 512、MAP_H = 768（約 2 × 3 公里）。SPEC V2.2 改成微縮世界，地圖縮到約 36%，
// 地標、海岸、火山靠得更近，像擺滿重點的模型台；448 而不是 480 是為了讓 64 格的分塊切得整齊。
// [舊代碼備查 2026-12-01] V2.2 是 320 × 448；SPEC V2.3 再縮成原本 512 × 768 的 1/4，更像微型世界。
// [舊代碼備查 2026-12-02] V2.3 是 MAP_W = 256、MAP_H = 384（約 1 × 1.5 公里，分塊 4 × 6）。SPEC V2.4 改成一個畫面看得完的模型台：
//   128 × 128（約 512 公尺見方），面積約原本的 1/6；地理不照比例，像觀光導覽圖。
export const MAP_W = 128;          // 東西向格數（x 由西往東）
export const MAP_H = 128;          // 南北向格數（y 由北往南：y = 0 是最北的海，y = 127 是最南的台大與中正紀念堂）
export const CELLS = MAP_W * MAP_H;
export const CELL_M = 4;           // 一格 = 遊戲尺度 4 公尺
export const CHUNK = 64;           // 畫面分塊：64×64 格一塊
export const CHUNKS_X = MAP_W / CHUNK;   // 2
export const CHUNKS_Y = MAP_H / CHUNK;   // 2

export const FP = 256;             // 定點座標：256 = 1 格（沿用 V1）

// ===== 時間 =====
export const START_YEAR = 1945;
export const START_TICK = 5 * TICKS_PER_HOUR;   // 新世界從第一天清晨 5 點開始

// ===== 居民 =====
export const POP = 600;            // 有名有姓、完整模擬的居民數（SPEC 第 7 節）
// 生活圈（SPEC V2.4 第 7.1 節）：以家為圓心的半徑（格）。買菜、吃飯、閒聊、拜拜、散步都優先在圈內；
// 圈外的移動（通勤、去遠處的地標）每人每天最多 2 趟。25 格 = 100 公尺。
export const LIFE_R = 25;
export const COMMUTE_PCT = 30;     // 遠程通勤的上班族比例（%）：其餘七成在生活圈裡工作（攤販、店主、農夫、漁夫）
// 步行速度：每 tick 走幾個定點單位。真實步行 1.4 m/s 換算成 1 tick（120 秒）要走 42 格，1× 時畫面上的人會用飛的；
// 這裡跟 V1 一樣做「時間壓縮」，取每 tick 4 格（16 公尺），1 公里路程約 1.4 遊戲小時。T6 災難跑步時再另外調。
export const WALK_FP = 4 * FP;

// 地表種類（as const 物件代替 enum：tsconfig 開了 erasableSyntaxOnly，不能用 enum）
export const Land = {
  Sea: 0, Beach: 1, Grass: 2, Forest: 3, Urban: 4, Road: 5, River: 6, Park: 7, Farm: 8, Rock: 9, Building: 10,
} as const;
export type LandId = (typeof Land)[keyof typeof Land];
