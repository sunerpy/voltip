import type {
  AcceptOutcome,
  OverlayDragPhase,
  OverlayArea,
  OverlayExtent,
  AppIcons,
  AppRef,
  ArgsOf,
  BackupExportOutcome,
  BackupFolderOutcome,
  BackupImportOutcome,
  BackupOpenOutcome,
  BackupParts,
  ImportMode,
  ImportsView,
  AttachmentFile,
  AudioDevice,
  AudioOutputs,
  BuiltinPresetText,
  ChatThinking,
  ConsolePage,
  ExportFormat,
  ExportOutcome,
  BuiltinSceneTerms,
  FeedbackDraft,
  FeedbackInfo,
  FeedbackLog,
  FeedbackReceipt,
  HistoryEntry,
  EntryEdits,
  HistoryEditRequest,
  TextVersion,
  DictionaryEntry,
  DictionaryTarget,
  ProfileAction,
  HistoryHits,
  HistoryPage,
  HistoryQueryArgs,
  HistoryStats,
  InjectPreflight,
  MirrorEntry,
  MirrorProfile,
  LevelFrame,
  MutationCommand,
  PasteOutcome,
  PreviewDraft,
  Permission,
  SegmentText,
  RuleWarning,
  SuggestionAcceptArgs,
  SuggestionPair,
  SuggestionPick,
  SuggestionsAnswer,
  BatchAcceptOutcome,
  BatchIgnoreOutcome,
  BatchUndoOutcome,
  UndoOutcome,
  PermissionReport,
  DesktopStartup,
  StartupChange,
  GuidePage,
  ProjectLink,
  ProviderId,
  SiteId,
  StagedAttachment,
  UiEvent,
  UiState,
  UpdateStatus,
  VocabularyBacktest,
  VocabularyBacktestArgs,
  VocabularyPreview,
} from "./schema";

export type EventListener = (event: UiEvent) => void;
export type Unsubscribe = () => void;
export type FrameListener = (frame: LevelFrame) => void;
/** The paths of files dropped on the window (`tauri://drag-drop`). */
export type DropListener = (paths: string[]) => void;

