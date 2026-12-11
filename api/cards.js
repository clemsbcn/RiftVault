// api/cards.js
// Récupère le catalogue des cartes depuis la galerie officielle Riot.
// Le résultat est mis en cache 24 h.

const GALLERY_URL = process.env.RIOT_GALLERY_URL || "https://riftbound.leagueoflegends.com/en-us/card-gallery/";
const FALLBACK_URL = process.env.CARDS_FALLBACK_URL || "";
const DAY = 24 * 60 * 60 * 1000;

let cache = null;
let cacheAt = 0;

const REGIONS = [
  "Demacia", "Noxus", "Ionia", "Freljord", "Piltover", "Zaun", "Shurima", "Targon",
  "Bilgewater", "Shadow Isles", "Ixtal", "Void", "Bandle City"
];

const RUNE_MAP = {
  fury: "fury", fureur: "fury", red: "fury",
  calm: "calm", calme: "calm", green: "calm",
  mind: "mind", esprit: "mind", blue: "mind",
  body: "body", corps: "body", orange: "body",
  chaos: "chaos", purple: "chaos",
  order: "order", ordre: "order", yellow: "order"
};

/* Lit la VRAIE valeur d'un champ Riot.
   Exemple : { label: "Rarity", value: { label: "Uncommon" } } donne "Uncommon"
   (et non plus "Rarity"). */
function val(v) {
  if (v == null) return "";
  if (typeof v === "string" || typeof v === "number") return String(v);
  if (Array.isArray(v)) return v.map(val).filter(Boolean).join(", ");
  if (typeof v === "object") {
    if (v.richText != null) return val(v.richText);
    if (typeof v.body === "string") return v.body;
    if (v.value != null) return val(v.value);
    if (Array.isArray(v.values)) return val(v.values);
    if (Array.isArray(v.type)) return val(v.type);
    if (Array.isArray(v.tags)) return val(v.tags);
    return val(v.label ?? v.name ?? v.title ?? v.text ?? v.id ?? "");
  }
  return "";
}

/* Transforme un champ en liste de valeurs (pour les runes, les tags, etc.) */
function list(v) {
  if (v == null) return [];
  if (Array.isArray(v)) return v.flatMap(list);
  if (typeof v === "object") {
    if (Array.isArray(v.values)) return list(v.values);
    if (Array.isArray(v.tags)) return list(v.tags);
    if (Array.isArray(v.type)) return list(v.type);
    if (v.value != null) return list(v.value);
    const out = [];
    if (v.label != null) out.push(String(v.label));
    if (v.id != null && String(v.id) !== String(v.label)) out.push(String(v.id));
    return out;
  }
  const s = val(v);
  return s ? [s] : [];
}

function findImage(o, depth = 0) {
  if (!o || depth > 5) return "";
  if (typeof o === "string") return /^https?:\/\/.+\.(png|jpe?g|webp)(\?.*)?$/i.test(o) ? o : "";
  if (typeof o !== "object") return "";
  const keys = Object.keys(o).sort((a, b) =>
    (/image|art|img|url/i.test(b) ? 1 : 0) - (/image|art|img|url/i.test(a) ? 1 : 0));
  for (const k of keys) {
    const r = findImage(o[k], depth + 1);
    if (r) return r;
  }
  return "";
}

function get(o, ...keys) {
  for (const k of keys) if (o && o[k] != null && o[k] !== "") return o[k];
  return null;
}

const stripHtml = s => String(s || "")
  .replace(/<br\s*\/?>/gi, " ")
  .replace(/<[^>]+>/g, " ")
  .replace(/&amp;/g, "&").replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"')
  .replace(/\s+/g, " ")
  .trim();

function normalize(raw) {
  const name = val(get(raw, "name", "cardName", "title"));
  if (!name) return null;

  const code = val(get(raw, "publicCode", "code", "cardCode", "collectorCode"));
  const setRaw = get(raw, "set", "cardSet", "expansion", "setName");
  const codeMatch = code.match(/^([A-Z0-9]{2,5})\s*[-–]\s*0*(\d+)/i);
  const setId = (setRaw && typeof setRaw === "object")
    ? String(setRaw.value?.id ?? setRaw.id ?? "")
    : "";
  const set = (codeMatch?.[1] || setId || "").toUpperCase();
  const setName = val(setRaw) || set;
  const number = String(
    parseInt(val(get(raw, "collectorNumber", "number", "cardNumber"))) || codeMatch?.[2] || ""
  );

  const runes = [...new Set(
    list(get(raw, "domain", "domains", "runes", "colors", "color"))
      .map(x => RUNE_MAP[String(x).toLowerCase().trim()])
      .filter(Boolean)
  )];

  // Région : cherchée dans les tags et dans les champs qui peuvent la contenir
  const tagWords = [
    ...list(get(raw, "tags")),
    ...list(get(raw, "regions", "region")),
    ...list(get(raw, "faction", "factions")),
    ...list(get(raw, "keywords"))
  ].map(t => String(t).toLowerCase().trim());
  const region = REGIONS.find(r => tagWords.includes(r.toLowerCase())) || "";

  return {
    id: val(get(raw, "id", "cardId", "uuid")) || code || name,
    name,
    code,
    set,
    number,
    setName,
    type: val(get(raw, "cardType", "type")),
    superType: val(get(raw, "superType", "supertype")),
    rarity: val(get(raw, "rarity")),
    runes,
    region,
    energy: val(get(raw, "energy", "cost")),
    might: val(get(raw, "might", "power")),
    text: stripHtml(val(get(raw, "text", "description", "rulesText", "effect"))).slice(0, 600),
    image: findImage(get(raw, "cardImage", "image", "images", "art")) || findImage(raw)
  };
}

