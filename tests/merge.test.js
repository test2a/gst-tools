/*
 * Merge engine tests.  Run with:  node tests/merge.test.js
 */
'use strict';

var assert = require('assert');
var C = require('../js/gstr1-core.js');

var GSTIN = '27ZZZZZ9999Z1Z8';
var CTIN = '29YYYYY8888Y1ZJ';
var CTIN2 = '07XXXXX7777X1Z4';
var OTHER = '27VVVVV2222V1ZE';

function item(num, rt, txval, iamt, camt, samt, csamt) {
  return { num: num, itm_det: { rt: rt, txval: txval, iamt: iamt || 0, camt: camt || 0, samt: samt || 0, csamt: csamt || 0 } };
}

function base(extra) {
  return Object.assign({ gstin: GSTIN, fp: '042026', version: 'GST3.2.4' }, extra);
}

function fileA() {
  return base({
    b2b: [{
      ctin: CTIN,
      inv: [{
        inum: 'INV-001', idt: '05-04-2026', val: 118000, pos: '29', rchrg: 'N', inv_typ: 'R',
        itms: [item(1, 18, 100000, 18000), item(2, 5, 10000, 0, 500, 500)]
      }]
    }],
    b2cl: [{
      pos: '29',
      inv: [{ inum: 'B2C-001', idt: '07-04-2026', val: 236000, itms: [item(1, 18, 200000, 36000)] }]
    }],
    b2cs: [{ sply_ty: 'INTRA', pos: '27', typ: 'OE', rt: 18, txval: 10000, iamt: 0, camt: 900, samt: 900, csamt: 0 }],
    cdnr: [{
      ctin: CTIN,
      nt: [{
        ntty: 'C', nt_num: 'CN-001', nt_dt: '10-04-2026', val: 11800, pos: '29', rchrg: 'N', inv_typ: 'R',
        itms: [item(1, 18, 10000, 1800)]
      }]
    }],
    hsn: {
      hsn_b2b: [{ hsn_sc: '998314', num: 1, desc: 'IT services', uqc: 'OTH', qty: 0, rt: 18, txval: 100000, iamt: 18000, camt: 0, samt: 0, csamt: 0 }]
    },
    doc_issue: {
      doc_det: [{ doc_num: 1, docs: [{ num: 1, from: 'INV-001', to: 'INV-001', totnum: 1, cancel: 0, net_issue: 1 }] }]
    }
  });
}

// Second fragment deliberately carries only "the other half" of several records.
function fileB() {
  return base({
    b2b: [{
      ctin: CTIN,
      inv: [{
        inum: 'INV-001', idt: '05-04-2026', val: 118000, pos: '29',
        itms: [item(1, 18, 100000, 18000)]
      }, {
        inum: 'INV-002', idt: '06-04-2026', val: 59000, pos: '29', rchrg: 'N', inv_typ: 'R',
        itms: [item(1, 18, 50000, 9000)]
      }]
    }],
    b2cl: [{
      pos: '29',
      inv: [{ inum: 'B2C-001', idt: '07-04-2026', val: 236000, itms: [item(1, 18, 200000)] }]
    }],
    b2cs: [{ sply_ty: 'INTRA', pos: '27', rt: 18, txval: 5000, camt: 450, samt: 450 }],
    cdnr: [{
      ctin: CTIN,
      nt: [{
        ntty: 'C', nt_num: 'CN-001', nt_dt: '10-04-2026', val: 11800, pos: '29', rchrg: 'N', inv_typ: 'R',
        itms: [item(1, 18, 10000, 1800, 0, 0)]
      }]
    }],
    nil: { inv: [{ sply_ty: 'INTRB2C', nil_amt: 0, expt_amt: 2500, ngsup_amt: 0 }] },
    exp: [{
      exp_typ: 'WPAY',
      inv: [{ inum: 'EXP-001', idt: '08-04-2026', val: 118000, sbpcode: 'INMAA1', sbnum: 1234, sbdt: '09-04-2026', itms: [item(1, 18, 100000, 18000)] }]
    }],
    at: [{ pos: '27', sply_ty: 'INTRA', rt: 18, ad_amt: 10000, camt: 900, samt: 900 }],
    doc_issue: {
      doc_det: [{ doc_num: 1, docs: [{ num: 1, from: 'INV-001', to: 'INV-002', totnum: 2, cancel: 0, net_issue: 2 }] }]
    }
  });
}

