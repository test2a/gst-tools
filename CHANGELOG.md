# Changelog

All notable changes to the GST Tools project are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

The version shown in the app's footer corresponds to the top entry below.

## [Unreleased]

Nothing yet.

## [1.9.0] — 2026-12-14

### Added

- **Merge spreadsheets with JSON.** The GSTR-1 Merger reads `.xlsx`, `.xlsm`,
  `.csv` and `.tsv` alongside JSON. A sheet is read into the GSTR-1 sections its
  header describes (B2B, B2CL, exports, CDNR / CDNUR, B2CS, HSN, advances,
  documents issued, nil) and then merged exactly like a JSON file. Headers are
  matched through a vocabulary ("Taxable Value (₹)", "TXVAL", "UOM" …), amounts
  and rates are cleaned ("1,00,000", "₹18,000", "18%"), dates are normalised to
  `DD-MM-YYYY`, and a `Meta` sheet supplies the GSTIN and period. Each file card
  says which tables it became and what was not read.
- **One table reader** (`js/gst-xlsx.js`): a dependency-free XLSX reader (ZIP,
  shared strings, dates, cached formula values, multiple sheets) and a
  delimiter-aware CSV reader, shared by both tools.
- **GSTR-9 HSN Summary** (`gstr9-hsn.html`): Table 17 / Table 18 of the annual
  return, built from JSON, CSV, Excel or a paste out of Excel. Rows are checked
  against the real HSN/SAC master (22,468 codes) and the 46 UQC codes, the
  service/goods rule, the turnover digit rule, and the portal's one-line-per-key
  rule. Rate arithmetic is the merger's own, so the monthly and annual tools
  agree to the paisa. Rows can be added, edited, duplicated, split, moved,
  combined, deleted and undone; the result downloads as JSON, as a whole GSTR-9
  document, as CSV, or as a block copied back into Excel.
- **HSN / UQC masters** (`js/masters.js`) generated from the GSTN master, with
  `node tools/make-masters.js --in <file.json>` to refresh them.

### Changed

- The GSTR-1 Merger's drop zone accepts JSON, CSV and Excel, and the header
  says so.

### Tests

- 151 passing (`merge` 35, `checks` 72, `hsn` 26, `spreadsheet` 18).
- The merger's `checkHsnRate` is exposed read-only as `__checkHsnRate` so the
  GSTR-9 tool's arithmetic can be tested against it row for row.

## [1.8.1] — 2026-12-12

### Fixed

- **Combining HSN rows could change the totals, breaking the reconciliation.**
  The combine step rounded after adding, so three rows of 0.005 became 0.02
  instead of 0.015, and three rows of 0.001 of tax rounded away to nothing.
  The reconciliation ties to those totals, so switching the option on could
  move a return that had reconciled out of balance. Values are now summed
  exactly, with no rounding, exactly as the merge itself treats them.

- Added regression tests that compare every total (taxable, quantity, all tax
  heads) with the option on and off across awkward decimals, negative rows and
  long fractional values, and that assert the reconciliation is identical.
  Checks 70 -> 72.

## [1.8.0] — 2026-12-12

Text and amount fields can now be cleaned of characters that carry no meaning
in a return and that some validators reject outright.

### Added

- **Clean text and amounts** (Checks, off by default). In descriptions, units
  and supply-type labels, only letters, digits, space and `- / \ .` are kept;
  commas, colons, brackets, `&`, `%` and the like are removed with a space left
  in their place, so "V BELT: 106 SPB 1340" becomes "V BELT 106 SPB 1340" and
  words are never glued together. Amounts pasted out of a spreadsheet
  ("1,234.56", "₹ 2,500") become numbers. Every change is listed in the report.

### Why

- A colon inside a description makes gsttool.in's validator reject the whole
  file as malformed JSON. On a real return, the file fails with the option off
  and passes with it on; the JSON is valid either way, so this works around a
  defect in that tool as much as it cleans the data.
- Real descriptions carry commas, colons and brackets as a matter of course.

### Notes

- Off by default: it changes filed values, and the portal accepts these
  characters in descriptions. Turn it on if a validator rejects your file.
- A value that is not a number even after cleaning is left unchanged, so the
  schema still reports it rather than silently becoming zero.

## [1.7.0] — 2026-12-12

Built around one real multi-file return: three exports of the same month that
overlapped heavily, carried negative HSN values, and mixed several months.

### Added

