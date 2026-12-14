/*
 * A tiny XLSX writer for tests: builds a real workbook (ZIP of XML parts)
 * from an array of sheets, each an array of rows, each an array of cells.
 * Numbers are written as numbers, everything else as shared strings. Enough
 * to exercise the reader without checking a binary fixture into the repo.
 */
'use strict';

var zlib = require('zlib');

// Excel's serial day count, 1899-12-30.
var EPOCH = Date.UTC(1899, 11, 30);

function makeXlsx(rowsBySheet, sheetNames) {
  var shared = [];
  var usesDates = false;
  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }
  var sheetXml = rowsBySheet.map(function (rows) {
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>' +
      rows.map(function (cells, r) {
        return '<row r="' + (r + 1) + '">' + cells.map(function (v, c) {
          var ref = String.fromCharCode(65 + c) + (r + 1);
          if (typeof v === 'number') return '<c r="' + ref + '"><v>' + v + '</v></c>';
          if (v instanceof Date) {
            // A date cell is a serial number with the built-in date style 1.
            usesDates = true;
            var serial = (Date.UTC(v.getUTCFullYear(), v.getUTCMonth(), v.getUTCDate()) - EPOCH) / 86400000;
            return '<c r="' + ref + '" s="1"><v>' + serial + '</v></c>';
          }
          var si = shared.length;
          shared.push(String(v));
          return '<c r="' + ref + '" t="s"><v>' + si + '</v></c>';
        }).join('') + '</row>';
      }).join('') + '</sheetData></worksheet>';
  });
  var names = sheetNames || rowsBySheet.map(function (_, i) { return 'S' + (i + 1); });
  var parts = {
    '[Content_Types].xml': '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
    'xl/workbook.xml': '<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>' +
      sheetXml.map(function (_, i) { return '<sheet name="' + esc(names[i]) + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>'; }).join('') + '</sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      sheetXml.map(function (_, i) { return '<Relationship Id="rId' + (i + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet' + (i + 1) + '.xml"/>'; }).join('') + '</Relationships>',
    'xl/sharedStrings.xml': '<?xml version="1.0"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="' + shared.length + '" uniqueCount="' + shared.length + '">' +
      shared.map(function (s) { return '<si><t>' + esc(s) + '</t></si>'; }).join('') + '</sst>'
  };
  if (usesDates) {
    // Style 1 is the built-in date format (numFmtId 14), which the reader
    // has to recognise to turn the serial back into a day.
    parts['xl/styles.xml'] = '<?xml version="1.0"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="14" applyNumberFormat="1"/></cellXfs></styleSheet>';
  }
  sheetXml.forEach(function (xml, i) { parts['xl/worksheets/sheet' + (i + 1) + '.xml'] = xml; });

  var local = [];
  var central = [];
  var offset = 0;
  Object.keys(parts).forEach(function (name) {
    var data = Buffer.from(parts[name], 'utf8');
    var comp = zlib.deflateRawSync(data);
    var nameBuf = Buffer.from(name, 'utf8');
    var header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0, 6);
    header.writeUInt16LE(8, 8);
    header.writeUInt32LE(comp.length, 18);
    header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(nameBuf.length, 26);
    local.push(header, nameBuf, comp);

    var cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(8, 10);
    cd.writeUInt32LE(comp.length, 20);
    cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    central.push(cd, nameBuf);
    offset += header.length + nameBuf.length + comp.length;
  });
  var cdBuf = Buffer.concat(central);
  var eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(Object.keys(parts).length, 8);
  eocd.writeUInt16LE(Object.keys(parts).length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat(local.concat([cdBuf, eocd]));
}

module.exports = { makeXlsx: makeXlsx };