function fileC() {
  return base({
    b2b: [{
      ctin: CTIN2,
      inv: [{ inum: 'INV-003', idt: '09-04-2026', val: 59000, pos: '07', rchrg: 'N', inv_typ: 'R', itms: [item(1, 18, 50000, 9000)] }]
    }],
    b2cs: [{ sply_ty: 'INTRA', pos: '27', typ: 'OE', rt: 18, txval: 2500, camt: 225, samt: 225 }],
    hsn: {
      hsn_b2b: [{ hsn_sc: '998314', num: 1, desc: 'IT services', uqc: 'OTH', qty: 0, rt: 18, txval: 50000, iamt: 9000, camt: 0, samt: 0, csamt: 0 }]
    },
    cdnur: [{ typ: 'B2CL', ntty: 'C', nt_num: 'CN-UR-1', nt_dt: '11-04-2026', val: 11800, pos: '29', itms: [item(1, 18, 10000, 1800)] }],
    b2ba: [{
      ctin: CTIN,
      inv: [{
        inum: 'INV-001', idt: '05-04-2026', oinum: 'INV-001', oidt: '05-04-2026', val: 118000, pos: '29', rchrg: 'N', inv_typ: 'R',
        itms: [item(1, 18, 100000, 18000)]
      }]
    }]
  });
}

var tests = [];
function test(name, fn) { tests.push({ name: name, fn: fn }); }

test('merges complementary halves of the same invoice without loss', function () {
  var r = C.mergeFiles([
    { name: 'a.json', json: fileA() },
    { name: 'b.json', json: fileB() }
  ], {});
  var inv = r.output.b2b[0].inv.filter(function (i) { return i.inum === 'INV-001'; });
  assert.strictEqual(inv.length, 1, 'INV-001 must appear once');
  assert.strictEqual(inv[0].rchrg, 'N');
  assert.strictEqual(inv[0].inv_typ, 'R');
  assert.strictEqual(inv[0].itms.length, 2, 'both line items must survive');
  assert.strictEqual(inv[0].itms[1].itm_det.camt, 500);
  assert.ok(r.validation.valid, JSON.stringify(r.validation.errors));
  assert.strictEqual(r.output.b2b[0].inv.length, 2);
});

test('collapses exact duplicate documents instead of double counting', function () {
  var r = C.mergeFiles([
    { name: 'a.json', json: fileA() },
    { name: 'copy.json', json: fileA() }
  ], {});
  assert.strictEqual(r.output.b2b[0].inv.length, 1);
  assert.strictEqual(r.output.b2cl[0].inv.length, 1);
  assert.strictEqual(r.report.sections.find(function (s) { return s.key === 'b2b'; }).duplicates, 1);
  assert.ok(r.validation.valid);
});

test('sums aggregate B2CS rows that share a key', function () {
  var r = C.mergeFiles([
    { name: 'a.json', json: fileA() },
    { name: 'b.json', json: fileB() },
    { name: 'c.json', json: fileC() }
  ], {});
  assert.strictEqual(r.output.b2cs.length, 1);
  assert.strictEqual(r.output.b2cs[0].txval, 17500);
  assert.strictEqual(r.output.b2cs[0].camt, 1575);
  assert.strictEqual(r.output.b2cs[0].samt, 1575);
  assert.strictEqual(r.output.b2cs[0].typ, 'OE');
});

test('sums HSN rows and renumbers them', function () {
  var r = C.mergeFiles([
    { name: 'a.json', json: fileA() },
    { name: 'c.json', json: fileC() }
  ], {});
  var rows = r.output.hsn.hsn_b2b;
  assert.strictEqual(rows.length, 1);
  assert.strictEqual(rows[0].txval, 150000);
  assert.strictEqual(rows[0].iamt, 27000);
  assert.strictEqual(rows[0].num, 1);
});

