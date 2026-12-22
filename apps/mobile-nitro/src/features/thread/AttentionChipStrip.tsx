import { useAtomValue } from "@effect/atom-react";
import type { AttentionThread } from "@t3tools/client-runtime/state/thread-attention";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { type StackNavigationProp, useNavigation } from "nitro-ui-navigation";
import { ScrollView, ScrollViewContent, Text, View } from "nitro-ui-renderer";
import type { ReactNode } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { selectSplitDetail } from "../../navigation/splitView.ts";
import type { DetailRoutes } from "../../routes.ts";
import { attentionThreadsAtom } from "../../state/attentionThreads.ts";
import { warmThread } from "../../state/threads.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useSafeArea } from "../../ui/safeArea.ts";
import { useTheme } from "../../ui/theme.ts";
import { useTextRoles } from "../../ui/typography.ts";
import { STATUS_BY_STATUS } from "../home/ThreadListRow.tsx";

const NO_THREADS_ATOM = Atom.make<ReadonlyArray<AttentionThread<EnvironmentThreadShell>>>([]);

/** The renderer reports no layout, so the pill's height follows the title's text size. */
function useChipHeight() {
  return Math.max(36, Math.ceil(useTextRoles()("footnote") * 1.3) + 12);
}

/** How much of the timeline's top the strip covers: 0 while it has no chips, or for a null ref. */
export function useAttentionChipStripHeight(threadRef: ScopedThreadRef | null): number {
  const chipHeight = useChipHeight();
  const shown = useAtomValue(
    threadRef === null ? NO_THREADS_ATOM : attentionThreadsAtom(threadRef),
    (threads) => threads.length > 0,
  );
  return shown ? chipHeight + 8 : 0;
}

/**
 * apps/mobile's AttentionChipStrip: the other threads that are working or wait on the user. It
 * overlays the timeline, which pads its top by the height, so messages stay put when it comes and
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
  const role = useTextRoles();
  const chipHeight = useChipHeight();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const threads = useAtomValue(attentionThreadsAtom(props.threadRef));
  if (threads.length === 0) return null;

  const open = (thread: EnvironmentThreadShell) => {
    const release = warmThread({ environmentId: thread.environmentId, threadId: thread.id });
    // As from the list, so Back returns there instead of walking the threads opened by chip.
    selectSplitDetail<DetailRoutes, "Thread">(navigation, "sidebar", "Thread", {
      environmentId: thread.environmentId,
      threadId: thread.id,
      title: thread.title,
      subtitle: "",
    });
    // The thread screen's readers hold the subscription by then.
    setTimeout(release, 1000);
  };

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
            const entry = STATUS_BY_STATUS[status];
            if (entry === undefined) return null;
            const color = needsUser ? theme.warningForeground : entry.color(theme);
            return (
              <Pressable
                key={`${thread.environmentId}:${thread.id}`}
                onPress={() => open(thread)}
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
                  <Text
                    fontSize={role("footnote")}
                    color={theme.foreground}
                    numberOfLines={1}
                    iosRenderer="label"
                    layout={{ flexShrink: 1 }}
                  >
                    {thread.title}
                  </Text>
                  <Text
                    fontSize={role("caption")}
                    fontWeight="bold"
                    color={color}
                    numberOfLines={1}
                    layout={{ flexShrink: 0 }}
                  >
                    {m(entry.label)}
                  </Text>
                </View>
              </Pressable>
            );
          })}
        </ScrollViewContent>
      </ScrollView>
    </BelowNavigationBar>
  );
}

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
