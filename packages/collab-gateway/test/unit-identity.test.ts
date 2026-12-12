import { UniverInstanceType } from "@univerjs/core";
import { expect, it } from "vitest";
import { CollabService } from "../src/collab-service.js";
import { unitAdapter } from "../src/univer/unit-types.js";

it.each(["trunk", "worktree"])(
  "preserves existing Unit IDs and rejects conflicting IDs in %s",
  async (scope) => {
    const service = new CollabService();
    try {
      const type = UniverInstanceType.UNIVER_SHEET;
      const data = unitAdapter(type).defaultData("original", "Sheet");
      const { worktreeId } = await service.createWorktree();
      const create = (unitId?: string, initial = data) =>
        scope === "trunk"
          ? service.createUnit(type, { data: initial, ...(unitId === undefined ? {} : { unitId }) })
          : service.createWorktreeUnit(worktreeId, type, "Sheet", unitId, initial);
      await expect(create("other")).rejects.toThrow(/Unit ID mismatch/);
      await expect(create()).resolves.toMatchObject({ unitId: "original" });
      await expect(create(undefined, { ...data, name: "Different" })).rejects.toThrow(
        /already exists/,
      );
    } finally {
      await service.dispose();
    }
  },
);
