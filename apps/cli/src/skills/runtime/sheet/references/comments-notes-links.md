# Sheet Comments, Notes, and Hyperlinks

## Comments (threaded)

Add comments asynchronously with `await range.addCommentAsync(...)`. Pass either a plain string or a builder created via `api.newTheadComment()` (note SDK spelling: `Thead`, without `r`):

```js
await sheet.getRange("A2").addCommentAsync("Verify Q4 figure");
```

## Notes (cell sticky notes)

Create or update a cell note with `range.createOrUpdateNote(options)` and delete it with `range.deleteNote()`:

```js
sheet.getRange("B2").createOrUpdateNote({
  note: "Assumes 10% tax rate",
  width: 160,
  height: 60,
  show: true,
});
```

## Hyperlinks

Add hyperlinks asynchronously with `await range.setHyperLink(url, label?)`, inspect with `range.getHyperLinks()`, and remove with `range.cancelHyperLink(link?)`:

```js
await sheet.getRange("C6").setHyperLink("https://univer.ai", "Univer Docs");

// Cancel a specific hyperlink (or call cancelHyperLink() with no args to clear all in the range)
const links = sheet.getRange("C6").getHyperLinks();
if (links[0]) sheet.getRange("C6").cancelHyperLink(links[0]);
```

## Exact API targets

```bash
univer api show FRange.addCommentAsync FRange.getComment FWorksheet.getComments FUniver.newTheadComment FThreadComment
univer api show FRange.createOrUpdateNote FRange.getNote FRange.deleteNote
univer api show FRange.setHyperLink FRange.getHyperLinks FRange.cancelHyperLink
```

## Readback & verification

- Comments: `range.getComment()` / `sheet.getComments()`.
- Notes: `range.getNote()`.
- Hyperlinks: `range.getHyperLinks()`.
