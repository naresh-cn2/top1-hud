const NOTION_API = "https://api.notion.com/v1";
const NOTION_VERSION = "2022-06-28";

const TOTAL_DAYS = 4200;
const DAYS_PER_PHASE = 168;
const TOTAL_PHASES = 25;
const DAYS_PER_LEVEL = 840;
const TOTAL_LEVELS = 5;

const LEVELS = [
  { num: 1, name: "Beginner", start: 1, end: 840 },
  { num: 2, name: "Intermediate", start: 841, end: 1680 },
  { num: 3, name: "Advanced", start: 1681, end: 2520 },
  { num: 4, name: "Professional", start: 2521, end: 3360 },
  { num: 5, name: "Top 1 Mastery", start: 3361, end: 4200 }
];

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
    if (p.type === "checkbox" && /done/i.test(key)) {
      return p.checkbox ? "Done" : "Pending";
    }
  }
  return "Active";
}

function extractWeekNumber(title) {
  const m = String(title).match(/week\s*0*(\d+)/i);
  return m ? parseInt(m[1], 10) : null;
}

function extractDayCheckboxes(page) {
  const props = page.properties || {};
  const days = new Array(7).fill(null);
  for (const key of Object.keys(props)) {
    const p = props[key];
    if (!p || p.type !== "checkbox") continue;
    const m = key.match(/^Day\s*([1-7])\b/i);
    if (m) {
      days[parseInt(m[1], 10) - 1] = Boolean(p.checkbox);
    }
  }
  return days;
}

