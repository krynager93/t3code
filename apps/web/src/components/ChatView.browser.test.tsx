import { createMemoryHistory } from "@tanstack/react-router";
import {
  scopeProjectRef,
  scopeThreadRef,
  scopedThreadKey,
} from "@t3tools/client-runtime/environment";
import {
  splitPanes,
  type SplitLayout,
  type SplitNode,
} from "@t3tools/client-runtime/state/split-layout";
import {
  EnvironmentId,
  NodeId,
  ORCHESTRATION_V2_WS_METHODS,
  ProviderSessionId,
  RuntimeRequestId,
  SourceControlProviderKind,
  ThreadId,
  TurnItemId,
  WS_METHODS,
  type OrchestrationV2ThreadLaunchInput,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import {
  COMPOSER_CONTEXT_CLIPBOARD_MIME,
  decodeComposerContextFragment,
} from "@t3tools/shared/composerContextClipboard";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { formatComposerContextReference } from "@t3tools/shared/composerContextReferences";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

import appStyles from "~/index.css?inline";
import { AppRoot } from "~/AppRoot";
import { threadShortcutContext } from "~/components/Sidebar.logic";
import { canOpenInSplit } from "~/components/splitView/splitPaneActions";
// The route loads ChatView lazily, and its first transform (React Compiler over ~4k lines)
// takes 6-11s; importing it here keeps that out of the test's timeout.
import "~/components/ChatView";
import {
  composerFileNeedsReattach,
  DraftId,
  readComposerDraftPrompt,
  useComposerDraftStore,
} from "~/composerDraftStore";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { buildMessageContext } from "~/lib/composerContextRecords";
import {
  forgetVoiceRecording,
  readVoiceRecording,
  saveVoiceRecording,
} from "~/lib/voiceRecordingStore";
import { openCommandPalette } from "~/commandPaletteBus";
import { startWorkspaceFocus } from "~/lib/workspaceFocus";
import { useRightPanelStore } from "~/rightPanelStore";
import { useTerminalUiStateStore } from "~/terminalUiStateStore";
import { environmentCatalog } from "~/connection/catalog";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { getRouter } from "~/router";
import { buildAskAboutPullRequestHandoff } from "~/components/pullRequest/pullRequestDetail.logic";
import { writeHandoffToComposer } from "~/components/pullRequest/usePullRequestActions";
import {
  readStoredSplitLayout,
  SPLIT_LAYOUT_STORAGE_KEY,
  useSplitViewStore,
} from "~/splitViewStore";
import { closeThreadPopout, openThreadPopout, threadPopoutWindow } from "~/threadPopoutStore";
import {
  ENVIRONMENT_ID,
  PROJECT_ID,
  answerRpc,
  dispatchedCommands,
  installFakeEnvironment,
  rejectPendingCommand,
  threadWithHistory,
  updateServedThread,
  type FakeDriver,
  type FakeThread,
} from "../../test/fakeEnvironment";
import { act, render, stubGlobal } from "../../test/render";

const PNG = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  ),
  (char) => char.charCodeAt(0),
);

/** Accepts every attachment upload without sending its bytes, until disposed. */
function acceptAttachmentUploads(): Disposable {
  const mint = answerRpc(WS_METHODS.attachmentsCreateUploadUrl, () =>
    Effect.succeed({ attachmentId: "upload-1", relativeUrl: "/upload", expiresAt: 0 }),
  );
  // Sending verifies each ready upload still exists on the server.
  const verify = answerRpc(WS_METHODS.assetsCreateUrl, () =>
    Effect.succeed({ relativeUrl: "/upload-1", expiresAt: 0 }),
  );
  const status = vi.spyOn(XMLHttpRequest.prototype, "status", "get").mockReturnValue(200);
  const send = vi.spyOn(XMLHttpRequest.prototype, "send").mockImplementation(function (
    this: XMLHttpRequest,
  ) {
    queueMicrotask(() => this.dispatchEvent(new ProgressEvent("load")));
  });
  return {
    [Symbol.dispose]: () => {
      send.mockRestore();
      status.mockRestore();
      mint[Symbol.dispose]();
      verify[Symbol.dispose]();
    },
  };
}

// One input event, where typing a key at a time takes seconds on a loaded CI runner.
const insertText = (text: string) => cdp().send("Input.insertText", { text });

/** Holds every call to `method` until `release`, then ends it with `end`, until disposed. */
class LaunchRefused extends Schema.TaggedError<LaunchRefused>()("LaunchRefused", {}) {}

function holdRpc<Input>(method: string, end: Effect.Effect<never, Error>) {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const calls: Input[] = [];
  const answer = answerRpc(method, (input: Input) => {
    calls.push(input);
    return Effect.promise(() => held).pipe(Effect.andThen(end));
  });
  return { calls, release, [Symbol.dispose]: () => answer[Symbol.dispose]() };
}

// The socket is the only fake layer.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

// Null runs the real compression; a test sets it to hold an image in preparation.
const compression = vi.hoisted(() => ({ gate: null as Promise<void> | null }));
vi.mock(import("~/lib/imageCompression"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    prepareImageForAttachment: async (...args) => {
      await compression.gate;
      return actual.prepareImageForAttachment(...args);
    },
  };
});

it("a new draft does not load its reserved thread before the server lists it", async () => {
  using _environment = installFakeEnvironment([]);
  using fetchSpy = vi.spyOn(globalThis, "fetch");
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const draftId = DraftId.make("draft-27443");
  const threadId = ThreadId.make("thread-27443");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, { threadId });

  const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${draftId}`] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
  // The shell snapshot has arrived once the sidebar lists the project, so the connection is up.
  await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();

  const threadRequests = fetchSpy.mock.calls
    .map(([input]) => String(input instanceof Request ? input.url : input))
    .filter((url) => url.includes(`/api/orchestration/threads/${threadId}/`));
  // A 404 here marks the thread deleted, and the view never loads it once the send creates it.
  expect(threadRequests).toEqual([]);
});

it("a first New worktree send reaches launch while Git status is pending", async () => {
  using _environment = installFakeEnvironment([]);
  using _refs = answerRpc(WS_METHODS.vcsListRefs, () =>
    Effect.succeed({
      refs: [],
      isRepo: true,
      hasPrimaryRemote: false,
      nextCursor: null,
      totalCount: 0,
    }),
  );
  using _layoutCommands = answerRpc(WS_METHODS.workspaceLayoutCommands, () =>
    Effect.succeed({ commands: [] }),
  );
  using launch = holdRpc<OrchestrationV2ThreadLaunchInput>(
    ORCHESTRATION_V2_WS_METHODS.launchThread,
    Effect.fail(new LaunchRefused()),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const draftId = DraftId.make("draft-git-status-pending");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
      threadId: ThreadId.make("thread-git-status-pending"),
      envMode: "worktree",
      workspaceExplicit: true,
    });
  const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${draftId}`] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toBeVisible();
  await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();
  await userEvent.click(editor);
  await insertText("Start without waiting for status");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(launch.calls).toHaveLength(1));
  expect(launch.calls[0]?.workspaceStrategy).toEqual({ type: "worktree" });
  const projectCheck = page.getByText("Check project and base branch", { exact: true }).first();
  await expect.element(projectCheck).toBeVisible();
  const setup = page.getByRole("region", { name: "Worktree setup" });
  await expect.element(setup.getByText("Check out files")).toBeVisible();
  await expect.element(setup.getByText("Start agent")).toBeVisible();
  await userEvent.click(setup.getByRole("button", { name: "Details" }));
  await expect.element(setup.getByText("Project", { exact: true })).toBeVisible();
  launch.release();
  await expect.element(projectCheck).not.toBeInTheDocument();
  await expect.element(editor).toHaveTextContent("Start without waiting for status");
});

it.each(["image only", "text with an image"] as const)(
  "a failed first send (%s) keeps the new draft and lets the user copy any failed message text",
  async (kind) => {
    using _environment = installFakeEnvironment([]);
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    });
    const slug = kind.replaceAll(" ", "-");
    const draftId = DraftId.make(`draft-${slug}-refused`);
    useComposerDraftStore
      .getState()
      .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
        threadId: ThreadId.make(`thread-${slug}-refused`),
      });
    // A refusal fails at once; an interrupted launch would wait for a reconnect and be resent.
    using launch = holdRpc(
      ORCHESTRATION_V2_WS_METHODS.launchThread,
      Effect.fail(new LaunchRefused()),
    );
    const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${draftId}`] }));
    await router.load();
    await using _app = await render(<AppRoot router={router} />, {
      // AppRoot brings its own router.
      router: false,
    });
    using _uploads = acceptAttachmentUploads();
    const editor = page.getByTestId("composer-editor");
    await expect.element(editor).toBeVisible();
    // The send needs the project, which arrives with the shell snapshot.
    await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();

    // Each case starts blank, so the pasted image sits beside the text rather than inline.
    expect(editor.element().textContent).toBe("");
    await userEvent.click(editor);
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File([PNG], "shot.png", { type: "image/png" }));
    editor
      .element()
      .dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
      );
    await expect.element(page.getByRole("img", { name: "shot.png" })).toBeVisible();
    if (kind === "text with an image") await insertText("Describe this");
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(launch.calls).toHaveLength(1));
    await userEvent.keyboard("next draft");
    await expect.element(editor).toHaveTextContent("next draft");
    launch.release();

    await expect.element(page.getByText("Message not sent")).toBeVisible();
    await expect.element(editor).toHaveTextContent("next draft");
    if (kind === "image only") {
      // With no text there is nothing to copy.
      expect(page.getByText("Copy message", { exact: true }).query()).toBeNull();
      return;
    }

    const copied = new DataTransfer();
    using _copyText = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockImplementation(async (text) => {
        copied.setData("text/plain", text);
      });
    using _copy = vi.spyOn(navigator.clipboard, "write").mockImplementation(async (items) => {
      for (const item of items) {
        for (const type of item.types) {
          const blob = await item.getType(type);
          if (type.startsWith("image/")) copied.items.add(new File([blob], "shot.png", { type }));
          else copied.setData(type, await blob.text());
        }
      }
    });
    await page.getByRole("button", { name: "Copy message", exact: true }).click();
    await vi.waitFor(() => expect(copied.getData("text/plain")).toContain("Describe this"));
    await editor.click();
    await act(() =>
      editor
        .element()
        .dispatchEvent(
          new ClipboardEvent("paste", { clipboardData: copied, bubbles: true, cancelable: true }),
        ),
    );
    expect(editor.element().textContent).toContain("Describe this");
    await vi.waitFor(() =>
      expect(page.getByRole("img", { name: "shot.png" }).elements()).toHaveLength(1),
    );
  },
);

it.each(["new", "existing"] as const)(
  "Enter while an image compresses shows a cancellable banner, cancels on edit or Esc, and still sends after leaving a %s thread",
  async (kind) => {
    const thread = threadWithHistory(`upload-wait-${kind}`, 1);
    const other = threadWithHistory(`upload-wait-other-${kind}`, 1);
    using _environment = installFakeEnvironment(kind === "existing" ? [thread, other] : [other], {
      acceptCommands: true,
    });
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    });
    const draftId = DraftId.make(`draft-upload-wait-${kind}`);
    if (kind === "new") {
      useComposerDraftStore
        .getState()
        .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
          threadId: thread.id,
        });
    }
    using launch = holdRpc(ORCHESTRATION_V2_WS_METHODS.launchThread, Effect.interrupt);
    const router = getRouter(
      createMemoryHistory({
        initialEntries: [kind === "new" ? `/draft/${draftId}` : `/${ENVIRONMENT_ID}/${thread.id}`],
      }),
    );
    await router.load();
    await using _app = await render(<AppRoot router={router} />, {
      // AppRoot brings its own router.
      router: false,
    });
    const compressed = Promise.withResolvers<void>();
    compression.gate = compressed.promise;
    using _compression = { [Symbol.dispose]: () => (compression.gate = null) };
    using _uploads = acceptAttachmentUploads();
    const editor = page.getByTestId("composer-editor");
    await expect.element(editor).toBeVisible();
    await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();

    await userEvent.click(editor);
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File([PNG], "shot.png", { type: "image/png" }));
    editor
      .element()
      .dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
      );

    // Enter arms the send and shows the banner plus a disabled spinner button.
    await userEvent.keyboard("check image{Enter}");
    await expect.element(page.getByText("Sending once image is ready")).toBeVisible();
    const waitingButton = page.getByRole("button", { name: "Sending when ready", exact: true });
    await expect.element(waitingButton).toBeDisabled();
    await expect.element(waitingButton).toHaveAttribute("aria-busy", "true");

    // Typing disarms the queued send and keeps the edit.
    await userEvent.keyboard(" now");
    await expect.element(page.getByText("Sending once image is ready")).not.toBeInTheDocument();
    await expect.element(editor).toHaveTextContent("check image now");

    // Enter arms again; Esc cancels cleanly.
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByText("Sending once image is ready")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByText("Sending once image is ready")).not.toBeInTheDocument();

    // Enter arms again; leaving the thread still sends once the image is ready.
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByText("Sending once image is ready")).toBeVisible();
    await router.navigate({ to: `/${ENVIRONMENT_ID}/${other.id}` });
    await expect.element(page.getByText(`Answer 0 for upload-wait-other-${kind}.`)).toBeVisible();

    compressed.resolve();
    await vi.waitFor(() => {
      if (kind === "new") {
        expect(launch.calls).toHaveLength(1);
      } else {
        expect(dispatchedCommands()).toContainEqual(
          expect.objectContaining({
            type: "message.dispatch",
            threadId: thread.id,
            attachments: [expect.objectContaining({ type: "image", id: "upload-1" })],
          }),
        );
      }
    });
    launch.release();
  },
);

it("a file picked after the phone composer collapses still attaches", async () => {
  const thread = threadWithHistory("thread-40993", 1);
  using _environment = installFakeEnvironment([thread]);
  await page.viewport(390, 844);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  using _uploads = acceptAttachmentUploads();
  const editor = page.getByTestId("composer-editor");
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  await userEvent.click(editor);
  await expect.element(page.getByRole("button", { name: "Attach files" })).toBeVisible();
  const input = document.querySelector<HTMLInputElement>(
    'form[data-chat-composer-form] input[type="file"]',
  );
  expect(input).not.toBeNull();

  // Opening the native picker blurs the editor, which collapses the phone composer.
  (editor.element() as HTMLElement).blur();
  await expect.element(page.getByRole("button", { name: "Attach files" })).not.toBeInTheDocument();
  const files = new DataTransfer();
  files.items.add(new File([PNG], "picked.png", { type: "image/png" }));
  input!.files = files.files;
  input!.dispatchEvent(new Event("change", { bubbles: true }));

  await expect.element(page.getByRole("img", { name: "picked.png" })).toBeVisible();
});

it("a stashed prompt ending in a file chip restores with the chip", async () => {
  using _environment = installFakeEnvironment([]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const draftId = DraftId.make("draft-28338");
  const drafts = useComposerDraftStore.getState();
  drafts.setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
    threadId: ThreadId.make("thread-28338"),
  });
  drafts.setPrompt(draftId, "Check [package.json](package.json) ");
  const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${draftId}`] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  const chip = page.getByRole("button", { name: "Preview package.json" });
  await expect.element(chip).toBeVisible();
  // The stash shortcut is a no-op until the shell snapshot lists the project.
  await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();

  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await userEvent.keyboard("{ControlOrMeta>}s{/ControlOrMeta}");
  await expect.element(chip).not.toBeInTheDocument();
  await userEvent.keyboard("{ControlOrMeta>}s{/ControlOrMeta}");

  await vi.waitFor(() => expect(editor.element().textContent).toContain("Check"));
  expect(editor.element().textContent).not.toContain("[package.json](package.json)");
  await expect.element(chip).toBeVisible();
});

