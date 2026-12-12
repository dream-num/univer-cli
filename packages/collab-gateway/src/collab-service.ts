import { randomUUID } from "node:crypto";
import {
  type PinnedUnitComparisonRef,
  type UnitComparisonRefRequest,
  type UnitComparisonSession,
  type UnitType,
} from "@univer/collab-gateway-contract";
import type {
  UnitComparisonContext,
  UnitComparisonContextQuery,
  UnitComparisonSummary,
} from "@univer/collab-gateway-contract";
import { decodeComparisonUnitData } from "./comparison-unit-data.js";
import {
  prepareGatewayUnitComparison,
  queryGatewayUnitComparison,
  type PreparedGatewayUnitComparison,
} from "./comparison/unit-comparison-runtime.js";
import type {
  CollabMemberContext,
  CollabContext,
  UnitLoadDataWithBlocks,
  CreateUnitFromDataInput,
  CreateUnitFromSnapshotInput,
  CreateUnitResult as SnapshotCreateResult,
  DatabaseContext,
} from "@univerjs-pro/collaboration-service";
import { UnitSnapshotMaterializer } from "@univerjs-pro/collaboration-service";
import type { ISnapshotWithBlocks } from "@univerjs-pro/exchange-node";
import type {
  IChangeset as IProtocolChangeset,
  IDeserializedSheetBlock,
  ISheetBlock,
  ISnapshot,
} from "@univerjs/protocol";
import { UniverType } from "@univerjs/protocol";
import type { Duplex } from "node:stream";
import type { IncomingMessage, ServerResponse } from "node:http";
import type {
  CreateUnitInput,
  CreateUnitResult,
  MergeOutcome,
  MergePreview,
  MergePreviewUnitData,
  MergeUnitPreview,
  WorktreeCreatedUnit,
  WorktreeRecord,
} from "./compatibility-types.js";
import { externalizeEmbeddedImages } from "./assets/externalize-embedded-images.js";
import { CollabGatewayAssetScopeNotFoundError } from "./assets/errors.js";
import { GatewayFileRuntime, type UniverServerCredentials } from "./gateway-file-runtime.js";
import type {
  UniverfileAssetRecord,
  UniverfileOpenedAsset,
  UniverfileStoreAssetInput,
} from "@univer/univerfile-sqlite";
import {
  UNIVERFILE_UNIT_METADATA_KEY,
  type UniverfileUnitSummary,
} from "@univer/univerfile-sqlite";
import {
  UNIVERFILE_WORKTREE_CHANGE_METADATA_KEY,
  UNIVERFILE_WORKTREE_METADATA_KEY,
  type UniverfileWorktreeSummary,
  type UniverfileWorktreeUnitSummary,
} from "@univer/univerfile-sqlite";
import { resolveUnitIdentity } from "./unit-id.js";
import { unitAdapter } from "./univer/unit-types.js";
import { KeyedLock } from "./util/lock.js";
import { GatewayExchangeService } from "./exchange/gateway-exchange-service.js";
import { GATEWAY_UNIT_RUNTIME } from "./unit-runtime.js";

export interface CollabServiceOptions {
  /** `.univer` file path; ":memory:" (default) for an ephemeral store. */
  readonly dbPath?: string;
  readonly create?: boolean;
  /** License pair for the Collaboration SDK; see {@link GatewayFileRuntimeOptions.credentials}. */
  readonly credentials?: UniverServerCredentials;
}

const INITIAL_REVISION = 1;
const MAX_PINNED_COMPARISONS = 64;
const MAX_PREPARED_COMPARISON_CONTEXTS = 128;

interface PinnedComparisonUnit {
  readonly unitId: string;
  readonly type: UniverType;
  readonly name: string;
  readonly revision: number;
}

interface PinnedComparisonSide {
  readonly ref: PinnedUnitComparisonRef;
  readonly units: ReadonlyMap<string, PinnedComparisonUnit>;
  readonly baseline: Readonly<Record<string, number>>;
}

interface PinnedComparisonRecord {
  readonly session: UnitComparisonSession;
  readonly left: PinnedComparisonSide;
  readonly right: PinnedComparisonSide & {
    readonly ref: PinnedUnitComparisonRef & { readonly kind: "worktree" };
  };
}

export interface MaterializedComparisonSide {
  readonly present: boolean;
  readonly revision?: number;
  readonly snapshot?: ISnapshot;
  readonly sheetBlocks?: readonly IDeserializedSheetBlock[];
}

export interface UnitComparisonData {
  readonly comparisonId: string;
  readonly unit: UnitComparisonSummary;
  readonly fidelity: "history" | "snapshot";
  readonly commonBaseRevision?: number;
  readonly left: MaterializedComparisonSide;
  readonly right: MaterializedComparisonSide;
  readonly leftChangesets: readonly IProtocolChangeset[];
  readonly rightChangesets: readonly IProtocolChangeset[];
  readonly stale: boolean;
}

/**
 * Compatibility facade over one SDK-backed {@link GatewayFileRuntime}.
 *
 * Gateway composition facade over SDK services and the Univerfile catalog.
 * Collaboration semantics are delegated to the SDK services and endpoints; the direct adapter
 * calls below are limited to synchronous catalog operations not exposed by those services.
 */
export class CollabService {
  public readonly runtime: GatewayFileRuntime;
  public readonly worktrees: WorktreeCatalogCompatibility;
  private _exchange?: GatewayExchangeService;
  public onSnapshotCreated?: (unit: { unitId: string; type: UniverType; name: string }) => void;