- **Combine HSN rows with the same code** (Checks, off by default). Within
  `hsn_b2b` or `hsn_b2c`, rows sharing an HSN/SAC code are combined and every
  value added (taxable, quantity, IGST, CGST, SGST, Cess). The unit of measure
  is no longer part of the key, so one code split across NOS and SET becomes one
  line. Rows at different rates are never combined and are reported instead.
- **Duplicates between the files you added**: names every document and summary
  row that arrived in more than one file, shows which files by export time, and
  marks the copies that differ. Previously only the count was shown.
- **Different GSTINs block the merge** with a red banner naming which file
  belongs to which GSTIN, because that is two clients, not one return.
- **Several months for one GSTIN** proposes the latest month as the return
  period and waits for confirmation, since combining months is usually a
  quarter or a corrected filing.
- **Convert negative entries to positive**, off by default, with a standing
  warning that it makes the HSN wrong and must then be fixed by hand.
- **Skip blank entries**, off by default, with a report of what was skipped.
- Edit tab: delete a row, add a row, merge similar HSN rows, a reconciliation
  strip showing the current difference, and a per-row badge when a row's tax
  does not follow its rate.

### Fixed

- **Negative amounts were rejected.** HSN and B2CS rows legitimately carry
  negatives when credit notes are netted in; the schema reported 25 false
  errors on a real return and blocked the download. Any money or quantity field
  now accepts a negative; only counts stay non-negative.
- **Tab switching jumped to unrelated sections.** A tab rendered as a link
  carried a hash and the browser followed it, landing the user on the marketing
  copy. Tabs no longer navigate and now open at the top of the chosen tab.
- The header's How it works / Schema / FAQ links hide while a merge is open and
  become "Back to work".
- Deleting the last row of a table now says the section is empty, instead of
  appearing to break the editor.

### Notes

- Checked against gsttool.in's validator: a colon inside a description field
  (`"V BELT: 106 SPB 1340"`) makes its parser fail with a JSON syntax error.
  The file itself is valid. Removing the colon makes the identical file pass.

## [1.6.0] — 2026-12-11

The JSON indent of the downloaded return is now a setting, defaulting to the
four spaces the GST Offline Tool and the GSTR-1 validators write.

### Added

- **Indent setting** in the merge-output bar: 4 spaces (default), 2 spaces, or
  tab. A file we write and one gsttool.in re-saves now differ only in their
  parser-optional `\/` escaping, so the two can be diffed directly.
- **Trailing newline** toggle, off by default, matching the Offline Tool.
- One test covering all four combinations and asserting they parse to the same
  document.

### Notes

- Whitespace carries no meaning in JSON, so this changes nothing the portal
  reads. It exists so a submitted file and a validator's copy are comparable.
- When checked against gsttool.in's validator, the November return passes with
  zero errors. That tool also silently rewrites two values on that file: a
  credit-note `val` that disagreed with its own line items, and a blank HSN
  code it replaces with an invented one. This merger deliberately keeps the
  original values and flags both instead, so nothing is changed without the
  user seeing it.

## [1.5.0] — 2026-12-11

Editing the merged return is now its own tab. It was reachable before, but only
at the bottom of the Checks tab, roughly three thousand pixels down a five
thousand pixel page, with nothing on the page pointing to it.

### Added

- An **Edit** tab that opens straight onto the section switcher (B2B, B2C,
  CDNR, B2CS, HSN and the rest), so every field is two clicks away.
- Sections with no rows in the current return are dimmed rather than shown as
  if they hold data.

### Note

- Editing was never missing: B2B exposed 48 fields, CDNR 15 and B2CS 9 on the
  demo. The problem was discovery, not capability.

## [1.4.0] — 2026-12-11

The ledger totals in the HSN reconciliation now settle credit and debit notes
the way the return does, which makes a clean return tie on every head.

### Fixed

- **Credit notes were added instead of subtracted.** The HSN summary is net of
  credit notes, because a credit note reverses a supply already reported. The
  ledger side summed the notes on the same side as the invoices, so every
  return with a credit note carried a false difference of twice the note
  value. A November return with seven credit notes showed a 1,24,516 gap that
  did not exist; with the notes netted, all five heads tie to the paisa.
- Debit notes now add, as they should.
- The sign was being lost as well as inverted: `ntty` sits on the note while
  the tax sits on the note's line items, so the sign never reached the
  amounts. The walk now carries the sign down from the note.

### Tests

