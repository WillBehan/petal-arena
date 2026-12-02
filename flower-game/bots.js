// ---------- Bots: computer-controlled flowers ----------
// A bot is a normal player that lives on the server instead of in a browser. Every tick it
// decides what to "press" (where to move, attack, defend) and the game treats those inputs
// exactly like a real player's - same speed, same petals, same rules. The only exception:
// for now bots never hurt other flowers (server.js checks `p.bot` for that).
//
// How a bot plays:
//  1. It picks a goal build from config/builds.json (better-ranked builds more often).
//  2. It starts with healing and Heavies (the "Starter"), then plays whichever build it can
//     fill best right now: its goal, the goal's easier stepping-stone build, or the
//     Killing Strat in Medium. Slots it can't fill yet use stand-in petals.
//  3. It farms the mobs most likely to drop the petals it's missing, in the best zone it's
//     allowed in for its level, picks up every drop and sells the junk.
//  4. It heals when hurt, runs when low, dodges Hornet missiles and fights off anything
//     chasing it. How well it does all this depends on its skill.
const fs = require('fs'), path = require('path');

module.exports = function createBots(api) {
  const { S, MOBS, PETALS, RANK, players, mobs, drops, projectiles, zoneBounds, MAP_W, MAP_H } = api;
  const DT = 1 / S.tickRate, TAU = Math.PI * 2, AHEAD = 1;
  const BS = Object.assign({ count: 1, names: [] }, S.bots || {});
  const CFG = JSON.parse(fs.readFileSync(path.join(__dirname, 'config', 'builds.json'), 'utf8'));
  const rand = (a, b) => a + Math.random() * (b - a);
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const angDiff = (a, b) => ((b - a + Math.PI) % TAU + TAU) % TAU - Math.PI;
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const has = t => !!PETALS[t];
  const isHeal = t => !!(PETALS[t] && (PETALS[t].heal || PETALS[t].healPerSec));
  const HEAVYISH = new Set(['heavy', 'rock', 'heaviest']);
  const ZONES = S.map.zones.map(z => z.name);
  const zoneIdxAt = x => { for (let i = 0; i < ZONES.length; i++) if (x < zoneBounds[ZONES[i]][1]) return i; return ZONES.length - 1; };

  // ---------- Builds ----------
  // Families, with any petal that isn't in this game (e.g. Iris Missile in the version without it) left out
  const FAM = {};
  for (const [k, f] of Object.entries(CFG.families)) FAM[k] = { petals: f.petals.filter(has), standIns: f.standIns.filter(has), heal: !!f.heal };
  function norm(name, b, kind) {
    const slots = b.slots.filter(f => FAM[f] && FAM[f].petals.length + FAM[f].standIns.length);
    const healSlots = slots.filter(f => FAM[f].heal).length;
    // Every build gets about 2 Roses' worth of healing: in the loadout, or on the bench to swap in
    const heal = b.heal === 'bench' || healSlots === 0 ? 'bench' : 'equipped';
    return { name, kind, slots, heal, style: b.style || 'farm', weight: b.weight || 1, bench: (b.bench || []).filter(f => FAM[f]), stepping: b.stepping, tactic: b.tactic };
  }
  const STEP = {}, GOALS = [];
  for (const [n, b] of Object.entries(CFG.steppingStones)) STEP[n] = norm(n, b, 'step');
  for (const [n, b] of Object.entries(CFG.goals)) GOALS.push(norm(n, b, 'goal'));

  // Which slots of a build to use when you only have n slots: healing first (up to 2),
  // then the rest in the build's order. They stay in the build's order on the flower.
  function slotsFor(build, n) {
    const idx = build.slots.map((f, i) => i);
    const heals = idx.filter(i => FAM[build.slots[i]].heal), rest = idx.filter(i => !FAM[build.slots[i]].heal);
    const pick = build.heal === 'equipped' ? [...heals.slice(0, 2), ...rest, ...heals.slice(2)] : [...rest, ...heals];
    return pick.slice(0, n).sort((a, b) => a - b);
  }
  // A rough "how good is this petal in general" for filling spare slots and choosing what to sell
  const RVAL = { common: 1, unusual: 2, rare: 3, epic: 4, legendary: 5, unique: 6 };
  const petalValue = t => (RVAL[PETALS[t].rarity] || 1) + (isHeal(t) ? 0.5 : 0) + (t === 'basic' ? -1 : 0);

  // Players spread copies of the same petal evenly around the ring (wing, faster, wing, faster...)
  // rather than bunching them (faster, faster, wing, wing, wing), so the ring hits evenly.
  function spreadOut(out) {
    const n = out.length, left = {};
    for (const t of out) left[t] = (left[t] || 0) + 1;
    const res = [];
    for (let i = 0; i < n; i++) {
      const prev = res[i - 1], first = res[0];
      const opts = Object.keys(left).filter(t => left[t] > 0).sort((x, y) => left[y] - left[x]);
      // most copies left first, not the same as the one before it (or, for the last slot, the first one)
      const pick = opts.find(t => t !== prev && !(i === n - 1 && t === first)) || opts.find(t => t !== prev) || opts[0];
      res.push(pick === 'null' ? null : pick); left[pick]--;
    }
    return res;
  }
  // Fill a build's slots from what the bot owns. Returns the loadout (in build order), a score
  // (how complete it is) and what's still missing.
  function assign(build, n, inv, forceHeal, farm) {
    const pool = {};
    for (const t of inv) pool[t] = (pool[t] || 0) + 1;
    const take = t => { if (pool[t] > 0) { pool[t]--; return true; } return false; };
    let order = slotsFor(build, n);
    const fams = order.map(i => build.slots[i]);
    const out = Array(order.length).fill(null), qual = Array(order.length).fill(0), missing = [];
    // priority: healing slots first, then left to right
    const pri = fams.map((f, k) => k).sort((a, b) => (FAM[fams[b]].heal ? 1 : 0) - (FAM[fams[a]].heal ? 1 : 0) || a - b);
    for (const k of pri) {                                  // 1) the real petals
      const f = FAM[fams[k]];
      for (let j = 0; j < f.petals.length; j++) if (take(f.petals[j])) { out[k] = f.petals[j]; qual[k] = 1 - 0.04 * j; break; }
    }
    for (const k of pri) if (!out[k]) {                     // 2) stand-ins
      const f = FAM[fams[k]];
      for (let j = 0; j < f.standIns.length; j++) if (take(f.standIns[j])) { out[k] = f.standIns[j]; qual[k] = 0.45 - 0.07 * j; break; }
    }
    for (let k = 0; k < out.length; k++) {                  // what to farm for this slot
      const f = FAM[fams[k]];
      if (out[k] !== f.petals[0]) missing.push({ fam: fams[k], have: out[k], upgrade: f.petals.includes(out[k]) });
    }
    const left = Object.entries(pool).flatMap(([t, c]) => Array(c).fill(t)).sort((a, b) => petalValue(b) - petalValue(a));
    for (let k = 0; k < out.length; k++) if (!out[k] && left.length) { out[k] = left.shift(); qual[k] = 0.1; }   // 3) best spare
    // A clearly better petal it owns but the build doesn't call for (say an Epic Cactus while
    // playing Twin Faster) takes the place of the weakest petal - the build is still built
    // around it. Up to ~40% of the slots; healing stays at 2.
    const SKIP = new Set(['yinYang', 'antennae']);                      // these change how the build works
    const spares = left.filter(t => !SKIP.has(t) && PETALS[t].rarity !== 'unique');
    let swaps = Math.max(1, Math.floor(out.length * 0.4));
    while (swaps-- > 0 && spares.length) {
      const healsIn = out.filter(t => t && isHeal(t)).length;
      let weakest = -1, ww = 1e9;
      for (let k = 0; k < out.length; k++) {
        if (!out[k] || (isHeal(out[k]) && healsIn <= 2)) continue;
        const w = petalValue(out[k]) + (qual[k] >= 0.9 ? 0.5 : 0);
        if (w < ww) { ww = w; weakest = k; }
      }
      const best = spares[0];
      if (weakest < 0 || petalValue(best) - ww < 1.5) break;
      left.splice(left.indexOf(best), 1); spares.shift();
      left.push(out[weakest]); out[weakest] = best; qual[weakest] = Math.max(qual[weakest], 0.6);
    }
    // Builds that keep healing on the bench: while healing, Roses go in the last slots
    if (forceHeal) {
      const heals = left.filter(isHeal).slice(0, 2);
      for (let h = 0; h < heals.length; h++) { const k = out.length - 1 - h; if (k >= 0 && !isHeal(out[k])) out[k] = heals[h]; }
    }
    // Farming mobs at good health: more than 1 healing petal just slows the farming down, so the
    // extra ones go to the bench for damage petals it owns (they come back for a fight or to heal)
    if (farm) {
      const healAt = out.map((t, k) => (t && isHeal(t) ? k : -1)).filter(k => k >= 0).sort((x, y) => petalValue(out[y]) - petalValue(out[x]));
      for (const k of healAt.slice(1)) {
        const i = left.findIndex(t => !isHeal(t) && t !== 'basic' && !SKIP.has(t) && PETALS[t].rarity !== 'unique');
        if (i < 0) break;
        const t = left.splice(i, 1)[0]; left.push(out[k]); out[k] = t;
      }
    }
    // spare slots past the build's length
    while (out.length < n && left.length) out.push(left.shift());
    const score = qual.reduce((a, q, k) => a + q * (FAM[fams[k]].heal ? 1.4 : 1), 0);
    return { out: spreadOut(out), score, missing };
  }

  // ---------- Skill ----------
  // 0.1 = brand new player, 1 = very good. Everything about how a bot plays scales with it.
  function makeSkill(s = rand(0.4, 1), aggr = rand(0, 1)) {             // (no real beginners: the outer zones need some skill)
    return {
      s, aggr,                           // aggr: 0 = avoids fights, 1 = picks fights it might lose (not tied to skill)
      mood: aggr > 0.75 ? 'aggressive' : aggr > 0.45 ? 'bold' : aggr > 0.2 ? 'cautious' : 'timid',
      label: s > 0.8 ? 'expert' : s > 0.55 ? 'good' : s > 0.3 ? 'okay' : 'beginner',
      reaction: 0.6 - 0.45 * s,          // seconds before it notices changes
      aimErr: (1 - s) * 40,              // how far off it stands from the ideal spot (px)
      angNoise: (1 - s) * 0.3,           // wobble in its steering (radians)
      dodge: 0.35 + 0.6 * s,            // chance to sidestep a Hornet missile it sees coming
      flee: 0.2 + 0.1 * s,              // only runs below this much health, and only from a swarm
      heal: 0.55 - 0.15 * s,             // takes a healing break below this (good players keep farming while Roses work)
      sloppy: (1 - s) * 0.25,            // chance to forget to attack for a moment
      equipT: 2.5 - 1.5 * s,             // how often it rethinks its loadout (s)
      actionT: 0.7 - 0.45 * s,           // time per petal swap / sell (s)
      shotTol: 0.12 + (1 - s) * 0.5,     // how well it times Missile / Dandelion shots (radians)
      pull: 1 + Math.round(s * 3),       // how many aggressive mobs it's happy to take on at once
    };
  }

  // ---------- Making bots ----------
  const NAMES = BS.names.length ? BS.names : ['Petal Pusher', 'Daisy Chain', 'Sprout Scout', 'Mari Gold', 'Pollen Pal', 'Bloom Boom',
    'Thorny', 'Stem Cell', 'Bud Buddy', 'Lily Pad', 'Tulip Trip', 'Fern Ando', 'Rosie Posie', 'Sunny Seed', 'Leaf Me Alone',
    'Petalgeist', 'Vine Dining', 'Bee Friend', 'Nectar Hector', 'Clover Rover', 'Poppy Seed', 'Orchid Ace', 'Root Toot', 'Blossom Possum'];
  const bots = [];
  // ---------- Head start (only for the bots there when the server starts) ----------
  // The first bots are spread over the zones (4 in each with 16 bots) at random levels from 1 to 45.
  // Instead of handing them petals, each one quickly "lives" its run on paper: level by level it
  // farms the zone it would be in (mobs picked like it picks them in game: worth more points per
  // second, more often), every kill rolls that mob's real drop chances from mobs.json, and it keeps
  // or sells what it finds the same way it does in game (selling gives points too). Deaths happen
  // now and then, like for a player: the best petals are lost and it drops back to 3/4 of its level.
  // So what it spawns with matches what a bot of that level would really have.
  const XPM = (S.leveling && S.leveling.xpMultiplier) || 1;
  const SIM_DEATHS = (BS.simDeathsPerLevel ?? 0.06);                    // chance per level of dying on the way
  function simPool(zone) {
    const list = [];
    for (const [type, def] of Object.entries(MOBS)) {
      const z = def.zones && def.zones[zone]; if (!z || type === 'square') continue;
      const n = (z[0] + z[1]) / 2 * (def.spawnChance ?? 1); if (n <= 0) continue;
      const { pts, hp } = mobPoints(type);
      list.push({ type, w: n * Math.sqrt(pts / Math.max(1, hp)) });
    }
    return list;
  }
  const POOLS = {};
  function simKill(type, got, depth = 0) {
    const def = MOBS[type]; let xp = 0;
    const times = def.segments || 1;
    for (let k = 0; k < times; k++) {
      xp += (def.xp || 0) * XPM;
      for (const [t, c] of Object.entries(def.drops || {})) if (PETALS[t] && PETALS[t].rarity !== 'unique' && Math.random() < c * (PETALS[t].rarity === 'epic' ? (BS.simEpicScale ?? 0.75) : 1)) got.push(t);   // (bots start with a few fewer Epics)
    }
    if (def.releases && depth < 2) for (const [t, n] of Object.entries(def.releases)) for (let i = 0; i < n; i++) xp += simKill(t, got, depth + 1);
    if (def.queenAt && MOBS.queenAnt && depth < 2) xp += simKill('queenAnt', got, depth + 1);
    return xp;
  }
  function simLife(p, target) {
    const b = p.brain, cap = () => api.slotCount(level) + S.flower.benchSlots;
    let level = 1, xp = 0, inv = [];
    const fake = { brain: b, get level() { return level; }, petals: [], bench: [] };
    const sync = () => { fake.petals = inv.map(t => ({ type: t })); fake.bench = []; };
    const gain = v => { xp += v; while (xp >= api.xpForLevel(level)) { xp -= api.xpForLevel(level); level++; } };
    // keep what the current and goal builds use, ~2 Roses + spares, never sell Legendaries; sell the rest
    const tidy = () => {
      sync(); b.active = chooseActive(fake);
      const n = api.slotCount(level), keep = {}, need = t => { keep[t] = (keep[t] || 0) + 1; };
      assign(b.active, n, inv).out.forEach(t => t && need(t));
      const goalUse = {}; assign(b.goal, 8, inv).out.forEach(t => { if (t) goalUse[t] = (goalUse[t] || 0) + 1; });
      for (const [t, c] of Object.entries(goalUse)) keep[t] = Math.max(keep[t] || 0, c);
      const heals = inv.filter(isHeal).sort((x, y) => petalValue(y) - petalValue(x)).slice(0, killish(b) ? 6 : 4);
      heals.forEach(t => { if ((keep[t] || 0) < heals.filter(h => h === t).length) need(t); });
      const kept = [], sold = [];
      for (const t of [...inv].sort((x, y) => petalValue(y) - petalValue(x))) {
        if (keep[t] > 0) { keep[t]--; kept.push(t); }
        else if (PETALS[t].rarity === 'legendary') kept.push(t);
        else sold.push(t);
      }
      // still too many: sell the least valuable (not Legendaries)
      while (kept.length > cap()) { const i = kept.map((t, i) => i).filter(i => PETALS[kept[i]].rarity !== 'legendary').pop(); if (i == null) break; sold.push(kept.splice(i, 1)[0]); }
      inv = kept;
      for (const t of sold) if (t !== 'basic') gain((PETALS[t].trashXp || 0) * XPM);
    };
    let deathsLeft = 3, lastLevel = 1, guard = 0;
    while (level < target && guard++ < 60000) {
      const zone = api.zoneForLevel(level), pool = POOLS[zone] || (POOLS[zone] = simPool(zone));
      if (!pool.length) break;
      let r = Math.random() * pool.reduce((a, o) => a + o.w, 0), pick = pool[0];
      for (const o of pool) if ((r -= o.w) <= 0) { pick = o; break; }
      const got = []; gain(simKill(pick.type, got));
      inv.push(...got);
      if (got.length || guard % 20 === 0) tidy();
      if (level > lastLevel) {
        for (let L = lastLevel; L < level; L++) if (deathsLeft > 0 && L >= 8 && Math.random() < SIM_DEATHS) {
          // died: the 3 best petals are gone, back to 3/4 of the level
          deathsLeft--; inv.sort((x, y) => petalValue(y) - petalValue(x)); inv.splice(0, 3);
          level = Math.max(1, Math.floor(level * 0.75)); xp = 0; break;
        }
        lastLevel = level;
      }
    }
    level = Math.min(level, target);
    tidy();
    const n = api.slotCount(level), load = assign(b.active, n, inv).out.slice(0, n);
    const left = [...inv]; for (const t of load) { const i = left.indexOf(t); if (t && i >= 0) left.splice(i, 1); }
    return { level, petals: load.map(t => t || 'basic'), bench: left.sort((x, y) => petalValue(y) - petalValue(x)).slice(0, S.flower.benchSlots) };
  }
  // A bot can be in a zone from a bit before it would be overleveled in the zone before
  // (e.g. "?" from level 33), up to where it's overleveled in that zone
  const ZLO = [1, 10, 22, 33], ZHI = [14, 29, 44, 45];
  function headStart(p, zi, level) {
    const lo = ZLO[zi] ?? 33, hi = ZHI[zi] ?? 45;
    const target = level ? clamp(level, lo, hi) : Math.floor(rand(lo, hi + 1));
    const r = simLife(p, target);
    return { level: r.level, zone: ZONES[Math.min(zi, ZONES.length - 1)], petals: r.petals, bench: r.bench };
  }
  // ---------- The Boss ----------
  // One extra bot on top of the normal ones: "The Boss (I own you)". The best player on the
  // server (expert at fighting flowers and mobs), always spawns above everyone on the leaderboard
  // in ?, with a strong fighting-and-farming loadout and one Legendary. It never starts a fight;
  // hit it and it fights back hard. It comes back 30 s after dying, back on top.
  const BOSS = BS.boss || {};
  const BOSS_NAME = BOSS.name || 'The Boss (I own you)';
  // Its loadout is different every server start: always an Epic Rose, one Legendary (Triple
  // Stinger, Triple Cactus, Legendary Peas or Legendary Web), another Rose and 2-3 Epics, the
  // rest good Rares, spread evenly around the ring
  const pick = a => a[Math.floor(Math.random() * a.length)];
  const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
  function bossLoadout(n) {
    const leg = pick(BOSS.legendaries || ['stingerLegendary', 'cactusLegendary', 'peasLegendary', 'webLegendary']);
    const epics = shuffle([...(BOSS.epics || ['heaviest', 'triplet', 'cactusEpic', 'peasEpic', 'irisMissile', 'yinYang'])]).slice(0, Math.random() < 0.5 ? 2 : 3);
    const rares = shuffle([...(BOSS.rares || ['wing', 'faster', 'salt', 'bubble', 'missile', 'wing', 'faster'])]);
    const out = ['roseEpic', leg, pick(['roseRare', 'rose']), ...epics];
    while (out.length < n) out.push(rares.pop() || 'wing');
    return spreadOut(out.slice(0, n));
  }
  let boss = null;
  function bossStart() {
    const top = Math.max(0, ...[...players.values()].filter(o => o !== boss && o.joined).map(o => o.level || 0));
    const level = Math.max(BOSS.level || 55, top + 3);
    return { level, zone: ZONES[ZONES.length - 1], petals: bossLoadout(api.slotCount(level)), bench: shuffle(['roseRare', 'wing', 'faster', 'rose', 'missile']).slice(0, S.flower.benchSlots) };
  }
  function addBoss() {
    const p = {
      id: api.nextId(), ws: { readyState: 3, send() {} }, bot: true, boss: true, name: BOSS_NAME, level: 1, xp: 0, score: 0, joined: true, dead: true,
      input: { angle: 0, mag: 0, attack: false, defend: false }, petalAngle: 0, petalRadius: S.petals.orbitRadius,
      petals: [], bench: [], ring: [], keep: [], hpMul: BOSS.hpMul ?? 1.25,
    };
    const skill = makeSkill(1, 0.95); skill.mob = makeSkill(1, 0.95);
    const g = GOALS.find(x => x.style === 'hybrid') || GOALS[0];
    p.brain = { skill, boss: true, fixed: true, provoked: {}, band: rand(0.2, 0.8), bornT: api.gameNow(), goal: g, active: g, mode: 'wander', thinkT: 0, equipT: 0, actT: 0,
      plan: null, dodge: new Map(), circle: 1, way: null, noise: 0, zoneT: 0, zone: ZONES.length - 1 };
    players.set(p.id, p);
    api.spawn(p, bossStart());
    bots.push(p); boss = p;
  }
  const recentNames = [];
  function addBot(zi, level, elite) {
    const used = new Set([...players.values()].map(p => p.name));
    const free = NAMES.filter(n => !used.has(n) && !recentNames.includes(n));   // (a new bot doesn't reuse the name of one that just left)
    const name = free.length ? free[Math.floor(Math.random() * free.length)] : `Bloom ${bots.length + 1}`;
    recentNames.push(name); if (recentNames.length > 12) recentNames.shift();
    const p = {
      id: api.nextId(), ws: { readyState: 3, send() {} }, bot: true, name, level: 1, xp: 0, score: 0, joined: true, dead: true,
      input: { angle: 0, mag: 0, attack: false, defend: false }, petalAngle: 0, petalRadius: S.petals.orbitRadius,
      petals: [], bench: [], ring: [], keep: [],
    };
    const skill = elite ? makeSkill(rand(0.8, 1)) : makeSkill();
    // Against mobs every bot plays close to expert level (kiting, pulling a few at a time, backing
    // off to heal); against flowers it keeps its own skill, so it's still beatable
    skill.mob = makeSkill(rand(0.85, 1), skill.aggr);
    p.brain = { skill, band: rand(0.1, 0.9), bornT: api.gameNow(), goal: pickGoal(null, skill), active: null, mode: 'wander', thinkT: 0, equipT: 0, actT: 0,
      plan: null, dodge: new Map(), circle: Math.random() < 0.5 ? 1 : -1, way: null, noise: 0, zoneT: 0, zone: 0 };
    players.set(p.id, p);
    api.spawn(p, zi == null ? null : headStart(p, zi, level));
    bots.push(p);
    return p;
  }
  // Goal: weighted pick; after a death it may switch to whatever it's now closest to
  // Each style sits somewhere between farming (0) and killing (1); a bot likes builds whose
  // style is close to its own aggression (0 = calm, 1 = aggressive)
  const STYLE = { farm: 0, 'lean-farm': 0.25, hybrid: 0.5, 'lean-kill': 0.75, kill: 1 };
  const styleW = (g, sk) => 0.1 + 1.9 * (1 - Math.abs(sk.aggr - (STYLE[g.style] ?? 0.5))) ** 4;
  function pickGoal(p, sk) {
    sk = sk || p.brain.skill;
    let list = GOALS.map(g => ({ g, w: g.weight * styleW(g, sk) }));
    if (p) { const inv = invOf(p); list = list.map(o => ({ g: o.g, w: o.w * (0.5 + assign(o.g, 8, inv).score / 8) })); }
    let r = Math.random() * list.reduce((a, o) => a + o.w, 0);
    for (const o of list) if ((r -= o.w) <= 0) return o.g;
    return list[0].g;
  }
  const invOf = p => [...p.petals.filter(Boolean).map(s => s.type), ...p.bench.filter(Boolean)];

  // ---------- Which build to play right now ----------
  function chooseActive(p) {
    const b = p.brain, inv = invOf(p), n = api.slotCount(p.level);
    const heals = inv.filter(isHeal).length, heavies = inv.filter(t => HEAVYISH.has(t)).length;
    // First things first: healing and Heavies
    if (p.level < 15 && (heals < 1 || heavies < 2)) return STEP['Starter'];
    // Farming builds (Twin Faster, Wing Faster) kill mobs much faster than the Killing Strat,
    // which is really for fighting flowers - so they're the usual in-between builds
    const ag = b.skill.aggr;                                            // aggressive bots favour the Killing Strat
    const cands = [[b.goal, 1.12], [STEP['Starter'], p.level < 15 ? 0.9 : 0.6], [STEP['Killing Strat'], 0.8 + 0.35 * ag],
      [STEP['Twin Faster'], 1.05 - 0.2 * ag], [STEP['Wing Faster'], 1.05 - 0.2 * ag]];
    if (b.goal.stepping && STEP[b.goal.stepping]) cands.push([STEP[b.goal.stepping], 1.0]);
    let best = null, bs = -1;
    for (const [build, bias] of cands) {
      const sc = assign(build, n, inv).score * bias * (build === b.active ? 1.08 : 1);   // a little stickiness
      if (sc > bs) { bs = sc; best = build; }
    }
    return best;
  }

  // Petals it wants, with how much it wants them
  function wanted(p) {
    const b = p.brain, inv = invOf(p), want = {};
    const add = (t, w) => { want[t] = (want[t] || 0) + w; };
    const plans = [[b.active || b.goal, 1, api.slotCount(p.level)], [b.goal, 0.7, 8]];
    for (const [build, w, n] of plans) {
      for (const m of assign(build, n, inv).missing) {
        const f = FAM[m.fam], hw = f.heal ? 1.3 : 1;
        if (m.upgrade) { const at = f.petals.indexOf(m.have); f.petals.slice(0, at).forEach(t => add(t, 0.3 * w)); }
        else f.petals.forEach((t, j) => add(t, w * hw * (j === 0 ? 1 : 0.8)));
      }
      for (const fam of build.bench) if (!FAM[fam].petals.some(t => inv.includes(t))) FAM[fam].petals.forEach(t => add(t, 0.5 * w));
    }
    if (inv.filter(isHeal).length < (killish(b) ? 5 : 3)) { add('rose', 1.2); add('roseRare', 1.2); add('roseEpic', 1.2); add('leaf', 0.6); }   // ~2 Roses + spares (more on a killing build)
    return want;
  }

  // ---------- Where to farm ----------
  // Points a mob is worth when killed (XP + what its drops sell for) and the health you have
  // to chew through. An Ant Hole counts the ants it lets out (~500 points in all), a
  // centipede all its segments - big targets mean no time lost walking between kills.
  const PTS = {};
  function mobPoints(type) {
    if (PTS[type]) return PTS[type];
    const def = MOBS[type];
    let pts = def.xp || 1;
    for (const [t, c] of Object.entries(def.drops || {})) if (PETALS[t]) pts += c * (PETALS[t].trashXp || 0);
    let hp = def.healthRange ? (def.healthRange[0] + def.healthRange[1]) / 2 : def.health;
    if (def.segments) { pts *= def.segments; hp *= def.segments; }
    if (def.releases) for (const [t, n] of Object.entries(def.releases)) { const a = mobPoints(t); pts += a.pts * n; hp += a.hp * n; }
    if (def.queenAt) { const q = mobPoints('queenAnt'); pts += q.pts; hp += q.hp; }
    return (PTS[type] = { pts, hp });
  }
  // How much damage per second its petals do (roughly; not every swing lands)
  function dpsOf(p) {
    let d = 0;
    for (const s of p.petals) { if (!s) continue; const def = PETALS[s.type]; d += (def.damage || 0) * (def.count || 1) / Math.max(0.25, def.reload); }
    return Math.max(10, d * 0.5);
  }
  // How good a mob is to farm: petals it wants + points per second (kill time + walk time)
  function mobValue(type, want, p, d = 400) {
    const def = MOBS[type];
    let v = 0;
    for (const [t, c] of Object.entries(def.drops || {})) if (PETALS[t] && want[t]) v += c * want[t] * 100;
    const { pts, hp } = mobPoints(type), dps = p ? p.brain.dps || 30 : 30;
    return v + pts / (hp / dps + d / 280 + 1.5) * 25;
  }
  // Mobs a bot shouldn't pick a fight with yet (it still fights back if they come for it)
  function tooRisky(p, m) {
    const def = MOBS[m.type], s = (p.brain.skill.mob || p.brain.skill).s, L = p.level + s * 8 - (killish(p.brain) ? 8 : 0);   // good players punch above their level; killing builds play it safe
    if (m.type === 'hornet' && L < 24) return true;
    if (m.type === 'spider' && L < 26) return true;
    if (m.type === 'antHole' && (L < 20 || p.hp < p.maxHp * 0.6)) return true;
    if (m.type === 'queenAnt' && L < 26) return true;
    if (m.type === 'evilCentipede' && L < 24) return true;
    if (m.type === 'beetle' && L < 18) return true;
    if (m.r > 90 && L < 34) return true;                                // Massive mobs
    if (m.type === 'cactus' && p.hp < p.maxHp * 0.5) return true;
    return false;
  }
  // Zones: bots move up with their level (Medium from 13, Hard from 28, "?" from 43), without
  // waiting until they're nearly overleveled. They only hold back if badly under-equipped for
  // the next zone, and only turn back when they have nothing to fight with at all.
  function gear(p) {
    const inv = invOf(p);
    return { heals: inv.filter(isHeal).length, good: inv.filter(t => RANK[PETALS[t].rarity] >= RANK.rare).length,
      fair: inv.filter(t => t !== 'basic').length };
  }
  function ready(p, i) {
    const g = gear(p);
    if (i <= 0) return true;
    if (i === 1) return g.heals >= 1 && g.fair >= 3;
    if (i === 2) return g.heals >= 2 && g.good >= 2;
    return g.heals >= 2 && g.good >= 4;
  }
  function strongFor(p, i) {
    const g = gear(p), basics = p.petals.filter(s => s && s.type === 'basic').length;
    const built = p.brain.active ? assign(p.brain.active, api.slotCount(p.level), invOf(p)).score / api.slotCount(p.level) : 0;
    if (i === 1) return g.heals >= 2 && basics === 0;
    if (i === 2) return p.level >= 20 && g.heals >= 2 && basics === 0 && (built >= 0.8 || g.good >= 5);
    return p.level >= 35 && g.heals >= 2 && basics === 0 && built >= 0.85 && g.good >= 6;
  }
  function chooseZone(p) {
    const lvlIdx = ZONES.indexOf(api.zoneForLevel(p.level)), here = zoneIdxAt(p.x);
    const ok = i => i >= 0 && !(S.map.zones[i].maxLevel !== null && p.level >= S.map.zones[i].maxLevel);   // not overleveled
    let z = lvlIdx;
    // Its petals count too: well equipped for the next zone (e.g. 2 Roses and no Basics left for
    // Medium, a finished build for Hard) -> it moves up early, whatever its level
    if (z + 1 < ZONES.length && strongFor(p, z + 1)) z = z + 1;
    if (!ready(p, z) && ok(z - 1)) {
      const g = gear(p), veryUnder = g.heals === 0 && g.good === 0;
      if (here < z || veryUnder) z = z - 1;                              // hold back (or, rarely, go back)
    }
    // Following where the players are (see zoneMix): a bot in a zone that needs bots stays and
    // farms there longer before moving up (until it's overleveled), and one in a crowded zone
    // moves up early if the next zone needs bots and it can cope there.
    if (z > here && here >= 0 && ok(here) && NEED[here] > 0.7 && NEED[z] < 0.3) z = here;
    // and one that's already further on than its level says (e.g. a level 38 bot in "?") stays
    // there while that zone isn't crowded, instead of going back
    else if (z < here && here >= 0 && ok(here) && NEED[here] > -0.7 && (ready(p, here) || p.level >= ZLO[here])) z = here;
    else if (z === here && z + 1 < ZONES.length && NEED[z] < -0.7 && NEED[z + 1] > 0.7 && ok(z + 1) && ready(p, z + 1) && p.level >= (S.map.zones[z].maxLevel || 99) - 4) z = z + 1;
    return z;
  }

  // Playing a build made for killing flowers (Stingers etc.) - these are weaker against mobs, so
  // the bot carries extra Roses and is more careful with mobs while playing one
  const killish = b => !!b.active && (b.active.name === 'Killing Strat' || b.active.style === 'kill' || b.active.style === 'lean-kill');

  // ---------- Loadout: equip, heal-swap and sell ----------
  function planLoadout(p) {
    const b = p.brain, n = api.slotCount(p.level);
    const forceHeal = b.healing && ((b.active || b.goal).heal === 'bench' || killish(b));   // killing builds swap spare Roses in to heal
    const farm = !forceHeal && !b.healing && !b.foe && b.mode !== 'flee' && p.hp >= p.maxHp * 0.7;
    b.plan = assign(b.active, n, invOf(p), forceHeal, farm).out;
  }
  // One action at a time, like a player clicking: a swap, or selling one petal
  function stepLoadout(p) {
    const b = p.brain, plan = b.plan; if (!plan) return false;
    // Bring in what the plan needs from the bench, into a slot holding something the plan doesn't
    // use. (It doesn't shuffle petals around inside the loadout - moved petals have to reload.)
    const nn = Math.min(plan.length, p.petals.length), needs = {};
    for (let i = 0; i < nn; i++) if (plan[i]) needs[plan[i]] = (needs[plan[i]] || 0) + 1;
    const ok = p.petals.map(sl => { if (sl && needs[sl.type] > 0) { needs[sl.type]--; return true; } return false; });
    for (let i = 0; i < nn; i++) {
      if (ok[i]) continue;
      const t = Object.keys(needs).find(x => needs[x] > 0 && p.bench.includes(x));
      if (!t) break;
      api.swapSlots(p, { row: 'e', i }, { row: 'b', i: p.bench.indexOf(t) }); return true;
    }
    // Sell anything it doesn't need straight away - selling drops is where most points come from.
    // Keeps: what its current build and goal build use, a couple of spare healing petals,
    // anything its build wants on the bench, and never sells Legendaries or Uniques.
    const n = api.slotCount(p.level), inv = invOf(p), keep = {};
    const need = t => { keep[t] = (keep[t] || 0) + 1; };
    assign(b.active, n, inv).out.forEach(t => t && need(t));
    const goalUse = {}; assign(b.goal, 8, inv).out.forEach(t => { if (t) goalUse[t] = (goalUse[t] || 0) + 1; });
    for (const [t, c] of Object.entries(goalUse)) keep[t] = Math.max(keep[t] || 0, c);
    for (const fam of [...(b.active.bench || []), ...(b.goal.bench || [])]) { const t = FAM[fam].petals.find(x => inv.includes(x)); if (t) need(t); }
    let heals = 0; for (const t of inv) if (isHeal(t)) heals++;
    const counts = {}; for (const t of inv) counts[t] = (counts[t] || 0) + 1;
    for (let i = 0; i < p.bench.length; i++) {
      const t = p.bench[i]; if (!t) continue;
      const d = PETALS[t];
      if (d.rarity === 'legendary' || d.rarity === 'unique') continue;
      if (counts[t] <= (keep[t] || 0)) continue;
      if (isHeal(t) && heals <= (killish(b) ? 6 : 4)) continue;              // ~2 Roses + spares (more on a killing build)
      api.trashSlot(p, { row: 'b', i }); return true;
    }
    // Always keep a bench spot free so it can pick up drops: if the bench is full of things
    // it's keeping, sell the least valuable one (never a Legendary or Unique)
    if (!p.bench.includes(null) && !p.petals.includes(null)) {
      const worst = p.bench.map((t, i) => ({ t, i })).filter(o => o.t && PETALS[o.t].rarity !== 'legendary' && PETALS[o.t].rarity !== 'unique')
        .sort((x, y) => petalValue(x.t) - petalValue(y.t))[0];
      if (worst) { api.trashSlot(p, { row: 'b', i: worst.i }); return true; }
    }
    return false;
  }

  // ---------- Fighting players ----------
  // A rough "how strong is this flower": health left (plus some for healing petals) times how
  // much damage its petals deal. A bot judges itself by its skill; a person counts as decent.
  function strength(o, skillF) {
    let dps = 0, heal = 0;
    for (const sl of o.petals || []) {
      if (!sl) continue; const d = PETALS[sl.type];
      dps += (d.damage || 0) * (d.count || 1) / Math.max(0.25, d.reload);
      if (d.heal) heal += d.heal * (d.count || 1); if (d.healPerSec) heal += d.healPerSec * 10;
    }
    return (o.hp + heal) * Math.max(5, dps) * skillF;
  }
  // How much a bot wants what a player is carrying: petals its builds need, and good petals in
  // general (0 = nothing it wants, up to ~0.3). Makes it bolder - but it still checks the odds.
  function loot(p, o) {
    const want = p.brain.want || {};
    let d = 0;
    for (const sl of o.petals || []) { if (!sl) continue; d += (want[sl.type] || 0) * 0.06 + Math.max(0, RANK[PETALS[sl.type].rarity] - RANK.unusual) * 0.03; }
    return Math.min(0.3, d);
  }
  const winChance = (p, o) => { const a = strength(p, 0.6 + 0.8 * p.brain.skill.s), b = strength(o, 1); return a / (a + b); };
  // How sure of winning it needs to be to fight: a timid bot only fights when it's 75% sure,
  // an aggressive one takes on fights it has only a ~15% chance of winning
  const fightBar = sk => 0.75 - 0.6 * sk.aggr;
  // How close a player has to get before it reacts (aggressive bots come from further away)
  const noticeRange = sk => 260 + 420 * sk.aggr;

  // ---------- Thinking ----------
  const VIEW = 1100;                                                    // how far a bot "sees"
  // How well a bot fights flowers depends a little on the zone: a bit worse in Medium, a touch
  // better in Hard, better again in ? (added to its skill; settings bots.zoneFightSkill)
  const ZFS = BS.zoneFightSkill || [0, -0.08, 0.04, 0.1];
  // All bots also fight flowers 15% better than their base skill (settings bots.fightBoost)
  const FB = BS.fightBoost ?? 1.15;
  function pvpSkill(b, zi) {
    const d = ZFS[zi] ?? 0;
    if (!d && FB === 1) return b.skill;
    b.skill.z = b.skill.z || {};
    return b.skill.z[zi] || (b.skill.z[zi] = Object.assign(makeSkill(clamp(b.skill.s * FB + d, 0.05, 1), b.skill.aggr), { mob: b.skill.mob }));
  }
  function think(p, now, live) {
    const b = p.brain, skP = pvpSkill(b, zoneIdxAt(p.x)), sk = b.skill.mob || b.skill, hp = p.hp / p.maxHp;   // sk: vs mobs, skP: vs flowers
    const near = [...mobs.values()].filter(m => !m.owner && Math.abs(m.x - p.x) < VIEW && Math.abs(m.y - p.y) < VIEW * 0.7);
    const threats = near.filter(m => m.target === p.id);
    b.attack = false; b.defend = false;

    // Hornet missiles: notices the ones heading at it and (maybe) sidesteps
    for (const s of projectiles.values()) {
      if (s.type !== 'hornetMissile' || b.dodge.has(s.id)) continue;
      const dx = p.x - s.x, dy = p.y - s.y, d = Math.hypot(dx, dy), v = Math.hypot(s.vx, s.vy) || 1;
      if (d > 420) continue;
      const along = (dx * s.vx + dy * s.vy) / v, miss = Math.abs(dx * s.vy - dy * s.vx) / v;
      if (along > 0 && miss < 55) {
        const ok = Math.random() < sk.dodge;
        b.dodge.set(s.id, ok);
        if (ok) { const side = (dx * s.vy - dy * s.vx) > 0 ? 1 : -1; b.dodgeDir = Math.atan2(s.vy, s.vx) + side * Math.PI / 2; b.dodgeUntil = now + 0.4; }
      }
    }
    if (b.dodge.size > 50) for (const id of b.dodge.keys()) if (!projectiles.has(id)) b.dodge.delete(id);

    // Healing break / running away
    // (a healing break that isn't working - e.g. no healing petals alive - ends after 30 s,
    // and it won't start another one for a while)
    if (b.healing && (hp >= 0.85 || now - b.healT > 30)) { if (hp < 0.85) b.noHealUntil = now + 25; b.healing = false; }
    const close = threats.filter(m => dist(m, p) < 450);
    const canHeal = !(b.noHealUntil > now);
    // Runs from: a swarm when hurt, anything when nearly dead, or a mob it's not ready for
    // (e.g. a Massive Beetle at a low level). One ordinary chaser it would rather fight - a
    // Beetle is about as fast as a flower, so running just gets it bitten from behind.
    // Bots clear out what follows them: they fight back, even taking some damage. They only run
    // when nearly dead and outnumbered, or from a Massive mob far too strong for them.
    // Fight or flight: how long to kill everything close vs how long it would survive their hits.
    // Running from something as fast as a flower (a Beetle) just gets it bitten from behind, so
    // it only runs from fights it would lose - a swarm, or a Massive mob it isn't ready for.
    const big = close.some(m => m.r > 60 && tooRisky(p, m) && m.hp > p.hp);
    const incoming = close.reduce((a, m) => a + (MOBS[m.type].damage || 10) * (dist(m, p) < m.r + 120 ? 1 : 0.4), 0);
    const killT = close.reduce((a, m) => a + m.hp, 0) / Math.max(15, b.dps || 20);
    // One or two chasers (like a Massive Beetle) get kited, the way players do it: circle them at
    // the far edge of petal reach with petals out, so they keep running into the petals and rarely
    // land a hit. That takes far less damage than standing still, so it's a fight it can win.
    // A real swarm still sends it running - and it can still get caught and die.
    const kiteable = close.length > 0 && close.length <= 2 && close.every(m => !MOBS[m.type].stationary) && hp > 0.4;
    const surviveT = p.hp / Math.max(1, incoming * (kiteable ? 0.45 : 1));
    // (mobs die one after another while it fights, so the damage coming in drops as it goes -
    // it takes roughly half of what all of them together would do over the whole fight)
    b.canWin = !close.length || killT < surviveT * (1.2 + 0.4 * sk.s);   // better players judge it better
    b.kiting = kiteable && b.canWin;
    if (close.length && (!b.canWin || (big && !kiteable)) && !(b.standUntil > now)) b.mode = 'flee';
    else if (b.mode === 'flee' && !threats.some(m => dist(m, p) < 650)) { b.mode = 'wander'; if (canHeal) { b.healing = true; b.healT = now; } }
    else if (!b.healing && canHeal && hp < sk.heal && !close.length) { b.healing = true; b.healT = now; }

    // Which zone to be in (rechecked every ~10 s), and what it wants
    if (now > b.zoneT) { b.want = wanted(p); b.zone = chooseZone(p); b.zoneT = now + 10; }
    const want = b.want || {};
    const myZone = zoneIdxAt(p.x), inZone = myZone === b.zone;

    b.target = null; b.goto = null; b.orbit = null;
    // A player close by? Fight if it thinks it can win (how sure it needs to be depends on how
    // aggressive it is), otherwise get away. Rechecked constantly, so a fight that turns bad
    // makes it run. Bots don't fight each other yet.
    let foe = null;
    b.ignore = b.ignore || {};
    for (const o of live) {
      if (o.bot || o === p || o.dead) continue;
      if (b.ignore[o.id] > now && !(b.hitBy === o.id && now - b.hitAt < 4)) continue;   // gave up on them recently (unless they're still hitting it)
      const d = dist(o, p), hitMe = b.hitBy === o.id && now - b.hitAt < 4;
      const reach = noticeRange(skP) + loot(p, o) * 800;                // notices players with good petals from further away
      if (d < reach || (hitMe && d < VIEW) || (b.foe === o.id && d < reach * 1.6)) {
        const foeHits = foe && b.hitBy === foe.id && now - b.hitAt < 4;   // whoever is hitting it comes first, then the closest
        if (!foe || (hitMe && !foeHits) || (hitMe === foeHits && d < dist(foe, p))) foe = o;
      }
    }
    // The Boss, after being killed: whoever killed it is the target, wherever they are on the map
    if (b.vengeance) {
      const v = players.get(b.vengeance);
      if (!v || !v.joined || v.dead) b.vengeance = null; else foe = v;
    }
    b.foeAct = null;
    if (foe) {
      const ch = winChance(p, foe), fighting = b.foe === foe.id && b.foeMode === 'fight';
      const hitMe = b.hitBy === foe.id && now - b.hitAt < 6;
      if (fighting || hitMe) {
        // already in it (or you started it): fights on while the odds are good enough for its temper
        b.foeMode = ch >= fightBar(skP) - (fighting ? 0.08 : 0) - loot(p, foe) * 0.5 ? 'fight' : 'run';
      } else {
        // You're just nearby. It only starts a fight when it's clearly stronger than you
        // (a super aggressive bot goes by its temper); if it would likely lose it keeps away,
        // otherwise it minds its own business
        // petals it wants make it bolder, but never reckless: it still wants a fair chance (a
        // Legendary Stinger is tempting, but its owner could kill it fast)
        const lure = loot(p, foe);
        const startBar = (p.olT || 0) > 0 ? 2 : skP.aggr > 0.85 ? fightBar(skP) - lure * 0.5 : Math.max(0.5, Math.max(0.72, fightBar(skP)) - lure);   // (never while overleveled)
        b.foeMode = ch >= startBar ? 'fight' : ch < 0.35 && dist(foe, p) < 320 ? 'run' : null;
      }
      // Knowing when to quit: a chase it can't finish or a fight turning dangerous - its zone is
      // too low for it (petals about to die), most petals reloading, getting hurt, the player
      // outrunning it, or no progress for a while. It drops it and leaves that player alone a bit.
      if (b.foeMode === 'fight') {
        if (!fighting) { b.pvpT = now; b.pvpFoeHp = foe.hp; }
        const ring = p.ring || [], loaded = ring.length ? ring.filter(([, q]) => q.alive).length / ring.length : 1;
        const tooLong = now - b.pvpT > 20 && foe.hp > b.pvpFoeHp * 0.85;
        const fleeing = now - b.pvpT > 6 && dist(foe, p) > noticeRange(skP) * 1.1;
        const spent = now - b.pvpT > 3 && loaded < 0.35;                 // most petals used up mid-fight
        if ((p.olT || 0) > 6 || spent || (hp < 0.45 && ch < 0.65) || tooLong || fleeing) {
          b.foeMode = dist(foe, p) < 300 ? 'run' : null;
          b.ignore[foe.id] = now + (spent && !tooLong && !fleeing ? 6 : 25);
        }
      }
      // Being chased (you hit it lately, or you're closing in on it) and it isn't fighting back:
      // getting away comes before farming or looting
      const closing = dist(foe, p) < 380 && ((foe.vx || 0) * (p.x - foe.x) + (foe.vy || 0) * (p.y - foe.y)) / (dist(foe, p) || 1) > 120;
      if (b.foeMode !== 'fight' && ((b.hitBy === foe.id && now - b.hitAt < 8) || closing)) b.foeMode = 'run';
      // being hit right now always gets a reaction: fight back or get away, never carry on farming
      if (!b.foeMode && b.hitBy === foe.id && now - b.hitAt < 4) b.foeMode = 'run';
      // Optional limit on how many bots go after the same player (settings: bots.maxChasers, 0 = off)
      if ((BS.maxChasers || 0) > 0 && b.foeMode === 'fight' && !fighting) {
        const chasers = bots.filter(o => o !== p && !o.dead && o.brain.foe === foe.id && o.brain.foeMode === 'fight').length;
        if (chasers >= BS.maxChasers) b.foeMode = b.hitBy === foe.id && now - b.hitAt < 6 ? 'run' : null;
      }
      // Bots hurt each other by accident. One that keeps getting hit by another bot's petals
      // (3 hits in 4 s) backs out of the fight for a few seconds and lets the other one have it.
      if ((b.botHits || []).filter(h => now - h < 4).length >= 3) b.botAvoidUntil = now + rand(4, 7);
      if (b.botAvoidUntil > now && b.foeMode === 'fight') b.foeMode = 'run';
      // The Boss never starts a fight. Hit it and it comes after you, for a good while, and doesn't
      // back off unless it's nearly dead
      if (b.boss) {
        if (hitMe) b.provoked[foe.id] = now + 45;
        // a bit more aggressive: hang around right next to it for a few seconds and it takes that
        // as a challenge
        b.nearT = b.nearT || {};
        if (dist(foe, p) < 320) { if (!b.nearT[foe.id]) b.nearT[foe.id] = now; if (now - b.nearT[foe.id] > 4) b.provoked[foe.id] = now + 30; } else b.nearT[foe.id] = 0;
        if (b.vengeance === foe.id) {
          // revenge is the goal, but it won't throw itself away: low on health or swamped by mobs,
          // it deals with that first, then comes back for you
          const swamped = threats.filter(m => dist(m, p) < m.r + 320).length >= 3;
          b.foeMode = hp < 0.35 ? 'run' : hp < 0.55 || swamped ? null : 'fight';
        } else b.foeMode = b.provoked[foe.id] > now ? 'fight' : null;
      }
      if (b.foeMode) { b.foe = foe.id; b.foeAct = foe; } else b.foe = null;
      b.chance = ch;
    } else { b.foe = null; b.foeMode = null; }

    // Staying alive comes first: about to die -> get away from whatever is hurting it
    const dying = hp < 0.2 + 0.1 * sk.s;
    if (dying && b.foeAct && b.foeMode === 'fight') {                   // no new or continued fights while nearly dead
      if (dist(b.foeAct, p) < 900) b.foeMode = 'run'; else { b.foeMode = null; b.foeAct = null; b.foe = null; }
    }
    const danger = [...close, ...(b.foeAct && dist(b.foeAct, p) < 700 ? [b.foeAct] : []), ...(b.hitBy && now - b.hitAt < 3 ? live.filter(o => o.id === b.hitBy) : [])];
    // (when nearly dead it still finishes off mobs it can clearly beat - running would be worse)
    const playerDanger = danger.some(o => o.joined);
    if (dying && danger.length && (playerDanger || !b.canWin || killT > surviveT * 0.5) && (playerDanger || !(b.standUntil > now))) { b.mode = 'flee'; b.foeAct = null; b.foeMode = null; b.fleeFrom = danger; }
    else b.fleeFrom = null;
    // Running forever from mobs that keep up just bleeds health and makes it easy pickings for a
    // flower nearby. Like a player, it turns and finishes them instead when one or two are still on
    // it after a few seconds, or when one is nearly dead anyway - kiting, petals out, Roses
    // working - and sticks with that for a while (it can still lose and die).
    if (b.mode === 'flee' && !playerDanger) {
      if (!b.fleeT) b.fleeT = now;
      const chasers = close.filter(m => !MOBS[m.type].stationary);
      if (chasers.length && chasers.length <= 2) {
        const weak = chasers.reduce((x, y) => (x.hp < y.hp ? x : y));
        const quick = weak.hp / Math.max(15, b.dps || 20) < 2.5;
        const stuck = now - b.fleeT > 4 && chasers.some(m => dist(m, p) < m.r + 300);
        if (quick || stuck) { b.mode = 'fight'; b.target = weak; b.kiting = true; b.standUntil = now + rand(6, 9); b.fleeFrom = null; b.fleeT = 0; }
      }
    } else if (b.mode !== 'flee') b.fleeT = 0;

    // A good drop close by beats chasing or fighting - unless it's in trouble (nearly dead,
    // something right on it) or the player it's fighting is about to die
    const grab = b.mode !== 'flee' && prizeDrop(p, near);
    const trouble = dying || threats.some(m => dist(m, p) < m.r + 200) || (b.foeAct && b.foeMode === 'run');   // (being chased counts)
    const finishing = b.foeAct && b.foeMode === 'fight' && b.foeAct.hp < b.foeAct.maxHp * 0.25;
    if (grab && !trouble && !finishing && dist(grab, p) < 500) {
      b.mode = 'loot'; b.goto = { x: grab.x, y: grab.y };
    } else if (b.mode !== 'flee' && b.foeAct && b.foeMode === 'fight') {
      // circle the player at petal range with petals out (it can hit and bump them like anyone)
      b.mode = 'pvp';
      b.orbit = { m: b.foeAct, D: S.petals.attackRadius - 6 + rand(-1, 1) * (skP.aimErr * 0.8 + 8), wob: 10 + (1 - skP.s) * 18 };   // never perfectly lined up
      b.attack = true;
    } else if (b.foeAct && b.foeMode === 'run') {
      // get away from the player; swing if they're right on it, pop a Bubble if it has one
      b.mode = 'escape';
      const o = b.foeAct, d = dist(o, p) || 1;
      // away from the player, steering around mobs (so it doesn't run into one), leaning towards
      // the middle of the map rather than into a wall
      let ex = (p.x - o.x) / d, ey = (p.y - o.y) / d;
      for (const m of near) {
        const md = dist(m, p) || 1, reach = m.r + (MOBS[m.type].aggroRange ? 380 : 180);
        if (md < reach) { const k = (reach - md) / reach * (MOBS[m.type].damage >= 30 ? 1.2 : 0.6); ex += (p.x - m.x) / md * k; ey += (p.y - m.y) / md * k; }
      }
      ey += (MAP_H / 2 - p.y) / MAP_H * 0.5;
      const el = Math.hypot(ex, ey) || 1;
      b.goto = { x: p.x + ex / el * 500, y: p.y + ey / el * 500 };
      b.target = null; b.orbit = null;
      if (d < 180) b.attack = true; else b.defend = true;
      bubbleEscape(p, [o]);
    } else if (p.overleveled && b.zone !== myZone && !(threats.length && (p.olT || 0) < 15)) {
      // Overleveled: head straight for the zone it should be in (its petals will die if it
      // stays), swinging only at things right on it
      b.mode = 'travel';
      const [zx0, zx1] = zoneBounds[ZONES[b.zone]];
      b.goto = { x: clamp(p.x, zx0 + 800, zx1 - 800) === p.x ? zx0 + 1200 : clamp(p.x, zx0 + 800, zx1 - 800),
        y: ZONES[b.zone] === '?' ? MAP_H * 0.85 : clamp(p.y, 500, MAP_H - 500) };
      if (threats.some(m => dist(m, p) < m.r + 220)) b.attack = true;
    } else if (b.mode === 'flee') {
      // run away from whatever is chasing, towards easier ground; pop a Bubble on the threat's side
      let fx = 0, fy = 0;
      for (const m of b.fleeFrom || threats) { const d = dist(m, p) || 1; fx += (p.x - m.x) / d; fy += (p.y - m.y) / d; }
      const fl = Math.hypot(fx, fy) || 1; fx /= fl; fy /= fl;
      // lean towards the zone it should be in (not back into one it's too high a level for)
      const [zx0, zx1] = zoneBounds[ZONES[b.zone]];
      const cx = clamp(p.x, zx0 + 500, zx1 - 500);
      // a short dash back towards easier ground is fine while the overleveled timer is low;
      // otherwise towards the zone it belongs in
      // (only when nearly dead does it dash back towards easier ground; otherwise it stays in its
      // zone, so a chase doesn't drag it all the way back left)
      const pull = hp < 0.3 && (p.olT || 0) < 12 ? -0.5 : cx === p.x ? 0 : Math.sign(cx - p.x) * 0.8;
      fx += pull; fy += (MAP_H / 2 - p.y) / MAP_H * 0.6;
      const a = Math.atan2(fy, fx);
      b.goto = { x: p.x + Math.cos(a) * 600, y: p.y + Math.sin(a) * 600 };
      bubbleEscape(p, b.fleeFrom || threats);                           // any Bubble on the chaser's side gets popped
      if ((b.fleeFrom || threats).some(m => dist(m, p) < (m.r || 25) + 260)) b.attack = true;   // keep swinging at whatever is close
      else b.defend = true;                                              // otherwise petals in to shield
    } else if (threats.length) {
      b.mode = 'fight'; b.target = threats.sort((x, y) => dist(x, p) - dist(y, p))[0];
      b.kite = threats.length > sk.pull ? threats : null;               // too many: fight while backing off
    } else if ((b.prize = prizeDrop(p, near))) {
      // Something good on the ground (like the petals a flower drops when it dies): go get it,
      // even mid healing break - Roses keep working on the way
      b.mode = 'loot'; b.goto = { x: b.prize.x, y: b.prize.y };
    } else if (b.healing && inZone && !p.overleveled) {
      b.mode = 'heal';
      // drift away from nearby mobs while Roses/Leaves do their work
      let fx = 0, fy = 0;
      for (const m of near) { const d = dist(m, p) || 1; if (d < 500) { fx += (p.x - m.x) / d; fy += (p.y - m.y) / d; } }
      if (fx || fy) b.goto = { x: p.x + fx * 200, y: p.y + fy * 200 };
      else {
        const [zx0, zx1] = zoneBounds[ZONES[b.zone]];
        if (!b.way || dist(b.way, p) < 200 || now > b.wayT) { b.way = { x: rand(zx0 + 400, zx1 - 400), y: rand(400, MAP_H - 400) }; b.wayT = now + 25; }
        b.goto = b.way;
      }
    } else {
      // Loot: pick up anything nearby (sells the junk later)
      const free = p.petals.includes(null) || p.bench.includes(null) || p.bench.some(t => t && PETALS[t].rarity !== 'legendary' && PETALS[t].rarity !== 'unique');
      let loot = null, ld = 800;
      if (free) for (const d of drops.values()) { const dd = dist(d, p); if (dd < ld && !near.some(m => MOBS[m.type].stationary && dist(m, d) < m.r + 40)) { ld = dd; loot = d; } }
      if (loot) { b.mode = 'loot'; b.goto = { x: loot.x, y: loot.y }; }
      else if (!inZone || p.overleveled) {
        // travel to the chosen zone (through the bottom of Hard on the way to "?")
        b.mode = 'travel';
        const [zx0, zx1] = zoneBounds[ZONES[b.zone]];
        const tx = clamp(p.x, zx0 + 600, zx1 - 600);
        const ty = ZONES[b.zone] === '?' && myZone < b.zone ? MAP_H * 0.85 : p.y;
        b.goto = { x: tx === p.x ? (zx0 + zx1) / 2 : tx, y: ty };
        // still fights small things in the way
        const inWay = near.filter(m => dist(m, p) < 300 && !MOBS[m.type].stationary && !tooRisky(p, m));
        if (inWay.length) { b.mode = 'fight'; b.target = inWay[0]; b.goto = null; }
      } else {
        // Farm: the best mob in view, closer is better, risky ones skipped
        let best = null, bv = 0;
        const aggro = near.filter(m => MOBS[m.type].aggroRange);
        const crowd = m => aggro.filter(o => o !== m && dist(o, m) < 650).length;   // others it would wake up
        for (const m of near) {
          if (zoneIdxAt(m.x) !== b.zone || tooRisky(p, m)) continue;
          if (live.some(o => o !== p && dist(o, m) < 220 - sk.s * 80)) continue;   // someone else is on it
          if (m.target && m.target !== p.id && live.some(o => o.id === m.target)) continue;   // a mob going after another flower is theirs to fight
          const c = crowd(m); if (c > sk.pull + 1 - (killish(b) ? 1 : 0)) continue;   // pull a few at a time, not a swarm (fewer on a killing build)
          // bunched-up mobs are worth more: spinning petals hit several at once
          let bunch = 0; for (const o of near) if (o !== m && !MOBS[o.type].aggroRange && Math.abs(o.x - m.x) < 220 && Math.abs(o.y - m.y) < 220) bunch += mobValue(o.type, want, p, 0) * 0.6;
          const v = (mobValue(m.type, want, p, dist(m, p)) + bunch) / (1 + c * 1.5) * (killish(b) && MOBS[m.type].aggroRange ? 0.6 : 1);   // killing builds prefer mobs that don't fight back
          if (v > bv) { bv = v; best = m; }
        }
        if (!best) {
          // nothing that fits its usual rules (common in ? where most mobs fight back): farm
          // passively anyway - the best mob it can handle, even if a couple more might join in
          for (const m of near) {
            if (zoneIdxAt(m.x) !== b.zone || tooRisky(p, m) || crowd(m) > sk.pull + 3) continue;
            if (m.target && m.target !== p.id && live.some(o => o.id === m.target)) continue;
            if (live.some(o => o !== p && dist(o, m) < 160)) continue;
            const v = mobValue(m.type, want, p, dist(m, p)) / (1 + crowd(m) * 1.5);
            if (v > bv) { bv = v; best = m; }
          }
        }
        if (best) { b.mode = 'fight'; b.target = best; }
        else {
          b.mode = 'wander';
          const [zx0, zx1] = zoneBounds[ZONES[b.zone]];
          if (!b.way || dist(b.way, p) < 200 || now > b.wayT || zoneIdxAt(b.way.x) !== b.zone)
          {                                                               // of a few random spots, the one with fewest aggressive mobs
            let bestW = null, bc = 1e9;
            for (let k = 0; k < 6; k++) {
              // each bot has its own favourite part of a zone (front, middle or back), so bots don't
              // all farm the front of Hard
              const bx = zx0 + (zx1 - zx0) * clamp((b.band ?? 0.5) + rand(-0.2, 0.2), 0.05, 0.95);
              const w = { x: clamp(bx, zx0 + 400, zx1 - 400), y: rand(400, MAP_H - 400) };
              // fewest aggressive mobs, but some mobs to farm, and away from other flowers (so bots
              // don't end up idling next to each other or The Boss)
              let c = 0; for (const m of mobs.values()) if (!m.owner && Math.abs(m.x - w.x) < 700 && Math.abs(m.y - w.y) < 700) c += MOBS[m.type].aggroRange ? 1 : -0.4;
              for (const o of live) if (o !== p && Math.abs(o.x - w.x) < 900 && Math.abs(o.y - w.y) < 900) c += 4;
              if (c < bc) { bc = c; bestW = w; }
            }
            b.way = bestW; b.wayT = now + 25;
          }
          b.goto = b.way;
        }
      }
    }

    // Fighting: circle the mob just inside petal reach, attack while petals are loaded,
    // back off while they reload (unless it's a slow/stationary mob)
    if (b.target) {
      const m = b.target, def = MOBS[m.type];
      const ring = p.ring || [], loaded = ring.length ? ring.filter(([, q]) => q.alive).length / ring.length : 1;
      // Keep the mob right on the ring the petals sweep when spread out (130 px from the flower),
      // circling it - steered every tick in steer(), like a player tracking it with the mouse.
      // If it closes in, the same steering backs away so it keeps running into the petals.
      let D = Math.max(S.petals.attackRadius - 4, m.r + S.flower.radius + 28) + rand(-1, 1) * sk.aimErr * 0.6;
      if (m.target === p.id && !def.stationary) D += m.r * 0.6 * (0.5 + sk.s * 0.5);   // a chaser: keep it at the far edge of petal reach
      // a loadout that's mostly Missiles/Dandelions fights from range: it hangs back out of reach
      // and lets the shots do the work
      const nShoot = ring.filter(([t]) => PETALS[t].shoot && PETALS[t].shoot.single && !PETALS[t].web).length;
      if (nShoot >= Math.max(2, ring.length * 0.4)) D = Math.max(D, 260 + m.r);
      b.orbit = { m, D };
      b.goto = null; b.backoff = 0;
      if (b.kite) {                                                       // several chasing: back off while swinging
        let fx = 0, fy = 0;
        for (const o of b.kite) { const d = dist(o, p) || 1; fx += (p.x - o.x) / d; fy += (p.y - o.y) / d; }
        const fl = Math.hypot(fx, fy) || 1;
        b.goto = { x: p.x + fx / fl * 300, y: p.y + fy / fl * 300 };
        b.kite = null; b.orbit = null;
      }
      // petals stay spread out the whole time it's working a mob (beginners sometimes forget)
      b.attack = dist(m, p) < D + 300 && (m.target === p.id || dist(m, p) < D + 60 || Math.random() >= sk.sloppy);
      if (Math.random() < 0.01 && !(b.kiting && m.target === p.id)) b.circle *= -1;   // (keeps one direction while kiting)

    }

    // Missiles, Dandelions and Webs fly straight out from where the petal is in its spin, so the
    // bot times the click: it fires when one is pointing at what it's fighting (leading a moving
    // target a little if it's good). How tight that timing is depends on its skill, and since it
    // only checks every so often it misses sometimes, like a person.
    // (while running, the closest chaser is the target - a Web dropped on it slows it down)
    const fleeTgt = b.mode === 'flee' ? (b.fleeFrom || threats).filter(o => o.x !== undefined).sort((x, y) => dist(x, p) - dist(y, p))[0] : null;
    const tgt = fleeTgt || b.target || (b.mode === 'pvp' ? b.foeAct : null);
    const shooters = (p.ring || []).filter(([t, q]) => q.alive && PETALS[t].shoot && PETALS[t].shoot.single && q.aliveT > (PETALS[t].shoot.delay ?? 0.5));
    if (tgt && shooters.length) {
      // A shot leaves along its spot in the spin (plus a little lead) and also carries the bot's
      // own speed, so the bot works out where each one would really go - in the target's frame,
      // with good players allowing for how the target is moving - and holds attack only when one
      // lines up. Webs land a set distance out, so they're only used when the target is about there.
      const d0 = dist(tgt, p), pvx = p.vx || 0, pvy = p.vy || 0;
      // how the target is moving (mobs don't carry a speed, so it watches them from tick to tick)
      if (b.tvId === tgt.id) { b.tvx += ((tgt.x - b.tpx) / DT - b.tvx) * 0.3; b.tvy += ((tgt.y - b.tpy) / DT - b.tvy) * 0.3; }
      else { b.tvId = tgt.id; b.tvx = b.tvy = 0; }
      b.tpx = tgt.x; b.tpy = tgt.y;
      const tvx = tgt.vx ?? b.tvx, tvy = tgt.vy ?? b.tvy;
      const lines = ([t, q]) => {
        const sh = PETALS[t].shoot, webDist = S.petals.attackRadius + sh.speed * sh.life;
        if (PETALS[t].web ? Math.abs(d0 - webDist) > 90 : (d0 > S.petals.attackRadius + sh.speed * sh.life * 0.95 || d0 < 40)) return false;
        const a = Math.atan2(q.y - p.y, q.x - p.x) + S.petals.spinSpeed * (p.spin || 0) * ((sh.lead ?? S.petals.shotLead ?? 0) + DT * AHEAD);   // (it fires on the next tick, a bit further round)
        const sp = PETALS[t].web ? (webDist - S.petals.attackRadius) / sh.life : sh.speed;
        const S2 = b.mode === 'pvp' ? skP : sk, lead = S2.s;                // how well it allows for movement (flower skill when shooting a flower)
        const rvx = Math.cos(a) * sp + pvx - tvx * lead, rvy = Math.sin(a) * sp + pvy - tvy * lead;
        // closest the shot gets to the target (relative motion), against what it needs to hit
        const ux = rvx / (Math.hypot(rvx, rvy) || 1), uy = rvy / (Math.hypot(rvx, rvy) || 1);
        const qx = tgt.x - q.x, qy = tgt.y - q.y, along = qx * ux + qy * uy;
        if (along < 0) return false;
        const miss = Math.abs(qx * uy - qy * ux), need = (tgt.r || S.flower.radius) + PETALS[t].radius;
        return miss < need * (0.5 + S2.shotTol * 1.5);                   // looser timing for weaker bots
      };
      // while running, only Webs are thrown back (a trap for whatever follows); Missiles and
      // Dandelions are saved for when it turns to fight
      const ready = shooters.filter(lines).filter(([t]) => !fleeTgt || PETALS[t].web);
      if (ready.length) b.attack = true;
      else if (fleeTgt) { /* keep doing what the running logic decided */ }
      else if (d0 > 200 || shooters.length >= 3) b.attack = false;       // wait for the timing (a shooting build always does)
      // (up close it keeps hitting with its other petals; a shot that lines up there still fires)
    }

    // Steering wobble (worse players wobble more)
    const skN = b.mode === 'pvp' ? skP : sk;
    b.noise = clamp(b.noise + rand(-1, 1) * skN.angNoise, -skN.angNoise * 2, skN.angNoise * 2);
  }

  // The best rare-or-better drop within reach (worth walking further for), if it has room
  function prizeDrop(p, near) {
    const free = p.petals.includes(null) || p.bench.includes(null) || p.bench.some(t => t && PETALS[t].rarity !== 'legendary' && PETALS[t].rarity !== 'unique');
    if (!free) return null;
    let best = null, bv = 0;
    for (const d of drops.values()) {
      const r = RANK[PETALS[d.type].rarity]; if (r < RANK.rare) continue;
      const dd = dist(d, p); if (dd > 1500) continue;
      if (near.some(m => MOBS[m.type].stationary && dist(m, d) < m.r + 40)) continue;
      const v = (r + 1) / (1 + dd / 500);
      if (v > bv) { bv = v; best = d; }
    }
    return best;
  }

  // Bubble escape: pop when a Bubble is between the bot and what's chasing it
  function bubbleEscape(p, threats) {
    if (!threats.length) return;
    const m = threats[0], ta = Math.atan2(m.y - p.y, m.x - p.x);
    for (const [t, q] of p.ring || []) if (q.alive && PETALS[t].bubble && Math.abs(angDiff(Math.atan2(q.y - p.y, q.x - p.x), ta)) < 0.6) { p.brain.pop = true; return; }
  }

  // Turn the plan into this tick's inputs
  function steer(p, now, live) {
    const b = p.brain, inp = p.input;
    let gx = 0, gy = 0, mag = 0;
    if (b.dodgeUntil > now) { gx = Math.cos(b.dodgeDir); gy = Math.sin(b.dodgeDir); mag = 1; }
    else if (b.orbit && (mobs.has(b.orbit.m.id) || (b.orbit.m.joined && !b.orbit.m.dead))) {
      // circle the target at petal range: sideways along the circle, plus in/out to hold the distance
      const m = b.orbit.m, d = dist(m, p) || 1, ux = (p.x - m.x) / d, uy = (p.y - m.y) / d;
      const wob = b.orbit.wob ? Math.sin(now * 2.7 + (b.phase = b.phase ?? rand(0, 6.3))) * b.orbit.wob : 0;   // a little in-and-out drift (against players)
      const radial = clamp((b.orbit.D + wob - d) / 30, -3, 3);
      gx = ux * radial - uy * b.circle; gy = uy * radial + ux * b.circle;
      const gl = Math.hypot(gx, gy) || 1; gx /= gl; gy /= gl; mag = 1;
    }
    else if (b.goto) {
      const dx = b.goto.x - p.x, dy = b.goto.y - p.y, d = Math.hypot(dx, dy);
      if (d > 8) { gx = dx / d; gy = dy / d; mag = b.mode === 'heal' ? 0.7 : b.backoff ? b.backoff : b.mode === 'fight' ? clamp(d / 50, 0.8, 1) : clamp(d / 100, 0.6, 1); }
    }
    // don't walk into mobs (a Bee does 50 damage on touch)
    for (const m of mobs.values()) {
      if (m.owner || MOBS[m.type].stationary && m.type !== 'cactus') continue;
      const d = dist(m, p), g = m.r + S.flower.radius + 45;
      if (d < g && d > 0) { const k = (g - d) / g * 2.5; gx += (p.x - m.x) / d * k; gy += (p.y - m.y) / d * k; mag = Math.max(mag, 0.8); }
    }
    // steer clear of aggressive mobs it isn't ready for, so it doesn't wake them up
    if (b.mode !== 'fight' || !b.target || b.target.target !== p.id) for (const m of mobs.values()) {
      const def = MOBS[m.type];
      if (!def.aggroRange || m.owner || m.target === p.id || !tooRisky(p, m)) continue;
      const d = dist(m, p), g = def.aggroRange + 150;
      if (d < g && d > 0) { const k = (g - d) / g * 1.6; gx += (p.x - m.x) / d * k; gy += (p.y - m.y) / d * k; mag = Math.max(mag, 0.7); }
    }
    // keep away from other flowers (bots don't fight) and don't brush against cacti
    for (const o of live) {
      if (o === p || (b.mode === 'pvp' && o === b.foeAct)) continue;     // (not the player it's fighting)
      const d = dist(o, p); if (d < 320 && d > 0) { gx += (p.x - o.x) / d * (320 - d) / 320 * 1.2; gy += (p.y - o.y) / d * (320 - d) / 320 * 1.2; mag = Math.max(mag, 0.6); }
      // another bot's petals just hit it: get well clear of that bot (even mid-fight)
      if (o.bot && b.botHitBy === o.id && now - b.botHitAt < 1.5 && d < 450 && d > 0) { const k = (450 - d) / 450 * 3; gx += (p.x - o.x) / d * k; gy += (p.y - o.y) / d * k; mag = 1; }
    }
    for (const m of mobs.values()) {
      if (m.type !== 'cactus' || m === b.target) continue;
      const d = dist(m, p), g = m.r + (b.mode === 'flee' ? 150 : 70); if (d < g && d > 0) { gx += (p.x - m.x) / d * 1.5; gy += (p.y - m.y) / d * 1.5; mag = Math.max(mag, 0.6); }
    }
    // The map edge: it sees a wall coming and turns to run along it instead of into it (getting
    // pinned against a wall is how flowers get trapped). The closer it is, the more of the
    // "into the wall" part of its direction is taken out, plus a little push back off it.
    const W = 450;
    for (const [d, nx, ny] of [[p.x, 1, 0], [MAP_W - p.x, -1, 0], [p.y, 0, 1], [MAP_H - p.y, 0, -1]]) {
      if (d >= W) continue;
      const k = (W - d) / W, into = -(gx * nx + gy * ny);
      if (into > 0) { const c = Math.min(1, k * 1.6); gx += nx * into * c; gy += ny * into * c; }
      gx += nx * k * 0.5; gy += ny * k * 0.5;
      // heading straight at it with nothing left: pick a side and keep to it
      if (Math.hypot(gx, gy) < 0.35 && mag > 0) {
        if (!b.wallSide || now > b.wallSideT) { b.wallSide = Math.random() < 0.5 ? 1 : -1; b.wallSideT = now + 3; }
        gx += -ny * b.wallSide; gy += nx * b.wallSide;
      }
    }
    inp.angle = Math.atan2(gy, gx) + b.noise;
    inp.mag = (gx || gy) ? mag : 0;
    inp.attack = !!b.attack;
    inp.defend = !!b.defend || !!b.pop;
    b.pop = false;
  }

  // ---------- Every tick ----------
  let manageT = 0, firstFill = true, churnT = 0;
  // Where bots should be, following the players: each player's zone has a bot mix (settings
  // bots.zoneMix, e.g. players in Hard -> 2/4/6/4 bots over Easy/Medium/Hard/?), averaged over the
  // players and eased in slowly so bots shift over gradually. NEED[z] = bots wanted minus bots there.
  let MIX = null, NEED = ZONES.map(() => 0);
  const ZM = BS.zoneMix || { Easy: [5, 5, 3, 3], Medium: [4, 5, 4, 3], Hard: [2, 4, 6, 4], '?': [1, 3, 6, 6], none: [4, 4, 4, 4] };
  function updateNeed(dt) {
    const humans = [...players.values()].filter(o => !o.bot && o.joined && !o.dead);
    const raw = ZONES.map(() => 0);
    const rows = humans.length ? humans.map(o => ZM[ZONES[Math.max(0, zoneIdxAt(o.x))]] || ZM.none) : [ZM.none || [4, 4, 4, 4]];
    for (const r of rows) r.forEach((v, i) => { raw[i] += v / rows.length; });
    const total = raw.reduce((a, v) => a + v, 0) || 1, n = bots.filter(o => !o.boss).length;
    const want = raw.map(v => v / total * n);
    if (!MIX) MIX = want;
    MIX = MIX.map((v, i) => v + (want[i] - v) * Math.min(1, dt / 60));   // takes a minute or two to settle
    const have = zoneCounts();
    NEED = MIX.map((v, i) => v - have[i]);
  }
  const seenByPlayer = p => [...players.values()].some(o => !o.bot && o.joined && !o.dead && Math.abs(o.x - p.x) < S.view.halfWidth * 1.4 && Math.abs(o.y - p.y) < S.view.halfHeight * 1.4);
  // how many bots are in each zone (dead ones count where they died)
  function zoneCounts(except) {
    const by = ZONES.map(() => 0);
    for (const p of bots) if (p !== except && !p.boss) by[Math.max(0, zoneIdxAt(p.x))]++;
    return by;
  }
  function replaceBot(p, zi) {
    const i = bots.indexOf(p); if (i >= 0) bots.splice(i, 1);
    players.delete(p.id);
    addBot(zi);
  }
  function update(now, live) {
    // keep the number of bots right
    if (now > manageT) {
      manageT = now + 1;
      const want = (S.bots && S.bots.count) ?? BS.count;
      // At startup: spread like players are in Easy (zoneMix "none", 5/5/3/3 for 16 bots), with
      // levels spaced out evenly from 1 to 45 (lowest in Easy, highest in ?), so their points
      // go up steadily instead of bunching
      const nb = () => bots.filter(o => !o.boss).length;               // (The Boss doesn't count towards bots.count)
      if (firstFill && nb() < want) {
        const mix = ZM.none || [5, 5, 3, 3], tot = mix.reduce((a, v) => a + v, 0), n = want - nb();
        const cnt = mix.map(v => Math.floor(v / tot * n)); let r = n - cnt.reduce((a, v) => a + v, 0);
        mix.map((v, i) => [v / tot * n - cnt[i], i]).sort((a, b) => b[0] - a[0]).slice(0, r).forEach(([, i]) => cnt[i]++);
        const zs = []; cnt.forEach((c, i) => { for (let k = 0; k < c; k++) zs.push(i); });
        // the two that start highest (#1 and #2 on the leaderboard) are also better players than most
        zs.forEach((zi, i) => addBot(zi, Math.round(1 + 44 * (i + 0.5) / n + rand(-1, 1)), i >= n - 2));
      }
      if (firstFill && BOSS.enabled !== false && !boss) addBoss();
      while (nb() < want) addBot(null);
      firstFill = false;
      while (nb() > want) { const p = [...bots].reverse().find(o => !o.boss); bots.splice(bots.indexOf(p), 1); players.delete(p.id); }
      // Bots come and go like real players, which keeps them spread over the zones: every couple
      // of minutes, if one zone has 2+ more bots than another, a bot that's been around a while
      // (and isn't in a fight) leaves and a new one joins the emptiest zone, with a simulated run
      // for that zone's levels.
      updateNeed(1);
      if (now > churnT && !firstFill) {
        // Backup for when moving up/holding back isn't enough: if a zone has 2+ bots too many and
        // another 2+ too few, a bot nobody can see (and that isn't fighting) leaves and a new one
        // joins where bots are needed. A bot a player can see never just disappears.
        churnT = now + (BS.churnSeconds ?? 90) * rand(0.7, 1.3);
        const hi = NEED.indexOf(Math.min(...NEED)), lo = NEED.indexOf(Math.max(...NEED));
        if (NEED[hi] <= -1.5 && NEED[lo] >= 1.5) {
          const go = bots.find(p => !p.dead && !p.boss && zoneIdxAt(p.x) === hi && !p.brain.foe && now - (p.brain.bornT || 0) > 180 && !seenByPlayer(p));
          if (go) replaceBot(go, lo);
        }
      }
    }
    for (const p of bots) {
      const b = p.brain;
      if (p.dead) {                                                      // respawn like a player would
        if (b.boss) {
          // Killed: it comes back like any other flower (3 s, 3/4 of its level, whatever petals it
          // kept), loses the "(I own you)", and goes after whoever killed it
          if (!b.respawnAt) { b.respawnAt = now + 3; b.provoked = {}; const k = players.get(p.killedBy); if (k && !k.bot) b.vengeance = k.id; }   // (dying to a mob doesn't make it forget)
          if (now >= b.respawnAt) {
            b.respawnAt = 0; p.name = BOSS.respawnName || 'The Boss'; b.fixed = false; b.active = null;
            api.spawn(p, null); b.mode = 'wander'; b.healing = false; b.zoneT = 0; b.way = null;
          }
          continue;
        }
        if (!b.respawnAt) {
          b.respawnAt = now + 3;                                         // back 3 seconds after dying
          // ...or, sometimes, it leaves (like a player giving up) and someone new joins the zone
          // with the fewest bots
          // (only when bots are needed elsewhere - its zone has too many and another too few)
          const zi = Math.max(0, zoneIdxAt(p.x)), lo = NEED.indexOf(Math.max(...NEED));
          if (NEED[zi] <= -1 && NEED[lo] >= 1 && Math.random() < (BS.leaveOnDeath ?? 0.5)) { replaceBot(p, lo); continue; }
        }
        if (now >= b.respawnAt) {
          b.respawnAt = 0; api.spawn(p, null);
          if (Math.random() < 0.5) b.goal = pickGoal(p, b.skill);
          b.active = null; b.mode = 'wander'; b.healing = false; b.zoneT = 0; b.way = null;
        }
        continue;
      }
      if (b.fixed) { if (now > b.equipT) { b.dps = dpsOf(p); b.equipT = now + 2; } }   // (The Boss keeps its loadout)
      else if (!b.active || now > b.equipT) {                                 // rethink build + loadout
        b.active = chooseActive(p); planLoadout(p); b.dps = dpsOf(p);
        b.equipT = now + (b.skill.mob || b.skill).equipT * rand(0.8, 1.2);
      }
      if (b.mode !== 'flee' && now > b.actT) {                           // one petal action at a time
        if (stepLoadout(p)) b.actT = now + (b.skill.mob || b.skill).actionT * rand(0.8, 1.3);
      }
      if (b.target && !mobs.has(b.target.id)) { b.target = null; b.orbit = null; b.thinkT = Math.min(b.thinkT, (b.skill.mob || b.skill).reaction * 0.4); }
      b.thinkT -= DT;
      if (b.thinkT <= 0) { think(p, now, live); b.thinkT = (b.mode === 'pvp' ? b.skill : b.skill.mob || b.skill).reaction * rand(0.7, 1.3); if (b.healing !== b.wasHealing && !b.fixed) { b.wasHealing = b.healing; planLoadout(p); } }
      steer(p, now, live);
    }
  }

  return { update, list: () => bots, GOALS, STEP, assign, slotsFor };
};
