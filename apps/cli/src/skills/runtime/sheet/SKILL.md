---
name: sheet
description: "Read, write, format, calculate, and verify sheet units with the Lite Interface."
---

# Sheet unit reference

`execute` provides `univerAPI`, `api` (the same object), and `workbook` (an `FWorkbook` bound by `--unit`). Obtain a worksheet with `workbook.getActiveSheet()` or `workbook.getSheetByName("…")`. Examples from `api show` use the already available `univerAPI` variable. Never redeclare these injected variables. `execute` is ESM and has no `require`.

## Cell model: v, t, f, and number formats

A cell is structured data: `{ v, t, f?, s? }`.

| Field          | Meaning                                                                         |
| -------------- | ------------------------------------------------------------------------------- |
| `v`            | Stored value, used for calculation, comparison, and writeback.                  |
| `t`            | Type: `1` text, `2` number, `3` boolean, `4` forced text.                       |
| `f`            | Formula source. Its cached result is stored separately in `v`.                  |
| `s.n.pattern`  | Number format. It changes display only, never `v`.                              |
| `p`            | Rich text; when present it overrides the displayed form of `v`.                 |
| `si`           | Shared-formula id. Preserve it only when deep-copying an existing formula cell. |
| `displayValue` | Visible text rendered from `v`, `t`, and the number format.                     |

Use `v` and `t` for comparison and writeback; use `displayValue` for presentation. Never write display text back as the stored value.

Always write explicit `ICellData`. Bare values are inferred and can corrupt identifiers, scores, leading zeros, or date-like strings:

```js
{ v: "text", t: 1 }    { v: 42, t: 2 }    { v: 1, t: 3 }   // boolean; v: 0 is false
{ v: "00123", t: 4 }   // forced text for IDs, scores, phone numbers, or postal codes
{ f: "=A1+B1" }        // formula
{ v: "=A1+B1", t: 4 }  // literal formula text, stored as text and never calculated
```

Dates, percentages, and currencies are numbers plus number formats, not separate types:

```js
{ v: 44900, t: 2, s: { n: { pattern: "yyyy-MM-DD" } } }   // date serial, not display text
{ v: 0.25,  t: 2, s: { n: { pattern: "0%" } } }
```

## Reading evidence

- `inspect range --json` returns `{ v, t, displayValue, f }` per cell and is authoritative for values, types, and formulas. It omits `s` (style and number format) and `p` (rich text); read those with `getCellDataGrid()` or `getCellStyleData()` through `execute`.
- Text-mode inspect returns only display values and is not evidence of stored values.

## Sheet API map

Use these exact symbols with `univer api show` for full signatures, parameter shapes, and enums:

