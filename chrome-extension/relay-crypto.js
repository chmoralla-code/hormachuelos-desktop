// End-to-end protection for the cloud link between the app and the extension.
//
// The account's channel ("chrome-link-<user id>") is open to every session of
// the account, so a stolen password would otherwise let someone else's app
// drive this Chrome, or someone else's extension send tasks to this PC. So
// each side keeps its own ECDH P-256 key, the person pairs the two once by
// seeing the same six-digit code on both screens, and every message between
// paired keys is sealed with AES-GCM under a key only those two can derive.
// The server and other sessions see only ciphertext.
//
// Shared as-is by the extension (cloud.js) and the app (src/chrome-relay.ts),
// so the two can never drift apart. Plain WebCrypto: works in the worker, the
// app's window and Node's tests.

const ECDH = { name: "ECDH", namedCurve: "P-256" };
/** A sealed message older (or newer) than this is refused. */
export const MAX_AGE_MS = 120000;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function b64(bytes) {
  let text = "";
  for (const byte of new Uint8Array(bytes)) text += String.fromCharCode(byte);
  return btoa(text);
}

function unb64(text) {
  const raw = atob(text);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

/**
 * This side's key: loaded from `stored` (a JWK pair), else made and handed
 * to `save`. `pub` is the public key as base64 of its raw form.
 */
export async function loadIdentity(stored, save) {
  let pair = stored && stored.privateKey && stored.publicKey ? stored : null;
  if (!pair) {
    const made = await crypto.subtle.generateKey(ECDH, true, ["deriveBits"]);
    pair = {
      privateKey: await crypto.subtle.exportKey("jwk", made.privateKey),
      publicKey: await crypto.subtle.exportKey("jwk", made.publicKey),
    };
    await save(pair);
  }
  const privateKey = await crypto.subtle.importKey("jwk", pair.privateKey, ECDH, false, ["deriveBits"]);
  const publicKey = await crypto.subtle.importKey("jwk", pair.publicKey, ECDH, true, []);
  const pub = b64(await crypto.subtle.exportKey("raw", publicKey));
  return { pub, privateKey };
}

/** The six digits both screens show for a pair of keys ("123 456"). */
export async function pairCode(a, b) {
  const [first, second] = [a, b].sort();
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(`${first}|${second}`)));
  const value = ((digest[0] << 24) | (digest[1] << 16) | (digest[2] << 8) | digest[3]) >>> 0;
  const digits = String(value % 1000000).padStart(6, "0");
  return `${digits.slice(0, 3)} ${digits.slice(3)}`;
}

/**
 * Sealing and opening for one identity. `seal(peer, to, message)` gives the
 * text to send; `open(peer, to, text)` gives the message back, or null for
 * anything not sealed by `peer` for `to` within MAX_AGE_MS, or seen before.
 */
export function makeSealer(identity) {
  const keys = new Map();
  const seen = new Map();
  /** Texts being opened now: `seen` is only written once the decrypt has finished. */
  const opening = new Set();

  async function keyFor(peer) {
    let key = keys.get(peer);
    if (!key) {
      key = (async () => {
        const peerKey = await crypto.subtle.importKey("raw", unb64(peer), ECDH, false, []);
        const bits = await crypto.subtle.deriveBits({ name: "ECDH", public: peerKey }, identity.privateKey, 256);
        const base = await crypto.subtle.importKey("raw", bits, "HKDF", false, ["deriveKey"]);
        const [first, second] = [identity.pub, peer].sort();
        return crypto.subtle.deriveKey(
          { name: "HKDF", hash: "SHA-256", salt: encoder.encode("hormachuelos-chrome-link"), info: encoder.encode(`${first}|${second}`) },
          base,
          { name: "AES-GCM", length: 256 },
          false,
          ["encrypt", "decrypt"],
        );
      })();
      keys.set(peer, key);
    }
    return key;
  }

  return {
    async seal(peer, to, message) {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const plain = encoder.encode(JSON.stringify({ to, t: Date.now(), m: message }));
      const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await keyFor(peer), plain);
      return `${b64(iv)}.${b64(sealed)}`;
    },
    async open(peer, to, text, now = Date.now()) {
      if (typeof text !== "string") return null;
      const [iv, body] = text.split(".");
      if (!iv || !body) return null;
      for (const [nonce, at] of seen) if (now - at > 2 * MAX_AGE_MS) seen.delete(nonce);
      // A replayed message carries the same nonce: refused the second time. A
      // copy that arrives while the first is still being opened is told apart by
      // its text, since the first is not in `seen` yet (an exact copy of the text
      // is the only thing refused here, so a forged body cannot block a real one).
      if (seen.has(iv) || opening.has(text)) return null;
      opening.add(text);
      try {
        let plain;
        try {
          plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(iv) }, await keyFor(peer), unb64(body));
        } catch {
          return null;
        }
        let parsed;
        try {
          parsed = JSON.parse(decoder.decode(plain));
        } catch {
          return null;
        }
        if (parsed?.to !== to || !(Math.abs(now - Number(parsed.t)) <= MAX_AGE_MS)) return null;
        seen.set(iv, now);
        return parsed.m;
      } finally {
        opening.delete(text);
      }
    },
  };
}

/** Cut text into channel-sized pieces, all under one random key. */
export function cut(text, size) {
  const key = crypto.randomUUID();
  const of = Math.max(1, Math.ceil(text.length / size));
  const out = [];
  for (let n = 0; n < of; n++) out.push({ key, n, of, data: text.slice(n * size, (n + 1) * size) });
  return out;
}

/** Joins pieces again: `add` returns the whole text once its last piece is in. */
export function makeJoiner(ttlMs = 60000) {
  const pieces = new Map();
  return {
    add({ key, n, of, data }, now = Date.now()) {
      if (typeof key !== "string" || typeof data !== "string" || !Number.isInteger(n) || !Number.isInteger(of) || of < 1 || of > 2000 || n < 0 || n >= of) return null;
      for (const [stale, entry] of pieces) if (now - entry.at > ttlMs) pieces.delete(stale);
      const entry = pieces.get(key) ?? { parts: new Array(of), got: 0, at: now, of };
      if (entry.of !== of) return null;
      if (entry.parts[n] === undefined) entry.got++;
      entry.parts[n] = data;
      if (entry.got < of) {
        pieces.set(key, entry);
        return null;
      }
      pieces.delete(key);
      return entry.parts.join("");
    },
    clear() {
      pieces.clear();
    },
  };
}
