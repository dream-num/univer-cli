import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import { FileSource, UniverType } from "@univerjs/protocol";
import { strFromU8, unzipSync } from "fflate";
import { openPresentation, openWorkbook } from "ooxml-inspector";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { freePort, invoke } from "./built-cli.js";

const fixtures = join(import.meta.dirname, "fixtures", "exchange");

describe("embedded images in Office exports", () => {
  let root: string;
  let env: NodeJS.ProcessEnv;
  let origin: string;
  let png: Uint8Array<ArrayBuffer>;

  beforeAll(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), "univer-office-images-")));
    const port = await freePort();
    env = {
      ...process.env,
      UNIVER_HOME: join(root, "home"),
      UNIVER_COLLAB_GATEWAY_PORT: String(port),
    };
    origin = `http://127.0.0.1:${port}`;
    const source = openPresentation(await readFile(join(fixtures, "slide-picture.pptx")));
    const sourceImage = source.slideAt(0)?.pictures()[0]?.imagePart()?.bytes();
    expect(sourceImage).toBeDefined();
    png = Uint8Array.from(sourceImage!);
  });

  afterAll(async () => {
    try {
      if (env) await invoke(["daemon", "stop", "--json"], env);
    } finally {
      if (root) await rm(root, { force: true, recursive: true });
    }
  });

  async function cli<T = unknown>(...args: string[]): Promise<T> {
    return JSON.parse((await invoke([...args, "--json"], env)).stdout);
  }

  async function checkImportedImage(source: string, scope: "trunk" | "worktree"): Promise<void> {
    const file = join(root, `import-${scope}.univer`);
    const importArgs = ["import", file, "--file", source];
    const addWorktree = () => cli<{ worktreeId: string }>("worktree", "add", file);
    if (scope === "worktree") await cli("new", file);
    const draft = scope === "worktree" ? await addWorktree() : undefined;
    const { unitId } = await cli<{ unitId: string }>(
      ...importArgs,
      ...(draft ? ["--worktree", draft.worktreeId] : []),
    );
    const { worktreeId } = draft ?? (await addWorktree());
    const remove =
      scope === "trunk" ? "return image.remove();" : "sheet.deleteImages([image]); return true;";
    const result = await cli(
      "execute",
      file,
      "--worktree",
      worktreeId,
      "--unit",
      unitId,
      "-e",
      `
      const sheet = workbook.getActiveSheet();
      const image = sheet.getImages()[0];
      const imageId = image.getUnitId();
      const removed = (() => { ${remove} })();
      return { workbookId: workbook.getId(), imageId, removed, remaining: sheet.getImages().length };
    `,
    );
    expect(result).toMatchObject({
      committed: true,
      value: { workbookId: unitId, imageId: unitId, removed: true, remaining: 0 },
    });
  }

  it.each([
    {
      name: "slide-picture",
      kind: "slide",
      type: UniverType.UNIVER_SLIDE,
      format: "pptx",
      folder: "ppt/slides",
    },
    {
      name: "layout-picture",
      kind: "slide",
      type: UniverType.UNIVER_SLIDE,
      format: "pptx",
      folder: "ppt/slideLayouts",
    },
    { name: "document", kind: "doc", type: UniverType.UNIVER_DOC, format: "docx", folder: "word" },
    {
      name: "worksheet",
      kind: "sheet",
      type: UniverType.UNIVER_SHEET,
      format: "xlsx",
      folder: "xl/drawings",
    },
  ])(
    "preserves the $name picture in CLI and Gateway exports",
    async ({ name, kind, type, format, folder }) => {
      const file = join(root, name + ".univer");
      const base = origin + "/uf/" + Buffer.from(file).toString("base64url");
      await cli("new", file);
      const { worktreeId } = await cli<{ worktreeId: string }>(
        "worktree",
        "add",
        file,
        "--name",
        name,
      );
      const draft = ["--worktree", worktreeId];
      const { unitId } =
        kind === "slide"
          ? await cli<{ unitId: string }>(
              "import",
              file,
              "--file",
              join(fixtures, name + ".pptx"),
              ...draft,
            )
          : await cli<{ unitId: string }>(
              "unit",
              "add",
              file,
              "--type",
              kind,
              "--name",
              name,
              ...draft,
            );
      if (kind !== "slide") {
        const form = new FormData();
        form.append("file", new Blob([png], { type: "image/png" }), "picture.png");
        const upload = await fetch(
          `${base}/worktrees/${worktreeId}/universer-api/stream/file/upload?source=${FileSource.UnitEmbedded}&assign=${unitId}&size=${png.length}`,
          { method: "POST", body: form },
        );
        expect(upload.status).toBe(201);
        const assetId = JSON.stringify(((await upload.json()) as { FileId: string }).FileId);
        const insert =
          kind === "doc"
            ? `const p = doc.getParagraphs()[0];
           return !!(await doc.insertImage({source: ${assetId}, imageSourceType: api.Enum.ImageSourceType.UUID,
             width: 32, height: 32, textRange: {startOffset: p.getRange().startOffset, segmentId: p.getSegmentId()}}));`
            : `const sheet = workbook.getActiveSheet();
           const image = await sheet.newOverGridImage().setSource(${assetId}, api.Enum.ImageSourceType.UUID)
             .setColumn(1).setRow(1).setWidth(32).setHeight(32).buildAsync();
           sheet.insertImages([image]); return true;`;
        expect(await cli("execute", file, ...draft, "--unit", unitId, "-e", insert)).toMatchObject({
          committed: true,
          value: true,
        });
      }

      const out = join(root, name + "." + format);
      await cli("export", file, out, "--unit", unitId, ...draft);
      expectPicture(await readFile(out), folder, png);

      await cli("worktree", "ready", file, ...draft);
      await cli("worktree", "merge", file, ...draft);
      const trunkOut = join(root, name + "-trunk." + format);
      await cli("export", file, trunkOut, "--unit", unitId);
      expectPicture(await readFile(trunkOut), folder, png);

      if (kind === "sheet") {
        await checkImportedImage(trunkOut, "trunk");
        await checkImportedImage(trunkOut, "worktree");
      }

      const exchange = base + "/universer-api";
      const started = await fetch(`${exchange}/exchange/${type}/export`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ unitID: unitId, format }),
      });
      expect(started.ok).toBe(true);
      const { taskID } = (await started.json()) as { taskID: string };
      const readTask = async () =>
        (await (await fetch(`${exchange}/exchange/task/${taskID}`)).json()) as {
          status: string;
          error: { message: string };
          export: { fileID: string };
        };
      await expect
        .poll(async () => (await readTask()).status, { timeout: 15_000 })
        .not.toBe("pending");
      const task = await readTask();
      expect(task.status, task.error.message).toBe("done");
      const signed = (await (
        await fetch(`${exchange}/file/${task.export.fileID}/sign-url`)
      ).json()) as { url: string };
      const downloaded = await fetch(new URL(signed.url, origin));
      expect(downloaded.ok).toBe(true);
      expectPicture(new Uint8Array(await downloaded.arrayBuffer()), folder, png);
    },
    45_000,
  );
});

