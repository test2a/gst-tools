/*
 * Reconciliation / cross-section check tests.  Run with:  node tests/checks.test.js
 *
 * All data here is synthetic.  The GSTINs are obviously fake (AAAAA/BBBBB…)
 * and their check digits are computed with the engine's own GSTN algorithm
 * (gstinCheckDigit) and verified with gstinStatus() before use.
 */
'use strict';

var assert = require('assert');
var C = require('../js/gstr1-core.js');

// ---------------------------------------------------------------------------
// Synthetic identities.  14-char body + computed check digit.
// ---------------------------------------------------------------------------
function makeGstin(body14) {
  var digit = C.gstinCheckDigit(body14 + '0');
  assert.ok(digit, 'check digit must compute for ' + body14);
  var gstin = body14 + digit;
  assert.ok(C.gstinStatus(gstin).valid, 'synthetic GSTIN must be valid: ' + gstin);
  return gstin;
}

var GSTIN = makeGstin('27AAAAA1111A1Z');   // supplier
var GSTIN2 = makeGstin('29BBBBB2222B1Z');  // second supplier (different state)
var CTIN = makeGstin('29CCCCC3333C1Z');    // customer 1
var CTIN2 = makeGstin('07DDDDD4444D1Z');   // customer 2
var CTIN3 = makeGstin('24EEEEE5555E1Z');   // customer 3

// Same helpers as tests/merge.test.js (copied verbatim).
function item(num, rt, txval, iamt, camt, samt, csamt) {
  return { num: num, itm_det: { rt: rt, txval: txval, iamt: iamt || 0, camt: camt || 0, samt: samt || 0, csamt: csamt || 0 } };
}

function base(extra, gstin) {
  return Object.assign({ gstin: gstin || GSTIN, fp: '042026', version: 'GST3.2.4' }, extra);
}

// Convenience builders -------------------------------------------------------

function b2bGroup(ctin, inum, txval, pos, rt, tax) {
  return {
    ctin: ctin,
    inv: [{
      inum: inum, idt: '05-04-2026', val: txval + (tax || 0), pos: pos, rchrg: 'N', inv_typ: 'R',
      itms: [item(1, rt || 18, txval, tax || 0)]
    }]
  };
}

function cdnrGroup(ctin, nt_num, txval, pos, ntty) {
  return {
    ctin: ctin,
    nt: [{
      ntty: ntty || 'C', nt_num: nt_num, nt_dt: '10-04-2026', val: txval + 30, pos: pos, rchrg: 'N', inv_typ: 'R',
      itms: [item(1, 18, txval, 30)]
    }]
  };
}

function hsnRow(code, txval, extra) {
  return Object.assign({ hsn_sc: code, num: 1, desc: 'synthetic', uqc: 'OTH', qty: 0, rt: 18, txval: txval, iamt: 0, camt: 0, samt: 0, csamt: 0 }, extra || {});
}

function docDet(doc_num, from, to) {
  return { doc_num: doc_num, docs: [{ num: 1, from: from, to: to, totnum: 1, cancel: 0, net_issue: 1 }] };
}

function b2cs(typ, pos, rt, txval, camt, samt) {
  return { sply_ty: 'INTRA', pos: pos, typ: typ || 'OE', rt: rt || 18, txval: txval, camt: camt || txval * 0.09, samt: samt || txval * 0.09, csamt: 0 };
}

// A minimal "clean" document: one b2b invoice, matching HSN, doc range.
function cleanDoc() {
  return base({
    b2b: [b2bGroup(CTIN, 'INV-001', 1000, '29', 18, 180)],
    hsn: { hsn_b2b: [hsnRow('998314', 1000, { iamt: 180 })] },
    doc_issue: { doc_det: [docDet(1, 'INV-001', 'INV-001')] }
  });
}

var tests = [];
function test(name, fn) { tests.push({ name: name, fn: fn }); }

function reconGroup(r, id) {
  return r.report.checks.reconciliation.groups.filter(function (g) { return g.id === id; })[0];
}

// ---------------------------------------------------------------------------
// Synthetic GSTIN sanity
// ---------------------------------------------------------------------------
test('synthetic GSTINs pass the engine check-digit test', function () {
  [GSTIN, GSTIN2, CTIN, CTIN2, CTIN3].forEach(function (g) {
    assert.strictEqual(g.length, 15);
    assert.ok(C.gstinStatus(g).valid, g + ' must be valid');
  });
});

// ---------------------------------------------------------------------------
// HSN length
// ---------------------------------------------------------------------------
test('turnover 6e7 requires 6-digit HSN and reports exact paths', function () {
  var f = cleanDoc();
  f.hsn.hsn_b2b[0].hsn_sc = '9983'; // 4 digits
  f.hsn.hsn_b2c = [hsnRow('', 100, { camt: 9, samt: 9 })]; // blank
  var r = C.mergeFiles([{ name: 'a.json', json: f }], { turnover: 60000000 });
  var h = r.report.checks.hsn;
  assert.strictEqual(h.requiredLength, 6);
  assert.strictEqual(h.invalidCount, 2);
  var paths = h.invalid.map(function (x) { return x.path; }).sort();
  assert.deepStrictEqual(paths, ['$.hsn.hsn_b2b[0].hsn_sc', '$.hsn.hsn_b2c[0].hsn_sc']);
  h.invalid.forEach(function (x) { assert.strictEqual(x.required, 6); });
  assert.ok(!r.checksClear);
});

test('above5Cr=true requires 6 digits regardless of turnover', function () {
  var f = cleanDoc();
  f.hsn.hsn_b2b[0].hsn_sc = '9983';
  var r = C.mergeFiles([{ name: 'a.json', json: f }], { above5Cr: true });
  assert.strictEqual(r.report.checks.hsn.requiredLength, 6);
  assert.strictEqual(r.report.checks.hsn.invalidCount, 1);
  assert.ok(!r.checksClear);
});

test('turnover 2e7 requires only 4 digits', function () {
  var f = cleanDoc();
  f.hsn.hsn_b2b[0].hsn_sc = '9983'; // 4 digits is enough
  var r = C.mergeFiles([{ name: 'a.json', json: f }], { turnover: 20000000 });
  assert.strictEqual(r.report.checks.hsn.requiredLength, 4);
  assert.strictEqual(r.report.checks.hsn.invalidCount, 0);
});

test('disabling checks.hsn makes a short code non-blocking', function () {
  var f = cleanDoc();
  f.hsn.hsn_b2b[0].hsn_sc = '99';
  var off = C.mergeFiles([{ name: 'a.json', json: f }], { turnover: 60000000, checks: { hsn: false } });
  assert.strictEqual(off.report.checks.hsn.enabled, false);
  assert.strictEqual(off.report.checks.hsn.invalidCount, 0);
  assert.ok(off.checksClear, 'disabling the check must bypass it');
});

// ---------------------------------------------------------------------------
// Document coverage
// ---------------------------------------------------------------------------
test('b2b only with doc_num 1 is covered', function () {
  var r = C.mergeFiles([{ name: 'a.json', json: cleanDoc() }], {});
  var kinds = r.report.checks.documents.missing.map(function (m) { return m.kind; });
  assert.strictEqual(kinds.length, 0, 'b2b doc range covers everything');
  var b2b = r.report.checks.documents.rows.filter(function (x) { return x.kind === 'b2b'; })[0];
  assert.ok(b2b.covered);
});

test('cdnr present without a doc_issue range is flagged; doc_num 5 clears it', function () {
  var f = cleanDoc();
  f.cdnr = [cdnrGroup(CTIN, 'CN-001', 100, '29')];
  var missing = C.mergeFiles([{ name: 'a.json', json: f }], {}).report.checks.documents.missing;
  var cdnr = missing.filter(function (m) { return m.kind === 'cdnr'; })[0];
  assert.ok(cdnr, 'cdnr must be flagged');
  assert.deepStrictEqual(cdnr.docNumbers, [5, 6]);

  f.doc_issue.doc_det.push(docDet(5, 'CN-001', 'CN-001'));
  var covered = C.mergeFiles([{ name: 'a.json', json: f }], {}).report.checks.documents.missing
    .filter(function (m) { return m.kind === 'cdnr'; });
  assert.strictEqual(covered.length, 0, 'doc_num 5 must cover the cdnr');
});

