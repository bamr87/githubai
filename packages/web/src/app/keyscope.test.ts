// keyscope.ts is where keys v1's list-shaped actions land: the newest registration that has a handler wins, an older
// one still answers what the newer lacks, and unregistering hands the key back.
import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { handlerFor, registerKeyScope, useKeyScope } from "./keyscope";

describe("handlerFor", () => {
  it("finds nothing when nothing registered", () => {
    expect(handlerFor("move")).toBeUndefined();
  });

  it("reaches the newest registration that has the handler", () => {
    const older = vi.fn();
    const newer = vi.fn();
    const offOlder = registerKeyScope(() => ({ move: older, copy: older }));
    const offNewer = registerKeyScope(() => ({ move: newer }));
    handlerFor("move")?.(1);
    expect(newer).toHaveBeenCalledWith(1);
    expect(older).not.toHaveBeenCalled();
    handlerFor("copy")?.();
    expect(older).toHaveBeenCalledTimes(1);
    offNewer();
    handlerFor("move")?.(-1);
    expect(older).toHaveBeenCalledWith(-1);
    offOlder();
    expect(handlerFor("move")).toBeUndefined();
  });

  it("unregisters the right one whatever the order", () => {
    const a = vi.fn();
    const b = vi.fn();
    const offA = registerKeyScope(() => ({ open: a }));
    const offB = registerKeyScope(() => ({ open: b }));
    offA();
    handlerFor("open")?.();
    expect(b).toHaveBeenCalled();
    offB();
    expect(handlerFor("open")).toBeUndefined();
  });
});

describe("useKeyScope", () => {
  it("registers for the component's life and always reads the latest closure", () => {
    const first = vi.fn();
    const second = vi.fn();
    const { rerender, unmount } = renderHook(({ fn }) => useKeyScope({ sort: fn }), { initialProps: { fn: first } });
    handlerFor("sort")?.();
    expect(first).toHaveBeenCalledTimes(1);
    rerender({ fn: second });
    handlerFor("sort")?.();
    expect(second).toHaveBeenCalledTimes(1);
    unmount();
    expect(handlerFor("sort")).toBeUndefined();
  });

  it("registers nothing while disabled", () => {
    const fn = vi.fn();
    const { rerender, unmount } = renderHook(({ on }) => useKeyScope({ edge: fn }, on), {
      initialProps: { on: false },
    });
    expect(handlerFor("edge")).toBeUndefined();
    rerender({ on: true });
    expect(handlerFor("edge")).toBeDefined();
    unmount();
  });
});
