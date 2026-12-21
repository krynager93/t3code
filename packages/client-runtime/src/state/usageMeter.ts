import type { UsageLimitsReport } from "@t3tools/contracts";
import { sortUsageWindows } from "@t3tools/shared/usageLimits";

import type { ContextWindowSnapshot } from "./contextWindow.ts";

export type UsageMeterLevel = "normal" | "warn" | "critical";

export interface UsageMeterWindow {
  readonly id: string;
  readonly label: string;
  readonly usedPercent: number;
  readonly level: UsageMeterLevel;
}

export interface UsageMeterContext {
  readonly usedTokens: number;
  readonly maxTokens: number | null;
  readonly level: UsageMeterLevel;
}

export interface UsageMeter {
  readonly accountLabel: string | null;
  readonly accountCount: number;
  readonly windows: readonly UsageMeterWindow[];
  readonly nextResetAt: string | null;
  readonly context: UsageMeterContext | null;
}

const MAX_WINDOWS = 3;

export function usageMeterLevel(usedPercent: number | null): UsageMeterLevel {
  if (usedPercent === null) return "normal";
  if (usedPercent >= 95) return "critical";
  return usedPercent >= 80 ? "warn" : "normal";
}

export function deriveUsageMeter(input: {
  readonly report: UsageLimitsReport | null;
  readonly contextWindow: ContextWindowSnapshot | null;
  readonly now: number;
}): UsageMeter | null {
  const candidates = (input.report?.accounts ?? [])
    .filter(({ limits }) => limits.unavailable === undefined && limits.needsUsageAccess !== true)
    .map((account) => ({
      account,
      windows: sortUsageWindows(account.driver, account.limits.windows),
    }))
    .filter(({ windows }) => windows.length > 0);
  let chosen: (typeof candidates)[number] | null = null;
  let chosenScore = Infinity;
  for (const candidate of candidates) {
    const score = Math.max(...candidate.windows.map(({ usedPercent }) => usedPercent));
    if (score < chosenScore) {
      chosen = candidate;
      chosenScore = score;
    }
  }
  const windows = (chosen?.windows ?? []).slice(0, MAX_WINDOWS);

  let nextReset: { readonly at: string; readonly time: number } | null = null;
  for (const { resetsAt } of windows) {
    if (resetsAt === undefined) continue;
    const time = Date.parse(resetsAt);
    if (time > input.now && (nextReset === null || time < nextReset.time)) {
      nextReset = { at: resetsAt, time };
    }
  }
  const context = input.contextWindow;
  if (windows.length === 0 && context === null) return null;

  return {
    accountLabel: candidates.length === 1 ? (candidates[0]?.account.label ?? null) : null,
    accountCount: candidates.length,
    windows: windows.map(({ id, label, usedPercent }) => ({
      id,
      label,
      usedPercent,
      level: usageMeterLevel(usedPercent),
    })),
    nextResetAt: nextReset?.at ?? null,
    context:
      context === null
        ? null
        : {
            usedTokens: context.usedTokens,
            maxTokens: context.maxTokens ?? null,
            level: usageMeterLevel(context.usedPercentage),
          },
  };
}
