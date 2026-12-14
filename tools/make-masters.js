/*
 * Regenerates the HSN / SAC index inside js/masters.js.
 *
 *   node tools/make-masters.js                     # rebuild from the copy stored in this file
 *   node tools/make-masters.js --update <file>     # import a fresh HSN_SAC.xlsx (needs XLSX -> JSON first)
 *   node tools/make-masters.js --in <list.json>    # import a JSON list: [{ code, desc, type }]
 *
 * The GST portal publishes the master as HSN_SAC.xlsx (Services & User
 * Services & Search HSN/SAC & Download HSN in Excel Format). Convert that sheet
 * to JSON rows with columns code, desc, type before running --in. The index
 * written here is "code|g" for goods and "code|s" for services, which is the
 * only part of the master the matcher needs; descriptions stay in the portal
 * and in the source spreadsheet.
 */
'use strict';

var fs = require('fs');
var path = require('path');

var MASTERS = path.join(__dirname, '..', 'js', 'masters.js');
var MARK_START = 'var HSN_RAW = ';
var MARK_END = ';';

function readSource(file) {
  var raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!Array.isArray(raw)) {
    if (raw && Array.isArray(raw.data)) raw = raw.data;
    else throw new Error('Expected a JSON array of { code, desc, type } rows');
  }
  var out = [];
  var skipped = 0;
  raw.forEach(function (row) {
    var code = String(row && row.code !== undefined ? row.code : '').replace(/\s+/g, '');
    var type = String((row && row.type) || '').toLowerCase();
    if (!/^[0-9]{2,10}$/.test(code)) { skipped++; return; }
    // Anything in the 99 chapter that is not explicitly a good is a service.
    if (!(type === 'services' || type === 'g')) {
      type = /^99/.test(code) ? 'services' : 'goods';
    }
    out.push(code + '|' + (type === 'services' ? 's' : 'g'));
  });
  // De-duplicate, keep the longest (most specific) first only where the exact
  // key repeats. Sort numerically so the file is stable across regenerations.
  var seen = new Set();
  out = out.filter(function (k) {
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  out.sort(function (a, b) {
    var ca = a.split('|')[0], cb = b.split('|')[0];
    if (ca.length !== cb.length) return ca.length - cb.length;
    return ca < cb ? -1 : ca > cb ? 1 : 0;
  });
  return { index: out, skipped: skipped };
}

function wrap(index) {
  // A compact array literal, 8 entries per line, stays readable in a diff.
  var lines = [];
  for (var i = 0; i < index.length; i += 8) {
    lines.push('    ' + index.slice(i, i + 8).map(function (k) { return JSON.stringify(k); }).join(', '));
  }
  return '[' + (lines.length ? '\n' + lines.join(',\n') + '\n  ' : '') + ']';
}

function writeIndex(index) {
  var source = fs.readFileSync(MASTERS, 'utf8');
  var start = source.indexOf(MARK_START);
  if (start === -1) throw new Error('HSN_RAW marker not found in js/masters.js');
  var valueStart = start + MARK_START.length;
  var end = source.indexOf(MARK_END, valueStart);
  if (end === -1) throw new Error('HSN_RAW terminator not found');
  var next = source.slice(0, valueStart) + wrap(index) + source.slice(end);
  fs.writeFileSync(MASTERS, next);
  console.log('Wrote ' + index.length + ' codes to ' + path.relative(process.cwd(), MASTERS));
}

var args = process.argv.slice(2);
var inFile = null;
for (var i = 0; i < args.length; i++) {
  if (args[i] === '--in' || args[i] === '--update') inFile = args[i + 1];
}

if (inFile) {
  var source = readSource(inFile);
  if (source.skipped) console.log('Skipped ' + source.skipped + ' rows without a numeric code');
  if (!source.index.length) throw new Error('No usable codes in ' + inFile);
  writeIndex(source.index);
} else {
  // No new data: rebuild the index from the copy already in masters.js, so a
  // hand-edited or re-sorted file can be normalised without any download.
  var current = require(MASTERS).HSN_RAW;
  writeIndex(current.slice());
  console.log('Rebuilt from the copy in masters.js. Pass --in <file.json> to import a new master.');
}
