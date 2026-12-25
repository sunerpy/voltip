import {
  ACTIVATIONS,
  type UiState,
  activationDescription,
  activationLabel,
  aiServiceMissing,
  loneTalkKey,
  otherTalkKeys,
  soloKeyLabel,
  takeKeys,
} from "@voltip/shared";
import {
  Button,
  Card,
  FunctionIcon,
  Keycaps,
  LampText,
  Select,
  useBackend,
  useI18n,
  useUiState,
} from "@voltip/ui";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { DictationControls } from "../features/dictation/useDictation";
import { KeyCaps } from "../features/home/KeyCaps";
import { TAKE_MODES, type TakeMode } from "../features/home/take-modes";
import { OnboardingChoice } from "./OnboardingChoice";
import { type Shortcut, soloKeyNotes, useActivation } from "./settings/Hotkey";

/** What the test has seen of the key: a chord passes with its press and its release, the lone key,
 *  which starts and ends a take with a press, with two presses. */
interface KeyTest {
  /** The key it is about: another one is tested from the start. */
  key: string;
  seen: 0 | 1 | 2;
  down: boolean;
  skipped: boolean;
}

function untested(key: string): KeyTest {
  return { key, seen: 0, down: false, skipped: false };
}

function tested(last: KeyTest, key: string, down: boolean, lone: boolean): KeyTest {
  const test = last.key === key ? last : untested(key);
  if (test.skipped || test.seen === 2 || down === test.down) return test;
  const counts = lone ? !down : true;
  return {
    ...test,
    down,
    seen: counts ? (test.seen === 0 ? 1 : 2) : test.seen,
  };
}

type Edges = "waiting" | "pressed" | "passed" | "skipped";

function edgesOf({ seen, down, skipped }: KeyTest): Edges {
  if (skipped) return "skipped";
  if (seen === 2) return "passed";
  return down || seen === 1 ? "pressed" : "waiting";
}

/** The key as step 2 shows it, and its test. */
export interface HotkeyCheck {
  test: KeyTest;
  edges: Edges;
  /** The key is held down right now. */
  pressed: boolean;
  skip: () => void;
}

/** Follows the key while step 2 is on screen (`active`). The system hotkey reports both edges through
 *  the shell (`hotkey.pressed`); in a browser preview nothing is registered, so the same chord typed
 *  into this window counts too. The press starts a recording as anywhere else. This step tests the
 *  key alone, so a release that does not end the recording (toggle, a short press of hold_or_toggle)
 *  cancels it. */
export function useHotkeyCheck(
  active: boolean,
  recorder: Shortcut,
  dictation: DictationControls,
): HotkeyCheck {
  const { backend } = useBackend();
  const { t } = useI18n();
  const state = useUiState();
  const { hotkey, activation } = state.settings;
  const lone = loneTalkKey(state, t) !== undefined;
  const key = takeKeys(state, t).talk?.join("+") ?? hotkey;
  const [last, setTest] = useState<KeyTest>(() => untested(key));
  const [typed, setTyped] = useState(false);
  const test = last.key === key ? last : untested(key);
  const { recording } = recorder;

  const running = useRef(false);
  useEffect(() => {
    running.current = dictation.listening && activation !== "hold";
  }, [dictation.listening, activation]);
  const { cancel } = dictation;
  useEffect(() => {
    if (!active) return undefined;
    let down = false;
    return backend.on((event) => {
      if (event.type !== "hotkey") return;
      const solo = event.solo_pressed === true;
      setTest((prev) => tested(prev, key, lone ? solo : event.pressed, lone));
      if (event.pressed || solo) {
        down = true;
        return;
      }
      if (down && running.current) cancel();
      down = false;
    });
  }, [active, backend, cancel, lone, key]);
  useEffect(() => {
    // While another chord is recorded, what is typed is that chord.
    if (!active || lone || recording) return undefined;
    const wanted = hotkey.split("+");
    const main = wanted[wanted.length - 1] ?? "";
    const isKey = (e: KeyboardEvent) =>
      main === "Space"
        ? e.key === " " || e.code === "Space"
        : e.key.toUpperCase() === main.toUpperCase();
    const isCombo = (e: KeyboardEvent) =>
      isKey(e) &&
      wanted.includes("Ctrl") === e.ctrlKey &&
      wanted.includes("Alt") === e.altKey &&
      wanted.includes("Shift") === e.shiftKey &&
      wanted.includes("Meta") === e.metaKey;
    const onDown = (e: KeyboardEvent) => {
      if (!isCombo(e)) return;
      e.preventDefault();
      setTyped(true);
      setTest((prev) => tested(prev, key, true, false));
    };
    const onUp = (e: KeyboardEvent) => {
      if (!isKey(e)) return;
      setTyped(false);
      setTest((prev) => tested(prev, key, false, false));
    };
    window.addEventListener("keydown", onDown);
    window.addEventListener("keyup", onUp);
    return () => {
      window.removeEventListener("keydown", onDown);
      window.removeEventListener("keyup", onUp);
      setTyped(false);
    };
  }, [active, hotkey, lone, key, recording]);

  return {
    test,
    edges: edgesOf(test),
    pressed: lone ? state.hotkey.solo_pressed === true : state.hotkey.pressed || typed,
    skip: () => {
      setTest({ ...untested(key), skipped: true });
    },
  };
}

