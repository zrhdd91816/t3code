import type { AntigravityDesktopPermissionMode } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { LockIcon, Settings2Icon, ShieldCheckIcon, ShieldIcon, ShieldOffIcon } from "lucide-react";

import { ComposerPermissionDropdown, type RuntimeModeOption } from "./ComposerFooterControls";

export function AntigravityDesktopPermissionControl({
  mode,
  compact,
  disabled,
  onChange,
}: {
  mode: AntigravityDesktopPermissionMode;
  compact: boolean;
  disabled: boolean;
  onChange: (mode: AntigravityDesktopPermissionMode) => void;
}) {
  const gt = useGT();
  const options: ReadonlyArray<RuntimeModeOption<AntigravityDesktopPermissionMode>> = [
    {
      mode: "inherit",
      icon: Settings2Icon,
      label: gt("Follow settings"),
      description: gt("Use the Antigravity project or app's permission settings."),
    },
    {
      mode: "request-review",
      icon: LockIcon,
      label: gt("Request review"),
      description: gt("Ask before running terminal commands."),
    },
    {
      mode: "default",
      icon: ShieldIcon,
      label: gt("Sandbox"),
      description: gt(
        "Run commands in the sandbox when available and ask before running outside it.",
      ),
    },
    {
      mode: "auto",
      icon: ShieldCheckIcon,
      label: gt("Auto", { $context: "permission mode, provider approves routine actions" }),
      description: gt("Let Antigravity approve routine actions and ask before risky ones."),
    },
    {
      mode: "turbo",
      icon: ShieldOffIcon,
      label: gt("Full access"),
      description: gt(
        "Run commands without prompts where allowed by Antigravity permission rules.",
      ),
    },
  ];
  return (
    <ComposerPermissionDropdown
      runtimeMode={mode}
      runtimeModeOptions={options}
      accessDisplay={compact ? "icon" : "label"}
      disabled={disabled}
      emphasized={mode !== "inherit"}
      onRuntimeModeChange={onChange}
    />
  );
}
