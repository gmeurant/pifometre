// Pifomètre : chiffrage de tickets scrum à vue de nez. Serveur HTTP (fichiers, API) et WebSocket (salons).
// Les salons vivent en mémoire et sont sauvegardés dans DATA_DIR/salons.json, pour survivre à un redémarrage.
//
// Sécurité (l'appli peut être exposée sur Internet, sans compte) :
// - chaque participant a un identifiant public (vu de tous) et un jeton secret (pour se reconnecter) ;
// - les objets indexés par des identifiants venus du réseau sont lus avec own() : pas de « __proto__ » ;
// - tout est borné : salons, participants, US, taille des textes, messages par seconde, connexions par adresse ;
// - les fichiers servis sont une liste fixe chargée au démarrage (pas de chemin construit depuis l'URL).
import http from "node:http";
import crypto from "node:crypto";
import path from "node:path";
import { readFile, readdir, writeFile, mkdir, rename } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";
import QRCode from "qrcode";
import { DECKS, deckValues, statsOf, damageStage, applyHit, ITEMS } from "./public/regles.js";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const env = (k, d) => (process.env[k] === undefined || process.env[k] === "" ? d : Number(process.env[k]));
const PORT = env("PORT", 8080);
const PUBLIC_URL = (process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || "").replace(/\/$/, "");   // adresse publique (Render la fournit)
const DATA = process.env.DATA_DIR || path.join(DIR, "data");
const TTL_MS = env("ROOM_TTL_HOURS", 72) * 3600e3;     // salon oublié après ce délai sans visite
const EMPTY_TTL_MS = 2 * 3600e3;                        // salon créé mais où personne n'est jamais entré
const TRUST_PROXY = env("TRUST_PROXY", 0);              // nombre de proxys de confiance devant le serveur (X-Forwarded-For)

export const LIMITS = {
  rooms: env("MAX_ROOMS", 300), people: 40, stories: 150, roomText: 80_000,   // caractères d'US par salon
  title: 140, text: 6000, name: 24, roomName: 60,
  connections: env("MAX_CONNECTIONS", 1000), connectionsPerIp: env("MAX_CONNECTIONS_PER_IP", 20),
  payload: 64_000, outBuffer: 2_000_000,
};

const rooms = new Map();                 // id → salon
const clients = new Map();               // ws → { roomId, pid, ip, bucket }
const roomClients = new Map();           // id du salon → Set(ws)
let dirty = false;

const own = (obj, k) => (typeof k === "string" && Object.hasOwn(obj, k) ? obj[k] : undefined);
const hex = n => crypto.randomBytes(n).toString("hex");
const rid = (n = 6) => {                 // identifiant lisible, sans lettres ambiguës
  const a = "abcdefghjkmnpqrstuvwxyz23456789";
  return Array.from(crypto.randomBytes(n), b => a[b % a.length]).join("");
};
const clip = (s, n) => (typeof s === "string" || typeof s === "number" ? String(s) : "").slice(0, n);
const textSize = room => room.stories.reduce((t, s) => t + s.title.length + s.text.length, 0);

// --- limites de débit ------------------------------------------------------------------------------------
// Seau à jetons : `rate` par seconde, au plus `burst` d'avance.
function bucket(rate, burst) { return { rate, burst, tokens: burst, at: Date.now() }; }
function take(b, n = 1) {
  const now = Date.now();
  b.tokens = Math.min(b.burst, b.tokens + (now - b.at) / 1000 * b.rate); b.at = now;
  if (b.tokens < n) return false;
  b.tokens -= n; return true;
}
const perIp = new Map();                 // adresse → { api, create, conns }
function ipState(ip) {
  let s = perIp.get(ip);
  if (!s) perIp.set(ip, s = { api: bucket(2, 60), create: bucket(1 / 120, 10), conns: 0, at: Date.now() });
  s.at = Date.now();
  return s;
}
function clientIp(req) {
  const sock = req.socket.remoteAddress || "?";
  if (!TRUST_PROXY) return sock;
  const list = String(req.headers["x-forwarded-for"] || "").split(",").map(s => s.trim()).filter(Boolean);
  return list[list.length - TRUST_PROXY] || sock;       // les proxys ajoutent à droite : on ne croit que les leurs
}

