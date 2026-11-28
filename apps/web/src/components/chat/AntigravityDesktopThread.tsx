import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  AuthAccessWriteScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { RefreshCwIcon, SendIcon } from "lucide-react";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";

import { isElectron } from "~/env";
import { randomUUID } from "~/lib/utils";
import { antigravityDesktop, hasAntigravityDesktopReply } from "~/state/antigravityDesktop";
import { useProject, useQuietThreadShell } from "~/state/entities";
import { useEnvironmentQuery } from "~/state/query";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";

import ChatMarkdown from "../ChatMarkdown";
import {
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
} from "../WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";

const replyWaitLimitMs = 5 * 60_000;

export function AntigravityDesktopThread({ threadRef }: { threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const { environmentId, threadId } = threadRef;
  const shell = useQuietThreadShell(threadRef);
  const project = useProject(shell ? scopeProjectRef(environmentId, shell.projectId) : null);
  const hasAccess = useEnvironmentScope(environmentId, AuthAccessWriteScope);
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope) && hasAccess;
  const canSend = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope) && canRead;
  const conversation = useEnvironmentQuery(
    canRead ? antigravityDesktop.conversation({ environmentId, input: { threadId } }) : null,
  );
  const send = useAtomCommand(antigravityDesktop.send, { reportFailure: false });
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState(false);
  const [replyWait, setReplyWait] = useState<{
    id: string;
    startedAt: number;
    timedOut: boolean;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const attempt = useRef<{ text: string; id: string } | null>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const followsEnd = useRef(true);
  const messages = conversation.data?.messages;
  const online = conversation.data !== null && conversation.error === null;
  const canSubmit =
    canSend && online && !pending && draft.trim() !== "" && shell?.archivedAt == null;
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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- 会话更新后只移动仍停在底部的滚动容器。
  useLayoutEffect(() => {
    const element = viewport.current;
    if (messages && element && followsEnd.current) element.scrollTop = element.scrollHeight;
  }, [messages]);

  const submit = async () => {
    if (!canSubmit || inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    setError(null);
    const text = draft.trim();
    const receipt = attempt.current?.text === text ? attempt.current : { text, id: randomUUID() };
    attempt.current = receipt;
    const outcome = await send({
      environmentId,
      input: { threadId, text, clientRequestId: receipt.id },
    });
    inFlight.current = false;
    setPending(false);
    if (outcome._tag === "Success") {
      setDraft("");
      setReplyWait({ id: receipt.id, startedAt: Date.now(), timedOut: false });
      attempt.current = null;
      followsEnd.current = true;
    } else if (outcome._tag === "Failure") {
      const cause = squashAtomCommandFailure(outcome);
      setError(cause instanceof Error ? cause.message : gt("Could not send your message."));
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

      <div
        ref={viewport}
        className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain"
        onScroll={(event) => {
          const el = event.currentTarget;
          followsEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
        }}
      >
        <div className="chat-content-lane space-y-5 py-5">
          {notice ? (
            <p role="status" className="text-sm text-muted-foreground">
              {notice}
            </p>
          ) : null}
          {messages?.map((message) => (
            <div key={message.id} className="min-w-0">
              {message.role === "user" ? (
                <div className="ml-auto w-fit max-w-full rounded-xl bg-muted px-4 py-2.5 text-sm whitespace-pre-wrap wrap-break-word">
                  {message.text}
                </div>
              ) : (
                <ChatMarkdown
                  text={message.text}
                  cwd={project?.workspaceRoot}
                  environmentId={environmentId}
                  threadRef={threadRef}
                  isStreaming={message.streaming}
                  streamingId={message.id}
                />
              )}
            </div>
          ))}
        </div>
      </div>

      {canSend && shell?.archivedAt == null ? (
        <form
          className="chat-content-lane shrink-0 space-y-2 pb-4"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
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
          <div className="flex items-end gap-2">
            <Textarea
              value={draft}
              placeholder={gt("Send a message")}
              aria-label={gt("Message")}
              rows={2}
              maxLength={120_000}
              disabled={pending}
              onChange={(event) => setDraft(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing)
                  return;
                event.preventDefault();
                void submit();
              }}
            />
            <Button type="submit" size="icon" disabled={!canSubmit} aria-label={gt("Send")}>
              <SendIcon aria-hidden />
            </Button>
          </div>
        </form>
      ) : null}
    </div>
  );
}
