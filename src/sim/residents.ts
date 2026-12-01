import { addEvent, cropYield, hourOf, POND_LEVEL } from './env.ts';
import { guardHour, invasionPoint, isGuard } from './fate.ts';
import { constructionSites, hasPublic, PUBLIC_MARKET, SITE_STEP, siteValid } from './city.ts';
import { atWork, BUILD_WOOD, buildingSites, buildStep, BUILDINGS, eraOf, finishShiftHour } from './era.ts';
import { findNearest, findPath, octile } from './path.ts';
import { rndRange } from './rng.ts';
import {
  Act, CELLS, CROP_DEAD, CROP_EMPTY, CROP_RIPE, FP, GRID, Kind, SLOW_STEP, TICKS_PER_HOUR,
  type ActId, type Job, type Resident, type World,
} from './types.ts';
import { cx, cy, idx, passable } from './world.ts';

// 步行速度改由時代表決定（石器時代每 tick 400/256 格，約 1.56 格；道路、推車、腳踏車讓後面的時代走得更快）；逃命時快六成。
// [舊代碼備查 2026-12-01] 第 3 階段是固定常數；第 4 階段各時代交通工具不同，改查 ERAS[era].speed。
// const SPEED = 400;
// const FLEE_SPEED = 640;
// 每種行動到達後要做多久，單位是「10 遊戲分鐘」，實際 tick 數再乘上 SLOW_STEP
const DURATION: Record<number, number> = Object.fromEntries(Object.entries({
  [Act.Eat]: 3, [Act.Harvest]: 3, [Act.Sow]: 2, [Act.Deliver]: 1, [Act.Chat]: 8, [Act.Wander]: 4, [Act.Flee]: 0, [Act.Sleep]: 0,
  [Act.Chop]: 4, [Act.Fetch]: 1, [Act.Dig]: 4, [Act.Haul]: 1, [Act.Tend]: 3, [Act.Work]: 6, [Act.Build]: 6, [Act.Defend]: 6, [Act.Shelter]: 6,
}).map(([k, v]) => [k, v * SLOW_STEP]));

export const cellOf = (r: Resident) => ((r.y / FP) | 0) * GRID + ((r.x / FP) | 0);

// ===== 工作看板 =====
const jobAt = new Int32Array(CELLS);

// removeJob：撤下一張工作單；領了這張單的居民改回閒置。
function removeJob(world: World, job: Job): void {
  world.jobs.splice(world.jobs.indexOf(job), 1);
  if (job.assignee >= 0) {
    const r = world.residents[job.assignee];
    if (r.jobId === job.id) { r.jobId = -1; if (JOB_ACT[job.kind] === r.act) r.act = Act.Idle; }
  }
}

// 工作種類表（表驅動）：對應的行動、優先分數、最多容許腳下多深的水還願意去做
// 蓋民房（house）和蓋工作場所（build）是同一個動作，只是工作單指向的對象不同
const JOB_ACT: Record<Job['kind'], ActId> = { harvest: Act.Harvest, sow: Act.Sow, chop: Act.Chop, fetch: Act.Fetch, dig: Act.Dig, tend: Act.Tend, build: Act.Build, house: Act.Build, renovate: Act.Build, public: Act.Build };
const JOB_PRIORITY: Record<Job['kind'], number> = { harvest: 100, dig: 90, fetch: 70, build: 60, public: 58, house: 55, renovate: 52, sow: 50, chop: 40, tend: 20 };
const JOB_MAX_WATER: Record<Job['kind'], number> = { harvest: 60, sow: 60, chop: 60, fetch: 60, dig: 100, tend: 40, build: 60, house: 60, renovate: 60, public: 60 };
const MAX_TEND = 200;                      // 同時開放的照顧田工作單上限
const TEND_DAYS = 1;                       // 照顧一次的效果維持幾天（每天都要照顧，人手越多收成越好）
const WOOD_TARGET = 200;   // 柴堆低於這個量就派人去砍柴
// 同時開放的工作單上限：依 200 人的村子調整（上限太低時上午會有一百多人沒事做）
const MAX_CHOP = 12, MAX_DIG = 16;
const BUILD_WOOD_TARGET = 60; // 有建築在施工時，柴堆的目標量再加這麼多（施工每個工時用 3 份）

