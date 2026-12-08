// Pifomètre, côté navigateur : accueil, profil, salon (table, cartes, backlog, projectiles).
import { avatarSVG, COLORS, PATTERNS, ACCESSORIES } from "./avatar.js";
import { DECKS, SPECIAL, ITEMS, STAGES, MAX_DAMAGE } from "./regles.js";

const $ = (sel, root = document) => root.querySelector(sel);
const app = $("#app"), modal = $("#modal");
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const pick = list => list[Math.floor(Math.random() * list.length)];
const store = {                                       // le stockage local peut être refusé (navigation privée…)
  get(k, d = null) { try { const v = localStorage.getItem("pifo:" + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem("pifo:" + k, JSON.stringify(v)); } catch { /* tant pis */ } },
};
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

const S = {
  roomId: null, token: null, room: null, ws: null, retry: 0, kicked: false, clockOffset: 0,
  weapon: "stone", muted: store.get("muet", false), timerRang: null, lastStates: {},
  profile: store.get("profil", { name: "", avatar: { color: Math.floor(Math.random() * COLORS.length), pattern: "pois", accessory: "aucun" }, spectator: false }),
};

// ---------------------------------------------------------------------------------------------------------
// Petites phrases
const QUIPS = {
  waiting: ["réfléchit très fort", "compte sur ses doigts", "consulte son horoscope", "relit l'US pour la 3e fois",
            "fait semblant de comprendre", "demande à son chat", "cherche la calculette", "hésite entre 3 et 5 depuis 1998"],
  consensus: ["Consensus ! Notez la date, ça n'arrivera plus.", "Unanimité. Quelqu'un a soufflé ?", "Même carte pour tout le monde. C'est beau, on dirait une démo.",
              "Accord parfait. Le PO verse une larme."],
  spread: ["Écart de {n} cartes. Que {min} et {max} s'expliquent (pierres autorisées).", "{min} et {max} n'ont manifestement pas lu la même US.",
           "Grand écart de {n} cartes : {min} contre {max}, on ouvre les paris."],
  unknown: ["Personne ne sait. C'est honnête, au moins.", "Que des points d'interrogation. Spike en vue."],
  empty: ["Aucune US sélectionnée. On chiffre l'air du temps ?", "Rien à chiffrer. Profitez-en, ça ne durera pas."],
};
const fill = (s, o) => s.replace(/\{(\w+)\}/g, (_, k) => o[k]);

// ---------------------------------------------------------------------------------------------------------
// Navigation
function route() {
  const m = location.pathname.match(/^\/s\/([a-z0-9]+)/);
  if (S.ws) { S.ws.onclose = null; S.ws.close(); S.ws = null; }
  S.room = null; S.kicked = false; S.lastStates = {};
  if (!m) return renderHome();
  S.roomId = m[1];
  S.token = store.get("jeton:" + S.roomId);
  if (S.token && S.profile.name) connect();
  else renderJoin();
}
function go(path) { history.pushState(null, "", path); route(); }
addEventListener("popstate", route);

// ---------------------------------------------------------------------------------------------------------
// Accueil
function renderHome() {
  document.title = "Pifomètre";
  app.innerHTML = `
  <section class="accueil">
    <div class="logo">${avatarSVG({ color: 0, pattern: "pois", accessory: "chapeau" }, 0)}${avatarSVG({ color: 5, pattern: "rayures", accessory: "lunettes" }, 2)}${avatarSVG({ color: 3, pattern: "taches", accessory: "couronne" }, 3)}</div>
    <h1>Pifomètre</h1>
    <p class="tagline">Le chiffrage de tickets scrum à vue de nez.<br>Sans inscription, sans tableur, avec des pierres.</p>
    <form id="creer" class="carte-blanche">
      <h2>Ouvrir un salon</h2>
      <label>Nom du salon <input name="name" maxlength="60" placeholder="Sprint 42 : le retour du refacto" required></label>
      <label>Jeu de cartes <select name="deck">${Object.entries(DECKS).filter(([k]) => k !== "perso").map(([k, d]) => `<option value="${k}">${esc(d.label)} (${d.values.join(" ")})</option>`).join("")}</select></label>
      <button class="primaire">Créer le salon</button>
      <p class="petit">Vous en serez l'animateur : vous révélez les cartes et validez les estimations. La couronne se passe à quelqu'un d'autre en un clic.</p>
    </form>
    <form id="rejoindre" class="carte-blanche">
      <h2>Rejoindre un salon</h2>
      <label>Code ou lien <input name="code" placeholder="ab3xk9 ou https://…/s/ab3xk9" required></label>
      <button>Entrer</button>
    </form>
    <ul class="features">
      <li>🃏 Fibonacci, t-shirts, puissances de 2 ou cartes maison</li>
      <li>📋 Le PO colle ses US (une par une ou en masse), on exporte le bilan en Markdown ou CSV</li>
      <li>📱 Invitation par lien ou QR code</li>
      <li>🪨 Pierres, tomates, cœurs et cafés pour exprimer ce que les points ne disent pas</li>
    </ul>
  </section>`;
  $("#creer").onsubmit = async e => {
    e.preventDefault();
    const f = new FormData(e.target);
    const r = await fetch("/api/salons", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: f.get("name"), deck: f.get("deck") }) });
    const j = await r.json();
    if (!r.ok) return toast(j.erreur || "Impossible de créer le salon.");
    store.set("owner:" + j.id, j.ownerKey);
    go("/s/" + j.id);
  };
  $("#rejoindre").onsubmit = e => {
    e.preventDefault();
    const code = new FormData(e.target).get("code").trim().match(/([a-z0-9]{4,12})\/?$/i)?.[1]?.toLowerCase();
    if (code) go("/s/" + code); else toast("Ce code ne ressemble à rien de connu.");
  };
}

