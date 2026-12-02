const NOTION_API = "https://api.notion.com/v1";
const NOTION_VERSION = "2022-06-28";

function normalizeNotionId(raw) {
  if (!raw) return "";
  const cleaned = String(raw).replace(/-/g, "");
  const match = cleaned.match(/([0-9a-fA-F]{32})/);
  return match ? match[1] : raw.trim();
}

const TOTAL_DAYS = 4200;
const DAYS_PER_PHASE = 168;
const TOTAL_PHASES = 25;
const DAYS_PER_LEVEL = 840;
const TOTAL_LEVELS = 5;
const BASELINE_DAYS = 84;
const START_DATE_ISO = "2026-09-10";

const LEVELS = [
  { num: 1, name: "Beginner", start: 1, end: 840 },
  { num: 2, name: "Intermediate", start: 841, end: 1680 },
  { num: 3, name: "Advanced", start: 1681, end: 2520 },
  { num: 4, name: "Professional", start: 2521, end: 3360 },
  { num: 5, name: "Top 1 Mastery", start: 3361, end: 4200 }
];

function getISTClock() {
  const now = new Date();
  const istStr = now.toLocaleString("en-US", { timeZone: "Asia/Kolkata" });
  const ist = new Date(istStr);
  const endOfDay = new Date(ist.getFullYear(), ist.getMonth(), ist.getDate() + 1, 0, 0, 0, 0);
  const msLeft = Math.max(0, endOfDay - ist);
  const start = new Date(2026, 8, 10, 0, 0, 0, 0); // Sep 10, 2026
  const todayMidnight = new Date(ist.getFullYear(), ist.getMonth(), ist.getDate());
  const todayDay = Math.max(1, Math.min(TOTAL_DAYS, Math.floor((todayMidnight - start) / 86400000) + 1));

  return {
    iso: now.toISOString(),
    istFormatted: ist.toLocaleString("en-US", {
      month: "short",
      day: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false
    }),
    msLeft,
    todayDay
  };
}

function addDaysISO(baseIso, offset) {
  const [y, m, d] = baseIso.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + offset));
  return dt.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC"
  });
}

function buildTelemetryPayload({ connected, reason, doneDays, activeLevelOverride, activePhaseOverride, taskCounts, feed }) {
  const clock = getISTClock();
  const clampedDone = Math.max(0, Math.min(TOTAL_DAYS, doneDays));
  const leftDays = TOTAL_DAYS - clampedDone;
  const pct = (clampedDone / TOTAL_DAYS) * 100;

  const activeDay = clock.todayDay;
  const activeLevelNum = activeLevelOverride || Math.min(TOTAL_LEVELS, Math.floor((activeDay - 1) / DAYS_PER_LEVEL) + 1);
  const activeLevel = LEVELS[activeLevelNum - 1];
  const activePhaseNum = activePhaseOverride || Math.min(TOTAL_PHASES, Math.floor((activeDay - 1) / DAYS_PER_PHASE) + 1);

  const fullLevelsDone = Math.floor(clampedDone / DAYS_PER_LEVEL);
  const fullPhasesDone = Math.floor(clampedDone / DAYS_PER_PHASE);
  const phaseStartDay = (activePhaseNum - 1) * DAYS_PER_PHASE + 1;
  const phaseEndDay = activePhaseNum * DAYS_PER_PHASE;
  const daysInPhaseDone = Math.max(0, Math.min(DAYS_PER_PHASE, clampedDone - (phaseStartDay - 1)));
  const phasePct = (daysInPhaseDone / DAYS_PER_PHASE) * 100;

  const elapsedTarget = Math.max(1, activeDay - 1);
  const consistencyPct = Math.min(100, (clampedDone / elapsedTarget) * 100);

  const nextPhaseDate = activePhaseNum < TOTAL_PHASES ? addDaysISO(START_DATE_ISO, phaseEndDay) : null;
  const phaseEndDate = addDaysISO(START_DATE_ISO, phaseEndDay - 1);
  const nextLevel = activeLevelNum < TOTAL_LEVELS ? LEVELS[activeLevelNum] : null;
  const nextLevelDate = nextLevel ? addDaysISO(START_DATE_ISO, nextLevel.start - 1) : null;
  const horizonDate = addDaysISO(START_DATE_ISO, TOTAL_DAYS - 1);

  return {
    connected,
    reason: reason || null,
    syncedAt: clock.iso,
    istClock: clock.istFormatted,
    msLeftToday: clock.msLeft,
    todayDay: activeDay,
    todayDate: addDaysISO(START_DATE_ISO, activeDay - 1),
    metrics: {
      doneDays: clampedDone,
      leftDays,
      pct: Number(pct.toFixed(2)),
      streak: clampedDone,
      consistencyPct: Number(consistencyPct.toFixed(1)),
      weeksDone: Number((clampedDone / 7).toFixed(2)),
      weeksLeft: Number((leftDays / 7).toFixed(2)),
      monthsDone: Number((clampedDone / 30).toFixed(2)),
      monthsLeft: Number((leftDays / 30).toFixed(2)),
      fullPhasesDone,
      totalPhases: TOTAL_PHASES,
      fullLevelsDone,
      totalLevels: TOTAL_LEVELS
    },
    active: {
      day: activeDay,
      levelNum: activeLevel.num,
      levelName: activeLevel.name,
      phaseNum: activePhaseNum,
      daysInPhaseDone,
      daysPerPhase: DAYS_PER_PHASE,
      phasePct: Number(phasePct.toFixed(1)),
      phaseEndDate,
      checkedTasks: taskCounts.checked,
      uncheckedTasks: taskCounts.unchecked
    },
    next: {
      phaseNum: activePhaseNum < TOTAL_PHASES ? activePhaseNum + 1 : null,
      phaseStartDate: nextPhaseDate,
      levelNum: nextLevel ? nextLevel.num : null,
      levelName: nextLevel ? nextLevel.name : null,
      levelUnlockDate: nextLevelDate,
      daysToNextLevel: nextLevel ? Math.max(0, nextLevel.start - 1 - clampedDone) : 0,
      horizonDate
    },
    feed: feed || []
  };
}