// regression: #52584 "Ask a question" left the caret before the pull request chip, so `/` opened no menu
it("a draft opened with a pull request chip starts with the caret after the chip", async () => {
  using _environment = installFakeEnvironment([]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(createMemoryHistory({ initialEntries: ["/"] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();

  // Mirrors "Ask a question": open a new draft, then write the handoff once navigation resolves.
  const draftId = DraftId.make("draft-52584");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
      threadId: ThreadId.make("thread-52584"),
    });
  await act(async () => {
    await router.navigate({ to: "/draft/$draftId", params: { draftId } });
    writeHandoffToComposer(
      draftId,
      buildAskAboutPullRequestHandoff({
        number: 7,
        title: "Change README",
        url: "https://github.com/acme/widgets/pull/7",
        headBranch: "feature",
        baseBranch: "main",
        state: "open",
        isDraft: false,
      }),
    );
  });
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor.getByRole("button", { name: /#7/ })).toBeVisible();
  await expect.element(editor).toHaveFocus();

  await insertText("/");
  // Typed text belongs after the chip; before it, `/` touches the chip's link and reads as a path.
  await vi.waitFor(() => expect(editor.element().textContent?.trimEnd().endsWith("/")).toBe(true));
});

it("a rejected send leaves the timeline when a new draft was typed meanwhile", async () => {
  const thread = threadWithHistory("rejected-send", 1);
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    holdCommand: (command) => command.type === "message.dispatch",
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();

  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await userEvent.keyboard("Failed prompt{Enter}");
  await vi.waitFor(() =>
    expect(dispatchedCommands().map((command) => command.type)).toContain("message.dispatch"),
  );
  await expect.element(page.getByText("Failed prompt")).toBeVisible();
  await userEvent.keyboard("Next draft");

  await rejectPendingCommand("Attachment 'sample.png' cannot be sent.");

  await expect.element(page.getByText("Attachment 'sample.png' cannot be sent.")).toBeVisible();
  await expect.element(page.getByText("Failed prompt")).not.toBeInTheDocument();
  expect(editor.element().textContent).toContain("Next draft");
});

it("Enter on an empty prompt resumes an interrupted thread", async () => {
  const history = threadWithHistory("interrupted", 1);
  const interruptedRun = { ...history.runs[0]!, status: "interrupted" as const };
  const thread = { ...history, runs: [interruptedRun] };
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByRole("button", { name: "Resume thread" })).toBeVisible();

  await userEvent.click(page.getByTestId("composer-editor"));
  await userEvent.keyboard("{Enter}");

  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({ manualContinuationOfRunId: interruptedRun.id }),
    ),
  );
});

it("Escape in the empty composer shows Stop as Stopping, like a click", async () => {
  const history = threadWithHistory("stopping", 1);
  const runningRun = { ...history.runs[0]!, status: "running" as const, completedAt: null };
  const thread = { ...history, runs: [runningRun] };
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByRole("button", { name: "Stop generation" })).toBeVisible();

  await userEvent.click(page.getByTestId("composer-editor"));
  await userEvent.keyboard("{Escape}");

  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({ type: expect.stringMatching(/^(thread\.stop|run\.interrupt)$/) }),
    ),
  );
  // The accepted interrupt's events never arrive, so the run stays active, as it does while
  // the provider is still stopping.
  await expect
    .element(page.getByRole("button", { name: "Stopping" }), { timeout: 2_000 })
    .toBeDisabled();
});

it("/side sends the draft's attachments and context, and keeps them when it does not start", async () => {
  await page.viewport(1400, 900);
  const thread = threadWithHistory("side-attachments", 1);
  let holdFork = false;
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    holdCommand: (command) => holdFork && command.type === "thread.fork",
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  using _uploads = acceptAttachmentUploads();
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();

  const editor = page.getByRole("textbox", { name: `Message ${thread.title}`, exact: true });
  const image = page.getByRole("img", { name: "shot.png" });
  const sendImageToSideChat = async () => {
    await userEvent.click(editor);
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File([PNG], "shot.png", { type: "image/png" }));
    editor
      .element()
      .dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
      );
    await expect.element(image).toBeVisible();
    await insertText("/side what is this?");
    await userEvent.keyboard("{Enter}");
    await expect.element(image).not.toBeInTheDocument();
  };
  // The tab opens once the start finished; until then `/side` refuses another side chat.
  const sideChatTabs = page.getByRole("button", { name: "Side chat", exact: true });
  const sentMessage = async (fields: Record<string, unknown>, openTabs: number) => {
    await vi.waitFor(() =>
      expect(dispatchedCommands()).toContainEqual(
        expect.objectContaining({ type: "message.dispatch", ...fields }),
      ),
    );
    await expect.element(sideChatTabs).toHaveLength(openTabs);
  };

  await sendImageToSideChat();
  await sentMessage(
    {
      text: "what is this?",
      attachments: [expect.objectContaining({ type: "image", id: "upload-1" })],
      context: {
        version: 1,
        records: [expect.objectContaining({ kind: "image", attachmentId: "upload-1" })],
      },
    },
    1,
  );

  // A reply alone is enough to send.
  await page.getByRole("button", { name: "Reply to this response" }).first().click();
  await userEvent.click(editor);
  await insertText("/side ");
  await userEvent.keyboard("{Enter}");
  await sentMessage(
    {
      context: expect.objectContaining({
        records: [expect.objectContaining({ kind: "response" })],
      }),
    },
    2,
  );

  // A failed start puts the message back after the draft typed meanwhile.
  holdFork = true;
  await sendImageToSideChat();
  await insertText("next draft");
  await vi.waitFor(() =>
    expect(dispatchedCommands().filter((command) => command.type === "thread.fork")).toHaveLength(
      3,
    ),
  );
  await rejectPendingCommand("Side chats are paused.");
  await expect.element(image).toBeVisible();
  await vi.waitFor(() =>
    expect((editor.element() as HTMLElement).innerText.split("\n").filter(Boolean)).toEqual([
      "next draft",
      "/side what is this?",
    ]),
  );
});

it("/side in a thread pop-out starts nothing and keeps the draft", async () => {
  const thread = threadWithHistory("side-popout", 1);
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  const prompt = "/side what is this?";
  useComposerDraftStore.getState().setPrompt(threadRef, prompt);

  expect(await openThreadPopout(threadRef, () => import("./threadPopoutChat"))).toBe(true);
  const popout = threadPopoutWindow(threadRef)!.document;
  const send = await vi.waitFor(() => {
    const button = popout.querySelector<HTMLButtonElement>('button[type="submit"]');
    expect(button?.disabled).toBe(false);
    return button!;
  });
  send.click();

  // The text once went to the thread as an ordinary message.
  await vi.waitFor(() =>
    expect(`${document.body.textContent}${popout.body.textContent}`).toContain(
      "Side chat not started",
    ),
  );
  expect(dispatchedCommands().map((sent) => sent.type)).not.toContain("message.dispatch");
  expect(readComposerDraftPrompt(threadRef)).toBe(prompt);
});

