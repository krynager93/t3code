import { useAtomValue } from "@effect/atom-react";
import {
  parseScopedThreadKey,
  scopedThreadKey,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  threadSearchRecency,
  threadTitleMatchesQuery,
} from "@t3tools/client-runtime/state/thread-search";
import { resolveThreadActivityTimestamp } from "@t3tools/client-runtime/state/thread-sort";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { threadRecentUse } from "@t3tools/shared/paletteSearch";
import { T, useGT } from "gt-react";
import { SquarePenIcon } from "lucide-react";
import { useId, useState } from "react";

import { openCommandPalette } from "../../commandPaletteBus";
import { useHandleNewThread } from "../../hooks/useHandleNewThread";
import { startNewThreadFromContext } from "../../lib/chatThreadActions";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { useProjects } from "../../state/entities";
import { environmentThreadShells } from "../../state/threads";
import { textDirection } from "../../textDirection";
import { recentThreadList } from "../recentThreads/recentThreadVisits.logic";
import { readThreadVisits } from "../recentThreads/recentThreadVisitsStore";
import { RelativeTimeLabel } from "../sidebar/SidebarThreadRow";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { splitPickerArea } from "./splitPaneActions";
import { useSplitThreadStatus } from "./SplitThreadStatus";

const PICKER_LIMIT = 8;

const keyOf = (thread: EnvironmentThreadShell) =>
  scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));

/** An empty pane: the recent threads that no pane shows yet, a search for others, or a new one. */
export function SplitPanePicker({
  paneId,
  shownThreads,
  onPick,
  onNewThreadShown,
}: {
  readonly paneId: string;
  readonly shownThreads: ReadonlyArray<ScopedThreadRef>;
  readonly onPick: (threadRef: ScopedThreadRef) => void;
  readonly onNewThreadShown: () => void;
}) {
  const gt = useGT();
  const headingId = useId();
  const [query, setQuery] = useState("");
  const { activeDraftThread, activeThread, defaultProjectRef, handleNewThread } =
    useHandleNewThread();
  const projects = useProjects();
  const shown = new Set(shownThreads.map(scopedThreadKey));
  const threads = new Map(
    useAtomValue(environmentThreadShells.navigationThreadShellsAtom).flatMap((thread) =>
      shown.has(keyOf(thread)) ? [] : [[keyOf(thread), thread] as const],
    ),
  );
  const byRecentUse = () =>
    [...threads].map(([key, thread]) => ({
      key,
      recentUse: threadRecentUse(threadSearchRecency(thread)),
    }));
  const keys =
    query.trim() === ""
      ? recentThreadList(readThreadVisits(), new Set(threads.keys()), byRecentUse).keys
      : byRecentUse()
          .filter(({ key }) => threadTitleMatchesQuery(threads.get(key)!.title, query))
          .sort((a, b) => b.recentUse - a.recentUse)
          .map(({ key }) => key);
  const startNewThread = async () => {
    const started = await startNewThreadFromContext({
      activeDraftThread,
      activeThread: activeThread ?? undefined,
      defaultProjectRef,
      handleNewThread,
    });
    if (started) onNewThreadShown();
    else openCommandPalette({ open: "new-thread-in" });
  };

  return (
    <section
      {...workspaceAreaProps(splitPickerArea(paneId), 2)}
      aria-labelledby={headingId}
      className="flex min-h-0 flex-1 flex-col overflow-y-auto scrollbar-gutter-both p-3 outline-hidden"
    >
      <div className="m-auto flex w-full max-w-sm flex-col gap-2">
        <h2 id={headingId} className="px-2 text-sm font-medium">
          <T>Pick a thread for this pane</T>
        </h2>
        {threads.size > PICKER_LIMIT ? (
          <Input
            type="search"
            size="sm"
            value={query}
            aria-label={gt`Search threads`}
            placeholder={gt`Search threads`}
            onChange={(event) => setQuery(event.currentTarget.value)}
          />
        ) : null}
        {keys.length === 0 ? (
          <p className="px-2 text-xs text-muted-foreground">
            {threads.size === 0 ? (
              <T>There are no other threads to show.</T>
            ) : (
              <T>No matching threads.</T>
            )}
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
        <div className="px-2">
          <Button variant="outline" size="sm" onClick={() => void startNewThread()}>
            <SquarePenIcon />
            {gt`New thread`}
          </Button>
        </div>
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
