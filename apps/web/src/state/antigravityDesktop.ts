import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import { type AntigravityDesktopMessages, WS_METHODS } from "@t3tools/contracts";

import { connectionAtomRuntime } from "../connection/runtime";

export function hasAntigravityDesktopReply(
  conversation: AntigravityDesktopMessages | null,
  clientRequestId: string,
): boolean {
  if (conversation?.status !== "idle") return false;
  const sentIndex = conversation.messages.findIndex(
    (message) => message.clientRequestId === clientRequestId,
  );
  if (sentIndex < 0) return false;
  for (const message of conversation.messages.slice(sentIndex + 1)) {
    if (message.role === "user") return false;
    if (!message.streaming) return true;
  }
  return false;
}

export const antigravityDesktop = {
  list: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "antigravity-desktop:list",
    tag: WS_METHODS.antigravityDesktopList,
  }),
  import: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "antigravity-desktop:import",
    tag: WS_METHODS.antigravityDesktopImport,
  }),
  conversation: createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
    label: "antigravity-desktop:conversation",
    tag: WS_METHODS.antigravityDesktopRead,
    idleTtlMs: 0,
    staleTimeMs: Number.POSITIVE_INFINITY,
  }),
  send: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "antigravity-desktop:send",
    tag: WS_METHODS.antigravityDesktopSend,
  }),
};