// jobValid：工作單是否還有意義（例如成熟的作物已經爛了、樹已經被砍了）。
function jobValid(world: World, job: Job): boolean {
  const c = world.crop[job.cell];
  switch (job.kind) {
    case 'harvest': return c >= CROP_RIPE;
    case 'sow': return (c === CROP_EMPTY || c === CROP_DEAD) && world.w[job.cell] <= 20;
    case 'chop': return world.tree[job.cell] >= 60;
    case 'fetch': return world.houses[job.house].water < 34;
    case 'dig': return world.kind[job.cell] === Kind.Ground;
    case 'tend': return c >= 0 && c < CROP_RIPE && world.tended[job.cell] <= world.tick;
    case 'build': return !world.buildings[job.house].built;
    case 'house': case 'renovate': case 'public': return siteValid(world, job.kind, job.house);
  }
}

// postJobs：每小時巡一次：田（收割、播種）、柴堆（砍柴）、各戶水缸（打水）、淹水後的排水溝（挖溝），失效的單撤掉。
export function postJobs(world: World): void {
  const { crop, w, kind } = world;
  for (const job of [...world.jobs]) {
    if (!jobValid(world, job)) { removeJob(world, job); continue; }
    if (job.assignee >= 0 && world.residents[job.assignee].jobId !== job.id) job.assignee = -1;
  }
  jobAt.fill(0);
  for (const job of world.jobs) jobAt[job.cell] = job.id;
  for (let i = 0; i < CELLS; i++) {
    if (kind[i] !== Kind.Field || jobAt[i]) continue;
    const c = crop[i];
    if (c >= CROP_RIPE) world.jobs.push({ id: world.nextJobId++, kind: 'harvest', cell: i, assignee: -1, house: -1 });
    else if ((c === CROP_EMPTY || c === CROP_DEAD) && w[i] <= 20) world.jobs.push({ id: world.nextJobId++, kind: 'sow', cell: i, assignee: -1, house: -1 });
  }

  // 砍柴：柴堆加上正在搬的柴不到目標量，就挑離柴堆最近的成樹發單
  const count = (k: Job['kind']) => world.jobs.reduce((n, j) => n + (j.kind === k ? 1 : 0), 0);
  const woodComing = world.residents.reduce((n, r) => n + (r.loadKind === 1 ? r.load : 0), 0);
  let chops = count('chop');
  const sites = constructionSites(world);
  const building = world.buildings.some(b => !b.built && BUILDINGS[b.type].era <= world.era) || sites.length > 0;
  const target = WOOD_TARGET + (building ? BUILD_WOOD_TARGET : 0);
  if (world.wood + woodComing + chops * CHOP_YIELD < target && chops < MAX_CHOP) {
    const trees: number[] = [];
    for (let i = 0; i < CELLS; i++) if (kind[i] === Kind.Tree && world.tree[i] >= 60 && !jobAt[i]) trees.push(i);
    const pile = world.woodpile.door;
    trees.sort((a, b) => octile(a, pile) - octile(b, pile) || a - b);
    for (const t of trees) {
      if (chops >= MAX_CHOP) break;
      world.jobs.push({ id: world.nextJobId++, kind: 'chop', cell: t, assignee: -1, house: -1 }); chops++;
    }
  }

  // 打水：水缸低於 24 份的人家（一天用 18、一趟挑 12），一戶一張單（工作地點是井邊）
  world.houses.forEach((h, hi) => {
    if (h.water >= 24 || world.jobs.some(j => j.kind === 'fetch' && j.house === hi)) return;
    world.jobs.push({ id: world.nextJobId++, kind: 'fetch', cell: world.well.door, assignee: -1, house: hi });
  });

  // 施工：到了該時代、還沒蓋好的建築，在地基四周可以站的格子各發一張單；柴不夠一個工時就先不發
  world.buildings.forEach((b, k) => {
    if (b.built || BUILDINGS[b.type].era > world.era || world.wood < BUILD_WOOD) return;
    for (const c of buildingSites(world, b, i => passable(world, i))) {
      if (jobAt[c]) continue;
      world.jobs.push({ id: world.nextJobId++, kind: 'build', cell: c, assignee: -1, house: k });
      jobAt[c] = world.nextJobId - 1;
    }
  });
  // 第 6 階段的工地（新房、改建、公共建築）：每個工地四周可以站的格子各發一張單（和工作場所同一套做法）。
  // 改建的拆除階段不用柴，所以沒柴時也照樣發單；用柴的工時在 SITE_STEP 裡沒柴就不推進。
  for (const site of sites) {
    for (const c of buildingSites(world, { type: -1, cell: site.cell, door: site.door, progress: 0, built: false }, i => passable(world, i))) {
      if (jobAt[c]) continue;
      world.jobs.push({ id: world.nextJobId++, kind: site.kind, cell: c, assignee: -1, house: site.index });
      jobAt[c] = world.nextJobId - 1;
    }
  }

  // 挖排水溝：低地田開始積水之後，大家記得要挖溝；之後每天都會繼續挖，直到預定線挖完
  if (world.areas[0].floodEvent >= 0) {
    let digs = count('dig');
    for (const c of world.ditchPlan) {
      if (digs >= MAX_DIG) break;
      if (kind[c] !== Kind.Ground || jobAt[c] || w[c] > JOB_MAX_WATER.dig) continue;
      world.jobs.push({ id: world.nextJobId++, kind: 'dig', cell: c, assignee: -1, house: -1 }); digs++;
    }
  }
}

