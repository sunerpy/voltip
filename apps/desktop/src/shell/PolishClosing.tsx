import { BuiltinPolishDialog } from "@voltip/ui";
import { aiProviderRoute, useRouter } from "../app/router";

/** Tells whoever uses the built-in AI polish, once, that it closes (docs/dictation.md §3.19).
 *  `AutoPrompts` decides when it is its turn; whatever answers it is the end of it, and the home
 *  page's card stays. */
export function PolishClosing({ open, onAnswered }: { open: boolean; onAnswered: () => void }) {
  const { navigate } = useRouter();
  return (
    <BuiltinPolishDialog
      open={open}
      onAnswered={onAnswered}
      onConfigure={(provider) => {
        navigate(aiProviderRoute(provider));
      }}
    />
  );
}
