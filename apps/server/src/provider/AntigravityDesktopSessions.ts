// @effect-diagnostics nodeBuiltinImport:off -- 桌面后端的证书只在固定回环连接上单独处理。
import * as NodeHttps from "node:https";
import * as NodeURL from "node:url";
import {
  ANTIGRAVITY_DEFAULT_MODEL,
  ANTIGRAVITY_DESKTOP_MEDIA_MAX_BYTES,
  AntigravityDesktopError,
  CommandId,
  ProviderInstanceId,
  antigravityDesktopSessionId,
  antigravityDesktopThreadId,
  isAntigravityDesktopMediaType,
  PROVIDER_SEND_TURN_SUPPORTED_IMAGE_MIME_TYPES,
  type AntigravityDesktopComposerOptions,
  type AntigravityDesktopImportInput,
  type AntigravityDesktopListResult,
  type AntigravityDesktopMessages,
  type AntigravityDesktopPermissionInput,
  type AntigravityDesktopPermissionMode,
  type AntigravityDesktopSendInput,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import { isProcessAlive } from "../serverRuntimeState.ts";
import * as ServerRuntimeStartup from "../serverRuntimeStartup.ts";
import * as ServerSettings from "../serverSettings.ts";

type JsonRecord = Record<string, unknown>;
interface Backend {
  readonly port: number;
  readonly token: string;
}
type NativeMethod =
  | "GetAllCascadeTrajectories"
  | "GetCascadeTrajectory"
  | "GetCascadeModelConfigData"
  | "UpdateConversationAnnotations"
  | "SendUserCascadeMessage";

const maxResponseBytes = 24 * 1024 * 1024;
const offline = new AntigravityDesktopError({
  message: "Open the Antigravity desktop app on this machine and try again.",
});
const missing = new AntigravityDesktopError({
  message: "This conversation was not found in the running Antigravity desktop app.",
});
const unlinked = new AntigravityDesktopError({
  message: "This Antigravity desktop conversation has not been imported.",
});
const permissionUnavailable = new AntigravityDesktopError({
  message: "Could not read the permission preset for this Antigravity Desktop conversation.",
});
const permissionUnconfirmed = new AntigravityDesktopError({
  message: "Antigravity Desktop could not confirm the conversation permission change.",
});
const nativePermissionPresets = {
  inherit: "AGENT_PERMISSION_PRESET_UNSPECIFIED",
  "request-review": "AGENT_PERMISSION_PRESET_REQUEST_REVIEW",
  default: "AGENT_PERMISSION_PRESET_DEFAULT",
  auto: "AGENT_PERMISSION_PRESET_AUTO",
  turbo: "AGENT_PERMISSION_PRESET_TURBO",
} as const satisfies Record<AntigravityDesktopPermissionMode, string>;

function record(value: unknown): JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as JsonRecord)
    : {};
}

function records(value: unknown): readonly JsonRecord[] {
  return Array.isArray(value) ? value.map(record) : [];
}

