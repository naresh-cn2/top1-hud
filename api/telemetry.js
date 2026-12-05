const NOTION_API = "https://api.notion.com/v1";
const NOTION_VERSION = "2022-06-28";

const TOTAL_DAYS = 4200;
const TOTAL_WEEKS = 600;
const TOTAL_MONTHS = 150;
const TOTAL_PHASES = 25;
const TOTAL_LEVELS = 5;

const LEVELS = [
  { num: 1, name: "Beginner" },
  { num: 2, name: "Intermediate" },
  { num: 3, name: "Advanced" },
  { num: 4, name: "Professional" },
  { num: 5, name: "Top 1 Mastery" }
];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function notionFetchWithRetry(path, token, options = {}, attempt = 0) {
  await sleep(350);
  const res = await fetch(`${NOTION_API}${path}`, {
    method: options.method || "GET",
    headers: {
      Authorization: `Bearer ${token}`,
      "Notion-Version": NOTION_VERSION,
      "Content-Type": "application/json"
    },
    body: options.body ? JSON.stringify(options.body) : undefined
  });

  if (res.status === 429 && attempt < 3) {
    const retryAfterSec = parseFloat(res.headers.get("retry-after") || "1");
    await sleep(Math.max(500, retryAfterSec * 1000));
    return notionFetchWithRetry(path, token, options, attempt + 1);
  }

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Notion API ${res.status}: ${text.slice(0, 160)}`);
  }
  return res.json();
}

function extractTitle(page) {
  const props = page.properties || {};
  for (const key of Object.keys(props)) {
    const prop = props[key];
    if (prop && prop.type === "title" && Array.isArray(prop.title)) {
      return prop.title.map((t) => t.plain_text).join("") || "Untitled";
    }
  }
  return "Untitled";
}

function extractNum(title, regex) {
  const m = String(title).match(regex);
  return m ? parseInt(m[1], 10) : null;
}

function hasAnyCheckedBox(row) {
  const props = row.properties || {};
  for (const key of Object.keys(props)) {
    const p = props[key];
    if (p && p.type === "checkbox" && p.checkbox === true) return true;
  }
  return false;
}

function getTitlePropertyName(db) {
  const props = (db && db.properties) || {};
  for (const key of Object.keys(props)) {
    if (props[key] && props[key].type === "title") return key;
  }
  return null;
}

const ROOT_PAGE_ID = "429ac4d241848177a234ef8cf061ff3f";

function getCheckboxPropertyNames(db) {
  const props = (db && db.properties) || {};
  return Object.keys(props).filter((k) => props[k] && props[k].type === "checkbox");
}

async function queryDatabaseCheckedOnly(db, token) {
  const checkboxNames = getCheckboxPropertyNames(db);
  const all = [];
  let cursor = undefined;
  let hasMore = true;

  while (hasMore) {
    const body = { page_size: 100 };
    if (checkboxNames.length > 0 && checkboxNames.length <= 100) {
      body.filter = {
        or: checkboxNames.map((name) => ({
          property: name,
          checkbox: { equals: true }
        }))
      };
    }
    if (cursor) body.start_cursor = cursor;

    const res = await notionFetchWithRetry(`/databases/${db.id}/query`, token, {
      method: "POST",
      body
    });
    const batch = res.results || [];
    all.push(...batch);
    hasMore = Boolean(res.has_more && res.next_cursor);
    cursor = res.next_cursor;
  }
  return all;
}

const TRACKER_DATABASES_ID = "427ac4d24184801fae2cf146348867f1";

async function discoverWorkspace(token) {
  const [trackerChildren, rootPage] = await Promise.all([
    notionFetchWithRetry(`/blocks/${TRACKER_DATABASES_ID}/children?page_size=100`, token).catch(() => ({ results: [] })),
    notionFetchWithRetry(`/pages/${ROOT_PAGE_ID}`, token).catch(() => null)
  ]);

  const dbIds = [];
  for (const b of trackerChildren.results || []) {
    if (b.type === "child_database") dbIds.push(b.id);
  }

  // Fallback to database search only if Tracker Databases children returned none
  const databases = [];
  if (dbIds.length > 0) {
    for (const id of dbIds) {
      const db = await notionFetchWithRetry(`/databases/${id}`, token).catch(() => null);
      if (db) databases.push(db);
    }
  } else {
    const dbSearch = await notionFetchWithRetry("/search", token, {
      method: "POST",
      body: { filter: { value: "database", property: "object" }, page_size: 100 }
    });
    for (const r of dbSearch.results || []) {
      if (r.object === "database") databases.push(r);
    }
  }

  return {
    databases,
    pages: rootPage && rootPage.id ? [rootPage] : []
  };
}

function normalizePropName(key) {
  return String(key).replace(/[✓?]/g, "").replace(/\s+/g, " ").trim();
}

function extractDayCheckboxes(page) {
  const props = page.properties || {};
  const days = new Array(7).fill(null);
  for (const key of Object.keys(props)) {
    const p = props[key];
    if (!p || p.type !== "checkbox") continue;
    const norm = normalizePropName(key);
    const m = norm.match(/^Day\s*([1-7])$/i);
    if (m) days[parseInt(m[1], 10) - 1] = Boolean(p.checkbox);
  }
  return days;
}

function extractDoneCheckbox(page) {
  const props = page.properties || {};
  for (const key of Object.keys(props)) {
    const p = props[key];
    if (!p || p.type !== "checkbox") continue;
    const norm = normalizePropName(key);
    if (/^(done|completed)$/i.test(norm)) return Boolean(p.checkbox);
  }
  return null;
}

function findCulpritRanges(arr, prefix, padLen) {
  const fmt = (n) => (padLen ? String(n).padStart(padLen, "0") : String(n));
  let firstGapIdx = -1;
  for (let i = 0; i < arr.length; i++) {
    if (!arr[i]) {
      firstGapIdx = i;
      break;
    }
  }
  if (firstGapIdx === -1) return "";

  const ranges = [];
  let start = -1;
  for (let i = firstGapIdx + 1; i < arr.length; i++) {
    if (arr[i]) {
      if (start === -1) start = i + 1;
    } else if (start !== -1) {
      ranges.push(start === i ? `${prefix} ${fmt(start)}` : `${prefix} ${fmt(start)}–${fmt(i)}`);
      start = -1;
    }
  }
  if (start !== -1) {
    ranges.push(start === arr.length ? `${prefix} ${fmt(start)}` : `${prefix} ${fmt(start)}–${fmt(arr.length)}`);
  }
  return ranges.join(", ");
}

function buildTierLifecycleFromArray(arr, prefix, padLen) {
  const totalCount = arr.length;
  let completed = 0;
  let maxChecked = 0;
  for (let i = 0; i < totalCount; i++) {
    if (arr[i]) {
      completed++;
      maxChecked = i + 1;
    }
  }
  const activeNum = maxChecked < totalCount ? maxChecked + 1 : null;
  const upcomingNum = activeNum && activeNum < totalCount ? activeNum + 1 : null;
  const lockedCount = upcomingNum ? totalCount - upcomingNum : 0;
  const fmt = (n) => (padLen ? String(n).padStart(padLen, "0") : String(n));

  return {
    total: totalCount,
    completed,
    culprits: findCulpritRanges(arr, prefix, padLen),
    active: activeNum ? `${prefix} ${fmt(activeNum)}` : "Complete",
    activeNum,
    upcoming: upcomingNum ? `${prefix} ${fmt(upcomingNum)}` : "None",
    upcomingNum,
    lockedCount,
    lockedRange: lockedCount > 0 ? `${prefix} ${fmt(upcomingNum + 1)}–${fmt(totalCount)}` : "None"
  };
}

function buildPayload({ connected, reason, globalLevels, globalPhases, globalMonths, globalWeeks, globalDays, streak, navigator, _debug }) {
  const levelsArr = globalLevels || new Array(TOTAL_LEVELS).fill(false);
  const phasesArr = globalPhases || new Array(TOTAL_PHASES).fill(false);
  const monthsArr = globalMonths || new Array(TOTAL_MONTHS).fill(false);
  const weeksArr = globalWeeks || new Array(TOTAL_WEEKS).fill(false);
  const daysArr = globalDays || new Array(TOTAL_DAYS).fill(false);

  const levels = buildTierLifecycleFromArray(levelsArr, "Level", 0);
  const phases = buildTierLifecycleFromArray(phasesArr, "Phase", 2);
  const months = buildTierLifecycleFromArray(monthsArr, "Month", 2);
  const weeks = buildTierLifecycleFromArray(weeksArr, "Week", 3);
  const days = buildTierLifecycleFromArray(daysArr, "Day", 0);

  const doneDays = days.completed;
  const pct = (doneDays / TOTAL_DAYS) * 100;
  const anyTierOutOfSequence = Boolean(
    levels.culprits || phases.culprits || months.culprits || weeks.culprits || days.culprits
  );

  return {
    connected,
    reason: reason || null,
    doneDays,
    totalDays: TOTAL_DAYS,
    pct: Number(pct.toFixed(2)),
    streak: anyTierOutOfSequence ? 0 : (streak ?? 0),
    activeCoordinates: `${levels.active} • ${phases.active} • ${months.active} • ${weeks.active}`,
    tiers: { days, weeks, months, phases, levels },
    navigator: navigator || { levels: {}, phases: {}, months: {}, weeks: {}, days: {}, pillars: [] },
    _debug: _debug || null
  };
}

const CACHE_TTL_MS = 4000;
let cachedPayload = null;
let cachedAt = 0;
let inFlightPromise = null;

const tableLinksCache = new Map();

async function extractMentionLinksFromPage(pageId, token) {
  if (!pageId) return [];
  const cleanId = pageId.replace(/-/g, "");
  if (tableLinksCache.has(cleanId)) return tableLinksCache.get(cleanId);

  const links = [];
  const res = await notionFetchWithRetry(`/blocks/${pageId}/children?page_size=100`, token).catch(() => ({ results: [] }));
  for (const b of res.results || []) {
    if (b.type === "link_to_page" && b.link_to_page && b.link_to_page.page_id) {
      const pid = b.link_to_page.page_id;
      links.push({ id: pid, title: "", url: `https://www.notion.so/${pid.replace(/-/g, "")}` });
    } else if (b.type === "child_page" && b.child_page) {
      links.push({ id: b.id, title: b.child_page.title || "", url: `https://www.notion.so/${b.id.replace(/-/g, "")}` });
    } else if (b.type === "child_database") {
      const dbRes = await notionFetchWithRetry(`/databases/${b.id}/query`, token, {
        method: "POST",
        body: { page_size: 100 }
      }).catch(() => ({ results: [] }));
      for (const row of dbRes.results || []) {
        links.push({ id: row.id, title: extractTitle(row), url: `https://www.notion.so/${row.id.replace(/-/g, "")}` });
      }
    } else if (b.type === "table") {
      const tRes = await notionFetchWithRetry(`/blocks/${b.id}/children?page_size=100`, token).catch(() => ({ results: [] }));
      for (const row of tRes.results || []) {
        if (row.type === "table_row" && row.table_row && Array.isArray(row.table_row.cells)) {
          for (const cell of row.table_row.cells) {
            for (const rt of cell) {
              if (rt.type === "mention" && rt.mention && rt.mention.type === "page" && rt.mention.page && rt.mention.page.id) {
                const pid = rt.mention.page.id;
                links.push({ id: pid, title: rt.plain_text || "", url: `https://www.notion.so/${pid.replace(/-/g, "")}` });
              }
            }
          }
        }
      }
    } else if (b[b.type] && Array.isArray(b[b.type].rich_text)) {
      for (const rt of b[b.type].rich_text) {
        if (rt.type === "mention" && rt.mention && rt.mention.type === "page" && rt.mention.page && rt.mention.page.id) {
          const pid = rt.mention.page.id;
          links.push({ id: pid, title: rt.plain_text || "", url: `https://www.notion.so/${pid.replace(/-/g, "")}` });
        }
      }
    }
  }
  tableLinksCache.set(cleanId, links);
  return links;
}

