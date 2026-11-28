import type { AntigravityDesktopMessages } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { hasAntigravityDesktopReply } from "./antigravityDesktop";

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
