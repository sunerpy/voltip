import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PROJECT_REPOSITORY, openOrOfferLink, releasePageUrl } from "./project-links";

describe("the project's links", () => {
  it("are the repository the shell opens", () => {
    const cargo = readFileSync(resolve(import.meta.dirname, "../../../../Cargo.toml"), "utf8");
    expect(cargo).toMatch(new RegExp(`^repository = "${PROJECT_REPOSITORY}"$`, "m"));
    expect(releasePageUrl("0.4.1")).toBe(`${PROJECT_REPOSITORY}/releases/tag/v0.4.1`);
  });

  it("say when the browser did not open a page, and offer it to copy", async () => {
    const toast = vi.fn((_input: unknown) => "toast-1");
    const shell = { toast, t: (key: string) => key } as never;
    await expect(
      openOrOfferLink(() => Promise.resolve(), "https://example.org", shell),
    ).resolves.toBe(true);
    expect(toast).not.toHaveBeenCalled();
    await expect(
      openOrOfferLink(() => Promise.reject(new Error("no browser")), "https://example.org", shell),
    ).resolves.toBe(false);
    expect(toast).toHaveBeenCalledWith(
      expect.objectContaining({
        message: "shell.prompts.openFailed",
        tone: "danger",
        action: expect.objectContaining({ label: "shell.prompts.copyLink" }),
      }),
    );
  });
});
