const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');

// Runs the sprite renderer against a canvas stub; images "load" only if their file exists.
async function loadSprites() {
  const drawn = [];
  const missing = [];
  const context2d = () => new Proxy({ globalAlpha: 1 }, {
    get(target, key) {
      if (key in target) return target[key];
      if (key === 'drawImage') return (...args) => drawn.push(args);
      if (key === 'createImageData') return (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) });
      if (key === 'createRadialGradient') return () => ({ addColorStop() {} });
      return () => {};
    },
  });
  const window = {};
  const sandbox = {
    window, self: window, URL, Promise,
    createImageBitmap: async (img) => img,
    console: { error: (msg) => missing.push(msg) },
    document: {
      baseURI: 'http://game/index.html',
      currentScript: { src: 'http://game/js/ui/sprites.js?v=1' },
      createElement: () => ({ width: 0, height: 0, getContext: context2d }),
    },
    Image: class {
      constructor() { this.width = 2048; this.height = 2048; }
      async decode() {
        if (!fs.existsSync(path.join(root, new URL(this.src).pathname))) throw new Error('missing');
      }
    },
  };
  vm.createContext(sandbox);
  for (const f of ['js/shared/data.js', 'js/ui/sprite-atlas.js', 'js/ui/sprites.js']) {
    vm.runInContext(fs.readFileSync(path.join(root, f), 'utf8'), sandbox, { filename: f });
  }
  await window.AOS.Sprites.init();
  return { S: window.AOS.Sprites, D: window.AOS.Data, ctx: context2d(), drawn, missing };
}

test('every sheet of the sprite atlas exists as a file', async () => {
  const { missing } = await loadSprites();
  assert.deepStrictEqual(missing, []);
});

test('every building has a sprite for each construction, damage and food state', async () => {
  const { S, D, ctx, drawn } = await loadSprites();
  for (const type of Object.keys(D.BUILDING_TYPES)) {
    for (const progress of [0, 0.3, 0.6, 0.99, 1]) for (const hpFrac of [0, 0.3, 1]) for (const foodFrac of [0, 0.4, 1]) {
      const before = drawn.length;
      S.drawBuilding(ctx, type, 0, 0, { progress, hpFrac: hpFrac * progress, foodFrac, color: '#2f6fd6', time: 1 });
      assert.ok(drawn.length > before, `${type} ${progress} ${hpFrac} ${foodFrac}`);
    }
    assert.ok(S.buildingTop(type) > 0);
    const before = drawn.length;
    S.drawRubble(ctx, type, D.BUILDING_TYPES[type].size, 0, 0);
    assert.ok(drawn.length > before, type + ' rubble');
  }
});

test('every unit has a sprite for each animation, load and direction', async () => {
  const { S, D, ctx, drawn } = await loadSprites();
  for (const type of Object.keys(D.UNIT_TYPES)) {
    for (const anim of ['idle', 'walk', 'attack', 'gather', 'build']) for (const carry of [null, ...D.RESOURCES]) for (let dir = -4; dir < 4; dir += 0.7) {
      const before = drawn.length;
      S.drawUnit(ctx, type, 0, 0, '#c83232', { anim, carry, dir, t: 3.3 });
      assert.ok(drawn.length > before, `${type} ${anim} ${carry}`);
    }
  }
});

test('every resource node has a sprite for each variant and amount', async () => {
  const { S, ctx, drawn } = await loadSprites();
  for (const kind of ['tree', 'berries', 'gold', 'stone']) {
    for (let variant = 0; variant < 16; variant++) for (const amountFrac of [0, 0.01, 0.5, 0.99, 1]) {
      const before = drawn.length;
      S.drawNode(ctx, kind, 0, 0, { variant, amountFrac, time: 0 });
      assert.ok(drawn.length > before, `${kind} ${variant} ${amountFrac}`);
    }
  }
});

test('terrain spills only from higher layers and lists the neighbour bits', async () => {
  const { S } = await loadSprites();
  const map = ['grass', 'water', 'sand'];
  const at = (x, y) => (y === 0 && x >= 0 && x < 3 ? map[x] : null);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(S.terrainEdges(at, 1, 0))), [['sand', 2], ['grass', 8]]);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(S.terrainEdges(at, 0, 0))), []);
});
