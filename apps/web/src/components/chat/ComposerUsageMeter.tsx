import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import {
  deriveUsageMeter,
  type UsageMeter,
  type UsageMeterLevel,
} from "@t3tools/client-runtime/state/usage-meter";
import type {
  ProviderInstanceId,
  ServerProvider,
  UsageLimitSourceSnapshots,
} from "@t3tools/contracts";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { collectProviderUsageLimits, usageLimitDisplayPercent } from "@t3tools/shared/usageLimits";
import { part, plural, useGT, useMessages } from "gt-react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { useClientSettings } from "../../hooks/useSettings";
import { useFormattingLocale } from "../../i18n/I18nProvider";
import { formatContextWindowTokens } from "../../lib/contextWindow";
import { formatUpcomingTimestamp } from "../../timestampFormat";

const LEVEL_CLASS: Record<UsageMeterLevel, string> = {
  normal: "",
  warn: "text-warning-foreground",
  critical: "text-error-foreground",
};

export function ComposerUsageMeter({
  meter,
  showUsed,
  timestampFormat,
  onOpen,
}: {
  readonly meter: UsageMeter | null;
  readonly showUsed: boolean;
  readonly timestampFormat: TimestampFormat;
  readonly onOpen: (() => void) | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useFormattingLocale();
  const nowMinute = useNowMinute();
  if (meter === null) return null;

  const { accountCount, accountLabel, windows, nextResetAt, context } = meter;
  const account =
    accountCount > 1
      ? gt`${plural(
          { count: accountCount },
          {
            one: part`${{ count: accountCount }} account`,
            other: part`${{ count: accountCount }} accounts`,
          },
        )}`
      : accountLabel;
  const windowParts = windows.map(({ id, label, usedPercent, level }) => {
    const used = Math.round(Math.max(0, Math.min(100, usedPercent)));
    const percent = usageLimitDisplayPercent(100 - used, showUsed);
    return {
      id,
      level,
      text: showUsed
        ? gt`${{ label }} ${{ percent }}% used`
        : gt`${{ label }} ${{ percent }}% left`,
    };
  });
  const reset =
    nextResetAt === null
      ? null
      : gt`resets ${{
          time: formatUpcomingTimestamp(
            nextResetAt,
            timestampFormat,
            Date.parse(`${nowMinute}:00Z`),
            undefined,
            m,
          ),
        }}`;
  const contextText =
    context === null
      ? null
      : context.maxTokens === null
        ? gt`Context ${{ used: formatContextWindowTokens(context.usedTokens, locale) }}`
        : gt`Context ${{ used: formatContextWindowTokens(context.usedTokens, locale) }} / ${{ max: formatContextWindowTokens(context.maxTokens, locale) }}`;

  const segments = [
    ...(account ? [{ key: "account", level: "normal" as const, text: account }] : []),
    ...windowParts.map(({ id, level, text }) => ({ key: id, level, text })),
    ...(reset ? [{ key: "reset", level: "normal" as const, text: reset }] : []),
    ...(contextText && context
      ? [{ key: "context", level: context.level, text: contextText }]
      : []),
  ];
  const summary = segments.map((segment) => segment.text).join(" · ");
  const className =
    "block w-full truncate whitespace-nowrap px-1 text-start text-xs text-muted-foreground";
  const content = segments.map((segment, index) => (
    <span key={segment.key}>
      {index > 0 ? " · " : null}
      <span data-level={segment.level} className={LEVEL_CLASS[segment.level]}>
        {segment.text}
      </span>
    </span>
  ));

  if (onOpen === undefined) {
    return (
      <div
        data-slot="composer-usage-meter"
        aria-label={gt`Usage: ${{ summary }}`}
        className={className}
      >
        {content}
      </div>
    );
  }
  return (
    <button
      type="button"
      data-slot="composer-usage-meter"
      aria-label={gt`Usage: ${{ summary }}`}
      className={`${className} cursor-pointer hover:text-foreground`}
      onClick={onOpen}
    >
      {content}
    </button>
  );
}

/** Owns the minute tick so a changing clock re-renders this line, not the whole chat view. */
export function ComposerUsageMeterLine({
  providerInstanceId,
  providers,
  sources,
  model,
  contextWindow,
  timestampFormat,
  onOpen,
}: {
  readonly providerInstanceId: ProviderInstanceId | null;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly sources: UsageLimitSourceSnapshots;
  readonly model: string | null;
  readonly contextWindow: ContextWindowSnapshot | null;
  readonly timestampFormat: TimestampFormat;
  readonly onOpen: (() => void) | undefined;
}) {
  const enabled = useClientSettings((settings) => settings.composerUsageMeterEnabled);
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const nowMinute = useNowMinute();
  if (!enabled || providerInstanceId === null) return null;
  const now = Date.parse(`${nowMinute}:00Z`);
  const meter = deriveUsageMeter({
    report: collectProviderUsageLimits(providerInstanceId, providers, sources, now, model),
    contextWindow,
    now,
  });
  return (
    <ComposerUsageMeter
      meter={meter}
      showUsed={showUsed}
      timestampFormat={timestampFormat}
      onOpen={onOpen}
    />
  );
}
