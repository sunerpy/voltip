import { Channel, invoke as tauriInvoke } from "@tauri-apps/api/core";
import { z } from "zod";
import { listen as tauriListen } from "@tauri-apps/api/event";

import type { Backend, DropListener, EventListener, FrameListener, Unsubscribe } from "./backend";
import {
  type CommandArgs,
  type ArgsOf,
  type AttachmentFile,
  type OverlayArea,
  type OverlayDragPhase,
  type BackupParts,
  type ImportMode,
  chatThinkingSchema,
  type ConsolePage,
  type ExportFormat,
  type FeedbackDraft,
  type HistoryQueryArgs,
  type MutationCommand,
  type PreviewDraft,
  type Permission,
  type GuidePage,
  type ProjectLink,
  type ProviderId,
  type SegmentText,
  type SiteId,
  type SuggestionAcceptArgs,
  type SuggestionPair,
  type SuggestionPick,
  type UiEvent,
  type UiState,
  type VocabularyBacktestArgs,
  UI_EVENT_NAME,
  acceptOutcomeSchema,
  appIconsSchema,
  appRefSchema,
  audioDeviceSchema,
  backupExportOutcomeSchema,
  backupFolderOutcomeSchema,
  backupImportOutcomeSchema,
  backupOpenOutcomeSchema,
  batchAcceptOutcomeSchema,
  batchIgnoreOutcomeSchema,
  batchUndoOutcomeSchema,
  audioOutputsSchema,
  builtinPresetTextSchema,
  exportOutcomeSchema,
  builtinSceneTermsSchema,
  feedbackInfoSchema,
  feedbackLogSchema,
  feedbackReceiptSchema,
  historyEntrySchema,
  entryEditsSchema,
  type HistoryEditRequest,
  type TextVersion,
  dictionaryEntrySchema,
  type DictionaryTarget,
  type ProfileAction,
  historyHitsSchema,
  mirrorEntrySchema,
  mirrorProfileSchema,
  historyPageSchema,
  historyStatsSchema,
  importsViewSchema,
  injectPreflightSchema,
  levelFrameSchema,
  overlayExtentSchema,
  pasteOutcomeSchema,
  permissionReportSchema,
  desktopStartupSchema,
  type StartupChange,
  ruleWarningSchema,
  stagedAttachmentSchema,
  suggestionsAnswerSchema,
  uiEventSchema,
  uiStateSchema,
  undoOutcomeSchema,
  updateStatusSchema,
  vocabularyBacktestSchema,
  vocabularyPreviewSchema,
} from "./schema";

/** The part of `@tauri-apps/api/core` `Channel` the backend needs; injectable because the real one
 *  registers itself with the Tauri runtime on construction and cannot exist in a plain browser. */
export interface ChannelLike {
  onmessage: (raw: unknown) => void;
}

type InvokeFn = (command: string, args?: Record<string, unknown>) => Promise<unknown>;
/** A command whose argument is the raw IPC body (bytes), with its metadata in headers. */
type InvokeRawFn = (
  command: string,
  bytes: Uint8Array,
  headers: Record<string, string>,
) => Promise<unknown>;
type ListenFn = (
  event: string,
  handler: (event: { payload: unknown }) => void,
) => Promise<() => void>;

export interface TauriTransport {
  invoke: InvokeFn;
  /** Raw-body commands (`feedback_attachment_add`): the bytes are the body, the rest headers. */
  invokeRaw: InvokeRawFn;
  listen: ListenFn;
  /** Creates the streaming channel handed to `audio_meter_start`; defaults to Tauri's `Channel`. */
  channel?: () => ChannelLike;
  /** Where dropped events are reported; defaults to `console.warn`. */
  warn?: (message: string, detail: unknown) => void;
}

const newChannel = (): ChannelLike => new Channel();

/** The event Tauri emits when files are dropped on the window, with their paths. */
export const DRAG_DROP_EVENT = "tauri://drag-drop";
const dropPayloadSchema = z.object({ paths: z.array(z.string()) });

const defaultTransport: TauriTransport = {
  invoke: (command, args) => tauriInvoke(command, args),
  invokeRaw: (command, bytes, headers) => tauriInvoke(command, bytes, { headers }),
  listen: (event, handler) => tauriListen<unknown>(event, handler),
  channel: newChannel,
};

/** How long a refused `voltip://event` registration waits before it is tried again, doubling up to
 *  `LISTEN_RETRY_MAX_MS` while the listener lives (docs/dictation.md §33.2). */
const LISTEN_RETRY_FIRST_MS = 250;
const LISTEN_RETRY_MAX_MS = 5_000;

