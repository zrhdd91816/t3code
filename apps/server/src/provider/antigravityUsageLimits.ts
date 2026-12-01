import type { ServerProviderUsageLimits, ServerProviderUsageWindow } from "@t3tools/contracts";
import { collectUint8StreamText } from "@t3tools/provider-core/server/collectStreamText";
import {
  clampPercent,
  makeUnavailableUsageLimits,
  makeUsageLimits,
} from "@t3tools/provider-core/server/usageLimits";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

const SESSION_MINS = 5 * 60;
const WEEK_MINS = 7 * 24 * 60;
const CLI_PRINT_TIMEOUT = "15s";
const CLI_PROCESS_TIMEOUT = "20 seconds";
const MAX_OUTPUT_BYTES = 256 * 1024;

const AntigravityCliUsageBucket = Schema.Struct({
  id: Schema.String,
  name: Schema.optional(Schema.String),
  window: Schema.optional(Schema.String),
  remaining_fraction: Schema.Number,
  reset_time: Schema.optional(Schema.NullOr(Schema.String)),
});

const AntigravityCliUsageGroup = Schema.Struct({
  name: Schema.String,
  buckets: Schema.Array(AntigravityCliUsageBucket),
});

const AntigravityCliUsageResponse = Schema.Struct({
  status: Schema.String,
  command: Schema.Struct({
    name: Schema.String,
    data: Schema.Struct({
      groups: Schema.Array(AntigravityCliUsageGroup),
    }),
  }),
});

const decodeUsageResponse = Schema.decodeUnknownOption(
  Schema.fromJsonString(AntigravityCliUsageResponse),
);

function parseWindowKind(
  window: string | undefined,
): Pick<ServerProviderUsageWindow, "kind" | "windowDurationMins"> {
  switch (window?.trim().toLowerCase()) {
    case "5h":
    case "session":
      return { kind: "session", windowDurationMins: SESSION_MINS };
    case "weekly":
      return { kind: "weekly", windowDurationMins: WEEK_MINS };
    case "monthly":
      return { kind: "monthly" };
    default:
      return { kind: "other" };
  }
}

function windowKindTitle(kind: ServerProviderUsageWindow["kind"]): string | undefined {
  switch (kind) {
    case "session":
      return "Session";
    case "weekly":
      return "Weekly";
    case "monthly":
      return "Monthly";
    case "other":
      return undefined;
  }
}

function shortGroupName(name: string): string {
  return name
    .trim()
    .replace(/\s+models$/iu, "")
    .trim();
}

function formatWindowLabel(input: {
  readonly groupName: string;
  readonly groupCount: number;
  readonly kind: ServerProviderUsageWindow["kind"];
  readonly bucketName: string | undefined;
  readonly bucketId: string;
}): string {
  const kindTitle = windowKindTitle(input.kind);
  const group = shortGroupName(input.groupName);
  if (kindTitle && input.groupCount > 1 && group.length > 0) {
    return `${kindTitle} · ${group}`;
  }
  if (kindTitle) return kindTitle;
  const fallback = input.bucketName?.trim() || input.bucketId;
  return input.groupCount > 1 && group.length > 0 ? `${group} · ${fallback}` : fallback;
}

function parseResetTime(value: string | null | undefined): string | undefined {
  if (!value) return undefined;
  const parsed = DateTime.make(value);
  if (Option.isNone(parsed)) return undefined;
  // agy 用 Unix 时间戳 0 表示尚未开始倒计时的窗口。
  if (DateTime.toEpochMillis(parsed.value) <= 0) return undefined;
  return DateTime.formatIso(parsed.value);
}

function extractJsonResponse(stdout: string) {
  const trimmed = stdout.trim();
  if (!trimmed) return Option.none();
  const direct = decodeUsageResponse(trimmed);
  if (Option.isSome(direct)) return direct;
  // agy 有时会在 stdout 的 JSON 前输出日志。
  for (const line of trimmed.split(/\r?\n/u).reverse()) {
    const candidate = line.trim();
    if (!candidate.startsWith("{")) continue;
    const decoded = decodeUsageResponse(candidate);
    if (Option.isSome(decoded)) return decoded;
  }
  return Option.none();
}

