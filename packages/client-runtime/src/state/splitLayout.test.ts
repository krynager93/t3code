import { EnvironmentId, ThreadId, type ScopedThreadRef } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  assignThread,
  closePane,
  equalizeSplit,
  focusPane,
  MAX_SPLIT_PANES,
  minimumSizeFraction,
  minimumSplitSize,
  paneAfterClose,
  reconcileSplitLayout,
  resizeSplit,
  singlePaneLayout,
  splitPane,
  splitPanes,
  SplitLayoutSchema,
  type SplitBranch,
  type SplitLayout,
  type SplitNode,
} from "./splitLayout.ts";

const ref = (id: string): ScopedThreadRef => ({
  environmentId: EnvironmentId.make("env"),
  threadId: ThreadId.make(id),
});

const pane = (id: string): SplitNode => ({ kind: "pane", id, threadRef: ref(id) });

const branch = (
  direction: SplitBranch["direction"],
  sizes: ReadonlyArray<number>,
  ...children: ReadonlyArray<SplitNode>
): SplitBranch => ({ kind: "split", direction, sizes, children });

const layout = (root: SplitNode, focusedPaneId: string): SplitLayout => ({ root, focusedPaneId });

describe("splitPane", () => {
  it("inserts a sibling and halves the size when the parent has the same direction", () => {
    const next = splitPane(
      layout(branch("row", [0.6, 0.4], pane("a"), pane("b")), "b"),
      "a",
      "row",
      ref("c"),
      "c",
    );
    expect(next).toEqual(
      layout(branch("row", [0.3, 0.3, 0.4], pane("a"), pane("c"), pane("b")), "c"),
    );
  });

  it("wraps the pane in a new branch when the direction differs", () => {
    const next = splitPane(
      layout(branch("row", [0.6, 0.4], pane("a"), pane("b")), "a"),
      "b",
      "column",
      null,
      "c",
    );
    expect(next).toEqual(
      layout(
        branch(
          "row",
          [0.6, 0.4],
          pane("a"),
          branch("column", [0.5, 0.5], pane("b"), { kind: "pane", id: "c", threadRef: null }),
        ),
        "c",
      ),
    );
  });

  it("returns null once the pane cap is reached", () => {
    let current = singlePaneLayout(ref("p1"), "p1");
    for (let n = 2; n <= MAX_SPLIT_PANES; n++) {
      current = splitPane(current, "p1", "row", null, `p${n}`)!;
    }
    expect(splitPanes(current)).toHaveLength(MAX_SPLIT_PANES);
    expect(splitPane(current, "p1", "row", null, "p7")).toBeNull();
  });
});

describe("closePane", () => {
  const three = branch("row", [0.2, 0.3, 0.5], pane("a"), pane("b"), pane("c"));

  it("gives the space and focus to the previous sibling", () => {
    expect(closePane(layout(three, "b"), "b")).toEqual(
      layout(branch("row", [0.5, 0.5], pane("a"), pane("c")), "a"),
    );
  });

  it("gives the space to the next sibling when closing the first", () => {
    expect(closePane(layout(three, "a"), "a")).toEqual(
      layout(branch("row", [0.5, 0.5], pane("b"), pane("c")), "b"),
    );
  });

  it("leaves focus alone when another pane is closed", () => {
    expect(closePane(layout(three, "c"), "a").focusedPaneId).toBe("c");
  });

  it("focuses the pane bordering the closed one inside an absorbing branch", () => {
    const column = branch("column", [0.5, 0.5], pane("a"), pane("b"));
    expect(
      closePane(layout(branch("row", [0.5, 0.5], column, pane("c")), "c"), "c").focusedPaneId,
    ).toBe("b");
    expect(
      closePane(layout(branch("row", [0.5, 0.5], pane("c"), column), "c"), "c").focusedPaneId,
    ).toBe("a");
  });

  it("replaces a one-child branch and flattens it into a parent of the same direction", () => {
    const tree = branch(
      "row",
      [0.6, 0.4],
      branch("column", [0.5, 0.5], branch("row", [0.25, 0.75], pane("a"), pane("b")), pane("c")),
      pane("d"),
    );
    expect(closePane(layout(tree, "c"), "c")).toEqual(
      layout(branch("row", [0.15, 0.6 * 0.75, 0.4], pane("a"), pane("b"), pane("d")), "b"),
    );
  });

  it("returns the input when it is the only pane", () => {
    const only = singlePaneLayout(ref("a"), "a");
    expect(closePane(only, "a")).toBe(only);
  });
});

describe("paneAfterClose", () => {
  const four = layout(
    branch(
      "row",
      [0.25, 0.25, 0.5],
      pane("a"),
      pane("b"),
      branch("column", [0.5, 0.5], pane("c"), pane("d")),
    ),
    "a",
  );
  it.each([
    { close: "b", focusable: ["a", "c", "d"], next: "a" },
    { close: "a", focusable: ["b", "c", "d"], next: "b" },
    { close: "a", focusable: ["c", "d"], next: "c" },
    { close: "b", focusable: ["d"], next: "d" },
    { close: "d", focusable: ["d"], next: undefined },
  ])("closing $close with $focusable to choose from gives $next", ({ close, focusable, next }) => {
    expect(paneAfterClose(four, close, (candidate) => focusable.includes(candidate.id))?.id).toBe(
      next,
    );
  });
});

