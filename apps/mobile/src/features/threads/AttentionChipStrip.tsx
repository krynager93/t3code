import { useAtomValue } from "@effect/atom-react";
import type { AttentionThread } from "@t3tools/client-runtime/state/thread-attention";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { useMessages } from "gt-react-native";
import { Pressable, ScrollView, useWindowDimensions, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { attentionThreadsAtom } from "../../state/attentionThreads";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { useScaledTextRole } from "../settings/appearance/useScaledTextRole";
import { threadRowStatusLabel } from "./thread-list-items";

const NO_THREADS_ATOM = Atom.make<ReadonlyArray<AttentionThread<EnvironmentThreadShell>>>([]);

/**
 * How much of the feed's top the strip covers: 0 while it has no chips, or for a null ref. It
 * follows the text size rather than a measurement, so the feed insets once.
 */
export function useAttentionChipStripHeight(threadRef: ScopedThreadRef | null): number {
  const { fontScale } = useWindowDimensions();
  const title = useScaledTextRole("footnote");
  const shown = useAtomValue(
    threadRef === null ? NO_THREADS_ATOM : attentionThreadsAtom(threadRef),
    (threads) => threads.length > 0,
  );
  // The pill adds 6 pt of padding and a 1 pt border on each side of the title.
  return shown ? Math.max(44, Math.ceil(title.lineHeight * fontScale) + 14) : 0;
}

/**
 * The other threads that are working, stopped or wait on the user, above a thread on a phone. It
 * overlays the feed, which insets its top by the height, so messages stay put when it comes and goes.
 */
export function AttentionChipStrip(props: {
  readonly threadRef: ScopedThreadRef;
  readonly top: number;
  readonly height: number;
  readonly sideInsets: { readonly left: number; readonly right: number };
}) {
  const threads = useAtomValue(attentionThreadsAtom(props.threadRef));
  const m = useMessages();
  const selectDetail = useSelectWorkspaceDetail();
  if (threads.length === 0) return null;
  return (
    <View
      className="absolute inset-x-0 bg-screen android:bg-thread-canvas"
      style={{ top: props.top, height: props.height }}
    >
      <ScrollView
        horizontal
        keyboardShouldPersistTaps="always"
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{
          gap: 8,
          paddingLeft: props.sideInsets.left + 16,
          paddingRight: props.sideInsets.right + 16,
        }}
      >
        {threads.map(({ thread, status, needsUser }) => {
          const statusLabel = threadRowStatusLabel(status, {
            goalActive: thread.goal?.status === "active",
            unread: false,
          });
          if (!statusLabel || statusLabel.label === null) return null;
          const label = m(statusLabel.label);
          return (
            <Pressable
              key={scopedThreadKey(thread.environmentId, thread.id)}
              accessibilityRole="button"
              accessibilityLabel={`${thread.title}, ${label}`}
              className="justify-center active:opacity-70"
              style={{ height: props.height }}
              onPress={() =>
                selectDetail({
                  name: "Thread",
                  params: {
                    environmentId: String(thread.environmentId),
                    threadId: String(thread.id),
                  },
                })
              }
            >
              <View
                className={cn(
                  "min-h-9 max-w-72 flex-row items-center gap-1.5 rounded-full border px-3 py-1.5",
                  needsUser
                    ? "border-warning-foreground bg-warning"
                    : "border-transparent bg-subtle",
                )}
              >
                <SymbolView
                  name={statusLabel.icon}
                  size={13}
                  tintColorClassName={
                    needsUser ? "accent-warning-foreground" : statusLabel.iconTintClassName
                  }
                  type="monochrome"
                  weight="semibold"
                />
                <Text className="min-w-0 shrink text-sm text-foreground" numberOfLines={1}>
                  {thread.title}
                </Text>
                <Text
                  className={cn(
                    "shrink-0 text-xs font-t3-bold",
                    needsUser ? "text-warning-foreground" : statusLabel.className,
                  )}
                  numberOfLines={1}
                >
                  {label}
                </Text>
              </View>
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );
}
