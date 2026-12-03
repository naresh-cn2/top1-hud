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

async function queryDatabasePruned(dbId, titleProp, token) {
  const all = [];
  let cursor = undefined;
  let hasMore = true;
  let useSort = true;
  const sortProp = titleProp || "Name";

  while (hasMore) {
    const body = { page_size: 100 };
    if (useSort) body.sorts = [{ property: sortProp, direction: "ascending" }];
    if (cursor) body.start_cursor = cursor;

    let res;
    try {
      res = await notionFetchWithRetry(`/databases/${dbId}/query`, token, {
        method: "POST",
        body
      });
    } catch (err) {
      if (useSort && String(err.message).includes("400")) {
        useSort = false;
        continue;
      }
      throw err;
    }

    const batch = res.results || [];
    all.push(...batch);

    if (!batch.some(hasAnyCheckedBox)) break;
    hasMore = Boolean(res.has_more && res.next_cursor);
    cursor = res.next_cursor;
  }
  return all;
}

async function discoverWorkspace(token) {
  const searchRes = await notionFetchWithRetry("/search", token, {
    method: "POST",
    body: { page_size: 100 }
  });
  const results = searchRes.results || [];
  const dbMap = new Map();
  const pageMap = new Map();

  for (const r of results) {
    if (r.object === "database") dbMap.set(r.id, r);
    else if (r.object === "page") pageMap.set(r.id, r);
  }

  const rootPage =
    Array.from(pageMap.values()).find((p) => /project\s*top\s*1\s*-\s*zero/i.test(extractTitle(p))) ||
    Array.from(pageMap.values()).find((p) => /project\s*top\s*1/i.test(extractTitle(p))) ||
    null;

  // Also scan child_database and child_page blocks under rootPage
  if (rootPage) {
    const childrenRes = await notionFetchWithRetry(`/blocks/${rootPage.id}/children?page_size=100`, token).catch(() => ({ results: [] }));
    for (const b of childrenRes.results || []) {
      if (b.type === "child_database" && !dbMap.has(b.id)) {
        dbMap.set(b.id, { id: b.id, properties: null });
      }
    }
  }

  return {
    databases: Array.from(dbMap.values()),
    pages: Array.from(pageMap.values())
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

function buildTierLifecycleFromArray(arr, prefix, padLen) {
  const totalCount = arr.length;
  let completed = 0;
  let firstUnchecked = -1;
  for (let i = 0; i < totalCount; i++) {
    if (arr[i]) completed++;
    else if (firstUnchecked === -1) firstUnchecked = i + 1;
  }
  const activeNum = firstUnchecked !== -1 ? firstUnchecked : null;
  const upcomingNum = activeNum && activeNum < totalCount ? activeNum + 1 : null;
  const lockedCount = upcomingNum ? totalCount - upcomingNum : 0;
  const fmt = (n) => (padLen ? String(n).padStart(padLen, "0") : String(n));

  return {
    total: totalCount,
    completed,
    active: activeNum ? `${prefix} ${fmt(activeNum)}` : "Complete",
    activeNum,
    upcoming: upcomingNum ? `${prefix} ${fmt(upcomingNum)}` : "None",
    upcomingNum,
    lockedCount,
    lockedRange: lockedCount > 0 ? `${prefix} ${fmt(upcomingNum + 1)}–${fmt(totalCount)}` : "None"
  };
}

function buildPayload({ connected, reason, globalLevels, globalPhases, globalMonths, globalWeeks, globalDays, streak, _debug }) {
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

  return {
    connected,
    reason: reason || null,
    doneDays,
    totalDays: TOTAL_DAYS,
    pct: Number(pct.toFixed(2)),
    streak: streak ?? 0,
    activeCoordinates: `${levels.active} • ${phases.active} • ${months.active} • ${weeks.active}`,
    tiers: { days, weeks, months, phases, levels },
    _debug: _debug || null
  };
}

const CACHE_TTL_MS = 4000;
let cachedPayload = null;
let cachedAt = 0;
let inFlightPromise = null;

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "public, s-maxage=4, stale-while-revalidate=8");

  const token = process.env.NOTION_TOKEN;
  if (!token) {
    return res.status(400).json({
      ...buildPayload({
        connected: false,
        reason: "Awaiting NOTION_TOKEN environment variable",
        doneDays: 0,
        streak: 0
      }),
      error: "Missing NOTION_TOKEN"
    });
  }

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
      const titleProp = getTitlePropertyName(db);
      const rows = await queryDatabasePruned(db.id, titleProp, token).catch(() => []);
      allPagesAndRows.push(...rows);
    }

    const globalLevels = new Array(TOTAL_LEVELS).fill(false);
    const globalPhases = new Array(TOTAL_PHASES).fill(false);
    const globalMonths = new Array(TOTAL_MONTHS).fill(false);
    const globalWeeks = new Array(TOTAL_WEEKS).fill(false);
    const globalDays = new Array(TOTAL_DAYS).fill(false);

    const checkedSample = [];
    const weeklyRows = [];

    for (const item of allPagesAndRows) {
      const title = extractTitle(item);
      const props = item.properties || {};
      const weekNum = extractNum(title, /week\s*0*(\d+)/i);
      const monthNum = extractNum(title, /month\s*0*(\d+)/i);
      const phaseNum = extractNum(title, /phase\s*0*(\d+)/i);
      const levelNum = extractNum(title, /level\s*0*(\d+)/i);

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

    let streak = 0;
    let streakBroken = false;
    for (let i = 0; i < TOTAL_DAYS; i++) {
      if (globalDays[i]) {
        if (!streakBroken) streak++;
      } else if (i < maxGlobalDay) {
        streakBroken = true;
      }
    }

    const payload = buildPayload({
      connected: true,
      globalLevels,
      globalPhases,
      globalMonths,
      globalWeeks,
      globalDays,
      streak,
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
