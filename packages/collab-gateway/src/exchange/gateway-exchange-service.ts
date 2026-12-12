import type { IncomingMessage, ServerResponse } from "node:http";
import { extname } from "node:path";
import { buffer } from "node:stream/consumers";
import { inflateRawSync } from "node:zlib";
import { UniverExchangeEndpoint } from "@univerjs-pro/collaboration-exchange-endpoint";
import {
  UniverExchangeService,
  ExchangeServiceError,
  type ImportInput,
  type ExportInput,
  type IExchangeCollabService,
} from "@univerjs-pro/collaboration-exchange-service";
import { type CollabContext } from "@univerjs-pro/collaboration-service";
import {
  createNodeTransport,
  NodeTransportError,
  type NodeHttpTransportContext,
} from "@univerjs-pro/collaboration-transport-node";
import { ExchangeFormat } from "@univerjs-pro/exchange-node";
import { ErrorCode, FileSource, UniverType } from "@univerjs/protocol";
import type { CollabService } from "../collab-service.js";
import { GATEWAY_UNIT_RUNTIME } from "../unit-runtime.js";
import {
  bytesToStream,
  ExchangeFiles,
  ExchangeScope,
  MAX_EXCHANGE_FILE_BYTES,
  scopeOf,
} from "./exchange-files.js";

export { MAX_EXCHANGE_FILE_BYTES };
const viewer = { userID: "viewer" };
const OK = { code: 1, message: "" };

// Keep the Gateway's legacy automatic import route and optional export format.
class LocalExchange extends UniverExchangeService {
  constructor(
    units: IExchangeCollabService,
    private readonly files: ExchangeFiles,
  ) {
    super({ collabService: units, fileService: files, runtime: GATEWAY_UNIT_RUNTIME });
  }

  public override async createImportTask(input: ImportInput, ctx: CollabContext): Promise<string> {
    requireOfficeType(input.type);
    return super.createImportTask(input, ctx);
  }

  public override async createExportTask(input: ExportInput, ctx: CollabContext): Promise<string> {
    requireOfficeType(input.type);
    if (input.jsonID) {
      // A caller-provided snapshot cannot grant access to local Units or assets.
      scopeOf(ctx).allowEmbedded = false;
      if (input.options?.oleAttachmentSource === "online")
        throw new ExchangeServiceError(
          "INVALID_REQUEST",
          "Online attachments require a stored Unit",
        );
      const record = await this.files.getFile(input.jsonID, ctx);
      if (
        record?.source === FileSource.HttpExport &&
        record.assign === ctx.userID &&
        record.contentType === "application/json"
      ) {
        const { content } = await this.files.openFile(input.jsonID, ctx);
        const upload = await this.files.createFile(
          { ...record, content, source: FileSource.HttpImport },
          ctx,
        );
        input = { ...input, jsonID: upload.fileID };
      }
    }
    return super.createExportTask(
      { ...input, format: input.format ?? defaultFormat(input.type) },
      ctx,
    );
  }
}

function requireOfficeType(type: UniverType): void {
  if (
    ![
      UniverType.UNIVER_SHEET,
      UniverType.UNIVER_BASE,
      UniverType.UNIVER_DOC,
      UniverType.UNIVER_SLIDE,
    ].includes(type)
  ) {
    throw new ExchangeServiceError("INVALID_REQUEST", "Unsupported Office Unit type");
  }
}

export class GatewayExchangeService {
  private readonly _files: ExchangeFiles;
  private readonly _service: LocalExchange;
  private readonly _transport = createNodeTransport();

  constructor(local: CollabService) {
    this._files = new ExchangeFiles(local);
    this._service = new LocalExchange(
      {
        createUnitFromSnapshot(input, ctx) {
          const { workbook, slide, doc } = input.snapshot;
          const name = (workbook?.name || slide?.name || doc?.name || "Imported file").slice(
            0,
            255,
          );
          return local.createUnitFromSnapshot(input, name, undefined, ctx);
        },
        getUnitLoadDataWithBlocks: (input, ctx) =>
          local.runtime.trunkService.getUnitLoadDataWithBlocks(input, ctx),
      },
      this._files,
    );
    this._transport.use(async (ctx, next) => {
      ctx.userID = viewer.userID;
      ctx.customData.exchange = new ExchangeScope();
      await next();
    });
    this._transport.register(new UniverExchangeEndpoint(this._service));
    this._transport.register({
      register: (router) =>
        router.post("/universer-api/exchange/import", (ctx) => this._autoImport(ctx)),
    });
  }

  public handle(req: IncomingMessage, res: ServerResponse, path: readonly string[]): void {
    req.url = "/" + path.map(encodeURIComponent).join("/");
    this._transport.handleRequest(req, res);
  }