// ---------------------------------------------------------------------------------------------------------
// Profil : nom, avatar (couleur, motif, accessoire), spectateur
function profileForm(onDone, { submit = "Entrer dans le salon", title = "Qui êtes-vous ?" } = {}) {
  const p = structuredClone(S.profile);
  const wrap = document.createElement("form");
  wrap.className = "profil";
  const draw = () => {
    wrap.innerHTML = `
      <h2>${esc(title)}</h2>
      <div class="profil-grille">
        <div class="apercu">${avatarSVG(p.avatar, 0)}<button type="button" class="lien" data-p="hasard">🎲 Au hasard</button></div>
        <div>
          <label>Votre nom <input name="name" maxlength="24" value="${esc(p.name)}" placeholder="Jean-Michel Estimateur" required autocomplete="nickname"></label>
          <fieldset><legend>Couleur</legend><div class="pastilles">${COLORS.map((c, i) => `<button type="button" data-p="color" data-v="${i}" class="pastille${i === p.avatar.color ? " on" : ""}" style="--c:${c}" aria-label="Couleur ${i + 1}"></button>`).join("")}</div></fieldset>
          <fieldset><legend>Motif</legend><div class="choix">${Object.entries(PATTERNS).map(([k, l]) => `<button type="button" data-p="pattern" data-v="${k}" class="${k === p.avatar.pattern ? "on" : ""}">${avatarSVG({ ...p.avatar, pattern: k, accessory: "aucun" }, 0, { cls: "mini" })}<span>${l}</span></button>`).join("")}</div></fieldset>
          <fieldset><legend>Accessoire</legend><div class="choix">${Object.entries(ACCESSORIES).map(([k, l]) => `<button type="button" data-p="accessory" data-v="${k}" class="${k === p.avatar.accessory ? "on" : ""}">${avatarSVG({ ...p.avatar, accessory: k }, 0, { cls: "mini" })}<span>${l}</span></button>`).join("")}</div></fieldset>
          <label class="case"><input type="checkbox" name="spectator" ${p.spectator ? "checked" : ""}> Spectateur (je regarde, je ne vote pas, je lance quand même des pierres)</label>
        </div>
      </div>
      <button class="primaire">${esc(submit)}</button>`;
  };
  wrap.addEventListener("input", e => { if (e.target.name === "name") p.name = e.target.value; if (e.target.name === "spectator") p.spectator = e.target.checked; });
  wrap.addEventListener("click", e => {
    const b = e.target.closest("[data-p]"); if (!b) return;
    if (b.dataset.p === "hasard") p.avatar = { color: Math.floor(Math.random() * COLORS.length), pattern: pick(Object.keys(PATTERNS)), accessory: pick(Object.keys(ACCESSORIES)) };
    else p.avatar[b.dataset.p] = b.dataset.p === "color" ? Number(b.dataset.v) : b.dataset.v;
    draw(); $("input[name=name]", wrap).focus();
  });
  wrap.addEventListener("submit", e => {
    e.preventDefault();
    p.name = p.name.trim(); if (!p.name) return;
    S.profile = p; store.set("profil", p); onDone(p);
  });
  draw();
  return wrap;
}

async function renderJoin() {
  app.innerHTML = `<section class="rejoindre"><p class="chargement">Recherche du salon…</p></section>`;
  const r = await fetch(`/api/salons/${S.roomId}`).catch(() => null);
  if (!r?.ok) return renderGone();
  const info = await r.json();
  document.title = `${info.name} · Pifomètre`;
  const sec = $(".rejoindre");
  sec.innerHTML = `<p class="surtitre">Salon <strong>${esc(info.name)}</strong> · ${info.people} participant${info.people > 1 ? "s" : ""}</p>`;
  sec.append(profileForm(() => connect()));
  $("input[name=name]", sec).focus();
}

function renderGone(kicked = false) {
  app.innerHTML = `<section class="ecran-vide">${avatarSVG({ color: 6, pattern: "uni", accessory: "aucun" }, kicked ? 2 : 1)}
    <h1>${kicked ? "Vous avez été raccompagné(e) vers la sortie." : "Ce salon n'existe pas (ou plus)."}</h1>
    <p>${kicked ? "Le karma s'en souviendra." : "Il a peut-être été chiffré à 0 et livré. Ou le lien a pris l'eau."}</p>
    <button class="primaire" data-act="home">Retour à l'accueil</button></section>`;
}

