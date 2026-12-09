#!/usr/bin/env node
/*
 * Validate one or more GSTR-1 JSON files, or merge them from the command line.
 *
 *   node tools/validate.js file.json
 *   node tools/validate.js --merge GSTR1_merged.json a.json b.json
 *
 * Exit code 0 when every input and the merged output are schema-valid.
 */
'use strict';

var fs = require('fs');
var path = require('path');
var Core = require('../js/gstr1-core.js');

var args = process.argv.slice(2);
var mergeAt = args.indexOf('--merge');
var mergeMode = mergeAt !== -1;
var outPath = mergeMode ? args[mergeAt + 1] : null;
var inputs = mergeMode ? args.filter(function (_, i) { return i !== mergeAt && i !== mergeAt + 1; }) : args;

if (!inputs.length || (mergeMode && !outPath)) {
  console.error('Usage: node tools/validate.js <file.json> [...]');
  console.error('       node tools/validate.js --merge <out.json> <file.json> [...]');
  process.exit(2);
}

function load(file) {
  var text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  return JSON.parse(text);
}

function printIssues(name, issues) {
  issues.forEach(function (i) {
    var sev = i.severity === 'error' ? 'ERROR' : i.severity === 'warning' ? 'WARN ' : 'INFO ';
    console.log('  ' + sev + ' ' + i.path + '  ' + i.message);
  });
}

var files = [];
var failed = false;
inputs.forEach(function (file) {
  try {
    var json = load(file);
    files.push({ name: path.basename(file), size: fs.statSync(file).size, json: json });
  } catch (e) {
    failed = true;
    console.log('FAIL  ' + file + '  ' + e.message);
  }
});

if (!files.length) process.exit(1);

var result;
try {
  result = Core.mergeFiles(files, {});
} catch (e) {
  console.error('Merge crashed: ' + (e && e.stack ? e.stack : e));
  process.exit(1);
}

result.files.forEach(function (f) {
  var status = f.errors ? 'FAIL' : f.warnings ? 'WARN' : 'OK  ';
  console.log(status + '  ' + f.name + '  sections=' + (f.presentSections || []).length +
    ' documents=' + (f.totals.documents || 0) + ' taxable=' + Core.formatINR(f.totals.taxable) +
    ' errors=' + f.errors + ' warnings=' + f.warnings);
  if (f.errors || f.warnings) printIssues(f.name, f.issues);
  if (f.errors) failed = true;
});

console.log('\nOutput: ' + (result.blocking ? 'BLOCKED' : result.validation.valid ? 'SCHEMA-VALID' : 'INVALID') +
  '  documents=' + (result.report.totals.output.documents || 0) +
  '  taxable=' + Core.formatINR(result.report.totals.output.taxable) +
  '  errors=' + result.validation.errors.length +
  '  warnings=' + result.validation.warnings.length);

if (result.blocking) {
  result.identity.conflicts.forEach(function (c) { console.log('  BLOCK  ' + c.message); });
  failed = true;
}
result.validation.errors.forEach(function (e) { console.log('  ERROR  ' + e.path + '  ' + e.message); });
result.validation.warnings.forEach(function (w) { console.log('  WARN   ' + w.path + '  ' + w.message); });

if (!result.validation.valid) failed = true;

if (mergeMode) {
  fs.writeFileSync(outPath, result.outputText + '\n');
  fs.writeFileSync(outPath.replace(/\.json$/i, '') + '.report.json', JSON.stringify(result.report, null, 2) + '\n');
  console.log('Wrote ' + outPath + ' and ' + outPath.replace(/\.json$/i, '') + '.report.json');
}

process.exit(failed ? 1 : 0);