function findExactByNumber(links, prefix, targetNum) {
  const shortMap = { Level: "L", Phase: "P", Month: "M", Week: "W", Day: "D" };
  const short = shortMap[prefix];
  const reFull = new RegExp(`\\b${prefix}\\s*0*(\\d+)\\b`, "i");
  const reShort = short ? new RegExp(`\\b${short}0*(\\d+)\\b`, "i") : null;
  const hit = links.find((l) => {
    const t = String(l.title || "").trim();
    const ms = reShort ? t.match(reShort) : null;
    if (ms && parseInt(ms[1], 10) === Number(targetNum)) return true;
    const mf = t.match(reFull);
    return mf && parseInt(mf[1], 10) === Number(targetNum);
  });
  if (hit) return hit;
  // Local-index fallback for Phase (1..5), Month (1..6), Week (1..4), Day (1..7), Pillar (1..3)
  const modMap = { Phase: 5, Month: 6, Week: 4, Day: 7, Pillar: 3 };
  const mod = modMap[prefix];
  if (mod && links.length >= mod) {
    const localIdx = ((Number(targetNum) - 1) % mod);
    return links[localIdx] || null;
  }
  return null;
}

const resolvedNodeCache = new Map();

async function resolveByTableChain(openTier, idx, pillarNum, token) {
  const cacheKey = openTier === "PILLAR" ? `PILLAR:${idx}:${pillarNum}` : `${openTier}:${idx}`;
  if (resolvedNodeCache.has(cacheKey)) return resolvedNodeCache.get(cacheKey);

  // Fast 1-call direct database lookup for L, P, M, W, D, and PILLAR
  const lvlIndex = Math.ceil(idx / (openTier === "W" ? 120 : 840)) - 1;
  const fastDbMap = {
    L: { db: "427ac4d2418481fab0eef2f73f7363d4", prop: "Control", prefix: `Level ${idx}`, localPrefix: null, pick: 0, preferNonArchived: true },
    P: { db: "41aac4d2418481bb80b3cf3f8ceb58d1", prop: "Phase", prefix: `P${String(idx).padStart(2, "0")}`, localPrefix: null, pick: 0 },
    M: { db: "41aac4d2418481d3a55af4e58ceab9df", prop: "Month", prefix: `M${String(idx).padStart(3, "0")}`, localPrefix: null, pick: 0 },
    W: { db: "41aac4d241848147ad9fc5a2149b24e5", prop: "Week", prefix: `W${String(idx).padStart(3, "0")}`, localPrefix: `W${String(((idx - 1) % 120) + 1).padStart(3, "0")}`, pick: lvlIndex },
    D: { db: "41aac4d2418481af99b4fb825ea0fb65", prop: "Day", prefix: `D${String(idx).padStart(4, "0")}`, localPrefix: `D${String(((idx - 1) % 840) + 1).padStart(4, "0")}`, pick: lvlIndex }
  };
  if (openTier === "PILLAR") {
    const pDbs = {
      1: { db: "41aac4d2418481fc8bb9c94ce8f0c6dc", prop: "Pillar 1 Day" },
      2: { db: "41aac4d2418481dba6d9e6a4eca04452", prop: "Pillar 2 Day" },
      3: { db: "41aac4d241848165b216dae24b488964", prop: "Pillar 3 Day" }
    };
    const pCfg = pDbs[pillarNum] || pDbs[1];
    const gPref = `D${String(idx).padStart(4, "0")}`;
    const lPref = `D${String(((idx - 1) % 840) + 1).padStart(4, "0")}`;
    let qRes = await notionFetchWithRetry(`/databases/${pCfg.db}/query`, token, {
      method: "POST",
      body: { page_size: 5, filter: { property: pCfg.prop, title: { contains: gPref } } }
    }).catch(() => ({ results: [] }));
    let hit = (qRes.results || [])[0];
    if (!hit) {
      qRes = await notionFetchWithRetry(`/databases/${pCfg.db}/query`, token, {
        method: "POST",
        body: { page_size: 10, filter: { property: pCfg.prop, title: { contains: lPref } } }
      }).catch(() => ({ results: [] }));
      let list = qRes.results || [];
      if (!list.length) {
        const dayFallback = `Day ${String(((idx - 1) % 840) + 1).padStart(3, "0")}`;
        qRes = await notionFetchWithRetry(`/databases/${pCfg.db}/query`, token, {
          method: "POST",
          body: { page_size: 10, filter: { property: pCfg.prop, title: { contains: dayFallback } } }
        }).catch(() => ({ results: [] }));
        list = qRes.results || [];
      }
      hit = list[lvlIndex] || list[0];
    }
    if (hit) {
      const result = { id: hit.id, title: extractTitle(hit), url: `https://www.notion.so/${hit.id.replace(/-/g, "")}` };
      resolvedNodeCache.set(cacheKey, result);
      return result;
    }
  }
  if (fastDbMap[openTier]) {
    const cfg = fastDbMap[openTier];
    let qRes = await notionFetchWithRetry(`/databases/${cfg.db}/query`, token, {
      method: "POST",
      body: { page_size: 10, filter: { property: cfg.prop, title: { contains: cfg.prefix } } }
    }).catch(() => ({ results: [] }));
    let list = qRes.results || [];
    if (cfg.preferNonArchived && list.length > 1) {
      list = list.filter((r) => !/archived/i.test(extractTitle(r))).concat(list.filter((r) => /archived/i.test(extractTitle(r))));
    }
    let hit = list[0];
    if (!hit && cfg.localPrefix) {
      qRes = await notionFetchWithRetry(`/databases/${cfg.db}/query`, token, {
        method: "POST",
        body: { page_size: 10, filter: { property: cfg.prop, title: { contains: cfg.localPrefix } } }
      }).catch(() => ({ results: [] }));
      const lList = qRes.results || [];
      hit = lList[cfg.pick] || lList[0];
    }
    if (hit) {
      const result = { id: hit.id, title: extractTitle(hit), url: `https://www.notion.so/${hit.id.replace(/-/g, "")}` };
      resolvedNodeCache.set(cacheKey, result);
      return result;
    }
  }

  const rootLinks = await extractMentionLinksFromPage(ROOT_PAGE_ID, token);
  const lvlNum =
    openTier === "L" ? idx :
    openTier === "P" ? Math.ceil(idx / 5) :
    openTier === "M" ? Math.ceil(idx / 30) :
    openTier === "W" ? Math.ceil(idx / 120) :
    Math.ceil(idx / 840);
  const lvlLink = findExactByNumber(rootLinks, "Level", lvlNum);
  if (openTier === "L") return lvlLink;
  if (!lvlLink) return null;

  const phaseNum =
    openTier === "P" ? idx :
    openTier === "M" ? Math.ceil(idx / 6) :
    openTier === "W" ? Math.ceil(idx / 24) :
    Math.ceil(idx / 168);
  const lvlChildren = await extractMentionLinksFromPage(lvlLink.id, token);
  const phaseLink = findExactByNumber(lvlChildren, "Phase", phaseNum);
  if (openTier === "P") return phaseLink;
  if (!phaseLink) return null;

  const monthNum =
    openTier === "M" ? idx :
    openTier === "W" ? Math.ceil(idx / 4) :
    Math.ceil(idx / 28);
  const phaseChildren = await extractMentionLinksFromPage(phaseLink.id, token);
  const monthLink = findExactByNumber(phaseChildren, "Month", monthNum);
  if (openTier === "M") return monthLink;
  if (!monthLink) return null;

  const weekNum = openTier === "W" ? idx : Math.ceil(idx / 7);
  const monthChildren = await extractMentionLinksFromPage(monthLink.id, token);
  const weekLink = findExactByNumber(monthChildren, "Week", weekNum);
  if (openTier === "W") return weekLink;
  if (!weekLink) return null;

  const weekChildren = await extractMentionLinksFromPage(weekLink.id, token);
  const dayLink = findExactByNumber(weekChildren, "Day", idx);
  if (openTier === "D") return dayLink;
  if (!dayLink) return null;

  if (openTier === "PILLAR") {
    const dayChildren = await extractMentionLinksFromPage(dayLink.id, token);
    const pillarLink = findExactByNumber(dayChildren, "Pillar", pillarNum);
    const result = pillarLink || dayLink;
    if (result) resolvedNodeCache.set(cacheKey, result);
    return result;
  }
  return null;
}

