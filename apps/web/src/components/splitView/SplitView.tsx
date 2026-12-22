import { threadKey } from "@t3tools/client-runtime/state/entities";
import {
  assignThread,
  equalizeSplit,
  minimumSizeFraction,
  minimumSplitSize,
  panesOf,
  resizeSplit,
  splitPanes,
  type SplitBranch,
  type SplitLayout,
  type SplitNode,
  type SplitPane,
} from "@t3tools/client-runtime/state/split-layout";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";

import { useComposerHandleContext } from "../../composerHandleContext";
import { useResizeDrag } from "../../hooks/useResizeDrag";
import { isInSideChatPane } from "../../lib/sideChatPane";
import { observeResize } from "../../lib/observeResize";
import { cn } from "../../lib/utils";
import { updateSplitLayout, useSplitLayout } from "../../splitViewStore";
import { buildThreadRouteParams } from "../../threadRoutes";
import { SplitChipStrip } from "./SplitChipStrip";
import { closePaneAndFollow, splitPaneOrExplain } from "./splitPaneActions";
import type { WindowEdges } from "./SplitPaneHeader";
import { SplitThreadPane } from "./SplitThreadPane";
import { useSplitViewCommands } from "./useSplitViewCommands";

type UpdateLayout = (update: (layout: SplitLayout) => SplitLayout) => void;

/**
 * The window's panes, or `focusedView` alone while no split is open. The route's thread is the
 * focused pane and draws `focusedView`, null while that thread loads.
 */
export function SplitView({
  routeRef,
  known,
  focusedView,
  focusedTitle,
}: {
  readonly routeRef: ScopedThreadRef | null;
  /** Whether the route's thread is known to exist. */
  readonly known: boolean;
  /** The title of the route's thread, when it may be shown and `focusedView` does not show it. */
  readonly focusedTitle: string | null;
  readonly focusedView: ReactNode;
}) {
  const layout = useSplitLayout(routeRef, known);
  useSplitViewCommands(routeRef);
  return routeRef === null || layout === null ? (
    focusedView
  ) : (
    <SplitPanes
      routeRef={routeRef}
      layout={layout}
      focusedView={focusedView}
      focusedTitle={focusedTitle}
    />
  );
}

function SplitPanes({
  routeRef,
  layout,
  focusedView,
  focusedTitle,
}: {
  readonly focusedTitle: string | null;
  readonly routeRef: ScopedThreadRef;
  readonly layout: SplitLayout;
  readonly focusedView: ReactNode;
}) {
  const gt = useGT();
  const router = useRouter();
  const navigate = useNavigate();
  const composerRef = useComposerHandleContext();
  const routeKey = threadKey(routeRef);
  const composerEntryKey = useRef<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const tooSmall = useTooSmallFor(layout.root, rootRef);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves DOM focus into the full composer that replaced the embedded one the user entered
  useEffect(() => {
    const entered = composerEntryKey.current === routeKey;
    composerEntryKey.current = null;
    if (!entered) return;
    // The new chat restores its own last focus first, which can be a terminal.
    const frame = requestAnimationFrame(() => {
      const active = document.activeElement;
      if (active?.closest('[data-workspace-area="composer"]') && !isInSideChatPane(active)) return;
      composerRef?.current?.focusAtEnd();
    });
    return () => cancelAnimationFrame(frame);
  }, [composerRef, routeKey]);

  const focusThread = (threadRef: ScopedThreadRef, enterComposer = false) => {
    composerEntryKey.current = enterComposer ? threadKey(threadRef) : null;
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(threadRef),
    });
  };

  const closePane = (paneId: string) => closePaneAndFollow({ routeRef, router, paneId });
  const panes = splitPanes(layout).map((pane, index) => ({ pane, number: index + 1 }));
  const shownThreads = panes.flatMap(({ pane }) => pane.threadRef ?? []);
  const numberOf = (pane: SplitPane) =>
    panes.find((entry) => entry.pane.id === pane.id)?.number ?? 0;
  return (
    <div ref={rootRef} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      {tooSmall ? (
        <SplitChipStrip
          panes={panes.filter(({ pane }) => pane.id !== layout.focusedPaneId)}
          onFocusThread={focusThread}
          onClosePane={closePane}
        />
      ) : null}
      {/* Nothing mounts before the first measurement, which comes before the first paint. */}
      {tooSmall === null ? null : (
        <div className="flex min-h-0 min-w-0 flex-1">
          <SplitNodeView
            node={layout.root}
            path={[]}
            edges={{ top: !tooSmall, left: true, right: true }}
            onlyPaneId={tooSmall ? layout.focusedPaneId : null}
            updateLayout={(update) => updateSplitLayout(routeRef, update)}
            renderPane={(pane, edges) => (
              <SplitThreadPane
                pane={pane}
                number={numberOf(pane)}
                edges={edges}
                focused={pane.id === layout.focusedPaneId}
                focusedView={focusedView}
                focusedTitle={focusedTitle}
                shownThreads={shownThreads}
                onFocusThread={focusThread}
                onPickThread={(threadRef) => {
                  updateSplitLayout(routeRef, (current) =>
                    assignThread(current, pane.id, threadRef),
                  );
                  focusThread(threadRef);
                }}
                onSplit={(direction) =>
                  splitPaneOrExplain({ routeRef, direction, gt, paneId: pane.id })
                }
                onClose={() => closePane(pane.id)}
              />
            )}
          />
        </div>
      )}
    </div>
  );
}