test('unions overlapping document-issue ranges', function () {
  var r = C.mergeFiles([
    { name: 'a.json', json: fileA() },
    { name: 'b.json', json: fileB() }
  ], {});
  var rows = r.output.doc_issue.doc_det[0].docs;
  assert.strictEqual(rows.length, 1);
  assert.strictEqual(rows[0].from, 'INV-001');
  assert.strictEqual(rows[0].to, 'INV-002');
  assert.strictEqual(rows[0].net_issue, 2);
});

test('normalises flat advance rows into the nested itms form', function () {
  var r = C.mergeFiles([{ name: 'b.json', json: fileB() }], {});
  var row = r.output.at[0];
  assert.ok(Array.isArray(row.itms));
  assert.strictEqual(row.itms[0].ad_amt, 10000);
  assert.ok(r.validation.valid, JSON.stringify(r.validation.errors));
});

test('merges flat CDNUR notes and keeps the output schema-valid', function () {
  var r = C.mergeFiles([{ name: 'c.json', json: fileC() }], {});
  assert.strictEqual(r.output.cdnur.length, 1);
  assert.strictEqual(r.output.cdnur[0].nt_num, 'CN-UR-1');
  assert.ok(r.validation.valid, JSON.stringify(r.validation.errors));
});

test('preserves amendments as a separate table', function () {
  var r = C.mergeFiles([{ name: 'c.json', json: fileC() }], {});
  assert.strictEqual(r.output.b2ba.length, 1);
  assert.strictEqual(r.output.b2ba[0].inv[0].oinum, 'INV-001');
  assert.ok(r.validation.valid);
});

test('flags different GSTINs and blocks the download', function () {
  var other = fileC();
  other.gstin = OTHER;
  var r = C.mergeFiles([
    { name: 'a.json', json: fileA() },
    { name: 'c.json', json: other }
  ], {});
  assert.ok(r.blocking);
  assert.ok(!r.ok);
  assert.ok(r.identity.conflicts.some(function (c) { return c.field === 'gstin'; }));
});

test('allows an explicit GSTIN override when files disagree', function () {
  var other = fileC();
  other.gstin = OTHER;
  var r = C.mergeFiles([
    { name: 'a.json', json: fileA() },
    { name: 'c.json', json: other }
  ], { gstin: GSTIN, fp: '042026' });
  assert.ok(!r.blocking);
  assert.strictEqual(r.output.gstin, GSTIN);
});

test('rejects an invalid date and reports the path', function () {
  var f = fileA();
  f.b2b[0].inv[0].idt = '31-02-2026';
  var r = C.mergeFiles([{ name: 'bad.json', json: f }], {});
  assert.ok(!r.validation.valid);
  assert.ok(r.report.output.validation.errors.some(function (e) { return /date/i.test(e.message); }));
});

test('strict output drops non-schema fields but keeps them in the fidelity report', function () {
  var f = fileA();
  f.b2b[0].inv[0].my_custom_field = 'keep-me-please';
  var r = C.mergeFiles([{ name: 'a.json', json: f }], {});
  assert.strictEqual(r.output.b2b[0].inv[0].my_custom_field, undefined);
  assert.ok(r.report.fidelity.nonSchemaFieldsDropped.some(function (d) {
    return d.path.indexOf('my_custom_field') !== -1;
  }));
});

test('keeps a non-schema field when strict pruning is disabled', function () {
  var f = fileA();
  f.b2b[0].inv[0].my_custom_field = 'keep-me-please';
  var r = C.mergeFiles([{ name: 'a.json', json: f }], { strict: false });
  assert.strictEqual(r.output.b2b[0].inv[0].my_custom_field, 'keep-me-please');
});

test('strips portal metadata from the upload output', function () {
  var f = fileA();
  f.b2b[0].inv[0].chksum = 'abc';
  f.b2b[0].inv[0].cflag = 'Y';
  var r = C.mergeFiles([{ name: 'a.json', json: f }], {});
  assert.strictEqual(r.output.b2b[0].inv[0].chksum, undefined);
  assert.strictEqual(r.output.b2b[0].inv[0].cflag, undefined);
  assert.ok(r.report.fidelity.portalFieldsDropped.length >= 2);
});

test('output is deterministic (stable ordering)', function () {
  var a = C.mergeFiles([{ name: 'a.json', json: fileA() }, { name: 'b.json', json: fileB() }], {});
  var b = C.mergeFiles([{ name: 'b.json', json: fileB() }, { name: 'a.json', json: fileA() }], {});
  assert.strictEqual(a.outputText, b.outputText);
});

