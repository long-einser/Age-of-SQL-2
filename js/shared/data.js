// Game rules shared by the UI (window), the simulation (Web Worker) and the tests (Node).
(function (root) {
  const AOS = (root.AOS = root.AOS || {});

  const RESOURCES = ['food', 'wood', 'gold', 'stone'];

  const UNIT_TYPES = {
    villager: {
      hp: 25, attack: 3, range: 0, reload: 2.0, speed: 0.9, sight: 5,
      cost: { food: 50 }, trainTime: 12, trainedAt: 'town_center', bonus: {},
    },
    swordsman: {
      hp: 60, attack: 9, range: 0, reload: 2.0, speed: 0.9, sight: 5,
      cost: { food: 60, gold: 20 }, trainTime: 16, trainedAt: 'barracks', bonus: { rider: 6 },
    },
    archer: {
      hp: 30, attack: 4, range: 4.5, reload: 2.0, speed: 0.95, sight: 7, projectile: 'arrow',
      cost: { wood: 25, gold: 45 }, trainTime: 18, trainedAt: 'archery_range', bonus: { swordsman: 4 },
    },
    crossbowman: {
      hp: 40, attack: 6, range: 5, reload: 2.4, speed: 0.9, sight: 7, projectile: 'bolt',
      cost: { wood: 35, gold: 55 }, trainTime: 22, trainedAt: 'archery_range', bonus: { swordsman: 5 },
    },
    rider: {
      hp: 100, attack: 10, range: 0, reload: 1.9, speed: 1.5, sight: 6,
      cost: { food: 80, gold: 70 }, trainTime: 24, trainedAt: 'stable', bonus: { archer: 8, crossbowman: 8 },
    },
  };

  const BUILDING_TYPES = {
    town_center: {
      size: 3, hp: 2000, cost: { wood: 275, stone: 100 }, buildTime: 120, population: 5, sight: 8,
      trains: ['villager'], dropoff: true, attack: 3, range: 6, reload: 2.0, projectile: 'arrow',
    },
    house: { size: 2, hp: 550, cost: { wood: 30 }, buildTime: 20, population: 5, sight: 4, trains: [] },
    farm: { size: 3, hp: 300, cost: { wood: 60 }, buildTime: 15, population: 0, sight: 2, trains: [], food: 250 },
    barracks: { size: 3, hp: 1200, cost: { wood: 175 }, buildTime: 40, population: 0, sight: 5, trains: ['swordsman'] },
    archery_range: {
      size: 3, hp: 1200, cost: { wood: 175 }, buildTime: 40, population: 0, sight: 5, trains: ['archer', 'crossbowman'],
    },
    stable: { size: 3, hp: 1200, cost: { wood: 175 }, buildTime: 40, population: 0, sight: 5, trains: ['rider'] },
    // Required for events from hardcore mode up; hidden in standard mode (except where a mission allows it).
    town_hall: { size: 3, hp: 1500, cost: { wood: 200, stone: 150 }, buildTime: 60, population: 0, sight: 5, trains: [], maxPerPlayer: 1 },
    tower: {
      size: 1, hp: 700, cost: { wood: 25, stone: 125 }, buildTime: 40, population: 0, sight: 8, trains: [],
      attack: 6, range: 6.5, reload: 2.0, projectile: 'arrow',
    },
  };

  const NODE_TYPES = {
    tree: { resource: 'wood', amount: 100 },
    berries: { resource: 'food', amount: 150 },
    gold_mine: { resource: 'gold', amount: 400 },
    stone_mine: { resource: 'stone', amount: 350 },
  };

  AOS.Data = {
    PLAYER_YOU: 1,
    PLAYER_ENEMY: 2,
    // Owner of the Defender waves in multiplayer; single player keeps PLAYER_ENEMY for them.
    PLAYER_WAVES: 9,
    MAX_PLAYERS: 8,
    MAP_MAX_PLAYERS: { small: 4, medium: 6, large: 8 },
    RESOURCES,
    UNIT_TYPES,
    BUILDING_TYPES,
    NODE_TYPES,
    TASKS: ['idle', 'move', 'food', 'wood', 'gold', 'stone', 'build', 'repair', 'attack'],
    // Share of a building's cost that repairing it from 0 to full hp costs.
    REPAIR_COST: 0.5,
    GATHER_TASKS: ['food', 'wood', 'gold', 'stone'],
    GATHER_RATE: { food: 0.45, farm: 0.4, wood: 0.55, gold: 0.45, stone: 0.4 },
    CARRY_CAPACITY: 10,
    START_RESOURCES: { food: 200, wood: 200, gold: 100, stone: 200 },
    START_VILLAGERS: 3,
    POP_MAX: 200,
    QUEUE_MAX: 5,
    MELEE_RANGE: 0.9,
    RANGED_VS_BUILDING: 0.4,
    TERRAIN: ['grass', 'dirt', 'sand', 'water'],
    TICK_SECONDS: 0.1,
    MAX_STEP_SECONDS: 0.2,
    PLAYER_COLORS: { 1: '#2f6fd6', 2: '#c83232', 3: '#3a9a3a', 4: '#d8b020', 5: '#2aa7a7', 6: '#8a4ac8', 7: '#e07a20', 8: '#8a8a8a', 9: '#6a1414' },
    MAP_SIZES: { small: 48, medium: 64, large: 96 },
    // tableHelper: clickable data tab that writes SQL for beginners.
    // assist: villagers resume their old work after building/fighting, new foundations get a builder automatically.
    // townHallGold: a finished town hall adds `amount` gold every `every` seconds.
    MODES: {
      standard: { pause: true, help: true, helpToggle: true, tableHelper: true, assist: true, eventsNeedTownHall: false, eventGold: 0, townHallGold: { amount: 5, every: 30 } },
      hardcore: { pause: false, help: true, helpToggle: true, assist: true, eventsNeedTownHall: true, eventGold: 0 },
      ultra: { pause: false, help: false, helpToggle: false, assist: false, eventsNeedTownHall: true, eventGold: 0 },
      nightmare: { pause: false, help: false, helpToggle: false, assist: false, eventsNeedTownHall: true, eventGold: 1 },
    },
    // Defender waves: size = (base + wave * perWave) * difficulty factor; types join from the given wave on.
    DEFENDER: {
      firstWave: 180, interval: 90, base: 2, perWave: 1.5, maxWaveSize: 60, waveBonus: 50,
      unlock: { archer: 3, rider: 5, crossbowman: 7 },
      difficulty: { easy: 0.7, normal: 1, hard: 1.4 },
    },
    EVENT_MAX: 30,
    EVENT_MIN_SECONDS: 2,
    RALLY_TASKS: ['idle', 'food', 'wood', 'gold', 'stone', 'build'],
  };
})(typeof self !== 'undefined' ? self : globalThis);
