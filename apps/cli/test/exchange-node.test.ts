import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ExchangeFormat,
  configureExchange,
  importFile,
  FormulaCalculationMode,
} from "@univerjs-pro/exchange-node";
import {
  BaseFieldType,
  BaseViewType,
  CellValueType,
  LocaleType,
  UniverInstanceType,
  type IWorkbookData,
} from "@univerjs/core";
import { CollabService } from "@univer/collab-gateway";
import { beforeAll, describe, expect, it, vi } from "vitest";
import {
  exchangeImportFormatOverride,
  exportOfficeFile,
  importOfficeFile,
} from "../src/features/exchange/exchange-node.js";
import { UNIVER_LICENSE, UNIVER_LICENSE_KEY } from "../src/license.js";

async function exportFixture(
  input: Omit<Parameters<typeof exportOfficeFile>[1], "unitId"> & { data: object },
): Promise<void> {
  const local = new CollabService();
  try {
    const { unitId } = await local.createUnit(input.unitType, { data: input.data });
    await exportOfficeFile(local, { ...input, unitId });
  } finally {
    await local.dispose();
  }
}

describe("Exchange Node application adapter", () => {
  // The daemon configures Exchange once per process; exports here run in the test process.
  beforeAll(async () => {
    await configureExchange({ license: UNIVER_LICENSE, licenseKey: UNIVER_LICENSE_KEY });
  });

  it.each([
    [UniverInstanceType.UNIVER_SHEET, ExchangeFormat.XLSX, "sheet.xlsx", workbookData()],
    [UniverInstanceType.UNIVER_BASE, ExchangeFormat.XLSX, "base.xlsx", baseData()],
    [UniverInstanceType.UNIVER_DOC, ExchangeFormat.DOCX, "doc.docx", documentData()],
    [UniverInstanceType.UNIVER_SLIDE, ExchangeFormat.PPTX, "slide.pptx", slideData()],
  ] as const)(
    "round-trips Unit type %s through Exchange Node",
    async (type, format, name, data) => {
      const directory = await mkdtemp(join(tmpdir(), "exchange-node-roundtrip-"));
      const outputPath = join(directory, name);
      try {
        await exportFixture({ data, format, outputPath, unitType: type });
        expect((await stat(outputPath)).size).toBeGreaterThan(0);
        const local = new CollabService();
        const viewerExchange = vi.spyOn(local, "exchange", "get");
        try {
          const unitId = await importOfficeFile(local, {
            sourcePath: outputPath,
            unitType: type,
            name: "Roundtrip",
          });
          expect(local.listUnits()).toMatchObject([{ unitId, type, name: "Roundtrip" }]);
          await exportOfficeFile(local, { outputPath, unitType: type, unitId, format });
          expect((await stat(outputPath)).size).toBeGreaterThan(0);
        } finally {
          await local.dispose();
          expect(viewerExchange).not.toHaveBeenCalled();
          viewerExchange.mockRestore();
        }
      } finally {
        await rm(directory, { force: true, recursive: true });
      }
    },
  );

  it("recalculates Sheet formulas and dynamic array spills on XLSX export and import", async () => {
    const directory = await mkdtemp(join(tmpdir(), "exchange-node-formula-"));
    const outputPath = join(directory, "formula.xlsx");
    const workbook = workbookData();
    workbook.sheets["sheet-1"]!.cellData = {
      0: {
        0: { f: "=1+1", v: 99 },
        1: { v: 3, t: CellValueType.NUMBER },
        2: { f: "=SEQUENCE(B1)" },
      },
    };
    try {
      await exportFixture({
        data: workbook,
        format: ExchangeFormat.XLSX,
        outputPath,
        unitType: UniverInstanceType.UNIVER_SHEET,
      });
      const exported = (await importFile(outputPath, {
        type: UniverInstanceType.UNIVER_SHEET,
        formulaCalculation: FormulaCalculationMode.NO,
      })) as IWorkbookData;
      const exportedSheet = exported.sheets[exported.sheetOrder[0]!]!;
      const cell = exportedSheet.cellData?.[0]?.[0];
      expect(cell).toMatchObject({ f: "=1+1", t: CellValueType.NUMBER });
      expect(Number(cell?.v)).toBe(2);
      const arrayAnchor = exportedSheet.cellData?.[0]?.[2] as
        | { f?: string; ref?: string; v?: unknown }
        | undefined;
      expect(arrayAnchor?.f).toContain("SEQUENCE(B1)");
      expect(arrayAnchor?.ref).toBe("C1:C3");
      expect(Number(arrayAnchor?.v)).toBe(1);
      expect(Number(exportedSheet.cellData?.[1]?.[2]?.v)).toBe(2);
      expect(Number(exportedSheet.cellData?.[2]?.[2]?.v)).toBe(3);

      const local = new CollabService();
      try {
        const type = UniverInstanceType.UNIVER_SHEET;
        const id = await importOfficeFile(local, {
          sourcePath: outputPath,
          unitType: type,
          name: "Imported",
        });
        const copy = join(directory, "copy.xlsx");
        await exportOfficeFile(local, {
          outputPath: copy,
          unitType: type,
          unitId: id,
          format: ExchangeFormat.XLSX,
        });
        const result = (await importFile(copy, {
          type,
          formulaCalculation: FormulaCalculationMode.NO,
        })) as IWorkbookData;
        expect(Number(result.sheets[result.sheetOrder[0]!]!.cellData?.[0]?.[0]?.v)).toBe(2);
      } finally {
        await local.dispose();
      }
    } finally {
      await rm(directory, { force: true, recursive: true });
    }
  });

  it("requires a matching selector for delimited export", async () => {
    const directory = await mkdtemp(join(tmpdir(), "exchange-node-csv-"));
    const outputPath = join(directory, "sheet.csv");
    const input = {
      data: workbookData(),
      format: ExchangeFormat.CSV,
      outputPath,
      unitType: UniverInstanceType.UNIVER_SHEET,
    } as const;
    try {
      await expect(exportFixture(input)).rejects.toMatchObject({ code: "invalid-input" });
      await exportFixture({ ...input, sheetName: "Sheet 1" });
      expect(await readFile(outputPath, "utf8")).toContain("A1");
    } finally {
      await rm(directory, { force: true, recursive: true });
    }
  });

  it("maps compatible macro-enabled and presentation suffixes explicitly", () => {
    expect(exchangeImportFormatOverride(".xlsm")).toBe(ExchangeFormat.XLSX);
    expect(exchangeImportFormatOverride(".pptm")).toBe(ExchangeFormat.PPTX);
    expect(exchangeImportFormatOverride(".ppsx")).toBe(ExchangeFormat.PPTX);
    expect(exchangeImportFormatOverride(".xlsx")).toBeUndefined();
  });

  it("preserves snapshot storage and materialization failures", async () => {
    const directory = await mkdtemp(join(tmpdir(), "exchange-errors-"));
    const outputPath = join(directory, "source.xlsx");
    const unitType = UniverInstanceType.UNIVER_SHEET;
    const format = ExchangeFormat.XLSX;
    const local = new CollabService();
    try {
      await exportFixture({ data: workbookData(), outputPath, unitType, format });
      const writeError = new Error("snapshot write failed");
      vi.spyOn(local, "createUnitFromSnapshot").mockRejectedValueOnce(writeError);
      await expect(
        importOfficeFile(local, { sourcePath: outputPath, unitType, name: "Sheet" }),
      ).rejects.toBe(writeError);
      const readError = new Error("materialization failed");
      vi.spyOn(local, "materializeUnit").mockRejectedValueOnce(readError);
      await expect(
        exportOfficeFile(local, { outputPath, unitType, format, unitId: "test" }),
      ).rejects.toBe(readError);
    } finally {
      await local.dispose();
      await rm(directory, { force: true, recursive: true });
    }
  });

  it("keeps converter failures on the existing error vocabulary", async () => {
    const local = new CollabService();
    try {
      await expect(
        importOfficeFile(local, {
          sourcePath: "/definitely-missing/exchange.xlsx",
          unitType: UniverInstanceType.UNIVER_SHEET,
          name: "missing",
        }),
      ).rejects.toMatchObject({ code: "conversion-failed" });
    } finally {
      await local.dispose();
    }
  });
});

