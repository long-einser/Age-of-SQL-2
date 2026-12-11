// Campaign missions. Texts live in the i18n bundles under `mission.<id>.*`.
(function (root) {
  const AOS = (root.AOS = root.AOS || {});

  AOS.Campaign = [
    {
      id: 'settlement',
      seed: 1201,
      size: 'small',
      enemy: 'none',
      objectives: [
        { type: 'gather', resource: 'wood', amount: 300 },
        { type: 'gather', resource: 'food', amount: 200 },
        { type: 'build', building: 'house', count: 1 },
        { type: 'train', unit: 'villager', count: 3 },
      ],
    },
    {
      id: 'border_watch',
      seed: 3407,
      size: 'small',
      enemy: 'waves',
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
      allowTownHall: true,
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
})(typeof self !== 'undefined' ? self : globalThis);
