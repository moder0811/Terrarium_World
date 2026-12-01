// 命運：人口的生老病死、汙染、緊張度、玩家介入、劇情事件卡（敵國來襲、外星人入侵）與結局判定。
// 原則和前幾個階段一樣：結局不是播固定劇情，而是由模擬數值自然走到；年表寫出走到這裡的原因。
import { hasPublic, PUBLIC_CLINIC } from './city.ts';
import { assignStaff, BUILDINGS, ERAS, eraOf, yearOf } from './era.ts';
import { addEvent, hourOf } from './env.ts';
import { hash2, rndInt, rndRange } from './rng.ts';
import {
  Act, CELLS, FP, Kind, TICKS_PER_DAY, TICKS_PER_HOUR, TICKS_PER_YEAR,
  type Command, type Ending, type Resident, type World,
} from './types.ts';
import { cx, cy, idx, MAX_POP, PER_HOUSE, passable } from './world.ts';

const GIVEN = ['朗', '穗', '苗', '實', '藤', '芽', '桐', '沙', '霖', '楓', '麻', '豆', '杉', '雀', '栗', '蘆', '果', '陶', '絲', '晴', '秧', '粟', '荷', '葵', '藍', '菱', '蓮', '岫', '汀', '芹', '星', '航', '辰', '曜', '嵐'];
export const MAX_POLLUTION = 1000;
export const MAX_TENSION = 1000;
const INVASION_TICKS = TICKS_PER_DAY;       // 來襲持續一天
const LAUNCH_ERA = ERAS.length - 1;
const BOOM_FOOD = 30;   // 存糧 ≥ 人口 × 30 算豐年
const BOOM_BIRTH = 10;  // 豐年每戶每天的添丁機率（%）

// 結局表：標題與一句話說明（細節由觸發時的數值補上）
export const ENDINGS: Record<Ending['kind'], string> = {
  escape: '離開玻璃球', war: '戰火自毀', collapse: '環境崩潰', extinct: '文明消亡',
  occupied: '被佔領', destroyed: '文明毀滅', contact: '和平接觸',
};

export const aliveCount = (world: World) => world.residents.reduce((n, r) => n + (r.alive ? 1 : 0), 0);

// endGame：記下結局並停止時間（step 看到 ending 就不再推進）。
export function endGame(world: World, kind: Ending['kind'], text: string, cause = -1): void {
  if (world.ending) return;
  const ev = addEvent(world, 'ending', `【${ENDINGS[kind]}】${text}`, cause);
  world.ending = { kind, tick: world.tick, text, event: ev };
}

// killResident：居民過世。手上的麥子與柴由家人送回穀倉、柴堆（物流帳仍然平衡）；工作與職位空出來。
export function killResident(world: World, r: Resident, reason: string): void {
  if (!r.alive) return;
  r.alive = false;
  if (r.jobId >= 0) { const j = world.jobs.find(x => x.id === r.jobId); if (j) j.assignee = -1; r.jobId = -1; }
  if (r.carry > 0) { world.granary.food += r.carry; world.stats.delivered += r.carry; world.stats.dayDelivered += r.carry; r.carry = 0; }
  if (r.load > 0 && r.loadKind === 1) world.wood += r.load;
  r.load = 0; r.loadKind = 0; r.loadTo = -1;
  r.workplace = -1; r.act = Act.Idle; r.moving = false; r.path = []; r.pathIdx = 0;
  world.stats.deaths++;
  world.deathsToday.push(reason);
}

