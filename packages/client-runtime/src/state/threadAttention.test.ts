import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { Atom, AtomRegistry } from "effect/reactivity";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import type { EnvironmentProject, EnvironmentThreadShell } from "./models.ts";
import {
  createAttentionThreadsAtom,
  needsUser,
  resolveAttentionThreads,
  type AttentionListFilters,
} from "./threadAttention.ts";

const environmentId = EnvironmentId.make("env-a");

function shell(
  id: string,
  updatedAt: string,
  overrides: Partial<EnvironmentThreadShell> = {},
): EnvironmentThreadShell {
  const thread: Partial<EnvironmentThreadShell> = {
    id: ThreadId.make(id),
    environmentId,
    updatedAt,
    latestUserMessageAt: null,
    latestRun: null,
    runtime: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    ...overrides,
  };
  return thread as EnvironmentThreadShell;
}

const approval = { hasPendingApprovals: true };
const working = { remoteWorking: true };
const stopped = (lastErrorClass?: string) =>
  ({
    runtime: { status: "failed", lastErrorClass },
    latestRun: { status: "failed", completedAt: "2026-04-10T12:00:00.000Z" },
  }) as unknown as Partial<EnvironmentThreadShell>;

const ids = (result: ReturnType<typeof resolveAttentionThreads<EnvironmentThreadShell>>) =>
  result.map((entry) => entry.thread.id);

describe("needsUser", () => {
  it("is true only for statuses waiting on the user", () => {
    expect(needsUser("approval")).toBe(true);
    expect(needsUser("input")).toBe(true);
    expect(needsUser("action")).toBe(true);
    expect(needsUser("request")).toBe(true);
    expect(needsUser("working")).toBe(false);
  });
});

describe("resolveAttentionThreads", () => {
  it("puts needs-user threads before working ones, each newest first", () => {
    const result = resolveAttentionThreads(
      [
        shell("working-new", "2026-04-10T12:00:00.000Z", working),
        shell("approval-old", "2026-04-10T08:00:00.000Z", approval),
        shell("preparing-old", "2026-04-10T09:00:00.000Z", {
          runtime: { status: "preparing" } as EnvironmentThreadShell["runtime"],
        }),
        // Later than 08:30Z only as text.
        shell("approval-offset", "2026-04-10T09:30:00.000+02:00", approval),
        shell("approval-new", "2026-04-10T08:30:00.000Z", approval),
        shell("failed", "2026-04-10T07:00:00.000Z", stopped()),
        shell("limited", "2026-04-10T06:00:00.000Z", stopped("usage_limit")),
      ],
      { current: null, limit: 10 },
    );

    expect(ids(result)).toEqual([
      "approval-new",
      "approval-old",
      "approval-offset",
      "failed",
      "limited",
      "working-new",
      "preparing-old",
    ]);
    expect(result[0]).toMatchObject({ status: "approval", needsUser: true });
    expect(result[3]).toMatchObject({ status: "failed", needsUser: false });
    expect(result[4]).toMatchObject({ status: "limited", needsUser: false });
    expect(result[5]).toMatchObject({ status: "working", needsUser: false });
  });

  it.each([
    { cleared: "opened", patch: { lastVisitedAt: "2026-04-10T13:00:00.000Z" } },
    { cleared: "settled", patch: { settledOverride: "settled" as const } },
    { cleared: "undated", patch: { latestRun: null } },
  ])("leaves out a stopped thread that was $cleared", ({ patch }) => {
    const threads = [undefined, "usage_limit"].map((errorClass, index) =>
      shell(`stopped-${index}`, "2026-04-10T12:00:00.000Z", { ...stopped(errorClass), ...patch }),
    );
    expect(resolveAttentionThreads(threads, { current: null, limit: 10 })).toEqual([]);
  });

  it("excludes only the current thread in its own environment", () => {
    const otherEnvironmentId = EnvironmentId.make("env-b");
    const result = resolveAttentionThreads(
      [
        shell("same", "2026-04-10T12:00:00.000Z", approval),
        shell("same", "2026-04-10T11:00:00.000Z", {
          ...approval,
          environmentId: otherEnvironmentId,
        }),
      ],
      { current: { environmentId, threadId: ThreadId.make("same") }, limit: 10 },
    );

    expect(result.map((entry) => entry.thread.environmentId)).toEqual([otherEnvironmentId]);
  });

  it("excludes ready, waiting and offline threads", () => {
    const result = resolveAttentionThreads(
      [
        shell("ready", "2026-04-10T12:00:00.000Z"),
        shell("waiting", "2026-04-10T12:00:00.000Z", {
          runtime: { status: "idle" } as EnvironmentThreadShell["runtime"],
        }),
        shell("offline", "2026-04-10T12:00:00.000Z", {
          ...working,
          connectionPhase: "offline",
          runtime: { status: "running" } as EnvironmentThreadShell["runtime"],
        }),
      ],
      { current: null, limit: 10 },
    );

    expect(result).toEqual([]);
  });

  it("returns at most limit threads, keeping the highest ranked", () => {
    const result = resolveAttentionThreads(
      [
        shell("working", "2026-04-10T12:00:00.000Z", working),
        shell("approval-old", "2026-04-10T08:00:00.000Z", approval),
        shell("approval-new", "2026-04-10T09:00:00.000Z", approval),
      ],
      { current: null, limit: 2 },
    );

    expect(ids(result)).toEqual(["approval-new", "approval-old"]);
  });
});

