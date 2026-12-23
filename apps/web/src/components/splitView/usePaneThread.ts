import { useAtomValue } from "@effect/atom-react";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { ScopedThreadRef } from "@t3tools/contracts";

import { useQuietThreadShell } from "../../state/entities";
import { useEnvironmentShellHasSnapshot } from "../../state/shell";
import { environmentThreadShells } from "../../state/threads";

/**
 * The thread a pane may show. A thread the tag filter hides is `gone`, like a deleted one, so its
 * title stays unread. Neither a thread nor `gone` means it is still loading.
 */
export function usePaneThread(threadRef: ScopedThreadRef | null): {
  readonly thread: EnvironmentThreadShell | null;
  readonly gone: boolean;
} {
  const shell = useQuietThreadShell(threadRef);
  const hiddenKeys = useAtomValue(environmentThreadShells.hiddenThreadKeysAtom);
  const snapshotLoaded = useEnvironmentShellHasSnapshot(threadRef?.environmentId ?? null);
  if (threadRef === null) return { thread: null, gone: false };
  if (hiddenKeys.has(threadKey(threadRef))) return { thread: null, gone: true };
  return shell === null || shell.deletedAt !== null
    ? { thread: null, gone: snapshotLoaded }
    : { thread: shell, gone: false };
}
