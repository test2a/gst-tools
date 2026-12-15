/*
 * Spreadsheet column aliases — one table for every place the tools read a
 * header row (the GSTR-9 HSN importer, and the Excel reader behind the
 * merger's "merge a spreadsheet" mode).
 *
 * Real exports name the same field a dozen ways: "Taxable Value", "Taxable
 * Value (₹)", "TXVAL", "txval", "Taxable val." — a clean header mapper has to
 * survive all of them. Normalisation folds case, punctuation and whitespace,
 * then a fixed alias table (not fuzzy matching beyond a few well-known
 * spellings) decides the field, so an ambiguous "Amount" column is never
 * guessed into a tax head.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.GSTColumns = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Canonical GSTR-9 HSN field names.
  var CANON = ['hsn', 'desc', 'uqc', 'qty', 'rate', 'taxable', 'igst', 'cgst', 'sgst', 'cess'];

  // Normalise a header cell: squeeze spaces, drop punctuation that export
  // tools scatter through headers (dots, brackets, ₹, %, slashes) and case.
  function normHeader(value) {
    return String(value === undefined || value === null ? '' : value)
      .replace(/\u00a0/g, ' ')
      .replace(/\(.*?\)/g, ' ')           // "(₹)", "(Rs.)", "(in INR)"
      .replace(/[\u20b9]/g, ' ')
      .replace(/[.,;:'"`_\-/\\|()[\]{}%&*]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .toUpperCase();
  }

  // Exact normalised aliases. The order matters only for readability.
  var ALIASES = {
    hsn: ['HSN', 'HSN CODE', 'HSN/SAC', 'HSN SAC', 'HSNSC', 'HSN SC', 'SAC', 'SAC CODE',
      'SERVICE ACCOUNTING CODE', 'CODE', 'HSNSAC', 'HSN/SAC CODE', 'HSNSAC CODE', 'HSNSACCODE'],
    desc: ['DESCRIPTION', 'DESC', 'PRODUCT DESCRIPTION', 'ITEM DESCRIPTION', 'HSN DESCRIPTION',
      'DESCRIPTION OF GOODS', 'DESCRIPTION OF GOODS/SERVICES', 'GOODS DESCRIPTION', 'SERVICE DESCRIPTION',
      'PARTICULARS', 'PRODUCT', 'ITEM', 'NAME OF PRODUCT', 'NAME OF GOODS', 'NAME OF SERVICE'],
    uqc: ['UQC', 'UOM', 'UNIT', 'UNITS', 'UNIT OF MEASUREMENT', 'UNIT OF QUANTITY', 'UNIT QUANTITY CODE',
      'QUANTITY UNIT', 'UNIT OF MEASURE', 'U/QC', 'UQCS'],
    qty: ['QTY', 'QUANTITY', 'TOTAL QUANTITY', 'QTY.', 'QUANTITY SOLD', 'TOTAL QTY'],
    rate: ['RT', 'RATE', 'TAX RATE', 'GST RATE', 'RATE OF TAX', 'RATE', 'GSTRATE', 'TAXRATE', 'TAX RATE %', 'RT %'],
    taxable: ['TXVAL', 'TAXABLE VALUE', 'TAXABLE', 'TAXABLE AMOUNT', 'TAXABLE VAL', 'TAXABLE TURNOVER',
      'TAXABLE SUPPLIES', 'TOTAL TAXABLE VALUE', 'TX VAL', 'TAXABLEVALUE', 'NET TAXABLE VALUE', 'VALUE'],
    igst: ['IAMT', 'IGST', 'INTEGRATED TAX', 'IGST AMOUNT', 'IGST AMT', 'IGST VALUE'],
    cgst: ['CAMT', 'CGST', 'CENTRAL TAX', 'CGST AMOUNT', 'CGST AMT', 'CGST VALUE'],
    sgst: ['SAMT', 'SGST', 'STATE TAX', 'UTGST', 'SGST/UTGST', 'SGST AMOUNT', 'SGST AMT', 'SGST VALUE', 'UTGST AMOUNT'],
    cess: ['CSAMT', 'CESS', 'CESS AMOUNT', 'CESS AMT', 'COMPENSATION CESS']
  };

  var LOOKUP = Object.create(null);
  Object.keys(ALIASES).forEach(function (field) {
    ALIASES[field].forEach(function (alias) { LOOKUP[normHeader(alias)] = field; });
    LOOKUP[normHeader(field)] = field;
  });

  // The statutory names, and the phrases an ERP or a portal export uses that
  // are a tax head without naming it: "Integrated Tax Amount", "State/UT Tax
  // Amount", "Output CGST". The shared table (ALIASES) stays HSN-first; these
  // extend it rather than duplicate it.
  Object.assign(LOOKUP, {
    'INTEGRATED TAX': 'igst', 'INTEGRATED TAX AMOUNT': 'igst', 'IGST AMOUNT': 'igst',
    'CENTRAL TAX': 'cgst', 'CENTRAL TAX AMOUNT': 'cgst', 'CENTRAL GST': 'cgst', 'CGST AMOUNT': 'cgst',
    'STATE TAX': 'sgst', 'STATE TAX AMOUNT': 'sgst', 'STATE UT TAX': 'sgst', 'STATE UT TAX AMOUNT': 'sgst',
    'STATE TAX UTGST': 'sgst', 'UTGST': 'sgst', 'UTGST AMOUNT': 'sgst', 'STATE UTGST AMOUNT': 'sgst',
    'CESS AMOUNT': 'cess', 'COMPENSATION CESS AMOUNT': 'cess',
    'OUTPUT IGST': 'igst', 'OUTPUT CGST': 'cgst', 'OUTPUT SGST': 'sgst', 'OUTPUT CESS': 'cess',
    'IGST PAYABLE': 'igst', 'CGST PAYABLE': 'cgst', 'SGST PAYABLE': 'sgst',
    'TOTAL TAXABLE VALUE': 'taxable', 'TAXABLE AMOUNT': 'taxable', 'TAXABLE VALUE AMOUNT': 'taxable',
    'TAX RATE': 'rate', 'GST RATE PERCENT': 'rate', 'RATE PERCENT': 'rate', 'RATE OF GST': 'rate',
    'HSN RATE': 'rate', 'HSN TAX RATE': 'rate', 'RATE OF HSN': 'rate', 'TAX PERCENT': 'rate',
    'TOTAL QUANTITY': 'qty', 'QTY SOLD': 'qty', 'QUANTITY SOLD': 'qty',
    'TOTAL VALUE': 'val', 'NET VALUE': 'val', 'INVOICE VALUE': 'val',
    'UNIT OF MEASURE': 'uqc', 'UNITS OF MEASURE': 'uqc', 'UNIT QUANTITY CODE UQC': 'uqc'
  });

  // Return the canonical field for a header cell, or null when the header is
  // one the tools do not know (kept visible as "ignored" rather than guessed).
  function canonical(header) {
    var h = normHeader(header);
    if (!h) return null;
    return LOOKUP[h] || null;
  }

  // Apply an explicit mapping (field -> header string) over a header row.
  // The returned array holds a canonical field or null per column.
  function mapped(headerRow, explicit) {
    var out = headerRow.map(function (h) { return canonical(h); });
    if (explicit) {
      Object.keys(explicit).forEach(function (field) {
        var header = normHeader(explicit[field]);
        for (var i = 0; i < headerRow.length; i++) {
          if (normHeader(headerRow[i]) === header) { out[i] = field; return; }
        }
      });
    }
    return out;
  }

  // A header as the alignment check sees it: the digits and the words that
  // tell one head from another, with the boilerplate an export wraps them in
  // ("Amount", "Total", "Value", "Tax") dropped. "Integrated Tax Amount" and
  // "IGST Amt" then both reduce to "INTEGRATED TAX" and align; "Taxable Aus"
  // and "Tax Amount" do not.
  var NOISE = { AMOUNT: 1, AMT: 1, TOTAL: 1, VALUE: 1, TAX: 1, RS: 1, INR: 1, INCL: 1, EXCL: 1, OF: 1, THE: 1, PERCENT: 1, PCT: 1, DECIMAL: 1, AND: 1, FOR: 1 };
  function alignKey(header) {
    var words = normHeader(header).split(' ').filter(function (w) {
      return w && !NOISE[w];
    });
    return words.join(' ');
  }

  // Pair two header rows column by column (a title row above the real one,
  // or a two-row header). A column aligns when the two names share a word
  // ("TAXABLE" in "Taxable Aus" and "Taxable Value"). Returns the mapping from
  // the *source* header to the *target* header's field set, or nulls.
  function align(sourceHeaders, targetHeaders) {
    var srcKeys = sourceHeaders.map(alignKey);
    var tgtKeys = targetHeaders.map(alignKey);
    return srcKeys.map(function (key) {
      if (!key) return null;
      var best = -1;
      var bestScore = 0;
      tgtKeys.forEach(function (tkey, i) {
        if (!tkey || tkey === key) { if (tkey === key) { best = i; bestScore = 999; } return; }
        var sw = key.split(' ');
        var tw = tkey.split(' ');
        var shared = sw.filter(function (w) { return tw.indexOf(w) !== -1; }).length;
        if (shared > bestScore) { bestScore = shared; best = i; }
      });
      return bestScore > 0 ? best : null;
    });
  }

  return {
    CANON: CANON,
    ALIASES: ALIASES,
    normHeader: normHeader,
    canonical: canonical,
    mapped: mapped,
    alignKey: alignKey,
    align: align
  };
});