function findCardArrays(node, out = [], depth = 0) {
  if (!node || depth > 16) return out;
  if (Array.isArray(node)) {
    const objs = node.filter(x => x && typeof x === "object" && !Array.isArray(x));
    if (objs.length >= 20) {
      const ok = objs.filter(x => ("name" in x || "cardName" in x) && findImage(x)).length;
      if (ok >= objs.length * 0.6) out.push(objs);
    }
    for (const x of node) findCardArrays(x, out, depth + 1);
  } else if (typeof node === "object") {
    for (const k in node) findCardArrays(node[k], out, depth + 1);
  }
  return out;
}

function extract(json) {
  const arrays = findCardArrays(json);
  if (!arrays.length) throw new Error("Aucune liste de cartes trouvée dans les données");
  const best = arrays.sort((a, b) => b.length - a.length)[0];
  const seen = new Set();
  const cards = [];
  const raws = {};
  for (const raw of best) {
    const c = normalize(raw);
    if (c && !seen.has(c.id)) {
      seen.add(c.id);
      cards.push(c);
      raws[c.id] = raw;
    }
  }
  return { cards, raws };
}

async function fromRiot() {
  const r = await fetch(GALLERY_URL, {
    headers: { "User-Agent": "Mozilla/5.0 (RiftVault)", "Accept-Language": "en-US,en;q=0.9" }
  });
  if (!r.ok) throw new Error("Galerie Riot : HTTP " + r.status);
  const html = await r.text();
  const m = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (!m) throw new Error("Données de la galerie Riot introuvables (format changé ?)");
  return extract(JSON.parse(m[1]));
}

async function fromUrl(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error("Source de secours : HTTP " + r.status);
  return extract(await r.json());
}

function countBy(cards, fn) {
  const out = {};
  for (const c of cards) {
    const keys = [].concat(fn(c));
    if (!keys.length) keys.push("(aucune)");
    for (const k of keys) {
      const key = k || "(aucune)";
      out[key] = (out[key] || 0) + 1;
    }
  }
  return out;
}

export default async function handler(req, res) {
  try {
    const now = new Date().getTime();
    if (!cache || now - cacheAt > DAY) {
      let result, source;
      try {
        result = await fromRiot();
        source = "Galerie Riot";
      } catch (e) {
        console.error("Riot :", e.message);
        if (!FALLBACK_URL) throw e;
        result = await fromUrl(FALLBACK_URL);
        source = "Source de secours";
      }
      cache = {
        cards: result.cards,
        raws: result.raws,
        source,
        updated: new Date().toISOString()
      };
      cacheAt = now;
    }

    if (req.query?.debug) {
      const search = String(req.query.name || "").toLowerCase().trim();

      // Mode recherche : /api/cards?debug=1&name=jinx
      if (search) {
        const found = cache.cards.filter(c => c.name.toLowerCase().includes(search)).slice(0, 3);
        return res.status(200).json({
          search,
          found: found.length,
          cards: found,
          raw: found.map(c => cache.raws[c.id])
        });
      }

      // Mode stats : /api/cards?debug=1
      const cards = cache.cards;
      return res.status(200).json({
        source: cache.source,
        count: cards.length,
        stats: {
          sets: countBy(cards, c => c.set + " – " + c.setName),
          types: countBy(cards, c => c.type),
          superTypes: countBy(cards, c => c.superType),
          rarities: countBy(cards, c => c.rarity),
          runes: countBy(cards, c => c.runes),
          regions: countBy(cards, c => c.region)
        },
        firstCards: cards.slice(0, 3)
      });
    }

    res.setHeader("Cache-Control", "s-maxage=86400, stale-while-revalidate=3600");
    res.status(200).json({ cards: cache.cards, source: cache.source, updated: cache.updated });
  } catch (e) {
    console.error(e);
    res.status(502).json({ error: e.message });
  }
}
