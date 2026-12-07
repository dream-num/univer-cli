import { EventSubject, LifecycleService, LifecycleStages, Univer } from "@univerjs/core";
import { IRenderManagerService } from "@univerjs/engine-render";
import { afterEach, describe, expect, it, vi } from "vitest";
import { initializeDocumentViewPosition } from "../src/core/document-view-position";

const instances: Univer[] = [];
afterEach(() => { for (const univer of instances.splice(0)) univer.dispose(); });
function instance(): Univer {
  const univer = new Univer();
  instances.push(univer);
  return univer;
}

describe("live Doc first visible position", () => {
  function setup(): { univer: Univer; lifecycle: LifecycleService; engine: { width: number; height: number; onTransformChange$: EventSubject<unknown> }; position: ReturnType<typeof vi.fn> } {
    const univer = instance();
    const injector = univer.__getInjector();
    const position = vi.fn();
    const engine = { width: 1, height: 1, onTransformChange$: new EventSubject<unknown>() };
    injector.add([IRenderManagerService, { useValue: {
      getRenderUnitById: (id: string) => id === "doc" ? { engine, with: () => ({ calculatePagePosition: position }) } : null
    } }]);
    return { univer, lifecycle: injector.get(LifecycleService), engine, position };
  }

  it("positions after mount even when the first resize precedes Rendered", () => {
    const { univer, lifecycle, engine, position } = setup();
    const disposable = initializeDocumentViewPosition(univer, "doc");
    engine.width = 960; engine.height = 600;
    engine.onTransformChange$.emitEvent({});
    expect(position).not.toHaveBeenCalled();
    lifecycle.stage = LifecycleStages.Rendered;
    expect(position).toHaveBeenCalledTimes(1);
    engine.onTransformChange$.emitEvent({});
    expect(position).toHaveBeenCalledTimes(1);
    disposable.dispose();
  });

  it("waits for a hidden container to obtain a real size", () => {
    const { univer, lifecycle, engine, position } = setup();
    lifecycle.stage = LifecycleStages.Rendered;
    const disposable = initializeDocumentViewPosition(univer, "doc");
    engine.onTransformChange$.emitEvent({});
    expect(position).not.toHaveBeenCalled();
    engine.width = 960; engine.height = 600;
    engine.onTransformChange$.emitEvent({});
    expect(position).toHaveBeenCalledTimes(1);
    disposable.dispose();
  });

  it.each([false, true])("cancels positioning when disposed (already rendered: %s)", (rendered) => {
    const { univer, lifecycle, engine, position } = setup();
    if (rendered) lifecycle.stage = LifecycleStages.Rendered;
    const disposable = initializeDocumentViewPosition(univer, "doc");
    disposable.dispose();
    if (!rendered) lifecycle.stage = LifecycleStages.Rendered;
    engine.width = 960; engine.height = 600;
    engine.onTransformChange$.emitEvent({});
    expect(position).not.toHaveBeenCalled();
  });
});
