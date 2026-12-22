import {
  ACTIVATIONS,
  activationLabel,
  type InjectPreflight,
  PERMISSIONS,
  PERMISSION_POLL_MAX_ERRORS,
  type Permission,
  type PermissionState,
  clearedSecret,
  dictationPhaseLabel,
  loneTalkKey,
  nothingToGrant,
  onboardingGate,
  otherTalkKeys,
  platformLabel,
  saveResultText,
  soloKeyLabel,
  takeKeys,
  viaLabel,
} from "@voltip/shared";
import {
  Badge,
  Banner,
  Button,
  Card,
  Icon,
  IconButton,
  Keycaps,
  Lamp,
  LampText,
  LedMeter,
  Table,
  type TableColumn,
  Textarea,
  useBackend,
  useI18n,
  useUiState,
} from "@voltip/ui";
import { useEffect, useRef, useState } from "react";
import { inTextField, onControl, usePageShortcuts, withCommand } from "../app/page-shortcuts";
import { useRouter } from "../app/router";
import { copyWithToast, useShell } from "../app/shell-context";
import { levelFraction, useAudioMeter } from "../features/audio/useAudioMeter";
import { useChosenMicrophone } from "../features/audio/useMicrophoneTest";
import { useDictation, useTickingNow } from "../features/dictation/useDictation";
import { usePermissions } from "../features/permissions/usePermissions";
import { shortModel } from "../shell/page-meta";
import {
  type EngineChoice,
  type EngineDraft,
  OnboardingEngineStep,
  engineDraftProblem,
  initialChoice,
  initialDraft,
  recognitionPick,
  saveEngineStep,
} from "./OnboardingEngine";
import { type PolishDraft, initialPolish, polishProblem } from "./OnboardingPolish";
import { PAGE_MARGINS } from "../shell/page-margins";

/** The bundle identifier of `src-tauri/tauri.conf.json` (a test keeps them equal). */
export const MACOS_BUNDLE_ID = "dev.voltip.desktop";
/** Forget this app's Accessibility grant so macOS asks again (the remedy for a grant that does not
 *  stick after an upgrade from an ad-hoc signed build, or a re-install). */
export const MACOS_TCC_RESET = `tccutil reset Accessibility ${MACOS_BUNDLE_ID}`;
/** The same for the microphone grant (plan 1.7: the last ad-hoc → fixed-certificate update). */
export const MACOS_TCC_RESET_MICROPHONE = `tccutil reset Microphone ${MACOS_BUNDLE_ID}`;
const STEPS = ["permissions", "hotkey", "engine", "trial"] as const;
const TRIAL_METER_SEGMENTS = 24;

export interface OnboardingProps {
  step: number;
}

/** One row of the permission table: the permission and what the OS currently says. */
interface PermissionRow {
  id: Permission;
  state: PermissionState | undefined;
}

/** What the test of step 2 has seen of the key: a chord passes with its press and its release, the
 *  lone key, which starts and ends a take with a press, with two presses. */
interface KeyTest {
  seen: 0 | 1 | 2;
  down: boolean;
  skipped: boolean;
}
const UNTESTED: KeyTest = { seen: 0, down: false, skipped: false };

function tested(test: KeyTest, down: boolean, lone: boolean): KeyTest {
  if (test.skipped || test.seen === 2 || down === test.down) return test;
  const counts = lone ? !down : true;
  return { ...test, down, seen: counts ? (test.seen === 0 ? 1 : 2) : test.seen };
}

function edgesOf({ seen, down, skipped }: KeyTest): "waiting" | "pressed" | "passed" | "skipped" {
  if (skipped) return "skipped";
  if (seen === 2) return "passed";
  return down || seen === 1 ? "pressed" : "waiting";
}

function permissionTone(state: PermissionState): "ok" | "danger" | "neutral" {
  if (state === "granted") return "ok";
  if (state === "denied") return "danger";
  return "neutral";
}

/** The setup guide (设置 › 通用与外观; it no longer opens by itself on the first launch): a 560-wide wizard card with a shared stepper and footer. Step 1
 *  polls `permissions_status` every second (docs/dictation.md §15.1) and blocks "continue" on a
 *  denied required permission; step 2 reads the core's hotkey and the shell's registration; step 3
 *  writes the recognition provider and, set up as a part of its own, the AI polish, each key before
 *  the settings that use it (docs/dictation.md §3.19), and goes on once they are written; step 4
 *  runs a real dictation through the core, shows the result and the injection preflight (§15.3). */
