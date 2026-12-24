import { ScopedThreadRef } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

import { threadKey } from "./entities.ts";

export const MAX_SPLIT_PANES = 6;
const MIN_PANE_WIDTH = 320;
const MIN_PANE_HEIGHT = 180;

export type SplitDirection = "row" | "column";
export type SplitPane = {
  readonly kind: "pane";
  readonly id: string;
  readonly threadRef: ScopedThreadRef | null;
};
export type SplitBranch = {
  readonly kind: "split";
  /** Absent in layouts stored before branches had ids. */
  readonly id?: string | undefined;
  readonly direction: SplitDirection;
  readonly sizes: ReadonlyArray<number>;
  readonly children: ReadonlyArray<SplitNode>;
};
export type SplitNode = SplitPane | SplitBranch;
export type SplitLayout = { readonly root: SplitNode; readonly focusedPaneId: string };

const SplitPaneSchema = Schema.Struct({
  kind: Schema.Literal("pane"),
  id: Schema.String,
  threadRef: Schema.NullOr(ScopedThreadRef),
});

const SplitBranchSchema = Schema.Struct({
  kind: Schema.Literal("split"),
  id: Schema.optional(Schema.String),
  direction: Schema.Literals(["row", "column"]),
  sizes: Schema.Array(Schema.Finite.check(Schema.isGreaterThan(0))),
  children: Schema.Array(
    Schema.suspend((): Schema.Codec<SplitNode, unknown> => SplitNodeSchema),
  ).check(Schema.isMinLength(2)),
}).check(Schema.makeFilter((branch) => branch.sizes.length === branch.children.length));

const SplitNodeSchema = Schema.Union([SplitPaneSchema, SplitBranchSchema]);

function spliced<T>(
  values: ReadonlyArray<T>,
  start: number,
  deleteCount: number,
  ...added: ReadonlyArray<T>
): Array<T> {
  const copy = [...values];
  copy.splice(start, deleteCount, ...added);
  return copy;
}

export function panesOf(node: SplitNode): ReadonlyArray<SplitPane> {
  return node.kind === "pane" ? [node] : node.children.flatMap(panesOf);
}

export const SplitLayoutSchema: Schema.Codec<SplitLayout, unknown> = Schema.Struct({
  root: SplitNodeSchema,
  focusedPaneId: Schema.String,
}).check(
  Schema.makeFilter((layout) => {
    const ids = panesOf(layout.root).map((pane) => pane.id);
    return (
      ids.length <= MAX_SPLIT_PANES &&
      new Set(ids).size === ids.length &&
      ids.includes(layout.focusedPaneId)
    );
  }),
);

function pathTo(node: SplitNode, paneId: string): ReadonlyArray<number> | null {
  if (node.kind === "pane") return node.id === paneId ? [] : null;
  for (const [index, child] of node.children.entries()) {
    const rest = pathTo(child, paneId);
    if (rest) return [index, ...rest];
  }
  return null;
}

function mapAt(
  node: SplitNode,
  path: ReadonlyArray<number>,
  fn: (node: SplitNode) => SplitNode,
): SplitNode {
  const [head, ...rest] = path;
  if (head === undefined) return fn(node);
  if (node.kind === "pane") return node;
  return {
    ...node,
    children: node.children.map((child, index) =>
      index === head ? mapAt(child, rest, fn) : child,
    ),
  };
}

function flatten(node: SplitNode): SplitNode {
  if (node.kind === "pane") return node;
  const entries = node.children.flatMap((child, index) => {
    const size = node.sizes[index]!;
    return child.kind === "split" && child.direction === node.direction
      ? child.children.map((inner, at) => ({ child: inner, size: size * child.sizes[at]! }))
      : [{ child, size }];
  });
  return {
    ...node,
    sizes: entries.map((entry) => entry.size),
    children: entries.map((entry) => entry.child),
  };
}

export function singlePaneLayout(threadRef: ScopedThreadRef | null, id = "pane-1"): SplitLayout {
  return { root: { kind: "pane", id, threadRef }, focusedPaneId: id };
}

export function splitPanes(layout: SplitLayout): ReadonlyArray<SplitPane> {
  return panesOf(layout.root);
}

export function splitPane(
  layout: SplitLayout,
  paneId: string,
  direction: SplitDirection,
  threadRef: ScopedThreadRef | null,
  newId: string,
): SplitLayout | null {
  if (splitPanes(layout).length >= MAX_SPLIT_PANES) return null;
  const path = pathTo(layout.root, paneId);
  if (!path) return layout;
  const added: SplitPane = { kind: "pane", id: newId, threadRef };
  let root = mapAt(layout.root, path, (pane) => ({
    kind: "split",
    id: `split:${newId}`,
    direction,
    sizes: [0.5, 0.5],
    children: [pane, added],
  }));
  if (path.length > 0) root = mapAt(root, path.slice(0, -1), flatten);
  return { root, focusedPaneId: newId };
}

