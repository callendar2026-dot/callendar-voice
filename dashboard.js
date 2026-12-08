// Callendar – business dashboard: list of calls, recordings and transcripts per business.
// Reads calls from the Vapi API on the server, so the Vapi key never reaches the browser.
//
// Env:
//   VAPI_API_KEY   – Vapi private API key
//   BUSINESSES     – JSON: [{"id":"venezia","name":"מסעדת ונציה","assistantId":"..."}]
//   DASH_PASS_<ID> – the dashboard password for each business, e.g. DASH_PASS_VENEZIA

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const VAPI_BASE_URL = process.env.VAPI_BASE_URL || "https://api.vapi.ai";
const HTML = fs.readFileSync(path.join(__dirname, "dashboard.html"), "utf8");

function businesses() {
  try {
    const list = JSON.parse(process.env.BUSINESSES || "[]");
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function passwordFor(id) {
  return process.env[`DASH_PASS_${String(id).toUpperCase().replace(/[^A-Z0-9]/g, "_")}`] || "";
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function authorize(req) {
  const id = req.headers["x-business"];
  const pass = req.headers["x-password"] || "";
  const biz = businesses().find((b) => b.id === id);
  const expected = biz && passwordFor(biz.id);
  if (!biz || !expected || !safeEqual(pass, expected)) return null;
  return biz;
}

function json(res, status, body) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

function seconds(a, b) {
  const s = (Date.parse(b) - Date.parse(a)) / 1000;
  return Number.isFinite(s) && s > 0 ? Math.round(s) : 0;
}

// Keep only what the business needs to see.
function shapeCall(c) {
  const art = c.artifact || {};
  const messages = (art.messages || c.messages || [])
    .filter((m) => (m.role === "user" || m.role === "bot" || m.role === "assistant") && (m.message || m.content))
    .map((m) => ({
      role: m.role === "user" ? "customer" : "assistant",
      text: String(m.message || m.content),
      at: typeof m.secondsFromStart === "number" ? Math.round(m.secondsFromStart) : null,
    }));
  return {
    id: c.id,
    startedAt: c.startedAt || c.createdAt || null,
    durationSec: seconds(c.startedAt, c.endedAt),
    type: c.type || "",
    customerNumber: (c.customer && c.customer.number) || "",
    endedReason: c.endedReason || "",
    summary: (c.analysis && c.analysis.summary) || c.summary || "",
    recordingUrl: art.recordingUrl || c.recordingUrl || (art.recording && art.recording.mono && art.recording.mono.combinedUrl) || "",
    transcript: art.transcript || c.transcript || "",
    messages,
    cost: typeof c.cost === "number" ? c.cost : null,
  };
}

async function listCalls(biz, limit) {
  const key = process.env.VAPI_API_KEY;
  if (!key) throw Object.assign(new Error("VAPI_API_KEY is not set"), { status: 500 });
  const url = `${VAPI_BASE_URL}/call?assistantId=${encodeURIComponent(biz.assistantId)}&limit=${limit}`;
  const r = await fetch(url, { headers: { authorization: `Bearer ${key}` } });
  if (!r.ok) {
    throw Object.assign(new Error(`Vapi ${r.status}: ${(await r.text().catch(() => "")).slice(0, 200)}`), { status: 502 });
  }
  const data = await r.json();
  const calls = Array.isArray(data) ? data : data.results || data.data || [];
  return calls
    .map(shapeCall)
    .sort((a, b) => Date.parse(b.startedAt || 0) - Date.parse(a.startedAt || 0));
}

// Returns true when the request was handled here.
async function handleDashboard(req, res, log) {
  const pathname = req.url.split("?")[0];

  if (req.method === "GET" && (pathname === "/dashboard" || pathname === "/dashboard/")) {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    res.end(HTML);
    return true;
  }

  if (req.method === "GET" && pathname === "/api/businesses") {
    json(res, 200, businesses().map((b) => ({ id: b.id, name: b.name })));
    return true;
  }

  if (req.method === "GET" && pathname === "/api/calls") {
    const biz = authorize(req);
    if (!biz) {
      json(res, 401, { error: "wrong business or password" });
      return true;
    }
    const limit = Math.min(Math.max(Number(new URL(req.url, "http://x").searchParams.get("limit")) || 100, 1), 1000);
    try {
      const calls = await listCalls(biz, limit);
      json(res, 200, { business: { id: biz.id, name: biz.name }, calls });
    } catch (e) {
      log("dashboard error:", e.message);
      json(res, e.status || 500, { error: "could not load calls" });
    }
    return true;
  }

  return false;
}

module.exports = { handleDashboard, shapeCall };
