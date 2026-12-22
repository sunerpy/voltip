// 设置 › 隐私与数据 (docs/mobile-rn.md §5): whether takes are recorded, how many are kept
// (`settings_set_history`, the desktop's choices; docs/dictation.md §4, §20.7), and 清空历史 after a
// confirmation.
import {
  HISTORY_KEEP_OPTIONS,
  HISTORY_LIMIT,
  HISTORY_MIN_KEEP,
  errorText,
  formatCount,
  partLabel,
} from "@voltip/shared";

import { useBackend, useUiState } from "../../backend/BackendProvider";
import { useI18n } from "../../backend/i18n";
import type { FocusParams } from "../../routes";
import { useShell } from "../../shell";
import { Anchor } from "../../ui/anchors";
import { Button } from "../../ui/Button";
import { Lede, Mono, Page, Part, Rows, Section, SwitchRow, useAppTheme } from "../../ui/kit";
import { SelectRow } from "../../ui/Select";

export function Data({ focus }: FocusParams) {
  const theme = useAppTheme();
  const { backend } = useBackend();
  const shell = useShell();
  const { t } = useI18n();
  const state = useUiState();
  const history = state.settings.history;
  const total = state.history_total;
  const keep = Math.min(HISTORY_LIMIT, Math.max(HISTORY_MIN_KEEP, history.keep));
  const options: number[] = [...HISTORY_KEEP_OPTIONS];
  if (!options.includes(keep)) {
    options.push(keep);
    options.sort((a, b) => a - b);
  }
  const fail = (e: unknown) => {
    shell.toast(t("mobile.toast.error", { message: errorText(e) }), "danger");
  };
  const set = (patch: Partial<typeof history>) => {
    backend.invoke("settings_set_history", { ...history, keep, ...patch }).catch(fail);
  };
  return (
    <Page testID="phone-settings-data" gap={28} focus={focus}>
      <Part id="history" title={t(partLabel("history", "phone"))}>
        <Lede>{t("mobile.historySettings.lede")}</Lede>
        <Section>
          <Rows>
            <Anchor id="history_record">
              <SwitchRow
                icon="content-save-outline"
                title={t("settings.brief.privacy.record")}
                description={t("settings.brief.privacy.recordHelp")}
                value={history.enabled}
                onValueChange={(enabled) => {
                  set({ enabled });
                }}
                testID="history-record"
              />
            </Anchor>
            <Anchor id="history_keep">
              <SelectRow
                icon="counter"
                label={t("settings.brief.privacy.keep")}
                value={String(keep)}
                options={options.map((n) => ({
                  value: String(n),
                  label: t("settings.brief.privacy.keepOption", { n: formatCount(n) }),
                }))}
                onChange={(value) => {
                  set({ keep: Number(value) });
                }}
              />
            </Anchor>
          </Rows>
        </Section>
        <Anchor
          id="history_clear"
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 12,
            paddingLeft: 4,
            borderRadius: theme.voltip.radius.card,
          }}>
          <Mono style={{ flex: 1, color: theme.voltip.subtle }}>
            {t("settings.brief.privacy.historyCount", {
              n: formatCount(total),
              keep: formatCount(keep),
            })}
          </Mono>
          <Button
            textColor={theme.colors.error}
            disabled={total === 0}
            onPress={() => {
              shell.confirm({
                title: t("history.confirm.clearTitle", { n: formatCount(total) }),
                body: t("mobile.historySettings.clearBody", { n: formatCount(total) }),
                confirmLabel: t("history.confirm.clear"),
                onConfirm: () => {
                  backend.invoke("history_clear").catch(fail);
                },
              });
            }}>
            {t("settings.brief.privacy.clear")}
          </Button>
        </Anchor>
      </Part>
    </Page>
  );
}