// --- salons ----------------------------------------------------------------------------------------------
function newRoom(name, deck) {
  let id; do id = rid(); while (rooms.has(id));
  const room = {
    id, name: clip(name, LIMITS.roomName).trim() || "Salon sans nom", ownerKey: hex(16),
    facilitator: null, deck: own(DECKS, deck) ? deck : "fibonacci", customDeck: [], autoReveal: false, openBacklog: true,
    revealed: false, votes: {}, stories: [], current: null, timer: null,
    people: {}, log: [], createdAt: Date.now(), lastActive: Date.now(), everJoined: false,
  };
  rooms.set(id, room);
  dirty = true;
  return room;
}
function dropRoom(id) {
  rooms.delete(id); dirty = true;
  for (const ws of roomClients.get(id) || []) ws.close(4004, "salon supprimé");
  roomClients.delete(id);
}

// ce que chaque participant voit (les votes restent cachés jusqu'à la révélation ; jamais les jetons)
function view(room, pid) {
  const people = Object.entries(room.people).map(([id, p]) => ({
    id, name: p.name, avatar: p.avatar, spectator: p.spectator, online: p.online,
    damage: p.damage, stage: damageStage(p.damage), hits: p.hits,
    voted: Object.hasOwn(room.votes, id), vote: room.revealed || id === pid ? own(room.votes, id) ?? null : null,
  }));
  const values = deckValues(room);
  return {
    id: room.id, name: room.name, me: pid, facilitator: room.facilitator, isFacilitator: room.facilitator === pid,
    deck: room.deck, customDeck: room.customDeck, values, autoReveal: room.autoReveal, openBacklog: room.openBacklog,
    revealed: room.revealed, people, now: Date.now(),
    stories: room.stories, current: room.current, timer: room.timer, log: room.log.slice(-25),
    stats: room.revealed ? statsOf(Object.values(room.votes), values) : null,
  };
}

// Les mises à jour d'un salon sont regroupées (au plus une toutes les 50 ms) : une rafale de messages ne
// déclenche pas une rafale d'envois vers tous les participants.
const pending = new Set();
function broadcast(room) {
  room.lastActive = Date.now(); dirty = true;
  if (pending.has(room.id)) return;
  pending.add(room.id);
  setTimeout(() => {
    pending.delete(room.id);
    if (!rooms.has(room.id)) return;
    for (const ws of roomClients.get(room.id) || []) send(ws, { t: "state", room: view(room, clients.get(ws)?.pid) });
  }, 50);
}
function send(ws, msg) {
  if (ws.readyState !== 1) return;
  if (ws.bufferedAmount > LIMITS.outBuffer) return ws.terminate();   // client qui ne lit plus : on coupe
  ws.send(JSON.stringify(msg), () => {});
}
function toRoom(room, msg) { for (const ws of roomClients.get(room.id) || []) send(ws, msg); }
function note(room, text) { room.log.push({ at: Date.now(), text }); if (room.log.length > 60) room.log.splice(0, room.log.length - 60); }
const nameOf = (room, pid) => own(room.people, pid)?.name || "Quelqu'un";

function maybeAutoReveal(room) {
  const voters = Object.entries(room.people).filter(([, p]) => !p.spectator && p.online).map(([id]) => id);
  if (room.autoReveal && !room.revealed && voters.length && voters.every(id => Object.hasOwn(room.votes, id))) reveal(room);
}
function reveal(room) {
  room.revealed = true;
  const s = statsOf(Object.values(room.votes), deckValues(room));
  note(room, s.consensus ? `Révélation : consensus sur ${s.consensus}. Quelqu'un a soudoyé l'équipe ?` : `Révélation des votes${s.count ? "" : " (personne n'a voté, bravo)"}.`);
}
function resetVotes(room) { room.votes = {}; room.revealed = false; }

