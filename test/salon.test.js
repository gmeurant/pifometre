// Tests de bout en bout : un vrai serveur, de vrais clients WebSocket. `npm test` (Node 22 ou plus).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { statsOf, damageStage, applyHit, deckValues } from "../public/regles.js";

const PORT = 18000 + Math.floor(Math.random() * 1000), BASE = `http://127.0.0.1:${PORT}`;
const data = mkdtempSync(path.join(tmpdir(), "pifo-"));
let srv;

before(async () => {
  srv = spawn(process.execPath, ["server.js"], { cwd: path.resolve(import.meta.dirname, ".."), env: { ...process.env, PORT, DATA_DIR: data }, stdio: "pipe" });
  await new Promise((ok, ko) => { srv.stdout.on("data", d => String(d).includes("prêt") && ok()); srv.on("exit", ko); });
});
after(() => { srv.kill(); rmSync(data, { recursive: true, force: true }); });

// Client de test : garde le dernier état reçu, attend un état qui vérifie une condition.
function client(room, extra = {}) {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
  const c = { ws, state: null, fx: [], waiters: [], send: m => ws.send(JSON.stringify(m)) };
  c.until = (pred, ms = 2000) => new Promise((ok, ko) => {
    if (c.state && pred(c.state)) return ok(c.state);
    const t = setTimeout(() => ko(new Error("état attendu jamais reçu")), ms);
    c.waiters.push(s => { if (pred(s)) { clearTimeout(t); ok(s); return true; } });
  });
  ws.on("message", raw => {
    const m = JSON.parse(raw);
    if (m.t === "state") { c.state = m.room; c.waiters = c.waiters.filter(w => !w(m.room)); }
    if (m.t === "fx") c.fx.push(m);
    if (m.t === "kicked") c.kicked = true;
    if (m.t === "joined") c.token = m.token;
  });
  ws.on("open", () => c.send({ t: "join", room, name: extra.name || "Test", avatar: { color: 2, pattern: "pois", accessory: "noeud" }, ...extra }));
  return c;
}
const createRoom = async (body = { name: "Sprint test", deck: "fibonacci" }) =>
  (await fetch(`${BASE}/api/salons`, { method: "POST", body: JSON.stringify(body) })).json();

test("règles : statistiques du vote", () => {
  const values = deckValues({ deck: "fibonacci" });
  const s = statsOf(["3", "5", "5", "13", "?", "☕"], values);
  assert.equal(s.counted, 4); assert.equal(s.coffee, 1);
  assert.equal(s.average, 6.5); assert.equal(s.median, 5);
  assert.equal(s.suggestion, "5"); assert.equal(s.min, "3"); assert.equal(s.max, "13");
  assert.equal(s.spread, 3); assert.equal(s.consensus, null);
  assert.equal(statsOf(["8", "8"], values).consensus, "8");
  const t = statsOf(["S", "XL", "M"], deckValues({ deck: "tshirt" }));
  assert.equal(t.average, null); assert.equal(t.spread, 3);
  assert.equal(statsOf(["½", "1"], values).average, 0.8);
});

test("règles : dégâts et soins", () => {
  const p = { damage: 0, hits: {} };
  for (let i = 0; i < 3; i++) applyHit(p, "stone");
  assert.equal(damageStage(p.damage), 1);
  for (let i = 0; i < 7; i++) applyHit(p, "stone");
  assert.equal(damageStage(p.damage), 3);
  for (let i = 0; i < 20; i++) applyHit(p, "heart");
  assert.equal(p.damage, 0); assert.equal(p.hits.stone, 10); assert.equal(p.hits.heart, 20);
});

test("salon : création, QR code, salon inconnu", async () => {
  const r = await createRoom();
  assert.match(r.id, /^[a-z0-9]{6}$/); assert.ok(r.ownerKey);
  const qr = await fetch(`${BASE}/api/qr.svg?salon=${r.id}`);
  assert.equal(qr.status, 200); assert.match(await qr.text(), /<svg/);
  assert.equal((await fetch(`${BASE}/api/salons/zzzzzz`)).status, 404);
  assert.equal((await fetch(`${BASE}/s/${r.id}`)).status, 200);
  assert.equal((await fetch(`${BASE}/../server.js`)).status, 404);
});

