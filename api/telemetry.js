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

async function discoverWorkspace(token) {
  const res = await notionFetchWithRetry("/search", token, {
    method: "POST",
    body: { page_size: 100 }
  });
  const results = res.results || [];
  const databases = results.filter((r) => r.object === "database");
  const pages = results.filter((r) => r.object === "page");
  const rootPage =
    pages.find((p) => /project\s*top\s*1\s*-\s*zero/i.test(extractTitle(p))) ||
    pages.find((p) => /project\s*top\s*1/i.test(extractTitle(p))) ||
    null;
  return { databases, rootPage };
}

function getTitlePropertyName(db) {
  const props = db.properties || {};
  for (const key of Object.keys(props)) {
    if (props[key] && props[key].type === "title") return key;
  }
  return "Name";
}

function hasAnyCheckedBox(row) {
  const props = row.properties || {};
  for (const key of Object.keys(props)) {
    const p = props[key];
    if (p && p.type === "checkbox" && p.checkbox === true) return true;
  }
  return false;
}

async function queryDatabasePruned(db, token) {
  const all = [];
  let cursor = undefined;
  let hasMore = true;
  const titleProp = getTitlePropertyName(db);

  while (hasMore) {
    const body = {
      page_size: 100,
      sorts: [{ property: titleProp, direction: "ascending" }]
    };
    if (cursor) body.start_cursor = cursor;

    const res = await notionFetchWithRetry(`/databases/${db.id}/query`, token, {
      method: "POST",
      body
    });
    const batch = res.results || [];
    all.push(...batch);

    // Stop paginating once we hit a batch with zero checked boxes
    const anyChecked = batch.some(hasAnyCheckedBox);
    if (!anyChecked) break;

    hasMore = Boolean(res.has_more && res.next_cursor);
    cursor = res.next_cursor;
  }
  return all;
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

function extractDayCheckboxes(page) {
  const props = page.properties || {};
  const days = new Array(7).fill(null);
  for (const key of Object.keys(props)) {
    const p = props[key];
    if (!p || p.type !== "checkbox") continue;
    const m = key.match(/^Day\s*([1-7])\b/i);
    if (m) days[parseInt(m[1], 10) - 1] = Boolean(p.checkbox);
  }
  return days;
}

function extractDoneCheckbox(page) {
  const props = page.properties || {};
  for (const key of Object.keys(props)) {
    const p = props[key];
    if (p && p.type === "checkbox" && /done/i.test(key)) {
      return Boolean(p.checkbox);
    }
  }
  return null;
}

function buildTierLifecycle(completedCount, totalCount, prefix, padLen) {
  const completed = Math.max(0, Math.min(totalCount, completedCount));
  const activeNum = completed < totalCount ? completed + 1 : null;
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

function buildPayload({ connected, reason, doneDays, streak, feed }) {
  const clampedDone = Math.max(0, Math.min(TOTAL_DAYS, doneDays));
  const pct = (clampedDone / TOTAL_DAYS) * 100;

  const days = buildTierLifecycle(clampedDone, TOTAL_DAYS, "Day", 0);
  const weeks = buildTierLifecycle(Math.floor(clampedDone / 7), TOTAL_WEEKS, "Week", 3);
  const months = buildTierLifecycle(Math.floor(clampedDone / 28), TOTAL_MONTHS, "Month", 2);
  const phases = buildTierLifecycle(Math.floor(clampedDone / 168), TOTAL_PHASES, "Phase", 2);
  const levels = buildTierLifecycle(Math.floor(clampedDone / 840), TOTAL_LEVELS, "Level", 0);

  const activeLevelObj = LEVELS[(levels.activeNum || TOTAL_LEVELS) - 1];

  return {
    connected,
    reason: reason || null,
    doneDays: clampedDone,
    totalDays: TOTAL_DAYS,
    pct: Number(pct.toFixed(2)),
    streak: streak ?? clampedDone,
    activeCoordinates: `${levels.active} (${activeLevelObj.name}) • ${phases.active} • ${months.active} • ${weeks.active}`,
    tiers: { days, weeks, months, phases, levels },
    feed: feed || []
  };
}

module.exports = async function handler(req, res) {
  const isForce =
    (req.query && req.query.force === "1") ||
    String(req.url || "").includes("force=1");

  if (isForce) {
    res.setHeader("Cache-Control", "no-store, max-age=0");
  } else {
    res.setHeader("Cache-Control", "public, s-maxage=30, stale-while-revalidate=60");
  }

  const token = process.env.NOTION_TOKEN;
  if (!token) {
    return res.status(400).json({
      ...buildPayload({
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
    const { databases, rootPage } = await discoverWorkspace(token);

    if (databases.length === 0 && !rootPage) {
      return res.status(200).json(
        buildPayload({
          connected: false,
          reason: "No pages or databases shared with this Notion integration",
          doneDays: 0,
          streak: 0,
          feed: []
        })
      );
    }

    const dbRowsArrays = [];
    for (const db of databases) {
      const rows = await queryDatabasePruned(db, token).catch(() => []);
      dbRowsArrays.push(rows);
    }

    const globalDays = new Array(TOTAL_DAYS).fill(false);
    const markRange = (startDay, count) => {
      for (let d = startDay; d < startDay + count && d <= TOTAL_DAYS; d++) {
        if (d >= 1) globalDays[d - 1] = true;
      }
    };

    // Read Level 1 Done? .. Level 5 Done? on the root PROJECT TOP 1 page
    if (rootPage && rootPage.properties) {
      for (const key of Object.keys(rootPage.properties)) {
        const p = rootPage.properties[key];
        const m = key.match(/^Level\s*([1-5])\s*Done\??$/i);
        if (m && p && p.type === "checkbox" && p.checkbox === true) {
          const lvl = parseInt(m[1], 10);
          markRange((lvl - 1) * 840 + 1, 840);
        }
      }
    }

    const weeklyRows = [];
    const feedCandidates = [];

    for (const rows of dbRowsArrays) {
      for (const row of rows) {
        const title = extractTitle(row);
        const dayBoxes = extractDayCheckboxes(row);
        const hasDayBoxes = dayBoxes.some((v) => v !== null);
        const weekNum = extractNum(title, /week\s*0*(\d+)/i);
        const monthNum = extractNum(title, /month\s*0*(\d+)/i);
        const phaseNum = extractNum(title, /phase\s*0*(\d+)/i);
        const levelNum = extractNum(title, /level\s*0*(\d+)/i);
        const doneBox = extractDoneCheckbox(row);

        if (doneBox === true) {
          if (levelNum) markRange((levelNum - 1) * 840 + 1, 840);
          else if (phaseNum) markRange((phaseNum - 1) * 168 + 1, 168);
          else if (monthNum) markRange((monthNum - 1) * 28 + 1, 28);
          else if (weekNum) markRange((weekNum - 1) * 7 + 1, 7);
        }

        if (hasDayBoxes && weekNum) {
          weeklyRows.push({
            weekNum,
            title,
            dayBoxes,
            doneBox,
            updatedAt: row.last_edited_time
          });
        }

        feedCandidates.push({
          id: row.id,
          title,
          doneBox,
          weekNum,
          monthNum,
          phaseNum,
          levelNum,
          updatedAt: row.last_edited_time
        });
      }
    }

    weeklyRows.sort((a, b) => a.weekNum - b.weekNum);

    for (const w of weeklyRows) {
      for (let d = 0; d < 7; d++) {
        if (w.dayBoxes[d] === true) {
          const gDay = (w.weekNum - 1) * 7 + (d + 1);
          if (gDay >= 1 && gDay <= TOTAL_DAYS) {
            globalDays[gDay - 1] = true;
          }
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

    let doneDays = 0;
    let streak = 0;
    let streakBroken = false;
    for (let i = 0; i < TOTAL_DAYS; i++) {
      if (globalDays[i]) {
        doneDays++;
        if (!streakBroken) streak++;
      } else if (i < maxGlobalDay) {
        streakBroken = true;
      }
    }

    const payload = buildPayload({
      connected: true,
      doneDays,
      streak,
      feed: []
    });

    const classifyStatus = (item) => {
      if (item.weekNum) {
        if (item.weekNum < (payload.tiers.weeks.activeNum || 9999)) return "Completed";
        if (item.weekNum === payload.tiers.weeks.activeNum) return "Active";
        if (item.weekNum === payload.tiers.weeks.upcomingNum) return "Upcoming";
        return "Locked";
      }
      if (item.monthNum) {
        if (item.monthNum < (payload.tiers.months.activeNum || 9999)) return "Completed";
        if (item.monthNum === payload.tiers.months.activeNum) return "Active";
        if (item.monthNum === payload.tiers.months.upcomingNum) return "Upcoming";
        return "Locked";
      }
      if (item.phaseNum) {
        if (item.phaseNum < (payload.tiers.phases.activeNum || 9999)) return "Completed";
        if (item.phaseNum === payload.tiers.phases.activeNum) return "Active";
        if (item.phaseNum === payload.tiers.phases.upcomingNum) return "Upcoming";
        return "Locked";
      }
      if (item.levelNum) {
        if (item.levelNum < (payload.tiers.levels.activeNum || 9999)) return "Completed";
        if (item.levelNum === payload.tiers.levels.activeNum) return "Active";
        if (item.levelNum === payload.tiers.levels.upcomingNum) return "Upcoming";
        return "Locked";
      }
      return item.doneBox ? "Completed" : "Active";
    };

    feedCandidates.sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));
    payload.feed = feedCandidates.slice(0, 6).map((item) => ({
      id: item.id,
      title: item.title,
      status: classifyStatus(item)
    }));

    return res.status(200).json(payload);
  } catch (err) {
    return res.status(500).json({
      ...buildPayload({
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
