// Banana Cue API — share presets between band members with a short code.
//   POST /api/presets        body: preset JSON  → { code }
//   GET  /api/presets/:code                     → preset JSON
// Presets are stored in Netlify Blobs (one JSON document per code).
import { getStore } from "@netlify/blobs";

// Strong consistency: a bandmate usually loads the code seconds after it is created.
const store = getStore({ name: "presets", consistency: "strong" });

const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // no 0/O/1/I/L to avoid mix-ups when read aloud
const COLORS = new Set(["amber", "red", "green", "blue", "violet"]);
const SIGS = new Set(["2/4", "3/4", "4/4", "5/4", "6/8", "7/8", "12/8"]);
const MAX_BODY = 64 * 1024;

const json = (data, status = 200, headers = {}) =>
  Response.json(data, { status, headers: { "cache-control": "no-store", ...headers } });

const newCode = () => {
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  return Array.from(bytes, (b) => ALPHABET[b % ALPHABET.length]).join("");
};

const str = (v, n) => (typeof v === "string" ? v.trim().slice(0, n) : "");
const num = (v, lo, hi) => (typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : undefined);

function sanitize(raw) {
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.pads)) return null;
  const pads = raw.pads
    .slice(0, 100)
    .map((p) => ({
      label: str(p?.label, 40),
      text: str(p?.text, 300) || str(p?.label, 40),
      color: COLORS.has(p?.color) ? p.color : "amber",
    }))
    .filter((p) => p.label);
  if (!pads.length) return null;
  const targets = (Array.isArray(raw.targets) ? raw.targets : []).map((t) => str(t, 30)).filter(Boolean).slice(0, 12);
  const s = raw.settings && typeof raw.settings === "object" ? raw.settings : {};
  const settings = {
    rate: num(s.rate, 0.6, 1.6),
    pitch: num(s.pitch, 0.6, 1.5),
    volume: num(s.volume, 0.1, 1),
    repeat: [1, 2, 3].includes(s.repeat) ? s.repeat : undefined,
    chime: typeof s.chime === "boolean" ? s.chime : undefined,
    prefix: typeof s.prefix === "boolean" ? s.prefix : undefined,
  };
  const out = { v: 1, name: str(raw.name, 60) || "พรีเซ็ทไม่มีชื่อ", pads, targets, settings };
  const sl = raw.setlist;
  if (sl && typeof sl === "object" && Array.isArray(sl.songs)) {
    const songs = sl.songs
      .slice(0, 100)
      .map((x) => ({
        title: str(x?.title, 60),
        bpm: Math.round(num(x?.bpm, 30, 300) ?? 120),
        sig: SIGS.has(x?.sig) ? x.sig : "4/4",
        key: str(x?.key, 8),
        note: str(x?.note, 120),
      }))
      .filter((x) => x.title);
    if (songs.length) out.setlist = { name: str(sl.name, 60) || "เซ็ตลิสต์", songs };
  }
  if (Array.isArray(raw.metPads)) {
    const metPads = raw.metPads.slice(0, 60).map((x) => ({
      label: str(x?.label, 40),
      bpm: Math.round(num(x?.bpm, 30, 300) ?? 120),
      sig: SIGS.has(x?.sig) ? x.sig : "4/4",
      sub: [1, 2, 3, 4].includes(x?.sub) ? x.sub : 1,
      color: COLORS.has(x?.color) ? x.color : "amber",
    }));
    if (metPads.length) out.metPads = metPads;
  }
  return out;
}

export default async (req) => {
  const url = new URL(req.url);
  const parts = url.pathname.replace(/\/+$/, "").split("/").filter(Boolean); // ["api","presets",code?]
  if (parts[0] !== "api" || parts[1] !== "presets" || parts.length > 3) return json({ error: "Not found" }, 404);

  if (parts.length === 2) {
    if (req.method !== "POST") return json({ error: "Method not allowed" }, 405, { allow: "POST" });
    const body = await req.text();
    if (body.length > MAX_BODY) return json({ error: "พรีเซ็ทใหญ่เกินไป" }, 413);
    let raw;
    try { raw = JSON.parse(body); } catch { return json({ error: "ข้อมูลไม่ถูกต้อง" }, 400); }
    const preset = sanitize(raw);
    if (!preset) return json({ error: "พรีเซ็ทต้องมีปุ่มด่วนอย่างน้อย 1 ปุ่ม" }, 400);

    for (let attempt = 0; attempt < 5; attempt++) {
      const code = newCode();
      if (await store.get(code)) continue;
      await store.setJSON(code, { ...preset, createdAt: new Date().toISOString() });
      return json({ code }, 201);
    }
    return json({ error: "สร้างรหัสไม่สำเร็จ ลองอีกครั้ง" }, 503);
  }

  if (req.method !== "GET") return json({ error: "Method not allowed" }, 405, { allow: "GET" });
  const code = parts[2].toUpperCase();
  if (!/^[A-Z0-9]{4,12}$/.test(code)) return json({ error: "รหัสไม่ถูกต้อง" }, 400);
  const preset = await store.get(code, { type: "json" });
  if (!preset) return json({ error: "ไม่พบพรีเซ็ท" }, 404);
  // Shared presets never change once created, so the CDN can keep them.
  return json(preset, 200, { "Netlify-CDN-Cache-Control": "public, max-age=86400, durable" });
};

export const config = { path: ["/api/presets", "/api/presets/*"] };