test('exp present without a doc_num 1/8 range is flagged', function () {
  // exp is covered by doc_num 1 or 8. Use only a B2C-large range (7) so the
  // export invoice is genuinely uncovered.
  var f = base({
    exp: [{ exp_typ: 'WPAY', inv: [{ inum: 'EXP-001', idt: '08-04-2026', val: 1180, sbpcode: 'INMAA1', sbnum: 1234, sbdt: '09-04-2026', itms: [item(1, 18, 1000, 180)] }] }],
    doc_issue: { doc_det: [docDet(7, 'B2CL-1', 'B2CL-1')] }
  });
  var missing = C.mergeFiles([{ name: 'a.json', json: f }], {}).report.checks.documents.missing;
  var exp = missing.filter(function (m) { return m.kind === 'exp'; })[0];
  assert.ok(exp, 'exp must be flagged');
  assert.deepStrictEqual(exp.docNumbers, [1, 8]);

  f.doc_issue.doc_det.push(docDet(8, 'EXP-001', 'EXP-001'));
  var after = C.mergeFiles([{ name: 'a.json', json: f }], {}).report.checks.documents.missing
    .filter(function (m) { return m.kind === 'exp'; });
  assert.strictEqual(after.length, 0, 'doc_num 8 must cover the exp');
});

// ---------------------------------------------------------------------------
// Reconciliation
// ---------------------------------------------------------------------------
test('b2b less credit notes ties to hsn_b2b in the registered group', function () {
  var f = base({
    b2b: [b2bGroup(CTIN, 'INV-001', 1000, '29', 18, 180)],
    cdnr: [cdnrGroup(CTIN, 'CN-001', 100, '29')],
    // A credit note reverses a supply already on the ledger, and the HSN
    // summary is net: b2b 1000 - note 100 = 900, IGST 180 - 30 = 150.
    hsn: { hsn_b2b: [hsnRow('998314', 900, { iamt: 150 })] }
  });
  var g = reconGroup(C.mergeFiles([{ name: 'a.json', json: f }], {}), 'registered');
  assert.strictEqual(g.ledger.taxable, 1000 - 100, 'ledger = b2b less credit notes');
  assert.ok(g.balanced, 'netting the credit note makes the group tie');
  assert.strictEqual(g.diff.taxable, 0);
});

test('a debit note adds to the registered ledger', function () {
  var f = base({
    b2b: [b2bGroup(CTIN, 'INV-001', 1000, '29', 18, 180)],
    cdnr: [cdnrGroup(CTIN, 'DN-001', 100, '29', 'D')],
    hsn: { hsn_b2b: [hsnRow('998314', 1100, { iamt: 210 })] }
  });
  var g = reconGroup(C.mergeFiles([{ name: 'a.json', json: f }], {}), 'registered');
  assert.strictEqual(g.ledger.taxable, 1000 + 100);
  assert.ok(g.balanced);
});

test('a 200 taxable mismatch yields diff.taxable -200 and unbalanced', function () {
  var f = base({
    b2b: [b2bGroup(CTIN, 'INV-001', 1000, '29', 18, 180)],
    hsn: { hsn_b2b: [hsnRow('998314', 800, { iamt: 144 })] }
  });
  var g = reconGroup(C.mergeFiles([{ name: 'a.json', json: f }], {}), 'registered');
  assert.strictEqual(g.diff.taxable, -200);
  assert.strictEqual(g.balanced, false);
});

test('b2cs reconciles against hsn_b2c in the consumer group', function () {
  var f = base({
    b2cs: [b2cs('OE', '27', 18, 5000)],
    hsn: { hsn_b2c: [hsnRow('998314', 5000, { camt: 450, samt: 450 })] }
  });
  var r = C.mergeFiles([{ name: 'a.json', json: f }], {});
  var g = reconGroup(r, 'consumer');
  assert.strictEqual(g.ledger.taxable, 5000);
  assert.ok(g.balanced);
});

test("the 'all' group sums every ledger section against the full HSN summary", function () {
  var f = base({
    b2b: [b2bGroup(CTIN, 'INV-001', 1000, '29', 18, 180)],
    b2cs: [b2cs('OE', '27', 18, 400)],
    hsn: {
      hsn_b2b: [hsnRow('998314', 1000, { iamt: 180 })],
      hsn_b2c: [hsnRow('998314', 400, { camt: 36, samt: 36 })]
    }
  });
  var g = reconGroup(C.mergeFiles([{ name: 'a.json', json: f }], {}), 'all');
  assert.strictEqual(g.ledger.taxable, 1400);
  assert.strictEqual(g.hsn.taxable, 1400);
  assert.ok(g.balanced);
});

test('HSN entirely absent sets hsnMissing and is not an issue', function () {
  var f = base({ b2b: [b2bGroup(CTIN, 'INV-001', 1000, '29', 18, 180)],
    doc_issue: { doc_det: [docDet(1, 'INV-001', 'INV-001')] } });
  var r = C.mergeFiles([{ name: 'a.json', json: f }], {});
  var g = reconGroup(r, 'registered');
  assert.strictEqual(g.hsnMissing, true);
  assert.strictEqual(g.balanced, false, 'nothing to balance against');
  assert.ok(r.checksClear, 'missing HSN is a warning, not a blocker');
});

// ---------------------------------------------------------------------------
// Reconciliation head by head
// ---------------------------------------------------------------------------
test('recon: all five heads tie when ledger and HSN agree', function () {
  var f = base({
    b2b: [b2bGroup(CTIN, 'INV-001', 1000, '29', 18, 180)],
    hsn: { hsn_b2b: [hsnRow('998314', 1000, { iamt: 180 })] }
  });
  var g = reconGroup(C.mergeFiles([{ name: 'a.json', json: f }], {}), 'registered');
  ['taxable', 'igst', 'cgst', 'sgst', 'cess'].forEach(function (k) {
    assert.ok(g.heads[k], 'head ' + k + ' must exist');
    assert.strictEqual(g.heads[k].ok, true, k + ' must tie');
    assert.strictEqual(g.heads[k].diff, 0, k + ' diff must be zero');
  });
  assert.deepStrictEqual(g.failingHeads, []);
  assert.strictEqual(g.balanced, true);
});

test('recon: IGST vs CGST/SGST split fails the IGST head', function () {
  var f = base({
    b2b: [b2bGroup(CTIN, 'INV-001', 1000, '29', 18, 180)],
    // The HSN row places the same tax intra-state instead of inter-state.
    hsn: { hsn_b2b: [hsnRow('998314', 1000, { camt: 180, samt: 180, iamt: 0 })] }
  });
  var g = reconGroup(C.mergeFiles([{ name: 'a.json', json: f }], {}), 'registered');
  assert.strictEqual(g.heads.igst.ok, false);
  assert.strictEqual(g.heads.igst.diff, -180);
  assert.strictEqual(g.heads.taxable.ok, true, 'taxable still ties');
  assert.strictEqual(g.heads.taxable.diff, 0);
  assert.ok(g.failingHeads.indexOf('IGST') !== -1, 'IGST must be a failing head');
  // The engine flags each head on its own, so the mirror-image CGST and SGST
  // gaps appear too. The IGST finding itself is asserted precisely above.
  assert.deepStrictEqual(g.failingHeads, ['IGST', 'CGST', 'SGST']);
  assert.strictEqual(g.balanced, false);
});

test('recon: an IGST-only mismatch (HSN tax simply absent) fails only IGST', function () {
  var f = base({
    b2b: [b2bGroup(CTIN, 'INV-001', 1000, '29', 18, 180)],
    // CGST and SGST stay zero on both sides, so only IGST can fail.
    hsn: { hsn_b2b: [hsnRow('998314', 1000, { iamt: 0 })] }
  });
  var g = reconGroup(C.mergeFiles([{ name: 'a.json', json: f }], {}), 'registered');
  assert.strictEqual(g.heads.igst.ok, false);
  assert.strictEqual(g.heads.igst.diff, -180);
  assert.strictEqual(g.heads.cgst.empty, true);
  assert.strictEqual(g.heads.sgst.empty, true);
  assert.deepStrictEqual(g.failingHeads, ['IGST']);
  assert.strictEqual(g.balanced, false);
});

