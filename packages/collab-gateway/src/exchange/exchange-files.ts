import { buffer } from "node:stream/consumers";
import {
  MemoryFileBlobStore,
  MemoryFileDatabaseAdapter,
} from "@univerjs-pro/collaboration-file-memory";
import {
  UniverFileService,
  type FileCallContext,
  type FileRecord,
  type CreateFileInput,
  type OpenFileResult,
} from "@univerjs-pro/collaboration-file-service";
import { FileSource } from "@univerjs/protocol";
import type { UniverfileAssetRecord } from "@univer/univerfile-sqlite";
import type { CollabService } from "../collab-service.js";

export const MAX_EXCHANGE_FILE_BYTES = 50 * 1024 * 1024;
export const EXCHANGE_CLEANUP = { retentionMs: 10 * 60_000, intervalMs: 60_000 };

export class ExchangeScope {
  public allowEmbedded = true;
}

export function scopeOf(ctx: FileCallContext): ExchangeScope {
  const scope = ctx.customData?.exchange;
  if (!(scope instanceof ExchangeScope)) throw new Error("Missing local exchange scope");
  return scope;
}

export async function* bytesToStream(bytes: Uint8Array): AsyncIterable<Uint8Array> {
  yield bytes;
}

// Only the SDK's trusted server-side calls may resolve embedded files. HTTP upload
// and download continue to use the Gateway's separate temporary and asset routes.
export class ExchangeFiles extends UniverFileService {
  constructor(private readonly _local: CollabService) {
    super({
      database: new MemoryFileDatabaseAdapter(),
      blobStore: new MemoryFileBlobStore(),
      cleanup: EXCHANGE_CLEANUP,
    });
  }

  public override async createFile(
    input: CreateFileInput,
    ctx: FileCallContext,
  ): Promise<FileRecord> {
    if (input.source !== FileSource.UnitEmbedded) {
      if (input.source === FileSource.HttpExport) {
        const bytes = await buffer(input.content);
        if (bytes.length > MAX_EXCHANGE_FILE_BYTES)
          throw new Error("Exchange result exceeds 50 MiB");
        return super.createFile({ ...input, content: bytesToStream(bytes) }, ctx);
      }
      return super.createFile(input, ctx);
    }
    const asset = this._local.storeImportedAsset({
      unitId: input.assign,
      originalFilename: input.name,
      mediaType: input.contentType,
      bytes: await buffer(input.content),
    });
    return embeddedRecord(asset);
  }

  private _embedded(fileID: string, ctx: FileCallContext): OpenFileResult | undefined {
    const scope = ctx.customData?.exchange;
    if (!(scope instanceof ExchangeScope) || !scope.allowEmbedded) return;
    const asset = this._local.openAsset(fileID);
    if (!asset) return;
    return { record: embeddedRecord(asset.record), content: bytesToStream(asset.bytes) };
  }

  public override async getFile(id: string, ctx: FileCallContext): Promise<FileRecord | null> {
    return this._embedded(id, ctx)?.record ?? super.getFile(id, ctx);
  }

  public override async openFile(id: string, ctx: FileCallContext): Promise<OpenFileResult> {
    return this._embedded(id, ctx) ?? super.openFile(id, ctx);
  }
}

function embeddedRecord(asset: UniverfileAssetRecord): FileRecord {
  return {
    fileID: asset.assetId,
    blobKey: asset.digest,
    assign: asset.unitId,
    source: FileSource.UnitEmbedded,
    name: asset.originalFilename,
    contentType: asset.mediaType,
    size: asset.byteSize,
    createdAt: asset.createdAtMs,
  };
}