// ---------------------------------------------------------------------------------------------------------
// Connexion temps réel
function connect() {
  const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`);
  S.ws = ws;
  ws.onopen = () => {
    S.retry = 0;
    ws.send(JSON.stringify({ t: "join", room: S.roomId, token: S.token, name: S.profile.name, avatar: S.profile.avatar,
                             spectator: S.profile.spectator, ownerKey: store.get("owner:" + S.roomId) }));
  };
  ws.onmessage = e => {
    const msg = JSON.parse(e.data);
    if (msg.t === "joined") { S.token = msg.token; store.set("jeton:" + S.roomId, msg.token); }
    else if (msg.t === "state") { S.clockOffset = msg.room.now - Date.now(); S.room = msg.room; render(); }
    else if (msg.t === "fx") fx(msg);
    else if (msg.t === "toast") toast(msg.text);
    else if (msg.t === "kicked") { S.kicked = true; store.set("jeton:" + S.roomId, null); renderGone(true); }
    else if (msg.t === "error") { if (msg.code === "salon-plein") toast("Salon plein. Revenez quand quelqu'un sera parti chercher un café."); renderGone(); ws.onclose = null; }
  };
  ws.onclose = e => {
    if (e.code === 4004) return renderGone();             // salon supprimé
    if (S.kicked || S.ws !== ws) return;
    $(".hors-ligne")?.classList.add("visible");
    setTimeout(() => { if (S.ws === ws) connect(); }, Math.min(10000, 500 * 2 ** S.retry++));
  };
}
const send = msg => S.ws?.readyState === 1 && S.ws.send(JSON.stringify(msg));

// ---------------------------------------------------------------------------------------------------------
// Salon
const me = () => S.room?.people.find(p => p.id === S.room.me);
const current = () => S.room?.stories.find(s => s.id === S.room.current);

function render() {
  const R = S.room, mine = me();
  if (!R || !mine) return;
  document.title = `${R.name} · Pifomètre`;
  const boss = R.isFacilitator, editor = boss || R.openBacklog;
  const chief = R.people.find(p => p.id === R.facilitator);
  const voters = R.people.filter(p => !p.spectator && p.online);
  const waiting = voters.filter(p => !p.voted);
  const stats = R.stats;
  const extremes = stats && stats.spread >= 2 ? { [stats.min]: "min", [stats.max]: "max" } : {};

  // participants : ceux qui sont là d'abord, puis par ordre d'arrivée
  const seats = [...R.people].sort((a, b) => b.online - a.online).map(p => {
    const card = p.spectator ? `<div class="carte spectateur" title="Spectateur">🍿</div>`
      : R.revealed ? `<div class="carte retournee ${p.vote ? extremes[p.vote] || "" : "absent"}">${p.vote ? esc(p.vote) : "–"}</div>`
      : `<div class="carte ${p.voted ? "posee" : "attente"}">${p.voted && p.id === R.me ? esc(p.vote) : ""}</div>`;
    const hits = Object.entries(p.hits).filter(([, n]) => n).map(([k, n]) => `${ITEMS[k].emoji}×${n}`).join(" ");
    return `<div class="siege${p.online ? "" : " absent"}${p.id === R.me ? " moi" : ""}" data-id="${p.id}">
      <button class="perso" data-act="throw" data-id="${p.id}" title="${esc(`${ITEMS[S.weapon].label} sur ${p.name}${hits ? " · reçu : " + hits : ""}`)}">${avatarSVG(p.avatar, p.stage, { label: p.name })}</button>
      ${card}
      <div class="nom">${p.id === R.facilitator ? `<span title="Animateur">👑</span> ` : ""}${esc(p.name)}${p.id === R.me ? " <em>(moi)</em>" : ""}</div>
      <div class="vie" title="${esc(STAGES[p.stage].label)}"><i style="width:${Math.round(100 * (1 - p.damage / MAX_DAMAGE))}%"></i></div>
      ${boss && p.id !== R.me ? `<button class="plus" data-act="seat-menu" data-id="${p.id}" aria-label="Actions sur ${esc(p.name)}" title="Couronne, exclusion">•••</button>` : ""}
    </div>`;
  }).join("");

  const story = current();
  const storyHtml = story ? `
      <div class="us-tete"><h2>${esc(story.title)}</h2>${story.estimate != null ? `<span class="badge">${esc(story.estimate)}</span>` : ""}</div>
      ${story.text ? `<div class="us-texte${story.text.length > 600 ? " replie" : ""}">${esc(story.text)}</div>${story.text.length > 600 ? `<button class="lien" data-act="unfold">Lire la suite</button>` : ""}` : `<p class="petit">Pas de description. L'US parle d'elle-même, paraît-il.</p>`}
      <div class="us-actions">${editor ? `<button class="lien" data-act="story-edit" data-id="${story.id}">✏️ Modifier</button>` : ""}<button class="lien" data-act="story-copy">📋 Copier</button></div>`
    : `<p class="vide-us">${pick(QUIPS.empty)}</p>${editor ? `<button data-act="story-add">+ Coller une US</button>` : ""}`;

  let status;
  if (R.revealed) status = "";
  else if (!voters.length) status = "Personne pour voter. Les spectateurs mangent le pop-corn.";
  else if (!waiting.length) status = boss ? "Tout le monde a voté. À vous de révéler !" : "Tout le monde a voté. On attend que l'animateur se décide.";
  else status = `On attend ${waiting.slice(0, 3).map(p => `<strong>${esc(p.name)}</strong>`).join(", ")}${waiting.length > 3 ? ` et ${waiting.length - 3} autre(s)` : ""}, qui ${waiting.length > 1 ? "réfléchissent" : pick(QUIPS.waiting)}.`;

  const controls = boss ? `
      <button class="primaire" data-act="reveal" ${R.revealed ? "disabled" : ""}>Révéler les cartes</button>
      <button data-act="reset">Nouveau tour</button>
      <span class="minuteur-choix">⏱ ${[30, 60, 120, 300].map(s => `<button class="mini" data-act="timer" data-s="${s}">${s < 60 ? s + " s" : s / 60 + " min"}</button>`).join("")}${R.timer ? `<button class="mini" data-act="timer" data-s="0">✖</button>` : ""}</span>
      <button data-act="heal" title="Soigne tout le monde">🩹 Infirmerie</button>`
    : chief && !chief.online ? `<button data-act="claim">👑 Ramasser la couronne (l'animateur s'est évaporé)</button>` : "";

  morph(app, `
  <div class="hors-ligne">Connexion perdue, on recolle les morceaux…</div>
  <header class="barre">
    <button class="lien logo-mini" data-act="home" title="Accueil">🃏 Pifomètre</button>
    <h1 title="${esc(R.name)}">${esc(R.name)}</h1>
    <span class="minuteur" id="minuteur"></span>
    <nav>
      <button data-act="invite">📨 Inviter</button>
      <button data-act="profile" title="Modifier mon profil">${avatarSVG(mine.avatar, mine.stage, { cls: "mini" })}</button>
      ${boss ? `<button data-act="settings" title="Réglages du salon">⚙️</button>` : ""}
      <button data-act="mute" title="${S.muted ? "Activer le son" : "Couper le son"}">${S.muted ? "🔇" : "🔊"}</button>
    </nav>
  </header>
  <div class="salon">
    <section class="jeu">
      <article class="us">${storyHtml}</article>
      <div class="arsenal" role="radiogroup" aria-label="Projectile">
        <span>Arsenal :</span>${Object.entries(ITEMS).map(([k, it]) => `<button role="radio" aria-checked="${S.weapon === k}" class="${S.weapon === k ? "on" : ""}" data-act="weapon" data-w="${k}" title="${it.label}">${it.emoji}<span>${it.label}</span></button>`).join("")}
        <span class="petit">puis cliquez sur une victime</span>
      </div>
      <div class="table">${seats}</div>
      <p class="statut">${status}</p>
      ${stats ? resultsHtml(R, stats, boss) : ""}
      <div class="commandes">${controls}</div>
      ${mine.spectator ? `<p class="petit centre">Vous êtes spectateur. <button class="lien" data-act="spectator" data-on="0">Je veux voter !</button></p>`
        : `<div class="paquet${R.revealed ? " verrouille" : ""}">${R.values.map(v => `<button class="carte-jeu${mine.vote === v ? " choisie" : ""}${SPECIAL.includes(v) ? " speciale" : ""}" data-act="vote" data-v="${esc(v)}" ${R.revealed ? "disabled" : ""}>${esc(v)}</button>`).join("")}</div>
           <p class="petit centre"><button class="lien" data-act="spectator" data-on="1">Passer spectateur</button></p>`}
    </section>
    <aside>
      ${backlogHtml(R, boss, editor)}
      <section class="journal"><h3>Journal</h3><ol>${[...R.log].reverse().map(l => `<li><time>${new Date(l.at).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })}</time> ${esc(l.text)}</li>`).join("")}</ol></section>
    </aside>
  </div>`);
  tickTimer();
  checkStageChanges();
}

// Mise à jour en place : seuls les nœuds qui changent sont touchés. Un clic en cours, une animation, le
// défilement du backlog survivent ainsi aux mises à jour incessantes (votes, pierres…).
function morph(el, html) {
  const next = document.createElement("div");
  next.innerHTML = html;
  if (!el.firstElementChild?.classList.contains("hors-ligne")) el.replaceChildren();   // on arrive d'un autre écran
  patchChildren(el, next);
}
function patchChildren(a, b) {
  const old = [...a.childNodes], neu = [...b.childNodes];
  neu.forEach((n, i) => { if (old[i]) patch(old[i], n); else a.append(n); });
  for (let i = neu.length; i < old.length; i++) old[i].remove();
}
function patch(o, n) {
  if (o.nodeType !== n.nodeType || o.nodeName !== n.nodeName) return o.replaceWith(n);
  if (o.nodeType !== 1) { if (o.nodeValue !== n.nodeValue) o.nodeValue = n.nodeValue; return; }
  for (const { name } of [...o.attributes]) if (!n.hasAttribute(name)) o.removeAttribute(name);
  for (const { name, value } of [...n.attributes]) if (o.getAttribute(name) !== value) o.setAttribute(name, value);
  if (o.id === "minuteur") return;                      // tenu à jour par tickTimer
  patchChildren(o, n);
}

function resultsHtml(R, s, boss) {
  const order = R.values.filter(v => s.distribution[v]);
  const top = Math.max(...Object.values(s.distribution), 1);
  const names = v => R.people.filter(p => p.vote === v).map(p => p.name).join(", ");
  let msg = "";
  if (!s.count) msg = "Personne n'a voté. Efficace.";
  else if (!s.counted) msg = s.coffee ? "Tout le monde veut un café. Pause, vite." : pick(QUIPS.unknown);
  else if (s.consensus) msg = pick(QUIPS.consensus);
  else if (s.spread >= 3) msg = fill(pick(QUIPS.spread), { n: s.spread, min: esc(names(s.min)), max: esc(names(s.max)) });
  else msg = "Pas loin. Une petite discussion et on y est.";
  if (s.counted && s.coffee) msg += ` (${s.coffee} personne${s.coffee > 1 ? "s réclament" : " réclame"} un café.)`;
  const story = current();
  return `<section class="resultats">
    <div class="chiffres">
      ${s.average != null ? `<div><b>${String(s.average).replace(".", ",")}</b><span>moyenne</span></div><div><b>${String(s.median).replace(".", ",")}</b><span>médiane</span></div>` : ""}
      ${s.suggestion ? `<div class="sugg"><b>${esc(s.suggestion)}</b><span>le plus voté</span></div>` : ""}
      <div><b>${s.counted}/${s.count}</b><span>votes comptés</span></div>
    </div>
    <div class="barres">${order.map(v => `<div class="barre-ligne" title="${esc(names(v))}"><span class="v">${esc(v)}</span><span class="b"><i style="width:${100 * s.distribution[v] / top}%"></i></span><span class="n">${s.distribution[v]}</span></div>`).join("")}</div>
    <p class="verdict">${msg}</p>
    ${boss && story ? `<div class="valider"><span>Valider « ${esc(story.title)} » à :</span>
      ${R.values.filter(v => !SPECIAL.includes(v)).map(v => `<button class="mini${v === s.suggestion ? " primaire" : ""}" data-act="estimate" data-v="${esc(v)}">${esc(v)}</button>`).join("")}
      <label class="case"><input type="checkbox" id="suivante" ${store.get("suivante", true) ? "checked" : ""}> puis passer à la suivante</label></div>` : ""}
  </section>`;
}

function backlogHtml(R, boss, editor) {
  const done = R.stories.filter(s => s.estimate != null);
  const total = done.reduce((t, s) => t + (s.estimate === "½" ? 0.5 : Number(s.estimate) || 0), 0);
  return `<section class="backlog">
    <h3>Backlog <span class="petit">${done.length}/${R.stories.length} chiffrée${R.stories.length > 1 ? "s" : ""}${total ? ` · ${String(total).replace(".", ",")} pts` : ""}</span></h3>
    <div class="backlog-actions">${editor ? `<button class="mini" data-act="story-add">+ Ajouter</button>` : ""}${R.stories.length ? `<button class="mini" data-act="export-md">📋 Copier le bilan</button><button class="mini" data-act="export-csv">⬇️ CSV</button>` : ""}</div>
    ${R.stories.length ? `<ol>${R.stories.map((s, i) => `
      <li class="${s.id === R.current ? "courante" : ""}${s.estimate != null ? " faite" : ""}">
        <button class="titre" data-act="${boss ? "story-select" : "story-show"}" data-id="${s.id}" title="${boss ? "Chiffrer celle-ci" : "Voir"}">${esc(s.title)}</button>
        <span class="badge${s.estimate == null ? " vide" : ""}">${s.estimate != null ? esc(s.estimate) : "–"}</span>
        <span class="outils">${editor ? `<button class="mini" data-act="story-edit" data-id="${s.id}" aria-label="Modifier">✏️</button>` : ""}${boss ? `<button class="mini" data-act="story-move" data-id="${s.id}" data-dir="-1" ${i ? "" : "disabled"} aria-label="Monter">↑</button><button class="mini" data-act="story-move" data-id="${s.id}" data-dir="1" ${i < R.stories.length - 1 ? "" : "disabled"} aria-label="Descendre">↓</button><button class="mini" data-act="story-delete" data-id="${s.id}" aria-label="Supprimer">🗑</button>` : ""}</span>
      </li>`).join("")}</ol>` : `<p class="petit">Vide. ${editor ? "Collez-y vos US : titre et description, une par une ou toute une liste." : "Le PO prépare sûrement quelque chose."}</p>`}
  </section>`;
}

// Minuteur : calculé localement à partir de l'heure du serveur
function tickTimer() {
  const el = $("#minuteur"), t = S.room?.timer;
  if (!el) return;
  if (!t) { el.textContent = ""; return; }
  const left = Math.max(0, Math.round((t.endsAt - (Date.now() + S.clockOffset)) / 1000));
  el.textContent = left ? `⏱ ${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}` : "⏰ Temps écoulé !";
  el.classList.toggle("urgent", left <= 10);
  if (!left && S.timerRang !== t.endsAt) { S.timerRang = t.endsAt; sound("alarm"); toast("⏰ Temps écoulé. Posez vos cartes, lâchez vos pierres."); }
}
setInterval(tickTimer, 500);

// Un participant change d'état (cabossé, zombie…) : on le dit
function checkStageChanges() {
  for (const p of S.room.people) {
    const before = S.lastStates[p.id];
    if (before !== undefined && p.stage > before) setTimeout(() => toast(`${p.name} : ${STAGES[p.stage].label.toLowerCase()}.`), 650);
    S.lastStates[p.id] = p.stage;
  }
}

// ---------------------------------------------------------------------------------------------------------
// Actions
app.addEventListener("click", e => {
  const b = e.target.closest("[data-act]"); if (!b) return;
  const d = b.dataset, R = S.room;
  switch (d.act) {
    case "home": return go("/");
    case "vote": sound("card"); return send({ t: "vote", value: me()?.vote === d.v ? null : d.v });
    case "reveal": return send({ t: "reveal" });
    case "reset": return send({ t: "reset" });
    case "timer": return send({ t: "timer", seconds: Number(d.s) });
    case "heal": return send({ t: "heal" });
    case "claim": return send({ t: "claim" });
    case "spectator": S.profile.spectator = d.on === "1"; store.set("profil", S.profile); return send({ t: "spectator", on: d.on === "1" });
    case "weapon": S.weapon = d.w; return render();
    case "throw": return send({ t: "throw", to: d.id, item: S.weapon });
    case "seat-menu": return seatMenu(d.id);
    case "estimate": store.set("suivante", $("#suivante")?.checked ?? true); return send({ t: "story/estimate", id: R.current, value: d.v, next: $("#suivante")?.checked });
    case "story-select": return send({ t: "story/select", id: d.id });
    case "story-show": return showStory(d.id);
    case "story-move": return send({ t: "story/move", id: d.id, dir: Number(d.dir) });
    case "story-delete": { const s = R.stories.find(x => x.id === d.id); if (s && confirm(`Supprimer « ${s.title} » ?`)) send({ t: "story/delete", id: d.id }); return; }
    case "story-add": return storyForm();
    case "story-edit": return storyForm(R.stories.find(x => x.id === d.id));
    case "story-copy": { const s = current(); return copy(`${s.title}\n\n${s.text}`.trim(), "US copiée."); }
    case "unfold": $(".us-texte")?.classList.remove("replie"); return b.remove();
    case "export-md": return copy(markdown(), "Bilan copié en Markdown. Collez-le où bon vous semble.");
    case "export-csv": return download(`${slug(R.name)}.csv`, csv(), "text/csv;charset=utf-8");
    case "invite": return invite();
    case "profile": return openModal(profileForm(p => { closeModal(); send({ t: "profile", name: p.name, avatar: p.avatar }); send({ t: "spectator", on: p.spectator }); }, { submit: "Enregistrer", title: "Mon profil" }));
    case "settings": return settings();
    case "mute": S.muted = !S.muted; store.set("muet", S.muted); return render();
  }
});

function seatMenu(id) {
  const p = S.room.people.find(x => x.id === id); if (!p) return;
  const box = document.createElement("div");
  box.className = "menu-siege";
  box.innerHTML = `<h2>${esc(p.name)}</h2>
    <p class="petit">${esc(STAGES[p.stage].label)} · reçu : ${Object.entries(p.hits).map(([k, n]) => `${ITEMS[k].emoji} ${n}`).join("  ")}</p>
    <button data-m="crown">👑 Lui passer la couronne</button>
    <button data-m="kick" class="danger">🚪 L'exclure du salon</button>
    <button data-m="close">Annuler</button>`;
  box.onclick = e => {
    const m = e.target.closest("[data-m]")?.dataset.m; if (!m) return;
    if (m === "crown") send({ t: "facilitator", id });
    if (m === "kick" && confirm(`Exclure ${p.name} ?`)) send({ t: "kick", id });
    closeModal();
  };
  openModal(box);
}

function showStory(id) {
  const s = S.room.stories.find(x => x.id === id); if (!s) return;
  const box = document.createElement("div");
  box.innerHTML = `<h2>${esc(s.title)}</h2>${s.estimate != null ? `<p>Estimation : <span class="badge">${esc(s.estimate)}</span></p>` : ""}<div class="us-texte">${esc(s.text) || "<em>Pas de description.</em>"}</div><button data-m="close">Fermer</button>`;
  box.onclick = e => { if (e.target.closest("[data-m]")) closeModal(); };
  openModal(box);
}

// Ajouter (une ou plusieurs US) ou modifier une US. Une ligne collée depuis un tableur : « titre<TAB>description ».
function storyForm(story) {
  const box = document.createElement("form");
  box.className = "us-form";
  box.innerHTML = story ? `<h2>Modifier l'US</h2>
      <label>Titre <input name="title" maxlength="140" required value="${esc(story.title)}"></label>
      <label>Contenu (description, critères d'acceptation…) <textarea name="text" rows="12" maxlength="6000">${esc(story.text)}</textarea></label>
      <div class="boutons"><button type="button" data-m="close">Annuler</button><button class="primaire">Enregistrer</button></div>`
    : `<h2>Ajouter des US</h2>
      <div class="onglets"><button type="button" class="on" data-tab="une">Une US</button><button type="button" data-tab="liste">Toute une liste</button></div>
      <div data-pane="une">
        <label>Titre <input name="title" maxlength="140" placeholder="En tant qu'utilisateur, je veux…"></label>
        <label>Contenu : collez l'US, un résumé, les critères d'acceptation… <textarea name="text" rows="10" maxlength="6000" placeholder="La première ligne devient le titre si vous n'en mettez pas."></textarea></label>
      </div>
      <div data-pane="liste" hidden>
        <label>Une US par ligne (copiée depuis Jira, un tableur… : « titre », ou « titre » TAB « description »)
          <textarea name="bulk" rows="12" placeholder="PROJ-12 Connexion par lien magique&#10;PROJ-13 Export PDF des factures&#10;PROJ-14 Mode sombre (parce que)"></textarea></label>
      </div>
      <div class="boutons"><button type="button" data-m="close">Annuler</button><button class="primaire">Ajouter</button></div>`;
  box.onclick = e => {
    if (e.target.closest("[data-m]")) return closeModal();
    const tab = e.target.closest("[data-tab]"); if (!tab) return;
    box.querySelectorAll("[data-tab]").forEach(t => t.classList.toggle("on", t === tab));
    box.querySelectorAll("[data-pane]").forEach(p => { p.hidden = p.dataset.pane !== tab.dataset.tab; });
  };
  box.onsubmit = e => {
    e.preventDefault();
    const f = new FormData(box);
    if (story) send({ t: "story/update", id: story.id, title: f.get("title"), text: f.get("text") });
    else if (!$("[data-pane=liste]", box).hidden) {
      const items = f.get("bulk").split(/\r?\n/).map(l => l.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, "").trim()).filter(Boolean)
        .map(l => { const [title, ...rest] = l.split("\t"); return { title, text: rest.join("\n").trim() }; });
      if (!items.length) return;
      send({ t: "story/add", items });
    } else {
      let title = f.get("title").trim(), text = f.get("text").trim();
      if (!title && text) { const lines = text.split(/\r?\n/); title = lines.shift().trim(); text = lines.join("\n").trim(); }
      if (!title) return;
      send({ t: "story/add", title, text });
    }
    closeModal();
  };
  openModal(box);
  $("input, textarea", box).focus();
}

function invite() {
  const url = `${location.origin}/s/${S.roomId}`;
  const box = document.createElement("div");
  box.className = "invitation";
  box.innerHTML = `<h2>Inviter des estimateurs</h2>
    <img src="/api/qr.svg?salon=${S.roomId}" alt="QR code du salon" width="220" height="220">
    <p>Code du salon : <strong class="code">${S.roomId}</strong></p>
    <div class="lien-copie"><input readonly value="${esc(url)}"><button data-m="copy">Copier</button></div>
    ${navigator.share ? `<button data-m="share">Partager…</button>` : ""}
    <button data-m="close">Fermer</button>`;
  box.onclick = e => {
    const m = e.target.closest("[data-m]")?.dataset.m;
    if (m === "copy") copy(url, "Lien copié. Allez, recrutez.");
    if (m === "share") navigator.share({ title: `Pifomètre : ${S.room.name}`, text: "Viens chiffrer (et lancer des pierres)", url }).catch(() => {});
    if (m === "close") closeModal();
  };
  openModal(box);
}

function settings() {
  const R = S.room;
  const box = document.createElement("form");
  box.innerHTML = `<h2>Réglages du salon</h2>
    <label>Nom <input name="name" maxlength="60" value="${esc(R.name)}"></label>
    <label>Jeu de cartes <select name="deck">${Object.entries(DECKS).map(([k, d]) => `<option value="${k}" ${k === R.deck ? "selected" : ""}>${esc(d.label)}</option>`).join("")}</select></label>
    <label>Cartes personnalisées (séparées par des espaces) <input name="custom" value="${esc(R.customDeck.join(" "))}" placeholder="1 2 3 5 8 🤯"></label>
    <p class="petit">« ? » et « ☕ » sont toujours ajoutées. Changer de jeu efface les votes en cours.</p>
    <label class="case"><input type="checkbox" name="auto" ${R.autoReveal ? "checked" : ""}> Révéler tout seul quand tout le monde a voté</label>
    <label class="case"><input type="checkbox" name="open" ${R.openBacklog ? "checked" : ""}> Tout le monde peut ajouter et modifier les US (pratique si le PO n'anime pas)</label>
    <div class="boutons"><button type="button" data-m="close">Annuler</button><button class="primaire">Enregistrer</button></div>`;
  box.onclick = e => { if (e.target.closest("[data-m]")) closeModal(); };
  box.onsubmit = e => {
    e.preventDefault();
    const f = new FormData(box);
    const custom = f.get("custom").split(/[\s,;]+/).filter(Boolean);
    const msg = { t: "settings", name: f.get("name"), autoReveal: f.has("auto"), openBacklog: f.has("open") };
    if (custom.join(" ") !== R.customDeck.join(" ")) msg.customDeck = custom;
    if (f.get("deck") !== R.deck) msg.deck = f.get("deck");
    if (msg.deck === "perso" && !custom.length) return toast("Un jeu personnalisé sans cartes, c'est audacieux. Ajoutez-en.");
    send(msg); closeModal();
  };
  openModal(box);
}

// ---------------------------------------------------------------------------------------------------------
// Exports
const slug = s => s.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").toLowerCase() || "pifometre";
function markdown() {
  const R = S.room, cell = s => String(s).replace(/\|/g, "\\|").replace(/\n/g, " ");
  const done = R.stories.filter(s => s.estimate != null);
  const total = done.reduce((t, s) => t + (s.estimate === "½" ? 0.5 : Number(s.estimate) || 0), 0);
  return [`## ${R.name} : chiffrage du ${new Date().toLocaleDateString("fr-FR")}`, "", "| # | US | Estimation |", "|---|---|---|",
          ...R.stories.map((s, i) => `| ${i + 1} | ${cell(s.title)} | ${s.estimate ?? "–"} |`), "",
          `${done.length} US chiffrée(s) sur ${R.stories.length}${total ? `, ${total} points au total` : ""}.`].join("\n");
}
function csv() {
  const q = s => `"${String(s ?? "").replace(/"/g, '""')}"`;
  return "﻿" + [["Titre", "Estimation", "Description"].join(";"), ...S.room.stories.map(s => [q(s.title), q(s.estimate ?? ""), q(s.text)].join(";"))].join("\r\n");
}
async function copy(text, ok) {
  try { await navigator.clipboard.writeText(text); toast(ok); }
  catch {                                             // pas de presse-papiers hors HTTPS : vieille méthode
    const t = Object.assign(document.createElement("textarea"), { value: text });
    document.body.append(t); t.select();
    const done = document.execCommand("copy"); t.remove();
    toast(done ? ok : "Copie refusée par le navigateur.");
  }
}
function download(name, text, type) {
  const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(new Blob([text], { type })), download: name });
  a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ---------------------------------------------------------------------------------------------------------