test('all sample sections produced a schema-valid output', function () {
  var r = C.mergeFiles([
    { name: 'a.json', json: fileA() },
    { name: 'b.json', json: fileB() },
    { name: 'c.json', json: fileC() }
  ], {});
  assert.ok(r.validation.valid, JSON.stringify(r.validation.errors, null, 2));
  assert.strictEqual(r.output.b2b.length, 2);
  assert.strictEqual(r.output.b2b[0].inv.length + r.output.b2b[1].inv.length, 3);
  assert.ok(r.report.sections.length >= 8);
});

test('accepts real-world dialects and normalises them to the upload shape', function () {
  var f = {
    gstin: GSTIN.toLowerCase(), fp: 42026, version: 'GST2.2',
    b2b: [{
      ctin: CTIN.toLowerCase(),
      inv: [{
        inum: 'INV-100', idt: '2026-04-05', val: '1180.00', pos: 29, rchrg: 'n', inv_typ: 'r',
        itms: [{ num: '1', itm_det: { rt: '18', txval: '1000', iamt: '180', camt: '0', samt: '0', csamt: '0' } }]
      }]
    }],
    cdnr: [{ ctin: CTIN, ntty: 'C', nt_num: 'CN-9', nt_dt: '06/04/2026', val: 590, pos: '29', rchrg: 'N', inv_typ: 'R', itms: [item(1, 18, 500, 90)] }],
    nil: [{ sply_ty: 'INTRB2C', nil_amt: 0, expt_amt: 700, ngsup_amt: 0 }],
    hsn: [{ hsn_sc: 998314, num: '1', desc: 'Services', uqc: 'oth', qty: 0, rt: 18, txval: 1000, iamt: 180, camt: 0, samt: 0, csamt: 0 }],
    at: [{ pos: 27, sply_ty: 'intra', rt: 18, adv: 1000 }]
  };
  var r = C.mergeFiles([{ name: 'dialect.json', json: f }], {});
  assert.ok(r.validation.valid, JSON.stringify(r.validation.errors, null, 2));
  assert.strictEqual(r.output.gstin, GSTIN);
  assert.strictEqual(r.output.fp, '042026');
  assert.strictEqual(r.output.b2b[0].inv[0].idt, '05-04-2026');
  assert.strictEqual(r.output.b2b[0].inv[0].rchrg, 'N');
  assert.strictEqual(r.output.b2b[0].inv[0].inv_typ, 'R');
  assert.strictEqual(r.output.b2b[0].inv[0].val, 1180);
  assert.strictEqual(r.output.cdnr[0].nt[0].nt_num, 'CN-9');
  assert.strictEqual(r.output.cdnr[0].nt[0].nt_dt, '06-04-2026');
  assert.ok(Array.isArray(r.output.nil.inv));
  assert.ok(Array.isArray(r.output.hsn.data));
  assert.strictEqual(r.output.hsn.data[0].hsn_sc, '998314');
  assert.strictEqual(r.output.at[0].itms[0].ad_amt, 1000);
});

test('blocks when the supplier GSTIN is missing', function () {
  var f = fileA();
  delete f.gstin;
  var r = C.mergeFiles([{ name: 'nogstin.json', json: f }], {});
  assert.ok(r.blocking);
  assert.ok(!r.validation.valid);
  assert.ok(r.identity.conflicts.some(function (c) { return c.field === 'gstin'; }));
});

test('accepts a GSTR-1 wrapper object', function () {
  var r = C.mergeFiles([{ name: 'wrapped.json', json: { gstr1: fileA() } }], {});
  assert.strictEqual(r.output.gstin, GSTIN);
  assert.ok(r.validation.valid);
});

