// 場景單元（vignette，有固定戲碼的小角落，SPEC 第 6 節，T4）：純資料與規則，不碰 three.js，可以直接單元測試。
// 比喻：城市裡的街頭小劇場。每個角落有一塊地、幾個固定角色、一組循環的動作，點一下會跳出「誰、在做什麼、為什麼」。
// 行業會隨年代換代（SPEC 6.2）：三輪車伕 → 計程車 → 共享機車、柑仔店 → 便利商店、布袋戲棚 → 手搖飲……
// 角色是「臨時演員」（不進模擬、不進存檔），由畫面層依這裡給的站位與動作畫出來；同一個角落每次看到的都一樣（全用雜湊）。
import { hash2 } from '../../sim/rng.ts';
import { DISTRICTS } from './layout.ts';
import { shopName } from './shops.ts';
import { Use } from './town.ts';
import type { Static } from './world.ts';

// [舊代碼備查 2026-12-02] 原本只有 'walk' | 'run' | 'idle' | 'talk' | 'hoe' | 'sit'；送牛奶要挑擔（carry，S6 的動作庫已經有）
export type Clip = 'walk' | 'run' | 'idle' | 'talk' | 'hoe' | 'sit' | 'carry';
// 一個角色：區域座標（公尺，原點在店門口往街上 2 公尺處，+Z 是朝街的方向，+X 是面向街時的左手邊）、面向（弧度，0 = 朝街）、動作、身分
// model：指定用哪一種玩具人物（render/people.ts 的 TOY_CAST，例如 'child'）；沒指定就依編號輪流（2026-12-02 加，小孩不能畫成大人）
export interface Actor { role: string; x: number; z: number; face: number; clip: Clip; model?: string }
export interface Scene {
  name: string;          // 這個年代的行業／戲碼名稱
  actors: Actor[];
  prop: string;          // 道具組（畫面層依它擺道具）
  card: { who: string; what: string; why: string };
}
type Area = 'daan' | 'shilin' | 'coast' | 'mountain';

interface Template {
  key: string;
  areas: Area[];
  hours: [number, number];                       // 幾點到幾點有戲（跨午夜寫成 [18, 26]）
  scene: (era: number, h: number) => Scene;      // h 是角落的雜湊（決定人名與小變化）
}

const SURNAMES = ['陳', '林', '黃', '張', '李', '王', '吳', '劉', '蔡', '楊', '許', '鄭', '謝', '郭', '洪'];
const nameOf = (h: number, title: string) => SURNAMES[h % SURNAMES.length] + title;
const E = (era: number, arr: readonly string[]) => arr[Math.min(era, arr.length - 1)];

// 常用站位：圍一張桌子坐 n 人、一排坐 n 人、半圈站 n 人（都面向中心或面向前方）
function ring(n: number, r: number, cz: number, clip: Clip, role: string): Actor[] {
  return Array.from({ length: n }, (_, i) => {
    const a = i / n * Math.PI * 2, x = Math.sin(a) * r, z = cz + Math.cos(a) * r;
    return { role, x, z, face: Math.atan2(-x, cz - z), clip };
  });
}
function row(n: number, z: number, gap: number, clip: Clip, role: string, face = Math.PI): Actor[] {
  return Array.from({ length: n }, (_, i) => ({ role, x: (i - (n - 1) / 2) * gap, z, face, clip }));
}