export function parseAntigravityCliUsageOutput(
  stdout: string,
  checkedAt: string,
): ServerProviderUsageLimits | undefined {
  const decoded = extractJsonResponse(stdout);
  if (Option.isNone(decoded)) return undefined;
  const response = decoded.value;
  if (response.status !== "SUCCESS" || response.command.name !== "usage") {
    return undefined;
  }
  const { groups } = response.command.data;
  const windows: ServerProviderUsageWindow[] = [];
  const seenIds = new Set<string>();
  for (const group of groups) {
    for (const bucket of group.buckets) {
      const id = bucket.id.trim();
      if (!id || seenIds.has(id) || !Number.isFinite(bucket.remaining_fraction)) continue;
      seenIds.add(id);
      const { kind, windowDurationMins } = parseWindowKind(bucket.window);
      const resetsAt = parseResetTime(bucket.reset_time);
      windows.push({
        id,
        kind,
        label: formatWindowLabel({
          groupName: group.name,
          groupCount: groups.length,
          kind,
          bucketName: bucket.name,
          bucketId: id,
        }),
        usedPercent: clampPercent((1 - bucket.remaining_fraction) * 100),
        ...(resetsAt !== undefined ? { resetsAt } : {}),
        ...(windowDurationMins !== undefined ? { windowDurationMins } : {}),
      });
    }
  }
  return makeUsageLimits({ checkedAt, windows });
}

export const readAntigravityCliUsageLimits = Effect.fn("readAntigravityCliUsageLimits")(
  function* (input: {
    readonly executablePath: string;
    readonly cwd: string;
    readonly environment: NodeJS.ProcessEnv;
  }): Effect.fn.Return<ServerProviderUsageLimits, never, ChildProcessSpawner.ChildProcessSpawner> {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const checkedAt = DateTime.formatIso(yield* DateTime.now);
    const failed = makeUnavailableUsageLimits({ checkedAt, reason: "probeFailed" });

    return yield* Effect.gen(function* () {
      const env = {
        ...Object.fromEntries(
          Object.entries(input.environment).filter(
            ([name]) => name.toUpperCase() !== "AGY_CLI_DISABLE_AUTO_UPDATE",
          ),
        ),
        AGY_CLI_DISABLE_AUTO_UPDATE: "true",
      };
      const { command, args, shell } = yield* resolveSpawnCommand(
        input.executablePath,
        ["-p", "/usage", "--output-format", "json", "--print-timeout", CLI_PRINT_TIMEOUT],
        { env },
      );
      const child = yield* spawner.spawn(
        ChildProcess.make(command, args, { cwd: input.cwd, env, extendEnv: false, shell }),
      );
      const [stdout, , exitCode] = yield* Effect.all(
        [
          collectUint8StreamText({ stream: child.stdout, maxBytes: MAX_OUTPUT_BYTES }),
          Stream.runDrain(child.stderr),
          child.exitCode,
        ],
        { concurrency: "unbounded" },
      );
      if (Number(exitCode) !== 0 || stdout.truncated) {
        yield* Effect.logDebug("Antigravity CLI usage limits command failed", {
          exitCode: Number(exitCode),
          truncated: stdout.truncated,
        });
        return failed;
      }
      const parsed = parseAntigravityCliUsageOutput(stdout.text, checkedAt);
      if (!parsed) {
        yield* Effect.logDebug("Antigravity CLI usage limits output could not be parsed");
        return failed;
      }
      return parsed;
    }).pipe(
      Effect.scoped,
      Effect.timeoutOption(CLI_PROCESS_TIMEOUT),
      Effect.map(Option.getOrElse(() => failed)),
      Effect.catch(() =>
        Effect.logDebug("Antigravity CLI usage limits probe errored").pipe(Effect.as(failed)),
      ),
    );
  },
);