// --- messages des participants --------------------------------------------------------------------------
function handle(ws, msg) {
  const c = clients.get(ws);
  if (msg.t === "join") return c.roomId ? undefined : join(ws, c, msg);
  const room = rooms.get(c.roomId); if (!room) return;
  const me = own(room.people, c.pid); if (!me) return;
  const boss = room.facilitator === c.pid;
  const editor = boss || room.openBacklog;               // le backlog peut être ouvert à tous (le PO n'anime pas forcément)
  const story = id => room.stories.find(s => s.id === id);
  const other = own(room.people, msg.id);                 // participant visé par l'animateur

  switch (msg.t) {
    case "vote": {
      if (me.spectator || room.revealed) return;
      if (msg.value == null) delete room.votes[c.pid];
      else if (deckValues(room).includes(msg.value)) room.votes[c.pid] = msg.value;
      else return;
      maybeAutoReveal(room);
      break;
    }
    case "reveal": if (!boss) return; reveal(room); break;
    case "reset": if (!boss) return; resetVotes(room); note(room, "Nouveau tour : on efface tout, personne n'a rien vu."); break;
    case "profile":
      me.name = clip(msg.name, LIMITS.name).trim() || me.name;
      if (msg.avatar) me.avatar = sanitizeAvatar(msg.avatar);
      break;
    case "spectator":
      if (me.spectator === !!msg.on) return;
      me.spectator = !!msg.on; if (me.spectator) delete room.votes[c.pid];
      note(room, me.spectator ? `${me.name} passe en spectateur, pop-corn en main.` : `${me.name} redescend dans l'arène.`);
      maybeAutoReveal(room);
      break;
    case "settings":
      if (!boss) return;
      if (typeof msg.deck === "string" && own(DECKS, msg.deck)) { room.deck = msg.deck; resetVotes(room); }
      if (Array.isArray(msg.customDeck)) {
        room.customDeck = [...new Set(msg.customDeck.slice(0, 32).map(v => clip(v, 6).trim()).filter(Boolean))].slice(0, 16);
        if (room.deck === "perso") resetVotes(room);
      }
      if (typeof msg.autoReveal === "boolean") room.autoReveal = msg.autoReveal;
      if (typeof msg.openBacklog === "boolean") room.openBacklog = msg.openBacklog;
      if (typeof msg.name === "string") room.name = clip(msg.name, LIMITS.roomName).trim() || room.name;
      break;
    case "story/add": {
      if (!editor) return;
      const items = Array.isArray(msg.items) ? msg.items.slice(0, 50) : [{ title: msg.title, text: msg.text }];
      let size = textSize(room), added = 0;
      for (const it of items) {
        if (!it || typeof it !== "object") continue;
        if (room.stories.length >= LIMITS.stories) break;
        const title = clip(it.title, LIMITS.title).trim(), text = clip(it.text, LIMITS.text);
        if (!title) continue;
        if (size + title.length + text.length > LIMITS.roomText) { send(ws, { t: "toast", text: "Backlog plein : ce salon a déjà de quoi lire pour trois sprints." }); break; }
        size += title.length + text.length; added++;
        room.stories.push({ id: rid(8), title, text, estimate: null });
      }
      if (!added) return;
      if (!room.current && room.stories.length) room.current = room.stories[0].id;
      break;
    }
    case "story/update": {
      const s = story(msg.id); if (!editor || !s) return;
      const title = typeof msg.title === "string" ? clip(msg.title, LIMITS.title).trim() || s.title : s.title;
      const text = typeof msg.text === "string" ? clip(msg.text, LIMITS.text) : s.text;
      if (textSize(room) - s.title.length - s.text.length + title.length + text.length > LIMITS.roomText) return send(ws, { t: "toast", text: "Trop long pour ce salon." });
      s.title = title; s.text = text;
      break;
    }
    case "story/delete":
      if (!boss || !story(msg.id)) return;
      room.stories = room.stories.filter(s => s.id !== msg.id);
      if (room.current === msg.id) { room.current = room.stories.find(s => s.estimate == null)?.id ?? null; resetVotes(room); }
      break;
    case "story/move": {
      if (!boss) return;
      const i = room.stories.findIndex(s => s.id === msg.id), j = i + (msg.dir > 0 ? 1 : -1);
      if (i < 0 || j < 0 || j >= room.stories.length) return;
      [room.stories[i], room.stories[j]] = [room.stories[j], room.stories[i]];
      break;
    }
    case "story/select":
      if (!boss || !story(msg.id)) return;
      room.current = msg.id; resetVotes(room);
      note(room, `Au menu : « ${story(msg.id).title} ».`);
      break;
    case "story/estimate": {
      const s = story(msg.id); if (!boss || !s) return;
      s.estimate = msg.value == null ? null : clip(msg.value, 8) || null;
      if (s.estimate != null) {
        note(room, `« ${s.title} » estimée à ${s.estimate}. Gravé dans le marbre (jusqu'au prochain refinement).`);
        if (msg.next) {                  // on passe à la suivante non chiffrée
          const nxt = room.stories.find(x => x.estimate == null);
          room.current = nxt?.id ?? room.current; resetVotes(room);
        }
      }
      break;
    }
    case "timer": {
      if (!boss) return;
      const secs = Math.min(Math.floor(Number(msg.seconds)) || 0, 3600);
      room.timer = secs > 0 ? { endsAt: Date.now() + secs * 1000, total: secs } : null;
      break;
    }
    case "facilitator":
      if (!boss || !other) return;
      room.facilitator = msg.id; note(room, `${me.name} passe la couronne à ${other.name}.`);
      break;
    case "claim":                         // animateur parti : quelqu'un ramasse la couronne
      if (own(room.people, room.facilitator)?.online) return;
      room.facilitator = c.pid; note(room, `${me.name} ramasse la couronne abandonnée.`);
      break;
    case "kick": {
      if (!boss || msg.id === c.pid || !other) return;
      note(room, `${other.name} a été raccompagné(e) vers la sortie.`);
      delete room.people[msg.id]; delete room.votes[msg.id];
      for (const w of roomClients.get(room.id) || []) if (clients.get(w)?.pid === msg.id) { send(w, { t: "kicked" }); w.close(4003, "exclu"); }
      break;
    }
    case "heal":                          // infirmerie : tout le monde retrouve son teint frais
      if (!boss) return;
      for (const p of Object.values(room.people)) p.damage = 0;
      note(room, `${me.name} ouvre l'infirmerie : pansements pour tout le monde.`);
      break;
    case "throw": {
      const target = own(room.people, msg.to);
      if (!target || !own(ITEMS, msg.item)) return;
      const now = Date.now();
      if (now - (me.lastThrow || 0) < 700) return;           // pas de mitrailleuse
      me.lastThrow = now;
      const before = damageStage(target.damage);
      applyHit(target, msg.item);
      toRoom(room, { t: "fx", from: c.pid, to: msg.to, item: msg.item });
      const verbs = { stone: "lance une pierre sur", tomato: "écrase une tomate sur", heart: "envoie un cœur à", coffee: "offre un café à" };
      const selfNotes = { stone: "se lance une pierre. Pour l'exemple ?", tomato: "s'écrase une tomate sur la tête. Étrange.",
                          heart: "s'envoie un cœur. L'amour propre, c'est important.", coffee: "se sert un café." };
      note(room, msg.to === c.pid ? `${me.name} ${selfNotes[msg.item]}` : `${me.name} ${verbs[msg.item]} ${target.name}.`);
      if (damageStage(target.damage) === 3 && before < 3) note(room, `${target.name} est passé(e) en mode zombie. Quelqu'un a un pansement ?`);
      break;
    }
    default: return;
  }
  broadcast(room);
}

