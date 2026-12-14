/* ==========================================================================
   GSTR-1 Merger — UI controller
   ========================================================================== */
(function () {
  'use strict';

  var Core = window.GSTR1Core;
  var Schema = window.GSTR1Schema;
  var SECTIONS = Schema.SECTIONS;
  var SECTION_BY_KEY = Schema.SECTION_BY_KEY;

  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };

  var state = {
    files: [],
    result: null,
    options: { gstin: '', fp: '', version: '', strategy: 'sum', strict: true, duplicatePolicy: 'sum', indent: 4, trailingNewline: false, skipBlank: false, periodConfirmed: false },
    settings: { turnoverKnown: false, above5Cr: false, turnover: null, checks: { hsn: true, documents: true, reconcile: true, duplicates: true } },
    overrides: {},
    removals: [],
    // Rows the user removed in the Edit tab. Each entry carries the path the
    // row had when the bin was pressed AND the row's identity, because a path
    // is only valid until something earlier in the array shifts (a sibling is
    // deleted or a blank row is added). See syncDeletionsBeforeCompute.
    deletions: [],
    // Rows the user added in the Edit tab: [{ id, section, table, path, row }].
    // These are never handed to the engine (see renderEdit for the why); they
    // are overlaid on the engine output at render time.
    additions: [],
    tab: 'overview',
    section: null,
    busy: false
  };

  function coreOptions() {
    var o = Object.assign({}, state.options);
    o.checks = Object.assign({}, state.settings.checks);
    o.above5Cr = state.settings.above5Cr;
    o.turnover = state.settings.turnoverKnown ? state.settings.turnover : null;
    // Options the engine does not read yet are harmless: it ignores what it
    // does not know, and this keeps the shape the same the day it does.
    o.skipBlank = !!state.options.skipBlank;
    o.edits = Object.keys(state.overrides).map(function (p) { return { path: p, value: state.overrides[p] }; });
    o.duplicateRemovals = state.removals.slice();
    // { path: '$ .b2b[0].inv[3]', identity: { ... } } — the engine is free to
    // match by either today; the UI resolves by identity before calling.
    o.deletions = state.deletions.map(function (d) { return { path: d.path, identity: d.identity }; });
    // The engine does not implement additions. It is passed anyway so the
    // shape is documented; the render layer is what actually shows them.
    o.additions = state.additions.map(function (a) {
      return { section: a.section, row: a.row, at: a.path };
    });
    return o;
  }

  var uidSeq = 0;
  function uid() { uidSeq += 1; return 'f' + uidSeq; }

  // ---------------------------------------------------------------------------
  // Formatting helpers
  // ---------------------------------------------------------------------------

  function esc(value) {
    return String(value === undefined || value === null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function attr(value) { return esc(value); }

  function plural(n, one, many) {
    return n === 1 ? one : (many || one + 's');
  }

  function money(n) { return '\u20b9' + Core.formatINR(n); }

  function compact(n) { return Core.compactINR(n); }

  function shortName(name, max) {
    var s = String(name || '').replace(/\.json$/i, '');
    max = max || 22;
    return s.length > max ? s.slice(0, max - 1) + '\u2026' : s;
  }

  function statusPill(kind, label, withIcon) {
    var iconName = kind === 'ok' ? 'check' : kind === 'err' ? 'alert' : kind === 'warn' ? 'alert' : 'info';
    return '<span class="status ' + kind + '">' +
      (withIcon === false ? '' : icon(iconName)) +
      esc(label) + '</span>';
  }

  function sectionLabel(key) {
    var meta = SECTION_BY_KEY[key];
    return meta ? meta.short : key;
  }

  function sectionName(key) {
    var meta = SECTION_BY_KEY[key];
    return meta ? meta.label : key;
  }

  function sectionTable(key) {
    var meta = SECTION_BY_KEY[key];
    return meta ? meta.table : '';
  }

  var ICONS = {
    check: '<path d="M20 6 9 17l-5-5"/>',
    alert: '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5"/><path d="M12 8h.01"/>',
    file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6"/>',
    json: '<path d="M8 3H6a3 3 0 0 0-3 3v12a3 3 0 0 0 3 3h2"/><path d="M16 3h2a3 3 0 0 1 3 3v12a3 3 0 0 1-3 3h-2"/><path d="M13 8s-2 2-2 4 2 4 2 4"/><path d="M11 8s2 2 2 4-2 4-2 4"/>',
    upload: '<path d="M12 16V4"/><path d="m7 9 5-5 5 5"/><path d="M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3"/>',
    download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/><path d="M12 15V3"/>',
    copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
    trash: '<path d="M3 6h18"/><path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2"/><path d="m19 6-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    spark: '<path d="m12 3 1.9 4.6L18.5 9.5l-4.6 1.9L12 16l-1.9-4.6L5.5 9.5l4.6-1.9L12 3Z"/><path d="M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9L19 15Z"/>',
    arrow: '<path d="M5 12h14"/><path d="m13 6 6 6-6 6"/>',
    chevron: '<path d="m9 18 6-6-6-6"/>',
    grid: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
    layers: '<path d="m12 2 9 5-9 5-9-5 9-5Z"/><path d="m3 12 9 5 9-5"/><path d="m3 17 9 5 9-5"/>',
    merge: '<path d="M6 3v6a3 3 0 0 0 3 3h6a3 3 0 0 1 3 3v6"/><circle cx="6" cy="3" r="2"/><circle cx="18" cy="21" r="2"/><path d="M18 3v6a3 3 0 0 1-3 3H9a3 3 0 0 0-3 3v6"/><circle cx="18" cy="3" r="2"/><circle cx="6" cy="21" r="2"/>',
    table: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18M9 3v18"/>',
    shield: '<path d="M12 3 4 7v6c0 5 3.5 7.5 8 8 4.5-.5 8-3 8-8V7l-8-4Z"/><path d="m9 12 2 2 4-4"/>',
    lock: '<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
    infoCircle: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5"/><path d="M12 8h.01"/>',
    x: '<path d="M18 6 6 18M6 6l12 12"/>',
    wand: '<path d="m15 4 5 5"/><path d="m13 6 5 5"/><path d="M4 20 17 7"/><path d="m5 4 1 1"/><path d="m4 9 1-1"/><path d="M9 4 8 5"/>',
    scale: '<path d="M12 3v18"/><path d="M5 8h14"/><path d="m5 8-3 6a3 3 0 0 0 6 0L5 8Z"/><path d="m19 8-3 6a3 3 0 0 0 6 0l-3-6Z"/>',
    code: '<path d="m16 18 6-6-6-6"/><path d="m8 6-6 6 6 6"/>',
    eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>',
    refresh: '<path d="M21 12a9 9 0 1 1-2.6-6.4"/><path d="M21 3v6h-6"/>'
  };

  function icon(name, cls) {
    var path = ICONS[name] || ICONS.info;
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"' +
      (cls ? ' class="' + attr(cls) + '"' : '') + '>' + path + '</svg>';
  }

  // ---------------------------------------------------------------------------
  // Theme
  // ---------------------------------------------------------------------------

  function applyTheme(dark) {
    document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
    var btn = $('#themeToggle');
    if (btn) {
      btn.innerHTML = dark
        ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>'
        : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z"/></svg>';
    }
  }

  function initTheme() {
    var stored = null;
    try { stored = localStorage.getItem('gstr1-theme'); } catch (e) { /* ignore */ }
    var dark = stored ? stored === 'dark' : window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    applyTheme(dark);
  }

  function toggleTheme() {
    var dark = document.documentElement.getAttribute('data-theme') === 'dark';
    applyTheme(!dark);
    try { localStorage.setItem('gstr1-theme', !dark ? 'dark' : 'light'); } catch (e) { /* ignore */ }
  }

  // ---------------------------------------------------------------------------
  // File input
  // ---------------------------------------------------------------------------

  function usableFiles() {
    return state.files.filter(function (f) { return f.json && !f.error; });
  }

  function compute() {
    var usable = usableFiles();
    if (!usable.length) { state.result = null; return; }
    state.result = Core.mergeFiles(usable.map(function (f) {
      return { name: f.name, size: f.size, json: f.json };
    }), coreOptions());

    // Deletions and additions are structural: the engine edits values but
    // does not (yet) remove or insert rows. Apply them here, after the merge,
    // so state.result.output and the downloaded outputText agree with the
    // table. Idempotent: a row is removed by identity only when it is present,
    // so running this after an engine that also honours deletions is a no-op.
    applyRowStructure(state.result);

    var sections = state.result.report.sections;
    if (!state.section || !sections.some(function (s) { return s.key === state.section; })) {
      state.section = sections.length ? sections[0].key : null;
    }
  }

  function applyRowStructure(result) {
    var out = result.output;
    if (!out) return;
    var changed = false;

    // 1. Deletions. Match by the recorded identity; fall back to the exact
    //    path when the row had no identity (or identities collide).
    state.deletions.forEach(function (del) {
      if (!del || !del.section) return;
      var meta = SECTION_BY_KEY[del.section];
      if (!meta) return;
      var base = out[del.section];
      var hasIdentity = del.identity && Object.keys(del.identity.keys || {}).length;
      if (meta.kind === 'hsn') {
        var table = del.table || 'hsn_b2b';
        var harr = out.hsn && out.hsn[table];
        if (!Array.isArray(harr)) return;
        var hi = findIndexByIdentity(harr, del.identity, hasIdentity);
        if (hi !== -1 && !isAddedRow(harr[hi])) { harr.splice(hi, 1); changed = true; }
      } else if (addGrouped(del.section)) {
        var groups = Array.isArray(base) ? base : [];
        var childProp2 = meta.childProp;
        var keyProp = meta.groupProp;
        var grpKey = hasIdentity ? del.identity.keys[keyProp] : null;
        var removed = false;
        for (var gi = 0; gi < groups.length && !removed; gi++) {
          var grp = groups[gi];
          if (!grp || !Array.isArray(grp[childProp2])) continue;
          if (grpKey !== undefined && String(grp[keyProp]) !== String(grpKey)) continue;
          var kids = grp[childProp2];
          for (var ki = 0; ki < kids.length; ki++) {
            var childIdentity = hasIdentity ? pick(kids[ki], Object.keys(del.identity.keys)) : null;
            if (hasIdentity ? sameIdentity(childIdentity, del.identity.keys) : false) {
              kids.splice(ki, 1);
              removed = true;
              break;
            }
          }
        }
        if (removed) changed = true;
      } else if (Array.isArray(base)) {
        var fi = findIndexByIdentity(base, del.identity, hasIdentity);
        if (fi !== -1 && !isAddedRow(base[fi])) { base.splice(fi, 1); changed = true; }
      }
    });
    pruneEmptyAfterStructure(out);

    // 2. Additions. Append each blank row to the end of its table / array,
    //    swapping the placeholder key for an empty string (never persisted).
    state.additions.forEach(function (a) {
      if (!a || !a.section) return;
      var meta = SECTION_BY_KEY[a.section];
      if (!meta) return;
      if (a.section === 'hsn') {
        var table = a.table || 'hsn_b2b';
        out.hsn = out.hsn || {};
        out.hsn[table] = Array.isArray(out.hsn[table]) ? out.hsn[table] : [];
        out.hsn[table].push(cleanAdded(a.row));
        changed = true;
      } else if (addGrouped(a.section)) {
        var groups = Array.isArray(out[a.section]) ? out[a.section] : [];
        var key = meta.groupProp, childProp = meta.childProp;
        var target = null;
        groups.forEach(function (g) { if (!target && g && g[key] === a.row.group[key]) target = g; });
        if (!target) { target = cloneRow(a.row.group); target[childProp] = []; groups.push(target); }
        target[childProp] = Array.isArray(target[childProp]) ? target[childProp] : [];
        target[childProp].push(cleanAdded(a.row.child));
        out[a.section] = groups;
        changed = true;
      } else {
        out[a.section] = Array.isArray(out[a.section]) ? out[a.section] : [];
        out[a.section].push(cleanAdded(a.row));
        changed = true;
      }
    });

    if (!changed) return;
    // Re-serialize so the download (outputText) carries the same rows the
    // table shows. Same indent/newline rules as the engine.
    var indentOption = state.options.indent;
    var indent = indentOption === 'tab' ? '\t' : (Number(indentOption) === 2 ? 2 : 4);
    result.outputText = JSON.stringify(out, null, indent) + (state.options.trailingNewline ? '\n' : '');
  }

  function findIndexByIdentity(arr, identity, hasIdentity) {
    if (hasIdentity) {
      for (var i = 0; i < arr.length; i++) {
        if (arr[i] && sameIdentity(pick(arr[i], Object.keys(identity.keys)), identity.keys)) return i;
      }
    }
    return -1;
  }

  function cleanAdded(row) {
    var copy = cloneRow(row);
    if (copy.hsn_sc === NEW_KEY) copy.hsn_sc = '';
    if (copy.inum === NEW_KEY) copy.inum = '';
    if (copy.nt_num === NEW_KEY) copy.nt_num = '';
    if (copy.ctin === NEW_KEY) copy.ctin = '';
    if (copy.pos === NEW_KEY) copy.pos = '';
    if (copy.exp_typ === NEW_KEY) copy.exp_typ = '';
    return copy;
  }

  function pruneEmptyAfterStructure(out) {
    ['b2b', 'b2ba', 'b2cl', 'b2cla', 'exp', 'expa', 'cdnr', 'cdnra'].forEach(function (k) {
      if (!Array.isArray(out[k])) return;
      var meta = SECTION_BY_KEY[k];
      out[k] = out[k].filter(function (g) { return g && Array.isArray(g[meta.childProp]) && g[meta.childProp].length; });
      if (!out[k].length) delete out[k];
    });
    Object.keys(out).forEach(function (k) {
      if (Array.isArray(out[k]) && !out[k].length) delete out[k];
    });
    if (out.hsn && typeof out.hsn === 'object') {
      ['hsn_b2b', 'hsn_b2c', 'data'].forEach(function (t) {
        if (Array.isArray(out.hsn[t]) && !out.hsn[t].length) delete out.hsn[t];
      });
      if (!Object.keys(out.hsn).length) delete out.hsn;
    }
  }

  function sameIdentity(a, b) {
    if (!a || !b) return false;
    var ka = Object.keys(a).sort();
    var kb = Object.keys(b).sort();
    if (ka.join('|') !== kb.join('|') || !ka.length) return false;
    return ka.every(function (k) { return String(a[k]) === String(b[k]); });
  }

  function pick(o, keys) {
    var out = {};
    (keys || []).forEach(function (k) { if (o && o[k] !== undefined) out[k] = o[k]; });
    return out;
  }

  function cloneRow(row) { return JSON.parse(JSON.stringify(row)); }


  function showUploadError(message) {
    var el = $('#uploadError');
    if (!el) return;
    if (!message) { el.className = 'hidden'; el.innerHTML = ''; return; }
    el.className = '';
    el.innerHTML = '<div class="validation-banner err" style="margin:0">' +
      '<div class="vb-ico">' + icon('alert') + '</div>' +
      '<div class="vb-body"><h3>Could not add the file</h3><p>' + esc(message) + '</p></div></div>';
  }

  function addFiles(fileList) {
    var incoming = Array.prototype.slice.call(fileList || []);
    if (!incoming.length) return;
    // A new file can change the month or the GSTIN; any earlier period
    // confirmation no longer applies to the set.
    state.options.periodConfirmed = false;

    var accepted = [];
    var rejected = [];
    var total = state.files.reduce(function (n, f) { return n + (f.size || 0); }, 0);

    incoming.forEach(function (f) {
      if (!/\.(json|csv|tsv|xlsx|xlsm)$/i.test(f.name)) {
        rejected.push(f.name + ' is not a .json, .csv or .xlsx file. Unzip portal downloads first.');
        return;
      }
      if (f.size > 25 * 1024 * 1024) {
        rejected.push(f.name + ' is larger than 25 MB.');
        return;
      }
      if (total + f.size > 60 * 1024 * 1024) {
        rejected.push('The combined files exceed 60 MB.');
        return;
      }
      if (state.files.length + accepted.length >= 50) {
        rejected.push('A maximum of 50 files can be merged at once.');
        return;
      }
      total += f.size;
      accepted.push(f);
    });

    if (rejected.length) showUploadError(rejected.join(' '));
    else showUploadError('');

    if (state.files.length && state.files.every(function (f) { return f.isDemo; })) {
      var replace = window.confirm('The demo set is loaded. Replace it with the files you selected?\n\nCancel keeps the demo and adds your files.');
      if (replace) {
        state.files = [];
        state.result = null;
      }
    }

    if (!accepted.length) return;

    var toastEl = $('#toast');
    if (toastEl) toastEl.classList.remove('show');
    state.busy = true;
    renderAll();

    Promise.all(accepted.map(function (file) {
      return readOneFile(file);
    })).then(function (results) {
      var parseErrors = 0;
      results.forEach(function (item) {
        var file = item.file;
        if (item.error) parseErrors++;
        state.files.push({
          id: uid(),
          name: file.name,
          size: file.size,
          json: item.error ? null : item.json,
          text: item.text || '',
          error: item.error || null,
          kind: item.kind || 'json',
          conversion: item.conversion || null,
          isDemo: false
        });
      });

      state.busy = false;
      compute();
      state.tab = 'overview';
      renderAll();
      var bad = state.files.filter(function (f) { return f.error; });
      if (!state.result && bad.length) {
        showUploadError(bad.map(function (f) { return f.name + ': ' + f.error; }).join(' '));
      }
      if (state.result) focusWorkspace();
      if (parseErrors) toast(parseErrors + ' ' + plural(parseErrors, 'file') + ' could not be parsed');
      else if (results.length === 1) toast('Added ' + results[0].file.name);
    });
  }

  // One file -> { file, json, text, kind, conversion, error }. JSON is read
  // directly; a spreadsheet goes through the one table reader (gst-xlsx.js)
  // and the spreadsheet converter, so the merge sees the same document shape
  // a JSON export would have had.
  function readOneFile(file) {
    return new Promise(function (resolve) {
      if (/\.(csv|tsv)$/i.test(file.name)) {
        var tr = new FileReader();
        tr.onload = function () { resolve(asSpreadsheet(file, String(tr.result || ''), null)); };
        tr.onerror = function () { resolve({ file: file, error: 'The browser could not read this file.' }); };
        tr.readAsText(file);
        return;
      }
      if (/\.(xlsx|xlsm)$/i.test(file.name)) {
        var br = new FileReader();
        br.onload = function () { resolve(asSpreadsheet(file, null, br.result)); };
        br.onerror = function () { resolve({ file: file, error: 'The browser could not read this file.' }); };
        br.readAsArrayBuffer(file);
        return;
      }
      var reader = new FileReader();
      reader.onload = function () { resolve(asJson(file, String(reader.result || ''))); };
      reader.onerror = function () { resolve({ file: file, error: 'The browser could not read this file.' }); };
      reader.readAsText(file);
    });
  }

  function asJson(file, text) {
    var json = null;
    var error = null;
    try {
      json = JSON.parse(String(text || '').replace(/^\uFEFF/, ''));
      if (json && typeof json === 'object' && !Array.isArray(json)) {
        if (json.gstr1 && typeof json.gstr1 === 'object' && json.gstr1.gstin) json = json.gstr1;
        else if (json.data && typeof json.data === 'object' && json.data.gstin) json = json.data;
      }
    } catch (e) {
      error = 'Invalid JSON: ' + e.message;
    }
    return { file: file, json: error ? null : json, text: text, kind: 'json', error: error };
  }

  function asSpreadsheet(file, text, buffer) {
    var conv = window.GSTSpreadsheet;
    if (!conv) return { file: file, error: 'The spreadsheet reader did not load.' };
    var reading = text !== null ? Promise.resolve({ sheets: [{ name: file.name.replace(/\.[^.]+$/, ''), rows: window.GSTXlsx.parseCsvText(text) }] })
      : window.GSTXlsx.read(buffer, file.name);
    return reading.then(function (book) {
      var out = conv.toDocument(book.sheets, {});
      var sections = Object.keys(out.document).filter(function (k) { return k !== 'gstin' && k !== 'fp' && k !== 'version'; });
      if (!sections.length) {
        return { file: file, error: 'No GSTR-1 table was recognised in ' + file.name + '. The header row must name invoice / HSN / summary columns (for example "GSTIN", "Invoice Number", "GST Rate", "Taxable Value").' };
      }
      return {
        file: file,
        json: out.document,
        text: JSON.stringify(out.document),
        kind: 'spreadsheet',
        conversion: out.report,
        error: null
      };
    }, function (err) {
      return { file: file, error: err.message || 'Could not read the spreadsheet.' };
    });
  }

  function loadDemo() {
    if (state.files.length) {
      var ok = window.confirm('Replace the files currently loaded with the demo set?');
      if (!ok) return;
    }
    var demo = window.GSTR1_DEMO || [];
    state.files = demo.map(function (item) {
      var text = JSON.stringify(item.json);
      return {
        id: uid(),
        name: item.name,
        size: text.length,
        json: JSON.parse(text),
        text: text,
        error: null,
        isDemo: true
      };
    });
    state.options = { gstin: '', fp: '', version: '', strategy: 'sum', strict: true, duplicatePolicy: 'sum', indent: 4, trailingNewline: false, skipBlank: false, periodConfirmed: false };
    state.section = null;
    resetRowEdits();
    compute();
    state.tab = 'overview';
    renderAll();
    focusWorkspace();
    toast('Loaded 3 overlapping fragments — watch INV-001 get completed');
  }

  function removeFile(id) {
    state.files = state.files.filter(function (f) { return f.id !== id; });
    state.options.periodConfirmed = false;
    if (!state.files.length) {
      state.result = null;
      state.section = null;
    } else {
      compute();
    }
    renderAll();
  }

  function focusWorkspace() {
    setTimeout(function () {
      var ws = $('#workspace');
      if (!ws || ws.hidden) return;
      var y = ws.getBoundingClientRect().top + window.scrollY - 78;
      window.scrollTo({ top: Math.max(0, y), behavior: 'smooth' });
    }, 70);
  }

  function clearAll() {
    if (state.files.length && !window.confirm('Remove all files and clear the merge?')) return;
    state.files = [];
    state.result = null;
    state.section = null;
    state.options = { gstin: '', fp: '', version: '', strategy: 'sum', strict: true, duplicatePolicy: 'sum', indent: 4, trailingNewline: false, skipBlank: false, periodConfirmed: false };
    resetRowEdits();
    showUploadError('');
    renderAll();
  }

  function toast(message) {
    var el = $('#toast');
    if (!el) return;
    el.textContent = message;
    el.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { el.classList.remove('show'); }, 2800);
  }

  // ---------------------------------------------------------------------------
  // Render shell
  // ---------------------------------------------------------------------------

  function renderAll() {
    var workspace = $('#workspace');
    if (!workspace) return;
    var result = state.result;

    var siteHeader = document.getElementById('siteHeader');
    if (siteHeader) siteHeader.classList.toggle('is-working', !!result);
    if (!result) {
      workspace.hidden = true;
      return;
    }
    workspace.hidden = false;
    renderSummary(result);
    renderIdentity(result);
    renderTabs(result);
    renderTab(result);
  }

  function renderSummary(result) {
    var el = $('#summaryBar');
    if (!el) return;
    var report = result.report;
    var out = report.totals.output;
    var tax = out.igst + out.cgst + out.sgst + out.cess;
    var files = report.files;
    var validFiles = files.filter(function (f) { return f.valid; }).length;
    var errorCount = files.reduce(function (n, f) { return n + f.errors; }, 0);
    var warnCount = files.reduce(function (n, f) { return n + f.warnings; }, 0);
    var validation = report.output.validation;
    var totalSize = files.reduce(function (n, f) { return n + (f.size || 0); }, 0);

    var statusValue = result.blocking ? 'Review' : validation.valid ? 'Conforms' : (validation.errorCount + ' ' + plural(validation.errorCount, 'error'));
    var statusFoot = result.blocking ? 'Identity conflict' : validation.valid ? 'Schema + arithmetic checks' : 'Output needs attention';
    var statusClass = result.blocking || !validation.valid ? 'err' : 'ok';
    var warningTotal = files.reduce(function (n, f) { return n + f.warnings; }, 0);

    el.innerHTML =
      '<div class="stat-card">' +
        '<div class="stat-label">' + icon('files') + 'Files merged</div>' +
        '<div class="stat-value">' + files.length + ' <small>of ' + state.files.length + '</small></div>' +
        '<div class="stat-foot' + (errorCount ? ' warn' : '') + '">' + validFiles + '/' + files.length + ' merged' +
          (warningTotal ? ' · ' + warningTotal + ' ' + plural(warningTotal, 'warning') : '') + ' · ' + Core.formatBytes(totalSize) + '</div>' +
      '</div>' +
      '<div class="stat-card">' +
        '<div class="stat-label">' + icon('file') + 'Documents</div>' +
        '<div class="stat-value">' + (out.documents || 0).toLocaleString('en-IN') + '</div>' +
        '<div class="stat-foot">invoices &amp; notes · ' + report.output.sections.length + ' ' + plural(report.output.sections.length, 'section') + '</div>' +
      '</div>' +
      '<div class="stat-card">' +
        '<div class="stat-label">' + icon('scale') + 'Taxable value</div>' +
        '<div class="stat-value">' + compact(out.taxable) + '</div>' +
        '<div class="stat-foot">input ' + compact(report.totals.input.taxable) + ' &rarr; merged</div>' +
      '</div>' +
      '<div class="stat-card">' +
        '<div class="stat-label">' + icon('layers') + 'Tax in sections</div>' +
        '<div class="stat-value">' + compact(tax) + '</div>' +
        '<div class="stat-foot">gross, before netting notes</div>' +
      '</div>' +
      '<div class="stat-card">' +
        '<div class="stat-label">' + icon(statusClass === 'ok' ? 'shield' : 'alert') + 'Output status</div>' +
        '<div class="stat-value" style="font-size:' + (statusValue.length > 9 ? '18px' : '22px') + '">' + esc(statusValue) + '</div>' +
        '<div class="stat-foot ' + statusClass + '">' + esc(statusFoot) + '</div>' +
      '</div>';
  }

  function renderIdentity(result) {
    var el = $('#identityBar');
    if (!el) return;
    var identity = result.identity;
    var gstin = state.options.gstin || identity.gstin || '';
    var fp = state.options.fp || identity.fp || '';
    var version = state.options.version || identity.version || '';
    var gstinState = Core.gstinStatus(gstin);
    var note;
    var noteClass = 'ok';
    if (result.blocking) {
      note = 'Choose one GSTIN and period to continue';
      noteClass = 'err';
    } else if (!gstinState.valid) {
      note = gstinState.reason === 'checksum' ? 'GSTIN check digit is invalid' : 'GSTIN is missing or malformed';
      noteClass = 'err';
    } else if (!fp) {
      note = 'Return period is missing';
      noteClass = 'err';
    } else {
      note = 'GSTIN verified · ' + Core.fpLabel(fp);
    }

    // A GSTIN mismatch means two clients, not a merge. Say so once, loudly,
    // above everything else — not as another line in a list of conflicts.
    var gstinClash = identity.gstinConflict;
    var gstinAlert = '';
    if (gstinClash) {
      var byFile = Object.keys(gstinClash.filesByGstin || {}).map(function (g) {
        return '<li><span class="mono">' + esc(g) + '</span> &larr; ' +
          esc(gstinClash.filesByGstin[g].join(', ')) + '</li>';
      }).join('');
      gstinAlert = '<div class="identity-alert" role="alert">' +
        '<div class="identity-alert-head">' + icon('alert') + ' These files belong to ' +
        gstinClash.gstins.length + ' different GSTINs</div>' +
        '<p>One GST return can only be filed for <b>one GSTIN</b>. This is very likely ' +
        '<b>two different clients</b>, not one return to merge.</p>' +
        '<ul class="identity-alert-files">' + byFile + '</ul>' +
        '<p>To continue you must remove the files that are not part of this return. If you do ' +
        'need the other GSTIN, file it as a separate return.</p>' +
        '</div>';
    }

    // One GSTIN, several months: probably a quarter or a corrected filing. The
    // latest month becomes the period, but only once the user confirms it.
    var periodClash = identity.periodConflict;
    var periodAlert = '';
    if (periodClash && !identity.periodConfirmed) {
      periodAlert = '<div class="identity-alert warn" role="alert">' +
        '<div class="identity-alert-head">' + icon('alert') + ' ' + periodClash.periods.length +
        ' return periods in one GSTIN</div>' +
        '<p>These files cover <b>' + esc(periodClash.labels.join(', ')) + '</b>. If you are combining ' +
        'months to cover a quarter or a corrected filing, the return period should be the ' +
        '<b>latest</b> one: <b>' + esc(periodClash.proposedLabel) + '</b>.</p>' +
        '<div class="identity-alert-actions">' +
        '<button class="btn btn-primary btn-sm" data-action="confirm-period">' + icon('check') +
        'Use ' + esc(periodClash.proposedLabel) + '</button>' +
        '<button class="btn btn-ghost btn-sm" data-action="cancel-period">Choose another period</button>' +
        '</div></div>';
    }

    var conflicts = (identity.conflicts || []).filter(function (c) {
      if (c.field !== 'gstin' && c.field !== 'fp') return false;
      // Already stated in full by the banners above; repeating the raw
      // conflict lines underneath just adds noise.
      if (gstinClash) return false;
      if (periodClash && !identity.periodConfirmed) return false;
      return true;
    });
    var overridden = identity.overridden || {};
    if (overridden.gstin || overridden.fp) {
      conflicts = conflicts.concat([{
        message: 'Identity overridden by you' + (overridden.gstin ? ' (GSTIN)' : '') + (overridden.fp ? ' (period)' : '') +
          '. Source values: ' + (overridden.chosenFrom.gstin || []).join(', ') + '. Recorded in the report.'
      }]);
    }

    el.innerHTML = gstinAlert + periodAlert +
      '<div class="identity-title">' + icon('merge') + 'Return identity</div>' +
      '<div class="field-inline"><label for="identityGstin">GSTIN</label>' +
        '<input class="input gstin" id="identityGstin" list="gstinOptions" spellcheck="false" autocomplete="off" value="' + attr(gstin) + '" placeholder="27ZZZZZ9999Z1Z8">' +
        '<datalist id="gstinOptions">' + (identity.gstinOptions || []).map(function (g) { return '<option value="' + attr(g) + '">'; }).join('') + '</datalist>' +
      '</div>' +
      '<div class="field-inline"><label for="identityFp">Period</label>' +
        '<input class="input fp" id="identityFp" list="fpOptions" spellcheck="false" autocomplete="off" value="' + attr(fp) + '" placeholder="042026">' +
        '<datalist id="fpOptions">' + (identity.fpOptions || []).map(function (p) { return '<option value="' + attr(p) + '">'; }).join('') + '</datalist>' +
      '</div>' +
      '<div class="field-inline"><label for="identityVersion">Version</label>' +
        '<input class="input version" id="identityVersion" spellcheck="false" autocomplete="off" value="' + attr(version) + '" placeholder="GST3.2.4">' +
      '</div>' +
      '<div class="field-inline"><label for="optStrategy">Summaries</label>' +
        '<select class="input" id="optStrategy" title="How same-key summary rows are reconciled">' +
          '<option value="sum"' + (state.options.strategy !== 'first' ? ' selected' : '') + '>Sum matching keys</option>' +
          '<option value="first"' + (state.options.strategy === 'first' ? ' selected' : '') + '>Keep first</option>' +
        '</select>' +
      '</div>' +
      '<div class="field-inline settings-turnover">' +
        '<label class="chk"><input type="checkbox" id="optTurnover"' + (state.settings.turnoverKnown ? ' checked' : '') + '> <span>Turnover known</span></label>' +
        '<input class="input turnover" id="optTurnoverValue" type="number" min="0" step="1000" placeholder="e.g. 60000000" value="' + attr(state.settings.turnover || '') + '"' + (state.settings.turnoverKnown ? '' : ' disabled') + '>' +
        '<label class="chk"><input type="checkbox" id="optAbove5Cr"' + (state.settings.above5Cr ? ' checked' : '') + '> <span>Above ₹5 Cr</span></label>' +
      '</div>' +
      '<div class="identity-note ' + noteClass + '">' + icon(noteClass === 'ok' ? 'check' : 'alert') + esc(note) + '</div>' +
      (conflicts.length ? '<div class="identity-conflicts">' + conflicts.map(function (c) {
        return '<div class="conflict-line">' + icon('alert') + '<span>' + esc(c.message) + '</span></div>';
      }).join('') + '</div>' : '');
  }

  function renderTabs(result) {
    var el = $('#tabs');
    if (!el) return;
    var report = result.report;
    var conflicts = report.fidelity.conflictCount || 0;
    var errors = report.output.validation.errorCount || 0;
    var tabs = [
      { key: 'overview', label: 'Overview', icon: 'grid', count: report.files.length },
      { key: 'sections', label: 'Section explorer', icon: 'table', count: report.sections.length },
      { key: 'edit', label: 'Edit', icon: 'table', count: null },
      { key: 'checks', label: 'Checks', icon: 'scale', count: (report.checks.hsn.invalidCount || 0) + ((report.checks.hsnRate && report.checks.hsnRate.errorCount) || 0) + (report.checks.documents.missing ? report.checks.documents.missing.length : 0) + (report.checks.reconciliation.groups.filter(function (g) { return !g.balanced && !g.hsnMissing; }).length) + (report.checks.duplicates.count || 0) || null },
      { key: 'reconcile', label: 'Reconciliation', icon: 'merge', count: conflicts ? conflicts : null },
      { key: 'output', label: 'Merged output', icon: 'shield', count: errors ? errors : null }
    ];
    el.innerHTML = tabs.map(function (t) {
      return '<button class="tab" role="tab" id="tab-' + t.key + '" aria-controls="tabContent" tabindex="' + (state.tab === t.key ? '0' : '-1') + '" data-action="tab" data-tab="' + t.key + '" aria-selected="' + (state.tab === t.key) + '">' +
        icon(t.icon) + esc(t.label) +
        (t.count !== null && t.count !== undefined ? '<span class="count">' + t.count + '</span>' : '') +
        '</button>';
    }).join('') +
    '<span class="tabs-spacer"></span>' +
    '<div class="tabs-actions">' +
      '<button class="icon-btn" data-action="add-files" title="Add files" aria-label="Add files">' + icon('plus') + '</button>' +
      '<button class="icon-btn" data-action="clear-all" title="Clear all files" aria-label="Clear all files">' + icon('trash') + '</button>' +
    '</div>';
  }

  function switchTab(key) {
    if (!key) return;
    state.tab = key;
    renderAll();
    // Keep the work in view: scroll the workspace top under the sticky header
    // instead of jumping to an unrelated section or staying at the footer.
    var sticky = document.querySelector('.tabs') || document.querySelector('.tabbar');
    var stickyH = sticky ? sticky.getBoundingClientRect().height : 0;
    var panel = document.getElementById('tabContent');
    if (panel && window.scrollY > 4) {
      // Put the start of the tab's content under the sticky tab bar, so the
      // user sees the new tab from its first line, not the middle of it.
      var target = panel.getBoundingClientRect().top + window.scrollY - stickyH - 12;
      window.scrollTo({ top: Math.max(0, target), behavior: 'smooth' });
    }
    var panel = document.getElementById('tabContent');
    if (panel && panel.querySelector('[role="tab"], button, input')) {
      // move focus to the panel heading so keyboard users follow the change
      var h = panel.querySelector('h2');
      if (h) { h.setAttribute('tabindex', '-1'); h.focus({ preventScroll: true }); }
    }
  }

  function renderTab(result) {
    var el = $('#tabContent');
    if (!el) return;
    if (state.tab === 'sections') renderSections(result, el);
    else if (state.tab === 'checks') renderChecks(result, el);
    else if (state.tab === 'reconcile') renderReconcile(result, el);
    else if (state.tab === 'output') renderOutput(result, el);
    else if (state.tab === 'edit') renderEdit(result, el);
    else renderOverview(result, el);
  }

  // ---------------------------------------------------------------------------
  // Overview
  // ---------------------------------------------------------------------------

  function analysisFor(index) {
    return state.result && state.result.files ? state.result.files[index] : null;
  }

  function fileDocumentCount(analysis) {
    return analysis.totals.documents || 0;
  }

  function fieldCount(analysis) {
    var n = 0;
    Object.keys(analysis.sections || {}).forEach(function (k) {
      n += (analysis.sections[k].fields || []).length;
    });
    return n;
  }

  function renderStory(report) {
    var counts = {};
    report.files.forEach(function (f) {
      (f.presentSections || []).forEach(function (k) { counts[k] = (counts[k] || 0) + 1; });
    });
    var rows = report.files.slice(0, 8).map(function (f, i) {
      var sections = f.presentSections || [];
      var unique = sections.filter(function (k) { return counts[k] === 1; });
      var shared = sections.filter(function (k) { return counts[k] > 1; });
      var tax = f.totals.igst + f.totals.cgst + f.totals.sgst + f.totals.cess;
      var bits = [];
      bits.push(sections.length + ' ' + plural(sections.length, 'section') + ' · ' +
        (f.totals.documents || 0) + ' ' + plural(f.totals.documents || 0, 'document') + ' · ' +
        compact(f.totals.taxable) + ' taxable');
      if (unique.length) bits.push('Only this file carries ' + unique.map(sectionLabel).join(', ') + '.');
      if (shared.length) bits.push('Shares ' + shared.map(sectionLabel).slice(0, 5).join(', ') +
        (shared.length > 5 ? ' +' + (shared.length - 5) : '') + ' with the other files.');
      if (!f.valid) bits.push(f.errors + ' ' + plural(f.errors, 'schema issue') + ' flagged for this input.');
      return '<div class="story-row">' +
        '<span class="story-index">' + String(i + 1).padStart(2, '0') + '</span>' +
        '<div class="story-body"><div class="story-name">' + esc(f.name) + '</div>' +
        '<div class="story-meta">' + esc(f.fp ? Core.fpLabel(f.fp) : 'period not set') + ' · ' + esc(f.gstin || 'GSTIN not set') + '</div>' +
        '<p>' + bits.map(esc).join(' ') + '</p></div></div>';
    }).join('');
    var extra = report.files.length > 8 ? '<p class="faint" style="font-size:11.5px;padding:8px 2px 0">And ' + (report.files.length - 8) + ' more files, all included in the merge.</p>' : '';
    return '<div class="story">' + rows + extra + '</div>';
  }

  function renderOverview(result, el) {
    var report = result.report;
    var usable = usableFiles();
    var fileCards = usable.map(function (file, i) {
      var a = analysisFor(i);
      if (!a) return '';
      var t = a.totals;
      var tax = t.igst + t.cgst + t.sgst + t.cess;
      var sectionKeys = a.presentSections || [];
      var chips = sectionKeys.slice(0, 7).map(function (k) {
        return '<span class="mini-chip" title="' + attr(sectionName(k)) + '">' + esc(sectionLabel(k)) + '</span>';
      }).join('') + (sectionKeys.length > 7 ? '<span class="mini-chip more">+' + (sectionKeys.length - 7) + '</span>' : '');

      var status = a.errors > 0
        ? statusPill('err', a.errors + ' ' + plural(a.errors, 'error'))
        : a.warnings > 0
          ? statusPill('warn', a.warnings + ' ' + plural(a.warnings, 'warning'))
          : statusPill('ok', 'Schema ok');

      var sectionRows = SECTIONS.filter(function (s) { return a.sections[s.key]; }).map(function (s) {
        var sec = a.sections[s.key];
        var st = sec.totals;
        return '<tr>' +
          '<td><span class="tbl-section"><span class="table-no">' + esc(s.table) + '</span>' + esc(s.label) + '</span></td>' +
          '<td class="num">' + sec.rows + '</td>' +
          '<td class="num">' + money(st.taxable) + '</td>' +
          '<td class="num">' + money(st.igst + st.cgst + st.sgst + st.cess) + '</td>' +
          '</tr>';
      }).join('');

      var gstinOk = Core.gstinStatus(a.gstin).valid;
      var conv = file.conversion;
      var convNote = conv
        ? '<div class="conversion-note">' + icon('table') +
            '<div><b>Read as a spreadsheet.</b> ' +
            (conv.sections && Object.keys(conv.sections).length
              ? 'Tables found: ' + Object.keys(conv.sections).map(sectionLabel).join(', ') + '.'
              : 'No tables found.') +
            (conv.unclassified && conv.unclassified.length
              ? ' Not read: ' + conv.unclassified.map(function (u) { return '“' + u.sheet + '”'; }).join(', ') + '.'
              : '') +
            (conv.skippedRows && conv.skippedRows.length
              ? ' Skipped ' + conv.skippedRows.length + ' ' + plural(conv.skippedRows.length, 'line') + ' without a document number or rate.'
              : '') +
            (conv.ambiguousDates && conv.ambiguousDates.length
              ? ' ' + conv.ambiguousDates.length + ' ' + plural(conv.ambiguousDates.length, 'date') + ' read day-first.'
              : '') +
            '</div></div>'
        : '';

      return '<article class="file-card' + (a.errors ? ' is-invalid' : '') + '" data-file="' + file.id + '">' +
        '<div class="file-head">' +
          '<div class="file-ico">' + icon(file.kind === 'spreadsheet' ? 'table' : 'json') + '</div>' +
          '<div style="min-width:0;flex:1">' +
            '<div class="file-name" title="' + attr(file.name) + '">' + esc(file.name) + '</div>' +
            '<div class="file-meta">' +
              '<span>' + esc(a.fp ? Core.fpLabel(a.fp) : 'no period') + '</span>' +
              '<span>·</span>' +
              '<span class="mono">' + esc(a.gstin || 'no GSTIN') + '</span>' +
              (a.version ? '<span>·</span><span>' + esc(a.version) + '</span>' : '') +
            '</div>' +
          '</div>' +
          '<button class="file-remove" data-action="remove-file" data-id="' + file.id + '" title="Remove file" aria-label="Remove ' + attr(file.name) + '">' + icon('x') + '</button>' +
        '</div>' +
        '<div style="margin-top:9px;display:flex;gap:6px;flex-wrap:wrap">' + status +
          (gstinOk ? '' : statusPill('warn', 'GSTIN check')) +
        '</div>' +
        convNote +
        '<div class="file-stats">' +
          '<div class="file-stat"><div class="k">Sections</div><div class="v">' + sectionKeys.length + '</div></div>' +
          '<div class="file-stat"><div class="k">Documents</div><div class="v">' + fileDocumentCount(a) + '</div></div>' +
          '<div class="file-stat"><div class="k">Taxable</div><div class="v">' + compact(t.taxable) + '</div></div>' +
          '<div class="file-stat"><div class="k">Tax</div><div class="v">' + compact(tax) + '</div></div>' +
          '<div class="file-stat"><div class="k">Fields</div><div class="v">' + fieldCount(a) + '</div></div>' +
        '</div>' +
        '<div class="file-section-chips">' + chips + '</div>' +
        (sectionRows ? '<details class="file-details"><summary>' + icon('chevron') + 'What is inside this file</summary>' +
          '<div class="table-wrap" style="margin-top:8px"><table><thead><tr><th>Section</th><th class="num">Rows</th><th class="num">Taxable</th><th class="num">Tax</th></tr></thead><tbody>' +
          sectionRows +
          '</tbody></table></div></details>' : '') +
        (a.errors || a.warnings ? '<details class="file-details"><summary>' + icon('chevron') + 'Issues in this file (' + (a.errors + a.warnings) + ')</summary>' +
          '<div class="issue-list" style="margin-top:8px">' + a.issues.slice(0, 12).map(issueRow).join('') + '</div></details>' : '') +
        (a.notes && a.notes.length ? '<details class="file-details"><summary>' + icon('chevron') + 'Input normalised (' + a.notes.length + ')</summary>' +
          '<div class="issue-list" style="margin-top:8px">' + a.notes.slice(0, 12).map(issueRow).join('') + '</div></details>' : '') +
        '</article>';
    }).join('');

    var badFiles = state.files.filter(function (f) { return f.error; });
    badFiles.forEach(function (f) {
      fileCards += '<article class="file-card is-invalid">' +
        '<div class="file-head"><div class="file-ico" style="background:var(--rose-soft);color:var(--rose)">' + icon('alert') + '</div>' +
        '<div style="min-width:0;flex:1"><div class="file-name">' + esc(f.name) + '</div>' +
        '<div class="file-meta">' + esc(f.error) + '</div></div>' +
        '<button class="file-remove" data-action="remove-file" data-id="' + f.id + '" aria-label="Remove ' + attr(f.name) + '" title="Remove">' + icon('x') + '</button></div>' +
        '<div style="margin-top:10px">' + statusPill('err', 'Not merged') + '</div></article>';
    });

    var coverage = SECTIONS.map(function (meta) {
      var row = report.sections.filter(function (s) { return s.key === meta.key; })[0];
      if (!row) return null;
      return '<tr>' +
        '<td><span class="tbl-section"><span class="table-no">' + esc(meta.table) + '</span>' + esc(meta.label) + '</span></td>' +
        report.files.map(function (f) {
          var sec = f.sections[meta.key];
          return '<td class="center">' + (sec ? '<span class="cell-count">' + sec.rows + '</span>' : '<span class="cell-dash">—</span>') + '</td>';
        }).join('') +
        '<td class="center">' + '<span class="cell-count strong">' + (row.merged ? row.merged.rows : 0) + '</span>' + '</td>' +
        '</tr>';
    }).filter(Boolean).join('');

    var duplicateTotal = report.stats.duplicatesCollapsed;
    var completed = report.stats.fieldsCompleted;

    el.innerHTML =
      '<div class="panel-head"><div><h2>Inputs &amp; output at a glance</h2>' +
        '<p>Every file, the sections it carries, and what the merged return will contain.</p></div>' +
        '<div class="panel-actions">' +
          '<button class="btn btn-secondary btn-sm" data-action="add-files">' + icon('plus') + 'Add files</button>' +
          '<button class="btn btn-ghost btn-sm" data-action="clear-all">' + icon('trash') + 'Clear</button>' +
        '</div></div>' +
      '<div class="story-card">' +
        '<div class="story-head"><div><h3>' + icon('spark') + 'What each file brings</h3>' +
        '<p>Read in the order you added them. Unique sections are called out; shared sections are reconciled.</p></div>' +
        '<span class="status info">' + report.files.length + ' inputs</span></div>' +
        renderStory(report) +
        '<div class="story-out"><span class="story-index out">' + icon('merge') + '</span>' +
          '<div><b>Merged output</b><p>' + report.output.sections.length + ' sections · ' +
            (report.totals.output.documents || 0) + ' documents · ' +
            report.stats.duplicatesCollapsed + ' exact ' + plural(report.stats.duplicatesCollapsed, 'duplicate') + ' collapsed · ' +
            report.stats.fieldsCompleted + ' fields completed · ' +
            report.sections.reduce(function (n, s) { return n + s.aggregated; }, 0) + ' summary values added.</p></div>' +
        '</div>' +
      '</div>' +
      '<div class="file-grid">' + fileCards + '</div>' +
      '<div class="panel-head" style="margin-top:8px"><div><h2>Section coverage</h2>' +
        '<p>Cells are row counts. The merged column is the reconciled result.</p></div></div>' +
      '<div class="table-wrap"><table class="matrix"><thead><tr><th>Section</th>' +
        report.files.map(function (f, i) { return '<th class="center" title="' + attr(f.name) + '">' + esc(shortName(f.name, 16)) + '</th>'; }).join('') +
        '<th class="center" style="color:var(--brand)">Merged</th></tr></thead><tbody>' + coverage + '</tbody></table></div>' +
      '<div class="recon-grid" style="margin-top:14px">' +
        '<div class="recon-card"><h3>' + icon('merge') + 'What the merge did</h3><p class="sub">By the numbers across all sections.</p>' +
          '<div class="recon-chips">' +
            '<span class="metric-chip ok"><b>' + duplicateTotal + '</b> exact duplicates collapsed</span>' +
            '<span class="metric-chip"><b>' + report.stats.overlapsMerged + '</b> overlapping records merged</span>' +
            '<span class="metric-chip ok"><b>' + completed + '</b> fields completed</span>' +
            '<span class="metric-chip"><b>' + report.sections.reduce(function (n, s) { return n + s.aggregated; }, 0) + '</b> summary values added</span>' +
          '</div></div>' +
        '<div class="recon-card"><h3>' + icon('shield') + 'Output check</h3><p class="sub">' +
          (report.output.validation.valid ? 'The merged JSON conforms to the shipped GSTR-1 schema.' : 'The merged JSON still has schema errors. Open the output tab.') + '</p>' +
          '<div class="recon-chips">' + statusPill(report.output.validation.valid ? 'ok' : 'err', report.output.validation.valid ? 'Schema-valid' : report.output.validation.errorCount + ' errors') +
          '<span class="metric-chip ' + (report.output.validation.warningCount ? 'warn' : '') + '"><b>' + report.output.validation.warningCount + '</b> warnings</span>' +
          '<span class="metric-chip"><b>' + report.output.sections.length + '</b> sections emitted</span></div></div>' +
        '<div class="recon-card"><h3>' + icon('scale') + 'Value conservation</h3><p class="sub">Input totals vs the merged return.</p>' +
          '<div class="recon-chips">' +
            '<span class="metric-chip">Taxable <b>' + compact(report.totals.input.taxable) + ' → ' + compact(report.totals.output.taxable) + '</b></span>' +
            '<span class="metric-chip">Tax <b>' + compact(report.totals.input.igst + report.totals.input.cgst + report.totals.input.sgst + report.totals.input.cess) + ' → ' + compact(report.totals.output.igst + report.totals.output.cgst + report.totals.output.sgst + report.totals.output.cess) + '</b></span>' +
          '</div></div>' +
      '</div>';
  }

  function issueRow(issue) {
    var cls = issue.severity === 'error' ? 'err' : issue.severity === 'warning' ? 'warn' : 'info';
    var ic = cls === 'err' ? 'alert' : cls === 'warn' ? 'alert' : 'infoCircle';
    return '<div class="issue-row ' + cls + '"><span class="ico">' + icon(ic) + '</span><div class="body">' +
      '<div class="path">' + esc(issue.path) + '</div>' +
      '<div class="msg">' + esc(issue.message) + '</div></div></div>';
  }

  // ---------------------------------------------------------------------------
  // Section explorer
  // ---------------------------------------------------------------------------

  function countCell(count) {
    if (count === null || count === undefined) return '<span class="cell-dash">—</span>';
    if (!count) return '<span class="cell-dash">·</span>';
    return '<span class="cell-count">' + count + '</span>';
  }

  function mergedCountCell(count) {
    if (!count) return '<span class="cell-dash">·</span>';
    return '<span class="cell-count strong">' + count + '</span>';
  }

  function renderSections(result, el) {
    var rows = result.report.sections;
    if (!rows.length) {
      el.innerHTML = '<div class="empty-state">' + icon('table') + '<p>No GSTR-1 sections were found in the input files.</p></div>';
      return;
    }
    var activeKey = state.section;
    var active = rows.filter(function (s) { return s.key === activeKey; })[0] || rows[0];
    state.section = active.key;

    var list = rows.map(function (s) {
      return '<button class="section-item' + (s.key === active.key ? ' active' : '') + '" aria-pressed="' + (s.key === active.key) + '" title="' + attr(s.label) + '" data-action="section" data-key="' + attr(s.key) + '">' +
        '<span class="code">' + esc(s.short) + '</span>' +
        '<span class="name">' + esc(s.label) + '</span>' +
        '<span class="n">' + (s.merged ? s.merged.rows : 0) + '</span>' +
        '</button>';
    }).join('');

    var fileMaps = result.report.files.map(function (f) {
      var sec = f.sections[active.key];
      var map = {};
      if (sec) (sec.fields || []).forEach(function (field) { map[field.path] = field; });
      return map;
    });
    var mergedMap = {};
    if (active.merged) (active.merged.fields || []).forEach(function (field) { mergedMap[field.path] = field; });

    var paths = Object.keys(mergedMap);
    fileMaps.forEach(function (map) {
      Object.keys(map).forEach(function (p) { if (paths.indexOf(p) === -1) paths.push(p); });
    });
    paths.sort();

    var MAX_FIELDS = 90;
    var shown = paths.slice(0, MAX_FIELDS);

    var headerCells = result.report.files.map(function (f) {
      var sec = f.sections[active.key];
      return '<th class="center" title="' + attr(f.name) + '">' + esc(shortName(f.name, 14)) +
        (sec ? '<div style="font-weight:500;text-transform:none;letter-spacing:0;color:var(--faint);font-size:9px">' + sec.rows + ' rows</div>' : '<div style="font-weight:500;text-transform:none;letter-spacing:0;color:var(--faint);font-size:9px">absent</div>') +
        '</th>';
    }).join('');

    var body = shown.map(function (p) {
      var mergedField = mergedMap[p];
      var type = mergedField ? mergedField.type : '';
      var example = mergedField ? mergedField.example : '';
      return '<tr>' +
        '<td class="path-cell" title="' + attr(p) + (example ? ' — e.g. ' + example : '') + '">' + esc(p) +
          (type ? ' <span class="field-type">' + esc(type) + '</span>' : '') +
        '</td>' +
        fileMaps.map(function (map) { return '<td class="center">' + countCell(map[p] ? map[p].count : null) + '</td>'; }).join('') +
        '<td class="center">' + mergedCountCell(mergedField ? mergedField.count : 0) + '</td>' +
        '</tr>';
    }).join('');

    var fieldMapNote = paths.length > MAX_FIELDS
      ? '<div class="matrix-legend">' + icon('infoCircle') + 'Showing the first ' + MAX_FIELDS + ' of ' + paths.length + ' field paths for readability.</div>'
      : '';

    var figures =
      '<div class="section-figures">' +
        '<span class="figure"><span class="k">Input rows</span><span class="v">' + active.inputRows + '</span></span>' +
        '<span class="figure"><span class="k">Merged rows</span><span class="v">' + (active.merged ? active.merged.rows : 0) + '</span></span>' +
        '<span class="figure"><span class="k">Duplicates</span><span class="v">' + active.duplicates + '</span></span>' +
        '<span class="figure"><span class="k">Fields completed</span><span class="v">' + active.filled + '</span></span>' +
        '<span class="figure"><span class="k">Values added</span><span class="v">' + active.aggregated + '</span></span>' +
        '<span class="figure"><span class="k">Taxable</span><span class="v">' + compact(active.merged ? active.merged.totals.taxable : 0) + '</span></span>' +
      '</div>';

    el.innerHTML =
      '<div class="panel-head"><div><h2>Section explorer</h2>' +
        '<p>Pick a section to see exactly which fields each file carries, and what the merged section contains.</p></div></div>' +
      '<div class="explorer">' +
        '<div class="section-list" aria-label="GSTR-1 sections">' + list + '</div>' +
        '<div class="section-detail">' +
          '<div class="section-detail-head">' +
            '<div class="section-kicker"><span class="table-badge">TABLE ' + esc(active.table) + '</span>' +
              statusPill('neutral', active.kind === 'grouped' ? 'Document-wise' : active.kind === 'summary' ? 'Summary' : active.kind === 'advance' ? 'Rate-wise' : active.kind === 'hsn' ? 'Summary' : active.kind === 'doc' ? 'Ranges' : 'Records') +
            '</div>' +
            '<h3>' + esc(active.label) + '</h3>' +
            '<p>' + esc(active.desc) + '</p>' +
            '<div class="key-row"><b>Matched on</b>' +
              (active.keyFields || []).map(function (k) { return '<span class="key-chip">' + esc(k) + '</span>'; }).join('') +
              (active.keyFields && active.keyFields.length ? '' : '<span class="key-chip">document signature</span>') +
            '</div>' +
          '</div>' +
          figures +
          '<div class="table-wrap" style="border:0;border-radius:0;max-height:520px">' +
            '<table class="matrix"><thead><tr><th>Field path</th>' + headerCells + '<th class="center" style="color:var(--brand)">Merged</th></tr></thead>' +
            '<tbody>' + (body || '<tr><td colspan="' + (result.report.files.length + 2) + '" class="empty-state">No fields recorded for this section.</td></tr>') + '</tbody></table>' +
          '</div>' +
          '<div class="matrix-legend">' + icon('infoCircle') + 'Counts show how many values of that field each file carries. Hover a field path for an example.</div>' +
          fieldMapNote +
        '</div>' +
      '</div>';
  }

  // ---------------------------------------------------------------------------
  // Reconciliation
  // ---------------------------------------------------------------------------

  function renderReconcile(result, el) {
    var report = result.report;
    var sections = report.sections;
    var totalInputRows = sections.reduce(function (n, s) { return n + s.inputRows; }, 0);
    var totalOutputRows = sections.reduce(function (n, s) { return n + s.outputRows; }, 0);
    var totalAgg = sections.reduce(function (n, s) { return n + s.aggregated; }, 0);
    var conflicts = report.fidelity.conflictCount || 0;

    var summaryCards =
      '<div class="recon-grid">' +
        '<div class="recon-card"><h3>' + icon('layers') + 'Rows reconciled</h3><p class="sub">Every document and summary row in every file.</p>' +
          '<div class="recon-flow">' +
            '<div class="recon-node"><div class="k">Input</div><div class="v">' + totalInputRows + '</div></div>' +
            '<div class="recon-arrow">' + icon('arrow') + '</div>' +
            '<div class="recon-node out"><div class="k">Merged</div><div class="v">' + totalOutputRows + '</div></div>' +
          '</div></div>' +
        '<div class="recon-card"><h3>' + icon('copy') + 'Duplicates collapsed</h3><p class="sub">Exact copies found in more than one file.</p>' +
          '<div class="stat-value" style="font-size:26px;margin-top:8px">' + report.stats.duplicatesCollapsed + '</div>' +
          '<div class="recon-chips"><span class="metric-chip ok"><b>' + report.stats.overlapsMerged + '</b> same-key rows reconciled</span></div></div>' +
        '<div class="recon-card"><h3>' + icon('spark') + 'Fields completed</h3><p class="sub">Missing values filled from another file carrying the same record.</p>' +
          '<div class="stat-value" style="font-size:26px;margin-top:8px">' + report.stats.fieldsCompleted + '</div>' +
          '<div class="recon-chips"><span class="metric-chip"><b>' + (report.fidelity.defaults || []).length + '</b> safe defaults</span>' +
          '<span class="metric-chip"><b>' + (report.fidelity.inferred || []).length + '</b> inferred values</span></div></div>' +
        '<div class="recon-card"><h3>' + icon('plus') + 'Summary values added</h3><p class="sub">Same-key rows treated as different supplies, not copies.</p>' +
          '<div class="stat-value" style="font-size:26px;margin-top:8px">' + totalAgg + '</div>' +
          '<div class="recon-chips"><span class="metric-chip ' + (state.options.strategy === 'sum' ? 'ok' : 'warn') + '"><b>' + (state.options.strategy === 'sum' ? 'Sum matching keys' : 'Keep first') + '</b></span></div></div>' +
        '<div class="recon-card"><h3>' + icon('alert') + 'Unresolved conflicts</h3><p class="sub">Same field, two different non-empty values.</p>' +
          '<div class="stat-value" style="font-size:26px;margin-top:8px;color:' + (conflicts ? 'var(--amber)' : 'var(--green)') + '">' + conflicts + '</div>' +
          '<div class="recon-chips"><span class="metric-chip ' + (conflicts ? 'warn' : 'ok') + '"><b>' + (conflicts ? 'Review below' : 'No conflicts') + '</b></span></div></div>' +
        '<div class="recon-card"><h3>' + icon('scale') + 'Value conservation</h3><p class="sub">Input totals vs merged output.</p>' +
          '<div class="recon-chips" style="margin-top:12px">' +
            '<span class="metric-chip">Taxable <b>' + compact(report.totals.input.taxable) + ' → ' + compact(report.totals.output.taxable) + '</b></span>' +
            '<span class="metric-chip">Documents <b>' + report.totals.input.documents + ' → ' + report.totals.output.documents + '</b></span>' +
          '</div></div>' +
      '</div>';

    var sectionCards = sections.map(function (s) {
      var aggRows = (s.aggregations || []).slice(0, 8).map(function (a) {
        return '<tr><td class="mono">' + esc(a.path) + '</td><td class="num">' + Core.formatINR(a.first) + '</td><td class="num">' + Core.formatINR(a.second) + '</td><td class="num" style="color:var(--brand);font-weight:650">' + Core.formatINR(a.result) + '</td></tr>';
      }).join('');
      var secConflicts = s.conflicts || [];
      var conflictRows = secConflicts.slice(0, 8).map(function (c) {
        return '<tr><td class="mono">' + esc(c.path) + '</td><td class="mono">' + esc(c.first.value) + '</td><td class="mono">' + esc(c.second.value) + '</td><td>' + esc(c.resolution) + '</td></tr>';
      }).join('');
      var fileBits = s.files.filter(function (f) { return f.present; }).map(function (f) {
        return '<span>' + esc(shortName(f.name, 20)) + ' <b>' + f.rows + '</b></span>';
      }).join('');

      return '<section class="section-recon">' +
        '<div class="section-recon-head">' +
          '<span class="table-no">' + esc(s.table) + '</span>' +
          '<h3>' + esc(s.label) + '</h3>' +
          '<span class="spacer"></span>' +
          '<span class="metric-chip">' + s.inputRows + ' in</span>' +
          '<span class="metric-chip ok"><b>' + (s.merged ? s.merged.rows : 0) + '</b> out</span>' +
          (s.duplicates ? '<span class="metric-chip warn"><b>' + s.duplicates + '</b> dup</span>' : '') +
          (s.filled ? '<span class="metric-chip ok"><b>' + s.filled + '</b> filled</span>' : '') +
          (s.aggregated ? '<span class="metric-chip"><b>' + s.aggregated + '</b> added</span>' : '') +
        '</div>' +
        '<div class="section-recon-body">' +
          '<div class="muted" style="font-size:11.5px">Matched on ' +
            (s.keyFields || []).map(function (k) { return '<span class="key-chip">' + esc(k) + '</span>'; }).join(' ') +
          '</div>' +
          '<div class="file-breakdown">' + (fileBits || '<span>No input rows</span>') + '</div>' +
          (aggRows ? '<details class="detail-box" style="margin-top:10px"><summary>' + icon('chevron') + 'Rows that were added together (' + s.aggregated + ')</summary>' +
            '<div class="table-wrap"><table><thead><tr><th>Path</th><th class="num">First</th><th class="num">Other</th><th class="num">Result</th></tr></thead><tbody>' + aggRows + '</tbody></table></div></details>' : '') +
          (conflictRows ? '<details class="detail-box" style="margin-top:10px" open><summary>' + icon('chevron') + 'Conflicts in this section (' + secConflicts.length + ')</summary>' +
            '<div class="table-wrap"><table><thead><tr><th>Path</th><th>First value</th><th>Other value</th><th>Resolution</th></tr></thead><tbody>' + conflictRows + '</tbody></table></div></details>' : '') +
        '</div>' +
      '</section>';
    }).join('');

    var conflictTable = '';
    if (conflicts) {
      conflictTable = '<div class="panel-head" style="margin-top:16px"><div><h2>Conflict ledger</h2>' +
        '<p>First value is kept. Check each one against the source documents before filing.</p></div></div>' +
        '<div class="table-wrap"><table><thead><tr><th>Section</th><th>Field path</th><th>First value</th><th>Other value</th><th>Resolution</th></tr></thead><tbody>' +
        report.fidelity.conflicts.slice(0, 100).map(function (c) {
          var meta = SECTION_BY_KEY[c.section];
          return '<tr><td><span class="table-no">' + esc(meta ? meta.short : c.section) + '</span></td>' +
            '<td class="mono">' + esc(c.path) + '</td>' +
            '<td class="mono">' + esc(c.first.value) + '<div class="faint" style="font-size:9.5px">' + esc(c.first.file) + '</div></td>' +
            '<td class="mono">' + esc(c.second.value) + '<div class="faint" style="font-size:9.5px">' + esc(c.second.file) + '</div></td>' +
            '<td>' + esc(c.resolution) + '</td></tr>';
        }).join('') + '</tbody></table></div>' +
        (report.fidelity.conflictCount > 100 ? '<p class="faint" style="font-size:11px;margin-top:6px">Showing the first 100 of ' + report.fidelity.conflictCount + ' conflicts. The JSON report contains all of them.</p>' : '');
    }

    var defaults = report.fidelity.defaults || [];
    var inferred = report.fidelity.inferred || [];
    var portalDropped = report.fidelity.portalFieldsDropped || [];
    var nonSchema = report.fidelity.nonSchemaFieldsDropped || [];

    var adjustments = '<div class="recon-grid" style="margin-top:14px">' +
      '<details class="detail-box" style="margin-top:0"><summary>' + icon('chevron') + 'Safe defaults applied (' + defaults.length + ')</summary>' +
        (defaults.length ? '<div class="issue-list">' + defaults.slice(0, 120).map(function (d) {
          return '<div class="issue-row info"><span class="ico">' + icon('infoCircle') + '</span><div class="body"><div class="path">' + esc(d.path) + '</div><div class="msg">' + esc(d.message) + '</div></div></div>';
        }).join('') + '</div>' : '<p class="muted" style="font-size:12px">No defaults were needed.</p>') + '</details>' +
      '<details class="detail-box" style="margin-top:0"><summary>' + icon('chevron') + 'Values inferred (' + inferred.length + ')</summary>' +
        (inferred.length ? '<div class="issue-list">' + inferred.slice(0, 120).map(function (d) {
          return '<div class="issue-row info"><span class="ico">' + icon('infoCircle') + '</span><div class="body"><div class="path">' + esc(d.path) + '</div><div class="msg">' + esc(d.message) + '</div></div></div>';
        }).join('') + '</div>' : '<p class="muted" style="font-size:12px">Nothing had to be inferred.</p>') + '</details>' +
      '<details class="detail-box" style="margin-top:0"><summary>' + icon('chevron') + 'Portal metadata removed (' + portalDropped.length + ')</summary>' +
        (portalDropped.length ? '<div class="table-wrap"><table><thead><tr><th>File</th><th>Path</th><th>Value</th></tr></thead><tbody>' + portalDropped.slice(0, 100).map(function (d) {
          return '<tr><td>' + esc(d.file) + '</td><td class="mono">' + esc(d.path) + '</td><td class="mono">' + esc(d.value) + '</td></tr>';
        }).join('') + '</tbody></table></div>' : '<p class="muted" style="font-size:12px">No portal-generated fields were present.</p>') + '</details>' +
      '<details class="detail-box" style="margin-top:0"><summary>' + icon('chevron') + 'Non-schema fields dropped (' + (report.fidelity.nonSchemaDroppedCount || 0) + ')</summary>' +
        (nonSchema.length ? '<div class="table-wrap"><table><thead><tr><th>Path</th><th>Value</th></tr></thead><tbody>' + nonSchema.slice(0, 100).map(function (d) {
          return '<tr><td class="mono">' + esc(d.path) + '</td><td class="mono">' + esc(d.value) + '</td></tr>';
        }).join('') + '</tbody></table></div>' : '<p class="muted" style="font-size:12px">Everything in the input belonged to the schema.</p>') + '</details>' +
      '</div>';

    var conservation =
      '<div class="panel-head" style="margin-top:16px"><div><h2>Value conservation</h2>' +
        '<p>A negative difference is expected when exact duplicates or overlapping summary rows were collapsed; the section cards above itemise it.</p></div></div>' +
      '<div class="table-wrap"><table><thead><tr><th>Metric</th><th class="num">Sum of inputs</th><th class="num">Merged output</th><th class="num">Difference</th></tr></thead><tbody>' +
        metricRow('Taxable value', report.totals.input.taxable, report.totals.output.taxable) +
        metricRow('IGST', report.totals.input.igst, report.totals.output.igst) +
        metricRow('CGST', report.totals.input.cgst, report.totals.output.cgst) +
        metricRow('SGST', report.totals.input.sgst, report.totals.output.sgst) +
        metricRow('Cess', report.totals.input.cess, report.totals.output.cess) +
        '<tr><td>Documents (invoices + notes)</td><td class="num">' + report.totals.input.documents + '</td><td class="num">' + report.totals.output.documents + '</td><td class="num">' + (report.totals.output.documents - report.totals.input.documents) + '</td></tr>' +
      '</tbody></table></div>';

    el.innerHTML =
      '<div class="panel-head"><div><h2>Reconciliation ledger</h2>' +
        '<p>What matched, what was completed, what added up, and what could not be decided automatically.</p></div></div>' +
      summaryCards + sectionCards + conflictTable + adjustments + conservation;
  }

  function metricRow(label, input, output) {
    var diff = Math.round((output - input) * 100) / 100;
    var cls = diff === 0 ? 'ok' : 'warn';
    return '<tr><td>' + esc(label) + '</td><td class="num">' + money(input) + '</td><td class="num">' + money(output) + '</td>' +
      '<td class="num" style="color:var(--' + (diff === 0 ? 'green' : 'amber') + ')">' + (diff > 0 ? '+' : '') + money(diff) + '</td></tr>';
  }

  // ---------------------------------------------------------------------------
  // Merged output
  // ---------------------------------------------------------------------------


  // ---------------------------------------------------------------------------
  // Checks & reconciliation
  // ---------------------------------------------------------------------------

  function parseCellValue(raw, original) {
    if (typeof original === 'number') {
      var n = Number(String(raw).replace(/,/g, ''));
      return isFinite(n) ? n : raw;
    }
    if (typeof original === 'boolean') return raw === 'true';
    return raw;
  }

  function applyEditInput(input) {
    var path = input.getAttribute('data-edit');
    var original = input.getAttribute('data-original');
    if (path === null) return;
    var value = parseCellValue(input.value, input.getAttribute('data-type') === 'number' ? 0 : original);
    if (input.value === original) delete state.overrides[path];
    else state.overrides[path] = value;
    compute();
    renderAll();
    toast(input.value === original ? 'Edit reverted' : 'Value updated');
  }

  function keepDuplicate(input) {
    var info = {
      section: input.getAttribute('data-section'),
      inum: input.getAttribute('data-inum') || undefined,
      nt_num: input.getAttribute('data-nt-num') || undefined,
      ntty: input.getAttribute('data-ntty') || undefined,
      typ: input.getAttribute('data-typ') || undefined,
      ctin: input.getAttribute('data-ctin') || undefined
    };
    if (input.checked) {
      state.removals.push(info);
    } else {
      state.removals = state.removals.filter(function (r) {
        return !(r.section === info.section && r.inum === info.inum && r.nt_num === info.nt_num && r.ctin === info.ctin && r.ntty === info.ntty && r.typ === info.typ);
      });
    }
    compute();
    renderAll();
    toast(input.checked ? 'Duplicate removed — other copy kept' : 'Duplicate restored');
  }

  function checkSummary(report) {
    var c = report.checks;
    var items = 0;
    if (c.hsn.enabled && c.hsn.invalidCount) items += c.hsn.invalidCount;
    if (c.documents.enabled) items += c.documents.missing.length;
    if (c.reconciliation.enabled) items += c.reconciliation.groups.filter(function (g) { return !g.balanced && !g.hsnMissing; }).length;
    if (c.duplicates.enabled) items += c.duplicates.count;
    return items;
  }

  function editCell(row, field) {
    var isNum = typeof field.value === 'number';
    var overridden = Object.prototype.hasOwnProperty.call(state.overrides, field.path);
    var shown = overridden ? state.overrides[field.path] : field.value;
    return '<input class="cell-input' + (overridden ? ' is-edited' : '') + '" data-edit="' + attr(field.path) + '" ' +
      'data-original="' + attr(field.value) + '" data-type="' + (isNum ? 'number' : 'text') + '" ' +
      'inputmode="' + (isNum ? 'decimal' : 'text') + '" value="' + attr(shown) + '" ' +
      (isNum ? 'class="cell-input num' + (overridden ? ' is-edited' : '') + '"' : '') + ' title="Edit ' + attr(field.path) + '">';
  }

  // ---------------------------------------------------------------------------
  // Row editing: delete, add, merge (Edit tab)
  //
  // HOW ADDITIONS WORK. The engine has no "add a row" operation, so the UI
  // keeps its own list of added rows (state.additions) and lays them over the
  // engine output whenever it renders (overlaySection). An added row is an
  // ordinary row object whose key field holds a placeholder:
  //   b2b / cdnr ... the group key (ctin) AND the child key (inum / nt_num)
  //   others         the section's first identity field (pos, hsn_sc, ...)
  // The user fills the real values through the normal input, which records
  // state.overrides under the row's real path. Added rows are always appended
  // to the end of their array/table, where their live index is stable, so a
  // number edit is recorded under the rendered (== live) path and goes through
  // the engine's applyEdits exactly like a merged row. What this means in
  // practice: the table and the downloaded JSON agree, but the engine's
  // report (totals, checks) does not know the added row exists until the edit
  // touches a merged row. See the report for the full caveat list.
  // ---------------------------------------------------------------------------

  var NEW_KEY = '__NEW-NEW-ROW__';
  var GROUPED = { b2b: 1, b2ba: 1, b2cl: 1, b2cla: 1, exp: 1, expa: 1, cdnr: 1, cdnra: 1 };
  var HSN_TABLES = ['hsn_b2b', 'hsn_b2c', 'data'];

  function addGrouped(section) { return !!GROUPED[section]; }

  var ADD_GROUPED_ROW = {
    b2b: { group: { ctin: NEW_KEY }, child: function () { return { inum: NEW_KEY, idt: '', val: 0, pos: '', rchrg: 'N', inv_typ: 'R', itms: [{ num: 1, itm_det: { rt: 0, txval: 0, iamt: 0, camt: 0, samt: 0, csamt: 0 } }] }; } },
    b2ba: { group: { ctin: NEW_KEY }, child: function () { return { inum: NEW_KEY, idt: '', val: 0, pos: '', inv_typ: 'R', oinum: '', oidt: '', itms: [{ num: 1, itm_det: { rt: 0, txval: 0, iamt: 0, camt: 0, samt: 0, csamt: 0 } }] }; } },
    b2cl: { group: { pos: NEW_KEY }, child: function () { return { inum: NEW_KEY, idt: '', val: 0, itms: [{ num: 1, itm_det: { rt: 0, txval: 0, iamt: 0, camt: 0, csamt: 0 } }] }; } },
    b2cla: { group: { pos: NEW_KEY }, child: function () { return { inum: NEW_KEY, idt: '', val: 0, oinum: '', oidt: '', itms: [{ num: 1, itm_det: { rt: 0, txval: 0, iamt: 0, camt: 0, csamt: 0 } }] }; } },
    exp: { group: { exp_typ: NEW_KEY }, child: function () { return { inum: NEW_KEY, idt: '', val: 0, itms: [{ num: 1, itm_det: { rt: 0, txval: 0, iamt: 0, camt: 0, csamt: 0 } }] }; } },
    expa: { group: { exp_typ: NEW_KEY }, child: function () { return { inum: NEW_KEY, idt: '', val: 0, oinum: '', oidt: '', itms: [{ num: 1, itm_det: { rt: 0, txval: 0, iamt: 0, camt: 0, csamt: 0 } }] }; } },
    cdnr: { group: { ctin: NEW_KEY }, child: function () { return { nt_num: NEW_KEY, nt_dt: '', ntty: 'C', val: 0, pos: '', itms: [{ num: 1, itm_det: { rt: 0, txval: 0, iamt: 0, camt: 0, samt: 0, csamt: 0 } }] }; } },
    cdnra: { group: { ctin: NEW_KEY }, child: function () { return { nt_num: NEW_KEY, nt_dt: '', ntty: 'C', onum: '', odt: '', val: 0, pos: '', itms: [{ num: 1, itm_det: { rt: 0, txval: 0, iamt: 0, camt: 0, samt: 0, csamt: 0 } }] }; } }
  };

  // Flat / summary sections: one row, keyed by the first identity field.
  var ADD_FLAT_ROW = {
    b2cs: { pos: NEW_KEY, sply_ty: 'INTER', typ: 'OE', rt: 0, txval: 0, iamt: 0, camt: 0, samt: 0, csamt: 0 },
    b2csa: { pos: NEW_KEY, sply_ty: 'INTER', typ: 'OE', rt: 0, txval: 0, iamt: 0, camt: 0, samt: 0, csamt: 0 },
    cdnur: { typ: 'B2CL', nt_num: NEW_KEY, nt_dt: '', pos: '', val: 0, rt: 0, txval: 0, iamt: 0, camt: 0, samt: 0, csamt: 0 },
    cdnura: { typ: 'B2CL', nt_num: NEW_KEY, ont_num: '', nt_dt: '', pos: '', val: 0, rt: 0, txval: 0, iamt: 0, camt: 0, samt: 0, csamt: 0 },
    at: { pos: NEW_KEY, sply_ty: 'INTER', rt: 0, ad_amt: 0, iamt: 0, camt: 0, samt: 0, csamt: 0 },
    atadj: { pos: NEW_KEY, sply_ty: 'INTER', rt: 0, ad_amt: 0, iamt: 0, camt: 0, samt: 0, csamt: 0 },
    ata: { pos: NEW_KEY, sply_ty: 'INTER', rt: 0, ad_amt: 0, iamt: 0, camt: 0, samt: 0, csamt: 0 },
    atadja: { pos: NEW_KEY, sply_ty: 'INTER', rt: 0, ad_amt: 0, iamt: 0, camt: 0, samt: 0, csamt: 0 },
    txpd: { pos: NEW_KEY, sply_ty: 'INTER', rt: 0, ad_amt: 0, iamt: 0, camt: 0, samt: 0, csamt: 0 },
    txpda: { pos: NEW_KEY, sply_ty: 'INTER', rt: 0, ad_amt: 0, iamt: 0, camt: 0, samt: 0, csamt: 0 },
    nil: { txval: 1, nil_amt: 0, expt_amt: 0, ngsup_amt: 0 }
  };

  // The fields that name a row. Deletions are resolved against these, so a
  // path that has shifted because a sibling vanished cannot hide the wrong row.
  var IDENTITY_KEYS = {
    b2b: ['ctin', 'inum'],
    b2ba: ['ctin', 'oinum', 'oidt'],
    cdnr: ['ctin', 'nt_num', 'ntty'],
    cdnra: ['ctin', 'ont_num', 'ontty'],
    b2cs: ['pos', 'typ', 'sply_ty', 'rt'],
    b2csa: ['pos', 'typ', 'sply_ty', 'rt'],
    b2cl: ['pos', 'inum'],
    b2cla: ['pos', 'oinum', 'oidt'],
    exp: ['exp_typ', 'inum'],
    expa: ['exp_typ', 'oinum', 'oidt'],
    hsn: ['hsn_sc', 'uqc', 'rt', 'num'],
    nil: ['txval'],
    cdnur: ['typ', 'nt_num'],
    cdnura: ['typ', 'ont_num'],
    at: ['pos', 'sply_ty', 'rt'],
    atadj: ['pos', 'sply_ty', 'rt'],
    ata: ['pos', 'sply_ty', 'rt'],
    atadja: ['pos', 'sply_ty', 'rt'],
    txpd: ['pos', 'sply_ty', 'rt'],
    txpda: ['pos', 'sply_ty', 'rt']
  };

  function identityFor(section, row, path) {
    return { path: path, keys: pick(row, IDENTITY_KEYS[section] || ['num']) };
  }

  // ---- Additions and deletions state ----------------------------------------

  function resetRowEdits() {
    state.overrides = {};
    state.removals = [];
    state.deletions = [];
    state.additions = [];
  }

  function blankFor(section, table) {
    var g = ADD_GROUPED_ROW[section];
    if (g) return { group: cloneRow(g.group), child: g.child() };
    if (section === 'hsn') {
      return cloneRow({ num: 1, hsn_sc: NEW_KEY, uqc: 'OTH', rt: 0, txval: 0, qty: 0, iamt: 0, camt: 0, samt: 0, csamt: 0, desc: '' });
    }
    var row = cloneRow(ADD_FLAT_ROW[section] || {});
    if (section === 'nil') {
      var nilRows = ((state.result.output || {}).nil || {}).inv || [];
      row.txval = nilRows.reduce(function (m, r) { return Math.max(m, Number(r && r.txval) || 0); }, 0) + 1;
    }
    return row;
  }

  function addRow(section, table) {
    var meta = SECTION_BY_KEY[section];
    if (!meta) return;
    if (section === 'hsn') {
      var t = table || findHsnTable();
      var blank = blankFor('hsn', t);
      var arr = ((state.result.output || {}).hsn || {})[t] || [];
      blank.num = arr.reduce(function (m, r) { return Math.max(m, Number(r && r.num) || 0); }, 0) + 1;
      state.additions.push({ id: 'add-' + (++uidSeq), section: section, table: t, row: blank });
    } else {
      var row = blankFor(section, null);
      state.additions.push({ id: 'add-' + (++uidSeq), section: section, table: null, row: row });
    }
    compute();
    renderAll();
    toast('Row added — fill its key field');
  }

  function findHsnTable() {
    var hsn = (state.result.output || {}).hsn || {};
    return HSN_TABLES.filter(function (k) { return Array.isArray(hsn[k]); })[0] || 'hsn_b2b';
  }

  // ---- Overlay: render rows + deletions --------------------------------------

  // Merge the user's additions into a deep copy of the section. Merged rows
  // keep the engine's order (which is the order paths reference); added rows
  // always take the last slot of their table / group / array. The returned
  // map lets a rendered path on an added row be spoken as its live path.
  function overlaySection(meta) {
    var base = state.result.output[meta.key];
    var work = base === undefined ? undefined : JSON.parse(JSON.stringify(base));
    var pages = [];
    var mine = state.additions.filter(function (a) { return a.section === meta.key; });

    if (meta.kind === 'hsn') {
      var hsn = (work && typeof work === 'object' && !Array.isArray(work)) ? work : {};
      mine.forEach(function (a) {
        if (!a.table) a.table = findHsnTable();
        hsn[a.table] = hsn[a.table] || [];
        hsn[a.table].push(a.row);
      });
      HSN_TABLES.forEach(function (t) {
        var arr = hsn[t];
        if (!Array.isArray(arr) || !arr.length) return;
        arr.forEach(function (row, i) {
          pages.push({
            path: '$.hsn.' + t + '[' + i + ']', section: meta.key, table: t,
            vals: row, added: isAddedRow(row)
          });
        });
      });
    } else if (addGrouped(meta.key)) {
      var groups = Array.isArray(work) ? work : [];
      // Additions to a grouped section: each is one invoice / note under a
      // group. The group is found by its key, or a NEW_KEY group appended.
      mine.forEach(function (a) {
        var key = meta.groupProp, childProp = meta.childProp;
        var target = null;
        groups.forEach(function (g) { if (!target && g[key] === a.row.group[key]) target = g; });
        if (target) {
          target[childProp] = Array.isArray(target[childProp]) ? target[childProp] : [];
          target[childProp].push(a.row.child);
        } else {
          var ng = cloneRow(a.row.group);
          ng[childProp] = [a.row.child];
          groups.push(ng);
        }
      });
      groups.forEach(function (row, gi) {
        if (!row || typeof row !== 'object') return;
        var gpath = '$.' + meta.key + '[' + gi + ']';
        var groupVals = pick(row, [meta.groupProp]);
        var kids = Array.isArray(row[meta.childProp]) ? row[meta.childProp] : [];
        kids.forEach(function (child, ci) {
          if (!child || typeof child !== 'object') return;
          pages.push({
            path: gpath + '.' + meta.childProp + '[' + ci + ']', section: meta.key, table: null,
            vals: Object.assign({}, groupVals, child), groupVals: groupVals,
            added: isAddedRow(child) || isAddedRow(row)
          });
        });
      });
    } else {
      var flat = Array.isArray(work) ? work : [];
      mine.forEach(function (a) { flat.push(a.row); });
      flat.forEach(function (row, i) {
        if (!row || typeof row !== 'object') return;
        pages.push({ path: '$.' + meta.key + '[' + i + ']', section: meta.key, table: null, vals: row, added: isAddedRow(row) });
      });
    }

    // Resolve deletions. Identity first (a shifted index cannot hide the wrong
    // row); path only when no identity was recorded or identities collide.
    var ids = pages.map(function (p) { return identityFor(meta.key, p.vals, p.path); });
    state.deletions.forEach(function (del) {
      if (!del || del.section !== meta.key) return;
      var match = -1;
      if (del.identity && objKeysLength(del.identity.keys)) {
        var hits = [];
        ids.forEach(function (id, i) { if (sameIdentity(id.keys, del.identity.keys)) hits.push(i); });
        if (hits.length === 1) match = hits[0];
        else if (hits.length > 1) {
          for (var j = 0; j < pages.length; j++) {
            if (pages[j].path === del.path) { match = j; break; }
          }
        }
      } else {
        for (var q = 0; q < pages.length; q++) {
          if (pages[q].path === del.path) { match = q; break; }
        }
      }
      if (match !== -1 && !pages[match].added) pages[match].deleted = true;
    });

    return pages.filter(function (p) { return !p.deleted; });
  }

  // Live path of an added row: it always sits at the last slot of its array
  // (the engine keeps our appended rows last on every recompute). Deletions
  // are applied by the engine before edits, so the path only shifts when a
  // merged row following the addition is deleted — but the addition is last,
  // so there is nothing after it to delete. When a NEW ctin group is created
  // the group is appended at the end, so its live index is the group count.
  function livePathForAddition(a) {
    if (a.section === 'hsn') {
      var arr = ((state.result.output || {}).hsn || {})[a.table] || [];
      return '$.hsn.' + a.table + '[' + (arr.length - 1) + ']';
    }
    if (addGrouped(a.section)) {
      var key = SECTION_BY_KEY[a.section].groupProp, childProp = SECTION_BY_KEY[a.section].childProp;
      var groups = (state.result.output || {})[a.section] || [];
      var gi = -1;
      for (var i = 0; i < groups.length; i++) if (groups[i] && groups[i][key] === a.row.group[key]) { gi = i; break; }
      if (gi === -1) return null;
      var kids = groups[gi][childProp] || [];
      return '$.' + a.section + '[' + gi + '].' + childProp + '[' + (kids.length - 1) + ']';
    }
    var flat = (state.result.output || {})[a.section];
    return '$.' + a.section + '[' + ((Array.isArray(flat) ? flat.length : 1) - 1) + ']';
  }

  function objKeysLength(o) { return o ? Object.keys(o).length : 0; }

  function isAddedRow(row) {
    return state.additions.some(function (a) {
      return a.row === row || a.row.child === row || a.row.group === row;
    });
  }

  function deleteRow(section, actionEl) {
    var path = actionEl.getAttribute('data-path');
    var table = actionEl.getAttribute('data-table') || null;
    var identityJson = actionEl.getAttribute('data-identity');
    var identity = identityJson ? JSON.parse(identityJson) : null;
    if (!path) return;
    // Deleting a row the user just added is simply dropping the addition; it
    // has no counterpart in the engine output and nothing to restore.
    var a = state.additions.filter(function (x) { return livePathForAddition(x) === path; })[0];
    if (a) {
      state.additions = state.additions.filter(function (x) { return x !== a; });
      compute();
      renderAll();
      toast('Added row removed');
      return;
    }
    // Deleting the last row of a table leaves the section empty, which looks
    // like the editor broke. Say what happened before it disappears.
    var meta = SECTION_BY_KEY[section];
    var visible = meta ? overlaySection(meta).filter(function (p) { return (p.table || null) === (table || null); }) : [];
    var isLast = visible.length <= 1;
    state.deletions.push({ section: section, path: path, table: table, identity: identity });
    compute();
    renderAll();
    toast(isLast
      ? 'That was the last row in this table — the section is now empty. Restore brings it back.'
      : 'Row deleted — Restore brings it back');
  }

  function restoreRows(section) {
    state.deletions = state.deletions.filter(function (d) { return d.section !== section; });
    compute();
    renderAll();
    toast('Rows restored');
  }

  // ---- Merge similar HSN rows -----------------------------------------------

  function mergeHsnGroup(groupKey) {
    var meta = SECTION_BY_KEY.hsn;
    var visible = overlaySection(meta);
    // The group key is table|code|rate, so the rows offered are exactly the
    // ones the button counted: one code, one rate, any units of measure.
    var rows = visible.filter(function (p) {
      var code = p.vals.hsn_sc === undefined || p.vals.hsn_sc === null ? '' : String(p.vals.hsn_sc).trim();
      return [p.table, code, p.vals.rt].join('|') === groupKey;
    });
    if (rows.length < 2) { toast('Need at least two rows to merge'); return; }
    var survivor = rows[0];
    var sum = { txval: 0, qty: 0, iamt: 0, camt: 0, samt: 0, csamt: 0 };
    var desc = '';
    rows.forEach(function (p) {
      ['txval', 'qty', 'iamt', 'camt', 'samt', 'csamt'].forEach(function (k) {
        var v = Number(state.overrides[p.path + '.' + k] !== undefined ? state.overrides[p.path + '.' + k] : p.vals[k]);
        if (isFinite(v)) sum[k] += v;
      });
      if (!desc && p.vals.desc) desc = p.vals.desc;
      else if (!desc && p.vals.user_desc) desc = p.vals.user_desc;
    });
    ['txval', 'qty', 'iamt', 'camt', 'samt', 'csamt'].forEach(function (k) {
      sum[k] = Math.round(sum[k] * 100) / 100;
      state.overrides[survivor.path + '.' + k] = sum[k];
    });
    if (desc && survivor.vals.desc !== desc) state.overrides[survivor.path + '.desc'] = desc;
    rows.slice(1).forEach(function (p) {
      state.deletions.push({ section: 'hsn', path: p.path, table: p.table, identity: identityFor('hsn', p.vals, p.path) });
    });
    compute();
    renderAll();
    toast('Merged ' + rows.length + ' rows into the first');
  }

  // ---- HSN row rate warning (computed here, not from the engine) -----------

  function hsnRowIssue(vals) {
    var num = function (x) { return Number(x) || 0; };
    var round2 = function (x) { return Math.round(x * 100) / 100; };
    var txval = num(vals.txval), rate = num(vals.rt);
    var igst = num(vals.iamt), cgst = num(vals.camt), sgst = num(vals.samt), cess = num(vals.csamt);
    if (!(rate > 0) || txval <= 0) {
      if (txval > 0 && rate <= 0 && igst + cgst + sgst > 0) {
        return { kind: 'err', text: 'Tax at nil rate', tip: 'Taxable ' + money(txval) + ' at 0% but ' + money(igst + cgst + sgst) + ' tax given.' };
      }
      return null;
    }
    var given = round2(igst + cgst + sgst + cess);
    var expected = round2(txval * rate / 100);
    var diff = round2(given - expected);
    var mixed = igst > 0 && (cgst > 0 || sgst > 0);
    var gap = 0;
    if (mixed) {
      var igstTaxable = round2(igst / (rate / 100));
      var intraTaxable = txval - igstTaxable;
      var expectCgst = round2(intraTaxable * rate / 200);
      gap = round2(Math.abs(cgst - expectCgst) + Math.abs(sgst - expectCgst));
    }
    var offByRupee = Math.abs(diff) > 1;
    var mixedGap = mixed && gap > 1;
    if (!offByRupee && !mixedGap) return null;
    return {
      kind: mixedGap || offByRupee ? (Math.abs(diff) > 1 || gap > 1 ? 'warn' : 'info') : 'warn',
      text: 'rate',
      tip: 'Expected tax ' + money(expected) + ' (' + txval + ' × ' + rate + '%). Given ' + money(given) +
        '. Difference ' + (diff > 0 ? '+' : '') + money(diff) + '.' +
        (mixed && gap > 1 ? ' CGST/SGST gap ' + money(gap) + '.' : '')
    };
  }

  // ---- Render the editable section ------------------------------------------

  function renderEditable(meta, value, extraSummary) {
    var pages = overlaySection(meta);
    var MAX = 300;
    var deletedForSection = state.deletions.filter(function (d) { return d.section === meta.key; }).length;

    var groups = meta.kind === 'hsn'
      ? [
          { table: 'hsn_b2b', title: 'B2B supplies', sub: 'Table 12 — HSN/SAC summary for registered recipients.' },
          { table: 'hsn_b2c', title: 'B2C supplies', sub: 'Table 12 — HSN/SAC summary for unregistered recipients and exports.' },
          { table: 'data', title: 'Legacy rows', sub: 'Older files put both summaries in one "data" array. These are kept as found.' }
        ]
      : [{ table: null, title: null, sub: null }];

    var renderBlock = function (group) {
      var rows = group.table === null ? pages : pages.filter(function (p) { return p.table === group.table; });
      var shown = rows.slice(0, MAX);
      var prefix = '$.' + meta.key;
      var editedCount = Object.keys(state.overrides).filter(function (p) {
        if (p.indexOf(prefix) !== 0) return false;
        return group.table === null || p.indexOf(prefix + '.' + group.table) === 0;
      }).length;
      // One column list for the block (union of scalar keys, in first-seen
      // order) so an added row with a different key order still lines up.
      var columns = [];
      shown.forEach(function (page) {
        Object.keys(page.vals).forEach(function (k) {
          var v = page.vals[k];
          if ((v === null || typeof v !== 'object') && columns.indexOf(k) === -1) columns.push(k);
        });
      });
      var body = shown.map(function (page) {
        var shownVals2 = showedVals(page);
        var label = meta.kind === 'hsn' ? ((page.added || page.vals.hsn_sc === NEW_KEY) ? 'New' : (page.vals.hsn_sc || '')) : sectionLabel(meta.key);
        var issue = meta.kind === 'hsn' ? hsnRowIssue(shownVals2) : null;
        var firstCell = '<td class="mono" style="white-space:nowrap">' +
          '<span class="row-id">' + esc(label) + (page.vals.num !== undefined && meta.kind === 'hsn' ? ' ' + esc(page.vals.num) : '') + '</span>' +
          (issue ? '<span class="status ' + issue.kind + ' row-badge" title="' + attr(issue.tip) + '">' + icon('alert') + 'rate</span>' : '') +
          '</td>';
        var cells = columns.map(function (k) {
          if (page.vals[k] === undefined) return '<td><span class="faint cell-dash" title="Not present in this row">—</span></td>';
          return '<td>' + editCell(page, { key: k, value: page.vals[k], path: page.path + '.' + k }) + '</td>';
        }).join('');
        var bin = '<td class="row-bin-cell"><button class="row-bin" data-action="delete-row" data-section="' + attr(meta.key) + '" ' +
          'data-path="' + attr(page.path) + '" data-table="' + attr(page.table || '') + '" ' +
          'data-identity="' + attr(JSON.stringify(identityFor(meta.key, page.vals, page.path).keys)) + '" ' +
          'title="Delete this row" aria-label="Delete this row">' + icon('trash') + '</button></td>';
        return '<tr class="' + (page.added ? 'row-added' : '') + '">' + firstCell + cells + bin + '</tr>';
      }).join('');
      var head = group.title
        ? '<div class="edit-sub-head"><div><h3>' + esc(group.title) +
            '<span class="faint" style="font-size:11px;font-weight:400;margin-left:8px">' + rows.length + ' ' + plural(rows.length, 'row') + '</span></h3>' +
            '<p class="sub">' + esc(group.sub) + '</p></div>' +
            (editedCount ? '<span class="status info">' + editedCount + ' edited</span>' : '') + '</div>'
        : '';
      var addBtn = '<button class="btn btn-ghost btn-sm edit-add" data-action="add-row" data-section="' + attr(meta.key) + '" data-table="' + attr(group.table || '') + '">' + icon('plus') + 'Add row</button>';
      if (!rows.length) {
        return (group.title ? head : '') +
          '<p class="faint" style="font-size:11px;margin:4px 0 10px">No ' + esc((group.title || sectionName(meta.key)).toLowerCase()) + ' rows in this return. ' + addBtn + '</p>';
      }
      return head +
        (meta.kind === 'hsn' ? '<div class="hsn-merge-bar">' + hsnMergeControls(rows) + '</div>' : '') +
        '<div class="table-wrap edit-wrap"><table class="edit-table">' +
        '<thead><tr><th>Row</th>' + columns.map(function (k) { return '<th>' + esc(k) + '</th>'; }).join('') + '<th></th></tr></thead>' +
        '<tbody>' + body + '</tbody></table></div>' +
        '<div class="edit-block-foot">' + addBtn +
        (rows.length > MAX ? '<span class="faint" style="font-size:11px">Showing the first ' + MAX + ' of ' + rows.length + ' rows.</span>' : '') +
        '</div>';
    };

    var totalEdited = Object.keys(state.overrides).filter(function (p) { return p.indexOf('$.' + meta.key) === 0; }).length;
    var blocks = groups.map(renderBlock).join('');

    return '<div class="panel-head" style="margin-top:18px"><div><h2>Edit ' + esc(meta.label) + '</h2>' +
      '<p>Every field is editable, and each row can be deleted or added. Changes are re-validated immediately; the JSON path is in the tooltip.' +
      (meta.kind === 'hsn' ? ' Similar HSN rows sharing HSN, UQC and rate can be merged into one.' : '') + '</p></div>' +
      '<div class="panel-actions">' + (totalEdited ? '<span class="status info">' + totalEdited + ' edited</span>' : '') +
        (deletedForSection ? '<span class="status warn">' + deletedForSection + ' deleted</span>' +
          '<button class="btn btn-ghost btn-sm" data-action="restore-rows" data-section="' + attr(meta.key) + '">' + icon('refresh') + 'Restore</button>' : '') +
        (totalEdited ? '<button class="btn btn-ghost btn-sm" data-action="reset-edits">' + icon('refresh') + 'Reset edits</button>' : '') + '</div></div>' +
      '<div class="scroll-hint">' + icon('arrow') + 'Scroll the table sideways for more fields</div>' +
      (blocks || '<p class="empty-state">No editable rows.</p>');
  }

  // Apply the user's overrides over a row's values for display only.
  function showedVals(page) {
    var out = {};
    Object.keys(page.vals).forEach(function (k) {
      var p = page.path + '.' + k;
      out[k] = Object.prototype.hasOwnProperty.call(state.overrides, p) ? state.overrides[p] : page.vals[k];
    });
    return out;
  }

  // "Merge N similar rows" buttons, one per (hsn_sc, uqc, rt) group with 2+.
  // HSN code is the key: rows for one code combine within a table, whatever
  // their unit of measure, and every value is added. Rows at different rates
  // are never offered, because adding 5% and 18% turnover would change the tax.
  function hsnMergeControls(rows) {
    var seen = {};
    var order = [];
    rows.forEach(function (p) {
      var code = p.vals.hsn_sc === undefined || p.vals.hsn_sc === null ? '' : String(p.vals.hsn_sc).trim();
      if (!code || code === NEW_KEY) return;
      var k = [p.table, code, p.vals.rt].join('|');
      if (!seen[k]) {
        seen[k] = { key: k, table: p.table, hsn: code, rt: p.vals.rt, n: 0, uqcs: [] };
        order.push(seen[k]);
      }
      seen[k].n += 1;
      if (seen[k].uqcs.indexOf(p.vals.uqc) === -1) seen[k].uqcs.push(p.vals.uqc);
    });
    var groups = order.filter(function (g) { return g.n >= 2; });
    if (!groups.length) {
      return '<span class="faint" style="font-size:11px">' +
        'No HSN code repeats in this table, so there is nothing to combine here. ' +
        'Use <b>Combine HSN rows with the same code</b> in Checks to do it in one step for the whole return.' +
        '</span>';
    }
    return groups.map(function (g) {
      var uqcHint = g.uqcs.length > 1 ? ' (' + g.uqcs.join(', ').replace(/, /g, ', ') + ')' : '';
      return '<button class="chip-btn" data-action="merge-hsn" data-section="hsn" data-group="' + attr(g.key) + '" ' +
        'title="Add txval, qty, IGST, CGST, SGST and Cess, and keep one description">' +
        icon('merge') + 'Merge ' + g.n + ' rows of ' + esc(g.hsn) + ' at ' + esc(g.rt || 0) + '%' +
        '<span class="faint">' + esc(uqcHint) + '</span></button>';
    }).join('');
  }

  // The editing panel used to live at the bottom of the Checks tab, several
  // thousand pixels down, so nobody could find it. It is now its own tab, and
  // every section can be reached from it directly.
  function renderEdit(result, el) {
    var out = state.result.output;
    var report = result.report;
    var editSection = state.section && SECTION_BY_KEY[state.section] && out[state.section] !== undefined
      ? SECTION_BY_KEY[state.section] : null;
    if (!editSection) {
      var firstWithData = Object.keys(out).filter(function (k) { return SECTION_BY_KEY[k]; })[0];
      editSection = firstWithData ? SECTION_BY_KEY[firstWithData] : null;
    }
    var switcher = report.sections.map(function (sr) {
      var hasData = out[sr.key] !== undefined;
      return '<button class="mini-tab' + (sr.key === editSection.key ? ' active' : '') + (hasData ? '' : ' is-empty') +
        '" data-action="section" data-key="' + attr(sr.key) + '"' + (hasData ? '' : ' title="No rows in this return"') + '>' +
        esc(sr.short) + '</button>';
    }).join('');
    var totalEdited = Object.keys(state.overrides || {}).length;
    var totalDeleted = state.deletions.length;
    el.innerHTML =
      '<div class="panel-head"><div><h2>Edit the merged return</h2>' +
        '<p>Choose a section, then change any value. Edits are re-validated immediately and recorded in the report.</p></div>' +
        '<div class="panel-actions">' +
          (totalEdited ? '<span class="status info">' + totalEdited + ' edited</span>' : '') +
          (totalDeleted ? '<span class="status warn">' + totalDeleted + ' deleted</span>' +
            '<button class="btn btn-ghost btn-sm" data-action="restore-all">' + icon('refresh') + 'Restore deleted</button>' : '') +
          (totalEdited ? '<button class="btn btn-ghost btn-sm" data-action="reset-edits">' + icon('refresh') + 'Reset edits</button>' : '') +
        '</div></div>' +
      '<div class="edit-switch">' + switcher + '</div>' +
      (editSection
        ? reconStrip(editSection) + renderEditable(editSection, out[editSection.key])
        : '<p class="empty-state">Nothing to edit yet. Add files first.</p>');
  }

  // Compact ledger-vs-HSN reconciliation on the Edit page, so a user editing
  // HSN, B2B or B2CS does not have to switch to Checks to see the effect.
  // Read straight from the fresh report (recomputed by compute()).
  function reconStrip(meta) {
    var groupsOf = {
      b2b: ['registered'], cdnr: ['registered'], cdnra: ['registered'],
      b2cs: ['consumer'], b2csa: ['consumer'],
      hsn: ['registered', 'consumer', 'all']
    };
    var wanted = groupsOf[meta.key];
    if (!wanted || !state.result) return '';
    var recon = (state.result.report.checks || {}).reconciliation;
    if (!recon || !recon.enabled || !recon.groups) return '';
    var groups = recon.groups.filter(function (g) { return wanted.indexOf(g.id) !== -1; });
    if (!groups.length) return '';
    var heads = ['taxable', 'igst', 'cgst', 'sgst', 'cess'];
    var headRows = groups.map(function (g) {
      var h = g.heads || {};
      return '<div class="recon-mini">' +
        '<div class="recon-mini-title"><b>' + esc(g.label) + '</b>' +
          (g.balanced ? statusPill('ok', 'balanced')
            : g.hsnMissing ? statusPill('info', 'no HSN rows')
            : statusPill('warn', 'off')) + '</div>' +
        headRowsFor(g, heads) +
        '</div>';
    }).join('');
    var anyOff = groups.some(function (g) { return !g.balanced && !g.hsnMissing; });
    return '<div class="recon-strip' + (anyOff ? ' has-issue' : '') + '">' + headRows + '</div>';
  }

  function headRowsFor(g, heads) {
    var h = g.heads || {};
    return heads.map(function (k) {
      var v = h[k];
      if (!v) return '';
      var tinted = !v.ok && !v.empty;
      return '<div class="recon-mini-line' + (tinted ? ' is-off' : '') + '" title="' +
        attr((v.label || k) + ': ledger ' + money(v.ledger) + ', HSN ' + money(v.hsn || 0) + ', difference ' + (v.diff || 0)) + '">' +
        '<span class="rm-h">' + esc(v.label.replace(/\s*value$/i, '')) + '</span>' +
        '<span class="rm-num">' + money(v.ledger) + '</span>' +
        '<span class="rm-num' + (tinted ? ' off' : '') + '">' + (v.diff === null || v.diff === undefined ? '—' : ((v.diff > 0 ? '+' : '') + money(v.diff))) + '</span>' +
        '</div>';
    }).join('');
  }

  function renderChecks(result, el) {
    var report = result.report;
    var c = report.checks;
    var settings = state.settings;
    var out = state.result.output;

    var checkToggle = function (key) {
      return '<label class="chk"><input type="checkbox" data-check="' + key + '"' + (settings.checks[key] ? ' checked' : '') + '> <span>' + key + '</span></label>';
    };

    // The engine reports skipped blank rows on report.skips when
    // options.skipBlank is on. Until it does, show the switch alone.
    var skipsCount = report.skips && typeof report.skips.count === 'number' ? report.skips.count : null;

    var settingsCard = '<div class="check-card">' +
      '<h3>' + icon('scale') + 'Check settings</h3>' +
      '<p class="sub">Every check can be switched off. Nothing is blocked without you seeing why.</p>' +
      '<div class="check-settings">' +
        '<label class="chk"><input type="checkbox" id="optTurnover"' + (settings.turnoverKnown ? ' checked' : '') + '> <span>Turnover known</span></label>' +
        '<input class="input turnover" id="optTurnoverValue" type="number" min="0" step="1000" placeholder="Annual turnover in ₹" value="' + attr(settings.turnover || '') + '"' + (settings.turnoverKnown ? '' : ' disabled') + '>' +
        '<label class="chk"><input type="checkbox" id="optAbove5Cr"' + (settings.above5Cr ? ' checked' : '') + '> <span>Above ₹5 Cr</span></label>' +
      '</div>' +
      '<div class="check-settings">' + checkToggle('hsn') + checkToggle('hsnRate') + checkToggle('documents') + checkToggle('reconcile') + checkToggle('duplicates') + '</div>' +
      '<div class="check-settings">' +
        '<label class="chk"><input type="checkbox" id="optSanitise"' + (state.result && state.result.report.checks.sanitise.enabled ? ' checked' : '') + '> <span>Clean text and amounts (removes , : ( ) &amp; % and other symbols)</span></label>' +
        '<label class="chk"><input type="checkbox" id="optHsnMerge"' + (state.result && state.result.report.checks.hsnMerge.enabled ? ' checked' : '') + '> <span>Combine HSN rows with the same code</span></label>' +
      '</div>' +
      '<div class="check-settings">' +
        '<label class="chk"><input type="checkbox" id="optDupDedupe"' + (state.options.duplicatePolicy === 'dedupe' ? ' checked' : '') + '> <span>Identical summary rows are copies (dedupe &amp; sum)</span></label>' +
      '</div>' +
      '<div class="check-settings">' +
        '<label class="chk"><input type="checkbox" id="optSkipBlank"' + (state.options.skipBlank ? ' checked' : '') + '> <span>Skip blank entries</span></label>' +
        (state.options.skipBlank && skipsCount !== null
          ? '<span class="status neutral" title="Blank rows the merge ignored">' + skipsCount + ' blank ' + plural(skipsCount, 'row') + ' skipped</span>'
          : '') +
      '</div>' +
      '<p class="faint" style="font-size:11px;margin-top:8px">HSN length: ' + (settings.above5Cr ? '6 digits (turnover above ₹5 crore)' : (settings.turnoverKnown && settings.turnover ? (Number(settings.turnover) > 15000000 ? '4 digits (turnover above ₹1.5 crore)' : 'no minimum (turnover up to ₹1.5 crore)') : 'not checked until turnover is known')) + '.</p>' +
      '</div>';

    // ---- HSN length ----
    var hsn = c.hsn;
    var hsnRows = '';
    if (hsn.enabled && hsn.requiredLength && hsn.invalidCount) {
      var seenHsn = {};
      hsn.invalid.forEach(function (h) {
        var key = h.code + '|' + h.required;
        var first = !seenHsn[key];
        seenHsn[key] = true;
        hsnRows += '<tr><td class="mono">' + esc(h.code || '(blank)') + '</td>' +
          '<td class="num" style="color:' + (h.length < h.required ? 'var(--rose)' : 'var(--amber)') + '">' + h.length + ' of ' + h.required + '</td>' +
          '<td>' + (first ? editCell({}, { path: h.path, value: h.code }) : '') + '</td></tr>';
      });
    }
    var hsnCard = '<div class="check-card' + (hsn.enabled && hsn.requiredLength && hsn.invalidCount ? ' has-issue' : '') + '">' +
      '<h3>' + icon('code') + 'HSN / SAC length ' + (hsn.enabled ? statusPill('neutral', hsn.requiredLength ? hsn.requiredLength + ' digits' : 'off') : statusPill('neutral', 'disabled')) + '</h3>' +
      '<p class="sub">' + (hsn.requiredLength ? hsn.scanned + ' HSN rows scanned; ' + hsn.invalidCount + ' need attention.' : 'Supply the annual turnover above to know the statutory HSN length.') + '</p>' +
      (hsnRows ? '<div class="table-wrap mini"><table><thead><tr><th>HSN / SAC</th><th class="num">Length</th><th>Correct and re-check</th></tr></thead><tbody>' + hsnRows + '</tbody></table></div>' : '') +
      '</div>';

    // ---- Document coverage ----
    var docs = c.documents;
    var docsRows = (docs.rows || []).map(function (r) {
      return '<tr><td>' + esc(r.section) + '</td><td>' + (r.covered ? statusPill('ok', 'covered') : statusPill('warn', 'missing')) + '</td>' +
        '<td class="mono" style="font-size:10.5px">' + r.docNumbers.map(function (n) { return 'doc_num ' + n; }).join(', ') + '</td></tr>';
    }).join('');
    var docsCard = '<div class="check-card' + (docs.missing.length ? ' has-issue' : '') + '">' +
      '<h3>' + icon('file') + 'Document summary (Table 13)</h3>' +
      '<p class="sub">' + (docs.enabled ? (docs.missing.length ? docs.missing.length + ' section(s) have sales or notes but no document range.' : 'Every section with documents has a matching Table 13 range.') : 'Disabled.') + '</p>' +
      (docsRows ? '<div class="table-wrap mini"><table><thead><tr><th>Section</th><th>Status</th><th>Expected doc_num</th></tr></thead><tbody>' + docsRows + '</tbody></table></div>' : '') +
      '</div>';

    // ---- HSN rate check ----
    var rate = c.hsnRate || { rows: [], count: 0, errorCount: 0, warningCount: 0, scanned: 0 };
    var rateRows = (rate.rows || []).map(function (r) {
      var where = esc(r.code || '(blank)') + (r.uqc ? ' <span class="faint">' + esc(r.uqc) + '</span>' : '') +
        ' <span class="faint" style="font-size:10.5px">' + esc(r.table) + '[' + r.index + ']</span>';
      var work = '';
      if (r.mode === 'mixed') {
        work = 'IGST ' + money(r.igst) + ' &divide; ' + r.rate + '% = <b>' + money(r.igstTaxable) + '</b> taxable inter-state; ' +
          'rest <b>' + money(r.cgstSgstTaxable) + '</b> intra-state at ' + (r.rate / 2) + '% &rarr; ' +
          'CGST ' + money(r.expectCgst) + ' / SGST ' + money(r.expectSgst) +
          ' (given ' + money(r.cgst) + ' / ' + money(r.sgst) + ')';
      } else if (r.mode === 'igst') {
        work = 'taxable ' + money(r.taxable) + ' &times; ' + r.rate + '% = ' + money(r.expectIgst) + ' (given ' + money(r.igst) + ')';
      } else if (r.mode === 'cgst_sgst') {
        work = 'taxable ' + money(r.taxable) + ' &times; ' + (r.rate / 2) + '% = ' + money(r.expectCgst) + ' each (given ' + money(r.cgst) + ' / ' + money(r.sgst) + ')';
      }
      return '<tr class="' + (r.severity === 'error' ? 'row-bad' : '') + '">' +
        '<td>' + where + '</td>' +
        '<td class="num">' + money(r.taxable) + '</td>' +
        '<td class="num">' + esc(r.rate) + '%</td>' +
        '<td>' + work + (r.failures && r.failures[0]
          ? '<div class="faint" style="font-size:10.5px;margin-top:3px">' +
            (r.cgstSgstGap
              ? 'CGST/SGST gap: expected ' + money(r.expectCgst) + ' each, given ' + money(r.cgst) +
                ' (CGST ' + (r.diffCgst > 0 ? '+' : '') + money(r.diffCgst) + ', SGST ' + (r.diffSgst > 0 ? '+' : '') + money(r.diffSgst) + '). ' +
                (r.severity === 'error' ? 'Larger than a summary can round away.' : 'Within rounding for a summary row; worth a glance.')
              : esc(r.failures[0]))
            + '</div>'
          : '') + '</td>' +
        '<td>' + (r.severity === 'error' ? statusPill('warn', 'off') : statusPill('info', 'check')) + '</td>' +
        '</tr>';
    }).join('');
    var rateCard = '<div class="check-card full' + (rate.errorCount ? ' has-issue' : '') + '">' +
      '<h3>' + icon('code') + 'HSN / SAC rate check ' +
        (rate.errorCount ? statusPill('warn', rate.errorCount + ' off') : rate.warningCount ? statusPill('info', rate.warningCount + ' to check') : statusPill('ok', 'consistent')) +
      '</h3>' +
      '<p class="sub">' + (rate.enabled === false ? 'Disabled.' :
        'Each HSN row is re-costed from its own rate: IGST against taxable &times; rate, CGST and SGST against half of it. ' +
        'A row with both IGST and CGST/SGST is split first &mdash; IGST &divide; rate gives the inter-state taxable, the rest is intra-state &mdash; and the CGST/SGST gap is shown. ' +
        rate.scanned + ' rows scanned.') + '</p>' +
      (rateRows ? '<div class="table-wrap mini"><table><thead><tr><th>HSN / SAC</th><th class="num">Taxable</th><th class="num">Rate</th><th>The working</th><th></th></tr></thead><tbody>' + rateRows + '</tbody></table></div>' : '') +
      '</div>';

    // ---- Reconciliation ----
    var recon = c.reconciliation;
    var HEAD_ORDER = ['taxable', 'igst', 'cgst', 'sgst', 'cess', 'invoiceValue'];

    // One block per group: a summary line per head, so a reader can see at a
    // glance which head ties and which does not.
    var reconRows = recon.groups.map(function (g) {
      var okay = g.balanced || (g.ledger && g.ledger.taxable === 0);
      var status = g.balanced ? statusPill('ok', 'balanced')
        : g.hsnMissing ? statusPill('info', 'no HSN rows in any file')
        : (g.ledger && g.ledger.taxable === 0) ? statusPill('ok', 'nothing to tie')
        : statusPill('warn', 'mismatch');

      var heads = g.heads || {};
      var headRows = HEAD_ORDER.filter(function (k) { return heads[k]; }).map(function (k) {
        var h = heads[k];
        var ref = !!h.notComparable;
        var failing = !ref && !h.ok;
        var cls = failing ? 'row-bad' : '';
        var diffTxt = ref ? '<span class="faint">—</span>'
          : (h.diff > 0 ? '+' : '') + money(h.diff);
        return '<tr class="' + cls + '">' +
          '<td>' + esc(h.label) + (ref ? ' <span class="faint">(reference)</span>' : '') + '</td>' +
          '<td class="num">' + money(h.ledger || 0) + '</td>' +
          '<td class="num">' + (h.hsn === null || h.hsn === undefined || !g.hsnPresent ? '<span class="faint">not on HSN</span>' : money(h.hsn)) + '</td>' +
          '<td class="num" style="color:' + (failing ? 'var(--rose)' : 'inherit') + '">' + diffTxt + '</td>' +
          '<td>' + (ref ? statusPill('info', 'reference') : h.ok ? statusPill('ok', 'ties') : statusPill('warn', 'off')) + '</td>' +
          '</tr>';
      }).join('');

      var failingList = (g.failingHeads || []).join(', ');
      return '<div class="recon-group">' +
        '<div class="recon-group-head">' +
          '<div><b>' + esc(g.label) + '</b>' +
          '<div class="faint" style="font-size:10.5px">' + esc(g.detail) + '</div></div>' +
          '<div>' + status +
            (failingList ? ' <span class="faint" style="font-size:11px">' + esc(failingList) + ' off</span>' : '') +
          '</div>' +
        '</div>' +
        '<div class="table-wrap mini"><table><thead><tr>' +
          '<th>Head</th><th class="num">Ledger</th><th class="num">HSN / SAC</th><th class="num">Difference</th><th></th>' +
        '</tr></thead><tbody>' + headRows + '</tbody></table></div>' +
        '</div>';
    }).join('');
    var reconCard = '<div class="check-card full' + (recon.groups.some(function (g) { return !g.balanced && !g.hsnMissing && g.ledger.taxable !== 0; }) ? ' has-issue' : '') + '">' +
      '<h3>' + icon('merge') + 'Ledger vs HSN reconciliation</h3>' +
      '<p class="sub">' + (recon.enabled
        ? 'Every head — taxable value, IGST, CGST, SGST and Cess — in the ledger tables is compared with the HSN/SAC summary. A head ties if it differs by ₹1 or less. Invoice value is shown for reference only, because HSN rows carry no invoice value.'
        : 'Disabled.') + '</p>' +
      (reconRows ? reconRows : '') +
      '</div>';

    // ---- Duplicates ----
    var dups = c.duplicates;
    var dupRows = '';
    dups.groups.forEach(function (g) {
      g.entries.forEach(function (e) {
        var kept = state.removals.some(function (r) {
          return r.section === e.section && r.inum === e.inum && r.nt_num === e.nt_num && r.ctin === e.ctin && r.ntty === e.ntty && r.typ === e.typ;
        });
        dupRows += '<tr class="' + (kept ? 'row-removed' : '') + '"><td>' + esc(g.label) + '</td>' +
          '<td class="mono">' + esc(g.key) + '</td>' +
          '<td>' + esc(e.ctin || e.pos || '') + '</td>' +
          '<td class="num">' + money(e.value || 0) + '</td>' +
          '<td><label class="chk"><input type="checkbox" data-dup-keep="1" data-section="' + attr(e.section) + '" data-inum="' + attr(e.inum || '') + '" data-nt-num="' + attr(e.nt_num || '') + '" data-ntty="' + attr(e.ntty || '') + '" data-typ="' + attr(e.typ || '') + '" data-ctin="' + attr(e.ctin || '') + '"' + (kept ? ' checked' : '') + '> <span>Remove this one</span></label></td></tr>';
      });
    });
    var dupCard = '<div class="check-card full' + (dups.count ? ' has-issue' : '') + '">' +
      '<h3>' + icon('copy') + 'Duplicate document numbers</h3>' +
      '<p class="sub">' + (dups.enabled ? (dups.count ? dups.count + ' number(s) used by more than one document. Keep the copy you trust and remove the others, or keep both and ignore the warning.' : 'No document number is reused.') : 'Disabled.') + '</p>' +
      (dupRows ? '<div class="table-wrap mini"><table><thead><tr><th>Type</th><th>Number</th><th>Recipient / POS</th><th class="num">Value</th><th>Resolve</th></tr></thead><tbody>' + dupRows + '</tbody></table></div>' : '') +
      '</div>';

    // What the merge collapsed because the same key arrived in more than one
    // file. Without this the user only sees the result, never the overlap —
    // and "21 documents overlapped" means nothing without naming them.
    var sd = report.sourceDuplicates || { count: 0, docs: [], summaries: [], identicalDocs: 0, conflictingDocs: 0 };

    // Files exported from one return differ only by timestamp; that is the part
    // that tells them apart, so show it and keep the full name on hover.
    var shortFile = function (name) {
      // Export names end with a date and time, e.g. _01042026_120000.json.
      var m = /_(\d{2})(\d{2})(\d{4})_(\d{2})(\d{2})(\d{2})\.json$/i.exec(name);
      if (m) return m[4] + ':' + m[5];                        // time of export
      var t = /_(\d{6})_\d{6}\.json$/i.exec(name);
      if (t) return t[1] + 'z';
      return String(name).length > 22 ? String(name).slice(0, 10) + '\u2026' + String(name).slice(-8) : String(name);
    };
    var SECTION_LABEL = {
      b2b: 'B2B invoice', b2ba: 'B2B amendment', b2cl: 'B2CL invoice', b2cla: 'B2CL amendment',
      exp: 'Export invoice', expa: 'Export amendment', cdnr: 'Credit/debit note',
      cdnra: 'Credit/debit note amendment', cdnur: 'Unregistered note', cdnura: 'Unregistered note amendment',
      b2cs: 'B2C summary', b2csa: 'B2C summary (amendment)', nil: 'Nil/exempt',
      'hsn.hsn_b2b': 'HSN summary (B2B)', 'hsn.hsn_b2c': 'HSN summary (B2C)', 'hsn.data': 'HSN summary (legacy)',
      at: 'Advance received', atadj: 'Advance adjusted', txpd: 'Advance paid'
    };
    var sectionName = function (key) { return SECTION_LABEL[key] || key; };

    // A key is the engine's join of the identifying fields. Name them so the
    // user sees "Invoice INV-001 for 27AAAAA..." not "ctin|inum".
    var describeKey = function (section, key) {
      var p = String(key).split('|');
      switch (section) {
        case 'b2b': case 'b2ba': case 'b2cl': case 'b2cla': case 'exp': case 'expa':
          return 'Invoice ' + (p[1] || '') + ' \u00b7 ' + (p[0] || '');
        case 'cdnr': case 'cdnra':
          return 'Note ' + (p[2] || '') + ' \u00b7 ' + (p[1] === 'D' ? 'debit' : 'credit') + ' \u00b7 ' + (p[0] || '');
        case 'cdnur': case 'cdnura':
          return 'Note ' + (p[2] || '') + ' \u00b7 ' + (p[1] === 'D' ? 'debit' : 'credit');
        case 'b2cs': case 'b2csa':
          return 'POS ' + (p[1] || '') + ' \u00b7 ' + (p[0] || '') + ' \u00b7 ' + (p[2] || '') + ' \u00b7 ' + (p[3] || '') + '%';
        case 'hsn.hsn_b2b': case 'hsn.hsn_b2c': case 'hsn.data':
          return 'HSN ' + (p[0] || '(blank)') + ' \u00b7 ' + (p[1] || '') + ' \u00b7 ' + (p[2] || '') + '%';
        default:
          return String(key);
      }
    };
    var copyCell = function (files) {
      return files.map(function (f) {
        return '<span class="file-chip" title="' + attr(f) + '">' + esc(shortFile(f)) + '</span>';
      }).join(' ') + ' <span class="faint">\u00d7' + files.length + '</span>';
    };

    var sdDocRows = (sd.docs || []).map(function (x) {
      return '<tr' + (x.identical ? '' : ' class="row-bad"') + '>' +
        '<td>' + esc(sectionName(x.section)) + '</td>' +
        '<td>' + esc(describeKey(x.section, x.key)) + '</td>' +
        '<td>' + copyCell(x.files) + '</td>' +
        '<td>' + (x.identical ? statusPill('ok', 'same copy')
          : statusPill('warn', (x.distinctValues ? x.distinctValues : '?') + ' different copies')) + '</td></tr>';
    }).join('');

    var sdSumRows = (sd.summaries || []).map(function (x) {
      return '<tr' + (x.identical ? '' : ' class="row-bad"') + '>' +
        '<td>' + esc(sectionName(x.section)) + '</td>' +
        '<td>' + esc(describeKey(x.section, x.key)) + '</td>' +
        '<td>' + copyCell(x.files) + '</td>' +
        '<td>' + (x.identical ? statusPill('ok', 'same values')
          : statusPill('warn', (x.distinctValues ? x.distinctValues : '?') + ' distinct values')) + '</td></tr>';
    }).join('');

    var sdToggleRow = function (id, label, count, open) {
      return '<details class="sd-group"' + (open ? ' open' : '') + '><summary>' +
        icon('chevron') + ' ' + esc(label) + ' <span class="count">' + count + '</span></summary></details>';
    };

    var sdCard = '<div class="check-card full' + (sd.conflictingDocs ? ' has-issue' : '') + '">' +
      '<h3>' + icon('layers') + 'Duplicates between the files you added</h3>' +
      '<p class="sub">' + (sd.count || (sd.summaries || []).length
        ? 'The same entry arrived in more than one file. Documents were kept once so nothing is filed twice; ' +
          'summary rows were added, because two files can carry different supplies on the same key.' +
          (sd.conflictingDocs ? ' ' + sd.conflictingDocs + ' document(s) arrived with different values — those rows are highlighted.' : '')
        : 'No entry appears in more than one file.') + '</p>' +
      (sdDocRows ? '<details class="detail-box" open><summary>' + icon('chevron') +
          ' Documents found in more than one file <span class="faint">' + sd.docs.length + '</span></summary>' +
        '<div class="table-wrap mini"><table><thead><tr><th>Section</th><th>Entry</th><th>Found in</th><th>Copies</th></tr></thead><tbody>' +
        sdDocRows + '</tbody></table></div></details>' : '') +
      (sdSumRows ? '<details class="detail-box"><summary>' + icon('chevron') +
          ' Summary rows found in more than one file <span class="faint">' + sd.summaries.length +
          '</span>' + (sd.summaries.filter(function (x) { return !x.identical; }).length ?
            ' <span class="status warn">' + sd.summaries.filter(function (x) { return !x.identical; }).length + ' differ</span>' : '') +
        '</summary><div class="table-wrap mini"><table><thead><tr><th>Section</th><th>Entry</th><th>Found in</th><th>Values</th></tr></thead><tbody>' +
        sdSumRows + '</tbody></table></div></details>' : '') +
      '</div>';

    var cards = '<div class="check-grid">' + settingsCard + hsnCard + rateCard + docsCard + reconCard + dupCard + sdCard + '</div>';

    var items = checkSummary(report);
    el.innerHTML =
      '<div class="panel-head"><div><h2>Checks &amp; reconciliation</h2>' +
        '<p>' + (items ? items + ' item(s) need attention. Every finding can be fixed here or switched off.' : 'All enabled checks pass.') + '</p></div>' +
        '<div class="panel-actions">' +
          '<button class="btn btn-secondary btn-sm" data-action="toggle-all-checks" data-on="0">' + icon('x') + 'Disable all checks</button>' +
          '<button class="btn btn-ghost btn-sm" data-action="toggle-all-checks" data-on="1">' + icon('check') + 'Enable all</button>' +
        '</div></div>' +
      cards;
  }

  function renderOutput(result, el) {
    var report = result.report;
    var v = report.output.validation;
    var out = report.totals.output;
    var blocking = result.blocking;

    var bannerClass = blocking || v.errorCount ? 'err' : v.warningCount ? 'warn' : 'ok';
    var bannerIcon = bannerClass === 'ok' ? 'shield' : 'alert';
    var bannerTitle;
    var bannerText;
    if (blocking) {
      bannerTitle = 'Return identity needs a decision';
      bannerText = 'The files disagree on GSTIN and/or return period. Choose the identity in the bar above; the output cannot be filed until then.';
    } else if (v.errorCount) {
      bannerTitle = v.errorCount + ' schema ' + plural(v.errorCount, 'error') + ' remain in the merged output';
      bannerText = 'Fix the issues below, or review the source documents. The download stays available for inspection but will not pass schema validation.';
    } else if (v.warningCount) {
      bannerTitle = 'Schema-valid, with ' + v.warningCount + ' ' + plural(v.warningCount, 'warning') + ' to review';
      bannerText = 'Structure, required fields, GSTINs, dates and document arithmetic passed. Warnings are judgement calls, not schema failures.';
    } else {
      bannerTitle = 'The merged file conforms to the GSTR-1 schema';
      bannerText = 'All ' + report.output.sections.length + ' sections, ' + (out.documents || 0) + ' documents and the return identity passed schema and arithmetic checks.';
    }

    var identityLine =
      '<div class="file-meta" style="font-size:11.5px;gap:7px 14px">' +
        '<span>GSTIN <b class="mono">' + esc(report.identity.gstin || '—') + '</b></span>' +
        '<span>Period <b>' + esc(report.identity.fpLabel || '—') + '</b></span>' +
        '<span>Version <b class="mono">' + esc(report.identity.version || '—') + '</b></span>' +
        '<span>Hash <b class="mono">' + esc('hash') + '</b></span>' +
        '<span>File <b class="mono">' + esc(outputFilename()) + '</b></span>' +
      '</div>';

    var totalCards =
      '<div class="totals-row">' +
        totalCard('Taxable value', out.taxable) +
        totalCard('IGST', out.igst) +
        totalCard('CGST', out.cgst) +
        totalCard('SGST', out.sgst) +
        totalCard('Cess', out.cess) +
      '</div>';

    var errorList = v.errors.length
      ? '<details class="detail-box" style="margin-top:0" open><summary style="color:var(--rose)">' + icon('alert') + 'Schema errors (' + v.errorCount + ')</summary>' +
        '<div class="issue-list">' + v.errors.slice(0, 60).map(issueRow).join('') + '</div>' +
        (v.errorCount > 60 ? '<p class="faint" style="font-size:11px;margin-top:8px">Showing 60 of ' + v.errorCount + '. The report JSON has all of them.</p>' : '') + '</details>'
      : '';

    var warningList = v.warnings.length
      ? '<details class="detail-box" style="margin-top:0"><summary style="color:var(--amber)">' + icon('alert') + 'Warnings (' + v.warningCount + ')</summary>' +
        '<div class="issue-list">' + v.warnings.slice(0, 60).map(issueRow).join('') + '</div>' +
        (v.warningCount > 60 ? '<p class="faint" style="font-size:11px;margin-top:8px">Showing 60 of ' + v.warningCount + '.</p>' : '') + '</details>'
      : '';

    var sectionRows = report.output.sections.map(function (s) {
      var t = s.totals;
      var rowsCell = s.key === 'doc_issue'
        ? s.rows + ' <small class="muted">series · ' + t.issued + ' docs</small>'
        : s.key === 'hsn'
          ? s.rows + ' <small class="muted">lines</small>'
          : s.rows;
      return '<tr>' +
        '<td><span class="tbl-section"><span class="table-no">' + esc(s.table) + '</span>' + esc(s.label) + '</span></td>' +
        '<td class="num">' + rowsCell + '</td>' +
        '<td class="num">' + money(t.taxable) + '</td>' +
        '<td class="num">' + money(t.igst) + '</td>' +
        '<td class="num">' + money(t.cgst) + '</td>' +
        '<td class="num">' + money(t.sgst) + '</td>' +
        '<td class="num">' + money(t.cess) + '</td>' +
        '</tr>';
    }).join('');

    var totalsFooter = '<tr style="font-weight:650">' +
      '<td>Gross section total</td>' +
      '<td class="num">' + (out.documents || 0) + ' docs</td>' +
      '<td class="num">' + money(out.taxable) + '</td>' +
      '<td class="num">' + money(out.igst) + '</td>' +
      '<td class="num">' + money(out.cgst) + '</td>' +
      '<td class="num">' + money(out.sgst) + '</td>' +
      '<td class="num">' + money(out.cess) + '</td>' +
      '</tr>';

    var checks = report.checks;
    var checkItems = 0;
    if (checks.hsn.enabled) checkItems += checks.hsn.invalidCount || 0;
    if (checks.hsnRate && checks.hsnRate.enabled !== false) checkItems += checks.hsnRate.errorCount || 0;
    if (checks.documents.enabled) checkItems += (checks.documents.missing || []).length;
    if (checks.reconciliation.enabled) checkItems += checks.reconciliation.groups.filter(function (g) { return !g.balanced && !g.hsnMissing && g.ledger.taxable !== 0; }).length;
    if (checks.duplicates.enabled) checkItems += checks.duplicates.count || 0;
    var canDownload = !blocking && !v.errorCount;
    var hsnSection = report.sections.filter(function (s) { return s.key === 'hsn'; })[0];
    var docSection = report.sections.filter(function (s) { return s.key === 'doc_issue'; })[0];
    var docsIn = report.totals.input.documents || 0;
    var docsOut = report.totals.output.documents || 0;
    var taxableIn = report.totals.input.taxable;
    var taxableOut = report.totals.output.taxable;
    var preservation =
      '<div class="preserve-row">' +
        '<span class="metric-chip ' + (docsIn === docsOut ? 'ok' : 'warn') + '"><b>' + docsIn + ' → ' + docsOut + '</b> documents</span>' +
        '<span class="metric-chip ' + (Math.abs(taxableIn - taxableOut) < 0.01 ? 'ok' : 'warn') + '"><b>' + compact(taxableIn) + ' → ' + compact(taxableOut) + '</b> taxable</span>' +
        (hsnSection ? '<span class="metric-chip ' + (hsnSection.inputRows === (hsnSection.merged ? hsnSection.merged.rows : 0) ? 'ok' : 'warn') + '"><b>' + hsnSection.inputRows + ' → ' + (hsnSection.merged ? hsnSection.merged.rows : 0) + '</b> HSN rows</span>' : '') +
        (docSection ? '<span class="metric-chip ' + (docSection.inputRows === (docSection.merged ? docSection.merged.rows : 0) ? 'ok' : 'warn') + '"><b>' + docSection.inputRows + ' → ' + (docSection.merged ? docSection.merged.rows : 0) + '</b> document series</span>' : '') +
      '</div>';

    var downloadBar =
      '<div class="download-bar">' +
        '<div class="db-text"><b>Download the merged return</b><span>' + esc(outputFilename()) + ' · ' + Core.formatBytes(result.outputText.length) + '</span></div>' +
        '<button class="btn btn-primary" data-action="download-json"' + (canDownload ? '' : ' disabled title="' + (blocking ? 'Resolve the identity conflict first' : 'Fix the schema errors, or use Download anyway') + '"') + '>' + icon('download') + 'Download JSON</button>' +
        '<button class="btn btn-secondary" data-action="copy-json">' + icon('copy') + 'Copy</button>' +
        '<button class="btn btn-secondary" data-action="download-report-json">' + icon('file') + 'Report JSON</button>' +
        '<button class="btn btn-secondary" data-action="download-report-md">' + icon('file') + 'Report MD</button>' +
        (v.errorCount && !blocking ? '<button class="btn btn-ghost btn-sm" data-action="download-anyway">Download anyway</button>' : '') +
        '<label class="field-inline" style="margin-left:4px"><input type="checkbox" id="optStrict"' + (state.options.strict ? ' checked' : '') + '> <span style="font-size:11px;color:var(--muted)">Strip non-schema fields</span></label>' +
        '<label class="field-inline" style="margin-left:4px"><span style="font-size:11px;color:var(--muted)">Indent</span> ' +
          '<select class="input" id="optIndent" style="width:auto;padding:2px 6px;font-size:11px">' +
            '<option value="4"' + (Number(state.options.indent) === 4 ? ' selected' : '') + '>4 spaces (offline tool, validators)</option>' +
            '<option value="2"' + (Number(state.options.indent) === 2 ? ' selected' : '') + '>2 spaces</option>' +
            '<option value="tab"' + (state.options.indent === 'tab' ? ' selected' : '') + '>Tab</option>' +
          '</select></label>' +
        '<label class="field-inline" style="margin-left:4px"><input type="checkbox" id="optTrailingNewline"' + (state.options.trailingNewline ? ' checked' : '') + '> <span style="font-size:11px;color:var(--muted)">Trailing newline</span></label>' +
      '</div>';

    var previewText = result.outputText;
    var truncated = previewText.length > 180000;
    if (truncated) previewText = previewText.slice(0, 180000);
    var preview =
      '<details class="detail-box"' + (result.outputText.length < 60000 ? ' open' : '') + '>' +
        '<summary>' + icon('chevron') + 'Preview merged JSON' +
          '<span class="faint" style="font-weight:400;margin-left:6px">' + Core.formatBytes(result.outputText.length) + (truncated ? ' · first 180 KB' : '') + '</span>' +
        '</summary>' +
        '<pre class="code-block" style="margin-top:10px">' + highlightJson(previewText) + '</pre>' +
      '</details>';

    var checklist =
      '<details class="detail-box" style="margin-top:0">' +
        '<summary>' + icon('chevron') + 'What this output went through</summary>' +
        '<ul class="checks" style="margin-top:10px">' +
          '<li>' + icon('check') + 'Input files normalised to the GST 3.2 upload shape</li>' +
          '<li>' + icon('check') + 'Documents matched on section-specific keys; exact duplicates removed</li>' +
          '<li>' + icon('check') + 'Missing fields completed from complementary files</li>' +
          '<li>' + icon('check') + 'Portal-only metadata (<span class="mono">chksum</span>, <span class="mono">cflag</span>, <span class="mono">updby</span>) removed</li>' +
          '<li>' + icon('check') + 'Output validated against the shipped schema and semantic rules</li>' +
        '</ul>' +
      '</details>';

    el.innerHTML =
      '<div class="panel-head"><div><h2>Merged return</h2><p>One conforming file, ready for the GST portal.</p></div></div>' +
      '<div class="validation-banner ' + bannerClass + '">' +
        '<div class="vb-ico">' + icon(bannerIcon) + '</div>' +
        '<div class="vb-body"><h3>' + esc(bannerTitle) + '</h3><p>' + esc(bannerText) + '</p>' + identityLine +
        (checkItems ? '<p style="margin-top:6px"><a href="#checks" class="link-btn" data-action="tab" data-tab="checks">' + icon('scale') +
          ' ' + checkItems + ' reconciliation ' + plural(checkItems, 'item') + ' still need attention — open Checks</a></p>' : '') +
        '</div>' +
      '</div>' +
      totalCards +
      (errorList || warningList ? '<div class="recon-grid" style="grid-template-columns:1fr;margin-bottom:14px">' + errorList + warningList + '</div>' : '') +
      downloadBar +
      preservation +
      '<div class="panel-head" style="margin-top:6px"><div><h2>Output by section</h2><p>Rows and tax as they appear in the merged JSON.</p></div></div>' +
      '<div class="table-wrap"><table><thead><tr><th>Section</th><th class="num">Rows</th><th class="num">Taxable</th><th class="num">IGST</th><th class="num">CGST</th><th class="num">SGST</th><th class="num">Cess</th></tr></thead>' +
        '<tbody>' + sectionRows + totalsFooter + '</tbody></table></div>' +
      '<p class="faint" style="font-size:11px;margin-top:7px">HSN and documents issued are summaries and are not added to the total. Credit notes and amendments are reported in their own tables; GSTN applies the net effect against the original return.</p>' +
      (report.totals.output.nil || report.totals.output.exempt || report.totals.output.nonGst
        ? '<div class="recon-chips"><span class="metric-chip">Nil-rated <b>' + money(report.totals.output.nil) + '</b></span>' +
          '<span class="metric-chip">Exempt <b>' + money(report.totals.output.exempt) + '</b></span>' +
          '<span class="metric-chip">Non-GST <b>' + money(report.totals.output.nonGst) + '</b></span>' +
          '<span class="metric-chip">Advances <b>' + money(report.totals.output.advance) + '</b></span></div>' : '') +
      '<div style="margin-top:12px">' + preview + '</div>' +
      '<div style="margin-top:10px">' + checklist + '</div>';
  }

  function totalCard(label, value) {
    return '<div class="total-card"><div class="k">' + esc(label) + '</div><div class="v">' + compact(value) +
      '<small style="margin-left:5px">' + money(value) + '</small></div></div>';
  }

  function outputFilename() {
    if (!state.result) return 'GSTR1_draft.json';
    var o = state.result.output;
    return 'GSTR1_' + (o.gstin || 'GSTIN') + '_' + (o.fp || 'PERIOD') + '.json';
  }

  // ---------------------------------------------------------------------------
  // JSON highlighting
  // ---------------------------------------------------------------------------

  function highlightJson(text) {
    var re = /("(?:\\u[a-fA-F0-9]{4}|\\[^u]|[^\\"])*")(\s*:)?|\b(true|false|null)\b|-?\d+(?:\.\d+)?(?:[eE][+\-]?\d+)?/g;
    var out = '';
    var last = 0;
    var match;
    while ((match = re.exec(text)) !== null) {
      out += esc(text.slice(last, match.index));
      var cls;
      if (match[1]) cls = match[2] ? 'k' : 's';
      else if (match[3]) cls = 'b';
      else cls = 'n';
      out += '<span class="' + cls + '">' + esc(match[0]) + '</span>';
      last = match.index + match[0].length;
    }
    out += esc(text.slice(last));
    return out;
  }

  // ---------------------------------------------------------------------------
  // Downloads
  // ---------------------------------------------------------------------------

  function download(name, text, mime) {
    var blob = new Blob([text], { type: mime || 'application/json;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    setTimeout(function () {
      try { document.body.removeChild(a); } catch (e) { /* ignore */ }
      URL.revokeObjectURL(url);
    }, 500);
  }

  function downloadJson() {
    if (!state.result) return;
    var r = state.result;
    if (r.blocking) { toast('Choose a GSTIN and period first'); return; }
    download(outputFilename(), r.outputText);
    toast('Downloaded ' + outputFilename());
  }

  function copyJson() {
    if (!state.result) return;
    var text = state.result.outputText;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { toast('Merged JSON copied'); },
        function () { fallbackCopy(text); });
    } else {
      fallbackCopy(text);
    }
  }

  function fallbackCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); toast('Merged JSON copied'); }
    catch (e) { toast('Copy failed — use the JSON report instead'); }
    document.body.removeChild(ta);
  }

  function downloadReportJson() {
    if (!state.result) return;
    var name = outputFilename().replace(/\.json$/, '_merge-report.json');
    download(name, JSON.stringify(state.result.report, null, 2));
    toast('Downloaded merge report');
  }

  function downloadReportMd() {
    if (!state.result) return;
    var name = outputFilename().replace(/\.json$/, '_merge-report.md');
    download(name, buildMarkdown(state.result.report), 'text/markdown;charset=utf-8');
    toast('Downloaded Markdown report');
  }

  function buildMarkdown(report) {
    var lines = [];
    function push(s) { lines.push(s); }
    function row(cells) { push('| ' + cells.join(' | ') + ' |'); }
    function safe(v) { return String(v === undefined || v === null ? '' : v).replace(/\|/g, '\\|'); }

    push('# GSTR-1 merge report');
    push('');
    push('Generated ' + report.generatedAt + ' · ' + report.tool + ' v' + report.appVersion);
    push('');
    push('## Return');
    push('');
    row(['Field', 'Value']);
    row(['---', '---']);
    row(['GSTIN', safe(report.identity.gstin)]);
    row(['Period', safe(report.identity.fpLabel) + ' (' + safe(report.identity.fp) + ')']);
    row(['Version', safe(report.identity.version)]);
    row(['Output status', report.output.validation.valid ? 'Schema-valid' : report.output.validation.errorCount + ' schema errors']);
    row(['Input files', report.files.length]);
    row(['Sections emitted', report.output.sections.length]);
    push('');
    push('## Files');
    push('');
    row(['File', 'GSTIN', 'Period', 'Sections', 'Documents', 'Taxable', 'Status']);
    row(['---', '---', '---', '---', '---', '---', '---']);
    report.files.forEach(function (f) {
      row([
        safe(f.name), safe(f.gstin), safe(f.fp), (f.presentSections || []).length,
        f.totals.documents || 0, Core.formatINR(f.totals.taxable),
        f.errors ? f.errors + ' errors' : f.warnings ? f.warnings + ' warnings' : 'ok'
      ]);
    });
    push('');
    push('## Section reconciliation');
    push('');
    row(['Section', 'Table', 'Input rows', 'Merged rows', 'Duplicates', 'Fields completed', 'Values added', 'Conflicts']);
    row(['---', '---', '---:', '---:', '---:', '---:', '---:', '---:']);
    report.sections.forEach(function (s) {
      row([safe(s.label), safe(s.table), s.inputRows, s.merged ? s.merged.rows : 0, s.duplicates, s.filled, s.aggregated, (s.conflicts || []).length]);
    });
    push('');
    push('## Totals');
    push('');
    row(['Metric', 'Sum of inputs', 'Merged output', 'Difference']);
    row(['---', '---:', '---:', '---:']);
    ['taxable', 'igst', 'cgst', 'sgst', 'cess'].forEach(function (k) {
      row([k.toUpperCase(), Core.formatINR(report.totals.input[k]), Core.formatINR(report.totals.output[k]), Core.formatINR(report.totals.output[k] - report.totals.input[k])]);
    });
    row(['Documents', report.totals.input.documents, report.totals.output.documents, report.totals.output.documents - report.totals.input.documents]);
    push('');
    if ((report.fidelity.conflicts || []).length) {
      push('## Conflicts');
      push('');
      row(['Section', 'Path', 'First value', 'Other value', 'Resolution']);
      row(['---', '---', '---', '---', '---']);
      report.fidelity.conflicts.forEach(function (c) {
        row([safe(c.section), safe(c.path), safe(c.first.value), safe(c.second.value), safe(c.resolution)]);
      });
      push('');
    }
    var defs = report.fidelity.defaults || [];
    if (defs.length) {
      push('## Defaults applied');
      push('');
      defs.forEach(function (d) { push('- `' + d.path + '` — ' + d.message); });
      push('');
    }
    var inf = report.fidelity.inferred || [];
    if (inf.length) {
      push('## Inferred values');
      push('');
      inf.forEach(function (d) { push('- `' + d.path + '` — ' + d.message); });
      push('');
    }
    var dropped = report.fidelity.nonSchemaFieldsDropped || [];
    if (dropped.length) {
      push('## Non-schema fields dropped');
      push('');
      dropped.forEach(function (d) { push('- `' + d.path + '` — ' + d.value); });
      push('');
    }
    if (report.output.validation.errors.length) {
      push('## Output validation errors');
      push('');
      report.output.validation.errors.forEach(function (e) { push('- `' + e.path + '` — ' + e.message); });
      push('');
    }
    push('---');
    push('Merge performed locally. No input file or output value left the browser.');
    return lines.join('\n');
  }

  // ---------------------------------------------------------------------------
  // Events
  // ---------------------------------------------------------------------------

  function bindEvents() {
    var dropzone = $('#dropzone');
    var fileInput = $('#fileInput');
    var choose = $('#chooseFiles');
    var demo = $('#loadDemo');

    if (choose) choose.addEventListener('click', function (e) { e.stopPropagation(); fileInput.click(); });
    if (demo) demo.addEventListener('click', loadDemo);

    if (dropzone && fileInput) {
      dropzone.addEventListener('click', function (e) {
        if (e.target.closest('button')) return;
        fileInput.click();
      });
      dropzone.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          fileInput.click();
        }
      });
      ['dragenter', 'dragover'].forEach(function (ev) {
        dropzone.addEventListener(ev, function (e) {
          e.preventDefault();
          e.stopPropagation();
          dropzone.classList.add('is-over');
        });
      });
      ['dragleave', 'dragend'].forEach(function (ev) {
        dropzone.addEventListener(ev, function (e) {
          e.preventDefault();
          e.stopPropagation();
          if (!dropzone.contains(e.relatedTarget)) dropzone.classList.remove('is-over');
        });
      });
      dropzone.addEventListener('drop', function (e) {
        e.preventDefault();
        e.stopPropagation();
        dropzone.classList.remove('is-over');
        if (e.dataTransfer && e.dataTransfer.files) addFiles(e.dataTransfer.files);
      });
    }

    if (fileInput) {
      fileInput.addEventListener('change', function () {
        if (fileInput.files && fileInput.files.length) addFiles(fileInput.files);
        fileInput.value = '';
      });
    }

    window.addEventListener('dragover', function (e) { e.preventDefault(); });
    window.addEventListener('drop', function (e) { e.preventDefault(); });

    document.addEventListener('click', function (e) {
      var actionEl = e.target.closest('[data-action]');
      if (!actionEl) return;
      var action = actionEl.getAttribute('data-action');

      if (action === 'tab') {
        // Stop the browser following the href. Tabs rendered as links carry
        // href="#page-…" so they can be bookmarked; without this the hash jump
        // lands on the marketing sections and looks like the app has gone.
        e.preventDefault();
        switchTab(actionEl.getAttribute('data-tab'));
      } else if (action === 'confirm-period') {
        state.options.periodConfirmed = true;
        compute(); renderAll();
      } else if (action === 'cancel-period') {
        var f = document.getElementById('identityFp');
        if (f) { f.focus(); f.select && f.select(); }
      } else if (action === 'back-to-work') {
        e.preventDefault();
        var ws = document.getElementById('workspace');
        if (ws && !ws.hasAttribute('hidden')) {
          window.scrollTo({ top: Math.max(0, ws.offsetTop - 70), behavior: 'smooth' });
        }
      } else if (action === 'section') {
        state.section = actionEl.getAttribute('data-key');
        renderAll();
      } else if (action === 'remove-file') {
        removeFile(actionEl.getAttribute('data-id'));
      } else if (action === 'add-files') {
        fileInput.click();
      } else if (action === 'clear-all') {
        clearAll();
      } else if (action === 'download-json') {
        downloadJson();
      } else if (action === 'download-anyway') {
        if (state.result) {
          download(outputFilename(), state.result.outputText);
          toast('Downloaded with outstanding validation errors');
        }
      } else if (action === 'copy-json') {
        copyJson();
      } else if (action === 'download-report-json') {
        downloadReportJson();
      } else if (action === 'download-report-md') {
        downloadReportMd();
      } else if (action === 'reset-edits') {
        resetRowEdits();
        compute(); renderAll();
        toast('Edits cleared');
      } else if (action === 'delete-row') {
        deleteRow(actionEl.getAttribute('data-section'), actionEl);
      } else if (action === 'add-row') {
        addRow(actionEl.getAttribute('data-section'), actionEl.getAttribute('data-table') || null);
      } else if (action === 'restore-rows') {
        restoreRows(actionEl.getAttribute('data-section'));
      } else if (action === 'restore-all') {
        state.deletions = [];
        compute(); renderAll();
        toast('Deleted rows restored');
      } else if (action === 'merge-hsn') {
        mergeHsnGroup(actionEl.getAttribute('data-group'));
      } else if (action === 'toggle-all-checks') {
        var on = actionEl.getAttribute('data-on') === '1';
        state.settings.checks = { hsn: on, documents: on, reconcile: on, duplicates: on };
        compute(); renderAll();
      }
    });

    document.addEventListener('change', function (e) {
      var id = e.target.id;
      if (e.target.hasAttribute('data-dup-keep')) {
        keepDuplicate(e.target);
        return;
      }
      if (id === 'identityGstin') {
        state.options.gstin = e.target.value.trim().toUpperCase();
        compute(); renderAll();
      } else if (id === 'identityFp') {
        state.options.fp = e.target.value.replace(/[^0-9]/g, '').slice(0, 6);
        state.options.periodConfirmed = !!state.options.fp;
        compute(); renderAll();
      } else if (id === 'identityVersion') {
        state.options.version = e.target.value.trim();
        compute(); renderAll();
      } else if (id === 'optStrategy') {
        state.options.strategy = e.target.value === 'first' ? 'first' : 'sum';
        compute(); renderAll();
      } else if (id === 'optStrict') {
        state.options.strict = !!e.target.checked;
        compute(); renderAll();
      } else if (id === 'optIndent') {
        state.options.indent = e.target.value === 'tab' ? 'tab' : (Number(e.target.value) === 2 ? 2 : 4);
        compute(); renderAll();
      } else if (id === 'optTrailingNewline') {
        state.options.trailingNewline = !!e.target.checked;
        compute(); renderAll();
      } else if (id === 'optTurnover') {
        state.settings.turnoverKnown = !!e.target.checked;
        if (!state.settings.turnoverKnown) state.settings.above5Cr = false;
        compute(); renderAll();
      } else if (id === 'optTurnoverValue') {
        var tv = Number(e.target.value);
        state.settings.turnover = isFinite(tv) && tv > 0 ? tv : null;
        compute(); renderAll();
      } else if (id === 'optAbove5Cr') {
        state.settings.above5Cr = !!e.target.checked;
        compute(); renderAll();
      } else if (id === 'optSanitise') {
        state.settings.checks.sanitise = !!e.target.checked;
        compute(); renderAll();
      } else if (id === 'optHsnMerge') {
        state.settings.checks.hsnMerge = !!e.target.checked;
        compute(); renderAll();
      } else if (id === 'optDupDedupe') {
        state.options.duplicatePolicy = e.target.checked ? 'dedupe' : 'sum';
        compute(); renderAll();
      } else if (id === 'optSkipBlank') {
        state.options.skipBlank = !!e.target.checked;
        compute(); renderAll();
      } else if (e.target.getAttribute('data-check')) {
        var ck = e.target.getAttribute('data-check');
        state.settings.checks[ck] = !!e.target.checked;
        compute(); renderAll();
      } else if (e.target.hasAttribute('data-edit')) {
        applyEditInput(e.target);
      }
    });

    document.addEventListener('keydown', function (e) {
      var id = e.target.id;
      var tabsEl = $('#tabs');
      if (tabsEl && tabsEl.contains(e.target) && /^(ArrowRight|ArrowLeft|Home|End)$/.test(e.key)) {
        var tabButtons = Array.prototype.slice.call(tabsEl.querySelectorAll('[role="tab"]'));
        var current = tabButtons.indexOf(e.target);
        if (current !== -1) {
          e.preventDefault();
          var next = e.key === 'ArrowRight' ? (current + 1) % tabButtons.length :
            e.key === 'ArrowLeft' ? (current - 1 + tabButtons.length) % tabButtons.length :
              e.key === 'Home' ? 0 : tabButtons.length - 1;
          state.tab = tabButtons[next].getAttribute('data-tab');
          renderAll();
          var focusEl = document.getElementById('tab-' + state.tab);
          if (focusEl) focusEl.focus();
        }
      }
      if ((id === 'identityGstin' || id === 'identityFp' || id === 'identityVersion') && e.key === 'Enter') {
        e.preventDefault();
        e.target.dispatchEvent(new Event('change', { bubbles: true }));
        e.target.blur();
      }
    });

    var themeToggle = $('#themeToggle');
    if (themeToggle) themeToggle.addEventListener('click', toggleTheme);

    // Header links to How it works / Schema / FAQ pull the user away from the
    // work once a merge is open; create the way back here, toggle it in renderAll.
    var nav = document.querySelector('.header-nav');
    if (nav && !nav.querySelector('[data-action="back-to-work"]')) {
      var back = document.createElement('button');
      back.type = 'button';
      back.className = 'link-btn header-back';
      back.setAttribute('data-action', 'back-to-work');
      back.textContent = 'Back to work';
      nav.insertBefore(back, nav.firstChild);
    }

    var header = $('#siteHeader');
    if (header) {
      var onScroll = function () {
        if (window.scrollY > 8) header.classList.add('is-scrolled');
        else header.classList.remove('is-scrolled');
      };
      window.addEventListener('scroll', onScroll, { passive: true });
      onScroll();
    }
  }

  // ---------------------------------------------------------------------------
  // Start
  // ---------------------------------------------------------------------------

  var footerVersion = document.getElementById('footerVersion');
  if (footerVersion && Core.version) footerVersion.textContent = 'v' + Core.version;

  initTheme();
  bindEvents();
  renderAll();
})();
