import {
  ProviderCards as SharedProviderCards,
  type ProviderCardsProps as SharedProviderCardsProps,
  SettingsRows,
} from "@voltip/ui";
import { LocalCompute } from "./LocalCompute";
import { LocalModels } from "./LocalModels";
import { VadTrim } from "./VadTrim";

export type ProviderCardsProps = Omit<SharedProviderCardsProps, "localBody" | "previews">;

/** The shared provider cards (`@voltip/ui`, also on the phone) with the desktop's model library,
 *  compute settings and silence trimming in the on-device provider's drawer; the desktop shows live previews
 *  (docs/dictation.md §3.15). */
export function ProviderCards(props: ProviderCardsProps) {
  return (
    <SharedProviderCards
      {...props}
      previews
      localBody={
        <>
          <LocalModels />
          <LocalCompute />
          <SettingsRows>
            <VadTrim />
          </SettingsRows>
        </>
      }
    />
  );
}
