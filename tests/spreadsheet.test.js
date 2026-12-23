/*
 * Spreadsheet -> GSTR-1 tests.  Run with:  node tests/spreadsheet.test.js
 *
 * Each test builds the rows a branch's Excel export would carry, converts
 * them with js/gstr1-spreadsheet.js, and then runs the result through the
 * real merge engine (js/gstr1-core.js) to prove the document is schema-valid
 * and merges like any JSON file. All data is synthetic.
 */
'use strict';

var assert = require('assert');
var S = require('../js/gstr1-spreadsheet.js');
var X = require('../js/gst-xlsx.js');
var C = require('../js/gstr1-core.js');

var tests = [];
function test(name, fn) { tests.push({ name: name, fn: fn }); }

var GSTIN = '27AAAAA1111A1Z'; // body; the check digit is appended by a helper
function makeGstin(body14) {
  var d = C.gstinCheckDigit(body14 + '0');
  return body14 + d;
}
var SUPPLIER = makeGstin(GSTIN);
var BUYER = makeGstin('29BBBBB2222B1Z');

function sheet(name, rows) { return { name: name, rows: rows }; }

// A B2B invoice export: one row per invoice line, as books write it.
var B2B_SHEET = sheet('B2B', [
  ['GSTIN of recipient', 'Invoice Number', 'Invoice Date', 'Invoice Value', 'Place of Supply', 'Reverse Charge', 'Invoice Type', 'GST Rate', 'Taxable Value', 'IGST', 'CGST', 'SGST', 'Cess'],
  [BUYER, 'INV-001', '05-04-2026', 118000, 29, 'N', 'R', 18, 100000, 18000, 0, 0, 0],
  [BUYER, 'INV-001', '05-04-2026', 118000, 29, 'N', 'R', 18, 50000, 0, 4500, 4500, 0],
  [BUYER, 'INV-002', '2026-04-12', 59000, 27, 'N', 'R', 18, 50000, 0, 4500, 4500, 0]
]);

var B2CS_SHEET = sheet('B2CS', [
  ['Supply Type', 'Place of supply', 'Type', 'GST Rate', 'Taxable Value', 'IGST', 'CGST', 'SGST', 'Cess'],
  ['INTRA', '27', 'OE', 18, 10000, 0, 900, 900, 0],
  ['INTER', 30, 'OE', 12, 5000, 600, 0, 0, 0]
]);

var HSN_SHEET = sheet('HSN', [
  ['HSN/SAC', 'Description', 'UQC', 'Quantity', 'Rate', 'Taxable value', 'IGST', 'CGST', 'SGST', 'Cess', 'B2B'],
  ['998314', 'IT services', 'OTH', 0, 18, 100000, 18000, 0, 0, 0, 'Y'],
  ['84713010', 'Laptops', 'NOS', 3, 18, 45000, 0, 4050, 4050, 0, 'N']
]);

var META_SHEET = sheet('Meta', [['GSTIN', SUPPLIER], ['Period', 'April 2026'], ['Version', 'GST3.2.4']]);

function basicWorkbook() {
  return [META_SHEET, B2B_SHEET, B2CS_SHEET, HSN_SHEET];
}

// ---------------------------------------------------------------------------
// Single document
// ---------------------------------------------------------------------------

test('a workbook becomes one document with the right sections', function () {
  var r = S.toDocument(basicWorkbook(), {});
  var doc = r.document;
  assert.strictEqual(doc.gstin, SUPPLIER);
  assert.strictEqual(doc.fp, '042026');
  assert.strictEqual(doc.version, 'GST3.2.4');
  assert.ok(Array.isArray(doc.b2b), 'b2b present');
  assert.ok(Array.isArray(doc.b2cs), 'b2cs present');
  assert.ok(doc.hsn && doc.hsn.hsn_b2b && doc.hsn.hsn_b2c, 'hsn split present');
  assert.strictEqual(doc.b2b.length, 1, 'one recipient group');
  assert.strictEqual(doc.b2b[0].ctin, BUYER);
  assert.strictEqual(doc.b2b[0].inv.length, 2, 'two invoices');
});

