// Start screen: the real game runs in the background, two computer players fight it out and the camera follows the battle.
(function () {
  const AOS = window.AOS;
  const D = AOS.Data;
  const E = AOS.Engine;
  const SPECTATOR = AOS.Session.SPECTATOR;
  const SPEED = 1.5;
  const ROUND_SECONDS = 300; // a new map after this much game time, or when one side has won
  const REINFORCE_EVERY = 12;
  const ARMY = ['swordsman', 'swordsman', 'swordsman', 'swordsman', 'swordsman', 'archer', 'archer', 'archer', 'crossbowman', 'crossbowman', 'rider', 'rider', 'rider'];
  const CAMERA_EASE = 0.6; // share of the way to the battle per second
  const BATTLE_SCREEN_Y = 0.68; // the battle sits below the play button

  let renderer = null;
  let session = null;
  let state = null;
  let frame = 0;
  let last = 0;
  let acc = 0;
  let reinforceAt = 0;
  let cam = null;

  function townCenters() {
    const tcs = {};
    for (const b of Object.values(state.buildings)) if (b.type === 'town_center') tcs[b.owner] = b;
    return tcs;
  }

  // Each side sends an army from its town center toward the enemy's.
  function sendArmies(share) {
    const tcs = townCenters();
    for (const [own, enemy] of [[1, 2], [2, 1]]) {
      const from = tcs[own], to = tcs[enemy];
      if (!from || !to) continue;
      const x = from.x + 1 + (to.x - from.x) * share;
      const y = from.y + 1 + (to.y - from.y) * share;
      for (const type of ARMY) {
        const spot = E.freeSpotNear(state, Math.round(x), Math.round(y), 0);
        const u = E.createUnit(state, own, type, spot.x + 0.5, spot.y + 0.5);
        E.issueOrder(state, u, 'attack', to.x + 1, to.y + 1, null);
      }
    }
  }

  function newRound() {
    const players = [
      { id: 1, name: 'Blue', team: 1, ai: true, difficulty: 'hard' },
      { id: 2, name: 'Red', team: 2, ai: true, difficulty: 'hard' },
    ];
    state = E.createGame({ players, seed: Math.floor(Math.random() * 1000000), mapSize: 'small', difficulty: 'hard', mode: 'standard' });
    session = new AOS.Session.Session(null, state, [], () => '');
    const init = session.initMessage(SPECTATOR);
    AOS.Player.set({ me: SPECTATOR, spectator: true, players: state.players });
    renderer.setWorld(init);
    sendArmies(0.4);
    reinforceAt = REINFORCE_EVERY;
    cam = null;
    snapshot();
  }

  function snapshot() {
    session.collectEvents();
    renderer.applySnapshot(session.snapshot(SPECTATOR, false));
  }

  // The camera drifts toward the middle of all soldiers, so the fighting stays in view.
  function battleCenter() {
    let x = 0, y = 0, n = 0;
    for (const u of Object.values(state.units)) {
      if (u.type === 'villager') continue;
      x += u.x;
      y += u.y;
      n++;
    }
    if (n) return { x: x / n, y: y / n };
    const tcs = Object.values(townCenters());
    return tcs.length ? { x: tcs[0].x + 1.5, y: tcs[0].y + 1.5 } : { x: state.size / 2, y: state.size / 2 };
  }

  function moveCamera(dt) {
    const target = battleCenter();
    if (!cam) cam = Object.assign({}, target);
    const k = Math.min(1, CAMERA_EASE * dt);
    cam.x += (target.x - cam.x) * k;
    cam.y += (target.y - cam.y) * k;
    renderer.centerOn(cam.x, cam.y);
    renderer.pan(0, -renderer.height * (BATTLE_SCREEN_Y - 0.5));
  }

  function loop(now) {
    const dt = Math.min(0.1, (now - last) / 1000 || 0);
    last = now;
    acc += dt;
    while (acc >= D.TICK_SECONDS) {
      acc -= D.TICK_SECONDS;
      session.step(SPEED);
      if (state.time >= reinforceAt) {
        reinforceAt += REINFORCE_EVERY;
        sendArmies(0.3);
      }
      snapshot();
      if (state.result || state.time > ROUND_SECONDS) newRound();
    }
    moveCamera(dt);
    renderer.draw(now, D.TICK_SECONDS * 1000);
    frame = requestAnimationFrame(loop);
  }

  function onResize() {
    renderer.resize();
  }

  function start(canvas) {
    stop();
    renderer = new AOS.Renderer(canvas, document.createElement('canvas'));
    renderer.cam.zoom = 1.25;
    newRound();
    window.addEventListener('resize', onResize);
    last = performance.now();
    frame = requestAnimationFrame(loop);
  }

  function stop() {
    cancelAnimationFrame(frame);
    window.removeEventListener('resize', onResize);
    renderer = null;
    session = null;
    state = null;
  }

  AOS.Intro = { start, stop };
})();
