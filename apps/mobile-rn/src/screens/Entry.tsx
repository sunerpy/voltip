// One entry of the phone's history (apps/mobile's HistoryEntry, docs/dictation.md §20.7): its text
// as polished, as recognised and, after 用 AI 预设处理, as processed; when and how it was made; copy,
// share, star and delete (after a confirmation); for a long entry the processing and the exports,
// which go to the share sheet as files; and for a take this phone recognised, 纠正识别错误 (§16.9 4):
// its original text as words to pick, and what to make of them (features/QuickFix.tsx).
import { usePreventRemove } from "@react-navigation/native";
import {
  activeDictionary,
  type ExportFormat,
  type PhoneTextView,
  type EntryEdits,
  type TextVersion,
  type FixKind,
  type HistoryEntry as HistoryEntryData,
  type TextRange,
  type WordPiece,
  dayLabel,
  entryExcerpt,
  errorText,
  fixScope,
  fixTarget,
  formatCount,
  formatDuration,
  outcomeLabel,
  outputLanguageName,
  phoneHistoryText,
  prefillFor,
  presetLabel,
  presetRefLabel,
  refineModelText,
  sceneLabel,
  serviceReasonText,
  shortClockLabel,
  takePolishPairs,
  tapPiece,
  textChars,
  textMarks,
  wordPieces,
  wordSegmenter,
  listedPresets,
} from "@voltip/shared";
import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from "react";
import { View } from "react-native";
import { ProgressBar, Text } from "react-native-paper";

import { useBackend, useUiState } from "../backend/BackendProvider";
import { useI18n } from "../backend/i18n";
import { useNow } from "../backend/useNow";
import {
  FIX_BAR_SPACE,
  FixBar,
  FixLegend,
  type FixOpen,
  FixSheet,
  FixWords,
  type SavedFix,
} from "../features/QuickFix";
import { exportName, isLongEntry, useHistoryProcess } from "../hooks/useHistoryProcess";
import { useRootNavigation, useRootRoute } from "../routes";
import { useShell } from "../shell";
import { ActionButton, Button } from "../ui/Button";
import {
  EmptyState,
  FactRow,
  Hint,
  Mono,
  Page,
  Rows,
  Section,
  SectionTitle,
  StateLine,
  labelTone,
  useAppTheme,
  Segmented,
} from "../ui/kit";
import { TranscriptEditor, type EditSession } from "../features/TranscriptEditor";
import { TemporaryTranscript } from "../features/TemporaryTranscript";
import { SelectField } from "../ui/Select";

/** The entry `id` from the core (`history_entry`), asked again on every history event: `undefined`
 *  until the answer, `null` once it is gone. */
const noEdits: EntryEdits = { revision: null, saved: null, draft: null };
type LocalView = PhoneTextView | "edited";

function useEntry(id: string) {
  const { backend } = useBackend();
  const { history_recent: revision } = useUiState();
  const [refresh, setRefresh] = useState(0);
  const [answer, setAnswer] = useState<{
    id: string;
    entry: HistoryEntryData | null;
    edits: EntryEdits | null;
  }>();
  useEffect(() => {
    let live = true;
    void Promise.all([backend.historyEntry(id), backend.historyEdits([id]).catch(() => null)]).then(
      ([entry, versions]) => {
        if (live)
          setAnswer({ id, entry, edits: versions === null ? null : (versions[id] ?? noEdits) });
      },
      () => {
        if (live) setAnswer({ id, entry: null, edits: null });
      },
    );
    return () => {
      live = false;
    };
    // A history event can change a version without changing the selected id.
    // oxlint-disable-next-line react/exhaustive-effect-dependencies
  }, [backend, id, revision, refresh]);
  const update = (edits: EntryEdits) =>
    setAnswer((last) => (last?.id === id ? { ...last, edits } : last));
  const current = answer?.id === id ? answer : undefined;
  return {
    entry: current?.entry,
    edits: current?.edits,
    update,
    reload: () => setRefresh((n) => n + 1),
  };
}

