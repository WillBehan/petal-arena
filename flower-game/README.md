# 🌼 Petal Arena

A free-for-all multiplayer browser game where you play as a flower. Petals orbit your flower and act as your weapons. Kill mobs, collect their petal drops, build your loadout and fight other flowers.

Inspired by the gameplay of the early "static" version of florr.io. This is an independent fan project: all art and code are original, and it is not affiliated with or endorsed by the creators of florr.io.

---

## Quick start

**Requirements:** [Node.js](https://nodejs.org) (LTS version).

### Easiest: double-click
- **Windows:** open the folder and double-click `start-windows.bat`
- **Mac:** right-click `start-mac.command` → **Open** the first time, then double-click it after that

The starter installs anything missing, launches the server and opens the game in your browser.

### From a terminal
```bash
npm install     # first time only
npm start
```
Then open **http://localhost:3000**.

### Playing with friends on other wifi
The quickest way is a free Cloudflare tunnel, which gives you a public link to the game running on your computer:
1. Install it once (Mac): `brew install cloudflared` (needs [Homebrew](https://brew.sh)).
2. Start the game as usual, then in a second Terminal window run `cloudflared tunnel --url http://localhost:3000`.
3. It prints a link ending in `.trycloudflare.com`. Send it to your friends; they open it and press Play. Play on `http://localhost:3000` yourself (less lag).

Your computer is the server: keep it awake with both windows open. The link changes each time you start the tunnel. The game also reads a `PORT` setting from the environment, so it can be put on a hosting site later.

### Playing with friends on the same wifi
When the server starts it prints a **Friends** address, for example:
```
Friends:  http://192.168.1.23:3000   (same wifi)
```
Anyone on the same network can open that address in their browser and join your world. They don't need to install anything.

To stop the server, press **Ctrl + C** in the terminal (or close the starter window).

---

## Controls

| Action | Mouse | Keyboard |
|---|---|---|
| Move | Point where you want to go | WASD / arrow keys |
| Attack (petals spread out) | Hold left click | Hold Space |
| Defend (petals pull in) | Hold right click | Hold Shift |
| Select a bench petal | | Q / E (wraps around) |
| Swap a loadout slot | Click or drag petals | 1–8 |
| Delete selected petal | Drag to the red Delete slot | T |
| Swap the whole loadout with the bench | | X |
| Stand still while managing petals | Hover the bar at the bottom of the screen | |
| Pause / resume the game for everyone | Click the button at the top left | |
| Play again from the title screen | Play button | Enter (other keys are ignored there, so they don't end up in your name; click the name box to change it) |

Quick-delete combos: `Q T T T` deletes three bench petals in a row, and `3 T` sends loadout slot 3 to the bench and deletes it.

---

## Gameplay

- **Zones:** Easy → Medium → Hard → ?, from left to right. Mobs get tougher and drops get rarer as you go. You spawn in the zone that fits your level.
- **Overleveled:** at level 15 / 30 / 45 you're too high for Easy / Medium / Hard. A 45-second timer starts; when it fills, all your petals die. Move to a higher zone and they come back after 2.5 seconds. The timer drains back down after you leave at half the speed it filled (20 s away takes 10 s off), so popping back in doesn't start it from zero.
- **Leveling:** XP comes from kills and from deleting petals (Common 2, Unusual 10, Rare 50, Epic 200, Legendary 1000, Unique 2500). The XP needed per level matches the original exactly (level 60 = 22,384 points). You get an extra petal slot at levels 15, 30 and 45.
- **The curse:** from level 60, every mob within a fixed area just past the edges of a normal screen (5% past them, `flower.curseRange` in the settings) comes after you. If several players are 60 or higher, only the top one (highest score) is cursed. It doesn't grow with Antennae or a bigger window, so with Antennae you can see mobs near the edge that aren't coming for you.
- **Fighting flowers:** killing a flower gives you half of their points. A "You killed ___" banner drops down at the top of the screen for 4 seconds (a pet's kill counts as yours). Body damage against other flowers is 0 until level 9 and builds up to the full 25 by level 14 (against mobs it's always 25). Flowers bounce off each other extra hard.
- **Poison:** poison does a steady 9 damage a second until its total is used up (you only flash red once a second). Iris Missile's is faster: 10 poison over 1 second.
- **Death:** your 3 best petals drop on the ground. Each one has a 5% chance not to drop, and then the next best drops instead; a rare-or-better petal that drops has a 1% chance to turn into Pollen. You come back at ¾ of your level with up to 8 petals from your run (each remaining petal has a 10% chance to be lost). The home screen shows what you'll respawn with. Selling a petal right before dying doesn't save it: anything sold in the last 3 minutes can still drop or come back in your respawn kit, while petals sold longer ago are gone for good. The death screen shows your run: score, level, time alive, flowers killed, your most collected petal and your kills (mobs you killed 5 or more of).
- **Mob density:** a mob no flower has been near for a minute (and that isn't chasing anyone) despawns, and a fresh one spawns somewhere random in its zone, so mobs don't pile up where nobody is. Hard and ? also have fewer mobs when few flowers are in them: 35% with nobody there, +8% per flower (players and bots), up to full. Within Hard and ?, the mobs are shared between the front and back half by how many flowers are in each, so a half nobody is in (like the back of Hard) thins out and you can get through it. Settings: `mobs.thin` in `config/settings.json`. On top of that, `mobs.countScale` (0.9) makes every mob count 10% lower everywhere (except Boulders, marked `noCountScale` in `mobs.json`). Centipedes, Evil Centipedes, Ant Holes and Dark Ladybugs (`fullCount`) always spawn at their full count, with no cut and no thinning. Evil Centipedes are 8% rarer on average (`countMul` 0.92 in `mobs.json`). Beetles and Spiders are also 15% fewer in the back half of Hard than in the front (`halfWeight` in `mobs.json`). New mobs spawn where there are fewest of their kind, and Beetles, Spiders and other aggressive walkers drift apart when 3 or more of the same kind bunch up, so packs left over from a chase spread out again.
- **Spawn protection:** you never spawn on top of a mob (always at least 150 px of clear space), and for 5 seconds after spawning mobs ignore you (until you touch one).
- **Custom start:** the title screen's *Custom start* button lets you pick a level, zone and petals. Press Save and it's used for your next spawn (also after dying); the title screen shows what you'll spawn with.
- **Rarities:** Common, Unusual, Rare, Epic, Legendary, Unique. Only one of each Unique petal (Square, Unique Basic) can exist on the server at a time.

The title screen has **Mobs** and **Petals** tabs listing everything currently in the game, including drop chances, and a **Changelog** with the main changes to the game and when they happened. The changelog lives in `public/changelog.json` (newest first: a `date` and a list of `changes`); add an entry there whenever the game changes.

### Mobs
| Zone | Mobs |
|---|---|
| Easy | Ladybug, Bee, Rock, Boulder, Baby Ant, Worker Ant (right half), Centipede, Massive Ladybug (rare) |
| Medium | Ladybug, Bee, Cactus, Baby/Worker/Soldier Ants, Centipede, Yellow Ladybug; Beetle, Ant Hole, Massive Beetle and Evil Centipede in the right half |
| Hard | Spider, Hornet (right half), Beetle, Boulder, Ladybug (left half), Baby/Worker/Soldier Ants, Centipede, Ant Hole, Massive Beetle, Evil Centipede |
| ? | Dark Ladybug, Spider, Hornet, Beetle, Boulder, ants, Centipede, Ant Hole, Massive Beetle, Evil Centipede |
| Anywhere | Square (unique, extremely rare: it drops the Square petal) |

Stats, drop chances, aggro ranges (12 units for Beetle, Hornet and Spider, 6 for Soldier Ants) and chase acceleration follow the Florr.io stat sheet. Ant Holes release 5 Baby Ants first, then a mix of 8 Worker and Soldier Ants, then only Soldier Ants (26 in all) as they take damage, plus a Queen Ant at 100 health. Centipedes and Evil Centipedes are 9 to 14 segments long (`segmentsRange` in `mobs.json`); there are no massive ones. Hornets shoot every 2 seconds and each one has its own aim: sharp ones often lead your movement, sloppy ones rarely do and their shots wander off line. Once a Hornet has spotted you it follows you when you get about 420 units away and keeps after you to about 1,080 units.

### Petal abilities
Poison (Iris, Iris Missile (35 on hit + 10 poison over 1 s), Epic/Legendary Peas, Epic Cactus), Dandelion no-heal (the flower it hits turns washed-out white and frowns while it can't heal), healing (Rose, Leaf), projectiles (Peas, Missile, Dandelion, Web: like the original, a shot leaves its spot in the ring the moment you attack, keeps your flower's speed so it comes out the same way when you're running, flies fast and straight, and pops white-then-red when it hits), Pollen ground traps (dropped in a little clump right under your flower, drawn under the flowers), Yin Yang (1, 4 or 7 reverse your spin; 2 or 5 stop it; 0, 3 or 6 spin normally; all 8 spin super fast), Bubble launch (each pop pushes you 1,267; several bubbles add up), Wing swing, Honey slow (stacks), Salt damage reflect, Faster spin, Cactus max health, Egg pets (they go for flowers first), Web slow zones (overlapping webs multiply; Triple Web lands 3 webs side by side), Antennae extra vision, and multi-petals (Twin, Triplet, Pollen, triple Rose/Cactus/Stinger/Web).

### Bots
Computer-controlled flowers (a blue dot with their name on the map) farm the world alongside you, following the same rules as players. Each bot:
- picks a goal build from `config/builds.json` (the florr.io wiki's build tier list plus a few extra builds), starts with healing and Heavies, plays the "Killing Strat" (2 Roses, 3 Stingers, Iris) in Medium, and works towards its goal, using stand-in petals until it finds the real ones. Hard-to-get builds go through an easier stepping-stone build first (e.g. Wing Faster);
- farms for points like a player: picks the mobs worth the most points per second (and those that drop what it's missing), circles them right at petal range with petals out, picks up everything (it goes out of its way for rare-or-better drops, like the petals a flower leaves when it dies) and sells what it doesn't need straight away (never Legendaries or Uniques), plays farming builds like Twin Faster in between, clears out whatever chases it, and dodges Hornet missiles;
- has two skill levels. Against mobs every bot plays close to expert: quick reactions, pulls a few mobs at a time, heals and backs off in time, and **kites** one or two chasers (like a Massive Beetle) by circling them at the edge of its petal reach so they keep running into its petals, the way players do. Against flowers it has its own skill, from okay to expert (reaction time, aim, timing of shots), so it's still beatable;
- is tougher against mobs (never against players, so you can still kill it): mobs do 30% of their usual damage to a bot and its petals when no player is within 2,000 units, and 50% when someone is nearby. That keeps bots alive in Hard and ? while nobody's watching;
- has its own aggression, from timid to aggressive (not tied to skill). It picks builds that match its temper: each build is tagged kill, leaning kill, hybrid, leaning farm or farm, and aggressive bots go for killing builds, calm ones for farming builds, the ones in between for hybrids. When you get close it sizes you up (its health and petals against yours): it only starts a fight when it's clearly stronger than you (a super aggressive bot will start one on worse odds), keeps away if it would likely lose, and otherwise leaves you alone. If you hit it, it fights back if the odds suit its temper (a timid bot only when it's very likely to win, an aggressive one even when it's unlikely) and runs otherwise. Staying alive comes first: when it's about to die it gets away from whatever is hurting it, and it drops a chase it can't finish (too high a level for the zone, petals used up, getting hurt, being outrun, or no progress);
- on a killing build (weaker against mobs) carries extra Roses to swap in and is more careful with mobs. While farming at good health it only keeps 1 healing petal in its loadout and swaps the rest for damage petals it owns; they come back when it's hurt or fighting a flower;
- spreads copies of the same petal evenly around its ring (Wing, Faster, Wing, Faster...) instead of bunching them;
- moves up zones by its petals as well as its level (2 Roses and no Basics is enough for Medium, a finished build for Hard);
- stops to grab a good drop close by, even mid-chase, unless it's in trouble or about to finish off its opponent;
- is bolder with players carrying petals it wants (or good petals in general), but still checks its odds first;
- doesn't run forever from mobs that keep up with it: if one or two are still on it after a few seconds (or one is nearly dead), it turns and finishes them, kiting with petals out, and sticks with it for a while. While running it throws Webs back at whatever's following. A loadout that's mostly Missiles/Dandelions fights from range, hanging back and letting the shots do the work;
- sees the map edge coming and turns to run along it instead of getting pinned against it;
- leaves alone mobs that are going after another flower (they're that flower's fight);
- fights flowers 15% better than its base skill (`fightBoost`), a bit worse in Medium, a touch better in Hard and better again in ? (`zoneFightSkill`); how it fights mobs doesn't change;
- always reacts when you attack it, even from range: it fights back or gets away, and never carries on farming while being hit;
- farms passively when the usual pickings are thin (like in ?), and wanders away from other flowers instead of idling next to them;
- uses good petals it picks up even if its build doesn't call for them (an Epic Cactus takes a Twin's place in Twin Faster, and it builds around it);
- shoots Missiles, Dandelions and Webs on purpose: it holds attack only when a shot would actually hit, allowing for its own movement and the target's (better bots allow for more), and only throws Webs when the target is about where they land;
- never goes after other bots on purpose (bots still race everyone to drops). But petals hurt everyone, so bots that bump into each other (say two chasing the same player) take damage from each other;
- backs off when another bot's petals keep hitting it (bots hurt each other by accident): it steers clear of that bot and, after a few hits, drops out of the fight for a few seconds and lets the other one have it;

The two bots that start highest (#1 and #2 on the leaderboard) are also better players than most. When the server starts, the bots are spread the way they are when players are in Easy (5/5/3/3 for 16 bots), with levels spaced evenly from 1 to 45: lowest in Easy, highest in ? (a bot can be in a zone a bit before it would be overleveled in the zone before, e.g. ? from level 33). Each bot also has a favourite part of a zone (front, middle or back) where it likes to farm. Before it appears, each one quickly "lives" its run on paper: level by level it farms the zone it would be in, every kill rolls that mob's real drop chances from `mobs.json`, it keeps or sells what it finds the way it does in game, and now and then it dies and loses its best petals. So it spawns with what a bot of that level would really have (a level 45 bot mostly has Rares, a few Epics and only rarely a Legendary), and it stays balanced if you change drop rates. Bots that die later start over like players do.

Bot settings are in `config/settings.json` under `"bots"`: `count` (how many), `maxChasers` (most bots that can go after one player; 0 = no limit, the default), `mobDamageAlone` / `mobDamageNearPlayers` (how much of a mob's damage bots take with no player nearby / with one nearby: 30% / 50%) and `mobShieldRange` (how close counts as nearby), `zoneMix` (see below), `churnSeconds` (how often a bot nobody can see may move to where bots are needed) and `leaveOnDeath` (chance a dead bot in a crowded zone leaves instead of respawning).

**The Boss (I own you)** is one extra bot on top of the normal ones: the best player on the server, expert at fighting flowers and mobs, with 25% more health and mobs only doing 20% of their damage to it (12% while it carries the curse). It always starts at the top of the leaderboard (level 55, or 3 above the highest flower) in ?, with a different loadout each server start: always an Epic Rose, one Legendary (Triple Stinger, Triple Cactus, Legendary Peas or Legendary Web), another Rose and 2–3 Epics, the rest good Rares. It doesn't go looking for fights, but hit it, or hang around right next to it for a few seconds, and it comes after you. Kill it and it comes back like any other flower (3 seconds, 3/4 of its level, whatever petals it kept), renamed "The Boss" and out for revenge: hunting down whoever killed it is its main goal, though it still deals with mobs and its own health first. Settings: `bots.boss`.

**Bots follow the players.** Where the bots should be depends on where the players are (`zoneMix` in the settings, for Easy/Medium/Hard/?): players in Easy → 5/5/3/3 bots, Medium → 4/5/4/3, Hard → 2/4/6/4, ? → 1/3/6/6 (averaged over all players; the Easy mix when nobody is playing). It shifts over gradually. Mostly the bots get there naturally: a bot in a zone that needs bots stays and farms there longer before moving up, and one in a crowded zone moves up a bit early if the next zone needs bots and it's close to the level for it. If that isn't enough, every minute and a half or so a bot nobody can see (and that isn't fighting) leaves and a new one joins where bots are needed, with a simulated run for that zone's levels. A dead bot in a crowded zone sometimes leaves instead of respawning. A bot a player can see never just disappears.

---

## Making it your own

Most of the game is plain JSON in the `config/` folder, so you can change it without touching code. Restart the server after editing.

| File | What's in it |
|---|---|
| `config/settings.json` | Flower speed and health, map and zone sizes, XP multiplier, petal orbit, mob behavior, drop timers, zoom |
| `config/mobs.json` | Every mob: health, damage, XP, size, speed, aggro range, chase acceleration, which zones it spawns in (min–max counts) and its drop table |
| `config/petals.json` | Every petal: rarity, damage, health, reload, color and special ability |
| `config/builds.json` | The builds bots aim for, petal families and stand-ins, and stepping-stone builds |

**Example: add a custom petal.** Add an entry to `petals.json`:
```json
"thorn": {
  "name": "Thorn", "rarity": "rare", "damage": 25, "health": 12, "reload": 2,
  "radius": 9, "trashXp": 50, "color": "#3a7d44", "outline": "#2a5c32", "shape": "triangle"
}
```
Then make a mob drop it, for example in `mobs.json` under `"bee"` → `"drops"`, add `"thorn": 0.05` for a 5% chance. It also appears automatically in the title-screen Petals tab.

**Example: make bees tougher.** In `mobs.json`, change the bee's `"health": 15` to `"health": 40`.

---

## Project structure

```
flower-game/
├── server.js            # Game server: world simulation, mobs, combat, multiplayer
├── bots.js              # Bot brains: builds, farming, fighting, healing
├── public/
│   ├── index.html       # Title screen, custom start menu
│   ├── client.js        # Rendering, animation, controls, inventory UI
│   └── fonts/           # Ubuntu Bold (petal and level-bar lettering)
├── config/
│   ├── settings.json
│   ├── mobs.json
│   └── petals.json
├── start-windows.bat    # Double-click starter (Windows)
├── start-mac.command    # Double-click starter (Mac)
└── package.json
```

**How it works:** the Node.js server runs the whole game, simulating movement, petals, mobs and damage 25 times per second. It sends each player what's near them over a WebSocket. Browsers only draw the world and send input, which keeps every player in sync and the game fair.

---

## Roadmap

- [x] Easy, Medium and Hard zones
- [x] "?" zone (Dark Ladybug, Yin Yang)
- [ ] Saved progress between sessions
- [x] Bots (first version)
- [ ] Online hosting so friends can join from anywhere

---

## License

Personal fan project, shared for friends to play and tinker with.