function workbookData(): IWorkbookData {
  return {
    appVersion: "",
    id: "sheet-unit",
    locale: LocaleType.EN_US,
    name: "Workbook",
    resources: [],
    rev: 1,
    sheetOrder: ["sheet-1"],
    sheets: {
      "sheet-1": {
        cellData: { 0: { 0: { v: "A1" } } },
        columnCount: 10,
        id: "sheet-1",
        name: "Sheet 1",
        rowCount: 20,
      },
    },
    styles: {},
  };
}

function documentData(): object {
  return {
    body: {
      dataStream: "Document\r\n",
      paragraphs: [{ paragraphId: "paragraph-1", startIndex: 8 }],
      sectionBreaks: [{ sectionId: "section-1", startIndex: 9 }],
      textRuns: [],
    },
    documentStyle: {},
    id: "doc-1",
    resources: [],
    rev: 1,
    title: "Document",
  };
}

function baseData(): object {
  return {
    createdAt: 0,
    id: "base-1",
    name: "Base",
    rev: 1,
    schemaVersion: 1,
    tableOrder: ["table-1"],
    tables: {
      "table-1": {
        cellData: {
          0: {
            0: { t: CellValueType.STRING, v: "record-1" },
            1: { t: CellValueType.STRING, v: "Task" },
          },
        },
        colId: { 0: "__record_id", 1: "title" },
        colIndex: { __record_id: 0, title: 1 },
        fieldOrder: ["__record_id", "title"],
        fields: {
          __record_id: {
            config: {},
            id: "__record_id",
            name: "record-id",
            readonly: true,
            system: true,
            type: BaseFieldType.RecordId,
          },
          title: {
            config: {},
            id: "title",
            name: "Title",
            type: BaseFieldType.Text,
          },
        },
        id: "table-1",
        name: "Tasks",
        primaryFieldId: "title",
        recordOrder: ["record-1"],
        records: {
          "record-1": {
            createdAt: 1,
            id: "record-1",
            orderKey: "a0",
            updatedAt: 1,
            values: { __record_id: "record-1", title: "Task" },
          },
        },
        rowId: { 0: "record-1" },
        rowIndex: { "record-1": 0 },
        viewOrder: ["grid"],
        views: {
          grid: {
            config: {},
            id: "grid",
            name: "Grid",
            tableId: "table-1",
            type: BaseViewType.Grid,
          },
        },
      },
    },
    updatedAt: 0,
  };
}

function slideData(): object {
  return {
    activeSlideId: "",
    appVersion: "",
    defaultPageSize: { height: 540, width: 960 },
    id: "slide-1",
    locale: LocaleType.EN_US,
    name: "Slide",
    resources: [],
    rev: 1,
    slideOrder: [],
    slides: {},
  };
}
