// 地圖底稿（SPEC 第 3.1 節）：手寫的區塊、山頭、河道、道路，全部用「格」座標（x 由西往東 0..255，y 由北往南 0..383）。
// 這份檔案只放資料，不放演算法；改地圖時只動這裡。距離是壓縮過的：真實台北從海岸到大安約 20 公里，這裡約 1.5 公里。
// [舊代碼備查 2026-12-01] 原本是 512 × 768 格的底稿；SPEC V2.2 改成微縮世界，所有座標約 ×0.625（東西）、×0.583（南北）重排，
// 山頭半徑 ×0.6、高度 ×0.85，城區改成小聚落並加上房子上限 cap。V2.3 再縮一次（×0.8、×0.857，半徑 ×0.83，高度不變），地圖 256 × 384。舊數字見 git 紀錄（commit 前在 HANDOFF 第六節）。
// 自學關鍵字：data-driven design（資料驅動設計）、polyline（折線）、polygon（多邊形）。

export type Pt = readonly [number, number];

// 海岸線：由西到東的折線，折線以北是海。x 必須遞增，查高度時用線性內插。
// 中間凸出的尖角是虛構的「奇岩海岬」（x≈241），西邊凹進去的灣是漁村（x 69–129）。
export const COAST: Pt[] = [
  [0, 31], [20, 35], [40, 41], [60, 48], [80, 49], [100, 45], [120, 39], [140, 37], [160, 38], [175, 33], [185, 20], [193, 15], [200, 19], [205, 32], [220, 37], [240, 35], [255, 33],
];
export const BEACH_W = 4;          // 海岸線往內陸幾格是沙灘

// 山頭：中心、峰頂高度（公尺）、半徑（格）、形狀。peak 尖峰（(1−t²)² 落差），dome 平頂（(1−t²)，擎天崗那種草原台地）。
// 高度是壓縮過的（七星山真實 1,120 公尺，這裡疊上山塊約 240 公尺），不然水平距離壓縮後坡度會陡到像牆。
export interface Hill { name: string; x: number; y: number; h: number; r: number; shape: 'peak' | 'dome' }
export const HILLS: Hill[] = [
  { name: '陽明山山塊', x: 130, y: 100, h: 76, r: 115, shape: 'peak' },
  { name: '七星山', x: 150, y: 87, h: 170, r: 55, shape: 'peak' },
  { name: '大屯山', x: 55, y: 95, h: 153, r: 50, shape: 'peak' },
  { name: '小觀音山', x: 100, y: 68, h: 102, r: 35, shape: 'peak' },
  { name: '面天山', x: 27, y: 125, h: 94, r: 32, shape: 'peak' },
  { name: '擎天崗', x: 198, y: 98, h: 102, r: 47, shape: 'dome' },
  { name: '東側山稜', x: 238, y: 130, h: 94, r: 42, shape: 'peak' },
  { name: '紗帽山', x: 127, y: 145, h: 60, r: 20, shape: 'peak' },
  { name: '芝山岩', x: 114, y: 181, h: 24, r: 7, shape: 'peak' },
  { name: '圓山', x: 165, y: 220, h: 22, r: 7, shape: 'peak' },
  { name: '四獸山', x: 250, y: 330, h: 72, r: 17, shape: 'peak' },
  { name: '象山', x: 241, y: 356, h: 85, r: 19, shape: 'peak' },
  { name: '蟾蜍山', x: 25, y: 380, h: 38, r: 18, shape: 'peak' },
];
export const PLAIN_M = 6;          // 平地基準高度（公尺）
export const SEA_DEPTH_M = 12;     // 外海深度（公尺）

// 地表特區：圓形範圍，覆寫地表種類（竹子湖海芋田、擎天崗草原、小油坑硫磺裸岩）
export interface Zone { name: string; x: number; y: number; r: number; land: 'farm' | 'grass' | 'rock' }
export const ZONES: Zone[] = [
  { name: '竹子湖', x: 98, y: 82, r: 13, land: 'farm' },
  { name: '擎天崗', x: 198, y: 98, r: 27, land: 'grass' },
  { name: '小油坑', x: 134, y: 74, r: 5, land: 'rock' },
];