// 照顧田：挑還在生長、照顧效果已過期、沒泡水的田，依格子編號發單（固定順序，確定性）
export function postTendJobs(world: World): void {
  let tends = world.jobs.reduce((n, j) => n + (j.kind === 'tend' ? 1 : 0), 0);
  if (tends >= MAX_TEND) return;
  jobAt.fill(0);
  for (const job of world.jobs) jobAt[job.cell] = job.id;
  const start = (world.tick * 37) % CELLS; // 每小時從不同位置開始掃，避免總是同一區的田先被照顧
  for (let k = 0; k < CELLS && tends < MAX_TEND; k++) {
    const i = (start + k) % CELLS;
    const c = world.crop[i];
    if (world.kind[i] !== Kind.Field || jobAt[i] || c < 0 || c >= CROP_RIPE || world.tended[i] > world.tick || world.w[i] > 40) continue;
    world.jobs.push({ id: world.nextJobId++, kind: 'tend', cell: i, assignee: -1, house: -1 }); tends++;
  }
}

const CHOP_YIELD = 5;     // 一棵成樹砍下 5 份柴
const FETCH_AMOUNT = 12;  // 一趟挑 12 份水（一戶一天的用量）

// ===== 居民每 tick =====
// updateResidents：依編號順序更新每位居民（固定順序是確定性的一部分）。
export function updateResidents(world: World): void {
  for (const r of world.residents) if (r.alive) tickResident(world, r);
}

function tickResident(world: World, r: Resident): void {
  // 需求隨時間變化：每 10 遊戲分鐘更新一次（數值以 10 分鐘為單位調好，和 tick 長度無關）
  if (world.tick % SLOW_STEP === 0) {
    r.hunger = Math.min(1000, r.hunger + 5);
    // 家裡水缸見底的人睡不好，體力恢復少三分之一
    if (r.act === Act.Sleep && !r.moving) r.energy = Math.min(1000, r.energy + (world.houses[r.home].water > 0 ? 12 : 8));
    else r.energy = Math.max(0, r.energy - 3);
    if (!(r.act === Act.Chat && !r.moving)) r.social = Math.min(1000, r.social + 3);
  }

  if (r.lookUntil > world.tick) return; // 正在抬頭看玻璃外，手邊的事先停下

  const cell = cellOf(r);
  if (world.w[cell] > 120 && r.act !== Act.Flee && world.tick >= r.fleeRetry) startFlee(world, r, cell);
  if (r.act === Act.Idle) decide(world, r, cell);
  if (r.act === Act.Idle) return;
  if (r.moving) move(world, r); else work(world, r);
}