  public get exchange(): GatewayExchangeService {
    return (this._exchange ??= new GatewayExchangeService(this));
  }

  private readonly _lock = new KeyedLock();
  private readonly _comparisons = new Map<string, PinnedComparisonRecord>();
  private readonly _materializedComparisons = new Map<string, Promise<UnitComparisonData>>();
  private readonly _preparedComparisonContexts = new Map<
    string,
    Promise<PreparedGatewayUnitComparison>
  >();

  public constructor(options: CollabServiceOptions = {}) {
    this.runtime = new GatewayFileRuntime(options);
    this.worktrees = new WorktreeCatalogCompatibility(this.runtime);
  }

  public async createUnit(type: number, input: CreateUnitInput = {}): Promise<CreateUnitResult> {
    const { unitId, data: supplied } = resolveUnitIdentity(input.unitId, input.data);
    const name = input.name ?? unitId;
    const adapter = unitAdapter(type);
    const raw = supplied ?? adapter.defaultData(unitId, name);
    const data = withInitialIdentity(this._externalizeImages(raw, unitId), unitId);
    const result = await this.runtime.trunkService.createUnitFromData(
      {
        type: type as UniverType,
        data,
      } as CreateUnitFromDataInput,
      callOptions("local", {
        [UNIVERFILE_UNIT_METADATA_KEY]: { name },
      }),
    );
    if (result.status !== "created") throw new Error(`Unit ${unitId} already exists`);
    const sheetOrder = adapter.sheetOrder(data);
    return {
      unitId,
      ...(sheetOrder === undefined ? {} : { sheetOrder }),
    };
  }

  public listUnits(): readonly UniverfileUnitSummary[] {
    return this.runtime.trunkAdapter.listUnits();
  }

  public async createUnitFromSnapshot(
    input: CreateUnitFromSnapshotInput,
    name: string,
    worktreeId?: string,
    ctx: CollabContext = callOptions("local"),
  ): Promise<SnapshotCreateResult> {
    const { unitID, type } = input.snapshot;
    if (worktreeId !== undefined) {
      await this.runtime.worktreeService.createUnitFromSnapshot(
        { ...input, worktreeID: worktreeId },
        {
          ...ctx,
          customData: {
            ...ctx.customData,
            [UNIVERFILE_WORKTREE_METADATA_KEY]: { unitNames: { [unitID]: name } },
          },
        },
      );
      return { status: "created", unitID, headRevision: input.snapshot.rev };
    }
    const result = await this.runtime.trunkService.createUnitFromSnapshot(input, {
      ...ctx,
      customData: { ...ctx.customData, [UNIVERFILE_UNIT_METADATA_KEY]: { name } },
    });
    if (result.status === "created") this.onSnapshotCreated?.({ unitId: unitID, type, name });
    return result;
  }

  public async materializeUnit(
    unitId: string,
    type: UniverType,
    worktreeId?: string,
  ): Promise<ISnapshotWithBlocks> {
    const units = worktreeId === undefined ? this.listUnits() : this.worktreeUnits(worktreeId);
    const unit = units.find((candidate) => candidate.unitId === unitId);
    if (unit === undefined || unit.type !== type) {
      throw new Error(`Unit ${unitId} was not found with type ${String(type)}`);
    }
    const loadData =
      worktreeId === undefined
        ? await this.runtime.trunkService.getUnitLoadDataWithBlocks(
            { unitID: unitId, type, revision: 0 },
            callOptions("local"),
          )
        : await this._getWorktreeLoadDataWithBlocks(worktreeId, unitId, type, 0);
    if (!loadData.changesets.length) {
      return { snapshot: loadData.snapshot, sheetBlocks: [...loadData.sheetBlocks] };
    }
    const materializer = new UnitSnapshotMaterializer(GATEWAY_UNIT_RUNTIME);
    try {
      return await materializer.materializeSnapshot(loadData);
    } finally {
      await materializer.dispose();
    }
  }

  public async createWorktree(agentId = "", name = ""): Promise<WorktreeRecord> {
    const worktreeId = newWorktreeId();
    const units = this.listUnits();
    const options = callOptions(agentId || "local", {
      [UNIVERFILE_WORKTREE_METADATA_KEY]: {
        agentId,
        name,
        createdAtMs: Date.now(),
        unitNames: Object.fromEntries(units.map((unit) => [unit.unitId, unit.name])),
      },
    });
    await this.runtime.worktreeService.createWorktree(
      { worktreeID: worktreeId, units: units.map((unit) => unit.unitId) },
      options,
    );
    return requireWorktree(this.runtime, worktreeId);
  }

  public listWorktrees(status?: string): WorktreeRecord[] {
    return this.runtime.worktreeAdapter.listWorktrees(status).map(toWorktreeRecord);
  }

  public worktreeUnits(worktreeId: string): readonly UniverfileWorktreeUnitSummary[] {
    return this.runtime.worktreeAdapter.listWorktreeUnits(worktreeId);
  }

  public async worktreeGetUnitOnRev(
    worktreeId: string,
    unitId: string,
    revision: number,
  ): Promise<{
    snapshot?: ISnapshot;
    changesets: IProtocolChangeset[];
    error?: string;
  }> {
    const unit = this._requireWorktreeUnit(worktreeId, unitId);
    try {
      const result = await this.runtime.worktreeService.getUnitLoadData(
        {
          worktreeID: worktreeId,
          unitID: unitId,
          type: unit.type,
          revision,
        },
        callOptions("local"),
      );
      return {
        snapshot: result.snapshot,
        changesets: [...result.changesets],
      };
    } catch (error) {
      return { changesets: [], error: asMessage(error) };
    }
  }

