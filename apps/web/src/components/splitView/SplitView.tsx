import { threadKey } from "@t3tools/client-runtime/state/entities";
import {
  equalizeSplit,
  minimumSizeFraction,
  minimumSplitSize,
  resizeSplit,
  type SplitBranch,
  type SplitLayout,
  type SplitNode,
  type SplitPane,
} from "@t3tools/client-runtime/state/split-layout";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { Fragment, useEffect, useRef, type ReactNode } from "react";

import { useComposerHandleContext } from "../../composerHandleContext";
import { useResizeDrag } from "../../hooks/useResizeDrag";
import { isInSideChatPane } from "../../lib/sideChatPane";
import { cn } from "../../lib/utils";
import { useSplitLayout } from "../../splitViewStore";
import { buildThreadRouteParams } from "../../threadRoutes";
import { SplitThreadPane } from "./SplitThreadPane";

type UpdateLayout = (update: (layout: SplitLayout) => SplitLayout | null) => void;

/** The window's panes. The route's thread is the focused one and draws `focusedView`. */
export function SplitView({
  routeRef,
  focusedView,
}: {
  readonly routeRef: ScopedThreadRef;
  readonly focusedView: ReactNode;
}) {
  const navigate = useNavigate();
  const composerRef = useComposerHandleContext();
  const [layout, updateLayout] = useSplitLayout(routeRef);
  const routeKey = threadKey(routeRef);
  const composerEntryKey = useRef<string | null>(null);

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

  return (
    <SplitNodeView
      node={layout.root}
      path={[]}
      updateLayout={updateLayout}
      renderPane={(pane) => (
        <SplitThreadPane
          pane={pane}
          focusedView={pane.id === layout.focusedPaneId ? focusedView : null}
          onFocusThread={focusThread}
        />
      )}
    />
  );
}

interface SplitNodeViewProps<Node extends SplitNode> {
  readonly node: Node;
  readonly path: ReadonlyArray<number>;
  readonly updateLayout: UpdateLayout;
  readonly renderPane: (pane: SplitPane) => ReactNode;
}

function SplitNodeView({ node, ...props }: SplitNodeViewProps<SplitNode>) {
  return node.kind === "pane" ? props.renderPane(node) : <SplitBranchView node={node} {...props} />;
}

const nodeKey = (node: SplitNode): string =>
  node.kind === "pane" ? node.id : `split:${nodeKey(node.children[0]!)}`;

function SplitBranchView({
  node,
  path,
  updateLayout,
  renderPane,
}: SplitNodeViewProps<SplitBranch>) {
  return (
    <div
      className={cn(
        "flex min-h-0 min-w-0 flex-1",
        node.direction === "row" ? "flex-row" : "flex-col",
      )}
    >
      {node.children.map((child, index) => {
        const minimum = minimumSplitSize(child);
        return (
          <Fragment key={nodeKey(child)}>
            {index > 0 ? (
              <SplitDivider node={node} path={path} index={index - 1} updateLayout={updateLayout} />
            ) : null}
            <div
              className="flex"
              style={{
                flex: `${node.sizes[index]!} 1 0`,
                minWidth: minimum.width,
                minHeight: minimum.height,
              }}
            >
              <SplitNodeView
                node={child}
                path={[...path, index]}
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
        "group relative z-10 flex shrink-0 touch-none select-none justify-center",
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