// dailyLife：每天早上 6 點：過年長一歲、老死／餓死／汙染致死、生小孩、重新分配職位、緊張度變化。
export function dailyLife(world: World): void {
  if (world.tick % TICKS_PER_YEAR === 6 * TICKS_PER_HOUR) for (const r of world.residents) if (r.alive) r.age++;
  const rng = world.rngWorld;
  world.deathsToday = [];
  const clinic = hasPublic(world, PUBLIC_CLINIC);
  for (const r of world.residents) {
    if (!r.alive) continue;
    // 每天的死亡機率（萬分率）：60 歲以後逐年升高；餓到極限；汙染超過 600 之後每多 4 點加萬分之一
    // 診所蓋好後（第 6-2 段），老死機率降為 6 成
    const old = ((Math.max(0, r.age - 60) * 12 * (clinic ? 6 : 10)) / 10) | 0;
    const starve = r.hunger >= 950 ? 800 : 0;
    const smog = world.pollution > 600 ? ((world.pollution - 600) / 4) | 0 : 0;
    const roll = rndInt(rng, 10000);
    if (roll < starve) killResident(world, r, '餓死');
    else if (roll < starve + smog) killResident(world, r, '空氣太髒病死');
    else if (roll < starve + smog + old) killResident(world, r, '老死');
  }
  const d = world.deathsToday;
  if (d.length) {
    const byReason = new Map<string, number>();
    d.forEach(x => byReason.set(x, (byReason.get(x) ?? 0) + 1));
    addEvent(world, 'death', `昨天有 ${d.length} 人過世（${[...byReason].map(([k, v]) => `${k} ${v}`).join('、')}），村子剩 ${aliveCount(world)} 人。`,
      byReason.has('餓死') ? world.lastFamineEvent : byReason.has('空氣太髒病死') ? world.smogEvent : -1);
  }

  // 生小孩：存糧夠、空氣還可以、氣氛不緊張時，有空位又有適婚大人的人家每天 4% 機率添丁；小孩跟著家族姓
  const alive = aliveCount(world);
  if (world.granary.food >= alive * 10 && world.pollution < 700 && world.tension < 700) {
    // 第 6 階段：存糧充裕（≥ 人口 × 30）時是豐年，添丁機率由 4% 提高到 BOOM_BIRTH%，人口才會跟著存糧往上長
    const chance = world.granary.food >= alive * BOOM_FOOD ? BOOM_BIRTH : 4;
    world.houses.forEach((_h, hi) => {
      const fam = world.residents.filter(r => r.alive && r.home === hi);
      if (fam.length >= PER_HOUSE || !fam.some(r => r.age >= 18 && r.age <= 45) || rndInt(rng, 100) >= chance) return;
      // 優先用掉過世者的位置；沒有空位時接在陣列後面（第 6 階段人口可以超過開局的 204 人，房子數決定上限 402）
      // [舊代碼備查 2026-12-01] 原本沒有空位就不生：人口永遠卡在開局的 204 人。
      // const slot = world.residents.find(r => !r.alive);
      // if (!slot) return;
      let slot = world.residents.find(r => !r.alive);
      if (!slot) {
        if (world.residents.length >= MAX_POP) return;
        slot = { ...fam[0], id: world.residents.length, path: [] };
        world.residents.push(slot);
      }
      const name = fam[0].name[0] + GIVEN[rndInt(rng, GIVEN.length)];
      Object.assign(slot, {
        name, age: 0, home: hi, alive: true, hunger: 100, energy: 800, social: 100, act: Act.Idle, moving: false, path: [], pathIdx: 0,
        x: cx(world.houses[hi].door) * FP + FP / 2, y: cy(world.houses[hi].door) * FP + FP / 2, target: world.houses[hi].door,
        doLeft: 0, jobId: -1, carry: 0, load: 0, loadKind: 0, loadTo: -1, lookUntil: 0, fleeRetry: 0, lastCell: world.houses[hi].door, workplace: -1, skill: 0,
      } satisfies Partial<Resident>);
      world.stats.births++;
    });
  }
  assignStaff(world); // 長到 14 歲的小孩開始分配工作，過世的人空出的職位由別人補上

  // 緊張度：饑荒、汙染、喪事讓氣氛緊繃；平常有餘糧時慢慢緩和
  const famine = world.granary.food === 0;
  world.tension = Math.max(0, Math.min(MAX_TENSION, world.tension
    + (famine ? 90 : -20) + Math.max(0, ((world.pollution - 300) / 8) | 0) + d.length * 3 + (world.invasion ? 60 : 0)));
}