test('lines of one invoice at one rate collapse into one item, at two rates stay two', function () {
  var twoRates = sheet('B2B', [
    B2B_SHEET.rows[0],
    [BUYER, 'INV-1', '05-04-2026', 118000, 29, 'N', 'R', 18, 100000, 18000, 0, 0, 0],
    [BUYER, 'INV-1', '05-04-2026', 59000, 29, 'N', 'R', 5, 50000, 2500, 0, 0, 0],
    [BUYER, 'INV-1', '05-04-2026', 11800, 29, 'N', 'R', 18, 10000, 1800, 0, 0, 0]
  ]);
  var doc = S.toDocument([twoRates], {}).document;
  var inv = doc.b2b[0].inv[0];
  assert.strictEqual(inv.itms.length, 2, 'two rates: one item each, and the two 18% lines collapse');
  var at18 = inv.itms.filter(function (it) { return it.itm_det.rt === 18; })[0];
  assert.strictEqual(at18.itm_det.txval, 110000);
  assert.strictEqual(at18.itm_det.iamt, 19800);
  assert.strictEqual(inv.val, 118000, 'the invoice value is read once from the sheet, not summed per line');
});

test('the converted document passes the GSTR-1 schema', function () {
  var doc = S.toDocument(basicWorkbook(), {}).document;
  var issues = C.validateSchema(doc, C.SCHEMA, {});
  var errors = issues.filter(function (i) { return i.severity === 'error'; });
  assert.deepStrictEqual(errors.map(function (e) { return e.path + ' ' + e.message; }), [], 'no schema errors');
});

test('the converted document merges and re-validates through the engine', function () {
  var doc = S.toDocument(basicWorkbook(), {}).document;
  var result = C.mergeFiles([{ name: 'xlsx', size: 1, json: doc }], { duplicatePolicy: 'sum' });
  assert.ok(result.output, 'engine produced an output');
  var errors = result.report.output.validation.errors || [];
  assert.deepStrictEqual(errors, [], 'merged output is schema-valid');
  assert.strictEqual(result.output.gstin, SUPPLIER);
  assert.strictEqual(result.output.fp, '042026');
});

test('a spreadsheet merges with a JSON file for the same return', function () {
  var fromSheet = S.toDocument([B2B_SHEET], {}).document;
  fromSheet.gstin = SUPPLIER;
  fromSheet.fp = '042026';
  var json = JSON.parse(JSON.stringify(fromSheet));
  json.b2cs = [{ sply_ty: 'INTRA', pos: '27', typ: 'OE', rt: 18, txval: 10000, camt: 900, samt: 900 }];
  var result = C.mergeFiles([
    { name: 'books.xlsx', size: 1, json: fromSheet },
    { name: 'portal.json', size: 1, json: json }
  ], { duplicatePolicy: 'sum' });
  assert.ok(!result.blocking, 'same GSTIN and period: no blocking conflict');
  assert.ok(result.output.b2b && result.output.b2b.length === 1);
  assert.ok(result.output.b2cs && result.output.b2cs.length === 1);
});

// ---------------------------------------------------------------------------
// Cells
// ---------------------------------------------------------------------------

test('dates are normalised to DD-MM-YYYY from every shape a sheet uses', function () {
  assert.strictEqual(S.date('05-04-2026').value, '05-04-2026');
  assert.strictEqual(S.date('5/4/2026').value, '05-04-2026');
  assert.strictEqual(S.date('2026-04-05').value, '05-04-2026');
  assert.strictEqual(S.date('05.04.2026').value, '05-04-2026');
  var d = S.date(new Date(Date.UTC(2026, 3, 5)));
  assert.strictEqual(d.value, '05-04-2026');
  assert.strictEqual(S.date('5/4/2026').ambiguous, true, 'both orders are real dates');
  assert.strictEqual(S.date('25/04/2026').ambiguous, false, 'only day-first is real');
});

test('places of supply accept a code, a padded number or a state name', function () {
  assert.strictEqual(S.pos('29'), '29');
  assert.strictEqual(S.pos(29), '29');
  assert.strictEqual(S.pos('7'), '07');
  assert.strictEqual(S.pos('Karnataka'), '29');
  assert.strictEqual(S.pos('Tamil Nadu'), '33');
  assert.strictEqual(S.pos(''), '');
});

test('periods accept MMYYYY, month names and dd-mm-yyyy', function () {
  assert.strictEqual(S.period('042026'), '042026');
  assert.strictEqual(S.period('April 2026'), '042026');
  assert.strictEqual(S.period('4/2026'), '042026');
  assert.strictEqual(S.period('2026-04'), '042026');
});