  public createUnitComparison(
    rightWorktreeId: string,
    leftRequest: UnitComparisonRefRequest = { kind: "trunk" },
  ): UnitComparisonSession {
    const right = this._pinComparisonSide({ kind: "worktree", worktreeId: rightWorktreeId });
    if (right.ref.kind !== "worktree") {
      throw new Error("The right comparison ref must be a Worktree");
    }
    const left = this._pinComparisonSide(leftRequest);
    if (left.ref.kind === "worktree" && left.ref.worktreeId === rightWorktreeId) {
      throw new Error("A Worktree cannot be compared with itself");
    }

    const unitIds = new Set([...left.units.keys(), ...right.units.keys()]);
    const units = [...unitIds]
      .map((unitId): UnitComparisonSummary => {
        const leftUnit = left.units.get(unitId);
        const rightUnit = right.units.get(unitId);
        if (leftUnit !== undefined && rightUnit !== undefined && leftUnit.type !== rightUnit.type) {
          throw new Error(`Unit ${unitId} has different types on the comparison sides`);
        }
        const unit = rightUnit ?? leftUnit;
        if (unit === undefined) {
          throw new Error(`Unit ${unitId} was not captured by either comparison side`);
        }
        return {
          unitId,
          type: unit.type as UnitType,
          name: unit.name,
          presence:
            leftUnit === undefined
              ? "right-only"
              : rightUnit === undefined
                ? "left-only"
                : "paired",
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name) || a.unitId.localeCompare(b.unitId));
    const comparisonId = `cmp-${randomUUID()}`;
    const session: UnitComparisonSession = {
      comparisonId,
      createdAt: new Date().toISOString(),
      left: left.ref,
      right: right.ref,
      units,
    };
    this._comparisons.set(comparisonId, { session, left, right: { ...right, ref: right.ref } });
    while (this._comparisons.size > MAX_PINNED_COMPARISONS) {
      const oldest = this._comparisons.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      this._comparisons.delete(oldest);
      this._deletePreparedComparisonContexts(oldest);
    }
    return session;
  }

  public async getUnitComparison(
    rightWorktreeId: string,
    comparisonId: string,
    unitId: string,
  ): Promise<UnitComparisonData> {
    const comparison = this._comparisons.get(comparisonId);
    if (comparison === undefined || comparison.right.ref.worktreeId !== rightWorktreeId) {
      throw new Error(`Comparison ${comparisonId} was not found`);
    }
    const unit = comparison.session.units.find((candidate) => candidate.unitId === unitId);
    if (unit === undefined) {
      throw new Error(`Unit ${unitId} is not part of comparison ${comparisonId}`);
    }

    const cacheKey = `${comparisonId}:${unitId}`;
    let materialized = this._materializedComparisons.get(cacheKey);
    if (materialized === undefined) {
      materialized = this._materializeUnitComparison(comparison, unit);
      this._materializedComparisons.set(cacheKey, materialized);
      materialized.catch(() => {
        if (this._materializedComparisons.get(cacheKey) === materialized) {
          this._materializedComparisons.delete(cacheKey);
        }
      });
      while (this._materializedComparisons.size > MAX_PREPARED_COMPARISON_CONTEXTS) {
        const oldest = this._materializedComparisons.keys().next().value;
        if (oldest === undefined) break;
        // Expire the entire pinned session: replaying just an evicted Unit can regenerate native IDs
        // while an already delivered snapshot or semantic result still refers to the old identities.
        const expiredId = oldest.slice(0, oldest.indexOf(":"));
        this._comparisons.delete(expiredId);
        this._deletePreparedComparisonContexts(expiredId);
      }
    }
    const data = await materialized;
    if (this._comparisons.get(comparisonId) !== comparison) {
      throw new Error(`Comparison ${comparisonId} has expired`);
    }
    // Native Sheet decoding consumes its block buffers; never expose the cached canonical payload.
    return { ...structuredClone(data), stale: this._isComparisonStale(comparison) };
  }

  private async _materializeUnitComparison(
    comparison: PinnedComparisonRecord,
    unit: UnitComparisonSummary,
  ): Promise<UnitComparisonData> {
    const [left, right, history] = await Promise.all([
      this._materializeComparisonSide(comparison.left, unit.unitId),
      this._materializeComparisonSide(comparison.right, unit.unitId),
      this._comparisonHistory(comparison, unit.unitId),
    ]);
    return {
      comparisonId: comparison.session.comparisonId,
      unit,
      fidelity: history.fidelity,
      ...(history.commonBaseRevision === undefined
        ? {}
        : { commonBaseRevision: history.commonBaseRevision }),
      left,
      right,
      leftChangesets: history.leftChangesets,
      rightChangesets: history.rightChangesets,
      stale: this._isComparisonStale(comparison),
    };
  }

  /** Build a paged, UI-independent diff context over one pinned Unit comparison. */
  public async getUnitComparisonContext(
    rightWorktreeId: string,
    comparisonId: string,
    unitId: string,
    query: UnitComparisonContextQuery = {},
  ): Promise<UnitComparisonContext> {
    const record = this._comparisons.get(comparisonId);
    if (record === undefined || record.right.ref.worktreeId !== rightWorktreeId) {
      throw new Error(`Comparison ${comparisonId} was not found`);
    }
    const cacheKey = `${comparisonId}:${unitId}`;
    let preparedPromise = this._preparedComparisonContexts.get(cacheKey);
    if (preparedPromise === undefined) {
      preparedPromise = this._prepareUnitComparisonContext(rightWorktreeId, comparisonId, unitId);
      this._preparedComparisonContexts.set(cacheKey, preparedPromise);
      preparedPromise.catch(() => {
        if (this._preparedComparisonContexts.get(cacheKey) === preparedPromise) {
          this._preparedComparisonContexts.delete(cacheKey);
        }
      });
      while (this._preparedComparisonContexts.size > MAX_PREPARED_COMPARISON_CONTEXTS) {
        const oldest = this._preparedComparisonContexts.keys().next().value as string | undefined;
        if (oldest === undefined) break;
        this._preparedComparisonContexts.delete(oldest);
      }
    }
    const prepared = await preparedPromise;
    if (this._comparisons.get(comparisonId) !== record) {
      throw new Error(`Comparison ${comparisonId} expired; create a new comparison`);
    }
    return {
      ...queryGatewayUnitComparison(prepared, query),
      stale: this._isComparisonStale(record),
    };
  }

  private async _prepareUnitComparisonContext(
    rightWorktreeId: string,
    comparisonId: string,
    unitId: string,
  ): Promise<PreparedGatewayUnitComparison> {
    const comparison = await this.getUnitComparison(rightWorktreeId, comparisonId, unitId);
    const [leftData, rightData] = await Promise.all([
      comparison.left.snapshot === undefined
        ? Promise.resolve(undefined)
        : decodeComparisonUnitData(
            comparison.unit.type,
            comparison.left.snapshot,
            comparison.left.sheetBlocks ?? [],
          ),
      comparison.right.snapshot === undefined
        ? Promise.resolve(undefined)
        : decodeComparisonUnitData(
            comparison.unit.type,
            comparison.right.snapshot,
            comparison.right.sheetBlocks ?? [],
          ),
    ]);
    return prepareGatewayUnitComparison({
      comparisonId,
      unit: comparison.unit,
      fidelity: comparison.fidelity,
      ...(comparison.commonBaseRevision === undefined
        ? {}
        : { commonBaseRevision: comparison.commonBaseRevision }),
      stale: comparison.stale,
      leftData,
      rightData,
      leftChangesets: comparison.leftChangesets,
      rightChangesets: comparison.rightChangesets,
    });
  }

  private _deletePreparedComparisonContexts(comparisonId: string): void {
    const prefix = `${comparisonId}:`;
    for (const key of this._materializedComparisons.keys()) {
      if (key.startsWith(prefix)) this._materializedComparisons.delete(key);
    }
    for (const key of this._preparedComparisonContexts.keys()) {
      if (key.startsWith(prefix)) this._preparedComparisonContexts.delete(key);
    }
  }

  public async createWorktreeUnit(
    worktreeId: string,
    type: number,
    name: string,
    requestedUnitId?: string,
    snapshot?: object,
  ): Promise<WorktreeCreatedUnit> {
    const adapter = unitAdapter(type);
    const { unitId, data: supplied } = resolveUnitIdentity(requestedUnitId, snapshot);
    const raw = supplied ?? adapter.defaultData(unitId, name);
    const data = withInitialIdentity(this._externalizeImages(raw, unitId, worktreeId), unitId);
    await this.runtime.worktreeService.createUnitFromData(
      { worktreeID: worktreeId, type: type as UniverType, data } as Parameters<
        typeof this.runtime.worktreeService.createUnitFromData
      >[0],
      callOptions("local", {
        [UNIVERFILE_WORKTREE_METADATA_KEY]: { unitNames: { [unitId]: name } },
      }),
    );
    return { unitId, type, name };
  }

  public deleteWorktreeUnit(worktreeId: string, unitId: string): void {
    const options = callOptions("local", {
      [UNIVERFILE_WORKTREE_CHANGE_METADATA_KEY]: { createdAtMs: Date.now() },
    });
    const result = this.runtime.worktreeAdapter.deleteUnit(
      databaseContext(options),
      worktreeId,
      unitId,
    );
    if (result.status !== "deleted") {
      throw new Error(`cannot delete Unit ${unitId} from Worktree ${worktreeId}: ${result.status}`);
    }
  }

  public discard(worktreeId: string): Promise<void> {
    return this._lock.run(`worktree:${worktreeId}`, async () => {
      const worktree = requireWorktree(this.runtime, worktreeId);
      if (worktree.status !== "draft" && worktree.status !== "ready") {
        throw new Error(`Worktree ${worktreeId} is ${worktree.status}; cannot discard`);
      }
      await this.runtime.worktreeService.discardWorktree(
        { worktreeID: worktreeId },
        callOptions("local"),
      );
    });
  }

  public ready(worktreeId: string): Promise<{ status: string; worktree: WorktreeRecord }> {
    return this._lock.run(`worktree:${worktreeId}`, async () => {
      await this.runtime.worktreeService.markReady(
        { worktreeID: worktreeId },
        callOptions("local"),
      );
      const readyWorktree = requireWorktree(this.runtime, worktreeId);
      return { status: readyWorktree.status, worktree: readyWorktree };
    });
  }

  public reopen(worktreeId: string): Promise<{ status: string }> {
    return this._lock.run(`worktree:${worktreeId}`, async () => {
      const worktree = requireWorktree(this.runtime, worktreeId);
      if (worktree.status !== "ready") {
        throw new Error(`Worktree ${worktreeId} is ${worktree.status}; cannot reopen`);
      }
      const result = await this.runtime.worktreeService.reopenWorktree(
        { worktreeID: worktreeId },
        callOptions("local"),
      );
      return { status: result.worktree.status };
    });
  }

  public merge(worktreeId: string): Promise<MergeOutcome> {
    return this._lock.run(`worktree:${worktreeId}`, () =>
      this._lock.run("merge", async () => {
        let worktree = requireWorktree(this.runtime, worktreeId);
        const deleted = this.runtime.worktreeAdapter.listDeletedUnits(worktreeId);
        const worktreeUnitIds = this.worktreeUnits(worktreeId).map((unit) => unit.unitId);
        const trunkById = new Map(this.listUnits().map((unit) => [unit.unitId, unit]));
        const deleteConflict = deleted.find((unit) => {
          const baseline = worktree.baseline[unit.unitId];
          const trunk = trunkById.get(unit.unitId);
          return (
            unit.deleteFromTrunk &&
            baseline !== undefined &&
            trunk !== undefined &&
            trunk.headRev > baseline
          );
        });
        if (deleteConflict) {
          return {
            ok: false,
            conflict: true,
            failedUnit: deleteConflict.unitId,
          };
        }
        if (worktree.status === "draft") {
          await this.runtime.worktreeService.markReady(
            { worktreeID: worktreeId },
            callOptions("local"),
          );
          worktree = requireWorktree(this.runtime, worktreeId);
        }
        const mergeUnits = this.worktreeUnits(worktreeId);
        const mergedUnitNames: Record<string, string> = {};
        const renamedUnits: UniverfileWorktreeUnitSummary[] = [];
        for (const unit of mergeUnits) {
          const baselineRevision = worktree.baseline[unit.unitId];
          if (baselineRevision === undefined) {
            mergedUnitNames[unit.unitId] = unit.name;
            continue;
          }

          const baseline = await this.worktreeGetUnitOnRev(
            worktreeId,
            unit.unitId,
            baselineRevision,
          );
          const baselineName = readSnapshotUnitName(baseline.snapshot);
          if (baselineName !== undefined && baselineName !== unit.name) {
            mergedUnitNames[unit.unitId] = unit.name;
            renamedUnits.push(unit);
          }
        }
        try {
          await this.runtime.worktreeService.mergeWorktree(
            { worktreeID: worktreeId },
            callOptions(worktree.agentId || "local", {
              [UNIVERFILE_UNIT_METADATA_KEY]: {
                unitNames: mergedUnitNames,
              },
            }),
          );
        } catch (error) {
          return {
            ok: false,
            conflict: true,
            failedUnit: errorUnitId(error) ?? "",
          };
        }

        const trunkDeletes = deleted.filter((unit) => unit.deleteFromTrunk);
        if (trunkDeletes.length > 0) {
          await this.runtime.trunkService.deleteUnits(
            {
              unitIDs: trunkDeletes.map((unit) => unit.unitId),
              hardDelete: false,
            },
            callOptions(worktree.agentId || "local"),
          );
        }
        const deletedUnitIds = new Set(deleted.map((unit) => unit.unitId));
        this.runtime.assetStore.publishWorktreeAssets(
          worktreeId,
          worktreeUnitIds.filter((unitId) => !deletedUnitIds.has(unitId)),
        );
        const mergedRevs = Object.fromEntries(
          this.runtime.trunkAdapter.listUnits().map((unit) => [unit.unitId, unit.headRev]),
        );
        return {
          ok: true,
          mergedRevs,
          broadcasts: [],
          addedUnits: [],
          updatedUnits: renamedUnits.map((unit) => ({
            unitId: unit.unitId,
            name: unit.name,
            headRev: mergedRevs[unit.unitId] ?? unit.headRev,
          })),
          removedUnits: trunkDeletes.map((unit) => unit.unitId),
        };
      }),
    );
  }

  public async previewMerge(worktreeId: string): Promise<MergePreview> {
    const worktree = requireWorktree(this.runtime, worktreeId);
    const trunkById = new Map(this.listUnits().map((unit) => [unit.unitId, unit]));
    const deletedById = new Map(
      this.runtime.worktreeAdapter.listDeletedUnits(worktreeId).map((unit) => [unit.unitId, unit]),
    );
    const units: MergeUnitPreview[] = [];

    for (const unit of this.worktreeUnits(worktreeId)) {
      const baseRev = worktree.baseline[unit.unitId];
      const trunk = trunkById.get(unit.unitId);
      const baseStale = baseRev !== undefined && trunk !== undefined && trunk.headRev > baseRev;
      units.push({
        unitId: unit.unitId,
        type: unit.type as UnitType,
        name: unit.name,
        status:
          baseRev === undefined ? "created" : unit.headRev > baseRev ? "modified" : "unchanged",
        ...(baseRev === undefined ? {} : { baseRev }),
        ...(trunk === undefined ? {} : { trunkRev: trunk.headRev }),
        baseStale,
      });
    }
    for (const deleted of deletedById.values()) {
      const baseRev = worktree.baseline[deleted.unitId];
      const trunk = trunkById.get(deleted.unitId);
      const baseStale = baseRev !== undefined && trunk !== undefined && trunk.headRev > baseRev;
      units.push({
        unitId: deleted.unitId,
        type: deleted.type as UnitType,
        name: deleted.name,
        status: baseStale ? "conflict" : "deleted",
        ...(baseRev === undefined ? {} : { baseRev }),
        ...(trunk === undefined ? {} : { trunkRev: trunk.headRev }),
        baseStale,
      });
    }
    return {
      worktreeId,
      mergeable: units.every((unit) => unit.status !== "conflict"),
      diverged: units.some((unit) => unit.baseStale),
      units,
      conflicts: units.filter((unit) => unit.status === "conflict").map((unit) => unit.unitId),
    };
  }

  public async getMergePreviewUnit(
    worktreeId: string,
    unitId: string,
  ): Promise<MergePreviewUnitData> {
    const unit = this.worktreeUnits(worktreeId).find((candidate) => candidate.unitId === unitId);
    if (!unit) {
      const deleted = this.runtime.worktreeAdapter
        .listDeletedUnits(worktreeId)
        .find((candidate) => candidate.unitId === unitId);
      if (deleted) {
        return {
          type: deleted.type,
          changesets: [],
          error: `Unit ${unitId} is deleted in Worktree ${worktreeId}`,
        };
      }
      throw new Error(`Unit ${unitId} is not part of Worktree ${worktreeId}`);
    }
    const result = await this.runtime.worktreeService.getUnitLoadData(
      {
        worktreeID: worktreeId,
        unitID: unitId,
        type: unit.type,
        revision: 0,
      },
      callOptions("local"),
    );
    const sheetBlocks =
      unit.type === UniverType.UNIVER_SHEET
        ? await this._readWorktreeSheetBlocks(worktreeId, unitId, unit.type, result.snapshot)
        : undefined;
    return {
      type: unit.type,
      snapshot: result.snapshot,
      ...(sheetBlocks === undefined ? {} : { sheetBlocks }),
      changesets: [...result.changesets],
    };
  }

  public handleSdkRequest(
    request: IncomingMessage,
    response: ServerResponse,
    sdkUrl: string,
  ): void {
    this.runtime.handleRequest(request, response, sdkUrl);
  }

  public handleSdkUpgrade(
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer,
    sdkUrl: string,
  ): void {
    this.runtime.handleUpgrade(request, socket, head, sdkUrl);
  }

  public async dispose(): Promise<void> {
    this._comparisons.clear();
    this._materializedComparisons.clear();
    this._preparedComparisonContexts.clear();
    await this._exchange?.dispose();
    await this.runtime.dispose();
  }

  public getCurrentRev(unitId: string): number | undefined {
    return this.listUnits().find((unit) => unit.unitId === unitId)?.headRev;
  }

  public hasUnit(unitId: string): boolean {
    return this.getCurrentRev(unitId) !== undefined;
  }

  // The converter allocates the Unit ID before the snapshot exists.
  public storeImportedAsset(input: UniverfileStoreAssetInput): UniverfileAssetRecord {
    return this.runtime.assetStore.store({ ...input, reuseInScope: true });
  }

  public storeAsset(input: {
    readonly unitId: string;
    readonly worktreeId?: string;
    readonly originalFilename: string;
    readonly mediaType: string;
    readonly bytes: Uint8Array;
  }): UniverfileAssetRecord {
    if (input.worktreeId === undefined) {
      if (!this.hasUnit(input.unitId)) throw new CollabGatewayAssetScopeNotFoundError();
    } else {
      let worktree: WorktreeRecord;
      try {
        worktree = requireWorktree(this.runtime, input.worktreeId);
        this._requireWorktreeUnit(input.worktreeId, input.unitId);
      } catch {
        throw new CollabGatewayAssetScopeNotFoundError();
      }
      if (worktree.status !== "draft") {
        throw new CollabGatewayAssetScopeNotFoundError();
      }
    }
    return this.runtime.assetStore.store(input);
  }

  public openAsset(assetId: string, worktreeId?: string): UniverfileOpenedAsset | null {
    const opened = this.runtime.assetStore.open(assetId);
    if (opened === null) return null;
    if (worktreeId === undefined) {
      if (opened.record.worktreeId !== null || !this.hasUnit(opened.record.unitId)) return null;
      return opened;
    }
    if (opened.record.worktreeId !== null && opened.record.worktreeId !== worktreeId) {
      return null;
    }
    try {
      requireWorktree(this.runtime, worktreeId);
      this._requireWorktreeUnit(worktreeId, opened.record.unitId);
    } catch {
      return null;
    }
    return opened;
  }

  public hasConnections(): boolean {
    return this.runtime.hasConnections();
  }

  private _pinComparisonSide(request: UnitComparisonRefRequest): PinnedComparisonSide {
    if (request.kind === "trunk") {
      const units = this.listUnits().map(
        (unit): PinnedComparisonUnit => ({
          unitId: unit.unitId,
          type: unit.type,
          name: unit.name,
          revision: unit.headRev,
        }),
      );
      return {
        ref: {
          kind: "trunk",
          label: "Trunk",
          heads: Object.fromEntries(units.map((unit) => [unit.unitId, unit.revision])),
        },
        units: new Map(units.map((unit) => [unit.unitId, unit])),
        baseline: {},
      };
    }

    const worktree = requireWorktree(this.runtime, request.worktreeId);
    if (worktree.status !== "draft" && worktree.status !== "ready") {
      throw new Error(`Worktree ${request.worktreeId} is ${worktree.status}; cannot compare it`);
    }
    const units = this.worktreeUnits(request.worktreeId).map(
      (unit): PinnedComparisonUnit => ({
        unitId: unit.unitId,
        type: unit.type,
        name: unit.name,
        revision: unit.headRev,
      }),
    );
    return {
      ref: {
        kind: "worktree",
        worktreeId: request.worktreeId,
        label: worktree.name || request.worktreeId,
        heads: Object.fromEntries(units.map((unit) => [unit.unitId, unit.revision])),
      },
      units: new Map(units.map((unit) => [unit.unitId, unit])),
      baseline: { ...worktree.baseline },
    };
  }

  private async _materializeComparisonSide(
    side: PinnedComparisonSide,
    unitId: string,
  ): Promise<MaterializedComparisonSide> {
    const unit = side.units.get(unitId);
    if (unit === undefined) return { present: false };

    const loadData =
      side.ref.kind === "trunk"
        ? await this.runtime.trunkService.getUnitLoadDataWithBlocks(
            { unitID: unitId, type: unit.type, revision: unit.revision },
            callOptions("local", { source: "worktree-comparison" }),
          )
        : await this._getWorktreeLoadDataWithBlocks(
            side.ref.worktreeId,
            unitId,
            unit.type,
            unit.revision,
          );
    const materializer = new UnitSnapshotMaterializer(GATEWAY_UNIT_RUNTIME);
    try {
      const materialized = await materializer.materializeSnapshot(loadData);
      return {
        present: true,
        revision: unit.revision,
        snapshot: materialized.snapshot,
        ...(materialized.sheetBlocks.length === 0
          ? {}
          : {
              sheetBlocks: materialized.sheetBlocks.map((block) => ({
                id: block.id,
                startRow: block.startRow,
                endRow: block.endRow,
                data: JSON.parse(new TextDecoder().decode(block.data)) as object,
              })),
            }),
      };
    } finally {
      await materializer.dispose();
    }
  }

  private async _getWorktreeLoadDataWithBlocks(
    worktreeId: string,
    unitId: string,
    type: UniverType,
    revision: number,
  ): Promise<UnitLoadDataWithBlocks> {
    const loadData = await this.runtime.worktreeService.getUnitLoadData(
      { worktreeID: worktreeId, unitID: unitId, type, revision },
      callOptions("local"),
    );
    const sheetBlocks =
      loadData.snapshot.workbook === undefined
        ? []
        : await this._readWorktreeSerializedSheetBlocks(
            worktreeId,
            unitId,
            type,
            loadData.snapshot,
          );
    return { ...loadData, sheetBlocks };
  }

  private async _comparisonHistory(
    comparison: PinnedComparisonRecord,
    unitId: string,
  ): Promise<{
    readonly fidelity: "history" | "snapshot";
    readonly commonBaseRevision?: number;
    readonly leftChangesets: readonly IProtocolChangeset[];
    readonly rightChangesets: readonly IProtocolChangeset[];
  }> {
    const leftUnit = comparison.left.units.get(unitId);
    const rightUnit = comparison.right.units.get(unitId);
    if (leftUnit === undefined || rightUnit === undefined) {
      return { fidelity: "snapshot", leftChangesets: [], rightChangesets: [] };
    }
    const leftBase =
      comparison.left.ref.kind === "trunk" ? undefined : comparison.left.baseline[unitId];
    const rightBase = comparison.right.baseline[unitId];
    const commonBaseRevision =
      comparison.left.ref.kind === "trunk"
        ? rightBase
        : leftBase === undefined || rightBase === undefined
          ? undefined
          : Math.min(leftBase, rightBase);
    if (commonBaseRevision === undefined) {
      return { fidelity: "snapshot", leftChangesets: [], rightChangesets: [] };
    }
    try {
      const [leftChangesets, rightChangesets] = await Promise.all([
        this._comparisonPathChangesets(comparison.left, unitId, commonBaseRevision),
        this._comparisonPathChangesets(comparison.right, unitId, commonBaseRevision),
      ]);
      return {
        fidelity: "history",
        commonBaseRevision,
        leftChangesets,
        rightChangesets,
      };
    } catch {
      return { fidelity: "snapshot", leftChangesets: [], rightChangesets: [] };
    }
  }

  private async _comparisonPathChangesets(
    side: PinnedComparisonSide,
    unitId: string,
    commonBaseRevision: number,
  ): Promise<readonly IProtocolChangeset[]> {
    const unit = side.units.get(unitId);
    if (unit === undefined) return [];
    if (side.ref.kind === "trunk") {
      const trunk = await this.runtime.trunkService.getChangesets(
        {
          unitID: unitId,
          type: unit.type,
          from: commonBaseRevision,
          to: unit.revision,
        },
        callOptions("local"),
      );
      return trunk.changesets;
    }

    const baseline = side.baseline[unitId];
    if (baseline === undefined) throw new Error(`Unit ${unitId} has no common Trunk baseline`);
    const trunk =
      baseline <= commonBaseRevision
        ? []
        : (
            await this.runtime.trunkService.getChangesets(
              {
                unitID: unitId,
                type: unit.type,
                from: commonBaseRevision,
                to: baseline,
              },
              callOptions("local"),
            )
          ).changesets;
    const draft = await this.runtime.worktreeService.getChangesets(
      {
        worktreeID: side.ref.worktreeId,
        unitID: unitId,
        type: unit.type,
        from: baseline,
        to: unit.revision,
      },
      callOptions("local"),
    );
    return [...trunk, ...draft.changesets];
  }

  private _isComparisonStale(comparison: PinnedComparisonRecord): boolean {
    return (
      this._isComparisonSideStale(comparison.left) || this._isComparisonSideStale(comparison.right)
    );
  }

  private _isComparisonSideStale(side: PinnedComparisonSide): boolean {
    const current =
      side.ref.kind === "trunk" ? this.listUnits() : this.worktreeUnits(side.ref.worktreeId);
    if (current.length !== side.units.size) return true;
    return current.some((unit) => side.units.get(unit.unitId)?.revision !== unit.headRev);
  }

  private _requireWorktreeUnit(worktreeId: string, unitId: string): UniverfileWorktreeUnitSummary {
    const unit = this.worktreeUnits(worktreeId).find((candidate) => candidate.unitId === unitId);
    if (!unit) {
      throw new Error(`Unit ${unitId} is not part of Worktree ${worktreeId}`);
    }
    return unit;
  }

  private _externalizeImages(value: object, unitId: string, worktreeId?: string): object;
  private _externalizeImages(value: unknown, unitId: string, worktreeId?: string): unknown {
    return externalizeEmbeddedImages(value, {
      store: ({ bytes, filename, mediaType }) =>
        this.runtime.assetStore.store({
          unitId,
          ...(worktreeId === undefined ? {} : { worktreeId }),
          originalFilename: filename,
          mediaType,
          bytes,
          reuseInScope: true,
        }).assetId,
    });
  }

  private async _readWorktreeSheetBlocks(
    worktreeId: string,
    unitId: string,
    type: UniverType,
    snapshot: ISnapshot,
  ): Promise<IDeserializedSheetBlock[]> {
    const blocks = await this._readWorktreeSerializedSheetBlocks(
      worktreeId,
      unitId,
      type,
      snapshot,
    );
    return blocks.map((block) => ({
      id: block.id,
      startRow: block.startRow,
      endRow: block.endRow,
      data: JSON.parse(new TextDecoder().decode(block.data)) as object,
    }));
  }

  private async _readWorktreeSerializedSheetBlocks(
    worktreeId: string,
    unitId: string,
    type: UniverType,
    snapshot: ISnapshot,
  ): Promise<ISheetBlock[]> {
    const blockIDs = Object.values(snapshot.workbook?.blockMeta ?? {}).flatMap(
      (meta) => meta.blocks,
    );
    const blocks = await Promise.all(
      blockIDs.map(async (blockID) => {
        const result = await this.runtime.worktreeService.getSheetBlock(
          {
            worktreeID: worktreeId,
            unitID: unitId,
            type,
            blockID,
          },
          callOptions("local"),
        );
        if (!result.block) return undefined;
        return result.block;
      }),
    );
    return blocks.filter((block): block is ISheetBlock => block !== undefined);
  }
}

class WorktreeCatalogCompatibility {
  public constructor(private readonly _runtime: GatewayFileRuntime) {}

