import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startServer, type StartedServer } from "../src/server.js";
import { ErrorCode, FileSource } from "@univerjs/protocol";
import { ExchangeFiles, bytesToStream } from "../src/exchange/exchange-files.js";
import { MAX_EXCHANGE_FILE_BYTES } from "../src/exchange/gateway-exchange-service.js";

describe("Universer exchange File API", () => {
  let server: StartedServer;
  let dir: string;
  let key: string;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "gw-exchange-"));
    server = await startServer({ port: 0 });
    key = Buffer.from(join(dir, "book.univer")).toString("base64url");
    server.manager.createByKey(key);
  });

  afterEach(async () => {
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("imports into the addressed Univerfile trunk and exports through task + sign-url", async () => {
    const csv = Buffer.from("name,value\nalpha,42\n", "utf8");
    const form = new FormData();
    form.append("file", new Blob([csv], { type: "text/csv" }), "数据.csv");
    const uploaded = await fetch(
      `${base()}/universer-api/stream/file/upload?size=${csv.byteLength}&source=1&flate=false`,
      { method: "POST", body: form },
    );
    expect(uploaded.status).toBe(201);
    const { FileId } = (await uploaded.json()) as { FileId: string };

    const importStarted = await postJson<{ taskID: string }>(
      `${base()}/universer-api/exchange/2/import`,
      { fileID: FileId, outputType: 1, options: {} },
    );
    const imported = await waitForTask(importStarted.taskID);
    expect(imported).toMatchObject({
      error: { code: 1 },
      status: "done",
      import: { outputType: 1, jsonID: "" },
    });
    const unitID = (imported.import as { unitID: string }).unitID;
    expect(server.manager.resolveByKey(key).collab.listUnits()).toEqual([
      expect.objectContaining({ unitId: unitID, type: 2 }),
    ]);

    const exportStarted = await postJson<{ taskID: string }>(
      `${base()}/universer-api/exchange/2/export`,
      { unitID, format: "xlsx", options: {} },
    );
    const exported = await waitForTask(exportStarted.taskID);
    const fileID = (exported.export as { fileID: string }).fileID;
    const signed = await fetch(`${base()}/universer-api/file/${fileID}/sign-url`);
    expect(signed.status).toBe(200);
    const signBody = (await signed.json()) as { url: string; mode: number };
    expect(signBody).toEqual({
      error: { code: 1, message: "" },
      url: `/uf/${key}/universer-api/file/${fileID}/content`,
      mode: 1,
    });
    const content = await fetch(`${origin()}${signBody.url}`);
    expect(content.status).toBe(200);
    expect(content.headers.get("content-disposition")).toContain("attachment;");
    expect(content.headers.get("content-type")).toContain("spreadsheetml.sheet");
    expect((await content.arrayBuffer()).byteLength).toBeGreaterThan(100);
  });

  it("exports an imported JSON snapshot without creating a Unit", async () => {
    const local = server.manager.resolveByKey(key).collab;
    const bytes = Buffer.from("a,b\n1,2\n");
    const { FileId } = await local.exchange.upload({
      filename: "sample.csv",
      mediaType: "text/csv",
      bytes,
      size: bytes.length,
      flate: false,
    });
    const url = base() + "/universer-api/exchange/2";
    const imported = await postJson<{ taskID: string }>(url + "/import", {
      fileID: FileId,
      outputType: 2,
    });
    const task = await waitForTask(imported.taskID);
    expect(task.status).toBe("done");
    const { jsonID } = task.import as { jsonID: string };
    const snapshot = await local.exchange.openFile(jsonID);
    if (!snapshot) throw new Error("Missing JSON snapshot");
    const upload = await local.exchange.upload({
      filename: "snapshot.json",
      mediaType: "application/json",
      bytes: snapshot.bytes,
      size: snapshot.bytes.length,
      flate: false,
    });
    expect(
      await postJson(url + "/export", {
        jsonID: upload.FileId,
        format: "xlsx",
        options: { oleAttachmentSource: "online" },
      }),
    ).toMatchObject({ taskID: "", error: { code: ErrorCode.INVALID_ARGUMENT } });
    const exported = await postJson<{ taskID: string }>(url + "/export", {
      jsonID: upload.FileId,
      format: "xlsx",
    });
    expect(exported.taskID).toBeTruthy();
    expect(await waitForTask(exported.taskID)).toMatchObject({ status: "done" });
    expect(local.listUnits()).toHaveLength(0);
  });

  it("retains temporary uploads and results for ten minutes and scans every minute", async () => {
    const local = server.manager.resolveByKey(key).collab;
    vi.useFakeTimers();
    // Pin the SDK's initial jitter so the last scan finishes before restoring real timers.
    const jitter = vi.spyOn(Math, "random").mockReturnValue(0.5);
    const files = new ExchangeFiles(local);
    jitter.mockRestore();
    try {
      const ctx = { userID: "viewer" };
      const ids = await Promise.all(
        [FileSource.HttpImport, FileSource.HttpExport].map(async (source) => {
          const record = await files.createFile(
            {
              source,
              name: "sample.csv",
              contentType: "text/csv",
              content: bytesToStream(Buffer.from("a,b")),
              assign: ctx.userID,
            },
            ctx,
          );
          return record.fileID;
        }),
      );
      await vi.advanceTimersByTimeAsync(599_999);
      for (const id of ids) expect(await files.getFile(id, ctx)).not.toBeNull();
      await vi.advanceTimersByTimeAsync(62_000);
      for (const id of ids) expect(await files.getFile(id, ctx)).toBeNull();
    } finally {
      vi.useRealTimers();
      await files.dispose();
    }
  });

  it("does not expose an untyped import route", async () => {
    const response = await fetch(base() + "/universer-api/exchange/import", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ fileID: "missing", outputType: 1 }),
    });
    expect(response.status).toBe(404);
  });

  it("imports via HTTP and exposes draft Units only after merge", async () => {
    const local = server.manager.resolveByKey(key).collab;
    const csv = Buffer.from("a,b\n1,2\n");
    const { FileId } = await local.exchange.upload({
      filename: "sample.csv",
      mediaType: "text/csv",
      bytes: csv,
      size: csv.length,
      flate: false,
    });
    const invalid = await postJson(base() + "/universer-api/exchange/0/import", {
      fileID: FileId,
      outputType: 1,
    });
    expect(invalid).toMatchObject({ taskID: "", error: { code: ErrorCode.INVALID_ARGUMENT } });
    const { taskID } = await postJson<{ taskID: string }>(
      base() + "/universer-api/exchange/2/import",
      { fileID: FileId, outputType: 1 },
    );
    const task = await waitForTask(taskID);
    expect(task.status).toBe("done");
    const { unitID } = task.import as { unitID: string };
    expect(await local.exchange.openFile(FileId)).toBeNull();
    expect(local.listUnits()).toMatchObject([{ unitId: unitID }]);
    const { worktreeId } = await local.createWorktree();
    const { unitId: id } = await local.createWorktreeUnit(worktreeId, 2, "Draft");
    const exportDraft = () =>
      postJson<{ taskID: string; error: { code: number } }>(
        base() + "/universer-api/exchange/2/export",
        { unitID: id, format: "xlsx" },
      );
    const draftExport = await exportDraft();
    expect(draftExport).toMatchObject({ error: { code: 1 } });
    expect((await waitForTask(draftExport.taskID)).status).toBe("failed");
    expect((await local.merge(worktreeId)).ok).toBe(true);
    expect((await waitForTask((await exportDraft()).taskID)).status).toBe("done");
  });

  it("keeps exchange trunk-only and preserves the 50 MiB protocol limit", async () => {
    expect(MAX_EXCHANGE_FILE_BYTES).toBe(50 * 1024 * 1024);
    const worktree = await server.manager.resolveByKey(key).collab.createWorktree("agent");
    const response = await fetch(
      `${base()}/worktrees/${worktree.worktreeId}/universer-api/exchange/2/import`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ fileID: "missing", outputType: 1 }),
      },
    );
    expect(response.status).toBe(404);
  });

  async function waitForTask(taskID: string): Promise<Record<string, unknown>> {
    // SDK exports may initialize an isolated native worker before the task settles.
    const deadline = Date.now() + 25_000;
    while (Date.now() < deadline) {
      const response = await fetch(`${base()}/universer-api/exchange/task/${taskID}`);
      expect(response.status).toBe(200);
      const task = (await response.json()) as Record<string, unknown>;
      if (task.status !== "pending") return task;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`Exchange task ${taskID} did not settle.`);
  }

  async function postJson<T>(url: string, body: unknown): Promise<T> {
    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    expect(response.status).toBe(200);
    return (await response.json()) as T;
  }

  function origin(): string {
    return `http://127.0.0.1:${server.port}`;
  }

  function base(): string {
    return `${origin()}/uf/${key}`;
  }
});
