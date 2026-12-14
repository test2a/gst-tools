/*
 * Spreadsheet reader: XLSX, XLSM and CSV, in the browser and in Node.
 *
 * One reason this exists: the merger is JSON-only today, and merging a
 * spreadsheet export with a JSON return means the spreadsheet has to become
 * rows first. Rather than adding two half-parsers (one for the merger, one for
 * the HSN importer), everything goes through the one table reader here, and
 * each caller maps the rows it gets.
 *
 * XLSX is a ZIP of XML parts, so this file is also a small ZIP reader
 * (STORE + DEFLATE; DEFLATE through the browser's DecompressionStream, or
 * zlib in Node). No dependencies, no upload: the ArrayBuffer is read in memory.
 *
 *   GSTXlsx.readBuffer(buf, 'file.xlsx')  -> { sheets: [{name, rows}] }
 *   GSTXlsx.readText(text, 'file.csv')    -> { sheets: [{name, rows}] }
 *   GSTXlsx.parse(text, name)             -> convenience for text inputs
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.GSTXlsx = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ---------------------------------------------------------------------------
  // ZIP reader
  // ---------------------------------------------------------------------------

  function u16(dv, i) { return dv.getUint16(i, true); }
  function u32(dv, i) { return dv.getUint32(i, true); }

  // Locate the central directory by scanning for the End Of Central Directory
  // record from the end (the record is at most 64 KB before the file end).
  function findEndOfCentralDirectory(dv) {
    var end = dv.byteLength;
    var stop = Math.max(0, end - 65557);
    for (var i = end - 22; i >= stop; i--) {
      if (u32(dv, i) === 0x06054b50) {
        return { offset: i, count: u16(dv, i + 10), cdOffset: u32(dv, i + 16) };
      }
    }
    return null;
  }

  function readZipEntries(buf) {
    var dv = new DataView(buf);
    var eocd = findEndOfCentralDirectory(dv);
    if (!eocd) throw new Error('Not a valid .xlsx file (no ZIP directory found)');
    var entries = [];
    var p = eocd.cdOffset;
    for (var n = 0; n < eocd.count && p + 46 <= dv.byteLength; n++) {
      if (u32(dv, p) !== 0x02014b50) break;
      var method = u16(dv, p + 10);
      var compSize = u32(dv, p + 20);
      var nameLen = u16(dv, p + 28);
      var extraLen = u16(dv, p + 30);
      var commentLen = u16(dv, p + 32);
      var localOffset = u32(dv, p + 42);
      var name = utf8(new Uint8Array(buf, p + 46, nameLen));
      entries.push({ name: name, method: method, compSize: compSize, localOffset: localOffset });
      p += 46 + nameLen + extraLen + commentLen;
    }
    return { dv: dv, entries: entries };
  }

  function entryBytes(zip, entry) {
    var dv = zip.dv;
    var p = entry.localOffset;
    if (u32(dv, p) !== 0x04034b50) throw new Error('Bad ZIP entry for ' + entry.name);
    var nameLen = u16(dv, p + 26);
    var extraLen = u16(dv, p + 28);
    var start = p + 30 + nameLen + extraLen;
    return new Uint8Array(dv.buffer, dv.byteOffset + start, entry.compSize);
  }

  var utf8Decoder = typeof TextDecoder !== 'undefined' ? new TextDecoder('utf-8') : null;
  function utf8(bytes) {
    if (!utf8Decoder) {
      var s = '';
      for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
      return decodeURIComponent(escape(s));
    }
    return utf8Decoder.decode(bytes);
  }

  function inflateRaw(bytes) {
    return new Promise(function (resolve, reject) {
      // Browser: DecompressionStream('deflate-raw') (Chrome 80+, Firefox 113+, Safari 16.4+)
      if (typeof DecompressionStream !== 'undefined' && typeof Response !== 'undefined') {
        try {
          var stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
          new Response(stream).arrayBuffer().then(function (ab) { resolve(new Uint8Array(ab)); }, reject);
          return;
        } catch (e) { /* fall through to Node */ }
      }
      // Node: zlib
      try {
        // require() is invisible to the browser because require is undefined there
        var zlib = require('zlib');
        resolve(new Uint8Array(zlib.inflateRawSync(Buffer.from(bytes))));
      } catch (e) {
        reject(new Error('This browser cannot unpack .xlsx files. Save the sheet as .csv and try again.'));
      }
    });
  }

  function getPart(zip, name) {
    var entry = zip.entries.filter(function (e) { return e.name === name; })[0];
    if (!entry) return Promise.resolve(null);
    var bytes = entryBytes(zip, entry);
    if (entry.method === 0) return Promise.resolve(utf8(bytes));
    if (entry.method !== 8) return Promise.reject(new Error('Unsupported ZIP compression in ' + name));
    return inflateRaw(bytes).then(utf8);
  }

  // ---------------------------------------------------------------------------
  // XML helpers (the XLSX XML has a fixed, small vocabulary; a full DOM is
  // neither needed nor available in every environment)
  // ---------------------------------------------------------------------------

  function unescapeXml(s) {
    return s
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
      .replace(/&#x([0-9a-fA-F]+);/g, function (_, h) { return String.fromCodePoint(parseInt(h, 16)); })
      .replace(/&#([0-9]+);/g, function (_, d) { return String.fromCodePoint(parseInt(d, 10)); })
      .replace(/&amp;/g, '&');
  }

  // The text inside <t> elements of a string or inline-string node, including
  // rich-text runs, without the phonetic (<rPh>) text Excel adds for CJK.
  function textOf(xml) {
    var clean = String(xml || '').replace(/<rPh\b[\s\S]*?<\/rPh>/g, '');
    var out = '';
    var re = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
    var m;
    while ((m = re.exec(clean))) out += unescapeXml(m[1]);
    return out;
  }

  function attr(xml, name) {
    var m = new RegExp('\\b' + name + '="([^"]*)"').exec(xml);
    return m ? unescapeXml(m[1]) : null;
  }

  function parseSharedStrings(xml) {
    if (!xml) return [];
    var out = [];
    var re = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
    var m;
    while ((m = re.exec(xml))) out.push(textOf(m[1]));
    return out;
  }

  // Column reference -> zero-based index. "A1" -> 0, "AB12" -> 27, "A" -> 0.
  function colIndex(ref) {
    var letters = String(ref || '').match(/^[A-Z]+/i);
    if (!letters) return 0;
    var s = letters[0].toUpperCase();
    var n = 0;
    for (var i = 0; i < s.length; i++) n = n * 26 + (s.charCodeAt(i) - 64);
    return n - 1;
  }

  // Date handling: a date cell is a number with a date style. Excel stores
  // serial days since 1899-12-30 (leap-year bug included). A serial under 60
  // is a month/day inside 1899, which no GST sheet means; treat it as text.
  // The Date is built in UTC midnight so the calendar day is exactly the day
  // in the sheet, wherever the reader happens to be.
  var EPOCH = Date.UTC(1899, 11, 30);
  function serialToDate(n) {
    if (!(n > 0)) return null;
    var ms = EPOCH + Math.round(n * 86400) * 1000;
    var d = new Date(ms);
    if (isNaN(d.getTime()) || d.getUTCFullYear() < 1900) return null;
    return d;
  }

  // A built-in date / time number format (id 14-22 or 45-47) or a custom
  // format that contains date tokens and no literal number placeholder.
  function isDateFormat(formatCode) {
    if (!formatCode) return false;
    var f = String(formatCode).replace(/"[^"]*"/g, '').replace(/\[[^\]]*\]/g, '');
    return /[dmyhs]/i.test(f) && !/^[#0.,%\s]*$/.test(f);
  }

  function parseStyles(xml) {
    var dateXf = [];
    if (!xml) return { dateXf: dateXf };
    // Custom formats: numFmtId -> formatCode
    var custom = {};
    var nf = /<numFmt\b[^>]*\/?>/g;
    var m;
    while ((m = nf.exec(xml))) {
      var id = Number(attr(m[0], 'numFmtId'));
      var code = attr(m[0], 'formatCode');
      if (isFinite(id) && code) custom[id] = code;
    }
    var cellXfs = (/<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(xml) || [])[1];
    if (cellXfs) {
      var re = /<xf\b([^>]*?)(\/>|>[\s\S]*?<\/xf>)/g;
      var i = 0;
      while ((m = re.exec(cellXfs))) {
        var fid = Number(attr(m[1], 'numFmtId'));
        // Excel counts from 164 for custom formats.
        dateXf[i] = (fid >= 14 && fid <= 22) || (fid >= 45 && fid <= 47) ||
          (custom[fid] !== undefined && isDateFormat(custom[fid]));
        i += 1;
      }
    }
    return { dateXf: dateXf };
  }

  function parseSheetXml(xml, shared, styles) {
    var rows = [];
    var rowRe = /<row\b([^>]*?)\/?>([\s\S]*?)<\/row>/g;
    var rowReEmpty = /<row\b([^>]*?)\/>/g;
    var m;
    var lastRow = -1;

    function readRow(attrsXml, inner) {
      var r = Number(attr(attrsXml, 'r'));
      var row = [];
      var cellRe = /<c\b([^>]*?)(\/>|>([\s\S]*?)<\/c>)/g;
      var cm;
      while ((cm = cellRe.exec(inner || ''))) {
        var cAttrs = cm[1];
        var body = cm[3] || '';
        var ref = attr(cAttrs, 'r');
        var col = ref ? colIndex(ref) : row.length;
        var t = attr(cAttrs, 't');
        var s = Number(attr(cAttrs, 's'));
        var vMatch = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(body);
        var raw = vMatch ? unescapeXml(vMatch[1]) : null;
        var value;
        if (t === 's') {
          value = raw === null ? '' : (shared[Number(raw)] || '');
        } else if (t === 'inlineStr') {
          value = textOf(body);
        } else if (t === 'str') {
          value = raw === null ? '' : raw;
        } else if (t === 'b') {
          value = raw === '1' || raw === 'true';
        } else if (t === 'e') {
          value = raw || ''; // error cell (#N/A) stays as its text
        } else if (t === 'd') {
          value = raw || ''; // ISO date string
        } else if (raw === null || raw === '') {
          value = '';
        } else {
          var num = Number(raw);
          if (isFinite(num) && styles.dateXf[s]) {
            var d = serialToDate(num);
            value = d ? d : num;
          } else {
            value = isFinite(num) ? num : raw;
          }
        }
        while (row.length < col) row.push('');
        row[col] = value;
      }
      // Trim trailing empties so a sheet with styled-but-empty tail columns
      // does not gain phantom columns for every row.
      while (row.length && (row[row.length - 1] === '' || row[row.length - 1] === undefined)) row.pop();
      return row;
    }

    while ((m = rowRe.exec(xml))) {
      var inner = m[2];
      if (!inner) continue;
      var rIdx = Number(attr(m[1], 'r'));
      var row = readRow(m[1], inner);
      if (rIdx > 0 && row.length) {
        while (rows.length < rIdx - 1) rows.push([]);
        lastRow = rIdx - 1;
      }
      if (isFinite(rIdx) && rIdx > 0) rows[rIdx - 1] = row; else rows.push(row);
    }
    // Self-closing rows (<row .../>): a blank row, keep the gap.
    while ((m = rowReEmpty.exec(xml))) {
      var gapIdx = Number(attr(m[1], 'r'));
      if (gapIdx > 0) { while (rows.length < gapIdx) rows.push([]); }
    }
    if (lastRow >= 0) {
      while (rows.length && !(rows[rows.length - 1] && rows[rows.length - 1].length)) rows.pop();
    }
    return rows;
  }

  function parseWorkbookXml(xml) {
    var sheets = [];
    var re = /<sheet\b([^>]*?)\/?>/g;
    var m;
    while ((m = re.exec(xml))) {
      sheets.push({ name: attr(m[1], 'name') || 'Sheet', rid: attr(m[1], 'r:id') });
    }
    return sheets;
  }

  function parseRelsXml(xml) {
    var map = {};
    var re = /<Relationship\b([^>]*?)\/?>/g;
    var m;
    while ((m = re.exec(xml))) {
      var id = attr(m[1], 'Id');
      var target = attr(m[1], 'Target');
      if (id && target) map[id] = target.replace(/^\/?xl\//, '').replace(/^\.\//, '');
    }
    return map;
  }

  function readBuffer(buffer, options) {
    var bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    // A sub-view shares its parent's buffer; slice it so the DataView offsets
    // are measured from the start of the workbook bytes.
    var zip = readZipEntries(new Uint8Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)).buffer);
    var opts = options || {};

    return Promise.all([
      getPart(zip, 'xl/workbook.xml'),
      getPart(zip, 'xl/_rels/workbook.xml.rels'),
      getPart(zip, 'xl/sharedStrings.xml'),
      getPart(zip, 'xl/styles.xml')
    ]).then(function (parts) {
      if (!parts[0]) throw new Error('Not a valid .xlsx workbook (xl/workbook.xml missing)');
      var book = parseWorkbookXml(parts[0]);
      var rels = parseRelsXml(parts[1] || '');
      var shared = parseSharedStrings(parts[2]);
      var styles = parseStyles(parts[3]);
      return Promise.all(book.map(function (sheet) {
        var path = 'xl/' + (rels[sheet.rid] || ('worksheets/sheet' + (book.indexOf(sheet) + 1) + '.xml'));
        return getPart(zip, path).then(function (xml) {
          return { name: opts.name && book.length === 1 ? opts.name.replace(/\.[^.]+$/, '') : sheet.name, rows: xml ? parseSheetXml(xml, shared, styles) : [] };
        });
      }));
    }).then(function (sheets) {
      return { sheets: sheets };
    });
  }

  // ---------------------------------------------------------------------------
  // CSV / TSV
  // ---------------------------------------------------------------------------

  // Detects the delimiter on the first line outside quotes, then parses with
  // RFC 4180 quoting. A tab-separated paste and a comma CSV behave the same.
  function detectDelimiter(text) {
    var line = '';
    var inQuotes = false;
    for (var i = 0; i < text.length; i++) {
      var ch = text[i];
      if (ch === '"') inQuotes = !inQuotes;
      if ((ch === '\n' || ch === '\r') && !inQuotes) break;
      line += ch;
    }
    var counts = { ',': 0, '\t': 0, ';': 0, '|': 0 };
    inQuotes = false;
    for (var j = 0; j < line.length; j++) {
      var c = line[j];
      if (c === '"') inQuotes = !inQuotes;
      else if (!inQuotes && counts[c] !== undefined) counts[c] += 1;
    }
    var best = ',';
    Object.keys(counts).forEach(function (k) { if (counts[k] > counts[best]) best = k; });
    return counts[best] ? best : ',';
  }

  function parseCsvText(text, opts) {
    opts = opts || {};
    var src = String(text === undefined || text === null ? '' : text).replace(/^\uFEFF/, '');
    var delimiter = opts.delimiter || detectDelimiter(src);
    var rows = [];
    var row = [];
    var field = '';
    var inQuotes = false;
    var i = 0;
    while (i < src.length) {
      var ch = src[i];
      if (inQuotes) {
        if (ch === '"') {
          if (src[i + 1] === '"') { field += '"'; i += 2; continue; }
          inQuotes = false; i += 1; continue;
        }
        field += ch; i += 1; continue;
      }
      if (ch === '"') { inQuotes = true; i += 1; continue; }
      if (ch === delimiter) {
        row.push(field); field = ''; i += 1; continue;
      }
      if (ch === '\r' || ch === '\n') {
        row.push(field); field = '';
        // Skip the LF of a CRLF pair
        if (ch === '\r' && src[i + 1] === '\n') i += 1;
        rows.push(row); row = [];
        i += 1; continue;
      }
      field += ch; i += 1;
    }
    if (field !== '' || row.length) { row.push(field); rows.push(row); }
    // Trim trailing empty rows: a paste often ends with a newline.
    while (rows.length && rows[rows.length - 1].every(function (c) { return String(c).trim() === ''; })) rows.pop();
    return rows.map(function (r) {
      // Trim the trailing columns of each row the same way
      var out = r.slice();
      while (out.length && String(out[out.length - 1]).trim() === '') out.pop();
      return out;
    });
  }

  // ---------------------------------------------------------------------------
  // Public API
  // ---------------------------------------------------------------------------

  function isTabularText(name) {
    return /\.(csv|tsv|txt)$/i.test(String(name || ''));
  }

  // True when the text is a single JSON document rather than a delimited table.
  function looksLikeJson(text) {
    var t = String(text || '').trim();
    return t.charAt(0) === '{' || t.charAt(0) === '[';
  }

  function readText(text, name) {
    return { sheets: [{ name: String(name || 'Sheet1').replace(/\.[^.]+$/, ''), rows: parseCsvText(text, {}) }] };
  }

  // Accepts File/Blob, ArrayBuffer, Uint8Array or string. A .csv name or a
  // string body is parsed as delimited text; anything else is a workbooks.
  function read(input, name) {
    if (typeof input === 'string') return Promise.resolve(readText(input, name));
    if (typeof FileReader !== 'undefined' && input && typeof input.arrayBuffer === 'function' && isTabularText(name)) {
      return input.text().then(function (t) { return readText(t, name); });
    }
    var asBuffer;
    if (input && typeof input.arrayBuffer === 'function') asBuffer = input.arrayBuffer();
    else if (input instanceof ArrayBuffer) asBuffer = Promise.resolve(input);
    else if (input instanceof Uint8Array) asBuffer = Promise.resolve(input.buffer.slice(input.byteOffset, input.byteOffset + input.byteLength));
    else return Promise.reject(new Error('Unsupported spreadsheet input'));

    return asBuffer.then(function (buf) {
      // A text file saved with an .xlsx name: sniff for the ZIP signature.
      var head = new Uint8Array(buf, 0, Math.min(4, buf.byteLength));
      var isZip = head[0] === 0x50 && head[1] === 0x4B;
      if (!isZip && isTabularText(name)) {
        var text = typeof TextDecoder !== 'undefined' ? new TextDecoder('utf-8').decode(new Uint8Array(buf)) : utf8(new Uint8Array(buf));
        return readText(text, name);
      }
      if (!isZip) {
        // Some portals export XLS that is really an HTML table; fail clearly
        // rather than throwing a cryptic ZIP error.
        return Promise.reject(new Error('Not a valid .xlsx file. Open it in Excel and save as .xlsx or .csv.'));
      }
      return readBuffer(buf, { name: name });
    });
  }

  return {
    read: read,
    readBuffer: readBuffer,
    readText: readText,
    parseCsvText: parseCsvText,
    detectDelimiter: detectDelimiter,
    looksLikeJson: looksLikeJson
  };
});
