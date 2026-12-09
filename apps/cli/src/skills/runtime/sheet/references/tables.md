# Sheet Tables

No `FTable` class exists. Manage structured tables on `sheet` and `workbook` by `tableId`.

## Create, style & filter recipe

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
```

## Key conventions & API lookup

- Pass an `IRange` (`range.getRange()`), not an `FRange`, to `sheet.addTable(...)`.
- Remove a table with `await sheet.removeTable(tableId)`.
- Colors in custom table themes must be xlsx-safe (`"#RRGGBB"` or `"rgb(r,g,b)"`).
- For structured-reference formulas targeting table columns or current-row scalars, follow **OOXML Sheet table formulas** in `sheet/SKILL.md`.
- **Exact API targets**:

```bash
univer api show FWorksheet.addTable FWorksheet.removeTable FWorksheet.addTableTheme FWorksheet.setTableFilter
univer api show FWorkbook.getTableInfo FWorkbook.getTableInfoByName FWorksheet.getSubTableInfos TableColumnFilterTypeEnum
```

## Readback & verification

- Look up a table by name with `workbook.getTableInfoByName("Orders")` or by ID with `workbook.getTableInfo(tableId)`.
- List all tables on a worksheet with `sheet.getSubTableInfos()`.
- Inspect `info.columns` when you need stable column IDs (for example, to bind a Table Slicer).
