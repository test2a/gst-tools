/*
 * GSTR-9 HSN engine tests.  Run with:  node tests/hsn.test.js
 *
 * Covers the import path (JSON, CSV and Excel-shaped rows), the portal match
 * (HSN master, UQC master, service / goods rules, digit length), the rate
 * arithmetic shared with the merger, the edit operations, and the export
 * shape. All data is synthetic.
 */
'use strict';

var assert = require('assert');
var fs = require('fs');
var path = require('path');
var H = require('../js/gstr9-hsn.js');
var C = require('../js/gstr1-core.js');
var M = require('../js/masters.js');
var X = require('../js/gst-xlsx.js');
var Cols = require('../js/gst-columns.js');

var tests = [];
function test(name, fn) { tests.push({ name: name, fn: fn }); }

function row(extra) {
  var base = H.blankRow();
  return Object.assign(base, extra || {});
}

// ---------------------------------------------------------------------------
// HSN / SAC master and UQC
// ---------------------------------------------------------------------------

test('HSN/SAC master answers goods, services and unknown codes', function () {
  assert.strictEqual(M.codeType('84713010'), 'goods');
  assert.strictEqual(M.codeType('847130'), 'goods');
  assert.strictEqual(M.codeType('0101'), 'goods');
  assert.strictEqual(M.codeType('998314'), 'services');
  assert.strictEqual(M.codeType('9983'), 'services');
  // A 99 code is a service only when the master actually holds it. 996591
  // starts with 99 but is not in the list, and the portal rejects it.
  assert.strictEqual(M.codeType('996591'), null, '996591 is not in the master');
  assert.strictEqual(M.codeType('9999999999'), null, 'starting 99 does not make a code valid');
  assert.strictEqual(M.codeType('123456'), null, 'a code the master never had is unknown');
  assert.strictEqual(M.codeType(''), null);
  assert.ok(M.codeCount > 20000, 'the master carries the full portal list');
});

test('an unknown service code is flagged as wrong HSN, and offers valid codes under its heading', function () {
  var r = H.checkRow(row({ hsn_sc: '996591', uqc: 'NA', rt: 18, txval: 50, iamt: 9 }));
  assert.strictEqual(r.severity, 'error');
  assert.ok(r.issues.some(function (i) { return i.code === 'hsn-unknown'; }));
  var opts = H.repairOptions('996591', 6);
  assert.ok(opts.parent.indexOf('9965') !== -1);
  assert.ok(opts.sibling.length > 0 && opts.sibling.every(function (c) { return M.isValidCode(c); }),
    'valid 6-digit codes under the 9965 heading are offered');
});

test('UQC master: all 46 portal codes including NA and OTH, and a spreadsheet alias folds', function () {
  assert.strictEqual(M.UQC.length, 46);
  assert.ok(M.uqcValid('NA'));
  assert.ok(M.uqcValid('OTH'), 'OTH is the portal code for "no suitable unit"');
  assert.ok(M.uqcValid('KGS'));
  assert.ok(!Object.prototype.hasOwnProperty.call(M.UQC_SET, 'KILO'), 'a spreadsheet word is an alias in the map, not a portal code');
  assert.strictEqual(M.normalizeUqc(' kg '), 'KGS');
  assert.strictEqual(M.normalizeUqc('pcs'), 'PCS');
  assert.strictEqual(M.normalizeUqc('Pkt'), 'PAC');
  assert.strictEqual(M.normalizeUqc('n/a'), 'NA');
  assert.strictEqual(M.uqcDesc('kgs'), 'KILOGRAMS');
});

test('header aliases map the likely export names onto one field', function () {
  assert.strictEqual(Cols.canonical('Taxable Value (₹)'), 'taxable');
  assert.strictEqual(Cols.canonical('TXVAL'), 'taxable');
  assert.strictEqual(Cols.canonical('GST Rate'), 'rate');
  assert.strictEqual(Cols.canonical('UOM'), 'uqc');
  assert.strictEqual(Cols.canonical('SGST/UTGST'), 'sgst');
  assert.strictEqual(Cols.canonical('HSN/SAC Code'), 'hsn');
  assert.strictEqual(Cols.canonical('Some Other Column'), null);
});

// ---------------------------------------------------------------------------
// Row checks
// ---------------------------------------------------------------------------

test('a clean goods row and a clean service row pass', function () {
  var g = H.checkRow(row({ hsn_sc: '84713010', uqc: 'NOS', qty: 3, rt: 18, txval: 1000, iamt: 180 }));
  assert.strictEqual(g.severity, 'ok', g.issues.map(function (i) { return i.message; }).join(' '));
  var s = H.checkRow(row({ hsn_sc: '998314', uqc: 'NA', rt: 18, txval: 1000, camt: 90, samt: 90 }));
  assert.strictEqual(s.severity, 'ok');
  assert.strictEqual(s.service, true);
});

test('service / goods and UQC rules follow the portal', function () {
  var svcNa = H.checkRow(row({ hsn_sc: '998314', uqc: 'OTH', rt: 18, txval: 100, camt: 9, samt: 9 }));
  assert.strictEqual(svcNa.severity, 'error');
  assert.ok(svcNa.issues.some(function (i) { return i.code === 'uqc-service'; }));

  var goodNa = H.checkRow(row({ hsn_sc: '84713010', uqc: 'NA', rt: 18, txval: 100, iamt: 18 }));
  assert.ok(goodNa.issues.some(function (i) { return i.code === 'uqc-goods'; }));

  var missing = H.checkRow(row({ hsn_sc: '84713010' }));
  assert.ok(missing.issues.some(function (i) { return i.code === 'uqc-missing'; }));
  var invalid = H.checkRow(row({ hsn_sc: '84713010', uqc: 'XYZ' }));
  assert.ok(invalid.issues.some(function (i) { return i.code === 'uqc-invalid'; }));
});

test('an unknown HSN and an unknown 99 code', function () {
  var unknown = H.checkRow(row({ hsn_sc: '123456', uqc: 'OTH' }));
  assert.ok(unknown.issues.some(function (i) { return i.code === 'hsn-unknown'; }));
});

test('the digit requirement follows the turnover', function () {
  var r4 = row({ hsn_sc: '8471', uqc: 'NOS' });
  assert.ok(H.checkRow(r4, { requiredLength: 0 }).issues.every(function (i) { return i.code !== 'hsn-short'; }));
  var short6 = H.checkRow(r4, { requiredLength: 6 });
  assert.ok(short6.issues.some(function (i) { return i.code === 'hsn-short'; }), '4 digits fail the 6-digit rule');
  var short4 = H.checkRow(row({ hsn_sc: '84', uqc: 'NOS' }), { requiredLength: 4 });
  assert.ok(short4.issues.some(function (i) { return i.code === 'hsn-short'; }));
  assert.strictEqual(H.requiredLength(60000000), 6);
  assert.strictEqual(H.requiredLength(20000000), 4);
  assert.strictEqual(H.requiredLength(10000000), null);
});

test('a non-numeric HSN is reported, not silently dropped', function () {
  var r = H.checkRow(row({ hsn_sc: '84AB', uqc: 'NOS' }));
  assert.ok(r.issues.some(function (i) { return i.code === 'hsn-nonnumeric'; }));
});

// ---------------------------------------------------------------------------
// Rate arithmetic — must agree with the merger's own check
// ---------------------------------------------------------------------------