// startFlee：腳下積水太深，放下工作往最近的乾地跑；手上的作物不放。
function startFlee(world: World, r: Resident, cell: number): void {
  releaseJob(world, r);
  // 「乾地」放寬成水深 4 公分以下：大雨時平地都有一層積水，要求完全乾的地方幾乎找不到
  const dry = findNearest(world, cell, i => world.w[i] < 40 && world.kind[i] !== Kind.Pond, 800);
  if (dry < 0) { r.fleeRetry = world.tick + TICKS_PER_HOUR; return; } // 找不到就先撐著，一小時後再找
  go(world, r, Act.Flee, dry, cell);
  if (world.fleeLogged !== world.lastStormEvent) {
    world.fleeLogged = world.lastStormEvent;
    const deep = Math.round(world.w[cell] / 10);
    const text = r.carry > 0
      ? `${r.name}腳下的水淹到 ${deep} 公分，抱著 ${r.carry} 份麥子往高處跑。`
      : r.loadKind === 2 ? `${r.name}挑著水桶涉過 ${deep} 公分深的水，往高處跑。`
      : `${r.name}踩進 ${deep} 公分深的水裡，丟下農具往高處跑。`;
    addEvent(world, 'flee', text, world.lastStormEvent);
  }
}

function releaseJob(world: World, r: Resident): void {
  if (r.jobId < 0) return;
  const job = world.jobs.find(j => j.id === r.jobId);
  if (job) job.assignee = -1;
  r.jobId = -1;
}

// go：設定行動與目的地並尋路；走不到就維持閒置。
function go(world: World, r: Resident, act: ActId, target: number, from: number): boolean {
  const path = findPath(world, from, target);
  if (!path) { r.act = Act.Idle; return false; }
  r.act = act; r.target = target; r.path = path; r.pathIdx = 0;
  r.moving = path.length > 0;
  r.doLeft = r.moving ? 0 : DURATION[act];
  return true;
}

