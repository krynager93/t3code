import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { Atom } from "effect/reactivity";

import { EMPTY_SERVER_PROVIDERS, providersIgnoringCheckedAtAtom } from "../state/server";
import { getTriggerDisplayModelName } from "./chat/providerIconUtils";

const EMPTY_PROVIDERS_ATOM = Atom.make(EMPTY_SERVER_PROVIDERS).pipe(
  Atom.withLabel("web-thread-model-empty-providers"),
);

/** The provider a thread runs on, and its model as the composer names it. */
export function useThreadModel(shell: EnvironmentThreadShell | null) {
  const instanceId = shell
    ? (shell.runtime?.providerInstanceId ?? shell.modelSelection.instanceId)
    : null;
  const provider = useAtomValue(
    shell && instanceId
      ? providersIgnoringCheckedAtAtom(shell.environmentId)
      : EMPTY_PROVIDERS_ATOM,
    (providers) =>
      instanceId ? (providers.find((entry) => entry.instanceId === instanceId) ?? null) : null,
  );
  const model = shell
    ? provider?.models.find((entry) => entry.slug === shell.modelSelection.model)
    : undefined;
  const modelLabel = model
    ? getTriggerDisplayModelName(model, provider?.driver)
    : shell?.modelSelection.model.trim();
  return { provider, modelLabel };
}