const COLORS = 14, PATTERNS = ["uni", "pois", "rayures", "carreaux", "etoiles", "taches"], ACCESSORIES = ["aucun", "chapeau", "lunettes", "noeud", "couronne", "casque"];
function sanitizeAvatar(a) {
  return { color: Math.abs(parseInt(a?.color, 10) || 0) % COLORS,
           pattern: PATTERNS.includes(a?.pattern) ? a.pattern : "uni",
           accessory: ACCESSORIES.includes(a?.accessory) ? a.accessory : "aucun" };
}

// Entrée dans un salon. Le jeton (secret, gardé par le navigateur) retrouve sa place ; sinon, nouvelle place.
function join(ws, c, msg) {
  const room = typeof msg.room === "string" ? rooms.get(msg.room) : undefined;
  if (!room) { take(ipState(c.ip).api, 5); send(ws, { t: "error", code: "salon-inconnu" }); return ws.close(4004); }   // deviner un code coûte cher
  const token = typeof msg.token === "string" && /^[a-f0-9]{32}$/.test(msg.token) ? msg.token : null;
  let pid = token && Object.keys(room.people).find(id => room.people[id].token === token);
  if (!pid) {
    const ids = Object.keys(room.people);
    if (ids.length >= LIMITS.people) {                    // salon plein : on libère la place du plus ancien absent
      const gone = ids.filter(id => !room.people[id].online && id !== room.facilitator).sort((a, b) => room.people[a].seen - room.people[b].seen)[0];
      if (!gone) { send(ws, { t: "error", code: "salon-plein" }); return ws.close(4009); }
      delete room.people[gone]; delete room.votes[gone];
    }
    do pid = hex(6); while (Object.hasOwn(room.people, pid));
    room.people[pid] = { token: hex(16), name: "", avatar: sanitizeAvatar(msg.avatar), spectator: false, damage: 0,
                         hits: { stone: 0, tomato: 0, heart: 0, coffee: 0 }, online: true, seen: Date.now() };
    note(room, `${clip(msg.name, LIMITS.name).trim() || "Anonyme masqué"} rejoint le salon.`);
  }
  const p = room.people[pid];
  p.name = clip(msg.name, LIMITS.name).trim() || p.name || "Anonyme masqué";
  if (msg.avatar) p.avatar = sanitizeAvatar(msg.avatar);
  if (msg.spectator !== undefined) p.spectator = !!msg.spectator;
  p.online = true; p.seen = Date.now();
  room.everJoined = true;
  const chief = own(room.people, room.facilitator);
  const owner = typeof msg.ownerKey === "string" && msg.ownerKey.length === room.ownerKey.length
    && crypto.timingSafeEqual(Buffer.from(msg.ownerKey), Buffer.from(room.ownerKey));
  if (owner && (!chief || !chief.online || room.facilitator === pid)) room.facilitator = pid;   // le créateur reprend la main si la place est libre
  if (!own(room.people, room.facilitator)) room.facilitator = pid;   // salon sans animateur : le premier arrivé hérite
  c.roomId = room.id; c.pid = pid;
  if (!roomClients.has(room.id)) roomClients.set(room.id, new Set());
  roomClients.get(room.id).add(ws);
  send(ws, { t: "joined", token: p.token, me: pid });
  broadcast(room);
}

