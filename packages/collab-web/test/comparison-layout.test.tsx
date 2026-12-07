import type { UnitComparisonContext } from "@univer/collab-gateway-contract";
import {
  LifecycleService,
  LifecycleStages,
  LocaleType,
  Univer,
  UniverInstanceType,
  type IWorkbookData,
  type Workbook,
} from "@univerjs/core";
import { UniverFormulaEnginePlugin } from "@univerjs/engine-formula";
import { IRenderManagerService } from "@univerjs/engine-render";
import { UniverSheetsPlugin } from "@univerjs/sheets";
import { UniverSheetsFormulaPlugin } from "@univerjs/sheets-formula";
import { UniverSheetsNumfmtPlugin } from "@univerjs/sheets-numfmt";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLang } from "../src/i18n";
import type { App, AppSnapshot } from "../src/ui/app";
import { AppView } from "../src/ui/app-view";

const createdPanes = vi.hoisted(() => ({
  snapshots: [] as IWorkbookData[],
  models: [] as Workbook[],
  disposers: [] as Array<() => void>,
}));

vi.mock("../src/core/create-collab-web-comparison-univer", () => ({
  createCollabWebComparisonUniver: vi.fn(async ({ unitType }: { unitType: number }) => {
    const univer = new Univer({
      locale: LocaleType.EN_US,
      locales: { [LocaleType.EN_US]: {} },
    });
    const injector = univer.__getInjector();
    injector.add([
      IRenderManagerService,
      {
        useValue: {
          getRenderUnitById: () => ({
            with: () => ({
              ensureSkeleton: () => undefined,
              getCurrentParam: () => undefined,
              getSkeleton: () => ({ resetCache: vi.fn(), makeDirty: vi.fn() }),
              reCalculate: vi.fn(),
            }),
            mainComponent: { makeDirty: vi.fn() },
            scene: {
              addObject: vi.fn(),
              removeObject: vi.fn(),
              makeDirty: vi.fn(),
              getObjects: () => [],
              getViewport: () => undefined,
            },
          }),
        },
      },
    ]);
    if (unitType === UniverInstanceType.UNIVER_SHEET) {
      univer.registerPlugin(UniverFormulaEnginePlugin, { notExecuteFormula: true });
      univer.registerPlugin(UniverSheetsPlugin);
      univer.registerPlugin(UniverSheetsFormulaPlugin);
      univer.registerPlugin(UniverSheetsNumfmtPlugin);
    }
    const originalCreateUnit = univer.createUnit.bind(univer);
    univer.createUnit = ((type: UniverInstanceType, data: unknown) => {
      if (type === UniverInstanceType.UNIVER_SHEET) {
        const snapshot = data as IWorkbookData;
        createdPanes.snapshots.push(snapshot);
        const model = originalCreateUnit(type, snapshot) as Workbook;
        createdPanes.models.push(model);
        injector.get(LifecycleService).stage = LifecycleStages.Rendered;
        return model;
      }
      return originalCreateUnit(type, data as never);
    }) as typeof univer.createUnit;
    let disposed = false;
    const dispose = (): void => {
      if (disposed) return;
      disposed = true;
      univer.dispose();
    };
    createdPanes.disposers.push(dispose);
    return { univer, dispose };
  }),
}));