// decide：效用評分（utility AI）。每個可做的事打一個分數，分數最高的就去做。
// 分數的意思：越急越高。餓 = 飢餓值 + 300；晚上睡覺固定 1200；手上有作物要先送進穀倉 2500。
// 這樣不用替每個人寫劇本，每個人因為需求不同就會做不同的事。自學關鍵字：utility AI、needs-based AI。
function decide(world: World, r: Resident, cell: number): void {
  const hour = hourOf(world.tick);
  const era = eraOf(world);
  const night = hour >= era.sleepHour || hour < 5; // 入睡時間隨時代變晚（石器、農耕 9 點，工業 10 點，現代 11 點）
  let best = -1, bestAct: ActId = Act.Idle, bestTarget = -1;
  let bestJob: Job | null = null;
  const consider = (score: number, act: ActId, target: number, job: Job | null = null) => {
    if (score > best) { best = score; bestAct = act; bestTarget = target; bestJob = job; }
  };

  if (r.carry > 0) consider(2500, Act.Deliver, world.granary.door);
  if (r.load > 0) consider(2400, Act.Haul, r.loadKind === 1 ? world.woodpile.door : world.houses[r.loadTo].door);
  const home = world.houses[r.home].door;
  if (night) consider(1200, Act.Sleep, home);
  else if (hour >= era.sleepHour - 2) consider(300 + ((1000 - r.energy) >> 1), Act.Sleep, home);
  else if (r.energy < 150) consider(1100, Act.Sleep, home);
  if (r.hunger >= 350 && world.granary.food > 0) consider(r.hunger + 300, Act.Eat, world.granary.door);
  // 外敵來襲：願意出來的大人去集合點守衛，其他人躲在家裡（分數比睡覺高，但比快餓死低）
  if (world.invasion) {
    if (isGuard(world, r)) consider(1500, Act.Defend, invasionPoint(world));
    else consider(1450, Act.Shelter, home);
  }

  // 下午 4 點以後不再領新的田裡工作，扛著收成的人天黑前才回得到穀倉
  // 上班時間：去工作場所，分數 640，比領田裡的工作高、比肚子餓（飢餓 35% 以上 = 650 起跳）低
  const working = atWork(world, r);
  if (working) consider(640, Act.Work, world.buildings[r.workplace].door);
  if (r.age >= 14 && hour >= 6 && hour < 16 && !working) {
    let jobBest = -1e9, pick: Job | null = null;
    for (const job of world.jobs) {
      if (job.assignee >= 0 || world.w[job.cell] > JOB_MAX_WATER[job.kind]) continue;
      const s = JOB_PRIORITY[job.kind] - ((octile(cell, job.cell) / 10) | 0);
      if (s > jobBest) { jobBest = s; pick = job; }
    }
    if (pick) consider(600 + jobBest, JOB_ACT[(pick as Job).kind], (pick as Job).cell, pick);
  }
  if (r.social >= 400) {
    // 市集蓋好以後，單號的人傍晚去市集聊天、雙號的人照舊去廣場（用編號分，不多抽亂數）
    const market = hasPublic(world, PUBLIC_MARKET) && (r.id & 1) === 1 ? world.publics.find(x => x.type === PUBLIC_MARKET)! : null;
    const p = market ? market.door : world.plaza;
    let spot = idx(cx(p) + rndRange(world.rngAi, -2, 2), cy(p) + rndRange(world.rngAi, -2, 2));
    if (!passable(world, spot)) spot = p; // 市集門口旁邊可能是牆或別的建築，站不進去就站在門口
    consider((r.social >> 1) + (hour >= 17 && hour < era.sleepHour ? 300 : 0), Act.Chat, spot);
  }
  if (best < 120) {
    // 沒什麼急事就在家附近走走
    for (let t = 0; t < 6; t++) {
      const hx = cx(home) + rndRange(world.rngAi, -8, 8), hy = cy(home) + rndRange(world.rngAi, -8, 8);
      const c = idx(hx, hy);
      if (hx >= 0 && hy >= 0 && hx < GRID && hy < GRID && passable(world, c) && world.w[c] < 20 && world.kind[c] !== Kind.Field) { consider(120, Act.Wander, c); break; }
    }
  }
  if (best < 0) return;
  if (!go(world, r, bestAct, bestTarget, cell)) {
    // 走不到（路被水擋住或太遠）：原地站 10 分鐘再重新決定，不要每個 tick 都重算一次尋路
    r.act = Act.Wander; r.moving = false; r.path = []; r.pathIdx = 0; r.doLeft = SLOW_STEP * 2;
    return;
  }
  if (bestJob) { (bestJob as Job).assignee = r.id; r.jobId = (bestJob as Job).id; }
}

