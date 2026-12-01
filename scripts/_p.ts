import { createWorld, getStatic, runTicks, hashWorld } from '../src/v2/sim/world.ts';
import { TICKS_PER_YEAR } from '../src/v2/sim/consts.ts';
import { yearOf } from '../src/v2/sim/city.ts';
const st = getStatic(); const w = createWorld(1);
console.log('sites', st.town.sites.length, 'growth', st.town.sites.filter(s => s.era0 > 0).length);
for (const y of [1955, 1965, 1985, 1995, 1997]) {
  const t0 = performance.now(); runTicks(w, (y - 1945) * TICKS_PER_YEAR - w.tick + 1);
  const hist = [-2, -1, 0, 1, 2, 3, 4].map(k => w.style.filter(v => v === k).length);
  console.log(yearOf(w.tick), 'era', w.era, 'style[-2..4]', hist.join(' '), 'renov', w.renov.filter(Boolean).length, 'maxFloors', Math.max(...w.floors), 'park', w.parkDone, 'ms', (performance.now() - t0).toFixed(0));
}
console.log(hashWorld(w));
