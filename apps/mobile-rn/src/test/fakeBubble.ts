import type { BubbleConfig, BubbleControl, BubbleStatus } from "../backend/bubble";

/** A bubble's native side: granted what `permissions` says, running once enabled with all three. */
export function fakeBubble(initial: Partial<BubbleStatus> = {}) {
  let status: BubbleStatus = {
    enabled: false,
    running: false,
    permissions: { microphone: true, overlay: false, notifications: false },
    mode: "hold",
    showResult: true,
    showDiscard: false,
    pasteEnabled: false,
    directPasteEnabled: false,
    pasteDebugEnabled: false,
    pasteDisclosureAccepted: false,
    accessibilityEnabled: false,
    accessibilityLabel: "Voltip 手势粘贴",
    autoStowSeconds: 0,
    ...initial,
  };
  const ready = () =>
    status.permissions.microphone && status.permissions.overlay && status.permissions.notifications;
  const grant = (permission: keyof BubbleStatus["permissions"]) => {
    status = { ...status, permissions: { ...status.permissions, [permission]: true } };
  };
  const listeners = new Set<() => void>();
  const control = {
    status: jest.fn(() => Promise.resolve(status)),
    onChange: (listener: () => void) => {
      listeners.add(listener);
      return {
        remove: () => {
          listeners.delete(listener);
        },
      };
    },
    configure: jest.fn((config: BubbleConfig) => {
      const enabled = config.enabled ?? status.enabled;
      const gesture = config.pasteEnabled ?? status.pasteEnabled;
      const direct = config.directPasteEnabled ?? status.directPasteEnabled;
      const confirmed =
        config.acceptPasteDisclosure === true &&
        (config.pasteEnabled === true || config.directPasteEnabled === true);
      const pasteDisclosureAccepted =
        (gesture || direct) && (confirmed || status.pasteDisclosureAccepted);
      status = {
        ...status,
        enabled,
        mode: config.mode ?? status.mode,
        showResult: config.showResult ?? status.showResult,
        showDiscard: config.showDiscard ?? status.showDiscard,
        pasteEnabled: gesture && (status.pasteEnabled || pasteDisclosureAccepted),
        directPasteEnabled: direct && pasteDisclosureAccepted,
        pasteDisclosureAccepted,
        pasteDebugEnabled: enabled && status.pasteDebugEnabled,
        autoStowSeconds: config.autoStowSeconds ?? status.autoStowSeconds,
        running: enabled && ready(),
      };
      if (!status.pasteDebugEnabled) delete status.pasteDebugLog;
      return Promise.resolve(status);
    }),
    recordPaste: jest.fn((enable: boolean) => {
      status = {
        ...status,
        pasteDebugEnabled:
          enable && status.running && (status.pasteEnabled || status.directPasteEnabled),
      };
      delete status.pasteDebugLog;
      return Promise.resolve(status);
    }),
    requestMicrophone: jest.fn(() => {
      grant("microphone");
      return Promise.resolve(true);
    }),
    requestNotifications: jest.fn(() => {
      grant("notifications");
      return Promise.resolve(true);
    }),
    openOverlaySettings: jest.fn(() => {
      grant("overlay");
      return Promise.resolve();
    }),
    openAccessibilitySettings: jest.fn(() => Promise.resolve()),
    openAppSettings: jest.fn(() => Promise.resolve()),
  } satisfies BubbleControl;
  return {
    ...control,
    peek: () => status,
    publish: (change: Partial<BubbleStatus>) => {
      status = { ...status, ...change };
      if (!status.running || !status.pasteDebugEnabled) delete status.pasteDebugLog;
      for (const listener of listeners) listener();
    },
    changed: () => {
      for (const listener of listeners) listener();
    },
  };
}
