import type { UsageLimitsReport } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import type { ContextWindowSnapshot } from "./contextWindow.ts";
import { deriveUsageMeter, usageMeterLevel } from "./usageMeter.ts";

const NOW = Date.parse("2026-12-21T12:00:00.000Z");
const at = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(NOW + ms));
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

type Account = UsageLimitsReport["accounts"][number];
type Limits = Account["limits"];

const account = (id: string, label: string, limits: Partial<Limits>): Account => ({
  id,
  driver: "claudeAgent" as Account["driver"],
  label,
  limits: { checkedAt: at(0), windows: [], ...limits },
});

const window = (
  id: string,
  label: string,
  usedPercent: number,
  resetsAt?: string,
): Limits["windows"][number] => ({
  id,
  kind: "other",
  label,
  usedPercent,
  ...(resetsAt === undefined ? {} : { resetsAt }),
});

const report = (...accounts: Account[]): UsageLimitsReport => ({
  createdAt: at(0),
  accounts,
  notices: [],
});

const context = (overrides: Partial<ContextWindowSnapshot>): ContextWindowSnapshot =>
  ({
    usedTokens: 0,
    maxTokens: null,
    usedPercentage: null,
    remainingTokens: null,
    remainingPercentage: null,
    updatedAt: at(0),
    ...overrides,
  }) as ContextWindowSnapshot;

describe("usageMeterLevel", () => {
  it("applies the warn and critical thresholds", () => {
    expect(usageMeterLevel(79)).toBe("normal");
    expect(usageMeterLevel(80)).toBe("warn");
    expect(usageMeterLevel(94)).toBe("warn");
    expect(usageMeterLevel(95)).toBe("critical");
    expect(usageMeterLevel(null)).toBe("normal");
  });
});

describe("deriveUsageMeter", () => {
  it("single account", () => {
    const meter = deriveUsageMeter({
      report: report(
        account("a", "Claude", {
          windows: [
            window("session", "Session", 42, at(2 * HOUR)),
            window("weekly", "Weekly", 18, at(3 * DAY)),
          ],
        }),
      ),
      contextWindow: null,
      now: NOW,
    });
    expect(meter).toMatchObject({
      accountLabel: "Claude",
      accountCount: 1,
      windows: [
        { label: "Session", usedPercent: 42, level: "normal" },
        { label: "Weekly", usedPercent: 18, level: "normal" },
      ],
      nextResetAt: at(2 * HOUR),
      context: null,
    });
  });

  it("multiple accounts show the single account with the freest binding window", () => {
    const meter = deriveUsageMeter({
      report: report(
        account("a", "One", {
          windows: [window("5h", "5h", 0, at(HOUR)), window("weekly", "Weekly", 100, at(2 * DAY))],
        }),
        account("b", "Two", {
          windows: [
            window("5h", "5h", 97, at(2 * HOUR)),
            window("weekly", "Weekly", 20, at(3 * DAY)),
          ],
        }),
      ),
      contextWindow: null,
      now: NOW,
    });
    expect(meter?.accountLabel).toBeNull();
    expect(meter?.accountCount).toBe(2);
    expect(meter?.windows).toEqual([
      { id: "5h", label: "5h", usedPercent: 97, level: "critical" },
      { id: "weekly", label: "Weekly", usedPercent: 20, level: "normal" },
    ]);
    expect(meter?.nextResetAt).toBe(at(2 * HOUR));
  });

  it("multiple accounts pick the clearly freer one and break ties by report order", () => {
    const free = deriveUsageMeter({
      report: report(
        account("a", "One", { windows: [window("5h", "5h", 90)] }),
        account("b", "Two", { windows: [window("5h", "5h", 30)] }),
      ),
      contextWindow: null,
      now: NOW,
    });
    expect(free?.windows.map(({ usedPercent }) => usedPercent)).toEqual([30]);
    const tie = deriveUsageMeter({
      report: report(
        account("a", "One", { windows: [window("first", "First", 50)] }),
        account("b", "Two", { windows: [window("second", "Second", 50)] }),
      ),
      contextWindow: null,
      now: NOW,
    });
    expect(tie?.windows.map(({ id }) => id)).toEqual(["first"]);
  });

  it("skips unavailable accounts", () => {
    const unavailable = account("a", "A", {
      windows: [window("x", "X", 99)],
      unavailable: { reason: "probeFailed" },
    });
    const needsAccess = account("b", "B", {
      windows: [window("y", "Y", 99)],
      needsUsageAccess: true,
    });
    expect(
      deriveUsageMeter({ report: report(unavailable, needsAccess), contextWindow: null, now: NOW }),
    ).toBeNull();
    const meter = deriveUsageMeter({
      report: report(unavailable, account("c", "C", { windows: [window("z", "Z", 10)] })),
      contextWindow: null,
      now: NOW,
    });
    expect(meter?.windows.map(({ id }) => id)).toEqual(["z"]);
    expect(meter?.accountLabel).toBe("C");
  });

  it("ignores past resets", () => {
    const meter = deriveUsageMeter({
      report: report(account("a", "A", { windows: [window("s", "S", 10, at(-HOUR))] })),
      contextWindow: null,
      now: NOW,
    });
    expect(meter?.nextResetAt).toBeNull();
  });

  it.each([
    { used: [10, 10, 10, 10, 10], shown: ["1", "2", "3"] },
    { used: [10, 5, 20, 0, 100], shown: ["1", "3", "5"] },
  ])("caps at the three most used windows: $used", ({ used, shown }) => {
    const windows = used.map((percent, i) => window(String(i + 1), String(i + 1), percent));
    const meter = deriveUsageMeter({
      report: report(account("a", "A", { windows })),
      contextWindow: null,
      now: NOW,
    });
    expect(meter?.windows.map(({ id }) => id)).toEqual(shown);
  });

  it("context only", () => {
    const meter = deriveUsageMeter({
      report: null,
      contextWindow: context({ usedTokens: 61_000, maxTokens: 200_000, usedPercentage: 30.5 }),
      now: NOW,
    });
    expect(meter?.windows).toEqual([]);
    expect(meter?.context).toEqual({ usedTokens: 61_000, maxTokens: 200_000, level: "normal" });
  });

  it("context without max", () => {
    const meter = deriveUsageMeter({
      report: null,
      contextWindow: context({ usedTokens: 61_000 }),
      now: NOW,
    });
    expect(meter?.context).toEqual({ usedTokens: 61_000, maxTokens: null, level: "normal" });
  });

  it("nothing", () => {
    expect(deriveUsageMeter({ report: null, contextWindow: null, now: NOW })).toBeNull();
  });
});