/** The day, the time and how the take ended, above its text. */
export function EntryHeader({
  when,
  outcome,
}: {
  when: string;
  outcome: ReturnType<typeof outcomeLabel>;
}) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 4 }}>
      <SectionTitle style={{ flex: 1 }}>{when}</SectionTitle>
      <StateLine tone={labelTone(outcome.tone)} small testID="entry-outcome">
        {outcome.text}
      </StateLine>
    </View>
  );
}

/** The text of an entry as the chosen view shows it: selectable, in its own container. */
export function EntryText({ text, testID }: { text: string; testID: string }) {
  return (
    <Section padded>
      <Text variant="bodyLarge" selectable testID={testID} style={{ lineHeight: 28 }}>
        {text}
      </Text>
    </Section>
  );
}

/** 「配置 AI 服务」, while no service can polish (docs/dictation.md §3.19). */
function ConfigureAi({ testID }: { testID: string }) {
  const { t } = useI18n();
  const navigation = useRootNavigation();
  const { engines } = useUiState();
  if (engines.refine_ready) return null;
  return (
    <ActionButton
      testID={testID}
      style={{ alignSelf: "flex-start" }}
      onPress={() => {
        navigation.navigate("Ai");
      }}>
      {t("polish.configure")}
    </ActionButton>
  );
}

function LongTools({
  entry,
  process,
  version,
}: {
  entry: HistoryEntryData;
  process: ReturnType<typeof useHistoryProcess>;
  version: TextVersion | undefined;
}) {
  const theme = useAppTheme();
  const { backend } = useBackend();
  const shell = useShell();
  const { t, locale } = useI18n();
  const ui = useUiState();
  const { settings, presets } = ui;
  const [preset, setPreset] = useState<string>(settings.engines.refine_preset);
  const view = process.view;
  const running = view.state === "running";
  const processed = view.state === "done" ? view.processed : entry.processed;
  const hasSegments = (entry.segments ?? []).some((s) => s.text.trim().length > 0);
  const share = async (format: ExportFormat) => {
    const outcome = await backend.historyExport(
      entry.id,
      format,
      exportName(entry.at_ms),
      undefined,
      format === "txt" ? version : undefined,
    );
    if (outcome.kind === "failed")
      shell.toast(
        t(`history.long.exportFailed.${outcome.code}`, { detail: outcome.detail }),
        "danger",
      );
  };
  return (
    <Section title={t("history.long.title")} padded testID="phone-entry-long">
      {ui.dictionary_profiles && !running && (
        <Hint>{t("dictionary.profiles.process", { name: activeDictionary(ui, t) })}</Hint>
      )}
      <SelectField
        label={t("history.long.preset")}
        value={preset}
        disabled={running}
        options={[
          ...listedPresets(settings.engines.refine_preset, preset).map((id) => ({
            value: id,
            label: presetLabel(id, presets, locale),
          })),
          ...presets.map((p) => ({ value: p.id, label: p.name })),
        ]}
        onChange={setPreset}
      />
      {running ? (
        <Button mode="outlined" onPress={process.cancel}>
          {t("common.cancel")}
        </Button>
      ) : (
        <Button
          mode="contained"
          onPress={() => {
            process.start(preset);
          }}>
          {processed === undefined ? t("history.long.start") : t("history.long.again")}
        </Button>
      )}
      {running && (
        <View style={{ gap: 4 }}>
          <ProgressBar
            progress={view.total === 0 ? 0 : view.done / view.total}
            indeterminate={view.total === 0}
          />
          <Mono>{t("history.long.running", { done: view.done, total: view.total })}</Mono>
        </View>
      )}
      {view.state === "failed" && (
        <>
          <Hint tone="danger">{t("history.long.failed", { reason: view.reason })}</Hint>
          <ConfigureAi testID="entry-long-configure-ai" />
        </>
      )}
      {view.state === "cancelled" && <Hint>{t("history.long.cancelled")}</Hint>}
      <Text variant="bodySmall" style={{ color: theme.voltip.subtle }}>
        {t("history.long.note")}
      </Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        <Button
          mode="outlined"
          icon="share-variant-outline"
          disabled={!hasSegments}
          onPress={() => void share("srt")}>
          {t("mobile.entry.shareSrt")}
        </Button>
        <Button mode="outlined" icon="share-variant-outline" onPress={() => void share("txt")}>
          {t("mobile.entry.shareTxt")}
        </Button>
      </View>
      {version !== undefined ? (
        <Hint>{t("mobile.entry.shareCurrent")}</Hint>
      ) : (
        processed !== undefined && <Hint>{t("history.long.txtUsesProcessed")}</Hint>
      )}
    </Section>
  );
}