it("returns focus to the pop-out composer when one of its menus closes", async () => {
  const thread = threadWithHistory("menu-focus-popout", 1);
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  using _environment = installFakeEnvironment([thread]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();

  expect(await openThreadPopout(threadRef, () => import("./threadPopoutChat"))).toBe(true);
  const popoutWindow = threadPopoutWindow(threadRef)!;
  const popout = popoutWindow.document;
  const trigger = await vi.waitFor(() => {
    const button = popout.querySelector<HTMLButtonElement>('button[aria-label="GPT-5.4"]');
    expect(button).not.toBeNull();
    return button!;
  });
  // The main window keeps focus on its own field while the user works in the pop-out.
  const mainInput = document.body.appendChild(document.createElement("input"));
  using _mainInput = { [Symbol.dispose]: () => mainInput.remove() };
  mainInput.focus();

  await act(async () => {
    trigger.focus();
    trigger.click();
  });
  await vi.waitFor(() => expect(trigger.getAttribute("aria-expanded")).toBe("true"));
  const PopoutKeyboardEvent = (popoutWindow as typeof window).KeyboardEvent;
  await act(async () => {
    popout.activeElement?.dispatchEvent(
      new PopoutKeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
  });

  await vi.waitFor(() => expect(trigger.getAttribute("aria-expanded")).toBe("false"));
  await vi.waitFor(() =>
    expect(popout.activeElement?.getAttribute("contenteditable")).toBe("true"),
  );
});

it("copies selected Markdown and user context chips in a thread pop-out", async () => {
  const baseThread = threadWithHistory("copy-popout", 1);
  const messageContext = buildMessageContext({
    terminalContexts: [
      {
        id: "term-popout-1",
        threadId: baseThread.id,
        createdAt: "2026-01-01T00:00:00.000Z",
        terminalId: "default",
        terminalLabel: "Terminal 1",
        lineStart: 1,
        lineEnd: 2,
        text: "echo popout-context-ok",
      },
    ],
    reviewComments: [],
    previewAnnotations: [],
  })!;
  const terminalRecord = messageContext.records[0]!;
  const userMessageText = `Check ${formatComposerContextReference(terminalRecord)} please`;
  const firstUserItem = baseThread.items[0]!;
  const thread = {
    ...baseThread,
    items: [
      firstUserItem.type === "user_message"
        ? { ...firstUserItem, text: userMessageText, context: messageContext }
        : firstUserItem,
      ...baseThread.items.slice(1),
    ],
  };
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  using _environment = installFakeEnvironment([thread]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  const answer = `Answer 0 for ${thread.id}.`;
  await expect.element(page.getByText(answer)).toBeVisible();

  expect(await openThreadPopout(threadRef, () => import("./threadPopoutChat"))).toBe(true);
  const popout = threadPopoutWindow(threadRef)!.document;
  const paragraph = await vi.waitFor(() => {
    const match = [...popout.querySelectorAll("p")].find((p) => p.textContent === answer);
    expect(match).toBeDefined();
    return match!;
  });
  const range = popout.createRange();
  range.selectNodeContents(paragraph);
  const selection = popout.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  const clipboardData = new DataTransfer();
  paragraph.dispatchEvent(new ClipboardEvent("copy", { bubbles: true, clipboardData }));

  // The handler once read the main window's selection and left the copy to the browser.
  expect(clipboardData.getData("text/plain")).toBe(answer);

  // Context chips were dropped because the handler read the main window's empty selection.
  window.getSelection()?.removeAllRanges();
  const userParagraph = await vi.waitFor(() => {
    const match = [...popout.querySelectorAll("p")].find(
      (p) => p.textContent?.includes("Check") && p.textContent?.includes("please"),
    );
    expect(match).toBeDefined();
    return match!;
  });
  const userRange = popout.createRange();
  userRange.selectNodeContents(userParagraph);
  selection.removeAllRanges();
  selection.addRange(userRange);
  const userClipboardData = new DataTransfer();
  userParagraph.dispatchEvent(
    new ClipboardEvent("copy", {
      bubbles: true,
      cancelable: true,
      clipboardData: userClipboardData,
    }),
  );

  expect(userClipboardData.getData("text/plain")).toBe(userMessageText);
  expect(
    decodeComposerContextFragment(userClipboardData.getData(COMPOSER_CONTEXT_CLIPBOARD_MIME))
      ?.records,
  ).toEqual([terminalRecord]);
});

it("accepts a suggested prompt when clicking the Tab hint", async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  const thread = threadWithHistory("thread-desktop-suggestion", 1);
  using _environment = installFakeEnvironment([thread], {
    settings: { promptSuggestionsEnabled: true },
  });
  using _suggestion = answerRpc(ORCHESTRATION_V2_WS_METHODS.subscribePromptSuggestion, () =>
    Stream.make({ runId: thread.runs[0]!.id, text: "Run the checks" }).pipe(
      Stream.concat(Stream.never),
    ),
  );
  await page.viewport(1280, 800);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await page.getByRole("button", { name: "Use suggested prompt" }).click();
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toHaveFocus();
  await expect.element(editor).toHaveTextContent("Run the checks");
});

it("shows and accepts a suggested prompt on touch-only iPad and collapsed phone composers", async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  const thread = threadWithHistory("thread-touch-suggestion", 1);
  const runId = thread.runs[0]!.id;
  using _environment = installFakeEnvironment([thread], {
    settings: { promptSuggestionsEnabled: true },
  });
  using _suggestion = answerRpc(ORCHESTRATION_V2_WS_METHODS.subscribePromptSuggestion, () =>
    Stream.make({ runId, text: "Check the touch composer tests" }).pipe(
      Stream.concat(Stream.never),
    ),
  );
  const realMatchMedia = window.matchMedia.bind(window);
  using _touchOnly = vi.spyOn(window, "matchMedia").mockImplementation((query) => {
    if (query === "(any-pointer: fine)" || query === "(pointer: coarse)") {
      return {
        matches: query === "(pointer: coarse)",
        media: query,
        onchange: null,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
      } as MediaQueryList;
    }
    return realMatchMedia(query);
  });
  await page.viewport(390, 844);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });

  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  // Collapsed phone composer surfaces the suggestion before expanding.
  await expect
    .element(page.getByRole("button", { name: "Expand composer" }))
    .toHaveTextContent("Check the touch composer tests");
  await page.getByRole("button", { name: "Expand composer" }).click();
  await page.getByRole("button", { name: "Use suggested prompt" }).click();
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toHaveTextContent("Check the touch composer tests");
  await userEvent.click(editor);
  await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}{Backspace}");
  await vi.waitFor(() => expect(editor.element().textContent).toBe(""));

  // At iPad width with no fine pointer, the expanded composer shows and accepts the suggestion.
  await page.viewport(820, 1180);
  await expect.element(page.getByText(/Check the touch composer tests/)).toBeVisible();
  await page.getByRole("button", { name: "Use suggested prompt" }).click();
  await expect.element(editor).toHaveTextContent("Check the touch composer tests");
});

it("pastes oversized local files as path chips in full access and keeps the limit error otherwise", async () => {
  const thread = threadWithHistory("oversized-local-paste", 1);
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  const editor = page.getByRole("textbox", { name: `Message ${thread.title}`, exact: true });
  await userEvent.click(editor);
  await insertText("extract this OLD please");
  await userEvent.keyboard(
    "{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{Shift>}{ArrowLeft}{ArrowLeft}{ArrowLeft}{/Shift}",
  );

  const archive = new File(["x"], "Fight Night Round 3 (USA).7z", {
    type: "application/x-7z-compressed",
  });
  Object.defineProperty(archive, "size", { value: 51 * 1024 * 1024 });
  const dispatchFilePaste = (files: File[]) => {
    const event = new ClipboardEvent("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", {
      value: {
        types: ["Files", "text/plain"],
        files,
        items: files.map((file) => ({
          kind: "file",
          type: file.type,
          getAsFile: () => file,
          webkitGetAsEntry: () => ({ isDirectory: false }),
        })),
        getData: (format: string) =>
          format === "text/plain" ? files.map((file) => file.name).join("\n") : "",
      },
    });
    editor.element().dispatchEvent(event);
  };

  {
    using _bridge = stubGlobal("desktopBridge", {
      getLocalEnvironmentEnabled: () => true,
      getLocalEnvironmentBootstraps: () => [],
      getPathForFile: (file: File) => `/tmp/${file.name}`,
      getWindowZoomFactor: () => 1,
    });
    await act(() => {
      dispatchFilePaste([archive]);
    });
  }

  await expect
    .element(page.getByRole("button", { name: "Preview /tmp/Fight Night Round 3 (USA).7z" }))
    .toBeVisible();
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({
        type: "message.dispatch",
        text: "extract this [Fight Night Round 3 (USA).7z](/tmp/Fight%20Night%20Round%203%20%28USA%29.7z) please",
      }),
    ),
  );

  // Mixed ordinary-file + oversized local paste mid-prompt keeps both chips together at the caret.
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  await userEvent.click(editor);
  await insertText("check this please");
  await userEvent.keyboard("{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}");
  const note = new File(["hello"], "note.txt", { type: "text/plain" });
  {
    using _bridge = stubGlobal("desktopBridge", {
      getLocalEnvironmentEnabled: () => true,
      getLocalEnvironmentBootstraps: () => [],
      getPathForFile: (file: File) => `/tmp/${file.name}`,
      getWindowZoomFactor: () => 1,
    });
    await act(() => {
      dispatchFilePaste([note, archive]);
    });
  }
  await vi.waitFor(() =>
    expect(readComposerDraftPrompt(threadRef)).toMatch(
      /^check this \[note\.txt\]\(t3-context:\/\/v1\/file\/[^)]+\) \[Fight Night Round 3 \(USA\)\.7z\]\(\/tmp\/Fight%20Night%20Round%203%20%28USA%29\.7z\) please$/,
    ),
  );
  await act(() => {
    useComposerDraftStore.getState().clearComposerContent(threadRef);
  });

  // On a WSL local backend, Windows paths convert before insertion.
  {
    const toLocalBackendPath = vi.fn(async (_backendId: string, windowsPath: string) =>
      windowsPath.replace(/^C:\\Users\\test\\/, "/mnt/c/Users/test/").replaceAll("\\", "/"),
    );
    using _bridge = stubGlobal("desktopBridge", {
      getLocalEnvironmentEnabled: () => true,
      getLocalEnvironmentBootstraps: () => [{ id: "primary", runningDistro: "Ubuntu" }],
      getPathForFile: (file: File) => `C:\\Users\\test\\${file.name}`,
      toLocalBackendPath,
      getWindowZoomFactor: () => 1,
    });
    await act(() => {
      dispatchFilePaste([archive]);
    });
    expect(toLocalBackendPath).toHaveBeenCalledWith(
      "primary",
      "C:\\Users\\test\\Fight Night Round 3 (USA).7z",
    );
    await expect
      .element(
        page.getByRole("button", {
          name: "Preview /mnt/c/Users/test/Fight Night Round 3 (USA).7z",
        }),
      )
      .toBeVisible();
  }

  // Outside full access, the same local file still hits the attachment size limit error.
  await act(() => {
    useComposerDraftStore.getState().clearComposerContent(threadRef);
    useComposerDraftStore.getState().setRuntimeMode(threadRef, "approval-required");
  });
  {
    using _bridge = stubGlobal("desktopBridge", {
      getLocalEnvironmentEnabled: () => true,
      getLocalEnvironmentBootstraps: () => [],
      getPathForFile: (file: File) => `/tmp/${file.name}`,
      getWindowZoomFactor: () => 1,
    });
    await act(() => {
      dispatchFilePaste([archive]);
    });
  }
  await expect.element(page.getByText(/exceeds the .* attachment limit\./)).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Preview /tmp/Fight Night Round 3 (USA).7z" }))
    .not.toBeInTheDocument();
});

it("opening the right panel keeps the chat on screen", async () => {
  const thread = threadWithHistory("thread-panel", 1);
  using _environment = installFakeEnvironment([thread]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  await page.viewport(1400, 900);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();

  act(() => useRightPanelStore.getState().open(scopeThreadRef(ENVIRONMENT_ID, thread.id), "diff"));

  // The chat once rendered forever here, and the app's error screen replaced both.
  await vi.waitFor(() =>
    expect(document.querySelector("[data-active-tab='true']")).toHaveTextContent("Diff"),
  );
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
});

it("leaves a deleted thread's link when the environment has no other threads", async () => {
  const deleted = { ...threadWithHistory("thread-deleted", 1), deleted: true as const };
  using _environment = installFakeEnvironment([deleted]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  await page.viewport(1400, 900);
  const deletedPath = `/${ENVIRONMENT_ID}/${deleted.id}`;
  const router = getRouter(createMemoryHistory({ initialEntries: [deletedPath] }));
  await router.load();
  const leftDeletedThread = new Promise<string>((resolve) => {
    const unsubscribe = router.history.subscribe(() => {
      if (router.history.location.pathname === deletedPath) return;
      unsubscribe();
      resolve(router.history.location.pathname);
    });
  });
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });

  expect(await leftDeletedThread).toBe("/");
});

it("a delegated thread names its source by the environment's current name in both places", async () => {
  // The source was renamed after it delegated, and this client is connected to it.
  const delegated = {
    ...threadWithHistory("thread-delegated", 1),
    linkOrigin: { sessionId: "session-source", label: "T3 Code · old-name", access: "full-access" },
    delegatedFrom: {
      environmentId: ENVIRONMENT_ID,
      threadId: ThreadId.make("parent"),
      title: "Parent",
    },
  } as const;
  using _environment = installFakeEnvironment([delegated]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  await page.viewport(1400, 900);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${delegated.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });

  await expect.element(page.getByText("Subagent of")).toBeVisible();
  await expect
    .element(page.getByText(/^From /), { timeout: 5_000 })
    .toHaveTextContent("From Render scenarios");
});

it("a sent message keeps its prompt in the saved draft until its file finishes uploading", async () => {
  const thread = threadWithHistory("thread-56383", 1);
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  using _mint = answerRpc(WS_METHODS.attachmentsCreateUploadUrl, () =>
    Effect.succeed({ attachmentId: "upload-1", relativeUrl: "/upload", expiresAt: 0 }),
  );
  // The upload never finishes, as on a slow link when the page reloads.
  using _send = vi.spyOn(XMLHttpRequest.prototype, "send").mockImplementation(() => {});
  const editor = page.getByTestId("composer-editor");
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  await userEvent.click(editor);
  const input = document.querySelector<HTMLInputElement>(
    'form[data-chat-composer-form] input[type="file"]',
  );
  const files = new DataTransfer();
  files.items.add(new File(["step 1 took 9s\n"], "build.log", { type: "text/plain" }));
  input!.files = files.files;
  input!.dispatchEvent(new Event("change", { bubbles: true }));
  await expect.element(page.getByText("build.log").first()).toBeVisible();

  await userEvent.click(editor);
  await insertText("Summarise the slowest steps");
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByText("Sending…").first()).toBeVisible();

  expect(dispatchedCommands().map((sent) => sent.type)).not.toContain("message.dispatch");
  // The composer is empty again; a reload must still bring back the unsent prompt.
  expect(readComposerDraftPrompt(threadRef)).toBe("");
  window.dispatchEvent(new Event("beforeunload"));
  await useComposerDraftStore.persist.rehydrate();
  expect(readComposerDraftPrompt(threadRef)).toContain("Summarise the slowest steps");
});