export const TEMPLATES: Template[] = [
  { key: 'ride', areas: ['daan', 'shilin', 'coast'], hours: [7, 22], scene: (era, h) => {
    const job = E(era, ['三輪車伕', '計程車司機', '野雞車司機', '計程車司機', '共享機車']);
    return { name: job === '共享機車' ? '共享機車站' : `${job}等客`, prop: `ride${era}`,
      actors: era === 4 ? [{ role: '騎士', x: -1, z: 1, face: 0, clip: 'idle' }, { role: '上班族', x: 1, z: 0.5, face: -0.5, clip: 'talk' }]
        : [{ role: job, x: -1.5, z: 1.2, face: 0.6, clip: 'idle' }, { role: '乘客', x: 0.5, z: 1.8, face: -2.2, clip: 'talk' }],
      card: { who: nameOf(h, job === '共享機車' ? '小姐' : '師傅'), what: era === 4 ? '掃碼借機車，跟旁邊的人問路' : `在路邊等客人，跟一位乘客講價`,
        why: ['戰後街上最快的交通工具就是三輪車', '計程車越來越多，三輪車漸漸被淘汰', '繁華年代機場和車站外常見不跳表的野雞車', '捷運通了，計程車改在站外排班', '手機一掃就能借車，短程不用再攔計程車'][era] } };
  } },
  { key: 'store', areas: ['daan', 'shilin', 'coast', 'mountain'], hours: [6, 24], scene: (era, h) => {
    // [舊代碼備查 2026-12-02] 原本直接寫 E(era, ['柑仔店', '柑仔店', '便利商店', '便利商店', '便利商店'])；
    //   S8 店名改由店家種類表提供（sim/shops.ts，SPEC V2.4 第 12.3.1 節：和行業換代共用同一張表）
    const name = era >= 2 ? shopName('conv') : shopName('grocery');
    return { name, prop: era >= 2 ? 'conv' : 'grocery',
      actors: [{ role: era >= 2 ? '店員' : '老闆娘', x: 0, z: -1.2, face: 0, clip: 'talk' }, { role: '客人', x: 0.3, z: 0.6, face: Math.PI, clip: 'idle' },
        ...(era <= 1 ? [{ role: '小孩', x: -1.2, z: 0.4, face: Math.PI - 0.4, clip: 'idle' as Clip }] : [])],
      card: { who: nameOf(h, era >= 2 ? '店長' : '老闆娘'), what: era >= 2 ? '24 小時顧店，幫客人結帳、繳費、拿包裹' : '顧著柑仔店，小孩拿零錢來買糖',
        why: era >= 2 ? '1979 年第一家便利商店開幕之後，柑仔店一間間改成便利商店' : '戰後巷口的柑仔店什麼都賣，也是鄰居聊天的地方' } };
  } },
  { key: 'fun', areas: ['daan', 'shilin'], hours: [10, 23], scene: (era, h) => {
    const name = E(era, ['布袋戲棚', '冰果室', '唱片行', '網咖', '手搖飲店']);
    const actors: Actor[][] = [
      [{ role: '布袋戲師傅', x: 0, z: -1.5, face: 0, clip: 'talk' }, ...row(5, 2.5, 1.0, 'sit', '看戲的人')],
      [...ring(4, 0.9, 1.5, 'sit', '客人'), { role: '老闆', x: 2, z: -1, face: 0, clip: 'idle' }],
      [{ role: '店員', x: 0, z: -1.2, face: 0, clip: 'talk' }, ...row(3, 0.8, 1.0, 'idle', '試聽的年輕人', 0)],
      [...row(4, -0.5, 1.0, 'sit', '打電動的學生', 0), { role: '網管', x: 2.2, z: 1, face: -1.6, clip: 'idle' }],
      [{ role: '店員', x: 0, z: -1, face: 0, clip: 'talk' }, ...[0, 1, 2, 3].map(i => ({ role: '排隊的人', x: 0.2, z: 0.8 + i * 0.8, face: Math.PI, clip: 'idle' as Clip }))],
    ];
    return { name, prop: `fun${era}`, actors: actors[era],
      card: { who: nameOf(h, ['師傅', '老闆', '老闆', '網管', '店長'][era]), what: ['演一齣布袋戲，台下的人看得入迷', '冰果室裡情侶吃剉冰', '店裡放著新專輯，年輕人圍著試聽', '學生下課跑來打連線遊戲', '下午茶時間大排長龍'][era],
        why: ['戰後沒有電視，廟口的布袋戲是最大的娛樂', '起飛年代冰果室是約會的地方', '繁華年代流行歌唱片一張張大賣', '捷運年代網咖開滿大街小巷', '現在走幾步就有一家手搖飲'][era] } };
  } },
  { key: 'deliver', areas: ['daan', 'shilin', 'coast'], hours: [8, 21], scene: (era, h) => {
    const job = E(era, ['挑扁擔的小販', '送貨的腳踏車', '機車快遞', '宅配司機', '外送員']);
    return { name: job, prop: `deliver${era}`,
      actors: [{ role: job, x: 1.2, z: 1.2, face: -1.6, clip: 'talk' }, { role: '收件的住戶', x: -0.3, z: 0, face: 1.6, clip: 'idle' }],
      card: { who: nameOf(h, era === 4 ? '外送員' : '先生'), what: ['挑著扁擔沿街叫賣，停下來賣東西', '騎腳踏車送貨，正在點交', '機車快遞送文件來', '把包裹交給住戶簽收', '外送到了，正在找門牌'][era],
        why: ['戰後很多東西靠人力挑著賣', '起飛年代送貨靠腳踏車', '繁華年代公司急件用機車快遞', '網購出現，宅配車每天來', '現在連一杯飲料都能叫外送'][era] } };
  } },
  { key: 'cram', areas: ['daan', 'shilin'], hours: [15, 22], scene: (era, h) => ({
    name: E(era, ['私塾', '補習班', '補習街', '補習街', '補習班']), prop: 'cram',
    actors: [{ role: '老師', x: 0, z: -1.8, face: 0, clip: 'talk' }, ...row(3, 0, 1.0, 'sit', '學生'), ...row(3, 1.2, 1.0, 'sit', '學生')],
    card: { who: nameOf(h, '老師'), what: '放學後學生擠在一起上課', why: ['戰後私塾式的補習教識字算術', '起飛年代聯考競爭，補習班出現', '補習街一棟樓好幾家補習班', '補習街照樣熱鬧', '有人去補習班，有人在家上線上課'][era] } }) },
  { key: 'repair', areas: ['daan', 'shilin', 'coast'], hours: [8, 19], scene: (era, h) => ({
    name: era >= 2 ? '機車行' : '修腳踏車行', prop: era >= 2 ? 'scooterRepair' : 'bikeRepair',
    actors: [{ role: '老闆', x: 0, z: 0.8, face: Math.PI / 2, clip: 'sit' }, { role: '看熱鬧的小孩', x: 1.3, z: 1.4, face: -2.2, clip: 'idle' }, { role: '車主', x: -1.2, z: 1.6, face: 2.2, clip: 'talk' }],
    card: { who: nameOf(h, '老闆'), what: era >= 2 ? '蹲在地上換機車輪胎' : '蹲著補腳踏車內胎，小孩在旁邊看', why: era >= 2 ? '機車變成台北人的腳，機車行生意最好' : '腳踏車是最重要的交通工具，壞了就到巷口修' } }) },
  { key: 'barber', areas: ['daan', 'shilin', 'coast'], hours: [9, 20], scene: (era, h) => ({
    name: E(era, ['家庭理髮', '理髮廳', '美髮院', '美髮院', '快剪']), prop: 'barber',
    actors: [{ role: '客人', x: 0, z: 0.8, face: Math.PI, clip: 'sit' }, { role: '理髮師', x: 0.5, z: 1.4, face: -2.6, clip: 'talk' }, { role: '等的人', x: -1.8, z: 0.5, face: 1.2, clip: 'sit' }],
    card: { who: nameOf(h, '師傅'), what: '一邊剪頭髮一邊聊鄰居八卦', why: ['戰後騎樓下擺張椅子就能理髮', '起飛年代理髮廳轉著紅白藍燈', '繁華年代流行燙捲髮', '美髮院越開越大', '現在流行十分鐘快剪'][era] } }) },
  { key: 'mahjong', areas: ['daan'], hours: [13, 24], scene: (era, h) => ({
    name: '巷口麻將', prop: 'table',
    actors: [...ring(4, 0.85, 1.6, 'sit', '牌友'), { role: '看牌的人', x: 1.6, z: 2.6, face: -2.4, clip: 'talk' }],
    card: { who: nameOf(h, '媽媽'), what: '四個人在巷口搓麻將，旁邊有人出主意', why: era <= 2 ? '眷村裡的媽媽們下午最常聚在一起打牌' : '老鄰居還是習慣聚在巷口打牌' } }) },
  // [舊代碼備查 2026-12-02] 原本 areas 含 'mountain'：山區只有 4 個角落，輪替排在後面的鮮奶攤永遠輪不到；下象棋留在城裡
  { key: 'chess', areas: ['daan', 'shilin'], hours: [8, 18], scene: (_era, h) => ({
    name: '下棋的阿伯', prop: 'table',
    actors: [{ role: '阿伯', x: -0.6, z: 1.6, face: Math.PI / 2, clip: 'sit' }, { role: '阿伯', x: 0.6, z: 1.6, face: -Math.PI / 2, clip: 'sit' }, { role: '圍觀的人', x: 0, z: 2.6, face: Math.PI, clip: 'talk' }, { role: '圍觀的人', x: 1.2, z: 2.4, face: -2.4, clip: 'idle' }],
    card: { who: nameOf(h, '阿伯'), what: '樹下下象棋，旁邊的人比下棋的人還激動', why: '退休的長輩每天固定在這裡殺幾盤' } }) },
  { key: 'laundry', areas: ['daan', 'shilin'], hours: [7, 17], scene: (era, h) => era <= 1
    ? { name: '洗衣服的婦人', prop: 'washtub', actors: [{ role: '婦人', x: -0.7, z: 1.2, face: Math.PI, clip: 'sit' }, { role: '婦人', x: 0.7, z: 1.2, face: Math.PI, clip: 'sit' }, { role: '玩水的小孩', x: 0, z: 2.4, face: 0, clip: 'idle' }],
      card: { who: nameOf(h, '太太'), what: '蹲在水邊洗衣服、聊家常', why: '瑠公圳還是明渠的年代，大家都在圳邊洗衣服' } }
    : { name: '自助洗衣店', prop: 'laundromat', actors: [{ role: '等衣服的人', x: 0, z: 0.5, face: Math.PI, clip: 'sit' }, { role: '店員', x: -1, z: -0.8, face: 0, clip: 'idle' }],
      card: { who: nameOf(h, '先生'), what: '坐著等洗衣機轉完', why: '圳加蓋了，洗衣服改進洗衣店' } } },
  { key: 'perform', areas: ['daan', 'shilin'], hours: [16, 23], scene: (era, h) => ({
    name: era >= 3 ? '街頭藝人' : '說書人', prop: era >= 3 ? 'busker' : 'storyteller',
    actors: [{ role: era >= 3 ? '街頭藝人' : '說書人', x: 0, z: 1, face: Math.PI, clip: 'talk' }, ...ring(5, 2.2, 1, 'idle', '圍觀的人').filter((_, i) => i !== 0)],
    card: { who: nameOf(h, era >= 3 ? '小姐' : '先生'), what: era >= 3 ? '在騎樓下彈吉他唱歌，有人投零錢' : '講三國演義，聽眾圍了一圈', why: era >= 3 ? '台北市開放街頭藝人申請證照之後，街角常有表演' : '收音機還不普及，說書是街頭的娛樂' } }) },
  { key: 'netmend', areas: ['coast'], hours: [6, 17], scene: (_era, h) => ({
    name: '補漁網的漁夫', prop: 'net',
    actors: [{ role: '漁夫', x: -0.8, z: 1.4, face: Math.PI, clip: 'sit' }, { role: '漁夫', x: 0.8, z: 1.4, face: Math.PI, clip: 'sit' }, { role: '漁夫的太太', x: 0, z: 0.3, face: Math.PI, clip: 'talk' }],
    card: { who: nameOf(h, '船長'), what: '出海回來，坐在門口補漁網', why: '漁村的人天沒亮出海，下午補網準備明天' } }) },
  { key: 'seafood', areas: ['coast'], hours: [10, 22], scene: (era, h) => ({
    name: era >= 2 ? '海產餐廳' : '海產攤', prop: 'seafood',
    actors: [{ role: '老闆', x: 0, z: 1.0, face: 0, clip: 'talk' }, ...ring(3, 0.8, 3, 'sit', '客人')],
    card: { who: nameOf(h, '老闆'), what: '現撈的魚蝦擺在冰上，客人點完就煮', why: era >= 2 ? '海水浴場帶來觀光客，海產攤變成海產餐廳' : '漁港旁邊的人吃最新鮮的' } }) },
  { key: 'onsen', areas: ['mountain'], hours: [8, 22], scene: (_era, h) => ({
    name: '溫泉泡腳', prop: 'footbath',
    actors: [...row(4, 1.4, 0.9, 'sit', '泡腳的人', Math.PI), { role: '溫泉旅館老闆', x: 2.2, z: 0, face: -1.6, clip: 'idle' }],
    card: { who: nameOf(h, '老闆'), what: '一排人坐在池邊泡腳聊天', why: '陽明山是火山，地底的熱水冒出來就是溫泉' } }) },
  { key: 'calla', areas: ['mountain'], hours: [7, 16], scene: (era, h) => ({
    name: era >= 2 ? '採海芋' : '種蓬萊米', prop: 'farm',
    actors: [{ role: era >= 2 ? '遊客' : '農夫', x: -1.5, z: 2, face: Math.PI, clip: 'hoe' }, { role: '農夫', x: 1.2, z: 2.6, face: Math.PI, clip: 'hoe' }, { role: '農夫', x: 0, z: 1.2, face: 0.4, clip: 'talk' }],
    card: { who: nameOf(h, '伯'), what: era >= 2 ? '海芋季，遊客下田自己採' : '彎腰在田裡插秧除草', why: era >= 2 ? '竹子湖從蓬萊米田改種海芋，每年春天都有海芋季' : '竹子湖是蓬萊米的故鄉，戰後還是一片稻田' } }) },
  // [舊代碼備查 2026-12-02] 原本是「登山客」：三個人站在斜坡上休息（prop 'hike'，一根路標）。只有三個人、沒有步道，看起來很簡陋；
  //   使用者決定縮小山的規模，改成山腳小牧場送下來的鮮奶攤。
  //   { key: 'hike', areas: ['mountain'], hours: [7, 16], scene: … name: '登山客', prop: 'hike', 三個登山客 talk / idle / sit }
  { key: 'milk', areas: ['mountain'], hours: [6, 12], scene: (era, h) => ({
    name: era >= 2 ? '牧場鮮奶攤' : '送牛奶', prop: era >= 2 ? 'milkStand' : 'milkCart',
    actors: era >= 2
      ? [{ role: '牧場主人', x: 0, z: -0.6, face: 0, clip: 'talk', model: 'man' }, { role: '客人', x: -0.6, z: 1.2, face: Math.PI, clip: 'idle', model: 'woman' }, { role: '小孩', x: 0.5, z: 1.4, face: Math.PI + 0.3, clip: 'idle', model: 'child' }]
      : [{ role: '送牛奶的', x: 0.6, z: 1.2, face: -1.6, clip: 'carry', model: 'man' }, { role: '主婦', x: -0.6, z: 0.4, face: 1.5, clip: 'talk', model: 'woman' }],
    card: { who: nameOf(h, era >= 2 ? '老闆' : '伯'), what: era >= 2 ? '山腳牧場自己擠的鮮奶，裝玻璃瓶冰著賣' : '天剛亮就把一桶桶鮮奶從牧場送下山',
      why: era >= 2 ? '假日上山的人順路買一瓶，也能去旁邊的牧場看牛' : '那時候沒有冰箱，牛奶要一早送到、當天喝完' } }) },
  { key: 'banquet', areas: ['shilin', 'daan'], hours: [17, 22], scene: (_era, h) => ({
    name: '流水席', prop: 'banquet',
    actors: [...ring(4, 0.9, 1.8, 'sit', '吃辦桌的人'), ...ring(4, 0.9, 4.2, 'sit', '吃辦桌的人'), { role: '總舖師', x: 2.4, z: 3, face: -1.6, clip: 'talk' }],
    card: { who: nameOf(h, '總舖師'), what: '路邊擺起辦桌，把半條路都佔了，機車要繞路', why: '有人娶媳婦、廟會拜拜，就在路上請流水席' } }) },
];

