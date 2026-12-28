import { clearedSecret, onboardingGate, saveResultText } from "@voltip/shared";
import { Button, useBackend, useI18n, useUiState } from "@voltip/ui";
import { useEffect, useRef, useState } from "react";
import { inTextField, onControl, usePageShortcuts, withCommand } from "../app/page-shortcuts";
import { useRouter } from "../app/router";
import { useShell } from "../app/shell-context";
import { useDictation } from "../features/dictation/useDictation";
import { usePermissions } from "../features/permissions/usePermissions";
import {
  type EngineChoice,
  type EngineDraft,
  EngineStage,
  OnboardingEngineStep,
  engineDraftProblem,
  initialChoice,
  initialDraft,
  recognitionPick,
  saveEngineStep,
} from "./OnboardingEngine";
import { OnboardingFrame } from "./OnboardingFrame";
import { HotkeyStage, OnboardingHotkey, useHotkeyCheck } from "./OnboardingHotkey";
import { OnboardingPermissions } from "./OnboardingPermissions";
import { type PolishDraft, guideEngines, initialPolish, polishProblem } from "./OnboardingPolish";
import { OnboardingScene } from "./OnboardingScene";
import { OnboardingTrial, TrialStage, useTrialResult } from "./OnboardingTrial";
import { useShortcuts } from "./settings/Hotkey";

export interface OnboardingProps {
  step: number;
}

/** The setup guide: it opens by itself at a new install's first start (`useSetupGuide`), and from
 *  设置 › 通用与外观, the command menu and the home page's permission notice. Four steps in one frame
 *  (`OnboardingFrame`), each a picture and what there is to do. Step 1 polls `permissions_status`
 *  every second (docs/dictation.md §15.1) and blocks "continue" on a denied required permission;
 *  step 2 shows the key the core has, tests it and changes it with the settings' own commands; step
 *  3 writes the recognition provider and, set up as a part of its own, the AI polish, each key
 *  before the settings that use it (docs/dictation.md §3.19), and goes on once they are written;
 *  step 4 runs a real dictation through the core and shows the result and the injection preflight
 *  (§15.3). */
export function Onboarding({ step }: OnboardingProps) {
  const { navigate } = useRouter();
  const shell = useShell();
  const { backend } = useBackend();
  const { t } = useI18n();
  const state = useUiState();
  const dictation = useDictation();
  const current = Math.min(4, Math.max(1, step));
  const { settings } = state;
  const engines = guideEngines(state);

  const permissions = usePermissions(backend, current === 1);
  const gate = permissions.report === undefined ? [] : onboardingGate(permissions.report);
  const permissionHint =
    gate.length === 0
      ? undefined
      : gate.includes("microphone")
        ? t("onboarding.permission.micDenied")
        : t("onboarding.permission.axMissing");

  const { dictation: recorder } = useShortcuts();
  const hotkeyCheck = useHotkeyCheck(current === 2, recorder, dictation);

  // Step 3 follows the saved settings until the user edits it: the guide may mount before
  // `core_state` has arrived.
  const [choiceEdit, setChoice] = useState<EngineChoice | undefined>(undefined);
  const choice = choiceEdit ?? initialChoice(engines);
  const [draftEdit, setEngineDraft] = useState<EngineDraft | undefined>(undefined);
  const engineDraft = draftEdit ?? initialDraft(settings.engines, engines);
  const [polishEdit, setPolish] = useState<PolishDraft | undefined>(undefined);
  const polish = polishEdit ?? initialPolish(settings.engines, engines);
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
  const engineProblem =
    engineDraftProblem(choice, engineDraft, engines, t) ??
    polishProblem(polish, recognitionPick(choice, engineDraft), engines, settings.engines, t);

  const trial = useTrialResult(dictation.phase);

  const go = (next: number) => {
    navigate({ name: "onboarding", step: next });
  };
  // Nothing is left for later once the last step has written something.
  const done = current === 4 && trial !== undefined;
  const finish = () => {
    shell.toast({ message: t("onboarding.finished"), duration: 3000 });
    navigate({ name: "home" });
  };
  const later = () => {
    // Longer than a word of confirmation: it says where the guide is from now on.
    shell.toast({ message: t("onboarding.later"), duration: 5000 });
    navigate({ name: "home" });
  };

  const saveEngine = async () => {
    setSaving(true);
    setSaveProblem(undefined);
    const outcome = await saveEngineStep(backend, {
      choice,
      draft: engineDraft,
      polish,
      engines,
      settings: settings.engines,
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

  // The page's keys: Enter is the step's primary button (when it is enabled), Shift Enter goes
  // back, Esc is 稍后设置 (once done, the end of the guide), or gives up the take that runs. Fields and
  // focused buttons keep their own Enter / Esc.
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
      if (current === 4 && (dictation.listening || dictation.processing)) dictation.cancel();
      else if (done) finish();
      else later();
      return true;
    }
    return false;
  });

  const stage =
    current === 1 ? (
      <OnboardingScene />
    ) : current === 2 ? (
      <HotkeyStage check={hotkeyCheck} />
    ) : current === 3 ? (
      <EngineStage choice={choice} draft={engineDraft} polish={polish} />
    ) : (
      <TrialStage dictation={dictation} result={trial} />
    );
  const lede =
    current === 1
      ? t("onboarding.lede.permissions")
      : current === 2
        ? t("onboarding.lede.hotkey")
        : current === 3
          ? t("onboarding.lede.engine")
          : t(`onboarding.lede.trial.${settings.activation}`);
  const footer = (
    <div className="shrink-0 border-t border-line px-6 py-4 [@container_guide_(max-height:32rem)]:py-2.5">
      {current === 3 && saveProblem !== undefined && (
        <p
          role="alert"
          data-testid="onboarding-save-problem"
          className="mb-3 text-aux leading-normal break-words text-danger">
          {saveProblem}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3" data-testid="onboarding-footer">
        {!done && (
          <Button variant="text" onClick={later}>
            {t("onboarding.footer.later")}
          </Button>
        )}
        {/* The buttons and what is missing before the next step read in full: in a narrow window they
            take a line of their own. */}
        <div className="ml-auto flex max-w-full flex-wrap items-center justify-end gap-3">
          {current === 1 && permissionHint !== undefined && (
            <span
              className="max-w-[34rem] min-w-0 text-aux leading-normal text-fg-muted"
              data-testid="permission-hint">
              {permissionHint}
            </span>
          )}
          {current === 3 && engineProblem !== undefined && (
            <span
              className="max-w-[26rem] min-w-0 text-aux leading-normal text-fg-muted"
              data-testid="onboarding-engine-problem">
              {engineProblem}
            </span>
          )}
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
              title={current === 1 ? permissionHint : undefined}
              onClick={() => {
                go(current + 1);
              }}>
              {t("onboarding.footer.continue")}
            </Button>
          ) : (
            <Button variant="primary" onClick={finish}>
              {t(trial === undefined ? "onboarding.footer.finish" : "onboarding.footer.home")}
            </Button>
          )}
        </div>
      </div>
    </div>
  );

  return (
    <OnboardingFrame step={current} lede={lede} stage={stage} footer={footer}>
      {current === 1 && (
        <OnboardingPermissions permissions={permissions} platform={state.identity?.platform} />
      )}
      {current === 2 && <OnboardingHotkey recorder={recorder} />}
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
      {current === 4 && <OnboardingTrial result={trial} />}
    </OnboardingFrame>
  );
}