describe("createAttentionThreadsAtom", () => {
  const otherEnvironmentId = EnvironmentId.make("env-b");
  const projectId = ProjectId.make("project-a");
  const listed = {
    archivedAt: null,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: null },
    projectId,
    title: "Title",
    snoozedUntil: null,
  } as unknown as Partial<EnvironmentThreadShell>;
  const current = { environmentId, threadId: ThreadId.make("current") };
  const project = (id: ProjectId) =>
    ({
      id,
      environmentId,
      title: id,
      workspaceRoot: `/${id}`,
      createdAt: "2026-04-10T08:00:00.000Z",
      updatedAt: "2026-04-10T08:00:00.000Z",
      defaultModelSelection: null,
      scripts: [],
    }) satisfies EnvironmentProject;

  function setup(threads: ReadonlyArray<EnvironmentThreadShell>) {
    const registry = AtomRegistry.make();
    const threadsAtom = Atom.make(threads);
    const filtersAtom = Atom.make<AttentionListFilters>({
      environmentId: null,
      projectKey: null,
      projectGroupingMode: "separate",
    });
    const atom = createAttentionThreadsAtom({
      threadsAtom,
      filtersAtom,
      environmentsAtom: Atom.make([
        { environmentId, isEnabled: true },
        { environmentId: otherEnvironmentId, isEnabled: false },
      ]),
      projectsAtom: Atom.make([project(projectId), project(ProjectId.make("project-b"))]),
      limit: 6,
    })(current);
    const updates: Array<ReadonlyArray<string>> = [];
    registry.subscribe(atom, (value) => updates.push(value.map(({ thread }) => thread.id)));
    return {
      registry,
      threadsAtom,
      filtersAtom,
      updates,
      shown: () => registry.get(atom).map(({ thread }) => thread.id),
    };
  }

  afterEach(() => vi.useRealTimers());

  it("updates only when what a chip shows changes", () => {
    const streaming = shell("a", "2026-04-10T12:00:00.000Z", { ...listed, ...working });
    const { registry, threadsAtom, updates } = setup([streaming]);

    registry.set(threadsAtom, [{ ...streaming, updatedAt: "2026-04-10T12:00:01.000Z" }]);
    expect(updates).toEqual([]);

    registry.set(threadsAtom, [{ ...streaming, title: "Renamed" }]);
    registry.set(threadsAtom, [{ ...streaming, title: "Renamed", hasPendingApprovals: true }]);
    registry.set(threadsAtom, []);
    expect(updates).toEqual([["a"], ["a"], []]);
  });

  it("updates when a goal starts or stops, which changes a working thread's label", () => {
    const thread = shell("a", "2026-04-10T12:00:00.000Z", { ...listed, ...working });
    const { registry, threadsAtom, updates } = setup([thread]);
    const goal = { objective: "Ship it", status: "active" } as const;

    registry.set(threadsAtom, [{ ...thread, goal }]);
    registry.set(threadsAtom, [{ ...thread, goal: { ...goal, status: "paused" } }]);
    expect(updates).toEqual([["a"], ["a"]]);
  });

  it("leaves out snoozed threads until they wake", () => {
    vi.useFakeTimers({ now: Date.parse("2026-04-10T12:00:00.000Z") });
    const { shown } = setup([
      shell("snoozed", "2026-04-10T11:00:00.000Z", {
        ...listed,
        ...working,
        snoozedAt: "2026-04-10T11:30:00.000Z",
        snoozedUntil: "2026-04-10T13:00:00.000Z",
      }),
      shell("next-year", "2026-04-10T11:00:00.000Z", {
        ...listed,
        ...working,
        snoozedAt: "2026-04-10T11:30:00.000Z",
        snoozedUntil: "2027-04-10T13:00:00.000Z",
      }),
    ]);

    expect(shown()).toEqual([]);
    vi.advanceTimersByTime(60 * 60 * 1_000);
    expect(shown()).toEqual(["snoozed"]);
  });

  it("keeps to the list's saved environment and project, ignoring ones that are gone", () => {
    const { registry, filtersAtom, shown } = setup([
      shell("a", "2026-04-10T12:00:00.000Z", { ...listed, ...working }),
      shell("b", "2026-04-10T11:00:00.000Z", {
        ...listed,
        ...working,
        projectId: ProjectId.make("project-b"),
      }),
      shell("other", "2026-04-10T10:00:00.000Z", {
        ...listed,
        ...working,
        environmentId: otherEnvironmentId,
      }),
    ]);
    const filter = (patch: Partial<AttentionListFilters>) => {
      registry.set(filtersAtom, {
        environmentId: null,
        projectKey: null,
        projectGroupingMode: "separate",
        ...patch,
      });
      return shown();
    };

    expect(filter({ environmentId })).toEqual(["a", "b"]);
    expect(filter({ environmentId: otherEnvironmentId })).toEqual(["a", "b", "other"]);
    expect(filter({ projectKey: `${environmentId}:/project-b` })).toEqual(["b"]);
    expect(filter({ projectKey: "gone" })).toEqual(["a", "b", "other"]);
  });
});
