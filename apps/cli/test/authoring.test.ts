import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../src/cli.js";
import type { LocalUnitContentApplication } from "../src/features/unit-content/service.js";
import type { SvgTextMeasurer } from "@univer-cli/svg-facade";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map(async (directory) => await rm(directory, { force: true, recursive: true })),
  );
});

describe("SDK authoring commands", () => {
  it("compiles an SVG with the explicit deterministic estimator", async () => {
    const directory = await temporaryDirectory();
    const source = join(directory, "page.svg");
    const output = join(directory, "page.js");
    await writeFile(
      source,
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 200"><rect x="0" y="0" width="400" height="200" fill="#fff"/><text x="20" y="40">Hello</text></svg>',
      "utf8",
    );

    const compiled = await invoke([
      "compile-svg",
      source,
      "--page",
      "1",
      "--out",
      output,
      "--estimate-text-size",
      "--json",
    ]);

    expect(compiled.exitCode).toBe(0);
    expect(JSON.parse(compiled.stdout)).toMatchObject({
      mode: "replace",
      out: output,
      page: 1,
      textMeasure: "builtin-estimate",
      viewport: { height: 200, width: 400 },
    });
    expect(await readFile(output, "utf8")).toContain("presentation.setPageSize");
  });

  it("does not silently downgrade browser text measurement to estimation", async () => {
    const directory = await temporaryDirectory();
    const source = join(directory, "page.svg");
    await writeFile(
      source,
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><text x="10" y="20">Text</text></svg>',
      "utf8",
    );

    const result = await invoke(["compile-svg", source, "--json"], {
      svgTextMeasurer: {
        source: "browser-render-runtime",
        async measureLine() {
          throw Object.assign(new Error("Browser text measurement is unavailable"), {
            code: "BROWSER_UNAVAILABLE",
          });
        },
      },
    });

    expect(result.exitCode).toBe(1);
    expect(JSON.parse(result.stderr)).toMatchObject({
      error: {
        code: "BROWSER_UNAVAILABLE",
        message: expect.stringContaining("Browser text measurement is unavailable"),
      },
      ok: false,
    });
  });

  it("applies SVG authoring results through the local application seam", async () => {
    const directory = await temporaryDirectory();
    const svg = join(directory, "page.svg");
    await writeFile(
      svg,
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="#fff"/></svg>',
      "utf8",
    );
    const calls: unknown[] = [];
    const unitContent = {
      async execute(input: Parameters<LocalUnitContentApplication["execute"]>[0]) {
        calls.push(input);
        return {
          committed: true,
          filePath: "/tmp/book.univer",
          revision: 2,
          unitId: input.unitId,
          value: null,
          worktreeId: input.worktreeId,
        };
      },
    } as LocalUnitContentApplication;

    const svgResult = await invoke(
      [
        "compile-svg",
        svg,
        "--page",
        "1",
        "--apply",
        "book.univer",
        "--worktree",
        "wt-1",
        "--unit",
        "slide-1",
        "--estimate-text-size",
        "--json",
      ],
      { unitContentApplication: unitContent },
    );
    expect(svgResult.exitCode).toBe(0);
    expect(JSON.parse(svgResult.stdout)).toMatchObject({
      applied: { committed: true, revision: 2, unitId: "slide-1" },
    });
    expect(calls).toHaveLength(1);
  });
});

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "univer-cli-authoring-"));
  directories.push(directory);
  return directory;
}

async function invoke(
  argv: readonly string[],
  program?: {
    readonly svgTextMeasurer?: SvgTextMeasurer;
    readonly unitContentApplication?: LocalUnitContentApplication;
  },
): Promise<{ readonly exitCode: number; readonly stderr: string; readonly stdout: string }> {
  const stderr: string[] = [];
  const stdout: string[] = [];
  const exitCode = await runCli(argv, {
    ...(program === undefined ? {} : { program }),
    streams: {
      writeErr: (text) => stderr.push(text),
      writeOut: (text) => stdout.push(text),
    },
  });
  return { exitCode, stderr: stderr.join(""), stdout: stdout.join("") };
}