test('does not count first-seen groups as completed fields', function () {
  var a = base({ b2b: [{ ctin: CTIN, inv: [{ inum: 'A-1', idt: '01-04-2026', val: 1180, pos: '29', rchrg: 'N', inv_typ: 'R', itms: [item(1, 18, 1000, 180)] }] }] });
  var b = base({ b2b: [{ ctin: CTIN2, inv: [{ inum: 'B-1', idt: '02-04-2026', val: 590, pos: '07', rchrg: 'N', inv_typ: 'R', itms: [item(1, 18, 500, 90)] }] }] });
  var r = C.mergeFiles([{ name: 'a.json', json: a }, { name: 'b.json', json: b }], {});
  assert.strictEqual(r.report.stats.fieldsCompleted, 0);
  assert.strictEqual(r.report.sections.find(function (s) { return s.key === 'b2b'; }).filled, 0);
});

test('preserves a blank HSN code with a warning instead of inventing one', function () {
  var f = fileA();
  f.hsn.hsn_b2c = [{ hsn_sc: '', num: 1, desc: '', uqc: 'NOS', qty: 1, rt: 18, txval: 100, iamt: 0, camt: 9, samt: 9, csamt: 0 }];
  var r = C.mergeFiles([{ name: 'blank-hsn.json', json: f }], {});
  assert.ok(r.validation.valid, JSON.stringify(r.validation.errors));
  assert.strictEqual(r.output.hsn.hsn_b2c[0].hsn_sc, '');
  assert.ok(r.validation.warnings.some(function (w) { return w.keyword === 'hsn'; }));
});

test('wraps single-object array sections instead of dropping them', function () {
  var f = base({
    b2cs: { sply_ty: 'INTRA', pos: '27', typ: 'OE', rt: 18, txval: 1000, camt: 90, samt: 90 },
    at: { pos: '27', sply_ty: 'INTRA', rt: 18, ad_amt: 1000, camt: 90, samt: 90 }
  });
  var r = C.mergeFiles([{ name: 'single.json', json: f }], {});
  assert.strictEqual(r.output.b2cs.length, 1);
  assert.strictEqual(r.output.at.length, 1);
  assert.strictEqual(r.output.at[0].itms[0].ad_amt, 1000);
  assert.strictEqual(r.output.b2cs[0].txval, 1000);
});

test('ignores unsafe object keys and does not pollute prototypes', function () {
  var raw = '{"gstin":"' + GSTIN + '","fp":"042026","b2cs":[{"sply_ty":"INTRA","pos":"27","rt":18,"txval":1000,"__proto__":"x","constructor":"y"}]}';
  var r = C.mergeFiles([{ name: 'proto.json', json: raw }], {});
  assert.strictEqual(Object.prototype.count, undefined);
  assert.strictEqual(Object.prototype.types, undefined);
  assert.ok(r.validation.valid);
  assert.strictEqual(r.output.b2cs.length, 1);
});

test('document range zero-padding is independent of file order', function () {
  function doc(from, to) {
    return base({ doc_issue: { doc_det: [{ doc_num: 1, docs: [{ num: 1, from: from, to: to, totnum: 5, cancel: 0, net_issue: 5 }] }] } });
  }
  var a = C.mergeFiles([{ name: 'a.json', json: doc('001', '005') }, { name: 'b.json', json: doc('1', '5') }], {});
  var b = C.mergeFiles([{ name: 'b.json', json: doc('1', '5') }, { name: 'a.json', json: doc('001', '005') }], {});
  assert.strictEqual(a.outputText, b.outputText);
  assert.strictEqual(a.output.doc_issue.doc_det[0].docs[0].from, '001');
});

test('treats reordered line items as the same invoice', function () {
  var a = base({ b2b: [{ ctin: CTIN, inv: [{ inum: 'INV-SW', idt: '05-04-2026', val: 2360, pos: '29', rchrg: 'N', inv_typ: 'R', itms: [item(1, 18, 1000, 180), item(2, 12, 1000, 120)] }] }] });
  var b = base({ b2b: [{ ctin: CTIN, inv: [{ inum: 'INV-SW', idt: '05-04-2026', val: 2360, pos: '29', rchrg: 'N', inv_typ: 'R', itms: [item(1, 12, 1000, 120), item(2, 18, 1000, 180)] }] }] });
  var r = C.mergeFiles([{ name: 'a.json', json: a }, { name: 'b.json', json: b }], {});
  assert.strictEqual(r.output.b2b[0].inv.length, 1);
  assert.strictEqual(r.report.fidelity.conflictCount, 0);
  assert.strictEqual(r.output.b2b[0].inv[0].itms.length, 2);
});

