import { type Permission, type PermissionReport, onboardingGate } from "@voltip/shared";
import { useBackend } from "@voltip/ui";
import { useState } from "react";
import { usePermissions } from "./usePermissions";

export interface PermissionGate {
  /** The permissions a take on this computer waits for; none before the first answer. */
  blocking: readonly Permission[];
  /** Ask the system for one: its own prompt, or its settings once it was refused. */
  request: (permission: Permission) => void;
}

/** What `onboardingGate` blocks (docs/dictation.md §15.1): Accessibility on macOS, a denied
 *  microphone anywhere while one is needed. It reads once, and keeps polling every second only while
 *  something is missing, so that the page is ready as soon as the grant arrives. Not `active`, it
 *  reads nothing and blocks nothing (the setup guide has its own reader). */
export function usePermissionGate(usesMicrophone: boolean, active = true): PermissionGate {
  const { backend } = useBackend();
  // Poll until the first answer, then only while something blocks: the read that shows the grant
  // arrived is the last one.
  const [report, setReport] = useState<PermissionReport | undefined>(undefined);
  const blocking =
    report === undefined || !active
      ? []
      : onboardingGate(report).filter((p) => usesMicrophone || p !== "microphone");
  const permissions = usePermissions(
    backend,
    active && (report === undefined || blocking.length > 0),
  );
  if (permissions.report !== report) setReport(permissions.report);
  return {
    blocking,
    request: (permission) => {
      void permissions.request(permission);
    },
  };
}