test('amounts survive the formatting a book exports', function () {
  var rows = [
    ['GSTIN of recipient', 'Invoice Number', 'Invoice Date', 'Invoice Value', 'Place of Supply', 'GST Rate', 'Taxable Value', 'IGST'],
    [BUYER, 'INV-9', '05-04-2026', '\u20b91,18,000.00', 29, '18%', '1,00,000', '18,000.00']
  ];
  var doc = S.toDocument([sheet('x', rows)], {}).document;
  var inv = doc.b2b[0].inv[0];
  assert.strictEqual(inv.val, 118000);
  assert.strictEqual(inv.itms[0].itm_det.txval, 100000);
  assert.strictEqual(inv.itms[0].itm_det.rt, 18);
});

// ---------------------------------------------------------------------------
// Section classification
// ---------------------------------------------------------------------------

test('credit notes group by recipient; an unregistered note stays flat', function () {
  var cdnr = sheet('CDNR', [
    ['GSTIN of recipient', 'Note Number', 'Note Date', 'Note Type', 'Note Value', 'Place of Supply', 'GST Rate', 'Taxable Value', 'IGST'],
    [BUYER, 'CN-001', '10-04-2026', 'C', 11800, 29, 18, 10000, 1800]
  ]);
  var cdnur = sheet('CDNUR', [
    ['Note Number', 'Note Date', 'Note Type', 'Note Value', 'Place of Supply', 'GST Rate', 'Taxable Value', 'IGST'],
    ['CN-777', '10-04-2026', 'C', 5900, 29, 18, 5000, 900]
  ]);
  var doc = S.toDocument([cdnr, cdnur], { gstin: SUPPLIER, fp: '042026' }).document;
  assert.ok(doc.cdnr && doc.cdnr[0].nt[0].nt_num === 'CN-001');
  assert.ok(Array.isArray(doc.cdnur) && doc.cdnur[0].nt_num === 'CN-777');
  assert.deepStrictEqual(C.validateSchema(doc, C.SCHEMA, {}).filter(function (i) { return i.severity === 'error'; }), []);
});

test('an export sheet groups by export type', function () {
  var exp = sheet('EXP', [
    ['Export Type', 'Invoice Number', 'Invoice Date', 'Invoice Value', 'GST Rate', 'Taxable Value', 'IGST'],
    ['WPAY', 'EXP-1', '05-04-2026', 118000, 18, 100000, 18000]
  ]);
  var doc = S.toDocument([exp], {}).document;
  assert.strictEqual(doc.exp[0].exp_typ, 'WPAY');
  assert.strictEqual(doc.exp[0].inv[0].inum, 'EXP-1');
});

test('document ranges and advances are read from their own heads', function () {
  var docs = sheet('Docs', [
    ['Document Type', 'From', 'To', 'Total', 'Cancelled', 'Net Issued'],
    [1, 'INV-001', 'INV-002', 2, 0, 2]
  ]);
  var adv = sheet('Advances', [
    ['Place of Supply', 'Supply Type', 'GST Rate', 'Advance Amount', 'IGST'],
    ['27', 'INTRA', 18, 10000, 0]
  ]);
  var doc = S.toDocument([docs, adv], {}).document;
  assert.strictEqual(doc.doc_issue.doc_det[0].docs[0].from, 'INV-001');
  assert.strictEqual(doc.at[0].ad_amt, 10000);
});

test('a sheet with no recognisable header is reported, not guessed', function () {
  var junk = sheet('Notes', [['Opening', 'balance', 'as per', 'last year'], ['rounding', 'to', 'nearest']]);
  var r = S.toDocument([junk, B2B_SHEET], {});
  assert.strictEqual(r.report.unclassified.length, 1);
  assert.strictEqual(r.report.unclassified[0].sheet, 'Notes');
  assert.ok(r.document.b2b, 'the good sheet still made it');
});

test('a document with no value column takes its lines’ value, not zero', function () {
  var noValue = sheet('B2B', [
    ['GSTIN of recipient', 'Invoice Number', 'Invoice Date', 'Place of Supply', 'GST Rate', 'Taxable Value', 'IGST', 'CGST', 'SGST'],
    [BUYER, 'INV-5', '05-04-2026', 29, 18, 1000, 180, 0, 0],
    [BUYER, 'INV-5', '05-04-2026', 29, 18, 2000, 0, 180, 180]
  ]);
  var doc = S.toDocument([noValue], { gstin: SUPPLIER, fp: '042026' }).document;
  assert.strictEqual(doc.b2b[0].inv[0].val, 1000 + 180 + 2000 + 180 + 180);
  assert.deepStrictEqual(C.validateSchema(doc, C.SCHEMA, {}).filter(function (i) { return i.severity === 'error'; }), []);
});

