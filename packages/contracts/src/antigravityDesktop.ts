import * as Schema from "effect/Schema";
import { IsoDateTime, ProjectId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

const sessionIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const prefix = "antigravity-desktop:";
export const AntigravityDesktopSessionId = Schema.String.check(Schema.isPattern(sessionIdPattern));

export function antigravityDesktopThreadId(sessionId: string): ThreadId {
  return ThreadId.make(prefix + sessionId.toLowerCase());
}

export function antigravityDesktopSessionId(threadId: ThreadId): string | null {
  if (!threadId.startsWith(prefix)) return null;
  const id = threadId.slice(prefix.length);
  return sessionIdPattern.test(id) ? id.toLowerCase() : null;
}

export const AntigravityDesktopListInput = Schema.Struct({ projectId: ProjectId });
export const AntigravityDesktopListResult = Schema.Struct({
  sessions: Schema.Array(
    Schema.Struct({
      sessionId: AntigravityDesktopSessionId,
      title: Schema.String,
      updatedAt: Schema.NullOr(IsoDateTime),
      importedThreadId: Schema.NullOr(ThreadId),
    }),
  ),
});
export type AntigravityDesktopListResult = typeof AntigravityDesktopListResult.Type;

export const AntigravityDesktopImportInput = Schema.Struct({
  projectId: ProjectId,
  sessionId: AntigravityDesktopSessionId,
});
export type AntigravityDesktopImportInput = typeof AntigravityDesktopImportInput.Type;

export const AntigravityDesktopThreadInput = Schema.Struct({ threadId: ThreadId });
export const AntigravityDesktopMessages = Schema.Struct({
  messages: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      role: Schema.Literals(["user", "assistant"]),
      text: Schema.String,
      streaming: Schema.Boolean,
      clientRequestId: Schema.optional(Schema.String),
    }),
  ),
  status: Schema.Literals(["idle", "running"]),
});
export type AntigravityDesktopMessages = typeof AntigravityDesktopMessages.Type;

export const AntigravityDesktopSendInput = Schema.Struct({
  ...AntigravityDesktopThreadInput.fields,
  text: TrimmedNonEmptyString.check(Schema.isMaxLength(120_000)),
  clientRequestId: Schema.String.check(Schema.isUUID(4)),
});
export type AntigravityDesktopSendInput = typeof AntigravityDesktopSendInput.Type;

export class AntigravityDesktopError extends Schema.TaggedError<AntigravityDesktopError>()(
  "AntigravityDesktopError",
  { message: Schema.String },
) {}