// Follow the drawing's relationship so orphaned media or a layout picture moved to a slide fails.
function expectPicture(archive: Uint8Array, folder: string, png: Uint8Array): void {
  if (folder === "xl/drawings") {
    const wb = openWorkbook(archive);
    const images = wb
      .worksheets()
      .flatMap((ws) => ws.pictures().map((picture) => picture.imagePart()?.bytes()));
    expect(images).toEqual([png]);
    return;
  }
  if (folder === "ppt/slides") {
    const pres = openPresentation(archive);
    const images = pres
      .slides()
      .flatMap((slide) => slide.pictures().map((picture) => picture.imagePart()?.bytes()));
    expect(images).toEqual([png]);
    return;
  }
  if (folder === "ppt/slideLayouts") {
    const pres = openPresentation(archive);
    // Slide layouts do not yet expose a canvas object Facade; inspect via Part Model + rawPart.
    const images: Array<Uint8Array | undefined> = [];
    for (const layout of pres.parts.slideLayouts()) {
      for (const child of layout.cSld.spTree.children) {
        if (child.type === "pic" && child.blipFill.blip?.embed !== undefined) {
          images.push(layout.rawPart.resolveRel(child.blipFill.blip.embed)?.bytes());
        }
      }
    }
    expect(images).toEqual([png]);
    return;
  }
  // DOCX is not yet supported by ooxml-inspector; keep raw OPC/XML fallback for Word packages.
  const parts = unzipSync(archive);
  const images = [];
  for (const [part, bytes] of Object.entries(parts)) {
    if (posix.dirname(part) !== folder || !part.endsWith(".xml")) continue;
    for (const [, id] of strFromU8(bytes).matchAll(/<a:blip\b[^>]*\br:embed="([^"]+)"/gu)) {
      const rels = parts[`${folder}/_rels/${posix.basename(part)}.rels`]!;
      const rel = strFromU8(rels)
        .match(/<Relationship\s[^>]+>/gu)
        ?.find((tag) => tag.includes(` Id="${id}"`));
      const target = rel?.match(/ Target="([^"]+)"/u)?.[1];
      expect(target).toBeDefined();
      images.push(parts[posix.join(folder, target!)]);
    }
  }
  expect(images).toEqual([png]);
}
