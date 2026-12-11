---
name: sheet
description: "Read, write, format, calculate, and verify sheet units with the Lite Interface."
---

# Sheet unit reference

`execute` provides `univerAPI`, `api` (the same object), and `workbook` (`FWorkbook` bound by `--unit`). Examples from `univer api show` use `univerAPI`. Never redeclare these injected variables. `execute` is ESM and has no `require`.

## Facade model

Four-level hierarchy (most reads and edits happen on `FRange`):

`api` (`FUniver`) → `workbook` (`FWorkbook`) → `sheet` (`FWorksheet`) → `range` (`FRange`)

- **Sheets**: `getActiveSheet()`, `getSheetByName("Sheet1")`, `getSheets()`, `getSheetName()` (`FWorksheet` has no `getName()`), `insertSheet(name)`, and `deleteSheet(sheetOrId)` (pass an `FWorksheet` instance or `sheetId`, never a sheet name).
- **Indexing & bounds (1-based A1 vs 0-based numeric)**:
  - **Prefer 1-based A1 strings** (``sheet.getRange(`A1:E${lastRow + 1}`)``) to avoid off-by-one shifts.
  - **Every numeric worksheet API is 0-based**: `getRange(row, col, numRows, numCols)` (`"B3:D9"` = `getRange(2, 1, 7, 3)`), `getLastRow()` / `getLastColumn()` (0-based last stored index, so row count = `getLastRow() + 1`), and row/column mutations (`deleteRows`, `insertRowsBefore`, `hideRows`).
  - **Grid capacity**: read bounds with `getMaxRows()` / `getMaxColumns()` (`FWorksheet` has no `getRowCount()`). `getRange(...)` throws `Range is out of bounds` past capacity—clamp reads to capacity, and call `setRowCount(n)` / `setColumnCount(n)` before writing beyond it.
- **Merges & structural batching**:
  - Merge / unmerge with `range.merge()` and `range.breakApart()` (no `unmerge()`). `sheet.getMergedRanges()` returns `FRange[]` directly (`r.getA1Notation()`).
  - Merge contiguous row deletions into bottom-up `deleteRows(start, count)` calls instead of deleting one row per loop iteration; for many scattered deletions or shifting a subset of columns, rewrite via `getCellDataGrid()` + `clear().setValues(kept)` (see [Rows and outline](references/rows-and-outline.md)).

## Reading evidence

- Sheet name, unit name, and file name are distinct. Run `univer inspect workbook <file> --unit <id> (--trunk|--worktree <id>) --json` for sheet names, `usedRange`, `data.regions`, `mergedRanges`, `notes`, `comments`, `filter`, `freeze`, `tables`, `pivotTables`, `conditionalFormatting`, `dataValidation`, and `drawings`.
- `univer inspect range <A1:C9> <file> --worksheet name:<sheet> --unit <id> (--trunk|--worktree <id>) --json` requires one explicit worksheet selector (`name:`, `id:`, or 1-based `index:`) and accepts multiple A1 ranges. Its `--json` output is authoritative for `{ v, t, displayValue, f }`, but omits `s` (style and number format) and `p` (rich text); read those with `getCellDataGrid()`, `getCellStyles()`, or `getCellStyleData()` through `execute`.
- Text-mode `inspect range` returns only display values and is not evidence of stored values.

## Values

Cells are structured `ICellData`: `{ v, t, f?, si?, s?, p? }` — raw stored `v` (also cached formula result), type `t` (`1` text, `2` number, `3` boolean `1`/`0`, `4` forced text), formula `f` / shared-formula `si`, style `s` (workbook style ID when read; inline `IStyleData` when writing; `s.n.pattern` formats display without changing `v`), and rich text `p` (overrides displayed `v`).

- **Read**: use `getCellData()` / `getCellDataGrid()` for authoritative `{ v, t, f, s }`, `getRawValues()` for computation/matching, and `getDisplayValues()` for formatted visible text. Avoid `getValue()` / `getValues()` for authoritative reads (formatted dates/currencies coerce to display strings and booleans to `1`/`0`), and never write display text back as `v`.
- **Imported types**:
  - Imported numeric cells (`t: 2`) may store numeric strings such as `{ v: "42", t: 2 }`; `setValues()` normalizes them to numbers (`42`). Coerce with `Number(v)` when computing or comparing across snapshots.
  - After importing `.csv` / `.tsv`, inspect each column's stored `t` and formulas before computing: a single `N/A`, `-`, or `1,234` imports the whole column as text, and leading `=` imports as forced text.
