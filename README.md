# GST Tools

**Free, local-first GST utilities for India.** No sign-up, no server, no data leaving your browser.

[![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-blue.svg)](LICENSE)
[![GitHub Pages](https://img.shields.io/badge/live-GitHub%20Pages-brightgreen.svg)](https://test2a.github.io/gst-tools/)
[![Tests](https://img.shields.io/badge/tests-151%20passing-brightgreen.svg)](tests/hsn.test.js)

**Live tool:** https://test2a.github.io/gst-tools/

## Tools

| # | Tool | What it does | Open |
| --- | --- | --- | --- |
| 01 | **GSTR-1 Merger** | Merge GSTR-1 JSON **and Excel / CSV exports** into one schema-valid return, with section-wise reconciliation, HSN / document / ledger checks and inline fixes. | [Launch](https://test2a.github.io/gst-tools/) |
| 02 | **GSTR-9 HSN Summary** | Build the annual HSN summary (Table 17 / 18) from JSON, CSV, Excel or a paste, matched against the real HSN/SAC and UQC masters and re-costed at each row's rate. | [Launch](https://test2a.github.io/gst-tools/gstr9-hsn.html) |

Each tool is a self-contained, client-side page. They share the HSN rate arithmetic (`js/gstr1-core.js`) and the HSN / UQC masters (`js/masters.js`), so the monthly and annual tools agree to the paisa.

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

## Merging Excel and CSV files

The merger reads `.json` as before, and now also `.xlsx`, `.xlsm`, `.csv` and `.tsv`. A spreadsheet is **not** merged cell-by-cell: it is first read into the GSTR-1 sections it describes, then merged exactly like a JSON file. The section is taken from the sheet's own header row, not from its file name.

| Header in the sheet | Read as |
| --- | --- |
| recipient GSTIN + invoice number (+ place of supply) | **B2B** — rows grouped by recipient, lines summed per invoice and rate |
| invoice number + place of supply, no GSTIN | **B2CL** |
| export type + invoice number | **Exports** |
| note number + recipient GSTIN | **CDNR** (grouped by recipient) |
| note number, no GSTIN | **CDNUR** |
| rate + taxable value, with a place of supply | **B2CS** |
| HSN/SAC + rate + taxable value | **HSN** (a `B2B` column chooses the B2B / B2C split) |
| From / To + document type | **Documents issued** (Table 13) |
| advance amount + place of supply | **Advances** (Table 11A) |
| nil / exempt / non-GST columns | **Nil / exempt** (Table 8) |
| GSTIN / Period / Version (a `Meta` sheet or a top block) | the return identity |

Details:

- **Headers are matched through a vocabulary**, not exact strings: "Taxable Value (₹)", "TXVAL" and "Taxable" are the same column; "GSTIN/UIN of Recipient", "Party GSTIN" and "GSTIN" are the same column.
- **Amounts and rates are cleaned**: "1,00,000.00", "₹18,000" and "18%" become numbers.
- **Dates** are read from Excel dates, `DD-MM-YYYY`, `D/M/YYYY` or `YYYY-MM-DD` and written as `DD-MM-YYYY`. A slash date that could be either convention is read day-first (the Indian convention) and counted in the file card.
- **Places of supply** accept a code (`29`, `7`), a padded number or a state name ("Karnataka").
- **Nothing is invented.** A sheet whose header names no section is reported as "Not read" on its file card; a line without a document number or a rate is skipped and counted.
- A workbook with **one sheet per branch or client** is not split automatically — the merger's own rule still applies, so a sheet carrying a different GSTIN from the JSON files stops the merge until you choose the identity.
- An invoice with no value column takes the sum of its lines (taxable + tax), rather than a silent zero.

The engine for this is `js/gstr1-spreadsheet.js`; the one table reader it shares with the GSTR-9 tool is `js/gst-xlsx.js` (a real XLSX reader: ZIP, shared strings, dates, formulas' cached values, multiple sheets — no dependencies).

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

## GSTR-9 HSN Summary

`gstr9-hsn.html` builds the annual HSN summary — **Table 17 (outward)** and **Table 18 (inward)** of GSTR-9 / GSTR-9C — and checks it against the same masters the portal uses.

**Bringing rows in.** One import box takes all of these:

- a block **pasted straight from Excel** (tab-separated, header row included);
- **JSON** — a bare array of HSN rows, or a GSTR-9-shaped file (`hsn_outward`, `hsn: { data: … }`, the 9C variants);
- **CSV / TSV**;
- an **Excel workbook** (`.xlsx` / `.xlsm`), any sheet — a multi-sheet workbook gets a sheet picker.

The header row is matched through the alias vocabulary ("Taxable Value (₹)", "TXVAL", "UOM", "SGST/UTGST" …); a column it does not know is listed as ignored, never guessed into a tax head. Anything above the header (a title block) is skipped, and a `Total` line is not imported as a row.

**Checking every row, like the portal:**

| Check | Rule |
| --- | --- |
| HSN / SAC code | must exist in the GSTN master (`js/masters.js`, 22,468 codes — every chapter, heading and tariff item, plus the service codes). An unknown code is flagged, with the longer codes that do exist under it. |
| Digits | above ₹5 crore of turnover a 6-digit code, above ₹1.5 crore a 4-digit one (enter the turnover, or tick *Above ₹5 Cr*). |
| UQC | must be one of the 46 accepted codes (`NA` … `OTH`). Spreadsheet words like `kg`, `pcs`, `Pkt`, `N/A` fold onto the portal code. |
| Service / goods | a service code (`99…`) must use `NA`, a good cannot. |
| Rate | the row is re-costed at its own rate — IGST against taxable × rate, CGST and SGST against half of it, with the mixed inter/intra split and the paise tolerance of the merger's HSN check. |
| One line per key | the portal holds one row per HSN + UQC + rate. A second row on the same key is a save-time error here too; **Combine repeats** fixes it in one click, adding quantity and every tax head. |

**Editing.** Every cell is editable; a row can be added, duplicated, split into two (one code or rate per row), moved, or deleted. Every action is undoable. Totals (taxable, each head, tax, value) update live. An **Issues** card lists every finding across both tables and jumps to the row and field when clicked.

**Taking it out.** Download a single table as JSON in the portal shape, the whole document (both tables under the offline utility's keys, with GSTIN and FY), a CSV for the worksheet, or copy a tab-separated block straight back into Excel.

**Intermediate work files.** *Save work file* saves the current table (rows with descriptions, turnover settings and reconciliation targets) as a `GSTR9_HSN_work_<table>_<timestamp>.json`. Import several input files one after another, fix each and save it; *Combine work files* then loads any number of those saved files and appends each into the table it came from (a work file remembers whether it is Table 17 or Table 18), ready for the Combine buttons. A work file imported through the normal Import box is routed the same way.

The tables are kept in the browser's local storage, so a reload does not lose work; clearing site data clears them. Nothing leaves the device.

`node tools/make-masters.js --in <file.json>` refreshes the HSN/SAC master from the portal's own `HSN_SAC.xlsx` (converted to JSON rows `{ code, desc, type }`), and `node tools/make-masters.js` re-normalises the copy in the file.

---

## Project structure

```
index.html                      GSTR-1 Merger UI shell
gstr9-hsn.html                  GSTR-9 HSN Summary UI shell
css/app.css                     design system, light/dark, responsive
css/hsn.css                     GSTR-9 HSN page specifics (on the same tokens)
js/gstr1-schema.js              schema + section registry (source of truth)
js/gstr1-core.js                normalise → validate → analyse → merge → report
js/app.js                       GSTR-1 Merger UI controller
js/demo.js                      generated demo fragments
js/masters.js                   HSN/SAC + UQC masters (generated index)
js/gst-columns.js               spreadsheet header ↔ field vocabulary
js/gst-xlsx.js                  XLSX/CSV table reader (ZIP, no dependencies)
js/gstr1-spreadsheet.js         spreadsheet → GSTR-1 document
js/gstr9-hsn.js                 GSTR-9 HSN engine (import, checks, edits)
js/gstr9-hsn-app.js             GSTR-9 HSN UI controller
schema/gstr1.schema.json        generated schema (downloadable)
samples/*.json                  three overlapping fragments
samples/gstr9-hsn-demo.xlsx     the GSTR-9 demo rows as a real workbook
tests/merge.test.js             merge engine tests (Node, no dependencies)
tests/checks.test.js            checks, edits and duplicate tests (Node)
tests/hsn.test.js               GSTR-9 HSN: masters, checks, import, edits, export
tests/spreadsheet.test.js       spreadsheet → GSTR-1, through the real engine
tests/helpers/xlsx-fixture.js   tiny XLSX writer used by the tests
CHANGELOG.md                    version history
tools/make-samples.js           regenerates samples + demo
tools/make-masters.js           regenerates the HSN/SAC index in masters.js
serve.py                        tiny static server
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
npm test                    # all four suites
node tests/merge.test.js
node tests/checks.test.js
node tests/hsn.test.js
node tests/spreadsheet.test.js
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
- totals being identical whatever order the files arrive in;
- HSN/SAC and UQC masters: goods, services, unknown codes, aliases;
- the GSTR-9 rate arithmetic agreeing with the merger's, row for row;
- GSTR-9 import from CSV, TSV, JSON (bare array and GSTR-9 shaped) and a real XLSX file;
- the portal's one-line-per-key rule, and Combine adding quantity and tax;
- GSTR-9 edits (update, add, duplicate, split, move, remove) and undo;
- the upload row having no internal id, and CSV export round-tripping;
- a spreadsheet becoming a schema-valid GSTR-1 document, then merging through the engine;
- Excel dates, state names as places of supply, `₹`-and-comma amounts, `18%` rates;
- section classification (B2B, B2CL, CDNR, CDNUR, exports, HSN, advances, documents, nil);
- sheets that cannot be read being reported, not guessed;
- a document with no value column taking its lines' value.

---

## Limitations

- **Portal `.zip` downloads must be unzipped first.** The JSON inside (or a `.xlsx`, `.csv`) can then be dropped in. `.xls` (the old binary format) is not read: save it as `.xlsx` or `.csv`.
- **A spreadsheet is read as GSTR-1 tables, not as a free-form sheet.** The header row has to name the columns (invoice number, GST rate, taxable value, …); a sheet that does not is reported as unread instead of being guessed at. Amendment tables (B2BA, B2CLA, CDNRA …) are not recognised from a header without an "original invoice number" column.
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