/** Real backend over `@tauri-apps/api`. Payloads are validated with zod before they reach the UI. */
export class TauriBackend implements Backend {
  private readonly transport: TauriTransport;
  /** `on` listeners whose registration is still on its way to the shell. */
  private readonly registering = new Set<Promise<unknown>>();

  constructor(transport: Partial<TauriTransport> = {}) {
    this.transport = { ...defaultTransport, ...transport };
  }

  /** Taken once every `on` listener asked for before is live (docs/dictation.md §33.2): the shell
   *  sends an event only to the listeners it has registered, so a state taken earlier could miss
   *  a change that no listener hears of either. */
  async getState() {
    await Promise.allSettled(this.registering);
    const raw = await this.transport.invoke("core_state");
    return uiStateSchema.parse(raw);
  }

  async invoke<C extends MutationCommand>(name: C, ...args: ArgsOf<C>): Promise<void> {
    const [payload] = args;
    await this.transport.invoke(name, payload);
  }

  async audioDevices() {
    const raw = await this.transport.invoke("audio_devices");
    return audioDeviceSchema.array().parse(raw);
  }

  async audioOutputs() {
    const raw = await this.transport.invoke("audio_outputs");
    return audioOutputsSchema.parse(raw);
  }

  async historyExport(
    id: string,
    format: ExportFormat,
    fileName: string,
    subtitles?: SegmentText,
    textVersion?: TextVersion,
  ) {
    const raw = await this.transport.invoke("history_export", {
      id,
      format,
      fileName,
      ...(subtitles === undefined ? {} : { subtitles }),
      ...(textVersion === undefined ? {} : { textVersion }),
    });
    return exportOutcomeSchema.parse(raw);
  }

  async importsState() {
    const raw = await this.transport.invoke("imports_state");
    return importsViewSchema.parse(raw);
  }

  async importPick(title: string, media: string, all: string) {
    const raw = await this.transport.invoke("import_pick", { title, media, all });
    return z.array(z.string()).parse(raw);
  }

  /** `tauri://drag-drop`, the window's system drop: its payload names the files. */
  onFileDrop(listener: DropListener): Unsubscribe {
    let disposed = false;
    const warn = this.warn();
    const ready = this.transport.listen(DRAG_DROP_EVENT, ({ payload }) => {
      if (disposed) return;
      const parsed = dropPayloadSchema.safeParse(payload);
      if (parsed.success) listener(parsed.data.paths);
      else warn("tauri://drag-drop dropped: payload failed validation", parsed.error.issues);
    });
    return () => {
      disposed = true;
      void ready.then((unlisten) => {
        unlisten();
      });
    };
  }

  async backupExport(fileName: string) {
    const raw = await this.transport.invoke("backup_export", { fileName });
    return backupExportOutcomeSchema.parse(raw);
  }

  async backupOpen(title: string) {
    const raw = await this.transport.invoke("backup_open", { title });
    return backupOpenOutcomeSchema.parse(raw);
  }

  async backupImport(token: string, parts: BackupParts, mode: ImportMode) {
    const raw = await this.transport.invoke("backup_import", { token, parts, mode });
    return backupImportOutcomeSchema.parse(raw);
  }

  async backupDiscard(token: string): Promise<void> {
    await this.transport.invoke("backup_discard", { token });
  }

  async backupFolderChoose(title: string) {
    const raw = await this.transport.invoke("backup_folder_choose", { title });
    return backupFolderOutcomeSchema.parse(raw);
  }

  async backupFolderOpen(): Promise<void> {
    await this.transport.invoke("backup_folder_open");
  }

  async updateStatus() {
    const raw = await this.transport.invoke("update_status");
    return updateStatusSchema.parse(raw);
  }

  async dictionaryEntries(target: DictionaryTarget, entryIds?: string[]) {
    return dictionaryEntrySchema
      .array()
      .parse(
        await this.transport.invoke(
          "dictionary_entries",
          entryIds ? { target, entryIds } : { target },
        ),
      );
  }

  async dictionaryManage(target: DictionaryTarget | null, action: ProfileAction) {
    await this.transport.invoke("dictionary_manage", { target, action });
  }

  async vocabularyPreview(text: string, draft?: PreviewDraft, dictionaryIds?: string[]) {
    const raw = await this.transport.invoke("vocabulary_preview", {
      text,
      draft: draft ?? null,
      ...(dictionaryIds ? { dictionaryIds } : {}),
    });
    return vocabularyPreviewSchema.parse(raw);
  }