- A credit note now balances against a net HSN row (1,000 less 100 = 900).
- A debit note adds (1,000 plus 100 = 1,100).
- Checks suite 52.

## [1.3.0] — 2026-12-11

Every HSN/SAC summary row is now re-costed from its own rate, so a row whose
taxable value and rate do not reproduce its tax heads is reported with the
working shown.

### Added

- **HSN rate check.** For each summary row:
  - IGST only: IGST must equal taxable x rate.
  - CGST/SGST only: each must equal taxable x rate / 2.
  - Both IGST and CGST/SGST: the row is split first. IGST / rate gives the
    taxable taxed inter-state; the rest of the taxable is intra-state, and
    rate / 2 on that gives the CGST and SGST that should be there. The gap
    against the given figures is reported.
  - Tax on a nil-rated row, a rated row with no tax, and an IGST figure that
    implies more taxable than the row holds are all reported.
- The gap on a mixed row is reported even when it is a paise: a summary row is
  the sum of many invoices, and this is the one place a few paise of drift
  hides. A gap within rounding is a warning to look at; a larger one is an
  error that blocks a clean result.
- A "HSN / SAC rate check" card shows each finding with the arithmetic, and a
  separate switch turns the check off.

### Notes

- Tolerance is half a paisa per figure, not a percentage. A percentage
  tolerance would have passed a 97-rupee error on a large row.
- Checked against a real November return: 31 rows, no errors, and one
  CGST/SGST gap of 15 paise on a 2.15-crore row, reported as rounding.

## [1.2.0] — 2026-12-11

The ledger-vs-HSN check now compares every tax head, not just taxable value, and
the HSN editor separates B2B from B2C so each can be fixed on its own.

### Added

- **Head-by-head reconciliation.** For each group (registered, consumer, all),
  taxable value, IGST, CGST, SGST and Cess are compared against the HSN/SAC
  summary separately, with a one-rupee tolerance per head. Previously only
  taxable value was compared, so a state that charged the right total tax under
  the wrong head passed unnoticed.
- Failing heads are named in the group header and highlighted row by row, so a
  reader sees which head disagrees without scanning for it.
- Invoice value is shown for reference only and never counts as a failure: HSN
  rows carry no invoice value, so there is nothing legitimate to compare it with.
- Numeric strings in the input (`"10467.6"` as well as `10467.6`) are coerced, so
  a file that mixes both still ties.
- **HSN editor split by table.** The edit panel now shows B2B supplies, B2C
  supplies and legacy `data` rows as separate blocks, each with its own row
  count and edited counter, so a fix to a B2B row cannot be mistaken for a B2C
  edit.
- Nine head-level reconciliation tests (43 in the checks suite).

### Fixed

- **Ledger invoice value was `NaN`.** Reconciliation summed the ledger with a
  helper that never returned invoice value, so `0 + undefined` poisoned the
  figure. The sum is now computed and matches the invoices.
- HSN rows in the editor were all labelled "HSN", making a B2B row
  indistinguishable from a B2C row; each row now carries its table.

## [1.1.0] — 2026-12-10

Adds a **Checks** tab: the merger now audits the merged return the way a reviewer
would, lets you fix what it finds, and records every action. Every check can be
switched off, but the reason and the consequence are always stated.

### Added

- **Checks tab** with four reconciliation checks and their settings.
- **Turnover setting — HSN/SAC length.** Enter the annual aggregate turnover, or tick
  *above ₹5 crore*. The tool then derives the statutory minimum HSN length
  (above ₹5 Cr ⇒ 6 digits, above ₹1.5 Cr ⇒ 4 digits, otherwise none) and lists every
  summary row whose code is shorter, with the code, its length, the required length
  and its exact path. A "correct and re-check" field fixes a code inline.
- **Document coverage.** If a section with documents (B2B, B2CL, exports, credit/debit
  notes) is present but the matching Table 13 document range is empty or missing, it is
  flagged. The document types are listed separately, so a missing credit-note range is
  reported as such.
- **Ledger vs HSN reconciliation.** Three groups are compared on taxable value:
  registered (B2B ↔ `hsn_b2b`), consumer (B2CS ↔ `hsn_b2c`) and all. A non-zero
  difference is shown per group with the amounts on each side, so the user can see what
  to adjust. Groups with no HSN rows at all are reported, not treated as errors.
