import type { DaemonServer, JsonValue } from "@univer-cli/daemon";
import type { StartedServer } from "@univer/collab-gateway";
import { ExchangeFormat } from "@univerjs-pro/exchange-node";
import { lstatSync } from "node:fs";
import { extname } from "node:path";
import {
  codedError,
  requireDraftWorktree,
  requireWorktree,
  type UnitSummary,
} from "../../daemon/collaboration-access.js";
import { unitKindFromType, unitTypeFromKind } from "../unit/protocol.js";
import {
  exportOfficeFile,
  importOfficeFile,
  withExchangeError,
  type ExchangeUnitType,
} from "./exchange-node.js";
import {
  CONTENT_EXPORT_METHOD,
  CONTENT_IMPORT_METHOD,
  parseContentExportRequest,
  parseContentImportRequest,
  type ExchangeUnitKind,
} from "./protocol.js";

export function registerExchangeHandlers(input: {
  readonly daemon: DaemonServer;
  readonly gateway: StartedServer;
}): void {
  input.daemon.handle(CONTENT_IMPORT_METHOD, async (payload) => {
    const request = parseContentImportRequest(payload);
    const unitType = unitTypeFromKind(request.kind) as ExchangeUnitType;
    const manager = input.gateway.manager;
    const file =
      request.worktreeId === undefined
        ? manager.createUniverfile(request.path)
        : manager.openByPath(request.path);
    if (request.worktreeId !== undefined) requireDraftWorktree(file.collab, request.worktreeId);
    const created =
      request.worktreeId === undefined ? lstatSync(file.path, { bigint: true }) : undefined;
    let unitId: string;
    try {
      unitId = await withExchangeError(() =>
        importOfficeFile(file.collab, { ...request, unitType }),
      );
    } catch (error) {
      if (created) await manager.discardEmpty(file, created);
      throw error;
    }
    return {
      filePath: file.path,
      kind: request.kind,
      name: request.name,
      scope: request.worktreeId === undefined ? "trunk" : "worktree",
      sourcePath: request.sourcePath,
      type: unitType,
      unitId,
      ...(request.worktreeId === undefined ? {} : { worktreeId: request.worktreeId }),
    } as JsonValue;
  });
  input.daemon.handle(CONTENT_EXPORT_METHOD, async (payload) => {
    const request = parseContentExportRequest(payload);
    const univerfile = input.gateway.manager.openByPath(request.path);
    if (request.worktreeId !== undefined) {
      requireWorktree(univerfile.collab, request.worktreeId);
    }
    const units =
      request.worktreeId === undefined
        ? univerfile.collab.listUnits()
        : univerfile.collab.worktreeUnits(request.worktreeId);
    const unit = selectExportUnit(units, request.unitId);
    const kind = exportKind(unit.type);
    const format = exportFormat(kind, extname(request.outputPath).toLowerCase());
    await exportOfficeFile(univerfile.collab, {
      ...request,
      format,
      unitType: unit.type as ExchangeUnitType,
      unitId: unit.unitId,
    });
    return {
      filePath: univerfile.path,
      kind,
      outputPath: request.outputPath,
      scope: request.worktreeId === undefined ? "trunk" : "worktree",
      type: unit.type,
      unitId: unit.unitId,
      ...(request.worktreeId === undefined ? {} : { worktreeId: request.worktreeId }),
    } as JsonValue;
  });
}

function selectExportUnit(units: readonly UnitSummary[], unitId: string | undefined): UnitSummary {
  if (unitId !== undefined) {
    const unit = units.find((candidate) => candidate.unitId === unitId);
    if (unit === undefined) throw codedError("EXPORT_UNIT_NOT_FOUND", `Unit ${unitId} not found`);
    return unit;
  }
  if (units.length !== 1) {
    throw codedError(
      "EXPORT_UNIT_REQUIRED",
      "Specify --unit <id>: the selected scope has zero or multiple Units",
    );
  }
  return units[0]!;
}

function exportKind(type: number): ExchangeUnitKind {
  const kind = unitKindFromType(type);
  if (kind === "board") {
    throw codedError("EXPORT_UNIT_TYPE_UNSUPPORTED", "Board Units cannot be exported by this SDK");
  }
  return kind;
}

function exportFormat(kind: ExchangeUnitKind, extension: string): ExchangeFormat {
  switch (kind) {
    case "sheet":
      return requireSheetLikeExportFormat(extension, "Sheet");
    case "base":
      return requireSheetLikeExportFormat(extension, "Base");
    case "doc":
      requireExportExtension(extension, ".docx", "Doc");
      return ExchangeFormat.DOCX;
    case "slide":
      requireExportExtension(extension, ".pptx", "Slide");
      return ExchangeFormat.PPTX;
  }
}

function requireSheetLikeExportFormat(
  extension: string,
  kind: "Sheet" | "Base",
): ExchangeFormat.XLSX | ExchangeFormat.CSV | ExchangeFormat.TSV {
  if (extension === ".xlsx") return ExchangeFormat.XLSX;
  if (extension === ".csv") return ExchangeFormat.CSV;
  if (extension === ".tsv") return ExchangeFormat.TSV;
  throw codedError(
    "EXPORT_FORMAT_MISMATCH",
    `${kind} Units must be exported to .xlsx, .csv, or .tsv files`,
  );
}

function requireExportExtension(actual: string, expected: string, kind: string): void {
  if (actual === expected) return;
  throw codedError("EXPORT_FORMAT_MISMATCH", `${kind} Units must be exported to ${expected} files`);
}
