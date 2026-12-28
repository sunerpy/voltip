import { Card, Icon, cx, useI18n } from "@voltip/ui";
import { type ReactNode, useEffect, useId, useRef } from "react";
import { PAGE_MARGINS } from "../shell/page-margins";

export const GUIDE_STEPS = ["permissions", "hotkey", "engine", "trial"] as const;
export type GuideStep = (typeof GUIDE_STEPS)[number];

type StepState = "done" | "current" | "next";

const MARK: Readonly<Record<StepState, string>> = {
  done: "bg-accent-soft text-accent-text",
  current: "border-2 border-accent-text text-accent-text",
  next: "border border-border-strong text-fg-subtle",
};

/** Where the guide is: the four steps in a row, a check on those behind it. */
function Steps({ current }: { current: number }) {
  const { t } = useI18n();
  return (
    <ol
      className="flex w-full max-w-[46rem] items-center gap-3"
      aria-label={t("onboarding.stepsLabel")}>
      {GUIDE_STEPS.map((key, i) => {
        const n = i + 1;
        const state: StepState = n < current ? "done" : n === current ? "current" : "next";
        return (
          <li
            key={key}
            data-state={state}
            aria-current={state === "current" ? "step" : undefined}
            className={cx("flex items-center gap-3", i > 0 && "min-w-0 flex-auto")}>
            {i > 0 && (
              <span
                aria-hidden
                className={cx(
                  "h-0.5 min-w-3 flex-1 rounded-pill",
                  state === "next" ? "bg-border" : "bg-accent-text/45",
                )}
              />
            )}
            <span className="flex shrink-0 items-center gap-2">
              <span
                className={cx(
                  "flex size-[1.9em] shrink-0 items-center justify-center rounded-full text-aux font-semibold tabular-nums",
                  MARK[state],
                )}>
                {state === "done" ? <Icon name="check" size={14} strokeWidth={2.6} /> : n}
              </span>
              <span
                className={cx(
                  "text-body whitespace-nowrap",
                  state === "current" ? "font-semibold text-fg" : "text-fg-muted",
                )}>
                {t(`onboarding.steps.${key}`)}
              </span>
            </span>
          </li>
        );
      })}
    </ol>
  );
}

export interface OnboardingFrameProps {
  /** 1 to 4. */
  step: number;
  lede: string;
  /** What the step is about, drawn: beside what there is to do, or above it in a narrow window. */
  stage: ReactNode;
  footer: ReactNode;
  /** What there is to do; it scrolls inside the card, so the buttons under it stay on screen. */
  children: ReactNode;
}

/** One card in the middle of the window: the steps over it, on the left what the step is about with
 *  its picture, on the right what there is to do, and the buttons at its foot. It is as high at every
 *  step, so nothing jumps. A new step's title takes the focus: a screen reader says it with the
 *  step's number, and Tab goes on from there. */
export function OnboardingFrame({ step, lede, stage, footer, children }: OnboardingFrameProps) {
  const { t } = useI18n();
  const title = useRef<HTMLHeadingElement>(null);
  const position = useId();
  useEffect(() => {
    title.current?.focus({ preventScroll: true });
    // The title is another one with every step.
    // oxlint-disable-next-line react/exhaustive-effect-dependencies
  }, [step]);
  return (
    <div className={cx("flex h-full min-h-0", PAGE_MARGINS)} data-testid="onboarding">
      <Card
        padding="none"
        className="m-auto [container:guide/size] flex h-full max-h-[max(50rem,64vh)] w-full max-w-[max(78rem,64vw)] flex-col">
        <div className="flex shrink-0 justify-center px-6 pt-5 pb-4 [@container_guide_(max-height:32rem)]:pt-3.5 [@container_guide_(max-height:32rem)]:pb-3">
          <Steps current={step} />
        </div>
        <div className="flex min-h-0 flex-1 gap-2 pb-5 pl-5 [@container_guide_(max-height:32rem)]:pb-3.5">
          <section
            className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto rounded-inner border border-line bg-inner p-5 [scrollbar-width:thin] [@container_guide_(max-height:32rem)]:p-3.5"
            data-testid="onboarding-stage">
            <h2
              ref={title}
              tabIndex={-1}
              aria-describedby={position}
              className="text-[calc(24px*var(--type-scale))] leading-tight font-bold text-fg outline-none [@container_guide_(max-height:32rem)]:text-section">
              {t(`onboarding.title.${GUIDE_STEPS[step - 1] ?? "permissions"}`)}
            </h2>
            <p id={position} className="sr-only">
              {t("onboarding.stepOf", { n: step, total: GUIDE_STEPS.length })}
            </p>
            <p className="mt-1.5 text-body leading-normal text-fg-muted [@container_guide_(max-height:32rem)]:mt-0.5 [@container_guide_(max-height:32rem)]:text-aux">
              {lede}
            </p>
            <div className="mt-3 flex min-h-0 flex-1 flex-col [@container_guide_(max-height:32rem)]:mt-2">
              {stage}
            </div>
          </section>
          <div
            key={step}
            className="flex min-h-0 min-w-0 flex-[1.35] flex-col overflow-y-auto pr-3 pl-3 [scrollbar-gutter:stable]"
            data-testid="onboarding-work">
            <div className="my-auto flex flex-col gap-4 py-1">{children}</div>
          </div>
        </div>
        {footer}
      </Card>
    </div>
  );
}