module.exports = async function handler(req, res) {
  const token = process.env.NOTION_TOKEN;
  if (!token) {
    res.setHeader("Cache-Control", "no-store");
    return res.status(400).json({
      ...buildPayload({
        connected: false,
        reason: "Awaiting NOTION_TOKEN environment variable"
      }),
      error: "Missing NOTION_TOKEN"
    });
  }

  // Handle POST checkbox toggle
  if (req.method === "POST") {
    res.setHeader("Cache-Control", "no-store");
    try {
      const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {};
      if (body.action === "toggle" && body.pageId && body.propName) {
        await notionFetchWithRetry(`/pages/${body.pageId}`, token, {
          method: "PATCH",
          body: {
            properties: {
              [body.propName]: { checkbox: Boolean(body.checked) }
            }
          }
        });
        cachedPayload = null;
        cachedAt = 0;
        return res.status(200).json({
          ok: true,
          pageId: body.pageId,
          propName: body.propName,
          checked: Boolean(body.checked)
        });
      }
      if (body.action === "saveNote" && body.pageId) {
        const noteText = String(body.noteText || "");
        const existing = await notionFetchWithRetry(`/blocks/${body.pageId}/children?page_size=100`, token).catch(() => ({ results: [] }));
        for (const b of existing.results || []) {
          if (b.type === "paragraph") {
            await notionFetchWithRetry(`/blocks/${b.id}`, token, { method: "DELETE" }).catch(() => null);
          }
        }
        const chunks = [];
        for (let i = 0; i < noteText.length; i += 1900) {
          chunks.push(noteText.slice(i, i + 1900));
        }
        if (chunks.length > 0) {
          await notionFetchWithRetry(`/blocks/${body.pageId}/children`, token, {
            method: "PATCH",
            body: {
              children: chunks.map((chunk) => ({
                object: "block",
                type: "paragraph",
                paragraph: {
                  rich_text: [{ type: "text", text: { content: chunk } }]
                }
              }))
            }
          });
        }
        return res.status(200).json({ ok: true });
      }
      return res.status(400).json({ ok: false, error: "Invalid action payload" });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err.message || "Toggle failed" });
    }
  }