| Module                                   | Core symbols (`univer api show` targets) & key conventions                                                                                                                                                                                                                                                                             |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Sheets & Snapshot**                    | `FWorkbook.insertSheet` / `deleteSheet` / `moveSheet` / `getSheets` · `FWorksheet.setName` / `getSheetName` _(no `getName`)_ · `FWorkbook.save` _(full snapshot; no `getSnapshot`)_                                                                                                                                                    |
| **Values, Formulas & NumFmt**            | `FWorksheet.getRange` _(0-based `row, col, numRows, numCols`)_ · `FRange.setValue` / `setValues` / `getCellDataGrid` / `getDisplayValues` / `getRawValues` · `FRange.setFormula` / `getFormula` · `FRange.setNumberFormat` · `FRange.clearContent` / `clear`                                                                           |
| **Styles, Borders & Merge**              | `FRange.setFontWeight` / `setFontColor` / `setBackgroundColor` / `setBorder` / `setHorizontalAlignment` / `getCellStyleData` · `FRange.merge` / `breakApart` _(unmerge)_ / `FWorksheet.getMergedRanges`                                                                                                                                |
| **Rows, Cols, Freeze & Outline**         | `FWorksheet.insertRowsBefore` / `deleteRows` / `setRowHeights` / `setColumnWidths` / `getLastRow` / `getLastColumn` / `setRowCount` · `FWorksheet.hideRows` / `showRows` _(read hidden state via `workbook.save`)_ · `FWorksheet.setFrozenRows` · `FWorksheet.addRowOutline` / `setDimensionOutlineCollapsed` / `getDimensionOutlines` |
| **Filter & Sort**                        | `FRange.createFilter` / `FWorksheet.getFilter` · `FFilter` (`setColumnFilterCriteria` / `getColumnFilterCriteria` / `removeFilterCriteria` / `remove`) · `FRange.sort` / `FWorksheet.sort`                                                                                                                                             |
| **Conditional formatting**               | `FWorksheet.newConditionalFormattingRule` / `addConditionalFormattingRule` / `getConditionalFormattingRules` _(index 0 = highest priority)_ / `moveConditionalFormattingRule` / `deleteConditionalFormattingRule` · `FConditionalFormattingBuilder`, `ConditionalFormat*RuleBuilder`                                                   |
| **Data validation**                      | `FUniver.newDataValidation` / `FDataValidationBuilder` · `FRange.setDataValidation` / `getDataValidation` / `FWorksheet.getDataValidations` · `FDataValidation`                                                                                                                                                                        |
| **Tables** _(no `FTable`; recipe below)_ | `FWorksheet.addTable` / `removeTable` · `FWorksheet.addTableTheme` / `setTableFilter` · `FWorkbook.getTableInfo` / `getTableInfoByName` / `FWorksheet.getSubTableInfos`                                                                                                                                                                |
| **Pivot tables** _(recipe below)_        | `FWorkbook.addPivotTable` / `FWorksheet.getPivotTableByCell` · `FPivotTable` (`getSourceFieldsInfo` / `getFieldSetting`) · `PivotTableFiledAreaEnum` _(spelled `Filed`)_                                                                                                                                                               |
| **Slicers & Timelines** _(recipe below)_ | `FWorksheet.newSlicer` / `FPivotTable.newSlicer` / `FWorksheet.insertSlicer` / `getSlicers` · `FSheetSlicerBuilder`, `FSheetSlicer` (`setSelection` / `getSelection`) · `FPivotTable.newTimeline` / `FWorksheet.insertTimeline` / `getTimelines` · `FSheetTimeline` (`setDateRange` / `getDateRange`)                                  |
| **Charts** _(recipe below)_              | `FWorksheet.newChart` / `insertChart` / `getCharts` · `FChart` (`getInfo` / `toBuilder` / `remove`) · `ChartTypeString`, `FChartBuilderBase`, `<Type>ChartBuilder`                                                                                                                                                                     |
| **Sparklines & Shapes**                  | `FWorksheet.addSparkline` / `getSparklineByCell` / `getAllSubSparkline` · `FSparklineGroup`, `FSparkline`, `SparklineTypeEnum` · `FWorksheet.insertShape` / `getShapes` · `FSheetShape` (`getShapeData`), `FShapeText`, `ShapeTypeEnum`                                                                                                |
| **Comments, Notes & Links**              | `FRange.addCommentAsync` / `getComment` / `FWorksheet.getComments` · `FUniver.newTheadComment` _(spelled `Thead`)_, `FThreadComment` · `FRange.createOrUpdateNote` / `getNote` / `deleteNote` · `FRange.setHyperLink` / `getHyperLinks` / `cancelHyperLink`                                                                            |
| **Defined names**                        | `FWorkbook.newDefinedNameBuilder` / `insertDefinedNameBuilder` / `insertDefinedName` / `getDefinedName` / `getDefinedNames` · `FDefinedNameBuilder`, `FDefinedName`                                                                                                                                                                    |

- `setValues()` merges cell data. `{}` or `{ s }` does not clear existing `v/f/p`. Clear a cell explicitly with `{ v: null, f: null, p: null, si: null, custom: null }`. To replace a whole region, call `clearContent()` first, then `setValues()`.
- Call `setRowCount(n)` before writing beyond the sheet's current row count.

## Complex module recipes

### Tables

No `FTable` class exists; manage tables on `sheet` / `workbook` by `tableId`:

```js
const tableId = "orders-1";
await sheet.addTable("Orders", sheet.getRange("A1:C6").getRange(), tableId, { showHeader: true });
await sheet.addTableTheme(tableId, {
  name: "OrdersTheme",
  headerRowStyle: { bg: { rgb: "#0F766E" }, cl: { rgb: "#FFFFFF" }, bl: 1 },
});
await sheet.setTableFilter(tableId, 1, {
  filterType: api.Enum.TableColumnFilterTypeEnum.manual,
  values: ["APAC"],
});
// Readback: workbook.getTableInfoByName("Orders") or workbook.getTableInfo(tableId)
```

### Pivot tables

