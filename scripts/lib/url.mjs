// official_url を、公開前の validate（schema の format: uri）と同じ Ajv の検査で絞る。
// 2026-11-03〜 validate が止まった原因: jGrants の URL 末尾にゼロ幅スペース(U+200B)が付いていた。
// 前後の空白・不可視文字は取り除いて残し、中の文字は消さない。通らないものは捨てる（null）。
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";

const ajv = new Ajv2020({ strict: true });
addFormats(ajv);
const isUri = ajv.compile({ type: "string", format: "uri" });

// 端に付いた空白と不可視文字（ZWSP/ZWNJ/ZWJ/WORD JOINER/BOM/ソフトハイフン/方向制御 など）
const EDGE = "[\\s\\u00AD\\u180E\\u200B-\\u200F\\u202A-\\u202E\\u2060-\\u2064\\uFEFF]+";
const EDGE_RE = new RegExp(`^${EDGE}|${EDGE}$`, "gu");

/** { url: 残す値 or null, reason: 捨てた理由 or null }。URL 本体は理由に含めない */
export const inspectOfficialUrl = (value) => {
  if (value === null || value === undefined || value === "") return { url: null, reason: null };
  if (typeof value !== "string") return { url: null, reason: "文字列でない" };
  const cleaned = value.replace(EDGE_RE, "");
  if (cleaned === "") return { url: null, reason: "空白・不可視文字のみ" };
  if (!isUri(cleaned)) return { url: null, reason: "uri 形式でない" };
  let protocol;
  try {
    protocol = new URL(cleaned).protocol;
  } catch {
    return { url: null, reason: "URL として読めない" };
  }
  if (protocol !== "http:" && protocol !== "https:") return { url: null, reason: "http/https でない" };
  return { url: cleaned, reason: null };
};

export const sanitizeOfficialUrl = (value) => inspectOfficialUrl(value).url;