it("recovers a saved voice recording from IndexedDB when reloaded mid-upload", async () => {
  const thread = threadWithHistory("thread-voice-reload", 1);
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  const recording = new File([new Uint8Array(32_044)], "recording-1700000000000.wav", {
    type: "audio/wav",
  });
  saveVoiceRecording(recording);
  using _cleanup = { [Symbol.dispose]: () => forgetVoiceRecording(recording.name) };
  await vi.waitFor(async () =>
    expect(
      await readVoiceRecording({ name: recording.name, sizeBytes: recording.size }),
    ).not.toBeNull(),
  );

  useComposerDraftStore.getState().addFiles(threadRef, [
    {
      type: "file",
      id: "voice-reload-1",
      name: recording.name,
      mimeType: "audio/wav",
      sizeBytes: recording.size,
      file: recording,
    },
  ]);
  window.dispatchEvent(new Event("beforeunload"));
  await useComposerDraftStore.persist.rehydrate();
  const hydrated = useComposerDraftStore.getState().getComposerDraft(threadRef)?.files[0];
  expect(hydrated && composerFileNeedsReattach(hydrated)).toBe(true);

  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  using _uploads = acceptAttachmentUploads();
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();

  await vi.waitFor(() => {
    const recovered = useComposerDraftStore.getState().getComposerDraft(threadRef)?.files[0];
    expect(recovered?.file).toBeInstanceOf(File);
    expect(recovered?.uploadedAttachmentId).toBe("upload-1");
  });
  await expect.element(page.getByText("Attach again")).not.toBeInTheDocument();
});

