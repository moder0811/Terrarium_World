import { HOUSE_COST, PUBLICS, RENOVATE_COST } from './city.ts';
import { countFields, hourOf, timeLabel } from './env.ts';
import { BUILDINGS, ERAS, profession, yearOf } from './era.ts';
import { aliveCount, ENDINGS } from './fate.ts';
import { AREA_NAMES, MINUTES_PER_TICK, TICKS_PER_DAY, type ChronicleEvent, type World } from './types.ts';

// 畫面需要的居民資料（只讀）。
export interface ResidentView {
  id: number; name: string; age: number; x: number; y: number;
  act: number; moving: boolean; carry: number; load: number; loadKind: number; looking: boolean;
  hunger: number; energy: number; social: number; jobId: number; target: number; home: number;
  workplace: number; prof: string; skill: number; alive: boolean;
}

// Worker 每次推進完送給畫面的快照。地圖類資料是複製品，可以用 transfer 零拷貝傳過去。
export interface Snapshot {
  tick: number;
  time: string;
  hour: number;
  minuteOfDay: number;
  raining: boolean;
  stormMm: number;
  w: Int32Array;
  m: Int32Array;
  crop: Int32Array;
  foot: Int32Array;
  tree: Int32Array;       // 每棵樹的可砍量（畫樹的大小）
  h: Int32Array;          // 地面高度（挖排水溝後會變）
  residents: ResidentView[];
  wood: number;
  dryHouses: number;      // 水缸見底的戶數
  tendedFields: number;   // 今天有人照顧的田數
  ditchPlan: number;
  food: number;
  inTransit: number;
  stats: World['stats'];
  areas: { name: string; growing: number; ripe: number; dead: number; empty: number; wet: number; lost: number }[];
  jobs: { id: number; kind: string; cell: number; assignee: number }[];
  newEvents: ChronicleEvent[];
  era: number;
  eraName: string;
  tech: number;           // 這個時代累積的研究點
  techNeed: number;       // 進入下一個時代需要的研究點（最後一個時代為 0）
  workers: number;        // 在工作場所上班的人數
  population: number;
  pollution: number; temp: number; tension: number;
  invasion: { kind: 'enemy' | 'alien'; point: number; progress: number; guards: number } | null;
  ending: { kind: string; title: string; text: string; year: number } | null;
  statues: string[];      // 立了雕像的發明人名字
  births: number; deaths: number;
  buildings: { type: number; name: string; era: number; cell: number; door: number; progress: number; cost: number; built: boolean }[];
  lots: { cell: number; door: number; started: boolean; progress: number; cost: number; built: boolean }[]; // 民房建地（第 6 階段）
  houses: { cell: number; door: number; style: number; variant: number; renov: number }[]; // 已蓋好的民房（renov：改建進度 0..1，-1 表示沒在改建）
  publics: { type: number; name: string; cell: number; door: number; started: boolean; progress: number; built: boolean }[];
  paved: Uint8Array;      // 道路鋪面等級（0 泥土、1 碎石、2 石板、3 柏油）
}

// makeSnapshot：從世界取出畫面要的資料；sinceEvent 之後的事件才放進 newEvents。
export function makeSnapshot(world: World, sinceEvent: number): Snapshot {
  return {
    tick: world.tick,
    time: timeLabel(world.tick),
    hour: hourOf(world.tick),
    minuteOfDay: (world.tick % TICKS_PER_DAY) * MINUTES_PER_TICK,
    raining: world.tick < world.storm.until,
    stormMm: world.storm.mmPerHour,
    w: world.w.slice(), m: world.m.slice(), crop: world.crop.slice(), foot: world.foot.slice(),
    tree: world.tree.slice(), h: world.h.slice(),
    wood: world.wood, dryHouses: world.houses.filter(h => h.water === 0).length,
    tendedFields: world.tended.reduce((n, t) => n + (t > world.tick ? 1 : 0), 0), ditchPlan: world.ditchPlan.length,
    residents: world.residents.map(r => ({
      id: r.id, name: r.name, age: r.age, x: r.x, y: r.y, act: r.act, moving: r.moving, carry: r.carry, load: r.load, loadKind: r.loadKind,
      looking: r.lookUntil > world.tick, hunger: r.hunger, energy: r.energy, social: r.social,
      jobId: r.jobId, target: r.target, home: r.home,
      workplace: r.workplace, prof: profession(world, r), skill: r.skill, alive: r.alive,
    })),
    food: world.granary.food,
    inTransit: world.residents.reduce((s, r) => s + r.carry, 0),
    stats: structuredClone(world.stats),
    areas: AREA_NAMES.map((name, a) => ({ name, ...countFields(world, a), lost: world.stats.lost[a] })),
    jobs: world.jobs.map(j => ({ ...j })),
    newEvents: world.events.filter(e => e.id > sinceEvent),
    era: world.era, eraName: ERAS[world.era].name, tech: world.tech, techNeed: ERAS[world.era].techNeed,
    workers: world.residents.filter(r => r.alive && r.workplace >= 0).length,
    population: aliveCount(world), pollution: world.pollution, temp: world.temp, tension: world.tension,
    invasion: world.invasion && { kind: world.invasion.kind, point: world.invasion.point, guards: world.invasion.guards,
      progress: (world.tick - world.invasion.start) / Math.max(1, world.invasion.until - world.invasion.start) },
    ending: world.ending && { kind: world.ending.kind, title: ENDINGS[world.ending.kind], text: world.ending.text, year: yearOf(world.ending.tick) },
    statues: world.inventors.map(id => world.residents[id].name),
    births: world.stats.births, deaths: world.stats.deaths,
    buildings: world.buildings.map(b => ({ ...b, name: BUILDINGS[b.type].name, era: BUILDINGS[b.type].era, cost: BUILDINGS[b.type].cost })),
    lots: world.lots.map(l => ({ cell: l.cell, door: l.door, started: l.started, progress: l.progress, cost: HOUSE_COST, built: l.house >= 0 })),
    houses: world.houses.map(h => ({ cell: h.cell, door: h.door, style: h.style, variant: h.variant, renov: h.renov < 0 ? -1 : h.renov / RENOVATE_COST })),
    publics: world.publics.map(p => ({ ...p, name: PUBLICS[p.type].name, progress: p.progress / PUBLICS[p.type].cost })),
    paved: world.paved.slice(),
  };
}