// 水道：折線 + 寬度（格）+ 水面比河岸低多少（公尺）+ 河床再往下挖多少（公尺）。
export interface Waterway { name: string; pts: Pt[]; w: number; drop: number; depth: number }
// 基隆河 1945 年的蜿蜒河道。T2 會依年份換成 RIVER_KEELUNG_1991（截彎取直）。
export const RIVER_KEELUNG_1945: Waterway = {
  name: '基隆河', w: 5, drop: 1.5, depth: 4,
  pts: [[255, 223], [239, 225], [226, 234], [210, 239], [196, 235], [182, 229], [170, 231], [159, 237], [145, 240], [131, 236], [118, 230], [105, 231], [90, 237], [75, 240], [55, 236], [35, 233], [15, 235], [0, 237]],
};
export const RIVER_KEELUNG_1991: Waterway = {
  name: '基隆河', w: 5, drop: 1.5, depth: 4,
  pts: [[255, 223], [200, 231], [150, 235], [100, 234], [0, 236]],
};
// 瑠公圳：1945 年還是明渠，由南往北穿過大安（T2 依年份加蓋）
export const CANAL_LIUGONG: Waterway = {
  name: '瑠公圳', w: 2, drop: 0.8, depth: 2,
  pts: [[169, 383], [161, 350], [146, 325], [126, 300], [102, 279], [75, 261], [59, 250]],
};
export const WATERWAYS_1945: Waterway[] = [RIVER_KEELUNG_1945, CANAL_LIUGONG];

// 城區：多邊形（需為凸多邊形，順時針或逆時針皆可）+ 小巷棋盤間距 + 建物密度 + 地塊大小（格）。
// 密度是 0..100 的整數百分比（模擬裡不用小數）；1945 年大安還有很多田，所以密度不高。
export interface District {
  key: string; name: string; poly: Pt[];
  grid: number;            // 小巷棋盤間距（格），0 表示不鋪小巷
  density: number;         // 地塊蓋房子的機率（%）
  lot: number;             // 地塊邊長（格）
  floors: [number, number]; // 樓層數範圍
  homeShare: number;       // 600 名居民有幾成住在這區（%），全部加起來 100
  cap: number;             // 這個聚落最多幾棟房子（SPEC 第 3.5 節）；離聚落中心近的地塊先蓋
  row?: boolean;           // 街屋列：地塊改成 1 × 3 格、左右緊貼、只朝南北向的街開門（士林老街）
}
// [舊代碼備查 2026-12-02] homeShare 原本 大安 40、信義 4、士林 30、天母 6、草山 8、漁村 12：
//   600 人分散在六區，鏡頭推到哪裡都只有零星幾個人。改成士林 50（夜市、老街、廟口最熱鬧的一區）、大安 26，
//   人口集中在一兩個聚落，街上才有「擠在一起過日子」的密度；外圍聚落仍留幾戶，不會變成空城。
export const DISTRICTS: District[] = [
  { key: 'daan', name: '大安', poly: [[80, 257], [184, 257], [184, 343], [80, 343]], grid: 12, density: 70, lot: 3, floors: [1, 2], homeShare: 26, cap: 80 },
  { key: 'xinyi', name: '信義', poly: [[210, 257], [254, 257], [254, 309], [210, 309]], grid: 17, density: 40, lot: 3, floors: [1, 1], homeShare: 4, cap: 8 },
  { key: 'shilin', name: '士林', poly: [[109, 189], [173, 186], [175, 216], [111, 218]], grid: 10, density: 90, lot: 2, floors: [1, 2], homeShare: 50, row: true, cap: 70 },
  { key: 'tianmu', name: '天母', poly: [[60, 164], [102, 161], [104, 186], [62, 189]], grid: 15, density: 85, lot: 3, floors: [1, 1], homeShare: 6, cap: 15 },
  // 草山：放在陽金公路與仰德大道的交會口，兩條山路都穿過聚落，小巷才接得上路網
  { key: 'caoshan', name: '草山', poly: [[136, 130], [165, 129], [166, 149], [138, 151]], grid: 10, density: 95, lot: 2, floors: [1, 1], homeShare: 6, cap: 15 },
  { key: 'village', name: '漁村', poly: [[55, 52], [103, 50], [103, 66], [55, 68]], grid: 8, density: 80, lot: 2, floors: [1, 1], homeShare: 8, cap: 30 },
];

