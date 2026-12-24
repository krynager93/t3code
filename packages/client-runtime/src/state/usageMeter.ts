import type {
  ProviderInstanceId,
  ServerProvider,
  UsageLimitSourceSnapshots,
  UsageLimitsReport,
} from "@t3tools/contracts";
import {
  collectProviderUsageLimits,
  instanceUsageAccountId,
  sortUsageWindows,
} from "@t3tools/shared/usageLimits";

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

const LEVEL_RANK: Record<UsageMeterLevel, number> = { critical: 0, warn: 1, normal: 2 };

/** The line is cut at its end, so what is running out goes first. The rest keeps its order. */
export function alertsFirst<S extends { readonly level: UsageMeterLevel }>(
  segments: readonly S[],
): S[] {
  return [...segments].sort((a, b) => LEVEL_RANK[a.level] - LEVEL_RANK[b.level]);
}

/** The limit about to run out must stay visible, so the most used windows win a place. Ties keep the usual order. */
function mostUsedWindows<W extends { readonly usedPercent: number }>(
  windows: readonly W[],
): readonly W[] {
  if (windows.length <= MAX_WINDOWS) return windows;
  const shown = new Set(
    [...windows].sort((a, b) => b.usedPercent - a.usedPercent).slice(0, MAX_WINDOWS),
  );
  return windows.filter((window) => shown.has(window));
}

/** The meter for a thread on `instanceId`, and whether there are limits to open. */
export function resolveUsageMeter(input: {
  readonly instanceId: ProviderInstanceId;
  readonly model: string | null;
  readonly providers: readonly ServerProvider[];
  readonly sources: UsageLimitSourceSnapshots;
  readonly contextWindow: ContextWindowSnapshot | null;
  readonly now: number;
}): { readonly meter: UsageMeter | null; readonly hasLimits: boolean } {
  const { instanceId, model, providers, sources, contextWindow, now } = input;
  const report = collectProviderUsageLimits(instanceId, providers, sources, now, model);
  const accountId =
    report === null ? null : instanceUsageAccountId(instanceId, report, providers, sources);
  return {
    meter: deriveUsageMeter({ report, accountId, contextWindow, now }),
    hasLimits: report !== null,
  };
}

export function deriveUsageMeter(input: {
  readonly report: UsageLimitsReport | null;
  /** The account the thread spends. Null when it can be any, which shows the freest one. */
  readonly accountId?: string | null;
  readonly contextWindow: ContextWindowSnapshot | null;
  readonly now: number;
}): UsageMeter | null {
  const accountId = input.accountId ?? null;
  const candidates = (input.report?.accounts ?? [])
    .filter((account) => accountId === null || account.id === accountId)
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
  const windows = mostUsedWindows(chosen?.windows ?? []);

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
