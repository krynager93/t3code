import type { SplitPane } from "@t3tools/client-runtime/state/split-layout";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { XIcon } from "lucide-react";

import { isElectron } from "../../env";
import { cn } from "../../lib/utils";
import { textDirection } from "../../textDirection";
import { Button } from "../ui/button";
import { splitBarClassName, SplitPaneNumber } from "./SplitPaneHeader";
import { usePaneThread } from "./usePaneThread";
import { useSplitThreadStatus } from "./SplitThreadStatus";

export interface NumberedPane {
  readonly pane: SplitPane;
  readonly number: number;
}

/** Stands in for the panes left out while the focused one is drawn alone. */
export function SplitChipStrip({
  panes,
  onFocusThread,
  onClosePane,
}: {
  readonly panes: ReadonlyArray<NumberedPane>;
  readonly onClosePane: (paneId: string) => void;
  readonly onFocusThread: (threadRef: ScopedThreadRef) => void;
}) {
  const gt = useGT();
  return (
    <nav
      aria-label={gt`Other panes`}
      className={cn(splitBarClassName({ top: true, left: true, right: true }), "overflow-x-auto")}
    >
      {panes.map(({ pane, number }) => (
        <SplitChip
          key={pane.id}
          pane={pane}
          number={number}
          onFocusThread={onFocusThread}
          onClose={() => onClosePane(pane.id)}
        />
      ))}
      {isElectron ? <div className="drag-region h-full min-w-4 flex-1" /> : null}
    </nav>
  );
}

function SplitChip({
  pane: { threadRef },
  number,
  onFocusThread,
  onClose,
}: NumberedPane & {
  readonly onFocusThread: (threadRef: ScopedThreadRef) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const { thread, gone } = usePaneThread(threadRef);
  const status = useSplitThreadStatus(thread);
  const title =
    thread?.title ??
    (threadRef === null
      ? gt`Empty pane`
      : gone
        ? gt`This thread is no longer there.`
        : gt`Loading the thread…`);
  const contentClassName = "flex h-full min-w-0 flex-1 items-center gap-1.5 rounded-md pl-1.5";
  const content = (
    <>
      <SplitPaneNumber number={number} focused={false} />
      <span className="min-w-0 truncate" dir={textDirection(title)}>
        {title}
      </span>
      {status.label === null ? null : <span className="flex shrink-0">{status.label}</span>}
    </>
  );
  return (
    <span
      className={cn(
        "flex h-8 min-w-28 max-w-60 items-center gap-1 rounded-md pr-1 text-xs",
        status.needsUser ? "ring-2 ring-inset ring-warning" : "ring-1 ring-inset ring-border",
      )}
    >
      {threadRef === null || gone ? (
        <span className={cn(contentClassName, "text-muted-foreground")}>{content}</span>
      ) : (
        <button
          type="button"
          className={cn(
            contentClassName,
            "hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-ring",
          )}
          onClick={() => onFocusThread(threadRef)}
        >
          {content}
        </button>
      )}
      <Button variant="ghost" size="icon-xs" aria-label={gt`Close pane`} onClick={onClose}>
        <XIcon />
      </Button>
    </span>
  );
}
