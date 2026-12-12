// Who "you" are in the running game: player 1 in single player, your seat in a LAN game, nobody while watching.
(function (root) {
  const AOS = (root.AOS = root.AOS || {});
  const D = AOS.Data;
  const view = { me: D.PLAYER_YOU, players: {}, spectator: false };

  AOS.Player = {
    set(init) {
      view.me = init.me == null ? D.PLAYER_YOU : init.me;
      view.players = init.players || {};
      view.spectator = !!init.spectator;
    },
    get me() {
      return view.me;
    },
    get spectator() {
      return view.spectator;
    },
    isMe(owner) {
      return !view.spectator && owner === view.me;
    },
    isAlly(owner) {
      if (this.isMe(owner)) return true;
      const a = view.players[owner];
      const me = view.players[view.me];
      return !view.spectator && !!(a && me && me.team && a.team === me.team);
    },
    name(owner) {
      return (view.players[owner] || {}).name || '';
    },
    // Everyone who plays (not the defender waves), in seat order.
    all() {
      return Object.values(view.players).filter((p) => !p.passive).sort((a, b) => a.id - b.id);
    },
  };
})(typeof self !== 'undefined' ? self : globalThis);