test('the GSTR-9 rate arithmetic agrees with the merger, row for row', function () {
  var cases = [
    { txval: 1000, rt: 18, iamt: 180 },
    { txval: 1000, rt: 18, iamt: 179.99 },
    { txval: 1000, rt: 18, iamt: 200 },
    { txval: 1000, rt: 18, camt: 90, samt: 90 },
    { txval: 1000, rt: 18, camt: 90, samt: 89.5 },
    { txval: 1000, rt: 18, iamt: 90, camt: 45, samt: 45 },
    { txval: 1000, rt: 18, iamt: 90, camt: 44, samt: 44 },
    { txval: 1000, rt: 18, iamt: 2000, camt: 1, samt: 1 },
    { txval: 1000, rt: 0 },
    { txval: 1000, rt: 0, iamt: 10 },
    { txval: 0, rt: 18, iamt: 0 },
    { txval: 123456.78, rt: 12, iamt: 14814.81 },
    { txval: -500, rt: 5, iamt: -25 }
  ];
  cases.forEach(function (c) {
    var theirs = C.__checkHsnRate ? C.__checkHsnRate(c) : null;
    if (!theirs) return; // cross-check only when the merger exposes it
    var mine = H.rateCheck(c);
    assert.strictEqual(mine.severity, theirs.severity, 'severity ' + JSON.stringify(c));
    assert.strictEqual(mine.mode, theirs.mode, 'mode ' + JSON.stringify(c));
    assert.strictEqual(mine.expectIgst, theirs.expectIgst, 'igst ' + JSON.stringify(c));
    assert.strictEqual(mine.expectCgst, theirs.expectCgst, 'cgst ' + JSON.stringify(c));
  });
});

test('a nil-rated row (0% with no tax) is valid, not a rate difference', function () {
  var r = row({ hsn_sc: '7308', uqc: 'SET', rt: 0, txval: 660 });
  var cr = H.checkRow(r);
  assert.strictEqual(cr.severity, 'ok', 'a 0% exempt supply is a legitimate row');
  assert.ok(!cr.issues.some(function (i) { return i.code === 'rate-warning' || i.code === 'rate'; }));
  assert.strictEqual(H.filterRows([Object.assign({}, r, { id: 'x' })], 'rateDiff', { requiredLength: 0 }).length, 0);
  // rateCheck itself is shared with the merger and still reports the nil-rate case.
  assert.strictEqual(H.rateCheck(r).severity, 'warning');
  // A 0 rate WITH tax is still flagged, and belongs in "0 rate with tax".
  var withTax = row({ hsn_sc: '7308', uqc: 'SET', rt: 0, txval: 660, iamt: 118.8 });
  var cr2 = H.checkRow(withTax);
  assert.ok(cr2.issues.some(function (i) { return i.code === 'rate-zero-tax'; }));
  assert.strictEqual(H.filterRows([Object.assign({}, withTax, { id: 'y' })], 'zeroRate', { requiredLength: 0 }).length, 1);
});

test('the rate arithmetic still catches real defects on its own', function () {
  assert.strictEqual(H.rateCheck({ txval: 1000, rt: 18, iamt: 180 }).severity, 'ok');
  assert.strictEqual(H.rateCheck({ txval: 1000, rt: 18, iamt: 185 }).severity, 'error');
  assert.strictEqual(H.rateCheck({ txval: 1000, rt: 18, camt: 90, samt: 90 }).severity, 'ok');
  assert.strictEqual(H.rateCheck({ txval: 1000, rt: 18, camt: 90, samt: 80 }).severity, 'error');
  assert.strictEqual(H.rateCheck({ txval: 1000, rt: 0 }).severity, 'warning');
  var mixed = H.rateCheck({ txval: 1000, rt: 18, iamt: 90, camt: 45, samt: 45 });
  assert.strictEqual(mixed.mode, 'mixed');
  assert.strictEqual(mixed.igstTaxable, 500);
  assert.strictEqual(mixed.cgstSgstTaxable, 500);
});

// ---------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------

var CSV_TEXT = [
  'HSN Code,Description,UOM,Qty,GST Rate,Taxable Value (\u20b9),IGST,CGST,SGST,Total',
  '84713010,Laptops,NOS,12,18,"6,00,000.50","1,08,000.09",0,0,"7,08,000"',
  '998314,IT services,NA,0,18,100000,0,9000,9000,0',
  '84713010,Laptops again,pcs,5,18,1000,180,0,0,0',
  'Total,,,,,701000.5,108180.09,9000,9000,0'
].join('\r\n');

test('a CSV paste maps its heads, cleans amounts and skips the totals row', function () {
  var imp = H.parseImport({ kind: 'table', rows: X.parseCsvText(CSV_TEXT) });
  assert.strictEqual(imp.report.headerFound, true);
  assert.strictEqual(imp.report.rowsIn, 4);
  assert.strictEqual(imp.report.skipped, 1, 'the Total line is not an entry');
  // "Total" is a totals column, not one of ours: ignored, not reported.
  assert.deepStrictEqual(imp.report.unknownHeads, []);
  assert.deepStrictEqual(imp.report.ignoredHeads, ['Total']);
  assert.strictEqual(imp.rows.length, 3);
  assert.strictEqual(imp.rows[0].txval, 600000.5);
  assert.strictEqual(imp.rows[0].iamt, 108000.09);
  assert.strictEqual(imp.rows[0].uqc, 'NOS');
  assert.strictEqual(imp.rows[1].uqc, 'NA');
  assert.strictEqual(imp.rows[2].uqc, 'PCS', 'PCS is a real code, used as written');
});

test('tab-separated paste from Excel splits on tabs', function () {
  var tsv = 'HSN\tUQC\tRate\tTaxable\n84713010\tNOS\t18\t1000\n998314\tNA\t18\t500\n';
  var rows = X.parseCsvText(tsv);
  assert.deepStrictEqual(rows[0], ['HSN', 'UQC', 'Rate', 'Taxable']);
  var imp = H.parseImport({ kind: 'table', rows: rows });
  assert.strictEqual(imp.rows.length, 2);
  assert.strictEqual(imp.rows[1].hsn_sc, '998314');
});

test('a pasted block with a title line above the header still finds the header', function () {
  var rows = [['HSN wise summary for FY 2025-26'], [], ['HSN/SAC', 'UQC', 'Rate', 'Taxable Value', 'IGST'], ['84713010', 'NOS', '18', '1000', '180']];
  var imp = H.parseImport({ kind: 'table', rows: rows });
  assert.strictEqual(imp.report.headerRow, 3);
  assert.strictEqual(imp.rows.length, 1);
});

test('JSON: a bare array, a GSTR-9 shaped document and an offline-tool key', function () {
  var bare = H.parseImport({ kind: 'json', text: JSON.stringify([{ hsn_sc: '84713010', uqc: 'NOS', rt: 18, txval: 1000, iamt: 180 }]) });
  assert.strictEqual(bare.rows.length, 1);
  assert.strictEqual(bare.rows[0].iamt, 180);

  var doc = H.parseImport({ kind: 'json', text: JSON.stringify({ gstin: '27AAAAA1111A1Z1', hsn_outward: [{ hsn_sc: '998314', uqc: 'NA', rt: 18, txval: 500, camt: 45, samt: 45 }] }) });
  assert.strictEqual(doc.rows.length, 1);
  assert.strictEqual(doc.rows[0].camt, 45);

  var nested = H.parseImport({ kind: 'json', text: JSON.stringify({ hsn: { data: [{ hsn_sc: '847130', uqc: 'NOS', rt: 12, txval: 100, iamt: 12 }] } }) });
  assert.strictEqual(nested.rows.length, 1);

  var spread = H.parseImport({ kind: 'json', text: JSON.stringify([{ HSN: 84713010, UOM: 'nos', 'GST Rate': '18%', 'Taxable Value': '\u20b91,000' }]) });
  assert.strictEqual(spread.rows[0].hsn_sc, '84713010');
  assert.strictEqual(spread.rows[0].uqc, 'NOS');
  assert.strictEqual(spread.rows[0].rt, 18);
  assert.strictEqual(spread.rows[0].txval, 1000);
});