export function closePane(layout: SplitLayout, paneId: string): SplitLayout {
  const path = pathTo(layout.root, paneId);
  const index = path?.at(-1);
  if (!path || index === undefined) return layout;
  const parentPath = path.slice(0, -1);
  let focusedPaneId = layout.focusedPaneId;
  let root = mapAt(layout.root, parentPath, (parent) => {
    if (parent.kind === "pane") return parent;
    const absorber = index === 0 ? 1 : index - 1;
    if (focusedPaneId === paneId) {
      const panes = panesOf(parent.children[absorber]!);
      focusedPaneId = panes.at(index === 0 ? 0 : -1)!.id;
    }
    const sizes = parent.sizes.map((size, at) =>
      at === absorber ? size + parent.sizes[index]! : size,
    );
    const children = spliced(parent.children, index, 1);
    return children.length === 1
      ? children[0]!
      : { ...parent, sizes: spliced(sizes, index, 1), children };
  });
  if (parentPath.length > 0) root = mapAt(root, parentPath.slice(0, -1), flatten);
  return { root, focusedPaneId };
}

/**
 * The pane to focus once `paneId` closes: the one that takes its space, or else the nearest pane
 * `canFocus` accepts.
 */
export function paneAfterClose(
  layout: SplitLayout,
  paneId: string,
  canFocus: (pane: SplitPane) => boolean,
): SplitPane | null {
  const closed = closePane(focusPane(layout, paneId), paneId);
  const panes = splitPanes(closed);
  const absorber = panes.findIndex((pane) => pane.id === closed.focusedPaneId);
  return (
    panes
      .map((pane, index) => ({ pane, distance: Math.abs(index - absorber) }))
      .filter(({ pane }) => pane.id !== paneId && canFocus(pane))
      .sort((left, right) => left.distance - right.distance)[0]?.pane ?? null
  );
}

/** Gives the branch at `path` the measured `sizes` of its children, in any one unit. */
export function resizeSplit(
  layout: SplitLayout,
  path: ReadonlyArray<number>,
  sizes: ReadonlyArray<number>,
): SplitLayout {
  const root = mapAt(layout.root, path, (node) => {
    if (node.kind === "pane" || sizes.length !== node.sizes.length) return node;
    const total = sizes.reduce((sum, size) => sum + size, 0);
    return { ...node, sizes: sizes.map((size) => size / total) };
  });
  return { ...layout, root };
}

export function equalizeSplit(layout: SplitLayout, path: ReadonlyArray<number>): SplitLayout {
  const root = mapAt(layout.root, path, (node) =>
    node.kind === "pane" ? node : { ...node, sizes: node.sizes.map(() => 1 / node.sizes.length) },
  );
  return { ...layout, root };
}

export function focusPane(layout: SplitLayout, paneId: string): SplitLayout {
  if (layout.focusedPaneId === paneId || !pathTo(layout.root, paneId)) return layout;
  return { ...layout, focusedPaneId: paneId };
}

export function assignThread(
  layout: SplitLayout,
  paneId: string,
  threadRef: ScopedThreadRef,
): SplitLayout {
  const path = pathTo(layout.root, paneId);
  if (!path) return layout;
  const root = mapAt(layout.root, path, (node) =>
    node.kind === "pane" ? { ...node, threadRef } : node,
  );
  return { ...layout, root };
}

export function reconcileSplitLayout(layout: SplitLayout, routeRef: ScopedThreadRef): SplitLayout {
  const key = threadKey(routeRef);
  const shows = (pane: SplitPane) => pane.threadRef !== null && threadKey(pane.threadRef) === key;
  const panes = splitPanes(layout);
  if (panes.some((pane) => pane.id === layout.focusedPaneId && shows(pane))) return layout;
  const existing = panes.find(shows);
  return existing
    ? focusPane(layout, existing.id)
    : assignThread(layout, layout.focusedPaneId, routeRef);
}

export function minimumSplitSize(node: SplitNode): {
  readonly width: number;
  readonly height: number;
} {
  if (node.kind === "pane") return { width: MIN_PANE_WIDTH, height: MIN_PANE_HEIGHT };
  const sizes = node.children.map(minimumSplitSize);
  const widths = sizes.map((size) => size.width);
  const heights = sizes.map((size) => size.height);
  const sum = (values: ReadonlyArray<number>) => values.reduce((total, value) => total + value, 0);
  return node.direction === "row"
    ? { width: sum(widths), height: Math.max(...heights) }
    : { width: Math.max(...widths), height: sum(heights) };
}

export function minimumSizeFraction(node: SplitBranch, index: number, containerPx: number): number {
  const { width, height } = minimumSplitSize(node.children[index]!);
  return (node.direction === "row" ? width : height) / containerPx;
}