export function Entry() {
  const theme = useAppTheme();
  const shell = useShell();
  const navigation = useRootNavigation();
  const { backend } = useBackend();
  const { t, locale } = useI18n();
  const now = useNow() * 1000;
  const id = useRootRoute<"Entry">().params.id;
  const { entry, edits, update, reload } = useEntry(id);
  const ui = useUiState();
  const tooLarge = ui.phone_outbox_too_large.includes(id);
  const process = useHistoryProcess(id);
  const [view, setView] = useState<LocalView>();
  const [editor, setEditor] = useState<EditSession>();
  const [temporary, setTemporary] = useState<string>();

  // 纠正识别错误 (§16.9 4): only for a take this phone recognised, with words in its original text.
  const scope = entry == null ? undefined : fixScope(entry, "phone");
  const canFix = entry != null && scope?.kind === "fix" && entry.raw_text.trim() !== "";
  const [fixing, setFixing] = useState(false);
  const active = fixing && canFix;
  const [selection, setSelection] = useState<TextRange | undefined>(undefined);
  const [sheet, setSheet] = useState<FixOpen | undefined>(undefined);
  const [sheetOpen, setSheetOpen] = useState(false);
  const raw = entry?.raw_text ?? "";
  // The replacements the AI polish made: none when the take was not polished, and none that its
  // own corrections and rules account for (§16.9 3.1).
  const pairs = useMemo(
    () => (active && entry != null ? takePolishPairs(entry, ui.dictionary, ui.rules) : []),
    [active, entry, ui.dictionary, ui.rules],
  );
  const marks = useMemo(
    () => (active ? textMarks(raw, pairs, ui.dictionary) : []),
    [active, raw, pairs, ui.dictionary],
  );
  // Hermes has no `Intl.Segmenter`: on the phone the words are split by script (quick-fix.ts).
  const pieces = useMemo(
    () => (active ? wordPieces(raw, marks, wordSegmenter()) : []),
    [active, raw, marks],
  );
  const exitFix = useCallback(() => {
    setFixing(false);
    setSelection(undefined);
    setSheetOpen(false);
  }, []);
  const tap = useCallback((piece: WordPiece) => {
    setSelection((was) => tapPiece(was, piece));
  }, []);
  // The selection made fit for the sheet (grown to a whole replacement, its default kind).
  const target = useMemo(
    () =>
      entry != null && active && selection !== undefined
        ? fixTarget(entry, "raw", selection.start, selection.end, pairs)
        : undefined,
    [entry, active, selection, pairs],
  );
  // The bar's title and 完成 while words are being picked.
  useLayoutEffect(() => {
    navigation.setOptions(
      active
        ? {
            title: t("mobile.entry.fix"),
            headerRight: () => (
              <Button testID="entry-fix-done" onPress={exitFix}>
                {t("common.done")}
              </Button>
            ),
          }
        : {
            title: editor ? t("mobile.entry.editing") : t("mobile.title.entry"),
            headerRight: undefined,
          },
    );
  }, [navigation, active, exitFix, t, editor]);
  // Back leaves the picking first (an open sheet closes before that, on its own).
  usePreventRemove(active, exitFix);

  const committed = (before: EntryEdits, after: EntryEdits) => {
    update(after);
    setView(after.saved ? "edited" : "polished");
    const previous = before.saved;
    shell.toast(t(after.saved ? "mobile.entry.saved" : "mobile.entry.removed"), "neutral", {
      label: t("history.fix.undo"),
      onPress: () => {
        void backend
          .historyEdit({
            id,
            expected: after.revision,
            change: previous
              ? { kind: "save", text: previous.text, source: previous.source }
              : { kind: "remove" },
          })
          .then(
            (restored) => {
              update(restored);
              setView(restored.saved ? "edited" : "polished");
              shell.toast(t("mobile.entry.undone"));
            },
            () => shell.toast(t("mobile.entry.conflict"), "danger"),
          );
      },
    });
  };
  if (editor !== undefined)
    return (
      <TranscriptEditor
        session={editor}
        writable={entry != null && ui.settings.history.enabled}
        onClose={() => {
          // An incoming change may have won while the editor was open. A cancelled
          // session must never overwrite that newer version in the details view.
          reload();
          setEditor(undefined);
        }}
        onSave={(next) => {
          committed(editor.edits, next);
          setEditor(undefined);
        }}
      />
    );

  if (entry === undefined) return <Page>{null}</Page>;
  if (entry === null)
    return (
      <Page>
        <Section>
          <EmptyState icon="delete-outline" title={t("history.long.exportFailed.gone")}>
            {t("mobile.entry.goneBody")}
          </EmptyState>
        </Section>
      </Page>
    );

  const processed = process.view.state === "done" ? process.view.processed : entry.processed;
  const base = phoneHistoryText(
    entry,
    processed,
    view === undefined || view === "edited" ? "polished" : view,
    locale,
  );
  const savedEdit = edits?.saved;
  const views: { value: LocalView; label: string }[] = [...base.views];
  if (savedEdit) views.unshift({ value: "edited", label: t("mobile.entry.edited") });
  const shown: LocalView =
    savedEdit && (view === undefined || view === "edited") ? "edited" : base.shown;
  const text = shown === "edited" && savedEdit ? savedEdit.text : base.text;
  const version: TextVersion = shown === "polished" ? "result" : shown;
  const startEdit = () => {
    if (!edits) return;
    const source =
      edits.draft?.source ?? (version === "edited" ? (savedEdit?.source ?? "result") : version);
    const original = edits.draft
      ? (savedEdit?.text ??
        (source === "raw"
          ? entry.raw_text
          : source === "processed"
            ? (processed?.text ?? entry.text)
            : entry.text))
      : text;
    setEditor({
      id,
      original,
      source,
      edits,
      overwrite: !!savedEdit && (shown !== "edited" || edits.draft !== null),
    });
  };
  const removeEdit = () => {
    if (!edits) return;
    shell.confirm({
      title: t("mobile.entry.remove"),
      body: t("mobile.entry.removeBody"),
      confirmLabel: t("mobile.entry.remove"),
      onConfirm: () => {
        void backend.historyEdit({ id, expected: edits.revision, change: { kind: "remove" } }).then(
          (next) => committed(edits, next),
          () => shell.toast(t("mobile.entry.conflict"), "danger"),
        );
      },
    });
  };

  const outcome = outcomeLabel(entry.outcome, locale);
  // A take a computer delivered: the phone has the text the computer reported and the length of the
  // audio; the models and timings are in the computer's history.
  const sent = entry.origin?.kind === "sent";
  // docs/dictation.md §3.19: no service could polish it. Said beside the text, with the way on,
  // instead of among the facts.
  const failure = sent || entry.refined ? undefined : entry.refine_failure;
  const unconfigured = failure === "unconfigured";
  const fail = (e: unknown) => {
    shell.toast(t("mobile.toast.error", { message: errorText(e) }), "danger");
  };
  const copy = () => {
    void backend.pasteText(text).then(
      (answer) => {
        if (answer.kind === "failed") shell.toast(t("mobile.recent.copyFailed"), "danger");
        else shell.toast(t("history.detail.copied", { n: textChars(text) }));
      },
      () => {
        shell.toast(t("mobile.recent.copyFailed"), "danger");
      },
    );
  };
  const remove = () => {
    shell.confirm({
      title: t("history.confirm.deleteTitle"),
      body: t("history.confirm.deleteBody", {
        when: `${dayLabel(entry.at_ms, now, locale)} ${shortClockLabel(entry.at_ms)}`,
        excerpt: entryExcerpt(entry),
      }),
      confirmLabel: t("common.delete"),
      onConfirm: () => {
        backend.invoke("history_delete", { id: entry.id }).then(() => {
          navigation.goBack();
        }, fail);
      },
    });
  };
  const openSheet = (kind: FixKind) => {
    if (target === undefined) return;
    const prefill = { ...prefillFor(target), kind };
    setSheet((was) => ({ id: (was?.id ?? 0) + 1, kind, prefill }));
    setSheetOpen(true);
  };
  const closeSheet = () => {
    setSheetOpen(false);
  };
  const saved = (fix: SavedFix) => {
    setSheetOpen(false);
    setSelection(undefined);
    shell.toast(fix.message, "neutral", {
      label: t("history.fix.undo"),
      onPress: () => {
        // The lists as they are now: the entry or rule the save made is found by what it is.
        backend.getState().then(fix.undo).catch(fail);
      },
    });
  };
  const openDictionary = () => {
    setSheetOpen(false);
    navigation.navigate("Dictionary");
  };

  const header = (
    <EntryHeader
      when={`${dayLabel(entry.at_ms, now, locale)} ${shortClockLabel(entry.at_ms)}`}
      outcome={outcome}
    />
  );
  if (active) {
    return (
      <View style={{ flex: 1 }}>
        <Page testID="phone-entry-fix">
          {header}
          <SectionTitle style={{ paddingHorizontal: 4 }}>{t("history.view.raw")}</SectionTitle>
          <FixWords pieces={pieces} selection={selection} onTap={tap} />
          <FixLegend marks={marks} />
          {target !== undefined && <View style={{ height: FIX_BAR_SPACE }} />}
        </Page>
        {target !== undefined && (
          <FixBar
            target={target}
            onClear={() => {
              setSelection(undefined);
            }}
            onOpen={openSheet}
          />
        )}
        <FixSheet
          open={sheetOpen}
          spec={sheet}
          entry={entry}
          onClose={closeSheet}
          onSaved={saved}
          onOpenDictionary={openDictionary}
        />
      </View>
    );
  }

  return (
    <Page testID="phone-entry">
      {header}
      {views.length > 1 && (
        <Segmented
          label={t("history.view.label")}
          value={shown}
          onChange={(v) => {
            setView(v);
          }}
          options={views}
        />
      )}
      {shown === "processed" && processed !== undefined && (
        <Hint>
          {t("history.view.processedBy", { preset: presetRefLabel(processed.preset, locale) })}
        </Hint>
      )}
      {temporary !== undefined && (
        <TemporaryTranscript text={temporary} onClose={() => setTemporary(undefined)} />
      )}
      {edits === null && <Hint tone="danger">{t("mobile.entry.readFailed")}</Hint>}
      {savedEdit && shown === "edited" && (
        <Hint>
          {t("mobile.entry.source", {
            source:
              base.views.find(
                (v) => v.value === (savedEdit.source === "result" ? "polished" : savedEdit.source),
              )?.label ?? t("history.view.raw"),
          })}
        </Hint>
      )}
      {edits?.draft && ui.settings.history.enabled && <Hint>{t("mobile.entry.draft")}</Hint>}
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        {entry.origin === undefined &&
        edits &&
        ui.settings.history.enabled &&
        (text.trim() || edits.draft) ? (
          <Button mode="contained" icon="pencil-outline" testID="entry-edit" onPress={startEdit}>
            {t(edits.draft ? "mobile.entry.resume" : "mobile.entry.editText")}
          </Button>
        ) : null}
        {(entry.origin !== undefined || !ui.settings.history.enabled) && !!text.trim() && (
          <Button
            mode="outlined"
            icon="pencil-outline"
            testID="entry-edit-copy"
            onPress={() => setTemporary(text)}>
            {t("mobile.entry.editText")}
          </Button>
        )}
        <Button mode="contained-tonal" icon="content-copy" onPress={copy}>
          {t("mobile.recent.copy")}
        </Button>
        <Button
          mode="contained-tonal"
          icon="share-variant-outline"
          onPress={() => void backend.invoke("phone_share_text", { text }).catch(fail)}>
          {t("mobile.recent.share")}
        </Button>
      </View>
      <EntryText text={text} testID="phone-entry-text" />
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        <Button
          mode={entry.starred ? "contained-tonal" : "outlined"}
          icon={entry.starred ? "star" : "star-outline"}
          accessibilityState={{ selected: entry.starred }}
          onPress={() =>
            void backend
              .invoke("history_star", { id: entry.id, starred: !entry.starred })
              .catch(fail)
          }>
          {entry.starred ? t("history.unstar") : t("history.star")}
        </Button>
        {canFix && (
          <Button
            mode="contained-tonal"
            icon="spellcheck"
            testID="entry-fix"
            onPress={() => {
              setFixing(true);
            }}>
            {t("mobile.entry.fix")}
          </Button>
        )}
        {shown === "edited" && (
          <Button testID="entry-remove-edit" mode="outlined" onPress={removeEdit}>
            {t("mobile.entry.remove")}
          </Button>
        )}
        <View style={{ flex: 1 }} />
        <Button textColor={theme.colors.error} onPress={remove}>
          {t("common.delete")}
        </Button>
      </View>
      {/* The built-in polish had closed: the same, and its own words stay among the facts. */}
      {(unconfigured || failure === "closed") && (
        <View style={{ gap: 8 }} testID="entry-unpolished">
          <Hint>
            {unconfigured ? t("mobile.entry.unpolished") : t("history.refineNote.closed")}
          </Hint>
          <ConfigureAi testID="entry-configure-ai" />
        </View>
      )}
      {tooLarge && <Hint>{t("mobile.entry.tooLarge")}</Hint>}
      {scope?.kind === "note" && (
        <Hint testID="entry-fix-note">{t(`history.fix.notHere.${scope.note}`)}</Hint>
      )}
      {isLongEntry(entry) && (
        <LongTools entry={entry} process={process} version={savedEdit ? version : undefined} />
      )}
      <Section>
        <Rows>
          {sent && (
            <FactRow
              label={t("history.detail.origin")}
              value={t("history.origin.sent", { device: entry.origin?.device ?? "" })}
            />
          )}
          <FactRow
            label={t("history.detail.duration")}
            value={formatDuration(entry.duration_ms, locale)}
          />
          <FactRow label={t("history.detail.chars")} value={String(textChars(entry.text))} mono />
          {!sent && <FactRow label={t("history.detail.asrModel")} value={entry.asr_model} mono />}
          {!sent && (
            <FactRow
              label={t("history.llm.polish.model")}
              value={
                entry.refine_model === undefined
                  ? refineModelText(entry, locale)
                  : entry.refine_model
              }
              mono={entry.refine_model !== undefined}
            />
          )}
          {!sent && !entry.refined && !unconfigured && entry.refine_error !== undefined && (
            // docs/dictation.md §3.12: why the polish failed, with what the service said.
            <FactRow
              label={t("history.refineNote.reasonLabel")}
              value={
                entry.refine_failure === "truncated"
                  ? t("history.refineNote.truncated")
                  : serviceReasonText(entry.refine_error, locale)
              }
              mono={entry.refine_failure !== "truncated"}
            />
          )}
          {!sent && entry.preset !== undefined && (
            <FactRow
              label={t("history.detail.preset")}
              value={presetRefLabel(entry.preset, locale)}
            />
          )}
          {/* docs/dictation.md §21.7: the polish wrote the take in this language. */}
          {!sent && entry.output_language !== undefined && (
            <FactRow
              label={t("history.detail.outputLanguage")}
              value={outputLanguageName(entry.output_language, t)}
            />
          )}
          {!sent && entry.scene !== undefined && (
            <FactRow label={t("history.context.scene")} value={sceneLabel(entry.scene, locale)} />
          )}
          {!sent && (
            <FactRow
              label={t("mobile.entry.time")}
              value={t("history.timing.total", {
                n: formatCount(entry.asr_ms + (entry.refine_ms ?? 0)),
              })}
            />
          )}
        </Rows>
      </Section>
      {sent && <Hint>{t("mobile.entry.sentNote")}</Hint>}
    </Page>
  );
}