describe("resizing", () => {
  const nested = layout(
    branch(
      "column",
      [0.5, 0.5],
      branch("row", [0.2, 0.3, 0.5], pane("a"), pane("b"), pane("c")),
      pane("d"),
    ),
    "a",
  );

  it("turns one branch's measured sizes into fractions and leaves the others alone", () => {
    const next = resizeSplit(nested, [0], [200, 500, 300]);
    const sizes = ((next.root as SplitBranch).children[0] as SplitBranch).sizes;
    expect(sizes).toEqual([0.2, 0.5, 0.3]);
    expect((next.root as SplitBranch).sizes).toEqual([0.5, 0.5]);
  });

  it("equalizes one branch", () => {
    const next = equalizeSplit(nested, [0]);
    expect(((next.root as SplitBranch).children[0] as SplitBranch).sizes).toEqual([
      1 / 3,
      1 / 3,
      1 / 3,
    ]);
  });

  it("sums minimum sizes along the split direction", () => {
    expect(minimumSplitSize(branch("row", [0.5, 0.5], pane("a"), pane("b")))).toEqual({
      width: 640,
      height: 180,
    });
    expect(minimumSplitSize(branch("column", [0.5, 0.5], pane("a"), pane("b")))).toEqual({
      width: 320,
      height: 360,
    });
  });

  it("expresses a child's minimum as a fraction of its container", () => {
    const row = branch(
      "row",
      [0.5, 0.5],
      pane("a"),
      branch("row", [0.5, 0.5], pane("b"), pane("c")),
    );
    expect(minimumSizeFraction(row, 1, 1280)).toBe(0.5);
  });
});

describe("focus and threads", () => {
  const two = layout(branch("row", [0.5, 0.5], pane("a"), pane("b")), "a");

  it("focuses an existing pane and ignores an unknown one", () => {
    expect(focusPane(two, "b").focusedPaneId).toBe("b");
    expect(focusPane(two, "missing")).toBe(two);
  });

  it("assigns a thread to one pane", () => {
    expect(splitPanes(assignThread(two, "b", ref("x"))).map((p) => p.threadRef)).toEqual([
      ref("a"),
      ref("x"),
    ]);
  });

  it("focuses the pane already showing the route thread", () => {
    const next = reconcileSplitLayout(two, ref("b"));
    expect(next.focusedPaneId).toBe("b");
    expect(next.root).toBe(two.root);
  });

  it("puts an unseen route thread in the focused pane, even an empty one", () => {
    const next = reconcileSplitLayout(two, ref("x"));
    expect(splitPanes(next).map((p) => p.threadRef)).toEqual([ref("x"), ref("b")]);
    expect(
      splitPanes(reconcileSplitLayout(singlePaneLayout(null), ref("x")))[0]?.threadRef,
    ).toEqual(ref("x"));
  });

  it("returns the same object when nothing changes", () => {
    expect(reconcileSplitLayout(two, ref("a"))).toBe(two);
  });
});

const decode = Schema.decodeUnknownSync(SplitLayoutSchema);
const encode = Schema.encodeSync(SplitLayoutSchema);

describe("SplitLayoutSchema", () => {
  const valid = layout(
    branch("row", [0.5, 0.5], pane("a"), branch("column", [0.5, 0.5], pane("b"), pane("c"))),
    "c",
  );

  it("decodes a round-tripped layout", () => {
    const stored = JSON.stringify(encode(valid));
    expect(decode(JSON.parse(stored))).toEqual(valid);
  });

  it.each([
    ["a pane without an id", { root: { kind: "pane" } }],
    ["sizes that do not match children", layout(branch("row", [1], pane("a"), pane("b")), "a")],
    ["a branch with one child", layout(branch("row", [1], pane("a")), "a")],
    ["a negative size", layout(branch("row", [-0.5, 1.5], pane("a"), pane("b")), "a")],
    ["a zero size", layout(branch("row", [0, 1], pane("a"), pane("b")), "a")],
    ["a NaN size", layout(branch("row", [Number.NaN, 1], pane("a"), pane("b")), "a")],
    ["an infinite size", layout(branch("row", [Infinity, 1], pane("a"), pane("b")), "a")],
    ["a focus naming no pane", layout(pane("a"), "b")],
    ["repeated pane ids", layout(branch("row", [0.5, 0.5], pane("a"), pane("a")), "a")],
    [
      "more than six panes",
      layout(
        branch("row", Array(7).fill(1 / 7), ...["a", "b", "c", "d", "e", "f", "g"].map(pane)),
        "a",
      ),
    ],
  ])("rejects %s", (_name, input) => {
    expect(() => decode(input)).toThrow();
  });
});
