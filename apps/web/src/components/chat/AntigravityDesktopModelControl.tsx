import {
  ProviderDriverKind,
  ProviderInstanceId,
  type AntigravityDesktopComposerOptions,
  type ServerProvider,
} from "@t3tools/contracts";
import { useGT } from "gt-react";

import { deriveProviderInstanceEntries } from "~/providerInstances";

import { AntigravityDesktopIcon } from "../Icons";
import { ProviderModelPicker } from "./ProviderModelPicker";

const instanceId = ProviderInstanceId.make("antigravityDesktop");
const driver = ProviderDriverKind.make("antigravity");

export function AntigravityDesktopModelControl({
  models,
  selectedModelId,
  disabled,
  open,
  onOpenChange,
  onSelect,
  getModelDisabledReason,
}: {
  models: AntigravityDesktopComposerOptions["models"];
  selectedModelId: string;
  disabled: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSelect: (modelId: string) => void;
  getModelDisabledReason: (modelId: string) => string | null;
}) {
  const gt = useGT();
  const displayName = gt("Antigravity Desktop");
  const options = models.map(({ id, label }) => ({ slug: id, name: label, isCustom: false }));
  const snapshot: ServerProvider = {
    instanceId,
    driver,
    displayName,
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "unknown" },
    checkedAt: "",
    models: options.map((option) => ({ ...option, capabilities: null })),
    slashCommands: [],
    skills: [],
  };

  return (
    <ProviderModelPicker
      environmentId={null}
      activeInstanceId={instanceId}
      model={selectedModelId}
      instanceEntries={deriveProviderInstanceEntries([snapshot])}
      modelOptionsByInstance={new Map([[instanceId, options]])}
      lockedProvider={driver}
      isComposerOwned
      popupAlign="end"
      disabled={disabled || models.length === 0}
      activeProviderIcon={<AntigravityDesktopIcon aria-hidden className="size-4 shrink-0" />}
      open={open}
      onOpenChange={onOpenChange}
      onInstanceModelChange={(_, modelId) => onSelect(modelId)}
      getModelDisabledReason={(_, modelId) => getModelDisabledReason(modelId)}
    />
  );
}
