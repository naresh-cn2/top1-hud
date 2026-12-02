const NOTION_API = "https://api.notion.com/v1";
const NOTION_VERSION = "2022-06-28";

function normalizeNotionId(raw) {
  if (!raw) return "";
  const cleaned = String(raw).replace(/-/g, "");
  const match = cleaned.match(/([0-9a-fA-F]{32})/);
  return match ? match[1] : raw.trim();
}

module.exports = async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  const token = process.env.NOTION_TOKEN;
  const rootPageId = normalizeNotionId(process.env.NOTION_ROOT_PAGE_ID);

  if (!token || !rootPageId) {
    return res.status(400).json({
      ok: false,
      error: "NOTION_TOKEN and NOTION_ROOT_PAGE_ID must be configured in Vercel environment variables."
    });
  }

  try {
    const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {};
    const day = body.day || "Today";
    const dateLabel = body.date || new Date().toLocaleDateString("en-US", { timeZone: "Asia/Kolkata" });

    const notionRes = await fetch(`${NOTION_API}/blocks/${rootPageId}/children`, {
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
                  text: { content: `Day ${day} Verified (${dateLabel})` }
                }
              ],
              checked: true
            }
          }
        ]
      })
    });

    if (!notionRes.ok) {
      const errText = await notionRes.text();
      return res.status(notionRes.status).json({ ok: false, error: errText.slice(0, 200) });
    }

    return res.status(200).json({ ok: true, day, date: dateLabel });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message || "Check-in failed" });
  }
};
