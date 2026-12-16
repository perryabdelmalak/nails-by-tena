/**
 * Nails by Tena, natural-language price estimate.
 *
 * Holds the Workers AI binding (env.AI). No token ever reaches the page.
 * The price list is NOT stored here: the page sends the same list it renders
 * from its calculator data block, so there is exactly one source of truth.
 * The model only maps words (and an optional photo) onto item ids.
 * All arithmetic happens in the page.
 */

const MODEL = "@cf/meta/llama-4-scout-17b-16e-instruct";
const MAX_TEXT = 600;
const MAX_IMAGE_CHARS = 2600000; // ~1.9 MB of base64 payload
const MAX_BODY_BYTES = 3500000;

const ALLOWED_ORIGINS = ["https://www.nailsbytena.com", "https://nailsbytena.com"];

const KINDS = ["service", "tier_full", "tier_nails", "extra", "broken_nails", "other_salon_removal"];

const SCHEMA = {
  type: "object",
  properties: {
    items: {
      type: "array",
      items: {
        type: "object",
        properties: {
          kind: { type: "string", enum: KINDS },
          id: { type: "string" },
          qty: { type: "integer" },
        },
        required: ["kind", "id", "qty"],
      },
    },
    note: { type: "string" },
    confidence: { type: "number" },
    dropped: { type: "array", items: { type: "string" } },
  },
  required: ["items", "note", "confidence"],
};

const SYSTEM_PROMPT =
  "You convert a nail salon client's own words into structured line items from the salon's fixed price list. " +
  "You never invent services, ids or prices, and you never do arithmetic. " +
  "You answer with JSON only.";

function cors(origin) {
  const allow = ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0];
  return {
    "Access-Control-Allow-Origin": allow,
    "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
    "Access-Control-Allow-Headers": "content-type",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

function json(obj, status, headers) {
  return new Response(JSON.stringify(obj), {
    status: status || 200,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...(headers || {}) },
  });
}

/* ---------------- pricing payload: shape checks only ---------------- */

const isNum = (v) => typeof v === "number" && isFinite(v) && v >= 0 && v <= 100000;
const isId = (v) => typeof v === "string" && /^[a-z0-9-]{1,40}$/.test(v);
const isName = (v) => typeof v === "string" && v.trim().length > 0 && v.length <= 120;
const intIn = (v, lo, hi, dflt) => (typeof v === "number" && isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : dflt);

function cleanPricing(p) {
  if (!p || typeof p !== "object") return null;
  const services = (Array.isArray(p.services) ? p.services : [])
    .filter((s) => s && isId(s.id) && isName(s.name) && isNum(s.price))
    .slice(0, 20)
    .map((s) => ({ id: s.id, name: s.name.trim(), price: s.price }));
  const tiers = (Array.isArray(p.tiers) ? p.tiers : [])
    .filter((t) => t && isId(t.id) && isName(t.name) && isNum(t.full) && isNum(t.per))
    .slice(0, 6)
    .map((t) => ({ id: t.id, name: t.name.trim(), styles: isName(t.styles || "") ? String(t.styles).slice(0, 160) : "", full: t.full, per: t.per }));
  const extras = (Array.isArray(p.extras) ? p.extras : [])
    .filter((e) => e && isId(e.id) && isName(e.name) && isNum(e.price))
    .slice(0, 12)
    .map((e) => ({ id: e.id, name: e.name.trim(), price: e.price }));
  if (!services.length && !tiers.length) return null;
  return {
    services,
    tiers,
    extras,
    refillIncluded: intIn(p.refillIncluded, 0, 10, 2),
    brokenPrice: isNum(p.brokenPrice) ? p.brokenPrice : 0,
    removalOther: isNum(p.removalOther) ? p.removalOther : 0,
    nailsPerSet: intIn(p.nailsPerSet, 1, 10, 10),
  };
}

/* ---------------- prompt ---------------- */

const egp = (n) => "E£" + n;

