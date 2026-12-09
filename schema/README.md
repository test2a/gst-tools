# GSTR-1 upload schema (`gstr1.schema.json`)

This schema is used by the GSTR-1 Merger to validate input files and, more strictly, the merged upload file.

## Source

GSTN does not publish a formal JSON Schema for the GSTR-1 upload. This file is derived from:

1. the GSTN **Returns Offline Tool 3.2** JSON output (`version: "GST3.2.x"`, `hash: "hash"`);
2. the GSTN **GSTR-1 Save** API attribute sheets and documented payloads; and
3. round-trip files produced by the portal and third-party return-preparation tools.

It is intentionally conservative about the upload shape and accepts a few known real-world dialects, such as:

- `cdnr` notes grouped under `ctin.nt` (the offline-tool shape);
- flat `cdnur` notes;
- nested `itms` for advances (`at`, `atadj`, `txpd`, ...) **and** the flat form, normalised before validation;
- `nil` as `{ "inv": [...] }`, a bare array, or a single row;
- `hsn` as `{ "hsn_b2b": [], "hsn_b2c": [] }`, legacy `{ "data": [] }`, or a bare array;
- dates in ISO or `DD/MM/YYYY`, normalised to `DD-MM-YYYY`;
- a blank HSN/SAC code, preserved and flagged as a warning (inventing a code would change the data).

## What is enforced

- Root: 15-character GSTIN with check digit, `MMYYYY` period.
- Section shapes: required fields, enums, number/string types, date and state-code patterns, no unknown properties on strict entities.
- 32 sections: B2B and amendments, B2CL and amendments, exports and amendments, B2CS and amendments, nil/exempt, CDNR/CDNUR and amendments, advances and amendments, HSN/SAC, documents issued, and e-commerce tables.
- Semantic checks live in the application: GSTIN checksum, real dates, invoice value vs line items, CGST/SGST vs IGST split, duplicate document numbers, B2CL threshold, HSN digits, document-issue `net_issue` arithmetic.

## Validating a file

```bash
python3 - <<'PY'
import json, jsonschema
schema = json.load(open('schema/gstr1.schema.json'))
data   = json.load(open('GSTR1_27ZZZZZ9999Z1Z8_042026.json'))
jsonschema.validate(data, schema)
print('schema-valid')
PY
```

The GST portal applies additional business rules. A structurally valid file can still be rejected for a reused invoice number, an invalid GSTIN for the period, a document date outside the return period, or a mismatch with the recipient's registration.

## Version

- Schema draft: draft-07 subset.
- GSTR-1 upload generation: GST 3.2.x (Returns Offline Tool 3.2).
- Last reviewed: December 2026.
