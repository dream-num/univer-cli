import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

const rootManifest = JSON.parse(
  await readFile(new URL("../package.json", import.meta.url), "utf8"),
);
const cliManifest = JSON.parse(
  await readFile(new URL("../apps/cli/package.json", import.meta.url), "utf8"),
);
const releaseWorkflow = await readFile(
  new URL("../.github/workflows/release-cli.yml", import.meta.url),
  "utf8",
);

describe("release workflow contract", () => {
  it("keeps the source version as a sentinel and one release entry point", () => {
    expect(rootManifest).toMatchObject({ license: "Apache-2.0" });
    expect(cliManifest).toMatchObject({ license: "Apache-2.0", private: true, version: "0.0.0" });
    expect(rootManifest.scripts["release:cli"]).toBe("node scripts/release/release-cli.mjs");
    expect(rootManifest.scripts["release:pack"]).toBeUndefined();
    expect(rootManifest.scripts["release:pack-local"]).toBeUndefined();
  });

  it("releases every channel through one manual dispatch workflow", () => {
    expect(releaseWorkflow).toMatch(/^name: Release CLI to insider-npm$/mu);
    expect(releaseWorkflow).toMatch(/workflow_dispatch:/u);
    expect(releaseWorkflow).not.toMatch(/push:/u);
    const schema = releaseWorkflow.split("    inputs:\n")[1].split("\npermissions:")[0];
    expect([...schema.matchAll(/^      ([^:\n ]+):/gmu)].map((match) => match[1])).toEqual([
      "channel",
      "version",
    ]);
    expect(schema).toMatch(/options:\s+- candidate\s+- insiders\s+- dev/u);
    expect(releaseWorkflow).toMatch(/^  prepare:$/mu);
    expect(releaseWorkflow).toMatch(/^  publish:$/mu);
    expect(releaseWorkflow).toMatch(/include-hidden-files: true/u);
    expect(releaseWorkflow).toMatch(/actions\/upload-artifact@v7/u);
    expect(releaseWorkflow).toMatch(/actions\/download-artifact@v8/u);
    expect(releaseWorkflow).toMatch(/id-token: write/u);
    expect(releaseWorkflow).toMatch(/dream-num\/release-actions\/publish-npm-insider@v1/u);
    expect(releaseWorkflow).toMatch(/dream-num\/release-actions\/notify-release@v1/u);
    expect(releaseWorkflow).not.toMatch(/NPM_TOKEN|dry_run|@v4\b/u);
    expect(releaseWorkflow).not.toMatch(/Promotion|registry\.npmjs\.org/u);
  });
});

const publicPromotionWorkflow = await readFile(
  new URL("../.github/workflows/promote-cli-public.yml", import.meta.url),
  "utf8",
);

describe("public promotion workflow contract", () => {
  it("uses receipt-driven single-version promotion without legacy dry_run or promoted tag", () => {
    const schema = publicPromotionWorkflow.split("    inputs:\n")[1].split("\npermissions:")[0];
    expect([...schema.matchAll(/^      ([^:\n ]+):/gmu)].map((match) => match[1])).toEqual([
      "version",
    ]);
    expect(publicPromotionWorkflow).toMatch(/mode: submit/u);
    expect(publicPromotionWorkflow).toMatch(/source-workflow: release-cli\.yml/u);
    expect(publicPromotionWorkflow).toMatch(/publish-job: publish/u);
    expect(publicPromotionWorkflow).not.toMatch(/promoted|dry_run|latest:|package:/u);
  });

  it("uses shared promotion and immutable tagging actions without moving the Insider publisher", () => {
    expect(publicPromotionWorkflow).toMatch(/github.event_name == 'workflow_dispatch'/u);
    expect(publicPromotionWorkflow).toMatch(/github.event.repository.default_branch/u);
    expect(publicPromotionWorkflow).toMatch(/actions: read/u);
    expect(publicPromotionWorkflow).toMatch(/contents: write/u);
    expect(publicPromotionWorkflow).toMatch(/id-token: write/u);
    expect(publicPromotionWorkflow).toMatch(
      /promote-npm@v1[\s\S]*tag-release@v1[\s\S]*notify-release@v1/u,
    );
    expect(publicPromotionWorkflow).not.toMatch(/NPM_TOKEN|INSIDER_TOKEN/u);
    expect(publicPromotionWorkflow).not.toMatch(
      /resolve-npm-source-run|assemble-npm-batch|batch:|push:|allowed_packages|reviewed_batch|node scripts|@v4\b/u,
    );
    expect(releaseWorkflow).not.toMatch(/registry\.npmjs\.org/u);
  });
});