// hourlyFate：每整點：汙染累積與消散、來襲進度、結局判定。
export function hourlyFate(world: World): void {
  const h = hourOf(world.tick), [from, to] = eraOf(world).shift;
  let add = 0;
  if (h >= from && h < to) for (const b of world.buildings) if (b.built) add += [0, 0, 4, 2, 2][b.type];
  if (world.temp > 5) add += 3; // 熱浪：乾燥起火、柴燒得兇
  // 消散：樹越多越快（每 4000 份樹木的可砍量每小時淨化 1 點）；熱浪時減半
  let forest = 0;
  for (let i = 0; i < CELLS; i++) if (world.tree[i] > 0) forest += world.tree[i];
  let clean = 1 + ((forest / 4000) | 0);
  if (world.temp > 5) clean >>= 1;
  const before = world.pollution;
  world.pollution = Math.max(0, Math.min(MAX_POLLUTION, world.pollution + add - clean));
  if (before < 500 && world.pollution >= 500) world.smogEvent = addEvent(world, 'smog', `空氣越來越髒了（汙染 ${world.pollution}），工廠的煙散不掉，田裡的作物長得慢。`);

  if (world.invasion) invasionHour(world);
  if (world.ending) return;
  const alive = aliveCount(world);
  if (alive < 5) endGame(world, 'extinct', `第 ${yearOf(world.tick)} 年，最後的 ${alive} 個人也撐不下去了。玻璃球裡再也沒有人點燈。`, lastOf(world, 'death'));
  else if (world.tension >= MAX_TENSION && world.era >= 2) endGame(world, 'war', `第 ${yearOf(world.tick)} 年，緊張到了極點，村子分成兩派打了起來，工廠與房子在戰火裡燒毀。`, world.lastFamineEvent >= 0 ? world.lastFamineEvent : world.smogEvent);
  else if (world.pollution >= MAX_POLLUTION) endGame(world, 'collapse', `第 ${yearOf(world.tick)} 年，空氣髒到看不見對面的房子，田裡什麼都長不出來，大家不得不放棄這片土地。`, world.smogEvent);
  else if (world.era === LAUNCH_ERA && world.tech >= ERAS[LAUNCH_ERA].techNeed && world.buildings.some(b => b.type === BUILDINGS.length - 1 && b.built))
    endGame(world, 'escape', `第 ${yearOf(world.tick)} 年，火箭從發射台升空，穿過玻璃球頂端，飛向書桌外面的世界。`, world.eraEvent);
}

// ===== 玩家介入 =====
// applyFateCommand：處理第 5 階段新增的玩家指令；回傳 false 表示不是這裡負責的指令。
export function applyFateCommand(world: World, cmd: Command): boolean {
  switch (cmd.type) {
    case 'temp':
      world.temp = Math.max(-10, Math.min(10, cmd.value));
      addEvent(world, 'temp', world.temp === 0 ? '恆溫旋鈕轉回正常。' : `恆溫旋鈕轉到 ${world.temp > 0 ? '+' : ''}${world.temp}°C，${world.temp < -3 ? '天氣變冷，田裡的作物長得慢。' : world.temp > 3 ? '天氣變熱，作物長得慢，空氣也更難變乾淨。' : '溫度變化不大。'}`);
      return true;
    case 'drain':
      for (let i = 0; i < CELLS; i++) if (world.kind[i] !== Kind.Pond && world.kind[i] !== Kind.Wall) world.w[i] = 0;
      addEvent(world, 'drain', '一根管子伸進玻璃球，把地上的積水全部抽乾了。');
      return true;
    case 'drop':
      world.granary.food += cmd.food; world.stats.foodDropped += cmd.food;
      world.wood += cmd.wood; world.stats.woodDropped += cmd.wood;
      if (world.wood > 0) world.woodOut = false;
      addEvent(world, 'drop', `天上掉下 ${cmd.food} 份糧食和 ${cmd.wood} 份柴，大家搬進穀倉和柴堆。`);
      return true;
    case 'spark': {
      const need = eraOf(world).techNeed || 20000;
      const gain = Math.max(200, (need / 5) | 0);
      world.tech += gain;
      const workers = world.residents.filter(r => r.alive && r.workplace >= 0);
      const who = workers.length ? workers[rndInt(world.rngAi, workers.length)].name : '一個孩子';
      addEvent(world, 'spark', `${who}夜裡看見玻璃外一道光，突然想通了一件事（研究 +${gain}）。`);
      return true;
    }
    case 'purify':
      world.pollution = Math.max(0, world.pollution - 300);
      addEvent(world, 'purify', `玻璃球頂端打開一道縫，新鮮空氣灌進來（汙染降到 ${world.pollution}）。`);
      return true;
    case 'invade':
      startInvasion(world, cmd.kind);
      return true;
  }
  return false;
}

// ===== 劇情事件卡：敵國來襲、外星人入侵 =====
const ERA_NEEDED: Record<'enemy' | 'alien', number> = { enemy: 3, alien: 4 };

