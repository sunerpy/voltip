let keyboard = false;

if (typeof window !== "undefined") {
  window.addEventListener(
    "keydown",
    () => {
      keyboard = true;
    },
    true,
  );
  window.addEventListener(
    "pointerdown",
    () => {
      keyboard = false;
    },
    true,
  );
}

/** Whether what the user did last was a key: the focus the app gives as a result shows its ring
 *  only then (`focus({ focusVisible: lastInputWasKeyboard() })`). False until the first key, as in
 *  a window that has just opened. */
export function lastInputWasKeyboard(): boolean {
  return keyboard;
}
