import { useAtomValue } from "@effect/atom-react";
import type { AttentionThread } from "@t3tools/client-runtime/state/thread-attention";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { type StackNavigationProp, useNavigation } from "nitro-ui-navigation";
import { Platform } from "nitro-ui-core";
import { MaskedView, ScrollView, ScrollViewContent, Text, View } from "nitro-ui-renderer";
import { type ReactNode, useLayoutEffect, useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import type { DetailRoutes } from "../../routes.ts";
import { attentionThreadsAtom } from "../../state/attentionThreads.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useSafeArea } from "../../ui/safeArea.ts";
import { useTheme } from "../../ui/theme.ts";
import { useTextRoles } from "../../ui/typography.ts";
import { isListScrolling, waitForScrollIdle } from "../../ui/uikit.ts";
import { openThreadDetail, threadStatusEntry } from "../home/ThreadListRow.tsx";

const NO_THREADS_ATOM = Atom.make<ReadonlyArray<AttentionThread<EnvironmentThreadShell>>>([]);

/** The renderer reports no layout, so the pill's height follows the title's text size. */
function useChipHeight() {
  return Math.max(36, Math.ceil(useTextRoles()("footnote") * 1.3) + 12);
}

/**
 * How much of the timeline's top the strip covers: 0 while it has no chips, or for a null ref. A
 * change waits out a scroll, since the list keeps its rows still only while nobody moves it.
 */
export function useAttentionChipStripHeight(threadRef: ScopedThreadRef | null): number {
  const chipHeight = useChipHeight();
  const shown = useAtomValue(
    threadRef === null ? NO_THREADS_ATOM : attentionThreadsAtom(threadRef),
    (threads) => threads.length > 0,
  );
  const height = shown ? chipHeight + 8 : 0;
  const [settledHeight, setSettledHeight] = useState(height);
  useLayoutEffect(() => {
    if (height === settledHeight) return;
    if (!isListScrolling()) {
      // oxlint-disable-next-line react/set-state-in-effect -- Whether a native list scrolls is only known outside render.
      setSettledHeight(height);
      return;
    }
    let cancelled = false;
    void waitForScrollIdle().then(() => {
      if (!cancelled) setSettledHeight(height);
    });
    return () => {
      cancelled = true;
    };
  }, [height, settledHeight]);
  return settledHeight;
}

/**
 * apps/mobile's AttentionChipStrip: the other threads that are working, stopped or wait on the
 * user. It overlays the timeline, which pads its top by the height, so messages stay put when it comes and
 * goes. Render it outside the screen's KeyboardInset, which takes the first scroll view inside it
 * for the timeline and, on Android, a short child for the composer.
 */
export function AttentionChipStrip(props: {
  readonly threadRef: ScopedThreadRef;
  readonly height: number;
  readonly left: number;
  readonly right: number;
}) {
  const theme = useTheme();
  const m = useMessages();
  const chipHeight = useChipHeight();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const threads = useAtomValue(attentionThreadsAtom(props.threadRef));
  if (threads.length === 0) return null;

  return (
    <BelowNavigationBar height={props.height}>
      <ScrollView
        showsHorizontalScrollIndicator={false}
        contentInsetAdjustmentBehavior="never"
        layout={{ flex: 1, flexDirection: "row", height: props.height }}
      >
        <ScrollViewContent
          layout={{
            flexDirection: "row",
            alignItems: "center",
            gap: 8,
            paddingLeft: props.left + 16,
            paddingRight: props.right + 16,
          }}
        >
          {threads.map(({ thread, status, needsUser }) => {
            const entry = threadStatusEntry(status, thread);
            if (entry === undefined) return null;
            const color = needsUser ? theme.warningForeground : entry.color(theme);
            return (
              <Pressable
                key={`${thread.environmentId}:${thread.id}`}
                // As from the list, so Back returns there instead of walking the threads opened by chip.
                onPress={() => openThreadDetail(navigation, "sidebar", thread, "")}
                layout={{ height: props.height, justifyContent: "center" }}
              >
                <View
                  layout={{
                    height: chipHeight,
                    maxWidth: 288,
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 6,
                    paddingLeft: 12,
                    paddingRight: 12,
                    borderWidth: 1,
                  }}
                  style={{
                    background: needsUser ? theme.warningBackground : theme.subtle,
                    borderColor: needsUser ? theme.warningForeground : theme.subtle,
                    cornerRadius: chipHeight / 2,
                  }}
                >
                  <Icon name={entry.icon} size={13} color={color} />
                  <ChipText title={thread.title} status={m(entry.label)} statusColor={color} />
                </View>
              </Pressable>
            );
          })}
        </ScrollViewContent>
      </ScrollView>
    </BelowNavigationBar>
  );
}

/** The title and status, which a screen reader reads as one. */
function ChipText(props: {
  readonly title: string;
  readonly status: string;
  readonly statusColor: string;
}) {
  const theme = useTheme();
  const role = useTextRoles();
  const title = (
    <Text
      fontSize={role("footnote")}
      color={theme.foreground}
      numberOfLines={1}
      iosRenderer="label"
      layout={{ flexShrink: 1 }}
    >
      {props.title}
    </Text>
  );
  const status = (
    <Text
      fontSize={role("caption")}
      fontWeight="bold"
      color={props.statusColor}
      numberOfLines={1}
      layout={{ flexShrink: 0 }}
    >
      {props.status}
    </Text>
  );
  // TalkBack joins the texts inside a pressable, but would also read a mask's.
  if (Platform.OS === "android") {
    return (
      <>
        {title}
        {status}
      </>
    );
  }
  // Nitro Text has no accessibilityLabel. The mask keeps the drawn texts outside VoiceOver's tree,
  // and transparent copies size the colors behind it, which VoiceOver skips too.
  return (
    <MaskedView
      maskElement={
        <View layout={{ flex: 1, ...CHIP_TEXT_ROW }}>
          {title}
          {status}
        </View>
      }
      layout={{ flexShrink: 1, ...CHIP_TEXT_ROW }}
    >
      <View layout={{ flexShrink: 1 }} style={{ background: theme.foreground }}>
        <View style={{ opacity: 0 }}>{title}</View>
      </View>
      <View layout={{ flexShrink: 0 }} style={{ background: props.statusColor }}>
        <View style={{ opacity: 0 }}>{status}</View>
      </View>
      <Text
        color="#00000000"
        numberOfLines={1}
        iosRenderer="label"
        layout={{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0 }}
      >
        {`${props.title}, ${props.status}`}
      </Text>
    </MaskedView>
  );
}

const CHIP_TEXT_ROW = { flexDirection: "row", alignItems: "center", gap: 6 } as const;

/** Follows the bar as it minimizes with each scrolled frame, without re-rendering the chips. */
function BelowNavigationBar(props: { readonly height: number; readonly children: ReactNode }) {
  const theme = useTheme();
  const insets = useSafeArea("top");
  return (
    <View
      layout={{ position: "absolute", top: insets.top, left: 0, right: 0, height: props.height }}
      style={{ background: theme.screen }}
    >
      {props.children}
    </View>
  );
}