function startInvasion(world: World, kind: 'enemy' | 'alien'): void {
  if (world.invasion || world.era < ERA_NEEDED[kind]) {
    addEvent(world, 'invade-no', world.invasion ? '已經有外敵在村子外面了。' : `現在是${eraOf(world).name}時代，還不會發生這件事。`);
    return;
  }
  const strength = kind === 'enemy' ? rndRange(world.rngWorld, 10000, 34000) : rndRange(world.rngWorld, 16000, 34000);
  // 守衛的集合點：敵國從東邊高台外圍來；飛碟降落在廣場南邊
  const point = kind === 'enemy' ? idx(74, 48) : idx(60, 56);
  const ev = addEvent(world, 'invade', kind === 'enemy'
    ? `第 ${yearOf(world.tick)} 年，鄰國的軍隊出現在東邊高台外，帶頭的人要求村子投降。`
    : `第 ${yearOf(world.tick)} 年，一架飛碟穿過玻璃球頂，降落在廣場南邊。`);
  world.invasion = { kind, start: world.tick, until: world.tick + INVASION_TICKS, strength, defense: 0, point, event: ev, guards: 0, refused: 0, fallen: 0 };
  const inv = world.invasion;
  for (const r of world.residents) {
    if (!r.alive || r.age < 16 || r.age > 60) continue;
    if (isGuard(world, r)) inv.guards++; else inv.refused++;
  }
  // 外星人：氣氛平和、空氣很乾淨、糧食充足時，雙方試著溝通（平常工廠的煙讓汙染在 20–80 之間，要淨化過才達得到）
  if (kind === 'alien' && world.tension < 100 && world.pollution < 15 && world.granary.food >= aliveCount(world) * 20) inv.strength = 0;
}

// isGuard：來襲時這位居民會不會出來守衛。緊張度越高、越餓，越多人選擇躲在家裡。用雜湊固定，不消耗亂數。
export function isGuard(world: World, r: Resident): boolean {
  const inv = world.invasion;
  if (!inv || !r.alive || r.age < 16 || r.age > 60) return false;
  const bar = (world.tension >> 1) + (world.granary.food === 0 ? 300 : 0);
  return hash2(r.id, inv.event, world.seed) >= bar;
}

// invasionPoint：守衛站的位置（集合點附近隨機一格，可以走的）。
export function invasionPoint(world: World): number {
  const inv = world.invasion!;
  const c = idx(cx(inv.point) + rndRange(world.rngAi, -3, 3), cy(inv.point) + rndRange(world.rngAi, -3, 3));
  return passable(world, c) && world.w[c] < 40 ? c : inv.point;
}

// guardHour：守衛守滿一小時：防守力依時代科技加成；有一點機率傷亡。
export function guardHour(world: World, r: Resident): void {
  const inv = world.invasion;
  if (!inv) return;
  inv.defense += 1 + world.era * 2;
  if (inv.strength > 0 && rndInt(world.rngAi, 1000) < 3) { inv.fallen++; killResident(world, r, '戰死'); }
}

// invasionHour：來襲期間每整點檢查是否結束；和平接觸在半天後就有結果。
function invasionHour(world: World): void {
  const inv = world.invasion!;
  if (inv.strength === 0 && world.tick - inv.start >= INVASION_TICKS / 2) {
    world.invasion = null;
    endGame(world, 'contact', `飛碟上的訪客和村民在廣場上比手畫腳了半天。村子這時氣氛平和（緊張度 ${world.tension}）、空氣乾淨（汙染 ${world.pollution}）、存糧充足，訪客留下一份星圖後離開，玻璃球從此不再孤單。`, inv.event);
    return;
  }
  if (world.tick < inv.until) return;
  world.invasion = null;
  const ratio = inv.defense / Math.max(1, inv.strength);
  const why = [`${inv.guards} 人出來守衛`];
  if (inv.refused > inv.guards / 3) why.push(`${inv.refused} 人因為${world.granary.food === 0 ? '餓著肚子' : '氣氛緊張'}躲在家裡`);
  if (inv.fallen) why.push(`${inv.fallen} 人戰死`);
  why.push(`守了一天累積防守力 ${inv.defense}，對方約 ${inv.strength}`);
  const reason = why.join('，') + '。';
  if (ratio >= 1) {
    world.tension = Math.max(0, world.tension - 200);
    addEvent(world, 'repelled', `擋住了！${reason}${inv.kind === 'enemy' ? '鄰國軍隊撤退。' : '飛碟升空離開。'}`, inv.event);
  } else if (inv.kind === 'enemy' && ratio >= 0.6) {
    endGame(world, 'occupied', `沒擋住。${reason}鄰國軍隊進駐，村子從此換了旗子。`, inv.event);
  } else {
    endGame(world, 'destroyed', `沒擋住。${reason}${inv.kind === 'enemy' ? '軍隊放火燒了整個村子。' : '飛碟的光束掃過之處什麼都沒留下。'}`, inv.event);
  }
}

// lastOf：最近一筆某種事件的編號（找不到回傳 -1）。
function lastOf(world: World, kind: string): number {
  for (let k = world.events.length - 1; k >= 0; k--) if (world.events[k].kind === kind) return world.events[k].id;
  return -1;
}
