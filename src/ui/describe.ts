import type { ResidentView, Snapshot } from '../sim/snapshot.ts';
import { Act, AREA_NAMES, CROP_DEAD } from '../sim/types.ts';

// doingText：用一句話說明居民「現在在做什麼、為什麼」，資料全部來自模擬狀態，不是隨便編的台詞。
export function doingText(r: ResidentView, s: Snapshot, area: Int8Array): string {
  const pct = (v: number) => Math.round(v / 10) + '%';
  const job = s.jobs.find(j => j.id === r.jobId);
  const areaName = area[r.target] >= 0 ? AREA_NAMES[area[r.target]] : '田裡';
  if (r.looking) return '玻璃球在晃，停下手邊的事，抬頭看外面。';
  switch (r.act) {
    case Act.Sleep: return r.moving ? `天黑了，回家睡覺（體力 ${pct(r.energy)}）。` : `在家睡覺，體力恢復到 ${pct(r.energy)}。`;
    case Act.Eat: return r.moving ? `肚子餓（飢餓 ${pct(r.hunger)}），去穀倉吃飯。` : '在穀倉門口吃飯。';
    case Act.Harvest: return `${r.moving ? '去' : '正在'}${areaName}收割成熟的麥子（工作單 #${job?.id ?? r.jobId}）。`;
    case Act.Sow: {
      const dead = s.crop[r.target] === CROP_DEAD;
      return `${r.moving ? '去' : '正在'}${areaName}${dead ? '清掉爛掉的作物、重新播種' : '播種'}（工作單 #${job?.id ?? r.jobId}）。`;
    }
    case Act.Deliver: return `扛著 ${r.carry} 份麥子送進穀倉。送到之前，這些麥子記在「運送中」。`;
    case Act.Chat: return r.moving ? `想找人說話（${pct(r.social)}），走去廣場火堆。` : '在火堆邊和大家聊天。';
    case Act.Flee: return `腳下積水太深，往高處跑${r.carry ? `，手上還抱著 ${r.carry} 份麥子` : ''}。`;
    case Act.Wander: return '沒什麼急事，在家附近走走。';
    case Act.Chop: return r.moving ? '柴堆快不夠了，去砍柴。' : '正在砍樹。';
    case Act.Fetch: return r.moving ? '有人家的水缸快空了，去井邊打水。' : '在井邊打水。';
    case Act.Dig: return r.moving ? '去河灣田的田埂挖排水溝。' : '正在挖排水溝，下次大雨田裡的水才退得快。';
    case Act.Tend: return r.moving ? `去${areaName}除草澆水。` : `在${areaName}除草澆水，今天這塊田會長得比較快。`;
    case Act.Work: return r.moving ? `走去${s.buildings[r.workplace]?.name ?? '工作場所'}上班。` : `在${s.buildings[r.workplace]?.name ?? '工作場所'}裡做事，研究點一點一點累積（已累積 ${r.skill} 小時經驗）。`;
    case Act.Build: return r.moving ? '去工地幫忙蓋新建築。' : '在工地扛柴、釘木頭，每做一個工時用掉 3 份柴。';
    case Act.Defend: return r.moving ? '外敵來了，趕去集合點守衛。' : '站在集合點守衛，盯著外面的動靜。';
    case Act.Shelter: return r.moving ? '外敵來了，躲回家裡。' : '躲在家裡等外面安靜下來。';
    case Act.Haul: return r.loadKind === 1 ? `扛著 ${r.load} 份柴回柴堆。` : `挑著 ${r.load} 份水送回家。`;
    default: return '正在想下一件事要做什麼。';
  }
}

// whyText：補一句「為什麼不是做別的」，讓決策看得懂。
export function whyText(r: ResidentView, s: Snapshot): string {
  if (r.carry > 0) return '手上有收成時，送進穀倉的優先順序最高。';
  if (r.load > 0) return '手上的柴或水要先送到，才會去做別的事。';
  if (r.act === Act.Defend || r.act === Act.Shelter) return '緊張度越高、越餓，越多人選擇躲在家裡；願意出來的大人去守衛。';
  if (r.act === Act.Work) return `上班時間是 ${s.era >= 3 ? '9 到 17' : s.era === 2 ? '7 到 18' : '6 到 16'} 點，上班的分數比田裡的工作高、比肚子餓低。`;
  if (r.act === Act.Build) return '工作看板的優先順序：收割 > 挖溝 > 打水 > 施工 > 播種 > 砍柴 > 照顧田。';
  if (r.act === Act.Chop || r.act === Act.Fetch || r.act === Act.Dig || r.act === Act.Tend)
    return '工作看板的優先順序：收割 > 挖溝 > 打水 > 播種 > 砍柴 > 照顧田，同分時挑離自己近的。';
  if (r.act === Act.Sleep) return s.hour >= 21 || s.hour < 5 ? '晚上 9 點到清晨 5 點，睡覺的分數最高。' : '體力太低，先回家休息。';
  if (r.act === Act.Eat) return '飢餓超過 35% 就會想吃飯，越餓分數越高。';
  if (r.act === Act.Harvest || r.act === Act.Sow) return '早上 6 點到下午 4 點會到工作看板領離自己最近的工作；收割比播種優先。';
  if (r.act === Act.Chat) return '想說話的需求累積到 40% 以上，傍晚特別想去廣場。';
  if (r.act === Act.Flee) return '站的地方積水超過 12 公分，會放下工作先逃到乾地。';
  if (r.age < 14) return '小孩不用下田。';
  return '目前沒有更急的需求，也沒有能領的工作。';
}