  // The SDK endpoint handles typed routes. The legacy route infers the type from the upload.
  private async _autoImport(ctx: NodeHttpTransportContext): Promise<void> {
    const { response } = ctx;
    response.setHeader("content-type", "application/json; charset=utf-8");
    try {
      const input = await ctx.readJson<Omit<ImportInput, "type">>();
      if (typeof input?.fileID !== "string" || !input.fileID) {
        throw new ExchangeServiceError("INVALID_REQUEST", "Missing fileID");
      }
      const context = { userID: viewer.userID, customData: ctx.customData };
      const file = await this._files.getFile(input.fileID, context);
      if (!file) throw new ExchangeServiceError("FILE_NOT_FOUND", "Unknown upload");
      const taskID = await this._service.createImportTask(
        { ...input, type: unitTypeFromFilename(file.name) },
        context,
      );
      response.end(JSON.stringify({ error: OK, taskID }));
    } catch (error) {
      const code =
        error instanceof ExchangeServiceError && error.code === "FILE_NOT_FOUND"
          ? ErrorCode.NOT_FOUND
          : error instanceof NodeTransportError ||
              (error instanceof ExchangeServiceError && error.code === "INVALID_REQUEST")
            ? ErrorCode.INVALID_ARGUMENT
            : ErrorCode.INTERNAL_ERROR;
      response.end(
        JSON.stringify({
          error: { code, message: error instanceof Error ? error.message : String(error) },
          taskID: "",
        }),
      );
    }
  }

  public async upload(input: {
    size: unknown;
    flate: unknown;
    filename: string;
    mediaType: string;
    bytes: Uint8Array;
  }): Promise<{ FileId: string; error: typeof OK }> {
    const size = validSize(input.size);
    const bytes = validBooleanQuery(input.flate)
      ? inflateRawSync(input.bytes, { maxOutputLength: MAX_EXCHANGE_FILE_BYTES })
      : input.bytes;
    if (bytes.length !== size || !input.filename || input.filename.length > 1024)
      throw new ExchangeHttpError(400, "Invalid upload name or size");
    const { fileID } = await this._files.createFile(
      {
        name: input.filename,
        source: FileSource.HttpImport,
        assign: viewer.userID,
        contentType: input.mediaType || "application/octet-stream",
        content: bytesToStream(bytes),
      },
      viewer,
    );
    return { FileId: fileID, error: OK };
  }

  public async signUrl(
    id: string,
    url: string,
  ): Promise<{ error: typeof OK; mode: 1; url: string } | null> {
    const record = await this._files.getFile(id, viewer);
    return record?.assign === viewer.userID ? { error: OK, mode: 1, url } : null;
  }

  public async openFile(
    id: string,
  ): Promise<{ filename: string; mediaType: string; bytes: Buffer } | null> {
    if (!(await this.signUrl(id, ""))) return null;
    const { record, content } = await this._files.openDownload({ fileID: id }, viewer);
    return { filename: record.name, mediaType: record.contentType, bytes: await buffer(content) };
  }

  public async dispose(): Promise<void> {
    await this._transport.dispose();
    await this._service.dispose();
    await this._files.dispose();
  }
}
export class ExchangeHttpError extends Error {
  public constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
function unitTypeFromFilename(filename: string): UniverType {
  switch (extname(filename).toLowerCase()) {
    case ".xls":
    case ".xlsx":
    case ".csv":
    case ".tsv":
      return UniverType.UNIVER_SHEET;
    case ".doc":
    case ".docx":
      return UniverType.UNIVER_DOC;
    case ".ppt":
    case ".pptx":
      return UniverType.UNIVER_SLIDE;
    default:
      throw new ExchangeServiceError(
        "INVALID_REQUEST",
        "The uploaded file type is not supported for import.",
      );
  }
}
function defaultFormat(unitType: UniverType): ExchangeFormat {
  if (unitType === UniverType.UNIVER_DOC) return ExchangeFormat.DOCX;
  if (unitType === UniverType.UNIVER_SLIDE) return ExchangeFormat.PPTX;
  return ExchangeFormat.XLSX;
}
function validSize(value: unknown): number {
  const size = Number(value);
  if (!Number.isSafeInteger(size) || size <= 0) {
    throw new ExchangeHttpError(400, "size must be a positive integer.");
  }
  if (size > MAX_EXCHANGE_FILE_BYTES) throw payloadTooLarge();
  return size;
}

function validBooleanQuery(value: unknown): boolean {
  if (value === undefined || value === null || value === "false" || value === false) return false;
  if (value === "true" || value === true) return true;
  throw new ExchangeHttpError(400, "flate must be true or false.");
}
function payloadTooLarge(): ExchangeHttpError {
  return new ExchangeHttpError(
    413,
    `The exchange file exceeds the ${MAX_EXCHANGE_FILE_BYTES} byte limit.`,
  );
}