function buildPrompt(pricing, text, hasImage, locale, serviceId) {
  const L = [];
  L.push("PRICE LIST. Use these ids exactly. Nothing else exists.");
  L.push("services (pick at most one, qty 1):");
  pricing.services.forEach((s) => L.push(`- ${s.id} | ${s.name} | ${egp(s.price)}`));
  if (pricing.tiers.length) {
    L.push("design tiers (full set = all " + pricing.nailsPerSet + " nails, or priced per nail):");
    pricing.tiers.forEach((t) =>
      L.push(`- ${t.id} | ${t.name}${t.styles ? " (" + t.styles + ")" : ""} | full set ${egp(t.full)} | per nail ${egp(t.per)}`)
    );
  }
  if (pricing.extras.length) {
    L.push("extras (priced each):");
    pricing.extras.forEach((e) => L.push(`- ${e.id} | ${e.name} | ${egp(e.price)}`));
  }
  const chosen = pricing.services.find((s) => s.id === serviceId) || null;
  L.push("");
  L.push("THE SERVICE IS NOT YOUR JOB.");
  if (chosen) {
    L.push(`The client already chose their service on the page: ${chosen.name} (${chosen.id}). The page adds that line itself.`);
  } else {
    L.push("The client chooses their service on the page. The page adds that line itself.");
  }
  L.push('Never output an item of kind "service". Map only the design tiers, extras and broken-nail repairs.');
  L.push("");
  L.push("SPECIAL RULES");
  L.push(`- A Gel Refill includes ${pricing.refillIncluded} broken nails. Each broken nail after that costs ${egp(pricing.brokenPrice)}. Use kind "broken_nails" with id "broken" and qty = number of broken nails, only when the client mentions broken nails or a refill.`);
  L.push(`- A new client who has nails on from another salon and books a service pays ${egp(pricing.removalOther)} extra: kind "other_salon_removal", id "other-salon", qty 1.`);
  L.push("");
  L.push("HOW TO MAP");
  L.push('- A design on all nails, or "a full set" of that design: kind "tier_full", qty 1.');
  L.push('- A design on some nails ("chrome on two", "french on the ring fingers"): kind "tier_nails", qty = number of nails.');
  L.push("- If the client names a service in their words, ignore it: the page already has the service they chose.");
  L.push('- If the client asks for something the list does not have (acrylic, pedicure, hair, lashes), do not add an item. Put a short entry in "dropped".');
  L.push("- Never output prices, totals or arithmetic.");
  if (hasImage) {
    L.push("");
    L.push("A PHOTO OF THE DESIRED DESIGN IS ATTACHED. Read the design from the photo: french tips, chrome, cat-eye, ombre, glitter, foil, aurora, gems or Swarovski, 3D elements, hand-painted art, and how many nails carry art. Map what you see onto the tiers above, and treat the client's words as the stronger signal when they disagree. If the photo is unclear, lower confidence and say what was unclear in the note.");
  }
  L.push("");
  L.push("OUTPUT: one JSON object, no prose, no code fences:");
  L.push('{"items":[{"kind":"service|tier_full|tier_nails|extra|broken_nails|other_salon_removal","id":"<id from the list>","qty":1}],"note":"<one sentence, max 140 characters, in the client\'s language: what you assumed or could not place>","confidence":0.0,"dropped":["<what the list does not cover>"]}');
  L.push('"confidence" is 0 to 1: how sure you are that the items match what the client wants.');
  L.push(locale === "ar" ? 'Write the "note" in Egyptian Arabic.' : 'Write the "note" in English.');
  L.push("");
  L.push(text ? `CLIENT WORDS:\n"""${text}"""` : "CLIENT WORDS: none, use the photo only.");
  return L.join("\n");
}

/* ---------------- output handling ---------------- */

function extractJson(raw) {
  if (typeof raw !== "string") {
    if (raw && typeof raw === "object") return raw;
    return null;
  }
  let s = raw.trim();
  s = s.replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
  const a = s.indexOf("{");
  const b = s.lastIndexOf("}");
  if (a < 0 || b <= a) return null;
  try {
    return JSON.parse(s.slice(a, b + 1));
  } catch {
    return null;
  }
}

