import { type LevelHistory, MicButton, type MicButtonProps } from "@voltip/ui";
import { useEffect, useState } from "react";

/** The microphone with the rings that follow `history`: only it renders with the levels. */
export function LiveMicButton({
  history,
  ...props
}: Omit<MicButtonProps, "level"> & { history: LevelHistory }) {
  const [level, setLevel] = useState(0);
  useEffect(
    () =>
      history.subscribe(() => {
        setLevel(history.points.at(-1)?.level ?? 0);
      }),
    [history],
  );
  return <MicButton level={level} {...props} />;
}
