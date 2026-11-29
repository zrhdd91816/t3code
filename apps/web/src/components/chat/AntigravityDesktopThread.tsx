import { useAtomValue } from "@effect/atom-react";
import type { LegendListRef } from "@legendapp/list/react";
import { scopedThreadKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  AuthAccessWriteScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  ANTIGRAVITY_DESKTOP_MEDIA_MAX_BYTES,
  ANTIGRAVITY_DESKTOP_MEDIA_MAX_COUNT,
  isAntigravityDesktopMediaType,
  type AntigravityDesktopAttachment,
  type AntigravityDesktopPermissionMode,
  type ChatAttachment,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { RefreshCwIcon, ShieldIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { collapseExpandedComposerCursor, composerSubmissionIntentForKey } from "~/composer-logic";
import { isElectron } from "~/env";
import { useMediaQuery } from "~/hooks/useMediaQuery";
import { useEnvironmentSettings } from "~/hooks/useSettings";
import { useSoftwareKeyboardOpen } from "~/hooks/useSoftwareKeyboardOpen";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useTheme } from "~/hooks/useTheme";
import { readFileAsDataUrl } from "~/lib/imageCompression";
import { cn, randomUUID } from "~/lib/utils";
import { useDictationShortcut } from "~/speech/useDictationShortcut";
import { useEnvironmentSpeechInput } from "~/speech/useEnvironmentSpeechInput";
import { TextFieldSpeechControls } from "~/speech/useTextFieldSpeech";
import {
  antigravityDesktop,
  antigravityDesktopTimelineEntries,
  hasAntigravityDesktopReply,
} from "~/state/antigravityDesktop";
import { useProject, useQuietThreadShell } from "~/state/entities";
import { useEnvironment } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";
import { primaryServerKeybindingsAtom } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";

import { EMPTY_COMPOSER_CONTEXT_RECORDS } from "../composerContextPresentation";
import {
  ComposerPromptEditorTiptap,
  type ComposerPromptEditorHandle,
} from "../ComposerPromptEditorTiptap";
import {
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
} from "../WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { Button } from "../ui/button";
import { AntigravityDesktopModelControl } from "./AntigravityDesktopModelControl";
import { AntigravityDesktopPermissionControl } from "./AntigravityDesktopPermissionControl";
import {
  ComposerAttachButton,
  ComposerAttachInput,
  ComposerQueuedAttachmentRow,
} from "./ComposerAttachmentStrip";
import { ComposerControl, ComposerControlIcon } from "./ComposerControl";
import { ComposerPrimaryActions } from "./ComposerPrimaryActions";
import { ComposerPromptLengthValidation } from "./ComposerPromptLengthValidation";
import { getComposerPromptLengthValidationMessage } from "./composerSubmission";
import { ComposerSurface } from "./ComposerSurface";
import { ExpandedImageDialogHost, openExpandedImagePreview } from "./ExpandedImageDialog";
import { MessagesTimeline } from "./MessagesTimeline";
import { ScrollToEndButton } from "./TimelineOverlays";
import { useTimelineFollow } from "./useTimelineFollow";

const replyWaitLimitMs = 5 * 60_000;
const empty: ReadonlyArray<never> = [];
const ignore = () => {};

interface DesktopDraftAttachment {
  readonly attachment: ChatAttachment;
  readonly url: string | null;
  readonly payload: AntigravityDesktopAttachment;
}

export function AntigravityDesktopThread({ threadRef }: { threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId, threadId } = threadRef;
  const threadKey = scopedThreadKey(threadRef);
  const { resolvedTheme } = useTheme();
  const { timestampFormat, composerRichTextEnabled, sendShortcut } =
    useEnvironmentSettings(environmentId);
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const isSoftwareKeyboardOpen = useSoftwareKeyboardOpen();
  const isMobileViewport = useMediaQuery("max-sm");
  const shell = useQuietThreadShell(threadRef);
  const project = useProject(shell ? scopeProjectRef(environmentId, shell.projectId) : null);
  const hasAccess = useEnvironmentScope(environmentId, AuthAccessWriteScope);
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope) && hasAccess;
  const canSend = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope) && canRead;
  const conversation = useEnvironmentQuery(
    canRead ? antigravityDesktop.conversation({ environmentId, input: { threadId } }) : null,
  );
  const config = useEnvironment(environmentId)?.serverConfig;
  const hasDesktopToolbar = config?.environment.capabilities.antigravityDesktopToolbar === true;
  const hasDesktopPermissions =
    config?.environment.capabilities.antigravityDesktopPermissions === true;
  const permissionPolicyCeiling = config?.managedPolicy?.limits?.maxRuntimeMode;
  const canChangePermissions =
    hasDesktopPermissions &&
    (permissionPolicyCeiling === undefined || permissionPolicyCeiling === "full-access");
  const permission = useEnvironmentQuery(
    canRead && hasDesktopPermissions && conversation.data !== null
      ? antigravityDesktop.permission({ environmentId, input: { threadId } })
      : null,
  );
  const composerOptions = useEnvironmentQuery(
    canRead && hasDesktopToolbar && conversation.data !== null
      ? antigravityDesktop.composerOptions({ environmentId, input: { threadId } })
      : null,
  );
  const send = useAtomCommand(antigravityDesktop.send, { reportFailure: false });
  const setPermission = useAtomCommand(antigravityDesktop.setPermission, { reportFailure: false });
  const [draft, setDraft] = useState("");
  const [cursor, setCursor] = useState(0);
  const editorRef = useRef<ComposerPromptEditorHandle | null>(null);
  const composerFormRef = useRef<HTMLFormElement | null>(null);
  const attachInputRef = useRef<HTMLInputElement | null>(null);
  const [attachments, setAttachments] = useState<ReadonlyArray<DesktopDraftAttachment>>(empty);
  const [preparingAttachments, setPreparingAttachments] = useState(false);
  const attachmentIntake = useRef(false);
  const [selectedModelId, setSelectedModelId] = useState<string | null>(null);
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [savingPermission, setSavingPermission] = useState(false);
  const permissionChangeInFlight = useRef(false);
  const [replyWait, setReplyWait] = useState<{
    id: string;
    startedAt: number;
    timedOut: boolean;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const attempt = useRef<{ payloadKey: string; id: string } | null>(null);
  const listRef = useRef<LegendListRef | null>(null);
  const entries = antigravityDesktopTimelineEntries(conversation.data);
  const follow = useTimelineFollow({
    legendListRef: listRef,
    composerTimelineInset: 0,
    routeThreadKey: threadKey,
    activeThreadKey: threadKey,
    isServerThread: false,
    serverProjection: null,
    threadStatus: "live",
    activeActivityRun: null,
    activeRunningTurnId: null,
    timelineEntries: entries,
    timelineAnchorMessageId: null,
    setTimelineAnchor: ignore,
  });
  const online = conversation.data !== null && conversation.error === null;
  const models = composerOptions.data?.models ?? empty;
  const selectedModel = models.find(
    (model) => model.id === (selectedModelId ?? composerOptions.data?.selectedModelId),
  );
  const unsupportedAttachments = (modelId: string) => {
    const model = models.find(({ id }) => id === modelId);
    return attachments.some(({ payload }) => !model?.mediaTypes.includes(payload.mimeType));
  };
  const attachmentModelError = unsupportedAttachments(selectedModel?.id ?? "")
    ? gt("The selected model cannot send these attachments.")
    : null;
  const speechDisabled = !canSend || !online || pending || shell?.archivedAt != null;
  const speech = useEnvironmentSpeechInput({
    environmentId,
    projectId: shell?.projectId,
    projectName: project?.title,
    ownerKey: threadKey,
    disabled: speechDisabled,
    label: shell?.title,
    readDraft: () => ({
      text: editorRef.current?.readSnapshot().value ?? draft,
      selection: editorRef.current?.readSelectionRange() ?? {
        start: draft.length,
        end: draft.length,
      },
    }),
    commitDraft: (text, selection) => {
      const nextCursor = collapseExpandedComposerCursor(text, selection.start);
      setDraft(text);
      setCursor(nextCursor);
      window.requestAnimationFrame(() => editorRef.current?.focusAt(nextCursor));
    },
  });
  const dictationShortcut = useDictationShortcut({
    keybindings,
    speech,
    disabled: speechDisabled,
    terminalOpen: false,
    modelPickerOpen,
    targetRef: composerFormRef,
  });
  const hasSendableContent = draft.trim() !== "";
  const promptLengthError = getComposerPromptLengthValidationMessage(draft, m);
  const canSubmit =
    !speechDisabled && !savingPermission && !preparingAttachments && attachmentModelError === null;
  const dictationTakesFooter = isMobileViewport && speech.state.phase !== "idle";
  const attachmentsDisabled =
    !canSubmit || speech.freezesEditor || !selectedModel?.mediaTypes.length;
  const replyArrived =
    replyWait !== null && hasAntigravityDesktopReply(conversation.data, replyWait.id);
  if (replyArrived) setReplyWait(null);

  const refreshIfIdle = useEffectEvent(() => {
    if (!conversation.isPending) conversation.refresh();
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- 只在等待本次发送的回复时安排读取，离开会话后清理。
  useEffect(() => {
    if (!canRead || replyWait === null || replyWait.timedOut || replyArrived) return;
    const startedAt = replyWait.startedAt;
    let timer: number;
    const schedule = () => {
      const elapsed = Date.now() - startedAt;
      if (elapsed >= replyWaitLimitMs) {
        setReplyWait((current) =>
          current?.id === replyWait.id ? { ...current, timedOut: true } : current,
        );
        return;
      }
      const interval = elapsed < 15_000 ? 2_000 : 5_000;
      timer = window.setTimeout(
        () => {
          if (Date.now() - startedAt < replyWaitLimitMs) refreshIfIdle();
          schedule();
        },
        Math.min(interval, replyWaitLimitMs - elapsed),
      );
    };
    schedule();
    return () => window.clearTimeout(timer);
  }, [canRead, replyArrived, replyWait]);

  const submit = useStableCallback(async (value: string = draft) => {
    const text = value.trim();
    if (
      !canSubmit ||
      permissionChangeInFlight.current ||
      attachmentIntake.current ||
      inFlight.current ||
      !text ||
      getComposerPromptLengthValidationMessage(text, m)
    )
      return;
    inFlight.current = true;
    setPending(true);
    setError(null);
    const modelId = selectedModelId ?? (attachments.length > 0 ? selectedModel?.id : undefined);
    const payloadKey = JSON.stringify([
      text,
      modelId,
      attachments.map(({ attachment }) => attachment.id),
    ]);
    const receipt =
      attempt.current?.payloadKey === payloadKey
        ? attempt.current
        : { payloadKey, id: randomUUID() };
    attempt.current = receipt;
    const outcome = await send({
      environmentId,
      input: {
        threadId,
        text,
        clientRequestId: receipt.id,
        ...(modelId ? { modelId } : {}),
        ...(attachments.length > 0
          ? { attachments: attachments.map(({ payload }) => payload) }
          : {}),
      },
    });
    inFlight.current = false;
    setPending(false);
    if (outcome._tag === "Success") {
      setDraft("");
      setCursor(0);
      setAttachments(empty);
      setReplyWait({ id: receipt.id, startedAt: Date.now(), timedOut: false });
      attempt.current = null;
      follow.scrollToEnd();
    } else if (outcome._tag === "Failure") {
      const cause = squashAtomCommandFailure(outcome);
      setError(cause instanceof Error ? cause.message : gt("Could not send your message."));
    }
  });

  const submitFromComposer = () => {
    if (speech.blocksSubmission) {
      speech.submitAfterDictation((text) => void submit(text));
    } else {
      void submit();
    }
  };

  const changePermission = useStableCallback(async (mode: AntigravityDesktopPermissionMode) => {
    if (
      !canChangePermissions ||
      speechDisabled ||
      inFlight.current ||
      permissionChangeInFlight.current
    ) {
      return;
    }
    permissionChangeInFlight.current = true;
    setSavingPermission(true);
    setError(null);
    try {
      const outcome = await setPermission({ environmentId, input: { threadId, mode } });
      if (outcome._tag === "Failure") {
        const cause = squashAtomCommandFailure(outcome);
        setError(cause instanceof Error ? cause.message : gt("Could not change permissions."));
      }
      permission.refresh();
    } finally {
      permissionChangeInFlight.current = false;
      setSavingPermission(false);
    }
  });

  const addAttachments = async (files: File[]): Promise<boolean> => {
    if (
      attachmentsDisabled ||
      !selectedModel ||
      inFlight.current ||
      attachmentIntake.current ||
      files.length === 0
    ) {
      return false;
    }
    if (
      attachments.length + files.length > ANTIGRAVITY_DESKTOP_MEDIA_MAX_COUNT ||
      [
        ...attachments.map(({ attachment }) => attachment.sizeBytes ?? 0),
        ...files.map((file) => file.size),
      ].reduce((total, size) => total + size, 0) > ANTIGRAVITY_DESKTOP_MEDIA_MAX_BYTES
    ) {
      setError(
        gt("Attach up to {count} files totaling {size} MB.", {
          count: ANTIGRAVITY_DESKTOP_MEDIA_MAX_COUNT,
          size: ANTIGRAVITY_DESKTOP_MEDIA_MAX_BYTES / (1024 * 1024),
        }),
      );
      return false;
    }
    attachmentIntake.current = true;
    setPreparingAttachments(true);
    setError(null);
    try {
      const prepared = await Promise.all(
        files.map(async (file) => {
          const mimeType = file.type.toLowerCase();
          if (
            !isAntigravityDesktopMediaType(mimeType) ||
            !selectedModel.mediaTypes.includes(mimeType) ||
            file.size === 0
          ) {
            return null;
          }
          const url = await readFileAsDataUrl(file);
          const name = file.name.trim().slice(0, 255) || "attachment";
          return {
            attachment: {
              type: mimeType.startsWith("image/") ? "image" : "file",
              id: randomUUID(),
              name,
              sizeBytes: file.size,
              mimeType,
            },
            url: mimeType.startsWith("image/") ? url : null,
            payload: { name, mimeType, data: url.slice(url.indexOf(",") + 1) },
          } satisfies DesktopDraftAttachment;
        }),
      );
      if (prepared.some((attachment) => attachment === null)) {
        setError(gt("The selected model cannot send these attachments."));
        return false;
      }
      setAttachments((current) => [
        ...current,
        ...prepared.filter((attachment) => attachment !== null),
      ]);
      editorRef.current?.focus();
      return true;
    } catch {
      setError(gt("Could not read this file."));
      return false;
    } finally {
      attachmentIntake.current = false;
      setPreparingAttachments(false);
    }
  };

  const notice = !canRead
    ? gt("Your session cannot read this conversation.")
    : (conversation.error ?? (conversation.data === null ? gt("Loading…") : null));

  return (
    <div className="flex h-full min-h-0 flex-col" data-chat-canvas>
      <WorkspacePageHeader electron={isElectron} className="relative bg-background">
        <WorkspaceBreadcrumb ariaLabel={gt("Thread breadcrumb")}>
          {project ? (
            <>
              <WorkspaceBreadcrumbItem>{project.title}</WorkspaceBreadcrumbItem>
              <WorkspaceBreadcrumbSeparator />
            </>
          ) : null}
          <WorkspaceBreadcrumbItem current>
            <h1 className="truncate">{shell?.title ?? gt("Antigravity Desktop")}</h1>
          </WorkspaceBreadcrumbItem>
        </WorkspaceBreadcrumb>
        {canRead ? (
          <Button
            type="button"
            variant="ghost-muted"
            size="sm"
            className="ml-auto shrink-0"
            disabled={conversation.isPending}
            onClick={conversation.refresh}
          >
            <RefreshCwIcon aria-hidden />
            {gt("Sync conversation")}
          </Button>
        ) : null}
      </WorkspacePageHeader>

      {notice ? (
        <p role="status" className="chat-content-lane shrink-0 py-5 text-sm text-muted-foreground">
          {notice}
        </p>
      ) : null}
      <div className="relative min-h-0 flex-1">
        <MessagesTimeline
          listRef={listRef}
          timelineEntries={entries}
          isWorking={false}
          latestRun={null}
          runs={empty}
          turnDiffSummaries={empty}
          routeThreadKey={threadKey}
          onOpenThread={ignore}
          supportsConversationRollback={false}
          onRevertToTurnCount={ignore}
          isRevertingCheckpoint={false}
          onImageExpand={(preview) => openExpandedImagePreview(threadKey, preview)}
          activeThreadEnvironmentId={environmentId}
          markdownCwd={project?.workspaceRoot}
          workspaceRoot={project?.workspaceRoot}
          resolvedTheme={resolvedTheme}
          timestampFormat={timestampFormat}
          anchorMessageId={null}
          onAnchorReady={ignore}
          onAnchorSizeChanged={ignore}
          contentInsetEndAdjustment={0}
          emptyPlaceholderInset={0}
          hideEmptyPlaceholder={notice !== null || !canSend}
          liveFollowEnabled={follow.timelineLiveFollowEnabled}
          onIsAtEndChange={follow.onIsAtEndChangeStable}
          onViewportAttach={follow.attachTimelineViewport}
        />
        {follow.showScrollToBottom ? (
          <ScrollToEndButton
            summary={null}
            bottom={4}
            onScrollToEnd={() => follow.scrollToEnd(true)}
          />
        ) : null}
      </div>
      <ExpandedImageDialogHost threadKey={threadKey} />

      {canSend && shell?.archivedAt == null ? (
        <form
          ref={composerFormRef}
          className="chat-content-lane shrink-0 space-y-2 pb-4"
          data-chat-composer-form="true"
          onSubmit={(event) => {
            event.preventDefault();
            submitFromComposer();
          }}
        >
          {hasDesktopToolbar ? (
            <ComposerAttachInput
              ref={attachInputRef}
              accept={selectedModel?.mediaTypes.join(",")}
              addComposerAttachments={addAttachments}
              focusComposer={() => editorRef.current?.focus()}
            />
          ) : null}
          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}
          {replyWait !== null && !replyArrived ? (
            <p role="status" className="text-xs text-muted-foreground">
              {replyWait.timedOut
                ? gt("The reply is taking longer than expected. Use Sync to check again.")
                : gt("Waiting for a reply…")}
            </p>
          ) : null}
          <ComposerSurface.Shell>
            <ComposerSurface.Host>
              <ComposerSurface.Main>
                <div data-chat-composer-surface="true" className="rounded-2xl">
                  <div data-chat-composer-body="true" className="relative px-4 pt-3.5 pb-2 sm:pt-4">
                    {attachments.length > 0 ? (
                      <div inert={pending || preparingAttachments}>
                        <ComposerQueuedAttachmentRow
                          attachments={attachments}
                          onRemove={(id) => {
                            setError(null);
                            setAttachments((current) =>
                              current.filter(({ attachment }) => attachment.id !== id),
                            );
                          }}
                        />
                      </div>
                    ) : null}
                    <ComposerPromptEditorTiptap
                      draftKey={threadKey}
                      editorRef={editorRef}
                      richTextEnabled={composerRichTextEnabled}
                      value={draft}
                      cursor={cursor}
                      contextRecords={EMPTY_COMPOSER_CONTEXT_RECORDS}
                      skills={empty}
                      disabled={pending || speech.freezesEditor}
                      placeholder={gt("Ask anything...")}
                      ariaLabel={
                        shell
                          ? gt("Message {title}", { title: shell.title })
                          : gt("Message", { $context: "noun, label of the message input" })
                      }
                      onChange={(value, nextCursor) => {
                        setDraft(value);
                        setCursor(nextCursor);
                      }}
                      onCommandKeyDown={(_, event) => {
                        const intent = composerSubmissionIntentForKey({
                          event,
                          keybindings,
                          context: {
                            editableFocus: true,
                            composerEmpty: !hasSendableContent,
                            isWeb: !isElectron,
                            isDesktop: isElectron,
                          },
                          isSoftwareKeyboardOpen,
                          isDraftThread: false,
                          sendShortcut,
                          prompt: draft,
                        });
                        if (intent !== "foreground") return false;
                        submitFromComposer();
                        return true;
                      }}
                      onPageScrollKeyDown={follow.onComposerPageScrollKeyDownStable}
                      onPageScrollKeyUp={follow.onComposerPageScrollKeyUpStable}
                      onPageScrollRelease={follow.onComposerPageScrollReleaseStable}
                      onPaste={(event) => {
                        const files = Array.from(event.clipboardData.files);
                        if (files.length === 0 || attachmentsDisabled) return;
                        event.preventDefault();
                        void addAttachments(files);
                      }}
                    />
                  </div>
                  <ComposerPromptLengthValidation
                    message={attachmentModelError ?? promptLengthError}
                  />
                  <div
                    data-chat-composer-footer="true"
                    className={cn(
                      "flex min-w-0 items-center justify-end gap-2 px-2 pb-2",
                      speech.preview ? "flex-wrap" : "flex-nowrap",
                    )}
                  >
                    {hasDesktopToolbar && !dictationTakesFooter ? (
                      <ComposerAttachButton
                        disabled={attachmentsDisabled}
                        onOpenPicker={() => attachInputRef.current?.click()}
                      />
                    ) : null}
                    {hasDesktopToolbar && !dictationTakesFooter ? (
                      <div
                        data-chat-composer-controls="footer"
                        data-chat-composer-footer-controls="true"
                        className="relative flex min-w-0 flex-1 items-center justify-end gap-0.5"
                      >
                        {hasDesktopPermissions ? (
                          permission.data !== null ? (
                            <AntigravityDesktopPermissionControl
                              mode={permission.data}
                              compact={isMobileViewport}
                              disabled={
                                !canChangePermissions ||
                                speechDisabled ||
                                savingPermission ||
                                permission.isPending
                              }
                              onChange={(mode) => void changePermission(mode)}
                            />
                          ) : (
                            <ComposerControl
                              aria-label={gt("Permissions")}
                              disabled={permission.isPending}
                              title={permission.error ?? undefined}
                              onClick={permission.refresh}
                            >
                              <ComposerControlIcon icon={ShieldIcon} />
                            </ComposerControl>
                          )
                        ) : null}
                        <AntigravityDesktopModelControl
                          models={models}
                          selectedModelId={selectedModel?.id ?? ""}
                          disabled={speechDisabled || speech.freezesEditor || preparingAttachments}
                          open={modelPickerOpen}
                          onOpenChange={(open) => {
                            setModelPickerOpen(open);
                            if (open && !composerOptions.isPending) composerOptions.refresh();
                          }}
                          onSelect={(id) => {
                            setSelectedModelId(id);
                            setError(null);
                          }}
                          getModelDisabledReason={(id) =>
                            unsupportedAttachments(id)
                              ? gt("The selected model cannot send these attachments.")
                              : null
                          }
                        />
                      </div>
                    ) : null}
                    <TextFieldSpeechControls
                      speech={{ ...speech, shortcutLabel: dictationShortcut }}
                      disabled={speechDisabled}
                    />
                    <ComposerPrimaryActions
                      compact={isMobileViewport}
                      canOperateThread={canSend}
                      pendingAction={null}
                      isRunning={false}
                      canInterrupt={false}
                      voiceInputActive={speech.blocksSubmission}
                      isSendBusy={pending || savingPermission || preparingAttachments}
                      sendDisabledReason={attachmentModelError ?? promptLengthError}
                      isEnvironmentUnavailable={!online}
                      isPreparingWorktree={false}
                      hasSendableContent={hasSendableContent || speech.blocksSubmission}
                      preserveComposerFocusOnPointerDown={isMobileViewport}
                      onPreviousPendingQuestion={ignore}
                      onInterrupt={ignore}
                    />
                  </div>
                </div>
              </ComposerSurface.Main>
            </ComposerSurface.Host>
          </ComposerSurface.Shell>
        </form>
      ) : null}
    </div>
  );
}