test('a numeric HSN that Excel stored as a number keeps its digits', function () {
  var rows = [['HSN', 'UQC', 'Rate', 'Taxable'], [84713010, 'NOS', 18, 1000]];
  var imp = H.parseImport({ kind: 'table', rows: rows });
  assert.strictEqual(imp.rows[0].hsn_sc, '84713010');
});

test('invalid JSON fails loudly, with a readable message', function () {
  assert.throws(function () { H.parseImport({ kind: 'json', text: '{not json' }); }, /Not valid JSON/);
});

// ---------------------------------------------------------------------------
// Table validation: duplicates
// ---------------------------------------------------------------------------

test('two rows on the same code + UQC + rate are a portal duplicate', function () {
  var rows = H.withIds([
    row({ hsn_sc: '84713010', uqc: 'NOS', rt: 18, txval: 1000, iamt: 180 }),
    row({ hsn_sc: '84713010', uqc: 'NOS', rt: 18, txval: 500, iamt: 90 }),
    row({ hsn_sc: '84713010', uqc: 'NOS', rt: 12, txval: 500, iamt: 60 })
  ], 1);
  var v = H.validate(rows, { requiredLength: 6 });
  assert.strictEqual(v.duplicateCount, 1);
  assert.strictEqual(v.errorRows, 2);
  assert.ok(v.results[0].issues.some(function (i) { return i.code === 'duplicate'; }));
  assert.ok(v.results[1].issues.some(function (i) { return i.code === 'duplicate' && i.quiet; }), 'the second row repeats the finding without being counted twice');
  assert.ok(!v.results[2].issues.some(function (i) { return i.code === 'duplicate'; }), 'a different rate is a different line');
});

test('combine adds quantity and every head, and keeps one description', function () {
  var rows = [
    row({ id: 'a', hsn_sc: '84713010', uqc: 'NOS', rt: 18, qty: 2, txval: 100, iamt: 18 }),
    row({ id: 'b', hsn_sc: '84713010', uqc: 'NOS', rt: 18, qty: 3, txval: 200, iamt: 36 })
  ];
  var out = H.combineRows(rows);
  assert.strictEqual(out.removed, 1);
  assert.strictEqual(out.rows.length, 1);
  assert.strictEqual(out.rows[0].qty, 5);
  assert.strictEqual(out.rows[0].txval, 300);
  assert.strictEqual(out.rows[0].iamt, 54);
  assert.strictEqual(H.validate(out.rows).duplicateCount, 0);
});

test('combine across UQC keeps the portal rule (code + UQC + rate)', function () {
  var rows = [
    row({ id: 'a', hsn_sc: '84713010', uqc: 'NOS', rt: 18, txval: 100, iamt: 18 }),
    row({ id: 'b', hsn_sc: '84713010', uqc: 'SET', rt: 18, txval: 100, iamt: 18 })
  ];
  var out = H.combineRows(rows);
  assert.strictEqual(out.rows.length, 2, 'different UQC is two lines, as the portal holds them');
});

// ---------------------------------------------------------------------------
// Edit operations
// ---------------------------------------------------------------------------

test('edit, add, duplicate, move, split and remove keep ids stable', function () {
  var rows = H.withIds([row({ hsn_sc: '84713010', uqc: 'NOS', rt: 18, txval: 100, iamt: 18 })], 1);
  var id = rows[0].id;
  rows = H.updateRow(rows, id, { txval: '1,250.50', uqc: 'kgs' });
  assert.strictEqual(rows[0].txval, 1250.5);
  assert.strictEqual(rows[0].uqc, 'KGS');
  rows = H.addRow(rows);
  assert.strictEqual(rows.length, 2);
  assert.strictEqual(rows[1].hsn_sc, '');
  rows = H.duplicateRow(rows, id);
  assert.strictEqual(rows.length, 3);
  assert.strictEqual(rows[1].hsn_sc, '84713010');
  assert.notStrictEqual(rows[1].id, id);
  rows = H.splitRow(rows, id);
  assert.strictEqual(rows.length, 4);
  var last = rows[rows.length - 1].id;
  rows = H.moveRow(rows, last, -10);
  assert.strictEqual(rows[0].id, last);
  rows = H.removeRow(rows, rows[0].id);
  assert.strictEqual(rows.length, 3);
});

test('total is the plain sum, to the paisa', function () {
  var t = H.totals([
    row({ txval: 100.1, iamt: 18.02 }),
    row({ txval: 200.2, camt: 18.02, samt: 18.02 })
  ]);
  assert.strictEqual(t.txval, 300.3);
  assert.strictEqual(t.iamt, 18.02);
  assert.strictEqual(t.camt, 18.02);
  assert.strictEqual(t.value, 354.36, 'the value total is rounded to paise like every other head');
});

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

test('the upload row is the portal shape, with no internal id', function () {
  var rows = H.withIds([row({ hsn_sc: ' 84713010 ', uqc: 'nos', rt: '18', txval: '1000.005', iamt: '180.001', desc: 'x' })], 1);
  var up = H.toUploadRow(rows[0]);
  assert.strictEqual(up.hsn_sc, '84713010');
  assert.strictEqual(up.uqc, 'NOS');
  assert.strictEqual(up.rt, 18);
  assert.strictEqual(up.txval, 1000.01);
  assert.strictEqual(up.iamt, 180);
  assert.strictEqual(up.id, undefined);
  assert.strictEqual(up.desc, undefined);
  var keys = Object.keys(up);
  assert.ok(keys.indexOf('txval') < keys.indexOf('rt'), 'JSON has taxable before rate');
});

test('CSV and JSON outputs put taxable before rate', function () {
  var rows = H.withIds([row({ hsn_sc: '7308', uqc: 'SET', rt: 18, txval: 1000, iamt: 180 })], 1);
  var csv = H.exportCsv(rows);
  var head = csv.split('\r\n')[0].split(',');
  assert.ok(head.indexOf('Taxable value') < head.indexOf('Rate'), 'CSV header taxable before rate');
  var line = csv.split('\r\n')[1].split(',');
  assert.strictEqual(line[4], '1000');
  assert.strictEqual(line[5], '18');
});

test('CSV export round-trips through the importer', function () {
  var rows = H.withIds([
    row({ hsn_sc: '84713010', desc: 'Laptops, 14"', uqc: 'NOS', qty: 2, rt: 18, txval: 1000, iamt: 180 }),
    row({ hsn_sc: '998314', desc: 'IT services', uqc: 'NA', rt: 18, txval: 500, camt: 45, samt: 45 })
  ], 1);
  var csv = H.exportCsv(rows);
  var back = H.parseImport({ kind: 'table', rows: X.parseCsvText(csv) });
  assert.strictEqual(back.rows.length, 2);
  assert.strictEqual(back.rows[0].desc, 'Laptops, 14"');
  assert.strictEqual(back.rows[0].txval, 1000);
  assert.strictEqual(back.rows[1].uqc, 'NA');
});

// ---------------------------------------------------------------------------
// Excel reader (a real workbook file, written here so the test needs no fixture)
// ---------------------------------------------------------------------------

var makeXlsx = require('./helpers/xlsx-fixture').makeXlsx;

var workbook = makeXlsx([
  [['HSN', 'UQC', 'Rate', 'Taxable Value', 'IGST'], ['84713010', 'NOS', 18, 1000, 180], ['998314', 'NA', 18, 500, 0]],
  [['Note']]
]);

test('the XLSX reader reads every sheet of a real workbook', function () {
  return X.read(workbook, 'test.xlsx').then(function (book) {
    assert.strictEqual(book.sheets.length, 2);
    assert.deepStrictEqual(book.sheets[0].rows[0], ['HSN', 'UQC', 'Rate', 'Taxable Value', 'IGST']);
    assert.deepStrictEqual(book.sheets[0].rows[1], ['84713010', 'NOS', 18, 1000, 180]);
    assert.deepStrictEqual(book.sheets[1].rows[0], ['Note']);
  });
});

