import type { IncomingMessage, ServerResponse } from "node:http";
import { buffer } from "node:stream/consumers";
import { inflateRawSync } from "node:zlib";
import { UniverExchangeEndpoint } from "@univerjs-pro/collaboration-exchange-endpoint";
import {
  UniverExchangeService,
  ExchangeServiceError,
} from "@univerjs-pro/collaboration-exchange-service";
import { createNodeTransport } from "@univerjs-pro/collaboration-transport-node";
import { FileSource } from "@univerjs/protocol";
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

export class GatewayExchangeService {
  private readonly _files: ExchangeFiles;
  private readonly _service: UniverExchangeService;
  private readonly _transport = createNodeTransport();

  constructor(local: CollabService) {
    this._files = new ExchangeFiles(local);
    this._service = new UniverExchangeService({
      runtime: GATEWAY_UNIT_RUNTIME,
      fileService: this._files,
      collabService: {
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
    });
    this._service.use("export", async (ctx, next) => {
      // An uploaded snapshot cannot grant access to local assets or online Units.
      if ("jsonID" in ctx.request) {
        scopeOf(ctx).allowEmbedded = false;
        if (ctx.request.options?.oleAttachmentSource === "online") {
          throw new ExchangeServiceError(
            "INVALID_REQUEST",
            "Online attachments require a stored Unit",
          );
        }
      }
      await next();
    });
    this._transport.use(async (ctx, next) => {
      ctx.userID = viewer.userID;
      ctx.customData.exchange = new ExchangeScope();
      await next();
    });
    this._transport.register(new UniverExchangeEndpoint(this._service));
  }

  public handle(req: IncomingMessage, res: ServerResponse, path: readonly string[]): void {
    req.url = "/" + path.map(encodeURIComponent).join("/");
    this._transport.handleRequest(req, res);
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