describe("comparison layout without step navigation", () => {
  let root: Root | undefined;

  beforeEach(async () => {
    await setLang("en-US");
    document.body.innerHTML = '<main id="root"></main>';
    createdPanes.snapshots = [];
    createdPanes.models = [];
    createdPanes.disposers = [];
  });

  afterEach(() => {
    root?.unmount();
    root = undefined;
    for (const dispose of createdPanes.disposers.splice(0)) dispose();
    document.body.innerHTML = "";
  });

  it.each([
    ["Sheet", UniverInstanceType.UNIVER_SHEET],
    ["Doc", UniverInstanceType.UNIVER_DOC],
    ["Slide", UniverInstanceType.UNIVER_SLIDE],
    ["Base", UniverInstanceType.UNIVER_BASE],
    ["Board", UniverInstanceType.UNIVER_BOARD],
  ] as const)("keeps %s comparison panes and source selection without the previous/next header", async (_name, type) => {
    const app = comparisonApp(type);
    root = createRoot(document.getElementById("root")!);
    flushSync(() => root?.render(<AppView app={app} />));
    await vi.waitFor(() => expect(document.querySelector("select")).not.toBeNull(), { timeout: 10_000 });
    expect(document.querySelector('[data-testid="comparison-change-navigator"]')).toBeNull();
    expect(document.querySelector("nav")).toBeNull();
    expect(document.body.textContent).toContain("Current edits");
    expect(document.querySelector("aside")).not.toBeNull();
    if (type === UniverInstanceType.UNIVER_SHEET) {
      await vi.waitFor(() => expect(createdPanes.snapshots).toHaveLength(2), { timeout: 10_000 });
      expect(document.querySelector('[data-testid="base-workbook-diff-fx-cell"]')).not.toBeNull();
      expect(document.querySelector('[data-testid="target-workbook-diff-fx-cell"]')).not.toBeNull();
    } else if (type !== UniverInstanceType.UNIVER_BASE) {
      expect(document.querySelectorAll('[data-native-diff-host="true"]')).toHaveLength(2);
    }
  });

  it("places scope in the sidebar header and switches formula display on both panes independently of diff mode", async () => {
    root = createRoot(document.getElementById("root")!);
    flushSync(() => root?.render(<AppView app={comparisonApp(UniverInstanceType.UNIVER_SHEET)} />));
    await vi.waitFor(() => expect(createdPanes.models).toHaveLength(2), { timeout: 10_000 });
    const scope = document.querySelector('[aria-label="Comparison scope"]')!;
    expect(scope.closest("aside header")).not.toBeNull();
    const scopeTabs = [...scope.querySelectorAll('[role="tab"]')];
    expect(scopeTabs.map((tab) => tab.textContent)).toEqual(["Worksheet", "Workbook"]);
    const toggle = [...document.querySelectorAll("button")].find((button) => button.textContent === "Show formulas")!;
    const content = [...document.querySelectorAll('[role="tab"]')].find((tab) => tab.textContent === "Content") as HTMLElement;
    flushSync(() => content.click());
    await vi.waitFor(() => expect(createdPanes.snapshots.slice(-2).map((snapshot) => snapshot.styles)).toEqual([{}, {}]));
    flushSync(() => toggle.click());
    await vi.waitFor(() => {
      const latestModels = createdPanes.models.slice(-2);
      expect(latestModels.map((model) => model.getSheets()[0]?.getCell(0, 1)?.v)).toEqual(["=A1*2", "=A1*2"]);
    });
    const formatting = [...document.querySelectorAll('[role="tab"]')].find((tab) => tab.textContent === "Formatting") as HTMLElement;
    flushSync(() => formatting.click());
    await vi.waitFor(() =>
      expect(createdPanes.snapshots.slice(-2).map((snapshot) => snapshot.styles)).toEqual([
        { heading: { bl: 1 } },
        { heading: { bl: 1 } },
      ]),
    );
  });
});

function comparisonApp(type: UniverInstanceType): App {
  const unit = { unitId: "unit", type, name: "Example", presence: "paired" as const };
  const context: UnitComparisonContext = {
    schemaVersion: 1, comparisonId: "cmp", unit, fidelity: "snapshot", stale: false, detail: "full",
    items: [], summary: { total: 0, insert: 0, delete: 0, update: 0, moved: 0, byEntityType: {} },
    coverage: { supportedEntityTypes: [] }, page: { offset: 0, limit: 1000, matched: 0, hasMore: false },
    diagnostics: { readiness: "ready", unsupportedMutationIds: [], codes: [] },
    productContext: { kind: "sheet", sheets: [] },
  };
  const workbook: IWorkbookData = {
    id: "unit",
    name: "Example",
    locale: LocaleType.EN_US,
    appVersion: "1",
    styles: { heading: { bl: 1 } },
    sheetOrder: ["sheet-1"],
    sheets: {
      "sheet-1": {
        id: "sheet-1",
        name: "Sheet 1",
        rowCount: 10,
        columnCount: 5,
        cellData: {
          0: { 0: { v: 5 }, 1: { f: "=A1*2", v: 10 } },
        },
      },
    },
  };
  const snapshot: AppSnapshot = {
    view: { kind: "worktree", worktreeId: "wt" }, selectedUnitId: "unit",
    trunkUnits: [], worktreeUnits: [], worktrees: [], previews: new Map(), previewErrors: new Map(),
    comparisonMode: true, comparisonLeft: { kind: "trunk" }, comparisonError: undefined,
    comparisonSession: {
      error: { code: 1, message: "" }, comparisonId: "cmp", createdAt: "2026-08-31T00:00:00.000Z",
      left: { kind: "trunk", label: "Main", heads: {} },
      right: { kind: "worktree", worktreeId: "wt", label: "Current edits", heads: {} }, units: [unit],
    },
    comparisonData: {
      context, leftUnitData: workbook, rightUnitData: workbook,
      response: {
        error: { code: 1, message: "" }, comparisonId: "cmp", unit, fidelity: "snapshot", stale: false,
        left: { present: true }, right: { present: true }, leftChangesets: [], rightChangesets: [],
      },
    },
    viewPreview: false, trunkEditingOptIn: false, flashWorktreeId: undefined, busy: false,
    lang: "en-US", languageLoading: undefined, languageError: false, appearance: "light", sidebarCollapsed: false,
  };
  return {
    mode: "embedded",
    subscribe: () => () => undefined,
    getSnapshot: () => snapshot,
    comparisonSourceWorktrees: () => [],
  } as unknown as App;
}
