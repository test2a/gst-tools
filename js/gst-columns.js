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

  return {
    CANON: CANON,
    ALIASES: ALIASES,
    normHeader: normHeader,
    canonical: canonical,
    mapped: mapped
  };
});