test('an Excel workbook imports through the same path as a paste', function () {
  return X.read(workbook, 'test.xlsx').then(function (book) {
    var imp = H.parseImport({ kind: 'table', rows: book.sheets[0].rows, source: 'Excel' });
    assert.strictEqual(imp.rows.length, 2);
    assert.strictEqual(imp.rows[0].txval, 1000);
    assert.strictEqual(imp.rows[1].hsn_sc, '998314');
  });
});

test('a file that is not a workbook fails with a message, not a crash', function () {
  return X.read(Buffer.from('HSN,UQC\n84713010,NOS'), 'broken.xlsx').then(function () {
    assert.fail('should have rejected');
  }, function (err) {
    assert.ok(/valid \.xlsx|Not a valid/i.test(err.message), err.message);
  });
});

// ---------------------------------------------------------------------------
// Paise-exact auto-fix
// ---------------------------------------------------------------------------

test('auto-fix makes a few-paise drift exact', function () {
  var r = row({ hsn_sc: '998314', uqc: 'NA', rt: 18, txval: 1000, camt: 89.99, samt: 90.01 });
  var out = H.fixRow(r, 1);
  assert.strictEqual(out.changed, true);
  assert.strictEqual(out.row.camt, 90);
  assert.strictEqual(out.row.samt, 90);
});

test('auto-fix never touches taxable value or rate', function () {
  var r = row({ hsn_sc: '998314', uqc: 'NA', rt: 18, txval: 1000, camt: 89.99, samt: 90.01, csamt: 5 });
  var before = H.cloneRow(r);
  var out = H.fixRow(r, 1);
  assert.strictEqual(out.row.txval, before.txval);
  assert.strictEqual(out.row.rt, before.rt);
  assert.strictEqual(out.row.csamt, before.csamt);
  assert.strictEqual(out.row.iamt, before.iamt);
  // every move the fix reports is a tax head, never the taxable value or rate
  out.moves.forEach(function (m) {
    assert.ok(['iamt', 'camt', 'samt'].indexOf(m.field) !== -1, 'unexpected field moved: ' + m.field);
  });
});

test('auto-fix respects the maximum adjustment', function () {
  var r = row({ hsn_sc: '998314', uqc: 'NA', rt: 18, txval: 1000, camt: 80, samt: 80 });
  var out = H.fixRow(r, 1);
  assert.strictEqual(out.changed, false);
  assert.ok(out.moves.length > 0);
  out.moves.forEach(function (m) { assert.strictEqual(m.skipped, true); });
  assert.strictEqual(out.row.camt, 80);
  assert.strictEqual(out.row.samt, 80);

  var all = H.autoFix([r], 20);
  assert.strictEqual(all.fixed, 1);
  assert.strictEqual(all.rows[0].camt, 90);
  assert.strictEqual(all.rows[0].samt, 90);
});

test('auto-fix does not introduce a head the row never had', function () {
  var r = row({ hsn_sc: '998314', uqc: 'NA', rt: 18, txval: 1000, iamt: 0, camt: 89.99, samt: 90.01 });
  var out = H.fixRow(r, 1);
  assert.strictEqual(out.row.iamt, 0);
  assert.strictEqual(out.row.camt, 90);
  assert.strictEqual(out.row.samt, 90);
});

test('auto-fix handles a mixed inter/intra row', function () {
  var r = row({ hsn_sc: '998314', uqc: 'NA', rt: 18, txval: 1000, iamt: 90, camt: 44.5, samt: 45 });
  var rc = H.rateCheck(r);
  assert.strictEqual(rc.igstTaxable, 500);
  var out = H.fixRow(r, 1);
  assert.strictEqual(out.row.iamt, 90);
  assert.strictEqual(out.row.camt, 45);
  assert.strictEqual(out.row.samt, 45);
  assert.strictEqual(H.rateCheck(out.row).igstTaxable, 500, 'the inter-state taxable share is unchanged');
});

test('auto-fix reports rows it could not fix', function () {
  var good = row({ id: 'good', hsn_sc: '998314', uqc: 'NA', rt: 18, txval: 1000, camt: 89.99, samt: 90.01 });
  var bad = row({ id: 'bad', hsn_sc: '84713010', uqc: 'NOS', rt: 18, txval: 1000, camt: 80, samt: 80 });
  var all = H.autoFix([good, bad], 1);
  assert.strictEqual(all.fixed, 1);
  assert.strictEqual(all.skipped.length, 1);
  assert.strictEqual(all.skipped[0].id, 'bad');
  assert.ok(all.skipped[0].moves.length > 0);
  all.skipped[0].moves.forEach(function (m) { assert.strictEqual(m.skipped, true); });
});

test('auto-fix total moved is the sum of absolute changes', function () {
  var a = row({ id: 'a', hsn_sc: '998314', uqc: 'NA', rt: 18, txval: 1000, camt: 90, samt: 89.98 });
  var b = row({ id: 'b', hsn_sc: '84713010', uqc: 'NOS', rt: 18, txval: 1000, iamt: 179.98 });
  var all = H.autoFix([a, b], 1);
  assert.strictEqual(all.fixed, 2);
  // row a moves samt +0.02, row b moves iamt +0.02
  assert.strictEqual(all.totalMoved, 0.04);
});

test('nil-rate row is left alone', function () {
  var r = row({ hsn_sc: '84713010', uqc: 'NOS', rt: 0, txval: 1000 });
  var all = H.autoFix([r], 1);
  assert.strictEqual(all.fixed, 0);
  assert.strictEqual(all.skipped.length, 0);
  assert.strictEqual(all.totalMoved, 0);
  assert.strictEqual(all.details.length, 0);
  assert.strictEqual(all.rows[0].txval, 1000);
  assert.strictEqual(all.rows[0].camt, 0);
  assert.strictEqual(all.rows[0].samt, 0);
  assert.strictEqual(all.rows[0].iamt, 0);
});

test('auto-fix functions are exported from the module', function () {
  assert.strictEqual(typeof H.expectedHeads, 'function');
  assert.strictEqual(typeof H.fixRow, 'function');
  assert.strictEqual(typeof H.fixWouldExceed, 'function');
  assert.strictEqual(typeof H.autoFix, 'function');
});

// ---------------------------------------------------------------------------
// A real statutory export: the portal's own head names, UQC joined to its
// description ("SET-SETS", "NA-NA", "GMS-GRAMMES"). This is the shape an
// offline-utility / ERP download uses, kept as a fixture so the vocabulary
// and UQC folding can never silently regress.
// ---------------------------------------------------------------------------

test('the statutory portal export maps every tax head and folds joined UQCs', function () {
  var fs = require('fs');
  var dir = path.join(__dirname, '..', 'samples', 'gstr9-hsn-statutory.csv');
  var rows = X.parseCsvText(fs.readFileSync(dir, 'utf8'));
  var imp = H.parseImport({ kind: 'table', rows: rows });
  assert.strictEqual(imp.report.headerFound, true);
  assert.deepStrictEqual(imp.report.unknownHeads, [], 'no head is left unmapped');
  var first = imp.rows[0];
  assert.strictEqual(first.hsn_sc, '730792');
  assert.strictEqual(first.uqc, 'SET', 'SET-SETS is the code plus its description');
  assert.strictEqual(first.txval, 40340.47);
  assert.strictEqual(first.camt, 3630.64);
  assert.strictEqual(first.samt, 3630.64);
  assert.strictEqual(first.iamt, 0);
  assert.strictEqual(imp.rows.filter(function (r) { return r.iamt === 828; }).length, 1, 'IGST row read');
  assert.strictEqual(imp.rows.filter(function (r) { return r.uqc === 'NA'; }).length, 2, 'NA-NA is a service unit');
  assert.strictEqual(imp.rows.filter(function (r) { return r.uqc === 'GMS'; }).length, 1, 'GMS-GRAMMES');
  var v = H.validate(H.withIds(imp.rows, 1), { requiredLength: 0 });
  assert.strictEqual(v.results.filter(function (r) { return r.issues.some(function (i) { return i.code.indexOf('uqc') === 0; }); }).length, 0, 'every UQC is valid');
});

