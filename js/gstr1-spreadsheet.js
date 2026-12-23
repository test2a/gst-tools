/*
 * Spreadsheet -> GSTR-1 JSON.
 *
 * The merger reads GSTR-1 JSON. A branch that exports its books to Excel is
 * not going to write GSTR-1 JSON by hand, so this module reads the sheet and
 * builds the document the merger already knows how to merge and validate.
 *
 * One entry point:
 *
 *   GSTSpreadsheet.toDocument(worksheets, options)
 *
 *   worksheets: [{ name, rows: [[cell, ...], ...] }, ...]   (from gst-xlsx.js)
 *   options:    { gstin, fp, version, mode: 'one' | 'perSheet' | 'perFile' }
 *
 * The section is read from the sheet's own headers, not from its file name:
 * a header row that carries an invoice number and a place of supply is a B2B
 * or B2C-large table, one with a rate and a taxable value but no document is
 * a B2CS summary, and so on. When a header is ambiguous the result names the
 * sheets it could not classify instead of guessing.
 *
 * Nothing here re-implements GST rules: it only turns cells into the shapes
 * the GSTR-1 schema defines. The merge engine then validates and reconciles as
 * it does for any JSON file.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./gst-columns.js'), require('./gstr1-core.js'), require('./masters.js'));
  } else {
    root.GSTSpreadsheet = factory(root.GSTColumns, root.GSTR1Core, root.GSTMasters);
  }
})(typeof self !== 'undefined' ? self : this, function (Columns, Core, Masters) {
  'use strict';

  // A spreadsheet stores an HSN as a number, so a chapter 01-10 code loses its
  // leading zero: 040120 becomes 40120, 02044300 becomes 2044300. The master
  // holds the zero-padded form, so when a code is not found as written, try
  // padding it with zeros before leaving it as is.
  function restoreLeadingZeros(code) {
    if (!/^[0-9]+$/.test(code)) return code;
    if (!Masters || Masters.codeType(code) !== null) return code;
    for (var len = code.length + 1; len <= 8; len++) {
      var padded = code.padStart(len, '0');
      if (Masters.codeType(padded) !== null) return padded;
    }
    return code;
  }

  // ---------------------------------------------------------------------------
  // Field aliases that go beyond the HSN table's vocabulary. The shared
  // canonical() covers HSN / rate / tax / quantity; these add the invoice
  // world: document numbers, dates, GSTINs, places of supply.
  // ---------------------------------------------------------------------------
  var EXTRA = {
    inum: ['INVOICE NUMBER', 'INVOICE NO', 'INV NO', 'INVOICE', 'DOCUMENT NUMBER', 'DOCUMENT NO', 'BILL NO', 'INVOICE NO.', 'INV NUMBER', 'DOC NO'],
    idt: ['INVOICE DATE', 'INVOICE DT', 'DOCUMENT DATE', 'DOC DATE', 'BILL DATE', 'DATE OF INVOICE', 'DATE'],
    oinum: ['ORIGINAL INVOICE NUMBER', 'ORIGINAL INVOICE NO', 'ORIGINAL INVOICE', 'ORIGINAL DOCUMENT NUMBER'],
    oidt: ['ORIGINAL INVOICE DATE', 'ORIGINAL DOCUMENT DATE'],
    val: ['INVOICE VALUE', 'VALUE', 'TOTAL VALUE', 'DOCUMENT VALUE', 'INVOICE AMOUNT', 'AMOUNT', 'BILL VALUE'],
    pos: ['PLACE OF SUPPLY', 'POS', 'STATE CODE', 'POS CODE', 'PLACE OF SUPPLY CODE'],
    ctin: ['GSTIN', 'GSTIN/UIN', 'GSTIN OF RECIPIENT', 'CUSTOMER GSTIN', 'RECIPIENT GSTIN', 'CUSTOMER GST NO', 'GSTIN/UIN OF RECIPIENT', 'PARTY GSTIN', 'CLIENT GSTIN', 'BUYER GSTIN'],
    rchrg: ['REVERSE CHARGE', 'REVERSE CHARGE TAX', 'RCHRG', 'RCM'],
    inv_typ: ['INVOICE TYPE', 'INV TYPE', 'TYPE'],
    sply_ty: ['SUPPLY TYPE', 'SUPPLY', 'SUPPLY TYPE (INTER/INTRA)', 'SPLY TYPE'],
    typ: ['TYPE OF SUPPLY', 'TYP', 'SUPPLY CATEGORY', 'E-COMMERCE/REGULAR'],
    exp_typ: ['EXPORT TYPE', 'EXPORT', 'WITH OR WITHOUT PAYMENT', 'WPAY/WOPAY'],
    nt_num: ['NOTE NUMBER', 'CREDIT NOTE NUMBER', 'DEBIT NOTE NUMBER', 'NOTE NO', 'CREDIT NOTE NO', 'DEBIT NOTE NO', 'CN NUMBER', 'DN NUMBER'],
    nt_dt: ['NOTE DATE', 'CREDIT NOTE DATE', 'DEBIT NOTE DATE'],
    ntty: ['NOTE TYPE', 'NOTE NATURE', 'CREDIT/DEBIT', 'CREDIT OR DEBIT'],
    omon: ['ORIGINAL MONTH', 'ORIGINAL PERIOD', 'ORIGINAL TAX PERIOD'],
    ad_amt: ['ADVANCE AMOUNT', 'ADVANCE', 'ADVANCE RECEIVED', 'ADVANCE ADJUSTED'],
    doc_num: ['DOCUMENT TYPE', 'DOC TYPE', 'SERIAL NO', 'DOC NUMBER TYPE', 'DOCUMENT NUMBER TYPE'],
    from: ['FROM', 'FROM NUMBER', 'FROM NO', 'SERIES FROM'],
    to: ['TO', 'TO NUMBER', 'TO NO', 'SERIES TO'],
    totnum: ['TOTAL DOCUMENTS', 'TOTAL NUMBERS', 'TOTAL', 'TOTNUM'],
    cancel: ['CANCELLED', 'CANCEL', 'CANCELLED DOCUMENTS'],
    net_issue: ['NET ISSUED', 'NET ISSUE', 'NET DOCUMENTS'],
    note_val: ['NOTE VALUE', 'NOTE AMOUNT', 'CREDIT NOTE VALUE', 'DEBIT NOTE VALUE'],
    b2b_flag: ['B2B', 'IS B2B', 'B2B?', 'B2B SUPPLY'],
    nil_amt: ['NIL RATED', 'NIL AMOUNT', 'NIL'],
    expt_amt: ['EXEMPTED', 'EXEMPT', 'EXEMPTED AMOUNT'],
    ngsup_amt: ['NON-GST', 'NON GST', 'NON GST SUPPLY', 'NON-GST SUPPLY']
  };

  var EXTRA_LOOKUP = Object.create(null);
  Object.keys(EXTRA).forEach(function (field) {
    EXTRA[field].forEach(function (alias) { EXTRA_LOOKUP[Columns.normHeader(alias)] = field; });
    EXTRA_LOOKUP[Columns.normHeader(field)] = field;
  });

  function fieldFor(header) {
    var canonical = Columns.canonical(header);
    if (canonical) {
      return {
        taxval: 'txval', taxable: 'txval', rate: 'rt', igst: 'iamt', cgst: 'camt',
        sgst: 'samt', cess: 'csamt', qty: 'qty', uqc: 'uqc', desc: 'desc', hsn: 'hsn_sc',
        val: 'val'
      }[canonical] || null;
    }
    var h = Columns.normHeader(header);
    return EXTRA_LOOKUP[h] || null;
  }

  // ---------------------------------------------------------------------------
  // Cell cleaning
  // ---------------------------------------------------------------------------

  function str(v) {
    if (v === undefined || v === null) return '';
    return String(v).replace(/\s+/g, ' ').trim();
  }

  function num(v) {
    if (typeof v === 'number') return isFinite(v) ? v : 0;
    if (v === undefined || v === null) return undefined;
    // Amounts arrive as "1,00,000.00" and "₹18,000"; rates as "18%" or
    // "18 %"; a textual rate as "18.00". What is left has to be a number.
    var s = String(v).replace(/[\u20b9,%\s]/g, '');
    if (s === '' || s === '-') return undefined;
    var n = Number(s);
    return isFinite(n) ? n : undefined;
  }

  function gstin(v) {
    return str(v).toUpperCase().replace(/\s+/g, '');
  }

  // Positions are two-digit strings. Excel turns "29" into 29; a state name
  // ("Karnataka") is mapped too, because books export the state, not the code.
  var STATE_CODES = {
    'JAMMU AND KASHMIR': '01', 'JAMMU & KASHMIR': '01', 'HIMACHAL PRADESH': '02', 'PUNJAB': '03',
    'CHANDIGARH': '04', 'UTTARAKHAND': '05', 'HARYANA': '06', 'DELHI': '07', 'RAJASTHAN': '08',
    'UTTAR PRADESH': '09', 'BIHAR': '10', 'SIKKIM': '11', 'ARUNACHAL PRADESH': '12', 'NAGALAND': '13',
    'MANIPUR': '14', 'MIZORAM': '15', 'TRIPURA': '16', 'MEGHALAYA': '17', 'ASSAM': '18',
    'WEST BENGAL': '19', 'JHARKHAND': '20', 'ODISHA': '21', 'ORISSA': '21', 'CHHATTISGARH': '22',
    'MADHYA PRADESH': '23', 'GUJARAT': '24', 'DADRA AND NAGAR HAVELI AND DAMAN AND DIU': '26',
    'DADRA & NAGAR HAVELI': '26', 'MAHARASHTRA': '27', 'KARNATAKA': '29', 'GOA': '30',
    'LAKSHADWEEP': '31', 'KERALA': '32', 'TAMIL NADU': '33', 'PUDUCHERRY': '34', 'PONDICHERRY': '34',
    'ANDAMAN AND NICOBAR ISLANDS': '35', 'TELANGANA': '36', 'ANDHRA PRADESH': '37', 'LADAKH': '38',
    'OTHER COUNTRY': '96', 'OTHER TERRITORY': '97', 'CENTRE JURISDICTION': '99'
  };

  function pos(v) {
    if (v === undefined || v === null || v === '') return '';
    if (typeof v === 'number') return String(Math.round(v)).padStart(2, '0');
    var s = str(v).toUpperCase();
    if (/^[0-9]{1,2}$/.test(s)) return s.padStart(2, '0');
    if (STATE_CODES[s]) return STATE_CODES[s];
    var noState = s.replace(/[^A-Z ]/g, '').replace(/\s+/g, ' ').trim();
    return STATE_CODES[noState] || s;
  }

  // Dates: DD-MM-YYYY is the GSTR-1 wire format. Spreadsheets carry a Date
  // (from the XLSX reader), "05-04-2026", "5/4/2026", "05.04.2026" or
  // "2026-04-05". Ambiguous dd/mm vs mm/dd is read day-first, as every Indian
  // book exports it, and reported when a swap would also be a real date.
  function date(v) {
    if (v === undefined || v === null || v === '') return { value: '', ambiguous: false };
    if (v instanceof Date) {
      if (isNaN(v.getTime())) return { value: '', ambiguous: false };
      // A spreadsheet date is a calendar day, not an instant. Excel stores it
      // as a serial and the reader turns that into UTC midnight, so the UTC
      // parts are the day the sheet says. A Date handed in as UTC midnight
      // (the test style) reads the same way; any other time is read on the
      // local clock, because that is the day a person made it.
      var utcMidnight = v.getUTCHours() === 0 && v.getUTCMinutes() === 0 && v.getUTCSeconds() === 0;
      var y = utcMidnight ? v.getUTCFullYear() : v.getFullYear();
      var mo = utcMidnight ? v.getUTCMonth() : v.getMonth();
      var d = utcMidnight ? v.getUTCDate() : v.getDate();
      return { value: pad(d) + '-' + pad(mo + 1) + '-' + y, ambiguous: false };
    }
    var s = str(v);
    var m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
    if (m) return { value: pad(Number(m[3])) + '-' + pad(Number(m[2])) + '-' + m[1], ambiguous: false };
    m = /^(\d{1,2})([-\/.])(\d{1,2})[-\/.](\d{4})$/.exec(s);
    if (m) {
      var d = Number(m[1]);
      var mo = Number(m[3]);
      // Only a slash is ambiguous: "05-04-2026" is the wire format and is
      // always day-first, while "5/4/2026" could be either convention.
      var ambiguous = m[2] === '/' && d <= 12 && mo <= 12 && d !== mo;
      return { value: pad(d) + '-' + pad(mo) + '-' + m[4], ambiguous: ambiguous };
    }
    return { value: s, ambiguous: false };
  }

  function pad(n) { return String(n).padStart(2, '0'); }

  var TRUE_SET = { 'Y': 1, 'YES': 1, 'TRUE': 1, '1': 1, 'RCM': 1 };

  function yn(v, fallback) {
    if (v === undefined || v === null || str(v) === '') return fallback;
    if (typeof v === 'boolean') return v ? 'Y' : 'N';
    return TRUE_SET[str(v).toUpperCase()] ? 'Y' : 'N';
  }

  function supplyType(v) {
    var s = str(v).toUpperCase();
    if (!s) return '';
    if (/INTRA|WITHIN|CGST/.test(s)) return 'INTRA';
    if (/INTER|IGST/.test(s)) return 'INTER';
    return s;
  }

  function normTyp(v) {
    var s = str(v).toUpperCase().replace(/\s+/g, '');
    if (!s) return 'OE';
    if (s === 'E' || /ECOMMERCE|E-COMMERCE/.test(s)) return 'E';
    return s.slice(0, 2) === 'OE' ? 'OE' : s.slice(0, 2);
  }

  // ---------------------------------------------------------------------------
  // Header detection and section classification
  // ---------------------------------------------------------------------------

  var SIGNALS = {
    document: ['inum'],
    note: ['nt_num'],
    exportType: ['exp_typ'],
    advance: ['ad_amt'],
    docRange: ['from', 'to'],
    nilSplit: ['nil_amt', 'expt_amt', 'ngsup_amt']
  };

  function has(fields, set) {
    return set.some(function (f) { return fields.indexOf(f) !== -1; });
  }

  function findHeader(rows) {
    for (var r = 0; r < Math.min(rows.length, 30); r++) {
      var row = rows[r] || [];
      var fields = row.map(fieldFor);
      var known = fields.filter(Boolean);
      if (known.length < 2) continue;
      // A header has to name something that can anchor a table: a document
      // number, an HSN code, a document range, a nil column, a rate with a
      // taxable value, or an advance with its place of supply.
      var strong = has(fields, ['inum', 'nt_num', 'hsn_sc', 'from']) ||
        (has(fields, ['rt']) && has(fields, ['txval'])) ||
        (has(fields, ['ad_amt']) && has(fields, ['pos'])) ||
        has(fields, SIGNALS.nilSplit);
      if (strong) return { index: r, fields: fields, headers: row };
    }
    return null;
  }

  // Which GSTR-1 section is this header row?
  function classify(fields) {
    var hasRate = fields.indexOf('rt') !== -1;
    var hasTaxable = fields.indexOf('txval') !== -1;
    var hasGstin = fields.indexOf('ctin') !== -1;
    if (has(fields, SIGNALS.docRange)) return { section: 'doc_issue', document: false };
    if (has(fields, SIGNALS.note)) {
      if (has(fields, ['pos']) && hasGstin) return { section: 'cdnr', document: true, grouped: true, group: 'ctin', child: 'nt' };
      return { section: 'cdnur', document: true, grouped: false };
    }
    if (has(fields, SIGNALS.exportType)) return { section: 'exp', document: true, grouped: true, group: 'exp_typ', child: 'inv' };
    if (has(fields, ['hsn_sc'])) {
      return { section: 'hsn', document: false, hsn: true };
    }
    if (has(fields, ['inum'])) {
      if (has(fields, ['pos']) && hasGstin) return { section: 'b2b', document: true, grouped: true, group: 'ctin', child: 'inv' };
      if (has(fields, ['pos']) && !hasGstin) {
        return { section: 'b2cl', document: true, grouped: true, group: 'pos', child: 'inv' };
      }
      return { section: 'b2b', document: true, grouped: true, group: 'ctin', child: 'inv' };
    }
    if (has(fields, SIGNALS.advance)) return { section: 'at', document: false, advance: true };
    if (has(fields, SIGNALS.nilSplit)) return { section: 'nil', document: false };
    if (hasRate && hasTaxable) {
      return { section: 'b2cs', document: false, summary: true };
    }
    return null;
  }

  // ---------------------------------------------------------------------------
  // Row -> document
  // ---------------------------------------------------------------------------

  function cell(row, fields, name) {
    var i = fields.indexOf(name);
    return i === -1 ? '' : row[i];
  }

  // A cell by any of several field names, first one the header carries.
  function firstCell(row, fields, names) {
    for (var i = 0; i < names.length; i++) {
      var v = cell(row, fields, names[i]);
      if (str(v) !== '') return v;
    }
    return '';
  }

  function hasValue(v) { return str(v) !== ''; }

  // Document type codes, as the return uses them. A sheet says "Invoice",
  // "Credit Note" or "Debit Note"; the upload wants 1 / 5 / 6. A B2C invoice
  // above the threshold is 7, a bill of supply 2 and a receipt voucher 3, which
  // is why a heading table uses "Document Type" for the serial number.
  var DOC_TYPE_WORDS = {
    'INVOICE': 1, 'TAX INVOICE': 1, 'INV': 1,
    'BILL OF SUPPLY': 2, 'BILL': 2,
    'RECEIPT VOUCHER': 3, 'RECEIPT': 3, 'ISSUE VOUCHER': 3,
    'REVISED INVOICE': 4,
    'CREDIT NOTE': 5, 'CREDIT': 5, 'CN': 5,
    'DEBIT NOTE': 6, 'DEBIT': 6, 'DN': 6,
    'B2CL': 7, 'B2C LARGE': 7, 'INVOICE (B2CL)': 7,
    'EXPORT': 8, 'SEZ': 8
  };

  function docType(v) {
    if (v === undefined || v === null || str(v) === '') return undefined;
    if (typeof v === 'number') return Math.round(v);
    var n = Number(str(v));
    if (isFinite(n) && n > 0) return n;
    return DOC_TYPE_WORDS[str(v).toUpperCase()] || undefined;
  }

  // The state a GSTIN belongs to. Used when a B2B sheet has no Place of Supply
  // column, which is common because the invoice's state is the recipient's.
  function stateOfGstin(g) {
    return /^[0-9]{2}/.test(g) ? g.slice(0, 2) : '';
  }

  // Group rows by their key into the { ctin, inv: [...] } / { pos, inv: [...] }
  // shape the schema expects. Items are collapsed per invoice by rate: a sheet
  // carries one line per item, an invoice's itms is one entry per rate.
  function buildInvoices(rows, header, meta, report) {
    var fields = header.fields;
    var byKey = new Map();
    // Each document line is an item; the document data lives on every line.
    var seenDocs = new Map();
    rows.forEach(function (row, i) {
      if (!row || !row.length) return;
      var docNo = str(cell(row, fields, 'inum') || cell(row, fields, 'nt_num'));
      if (!docNo) { if (report) report.skippedRows.push({ line: header.index + i + 2, reason: 'no document number' }); return; }
      var docKey = [gstin(cell(row, fields, 'ctin')), pos(cell(row, fields, 'pos')), docNo.toUpperCase()].join('|');
      if (!seenDocs.has(docKey)) {
        var doc = { docNo: docNo, invoiceDate: date(cell(row, fields, 'idt') || cell(row, fields, 'nt_dt')), items: [] };
        var val = num(firstCell(row, fields, ['val', 'note_val']));
        doc.val = val === undefined ? 0 : val;
        doc.gstin = gstin(cell(row, fields, 'ctin'));
        doc.pos = pos(cell(row, fields, 'pos')) || stateOfGstin(doc.gstin);
        doc.rchrg = yn(cell(row, fields, 'rchrg'), 'N');
        doc.invtyp = str(cell(row, fields, 'inv_typ')).toUpperCase() || 'R';
        doc.noteType = str(cell(row, fields, 'ntty')).toUpperCase() || 'C';
        doc.expType = str(cell(row, fields, 'exp_typ')).toUpperCase();
        doc.docType = docType(cell(row, fields, 'doc_num'));
        seenDocs.set(docKey, doc);
        byKey.set(docKey, doc);
        if (doc.invoiceDate.ambiguous && report) report.ambiguousDates.push(header.index + i + 2);
      }
      var doc2 = seenDocs.get(docKey);
      var rt = num(cell(row, fields, 'rt'));
      var txval = num(cell(row, fields, 'txval'));
      var iamt = num(cell(row, fields, 'iamt')) || 0;
      var camt = num(cell(row, fields, 'camt')) || 0;
      var samt = num(cell(row, fields, 'samt')) || 0;
      var csamt = num(cell(row, fields, 'csamt')) || 0;
      if (rt === undefined || txval === undefined) {
        if (report) report.skippedRows.push({ line: header.index + i + 2, reason: 'no rate or taxable value' });
        return;
      }
      var existing = doc2.items.filter(function (it) { return Math.abs(it.rt - rt) < 1e-9; })[0];
      if (existing) {
        existing.txval += txval; existing.iamt += iamt; existing.camt += camt; existing.samt += samt; existing.csamt += csamt;
      } else {
        doc2.items.push({ rt: rt, txval: txval, iamt: iamt, camt: camt, samt: samt, csamt: csamt });
      }
    });
    // An invoice value the sheet does not carry is the taxable value plus
    // every tax head of its lines, which is what the invoice means. The B2B
    // schema needs a value, so leaving it 0 would be a silent lie.
    var result = Array.from(byKey.values());
    result.forEach(function (d) {
      if (!d.val) {
        d.val = d.items.reduce(function (sum, it) { return sum + it.txval + it.iamt + it.camt + it.samt + it.csamt; }, 0);
      }
    });
    return result;
  }

  // One sheet -> one section's rows. Returns { section, value } where value is
  // the array (or hsn object) that goes under the section key.
  function sheetToSection(rows, report) {
    var header = findHeader(rows);
    if (!header) {
      report.unclassified.push({ sheet: report.sheet, headers: [], reason: 'no header row with recognisable column names' });
      return null;
    }
    var cls = classify(header.fields);
    if (!cls) {
      report.unclassified.push({ sheet: report.sheet, headers: header.headers.map(str), reason: 'header found but it does not name a section' });
      return null;
    }
    var dataRows = rows.slice(header.index + 1);
    var fields = header.fields;

    if (cls.section === 'hsn') {
      var out = { hsn_b2b: [], hsn_b2c: [] };
      dataRows.forEach(function (row) {
        var code = str(cell(row, fields, 'hsn_sc')).replace(/\s+/g, '');
        if (!code) return;
        code = restoreLeadingZeros(code);
        var isB2b = yn(cell(row, fields, 'b2b_flag'), 'N') === 'Y';
        var target = isB2b ? 'hsn_b2b' : 'hsn_b2c';
        out[target].push({
          hsn_sc: code,
          num: out.hsn_b2b.length + out.hsn_b2c.length + 1,
          desc: str(cell(row, fields, 'desc')),
          uqc: str(cell(row, fields, 'uqc')).toUpperCase() || 'OTH',
          qty: num(cell(row, fields, 'qty')) || 0,
          rt: num(cell(row, fields, 'rt')) || 0,
          txval: num(cell(row, fields, 'txval')) || 0,
          iamt: num(cell(row, fields, 'iamt')) || 0,
          camt: num(cell(row, fields, 'camt')) || 0,
          samt: num(cell(row, fields, 'samt')) || 0,
          csamt: num(cell(row, fields, 'csamt')) || 0
        });
      });
      return { section: 'hsn', value: out };
    }

    if (cls.section === 'doc_issue') {
      var det = [];
      dataRows.forEach(function (row) {
        var from = str(cell(row, fields, 'from'));
        if (!from) return;
        var docNum = num(cell(row, fields, 'doc_num'));
        det.push({
          doc_num: docNum === undefined ? 1 : Math.round(docNum),
          docs: [{
            num: 1,
            from: from,
            to: str(cell(row, fields, 'to')) || from,
            totnum: num(cell(row, fields, 'totnum')) || 0,
            cancel: num(cell(row, fields, 'cancel')) || 0,
            net_issue: num(cell(row, fields, 'net_issue')) || 0
          }]
        });
      });
      return det.length ? { section: 'doc_issue', value: { doc_det: det } } : null;
    }

    if (cls.section === 'nil') {
      var nilRows = [];
      dataRows.forEach(function (row) {
        var sply = str(cell(row, fields, 'sply_ty')).toUpperCase();
        if (!sply) return;
        nilRows.push({ sply_ty: sply, nil_amt: num(cell(row, fields, 'nil_amt')) || 0, expt_amt: num(cell(row, fields, 'expt_amt')) || 0, ngsup_amt: num(cell(row, fields, 'ngsup_amt')) || 0 });
      });
      return nilRows.length ? { section: 'nil', value: { inv: nilRows } } : null;
    }

    if (cls.section === 'b2cs' || cls.section === 'at') {
      var list = [];
      dataRows.forEach(function (row) {
        var p = pos(cell(row, fields, 'pos'));
        var rt = num(cell(row, fields, 'rt'));
        if (!p || rt === undefined) return;
        var entry = {
          pos: p,
          sply_ty: supplyType(cell(row, fields, 'sply_ty')) || 'INTRA',
          rt: rt,
          [cls.section === 'at' ? 'ad_amt' : 'txval']: num(cell(row, fields, cls.section === 'at' ? 'ad_amt' : 'txval')) || 0,
          iamt: num(cell(row, fields, 'iamt')) || 0,
          camt: num(cell(row, fields, 'camt')) || 0,
          samt: num(cell(row, fields, 'samt')) || 0,
          csamt: num(cell(row, fields, 'csamt')) || 0
        };
        if (cls.section === 'b2cs') entry.typ = normTyp(cell(row, fields, 'typ'));
        list.push(entry);
      });
      return list.length ? { section: cls.section, value: list } : null;
    }

    // Document-wise sections
    var docs = buildInvoices(dataRows, header, null, report);
    if (!docs.length) return null;

    if (cls.section === 'cdnr' || cls.section === 'cdnur') {
      var notes = docs.map(function (d) {
        var note = {
          ntty: d.noteType,
          nt_num: d.docNo,
          nt_dt: d.invoiceDate.value,
          val: d.val,
          pos: d.pos,
          itms: d.items.map(function (it, i) { return { num: i + 1, itm_det: it }; })
        };
        if (cls.section === 'cdnur') { note.typ = 'B2CL'; }
        else { note.rchrg = d.rchrg; note.inv_typ = d.invtyp; }
        return note;
      });
      if (cls.section === 'cdnur') return { section: 'cdnur', value: notes };
      // Group notes by recipient, as the schema nests them.
      var byCt = new Map();
      notes.forEach(function (n, i) {
        var ct = docs[i].gstin || '';
        if (!byCt.has(ct)) byCt.set(ct, []);
        byCt.get(ct).push(n);
      });
      return {
        section: 'cdnr',
        value: Array.from(byCt.entries()).map(function (pair) { return { ctin: pair[0], nt: pair[1] }; })
      };
    }

    if (cls.section === 'exp') {
      var byType = new Map();
      docs.forEach(function (d) {
        var t = d.expType || 'WPAY';
        if (!byType.has(t)) byType.set(t, []);
        byType.get(t).push({
          inum: d.docNo, idt: d.invoiceDate.value, val: d.val,
          itms: d.items.map(function (it, i) {
            return { num: i + 1, itm_det: { rt: it.rt, txval: it.txval, iamt: it.iamt, csamt: it.csamt } };
          })
        });
      });
      return {
        section: 'exp',
        value: Array.from(byType.entries()).map(function (pair) { return { exp_typ: pair[0], inv: pair[1] }; })
      };
    }

    // B2B or B2C large
    var isB2b = cls.section === 'b2b';
    var grouped = new Map();
    docs.forEach(function (d) {
      var key = isB2b ? d.gstin : d.pos;
      if (!grouped.has(key)) grouped.set(key, []);
      var inv = {
        inum: d.docNo,
        idt: d.invoiceDate.value,
        val: d.val,
        itms: d.items.map(function (it, i) { return { num: i + 1, itm_det: it }; })
      };
      if (isB2b) {
        inv.inv_typ = d.invtyp;
        inv.pos = d.pos;
        inv.rchrg = d.rchrg;
      }
      grouped.get(key).push(inv);
    });
    var arr = Array.from(grouped.entries()).map(function (pair) {
      var g = {};
      g[isB2b ? 'ctin' : 'pos'] = pair[0];
      g.inv = pair[1];
      return g;
    });
    return { section: cls.section, value: arr };
  }

  // ---------------------------------------------------------------------------
  // Workbook metadata: a "Meta" / "Header" sheet, or a title block above the
  // first table. GSTIN, period and version are what the return identity needs.
  // ---------------------------------------------------------------------------
  var META_KEYS = {
    Gstin: 'gstin', 'GSTIN': 'gstin', 'GSTIN/UIN': 'gstin',
    Period: 'fp', Month: 'fp', 'Return Period': 'fp', 'Financial Period': 'fp', 'Tax Period': 'fp',
    Version: 'version'
  };

  function readMeta(rows) {
    var meta = {};
    rows.slice(0, 30).forEach(function (row) {
      var label = Columns.normHeader(row[0]);
      var key = META_KEYS[row[0]] || META_KEYS[label] || META_KEYS[str(row[0]).replace(/[^A-Za-z]/g, '')];
      if (!key) return;
      var v = str(row[1]);
      if (!v) return;
      meta[key] = key === 'gstin' ? gstin(v) : v;
    });
    return meta;
  }

  // "April 2026", "042026", "04-2026", "2026-04" -> MMYYYY
  function period(v) {
    var s = str(v);
    if (!s) return '';
    if (/^(0[1-9]|1[0-2])[0-9]{4}$/.test(s)) return s;
    var m = /^([0-9]{1,2})[-\/.]([0-9]{4})$/.exec(s);
    if (m) return pad(Number(m[1])) + m[2];
    var months = { JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6, JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12 };
    m = /^([A-Za-z]+)\s*[-\/ ]?\s*([0-9]{4})$/.exec(s);
    if (m) {
      var mm = months[m[1].slice(0, 3).toUpperCase()];
      if (mm) return pad(mm) + m[2];
    }
    m = /^([0-9]{4})[-\/.]([0-9]{1,2})$/.exec(s);
    if (m) return pad(Number(m[2])) + m[1];
    return s;
  }

  // ---------------------------------------------------------------------------
  // Public conversion
  // ---------------------------------------------------------------------------

  function mergeSections(a, b) {
    var out = Object.assign({}, a);
    Object.keys(b).forEach(function (k) {
      if (k === 'hsn') {
        out.hsn = out.hsn || {};
        ['hsn_b2b', 'hsn_b2c', 'data'].forEach(function (t) {
          if (b.hsn[t] && b.hsn[t].length) out.hsn[t] = (out.hsn[t] || []).concat(b.hsn[t]);
        });
        return;
      }
      if (k === 'nil') {
        out.nil = { inv: ((out.nil && out.nil.inv) || []).concat((b.nil && b.nil.inv) || []) };
        return;
      }
      if (Array.isArray(b[k])) out[k] = (out[k] || []).concat(b[k]);
      else out[k] = b[k];
    });
    return out;
  }

  // One workbook -> one GSTR-1 document. options.mode decides the identity:
  //   one      every sheet is one return (default)
  //   perSheet one document per sheet (a file that mixes clients)
  //   perFile  the caller merges the workbooks first and calls this per file
  function toDocument(worksheets, options) {
    options = options || {};
    var meta = {};
    var report = {
      sheets: [], skippedRows: [], ambiguousDates: [], unclassified: [], sections: {}, warnings: []
    };
    var sections = {};
    (worksheets || []).forEach(function (sheet) {
      var first = (sheet.rows || [])[0] || [];
      var looksLikeMeta = !findHeader(sheet.rows || []) && first.some(function (c) { return /^(gstin|period|month|tax period|return period|financial period|version)$/i.test(str(c)); });
      if (looksLikeMeta) {
        meta = Object.assign(meta, readMeta(sheet.rows || []));
        report.sheets.push({ name: sheet.name, kind: 'meta', rows: 0 });
        return;
      }
      report.sheet = sheet.name;
      var got = sheetToSection(sheet.rows || [], report);
      if (!got) {
        report.sheets.push({ name: sheet.name, kind: 'unclassified', rows: (sheet.rows || []).length });
        return;
      }
      sections = mergeSections(sections, { [got.section]: got.value });
      report.sheets.push({ name: sheet.name, kind: 'data', section: got.section, rows: (sheet.rows || []).length });
      report.sections[got.section] = (report.sections[got.section] || 0) + 1;
    });

    var identity = {
      gstin: gstin(options.gstin || meta.gstin || ''),
      fp: period(options.fp || meta.fp || ''),
      version: str(options.version || meta.version || '')
    };
    if (!identity.gstin) report.warnings.push('No GSTIN in the workbook. Add a "Meta" sheet with GSTIN / Period, or enter it in the merger’s identity bar.');
    if (!identity.fp) report.warnings.push('No return period in the workbook (MMYYYY).');
    if (report.ambiguousDates.length) report.warnings.push(report.ambiguousDates.length + ' date(s) could be read either as day-first or month-first; they were read day-first (DD-MM-YYYY), the Indian convention.');

    var doc = { gstin: identity.gstin, fp: identity.fp };
    if (identity.version) doc.version = identity.version;
    Object.keys(sections).forEach(function (k) { doc[k] = sections[k]; });
    return { document: doc, report: report, meta: meta };
  }

  // A workbook with one sheet per branch/client cannot become one return;
  // this splits it so the merger keeps its "different GSTINs stop the merge"
  // rule working on the result.
  function splitSheets(worksheets) {
    return (worksheets || []).map(function (sheet) {
      var r = toDocument([sheet], {});
      return { name: sheet.name, document: r.document, report: r.report };
    });
  }

  return {
    toDocument: toDocument,
    splitSheets: splitSheets,
    classify: classify,
    findHeader: findHeader,
    date: date,
    pos: pos,
    period: period
  };
});