function validateItems(parsed, pricing) {
  const tierIds = new Set(pricing.tiers.map((t) => t.id));
  const extraIds = new Set(pricing.extras.map((e) => e.id));
  const items = [];
  const dropped = [];
  const seen = new Set();

  for (const raw of Array.isArray(parsed.items) ? parsed.items.slice(0, 12) : []) {
    if (!raw || typeof raw !== "object") continue;
    const kind = String(raw.kind || "");
    const id = String(raw.id || "");
    let qty = intIn(raw.qty, 0, 20, 1);
    if (KINDS.indexOf(kind) < 0) { dropped.push(id || kind || "unreadable item"); continue; }
    if (kind === "service") { dropped.push(id || "service"); continue; }
    if ((kind === "tier_full" || kind === "tier_nails") && !tierIds.has(id)) { dropped.push(id); continue; }
    if (kind === "extra" && !extraIds.has(id)) { dropped.push(id); continue; }
    if (kind === "broken_nails" && id !== "broken") { dropped.push(id); continue; }
    if (kind === "other_salon_removal" && id !== "other-salon") { dropped.push(id); continue; }
    if (kind === "service" || kind === "tier_full" || kind === "other_salon_removal") qty = 1;
    if (kind === "tier_nails") qty = Math.min(pricing.nailsPerSet, qty);
    if (qty <= 0) continue;
    const key = kind + ":" + id;
    if (seen.has(key)) continue;
    seen.add(key);
    items.push({ kind, id, qty });
  }

  for (const d of Array.isArray(parsed.dropped) ? parsed.dropped.slice(0, 6) : []) {
    if (typeof d === "string" && d.trim()) dropped.push(d.trim().slice(0, 120));
  }

  const note = typeof parsed.note === "string" ? parsed.note.trim().slice(0, 200) : "";
  let confidence = typeof parsed.confidence === "number" && isFinite(parsed.confidence) ? parsed.confidence : 0.5;
  confidence = Math.min(1, Math.max(0, confidence));
  return { items, note, confidence, dropped: [...new Set(dropped)].slice(0, 6) };
}

function isQuotaError(err) {
  const s = ((err && (err.message || err.toString())) || "").toLowerCase();
  return /neuron|allocation|quota|rate limit|too many|429|capacity|limit exceeded|budget/.test(s);
}

/* ---------------- AI calls ---------------- */