test('recon: a cess-only mismatch fails only the Cess head', function () {
  var f = base({
    b2b: [b2bGroup(CTIN, 'INV-001', 1000, '29', 18, 180)],
    hsn: { hsn_b2b: [hsnRow('998314', 1000, { iamt: 180, csamt: 50 })] }
  });
  var g = reconGroup(C.mergeFiles([{ name: 'a.json', json: f }], {}), 'registered');
  assert.deepStrictEqual(g.failingHeads, ['Cess']);
  assert.strictEqual(g.heads.cess.ok, false);
  assert.strictEqual(g.heads.cess.diff, 50);
  ['taxable', 'igst', 'cgst', 'sgst'].forEach(function (k) {
    assert.strictEqual(g.heads[k].ok, true, k + ' must still tie');
  });
  assert.strictEqual(g.balanced, false);
});

test('recon: zero on both sides is not a failure', function () {
  // An intra-state return: no IGST and no cess anywhere.
  var f = base({
    b2cs: [b2cs('OE', '27', 18, 5000)],
    hsn: { hsn_b2c: [hsnRow('998314', 5000, { camt: 450, samt: 450 })] }
  });
  var g = reconGroup(C.mergeFiles([{ name: 'a.json', json: f }], {}), 'consumer');
  assert.strictEqual(g.heads.igst.empty, true);
  assert.strictEqual(g.heads.igst.ok, true);
  assert.strictEqual(g.heads.cess.empty, true);
  assert.strictEqual(g.heads.cess.ok, true);
  assert.deepStrictEqual(g.failingHeads, []);
  assert.strictEqual(g.balanced, true);
});

test('recon: invoice value is never comparable and never fails', function () {
  // The invoice val is 1,180,000 while the HSN rows total only 1,000 of value:
  // wildly different, and still not a finding.
  var f = base({
    b2b: [{
      ctin: CTIN,
      inv: [{ inum: 'INV-001', idt: '05-04-2026', val: 1180000, pos: '29', rchrg: 'N', inv_typ: 'R',
        itms: [item(1, 18, 1000, 180)] }]
    }],
    hsn: { hsn_b2b: [hsnRow('998314', 1000, { iamt: 180 })] }
  });
  var g = reconGroup(C.mergeFiles([{ name: 'a.json', json: f }], {}), 'registered');
  assert.strictEqual(g.heads.invoiceValue.notComparable, true);
  assert.strictEqual(g.heads.invoiceValue.hsn, null);
  assert.strictEqual(g.heads.invoiceValue.ledger, 1180000);
  assert.strictEqual(g.failingHeads.indexOf('Invoice value'), -1);
  assert.strictEqual(g.balanced, true);
});

test('recon: numeric strings are coerced on both sides', function () {
  var f = base({
    b2b: [{
      ctin: CTIN,
      inv: [{ inum: 'INV-001', idt: '05-04-2026', val: 1345.67, pos: '29', rchrg: 'N', inv_typ: 'R',
        itms: [{ num: 1, itm_det: { rt: 18, txval: '1234.56', iamt: '111.11', camt: 0, samt: 0, csamt: 0 } }] }]
    }],
    hsn: { hsn_b2b: [hsnRow('998314', '1234.56', { iamt: '111.11' })] }
  });
  var g = reconGroup(C.mergeFiles([{ name: 'a.json', json: f }], {}), 'registered');
  assert.strictEqual(g.heads.taxable.ledger, 1234.56, 'string ledger txval must be coerced once');
  assert.strictEqual(g.heads.taxable.hsn, 1234.56, 'string HSN txval must be coerced once');
  assert.strictEqual(g.heads.taxable.ok, true);
  assert.strictEqual(g.heads.igst.ledger, 111.11);
  assert.strictEqual(g.heads.igst.hsn, 111.11);
  assert.strictEqual(g.heads.igst.ok, true);
});

test('recon: consumer group reconciles head by head, then flags CGST only', function () {
  var f = base({
    b2cs: [b2cs('OE', '27', 18, 5000, 450, 450)],
    hsn: { hsn_b2c: [hsnRow('998314', 5000, { camt: 450, samt: 450 })] }
  });
  var tied = reconGroup(C.mergeFiles([{ name: 'a.json', json: f }], {}), 'consumer');
  assert.strictEqual(tied.heads.taxable.ok, true);
  assert.strictEqual(tied.heads.cgst.ok, true);
  assert.strictEqual(tied.heads.sgst.ok, true);
  assert.deepStrictEqual(tied.failingHeads, []);
  assert.strictEqual(tied.balanced, true);

  f.hsn.hsn_b2c[0].camt = 400;
  var g = reconGroup(C.mergeFiles([{ name: 'a.json', json: f }], {}), 'consumer');
  assert.deepStrictEqual(g.failingHeads, ['CGST']);
  assert.strictEqual(g.heads.cgst.diff, -50);
  assert.strictEqual(g.heads.cgst.ok, false);
  assert.strictEqual(g.heads.sgst.ok, true, 'SGST is unaffected');
  assert.strictEqual(g.balanced, false);
});

test('recon: a 0.50 head gap is tolerated but a 2.00 gap fails', function () {
  var mk = function (camt) {
    return base({
      b2cs: [b2cs('OE', '27', 18, 5000, 450, 450)],
      hsn: { hsn_b2c: [hsnRow('998314', 5000, { camt: camt, samt: 450 })] }
    });
  };
  var small = reconGroup(C.mergeFiles([{ name: 'a.json', json: mk(450.5) }], {}), 'consumer');
  assert.strictEqual(small.heads.cgst.diff, 0.5);
  assert.strictEqual(small.heads.cgst.ok, true, 'a 0.50 gap is within tolerance');
  assert.deepStrictEqual(small.failingHeads, []);
  assert.strictEqual(small.balanced, true);

  var big = reconGroup(C.mergeFiles([{ name: 'a.json', json: mk(452) }], {}), 'consumer');
  assert.strictEqual(big.heads.cgst.diff, 2);
  assert.strictEqual(big.heads.cgst.ok, false, 'a 2.00 gap is outside tolerance');
  assert.deepStrictEqual(big.failingHeads, ['CGST']);
  assert.strictEqual(big.balanced, false);
});

// ---------------------------------------------------------------------------
// Duplicates
// ---------------------------------------------------------------------------
function dupPair() {
  return {
    a: base({ b2b: [b2bGroup(CTIN, 'DUP-1', 1000, '29', 18, 180)] }),
    b: base({ b2b: [b2bGroup(CTIN2, 'DUP-1', 500, '07', 18, 90)] })
  };
}

test('same inum under two ctins is one duplicate group', function () {
  var p = dupPair();
  var r = C.mergeFiles([{ name: 'a.json', json: p.a }, { name: 'b.json', json: p.b }], {});
  var groups = r.report.checks.duplicates.groups;
  assert.strictEqual(groups.length, 1);
  assert.strictEqual(groups[0].count, 2);
  assert.strictEqual(groups[0].key, 'DUP-1');
});

test('removing one duplicate keeps the other and drops the empty group', function () {
  var p = dupPair();
  var base1 = C.mergeFiles([{ name: 'a.json', json: p.a }, { name: 'b.json', json: p.b }], {});
  assert.strictEqual(base1.report.checks.duplicates.count, 1);

  var r = C.mergeFiles([{ name: 'a.json', json: p.a }, { name: 'b.json', json: p.b }],
    { duplicateRemovals: [{ section: 'b2b', inum: 'DUP-1', ctin: CTIN2 }] });
  assert.strictEqual(r.report.checks.duplicates.removed, 1);
  assert.strictEqual(r.report.edits.duplicatesRemoved, 1);
  // The surviving group is the other ctin; the empty one is dropped.
  assert.strictEqual(r.output.b2b.length, 1);
  assert.strictEqual(r.output.b2b[0].ctin, CTIN);
  assert.strictEqual(r.output.b2b[0].inv.length, 1);
  assert.ok(r.validation.valid);
});

