// The home take's pure helpers (docs/dictation.md §36), for the desktop's 智能家居 pane and the
// preview's backend: the checks the core makes before it saves the address, the pipeline and the
// token (`voltip_core::home::check_home_url`, `check_home_pipeline`, `check_home_token`,
// `HomeSettings::checked`), so the form can say what is wrong before it sends anything, the tidy
// form the core saves, the arguments of `settings_set_home`, and the core's own sentences for the
// preview. The core checks everything again.
import type { TFunction } from "./i18n";
import {
  type HomeAnswer,
  type HomeFailure,
  type HomeSettings,
  MAX_HOME_PIPELINE_CHARS,
  MAX_HOME_TOKEN_BYTES,
  type SetHomeArgs,
} from "./schema";

/** Why the address, the pipeline id or the token cannot be saved: the field and what is wrong. */
export type HomeProblem =
  | {
      field: "url";
      code: "invalid" | "scheme" | "no_host" | "credentials" | "query" | "fragment" | "plain_http";
    }
  | { field: "pipeline"; code: "invalid" }
  | { field: "token"; code: "invalid" };

type UrlCode = Extract<HomeProblem, { field: "url" }>["code"];

const utf8 = new TextEncoder();

/** An address that did not parse because its host is empty (the url crate's `EmptyHost`): a
 *  scheme that needs a host (the WHATWG special schemes but `file`), then nothing, or only a user
 *  name and a port, before the path. */
function emptyHost(text: string): boolean {
  const scheme = /^(?:https?|wss?|ftp):[/\\]*/i.exec(text);
  if (scheme === null) return false;
  const authority = text.slice(scheme[0].length).split(/[/?#\\]/, 1)[0] ?? "";
  const host = authority.slice(authority.lastIndexOf("@") + 1);
  return host === "" || host.startsWith(":");
}

/** An IPv4 address as a URL serialises it, or `undefined`. */
function ipv4Octets(host: string): number[] | undefined {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (m === null) return undefined;
  const octets = m.slice(1).map(Number);
  return octets.every((o) => o <= 255) ? octets : undefined;
}

/** The IPv4 part of `onLocalNetwork`: loopback, private (RFC 1918) or link-local. */
function ipv4OnLocalNetwork([a = 0, b = 0]: number[]): boolean {
  return (
    a === 127 ||
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254)
  );
}

/** One side of an IPv6 address's `::`, in groups. */
function ipv6Part(text: string | undefined): string[] {
  return text === undefined || text === "" ? [] : text.split(":");
}

/** The eight 16-bit groups of an IPv6 address as a URL serialises it (`[fd00::20]`: lower-case
 *  hex, `::` at most once, no dotted tail), or `undefined`. */
function ipv6Groups(host: string): number[] | undefined {
  if (!host.startsWith("[") || !host.endsWith("]")) return undefined;
  const body = host.slice(1, -1);
  const halves = body.split("::");
  if (halves.length > 2) return undefined;
  const head = ipv6Part(halves[0]);
  const tail = ipv6Part(halves[1]);
  const fill = 8 - head.length - tail.length;
  if (halves.length === 1 ? fill !== 0 : fill < 1) return undefined;
  const groups = [
    ...head,
    ...Array.from({ length: halves.length === 1 ? 0 : fill }, () => "0"),
    ...tail,
  ];
  if (!groups.every((g) => /^[0-9a-f]{1,4}$/i.test(g))) return undefined;
  return groups.map((g) => Number.parseInt(g, 16));
}

/** `voltip_net::on_local_network` for a URL's `hostname`: `localhost`; a loopback, private or
 *  link-local IPv4 address; a loopback, unique local (`fc00::/7`) or link-local (`fe80::/10`) IPv6
 *  address; an IPv4 address mapped into IPv6 (`::ffff:a.b.c.d`) by the IPv4 rule. No other name
 *  counts (any name can resolve to a public address), and neither does the unspecified address. */
export function onLocalNetwork(hostname: string): boolean {
  const v4 = ipv4Octets(hostname);
  if (v4 !== undefined) return ipv4OnLocalNetwork(v4);
  const v6 = ipv6Groups(hostname);
  if (v6 === undefined) return hostname.toLowerCase() === "localhost";
  const [g0 = 0, g1 = 0, g2 = 0, g3 = 0, g4 = 0, g5 = 0, g6 = 0, g7 = 0] = v6;
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff)
    return ipv4OnLocalNetwork([g6 >> 8, g6 & 0xff]);
  const loopback = v6.slice(0, 7).every((g) => g === 0) && g7 === 1;
  return loopback || (g0 & 0xfe00) === 0xfc00 || (g0 & 0xffc0) === 0xfe80;
}

