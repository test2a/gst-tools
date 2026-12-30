/*
 * GSTR-9 / GSTR-9C HSN summary engine (Table 17 outward, Table 18 inward).
 *
 * The rows are the "HSN Outward" / "HSN Inward" tables of the annual return:
 *
 *   UQC | Quantity | Rate | Taxable value | IGST | CGST | SGST/UTGST | Cess
 *
 * Imported from JSON, CSV, an Excel sheet or a paste out of Excel, then
 * edited here. Every row is checked the way the portal checks it:
 *
 *   - the HSN / SAC code exists in the GSTN master (masters.js),
 *   - a service code (99...) uses UQC NA, a good never does,
 *   - the UQC is one of the 44 accepted codes,
 *   - the code has the number of digits the turnover requires,
 *   - IGST / CGST / SGST / Cess recompute from taxable value and rate, using
 *     the same arithmetic as the merger's HSN rate check (cgst/sgst split,
 *     mixed inter/intra rows, paise tolerance), so the two tools agree to
 *     the paisa,
 *   - one line per code + UQC + rate, as the portal allows.
 *
 * UMD module: the browser (GSTR9HSN) and the Node tests share it.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./gstr1-core.js'), require('./masters.js'), require('./gst-columns.js'));
  } else {
    root.GSTR9HSN = factory(root.GSTR1Core, root.GSTMasters, root.GSTColumns);
  }
})(typeof self !== 'undefined' ? self : this, function (Core, Masters, Columns) {
  'use strict';

  var APP_VERSION = '1.0.0';

  var FIELDS = ['hsn_sc', 'desc', 'uqc', 'qty', 'rt', 'txval', 'iamt', 'camt', 'samt', 'csamt'];
  var NUMERIC = { qty: 'qty', rt: 'rt', txval: 'txval', iamt: 'iamt', camt: 'camt', samt: 'samt', csamt: 'csamt' };
  var LABELS = {
    hsn_sc: 'HSN / SAC', desc: 'Description', uqc: 'UQC', qty: 'Quantity', rt: 'Rate',
    txval: 'Taxable value', iamt: 'IGST', camt: 'CGST', samt: 'SGST / UTGST', csamt: 'Cess'
  };
  var HEAD_TO_FIELD = { hsn: 'hsn_sc', desc: 'desc', uqc: 'uqc', qty: 'qty', rate: 'rt', taxable: 'txval', igst: 'iamt', cgst: 'camt', sgst: 'samt', cess: 'csamt' };

  // Table 17 and Table 18 of GSTR-9 / 9C. The outward table is mandatory when
  // turnover crosses the thresholds; the inward table is optional.
  var TABLES = {
    outward: { key: 'outward', label: 'Outward supplies (Table 17)', short: 'Table 17', help: 'Goods and services supplied during the financial year, HSN-wise.' },
    inward: { key: 'inward', label: 'Inward supplies (Table 18)', short: 'Table 18', help: 'Inward supplies received during the financial year, HSN-wise (optional).' }
  };

  // ---------------------------------------------------------------------------
  // small helpers (kept local: the engine is also loaded standalone in tests)
  // ---------------------------------------------------------------------------

  function round2(n) {
    var v = Number(n);
    if (!isFinite(v)) return 0;
    return Math.round((v + Number.EPSILON) * 100) / 100;
  }

  // A number as an export writes it: "1,00,000.00", "₹18,000", "Rs. 40,340.47",
  // "18%", "(1,000.00)" for a negative (accounting convention), and a leading
  // or trailing minus. A currency word or symbol is stripped wherever it sits,
  // so a prefix does not become part of the number.
  function parseAmount(v) {
    if (v === null || v === undefined) return null;
    if (typeof v === 'number') return isFinite(v) ? v : null;
    var s = String(v).trim();
    if (!s) return null;
    var negative = false;
    // Accounting negatives: "(1,000.00)"
    var paren = /^\((.*)\)$/.exec(s);
    if (paren) { negative = true; s = paren[1]; }
    // A currency word or symbol anywhere, and % / spaces / thousands commas
    s = s.replace(/(rs\.?|inr|₹)/gi, '');
    s = s.replace(/[\s,%]/g, '');
    if (!s || s === '-' || s === '+') return null;
    // A trailing minus ("1,000-") is also negative in some ledgers
    if (/-$/.test(s)) { negative = true; s = s.slice(0, -1); }
    if (!/^[-+]?[0-9]*\.?[0-9]+$/.test(s)) return null;
    var n = Number(s);
    if (!isFinite(n)) return null;
    return negative ? -Math.abs(n) : n;
  }

  function numOr0(v) {
    var n = parseAmount(v);
    return n === null ? 0 : n;
  }

  function isNumLike(v) {
    if (typeof v === 'number') return isFinite(v);
    if (typeof v !== 'string') return false;
    var cleaned = v.replace(/[\u20b9,\s]/g, '').replace(/^-/, '');
    return cleaned !== '' && /^[0-9]*\.?[0-9]+$/.test(cleaned);
  }

  function cleanText(v) {
    return String(v === undefined || v === null ? '' : v).replace(/\s+/g, ' ').trim();
  }

  // The HSN / SAC code as the portal sees it: digits only, spaces removed.
  // A code pasted as a number (84713010) becomes the same string.
  function cleanCode(v) {
    if (v === null || v === undefined) return '';
    // A code written as a number loses nothing: 730792 -> "730792".
    var s = typeof v === 'number'
      ? (Number.isInteger(v) ? String(v) : String(v).replace(/\.0+$/, ''))
      : String(v);
    var trimmed = s.trim();
    // An HSN exported for Excel as a text formula ("=""02044300""" arrives
    // as =\"02044300\"): take the value inside the formula, so a CSV from this
    // tool or another spreadsheet export round-trips back to the code.
    var formula = /^=\s*"([^"]*)"$/.exec(trimmed);
    if (formula) trimmed = formula[1].trim();
    // Exports punctuate the code: "7307.92", "7307 92". Punctuation and spaces
    // are removed, but a letter is NOT dropped: "84AB" is a bad code to be
    // reported, not silently turned into "84", which is a different heading.
    if (/^[0-9\s.\-_/]+$/.test(trimmed)) return restoreLeadingZeros(trimmed.replace(/[^0-9]/g, ''));
    return trimmed.replace(/[\s'’]/g, '');
  }

  // A spreadsheet stores an HSN as a number, so a chapter 01-10 code loses its
  // leading zero: 040120 becomes 40120, 02044300 becomes 2044300, 07104000
  // becomes 7104000. The master holds the zero-padded form, so when a code is
  // not found as written, try padding it with zeros before calling it invalid.
  // A code already in the master, or one that matches no padded form, is
  // returned unchanged.
  function restoreLeadingZeros(code) {
    if (!/^[0-9]+$/.test(code)) return code;
    if (Masters.codeType(code) !== null) return code;
    for (var len = code.length + 1; len <= 8; len++) {
      var padded = code.padStart(len, '0');
      if (Masters.codeType(padded) !== null) return padded;
    }
    return code;
  }

  // Normalise a pasted rate: 18, "18", "18%", "18 %", 0.18 is NOT treated as
  // 18 % — a 0.18 row is 0.18 %, the exception, and is flagged, not guessed.
  function cleanRate(v) {
    if (typeof v === 'number') return isFinite(v) ? v : 0;
    var s = String(v === null || v === undefined ? '' : v).replace(/[\u20b9,%\s]/g, '');
    if (s === '' || s === '-') return 0;
    var n = Number(s);
    return isFinite(n) ? n : 0;
  }

  function normalizeUqc(v) {
    return Masters.normalizeUqc(v);
  }

  function blankRow() {
    return { hsn_sc: '', desc: '', uqc: '', qty: 0, rt: 0, txval: 0, iamt: 0, camt: 0, samt: 0, csamt: 0 };
  }

  function cloneRow(row) {
    return JSON.parse(JSON.stringify(row));
  }

  // ---------------------------------------------------------------------------
  // Identity
  //
  // The portal allows one line per HSN/SAC + UQC + rate inside a table. A
  // second line on the same key is a save-time error, not a difference of
  // opinion, so the row key is what merging, duplicate detection and the
  // "combine" action all use.
  // ---------------------------------------------------------------------------

  function rowKey(row) {
    return [cleanCode(row.hsn_sc), normalizeUqc(row.uqc), round2(cleanRate(row.rt))].join('|');
  }

  function sameKey(a, b) {
    return rowKey(a) === rowKey(b);
  }

  function isServiceCode(code) {
    return /^99/.test(cleanCode(code));
  }

  // ---------------------------------------------------------------------------
  // Row check — the single source of truth for "would the portal accept this"
  // ---------------------------------------------------------------------------

  // Rate recompute. This is deliberately the merger's arithmetic, copied here
  // rather than imported, because it is the documented GSTR-9 rule and the
  // tool has to explain the working per row; keep the two in step with
  // tests/hsn.test.js, which runs both over the same rows.
  function rateCheck(row) {
    var txval = numOr0(row.txval);
    var rate = cleanRate(row.rt);
    var igst = numOr0(row.iamt);
    var cgst = numOr0(row.camt);
    var sgst = numOr0(row.samt);
    var cess = numOr0(row.csamt);
    var out = {
      mode: 'none', severity: 'ok', ok: true,
      taxable: round2(txval), rate: rate,
      igst: round2(igst), cgst: round2(cgst), sgst: round2(sgst), cess: round2(cess),
      expectIgst: 0, expectCgst: 0, expectSgst: 0,
      diffIgst: 0, diffCgst: 0, diffSgst: 0,
      igstTaxable: null, cgstSgstTaxable: null, cgstSgstGap: false, failures: []
    };
    if (!(rate > 0)) {
      if (txval > 0 && igst + cgst + sgst === 0) { out.severity = 'warning'; out.failures.push('Row has a taxable value of ' + out.taxable + ' but a nil rate and no tax.'); }
      if (txval === 0 && igst + cgst + sgst > 0) { out.ok = false; out.severity = 'error'; out.mode = 'invalid'; out.failures.push('Tax charged on a row with no taxable value and no rate.'); }
      return out;
    }
    var hasIgst = igst !== 0;
    var hasCgstSgst = cgst !== 0 || sgst !== 0;
    var tol = 0.5;
    if (hasIgst && !hasCgstSgst) {
      out.mode = 'igst';
      out.expectIgst = round2(txval * rate / 100);
      out.diffIgst = round2(igst - out.expectIgst);
      if (Math.abs(out.diffIgst) > tol) { out.ok = false; out.severity = 'error'; out.failures.push('IGST ' + out.igst + ' does not equal taxable x rate (' + out.expectIgst + ').'); }
      return out;
    }
    if (!hasIgst && hasCgstSgst) {
      out.mode = 'cgst_sgst';
      var half = round2(txval * rate / 200);
      out.expectCgst = half; out.expectSgst = half;
      out.diffCgst = round2(cgst - half); out.diffSgst = round2(sgst - half);
      if (Math.abs(out.diffCgst) > tol || Math.abs(out.diffSgst) > tol) {
        out.ok = false; out.severity = 'error';
        var total = round2(cgst + sgst);
        var want = round2(txval * rate / 100);
        if (Math.abs(round2(total - want)) > tol) out.failures.push('CGST+SGST ' + total + ' does not equal taxable x rate (' + want + ').');
        else out.failures.push('CGST ' + out.cgst + ' and SGST ' + out.sgst + ' are not equal halves of ' + want + '.');
      }
      return out;
    }
    if (hasIgst && hasCgstSgst) {
      out.mode = 'mixed';
      out.igstTaxable = round2(igst / (rate / 100));
      out.cgstSgstTaxable = round2(txval - out.igstTaxable);
      var halfRate = rate / 200;
      out.expectCgst = round2(out.cgstSgstTaxable * halfRate);
      out.expectSgst = round2(out.cgstSgstTaxable * halfRate);
      out.diffCgst = round2(cgst - out.expectCgst);
      out.diffSgst = round2(sgst - out.expectSgst);
      out.expectIgst = round2(txval * rate / 100);
      if (out.igstTaxable > txval + tol) {
        out.ok = false; out.severity = 'error';
        out.failures.push('IGST ' + out.igst + ' implies ' + out.igstTaxable + ' taxable at ' + rate + '%, more than the row taxable ' + out.taxable + '.');
        out.cgstSgstGap = true;
        return out;
      }
      var gapCgst = Math.abs(out.diffCgst);
      var gapSgst = Math.abs(out.diffSgst);
      if (gapCgst > 0.0000001 || gapSgst > 0.0000001) {
        out.cgstSgstGap = true;
        out.severity = gapCgst > tol || gapSgst > tol ? 'error' : 'warning';
        if (out.severity === 'error') out.ok = false;
        out.failures.push('CGST/SGST gap: on the remaining taxable ' + out.cgstSgstTaxable + ' at ' + (rate / 2) + '%, expected CGST ' + out.expectCgst +
          ' and SGST ' + out.expectSgst + ', given ' + out.cgst + ' and ' + out.sgst + '.');
      }
      return out;
    }
    out.mode = 'none';
    out.expectIgst = round2(txval * rate / 100);
    if (out.expectIgst > tol) {
      out.severity = 'warning';
      out.failures.push('No tax on a row of ' + out.taxable + ' at ' + rate + '%.');
    }
    return out;
  }

  // ---------------------------------------------------------------------------
  // Paise-exact auto-fix
  //
  // The portal computes tax to two decimals. A row from a book often drifts
  // from that by a few paise (their invoice rounded each line, we carry the
  // total), or by a deliberate small amount a user chose to round. This
  // rewrites the tax heads of a row to the portal's figure, but only when the
  // change on each head is within `maxAdjust` (default ₹1), so a real error is
  // reported rather than papered over.
  //
  // The taxable value and the rate are never changed: they are facts of the
  // supply. Only the tax heads move.
  // ---------------------------------------------------------------------------
  function expectedHeads(row) {
    var txval = round2(numOr0(row.txval));
    var rate = round2(cleanRate(row.rt));
    var rc = rateCheck(row);
    var out = { igst: 0, cgst: 0, sgst: 0, cess: round2(numOr0(row.csamt)), mode: rc.mode };
    if (!(rate > 0)) return out;
    if (rc.mode === 'mixed') {
      out.igst = rc.expectIgst;
      out.cgst = rc.expectCgst;
      out.sgst = rc.expectSgst;
      return out;
    }
    if (rc.mode === 'igst') {
      out.igst = round2(txval * rate / 100);
      return out;
    }
    // cgst_sgst and 'none' (a rated row) both split the tax in half.
    var half = round2(txval * rate / 200);
    out.cgst = half;
    out.sgst = half;
    if (rc.mode === 'none' && txval > 0 && rate > 0 && Math.abs(txval * rate / 100) > 0.01) {
      // No tax at all on a rated row: treat as intra by default
      out.igst = 0;
    }
    return out;
  }

  // Does fixing this row need a change beyond maxAdjust on any head?
  function fixWouldExceed(row, maxAdjust) {
    var want = expectedHeads(row);
    var limit = Math.abs(Number(maxAdjust) || 0);
    var diffs = [
      Math.abs(want.igst - round2(numOr0(row.iamt))),
      Math.abs(want.cgst - round2(numOr0(row.camt))),
      Math.abs(want.sgst - round2(numOr0(row.samt)))
    ];
    return diffs.some(function (d) { return d > limit + 1e-9; });
  }

  // Rewrite a row's heads to the portal's figure. `maxAdjust` caps the change
  // per head; a head beyond the cap is left as it was so the row is still
  // reported. Returns the new row plus what moved.
  function fixRow(row, maxAdjust) {
    var limit = Math.abs(Number(maxAdjust) || 0);
    var want = expectedHeads(row);
    var next = cloneRow(row);
    var moves = [];
    function set(field, target) {
      var was = round2(numOr0(next[field]));
      var delta = round2(target - was);
      if (Math.abs(delta) < 0.005) return;
      if (Math.abs(delta) > limit + 1e-9) { moves.push({ field: field, was: was, want: target, skipped: true, delta: delta }); return; }
      next[field] = round2(target);
      moves.push({ field: field, was: was, now: round2(target), delta: delta });
    }
    // Only move a head the row uses; never introduce a head the row never had
    // (a B2B row with only CGST/SGST must not gain IGST).
    var rc = rateCheck(row);
    if (rc.mode === 'igst' || rc.mode === 'mixed') set('iamt', want.igst);
    if (rc.mode === 'cgst_sgst' || rc.mode === 'mixed') { set('camt', want.cgst); set('samt', want.sgst); }
    if (rc.mode === 'none' && (numOr0(row.camt) || numOr0(row.samt) || numOr0(row.iamt))) {
      if (numOr0(row.iamt) && !numOr0(row.camt) && !numOr0(row.samt)) set('iamt', want.igst);
      else { set('camt', want.cgst); set('samt', want.sgst); }
    }
    return { row: next, moves: moves, changed: moves.some(function (m) { return !m.skipped; }) };
  }

  // Fix a whole table. Rows that cannot be fixed within the cap are reported
  // with what they needed, so the user can raise the cap or correct the data.
  function autoFix(rows, maxAdjust) {
    var out = [];
    var fixed = 0;
    var skipped = [];
    var totalMoved = 0;
    var details = [];
    rows.forEach(function (row) {
      var r = fixRow(row, maxAdjust);
      out.push(r.row);
      if (r.changed) {
        fixed += 1;
        r.moves.forEach(function (m) { if (!m.skipped) totalMoved = round2(totalMoved + Math.abs(m.delta)); });
        details.push({ id: row.id, hsn_sc: row.hsn_sc, uqc: row.uqc, rt: row.rt, moves: r.moves.filter(function (m) { return !m.skipped; }) });
      } else if (r.moves.length) {
        skipped.push({ id: row.id, hsn_sc: row.hsn_sc, hsn: row.hsn_sc, moves: r.moves.filter(function (m) { return m.skipped; }) });
      }
    });
    return { rows: out, fixed: fixed, skipped: skipped, totalMoved: round2(totalMoved), details: details };
  }

  // ---------------------------------------------------------------------------
  // Infer a missing rate from the tax
  //
  // Some exports (the inward HSN sheet especially) carry the tax but leave the
  // rate column at 0 or blank. The tax itself says what the rate was:
  //
  //     implied = (IGST + CGST + SGST) / taxable × 100
  //
  // Only the rates that exist in GST law are accepted. An implied 17% or 19.2%
  // is 18% with a rounding slip, so the rate is snapped to the nearest valid
  // slab and the tax heads are then rewritten at that slab:
  //
  //   IGST only      IGST = taxable × rate/100
  //   CGST/SGST only CGST = SGST = taxable × rate/200
  //   both           the inter-state / intra-state split is kept (from the
  //                  implied rate), then each part is re-costed at the slab
  //
  // A row already carrying a rate is never touched, nor a row with no tax
  // (nil / exempt). A row whose implied rate is nowhere near a slab (say
  // 60% from a mistyped tax) is left alone and reported, rather than forced
  // into a rate the data does not support.
  // ---------------------------------------------------------------------------
  // The GST slabs in force (checked Dec 2026; after the 1 Feb 2026 change):
  //   0.25  rough diamonds / unset precious stones
  //   1.5   cut and polished diamonds
  //   3     gold, silver, jewellery, coins
  //   5     merit rate
  //   6     bricks / roofing tiles without ITC (special scheme)
  //   12    bricks / roofing tiles with ITC (Notif. 14/2025-CT(R))
  //   18    standard rate
  //   28    legacy slab, kept for older supplies (e.g. tobacco before 1 Feb 2026)
  //   40    demerit rate (pan masala, tobacco, large cars, sugary drinks…)
  // 28% was omitted for new supplies from 1 Feb 2026 (tobacco moved to 40%,
  // biris to 18%) but is kept in the list because a return can cover earlier
  // periods. 0.1%, 1% and 7.5% are not GST rates. A nil/exempt row is 0 and
  // has no tax, so it never needs inferring.
  var VALID_GST_RATES = [0.25, 1.5, 3, 5, 6, 12, 18, 28, 40];

  function impliedRate(row) {
    var txval = numOr0(row.txval);
    var tax = numOr0(row.iamt) + numOr0(row.camt) + numOr0(row.samt);
    if (!(txval > 0) || !(tax > 0)) return null;
    return tax / txval * 100;
  }

  function nearestValidRate(rate) {
    var best = null;
    var bestDiff = Infinity;
    VALID_GST_RATES.forEach(function (r) {
      var d = Math.abs(r - rate);
      if (d < bestDiff - 1e-9) { bestDiff = d; best = r; }
    });
    return best;
  }

  // Snap an implied rate to a valid slab. Returns null when the implied rate is
  // too far from any slab to be a rounding slip (20% of the slab, or 2 points,
  // whichever is larger — 17 -> 18 and 19.2 -> 18 pass; 60 -> 40 does not).
  function snapRate(implied) {
    if (!(implied > 0)) return null;
    var best = nearestValidRate(implied);
    if (best === null) return null;
    var tolerance = Math.max(2, best * 0.2);
    return Math.abs(implied - best) <= tolerance + 1e-9 ? best : null;
  }

  // Infer and set the rate on rows that have tax but no rate. Returns the new
  // rows plus what happened per row.
  function inferRates(rows) {
    var out = [];
    var fixed = 0;
    var snapped = 0;
    var skipped = [];
    var details = [];
    (rows || []).forEach(function (row) {
      var next = cloneRow(row);
      var rate = cleanRate(next.rt);
      var tax = numOr0(next.iamt) + numOr0(next.camt) + numOr0(next.samt);
      // Only a missing rate with tax present is a candidate.
      if (rate > 0 || !(tax > 0)) { out.push(next); return; }
      var implied = impliedRate(next);
      if (implied === null) {
        skipped.push({ id: row.id, hsn_sc: row.hsn_sc, reason: 'no taxable value to divide by' });
        out.push(next); return;
      }
      var target = snapRate(implied);
      if (target === null) {
        skipped.push({ id: row.id, hsn_sc: row.hsn_sc, implied: round2(implied), reason: 'implied ' + round2(implied) + '% is not near a valid GST rate' });
        out.push(next); return;
      }
      var txval = round2(numOr0(next.txval));
      var igst = numOr0(next.iamt);
      var cg = numOr0(next.camt);
      var sg = numOr0(next.samt);
      var hasIgst = igst !== 0;
      var hasCg = cg !== 0 || sg !== 0;
      var before = { rt: rate, iamt: round2(igst), camt: round2(cg), samt: round2(sg) };

      next.rt = target;
      if (hasIgst && !hasCg) {
        next.iamt = round2(txval * target / 100);
        next.camt = 0; next.samt = 0;
      } else if (!hasIgst && hasCg) {
        next.camt = round2(txval * target / 200);
        next.samt = round2(txval * target / 200);
        next.iamt = 0;
      } else {
        // Mixed: keep the split of taxable between inter-state and intra-state
        // as the original tax implied, then re-cost each part at the slab.
        var interTaxable = igst / (implied / 100);
        if (!(interTaxable >= 0)) interTaxable = 0;
        if (interTaxable > txval) interTaxable = txval;
        var intraTaxable = txval - interTaxable;
        next.iamt = round2(interTaxable * target / 100);
        next.camt = round2(intraTaxable * target / 200);
        next.samt = round2(intraTaxable * target / 200);
      }
      fixed += 1;
      if (Math.abs(implied - target) > 0.05) snapped += 1;
      details.push({
        id: row.id, hsn_sc: row.hsn_sc, uqc: row.uqc,
        implied: round2(implied), rate: target, was: before,
        now: { rt: target, iamt: next.iamt, camt: next.camt, samt: next.samt }
      });
      out.push(next);
    });
    return { rows: out, fixed: fixed, snapped: snapped, skipped: skipped, details: details };
  }

  // ---------------------------------------------------------------------------
  // Description length
  //
  // The portal's HSN summary holds a short description; a longer one is cut
  // to 30 characters. The check flags a longer description, and the one-click
  // action trims the tail to fit. Only the description is touched.
  // ---------------------------------------------------------------------------
  var DESC_MAX = 30;

  function truncateDescriptions(rows, maxLength) {
    var max = Math.max(0, Math.round(Number(maxLength) || DESC_MAX));
    var changed = 0;
    var detail = [];
    var out = (rows || []).map(function (row) {
      var next = cloneRow(row);
      var was = cleanText(next.desc);
      if (was.length > max) {
        // Cut to the limit and drop a space left at the cut, so the stored
        // description does not end in a gap.
        var now = was.slice(0, max).replace(/\s+$/, '');
        next.desc = now;
        changed += 1;
        detail.push({ id: row.id, hsn_sc: row.hsn_sc, was: was, now: now });
      }
      return next;
    });
    return { rows: out, changed: changed, detail: detail };
  }

  // Turn negative amounts positive. Credit notes and returns legitimately
  // carry negative rows, so this is a user choice, never automatic; the count
  // and the amount moved are reported so the change can be seen and undone.
  // Only the quantity and the money heads are flipped — the code, rate and
  // unit identify the bucket and must not change.
  // ---------------------------------------------------------------------------
  // Filter buckets
  //
  // The grid filter asks a different question from the checks: "show me the
  // rows that are blank", "show me the ones whose code is too short", "show
  // me the ones whose tax does not follow the rate". Each row can be in more
  // than one bucket. These are derived from the same checkRow findings so a
  // filter can never disagree with the red marks in the grid.
  // ---------------------------------------------------------------------------
  var FILTERS = {
    all: { label: 'All rows', test: function () { return true; } },
    blankHsn: {
      label: 'Blank HSN',
      test: function (row) { return !cleanCode(row.hsn_sc); }
    },
    shortHsn: {
      label: 'HSN too short',
      test: function (row, ctx) {
        var code = cleanCode(row.hsn_sc);
        if (!code || !ctx.requiredLength) return false;
        return code.length < ctx.requiredLength;
      }
    },
    unknownHsn: {
      label: 'Wrong HSN (not in master)',
      test: function (row) {
        var code = cleanCode(row.hsn_sc);
        return !!code && /^[0-9]+$/.test(code) && Masters.codeType(code) === null;
      }
    },
    rateDiff: {
      label: 'Rate difference',
      test: function (row) {
        var rc = rateCheck(row);
        if (rc.severity === 'ok') return false;
        // A nil-rated row (0% with no tax) is a valid exempt supply, not a
        // rate difference: keep it out of this bucket.
        var tax = numOr0(row.iamt) + numOr0(row.camt) + numOr0(row.samt);
        if (rc.severity === 'warning' && !(cleanRate(row.rt) > 0) && tax === 0) return false;
        return true;
      }
    },
    zeroRate: {
      label: '0 rate with tax',
      test: function (row) {
        var rate = cleanRate(row.rt);
        var tax = numOr0(row.iamt) + numOr0(row.camt) + numOr0(row.samt);
        return !(rate > 0) && tax > 0;
      }
    },
    longDesc: {
      label: 'Description > ' + DESC_MAX,
      test: function (row) { return cleanText(row.desc).length > DESC_MAX; }
    },
    duplicate: {
      label: 'Repeated key',
      test: function (row, ctx) { return !!(ctx.duplicateIds && ctx.duplicateIds[row.id]); }
    },
    blankUqc: {
      label: 'Blank / invalid UQC',
      test: function (row) {
        var u = normalizeUqc(row.uqc);
        return !u || !Masters.uqcValid(u) || (isServiceCode(row.hsn_sc) && u !== 'NA') || (!isServiceCode(row.hsn_sc) && u === 'NA');
      }
    },
    errors: {
      label: 'Errors only',
      test: function (row, ctx) { var r = ctx.byId && ctx.byId[row.id]; return !!(r && r.severity === 'error'); }
    },
    problems: {
      label: 'Errors + warnings',
      test: function (row, ctx) { var r = ctx.byId && ctx.byId[row.id]; return !!(r && r.severity !== 'ok'); }
    }
  };

  // Apply a filter to rows. `filter` is a FILTERS key ('all' for everything).
  // Returns the visible rows; the caller keeps the master list.
  function filterRows(rows, filter, options) {
    options = options || {};
    var ctx = { requiredLength: options.requiredLength || 0, duplicateIds: {}, byId: options.byId || null };
    if (options.duplicateIds) options.duplicateIds.forEach(function (id) { ctx.duplicateIds[id] = true; });
    var test = (FILTERS[filter] || FILTERS.all).test;
    return rows.filter(function (row) { return test(row, ctx); });
  }

  // Count per filter, for the chips. Cheap enough to run on every render at
  // the sizes this tool handles (a few thousand rows).
  function filterCounts(rows, options) {
    var out = {};
    Object.keys(FILTERS).forEach(function (k) { out[k] = filterRows(rows, k, options).length; });
    return out;
  }

  // ---------------------------------------------------------------------------
  // Nearest valid HSN / SAC
  //
  // A short code (4 digits where 6 are needed) or a code the master has never
  // had is not repaired by guessing: 8471 has eight 6-digit children and the
  // right one depends on the goods. What the tool can do is offer the codes
  // that DO exist around it, so the user picks instead of typing blind:
  //
  //   extend  a valid longer code under this one   8471 -> 847130, 847141…
  //   parent  a valid shorter heading above it     84713010 -> 847130
  //   sibling the next / previous valid code       12345678 -> nearby codes
  //
  // Only codes the master holds are returned, so anything chosen here is a
  // code the portal accepts.
  // ---------------------------------------------------------------------------
  function repairOptions(code, requiredLength, limit) {
    var c = cleanCode(code);
    limit = limit || 8;
    var out = { extend: [], parent: [], sibling: [] };
    if (!/^[0-9]{2,8}$/.test(c)) return out;

    // Longer codes under this one, preferring the required length.
    var wanted = requiredLength || 0;
    var under = Masters.codesUnder(c);
    var exact = under.filter(function (x) { return x.length === wanted; });
    out.extend = (exact.length ? exact : under).slice(0, limit);

    // A parent that the master holds (truncate until it finds one). Only a
    // heading (4 digits or more) is offered: a 2-digit chapter such as "12"
    // is too coarse to stand in for a wrong 6-digit code.
    for (var len = c.length - 2; len >= 4; len -= 2) {
      var parent = c.slice(0, len);
      if (Masters.codeType(parent) !== null) { out.parent.push(parent); break; }
    }

    // Siblings: the valid codes under the same 4-digit heading, same length
    // first. Offered whenever there is no longer code under this one — a
    // mistyped 6-digit service code (996591) has no children, but 996511,
    // 996512… are valid codes under 9965.
    if (out.extend.length === 0) {
      var head = c.slice(0, 4);
      var all = Masters.codesUnder(head);
      var sameLen = all.filter(function (x) { return x.length === c.length && x !== c; });
      var pool = sameLen.length ? sameLen : all.filter(function (x) { return x !== c; });
      out.sibling = pool.slice(0, limit);
    }
    return out;
  }

  // The first valid code offered for a wrong or short HSN, in the same order
  // as the repair chips: longer codes under it, then siblings under the same
  // heading, then the parent heading. Null when the master has nothing near.
  function firstRepair(code, requiredLength) {
    var opts = repairOptions(code, requiredLength, 6);
    if (opts.extend.length) return opts.extend[0];
    if (opts.sibling.length) return opts.sibling[0];
    if (opts.parent.length) return opts.parent[0];
    return null;
  }

  // One-click auto repair: every row flagged for a wrong or short HSN takes
  // the first valid option the master offers, without asking. Rows with no
  // candidate (or a valid code) are left alone and reported.
  function autoRepairHsn(rows, options) {
    options = options || {};
    var requiredLength = options.requiredLength || 0;
    var out = [];
    var fixed = 0;
    var detail = [];
    var skipped = [];
    (rows || []).forEach(function (row) {
      var check = checkRow(row, { requiredLength: requiredLength });
      var wrong = check.issues.some(function (i) {
        return i.code === 'hsn-short' || i.code === 'hsn-unknown' || i.code === 'hsn-length';
      });
      if (!wrong) { out.push(row); return; }
      var pick = firstRepair(row.hsn_sc, requiredLength);
      if (!pick) { skipped.push({ id: row.id, hsn_sc: row.hsn_sc }); out.push(row); return; }
      var next = cloneRow(row);
      next.hsn_sc = pick;
      out.push(next);
      fixed += 1;
      detail.push({ id: row.id, was: row.hsn_sc, now: pick });
    });
    return { rows: out, fixed: fixed, skipped: skipped, detail: detail };
  }

  function pad2(n) { return String(n).padStart(2, '0'); }

  var FLIP_FIELDS = ['qty', 'txval', 'iamt', 'camt', 'samt', 'csamt'];
  function flipNegatives(rows) {
    var flipped = 0;
    var detail = [];
    var out = rows.map(function (row) {
      var next = cloneRow(row);
      var touched = [];
      FLIP_FIELDS.forEach(function (f) {
        var v = numOr0(next[f]);
        if (v < 0) { next[f] = round2(Math.abs(v)); touched.push(f); }
      });
      if (touched.length) {
        flipped += 1;
        detail.push({ id: row.id, hsn_sc: row.hsn_sc, fields: touched });
      }
      return next;
    });
    return { rows: out, flipped: flipped, detail: detail };
  }

  // Round the quantity and the money heads of every row to a fixed number of
  // decimals (default two, the paisa the portal stores). The rate, the code,
  // the unit and the description identify the supply and are never touched:
  // rounding a rate would change the tax the row claims to be. The rounding is
  // half-up on the decimal digit, not toFixed (which reads the binary value and
  // turns 1.005 into 1.00); the epsilon lifts a value that sits a hair under
  // the half so it rounds the way it was written.
  var ROUND_FIELDS = ['qty', 'txval', 'iamt', 'camt', 'samt', 'csamt'];
  var ROUND_TOL = 1e-9;

  function roundTo(v, places) {
    var factor = Math.pow(10, places);
    return Math.round((v + Number.EPSILON) * factor) / factor;
  }

  // How many decimals a value carries as written: 2 for 90.005, 17 for
  // 0.1 + 0.2 (0.30000000000000004). A value at or under `places` is already
  // at precision and is never a change, which is what makes a second pass a
  // no-op. An enormous number written in exponent form is treated as long.
  function decimalsOf(v) {
    var s = String(v);
    var e = s.indexOf('e');
    var exp = 0;
    if (e !== -1) { exp = Number(s.slice(e + 1)) || 0; s = s.slice(0, e); }
    var dot = s.indexOf('.');
    var frac = dot === -1 ? 0 : s.length - dot - 1;
    return Math.max(0, frac - exp);
  }

  function roundOff(rows, places) {
    var dp = Math.round(Number(places));
    if (!isFinite(dp)) dp = 2;
    dp = Math.max(0, Math.min(4, dp));
    var changed = 0;
    var detail = [];
    var out = (rows || []).map(function (row) {
      var next = cloneRow(row);
      var moved = [];
      ROUND_FIELDS.forEach(function (f) {
        var v = next[f];
        // A blank or a non-finite value is not a number to round; leave it as
        // the user typed it so the check still reports it.
        if (typeof v !== 'number' || !isFinite(v)) return;
        // Does this value differ from itself written at `dp` decimals? That is
        // the only question. A float artefact (0.1 + 0.2 = 0.30000000000000004)
        // and a real long tail (336847.9199999999) both differ textually, and
        // both should become the 2-dp figure; comparing the *rounded* value
        // back to the input with a fixed 1e-9 tolerance got the second case
        // wrong, because 1e-10 of difference on a 3-lakh value is a real
        // half-paisa move, not noise.
        var now = roundTo(v, dp);
        if (now === v) return;                     // already exact at this precision
        next[f] = now;
        moved.push({ field: f, was: v, now: now });
      });
      if (moved.length) {
        changed += 1;
        detail.push({ id: row.id, hsn_sc: row.hsn_sc, fields: moved });
      }
      return next;
    });
    return { rows: out, changed: changed, detail: detail };
  }

  // A row's findings, each with a severity, a field to highlight and a
  // sentence the user can act on.
  function checkRow(row, options) {    options = options || {};
    var required = options.requiredLength; // 0 | 4 | 6, from the turnover
    var issues = [];
    function add(field, code, severity, message) {
      issues.push({ field: field, code: code, severity: severity, message: message });
    }

    var code = cleanCode(row.hsn_sc);
    var uqc = normalizeUqc(row.uqc);
    var service = isServiceCode(code);

    // 1. HSN / SAC code
    if (!code) {
      add('hsn_sc', 'hsn-missing', 'error', 'HSN / SAC code is required.');
    } else if (!/^[0-9]+$/.test(code)) {
      add('hsn_sc', 'hsn-nonnumeric', 'error', 'HSN / SAC "' + code + '" is not numeric.');
    } else {
      if (required && code.length < required) {
        add('hsn_sc', 'hsn-short', 'error', 'Code has ' + code.length + ' digits; a turnover above ' + (required === 6 ? '₹5 crore requires 6' : '₹1.5 crore requires 4') + '.');
      }
      var type = Masters.codeType(code);
      if (type === null) {
        var under = Masters.codesUnder(code);
        add('hsn_sc', 'hsn-unknown', 'error', 'Not in the HSN / SAC master.' +
          (under.length ? ' Longer codes under it: ' + under.slice(0, 6).join(', ') + (under.length > 6 ? '…' : '') + '.' : ''));
      } else if (required && type === 'goods' && code.length < required && code.length >= 2) {
        // Only when the short-code message above did not already fire: the
        // code is known but written shorter than the turnover allows.
        var already = issues.some(function (i) { return i.code === 'hsn-short'; });
        if (!already) add('hsn_sc', 'hsn-length', 'error', 'A goods code must have at least ' + required + ' digits.');
      }
    }

    // 2. UQC
    if (!uqc) {
      add('uqc', 'uqc-missing', 'error', service ? 'UQC is required (use NA for a service).' : 'UQC is required.');
    } else if (!Masters.uqcValid(uqc)) {
      add('uqc', 'uqc-invalid', 'error', '"' + rawUqc(row.uqc) + '" is not a valid UQC.');
    } else if (service && uqc !== 'NA') {
      add('uqc', 'uqc-service', 'error', 'A service code (99…) must use UQC NA, not ' + uqc + '.');
    } else if (!service && uqc === 'NA') {
      add('uqc', 'uqc-goods', 'error', 'A goods code cannot use UQC NA.');
    }

    // 3. Quantity: a service carries none
    var qty = numOr0(row.qty);
    var qtyGiven = row.qty !== undefined && row.qty !== null && String(row.qty).trim() !== '';
    if (service && qtyGiven && qty !== 0) {
      add('qty', 'qty-service', 'warning', 'A service row should carry no quantity.');
    }

    // 3b. Description length: the portal holds a 30-character description.
    var descText = cleanText(row.desc);
    if (descText.length > DESC_MAX) {
      add('desc', 'desc-long', 'warning', 'Description is ' + descText.length + ' characters; the limit is ' + DESC_MAX + '. Use "Truncate descriptions to ' + DESC_MAX + '".');
    }

    // 4. Rate and tax
    var rc = rateCheck(row);
    var taxHere = numOr0(row.iamt) + numOr0(row.camt) + numOr0(row.samt);
    var nilRated = !(cleanRate(row.rt) > 0) && taxHere === 0;
    if (rc.severity === 'error') {
      add(rc.mode === 'mixed' ? 'camt' : (rc.mode === 'igst' ? 'iamt' : 'camt'), 'rate', 'error', rc.failures.join(' '));
    } else if (nilRated) {
      // A 0% row with a taxable value and no tax is a nil-rated / exempt
      // supply — a legitimate GST row, not a rate difference. rateCheck still
      // reports it (it is shared with the GSTR-1 merger and cannot tell a
      // nil-rated supply from a missing rate); the GSTR-9 check treats it as
      // valid here so it does not sit in "Rate difference" or "Errors + warnings".
    } else if (rc.severity === 'warning') {
      add('rt', 'rate-warning', 'warning', rc.failures.join(' '));
    } else if (!(cleanRate(row.rt) > 0)) {
      // A 0 rate with tax on it: the rate was left out, not nil-rated. The
      // implied rate can be worked out from the tax (Infer 0 rates from tax).
      if (numOr0(row.txval) > 0 && taxHere > 0) {
        add('rt', 'rate-zero-tax', 'warning', 'Rate is 0 but tax is present (implied ' + round2(taxHere / numOr0(row.txval) * 100) + '%). Use "Infer 0 rates from tax".');
      }
    }

    // 5. Negative amounts that are not all-negative (a sign error in a total)
    var heads = [numOr0(row.txval), numOr0(row.iamt), numOr0(row.camt), numOr0(row.samt), numOr0(row.csamt)];
    if (isNumLike(row.txval) && numOr0(row.txval) < 0 && heads.some(function (v) { return v > 0; })) {
      add('txval', 'mixed-sign', 'warning', 'Taxable value is negative while a tax head is positive.');
    }

    var errors = issues.filter(function (i) { return i.severity === 'error'; }).length;
    var warnings = issues.filter(function (i) { return i.severity === 'warning'; }).length;
    return {
      issues: issues,
      errors: errors,
      warnings: warnings,
      severity: errors ? 'error' : warnings ? 'warning' : 'ok',
      rate: rc,
      service: service
    };
  }

  function rawUqc(v) {
    return String(v === undefined || v === null ? '' : v).trim() || '(blank)';
  }

  // ---------------------------------------------------------------------------
  // Import
  //
  // One entry point for every source: a JSON array of HSN rows, a JSON export
  // shaped like GSTR-9 ({ hsn_outward: [...] }, { hsn: {...} }, the 9C JSON),
  // a CSV / TSV text, or the rows of an Excel sheet. The header row is mapped
  // through the shared alias table, so "Taxable Value (₹)" and "txval" land on
  // the same column; an unmapped head is reported, never guessed.
  // ---------------------------------------------------------------------------

  // Normalise the HSN rows of a GSTR-9 / GSTR-9C JSON document into our rows.
  function rowsFromDocument(doc) {
    var out = [];
    function push(arr) {
      (Array.isArray(arr) ? arr : []).forEach(function (r) {
        if (r && typeof r === 'object') out.push(normalizeRow(r));
      });
    }
    // The offline utility and the portal API use several shapes:
    //   { hsn_outward: [...] }                         (GSTR-9 offline JSON)
    //   { hsn: { data: [...] } }  /  { hsn: [...] }    (GSTR-9 / 9C variants)
    //   { hsn_inward: [...] }
    //   [ ... ]                                         (a bare array)
    if (Array.isArray(doc)) push(doc);
    else if (doc && typeof doc === 'object') {
      ['hsn_outward', 'hsn_inward', 'hsn', 'hsns', 'hsn_sac', 'data', 'rows'].forEach(function (k) {
        if (!doc[k]) return;
        if (Array.isArray(doc[k])) push(doc[k]);
        else if (doc[k] && typeof doc[k] === 'object') {
          ['data', 'hsn_outward', 'hsn_inward', 'hsn_b2b', 'hsn_b2c', 'inv', 'rows'].forEach(function (k2) {
            if (Array.isArray(doc[k][k2])) push(doc[k][k2]);
          });
        }
      });
    }
    return out;
  }

  // Normalise one object row: accepts both the GSTR-9 keys (hsn_sc, rt, txval,
  // iamt…) and a spreadsheet export that used their own names (HSN, GST Rate,
  // Taxable Value…), because the object keys go through the alias table too.
  function normalizeRow(obj) {
    var row = blankRow();
    Object.keys(obj || {}).forEach(function (k) {
      var field = HEAD_TO_FIELD[Columns.canonical(k)] || (FIELDS.indexOf(k) !== -1 ? k : null);
      if (!field) return;
      var v = obj[k];
      if (field === 'hsn_sc') row.hsn_sc = cleanCode(v);
      else if (field === 'desc') row.desc = cleanText(v);
      else if (field === 'uqc') row.uqc = normalizeUqc(v);
      else if (field === 'qty') row.qty = typeof v === 'number' ? v : numOr0(v);
      else if (field === 'rt') row.rt = cleanRate(v);
      else row[field] = typeof v === 'number' ? v : numOr0(v);
    });
    return row;
  }

  var TAX_FIELDS = { igst: 1, cgst: 1, sgst: 1, cess: 1 };

  // The two header vocabularies name the same fields differently: the alias
  // table (gst-columns) says "taxable"/"cgst", the band reader says the row's
  // own key "txval"/"camt". Fold one onto the other at the point of reading.
  var FIELD_ALIAS = {
    txval: 'taxable', rt: 'rate', iamt: 'igst', camt: 'cgst', samt: 'sgst', csamt: 'cess',
    hsn_sc: 'hsn'
  };

  // Field for the merged heading an export prints above its table. "Central
  // Tax" holds CGST, "State/UT Tax" SGST/UTGST, "Integrated Tax" IGST. Declared
  // before findHeaderRow, which reads it at call time.
  var BAND_FIELD = {};
  [
    { field: 'hsn', words: ['HSN', 'HSN SAC', 'SAC', 'HSN/SAC', 'HSN CODE', 'SAC CODE'] },
    { field: 'desc', words: ['DESCRIPTION', 'PARTICULARS', 'DETAILS', 'ITEM', 'PRODUCT'] },
    { field: 'uqc', words: ['UQC', 'UOM', 'UNIT', 'QUANTITY UNIT'] },
    { field: 'qty', words: ['QUANTITY', 'QTY'] },
    { field: 'rt', words: ['RATE', 'RATE OF TAX', 'TAX RATE'] },
    { field: 'txval', words: ['TAXABLE', 'TAXABLE VALUE', 'TXVAL'] },
    { field: 'iamt', words: ['IGST', 'INTEGRATED TAX', 'INTEGRATED'] },
    { field: 'camt', words: ['CGST', 'CENTRAL TAX', 'CENTRAL'] },
    { field: 'samt', words: ['SGST', 'STATE TAX', 'STATE/UT TAX', 'UTGST'] },
    { field: 'csamt', words: ['CESS', 'COMPENSATION CESS'] }
  ].forEach(function (b) { b.words.forEach(function (w) { BAND_FIELD[w] = b.field; }); });

  // A cell that names no field but is plainly a quantity of money or count
  // ("Amount", "Amt", "Value", "–", a blank merged cell).
  function genericCell(h) {
    var n = Columns.normHeader(h);
    if (!n) return true;
    return /^(AMOUNT|AMT|VALUE|TOTAL|TAX|AUS|RATE|VALUE RS|AMOUNT RS|RS)$/.test(n) || Columns.alignKey(h) === '';
  }

  // A sheet with no "Taxable Value" but a lone "Amount" column: take it as the
  // taxable value only when there is a rate column and no other taxable-shaped
  // column to prefer. It is otherwise ambiguous (the invoice total looks the
  // same), and importing turnover as tax would be worse than importing nothing.
  function resolveBareAmount(columns, headerRow, subRow) {
    if (columns.indexOf('taxable') !== -1) return columns;
    var hasRate = columns.indexOf('rate') !== -1;
    if (!hasRate) return columns;
    var amountCols = [];
    (headerRow || []).forEach(function (h, c) {
      var n = Columns.normHeader(h);
      if (columns[c]) return;
      if (/^(AMOUNT|AMT|TOTAL AMOUNT|NET AMOUNT|NET|VALUE RS|AMOUNT RS)$/.test(n) || (n === 'VALUE' && columns[c] !== 'taxable')) amountCols.push(c);
    });
    if (amountCols.length === 1) columns = columns.slice(), columns[amountCols[0]] = 'taxable';
    return columns;
  }

  // Does a column name look like one of the fields this tool reads? Used to
  // tell a harmless extra column ("Sr No", "Remarks") from a misspelled or
  // unrecognised one ("Taxable Aus", "State Tax Amt") that may be dropping
  // real data.
  var FIELD_WORDS = ['HSN', 'SAC', 'DESC', 'DESCRIPTION', 'PARTICULARS', 'UQC', 'UOM', 'UNIT',
    'QTY', 'QUANTITY', 'RATE', 'RT', 'TAXABLE', 'TXVAL', 'VALUE', 'AMOUNT', 'IGST', 'CGST',
    'SGST', 'UTGST', 'CESS', 'TAX', 'NET'];
  function looksLikeOurField(h) {
    var n = Columns.normHeader(h);
    if (!n) return false;
    var words = n.split(' ');
    return words.some(function (w) {
      return FIELD_WORDS.some(function (f) { return w === f || (f.length > 3 && w.indexOf(f) === 0); });
    });
  }

  function findHeaderRow(rows) {
    for (var i = 0; i < Math.min(rows.length, 25); i++) {
      var mapped = (rows[i] || []).map(function (h) { return Columns.canonical(h); });
      var known = mapped.filter(function (f) { return f; });
      var next = rows[i + 1] || [];
      var nextKnown = next.map(function (h) { return Columns.canonical(h); }).filter(Boolean);

      // A merged band row carries no HSN of its own (the HSN is in the row
      // beneath), so the row is a candidate when EITHER it, or the row below
      // it, names the HSN column.
      var thisIsBand = known.length >= 2 && nextKnown.indexOf('hsn') !== -1;
      var selfHeader = known.indexOf('hsn') !== -1 && known.length >= 2;
      if (!thisIsBand && !selfHeader) continue;

      // Two-row header? The row below must be a real column-name row (it
      // names at least two fields, including the HSN), and at least one tax
      // heading in this row must have a generic cell ("Amount", "Rate", "–")
      // beneath it. That combination is a merged band over the real names;
      // a normal single header's next row is data and has neither.
      var genericUnderBand = next.some(function (h, c) {
        return genericCell(h) && !!BAND_FIELD[Columns.normHeader(rows[i][c])];
      });
      if (thisIsBand && nextKnown.length >= 2 && genericUnderBand) {
        // A merged-band header (two rows) is read, but the mapping is not yet
        // complete for every ERP variant. Only trust it when every tax column
        // resolved; otherwise fall back to the single-row read, which at worst
        // reports the tax heads as unmapped instead of importing zeros.
        var banded = bandMapped(rows[i], rows[i + 1]);
        var taxCols = banded.filter(function (f) { return TAX_FIELDS[f]; }).length;
        var genericTax = next.filter(function (h) { return genericCell(h); }).length;
        if (taxCols >= 1 && taxCols >= genericTax - 1) {
          return { index: i, mapped: banded, twoRow: true };
        }
      }
      if (selfHeader) return { index: i, mapped: mapped, twoRow: false };
    }
    return null;
  }

  // Read a two-row header. The band names the family of columns; the row
  // beneath names each one. Under "Central Tax" the cells are Amount and Rate:
  // the first is camt, the second is the CGST rate — half of the main rate,
  // not a field of its own — so a sub-rate is used only when the sheet has no
  // rate column at all. Returns a canonical field per column, or null.
  function bandMapped(bandRow, subRow) {
    var cols = Math.max((bandRow || []).length, (subRow || []).length);
    // Which columns sit under a tax band (including merged cells, where the
    // heading is printed once and the cells to its right are blank). A "Rate"
    // under a tax band is the sub-rate (9 for an 18% row), not the row rate.
    var underTax = [];
    var current = null;
    for (var r = 0; r < cols; r++) {
      var head = BAND_FIELD[Columns.normHeader(bandRow[r])];
      if (head) current = head;
      else if (Columns.normHeader(bandRow[r]) !== '' && !BAND_FIELD[Columns.normHeader(bandRow[r])]) current = null;
      underTax[r] = current;
    }
    var hasOwnRate = false;
    for (var q = 0; q < cols; q++) {
      if (Columns.canonical(subRow[q]) === 'rate' && !(underTax[q] && TAX_FIELDS[underTax[q]])) hasOwnRate = true;
    }
    var out = [];
    var band = null;
    var seen = 0;
    for (var c = 0; c < cols; c++) {
      var rawUp = Columns.normHeader(bandRow[c]);
      var up = BAND_FIELD[rawUp];
      if (up) { band = up; seen = 0; }        // a merged heading starts a band
      // An empty band cell is the continuation of a merged heading ("Central
      // Tax" spans the Amount and Rate columns); it does not end the band. A
      // heading with no field of its own (a group title) does end it.
      else if (rawUp !== '' && !BAND_FIELD[rawUp]) band = null;

      var sub = Columns.normHeader(subRow[c]);
      var subField = Columns.canonical(subRow[c]);

      // A cell that names a field itself always wins ("Taxable Value",
      // "Tax Rate", "HSN/SAC", "Quantity"); "Value" alone under "Taxable
      // Value" is the amount, and "Rate" under a tax band is the sub-rate.
      var explicitField = subField && !/^(VALUE|RATE)$/.test(sub);
      if (explicitField) { out.push(subField); continue; }

      if (sub === 'AMOUNT' || sub === 'AMT' || sub === 'VALUE' || sub === 'AUS' || sub === 'TOTAL' || sub === '') {
        out.push(band ? (seen++ === 0 ? band : (TAX_FIELDS[band] ? 'rt' : null)) : null);
        continue;
      }
      if (sub === 'RATE' || sub === 'RATE PCT' || sub === 'RT') {
        // A rate cell closes its Amount/Rate pair, so the next Amount under
        // the same heading starts a new group.
        seen = 0;
        out.push(band && !hasOwnRate ? 'rt' : null);
        continue;
      }
      if (subField) { out.push(subField); continue; }
      if (band && genericCell(subRow[c])) { out.push(band); continue; }
      out.push(null);
    }
    return out;
  }

  // A sheet / paste may carry the portal's own header and a title block above
  // it; skip anything before the header and stop at the first totals row.
  function rowsFromTable(rows, explicit) {
    var header = findHeaderRow(rows);
    var report = { headerFound: false, headerRow: null, columns: {}, unknownHeads: [], ignoredHeads: [], rowsIn: 0, skipped: 0, out: [] };
    if (!header) return report;
    report.headerFound = true;
    report.headerRow = header.index + 1;
    report.twoRow = !!header.twoRow;
    var columns = resolveBareAmount(header.mapped, header.twoRow ? [].concat(rows[header.index], rows[header.index + 1]) : rows[header.index]);
    if (explicit) {
      Object.keys(explicit).forEach(function (field) {
        var target = explicit[field];
        for (var c = 0; c < (rows[header.index] || []).length; c++) {
          if (Columns.normHeader(rows[header.index][c]) === Columns.normHeader(target)) { columns[c] = field; return; }
        }
      });
    }
    (rows[header.index] || []).forEach(function (h, c) {
      if (columns[c]) {
        if (!report.columns[columns[c]]) report.columns[columns[c]] = String(h);
        else if (String(h).trim()) report.columns[columns[c]] += ' + ' + String(h);
      } else if (String(h).trim()) {
        // An extra column is ignored without ceremony when it is plainly not
        // one of ours (a counter, a name, a remark, a totals column). It is
        // only reported when it *looks like* a field we use — a misspelling of
        // "Taxable" or "Rate" — because then a whole column of data may be
        // missing and the user has to know.
        if (looksLikeOurField(h)) report.unknownHeads.push(String(h).trim());
        else report.ignoredHeads.push(String(h).trim());
      }
    });
    for (var r = header.index + (header.twoRow ? 2 : 1); r < rows.length; r++) {
      var cells = rows[r] || [];
      if (!cells.length) continue;
      var row = blankRow();
      var filled = false;
      for (var c = 0; c < cells.length; c++) {
        // bandMapped emits the row-shaped names (txval, camt…); the single-row
        // alias table emits the sheet-style names (taxable, cgst…). Both mean
        // the same field, so fold them before the branch.
        var field = FIELD_ALIAS[columns[c]] || columns[c];
        if (!field) continue;
        var v = cells[c];
        if (v === undefined || v === null || String(v).trim() === '') continue;
        filled = true;
        if (field === 'hsn') row.hsn_sc = cleanCode(v);
        else if (field === 'desc') row.desc = cleanText(v);
        else if (field === 'uqc') row.uqc = normalizeUqc(v);
        else if (field === 'qty') row.qty = typeof v === 'number' ? v : numOr0(v);
        else if (field === 'rate') row.rt = cleanRate(v);
        else if (field === 'taxable') row.txval = typeof v === 'number' ? v : numOr0(v);
        else if (field === 'igst') row.iamt = typeof v === 'number' ? v : numOr0(v);
        else if (field === 'cgst') row.camt = typeof v === 'number' ? v : numOr0(v);
        else if (field === 'sgst') row.samt = typeof v === 'number' ? v : numOr0(v);
        else if (field === 'cess') row.csamt = typeof v === 'number' ? v : numOr0(v);
      }
      if (!filled) { report.skipped++; continue; }
      report.rowsIn++;
      // A totals row ("Total", "Grand Total", "TOTAL") is not an entry.
      if (/^(grand\s+)?total\b/i.test(String(cells[0] || '').trim()) || /^total\s/i.test(String(cells[0] || '').trim())) {
        report.skipped++;
        continue;
      }
      report.out.push(row);
    }
    return report;
  }

  // JSON text: an array, a GSTR-9-shaped document, or an object with rows.
  function rowsFromJson(text) {
    var doc;
    try { doc = JSON.parse(String(text).replace(/^\uFEFF/, '')); }
    catch (e) { throw new Error('Not valid JSON: ' + e.message); }
    return rowsFromDocument(doc);
  }

  // The one import the UI calls. `input` is one of:
  //   { kind: 'json', text }
  //   { kind: 'table', rows: [[...]], explicitColumns?: {...} }   (CSV / Excel / paste)
  // Returns the parsed rows plus an import report (what was read, what was not).
  function parseImport(input) {
    input = input || {};
    if (input.kind === 'json') {
      var rows = rowsFromJson(input.text || '');
      return {
        rows: rows,
        report: { source: 'JSON', rowsIn: rows.length, skipped: 0, headerFound: false, columns: {}, unknownHeads: [], ignoredHeads: [] }
      };
    }
    var rep = rowsFromTable(input.rows || [], input.explicitColumns || null);
    return {
      rows: rep.out,
      report: {
        source: input.source || 'table',
        rowsIn: rep.rowsIn,
        skipped: rep.skipped,
        headerFound: rep.headerFound,
        headerRow: rep.headerRow,
        twoRow: !!rep.twoRow,
        columns: rep.columns,
        unknownHeads: rep.unknownHeads,
        ignoredHeads: rep.ignoredHeads
      }
    };
  }

  // ---------------------------------------------------------------------------
  // Editing a table
  //
  // Rows carry an `id` so an edit survives a sort, a combine or a re-import.
  // Every operation returns a new array; the UI keeps the previous one for
  // undo. Nothing here reads or writes anything outside the array.
  // ---------------------------------------------------------------------------

  function newId(seed) {
    return 'r' + (seed || 0) + '_' + Math.random().toString(36).slice(2, 8);
  }

  function withIds(rows, startSeed) {
    var seed = startSeed || Date.now();
    return (rows || []).map(function (r, i) {
      if (r && r.id) return r;
      var out = blankRow();
      FIELDS.forEach(function (f) { if (r && r[f] !== undefined) out[f] = r[f]; });
      out.id = newId(seed + i);
      return out;
    });
  }

  function updateRow(rows, id, patch) {
    return rows.map(function (r) {
      if (r.id !== id) return r;
      var next = cloneRow(r);
      Object.keys(patch || {}).forEach(function (k) {
        if (FIELDS.indexOf(k) === -1) return;
        var v = patch[k];
        if (k === 'hsn_sc') next.hsn_sc = cleanCode(v);
        else if (k === 'uqc') next.uqc = normalizeUqc(v);
        else if (k === 'desc') next.desc = cleanText(v);
        else if (k === 'rt') next.rt = cleanRate(v);
        else if (k === 'qty') next.qty = typeof v === 'number' ? v : numOr0(v);
        else if (NUMERIC[k]) next[k] = typeof v === 'number' ? v : numOr0(v);
        else next[k] = v;
      });
      return next;
    });
  }

  function addRow(rows) {
    var r = blankRow();
    r.id = newId('n' + rows.length);
    return rows.concat([r]);
  }

  function addRows(rows, incoming) {
    var seed = Date.now();
    var added = (incoming || []).map(function (row, i) {
      var r = blankRow();
      FIELDS.forEach(function (f) { if (row && row[f] !== undefined) r[f] = row[f]; });
      r.id = newId(seed + i);
      return r;
    });
    return rows.concat(added);
  }

  function removeRow(rows, id) {
    return rows.filter(function (r) { return r.id !== id; });
  }

  function duplicateRow(rows, id) {
    var idx = rows.map(function (r) { return r.id; }).indexOf(id);
    if (idx === -1) return rows;
    var copy = cloneRow(rows[idx]);
    copy.id = newId('d' + rows.length);
    var next = rows.slice();
    next.splice(idx + 1, 0, copy);
    return next;
  }

  // Move a row by delta, clamped to the array bounds.
  function moveRow(rows, id, delta) {
    var idx = rows.map(function (r) { return r.id; }).indexOf(id);
    if (idx === -1) return rows;
    var target = Math.max(0, Math.min(rows.length - 1, idx + delta));
    if (target === idx) return rows;
    var next = rows.slice();
    var removed = next.splice(idx, 1)[0];
    next.splice(target, 0, removed);
    return next;
  }

  // Combine rows on the portal key (HSN + UQC + rate) and, optionally, the
  // description.
  //
  //   mode 'desc'    only rows whose descriptions match combine — two blank
  //                  descriptions are a match; a blank and a filled one are
  //                  not.
  //   mode 'ignore'  description is not part of the key; the first non-blank
  //                  description is kept for the combined row.
  //
  // UQC is always part of the key: the portal holds "SET" and "NOS" of the
  // same code as separate lines and adding them would mix quantities in two
  // different units. The rate is always part of the key too: two rows at 5%
  // and 18% are different supplies and are never added together. Two rows of the same
  // code and description at 5% and 18% are different supplies and are never
  // added together; the portal holds them as separate lines and so does this.
  function combineRows(rows, key, mode) {
    mode = mode || 'desc';
    var byKey = new Map();
    var order = [];
    var removed = 0;
    rows.forEach(function (r) {
      var k;
      if (key) k = key;
      else if (mode === 'ignore') k = rowKey(r);
      else k = rowKey(r) + '|' + cleanText(r.desc).toUpperCase();
      if (!byKey.has(k)) { byKey.set(k, [r]); order.push(k); }
      else byKey.get(k).push(r);
    });
    var out = order.map(function (k) {
      var group = byKey.get(k);
      if (group.length === 1) return group[0];
      var base = cloneRow(group[0]);
      ['qty', 'txval', 'iamt', 'camt', 'samt', 'csamt'].forEach(function (f) {
        var total = 0;
        group.forEach(function (g) { total += numOr0(g[f]); });
        base[f] = total;
      });
      if (!cleanText(base.desc)) {
        var d = group.map(function (g) { return cleanText(g.desc); }).filter(Boolean)[0];
        if (d) base.desc = d;
      }
      removed += group.length - 1;
      return base;
    });
    return { rows: out, removed: removed };
  }

  // Split one row into two, so a row that mixes inter-state and intra-state
  // supplies (or two HSN codes) can be corrected without retyping it.
  function splitRow(rows, id) {
    var idx = rows.map(function (r) { return r.id; }).indexOf(id);
    if (idx === -1) return rows;
    var copy = cloneRow(rows[idx]);
    copy.id = newId('s' + rows.length);
    var next = rows.slice();
    next.splice(idx + 1, 0, copy);
    return next;
  }

  // ---------------------------------------------------------------------------
  // Totals and the portal match
  // ---------------------------------------------------------------------------

  function totals(rows) {
    var t = { rows: rows.length, qty: 0, txval: 0, iamt: 0, camt: 0, samt: 0, csamt: 0, zero: 0, value: 0 };
    rows.forEach(function (r) {
      t.qty += numOr0(r.qty);
      t.txval += numOr0(r.txval);
      t.iamt += numOr0(r.iamt);
      t.camt += numOr0(r.camt);
      t.samt += numOr0(r.samt);
      t.csamt += numOr0(r.csamt);
      // The zero-rate amount is the taxable value of rows with no rate (nil /
      // exempt supplies), the figure the portal's Table 17 shows separately.
      if (!(cleanRate(r.rt) > 0)) t.zero += numOr0(r.txval);
    });
    t.value = t.txval + t.iamt + t.camt + t.samt + t.csamt;
    Object.keys(t).forEach(function (k) { if (k !== 'rows') t[k] = round2(t[k]); });
    return t;
  }

  // ---------------------------------------------------------------------------
  // Reconciliation against figures the user enters
  //
  // The user types the amounts from their books / GSTR-3B / earlier sheet:
  // zero-rate amount, taxable value, IGST, CGST, SGST and Cess. The table's
  // own totals are compared head by head; a head stays red until it agrees
  // within ₹1 (rounding), and the whole panel stays red until every entered
  // head ties. A blank head is ignored (not red).
  // ---------------------------------------------------------------------------
  var RECON_HEADS = [
    { key: 'zero', label: 'Zero-rate amount' },
    { key: 'txval', label: 'Taxable value' },
    { key: 'iamt', label: 'IGST' },
    { key: 'camt', label: 'CGST' },
    { key: 'samt', label: 'SGST / UTGST' },
    { key: 'csamt', label: 'Cess' }
  ];

  function numOrNull(v) {
    if (v === null || v === undefined) return null;
    if (typeof v === 'number') return isFinite(v) ? v : null;
    var s = String(v).replace(/[\u20b9,\s]/g, '');
    if (s === '' || s === '-') return null;
    var n = Number(s);
    return isFinite(n) ? n : null;
  }

  function reconcile(rows, targets, tolerance) {
    targets = targets || {};
    var tol = tolerance === undefined ? 1 : Math.abs(Number(tolerance) || 0);
    var t = totals(rows || []);
    var heads = RECON_HEADS.map(function (h) {
      var target = numOrNull(targets[h.key]);
      var actual = round2(t[h.key] || 0);
      var out = { key: h.key, label: h.label, actual: actual, target: target, diff: null, state: 'unset' };
      if (target !== null) {
        out.diff = round2(actual - target);
        out.state = Math.abs(out.diff) <= tol + 1e-9 ? 'ok' : 'off';
      }
      return out;
    });
    return {
      heads: heads,
      active: heads.some(function (h) { return h.state !== 'unset'; }),
      ok: heads.every(function (h) { return h.state !== 'off'; }),
      tolerance: tol
    };
  }

  // ---------------------------------------------------------------------------
  // Rate-wise reconciliation
  //
  // The same comparison, grouped by GST rate: for each rate the user enters
  // the taxable value and tax heads, and the table's rows at that rate are
  // totalled and compared head by head. That pinpoints the rate that is off
  // instead of only the overall total.
  // ---------------------------------------------------------------------------
  var RATE_RECON_HEADS = [
    { key: 'txval', label: 'Taxable value' },
    { key: 'iamt', label: 'IGST' },
    { key: 'camt', label: 'CGST' },
    { key: 'samt', label: 'SGST / UTGST' },
    { key: 'csamt', label: 'Cess' }
  ];

  function totalsByRate(rows) {
    var map = {};
    (rows || []).forEach(function (r) {
      var rate = round2(cleanRate(r.rt));
      var key = String(rate);
      if (!map[key]) map[key] = { rate: rate, rows: 0, txval: 0, iamt: 0, camt: 0, samt: 0, csamt: 0 };
      var g = map[key];
      g.rows += 1;
      g.txval += numOr0(r.txval);
      g.iamt += numOr0(r.iamt);
      g.camt += numOr0(r.camt);
      g.samt += numOr0(r.samt);
      g.csamt += numOr0(r.csamt);
    });
    var out = Object.keys(map).map(function (k) { return map[k]; });
    out.forEach(function (g) {
      ['txval', 'iamt', 'camt', 'samt', 'csamt'].forEach(function (f) { g[f] = round2(g[f]); });
    });
    out.sort(function (a, b) { return a.rate - b.rate; });
    return out;
  }

  function reconcileByRate(rows, targets, tolerance) {
    var tol = tolerance === undefined ? 1 : Math.abs(Number(tolerance) || 0);
    var actualBy = totalsByRate(rows || []);
    var actualMap = {};
    actualBy.forEach(function (g) { actualMap[String(g.rate)] = g; });
    var seen = {};
    var groups = [];
    (targets || []).forEach(function (t) {
      var rateNum = numOrNull(t && t.rate);
      if (rateNum === null) return;
      var rate = round2(rateNum);
      var key = String(rate);
      if (seen[key]) return;
      seen[key] = true;
      var actual = actualMap[key] || { rate: rate, rows: 0, txval: 0, iamt: 0, camt: 0, samt: 0, csamt: 0 };
      var heads = RATE_RECON_HEADS.map(function (h) {
        var target = numOrNull(t[h.key]);
        var actualVal = round2(actual[h.key] || 0);
        var out = { key: h.key, label: h.label, actual: actualVal, target: target, diff: null, state: 'unset' };
        if (target !== null) {
          out.diff = round2(actualVal - target);
          out.state = Math.abs(out.diff) <= tol + 1e-9 ? 'ok' : 'off';
        }
        return out;
      });
      groups.push({
        rate: rate,
        tableRows: actual.rows,
        heads: heads,
        state: heads.some(function (h) { return h.state === 'off'; }) ? 'off'
          : heads.some(function (h) { return h.state === 'ok'; }) ? 'ok' : 'unset'
      });
    });
    var extraRates = actualBy.filter(function (g) { return !seen[String(g.rate)]; });
    return {
      groups: groups,
      extraRates: extraRates,
      active: groups.some(function (g) { return g.state !== 'unset'; }),
      ok: groups.every(function (g) { return g.state !== 'off'; }),
      tolerance: tol
    };
  }

  // The full check of a table: per-row findings, duplicate keys, and the
  // totals. `options.requiredLength` is 0, 4 or 6 (see hsnRequiredLength).
  function validate(rows, options) {
    options = options || {};
    var required = options.requiredLength || 0;
    var results = rows.map(function (row) {
      var check = checkRow(row, { requiredLength: required });
      return { id: row.id, row: row, issues: check.issues, severity: check.severity, service: check.service, rate: check.rate };
    });
    var byKey = new Map();
    results.forEach(function (res) {
      var code = cleanCode(res.row.hsn_sc);
      if (!code) return;
      var k = rowKey(res.row);
      if (!byKey.has(k)) byKey.set(k, []);
      byKey.get(k).push(res);
    });
    var duplicates = [];
    byKey.forEach(function (group, k) {
      if (group.length < 2) return;
      duplicates.push({ key: k, ids: group.map(function (g) { return g.id; }), hsn_sc: cleanCode(group[0].row.hsn_sc), uqc: group[0].row.uqc, rt: group[0].row.rt });
      group.forEach(function (g, i) {
        // Both rows are marked (the key is ambiguous until one is corrected),
        // but the message is written once per key, on the later rows only, so
        // an issue list does not report the same problem twice.
        var note = i === 0
          ? { field: 'hsn_sc', code: 'duplicate', severity: 'error', message: 'Shares ' + group[0].row.hsn_sc + ' · ' + normalizeUqc(group[0].row.uqc) + ' · ' + cleanRate(group[0].row.rt) + '% with the row below. Combine the two.' }
          : { field: 'hsn_sc', code: 'duplicate', severity: 'error', message: 'Repeats ' + group[0].row.hsn_sc + ' · ' + normalizeUqc(group[0].row.uqc) + ' · ' + cleanRate(group[0].row.rt) + ' above. The portal accepts one line per code, UQC and rate.', quiet: true };
        g.issues = g.issues.concat([note]);
        g.severity = 'error';
      });
    });
    var errorRows = results.filter(function (r) { return r.severity === 'error'; }).length;
    var warningRows = results.filter(function (r) { return r.severity === 'warning'; }).length;
    var issueCount = results.reduce(function (n, r) { return n + r.issues.filter(function (i) { return i.severity === 'error'; }).length; }, 0);
    return {
      results: results,
      byId: results.reduce(function (m, r) { m[r.id] = r; return m; }, {}),
      errorRows: errorRows,
      warningRows: warningRows,
      errorCount: issueCount,
      duplicates: duplicates,
      duplicateCount: duplicates.length,
      totals: totals(rows),
      requiredLength: required,
      ok: errorRows === 0
    };
  }

  // The statutory minimum length of the HSN code, from the previous year's
  // aggregate turnover: above ₹5 crore 6 digits, above ₹1.5 crore 4 digits.
  // Shared with the merger (Core.hsnRequiredLength) so the thresholds cannot
  // drift between the monthly and annual tool.
  function requiredLength(turnover) {
    return Core.hsnRequiredLength(turnover);
  }

  // Stamping a GSTR-9 HSN row: the shape the portal's Table 17/18 upload
  // takes, with no internal id. Round and drop absent keys.
  function toUploadRow(row) {
    return {
      hsn_sc: cleanCode(row.hsn_sc),
      uqc: normalizeUqc(row.uqc),
      qty: round2(numOr0(row.qty)),
      txval: round2(numOr0(row.txval)),
      rt: round2(cleanRate(row.rt)),
      iamt: round2(numOr0(row.iamt)),
      camt: round2(numOr0(row.camt)),
      samt: round2(numOr0(row.samt)),
      csamt: round2(numOr0(row.csamt))
    };
  }

  function exportJson(rows) {
    return rows.map(toUploadRow);
  }

  // A whole-document export in the shape the GSTR-9 offline utility reads, so
  // the table can be pasted back into the annual return: the summary rows sit
  // under the key the utility uses for that table.
  function exportDocument(rowsByTable, identity) {
    identity = identity || {};
    var doc = { gstin: identity.gstin || '', fp: identity.fp || '', version: 'GSTR9' };
    var keys = { outward: 'hsn_outward', inward: 'hsn_inward' };
    Object.keys(keys).forEach(function (table) {
      var rows = rowsByTable && rowsByTable[table];
      if (rows && rows.length) doc[keys[table]] = rows.map(toUploadRow);
    });
    return doc;
  }

  function tablesSummary(outward, inward, options) {
    var o = validate(outward || [], options);
    var i = validate(inward || [], options);
    return {
      outward: { rows: o.totals.rows, errorRows: o.errorRows, warningRows: o.warningRows, duplicates: o.duplicateCount, totals: o.totals },
      inward: { rows: i.totals.rows, errorRows: i.errorRows, warningRows: i.warningRows, duplicates: i.duplicateCount, totals: i.totals },
      ok: o.errorRows === 0 && i.errorRows === 0
    };
  }

  var CSV_HEAD = ['HSN/SAC', 'Description', 'UQC', 'Quantity', 'Taxable value', 'Rate', 'IGST', 'CGST', 'SGST/UTGST', 'Cess'];

  function csvCell(v) {
    var s = v === undefined || v === null ? '' : String(v);
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  // Excel drops the leading zero from a number-like HSN (02044300 becomes
  // 2044300). A code that starts with 0 is written as an Excel text formula
  // ="02044300" so the zero survives opening and saving the CSV; the importer
  // unwraps the same form. A code with no leading zero stays plain.
  function csvHsn(code) {
    var c = cleanCode(code);
    return /^0/.test(c) ? '="' + c + '"' : c;
  }

  function exportCsv(rows) {
    var lines = [CSV_HEAD.map(csvCell).join(',')];
    rows.forEach(function (r) {
      lines.push([csvHsn(r.hsn_sc), r.desc || '', normalizeUqc(r.uqc), r.qty, r.txval, r.rt, r.iamt, r.camt, r.samt, r.csamt].map(csvCell).join(','));
    });
    return lines.join('\r\n') + '\r\n';
  }

  // ---------------------------------------------------------------------------
  // Work files (intermediate saves)
  //
  // A snapshot of one table while it is being cleaned, so several input files
  // can be fixed one at a time and then combined: the rows as edited (with
  // descriptions), the turnover settings and the reconciliation targets are
  // kept. A work file is a normal JSON document with format = gstr9-hsn-work;
  // rowsFromWork() reads it back, and the normal importer also accepts it
  // because it carries a rows array.
  // ---------------------------------------------------------------------------
  var WORK_FORMAT = 'gstr9-hsn-work';

  function toWorkRow(row) {
    return {
      hsn_sc: cleanCode(row.hsn_sc),
      desc: cleanText(row.desc),
      uqc: normalizeUqc(row.uqc),
      qty: round2(numOr0(row.qty)),
      txval: round2(numOr0(row.txval)),
      rt: round2(cleanRate(row.rt)),
      iamt: round2(numOr0(row.iamt)),
      camt: round2(numOr0(row.camt)),
      samt: round2(numOr0(row.samt)),
      csamt: round2(numOr0(row.csamt))
    };
  }

  function exportWork(rows, meta) {
    meta = meta || {};
    var doc = {
      format: WORK_FORMAT,
      version: 1,
      savedAt: new Date().toISOString(),
      table: meta.table === 'inward' ? 'inward' : 'outward',
      rows: (rows || []).map(toWorkRow)
    };
    if (meta.settings) doc.settings = meta.settings;
    if (meta.recon) doc.recon = meta.recon;
    return doc;
  }

  function isWorkFile(doc) {
    return !!(doc && typeof doc === 'object' && doc.format === WORK_FORMAT && Array.isArray(doc.rows));
  }

  // Rows from a saved work file, normalised to the engine's row shape (no id;
  // the app gives fresh ids so two files cannot collide).
  function rowsFromWork(doc) {
    if (!isWorkFile(doc)) return [];
    return doc.rows.map(function (r) { return normalizeRow(r); });
  }

  return {
    version: APP_VERSION,
    FIELDS: FIELDS,
    LABELS: LABELS,
    TABLES: TABLES,
    blankRow: blankRow,
    cloneRow: cloneRow,
    cleanCode: cleanCode,
    cleanRate: cleanRate,
    normalizeUqc: normalizeUqc,
    rowKey: rowKey,
    sameKey: sameKey,
    isServiceCode: isServiceCode,
    rateCheck: rateCheck,
    expectedHeads: expectedHeads,
    fixWouldExceed: fixWouldExceed,
    fixRow: fixRow,
    autoFix: autoFix,
    flipNegatives: flipNegatives,
    roundOff: roundOff,
    inferRates: inferRates,
    impliedRate: impliedRate,
    snapRate: snapRate,
    VALID_GST_RATES: VALID_GST_RATES,
    truncateDescriptions: truncateDescriptions,
    DESC_MAX: DESC_MAX,
    checkRow: checkRow,
    normalizeRow: normalizeRow,
    rowsFromDocument: rowsFromDocument,
    rowsFromJson: rowsFromJson,
    rowsFromTable: rowsFromTable,
    parseImport: parseImport,
    withIds: withIds,
    updateRow: updateRow,
    addRow: addRow,
    addRows: addRows,
    removeRow: removeRow,
    duplicateRow: duplicateRow,
    moveRow: moveRow,
    combineRows: combineRows,
    FILTERS: FILTERS,
    filterRows: filterRows,
    filterCounts: filterCounts,
    repairOptions: repairOptions,
    firstRepair: firstRepair,
    autoRepairHsn: autoRepairHsn,
    splitRow: splitRow,
    totals: totals,
    reconcile: reconcile,
    RECON_HEADS: RECON_HEADS,
    totalsByRate: totalsByRate,
    reconcileByRate: reconcileByRate,
    RATE_RECON_HEADS: RATE_RECON_HEADS,
    validate: validate,
    requiredLength: requiredLength,
    toUploadRow: toUploadRow,
    exportJson: exportJson,
    exportDocument: exportDocument,
    tablesSummary: tablesSummary,
    exportCsv: exportCsv,
    exportWork: exportWork,
    isWorkFile: isWorkFile,
    rowsFromWork: rowsFromWork,
    WORK_FORMAT: WORK_FORMAT
  };
});
