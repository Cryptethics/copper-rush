// All gameplay numbers live here. Change a value here and every system,
// test and bot picks it up — no tuning constants scattered through code.
// Times are in seconds unless the name says Ms. Distances are in tiles.

/** Classic Rush — values copied 1:1 from copper-beta.html (do not drift). */
export const CLASSIC = {
  runMs: 30000,
  playerSpeed: 5.4,
  excludeR: 2, // manhattan radius around map starts with no copper
  fogR: 2,
  diamondScheduleMs: [5000, 10000, 15000, 20000, 25000],
  diamondTtlMs: 8000,
  maxActiveDiamonds: 2,
  magnetUnlockMs: 5000,
  speedUnlockMs: 10000,
  powerupDurationMs: 3500,
  magnetRadius: 2,
  speedMul: 1.5,
  comboWindowMs: 1000,
  comboMax: 25,
  riskZoneCount: 3,
  riskZoneSize: 8,
  riskCopperMult: 3,
  riskGhostBoost: 0.2,
  riskBoostDecayPerSec: 0.1,
  ghostMaxPlayerRatio: 1.05,
  mobileGhostMul: 0.95,
  frenzyMs: 5000,
  frenzyCopperMult: 2,
  richCopperCount: 3,
  catchRadius: 0.6,
  ghostDirectSeekDist: 2.0,
  ghostRepathTicks: 5,
  /** NEW in 2.0 (movement only, no scoring impact): perpendicular nudge at corners */
  cornerAssist: 0.35,
};

/** Diamond drop table (Classic). Sum = 1.0 */
export const CLASSIC_DIAMONDS = [
  { id: "BLUE50", color: "blue", label: "+50", prob: 0.4945, scoreAdd: 50 },
  { id: "BLUE75", color: "blue", label: "+75", prob: 0.25, scoreAdd: 75 },
  { id: "BLUE100", color: "blue", label: "+100", prob: 0.15, scoreAdd: 100 },
  { id: "GREEN125", color: "green", label: "x1.25", prob: 0.07, scoreMult: 1.25 },
  { id: "GREEN150", color: "green", label: "x1.5", prob: 0.025, scoreMult: 1.5 },
  { id: "GOLD2X", color: "gold", label: "x2", prob: 0.01, scoreMult: 2.0 },
  { id: "BLACK", color: "black", label: "JACKPOT", prob: 0.0005, jackpot: true },
] as const;
export type DiamondType = (typeof CLASSIC_DIAMONDS)[number];

export const CLASSIC_MUTATORS = [
  { id: "DENSE_COPPER", name: "Dense Copper", desc: "Rich copper veins worth 3x.", color: "#ffb347", richCopperRatio: 0.15 },
  { id: "DIAMOND_DAY", name: "Diamond Day", desc: "Diamonds spawn faster.", color: "#a8d4ff",
    diamondScheduleMs: [3000, 6500, 10000, 13500, 17000, 21000, 25000] },
  { id: "FAST_GAS", name: "Fast Gas", desc: "The gas accelerates faster.", color: "#6bffb6", ghostRatioBoost: 0.1 },
  { id: "HIGH_RISK", name: "High Risk", desc: "Risk zones pay x4. Gas hunts harder there.", color: "#ff5544",
    riskCopperMult: 4, riskGhostBoost: 0.3 },
] as const;
export type Mutator = (typeof CLASSIC_MUTATORS)[number];

/** Ghost speed ratio vs player, by elapsed seconds (Classic). */
export function classicGhostRatio(elapsedSec: number): number {
  if (elapsedSec <= 25) return 0.1 + (elapsedSec / 25) * (0.92 - 0.1);
  const p = Math.min(1, (elapsedSec - 25) / 5);
  return 0.92 + p * 0.4;
}

export function classicComboMult(count: number): number {
  if (count >= 25) return 1.5;
  if (count >= 20) return 1.4;
  if (count >= 15) return 1.3;
  if (count >= 10) return 1.2;
  if (count >= 5) return 1.1;
  return 1.0;
}

// ---------------------------------------------------------------------------
// Shared miner movement / digging (Deep Dive + Copper Royale)
// ---------------------------------------------------------------------------
export const MINER = {
  radius: 0.3,
  speed: 4.6,
  cornerAssist: 0.4,
  /** seconds of pushing needed to break a tile, by tile kind */
  digTime: { soft: 0.42, ore: 0.62, valve: 2.6 },
  swingCooldown: 0.38,
  swingDigDamage: 0.34, // seconds of dig progress applied by one swing
  swingRange: 1.25,
  swingArcCos: 0.2, // auto-aim cone (dot product threshold) for walls
  pickupRadius: 0.55,
  copperPerOre: [3, 5],
};