/** Whether the element is smaller than `root` needs; null until it is measured. */
function useTooSmallFor(root: SplitNode, elementRef: RefObject<HTMLElement | null>) {
  const [tooSmall, setTooSmall] = useState<boolean | null>(null);
  const { width, height } = minimumSplitSize(root);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- observes the panes' box with ResizeObserver, and measures it again when the layout needs another size
  useLayoutEffect(() => {
    if (elementRef.current === null) return;
    return observeResize(elementRef.current, ([entry]) => {
      if (!entry) return;
      setTooSmall(entry.contentRect.width < width || entry.contentRect.height < height);
    });
  }, [elementRef, width, height]);
  return tooSmall;
}

interface SplitNodeViewProps<Node extends SplitNode> {
  readonly node: Node;
  readonly path: ReadonlyArray<number>;
  readonly edges: WindowEdges;
  /** Draws this pane alone, in its usual place in the tree so that it stays mounted. */
  readonly onlyPaneId: string | null;
  readonly updateLayout: UpdateLayout;
  readonly renderPane: (pane: SplitPane, edges: WindowEdges) => ReactNode;
}

function SplitNodeView({ node, ...props }: SplitNodeViewProps<SplitNode>) {
  return node.kind === "pane" ? (
    props.renderPane(node, props.edges)
  ) : (
    <SplitBranchView node={node} {...props} />
  );
}

const nodeKey = (node: SplitNode): string =>
  node.kind === "pane" ? node.id : `split:${nodeKey(node.children[0]!)}`;

function SplitBranchView({
  node,
  path,
  edges,
  onlyPaneId,
  updateLayout,
  renderPane,
}: SplitNodeViewProps<SplitBranch>) {
  const row = node.direction === "row";
  return (
    <div className={cn("flex min-h-0 min-w-0 flex-1", row ? "flex-row" : "flex-col")}>
      {node.children.map((child, index) => {
        const alone = onlyPaneId !== null;
        if (alone && !panesOf(child).some((pane) => pane.id === onlyPaneId)) return null;
        const minimum = alone ? { width: 0, height: 0 } : minimumSplitSize(child);
        const first = alone || index === 0;
        const last = alone || index === node.children.length - 1;
        return (
          <Fragment key={nodeKey(child)}>
            {first ? null : (
              <SplitDivider node={node} path={path} index={index - 1} updateLayout={updateLayout} />
            )}
            <div
              className="flex"
              style={{
                flex: `${alone ? 1 : node.sizes[index]!} 1 0`,
                minWidth: minimum.width,
                minHeight: minimum.height,
              }}
            >
              <SplitNodeView
                node={child}
                path={[...path, index]}
                edges={
                  row
                    ? { ...edges, left: edges.left && first, right: edges.right && last }
                    : { ...edges, top: edges.top && first }
                }
                onlyPaneId={onlyPaneId}
                updateLayout={updateLayout}
                renderPane={renderPane}
              />
            </div>
          </Fragment>
        );
      })}
    </div>
  );
}

/** Resizes the cells on either side of it, `index` and `index + 1`. */
function SplitDivider({
  node,
  path,
  index,
  updateLayout,
}: {
  readonly node: SplitBranch;
  readonly path: ReadonlyArray<number>;
  readonly index: number;
  readonly updateLayout: UpdateLayout;
}) {
  const gt = useGT();
  const row = node.direction === "row";
  const drag = useResizeDrag<HTMLButtonElement>((event) => {
    const container = event.currentTarget.parentElement;
    if (!container) return null;
    const lengthOf = (element: Element) => {
      const box = element.getBoundingClientRect();
      return row ? box.width : box.height;
    };
    // Cells and dividers alternate.
    const cells = [...container.children].filter(
      (element, at): element is HTMLElement => at % 2 === 0 && element instanceof HTMLElement,
    );
    // A cell held at its minimum is larger than its fraction, so the drag works in measured pixels.
    const measured = cells.map(lengthOf);
    const containerPx = lengthOf(container);
    const beforePx = measured[index]!;
    const pairPx = beforePx + measured[index + 1]!;
    const min = minimumSizeFraction(node, index, containerPx) * containerPx;
    const max = pairPx - minimumSizeFraction(node, index + 1, containerPx) * containerPx;
    // The pair has no room to trade.
    if (max < min) return null;
    const show = (sizes: ReadonlyArray<number>) =>
      cells.forEach((cell, at) => {
        cell.style.flexGrow = `${sizes[at]!}`;
      });
    const sizesAt = (width: number) =>
      measured.map((size, at) => (at === index ? width : at === index + 1 ? pairPx - width : size));
    return {
      width: beforePx,
      edge: row ? "right" : "bottom",
      bounds: { min, max },
      resize: (width) => {
        show(sizesAt(width));
        return width;
      },
      // Runs before `finish`. React writes only the styles whose value changes, so they go back first.
      cleanup: () => show(node.sizes),
      finish: (width, moved) => {
        if (moved) updateLayout((layout) => resizeSplit(layout, path, sizesAt(width)));
      },
    };
  });
  return (
    <button
      type="button"
      role="separator"
      tabIndex={-1}
      aria-label={gt`Resize panes`}
      aria-orientation={row ? "vertical" : "horizontal"}
      className={cn(
        "group relative z-10 [-webkit-app-region:no-drag] flex shrink-0 touch-none select-none justify-center",
        row ? "-mx-1 w-2 cursor-col-resize" : "-my-1 h-2 cursor-row-resize flex-col",
      )}
      {...drag}
      onDoubleClick={() => updateLayout((layout) => equalizeSplit(layout, path))}
    >
      <span
        aria-hidden
        className={cn(
          "pointer-events-none bg-border group-hover:bg-primary/60 group-active:bg-primary/60",
          row ? "h-full w-px" : "h-px w-full",
        )}
      />
    </button>
  );
}
