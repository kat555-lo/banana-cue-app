// Banana Cue API — public preset sharing plus private key-managed account sync.
import { getStore } from "@netlify/blobs";

const store = getStore({ name: "presets", consistency: "strong" });
const assetStore = getStore({ name: "preset-assets", consistency: "strong" });
const keyStore = getStore({ name: "banana-cue-keys", consistency: "strong" });
const sessionStore = getStore({ name: "banana-cue-sessions", consistency: "strong" });
const accountStore = getStore({ name: "banana-cue-accounts", consistency: "strong" });
const accountAssetStore = getStore({ name: "banana-cue-account-assets", consistency: "strong" });
const limitStore = getStore({ name: "preset-share-limits", consistency: "strong" });
const configStore = getStore({ name: "banana-cue-config", consistency: "strong" });
const SHARE_LIMIT = 10;
const SHARE_WINDOW_MS = 60 * 60 * 1000;
const SESSION_MS = 30 * 24 * 60 * 60 * 1000;
// Heartbeats arrive every 20 s (about 1/min from a background tab). Longer gaps mean the app was closed.
const ONLINE_GAP_MS = 90 * 1000;
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const COLORS = new Set(["amber", "red", "green", "blue", "violet"]);
const SIGS = new Set(["2/4", "3/4", "4/4", "5/4", "6/8", "7/8", "12/8"]);
const MAX_BODY = 4 * 1024 * 1024;
const MAX_ASSET_BYTES = 25 * 1024 * 1024;
const CHUNK_BYTES = 256 * 1024;
const PERMISSIONS = ["metronome", "loop", "data", "presets", "settings"];
const ALL_PERMISSIONS = Object.fromEntries(PERMISSIONS.map(x => [x, true]));

const json = (data, status = 200, headers = {}) =>
  Response.json(data, { status, headers: { "cache-control": "no-store", ...headers } });
const newCode = () => Array.from(crypto.getRandomValues(new Uint8Array(6)), b => ALPHABET[b % ALPHABET.length]).join("");
const randomToken = (bytes = 24) => Array.from(crypto.getRandomValues(new Uint8Array(bytes)), b => b.toString(16).padStart(2, "0")).join("");
const str = (v, n) => typeof v === "string" ? v.trim().slice(0, n) : "";
const num = (v, lo, hi) => typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : undefined;
const keyBlob = hash => `key:${hash}`;
const stateBlob = accountId => `state:${accountId}`;
const assetMetaBlob = (accountId, id) => `asset:${accountId}:${id}`;
const accountAssetKey = (accountId, id, index) => `${accountId}:${id}:${index}`;
const hashText = async value => {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, "0")).join("");
};
const keyVaultCryptoKey = async () => {
  const secret = str(process.env.BANANA_CUE_OWNER_KEY, 160);
  if (!secret) return null;
  const material = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("banana-cue-key-vault:v1:" + secret));
  return crypto.subtle.importKey("raw", material, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
};
const base64url = bytes => btoa(Array.from(bytes, b => String.fromCharCode(b)).join("")).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
const fromBase64url = value => Uint8Array.from(atob(value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - value.length % 4) % 4)), c => c.charCodeAt(0));
async function encryptKey(value) {
  const key = await keyVaultCryptoKey(); if (!key) throw new Error("ไม่พบกุญแจสำหรับเข้ารหัสคีย์");
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(value));
  return `${base64url(iv)}.${base64url(new Uint8Array(cipher))}`;
}
async function decryptKey(value) {
  if (!value || typeof value !== "string") return null;
  try {
    const [iv, cipher] = value.split("."); if (!iv || !cipher) return null;
    const key = await keyVaultCryptoKey(); if (!key) return null;
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromBase64url(iv) }, key, fromBase64url(cipher));
    return new TextDecoder().decode(plain);
  } catch { return null; }
}
const cleanPermissions = raw => Object.fromEntries(PERMISSIONS.map(k => [k, raw?.[k] === true]));
const STATE_FIELDS = {
  metronome: ["setlists","sl","song","bpm","metSig","metStandaloneV1","metSound","metVol","subVol","subSound","metSub","metFlash","metAccent","countBars","countKeep","metWake","grid","metText","metPads"],
  loop: ["loop"], presets: ["presets","presetName"], settings: ["theme","clockMode","showStart","installHidden","wake"]
};
const stateAllowed = record => !!record.owner || Object.keys(STATE_FIELDS).some(k => record.permissions?.[k] === true);
function projectState(raw, record) {
  const safe = cleanSyncState(raw); if (!safe) return null;
  if (record.owner) return safe;
  const out = {};
  for (const [perm, fields] of Object.entries(STATE_FIELDS)) if (record.permissions?.[perm] === true) for (const key of fields) if (Object.hasOwn(safe, key)) out[key] = safe[key];
  if (record.permissions?.metronome === true && safe.mix?.met) out.mix = { met: safe.mix.met };
  if (!Object.keys(out).length) return null;
  return out;
}
function mergeProjectedState(current, incoming) {
  const out = current && typeof current === "object" ? JSON.parse(JSON.stringify(current)) : {};
  for (const [key, value] of Object.entries(incoming || {})) out[key] = key === "mix" ? { ...(out.mix || {}), ...value } : value;
  delete out.data; if (out.mix) delete out.mix.track; return out;
}
const keyOnline = record => {
  const last = Date.parse(record.lastSeenAt || ""), expiry = record.expiresAt ? Date.parse(record.expiresAt) : Infinity;
  return !!record.activeSessionHash && Number.isFinite(last) && last <= Date.now() + 10000 && Date.now() - last < 70000 && expiry > Date.now();
};
const addOnlineTime = (record, now) => {
  const gap = now - Date.parse(record.lastSeenAt || "");
  if (gap > 0 && gap <= ONLINE_GAP_MS) record.onlineMs = (record.onlineMs || 0) + gap;
  record.lastSeenAt = new Date(now).toISOString();
};
const publicKeyInfo = record => ({ id: record.id, name: record.name, owner: !!record.owner,
  permissions: record.owner ? { ...ALL_PERMISSIONS } : cleanPermissions(record.permissions),
  active: !!record.activeSessionHash, online: keyOnline(record), expiresAt: record.expiresAt || null,
  device: record.activeDeviceLabel || "", createdAt: record.createdAt, onlineMs: record.onlineMs || 0 });
