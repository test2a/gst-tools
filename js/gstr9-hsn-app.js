/*
 * GSTR-9 HSN Summary — UI controller.
 *
 * Reuses the merger's edit-cell pattern (a value in a cell, the change goes
 * through updateRow and the table re-renders) and its HSN rate arithmetic,
 * through GSTR9HSN. The page owns only: two tables (outward / inward), the
 * import box, the toolbar, and downloading.
 */
(function () {
  'use strict';

  var H = window.GSTR9HSN;
  var Core = window.GSTR1Core;
  var Masters = window.GSTMasters;
  var X = window.GSTXlsx;
  var Cols = window.GSTColumns;

  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };

  var state = {
    table: 'outward',
    outward: [],
    inward: [],
    turnoverKnown: false,
    turnover: null,
    above5Cr: false,
    undo: [],
    filter: '',
    bucket: 'all',
    recon: { outward: {}, inward: {} },
    importText: '',
    importFile: null
  };

  // ---------------------------------------------------------------------------
  // helpers
  // ---------------------------------------------------------------------------

  function esc(v) {
    return String(v === undefined || v === null ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function attr(v) { return esc(v); }
  function money(n) { return '\u20b9' + Core.formatINR(n); }
  function plural(n, one, many) { return n === 1 ? one : (many || one + 's'); }

  var ICONS = {
    check: '<path d="M20 6 9 17l-5-5"/>',
    alert: '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5"/><path d="M12 8h.01"/>',
    file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6"/>',
    upload: '<path d="M12 16V4"/><path d="m7 9 5-5 5 5"/><path d="M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3"/>',
    download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/><path d="M12 15V3"/>',
    copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
    trash: '<path d="M3 6h18"/><path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2"/><path d="m19 6-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    merge: '<path d="M6 3v6a3 3 0 0 0 3 3h6a3 3 0 0 1 3 3v6"/><circle cx="6" cy="3" r="2"/><circle cx="18" cy="21" r="2"/><path d="M18 3v6a3 3 0 0 1-3 3H9a3 3 0 0 0-3 3v6"/><circle cx="18" cy="3" r="2"/><circle cx="6" cy="21" r="2"/>',
    split: '<path d="M12 3v6"/><path d="M12 9 6 15v6"/><path d="M12 9l6 6v6"/>',
    code: '<path d="m16 18 6-6-6-6"/><path d="m8 6-6 6 6 6"/>',
    refresh: '<path d="M21 12a9 9 0 1 1-2.6-6.4"/><path d="M21 3v6h-6"/>',
    up: '<path d="m18 15-6-6-6 6"/>',
    down: '<path d="m6 9 6 6 6-6"/>',
    x: '<path d="M18 6 6 18M6 6l12 12"/>',
    table: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18M9 3v18"/>',
    spread: '<path d="M4 4h16v16H4z"/><path d="M4 9h16M4 14h16M9 4v16M15 4v16"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/>'
  };
  function icon(name, cls) {
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"' +
      (cls ? ' class="' + attr(cls) + '"' : '') + '>' + (ICONS[name] || ICONS.info) + '</svg>';
  }

  var NEW_KEY = '__NEW-NEW-ROW__';
  function isNew(row) { return !row.hsn_sc || row.hsn_sc === NEW_KEY; }

  var COLUMNS = [
    { field: 'hsn_sc', label: 'HSN / SAC', type: 'text', wide: false },
    { field: 'desc', label: 'Description', type: 'text', wide: true },
    { field: 'uqc', label: 'UQC', type: 'text', wide: false },
    { field: 'qty', label: 'Quantity', type: 'number' },
    { field: 'rt', label: 'Rate %', type: 'number' },
    { field: 'txval', label: 'Taxable value', type: 'number' },
    { field: 'iamt', label: 'IGST', type: 'number' },
    { field: 'camt', label: 'CGST', type: 'number' },
    { field: 'samt', label: 'SGST / UTGST', type: 'number' },
    { field: 'csamt', label: 'Cess', type: 'number' }
  ];

  var groups = { outward: 'gstr9-t17', inward: 'gstr9-t18' };

  // ---------------------------------------------------------------------------
  // persistence (local only; clearing site data clears the tables)
  // ---------------------------------------------------------------------------

  function save() {
    try {
      localStorage.setItem(groups.outward, JSON.stringify({ rows: state.outward, recon: state.recon.outward, turnoverKnown: state.turnoverKnown, turnover: state.turnover, above5Cr: state.above5Cr }));
      localStorage.setItem(groups.inward, JSON.stringify({ rows: state.inward, recon: state.recon.inward }));
    } catch (e) { /* private mode: keep working, just do not persist */ }
  }

  function load() {
    try {
      var o = JSON.parse(localStorage.getItem(groups.outward) || 'null');
      if (o) {
        state.outward = normalizeStored(H.withIds(o.rows || [], 1));
        state.recon.outward = o.recon || {};
        state.turnoverKnown = !!o.turnoverKnown;
        state.turnover = o.turnover || null;
        state.above5Cr = !!o.above5Cr;
      }
      var i = JSON.parse(localStorage.getItem(groups.inward) || 'null');
      if (i) {
        state.inward = normalizeStored(H.withIds(i.rows || [], 1));
        state.recon.inward = i.recon || {};
      }
    } catch (e) { /* start empty */ }
  }

  // Rows saved in an earlier session may predate a fix (for example the
  // leading-zero restoration on HSN codes); clean them on load so the grid
  // shows the corrected code, not just the check and the export.
  function normalizeStored(rows) {
    return rows.map(function (r) {
      r.hsn_sc = H.cleanCode(r.hsn_sc);
      r.uqc = H.normalizeUqc(r.uqc);
      return r;
    });
  }

  function currentRows() { return state.table === 'inward' ? state.inward : state.outward; }
  function setRows(rows) {
    if (state.table === 'inward') state.inward = rows; else state.outward = rows;
  }

  function pushUndo(label) {
    state.undo.push({
      table: state.table,
      rows: currentRows().map(H.cloneRow),
      outward: state.outward.map(H.cloneRow),
      inward: state.inward.map(H.cloneRow),
      label: label
    });
    if (state.undo.length > 50) state.undo.shift();
    updateUndoButton();
  }

  function undo() {
    var last = state.undo.pop();
    if (!last) return;
    if (last.outward) state.outward = last.outward;
    if (last.inward) state.inward = last.inward;
    if (last.table) state.table = last.table;
    updateUndoButton();
    commit('Undone: ' + last.label);
  }

  function updateUndoButton() {
    var b = $('#undoBtn');
    if (!b) return;
    b.disabled = !state.undo.length;
    b.title = state.undo.length ? 'Undo ' + state.undo[state.undo.length - 1].label : 'Nothing to undo';
  }

  // ---------------------------------------------------------------------------
  // Commit: validate, persist, redraw the parts that are not the grid, then
  // re-render the grid while keeping focus and caret where the user was.
  // ---------------------------------------------------------------------------

  function validateOptions() {
    var required = state.above5Cr ? 6 : (state.turnoverKnown && state.turnover ? H.requiredLength(state.turnover) : 0);
    return { requiredLength: required || 0 };
  }

  // Everything the filters need about the current table, computed once per
  // render: the check results, the duplicate ids, the digit requirement.
  function filterContext() {
    var opts = validateOptions();
    var v = H.validate(currentRows(), opts);
    var dupIds = [];
    v.duplicates.forEach(function (d) { d.ids.forEach(function (id) { dupIds.push(id); }); });
    return { requiredLength: opts.requiredLength, byId: v.byId, duplicateIds: dupIds, validation: v };
  }

  function commit(message, focusSelector) {
    var active = document.activeElement;
    if (!focusSelector && active && active.getAttribute && (active.getAttribute('data-hsn-field'))) {
      focusSelector = { id: active.getAttribute('data-ident'), field: active.getAttribute('data-hsn-field'), caret: caretOf(active) };
    }
    // The grid is rebuilt with innerHTML, which replaces the scroll container
    // and resets its scrollTop to 0. Remember where the user was so a
    // correction on row 400 does not throw them back to row 1.
    var wrapBefore = document.querySelector('#hsnGrid .edit-wrap');
    var scrollTop = wrapBefore ? wrapBefore.scrollTop : 0;
    save();
    renderSummary();
    renderGrid();
    var wrapAfter = document.querySelector('#hsnGrid .edit-wrap');
    if (wrapAfter && scrollTop) wrapAfter.scrollTop = scrollTop;
    renderStatus();
    renderFilters(filterContext());
    renderRecon();
    renderIssues();
    updateUndoButton();
    if (focusSelector) restoreFocus(focusSelector);
    if (message) toast(message);
  }

  function caretOf(input) {
    try { return { start: input.selectionStart, end: input.selectionEnd }; } catch (e) { return null; }
  }

  function restoreFocus(target) {
    var sel = '[data-ident="' + String(target.id).replace(/"/g, '\\"') + '"][data-hsn-field="' + target.field + '"]';
    var el = document.querySelector(sel);
    if (!el) return;
    // The grid is re-rendered on every commit, which resets the scroll of its
    // own wrap. Put the edited row back where it was before returning focus,
    // so a correction on row 400 does not throw the user back to row 1.
    var row = el.closest('tr');
    var wrap = el.closest('.edit-wrap');
    var outsideView = false;
    if (wrap && row) {
      var wr = wrap.getBoundingClientRect();
      var rr = row.getBoundingClientRect();
      outsideView = rr.top < wr.top || rr.bottom > wr.bottom;
    }
    el.focus({ preventScroll: true });
    if (outsideView && row) row.scrollIntoView({ block: 'center' });
    if (target.caret && typeof el.setSelectionRange === 'function') {
      try { el.setSelectionRange(target.caret.start, target.caret.end); } catch (e) { /* number inputs */ }
    }
  }

  function toast(message) {
    var el = $('#toast');
    if (!el) return;
    el.textContent = message;
    el.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { el.classList.remove('show'); }, 2600);
  }

  // ---------------------------------------------------------------------------
  // Render: header totals and the two-table switch
  // ---------------------------------------------------------------------------

  function renderSummary() {
    var out = H.validate(state.outward, validateOptions());
    var inw = H.validate(state.inward, validateOptions());
    var el = $('#hsnSummary');
    if (!el) return;
    var totalTax = out.totals.iamt + out.totals.camt + out.totals.samt + out.totals.csamt;
    var dupCount = out.duplicateCount + inw.duplicateCount;
    var errCount = out.errorRows + inw.errorRows;
    el.innerHTML = [
      stat('Rows', (out.totals.rows + inw.totals.rows).toLocaleString('en-IN'), out.totals.rows + ' outward · ' + inw.totals.rows + ' inward'),
      stat('Taxable value', money(out.totals.txval), 'outward · Table 17'),
      stat('Tax', money(totalTax), 'IGST ' + Core.compactINR(out.totals.iamt) + ' · CGST ' + Core.compactINR(out.totals.camt) + ' · SGST ' + Core.compactINR(out.totals.samt)),
      stat('Portal match', errCount ? errCount + ' ' + plural(errCount, 'row') + ' to fix' : 'Ready', dupCount ? dupCount + ' duplicate ' + plural(dupCount, 'key') : (errCount ? 'see the red rows' : 'codes, UQC and rate all match'),
        errCount ? 'err' : 'ok')
    ].join('');
    // tab counts
    var bOut = $('#tab-count-outward'), bIn = $('#tab-count-inward');
    if (bOut) bOut.textContent = state.outward.length;
    if (bIn) bIn.textContent = state.inward.length;
  }

  function stat(label, value, foot, kind) {
    return '<div class="stat-card">' +
      '<div class="stat-label">' + esc(label) + '</div>' +
      '<div class="stat-value">' + esc(value) + '</div>' +
      '<div class="stat-foot' + (kind === 'err' ? ' warn' : '') + '">' + esc(foot) + '</div>' +
      '</div>';
  }

  function renderStatus() {
    var v = H.validate(currentRows(), validateOptions());
    var el = $('#gridStatus');
    if (!el) return;
    var t = v.totals;
    el.innerHTML = '<span>' + t.rows + ' ' + plural(t.rows, 'row') + '</span>' +
      '<span class="sep">·</span><span>taxable <b>' + esc(money(t.txval)) + '</b></span>' +
      '<span class="sep">·</span><span>tax <b>' + esc(money(t.iamt + t.camt + t.samt + t.csamt)) + '</b></span>' +
      (v.errorRows ? '<span class="sep">·</span><span style="color:var(--rose)">' + v.errorRows + ' ' + plural(v.errorRows, 'row') + ' with errors</span>' : '') +
      (state.bucket && state.bucket !== 'all' ? '<span class="sep">·</span><span>showing ' + esc(H.FILTERS[state.bucket].label.toLowerCase()) + '</span>' : '') +
      (state.filter ? '<span class="sep">·</span><span>matching “' + esc(state.filter) + '”</span>' : '');
  }

  // ---------------------------------------------------------------------------
  // Render: the grid
  // ---------------------------------------------------------------------------

  function visibleRows(rows, ctx) {
    var text = state.filter.trim().toUpperCase();
    var base = H.filterRows(rows, state.bucket || 'all', ctx || filterContext());
    if (!text) return base;
    return base.filter(function (r) {
      return String(r.hsn_sc || '').toUpperCase().indexOf(text) !== -1 ||
        String(r.desc || '').toUpperCase().indexOf(text) !== -1 ||
        String(r.uqc || '').toUpperCase().indexOf(text) !== -1;
    });
  }

  // The filter chips: one per bucket, with its count. The count is on the
  // whole table, not the text search, so a chip always says how many rows in
  // this table answer that question.
  function renderFilters(ctx) {
    var el = $('#hsnFilters');
    if (!el) return;
    var counts = H.filterCounts(currentRows(), ctx);
    el.innerHTML = Object.keys(H.FILTERS).map(function (key) {
      var n = counts[key];
      var active = (state.bucket || 'all') === key;
      // A bucket with nothing in it is still shown, greyed, so the user can
      // see the check ran and found nothing.
      return '<button class="filter-chip' + (active ? ' is-active' : '') + (n ? '' : ' is-empty') + '" data-action="filter-bucket" data-bucket="' + attr(key) + '">' +
        esc(H.FILTERS[key].label) + '<span class="chip-count">' + n + '</span></button>';
    }).join('');
  }

  // Reconciliation panel: inputs are built once so typing never loses focus;
  // renderRecon only updates each head's actual/diff and red/green state.
  function initReconGrid() {
    var el = $('#reconGrid');
    if (!el) return;
    el.innerHTML = H.RECON_HEADS.map(function (h) {
      return '<div class="recon-cell" data-recon="' + h.key + '">' +
        '<label for="recon_' + h.key + '">' + esc(h.label) + '</label>' +
        '<input class="input recon-input" id="recon_' + h.key + '" data-recon-input="' + h.key + '" type="text" inputmode="decimal" placeholder="Enter ₹" autocomplete="off">' +
        '<div class="recon-line"><span class="recon-actual"></span><span class="recon-diff"></span></div>' +
        '</div>';
    }).join('');
  }

  function renderRecon() {
    var panel = $('#reconPanel');
    if (!panel) return;
    var targets = state.recon[state.table] || {};
    var res = H.reconcile(currentRows(), targets, 1);
    var byKey = {};
    res.heads.forEach(function (h) { byKey[h.key] = h; });
    H.RECON_HEADS.forEach(function (h) {
      var r = byKey[h.key];
      var cell = panel.querySelector('[data-recon="' + h.key + '"]');
      if (!cell) return;
      var input = cell.querySelector('input');
      if (input && document.activeElement !== input) input.value = targets[h.key] || '';
      cell.className = 'recon-cell' + (r.state === 'off' ? ' is-off' : r.state === 'ok' ? ' is-ok' : '');
      var a = cell.querySelector('.recon-actual');
      var d = cell.querySelector('.recon-diff');
      if (a) a.textContent = 'table ' + money(r.actual);
      if (d) {
        if (r.state === 'unset') d.textContent = '';
        else if (r.state === 'ok') d.textContent = '✓ ties';
        else d.textContent = (r.diff > 0 ? '+' : '') + money(r.diff);
      }
    });
    panel.classList.toggle('has-issue', res.active && !res.ok);
    panel.classList.toggle('is-ok', res.active && res.ok);
    var st = $('#reconStatus');
    if (st) {
      if (!res.active) st.textContent = 'Enter one or more figures to reconcile';
      else if (res.ok) st.textContent = 'Reconciled ✓';
      else st.textContent = res.heads.filter(function (h) { return h.state === 'off'; }).length + ' off';
      st.className = 'recon-status' + (res.active ? (res.ok ? ' ok' : ' off') : '');
    }
    updateRateRecon();
  }

  // Rate-wise reconciliation: the target rows are stored per table in
  // state.recon[table].rates; inputs are built here so typing never loses
  // focus, while updateRateRecon only refreshes each rate's comparison line.
  var RATE_RECON_FIELDS = [
    { key: 'txval', label: 'Taxable' },
    { key: 'iamt', label: 'IGST' },
    { key: 'camt', label: 'CGST' },
    { key: 'samt', label: 'SGST' },
    { key: 'csamt', label: 'Cess' }
  ];

  function reconState() {
    if (!state.recon[state.table]) state.recon[state.table] = {};
    return state.recon[state.table];
  }

  function buildRateRecon() {
    var panel = $('#reconRatePanel');
    if (!panel) return;
    var st = reconState();
    var on = !!st.rateWise;
    panel.hidden = !on;
    var toggle = $('#reconRateWise');
    if (toggle) toggle.checked = on;
    if (!on) return;
    if (!Array.isArray(st.rates)) st.rates = [];
    if (!st.rates.length) {
      // Start with the rates the table actually has, so the user only types
      // the amounts beside each rate.
      H.totalsByRate(currentRows()).forEach(function (g) {
        st.rates.push({ rate: String(g.rate), txval: '', iamt: '', camt: '', samt: '', csamt: '' });
      });
      if (!st.rates.length) st.rates.push({ rate: '', txval: '', iamt: '', camt: '', samt: '', csamt: '' });
      save();
    }
    var grid = $('#reconRateGrid');
    if (!grid) return;
    grid.innerHTML = st.rates.map(function (row, i) {
      return '<div class="rate-recon-row" data-rate-row="' + i + '">' +
        '<div class="rate-recon-inputs">' +
          '<label>Rate %<input class="input" data-recon-rate-row="' + i + '" data-recon-rate-field="rate" value="' + attr(row.rate || '') + '" inputmode="decimal" autocomplete="off"></label>' +
          RATE_RECON_FIELDS.map(function (f) {
            return '<label>' + esc(f.label) + '<input class="input" data-recon-rate-row="' + i + '" data-recon-rate-field="' + f.key + '" value="' + attr(row[f.key] || '') + '" inputmode="decimal" autocomplete="off"></label>';
          }).join('') +
          '<button class="row-bin" type="button" data-action="remove-recon-rate" data-row="' + i + '" title="Remove this rate">' + icon('trash') + '</button>' +
        '</div>' +
        '<div class="rate-recon-result" data-rate-result="' + i + '"></div>' +
        '</div>';
    }).join('');
    updateRateRecon();
  }

  function updateRateRecon() {
    var st = reconState();
    if (!st.rateWise) return;
    var grid = $('#reconRateGrid');
    if (!grid) return;
    var res = H.reconcileByRate(currentRows(), st.rates || [], 1);
    res.groups.forEach(function (g, i) {
      var rowEl = grid.querySelector('[data-rate-row="' + i + '"]');
      if (!rowEl) return;
      rowEl.className = 'rate-recon-row' + (g.state === 'off' ? ' is-off' : g.state === 'ok' ? ' is-ok' : '');
      var out = rowEl.querySelector('[data-rate-result="' + i + '"]');
      if (!out) return;
      out.innerHTML = '<span>' + (g.tableRows ? g.tableRows + ' ' + (g.tableRows === 1 ? 'row' : 'rows') + ' in table' : 'no rows at this rate') + '</span>' +
        g.heads.map(function (h) {
          var detail = h.state === 'unset' ? ''
            : h.state === 'ok' ? ' ✓'
            : ' (' + (h.diff > 0 ? '+' : '') + esc(money(h.diff)) + ')';
          return '<span class="rate-head' + (h.state === 'off' ? ' off' : h.state === 'ok' ? ' ok' : '') + '">' +
            esc(h.label) + ' ' + esc(money(h.actual)) + detail + '</span>';
        }).join('');
    });
    var rs = $('#reconRateStatus');
    if (rs) {
      if (!res.active) rs.textContent = 'Enter amounts for a rate';
      else if (res.ok) rs.textContent = 'Rate-wise reconciled ✓';
      else rs.textContent = res.groups.filter(function (g) { return g.state === 'off'; }).length + ' rate(s) off';
      rs.className = 'recon-status' + (res.active ? (res.ok ? ' ok' : ' off') : '');
    }
    var extra = $('#reconRateExtra');
    if (extra) {
      extra.textContent = res.extraRates.length
        ? 'Rates in the table not entered here: ' + res.extraRates.map(function (g) { return g.rate + '% (' + g.rows + ' ' + (g.rows === 1 ? 'row' : 'rows') + ')'; }).join(', ')
        : '';
    }
  }

  function renderGrid() {
    var el = $('#hsnGrid');
    if (!el) return;
    var ctx = filterContext();
    var rows = currentRows();
    var v = ctx.validation;
    var shown = visibleRows(rows, ctx);
    if (!shown.length) {
      el.innerHTML = emptyState();
      return;
    }
    var head = '<div class="table-wrap edit-wrap"><table class="edit-table hsn-table"><thead><tr>' +
      '<th class="col-idx">#</th>' +
      COLUMNS.map(function (c) { return '<th' + (c.wide ? ' class="col-wide"' : '') + '>' + esc(c.label) + '</th>'; }).join('') +
      '<th class="col-issue">Portal</th><th class="col-actions"></th></tr></thead><tbody>' +
      shown.map(function (r) {
        var res = v.byId[r.id];
        return rowHtml(r, res, rows.indexOf(r) + 1);
      }).join('') +
      '</tbody></table></div>';
    el.innerHTML = head;
  }

  function rowHtml(row, res, index) {
    var dup = res && res.issues.some(function (i) { return i.code === 'duplicate'; });
    // Highlight only the field a finding names. A row-level error that names
    // no field (a duplicate) marks the row, not every cell in it.
    var issueFields = {};
    (res ? res.issues : []).forEach(function (i) { if (i.code !== 'duplicate') issueFields[i.field] = issueFields[i.field] || i.severity; });
    var cls = 'row-' + (res ? res.severity : 'ok');
    if (isNew(row)) cls += ' row-added';
    if (dup) cls += ' row-dup';

    var cells = COLUMNS.map(function (c) {
      return '<td' + (c.wide ? ' class="col-wide"' : '') + '>' + cellInput(row, c, issueFields[c.field]) + '</td>';
    }).join('');

    var badge = '';
    if (res) {
      var shown = res.issues.filter(function (i) { return !i.quiet; });
      if (res.severity === 'error') {
        badge = '<button class="status warn issue-chip" data-action="row-issues" data-id="' + attr(row.id) + '" title="' + attr(res.issues.filter(function (i) { return i.severity === 'error'; }).map(function (i) { return i.message; }).join(' ')) + '">' + icon('alert') + Math.max(1, shown.filter(function (i) { return i.severity === 'error'; }).length) + '</button>';
      } else if (res.severity === 'warning') {
        badge = '<button class="status info issue-chip" data-action="row-issues" data-id="' + attr(row.id) + '" title="' + attr(res.issues.map(function (i) { return i.message; }).join(' ')) + '">' + icon('info') + 'check</button>';
      } else {
        badge = '<span class="status ok issue-chip is-ok" title="Valid on the portal">' + icon('check') + 'ok</span>';
      }
    }

    var actions = '<div class="row-tools">' +
      '<button class="row-bin" data-action="dup-row" data-id="' + attr(row.id) + '" title="Duplicate this row">' + icon('copy') + '</button>' +
      '<button class="row-bin" data-action="split-row" data-id="' + attr(row.id) + '" title="Split into two rows (one HSN / rate per row)">' + icon('split') + '</button>' +
      '<button class="row-bin" data-action="move-up" data-id="' + attr(row.id) + '" title="Move up">' + icon('up') + '</button>' +
      '<button class="row-bin" data-action="move-down" data-id="' + attr(row.id) + '" title="Move down">' + icon('down') + '</button>' +
      '<button class="row-bin" data-action="delete-row" data-id="' + attr(row.id) + '" title="Delete this row">' + icon('trash') + '</button>' +
      '</div>';

    return '<tr class="' + cls + '" data-row="' + attr(row.id) + '">' +
      '<td class="col-idx mono">' + index + '</td>' + cells +
      '<td class="col-issue">' + badge + '</td>' +
      '<td class="col-actions">' + actions + '</td></tr>' +
      (res && res.issues.length
        ? '<tr class="row-issues-line ' + res.severity + '" data-for="' + attr(row.id) + '"><td colspan="' + (COLUMNS.length + 3) + '"><div class="issue-list">' +
          res.issues.map(function (i) { return '<span class="issue-line">' + icon(i.severity === 'error' ? 'alert' : 'info') + esc(i.message) + '</span>'; }).join('') +
          repairChips(row, res) +
          '</div></td></tr>'
        : '');
  }

  // When the HSN code is the problem, offer the codes the master actually
  // holds around it — the longer ones under a short code, or its parent —
  // so the user picks a valid code instead of retyping blind. Shown only for
  // hsn-short / hsn-unknown, never as an automatic change.
  function repairChips(row, res) {
    var needs = res.issues.some(function (i) { return i.code === 'hsn-short' || i.code === 'hsn-unknown'; });
    if (!needs) return '';
    var opts = H.repairOptions(row.hsn_sc, validateOptions().requiredLength, 6);
    var list = opts.extend.length ? opts.extend : (opts.sibling.length ? opts.sibling : opts.parent);
    if (!list.length) {
      return '<span class="issue-line faint">No valid code under this one — it is not a heading the master knows.</span>';
    }
    var label = opts.extend.length
      ? 'Valid ' + (validateOptions().requiredLength || '') + '-digit codes under ' + esc(row.hsn_sc) + ':'
      : (opts.sibling.length ? 'Valid codes under the same heading:' : 'This parent code exists:');
    return '<span class="issue-line repair-line">' + esc(label) +
      list.map(function (code) {
        return '<button class="repair-chip" data-action="use-hsn" data-id="' + attr(row.id) + '" data-code="' + attr(code) + '" title="Replace the code with ' + attr(code) + '">' + esc(code) + '</button>';
      }).join('') +
      '</span>';
  }

  function cellInput(row, col, severity) {
    var value = row[col.field];
    var cls = 'cell-input' + (col.type === 'number' ? ' num' : '') +
      (col.field === 'hsn_sc' ? ' mono' : '') +
      (isNew(row) && (col.field === 'hsn_sc' || col.field === 'uqc') ? ' is-empty' : '') +
      (severity === 'error' ? ' is-invalid' : severity === 'warning' ? ' is-warn' : '');
    if (col.field === 'uqc') {
      var uqc = H.normalizeUqc(value);
      var valid = Masters.uqcValid(uqc);
      var service = H.isServiceCode(row.hsn_sc);
      var title = valid ? Masters.uqcDesc(uqc) : 'Not a portal UQC';
      return '<div class="uqc-cell">' +
        '<input class="' + cls + '" list="uqcList" data-hsn-field="uqc" data-ident="' + attr(row.id) + '" ' +
        'value="' + attr(value || '') + '" placeholder="' + (service ? 'NA' : 'UQC') + '" title="' + attr(title) + '" autocomplete="off" spellcheck="false">' +
        (valid ? '<span class="uqc-dot ' + (service && uqc === 'NA' ? 'svc' : 'ok') + '" title="' + attr(title) + '"></span>'
          : (String(value || '').trim() ? '<span class="uqc-dot bad" title="Not a valid UQC"></span>' : '')) +
        '</div>';
    }
    var isNum = col.type === 'number';
    return '<input class="' + cls + '" data-hsn-field="' + col.field + '" data-ident="' + attr(row.id) + '" ' +
      (isNum ? 'inputmode="decimal" ' : '') +
      'value="' + attr(value === undefined || value === null ? '' : value) + '" placeholder="' + (col.field === 'hsn_sc' ? 'HSN or SAC' : isNum ? '0' : '') + '" ' +
      (col.field === 'desc' ? 'title="Optional description" ' : '') +
      (col.field === 'hsn_sc' ? 'list="hsnList" autocomplete="off" spellcheck="false" ' : '') +
      (col.field === 'rt' ? 'step="0.01" ' : '') +
      '>';
  }

  function emptyState() {
    if (state.filter) {
      return '<p class="empty-state">' + icon('search') + 'No row matches “' + esc(state.filter) + '”. <button class="btn btn-ghost btn-sm" data-action="clear-filter">Clear the filter</button></p>';
    }
    return '<p class="empty-state">' + icon('table') +
      'No HSN rows yet. Paste a block from Excel above, drop a file, or ' +
      '<button class="link-btn" data-action="add-row">add a blank row</button> and type it in.</p>';
  }

  // ---------------------------------------------------------------------------
  // Import
  // ---------------------------------------------------------------------------

  function importPaste() {
    var text = ($('#importText') || {}).value || '';
    if (!text.trim()) { toast('Paste the rows first'); return; }
    // A block copied out of Excel is tab-separated; a JSON document pasted in
    // is recognised by its first character, so one box serves both.
    if (X.looksLikeJson(text)) {
      applyImport({ kind: 'json', text: text, source: 'paste' }, 'Paste (JSON)');
    } else {
      applyImport({ kind: 'table', rows: X.parseCsvText(text), source: 'paste' }, 'Paste');
    }
  }

  function importFile() {
    var input = $('#importFile');
    if (!input || !input.files || !input.files.length) { toast('Choose a file first'); return; }
    var file = input.files[0];
    var kind = importKind(file.name);
    var reader = new FileReader();
    reader.onload = function () {
      var buf = reader.result;
      handleFileBuffer(buf, file.name, kind);
    };
    reader.onerror = function () { setImportMessage('err', 'The browser could not read that file.'); };
    reader.readAsArrayBuffer(file);
    input.value = '';
  }

  function importKind(name) {
    if (/\.json$/i.test(name)) return 'json';
    return 'table';
  }

  function handleFileBuffer(buf, name, kind) {
    if (kind === 'json') {
      var text = new TextDecoder('utf-8').decode(new Uint8Array(buf));
      var workDoc = null;
      try { workDoc = JSON.parse(String(text).replace(/^\uFEFF/, '')); } catch (e) { /* applyImport reports */ }
      if (H.isWorkFile(workDoc)) {
        // A saved work file knows which table it came from.
        applyWorkResults([{
          name: name,
          table: workDoc.table === 'inward' ? 'inward' : 'outward',
          rows: H.rowsFromWork(workDoc),
          settings: workDoc.settings
        }]);
        return;
      }
      applyImport({ kind: 'json', text: text, source: name }, name);
      return;
    }
    X.read(buf, name).then(function (book) {
      var sheetIndex = Number(($('#importSheet') || {}).value || 0);
      var sheet = book.sheets[sheetIndex] || book.sheets[0];
      if (!sheet) { setImportMessage('err', 'That workbook has no sheet.'); return; }
      fillSheetPicker(book.sheets, sheetIndex);
      applyImport({ kind: 'table', rows: sheet.rows, source: name }, name + ' · ' + sheet.name);
    }, function (err) {
      setImportMessage('err', err.message || 'Could not read that file.');
    });
  }

  function fillSheetPicker(sheets, active) {
    var el = $('#importSheetWrap');
    var sel = $('#importSheet');
    if (!el || !sel) return;
    if (sheets.length < 2) { el.hidden = true; return; }
    el.hidden = false;
    sel.innerHTML = sheets.map(function (s, i) {
      return '<option value="' + i + '"' + (i === Number(active) ? ' selected' : '') + '>' + esc(s.name) + ' (' + s.rows.length + ' rows)</option>';
    }).join('');
  }

  function applyImport(input, label) {
    var parsed;
    try { parsed = H.parseImport(input); }
    catch (e) { setImportMessage('err', e.message); return; }
    var rows = parsed.rows;
    if (!rows.length) {
      setImportMessage('err', 'No HSN rows found. ' + (parsed.report.headerFound === false ? 'The header row ("HSN", "UQC", "Rate", "Taxable value") was not found.' : 'The rows are empty.'));
      return;
    }
    pushUndo('import ' + label);
    // Append, then offer to combine anything that now repeats: two sources
    // often carry the same code, and the portal holds one line per key.
    setRows(currentRows().concat(H.withIds(rows, Date.now())));
    var v = H.validate(currentRows(), validateOptions());
    commit('');
    setImportMessage('ok',
      'Imported ' + rows.length + ' ' + plural(rows.length, 'row') + ' from ' + label +
      (parsed.report.skipped ? ', skipped ' + parsed.report.skipped + ' blank or total ' + plural(parsed.report.skipped, 'line') : '') +
      (parsed.report.unknownHeads && parsed.report.unknownHeads.length
        ? '. These look like columns the tool uses but were not recognised, so check they are not being dropped: ' +
          parsed.report.unknownHeads.map(function (h) { return '“' + h + '”'; }).join(', ')
        : '') +
      (parsed.report.ignoredHeads && parsed.report.ignoredHeads.length
        ? '. Extra columns ignored: ' + parsed.report.ignoredHeads.map(function (h) { return '“' + h + '”'; }).join(', ')
        : '') +
      '. ' + mappedSummary(parsed.report.columns) +
      (v.duplicateCount ? ' ' + v.duplicateCount + ' repeated key' + (v.duplicateCount === 1 ? '' : 's') + ' — use Combine.' : ''));
    if ($('#importText')) $('#importText').value = '';
  }

  function mappedSummary(columns) {
    if (!columns) return '';
    var parts = Object.keys(columns).map(function (f) { return (H.LABELS[fieldToKey(f)] || f) + ' ← “' + columns[f] + '”'; });
    return parts.length ? 'Mapped: ' + parts.join(', ') + '.' : '';
  }

  function fieldToKey(f) {
    return { hsn: 'hsn_sc', desc: 'desc', uqc: 'uqc', qty: 'qty', rate: 'rt', taxable: 'txval', igst: 'iamt', cgst: 'camt', sgst: 'samt', cess: 'csamt' }[f] || f;
  }

  function setImportMessage(kind, message) {
    var el = $('#importMessage');
    if (!el) return;
    el.className = 'import-message ' + kind;
    el.innerHTML = (kind === 'err' ? icon('alert') : icon('check')) + '<span>' + esc(message) + '</span>';
  }

  function clearImportMessage() {
    var el = $('#importMessage');
    if (el) { el.className = 'import-message hidden'; el.innerHTML = ''; }
  }

  // Drag and drop on the import box
  function bindDrop() {
    var box = $('#importDrop');
    if (!box) return;
    ['dragenter', 'dragover'].forEach(function (ev) {
      box.addEventListener(ev, function (e) { e.preventDefault(); e.stopPropagation(); box.classList.add('is-over'); });
    });
    ['dragleave', 'dragend'].forEach(function (ev) {
      box.addEventListener(ev, function (e) { e.preventDefault(); if (!box.contains(e.relatedTarget)) box.classList.remove('is-over'); });
    });
    box.addEventListener('drop', function (e) {
      e.preventDefault(); e.stopPropagation(); box.classList.remove('is-over');
      var file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (!file) return;
      file.arrayBuffer().then(function (buf) { handleFileBuffer(buf, file.name, importKind(file.name)); });
    });
    window.addEventListener('dragover', function (e) { e.preventDefault(); });
    window.addEventListener('drop', function (e) { e.preventDefault(); });
  }

  // ---------------------------------------------------------------------------
  // Toolbar actions
  // ---------------------------------------------------------------------------

  // Rewrite every row's tax to the portal's figure (rate x taxable), capped
  // per head by the ± input. Rows needing more than the cap are left and
  // reported, so a real error is never silently smoothed over.
  function fixRows() {
    var cap = Number(($('#fixCap') || {}).value);
    if (!isFinite(cap) || cap < 0) { toast('Enter a maximum adjustment first'); return; }
    var rows = currentRows();
    if (!rows.length) { toast('No rows to fix'); return; }
    pushUndo('fix tax to rate ±' + cap);
    var out = H.autoFix(rows, cap);
    if (!out.fixed && !out.skipped.length) { state.undo.pop(); updateUndoButton(); toast('Every row already matches rate × taxable'); return; }
    setRows(out.rows);
    commit('');
    var msg = 'Fixed ' + out.fixed + ' ' + plural(out.fixed, 'row') + ' (₹' + out.totalMoved.toFixed(2) + ' moved)';
    if (out.skipped.length) msg += ' · ' + out.skipped.length + ' need more than ±' + cap;
    toast(msg);
  }

  // Round quantity and every money head to two decimals, as the portal holds
  // them. The rate is never touched.
  // Infer the rate on rows that carry tax but a 0 rate: reverse-calculate the
  // implied rate, snap it to the nearest valid GST slab, and re-cost the tax
  // heads at that slab.
  function inferRates() {
    var rows = currentRows();
    if (!rows.length) { toast('No rows to check'); return; }
    var out = H.inferRates(rows);
    if (!out.fixed) {
      if (out.skipped.length) toast(out.skipped.length + ' ' + plural(out.skipped.length, 'row') + ' could not be matched to a valid GST rate');
      else toast('No rows have tax with a 0 rate');
      return;
    }
    pushUndo('infer 0 rates');
    setRows(out.rows);
    commit('');
    var msg = 'Set rate on ' + out.fixed + ' ' + plural(out.fixed, 'row') + ' from their tax';
    if (out.snapped) msg += ' · ' + out.snapped + ' snapped to the nearest valid rate';
    if (out.skipped.length) msg += ' · ' + out.skipped.length + ' left alone (not near a valid rate)';
    toast(msg);
  }

  // Trim descriptions longer than the portal limit (30 characters) to fit.
  // Set every wrong or short HSN to the first valid code the master offers
  // nearby (the same candidates the repair chips show), without asking.
  function autoFixHsn() {
    var rows = currentRows();
    if (!rows.length) { toast('No rows to fix'); return; }
    var out = H.autoRepairHsn(rows, { requiredLength: validateOptions().requiredLength });
    if (!out.fixed) {
      if (out.skipped.length) toast(out.skipped.length + ' wrong ' + plural(out.skipped.length, 'HSN') + ' had no nearby valid code');
      else toast('No wrong or short HSN codes to fix');
      return;
    }
    pushUndo('auto-fix wrong HSN');
    setRows(out.rows);
    commit('');
    var msg = 'Auto-fixed ' + out.fixed + ' ' + plural(out.fixed, 'HSN') + ' to the first valid code';
    if (out.skipped.length) msg += ' · ' + out.skipped.length + ' left alone (no nearby valid code)';
    toast(msg);
  }

  function truncateDesc() {
    var rows = currentRows();
    if (!rows.length) { toast('No rows to trim'); return; }
    var out = H.truncateDescriptions(rows, H.DESC_MAX);
    if (!out.changed) { toast('Every description is already within ' + H.DESC_MAX + ' characters'); return; }
    pushUndo('truncate descriptions');
    setRows(out.rows);
    commit('');
    toast('Trimmed ' + out.changed + ' ' + plural(out.changed, 'description') + ' to ' + H.DESC_MAX + ' characters');
  }

  function roundOff() {    var rows = currentRows();
    if (!rows.length) { toast('No rows to round'); return; }
    var probe = H.roundOff(rows, 2);
    if (!probe.changed) { toast('Every row is already at 2 decimals'); return; }
    pushUndo('round to 2 dp');
    setRows(probe.rows);
    commit('Rounded ' + probe.changed + ' ' + plural(probe.changed, 'row') + ' to 2 decimals');
  }

  function flipNegatives() {    var rows = currentRows();
    if (!rows.length) { toast('No rows to flip'); return; }
    var probe = H.flipNegatives(rows);
    if (!probe.flipped) { toast('No negative entries in this table'); return; }
    if (!window.confirm('Turn ' + probe.flipped + ' ' + plural(probe.flipped, 'row') + ' with negative amounts positive?\n\nCredit notes and returns are normally negative, so check the totals afterwards. It can be undone.')) return;
    pushUndo('flip negatives');
    setRows(probe.rows);
    commit('Flipped ' + probe.flipped + ' ' + plural(probe.flipped, 'row') + ' to positive');
  }

  function combine(mode) {
    var rows = currentRows();
    pushUndo('combine');
    var out = H.combineRows(rows, null, mode);
    if (!out.removed) { state.undo.pop(); updateUndoButton(); toast('Nothing to combine: each code, UQC, rate' + (mode === 'ignore' ? '' : ' and description') + ' is already one line'); return; }
    setRows(out.rows);
    commit('Combined ' + (out.removed + 1) + ' groups into ' + out.rows.length + ' lines' + (mode === 'ignore' ? ' (description ignored)' : ' (same description)'));
  }

  function sortRows() {
    pushUndo('sort');
    var rows = currentRows().slice().sort(function (a, b) {
      var ka = String(a.hsn_sc || ''), kb = String(b.hsn_sc || '');
      if (ka !== kb) return ka < kb ? -1 : 1;
      if (H.normalizeUqc(a.uqc) !== H.normalizeUqc(b.uqc)) return H.normalizeUqc(a.uqc) < H.normalizeUqc(b.uqc) ? -1 : 1;
      return H.cleanRate(a.rt) - H.cleanRate(b.rt);
    });
    setRows(rows);
    commit('Sorted by HSN, UQC and rate');
  }

  function download(name, text, mime) {
    var blob = new Blob([text], { type: mime || 'text/plain;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url; a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(url); a.remove(); }, 0);
  }

  function downloadJson() {
    if (!currentRows().length) { toast('No rows to download'); return; }
    var v = H.validate(currentRows(), validateOptions());
    var payload = H.exportJson(currentRows());
    download('GSTR9_' + state.table.toUpperCase() + '_HSN.json', JSON.stringify(payload, null, 2) + '\n', 'application/json');
    toast('Downloaded ' + payload.length + ' rows' + (v.errorRows ? ' — ' + v.errorRows + ' still need fixing' : ''));
  }

  // The whole annual-return document, both tables under the offline
  // utility's keys, so it can be pasted back into GSTR-9.
  function downloadDocument() {
    var any = state.outward.length || state.inward.length;
    if (!any) { toast('No rows to download'); return; }
    var doc = H.exportDocument({ outward: state.outward, inward: state.inward }, {
      gstin: (($('#docGstin') || {}).value || '').trim().toUpperCase(),
      fp: (($('#docFy') || {}).value || '').trim()
    });
    download('GSTR9_HSN_' + (doc.gstin || 'NA') + '_' + (doc.fp || 'FY') + '.json', JSON.stringify(doc, null, 2) + '\n', 'application/json');
    toast('Downloaded the GSTR-9 HSN document');
  }

  function downloadCsv() {
    if (!currentRows().length) { toast('No rows to download'); return; }
    download('GSTR9_' + state.table.toUpperCase() + '_HSN.csv', H.exportCsv(currentRows()), 'text/csv;charset=utf-8');
    toast('Downloaded the table as CSV');
  }

  // ---------------------------------------------------------------------------
  // Intermediate work files: save one table as it stands (edited rows, with
  // descriptions and settings), then later load several such files and
  // combine their rows into the annual tables.
  // ---------------------------------------------------------------------------

  function saveWorkFile() {
    var rows = currentRows();
    if (!rows.length) { toast('No rows to save in this table'); return; }
    var doc = H.exportWork(rows, {
      table: state.table,
      settings: { turnoverKnown: state.turnoverKnown, turnover: state.turnover, above5Cr: state.above5Cr },
      recon: reconState()
    });
    var stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
    download('GSTR9_HSN_work_' + state.table + '_' + stamp + '.json', JSON.stringify(doc, null, 2) + '\n', 'application/json');
    toast('Saved ' + rows.length + ' ' + plural(rows.length, 'row') + ' to a work file');
  }

  function combineWorkFiles() {
    var input = $('#workCombineInput');
    if (input) { input.value = ''; input.click(); }
  }

  function onWorkFilesChosen() {
    var input = $('#workCombineInput');
    if (!input || !input.files || !input.files.length) return;
    var files = Array.prototype.slice.call(input.files);
    Promise.all(files.map(function (file) {
      return file.text().then(function (text) {
        var doc;
        try { doc = JSON.parse(String(text).replace(/^\uFEFF/, '')); }
        catch (e) { return { name: file.name, error: 'not valid JSON' }; }
        if (H.isWorkFile(doc)) {
          return { name: file.name, table: doc.table === 'inward' ? 'inward' : 'outward', rows: H.rowsFromWork(doc), settings: doc.settings };
        }
        // A plain HSN JSON (or GSTR-9 shaped file) goes to the current table.
        try {
          return { name: file.name, table: state.table, rows: H.rowsFromJson(text) };
        } catch (e2) {
          return { name: file.name, error: 'not a work file or HSN JSON' };
        }
      }, function () { return { name: file.name, error: 'could not read the file' }; });
    })).then(function (results) {
      applyWorkResults(results);
    });
  }

  function applyWorkResults(results) {
    var addOut = [];
    var addIn = [];
    var errors = [];
    var parts = [];
    var fileSettings = null;
    results.forEach(function (r) {
      if (r.error) { errors.push(r.name + ': ' + r.error); return; }
      var rows = r.rows || [];
      if (!rows.length) { errors.push(r.name + ': no HSN rows found'); return; }
      var seed = Date.now() + Math.floor(Math.random() * 1000);
      if (r.table === 'inward') addIn = addIn.concat(H.withIds(rows, seed));
      else addOut = addOut.concat(H.withIds(rows, seed));
      if (r.settings && !fileSettings) fileSettings = r.settings;
      parts.push(r.name + ' (' + rows.length + ' ' + plural(rows.length, 'row') + ' → ' + (r.table === 'inward' ? 'Table 18' : 'Table 17') + ')');
    });
    if (!addOut.length && !addIn.length) {
      setImportMessage('err', errors.length ? errors.join('; ') : 'No rows found in the work files.');
      return;
    }
    pushUndo('combine work files');
    if (addOut.length) state.outward = state.outward.concat(addOut);
    if (addIn.length) state.inward = state.inward.concat(addIn);
    // Adopt turnover settings from a work file when none are set here.
    if (!state.turnoverKnown && !state.above5Cr && fileSettings) {
      state.turnoverKnown = !!fileSettings.turnoverKnown;
      state.turnover = fileSettings.turnover || null;
      state.above5Cr = !!fileSettings.above5Cr;
      syncTurnoverControls();
    }
    if (!currentRows().length) state.table = addOut.length ? 'outward' : 'inward';
    buildRateRecon();
    commit('');
    var msg = 'Combined ' + parts.length + ' ' + plural(parts.length, 'file') + ': ' + parts.join(', ');
    if (errors.length) msg += '. Skipped: ' + errors.join('; ');
    setImportMessage(errors.length ? 'err' : 'ok', msg + '. Use the Combine buttons to merge duplicate keys.');
    toast('Added ' + (addOut.length + addIn.length) + ' ' + plural(addOut.length + addIn.length, 'row') + ' from ' + parts.length + ' ' + plural(parts.length, 'file'));
  }

  function copyTable() {
    var rows = currentRows();
    if (!rows.length) { toast('No rows to copy'); return; }
    var lines = [['HSN/SAC', 'Description', 'UQC', 'Quantity', 'Taxable value', 'Rate', 'IGST', 'CGST', 'SGST/UTGST', 'Cess'].join('\t')];
    rows.forEach(function (r) {
      lines.push([r.hsn_sc, r.desc || '', H.normalizeUqc(r.uqc), r.qty, r.txval, r.rt, r.iamt, r.camt, r.samt, r.csamt].join('\t'));
    });
    var text = lines.join('\n');
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { toast('Copied — paste straight into Excel'); }, function () { legacyCopy(text); });
    } else legacyCopy(text);
  }

  function legacyCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); toast('Copied — paste straight into Excel'); } catch (e) { toast('Could not copy'); }
    ta.remove();
  }

  function clearTable() {
    if (!currentRows().length) return;
    if (!window.confirm('Clear every row in this table? It can be undone.')) return;
    pushUndo('clear');
    setRows([]);
    commit('Table cleared');
  }

  // ---------------------------------------------------------------------------
  // The issue card: every finding of both tables in one list, click to jump.
  // ---------------------------------------------------------------------------

  function renderIssues() {
    var el = $('#issueCard');
    if (!el) return;
    var opts = validateOptions();
    var all = [];
    [['outward', state.outward], ['inward', state.inward]].forEach(function (pair) {
      var v = H.validate(pair[1], opts);
      v.results.forEach(function (res) {
        res.issues.forEach(function (issue) {
          if (issue.quiet) return; // the same key, already listed once
          all.push({ table: pair[0], rowId: res.id, code: res.row.hsn_sc || '(blank)', rate: res.row.rt, issue: issue });
        });
      });
    });
    if (!all.length) {
      el.innerHTML = '<div class="issue-empty">' + icon('check') + '<div><b>Nothing to fix.</b><span>Every row matches the HSN/SAC and UQC masters, its rate, and the one-line-per-key rule.</span></div></div>';
      return;
    }
    var errors = all.filter(function (a) { return a.issue.severity === 'error'; });
    var warns = all.filter(function (a) { return a.issue.severity !== 'error'; });
    el.innerHTML =
      '<div class="issue-groups">' +
        (errors.length ? '<div class="issue-group"><div class="issue-group-head">' + icon('alert') + '<b>' + errors.length + ' ' + plural(errors.length, 'error') + '</b><span>the portal would refuse these</span></div>' +
          errors.map(issueRow).join('') + '</div>' : '') +
        (warns.length ? '<div class="issue-group warn"><div class="issue-group-head">' + icon('info') + '<b>' + warns.length + ' to check</b><span>not refusals, worth a glance</span></div>' +
          warns.map(issueRow).join('') + '</div>' : '') +
      '</div>';
  }

  function issueRow(a) {
    return '<button class="issue-jump" data-action="jump-issue" data-table="' + attr(a.table) + '" data-id="' + attr(a.rowId) + '" data-field="' + attr(a.issue.field) + '">' +
      '<span class="mono">' + esc(a.code) + '</span>' +
      '<span class="issue-jump-rate">' + esc(a.rate) + '%</span>' +
      '<span class="issue-jump-text">' + esc(a.issue.message) + '</span>' +
      '<span class="faint">' + (a.table === 'outward' ? 'Table 17' : 'Table 18') + '</span>' +
      '</button>';
  }

  function jumpToIssue(table, id, field) {
    state.table = table;
    state.filter = '';
    var f = $('#filterInput'); if (f) f.value = '';
    renderTableChrome();
    commit();
    var el = document.querySelector('[data-ident="' + id + '"][data-hsn-field="' + (field || 'hsn_sc') + '"]');
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      el.focus({ preventScroll: true });
    }
  }

  // ---------------------------------------------------------------------------
  // Demo: a handful of rows that carry the problems the portal reports on a
  // real annual return, so the checks can be seen working.
  // ---------------------------------------------------------------------------

  function loadDemo() {
    if (state.outward.length || state.inward.length) {
      if (!window.confirm('Replace the current rows with the demo set?')) return;
    }
    pushUndo('load demo');
    state.outward = H.withIds([
      // two lines on the same key: a duplicate the portal refuses
      H.normalizeRow({ hsn_sc: '84713010', desc: 'Portable computers', uqc: 'NOS', qty: 12, rt: 18, txval: 600000, iamt: 108000 }),
      H.normalizeRow({ hsn_sc: '84713010', desc: 'Portable computers', uqc: 'NOS', qty: 5, rt: 18, txval: 1000, iamt: 180 }),
      // a service wrongly given a goods UQC
      H.normalizeRow({ hsn_sc: '998314', desc: 'IT design services', uqc: 'OTH', qty: 0, rt: 18, txval: 100000, camt: 9000, samt: 9000 }),
      // an HSN the master has never had
      H.normalizeRow({ hsn_sc: '123456', desc: 'Made-up code', uqc: 'NOS', qty: 1, rt: 18, txval: 500, iamt: 90 }),
      // a rate that does not produce its own tax
      H.normalizeRow({ hsn_sc: '0401', desc: 'Milk and cream', uqc: 'KGS', qty: 10, rt: 5, txval: 2000, iamt: 200 }),
      // a clean row
      H.normalizeRow({ hsn_sc: '7308', desc: 'Structures of iron or steel', uqc: 'KGS', qty: 340, rt: 18, txval: 125000, iamt: 22500 })
    ], 1);
    state.inward = [];
    state.turnoverKnown = true;
    state.turnover = 60000000;
    state.above5Cr = false;
    syncTurnoverControls();
    commit('Demo loaded — six rows, six problems to look at');
  }

  function syncTurnoverControls() {
    var k = $('#turnoverKnown'), v = $('#turnoverValue'), a = $('#above5Cr');
    if (k) k.checked = state.turnoverKnown;
    if (v) { v.value = state.turnover || ''; v.disabled = !state.turnoverKnown || state.above5Cr; }
    if (a) a.checked = state.above5Cr;
  }

  // ---------------------------------------------------------------------------
  // Bind
  // ---------------------------------------------------------------------------

  function bindEvents() {
    document.addEventListener('input', function (e) {
      var t = e.target;
      // Rate-wise reconciliation inputs: update the stored target row live.
      var rateRow = t.getAttribute && t.getAttribute('data-recon-rate-row');
      if (rateRow !== null && rateRow !== undefined) {
        var rateField = t.getAttribute('data-recon-rate-field');
        var st = reconState();
        if (!Array.isArray(st.rates)) st.rates = [];
        var row = st.rates[Number(rateRow)];
        if (row) {
          row[rateField] = t.value;
          save();
          updateRateRecon();
        }
        return;
      }
      // Reconciliation target inputs: store as typed and re-compare live.
      var reconKey = t.getAttribute && t.getAttribute('data-recon-input');
      if (reconKey) {
        state.recon[state.table] = state.recon[state.table] || {};
        state.recon[state.table][reconKey] = t.value;
        save();
        renderRecon();
        return;
      }
      var field = t.getAttribute && t.getAttribute('data-hsn-field');
      if (!field) return;
      var id = t.getAttribute('data-ident');
      var row = currentRows().filter(function (r) { return r.id === id; })[0];
      if (!row) return;
      // Keep the value as typed (cleaning happens on change, so a half-typed
      // "84" or "1,25" is not rewritten under the caret). Totals follow live;
      // the badge and the issue line follow on change.
      row[field] = t.value;
      save();
      renderSummary();
      renderStatus();
      renderRecon();
      markRowLive(id);
    });

    document.addEventListener('change', function (e) {
      var t = e.target;
      var field = t.getAttribute && t.getAttribute('data-hsn-field');
      if (field) {
        var id = t.getAttribute('data-ident');
        var patch = {};
        patch[field] = t.value;
        setRows(H.updateRow(currentRows(), id, patch));
        commit();
        return;
      }
      if (t.id === 'reconRateWise') {
        reconState().rateWise = !!t.checked;
        save();
        buildRateRecon();
        return;
      }
      if (t.id === 'turnoverKnown') { state.turnoverKnown = t.checked; if (!state.turnoverKnown) state.above5Cr = false; commit(); syncTurnoverControls(); }
      else if (t.id === 'turnoverValue') { var n = Number(t.value); state.turnover = isFinite(n) && n > 0 ? n : null; commit(); }
      else if (t.id === 'above5Cr') { state.above5Cr = t.checked; commit(); syncTurnoverControls(); }
      else if (t.id === 'importSheet') {
        var input = $('#importFile');
        if (input && input.files && input.files.length) importFile();
      }
    });

    document.addEventListener('keydown', function (e) {
      var t = e.target;
      if (t.getAttribute && t.getAttribute('data-hsn-field')) {
        if (e.key === 'Enter') {
          e.preventDefault();
          var field = t.getAttribute('data-hsn-field');
          var id = t.getAttribute('data-ident');
          var rowsList = currentRows();
          var idx = rowsList.map(function (r) { return r.id; }).indexOf(id);
          var next = rowsList[idx + 1];
          if (next) { var el = document.querySelector('[data-ident="' + next.id + '"][data-hsn-field="' + field + '"]'); if (el) { el.focus(); el.select && el.select(); } }
          else { toast('Last row — press Add row to continue'); }
        }
      }
      if ((e.ctrlKey || e.metaKey) && e.key === 'z' && !$(document.activeElement, 'input, textarea, select')) { e.preventDefault(); undo(); }
    });

    document.addEventListener('click', function (e) {
      var el = e.target.closest('[data-action]');
      if (!el) return;
      var action = el.getAttribute('data-action');
      var id = el.getAttribute('data-id');
      if (action === 'tab') {
        state.table = el.getAttribute('data-table');
        state.filter = '';
        state.bucket = 'all';
        var fEl = $('#filterInput'); if (fEl) fEl.value = '';
        renderTableChrome();
        buildRateRecon();
        commit();
      } else if (action === 'add-row') {
        pushUndo('add row');
        var rows = H.addRow(currentRows());
        setRows(rows);
        commit('Row added — type the HSN code or paste a block');
        var last = rows[rows.length - 1];
        var el2 = document.querySelector('[data-ident="' + last.id + '"][data-hsn-field="hsn_sc"]');
        if (el2) el2.focus();
      } else if (action === 'delete-row') {
        pushUndo('delete row');
        setRows(H.removeRow(currentRows(), id));
        commit('Row deleted');
      } else if (action === 'dup-row') {
        pushUndo('duplicate row');
        setRows(H.duplicateRow(currentRows(), id));
        commit('Row duplicated');
      } else if (action === 'split-row') {
        pushUndo('split row');
        setRows(H.splitRow(currentRows(), id));
        commit('Row split — correct the second line');
      } else if (action === 'move-up') {
        pushUndo('move row');
        setRows(H.moveRow(currentRows(), id, -1));
        commit();
      } else if (action === 'move-down') {
        pushUndo('move row');
        setRows(H.moveRow(currentRows(), id, 1));
        commit();
      } else if (action === 'row-issues') {
        var line = document.querySelector('tr[data-for="' + id + '"]');
        if (line) line.classList.toggle('is-open');
      } else if (action === 'add-recon-rate') {
        var rst = reconState();
        if (!Array.isArray(rst.rates)) rst.rates = [];
        rst.rates.push({ rate: '', txval: '', iamt: '', camt: '', samt: '', csamt: '' });
        save();
        buildRateRecon();
      } else if (action === 'remove-recon-rate') {
        var rst2 = reconState();
        if (Array.isArray(rst2.rates)) {
          rst2.rates.splice(Number(el.getAttribute('data-row')), 1);
          save();
          buildRateRecon();
        }
      } else if (action === 'use-hsn') {
        var code = el.getAttribute('data-code');
        if (!code) return;
        pushUndo('change HSN');
        setRows(H.updateRow(currentRows(), id, { hsn_sc: code }));
        commit('HSN set to ' + code);
        var cell = document.querySelector('[data-ident="' + id + '"][data-hsn-field="hsn_sc"]');
        if (cell) { cell.focus({ preventScroll: true }); cell.closest('tr').scrollIntoView({ block: 'center' }); }
      } else if (action === 'combine') {
        combine(el.getAttribute('data-mode') || 'desc');
      } else if (action === 'filter-bucket') {
        state.bucket = el.getAttribute('data-bucket') || 'all';
        renderGrid();
        renderStatus();
        renderFilters(filterContext());
      } else if (action === 'fix-rows') {
        fixRows();
      } else if (action === 'round-off') {
        roundOff();
      } else if (action === 'infer-rates') {
        inferRates();
      } else if (action === 'truncate-desc') {
        truncateDesc();
      } else if (action === 'auto-fix-hsn') {
        autoFixHsn();
      } else if (action === 'flip-negatives') {
        flipNegatives();
      } else if (action === 'sort') {
        sortRows();
      } else if (action === 'undo') {
        undo();
      } else if (action === 'clear-table') {
        clearTable();
      } else if (action === 'jump-issue') {
        jumpToIssue(el.getAttribute('data-table'), el.getAttribute('data-id'), el.getAttribute('data-field'));
      } else if (action === 'download-json') {
        downloadJson();
      } else if (action === 'download-doc') {
        downloadDocument();
      } else if (action === 'load-demo') {
        loadDemo();
      } else if (action === 'download-csv') {
        downloadCsv();
      } else if (action === 'save-work') {
        saveWorkFile();
      } else if (action === 'combine-work') {
        combineWorkFiles();
      } else if (action === 'copy-table') {
        copyTable();
      } else if (action === 'import-paste') {
        importPaste();
      } else if (action === 'import-file') {
        var fi = $('#importFile');
        if (fi) fi.click();
      } else if (action === 'clear-import') {
        if ($('#importText')) $('#importText').value = '';
        clearImportMessage();
      } else if (action === 'clear-filter') {
        state.filter = '';
        var f = $('#filterInput'); if (f) f.value = '';
        renderGrid();
      }
    });

    document.addEventListener('focusin', function (e) {
      var t = e.target;
      if (!t.getAttribute || t.getAttribute('data-hsn-field') !== 'hsn_sc') return;
      // Offer the longer codes under what has been typed. The master has no
      // descriptions in the tool, so the option label is the code and its
      // kind; keeping it short is also what makes it usable.
      var list = $('#hsnList');
      if (!list) return;
      var found = Masters.searchCodes(t.value, 14);
      list.innerHTML = found.map(function (c) {
        return '<option value="' + attr(c.code) + '">' + esc(c.type === 'services' ? 'SAC' : 'HSN') + '</option>';
      }).join('');
    });

    var fi = $('#importFile');
    if (fi) fi.addEventListener('change', importFile);
    var wci = $('#workCombineInput');
    if (wci) wci.addEventListener('change', onWorkFilesChosen);

    var filter = $('#filterInput');
    if (filter) filter.addEventListener('input', function () { state.filter = filter.value; renderGrid(); renderStatus(); });

    window.addEventListener('beforeunload', save);
  }

  function markRowLive(id) {
    var tr = document.querySelector('tr[data-row="' + id + '"]');
    if (tr) tr.classList.add('row-live');
    clearTimeout(markRowLive._t);
    markRowLive._t = setTimeout(function () {
      $$('tr.row-live').forEach(function (x) { x.classList.remove('row-live'); });
      // Typing gets a light pass: the portal badge on the row follows what was
      // typed without a full render, so the caret never jumps. The full pass
      // (row classes, issue lines, totals) runs on change / Enter.
      var v = H.validate(currentRows(), validateOptions());
      var res = v.byId[id];
      var cell = tr && tr.querySelector('.col-issue');
      if (res && cell) {
        if (res.severity === 'error') cell.innerHTML = '<span class="status warn issue-chip" title="' + attr(res.issues.map(function (i) { return i.message; }).join(' ')) + '">' + icon('alert') + res.issues.filter(function (i) { return i.severity === 'error'; }).length + '</span>';
        else if (res.severity === 'warning') cell.innerHTML = '<span class="status info issue-chip" title="' + attr(res.issues.map(function (i) { return i.message; }).join(' ')) + '">' + icon('info') + 'check</span>';
        else cell.innerHTML = '<span class="status ok issue-chip is-ok">' + icon('check') + 'ok</span>';
      }
    }, 900);
  }

  function renderTableChrome() {
    $$('.hsn-tab').forEach(function (b) {
      b.setAttribute('aria-selected', b.getAttribute('data-table') === state.table ? 'true' : 'false');
    });
    var help = $('#tableHelp');
    if (help) help.textContent = H.TABLES[state.table].help;
  }

  // ---------------------------------------------------------------------------
  // Start
  // ---------------------------------------------------------------------------

  function initTheme() {
    var stored = null;
    try { stored = localStorage.getItem('gst-theme'); } catch (e) { /* ignore */ }
    var dark = stored ? stored === 'dark' : (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
    applyTheme(dark);
    var btn = $('#themeToggle');
    if (btn) btn.addEventListener('click', function () {
      var nowDark = document.documentElement.getAttribute('data-theme') !== 'dark';
      applyTheme(nowDark);
      try { localStorage.setItem('gst-theme', nowDark ? 'dark' : 'light'); } catch (e) { /* ignore */ }
    });
  }

  function applyTheme(dark) {
    document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
    var btn = $('#themeToggle');
    if (btn) {
      btn.innerHTML = dark
        ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>'
        : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z"/></svg>';
    }
  }

  function init() {
    initTheme();
    var list = $('#uqcList');
    if (list) {
      list.innerHTML = Masters.UQC.map(function (u) { return '<option value="' + attr(u.code) + '">' + esc(u.desc) + '</option>'; }).join('');
    }
    load();
    bindDrop();
    bindEvents();
    initReconGrid();
    buildRateRecon();
    renderTableChrome();
    syncTurnoverControls();
    commit();
    var v = $('#footerVersion');
    if (v) v.textContent = 'HSN v' + H.version + ' · ' + Masters.codeCount.toLocaleString('en-IN') + ' codes';
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
