// Callendar – custom voice server for Vapi
// Vapi sends each sentence Michal is about to say. We synthesize it with
// ElevenLabs (Danit) and, when she says she is checking / writing something
// down, we add a short keyboard-typing sound right after that sentence.
// Vapi keeps mixing the restaurant background on top, as before.
//
// No npm dependencies. Needs Node 18+ and ffmpeg (included in the Dockerfile).

const http = require("node:http");
const { spawn } = require("node:child_process");
const { handleDashboard } = require("./dashboard");

const PORT = process.env.PORT || 3000;
const ELEVEN_API_KEY = process.env.ELEVENLABS_API_KEY;
const ELEVEN_BASE_URL = process.env.ELEVEN_BASE_URL || "https://api.elevenlabs.io";
const VOICE_ID = process.env.VOICE_ID; // Danit's voice ID
const MODEL_ID = process.env.MODEL_ID || "eleven_v4_turbo";
const VAPI_SECRET = process.env.VAPI_SECRET; // same value as the secret set in Vapi
const TYPING_URL = process.env.TYPING_URL; // public link to the typing mp3
const TYPING_VOLUME = Number(process.env.TYPING_VOLUME || "0.45"); // 0–1, relative to the original file
const TYPING_SECONDS = Number(process.env.TYPING_SECONDS || "2"); // how long the typing pause lasts
const STABILITY = Number(process.env.STABILITY || "0.35");
const SIMILARITY = Number(process.env.SIMILARITY || "0.75");

// Phrases after which typing is played (Hebrew, feminine first person).
// Override with TRIGGERS="בודקת|רושמת|..." if needed.
const TRIGGERS = new RegExp(
  process.env.TRIGGERS ||
    "בודקת|רושמת|מעדכנת|מזינה|מחפשת|אבדוק|אני רואה במערכת|" +
      "let me check|i'?m checking|checking (?:the system|for you|availability)|one moment|" +
      "let me (?:note|write|jot|enter|update)|i'?m (?:noting|writing|entering|updating)",
  "iu"
);
// Speak Hebrew when the sentence has Hebrew letters, English when it is Latin-only.
function detectLanguage(text) {
  if (/[֐-׿]/.test(text)) return "he";
  if (/[A-Za-z]/.test(text)) return "en";
  return "he";
}
// Optional explicit marker the prompt can use: [הקלדה]. It is removed before speaking.
const MARKER = /\[(?:הקלדה|typing)\]/gu;

const ELEVEN_RATES = new Set([8000, 16000, 22050, 24000, 44100, 48000]);
const typingCache = new Map(); // sampleRate -> Promise<Buffer>
let typingMp3 = null; // Promise<Buffer>

function log(...a) {
  console.log(new Date().toISOString(), ...a);
}

async function getTypingMp3() {
  if (!TYPING_URL) return null;
  if (!typingMp3) {
    typingMp3 = fetch(TYPING_URL).then(async (r) => {
      if (!r.ok) throw new Error(`typing download failed: ${r.status}`);
      return Buffer.from(await r.arrayBuffer());
    });
    typingMp3.catch(() => (typingMp3 = null)); // retry next time
  }
  return typingMp3;
}

// Decode the typing mp3 to raw PCM s16le mono at the rate Vapi asked for.
function getTypingPcm(rate) {
  if (!typingCache.has(rate)) {
    const p = (async () => {
      const mp3 = await getTypingMp3();
      if (!mp3) return Buffer.alloc(0);
      return await new Promise((resolve, reject) => {
        const ff = spawn("ffmpeg", [
          "-hide_banner", "-loglevel", "error",
          "-i", "pipe:0",
          "-t", String(TYPING_SECONDS),
          "-af", `volume=${TYPING_VOLUME},afade=t=in:d=0.08,areverse,afade=t=in:d=0.25,areverse`,
          "-ac", "1", "-ar", String(rate), "-f", "s16le", "pipe:1",
        ]);
        const out = [];
        let err = "";
        ff.stdout.on("data", (d) => out.push(d));
        ff.stderr.on("data", (d) => (err += d));
        ff.on("error", reject);
        ff.on("close", (code) =>
          code === 0 ? resolve(Buffer.concat(out)) : reject(new Error(`ffmpeg ${code}: ${err}`))
        );
        ff.stdin.end(mp3);
      });
    })();
    p.catch(() => typingCache.delete(rate));
    typingCache.set(rate, p);
  }
  return typingCache.get(rate);
}

function silence(rate, seconds) {
  return Buffer.alloc(Math.round(rate * seconds) * 2);
}