const assetPrefix = accountId => `asset:${accountId}:`;
const sessionCookie = (token, req, clear = false) => {
  const secure = new URL(req.url).protocol === "https:" ? "; Secure" : "";
  return `bc_session=${clear ? "" : token}; HttpOnly; SameSite=Strict; Path=/api/auth; Max-Age=${clear ? 0 : 2592000}${secure}`;
};
const cookieValue = (req, name) => {
  const raw = req.headers.get("cookie") || "";
  for (const item of raw.split(";")) {
    const at = item.indexOf("=");
    if (at >= 0 && item.slice(0, at).trim() === name) return decodeURIComponent(item.slice(at + 1).trim());
  }
  return "";
};
async function readJson(req, limit = MAX_BODY) {
  const text = await req.text();
  if (new TextEncoder().encode(text).byteLength > limit) return { error: json({ error: "ข้อมูลใหญ่เกินไป" }, 413) };
  try { return { value: JSON.parse(text) }; } catch { return { error: json({ error: "ข้อมูลไม่ถูกต้อง" }, 400) }; }
}
async function listAccountAssets(accountId) {
  const listing = await accountStore.list({ prefix: assetPrefix(accountId) });
  const rows = await Promise.all(listing.blobs.map(x => accountStore.get(x.key, { type: "json" })));
  return rows.filter(x => x?.id && x.complete === true);
}
async function listAccountAssetMetadata(accountId) {
  const listing = await accountStore.list({ prefix: assetPrefix(accountId) });
  const rows = await Promise.all(listing.blobs.map(x => accountStore.get(x.key, { type: "json" })));
  return rows.filter(x => x?.id && Number.isFinite(x.size) && Number.isFinite(x.chunks));
}
async function purgeExpiredIncompleteAssets(accountId) {
  const rows = await listAccountAssetMetadata(accountId), cutoff = Date.now() - 24 * 60 * 60 * 1000, active = [];
  for (const asset of rows) {
    const touched = Date.parse(asset.createdAt || asset.updatedAt || "");
    if (asset.complete !== true && (!Number.isFinite(touched) || touched < cutoff)) {
      for (let i = 0; i < Math.min(100, Math.max(0, Math.floor(asset.chunks))); i++) await accountAssetStore.delete(accountAssetKey(accountId, asset.id, i));
      await accountStore.delete(assetMetaBlob(accountId, asset.id));
    } else active.push(asset);
  }
  return active;
}
async function sessionContext(req) {
  const token = cookieValue(req, "bc_session");
  if (!token || token.length > 160) return null;
  const tokenHash = await hashText(token);
  const session = await sessionStore.get(`session:${tokenHash}`, { type: "json" });
  if (!session || session.expiresAt < Date.now()) return null;
  const record = await keyStore.get(keyBlob(session.keyHash), { type: "json" });
  if (!record || record.revokedAt || record.activeSessionHash !== tokenHash) return null;
  if (record.expiresAt && (!Number.isFinite(Date.parse(record.expiresAt)) || Date.parse(record.expiresAt) <= Date.now())) {
    record.activeSessionHash = null; record.activeDeviceId = ""; record.activeDeviceLabel = "";
    await keyStore.setJSON(keyBlob(record.keyHash), record);
    return null;
  }
  return { tokenHash, session, record };
}
async function ownerContext(req) {
  const ctx = await sessionContext(req);
  return ctx?.record.owner ? ctx : null;
}
async function ensureOwnerSeed() {
  const configured = str(process.env.BANANA_CUE_OWNER_KEY, 160);
  if (!configured) return null;
  const hash = await hashText(configured);
  const meta = await keyStore.get("meta:owner", { type: "json" });
  if (meta?.keyHash === hash && await keyStore.get(keyBlob(hash), { type: "json" })) return hash;
  const oldHash = meta?.keyHash;
  const old = oldHash ? await keyStore.get(keyBlob(oldHash), { type: "json" }) : null;
  const owner = { id: "owner", accountId: old?.accountId || "owner", keyHash: hash, name: "เจ้าของ",
    owner: true, permissions: { ...ALL_PERMISSIONS }, createdAt: old?.createdAt || new Date().toISOString(), onlineMs: old?.onlineMs || 0,
    activeSessionHash: null, activeDeviceId: "", activeDeviceLabel: "" };
  await keyStore.setJSON(keyBlob(hash), owner);
  await keyStore.setJSON("meta:owner", { keyHash: hash });
  await keyStore.setJSON("id:owner", { keyHash: hash });
  if (oldHash && oldHash !== hash) await keyStore.delete(keyBlob(oldHash));
  return hash;
}
function cleanSyncState(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const safe = JSON.parse(JSON.stringify(raw));
  delete safe.data;
  if (safe.mix && typeof safe.mix === "object") delete safe.mix.track;
  return safe;
}
async function findKeyById(id) {
  const map = await keyStore.get(`id:${id}`, { type: "json" });
  return map?.keyHash ? keyStore.get(keyBlob(map.keyHash), { type: "json" }) : null;
}
async function handleAuth(req, parts) {
  const route = parts.slice(2).map(decodeURIComponent);
  const method = req.method;

  if (route[0] === "login" && route.length === 1 && method === "POST") {
    const parsed = await readJson(req, 2048); if (parsed.error) return parsed.error;
    const rawKey = str(parsed.value?.key, 160), deviceId = str(parsed.value?.deviceId, 80), deviceLabel = str(parsed.value?.deviceLabel, 60);
    if (!rawKey || !/^[a-z0-9_-]{12,80}$/i.test(deviceId)) return json({ error: "คีย์ไม่ถูกต้อง" }, 400);
    await ensureOwnerSeed();
    // Generated keys are upper case and custom keys are often typed lower case, so forgive the caps lock.
    let keyHash = "", record = null;
    for (const candidate of new Set([rawKey, rawKey.toUpperCase(), rawKey.toLowerCase()])) {
      keyHash = await hashText(candidate);
      record = await keyStore.get(keyBlob(keyHash), { type: "json" });
      if (record) break;
    }
    if (!record || record.revokedAt) return json({ error: "คีย์ไม่ถูกต้อง" }, 401);
    if (record.expiresAt && (!Number.isFinite(Date.parse(record.expiresAt)) || Date.parse(record.expiresAt) <= Date.now())) return json({ error: "คีย์นี้หมดอายุแล้ว" }, 401);
    const token = randomToken(32), tokenHash = await hashText(token), expiresAt = Date.now() + SESSION_MS;
    record.activeSessionHash = tokenHash; record.activeDeviceId = deviceId;
    record.activeDeviceLabel = deviceLabel.slice(0, 60) || "อุปกรณ์ที่ลงชื่อเข้าใช้";
    record.lastLoginAt = new Date().toISOString(); record.lastSeenAt = record.lastLoginAt;
    await keyStore.setJSON(keyBlob(keyHash), record);
    await sessionStore.setJSON(`session:${tokenHash}`, { keyHash, accountId: record.accountId, deviceId, expiresAt });
    const headers = { "set-cookie": sessionCookie(token, req) };
    return json({ ok: true, profile: publicKeyInfo(record) }, 200, headers);
  }

  if (route[0] === "logout" && route.length === 1 && method === "POST") {
    const ctx = await sessionContext(req);
    if (ctx) {
      addOnlineTime(ctx.record, Date.now());
      ctx.record.activeSessionHash = null; ctx.record.activeDeviceId = ""; ctx.record.activeDeviceLabel = "";
      await keyStore.setJSON(keyBlob(ctx.record.keyHash), ctx.record);
      await sessionStore.delete(`session:${ctx.tokenHash}`);
    }
    return json({ ok: true }, 200, { "set-cookie": sessionCookie("", req, true) });
  }

  const ctx = await sessionContext(req);
  if (!ctx) return json({ error: "ต้องกรอกคีย์ใหม่" }, 401, { "set-cookie": sessionCookie("", req, true) });
  const accountId = ctx.record.accountId;

  if (route[0] === "profile" && route.length === 1 && method === "GET") {
    // Conditional write: a heartbeat must not undo an edit or deletion the owner made at the same moment.
    let record = ctx.record;
    const latest = await keyStore.getWithMetadata(keyBlob(record.keyHash), { type: "json" });
    if (latest?.data?.activeSessionHash === ctx.tokenHash) {
      record = latest.data;
      addOnlineTime(record, Date.now());
      await keyStore.setJSON(keyBlob(record.keyHash), record, { onlyIfMatch: latest.etag });
    }
    // Using the app keeps the device signed in: push the 30-day window forward about once a day.
    let headers = {};
    if (ctx.session.expiresAt - Date.now() < SESSION_MS - 24 * 60 * 60 * 1000) {
      await sessionStore.setJSON(`session:${ctx.tokenHash}`, { ...ctx.session, expiresAt: Date.now() + SESSION_MS });
      headers = { "set-cookie": sessionCookie(cookieValue(req, "bc_session"), req) };
    }
    return json({ profile: publicKeyInfo(record) }, 200, headers);
  }

  if (route[0] === "keys" && route.length === 2 && route[1] === "presence" && method === "GET") {
    if (!ctx.record.owner) return json({ error: "ไม่มีสิทธิ์" }, 403);
    const listing = await keyStore.list({ prefix: "key:" });
    const rows = await Promise.all(listing.blobs.map(x => keyStore.get(x.key, { type: "json" })));
    return json({ keys: rows.filter(x => x && !x.revokedAt).map(record => ({ id: record.id, online: keyOnline(record), lastSeenAt: record.lastSeenAt || null, onlineMs: record.onlineMs || 0 })) });
  }

  if (route[0] === "keys" && route.length === 1 && method === "GET") {
    if (!ctx.record.owner) return json({ error: "ไม่มีสิทธิ์" }, 403);
    const listing = await keyStore.list({ prefix: "key:" });
    const rows = await Promise.all(listing.blobs.map(x => keyStore.get(x.key, { type: "json" })));
    const keys = await Promise.all(rows.filter(x => x && !x.revokedAt).map(async record => ({ ...publicKeyInfo(record), lastSeenAt: record.lastSeenAt || null, key: await decryptKey(record.keyCipher) })));
    return json({ keys: keys.sort((a, b) => Number(b.owner) - Number(a.owner) || a.name.localeCompare(b.name, "th")) });
  }
  if (route[0] === "keys" && route.length === 1 && method === "POST") {
    if (!ctx.record.owner) return json({ error: "ไม่มีสิทธิ์" }, 403);
    const parsed = await readJson(req, 4096); if (parsed.error) return parsed.error;
    const name = str(parsed.value?.name, 60);
    if (!name) return json({ error: "กรุณาตั้งชื่อคีย์" }, 400);
    let expiresAt = null;
    if (parsed.value?.expiresAt !== undefined && parsed.value.expiresAt !== null && parsed.value.expiresAt !== "") {
      if (typeof parsed.value.expiresAt !== "string") return json({ error: "วันหมดอายุไม่ถูกต้อง" }, 400);
      const expiration = Date.parse(parsed.value.expiresAt);
      if (!Number.isFinite(expiration) || expiration <= Date.now()) return json({ error: "วันหมดอายุต้องเป็นเวลาในอนาคต" }, 400);
      expiresAt = new Date(expiration).toISOString();
    }
    let plaintext = str(parsed.value?.key, 80), hash = "";
    if (plaintext && (!/^[a-z0-9_-]{1,80}$/i.test(plaintext))) return json({ error: "คีย์กำหนดเองต้องมี 1–80 ตัว ใช้ได้เฉพาะตัวอักษร ตัวเลข _ และ -" }, 400);
    if (plaintext) {
      hash = await hashText(plaintext);
      if (await keyStore.get(keyBlob(hash), { type: "json" })) return json({ error: "คีย์นี้ถูกใช้แล้ว กรุณากำหนดคีย์ใหม่" }, 409);
    } else {
      for (let i = 0; i < 5; i++) {
        plaintext = "BC-" + randomToken(24); hash = await hashText(plaintext);
        if (!(await keyStore.get(keyBlob(hash), { type: "json" }))) break;
        plaintext = "";
      }
      if (!plaintext) return json({ error: "สร้างคีย์ไม่สำเร็จ ลองอีกครั้ง" }, 503);
    }
    let keyCipher; try { keyCipher = await encryptKey(plaintext); } catch { return json({ error: "เข้ารหัสคีย์ไม่สำเร็จ · ตรวจค่ากุญแจเซิร์ฟเวอร์" }, 503); }
    const id = randomToken(12), record = { id, accountId: randomToken(16), keyHash: hash, name,
      owner: false, permissions: cleanPermissions(parsed.value?.permissions), createdAt: new Date().toISOString(),
      activeSessionHash: null, activeDeviceId: "", activeDeviceLabel: "", lastSeenAt: null, expiresAt, keyCipher };
    await keyStore.setJSON(keyBlob(hash), record); await keyStore.setJSON(`id:${id}`, { keyHash: hash });
    return json({ key: plaintext, keyInfo: publicKeyInfo(record) }, 201);
  }
  if (route[0] === "keys" && route.length === 3 && route[2] === "rotate" && method === "POST") {
    if (!ctx.record.owner) return json({ error: "ไม่มีสิทธิ์" }, 403);
    const record = await findKeyById(route[1]); if (!record || record.owner) return json({ error: "ไม่พบคีย์" }, 404);
    const plaintext = "BC-" + randomToken(24), newHash = await hashText(plaintext);
    if (await keyStore.get(keyBlob(newHash), { type: "json" })) return json({ error: "สร้างคีย์ไม่สำเร็จ · ลองอีกครั้ง" }, 503);
    let keyCipher; try { keyCipher = await encryptKey(plaintext); } catch { return json({ error: "เข้ารหัสคีย์ไม่สำเร็จ · ตรวจค่ากุญแจเซิร์ฟเวอร์" }, 503); }
    const oldHash = record.keyHash, oldSessionHash = record.activeSessionHash;
    record.keyHash = newHash; record.keyCipher = keyCipher;
    record.activeSessionHash = null; record.activeDeviceId = ""; record.activeDeviceLabel = "";
    await keyStore.setJSON(keyBlob(newHash), record);
    await keyStore.setJSON(`id:${record.id}`, { keyHash: newHash });
    await keyStore.delete(keyBlob(oldHash));
    if (oldSessionHash) await sessionStore.delete(`session:${oldSessionHash}`);
    return json({ key: plaintext, keyInfo: publicKeyInfo(record) });
  }
  if (route[0] === "keys" && route.length === 2 && method === "PATCH") {
    if (!ctx.record.owner) return json({ error: "ไม่มีสิทธิ์" }, 403);
    const record = await findKeyById(route[1]); if (!record || record.owner) return json({ error: "ไม่พบคีย์" }, 404);
    const parsed = await readJson(req, 4096); if (parsed.error) return parsed.error;
    if (typeof parsed.value?.name === "string") record.name = str(parsed.value.name, 60) || record.name;
    if (parsed.value?.permissions && typeof parsed.value.permissions === "object") record.permissions = cleanPermissions(parsed.value.permissions);
    if (Object.hasOwn(parsed.value || {}, "expiresAt")) {
      const value = parsed.value.expiresAt;
      if (value === null || value === "") delete record.expiresAt;
      else {
        if (typeof value !== "string") return json({ error: "วันหมดอายุไม่ถูกต้อง" }, 400);
        const expiration = Date.parse(value);
        if (!Number.isFinite(expiration)) return json({ error: "วันหมดอายุไม่ถูกต้อง" }, 400);
        record.expiresAt = new Date(expiration).toISOString();
        if (expiration <= Date.now()) { record.activeSessionHash = null; record.activeDeviceId = ""; record.activeDeviceLabel = ""; }
      }
    }
    await keyStore.setJSON(keyBlob(record.keyHash), record);
    return json({ keyInfo: publicKeyInfo(record) });
  }
  if (route[0] === "keys" && route.length === 2 && method === "DELETE") {
    if (!ctx.record.owner) return json({ error: "ไม่มีสิทธิ์" }, 403);
    const record = await findKeyById(route[1]); if (!record || record.owner) return json({ error: "ไม่พบคีย์" }, 404);
    await keyStore.delete(keyBlob(record.keyHash)); await keyStore.delete(`id:${record.id}`);
    await sessionStore.delete(`session:${record.activeSessionHash || ""}`);
    const state = await accountStore.list({ prefix: `state:${record.accountId}` });
    for (const blob of state.blobs) await accountStore.delete(blob.key);
    const metas = await accountStore.list({ prefix: assetPrefix(record.accountId) });
    for (const blob of metas.blobs) await accountStore.delete(blob.key);
    const chunks = await accountAssetStore.list({ prefix: `${record.accountId}:` });
    for (const blob of chunks.blobs) await accountAssetStore.delete(blob.key);
    return json({ ok: true });
  }

  // The owner's starter set: an ordinary shared preset that new keys receive on first sign-in.
  if (route[0] === "starter" && route.length === 1) {
    if (method === "GET") return json({ starter: await configStore.get("starter", { type: "json" }) || null });
    if (!ctx.record.owner) return json({ error: "ไม่มีสิทธิ์" }, 403);
    if (method === "DELETE") { await configStore.delete("starter"); return json({ starter: null }); }
    if (method === "PUT") {
      const parsed = await readJson(req, 1024); if (parsed.error) return parsed.error;
      const code = str(parsed.value?.code, 12).toUpperCase();
      const preset = /^[A-Z0-9]{4,12}$/.test(code) ? await store.get(code, { type: "json" }) : null;
      if (!preset || !preset.uploadComplete) return json({ error: "ไม่พบชุดที่อัปโหลดครบ" }, 404);
      const starter = { code, name: preset.name, updatedAt: new Date().toISOString() };
      await configStore.setJSON("starter", starter);
      return json({ starter });
    }
    return json({ error: "Method not allowed" }, 405, { allow: "GET, PUT, DELETE" });
  }

  if (route[0] === "state" && route.length === 1 && method === "GET") {
    if (!stateAllowed(ctx.record)) return json({ error: "คีย์นี้ไม่มีสิทธิ์ซิงก์การตั้งค่า" }, 403);
    const record = await accountStore.get(stateBlob(accountId), { type: "json" });
    const revision = record?.revision || 0, since = Math.max(0, Number(new URL(req.url).searchParams.get("since")) || 0);
    const assets = ctx.record.owner || ctx.record.permissions?.loop === true ? await listAccountAssets(accountId) : [];
    return json({ revision, updatedAt: record?.updatedAt || null, state: revision !== since ? projectState(record?.state, ctx.record) : undefined, assets });
  }
  if (route[0] === "state" && route.length === 1 && method === "PUT") {
    if (!stateAllowed(ctx.record)) return json({ error: "คีย์นี้ไม่มีสิทธิ์ซิงก์การตั้งค่า" }, 403);
    const parsed = await readJson(req); if (parsed.error) return parsed.error;
    const projected = projectState(parsed.value?.state, ctx.record);
    if (!projected) return json({ error: "ข้อมูลซิงก์ไม่ถูกต้องหรือไม่มีสิทธิ์" }, 400);
    const current = await accountStore.get(stateBlob(accountId), { type: "json" });
    const base = Math.max(0, Number(parsed.value?.baseRevision) || 0), revision = current?.revision || 0;
    if (base !== revision) return json({ error: "ข้อมูลบนคลาวด์เปลี่ยนแล้ว", revision, state: projectState(current?.state, ctx.record), assets: ctx.record.owner || ctx.record.permissions?.loop === true ? await listAccountAssets(accountId) : [] }, 409);
    const state = mergeProjectedState(current?.state, projected);
    const next = { revision: revision + 1, updatedAt: new Date().toISOString(), state };
    await accountStore.setJSON(stateBlob(accountId), next);
    return json({ revision: next.revision, updatedAt: next.updatedAt });
  }

  if (route[0] === "assets" && route.length === 1 && method === "GET") {
    if (ctx.record.permissions?.loop !== true && !ctx.record.owner) return json({ assets: [] });
    return json({ assets: await listAccountAssets(accountId) });
  }
  if (route[0] === "assets" && route.length === 2 && method === "PUT") {
    if (ctx.record.permissions?.loop !== true && !ctx.record.owner) return json({ error: "ไม่มีสิทธิ์" }, 403);
    const id = route[1]; if (!/^[a-z0-9_-]{1,80}$/i.test(id)) return json({ error: "ชื่อ sample ไม่ถูกต้อง" }, 400);
    const parsed = await readJson(req, 4096); if (parsed.error) return parsed.error;
    const size = Math.floor(num(parsed.value?.size, 1, MAX_ASSET_BYTES) || 0), chunks = Math.ceil(size / CHUNK_BYTES), name = str(parsed.value?.name, 100), sha256 = str(parsed.value?.sha256, 64).toLowerCase();
    if (!size || !name || !/^[0-9a-f]{64}$/.test(sha256) || chunks < 1 || chunks > 100) return json({ error: "ข้อมูล sample ไม่ถูกต้อง" }, 400);
    const existing = await purgeExpiredIncompleteAssets(accountId), total = existing.filter(x => x.id !== id).reduce((n, x) => n + x.size, 0) + size;
    if (total > MAX_ASSET_BYTES) return json({ error: "sample รวมกันเกิน 25 MB" }, 413);
    const now = new Date().toISOString();
    await accountStore.setJSON(assetMetaBlob(accountId, id), { id, name, size, chunks, sha256, complete: false, createdAt: now, updatedAt: now });
    return json({ ok: true, chunks });
  }
  if (route[0] === "assets" && route.length === 2 && method === "DELETE") {
    if (ctx.record.permissions?.loop !== true && !ctx.record.owner) return json({ error: "ไม่มีสิทธิ์" }, 403);
    const id = route[1], meta = await accountStore.get(assetMetaBlob(accountId, id), { type: "json" });
    if (meta) for (let i = 0; i < meta.chunks; i++) await accountAssetStore.delete(accountAssetKey(accountId, id, i));
    await accountStore.delete(assetMetaBlob(accountId, id)); return json({ ok: true });
  }
  if (route[0] === "assets" && route.length === 3 && route[2] === "complete" && method === "POST") {
    if (ctx.record.permissions?.loop !== true && !ctx.record.owner) return json({ error: "ไม่มีสิทธิ์" }, 403);
    const id = route[1], meta = await accountStore.get(assetMetaBlob(accountId, id), { type: "json" });
    if (!meta) return json({ error: "ไม่พบ sample" }, 404);
    const reservations = await purgeExpiredIncompleteAssets(accountId);
    if (!reservations.some(x => x.id === id)) return json({ error: "การอัปโหลด sample หมดอายุ กรุณาเริ่มใหม่" }, 409);
    const total = reservations.filter(x => x.id !== id).reduce((n, x) => n + x.size, 0) + meta.size;
    if (total > MAX_ASSET_BYTES) return json({ error: "sample รวมกันเกิน 25 MB" }, 413);
    const parts = [];
    for (let i = 0; i < meta.chunks; i++) { const part = await accountAssetStore.get(accountAssetKey(accountId, id, i), { type: "arrayBuffer" }); if (!part) return json({ error: "อัปโหลด sample ไม่ครบ" }, 409); parts.push(new Uint8Array(part)); }
    const joined = new Uint8Array(meta.size); let offset = 0; for (const part of parts) { joined.set(part, offset); offset += part.byteLength; }
    const digest = await crypto.subtle.digest("SHA-256", joined); const actual = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
    if (actual !== meta.sha256) return json({ error: "sample เสียหายหรือ checksum ไม่ตรง" }, 422);
    meta.complete = true; meta.updatedAt = new Date().toISOString(); await accountStore.setJSON(assetMetaBlob(accountId, id), meta);
    return json({ ok: true });
  }
  if (route[0] === "assets" && route.length === 3) {
    if (ctx.record.permissions?.loop !== true && !ctx.record.owner) return json({ error: "ไม่มีสิทธิ์" }, 403);
    const id = route[1], index = Number(route[2]), meta = await accountStore.get(assetMetaBlob(accountId, id), { type: "json" });
    if (!meta || !Number.isInteger(index) || index < 0 || index >= meta.chunks) return json({ error: "ไม่พบ sample ส่วนนี้" }, 404);
    const blobKey = accountAssetKey(accountId, id, index);
    if (method === "PUT") {
      const bytes = await req.arrayBuffer(), expected = Math.min(CHUNK_BYTES, meta.size - index * CHUNK_BYTES);
      if (bytes.byteLength !== expected) return json({ error: "ขนาดส่วน sample ไม่ตรง" }, 400);
      await accountAssetStore.set(blobKey, bytes); return json({ ok: true });
    }
    if (method === "GET") {
      if (!meta.complete) return json({ error: "sample ยังอัปโหลดไม่ครบ" }, 409);
      const bytes = await accountAssetStore.get(blobKey, { type: "arrayBuffer" });
      if (!bytes) return json({ error: "ไม่พบ sample ส่วนนี้" }, 404);
      return new Response(bytes, { status: 200, headers: { "content-type": "application/octet-stream", "cache-control": "no-store" } });
    }
    return json({ error: "Method not allowed" }, 405, { allow: "GET, PUT" });
  }
  return json({ error: "Not found" }, 404);
}

