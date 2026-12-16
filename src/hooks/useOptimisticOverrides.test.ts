import { describe, expect, it } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useOptimisticOverrides } from "./useOptimisticOverrides.js";

const snapshot = (price: string) => [{ id: "1", price, title: "Atlas" }, { id: "2", price, title: "Borealis" }];

describe("useOptimisticOverrides (#370)", () => {
  it("merges edits over the current snapshot", () => {
    const { result } = renderHook(() => useOptimisticOverrides(first));
    act(() => result.current.applyOverride("1", { price: "9" }));
    act(() => result.current.applyOverride("1", { title: "Edited" }));
    expect(result.current.resources).toEqual([{ id: "1", price: "9", title: "Edited" }, first[1]]);
  });

  it("releases the edits of every superseded snapshot", () => {
    const snapshots = ["1", "2", "3", "4"].map(snapshot);
    const { result, rerender } = renderHook(({ data }) => useOptimisticOverrides(data), {
      initialProps: { data: snapshots[0] },
    });
    for (const data of snapshots) {
      rerender({ data });
      expect(result.current.resources).toEqual(data);
      act(() => result.current.applyOverride("1", { price: "99" }));
      expect(result.current.resources[0].price).toBe("99");
    }
    // An edit still held against an old snapshot would reappear with it.
    for (const data of snapshots.slice(0, 3)) {
      rerender({ data });
      expect(result.current.resources).toEqual(data);
    }
  });
});

const first = snapshot("1");
