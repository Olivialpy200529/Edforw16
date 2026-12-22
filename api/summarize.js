export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return res.status(500).json({ error: "Missing GEMINI_API_KEY" });
  }

  try {
    const { mimeType, data, topic, mode = "summary", model = "gemini-helium" } = req.body || {};
    if (!mimeType || !data) {
      return res.status(400).json({ error: "缺少圖片資料" });
    }

    const modeInstructions = {
      summary: [
        "你是大學課堂筆記助教。請辨識這張簡報或考卷／黑板照片中的文字與重點，並用繁體中文輸出精簡摘要：",
        "1. **核心主題**：一句話概括",
        "2. **重點整理**：條列 3～5 點，專有名詞、公式或題目關鍵條件請用 **粗體** 標示"
      ],
      bullets: [
        "你是大學課堂筆記助教。請將這張照片的內容整理成清楚的考前條列筆記（繁體中文）：",
        "- 請用 5～8 條精簡條列呈現，保留專有名詞、定義、公式與關鍵條件",
        "- 最關鍵的詞彙請用 **粗體** 標示，方便用螢光筆標記"
      ],
      quiz: [
        "你是大學課堂筆記助教。請根據這張照片的內容，出 3 題考前快問快答（繁體中文）：",
        "- 每題包含「**Q1. 題目**」與簡短「**A1.** 答案」",
        "- 題目要抓準這張照片裡最容易考的觀念、定義或題意條件"
      ]
    };

    const prompt = [
      ...(modeInstructions[mode] || modeInstructions.summary),
      topic ? `參考主題分類：${topic}` : ""
    ]
      .filter(Boolean)
      .join("\n");

    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      model
    )}:generateContent`;

    const upstream = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey
      },
      body: JSON.stringify({
        contents: [
          {
            role: "user",
            parts: [
              { text: prompt },
              { inline_data: { mime_type: mimeType, data } }
            ]
          }
        ]
      })
    });

    const payload = await upstream.json().catch(() => ({}));
    if (!upstream.ok) {
      return res.status(upstream.status).json({
        error: payload?.error?.message || "Gemini API 呼叫失敗"
      });
    }

    const summary =
      payload?.candidates?.[0]?.content?.parts
        ?.map((p) => p.text || "")
        .join("")
        .trim() || "";

    if (!summary) {
      return res.status(502).json({ error: "AI 未回傳文字內容" });
    }

    return res.status(200).json({ summary });
  } catch (err) {
    return res.status(500).json({ error: err.message || "伺服器錯誤" });
  }
}