export function Onboarding({ step }: OnboardingProps) {
  const { navigate } = useRouter();
  const shell = useShell();
  const { backend } = useBackend();
  const { t, locale } = useI18n();
  const state = useUiState();
  const dictation = useDictation();
  const current = Math.min(4, Math.max(1, step));
  const { hotkey, activation } = state.settings;
  const hotkeyStatus = state.hotkey;
  const platform = state.identity?.platform;
  const engines = state.engines;
  const permissions = usePermissions(backend, current === 1);
  const permissionReport = permissions.report;
  const gate = permissionReport ? onboardingGate(permissionReport) : [];
  const [preflight, setPreflight] = useState<InjectPreflight | undefined>(undefined);

  // The key step 2 names and tests: the lone key where it works, else the chord.
  const keys = takeKeys(state, t);
  const otherKeys = otherTalkKeys(state, t);
  const lone = loneTalkKey(state, t) !== undefined;
  const talkText = keys.talk?.join("+") ?? hotkey;
  const [test, setTest] = useState<KeyTest>(UNTESTED);
  const edges = edgesOf(test);
  // Step 3 follows the saved settings until the user edits it: the guide may mount before
  // `core_state` has arrived.
  const [choiceEdit, setChoice] = useState<EngineChoice | undefined>(undefined);
  const choice = choiceEdit ?? initialChoice(engines);
  const [draftEdit, setEngineDraft] = useState<EngineDraft | undefined>(undefined);
  const engineDraft = draftEdit ?? initialDraft(state.settings.engines, engines);
  const [polishEdit, setPolish] = useState<PolishDraft | undefined>(undefined);
  const polish = polishEdit ?? initialPolish(state.settings.engines, engines);
  const [saving, setSaving] = useState(false);
  const [saveProblem, setSaveProblem] = useState<string | undefined>(undefined);
  // Where the guide is once a save has answered: it may have been left meanwhile.
  const shownStep = useRef<number | undefined>(current);
  useEffect(() => {
    shownStep.current = current;
    return () => {
      shownStep.current = undefined;
    };
  }, [current]);
  // The trial step: the meter only runs while the recorder is open; the last finished result stays
  // in the box after the core's phase has returned to idle.
  const trialMeter = useAudioMeter(current === 4 && dictation.listening, useChosenMicrophone());
  const now = useTickingNow(current === 4 && dictation.listening);
  const trialPhase = dictation.phase;
  const latestDone =
    trialPhase.phase === "done"
      ? {
          text: trialPhase.text,
          via: viaLabel(trialPhase.via, locale),
          refined: trialPhase.refined,
        }
      : undefined;
  // Remember the last finished result across the core's return to idle (derived state adjusted
  // during render, keyed on the phase object the core sent).
  const [trial, setTrial] = useState<{ phase: unknown; result: typeof latestDone }>({
    phase: undefined,
    result: undefined,
  });
  if (latestDone && trial.phase !== trialPhase) setTrial({ phase: trialPhase, result: latestDone });
  const trialResult = latestDone ?? trial.result;

  const go = (next: number) => {
    navigate({ name: "onboarding", step: next });
  };
  const finish = () => {
    shell.toast({ message: t("onboarding.finished"), duration: 3000 });
    navigate({ name: "home" });
  };

  // The trial step asks once whether an injection would land (Windows integrity levels / secure
  // desktop); other hosts answer unchecked and the line stays hidden.
  useEffect(() => {
    if (current !== 4) return;
    let disposed = false;
    backend.injectPreflight().then(
      (p) => {
        if (!disposed) setPreflight(p);
      },
      () => {
        if (!disposed) setPreflight(undefined);
      },
    );
    return () => {
      disposed = true;
    };
  }, [current, backend]);

  // The system hotkey reports both edges through the shell (`hotkey.pressed`); in a browser
  // preview nothing is registered, so the same chord typed into this window counts too.
  // The press starts a recording as anywhere else. This step tests the key alone, so a release
  // that does not end the recording (toggle, a short press of hold_or_toggle) cancels it.
  const running = useRef(false);
  useEffect(() => {
    running.current = dictation.listening && activation !== "hold";
  }, [dictation.listening, activation]);
  const { cancel } = dictation;
  useEffect(() => {
    if (current !== 2) return;
    let down = false;
    return backend.on((event) => {
      if (event.type !== "hotkey") return;
      const solo = event.solo_pressed === true;
      setTest((prev) => tested(prev, lone ? solo : event.pressed, lone));
      if (event.pressed || solo) {
        down = true;
        return;
      }
      if (down && running.current) cancel();
      down = false;
    });
  }, [current, backend, cancel, lone]);
  useEffect(() => {
    if (current !== 2 || lone || edges === "passed" || edges === "skipped") return;
    const wanted = hotkey.split("+");
    const key = wanted[wanted.length - 1] ?? "";
    const isKey = (e: KeyboardEvent) =>
      key === "Space"
        ? e.key === " " || e.code === "Space"
        : e.key.toUpperCase() === key.toUpperCase();
    const isCombo = (e: KeyboardEvent) =>
      isKey(e) &&
      wanted.includes("Ctrl") === e.ctrlKey &&
      wanted.includes("Alt") === e.altKey &&
      wanted.includes("Shift") === e.shiftKey &&
      wanted.includes("Meta") === e.metaKey;
    const onDown = (e: KeyboardEvent) => {
      if (isCombo(e)) {
        e.preventDefault();
        setTest((prev) => tested(prev, true, false));
      }
    };
    const onUp = (e: KeyboardEvent) => {
      if (isKey(e)) setTest((prev) => tested(prev, false, false));
    };
    window.addEventListener("keydown", onDown);
    window.addEventListener("keyup", onUp);
    return () => {
      window.removeEventListener("keydown", onDown);
      window.removeEventListener("keyup", onUp);
    };
  }, [current, edges, hotkey, lone]);

  const engineProblem =
    engineDraftProblem(choice, engineDraft, engines, t) ??
    polishProblem(polish, recognitionPick(choice, engineDraft), engines, state.settings.engines, t);
  const saveEngine = async () => {
    setSaving(true);
    setSaveProblem(undefined);
    const outcome = await saveEngineStep(backend, {
      choice,
      draft: engineDraft,
      polish,
      engines,
      settings: state.settings.engines,
    });
    setSaving(false);
    // What was typed stays for another try; a key that is stored leaves the form.
    const stored = (part: "asr" | "llm") =>
      outcome.ok || (outcome.part === part ? outcome.result.saved.includes("key") : part === "asr");
    if (stored("asr")) setEngineDraft({ ...engineDraft, ...clearedSecret(engineDraft) });
    if (stored("llm")) setPolish({ ...polish, service: clearedSecret(polish.service) });
    if (!outcome.ok) {
      const { part, provider, result } = outcome;
      const problem = saveResultText(result, { provider, mode: "use" }, t);
      // Without an answer in time the part may be saved after all: the sentence stands alone.
      const text =
        result.unknown === true ? problem : t(`onboarding.engine.failed.${part}`, { problem });
      if (shownStep.current === 3) setSaveProblem(text);
      else shell.toast({ message: text, tone: "danger" });
      return;
    }
    if (shownStep.current === 3) go(4);
  };
  const loneSetting = state.settings.solo_key;
  const loneProblem =
    loneSetting === null
      ? undefined
      : (hotkeyStatus.solo_error ??
        (hotkeyStatus.solo_loss === undefined
          ? undefined
          : t(`settings.hotkey.solo.loss.${hotkeyStatus.solo_loss}`, {
              key: soloKeyLabel(loneSetting, platform, t),
            })));
  const keyInForce = lone
    ? hotkeyStatus.solo_registered === loneSetting
    : hotkeyStatus.registered === hotkey;
  const keyStatus =
    (lone ? undefined : hotkeyStatus.error) ??
    t(keyInForce ? "onboarding.hotkey.registered" : "onboarding.hotkey.pending");
  const trialLabel = dictationPhaseLabel(trialPhase, now, locale);
  const platformText = platform ? platformLabel(platform, locale) : t("onboarding.platformUnknown");

  // Only what this system asks for: a permission it does not have is no row, before its report too.
  const permissionRows: PermissionRow[] = PERMISSIONS.filter((id) =>
    permissionReport === undefined
      ? id !== "accessibility" || platform === "macos"
      : permissionReport[id] !== "not_applicable",
  ).map((id) => ({ id, state: permissionReport?.[id] }));
  const toGrant = permissionRows.some((r) => r.state === "denied" || r.state === "not_determined");
  const permissionColumns: TableColumn<PermissionRow>[] = [
    {
      id: "perm",
      header: t("onboarding.permission.column.permission"),
      cell: (r) => ({
        type: "two",
        primary: t(`onboarding.permission.row.${r.id}.name`),
        secondary: t(`onboarding.permission.row.${r.id}.purpose`),
        wrapSecondary: true,
      }),
    },
    {
      id: "status",
      header: t("onboarding.permission.column.status"),
      fit: true,
      cell: (r) => {
        if (r.state === undefined)
          return (
            <span className="text-aux text-fg-subtle">
              {t("onboarding.permission.status.reading")}
            </span>
          );
        // A permission this system does not have is no row (`permissionRows`).
        if (r.state === "not_applicable") return null;
        const text = t(`onboarding.permission.status.${r.state}`);
        return (
          <span data-testid={`permission-${r.id}`} data-state={r.state}>
            <Badge tone={permissionTone(r.state)}>{text}</Badge>
          </span>
        );
      },
    },
    {
      id: "action",
      header: t("onboarding.permission.column.action"),
      width: 136,
      align: "right",
      cell: (r) =>
        r.state === "denied" || r.state === "not_determined" ? (
          <Button
            size="sm"
            variant={gate.includes(r.id) ? "primary" : "outline"}
            onClick={() => {
              void permissions.request(r.id);
            }}>
            {t("onboarding.permission.request")}
          </Button>
        ) : (
          <span className="text-fg-subtle">—</span>
        ),
    },
  ];
  if (!toGrant) permissionColumns.pop();
  const permissionHint =
    gate.length === 0
      ? undefined
      : gate.includes("microphone")
        ? t("onboarding.permission.micDenied")
        : t("onboarding.permission.axMissing");
  // The page's keys: Enter is the step's primary button (when it is enabled), Shift Enter goes
  // back, Esc is 稍后. Fields and focused buttons keep their own Enter / Esc.
  const primary = (): (() => void) | undefined => {
    if (current === 1) return gate.length > 0 ? undefined : () => go(2);
    if (current === 2) return () => go(3);
    if (current === 3)
      return engineProblem === undefined && !saving ? () => void saveEngine() : undefined;
    return finish;
  };
  usePageShortcuts((e) => {
    if (inTextField(e.target) || withCommand(e) || e.altKey) return false;
    if (e.key === "Enter" && e.shiftKey) {
      if (current <= 1) return false;
      go(current - 1);
      return true;
    }
    if (e.key === "Enter") {
      const action = onControl(e.target) ? undefined : primary();
      action?.();
      return action !== undefined;
    }
    if (e.key === "Escape" && !e.shiftKey) {
      finish();
      return true;
    }
    return false;
  });
  const preflightText =
    preflight?.checked && current === 4
      ? t(`onboarding.trial.preflight.${preflight.decision}`, {
          process: preflight.target_process ?? t("onboarding.trial.preflight.unknownProcess"),
        })
      : undefined;

  return (
    <div className={`flex justify-center ${PAGE_MARGINS}`} data-testid="onboarding">
      {/* 640 px (designed at 560): room for the English header and table on one line each. */}
      <Card padding="none" className="flex w-full max-w-[640px] flex-col">
        <div className="p-6 pb-0">
          <ol className="flex gap-4" aria-label={t("onboarding.stepsLabel")}>
            {STEPS.map((key, i) => {
              const n = i + 1;
              const done = n < current;
              const active = n === current;
              return (
                <li
                  key={key}
                  className="flex flex-1 flex-col gap-2"
                  aria-current={active ? "step" : undefined}>
                  <span
                    className={`h-0.5 w-full ${done ? "bg-accent" : active ? "bg-primary" : "bg-border"}`}
                  />
                  <span className="flex items-center gap-2 text-body">
                    {done ? (
                      <span className="flex h-3.5 w-3.5 items-center justify-center rounded-full bg-accent text-accent-fg">
                        <Icon name="check" size={9} strokeWidth={3} />
                      </span>
                    ) : (
                      <span className="tabular-nums text-caption text-fg-subtle">0{n}</span>
                    )}
                    <span className={active ? "text-fg" : "text-fg-muted"}>
                      {t(`onboarding.steps.${key}`)}
                    </span>
                  </span>
                </li>
              );
            })}
          </ol>

          <div className="mt-5 flex items-start justify-between gap-4">
            <div className="min-w-0">
              <h2 className="text-[calc(20px*var(--type-scale))] font-semibold text-fg">
                {current === 1 && t("onboarding.title.permissions")}
                {current === 2 && t("onboarding.title.hotkey")}
                {current === 3 && t("onboarding.title.engine")}
                {current === 4 && t("onboarding.title.trial")}
              </h2>
              <p className="mt-1 text-body text-fg-muted">
                {current === 1 && t("onboarding.lede.permissions")}
                {current === 2 && t("onboarding.lede.hotkey")}
                {current === 3 && t("onboarding.lede.engine")}
                {current === 4 && t(`onboarding.lede.trial.${activation}`)}
              </p>
            </div>
            {current === 1 && (
              <span className="flex shrink-0 items-center gap-2">
                <span
                  className="tabular-nums text-caption whitespace-nowrap text-fg-subtle"
                  data-testid="permission-poll"
                  data-stopped={permissions.stopped}>
                  {permissions.stopped
                    ? t("onboarding.permission.pollStopped", { n: PERMISSION_POLL_MAX_ERRORS })
                    : t("onboarding.permission.polling")}
                </span>
                <Button variant="text" size="sm" onClick={permissions.recheck}>
                  {t("onboarding.permission.recheck")}
                </Button>
              </span>
            )}
          </div>

          <div className="mt-4 min-h-[300px]">
            {current === 1 && (
              <>
                {permissions.stopped && (
                  <Banner
                    tone="danger"
                    marker="bar"
                    className="mb-4"
                    title={
                      <span className="eyebrow text-danger">
                        {t("onboarding.permission.readErrorTitle")}
                      </span>
                    }
                    actions={
                      <Button size="sm" variant="ghost" onClick={permissions.recheck}>
                        {t("onboarding.permission.recheck")}
                      </Button>
                    }>
                    {t("onboarding.permission.readError", { message: permissions.error ?? "" })}
                  </Banner>
                )}
                {permissionReport && nothingToGrant(permissionReport) && (
                  <div data-testid="nothing-to-grant">
                    <Banner tone="ok" marker="lamp" className="mb-4">
                      {t("onboarding.permission.nothingToGrant", { platform: platformText })}
                    </Banner>
                  </div>
                )}
                {permissionRows.length > 0 && (
                  <Card padding="none" className="overflow-hidden">
                    <Table
                      label={t("onboarding.permission.table")}
                      columns={permissionColumns}
                      rows={permissionRows}
                      rowKey={(r) => r.id}
                    />
                  </Card>
                )}
                {/* The TCC reset is a macOS-only remedy for grants that do not stick (an unsigned or
                    re-installed build); never show it elsewhere. */}
                {platform === "macos" && (
                  <Banner
                    tone="warn"
                    marker="bar"
                    className="mt-4"
                    title={
                      <span className="eyebrow text-warning">
                        {t("onboarding.permission.unsignedTitle")}
                      </span>
                    }>
                    {t("onboarding.permission.unsignedBody")}
                    <span className="mt-1.5 flex flex-col gap-1" data-testid="tcc-reset-commands">
                      {(
                        [
                          [MACOS_TCC_RESET, t("onboarding.permission.copyAccessibilityCommand")],
                          [
                            MACOS_TCC_RESET_MICROPHONE,
                            t("onboarding.permission.copyMicrophoneCommand"),
                          ],
                        ] as const
                      ).map(([command, label]) => (
                        <span key={command} className="flex items-center gap-2">
                          <code className="mono">{command}</code>
                          <IconButton
                            icon="copy"
                            label={label}
                            onClick={() => {
                              void copyWithToast(
                                shell,
                                command,
                                t("onboarding.permission.copiedCommand"),
                              );
                            }}
                          />
                        </span>
                      ))}
                    </span>
                  </Banner>
                )}
              </>
            )}

            {current === 2 && (
              <div className="flex flex-col gap-4">
                <Card padding="sm" data-testid="onboarding-hotkey">
                  <div className="eyebrow">{t("onboarding.hotkey.inForce")}</div>
                  <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5">
                    <Keycaps keys={keys.talk ?? hotkey} />
                    <span className="text-aux text-fg-muted" data-testid="onboarding-hotkey-status">
                      {keyStatus}
                    </span>
                  </div>
                  {otherKeys !== undefined && (
                    <p
                      className="mt-2 flex flex-wrap items-center gap-1.5 text-aux text-fg-muted"
                      data-testid="onboarding-other-keys">
                      {t("onboarding.hotkey.otherKeys")}
                      <Keycaps keys={otherKeys} size="sm" />
                    </p>
                  )}
                  {!lone && loneProblem !== undefined && (
                    <p className="mt-2 text-aux text-danger" data-testid="onboarding-lone-problem">
                      {loneProblem}
                    </p>
                  )}
                </Card>
                <div>
                  <div className="eyebrow mb-2">{t("onboarding.hotkey.triggerModes")}</div>
                  <div className="flex flex-wrap gap-2" data-testid="onboarding-activations">
                    {ACTIVATIONS.map((mode) => (
                      <span
                        key={mode}
                        data-active={mode === activation || undefined}
                        className="inline-flex h-7 items-center gap-1.5 rounded-control bg-surface px-2.5 text-aux hairline">
                        <Lamp tone={mode === activation ? "ok" : "idle"} size={6} />
                        {activationLabel(mode, locale)}
                      </span>
                    ))}
                  </div>
                  <p className="mt-2 text-aux text-fg-muted">
                    {t("onboarding.hotkey.triggerNote")}
                  </p>
                </div>
                <Card padding="sm" data-testid="edge-monitor" data-edges={edges}>
                  <div className="eyebrow mb-2">{t("onboarding.hotkey.edgeTitle")}</div>
                  <div className="flex items-center justify-between">
                    <LampText
                      tone={edges === "passed" ? "ok" : edges === "pressed" ? "accent" : "idle"}
                      mono
                      pulse={edges === "pressed"}>
                      {edges === "waiting" && t("onboarding.hotkey.edge.idle")}
                      {edges === "pressed" &&
                        t(
                          test.down
                            ? "onboarding.hotkey.edge.pressed"
                            : "onboarding.hotkey.edge.again",
                        )}
                      {edges === "passed" && t("onboarding.hotkey.edgePassed")}
                      {edges === "skipped" && t("onboarding.hotkey.edge.skipped")}
                    </LampText>
                    {edges !== "skipped" && (
                      <span className="tabular-nums text-caption text-fg-subtle">
                        {t("onboarding.hotkey.edgesSeen", { n: test.seen })}
                      </span>
                    )}
                  </div>
                  <p className="mt-2 text-aux text-fg-muted">
                    {t(lone ? "onboarding.hotkey.edgeNoteLone" : "onboarding.hotkey.edgeNote", {
                      hotkey: talkText,
                    })}
                  </p>
                  <div className="mt-2 flex justify-end">
                    <Button
                      variant="text"
                      size="sm"
                      onClick={() => {
                        setTest({ ...UNTESTED, skipped: true });
                      }}>
                      {t("onboarding.hotkey.skip")}
                    </Button>
                  </div>
                </Card>
              </div>
            )}

            {current === 3 && (
              <OnboardingEngineStep
                choice={choice}
                onChoice={setChoice}
                draft={engineDraft}
                onDraft={setEngineDraft}
                polish={polish}
                onPolish={setPolish}
              />
            )}

            {current === 4 && (
              <div className="flex flex-col gap-3">
                <Textarea
                  label={t("onboarding.trial.label")}
                  rows={4}
                  readOnly
                  value={trialResult?.text ?? ""}
                  placeholder={t(`onboarding.trial.placeholder.${activation}`, {
                    hotkey: talkText,
                    sentence: t("onboarding.trial.sentence"),
                  })}
                />
                <Card
                  padding="sm"
                  className="flex items-center justify-between gap-4"
                  data-testid="trial-status"
                  data-phase={trialPhase.phase}>
                  <LedMeter
                    level={trialMeter.frame ? levelFraction(trialMeter.frame.rms_dbfs) : 0}
                    segments={TRIAL_METER_SEGMENTS}
                    size="sm"
                    disabled={!dictation.listening}
                  />
                  <LampText
                    tone={trialLabel.tone}
                    mono
                    pulse={dictation.listening || dictation.processing}>
                    {trialPhase.phase === "idle" ? t("onboarding.trial.idle") : trialLabel.text}
                  </LampText>
                </Card>
                {preflightText !== undefined && (
                  <span
                    className="tabular-nums text-caption text-fg-muted"
                    data-testid="trial-preflight"
                    data-decision={preflight?.decision}>
                    {preflightText}
                  </span>
                )}
                <span className="text-caption text-fg-subtle" data-testid="trial-note">
                  {trialResult
                    ? t("onboarding.trial.heard", {
                        refined: trialResult.refined
                          ? t("onboarding.trial.refined")
                          : t("onboarding.trial.notRefined"),
                        via: trialResult.via,
                      })
                    : t("onboarding.trial.pending", {
                        model: shortModel(engines.asr_model),
                        provider: t(`engines.provider.${engines.asr_provider}`),
                        refine:
                          engines.refine_enabled && engines.refine_ready
                            ? t("onboarding.trial.pendingRefine", {
                                model: shortModel(engines.refine_model),
                              })
                            : t("onboarding.trial.pendingNoRefine"),
                      })}
                </span>
                <span className="flex items-center gap-2">
                  {dictation.listening ? (
                    <Button variant="danger" icon="stop" onClick={dictation.stop}>
                      {t("onboarding.trial.stop")}
                    </Button>
                  ) : (
                    <Button
                      variant="outline"
                      icon="mic"
                      disabled={dictation.processing}
                      onClick={dictation.start}>
                      {dictation.processing
                        ? t("onboarding.trial.processing")
                        : trialResult
                          ? t("onboarding.trial.again")
                          : t("onboarding.trial.start")}
                    </Button>
                  )}
                  {dictation.listening && (
                    <Button variant="text" size="sm" onClick={dictation.cancel}>
                      {t("onboarding.trial.cancel")}
                    </Button>
                  )}
                </span>
              </div>
            )}
          </div>
        </div>

        {current === 3 && saveProblem !== undefined && (
          <p
            role="alert"
            data-testid="onboarding-save-problem"
            className="mt-4 px-6 text-aux leading-normal break-words text-danger">
            {saveProblem}
          </p>
        )}
        <div
          className="mt-6 flex flex-wrap items-center justify-end gap-x-4 gap-y-3 border-t border-border px-6 py-4"
          data-testid="onboarding-footer">
          {/* The buttons and what is missing before 保存并继续 read in full: in a narrow window they
              take a line of their own. */}
          <div className="ml-auto flex max-w-full flex-wrap items-center justify-end gap-3">
            {current === 1 && permissionHint !== undefined && (
              <span className="text-aux text-fg-muted" data-testid="permission-hint">
                {permissionHint}
              </span>
            )}
            {current === 3 && engineProblem !== undefined && (
              <span
                className="max-w-[220px] min-w-0 text-caption leading-normal text-fg-muted"
                data-testid="onboarding-engine-problem">
                {engineProblem}
              </span>
            )}
            <Button variant="text" onClick={finish}>
              {t("onboarding.footer.later")}
            </Button>
            {current > 1 && (
              <Button
                disabled={saving}
                onClick={() => {
                  go(current - 1);
                }}>
                {t("onboarding.footer.previous")}
              </Button>
            )}
            {current === 3 ? (
              <Button
                variant="primary"
                loading={saving}
                disabled={engineProblem !== undefined || saving}
                title={engineProblem}
                onClick={() => {
                  void saveEngine();
                }}>
                {saving ? t("engines.saving") : t("onboarding.footer.saveContinue")}
              </Button>
            ) : current < 4 ? (
              <Button
                variant="primary"
                disabled={current === 1 && gate.length > 0}
                title={current === 1 && gate.length > 0 ? permissionHint : undefined}
                onClick={() => {
                  go(current + 1);
                }}>
                {t("onboarding.footer.continue")}
              </Button>
            ) : (
              <Button variant="primary" onClick={finish}>
                {t("onboarding.footer.finish")}
              </Button>
            )}
          </div>
        </div>
      </Card>
    </div>
  );
}