// ---------------------------------------------------------------------------
// Round off to a fixed number of decimals
// ---------------------------------------------------------------------------

test('round-off trims long decimals to two places', function () {
  var r = row({ id: 'a', hsn_sc: '998314', uqc: 'NA', rt: 18, txval: 1000.12345, camt: 90.005 });
  var out = H.roundOff([r], 2);
  assert.strictEqual(out.rows[0].txval, 1000.12);
  // 90.005 is a hair under the half in binary; half-up on the written digit
  // means 90.01, the same answer a person rounding on paper gives.
  assert.strictEqual(out.rows[0].camt, 90.01);
  assert.strictEqual(out.changed, 1);
  // The input is not mutated; the result is new objects.
  assert.strictEqual(r.txval, 1000.12345);
  assert.strictEqual(r.camt, 90.005);
  assert.notStrictEqual(out.rows[0], r);
});

test('round-off is half-up at the third decimal', function () {
  var out = H.roundOff([row({ id: 'a', txval: 1.005 }), row({ id: 'b', txval: 2.675 })], 2);
  assert.strictEqual(out.rows[0].txval, 1.01, '1.005 rounds up, not to 1.00 as toFixed would');
  assert.strictEqual(out.rows[1].txval, 2.68, '2.675 rounds up, not to 2.67 as naive arithmetic would');
  assert.strictEqual(out.changed, 2);
});

test('round-off never changes the rate or the code', function () {
  var r = row({ id: 'a', hsn_sc: '84713010', desc: 'Laptop', uqc: 'NOS', qty: 3.333333, rt: 18, txval: 1000.5555, iamt: 180.9999 });
  var out = H.roundOff([r], 2);
  var got = out.rows[0];
  assert.strictEqual(got.rt, r.rt, 'the rate is a fact of the supply');
  assert.strictEqual(got.hsn_sc, r.hsn_sc);
  assert.strictEqual(got.uqc, r.uqc);
  assert.strictEqual(got.desc, r.desc);
  assert.strictEqual(got.id, r.id);
  assert.strictEqual(out.changed, 1);
  assert.ok(out.detail[0].fields.every(function (f) { return f.field !== 'rt'; }), 'the rate is never reported as moved');
  // Even a rate that carries more decimals than the places asked for stays put.
  var odd = H.roundOff([row({ id: 'b', rt: 5.5555555, txval: 100 })], 2).rows[0];
  assert.strictEqual(odd.rt, 5.5555555);
});

test('round-off is idempotent', function () {
  var rows = [
    row({ id: 'a', txval: 1000.12345, camt: 90.005 }),
    row({ id: 'b', qty: 2.71828, iamt: 1.005, samt: 0.1 + 0.2 }),
    row({ id: 'c', txval: 100 })
  ];
  var once = H.roundOff(rows, 2);
  var twice = H.roundOff(once.rows, 2);
  assert.strictEqual(twice.changed, 0, 'a second pass moves nothing');
  assert.deepStrictEqual(twice.rows, once.rows);
  assert.strictEqual(once.changed, 2, 'only the two dirty rows moved');
});

test('round-off reports what it moved', function () {
  var clean = row({ id: 'clean', hsn_sc: '998314', uqc: 'NA', rt: 18, txval: 1000, camt: 90, samt: 90 });
  var dirty = row({ id: 'dirty', hsn_sc: '84713010', uqc: 'NOS', rt: 18, qty: 1.23456, txval: 1000.5555, iamt: 180.0999 });
  var out = H.roundOff([clean, dirty], 2);
  assert.strictEqual(out.changed, 1, 'changed counts rows, not fields');
  assert.strictEqual(out.detail.length, 1);
  var d = out.detail[0];
  assert.strictEqual(d.id, 'dirty');
  assert.strictEqual(d.hsn_sc, '84713010');
  var byField = {};
  d.fields.forEach(function (f) { byField[f.field] = f; });
  assert.deepStrictEqual(Object.keys(byField).sort(), ['iamt', 'qty', 'txval']);
  assert.deepStrictEqual(byField.txval, { field: 'txval', was: 1000.5555, now: 1000.56 });
  assert.deepStrictEqual(byField.qty, { field: 'qty', was: 1.23456, now: 1.23 });
  assert.deepStrictEqual(byField.iamt, { field: 'iamt', was: 180.0999, now: 180.1 });
});

test('round-off leaves clean rows alone', function () {
  var r = row({ id: 'a', hsn_sc: '998314', uqc: 'NA', rt: 18, qty: 1, txval: 1000.5, camt: 90.05, samt: 90.05, csamt: 0 });
  var out = H.roundOff([r], 2);
  assert.strictEqual(out.changed, 0);
  assert.deepStrictEqual(out.detail, []);
  assert.deepStrictEqual(out.rows[0], r);
});

test('a float artefact is normalised, not left in the filed figure', function () {
  // 0.1 + 0.2 is 0.30000000000000004. Writing that into a return is exactly
  // the "long tail" a user sees, so it becomes 0.30 — and a second pass is a
  // no-op.
  var f = H.roundOff([row({ id: 'f', txval: 0.1 + 0.2 })], 2);
  assert.strictEqual(f.changed, 1);
  assert.strictEqual(f.rows[0].txval, 0.3);
  assert.strictEqual(H.roundOff(f.rows, 2).changed, 0, 'idempotent');
});

test('a long decimal tail on a large value is rounded, not skipped', function () {
  // Reported: 336847.9199999999 stayed as it was. It is a half-paisa away
  // from 336847.92 and must move.
  var out = H.roundOff([row({ id: 'g', txval: 336847.9199999999, camt: 60632.62559999999 })], 2);
  assert.strictEqual(out.changed, 1);
  assert.strictEqual(out.rows[0].txval, 336847.92);
  assert.strictEqual(out.rows[0].camt, 60632.63);
});

test('column order never matters', function () {
  var csv = [
    'Cess Amount,State/UT Tax Amount,Central Tax Amount,Integrated Tax Amount,Tax Rate,Taxable Value,Total Value,Total Quantity,UQC,Description,HSN',
    '0,3630.64,3630.64,0,18,40340.47,0,339,SET-SETS,R/tee,730792'
  ].join('\n');
  var imp = H.parseImport({ kind: 'table', rows: X.parseCsvText(csv) });
  assert.deepStrictEqual(imp.report.unknownHeads, []);
  var r = imp.rows[0];
  assert.strictEqual(r.hsn_sc, '730792');
  assert.strictEqual(r.uqc, 'SET');
  assert.strictEqual(r.qty, 339);
  assert.strictEqual(r.rt, 18);
  assert.strictEqual(r.txval, 40340.47);
  assert.strictEqual(r.camt, 3630.64);
  assert.strictEqual(r.samt, 3630.64);
  assert.strictEqual(r.iamt, 0);
});

test('semicolons, lowercase heads and extra columns are read', function () {
  var semi = H.parseImport({ kind: 'table', rows: X.parseCsvText('HSN;UQC;Rate;Taxable Value;CGST\n730792;SET;18;40340.47;3630.64') });
  assert.strictEqual(semi.rows[0].camt, 3630.64);
  var lower = H.parseImport({ kind: 'table', rows: X.parseCsvText('hsn,uqc,rate,taxable value,cgst\n730792,SET,18,1000,90') });
  assert.strictEqual(lower.rows[0].txval, 1000);
  var extra = H.parseImport({ kind: 'table', rows: X.parseCsvText('Sr No,HSN/SAC,Item Name,UQC,Qty,GST Rate,Taxable,IGST,Remarks\n1,730792,R/tee,SET,339,18,1000,180,ok') });
  assert.strictEqual(extra.rows[0].txval, 1000);
  assert.deepStrictEqual(extra.report.unknownHeads, [], 'extras never look like our fields');
  assert.deepStrictEqual(extra.report.ignoredHeads.sort(), ['Item Name', 'Remarks', 'Sr No']);
});

