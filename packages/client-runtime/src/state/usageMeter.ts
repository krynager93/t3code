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
  const accounts = (input.report?.accounts ?? []).filter(
    ({ limits }) => limits.unavailable === undefined && limits.needsUsageAccess !== true,
  );
  const merged = new Map<string, { label: string; usedPercent: number; resetsAt?: string }>();
  for (const account of accounts) {
    for (const window of sortUsageWindows(account.driver, account.limits.windows)) {
      const current = merged.get(window.id);
      if (current === undefined || window.usedPercent < current.usedPercent) {
        merged.set(window.id, {
          label: window.label,
          usedPercent: window.usedPercent,
          ...(window.resetsAt !== undefined ? { resetsAt: window.resetsAt } : {}),
        });
      }
    }
  }
  const windows = [...merged].slice(0, MAX_WINDOWS).map(([id, window]) => ({ id, ...window }));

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
    accountLabel: accounts.length === 1 ? (accounts[0]?.label ?? null) : null,
    accountCount: accounts.length,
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
