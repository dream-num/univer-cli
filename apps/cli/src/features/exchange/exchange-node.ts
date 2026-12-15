import {
  importFileToSnapshot,
  exportSnapshotToFile,
  type IImportedFile,
  ExchangeError,
  ExchangeErrorCode,
  ExchangeFormat,
  FormulaCalculationMode,
  type ExportOptions,
  type ImportOptions,
} from "@univerjs-pro/exchange-node";
import { UniverInstanceType } from "@univerjs/core";
import { randomUUID } from "node:crypto";
import type { LocalCollaboration } from "../../daemon/collaboration-access.js";
import { withOfficeExportFiles } from "./office-export-files.js";
import { extname } from "node:path";
import { codedError } from "../../daemon/rpc-values.js";

export type ExchangeUnitType =
  | UniverInstanceType.UNIVER_SHEET
  | UniverInstanceType.UNIVER_BASE
  | UniverInstanceType.UNIVER_DOC
  | UniverInstanceType.UNIVER_SLIDE;

export async function importOfficeFile(
  collab: LocalCollaboration,
  input: { sourcePath: string; unitType: ExchangeUnitType; name: string; worktreeId?: string },
): Promise<string> {
  const { sourcePath, unitType, name, worktreeId } = input;
  const unitId = randomUUID();
  const store = async (file: IImportedFile) => {
    const asset = collab.storeImportedAsset({
      unitId,
      ...(worktreeId === undefined ? {} : { worktreeId }),
      originalFilename: file.name,
      mediaType: file.mimeType || "application/octet-stream",
      bytes: file.bytes,
    });
    return { mode: "reference" as const, source: asset.assetId };
  };
  const extension = extname(sourcePath).toLowerCase();
  const format = exchangeImportFormatOverride(extension);
  const options = {
    type: unitType,
    unitId,
    ...(format ? { format } : {}),
    ...(unitType === UniverInstanceType.UNIVER_SHEET &&
    (extension === ".xlsx" || format === ExchangeFormat.XLSX)
      ? { formulaCalculation: FormulaCalculationMode.FORCED }
      : {}),
    ...(unitType === UniverInstanceType.UNIVER_BASE ? {} : { files: { store } }),
  } as ImportOptions;
  const imported = await withExchangeError(() => importFileToSnapshot(sourcePath, options));
  if (imported.snapshot.unitID !== unitId) throw new Error("Imported Unit ID mismatch");
  const result = await collab.createUnitFromSnapshot(
    {
      snapshot: { ...imported.snapshot, rev: 1 },
      sheetBlocks: imported.sheetBlocks,
    },
    name,
    worktreeId,
  );
  if (result.status !== "created") throw new Error("Unit already exists");
  return unitId;
}

interface OfficeExportInput {
  readonly format: ExchangeFormat;
  readonly sheetName?: string;
  readonly tableName?: string;
  readonly unitType: ExchangeUnitType;
  readonly outputPath: string;
  readonly unitId: string;
  readonly worktreeId?: string;
}

export async function exportOfficeFile(
  collab: LocalCollaboration,
  input: OfficeExportInput,
): Promise<void> {
  const options = withOfficeExportFiles(
    {
      type: input.unitType,
      format: input.format,
      // Recalculate formulas on Sheet export so dynamic array spill metadata/values and uncached
      // formulas are written completely, and stay aligned with upstream collaboration snapshots.
      ...(input.unitType === UniverInstanceType.UNIVER_SHEET
        ? { formulaCalculation: FormulaCalculationMode.FORCED }
        : {}),
      ...csvExportOptions(input),
    } as ExportOptions,
    {
      collab,
      unitId: input.unitId,
      ...(input.worktreeId === undefined ? {} : { worktreeId: input.worktreeId }),
    },
  );
  const snapshot = await collab.materializeUnit(
    input.unitId,
    input.unitType as number,
    input.worktreeId,
  );
  await withExchangeError(() => exportSnapshotToFile(snapshot, input.outputPath, options));
}

export function exchangeImportFormatOverride(extension: string): ExchangeFormat | undefined {
  switch (extension) {
    case ".xlsm":
      return ExchangeFormat.XLSX;
    case ".pptm":
    case ".ppsx":
    case ".ppsm":
    case ".potx":
      return ExchangeFormat.PPTX;
    default:
      return undefined;
  }
}

function csvExportOptions(input: OfficeExportInput): {
  readonly csv?: { readonly worksheetName: string } | { readonly tableName: string };
} {
  const delimited = input.format === ExchangeFormat.CSV || input.format === ExchangeFormat.TSV;
  if (!delimited) {
    if (input.sheetName !== undefined || input.tableName !== undefined) {
      throw codedError("invalid-input", "Sheet and table selectors require CSV or TSV output");
    }
    return {};
  }
  if (input.unitType === UniverInstanceType.UNIVER_SHEET) {
    if (input.tableName !== undefined || input.sheetName === undefined) {
      throw codedError(
        "invalid-input",
        "Sheet CSV/TSV export requires exactly one --sheet <name> selector",
      );
    }
    return { csv: { worksheetName: input.sheetName } };
  }
  if (input.unitType === UniverInstanceType.UNIVER_BASE) {
    if (input.sheetName !== undefined || input.tableName === undefined) {
      throw codedError(
        "invalid-input",
        "Base CSV/TSV export requires exactly one --table <name> selector",
      );
    }
    return { csv: { tableName: input.tableName } };
  }
  throw codedError("unsupported-format", "CSV/TSV export only supports Sheet and Base Units");
}

async function withExchangeError<Result>(operation: () => Promise<Result>): Promise<Result> {
  try {
    return await operation();
  } catch (error) {
    throw normalizeExchangeError(error);
  }
}

function normalizeExchangeError(error: unknown): Error {
  if (!(error instanceof ExchangeError)) {
    return conversionFailed(error);
  }
  switch (error.code) {
    case ExchangeErrorCode.INVALID_ARGUMENT:
      return Object.assign(new Error(error.message, { cause: error }), { code: "invalid-input" });
    case ExchangeErrorCode.UNSUPPORTED_FORMAT:
      return Object.assign(new Error(error.message, { cause: error }), {
        code: "unsupported-format",
      });
    case ExchangeErrorCode.NATIVE_LOAD_FAILED:
      return Object.assign(
        new Error("The native Office exchange binding is unavailable.", { cause: error }),
        { code: "dependency-unavailable" },
      );
    default:
      return conversionFailed(error);
  }
}

function conversionFailed(cause: unknown): Error {
  return Object.assign(new Error("Office file conversion failed.", { cause }), {
    code: "conversion-failed",
  });
}