test('title rows above the header are skipped', function () {
  var csv = 'My Company Ltd,,,,,\nGSTIN: 27AAAAA1111A1Z1,,,,,\nHSN,UQC,Rate,Taxable Value,IGST\n730792,SET,18,40340.47,0';
  var imp = H.parseImport({ kind: 'table', rows: X.parseCsvText(csv) });
  assert.strictEqual(imp.report.headerRow, 3);
  assert.strictEqual(imp.rows[0].hsn_sc, '730792');
});

test('amounts written the way ledgers write them', function () {
  var cases = [
    ['"Rs. 40,340.47"', 40340.47],
    ['"INR 1,000.00"', 1000],
    ['"(1,000.00)"', -1000],
    ['"1,000.00-"', -1000],
    ['"\u20b91,000"', 1000],
    ['"18%"', 18]
  ];
  cases.forEach(function (pair) {
    var csv = 'HSN,UQC,Rate,Taxable Value,CGST\n730792,SET,18,' + pair[0] + ',90';
    var imp = H.parseImport({ kind: 'table', rows: X.parseCsvText(csv) });
    assert.strictEqual(imp.rows[0].txval, pair[1], pair[0]);
  });
});

test('a punctuated HSN code keeps its digits, a lettered one is reported', function () {
  assert.strictEqual(H.cleanCode('7307.92'), '730792');
  assert.strictEqual(H.cleanCode('7307 92'), '730792');
  assert.strictEqual(H.cleanCode(730792), '730792');
  assert.strictEqual(H.cleanCode('84AB'), '84AB', 'letters are not dropped: that would be a different heading');
});

test('a lone Amount column is the taxable value only when a rate is present', function () {
  var withRate = H.parseImport({ kind: 'table', rows: X.parseCsvText('HSN,UQC,Rate,Amount,CGST\n730792,SET,18,1000,90') });
  assert.strictEqual(withRate.rows[0].txval, 1000);
  var without = H.parseImport({ kind: 'table', rows: X.parseCsvText('HSN,UQC,Amount\n730792,SET,1000') });
  assert.deepStrictEqual(without.report.unknownHeads, ['Amount'], 'ambiguous without a rate: left visible, not guessed');
});

test('extra columns are ignored, not reported as problems', function () {
  var csv = 'Sr No,HSN/SAC,Item Name,UQC,Qty,Remarks,HSN Rate,Taxable,IGST,Row Total\n' +
    '1,730792,Tee,SET,3,ok,18,1000,180,1180';
  var imp = H.parseImport({ kind: 'table', rows: X.parseCsvText(csv) });
  assert.deepStrictEqual(imp.report.unknownHeads, [], 'nothing that looks like a field is missing');
  assert.deepStrictEqual(imp.report.ignoredHeads.sort(), ['Item Name', 'Remarks', 'Row Total', 'Sr No']);
  assert.strictEqual(imp.rows[0].rt, 18, '"HSN Rate" is the rate, not an extra');
  assert.strictEqual(imp.rows[0].txval, 1000);
});

test('a column that looks like a field but did not map is still reported', function () {
  var csv = 'HSN,UQC,Rate,Taxable Aus,IGST\n730792,SET,18,1000,180';
  var imp = H.parseImport({ kind: 'table', rows: X.parseCsvText(csv) });
  assert.deepStrictEqual(imp.report.unknownHeads, ['Taxable Aus'],
    'a misspelling of a field is reported, because dropping it would lose data');
  assert.deepStrictEqual(imp.report.ignoredHeads, []);
});

// ---------------------------------------------------------------------------
// Infer a missing rate from the tax
// ---------------------------------------------------------------------------

test('a 0 rate with tax is inferred from the tax and the heads re-costed', function () {
  var rows = H.withIds([
    row({ id: 'a', hsn_sc: '39172390', uqc: 'SET', rt: 0, txval: 57980, iamt: 8300.88, camt: 1067.76, samt: 1067.76 }),
    row({ id: 'b', hsn_sc: '32149090', uqc: 'NOS', rt: 0, txval: 3259, camt: 293.31, samt: 293.31 }),
    row({ id: 'c', hsn_sc: '39172390', uqc: 'SET', rt: 0, txval: 66460.64, iamt: 11962.92 })
  ], 1);
  var out = H.inferRates(rows);
  assert.strictEqual(out.fixed, 3);
  assert.strictEqual(out.snapped, 0);
  assert.strictEqual(out.rows[0].rt, 18);
  assert.strictEqual(out.rows[0].iamt, 8300.88);
  assert.strictEqual(out.rows[0].camt, 1067.76);
  assert.strictEqual(out.rows[1].rt, 18);
  assert.strictEqual(out.rows[1].camt, 293.31);
  assert.strictEqual(out.rows[1].iamt, 0);
  assert.strictEqual(out.rows[2].rt, 18);
  assert.strictEqual(out.rows[2].iamt, 11962.92);
  var v = H.validate(out.rows, { requiredLength: 0 });
  assert.strictEqual(v.results.filter(function (r) { return r.issues.some(function (i) { return i.code === 'rate'; }); }).length, 0);
});

test('an implied rate snaps to the nearest valid GST slab and the tax is rewritten', function () {
  // 17% -> 18%, IGST-only
  var igst = H.inferRates([row({ id: 'i', hsn_sc: '7308', uqc: 'SET', rt: 0, txval: 1000, iamt: 170 })]);
  assert.strictEqual(igst.rows[0].rt, 18);
  assert.strictEqual(igst.rows[0].iamt, 180);
  assert.strictEqual(igst.snapped, 1);
  // 19.2% -> 18%, CGST/SGST-only
  var intra = H.inferRates([row({ id: 'j', hsn_sc: '7308', uqc: 'SET', rt: 0, txval: 1000, camt: 96, samt: 96 })]);
  assert.strictEqual(intra.rows[0].rt, 18);
  assert.strictEqual(intra.rows[0].camt, 90);
  assert.strictEqual(intra.rows[0].samt, 90);
  assert.strictEqual(H.snapRate(17), 18);
  assert.strictEqual(H.snapRate(19.2), 18);
  assert.strictEqual(H.snapRate(6.5), 6);
  assert.strictEqual(H.snapRate(3), 3);
  assert.strictEqual(H.snapRate(40), 40);
  assert.strictEqual(H.snapRate(28), 28, '28% is kept for older supplies');
});

test('a mixed row keeps its inter / intra split when the rate is inferred', function () {
  // 17% row: IGST 85 on 500 inter-state, CGST/SGST 42.50 each on 500 intra.
  var rows = H.withIds([row({ id: 'm', hsn_sc: '73069090', uqc: 'KGS', rt: 0, txval: 1000, iamt: 85, camt: 42.5, samt: 42.5 })], 1);
  var out = H.inferRates(rows);
  assert.strictEqual(out.rows[0].rt, 18);
  assert.strictEqual(out.rows[0].iamt, 90, 'inter-state half re-costed at 18%');
  assert.strictEqual(out.rows[0].camt, 45, 'intra-state half re-costed at 9%');
  assert.strictEqual(out.rows[0].samt, 45);
});

test('rows with a rate already, or no tax, are left alone', function () {
  var rows = H.withIds([
    row({ id: 'a', hsn_sc: '7308', uqc: 'SET', rt: 18, txval: 1000, iamt: 180 }),
    row({ id: 'b', hsn_sc: '7308', uqc: 'SET', rt: 0, txval: 1000 }),
    row({ id: 'c', hsn_sc: '7308', uqc: 'SET', rt: 5, txval: 1000, camt: 25, samt: 25 })
  ], 1);
  var out = H.inferRates(rows);
  assert.strictEqual(out.fixed, 0);
  assert.strictEqual(out.rows[0].rt, 18);
  assert.strictEqual(out.rows[1].rt, 0);
  assert.strictEqual(out.rows[2].rt, 5);
});

