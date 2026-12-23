/*
 * GSTR-1 merge engine.
 *
 * Pipeline:
 *   parse -> normalise -> validate (schema + semantics) -> analyse
 *         -> merge (section aware) -> finalise/defaults -> strict validate
 *
 * Works in the browser (classic script, global GSTR1Core) and in Node
 * (module.exports) so the merge rules can be unit tested.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./gstr1-schema.js'), require('./masters.js'));
  } else {
    root.GSTR1Core = factory(root.GSTR1Schema, root.GSTMasters);
  }
})(typeof self !== 'undefined' ? self : this, function (SchemaPkg, Masters) {
  'use strict';

  var SCHEMA = SchemaPkg.SCHEMA;
  var SECTIONS = SchemaPkg.SECTIONS;
  var SECTION_BY_KEY = SchemaPkg.SECTION_BY_KEY;
  var ROOT_ORDER = SchemaPkg.ROOT_ORDER;
  var PORTAL_META_KEYS = SchemaPkg.PORTAL_META_KEYS;
  var C = SchemaPkg.CONSTANTS;
  var APP_VERSION = '1.9.0';

  var SRC = typeof Symbol !== 'undefined' ? Symbol('gstr1src') : '__gstr1src';
  var SRC_SEEN = typeof Symbol !== 'undefined' ? Symbol('gstr1seen') : '__gstr1seen';

  // Keys that are identifying attributes, never quantities. They must not be
  // added when two rows share a summary key: the rate identifies the bucket.
  var IDENTITY_KEYS = new Set([
    'rt', 'pos', 'sply_ty', 'typ', 'omon', 'hsn_sc', 'uqc', 'doc_num', 'sbpcode',
    'exp_typ', 'ntty', 'ctin', 'etin', 'diff_percent', 'chksum'
  ]);

  var NUMERIC_KEYS = new Set([
    'gt', 'cur_gt', 'val', 'txval', 'iamt', 'camt', 'samt', 'csamt', 'rt',
    'num', 'qty', 'totnum', 'cancel', 'net_issue', 'ad_amt', 'diff_percent',
    'nil_amt', 'expt_amt', 'ngsup_amt', 'suppval', 'igst', 'cgst', 'sgst',
    'cess', 'doc_num', 'adv', 'adnamt'
  ]);
  var DATE_KEYS = new Set(['idt', 'oidt', 'nt_dt', 'ont_dt', 'sbdt', 'doc_dt', 'doc_date']);
  var UPPER_KEYS = new Set([
    'rchrg', 'inv_typ', 'exp_typ', 'ntty', 'sply_ty', 'cfs', 'p_gst',
    'filing_typ', 'typ', 'ctin', 'etin', 'uqc'
  ]);

  // ---------------------------------------------------------------------------
  // small utilities
  // ---------------------------------------------------------------------------

  function isPlainObject(v) {
    return v !== null && typeof v === 'object' && !Array.isArray(v);
  }

  function clone(v) {
    if (v === undefined) return undefined;
    return JSON.parse(JSON.stringify(v));
  }

  function deepEqual(a, b) {
    if (a === b) return true;
    if (typeof a !== typeof b) return false;
    if (a === null || b === null) return false;
    if (typeof a !== 'object') return false;
    if (Array.isArray(a) !== Array.isArray(b)) return false;
    var ka = Object.keys(a);
    var kb = Object.keys(b);
    if (ka.length !== kb.length) return false;
    for (var i = 0; i < ka.length; i++) {
      if (!Object.prototype.hasOwnProperty.call(b, ka[i])) return false;
      if (!deepEqual(a[ka[i]], b[ka[i]])) return false;
    }
    return true;
  }

  function round2(n) {
    return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
  }

  // Add two money/quantity values in exact paise. Rounding after each step
  // makes a running total depend on the order the files arrive in (a paisa
  // drifts between merge([a,b,c]) and merge([c,b,a])), so the sum is done in
  // integer paise and rounded once on the way out.
  function addExact(a, b) {
    var paise = Math.round(Number(a) * 100) + Math.round(Number(b) * 100);
    return paise / 100;
  }

  function asArray(v) {
    if (Array.isArray(v)) return v;
    if (v === null || v === undefined || v === '') return [];
    return [v];
  }

  function numOrZero(v) {
    var n = Number(v);
    return isFinite(n) ? n : 0;
  }

  function textOf(v) {
    if (v === null || v === undefined) return '';
    return String(v);
  }

  function truncate(s, n) {
    s = String(s);
    return s.length > n ? s.slice(0, n - 1) + '\u2026' : s;
  }

  function normKeyPart(v) {
    if (v === null || v === undefined) return '';
    if (typeof v === 'number') {
      return Number.isInteger(v) ? String(v) : String(round2(v));
    }
    // The portal treats document numbers case-insensitively, so "INV-1" and
    // "inv-1" are the same document. Folding case here keeps them from
    // slipping through as two separate invoices.
    return String(v).trim().toUpperCase();
  }

  function escapePathKey(v) {
    var s = String(v);
    return s.length > 26 ? s.slice(0, 23) + '\u2026' : s;
  }

  // ---------------------------------------------------------------------------
  // GSTIN + dates
  // ---------------------------------------------------------------------------

  var GSTIN_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';

  function gstinCheckDigit(gstin) {
    if (typeof gstin !== 'string' || !/^[0-9A-Z]{14}[0-9A-Z]$/.test(gstin)) return null;
    var sum = 0;
    for (var i = 0; i < 14; i++) {
      var v = GSTIN_CHARS.indexOf(gstin.charAt(i));
      if (v < 0) return null;
      var factor = i % 2 === 0 ? 1 : 2;
      var prod = v * factor;
      sum += Math.floor(prod / 36) + (prod % 36);
    }
    return GSTIN_CHARS.charAt((36 - (sum % 36)) % 36);
  }

  function gstinStatus(gstin) {
    if (!gstin) return { valid: false, reason: 'missing' };
    if (!/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(gstin)) {
      return { valid: false, reason: 'format' };
    }
    var expected = gstinCheckDigit(gstin);
    if (expected !== gstin.charAt(14)) {
      return { valid: false, reason: 'checksum', expected: expected };
    }
    return { valid: true };
  }

  var GST_STATE_NAMES = {
    '01': 'Jammu & Kashmir', '02': 'Himachal Pradesh', '03': 'Punjab',
    '04': 'Chandigarh', '05': 'Uttarakhand', '06': 'Haryana', '07': 'Delhi',
    '08': 'Rajasthan', '09': 'Uttar Pradesh', '10': 'Bihar', '11': 'Sikkim',
    '12': 'Arunachal Pradesh', '13': 'Nagaland', '14': 'Manipur',
    '15': 'Mizoram', '16': 'Tripura', '17': 'Meghalaya', '18': 'Assam',
    '19': 'West Bengal', '20': 'Jharkhand', '21': 'Odisha',
    '22': 'Chhattisgarh', '23': 'Madhya Pradesh', '24': 'Gujarat',
    '26': 'Dadra & Nagar Haveli and Daman & Diu', '27': 'Maharashtra',
    '29': 'Karnataka', '30': 'Goa', '31': 'Lakshadweep', '32': 'Kerala',
    '33': 'Tamil Nadu', '34': 'Puducherry', '35': 'Andaman & Nicobar Islands',
    '36': 'Telangana', '37': 'Andhra Pradesh', '38': 'Ladakh',
    '96': 'Foreign Country', '97': 'Other Territory', '99': 'Centre Jurisdiction'
  };

  function stateName(code) {
    return GST_STATE_NAMES[code] || '';
  }

  function parseGstDate(s) {
    if (typeof s !== 'string') return null;
    var m = /^([0-3][0-9])-([0-1][0-9])-([0-9]{4})$/.exec(s);
    if (!m) return null;
    var d = Number(m[1]);
    var mo = Number(m[2]);
    var y = Number(m[3]);
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
    var dt = new Date(Date.UTC(y, mo - 1, d));
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) {
      return null;
    }
    return dt;
  }

  function fpLabel(fp) {
    if (typeof fp !== 'string' || !/^(0[1-9]|1[0-2])[0-9]{4}$/.test(fp)) return fp || '\u2014';
    var months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    return months[Number(fp.slice(0, 2)) - 1] + ' ' + fp.slice(2);
  }

  // ---------------------------------------------------------------------------
  // JSON Schema (draft-07 subset) validator
  // ---------------------------------------------------------------------------

  function typeMatches(value, type) {
    if (type === 'number') return typeof value === 'number' && isFinite(value);
    if (type === 'integer') return typeof value === 'number' && Number.isInteger(value);
    if (type === 'string') return typeof value === 'string';
    if (type === 'boolean') return typeof value === 'boolean';
    if (type === 'null') return value === null;
    if (type === 'array') return Array.isArray(value);
    if (type === 'object') return isPlainObject(value);
    return true;
  }

  function resolveRef(schema, ref) {
    if (!ref || ref.charAt(0) !== '#') return null;
    var node = schema;
    var parts = ref.replace(/^#\//, '').split('/');
    for (var i = 0; i < parts.length; i++) {
      var part = parts[i].replace(/~1/g, '/').replace(/~0/g, '~');
      node = node && node[part];
    }
    return node || null;
  }

  function validateSchema(value, schema, options) {
    options = options || {};
    var maxIssues = options.maxIssues || 4000;
    var issues = [];

    function add(path, keyword, message, extra) {
      if (issues.length >= maxIssues) return;
      var issue = { path: path || '$', keyword: keyword, message: message, severity: 'error' };
      if (extra) Object.assign(issue, extra);
      issues.push(issue);
    }

    function check(v, s, path, depth) {
      if (issues.length >= maxIssues || !s || depth > 30) return;
      if (s.$ref) {
        var target = resolveRef(schema, s.$ref);
        if (target) check(v, target, path, depth + 1);
        return;
      }
      if (s.allOf) {
        for (var ai = 0; ai < s.allOf.length; ai++) check(v, s.allOf[ai], path, depth + 1);
      }
      if (s.anyOf) {
        var okAny = false;
        for (var bi = 0; bi < s.anyOf.length; bi++) {
          if (probe(v, s.anyOf[bi])) { okAny = true; break; }
        }
        if (!okAny) add(path, 'anyOf', 'does not match any accepted shape');
      }
      if (s.oneOf) {
        var hits = 0;
        for (var ci = 0; ci < s.oneOf.length; ci++) {
          if (probe(v, s.oneOf[ci])) hits++;
        }
        if (hits !== 1) add(path, 'oneOf', 'must match exactly one accepted shape');
      }
      if (s.not && probe(v, s.not)) add(path, 'not', 'matches a forbidden shape');
      if (s.if) {
        if (probe(v, s.if)) {
          if (s.then) check(v, s.then, path, depth + 1);
        } else if (s.else) {
          check(v, s.else, path, depth + 1);
        }
      }

      if (s.type !== undefined) {
        var types = Array.isArray(s.type) ? s.type : [s.type];
        var typeOk = false;
        for (var ti = 0; ti < types.length; ti++) {
          if (typeMatches(v, types[ti])) { typeOk = true; break; }
        }
        if (!typeOk) {
          add(path, 'type', 'expected ' + types.join(' or ') + ', got ' + jsonType(v));
          return;
        }
      }

      if (s.enum) {
        var found = false;
        for (var ei = 0; ei < s.enum.length; ei++) {
          if (deepEqual(v, s.enum[ei])) { found = true; break; }
        }
        if (!found) add(path, 'enum', 'must be one of ' + s.enum.map(function (x) { return JSON.stringify(x); }).join(', '));
      }
      if (s.const !== undefined && !deepEqual(v, s.const)) {
        add(path, 'const', 'must equal ' + JSON.stringify(s.const));
      }

      if (typeof v === 'number') {
        if (s.minimum !== undefined && v < s.minimum) add(path, 'minimum', 'must be >= ' + s.minimum);
        if (s.maximum !== undefined && v > s.maximum) add(path, 'maximum', 'must be <= ' + s.maximum);
        if (s.exclusiveMinimum !== undefined && v <= s.exclusiveMinimum) add(path, 'exclusiveMinimum', 'must be > ' + s.exclusiveMinimum);
        if (s.exclusiveMaximum !== undefined && v >= s.exclusiveMaximum) add(path, 'exclusiveMaximum', 'must be < ' + s.exclusiveMaximum);
        if (s.multipleOf) {
          var q = v / s.multipleOf;
          if (Math.abs(q - Math.round(q)) > 1e-9) add(path, 'multipleOf', 'must be a multiple of ' + s.multipleOf);
        }
      }

      if (typeof v === 'string') {
        if (s.minLength !== undefined && v.length < s.minLength) add(path, 'minLength', 'must be at least ' + s.minLength + ' characters');
        if (s.maxLength !== undefined && v.length > s.maxLength) add(path, 'maxLength', 'must be at most ' + s.maxLength + ' characters');
        if (s.pattern) {
          var re;
          try { re = new RegExp(s.pattern); } catch (e) { re = null; }
          if (re && !re.test(v)) add(path, 'pattern', 'must match ' + s.pattern + ' (got "' + truncate(v, 32) + '")');
        }
      }

      if (Array.isArray(v)) {
        if (s.minItems !== undefined && v.length < s.minItems) add(path, 'minItems', 'must contain at least ' + s.minItems + ' item(s)');
        if (s.maxItems !== undefined && v.length > s.maxItems) add(path, 'maxItems', 'must contain at most ' + s.maxItems + ' item(s)');
        if (s.uniqueItems) {
          for (var ui = 0; ui < v.length; ui++) {
            for (var uj = ui + 1; uj < v.length; uj++) {
              if (deepEqual(v[ui], v[uj])) { add(path + '[' + uj + ']', 'uniqueItems', 'duplicate array item'); break; }
            }
          }
        }
        if (s.items) {
          for (var ii = 0; ii < v.length; ii++) check(v[ii], s.items, path + '[' + ii + ']', depth + 1);
        }
        if (s.contains && !v.some(function (x) { return probe(x, s.contains); })) {
          add(path, 'contains', 'must contain a matching item');
        }
      }

      if (isPlainObject(v)) {
        var props = collectProperties(s);
        var required = collectRequired(s);
        for (var ri = 0; ri < required.length; ri++) {
          var rk = required[ri];
          if (!Object.prototype.hasOwnProperty.call(v, rk) || v[rk] === undefined) {
            add((path === '$' ? '$' : path) + '.' + rk, 'required', 'required field "' + rk + '" is missing');
          }
        }
        var keys = Object.keys(v);
        for (var ki = 0; ki < keys.length; ki++) {
          var key = keys[ki];
          var childPath = (path === '$' ? '$' : path) + '.' + key;
          if (props[key]) {
            check(v[key], props[key], childPath, depth + 1);
          } else if (s.additionalProperties === false) {
            add(childPath, 'additionalProperties', 'field "' + key + '" is not part of the GSTR-1 schema');
          } else if (isPlainObject(s.additionalProperties)) {
            check(v[key], s.additionalProperties, childPath, depth + 1);
          } else if (s.patternProperties) {
            var matched = false;
            for (var pp in s.patternProperties) {
              if (Object.prototype.hasOwnProperty.call(s.patternProperties, pp) && new RegExp(pp).test(key)) {
                matched = true;
                check(v[key], s.patternProperties[pp], childPath, depth + 1);
              }
            }
            if (!matched && s.additionalProperties === false) {
              add(childPath, 'additionalProperties', 'field "' + key + '" is not part of the GSTR-1 schema');
            }
          }
        }
        if (s.propertyNames) {
          for (var pni = 0; pni < keys.length; pni++) check(keys[pni], s.propertyNames, path + '.<key>', depth + 1);
        }
      }
    }

    function collectProperties(s) {
      var out = {};
      if (!s) return out;
      if (s.$ref) {
        var t = resolveRef(schema, s.$ref);
        if (t) Object.assign(out, collectProperties(t));
        return out;
      }
      if (s.properties) Object.assign(out, s.properties);
      if (s.allOf) {
        for (var i = 0; i < s.allOf.length; i++) Object.assign(out, collectProperties(s.allOf[i]));
      }
      if (s.anyOf) {
        for (var j = 0; j < s.anyOf.length; j++) {
          var ap = collectProperties(s.anyOf[j]);
          for (var ak in ap) if (!out[ak]) out[ak] = ap[ak];
        }
      }
      if (s.oneOf) {
        for (var k = 0; k < s.oneOf.length; k++) {
          var op = collectProperties(s.oneOf[k]);
          for (var ok in op) if (!out[ok]) out[ok] = op[ok];
        }
      }
      return out;
    }

    function collectRequired(s) {
      var out = [];
      if (!s) return out;
      if (s.$ref) {
        var t = resolveRef(schema, s.$ref);
        if (t) return collectRequired(t);
      }
      if (Array.isArray(s.required)) out = out.concat(s.required);
      if (s.allOf) {
        for (var i = 0; i < s.allOf.length; i++) out = out.concat(collectRequired(s.allOf[i]));
      }
      return out;
    }

    function probe(v, s, depth) {
      depth = depth || 0;
      if (!s || depth > 20) return true;
      if (s.$ref) {
        var t = resolveRef(schema, s.$ref);
        return t ? probe(v, t, depth + 1) : true;
      }
      if (s.type !== undefined) {
        var types = Array.isArray(s.type) ? s.type : [s.type];
        var okType = false;
        for (var i = 0; i < types.length; i++) if (typeMatches(v, types[i])) { okType = true; break; }
        if (!okType) return false;
      }
      if (s.enum) {
        var okEnum = false;
        for (var e = 0; e < s.enum.length; e++) if (deepEqual(v, s.enum[e])) { okEnum = true; break; }
        if (!okEnum) return false;
      }
      if (s.const !== undefined && !deepEqual(v, s.const)) return false;
      if (isPlainObject(v)) {
        var req = collectRequired(s);
        for (var r = 0; r < req.length; r++) {
          if (!Object.prototype.hasOwnProperty.call(v, req[r])) return false;
        }
        var props = collectProperties(s);
        if (s.additionalProperties === false) {
          var keys = Object.keys(v);
          for (var kk = 0; kk < keys.length; kk++) {
            if (!props[keys[kk]]) return false;
          }
        }
      }
      if (Array.isArray(v) && s.items) {
        for (var ai = 0; ai < v.length; ai++) if (!probe(v[ai], s.items, depth + 1)) return false;
      }
      if (s.allOf) {
        for (var a = 0; a < s.allOf.length; a++) if (!probe(v, s.allOf[a], depth + 1)) return false;
      }
      if (s.anyOf) {
        var any = false;
        for (var b = 0; b < s.anyOf.length; b++) if (probe(v, s.anyOf[b], depth + 1)) { any = true; break; }
        if (!any) return false;
      }
      if (s.oneOf) {
        var count = 0;
        for (var c = 0; c < s.oneOf.length; c++) if (probe(v, s.oneOf[c], depth + 1)) count++;
        if (count !== 1) return false;
      }
      return true;
    }

    function jsonType(v) {
      if (v === null) return 'null';
      if (Array.isArray(v)) return 'array';
      return typeof v;
    }

    check(value, schema, '$', 0);
    return issues;
  }

  // ---------------------------------------------------------------------------
  // Schema-aware pruning (used for the final upload file)
  // ---------------------------------------------------------------------------

  function collectSchemaProperties(schema, node) {
    var out = {};
    if (!node) return out;
    if (node.$ref) {
      var t = resolveRef(schema, node.$ref);
      if (t) Object.assign(out, collectSchemaProperties(schema, t));
      return out;
    }
    if (node.properties) Object.assign(out, node.properties);
    if (node.allOf) {
      for (var i = 0; i < node.allOf.length; i++) Object.assign(out, collectSchemaProperties(schema, node.allOf[i]));
    }
    if (node.anyOf) {
      for (var j = 0; j < node.anyOf.length; j++) {
        var p = collectSchemaProperties(schema, node.anyOf[j]);
        for (var k in p) if (!out[k]) out[k] = p[k];
      }
    }
    return out;
  }

  function pruneToSchema(value, node, schema, path, dropped) {
    if (Array.isArray(value)) {
      var itemSchema = node && (node.items || (node.$ref && (resolveRef(schema, node.$ref) || {}).items));
      return value.map(function (v, i) {
        return pruneToSchema(v, itemSchema, schema, path + '[' + i + ']', dropped);
      });
    }
    if (!isPlainObject(value)) return value;

    var resolved = node;
    if (resolved && resolved.$ref) resolved = resolveRef(schema, resolved.$ref) || resolved;
    var props = collectSchemaProperties(schema, resolved);
    var hasShape = Object.keys(props).length > 0;
    var additional = resolved ? resolved.additionalProperties : undefined;
    var out = {};

    Object.keys(value).forEach(function (key) {
      var childPath = (path ? path + '.' : '') + key;
      if (props[key]) {
        out[key] = pruneToSchema(value[key], props[key], schema, childPath, dropped);
      } else if (!hasShape || additional === true) {
        out[key] = value[key];
      } else if (isPlainObject(additional)) {
        out[key] = pruneToSchema(value[key], additional, schema, childPath, dropped);
      } else {
        dropped.push({ path: childPath, value: truncate(JSON.stringify(value[key]), 160) });
      }
    });
    return out;
  }

  // ---------------------------------------------------------------------------
  // Normalisation: make every accepted dialect look like the offline tool file
  // ---------------------------------------------------------------------------

  // A chapter 01-10 HSN code stored as a number loses its leading zero
  // (040120 -> 40120, 02044300 -> 2044300). The master holds the padded form,
  // so try padding a code that is not in the master before leaving it.
  function restoreHsnZeros(code) {
    var c = String(code || '').replace(/\s+/g, '');
    if (!/^[0-9]+$/.test(c)) return code;
    if (!Masters || Masters.codeType(c) !== null) return code;
    for (var len = c.length + 1; len <= 8; len++) {
      var padded = c.padStart(len, '0');
      if (Masters.codeType(padded) !== null) return padded;
    }
    return code;
  }

  function normaliseDocument(raw) {
    var notes = [];
    var dropped = [];
    var fatal = null;

    if (isPlainObject(raw) && isPlainObject(raw.gstr1) && raw.gstr1.gstin) raw = raw.gstr1;
    else if (isPlainObject(raw) && isPlainObject(raw.data) && raw.data.gstin) raw = raw.data;

    if (!isPlainObject(raw)) {
      return { doc: {}, notes: notes, dropped: dropped, fatal: 'The file does not contain a JSON object at its root.' };
    }

    var doc = clone(raw);
    stripUnsafeKeys(doc, '', dropped);

    if (typeof doc.fp === 'number') {
      doc.fp = String(doc.fp).padStart(6, '0');
      notes.push({ path: 'fp', message: 'Numeric period converted to a 6-digit MMYYYY string.' });
    }
    if (typeof doc.gstin === 'string') doc.gstin = doc.gstin.trim().toUpperCase();

    coerceNumbers(doc, '', notes);
    normaliseDates(doc, '', notes);
    normaliseEnums(doc, '', notes);
    normaliseSections(doc, notes);
    trimStrings(doc, '', notes);
    stripPortalMeta(doc, '', dropped);

    return { doc: doc, notes: notes, dropped: dropped, fatal: fatal };
  }

  var UNSAFE_KEYS = ['__proto__', 'constructor', 'prototype'];

  function stripUnsafeKeys(node, path, dropped) {
    if (Array.isArray(node)) {
      for (var i = 0; i < node.length; i++) stripUnsafeKeys(node[i], path + '[' + i + ']', dropped);
      return;
    }
    if (!isPlainObject(node)) return;
    Object.keys(node).forEach(function (key) {
      var p = path ? path + '.' + key : key;
      if (UNSAFE_KEYS.indexOf(key) !== -1) {
        if (dropped.length < 400) dropped.push({ path: p, field: key, value: '[removed unsafe object key]', unsafe: true });
        delete node[key];
      } else if (isPlainObject(node[key]) || Array.isArray(node[key])) {
        stripUnsafeKeys(node[key], p, dropped);
      }
    });
  }

  var DOC_NUM_CODES = {
    'invoices': 1, 'invoice': 1, 'invoices for outward supply': 1, 'tax invoice': 1,
    'revised invoices': 2, 'revised invoice': 2,
    'debit notes': 4, 'debit note': 4,
    'credit notes': 5, 'credit note': 5,
    'receipt vouchers': 6, 'receipt voucher': 6,
    'payment vouchers': 7, 'payment voucher': 7,
    'refund vouchers': 8, 'refund voucher': 8,
    'delivery challans': 9, 'delivery challan': 9,
    'others': 10, 'other': 10
  };

  function coerceNumbers(node, path, notes) {
    if (Array.isArray(node)) {
      for (var i = 0; i < node.length; i++) coerceNumbers(node[i], path + '[' + i + ']', notes);
      return;
    }
    if (!isPlainObject(node)) return;
    Object.keys(node).forEach(function (key) {
      var v = node[key];
      var p = path ? path + '.' + key : key;
      if (isPlainObject(v) || Array.isArray(v)) {
        coerceNumbers(v, p, notes);
        return;
      }
      if (key === 'sbnum' && typeof v === 'number') {
        node[key] = String(v);
        notes.push({ path: p, message: 'Shipping bill number converted to a string.' });
        return;
      }
      if (key === 'doc_num' && typeof v === 'string' && DOC_NUM_CODES[v.trim().toLowerCase()]) {
        node[key] = DOC_NUM_CODES[v.trim().toLowerCase()];
        notes.push({ path: p, message: 'Document type label mapped to code ' + node[key] + '.' });
        return;
      }
      if (typeof v === 'string' && NUMERIC_KEYS.has(key)) {
        var cleaned = v.trim().replace(/,/g, '').replace(/%$/, '');
        if (cleaned !== '' && /^-?[0-9]+(\.[0-9]+)?$/.test(cleaned)) {
          node[key] = Number(cleaned);
          notes.push({ path: p, message: 'Numeric string "' + truncate(v, 24) + '" converted to a number.' });
        }
      }
      if (key === 'pos') {
        if (typeof v === 'number') {
          node[key] = String(v).padStart(2, '0');
        } else if (typeof v === 'string' && /^[0-9]$/.test(v.trim())) {
          node[key] = v.trim().padStart(2, '0');
        }
      }
    });
  }

  function normaliseDates(node, path, notes) {
    if (Array.isArray(node)) {
      for (var i = 0; i < node.length; i++) normaliseDates(node[i], path + '[' + i + ']', notes);
      return;
    }
    if (!isPlainObject(node)) return;
    Object.keys(node).forEach(function (key) {
      var v = node[key];
      var p = path ? path + '.' + key : key;
      if (isPlainObject(v) || Array.isArray(v)) {
        normaliseDates(v, p, notes);
        return;
      }
      if (typeof v === 'string' && DATE_KEYS.has(key)) {
        var m = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/.exec(v.trim());
        if (m) {
          node[key] = m[3] + '-' + m[2] + '-' + m[1];
          notes.push({ path: p, message: 'ISO date converted to DD-MM-YYYY.' });
        } else if (/^[0-9]{1,2}[./-][0-9]{1,2}[./-][0-9]{4}$/.test(v.trim())) {
          var parts = v.trim().split(/[./-]/);
          node[key] = parts[0].padStart(2, '0') + '-' + parts[1].padStart(2, '0') + '-' + parts[2];
          if (node[key] !== v.trim()) notes.push({ path: p, message: 'Date reformatted to DD-MM-YYYY.' });
        }
      }
    });
  }

  var ENUM_MAP = {
    exp_typ: {
      WPAY: 'WPAY', 'WITH PAYMENT': 'WPAY', WITH_PAYMENT: 'WPAY', WP: 'WPAY',
      WOPAY: 'WOPAY', 'WITHOUT PAYMENT': 'WOPAY', WITHOUT_PAYMENT: 'WOPAY', WOP: 'WOPAY'
    },
    inv_typ: {
      R: 'R', REGULAR: 'R', DE: 'DE', 'DEEMED EXPORT': 'DE', DEEMED_EXPORT: 'DE',
      SEWP: 'SEWP', SEWOP: 'SEWOP', CBW: 'CBW'
    },
    sply_ty: {
      INTER: 'INTER', 'INTER STATE': 'INTER', INTER_STATE: 'INTER', INTERSTATE: 'INTER',
      INTRA: 'INTRA', 'INTRA STATE': 'INTRA', INTRA_STATE: 'INTRA', INTRASTATE: 'INTRA',
      INTRB2B: 'INTRB2B', INTRAB2B: 'INTRAB2B', INTRB2C: 'INTRB2C', INTRAB2C: 'INTRAB2C'
    }
  };

  function normaliseEnums(node, path, notes) {
    if (Array.isArray(node)) {
      for (var i = 0; i < node.length; i++) normaliseEnums(node[i], path + '[' + i + ']', notes);
      return;
    }
    if (!isPlainObject(node)) return;
    Object.keys(node).forEach(function (key) {
      var v = node[key];
      var p = path ? path + '.' + key : key;
      if (isPlainObject(v) || Array.isArray(v)) {
        normaliseEnums(v, p, notes);
        return;
      }
      if (typeof v !== 'string') return;
      var trimmed = v.trim();
      if (UPPER_KEYS.has(key)) {
        var upper = trimmed.toUpperCase();
        if (ENUM_MAP[key] && ENUM_MAP[key][upper]) upper = ENUM_MAP[key][upper];
        if (upper !== v) {
          node[key] = upper;
          notes.push({ path: p, message: 'Value normalised to "' + upper + '".' });
        }
      }
    });
  }

  function trimStrings(node, path, notes) {
    if (Array.isArray(node)) {
      for (var i = 0; i < node.length; i++) trimStrings(node[i], path + '[' + i + ']', notes);
      return;
    }
    if (!isPlainObject(node)) return;
    Object.keys(node).forEach(function (key) {
      var v = node[key];
      if (typeof v === 'string') {
        var t = v.trim();
        if (t !== v) {
          node[key] = t;
          notes.push({ path: path ? path + '.' + key : key, message: 'Surrounding whitespace removed.' });
        }
      } else if (isPlainObject(v) || Array.isArray(v)) {
        trimStrings(v, path ? path + '.' + key : key, notes);
      }
    });
  }

  function stripPortalMeta(node, path, dropped) {
    if (Array.isArray(node)) {
      for (var i = 0; i < node.length; i++) stripPortalMeta(node[i], path + '[' + i + ']', dropped);
      return;
    }
    if (!isPlainObject(node)) return;
    Object.keys(node).forEach(function (key) {
      var p = path ? path + '.' + key : key;
      if (PORTAL_META_KEYS.indexOf(key) !== -1) {
        if (dropped.length < 400) dropped.push({ path: p, field: key, value: truncate(JSON.stringify(node[key]), 120) });
        delete node[key];
      } else if (isPlainObject(node[key]) || Array.isArray(node[key])) {
        stripPortalMeta(node[key], p, dropped);
      }
    });
  }

  function ensureChildArray(group, childProp) {
    if (group[childProp] === undefined || group[childProp] === null) group[childProp] = [];
    else if (!Array.isArray(group[childProp])) group[childProp] = [group[childProp]];
  }

  var ARRAY_SECTIONS = [
    'b2b', 'b2ba', 'b2cl', 'b2cla', 'exp', 'expa', 'b2cs', 'b2csa',
    'cdnr', 'cdnra', 'cdnur', 'cdnura', 'at', 'atadj', 'ata', 'atadja',
    'txpd', 'txpda', 'eco', 'ecoa', 'ecob2b', 'ecob2c', 'ecourp2b',
    'ecourp2c', 'ecoab2b', 'ecoab2c', 'ecoaurp2b', 'ecoaurp2c'
  ];

  function normaliseSections(doc, notes) {
    ARRAY_SECTIONS.forEach(function (key) {
      if (doc[key] !== undefined && doc[key] !== null && !Array.isArray(doc[key])) {
        doc[key] = [doc[key]];
        notes.push({ path: key, message: 'Section wrapped in an array.' });
      }
    });

    ['b2b', 'b2ba', 'b2cl', 'b2cla', 'exp', 'expa'].forEach(function (key) {
      var meta = SECTION_BY_KEY[key];
      asArray(doc[key]).forEach(function (group, gi) {
        if (!isPlainObject(group)) return;
        if (group[meta.childProp] === undefined) {
          // A bare invoice/note was placed at group level; lift it into the
          // child array and keep whatever group key is available.
          var child = {};
          Object.keys(group).forEach(function (k) {
            if (k !== meta.groupProp) child[k] = group[k];
          });
          var g = {};
          g[meta.groupProp] = group[meta.groupProp];
          g[meta.childProp] = [child];
          doc[key][gi] = g;
          notes.push({ path: key + '[' + gi + ']', message: 'Bare ' + meta.childLabel.toLowerCase() + ' lifted into "' + meta.childProp + '".' });
        } else {
          ensureChildArray(group, meta.childProp);
        }
      });
    });

    // CDNR is grouped by recipient. Some generators emit flat note rows.
    if (Array.isArray(doc.cdnr) || Array.isArray(doc.cdnra)) {
      ['cdnr', 'cdnra'].forEach(function (key) {
        if (!Array.isArray(doc[key])) return;
        doc[key] = doc[key].map(function (group) {
          if (!isPlainObject(group)) return group;
          if (group.nt !== undefined) {
            ensureChildArray(group, 'nt');
            return group;
          }
          if (group.nt_num !== undefined || group.nt_dt !== undefined) {
            var note = {};
            Object.keys(group).forEach(function (k) {
              if (k !== 'ctin') note[k] = group[k];
            });
            return { ctin: group.ctin, nt: [note] };
          }
          return group;
        });
      });
    }

    // CDNUR is a flat array of notes; some generators wrap notes in a group.
    ['cdnur', 'cdnura'].forEach(function (key) {
      if (!Array.isArray(doc[key])) return;
      var out = [];
      doc[key].forEach(function (row) {
        if (!isPlainObject(row)) return;
        if (Array.isArray(row.nt)) {
          row.nt.forEach(function (note) {
            var n = clone(note);
            if (!n.typ && row.typ) n.typ = row.typ;
            out.push(n);
          });
        } else if (isPlainObject(row.nt)) {
          var n2 = clone(row.nt);
          if (!n2.typ && row.typ) n2.typ = row.typ;
          out.push(n2);
        } else {
          out.push(row);
        }
      });
      doc[key] = out;
    });

    // nil is {inv:[...]} but has appeared as an array or as a single row.
    if (doc.nil !== undefined) {
      if (Array.isArray(doc.nil)) {
        doc.nil = { inv: doc.nil };
        notes.push({ path: 'nil', message: 'Array wrapped as {"inv": [...]}.' });
      } else if (isPlainObject(doc.nil) && doc.nil.sply_ty !== undefined) {
        doc.nil = { inv: [doc.nil] };
        notes.push({ path: 'nil', message: 'Single summary row wrapped in "inv".' });
      } else if (isPlainObject(doc.nil) && doc.nil.inv !== undefined && !Array.isArray(doc.nil.inv)) {
        doc.nil.inv = [doc.nil.inv];
      }
    }

    // Table 8 uses the four GSTN codes. Files sometimes carry INTER/INTRA; the
    // recipient class cannot be recovered, so default to the unregistered codes.
    if (doc.nil && isPlainObject(doc.nil)) {
      asArray(doc.nil.inv).forEach(function (row) {
        if (!row) return;
        if (row.sply_ty === 'INTER') { row.sply_ty = 'INTRB2C'; notes.push({ path: 'nil.inv.sply_ty', message: 'INTER mapped to INTRB2C for Table 8.' }); }
        if (row.sply_ty === 'INTRA') { row.sply_ty = 'INTRAB2C'; notes.push({ path: 'nil.inv.sply_ty', message: 'INTRA mapped to INTRAB2C for Table 8.' }); }
      });
    }
    // Common aliases in Table 8 rows.
    if (doc.nil && isPlainObject(doc.nil)) {
      asArray(doc.nil.inv).forEach(function (row) {
        if (row && row.exempt_amt !== undefined && row.expt_amt === undefined) row.expt_amt = row.exempt_amt;
        if (row && row.non_gst_amt !== undefined && row.ngsup_amt === undefined) row.ngsup_amt = row.non_gst_amt;
        if (row && row.nil_amount !== undefined && row.nil_amt === undefined) row.nil_amt = row.nil_amount;
      });
    }

    // hsn is {hsn_b2b, hsn_b2c} in 3.2; accept {data} and a bare array.
    if (doc.hsn !== undefined) {
      if (Array.isArray(doc.hsn)) {
        doc.hsn = { data: doc.hsn };
        notes.push({ path: 'hsn', message: 'Array wrapped as {"data": [...]}.' });
      } else if (isPlainObject(doc.hsn)) {
        ['hsn_b2b', 'hsn_b2c', 'data'].forEach(function (k) {
          if (doc.hsn[k] !== undefined && !Array.isArray(doc.hsn[k])) doc.hsn[k] = [doc.hsn[k]];
        });
      }
    }

    // txpd/txpda are the API names of atadj/atadja. Collapse so the same
    // advance adjustment is never summed twice.
    [['txpd', 'atadj'], ['txpda', 'atadja']].forEach(function (pair) {
      var legacy = pair[0];
      var canonical = pair[1];
      if (doc[legacy] === undefined) return;
      if (doc[canonical] === undefined) {
        doc[canonical] = doc[legacy];
      } else {
        doc[canonical] = asArray(doc[canonical]).concat(asArray(doc[legacy]));
      }
      delete doc[legacy];
      notes.push({ path: legacy, message: 'Merged into "' + canonical + '" (same table, API alias).' });
    });

    // Advances: accept the offline tool's nested itms form and the flat form.
    ['at', 'atadj', 'ata', 'atadja', 'txpd', 'txpda'].forEach(function (key) {
      if (!Array.isArray(doc[key])) return;
      doc[key] = doc[key].map(function (row) {
        if (!isPlainObject(row)) return row;
        if (row.itms !== undefined) {
          if (!Array.isArray(row.itms)) row.itms = [row.itms];
          return row;
        }
        if (row.rt === undefined && row.ad_amt === undefined && row.adv === undefined && row.adnamt === undefined) return row;
        if (row.ad_amt === undefined && row.adv !== undefined) { row.ad_amt = row.adv; delete row.adv; }
        if (row.ad_amt === undefined && row.adnamt !== undefined) { row.ad_amt = row.adnamt; delete row.adnamt; }
        var item = {};
        ['rt', 'ad_amt', 'iamt', 'camt', 'samt', 'csamt'].forEach(function (k) {
          if (row[k] !== undefined) { item[k] = row[k]; delete row[k]; }
        });
        row.itms = [item];
        notes.push({ path: key, message: 'Flat advance row converted to the nested "itms" form.' });
        return row;
      });
    });

    // The offline tool spreadsheet calls Table 8 "exemp".
    if (doc.exemp !== undefined && doc.nil === undefined) {
      doc.nil = isPlainObject(doc.exemp) ? doc.exemp : { inv: asArray(doc.exemp) };
      delete doc.exemp;
      notes.push({ path: 'exemp', message: 'Renamed to "nil" (Table 8).' });
    }

    // Flat export items (single object with txval/rt) become the flat array
    // GSTN expects; {num, itm_det} dialects are flattened too.
    ['exp', 'expa'].forEach(function (key) {
      asArray(doc[key]).forEach(function (group) {
        asArray(group && group.inv).forEach(function (inv) {
          if (!isPlainObject(inv) || !Array.isArray(inv.itms)) return;
          inv.itms = inv.itms.map(function (item) {
            if (isPlainObject(item) && isPlainObject(item.itm_det)) {
              var d = item.itm_det;
              return { rt: d.rt, txval: d.txval, iamt: d.iamt, csamt: d.csamt };
            }
            return item;
          });
        });
      });
    });

    // Legacy e-commerce keys map into the GST 3.2 ecom / ecoma objects.
    var ECO_MAP = {
      ecob2b: ['ecom', 'b2b'], ecob2c: ['ecom', 'b2c'],
      ecourp2b: ['ecom', 'urp2b'], ecourp2c: ['ecom', 'urp2c'],
      ecoab2b: ['ecoma', 'b2ba'], ecoab2c: ['ecoma', 'b2ca'],
      ecoaurp2b: ['ecoma', 'urp2ba'], ecoaurp2c: ['ecoma', 'urp2ca']
    };
    Object.keys(ECO_MAP).forEach(function (legacy) {
      if (doc[legacy] === undefined) return;
      var target = ECO_MAP[legacy];
      if (!isPlainObject(doc[target[0]])) doc[target[0]] = {};
      doc[target[0]][target[1]] = asArray(doc[target[0]][target[1]]).concat(asArray(doc[legacy]));
      delete doc[legacy];
      notes.push({ path: legacy, message: 'Mapped to "' + target[0] + '.' + target[1] + '".' });
    });
    if (Array.isArray(doc.eco)) {
      doc.ecom = isPlainObject(doc.ecom) ? doc.ecom : {};
      doc.ecom.b2c = asArray(doc.ecom.b2c).concat(doc.eco);
      delete doc.eco;
      notes.push({ path: 'eco', message: 'Mapped to "ecom.b2c".' });
    }

    // doc_issue is {doc_det:[{doc_num, docs:[...]}]}.
    if (doc.doc_issue !== undefined) {
      if (Array.isArray(doc.doc_issue)) {
        doc.doc_issue = { doc_det: doc.doc_issue };
        notes.push({ path: 'doc_issue', message: 'Array wrapped as {"doc_det": [...]}.' });
      } else if (isPlainObject(doc.doc_issue) && doc.doc_issue.doc_det !== undefined) {
        if (!Array.isArray(doc.doc_issue.doc_det)) doc.doc_issue.doc_det = [doc.doc_issue.doc_det];
        doc.doc_issue.doc_det.forEach(function (det) {
          if (det && det.docs !== undefined && !Array.isArray(det.docs)) det.docs = [det.docs];
        });
      }
    }

    // supeco in older files is a flat array.
    if (Array.isArray(doc.supeco)) {
      doc.supeco = { clttx: doc.supeco };
      notes.push({ path: 'supeco', message: 'Flat array wrapped as {"clttx": [...]}.' });
    }
  }

  // ---------------------------------------------------------------------------
  // Section inventory + totals
  // ---------------------------------------------------------------------------

  function walkObjects(value, cb, path) {
    if (Array.isArray(value)) {
      for (var i = 0; i < value.length; i++) walkObjects(value[i], cb, path + '[' + i + ']');
    } else if (isPlainObject(value)) {
      cb(value, path);
      Object.keys(value).forEach(function (k) {
        var v = value[k];
        if (isPlainObject(v) || Array.isArray(v)) walkObjects(v, cb, path + '.' + k);
      });
    }
  }

  function sectionRowCount(meta, value) {
    if (value === undefined || value === null) return 0;
    if (meta.kind === 'grouped') {
      return asArray(value).reduce(function (n, group) {
        return n + asArray(group && group[meta.childProp]).length;
      }, 0);
    }
    if (meta.kind === 'nested') return asArray(value && value.inv).length;
    if (meta.kind === 'hsn') {
      if (Array.isArray(value)) return value.length;
      return asArray(value.hsn_b2b).length + asArray(value.hsn_b2c).length + asArray(value.data).length;
    }
    if (meta.kind === 'doc') {
      return asArray(value && value.doc_det).reduce(function (n, d) {
        return n + asArray(d && d.docs).length;
      }, 0);
    }
    if (Array.isArray(value)) return value.length;
    if (isPlainObject(value)) {
      return Object.keys(value).reduce(function (n, k) {
        return n + (Array.isArray(value[k]) ? value[k].length : 0);
      }, 0);
    }
    return 0;
  }

  function sectionTotals(meta, value) {
    var t = {
      taxable: 0, igst: 0, cgst: 0, sgst: 0, cess: 0,
      invoiceValue: 0, documents: 0, issued: 0, nil: 0, exempt: 0, nonGst: 0, advance: 0,
      quantity: 0
    };
    walkObjects(value, function (obj) {
      if (typeof obj.txval === 'number') t.taxable += obj.txval;
      if (typeof obj.iamt === 'number') t.igst += obj.iamt;
      if (typeof obj.camt === 'number') t.cgst += obj.camt;
      if (typeof obj.samt === 'number') t.sgst += obj.samt;
      if (typeof obj.csamt === 'number') t.cess += obj.csamt;
      if (typeof obj.ad_amt === 'number') t.advance += obj.ad_amt;
      if (typeof obj.qty === 'number') t.quantity += obj.qty;
      if (typeof obj.nil_amt === 'number') t.nil += obj.nil_amt;
      if (typeof obj.expt_amt === 'number') t.exempt += obj.expt_amt;
      if (typeof obj.ngsup_amt === 'number') t.nonGst += obj.ngsup_amt;
      if (typeof obj.val === 'number' && (obj.inum !== undefined || obj.nt_num !== undefined)) {
        t.invoiceValue += obj.val;
      }
      if (obj.inum !== undefined || obj.nt_num !== undefined) t.documents += 1;
    }, '');
    if (meta && meta.kind === 'doc') {
      t.documents = 0;
      asArray(value && value.doc_det).forEach(function (det) {
        asArray(det && det.docs).forEach(function (doc) { if (doc) t.issued += numOrZero(doc.net_issue); });
      });
    }
    Object.keys(t).forEach(function (k) { t[k] = round2(t[k]); });
    return t;
  }

  function inventorySection(value) {
    var fields = Object.create(null);
    function register(rawPath, v) {
      var path = rawPath.replace(/^\[\]\./, '');
      if (!Object.prototype.hasOwnProperty.call(fields, path)) {
        fields[path] = { path: path, count: 0, types: Object.create(null), example: v };
      }
      var f = fields[path];
      f.count += 1;
      f.types[typeof v] = (f.types[typeof v] || 0) + 1;
      if (f.example === '' || f.example === null || f.example === undefined) f.example = v;
    }
    function visit(v, prefix) {
      if (Array.isArray(v)) {
        for (var i = 0; i < v.length; i++) visit(v[i], prefix + '[]');
        return;
      }
      if (!isPlainObject(v)) return;
      Object.keys(v).forEach(function (k) {
        var p = prefix ? prefix + '.' + k : k;
        var val = v[k];
        if (isPlainObject(val) || Array.isArray(val)) visit(val, p);
        else register(p, val);
      });
    }
    visit(value, '');
    return Object.keys(fields).sort().map(function (p) {
      var f = fields[p];
      var typeNames = Object.keys(f.types);
      return {
        path: f.path,
        count: f.count,
        type: typeNames.length === 1 ? typeNames[0] : 'mixed',
        example: truncate(String(f.example), 44)
      };
    });
  }

  function emptySectionValue(meta) {
    if (meta.kind === 'nested') return { inv: [] };
    if (meta.kind === 'hsn') return {};
    if (meta.kind === 'doc') return { doc_det: [] };
    if (meta.kind === 'generic' && meta.key === 'supeco') return { clttx: [], paytx: [] };
    return [];
  }

  // ---------------------------------------------------------------------------
  // Semantic checks (business rules the JSON Schema cannot express)
  // ---------------------------------------------------------------------------

  function semanticChecks(doc) {
    var issues = [];
    function add(severity, path, code, message) {
      issues.push({ severity: severity, path: path, keyword: code, message: message });
    }

    var g = gstinStatus(doc.gstin);
    if (!g.valid) {
      add('error', '$.gstin', 'gstin', g.reason === 'missing' ? 'Supplier GSTIN is missing.' :
        g.reason === 'checksum' ? 'Supplier GSTIN check digit is invalid (expected "' + g.expected + '").' :
          'Supplier GSTIN must be 15 characters in the standard 22AAAAA0000A1Z5 format.');
    }
    if (typeof doc.fp !== 'string' || !/^(0[1-9]|1[0-2])[0-9]{4}$/.test(doc.fp)) {
      add('error', '$.fp', 'fp', 'Return period must be MMYYYY (for example 042026).');
    }
    if (doc.version !== undefined && typeof doc.version === 'string' && !/^GST[0-9]/.test(doc.version)) {
      add('warning', '$.version', 'version', 'Version "' + doc.version + '" does not look like a GSTN version (GST3.x).');
    }

    // GSTINs anywhere in the document.
    walkObjects(doc, function (obj, path) {
      ['ctin', 'etin'].forEach(function (key) {
        if (typeof obj[key] === 'string' && obj[key] !== '') {
          var s = gstinStatus(obj[key]);
          if (!s.valid) {
            add('warning', path + '.' + key, 'gstin', 'GSTIN "' + obj[key] + '" failed ' +
              (s.reason === 'checksum' ? 'the check-digit test' : 'the format test') + '.');
          }
        }
      });
      DATE_KEYS.forEach(function (key) {
        if (typeof obj[key] === 'string' && !parseGstDate(obj[key])) {
          add('error', path + '.' + key, 'date', 'Invalid date "' + obj[key] + '" (expected DD-MM-YYYY).');
        }
      });
    }, '$');

    // Invoice / note value vs line items.
    walkObjects(doc, function (obj, path) {
      if (typeof obj.val !== 'number' || !Array.isArray(obj.itms)) return;
      var sum = 0;
      obj.itms.forEach(function (item) {
        var d = item && item.itm_det;
        if (!d) return;
        sum += numOrZero(d.txval) + numOrZero(d.iamt) + numOrZero(d.camt) + numOrZero(d.samt) + numOrZero(d.csamt);
      });
      if (!obj.itms.length) return;
      var diff = Math.abs(round2(sum) - round2(obj.val));
      var tolerance = Math.max(2, Math.abs(obj.val) * 0.005);
      if (diff > tolerance) {
        add('warning', path + '.val', 'invoice-total',
          'Document value ' + obj.val + ' does not equal the item total ' + round2(sum) +
          ' (difference ' + round2(diff) + ').');
      }
    }, '$');

    // Duplicate document keys inside one file.
    SECTIONS.forEach(function (meta) {
      var value = doc[meta.key];
      if (value === undefined) return;
      if (meta.kind === 'grouped') {
        var seenDocs = Object.create(null);
        var seenPaths = Object.create(null);
        asArray(value).forEach(function (group, gi) {
          asArray(group && group[meta.childProp]).forEach(function (child, ci) {
            if (!child) return;
            var unique;
            if (meta.key === 'b2ba' || meta.key === 'b2cla' || meta.key === 'expa') {
              unique = normKeyPart(child.oinum || child.inum) + '|' + normKeyPart(child.oidt || child.idt);
            } else if (meta.key === 'cdnra' || meta.key === 'cdnura') {
              unique = normKeyPart(child.ntty) + '|' + normKeyPart(child.ont_num || child.nt_num);
            } else if (meta.key === 'cdnr') {
              unique = normKeyPart(child.ntty) + '|' + normKeyPart(child.nt_num);
            } else {
              unique = normKeyPart(child.inum);
            }
            if (!unique || unique === '|') return;
            var p = '$.' + meta.key + '[' + gi + '].' + meta.childProp + '[' + ci + ']';
            if (seenDocs[unique]) {
              add('error', p, 'duplicate', 'Document number "' + unique +
                '" is used more than once in ' + meta.label + ' (first at ' + seenPaths[unique] +
                '). GSTN requires document numbers to be unique.');
            } else {
              seenDocs[unique] = true;
              seenPaths[unique] = p;
            }
          });
        });
      } else if (meta.kind === 'flat' || meta.kind === 'summary') {
        var seen2 = Object.create(null);
        asArray(value).forEach(function (row, ri) {
          var k2 = summaryKey(meta, row, ri);
          if (seen2[k2]) {
            add('error', '$.' + meta.key + '[' + ri + ']', 'duplicate',
              'Duplicate summary key "' + k2 + '" inside the same file.');
          } else {
            seen2[k2] = true;
          }
        });
      }
    });

    // Section-specific business checks.
    var supplierState = typeof doc.gstin === 'string' ? doc.gstin.slice(0, 2) : '';
    function checkSplit(splyTy, pos, taxes, path) {
      if (!pos || pos === '96' || pos === '97') return;
      var intra = pos === supplierState;
      if (splyTy === 'INTER' || (!intra && splyTy !== 'INTRA')) {
        if (numOrZero(taxes.camt) || numOrZero(taxes.samt)) {
          add('warning', path, 'tax-split', 'Inter-state supply carries CGST/SGST. IGST is normally expected.');
        }
      }
      if (intra) {
        if (numOrZero(taxes.iamt)) {
          add('warning', path, 'tax-split', 'Intra-state supply carries IGST. CGST + SGST is normally expected.');
        }
      }
    }

    asArray(doc.b2cs).forEach(function (row, i) {
      if (!isPlainObject(row)) return;
      checkSplit(row.sply_ty, row.pos, row, '$.b2cs[' + i + ']');
      if (row.sply_ty === 'INTER' && !row.iamt && (row.camt || row.samt)) {
        add('warning', '$.b2cs[' + i + ']', 'tax-split', 'Inter-state row has no IGST but has CGST/SGST.');
      }
      if (numOrZero(row.txval) > 0 && numOrZero(row.rt) > 0 &&
          !numOrZero(row.iamt) && !numOrZero(row.camt) && !numOrZero(row.samt) && !numOrZero(row.csamt)) {
        add('warning', '$.b2cs[' + i + ']', 'zero-tax',
          'Taxable value ' + row.txval + ' at ' + row.rt + '% carries no tax. Check the rate or the tax amounts.');
      }
    });

    asArray(doc.b2b).forEach(function (group, gi) {
      asArray(group && group.inv).forEach(function (inv, ii) {
        if (!inv) return;
        checkSplit('', inv.pos, sumInvoiceTax(inv), '$.b2b[' + gi + '].inv[' + ii + ']');
        if (inv.pos && supplierState && inv.pos !== supplierState && numOrZero(inv.iamt)) {
          // handled by checkSplit via items below
        }
      });
    });

    // B2CL threshold (₹1 lakh from 01-08-2024, ₹2.5 lakh before).
    var fpNum = typeof doc.fp === 'string' ? Number(doc.fp.slice(2) + doc.fp.slice(0, 2)) : 0;
    var threshold = fpNum >= 202408 ? 100000 : 250000;
    asArray(doc.b2cl).forEach(function (group, gi) {
      asArray(group && group.inv).forEach(function (inv, ii) {
        if (inv && typeof inv.val === 'number' && inv.val > 0 && inv.val < threshold) {
          add('warning', '$.b2cl[' + gi + '].inv[' + ii + '].val', 'b2cl-threshold',
            'B2C large invoice value ' + inv.val + ' is below the ₹' +
            (threshold === 100000 ? '1,00,000' : '2,50,000') + ' threshold for this period.');
        }
      });
    });

    // HSN rules.
    if (doc.hsn && isPlainObject(doc.hsn)) {
      if (asArray(doc.hsn.data).length) {
        add('warning', '$.hsn.data', 'legacy-hsn',
          'HSN rows use the legacy "data" array. GST 3.2 expects hsn_b2b / hsn_b2c; rows are preserved but should be split before upload.');
      }
      ['hsn_b2b', 'hsn_b2c', 'data'].forEach(function (arrKey) {
        asArray(doc.hsn[arrKey]).forEach(function (row, i) {
          if (!row) return;
          var p = '$.hsn.' + arrKey + '[' + i + ']';
          if (typeof row.hsn_sc === 'string') {
            if (!/^[0-9]{4}([0-9]{2})?([0-9]{2})?$/.test(row.hsn_sc) && !/^[0-9]{6,8}$/.test(row.hsn_sc)) {
              add('warning', p + '.hsn_sc', 'hsn', 'HSN/SAC "' + row.hsn_sc + '" is not 4, 6 or 8 digits.');
            }
            // A service SAC normally carries no quantity. Credit-note rows are
            // netted in some files, so a negative quantity is the same "no
            // physical quantity" case as zero and is not flagged.
            if (/^99/.test(row.hsn_sc) && numOrZero(row.qty) > 0) {
              add('warning', p + '.qty', 'hsn', 'A service SAC should normally carry quantity 0.');
            }
          }
        });
      });
    }

    // Document issue arithmetic.
    if (doc.doc_issue && isPlainObject(doc.doc_issue)) {
      asArray(doc.doc_issue.doc_det).forEach(function (det, di) {
        asArray(det && det.docs).forEach(function (row, ri) {
          if (!row) return;
          var expected = numOrZero(row.totnum) - numOrZero(row.cancel);
          if (typeof row.net_issue === 'number' && Math.abs(expected - row.net_issue) > 0.001) {
            add('warning', '$.doc_issue.doc_det[' + di + '].docs[' + ri + ']', 'doc-issue',
              'net_issue ' + row.net_issue + ' does not equal totnum - cancel (' + expected + ').');
          }
        });
      });
    }

    return issues;
  }

  function sumInvoiceTax(inv) {
    var out = { iamt: 0, camt: 0, samt: 0, csamt: 0 };
    asArray(inv && inv.itms).forEach(function (item) {
      var d = item && item.itm_det;
      if (!d) return;
      out.iamt += numOrZero(d.iamt);
      out.camt += numOrZero(d.camt);
      out.samt += numOrZero(d.samt);
      out.csamt += numOrZero(d.csamt);
    });
    return out;
  }

  // ---------------------------------------------------------------------------
  // Per-file analysis
  // ---------------------------------------------------------------------------

  var TAX_EXCLUDED_SECTIONS = { hsn: true, doc_issue: true };

  var AUTOFIX_REQUIRED = { rchrg: true, inv_typ: true, net_issue: true };

  function analyseDocument(entry) {
    var doc = entry.doc;
    var schemaIssues = validateSchema(doc, SCHEMA).map(function (i) {
      var last = i.path.split('.').pop();
      var autofix = i.keyword === 'required' && (AUTOFIX_REQUIRED[last] ||
        (last === 'sply_ty' && /\.(at|atadj|ata|atadja|txpd|txpda)\[/.test(i.path)) ||
        ((last === 'desc' || last === 'uqc' || last === 'qty' || last === 'num') && /\.hsn\.(hsn_b2b|hsn_b2c|data)\[/.test(i.path)));
      return {
        severity: i.keyword === 'additionalProperties' || autofix ? 'warning' : 'error',
        path: i.path,
        keyword: i.keyword,
        message: i.message + (autofix ? ' It will be filled during the merge.' : '')
      };
    });
    var sem = semanticChecks(doc);
    var issues = schemaIssues.concat(sem);
    var notes = (entry.notes || []).map(function (n) {
      return { severity: 'info', path: n.path, keyword: 'normalised', message: n.message };
    });

    var sections = {};
    var totals = {
      taxable: 0, igst: 0, cgst: 0, sgst: 0, cess: 0,
      invoiceValue: 0, documents: 0, nil: 0, exempt: 0, nonGst: 0, advance: 0, quantity: 0
    };
    var presentSections = [];

    SECTIONS.forEach(function (meta) {
      var value = doc[meta.key];
      if (value === undefined || value === null) return;
      var rows = sectionRowCount(meta, value);
      if (!rows && meta.kind !== 'hsn') return;
      if (meta.kind === 'hsn' && !rows) return;
      var t = sectionTotals(meta, value);
      sections[meta.key] = {
        key: meta.key,
        rows: rows,
        fields: inventorySection(value),
        totals: t
      };
      presentSections.push(meta.key);
      if (!TAX_EXCLUDED_SECTIONS[meta.key]) {
        totals.taxable += t.taxable;
        totals.igst += t.igst;
        totals.cgst += t.cgst;
        totals.sgst += t.sgst;
        totals.cess += t.cess;
        totals.invoiceValue += t.invoiceValue;
        totals.advance += t.advance;
        totals.quantity += t.quantity;
      }
      totals.nil += t.nil;
      totals.exempt += t.exempt;
      totals.nonGst += t.nonGst;
      totals.documents += t.documents;
    });

    Object.keys(totals).forEach(function (k) { totals[k] = round2(totals[k]); });

    var errors = issues.filter(function (i) { return i.severity === 'error'; });
    var warnings = issues.filter(function (i) { return i.severity === 'warning'; });

    return {
      name: entry.name,
      index: entry.index,
      size: entry.size || 0,
      gstin: doc.gstin || '',
      fp: doc.fp || '',
      version: doc.version || '',
      gt: typeof doc.gt === 'number' ? doc.gt : null,
      curGt: typeof doc.cur_gt === 'number' ? doc.cur_gt : null,
      presentSections: presentSections,
      sections: sections,
      totals: totals,
      issues: issues,
      notes: notes,
      droppedMeta: entry.dropped || [],
      errors: errors.length,
      warnings: warnings.length,
      valid: errors.length === 0
    };
  }

  // ---------------------------------------------------------------------------
  // Reconciliation keys
  // ---------------------------------------------------------------------------

  function childKey(meta, group, child, index) {
    if (!isPlainObject(child)) return '~invalid' + index;
    var parts = [];
    function push(v) { parts.push(v === undefined || v === null || v === '' ? '' : normKeyPart(v)); }
    var groupVal = group && group[meta.groupProp];
    switch (meta.key) {
      case 'b2ba':
      case 'b2cla':
      case 'expa':
        push(groupVal); push(child.oinum || child.inum); push(child.oidt || child.idt);
        break;
      case 'cdnra':
      case 'cdnura':
        push(groupVal || child.typ); push(child.ntty); push(child.ont_num || child.nt_num); push(child.ont_dt || child.nt_dt);
        break;
      case 'cdnur':
        push(child.typ); push(child.ntty); push(child.nt_num);
        break;
      case 'cdnr':
        push(groupVal); push(child.ntty); push(child.nt_num);
        break;
      default:
        push(groupVal);
        if (child.inum !== undefined) push(child.inum);
        else if (child.nt_num !== undefined) push(child.nt_num);
        else if (child.doc_num !== undefined) push(child.doc_num);
        else push(child.num);
    }
    if (parts.every(function (p) { return p === ''; })) return '~unkeyed' + index;
    return parts.join('|');
  }

  function summaryKey(meta, row, index) {
    if (!isPlainObject(row)) return '~invalid' + index;
    var fields = meta.keyFields && meta.keyFields.length ? meta.keyFields : Object.keys(row);
    var parts = [];
    for (var i = 0; i < fields.length; i++) {
      var f = fields[i];
      var v = row[f];
      if (f === 'typ' && (v === undefined || v === '')) v = 'OE';
      parts.push(v === undefined || v === null || v === '' ? '' : normKeyPart(v));
    }
    if (parts.every(function (p) { return p === ''; })) {
      var sig = Object.create(null);
      Object.keys(row).sort().forEach(function (k) {
        if (!NUMERIC_KEYS.has(k)) sig[k] = row[k];
      });
      return '~sig:' + JSON.stringify(sig);
    }
    return parts.join('|');
  }

  function pathLabel(meta, group, child) {
    var g = group && group[meta.groupProp] !== undefined ? '[' + meta.groupProp + '=' + escapePathKey(group[meta.groupProp]) + ']' : '';
    var keyVal = child && (child.inum || child.nt_num || child.doc_num || child.num);
    var c = keyVal !== undefined ? '[' + (child.inum ? 'inum' : child.nt_num ? 'nt_num' : 'num') + '=' + escapePathKey(keyVal) + ']' : '';
    return meta.key + g + '.' + meta.childProp + c;
  }

  function sameItemSet(a, b) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    function sig(item) {
      var c = clone(item);
      if (isPlainObject(c)) delete c.num;
      return JSON.stringify(sortKeysDeep(c));
    }
    var aa = a.map(sig).sort();
    var bb = b.map(sig).sort();
    for (var i = 0; i < aa.length; i++) if (aa[i] !== bb[i]) return false;
    return true;
  }

  function documentsEquivalent(a, b) {
    if (!isPlainObject(a) || !isPlainObject(b)) return deepEqualIgnoring(a, b);
    if (Array.isArray(a.itms) && Array.isArray(b.itms) && sameItemSet(a.itms, b.itms)) {
      var ca = clone(a);
      var cb = clone(b);
      delete ca.itms;
      delete cb.itms;
      return deepEqualIgnoring(ca, cb);
    }
    return deepEqualIgnoring(a, b);
  }

  function deepEqualIgnoring(src, other, ignoreKeys) {
    var ignore = ignoreKeys || ['num'];
    function strip(v) {
      if (Array.isArray(v)) return v.map(strip);
      if (!isPlainObject(v)) return v;
      var out = {};
      Object.keys(v).sort().forEach(function (k) {
        if (ignore.indexOf(k) === -1) out[k] = strip(v[k]);
      });
      return out;
    }
    return deepEqual(strip(src), strip(other));
  }

  // ---------------------------------------------------------------------------
  // skipBlank: drop empty rows before merging.
  //
  // Some return-preparation exports leave a fully blank row behind (a template
  // line, a B2B recipient group with an empty invoice, a zero B2CS line). Such
  // a row carries no data and, merged, only adds noise (a zero HSN row, an
  // empty invoice). When the user enables the option they are removed from
  // each input document first and the removal is reported. Off by default.
  // ---------------------------------------------------------------------------

  // Every value field in the row is empty or zero.
  var BLANK_AMOUNT_FIELDS = ['txval', 'val', 'iamt', 'camt', 'samt', 'csamt', 'qty'];

  function hasBlankDocumentNumber(row) {
    return ['inum', 'nt_num', 'oinum', 'ont_num'].some(function (k) {
      return typeof row[k] === 'string' && row[k].trim() !== '';
    });
  }

  function isBlankRow(row) {
    if (!isPlainObject(row)) return false;
    if (hasBlankDocumentNumber(row)) return false;
    return BLANK_AMOUNT_FIELDS.every(function (k) {
      var v = row[k];
      if (v === undefined || v === null || v === '') return true;
      var n = Number(v);
      return isFinite(n) ? n === 0 : false;
    });
  }

  function sectionSkipToDocument(sectionKey, value) {
    var rec = { count: 0, rows: [] };
    function record(path, reason) {
      rec.count++;
      if (rec.rows.length < 200) rec.rows.push({ section: sectionKey, path: path, reason: reason });
    }

    var meta = SECTION_BY_KEY[sectionKey];

    // Rows already handed to the merge are expected to still be here; a
    // missing entry means that section shape does not apply to this file.
    if (value === undefined || value === null) return rec;

    if (sectionKey === 'hsn') {
      ['hsn_b2b', 'hsn_b2c', 'data'].forEach(function (arrKey) {
        if (!isPlainObject(value) || !Array.isArray(value[arrKey])) return;
        value[arrKey] = value[arrKey].filter(function (row, i) {
          if (isBlankRow(row)) { record('$.hsn.' + arrKey + '[' + i + ']', 'HSN row has no taxable value or quantity'); return false; }
          return true;
        });
      });
      return rec;
    }
    if (sectionKey === 'nil') {
      if (isPlainObject(value) && Array.isArray(value.inv)) {
        value.inv = value.inv.filter(function (row, i) {
          if (isBlankRow(row)) { record('$.nil.inv[' + i + ']', 'Nil summary row is empty'); return false; }
          return true;
        });
      }
      return rec;
    }
    if (!meta) return rec;

    if (meta.kind === 'grouped') {
      if (!Array.isArray(value)) return rec;
      value.forEach(function (group, gi) {
        if (!isPlainObject(group) || !Array.isArray(group[meta.childProp])) return;
        group[meta.childProp] = group[meta.childProp].filter(function (child, ci) {
          if (isBlankRow(child)) {
            var who = group[meta.groupProp] === undefined ? 'group ' + gi : group[meta.groupProp];
            record('$.' + sectionKey + '[' + gi + '].' + meta.childProp + '[' + ci + ']',
              'Blank ' + (meta.childLabel || meta.childProp).toLowerCase() + ' under ' + who);
            return false;
          }
          return true;
        });
      });
      return rec;
    }
    if (meta.kind === 'flat' || meta.kind === 'summary' || meta.kind === 'advance' || meta.kind === 'generic') {
      if (!Array.isArray(value)) return rec;
      var kept = value.filter(function (row, i) {
        if (isBlankRow(row)) {
          record('$.' + sectionKey + '[' + i + ']', 'Blank ' + (meta.short || meta.key) + ' row');
          return false;
        }
        return true;
      });
      if (kept.length !== value.length) value.length = 0, Array.prototype.push.apply(value, kept);
      return rec;
    }
    return rec;
  }

  function applySkipBlank(doc, report, fileName) {
    if (!doc || !isPlainObject(doc)) return doc;
    SECTIONS.forEach(function (meta) {
      var value = doc[meta.key];
      if (value === undefined || value === null) return;
      var rec = sectionSkipToDocument(meta.key, value);
      rec.rows.forEach(function (row) {
        if (report.rows.length < 200) report.rows.push({ file: fileName, section: row.section, path: row.path, reason: row.reason });
      });
      report.count += rec.count;
    });
    return doc;
  }

  // ---------------------------------------------------------------------------
  // flipNegatives: a one-click convenience, NOT a correction.
  //
  // Some files already have credit notes netted into a section, so an HSN row
  // (or a B2CS row) is negative. The user may want to file a return with no
  // negative figures. For each negative row:
  //   - if a POSITIVE row already sits on the same key (hsn_sc|uqc|rt for HSN,
  //     the summary key elsewhere), the negative is a credit already netted
  //     off, so it is DROPPED and the positive row is left as it is;
  //   - otherwise the sign is FLIPPED in place (txval, iamt, camt, samt, csamt,
  //     val, ad_amt, qty).
  // This makes the HSN no longer tie to the ledger. The checks still run on
  // the flipped output and report that mismatch honestly: the flip never lowers
  // checksClear and is never presented as a fix.
  // ---------------------------------------------------------------------------

  var FLIP_FIELDS = ['txval', 'val', 'iamt', 'camt', 'samt', 'csamt', 'qty', 'ad_amt'];

  // The key a row is grouped under for the sibling test. HSN rows use the
  // table's summary key, which is row.hsn_sc|row.rt|row.uqc.
  function hsnKeyOf(row) {
    return [normKeyPart(row.hsn_sc), normKeyPart(row.rt), normKeyPart(row.uqc)].join('|');
  }

  function isNegativeRow(row) {
    return FLIP_FIELDS.some(function (k) { return typeof row[k] === 'number' && row[k] < 0; });
  }

  function flipNegativesInOutput(out, report) {
    var rows = [];
    var total = 0;
    function act(path, key, action, was, now, reason) {
      if (rows.length < 200) rows.push({ action: action, path: path, key: key, was: was, now: now, reason: reason });
      report.count++;
    }
    function signValue(row) {
      return FLIP_FIELDS.reduce(function (n, k) { return n + (typeof row[k] === 'number' ? row[k] : 0); }, 0);
    }

    function processArray(arr, arrPath, keyOf, label) {
      if (!Array.isArray(arr)) return;
      // A non-negative row on the key already covers the supply as filed, so a
      // negative row on that key would double-count once its sign is flipped.
      // Such rows are dropped and reported; flipping a credit that has no
      // sibling simply removes it, so those are flipped in place.
      var sibling = Object.create(null);
      arr.forEach(function (row) {
        if (isPlainObject(row) && !isNegativeRow(row)) sibling[keyOf(row)] = true;
      });
      var kept = [];
      arr.forEach(function (row, i) {
        if (!isPlainObject(row) || !isNegativeRow(row)) { kept.push(row); return; }
        var key = keyOf(row);
        var path = arrPath + '[' + i + ']';
        var before = signValue(row);
        if (sibling[key]) {
          act(path, key, 'dropped-credit-already-netted', round2(before), 0,
            'Credit row dropped - it was already netted into the positive ' + label + ' row with the same key, so that positive row is left as it is.');
          total += Math.abs(before);
          return;
        }
        FLIP_FIELDS.forEach(function (k) { if (typeof row[k] === 'number') row[k] = Math.abs(row[k]); });
        var after = signValue(row);
        act(path, key, 'sign-flipped', round2(before), round2(after),
          'Sign flipped - the ' + label + ' row now overstates by ' + formatINR(after) + ' where the credit was netted in; fix ' + label + ' by hand.');
        total += Math.abs(before);
        kept.push(row);
      });
      if (kept.length !== arr.length) {
        arr.length = 0;
        Array.prototype.push.apply(arr, kept);
      }
    }

    if (out.hsn && isPlainObject(out.hsn)) {
      ['hsn_b2b', 'hsn_b2c', 'data'].forEach(function (arrKey) {
        processArray(out.hsn[arrKey], '$.hsn.' + arrKey, hsnKeyOf, 'HSN');
      });
    }
    ['b2cs', 'b2csa', 'cdnur', 'cdnura', 'at', 'atadj', 'ata', 'atadja', 'txpd', 'txpda'].forEach(function (k) {
      if (!Array.isArray(out[k])) return;
      var meta = SECTION_BY_KEY[k];
      processArray(out[k], '$.' + k, function (row) {
        return meta ? summaryKey(meta, row) : k + '~' + JSON.stringify(row);
      }, meta ? meta.short : k.toUpperCase());
    });

    // Dropping rows can leave a table empty; keep the output tidy and renumber
    // the HSN rows so the "num" column stays sequential.
    removeEmptySections(out);
    if (out.hsn && isPlainObject(out.hsn)) {
      ['hsn_b2b', 'hsn_b2c', 'data'].forEach(function (arrKey) {
        asArray(out.hsn[arrKey]).forEach(function (row, i) { if (isPlainObject(row)) row.num = i + 1; });
      });
    }

    report.rows = rows;
    report.netTotal = round2(total);
    report.skipped = 0;
    return report;
  }

  // ---------------------------------------------------------------------------
  // Merge primitives
  // ---------------------------------------------------------------------------

  function limitPush(list, item, max) {
    if (list.length < (max || 400)) list.push(item);
  }

  function addConflict(ctx, section, path, field, first, second, firstFile, secondFile, resolution) {
    ctx.conflictCount++;
    if (ctx.conflicts.length >= 500) return;
    ctx.conflicts.push({
      section: section,
      path: path + (field ? '.' + field : ''),
      field: field || '',
      first: { file: firstFile || 'first file', value: truncate(JSON.stringify(first), 120) },
      second: { file: secondFile || 'later file', value: truncate(JSON.stringify(second), 120) },
      resolution: resolution || 'Kept the first value'
    });
  }

  function mergeScalarObject(target, source, ctx, section, path, file, mode, stats) {
    Object.keys(source).forEach(function (key) {
      var sv = source[key];
      if (sv === undefined) return;
      var tv = target[key];
      var childPath = path + '.' + key;
      if (tv === undefined || tv === null || tv === '') {
        target[key] = clone(sv);
        if (stats) stats.filled++;
        return;
      }
      if (isPlainObject(tv) && isPlainObject(sv)) {
        mergeScalarObject(tv, sv, ctx, section, childPath, file, mode, stats);
        return;
      }
      if (Array.isArray(tv) && Array.isArray(sv)) {
        sv.forEach(function (s) {
          if (!tv.some(function (t) { return deepEqual(t, s); })) {
            tv.push(clone(s));
            if (stats) stats.filled++;
          }
        });
        return;
      }
      if (deepEqual(tv, sv)) return;

      if (typeof tv === 'number' && typeof sv === 'number') {
        if (tv === 0 && sv !== 0) {
          target[key] = sv;
          if (stats) stats.filled++;
          return;
        }
        if (sv === 0) return;
        if (mode === 'sum') {
          target[key] = addExact(tv, sv);
          if (stats) {
            stats.aggregated++;
            limitPush(stats.aggregations, {
              path: childPath,
              first: tv,
              second: sv,
              result: target[key],
              file: file
            }, 80);
          }
          return;
        }
        addConflict(ctx, section, path, key, tv, sv, target[SRC], file, 'Kept first value');
        return;
      }

      if (typeof tv === 'string' && typeof sv === 'string') {
        addConflict(ctx, section, path, key, tv, sv, target[SRC], file, 'Kept first value');
        return;
      }

      addConflict(ctx, section, path, key, tv, sv, target[SRC], file, 'Kept first value');
    });
  }

  function mergeDocInto(target, source, ctx, section, path, file, stats) {
    Object.keys(source).forEach(function (key) {
      var sv = source[key];
      if (sv === undefined) return;
      var tv = target[key];

      if (key === 'itms') {
        mergeItems(target, source, ctx, section, path, file, stats);
        return;
      }
      if (key === 'docs') {
        mergeDocSeries(target, source, ctx, section, path, file, stats);
        return;
      }
      if (tv === undefined || tv === null || tv === '') {
        target[key] = clone(sv);
        if (stats) stats.filled++;
        return;
      }
      if (isPlainObject(tv) && isPlainObject(sv)) {
        mergeScalarObject(tv, sv, ctx, section, path + '.' + key, file, 'doc', stats);
        return;
      }
      if (Array.isArray(tv) && Array.isArray(sv)) {
        sv.forEach(function (s) {
          if (!tv.some(function (t) { return deepEqual(t, s); })) {
            tv.push(clone(s));
            if (stats) stats.filled++;
          }
        });
        return;
      }
      if (deepEqual(tv, sv)) return;

      if (typeof tv === 'number' && typeof sv === 'number') {
        if (tv === 0 && sv !== 0) {
          target[key] = sv;
          if (stats) stats.filled++;
          return;
        }
        if (sv === 0) return;
        addConflict(ctx, section, path, key, tv, sv, target[SRC], file, 'Kept first value');
        return;
      }
      if (typeof tv === 'string' && typeof sv === 'string') {
        addConflict(ctx, section, path, key, tv, sv, target[SRC], file, 'Kept first value');
        return;
      }
      addConflict(ctx, section, path, key, tv, sv, target[SRC], file, 'Kept first value');
    });
  }

  function itemKey(item, index) {
    if (item && item.num !== undefined && item.num !== null && item.num !== '') return normKeyPart(item.num);
    return '~index' + (index + 1);
  }

  function mergeItems(target, source, ctx, section, path, file, stats) {
    if (!Array.isArray(target.itms)) target.itms = [];
    var map = new Map();
    target.itms.forEach(function (item, i) { map.set(itemKey(item, i), item); });
    asArray(source.itms).forEach(function (item, i) {
      if (!isPlainObject(item)) return;
      var k = itemKey(item, i);
      var existing = map.get(k);
      if (!existing) {
        var c = clone(item);
        target.itms.push(c);
        map.set(k, c);
        if (stats) stats.itemsAdded = (stats.itemsAdded || 0) + 1;
      } else {
        mergeDocInto(existing, item, ctx, section, path + '.itms[' + k + ']', file, stats);
      }
    });
    // If the merge produced duplicate serial numbers, renumber deterministically.
    var seen = {};
    var needsRenumber = false;
    target.itms.forEach(function (item) {
      var n = item && item.num;
      if (n === undefined || n === null) needsRenumber = true;
      else if (seen[n]) needsRenumber = true;
      else seen[n] = true;
    });
    if (needsRenumber) {
      target.itms.forEach(function (item, i) { item.num = i + 1; });
      if (stats) stats.renumbered = true;
    }
  }

  function fillMissingFields(target, source) {
    Object.keys(source).forEach(function (key) {
      if (target[key] === undefined || target[key] === null || target[key] === '') {
        target[key] = clone(source[key]);
      } else if (isPlainObject(target[key]) && isPlainObject(source[key])) {
        fillMissingFields(target[key], source[key]);
      }
    });
  }

  function summaryRowsEquivalent(a, b) {
    var keys = Object.keys(a).concat(Object.keys(b));
    var seen = Object.create(null);
    for (var i = 0; i < keys.length; i++) {
      var key = keys[i];
      if (key === 'num' || seen[key]) continue;
      seen[key] = true;
      var av = a[key];
      var bv = b[key];
      if (Array.isArray(av) || Array.isArray(bv)) {
        if (!(Array.isArray(av) && Array.isArray(bv) && sameItemSet(av, bv))) return false;
      } else if (typeof av === 'number' || typeof bv === 'number') {
        if (numOrZero(av) !== numOrZero(bv)) return false;
      } else if (key === 'typ' && (!av || !bv)) {
        if ((av || 'OE') !== (bv || 'OE')) return false;
      } else if (key === 'uqc' && (!av || !bv)) {
        return false;
      } else if ((av === undefined ? '' : av) !== (bv === undefined ? '' : bv)) {
        return false;
      }
    }
    return true;
  }

  function mergeSummaryInto(target, source, ctx, section, path, file, stats, meta, checkEquivalent) {
    if (checkEquivalent && summaryRowsEquivalent(target[SRC_SEEN] || target, source)) {
      if (stats) stats.duplicates++;
      fillMissingFields(target, source);
      return;
    }
    Object.keys(source).forEach(function (key) {
      var sv = source[key];
      if (sv === undefined) return;
      var tv = target[key];
      if (key === 'itms') {
        mergeSummaryItems(target, source, ctx, section, path, file, stats, meta);
        return;
      }
      if (tv === undefined || tv === null || tv === '') {
        target[key] = clone(sv);
        if (stats) stats.filled++;
        return;
      }
      if (isPlainObject(tv) && isPlainObject(sv)) {
        mergeSummaryInto(tv, sv, ctx, section, path + '.' + key, file, stats, meta);
        return;
      }
      if (Array.isArray(tv) && Array.isArray(sv)) {
        sv.forEach(function (s) {
          if (!tv.some(function (t) { return deepEqual(t, s); })) {
            tv.push(clone(s));
            if (stats) stats.filled++;
          }
        });
        return;
      }
      // Numbers in a summary row are quantities to add, never "already seen":
      // a row whose value happens to equal the running total must still be
      // summed. Exact duplicate rows are handled by summaryRowsEquivalent().
      if (typeof tv !== 'number' || typeof sv !== 'number') {
        if (deepEqual(tv, sv)) return;
      }

      if (typeof tv === 'number' && typeof sv === 'number') {
        if (key === 'num' || key === 'doc_num') return;
        if (IDENTITY_KEYS.has(key)) return; // rate/POS/period identify the bucket
        if (tv === 0) {
          target[key] = sv;
          if (stats) stats.filled++;
          return;
        }
        if (sv === 0) return;
        if (ctx.strategy === 'sum') {
          target[key] = addExact(tv, sv);
          if (stats) {
            stats.aggregated++;
            limitPush(stats.aggregations, {
              path: path + '.' + key, first: tv, second: sv, result: target[key], file: file
            }, 80);
          }
        } else {
          addConflict(ctx, section, path, key, tv, sv, target[SRC], file, 'Kept first value (sum disabled)');
        }
        return;
      }
      if (typeof tv === 'string' && typeof sv === 'string') {
        if (key === 'desc' || key === 'user_desc') return; // descriptive, not a reconciliation conflict
        addConflict(ctx, section, path, key, tv, sv, target[SRC], file, 'Kept first value');
        return;
      }
      addConflict(ctx, section, path, key, tv, sv, target[SRC], file, 'Kept first value');
    });
  }

  function mergeSummaryItems(target, source, ctx, section, path, file, stats, meta) {
    if (!Array.isArray(target.itms)) target.itms = [];
    var map = new Map();
    target.itms.forEach(function (item) { map.set(normKeyPart(item.rt), item); });
    asArray(source.itms).forEach(function (item) {
      if (!isPlainObject(item)) return;
      var k = normKeyPart(item.rt);
      var existing = map.get(k);
      if (!existing) {
        var c = clone(item);
        target.itms.push(c);
        map.set(k, c);
      } else {
        mergeSummaryInto(existing, item, ctx, section, path + '.itms[rt=' + k + ']', file, stats, meta);
      }
    });
  }

  function seriesRange(row) {
    var from = String(row.from === undefined ? '' : row.from).trim();
    var to = String(row.to === undefined ? '' : row.to).trim();
    var mf = /^(.*?)([0-9]+)$/.exec(from);
    var mt = /^(.*?)([0-9]+)$/.exec(to);
    if (!mf || !mt) return null;
    if (mf[1] !== mt[1]) return null;
    var startN = Number(mf[2]);
    var endN = Number(mt[2]);
    if (!isFinite(startN) || !isFinite(endN) || endN < startN) return null;
    return {
      prefix: mf[1],
      width: mf[2].length,
      start: startN,
      end: endN,
      format: function (n) { return mf[1] + String(n).padStart(mf[2].length, '0'); }
    };
  }

  function mergeDocSeries(target, source, ctx, section, path, file, stats) {
    if (!Array.isArray(target.docs)) target.docs = [];
    asArray(source.docs).forEach(function (row) {
      if (!isPlainObject(row)) return;
      var rr = seriesRange(row);
      var existing = null;
      var existingRange = null;

      for (var i = 0; i < target.docs.length; i++) {
        var cand = target.docs[i];
        var cr = seriesRange(cand);
        if (!rr || !cr) {
          if (String(cand.from) === String(row.from) && String(cand.to) === String(row.to)) {
            existing = cand;
            existingRange = cr;
            break;
          }
          continue;
        }
        if (cr.prefix !== rr.prefix) continue;
        if (rr.start <= cr.end + 1 && cr.start <= rr.end + 1) {
          existing = cand;
          existingRange = cr;
          break;
        }
      }

      if (!existing) {
        target.docs.push(clone(row));
        return;
      }

      var newTot = Math.max(numOrZero(existing.totnum), numOrZero(row.totnum));
      var newCancel = Math.max(numOrZero(existing.cancel), numOrZero(row.cancel));

      if (rr && existingRange) {
        var lo = Math.min(rr.start, existingRange.start);
        var hi = Math.max(rr.end, existingRange.end);
        var unionLen = hi - lo + 1;
        var overlapLen = Math.max(0, Math.min(rr.end, existingRange.end) - Math.max(rr.start, existingRange.start) + 1);
        var adjacent = ((rr.end + 1) === existingRange.start) || ((existingRange.end + 1) === rr.start);
        if (overlapLen > 0) {
          // Same document counted twice: keep the larger cancellation once.
          var cancelInOverlap = Math.round(numOrZero(existing.cancel) * (overlapLen / (existingRange.end - existingRange.start + 1)));
          var cancelInOverlap2 = Math.round(numOrZero(row.cancel) * (overlapLen / (rr.end - rr.start + 1)));
          var otherCancel = numOrZero(existing.cancel) + numOrZero(row.cancel) - cancelInOverlap - cancelInOverlap2;
          newCancel = Math.max(cancelInOverlap, cancelInOverlap2) + Math.max(0, otherCancel);
        } else {
          // Disjoint or adjacent ranges are distinct documents: add cancellations.
          newCancel = numOrZero(existing.cancel) + numOrZero(row.cancel);
        }
        // A disjoint range longer than its totnum means totnum grows to cover it.
        if (unionLen > newTot) newTot = unionLen;
        var width = Math.max(rr.width, existingRange.width);
        if (width === 1 && unionLen > 9) width = 2;
        var fmt = function (n) { return rr.prefix + String(n).padStart(width, '0'); };
        existing.from = fmt(lo);
        existing.to = fmt(hi);
        existing.totnum = newTot;
        existing.cancel = newCancel;
        existing.net_issue = newTot - newCancel;
        if (stats) {
          stats.aggregated++;
          limitPush(stats.aggregations, {
            path: path,
            first: existingRange.format(existingRange.start) + '..' + existingRange.format(existingRange.end),
            second: rr.format(rr.start) + '..' + rr.format(rr.end),
            result: existing.from + '..' + existing.to,
            file: file
          }, 40);
        }
      } else if (newTot !== numOrZero(existing.totnum)) {
        addConflict(ctx, section, path, 'net_issue', existing.net_issue, row.net_issue, existing[SRC], file, 'Kept the larger count');
        if (newTot > numOrZero(existing.totnum)) {
          existing.totnum = newTot;
          existing.cancel = newCancel;
          existing.net_issue = newTot - newCancel;
        }
      }
    });

    target.docs.sort(function (a, b) {
      return String(a.from).localeCompare(String(b.from), undefined, { numeric: true });
    });
    target.docs.forEach(function (row, i) { row.num = i + 1; });
  }

  // ---------------------------------------------------------------------------
  // Section merge strategies
  // ---------------------------------------------------------------------------

  function newStats(meta, parts) {
    var inputRows = 0;
    var files = parts.map(function (p) {
      inputRows += p.rows;
      return { name: p.file.name, rows: p.rows };
    });
    return {
      key: meta.key,
      inputRows: inputRows,
      outputRows: 0,
      groups: 0,
      overlaps: 0,
      duplicates: 0,
      filled: 0,
      aggregated: 0,
      aggregations: [],
      files: files
    };
  }

  var DATE_SORT_KEYS = { idt: true, oidt: true, nt_dt: true, ont_dt: true };

  function dateSortValue(v) {
    if (typeof v !== 'string') return 0;
    var d = parseGstDate(v);
    return d ? d.getTime() : 0;
  }

  function sortByKeys(arr, keys) {
    arr.sort(function (a, b) {
      for (var i = 0; i < keys.length; i++) {
        var av = a ? a[keys[i]] : '';
        var bv = b ? b[keys[i]] : '';
        var cmp;
        if (DATE_SORT_KEYS[keys[i]]) {
          cmp = dateSortValue(av) - dateSortValue(bv);
        } else {
          cmp = String(av === undefined ? '' : av).localeCompare(String(bv === undefined ? '' : bv), undefined, { numeric: true });
        }
        if (cmp) return cmp;
      }
      return 0;
    });
    return arr;
  }

  function mergeGrouped(meta, parts, ctx) {
    var stats = newStats(meta, parts);
    var groups = new Map();
    parts.forEach(function (part) {
      asArray(part.value).forEach(function (group, gi) {
        if (!isPlainObject(group)) return;
        var gv = group[meta.groupProp];
        var gk = gv === undefined || gv === '' ? '~group' + gi : normKeyPart(gv);
        var groupMeta = {};
        Object.keys(group).forEach(function (k) {
          if (k !== meta.childProp) groupMeta[k] = group[k];
        });
        var bucket = groups.get(gk);
        if (!bucket) {
          bucket = { meta: clone(groupMeta), children: new Map(), index: gi };
          groups.set(gk, bucket);
          stats.groups++;
        } else {
          mergeScalarObject(bucket.meta, groupMeta, ctx, meta.key, meta.key + '[' + gk + ']', part.file.name, 'doc', stats);
        }

        asArray(group[meta.childProp]).forEach(function (child, ci) {
          if (!isPlainObject(child)) return;
          var ck = childKey(meta, group, child, ci);
          var existing = bucket.children.get(ck);
          if (!existing) {
            var c = clone(child);
            c[SRC] = part.file.name;
            bucket.children.set(ck, c);
            stats.outputRows++;
          } else {
            stats.overlaps++;
            if (documentsEquivalent(existing, child)) {
              stats.duplicates++;
            } else {
              mergeDocInto(existing, child, ctx, meta.key, pathLabel(meta, group, child), part.file.name, stats);
            }
          }
        });
      });
    });

    var out = [];
    groups.forEach(function (bucket) {
      var children = Array.from(bucket.children.values());
      if (!children.length) return;
      var group = bucket.meta;
      group[meta.childProp] = children;
      out.push(group);
    });
    sortByKeys(out, [meta.groupProp]);
    out.forEach(function (group) { sortByKeys(asArray(group[meta.childProp]), ['idt', 'inum', 'nt_dt', 'nt_num']); });
    return { value: out, stats: stats };
  }

  function mergeFlat(meta, parts, ctx) {
    var stats = newStats(meta, parts);
    var map = new Map();
    parts.forEach(function (part) {
      asArray(part.value).forEach(function (row, ri) {
        if (!isPlainObject(row)) return;
        var k = childKey(meta, row, row, ri);
        var existing = map.get(k);
        if (!existing) {
          var c = clone(row);
          c[SRC] = part.file.name;
          map.set(k, c);
          stats.outputRows++;
        } else {
          stats.overlaps++;
          if (documentsEquivalent(existing, row)) {
            stats.duplicates++;
          } else {
            mergeDocInto(existing, row, ctx, meta.key, meta.key + '[' + k + ']', part.file.name, stats);
          }
        }
      });
    });
    var out = Array.from(map.values());
    sortByKeys(out, ['nt_dt', 'nt_num']);
    return { value: out, stats: stats };
  }

  // Exact-duplicate collapse only makes sense when identical rows are copies.
  // For same-key aggregation sections the user is asked whether they are the
  // same supplies; only if they say so (duplicatePolicy 'dedupe') are exact rows
  // collapsed. The default 'sum' adds every distinct value.
  function shouldCollapseExactDuplicates(meta, ctx) {
    if (meta.kind === 'summary' || meta.kind === 'nested' || meta.kind === 'hsn' || meta.kind === 'advance') {
      return ctx.duplicatePolicy === 'dedupe';
    }
    return true;
  }

  function mergeSummaryArray(meta, rowsByFile, ctx, stats) {
    var map = new Map();
    var collapse = shouldCollapseExactDuplicates(meta, ctx);
    rowsByFile.forEach(function (entry) {
      asArray(entry.rows).forEach(function (row, ri) {
        if (!isPlainObject(row)) return;
        var k = summaryKey(meta, row, ri);
        var existing = map.get(k);
        if (!existing) {
          var c = clone(row);
          c[SRC] = entry.file;
          c[SRC_SEEN] = clone(row);
          map.set(k, c);
          stats.outputRows++;
        } else {
          stats.overlaps++;
          if (collapse && summaryRowsEquivalent(existing[SRC_SEEN] || existing, row)) {
            stats.duplicates++;
            fillMissingFields(existing, row);
          } else {
            mergeSummaryInto(existing, row, ctx, meta.key, meta.key + '[' + k + ']', entry.file, stats, meta, collapse);
          }
        }
      });
    });
    var out = Array.from(map.values());
    sortByKeys(out, ['pos', 'rt', 'sply_ty', 'typ', 'omon']);
    out.forEach(function (row, i) {
      if (row.num !== undefined) row.num = i + 1;
    });
    return out;
  }

  function mergeSummary(meta, parts, ctx) {
    var stats = newStats(meta, parts);
    var rows = [];
    parts.forEach(function (part) { rows.push({ file: part.file.name, rows: part.value }); });
    var out = mergeSummaryArray(meta, rows, ctx, stats);
    return { value: out, stats: stats };
  }

  function mergeNested(meta, parts, ctx) {
    var stats = newStats(meta, parts);
    var rows = [];
    parts.forEach(function (part) {
      rows.push({ file: part.file.name, rows: part.value && part.value.inv });
    });
    var out = mergeSummaryArray(meta, rows, ctx, stats);
    return { value: { inv: out }, stats: stats };
  }

  function advanceKey(meta, row) {
    var parts = [normKeyPart(row.pos), normKeyPart(row.sply_ty)];
    if (meta.key === 'ata' || meta.key === 'atadja' || meta.key === 'txpda') {
      parts.push(normKeyPart(row.fy), normKeyPart(row.omon));
    }
    if (parts.every(function (p) { return p === ''; })) return '~sig' + JSON.stringify(row).length;
    return parts.join('|');
  }

  function mergeAdvance(meta, parts, ctx) {
    var stats = newStats(meta, parts);
    var map = new Map();
    parts.forEach(function (part) {
      asArray(part.value).forEach(function (row, ri) {
        if (!isPlainObject(row)) return;
        var k = advanceKey(meta, row);
        var existing = map.get(k);
        if (!existing) {
          var c = clone(row);
          c[SRC] = part.file.name;
          c[SRC_SEEN] = clone(row);
          if (!Array.isArray(c.itms)) c.itms = [];
          map.set(k, c);
          stats.outputRows++;
          stats.groups++;
        } else {
          if (shouldCollapseExactDuplicates({ kind: 'advance' }, ctx) && deepEqualIgnoring(existing[SRC_SEEN] || existing, row)) { stats.duplicates++; return; }
          var tmp = {};
          Object.keys(row).forEach(function (kk) {
            if (kk !== 'itms') tmp[kk] = row[kk];
          });
          mergeSummaryInto(existing, tmp, ctx, meta.key, meta.key + '[' + k + ']', part.file.name, stats, meta);
          if (Array.isArray(row.itms)) {
            if (!Array.isArray(existing.itms)) existing.itms = [];
            var itemMap = new Map();
            existing.itms.forEach(function (it) { if (isPlainObject(it)) itemMap.set(normKeyPart(it.rt), it); });
            row.itms.forEach(function (it) {
              if (!isPlainObject(it)) return;
              var ik = normKeyPart(it.rt);
              var found = itemMap.get(ik);
              if (!found) {
                var ci = clone(it);
                existing.itms.push(ci);
                itemMap.set(ik, ci);
                stats.filled++;
              } else {
                mergeSummaryInto(found, it, ctx, meta.key, meta.key + '[' + k + '].itms[rt=' + ik + ']', part.file.name, stats, meta);
              }
            });
          }
        }
      });
    });
    var out = Array.from(map.values());
    sortByKeys(out, ['pos', 'sply_ty']);
    out.forEach(function (row) {
      if (Array.isArray(row.itms)) sortByKeys(row.itms, ['rt']);
    });
    return { value: out, stats: stats };
  }

  function mergeHsnArray(metaLite, rowsByFile, ctx, stats, sectionLabel) {
    var map = new Map();
    var codeMap = new Map();
    function codeKey(row) { return normKeyPart(row.hsn_sc) + '|' + normKeyPart(row.rt); }
    function register(row) {
      var ck = codeKey(row);
      if (!codeMap.has(ck)) codeMap.set(ck, []);
      codeMap.get(ck).push(row);
    }
    rowsByFile.forEach(function (entry) {
      asArray(entry.rows).forEach(function (row, ri) {
        if (!isPlainObject(row)) return;
        var key = summaryKey(metaLite, row, ri);
        var existing = map.get(key);
        var hasUqc = row.uqc !== undefined && row.uqc !== '';
        if (!existing && !hasUqc) {
          var candidates = codeMap.get(codeKey(row)) || [];
          if (candidates.length === 1) existing = candidates[0];
        }
        if (!existing && hasUqc) {
          var ck = codeKey(row);
          var withoutUqc = (codeMap.get(ck) || []).filter(function (r) { return !r.uqc; });
          if (withoutUqc.length === 1) existing = withoutUqc[0];
        }
        if (!existing) {
          var c = clone(row);
          c[SRC] = entry.file;
          c[SRC_SEEN] = clone(row);
          map.set(key, c);
          register(c);
          stats.outputRows++;
          return;
        }
        var oldKey = summaryKey(metaLite, existing, 0);
        stats.overlaps++;
        if (shouldCollapseExactDuplicates(metaLite, ctx) && summaryRowsEquivalent(existing[SRC_SEEN] || existing, row)) {
          stats.duplicates++;
          fillMissingFields(existing, row);
        } else {
          mergeSummaryInto(existing, row, ctx, sectionLabel, sectionLabel + '[' + key + ']', entry.file, stats, metaLite, false);
        }
        var newKey = summaryKey(metaLite, existing, 0);
        if (oldKey !== newKey) {
          map.delete(oldKey);
          map.set(newKey, existing);
        }
      });
    });
    return Array.from(map.values());
  }

  function mergeHsn(meta, parts, ctx) {
    var stats = newStats(meta, parts);
    var out = {};
    var any = false;
    ['hsn_b2b', 'hsn_b2c', 'data'].forEach(function (arrKey) {
      var rows = [];
      parts.forEach(function (part) {
        var v = part.value;
        if (isPlainObject(v) && Array.isArray(v[arrKey])) rows.push({ file: part.file.name, rows: v[arrKey] });
      });
      if (!rows.length) return;
      var merged = mergeHsnArray(
        { key: meta.key, keyFields: ['hsn_sc', 'rt', 'uqc'] },
        rows,
        ctx,
        stats,
        meta.key
      );
      merged.forEach(function (row, i) {
        row.num = i + 1;
        if (row.qty === undefined) row.qty = 0;
      });
      sortByKeys(merged, ['hsn_sc', 'rt', 'uqc']);
      merged.forEach(function (row, i) { row.num = i + 1; });
      out[arrKey] = merged;
      any = true;
    });
    return { value: any ? out : undefined, stats: stats };
  }

  function mergeDocIssue(meta, parts, ctx) {
    var stats = newStats(meta, parts);
    var map = new Map();
    parts.forEach(function (part) {
      asArray(part.value && part.value.doc_det).forEach(function (det, di) {
        if (!isPlainObject(det)) return;
        var k = det.doc_num === undefined ? '~doc' + di : String(det.doc_num);
        var existing = map.get(k);
        if (!existing) {
          existing = { doc_num: det.doc_num, docs: [] };
          map.set(k, existing);
          stats.groups++;
        }
        if (!Array.isArray(existing.docs)) existing.docs = [];
        mergeDocSeries(existing, det, ctx, meta.key, meta.key + '[doc_num=' + k + ']', part.file.name, stats);
      });
    });
    var out = Array.from(map.values());
    stats.outputRows = out.reduce(function (n, det) { return n + asArray(det.docs).length; }, 0);
    out.forEach(function (det) {
      det.docs.sort(function (a, b) {
        return String(a.from).localeCompare(String(b.from), undefined, { numeric: true });
      });
      det.docs.forEach(function (row, i) { row.num = i + 1; });
    });
    out.sort(function (a, b) {
      return String(a.doc_num).localeCompare(String(b.doc_num), undefined, { numeric: true });
    });
    return { value: out.length ? { doc_det: out } : undefined, stats: stats };
  }

  function genericKey(meta, row, index) {
    if (meta.keyFields && meta.keyFields.length) {
      return summaryKey(meta, row, index);
    }
    var parts = [];
    Object.keys(row).sort().forEach(function (k) {
      if (typeof row[k] === 'string' || typeof row[k] === 'number') {
        if (['etin', 'ctin', 'pos', 'rt', 'sup_type', 'typ', 'doc_num', 'doc_dt', 'nt_num', 'nt_dt'].indexOf(k) !== -1) {
          parts.push(k + '=' + normKeyPart(row[k]));
        }
      }
    });
    return parts.length ? parts.join('|') : '~sig' + index;
  }

  function mergeGeneric(meta, parts, ctx) {
    var stats = newStats(meta, parts);
    var values = parts.map(function (p) { return p.value; }).filter(function (v) { return v !== undefined; });

    var aggregateRows = meta.key === 'supeco';

    function mergeArrays(metaLite, rowsByFile) {
      var map = new Map();
      rowsByFile.forEach(function (entry) {
        asArray(entry.rows).forEach(function (row, ri) {
          if (!isPlainObject(row)) return;
          var k = genericKey(metaLite, row, ri);
          var existing = map.get(k);
          if (!existing) {
            var c = clone(row);
            c[SRC] = entry.file;
            map.set(k, c);
            stats.outputRows++;
          } else {
            stats.overlaps++;
            if (deepEqualIgnoring(existing, row)) stats.duplicates++;
            else if (aggregateRows) mergeSummaryInto(existing, row, ctx, meta.key, meta.key + '[' + k + ']', entry.file, stats, meta);
            else mergeDocInto(existing, row, ctx, meta.key, meta.key + '[' + k + ']', entry.file, stats);
          }
        });
      });
      return Array.from(map.values());
    }

    if (values.length === 1 && Array.isArray(values[0])) {
      var one = [{ file: parts[0].file.name, rows: values[0] }];
      return { value: mergeArrays(meta, one), stats: stats };
    }

    if (values.every(function (v) { return Array.isArray(v); })) {
      var rows = [];
      parts.forEach(function (p) { if (Array.isArray(p.value)) rows.push({ file: p.file.name, rows: p.value }); });
      return { value: mergeArrays(meta, rows), stats: stats };
    }

    if (values.every(function (v) { return isPlainObject(v); })) {
      var out = {};
      var allKeys = [];
      values.forEach(function (v) {
        Object.keys(v).forEach(function (k) { if (allKeys.indexOf(k) === -1) allKeys.push(k); });
      });
      allKeys.forEach(function (k) {
        var arrays = values.filter(function (v) { return Array.isArray(v[k]); });
        if (arrays.length) {
          var rows2 = [];
          values.forEach(function (v, vi) {
            if (Array.isArray(v[k])) rows2.push({ file: parts[Math.min(vi, parts.length - 1)].file.name, rows: v[k] });
          });
          out[k] = mergeArrays(meta, rows2);
        } else {
          for (var vi2 = 0; vi2 < values.length; vi2++) {
            if (values[vi2][k] !== undefined) { out[k] = clone(values[vi2][k]); break; }
          }
        }
      });
      return { value: out, stats: stats };
    }

    // Mixed shapes: keep the first, no loss is possible without a rule.
    return { value: clone(values[0]), stats: stats };
  }

  function mergeSectionValue(meta, parts, ctx) {
    switch (meta.kind) {
      case 'grouped': return mergeGrouped(meta, parts, ctx);
      case 'flat': return mergeFlat(meta, parts, ctx);
      case 'summary': return mergeSummary(meta, parts, ctx);
      case 'nested': return mergeNested(meta, parts, ctx);
      case 'advance': return mergeAdvance(meta, parts, ctx);
      case 'hsn': return mergeHsn(meta, parts, ctx);
      case 'doc': return mergeDocIssue(meta, parts, ctx);
      default: return mergeGeneric(meta, parts, ctx);
    }
  }

  // ---------------------------------------------------------------------------
  // Identity, defaults, canonical output
  // ---------------------------------------------------------------------------

  function resolveIdentity(perFile, options) {
    options = options || {};
    var gstinCounts = {};
    var fpCounts = {};
    var gtValues = [];
    var curGtValues = [];
    var versions = [];
    var conflicts = [];

    perFile.forEach(function (f) {
      if (f.gstin) gstinCounts[f.gstin] = (gstinCounts[f.gstin] || 0) + 1;
      if (f.fp) fpCounts[f.fp] = (fpCounts[f.fp] || 0) + 1;
      if (f.gt !== null && f.gt !== undefined) gtValues.push(f.gt);
      if (f.curGt !== null && f.curGt !== undefined) curGtValues.push(f.curGt);
      if (f.version) versions.push(f.version);
    });

    var gstinList = Object.keys(gstinCounts);
    var fpList = Object.keys(fpCounts);
    var gstinConflict = gstinList.length > 1;
    var fpConflict = fpList.length > 1;

    // Two very different mistakes look similar and must not be treated alike.
    //
    //   Several GSTINs  -> the user is probably merging two different clients.
    //                     That can never be one return. Block, loudly.
    //   One GSTIN, several months -> probably summing months to reach a quarter
    //                     or a corrected filing. The return period must then be
    //                     the LATEST month, not the first file's, so propose it
    //                     and make the user confirm.
    var periods = fpList.map(function (f) { return { fp: f, label: fpLabel(f), sort: fpSortKey(f) }; })
      .sort(function (a, b) { return a.sort - b.sort; });
    var latestPeriod = periods.length ? periods[periods.length - 1] : null;

    var gstinConflictInfo = null;
    var periodConflictInfo = null;

    if (gstinConflict) {
      var perGstin = {};
      perFile.forEach(function (f) {
        if (!f.gstin) return;
        if (!perGstin[f.gstin]) perGstin[f.gstin] = [];
        if (perGstin[f.gstin].indexOf(f.name) === -1) perGstin[f.gstin].push(f.name);
      });
      gstinConflictInfo = {
        gstins: gstinList,
        filesByGstin: perGstin,
        message: 'These files belong to ' + gstinList.length + ' different GSTINs (' + gstinList.join(', ') + '). ' +
          'A GST return can only be filed for one GSTIN, so this is very likely two different clients. ' +
          'If you meant to combine them, split them: one return per GSTIN.'
      };
      conflicts.push({ field: 'gstin', message: gstinConflictInfo.message, values: gstinList });
    }

    if (fpConflict && !gstinConflict) {
      periodConflictInfo = {
        periods: periods.map(function (x) { return x.fp; }),
        labels: periods.map(function (x) { return x.label; }),
        proposed: latestPeriod ? latestPeriod.fp : null,
        proposedLabel: latestPeriod ? latestPeriod.label : null,
        earliestLabel: periods.length ? periods[0].label : null,
        message: 'These files carry ' + periods.length + ' different return periods (' +
          periods.map(function (x) { return x.label; }).join(', ') + ') for the same GSTIN. ' +
          'If you are combining months to cover a quarter or a corrected filing, the return period should be the latest one, ' +
          (latestPeriod ? latestPeriod.label : '') + '. Confirm this before filing.'
      };
      conflicts.push({ field: 'fp', message: periodConflictInfo.message, values: periodConflictInfo.periods });
    }

    var gstin = options.gstin || gstinList[0] || '';
    // With several periods for one GSTIN, default to the latest month, not the
    // order the files happened to arrive in.
    var fp = options.fp || (periodConflictInfo && !gstinConflict ? periodConflictInfo.proposed : (fpList[0] || ''));

    if (!gstin) {
      conflicts.push({ field: 'gstin', message: 'No supplier GSTIN was found in the input files. Enter one above.', values: [] });
    }
    if (!fp) {
      conflicts.push({ field: 'fp', message: 'No return period was found in the input files. Enter one above.', values: [] });
    }

    if (gstinConflict && !options.gstin) {
      conflicts.push({ field: 'gstin', message: 'Choose which GSTIN the merged return should carry.', values: gstinList });
    }
    // Several periods for one GSTIN: the default (latest month) is only used
    // once the user confirms it.
    var periodConfirmed = !fpConflict || !!options.periodConfirmed || !!options.fp;
    if (fpConflict && !options.fp && !options.periodConfirmed) {
      conflicts.push({ field: 'fp', message: 'Confirm the return period: ' + (latestPeriod ? latestPeriod.label : '') + ' (latest of the files).', values: fpList });
    }

    versions.sort(function (a, b) { return versionRank(a) - versionRank(b); });
    var version = options.version || versions[versions.length - 1] || C.DEFAULT_VERSION;

    var gt = gtValues.length ? Math.max.apply(null, gtValues) : null;
    var curGt = curGtValues.length ? Math.max.apply(null, curGtValues) : null;
    if (gtValues.length > 1 && new Set(gtValues).size > 1) {
      conflicts.push({ field: 'gt', message: 'Different aggregate turnover values found; the highest was kept.', values: gtValues });
    }
    if (curGtValues.length > 1 && new Set(curGtValues).size > 1) {
      conflicts.push({ field: 'cur_gt', message: 'Different current turnover values found; the highest was kept.', values: curGtValues });
    }

    return {
      gstin: gstin,
      fp: fp,
      version: version,
      gt: gt,
      curGt: curGt,
      gstinOptions: gstinList,
      fpOptions: fpList,
      gstinList: gstinList,
      fpList: fpList,
      conflicts: conflicts,
      gstinConflict: gstinConflictInfo,
      periodConflict: periodConflictInfo,
      periodConfirmed: periodConfirmed,
      blocking: !gstin || !fp || (gstinConflict && !options.gstin) || (fpConflict && !options.fp && !options.periodConfirmed)
    };
  }

  // MMYYYY -> sortable number.
  function fpSortKey(fp) {
    var m = /^(0[1-9]|1[0-2])([0-9]{4})$/.exec(String(fp || ''));
    if (!m) return 0;
    return Number(m[2]) * 100 + Number(m[1]);
  }

  function versionRank(v) {
    var m = /^GST[ _-]?([0-9]+)\.([0-9]+)(?:\.([0-9]+))?/i.exec(String(v || ''));
    if (!m) return -1;
    return Number(m[1]) * 1000000 + Number(m[2]) * 1000 + Number(m[3] || 0);
  }

  function deriveLineTotal(obj) {
    if (!Array.isArray(obj.itms) || !obj.itms.length) return null;
    var sum = 0;
    var any = false;
    obj.itms.forEach(function (item) {
      var d = item && item.itm_det;
      if (!d) return;
      any = true;
      sum += numOrZero(d.txval) + numOrZero(d.iamt) + numOrZero(d.camt) + numOrZero(d.samt) + numOrZero(d.csamt);
    });
    return any ? round2(sum) : null;
  }

  function applyDefaults(doc, ctx) {
    var def = ctx.defaults;
    var inf = ctx.inferred;

    function note(list, path, message) {
      if (list.length < 500) list.push({ path: path, message: message });
    }

    function defaultDocument(obj, path, opts) {
      if (!isPlainObject(obj)) return;
      opts = opts || {};
      if (opts.posFrom && obj.pos === undefined && opts.posFrom) {
        obj.pos = String(opts.posFrom).slice(0, 2);
        note(inf, path + '.pos', 'Place of supply inferred from the recipient GSTIN.');
      }
      if (opts.invTyp && obj.inv_typ === undefined) {
        obj.inv_typ = 'R';
        note(def, path + '.inv_typ', 'Invoice type defaulted to R (regular).');
      }
      if (opts.rchrg && obj.rchrg === undefined) {
        obj.rchrg = 'N';
        note(def, path + '.rchrg', 'Reverse-charge flag defaulted to N.');
      }
      if (typeof obj.val !== 'number' || obj.val === 0) {
        var derived = deriveLineTotal(obj);
        if (derived !== null) {
          if (typeof obj.val !== 'number') {
            obj.val = derived;
            note(inf, path + '.val', 'Document value derived from its line items.');
          } else if (obj.val === 0 && derived > 0) {
            obj.val = derived;
            note(inf, path + '.val', 'Zero document value replaced with the line-item total.');
          }
        }
      }
    }

    function defaultItems(obj) {
      if (!isPlainObject(obj) || !Array.isArray(obj.itms)) return;
      var seen = {};
      var needs = false;
      obj.itms.forEach(function (item) {
        if (!isPlainObject(item)) return;
        if (item.num === undefined || item.num === null) needs = true;
        else if (seen[item.num]) needs = true;
        else seen[item.num] = true;
      });
      if (needs) {
        obj.itms.forEach(function (item, i) { if (isPlainObject(item)) item.num = i + 1; });
      }
    }

    asArray(doc.b2b).forEach(function (group, gi) {
      asArray(group && group.inv).forEach(function (inv, ii) {
        defaultDocument(inv, '$.b2b[' + gi + '].inv[' + ii + ']', { posFrom: group && group.ctin, invTyp: true, rchrg: true });
        defaultItems(inv);
      });
    });
    asArray(doc.b2ba).forEach(function (group, gi) {
      asArray(group && group.inv).forEach(function (inv, ii) {
        defaultDocument(inv, '$.b2ba[' + gi + '].inv[' + ii + ']', { posFrom: group && group.ctin, invTyp: true, rchrg: true });
        defaultItems(inv);
      });
    });
    asArray(doc.b2cl).forEach(function (group, gi) {
      asArray(group && group.inv).forEach(function (inv, ii) {
        defaultDocument(inv, '$.b2cl[' + gi + '].inv[' + ii + ']', {});
        defaultItems(inv);
      });
    });
    asArray(doc.b2cla).forEach(function (group, gi) {
      asArray(group && group.inv).forEach(function (inv, ii) {
        defaultDocument(inv, '$.b2cla[' + gi + '].inv[' + ii + ']', {});
        defaultItems(inv);
      });
    });
    asArray(doc.exp).forEach(function (group, gi) {
      asArray(group && group.inv).forEach(function (inv, ii) {
        defaultDocument(inv, '$.exp[' + gi + '].inv[' + ii + ']', {});
        defaultItems(inv);
      });
    });
    asArray(doc.expa).forEach(function (group, gi) {
      asArray(group && group.inv).forEach(function (inv, ii) {
        defaultDocument(inv, '$.expa[' + gi + '].inv[' + ii + ']', {});
        defaultItems(inv);
      });
    });

    ['cdnr', 'cdnra'].forEach(function (key) {
      asArray(doc[key]).forEach(function (group, gi) {
        asArray(group && group.nt).forEach(function (nt, ni) {
          defaultDocument(nt, '$.' + key + '[' + gi + '].nt[' + ni + ']', { posFrom: group && group.ctin, invTyp: true, rchrg: true });
          defaultItems(nt);
        });
      });
    });
    ['cdnur', 'cdnura'].forEach(function (key) {
      asArray(doc[key]).forEach(function (nt, ni) {
        defaultDocument(nt, '$.' + key + '[' + ni + ']', {});
        defaultItems(nt);
      });
    });

    asArray(doc.b2cs).forEach(function (row, i) {
      if (!isPlainObject(row)) return;
      if (row.typ === undefined) {
        row.typ = 'OE';
        note(def, '$.b2cs[' + i + '].typ', 'Supply type defaulted to OE (other than e-commerce).');
      }
      ['iamt', 'camt', 'samt', 'csamt'].forEach(function (k) {
        if (typeof row[k] !== 'number') { row[k] = 0; note(def, '$.b2cs[' + i + '].' + k, 'Missing tax field defaulted to 0.'); }
      });
    });
    asArray(doc.b2csa).forEach(function (row, i) {
      if (!isPlainObject(row)) return;
      if (row.typ === undefined) { row.typ = 'OE'; note(def, '$.b2csa[' + i + '].typ', 'Supply type defaulted to OE.'); }
      ['iamt', 'camt', 'samt', 'csamt'].forEach(function (k) {
        if (typeof row[k] !== 'number') { row[k] = 0; }
      });
    });

    if (doc.nil && Array.isArray(doc.nil.inv)) {
      doc.nil.inv.forEach(function (row, i) {
        if (!isPlainObject(row)) return;
        ['nil_amt', 'expt_amt', 'ngsup_amt'].forEach(function (k) {
          if (typeof row[k] !== 'number') { row[k] = 0; note(def, '$.nil.inv[' + i + '].' + k, 'Missing amount defaulted to 0.'); }
        });
      });
    }

    var supplierState = typeof doc.gstin === 'string' ? doc.gstin.slice(0, 2) : '';
    ['at', 'atadj', 'ata', 'atadja', 'txpd', 'txpda'].forEach(function (key) {
      asArray(doc[key]).forEach(function (row, i) {
        if (!isPlainObject(row)) return;
        if (row.sply_ty === undefined && row.pos) {
          row.sply_ty = row.pos === supplierState ? 'INTRA' : 'INTER';
          note(inf, '$.' + key + '[' + i + '].sply_ty', 'Supply type inferred from the place of supply.');
        }
        asArray(row.itms).forEach(function (item, ii) {
          if (!isPlainObject(item)) return;
          ['iamt', 'camt', 'samt', 'csamt'].forEach(function (k) {
            if (typeof item[k] !== 'number') item[k] = 0;
          });
          if (typeof item.ad_amt !== 'number') {
            note(def, '$.' + key + '[' + i + '].itms[' + ii + '].ad_amt', 'Missing advance amount left as-is.');
          }
        });
      });
    });

    if (doc.hsn && isPlainObject(doc.hsn)) {
      ['hsn_b2b', 'hsn_b2c', 'data'].forEach(function (arrKey) {
        asArray(doc.hsn[arrKey]).forEach(function (row, i) {
          if (!isPlainObject(row)) return;
          var p = '$.hsn.' + arrKey + '[' + i + ']';
          if (typeof row.hsn_sc === 'number') row.hsn_sc = String(row.hsn_sc);
          if (typeof row.hsn_sc === 'string') row.hsn_sc = restoreHsnZeros(row.hsn_sc);
          if (typeof row.desc !== 'string') { row.desc = row.user_desc || ''; note(def, p + '.desc', 'Missing description defaulted to an empty string.'); }
          if (row.qty === undefined) { row.qty = 0; note(def, p + '.qty', 'Missing quantity defaulted to 0.'); }
          if (row.uqc === undefined) {
            row.uqc = /^99/.test(String(row.hsn_sc || '')) ? 'NA' : 'OTH';
            note(def, p + '.uqc', 'Missing UQC defaulted to ' + row.uqc + '.');
          }
          row.num = i + 1;
        });
      });
    }
  }

  function renumberOutput(doc) {
    SECTIONS.forEach(function (meta) {
      var value = doc[meta.key];
      if (value === undefined) return;
      if (meta.kind === 'grouped') {
        asArray(value).forEach(function (group) {
          asArray(group[meta.childProp]).forEach(function (child) {
            if (Array.isArray(child.itms)) {
              var seen = {};
              var needs = false;
              child.itms.forEach(function (item) {
                if (!item || item.num === undefined || seen[item.num]) needs = true;
                else seen[item.num] = true;
              });
              if (needs) child.itms.forEach(function (item, i) { if (item) item.num = i + 1; });
            }
          });
        });
      } else if (meta.kind === 'flat') {
        asArray(value).forEach(function (row) {
          if (Array.isArray(row.itms)) {
            var seen2 = Object.create(null);
            var needs2 = false;
            row.itms.forEach(function (item) {
              if (!item || item.num === undefined || seen2[item.num]) needs2 = true;
              else seen2[item.num] = true;
            });
            if (needs2) row.itms.forEach(function (item, i) { if (item) item.num = i + 1; });
          }
        });
      }
    });
    if (doc.doc_issue && Array.isArray(doc.doc_issue.doc_det)) {
      doc.doc_issue.doc_det.forEach(function (det) {
        if (!Array.isArray(det.docs)) return;
        det.docs.forEach(function (row) {
          if (!isPlainObject(row)) return;
          if (typeof row.net_issue !== 'number') {
            row.net_issue = Math.max(0, numOrZero(row.totnum) - numOrZero(row.cancel));
            note(def, '$.doc_issue', 'net_issue derived as totnum - cancel.');
          }
        });
        det.docs.sort(function (a, b) {
          return String(a.from).localeCompare(String(b.from), undefined, { numeric: true });
        });
        det.docs.forEach(function (row, i) { row.num = i + 1; });
      });
    }
  }

  var KEY_ORDER = [
    'gstin', 'fp', 'version', 'hash', 'gt', 'cur_gt', 'filing_typ',
    'ctin', 'cfs', 'cfs3b', 'exp_typ', 'pos', 'inum', 'idt', 'oidt', 'oinum',
    'val', 'rchrg', 'inv_typ', 'etin', 'diff_percent', 'irn', 'irngendate', 'srctyp', 'opd',
    'ntty', 'nt_num', 'nt_dt', 'ont_num', 'ont_dt', 'typ', 'rsn', 'p_gst',
    'sply_ty', 'rt', 'txval', 'iamt', 'camt', 'samt', 'csamt',
    'num', 'itm_det', 'hsn_sc', 'desc', 'user_desc', 'uqc', 'qty', 'ad_amt',
    'from', 'to', 'totnum', 'cancel', 'net_issue', 'doc_num', 'docs',
    'inv', 'nt', 'itms'
  ];
  var KEY_INDEX = KEY_ORDER.reduce(function (m, k, i) { m[k] = i; return m; }, {});

  function sortKeysDeep(value) {
    if (Array.isArray(value)) {
      for (var i = 0; i < value.length; i++) value[i] = sortKeysDeep(value[i]);
      return value;
    }
    if (!isPlainObject(value)) return value;
    var keys = Object.keys(value).sort(function (a, b) {
      var ai = KEY_INDEX[a] === undefined ? 1000 : KEY_INDEX[a];
      var bi = KEY_INDEX[b] === undefined ? 1000 : KEY_INDEX[b];
      if (ai !== bi) return ai - bi;
      return a.localeCompare(b);
    });
    var out = {};
    keys.forEach(function (k) { out[k] = sortKeysDeep(value[k]); });
    return out;
  }

  function stripSeenTags(value) {
    if (Array.isArray(value)) { value.forEach(stripSeenTags); return value; }
    if (!isPlainObject(value)) return value;
    if (value[SRC_SEEN] !== undefined) delete value[SRC_SEEN];
    Object.keys(value).forEach(function (k) { stripSeenTags(value[k]); });
    return value;
  }

  function orderDocument(doc) {
    var out = {};
    ROOT_ORDER.forEach(function (key) {
      if (doc[key] !== undefined && doc[key] !== null) out[key] = doc[key];
    });
    Object.keys(doc).forEach(function (key) {
      if (out[key] === undefined && key !== SRC) out[key] = doc[key];
    });
    return out;
  }

  function finaliseOutput(merged, identity, options, ctx) {
    var out = {};
    out.gstin = options.gstin || identity.gstin || '';
    out.fp = options.fp || identity.fp || '';
    out.version = options.version || identity.version || C.DEFAULT_VERSION;
    out.hash = 'hash';
    if (identity.gt !== null && identity.gt !== undefined) out.gt = identity.gt;
    if (identity.curGt !== null && identity.curGt !== undefined) out.cur_gt = identity.curGt;

    SECTIONS.forEach(function (meta) {
      if (merged[meta.key] !== undefined) out[meta.key] = merged[meta.key];
    });

    stripSeenTags(out);
    ['b2b', 'b2ba', 'b2cl', 'b2cla', 'exp', 'expa', 'cdnr', 'cdnra'].forEach(function (key) {
      if (!Array.isArray(out[key])) return;
      var meta = SECTION_BY_KEY[key];
      if (!meta) return;
      out[key] = out[key].filter(function (g) {
        return !isPlainObject(g) || (Array.isArray(g[meta.childProp]) && g[meta.childProp].length > 0);
      });
    });
    applyDefaults(out, ctx);
    renumberOutput(out);

    var droppedNonSchema = [];
    if (Array.isArray(out.b2b)) out.b2b.forEach(function (g) { (g.inv || []).forEach(function (inv) { if (Array.isArray(inv.itms)) inv.itms.sort(function (a, b) { return (a.num || 0) - (b.num || 0); }); }); });
    if (options.strict !== false) {
      out = pruneToSchema(out, SCHEMA, SCHEMA, '', droppedNonSchema);
    }
    out = sortKeysDeep(out);
    out = orderDocument(out);

    ctx.droppedNonSchema = droppedNonSchema;
    return out;
  }


  // ---------------------------------------------------------------------------
  // Cross-section checks: HSN length, document coverage, reconciliation,
  // duplicate documents. Controlled by options.checks.
  // ---------------------------------------------------------------------------

  function defaultChecks(options) {
    var c = (options && options.checks) || {};
    return {
      hsnMerge: c.hsnMerge === true,
      sanitise: c.sanitise === true,
      hsn: c.hsn !== false,
      hsnRate: c.hsnRate !== false,
      documents: c.documents !== false,
      reconcile: c.reconcile !== false,
      duplicates: c.duplicates !== false
    };
  }

  // Merge settings that are not per-check switches. skipBlank and
  // flipNegatives both default to false; flipNegatives is a user choice that
  // changes filed values, never a correction.
  function mergeOptions(options) {
    options = options || {};
    return {
      skipBlank: options.skipBlank === true,
      flipNegatives: options.flipNegatives === true
    };
  }

  // Sums the money heads of one ledger section for the HSN reconciliation.
  // Values are coerced with numOrZero because a merged file mixes JSON numbers
  // and numeric strings ("1234.56") and a strict typeof check silently drops
  // the string half of either. Invoice value is only taken from document-level
  // rows (invoices, credit / debit notes) so item rows cannot double-count it.
  function sumTaxOf(value) {
    var o = { taxable: 0, igst: 0, cgst: 0, sgst: 0, cess: 0, invoiceValue: 0, documents: 0 };
    walkObjects(value, function (obj) {
      o.taxable += numOrZero(obj.txval);
      o.igst += numOrZero(obj.iamt);
      o.cgst += numOrZero(obj.camt);
      o.sgst += numOrZero(obj.samt);
      o.cess += numOrZero(obj.csamt);
      if (obj.inum !== undefined || obj.nt_num !== undefined) {
        o.invoiceValue += numOrZero(obj.val);
        o.documents += 1;
      }
    }, '');
    return o;
  }

  function hsnRequiredLength(turnover) {
    if (!turnover) return null;
    var n = Number(turnover);
    if (!isFinite(n) || n <= 0) return null;
    if (n > 50000000) return 6;
    if (n > 15000000) return 4;
    return null;
  }

  // ---------------------------------------------------------------------------
  // Rate check for one HSN/SAC summary row
  //
  // The source document is the invoice, so an HSN row is valid only if its
  // taxable value and rate reproduce its own tax heads:
  //
  //   1. IGST only        : IGST      == taxable * rate
  //   2. CGST/SGST only   : CGST+SGST == taxable * rate (each == taxable*rate/2)
  //   3. both together    : IGST/rate      -> the taxable taxed inter-state
  //                         taxable - that -> the taxable taxed intra-state
  //                         rate/2 on each of the two CGST/SGST halves
  //      and the two amounts must add back to the total taxable.
  //
  // A row that carries all three heads applies the rate twice over: the IGST
  // covers its own taxable, and CGST/SGST cover theirs again. Case 3 is the
  // usual place a penny or two slips, so its CGST/SGST gap is reported as the
  // specific finding to look at.
  // ---------------------------------------------------------------------------
  function checkHsnRate(row) {
    var txval = numOrZero(row && row.txval);
    var rate = numOrZero(row && row.rt);
    var igst = numOrZero(row && row.iamt);
    var cgst = numOrZero(row && row.camt);
    var sgst = numOrZero(row && row.samt);
    var cess = numOrZero(row && row.csamt);
    var out = {
      ok: true,
      mode: 'none',
      taxable: round2(txval),
      rate: rate,
      igst: round2(igst),
      cgst: round2(cgst),
      sgst: round2(sgst),
      cess: round2(cess),
      // what the heads should have been
      expectIgst: 0,
      expectCgst: 0,
      expectSgst: 0,
      // severity: 'error' blocks, 'warning' is listed to look at
      severity: 'ok',
      // differences (given - expected)
      diffIgst: 0,
      diffCgst: 0,
      diffSgst: 0,
      failures: [],
      cgstSgstGap: false,
      igstTaxable: null,
      cgstSgstTaxable: null
    };

    if (!(rate > 0)) {
      // A nil / exempt row carries no tax by definition; only flag tax on it.
      if (txval > 0 && igst + cgst + sgst === 0) {
        out.severity = 'warning';
        out.failures.push('Row has a taxable value of ' + out.taxable + ' but a nil rate and no tax.');
      }
      if (txval === 0 && igst + cgst + sgst > 0) {
        out.ok = false;
        out.severity = 'error';
        out.mode = 'invalid';
        out.failures.push('Tax charged on a row with no taxable value and no rate.');
      }
      return out;
    }

    var hasIgst = igst !== 0;
    var hasCgstSgst = cgst !== 0 || sgst !== 0;
    // Tolerance is in paise, not a percentage: a rounding slip in a summary
    // row is a paisa or two per figure, never a share of a crore. A percentage
    // tolerance would let a 97-rupee error through on a large row.
    var tol = function () { return 0.5; };

    if (hasIgst && !hasCgstSgst) {
      out.mode = 'igst';
      out.expectIgst = round2(txval * rate / 100);
      out.diffIgst = round2(igst - out.expectIgst);
      if (Math.abs(out.diffIgst) > tol(out.expectIgst)) {
        out.ok = false;
        out.severity = 'error';
        out.failures.push('IGST ' + out.igst + ' does not equal taxable x rate (' + out.expectIgst + ').');
      }
      return out;
    }

    if (!hasIgst && hasCgstSgst) {
      out.mode = 'cgst_sgst';
      var half = txval * rate / 200;
      out.expectCgst = round2(half);
      out.expectSgst = round2(half);
      out.diffCgst = round2(cgst - out.expectCgst);
      out.diffSgst = round2(sgst - out.expectSgst);
      if (Math.abs(out.diffCgst) > tol(out.expectCgst) || Math.abs(out.diffSgst) > tol(out.expectSgst)) {
        out.ok = false;
        var total = round2(cgst + sgst);
        var want = round2(txval * rate / 100);
        out.severity = 'error';
        if (Math.abs(round2(total - want)) > tol(want)) {
          out.failures.push('CGST+SGST ' + total + ' does not equal taxable x rate (' + want + ').');
        } else {
          out.failures.push('CGST ' + out.cgst + ' and SGST ' + out.sgst + ' are not equal halves of ' + want + '.');
        }
      }
      return out;
    }

    if (hasIgst && hasCgstSgst) {
      out.mode = 'mixed';
      // 1. How much of the taxable was taxed inter-state, at the full rate?
      out.igstTaxable = round2(igst / (rate / 100));
      // 2. The rest was taxed intra-state, at half the rate on each of the two.
      out.cgstSgstTaxable = round2(txval - out.igstTaxable);
      var halfRate = rate / 200;
      out.expectCgst = round2(out.cgstSgstTaxable * halfRate);
      out.expectSgst = round2(out.cgstSgstTaxable * halfRate);
      out.diffCgst = round2(cgst - out.expectCgst);
      out.diffSgst = round2(sgst - out.expectSgst);
      out.expectIgst = round2(txval * rate / 100);

      // The inter-state part must not exceed the taxable value.
      if (out.igstTaxable > txval + tol(txval)) {
        out.ok = false;
        out.severity = 'error';
        out.failures.push('IGST ' + out.igst + ' implies ' + out.igstTaxable +
          ' taxable at ' + rate + '%, which is more than the row taxable ' + out.taxable + '.');
        out.cgstSgstGap = true;
        return out;
      }
      // IGST itself is the rate on the inter-state slice, so it is consistent
      // by construction; what can be wrong is the CGST/SGST pair. Report the
      // gap whenever it is not exactly zero: a row that mixes heads is the one
      // place a summary drifts from its invoices, and the user asked to see
      // that drift even when it is only paise. Only a gap beyond tolerance is
      // a hard failure.
      var gapCgst = Math.abs(out.diffCgst);
      var gapSgst = Math.abs(out.diffSgst);
      if (gapCgst > 0.0000001 || gapSgst > 0.0000001) {
        out.cgstSgstGap = true;
        var msg = 'CGST/SGST gap: on the remaining taxable ' + out.cgstSgstTaxable +
          ' at ' + (rate / 2) + '%, expected CGST ' + out.expectCgst + ' and SGST ' + out.expectSgst +
          ', given ' + out.cgst + ' and ' + out.sgst +
          ' (CGST ' + (out.diffCgst > 0 ? '+' : '') + out.diffCgst +
          ', SGST ' + (out.diffSgst > 0 ? '+' : '') + out.diffSgst + ').';
        out.severity = 'warning';
        if (gapCgst > tol() || gapSgst > tol()) {
          out.ok = false;
          out.severity = 'error';
          msg += ' Larger than rounding allows for a summary row.';
        } else {
          msg += ' Within rounding for a summary row; worth a glance, not a defect.';
        }
        out.failures.push(msg);
      }
      return out;
    }

    // No tax heads at all on a rated row: only worth flagging if the rate
    // implies tax should have been charged.
    out.mode = 'none';
    out.expectIgst = round2(txval * rate / 100);
    if (out.expectIgst > 0.5) {
      // No heads at all on a rated row: the tax is missing, which is a
      // finding but not a contradiction, so it is listed to check.
      out.severity = 'warning';
      out.failures.push('No tax on a row of ' + out.taxable + ' at ' + rate + '%.');
    }
    return out;
  }

  // ---------------------------------------------------------------------------
  // Combine HSN rows that share a code within one table
  //
  // GSTN allows one summary line per HSN/SAC per B2B / B2C split. A file often
  // arrives split by unit of measure (the same code as NOS in one row and SET
  // in another), which is two lines for one code. The code is the key here;
  // values are added and the rate, which must agree, is kept.
  //
  // Rows with the same code but different rates are NOT combined: the rate is
  // part of the tax, and adding 5% and 18% turnover would be wrong. Those are
  // reported so the user can decide.
  // ---------------------------------------------------------------------------
  var HSN_TABLES = ['hsn_b2b', 'hsn_b2c', 'data'];
  var HSN_ADD_FIELDS = ['txval', 'qty', 'iamt', 'camt', 'samt', 'csamt', 'ad_amt'];

  // ---------------------------------------------------------------------------
  // Sanitise free text and amount fields
  //
  // The portal and the third-party validators choke on characters that carry no
  // meaning in a return: a colon inside a description makes one validator
  // reject the whole file as malformed JSON, and amounts pasted out of a
  // spreadsheet arrive as "1,234.56" or "₹1,234.56". Allow letters, digits,
  // space and only - / \\ . as punctuation; everything else is removed (with
  // its following space, so "V BELT: 106" becomes "V BELT 106" not "V BELT ").
  // ---------------------------------------------------------------------------
  var SANITISE_KEEP = /[A-Za-z0-9 \-/.\\]/;
  var SANITISE_TEXT_FIELDS = ['desc', 'user_desc', 'ntty', 'inv_typ', 'sply_ty', 'uqc', 'exp_typ'];
  var SANITISE_AMOUNT_FIELDS = ['txval', 'val', 'iamt', 'camt', 'samt', 'csamt', 'qty', 'ad_amt',
    'diff_percent', 'nil_amt', 'expt_amt', 'ngsup_amt', 'suppval', 'igst', 'cgst', 'sgst', 'cess'];

  function sanitiseText(value) {
    // Replace each disallowed character with a space, then collapse runs, so a
    // word separator is never lost: "V BELT: 106" -> "V BELT 106", and
    // "A-B_C" -> "A-B C" while "A-B/C" keeps its allowed punctuation.
    var text = String(value).replace(/[^A-Za-z0-9 \-/.\\]+/g, ' ');
    return text.replace(/\s+/g, ' ').trim();
  }

  // "1,234.56", "₹1,234.56", " 1234.56 " -> 1234.56. Anything that is not a
  // number after cleaning is left as it was, so the schema can report it.
  function sanitiseAmount(value) {
    if (typeof value === 'number') return value;
    if (typeof value !== 'string') return value;
    var cleaned = value.replace(/[^0-9.\-+]/g, '');
    if (!/^[-+]?[0-9]*\.?[0-9]+$/.test(cleaned)) return value;
    var n = Number(cleaned);
    return isFinite(n) ? n : value;
  }

  function sanitiseOutput(output, on) {
    var result = { enabled: !!on, count: 0, rows: [] };
    if (!on || !isPlainObject(output)) return result;
    function note(path, field, was, now) {
      result.count += 1;
      if (result.rows.length < 200) result.rows.push({ path: path, field: field, was: was, now: now });
    }
    function walk(node, path) {
      if (Array.isArray(node)) {
        node.forEach(function (child, i) { walk(child, path + '[' + i + ']'); });
        return;
      }
      if (!isPlainObject(node)) return;
      Object.keys(node).forEach(function (k) {
        var v = node[k];
        var childPath = path + '.' + k;
        if (isPlainObject(v) || Array.isArray(v)) { walk(v, childPath); return; }
        if (SANITISE_TEXT_FIELDS.indexOf(k) !== -1 && typeof v === 'string' && v !== '') {
          var t = sanitiseText(v);
          if (t !== v) { node[k] = t; note(childPath, k, v, t); }
          return;
        }
        if (SANITISE_AMOUNT_FIELDS.indexOf(k) !== -1) {
          var a = sanitiseAmount(v);
          if (a !== v) { node[k] = a; note(childPath, k, v, a); }
        }
      });
    }
    walk(output, '$');
    return result;
  }

  function mergeHsnByCode(checks, output) {
    var result = { enabled: checks === true, count: 0, removed: 0, tables: [], blocked: [] };
    if (!checks || !output.hsn || !isPlainObject(output.hsn)) return result;

    HSN_TABLES.forEach(function (tbl) {
      var rows = asArray(output.hsn[tbl]);
      if (rows.length < 2) {
        if (rows.length) result.tables.push({ table: tbl, before: rows.length, after: rows.length, merged: 0 });
        return;
      }
      // Group by code AND rate: the rate is part of the tax, so 5% and 18%
      // turnover must never be added together. Rows sharing a code at the
      // same rate are one line.
      var byKey = new Map();
      var seenCodeRates = Object.create(null);
      var slots = [];
      rows.forEach(function (row) {
        if (!isPlainObject(row)) { slots.push({ row: row }); return; }
        var code = row.hsn_sc === undefined || row.hsn_sc === null ? '' : String(row.hsn_sc).trim();
        // A blank code is not a key; two blank rows are not the same thing.
        if (!code) { slots.push({ row: row }); return; }
        var key = code + '|' + normKeyPart(row.rt);
        if (!byKey.has(key)) { byKey.set(key, { code: code, rate: numOrZero(row.rt), rows: [] }); slots.push({ key: key }); }
        byKey.get(key).rows.push(row);
        seenCodeRates[code] = seenCodeRates[code] || {};
        seenCodeRates[code][numOrZero(row.rt)] = true;
      });

      var out = [];
      slots.forEach(function (slot) {
        if (!slot || !slot.key) { out.push(slot.row); return; }
        var group = byKey.get(slot.key);
        if (group.rows.length === 1) { out.push(group.rows[0]); return; }
        var mergedRow = clone(group.rows[0]);
        HSN_ADD_FIELDS.forEach(function (f) {
          // Sum the values exactly as they stand and round once, at the end.
          // Rounding each value first (or in paise per step) would change the
          // total whenever a row carried more than two decimals, and the
          // reconciliation ties to that total.
          var total = 0;
          var any = false;
          group.rows.forEach(function (r) {
            if (r[f] !== undefined && r[f] !== null && r[f] !== '') any = true;
            total += numOrZero(r[f]);
          });
          // No rounding: the merge itself keeps values exactly as given, and
          // rounding here would make the combined total differ from the sum of
          // the rows it replaced, which the reconciliation ties to.
          if (any) mergedRow[f] = total;
        });
        ['desc', 'user_desc'].forEach(function (f) {
          if (mergedRow[f] !== undefined && String(mergedRow[f]).trim() !== '') return;
          var found = group.rows.map(function (r) { return r[f]; })
            .filter(function (v) { return v && String(v).trim() !== ''; })[0];
          if (found !== undefined) mergedRow[f] = found;
        });
        out.push(mergedRow);
        result.count += 1;
        result.removed += group.rows.length - 1;
      });

      // A code split across rates still has more than one line. Say so: the
      // rows cannot be combined by code alone without changing the tax.
      Object.keys(seenCodeRates).forEach(function (code) {
        var rates = Object.keys(seenCodeRates[code]).map(Number).sort(function (a, b) { return a - b; });
        if (rates.length > 1) result.blocked.push({ table: tbl, code: code, rates: rates });
      });

      // Renumber num serially, as GSTN expects.
      out.forEach(function (row, i) { if (isPlainObject(row) && row.num !== undefined) row.num = i + 1; });
      output.hsn[tbl] = out;
      result.tables.push({ table: tbl, before: rows.length, after: out.length, merged: rows.length - out.length });
    });
    return result;
  }

  function checkHsnRates(output) {
    var rows = [];
    var list = [];
    if (output.hsn && isPlainObject(output.hsn)) {
      ['hsn_b2b', 'hsn_b2c', 'data'].forEach(function (arrKey) {
        asArray(output.hsn[arrKey]).forEach(function (row, i) {
          if (!isPlainObject(row)) return;
          rows.push(1);
          var r = checkHsnRate(row);
          if (r.ok && r.severity !== 'warning') return;
          list.push({
            severity: r.severity,
            table: arrKey,
            index: i,
            path: '$.hsn.' + arrKey + '[' + i + ']',
            code: row.hsn_sc === undefined || row.hsn_sc === null ? '' : String(row.hsn_sc),
            uqc: row.uqc || '',
            desc: row.desc || row.user_desc || '',
            mode: r.mode,
            cgstSgstGap: r.cgstSgstGap,
            taxable: r.taxable,
            rate: r.rate,
            igst: r.igst, cgst: r.cgst, sgst: r.sgst, cess: r.cess,
            expectIgst: r.expectIgst,
            expectCgst: r.expectCgst,
            expectSgst: r.expectSgst,
            diffIgst: r.diffIgst,
            diffCgst: r.diffCgst,
            diffSgst: r.diffSgst,
            igstTaxable: r.igstTaxable,
            cgstSgstTaxable: r.cgstSgstTaxable,
            failures: r.failures
          });
        });
      });
    }
    return {
      scanned: rows.length,
      rows: list,
      count: list.length,
      errorCount: list.filter(function (x) { return x.severity === 'error'; }).length,
      warningCount: list.filter(function (x) { return x.severity === 'warning'; }).length
    };
  }

  function checkHsn(checks, options, output) {
    var turnover = options && options.turnover ? Number(options.turnover) : null;
    if (!isFinite(turnover) || turnover <= 0) turnover = null;
    var above = !!(options && options.above5Cr === true);
    var required = above ? 6 : (turnover ? hsnRequiredLength(turnover) : null);
    var result = {
      enabled: checks.hsn,
      above5Cr: above,
      turnover: turnover,
      requiredLength: required,
      scanned: 0,
      invalid: [],
      invalidCount: 0
    };
    if (!checks.hsn || !required) return result;
    if (output.hsn && isPlainObject(output.hsn)) {
      ['hsn_b2b', 'hsn_b2c', 'data'].forEach(function (arrKey) {
        asArray(output.hsn[arrKey]).forEach(function (row, i) {
          if (!isPlainObject(row)) return;
          result.scanned += 1;
          var code = row.hsn_sc === undefined || row.hsn_sc === null ? '' : String(row.hsn_sc);
          if (!/^[0-9]+$/.test(code) || code.length < required) {
            result.invalidCount += 1;
            if (result.invalid.length < 300) {
              result.invalid.push({
                table: arrKey,
                index: i,
                path: '$.hsn.' + arrKey + '[' + i + '].hsn_sc',
                code: code,
                length: code.length,
                required: required,
                desc: row.desc || row.user_desc || ''
              });
            }
          }
        });
      });
    }
    return result;
  }

  function docTypeRanges(doc, docNum) {
    var out = [];
    asArray(doc && doc.doc_issue && doc.doc_issue.doc_det).forEach(function (det) {
      if (!det || Number(det.doc_num) !== docNum) return;
      asArray(det.docs).forEach(function (row) {
        if (isPlainObject(row)) out.push(row);
      });
    });
    return out;
  }

  function documentCoverage(checks, output) {
    var requirements = [
      { kind: 'b2b', keys: ['b2b', 'b2ba'], section: 'B2B invoices / amendments', what: 'B2B invoices', docNum: [1] },
      { kind: 'b2cl', keys: ['b2cl', 'b2cla'], section: 'B2C large invoices', what: 'B2C large invoices', docNum: [1, 7] },
      { kind: 'exp', keys: ['exp', 'expa'], section: 'Exports', what: 'Export invoices', docNum: [1, 8] },
      { kind: 'cdnr', keys: ['cdnr', 'cdnra'], section: 'Credit / debit notes (registered)', what: 'Credit notes', docNum: [5, 6] },
      { kind: 'cdnur', keys: ['cdnur', 'cdnura'], section: 'Credit / debit notes (unregistered)', what: 'Credit notes', docNum: [5, 6] }
    ];
    var rows = [];
    requirements.forEach(function (req) {
      var docsPresent = req.keys.some(function (k) { return output[k] !== undefined; });
      if (!docsPresent) return;
      var covered = req.docNum.some(function (num) { return docTypeRanges(output, num).length > 0; });
      rows.push({
        kind: req.kind,
        section: req.section,
        what: req.what,
        present: true,
        covered: covered,
        docNumbers: req.docNum,
        severity: covered ? 'ok' : 'warning',
        reason: covered ? 'Document ranges present' : 'Sale/note data exists but the document summary (Table 13) has no range for this document type.'
      });
    });
    return { enabled: checks.documents, missing: rows.filter(function (r) { return !r.covered; }), rows: rows };
  }

  var RECON_GROUPS = [
    {
      id: 'registered',
      label: 'Registered (B2B)',
      detail: 'B2B invoices + amendments vs the HSN/SAC B2B summary',
      ledger: ['b2b', 'b2ba', 'cdnr', 'cdnra'],
      hsn: ['hsn_b2b'],
      note: 'The HSN B2B summary should equal B2B invoices plus amendments, credit and debit notes to registered persons.'
    },
    {
      id: 'consumer',
      label: 'Consumer (B2C) and exports',
      detail: 'B2CS + amendments + unregistered notes + export invoices vs the HSN/SAC B2C summary',
      ledger: ['b2cs', 'b2csa', 'cdnur', 'cdnura', 'exp', 'expa', 'b2cl', 'b2cla'],
      hsn: ['hsn_b2c'],
      note: 'The HSN B2C summary should equal B2C summary rows, unregistered credit notes and export / B2CL invoices.'
    },
    {
      id: 'all',
      label: 'All outward supplies',
      detail: 'Every ledger section vs the complete HSN/SAC summary',
      ledger: ['b2b', 'b2ba', 'b2cl', 'b2cla', 'exp', 'expa', 'b2cs', 'b2csa', 'cdnr', 'cdnra', 'cdnur', 'cdnura'],
      hsn: ['hsn_b2b', 'hsn_b2c', 'data'],
      note: 'Total ledger taxable value should equal the total HSN summary.'
    }
  ];

  // The heads reconciled between the ledger tables and the HSN summary. The HSN
  // summary has no invoice-value column at all, so invoice value is reported
  // but marked not comparable: it can never be a reconciliation failure.
  var RECON_HEADS = [
    {
      key: 'invoiceValue',
      label: 'Invoice value',
      ledgerField: 'invoiceValue',
      notComparable: true,
      reason: 'The HSN/SAC summary carries no invoice value, so this head is shown for reference only.'
    },
    { key: 'taxable', label: 'Taxable value', ledgerField: 'taxable' },
    { key: 'igst', label: 'IGST', ledgerField: 'igst' },
    { key: 'cgst', label: 'CGST', ledgerField: 'cgst' },
    { key: 'sgst', label: 'SGST', ledgerField: 'sgst' },
    { key: 'cess', label: 'Cess', ledgerField: 'cess' }
  ];

  // The HSN summary is NET of credit notes: a credit note reverses a supply
  // already reported, so the HSN figure for the period is what remains. A
  // debit note adds to it. Summing CDNR on the same side as the invoices
  // therefore compares an unsettled ledger with a settled HSN table and
  // manufactures a difference equal to twice the notes.
  //
  // Credit notes in CDNR carry ntty 'C', debit notes 'D'. Notes in CDNUR are
  // always credit in the upload shape, so only 'D' is treated as additive.
  function noteSign(node) {
    if (!isPlainObject(node)) return 1;
    var ntty = node.ntty === undefined || node.ntty === null ? '' : String(node.ntty).toUpperCase();
    return ntty === 'C' ? -1 : 1;
  }

  // The tax lives on the line (itm_det) while ntty lives on the note that
  // holds it, so the walk must carry the sign down from the note.
  function sumSignedOf(value, signOf) {
    var o = { taxable: 0, igst: 0, cgst: 0, sgst: 0, cess: 0, invoiceValue: 0, documents: 0 };
    function walk(node, inheritedSign) {
      if (Array.isArray(node)) {
        node.forEach(function (child) { walk(child, inheritedSign); });
        return;
      }
      if (!isPlainObject(node)) return;
      // A note sets the sign for everything beneath it.
      var sign = node.ntty === undefined ? inheritedSign : signOf(node);
      if (typeof node.txval === 'number' || typeof node.iamt === 'number' ||
          typeof node.camt === 'number' || typeof node.samt === 'number' ||
          typeof node.csamt === 'number') {
        o.taxable += sign * numOrZero(node.txval);
        o.igst += sign * numOrZero(node.iamt);
        o.cgst += sign * numOrZero(node.camt);
        o.sgst += sign * numOrZero(node.samt);
        o.cess += sign * numOrZero(node.csamt);
      }
      Object.keys(node).forEach(function (k) {
        var v = node[k];
        if (Array.isArray(v) || isPlainObject(v)) walk(v, sign);
      });
    }
    walk(value, 1);
    return o;
  }

  function sumLedgerOf(output, sections) {
    var o = { taxable: 0, igst: 0, cgst: 0, sgst: 0, cess: 0, invoiceValue: 0, documents: 0 };
    sections.forEach(function (k) {
      if (output[k] === undefined) return;
      // Notes are signed. Everything else — invoices, B2CS rows — is positive.
      var isNote = k.indexOf('cdnr') === 0 || k.indexOf('cdnur') === 0;
      var t = isNote ? sumSignedOf(output[k], noteSign) : sumTaxOf(output[k]);
      o.taxable += t.taxable;
      o.igst += t.igst;
      o.cgst += t.cgst;
      o.sgst += t.sgst;
      o.cess += t.cess;
      o.invoiceValue += t.invoiceValue;
      o.documents += t.documents;
    });
    Object.keys(o).forEach(function (k) { o[k] = round2(o[k]); });
    return o;
  }

  function reconciliation(checks, output) {
    var hsn = output.hsn || {};
    var out = { enabled: checks.reconcile, heads: RECON_HEADS, groups: [] };
    RECON_GROUPS.forEach(function (g) {
      var ledger = sumLedgerOf(output, g.ledger);
      var hsnTot = { taxable: 0, igst: 0, cgst: 0, sgst: 0, cess: 0 };
      g.hsn.forEach(function (arrKey) {
        asArray(hsn[arrKey]).forEach(function (row) {
          if (!isPlainObject(row)) return;
          hsnTot.taxable += numOrZero(row.txval);
          hsnTot.igst += numOrZero(row.iamt);
          hsnTot.cgst += numOrZero(row.camt);
          hsnTot.sgst += numOrZero(row.samt);
          hsnTot.cess += numOrZero(row.csamt);
        });
      });
      ['taxable', 'igst', 'cgst', 'sgst', 'cess'].forEach(function (k) { hsnTot[k] = round2(hsnTot[k]); });

      var hsnPresent = g.hsn.some(function (k) { return hsn[k] !== undefined; });
      var tolerance = 1;
      var heads = {};
      var failing = [];
      RECON_HEADS.forEach(function (h) {
        var lv = numOrZero(ledger[h.key]);
        if (h.notComparable) {
          // Reported for reference only; never a finding. The HSN side is null
          // rather than a derived "taxable + tax" figure, which would turn a
          // real taxable gap into a second, meaningless invoice-value failure.
          heads[h.key] = {
            label: h.label, ledger: lv, hsn: null, diff: null, ok: true,
            empty: lv === 0, notComparable: true, reason: h.reason || ''
          };
          return;
        }
        var hv = numOrZero(hsnTot[h.key]);
        var d = round2(hv - lv);
        var ok = Math.abs(d) <= tolerance;
        // Heads that are zero on both sides (no cess, no IGST in an intra-state
        // return) are not findings.
        var empty = lv === 0 && hv === 0;
        heads[h.key] = { label: h.label, ledger: lv, hsn: hv, diff: d, ok: empty || ok, empty: empty, notComparable: false };
        if (!empty && !ok) failing.push(h.label);
      });

      var balanced = hsnPresent && failing.length === 0;
      // Flat per-head maps for the comparable heads only, so consumers that
      // read group.hsn / group.diff directly never see a phantom invoice value.
      var compared = { ledger: {}, hsn: {}, diff: {} };
      RECON_HEADS.forEach(function (h) {
        if (h.notComparable) return;
        compared.ledger[h.key] = heads[h.key].ledger;
        compared.hsn[h.key] = heads[h.key].hsn;
        compared.diff[h.key] = heads[h.key].diff;
      });
      out.groups.push({
        id: g.id,
        label: g.label,
        detail: g.detail,
        note: g.note,
        ledgerSections: g.ledger,
        hsnSections: g.hsn,
        hsnPresent: hsnPresent,
        // No HSN figure exists for the invoice-value head, so hsn.invoiceValue
        // stays null instead of pretending "taxable + tax" is one.
        hsnInvoiceBasis: null,
        ledger: { taxable: ledger.taxable, igst: ledger.igst, cgst: ledger.cgst, sgst: ledger.sgst, cess: ledger.cess, invoiceValue: ledger.invoiceValue },
        hsn: { taxable: hsnTot.taxable, igst: hsnTot.igst, cgst: hsnTot.cgst, sgst: hsnTot.sgst, cess: hsnTot.cess, invoiceValue: null },
        diff: {
          taxable: heads.taxable.diff, igst: heads.igst.diff, cgst: heads.cgst.diff,
          sgst: heads.sgst.diff, cess: heads.cess.diff, invoiceValue: null
        },
        compared: compared,
        heads: heads,
        failingHeads: failing,
        balanced: balanced,
        hsnMissing: !hsnPresent && ledger.taxable > 0,
        balanced_or_missing: balanced || (!hsnPresent && ledger.taxable === 0)
      });
    });
    return out;
  }

  // ---------------------------------------------------------------------------
  // Overlap at source
  //
  // Files exported from the same return at different times carry the same
  // documents and the same summary rows. The merge collapses those, which is
  // correct, and then reports no duplicates — because none survive. That leaves
  // the user with no account of what was collapsed, so list it here: which key
  // arrived in more than one file, and whether the copies were identical.
  // ---------------------------------------------------------------------------
  function sourceDuplicates(prepared) {
    var docsByKey = Object.create(null);
    var sumsByKey = Object.create(null);

    function note(map, key, fileName, signature) {
      if (!key) return;
      if (!map[key]) map[key] = [];
      map[key].push({ file: fileName, signature: signature });
    }
    function signatureOf(row) {
      var c = clone(row);
      if (isPlainObject(c)) { delete c.num; delete c.srctag; }
      return JSON.stringify(sortKeysDeep(c));
    }

    prepared.forEach(function (p) {
      var name = p.file && p.file.name ? p.file.name : 'file';
      var doc = p.doc || {};

      ['b2b', 'b2ba', 'b2cl', 'b2cla', 'exp', 'expa', 'cdnr', 'cdnra'].forEach(function (section) {
        var meta = SECTION_BY_KEY[section];
        if (!meta) return;
        asArray(doc[section]).forEach(function (group) {
          if (!isPlainObject(group)) return;
          asArray(group[meta.childProp]).forEach(function (child, i) {
            if (!isPlainObject(child)) return;
            var key = section + '|' + childKey(meta, group, child, i);
            note(docsByKey, key, name, signatureOf(child));
          });
        });
      });

      ['cdnur', 'cdnura'].forEach(function (section) {
        asArray(doc[section]).forEach(function (row, i) {
          if (!isPlainObject(row)) return;
          var meta = SECTION_BY_KEY[section];
          if (!meta) return;
          note(docsByKey, section + '|' + childKey(meta, null, row, i), name, signatureOf(row));
        });
      });

      ['b2cs', 'b2csa', 'nil', 'at', 'atadj', 'txpd'].forEach(function (section) {
        var meta = SECTION_BY_KEY[section];
        if (!meta) return;
        asArray(doc[section]).forEach(function (row, i) {
          if (!isPlainObject(row)) return;
          note(sumsByKey, section + '|' + summaryKey(meta, row, i), name, signatureOf(row));
        });
      });

      if (isPlainObject(doc.hsn)) {
        ['hsn_b2b', 'hsn_b2c', 'data'].forEach(function (arrKey) {
          asArray(doc.hsn[arrKey]).forEach(function (row, i) {
            if (!isPlainObject(row)) return;
            var key = 'hsn.' + arrKey + '|' + normKeyPart(row.hsn_sc) + '|' + normKeyPart(row.uqc) + '|' + normKeyPart(row.rt);
            note(sumsByKey, key, name, signatureOf(row));
          });
        });
      }
    });

    function collect(map, kind) {
      var out = [];
      Object.keys(map).forEach(function (key) {
        var entries = map[key];
        var files = [];
        entries.forEach(function (e) { if (files.indexOf(e.file) === -1) files.push(e.file); });
        if (files.length < 2) return;
        var sigs = entries.map(function (e) { return e.signature; });
        // How many distinct values arrived: 1 means every file agrees, 2+ means
        // at least two files disagree and the merge had to choose (documents)
        // or add (summaries).
        var distinct = {};
        sigs.forEach(function (x) { distinct[x] = true; });
        out.push({
          section: key.split('|')[0],
          key: key.slice(key.indexOf('|') + 1),
          kind: kind,
          files: files,
          copies: entries.length,
          distinctValues: Object.keys(distinct).length,
          identical: sigs.every(function (x) { return x === sigs[0]; })
        });
      });
      out.sort(function (a, b) { return String(a.key).localeCompare(String(b.key), undefined, { numeric: true }); });
      return out;
    }

    var docs = collect(docsByKey, 'document');
    var summaries = collect(sumsByKey, 'summary');
    return {
      count: docs.length,
      docs: docs,
      summaries: summaries,
      identicalDocs: docs.filter(function (d) { return d.identical; }).length,
      conflictingDocs: docs.filter(function (d) { return !d.identical; }).length
    };
  }

  function duplicateDocuments(checks, output) {
    var groups = [];
    if (!checks.duplicates) return { enabled: false, groups: [], count: 0 };

    function pushGroup(kind, label, keyOf, rows) {
      var seen = Object.create(null);
      rows.forEach(function (r) {
        var k = keyOf(r.where);
        if (!k) return;
        if (!seen[k]) seen[k] = [];
        seen[k].push(r);
      });
      Object.keys(seen).forEach(function (k) {
        if (seen[k].length < 2) return;
        groups.push({
          kind: kind,
          label: label,
          key: k,
          count: seen[k].length,
          entries: seen[k].map(function (r) { return r.where; })
        });
      });
    }

    var b2bRows = [];
    asArray(output.b2b).forEach(function (g) {
      asArray(g && g.inv).forEach(function (inv, i) {
        b2bRows.push({ node: inv, where: { section: 'b2b', ctin: g && g.ctin, index: i, inum: inv && inv.inum, value: inv && inv.val } });
      });
    });
    pushGroup('b2b', 'B2B invoice', function (w) { return w.inum ? normKeyPart(w.inum) : ''; }, b2bRows);
    var b2clRows = [];
    asArray(output.b2cl).forEach(function (g) {
      asArray(g && g.inv).forEach(function (inv, i) {
        b2clRows.push({ node: inv, where: { section: 'b2cl', ctin: g && g.pos, pos: g && g.pos, index: i, inum: inv && inv.inum, value: inv && inv.val } });
      });
    });
    pushGroup('b2cl', 'B2C large invoice', function (w) { return w.inum ? normKeyPart(w.inum) : ''; }, b2clRows);
    var expRows = [];
    asArray(output.exp).forEach(function (g) {
      asArray(g && g.inv).forEach(function (inv, i) {
        expRows.push({ node: inv, where: { section: 'exp', exp_typ: g && g.exp_typ, index: i, inum: inv && inv.inum, value: inv && inv.val } });
      });
    });
    pushGroup('exp', 'Export invoice', function (w) { return w.inum ? normKeyPart(w.inum) : ''; }, expRows);
    var cdnrRows = [];
    asArray(output.cdnr).forEach(function (g) {
      asArray(g && g.nt).forEach(function (nt, i) {
        cdnrRows.push({ node: nt, where: { section: 'cdnr', ctin: g && g.ctin, index: i, nt_num: nt && nt.nt_num, ntty: nt && nt.ntty, value: nt && nt.val } });
      });
    });
    pushGroup('cdnr', 'Credit / debit note', function (w) { return w.nt_num ? normKeyPart(w.ntty) + '|' + normKeyPart(w.nt_num) : ''; }, cdnrRows);
    pushGroup('cdnur', 'Unregistered credit / debit note', function (w) { return w.nt_num ? normKeyPart(w.typ) + '|' + normKeyPart(w.ntty) + '|' + normKeyPart(w.nt_num) : ''; },
      asArray(output.cdnur).map(function (nt, i) {
        return { node: nt, where: { section: 'cdnur', index: i, nt_num: nt && nt.nt_num, ntty: nt && nt.ntty, typ: nt && nt.typ, value: nt && nt.val } };
      }));

    groups.sort(function (a, b) { return String(a.key).localeCompare(String(b.key), undefined, { numeric: true }); });
    return { enabled: true, groups: groups, count: groups.length };
  }

  function applyDuplicateRemovals(output, removals) {
    var removed = [];
    (removals || []).forEach(function (r) {
      if (!r || !r.section) return;
      var section = r.section;
      // r.ctin identifies the row: for B2B/CDNR it is the group GSTIN, for
      // B2CL it is the place of supply stored in the ctn slot by the UI.
      var matches = function (node, group) {
        if (!isPlainObject(node)) return false;
        if (r.inum !== undefined && normKeyPart(node.inum) !== normKeyPart(r.inum)) return false;
        if (r.nt_num !== undefined && normKeyPart(node.nt_num) !== normKeyPart(r.nt_num)) return false;
        if (r.ntty !== undefined && r.ntty !== '' && normKeyPart(node.ntty) !== normKeyPart(r.ntty)) return false;
        if (r.typ !== undefined && r.typ !== '' && normKeyPart(node.typ) !== normKeyPart(r.typ)) return false;
        if (r.ctin !== undefined && r.ctin !== null && r.ctin !== '') {
          var owner = group && (group.ctin !== undefined ? group.ctin : group.pos);
          if (normKeyPart(owner || '') !== normKeyPart(r.ctin)) return false;
        }
        return true;
      };
      // Dropping a copy must not drop data only that copy carried: a field the
      // survivor lacks is copied over first, exactly as an ordinary merge
      // would complete it.
      var dropFrom = function (rows, group) {
        var victims = rows.filter(function (row) { return matches(row, group); });
        if (!victims.length) return 0;
        var survivors = rows.filter(function (row) { return !matches(row, group); });
        victims.forEach(function (victim) {
          survivors.forEach(function (survivor) { fillMissingFields(survivor, victim); });
        });
        var before = rows.length;
        rows.length = 0;
        Array.prototype.push.apply(rows, survivors);
        return before - rows.length;
      };
      if (section === 'b2b' || section === 'b2cl' || section === 'exp') {
        asArray(output[section]).forEach(function (group) {
          if (!group || !Array.isArray(group.inv)) return;
          removed.push(dropFrom(group.inv, group));
        });
      } else if (section === 'cdnr') {
        asArray(output.cdnr).forEach(function (group) {
          if (!group || !Array.isArray(group.nt)) return;
          removed.push(dropFrom(group.nt, group));
        });
      } else if (section === 'cdnur') {
        if (Array.isArray(output.cdnur)) {
          var b = output.cdnur.length;
          output.cdnur = output.cdnur.filter(function (nt) { return !matches(nt, null); });
          removed.push(b - output.cdnur.length);
        }
      }
    });
    return removed.reduce(function (n, x) { return n + x; }, 0);
  }

  function applyEdits(output, edits) {
    var applied = [];
    var skipped = [];
    (edits || []).forEach(function (e) {
      if (!e || typeof e.path !== 'string') return;
      var segs = e.path.replace(/^\$/, '').split('.').filter(function (x) { return x !== ''; });
      var node = output;
      var ok = true;
      for (var i = 0; i < segs.length; i++) {
        var seg = segs[i];
        var m = /^(.*?)(?:\[(\d+)\])?$/.exec(seg);
        var key = m[1];
        var idx = m[2];
        if (i === segs.length - 1) {
          if (!isPlainObject(node) && !Array.isArray(node)) { ok = false; break; }
          var parent = node;
          if (idx !== undefined) {
            // Only edit a value that exists; never grow the array.
            var arr = parent[key];
            var at = Number(idx);
            if (!Array.isArray(arr) || at < 0 || at >= arr.length) { ok = false; break; }
            arr[at] = e.value;
          } else {
            // Only edit an existing field. Inventing one would be dropped by
            // the schema prune, leaving a "value updated" note for a value
            // that never reaches the file.
            if (!Object.prototype.hasOwnProperty.call(parent, key)) { ok = false; break; }
            parent[key] = e.value;
          }
          break;
        }
        var next = node[key];
        if (idx !== undefined) {
          if (!Array.isArray(next)) { ok = false; break; }
          next = next[Number(idx)];
        }
        if (next === undefined || next === null || typeof next !== 'object') { ok = false; break; }
        node = next;
      }
      if (ok) applied.push(e); else skipped.push(e);
    });
    return { applied: applied, skipped: skipped };
  }

  function removeEmptySections(output) {
    // Drop groups whose child array is now empty (e.g. the last invoice of a ctin).
    ['b2b', 'b2ba', 'b2cl', 'b2cla', 'exp', 'expa', 'cdnr', 'cdnra'].forEach(function (key) {
      if (!Array.isArray(output[key])) return;
      var meta = SECTION_BY_KEY[key];
      output[key] = output[key].filter(function (g) {
        return !isPlainObject(g) || (Array.isArray(g[meta.childProp]) && g[meta.childProp].length > 0);
      });
    });
    SECTIONS.forEach(function (meta) {
      var v = output[meta.key];
      if (v === undefined) return;
      if (Array.isArray(v) && v.length === 0) delete output[meta.key];
      else if (isPlainObject(v) && Object.keys(v).length === 0) delete output[meta.key];
    });
    if (output.hsn && isPlainObject(output.hsn)) {
      ['hsn_b2b', 'hsn_b2c', 'data'].forEach(function (k) {
        if (Array.isArray(output.hsn[k]) && !output.hsn[k].length) delete output.hsn[k];
      });
      if (!Object.keys(output.hsn).length) delete output.hsn;
    }
    if (output.doc_issue && Array.isArray(output.doc_issue.doc_det) && !output.doc_issue.doc_det.length) delete output.doc_issue;
    if (output.nil && Array.isArray(output.nil.inv) && !output.nil.inv.length) delete output.nil;
  }

  // Flatten one section into editable cells. A cell is one scalar field of one
  // row; the path is JSON-Pointer-like and is what applyEdits consumes.
  function sectionCells(meta, value) {
    var rows = [];
    // The HSN section holds three separate tables. Carry the table name on
    // every row so the editor (and the report) can tell a B2B row from a B2C
    // row instead of showing one undifferentiated list.
    function tableOf(path) {
      var m = /^\$\.hsn\.([A-Za-z0-9_]+)/.exec(path);
      return m ? m[1] : null;
    }
    function walk(node, path, rowLabel, rowIndex) {
      if (Array.isArray(node)) {
        node.forEach(function (child, i) {
          walk(child, path + '[' + i + ']', rowLabel, i);
        });
        return;
      }
      if (!isPlainObject(node)) return;
      var scalars = Object.keys(node).filter(function (k) { return !isPlainObject(node[k]) && !Array.isArray(node[k]); });
      if (scalars.length) {
        rows.push({
          section: meta.key,
          table: meta.kind === 'hsn' ? tableOf(path) : null,
          path: path,
          label: rowLabel,
          index: rowIndex,
          fields: scalars.map(function (k) { return { key: k, value: node[k], path: path + '.' + k }; })
        });
      }
      Object.keys(node).forEach(function (k) {
        var v = node[k];
        if (!isPlainObject(v) && !Array.isArray(v)) return;
        var lbl = rowLabel;
        if (k === 'inv') lbl = 'Invoice';
        else if (k === 'nt') lbl = 'Note';
        else if (k === 'docs') lbl = 'Series';
        else if (k === 'itms') lbl = 'Line';
        else if (meta.kind === 'hsn') lbl = k === 'data' ? 'Legacy' : (k === 'hsn_b2b' ? 'B2B' : k === 'hsn_b2c' ? 'B2C' : k);
        walk(v, path + '.' + k, lbl, null);
      });
    }
    walk(value, '$.' + meta.key, meta.short, null);
    return rows;
  }

  function validateOutput(out) {
    var schemaIssues = validateSchema(out, SCHEMA).map(function (i) {
      return { severity: 'error', path: i.path, keyword: i.keyword, message: i.message };
    });
    var sem = semanticChecks(out);
    var issues = schemaIssues.concat(sem);
    var errors = issues.filter(function (i) { return i.severity === 'error'; });
    var warnings = issues.filter(function (i) { return i.severity === 'warning'; });
    return { issues: issues, errors: errors, warnings: warnings, valid: errors.length === 0 };
  }

  // ---------------------------------------------------------------------------
  // Orchestration
  // ---------------------------------------------------------------------------

  function mergeFiles(files, options) {
    options = options || {};
    var ctx = {
      strategy: options.strategy === 'first' ? 'first' : 'sum',
      duplicatePolicy: options.duplicatePolicy === 'dedupe' ? 'dedupe' : 'sum',
      indent: options.indent === undefined ? 4 : options.indent,
      trailingNewline: !!options.trailingNewline,
      conflicts: [],
      conflictCount: 0,
      defaults: [],
      inferred: [],
      droppedNonSchema: [],
      notes: []
    };

    var prepared = [];
    var perFile = [];
    var skipReport = { enabled: !!options.skipBlank, count: 0, rows: [] };
    files.forEach(function (file, index) {
      var raw = file.json;
      if (typeof raw === 'string') {
        try { raw = JSON.parse(raw.replace(/^\uFEFF/, '')); } catch (e) { raw = null; }
      }
      var norm = normaliseDocument(raw);
      var fileName = file.name || 'file-' + (index + 1) + '.json';
      if (skipReport.enabled && norm.doc) applySkipBlank(norm.doc, skipReport, fileName);
      var entry = {
        name: fileName,
        index: index,
        size: file.size || 0,
        doc: norm.doc,
        notes: norm.notes,
        dropped: norm.dropped,
        fatal: norm.fatal
      };
      prepared.push({ file: entry, doc: norm.doc });
      var analysis = analyseDocument(entry);
      if (norm.fatal) {
        analysis.issues.push({ severity: 'error', path: '$', keyword: 'parse', message: norm.fatal });
        analysis.errors += 1;
        analysis.valid = false;
      }
      perFile.push(analysis);
    });

    var identity = resolveIdentity(perFile, options);
    var merged = {};
    var sectionStats = {};

    SECTIONS.forEach(function (meta) {
      var parts = [];
      prepared.forEach(function (p) {
        var value = p.doc[meta.key];
        if (value === undefined || value === null) return;
        var rows = sectionRowCount(meta, value);
        if (!rows) return;
        parts.push({ file: p.file, value: value, rows: rows });
      });
      if (!parts.length) return;
      var result = mergeSectionValue(meta, parts, ctx);
      if (result.value === undefined) return;
      if (Array.isArray(result.value) && !result.value.length) return;
      if (isPlainObject(result.value) && !Object.keys(result.value).length) return;
      merged[meta.key] = result.value;
      sectionStats[meta.key] = result.stats;
    });

    var output = finaliseOutput(merged, identity, options, ctx);
    // Combining HSN rows by code runs before every check, so the checks see
    // the file the user will actually file.
    var sanitiseResult = sanitiseOutput(output, !!(options.checks && options.checks.sanitise === true));
    var hsnMerge = mergeHsnByCode(!!(options.checks && options.checks.hsnMerge === true), output);
    // Snapshot before user resolutions so the duplicate list stays reversible.
    var outputBeforeResolutions = JSON.parse(JSON.stringify(output));

    var removedDuplicates = 0;
    if (options.duplicateRemovals && options.duplicateRemovals.length) {
      removedDuplicates = applyDuplicateRemovals(output, options.duplicateRemovals);
      removeEmptySections(output);
    }
    // A user choice, not a correction. Runs before edits, validation and the
    // HSN rate check so those see the flipped output; it never touches
    // checksClear or the reconciliation (the mismatch is reported honestly).
    var flipReport = { enabled: mergeOptions(options).flipNegatives, count: 0, rows: [], netTotal: 0, skipped: 0, brokenHeads: [], warning: null };
    if (flipReport.enabled) flipNegativesInOutput(output, flipReport);
    // Resolutions chosen on one merge must still apply after the user changes
    // a setting (which recomputes from scratch). The workflow layer passes the
    // same edits and removals every time, so only a real change resets them.
    var editResult = { applied: [], skipped: [] };
    if (options.skipDuplicateRemovals) {
      // used by callers that re-run checks without re-applying removals
    }
    if (options.edits && options.edits.length) {
      editResult = applyEdits(output, options.edits);
      removeEmptySections(output);
      output = orderDocument(output);
    }
    // Indent is a setting: 4 spaces matches the GST Offline Tool and the
    // GSTR-1 validators, 2 is the more compact default. A tab is also offered.
    // A trailing newline is added only when asked for.
    var indentOption = options.indent === undefined ? 4 : options.indent;
    var indent = indentOption === 'tab' || indentOption === '\t' ? '\t'
      : (Number(indentOption) === 2 ? 2 : 4);
    var outputText = JSON.stringify(output, null, indent) +
      (options.trailingNewline ? '\n' : '');
    var validation = validateOutput(output);

    var checks = defaultChecks(options);
    checks.duplicatePolicy = ctx.duplicatePolicy;
    var hsnCheck = checkHsn(checks, options, output);
    // Rate check runs on its own switch so a user can keep the structural HSN
    // checks without re-testing every row's arithmetic.
    var hsnRateCheck = checks.hsnRate ? checkHsnRates(output) : { scanned: 0, rows: [], count: 0, errorCount: 0, warningCount: 0 };
    var docCoverage = documentCoverage(checks, output);
    var recon = reconciliation(checks, output);
    var dupes = duplicateDocuments(checks, output);
    var dupesFound = removedDuplicates ? duplicateDocuments(checks, outputBeforeResolutions) : dupes;
    dupesFound.removed = removedDuplicates;
    checks.reconciled = recon.groups.every(function (g) { return g.balanced || g.hsnMissing || g.ledger.taxable === 0; });

    // Which reconciliation heads the flip broke. The checks above ran on the
    // flipped output, so this is the honest result, not a suppressed one.
    if (flipReport.enabled && flipReport.count) {
      var broken = [];
      recon.groups.forEach(function (g) {
        (g.failingHeads || []).forEach(function (h) { if (broken.indexOf(h) === -1) broken.push(h); });
      });
      flipReport.brokenHeads = broken;
      flipReport.warning = 'HSN is no longer reconciled: flipping removed the credit notes HSN had netted in. Fix the HSN table by hand.';
    }

    hsnCheck.invalid.forEach(function (h) {
      validation.warnings.push({
        severity: 'warning',
        path: h.path,
        keyword: 'hsn-length',
        message: 'HSN/SAC "' + (h.code || '(blank)') + '" has ' + h.length + ' digit(s); ' + h.required +
          ' digits are required because turnover is above ' + (h.required === 6 ? '5 crore' : '1.5 crore') + '.'
      });
    });
    docCoverage.missing.forEach(function (m) {
      validation.warnings.push({
        severity: 'warning',
        path: '$.doc_issue',
        keyword: 'doc-coverage',
        message: m.section + ': ' + m.reason
      });
    });
    recon.groups.forEach(function (g) {
      if (g.balanced || g.hsnMissing || g.ledger.taxable === 0) return;
      validation.warnings.push({
        severity: 'warning',
        path: '$.hsn',
        keyword: 'reconcile',
        message: g.label + ': ledger taxable ' + formatINR(g.ledger.taxable) + ' vs HSN taxable ' +
          formatINR(g.hsn.taxable) + ' (difference ' + (g.diff.taxable > 0 ? '+' : '') + formatINR(g.diff.taxable) + ').'
      });
    });
    if (outputText.length > 5 * 1024 * 1024) {
      validation.warnings.push({
        severity: 'warning',
        path: '$',
        keyword: 'size',
        message: 'The merged JSON is ' + (outputText.length / (1024 * 1024)).toFixed(2) +
          ' MB. The GST portal / offline tool accepts files up to 5 MB; split the return before upload.'
      });
    }

    // Output section inventory + totals.
    var outputSections = [];
    var outputTotals = {
      taxable: 0, igst: 0, cgst: 0, sgst: 0, cess: 0,
      invoiceValue: 0, documents: 0, nil: 0, exempt: 0, nonGst: 0, advance: 0, quantity: 0
    };
    SECTIONS.forEach(function (meta) {
      var value = output[meta.key];
      if (value === undefined) return;
      var rows = sectionRowCount(meta, value);
      var totals = sectionTotals(meta, value);
      outputSections.push({
        key: meta.key,
        label: meta.label,
        table: meta.table,
        short: meta.short,
        rows: rows,
        totals: totals,
        fields: inventorySection(value)
      });
      if (!TAX_EXCLUDED_SECTIONS[meta.key]) {
        ['taxable', 'igst', 'cgst', 'sgst', 'cess', 'invoiceValue', 'documents', 'advance', 'quantity'].forEach(function (k) {
          outputTotals[k] += totals[k];
        });
      }
      outputTotals.nil += totals.nil;
      outputTotals.exempt += totals.exempt;
      outputTotals.nonGst += totals.nonGst;
    });
    Object.keys(outputTotals).forEach(function (k) { outputTotals[k] = round2(outputTotals[k]); });

    var inputTotals = { taxable: 0, igst: 0, cgst: 0, sgst: 0, cess: 0, invoiceValue: 0, documents: 0, nil: 0, exempt: 0, nonGst: 0, advance: 0, quantity: 0 };
    perFile.forEach(function (f) {
      Object.keys(inputTotals).forEach(function (k) { inputTotals[k] += f.totals[k] || 0; });
    });
    Object.keys(inputTotals).forEach(function (k) { inputTotals[k] = round2(inputTotals[k]); });

    var sectionReports = SECTIONS.map(function (meta) {
      var present = perFile.some(function (f) { return f.sections[meta.key]; });
      if (!present && !sectionStats[meta.key]) return null;
      var stats = sectionStats[meta.key] || {
        key: meta.key, inputRows: 0, outputRows: 0, groups: 0, overlaps: 0,
        duplicates: 0, filled: 0, aggregated: 0, aggregations: [], files: []
      };
      var fileRows = perFile.map(function (f) {
        var s = f.sections[meta.key];
        return {
          name: f.name,
          index: f.index,
          rows: s ? s.rows : 0,
          present: !!s,
          totals: s ? s.totals : null
        };
      });
      var outputValue = output[meta.key];
      var mergedInfo = outputValue === undefined ? null : {
        rows: sectionRowCount(meta, outputValue),
        totals: sectionTotals(meta, outputValue),
        fields: inventorySection(outputValue)
      };
      return {
        key: meta.key,
        label: meta.label,
        short: meta.short,
        table: meta.table,
        desc: meta.desc,
        kind: meta.kind,
        keyFields: meta.keyFields,
        files: fileRows,
        inputRows: stats.inputRows,
        outputRows: stats.outputRows,
        groups: stats.groups,
        overlaps: stats.overlaps,
        duplicates: stats.duplicates,
        filled: stats.filled,
        aggregated: stats.aggregated,
        aggregations: stats.aggregations,
        conflicts: ctx.conflicts.filter(function (c) { return c.section === meta.key; }),
        merged: mergedInfo
      };
    }).filter(Boolean);

    var portalDropped = [];
    perFile.forEach(function (f) {
      (f.droppedMeta || []).forEach(function (d) {
        if (portalDropped.length < 400) portalDropped.push({ file: f.name, path: d.path, field: d.field, value: d.value });
      });
    });

    var report = {
      tool: 'GSTR-1 Merger',
      appVersion: APP_VERSION,
      generatedAt: new Date().toISOString(),
      identity: {
        gstin: output.gstin,
        gstinValid: gstinStatus(output.gstin),
        fp: output.fp,
        fpLabel: fpLabel(output.fp),
        version: output.version,
        gt: output.gt !== undefined ? output.gt : null,
        curGt: output.cur_gt !== undefined ? output.cur_gt : null,
        sources: perFile.map(function (f) {
          return { name: f.name, gstin: f.gstin, fp: f.fp, version: f.version };
        }),
        conflicts: identity.conflicts,
        blocking: identity.blocking,
        gstinConflict: identity.gstinConflict,
        periodConflict: identity.periodConflict,
        periodConfirmed: identity.periodConfirmed,
        overridden: {
          // An override is any explicit choice when the files disagree (or none
          // carry the identity); the chosen value is always recorded.
          gstin: !!(options.gstin && (identity.gstinList.length > 1 || identity.gstinList.indexOf(options.gstin) === -1)),
          fp: !!(options.fp && (identity.fpList.length > 1 || identity.fpList.indexOf(options.fp) === -1)),
          chosen: { gstin: options.gstin || null, fp: options.fp || null },
          chosenFrom: { gstin: identity.gstinList, fp: identity.fpList }
        }
      },
      files: perFile.map(function (f) {
        return {
          name: f.name,
          index: f.index,
          size: f.size,
          gstin: f.gstin,
          fp: f.fp,
          version: f.version,
          presentSections: f.presentSections,
          sections: f.sections,
          totals: f.totals,
          errors: f.errors,
          warnings: f.warnings,
          valid: f.valid,
          issues: f.issues.slice(0, 250),
          issueCount: f.issues.length,
          normalisations: f.notes.slice(0, 100)
        };
      }),
      sections: sectionReports,
      checks: {
        settings: checks,
        hsn: hsnCheck,
        hsnMerge: hsnMerge,
        sanitise: sanitiseResult,
        hsnRate: hsnRateCheck,
        documents: docCoverage,
        reconciliation: recon,
        duplicates: dupesFound
      },
      skips: {
        enabled: skipReport.enabled,
        count: skipReport.count,
        rows: skipReport.rows.slice(0, 200)
      },
      flips: {
        enabled: flipReport.enabled,
        // A user choice that changes filed values, not a correction.
        choice: 'Set by the user (flipNegatives). Figures were changed to remove negative amounts; this is not a correction.',
        count: flipReport.count,
        skipped: flipReport.skipped,
        netTotal: flipReport.netTotal,
        rows: flipReport.rows.slice(0, 200),
        brokenHeads: flipReport.brokenHeads,
        warning: flipReport.warning
      },
      sourceDuplicates: sourceDuplicates(prepared),
      edits: {
        applied: editResult.applied.length,
        skipped: editResult.skipped.length,
        log: editResult.applied,
        duplicatesRemoved: removedDuplicates
      },
      output: {
        sections: outputSections,
        totals: outputTotals,
        validation: {
          valid: validation.valid,
          errors: validation.errors.slice(0, 250),
          warnings: validation.warnings.slice(0, 250),
          errorCount: validation.errors.length,
          warningCount: validation.warnings.length
        }
      },
      totals: {
        input: inputTotals,
        output: outputTotals,
        delta: {
          taxable: round2(outputTotals.taxable - inputTotals.taxable),
          tax: round2((outputTotals.igst + outputTotals.cgst + outputTotals.sgst + outputTotals.cess) -
            (inputTotals.igst + inputTotals.cgst + inputTotals.sgst + inputTotals.cess)),
          documents: outputTotals.documents - inputTotals.documents
        }
      },
      fidelity: {
        conflicts: ctx.conflicts,
        conflictCount: ctx.conflictCount,
        defaults: ctx.defaults,
        inferred: ctx.inferred,
        portalFieldsDropped: portalDropped,
        nonSchemaFieldsDropped: ctx.droppedNonSchema.slice(0, 400),
        nonSchemaDroppedCount: ctx.droppedNonSchema.length
      },
      stats: {
        files: perFile.length,
        sectionsMerged: sectionReports.length,
        duplicatesCollapsed: sectionReports.reduce(function (n, s) { return n + s.duplicates; }, 0),
        overlapsMerged: sectionReports.reduce(function (n, s) { return n + s.overlaps; }, 0),
        fieldsCompleted: sectionReports.reduce(function (n, s) { return n + s.filled; }, 0)
      }
    };

    var checksClear = (!checks.hsn || hsnCheck.invalidCount === 0) &&
      (!checks.hsnRate || hsnRateCheck.errorCount === 0) &&
      (!checks.documents || docCoverage.missing.length === 0) &&
      (!checks.reconcile || checks.reconciled) &&
      (!checks.duplicates || dupes.count === 0);

    return {
      ok: validation.valid && !identity.blocking && checksClear,
      checksClear: checksClear,
      blocking: identity.blocking,
      identity: report.identity,
      output: output,
      outputText: outputText,
      validation: validation,
      report: report,
      files: perFile
    };
  }

  // ---------------------------------------------------------------------------
  // Display helpers + exports
  // ---------------------------------------------------------------------------

  function formatINR(n) {
    var v = Number(n);
    if (!isFinite(v)) v = 0;
    return new Intl.NumberFormat('en-IN', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    }).format(v);
  }

  function compactINR(n) {
    var v = Number(n) || 0;
    var abs = Math.abs(v);
    if (abs >= 10000000) return '\u20b9' + (v / 10000000).toFixed(2) + ' Cr';
    if (abs >= 100000) return '\u20b9' + (v / 100000).toFixed(2) + ' L';
    if (abs >= 1000) return '\u20b9' + (v / 1000).toFixed(1) + 'K';
    return '\u20b9' + v.toFixed(0);
  }

  function formatBytes(n) {
    if (!n) return '0 B';
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    return (n / (1024 * 1024)).toFixed(2) + ' MB';
  }

  function issueSummary(issues) {
    var errors = issues.filter(function (i) { return i.severity === 'error'; });
    var warnings = issues.filter(function (i) { return i.severity === 'warning'; });
    return { errors: errors.length, warnings: warnings.length, valid: errors.length === 0 };
  }

  return {
    APP_VERSION: APP_VERSION,
    SCHEMA: SCHEMA,
    SECTIONS: SECTIONS,
    SECTION_BY_KEY: SECTION_BY_KEY,
    ROOT_ORDER: ROOT_ORDER,
    normaliseDocument: normaliseDocument,
    validateSchema: validateSchema,
    semanticChecks: semanticChecks,
    analyseDocument: analyseDocument,
    mergeFiles: mergeFiles,
    defaultChecks: defaultChecks,
    mergeOptions: mergeOptions,
    validateOutput: validateOutput,
    pruneToSchema: pruneToSchema,
    gstinStatus: gstinStatus,
    gstinCheckDigit: gstinCheckDigit,
    parseGstDate: parseGstDate,
    stateName: stateName,
    fpLabel: fpLabel,
    formatINR: formatINR,
    compactINR: compactINR,
    formatBytes: formatBytes,
    issueSummary: issueSummary,
    sectionRowCount: sectionRowCount,
    sectionTotals: sectionTotals,
    inventorySection: inventorySection,
    hsnRequiredLength: hsnRequiredLength,
    applyEdits: applyEdits,
    sectionCells: sectionCells,
    // Exposed read-only so the GSTR-9 HSN tool's rate arithmetic can be tested
    // against this one row for row (tests/hsn.test.js). The annual and monthly
    // tools must not disagree by a paisa on the same row.
    __checkHsnRate: checkHsnRate,
    version: APP_VERSION
  };
});