/** What the webviews talk to. Implemented by `TauriBackend` (real) and `MockBackend` (in-memory). */
export interface Backend {
  /** The Chat controls the draft model accepts, without contacting the provider. */
  chatThinkingOptions(args: { baseUrl: string; model: string }): Promise<ChatThinking[]>;
  /** Everything the UI renders right now (`core_state`). */
  getState(): Promise<UiState>;
  /** Dispatch a command; resolves once the core accepted it. */
  invoke<C extends MutationCommand>(name: C, ...args: ArgsOf<C>): Promise<void>;
  /** Subscribe to validated `voltip://event` payloads. */
  on(listener: EventListener): Unsubscribe;
  /** Microphones the native audio backend can open (`audio_devices`); default device first. */
  audioDevices(): Promise<AudioDevice[]>;
  /** Whether the computer's sound can be recorded here and the output devices it can be recorded
   *  from (`audio_outputs`, docs/dictation.md §22). */
  audioOutputs(): Promise<AudioOutputs>;
  /** 导出字幕（SRT）/ 导出文本（TXT） of entry `id` (`history_export`, docs/dictation.md §22): the
   *  shell's save dialog offers `fileName`, and the shell writes the file. `subtitles` picks the
   *  text of an imported file's subtitles (§31); absent: the polished one where there is one. */
  historyExport(
    id: string,
    format: ExportFormat,
    fileName: string,
    subtitles?: SegmentText,
    textVersion?: TextVersion,
  ): Promise<ExportOutcome>;
  /** The import queue (`imports_state`, docs/dictation.md §31); the same value `UiState.imports`
   *  carries. */
  importsState(): Promise<ImportsView>;
  /** 导入音频或视频… (`import_pick`, §31): the shell's open dialog, titled `title`, for several
   *  files at once; `media` names the filter of the files the import reads, `all` the one of any
   *  file. The paths chosen; none when the dialog was closed. */
  importPick(title: string, media: string, all: string): Promise<string[]>;
  /** Files dropped on the window (§31): the history page imports them. The returned function
   *  stops listening. */
  onFileDrop(listener: DropListener): Unsubscribe;
  /** 导出备份 (`backup_export`, docs/dictation.md §4.6): the shell's save dialog offers `fileName`,
   *  and the shell writes the history, the dictionary, the rules, the scenes and the presets into
   *  one file. */
  backupExport(fileName: string): Promise<BackupExportOutcome>;
  /** 导入备份, first step (`backup_open`): the shell's open dialog, titled `title`, then the file read
   *  and checked whole. The preview names what it holds; nothing has changed yet. */
  backupOpen(title: string): Promise<BackupOpenOutcome>;
  /** 导入备份, second step (`backup_import`): restore `parts` of the backup the preview's `token`
   *  names, merged with what is here or in its place; resolves with what each part restored. */
  backupImport(token: string, parts: BackupParts, mode: ImportMode): Promise<BackupImportOutcome>;
  /** Close a preview without importing (`backup_discard`): the shell lets go of the backup. */
  backupDiscard(token: string): Promise<void>;
  /** 自动备份位置 · 更改… (`backup_folder_choose`, docs/dictation.md §4.6.1): the shell's folder
   *  dialog titled `title`, then a trial file in the folder chosen; the automatic backups go there
   *  from now on, and `auto_backup` events follow. */
  backupFolderChoose(title: string): Promise<BackupFolderOutcome>;
  /** 打开文件夹 (`backup_folder_open`): the automatic backups' folder in the file manager, made
   *  when missing. */
  backupFolderOpen(): Promise<void>;
  /** Start the native input level meter on `deviceId` (default device when `undefined`). Frames
   *  stream at ≈ 30 Hz through a Tauri `Channel`; the returned function stops the meter. */
  meter(deviceId: string | undefined, onFrame: FrameListener): Promise<Unsubscribe>;
  /** The levels of the takes themselves (docs/dictation.md §22): what the recorder hears while one
   *  records, from whichever source it records, and nothing between takes. It opens no microphone. */
  takeLevels(onFrame: FrameListener): Promise<Unsubscribe>;
  /** The updater's current status (`update_status`); the same value `UiState.update` carries. */
  updateStatus(): Promise<UpdateStatus>;
  /** Read a specific dictionary without selecting it. With entryIds use the current
   * catalog target to resolve just the history hits across books in one revision. */
  dictionaryEntries(target: DictionaryTarget, entryIds?: string[]): Promise<DictionaryEntry[]>;
  /** Atomically switch or change the dictionary library, guarding against a stale editor. */
  dictionaryManage(target: DictionaryTarget | null, action: ProfileAction): Promise<void>;
  /** Use the default books or the specified scene order for this trial only.
   *  Run `text` through those dictionaries and the replacement rules exactly as a take would run
   *  them, minus the LLM (`vocabulary_preview`, docs/dictation.md §16.4); `draft` stands in for the
   *  rule it names (or is appended). Rejects with the core's message when the draft is invalid (a
   *  regex that does not compile) or the text is over `MAX_TEXT_BYTES`. */
  vocabularyPreview(
    text: string,
    draft?: PreviewDraft,
    dictionaryIds?: string[],
  ): Promise<VocabularyPreview>;
  /** What `draft`, a dictionary entry or a rule not saved yet, would change in the newest recognised
   *  takes, leaving out `historyId` (`vocabulary_backtest`, docs/dictation.md §16.9): the history
   *  page's quick-fix card shows it before anything is saved. Rejects with the core's message when
   *  the draft is wrong on its own or `limit` is outside 1–`MAX_BACKTEST_LIMIT`. */
  vocabularyBacktest(args: VocabularyBacktestArgs): Promise<VocabularyBacktest>;
  /** The dictionary's learning suggestions (`vocabulary_suggestions`, docs/dictation.md §16.10):
   *  the pairs the AI clean-up changed in the newest recognised takes that the dictionary does not
   *  correct yet and that are not ignored, most frequent first, at most `limit` (default and most
   *  `MAX_SUGGESTIONS`); `history_off` while history recording is off. Desktop only. */
  vocabularySuggestions(limit?: number): Promise<SuggestionsAnswer>;
  /** 加入词典 on a suggestion (`vocabulary_suggestion_accept`): a new entry from history entry
   *  `historyId`, or `heard` added to the entry with that spelling; resolves with what 撤销 needs,
   *  or why nothing changed (a refusal is an outcome, not a rejection). */
  vocabularySuggestionAccept(args: SuggestionAcceptArgs): Promise<AcceptOutcome>;
  /** 撤销 of an accepted suggestion (`vocabulary_suggestion_undo`), by the undo's `id`. */
  vocabularySuggestionUndo(id: string): Promise<UndoOutcome>;
  /** 加入词典 for 1–`MAX_SUGGESTION_BATCH` suggestions at once (`vocabulary_suggestions_accept`):
   *  in order, picks with one right spelling into one entry, with one write; resolves with what
   *  became of each pick and what 撤销 sends back. Rejects, nothing changed, when a pair is not one. */
  vocabularySuggestionsAccept(
    pairs: SuggestionPick[],
    destination?: DictionaryTarget,
  ): Promise<BatchAcceptOutcome>;
  /** 忽略 for 1–`MAX_SUGGESTION_BATCH` suggestions at once (`vocabulary_suggestions_ignore`), with
   *  one write; resolves with what 撤销 sends back, or why nothing changed. */
  vocabularySuggestionsIgnore(
    pairs: SuggestionPair[],
    target?: DictionaryTarget,
  ): Promise<BatchIgnoreOutcome>;
  /** 撤销 of a batch (`vocabulary_suggestions_undo`), by its undo id. */
  vocabularySuggestionsUndo(id: string): Promise<BatchUndoOutcome>;
  /** The rules page's hints (`rules_warnings`, §16.10): duplicate rules, rules that turn each
   *  other back, rules that undo a dictionary entry. */
  rulesWarnings(): Promise<RuleWarning[]>;
  /** The replacement rules as TOML text (`rules_export`, §16.5). */
  rulesExport(): Promise<string>;
  /** The applications the history saw, newest first, one per id (`recent_apps`,
   *  docs/dictation.md §18.6): what the scene editor offers to pick from. */
  recentApps(): Promise<AppRef[]>;
  /** The icons of the applications `ids`, by id, for the ones the history names that have one
   *  (`app_icons`, docs/dictation.md §18.12): at most `MAX_APP_ICON_IDS` of them, at once when one
   *  of them is kept, else within a second and a half. `null` for one still on its way, which a
   *  later answer has. The desktop's only. */
  appIcons(ids: readonly string[]): Promise<AppIcons>;
  /** A page of the history, filtered, searched and paged by the core (`history_query`,
   *  docs/dictation.md §4.4). Rejects when `limit` is outside 1–`HISTORY_QUERY_LIMIT`. */
  historyQuery(args: HistoryQueryArgs): Promise<HistoryPage>;
  /** One history entry, `null` once it is gone (`history_entry`). */
  historyEntry(id: string): Promise<HistoryEntry | null>;
  historyEdits(ids: string[]): Promise<Record<string, EntryEdits>>;
  historyEdit(request: HistoryEditRequest): Promise<EntryEdits>;
  /** The dictations between each two of `boundaries` (local midnights, increasing, 2–43) and
   *  over the whole history (`history_stats`, §4.5). */
  historyStats(boundaries: readonly number[]): Promise<HistoryStats>;
  /** How often each dictionary entry and rule fired in the history (`history_hits`, §16.3). */
  historyHits(): Promise<HistoryHits>;
  /** Phone (docs/dictation.md §20.8): a page of the copy of computer `desktop`'s history (its key
   *  in hex), read like the phone's own; empty when there is no copy (`mirror_history_query`). */
  mirrorHistoryQuery(desktop: string, args: HistoryQueryArgs): Promise<HistoryPage>;
  /** Phone: one entry of the copy and whether it arrived shortened, `null` once it is gone. */
  mirrorHistoryEntry(desktop: string, id: string): Promise<MirrorEntry | null>;
  /** Phone: the computer's settings as the copy holds them (设置 › 电脑), `null` before any arrived. */
  mirrorProfile(desktop: string): Promise<MirrorProfile | null>;
  /** What the OS grants right now (`permissions_status`, docs/dictation.md §15.1). */
  permissionsStatus(): Promise<PermissionReport>;
  /** Ask the OS for one permission (`permissions_request`); resolves once the request was issued
   *  (the answer arrives through the next `permissionsStatus`). */
  permissionsRequest(permission: Permission): Promise<void>;
  /** Would an injection into the current foreground window land (`inject_preflight`, §15.3). */
  injectPreflight(): Promise<InjectPreflight>;
  /** 「粘贴到上一个窗口」 (`paste_text`): paste `text` into the window the user came from, or copy
   *  it; resolves with what became of it (a refusal is an outcome, not a rejection). */
  pasteText(text: string): Promise<PasteOutcome>;
  /** The result card's 复制 (`overlay_copy`, docs/dictation.md §28): `text` onto the native
   *  clipboard; rejects when it cannot be written. */
  overlayCopy(text: string): Promise<void>;
  /** The result card's 粘贴 (`overlay_paste`, §28): `text` into the window in front of Voltip, or
   *  copied; resolves with what became of it, as `pasteText` does. */
  overlayPaste(text: string): Promise<PasteOutcome>;
  /** The answer card's 插入 (`ask_insert`, docs/dictation.md §39.3): the answer on screen, the way
   *  `overlayPaste` goes; `failed { invalid }` when none is on screen any more. */
  askInsert(): Promise<PasteOutcome>;
  /** One message of a drag of the pill (`overlay_drag`, docs/dictation.md §38): the shell reads the
   *  cursor and moves the pill's window; `end` saves where it was let go. `pressed`, at the start:
   *  where on the pill's page the pointer was pressed, from its top-left, in device pixels. */
  overlayDrag(
    phase: OverlayDragPhase,
    id: number,
    seq: number,
    pressed?: { x: number; y: number },
  ): Promise<void>;
  /** Whether the pill can be dragged in this session (`overlay_movable`, §38): on Windows and X11,
   *  not on macOS, a pure Wayland session or the phone. */
  overlayMovable(): Promise<boolean>;
  /** The pill's page needs a window `height` CSS pixels tall (`overlay_resize`, §39.10). Resolves
   *  with what the window has from now on, or will have once the pill shows: less than asked for
   *  where the screen has no more room, and what it had while the pill is being dragged. `areas`:
   *  the parts of the page that take clicks from now on; left out, they stay what they were, which
   *  is the whole window until the page has said it once. */
  overlayResize(height: number, areas?: readonly OverlayArea[]): Promise<OverlayExtent>;
  /** The result card's 打开历史 (`open_history`, §28): the main window comes up on the history page. */
  openHistory(): Promise<void>;
  /** The learn notice's 查看 (`open_suggestions`, docs/dictation.md §35): the main window comes up
   *  on the dictionary's learning suggestions. */
  openSuggestions(): Promise<void>;
  /** The learn notice's 打开设置 (`open_privacy`, §35): the main window comes up on 设置 › 隐私与数据. */
  openPrivacy(): Promise<void>;
  /** Whether 设置 opens in a window of its own (`settings_window_supported`, docs/frontend.md
   *  §4): on Windows and Linux, not on macOS, in the browser preview or on the phone. */
  settingsWindowSupported(): Promise<boolean>;
  /** Read or change a device-local startup preference. Unsupported hosts return null. */
  desktopStartup(change?: StartupChange): Promise<DesktopStartup | null>;
  /** Open 设置 on `section` in its own window, or bring the open one forward on it
   *  (`settings_window_open`); false where 设置 stays a dialog. `title` is the window's title. */
  openSettingsWindow(section: string, title: string): Promise<boolean>;
  /** Only a preloaded settings window waits here for the user's first request. The shell
   *  returns the full place, including any subpage and focus anchor, or rejects a stale ticket. */
  settingsWindowStart(ticket: number): Promise<string>;
  /** The settings window has painted its state (`settings_window_ready`): the shell shows it, and
   *  answers the group asked for while the page was loading (`null` when none). */
  settingsWindowReady(): Promise<string | null>;
  /** The main window comes up on `path` (`main_window_navigate`): a page the settings window hands
   *  over, such as 反馈 from 设置 › 关于与更新. */
  openInMain(path: string): Promise<void>;
  /** Open a link the user clicked in an answer (docs/dictation.md §39.3) in the system's browser
   *  (`link_open`): http and https only, the shell refuses anything else. */
  openLink(url: string): Promise<void>;
  /** A part of a page could not be drawn and something simpler stands in its place
   *  (`page_error`, docs/frontend.md §4): `message` goes into the app's log. */
  pageError(message: string): Promise<void>;
  /** Open the vendor's API-key page (`site`'s, for a vendor with several, docs/dictation.md
   *  §3.2), with `page: "quota"` its page of free quota and usage, or with `page: "setup"` the page
   *  where its service is activated (§3.16), in the browser (`provider_console_open`); the shell
   *  only opens catalogue URLs, so the webview names the provider, the page and the site, never a
   *  URL. */
  providerConsoleOpen(provider: ProviderId, page?: ConsolePage, site?: SiteId): Promise<void>;
  /** Open a project page in the browser (`project_link_open`): the repository or its new-issue
   *  page; the shell builds the URL from its own repository. */
  projectLinkOpen(link: ProjectLink): Promise<void>;
  /** Open the release page of `version` (`major.minor.patch`) in the browser (`release_page_open`,
   *  docs/dictation.md §40): the shell builds the URL from its own repository and refuses anything
   *  that is not a version. */
  releasePageOpen(version: string): Promise<void>;
  /** Open a page of the user guide in the browser (`guide_open`), in `locale`'s language, at
   *  `provider`'s section of the providers page (docs/dictation.md §3.16); the shell builds the
   *  URL. */
  guideOpen(page: GuidePage, locale: string, provider?: ProviderId): Promise<void>;
  /** `model_folder_open` (docs/dictation.md §10): the model's directory in the file manager,
   *  created when missing. */
  modelFolderOpen(id: string): Promise<void>;
  /** `model_link_open`: `files[file].urls[source]` of the model in the browser; the shell takes
   *  the address from the core's catalogue. */
  modelLinkOpen(id: string, file: string, source: number): Promise<void>;
  /** `model_terms_open` (docs/dictation.md §10.10): the terms the model comes under (`terms`) or
   *  what they prohibit (`policy`) in the browser; the shell takes the address from the core's
   *  catalogue. */
  modelTermsOpen(id: string, link: "terms" | "policy"): Promise<void>;
  /** 更改位置 (`models_location_choose`, docs/dictation.md §10.9): the shell's folder dialog,
   *  titled `title`, then the move of the model library into the folder chosen; `false` when the
   *  dialog was closed. The move reports through `models_location` events. */
  modelsLocationChoose(title: string): Promise<boolean>;
  /** What a 反馈 report would carry and whether this build can send it (`feedback_diagnostics`,
   *  docs/feedback.md); `locale` is the language the webview resolved. */
  feedbackDiagnostics(locale: string): Promise<FeedbackInfo>;
  /** The end of the app's log as the next report would carry it (`feedback_log`, docs/feedback.md
   *  「运行日志」): the shell keeps what it answered, and a report with `log` sends exactly that.
   *  `null` while nothing was logged. */
  feedbackLog(): Promise<FeedbackLog | null>;
  /** Post a report (`feedback_submit`); rejects with a `FeedbackError` wire name. */
  feedbackSubmit(draft: FeedbackDraft): Promise<FeedbackReceipt>;
  /** Stage a screenshot or a screen recording for the next report (`feedback_attachment_add`);
   *  rejects with a `FeedbackAttachmentError` wire name. */
  feedbackAttachmentAdd(file: AttachmentFile): Promise<StagedAttachment>;
  /** Drop a staged file (`feedback_attachment_remove`). */
  feedbackAttachmentRemove(id: string): Promise<void>;
  /** Drop every staged file (`feedback_attachments_clear`). */
  feedbackAttachmentsClear(): Promise<void>;
  /** Show the log (`logs_open`): its folder in the file manager, or on a phone the share sheet
   *  with the log as a file. */
  logsOpen(): Promise<void>;
  /** The phone's clipboard text (`phone_clipboard_read`, docs/dictation.md §20.6), `null` when it
   *  holds none; rejects on a shell that has no phone clipboard. */
  phoneClipboardRead(): Promise<string | null>;
  /** Every built-in preset's text (`presets_builtin`, docs/dictation.md §21): what 复制为自定义
   *  starts from; rejects on the phone, which has no presets. */
  presetsBuiltin(): Promise<BuiltinPresetText[]>;
  /** Every built-in scene's term pack (`scenes_builtin`, docs/dictation.md §18.10): what 查看术语
   *  lists; rejects on the phone, which has no scenes. */
  scenesBuiltin(): Promise<BuiltinSceneTerms[]>;
}