  async vocabularyBacktest(args: VocabularyBacktestArgs) {
    const raw = await this.transport.invoke("vocabulary_backtest", {
      draft: args.draft,
      historyId: args.historyId ?? null,
      limit: args.limit ?? null,
    });
    return vocabularyBacktestSchema.parse(raw);
  }

  async vocabularySuggestions(limit?: number) {
    const raw = await this.transport.invoke("vocabulary_suggestions", { limit: limit ?? null });
    return suggestionsAnswerSchema.parse(raw);
  }

  async vocabularySuggestionAccept(args: SuggestionAcceptArgs) {
    const raw = await this.transport.invoke("vocabulary_suggestion_accept", {
      heard: args.heard,
      polished: args.polished,
      historyId: args.historyId,
      ...(args.destination ? { destination: args.destination } : {}),
    });
    return acceptOutcomeSchema.parse(raw);
  }

  async vocabularySuggestionUndo(id: string) {
    const raw = await this.transport.invoke("vocabulary_suggestion_undo", { id });
    return undoOutcomeSchema.parse(raw);
  }

  async vocabularySuggestionsAccept(pairs: SuggestionPick[], destination?: DictionaryTarget) {
    const raw = await this.transport.invoke("vocabulary_suggestions_accept", {
      pairs,
      ...(destination ? { destination } : {}),
    });
    return batchAcceptOutcomeSchema.parse(raw);
  }

  async vocabularySuggestionsIgnore(pairs: SuggestionPair[], target?: DictionaryTarget) {
    const raw = await this.transport.invoke("vocabulary_suggestions_ignore", {
      pairs,
      ...(target ? { target } : {}),
    });
    return batchIgnoreOutcomeSchema.parse(raw);
  }

  async vocabularySuggestionsUndo(id: string) {
    const raw = await this.transport.invoke("vocabulary_suggestions_undo", { id });
    return batchUndoOutcomeSchema.parse(raw);
  }

  async rulesWarnings() {
    const raw = await this.transport.invoke("rules_warnings");
    return ruleWarningSchema.array().parse(raw);
  }

  async rulesExport() {
    const raw = await this.transport.invoke("rules_export");
    return z.string().parse(raw);
  }

  async recentApps() {
    const raw = await this.transport.invoke("recent_apps");
    return appRefSchema.array().parse(raw);
  }

  async appIcons(ids: readonly string[]) {
    const raw = await this.transport.invoke("app_icons", { ids: [...ids] });
    return appIconsSchema.parse(raw);
  }

  async historyQuery(args: HistoryQueryArgs) {
    const raw = await this.transport.invoke("history_query", { ...args });
    return historyPageSchema.parse(raw);
  }

  async historyEdits(ids: string[]) {
    return z
      .record(z.string(), entryEditsSchema)
      .parse(await this.transport.invoke("history_edits", { ids }));
  }

  async historyEdit(request: HistoryEditRequest) {
    return entryEditsSchema.parse(await this.transport.invoke("history_edit", { ...request }));
  }

  async historyEntry(id: string) {
    const raw = await this.transport.invoke("history_entry", { id });
    return historyEntrySchema.nullable().parse(raw);
  }

  async historyStats(boundaries: readonly number[]) {
    const raw = await this.transport.invoke("history_stats", { boundaries: [...boundaries] });
    return historyStatsSchema.parse(raw);
  }

  async historyHits() {
    const raw = await this.transport.invoke("history_hits");
    return historyHitsSchema.parse(raw);
  }

  async mirrorHistoryQuery(desktop: string, args: HistoryQueryArgs) {
    const raw = await this.transport.invoke("mirror_history_query", { desktop, ...args });
    return historyPageSchema.parse(raw);
  }

  async mirrorHistoryEntry(desktop: string, id: string) {
    const raw = await this.transport.invoke("mirror_history_entry", { desktop, id });
    return mirrorEntrySchema.nullable().parse(raw);
  }

  async mirrorProfile(desktop: string) {
    const raw = await this.transport.invoke("mirror_profile", { desktop });
    return mirrorProfileSchema.nullable().parse(raw);
  }

  async permissionsStatus() {
    const raw = await this.transport.invoke("permissions_status");
    return permissionReportSchema.parse(raw);
  }

  async permissionsRequest(permission: Permission): Promise<void> {
    await this.transport.invoke("permissions_request", { permission });
  }

  async chatThinkingOptions({ baseUrl, model }: { baseUrl: string; model: string }) {
    const raw = await this.transport.invoke("chat_thinking_options", { baseUrl, model });
    return chatThinkingSchema.array().parse(raw);
  }