// ---------------------------------------------------------------------------
// Deep Dive
// ---------------------------------------------------------------------------
export const DEEP = {
  floors: 6, // floor 6 = boss
  startHp: 3,
  hurtInvuln: 1.4,
  hurtKnockback: 5.5,
  lightRadius: 4.2,
  /** per floor index (0-based), last entry = boss floor */
  floor: [
    { w: 30, h: 22, quota: 30, gasWake: 22, gasSpeed: 0.62, gasCount: 1, bats: 0, caveIns: 0, diamonds: 2, crates: 1, hardRatio: 0.08 },
    { w: 32, h: 24, quota: 45, gasWake: 20, gasSpeed: 0.68, gasCount: 1, bats: 2, caveIns: 0, diamonds: 2, crates: 2, hardRatio: 0.1 },
    { w: 34, h: 26, quota: 60, gasWake: 18, gasSpeed: 0.74, gasCount: 1, bats: 3, caveIns: 6, diamonds: 3, crates: 2, hardRatio: 0.12 },
    { w: 36, h: 26, quota: 75, gasWake: 16, gasSpeed: 0.8, gasCount: 2, bats: 4, caveIns: 5, diamonds: 3, crates: 2, hardRatio: 0.13 },
    { w: 38, h: 28, quota: 90, gasWake: 14, gasSpeed: 0.86, gasCount: 2, bats: 5, caveIns: 4, diamonds: 4, crates: 3, hardRatio: 0.14 },
    { w: 27, h: 27, quota: 0, gasWake: 0, gasSpeed: 0.7, gasCount: 0, bats: 2, caveIns: 3.5, diamonds: 2, crates: 3, hardRatio: 0 },
  ],
  /** gas speed ramps by this much per second after waking (fraction of player speed) */
  gasRampPerSec: 0.006,
  gasMaxRatio: 0.98,
  gasStunOnHit: 1.2, // gas pauses after touching the player
  batSpeed: 3.2,
  batHp: 2,
  batSwoopRange: 4.5,
  caveInWarn: 1.1,
  caveInRadius: 1.15,
  diamondScore: [25, 40, 60],
  floorClearBonus: 100,
  bossHp: 4, // valves to break
  bossSpeed: 0.62,
  bossPuffEvery: 4.5,
  comboWindow: 1.1,
};

export type UpgradeId =
  | "sharpPick" | "steelBoots" | "copperMagnet" | "heartyLunch" | "brightLamp"
  | "blastMiner" | "chainReaction" | "oreSense" | "comboKeeper" | "secondWind" | "gasMask";

export const UPGRADES: Record<UpgradeId, { name: string; desc: string; icon: string; max: number }> = {
  sharpPick: { name: "Sharp Pick", desc: "Dig 45% faster. Swings hit harder.", icon: "pick", max: 2 },
  steelBoots: { name: "Steel Boots", desc: "+12% move speed.", icon: "boot", max: 2 },
  copperMagnet: { name: "Copper Magnet", desc: "Pull copper from 2 tiles away.", icon: "magnet", max: 2 },
  heartyLunch: { name: "Hearty Lunch", desc: "+1 max heart and full heal.", icon: "heart", max: 3 },
  brightLamp: { name: "Bright Lamp", desc: "Lantern light +35%. Bats flee your light.", icon: "lamp", max: 1 },
  blastMiner: { name: "Blast Miner", desc: "Start each floor with 2 bombs. Bigger blasts.", icon: "bomb", max: 1 },
  chainReaction: { name: "Chain Reaction", desc: "Breaking ore can crack nearby rock.", icon: "chain", max: 1 },
  oreSense: { name: "Ore Sense", desc: "Ore veins drop +60% copper and glow in the dark.", icon: "eye", max: 1 },
  comboKeeper: { name: "Combo Keeper", desc: "Combo window +0.6s. Combo caps higher.", icon: "flame", max: 1 },
  secondWind: { name: "Second Wind", desc: "Survive a fatal hit once per floor.", icon: "wing", max: 1 },
  gasMask: { name: "Gas Mask", desc: "Gas is 12% slower and wakes later.", icon: "mask", max: 1 },
};

/** Two upgrades owned together unlock a named synergy. */
export const SYNERGIES = [
  { id: "demolition", name: "Demolition", needs: ["blastMiner", "chainReaction"] as UpgradeId[],
    desc: "Bomb blasts set off chain reactions in ore." },
  { id: "midas", name: "Midas Touch", needs: ["oreSense", "copperMagnet"] as UpgradeId[],
    desc: "Copper from ore flies straight to you." },
  { id: "rush", name: "Gold Rush", needs: ["steelBoots", "comboKeeper"] as UpgradeId[],
    desc: "At combo 10+, run 15% faster." },
];

