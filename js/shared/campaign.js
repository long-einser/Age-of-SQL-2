// Campaign missions. Texts live in the i18n bundles under `mission.<id>.*`.
(function (root) {
  const AOS = (root.AOS = root.AOS || {});

  // Ordered as a learning path: each mission adds only a few new SQL ideas to the previous ones.
  AOS.Campaign = [
    {
      id: 'arrival',
      seed: 1101,
      size: 'small',
      enemy: 'none',
      objectives: [
        { type: 'working', task: 'wood', count: 2 },
        { type: 'gather', resource: 'wood', amount: 100 },
      ],
    },
    {
      id: 'settlement',
      seed: 1201,
      size: 'small',
      enemy: 'none',
      objectives: [
        { type: 'gather', resource: 'wood', amount: 200 },
        { type: 'gather', resource: 'food', amount: 100 },
        { type: 'build', building: 'house', count: 1 },
        { type: 'train', unit: 'villager', count: 3 },
      ],
    },
    {
      id: 'supplies',
      seed: 2203,
      size: 'small',
      enemy: 'none',
      objectives: [
        { type: 'gather', resource: 'gold', amount: 150 },
        { type: 'gather', resource: 'stone', amount: 150 },
        { type: 'build', building: 'farm', count: 1 },
      ],
    },
    {
      id: 'village',
      seed: 2609,
      size: 'small',
      enemy: 'none',
      startResources: { food: 300, wood: 300 },
      objectives: [
        { type: 'have_units', unit: 'villager', count: 12 },
        { type: 'build', building: 'house', count: 3 },
      ],
    },
    {
      id: 'recruits',
      seed: 3011,
      size: 'small',
      enemy: 'none',
      startResources: { food: 600, wood: 500, gold: 300, stone: 200 },
      extraUnits: [{ type: 'villager', count: 3 }],
      objectives: [
        { type: 'build', building: 'barracks', count: 1 },
        { type: 'build', building: 'archery_range', count: 1 },
        { type: 'train', unit: 'swordsman', count: 4 },
        { type: 'train', unit: 'archer', count: 3 },
      ],
    },
    {
      id: 'border_watch',
      seed: 3407,
      size: 'small',
      enemy: 'waves',
      townCenterHp: 0.6,
      startResources: { food: 400, wood: 500, gold: 250, stone: 300 },
      extraUnits: [{ type: 'villager', count: 2 }],
      waves: [
        { time: 180, units: { swordsman: 2 } },
        { time: 300, units: { swordsman: 3, archer: 1 } },
        { time: 420, units: { swordsman: 3, archer: 2, rider: 1 } },
      ],
      objectives: [
        { type: 'build', building: 'tower', count: 1 },
        { type: 'build', building: 'barracks', count: 1 },
        { type: 'repair', count: 1 },
        { type: 'survive', seconds: 480 },
      ],
    },
    {
      id: 'conquest',
      seed: 5813,
      size: 'medium',
      enemy: 'ai',
      difficulty: 'easy',
      startResources: { food: 500, wood: 500, gold: 300, stone: 300 },
      extraUnits: [{ type: 'villager', count: 3 }, { type: 'swordsman', count: 2 }, { type: 'archer', count: 2 }],
      objectives: [{ type: 'destroy', building: 'town_center' }],
    },
    {
      id: 'administration',
      seed: 7741,
      size: 'small',
      enemy: 'none',
      startResources: { food: 300, wood: 400, gold: 100, stone: 200 },
      extraUnits: [{ type: 'villager', count: 3 }],
      objectives: [
        { type: 'build', building: 'town_hall', count: 1 },
        { type: 'events', count: 1 },
        { type: 'have_units', unit: 'villager', count: 30 },
        { type: 'stock', resource: 'wood', amount: 1000 },
      ],
    },
  ];

  // Open after the previous mission; a mission that is done, or has a later one done, stays open for saves from before
  // missions were inserted in front of it.
  AOS.isMissionUnlocked = (index, done) =>
    index === 0 || done.includes(AOS.Campaign[index - 1].id) || AOS.Campaign.slice(index).some((m) => done.includes(m.id));

  // Id of the mission after `id`, or null after the last one and outside the campaign.
  AOS.nextMissionId = (id) => {
    const index = AOS.Campaign.findIndex((m) => m.id === id);
    const next = index < 0 ? null : AOS.Campaign[index + 1];
    return next ? next.id : null;
  };
})(typeof self !== 'undefined' ? self : globalThis);
