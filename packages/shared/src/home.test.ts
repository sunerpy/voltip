import {
  HOME_FAILURE_CORE_TEXT,
  type HomeProblem,
  checkHomePipeline,
  checkHomeSettings,
  checkHomeToken,
  checkHomeUrl,
  homeAnswerFailed,
  homeArgs,
  homeProblemCoreText,
  homeProblemMessage,
  onLocalNetwork,
} from "./home";
import { createTranslator } from "./i18n";
import {
  HOME_FAILURES,
  type HomeAnswer,
  MAX_HOME_PIPELINE_CHARS,
  MAX_HOME_TOKEN_BYTES,
} from "./schema";

describe("the Home Assistant address (docs/dictation.md section 36)", () => {
  it("regression: is https or on the local network, the cases of voltip_core::home::check_home_url", () => {
    for (const good of [
      "http://192.168.1.20:8123",
      "http://10.0.0.5:8123/",
      "http://172.16.0.9:8123",
      "http://127.0.0.1:8123",
      "http://localhost:8123",
      "http://[fd00::20]:8123",
      "http://[fe80::1]:8123",
      "http://169.254.3.4:8123",
      "https://ha.example.com",
      "https://ha.example.com:8443/",
      "https://192.168.1.20:8123",
      "https://homeassistant.local:8123",
    ]) {
      const checked = checkHomeUrl(good);
      // Each address next to what it gave, so a refusal names the address.
      expect(["url" in checked ? "ok" : checked.problem, good]).toEqual(["ok", good]);
    }
    const cases: [string, Extract<HomeProblem, { field: "url" }>["code"]][] = [
      ["not a url", "invalid"],
      ["192.168.1.20:8123", "invalid"],
      ["http://192.168.1.20:99999", "invalid"],
      ["ws://192.168.1.20:8123", "scheme"],
      ["wss://ha.example.com", "scheme"],
      ["ftp://192.168.1.20", "scheme"],
      ["homeassistant.local:8123", "scheme"],
      ["http://", "no_host"],
      ["https://:8123", "no_host"],
      ["http://user:pass@192.168.1.20:8123", "credentials"],
      ["https://user@ha.example.com", "credentials"],
      ["https://ha.example.com/?token=x", "query"],
      ["http://192.168.1.20:8123/?", "query"],
      ["https://ha.example.com/#lovelace", "fragment"],
      ["https://ha.example.com/#", "fragment"],
      ["http://ha.example.com", "plain_http"],
      ["http://homeassistant.local:8123", "plain_http"],
      ["http://8.8.8.8", "plain_http"],
      ["http://0.0.0.0:8123", "plain_http"],
      ["http://[2001:db8::1]:8123", "plain_http"],
    ];
    expect(cases.map(([text]) => [text, checkHomeUrl(text)])).toEqual(
      cases.map(([text, code]) => [text, { problem: { field: "url", code } }]),
    );
  });

  it("the local network is localhost and the loopback, private and link-local addresses, a mapped IPv4 address by the IPv4 rule", () => {
    const local = [
      "localhost",
      "LOCALHOST",
      "127.0.0.1",
      "127.9.9.9",
      "10.1.2.3",
      "172.16.0.1",
      "172.31.255.255",
      "192.168.0.1",
      "169.254.1.1",
      "[::1]",
      "[fc00::1]",
      "[fdab:cdef::9]",
      "[fe80::1]",
      "[febf::1]",
      "[::ffff:c0a8:114]",
      "[::ffff:a00:1]",
    ];
    expect(local.filter((host) => !onLocalNetwork(host))).toEqual([]);
    const elsewhere = [
      "homeassistant.local",
      "localhost.",
      "8.8.8.8",
      "172.32.0.1",
      "172.15.0.1",
      "192.169.0.1",
      "0.0.0.0",
      "256.1.1.1",
      "[::]",
      "[2001:db8::1]",
      "[fec0::1]",
      "[::ffff:808:808]",
      "[::2]",
      // Not an address as a URL writes one: never local.
      "[1::2::3]",
      "[1:2:3:4:5:6:7]",
      "[1:2:3:4:5:6:7:8:9]",
      "[1:2:3:4::5:6:7:8]",
      "[gggg::1]",
      "[fd00::20",
    ];
    expect(elsewhere.filter((host) => onLocalNetwork(host))).toEqual([]);
    // Through the URL parser: every way to write an address lands on one form.
    expect(checkHomeUrl("http://[::ffff:192.168.1.20]:8123")).toHaveProperty("url");
    expect(checkHomeUrl("http://0x7f.1:8123")).toHaveProperty("url");
    expect(checkHomeUrl("http://[0:0:0:0:0:0:0:1]")).toHaveProperty("url");
  });

  it("settings are tidied as the core saves them: trimmed, no trailing slash, blank is none", () => {
    expect(
      checkHomeSettings({ url: "  http://192.168.1.20:8123/ ", pipeline: " 01hx3k9 " }),
    ).toEqual({ home: { url: "http://192.168.1.20:8123", pipeline: "01hx3k9" } });
    expect(checkHomeSettings({ url: "https://ha.example.com//", pipeline: null })).toEqual({
      home: { url: "https://ha.example.com" },
    });
    expect(checkHomeSettings({ url: "  ", pipeline: "" })).toEqual({ home: {} });
    expect(checkHomeSettings({})).toEqual({ home: {} });
    expect(checkHomeSettings({ url: "http://ha.example.com:8123" })).toEqual({
      problem: { field: "url", code: "plain_http" },
    });
    expect(checkHomeSettings({ pipeline: "Home Assistant" })).toEqual({
      problem: { field: "pipeline", code: "invalid" },
    });
  });

  it("a pipeline id and a token are trimmed, blank is none, white space inside or too long is refused", () => {
    expect(checkHomePipeline("  01hx3k9  ")).toEqual({ pipeline: "01hx3k9" });
    expect(checkHomePipeline(" \n ")).toEqual({ pipeline: null });
    const longest = "p".repeat(MAX_HOME_PIPELINE_CHARS);
    expect(checkHomePipeline(longest)).toEqual({ pipeline: longest });
    const badIds = ["Home Assistant", "01hx\t3k", "01hx\u0007", `${longest}p`];
    expect(badIds.map((id) => [id, checkHomePipeline(id)])).toEqual(
      badIds.map((id) => [id, { problem: { field: "pipeline", code: "invalid" } }]),
    );
    expect(checkHomeToken(" eyJhbGciOiJIUzI1NiJ9.e30.sig\n")).toEqual({
      token: "eyJhbGciOiJIUzI1NiJ9.e30.sig",
    });
    expect(checkHomeToken("   ")).toEqual({ token: null });
    expect(checkHomeToken("t".repeat(MAX_HOME_TOKEN_BYTES))).toHaveProperty("token");
    for (const bad of [
      "eyJ abc",
      "eyJ\u0000",
      "t".repeat(MAX_HOME_TOKEN_BYTES + 1),
      "令".repeat(1366),
    ])
      expect(checkHomeToken(bad)).toEqual({ problem: { field: "token", code: "invalid" } });
  });

  it("the arguments, the form's words and the core's words for every problem", () => {
    expect(homeArgs({ url: "http://192.168.1.20:8123" }, null)).toEqual({
      url: "http://192.168.1.20:8123",
      pipeline: null,
      token: null,
    });
    expect(homeArgs({ pipeline: "01hx" }, "")).toEqual({ url: null, pipeline: "01hx", token: "" });
    const zh = createTranslator("zh-CN").t;
    const en = createTranslator("en").t;
    const problems: HomeProblem[] = [
      ...(
        ["invalid", "scheme", "no_host", "credentials", "query", "fragment", "plain_http"] as const
      ).map((code) => ({ field: "url" as const, code })),
      { field: "pipeline", code: "invalid" },
      { field: "token", code: "invalid" },
    ];
    const zhWords = problems.map((p) => homeProblemMessage(p, zh));
    expect(new Set(zhWords).size).toBe(problems.length);
    expect(problems.map((p) => homeProblemMessage(p, en)).every((w) => /^[A-Z]/.test(w))).toBe(
      true,
    );
    // The core says the same as the form, behind the field's name.
    expect(problems.map((p) => homeProblemCoreText(p))).toEqual([
      ...zhWords.slice(0, 7).map((w) => `home.url: ${w}`),
      `home.pipeline: ${zhWords[7] ?? ""}`,
      `home.token: ${zhWords[8] ?? ""}`,
    ]);
    expect(new Set(HOME_FAILURES.map((f) => HOME_FAILURE_CORE_TEXT[f])).size).toBe(7);
  });

  it("an answer reads as an error when Home Assistant did not carry it out or every target failed", () => {
    const answer = (patch: Partial<HomeAnswer>): HomeAnswer => ({
      kind: { type: "action_done" },
      success: [],
      failed: [],
      continue_conversation: false,
      ...patch,
    });
    const lamp = { name: "灯", kind: "entity" };
    expect(homeAnswerFailed(answer({ kind: { type: "error", code: "no_intent_match" } }))).toBe(
      true,
    );
    expect(homeAnswerFailed(answer({ failed: [lamp] }))).toBe(true);
    expect(homeAnswerFailed(answer({ failed: [lamp], success: [lamp] }))).toBe(false);
    expect(homeAnswerFailed(answer({}))).toBe(false);
    expect(homeAnswerFailed(answer({ kind: { type: "query_answer" }, success: [lamp] }))).toBe(
      false,
    );
    expect(homeAnswerFailed(answer({ kind: { type: "unknown" } }))).toBe(false);
  });
});