// Stream ElevenLabs TTS as PCM into the response. Returns when done.
async function streamTts(text, rate, res) {
  const elevenRate = ELEVEN_RATES.has(rate) ? rate : 24000;
  const url =
    `${ELEVEN_BASE_URL}/v1/text-to-speech/${encodeURIComponent(VOICE_ID)}/stream` +
    `?output_format=pcm_${elevenRate}`;
  const r = await fetch(url, {
    method: "POST",
    headers: { "xi-api-key": ELEVEN_API_KEY, "content-type": "application/json", accept: "audio/pcm" },
    body: JSON.stringify({
      text,
      model_id: MODEL_ID,
      language_code: detectLanguage(text),
      voice_settings: { stability: STABILITY, similarity_boost: SIMILARITY },
    }),
  });
  if (!r.ok || !r.body) {
    throw new Error(`ElevenLabs ${r.status}: ${await r.text().catch(() => "")}`);
  }
  if (elevenRate !== rate) {
    throw new Error(`Unsupported sample rate from Vapi: ${rate}`);
  }
  let carry = null; // keep 16-bit samples aligned across chunks
  for await (const chunk of r.body) {
    let buf = Buffer.from(chunk);
    if (carry) {
      buf = Buffer.concat([carry, buf]);
      carry = null;
    }
    if (buf.length % 2) {
      carry = buf.subarray(buf.length - 1);
      buf = buf.subarray(0, buf.length - 1);
    }
    if (buf.length) {
      if (!res.headersSent) res.writeHead(200, { "content-type": "application/octet-stream" });
      res.write(buf);
    }
  }
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (d) => {
      data += d;
      if (data.length > 1e6) req.destroy();
    });
    req.on("end", () => {
      try {
        resolve(JSON.parse(data || "{}"));
      } catch (e) {
        reject(e);
      }
    });
    req.on("error", reject);
  });
}

const server = http.createServer(async (req, res) => {
  if (req.method === "GET" && (req.url === "/" || req.url === "/health")) {
    res.writeHead(200, { "content-type": "text/plain" });
    return res.end("ok");
  }
  if (await handleDashboard(req, res, log)) return;
  if (req.method !== "POST" || !req.url.startsWith("/tts")) {
    log(`404 ${req.method} ${req.url.split("?")[0]}`);
    res.writeHead(404);
    return res.end();
  }
  // Accept the secret as a header (X-VAPI-SECRET or Bearer) or as ?key= in the URL,
  // since the Vapi dashboard's Custom Voice form only has a Server URL field.
  // Compare both the raw and the decoded ?key= value, because generated secrets can
  // contain characters like + / = that URL decoding would change.
  const rawKeyMatch = req.url.match(/[?&]key=([^&]*)/);
  const rawKey = rawKeyMatch ? rawKeyMatch[1] : "";
  let decodedKey = rawKey;
  try {
    decodedKey = decodeURIComponent(rawKey);
  } catch {}
  const bearer = (req.headers["authorization"] || "").replace(/^Bearer\s+/i, "");
  const candidates = [req.headers["x-vapi-secret"], bearer, rawKey, decodedKey].filter(Boolean);
  if (VAPI_SECRET && !candidates.includes(VAPI_SECRET)) {
    log(`401 rejected request to ${req.url.split("?")[0]} (key present: ${Boolean(rawKey)}, key length: ${rawKey.length})`);
    res.writeHead(401);
    return res.end("unauthorized");
  }

  let body;
  try {
    body = await readJson(req);
  } catch {
    res.writeHead(400);
    return res.end("bad json");
  }
  const msg = body.message || {};
  const rate = Number(msg.sampleRate) || 24000;
  const raw = String(msg.text || "");
  const wantsTyping = MARKER.test(raw) || TRIGGERS.test(raw);
  MARKER.lastIndex = 0;
  const text = raw.replace(MARKER, "").replace(/\s{2,}/g, " ").trim();

  log(`tts rate=${rate} typing=${wantsTyping} text="${text.slice(0, 80)}"`);

  try {
    if (text) await streamTts(text, rate, res);
    if (!res.headersSent) res.writeHead(200, { "content-type": "application/octet-stream" });
    if (wantsTyping) {
      const typing = await getTypingPcm(rate).catch((e) => {
        log("typing error:", e.message);
        return Buffer.alloc(0);
      });
      if (typing.length) {
        res.write(silence(rate, 0.25));
        res.write(typing);
        res.write(silence(rate, 0.2));
      }
    }
  } catch (e) {
    log("error:", e.message);
    // Nothing sent yet: return an error so Vapi switches to the fallback voice
    // right away instead of waiting on silence.
    if (!res.headersSent) {
      res.writeHead(502, { "content-type": "text/plain" });
      return res.end("tts failed");
    }
  }
  res.end();
});

if (!ELEVEN_API_KEY || !VOICE_ID) {
  console.error("Missing ELEVENLABS_API_KEY or VOICE_ID environment variables.");
  process.exit(1);
}
server.listen(PORT, () => {
  log(`Callendar voice server on :${PORT} model=${MODEL_ID}`);
  // Warm the typing sound for Vapi's usual rates so the first call isn't delayed.
  for (const r of [16000, 24000]) getTypingPcm(r).catch((e) => log("warmup:", e.message));
});