// regression: #57058 clicking the open thread's sidebar row again left focus on the row
it("clicking the open thread's sidebar row again keeps the composer ready to type", async () => {
  await page.viewport(1400, 900);
  const alpha = threadWithHistory("refocus-alpha", 1);
  const beta = threadWithHistory("refocus-beta", 1);
  using _environment = installFakeEnvironment([alpha, beta]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${alpha.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  const betaKey = scopedThreadKey(scopeThreadRef(ENVIRONMENT_ID, beta.id));
  const betaRow = page.elementLocator(
    await vi.waitFor(() => {
      const row = document.querySelector<HTMLElement>(
        `[role="button"][data-sidebar-row="${betaKey}"]`,
      );
      expect(row).not.toBeNull();
      return row!;
    }),
  );
  await expect.element(betaRow).toBeVisible();

  await userEvent.click(betaRow);
  await vi.waitFor(() => expect(router.state.location.pathname).toContain(beta.id));
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toHaveFocus();

  await userEvent.click(betaRow);
  await expect.element(editor).toHaveFocus();
});

it("F2 right after clicking the open thread's sidebar row still starts its rename", async () => {
  await page.viewport(1400, 900);
  const alpha = threadWithHistory("rename-alpha", 1);
  const beta = threadWithHistory("rename-beta", 1);
  using _environment = installFakeEnvironment([alpha, beta]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${beta.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  const betaKey = scopedThreadKey(scopeThreadRef(ENVIRONMENT_ID, beta.id));
  const betaRow = page.elementLocator(
    await vi.waitFor(() => {
      const row = document.querySelector<HTMLElement>(
        `[role="button"][data-sidebar-row="${betaKey}"]`,
      );
      expect(row).not.toBeNull();
      return row!;
    }),
  );
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toHaveFocus();

  await userEvent.click(betaRow);
  await expect.element(editor).toHaveFocus();
  const focusedKeys: string[] = [];
  const recordKey = (event: Event) => {
    if (event instanceof KeyboardEvent) focusedKeys.push(event.key);
  };
  editor.element().addEventListener("keydown", recordKey);
  await userEvent.keyboard("{F2}");
  editor.element().removeEventListener("keydown", recordKey);
  await vi.waitFor(() =>
    expect(document.querySelector(`[data-sidebar-row="${betaKey}"] input`)).toHaveFocus(),
  );
  // The focused surface (a terminal, when one has focus) must not also receive the F2.
  expect(focusedKeys).toEqual([]);
});

it("/fork in an embedded side chat forks from its last completed response", async () => {
  await page.viewport(1400, 900);
  const parent = threadWithHistory("parent-fork", 1);
  const sideChat = { ...threadWithHistory("side-fork", 1), sideChatOf: parent.id };
  const parentRef = scopeThreadRef(ENVIRONMENT_ID, parent.id);
  const sideChatRef = scopeThreadRef(ENVIRONMENT_ID, sideChat.id);
  using _environment = installFakeEnvironment([parent, sideChat], { acceptCommands: true });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${parent.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByText(`Answer 0 for ${parent.id}.`)).toBeVisible();
  act(() => useRightPanelStore.getState().openThread(parentRef, sideChat.id));
  await expect.element(page.getByText(`Answer 0 for ${sideChat.id}.`)).toBeVisible();

  const sideEditor = page.getByTestId("side-thread-pane").getByTestId("composer-editor");
  await userEvent.click(sideEditor);
  await insertText("/fork");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => {
    expect(
      dispatchedCommands().find((command) => command.type === "thread.fork"),
      "side chat /fork dispatches thread.fork",
    ).toEqual(
      expect.objectContaining({
        sourceThreadId: sideChat.id,
        sourcePoint: { type: "run", runId: sideChat.runs[0]!.id },
      }),
    );
  });
  await expect
    .element(page.getByRole("textbox", { name: `Message ${sideChat.title} fork`, exact: true }))
    .toBeVisible();
  expect(readComposerDraftPrompt(sideChatRef)).toBe("");
});

const refOf = (threadId: string): ScopedThreadRef => ({
  environmentId: ENVIRONMENT_ID,
  threadId: ThreadId.make(threadId),
});
const paneOf = (id: string, threadId: string): SplitNode => ({
  kind: "pane",
  id,
  threadRef: refOf(threadId),
});
/** Pane "left" beside pane "right", with "left" focused. */
const sideBySide = (
  left: string,
  right: string,
  direction: "row" | "column" = "row",
): SplitLayout => ({
  root: {
    kind: "split",
    direction,
    sizes: [0.5, 0.5],
    children: [paneOf("left", left), paneOf("right", right)],
  },
  focusedPaneId: "left",
});

const pane = (id: string) => page.getByTestId(`split-pane-${id}`);
const paneElement = (id: string) => pane(id).element();
const paneStatus = (id: string) => pane(id).getByTestId("split-pane-status");
const closeButton = (id: string) => pane(id).getByRole("button", { name: "Close pane" });
const panes = () => document.querySelectorAll('[data-testid^="split-pane-"]');
const storedLayout = (): SplitLayout =>
  JSON.parse(sessionStorage.getItem(SPLIT_LAYOUT_STORAGE_KEY) ?? "null") as SplitLayout;
const storedSizes = () => {
  const { root } = storedLayout();
  return root.kind === "split" ? root.sizes : [];
};

/** Opens the app on `threads[0]`, as a window that finds `stored` in its session storage. */
async function openSplitView(
  threads: ReadonlyArray<FakeThread>,
  stored: SplitLayout | string,
  options?: Parameters<typeof installFakeEnvironment>[1],
) {
  await using stack = new AsyncDisposableStack();
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  stack.defer(async () => {
    useSplitViewStore.setState({ layout: null, closing: null, zoomed: false });
    useRightPanelStore.setState(useRightPanelStore.getInitialState());
    sessionStorage.removeItem(SPLIT_LAYOUT_STORAGE_KEY);
    localStorage.removeItem(SPLIT_LAYOUT_STORAGE_KEY);
    await page.viewport(viewport.width, viewport.height);
  });
  await page.viewport(1400, 1000);
  // Pane geometry needs the app's styles, which the tests above run without.
  const styles = stack.adopt(document.createElement("style"), (element) => element.remove());
  styles.textContent = appStyles;
  document.head.append(styles);
  stack.use(installFakeEnvironment(threads, options));
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  localStorage.removeItem(SPLIT_LAYOUT_STORAGE_KEY);
  sessionStorage.setItem(
    SPLIT_LAYOUT_STORAGE_KEY,
    typeof stored === "string" ? stored : JSON.stringify(stored),
  );
  useSplitViewStore.setState({ layout: readStoredSplitLayout() });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${threads[0]!.id}`] }),
  );
  await router.load();
  stack.defer(startWorkspaceFocus(router));
  stack.use(await render(<AppRoot router={router} />, { router: false }));
  const opened = stack.move();
  return {
    pathname: () => router.state.location.pathname,
    router,
    [Symbol.asyncDispose]: () => opened.disposeAsync(),
  };
}

const pathOf = (thread: FakeThread) => `/${ENVIRONMENT_ID}/${thread.id}`;

function withPendingApproval(thread: FakeThread): FakeThread {
  const requestId = RuntimeRequestId.make(`${thread.id}-approval`);
  const nodeId = NodeId.make(`${thread.id}-approval`);
  const at = DateTime.makeUnsafe("2026-03-17T19:12:28.000Z");
  return {
    ...thread,
    runtimeRequests: [
      {
        id: requestId,
        nodeId,
        providerTurnId: null,
        nativeRequestRef: null,
        kind: "command",
        status: "pending",
        responseCapability: { type: "live", providerSessionId: ProviderSessionId.make("session") },
        createdAt: at,
        resolvedAt: null,
      },
    ],
    items: [
      ...thread.items,
      {
        id: TurnItemId.make(`${thread.id}-approval`),
        threadId: thread.id,
        runId: thread.runs[0]!.id,
        nodeId,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 100,
        status: "running",
        title: null,
        startedAt: at,
        completedAt: null,
        updatedAt: at,
        type: "approval_request",
        requestId,
        requestKind: "command",
        prompt: "git push",
      },
    ],
  };
}

const withAnswer = (thread: FakeThread, text: string): FakeThread => ({
  ...thread,
  items: thread.items.map((item) => (item.type === "assistant_message" ? { ...item, text } : item)),
});

/** Drags `divider` along its branch, as a pointer would. */
function dragDivider(divider: Element, direction: "row" | "column", distance: number) {
  const container = divider.parentElement!;
  const from = divider.getBoundingClientRect();
  const within = container.getBoundingClientRect();
  const x = from.x + from.width / 2 - within.x;
  const y = from.y + from.height / 2 - within.y;
  return userEvent.dragAndDrop(divider, container, {
    targetPosition: direction === "row" ? { x: x + distance, y } : { x, y: y + distance },
  });
}

it("split view: shows each stored pane's thread, and follows the route between panes and into them", async () => {
  const [left, right, third] = ["both-left", "both-right", "both-third"].map((name) =>
    threadWithHistory(name, 1),
  ) as [FakeThread, FakeThread, FakeThread];
  await using app = await openSplitView([left, right, third], sideBySide(left.id, right.id));

  await expect.element(page.getByText("Answer 0 for both-left.")).toBeVisible();
  await expect.element(page.getByText("Answer 0 for both-right.")).toBeVisible();
  await expect.element(pane("left").getByText(left.title).first()).toBeVisible();
  await expect.element(pane("right").getByText(right.title).first()).toBeVisible();
  expect(paneElement("left").querySelector("[data-chat-header]")).not.toBeNull();
  expect(paneElement("left").querySelector("[data-side-chat-pane]")).toBeNull();
  expect(paneElement("right").querySelector("[data-chat-header]")).toBeNull();
  expect(paneElement("right").querySelector("[data-side-chat-pane]")).not.toBeNull();

  // A click on plain message text focuses its pane.
  await page.getByText("Answer 0 for both-right.").click();
  await vi.waitFor(() => expect(app.pathname()).toBe(pathOf(right)));
  await vi.waitFor(() =>
    expect(paneElement("right").querySelector("[data-chat-header]")).not.toBeNull(),
  );
  await expect.element(pane("left").getByText("Answer 0 for both-left.")).toBeVisible();
  await vi.waitFor(() => expect(storedLayout().focusedPaneId).toBe("right"));

  // The title is the way in without a pointer.
  await pane("left").getByRole("button", { name: left.title, exact: true }).click();
  await vi.waitFor(() => expect(app.pathname()).toBe(pathOf(left)));

  // Any other navigation puts the thread in the focused pane, or moves to the pane it is in.
  await app.router.navigate({ href: pathOf(third) });
  await expect.element(pane("left").getByText("Answer 0 for both-third.")).toBeVisible();
  await expect.element(pane("right").getByText("Answer 0 for both-right.")).toBeVisible();
  expect(page.getByText("Answer 0 for both-left.").query()).toBeNull();
  await app.router.navigate({ href: pathOf(right) });
  await vi.waitFor(() => expect(storedLayout().focusedPaneId).toBe("right"));
  expect(panes()).toHaveLength(2);
});

it("split view: answers an unfocused pane's approval on the first click, and later keys stay in the focused thread", async () => {
  const left = threadWithHistory("approve-left", 1);
  const answered = threadWithHistory("approve-right", 1);
  const right = withPendingApproval(answered);
  await using app = await openSplitView([left, right], sideBySide(left.id, right.id), {
    acceptCommands: true,
  });
  await expect.element(page.getByText("Answer 0 for approve-left.")).toBeVisible();
  await expect.element(paneStatus("right")).toHaveTextContent("Approval");
  expect(paneElement("right").querySelector(".ring-warning")).not.toBeNull();
  expect(paneElement("left").querySelector(".ring-warning")).toBeNull();

  await pane("left").getByTestId("composer-editor").click();
  await userEvent.keyboard("half a ");

  const approve = pane("right").getByRole("button", { name: "Approve", exact: true });
  await approve.click();

  await vi.waitFor(() =>
    expect(
      dispatchedCommands().filter((command) => command.type === "runtime-request.respond"),
    ).toEqual([expect.objectContaining({ threadId: right.id, decision: "accept" })]),
  );
  updateServedThread(answered);
  await expect.element(approve).not.toBeInTheDocument();
  await expect.element(pane("left").getByTestId("composer-editor")).toHaveFocus();

  await userEvent.keyboard("sentence{Enter}");
  await vi.waitFor(() =>
    expect(dispatchedCommands().filter((command) => command.type === "message.dispatch")).toEqual([
      expect.objectContaining({ threadId: left.id, text: "half a sentence" }),
    ]),
  );
  expect(readComposerDraftPrompt(refOf(right.id))).toBe("");
  expect(app.pathname()).toBe(pathOf(left));
});

it("split view: typing where code left the caret focuses that pane without losing a key", async () => {
  const left = threadWithHistory("caret-left", 1);
  const right = threadWithHistory("caret-right", 1);
  await using app = await openSplitView([left, right], sideBySide(left.id, right.id));
  await expect.element(page.getByText(`Answer 0 for ${right.id}.`)).toBeVisible();
  (pane("right").getByTestId("composer-editor").element() as HTMLElement).focus();

  await userEvent.keyboard("to the right");

  await vi.waitFor(() => expect(app.pathname()).toBe(pathOf(right)));
  await vi.waitFor(() => expect(readComposerDraftPrompt(refOf(right.id))).toBe("to the right"));
  expect(readComposerDraftPrompt(refOf(left.id))).toBe("");
});

it.each(["click", "tab"] as const)(
  "split view: entering an unfocused composer by %s keeps its draft and types into that thread",
  async (entry) => {
    const left = threadWithHistory(`type-left-${entry}`, 1);
    const right = threadWithHistory(`type-right-${entry}`, 1);
    await using app = await openSplitView([left, right], sideBySide(left.id, right.id));
    const editor = () => pane("right").getByTestId("composer-editor");
    useComposerDraftStore.getState().setPrompt(refOf(right.id), "kept ");
    await expect.element(page.getByText(`Answer 0 for ${right.id}.`)).toBeVisible();
    await userEvent.click(pane("left").getByTestId("composer-editor"));
    await userEvent.keyboard("left draft");

    if (entry === "click") {
      await editor().click();
    } else {
      // The control before the editor in tab order, so Tab lands in the editor itself.
      const stops = [
        ...paneElement("right").querySelectorAll<HTMLElement>(
          'button:not(:disabled), a[href], [contenteditable="true"]',
        ),
      ].filter((element) => element.tabIndex >= 0 && element.checkVisibility());
      stops[stops.indexOf(editor().element() as HTMLElement) - 1]!.focus();
      await userEvent.tab();
    }
    await userEvent.keyboard("first");
    await vi.waitFor(() => expect(app.pathname()).toBe(pathOf(right)));
    await vi.waitFor(() =>
      expect(paneElement("right").querySelector("[data-chat-header]")).not.toBeNull(),
    );
    await vi.waitFor(() =>
      expect(paneElement("right").contains(document.activeElement)).toBe(true),
    );
    await userEvent.keyboard(" second");

    await vi.waitFor(() =>
      expect(readComposerDraftPrompt(refOf(right.id))).toBe("kept first second"),
    );
    await expect.element(editor()).toHaveTextContent("kept first second");
    expect(readComposerDraftPrompt(refOf(left.id))).toBe("left draft");
    await expect
      .element(pane("left").getByTestId("composer-editor"))
      .toHaveTextContent("left draft");
  },
);

it("split view: shows neither the title nor the messages of a thread the tag filter hides", async () => {
  const left = threadWithHistory("hidden-left", 1);
  const right = { ...threadWithHistory("hidden-right", 1), tags: ["private"] };
  await using app = await openSplitView([left, right], sideBySide(left.id, right.id), {
    settings: { hiddenThreadTags: ["private"], hideTaggedThreads: true },
  });
  await expect.element(page.getByText("Answer 0 for hidden-left.")).toBeVisible();
  await expect.element(pane("right").getByText("This thread is no longer there.")).toBeVisible();
  expect(document.body.textContent).not.toContain(right.title);
  expect(document.body.textContent).not.toContain("Answer 0 for hidden-right.");
  await pane("right").getByText("This thread is no longer there.").click();
  expect(app.pathname()).toBe(pathOf(left));
});

it("split view: shows a pane whose thread is gone as gone", async () => {
  const left = threadWithHistory("gone-left", 1);
  await using _app = await openSplitView([left], sideBySide(left.id, "gone-right"));
  await expect.element(page.getByText("Answer 0 for gone-left.")).toBeVisible();
  await expect.element(pane("right").getByText("This thread is no longer there.")).toBeVisible();
  await closeButton("right").click();
  await vi.waitFor(() => expect(panes()).toHaveLength(0));
  await expect.element(page.getByText("Answer 0 for gone-left.")).toBeVisible();
});

const row = (focusedPaneId: string, ...children: ReadonlyArray<SplitNode>): SplitLayout => ({
  root: {
    kind: "split",
    direction: "row",
    sizes: children.map(() => 1 / children.length),
    children,
  },
  focusedPaneId,
});
const emptyPane = (id: string): SplitNode => ({ kind: "pane", id, threadRef: null });
const shownThreads = () =>
  splitPanes(storedLayout()).map((shown) => shown.threadRef?.threadId ?? null);

it("split view: closing the focused pane moves to the one that took its space, down to the single view", async () => {
  const [a, b, c] = ["close-a", "close-b", "close-c"].map((name) => threadWithHistory(name, 1)) as [
    FakeThread,
    FakeThread,
    FakeThread,
  ];
  await using app = await openSplitView(
    [b, a, c],
    row("b", paneOf("a", a.id), paneOf("b", b.id), paneOf("c", c.id)),
  );
  await expect.element(page.getByText("Answer 0 for close-b.")).toBeVisible();

  await closeButton("b").click();
  await vi.waitFor(() => expect(app.pathname()).toBe(pathOf(a)));
  await vi.waitFor(() => expect(shownThreads()).toEqual([a.id, c.id]));
  await expect.element(pane("a").getByText("Answer 0 for close-a.")).toBeVisible();
  await expect.element(pane("c").getByText("Answer 0 for close-c.")).toBeVisible();

  await closeButton("a").click();
  await vi.waitFor(() => expect(app.pathname()).toBe(pathOf(c)));
  await vi.waitFor(() => expect(panes()).toHaveLength(0));
  await expect.element(page.getByText("Answer 0 for close-c.")).toBeVisible();
  expect(shownThreads()).toEqual([c.id]);
});

it("split view: closing the focused pane passes over empty panes, and keeps the last thread", async () => {
  const [a, b] = ["pass-a", "pass-b"].map((name) => threadWithHistory(name, 1)) as [
    FakeThread,
    FakeThread,
  ];
  await using app = await openSplitView(
    [a, b],
    row("a", paneOf("a", a.id), emptyPane("empty"), paneOf("b", b.id)),
  );
  await expect.element(page.getByText("Answer 0 for pass-a.")).toBeVisible();
  await closeButton("a").click();
  await vi.waitFor(() => expect(app.pathname()).toBe(pathOf(b)));
  await vi.waitFor(() => expect(shownThreads()).toEqual([null, b.id]));

  await closeButton("b").click();
  await vi.waitFor(() => expect(panes()).toHaveLength(0));
  expect(app.pathname()).toBe(pathOf(b));
  await expect.element(page.getByText("Answer 0 for pass-b.")).toBeVisible();
});

it("split view: splitting adds a pane that offers other recent threads, and picking one opens it there", async () => {
  const [left, other] = ["pick-left", "pick-other"].map((name) => threadWithHistory(name, 1)) as [
    FakeThread,
    FakeThread,
  ];
  const archived: FakeThread = { ...threadWithHistory("pick-archived", 1), archived: true };
  const hidden = { ...threadWithHistory("pick-hidden", 1), tags: ["private"] };
  await using app = await openSplitView(
    [left, other, archived, hidden],
    { root: paneOf("left", left.id), focusedPaneId: "left" },
    { settings: { hiddenThreadTags: ["private"], hideTaggedThreads: true } },
  );
  await expect.element(page.getByText("Answer 0 for pick-left.")).toBeVisible();
  expect(panes()).toHaveLength(0);

  await userEvent.click(page.getByTestId("composer-editor"));
  await userEvent.keyboard("{Control>}\\{/Control}");
  const picker = page.getByRole("region", { name: "Pick a thread for this pane" });
  const choice = picker.getByRole("listitem").getByRole("button");
  await expect.element(choice).toHaveFocus();
  await expect.element(choice.getByText(other.title)).toBeVisible();
  expect(app.pathname()).toBe(pathOf(left));
  expect([other, archived, hidden].map((thread) => canOpenInSplit(refOf(thread.id)))).toEqual([
    true,
    false,
    false,
  ]);

  await choice.click();
  await vi.waitFor(() => expect(app.pathname()).toBe(pathOf(other)));
  await vi.waitFor(() => expect(shownThreads()).toEqual([left.id, other.id]));
  await expect.element(page.getByText("Answer 0 for pick-other.")).toBeVisible();
  await expect.element(page.getByText("Answer 0 for pick-left.")).toBeVisible();
});

it("split view: explains why it will not split at six panes or without room", async () => {
  const threads = ["a", "b", "c", "d", "e", "f"].map((name) => threadWithHistory(`cap-${name}`, 1));
  const [a, b, c, d, e, f] = threads.map((thread) => paneOf(thread.id, thread.id)) as [
    SplitNode,
    SplitNode,
    SplitNode,
    SplitNode,
    SplitNode,
    SplitNode,
  ];
  const column = (...children: ReadonlyArray<SplitNode>): SplitNode => ({
    kind: "split",
    direction: "column",
    sizes: children.map(() => 1),
    children,
  });
  await using _app = await openSplitView(
    threads,
    row("cap-a", column(a, b), column(c, d), column(e, f)),
  );
  await expect.element(page.getByText("Answer 0 for cap-a.")).toBeVisible();
  await pane("cap-a").getByRole("button", { name: "Split down" }).click();
  await expect
    .element(page.getByText("Six panes is the limit. Close one to open another."))
    .toBeVisible();
  expect(panes()).toHaveLength(6);

  await closeButton("cap-f").click();
  await vi.waitFor(() => expect(panes()).toHaveLength(5));
  splitContainer().style.maxHeight = "500px";
  await pane("cap-a").getByRole("button", { name: "Split down" }).click();
  await expect
    .element(
      page.getByText("There isn't room for another pane. Make the window bigger or close a pane."),
    )
    .toBeVisible();
  expect(panes()).toHaveLength(5);
});

const splitContainer = () => document.querySelector<HTMLElement>("[data-split-view-container]")!;

it("split view: a window too small for the panes shows the focused one and chips, and restores them all", async () => {
  const left = threadWithHistory("narrow-left", 1);
  const right = withPendingApproval(threadWithHistory("narrow-right", 1));
  await using app = await openSplitView([left, right], sideBySide(left.id, right.id));
  await expect.element(page.getByText("Answer 0 for narrow-right.")).toBeVisible();
  const composer = paneElement("left").querySelector('[data-testid="composer-editor"]');
  const before = storedLayout();

  splitContainer().style.maxWidth = "500px";
  const chips = page.getByRole("navigation", { name: "Other panes" });
  const chip = chips.getByRole("button", { name: /^Thread narrow-right/ });
  await expect.element(chip.getByText("Approval")).toBeVisible();
  await vi.waitFor(() => expect(panes()).toHaveLength(1));
  expect(paneElement("left").querySelector('[data-testid="composer-editor"]')).toBe(composer);

  splitContainer().style.maxWidth = "";
  await expect.element(page.getByText("Answer 0 for narrow-right.")).toBeVisible();
  expect(chips.query()).toBeNull();
  expect(paneElement("left").querySelector('[data-testid="composer-editor"]')).toBe(composer);
  expect(storedLayout()).toEqual(before);

  splitContainer().style.maxWidth = "500px";
  await chip.click();
  await vi.waitFor(() => expect(app.pathname()).toBe(pathOf(right)));
  await expect.element(pane("right").getByText("Answer 0 for narrow-right.")).toBeVisible();
});

it("split view: zoom shows one pane with the others as chips, follows the focus, and ends on a split", async () => {
  const [left, right] = ["zoom-left", "zoom-right"].map((name) => threadWithHistory(name, 1)) as [
    FakeThread,
    FakeThread,
  ];
  await using app = await openSplitView([left, right], sideBySide(left.id, right.id));
  await expect.element(page.getByText("Answer 0 for zoom-right.")).toBeVisible();
  const before = storedLayout();
  const chips = page.getByRole("navigation", { name: "Other panes" });

  await userEvent.click(page.getByTestId("composer-editor").first());
  await userEvent.keyboard("{Control>}{Alt>}0{/Alt}{/Control}");
  await vi.waitFor(() => expect(panes()).toHaveLength(1));
  await chips.getByRole("button", { name: /zoom-right/ }).click();
  await vi.waitFor(() => expect(app.pathname()).toBe(pathOf(right)));
  await expect.element(pane("right").getByText("Answer 0 for zoom-right.")).toBeVisible();
  expect(panes()).toHaveLength(1);

  await pane("right").getByRole("button", { name: "Show all panes" }).click();
  await vi.waitFor(() => expect(panes()).toHaveLength(2));
  expect(storedLayout().root).toEqual(before.root);

  await pane("left").getByRole("button", { name: "Zoom pane" }).click();
  await vi.waitFor(() => expect(app.pathname()).toBe(pathOf(left)));
  await vi.waitFor(() => expect(panes()).toHaveLength(1));
  await pane("left").getByRole("button", { name: "Split right" }).click();
  await vi.waitFor(() => expect(panes()).toHaveLength(3));
});

it("split view: a new thread started from an empty pane opens in that pane", async () => {
  const left = threadWithHistory("new-left", 1);
  const sent = threadWithHistory("new-sent", 1);
  await using app = await openSplitView(
    [left, sent],
    row("left", paneOf("left", left.id), emptyPane("empty")),
  );
  const picker = page.getByRole("region", { name: "Pick a thread for this pane" });
  await picker.getByRole("button", { name: "New thread" }).click();
  await vi.waitFor(() => expect(app.pathname()).toMatch(/^\/draft\//));
  await vi.waitFor(() => expect(storedLayout().focusedPaneId).toBe("empty"));
  // Sending replaces the draft's route with its thread's.
  await app.router.navigate({ href: pathOf(sent), replace: true });
  await vi.waitFor(() => expect(shownThreads()).toEqual([left.id, sent.id]));
});

it("split view: keeps the panes while the focused thread is in its own window", async () => {
  const [left, right] = ["popped-left", "popped-right"].map((name) =>
    threadWithHistory(name, 1),
  ) as [FakeThread, FakeThread];
  await using app = await openSplitView([left, right], sideBySide(left.id, right.id));
  await expect.element(page.getByText("Answer 0 for popped-right.")).toBeVisible();

  expect(await openThreadPopout(refOf(left.id), () => import("./threadPopoutChat"))).toBe(true);
  using _popout = { [Symbol.dispose]: () => closeThreadPopout(refOf(left.id)) };
  await expect.element(pane("left").getByText("This thread is in its own window")).toBeVisible();
  await expect.element(pane("left").getByText(left.title)).toBeVisible();
  await expect.element(pane("right").getByText("Answer 0 for popped-right.")).toBeVisible();

  await closeButton("left").click();
  await vi.waitFor(() => expect(app.pathname()).toBe(pathOf(right)));
  await vi.waitFor(() => expect(panes()).toHaveLength(0));
});

it("split view: keeps this window's layout when another window stores its own", async () => {
  const left = threadWithHistory("windows-left", 1);
  const right = threadWithHistory("windows-right", 1);
  await using _app = await openSplitView([left, right], sideBySide(left.id, right.id));
  await expect.element(page.getByText("Answer 0 for windows-right.")).toBeVisible();
  const other = JSON.stringify(sideBySide("elsewhere", left.id, "column"));
  localStorage.setItem(SPLIT_LAYOUT_STORAGE_KEY, other);
  window.dispatchEvent(
    new StorageEvent("storage", {
      key: SPLIT_LAYOUT_STORAGE_KEY,
      newValue: other,
      storageArea: localStorage,
    }),
  );
  await pane("right").getByRole("button", { name: right.title, exact: true }).click();
  await vi.waitFor(() => expect(storedLayout().focusedPaneId).toBe("right"));
  expect(storedLayout()).toEqual({ ...sideBySide(left.id, right.id), focusedPaneId: "right" });
});

it("split view: opens the single thread view on a malformed stored layout", async () => {
  const thread = threadWithHistory("malformed", 1);
  await using _app = await openSplitView([thread], '{"root":1}');
  await expect.element(page.getByText("Answer 0 for malformed.")).toBeVisible();
  expect(panes()).toHaveLength(0);
});

it.each([
  { direction: "row", minimum: 320 },
  { direction: "column", minimum: 180 },
] as const)(
  "split view: dragging a $direction divider resizes both panes down to the minimum",
  async ({ direction, minimum }) => {
    const left = threadWithHistory(`drag-first-${direction}`, 1);
    const right = threadWithHistory(`drag-second-${direction}`, 1);
    await using _app = await openSplitView([left, right], sideBySide(left.id, right.id, direction));
    await expect.element(page.getByText(`Answer 0 for ${left.id}.`)).toBeVisible();
    const divider = page.getByRole("separator", { name: "Resize panes" });
    const container = divider.element().parentElement!;
    container.style.flex = "none";
    container.style[direction === "row" ? "width" : "height"] = "1000px";

    const dragBy = (distance: number) => dragDivider(divider.element(), direction, distance);
    await dragBy(100);
    await vi.waitFor(() => expect(storedSizes()[0]).toBeCloseTo(0.6, 3));
    expect(storedSizes()[1]).toBeCloseTo(0.4, 3);
    await dragBy(350);
    await vi.waitFor(() => expect(storedSizes()[1]).toBeCloseTo(minimum / 1000, 3));

    await divider.dblClick();
    await vi.waitFor(() => expect(storedSizes()).toEqual([0.5, 0.5]));
  },
);

it("split view: a file link in an unfocused pane focuses it with the file open", async () => {
  const left = threadWithHistory("link-left", 1);
  const right = withAnswer(
    threadWithHistory("link-right", 1),
    "See [the sidebar](/workspace/render/src/Sidebar.tsx).",
  );
  useRightPanelStore.getState().open(refOf(right.id), "diff");
  await using app = await openSplitView([left, right], sideBySide(left.id, right.id));
  const link = pane("right").getByText("the sidebar");
  await expect.element(link).toBeVisible();
  // Neither a panel that was already open nor one the app updates by itself is the user's action.
  useRightPanelStore
    .getState()
    .openPullRequest(
      refOf(right.id),
      { projectId: PROJECT_ID, repository: "acme/app", number: 1 },
      true,
    );
  await act(async () => {});
  expect(app.pathname()).toBe(pathOf(left));

  await link.click();

  await vi.waitFor(() => expect(app.pathname()).toBe(pathOf(right)));
  // The pane is too narrow for the panel beside its chat, so the panel opens over it.
  await expect
    .element(page.getByRole("dialog").getByRole("button", { name: "Sidebar.tsx", exact: true }))
    .toBeVisible();
});

const answerTerminalOpen = (opened: (input: unknown) => void = () => {}) =>
  answerRpc(
    WS_METHODS.terminalOpen,
    (input: { readonly threadId: string; readonly terminalId: string; readonly cwd: string }) => {
      opened(input);
      return Effect.succeed({
        threadId: input.threadId,
        terminalId: input.terminalId,
        cwd: input.cwd,
        worktreePath: null,
        status: "running",
        pid: 1,
        history: "",
        exitCode: null,
        exitSignal: null,
        label: "sh",
        updatedAt: "2026-03-17T19:12:28.000Z",
      });
    },
  );

it.each([
  "shortcut",
  "shortcut with a panel",
  "shortcut with a panel over the chat",
  "palette",
  "close shortcut",
  "close shortcut on a touch device",
  "close shortcut on a touch device down to one pane",
  "close button",
] as const)(
  "split view: going to a pane by %s types into its composer, not its open terminal",
  async (way) => {
    const slug = way.replaceAll(" ", "-");
    const [left, right, third] = ["left", "right", "third"].map((name) =>
      threadWithHistory(`enter-${name}-${slug}`, 1),
    ) as [FakeThread, FakeThread, FakeThread];
    const written = vi.fn();
    using _open = answerTerminalOpen();
    using _write = answerRpc(WS_METHODS.terminalWrite, (input: unknown) => {
      written(input);
      return Effect.void;
    });
    using stack = new DisposableStack();
    if (way.includes("touch device")) {
      const realMatchMedia = window.matchMedia.bind(window);
      stack.use(
        vi
          .spyOn(window, "matchMedia")
          .mockImplementation((query) =>
            realMatchMedia(query === "(pointer: coarse)" ? "all" : query),
          ),
      );
    }
    stack.defer(() => useTerminalUiStateStore.getState().removeTerminalUiState(refOf(right.id)));
    useTerminalUiStateStore.getState().newTerminal(refOf(right.id), "drawer-terminal");
    if (way.startsWith("shortcut with a panel")) {
      useRightPanelStore.getState().open(refOf(right.id), "diff");
    }
    await using app = await openSplitView(
      [left, right, third],
      way.endsWith("one pane")
        ? sideBySide(left.id, right.id)
        : row(
            "left",
            paneOf("left", left.id),
            paneOf("right", right.id),
            paneOf("third", third.id),
          ),
    );
    if (way !== "shortcut with a panel over the chat") await page.viewport(3600, 1000);
    await expect.element(page.getByText(`Answer 0 for ${right.id}.`)).toBeVisible();
    await pane("left").getByTestId("composer-editor").click();

    const strays: string[] = [];
    const onFocusIn = ({ target }: FocusEvent) => {
      if (target instanceof Element && target.closest("button, [data-terminal-owner]")) {
        strays.push(target.outerHTML.slice(0, 200));
      }
    };
    const watch = () => {
      document.addEventListener("focusin", onFocusIn);
      stack.defer(() => document.removeEventListener("focusin", onFocusIn));
    };
    if (way === "palette") {
      openCommandPalette();
      const palette = page.getByTestId("command-palette");
      await palette.getByRole("combobox").fill("Focus pane 2");
      watch();
      await userEvent.keyboard("{Enter}");
      await expect.element(palette).not.toBeInTheDocument();
    } else if (way === "close button") {
      const button = closeButton("left").element() as HTMLElement;
      button.focus();
      watch();
      await userEvent.keyboard("{Enter}");
    } else {
      watch();
      await userEvent.keyboard(
        way.startsWith("close shortcut")
          ? "{Control>}{Alt>}\\{/Alt}{/Control}"
          : "{Control>}{Alt>}2{/Alt}{/Control}",
      );
    }
    await userEvent.keyboard("straight to it");
    await vi.waitFor(() => expect(app.pathname()).toBe(pathOf(right)));
    await vi.waitFor(() =>
      expect(splitContainer().querySelector("[data-terminal-owner]")).not.toBeNull(),
    );
    // Long enough for the terminal to load and take a focus request meant for it.
    await vi.waitFor(() =>
      expect(splitContainer().querySelector("[data-terminal-owner] canvas")).not.toBeNull(),
    );
    await userEvent.keyboard(" and on");

    await vi.waitFor(() =>
      expect(readComposerDraftPrompt(refOf(right.id))).toBe("straight to it and on"),
    );
    expect(readComposerDraftPrompt(refOf(left.id))).toBe("");
    expect(written).not.toHaveBeenCalled();
    expect(strays).toEqual([]);
  },
);

it("split view: running a code block in an unfocused pane focuses it and runs in its thread", async () => {
  const left = threadWithHistory("run-left", 1);
  const right = withAnswer(threadWithHistory("run-right", 1), "Run:\n\n```sh\necho hi\n```\n");
  const opened = vi.fn();
  const written = vi.fn();
  using _open = answerTerminalOpen(opened);
  using _write = answerRpc(WS_METHODS.terminalWrite, (input: unknown) => {
    written(input);
    return Effect.void;
  });
  // A maximized panel would cover the drawer the command runs in.
  useRightPanelStore.getState().open(refOf(right.id), "diff");
  useRightPanelStore.getState().setMaximized(refOf(right.id), true);
  await using app = await openSplitView([left, right], sideBySide(left.id, right.id));
  await pane("right").getByRole("button", { name: "Run in terminal" }).click();

  await vi.waitFor(() => expect(app.pathname()).toBe(pathOf(right)));
  await vi.waitFor(() =>
    expect(written).toHaveBeenCalledWith(
      expect.objectContaining({ threadId: right.id, data: "echo hi\r" }),
    ),
  );
  expect(opened).toHaveBeenCalledWith(expect.objectContaining({ threadId: right.id }));
  expect(
    useRightPanelStore.getState().byThreadKey[scopedThreadKey(refOf(right.id))]?.maximized ?? false,
  ).toBe(false);

  // The terminal takes every key it is given, so the shortcut has to run before it.
  await vi.waitFor(() =>
    expect(document.activeElement?.closest("[data-terminal-owner]")).not.toBeNull(),
  );
  await userEvent.keyboard("{Control>}{Alt>}1{/Alt}{/Control}");
  await vi.waitFor(() => expect(app.pathname()).toBe(pathOf(left)));
  await userEvent.keyboard("to left");
  await vi.waitFor(() => expect(readComposerDraftPrompt(refOf(left.id))).toBe("to left"));
});

it("split view: keeps every nested pane at its minimum while an outer divider moves", async () => {
  const [a, b, c, d] = ["nest-a", "nest-b", "nest-c", "nest-d"].map((name) =>
    threadWithHistory(name, 1),
  ) as [FakeThread, FakeThread, FakeThread, FakeThread];
  const layout: SplitLayout = {
    root: {
      kind: "split",
      direction: "row",
      sizes: [0.3, 0.7],
      children: [
        paneOf("a", a.id),
        {
          kind: "split",
          direction: "column",
          sizes: [0.4, 0.6],
          children: [
            {
              kind: "split",
              direction: "row",
              sizes: [0.7, 0.3],
              children: [paneOf("b", b.id), paneOf("c", c.id)],
            },
            paneOf("d", d.id),
          ],
        },
      ],
    },
    focusedPaneId: "a",
  };
  await using _app = await openSplitView([a, b, c, d], layout);
  await expect.element(page.getByText("Answer 0 for nest-c.")).toBeVisible();
  const widthOf = (id: string) => paneElement(id).getBoundingClientRect().width;
  const outer = paneElement("a").parentElement!.nextElementSibling!;
  const container = outer.parentElement!;
  container.style.minWidth = "1400px";
  expect(widthOf("a")).toBeCloseTo(420, 0);

  await dragDivider(outer, "row", 340);

  await vi.waitFor(() => expect(widthOf("d")).toBeCloseTo(640, 0));
  for (const id of ["a", "b", "c", "d"]) expect(widthOf(id)).toBeGreaterThanOrEqual(319.9);

  // Back out again: the inner split is held at its minimum only while it has to be.
  await dragDivider(outer, "row", -340);
  await vi.waitFor(() => expect(widthOf("a")).toBeCloseTo(420, 0));
  expect(widthOf("b")).toBeCloseTo(660, 0);
});

it("split view: a divider follows the pointer beside a pane held at its minimum", async () => {
  const threads = ["held-a", "held-b", "held-c"].map((name) => threadWithHistory(name, 1)) as [
    FakeThread,
    FakeThread,
    FakeThread,
  ];
  const sizes = [0.6, 0.1, 0.3];
  await using _app = await openSplitView(threads, {
    root: {
      kind: "split",
      direction: "row",
      sizes,
      children: threads.map((thread, index) => paneOf(`p${index}`, thread.id)),
    },
    focusedPaneId: "p0",
  });
  await expect.element(page.getByText("Answer 0 for held-c.")).toBeVisible();
  const cells = ["p0", "p1", "p2"].map((id) => paneElement(id).parentElement!);
  const widths = () => cells.map((cell) => Math.round(cell.getBoundingClientRect().width));
  const container = cells[0]!.parentElement!;
  container.style.minWidth = "1400px";
  // 0.6 and 0.3 share what the held pane leaves.
  expect(widths()).toEqual([720, 320, 360]);

  const divider = cells[0]!.nextElementSibling!;
  // A press without a move leaves the layout as it was.
  await userEvent.click(divider);
  expect(widths()).toEqual([720, 320, 360]);
  expect(storedSizes()).toEqual(sizes);

  await dragDivider(divider, "row", -100);
  await vi.waitFor(() => expect(widths()).toEqual([620, 420, 360]));
  expect(storedSizes().map((size) => Math.round(size * 1400))).toEqual([620, 420, 360]);
});

it.each(["overtaken", "blocked"] as const)(
  "split view: a close whose navigation is %s never removes the pane later",
  async (outcome) => {
    const left = threadWithHistory(`late-left-${outcome}`, 1);
    const right = threadWithHistory(`late-right-${outcome}`, 1);
    using _open = answerTerminalOpen();
    using stack = new DisposableStack();
    stack.defer(() => useTerminalUiStateStore.getState().removeTerminalUiState(refOf(right.id)));
    useTerminalUiStateStore.getState().newTerminal(refOf(right.id), "drawer-terminal");
    await using app = await openSplitView([left, right], sideBySide(left.id, right.id));
    await expect.element(page.getByText(`Answer 0 for ${right.id}.`)).toBeVisible();
    const close = closeButton("left").element() as HTMLButtonElement;
    if (outcome === "blocked") {
      const blocked = vi.fn(() => true);
      const unblock = app.router.history.block({ blockerFn: blocked, enableBeforeUnload: false });
      close.click();
      await vi.waitFor(() => expect(blocked).toHaveBeenCalled());
      unblock();
    } else {
      close.click();
      await app.router.navigate({ href: "/settings/general" });
      await app.router.navigate({ href: pathOf(left) });
    }
    expect(app.pathname()).toBe(pathOf(left));

    await app.router.navigate({ href: pathOf(right) });
    await vi.waitFor(() => expect(storedLayout().focusedPaneId).toBe("right"));
    expect(shownThreads()).toEqual([left.id, right.id]);
    expect(panes()).toHaveLength(2);
    // Nor does it send this later visit to the composer.
    await vi.waitFor(() =>
      expect(document.activeElement?.closest("[data-terminal-owner]")).not.toBeNull(),
    );
  },
);

it("split view: focusing a wide pane mounts its open panel once, beside the chat", async () => {
  const left = threadWithHistory("wide-left", 1);
  const right = threadWithHistory("wide-right", 1);
  await using app = await openSplitView([left, right], sideBySide(left.id, right.id));
  await page.viewport(2600, 1000);
  await expect.element(page.getByText("Answer 0 for wide-right.")).toBeVisible();
  useRightPanelStore.getState().open(refOf(right.id), "files");
  const selector = '[data-preview-panel-mode="inline"], [data-slot="sheet-popup"]';
  const mounted = new Set<Element>();
  const observer = new MutationObserver((records) => {
    for (const node of records.flatMap((record) => [...record.addedNodes])) {
      if (!(node instanceof Element)) continue;
      if (node.matches(selector)) mounted.add(node);
      for (const panel of node.querySelectorAll(selector)) mounted.add(panel);
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });
  using _observer = { [Symbol.dispose]: () => observer.disconnect() };

  await app.router.navigate({ href: pathOf(right) });
  await vi.waitFor(() =>
    expect(paneElement("right").querySelector('[data-preview-panel-mode="inline"]')).not.toBeNull(),
  );
  expect([...mounted].map((panel) => panel.getAttribute("data-preview-panel-mode"))).toEqual([
    "inline",
  ]);
});

it("split view: a focused pane on an environment that is not connected can still be closed", async () => {
  const left = threadWithHistory("reach-left", 1);
  const away: SplitNode = {
    kind: "pane",
    id: "away",
    threadRef: { environmentId: EnvironmentId.make("elsewhere"), threadId: ThreadId.make("away") },
  };
  await using app = await openSplitView([left], row("left", paneOf("left", left.id), away));
  await expect.element(page.getByText("Answer 0 for reach-left.")).toBeVisible();
  await expect
    .element(page.getByRole("region", { name: `Pane 1: ${left.title}` }))
    .toHaveAttribute("aria-current", "true");

  await app.router.navigate({ href: "/elsewhere/away" });
  await expect.element(pane("away").getByText("Thread unavailable")).toBeVisible();
  await expect
    .element(page.getByRole("region", { name: "Pane 2", exact: true }))
    .toHaveAttribute("aria-current", "true");
  await expect.element(pane("left").getByText("Answer 0 for reach-left.")).toBeVisible();

  await closeButton("away").click();
  await vi.waitFor(() => expect(app.pathname()).toBe(pathOf(left)));
  await vi.waitFor(() => expect(panes()).toHaveLength(0));
});

it("split view: a focused thread whose environment was switched off keeps its title", async () => {
  const left = threadWithHistory("off-left", 1);
  const older: FakeThread = { ...threadWithHistory("off-older", 1), olderSettled: true };
  // The shell never lists the thread, so only its own detail knows the title.
  using _family = answerRpc(ORCHESTRATION_V2_WS_METHODS.getThreadFamily, () => Effect.never);
  await using app = await openSplitView([left, older], sideBySide(left.id, older.id));
  await expect.element(page.getByText("Answer 0 for off-left.")).toBeVisible();
  await app.router.navigate({ href: pathOf(older) });
  await expect.element(pane("right").getByText("Answer 0 for off-older.")).toBeVisible();
  const setEnabled = (enabled: boolean) =>
    runAtomCommand(appAtomRegistry, environmentCatalog.setEnabled, {
      environmentId: ENVIRONMENT_ID,
      enabled,
    });
  await using _on = { [Symbol.asyncDispose]: async () => void (await setEnabled(true)) };
  await setEnabled(false);
  await expect.element(pane("right").getByText("Thread unavailable")).toBeVisible();
  await expect.element(pane("right").getByText(older.title, { exact: true })).toBeVisible();
  await expect
    .element(page.getByRole("region", { name: `Pane 2: ${older.title}` }))
    .toHaveAttribute("aria-current", "true");
});

it("split view: a route to a thread that does not exist leaves the panes as they were", async () => {
  const [left, right] = ["exists-left", "exists-right"].map((name) =>
    threadWithHistory(name, 1),
  ) as [FakeThread, FakeThread];
  const deleted: FakeThread = { ...threadWithHistory("exists-not", 1), deleted: true };
  await using app = await openSplitView([left, right, deleted], sideBySide(left.id, right.id));
  await expect.element(page.getByText("Answer 0 for exists-right.")).toBeVisible();
  const before = storedLayout();
  await app.router.navigate({ href: pathOf(deleted) });
  await vi.waitFor(() => expect(app.pathname()).not.toBe(pathOf(deleted)));
  expect(storedLayout()).toEqual(before);
});

it("split view: closing another pane keeps DOM focus, or moves it to the composer if it was there", async () => {
  const [a, b, c, d] = ["dom-a", "dom-b", "dom-c", "dom-d"].map((name) =>
    threadWithHistory(name, 1),
  ) as [FakeThread, FakeThread, FakeThread, FakeThread];
  await using _app = await openSplitView(
    [b, a, c, d],
    row("b", paneOf("a", a.id), paneOf("b", b.id), {
      kind: "split",
      direction: "column",
      sizes: [1, 1],
      children: [paneOf("c", c.id), paneOf("d", d.id)],
    }),
  );
  await expect.element(page.getByText("Answer 0 for dom-d.")).toBeVisible();
  const kept = pane("b").getByRole("button", { name: "Split right" });
  (kept.element() as HTMLButtonElement).focus();
  (closeButton("d").element() as HTMLButtonElement).click();
  await vi.waitFor(() => expect(panes()).toHaveLength(3));
  await expect.element(kept).toHaveFocus();

  await closeButton("c").click();
  await vi.waitFor(() => expect(panes()).toHaveLength(2));
  await expect.element(pane("b").getByTestId("composer-editor")).toHaveFocus();
});

it("split view: the narrow view can close empty panes and panes whose thread is gone", async () => {
  const left = threadWithHistory("chips-left", 1);
  await using _app = await openSplitView(
    [left],
    row("left", paneOf("left", left.id), emptyPane("empty"), paneOf("gone", "chips-gone")),
  );
  await expect.element(page.getByText("Answer 0 for chips-left.")).toBeVisible();
  splitContainer().style.maxWidth = "310px";
  const close = page
    .getByRole("navigation", { name: "Other panes" })
    .getByRole("button", { name: "Close pane" });
  await vi.waitFor(() => expect(close.elements()).toHaveLength(2));
  expect(paneElement("left").getBoundingClientRect().width).toBe(
    splitContainer().getBoundingClientRect().width,
  );
  // The narrow view draws no picker to go to, and must not go to it later.
  const composer = page.getByTestId("composer-editor");
  await composer.click();
  await userEvent.keyboard("{Control>}{Alt>}2{/Alt}{/Control}");
  openCommandPalette();
  const palette = page.getByTestId("command-palette");
  await palette.getByRole("combobox").fill("Focus pane");
  await expect.element(palette.getByRole("option", { name: /^Focus pane 1/ })).toBeVisible();
  expect(palette.getByRole("option", { name: /^Focus pane 2/ }).query()).toBeNull();
  await userEvent.keyboard("{Escape}");
  await expect.element(palette).not.toBeInTheDocument();
  splitContainer().style.maxWidth = "";
  await expect
    .element(page.getByRole("region", { name: "Pick a thread for this pane" }))
    .toBeVisible();
  await expect.element(composer).toHaveFocus();
  splitContainer().style.maxWidth = "310px";
  await vi.waitFor(() => expect(close.elements()).toHaveLength(2));
  await close.first().click();
  await vi.waitFor(() => expect(shownThreads()).toEqual([left.id, "chips-gone"]));
  await close.click();
  await vi.waitFor(() => expect(shownThreads()).toEqual([left.id]));
  await expect.element(page.getByText("Answer 0 for chips-left.")).toBeVisible();
});

it("split view: a shortcut acts once, on the pane it names, whichever pane has DOM focus", async () => {
  const [a, b] = ["keys-a", "keys-b"].map((name) => threadWithHistory(name, 1)) as [
    FakeThread,
    FakeThread,
  ];
  await using app = await openSplitView([a, b], row("a", paneOf("a", a.id), paneOf("b", b.id)));
  await expect.element(page.getByText("Answer 0 for keys-b.")).toBeVisible();
  // Code can leave the caret in a pane without focusing that pane.
  (pane("b").getByTestId("composer-editor").element() as HTMLElement).focus();

  await userEvent.keyboard("{Control>}\\{/Control}");
  const newThread = page
    .getByRole("region", { name: "Pick a thread for this pane" })
    .getByRole("button", { name: "New thread" });
  await expect.element(newThread).toHaveFocus();
  expect(shownThreads()).toEqual([a.id, null, b.id]);
  expect(app.pathname()).toBe(pathOf(a));

  await userEvent.keyboard("{Control>}{Alt>}3{/Alt}{/Control}to b");
  await vi.waitFor(() => expect(app.pathname()).toBe(pathOf(b)));
  await vi.waitFor(() =>
    expect(paneElement("b").querySelector("[data-chat-header]")).not.toBeNull(),
  );
  await expect.element(pane("b").getByTestId("composer-editor")).toHaveFocus();
  expect(readComposerDraftPrompt(refOf(b.id))).toBe("to b");
  expect(readComposerDraftPrompt(refOf(a.id))).toBe("");

  await userEvent.keyboard("{Control>}{Alt>}2{/Alt}{/Control}");
  await expect.element(newThread).toHaveFocus();
  await userEvent.keyboard("{Control>}{Alt>}6{/Alt}{/Control}");
  await expect.element(newThread).toHaveFocus();
  expect(app.pathname()).toBe(pathOf(b));

  // The picker is what the user is in, so it closes and the agent beside it stays.
  await userEvent.keyboard("{Control>}{Alt>}\\{/Alt}{/Control}");
  await vi.waitFor(() => expect(shownThreads()).toEqual([a.id, b.id]));
  await expect.element(pane("b").getByTestId("composer-editor")).toHaveFocus();
  await userEvent.keyboard("{Control>}{Alt>}\\{/Alt}{/Control}");
  await vi.waitFor(() => expect(app.pathname()).toBe(pathOf(a)));
  await vi.waitFor(() => expect(panes()).toHaveLength(0));
});

it("split view: shortcuts and the sidebar leave the panes alone on a draft, which shows none", async () => {
  const [a, b] = ["draft-a", "draft-b"].map((name) => threadWithHistory(name, 1)) as [
    FakeThread,
    FakeThread,
  ];
  await using app = await openSplitView([a, b], sideBySide(a.id, b.id));
  await expect.element(page.getByText("Answer 0 for draft-b.")).toBeVisible();
  const before = storedLayout();
  const draftId = DraftId.make("draft-beside-split");
  const threadId = ThreadId.make("draft-beside-split");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, { threadId });
  expect(threadShortcutContext(refOf(a.id)).splitViewOpen).toBe(true);
  await app.router.navigate({ href: `/draft/${draftId}` });
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();

  expect(threadShortcutContext(refOf(threadId)).splitViewOpen).toBe(false);
  await userEvent.keyboard("{Control>}\\{/Control}");
  await userEvent.keyboard("{Control>}{Alt>}2{/Alt}{/Control}");
  await userEvent.keyboard("{Control>}{Alt>}\\{/Alt}{/Control}");
  expect(app.pathname()).toBe(`/draft/${draftId}`);
  expect(storedLayout()).toEqual(before);

  await sidebarRow(b).click({ button: "right" });
  await expect.element(page.getByRole("menuitem", { name: "Rename…" })).toBeVisible();
  expect(page.getByRole("menuitem", { name: "Open in split" }).query()).toBeNull();
});

const sidebarRow = (thread: FakeThread) =>
  page.elementLocator(
    document.querySelector(
      `[role="button"][data-sidebar-row="${scopedThreadKey(refOf(thread.id))}"]`,
    )!,
  );

it.each(["Archive", "Delete"] as const)(
  "split view: %s on the focused thread closes its pane and goes to the next one",
  async (name) => {
    // Without runs it has no session, whose stop the fake server would never confirm.
    const a = threadWithHistory(`${name}-a`, 0);
    const b = threadWithHistory(`${name}-b`, 1);
    const c = threadWithHistory(`${name}-c`, 1);
    await using app = await openSplitView(
      [a, b, c],
      row("a", paneOf("a", a.id), paneOf("b", b.id), paneOf("c", c.id)),
      { acceptCommands: true },
    );
    await expect.element(page.getByText(`Answer 0 for ${b.id}.`)).toBeVisible();
    await sidebarRow(a).click({ button: "right" });
    await page.getByRole("menuitem", { name: new RegExp(`^${name}`) }).click();
    if (name === "Delete") {
      await page.getByRole("alertdialog").getByRole("button", { name: "Confirm" }).click();
    }

    await vi.waitFor(() => expect(app.pathname()).toBe(pathOf(b)));
    await vi.waitFor(() => expect(shownThreads()).toEqual([b.id, c.id]));
    expect(storedLayout().focusedPaneId).toBe("b");
  },
);

it("split view: marks a thread read only once its pane is focused", async () => {
  const [a, b] = ["read-a", "read-b"].map((name) => threadWithHistory(name, 1)) as [
    FakeThread,
    FakeThread,
  ];
  await using app = await openSplitView([a, b], sideBySide(a.id, b.id), { acceptCommands: true });
  const visited = () => [
    ...new Set(
      dispatchedCommands().flatMap((command) =>
        command.type === "thread.visit" ? [command.threadId] : [],
      ),
    ),
  ];
  await expect.element(page.getByText("Answer 0 for read-b.")).toBeVisible();
  await vi.waitFor(() => expect(visited()).toEqual([a.id]));

  await pane("right").getByTestId("composer-editor").click();
  await vi.waitFor(() => expect(app.pathname()).toBe(pathOf(b)));
  await vi.waitFor(() => expect(visited()).toEqual([a.id, b.id]));
});

it("split view: Open in split adds the thread beside the focused pane, or goes to the pane that has it", async () => {
  const [a, b, c] = ["open-a", "open-b", "open-c"].map((name) => threadWithHistory(name, 1)) as [
    FakeThread,
    FakeThread,
    FakeThread,
  ];
  await using app = await openSplitView([a, b, c], {
    root: paneOf("a", a.id),
    focusedPaneId: "a",
  });
  await expect.element(page.getByText("Answer 0 for open-a.")).toBeVisible();
  const openInSplit = async (thread: FakeThread) => {
    await sidebarRow(thread).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Open in split" }).click();
  };

  await openInSplit(b);
  await vi.waitFor(() => expect(app.pathname()).toBe(pathOf(b)));
  await vi.waitFor(() => expect(shownThreads()).toEqual([a.id, b.id]));
  await expect.element(page.getByText("Answer 0 for open-a.")).toBeVisible();

  await openInSplit(a);
  await vi.waitFor(() => expect(app.pathname()).toBe(pathOf(a)));
  expect(shownThreads()).toEqual([a.id, b.id]);

  splitContainer().style.maxWidth = "700px";
  await openInSplit(c);
  await expect
    .element(page.getByText("There isn't room for another pane.", { exact: false }))
    .toBeVisible();
  expect(app.pathname()).toBe(pathOf(a));
  expect(shownThreads()).toEqual([a.id, b.id]);
});

it("split view: palette commands act on the panes and leave focus where they put it", async () => {
  const [a, b] = ["palette-a", "palette-b"].map((name) => threadWithHistory(name, 1)) as [
    FakeThread,
    FakeThread,
  ];
  await using app = await openSplitView([a, b], sideBySide(a.id, b.id));
  await expect.element(page.getByText("Answer 0 for palette-b.")).toBeVisible();
  const palette = page.getByTestId("command-palette");
  const run = async (name: string) => {
    openCommandPalette();
    await palette.getByRole("combobox").fill(name);
    await palette
      .getByRole("option", { name: new RegExp(`^${name}`) })
      .first()
      .click();
    await expect.element(palette).not.toBeInTheDocument();
  };

  await run("Split down");
  await vi.waitFor(() => expect(shownThreads()).toEqual([a.id, null, b.id]));
  const newThread = page
    .getByRole("region", { name: "Pick a thread for this pane" })
    .getByRole("button", { name: "New thread" });
  await expect.element(newThread).toHaveFocus();

  await run("Focus pane 3");
  await vi.waitFor(() => expect(app.pathname()).toBe(pathOf(b)));
  await expect.element(pane("right").getByTestId("composer-editor")).toHaveFocus();
  await run("Focus pane 2");
  await expect.element(newThread).toHaveFocus();
  await run("Close pane");
  await vi.waitFor(() => expect(shownThreads()).toEqual([a.id, b.id]));
  await expect.element(pane("right").getByTestId("composer-editor")).toHaveFocus();
});

it.each([
  "stays",
  "uses the pane's own menu",
  "types elsewhere",
  "types in the palette",
  "goes to another pane",
] as const)(
  "split view: a slow link's panel takes focus only if the user %s",
  async (meanwhile) => {
    const slug = meanwhile.replaceAll(/\W/g, "-");
    const sha = "0123456789abcdef0123456789abcdef01234567";
    const [left, third] = [`slow-left-${slug}`, `slow-third-${slug}`].map((name) =>
      threadWithHistory(name, 1),
    ) as [FakeThread, FakeThread];
    const right = withAnswer(
      threadWithHistory(`slow-right-${slug}`, 1),
      `See [the commit](https://github.com/owner/repo/commit/${sha}).`,
    );
    const lookup = Promise.withResolvers<void>();
    const asked = vi.fn();
    using _preview = answerRpc(WS_METHODS.reviewGetDiffPreview, () => {
      asked();
      return Effect.promise(() => lookup.promise).pipe(
        Effect.as({
          cwd: "/workspace/render",
          generatedAt: "2026-03-17T19:12:28.000Z",
          sources: [
            {
              id: sha,
              kind: "commit",
              title: "Commit",
              baseRef: null,
              headRef: sha,
              diff: "",
              diffHash: "empty",
              truncated: false,
            },
          ],
        }),
      );
    });
    // An open panel in the focused pane is where a stray request for panel focus would land.
    useRightPanelStore.getState().open(refOf(left.id), "files");
    await using app = await openSplitView(
      [left, right, third],
      row("left", paneOf("left", left.id), paneOf("right", right.id), paneOf("third", third.id)),
      {
        repositoryIdentity: {
          canonicalKey: "github.com/owner/repo",
          locator: {
            source: "git-remote",
            remoteName: "origin",
            remoteUrl: "https://github.com/owner/repo.git",
          },
          provider: SourceControlProviderKind.make("github"),
          owner: "owner",
          name: "repo",
          displayName: "owner/repo",
        },
      },
    );
    await page.viewport(3600, 1000);
    await pane("right").getByText("the commit").click();
    await vi.waitFor(() => expect(asked).toHaveBeenCalled());
    const composer = (id: string) => pane(id).getByTestId("composer-editor");
    if (meanwhile === "types elsewhere") {
      await composer("left").click();
      await userEvent.keyboard("half a ");
    }
    const search = page.getByTestId("command-palette").getByRole("combobox");
    if (meanwhile === "uses the pane's own menu") {
      await pane("right")
        .getByRole("button", { name: /GPT-5.4/ })
        .click();
      await vi.waitFor(() =>
        expect(paneElement("right").contains(document.activeElement)).toBe(false),
      );
      await userEvent.keyboard("gpt");
    }
    if (meanwhile === "types in the palette") {
      openCommandPalette();
      await search.fill("half a ");
    }
    if (meanwhile === "goes to another pane") {
      await userEvent.keyboard("{Control>}{Alt>}3{/Alt}{/Control}");
      await expect.element(composer("third")).toHaveFocus();
      // A commit's own lookup gives up here; a file or page opened in the browser does not.
      act(() => useRightPanelStore.getState().openBrowser(refOf(right.id), "late"));
    }
    lookup.resolve();

    await vi.waitFor(() =>
      expect(
        useRightPanelStore.getState().byThreadKey[scopedThreadKey(refOf(right.id))]?.isOpen,
      ).toBe(true),
    );
    if (meanwhile === "stays" || meanwhile === "uses the pane's own menu") {
      await vi.waitFor(() => expect(app.pathname()).toBe(pathOf(right)));
      await vi.waitFor(() =>
        expect(document.activeElement?.closest('[data-workspace-area="panel"]')).not.toBeNull(),
      );
      return;
    }
    const kept = meanwhile === "goes to another pane" ? third : left;
    await userEvent.keyboard("sentence");
    if (meanwhile === "types in the palette") {
      await expect.element(search).toHaveValue("half a sentence");
      expect(app.pathname()).toBe(pathOf(left));
      return;
    }
    expect(app.pathname()).toBe(pathOf(kept));
    await vi.waitFor(() =>
      expect(readComposerDraftPrompt(refOf(kept.id))).toBe(
        kept === left ? "half a sentence" : "sentence",
      ),
    );
  },
);