  public getWorktree(worktreeId: string): WorktreeRecord | undefined {
    const row = this._runtime.worktreeAdapter
      .listWorktrees()
      .find((worktree) => worktree.worktreeId === worktreeId);
    return row ? toWorktreeRecord(row) : undefined;
  }
}

function callOptions(
  userId: string,
  customData: Record<string, unknown> = {},
): CollabMemberContext {
  return {
    memberID: `gateway-${randomUUID()}`,
    userID: userId,
    customData,
  };
}

function databaseContext(options: CollabMemberContext): DatabaseContext {
  return {
    userID: options.userID,
    customData: options.customData ?? {},
    request: {},
  };
}

function withInitialIdentity(raw: object, unitId: string): CreateUnitFromDataInput["data"] {
  return {
    ...raw,
    id: unitId,
    rev: INITIAL_REVISION,
  } as CreateUnitFromDataInput["data"];
}

function requireWorktree(runtime: GatewayFileRuntime, worktreeId: string): WorktreeRecord {
  const row = runtime.worktreeAdapter
    .listWorktrees()
    .find((worktree) => worktree.worktreeId === worktreeId);
  if (!row) {
    throw new Error(`Worktree ${worktreeId} not found`);
  }
  return toWorktreeRecord(row);
}

function toWorktreeRecord(row: UniverfileWorktreeSummary): WorktreeRecord {
  return {
    worktreeId: row.worktreeId,
    status: row.status === "merging" ? "ready" : row.status,
    agentId: row.agentId,
    name: row.name,
    baseline: { ...row.baseline },
    createdAt: row.createdAt,
    ...(row.mergedAt === undefined ? {} : { mergedAt: row.mergedAt }),
  };
}

function readSnapshotUnitName(snapshot: ISnapshot | undefined): string | undefined {
  return (
    snapshot?.workbook?.name ??
    snapshot?.doc?.name ??
    snapshot?.slide?.name ??
    snapshot?.board?.name
  );
}

function newWorktreeId(): string {
  return `wt-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function errorUnitId(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  const details = (error as { readonly details?: unknown }).details;
  if (!details || typeof details !== "object") return undefined;
  const unitID = (details as { readonly unitID?: unknown }).unitID;
  return typeof unitID === "string" ? unitID : undefined;
}

function asMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
