import { useAtomValue } from "@effect/atom-react";
import { projectionContextWindow } from "@t3tools/client-runtime/state/context-window";
import {
  alertsFirst,
  resolveUsageMeter,
  type UsageMeterLevel,
} from "@t3tools/client-runtime/state/usage-meter";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { usageLimitDisplayPercent } from "@t3tools/shared/usageLimits";
import { formatDuration } from "@t3tools/shared/usageLimitsCopy";
import { formatTokens } from "@t3tools/shared/usageFormat";
import { msg, part, plural } from "gt-i18n";
import { Text, View } from "nitro-ui-renderer";

import { useFormattingLocale, useMessages } from "../../i18n/messages.ts";
import { preferencesAtom } from "../../state/preferences.ts";
import { environmentThreadDetails } from "../../state/threads.ts";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { useThreadPicks } from "../modelPicker/ModelPicker.tsx";
import { useNowMinuteMs } from "../usage/UsageLimits.tsx";

/** apps/mobile's composer usage meter: one muted line under the composer; tapping opens the limits card. */
export function ComposerUsageMeter(props: {
  readonly threadRef: ScopedThreadRef;
  readonly onOpen: () => void;
}) {
  const enabled = useAtomValue(
    preferencesAtom,
    (preferences) => preferences.composerUsageMeterEnabled,
  );
  return enabled ? <UsageMeterLine {...props} /> : null;
}

function UsageMeterLine(props: {
  readonly threadRef: ScopedThreadRef;
  readonly onOpen: () => void;
}) {
  const theme = useTheme();
  const m = useMessages();
  const locale = useFormattingLocale();
  const picks = useThreadPicks(props.threadRef);
  const showUsed = useAtomValue(preferencesAtom, (preferences) => preferences.usageLimitsShowUsed);
  const now = useNowMinuteMs();
  const { selection, config } = picks;
  const contextWindow = useAtomValue(
    environmentThreadDetails.threadAtom(props.threadRef),
    (thread) =>
      thread === null || selection === null
        ? null
        : projectionContextWindow({
            projection: thread.projection,
            visibleTurnItems: thread.projection.visibleTurnItems,
            selection,
          }),
  );
  if (selection === null || config === null) return null;
  const { meter, hasLimits } = resolveUsageMeter({
    instanceId: selection.instanceId,
    model: selection.model,
    providers: config.providers,
    sources: config.usageLimitSources ?? [],
    contextWindow,
    now,
  });
  if (meter === null) return null;

  const levelColor: Record<UsageMeterLevel, string> = {
    normal: theme.tertiary,
    warn: theme.warningForeground,
    critical: theme.danger,
  };
  const { accountCount, accountLabel, windows, nextResetAt, context } = meter;
  const account =
    accountCount > 1
      ? m(
          msg`${plural(
            { count: accountCount },
            {
              one: part`${{ count: accountCount }} account`,
              other: part`${{ count: accountCount }} accounts`,
            },
          )}`,
        )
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
        ? m(msg`${{ label }} ${{ percent }}% used`)
        : m(msg`${{ label }} ${{ percent }}% left`),
    });
  }
  if (nextResetAt !== null) {
    const duration = formatDuration(Date.parse(nextResetAt) - now, m);
    segments.push({ key: "reset", level: "normal", text: m(msg`resets in ${{ duration }}`) });
  }
  if (context !== null) {
    const used = formatTokens(context.usedTokens, locale);
    segments.push({
      key: "context",
      level: context.level,
      text:
        context.maxTokens === null
          ? m(msg`Context ${{ used }}`)
          : m(msg`Context ${{ used }} / ${{ max: formatTokens(context.maxTokens, locale) }}`),
    });
  }

  const line = (
    <View layout={{ flexDirection: "row", overflow: "hidden" }}>
      {alertsFirst(segments).map((segment, index) => (
        <Text
          key={segment.key}
          fontSize={12}
          numberOfLines={1}
          color={levelColor[segment.level]}
          layout={{ flexShrink: index === segments.length - 1 ? 1 : 0 }}
        >
          {index > 0 ? ` · ${segment.text}` : segment.text}
        </Text>
      ))}
    </View>
  );
  const layout = { paddingLeft: 16, paddingRight: 16, paddingTop: 6 };
  if (!hasLimits) return <View layout={layout}>{line}</View>;
  return (
    <Pressable onPress={props.onOpen} layout={layout}>
      {line}
    </Pressable>
  );
}
