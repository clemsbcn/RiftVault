// api/cards.js
// Récupère le catalogue des cartes depuis la galerie officielle Riot.
// Le résultat est gardé en mémoire 24 h.
//
// Tests :
//   /api/cards?debug=1            -> statistiques + 3 premières cartes
//   /api/cards?debug=1&name=jinx  -> cartes qui contiennent "jinx" + données brutes

const GALLERY_URL = process.env.RIOT_GALLERY_URL || "https://riftbound.leagueoflegends.com/en-us/card-gallery/";
const FALLBACK_URL = process.env.CARDS_FALLBACK_URL || "";
const DAY = 24 * 60 * 60 * 1000;

let cache = null;
let cacheAt = 0;

const REGIONS = [
  "Demacia", "Noxus", "Ionia", "Freljord", "Piltover", "Zaun", "Shurima", "Targon",
  "Mount Targon", "Bilgewater", "Shadow Isles", "Ixtal", "Void", "The Void", "Bandle City"
];

const RUNE_MAP = {
  fury: "fury", fureur: "fury",
  calm: "calm", calme: "calm",
  mind: "mind", esprit: "mind",
  body: "body", corps: "body",
  chaos: "chaos",
  order: "order", ordre: "order"
};

/* ---------- Lecture des champs Riot ----------
   Riot range les infos ainsi : { label: "Rarity", value: { id: "rare", label: "Rare" } }
   "label" au premier niveau = titre de la rubrique, on prend donc la VALEUR. */
function fieldValues(f) {
  if (f == null || f === "") return [];
  if (typeof f !== "object") return [String(f)];
  if (Array.isArray(f)) return f.flatMap(fieldValues);
  if (f.value !== undefined) return fieldValues(f.value);
  if (Array.isArray(f.values)) return f.values.flatMap(fieldValues);
  if (Array.isArray(f.tags)) return f.tags.map(String);
  if (Array.isArray(f.type)) return f.type.flatMap(fieldValues);
  if (f.label != null) return [String(f.label)];
  if (f.name != null) return [String(f.name)];
  if (f.id != null) return [String(f.id)];
  return [];
}

const first = f => fieldValues(f)[0] || "";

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

/* Texte de la carte : HTML -> texte, et symboles Riot -> texte lisible */
function cleanText(s) {
  return String(s || "")
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/:rb_energy_(\d+):/g, "[$1]")
    .replace(/:rb_rune_(\w+):/g, (m, r) => "[" + r.charAt(0).toUpperCase() + r.slice(1) + "]")
    .replace(/:rb_might:/g, "⚔")
    .replace(/:rb_exhaust:/g, "↷")
    .replace(/:rb_(\w+):/g, "[$1]")
    .replace(/\s+/g, " ")
    .trim();
}

function cardText(raw) {
  const t = raw.text;
  if (t && typeof t === "object") {
    const body = t.richText?.body ?? t.body ?? (typeof t.richText === "string" ? t.richText : "");
    if (body) return cleanText(body);
  }
  if (typeof t === "string") return cleanText(t);
  const alt = raw.cardImage?.accessibilityText || "";
  return cleanText(alt.replace(/^Riftbound [^:]+:[^.]*\.\s*/, ""));
}

