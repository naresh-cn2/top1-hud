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
  const re = new RegExp(`\\b${prefix}\\s*0*(\\d+)\\b`, "i");
  return links.find((l) => {
    const m = String(l.title || "").trim().match(re);
    return m && parseInt(m[1], 10) === Number(targetNum);
  }) || null;
}

const resolvedNodeCache = new Map();

async function resolveByTableChain(openTier, idx, pillarNum, token) {
  const cacheKey = openTier === "PILLAR" ? `PILLAR:${idx}:${pillarNum}` : `${openTier}:${idx}`;
  if (resolvedNodeCache.has(cacheKey)) return resolvedNodeCache.get(cacheKey);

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

  // Handle GET /api/telemetry?dayLinks=<dayNum> (fast ~300ms lookup for 1 Day + its 3 Pillars)
  const dayLinksParam = (req.query && req.query.dayLinks) || null;
  if (dayLinksParam) {
    res.setHeader("Cache-Control", "public, s-maxage=3600, stale-while-revalidate=86400");
    try {
      const dayNum = parseInt(dayLinksParam, 10);
      const trackerChildren = await notionFetchWithRetry(`/blocks/${TRACKER_DATABASES_ID}/children?page_size=100`, token).catch(() => ({ results: [] }));
      const childDbs = (trackerChildren.results || []).filter((b) => b.type === "child_database");

      const targetDbs = [];
      for (const b of childDbs) {
        const t = (b.child_database && b.child_database.title) || "";
        if (/daily|pillar/i.test(t)) {
          targetDbs.push({ id: b.id, title: t });
        }
      }

      if (targetDbs.length === 0) {
        const dbSearch = await notionFetchWithRetry("/search", token, {
          method: "POST",
          body: { filter: { property: "object", value: "database" }, page_size: 100 }
        }).catch(() => ({ results: [] }));
        for (const db of dbSearch.results || []) {
          const t = (db.title || []).map((x) => x.plain_text).join("");
          if (/daily|pillar/i.test(t)) targetDbs.push({ id: db.id, title: t });
        }
      }

      const levelIdx = Math.ceil(dayNum / 840);
      const localDay = ((dayNum - 1) % 840) + 1;
      const dayVariants = Array.from(new Set([
        `Day ${dayNum}`,
        `Day ${String(dayNum).padStart(2, "0")}`,
        `Day ${String(dayNum).padStart(3, "0")}`,
        `Day ${String(dayNum).padStart(4, "0")}`,
        `Day ${localDay}`,
        `Day ${String(localDay).padStart(2, "0")}`,
        `Day ${String(localDay).padStart(3, "0")}`
      ]));
      const dayRegex = new RegExp(`\\bDay\\s*0*(?:${dayNum}|${localDay})\\b`, "i");

      const results = await Promise.all(
        targetDbs.map(async (db) => {
          const dbMeta = await notionFetchWithRetry(`/databases/${db.id}`, token).catch(() => null);
          const props = (dbMeta && dbMeta.properties) || {};
          const titleProp = getTitlePropertyName(dbMeta);
          const hasDayNumberProp = Object.keys(props).find(
            (k) => props[k] && props[k].type === "number" && /^day\s*number$/i.test(k.trim())
          );

          const body = { page_size: 25 };
          if (/daily/i.test(db.title) && hasDayNumberProp) {
            body.filter = {
              or: [
                { property: hasDayNumberProp, number: { equals: dayNum } },
                { property: hasDayNumberProp, number: { equals: localDay } }
              ]
            };
          } else if (titleProp) {
            body.filter = {
              or: dayVariants.map((v) => ({ property: titleProp, title: { contains: v } }))
            };
          }
          const qRes = await notionFetchWithRetry(`/databases/${db.id}/query`, token, {
            method: "POST",
            body
          }).catch(() => ({ results: [] }));
          return { dbTitle: db.title, rows: qRes.results || [] };
        })
      );

      let dayId = null;
      const dailyResult = results.find((r) => /daily/i.test(r.dbTitle));
      if (dailyResult) {
        const candidates = dailyResult.rows.filter((row) => {
          const t = extractTitle(row);
          const nProp = getNumberProp(row, /^day\s*number$/i);
          return !/archived\s*control/i.test(t) && (nProp === dayNum || nProp === localDay || dayRegex.test(t));
        });
        if (candidates.length > 0) {
          candidates.sort((a, b) => {
            const aExact = getNumberProp(a, /^day\s*number$/i) === dayNum || new RegExp(`\\bDay\\s*0*${dayNum}\\b`, "i").test(extractTitle(a)) ? 1000 : 0;
            const bExact = getNumberProp(b, /^day\s*number$/i) === dayNum || new RegExp(`\\bDay\\s*0*${dayNum}\\b`, "i").test(extractTitle(b)) ? 1000 : 0;
            const aLvl = new RegExp(`\\b(?:L|Level)\\s*0*${levelIdx}\\b`, "i").test(extractTitle(a)) ? 500 : 0;
            const bLvl = new RegExp(`\\b(?:L|Level)\\s*0*${levelIdx}\\b`, "i").test(extractTitle(b)) ? 500 : 0;
            return (bExact + bLvl + scoreRow(b, null)) - (aExact + aLvl + scoreRow(a, null));
          });
          dayId = candidates[0].id.replace(/-/g, "");
        }
      }

      const pillars = {};
      for (const r of results) {
        const pilMatch = r.dbTitle.match(/pillar\s*([1-3])/i);
        if (!pilMatch) continue;
        const candidates = r.rows.filter((row) => {
          const t = extractTitle(row);
          return !/archived\s*control/i.test(t) && dayRegex.test(t);
        });
        if (candidates.length > 0) {
          candidates.sort((a, b) => scoreRow(b, dayId) - scoreRow(a, dayId));
          pillars[pilMatch[1]] = candidates[0].id.replace(/-/g, "");
        }
      }

      if (dayId && (!pillars["1"] || !pillars["2"] || !pillars["3"])) {
        const dayChildLinks = await extractMentionLinksFromPage(dayId, token).catch(() => []);
        for (const pNum of [1, 2, 3]) {
          if (!pillars[String(pNum)]) {
            const pMatch = findExactByNumber(dayChildLinks, "Pillar", pNum);
            if (pMatch && pMatch.id) pillars[String(pNum)] = pMatch.id.replace(/-/g, "");
          }
        }
      }

      if (dayId) {
        if (!pillars["1"]) pillars["1"] = dayId;
        if (!pillars["2"]) pillars["2"] = dayId;
        if (!pillars["3"]) pillars["3"] = dayId;
      }

      return res.status(200).json({
        dayNum,
        dayId,
        pillars,
        _debug: { databasesMatched: targetDbs.length }
      });
    } catch (err) {
      return res.status(500).json({ error: err.message || "Failed to load day links" });
    }
  }

  // Handle GET /api/telemetry?links=1 (fast ~1.5s bulk fetch for L/P/M/W only)
  if (req.query && req.query.links === "1") {
    res.setHeader("Cache-Control", "public, s-maxage=3600, stale-while-revalidate=86400");
    try {
      const trackerChildren = await notionFetchWithRetry(`/blocks/${TRACKER_DATABASES_ID}/children?page_size=100`, token).catch(() => ({ results: [] }));
      let compactDbIds = (trackerChildren.results || [])
        .filter((b) => b.type === "child_database")
        .filter((b) => {
          const t = (b.child_database && b.child_database.title) || "";
          if (/level\s*progress\s*control/i.test(t)) return true;
          return !/daily|pillar|progress\s*control/i.test(t);
        })
        .map((b) => b.id);

      if (compactDbIds.length === 0) {
        const dbSearch = await notionFetchWithRetry("/search", token, {
          method: "POST",
          body: { filter: { property: "object", value: "database" }, page_size: 100 }
        }).catch(() => ({ results: [] }));
        compactDbIds = (dbSearch.results || [])
          .filter((db) => {
            const t = (db.title || []).map((x) => x.plain_text).join("");
            if (/level\s*progress\s*control/i.test(t)) return true;
            return !/daily|pillar|progress\s*control/i.test(t);
          })
          .map((db) => db.id);
      }

      const links = {
        L: {},
        P: {},
        M: {},
        W: {},
        D: {},
        PILLAR: {},
        _debug: { databasesMatched: compactDbIds.length }
      };
      const bestScores = { L: {}, P: {}, M: {}, W: {} };

      // Extract L 1..5 directly from root page links/tables
      const rootLinks = await extractMentionLinksFromPage(ROOT_PAGE_ID, token).catch(() => []);
      for (const rl of rootLinks) {
        const lvl = extractNum(rl.title, /\bLevel\s*0*(\d+)\b/i);
        if (lvl && !/archived\s*control/i.test(rl.title)) {
          links.L[lvl] = rl.id.replace(/-/g, "");
          bestScores.L[lvl] = 999;
        }
      }

      await Promise.all(
        compactDbIds.map(async (dbId) => {
          let cursor = undefined;
          let hasMore = true;
          while (hasMore) {
            const body = { page_size: 100 };
            if (cursor) body.start_cursor = cursor;
            const qRes = await notionFetchWithRetry(`/databases/${dbId}/query`, token, { method: "POST", body }).catch(() => ({ results: [] }));
            for (const row of qRes.results || []) {
              const title = extractTitle(row);
              if (/archived\s*control/i.test(title)) continue;

              let cleanId = row.id.replace(/-/g, "");
              const props = row.properties || {};
              for (const k of Object.keys(props)) {
                const p = props[k];
                if (p && p.type === "relation" && /^page$/i.test(k.trim()) && Array.isArray(p.relation) && p.relation[0]) {
                  cleanId = p.relation[0].id.replace(/-/g, "");
                  break;
                }
              }

              const rowScore = scoreRow(row, null);
              const wkRaw = getNumberProp(row, /^week\s*number$/i) ?? extractNum(title, /\bWeek\s*0*(\d+)\b/i);
              const monRaw = getNumberProp(row, /^month\s*number$/i) ?? extractNum(title, /\bMonth\s*0*(\d+)\b/i);
              const phsRaw = getNumberProp(row, /^phase\s*number$/i) ?? extractNum(title, /\bPhase\s*0*(\d+)\b/i);
              const lvl = getNumberProp(row, /^level\s*number$/i) ?? extractNum(title, /\b(?:L|Level)\s*0*([1-5])\b/i);

              const wk = wkRaw && lvl && wkRaw <= 120 ? (lvl - 1) * 120 + wkRaw : wkRaw;
              const mon = monRaw && lvl && monRaw <= 30 ? (lvl - 1) * 30 + monRaw : monRaw;
              const phs = phsRaw && lvl && phsRaw <= 5 ? (lvl - 1) * 5 + phsRaw : phsRaw;

              if (wk && (bestScores.W[wk] === undefined || rowScore > bestScores.W[wk])) {
                bestScores.W[wk] = rowScore;
                links.W[wk] = cleanId;
              } else if (mon && !wk && (bestScores.M[mon] === undefined || rowScore > bestScores.M[mon])) {
                bestScores.M[mon] = rowScore;
                links.M[mon] = cleanId;
              } else if (phs && !mon && !wk && (bestScores.P[phs] === undefined || rowScore > bestScores.P[phs])) {
                bestScores.P[phs] = rowScore;
                links.P[phs] = cleanId;
              } else if (lvl && !phs && !mon && !wk && (bestScores.L[lvl] === undefined || rowScore > bestScores.L[lvl])) {
                bestScores.L[lvl] = rowScore;
                links.L[lvl] = cleanId;
              }
            }
            hasMore = Boolean(qRes.has_more && qRes.next_cursor);
            cursor = qRes.next_cursor;
          }
        })
      );

      return res.status(200).json(links);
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

  res.setHeader("Cache-Control", "public, s-maxage=30, stale-while-revalidate=300");

  const now = Date.now();
  if (cachedPayload && now - cachedAt < CACHE_TTL_MS) {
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
      const weekNum = extractNum(title, /week\s*0*(\d+)/i);
      const monthNum = extractNum(title, /month\s*0*(\d+)/i);
      const phaseNum = extractNum(title, /phase\s*0*(\d+)/i);
      const levelNum = extractNum(title, /level\s*0*(\d+)/i);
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