test('a tax far from any valid GST rate is skipped and reported, not forced', function () {
  // 54% is not a rounding slip from 40%.
  var out = H.inferRates([row({ id: 'x', hsn_sc: '7308', uqc: 'SET', rt: 0, txval: 1000, iamt: 500, camt: 20, samt: 20 })]);
  assert.strictEqual(out.fixed, 0);
  assert.strictEqual(out.skipped.length, 1);
  assert.strictEqual(out.rows[0].rt, 0);
  assert.ok(/not near a valid GST rate/.test(out.skipped[0].reason));
});

test('a 5% inward row with a mixed split is inferred at 5%', function () {
  var out = H.inferRates([row({ id: 'p', hsn_sc: '84139140', uqc: 'SET', rt: 0, txval: 500785.12, iamt: 24205.91, camt: 416.68, samt: 416.68 })]);
  assert.strictEqual(out.rows[0].rt, 5);
  assert.strictEqual(out.rows[0].iamt, 24205.9);
  assert.strictEqual(out.rows[0].camt, 416.68);
  assert.strictEqual(out.rows[0].samt, 416.68);
});

// ---------------------------------------------------------------------------
// Description length
// ---------------------------------------------------------------------------

test('a description longer than 30 characters is flagged', function () {
  var long = 'Products Suitable For Use As Glues Or Adhesives Put Up For Retail Sale';
  var r = H.checkRow(row({ hsn_sc: '7308', uqc: 'KGS', rt: 18, txval: 100, iamt: 18, desc: long }));
  assert.ok(r.issues.some(function (i) { return i.code === 'desc-long' && i.field === 'desc'; }));
  var ok = H.checkRow(row({ hsn_sc: '7308', uqc: 'KGS', rt: 18, txval: 100, iamt: 18, desc: 'x'.repeat(30) }));
  assert.ok(!ok.issues.some(function (i) { return i.code === 'desc-long'; }));
});

test('truncate descriptions cuts only the long ones and touches nothing else', function () {
  var long = 'Products Suitable For Use As Glues Or Adhesives';
  var rows = H.withIds([
    row({ id: 'a', hsn_sc: '35061000', uqc: 'MLT', rt: 18, txval: 100, iamt: 18, desc: long }),
    row({ id: 'b', hsn_sc: '7308', uqc: 'KGS', rt: 18, txval: 200, iamt: 36, desc: 'Short pipe' }),
    row({ id: 'c', hsn_sc: '7308', uqc: 'KGS', rt: 18, txval: 300, iamt: 54, desc: '' })
  ], 1);
  var out = H.truncateDescriptions(rows, 30);
  assert.strictEqual(out.changed, 1);
  assert.strictEqual(out.rows[0].desc.length, 30);
  assert.strictEqual(out.rows[0].desc, long.slice(0, 30));
  assert.strictEqual(out.rows[0].txval, 100, 'money untouched');
  assert.strictEqual(out.rows[0].rt, 18, 'rate untouched');
  assert.strictEqual(out.rows[1].desc, 'Short pipe');
  assert.strictEqual(out.rows[2].desc, '');
  assert.strictEqual(out.detail.length, 1);
  assert.strictEqual(out.detail[0].now.length, 30);
  // idempotent
  assert.strictEqual(H.truncateDescriptions(out.rows, 30).changed, 0);
});

test('the long-description filter finds the rows', function () {
  var rows = H.withIds([
    row({ id: 'a', desc: 'x'.repeat(31) }),
    row({ id: 'b', desc: 'x'.repeat(30) })
  ], 1);
  var found = H.filterRows(rows, 'longDesc', { requiredLength: 0 });
  assert.strictEqual(found.length, 1);
  assert.strictEqual(found[0].id, 'a');
});

test('a chapter 01-10 code that lost its leading zero is restored from the master', function () {
  // Excel stores 040120 as the number 40120, 02044300 as 2044300.
  var cases = {
    '2044300': '02044300', '2071100': '02071100', '3061720': '03061720',
    '40120': '040120', '4012000': '04012000', '40900': '040900',
    '71220': '071220', '90111': '090111', '7042000': '07042000', '70110': '070110'
  };
  Object.keys(cases).forEach(function (given) {
    assert.strictEqual(H.cleanCode(given), cases[given], given);
    assert.ok(M.isValidCode(cases[given]), cases[given] + ' is in the master');
  });
  // A genuinely unknown code stays unknown; a lettered one is not padded.
  assert.strictEqual(H.cleanCode('123456'), '123456');
  assert.strictEqual(H.cleanCode('84AB'), '84AB');
  // A row imported with the numeric code validates once restored.
  var r = row({ hsn_sc: '2044300', uqc: 'KGS', rt: 18, txval: 100, iamt: 18 });
  assert.strictEqual(H.checkRow(Object.assign({}, r, { hsn_sc: H.cleanCode('2044300') })).severity, 'ok');
});

// ---------------------------------------------------------------------------
// Auto-repair wrong HSN (first valid option)
// ---------------------------------------------------------------------------

test('auto-fix sets a wrong or short HSN to the first valid option', function () {
  var rows = H.withIds([
    row({ id: 'a', hsn_sc: '996591', uqc: 'NA', rt: 18, txval: 50, iamt: 9 }),     // unknown service
    row({ id: 'b', hsn_sc: '8471', uqc: 'NOS', rt: 18, txval: 100, iamt: 18 }),     // short (6 needed)
    row({ id: 'c', hsn_sc: '7308', uqc: 'KGS', rt: 18, txval: 100, iamt: 18 })      // valid 4-digit (no turnover)
  ], 1);
  var out = H.autoRepairHsn(rows, { requiredLength: 6 });
  assert.strictEqual(out.fixed, 3, 'all three are flagged wrong or short at 6 digits');
  // inspect the candidates chosen
  var byId = {};
  out.rows.forEach(function (r) { byId[r.id] = r; });
  assert.strictEqual(byId.a.hsn_sc, H.repairOptions('996591', 6).sibling[0]);
  assert.strictEqual(M.isValidCode(byId.a.hsn_sc), true);
  assert.strictEqual(byId.b.hsn_sc, H.repairOptions('8471', 6).extend[0]);
  assert.strictEqual(M.isValidCode(byId.b.hsn_sc), true);
  assert.strictEqual(byId.c.hsn_sc, H.repairOptions('7308', 6).extend[0]);
  // no HSN error remains on the fixed rows
  assert.ok(!H.checkRow(byId.a, { requiredLength: 6 }).issues.some(function (i) { return i.code === 'hsn-unknown'; }));
  assert.ok(!H.checkRow(byId.b, { requiredLength: 6 }).issues.some(function (i) { return i.code === 'hsn-short'; }));
  assert.ok(!H.checkRow(byId.c, { requiredLength: 6 }).issues.some(function (i) { return i.code === 'hsn-short'; }));
});

test('auto-fix leaves valid rows alone and skips a code with no nearby option', function () {
  var rows = H.withIds([
    row({ id: 'ok', hsn_sc: '73089090', uqc: 'KGS', rt: 18, txval: 100, iamt: 18 }),
    row({ id: 'bad', hsn_sc: '123456', uqc: 'SET', rt: 18, txval: 100, iamt: 18 })
  ], 1);
  var out = H.autoRepairHsn(rows, { requiredLength: 6 });
  assert.strictEqual(out.fixed, 0);
  assert.strictEqual(out.skipped.length, 1);
  assert.strictEqual(out.rows[0].hsn_sc, '73089090');
  assert.strictEqual(out.rows[1].hsn_sc, '123456', 'no parent chapter is forced on it');
});