test("partie complète : US, votes cachés, révélation, validation, projectiles", async () => {
  const r = await createRoom();
  const po = client(r.id, { name: "Paula PO", ownerKey: r.ownerKey });
  await po.until(s => s.isFacilitator);
  const dev = client(r.id, { name: "Dédé Dev" });
  const devState = await dev.until(s => s.people.length === 2);
  assert.equal(devState.isFacilitator, false);

  po.send({ t: "story/add", title: "Connexion par lien magique", text: "En tant qu'utilisateur…\nCritères : ça marche." });
  po.send({ t: "story/add", items: [{ title: "Export PDF" }, { title: "Mode sombre", text: "parce que" }] });
  const st = await po.until(s => s.stories.length === 3);
  assert.equal(st.current, st.stories[0].id);

  po.send({ t: "vote", value: "5" });
  dev.send({ t: "vote", value: "13" });
  dev.send({ t: "vote", value: "42" });                           // hors du jeu : ignoré
  const hidden = await po.until(s => s.people.every(p => p.voted));
  assert.equal(hidden.people.find(p => p.name === "Dédé Dev").vote, null, "le vote des autres reste caché");
  assert.equal(hidden.people.find(p => p.name === "Paula PO").vote, "5", "on voit son propre vote");

  dev.send({ t: "reveal" });                                       // pas animateur : refusé
  po.send({ t: "reveal" });
  const shown = await dev.until(s => s.revealed);
  assert.equal(shown.stats.average, 9); assert.equal(shown.stats.spread, 2);
  assert.equal(shown.people.find(p => p.name === "Dédé Dev").vote, "13");

  po.send({ t: "story/estimate", id: st.stories[0].id, value: "8", next: true });
  const next = await po.until(s => s.stories[0].estimate === "8");
  assert.equal(next.current, st.stories[1].id); assert.equal(next.revealed, false);
  assert.equal(next.people.some(p => p.voted), false);

  const target = next.people.find(p => p.name === "Paula PO").id;
  for (let i = 0; i < 4; i++) { dev.send({ t: "throw", to: target, item: "stone" }); await new Promise(ok => setTimeout(ok, 750)); }
  const hurt = await dev.until(s => s.people.find(p => p.id === target).hits.stone === 4);
  assert.equal(hurt.people.find(p => p.id === target).stage, 1);
  assert.ok(po.fx.some(f => f.item === "stone" && f.to === target), "l'animation part chez tout le monde");

  dev.send({ t: "throw", to: target, item: "heart" });
  dev.send({ t: "throw", to: target, item: "heart" });            // trop rapproché : ignoré
  await dev.until(s => s.people.find(p => p.id === target).hits.heart === 1);
  po.send({ t: "heal" });
  await dev.until(s => s.people.every(p => p.damage === 0));

  po.send({ t: "kick", id: devState.me });
  await new Promise(ok => setTimeout(ok, 200));
  assert.ok(dev.kicked);
  await po.until(s => s.people.length === 1);
  po.ws.close();
});

test("vote automatique, spectateur, couronne", async () => {
  const r = await createRoom({ name: "Auto", deck: "tshirt" });
  const a = client(r.id, { name: "Alice", ownerKey: r.ownerKey });
  await a.until(s => s.isFacilitator);
  a.send({ t: "settings", autoReveal: true });
  const b = client(r.id, { name: "Bob" });
  const c = client(r.id, { name: "Carla", spectator: true });
  await a.until(s => s.people.length === 3 && s.autoReveal);
  assert.ok(a.state.values.includes("XL"));
  a.send({ t: "vote", value: "M" });
  b.send({ t: "vote", value: "M" });
  const s = await c.until(x => x.revealed);
  assert.equal(s.stats.consensus, "M");
  a.send({ t: "facilitator", id: b.state.me });
  await b.until(x => x.isFacilitator);
  [a, b, c].forEach(x => x.ws.close());
});

// --- sécurité : chaque attaque connue est rejouée ici -------------------------------------------------------
const alive = async () => (await fetch(`${BASE}/sante`)).ok;

test("sécurité : on ne peut pas se faire passer pour l'animateur avec son identifiant public", async () => {
  const r = await createRoom();
  const boss = client(r.id, { name: "Chef", ownerKey: r.ownerKey });
  const s = await boss.until(x => x.isFacilitator);
  const thief = client(r.id, { name: "Voleur", token: s.me });            // identifiant public pris pour un jeton
  const t = await thief.until(x => x.people.length === 2);
  assert.notEqual(t.me, s.me); assert.equal(t.isFacilitator, false);
  assert.equal(JSON.stringify(t).includes(boss.token), false, "les jetons ne circulent jamais");
  thief.send({ t: "reveal" }); thief.send({ t: "kick", id: s.me });
  await new Promise(ok => setTimeout(ok, 200));
  assert.equal(boss.state.revealed, false); assert.equal(boss.state.people.length, 2);
  // le vrai jeton, lui, retrouve la place (rechargement de la page)
  const back = client(r.id, { name: "Chef", token: boss.token });
  assert.equal((await back.until(x => x.me)).me, s.me);
  [boss, thief, back].forEach(x => x.ws.close());
});

