import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { needsUser } from "@t3tools/client-runtime/state/thread-attention";
import { threadWokeAt } from "@t3tools/client-runtime/state/thread-settled";
import { useGT } from "gt-react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { useUiStateStore } from "../../uiStateStore";
import { resolveThreadLastVisitedAt } from "../Sidebar.logic";
import { resolveSidebarThreadStatus, ThreadTopStatusLabel } from "../sidebar/SidebarThreadRow";

/** The status a sidebar row shows for the thread, and whether it waits on the user. */
export function useSplitThreadStatus(thread: EnvironmentThreadShell | null) {
  const gt = useGT();
  const now = `${useNowMinute()}:00.000Z`;
  const localLastVisitedAt = useUiStateStore((state) =>
    thread === null
      ? undefined
      : state.threadLastVisitedAtById[
          scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))
        ],
  );
  if (thread === null) return { needsUser: false, label: null };
  const { status, topStatus } = resolveSidebarThreadStatus(
    thread,
    resolveThreadLastVisitedAt(thread.lastVisitedAt, localLastVisitedAt),
    threadWokeAt(thread, { now }),
    gt,
  );
  return {
    needsUser: needsUser(status),
    label:
      topStatus === null ? null : (
        <ThreadTopStatusLabel topStatus={topStatus} status={status} thread={thread} />
      ),
  };
}
