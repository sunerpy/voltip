import {
  FEEDBACK_ATTACHMENT_TYPES,
  FEEDBACK_CONTACT_MAX,
  FEEDBACK_DIAGNOSTIC_ORDER,
  FEEDBACK_KINDS,
  FEEDBACK_LIMITS,
  FEEDBACK_MAX_ATTACHMENTS,
  FEEDBACK_MESSAGE_MAX,
  type FeedbackAttachmentError,
  type FeedbackError,
  type FeedbackInfo,
  type FeedbackKind,
  type FeedbackLog,
  attachmentError,
  attachmentSize,
  attachmentType,
  diagnosticValue,
  feedbackError,
  logSpan,
  precheckAttachment,
} from "@voltip/shared";
import {
  Button,
  Icon,
  IconButton,
  Input,
  Panel,
  Segmented,
  Textarea,
  Toggle,
  useBackend,
  useI18n,
} from "@voltip/ui";
import { type ClipboardEvent, useCallback, useEffect, useRef, useState } from "react";
import { useFeedbackDraft } from "../app/feedback-draft";
import { openProjectLink } from "../app/project-links";
import { useScrimDismiss } from "../app/scrim";
import { useRouter } from "../app/router";
import { copyWithToast, useShell } from "../app/shell-context";

// The helpers (diagnosticValue, feedbackError, attachmentError, attachmentType,
// precheckAttachment) live in `@voltip/shared` (feedback-drafts.ts), shared with the phone.
const DIAGNOSTIC_ORDER = FEEDBACK_DIAGNOSTIC_ORDER;
const LIMITS = FEEDBACK_LIMITS;

const TITLE_ID = "vt-feedback-title";
const MESSAGE_ID = "vt-feedback-message";
const VIEW_LOG_ID = "vt-feedback-view-log";

/** The 反馈 dialog (docs/feedback.md). The sidebar's 反馈 and 设置 · 关于 open the same dialog over
 *  the page beneath (user decision 2026-09-28; from 设置 it takes the settings dialog's place): a
 *  kind, the user's words, an optional contact and up to three screenshots or recordings on the
 *  left, the exact diagnostics that go along on the right, shown before anything is sent, and the
 *  end of the app's log, which 查看 shows word for word in the form's place (「运行日志」). The
 *  draft lives above the dialog (`FeedbackDraftProvider`), so Esc, the scrim or × close it without
 *  losing the words or the staged files; 清空 starts over. The shell stages the files and posts the
 *  report; the webview never learns where to. Once sent, a toast says so, the draft empties and
 *  the dialog closes. A build without an endpoint offers the repository's issue page instead. */
