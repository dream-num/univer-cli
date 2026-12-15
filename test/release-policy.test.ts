import { describe, expect, it } from "vitest";
import {
  assertReleaseContext,
  channelForVersion,
  npmTagForRelease,
  parseReleaseArguments,
  RELEASE_PACKAGE_NAME,
  RELEASE_REGISTRY,
  validateReleaseManifest,
} from "../scripts/release/policy.mjs";

describe("release policy", () => {
  it("maps candidate, insiders, and dev channels and npm tags", () => {
    expect(channelForVersion("0.5.0")).toBe("candidate");
    expect(channelForVersion("0.5.0-alpha.1")).toBe("candidate");
    expect(channelForVersion("0.5.0-beta.2")).toBe("candidate");
    expect(channelForVersion("0.5.0-rc.3")).toBe("candidate");
    expect(channelForVersion("0.5.0-insiders.test")).toBe("insiders");
    expect(channelForVersion("0.5.0-dev.test")).toBe("dev");

    expect(npmTagForRelease("candidate", "0.5.0")).toBe("latest");
    expect(npmTagForRelease("candidate", "0.5.0-alpha.1")).toBe("alpha");
    expect(npmTagForRelease("candidate", "0.5.0-beta.2")).toBe("beta");
    expect(npmTagForRelease("candidate", "0.5.0-rc.3")).toBe("rc");
    expect(npmTagForRelease("insiders", "0.5.0-insiders.test")).toBe("insiders");
    expect(npmTagForRelease("dev", "0.5.0-dev.test")).toBe("dev");
    expect(() => npmTagForRelease("latest", "0.5.0")).toThrow(/Unsupported/u);
  });

  it("parses one explicit release mode", () => {
    expect(
      parseReleaseArguments([
        "--channel=insiders",
        "--version",
        "0.5.0-insiders.test",
        "--prepare-only",
      ]),
    ).toEqual({ channel: "insiders", mode: "prepare-only", version: "0.5.0-insiders.test" });
    expect(() => parseReleaseArguments(["--channel=dev", "--version=0.5.0-dev.test"])).toThrow(
      /exactly one/u,
    );
    expect(() =>
      parseReleaseArguments([
        "--channel=dev",
        "--version=0.5.0-dev.test",
        "--dry-run",
        "--publish",
      ]),
    ).toThrow(/exactly one/u);
  });

  it("gates candidate to main or release/* and insiders to main", () => {
    const env = {
      BASE_BRANCH: "main",
      CI: "true",
      GITHUB_ACTIONS: "true",
      GITHUB_EVENT_NAME: "workflow_dispatch",
      GITHUB_REF_NAME: "main",
      GITHUB_REF_TYPE: "branch",
    };
    expect(() => assertReleaseContext("candidate", "0.5.0", env)).not.toThrow();
    expect(() => assertReleaseContext("candidate", "0.5.0-alpha.1", env)).not.toThrow();
    expect(() =>
      assertReleaseContext("candidate", "0.5.0-rc.1", {
        ...env,
        GITHUB_REF_NAME: "release/0.5",
      }),
    ).not.toThrow();
    expect(() => assertReleaseContext("insiders", "0.5.0-insiders.test", env)).not.toThrow();
    for (const overrides of [
      { GITHUB_REF_NAME: "feature/release" },
      { GITHUB_EVENT_NAME: "push", GITHUB_REF_TYPE: "tag", GITHUB_REF_NAME: "v0.5.0" },
      { GITHUB_ACTIONS: "false" },
      { CI: "false" },
    ]) {
      expect(() => assertReleaseContext("candidate", "0.5.0", { ...env, ...overrides })).toThrow();
    }
    expect(() =>
      assertReleaseContext("insiders", "0.5.0-insiders.test", {
        ...env,
        GITHUB_REF_NAME: "release/0.5",
      }),
    ).toThrow(/manually dispatched from main/u);
  });

  it("allows dev locally or via manual CI dispatch from a non-base branch", () => {
    expect(() => assertReleaseContext("dev", "0.5.0-dev.local", {})).not.toThrow();
    const ciEnv = {
      BASE_BRANCH: "main",
      CI: "true",
      GITHUB_ACTIONS: "true",
      GITHUB_EVENT_NAME: "workflow_dispatch",
      GITHUB_REF_NAME: "feat/cli-test",
      GITHUB_REF_TYPE: "branch",
    };
    expect(() => assertReleaseContext("dev", "0.5.0-dev.ci", ciEnv)).not.toThrow();
    expect(() =>
      assertReleaseContext("dev", "0.5.0-dev.ci", { ...ciEnv, GITHUB_REF_NAME: "main" }),
    ).toThrow(/non-main branch/u);
  });

  it("validates the reviewed release manifest", () => {
    const manifest = {
      channel: "insiders",
      dependencies: { conditional: [], required: ["ws"] },
      integrity: "sha512-dGVzdA==",
      npmTag: "insiders",
      package: RELEASE_PACKAGE_NAME,
      packageMetrics: { entryCount: 2, packedSize: 10, unpackedSize: 20 },
      registry: RELEASE_REGISTRY,
      schemaVersion: 1,
      sdkVersion: "1.0.0-insiders.sdk",
      sourceDirty: false,
      sourceSha: "a".repeat(40),
      tarball: "univer-cli-0.5.0-insiders.test.tgz",
      version: "0.5.0-insiders.test",
    };
    expect(validateReleaseManifest(manifest)).toBe(manifest);
    expect(() =>
      validateReleaseManifest({ ...manifest, registry: "https://registry.npmjs.org/" }),
    ).toThrow(/registry/u);
    expect(() => validateReleaseManifest({ ...manifest, tarball: "../release.tgz" })).toThrow(
      /basename/u,
    );
    expect(() =>
      validateReleaseManifest({
        ...manifest,
        channel: "candidate",
        npmTag: "insiders",
        tarball: "univer-cli-0.5.0.tgz",
        version: "0.5.0",
      }),
    ).toThrow(/npmTag/u);
    expect(
      validateReleaseManifest({
        ...manifest,
        channel: "candidate",
        npmTag: "latest",
        tarball: "univer-cli-0.5.0.tgz",
        version: "0.5.0",
      }),
    ).toMatchObject({ npmTag: "latest" });
  });
});
