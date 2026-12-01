import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import {
  parseAntigravityCliUsageOutput,
  readAntigravityCliUsageLimits,
} from "./antigravityUsageLimits.ts";

const CHECKED_AT = "2026-11-30T05:00:00.000Z";

const SAMPLE_USAGE_JSON = JSON.stringify({
  conversation_id: "",
  status: "SUCCESS",
  duration_seconds: 0,
  num_turns: 0,
  usage: {
    input_tokens: 0,
    output_tokens: 0,
    thinking_tokens: 0,
    cache_read_tokens: 0,
    total_tokens: 0,
  },
  command: {
    name: "usage",
    data: {
      groups: [
        {
          name: "Gemini Models",
          buckets: [
            {
              id: "gemini-weekly",
              name: "Weekly Limit Remaining",
              window: "weekly",
              remaining_fraction: 0.41408735513687134,
              reset_time: "2026-12-03T07:09:33Z",
            },
            {
              id: "gemini-5h",
              name: "Five Hour Limit Remaining",
              window: "5h",
              remaining_fraction: 0.9463664889335632,
              reset_time: "2026-11-30T07:00:10Z",
            },
          ],
        },
        {
          name: "Claude and GPT models",
          buckets: [
            {
              id: "3p-weekly",
              name: "Weekly Limit Remaining",
              window: "weekly",
              remaining_fraction: 0.08131564408540726,
              reset_time: "2026-12-01T07:32:18Z",
            },
            {
              id: "3p-5h",
              name: "Five Hour Limit Remaining",
              window: "5h",
              remaining_fraction: 1,
              reset_time: "1970-01-01T00:00:00Z",
            },
          ],
        },
      ],
    },
  },
});

describe("parseAntigravityCliUsageOutput", () => {
  it("maps multi-group weekly and 5h buckets and drops epoch-zero reset times", () => {
    const limits = parseAntigravityCliUsageOutput(SAMPLE_USAGE_JSON, CHECKED_AT);
    expect(limits).toEqual({
      checkedAt: CHECKED_AT,
      windows: [
        {
          id: "3p-5h",
          kind: "session",
          label: "Session · Claude and GPT",
          usedPercent: 0,
          windowDurationMins: 300,
        },
        {
          id: "gemini-5h",
          kind: "session",
          label: "Session · Gemini",
          usedPercent: (1 - 0.9463664889335632) * 100,
          resetsAt: "2026-11-30T07:00:10.000Z",
          windowDurationMins: 300,
        },
        {
          id: "3p-weekly",
          kind: "weekly",
          label: "Weekly · Claude and GPT",
          usedPercent: (1 - 0.08131564408540726) * 100,
          resetsAt: "2026-12-01T07:32:18.000Z",
          windowDurationMins: 10080,
        },
        {
          id: "gemini-weekly",
          kind: "weekly",
          label: "Weekly · Gemini",
          usedPercent: (1 - 0.41408735513687134) * 100,
          resetsAt: "2026-12-03T07:09:33.000Z",
          windowDurationMins: 10080,
        },
      ],
    });
  });

  it("extracts trailing JSON when log lines precede it and uses plain labels for a single group", () => {
    const singleGroup = JSON.stringify({
      status: "SUCCESS",
      command: {
        name: "usage",
        data: {
          groups: [
            {
              name: "Gemini Models",
              buckets: [
                {
                  id: "weekly",
                  window: "weekly",
                  remaining_fraction: 0.75,
                  reset_time: "2026-12-07T00:00:00Z",
                },
              ],
            },
          ],
        },
      },
    });
    const limits = parseAntigravityCliUsageOutput(
      `info: loading account\n${singleGroup}\n`,
      CHECKED_AT,
    );
    expect(limits).toEqual({
      checkedAt: CHECKED_AT,
      windows: [
        {
          id: "weekly",
          kind: "weekly",
          label: "Weekly",
          usedPercent: 25,
          resetsAt: "2026-12-07T00:00:00.000Z",
          windowDurationMins: 10080,
        },
      ],
    });
  });

  it("rejects non-success or non-usage payloads", () => {
    expect(parseAntigravityCliUsageOutput("", CHECKED_AT)).toBeUndefined();
    expect(parseAntigravityCliUsageOutput("not json", CHECKED_AT)).toBeUndefined();
    expect(
      parseAntigravityCliUsageOutput(
        JSON.stringify({ status: "ERROR", command: { name: "usage", data: { groups: [] } } }),
        CHECKED_AT,
      ),
    ).toBeUndefined();
  });
});

const makeUsageCli = Effect.fn("AntigravityUsageLimitsTest.makeUsageCli")(function* (
  source: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const windows = (yield* HostProcess.Platform) === "win32";
  const node = yield* HostProcess.ExecutablePath;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-ag usage-cli-" });
  const script = path.join(root, "usage.mjs");
  const bin = path.join(root, windows ? "agy.cmd" : "agy");
  yield* fs.writeFileString(script, source);
  yield* fs.writeFileString(
    bin,
    windows
      ? `@echo off\r\n"${node}" "${script}" %*\r\n`
      : `#!/bin/sh\nexec '${node.replaceAll("'", "'\\''")}' '${script.replaceAll("'", "'\\''")}' "$@"\n`,
  );
  if (!windows) yield* fs.chmod(bin, 0o755);
  return { root, bin };
});

it.layer(NodeServices.layer)("readAntigravityCliUsageLimits", (it) => {
  it.effect("runs agy with the usage flags and auto-update disabled", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { root, bin } = yield* makeUsageCli(`
        import { writeFileSync } from "node:fs";
        writeFileSync("invocation.json", JSON.stringify({
          args: process.argv.slice(2),
          disableAutoUpdate: process.env.AGY_CLI_DISABLE_AUTO_UPDATE,
        }));
        console.log(${JSON.stringify(SAMPLE_USAGE_JSON)});
      `);

      const limits = yield* readAntigravityCliUsageLimits({
        executablePath: bin,
        cwd: root,
        environment: { ...(yield* HostProcess.Environment), agy_cli_disable_auto_update: "false" },
      });

      expect(limits.unavailable).toBeUndefined();
      expect(limits.windows.map((window) => window.id)).toEqual([
        "3p-5h",
        "gemini-5h",
        "3p-weekly",
        "gemini-weekly",
      ]);
      expect(JSON.parse(yield* fs.readFileString(path.join(root, "invocation.json")))).toEqual({
        args: ["-p", "/usage", "--output-format", "json", "--print-timeout", "15s"],
        disableAutoUpdate: "true",
      });
    }),
  );

  it.effect("returns probeFailed when the CLI exits non-zero", () =>
    Effect.gen(function* () {
      const { root, bin } = yield* makeUsageCli('console.error("not signed in"); process.exit(1);');

      const limits = yield* readAntigravityCliUsageLimits({
        executablePath: bin,
        cwd: root,
        environment: yield* HostProcess.Environment,
      });

      expect(limits.windows).toEqual([]);
      expect(limits.unavailable?.reason).toBe("probeFailed");
    }),
  );
});