/** An address problem of `code`. */
function urlProblem(code: UrlCode): { problem: HomeProblem } {
  return { problem: { field: "url", code } };
}

/** `voltip_core::home::check_home_url`: `text` as Home Assistant's address, or why it cannot be —
 *  `http` or `https` with a host, no user name or password, query or fragment; plain `http` only
 *  to a host on the local network (`onLocalNetwork`), since the token travels in the clear there. */
export function checkHomeUrl(text: string): { url: URL } | { problem: HomeProblem } {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return urlProblem(emptyHost(text) ? "no_host" : "invalid");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return urlProblem("scheme");
  if (url.username !== "" || url.password !== "") return urlProblem("credentials");
  // An empty query (`…/?`) and an empty fragment (`…#`) count too: the serialisation keeps them.
  const [beforeHash = ""] = url.href.split("#");
  if (beforeHash.includes("?")) return urlProblem("query");
  if (url.href.includes("#")) return urlProblem("fragment");
  if (url.protocol === "http:" && !onLocalNetwork(url.hostname)) return urlProblem("plain_http");
  return { url };
}

/** White space or a control character inside an id or a token. */
const BLANK_OR_CONTROL = /[\s\p{Cc}]/u;

/** `voltip_core::home::check_home_pipeline`: trimmed, `null` when blank (Home Assistant's preferred
 *  pipeline); at most `MAX_HOME_PIPELINE_CHARS` characters with no white space or control
 *  character inside. */
export function checkHomePipeline(
  text: string,
): { pipeline: string | null } | { problem: HomeProblem } {
  const pipeline = text.trim();
  if (pipeline === "") return { pipeline: null };
  if (Array.from(pipeline).length > MAX_HOME_PIPELINE_CHARS || BLANK_OR_CONTROL.test(pipeline))
    return { problem: { field: "pipeline", code: "invalid" } };
  return { pipeline };
}

/** `voltip_core::home::check_home_token`: trimmed (a paste may carry a line break), `null` when
 *  blank; at most `MAX_HOME_TOKEN_BYTES` with no white space or control character inside. */
export function checkHomeToken(text: string): { token: string | null } | { problem: HomeProblem } {
  const token = text.trim();
  if (token === "") return { token: null };
  if (utf8.encode(token).length > MAX_HOME_TOKEN_BYTES || BLANK_OR_CONTROL.test(token))
    return { problem: { field: "token", code: "invalid" } };
  return { token };
}

/** `HomeSettings::checked`: the address trimmed and without a trailing `/`, by the address rule;
 *  the pipeline trimmed. A blank one of either is none. */
export function checkHomeSettings(home: {
  url?: string | null | undefined;
  pipeline?: string | null | undefined;
}): { home: HomeSettings } | { problem: HomeProblem } {
  const url = (home.url ?? "").trim().replace(/\/+$/, "");
  if (url !== "") {
    const checked = checkHomeUrl(url);
    if ("problem" in checked) return checked;
  }
  const pipeline = checkHomePipeline(home.pipeline ?? "");
  if ("problem" in pipeline) return pipeline;
  return {
    home: {
      ...(url === "" ? {} : { url }),
      ...(pipeline.pipeline === null ? {} : { pipeline: pipeline.pipeline }),
    },
  };
}

/** `settings_set_home` for `home`; `token`: a new one, `""` to remove it, `null` to keep it. */
export function homeArgs(home: HomeSettings, token: string | null): SetHomeArgs {
  return { url: home.url ?? null, pipeline: home.pipeline ?? null, token };
}

