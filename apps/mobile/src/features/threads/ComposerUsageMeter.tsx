import { useAtomValue } from "@effect/atom-react";
import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import { deriveUsageMeter, type UsageMeterLevel } from "@t3tools/client-runtime/state/usage-meter";
import type { ModelSelection, ServerProvider, UsageLimitSourceSnapshots } from "@t3tools/contracts";
import { collectProviderUsageLimits, usageLimitDisplayPercent } from "@t3tools/shared/usageLimits";
import { formatDuration } from "@t3tools/shared/usageLimitsCopy";
import { formatTokens } from "@t3tools/shared/usageFormat";
import { part, plural, useGT, useMessages } from "gt-react-native";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import { useNowMinuteMs } from "../../lib/clock";
import { composerUsageMeterEnabledAtom, usageLimitsShowUsedAtom } from "../../state/preferences";

const LEVEL_CLASS: Record<UsageMeterLevel, string> = {
  normal: "",
  warn: "text-warning-foreground",
  critical: "text-danger-foreground",
};

export function ComposerUsageMeter({
  selection,
  providers,
  sources,
  contextWindow,
  onOpen,
}: {
  readonly selection: ModelSelection;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly sources: UsageLimitSourceSnapshots;
  readonly contextWindow: ContextWindowSnapshot | null;
  readonly onOpen: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useFormattingLocale();
  const enabled = useAtomValue(composerUsageMeterEnabledAtom);
  const showUsed = useAtomValue(usageLimitsShowUsedAtom) === true;
  const now = useNowMinuteMs(enabled === true);
  if (enabled !== true) return null;
  const report = collectProviderUsageLimits(
    selection.instanceId,
    providers,
    sources,
    now,
    selection.model,
  );
  const meter = deriveUsageMeter({ report, contextWindow, now });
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
  const segments: Array<{ key: string; level: UsageMeterLevel; text: string }> = [];
  if (account) segments.push({ key: "account", level: "normal", text: account });
  for (const { id, label, usedPercent, level } of windows) {
    const used = Math.round(Math.max(0, Math.min(100, usedPercent)));
    const percent = usageLimitDisplayPercent(100 - used, showUsed);
    segments.push({
      key: id,
      level,
      text: showUsed
        ? gt`${{ label }} ${{ percent }}% used`
        : gt`${{ label }} ${{ percent }}% left`,
    });
  }
  if (nextResetAt !== null) {
    const duration = formatDuration(Date.parse(nextResetAt) - now, m);
    segments.push({ key: "reset", level: "normal", text: gt`resets in ${{ duration }}` });
  }
  if (context !== null) {
    const used = formatTokens(context.usedTokens, locale);
    segments.push({
      key: "context",
      level: context.level,
      text:
        context.maxTokens === null
          ? gt`Context ${{ used }}`
          : gt`Context ${{ used }} / ${{ max: formatTokens(context.maxTokens, locale) }}`,
    });
  }
  const summary = segments.map((segment) => segment.text).join(" · ");

  const line = (
    <Text numberOfLines={1} className="text-xs text-foreground-tertiary">
      {segments.map((segment, index) => (
        <Text key={segment.key} className={LEVEL_CLASS[segment.level] || undefined}>
          {index > 0 ? " · " : ""}
          {segment.text}
        </Text>
      ))}
    </Text>
  );
  if (report === null) return <View className="px-4 pt-1.5">{line}</View>;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={gt`Usage: ${{ summary }}`}
      onPress={onOpen}
      className="px-4 pt-1.5 active:opacity-60"
    >
      {line}
    </Pressable>
  );
}
