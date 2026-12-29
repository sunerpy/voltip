import {
  type HomeProbeFailure,
  type HomeProbeReport,
  type HomeProblem,
  type HomeSettings,
  type HomeStatus,
  type Locale,
  MAX_HOME_TOKEN_BYTES,
  type MessageKey,
  type TFunction,
  checkHomeSettings,
  checkHomeToken,
  errorText,
  formatDateTime,
  homeArgs,
  homeProblemMessage,
} from "@voltip/shared";
import {
  Button,
  Input,
  Keycaps,
  LampText,
  SettingsPane,
  SettingsRows,
  SettingsSection,
  StatusRow,
  useBackend,
  useI18n,
  useUiState,
} from "@voltip/ui";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "../../app/router";
import { useShell } from "../../app/shell-context";
import { useHomeProbe } from "../../features/home/useHomeProbe";

/** How long 立即同步 waits for the `home` event that ends the sync: longer than the core's own
 *  deadline for the whole sync (`HOME_NAMES_DEADLINE`, 30 s), which answers with a timeout. */
export const NAMES_WAIT_MS = 35_000;

/** What the form holds; the token is only ever typed, never shown. */
interface Draft {
  url: string;
  pipeline: string;
  token: string;
}

function draftOf(home: HomeSettings): Draft {
  return { url: home.url ?? "", pipeline: home.pipeline ?? "", token: "" };
}

/** Why 测试连接 did not reach Home Assistant, in the words the form uses for the same problem. */
const PROBE_REASON_KEYS = {
  unsupported: "settings.smartHome.probe.unsupported",
  url_missing: "settings.smartHome.probe.urlMissing",
  invalid_url: "settings.smartHome.problem.urlInvalid",
  plain_http: "settings.smartHome.problem.urlPlainHttp",
  invalid_pipeline: "settings.smartHome.problem.pipelineInvalid",
  token_missing: "settings.smartHome.probe.tokenMissing",
  invalid_token: "settings.smartHome.problem.tokenInvalid",
  unreachable: "dictation.homeFailure.unreachable",
  timeout: "dictation.homeFailure.timeout",
  tls: "dictation.homeFailure.tls",
  not_home_assistant: "dictation.homeFailure.not_home_assistant",
  auth: "dictation.homeFailure.auth",
  pipeline_not_found: "dictation.homeFailure.pipeline_not_found",
  protocol: "dictation.homeFailure.protocol",
} as const satisfies Record<HomeProbeFailure, MessageKey>;

/** What 测试连接 found, as the pane says it: connected (Home Assistant's version and the time),
 *  or why not, with what the client saw after the reason. */
export function homeProbeText(
  report: HomeProbeReport,
  t: TFunction,
): { tone: "ok" | "danger"; text: string } {
  if (report.result === "ok") {
    const ms = report.latency_ms ?? 0;
    return {
      tone: "ok",
      text:
        report.version === undefined
          ? t("settings.smartHome.testOkBare", { ms })
          : t("settings.smartHome.testOk", { version: report.version, ms }),
    };
  }
  const reason = t(PROBE_REASON_KEYS[report.reason ?? "protocol"]);
  return {
    tone: "danger",
    text: t("settings.smartHome.testFailed", {
      reason:
        report.detail === undefined
          ? reason
          : t("dictation.homeTake.withDetail", { reason, detail: report.detail }),
    }),
  };
}

/** Where the name sync stands (`UiState.home`): waiting for a Home Assistant to be set up, never
 *  run, or how many names the last sync that worked read and when; and why the last one failed. */
export function homeNamesText(
  home: HomeStatus,
  configured: boolean,
  t: TFunction,
  locale: Locale,
): { text: string; error?: string } {
  const error =
    home.error === undefined
      ? {}
      : {
          error: t("settings.smartHome.namesFailed", {
            reason: t(`dictation.homeFailure.${home.error}`),
          }),
        };
  if (!configured) return { text: t("settings.smartHome.namesNotSetUp") };
  if (home.synced_at_ms === undefined)
    return { text: t("settings.smartHome.namesNever"), ...error };
  return {
    text: t("settings.smartHome.namesCount", {
      n: home.names_count,
      time: formatDateTime(locale, home.synced_at_ms, { dateStyle: "medium", timeStyle: "short" }),
    }),
    ...error,
  };
}

