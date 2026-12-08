# Pifomètre

Chiffrage de tickets scrum (planning poker) à vue de nez, sans inscription, avec des pierres et des cœurs.

## Ce qu'il sait faire

- **Salons sans compte.** On crée un salon, on partage le lien, le code ou le QR code (bouton « Inviter »).
  Chacun choisit un nom et un avatar : un petit mochi, en 14 couleurs, 6 motifs et 6 accessoires.
- **Votes.** Jeux de cartes au choix : Fibonacci modifiée, Fibonacci pure, tailles de t-shirt, puissances
  de 2 ou cartes maison. « ? » et « ☕ » sont toujours là. Les votes restent cachés jusqu'à la révélation,
  qui peut aussi se faire toute seule quand tout le monde a voté. Le mode spectateur permet de suivre sans voter.
- **Résultats.** Moyenne, médiane, carte la plus votée et répartition des votes. Les deux extrêmes sont
  surlignés, avec un commentaire de circonstance (consensus, grand écart, demande de café).
- **Backlog.** Le PO colle une US (titre et contenu : description, critères d'acceptation…) ou toute une
  liste, une par ligne. Une liste copiée depuis Jira ou un tableur passe telle quelle : « titre », TAB,
  « description ». On peut réordonner, modifier et supprimer les US, puis valider l'estimation et passer à la
  suivante. Le bilan s'exporte en Markdown (copié dans le presse-papiers) ou en CSV (Excel, séparateur `;`).
  Le backlog est ouvert à tous par défaut, puisque le PO n'anime pas forcément ; on le réserve à
  l'animateur dans les réglages.
- **Animation.**
  - L'animateur (👑) révèle les votes, relance un tour, lance un minuteur et valide les estimations.
  - Il passe la couronne à quelqu'un d'autre ou exclut un participant.
  - Si l'animateur disparaît, n'importe qui peut ramasser la couronne.
- **Projectiles.** Une pierre, une tomate, un cœur ou un café se lancent d'un clic sur un avatar, avec une
  animation et un petit bruit synthétisé (coupable). Les pierres et les tomates abîment l'avatar :
  1. cabossé, avec un pansement ;
  2. amoché, avec un œil au beurre noir et une dent en moins ;
  3. zombie, avec un œil qui pendouille.

  Les cœurs et les cafés soignent, et l'infirmerie de l'animateur remet tout le monde à neuf.
- **Robustesse.**
  - On se reconnecte tout seul après une coupure, et on retrouve sa place au rechargement de la page.
  - Les salons sont sauvegardés sur disque et oubliés après 72 h sans visite.
  - Le serveur limite à 40 participants par salon et à un projectile toutes les 0,7 s.

## Lancer

### Avec Docker (serveur, NAS…)

```sh
docker compose up -d --build        # http://<hôte>:8095
```

| Variable | Rôle |
|---|---|
| `PUBLIC_URL` | adresse publique (lien d'invitation, QR code, contrôle de l'origine des WebSockets) ; vide : celle du navigateur |
| `TRUST_PROXY` | nombre de proxys de confiance devant l'appli (0 en direct, 1 derrière Traefik ou Render) |
| `ROOM_TTL_HOURS` | durée de vie d'un salon sans visite (72) |
| `MAX_ROOMS`, `MAX_CONNECTIONS`, `MAX_CONNECTIONS_PER_IP` | plafonds (300, 1000, 20) |
| `DATA_DIR` | dossier de sauvegarde (`/data`, monté sur `./data`, qui doit appartenir à l'UID 1000) |

Le conteneur tourne verrouillé : système de fichiers en lecture seule, aucun privilège, 256 Mo de mémoire,
un demi-processeur.

### Sur Render (gratuit, adresse en `*.onrender.com`)

New → Blueprint, puis choisir ce dépôt : `render.yaml` fait le reste. L'offre gratuite endort le service après
15 min sans activité ; le réveil prend environ une minute, et les salons en cours sont perdus (disque
éphémère). Ouvrir la page quelques minutes avant la réunion suffit.

### Sur un poste, sans Docker

```sh
npm ci && npm start                 # Node 22 ou plus ; http://<nom-du-poste>:8080 pour les collègues
```

Sous Windows, le pare-feu demande d'autoriser Node au premier lancement (réseau privé ou de domaine
seulement).

## Sécurité

L'appli est faite pour être exposée sur Internet sans compte. Chaque protection est rejouée par un test
(`test/salon.test.js`, section « sécurité »).

- **Identité.** Chaque participant a un identifiant public, vu de tous, et un jeton secret, connu de son seul
  navigateur, qui lui rend sa place. Le navigateur du créateur garde une clé d'animateur, elle aussi secrète.
- **Entrées.**
  - Tout ce qui vient du réseau est typé, tronqué et borné : noms, US, cartes, minuteur.
  - Les objets indexés par un identifiant reçu sont lus par propriété propre (`Object.hasOwn`), ce qui exclut
    `__proto__` et la pollution de prototype.
  - Tout texte est échappé à l'affichage, et une politique CSP stricte interdit tout script étranger ou
    en ligne.
- **Déni de service.**
  - Par adresse : la création de salons (10 d'avance, puis 1 toutes les 2 min), les appels à l'API et les
    connexions simultanées sont limités, et deviner un code de salon coûte cher.
  - Par connexion : 8 messages par seconde, au-delà la connexion est coupée ; messages de 64 ko au plus.
  - Plafonds globaux : salons, participants, US et texte par salon (80 000 caractères).
  - Les envois groupés (50 ms) empêchent une rafale de se démultiplier. Un client qui ne lit plus est coupé,
    et les connexions lentes ou mortes sont fermées.
- **Fichiers.** Seuls les fichiers de `public/`, lus au démarrage, sont servis : aucun chemin n'est construit
  à partir de l'URL.
- **Dépendances.** `npm audit` en intégration continue et Dependabot chaque semaine.

Ce qui reste hors de portée de l'appli : une attaque massive et distribuée (des milliers d'adresses). Elle se
traite en amont (Cloudflare, ou l'hébergeur). Et quiconque a le lien d'un salon peut y entrer : c'est voulu,
mais il ne faut pas y coller de secrets.

## Structure

| Fichier | Rôle |
|---|---|
| `server.js` | HTTP (fichiers, `POST /api/salons`, `GET /api/qr.svg?salon=`, `/sante`) et WebSocket `/ws` |
| `public/regles.js` | règles partagées : jeux de cartes, statistiques, dégâts |
| `public/avatar.js` | avatars SVG et leurs quatre états |
| `public/app.js` | interface (sans framework ; mise à jour du DOM en place) |
| `test/salon.test.js` | tests de bout en bout : vrai serveur, vrais clients WebSocket |

## Tests

```sh
npm install && npm test
```

## Licence

GPL-3.0 : voir [`LICENSE`](LICENSE).