async function notionFetch(path, token, options = {}) {
  const res = await fetch(`${NOTION_API}${path}`, {
    method: options.method || "GET",
    headers: {
      Authorization: `Bearer ${token}`,
      "Notion-Version": NOTION_VERSION,
      "Content-Type": "application/json"
    },
    body: options.body ? JSON.stringify(options.body) : undefined
  });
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

function extractStatus(page) {
  const props = page.properties || {};
  for (const key of Object.keys(props)) {
    const p = props[key];
    if (!p) continue;
    if (p.type === "status" && p.status) return p.status.name;
    if (p.type === "select" && p.select) return p.select.name;
    if (p.type === "checkbox" && key.toLowerCase().includes("done")) {
      return p.checkbox ? "Done" : "Pending";
    }
  }
  return "Active";
}

async function discoverWorkspace(token) {
  const searchRes = await notionFetch("/search", token, {
    method: "POST",
    body: { page_size: 100 }
  });
  const results = searchRes.results || [];
  const pages = results.filter((r) => r.object === "page");
  const databases = results.filter((r) => r.object === "database");

  let primaryPage =
    pages.find((p) => /project\s*top\s*1\s*-\s*zero/i.test(extractTitle(p))) ||
    pages.find((p) => /project\s*top\s*1/i.test(extractTitle(p))) ||
    pages[0] ||
    null;

  return { pages, databases, primaryPage };
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store, max-age=0");

  const token = process.env.NOTION_TOKEN;
  const rootPageId = normalizeNotionId(process.env.NOTION_ROOT_PAGE_ID);

  if (!token) {
    return res.status(400).json({
      ...buildTelemetryPayload({
        connected: false,
        reason: "Awaiting NOTION_TOKEN environment variable",
        doneDays: BASELINE_DAYS,
        taskCounts: { checked: 0, unchecked: 0 },
        feed: []
      }),
      error: "Missing NOTION_TOKEN"
    });
  }

  try {
    let blocks = [];
    let discoveredPages = [];
    let discoveredDbs = [];
    let usedSearchFallback = false;

    if (rootPageId) {
      try {
        const [, rootChildren] = await Promise.all([
          notionFetch(`/pages/${rootPageId}`, token).catch(() => null),
          notionFetch(`/blocks/${rootPageId}/children?page_size=100`, token)
        ]);
        blocks = rootChildren.results || [];
      } catch (err) {
        if (!String(err.message).includes("404") && !String(err.message).includes("object_not_found")) {
          throw err;
        }
        usedSearchFallback = true;
      }
    } else {
      usedSearchFallback = true;
    }

    if (usedSearchFallback) {
      const ws = await discoverWorkspace(token);
      if (!ws.primaryPage && ws.pages.length === 0) {
        return res.status(200).json(
          buildTelemetryPayload({
            connected: false,
            reason: "No pages shared with this Notion integration yet",
            doneDays: BASELINE_DAYS,
            taskCounts: { checked: 0, unchecked: 0 },
            feed: []
          })
        );
      }
      discoveredPages = ws.pages;
      discoveredDbs = ws.databases;
      if (ws.primaryPage) {
        const rootChildren = await notionFetch(`/blocks/${ws.primaryPage.id}/children?page_size=100`, token).catch(() => ({ results: [] }));
        blocks = rootChildren.results || [];
      }
    }

    const childPageIds = [];
    const childDbIds = discoveredDbs.map((d) => d.id);
    let checkedTodos = 0;
    let uncheckedTodos = 0;

    for (const p of discoveredPages) {
      childPageIds.push({ id: p.id, title: extractTitle(p), last_edited_time: p.last_edited_time });
    }

    for (const b of blocks) {
      if (b.type === "child_page" && !childPageIds.some((p) => p.id === b.id)) {
        childPageIds.push({ id: b.id, title: b.child_page.title, last_edited_time: b.last_edited_time });
      } else if (b.type === "child_database" && !childDbIds.includes(b.id)) {
        childDbIds.push(b.id);
      } else if (b.type === "to_do") {
        if (b.to_do && b.to_do.checked) checkedTodos++;
        else uncheckedTodos++;
      }
    }

    const dbResults = await Promise.all(
      childDbIds.slice(0, 5).map((dbId) =>
        notionFetch(`/databases/${dbId}/query`, token, {
          method: "POST",
          body: { page_size: 25, sorts: [{ timestamp: "last_edited_time", direction: "descending" }] }
        }).catch(() => ({ results: [] }))
      )
    );

    const pageBlocksResults = await Promise.all(
      childPageIds.slice(0, 6).map((p) =>
        notionFetch(`/blocks/${p.id}/children?page_size=50`, token).catch(() => ({ results: [] }))
      )
    );

    for (const pr of pageBlocksResults) {
      for (const b of pr.results || []) {
        if (b.type === "to_do") {
          if (b.to_do && b.to_do.checked) checkedTodos++;
          else uncheckedTodos++;
        }
      }
    }

    const feedItems = [];
    for (const p of childPageIds) {
      feedItems.push({
        id: p.id,
        title: p.title || "Untitled Page",
        status: "Active",
        updatedAt: p.last_edited_time
      });
    }

    let activeLevelOverride = null;
    for (const dbRes of dbResults) {
      for (const row of dbRes.results || []) {
        const title = extractTitle(row);
        const status = extractStatus(row);
        if (status.toLowerCase() === "active" && /level\s*(\d)/i.test(title)) {
          activeLevelOverride = parseInt(title.match(/level\s*(\d)/i)[1], 10);
        }
        feedItems.push({
          id: row.id,
          title,
          status,
          updatedAt: row.last_edited_time
        });
      }
    }

    feedItems.sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));
    const topFeed = feedItems.slice(0, 5);

    const totalDoneDays = Math.min(TOTAL_DAYS, BASELINE_DAYS + checkedTodos);

    return res.status(200).json(
      buildTelemetryPayload({
        connected: true,
        doneDays: totalDoneDays,
        activeLevelOverride,
        taskCounts: { checked: checkedTodos, unchecked: uncheckedTodos },
        feed: topFeed
      })
    );
  } catch (err) {
    return res.status(200).json(
      buildTelemetryPayload({
        connected: false,
        reason: err.message || "Notion sync error",
        doneDays: BASELINE_DAYS,
        taskCounts: { checked: 0, unchecked: 0 },
        feed: []
      })
    );
  }
};