function leave(ws) {
  const c = clients.get(ws); clients.delete(ws);
  if (!c) return;
  const s = perIp.get(c.ip); if (s) s.conns--;
  if (!c.roomId) return;
  const set = roomClients.get(c.roomId); set?.delete(ws);
  const room = rooms.get(c.roomId), p = room && own(room.people, c.pid); if (!p) return;
  const still = [...(set || [])].some(w => clients.get(w)?.pid === c.pid);   // autre onglet ouvert ?
  if (!still) { p.online = false; p.seen = Date.now(); maybeAutoReveal(room); broadcast(room); }
}

// --- HTTP ------------------------------------------------------------------------------------------------
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
                ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".webmanifest": "application/manifest+json" };
const files = new Map();                 // « /app.js » → { type, data } : liste fixe, lue au démarrage
async function loadFiles() {
  for (const f of await readdir(path.join(DIR, "public"))) {
    const type = TYPES[path.extname(f)];
    if (type) files.set("/" + f, { type, data: await readFile(path.join(DIR, "public", f)) });
  }
}
const SECURITY_HEADERS = {
  "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "X-Frame-Options": "DENY",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()", "Cross-Origin-Opener-Policy": "same-origin",
};

function baseUrl(req) {
  if (PUBLIC_URL) return PUBLIC_URL;
  const proto = TRUST_PROXY && req.headers["x-forwarded-proto"] === "https" ? "https" : "http";
  const host = String(req.headers.host || "localhost").replace(/[^a-zA-Z0-9.:\-\[\]]/g, "");
  return `${proto}://${host}`;
}