export function FeedbackDialog() {
  const { backend } = useBackend();
  const shell = useShell();
  const { navigate, background } = useRouter();
  const { t, locale } = useI18n();
  const { draft, update, discard, reset, sending, setSending } = useFeedbackDraft();
  const { kind, message, contact, files } = draft;
  /** The log the report would carry; `null` without one, `undefined` until the shell answered. */
  const [log, setLog] = useState<FeedbackLog | null | undefined>(undefined);
  const [reading, setReading] = useState(false);
  const [info, setInfo] = useState<FeedbackInfo | undefined>(undefined);
  const [error, setError] = useState<FeedbackError | undefined>(undefined);
  const [adding, setAdding] = useState(false);
  const [refusal, setRefusal] = useState<
    { reason: FeedbackAttachmentError; name: string } | undefined
  >(undefined);
  const picker = useRef<HTMLInputElement>(null);
  const close = useCallback(() => {
    navigate(background);
  }, [navigate, background]);

  // Opening the dialog lands in the description, where the report starts.
  useEffect(() => {
    document.getElementById(MESSAGE_ID)?.focus();
  }, []);

  /** A report may still be on its way when the dialog is closed: its end does not lead away from
   *  the page the user is on by then. */
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // The palette handles its own Esc first and marks it.
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.stopPropagation();
      if (reading) setReading(false);
      else close();
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
    };
  }, [close, reading]);

  // Back from the log: to the button that opened it.
  const wasReading = useRef(false);
  useEffect(() => {
    if (wasReading.current && !reading) document.getElementById(VIEW_LOG_ID)?.focus();
    wasReading.current = reading;
  }, [reading]);

  useEffect(() => {
    let live = true;
    void backend
      .feedbackLog()
      .catch(() => null)
      .then((answer) => {
        if (live) setLog(answer);
      });
    return () => {
      live = false;
    };
  }, [backend]);

  useEffect(() => {
    let live = true;
    void backend
      .feedbackDiagnostics(locale)
      .then((answer) => {
        if (live) setInfo(answer);
      })
      .catch(() => {
        if (live) setError("server");
      });
    return () => {
      live = false;
    };
  }, [backend, locale]);

  const configured = info?.configured ?? true;
  const empty = message.trim().length === 0;
  const blank = message.length === 0 && contact.length === 0 && files.length === 0 && draft.log;
  const submit = async () => {
    if (empty || sending || adding || log === undefined || !configured) return;
    setSending(true);
    setError(undefined);
    setRefusal(undefined);
    const trimmed = contact.trim();
    let arrived: boolean;
    try {
      const receipt = await backend.feedbackSubmit({
        kind,
        message,
        contact: trimmed.length > 0 ? trimmed : null,
        locale,
        ...(files.length > 0 ? { attachments: files.map((f) => f.id) } : {}),
        ...(log === null ? {} : { log: draft.log }),
      });
      arrived = receipt.log;
    } catch (e: unknown) {
      const reason = feedbackError(e);
      setSending(false);
      setError(reason);
      if (!open.current)
        shell.toast({
          message: t(`feedback.error.${reason}`, { max: FEEDBACK_MESSAGE_MAX }),
          tone: "danger",
        });
      // The report went out; only a file did not follow. Starting over would send it twice.
      if (reason === "attachments") reset();
      return;
    }
    setSending(false);
    reset();
    shell.toast({ message: t(arrived ? "feedback.sent" : "feedback.log.lost"), duration: 4000 });
    if (open.current) close();
  };

  /** Stage `picked` in order, stopping at the first refusal, which is worded under the list. */
  const attach = async (picked: readonly File[]) => {
    if (picked.length === 0 || adding || sending) return;
    setAdding(true);
    setRefusal(undefined);
    let staged = files;
    // One at a time, in order: each file's limits depend on the ones staged before it.
    for (const file of picked) {
      const type = attachmentType(file);
      const early = precheckAttachment(type, file.size, staged);
      if (early !== undefined) {
        setRefusal({ reason: early, name: file.name });
        break;
      }
      try {
        // oxlint-disable-next-line no-await-in-loop -- sequential by design, see above
        const bytes = new Uint8Array(await file.arrayBuffer());
        // oxlint-disable-next-line no-await-in-loop -- sequential by design, see above
        const entry = await backend.feedbackAttachmentAdd({ name: file.name, type, bytes });
        staged = [...staged, entry];
        update({ files: (current) => [...current, entry] });
      } catch (e: unknown) {
        setRefusal({ reason: attachmentError(e), name: file.name });
        break;
      }
    }
    setAdding(false);
  };
  const detach = (id: string) => {
    update({ files: (current) => current.filter((f) => f.id !== id) });
    setRefusal(undefined);
    void backend.feedbackAttachmentRemove(id).catch(() => undefined);
  };
  const scrim = useScrimDismiss(close);

  const pasted = (e: ClipboardEvent) => {
    const list = [...e.clipboardData.files];
    if (list.length === 0) return;
    e.preventDefault();
    void attach(list);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center scrim"
      {...scrim}
      data-testid="feedback-scrim">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={TITLE_ID}
        onClick={(e) => {
          e.stopPropagation();
        }}
        className="flex max-h-[calc(100vh-48px)] w-[min(960px,calc(100vw-48px))] flex-col overflow-hidden rounded-float bg-surface hairline shadow-win"
        data-testid="feedback-dialog">
        {/* The header drags the main window, as its title bar does (the scrim covers that): user
            report 2026-11-19, docs/feedback.md. */}
        <header
          data-tauri-drag-region="deep"
          className="flex h-12 shrink-0 select-none items-center gap-4 border-b border-border px-6">
          {reading && (
            <IconButton
              icon="chevronLeft"
              size={28}
              className="-ml-2 -mr-2"
              label={t("feedback.log.back")}
              title={t("feedback.log.back")}
              onClick={() => {
                setReading(false);
              }}
            />
          )}
          <h2 id={TITLE_ID} className="text-section font-semibold text-fg">
            {t(reading ? "feedback.log.title" : "feedback.title")}
          </h2>
          <IconButton
            icon="close"
            size={28}
            className="ml-auto"
            label={t("settings.close")}
            title={t("settings.closeTitle")}
            onClick={close}
          />
        </header>
        {reading && log !== null && log !== undefined ? (
          <LogText log={log} />
        ) : (
          <div className="min-h-0 flex-1 overflow-y-auto p-6">
            <p className="mb-4 text-body text-fg-muted">{t("feedback.lede")}</p>
            <div className="grid grid-cols-1 items-start gap-4 md:grid-cols-[minmax(0,1fr)_minmax(240px,300px)]">
              <Panel
                eyebrow={t("feedback.formTitle")}
                bodyClassName="flex flex-col gap-4"
                onPaste={configured ? pasted : undefined}
                data-testid="feedback-form">
                <Segmented<FeedbackKind>
                  label={t("feedback.kindLabel")}
                  value={kind}
                  onChange={(next) => {
                    update({ kind: next });
                  }}
                  options={FEEDBACK_KINDS.map((k) => ({
                    value: k,
                    label: t(`feedback.kind.${k}`),
                  }))}
                  className="self-start"
                />
                <div className="flex flex-col gap-1">
                  <Textarea
                    id={MESSAGE_ID}
                    label={t("feedback.messageLabel")}
                    placeholder={t("feedback.messagePlaceholder")}
                    value={message}
                    maxLength={FEEDBACK_MESSAGE_MAX}
                    readOnly={sending}
                    rows={6}
                    onChange={(e) => {
                      update({ message: e.target.value });
                    }}
                  />
                  <span
                    className="tabular-nums self-end text-caption text-fg-subtle"
                    data-testid="feedback-count">
                    {t("feedback.count", { n: message.length, max: FEEDBACK_MESSAGE_MAX })}
                  </span>
                </div>
                <Input
                  label={t("feedback.contactLabel")}
                  placeholder={t("feedback.contactPlaceholder")}
                  value={contact}
                  maxLength={FEEDBACK_CONTACT_MAX}
                  readOnly={sending}
                  onChange={(e) => {
                    update({ contact: e.target.value });
                  }}
                />
                {configured && (
                  <div className="flex flex-col gap-2" data-testid="feedback-attachments">
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-aux font-medium text-fg">
                        {t("feedback.attachLabel")}
                      </span>
                      <Button
                        size="sm"
                        icon="plus"
                        disabled={adding || sending || files.length >= FEEDBACK_MAX_ATTACHMENTS}
                        onClick={() => {
                          picker.current?.click();
                        }}
                        data-testid="feedback-attach">
                        {adding ? t("feedback.attachAdding") : t("feedback.attachAdd")}
                      </Button>
                      <input
                        ref={picker}
                        type="file"
                        multiple
                        hidden
                        accept={FEEDBACK_ATTACHMENT_TYPES.join(",")}
                        data-testid="feedback-attach-input"
                        onChange={(e) => {
                          const list = [...(e.target.files ?? [])];
                          // The same file picked again is a new change.
                          e.target.value = "";
                          void attach(list);
                        }}
                      />
                    </div>
                    {files.length > 0 && (
                      <ul className="flex flex-col gap-1" aria-label={t("feedback.attachLabel")}>
                        {files.map((file) => {
                          const video = file.type.startsWith("video/");
                          return (
                            <li
                              key={file.id}
                              className="flex items-center gap-2 rounded-control bg-inset px-2 py-1.5 text-aux"
                              data-testid="feedback-attachment">
                              <Icon
                                name={video ? "video" : "image"}
                                size={14}
                                className="shrink-0 text-fg-muted"
                                role="img"
                                aria-label={t(`feedback.attachKind.${video ? "video" : "image"}`)}
                              />
                              <span className="min-w-0 flex-1 truncate text-fg" title={file.name}>
                                {file.name}
                              </span>
                              <span className="tabular-nums shrink-0 text-fg-subtle">
                                {attachmentSize(file.size)}
                              </span>
                              <IconButton
                                icon="x"
                                label={t("feedback.attachRemove", { name: file.name })}
                                disabled={sending || adding}
                                onClick={() => {
                                  detach(file.id);
                                }}
                              />
                            </li>
                          );
                        })}
                      </ul>
                    )}
                    {refusal !== undefined && (
                      <p
                        role="alert"
                        className="text-aux text-danger"
                        data-testid="feedback-attach-error">
                        {t(`feedback.attachError.${refusal.reason}`, {
                          ...LIMITS,
                          name: refusal.name,
                        })}
                      </p>
                    )}
                    <p className="text-caption leading-normal text-fg-subtle">
                      {t("feedback.attachHelp", LIMITS)}
                    </p>
                  </div>
                )}
                {!configured && (
                  <p className="text-aux text-fg-muted" data-testid="feedback-not-configured">
                    {t("feedback.notConfigured")}
                  </p>
                )}
                {error !== undefined && (
                  <p role="alert" className="text-aux text-danger" data-testid="feedback-error">
                    {t(`feedback.error.${error}`, { max: FEEDBACK_MESSAGE_MAX })}
                  </p>
                )}
                <div className="flex items-center justify-end gap-2">
                  {configured ? (
                    <>
                      <Button
                        variant="ghost"
                        disabled={blank || sending || adding}
                        onClick={() => {
                          discard();
                          setError(undefined);
                          setRefusal(undefined);
                        }}
                        data-testid="feedback-discard">
                        {t("feedback.discard")}
                      </Button>
                      <Button
                        variant="primary"
                        disabled={
                          empty || sending || adding || info === undefined || log === undefined
                        }
                        onClick={() => {
                          void submit();
                        }}
                        data-testid="feedback-send">
                        {sending ? t("feedback.sending") : t("feedback.send")}
                      </Button>
                    </>
                  ) : (
                    <Button
                      variant="primary"
                      icon="external"
                      onClick={() => {
                        openProjectLink(backend, shell, "feedback");
                      }}>
                      {t("feedback.openIssue")}
                    </Button>
                  )}
                </div>
              </Panel>
              <Panel
                eyebrow={t("feedback.attached")}
                aria-label={t("feedback.attached")}
                role="region"
                bodyClassName="flex flex-col gap-2"
                data-testid="feedback-attached">
                {info === undefined ? (
                  <p className="text-aux text-fg-muted">{t("feedback.loading")}</p>
                ) : (
                  <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-aux">
                    {DIAGNOSTIC_ORDER.flatMap((key) => {
                      const value = info.diagnostics[key];
                      if (value === undefined) return [];
                      return [
                        <dt key={`${key}-k`} className="text-fg-muted">
                          {t(`feedback.diag.${key}`)}
                        </dt>,
                        <dd
                          key={`${key}-v`}
                          className="mono truncate text-fg"
                          data-diagnostic={key}>
                          {diagnosticValue(key, value, t, locale)}
                        </dd>,
                      ];
                    })}
                  </dl>
                )}
                {log !== undefined && (
                  <div
                    className="mt-1 flex flex-col gap-1.5 border-t border-border pt-3 text-aux"
                    data-testid="feedback-log">
                    <div className="flex min-h-6 items-center justify-between gap-3">
                      <span className="font-medium text-fg">{t("feedback.log.title")}</span>
                      {configured && log !== null && (
                        <Toggle
                          checked={draft.log}
                          disabled={sending}
                          ariaLabel={t("feedback.log.include")}
                          onChange={(next) => {
                            update({ log: next });
                          }}
                        />
                      )}
                    </div>
                    {log === null ? (
                      <p className="text-fg-muted">{t("feedback.log.none")}</p>
                    ) : (
                      <div className="flex items-center justify-between gap-3">
                        <span
                          className="tabular-nums min-w-0 text-fg-muted"
                          data-testid="feedback-log-span">
                          {`${logSpan(log)} · ${attachmentSize(log.size)}`}
                        </span>
                        <Button
                          id={VIEW_LOG_ID}
                          size="sm"
                          className="shrink-0"
                          onClick={() => {
                            setReading(true);
                          }}
                          data-testid="feedback-log-view">
                          {t("feedback.log.view")}
                        </Button>
                      </div>
                    )}
                    <p className="text-caption leading-normal text-fg-subtle">
                      {t("feedback.log.help")}
                    </p>
                  </div>
                )}
                <p className="text-caption leading-normal text-fg-subtle">
                  {t("feedback.attachedHelp")}
                </p>
              </Panel>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/** The log a report would carry, word for word, at its end: what happened last is what a problem
 *  is about. */
function LogText({ log }: { log: FeedbackLog }) {
  const shell = useShell();
  const { t } = useI18n();
  const text = useRef<HTMLPreElement>(null);
  useEffect(() => {
    const pre = text.current;
    if (pre === null) return;
    pre.scrollTop = pre.scrollHeight;
    pre.focus({ preventScroll: true });
  }, []);
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 p-6">
      <div className="flex items-center justify-between gap-3">
        <span className="tabular-nums text-aux text-fg-muted">
          {`${logSpan(log)} · ${attachmentSize(log.size)}`}
        </span>
        <Button
          size="sm"
          icon="copy"
          onClick={() => {
            void copyWithToast(shell, log.text, t("feedback.log.copied"));
          }}>
          {t("feedback.log.copy")}
        </Button>
      </div>
      <pre
        ref={text}
        tabIndex={0}
        role="region"
        aria-label={t("feedback.log.title")}
        className="mono h-[min(560px,calc(100vh-220px))] select-text overflow-auto rounded-control bg-inset p-3 text-caption leading-relaxed text-fg">
        {log.text}
      </pre>
    </div>
  );
}