/** The size the key is drawn in: one key can be larger than three side by side. */
function keySize(caps: number): string {
  if (caps === 1) {
    return "text-[calc(40px*var(--type-scale))] [@container_guide_(max-height:38rem)]:text-[calc(30px*var(--type-scale))]";
  }
  return caps === 2
    ? "text-[calc(30px*var(--type-scale))] [@container_guide_(max-height:38rem)]:text-[calc(24px*var(--type-scale))]"
    : "text-[calc(23px*var(--type-scale))] [@container_guide_(max-height:32rem)]:text-body";
}

/** The key that starts a take, as large as the picture allows: it goes down with the real one. Under
 *  it whether the system listens for it, the other way to press it, and its test. */
export function HotkeyStage({ check }: { check: HotkeyCheck }) {
  const { t } = useI18n();
  const state = useUiState();
  const { settings, hotkey: status, identity } = state;
  const lone = loneTalkKey(state, t) !== undefined;
  const talk = takeKeys(state, t).talk ?? settings.hotkey.split("+");
  const otherKeys = otherTalkKeys(state, t);
  const inForce = lone
    ? status.solo_registered === settings.solo_key
    : status.registered === settings.hotkey;
  const keyStatus =
    (lone ? undefined : status.error) ??
    t(inForce ? "onboarding.hotkey.registered" : "onboarding.hotkey.pending");
  const loneProblem =
    settings.solo_key === null
      ? undefined
      : (status.solo_error ??
        (status.solo_loss === undefined
          ? undefined
          : t(`settings.hotkey.solo.loss.${status.solo_loss}`, {
              key: soloKeyLabel(settings.solo_key, identity?.platform, t),
            })));
  const { test, edges } = check;
  return (
    <>
      <div
        className="flex flex-1 flex-col items-center justify-center gap-3 py-3 text-center [@container_guide_(max-height:38rem)]:gap-1.5 [@container_guide_(max-height:38rem)]:py-1"
        data-testid="onboarding-hotkey">
        <span
          role="group"
          aria-label={t("onboarding.hotkey.inForce")}
          data-testid="onboarding-keys"
          className={`mb-1 flex justify-center ${keySize(talk.length)}`}>
          <KeyCaps
            caps={talk}
            size="lg"
            tone="accent"
            wrap
            pressed={check.pressed}
            className="justify-center"
          />
        </span>
        <span className="text-aux text-fg-muted" data-testid="onboarding-hotkey-status">
          {keyStatus}
        </span>
        {otherKeys !== undefined && (
          <p
            className="flex flex-wrap items-center justify-center gap-1.5 text-aux text-fg-muted"
            data-testid="onboarding-other-keys">
            {t("onboarding.hotkey.otherKeys")}
            <Keycaps keys={otherKeys} size="sm" />
          </p>
        )}
        {!lone && loneProblem !== undefined && (
          <p className="text-aux text-danger" data-testid="onboarding-lone-problem">
            {loneProblem}
          </p>
        )}
      </div>
      <Card padding="sm" level="inner" data-testid="edge-monitor" data-edges={edges}>
        <div className="flex items-center justify-between gap-3">
          <h3 className="eyebrow">{t("onboarding.hotkey.edgeTitle")}</h3>
          {edges !== "skipped" && (
            <span className="text-aux text-fg-subtle tabular-nums">
              {t("onboarding.hotkey.edgesSeen", { n: test.seen })}
            </span>
          )}
        </div>
        <p className="mt-1 text-aux leading-normal text-fg-muted">
          {t(lone ? "onboarding.hotkey.edgeNoteLone" : "onboarding.hotkey.edgeNote", {
            hotkey: talk.join("+"),
          })}
        </p>
        <div className="mt-1.5 flex min-h-control-sm flex-wrap items-center justify-between gap-x-3">
          <span role="status">
            <LampText
              tone={edges === "passed" ? "ok" : edges === "pressed" ? "accent" : "idle"}
              pulse={edges === "pressed"}>
              {edges === "waiting" && t("onboarding.hotkey.edge.idle")}
              {edges === "pressed" &&
                t(test.down ? "onboarding.hotkey.edge.pressed" : "onboarding.hotkey.edge.again")}
              {edges === "passed" && t("onboarding.hotkey.edgePassed")}
              {edges === "skipped" && t("onboarding.hotkey.edge.skipped")}
            </LampText>
          </span>
          {edges !== "skipped" && (
            <Button variant="text" size="sm" onClick={check.skip}>
              {t("onboarding.hotkey.skip")}
            </Button>
          )}
        </div>
      </Card>
    </>
  );
}