async function body(req, limit = 2_000) {
  let data = "";
  for await (const chunk of req) { data += chunk; if (data.length > limit) throw Object.assign(new Error("trop gros"), { status: 413 }); }
  const v = data ? JSON.parse(data) : {};
  return v && typeof v === "object" ? v : {};
}

const server = http.createServer(async (req, res) => {
  const send = (code, type, data, extra = {}) => { res.writeHead(code, { ...SECURITY_HEADERS, "Content-Type": type, ...extra }); res.end(data); };
  const json = (code, obj) => send(code, "application/json; charset=utf-8", JSON.stringify(obj), { "Cache-Control": "no-store" });
  try {
    const url = new URL(req.url, "http://x");
    if (url.pathname.startsWith("/api/")) {
      const ip = ipState(clientIp(req));
      if (!take(ip.api)) return json(429, { erreur: "Doucement. Le pifomètre surchauffe." });
      if (req.method === "POST" && url.pathname === "/api/salons") {
        if (!take(ip.create)) return json(429, { erreur: "Beaucoup de salons pour une seule personne. Patientez un peu." });
        if (rooms.size >= LIMITS.rooms) return json(503, { erreur: "Trop de salons ouverts. Revenez après la rétro." });
        const b = await body(req);
        const room = newRoom(b.name, b.deck);
        return json(201, { id: room.id, ownerKey: room.ownerKey, url: `${baseUrl(req)}/s/${room.id}` });
      }
      if (req.method === "GET" && url.pathname === "/api/qr.svg") {
        const id = url.searchParams.get("salon") || "";
        if (!rooms.has(id)) return json(404, { erreur: "salon inconnu" });
        const svg = await QRCode.toString(`${baseUrl(req)}/s/${id}`, { type: "svg", margin: 1, errorCorrectionLevel: "M" });
        return send(200, "image/svg+xml", svg, { "Cache-Control": "private, max-age=3600" });
      }
      const m = req.method === "GET" && url.pathname.match(/^\/api\/salons\/([a-z0-9]{1,12})$/);
      const room = m && rooms.get(m[1]);
      if (room) return json(200, { id: room.id, name: room.name, people: Object.keys(room.people).length });
      take(ip.api, 4);                                    // code inconnu : deviner coûte cher
      return json(404, { erreur: "inconnu" });
    }
    if (url.pathname === "/sante") return json(200, { ok: true });
    if (req.method !== "GET" && req.method !== "HEAD") return send(405, "text/plain; charset=utf-8", "Non.");
    const f = files.get(url.pathname === "/" || /^\/s\/[a-z0-9]{1,12}$/.test(url.pathname) ? "/index.html" : url.pathname);
    if (!f) return send(404, "text/plain; charset=utf-8", "Introuvable. Comme la définition de « fini » de certaines US.");
    send(200, f.type, req.method === "HEAD" ? undefined : f.data, { "Cache-Control": "no-cache" });
  } catch (e) {
    if (!res.headersSent) json(e.status || 400, { erreur: "requête invalide" });
  }
});
server.headersTimeout = 10_000;          // pas de connexions qui traînent (slowloris)
server.requestTimeout = 15_000;
server.maxHeadersCount = 50;