- **Write**: pass explicit `ICellData` in a **non-empty 2D array matching exact range dimensions—even for a single column (`[[cell], ...]`)**; passing a 1D array to `setValues()` silently clears the range to `null`:

```js
{ v: "text", t: 1 }    { v: 42, t: 2 }    { v: 1, t: 3 }   // boolean: 1 true, 0 false
{ v: "00123", t: 4 }   { v: "=A1+B1", t: 4 }               // forced text (IDs, literal formula text)
{ v: 44900, t: 2, s: { n: { pattern: "yyyy-MM-DD" } } }    // date serial + number format
{ v: 0.25,  t: 2, s: { n: { pattern: "0%" } } }            // percent = number + format
```

- **Merge vs replace**: `setValues()` merges into existing cells (`{}` or `{ s }` preserves `v/f/p`, and a new `s` merges into existing styles). Leave a cell blank with `null` or `clearContent()` (never `""`, which writes empty text `t: 1`), or clear one cell explicitly with `{ v: null, f: null, p: null, si: null, custom: null, s: null }`. To replace a whole region cleanly, call `clearContent()` (content only) or `clear()` (content + styles) before `setValues()`.

## Styles

- **Inheritance & layers**: styles compose lowest-to-highest as `sheetDefault` → `columnDefaults` → `rowDefaults` → `theme` → `cell` (`type = 'row'`, default; pass `'col'` for column-over-row, or `'cell'` for uncomposed cell-only style). Manage sheet/row/col default layers directly with `sheet.getDefaultStyle()` / `setDefaultStyle(style)`, `getRowDefaultStyle(r)` / `setRowDefaultStyle(r, style)`, and `getColumnDefaultStyle(c)` / `setColumnDefaultStyle(c, style)`.
- **Read**: `cell.s` in `getCellDataGrid()` is a workbook style ID string; read resolved styles with:
  - `getCellStyles(type?)`: returns a 2D array `st[r][c]` of `TextStyleValue | null` (even for 1 row; empty cells return `null` even if row/col defaults exist); inspect each cell via `st[r][c]?.getValue()` (`IStyleData` short keys: `ff`, `fs`, `bl`, `it`, `bg`, `cl`, `ht`, `vt`, `bd`, `n.pattern`) or wrapper getters `st[r][c]?.background?.rgb`, `.bold`, `.italic`, `.color?.rgb` (no `getFontColors()`), `.fontSize`, `.numberFormat?.pattern`, `.border`.
  - `getCellStyleData(type?)`: resolved `IStyleData` for the **top-left cell only** (including empty cells under `'row'`/`'col'`; pass `'cell'` for uncomposed cell-only style).
  - `getBackgrounds()`: `string[][]` (**returns `"#fff"` when unstyled**—check `st[r][c]?.background?.rgb` or `getCellStyleData()?.bg?.rgb` to detect explicit fills).
  - `getNumberFormats()`: `string[][]` (`""` when unset).
- **Write**: `setBackgroundColor`, `setFontColor`, `setFontWeight("bold" | "normal")`, `setFontStyle("italic" | "normal")`, `setFontSize`, `setNumberFormat` / `setNumberFormats`, `setBorder(type, style, color)`, `setHorizontalAlignment("left" | "center" | "normal")` (**`"normal"` = right**; `"right"` throws), `setVerticalAlignment("top" | "middle" | "bottom")`, `setTextRotation(deg)` (`-90..90`: **negative = counterclockwise/tilt up**, positive = clockwise/tilt down), `setWrap`, `clearFormat()`. Use xlsx-safe colors only (`"#RRGGBB"` or `"rgb(r,g,b)"`—invalid colors can make an exported `.xlsx` unreadable and cannot be repaired by overwriting later).

## Formulas

- **Read / write**: `getFormulas()` expands shared formulas (`si`), whereas `getCellDataGrid()` only carries `f` on the anchor cell. Write with `setFormula("=…")` or `{ f: "=…", v: null, p: null }` via `setValues()`. Preserve `si` only when deep-copying an existing shared formula.
- **Recalculate before readback or export**: loading a worktree or trunk snapshot does not recalculate existing formulas, and **structural edits (`deleteRows`, `insertRowsBefore`) clear cached `v` on affected formula cells**. Register `onCalculationResultApplied()` **before** `setFormula()` or `executeCalculation()`, then await it inside the **same `execute`** so cached `v` is persisted before reading values or exporting `.xlsx`:

