import { render, screen } from "@testing-library/react-native";
import { Text } from "react-native";

import { FatalErrors } from "./FatalErrors";

function Broken({ error }: { error: Error }): never {
  throw error;
}

describe("FatalErrors", () => {
  it("hands an error of a screen on once and shows nothing in its place", async () => {
    const quiet = jest.spyOn(console, "error").mockImplementation(() => undefined);
    const report = jest.fn();
    const error = new TypeError("x is undefined");
    await render(
      <FatalErrors report={report}>
        <Text>before</Text>
        <Broken error={error} />
      </FatalErrors>,
    );
    expect(report).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledWith(error);
    expect(screen.queryByText("before")).toBeNull();
    quiet.mockRestore();
  });

  it("is not there otherwise", async () => {
    const report = jest.fn();
    await render(
      <FatalErrors report={report}>
        <Text>the screens</Text>
      </FatalErrors>,
    );
    expect(screen.getByText("the screens")).toBeTruthy();
    expect(report).not.toHaveBeenCalled();
  });
});