test("sécurité : __proto__ et compagnie ne polluent rien", async () => {
  const r = await createRoom();
  const a = client(r.id, { name: "A", ownerKey: r.ownerKey, token: "__proto__" });
  await a.until(x => x.isFacilitator);
  for (const id of ["__proto__", "constructor", "toString", "hasOwnProperty"]) {
    a.send({ t: "throw", to: id, item: "stone" }); a.send({ t: "throw", to: "x", item: id });
    a.send({ t: "kick", id }); a.send({ t: "facilitator", id }); a.send({ t: "settings", deck: id });
    a.send({ t: "vote", value: id }); a.send({ t: "story/select", id });
    await new Promise(ok => setTimeout(ok, 50));
  }
  a.send({ t: "story/add", items: [null, 3, "x", { title: { toString: 1 } }, { title: "ok" }] });
  const s = await a.until(x => x.stories.length === 1);
  assert.equal(s.people.length, 1); assert.equal(s.isFacilitator, true); assert.equal(s.deck, "fibonacci");
  const b = client(r.id, { name: "B" });
  const sb = await b.until(x => x.people.length === 2);
  assert.equal(sb.people.find(p => p.name === "B").damage, 0);
  assert.ok(await alive());
  [a, b].forEach(x => x.ws.close());
});

test("sécurité : messages malformés, trop gros ou en rafale", async () => {
  const r = await createRoom();
  const a = client(r.id, { name: "A" });
  await a.until(x => x.me);
  for (const junk of ["null", "42", "\"t\"", "[]", "{\"t\":{}}", "{", "{\"t\":\"join\",\"room\":{}}"]) a.ws.send(junk);
  a.ws.send(Buffer.from([1, 2, 3]));
  const big = client(r.id, { name: "B" });
  await big.until(x => x.me);
  const closed = new Promise(ok => big.ws.on("close", ok));
  big.ws.send("x".repeat(200_000));                                       // au-delà de la taille maximale
  await closed;
  const spam = client(r.id, { name: "C" });
  await spam.until(x => x.me);
  const kicked = new Promise(ok => spam.ws.on("close", (code) => ok(code)));
  for (let i = 0; i < 400; i++) spam.send({ t: "spectator", on: i % 2 === 0 });
  assert.equal(await kicked, 1008);
  assert.ok(await alive());
  a.ws.close();
});

test("sécurité : le backlog d'un salon est borné", async () => {
  const r = await createRoom();
  const a = client(r.id, { name: "A" });
  await a.until(x => x.me);
  for (let i = 0; i < 4; i++) a.send({ t: "story/add", items: Array.from({ length: 8 }, (_, k) => ({ title: `US ${i}-${k}`, text: "y".repeat(6000) })) });
  await new Promise(ok => setTimeout(ok, 300));
  const size = a.state.stories.reduce((t, s) => t + s.title.length + s.text.length, 0);
  assert.ok(size <= 80_000, `taille ${size}`); assert.ok(a.state.stories.length >= 12);
  a.ws.close();
});

test("sécurité : fichiers, en-têtes, chemins détournés", async () => {
  const page = await fetch(`${BASE}/`);
  assert.match(page.headers.get("content-security-policy"), /script-src 'self'/);
  assert.equal(page.headers.get("x-content-type-options"), "nosniff");
  for (const p of ["/server.js", "/%2e%2e/server.js", "/..%2fserver.js", "/public/app.js", "/s/../../server.js", "/package.json", "/data/salons.json"])
    assert.equal((await fetch(BASE + p)).status, 404, p);
  assert.equal((await fetch(`${BASE}/app.js`)).status, 200);
  assert.equal((await fetch(`${BASE}/api/salons`, { method: "POST", body: "x".repeat(5000) })).status, 413);
  assert.equal((await fetch(`${BASE}/api/salons`, { method: "POST", body: "{" })).status, 400);
});

test("sécurité : le nom d'un participant ne s'exécute jamais (avatar)", async () => {
  const { avatarSVG } = await import("../public/avatar.js");
  const svg = avatarSVG({ color: 1, pattern: "pois", accessory: "aucun" }, 0, { label: `"><img src=x onerror=alert(1)>` });
  assert.equal(svg.includes("<img"), false); assert.equal(/aria-label="[^"]*"[^ >]/.test(svg), false);
});

test("sécurité : la création de salons est limitée par adresse", async () => {
  let refused = 0;
  for (let i = 0; i < 15; i++) if ((await fetch(`${BASE}/api/salons`, { method: "POST", body: "{}" })).status === 429) refused++;
  assert.ok(refused > 0);
});
