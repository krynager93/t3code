import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { EnvironmentThreadShell } from "./models.ts";
import { needsUser, resolveAttentionThreads } from "./threadAttention.ts";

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
      ],
      { current: null, limit: 10 },
    );

    expect(ids(result)).toEqual([
      "approval-new",
      "approval-old",
      "approval-offset",
      "working-new",
      "preparing-old",
    ]);
    expect(result[0]).toMatchObject({ status: "approval", needsUser: true });
    expect(result[3]).toMatchObject({ status: "working", needsUser: false });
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