function buildTelemetryPayload({ connected, reason, doneDays, streak, activeWeek, activeLevelOverride, activePhaseOverride, feed }) {
  const clampedDone = Math.max(0, Math.min(TOTAL_DAYS, doneDays));
  const leftDays = TOTAL_DAYS - clampedDone;
  const pct = (clampedDone / TOTAL_DAYS) * 100;

  const nextDay = Math.min(TOTAL_DAYS, clampedDone + 1);
  const activeLevelNum = activeLevelOverride || Math.min(TOTAL_LEVELS, Math.floor((nextDay - 1) / DAYS_PER_LEVEL) + 1);
  const activeLevel = LEVELS[activeLevelNum - 1];
  const activePhaseNum = activePhaseOverride || Math.min(TOTAL_PHASES, Math.floor((nextDay - 1) / DAYS_PER_PHASE) + 1);

  const fullLevelsDone = Math.floor(clampedDone / DAYS_PER_LEVEL);
  const fullPhasesDone = Math.floor(clampedDone / DAYS_PER_PHASE);
  const phaseStartDay = (activePhaseNum - 1) * DAYS_PER_PHASE + 1;
  const daysInPhaseDone = Math.max(0, Math.min(DAYS_PER_PHASE, clampedDone - (phaseStartDay - 1)));
  const phasePct = (daysInPhaseDone / DAYS_PER_PHASE) * 100;

  const levelStartDay = (activeLevelNum - 1) * DAYS_PER_LEVEL + 1;
  const daysInLevelDone = Math.max(0, Math.min(DAYS_PER_LEVEL, clampedDone - (levelStartDay - 1)));

  const nextPhaseStartDay = activePhaseNum < TOTAL_PHASES ? activePhaseNum * DAYS_PER_PHASE + 1 : null;
  const daysToNextPhase = nextPhaseStartDay ? Math.max(0, nextPhaseStartDay - 1 - clampedDone) : 0;

  const nextLevel = activeLevelNum < TOTAL_LEVELS ? LEVELS[activeLevelNum] : null;
  const daysToNextLevel = nextLevel ? Math.max(0, nextLevel.start - 1 - clampedDone) : 0;

  return {
    connected,
    reason: reason || null,
    nextDay,
    metrics: {
      doneDays: clampedDone,
      leftDays,
      pct: Number(pct.toFixed(2)),
      streak: streak ?? clampedDone,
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
      day: nextDay,
      activeWeek: activeWeek || `Week ${String(Math.ceil(nextDay / 7)).padStart(3, "0")}`,
      levelNum: activeLevel.num,
      levelName: activeLevel.name,
      daysInLevelDone,
      daysPerLevel: DAYS_PER_LEVEL,
      phaseNum: activePhaseNum,
      daysInPhaseDone,
      daysPerPhase: DAYS_PER_PHASE,
      phasePct: Number(phasePct.toFixed(1))
    },
    next: {
      phaseNum: activePhaseNum < TOTAL_PHASES ? activePhaseNum + 1 : null,
      phaseStartDay: nextPhaseStartDay,
      daysToNextPhase,
      levelNum: nextLevel ? nextLevel.num : null,
      levelName: nextLevel ? nextLevel.name : null,
      levelStartDay: nextLevel ? nextLevel.start : null,
      daysToNextLevel
    },
    feed: feed || []
  };
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store, max-age=0");

  const token = process.env.NOTION_TOKEN;
  if (!token) {
    return res.status(400).json({
      ...buildTelemetryPayload({
        connected: false,
        reason: "Awaiting NOTION_TOKEN environment variable",
        doneDays: 0,
        streak: 0,
        feed: []
      }),
      error: "Missing NOTION_TOKEN"
    });
  }

  try {
    const searchRes = await notionFetch("/search", token, {
      method: "POST",
      body: { page_size: 100 }
    });

    const results = searchRes.results || [];
    const databases = results.filter((r) => r.object === "database");
    const pages = results.filter((r) => r.object === "page");

    if (pages.length === 0 && databases.length === 0) {
      return res.status(200).json(
        buildTelemetryPayload({
          connected: false,
          reason: "No pages or databases shared with this Notion integration",
          doneDays: 0,
          streak: 0,
          feed: []
        })
      );
    }

    const dbQueries = await Promise.all(
      databases.slice(0, 10).map((db) =>
        notionFetch(`/databases/${db.id}/query`, token, {
          method: "POST",
          body: { page_size: 100 }
        }).catch(() => ({ results: [] }))
      )
    );

    const allRows = [];
    for (const q of dbQueries) {
      for (const row of q.results || []) {
        allRows.push(row);
      }
    }

    const weeklyRows = [];
    const feedItems = [];
    let activeWeek = null;
    let activeLevelOverride = null;
    let activePhaseOverride = null;

    for (const row of allRows) {
      const title = extractTitle(row);
      const status = extractStatus(row);
      const dayBoxes = extractDayCheckboxes(row);
      const hasDayBoxes = dayBoxes.some((v) => v !== null);
      const weekNum = extractWeekNumber(title);

      if (hasDayBoxes) {
        weeklyRows.push({
          weekNum: weekNum ?? 9999,
          title,
          status,
          dayBoxes
        });
      }

      if (/active|in\s*progress/i.test(status)) {
        if (weekNum && !activeWeek) activeWeek = title;
        const lm = title.match(/level\s*(\d)/i);
        if (lm && !activeLevelOverride) activeLevelOverride = parseInt(lm[1], 10);
        const pm = title.match(/phase\s*(\d+)/i);
        if (pm && !activePhaseOverride) activePhaseOverride = parseInt(pm[1], 10);
      }

      feedItems.push({
        id: row.id,
        title,
        status,
        updatedAt: row.last_edited_time
      });
    }

    weeklyRows.sort((a, b) => a.weekNum - b.weekNum);

    let doneDays = 0;
    let streak = 0;
    let streakBroken = false;

    for (const w of weeklyRows) {
      for (const checked of w.dayBoxes) {
        if (checked === true) {
          doneDays++;
          if (!streakBroken) streak++;
        } else if (checked === false) {
          streakBroken = true;
        }
      }
    }

    feedItems.sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));

    return res.status(200).json(
      buildTelemetryPayload({
        connected: true,
        doneDays,
        streak,
        activeWeek,
        activeLevelOverride,
        activePhaseOverride,
        feed: feedItems.slice(0, 6)
      })
    );
  } catch (err) {
    return res.status(500).json({
      ...buildTelemetryPayload({
        connected: false,
        reason: err.message || "Notion sync error",
        doneDays: 0,
        streak: 0,
        feed: []
      }),
      error: err.message || "Notion sync error"
    });
  }
};
