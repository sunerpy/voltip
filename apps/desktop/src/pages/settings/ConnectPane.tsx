import { SettingsPane } from "@voltip/ui";
import { IntegrationsPart } from "./IntegrationsPart";
import { PhonesPart } from "./PhonesPart";
import { ProxyPart } from "./ProxyPart";

/** 设置 › 连接 (docs/frontend.md §4): the phones, the proxy every connection goes through, and the
 *  services other programs use. */
export function ConnectPane() {
  return (
    <SettingsPane data-testid="connect-pane">
      <PhonesPart />
      <ProxyPart />
      <IntegrationsPart />
    </SettingsPane>
  );
}