// ---------------------------------------------------------------------------
// Copper Royale
// ---------------------------------------------------------------------------
export const ROYALE = {
  players: 6,
  matchSeconds: 180,
  mapW: 40,
  mapH: 40,
  hp: 3,
  respawnDelay: 3.0,
  spawnShield: 2.0,
  hitDamage: 1,
  hitStun: 0.32,
  stunImmunity: 1.1, // after a stun ends, new stuns are ignored this long
  hitKnockback: 3.2, // tiles/s impulse (decays fast)
  hitDropFrac: 0.15,
  hitDropMin: 1,
  koDropFrac: 0.5, // the other half is lost (burned) — no duplication, no farming profit
  dropPickupDelayForVictim: 0.8,
  dropLifetime: 30,
  bankRadius: 1.25,
  bankRatePerSec: 30,
  carrySlow: [ // [carried >=, speed multiplier]
    [140, 0.84],
    [70, 0.92],
  ] as [number, number][],
  leaderBountyBonus: 0.05, // extra drop fraction when hitting the bank leader
  regenAfter: 5, // seconds without damage before 1 hp regenerates
  regenEvery: 3,
  zone: {
    // [start second, shrink duration, end radius as fraction of initial radius]
    phases: [
      [40, 25, 0.72],
      [95, 25, 0.45],
      [150, 18, 0.22],
    ] as [number, number, number][],
    damageEvery: 1.0,
  },
  surgeSeconds: 30, // last 30s: copper picked is worth 2
  crateEvery: 9,
  maxCrates: 4,
  oreRespawnEvery: 3.5, // keeps late-game mining relevant
  abilities: {
    dash: { charges: 3, distance: 3.4, duration: 0.17, cooldown: 0.35 },
    bomb: { charges: 2, fuse: 0.9, radius: 1.9, throwRange: 4.5, dropFrac: 0.25, knock: 6 },
    magnet: { duration: 5.5, radius: 4.2 },
    shield: { duration: 4.0 },
    freeze: { radius: 3.6, duration: 1.5 },
  },
};

export type AbilityId = "dash" | "bomb" | "magnet" | "shield" | "freeze";
export const ABILITY_IDS: AbilityId[] = ["dash", "bomb", "magnet", "shield", "freeze"];

// ---------------------------------------------------------------------------
// Mine Wars — 3 v 3 team PvP. Every number of the mode lives here.
// Copper is a FIXED pot: nothing in this mode creates or destroys copper
// (see MineWarsSim.ledger()). Multipliers (Frenzy, cooperation vein) make a
// vein release its reserve FASTER — they never add copper to the map.
// ---------------------------------------------------------------------------
export type Profession = "sapper" | "hauler" | "guard" | "prospector";
export const PROFESSIONS: Profession[] = ["sapper", "hauler", "guard", "prospector"];
export type BotRole = "farmer" | "raider" | "guard";
export type BotDifficulty = "easy" | "normal" | "hard";
export type ShopItem = "pick" | "cart" | "turret" | "hire";
export const SHOP_ITEMS: ShopItem[] = ["pick", "cart", "turret", "hire"];

export const MINE_WARS = {
  teamSize: 3,
  matchSeconds: 720,
  frenzySeconds: 90,
  frenzyMult: 2,
  mapW: 64,
  mapH: 40,
  /** the match pot: copper on the map at start, never more, never less */
  totalCopper: 6000,
  /** share of the pot per vein kind (per vein); reserves are scaled to totalCopper */
  veinWeights: { big: 800, coop: 1000, small: 170, hidden: 140, starter: 200 },
  /** seconds of digging per chunk, copper per chunk (before multipliers) */
  veinChunkTime: 1.15,
  veinChunk: 3,
  /** one pick swing adds this many seconds of vein digging */
  veinSwingDig: 0.45,
  coopMult: 3,
  coopMinMiners: 2,
  /** a miner counts as "digging this vein" for this long after the last dig tick */
  coopWindow: 0.35,

  capacity: 100,
  haulerCapacity: 200,
  heavyFrac: 0.7, // above this share of capacity the miner is slowed
  heavySpeed: 0.8,

  smelterRadius: 1.6,
  depositPerSec: 45,
  /** base rectangle size (tiles), measured from the map edge */
  baseW: 9,
  baseH: 14,

  hp: 100,
  guardHp: 140,
  hitDamage: 20,
  pickDamagePerLevel: 5,
  swingCooldown: 0.6,
  hitKnockback: 2.4,
  respawnSeconds: 6,
  spawnShield: 2,
  wantedStreak: 3,
  visionRadius: 8.5,

  abilities: {
    sapper: { cooldown: 12, fuse: 1.5, radius: 2, damage: 40, throwRange: 4 },
    hauler: { cooldown: 10, duration: 3, speedMul: 1.6 },
    guard: { cooldown: 15, duration: 4, radius: 3, damageTaken: 0.5 },
    prospector: { cooldown: 12, duration: 5, radius: 10, digMul: 1.25 },
  },

  shop: {
    pick: { costs: [60, 90], digPerLevel: 0.25 },
    cart: { cost: 120, load: 150, hp: 80, speed: 2.3, digMul: 1.0, maxPerPlayer: 1 },
    turret: { cost: 100, range: 5, dps: 10, fireEvery: 0.5, hp: 300 },
    hire: { cost: 90, hp: 40, carry: 30, speed: 3.2, digMul: 0.6, maxPerPlayer: 2 },
  },

  bots: {
    // reaction: chance per tick to act on a combat opportunity; plan: ticks between re-plans
    easy: { reaction: 0.05, plan: 24, depositFrac: 0.55, aggression: 0.35 },
    normal: { reaction: 0.12, plan: 16, depositFrac: 0.65, aggression: 0.6 },
    hard: { reaction: 0.22, plan: 10, depositFrac: 0.75, aggression: 0.85 },
  },
};