// ---------------------------------------------------------------------------
// Identity
// ---------------------------------------------------------------------------

test('identity can come from options when the sheet has none', function () {
  var r = S.toDocument([B2B_SHEET], { gstin: SUPPLIER.toLowerCase(), fp: '04-2026', version: 'GST3.2.4' });
  assert.strictEqual(r.document.gstin, SUPPLIER);
  assert.strictEqual(r.document.fp, '042026');
  assert.ok(!r.report.warnings.some(function (w) { return /GSTIN|period/.test(w); }), r.report.warnings.join('; '));
});

test('a workbook without identity warns instead of inventing one', function () {
  var r = S.toDocument([B2B_SHEET], {});
  assert.strictEqual(r.document.gstin, '');
  assert.strictEqual(r.document.fp, '');
  assert.ok(r.report.warnings.some(function (w) { return /GSTIN/.test(w); }));
  assert.ok(r.report.warnings.some(function (w) { return /period/.test(w); }));
});

test('two clients in one workbook are split into two documents', function () {
  var other = makeGstin('06CCCCC3333C1Z');
  var sheetA = B2B_SHEET;
  var sheetB = sheet('B2B 2', [B2B_SHEET.rows[0], [other, 'INV-9', '05-04-2026', 1180, '06', 'N', 'R', 18, 1000, 180, 0, 0, 0]]);
  var parts = S.splitSheets([sheetA, sheetB]);
  assert.strictEqual(parts.length, 2);
  assert.ok(parts[0].document.b2b);
  assert.ok(parts[1].document.b2b);
});

test('HSN codes that lost their leading zero are restored in a spreadsheet', function () {
  var hsn = sheet('HSN', [
    ['HSN/SAC', 'Description', 'UQC', 'Quantity', 'Rate', 'Taxable value', 'IGST', 'CGST', 'SGST', 'Cess', 'B2B'],
    [2044300, 'Harvested fish', 'KGS', 5, 5, 100, 5, 0, 0, 0, 'N'],
    ['40120', 'Milk', 'LTR', 10, 0, 200, 0, 0, 0, 0, 'N'],
    ['999999', 'Made-up', 'SET', 1, 18, 50, 9, 0, 0, 0, 'N']
  ]);
  var doc = S.toDocument([hsn], {}).document;
  assert.strictEqual(doc.hsn.hsn_b2c[0].hsn_sc, '02044300');
  assert.strictEqual(doc.hsn.hsn_b2c[1].hsn_sc, '040120');
  assert.strictEqual(doc.hsn.hsn_b2c[2].hsn_sc, '999999', 'unknown code stays as written');
});

// ---------------------------------------------------------------------------
// Through the XLSX reader
// ---------------------------------------------------------------------------

test('a real workbook file converts end to end', function () {
  // The reader hands back cells as they were typed; a Date object from Excel
  // must survive the converter too.
  var rows = [
    ['GSTIN of recipient', 'Invoice Number', 'Invoice Date', 'Invoice Value', 'Place of Supply', 'GST Rate', 'Taxable Value', 'IGST'],
    [BUYER, 'INV-7', new Date(Date.UTC(2026, 3, 9)), 118000, 29, 18, 100000, 18000]
  ];
  return X.read(require('./helpers/xlsx-fixture').makeXlsx([rows]), 'export.xlsx').then(function (book) {
    var r = S.toDocument(book.sheets, { gstin: SUPPLIER, fp: '042026' });
    var inv = r.document.b2b[0].inv[0];
    assert.strictEqual(inv.idt, '09-04-2026');
    var errs = C.validateSchema(r.document, C.SCHEMA, {}).filter(function (i) { return i.severity === 'error'; });
    assert.deepStrictEqual(errs, []);
  });
});

// ---------------------------------------------------------------------------
// Runner
// ---------------------------------------------------------------------------

var failed = 0;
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
chain.then(function () {
  console.log('\n' + (tests.length - failed) + '/' + tests.length + ' tests passed');
  process.exit(failed ? 1 : 0);
});
