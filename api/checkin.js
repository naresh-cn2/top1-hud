const NOTION_API = "https://api.notion.com/v1";
const NOTION_VERSION = "2022-06-28";

function normalizeNotionId(raw) {
  if (!raw) return "";
  const cleaned = String(raw).replace(/-/g, "");
  const match = cleaned.match(/([0-9a-fA-F]{32})/);
  return match ? match[1] : raw.trim();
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

async function discoverPrimaryPageId(token) {
  const res = await fetch(`${NOTION_API}/search`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Notion-Version": NOTION_VERSION,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ page_size: 100 })
  });
  if (!res.ok) return "";
  const data = await res.json();
  const pages = (data.results || []).filter((r) => r.object === "page");
  const primary =
    pages.find((p) => /project\s*top\s*1\s*-\s*zero/i.test(extractTitle(p))) ||
    pages.find((p) => /project\s*top\s*1/i.test(extractTitle(p))) ||
    pages[0];
  return primary ? primary.id : "";
}

async function appendTodo(pageId, token, day, dateLabel) {
  return fetch(`${NOTION_API}/blocks/${pageId}/children`, {
    method: "PATCH",
    headers: {
      Authorization: `Bearer ${token}`,
      "Notion-Version": NOTION_VERSION,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      children: [
        {
          object: "block",
          type: "to_do",
          to_do: {
            rich_text: [
              {
                type: "text",
                text: { content: `Day ${day} — Completed via Control Center (${dateLabel})` }
              }
            ],
            checked: true
          }
        }
      ]
    })
  });
}

module.exports = async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  const token = process.env.NOTION_TOKEN;
  let targetPageId = normalizeNotionId(process.env.NOTION_ROOT_PAGE_ID);

  if (!token) {
    return res.status(400).json({
      ok: false,
      error: "NOTION_TOKEN must be configured in Vercel environment variables."
    });
  }

  try {
    const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {};
    const day = body.day || "Today";
    const dateLabel = body.date || new Date().toLocaleDateString("en-US", { timeZone: "Asia/Kolkata" });

    let notionRes = targetPageId ? await appendTodo(targetPageId, token, day, dateLabel) : { ok: false, status: 404 };

    if (notionRes.status === 404) {
      targetPageId = await discoverPrimaryPageId(token);
      if (!targetPageId) {
        return res.status(404).json({ ok: false, error: "No shared Notion pages found for check-in." });
      }
      notionRes = await appendTodo(targetPageId, token, day, dateLabel);
    }

    if (!notionRes.ok) {
      const errText = await notionRes.text();
      return res.status(notionRes.status).json({ ok: false, error: errText.slice(0, 200) });
    }

    return res.status(200).json({ ok: true, day, date: dateLabel, pageId: targetPageId });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message || "Check-in failed" });
  }
};
