import { mkdir, readFile, writeFile } from "node:fs/promises";
import { parse } from "yaml";
import { normalizeAreas, passesScreening } from "./lib/areas.mjs";
import {
  buildPublicUrl,
  fetchSubsidiesByKeyword,
  fetchSubsidyDetail
} from "./lib/jgrants.mjs";

import { validPreviousJgrants } from "./lib/classification.mjs";
import { inspectOfficialUrl } from "./lib/url.mjs";

const ROOT = new URL("../", import.meta.url);
const CONFIG_PATH = new URL("config/sources.yaml", ROOT);
const DATA_PATH = new URL("data/subsidies.json", ROOT);
const META_PATH = new URL("data/meta.json", ROOT);
const CACHE_DIR = new URL(".cache/", ROOT);
const COLLECTED_PATH = new URL(".cache/collected.json", ROOT);

const readJson = async (url, fallback) => {
  try {
    return JSON.parse(await readFile(url, "utf8"));
  } catch {
    return fallback;
  }
};

const dateOnly = (value) => {
  if (!value) return null;
  const match = String(value).match(/^\d{4}-\d{2}-\d{2}/);
  return match?.[0] ?? null;
};

const asText = (value, fallback) => {
  if (Array.isArray(value)) {
    const text = value.filter(Boolean).join("、").trim();
    return text || fallback;
  }
  const text = String(value ?? "").trim();
  return text || fallback;
};

const asAmount = (value) => {
  if (value === null || value === undefined || value === "") return null;
  const numeric = Number(String(value).replace(/[^\d.-]/g, ""));
  return Number.isFinite(numeric) && numeric >= 0 ? Math.trunc(numeric) : null;
};

const decodeHtml = (value) =>
  value
    .replaceAll("&amp;", "&")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">");