test('completes a missing HSN UQC from another file', function () {
  var a = base({ hsn: { hsn_b2b: [{ hsn_sc: '998314', num: 1, desc: 'svc', uqc: 'OTH', qty: 0, rt: 18, txval: 1000, iamt: 180 }] } });
  var b = base({ hsn: { hsn_b2b: [{ hsn_sc: '998314', num: 1, desc: 'svc', qty: 0, rt: 18, txval: 2000, iamt: 360 }] } });
  var r = C.mergeFiles([{ name: 'a.json', json: a }, { name: 'b.json', json: b }], {});
  assert.strictEqual(r.output.hsn.hsn_b2b.length, 1);
  assert.strictEqual(r.output.hsn.hsn_b2b[0].uqc, 'OTH');
  assert.strictEqual(r.output.hsn.hsn_b2b[0].txval, 3000);
});

test('three summary rows on one key are all added (no running-total collision)', function () {
  function b2cs(v) {
    return base({ b2cs: [{ sply_ty: 'INTRA', pos: '27', typ: 'OE', rt: 18, txval: v, camt: v * 0.09, samt: v * 0.09 }] });
  }
  var r = C.mergeFiles([
    { name: 'a.json', json: b2cs(100) },
    { name: 'b.json', json: b2cs(200) },
    { name: 'c.json', json: b2cs(400) },
    { name: 'd.json', json: b2cs(1000) }
  ], {});
  assert.strictEqual(r.output.b2cs.length, 1);
  assert.strictEqual(r.output.b2cs[0].txval, 1700);
});

test('adds cancellations across disjoint document ranges', function () {
  function doc(from, to, totnum, cancel) {
    return base({ doc_issue: { doc_det: [{ doc_num: 1, docs: [{ num: 1, from: from, to: to, totnum: totnum, cancel: cancel, net_issue: totnum - cancel }] }] } });
  }
  var r = C.mergeFiles([
    { name: 'a.json', json: doc('INV-001', 'INV-005', 5, 2) },
    { name: 'b.json', json: doc('INV-006', 'INV-010', 5, 3) }
  ], {});
  var row = r.output.doc_issue.doc_det[0].docs[0];
  assert.strictEqual(row.from, 'INV-001');
  assert.strictEqual(row.to, 'INV-010');
  assert.strictEqual(row.totnum, 10);
  assert.strictEqual(row.cancel, 5);
  assert.strictEqual(row.net_issue, 5);
});

test('accepts a core string with a BOM', function () {
  var r = C.mergeFiles([{ name: 'bom.json', json: '\uFEFF' + JSON.stringify(fileA()) }], {});
  assert.ok(r.validation.valid);
  assert.strictEqual(r.output.gstin, GSTIN);
});

test('flags HSN codes shorter than the turnover-implied length', function () {
  var f = fileA();
  f.hsn.hsn_b2b[0].hsn_sc = '9983';
  f.hsn.hsn_b2c = [{ hsn_sc: '99', num: 1, desc: 'svc', uqc: 'OTH', qty: 0, rt: 18, txval: 100, camt: 9, samt: 9 }];
  var r = C.mergeFiles([{ name: 'a.json', json: f }], { turnover: 60000000 });
  assert.strictEqual(r.report.checks.hsn.requiredLength, 6);
  assert.ok(r.report.checks.hsn.invalidCount >= 1);
  assert.ok(!r.checksClear);
  // Bypassing the HSN check must leave no HSN findings, even though this file
  // legitimately fails the ledger and document checks too.
  var off = C.mergeFiles([{ name: 'a.json', json: f }], { turnover: 60000000, checks: { hsn: false } });
  assert.strictEqual(off.report.checks.hsn.enabled, false);
  assert.strictEqual(off.report.checks.hsn.invalidCount, 0);
});

test('flags documents without a Table 13 range', function () {
  var f = fileA();
  var r = C.mergeFiles([{ name: 'a.json', json: f }], {});
  var missing = r.report.checks.documents.missing.map(function (m) { return m.kind; });
  assert.ok(missing.indexOf('cdnr') !== -1, 'credit note without doc range must be flagged');
});