function string(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function nativeTimestamp(value: unknown): string | undefined {
  return Option.getOrUndefined(Option.map(DateTime.make(string(value)), DateTime.formatIso));
}

function backendFromFile(text: string): Backend | null {
  try {
    const state = record(JSON.parse(text));
    const { pid, httpsPort: port, csrfToken: token } = state;
    return typeof pid === "number" &&
      Number.isSafeInteger(pid) &&
      pid > 0 &&
      typeof port === "number" &&
      Number.isSafeInteger(port) &&
      port >= 1024 &&
      port <= 65535 &&
      typeof token === "string" &&
      /^[\x21-\x7e]{16,512}$/.test(token) &&
      isProcessAlive(pid)
      ? { port, token }
      : null;
  } catch {
    return null;
  }
}

function callDesktop(backend: Backend, method: NativeMethod, input: JsonRecord) {
  return Effect.tryPromise({
    try: (signal) =>
      new Promise<JsonRecord | null>((resolve, reject) => {
        const payload = JSON.stringify(input);
        // 本机发现文件只提供端口和凭据，目标主机和 RPC 方法由服务限定。
        const request = NodeHttps.request(
          {
            host: "127.0.0.1",
            port: backend.port,
            path: "/exa.language_server_pb.LanguageServerService/" + method,
            method: "POST",
            agent: false,
            rejectUnauthorized: false,
            signal: AbortSignal.any([signal, AbortSignal.timeout(8_000)]),
            headers: {
              "Content-Type": "application/json",
              "Content-Length": Buffer.byteLength(payload),
              "Connect-Protocol-Version": "1",
              "X-Codeium-Csrf-Token": backend.token,
            },
          },
          (response) => {
            if (response.statusCode === 404) {
              response.resume();
              resolve(null);
              return;
            }
            if (response.statusCode !== 200) {
              response.resume();
              reject(new Error("Unexpected desktop RPC status"));
              return;
            }
            const chunks: Uint8Array[] = [];
            let size = 0;
            response.on("error", reject);
            response.on("data", (chunk: Buffer) => {
              size += chunk.byteLength;
              if (size > maxResponseBytes) {
                response.destroy(new Error("Desktop RPC response exceeded the size limit"));
                return;
              }
              chunks.push(chunk);
            });
            response.on("end", () => {
              try {
                resolve(record(JSON.parse(Buffer.concat(chunks).toString("utf8"))));
              } catch (cause) {
                reject(cause);
              }
            });
          },
        );
        request.on("error", reject);
        request.end(payload);
      }),
    catch: () =>
      new AntigravityDesktopError({
        message:
          method === "SendUserCascadeMessage"
            ? "Antigravity Desktop could not confirm the message. Check the conversation before retrying."
            : method === "UpdateConversationAnnotations"
              ? permissionUnconfirmed.message
              : "Could not read from the running Antigravity desktop app.",
      }),
  });
}

function transcript(data: JsonRecord): AntigravityDesktopMessages {
  const steps = records(record(data.trajectory).steps);
  const messages = steps.flatMap((step, index): AntigravityDesktopMessages["messages"] => {
    const role =
      step.type === "CORTEX_STEP_TYPE_USER_INPUT"
        ? "user"
        : step.type === "CORTEX_STEP_TYPE_PLANNER_RESPONSE" ||
            step.type === "CORTEX_STEP_TYPE_ERROR_MESSAGE"
          ? "assistant"
          : null;
    if (role === null) return [];
    const user = record(step.userInput);
    const assistant = record(step.plannerResponse);
    const error = record(record(step.errorMessage).error);
    const text =
      role === "user"
        ? records(user.items)
            .map((item) => string(item.text))
            .filter(Boolean)
            .join("\n") ||
          string(user.query) ||
          string(user.userResponse)
        : string(assistant.modifiedResponse) ||
          string(assistant.response) ||
          string(error.userErrorMessage);
    if (!text.trim()) return [];
    const clientRequestId = role === "user" ? string(user.clientMessageId) : "";
    const metadata = record(step.metadata);
    const createdAt = nativeTimestamp(metadata.createdAt);
    const updatedAt = nativeTimestamp(metadata.completedAt) ?? createdAt;
    return [
      {
        id: String(index),
        role,
        text,
        streaming: step.status === "CORTEX_STEP_STATUS_GENERATING",
        ...(clientRequestId === "" ? {} : { clientRequestId }),
        ...(createdAt === undefined ? {} : { createdAt }),
        ...(updatedAt === undefined ? {} : { updatedAt }),
      },
    ];
  });
  return {
    messages,
    status: data.status === "CASCADE_RUN_STATUS_RUNNING" ? "running" : "idle",
  };
}

export class AntigravityDesktopSessions extends Context.Service<
  AntigravityDesktopSessions,
  {
    readonly list: (
      projectId: ProjectId,
    ) => Effect.Effect<AntigravityDesktopListResult, AntigravityDesktopError>;
    readonly importSession: (
      input: AntigravityDesktopImportInput,
    ) => Effect.Effect<{ threadId: ThreadId }, AntigravityDesktopError>;
    readonly read: (
      threadId: ThreadId,
    ) => Effect.Effect<AntigravityDesktopMessages, AntigravityDesktopError>;
    readonly composerOptions: (
      threadId: ThreadId,
    ) => Effect.Effect<AntigravityDesktopComposerOptions, AntigravityDesktopError>;
    readonly permission: (
      threadId: ThreadId,
    ) => Effect.Effect<AntigravityDesktopPermissionMode, AntigravityDesktopError>;
    readonly setPermission: (
      input: AntigravityDesktopPermissionInput,
    ) => Effect.Effect<AntigravityDesktopPermissionMode, AntigravityDesktopError>;
    readonly send: (
      input: AntigravityDesktopSendInput,
    ) => Effect.Effect<void, AntigravityDesktopError>;
  }
>()("t3/provider/AntigravityDesktopSessions") {}

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* HostProcess.HomeDirectory;
  const projects = yield* ProjectService.ProjectService;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const startup = yield* ServerRuntimeStartup.ServerRuntimeStartup;
  const random = yield* SecureRandom.SecureRandom;
  const settings = yield* ServerSettings.ServerSettingsService;
  const daemonDirectory = path.join(home, ".gemini", "antigravity", "daemon");

  const discover = Effect.fn("AntigravityDesktop.discover")(function* () {
    const filenames = yield* fs.readDirectory(daemonDirectory).pipe(Effect.orElseSucceed(() => []));
    const records = yield* Effect.forEach(
      filenames.filter((name) => /^[\w.-]+\.json$/.test(name)),
      (name) => {
        const file = path.join(daemonDirectory, name);
        return fs.stat(file).pipe(
          Effect.flatMap((info) =>
            info.size <= 16_384 ? fs.readFileString(file) : Effect.succeed(""),
          ),
          Effect.map(backendFromFile),
          Effect.orElseSucceed(() => null),
        );
      },
      { concurrency: 4 },
    );
    const backends = [
      ...new Map(
        records.flatMap((entry) => (entry ? [[entry.port, entry] as const] : [])),
      ).values(),
    ];
    if (backends.length === 0) return yield* offline;
    return backends;
  });

  const getProject = Effect.fn("AntigravityDesktop.getProject")(function* (projectId: ProjectId) {
    const result = yield* projects
      .getById(projectId)
      .pipe(
        Effect.mapError(
          () => new AntigravityDesktopError({ message: "The T3 Code project is unavailable." }),
        ),
      );
    if (Option.isNone(result)) {
      return yield* new AntigravityDesktopError({ message: "The T3 Code project is unavailable." });
    }
    return result.value;
  });

  const findNative = Effect.fn("AntigravityDesktop.findNative")(function* (sessionId: string) {
    const backends = yield* discover();
    let failed = false;
    for (const backend of backends) {
      const data = yield* callDesktop(backend, "GetCascadeTrajectory", {
        cascadeId: sessionId,
        trajectoryVerbosity: "CLIENT_TRAJECTORY_VERBOSITY_PROD_UI",
      }).pipe(
        Effect.catch(() => {
          failed = true;
          return Effect.succeed(null);
        }),
      );
      if (data !== null && string(record(data.trajectory).cascadeId).toLowerCase() === sessionId) {
        return { backend, data };
      }
    }
    return yield* failed ? offline : missing;
  });

  const shell = Effect.fn("AntigravityDesktop.shell")(function* (threadId: ThreadId) {
    return yield* threads.getThreadShell(threadId).pipe(Effect.mapError(() => unlinked));
  });

  const requireSession = Effect.fn("AntigravityDesktop.requireSession")(function* (
    threadId: ThreadId,
  ) {
    const id = antigravityDesktopSessionId(threadId);
    if (id === null) return yield* unlinked;
    const existing = yield* shell(threadId);
    if (existing === null || existing.deletedAt !== null) return yield* unlinked;
    return id;
  });

  const list = Effect.fn("AntigravityDesktop.list")(function* (projectId: ProjectId) {
    const project = yield* getProject(projectId);
    const backends = yield* discover();
    const pages = yield* Effect.forEach(
      backends,
      (backend) =>
        callDesktop(backend, "GetAllCascadeTrajectories", {}).pipe(
          Effect.orElseSucceed(() => null),
        ),
      { concurrency: 3 },
    );
    if (pages.every((page) => page === null)) return yield* offline;
    const summaries = new Map<string, JsonRecord>();
    for (const page of pages) {
      for (const [id, data] of Object.entries(record(page?.trajectorySummaries))) {
        summaries.set(id.toLowerCase(), record(data));
      }
    }
    const candidates = [...summaries]
      .flatMap(([id, summary]) => {
        if (antigravityDesktopSessionId(antigravityDesktopThreadId(id)) === null) return [];
        const matchesProject = records(summary.workspaces).some((workspace) => {
          for (const uri of [workspace.workspaceFolderAbsoluteUri, workspace.gitRootAbsoluteUri]) {
            if (typeof uri !== "string") continue;
            try {
              const relative = path.relative(project.workspaceRoot, NodeURL.fileURLToPath(uri));
              if (
                relative !== ".." &&
                !relative.startsWith(".." + path.sep) &&
                !path.isAbsolute(relative)
              ) {
                return true;
              }
            } catch {
              continue;
            }
          }
          return false;
        });
        if (!matchesProject) return [];
        const timestamp = DateTime.make(string(summary.lastModifiedTime));
        const updatedAt = Option.getOrNull(Option.map(timestamp, DateTime.formatIso));
        return [{ id, title: string(summary.summary), updatedAt }];
      })
      .sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
    const sessions = yield* Effect.forEach(
      candidates.slice(0, 200),
      (entry) =>
        Effect.gen(function* () {
          const threadId = antigravityDesktopThreadId(entry.id);
          const known = yield* shell(threadId);
          return {
            sessionId: entry.id,
            title: entry.title,
            updatedAt: entry.updatedAt,
            importedThreadId: known !== null && known.deletedAt === null ? threadId : null,
          };
        }),
      { concurrency: 6 },
    );
    return { sessions };
  });

  const importSession = Effect.fn("AntigravityDesktop.importSession")(function* (
    input: AntigravityDesktopImportInput,
  ) {
    yield* getProject(input.projectId);
    const sessionId = input.sessionId.toLowerCase();
    const threadId = antigravityDesktopThreadId(sessionId);
    const existing = yield* shell(threadId);
    if (existing !== null && existing.deletedAt === null) return { threadId };

    const { backend, data } = yield* findNative(sessionId);
    const summaries = yield* callDesktop(backend, "GetAllCascadeTrajectories", {}).pipe(
      Effect.orElseSucceed(() => null),
    );
    const summary = record(record(summaries?.trajectorySummaries)[sessionId]);
    const firstUserMessage = transcript(data).messages.find((message) => message.role === "user");
    const title = (
      string(summary.summary).trim() ||
      firstUserMessage?.text.trim().split("\n")[0] ||
      "Antigravity Desktop"
    )
      .slice(0, 120)
      .trim();
    const commandId = CommandId.make(yield* random.uuidV4());
    return yield* startup
      .enqueueCommand(
        threads.dispatch({
          type: "thread.create",
          commandId,
          threadId,
          projectId: input.projectId,
          title,
          modelSelection: {
            instanceId: ProviderInstanceId.make("antigravity"),
            model: ANTIGRAVITY_DEFAULT_MODEL,
          },
          runtimeMode: "approval-required",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          createdBy: "user",
          creationSource: "web",
        }),
      )
      .pipe(
        Effect.as({ threadId }),
        Effect.tapError((cause) =>
          Effect.logWarning("Could not create an Antigravity desktop thread in T3 Code", cause),
        ),
        Effect.catch(() =>
          shell(threadId).pipe(
            Effect.flatMap((raced) =>
              raced !== null && raced.deletedAt === null
                ? Effect.succeed({ threadId })
                : Effect.fail(
                    new AntigravityDesktopError({
                      message: "Could not add this conversation to the T3 Code project.",
                    }),
                  ),
            ),
          ),
        ),
      );
  });

  const read = Effect.fn("AntigravityDesktop.read")(function* (threadId: ThreadId) {
    const sessionId = yield* requireSession(threadId);
    const { data } = yield* findNative(sessionId);
    return transcript(data);
  });

  const loadComposerOptions = Effect.fn("AntigravityDesktop.loadComposerOptions")(function* (
    backend: Backend,
    data: JsonRecord,
  ) {
    const catalog = yield* callDesktop(backend, "GetCascadeModelConfigData", {});
    const models = records(catalog?.clientModelConfigs).flatMap((model) => {
      const planModel = string(record(model.modelOrAlias).model);
      if (!planModel || model.disabled === true) return [];
      const modelName = string(model.modelId);
      const id = modelName || planModel;
      const supported = Array.isArray(model.supportedMimeTypes)
        ? model.supportedMimeTypes.map(string).filter(isAntigravityDesktopMediaType)
        : [];
      const mediaTypes =
        supported.length > 0 || model.supportsImages !== true
          ? supported
          : [...PROVIDER_SEND_TURN_SUPPORTED_IMAGE_MIME_TYPES];
      return [{ id, label: string(model.label).trim() || id, planModel, modelName, mediaTypes }];
    });
    const previous = records(record(data.trajectory).steps).findLast(
      (step) => step.type === "CORTEX_STEP_TYPE_USER_INPUT",
    );
    const config = record(record(previous?.userInput).userConfig);
    const planner = record(config.plannerConfig);
    const previousModel = string(record(planner.requestedModel).model) || string(planner.planModel);
    const defaultModel = string(
      record(record(catalog?.defaultOverrideModelConfig).modelOrAlias).model,
    );
    const selected =
      models.find((model) => model.planModel === previousModel) ??
      models.find((model) => model.planModel === defaultModel) ??
      models[0];
    return { models, selected, config, planner };
  });

  const composerOptions = Effect.fn("AntigravityDesktop.composerOptions")(function* (
    threadId: ThreadId,
  ) {
    const sessionId = yield* requireSession(threadId);
    const { backend, data } = yield* findNative(sessionId);
    const { models, selected } = yield* loadComposerOptions(backend, data);
    return {
      selectedModelId: selected?.id ?? null,
      models: models.map(({ id, label, mediaTypes }) => ({ id, label, mediaTypes })),
    };
  });

  const readNativePermission = Effect.fn("AntigravityDesktop.readNativePermission")(function* (
    backend: Backend,
    sessionId: string,
  ) {
    const data = yield* callDesktop(backend, "GetAllCascadeTrajectories", {});
    const summary = record(data?.trajectorySummaries)[sessionId];
    if (summary === undefined) return yield* permissionUnavailable;
    const preset = record(record(summary).annotations).permissionPreset;
    if (preset === undefined) return "inherit" as const;
    const mode = (Object.keys(nativePermissionPresets) as AntigravityDesktopPermissionMode[]).find(
      (candidate) => nativePermissionPresets[candidate] === preset,
    );
    if (mode === undefined) return yield* permissionUnavailable;
    return mode;
  });

  const permission = Effect.fn("AntigravityDesktop.permission")(function* (threadId: ThreadId) {
    const sessionId = yield* requireSession(threadId);
    const { backend } = yield* findNative(sessionId);
    return yield* readNativePermission(backend, sessionId);
  });

  const setPermission = Effect.fn("AntigravityDesktop.setPermission")(function* (
    input: AntigravityDesktopPermissionInput,
  ) {
    const sessionId = yield* requireSession(input.threadId);
    const ceiling = settings.managedPolicy?.limits?.maxRuntimeMode;
    if (ceiling !== undefined && ceiling !== "full-access") {
      return yield* new AntigravityDesktopError({
        message: "This environment's runtime policy does not allow changing desktop permissions.",
      });
    }
    const { backend } = yield* findNative(sessionId);
    // 只合并原会话的权限预设，保留标题等其他标注以及桌面应用的项目和全局设置。
    const result = yield* callDesktop(backend, "UpdateConversationAnnotations", {
      cascadeId: sessionId,
      annotations: { permissionPreset: nativePermissionPresets[input.mode] },
      mergeAnnotations: true,
    });
    if (result === null) return yield* permissionUnconfirmed;
    const confirmed = yield* readNativePermission(backend, sessionId).pipe(
      Effect.mapError(() => permissionUnconfirmed),
    );
    if (confirmed !== input.mode) return yield* permissionUnconfirmed;
    return confirmed;
  });

  const send = Effect.fn("AntigravityDesktop.send")(function* (input: AntigravityDesktopSendInput) {
    const sessionId = yield* requireSession(input.threadId);
    const ceiling = settings.managedPolicy?.limits?.maxRuntimeMode;
    if (ceiling !== undefined && ceiling !== "full-access") {
      return yield* new AntigravityDesktopError({
        message: "This environment's runtime policy does not allow sending to the desktop app.",
      });
    }
    const { backend, data } = yield* findNative(sessionId);
    const { models, selected, config, planner } = yield* loadComposerOptions(backend, data);
    const entry =
      input.modelId === undefined ? selected : models.find((model) => model.id === input.modelId);
    if (!entry) {
      return yield* new AntigravityDesktopError({
        message:
          input.modelId === undefined
            ? "Antigravity Desktop has no available model. Check that you are signed in."
            : "The selected model is no longer available in Antigravity Desktop.",
      });
    }
    const media = input.attachments ?? [];
    let totalBytes = 0;
    for (const attachment of media) {
      const decoded = Buffer.from(attachment.data, "base64");
      totalBytes += decoded.length;
      if (
        !entry.mediaTypes.includes(attachment.mimeType) ||
        decoded.length === 0 ||
        decoded.toString("base64") !== attachment.data ||
        totalBytes > ANTIGRAVITY_DESKTOP_MEDIA_MAX_BYTES
      ) {
        return yield* new AntigravityDesktopError({
          message:
            "An attachment is invalid or unsupported by the selected Antigravity Desktop model.",
        });
      }
    }
    const result = yield* callDesktop(backend, "SendUserCascadeMessage", {
      cascadeId: sessionId,
      items: [{ text: input.text }],
      ...(media.length > 0
        ? {
            media: media.map(({ name, mimeType, data }) => ({
              description: name,
              mimeType,
              inlineData: data,
            })),
          }
        : {}),
      clientMessageId: input.clientRequestId,
      deliveryStrategy: "MESSAGE_DELIVERY_STRATEGY_WHEN_IDLE",
      metadata: { ideName: "antigravity", extensionName: "antigravity" },
      cascadeConfig: {
        ...config,
        plannerConfig: {
          ...planner,
          planModel: entry.planModel,
          requestedModel: { model: entry.planModel },
          modelName: entry.modelName,
        },
      },
    });
    if (result === null) return yield* missing;
  });

  return AntigravityDesktopSessions.of({
    list,
    importSession,
    read,
    composerOptions,
    permission,
    setPermission,
    send,
  });
});

export const layer = Layer.effect(AntigravityDesktopSessions, make);