Create on `workbook` (passing `range.getRange()`), then configure fields asynchronously on `FPivotTable` (note enum spelling `PivotTableFiledAreaEnum`):

```js
const unitId = workbook.getId(),
  subUnitId = sheet.getSheetId(),
  sheetName = sheet.getSheetName();
const pt = await workbook.addPivotTable(
  { unitId, subUnitId, sheetName, range: sheet.getRange("A1:C7").getRange() },
  api.Enum.PositionTypeEnum.Existing,
  { unitId, subUnitId, row: 0, col: 4 },
);
await pt.addField(0, api.Enum.PivotTableFiledAreaEnum.Row, 0);
await pt.addField(2, api.Enum.PivotTableFiledAreaEnum.Value, 0);
const valId = pt.getFieldIdsByArea(api.Enum.PivotTableFiledAreaEnum.Value)[0];
await pt.setSubtotalType(valId, api.Enum.PivotSubtotalTypeEnum.average);
```

### Slicers & Timelines

For a Table slicer, get `col.id` from `workbook.getTableInfo(tableId).columns` and bind via `setTableReference`; for a Pivot slicer or timeline, get `field.id` from `pt.getSourceFieldsInfo()` and call `pt.newSlicer(field.id)` / `pt.newTimeline(field.id)`:

```js
const slicerInfo = sheet
  .newSlicer(col.id)
  .setTableReference({ subUnitId: sheet.getSheetId(), tableId })
  .setPosition("E2")
  .setSize(220, 180)
  .build();
const slicer = await sheet.insertSlicer(slicerInfo);
await slicer.setSelection({
  mode: api.Enum.FilterSelectionMode.Include,
  values: [{ type: api.Enum.RecordValueType.String, value: "North" }],
});

const tlInfo = pt.newTimeline(dateField.id).setPosition("J2").setSize(320, 130).build();
const tl = await sheet.insertTimeline(tlInfo);
await tl.setLevel(api.Enum.TimelineLevel.Quarter);
await tl.setDateRange({ startDate: 45658, endDate: 45838, useWholeDay: true });
```

### Charts

Build detached chart info with `sheet.newChart(api.Enum.ChartTypeString.<Type>)`, configure it via the fluent builder, then insert it with `await sheet.insertChart(info)`:

```js
const info = sheet
  .newChart(api.Enum.ChartTypeString.Column)
  .setSource({ range: "A1:C5", orientation: api.Enum.ChartSourceOrientation.Columns })
  .setPosition("E2") // A1 anchor or { row, column, rowOffset?, columnOffset? }; or .setAbsolutePosition(x, y)
  .setSize(560, 340)
  .setTitle("Quarterly Sales") // string or { text, visible?, position?, alignment? }
  .setLegend({ position: "bottom" })
  .build();
const chart = await sheet.insertChart(info);
```

- **Type-specific options**: Look up chart types with `univer api show ChartTypeString` and chart-specific methods with `univer api show <Builder>` (`FAxisChartBuilder`, `FCombinationChartBuilder`, `FPieChartBuilder`, `FGaugeChartBuilder`, `FHistogramChartBuilder`, `FSunburstChartBuilder`, `FTreemapChartBuilder`, `FChordChartBuilder`, `FChartBuilderBase`).
- **Series selectors**: Prefer header-name selectors `{ name: "Revenue" }` in `setSeriesType` / `setSeriesAxis` (numeric indices map to physical source columns, including the category column).
- **Readback & lifecycle**: List live charts with `sheet.getCharts()`, inspect configuration/source/placement with `chart.getInfo()` (`info.config`, `info.dataSource`, `info.anchor`, `info.size`), edit via `chart.toBuilder()`, and remove with `await chart.remove()`.

## Over-grid images

Create an image through `sheet.newOverGridImage()`, set an explicit size and position, await
`buildAsync()`, then pass the built data to `sheet.insertImages()`. For a local image, pass the
original image data URI with `api.Enum.ImageSourceType.BASE64`:

```js
const sheet = workbook.getActiveSheet();
const image = await sheet
  .newOverGridImage()
  .setSource(imageDataUri, api.Enum.ImageSourceType.BASE64)
  .setColumn(1)
  .setRow(1)
  .setWidth(640)
  .setHeight(360)
  .buildAsync();
sheet.insertImages([image]);
```

Verify later with `sheet.getImages()[0].toBuilder().getSource()` and `getSourceType()`.

## Formulas and recalculation