test('three copies of the same inum form one group of count 3', function () {
  var p = dupPair();
  var c = base({ b2b: [b2bGroup(CTIN3, 'DUP-1', 300, '24', 18, 54)] });
  var r = C.mergeFiles([{ name: 'a.json', json: p.a }, { name: 'b.json', json: p.b }, { name: 'c.json', json: c }], {});
  var groups = r.report.checks.duplicates.groups.filter(function (g) { return g.key === 'DUP-1'; });
  assert.strictEqual(groups.length, 1);
  assert.strictEqual(groups[0].count, 3);
});

test('cdnur same nt_num with a different typ stays separate', function () {
  var f = base({
    cdnur: [
      { typ: 'B2CL', ntty: 'C', nt_num: 'CN-1', nt_dt: '11-04-2026', val: 1180, pos: '29', itms: [item(1, 18, 1000, 180)] },
      { typ: 'EXPWP', ntty: 'C', nt_num: 'CN-1', nt_dt: '11-04-2026', val: 590, pos: '29', itms: [item(1, 18, 500, 90)] }
    ]
  });
  var r = C.mergeFiles([{ name: 'a.json', json: f }], {});
  assert.strictEqual(r.output.cdnur.length, 2);
  assert.strictEqual(r.report.checks.duplicates.groups.length, 0);
});

test('the same inum in b2b and b2cl does not cross-flag', function () {
  var f = base({
    b2b: [b2bGroup(CTIN, 'X-1', 1000, '29', 18, 180)],
    b2cl: [{ pos: '29', inv: [{ inum: 'X-1', idt: '05-04-2026', val: 2360, itms: [item(1, 18, 2000, 360)] }] }]
  });
  var r = C.mergeFiles([{ name: 'a.json', json: f }], {});
  assert.strictEqual(r.report.checks.duplicates.groups.length, 0);
});

// ---------------------------------------------------------------------------
// duplicatePolicy
// ---------------------------------------------------------------------------
test("default 'sum' adds three b2cs rows across files", function () {
  // 100/200/300 also exercises the running-total collision: the third value
  // equals the accumulated total, and must still be added.
  var mk = function (v) { return { name: 'f' + v + '.json', json: base({ b2cs: [b2cs('OE', '27', 18, v)] }) }; };
  var r = C.mergeFiles([mk(100), mk(200), mk(300)], {});
  assert.strictEqual(r.output.b2cs.length, 1);
  assert.strictEqual(r.output.b2cs[0].txval, 600);
  var stat = r.report.sections.filter(function (s) { return s.key === 'b2cs'; })[0];
  assert.strictEqual(stat.duplicates, 0, "'sum' must not count distinct rows as duplicates");
});

test("'dedupe' still sums distinct b2cs rows but collapses identical copies", function () {
  var mk = function (v, tag) { return { name: tag + '.json', json: base({ b2cs: [b2cs('OE', '27', 18, v)] }) }; };
  var distinct = C.mergeFiles([mk(100, 'a'), mk(200, 'b'), mk(300, 'c')], { duplicatePolicy: 'dedupe' });
  assert.strictEqual(distinct.output.b2cs.length, 1);
  assert.strictEqual(distinct.output.b2cs[0].txval, 600);

  // Identical copies under 'dedupe' collapse to a single row. Under the
  // default 'sum' they add up, because two files may carry separate supplies
  // on the same key.
  var identical = C.mergeFiles([mk(250, 'a'), mk(250, 'copy')], { duplicatePolicy: 'dedupe' });
  assert.strictEqual(identical.output.b2cs.length, 1);
  assert.strictEqual(identical.output.b2cs[0].txval, 250, 'an exact copy must not be doubled');
  var deduped = identical.report.sections.filter(function (s) { return s.key === 'b2cs'; })[0];
  assert.strictEqual(deduped.duplicates, 1);

  var summed = C.mergeFiles([mk(100, 'a'), mk(100, 'copy')], {});
  var sumStat = summed.report.sections.filter(function (s) { return s.key === 'b2cs'; })[0];
  assert.strictEqual(sumStat.duplicates, 0, "'sum' does not record a duplicate collapse");
});

// ---------------------------------------------------------------------------
// Edits
// ---------------------------------------------------------------------------
test('edits a numeric field and a string field, recording each application', function () {
  var f = cleanDoc();
  var r = C.mergeFiles([{ name: 'a.json', json: f }], {
    edits: [
      { path: '$.b2b[0].inv[0].itms[0].itm_det.txval', value: 1234 },
      { path: '$.b2b[0].inv[0].inum', value: 'EDITED-1' }
    ]
  });
  assert.strictEqual(r.output.b2b[0].inv[0].itms[0].itm_det.txval, 1234);
  assert.strictEqual(r.output.b2b[0].inv[0].inum, 'EDITED-1');
  assert.strictEqual(r.report.edits.applied, 2);
  assert.strictEqual(r.report.edits.skipped, 0);
  assert.strictEqual(r.report.edits.log.length, 2);
});

test('an edit that breaks the schema fails validation', function () {
  var f = cleanDoc();
  var r = C.mergeFiles([{ name: 'a.json', json: f }], {
    edits: [{ path: '$.b2b[0].ctin', value: 'BAD' }]
  });
  assert.strictEqual(r.output.b2b[0].ctin, 'BAD');
  assert.strictEqual(r.validation.valid, false);
  assert.ok(r.validation.errors.some(function (e) { return /ctin/.test(e.path || ''); }));
});

test('an edit to a non-existent path is counted as skipped', function () {
  var f = cleanDoc();
  var r = C.mergeFiles([{ name: 'a.json', json: f }], {
    edits: [{ path: '$.does_not_exist[3].value', value: 1 }]
  });
  assert.strictEqual(r.report.edits.applied, 0);
  assert.strictEqual(r.report.edits.skipped, 1);
  assert.strictEqual(r.validation.valid, true, 'a skipped edit must not corrupt the output');
});

// ---------------------------------------------------------------------------
// Identity override
// ---------------------------------------------------------------------------
test('two different valid supplier GSTINs block the merge', function () {
  var a = cleanDoc();
  var b = base({ b2b: [b2bGroup(CTIN2, 'INV-002', 500, '07', 18, 90)] }, GSTIN2);
  var r = C.mergeFiles([{ name: 'a.json', json: a }, { name: 'b.json', json: b }], {});
  assert.strictEqual(r.blocking, true);
  assert.ok(r.identity.conflicts.some(function (c) { return c.field === 'gstin'; }));
});

test('an explicit GSTIN override unblocks and records the choice', function () {
  var a = cleanDoc();
  var b = base({ b2b: [b2bGroup(CTIN2, 'INV-002', 500, '07', 18, 90)] }, GSTIN2);
  var r = C.mergeFiles([{ name: 'a.json', json: a }, { name: 'b.json', json: b }], { gstin: GSTIN, fp: '042026' });
  assert.strictEqual(r.blocking, false);
  assert.strictEqual(r.report.identity.overridden.gstin, true);
  assert.strictEqual(r.report.identity.overridden.chosen.gstin, GSTIN);
  assert.strictEqual(r.output.gstin, GSTIN);
});

// ---------------------------------------------------------------------------
// Idempotence / determinism
// ---------------------------------------------------------------------------
test('merging the same files twice yields identical outputText', function () {
  var a = cleanDoc();
  var b = base({ b2cs: [b2cs('OE', '27', 18, 700)] });
  var first = C.mergeFiles([{ name: 'a.json', json: a }, { name: 'b.json', json: b }], {});
  var second = C.mergeFiles([{ name: 'a.json', json: JSON.parse(JSON.stringify(a)) }, { name: 'b.json', json: JSON.parse(JSON.stringify(b)) }], {});
  assert.strictEqual(first.outputText, second.outputText);
});

