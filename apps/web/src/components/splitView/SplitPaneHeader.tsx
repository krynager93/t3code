import type { SplitDirection } from "@t3tools/client-runtime/state/split-layout";
import { useGT } from "gt-react";
import { Columns2Icon, Maximize2Icon, Minimize2Icon, Rows2Icon, XIcon } from "lucide-react";
import type { ReactNode } from "react";

import { isElectron } from "../../env";
import { cn } from "../../lib/utils";
import { textDirection } from "../../textDirection";
import { COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS } from "../../workspaceTitlebar";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

/** Which edges of the window's content a pane or bar touches. */
export interface WindowEdges {
  readonly top: boolean;
  readonly left: boolean;
  readonly right: boolean;
}

/** A bar at the top of the window stands in for its title bar, beside the native buttons. */
export function splitBarClassName({ top, left, right }: WindowEdges) {
  return cn(
    "flex shrink-0 items-center gap-2 border-b border-border bg-background pl-3 pr-1.5",
    top ? "h-(--workspace-topbar-height)" : "h-9",
    top && right && "wco:pr-(--workspace-native-controls-inset)",
    top && left && COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS,
  );
}

export function SplitPaneHeader({
  number,
  title,
  details,
  status,
  focused,
  zoomed,
  edges,
  onFocus,
  onToggleZoom,
  onSplit,
  onClose,
}: {
  readonly number: number;
  /** Null when the pane already shows its title, or must not. */
  readonly title: string | null;
  readonly details: ReactNode;
  readonly status: ReactNode;
  readonly focused: boolean;
  readonly zoomed: boolean;
  readonly edges: WindowEdges;
  readonly onFocus: () => void;
  /** Null when the pane can't be zoomed. */
  readonly onToggleZoom: (() => void) | null;
  readonly onSplit: (direction: SplitDirection) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const movesWindow = isElectron && edges.top;
  return (
    <div className={cn(splitBarClassName(edges), "@container")}>
      <SplitPaneNumber number={number} focused={focused} />
      {title === null ? null : (
        <button
          type="button"
          className={cn(
            "h-full min-w-0 truncate rounded-sm text-left text-xs font-medium focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            !movesWindow && "flex-1",
          )}
          dir={textDirection(title)}
          onClick={onFocus}
        >
          {title}
        </button>
      )}
      {title === null || movesWindow ? (
        <div className={cn("h-full min-w-4 flex-1", movesWindow && "drag-region")} />
      ) : null}
      {details}
      {status === null ? null : (
        <span className="flex shrink-0 whitespace-nowrap text-xs" data-testid="split-pane-status">
          {status}
        </span>
      )}
      <div className="flex shrink-0 items-center">
        {onToggleZoom === null ? null : (
          <HeaderButton label={zoomed ? gt`Show all panes` : gt`Zoom pane`} onClick={onToggleZoom}>
            {zoomed ? <Minimize2Icon /> : <Maximize2Icon />}
          </HeaderButton>
        )}
        <HeaderButton label={gt`Split right`} onClick={() => onSplit("row")}>
          <Columns2Icon />
        </HeaderButton>
        <HeaderButton label={gt`Split down`} onClick={() => onSplit("column")}>
          <Rows2Icon />
        </HeaderButton>
        <HeaderButton label={gt`Close pane`} onClick={onClose}>
          <XIcon />
        </HeaderButton>
      </div>
    </div>
  );
}

/** The number the "focus pane" shortcuts use. */
export function SplitPaneNumber({
  number,
  focused,
}: {
  readonly number: number;
  readonly focused: boolean;
}) {
  return (
    <span
      aria-hidden
      className={cn(
        "grid size-5 shrink-0 place-items-center rounded-sm text-xs font-medium tabular-nums",
        focused ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground",
      )}
    >
      {number}
    </span>
  );
}

function HeaderButton({
  label,
  onClick,
  children,
}: {
  readonly label: string;
  readonly onClick: () => void;
  readonly children: ReactNode;
}) {
  return (
    <SharedTooltipTrigger
      render={
        <Button variant="ghost" size="icon" aria-label={label} onClick={onClick}>
          {children}
        </Button>
      }
      label={label}
      side="bottom"
    />
  );
}