function scoreRow(row, preferredRelatedId) {
  let score = 0;
  const props = row.properties || {};
  const title = extractTitle(row);
  if (title.length > 10) score += Math.min(30, title.length - 10);

  for (const key of Object.keys(props)) {
    const p = props[key];
    if (!p) continue;
    if ((p.type === "status" && p.status && !/locked/i.test(p.status.name)) ||
        (p.type === "select" && p.select && !/locked/i.test(p.select.name))) {
      score += 100;
    } else if (p.type === "relation" && Array.isArray(p.relation) && p.relation.length > 0) {
      score += 50;
      if (preferredRelatedId && p.relation.some((r) => r.id.replace(/-/g, "") === preferredRelatedId)) {
        score += 200;
      }
    } else if (p.type === "checkbox" && p.checkbox === true) {
      score += 20;
    }
  }
  return score;
}

function getNumberProp(row, nameRegex) {
  const props = row.properties || {};
  for (const key of Object.keys(props)) {
    const p = props[key];
    if (p && p.type === "number" && typeof p.number === "number" && nameRegex.test(key)) {
      return p.number;
    }
  }
  return null;
}

async function extractChildTableLinks(pageId, token) {
  if (!pageId) return [];
  const cleanId = pageId.replace(/-/g, "");
  if (tableLinksCache.has(cleanId)) return tableLinksCache.get(cleanId);

  const res = await notionFetchWithRetry(`/blocks/${pageId}/children?page_size=100`, token).catch(() => ({ results: [] }));
  const tableBlock = (res.results || []).find((b) => b.type === "table");
  if (!tableBlock) {
    tableLinksCache.set(cleanId, []);
    return [];
  }

  const tRes = await notionFetchWithRetry(`/blocks/${tableBlock.id}/children?page_size=100`, token).catch(() => ({ results: [] }));
  const rows = tRes.results || [];
  const dataRows = rows.slice(1);

  const ids = [];
  for (const row of dataRows) {
    if (row.type !== "table_row" || !row.table_row || !Array.isArray(row.table_row.cells)) continue;
    let foundId = null;
    for (const cell of row.table_row.cells) {
      for (const rt of cell) {
        if (rt.type === "mention" && rt.mention && rt.mention.type === "page" && rt.mention.page && rt.mention.page.id) {
          foundId = rt.mention.page.id.replace(/-/g, "");
          break;
        }
        if (rt.href) {
          const hm = rt.href.match(/([0-9a-fA-F]{32})/);
          if (hm) {
            foundId = hm[1];
            break;
          }
        }
      }
      if (foundId) break;
    }
    if (foundId) ids.push(foundId);
  }

  tableLinksCache.set(cleanId, ids);
  return ids;
}

  // Handle GET /api/telemetry?dayLinks=<dayNum> (instant 2-hop lookup for 1 Day + its 3 Pillars)
  const dayLinksParam = (req.query && req.query.dayLinks) || null;
  if (dayLinksParam) {
    res.setHeader("Cache-Control", "public, s-maxage=86400, stale-while-revalidate=604800");
    try {
      const dayNum = parseInt(dayLinksParam, 10);
      const weekNum = Math.ceil(dayNum / 7);
      const daySlotInWeek = (dayNum - 1) % 7;

      const lvlNum = Math.ceil(weekNum / 120);
      const lvlSlot = (lvlNum - 1) % 5;
      const phsNum = Math.ceil(weekNum / 24);
      const phsSlot = (phsNum - 1) % 5;
      const monNum = Math.ceil(weekNum / 4);
      const monSlot = (monNum - 1) % 6;
      const wkSlot = (weekNum - 1) % 4;

      const lvlIds = await extractChildTableLinks(ROOT_PAGE_ID, token);
      const lvlId = lvlIds[lvlSlot];
      const phsIds = lvlId ? await extractChildTableLinks(lvlId, token) : [];
      const phsId = phsIds[phsSlot];
      const monIds = phsId ? await extractChildTableLinks(phsId, token) : [];
      const monId = monIds[monSlot];
      const wkIds = monId ? await extractChildTableLinks(monId, token) : [];
      const weekPageId = wkIds[wkSlot];

      const dayIds = weekPageId ? await extractChildTableLinks(weekPageId, token) : [];
      const dayId = dayIds[daySlotInWeek] || null;
      const pillarIds = dayId ? await extractChildTableLinks(dayId, token) : [];

      const pillars = {};
      if (pillarIds[0]) pillars["1"] = pillarIds[0];
      else if (dayId) pillars["1"] = dayId;
      if (pillarIds[1]) pillars["2"] = pillarIds[1];
      else if (dayId) pillars["2"] = dayId;
      if (pillarIds[2]) pillars["3"] = pillarIds[2];
      else if (dayId) pillars["3"] = dayId;

      return res.status(200).json({ dayNum, dayId, pillars });
    } catch (err) {
      return res.status(500).json({ error: err.message || "Failed to load day links" });
    }
  }

  // Handle GET /api/telemetry?resolve=<tier>&num=<globalNum> (sub-second on-demand path resolver)
  const resolveTier = (req.query && req.query.resolve) || null;
  if (resolveTier) {
    res.setHeader("Cache-Control", "public, s-maxage=86400, stale-while-revalidate=604800");
    try {
      const num = parseInt(req.query.num || "1", 10);
      const lvlIds = await extractChildTableLinks(ROOT_PAGE_ID, token);
      let targetId = null;

      if (resolveTier === "L") {
        targetId = lvlIds[num - 1] || null;
      } else if (resolveTier === "P") {
        const lvl = Math.ceil(num / 5);
        const pSlot = (num - 1) % 5;
        const pIds = lvlIds[lvl - 1] ? await extractChildTableLinks(lvlIds[lvl - 1], token) : [];
        targetId = pIds[pSlot] || null;
      } else if (resolveTier === "M") {
        const lvl = Math.ceil(num / 30);
        const remM = (num - 1) % 30;
        const pSlot = Math.floor(remM / 6);
        const mSlot = remM % 6;
        const pIds = lvlIds[lvl - 1] ? await extractChildTableLinks(lvlIds[lvl - 1], token) : [];
        const mIds = pIds[pSlot] ? await extractChildTableLinks(pIds[pSlot], token) : [];
        targetId = mIds[mSlot] || null;
      } else if (resolveTier === "W") {
        const lvl = Math.ceil(num / 120);
        const remW = (num - 1) % 120;
        const pSlot = Math.floor(remW / 24);
        const remM = remW % 24;
        const mSlot = Math.floor(remM / 4);
        const wSlot = remM % 4;
        const pIds = lvlIds[lvl - 1] ? await extractChildTableLinks(lvlIds[lvl - 1], token) : [];
        const mIds = pIds[pSlot] ? await extractChildTableLinks(pIds[pSlot], token) : [];
        const wIds = mIds[mSlot] ? await extractChildTableLinks(mIds[mSlot], token) : [];
        targetId = wIds[wSlot] || null;
      } else if (resolveTier === "D") {
        const lvl = Math.ceil(num / 840);
        const remD = (num - 1) % 840;
        const pSlot = Math.floor(remD / 168);
        const remP = remD % 168;
        const mSlot = Math.floor(remP / 28);
        const remM = remP % 28;
        const wSlot = Math.floor(remM / 7);
        const dSlot = remM % 7;
        const pIds = lvlIds[lvl - 1] ? await extractChildTableLinks(lvlIds[lvl - 1], token) : [];
        const mIds = pIds[pSlot] ? await extractChildTableLinks(pIds[pSlot], token) : [];
        const wIds = mIds[mSlot] ? await extractChildTableLinks(mIds[mSlot], token) : [];
        const dIds = wIds[wSlot] ? await extractChildTableLinks(wIds[wSlot], token) : [];
        targetId = dIds[dSlot] || null;
      }

      if (targetId) {
        return res.status(200).json({ id: targetId, url: `https://www.notion.so/${targetId}` });
      }
      return res.status(404).json({ error: "Not found" });
    } catch (err) {
      return res.status(500).json({ error: err.message || "Resolve failed" });
    }
  }

  // Handle GET /api/telemetry?links=1 (ultra-fast ~300ms fetch for L 1..5 only)
  if (req.query && req.query.links === "1") {
    res.setHeader("Cache-Control", "public, s-maxage=86400, stale-while-revalidate=604800");
    try {
      const L = {};
      const lvlIds = await extractChildTableLinks(ROOT_PAGE_ID, token);
      lvlIds.slice(0, 5).forEach((id, i) => { L[i + 1] = id; });
      return res.status(200).json({ L, P: {}, M: {}, W: {}, D: {}, PILLAR: {} });
    } catch (err) {
      return res.status(500).json({ error: err.message || "Failed to build links map" });
    }
  }

  // Handle GET /api/telemetry?openTier=<tier>&index=<num>&pillar=<pNum>
  const openTier = (req.query && req.query.openTier) || null;
  if (openTier) {
    res.setHeader("Cache-Control", "no-store");
    const isJson = req.query && req.query.format === "json";
    const sendTarget = (url) => (isJson ? res.status(200).json({ url }) : res.redirect(302, url));
    const fallbackRootUrl = `https://www.notion.so/${ROOT_PAGE_ID.replace(/-/g, "")}`;
    try {
      const idx = parseInt((req.query && (req.query.day || req.query.index)) || "1", 10);
      const pillarNum = parseInt((req.query && (req.query.pillar || req.query.index)) || "0", 10);

      // 1. Check in-memory cached navigator first
      const nav = cachedPayload && cachedPayload.navigator;
      if (nav) {
        if (openTier === "L" && nav.levels && nav.levels[idx] && nav.levels[idx].url) {
          return sendTarget(nav.levels[idx].url);
        }
        if (openTier === "P" && nav.phases && nav.phases[idx] && nav.phases[idx].url) {
          return sendTarget(nav.phases[idx].url);
        }
        if (openTier === "M" && nav.months && nav.months[idx] && nav.months[idx].url) {
          return sendTarget(nav.months[idx].url);
        }
        if (openTier === "W" && nav.weeks && nav.weeks[idx] && nav.weeks[idx].url) {
          return sendTarget(nav.weeks[idx].url);
        }
        if (openTier === "D" && nav.days && nav.days[idx] && nav.days[idx].url) {
          return sendTarget(nav.days[idx].url);
        }
        if (openTier === "PILLAR") {
          const dp = nav.dayPillars && nav.dayPillars[idx] && nav.dayPillars[idx][pillarNum];
          if (dp && dp.url) return sendTarget(dp.url);
          if (nav.days && nav.days[idx] && nav.days[idx].url) {
            return sendTarget(nav.days[idx].url);
          }
        }
      }

      // 2. Walk native Notion table hierarchy links
      const chainMatch = await resolveByTableChain(openTier, idx, pillarNum, token);
      if (chainMatch && chainMatch.url) {
        resolvedNodeCache.set(openTier === "PILLAR" ? `PILLAR:${idx}:${pillarNum}` : `${openTier}:${idx}`, chainMatch);
        return sendTarget(chainMatch.url);
      }

      // 3. Live Notion search fallback
      let queryStr = "";
      if (openTier === "L") queryStr = `Level ${idx}`;
      else if (openTier === "P") queryStr = `Phase ${String(idx).padStart(2, "0")}`;
      else if (openTier === "M") queryStr = `Month ${String(idx).padStart(2, "0")}`;
      else if (openTier === "W") queryStr = `Week ${String(idx).padStart(3, "0")}`;
      else if (openTier === "D") queryStr = `Day ${String(idx).padStart(3, "0")}`;
      else if (openTier === "PILLAR") queryStr = `Day ${String(idx).padStart(3, "0")}`;

      const sRes = await notionFetchWithRetry("/search", token, {
        method: "POST",
        body: { query: queryStr, filter: { value: "page", property: "object" }, page_size: 25 }
      });
      const pages = (sRes.results || []).map((p) => ({
        id: p.id,
        title: extractTitle(p),
        url: `https://www.notion.so/${p.id.replace(/-/g, "")}`
      }));
      let match = null;
      if (openTier === "L") match = findExactByNumber(pages, "Level", idx);
      else if (openTier === "P") match = findExactByNumber(pages, "Phase", idx);
      else if (openTier === "M") match = findExactByNumber(pages, "Month", idx);
      else if (openTier === "W") match = findExactByNumber(pages, "Week", idx);
      else if (openTier === "D") match = findExactByNumber(pages, "Day", idx);
      else if (openTier === "PILLAR") {
        const dayStr = `Day ${String(idx).padStart(3, "0")}`;
        match =
          pages.find((p) => p.title.includes(dayStr) && new RegExp(`Pillar\\s*0*${pillarNum}\\b`, "i").test(p.title)) ||
          findExactByNumber(pages, "Day", idx);
      }
      if (match && match.url) {
        return sendTarget(match.url);
      }
      return sendTarget(fallbackRootUrl);
    } catch (err) {
      return sendTarget(fallbackRootUrl);
    }
  }

  // Handle GET /api/telemetry?itemId=...
  const itemId = (req.query && req.query.itemId) || null;
  if (itemId) {
    res.setHeader("Cache-Control", "no-store");
    try {
      const [page, blocksRes] = await Promise.all([
        notionFetchWithRetry(`/pages/${itemId}`, token),
        notionFetchWithRetry(`/blocks/${itemId}/children?page_size=50`, token).catch(() => ({ results: [] }))
      ]);

      const props = page.properties || {};
      const checkboxes = [];
      for (const key of Object.keys(props)) {
        const p = props[key];
        if (p && p.type === "checkbox") {
          checkboxes.push({ name: key, checked: Boolean(p.checkbox) });
        }
      }
      checkboxes.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));

      const noteParagraphs = [];
      for (const b of blocksRes.results || []) {
        if (b.type === "paragraph" && b.paragraph && Array.isArray(b.paragraph.rich_text)) {
          const text = b.paragraph.rich_text.map((t) => t.plain_text).join("");
          if (text) noteParagraphs.push(text);
        }
      }

      return res.status(200).json({
        id: page.id,
        title: extractTitle(page),
        url: page.url || `https://www.notion.so/${page.id.replace(/-/g, "")}`,
        checkboxes,
        noteText: noteParagraphs.join("\n\n")
      });
    } catch (err) {
      return res.status(500).json({ error: err.message || "Failed to load Notion item" });
    }
  }

  const isFresh = req.query && req.query.fresh === "1";
  res.setHeader(
    "Cache-Control",
    isFresh ? "no-store" : "public, s-maxage=30, stale-while-revalidate=300"
  );

  const now = Date.now();
  if (!isFresh && cachedPayload && now - cachedAt < CACHE_TTL_MS) {
    return res.status(200).json(cachedPayload);
  }

  if (inFlightPromise) {
    try {
      const payload = await inFlightPromise;
      return res.status(200).json(payload);
    } catch (err) {
      return res.status(500).json({
        ...buildPayload({
          connected: false,
          reason: err.message || "Notion sync error",
          doneDays: 0,
          streak: 0
        }),
        error: err.message || "Notion sync error"
      });
    }
  }

  inFlightPromise = (async () => {
    const { databases, pages } = await discoverWorkspace(token);

    if (databases.length === 0 && pages.length === 0) {
      return buildPayload({
        connected: false,
        reason: "No pages or databases shared with this Notion integration",
        doneDays: 0,
        streak: 0,
        _debug: { databasesFound: 0, pagesScanned: 0, checkedPropertiesSample: [] }
      });
    }

    const allPagesAndRows = [...pages];
    for (const db of databases) {
      const rows = await queryDatabaseCheckedOnly(db, token).catch(() => []);
      allPagesAndRows.push(...rows);
    }

    const globalLevels = new Array(TOTAL_LEVELS).fill(false);
    const globalPhases = new Array(TOTAL_PHASES).fill(false);
    const globalMonths = new Array(TOTAL_MONTHS).fill(false);
    const globalWeeks = new Array(TOTAL_WEEKS).fill(false);
    const globalDays = new Array(TOTAL_DAYS).fill(false);

    const checkedSample = [];
    const weeklyRows = [];
    const navLevels = {};
    const navPhases = {};
    const navMonths = {};
    const navWeeks = {};
    const navDays = {};
    const navPillars = [];
    const dayPillars = {};

    for (const item of allPagesAndRows) {
      const title = extractTitle(item);
      const props = item.properties || {};
      const levelNum = getNumberProp(item, /^level\s*number$/i) ?? extractNum(title, /\b(?:L|Level)\s*0*([1-5])\b/i);
      const weekRaw = getNumberProp(item, /^week\s*number$/i) ?? extractNum(title, /\bWeek\s*0*(\d+)\b/i);
      const monthRaw = getNumberProp(item, /^month\s*number$/i) ?? extractNum(title, /\bMonth\s*0*(\d+)\b/i);
      const phaseRaw = getNumberProp(item, /^phase\s*number$/i) ?? extractNum(title, /\bPhase\s*0*(\d+)\b/i);

      const weekNum = weekRaw && levelNum && weekRaw <= 120 ? (levelNum - 1) * 120 + weekRaw : weekRaw;
      const monthNum = monthRaw && levelNum && monthRaw <= 30 ? (levelNum - 1) * 30 + monthRaw : monthRaw;
      const phaseNum = phaseRaw && levelNum && phaseRaw <= 5 ? (levelNum - 1) * 5 + phaseRaw : phaseRaw;
      const dayNum = extractNum(title, /^day\s*0*(\d+)/i);
      const itemUrl = item.id ? `https://www.notion.so/${item.id.replace(/-/g, "")}` : item.url;

      if (levelNum && !navLevels[levelNum]) {
        navLevels[levelNum] = { index: levelNum, title, id: item.id, url: itemUrl };
      } else if (phaseNum && !navPhases[phaseNum]) {
        navPhases[phaseNum] = { index: phaseNum, title, id: item.id, url: itemUrl };
      } else if (monthNum && !navMonths[monthNum]) {
        navMonths[monthNum] = { index: monthNum, title, id: item.id, url: itemUrl };
      } else if (weekNum && !navWeeks[weekNum]) {
        navWeeks[weekNum] = { index: weekNum, title, id: item.id, url: itemUrl };
      } else if (dayNum && !navDays[dayNum]) {
        navDays[dayNum] = { index: dayNum, title, id: item.id, url: itemUrl };
      } else if (/pillar/i.test(title)) {
        const pMatch = title.match(/pillar\s*([1-3])/i);
        const dMatch = title.match(/day\s*0*(\d+)/i);
        if (pMatch && dMatch) {
          const dIdx = parseInt(dMatch[1], 10);
          const pIdx = parseInt(pMatch[1], 10);
          if (!dayPillars[dIdx]) dayPillars[dIdx] = {};
          dayPillars[dIdx][pIdx] = { index: pIdx, title, id: item.id, url: itemUrl };
        } else if (navPillars.length < 3) {
          navPillars.push({ index: navPillars.length + 1, title, id: item.id, url: itemUrl });
        }
      }

      for (const key of Object.keys(props)) {
        const p = props[key];
        if (!p || p.type !== "checkbox" || p.checkbox !== true) continue;

        const norm = normalizePropName(key);
        if (checkedSample.length < 15) checkedSample.push(`${title} -> ${key}`);

        const lm = norm.match(/^Level\s*([1-5])(?:\s*Done)?$/i);
        if (lm) {
          const idx = parseInt(lm[1], 10);
          if (idx >= 1 && idx <= TOTAL_LEVELS) globalLevels[idx - 1] = true;
          continue;
        }

        const pm = norm.match(/^Phase\s*(\d+)(?:\s*Done)?$/i);
        if (pm) {
          const pIdx = parseInt(pm[1], 10);
          const globalPhase = levelNum ? (levelNum - 1) * 5 + pIdx : pIdx;
          if (globalPhase >= 1 && globalPhase <= TOTAL_PHASES) globalPhases[globalPhase - 1] = true;
          continue;
        }

        const mm = norm.match(/^Month\s*(\d+)(?:\s*Done)?$/i);
        if (mm) {
          const mIdx = parseInt(mm[1], 10);
          const globalMonth = phaseNum ? (phaseNum - 1) * 6 + mIdx : mIdx;
          if (globalMonth >= 1 && globalMonth <= TOTAL_MONTHS) globalMonths[globalMonth - 1] = true;
          continue;
        }

        const wm = norm.match(/^Week\s*(\d+)(?:\s*Done)?$/i);
        if (wm) {
          const wIdx = parseInt(wm[1], 10);
          const globalWeek = monthNum ? (monthNum - 1) * 4 + wIdx : wIdx;
          if (globalWeek >= 1 && globalWeek <= TOTAL_WEEKS) globalWeeks[globalWeek - 1] = true;
          continue;
        }
      }

      const dayBoxes = extractDayCheckboxes(item);
      const hasDayBoxes = dayBoxes.some((v) => v !== null);
      const doneBox = extractDoneCheckbox(item);

      if (doneBox === true) {
        if (levelNum && levelNum >= 1 && levelNum <= TOTAL_LEVELS) globalLevels[levelNum - 1] = true;
        else if (phaseNum && phaseNum >= 1 && phaseNum <= TOTAL_PHASES) globalPhases[phaseNum - 1] = true;
        else if (monthNum && monthNum >= 1 && monthNum <= TOTAL_MONTHS) globalMonths[monthNum - 1] = true;
        else if (weekNum && weekNum >= 1 && weekNum <= TOTAL_WEEKS) globalWeeks[weekNum - 1] = true;
      }

      if (hasDayBoxes && weekNum) {
        weeklyRows.push({ weekNum, dayBoxes });
      }
    }

    weeklyRows.sort((a, b) => a.weekNum - b.weekNum);
    for (const w of weeklyRows) {
      for (let d = 0; d < 7; d++) {
        if (w.dayBoxes[d] === true) {
          const gDay = (w.weekNum - 1) * 7 + (d + 1);
          if (gDay >= 1 && gDay <= TOTAL_DAYS) globalDays[gDay - 1] = true;
        }
      }
    }

    let maxGlobalDay = 0;
    for (let i = TOTAL_DAYS - 1; i >= 0; i--) {
      if (globalDays[i]) {
        maxGlobalDay = i + 1;
        break;
      }
    }

    let hasGap = false;
    for (let i = 0; i < maxGlobalDay; i++) {
      if (!globalDays[i]) {
        hasGap = true;
        break;
      }
    }
    const streak = hasGap ? 0 : maxGlobalDay;

    const payload = buildPayload({
      connected: true,
      globalLevels,
      globalPhases,
      globalMonths,
      globalWeeks,
      globalDays,
      streak,
      navigator: {
        levels: navLevels,
        phases: navPhases,
        months: navMonths,
        weeks: navWeeks,
        days: navDays,
        pillars: navPillars,
        dayPillars
      },
      _debug: {
        databasesFound: databases.length,
        pagesScanned: allPagesAndRows.length,
        checkedPropertiesSample: checkedSample
      }
    });
    cachedPayload = payload;
    cachedAt = Date.now();
    return payload;
  })();

  try {
    const payload = await inFlightPromise;
    return res.status(200).json(payload);
  } catch (err) {
    return res.status(500).json({
      ...buildPayload({
        connected: false,
        reason: err.message || "Notion sync error",
        doneDays: 0,
        streak: 0
      }),
      error: err.message || "Notion sync error"
    });
  } finally {
    inFlightPromise = null;
  }
};