function normalize(raw) {
  const name = first(raw.name ?? raw.cardName ?? raw.title);
  if (!name) return null;

  const code = first(raw.publicCode ?? raw.code ?? raw.cardCode);
  const codeMatch = code.match(/^([A-Z0-9]{2,5})\s*[-–]\s*0*(\d+)/i);
  const set = (codeMatch?.[1] || raw.set?.value?.id || "").toString().toUpperCase();
  const setName = first(raw.set) || set;
  const number = String(parseInt(first(raw.collectorNumber)) || codeMatch?.[2] || "");

  const cardType = raw.cardType || {};
  const type = fieldValues(cardType.type ?? raw.type).join(", ");
  const superType = fieldValues(cardType.superType ?? raw.superType).join(", ");

  const runes = [...new Set(
    fieldValues(raw.domain ?? raw.domains ?? raw.runes)
      .map(x => RUNE_MAP[x.toLowerCase().trim()])
      .filter(Boolean)
  )];

  const tags = fieldValues(raw.tags);
  const regions = REGIONS.filter(r => tags.some(t => t.toLowerCase() === r.toLowerCase()));

  return {
    id: first(raw.id) || code || name,
    name,
    subtitle: first(raw.subtitle),
    code,
    set,
    number,
    setName,
    type,
    superType,
    rarity: first(raw.rarity),
    runes,
    region: regions[0] || "",
    regions,
    regionInferred: false,
    tags,
    energy: first(raw.energy),
    might: first(raw.might),
    power: first(raw.power),
    artist: fieldValues(raw.illustrator).join(", "),
    orientation: first(raw.orientation) || "portrait",
    text: cardText(raw).slice(0, 600),
    image: raw.cardImage?.url || findImage(raw.cardImage ?? raw.image ?? raw.images) || findImage(raw)
  };
}

/* Certaines cartes de champion n'ont pas de tag de région (ex. Jinx de Vendetta).
   On reprend la région d'une autre carte du même champion. */
function inferRegions(cards) {
  const byTag = {};
  for (const c of cards) {
    if (!c.region) continue;
    for (const t of c.tags) {
      const k = t.toLowerCase();
      if (REGIONS.some(r => r.toLowerCase() === k)) continue;
      if (!byTag[k]) byTag[k] = c.region;
    }
  }
  for (const c of cards) {
    if (c.region) continue;
    const isChampionLike = /champion/i.test(c.superType) || /legend/i.test(c.type);
    if (!isChampionLike) continue;
    const keys = [...c.tags.map(t => t.toLowerCase()), c.name.toLowerCase()];
    const found = keys.map(k => byTag[k]).find(Boolean);
    if (found) {
      c.region = found;
      c.regions = [found];
      c.regionInferred = true;
    }
  }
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
  const raws = [];
  for (const raw of best) {
    const c = normalize(raw);
    if (c && !seen.has(c.id)) {
      seen.add(c.id);
      cards.push(c);
      raws.push(raw);
    }
  }
  inferRegions(cards);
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

function count(cards, fn) {
  const out = {};
  for (const c of cards) {
    const vals = fn(c);
    const list = Array.isArray(vals) ? (vals.length ? vals : ["(aucune)"]) : [vals || "(aucune)"];
    for (const v of list) out[v] = (out[v] || 0) + 1;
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
      cache = { cards: result.cards, raws: result.raws, source, updated: new Date().toISOString() };
      cacheAt = now;
    }

    if (req.query?.debug) {
      const search = String(req.query.name || "").toLowerCase().trim();
      if (search) {
        const idx = [];
        cache.cards.forEach((c, i) => { if (c.name.toLowerCase().includes(search)) idx.push(i); });
        return res.status(200).json({
          search,
          found: idx.length,
          cards: idx.slice(0, 10).map(i => cache.cards[i]),
          raw: idx.slice(0, 3).map(i => cache.raws[i])
        });
      }
      return res.status(200).json({
        source: cache.source,
        count: cache.cards.length,
        stats: {
          sets: count(cache.cards, c => c.set + " – " + c.setName),
          types: count(cache.cards, c => c.type),
          superTypes: count(cache.cards, c => c.superType),
          rarities: count(cache.cards, c => c.rarity),
          runes: count(cache.cards, c => c.runes),
          regions: count(cache.cards, c => c.region),
          regionsInferred: cache.cards.filter(c => c.regionInferred).length
        },
        firstCards: cache.cards.slice(0, 3)
      });
    }

    res.setHeader("Cache-Control", "s-maxage=86400, stale-while-revalidate=3600");
    res.status(200).json({ cards: cache.cards, source: cache.source, updated: cache.updated });
  } catch (e) {
    console.error(e);
    res.status(502).json({ error: e.message });
  }
}