// move：沿路徑往下一格中心走。積水會拖慢腳步，扛東西也會慢一點。
// 一個 tick 的步行量（budget）走到格子中心還有剩，就接著往下一格走，不會浪費。
function move(world: World, r: Resident): void {
  const speed = eraOf(world).speed;
  let budget = r.act === Act.Flee ? (speed * 8) / 5 | 0 : speed;
  if (r.carry > 0 || r.load > 0) budget = (budget * 4) / 5 | 0;
  budget = ((budget * 256) / (256 + world.w[cellOf(r)] * 2)) | 0;
  for (let guard = 0; budget > 0 && r.moving && guard < 4; guard++) {
    const next = r.path[r.pathIdx];
    const tx = cx(next) * FP + FP / 2, ty = cy(next) * FP + FP / 2;
    const dx = tx - r.x, dy = ty - r.y;
    const diag = dx !== 0 && dy !== 0;
    const s = diag ? (budget * 181) >> 8 : budget; // 斜走時每軸乘 1/√2 ≈ 181/256
    const mx = Math.max(-s, Math.min(s, dx)), my = Math.max(-s, Math.min(s, dy));
    r.x += mx; r.y += my;
    const used = Math.max(Math.abs(mx), Math.abs(my));
    budget -= diag ? ((used * 256) / 181) | 0 : used;
    const c = cellOf(r);
    if (c !== r.lastCell) { world.foot[c] = Math.min(4000, world.foot[c] + 16); r.lastCell = c; }
    if (r.x !== tx || r.y !== ty || used === 0) break; // 還沒走到這格中心：這個 tick 的步行量用完了
    r.pathIdx++;
    if (r.pathIdx >= r.path.length) { r.moving = false; r.path = []; r.pathIdx = 0; r.doLeft = DURATION[r.act]; }
  }
  // [舊代碼備查 2026-12-01] 原本每個 tick 只走到下一格中心就停，剩下的步行量直接丟掉，
  // 實際速度只有設定的一半左右（扛麥子走 22 格要遊戲內 7 小時，晚上 11 點還有十幾個人在送貨）。改成剩餘步行量接著走下一格。
  // const next = r.path[r.pathIdx];
  // const tx = cx(next) * FP + FP / 2, ty = cy(next) * FP + FP / 2;
  // const dx = tx - r.x, dy = ty - r.y;
  // const s = dx !== 0 && dy !== 0 ? (sp * 181) >> 8 : sp;
  // r.x += Math.max(-s, Math.min(s, dx)); r.y += Math.max(-s, Math.min(s, dy));
  // if (r.x === tx && r.y === ty) { r.pathIdx++; if (r.pathIdx >= r.path.length) { ...抵達... } }
}

