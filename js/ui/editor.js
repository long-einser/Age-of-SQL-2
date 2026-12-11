// SQL input: syntax highlighting, autocomplete (helper), command history.
(function (root) {
  const AOS = (root.AOS = root.AOS || {});
  const D = AOS.Data;

  const KEYWORDS = ('SELECT FROM WHERE AND OR NOT IN IS NULL LIKE BETWEEN ORDER BY GROUP HAVING LIMIT OFFSET AS JOIN LEFT ' +
    'INNER CROSS ON INSERT INTO VALUES UPDATE SET DELETE WITH RECURSIVE DISTINCT CASE WHEN THEN ELSE END ASC DESC EXISTS ' +
    'UNION ALL EXCEPT INTERSECT DEFAULT RETURNING CREATE ALTER DROP SHOW EVENT EVENTS SCHEDULE EVERY SECOND MINUTE DO BEGIN ' +
    'ENABLE DISABLE IF').split(' ');
  const FUNCTIONS = ['COUNT', 'SUM', 'AVG', 'MIN', 'MAX', 'ABS', 'ROUND', 'COALESCE', 'IFNULL', 'LENGTH', 'UPPER', 'LOWER',
    'RANDOM', 'dist', 'last_insert_rowid'];
  const HISTORY_KEY = 'aos2.history';

  function valueWords() {
    return [...new Set([
      ...D.TASKS, ...Object.keys(D.UNIT_TYPES), ...Object.keys(D.BUILDING_TYPES), ...D.RESOURCES,
      ...Object.keys(D.NODE_TYPES), ...D.TERRAIN,
    ])];
  }

  function escapeHtml(s) {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  function highlight(sql) {
    const tables = new Set(AOS.Schema.tables.map((t) => t.name));
    const columns = new Set(AOS.Schema.tables.flatMap((t) => t.columns.map((c) => c[0])));
    const kw = new Set(KEYWORDS);
    const fn = new Set(FUNCTIONS.map((f) => f.toUpperCase()));
    let out = '';
    const re = /(--[^\n]*)|('(?:[^']|'')*'?)|(\b\d+(?:\.\d+)?\b)|([A-Za-z_][A-Za-z0-9_]*)|([\s\S])/g;
    let m;
    while ((m = re.exec(sql))) {
      const [text, comment, str, num, word] = m;
      let cls = null;
      if (comment) cls = 'cmt';
      else if (str) cls = 'str';
      else if (num) cls = 'num';
      else if (word) {
        const up = word.toUpperCase();
        if (kw.has(up)) cls = 'kw';
        else if (fn.has(up)) cls = 'fn';
        else if (tables.has(word.toLowerCase())) cls = 'tbl';
        else if (columns.has(word.toLowerCase())) cls = 'col';
      }
      out += cls ? `<span class="hl-${cls}">${escapeHtml(text)}</span>` : escapeHtml(text);
    }
    return out + '\n';
  }

  class SqlEditor {
    constructor(textarea, pre, popup, opts) {
      this.ta = textarea;
      this.pre = pre;
      this.popup = popup;
      this.opts = opts;
      this.items = [];
      this.hiddenWords = new Set();
      this.index = 0;
      this.history = JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]');
      this.historyPos = this.history.length;
      this.draft = '';
      textarea.addEventListener('input', () => this.onInput());
      textarea.addEventListener('scroll', () => this.syncScroll());
      textarea.addEventListener('keydown', (e) => this.onKey(e));
      textarea.addEventListener('blur', () => setTimeout(() => this.closePopup(), 150));
      textarea.addEventListener('click', () => this.closePopup());
      popup.addEventListener('mousedown', (e) => {
        const li = e.target.closest('li');
        if (!li) return;
        e.preventDefault();
        this.index = Number(li.dataset.i);
        this.accept();
      });
      this.refresh();
    }

    get value() {
      return this.ta.value;
    }

    set value(v) {
      this.ta.value = v;
      this.refresh();
    }

    refresh() {
      this.pre.innerHTML = highlight(this.ta.value);
      this.syncScroll();
    }

    syncScroll() {
      this.pre.scrollTop = this.ta.scrollTop;
      this.pre.scrollLeft = this.ta.scrollLeft;
    }

    focus() {
      this.ta.focus();
    }

    // After an error the text stays for fixing, but typing replaces it.
    selectAll() {
      this.ta.select();
    }

    insert(text) {
      const { selectionStart: a, selectionEnd: b, value } = this.ta;
      const before = value.slice(0, a);
      const pad = before && !/[\s(,]$/.test(before) && !/^[\s),;]/.test(text) ? ' ' : '';
      this.ta.value = before + pad + text + value.slice(b);
      const pos = a + pad.length + text.length;
      this.ta.setSelectionRange(pos, pos);
      this.refresh();
      this.ta.focus();
    }

    onInput() {
      this.refresh();
      if (this.opts.helpers()) this.updatePopup();
      else this.closePopup();
    }

    onKey(e) {
      const open = this.popup.classList.contains('open');
      if (open && (e.key === 'ArrowDown' || e.key === 'ArrowUp') && !e.ctrlKey) {
        e.preventDefault();
        this.index = (this.index + (e.key === 'ArrowDown' ? 1 : -1) + this.items.length) % this.items.length;
        this.renderPopup();
        return;
      }
      if (open && e.key === 'Tab') {
        e.preventDefault();
        this.accept();
        return;
      }
      if (e.key === 'Escape') {
        if (open) {
          e.preventDefault();
          e.stopPropagation();
          this.closePopup();
        }
        return;
      }
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        this.closePopup();
        this.run();
        return;
      }
      if (e.ctrlKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        e.preventDefault();
        this.browseHistory(e.key === 'ArrowUp' ? -1 : 1);
      }
    }

    run() {
      const sql = this.ta.value.trim();
      if (!sql) return;
      if (this.history[this.history.length - 1] !== sql) {
        this.history.push(sql);
        if (this.history.length > 200) this.history.shift();
        localStorage.setItem(HISTORY_KEY, JSON.stringify(this.history));
      }
      this.historyPos = this.history.length;
      this.opts.onRun(sql);
    }

    browseHistory(step) {
      if (!this.history.length) return;
      if (this.historyPos === this.history.length) this.draft = this.ta.value;
      this.historyPos = Math.max(0, Math.min(this.history.length, this.historyPos + step));
      this.value = this.historyPos === this.history.length ? this.draft : this.history[this.historyPos];
      const end = this.ta.value.length;
      this.ta.setSelectionRange(end, end);
    }

    // ---------- autocomplete ----------

    context() {
      const caret = this.ta.selectionStart;
      const before = this.ta.value.slice(0, caret);
      const quotes = (before.match(/'/g) || []).length;
      const inString = quotes % 2 === 1;
      const m = inString ? /'([A-Za-z_]*)$/.exec(before) : /([A-Za-z_][A-Za-z0-9_]*)$/.exec(before);
      const prefix = m ? m[1] : '';
      const prevWord = (/([A-Za-z_]+)\s+[A-Za-z_]*$/.exec(before) || [])[1] || '';
      return { caret, before, inString, prefix, prevWord: prevWord.toUpperCase() };
    }

    suggestions(ctx) {
      const p = ctx.prefix.toLowerCase();
      if (ctx.inString) {
        return valueWords().filter((w) => w.startsWith(p) && w !== p && !this.hiddenWords.has(w)).map((w) => ({ text: w, kind: 'value' }));
      }
      const tables = AOS.Schema.tables.map((t) => t.name);
      if (['FROM', 'INTO', 'UPDATE', 'JOIN'].includes(ctx.prevWord)) {
        return tables.filter((t) => t.startsWith(p) && t !== p).map((t) => ({ text: t, kind: 'table' }));
      }
      if (!p) return [];
      const mentioned = tables.filter((t) => new RegExp('\\b' + t + '\\b', 'i').test(this.ta.value));
      const seen = new Set();
      const out = [];
      const add = (text, kind) => {
        const key = text.toLowerCase();
        if (seen.has(key) || !key.startsWith(p) || key === p) return;
        seen.add(key);
        out.push({ text, kind });
      };
      for (const t of mentioned) for (const c of AOS.Schema.columnNames(t)) add(c, 'column');
      for (const t of tables) add(t, 'table');
      for (const k of KEYWORDS) add(k, 'keyword');
      for (const f of FUNCTIONS) add(f + '(', 'function');
      for (const t of AOS.Schema.tables) for (const c of t.columns) add(c[0], 'column');
      return out;
    }

    updatePopup() {
      const ctx = this.context();
      this.ctx = ctx;
      this.items = this.suggestions(ctx).slice(0, 8);
      this.index = 0;
      if (!this.items.length) {
        this.closePopup();
        return;
      }
      this.renderPopup();
      this.positionPopup(ctx);
    }

    renderPopup() {
      this.popup.innerHTML = this.items
        .map((it, i) => `<li data-i="${i}" class="${i === this.index ? 'active' : ''}"><span>${escapeHtml(it.text)}</span><em>${it.kind}</em></li>`)
        .join('') + `<div class="ac-hint">Tab</div>`;
      this.popup.classList.add('open');
    }

    positionPopup(ctx) {
      const style = getComputedStyle(this.ta);
      const lines = ctx.before.split('\n');
      const line = lines.length - 1;
      const col = lines[lines.length - 1].length;
      const charW = this.charWidth(style);
      const lineH = parseFloat(style.lineHeight) || 18;
      const left = parseFloat(style.paddingLeft) + col * charW - this.ta.scrollLeft;
      const top = parseFloat(style.paddingTop) + (line + 1) * lineH - this.ta.scrollTop;
      const maxLeft = this.ta.clientWidth - 220;
      this.popup.style.left = Math.max(0, Math.min(maxLeft, left - ctx.prefix.length * charW)) + 'px';
      this.popup.style.top = top + 'px';
    }

    charWidth(style) {
      if (!this._charW) {
        const c = document.createElement('canvas').getContext('2d');
        c.font = `${style.fontSize} ${style.fontFamily}`;
        this._charW = c.measureText('MMMMMMMMMM').width / 10;
      }
      return this._charW;
    }

    accept() {
      const item = this.items[this.index];
      if (!item) return;
      const ctx = this.context();
      const start = ctx.caret - ctx.prefix.length;
      let text = item.text;
      if (ctx.inString) text += "'";
      const v = this.ta.value;
      this.ta.value = v.slice(0, start) + text + v.slice(ctx.caret);
      const pos = start + text.length;
      this.ta.setSelectionRange(pos, pos);
      this.closePopup();
      this.refresh();
    }

    closePopup() {
      this.popup.classList.remove('open');
      this.items = [];
    }
  }

  AOS.SqlEditor = SqlEditor;
  AOS.SqlHighlight = highlight;
})(window);
