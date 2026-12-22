import type { EnvironmentId, ScopedThreadRef, ThreadId } from "@t3tools/contracts";

import { threadKey } from "./entities.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import { resolveThreadActivityTimestamp, toSortableTimestamp } from "./threadSort.ts";
import {
  resolveThreadListRowStatus,
  type ThreadListRowStatusInput,
  type ThreadListStatus,
} from "./threadStatus.ts";

export type AttentionThread<T> = {
  readonly thread: T;
  readonly status: ThreadListStatus;
  readonly needsUser: boolean;
};

export function needsUser(status: ThreadListStatus): boolean {
  return status === "approval" || status === "input" || status === "action" || status === "request";
}

export function resolveAttentionThreads<
  T extends ThreadListRowStatusInput &
    Pick<EnvironmentThreadShell, "latestUserMessageAt" | "latestRun" | "updatedAt"> & {
      readonly environmentId: EnvironmentId;
      readonly id: ThreadId;
    },
>(
  threads: ReadonlyArray<T>,
  input: { readonly current: ScopedThreadRef | null; readonly limit: number },
): ReadonlyArray<AttentionThread<T>> {
  const currentKey = input.current === null ? null : threadKey(input.current);
  const candidates: Array<AttentionThread<T> & { readonly activityMs: number }> = [];
  for (const thread of threads) {
    const status = resolveThreadListRowStatus(thread);
    const waitsOnUser = needsUser(status);
    if (!waitsOnUser && status !== "working" && status !== "preparing") continue;
    if (threadKey({ environmentId: thread.environmentId, threadId: thread.id }) === currentKey) {
      continue;
    }
    candidates.push({
      thread,
      status,
      needsUser: waitsOnUser,
      activityMs:
        toSortableTimestamp(resolveThreadActivityTimestamp(thread) ?? undefined) ??
        Number.NEGATIVE_INFINITY,
    });
  }
  candidates.sort(
    (left, right) =>
      Number(right.needsUser) - Number(left.needsUser) || right.activityMs - left.activityMs,
  );
  return candidates
    .slice(0, input.limit)
    .map(({ thread, status, needsUser }) => ({ thread, status, needsUser }));
}