function sanitize(raw) {
  if (!raw || typeof raw !== "object") return null;
  const out = { v: 2, name: str(raw.name, 60) || "พรีเซ็ทไม่มีชื่อ", pads: [] };
  if (raw.setlist && typeof raw.setlist === "object" && Array.isArray(raw.setlist.songs)) {
    const songs = raw.setlist.songs.slice(0, 100).map(x => ({
      title: str(x?.title, 60), bpm: Math.round(num(x?.bpm, 30, 300) ?? 120),
      sig: SIGS.has(x?.sig) ? x.sig : "4/4", key: str(x?.key, 8), note: str(x?.note, 120),
    })).filter(x => x.title);
    if (songs.length) out.setlist = { name: str(raw.setlist.name, 60) || "เซ็ตลิสต์", songs };
  }
  if (Array.isArray(raw.metPads)) {
    out.metPads = raw.metPads.slice(0, 60).map(x => ({
      label: str(x?.label, 40), bpm: Math.round(num(x?.bpm, 30, 300) ?? 120),
      sig: SIGS.has(x?.sig) ? x.sig : "4/4", sub: [1, 2, 3, 4].includes(x?.sub) ? x.sub : 1,
      color: COLORS.has(x?.color) ? x.color : "amber",
    }));
  }
  if (raw.loop && typeof raw.loop === "object") out.loop = raw.loop;
  if (raw.settings && typeof raw.settings === "object") out.settings = raw.settings;
  const assets = Array.isArray(raw.assets) ? raw.assets.slice(0, 64).map(a => {
    const id = str(a?.id, 80), name = str(a?.name, 100), type = str(a?.type, 100) || "application/octet-stream";
    const size = Math.floor(num(a?.size, 1, MAX_ASSET_BYTES) || 0);
    const chunks = Math.ceil(size / CHUNK_BYTES);
    if (!/^[a-z0-9_-]{1,80}$/i.test(id) || !size || !name || chunks < 1 || chunks > 100) return null;
    return { id, name, type, size, chunks };
  }).filter(Boolean) : [];
  const totalBytes = assets.reduce((n, a) => n + a.size, 0);
  if (totalBytes > MAX_ASSET_BYTES) return null;
  if (assets.length) out.assets = assets;
  if (!out.setlist && !out.metPads?.length && !out.loop) return null;
  return out;
}
const assetKey = (code, id, index) => `${code}:${id}:${index}`;