test('merging with an edit is deterministic', function () {
  var opts = function () { return { edits: [{ path: '$.b2b[0].inv[0].inum', value: 'Z-1' }] }; };
  var first = C.mergeFiles([{ name: 'a.json', json: cleanDoc() }], opts());
  var second = C.mergeFiles([{ name: 'a.json', json: cleanDoc() }], opts());
  assert.strictEqual(first.outputText, second.outputText);
  assert.strictEqual(first.output.b2b[0].inv[0].inum, 'Z-1');
});

test('a summary value equal to the running total is still added', function () {
  // Regression: an incoming txval that happened to equal the accumulated
  // value was treated as "already seen" and silently dropped.
  var mk = function (v, tag) { return { name: tag + '.json', json: base({ b2cs: [b2cs('OE', '27', 18, v)] }) }; };
  var r = C.mergeFiles([mk(100, 'a'), mk(200, 'b'), mk(300, 'c')], {});
  assert.strictEqual(r.output.b2cs[0].txval, 600);
  assert.strictEqual(r.output.b2cs[0].camt, 54);
  assert.strictEqual(r.output.b2cs[0].samt, 54);

  // Two equal values on the same key are two supplies under the default
  // policy, so they add; under 'dedupe' the identical copy collapses.
  var summed = C.mergeFiles([mk(250, 'a'), mk(250, 'b')], {});
  assert.strictEqual(summed.output.b2cs[0].txval, 500);
  var deduped = C.mergeFiles([mk(250, 'a'), mk(250, 'b')], { duplicatePolicy: 'dedupe' });
  assert.strictEqual(deduped.output.b2cs[0].txval, 250);
});

test('summary addition is associative across three or more files', function () {
  var mk = function (v, tag) { return { name: tag + '.json', json: base({ b2cs: [b2cs('OE', '27', 18, v)] }) }; };
  var vals = [33.33, 66.67, 120.5, 0.17];
  var files = vals.map(function (v, i) { return mk(v, 'f' + i); });
  var direct = C.mergeFiles(files, {});

  assert.strictEqual(direct.output.b2cs.length, 1, 'same key must stay one row');

  // The taxable total is the exact sum of the values the files carry, so a
  // lost row cannot hide behind a plausible-looking number.
  var rnd = function (n) { return Math.round((n + Number.EPSILON) * 100) / 100; };
  var exact = 0;
  vals.forEach(function (v) { exact = rnd(exact + v); });
  assert.strictEqual(direct.output.b2cs[0].txval, exact);

  // Merging in a different file order gives the same taxable total: no row is
  // dropped or double-counted because of the order it arrived in, and the
  // identity fields are not added (rt stays 18, it identifies the bucket).
  var reversed = C.mergeFiles(files.slice().reverse(), {});
  assert.strictEqual(reversed.output.b2cs[0].txval, direct.output.b2cs[0].txval);
  assert.strictEqual(reversed.output.b2cs[0].camt, direct.output.b2cs[0].camt);
  assert.strictEqual(reversed.output.b2cs[0].rt, 18);
});

test('summary totals do not depend on file order (paise rounding)', function () {
  // Rounding after every addition used to drift a paisa between orders.
  var mk = function (v, t) { return { name: t + '.json', json: base({ b2cs: [b2cs('OE', '27', 18, v)] }) }; };
  var vals = [33.33, 66.67, 120.5, 0.17, 99999.99, 0.01];
  var orders = [vals, vals.slice().reverse(), [vals[3], vals[0], vals[5], vals[2], vals[1], vals[4]]];
  var totals = orders.map(function (o) {
    var row = C.mergeFiles(o.map(function (v, i) { return mk(v, 'o' + i); }), {}).output.b2cs[0];
    return [row.txval, row.camt, row.samt].join('|');
  });
  assert.strictEqual(new Set(totals).size, 1, 'every order must give the same totals: ' + totals.join(' vs '));
  assert.strictEqual(totals[0], '100220.67|9019.87|9019.87');
});

test('the tax rate identifies a summary bucket and is never added', function () {
  var mk = function (v, t) { return { name: t + '.json', json: base({ b2cs: [b2cs('OE', '27', 18, v)] }) }; };
  var row = C.mergeFiles([mk(100, 'a'), mk(200, 'b'), mk(300, 'c')], {}).output.b2cs[0];
  assert.strictEqual(row.rt, 18);
  assert.strictEqual(row.pos, '27');
  assert.strictEqual(row.sply_ty, 'INTRA');
});

test('document numbers match case-insensitively', function () {
  // The portal treats document numbers case-insensitively; "INV-1" and
  // "inv-1" are one document, not two, and must not slip through silently.
  var mk = function (inum, tag) { return { name: tag + '.json', json: cleanDoc() }; };
  function withNum(inum) {
    var f = cleanDoc();
    f.b2b[0].inv[0].inum = inum;
    f.doc_issue.doc_det[0].docs[0].from = inum;
    f.doc_issue.doc_det[0].docs[0].to = inum;
    return f;
  }
  var r = C.mergeFiles([
    { name: 'a.json', json: withNum('INV-7') },
    { name: 'b.json', json: withNum('inv-7') }
  ], {});
  assert.strictEqual(r.output.b2b[0].inv.length, 1, 'case variants are one document');
  assert.strictEqual(r.report.checks.duplicates.count, 0);

  // Padding is NOT folded: INV-1 and INV-001 stay separate, because silently
  // merging them could renumber an invoice series.
  var p = C.mergeFiles([
    { name: 'a.json', json: withNum('INV-1') },
    { name: 'b.json', json: withNum('INV-001') }
  ], {});
  assert.strictEqual(p.output.b2b[0].inv.length, 2, 'zero padding is preserved');
});

test('an edit to a field that does not exist is skipped, not silently dropped', function () {
  // Inventing a leaf would be pruned by the schema afterwards, so the user
  // would be told "value updated" about a value that never reaches the file.
  var f = cleanDoc();
  var r = C.mergeFiles([{ name: 'a.json', json: f }],
    { edits: [{ path: '$.b2b[0].inv[0].nope', value: 5 }] });
  assert.strictEqual(r.report.edits.applied, 0);
  assert.strictEqual(r.report.edits.skipped, 1);
  assert.strictEqual(r.output.b2b[0].inv[0].nope, undefined);

  // An array index past the end is skipped too, rather than growing the array.
  var outOfRange = C.mergeFiles([{ name: 'a.json', json: f }],
    { edits: [{ path: '$.b2b[5].inv[0].inum', value: 'X' }] });
  assert.strictEqual(outOfRange.report.edits.skipped, 1);

  // A real field still edits.
  var real = C.mergeFiles([{ name: 'a.json', json: f }],
    { edits: [{ path: '$.b2b[0].inv[0].inum', value: 'Z-9' }] });
  assert.strictEqual(real.report.edits.applied, 1);
  assert.strictEqual(real.output.b2b[0].inv[0].inum, 'Z-9');
});

test('removing a duplicate keeps the output valid and does not drop data', function () {
  function row(pos) {
    return { pos: pos, inv: [{ inum: 'C-1', idt: '07-04-2026', val: 1018, pos: pos, rchrg: 'N', inv_typ: 'R',
      itms: [item(1, 18, 1000, 18)] }] };
  }
  var f = base({ b2cl: [row('27'), row('29')] });
  var r = C.mergeFiles([{ name: 'a.json', json: f }],
    { duplicateRemovals: [{ section: 'b2cl', inum: 'C-1', ctin: '27' }] });
  assert.strictEqual(r.output.b2cl.length, 1);
  assert.strictEqual(r.output.b2cl[0].pos, '29', 'the copy the user kept survives');
  assert.strictEqual(r.report.edits.duplicatesRemoved, 1);
  assert.ok(r.validation.valid, 'the survivor is still schema-valid');
});