Formula calculation is asynchronous, and nothing recalculates implicitly: writing a formula stores `f` and triggers calculation, but an immediate `getValue()` in the same `execute` call can still return `null`, and loading a worktree or trunk snapshot does not recalculate existing formulas. Formula text and cached result are separate: `getFormula()` reads `f`, while `getValue()` or `getCellData().v` reads the cache.

The completion API is `onCalculationResultApplied()`. Register the promise **before** triggering calculation, then await it:

```js
const calculated = api.getFormula().onCalculationResultApplied();
api.getFormula().executeCalculation(); // force recalculation of existing formulas
await calculated;
return workbook.getActiveSheet().getRange("A3").getValue();
```

For a newly written formula, `setFormula` itself triggers calculation, so register the completion promise before the write and await it afterward. XLSX export stores the cached value beside each formula, so calculate before exporting. If only a final value is required and cache freshness cannot be guaranteed, writing the stored value directly is the stronger contract.

## OOXML Sheet table formulas

Use explicit Excel structured-reference scopes for every Sheet table formula. Do not rely on an
invented table alias or implicit intersection:

- `Orders[[#This Row],[Amount]]` (or `Orders[@[Amount]]`) is the scalar value in the formula
  row.
- `Orders[[#Data],[Amount]]` is the complete data column.
- `Orders[Amount]` is a valid column reference, but use the explicit `#Data` form whenever a
  whole-column aggregate is intended.
- `[@[Amount]]` is valid only inside the Host table's calculated column.
- `table[Amount]` is invalid unless the real Sheet table name is exactly `table`.

Copy the exact table name from the workbook's table metadata; do not use a table id, Sheet tab name,
display label, guessed case, or the word `table` as a placeholder. Keep current-row and full-column
references distinct when copying formulas. Await calculation, then verify both the stored formula
text and computed cell values.

## Failure prevention

- Write explicit `ICellData` and specify `t` for every written cell.
- Do not use `getValue()` / `getValues()` for authoritative reads. Formatted dates and currencies become display strings and booleans become `1`/`0`. Use `getCellDataGrid()` for stored values and `getDisplayValues()` for display text.
- Colors must be xlsx-safe: only `"#RRGGBB"` or `"rgb(r,g,b)"`. Invalid colors can make an exported `.xlsx` unreadable and cannot be repaired by later overwriting the color.
- Sheet name, unit name, and file name are distinct. Use `inspect workbook` for sheet names. `inspect range` requires one explicit worksheet selector with a `name:`, `id:`, or 1-based `index:` prefix and accepts multiple A1 ranges within that worksheet.
- Formulas do not trigger an implicit full recalculation. Follow the recalculation recipe above before reading calculated values or exporting.
- Copy formatted cells with a deep copy of `getCellData()` or complete explicit `ICellData`, never `getValues()` followed by `setValues()`.
- After importing csv or tsv, check the value type and formula of every column before computing. Types are inferred per column, so one `N/A`, `-`, or `1,234` stores a whole numeric column as text, and a cell starting with `=` becomes forced text instead of a formula. Display text hides both.

## Verification

- Values, types, and formulas: `inspect range <A1:C9> <file> --worksheet name:<sheet> --unit <id> (--trunk|--worktree <id>) --json`.
- Styles, number formats, and rich text: read back `getCellDataGrid()` through `execute`.

## Rich text (when mixed styling inside one cell is required)

Rich text stores styled runs in `cell.p`, not `cell.v`. Build it with `api.newRichText()`; never construct `cell.p.body.textRuns` by hand.

```js
const rich = api.newRichText();
rich.insertText("Hello World");
rich.setStyle(0, 5, { bl: 1, cl: { rgb: "#FF0000" } });
workbook.getActiveSheet().getRange("A1").setRichTextValueForCell(rich);
```

- `setStyle(start, end, style)` uses a half-open character range `[start, end)`. The builder has no `getLength`/`getText` helper, so derive offsets from the JavaScript strings you insert.
- Common style fields: `bl` bold, `it` italic, `cl` text color, `bg` background color. Colors must be xlsx-safe `#RRGGBB` or `rgb(r,g,b)`.
- For ranges, call `setRichTextValues` with one builder or `RichTextValue` per cell.
- When highlighting repeated terms, find each substring and apply one style per matched range; do not style one character at a time.
- Verify by reading back `getCellData().p` and checking `body.textRuns` ranges and `ts` styles.