function dataUrlToBytes(dataUrl) {
  const comma = dataUrl.indexOf(",");
  if (comma < 0) return null;
  try {
    const bin = atob(dataUrl.slice(comma + 1));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

/**
 * One model handles words and photos. Three call shapes are tried in order so a
 * model or account difference degrades instead of failing:
 *  1. chat messages with guided_json (schema-locked JSON)
 *  2. chat messages, plain
 *  3. prompt + image bytes (the older multimodal shape)
 */
async function runModel(env, prompt, image, imageBytes) {
  const messages = [
    { role: "system", content: SYSTEM_PROMPT },
    { role: "user", content: prompt },
  ];

  if (image) {
    const withImage = [
      { role: "system", content: SYSTEM_PROMPT },
      {
        role: "user",
        content: [
          { type: "text", text: prompt },
          { type: "image_url", image_url: { url: image } },
        ],
      },
    ];
    try {
      return await env.AI.run(MODEL, { messages: withImage, max_tokens: 700, guided_json: SCHEMA });
    } catch (e) {
      if (isQuotaError(e)) throw e;
    }
    try {
      return await env.AI.run(MODEL, { messages: withImage, max_tokens: 700 });
    } catch (e) {
      if (isQuotaError(e)) throw e;
    }
    if (imageBytes) {
      return await env.AI.run(MODEL, { prompt: SYSTEM_PROMPT + "\n\n" + prompt, image: Array.from(imageBytes), max_tokens: 700 });
    }
    throw new Error("image input not accepted");
  }

  try {
    return await env.AI.run(MODEL, { messages, max_tokens: 700, guided_json: SCHEMA });
  } catch (e) {
    if (isQuotaError(e)) throw e;
    return env.AI.run(MODEL, { messages, max_tokens: 700 });
  }
}

/* ---------------- soft per-IP limit (per isolate) ---------------- */

const hits = new Map();
function overLimit(ip) {
  const now = Date.now();
  const windowMs = 10 * 60 * 1000;
  const list = (hits.get(ip) || []).filter((t) => now - t < windowMs);
  list.push(now);
  hits.set(ip, list);
  if (hits.size > 500) hits.clear();
  return list.length > 20;
}

/* ---------------- handler ---------------- */

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin") || "";
    const headers = cors(origin);

    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });

    if (url.pathname === "/health" || url.pathname === "/") {
      return json({ ok: true, service: "tena-estimate", model: MODEL }, 200, headers);
    }
    if (url.pathname !== "/estimate") return json({ ok: false, error: "not_found" }, 404, headers);
    if (request.method !== "POST") return json({ ok: false, error: "method" }, 405, headers);

    const len = Number(request.headers.get("content-length") || 0);
    if (len > MAX_BODY_BYTES) return json({ ok: false, error: "too_large", message: "That photo is too big. Try a smaller one." }, 413, headers);

    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    if (overLimit(ip)) {
      return json({ ok: false, error: "busy", message: "Lots of requests right now. Please wait a minute and try again." }, 429, headers);
    }

    let body;
    try {
      body = await request.json();
    } catch {
      return json({ ok: false, error: "bad_json" }, 400, headers);
    }

    const text = String(body.text || "").replace(/\s+/g, " ").trim().slice(0, MAX_TEXT);
    let image = typeof body.image === "string" && body.image.startsWith("data:image/") ? body.image : "";
    if (image.length > MAX_IMAGE_CHARS) image = "";
    const locale = body.locale === "ar" ? "ar" : "en";
    const serviceId = typeof body.service === "string" ? body.service : "";
    const pricing = cleanPricing(body.pricing);
    if (!pricing) return json({ ok: false, error: "bad_pricing", message: "The price list did not arrive. Reload the page and try again." }, 400, headers);
    if (!text && !image) return json({ ok: false, error: "empty", message: "Tell me what you want, or add a photo." }, 400, headers);

    const prompt = buildPrompt(pricing, text, !!image, locale, serviceId);
    const bytes = image ? dataUrlToBytes(image) : null;
    const started = Date.now();
    let out;
    try {
      out = await runModel(env, prompt, image, bytes);
    } catch (e) {
      if (isQuotaError(e)) {
        return json({ ok: false, error: "quota", message: "The estimate helper has used today's free limit. Use the calculator above, or message Tena on WhatsApp." }, 429, headers);
      }
      return json({ ok: false, error: "model_error", message: "The estimate helper is not answering right now. Use the calculator above, or message Tena on WhatsApp.", detail: String((e && e.message) || e).slice(0, 200) }, 502, headers);
    }

    const raw = typeof out === "string" ? out : out && out.response;
    let parsed = extractJson(raw);

    if (!parsed) {
      // One repair attempt: hand the broken answer back and ask for JSON only.
      try {
        const fix = await runModel(env, prompt + "\n\nYour previous answer was not valid JSON. Return only the JSON object described above.", null, null);
        parsed = extractJson(typeof fix === "string" ? fix : fix && fix.response);
      } catch (e) {
        if (isQuotaError(e)) {
          return json({ ok: false, error: "quota", message: "The estimate helper has used today's free limit. Use the calculator above, or message Tena on WhatsApp." }, 429, headers);
        }
      }
    }
    if (!parsed) {
      return json({ ok: false, error: "unreadable", message: "I could not read that. Try saying it a different way, or use the calculator above." }, 200, headers);
    }

    const clean = validateItems(parsed, pricing);
    const chosen = pricing.services.find((s) => s.id === serviceId) || null;
    if (!clean.items.length && !chosen) {
      return json({
        ok: false,
        error: "no_match",
        message: "I could not match that to Tena's price list. Try naming the service and the design, or use the calculator above.",
        dropped: clean.dropped,
      }, 200, headers);
    }

    return json({
      ok: true,
      items: clean.items,
      note: clean.note,
      confidence: clean.confidence,
      dropped: clean.dropped,
      service: chosen ? chosen.id : null,
      model: MODEL,
      ms: Date.now() - started,
    }, 200, headers);
  },
};