const AREA_OF: Record<string, Area> = { daan: 'daan', xinyi: 'daan', shilin: 'shilin', tianmu: 'shilin', caoshan: 'mountain', village: 'coast' };
// 每個區域要幾個角落（SPEC V2.4 第 6.2 節，使用者 2026-12-02 同意）：共 50 個，士林主舞台 22、大安 18、海岸 6、陽明山 4
// [舊代碼備查 2026-12-02] 原本 { daan: 20, shilin: 20, coast: 6, mountain: 4 }、角落間隔至少 6 格：
//   V2.4 模型台地圖縮小後，間隔 6 格最多只擺得下 36 個；間隔改 4 格（16 公尺），士林最多 22 個
const QUOTA: Record<Area, number> = { daan: 18, shilin: 22, coast: 6, mountain: 4 };
const MIN_GAP = 4;   // 兩個角落的建築至少隔幾格

export interface Vignette { id: number; tpl: number; site: number; area: Area; h: number }

let PLACED: Vignette[] | null = null;
// placeVignettes：把 50 個角落放到各區的建築門口（開局就有的店家、住家、工坊；同一棟只放一個、彼此至少隔 MIN_GAP 格）。
// 範本依區域可用的種類依序輪替。結果每局一樣（只用雜湊排序建築）。
export function placeVignettes(st: Static): Vignette[] {
  if (PLACED) return PLACED;
  const out: Vignette[] = [];
  for (const area of ['daan', 'shilin', 'coast', 'mountain'] as Area[]) {
    const tpls = TEMPLATES.map((t, i) => [t, i] as const).filter(([t]) => t.areas.includes(area)).map(([, i]) => i);
    const sites = st.town.sites.map((s, i) => [s, i] as const)
      .filter(([s]) => s.era0 === 0 && (s.use === Use.House || s.use === Use.Shop || s.use === Use.Workshop) && AREA_OF[DISTRICTS[s.district].key] === area)
      .sort((a, b) => hash2(a[1], 0, 91) % 1000 - hash2(b[1], 0, 91) % 1000 || a[1] - b[1]);
    let k = 0;
    for (const [s, i] of sites) {
      if (k >= QUOTA[area]) break;
      if (out.some(v => { const o = st.town.sites[v.site]; return (o.x - s.x) * (o.x - s.x) + (o.y - s.y) * (o.y - s.y) < MIN_GAP * MIN_GAP; })) continue;
      // 範本依序輪替：每一區先把能用的種類各用一次，再重複（同一區不會全是同一種）
      out.push({ id: out.length, tpl: tpls[k % tpls.length], site: i, area, h: hash2(i, 2, 93) });
      k++;
    }
  }
  PLACED = out;
  return out;
}

// sceneAt：某個角落在某年代、某鐘點的戲（不在演出時段回傳 null）。
export function sceneAt(v: Vignette, era: number, hour: number): Scene | null {
  const t = TEMPLATES[v.tpl];
  const [a, b] = t.hours, hh = hour < a ? hour + 24 : hour;
  if (hh < a || hh >= b) return null;
  return t.scene(era, v.h);
}