// ---------------------------------------------------------------------------
// HSN rate check
// ---------------------------------------------------------------------------
function rateOf(row) {
  var f = base({ hsn: { hsn_b2b: [Object.assign({ hsn_sc: '85071000', rt: 18, uqc: 'PCS', qty: 1, num: 1,
    iamt: 0, camt: 0, samt: 0, csamt: 0 }, row)] } });
  var c = C.mergeFiles([{ name: 'a.json', json: f }], {}).report.checks.hsnRate;
  return c.rows[0] || { severity: 'ok' };
}

test('HSN rate: IGST only ties when it equals taxable x rate', function () {
  assert.strictEqual(rateOf({ txval: 1000, iamt: 180 }).severity, 'ok');
  var bad = rateOf({ txval: 1000, iamt: 150 });
  assert.strictEqual(bad.severity, 'error');
  assert.strictEqual(bad.mode, 'igst');
  assert.strictEqual(bad.expectIgst, 180);
  assert.strictEqual(bad.diffIgst, -30);
});

test('HSN rate: CGST/SGST tie to half the rate each', function () {
  assert.strictEqual(rateOf({ txval: 1000, camt: 90, samt: 90 }).severity, 'ok');
  var low = rateOf({ txval: 1000, camt: 80, samt: 80 });
  assert.strictEqual(low.severity, 'error');
  assert.strictEqual(low.mode, 'cgst_sgst');
  assert.strictEqual(low.expectCgst, 90);
  var lopsided = rateOf({ txval: 1000, camt: 100, samt: 80 });
  assert.strictEqual(lopsided.severity, 'error');
});

test('HSN rate: a row with IGST and CGST/SGST is split before costing', function () {
  // 54 IGST at 18% covers 300 taxable; the remaining 200 is intra at 9+9.
  assert.strictEqual(rateOf({ txval: 500, iamt: 54, camt: 18, samt: 18 }).severity, 'ok');
  // Read the working off a row that does fail, so the split is visible.
  var shown = rateOf({ txval: 500, iamt: 54, camt: 12, samt: 12 });
  assert.strictEqual(shown.mode, 'mixed');
  assert.strictEqual(shown.igstTaxable, 300);
  assert.strictEqual(shown.cgstSgstTaxable, 200);
  assert.strictEqual(shown.expectCgst, 18);
});

test('HSN rate: the CGST/SGST gap on a mixed row is reported', function () {
  var off = rateOf({ txval: 500, iamt: 54, camt: 17.5, samt: 17.5 });
  assert.strictEqual(off.cgstSgstGap, true);
  assert.strictEqual(off.severity, 'warning', 'a paise gap is a warning');
  assert.strictEqual(off.diffCgst, -0.5);
  assert.ok(off.failures[0].indexOf('CGST/SGST gap') === 0);

  var large = rateOf({ txval: 500, iamt: 54, camt: 12, samt: 12 });
  assert.strictEqual(large.severity, 'error', 'a 6-rupee gap is an error');
});

test('HSN rate: IGST larger than the row taxable is caught', function () {
  var r = rateOf({ txval: 100, iamt: 50, camt: 1, samt: 1 });
  assert.strictEqual(r.severity, 'error');
  assert.ok(r.igstTaxable > 100);
});

test('HSN rate: a doubled-tax row is an error, a genuine split is not', function () {
  // The validator's row: full 18% in IGST plus 9%+9% on the same taxable.
  var doubled = rateOf({ txval: 21579102.98, iamt: 3884238.54, camt: 1942119.27, samt: 1942119.27 });
  assert.strictEqual(doubled.severity, 'error');
  // The source row: heads add to 18% overall, with a 15-paise residue.
  var source = rateOf({ txval: 21579102.98, iamt: 8647.34, camt: 1937795.45, samt: 1937795.45 });
  assert.strictEqual(source.severity, 'warning');
  assert.ok(Math.abs(source.diffCgst) < 0.2);
});

test('HSN rate: nil and exempt rows carry no tax', function () {
  assert.strictEqual(rateOf({ txval: 0, rt: 0 }).severity, 'ok');
  assert.strictEqual(rateOf({ txval: 500, rt: 0 }).severity, 'warning');
  var taxed = rateOf({ txval: 0, rt: 0, iamt: 90 });
  assert.strictEqual(taxed.severity, 'error');
});

test('HSN rate: only errors block, warnings are listed', function () {
  var f = base({ hsn: { hsn_b2b: [
    { hsn_sc: '85071000', rt: 18, txval: 500, iamt: 54, camt: 17.5, samt: 17.5, csamt: 0, uqc: 'PCS', qty: 1, num: 1 }
  ] } });
  var c = C.mergeFiles([{ name: 'a.json', json: f }], {}).report.checks.hsnRate;
  assert.strictEqual(c.errorCount, 0);
  assert.strictEqual(c.warningCount, 1);
  assert.strictEqual(c.count, 1);
  var off = C.mergeFiles([{ name: 'a.json', json: f }], { checks: { hsnRate: false } });
  assert.strictEqual(off.report.checks.hsnRate.count, 0, 'the check can be switched off');
});

test('output indent is a setting: 4 spaces by default', function () {
  var f = cleanDoc();
  var def = C.mergeFiles([{ name: 'a.json', json: f }], {});
  assert.ok(def.outputText.indexOf('\n    "gstin"') !== -1, 'default is 4 spaces');
  assert.ok(!def.outputText.endsWith('\n'), 'no trailing newline by default');

  var two = C.mergeFiles([{ name: 'a.json', json: f }], { indent: 2 });
  assert.ok(two.outputText.indexOf('\n  "gstin"') !== -1, '2 spaces when asked');

  var tab = C.mergeFiles([{ name: 'a.json', json: f }], { indent: 'tab' });
  assert.ok(tab.outputText.indexOf('\n\t"gstin"') !== -1, 'tab when asked');

  // Every mode is the same document.
  assert.deepStrictEqual(JSON.parse(def.outputText), JSON.parse(two.outputText));
  assert.deepStrictEqual(JSON.parse(def.outputText), JSON.parse(tab.outputText));

  var nl = C.mergeFiles([{ name: 'a.json', json: f }], { trailingNewline: true });
  assert.ok(nl.outputText.endsWith('\n'), 'trailing newline when asked');
});

// ---------------------------------------------------------------------------
// Overlap at source
// ---------------------------------------------------------------------------
test('reports a document that arrived in more than one file', function () {
  var a = base({ b2b: [b2bGroup(CTIN, 'D-1', 1000, '29', 18, 180)] });
  var b = base({ b2b: [b2bGroup(CTIN, 'D-1', 1000, '29', 18, 180)] });
  var r = C.mergeFiles([{ name: 'one.json', json: a }, { name: 'two.json', json: b }], {});
  var d = r.report.sourceDuplicates;
  assert.strictEqual(d.count, 1);
  assert.strictEqual(d.docs[0].key, CTIN + '|D-1');
  assert.deepStrictEqual(d.docs[0].files, ['one.json', 'two.json']);
  assert.strictEqual(d.docs[0].identical, true);
  assert.strictEqual(d.identicalDocs, 1);
  assert.strictEqual(r.output.b2b[0].inv.length, 1, 'still one invoice, not two');
});

test('a same-key document with different values is conflicting, not dropped', function () {
  var a = base({ b2b: [b2bGroup(CTIN, 'D-2', 1000, '29', 18, 180)] });
  var b = base({ b2b: [b2bGroup(CTIN, 'D-2', 500, '29', 18, 90)] });
  var r = C.mergeFiles([{ name: 'one.json', json: a }, { name: 'two.json', json: b }], {});
  var d = r.report.sourceDuplicates;
  assert.strictEqual(d.count, 1);
  assert.strictEqual(d.docs[0].identical, false);
  assert.strictEqual(d.conflictingDocs, 1);
});

test('the same invoice number under different recipients is not a source duplicate', function () {
  var a = base({ b2b: [b2bGroup(CTIN, 'D-3', 1000, '29', 18, 180)] });
  var b = base({ b2b: [b2bGroup(CTIN2, 'D-3', 1000, '07', 18, 180)] });
  var r = C.mergeFiles([{ name: 'one.json', json: a }, { name: 'two.json', json: b }], {});
  assert.strictEqual(r.report.sourceDuplicates.count, 0);
});