- **Duplicate document numbers.** The same invoice or note number under two different
  recipients (the portal requires document numbers to be unique) is listed with both
  copies side by side. Choose which copy to keep; the other is dropped from the output,
  and the removal can be undone. The merged file stays schema-valid.
- **Inline editing.** Any merged value can be edited in place from the section tables
  or the Checks cards. Edits are re-validated immediately and listed in the report with
  their path, old value and new value. A reset returns the field to the merged value.
- **Bypassable settings.** Every check has its own switch and *Disable all checks* is one
  click away. A switched-off check is shown as switched off, and the output banner
  continues to state how many items are still flagged whenever a check is on.
- **`report.edits`** in the JSON report: applied edits, skipped edits (with the reason)
  and duplicates removed.

### Changed

- The summary bar and the output tab now reflect *checks* status as well as schema
  validity, and link straight to the items that still need attention.
- Empty recipient groups are dropped after a removal, so the output never carries an
  empty `inv` / `nt` array.
- Section explorer rows can carry per-field statutory notes (HSN length, and so on).

### Fixed

- **Summary values that equal the running total were dropped.** Merging three files with
  taxable values 100, 200 and 300 produced 300, silently losing the third supply. Numbers
  in a summary row are now always added; only genuinely identical rows are collapsed
  (and only when *Keep first* is selected).
- **The tax rate, place of supply and supply type were being added.** Merging three 18%
  rows produced `rt: 54`, which also pushed each row into a different summary bucket and
  stopped later files from merging into it. These fields identify a bucket and are now
  left alone.
- **Totals depended on file order by a paisa.** Rounding after every addition meant
  `merge([a, b, c])` and `merge([c, b, a])` could differ. Sums are now computed in exact
  paise, so every order gives the same total.
- Duplicate detection now scans every section row rather than only rows inside a group,
  so duplicates across recipients are found.
- A resolved duplicate remains visible in the Checks card, so it can be undone after
  the merge re-runs.
- 92 malformed-input fuzz cases no longer throw; single-object sections are wrapped,
  a UTF-8 BOM is tolerated, and keys such as `__proto__` are ignored.
- Document ranges no longer add up when a range is cancelled (from/to swapped or equal
  counts) are padded deterministically.
- HSN `desc` is optional, `cdnur` `typ` accepts the documented trio, `b2csa` carries
  `itms`, `nil` `sply_ty` accepts its four codes, and flat export items are converted
  to the upload shape.

## [1.0.0] — 2026-12-09

First public release, the GSTR-1 Merger.

### Added

- Merge multiple GSTR-1 JSON files into one schema-valid, portal-ready return, fully
  in the browser.
- Draft-07 schema validation of every input and the output, plus semantic checks
  (GSTIN check digits, period, dates, invoice value vs line items, tax split, B2CL
  thresholds, HSN rules, document-range arithmetic).
- Identity-keyed reconciliation by section: documents matched and completed, summaries
  summed by default, exact duplicates collapsed, and every change recorded.
- Per-file section explorer, stating what the first file contains, what each later file
  adds, and what the output contains.
- Reconciliation report download (JSON or Markdown) next to the return.
- Synthetic demo and three overlapping sample files, plus a Node CLI
  (`tools/validate.js`) using the same engine.
- Test suite with no dependencies (`node tests/merge.test.js`).

---

## Version history quick view

| Version | Date | Headline |
| --- | --- | --- |
| 1.8.1 | 2026-12-12 | Fix: combining HSN rows changed totals and broke the reconciliation |
| 1.8.0 | 2026-12-12 | Optional cleaning of text and amounts for validators that reject symbols |
| 1.7.0 | 2026-12-12 | HSN code merge, source duplicates, GSTIN/period guards, row edit controls |
| 1.6.0 | 2026-12-11 | JSON indent is a setting (4 spaces default, matching the Offline Tool) |
| 1.5.0 | 2026-12-11 | Edit is its own tab; the editor was buried on the Checks tab |
| 1.4.0 | 2026-12-11 | Credit notes netted in ledger-vs-HSN, so a clean return ties |
| 1.3.0 | 2026-12-11 | HSN/SAC rate check: every summary row re-costed from its rate |
| 1.2.0 | 2026-12-11 | Head-by-head ledger-vs-HSN reconciliation; HSN editor split into B2B / B2C |
| 1.1.0 | 2026-12-10 | Checks tab: HSN length, document coverage, ledger reconciliation, duplicates, inline edits, changelog |
| 1.0.0 | 2026-12-09 | First release of the GSTR-1 Merger |
