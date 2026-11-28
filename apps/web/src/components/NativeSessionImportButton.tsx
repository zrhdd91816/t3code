import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import {
  ANTIGRAVITY_LOCAL_HISTORY_INSTANCE_ID,
  AgentSessionSource,
  AuthAccessWriteScope,
  ProviderInstanceId,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  type AcpRegistrySession,
  type ScopedProjectRef,
  type ServerProvider,
  type ThreadId,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useGT, useLocale } from "gt-react";
import { createLucideIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { agentSessionImport, agentSessionList } from "~/state/agentSessions";
import { useEnvironment, useEnvironmentProviders } from "~/state/environments";
import { antigravityDesktop } from "~/state/antigravityDesktop";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { buildThreadRouteParams } from "~/threadRoutes";
import { AntigravityDesktopIcon } from "./Icons";
import { MessageCopyButton } from "./chat/MessageCopyButton";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "./ui/dialog";
import { Input } from "./ui/input";
import { SharedTooltipTrigger } from "./ui/shared-tooltip";

const ConversationImportIcon = createLucideIcon("ConversationImport", [
  ["path", { d: "M10 4h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-6l-5 4v-4a2 2 0 0 1-2-2", key: "bubble" }],
  ["path", { d: "M2 10h12m-4-4 4 4-4 4", key: "arrow" }],
]);

type Session = Pick<
  AcpRegistrySession,
  "sessionId" | "title" | "updatedAt" | "importedThreadId" | "nativeHistoryPending"
>;

type ConversationSource =
  | ServerProvider
  | {
      readonly instanceId: ProviderInstanceId;
      readonly displayName: string;
      readonly desktop: true;
    };
const desktopSourceId = ProviderInstanceId.make("antigravityDesktop");

function isImported(session: Session): session is Session & { importedThreadId: ThreadId } {
  return session.importedThreadId !== null && session.nativeHistoryPending !== true;
}

function usesAcpHistory(provider: ServerProvider) {
  return (
    provider.nativeSessions?.canList === true &&
    (provider.nativeSessions.canLoad === true || provider.nativeSessions.canResume === true)
  );
}

function historyError(result: AtomCommandResult<unknown, unknown>, fallback: string) {
  if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return null;
  const cause = squashAtomCommandFailure(result);
  return cause instanceof Error ? cause.message : fallback;
}

export function NativeSessionImportButton({
  project,
  projectName,
  sidebarRowId,
  className,
}: {
  project: ScopedProjectRef;
  projectName: string;
  sidebarRowId?: string;
  className?: string;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const canRead = useEnvironmentScope(project.environmentId, AuthOrchestrationReadScope);
  const canImport = useEnvironmentScope(project.environmentId, AuthOrchestrationOperateScope);
  const label = gt("Import conversation");
  if (!canRead || !canImport) return null;
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <SharedTooltipTrigger
        label={label}
        render={
          <Button
            type="button"
            size="icon-xs"
            variant="ghost-muted"
            aria-label={label}
            aria-haspopup="dialog"
            className={className}
            data-sidebar-action-for={sidebarRowId}
            onClick={() => setOpen(true)}
          />
        }
      >
        <ConversationImportIcon aria-hidden />
      </SharedTooltipTrigger>
      {open ? (
        <DialogPopup className="max-w-xl">
          <DialogHeader>
            <DialogTitle>{label}</DialogTitle>
            <DialogDescription>{projectName}</DialogDescription>
          </DialogHeader>
          <SessionChooser
            key={JSON.stringify([project.environmentId, project.projectId])}
            project={project}
            onClose={() => setOpen(false)}
          />
        </DialogPopup>
      ) : null}
    </Dialog>
  );
}

function SessionChooser({ project, onClose }: { project: ScopedProjectRef; onClose: () => void }) {
  const gt = useGT();
  const locale = useLocale();
  const dateFormatter = new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
  });
  const navigate = useNavigate();
  const providers = useEnvironmentProviders().get(project.environmentId) ?? [];
  const supportsDesktop =
    useEnvironment(project.environmentId)?.serverConfig?.environment.capabilities
      .antigravityDesktop === true;
  const canAccess = useEnvironmentScope(project.environmentId, AuthAccessWriteScope);
  const choices: ConversationSource[] = providers.filter(
    (provider) =>
      provider.enabled &&
      provider.instanceId !== "devReplay" &&
      (usesAcpHistory(provider) ||
        (AgentSessionSource.literals.some((driver) => driver === provider.driver) &&
          provider.installed)),
  );
  if (supportsDesktop && canAccess) {
    choices.push({
      instanceId: desktopSourceId,
      displayName: gt("Antigravity Desktop"),
      desktop: true,
    });
  }
  const listDesktop = useAtomCommand(antigravityDesktop.list, { reportFailure: false });
  const importDesktop = useAtomCommand(antigravityDesktop.import, { reportFailure: false });
  const listAcp = useAtomCommand(serverEnvironment.listAcpRegistrySessions, {
    reportFailure: false,
  });
  const importAcp = useAtomCommand(serverEnvironment.importAcpRegistrySession, {
    reportFailure: false,
  });
  const listSaved = useAtomCommand(agentSessionList, { reportFailure: false });
  const importSaved = useAtomCommand(agentSessionImport, { reportFailure: false });
  const [selected, setSelected] = useState<ConversationSource | null>(null);
  const [sessions, setSessions] = useState<readonly Session[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [importing, setImporting] = useState<string | null>(null);
  const [pastedId, setPastedId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const visibleError = error ?? listError;
  const pendingList = useRef<AbortController | null>(null);
  const pendingImport = useRef<AbortController | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- 弹窗卸载时取消尚未完成的 RPC 请求。
  useEffect(
    () => () => {
      pendingList.current?.abort();
      pendingImport.current?.abort();
    },
    [],
  );

  const load = async (provider: ConversationSource, cursor?: string) => {
    pendingList.current?.abort();
    const request = new AbortController();
    pendingList.current = request;
    setSelected(provider);
    setLoading(true);
    setError(null);
    setListError(null);
    if (cursor === undefined) {
      if (selected?.instanceId !== provider.instanceId) setPastedId("");
      setSessions([]);
      setNextCursor(null);
    }
    const input = { instanceId: provider.instanceId, projectId: project.projectId };
    const result =
      "desktop" in provider
        ? await listDesktop(
            { environmentId: project.environmentId, input: { projectId: project.projectId } },
            { signal: request.signal },
          )
        : usesAcpHistory(provider)
          ? await listAcp(
              {
                environmentId: project.environmentId,
                input: { ...input, ...(cursor === undefined ? {} : { cursor }) },
              },
              { signal: request.signal },
            )
          : await listSaved(
              { environmentId: project.environmentId, input },
              { signal: request.signal },
            );
    if (request.signal.aborted) return;
    setLoading(false);
    if (result._tag !== "Success") {
      setListError(historyError(result, gt("Could not list conversations.")));
      return;
    }
    setSessions((previous) =>
      cursor === undefined
        ? result.value.sessions
        : [
            ...new Map(
              [...previous, ...result.value.sessions].map((session) => [
                session.sessionId,
                session,
              ]),
            ).values(),
          ],
    );
    setNextCursor("nextCursor" in result.value ? result.value.nextCursor : null);
  };

  const openThread = (threadId: ThreadId) => {
    onClose();
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(project.environmentId, threadId)),
    });
  };

  const importSession = async (sessionId: string, session?: Session) => {
    if (selected === null || pendingImport.current !== null || sessionId === "") return;
    if (session && isImported(session)) {
      openThread(session.importedThreadId);
      return;
    }
    if (
      "desktop" in selected &&
      !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(sessionId)
    ) {
      setError(gt("Enter a valid Antigravity conversation ID."));
      return;
    }
    const request = new AbortController();
    pendingImport.current = request;
    setImporting(sessionId);
    setError(null);
    const selection = { instanceId: selected.instanceId, sessionId };
    const result =
      "desktop" in selected
        ? await importDesktop(
            {
              environmentId: project.environmentId,
              input: { projectId: project.projectId, sessionId },
            },
            { signal: request.signal },
          )
        : usesAcpHistory(selected)
          ? await importAcp(
              {
                environmentId: project.environmentId,
                input: {
                  ...selection,
                  projectId: project.projectId,
                  ...(session === undefined
                    ? { verifySessionId: true as const }
                    : { title: session.title?.trim() || null, updatedAt: session.updatedAt }),
                },
              },
              { signal: request.signal },
            )
          : await importSaved(
              {
                environmentId: project.environmentId,
                input: { projectId: project.projectId, selection },
              },
              { signal: request.signal },
            );
    if (request.signal.aborted) return;
    pendingImport.current = null;
    setImporting(null);
    if (result._tag === "Success" && result.value.threadId !== undefined) {
      openThread(result.value.threadId);
      return;
    }
    setError(
      historyError(result, gt("Could not import this conversation.")) ??
        gt("Could not import this conversation."),
    );
  };

  return (
    <DialogPanel>
      <div className="space-y-2">
        <p className="text-sm font-medium">{gt("Choose a source")}</p>
        {choices.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {gt("No sources with importable history are available.")}
          </p>
        ) : (
          <div className="flex flex-wrap gap-2" role="group" aria-label={gt("Choose a source")}>
            {choices.map((provider) => (
              <Button
                key={provider.instanceId}
                type="button"
                size="sm"
                variant={selected?.instanceId === provider.instanceId ? "default" : "outline"}
                aria-pressed={selected?.instanceId === provider.instanceId}
                disabled={importing !== null}
                onClick={() => void load(provider)}
              >
                {"desktop" in provider ? <AntigravityDesktopIcon aria-hidden /> : null}
                {provider.instanceId === ANTIGRAVITY_LOCAL_HISTORY_INSTANCE_ID
                  ? "Antigravity"
                  : provider.displayName}
              </Button>
            ))}
          </div>
        )}
      </div>
      {selected !== null ? (
        <form
          className="flex items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            const sessionId = pastedId.trim();
            void importSession(
              sessionId,
              sessions.find((session) => session.sessionId === sessionId),
            );
          }}
        >
          <Input
            aria-label={gt("Thread ID")}
            placeholder={gt("Paste a thread ID")}
            font="mono"
            className="flex-1"
            value={pastedId}
            maxLength={1024}
            autoComplete="off"
            spellCheck={false}
            disabled={importing !== null}
            onChange={(event) => setPastedId(event.currentTarget.value)}
          />
          <Button type="submit" size="sm" disabled={importing !== null || pastedId.trim() === ""}>
            {importing !== null && importing === pastedId.trim()
              ? gt("Importing")
              : gt("Import", { $context: "verb" })}
          </Button>
        </form>
      ) : null}
      {visibleError !== null ? (
        <p role="alert" className="text-sm text-destructive">
          {visibleError}
        </p>
      ) : null}
      {selected !== null ? (
        <div aria-busy={loading} className="space-y-2">
          {loading ? (
            <p role="status" className="text-sm text-muted-foreground">
              {gt("Loading…")}
            </p>
          ) : null}
          {!loading && visibleError === null && sessions.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {gt("No conversations found for this project.")}
            </p>
          ) : null}
          {sessions.length > 0 ? (
            <ul className="divide-y divide-border rounded-md border border-border">
              {sessions.map((session) => {
                const time = session.updatedAt === null ? NaN : Date.parse(session.updatedAt);
                return (
                  <li
                    key={session.sessionId}
                    className="flex items-center justify-between gap-3 px-3 py-2"
                  >
                    <div className="min-w-0">
                      <SharedTooltipTrigger
                        label={session.title || session.sessionId}
                        render={<div className="truncate text-sm font-medium" />}
                      >
                        {session.title || session.sessionId}
                      </SharedTooltipTrigger>
                      {Number.isFinite(time) ? (
                        <div className="text-xs text-muted-foreground">
                          {dateFormatter.format(time)}
                        </div>
                      ) : null}
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <MessageCopyButton
                        text={session.sessionId}
                        label={gt("Copy thread ID")}
                        size="icon-xs"
                        variant="ghost"
                      />
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={loading || importing !== null}
                        onClick={() => void importSession(session.sessionId, session)}
                      >
                        {importing === session.sessionId
                          ? gt("Importing")
                          : !isImported(session)
                            ? gt("Import", { $context: "verb" })
                            : gt("Open")}
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ul>
          ) : null}
          {nextCursor !== null ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={loading || importing !== null}
              onClick={() => void load(selected, nextCursor)}
            >
              {gt("Load more")}
            </Button>
          ) : null}
        </div>
      ) : null}
    </DialogPanel>
  );
}