// Fenêtre, notifications
function openModal(node) { modal.replaceChildren(node); modal.showModal(); }
function closeModal() { modal.close(); modal.replaceChildren(); }
modal.addEventListener("click", e => { if (e.target === modal) closeModal(); });
modal.addEventListener("close", () => modal.replaceChildren());   // fermée par Échap aussi
function toast(text) {
  const t = Object.assign(document.createElement("div"), { className: "toast", textContent: text });
  $("#toasts").append(t);
  setTimeout(() => t.classList.add("part"), 3200); setTimeout(() => t.remove(), 3800);
}

// ---------------------------------------------------------------------------------------------------------
// Projectiles : vol en cloche de l'avatar du lanceur vers celui de la cible, puis impact
const FLIGHT = 650;
function fx({ from, to, item }) {
  const src = $(`.siege[data-id="${from}"] .perso`), dst = $(`.siege[data-id="${to}"] .perso`);
  if (!dst) return;
  const a = (src || dst).getBoundingClientRect(), b = dst.getBoundingClientRect();
  const ax = a.left + a.width / 2, ay = a.top + a.height / 2, bx = b.left + b.width / 2, by = b.top + b.height / 2;
  sound("throw");
  if (reducedMotion || from === to) return setTimeout(() => impact(to, item), from === to ? 0 : 200);
  const p = Object.assign(document.createElement("span"), { className: "projectile", textContent: ITEMS[item].emoji });
  $("#fx").append(p);
  const lift = Math.max(80, Math.abs(bx - ax) / 3);
  p.animate([
    { transform: `translate(${ax}px, ${ay}px) rotate(0deg) scale(.8)` },
    { transform: `translate(${(ax + bx) / 2}px, ${Math.min(ay, by) - lift}px) rotate(360deg) scale(1.3)`, offset: .5 },
    { transform: `translate(${bx}px, ${by}px) rotate(720deg) scale(1)` },
  ], { duration: FLIGHT, easing: "cubic-bezier(.3,.1,.6,1)" }).finished.then(() => { p.remove(); impact(to, item); });
}