// Rolling one-hour limit on new share codes per IP. Conditional writes stop parallel requests from overshooting.
async function reserveShareSlot(ip) {
  const key = await hashText(`share-limit:${process.env.BANANA_CUE_OWNER_KEY || ""}:${ip}`);
  for (let attempt = 0; attempt < 8; attempt++) {
    const now = Date.now();
    const entry = await limitStore.getWithMetadata(key, { type: "json" });
    const used = (entry?.data?.used || []).filter(t => now - t < SHARE_WINDOW_MS);
    if (used.length >= SHARE_LIMIT) return { retryAfter: Math.ceil((used[0] + SHARE_WINDOW_MS - now) / 1000) };
    const result = await limitStore.setJSON(key, { used: [...used, now] }, entry ? { onlyIfMatch: entry.etag } : { onlyIfNew: true });
    if (result.modified) return { ok: true };
  }
  return { retryAfter: 60, busy: true };
}

export default async (req, context) => {
  const parts = new URL(req.url).pathname.replace(/\/+$/, "").split("/").filter(Boolean);
  if (parts[0] === "api" && parts[1] === "auth") return handleAuth(req, parts);
  if (parts[0] !== "api" || parts[1] !== "presets") return json({ error: "Not found" }, 404);

  if (parts.length === 2) {
    if (req.method !== "POST") return json({ error: "Method not allowed" }, 405, { allow: "POST" });
    const body = await req.text();
    if (new TextEncoder().encode(body).byteLength > MAX_BODY) return json({ error: "ข้อมูลพรีเซ็ทใหญ่เกินไป" }, 413);
    let raw; try { raw = JSON.parse(body); } catch { return json({ error: "ข้อมูลไม่ถูกต้อง" }, 400); }
    const preset = sanitize(raw);
    if (!preset) return json({ error: "พรีเซ็ทไม่มีข้อมูลที่แชร์ได้ หรือมีไฟล์เสียงเกินขนาดรวม 25 MB" }, 400);
    const slot = await reserveShareSlot(context?.ip || "unknown");
    if (!slot.ok) {
      const error = slot.busy ? "มีคำขอแชร์พร้อมกันมากเกินไป กรุณาลองใหม่อีกครั้ง" : "สร้างรหัสแชร์ครบ 10 ครั้งต่อชั่วโมงแล้ว กรุณาลองใหม่ภายหลัง";
      return json({ error }, 429, { "retry-after": String(slot.retryAfter) });
    }
    for (let attempt = 0; attempt < 5; attempt++) {
      const code = newCode();
      if (await store.get(code)) continue;
      const record = { ...preset, uploadComplete: !(preset.assets?.length), createdAt: new Date().toISOString() };
      await store.setJSON(code, record);
      return json({ code, chunkBytes: CHUNK_BYTES }, 201);
    }
    return json({ error: "สร้างรหัสไม่สำเร็จ ลองอีกครั้ง" }, 503);
  }

  const code = (parts[2] || "").toUpperCase();
  if (!/^[A-Z0-9]{4,12}$/.test(code)) return json({ error: "รหัสไม่ถูกต้อง" }, 400);

  if (parts.length === 4 && parts[3] === "complete" && req.method === "POST") {
    const record = await store.get(code, { type: "json" });
    if (!record) return json({ error: "ไม่พบพรีเซ็ท" }, 404);
    for (const asset of record.assets || []) {
      for (let i = 0; i < asset.chunks; i++) {
        if (!(await assetStore.get(assetKey(code, asset.id, i)))) return json({ error: "อัปโหลดไฟล์เสียงไม่ครบ" }, 409);
      }
    }
    record.uploadComplete = true;
    await store.setJSON(code, record);
    return json({ ok: true });
  }

  if (parts.length === 6 && parts[3] === "assets") {
    const id = parts[4], index = Number(parts[5]);
    if (!/^[a-z0-9_-]{1,80}$/i.test(id) || !Number.isInteger(index) || index < 0) return json({ error: "ไฟล์ไม่ถูกต้อง" }, 400);
    const record = await store.get(code, { type: "json" });
    if (!record) return json({ error: "ไม่พบพรีเซ็ท" }, 404);
    const asset = record.assets?.find(a => a.id === id);
    if (!asset || index >= asset.chunks) return json({ error: "ไม่พบส่วนไฟล์นี้" }, 404);
    const key = assetKey(code, id, index);
    if (req.method === "PUT") {
      const bytes = await req.arrayBuffer();
      const expected = Math.min(CHUNK_BYTES, asset.size - index * CHUNK_BYTES);
      if (bytes.byteLength !== expected) return json({ error: "ขนาดส่วนไฟล์ไม่ตรงกับที่แจ้ง" }, 400);
      await assetStore.set(key, bytes);
      return json({ ok: true });
    }
    if (req.method === "GET") {
      const bytes = await assetStore.get(key, { type: "arrayBuffer" });
      if (!bytes) return json({ error: "ไม่พบส่วนไฟล์นี้" }, 404);
      return new Response(bytes, { status: 200, headers: { "content-type": "application/octet-stream", "cache-control": "public, max-age=86400" } });
    }
    return json({ error: "Method not allowed" }, 405, { allow: "GET, PUT" });
  }

  if (parts.length !== 3 || req.method !== "GET") return json({ error: "Not found" }, 404);
  const preset = await store.get(code, { type: "json" });
  if (!preset) return json({ error: "ไม่พบพรีเซ็ท" }, 404);
  if (!preset.uploadComplete) return json({ error: "การอัปโหลดชุดแชร์นี้ยังไม่เสร็จ กรุณารอแล้วลองอีกครั้ง" }, 409);
  return json(preset, 200, { "Netlify-CDN-Cache-Control": "public, max-age=86400, durable" });
};

export const config = { path: ["/api/presets", "/api/presets/*", "/api/auth/*"] };
