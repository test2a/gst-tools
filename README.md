# GST Tools

**Free, local-first GST utilities for India.** No sign-up, no server, no data leaving your browser.

[![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-blue.svg)](LICENSE)
[![GitHub Pages](https://img.shields.io/badge/live-GitHub%20Pages-brightgreen.svg)](https://test2a.github.io/gst-tools/)
[![Tests](https://img.shields.io/badge/tests-66%20passing-brightgreen.svg)](tests/merge.test.js)

**Live tool:** https://test2a.github.io/gst-tools/

## Tools

| # | Tool | What it does | Open |
| --- | --- | --- | --- |
| 01 | **GSTR-1 Merger** | Merge multiple GSTR-1 JSON files into one schema-valid return, with section-wise reconciliation, HSN / document / ledger checks and inline fixes. | [Launch](https://test2a.github.io/gst-tools/) |

More tools will be added here. Each tool is a self-contained, client-side page.

---

## GSTR-1 Merger

Merge multiple GSTR-1 JSON files into one GST-portal-ready return, in the browser, without uploading anything.

The tool reads each file's GSTR-1 sections, validates them against the shipped schema, reconciles records by their real identity keys, fills missing fields from complementary files, and re-validates the merged output before download.

Open **`index.html`** directly, or serve the folder:

```bash
python3 serve.py
# http://localhost:8000
```

No build step, no dependencies, no network calls.



| Step | What happens |
| --- | --- |
| **1. Read** | Parses each JSON, unwraps `{ "gstr1": ... }` / `{ "data": ... }` wrappers, normalises dates, numeric strings, flat advance rows, grouped/flat CDNUR notes, and legacy HSN shapes. |
| **2. Validate** | Runs a draft-07 JSON Schema validator plus GSTR-1 semantic checks: GSTIN check digits, MMYYYY period, real dates, invoice value vs line items, CGST/SGST vs IGST split, duplicate document numbers, B2CL thresholds, HSN rules and document-issue arithmetic. |
| **3. Analyse** | Produces a per-file section inventory: rows, field paths, field counts, taxable value, tax and documents. This is what the **Section explorer** shows. |
| **4. Merge** | Matches documents by section-specific keys, unions fields and line items, collapses exact duplicates, and sums summary rows that share a key. Every completion, addition and conflict is recorded. |
| **5. Finalise** | Applies only safe defaults (`rchrg = N`, `inv_typ = R`, `typ = OE`, HSN UQC, missing place of supply inferred from the recipient GSTIN), recomputes `hash`, strips portal-only metadata, prunes fields the schema does not allow, sorts deterministically and re-validates. |
| **6. Check** | Audits the merged return: HSN/SAC length against turnover, document ranges against the documents present, ledger totals against the HSN summary, and duplicate document numbers. Each check can be disabled, and each finding can be fixed inline. |
| **7. Download** | Writes `GSTR1_<GSTIN>_<MMYYYY>.json`, plus a JSON or Markdown reconciliation report. |

Everything runs locally. There is no server-side component.

---

## Merge rules by section

Identity keys are the document/summary keys used by the GST return, not the position in the file.

| Section | Table | Matched on | Behaviour |
| --- | --- | --- | --- |
| `b2b` / `b2ba` | 4 / 9A | recipient GSTIN + invoice number (amendments use original invoice) | Union invoice fields and line items. Exact copies collapse. A missing `rchrg`, `inv_typ`, POS or value is filled from another file. Genuine conflicts keep the first value and are listed. |
| `b2cl` / `b2cla` | 5 / 9A | place of supply + invoice number (amendments use original invoice) | Same as B2B. |
| `exp` / `expa` | 6 / 9A | export type + invoice number (amendments use original invoice) | Same as B2B. |
| `cdnr` / `cdnra` | 9B / 9C | recipient + note type + note number | Notes are kept grouped under `ctin.nt`; fields and items are unioned. |
| `cdnur` / `cdnura` | 9B / 9C | note type code + note type + note number | Flat notes; fields and items are unioned. Grouped input is flattened to the upload shape. |
| `b2cs` / `b2csa` | 7 / 10 | supply type + POS + `typ` + rate (+ original month for amendments) | Values are **summed** by default: two branches can legitimately have separate supplies on the same key. Switch to “Keep first” for duplicate copies. Exact duplicate rows always collapse. |
| `nil` | 8 | supply type | Amounts summed. Exact duplicate rows collapse. |
| `at`, `atadj`, `ata`, `atadja`, `txpd`, `txpda` | 11A / 11B | POS + supply type (+ rate, original month) | Nested `itms` merged and summed rate-wise. Flat input is converted to the nested upload shape. |
| `hsn` | 12 | HSN/SAC + rate + UQC | Rows summed; serial numbers renumbered. Keeps `hsn_b2b` / `hsn_b2c` split, and accepts legacy `data`. |
| `doc_issue` | 13 | document type + numbering series (`from`/`to`) | Identical series collapse; overlapping or adjacent ranges are unioned with the larger counts; separate series are kept. |
| `eco`, `ecob2b`, `ecob2c`, `supeco`, … | 14 / 15 | document or summary key, where known | Generic union; documented keys are used for the known shapes. |

**What is added:** only quantities — taxable value, tax heads, cess and quantity. Fields that identify a bucket (rate, place of supply, supply type, HSN/SAC, UQC, period) are never added, because adding them would move the row to a different bucket.

**Why summaries add and documents do not:** an invoice is a document — the same invoice number in two files is the same invoice, so it must be completed, never doubled. A B2CS or HSN row is an aggregate key — two files can carry different supplies that land on the same POS + rate, so the values must add up. Exact duplicates are collapsed in both cases.

---

## Before you merge

- **Different GSTINs stop the merge.** Files from two clients can never be one return; a red banner names which file belongs to which GSTIN.
- **Several months for one GSTIN** is allowed but needs confirmation: the latest month is proposed as the return period, since combining months is usually a quarter or a corrected filing.
- **Blank and negative rows** are kept as found. Turning on *Skip blank entries* drops empty rows; *Convert negative entries to positive* removes negatives in one click, at the cost of breaking the HSN reconciliation, which must then be fixed by hand.

## Output format

The downloaded return is indented with four spaces by default — the same as the
GST Offline Tool and the GSTR-1 validators write — so a file from this tool and
a validator's re-saved copy can be compared directly. The **Indent** setting in
the output bar also offers two spaces or a tab, and a **Trailing newline**
toggle, off by default.

Whitespace carries no meaning in JSON; this is for diffing, not for the portal.

Only two differences remain between our file and gsttool.in's copy of the same
return: it escapes `/` as `\/` (PHP's default, still valid JSON), and it
silently changes two values — a credit note whose `val` disagreed with its line
items, and a blank HSN code it fills with an invented one. This tool keeps the
original values and flags both in the Checks tab instead.

## Schema

The GSTN does not publish a formal JSON Schema for the GSTR-1 upload file. The schema shipped here (`schema/gstr1.schema.json`) is derived from:

- the GSTN **Returns Offline Tool 3.2** upload format (`version: "GST3.2.x"`, `hash: "hash"`),
- the GSTR-1 **Save GSTR1 data** API attribute sheets, and
- publicly documented portal round-trip files.

It covers the root identity (`gstin`, `fp`, `version`, `hash`, `gt`, `cur_gt`), 32 section definitions including amendments, advances, HSN, document ranges and e-commerce tables.

### Strictness

- **Input files** are checked strictly for types, required fields, enums, patterns and dates. Unknown keys and portal-generated metadata are reported as warnings, because every portal download carries internal fields.
- A small set of required fields the merger can safely supply (`rchrg`, `inv_typ`, and the supply type of advances) is reported as a warning with “will be filled during the merge”.
- **Output** is validated with the same schema, treating every finding as an error. The download is enabled only when the return identity is resolved. If schema errors remain, the primary download is replaced with an explicit “Download anyway” action.

Run the validator yourself with any draft-07 implementation:

```bash
python3 - <<'PY'
import json, jsonschema
schema = json.load(open('schema/gstr1.schema.json'))
data = json.load(open('GSTR1_27ZZZZZ9999Z1Z8_042026.json'))
jsonschema.validate(data, schema)
print('valid')
PY
```

The portal remains the final authority. The report exists so every change can be traced before filing.

---

## Checks and fixes

The **Checks** tab audits the merged return after the merge and lets you fix what it finds. Nothing is changed without your action, and every check can be switched off — the tool always states what it is skipping.

| Check | What it compares | What you can do |
| --- | --- | --- |
| **HSN / SAC length** | Every HSN summary code against the length the law requires for your turnover: above ₹5 crore ⇒ 6 digits, above ₹1.5 crore ⇒ 4 digits, otherwise none. Enter the turnover, or just tick *above ₹5 crore*. | See each short code, its length, the required length and its path; correct it in place. |
| **Document coverage** | Sections that carry documents (B2B, B2CL, exports, credit/debit notes) against the Table 13 document ranges. An invoice present without a matching range is flagged, per document type. | Add or edit the range; the flag clears when the range covers the documents. |
| **Ledger vs HSN** | Taxable value of B2B + credit/debit notes vs `hsn_b2b` (registered), B2CS vs `hsn_b2c` (consumer), and both together. | See the difference and the amounts on each side, then adjust either side. Only taxable value is compared, because IGST and CGST/SGST can legitimately differ for the same supply. |
| **Duplicate document numbers** | The same invoice or note number used under two different recipients. The portal requires document numbers to be unique. | Pick the copy to keep; the other is dropped, empty groups are removed, and the removal can be undone. |
| **Duplicates between files** | Every document and summary row that arrived in more than one file. | Nothing to fix — it names what the merge collapsed, which files carried it, and whether the copies differed. |
| **HSN code merge** | Rows in `hsn_b2b` or `hsn_b2c` that share an HSN/SAC code but were split by unit of measure. | Combine them into one line, adding taxable value, quantity and tax. Rows at different rates are left apart and reported. |

Any field in any section can be edited in place. Edits are re-validated immediately and listed in the report with their path, old value and new value. Reset returns a field to the merged value.

See [CHANGELOG.md](CHANGELOG.md) for what changed in each version.

---

## Fidelity and reconciliation report

Nothing is changed silently. The **Reconciliation** tab and the downloadable report contain:

- rows in each file vs rows in the output;
- exact duplicates collapsed;
- overlapping records merged and fields completed;
- summary values added, with the first value, other value and result;
- unresolved conflicts, with the chosen value and resolution;
- user edits, with path, old value and new value;
- duplicate documents removed, with the copy kept;
- safe defaults and inferred values, with paths;
- portal metadata removed (`chksum`, `cflag`, `updby`, …);
- non-schema fields dropped, with paths and values;
- input totals vs output totals, with the difference.

If a field is not in the schema, it is removed from the default download so the file stays conformant, but it is listed in the report. Disable **“Strip non-schema fields”** in the output tab to keep a full-fidelity copy.

---

## Project structure

```
index.html                 UI shell
css/app.css                design system, light/dark, responsive
js/gstr1-schema.js         schema + section registry (source of truth)
js/gstr1-core.js           normalise → validate → analyse → merge → report
js/app.js                  UI controller
js/demo.js                 generated demo fragments
schema/gstr1.schema.json   generated schema (downloadable)
samples/*.json             three overlapping fragments
tests/merge.test.js        merge engine tests (Node, no dependencies)
tests/checks.test.js       checks, edits and duplicate tests (Node)
CHANGELOG.md               version history
tools/make-samples.js      regenerates samples + demo
serve.py                   tiny static server
```

The core is a UMD module, so the same code runs in the browser and under Node.

---

## Command line

The same engine is available without the UI:

```bash
# validate one or more files and print per-file + output issues
node tools/validate.js samples/branch-mumbai-april.json samples/branch-pune-april.json

# merge to a file and write the JSON report next to it
node tools/validate.js --merge out/GSTR1_merged.json file1.json file2.json
```

Exit code is `0` only when every input and the merged output are schema-valid. A `.report.json` is written beside the merged file.

## Tests

```bash
npm test                 # merge + checks suites
node tests/merge.test.js
node tests/checks.test.js
```

The suite covers:

- complementary halves of one invoice;
- exact duplicates;
- aggregate-row summing;
- HSN summing and renumbering;
- overlapping document ranges;
- flat advances → nested `itms`;
- flat CDNUR notes;
- amendments;
- GSTIN / period conflicts and overrides;
- invalid dates;
- strict pruning vs full-fidelity output;
- portal metadata removal;
- deterministic ordering;
- schema validity of the full sample set;
- real-world dialect normalisation;
- blank HSN codes preserved with a warning rather than invented;
- field-completion counts not inflated by first-seen groups;
- HSN length against turnover, and the check being switchable off;
- document coverage per document type;
- ledger vs HSN reconciliation, including groups with no HSN rows;
- duplicate detection across recipients, removal, and undo;
- inline edits, including an edit that breaks the schema;
- identity overrides recorded in the report;
- summary values equal to the running total still being added;
- the tax rate and other identity fields never being summed;
- totals being identical whatever order the files arrive in.

---

## Limitations

- **JSON only.** ZIP downloads from the portal must be unzipped first; Excel conversion is out of scope.
- **Invoice-number uniqueness is not guessed.** If two branches both use `INV-001`, both documents are kept and the output is flagged, because silently renumbering an invoice would break the invoice series. Renumber at the source.
- **Summary summing is a policy, not a truth.** The default treats same-key summary rows as separate supplies. If you are merging duplicate copies instead, choose “Keep first”.
- **No net liability calculation.** The totals are gross section totals. Credit notes and amendments are not netted into a single payable figure; GSTN computes the effect against the original return.
- **The schema is derived, not published by GSTN.** It matches the offline-tool upload shape and the documented API fields, but portal-side business rules can still reject a file that is structurally valid.
- **`hash` is written as `"hash"`**, exactly as the offline tool does. The portal regenerates/ignores the checksum on upload.
- **Blank HSN/SAC codes are preserved**, because inventing one would be worse than flagging it. The output stays schema-valid but carries a warning to fix the code before upload.
- **Files above 5 MB** are merged, but the output is flagged: the portal / offline tool accepts uploads up to 5 MB, so the return may need to be split.

---

## Privacy

Files are read with the browser's `File` API and merged in memory. There are no network requests, no analytics and no server. Closing the tab clears the workspace.

No real taxpayer data is included in this repository. Samples, tests and the in-browser demo use synthetic GSTINs and invoice numbers.

Not affiliated with GSTN or the Government of India.

---

## Contributing

Issues and pull requests are welcome. Please do not attach real GST returns, GSTINs, PANs, names or invoice data to an issue or pull request. Use the synthetic sample files in `samples/` or anonymised reproductions.

Run the test suite before opening a PR:

```bash
node tests/merge.test.js
```

---

## License

GNU Affero General Public License v3.0. See [LICENSE](LICENSE).

Copyright (C) 2026 GST Tools contributors.