test('reports a summary key that arrived in more than one file', function () {
  var a = base({ b2cs: [b2cs('OE', '27', 18, 1000)] });
  var b = base({ b2cs: [b2cs('OE', '27', 18, 2000)] });
  var r = C.mergeFiles([{ name: 'one.json', json: a }, { name: 'two.json', json: b }], {});
  var sums = r.report.sourceDuplicates.summaries;
  assert.strictEqual(sums.length, 1);
  assert.strictEqual(sums[0].identical, false);
  assert.deepStrictEqual(sums[0].files, ['one.json', 'two.json']);
  assert.strictEqual(r.output.b2cs[0].txval, 3000, 'summary still sums');
});

test('no overlap between files reports nothing', function () {
  var a = base({ b2b: [b2bGroup(CTIN, 'D-4', 1000, '29', 18, 180)] });
  var b = base({ b2b: [b2bGroup(CTIN, 'D-5', 500, '29', 18, 90)] });
  var r = C.mergeFiles([{ name: 'one.json', json: a }, { name: 'two.json', json: b }], {});
  var d = r.report.sourceDuplicates;
  assert.strictEqual(d.count, 0);
  assert.deepStrictEqual(d.docs, []);
  assert.deepStrictEqual(d.summaries, []);
});

test('reports a repeated HSN key across files', function () {
  var a = base({ hsn: { hsn_b2b: [hsnRow('998314', 1000, { iamt: 180 })] } });
  var b = base({ hsn: { hsn_b2b: [hsnRow('998314', 1000, { iamt: 180 })] } });
  var r = C.mergeFiles([{ name: 'one.json', json: a }, { name: 'two.json', json: b }], {});
  var hsn = r.report.sourceDuplicates.summaries.filter(function (x) { return x.key.indexOf('998314') === 0; });
  assert.strictEqual(hsn.length, 1);
  assert.strictEqual(hsn[0].identical, true);
});

test('overlap reports how many distinct values arrived', function () {
  var a = base({ hsn: { hsn_b2b: [hsnRow('998314', 1000, { iamt: 180 })] } });
  var b = base({ hsn: { hsn_b2b: [hsnRow('998314', 1000, { iamt: 180 })] } });
  var c = base({ hsn: { hsn_b2b: [hsnRow('998314', 2000, { iamt: 360 })] } });
  var r = C.mergeFiles([{ name: 'a.json', json: a }, { name: 'b.json', json: b }, { name: 'c.json', json: c }], {});
  var hsn = r.report.sourceDuplicates.summaries.filter(function (x) { return x.key.indexOf('998314') === 0; })[0];
  assert.strictEqual(hsn.copies, 3);
  assert.strictEqual(hsn.identical, false);
  assert.strictEqual(hsn.distinctValues, 2, 'two files agree, the third differs');
  assert.deepStrictEqual(hsn.files, ['a.json', 'b.json', 'c.json']);
});

// ---------------------------------------------------------------------------
// Identity: two clients vs several months
// ---------------------------------------------------------------------------
test('different GSTINs across files blocks and names each file', function () {
  var a = base({ b2b: [b2bGroup(CTIN, 'I-1', 1000, '29', 18, 180)] });
  var b = base({ b2b: [b2bGroup(CTIN, 'I-2', 1000, '29', 18, 180)] }, GSTIN2);
  var r = C.mergeFiles([{ name: 'client-a.json', json: a }, { name: 'client-b.json', json: b }], {});
  assert.strictEqual(r.blocking, true);
  var clash = r.identity.gstinConflict;
  assert.ok(clash, 'the clash is reported');
  assert.strictEqual(clash.gstins.length, 2);
  assert.deepStrictEqual(clash.filesByGstin[GSTIN], ['client-a.json']);
  assert.deepStrictEqual(clash.filesByGstin[GSTIN2], ['client-b.json']);
  assert.ok(/different GSTINs/.test(clash.message));
  assert.strictEqual(r.identity.periodConflict, null, 'not confused with a period issue');
});

test('several months for one GSTIN propose the latest period and wait for confirmation', function () {
  var oct = base({ b2b: [b2bGroup(CTIN, 'M-OCT', 1000, '29', 18, 180)], fp: '102026' });
  var nov = base({ b2b: [b2bGroup(CTIN, 'M-NOV', 1000, '29', 18, 180)], fp: '112026' });
  // Order the files so the FIRST is the earlier month: the proposal must still
  // be the latest month, not the first file's.
  var r = C.mergeFiles([{ name: 'oct.json', json: oct }, { name: 'nov.json', json: nov }], {});
  var period = r.identity.periodConflict;
  assert.ok(period, 'the period clash is reported');
  assert.deepStrictEqual(period.periods, ['102026', '112026']);
  assert.strictEqual(period.proposed, '112026', 'latest month is proposed');
  assert.strictEqual(period.proposedLabel, 'Nov 2026');
  assert.strictEqual(r.identity.fp, '112026');
  assert.strictEqual(r.blocking, true, 'needs confirmation before filing');
  assert.strictEqual(r.identity.gstinConflict, null, 'one GSTIN, so not a client clash');

  var confirmed = C.mergeFiles([{ name: 'oct.json', json: oct }, { name: 'nov.json', json: nov }], { periodConfirmed: true });
  assert.strictEqual(confirmed.blocking, false);
  assert.strictEqual(confirmed.report.identity.periodConfirmed, true);
  assert.strictEqual(confirmed.output.fp, '112026');
});

test('the same GSTIN and period raises neither alert', function () {
  var a = base({ b2b: [b2bGroup(CTIN, 'S-1', 1000, '29', 18, 180)] });
  var b = base({ b2b: [b2bGroup(CTIN, 'S-1', 1000, '29', 18, 180)] });
  var r = C.mergeFiles([{ name: 'one.json', json: a }, { name: 'two.json', json: b }], {});
  assert.strictEqual(r.blocking, false);
  assert.strictEqual(r.identity.gstinConflict, null);
  assert.strictEqual(r.identity.periodConflict, null);
});

// ---------------------------------------------------------------------------
// Combine HSN rows by code
// ---------------------------------------------------------------------------
function hsnFile(rows) {
  return base({ hsn: { hsn_b2b: rows } });
}
var H = function (code, rt, txval, tax, uqc, qty) {
  return { num: 1, hsn_sc: code, rt: rt, txval: txval, iamt: tax, camt: 0, samt: 0, csamt: 0, uqc: uqc || 'NOS', qty: qty || 0 };
};

test('HSN rows sharing a code and rate are combined and their values added', function () {
  var f = hsnFile([
    H('84099911', 18, 1000, 180, 'NOS', 10),
    H('84099911', 18, 2000, 360, 'SET', 5),
    H('84833000', 18, 500, 90, 'NOS', 2)
  ]);
  var off = C.mergeFiles([{ name: 'a.json', json: f }], {});
  var on = C.mergeFiles([{ name: 'a.json', json: f }], { checks: { hsnMerge: true } });
  assert.strictEqual(off.report.checks.hsnMerge.enabled, false, 'off by default');
  assert.strictEqual(on.output.hsn.hsn_b2b.length, 2, 'two codes, two rows');
  var row = on.output.hsn.hsn_b2b.filter(function (x) { return x.hsn_sc === '84099911'; })[0];
  assert.strictEqual(row.txval, 3000);
  assert.strictEqual(row.iamt, 540);
  assert.strictEqual(row.qty, 15);
  assert.strictEqual(on.report.checks.hsnMerge.enabled, true);
  assert.strictEqual(on.report.checks.hsnMerge.count, 1, 'one code was combined');
  // Total is unchanged: combining moves value between rows, never creates it.
  var sum = function (rows) { return Math.round(rows.reduce(function (a, x) { return a + x.txval; }, 0) * 100) / 100; };
  assert.strictEqual(sum(on.output.hsn.hsn_b2b), sum(off.output.hsn.hsn_b2b));
  assert.ok(on.validation.valid);
});