  async providerConsoleOpen(
    provider: ProviderId,
    page?: ConsolePage,
    site?: SiteId,
  ): Promise<void> {
    await this.transport.invoke("provider_console_open", {
      provider,
      ...(page === undefined ? {} : { page }),
      ...(site === undefined ? {} : { site }),
    });
  }

  async guideOpen(page: GuidePage, locale: string, provider?: ProviderId): Promise<void> {
    await this.transport.invoke("guide_open", {
      page,
      locale,
      ...(provider === undefined ? {} : { provider }),
    });
  }

  async projectLinkOpen(link: ProjectLink): Promise<void> {
    await this.transport.invoke("project_link_open", { link });
  }

  async releasePageOpen(version: string): Promise<void> {
    await this.transport.invoke("release_page_open", { version });
  }

  async modelFolderOpen(id: string): Promise<void> {
    await this.transport.invoke("model_folder_open", { id });
  }

  async modelLinkOpen(id: string, file: string, source: number): Promise<void> {
    await this.transport.invoke("model_link_open", { id, file, source });
  }

  async modelTermsOpen(id: string, link: "terms" | "policy"): Promise<void> {
    await this.transport.invoke("model_terms_open", { id, link });
  }

  async modelsLocationChoose(title: string): Promise<boolean> {
    const raw = await this.transport.invoke("models_location_choose", { title });
    return z.boolean().parse(raw);
  }

  async feedbackDiagnostics(locale: string) {
    const raw = await this.transport.invoke("feedback_diagnostics", { locale });
    return feedbackInfoSchema.parse(raw);
  }

  async feedbackLog() {
    const raw = await this.transport.invoke("feedback_log");
    return feedbackLogSchema.nullable().parse(raw);
  }

  async feedbackSubmit(draft: FeedbackDraft) {
    const raw = await this.transport.invoke("feedback_submit", { ...draft });
    return feedbackReceiptSchema.parse(raw);
  }

  async feedbackAttachmentAdd(file: AttachmentFile) {
    const raw = await this.transport.invokeRaw("feedback_attachment_add", file.bytes, {
      "x-voltip-name": encodeURIComponent(file.name),
      "x-voltip-type": file.type,
    });
    return stagedAttachmentSchema.parse(raw);
  }

  async feedbackAttachmentRemove(id: string) {
    await this.transport.invoke("feedback_attachment_remove", { id });
  }

  async feedbackAttachmentsClear() {
    await this.transport.invoke("feedback_attachments_clear");
  }

  async logsOpen() {
    await this.transport.invoke("logs_open");
  }

  async phoneClipboardRead() {
    const raw = await this.transport.invoke("phone_clipboard_read");
    return z.object({ text: z.string().nullable() }).parse(raw).text;
  }

  async presetsBuiltin() {
    const raw = await this.transport.invoke("presets_builtin");
    return builtinPresetTextSchema.array().parse(raw);
  }

  async scenesBuiltin() {
    const raw = await this.transport.invoke("scenes_builtin");
    return builtinSceneTermsSchema.array().parse(raw);
  }

  async injectPreflight() {
    const raw = await this.transport.invoke("inject_preflight");
    return injectPreflightSchema.parse(raw);
  }

  async pasteText(text: string) {
    const raw = await this.transport.invoke("paste_text", { text });
    return pasteOutcomeSchema.parse(raw);
  }

  async overlayCopy(text: string) {
    await this.transport.invoke("overlay_copy", { text });
  }

  async overlayPaste(text: string) {
    const raw = await this.transport.invoke("overlay_paste", { text });
    return pasteOutcomeSchema.parse(raw);
  }

  async askInsert() {
    const raw = await this.transport.invoke("ask_insert");
    return pasteOutcomeSchema.parse(raw);
  }

  async overlayDrag(
    phase: OverlayDragPhase,
    id: number,
    seq: number,
    pressed?: { x: number; y: number },
  ) {
    await this.transport.invoke("overlay_drag", { phase, id, seq, ...pressed });
  }

  async overlayMovable() {
    return z.boolean().parse(await this.transport.invoke("overlay_movable"));
  }

  async overlayResize(height: number, areas?: readonly OverlayArea[]) {
    return overlayExtentSchema.parse(
      await this.transport.invoke("overlay_resize", { height, ...(areas && { areas }) }),
    );
  }

  async openHistory() {
    await this.transport.invoke("open_history");
  }

  async openSuggestions() {
    await this.transport.invoke("open_suggestions");
  }

  async openPrivacy() {
    await this.transport.invoke("open_privacy");
  }

  async desktopStartup(change?: StartupChange) {
    return desktopStartupSchema
      .nullable()
      .parse(await this.transport.invoke("desktop_startup", change ? { change } : {}));
  }