test('reconciles ledger against the HSN summary by taxable value', function () {
  var a = base({ b2b: [{ ctin: CTIN, inv: [{ inum: 'R-1', idt: '05-04-2026', val: 1180, pos: '29', rchrg: 'N', inv_typ: 'R', itms: [item(1, 18, 1000, 180)] }] }],
    hsn: { hsn_b2b: [{ hsn_sc: '998314', num: 1, desc: 'svc', uqc: 'OTH', qty: 0, rt: 18, txval: 1000, iamt: 180 }] } });
  var ok = C.mergeFiles([{ name: 'a.json', json: a }], {});
  assert.ok(ok.report.checks.reconciliation.groups.filter(function (g) { return g.id === 'registered'; })[0].balanced);

  var b = base({ b2b: [{ ctin: CTIN, inv: [{ inum: 'R-2', idt: '05-04-2026', val: 1180, pos: '29', rchrg: 'N', inv_typ: 'R', itms: [item(1, 18, 1000, 180)] }] }],
    hsn: { hsn_b2b: [{ hsn_sc: '998314', num: 1, desc: 'svc', uqc: 'OTH', qty: 0, rt: 18, txval: 800, iamt: 144 }] } });
  var bad = C.mergeFiles([{ name: 'b.json', json: b }], {});
  var g = bad.report.checks.reconciliation.groups.filter(function (x) { return x.id === 'registered'; })[0];
  assert.ok(!g.balanced);
  assert.strictEqual(g.diff.taxable, -200);
});

test('lists duplicate document numbers and removes the copy the user picks', function () {
  var a = base({ b2b: [{ ctin: CTIN, inv: [{ inum: 'DUP-1', idt: '05-04-2026', val: 1180, pos: '29', rchrg: 'N', inv_typ: 'R', itms: [item(1, 18, 1000, 180)] }] }] });
  var b = base({ b2b: [{ ctin: CTIN2, inv: [{ inum: 'DUP-1', idt: '05-04-2026', val: 590, pos: '07', rchrg: 'N', inv_typ: 'R', itms: [item(1, 18, 500, 90)] }] }] });
  var r = C.mergeFiles([{ name: 'a.json', json: a }, { name: 'b.json', json: b }], {});
  assert.strictEqual(r.report.checks.duplicates.count, 1);
  var kept = r.output.b2b.map(function (g) { return g.ctin; });
  var toRemove = kept[0];
  var r2 = C.mergeFiles([{ name: 'a.json', json: a }, { name: 'b.json', json: b }],
    { duplicateRemovals: [{ section: 'b2b', inum: 'DUP-1', ctin: toRemove }] });
  assert.strictEqual(r2.report.checks.duplicates.removed, 1);
  assert.strictEqual(r2.output.b2b.length, 1);
  assert.strictEqual(r2.report.edits.duplicatesRemoved, 1);
  assert.strictEqual(r2.output.b2b.length, 1);
  assert.ok(r2.validation.valid);
});

test('applies user edits and re-validates', function () {
  var f = fileA();
  var r = C.mergeFiles([{ name: 'a.json', json: f }],
    { edits: [{ path: '$.b2b[0].inv[0].inum', value: 'EDITED-1' }] });
  assert.strictEqual(r.output.b2b[0].inv[0].inum, 'EDITED-1');
  assert.strictEqual(r.report.edits.applied, 1);
});

test('records a user-overridden identity in the report', function () {
  var other = fileC();
  other.gstin = OTHER;
  var r = C.mergeFiles([{ name: 'a.json', json: fileA() }, { name: 'c.json', json: other }], { gstin: GSTIN, fp: '042026' });
  assert.ok(r.report.identity.overridden.gstin);
  assert.strictEqual(r.report.identity.overridden.chosen.gstin, GSTIN);
});

test('HSN codes that lost their leading zero are restored when merging JSON', function () {
  var doc = fileA();
  doc.hsn = { hsn_b2b: [{ hsn_sc: 2044300, num: 1, desc: 'Harvested fish', uqc: 'KGS', qty: 5, rt: 5, txval: 100, iamt: 5, camt: 0, samt: 0, csamt: 0 }] };
  var r = C.mergeFiles([{ name: 'a.json', json: doc }], {});
  assert.strictEqual(r.output.hsn.hsn_b2b[0].hsn_sc, '02044300');
});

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