// work：到達目的地後做事；做完就回到閒置，下個 tick 重新決定。
function work(world: World, r: Resident): void {
  const hour = hourOf(world.tick);
  if (r.act === Act.Sleep) {
    // 早上 5 點到中午、體力六成以上就起床；白天補眠要睡到體力滿。傍晚睡下的人一路睡到隔天早上。
    if ((hour >= 5 && hour < 12 && r.energy >= 600) || (hour >= 12 && hour < 19 && r.energy >= 1000)) r.act = Act.Idle;
    // [舊代碼備查 2026-12-01] 原本 5–21 點體力六成以上就起床；但 19–20 點睡覺分數又比較高，
    // 結果傍晚的人每個 tick 在「躺下」與「起床」之間來回切換。
    // if (hour >= 5 && hour < 21 && r.energy >= 600) r.act = Act.Idle;
    return;
  }
  if (r.doLeft > 0) { r.doLeft--; if (r.doLeft > 0) return; }
  const g = world.granary;
  switch (r.act) {
    case Act.Eat:
      // 沒柴煮飯只能吃冷的，吃了比較不飽
      if (g.food > 0) { g.food--; world.stats.eaten++; world.stats.dayEaten++; r.hunger = Math.max(0, r.hunger - (world.wood > 0 || eraOf(world).electric ? 400 : 300)); }
      break;
    case Act.Harvest: {
      const job = world.jobs.find(j => j.id === r.jobId);
      r.jobId = -1;
      if (job) world.jobs.splice(world.jobs.indexOf(job), 1);
      const c = world.crop[r.target];
      if (c >= CROP_RIPE) {
        const qty = cropYield(c, eraOf(world).yieldBonus);
        world.crop[r.target] = CROP_EMPTY;
        r.carry = qty; world.stats.harvested += qty;
        go(world, r, Act.Deliver, g.door, r.target);
        return;
      }
      break;
    }
    case Act.Sow: {
      const job = world.jobs.find(j => j.id === r.jobId);
      r.jobId = -1;
      if (job) world.jobs.splice(world.jobs.indexOf(job), 1);
      const c = world.crop[r.target];
      if ((c === CROP_EMPTY || c === CROP_DEAD) && world.w[r.target] <= 20) world.crop[r.target] = 0;
      break;
    }
    case Act.Deliver:
      g.food += r.carry; world.stats.delivered += r.carry; world.stats.dayDelivered += r.carry; r.carry = 0;
      break;
    case Act.Chat:
      r.social = Math.max(0, r.social - 500);
      break;
    case Act.Chop: {
      const job = takeJob(world, r);
      if (world.tree[r.target] >= 60) {
        world.tree[r.target] = 0; world.stats.woodCut += CHOP_YIELD;
        r.load = CHOP_YIELD; r.loadKind = 1; r.loadTo = -1;
        go(world, r, Act.Haul, world.woodpile.door, r.target);
        return;
      }
      void job;
      break;
    }
    case Act.Fetch: {
      const job = takeJob(world, r);
      if (job) {
        r.load = FETCH_AMOUNT; r.loadKind = 2; r.loadTo = job.house;
        go(world, r, Act.Haul, world.houses[job.house].door, r.target);
        return;
      }
      break;
    }
    case Act.Dig: {
      takeJob(world, r);
      if (world.kind[r.target] === Kind.Ground) {
        world.kind[r.target] = Kind.Ditch;
        world.h[r.target] = Math.max(POND_LEVEL - 100, world.h[r.target] - 250); // 挖下 25 公分，但不低於池塘水位以下 10 公分
        world.stats.ditches++;
        if (world.stats.ditches === 1) addEvent(world, 'ditch', `${r.name}在河灣田的田埂挖下第一段排水溝。`, world.areas[0].floodEvent, 0);
        if (world.stats.ditches === world.ditchPlan.length) addEvent(world, 'ditch', `河灣田的排水溝全部挖好了，共 ${world.ditchPlan.length} 格。下次大雨，田裡的水會退得比較快。`, -1, 0);
      }
      break;
    }
    case Act.Tend:
      takeJob(world, r);
      if (world.crop[r.target] >= 0 && world.crop[r.target] < CROP_RIPE) world.tended[r.target] = world.tick + TEND_DAYS * 720;
      break;
    case Act.Work:
      finishShiftHour(world, r);
      break;
    case Act.Defend:
      guardHour(world, r);
      break;
    case Act.Build: {
      const job = takeJob(world, r);
      if (job) (job.kind === 'build' ? buildStep : SITE_STEP[job.kind as keyof typeof SITE_STEP])(world, job.house, r);
      break;
    }
    case Act.Haul:
      if (r.loadKind === 1) world.wood += r.load;
      else if (r.loadKind === 2) { const h = world.houses[r.loadTo]; h.water = Math.min(40, h.water + r.load); world.stats.waterFetched += r.load; }
      r.load = 0; r.loadKind = 0; r.loadTo = -1;
      if (world.wood > 0) world.woodOut = false;
      break;
  }
  r.act = Act.Idle;
}

// takeJob：完成工作時把自己的工作單從看板上拿掉，回傳那張單（可能已被撤掉而回傳 undefined）。
function takeJob(world: World, r: Resident): Job | undefined {
  const job = world.jobs.find(j => j.id === r.jobId);
  r.jobId = -1;
  if (job) world.jobs.splice(world.jobs.indexOf(job), 1);
  return job;
}

// shakeResidents：玻璃球被搖晃，所有人停下來抬頭看；睡著的人也會醒來走到門口。
export function shakeResidents(world: World): void {
  for (const r of world.residents) {
    r.lookUntil = world.tick + 6; // 6 tick ≈ 1× 時 5 秒：夠看清楚抬頭的動作，又不會拖太久
    if (r.act === Act.Sleep && !r.moving) r.act = Act.Idle;
  }
}
