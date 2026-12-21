/* TableLifter Opt-In LLM Copilot (BYOK / Proxy / Local-First)
 * Zero data is sent unless the user explicitly enables & configures a provider.
 */
(function () {
  const STORAGE_KEY = "tl_llm_config_v1";
  const DEFAULT_MODELS = {
    gemini: "gemini-2.5-flash",
    openai: "gpt-4o-mini",
    claude: "claude-3-5-sonnet-latest",
    custom: "llama3.1"
  };

  function loadConfig() {
    try {
      return Object.assign(
        { enabled: false, provider: "gemini", model: DEFAULT_MODELS.gemini, endpoint: "", apiKey: "", redaction: true },
        JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}")
      );
    } catch {
      return { enabled: false, provider: "gemini", model: DEFAULT_MODELS.gemini, endpoint: "", apiKey: "", redaction: true };
    }
  }

  function saveConfig(cfg) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
  }

  function redactSample(rows) {
    return (rows || []).slice(0, 5).map((r) =>
      Array.isArray(r) ? r.map((v) => (typeof v === "string" && v.includes("@") ? "[REDACTED_EMAIL]" : v)) : r
    );
  }

  function buildDigest(tableContext) {
    const headers = tableContext?.headers || [];
    const rows = tableContext?.rows || [];
    return {
      rowCount: rows.length,
      colCount: headers.length,
      headers,
      sampleRows: redactSample(rows)
    };
  }

  const TOOLS = [
    {
      name: "propose_transform",
      description: "Propose a deterministic table transformation (normalize_headers, trim_cells, deduplicate_rows, filter_rows, add_summary_row).",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["normalize_headers", "trim_cells", "deduplicate_rows", "add_summary_row"] },
          reason: { type: "string" }
        },
        required: ["action"]
      }
    },
    {
      name: "suggest_formula",
      description: "Suggest a spreadsheet formula for a target column.",
      parameters: {
        type: "object",
        properties: {
          column: { type: "string" },
          formula: { type: "string" },
          explanation: { type: "string" }
        },
        required: ["column", "formula"]
      }
    }
  ];

  async function askLLM({ prompt, tableContext, cfg }) {
    if (!cfg.enabled) {
      throw new Error(window.tlT ? window.tlT("tl_llm_err_disabled") : "LLM Copilot is disabled. Enable it in Settings first.");
    }
    const digest = buildDigest(tableContext);
    const systemPrompt = [
      "You are the TableLifter AI Copilot.",
      "Never invent cell values; only reference headers and sample rows provided.",
      "Prefer proposing deterministic transforms or formulas that the user can preview before applying.",
      "Table digest:",
      JSON.stringify(digest)
    ].join("\n");

    if (cfg.provider === "gemini") {
      if (!cfg.apiKey) throw new Error(window.tlT ? window.tlT("tl_llm_err_key") : "Gemini API key is required.");
      const model = cfg.model || DEFAULT_MODELS.gemini;
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(cfg.apiKey)}`;
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          system_instruction: { parts: [{ text: systemPrompt }] },
          contents: [{ role: "user", parts: [{ text: prompt }] }],
          tools: [{ function_declarations: TOOLS }]
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error?.message || `Gemini HTTP ${res.status}`);
      const parts = data.candidates?.[0]?.content?.parts || [];
      return {
        text: parts.map((p) => p.text).filter(Boolean).join("\n").trim(),
        proposals: parts.filter((p) => p.functionCall).map((p) => p.functionCall)
      };
    }

    const url = cfg.provider === "custom" && cfg.endpoint
      ? cfg.endpoint
      : "https://api.openai.com/v1/chat/completions";
    const headers = { "Content-Type": "application/json" };
    if (cfg.apiKey) headers["Authorization"] = `Bearer ${cfg.apiKey}`;
    const res = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model: cfg.model || DEFAULT_MODELS[cfg.provider] || "gpt-4o-mini",
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: prompt }
        ],
        tools: TOOLS.map((t) => ({ type: "function", function: t }))
      })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error?.message || `LLM HTTP ${res.status}`);
    const msg = data.choices?.[0]?.message || {};
    return {
      text: (msg.content || "").trim(),
      proposals: (msg.tool_calls || []).map((tc) => ({
        name: tc.function.name,
        args: JSON.parse(tc.function.arguments || "{}")
      }))
    };
  }

  window.TableLifterLLM = {
    DEFAULT_MODELS,
    loadConfig,
    saveConfig,
    buildDigest,
    askLLM
  };
})();
