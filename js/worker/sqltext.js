// SQL text handling outside SQLite: tokenizing, splitting a command into statements and parsing the
// MySQL-style event statements (CREATE/ALTER/DROP EVENT, SHOW EVENTS) that SQLite does not know.
(function (root) {
  const AOS = (root.AOS = root.AOS || {});

  // Tokens carry their source range (s..e) so statements and event bodies can be cut out of the text.
  function tokenize(sql) {
    const tokens = [];
    let i = 0;
    const push = (t, s, e, v) => tokens.push({ t, v: v == null ? sql.slice(s, e) : v, s, e });
    while (i < sql.length) {
      const c = sql[i];
      if (/\s/.test(c)) i++;
      else if (c === '-' && sql[i + 1] === '-') while (i < sql.length && sql[i] !== '\n') i++;
      else if (c === '/' && sql[i + 1] === '*') {
        const end = sql.indexOf('*/', i + 2);
        i = end < 0 ? sql.length : end + 2;
      } else if (c === "'") {
        let j = i + 1;
        while (j < sql.length && !(sql[j] === "'" && sql[j + 1] !== "'")) j += sql[j] === "'" ? 2 : 1;
        push('str', i, Math.min(j + 1, sql.length));
        i = j + 1;
      } else if (c === '"' || c === '`' || c === '[') {
        const close = c === '[' ? ']' : c;
        const end = sql.indexOf(close, i + 1);
        const stop = end < 0 ? sql.length : end + 1;
        push('ident', i, stop, sql.slice(i + 1, end < 0 ? sql.length : end));
        i = stop;
      } else if (/[0-9]/.test(c)) {
        let j = i;
        while (j < sql.length && /[0-9.]/.test(sql[j])) j++;
        push('num', i, j);
        i = j;
      } else if (/[A-Za-z_]/.test(c)) {
        let j = i;
        while (j < sql.length && /[A-Za-z0-9_$]/.test(sql[j])) j++;
        push('word', i, j);
        i = j;
      } else {
        push('op', i, i + 1);
        i++;
      }
    }
    return tokens;
  }

  const isWord = (tok, w) => tok && tok.t === 'word' && tok.v.toUpperCase() === w;

  // Splits at top-level semicolons. An event body `DO BEGIN ... END` stays in one piece (CASE ... END inside is counted).
  function splitStatements(sql) {
    const tokens = tokenize(sql);
    const pieces = [];
    let start = 0, depth = 0, first = null, second = null, sawDo = false;
    for (let k = 0; k < tokens.length; k++) {
      const tok = tokens[k];
      if (first === null && tok.t !== 'op') first = tok;
      else if (second === null && first && tok !== first) second = tok;
      const eventStmt = first && second && (isWord(first, 'CREATE') || isWord(first, 'ALTER')) && isWord(second, 'EVENT');
      if (eventStmt && isWord(tok, 'DO')) sawDo = true;
      else if (eventStmt && sawDo && (isWord(tok, 'BEGIN') || (depth > 0 && isWord(tok, 'CASE')))) depth++;
      else if (depth > 0 && isWord(tok, 'END')) depth--;
      else if (tok.t === 'op' && tok.v === ';' && depth === 0) {
        const text = sql.slice(start, tok.s).trim();
        if (text) pieces.push(text);
        start = tok.e;
        first = second = null;
        sawDo = false;
      }
    }
    const rest = sql.slice(start).trim();
    if (rest && tokenize(rest).length) pieces.push(rest);
    return pieces;
  }

  const NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
  const UNITS = { SECOND: 1, SECONDS: 1, MINUTE: 60, MINUTES: 60 };

  function syntaxError(expected) {
    return { error: { key: 'err.eventSyntax', params: { expected } } };
  }

  // Returns null for ordinary SQL, {error} for malformed event statements, else the parsed command.
  function parseEventCommand(sql) {
    const tokens = tokenize(sql);
    if (isWord(tokens[0], 'SHOW') && isWord(tokens[1], 'EVENTS')) return tokens.length === 2 ? { kind: 'show' } : syntaxError('SHOW EVENTS');
    const verb = tokens[0] && tokens[0].t === 'word' ? tokens[0].v.toUpperCase() : '';
    if (!['CREATE', 'ALTER', 'DROP'].includes(verb) || !isWord(tokens[1], 'EVENT')) return null;
    let k = 2;
    const cmd = { kind: verb.toLowerCase() };
    if (verb === 'CREATE' && isWord(tokens[k], 'IF') && isWord(tokens[k + 1], 'NOT') && isWord(tokens[k + 2], 'EXISTS')) {
      cmd.ifNotExists = true;
      k += 3;
    }
    if (verb === 'DROP' && isWord(tokens[k], 'IF') && isWord(tokens[k + 1], 'EXISTS')) {
      cmd.ifExists = true;
      k += 2;
    }
    const nameTok = tokens[k++];
    if (!nameTok || (nameTok.t !== 'word' && nameTok.t !== 'ident') || !NAME_RE.test(nameTok.v)) {
      return { error: { key: 'err.eventName', params: { name: nameTok ? nameTok.v : '' } } };
    }
    cmd.name = nameTok.v;
    if (verb === 'DROP') return k === tokens.length ? cmd : syntaxError('DROP EVENT ' + cmd.name + ';');
    while (k < tokens.length) {
      const tok = tokens[k];
      if (isWord(tok, 'ON') && isWord(tokens[k + 1], 'SCHEDULE') && isWord(tokens[k + 2], 'EVERY')) {
        const num = tokens[k + 3], unit = tokens[k + 4];
        if (!num || num.t !== 'num' || !unit || !UNITS[unit.v.toUpperCase()]) return syntaxError('ON SCHEDULE EVERY 5 SECOND');
        cmd.every = Number(num.v) * UNITS[unit.v.toUpperCase()];
        k += 5;
      } else if (isWord(tok, 'ENABLE') || isWord(tok, 'DISABLE')) {
        cmd.enabled = isWord(tok, 'ENABLE');
        k++;
      } else if (isWord(tok, 'DO')) {
        const bodyText = sql.slice(tok.e).trim();
        const inner = tokenize(bodyText);
        let text = bodyText;
        if (isWord(inner[0], 'BEGIN')) {
          const last = inner[inner.length - 1];
          if (!isWord(last, 'END')) return syntaxError('DO BEGIN ... ; ... ; END');
          text = bodyText.slice(inner[0].e, last.s);
        }
        cmd.body = splitStatements(text);
        cmd.bodyText = bodyText;
        if (!cmd.body.length) return syntaxError('DO <SQL>');
        k = tokens.length;
      } else return syntaxError(verb === 'CREATE' ? 'ON SCHEDULE EVERY n SECOND [ENABLE|DISABLE] DO ...' : 'ON SCHEDULE ..., ENABLE, DISABLE, DO ...');
    }
    if (verb === 'CREATE' && (cmd.every == null || !cmd.body)) return syntaxError('CREATE EVENT name ON SCHEDULE EVERY n SECOND DO ...');
    if (verb === 'ALTER' && cmd.every == null && cmd.enabled == null && !cmd.body) return syntaxError('ENABLE, DISABLE, ON SCHEDULE ... or DO ...');
    return cmd;
  }

  AOS.SqlText = { tokenize, splitStatements, parseEventCommand };
})(typeof self !== 'undefined' ? self : globalThis);
