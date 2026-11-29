import type { AntigravityDesktopMessages } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { deriveMessagesTimelineRows } from "../components/chat/MessagesTimeline.logic";
import {
  antigravityDesktopTimelineEntries,
  hasAntigravityDesktopReply,
} from "./antigravityDesktop";

const request: AntigravityDesktopMessages["messages"][number] = {
  id: "2",
  role: "user",
  text: "Continue",
  streaming: false,
  clientRequestId: "request-id",
};
const reply: AntigravityDesktopMessages["messages"][number] = {
  id: "3",
  role: "assistant",
  text: "Done",
  streaming: false,
};

it("renders desktop messages as ordinary timeline rows with the native timestamps", () => {
  const sentAt = "2026-11-28T01:00:00.000Z";
  const completedAt = "2026-11-28T01:00:05.000Z";
  const timelineEntries = antigravityDesktopTimelineEntries({
    status: "idle",
    messages: [
      { ...request, createdAt: sentAt },
      { ...reply, createdAt: sentAt, updatedAt: completedAt },
    ],
  });
  const rows = deriveMessagesTimelineRows({
    timelineEntries,
    isWorking: false,
    supportsConversationRollback: false,
    turnDiffSummaries: [],
  }).flatMap((row) => (row.kind === "message" ? [row.message] : []));
  expect(rows).toMatchObject([
    { role: "user", text: request.text, createdAt: sentAt, updatedAt: sentAt },
    { role: "assistant", text: reply.text, createdAt: sentAt, updatedAt: completedAt },
  ]);
});

it("keeps older desktop snapshots readable without inventing a timestamp", () => {
  expect(antigravityDesktopTimelineEntries({ status: "idle", messages: [request] })).toMatchObject([
    {
      kind: "message",
      message: { role: "user", text: request.text, createdAt: "", updatedAt: "" },
    },
  ]);
});

it("waits for the sent request and its completed reply", () => {
  expect(
    hasAntigravityDesktopReply({ status: "idle", messages: [reply, request] }, "request-id"),
  ).toBe(false);
  expect(
    hasAntigravityDesktopReply({ status: "running", messages: [request, reply] }, "request-id"),
  ).toBe(false);
  expect(
    hasAntigravityDesktopReply(
      { status: "idle", messages: [request, { ...reply, streaming: true }] },
      "request-id",
    ),
  ).toBe(false);
  expect(
    hasAntigravityDesktopReply({ status: "idle", messages: [request, reply] }, "request-id"),
  ).toBe(true);
});

it("ignores replies to other messages", () => {
  const desktopMessage = { ...request, id: "2a", clientRequestId: "desktop-id" };
  expect(
    hasAntigravityDesktopReply({ status: "idle", messages: [desktopMessage, reply] }, "request-id"),
  ).toBe(false);
  expect(
    hasAntigravityDesktopReply(
      { status: "idle", messages: [request, desktopMessage, reply] },
      "request-id",
    ),
  ).toBe(false);
});
