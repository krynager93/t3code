import { useAtomValue } from "@effect/atom-react";
import {
  parseScopedThreadKey,
  scopedThreadKey,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { threadSearchRecency } from "@t3tools/client-runtime/state/thread-search";
import { resolveThreadActivityTimestamp } from "@t3tools/client-runtime/state/thread-sort";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { threadRecentUse } from "@t3tools/shared/paletteSearch";
import { T } from "gt-react";
import { useEffect, useId, useRef } from "react";

import { takePickerFocus } from "../../splitViewStore";
import { useProjects } from "../../state/entities";
import { environmentThreadShells } from "../../state/threads";
import { textDirection } from "../../textDirection";
import { recentThreadList } from "../recentThreads/recentThreadVisits.logic";
import { readThreadVisits } from "../recentThreads/recentThreadVisitsStore";
import { RelativeTimeLabel } from "../sidebar/SidebarThreadRow";
import { useSplitThreadStatus } from "./SplitThreadStatus";

const PICKER_LIMIT = 8;

const keyOf = (thread: EnvironmentThreadShell) =>
  scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));

/** An empty pane: the recent threads that no pane shows yet. */
export function SplitPanePicker({
  paneId,
  shownThreads,
  onPick,
}: {
  readonly paneId: string;
  readonly shownThreads: ReadonlyArray<ScopedThreadRef>;
  readonly onPick: (threadRef: ScopedThreadRef) => void;
}) {
  const headingId = useId();
  const sectionRef = useRef<HTMLElement>(null);
  const projects = useProjects();
  const shown = new Set(shownThreads.map(scopedThreadKey));
  const threads = new Map(
    useAtomValue(environmentThreadShells.navigationThreadShellsAtom).flatMap((thread) =>
      shown.has(keyOf(thread)) ? [] : [[keyOf(thread), thread] as const],
    ),
  );
  const { keys } = recentThreadList(readThreadVisits(), new Set(threads.keys()), () =>
    [...threads].map(([key, thread]) => ({
      key,
      recentUse: threadRecentUse(threadSearchRecency(thread)),
    })),
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves DOM focus into the pane a split just added, after the chat it was split from takes focus for itself
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      if (!takePickerFocus(paneId)) return;
      const section = sectionRef.current;
      (section?.querySelector("button") ?? section)?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [paneId]);

  return (
    <section
      ref={sectionRef}
      tabIndex={-1}
      aria-labelledby={headingId}
      className="flex min-h-0 flex-1 flex-col overflow-y-auto scrollbar-gutter-both p-3 outline-hidden"
    >
      <div className="m-auto flex w-full max-w-sm flex-col gap-2">
        <h2 id={headingId} className="px-2 text-sm font-medium">
          <T>Pick a thread for this pane</T>
        </h2>
        {keys.length === 0 ? (
          <p className="px-2 text-xs text-muted-foreground">
            <T>There are no other threads to show.</T>
          </p>
        ) : (
          <ul>
            {keys.slice(0, PICKER_LIMIT).map((key) => {
              const thread = threads.get(key)!;
              return (
                <li key={key}>
                  <PickerRow
                    thread={thread}
                    projectTitle={
                      projects.find(
                        (project) =>
                          project.environmentId === thread.environmentId &&
                          project.id === thread.projectId,
                      )?.title ?? null
                    }
                    onPick={() => onPick(parseScopedThreadKey(key)!)}
                  />
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}

function PickerRow({
  thread,
  projectTitle,
  onPick,
}: {
  readonly thread: EnvironmentThreadShell;
  readonly projectTitle: string | null;
  readonly onPick: () => void;
}) {
  const { label } = useSplitThreadStatus(thread);
  return (
    <button
      type="button"
      className="flex w-full flex-col rounded-md px-2 py-1.5 text-left hover:bg-accent focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      onClick={onPick}
    >
      <span className="flex w-full items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-sm" dir={textDirection(thread.title)}>
          {thread.title}
        </span>
        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
          {label ?? <RelativeTimeLabel timestamp={resolveThreadActivityTimestamp(thread)} />}
        </span>
      </span>
      {projectTitle === null ? null : (
        <span
          className="w-full truncate text-xs text-secondary-label"
          dir={textDirection(projectTitle)}
        >
          {projectTitle}
        </span>
      )}
    </button>
  );
}