test('HSN rows with the same code but different rates are not combined', function () {
  var f = hsnFile([
    H('84099911', 18, 1000, 180, 'NOS', 1),
    H('84099911', 5, 100, 5, 'NOS', 1)
  ]);
  var r = C.mergeFiles([{ name: 'a.json', json: f }], { checks: { hsnMerge: true } });
  assert.strictEqual(r.output.hsn.hsn_b2b.length, 2, 'both rows kept');
  var blocked = r.report.checks.hsnMerge.blocked;
  assert.strictEqual(blocked.length, 1);
  assert.strictEqual(blocked[0].code, '84099911');
  assert.deepStrictEqual(blocked[0].rates, [5, 18]);
});

test('blank HSN codes are never combined by the code merge', function () {
  // Two blank-code rows with different rates must stay apart: the code merge
  // must not treat "" as a key and add 5% and 18% together.
  var f = hsnFile([
    H('', 18, 1000, 180, 'NOS', 1),
    H('', 5, 500, 25, 'NOS', 1)
  ]);
  var on = C.mergeFiles([{ name: 'a.json', json: f }], { checks: { hsnMerge: true } });
  var off = C.mergeFiles([{ name: 'a.json', json: f }], {});
  assert.strictEqual(on.output.hsn.hsn_b2b.length, off.output.hsn.hsn_b2b.length,
    'blank codes behave the same with and without the option');
});

test('combining HSN keeps two different codes apart and renumbers', function () {
  var f = base({ hsn: { hsn_b2b: [
    H('84099911', 18, 100, 18), H('84833000', 18, 200, 36), H('84099911', 18, 300, 54)
  ] } });
  var r = C.mergeFiles([{ name: 'a.json', json: f }], { checks: { hsnMerge: true } });
  var rows = r.output.hsn.hsn_b2b;
  assert.strictEqual(rows.length, 2);
  assert.deepStrictEqual(rows.map(function (x) { return x.num; }), [1, 2]);
  assert.strictEqual(rows.filter(function (x) { return x.hsn_sc === '84099911'; })[0].txval, 400);
});

// ---------------------------------------------------------------------------
// Sanitising text and amounts
// ---------------------------------------------------------------------------
function cleanFile(desc, txval) {
  return base({ hsn: { hsn_b2b: [{ num: 1, hsn_sc: '40103999', rt: 18, txval: txval,
    iamt: 0, camt: 90, samt: 90, csamt: 0, uqc: 'NOS', qty: 1, desc: '', user_desc: desc }] } });
}
function cleaned(desc, txval) {
  var r = C.mergeFiles([{ name: 'a.json', json: cleanFile(desc, txval) }], { checks: { sanitise: true } });
  return { text: r.output.hsn.hsn_b2b[0].user_desc, txval: r.output.hsn.hsn_b2b[0].txval, report: r.report.checks.sanitise };
}

test('sanitise keeps letters, digits, space and - / . \\ only', function () {
  var r = cleaned('V BELT: 106 SPB 1340', 1000);
  assert.strictEqual(r.text, 'V BELT 106 SPB 1340', 'colon removed, words not glued');
  assert.strictEqual(r.report.enabled, true);
  assert.strictEqual(r.report.count, 1);

  var keep = cleaned('Drive - 2.5/4 A-B', 1000);
  assert.strictEqual(keep.text, 'Drive - 2.5/4 A-B', 'allowed punctuation survives');

  var symbols = cleaned('Saddlery (Harness) & Co., Ltd. #1 @50%', 1000);
  assert.strictEqual(symbols.text, 'Saddlery Harness Co. Ltd. 1 50');
});

test('sanitise turns amounts with separators into numbers', function () {
  var a = cleaned('x', '1,234.56');
  assert.strictEqual(a.txval, 1234.56);
  var b = cleaned('x', '₹ 2,500');
  assert.strictEqual(b.txval, 2500);
  var c = cleaned('x', 'abc');
  assert.strictEqual(c.txval, 'abc', 'not a number: left for the schema to report');
});

test('sanitise is off by default and leaves data untouched', function () {
  var r = C.mergeFiles([{ name: 'a.json', json: cleanFile('V BELT: 106', '1,234.56') }], {});
  assert.strictEqual(r.report.checks.sanitise.enabled, false);
  assert.strictEqual(r.report.checks.sanitise.count, 0);
  assert.strictEqual(r.output.hsn.hsn_b2b[0].user_desc, 'V BELT: 106');
});

test('combining HSN rows does not change any total (rounding regression)', function () {
  // Rounding after the addition used to change the total: 0.005 x 3 became
  // 0.02 instead of 0.015, and 0.001 x 3 rounded away to 0. The reconciliation
  // ties to these totals, so combining rows must be exactly value-neutral.
  function row(uqc, txval, camt) {
    return { num: 1, hsn_sc: '84099911', rt: 18, txval: txval, iamt: 0, camt: camt, samt: camt, csamt: 0, uqc: uqc, qty: 1 };
  }
  var cases = [
    [row('NOS', 0.005, 0.001), row('SET', 0.005, 0.001), row('PCS', 0.005, 0.001)],
    [row('NOS', 1000.10, 90.01), row('SET', 2000.20, 180.02)],
    [row('NOS', 1234.56789, 111.111111), row('SET', 987.654321, 88.888888)],
    [row('NOS', -42786, -3850.74), row('SET', 1000, 90)],
  ];
  cases.forEach(function (rows, i) {
    var f = base({ hsn: { hsn_b2b: rows } });
    var off = C.mergeFiles([{ name: 'a.json', json: f }], {});
    var on = C.mergeFiles([{ name: 'a.json', json: f }], { checks: { hsnMerge: true } });
    ['txval', 'camt', 'samt', 'csamt', 'qty'].forEach(function (k) {
      var sum = function (r) {
        return r.output.hsn.hsn_b2b.reduce(function (a, x) { return a + Number(x[k] || 0); }, 0);
      };
      assert.strictEqual(sum(on), sum(off),
        'case ' + i + ': combining rows changed the ' + k + ' total');
    });
    assert.strictEqual(on.output.hsn.hsn_b2b.length, 1, 'case ' + i + ' should combine to one row');
  });
});

test('combining HSN rows leaves the reconciliation identical', function () {
  var f = base({
    b2b: [b2bGroup(CTIN, 'R-1', 1000, '29', 18, 180)],
    hsn: { hsn_b2b: [
      { num: 1, hsn_sc: '84099911', rt: 18, txval: 1000, iamt: 180, camt: 0, samt: 0, csamt: 0, uqc: 'NOS', qty: 1 },
      { num: 2, hsn_sc: '84099911', rt: 18, txval: 0.005, iamt: 0, camt: 0.001, samt: 0.001, csamt: 0, uqc: 'SET', qty: 1 }
    ] }
  });
  var off = C.mergeFiles([{ name: 'a.json', json: f }], {}).report.checks.reconciliation.groups;
  var on = C.mergeFiles([{ name: 'a.json', json: f }], { checks: { hsnMerge: true } }).report.checks.reconciliation.groups;
  ['registered', 'consumer', 'all'].forEach(function (id, i) {
    var a = off.filter(function (g) { return g.id === id; })[0];
    var b = on.filter(function (g) { return g.id === id; })[0];
    assert.strictEqual(b.heads.taxable.hsn, a.heads.taxable.hsn, id + ' taxable HSN total changed');
    assert.strictEqual(b.heads.taxable.diff, a.heads.taxable.diff, id + ' taxable difference changed');
    assert.strictEqual(b.balanced, a.balanced, id + ' balance changed');
  });
});

// ---------------------------------------------------------------------------
var failed = 0;
tests.forEach(function (t) {
  try {
    t.fn();
    console.log('  ok   ' + t.name);
  } catch (e) {
    failed++;
    console.log('  FAIL ' + t.name);
    console.log('       ' + (e && e.message));
  }
});
console.log('\n' + (tests.length - failed) + '/' + tests.length + ' tests passed');
process.exit(failed ? 1 : 0);
