import type {
  EnvironmentId,
  ScopedThreadRef,
  SidebarProjectGroupingMode,
  ThreadId,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { deadlineStore } from "../clock.ts";
import { parseThreadKey, threadKey } from "./entities.ts";
import { buildHomeProjectScopes, resolveHomeProjectFilterScope } from "./homeProjectScopes.ts";
import type { EnvironmentProject, EnvironmentThreadShell } from "./models.ts";
import { filterVisibleThreadListThreads, nextSnoozeWakeAfter } from "./threadList.ts";
import { effectiveSnoozed, hasUnseenRunFailure } from "./threadSettled.ts";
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
    Pick<
      EnvironmentThreadShell,
      "latestUserMessageAt" | "latestRun" | "settledOverride" | "updatedAt"
    > & {
      readonly environmentId: EnvironmentId;
      readonly id: ThreadId;
    },
>(
  threads: ReadonlyArray<T>,
  input: { readonly current: ScopedThreadRef | null; readonly limit: number },
): ReadonlyArray<AttentionThread<T>> {
  const currentKey = input.current === null ? null : threadKey(input.current);
  const candidates: Array<
    AttentionThread<T> & { readonly rank: number; readonly activityMs: number }
  > = [];
  for (const thread of threads) {
    const status = resolveThreadListRowStatus(thread);
    const waitsOnUser = needsUser(status);
    // Opening or settling the thread clears it, so a failure that nothing dates stays out.
    const stopped =
      (status === "failed" || status === "limited") &&
      thread.settledOverride !== "settled" &&
      hasUnseenRunFailure(thread);
    if (!waitsOnUser && !stopped && status !== "working" && status !== "preparing") continue;
    if (threadKey({ environmentId: thread.environmentId, threadId: thread.id }) === currentKey) {
      continue;
    }
    candidates.push({
      thread,
      status,
      needsUser: waitsOnUser,
      rank: waitsOnUser ? 0 : stopped ? 1 : 2,
      activityMs:
        toSortableTimestamp(resolveThreadActivityTimestamp(thread) ?? undefined) ??
        Number.NEGATIVE_INFINITY,
    });
  }
  candidates.sort((left, right) => left.rank - right.rank || right.activityMs - left.activityMs);
  return candidates
    .slice(0, input.limit)
    .map(({ thread, status, needsUser }) => ({ thread, status, needsUser }));
}

/** The thread list's saved filters, as stored: either choice may no longer exist. */
export interface AttentionListFilters {
  readonly environmentId: EnvironmentId | null;
  readonly projectKey: string | null;
  readonly projectGroupingMode: SidebarProjectGroupingMode;
}

/** Compares only what a chip shows, so a thread's streaming ticks update nothing. */
function sameAttentionThreads(
  left: ReadonlyArray<AttentionThread<EnvironmentThreadShell>>,
  right: ReadonlyArray<AttentionThread<EnvironmentThreadShell>>,
): boolean {
  return (
    left.length === right.length &&
    left.every((entry, index) => {
      const other = right[index]!;
      return (
        entry.status === other.status &&
        entry.thread.id === other.thread.id &&
        entry.thread.environmentId === other.thread.environmentId &&
        entry.thread.title === other.thread.title &&
        (entry.thread.goal?.status === "active") === (other.thread.goal?.status === "active")
      );
    })
  );
}

/**
 * The mobile chip strip's threads beside `current`: those the thread list shows under its saved
 * filters, without snoozed ones, which the list keeps folded away until they wake.
 */
export function createAttentionThreadsAtom(input: {
  readonly threadsAtom: Atom.Atom<ReadonlyArray<EnvironmentThreadShell>>;
  readonly filtersAtom: Atom.Atom<AttentionListFilters>;
  readonly environmentsAtom: Atom.Atom<
    ReadonlyArray<{ readonly environmentId: EnvironmentId; readonly isEnabled: boolean }>
  >;
  readonly projectsAtom: Atom.Atom<ReadonlyArray<EnvironmentProject>>;
  readonly limit: number;
}) {
  const listedThreadsAtom = Atom.make((get) => {
    const threads = get(input.threadsAtom);
    const filters = get(input.filtersAtom);
    const environmentId =
      filters.environmentId !== null &&
      get(input.environmentsAtom).some(
        (environment) =>
          environment.isEnabled && environment.environmentId === filters.environmentId,
      )
        ? filters.environmentId
        : null;
    let scopedProjectKeys: ReadonlySet<string> | null = null;
    if (filters.projectKey !== null) {
      const { projectGroupingMode } = filters;
      const projects = get(input.projectsAtom);
      const scope = resolveHomeProjectFilterScope(
        buildHomeProjectScopes({ projects, environmentId, projectGroupingMode }),
        projects,
        { selectedProjectKey: filters.projectKey, projectGroupingMode },
      );
      if (scope !== null) {
        scopedProjectKeys = new Set(
          scope.projectRefs.map((ref) => `${ref.environmentId}:${ref.projectId}`),
        );
      }
    }
    // oxlint-disable-next-line effecttsgo/global-date -- A render clock for an atom, outside an Effect runtime.
    const now = new Date();
    const wakeAtMs = nextSnoozeWakeAfter(threads, now.getTime());
    if (wakeAtMs !== null) {
      get.addFinalizer(deadlineStore(wakeAtMs).subscribe(() => get.refreshSelf()));
    }
    return filterVisibleThreadListThreads(threads, { environmentId, scopedProjectKeys }).filter(
      (thread) => !effectiveSnoozed(thread, { now: now.toISOString() }),
    );
  }).pipe(Atom.withLabel("attention-listed-threads"));

  const attentionThreadsAtom = Atom.family((currentKey: string) =>
    Atom.make((get) =>
      resolveAttentionThreads(get(listedThreadsAtom), {
        current: parseThreadKey(currentKey),
        limit: input.limit,
      }),
    ).pipe(
      Atom.withEquality(sameAttentionThreads),
      Atom.withLabel(`attention-threads:${currentKey}`),
    ),
  );
  return (current: ScopedThreadRef) => attentionThreadsAtom(threadKey(current));
}