/** One line of a group: what it is on the left, how it is set on the right. */
function Row({ label, note, children }: { label: string; note?: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 border-b border-line px-3.5 py-2.5 last:border-b-0">
      <span className="text-body font-medium text-fg">{label}</span>
      {children}
      {note !== undefined && (
        <span className="w-full text-aux leading-normal text-fg-muted">{note}</span>
      )}
    </div>
  );
}

/** What each kind of take does, in the words of the home page. */
function useUses(state: UiState): Readonly<Record<TakeMode, string>> {
  const { t } = useI18n();
  const { engines, settings } = state;
  const polished = engines.refine_enabled && engines.refine_ready ? "polished" : "plain";
  const how = settings.engines.inject === "clipboard_only" ? "clipboard" : "paste";
  return {
    talk: t(`home.modes.talk.${polished}.${how}`),
    translate: t("home.modes.translate.note"),
    ask: t("home.modes.ask.note"),
  };
}

/** Step 2: the key and how it records, changed right here (the same settings as 设置 › 说话), and the
 *  three things a take can be for with the keys that start them. */
export function OnboardingHotkey({ recorder }: { recorder: Shortcut }) {
  const { backend } = useBackend();
  const { t, locale } = useI18n();
  const state = useUiState();
  const { settings, hotkey: status, identity } = state;
  const [{ activation }, setActivation] = useActivation();
  const uses = useUses(state);
  const keys = takeKeys(state, t);
  const offered = status.capabilities?.solo_keys ?? [];
  const solo = settings.solo_key;
  // A key the session cannot watch stays visible while it is the setting.
  const soloKeys = solo !== null && !offered.includes(solo) ? [...offered, solo] : offered;
  const notes = soloKeyNotes(
    solo,
    identity?.platform,
    status.capabilities?.everywhere ?? true,
    t,
  ).join(" ");
  return (
    <>
      <section className="flex flex-col gap-2">
        <h3 className="eyebrow">{t("onboarding.hotkey.keys")}</h3>
        <Card level="inner" padding="none">
          {soloKeys.length > 0 && (
            <Row
              label={t("settings.hotkey.solo.label")}
              note={notes.length > 0 ? notes : undefined}>
              <Select
                size="sm"
                aria-label={t("settings.hotkey.solo.select")}
                value={solo ?? "off"}
                onChange={(key) => {
                  void backend.invoke("settings_set_solo_key", {
                    key: key === "off" ? null : key,
                  });
                }}
                options={[
                  {
                    value: "off" as const,
                    label: t("settings.hotkey.solo.off"),
                  },
                  ...soloKeys.map((key) => ({
                    value: key,
                    label: soloKeyLabel(key, identity?.platform, t),
                  })),
                ]}
              />
            </Row>
          )}
          <Row label={t("settings.hotkey.shortcut")}>
            <span
              className="flex min-h-control-sm flex-wrap items-center justify-end gap-3"
              data-testid="onboarding-chord"
              data-recording={recorder.recording}>
              {!recorder.recording ? (
                <Keycaps keys={settings.hotkey} size="sm" />
              ) : recorder.preview !== undefined ? (
                <Keycaps keys={recorder.preview} size="sm" />
              ) : (
                <LampText tone="accent" pulse>
                  {t("settings.hotkey.recording")}
                </LampText>
              )}
              <Button
                size="sm"
                variant={recorder.recording ? "soft" : "outline"}
                onClick={recorder.recording ? recorder.cancel : recorder.start}>
                {t(
                  recorder.recording ? "settings.hotkey.cancelRecording" : "settings.hotkey.record",
                )}
              </Button>
            </span>
          </Row>
        </Card>
      </section>
      <section className="flex flex-col gap-2">
        <h3 className="eyebrow">{t("onboarding.hotkey.triggerModes")}</h3>
        <div
          role="radiogroup"
          aria-label={t("onboarding.hotkey.triggerModes")}
          className="grid grid-cols-3 gap-2">
          {ACTIVATIONS.map((mode) => (
            <OnboardingChoice
              key={mode}
              selected={mode === activation}
              onSelect={() => {
                if (mode !== activation) setActivation({ activation: mode });
              }}
              className="flex min-h-[3.4em] items-center justify-center px-3 py-2 text-center text-control font-medium text-balance text-fg">
              {activationLabel(mode, locale)}
            </OnboardingChoice>
          ))}
        </div>
        <p className="text-aux leading-normal text-fg-muted">
          {activationDescription(activation, locale)}
        </p>
      </section>
      <section className="flex flex-col gap-2" data-testid="onboarding-uses">
        <h3 className="eyebrow">{t("onboarding.hotkey.uses")}</h3>
        <Card level="inner" padding="none">
          <ul>
            {TAKE_MODES.map((mode) => {
              const caps = keys[mode];
              return (
                <li
                  key={mode}
                  data-mode={mode}
                  className="flex items-center gap-3 border-b border-line px-3.5 py-2.5 last:border-b-0">
                  <FunctionIcon kind={mode} size={34} />
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <div className="flex items-center gap-3">
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="text-body font-semibold text-fg">
                          {t(`home.modes.${mode}.name`)}
                        </span>
                        <span className="text-aux leading-normal text-fg-muted">{uses[mode]}</span>
                      </span>
                      {caps === undefined ? (
                        <span className="shrink-0 text-aux text-fg-subtle">
                          {t("home.modes.noKey")}
                        </span>
                      ) : (
                        <KeyCaps caps={caps} size="sm" tone={mode} />
                      )}
                    </div>
                    {mode === "translate" && keys.translateSelection !== undefined && (
                      <div
                        className="flex items-center gap-3"
                        data-testid="onboarding-use-selection">
                        <span className="min-w-0 flex-1 text-aux leading-normal text-fg-muted">
                          {t("onboarding.hotkey.useSelection")}
                        </span>
                        <KeyCaps caps={keys.translateSelection} size="sm" tone={mode} />
                      </div>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </Card>
        {aiServiceMissing(state.engines) && (
          <p className="text-aux leading-normal text-fg-muted">
            {t("onboarding.hotkey.usesNeedService")}
          </p>
        )}
      </section>
    </>
  );
}
