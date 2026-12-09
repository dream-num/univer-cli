# Sheet Rows, Columns, Freeze, and Outline

Manage worksheet structure with 0-based row and column indices.

## Structure, freeze & outline recipe

```js
// Insert / delete / resize rows and columns (0-based indices)
sheet.insertRowsBefore(1, 1);
sheet.deleteRows(9, 1);
sheet.setRowHeights(0, 1, 36);
sheet.setColumnWidths(0, 3, 140);

// Freeze header row and hide row index 5 (row 6 in A1)
sheet.setFrozenRows(1);
sheet.hideRows(5, 1);

// Group rows 1..3 (0-based) into an outline and toggle collapse state
await sheet.addRowOutline(1, 3);
await sheet.setDimensionOutlineCollapsed(0, 1, true);
await sheet.setDimensionOutlineCollapsed(0, 1, false);
```

## Exact API targets

```bash
univer api show FWorksheet.insertRowsBefore FWorksheet.deleteRows FWorksheet.setRowHeights FWorksheet.setColumnWidths
univer api show FWorksheet.hideRows FWorksheet.showRows FWorksheet.setFrozenRows
univer api show FWorksheet.addRowOutline FWorksheet.setDimensionOutlineCollapsed FWorksheet.getDimensionOutlines
```

## Readback & verification

- Check hidden row/column flags and freeze state in `workbook.save().sheets[sheet.getSheetId()]` (`rowData[i].hd`, `columnData[i].hd`, `freeze`).
- Inspect row or column outlines with `sheet.getDimensionOutlines(axis)` (`0` for rows, `1` for columns).