/** Settings · 智能家居 (docs/dictation.md §36): the user's Home Assistant. Its address, the Assist
 *  pipeline and a long-lived access token, checked as the core checks them and saved on 保存
 *  (`settings_set_home`); 测试连接 with what the form holds (`home_probe`); the home key's chord,
 *  set on the 快捷键 page; the name sync and 立即同步 (`home_sync_names`); and the two notes of
 *  the decisions on the term pack and the pill (plan items 14a and 10a). The token goes to the
 *  keychain and never comes back: the form only says whether one is saved. */
export function SmartHomePane() {
  const { backend } = useBackend();
  const shell = useShell();
  const { navigate } = useRouter();
  const { t, locale } = useI18n();
  const { settings, home } = useUiState();
  const saved = settings.home;
  const [draft, setDraft] = useState<Draft>(() => draftOf(saved));
  // Problems are shown once a save was tried, then as the fields change.
  const [tried, setTried] = useState(false);
  // What was saved (tidied by the core) replaces the form's text as it arrives.
  const savedKey = JSON.stringify(saved);
  const [seen, setSeen] = useState(savedKey);
  if (seen !== savedKey) {
    setSeen(savedKey);
    setDraft((d) => ({ ...draftOf(saved), token: d.token }));
  }
  const probe = useHomeProbe();
  // 立即同步 waits for the `home` event that ends the sync.
  const [syncing, setSyncing] = useState(false);
  const syncTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(
    () =>
      backend.on((event) => {
        if (event.type !== "home") return;
        clearTimeout(syncTimer.current);
        setSyncing(false);
      }),
    [backend],
  );
  useEffect(
    () => () => {
      clearTimeout(syncTimer.current);
    },
    [],
  );

  const fail = (e: unknown) => {
    shell.toast({ message: t("common.errorPrefix", { message: errorText(e) }), duration: 5000 });
  };
  const checked = checkHomeSettings({ url: draft.url, pipeline: draft.pipeline });
  const token = checkHomeToken(draft.token);
  const problem: HomeProblem | undefined =
    "problem" in checked ? checked.problem : "problem" in token ? token.problem : undefined;
  const shown = (field: HomeProblem["field"]) =>
    tried && problem?.field === field ? homeProblemMessage(problem, t) : undefined;
  const changed =
    draft.token !== "" ||
    JSON.stringify(draftOf(saved)) !== JSON.stringify({ ...draft, token: "" });
  const configured = saved.url !== undefined && home.token_saved;

  const save = () => {
    setTried(true);
    if ("problem" in checked || "problem" in token) return;
    backend
      // The token as checked: trimmed, and none (keep the saved one) when blank. The core reads a
      // blank token it is sent as "remove it" (清除令牌).
      .invoke("settings_set_home", homeArgs(checked.home, token.token))
      .then(() => {
        setDraft((d) => ({ ...d, token: "" }));
        setTried(false);
        shell.toast({ message: t("settings.smartHome.saved"), duration: 3000 });
      }, fail);
  };
  const revert = () => {
    setDraft(draftOf(saved));
    setTried(false);
  };
  const clearToken = () => {
    backend.invoke("settings_set_home", homeArgs(saved, "")).then(() => {
      shell.toast({ message: t("settings.smartHome.tokenCleared"), duration: 3000 });
    }, fail);
  };
  const sync = () => {
    setSyncing(true);
    clearTimeout(syncTimer.current);
    syncTimer.current = setTimeout(() => {
      setSyncing(false);
    }, NAMES_WAIT_MS);
    backend.invoke("home_sync_names").catch((e: unknown) => {
      clearTimeout(syncTimer.current);
      setSyncing(false);
      fail(e);
    });
  };
  const onEnter = (e: { key: string }) => {
    if (e.key === "Enter") save();
  };
  const result = probe.report === undefined ? undefined : homeProbeText(probe.report, t);
  const names = homeNamesText(home, configured, t, locale);
  const homeHotkey = settings.home_hotkey ?? null;

  return (
    <SettingsPane lede={t("settings.smartHome.lede")} data-testid="smart-home-pane">
      <SettingsSection title={t("settings.smartHome.connectionTitle")} anchor="smart_home">
        <SettingsRows>
          <StatusRow
            icon="home"
            iconKind="home"
            label={t("settings.smartHome.url")}
            help={t("settings.smartHome.urlHelp")}>
            <Input
              size="sm"
              mono
              className="w-[420px]"
              aria-label={t("settings.smartHome.url")}
              placeholder="http://192.168.1.20:8123"
              autoComplete="off"
              spellCheck={false}
              value={draft.url}
              error={shown("url")}
              data-testid="smart-home-url"
              onChange={(e) => {
                setDraft({ ...draft, url: e.target.value });
              }}
              onKeyDown={onEnter}
            />
          </StatusRow>
          <StatusRow
            icon="sliders"
            label={t("settings.smartHome.pipeline")}
            help={t("settings.smartHome.pipelineHelp")}>
            <Input
              size="sm"
              mono
              className="w-[420px]"
              aria-label={t("settings.smartHome.pipeline")}
              autoComplete="off"
              spellCheck={false}
              value={draft.pipeline}
              error={shown("pipeline")}
              data-testid="smart-home-pipeline"
              onChange={(e) => {
                setDraft({ ...draft, pipeline: e.target.value });
              }}
              onKeyDown={onEnter}
            />
          </StatusRow>
          <StatusRow
            icon="key"
            label={t("settings.smartHome.token")}
            help={t("settings.smartHome.tokenHelp")}>
            <div className="flex items-start gap-2">
              <Input
                size="sm"
                type="password"
                className="w-[420px]"
                aria-label={t("settings.smartHome.token")}
                autoComplete="new-password"
                maxLength={MAX_HOME_TOKEN_BYTES}
                placeholder={
                  home.token_saved
                    ? t("settings.smartHome.tokenSaved")
                    : t("settings.smartHome.tokenUnset")
                }
                value={draft.token}
                error={shown("token")}
                data-testid="smart-home-token"
                onChange={(e) => {
                  setDraft({ ...draft, token: e.target.value });
                }}
                onKeyDown={onEnter}
              />
              {home.token_saved && (
                <Button
                  size="sm"
                  variant="ghost"
                  data-testid="smart-home-token-clear"
                  onClick={clearToken}>
                  {t("settings.smartHome.tokenClear")}
                </Button>
              )}
            </div>
          </StatusRow>
          <div className="flex items-center justify-end gap-2 py-3">
            <span className="mr-auto min-w-0" data-testid="smart-home-probe">
              {probe.pending ? (
                <LampText tone="accent" pulse size="sm">
                  {t("settings.smartHome.testing")}
                </LampText>
              ) : result === undefined ? null : (
                <LampText tone={result.tone} size="sm" className="max-w-full">
                  <span className="min-w-0 truncate" title={result.text}>
                    {result.text}
                  </span>
                </LampText>
              )}
            </span>
            <Button
              size="sm"
              variant="outline"
              disabled={probe.pending}
              data-testid="smart-home-test"
              onClick={() => {
                probe.run(draft);
              }}>
              {t("settings.smartHome.test")}
            </Button>
            <Button size="sm" variant="ghost" disabled={!changed} onClick={revert}>
              {t("settings.smartHome.revert")}
            </Button>
            <Button
              size="sm"
              variant="primary"
              disabled={!changed}
              data-testid="smart-home-save"
              onClick={save}>
              {t("settings.smartHome.save")}
            </Button>
          </div>
        </SettingsRows>
      </SettingsSection>

      <SettingsRows>
        <StatusRow
          icon="keyboard"
          label={t("settings.smartHome.shortcut")}
          help={t("settings.smartHome.shortcutHelp")}
          data-testid="smart-home-shortcut">
          <div className="flex items-center gap-3">
            {homeHotkey === null ? (
              <span className="text-aux text-fg-subtle">
                {t("settings.smartHome.shortcutNone")}
              </span>
            ) : (
              <Keycaps keys={homeHotkey} />
            )}
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                navigate({ name: "settings", section: "speak", anchor: "home_hotkey" });
              }}>
              {t("settings.smartHome.shortcutOpen")}
            </Button>
          </div>
        </StatusRow>
        <StatusRow
          icon="refresh"
          label={t("settings.smartHome.names")}
          help={t("settings.smartHome.namesHelp")}
          data-testid="smart-home-names"
          note={
            names.error === undefined ? undefined : (
              <span role="alert" className="text-danger" data-testid="smart-home-names-error">
                {names.error}
              </span>
            )
          }>
          <div className="flex items-center gap-3">
            <span className="text-aux text-fg" data-testid="smart-home-names-status">
              {names.text}
            </span>
            <Button
              size="sm"
              variant="outline"
              icon="refresh"
              disabled={!configured || syncing}
              data-testid="smart-home-sync"
              onClick={sync}>
              {syncing ? t("settings.smartHome.syncing") : t("settings.smartHome.sync")}
            </Button>
          </div>
        </StatusRow>
      </SettingsRows>

      <div
        className="flex flex-col gap-2 text-aux leading-normal text-fg-muted"
        data-testid="smart-home-notes">
        <p>{t("settings.smartHome.glossaryNote")}</p>
        <p>{t("settings.smartHome.overlayNote")}</p>
      </div>
    </SettingsPane>
  );
}
