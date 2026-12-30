// The automatic prompts in the preview (docs/dictation.md §40): each one can be shown by option or by
// the address, and the preview answers the prompts' commands as the core does (one a day, only what
// is due counts, the setup guide and the closing dialog take the day too). The core's own rules
// are `crates/voltip-core/src/prompts/tests.rs`'.
import {
  MOCK_PROMPT_STATS,
  MOCK_WHATS_NEW_RUNNING,
  MockBackend,
  emptyPrompts,
  mockOptionsFromQuery,
  mockPrompts,
} from "./mock-backend";
import { type PromptsView, uiStateSchema } from "./schema";
import { WHATS_NEW_BASELINE, WHATS_NEW_MANIFESTS } from "./whats-new";

const prompts = (backend: MockBackend): PromptsView => backend.peek().prompts ?? emptyPrompts();

describe("the preview's automatic prompts", () => {
  it("start with nothing due, as the core's first word says, and parse as the state", () => {
    const backend = new MockBackend();
    expect(prompts(backend)).toEqual(emptyPrompts());
    expect(uiStateSchema.parse(backend.peek()).prompts).toEqual(emptyPrompts());
    expect(mockOptionsFromQuery(new URLSearchParams(""))).toEqual({});
  });

  it("show each prompt from the address, with its figures", () => {
    const all = mockOptionsFromQuery(
      new URLSearchParams("prompt=whats_new,star,wechat,rating&moment=saved_hour&since=0.3.0"),
    );
    expect(all.prompts).toEqual({
      whats_new: { since: "0.3.0", running: MOCK_WHATS_NEW_RUNNING },
      star: "saved_hour",
      wechat: true,
      stats: MOCK_PROMPT_STATS.saved_hour,
      star_opened: false,
      wechat_followed: false,
    });
    expect(MOCK_WHATS_NEW_RUNNING).toBe(WHATS_NEW_MANIFESTS[0]?.version);
    const star = mockOptionsFromQuery(new URLSearchParams("prompt=star&moment=nonsense"));
    expect(star.prompts?.star).toBe("long_use");
    const answered = mockOptionsFromQuery(new URLSearchParams("answered=star,wechat,other"));
    expect(answered.prompts).toEqual({
      ...emptyPrompts(),
      stats: MOCK_PROMPT_STATS.long_use,
      star_opened: true,
      wechat_followed: true,
    });
    expect(mockPrompts(["whats_new"]).whats_new).toEqual({
      since: WHATS_NEW_BASELINE,
      running: MOCK_WHATS_NEW_RUNNING,
    });
    expect(prompts(new MockBackend(all))).toEqual(all.prompts);
  });

  it("count what's new and take the day, or pass it over without taking the day", async () => {
    const shown = new MockBackend({ prompts: mockPrompts(["whats_new", "star", "wechat"]) });
    await shown.invoke("prompt_shown", { kind: "whats_new" });
    expect(prompts(shown)).toMatchObject({ wechat: false, stats: MOCK_PROMPT_STATS.long_use });
    expect(prompts(shown).whats_new).toBeUndefined();
    expect(prompts(shown).star).toBeUndefined();
    await shown.invoke("prompt_shown", { kind: "whats_new" });

    const silent = new MockBackend({ prompts: mockPrompts(["whats_new", "wechat"]) });
    await silent.invoke("prompt_shown", { kind: "whats_new", silent: true });
    expect(prompts(silent).whats_new).toBeUndefined();
    expect(prompts(silent).wechat).toBe(true);
  });

  it("count a Star invitation or the account's card only when it is the one due", async () => {
    const backend = new MockBackend({
      prompts: mockPrompts(["star", "wechat"], { moment: "first_success" }),
    });
    await backend.invoke("prompt_shown", { kind: "star", moment: "long_use" });
    expect(prompts(backend).star).toBe("first_success");
    await backend.invoke("prompt_shown", { kind: "star", moment: "first_success" });
    expect(prompts(backend)).toMatchObject({
      wechat: false,
      stats: MOCK_PROMPT_STATS.first_success,
    });
    expect(prompts(backend).star).toBeUndefined();

    const card = new MockBackend({ prompts: mockPrompts(["wechat"]) });
    await card.invoke("prompt_shown", { kind: "wechat" });
    expect(prompts(card).wechat).toBe(false);
    const none = new MockBackend();
    await none.invoke("prompt_shown", { kind: "wechat" });
    expect(prompts(none)).toEqual(emptyPrompts());
  });

  it("refuse a prompt named with what is not its own", async () => {
    const backend = new MockBackend({ prompts: mockPrompts(["whats_new", "star"]) });
    const refused = [
      { kind: "star" },
      { kind: "star", moment: "long_use", silent: false },
      { kind: "wechat", moment: "long_use" },
      { kind: "wechat", silent: true },
      { kind: "whats_new", moment: "long_use" },
      { kind: "whats_new", silent: "yes" },
    ];
    const accepted: unknown[] = [];
    for (const args of refused) {
      // Each must be refused with the core's words; one that went through is listed.
      await backend.invoke("prompt_shown", args as never).then(
        () => accepted.push(args),
        (e: unknown) => {
          if (!String(e).includes("prompt_shown: ")) accepted.push(args);
        },
      );
    }
    expect(accepted).toEqual([]);
    expect(prompts(backend)).toEqual(mockPrompts(["whats_new", "star"]));
  });

  it("remember the Star's page and the account followed", async () => {
    const backend = new MockBackend({ prompts: mockPrompts(["star", "wechat"]) });
    await backend.invoke("star_opened");
    expect(prompts(backend)).toMatchObject({ star_opened: true, wechat: true });
    expect(prompts(backend).star).toBeUndefined();
    await backend.invoke("wechat_followed");
    expect(prompts(backend)).toMatchObject({
      star_opened: true,
      wechat_followed: true,
      wechat: false,
    });
    backend.setPrompts({ star: "saved_hour" });
    expect(prompts(backend)).toEqual({ ...emptyPrompts(), star: "saved_hour" });
  });

  it("let the setup guide and the closing dialog take the day", async () => {
    const guided = new MockBackend({
      settings: { setup_guide_pending: true },
      prompts: mockPrompts(["wechat"]),
    });
    await guided.invoke("setup_guide_close");
    expect(prompts(guided).wechat).toBe(false);
    const left = new MockBackend({ prompts: mockPrompts(["wechat"]) });
    await left.invoke("setup_guide_close");
    expect(prompts(left).wechat).toBe(true);

    const closing = new MockBackend({
      refineClosing: "announced",
      prompts: mockPrompts(["whats_new"]),
    });
    await closing.invoke("refine_reminder", { reminder: "reminded" });
    expect(prompts(closing).whats_new).toBeUndefined();
  });

  it("open a version's release page, and nothing but a version", async () => {
    const backend = new MockBackend();
    await backend.releasePageOpen("0.4.1");
    const opened: string[] = [];
    for (const bad of ["v0.4.1", "0.4", "0.04.1", "0.4.1-rc.1", "../x", "1234567.0.0"]) {
      await backend.releasePageOpen(bad).then(
        () => opened.push(bad),
        (e: unknown) => {
          if (!String(e).includes("release_page_open: ")) opened.push(bad);
        },
      );
    }
    expect(opened).toEqual([]);
    expect(backend.releasePagesOpened).toEqual(["0.4.1"]);
  });
});
