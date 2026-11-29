import * as Schema from "effect/Schema";
import { IsoDateTime, ProjectId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import {
  PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
  PROVIDER_SEND_TURN_SUPPORTED_IMAGE_MIME_TYPES,
} from "./chatAttachment.ts";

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
      createdAt: Schema.optional(IsoDateTime),
      updatedAt: Schema.optional(IsoDateTime),
    }),
  ),
  status: Schema.Literals(["idle", "running"]),
});
export type AntigravityDesktopMessages = typeof AntigravityDesktopMessages.Type;

const DesktopModelId = TrimmedNonEmptyString.check(Schema.isMaxLength(160));
export const ANTIGRAVITY_DESKTOP_MEDIA_MAX_BYTES = 4 * 1024 * 1024;
export const ANTIGRAVITY_DESKTOP_MEDIA_MAX_COUNT = 4;
const maxBase64Length = Math.ceil(ANTIGRAVITY_DESKTOP_MEDIA_MAX_BYTES / 3) * 4;
const desktopMediaType = Schema.Literals([
  ...PROVIDER_SEND_TURN_SUPPORTED_IMAGE_MIME_TYPES,
  "application/pdf",
]);
export type AntigravityDesktopMediaType = typeof desktopMediaType.Type;
export function isAntigravityDesktopMediaType(
  mimeType: string,
): mimeType is AntigravityDesktopMediaType {
  return desktopMediaType.literals.some((type) => type === mimeType);
}

export const AntigravityDesktopComposerOptions = Schema.Struct({
  selectedModelId: Schema.NullOr(DesktopModelId),
  models: Schema.Array(
    Schema.Struct({
      id: DesktopModelId,
      label: TrimmedNonEmptyString,
      mediaTypes: Schema.Array(desktopMediaType),
    }),
  ),
});
export type AntigravityDesktopComposerOptions = typeof AntigravityDesktopComposerOptions.Type;

export const AntigravityDesktopPermissionMode = Schema.Literals([
  "inherit",
  "request-review",
  "default",
  "auto",
  "turbo",
]);
export type AntigravityDesktopPermissionMode = typeof AntigravityDesktopPermissionMode.Type;

export const AntigravityDesktopPermissionInput = Schema.Struct({
  ...AntigravityDesktopThreadInput.fields,
  mode: AntigravityDesktopPermissionMode,
});
export type AntigravityDesktopPermissionInput = typeof AntigravityDesktopPermissionInput.Type;

const desktopAttachment = Schema.Struct({
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(255)),
  mimeType: desktopMediaType,
  data: Schema.String.check(
    Schema.isMaxLength(maxBase64Length),
    Schema.isPattern(/^[A-Za-z0-9+/]+={0,2}$/),
  ),
});
export type AntigravityDesktopAttachment = typeof desktopAttachment.Type;

export const AntigravityDesktopSendInput = Schema.Struct({
  ...AntigravityDesktopThreadInput.fields,
  text: TrimmedNonEmptyString.check(Schema.isMaxLength(PROVIDER_SEND_TURN_MAX_INPUT_CHARS)),
  clientRequestId: Schema.String.check(Schema.isUUID(4)),
  modelId: Schema.optional(DesktopModelId),
  attachments: Schema.optional(
    Schema.Array(desktopAttachment).check(Schema.isMaxLength(ANTIGRAVITY_DESKTOP_MEDIA_MAX_COUNT)),
  ),
}).check(
  Schema.makeFilter(({ attachments }) => {
    const encodedLength = attachments?.reduce((total, file) => total + file.data.length, 0) ?? 0;
    return (
      encodedLength <= maxBase64Length + (ANTIGRAVITY_DESKTOP_MEDIA_MAX_COUNT - 1) * 4 ||
      "Attachments exceed the total size limit."
    );
  }),
);
export type AntigravityDesktopSendInput = typeof AntigravityDesktopSendInput.Type;

export class AntigravityDesktopError extends Schema.TaggedError<AntigravityDesktopError>()(
  "AntigravityDesktopError",
  { message: Schema.String },
) {}
