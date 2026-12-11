// Decorative village scene behind the main menu, drawn once with the game sprites.
(function (root) {
  const AOS = (root.AOS = root.AOS || {});
  const BLUE = '#2f6fd6';
  const RED = '#c83232';
  const hash = (x, y) => ((x * 73856093) ^ (y * 19349663)) >>> 0 & 15;

  function terrain(x, y) {
    const lake = Math.hypot(x - 15, y - 3);
    if (lake < 3) return 'water';
    if (lake < 4) return 'sand';
    return (x + y) % 7 === 0 && x > 8 ? 'dirt' : 'grass';
  }

  // ox/oy: screen position of tile (0, 0).
  function drawScene(canvas, ox, oy, time) {
    const S = AOS.Sprites;
    S.init();
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const iso = (x, y) => [ox + (x - y) * 32, oy + (x + y) * 16];
    const reach = Math.ceil(Math.max(canvas.width, canvas.height) / 32) + 4;
    for (let y = -reach; y < reach; y++) {
      for (let x = -reach; x < reach; x++) {
        const [cx, cy] = iso(x, y);
        if (cx < -64 || cx > canvas.width + 64 || cy < -32 || cy > canvas.height + 32) continue;
        S.drawTerrain(ctx, terrain(x, y), cx, cy, hash(x, y), time);
      }
    }
    const items = [];
    const add = (depth, draw) => items.push({ depth, draw });
    const node = (kind, list) => list.forEach(([x, y], i) => add(x + y, () => { const p = iso(x, y); S.drawNode(ctx, kind, p[0], p[1], { variant: i, amountFrac: 1, time }); }));
    node('tree', [[0, 3], [1, 2], [0, 5], [2, 1], [1, 6], [0, 8], [3, 0], [2, 9], [17, 10], [18, 11], [17, 12], [19, 9]]);
    node('gold', [[11, 12], [12, 12]]);
    node('berries', [[5, 11], [6, 11]]);
    const building = (type, x, y, size, color) => add(x + y + size, () => {
      const p = iso(x + size / 2 - 0.5, y + size / 2 - 0.5);
      S.drawBuilding(ctx, type, p[0], p[1] + 16, { size, color, progress: 1, hpFrac: 1, time });
    });
    building('town_center', 5, 5, 4, BLUE);
    building('barracks', 10, 3, 3, BLUE);
    building('house', 4, 10, 2, BLUE);
    building('house', 2, 11, 2, BLUE);
    building('tower', 15, 13, 1, RED);
    const unit = (type, x, y, color, opts) => add(x + y, () => { const p = iso(x, y); S.drawUnit(ctx, type, p[0], p[1], color, Object.assign({ t: time }, opts)); });
    for (let i = 0; i < 5; i++) unit('militia', 9 + (i % 3) * 0.7, 9 + Math.floor(i / 3) * 0.7, BLUE, { dir: 0.4, anim: 'idle' });
    for (let i = 0; i < 3; i++) unit('villager', 2.6 + i * 0.4, 3.4 + i, BLUE, { dir: Math.PI, anim: 'gather', carry: 'wood', t: time + i * 0.3 });
    for (let i = 0; i < 3; i++) unit('archer', 13.6 + i * 0.6, 12.2, RED, { dir: 3.5, anim: 'idle' });
    items.sort((a, b) => a.depth - b.depth).forEach((i) => i.draw());
  }

  // Fills the canvas to its CSS size, the village centred.
  function draw(canvas) {
    canvas.width = canvas.clientWidth;
    canvas.height = canvas.clientHeight;
    drawScene(canvas, canvas.width / 2, canvas.height / 2 - 340, 2);
  }

  AOS.MenuBackground = { draw, drawScene };
})(typeof self !== 'undefined' ? self : globalThis);
