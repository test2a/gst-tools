/*
 * GSTR-1 JSON schema + section metadata.
 *
 * The GSTN does not publish a formal JSON Schema for the GSTR-1 upload file.
 * This schema is derived from:
 *   - the GSTN Returns Offline Tool 3.2 upload format (GST3.2.x),
 *   - the GSTN GSTR-1 "Save GSTR1 data" API attribute sheets, and
 *   - publicly documented portal round-trip files.
 *
 * It is deliberately strict on the upload shape, but the app can downgrade
 * "additionalProperties" findings to warnings when reading real-world files
 * (portal files carry internal metadata such as chksum / cflag / updby).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.GSTR1Schema = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var GSTIN_PATTERN = '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$';
  var DATE_PATTERN = '^(0[1-9]|[12][0-9]|3[01])-(0[1-9]|1[0-2])-[0-9]{4}$';
  var POS_PATTERN = '^(0[1-9]|[12][0-9]|3[0-8]|96|97)$';
  var FP_PATTERN = '^(0[1-9]|1[0-2])[0-9]{4}$';

  // Counts and other values that can never be negative (rt, num, doc numbering
  // counts, totnum, cancel, net_issue, doc_num).
  function num(extra) {
    return Object.assign({ type: 'number', minimum: 0 }, extra || {});
  }
  // Money and quantity values. These MAY be negative: a return whose credit
  // notes are already netted into a section (HSN summary, B2CS, nil) carries
  // negative txval / tax / qty, and a credit note needs no sign test to be
  // valid GSTR-1. The portal accepts them, so the schema must too.
  function amt(extra) {
    return Object.assign({ type: 'number' }, extra || {});
  }
  function str(extra) {
    return Object.assign({ type: 'string' }, extra || {});
  }
  var DATE = { type: 'string', pattern: DATE_PATTERN };
  var POS = { type: 'string', pattern: POS_PATTERN };
  var GSTIN = { type: 'string', pattern: GSTIN_PATTERN };
  var GSTIN_OR_EMPTY = { anyOf: [GSTIN, { type: 'string', maxLength: 0 }] };
  var RATE = { type: 'number', minimum: 0, maximum: 100 };
  var UQC = { type: 'string', minLength: 2, maxLength: 3 };

  var itmDet = {
    type: 'object',
    required: ['rt', 'txval'],
    additionalProperties: false,
    properties: {
      rt: RATE,
      txval: amt(),
      iamt: amt(),
      camt: amt(),
      samt: amt(),
      csamt: amt()
    }
  };

  var item = {
    type: 'object',
    required: ['num', 'itm_det'],
    additionalProperties: false,
    properties: {
      num: { type: 'number' },
      itm_det: itmDet
    }
  };

  var ITEMS = { type: 'array', minItems: 1, items: item };

  var b2bInvoiceProps = {
    inum: str({ minLength: 1, maxLength: 16 }),
    idt: DATE,
    val: amt(),
    pos: POS,
    rchrg: { type: 'string', enum: ['Y', 'N'] },
    inv_typ: { type: 'string', enum: ['R', 'DE', 'SEWP', 'SEWOP', 'CBW'] },
    etin: GSTIN_OR_EMPTY,
    diff_percent: amt(),
    itms: ITEMS,
    irn: str(),
    irngendate: str(),
    srctyp: str(),
    opd: str({ pattern: '^[0-9]{4}-(0[1-9]|1[012])$' })
  };

  var b2bInvoice = {
    type: 'object',
    required: ['inum', 'idt', 'val', 'pos', 'rchrg', 'inv_typ', 'itms'],
    additionalProperties: false,
    properties: b2bInvoiceProps
  };

  var b2baInvoice = {
    type: 'object',
    required: ['inum', 'idt', 'val', 'pos', 'rchrg', 'inv_typ', 'itms', 'oinum', 'oidt'],
    additionalProperties: false,
    properties: Object.assign({}, b2bInvoiceProps, {
      oinum: str({ minLength: 1, maxLength: 16 }),
      oidt: DATE
    })
  };

  var b2clInvoice = {
    type: 'object',
    required: ['inum', 'idt', 'val', 'itms'],
    additionalProperties: false,
    properties: {
      inum: str({ minLength: 1, maxLength: 16 }),
      idt: DATE,
      val: amt(),
      diff_percent: amt(),
      itms: ITEMS
    }
  };

  var b2claInvoice = {
    type: 'object',
    required: ['inum', 'idt', 'val', 'itms', 'oinum', 'oidt'],
    additionalProperties: false,
    properties: Object.assign({}, b2clInvoice.properties, {
      oinum: str({ minLength: 1, maxLength: 16 }),
      oidt: DATE
    })
  };

  var expItem = {
    type: 'object',
    required: ['txval', 'rt'],
    additionalProperties: false,
    properties: {
      rt: RATE,
      txval: amt(),
      iamt: amt(),
      csamt: amt()
    }
  };

  var expInvoice = {
    type: 'object',
    required: ['inum', 'idt', 'val', 'itms'],
    additionalProperties: false,
    properties: {
      inum: str({ minLength: 1, maxLength: 16 }),
      idt: DATE,
      val: amt(),
      sbpcode: str({ maxLength: 6 }),
      sbnum: str({ pattern: '^[0-9]{3,7}$' }),
      sbdt: DATE,
      diff_percent: amt(),
      itms: { type: 'array', minItems: 1, items: expItem }
    }
  };

  var expaInvoice = {
    type: 'object',
    required: ['inum', 'idt', 'val', 'itms', 'oinum', 'oidt'],
    additionalProperties: false,
    properties: Object.assign({}, expInvoice.properties, {
      oinum: str({ minLength: 1, maxLength: 16 }),
      oidt: DATE
    })
  };

  var b2csRow = {
    type: 'object',
    required: ['sply_ty', 'pos', 'rt', 'txval'],
    additionalProperties: false,
    properties: {
      sply_ty: { type: 'string', enum: ['INTER', 'INTRA'] },
      pos: POS,
      typ: str({ maxLength: 2 }),
      etin: GSTIN_OR_EMPTY,
      rt: RATE,
      txval: amt(),
      iamt: amt(),
      camt: amt(),
      samt: amt(),
      csamt: amt()
    }
  };

  var b2csaItem = {
    type: 'object',
    required: ['rt', 'txval'],
    additionalProperties: false,
    properties: {
      rt: RATE,
      txval: amt(),
      iamt: amt(),
      camt: amt(),
      samt: amt(),
      csamt: amt()
    }
  };

  // b2csa appears both flat (offline tool spreadsheet) and with a rate-wise
  // itms array (GSTR-1 API / GST 3.2.4). Accept both and merge on the key.
  var b2csaRow = {
    type: 'object',
    required: ['sply_ty', 'pos', 'omon'],
    additionalProperties: false,
    properties: Object.assign({}, b2csRow.properties, {
      omon: { type: 'string', pattern: FP_PATTERN },
      otyp: str({ maxLength: 2 }),
      opos: POS,
      ort: RATE,
      oid: str(),
      itms: { type: 'array', minItems: 1, items: b2csaItem }
    })
  };

  var cdnrNoteProps = {
    ntty: { type: 'string', enum: ['C', 'D', 'R'] },
    nt_num: str({ minLength: 1, maxLength: 16 }),
    nt_dt: DATE,
    rsn: str(),
    p_gst: { type: 'string', enum: ['Y', 'N'] },
    inum: str({ maxLength: 16 }),
    idt: DATE,
    val: amt(),
    pos: POS,
    rchrg: { type: 'string', enum: ['Y', 'N'] },
    inv_typ: { type: 'string', enum: ['R', 'DE', 'SEWP', 'SEWOP', 'CBW'] },
    diff_percent: amt(),
    itms: ITEMS,
    irn: str(),
    irngendate: str(),
    opd: str({ pattern: '^[0-9]{4}-(0[1-9]|1[012])$' }),
    srctyp: str()
  };

  var cdnrNote = {
    type: 'object',
    required: ['ntty', 'nt_num', 'nt_dt', 'val', 'pos', 'rchrg', 'inv_typ', 'itms'],
    additionalProperties: false,
    properties: cdnrNoteProps
  };

  var cdnraNote = {
    type: 'object',
    required: ['ntty', 'nt_num', 'nt_dt', 'val', 'pos', 'rchrg', 'inv_typ', 'itms', 'ont_num', 'ont_dt'],
    additionalProperties: false,
    properties: Object.assign({}, cdnrNoteProps, {
      ont_num: str({ minLength: 1, maxLength: 16 }),
      ont_dt: DATE
    })
  };

  var cdnurNote = {
    type: 'object',
    required: ['typ', 'ntty', 'nt_num', 'nt_dt', 'val', 'itms'],
    additionalProperties: false,
    properties: {
      typ: { type: 'string', enum: ['B2CL', 'EXPWP', 'EXPWOP'] },
      ntty: { type: 'string', enum: ['C', 'D', 'R'] },
      nt_num: str({ minLength: 1, maxLength: 16 }),
      nt_dt: DATE,
      val: amt(),
      pos: POS,
      rchrg: { type: 'string', enum: ['Y', 'N'] },
      rsn: str(),
      p_gst: { type: 'string', enum: ['Y', 'N'] },
      diff_percent: amt(),
      itms: ITEMS
    }
  };

  var cdnuraNote = {
    type: 'object',
    required: ['typ', 'ntty', 'nt_num', 'nt_dt', 'val', 'itms', 'ont_num', 'ont_dt'],
    additionalProperties: false,
    properties: Object.assign({}, cdnurNote.properties, {
      ont_num: str({ minLength: 1, maxLength: 16 }),
      ont_dt: DATE
    })
  };

  var advanceItem = {
    type: 'object',
    required: ['rt', 'ad_amt'],
    additionalProperties: false,
    properties: {
      rt: RATE,
      ad_amt: amt(),
      iamt: amt(),
      camt: amt(),
      samt: amt(),
      csamt: amt()
    }
  };

  var advanceRow = {
    type: 'object',
    required: ['pos', 'sply_ty', 'itms'],
    additionalProperties: false,
    properties: {
      pos: POS,
      sply_ty: { type: 'string', enum: ['INTER', 'INTRA'] },
      rt: RATE,
      ad_amt: amt(),
      iamt: amt(),
      camt: amt(),
      samt: amt(),
      csamt: amt(),
      itms: { type: 'array', minItems: 1, items: advanceItem }
    }
  };

  var advanceAmdRow = {
    type: 'object',
    required: ['pos', 'sply_ty', 'itms', 'omon'],
    additionalProperties: false,
    properties: Object.assign({}, advanceRow.properties, {
      fy: str({ pattern: '^[0-9]{4}-[0-9]{2}$' }),
      omon: { type: 'string', pattern: FP_PATTERN }
    })
  };

  var supecoRow = {
    type: 'object',
    required: ['etin', 'suppval'],
    additionalProperties: false,
    properties: {
      etin: GSTIN,
      suppval: amt(),
      igst: amt(),
      cgst: amt(),
      sgst: amt(),
      cess: amt()
    }
  };

  var ecoB2BRow = {
    type: 'object',
    required: ['retin', 'stin', 'inv'],
    additionalProperties: false,
    properties: {
      retin: GSTIN,
      stin: GSTIN,
      inv: { type: 'array', minItems: 1, items: b2bInvoice }
    }
  };

  var ecoB2CRow = {
    type: 'object',
    required: ['retin', 'stin', 'sply_ty', 'pos', 'rt', 'txval'],
    additionalProperties: false,
    properties: {
      retin: GSTIN,
      stin: GSTIN,
      sply_ty: { type: 'string', enum: ['INTER', 'INTRA'] },
      pos: POS,
      rt: RATE,
      txval: amt(),
      iamt: amt(),
      camt: amt(),
      samt: amt(),
      csamt: amt()
    }
  };

  var hsnEntry = {
    type: 'object',
    required: ['hsn_sc', 'num', 'uqc', 'qty', 'rt', 'txval'],
    additionalProperties: false,
    properties: {
      hsn_sc: str({ maxLength: 8 }),
      num: { type: 'number' },
      desc: str(),
      user_desc: str(),
      uqc: UQC,
      qty: amt(),
      rt: RATE,
      txval: amt(),
      val: amt(),
      iamt: amt(),
      camt: amt(),
      samt: amt(),
      csamt: amt()
    }
  };

  var docDetEntry = {
    type: 'object',
    required: ['doc_num', 'docs'],
    additionalProperties: false,
    properties: {
      doc_num: { type: 'integer', minimum: 1, maximum: 16 },
      docs: {
        type: 'array',
        minItems: 1,
        items: {
          type: 'object',
          required: ['num', 'from', 'to', 'totnum', 'cancel', 'net_issue'],
          additionalProperties: false,
          properties: {
            num: { type: 'number' },
            from: str({ maxLength: 16 }),
            to: str({ maxLength: 16 }),
            totnum: num(),
            cancel: num(),
            net_issue: num()
          }
        }
      }
    }
  };

  var SCHEMA = {
    $schema: 'http://json-schema.org/draft-07/schema#',
    $id: 'https://gstr1.local/schema/gstr1.schema.json',
    title: 'GSTR-1 upload JSON (GST 3.2)',
    description:
      'GSTR-1 JSON upload schema used by the GSTR-1 Merger. Derived from the GSTN Returns Offline Tool 3.2 format and the GSTR-1 Save API attribute sheets.',
    type: 'object',
    required: ['gstin', 'fp'],
    additionalProperties: false,
    properties: {
      gstin: GSTIN,
      fp: { type: 'string', pattern: FP_PATTERN },
      version: str({ maxLength: 20 }),
      hash: str(),
      gt: num(),
      cur_gt: num(),
      filing_typ: { type: 'string', enum: ['R', 'Q'] },

      b2b: {
        type: 'array',
        items: {
          type: 'object',
          required: ['ctin', 'inv'],
          additionalProperties: false,
          properties: {
            ctin: GSTIN,
            cfs: { type: 'string', enum: ['Y', 'N'] },
            cfs3b: str({ maxLength: 6 }),
            inv: { type: 'array', minItems: 1, items: b2bInvoice }
          }
        }
      },
      b2ba: {
        type: 'array',
        items: {
          type: 'object',
          required: ['ctin', 'inv'],
          additionalProperties: false,
          properties: {
            ctin: GSTIN,
            cfs: { type: 'string', enum: ['Y', 'N'] },
            inv: { type: 'array', minItems: 1, items: b2baInvoice }
          }
        }
      },
      b2cl: {
        type: 'array',
        items: {
          type: 'object',
          required: ['pos', 'inv'],
          additionalProperties: false,
          properties: {
            pos: POS,
            inv: { type: 'array', minItems: 1, items: b2clInvoice }
          }
        }
      },
      b2cla: {
        type: 'array',
        items: {
          type: 'object',
          required: ['pos', 'inv'],
          additionalProperties: false,
          properties: {
            pos: POS,
            inv: { type: 'array', minItems: 1, items: b2claInvoice }
          }
        }
      },
      exp: {
        type: 'array',
        items: {
          type: 'object',
          required: ['exp_typ', 'inv'],
          additionalProperties: false,
          properties: {
            exp_typ: { type: 'string', enum: ['WPAY', 'WOPAY'] },
            inv: { type: 'array', minItems: 1, items: expInvoice }
          }
        }
      },
      expa: {
        type: 'array',
        items: {
          type: 'object',
          required: ['exp_typ', 'inv'],
          additionalProperties: false,
          properties: {
            exp_typ: { type: 'string', enum: ['WPAY', 'WOPAY'] },
            inv: { type: 'array', minItems: 1, items: expaInvoice }
          }
        }
      },
      b2cs: { type: 'array', items: b2csRow },
      b2csa: { type: 'array', items: b2csaRow },

      nil: {
        type: 'object',
        required: ['inv'],
        additionalProperties: false,
        properties: {
          inv: {
            type: 'array',
            minItems: 1,
            items: {
              type: 'object',
              required: ['sply_ty'],
              additionalProperties: false,
              properties: {
                sply_ty: {
                  type: 'string',
                  enum: ['INTRB2B', 'INTRAB2B', 'INTRB2C', 'INTRAB2C']
                },
                nil_amt: amt(),
                expt_amt: amt(),
                ngsup_amt: amt()
              }
            }
          }
        }
      },

      cdnr: {
        type: 'array',
        items: {
          type: 'object',
          required: ['ctin', 'nt'],
          additionalProperties: false,
          properties: {
            ctin: GSTIN,
            nt: { type: 'array', minItems: 1, items: cdnrNote }
          }
        }
      },
      cdnra: {
        type: 'array',
        items: {
          type: 'object',
          required: ['ctin', 'nt'],
          additionalProperties: false,
          properties: {
            ctin: GSTIN,
            nt: { type: 'array', minItems: 1, items: cdnraNote }
          }
        }
      },
      cdnur: { type: 'array', items: cdnurNote },
      cdnura: { type: 'array', items: cdnuraNote },

      at: { type: 'array', items: advanceRow },
      atadj: { type: 'array', items: advanceRow },
      ata: { type: 'array', items: advanceAmdRow },
      atadja: { type: 'array', items: advanceAmdRow },
      txpd: { type: 'array', items: advanceRow },
      txpda: { type: 'array', items: advanceAmdRow },

      hsn: {
        type: 'object',
        additionalProperties: false,
        properties: {
          hsn_b2b: { type: 'array', items: hsnEntry },
          hsn_b2c: { type: 'array', items: hsnEntry },
          data: { type: 'array', items: hsnEntry }
        }
      },

      doc_issue: {
        type: 'object',
        required: ['doc_det'],
        additionalProperties: false,
        properties: {
          doc_det: { type: 'array', minItems: 1, items: docDetEntry }
        }
      },

      supeco: {
        type: 'object',
        additionalProperties: false,
        properties: {
          clttx: { type: 'array', items: supecoRow },
          paytx: { type: 'array', items: supecoRow }
        }
      },
      supecoa: {
        type: 'object',
        additionalProperties: false,
        properties: {
          clttx: { type: 'array', items: supecoRow },
          paytx: { type: 'array', items: supecoRow }
        }
      },
      ecom: {
        type: 'object',
        additionalProperties: false,
        properties: {
          b2b: { type: 'array', items: ecoB2BRow },
          b2c: { type: 'array', items: ecoB2CRow },
          urp2b: { type: 'array', items: ecoB2BRow },
          urp2c: { type: 'array', items: ecoB2CRow }
        }
      },
      ecoma: {
        type: 'object',
        additionalProperties: false,
        properties: {
          b2ba: { type: 'array', items: ecoB2BRow },
          b2ca: { type: 'array', items: ecoB2CRow },
          urp2ba: { type: 'array', items: ecoB2BRow },
          urp2ca: { type: 'array', items: ecoB2CRow }
        }
      }
    }
  };

  var SECTIONS = [
    {
      key: 'b2b',
      table: '4A / 4B / 4C',
      label: 'B2B invoices',
      short: 'B2B',
      kind: 'grouped',
      groupProp: 'ctin',
      childProp: 'inv',
      groupLabel: 'Recipient GSTIN',
      childLabel: 'Invoice',
      keyFields: ['ctin', 'inum'],
      desc: 'Invoice-wise taxable outward supplies to registered persons, including reverse-charge and e-commerce supplies.'
    },
    {
      key: 'b2ba',
      table: '9A',
      label: 'B2B amendments',
      short: 'B2B amend.',
      kind: 'grouped',
      groupProp: 'ctin',
      childProp: 'inv',
      groupLabel: 'Recipient GSTIN',
      childLabel: 'Invoice amendment',
      keyFields: ['ctin', 'oinum', 'oidt'],
      desc: 'Amendments to B2B invoices reported in an earlier return period.'
    },
    {
      key: 'b2cl',
      table: '5A',
      label: 'B2C large invoices',
      short: 'B2CL',
      kind: 'grouped',
      groupProp: 'pos',
      childProp: 'inv',
      groupLabel: 'Place of supply',
      childLabel: 'Invoice',
      keyFields: ['pos', 'inum'],
      desc: 'Inter-state invoices to unregistered persons above the notified value threshold, invoice-wise.'
    },
    {
      key: 'b2cla',
      table: '9A',
      label: 'B2C large amendments',
      short: 'B2CL amend.',
      kind: 'grouped',
      groupProp: 'pos',
      childProp: 'inv',
      groupLabel: 'Place of supply',
      childLabel: 'Invoice amendment',
      keyFields: ['pos', 'oinum', 'oidt'],
      desc: 'Amendments to B2C large invoices reported earlier.'
    },
    {
      key: 'exp',
      table: '6A',
      label: 'Exports',
      short: 'EXP',
      kind: 'grouped',
      groupProp: 'exp_typ',
      childProp: 'inv',
      groupLabel: 'Export type',
      childLabel: 'Export invoice',
      keyFields: ['exp_typ', 'inum'],
      desc: 'Exports with or without payment of integrated tax, including SEZ and deemed exports.'
    },
    {
      key: 'expa',
      table: '9A',
      label: 'Export amendments',
      short: 'EXP amend.',
      kind: 'grouped',
      groupProp: 'exp_typ',
      childProp: 'inv',
      groupLabel: 'Export type',
      childLabel: 'Export amendment',
      keyFields: ['exp_typ', 'oinum', 'oidt'],
      desc: 'Amendments to export invoices reported earlier.'
    },
    {
      key: 'b2cs',
      table: '7',
      label: 'B2C small (summary)',
      short: 'B2CS',
      kind: 'summary',
      keyFields: ['sply_ty', 'pos', 'typ', 'rt'],
      desc: 'Rate-wise summary of B2C supplies not reported invoice-wise (intra-state, and inter-state below the threshold).'
    },
    {
      key: 'b2csa',
      table: '10',
      label: 'B2C small amendments',
      short: 'B2CS amend.',
      kind: 'summary',
      keyFields: ['sply_ty', 'pos', 'typ', 'rt', 'omon'],
      hasItms: true,
      desc: 'Amendments to B2C small summary rows of earlier periods.'
    },
    {
      key: 'nil',
      table: '8A - 8D',
      label: 'Nil / exempt / non-GST',
      short: 'NIL',
      kind: 'nested',
      childProp: 'inv',
      childLabel: 'Summary row',
      keyFields: ['sply_ty'],
      desc: 'Nil-rated, exempt and non-GST outward supplies, split by registered / unregistered and intra / inter state.'
    },
    {
      key: 'cdnr',
      table: '9B',
      label: 'Credit / debit notes (registered)',
      short: 'CDNR',
      kind: 'grouped',
      groupProp: 'ctin',
      childProp: 'nt',
      groupLabel: 'Recipient GSTIN',
      childLabel: 'Note',
      keyFields: ['ctin', 'ntty', 'nt_num'],
      desc: 'Credit and debit notes issued to registered recipients, note-wise against the original supply.'
    },
    {
      key: 'cdnra',
      table: '9C',
      label: 'Credit / debit note amendments',
      short: 'CDNR amend.',
      kind: 'grouped',
      groupProp: 'ctin',
      childProp: 'nt',
      groupLabel: 'Recipient GSTIN',
      childLabel: 'Note amendment',
      keyFields: ['ctin', 'ntty', 'ont_num', 'ont_dt'],
      desc: 'Amendments to credit or debit notes issued to registered recipients.'
    },
    {
      key: 'cdnur',
      table: '9B',
      label: 'Credit / debit notes (unregistered)',
      short: 'CDNUR',
      kind: 'flat',
      childLabel: 'Note',
      keyFields: ['typ', 'ntty', 'nt_num'],
      desc: 'Credit and debit notes to unregistered persons for B2CL, exports and SEZ supplies.'
    },
    {
      key: 'cdnura',
      table: '9C',
      label: 'Unregistered note amendments',
      short: 'CDNUR amend.',
      kind: 'flat',
      childLabel: 'Note amendment',
      keyFields: ['typ', 'ntty', 'ont_num', 'ont_dt'],
      desc: 'Amendments to credit or debit notes issued to unregistered persons.'
    },
    {
      key: 'at',
      table: '11A',
      label: 'Advances received',
      short: 'AT',
      kind: 'advance',
      keyFields: ['pos', 'sply_ty', 'rt'],
      desc: 'Tax on advances received for supplies to be invoiced in a later period, rate-wise.'
    },
    {
      key: 'atadj',
      table: '11B',
      label: 'Advances adjusted',
      short: 'ATADJ',
      kind: 'advance',
      keyFields: ['pos', 'sply_ty', 'rt'],
      desc: 'Tax on advances adjusted against invoices issued during the period.'
    },
    {
      key: 'ata',
      table: '11A amend.',
      label: 'Advance amendments',
      short: 'ATA',
      kind: 'advance',
      keyFields: ['pos', 'sply_ty', 'rt', 'omon'],
      desc: 'Amendments to advances received reported in an earlier period.'
    },
    {
      key: 'atadja',
      table: '11B amend.',
      label: 'Advance adjustment amendments',
      short: 'ATADJA',
      kind: 'advance',
      keyFields: ['pos', 'sply_ty', 'rt', 'omon'],
      desc: 'Amendments to advance adjustments reported earlier.'
    },
    {
      key: 'txpd',
      table: '11B',
      label: 'Tax paid on advances',
      short: 'TXPD',
      kind: 'advance',
      keyFields: ['pos', 'sply_ty', 'rt'],
      desc: 'Tax paid on advances adjusted against invoices (legacy 11B layout).'
    },
    {
      key: 'txpda',
      table: '11B amend.',
      label: 'Tax paid advance amendments',
      short: 'TXPDA',
      kind: 'advance',
      keyFields: ['pos', 'sply_ty', 'rt', 'omon'],
      desc: 'Amendments to tax paid on advances.'
    },
    {
      key: 'hsn',
      table: '12',
      label: 'HSN / SAC summary',
      short: 'HSN',
      kind: 'hsn',
      keyFields: ['hsn_sc', 'rt', 'uqc'],
      desc: 'HSN- or SAC-wise summary of outward supplies, split into B2B and B2C segments.'
    },
    {
      key: 'doc_issue',
      table: '13',
      label: 'Documents issued',
      short: 'DOC',
      kind: 'doc',
      keyFields: ['doc_num', 'from', 'to'],
      desc: 'Serial-number ranges of invoices, credit notes, debit notes and other documents issued during the period.'
    },
    {
      key: 'ecom',
      table: '14',
      label: 'E-commerce operator supplies',
      short: 'ECOM',
      kind: 'generic',
      keyFields: [],
      desc: 'Supplies notified under section 9(5) reported through e-commerce operators, split into B2B / B2C and registered / unregistered.'
    },
    {
      key: 'ecoma',
      table: '14 amend.',
      label: 'E-commerce amendments',
      short: 'ECOM amend.',
      kind: 'generic',
      keyFields: [],
      desc: 'Amendments to section 9(5) e-commerce supplies reported earlier.'
    },
    {
      key: 'supeco',
      table: '15',
      label: 'E-commerce supplies (TCS)',
      short: 'SUPECO',
      kind: 'generic',
      keyFields: [],
      desc: 'Supplies on which e-commerce operators collect tax at source under section 52.'
    },
    {
      key: 'supecoa',
      table: '15 amend.',
      label: 'E-commerce TCS amendments',
      short: 'SUPECO amend.',
      kind: 'generic',
      keyFields: [],
      desc: 'Amendments to supplies on which e-commerce operators collect tax at source.'
    }
  ];

  // Keys the portal adds on round-trip. They are not part of the upload and
  // must never be sent back to the portal.
  var PORTAL_META_KEYS = [
    'chksum',
    'cflag',
    'flag',
    'updflag',
    'updby',
    'cfs3b',
    'updby',
    'd_flag',
    'id',
    'mod_ts',
    'created_ts',
    'userid',
    'source',
    'status'
  ];

  // Top-level upload keys in the order the offline tool writes them.
  var ROOT_ORDER = [
    'gstin',
    'fp',
    'version',
    'hash',
    'gt',
    'cur_gt',
    'filing_typ',
    'b2b',
    'b2ba',
    'b2cl',
    'b2cla',
    'exp',
    'expa',
    'b2cs',
    'b2csa',
    'nil',
    'cdnr',
    'cdnra',
    'cdnur',
    'cdnura',
    'at',
    'atadj',
    'ata',
    'atadja',
    'txpd',
    'txpda',
    'hsn',
    'doc_issue',
    'ecom',
    'ecoma',
    'supeco',
    'supecoa'
  ];

  return {
    SCHEMA: SCHEMA,
    SECTIONS: SECTIONS,
    SECTION_BY_KEY: SECTIONS.reduce(function (m, s) {
      m[s.key] = s;
      return m;
    }, {}),
    ROOT_ORDER: ROOT_ORDER,
    PORTAL_META_KEYS: PORTAL_META_KEYS,
    CONSTANTS: {
      GSTIN_PATTERN: GSTIN_PATTERN,
      DATE_PATTERN: DATE_PATTERN,
      POS_PATTERN: POS_PATTERN,
      FP_PATTERN: FP_PATTERN,
      DEFAULT_VERSION: 'GST3.2.4'
    }
  };
});