// ---------------------------------------------------------------------------
// Reconciliation against entered figures
// ---------------------------------------------------------------------------

test('reconciliation ties within ₹1 and goes off otherwise', function () {
  var rows = [
    row({ hsn_sc: '0401', uqc: 'KGS', rt: 0, txval: 500, iamt: 0 }),        // zero-rate amount 500
    row({ hsn_sc: '7308', uqc: 'SET', rt: 18, txval: 1000, iamt: 180 })     // taxable 1000, IGST 180
  ];
  var t = H.totals(rows);
  assert.strictEqual(t.zero, 500);
  assert.strictEqual(t.txval, 1500);
  var exact = H.reconcile(rows, { zero: 500, txval: 1500, iamt: 180 }, 1);
  assert.strictEqual(exact.ok, true);
  assert.strictEqual(exact.active, true);
  assert.ok(exact.heads.filter(function (h) { return h.key === 'camt'; })[0].state === 'unset', 'blank target is ignored');
  var off = H.reconcile(rows, { txval: 1500, iamt: 150 }, 1);
  assert.strictEqual(off.ok, false);
  assert.strictEqual(off.heads.filter(function (h) { return h.key === 'iamt'; })[0].state, 'off');
  assert.strictEqual(off.heads.filter(function (h) { return h.key === 'iamt'; })[0].diff, 30);
  // within ₹1 ties
  assert.strictEqual(H.reconcile(rows, { iamt: 180.8 }, 1).heads.filter(function (h) { return h.key === 'iamt'; })[0].state, 'ok');
  assert.strictEqual(H.reconcile(rows, { iamt: 181.5 }, 1).heads.filter(function (h) { return h.key === 'iamt'; })[0].state, 'off');
  assert.strictEqual(H.reconcile(rows, {}, 1).active, false);
});

test('rate-wise reconciliation pinpoints the rate that is off', function () {
  var rows = [
    row({ hsn_sc: '0401', uqc: 'KGS', rt: 0, txval: 500, iamt: 0 }),
    row({ hsn_sc: '7308', uqc: 'SET', rt: 18, txval: 1000, iamt: 180 }),
    row({ hsn_sc: '8413', uqc: 'SET', rt: 5, txval: 200, camt: 5, samt: 5 })
  ];
  var byRate = H.totalsByRate(rows);
  assert.deepStrictEqual(byRate.map(function (g) { return g.rate; }), [0, 5, 18]);
  var res = H.reconcileByRate(rows, [
    { rate: '18', txval: '1000', iamt: '180' },
    { rate: '5', txval: '200', camt: '5', samt: '7' }
  ], 1);
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.groups.length, 2);
  assert.strictEqual(res.groups[0].state, 'ok');
  assert.strictEqual(res.groups[1].state, 'off');
  var sgst = res.groups[1].heads.filter(function (h) { return h.key === 'samt'; })[0];
  assert.strictEqual(sgst.state, 'off');
  assert.strictEqual(sgst.diff, -2);
  assert.strictEqual(res.extraRates.length, 1, '0% rate present in table but not entered');
  assert.strictEqual(res.extraRates[0].rate, 0);
  assert.strictEqual(res.active, true);
});

// ---------------------------------------------------------------------------
// CSV export keeps the leading zero on an HSN code
// ---------------------------------------------------------------------------

test('CSV export writes a leading-zero HSN as an Excel text formula and round-trips', function () {
  var rows = H.withIds([
    row({ hsn_sc: '40120', uqc: 'LTR', rt: 0, txval: 100, desc: 'Milk' }),
    row({ hsn_sc: '7308', uqc: 'SET', rt: 18, txval: 100, iamt: 18, desc: 'Pipe' })
  ], 1);
  var csv = H.exportCsv(rows);
  var lines = csv.split('\r\n');
  assert.ok(csv.indexOf('"=""040120"""') !== -1, 'leading-zero HSN is a text formula: ' + lines[1]);
  assert.ok(/^7308,/.test(lines[2]), 'a code with no leading zero stays plain: ' + lines[2]);
  var back = H.parseImport({ kind: 'table', rows: X.parseCsvText(csv) });
  assert.strictEqual(back.rows[0].hsn_sc, '040120');
  assert.strictEqual(back.rows[1].hsn_sc, '7308');
  assert.strictEqual(H.cleanCode('="02044300"'), '02044300');
  assert.strictEqual(H.cleanCode('02044300'), '02044300');
});

test('the inference list holds the current GST slabs, including 3%, 28% and 40%', function () {
  assert.deepStrictEqual(H.VALID_GST_RATES, [0.25, 1.5, 3, 5, 6, 12, 18, 28, 40]);
  // 3% gold/silver row and 40% demerit row re-cost correctly
  var gold = H.inferRates([row({ id: 'g', hsn_sc: '7113', uqc: 'GMS', rt: 0, txval: 1000, camt: 15, samt: 15 })]);
  assert.strictEqual(gold.rows[0].rt, 3);
  assert.strictEqual(gold.rows[0].camt, 15);
  var demerit = H.inferRates([row({ id: 'd', hsn_sc: '2402', uqc: 'NOS', rt: 0, txval: 1000, iamt: 400 })]);
  assert.strictEqual(demerit.rows[0].rt, 40);
  assert.strictEqual(demerit.rows[0].iamt, 400);
});

// ---------------------------------------------------------------------------
// Work files (intermediate saves)
// ---------------------------------------------------------------------------

test('a work file keeps rows, descriptions and settings and reads back', function () {
  var rows = H.withIds([
    row({ hsn_sc: '0401', desc: 'Milk', uqc: 'LTR', qty: 2, rt: 0, txval: 500 }),
    row({ hsn_sc: '7308', desc: 'Pipe', uqc: 'SET', qty: 1, rt: 18, txval: 1000, iamt: 180 })
  ], 1);
  var doc = H.exportWork(rows, { table: 'inward', settings: { turnoverKnown: true, turnover: 60000000, above5Cr: false }, recon: { txval: '1500' } });
  assert.strictEqual(H.isWorkFile(doc), true);
  assert.strictEqual(doc.table, 'inward');
  assert.strictEqual(doc.rows.length, 2);
  assert.strictEqual(doc.rows[0].desc, 'Milk');
  assert.strictEqual(doc.rows[0].hsn_sc, '0401');
  assert.deepStrictEqual(doc.settings, { turnoverKnown: true, turnover: 60000000, above5Cr: false });
  // round-trip through JSON and the normal importer (rows array)
  var text = JSON.stringify(doc);
  var parsedDoc = JSON.parse(text);
  assert.strictEqual(H.isWorkFile(parsedDoc), true);
  var back = H.rowsFromWork(parsedDoc);
  assert.strictEqual(back.length, 2);
  assert.strictEqual(back[0].desc, 'Milk');
  assert.strictEqual(back[1].iamt, 180);
  // the normal JSON import path also reads it (it carries a rows array)
  var imp = H.parseImport({ kind: 'json', text: text });
  assert.strictEqual(imp.rows.length, 2);
  // not a work file
  assert.strictEqual(H.isWorkFile({ rows: [] }), false);
});

// ---------------------------------------------------------------------------
// Runner
// ---------------------------------------------------------------------------

var failed = 0;
(Promise.resolve()).then(function () {
  var chain = Promise.resolve();
  tests.forEach(function (t) {
    chain = chain.then(function () {
      return Promise.resolve().then(t.fn).then(function () {
        console.log('  ok   ' + t.name);
      }, function (e) {
        failed++;
        console.log('  FAIL ' + t.name);
        console.log('       ' + (e && e.message));
      });
    });
  });
  return chain;
}).then(function () {
  console.log('\n' + (tests.length - failed) + '/' + tests.length + ' tests passed');
  process.exit(failed ? 1 : 0);
});
