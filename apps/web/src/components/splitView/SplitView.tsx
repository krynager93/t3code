import { threadKey } from "@t3tools/client-runtime/state/entities";
import {
  equalizeSplit,
  minimumSizeFraction,
  resizeAdjacent,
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
      {node.children.map((child, index) => (
        <Fragment key={nodeKey(child)}>
          {index > 0 ? (
            <SplitDivider node={node} path={path} index={index - 1} updateLayout={updateLayout} />
          ) : null}
          <div className="flex min-h-0 min-w-0" style={{ flex: `${node.sizes[index]!} 1 0` }}>
            <SplitNodeView
              node={child}
              path={[...path, index]}
              updateLayout={updateLayout}
              renderPane={renderPane}
            />
          </div>
        </Fragment>
      ))}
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
    const before = event.currentTarget.previousElementSibling;
    const after = event.currentTarget.nextElementSibling;
    const container = event.currentTarget.parentElement;
    if (!(before instanceof HTMLElement) || !(after instanceof HTMLElement) || !container) {
      return null;
    }
    const lengthOf = (element: HTMLElement) => {
      const box = element.getBoundingClientRect();
      return row ? box.width : box.height;
    };
    const containerPx = lengthOf(container);
    const beforePx = lengthOf(before);
    const pairPx = beforePx + lengthOf(after);
    const min = minimumSizeFraction(node, index, containerPx) * containerPx;
    const max = pairPx - minimumSizeFraction(node, index + 1, containerPx) * containerPx;
    // The pair has no room to trade.
    if (max < min) return null;
    const first = node.sizes[index]!;
    const total = first + node.sizes[index + 1]!;
    const showFirst = (size: number) => {
      before.style.flexGrow = `${size}`;
      after.style.flexGrow = `${total - size}`;
    };
    return {
      width: beforePx,
      edge: row ? "right" : "bottom",
      bounds: { min, max },
      resize: (width) => {
        showFirst(total * (width / pairPx));
        return width;
      },
      finish: (width, moved) => {
        if (moved) {
          updateLayout((layout) => resizeAdjacent(layout, path, index, [width, pairPx - width]));
        } else showFirst(first);
      },
      cleanup: (committed) => {
        if (!committed) showFirst(first);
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