// 道路：折線 + 寬度（格）。主幹道 5 格（20 公尺）、一般道路 3 格、山路 3 格。
// 路網圖由這些折線的中心線畫到格子上再追出來（見 roads.ts），所以交叉點不用手動對齊，畫線相交就會連通。
export interface Road { name: string; pts: Pt[]; w: number }
export const ROADS: Road[] = [
  { name: '中山北路', w: 4, pts: [[131, 383], [131, 279], [138, 250], [150, 220], [142, 205], [125, 190], [100, 176], [70, 170]] },
  { name: '河濱大道', w: 4, pts: [[15, 249], [255, 249]] },
  { name: '忠孝路', w: 4, pts: [[15, 270], [255, 270]] },
  { name: '信義路', w: 4, pts: [[15, 315], [255, 315]] },
  { name: '新生路', w: 4, pts: [[80, 249], [80, 383]] },
  { name: '復興路', w: 4, pts: [[165, 249], [165, 383]] },
  { name: '基隆路', w: 4, pts: [[220, 249], [220, 383]] },
  { name: '東橋', w: 4, pts: [[215, 207], [215, 249]] },
  { name: '士林大街', w: 4, pts: [[0, 199], [110, 202], [190, 202], [230, 210], [255, 213]] },
  { name: '仰德大道', w: 3, pts: [[142, 205], [150, 180], [142, 160], [150, 145], [165, 131], [180, 115], [198, 100]] },
  { name: '陽金公路', w: 3, pts: [[150, 145], [135, 125], [120, 105], [102, 85], [93, 65], [80, 52]] },
  { name: '竹子湖路', w: 3, pts: [[120, 105], [100, 82]] },
  { name: '擎天崗步道', w: 3, pts: [[198, 100], [210, 75], [215, 50], [220, 42]] },
  // 補路（T3 測試抓到繞路過遠）：天母往南接士林大街、大安西緣南北向
  { name: '天母西路', w: 3, pts: [[62, 172], [60, 201]] },
  { name: '西緣路', w: 3, pts: [[15, 249], [15, 315]] },
  // T3 地標的聯外道路
  { name: '椰林大道', w: 4, pts: [[80, 364], [128, 364]] },
  { name: '小油坑支線', w: 3, pts: [[111, 95], [133, 79]] },
  { name: '北海岸公路', w: 3, pts: [[0, 41], [30, 47], [58, 55], [100, 52], [130, 45], [173, 43], [205, 43], [235, 43], [255, 41]] },
];

// ===== 年代變化（T2，SPEC 第 4 節）=====
// 眷村 → 大安森林公園：這個矩形裡的房子在 1994 年拆除，地面改成公園；住在裡面的人搬到附近的房子
export const PARK_RECT: Pt[] = [[140, 300], [172, 300], [172, 332], [140, 332]];
export const PARK_YEAR = 1994;
export const CANAL_COVER_YEAR = 1970;     // 瑠公圳加蓋（起飛年代），明渠變成道路
export const RIVER_CUT_YEAR = 1991;       // 基隆河截彎取直
export const MRT_YEAR = 1996;             // 木柵線高架通車（沿復興路）
export const MRT_LINE: Pt[] = [[165, 250], [165, 383]];

// ===== 第一批地標（T3，SPEC 第 5 節）=====
// rect 是地標佔的格子範圍 [x0, y0, x1, y1]（含 x0、y0，不含 x1、y1）。from：哪一年開始有（101 是動工年），open：哪一年開放參觀。
// 地標的格子在切地塊之前先保留，不會蓋民房；居民依時段、季節去逛（world.ts 的 pickLeisure）。
export interface Landmark { key: string; name: string; rect: [number, number, number, number]; from: number; open: number }
export const LANDMARKS: Landmark[] = [
  { key: 'tower101', name: '101', rect: [228, 280, 236, 288], from: 1999, open: 2004 },
  { key: 'temple', name: '慈諴宮與士林夜市', rect: [128, 204, 134, 210], from: 1945, open: 1945 },
  { key: 'ntu', name: '台大椰林大道與傅鐘', rect: [96, 352, 126, 376], from: 1945, open: 1945 },
  { key: 'qingtiangang', name: '擎天崗', rect: [188, 92, 208, 104], from: 1945, open: 1945 },
  { key: 'xiaoyoukeng', name: '小油坑', rect: [130, 70, 138, 78], from: 1945, open: 1945 },
  { key: 'beach', name: '海水浴場', rect: [140, 38, 166, 42], from: 1945, open: 1945 },
];