function impact(to, item) {
  const dst = $(`.siege[data-id="${to}"] .perso`); if (!dst) return;
  const r = dst.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + r.height / 2;
  sound(item);
  const cls = { stone: "aie", tomato: "splat", heart: "love", coffee: "slurp" }[item];
  dst.classList.remove(cls); void dst.offsetWidth; dst.classList.add(cls);
  setTimeout(() => dst.classList.remove(cls), 900);
  const bits = { stone: ["💥", "⭐", "✨"], tomato: ["🍅", "💦", "🟥"], heart: ["💕", "💖", "💗", "💞"], coffee: ["♨️", "😌"] }[item];
  const n = reducedMotion ? 1 : item === "heart" ? 7 : 4;
  for (let i = 0; i < n; i++) {
    const s = Object.assign(document.createElement("span"), { className: "eclat", textContent: bits[i % bits.length] });
    $("#fx").append(s);
    const ang = (item === "heart" || item === "coffee") ? -Math.PI / 2 + (Math.random() - .5) * 1.4 : Math.random() * Math.PI * 2;
    const dist = 30 + Math.random() * 50;
    s.animate([{ transform: `translate(${cx}px, ${cy}px) scale(.6)`, opacity: 1 },
               { transform: `translate(${cx + Math.cos(ang) * dist}px, ${cy + Math.sin(ang) * dist}px) scale(1.2)`, opacity: 0 }],
              { duration: reducedMotion ? 400 : 800 + Math.random() * 300, easing: "ease-out" }).finished.then(() => s.remove());
  }
}