/** What a form says about `problem`. */
export function homeProblemMessage(problem: HomeProblem, t: TFunction): string {
  switch (problem.field) {
    case "url":
      return t(URL_PROBLEM_KEYS[problem.code]);
    case "pipeline":
      return t("settings.smartHome.problem.pipelineInvalid");
    case "token":
      return t("settings.smartHome.problem.tokenInvalid");
  }
}

const URL_PROBLEM_KEYS = {
  invalid: "settings.smartHome.problem.urlInvalid",
  scheme: "settings.smartHome.problem.urlScheme",
  no_host: "settings.smartHome.problem.urlNoHost",
  credentials: "settings.smartHome.problem.urlCredentials",
  query: "settings.smartHome.problem.urlQuery",
  fragment: "settings.smartHome.problem.urlFragment",
  plain_http: "settings.smartHome.problem.urlPlainHttp",
} as const satisfies Record<UrlCode, string>;

/** `HomeUrlError`'s sentences, as the core words a refusal. */
const URL_CORE_TEXT: Readonly<Record<UrlCode, string>> = {
  invalid: "地址无效",
  scheme: "只支持 http 和 https 地址",
  no_host: "地址缺少主机",
  credentials: "地址中不要包含用户名或密码",
  query: "地址中不要包含查询参数",
  fragment: "地址中不要包含 # 及其后的内容",
  plain_http: "只有局域网 IP 地址和 localhost 可以使用 http，其他地址请使用 https",
};

/** The core's text for `problem` (`SetHome`'s refusal), for the preview's backend. */
export function homeProblemCoreText(problem: HomeProblem): string {
  switch (problem.field) {
    case "url":
      return `home.url: ${URL_CORE_TEXT[problem.code]}`;
    case "pipeline":
      return `home.pipeline: 管线 ID 无效：最多 ${MAX_HOME_PIPELINE_CHARS} 个字符，不含空格`;
    case "token":
      return "home.token: 令牌无效：请粘贴 Home Assistant 中创建的长期访问令牌";
  }
}

/** `HomeFailure::text`: how the core words a failed request, in a failed home take's message
 *  (`home: <sentence>[：<detail>]`). */
export const HOME_FAILURE_CORE_TEXT: Readonly<Record<HomeFailure, string>> = {
  unreachable: "连不上 Home Assistant",
  timeout: "Home Assistant 没有及时回应",
  tls: "TLS 连接失败：证书不受信任或与地址不符",
  not_home_assistant: "这个地址不是 Home Assistant",
  auth: "Home Assistant 拒绝了令牌",
  pipeline_not_found: "Home Assistant 中没有设置的语音助手管线",
  protocol: "Home Assistant 的回应无法识别",
};

/** `runtime::HOME_UNAVAILABLE`: a home command where the shell reaches no Home Assistant. */
export const HOME_UNAVAILABLE_CORE_TEXT = "home: 此设备不能连接 Home Assistant";
/** A name sync, or a home take, while no Home Assistant is set up. */
export const HOME_NOT_SET_UP_CORE_TEXT = "home: 没有设置 Home Assistant";

/** The answer card's style (docs/dictation.md §36): an answer Home Assistant did not carry out,
 *  or one whose targets all failed, reads as an error; any other as a result. */
export function homeAnswerFailed(answer: HomeAnswer): boolean {
  return answer.kind.type === "error" || (answer.failed.length > 0 && answer.success.length === 0);
}

/** How a home take came out, as its card and the home page show it (docs/dictation.md §36): carried
 *  out, carried out in part (some targets failed), waiting for the user's answer
 *  (`continue_conversation`), or not carried out. */
export type HomeOutcome = "done" | "partial" | "asking" | "failed";

export function homeAnswerOutcome(answer: HomeAnswer): HomeOutcome {
  if (homeAnswerFailed(answer)) return "failed";
  if (answer.continue_conversation) return "asking";
  return answer.failed.length > 0 ? "partial" : "done";
}