const extractOfficialUrl = (detail) => {
  if (!detail) return null;
  const html = decodeHtml(String(detail));
  const candidates = [
    ...html.matchAll(/href\s*=\s*["'](https?:\/\/[^"'<>]+)["']/gi),
    ...html.matchAll(/(?<!["'=])(https?:\/\/[^\s<>"']+)/gi)
  ].map((match) => match[1].replace(/[),.;]+$/, ""));

  return (
    candidates.find((url) => {
      try {
        const host = new URL(url).hostname;
        return !host.endsWith("jgrants-portal.go.jp");
      } catch {
        return false;
      }
    }) ?? null
  );
};

const todayInJapan = () =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(new Date());

const config = parse(await readFile(CONFIG_PATH, "utf8"));
const source = config.sources.find(
  (item) => item.id === "jgrants" && item.type === "api" && item.enabled
);

if (!source) {
  throw new Error("有効なjGrantsソースがconfig/sources.yamlにありません");
}

const previous = await readJson(DATA_PATH, []);
const previousById = new Map(previous.map((record) => [record.id, record]));
const resultsById = new Map();
const errors = [];
let successfulKeywords = 0;
let keywordFailures = 0;

for (const keyword of source.keywords) {
  try {
    const payload = await fetchSubsidiesByKeyword(keyword, {
      apiBase: source.base_url
    });
    successfulKeywords += 1;
    for (const item of payload.result) {
      if (item?.id) resultsById.set(String(item.id), item);
    }
    console.log(`collect: "${keyword}" ${payload.result.length}件`);
  } catch (error) {
    keywordFailures += 1;
    const message = `"${keyword}": ${error.message}`;
    errors.push(message);
    console.warn(`collect: skip ${message}`);
  }
}

const today = todayInJapan();
const collected = [];
let detailFailures = 0;
let droppedOfficialUrls = 0;
// 端の空白・不可視文字を取り除いて検査。通れば正規化した値、通らなければ null（ログは ID と理由だけ・URL 本体は出さない）
const cleanOfficialUrl = (id, value) => {
  const { url, reason } = inspectOfficialUrl(value);
  if (reason) {
    droppedOfficialUrls += 1;
    console.warn(`collect: official_url を捨てました id=${id} 理由=${reason}`);
  }
  return url;
};

const screening = config.screening ?? {};
let screenedOut = 0;

for (const item of resultsById.values()) {
  const id = String(item.id);
  const old = previousById.get(id);

  // 地域スクリーニング（詳細API取得の前に落として無駄な呼び出しを避ける）
  const { areas, flags: areaFlags } = normalizeAreas(
    {
      area: asText(item.target_area_search, "全国"),
      title: asText(item.title, "名称未設定")
    },
    screening
  );
  if (!passesScreening(areas, screening)) {
    screenedOut += 1;
    continue;
  }
  let officialUrl = old?.official_url ?? null;
  let catchPhrase = old?.catch ?? asText(item.subsidy_catch_phrase, "");

  if (!old) {
    try {
      const detail = await fetchSubsidyDetail(id, {
        apiBase: source.base_url
      });
      officialUrl = extractOfficialUrl(detail?.detail);
      catchPhrase = asText(
        detail?.subsidy_catch_phrase ?? item.subsidy_catch_phrase,
        ""
      );
    } catch (error) {
      detailFailures += 1;
      errors.push(`詳細 ${id}: ${error.message}`);
      console.warn(`collect: detail skip ${id}: ${error.message}`);
    }
  }

  // 正しくない official_url は捨てる（前回データ由来の値も含む）
  officialUrl = cleanOfficialUrl(id, officialUrl);

  const end = dateOnly(item.acceptance_end_datetime);
  if (!end) {
    errors.push(`${id}: 締切日がないため除外`);
    continue;
  }

  collected.push({
    id,
    title: asText(item.title, "名称未設定"),
    max_limit: asAmount(item.subsidy_max_limit),
    area: asText(item.target_area_search, "全国"),
    areas,
    ...(areaFlags.length > 0 ? { area_flags: areaFlags } : {}),
    employees: asText(item.target_number_of_employees, "規模指定なし"),
    start: dateOnly(item.acceptance_start_datetime),
    end,
    status: old?.status ?? "open",
    source: "jgrants",
    jgrants_url: buildPublicUrl(id, source.public_base_url),
    official_url: officialUrl,
    catch: catchPhrase,
    first_seen: old?.first_seen ?? today
  });
}

// データ消失防止（致命的バグ修正）：
// 一部キーワードが失敗 or 取得が急減した場合、今回取得できなかった「前回のまだ有効なレコード」を保持してマージする。
// 全失敗時は前回を丸ごと保持。全キーワード成功かつ件数も妥当なら、今回分を正とする（締切済み・受付終了が正しく落ちる）。
const collectedIds = new Set(collected.map((record) => record.id));
const previousValid = validPreviousJgrants(previous, today);
const suddenDrop =
  previousValid.length > 0 && collected.length < previousValid.length * 0.5;

if (successfulKeywords === 0) {
  collected.push(...previousValid);
  errors.push("全キーワードの取得に失敗したため、前回データを保持しました");
} else if (keywordFailures > 0 || suddenDrop) {
  let carriedOver = 0;
  for (const record of previousValid) {
    if (!collectedIds.has(record.id)) {
      collected.push(record);
      carriedOver += 1;
    }
  }
  if (carriedOver > 0) {
    const reason =
      keywordFailures > 0
        ? `キーワード${keywordFailures}件失敗`
        : `取得急減(${collected.length - carriedOver}件<前回有効${previousValid.length}件)`;
    errors.push(`${reason}のため前回の有効データ${carriedOver}件を保持（消失防止）`);
    console.warn(`collect: carried over ${carriedOver} records (${reason})`);
  }
}

// 前回データから引き継いだ分も含め、official_url を最終検査（捨てた件数はログに出す）
for (const record of collected) {
  if (record.official_url !== undefined && record.official_url !== null) {
    record.official_url = cleanOfficialUrl(record.id, record.official_url);
  }
}
if (droppedOfficialUrls > 0) {
  console.log(`collect: 正しくない official_url を${droppedOfficialUrls}件捨てました（null にしました）`);
}

await mkdir(CACHE_DIR, { recursive: true });
await writeFile(COLLECTED_PATH, `${JSON.stringify(collected, null, 2)}\n`);

if (screenedOut > 0) {
  console.log(`collect: 地域スクリーニングで${screenedOut}件を除外`);
}

const status =
  successfulKeywords === 0
    ? "failed"
    : errors.length > 0 || detailFailures > 0
      ? "partial"
      : "ok";

await writeFile(
  META_PATH,
  `${JSON.stringify(
    {
      last_sweep: new Date().toISOString(),
      status,
      count: collected.length,
      errors
    },
    null,
    2
  )}\n`
);

console.log(
  `collect: ${collected.length}件を収集（重複排除後）、status=${status}`
);