// ---------------------------------------------------------------------------------------------------------
// Petits bruits synthétisés (aucun fichier son)
let audio;
function sound(kind) {
  if (S.muted) return;
  try {
    audio ||= new AudioContext();
    const t = audio.currentTime, g = audio.createGain();
    g.connect(audio.destination);
    const tone = (type, f0, f1, dur, vol = .15, at = 0) => {
      const o = audio.createOscillator(), gg = audio.createGain();
      o.type = type; o.frequency.setValueAtTime(f0, t + at); o.frequency.exponentialRampToValueAtTime(f1, t + at + dur);
      gg.gain.setValueAtTime(vol, t + at); gg.gain.exponentialRampToValueAtTime(.001, t + at + dur);
      o.connect(gg).connect(g); o.start(t + at); o.stop(t + at + dur);
    };
    const noise = (dur, vol, freq) => {
      const buf = audio.createBuffer(1, audio.sampleRate * dur, audio.sampleRate), d = buf.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / d.length) ** 2;
      const src = audio.createBufferSource(), f = audio.createBiquadFilter(), gg = audio.createGain();
      src.buffer = buf; f.type = "lowpass"; f.frequency.value = freq; gg.gain.value = vol;
      src.connect(f).connect(gg).connect(g); src.start(t);
    };
    switch (kind) {
      case "throw": noise(.25, .05, 2500); break;
      case "stone": tone("sine", 180, 60, .25, .35); noise(.08, .2, 1200); break;
      case "tomato": noise(.3, .35, 700); tone("sine", 300, 90, .15, .1); break;
      case "heart": tone("sine", 880, 880, .15, .12); tone("sine", 1320, 1320, .25, .1, .1); break;
      case "coffee": tone("triangle", 400, 700, .35, .08); break;
      case "card": tone("triangle", 600, 300, .06, .08); break;
      case "alarm": [0, .25, .5].forEach(at => tone("square", 990, 990, .15, .06, at)); break;
    }
  } catch { /* pas de son, pas de drame */ }
}

route();