const wss = new WebSocketServer({
  server, path: "/ws", maxPayload: LIMITS.payload, perMessageDeflate: false,
  verifyClient: ({ req, origin }, done) => {
    // Une autre page web ne peut pas parler au serveur à la place d'un visiteur
    const host = PUBLIC_URL ? new URL(PUBLIC_URL).host : req.headers.host;
    let from = null; try { from = origin && new URL(origin).host; } catch { from = "?"; }
    if (origin && from !== host) return done(false, 403);
    if (clients.size >= LIMITS.connections) return done(false, 503);
    const s = ipState(clientIp(req));
    if (s.conns >= LIMITS.connectionsPerIp || !take(s.api)) return done(false, 429);
    done(true);
  },
});
wss.on("connection", (ws, req) => {
  const ip = clientIp(req);
  ipState(ip).conns++;
  clients.set(ws, { roomId: null, pid: null, ip, bucket: bucket(8, 40), dropped: 0 });
  ws.isAlive = true;
  ws.on("pong", () => { ws.isAlive = true; });
  ws.on("error", () => ws.terminate());                  // trame invalide, message trop gros… : on coupe sans planter
  ws.on("message", (raw, binary) => {
    const c = clients.get(ws); if (!c) return;
    if (!take(c.bucket)) { if (++c.dropped > 200) ws.close(1008, "trop de messages"); return; }
    if (binary) return;
    let msg; try { msg = JSON.parse(raw); } catch { return; }
    if (!msg || typeof msg !== "object" || typeof msg.t !== "string") return;
    try { handle(ws, msg); } catch (e) { console.error("message", msg.t, e.message); }
  });
  ws.on("close", () => leave(ws));
});
wss.on("error", e => console.error("ws", e.message));
setInterval(() => {                                     // connexions mortes (téléphone en veille…)
  for (const ws of wss.clients) { if (!ws.isAlive) { ws.terminate(); continue; } ws.isAlive = false; ws.ping(); }
}, 30_000);

// --- sauvegarde et ménage ---------------------------------------------------------------------------------
async function save() {
  if (!dirty) return;
  dirty = false;
  await mkdir(DATA, { recursive: true });
  const tmp = path.join(DATA, "salons.json.part");
  await writeFile(tmp, JSON.stringify([...rooms.values()]));
  await rename(tmp, path.join(DATA, "salons.json"));
}
async function load() {
  try {
    for (const r of JSON.parse(await readFile(path.join(DATA, "salons.json"), "utf8"))) {
      for (const p of Object.values(r.people)) p.online = false;
      rooms.set(r.id, r);
    }
    console.log(`${rooms.size} salon(s) rechargé(s)`);
  } catch { /* premier démarrage */ }
}
setInterval(() => {
  const now = Date.now();
  for (const [id, r] of rooms) {
    if (roomClients.get(id)?.size) continue;
    if (now - r.lastActive > TTL_MS || (!r.everJoined && now - r.createdAt > EMPTY_TTL_MS)) dropRoom(id);
  }
  for (const [ip, s] of perIp) if (!s.conns && now - s.at > 3600e3) perIp.delete(ip);
  save().catch(e => console.error("sauvegarde", e.message));
}, 15_000);
for (const sig of ["SIGTERM", "SIGINT"]) process.on(sig, async () => { dirty = true; await save().catch(() => {}); process.exit(0); });

await loadFiles();
await load();
server.listen(PORT, () => console.log(`Pifomètre prêt sur le port ${PORT}`));