  async settingsWindowSupported() {
    return z.boolean().parse(await this.transport.invoke("settings_window_supported"));
  }

  async openSettingsWindow(section: string, title: string) {
    return z
      .boolean()
      .parse(await this.transport.invoke("settings_window_open", { section, title }));
  }

  async settingsWindowStart(ticket: number) {
    return z
      .string()
      .min(1)
      .parse(await this.transport.invoke("settings_window_start", { ticket }));
  }

  async settingsWindowReady() {
    return z
      .string()
      .nullable()
      .parse(await this.transport.invoke("settings_window_ready"));
  }

  async openInMain(path: string) {
    await this.transport.invoke("main_window_navigate", { path });
  }

  async openLink(url: string) {
    await this.transport.invoke("link_open", { url });
  }

  async pageError(message: string) {
    await this.transport.invoke("page_error", { message });
  }

  meter(deviceId: string | undefined, onFrame: FrameListener): Promise<Unsubscribe> {
    return this.levels({ deviceId: deviceId ?? null }, onFrame);
  }

  takeLevels(onFrame: FrameListener): Promise<Unsubscribe> {
    return this.levels({ deviceId: null, takesOnly: true }, onFrame);
  }

  private async levels(
    args: CommandArgs["audio_meter_start"],
    onFrame: FrameListener,
  ): Promise<Unsubscribe> {
    const warn = this.warn();
    const channel = (this.transport.channel ?? newChannel)();
    let stopped = false;
    // Tauri's `Channel` is not an EventTarget: `onmessage` is its only delivery hook.
    // oxlint-disable-next-line unicorn/prefer-add-event-listener
    channel.onmessage = (raw) => {
      if (stopped) return;
      const parsed = levelFrameSchema.safeParse(raw);
      if (parsed.success) onFrame(parsed.data);
      else warn("audio meter frame dropped: payload failed validation", parsed.error.issues);
    };
    // The shell owns the microphone (one hub, many subscribers): the id names this subscription.
    const raw = await this.transport.invoke("audio_meter_start", { ...args, onFrame: channel });
    const id = z.number().int().nonnegative().parse(raw);
    return () => {
      if (stopped) return;
      stopped = true;
      void this.transport.invoke("audio_meter_stop", { id }).catch((e: unknown) => {
        warn("audio_meter_stop failed", e);
      });
    };
  }

  private warn(): (message: string, detail: unknown) => void {
    return (
      this.transport.warn ??
      ((m, d) => {
        console.warn(m, d);
      })
    );
  }

  /** Events reach `listener` from the moment the shell has registered it. A registration the shell
   *  refused is tried again until it lands (docs/dictation.md §33.2); the listener then missed
   *  whatever was sent before, so it first gets the whole state, then the events that came while
   *  that state was on its way, in order. */
  on(listener: EventListener): Unsubscribe {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    /** While a late registration waits for its whole state: the events since. */
    let held: UiEvent[] | undefined;
    const warn = this.warn();
    const handler = ({ payload }: { payload: unknown }) => {
      if (disposed) return;
      const parsed = uiEventSchema.safeParse(payload);
      if (!parsed.success) {
        warn("voltip://event dropped: payload failed validation", parsed.error.issues);
        return;
      }
      if (held) held.push(parsed.data);
      else listener(parsed.data);
    };
    const catchUp = () => {
      held = [];
      const release = (state?: UiState) => {
        const since = held ?? [];
        held = undefined;
        if (disposed) return;
        if (state) listener({ ...state, type: "state" });
        for (const event of since) listener(event);
      };
      this.getState().then(release, (e: unknown) => {
        warn("core_state for a late voltip://event listener failed", e);
        release();
      });
    };
    const register = (attempt: number): Promise<void> =>
      this.transport.listen(UI_EVENT_NAME, handler).then(
        (off) => {
          if (disposed) {
            off();
            return;
          }
          unlisten = off;
          if (attempt > 0) catchUp();
        },
        (e: unknown) => {
          if (attempt === 0)
            warn("voltip://event listener could not be registered; trying again", e);
          if (disposed) return;
          const delay = Math.min(LISTEN_RETRY_MAX_MS, LISTEN_RETRY_FIRST_MS * 2 ** attempt);
          retry = setTimeout(() => {
            retry = undefined;
            void register(attempt + 1);
          }, delay);
        },
      );
    // `getState` waits for the first attempt only: a refused one is caught up as above.
    const first = register(0);
    this.registering.add(first);
    void first.then(() => this.registering.delete(first));
    return () => {
      disposed = true;
      if (retry !== undefined) clearTimeout(retry);
      unlisten?.();
    };
  }
}
