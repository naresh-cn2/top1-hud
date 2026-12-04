import fs from "node:fs";
import path from "node:path";

const NOTION_API = "https://api.notion.com/v1";
const NOTION_VERSION = "2022-06-28";
const MASTER_DB_ID = "429ac4d24184811ba21fc358ae71189c";
const TRACKER_DATABASES_ID = "427ac4d2-4184-801f-ae2c-f146348867f1";
const TRACKER_CONTAINER_ID = "5cfac4d2418482b2965b01fdb8e90245";
const ROOT_PAGE_ID = "429ac4d241848177a234ef8cf061ff3f";

function loadEnv() {
  const envPath = path.resolve(process.cwd(), ".env");
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!process.env[key]) process.env[key] = val;
  }
}

loadEnv();

const token = process.env.NOTION_TOKEN;
if (!token) {
  console.log("NOTION_TOKEN not set; skipping notion-links.json build.");
  process.exit(0);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function notionFetch(endpoint, options = {}, attempt = 0) {
  await sleep(350);
  const res = await fetch(`${NOTION_API}${endpoint}`, {
    method: options.method || "GET",
    headers: {
      Authorization: `Bearer ${token}`,
      "Notion-Version": NOTION_VERSION,
      "Content-Type": "application/json"
    },
    body: options.body ? JSON.stringify(options.body) : undefined
  });

  if (res.status === 429 && attempt < 5) {
    const retrySec = parseFloat(res.headers.get("retry-after") || "1");
    await sleep(Math.max(500, retrySec * 1000));
    return notionFetch(endpoint, options, attempt + 1);
  }

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Notion API ${res.status}: ${text.slice(0, 200)}`);
  }
  return res.json();
}

function extractTitle(item) {
  const props = item.properties || {};
  for (const key of Object.keys(props)) {
    const p = props[key];
    if (p && p.type === "title" && Array.isArray(p.title)) {
      return p.title.map((t) => t.plain_text).join("") || "Untitled";
    }
  }
  return "Untitled";
}

function extractNum(title, regex) {
  const m = String(title).match(regex);
  return m ? parseInt(m[1], 10) : null;
}

async function queryDatabaseAll(dbId) {
  const all = [];
  let cursor = undefined;
  let hasMore = true;
  while (hasMore) {
    const body = { page_size: 100 };
    if (cursor) body.start_cursor = cursor;
    const res = await notionFetch(`/databases/${dbId}/query`, { method: "POST", body });
    all.push(...(res.results || []));
    hasMore = Boolean(res.has_more && res.next_cursor);
    cursor = res.next_cursor;
  }
  return all;
}

async function main() {
  const dbIds = new Set([MASTER_DB_ID]);
  const pageQueue = [TRACKER_DATABASES_ID, TRACKER_CONTAINER_ID, ROOT_PAGE_ID];
  const visitedPages = new Set();

  while (pageQueue.length > 0 && visitedPages.size < 20) {
    const pid = pageQueue.shift();
    if (visitedPages.has(pid)) continue;
    visitedPages.add(pid);
    const children = await notionFetch(`/blocks/${pid}/children?page_size=100`).catch(() => ({ results: [] }));
    for (const b of children.results || []) {
      if (b.type === "child_database") dbIds.add(b.id);
      else if (b.type === "child_page" && /tracker|database|control|level/i.test(b.child_page.title || "")) {
        pageQueue.push(b.id);
      }
    }
  }

  let cursor = undefined;
  let hasMore = true;
  while (hasMore) {
    const body = { filter: { value: "database", property: "object" }, page_size: 100 };
    if (cursor) body.start_cursor = cursor;
    const sRes = await notionFetch("/search", { method: "POST", body }).catch(() => ({ results: [] }));
    for (const db of sRes.results || []) dbIds.add(db.id);
    hasMore = Boolean(sRes.has_more && sRes.next_cursor);
    cursor = sRes.next_cursor;
  }

  console.log(`Discovered ${dbIds.size} databases. Querying rows...`);

  const links = { L: {}, P: {}, M: {}, W: {}, D: {}, PILLAR: {} };
  const dayIdToNum = new Map();
  const pillarRows = [];

  for (const dbId of dbIds) {
    const rows = await queryDatabaseAll(dbId).catch(() => []);
    for (const row of rows) {
      const cleanId = row.id.replace(/-/g, "");
      const title = extractTitle(row);

      const lvl = extractNum(title, /\bLevel\s*0*(\d+)\b/i);
      const phs = extractNum(title, /\bPhase\s*0*(\d+)\b/i);
      const mon = extractNum(title, /\bMonth\s*0*(\d+)\b/i);
      const wk = extractNum(title, /\bWeek\s*0*(\d+)\b/i);
      const day = extractNum(title, /\bDay\s*0*(\d+)\b/i);
      const pil = extractNum(title, /\bPillar\s*0*([1-3])\b/i);

      if (lvl && !links.L[lvl]) links.L[lvl] = cleanId;
      else if (phs && !links.P[phs]) links.P[phs] = cleanId;
      else if (mon && !links.M[mon]) links.M[mon] = cleanId;
      else if (wk && !links.W[wk]) links.W[wk] = cleanId;
      else if (day && !pil && !links.D[day]) {
        links.D[day] = cleanId;
        dayIdToNum.set(cleanId, day);
      } else if (pil) {
        pillarRows.push({ cleanId, title, pil, day, props: row.properties || {} });
      }
    }
  }

  for (const pr of pillarRows) {
    let targetDay = pr.day;
    if (!targetDay) {
      for (const key of Object.keys(pr.props)) {
        const p = pr.props[key];
        if (p && p.type === "relation" && Array.isArray(p.relation)) {
          for (const rel of p.relation) {
            const relClean = rel.id.replace(/-/g, "");
            if (dayIdToNum.has(relClean)) {
              targetDay = dayIdToNum.get(relClean);
              break;
            }
          }
        }
        if (targetDay) break;
      }
    }
    if (targetDay) {
      if (!links.PILLAR[targetDay]) links.PILLAR[targetDay] = {};
      links.PILLAR[targetDay][pr.pil] = pr.cleanId;
    }
  }

  fs.writeFileSync(path.resolve(process.cwd(), "notion-links.json"), JSON.stringify(links));
  console.log("Saved notion-links.json:");
  console.log(`  L: ${Object.keys(links.L).length}`);
  console.log(`  P: ${Object.keys(links.P).length}`);
  console.log(`  M: ${Object.keys(links.M).length}`);
  console.log(`  W: ${Object.keys(links.W).length}`);
  console.log(`  D: ${Object.keys(links.D).length}`);
  console.log(`  PILLAR days: ${Object.keys(links.PILLAR).length}`);
}

main().catch((err) => {
  console.error("Fatal error:", err.message);
  process.exit(1);
});