```js
const applied = api.getFormula().onCalculationResultApplied(10_000);
api.getFormula().executeCalculation();
await applied;
```

- If only a final value is required and cache freshness cannot be guaranteed, writing the stored value directly is the stronger contract.
- **Audit & engine helpers**: locate formula errors and cycles with `workbook.getAllFormulaError()`, `range.getFormulaError()`, and `workbook.getCircularReferences()`. `api.getFormula()` (`FFormula`) also provides dependency queries (`getRangeDependents`, `getInRangeFormulas`, `getCellDependencyTree`), scratch evaluation (`executeFormulas`), and reference helpers (`moveFormulaRefOffset`, `buildReference`)—inspect signatures with `univer api show FFormula.<member>`.

## Copy and move

- **Copy values & styles**: use `dst.clear().setValues(src.getCellDataGrid())` (`clear()` prevents merging with existing target styles). **`clearContent()` mutates previously read `getCellDataGrid()` objects in place**—clone with `structuredClone(grid)` whenever reading a range before clearing it. Reuse a template style via `s: srcCell.s` (same-workbook style ID) or `s: srcRange.getCellStyleData()`.
- **Copy/fill formulas**: for adjacent fills, use `await srcRange.autoFill(targetRange, applyType?)` (`targetRange` includes `srcRange`; `applyType`: `"COPY" | "SERIES" | "ONLY_FORMAT" | "NO_FORMAT"`). For non-adjacent formula copies, shift references with `api.getFormula().moveFormulaRefOffset(formula, colOffset, rowOffset, ignoreAbsolute?)` (keeps `$` locked unless `ignoreAbsolute` is `true`).
- **Move a cell block (with formula reference updates)**: execute `await api.executeCommand("sheet.command.move-range", { fromUnitId, toUnitId, fromSubUnitId, toSubUnitId, fromRange: src.getRange(), toRange: dst.getRange() })` (always pass explicit `fromSubUnitId` / `toSubUnitId`—otherwise it targets the active sheet; returns `false` if an overlapping move crosses merged cells), then recalculate formulas.
- **Shift whole rows/columns**: use `moveRows`, `moveColumns`, `insertRowsBefore`, `deleteRows`, or `deleteCells` (see [Rows and outline](references/rows-and-outline.md)).

## Module references

Before calling `univer api find` for any module below, read only the relevant reference directly (pass one or more paths instead of `--full`):

```bash
univer skills get sheet references/charts.md
univer skills get sheet references/tables.md references/slicers-and-timelines.md
```

| Task                                                        | Read when needed                                                 |
| ----------------------------------------------------------- | ---------------------------------------------------------------- |
| Rows, columns, bulk delete, resize, hide, freeze, outline   | [Rows and outline](references/rows-and-outline.md)               |
| AutoFilters and multi-key sorting                           | [Filter and sort](references/filter-and-sort.md)                 |
| Conditional formatting rules, priority, and deletion        | [Conditional formatting](references/conditional-formatting.md)   |
| Data validation rules and dropdown lists                    | [Data validation](references/data-validation.md)                 |
| Structured tables (create, theme, filter, table formulas)   | [Tables](references/tables.md)                                   |
| Pivot tables (fields, subtotals, readback)                  | [Pivot tables](references/pivot-tables.md)                       |
| Table slicers and Pivot timelines                           | [Slicers and timelines](references/slicers-and-timelines.md)     |
| Charts (column, line, pie, dual-axis combination, readback) | [Charts](references/charts.md)                                   |
| Sparklines and floating shapes                              | [Sparklines and shapes](references/sparklines-and-shapes.md)     |
| Cell comments, Excel classic notes, and hyperlinks          | [Comments, notes, and links](references/comments-notes-links.md) |
| Workbook defined names and named formulas                   | [Defined names](references/defined-names.md)                     |
| Mixed styling inside one cell (`cell.p`)                    | [Rich text](references/rich-text.md)                             |
| Floating over-grid images                                   | [Over-grid images](references/images.md)                         |
