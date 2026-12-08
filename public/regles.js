// Règles partagées par le serveur et le navigateur : jeux de cartes, statistiques du vote, dégâts.

export const SPECIAL = ["?", "☕"];                      // « aucune idée » et « pause café » : jamais comptés
export const DECKS = {
  fibonacci: { label: "Fibonacci modifiée", values: ["0", "½", "1", "2", "3", "5", "8", "13", "20", "40", "100"] },
  fibo:      { label: "Fibonacci pure",     values: ["0", "1", "2", "3", "5", "8", "13", "21", "34", "55", "89"] },
  tshirt:    { label: "Tailles de t-shirt", values: ["XS", "S", "M", "L", "XL", "XXL"] },
  puissances:{ label: "Puissances de 2",    values: ["0", "1", "2", "4", "8", "16", "32", "64"] },
  perso:     { label: "Personnalisé",       values: [] },
};

export function deckValues(room) {
  const base = room.deck === "perso" ? room.customDeck : DECKS[room.deck]?.values ?? DECKS.fibonacci.values;
  return [...(base.length ? base : DECKS.fibonacci.values), ...SPECIAL];
}

const asNumber = v => (v === "½" ? 0.5 : /^\d+(\.\d+)?$/.test(v) ? Number(v) : null);

// Bilan d'un vote. Les cartes sont rangées dans l'ordre du jeu : l'écart se mesure en cartes, ce qui marche
// aussi pour les t-shirts. `suggestion` est la carte la plus votée (à égalité, la plus grosse : prudence).
export function statsOf(votes, values) {
  const counted = votes.filter(v => !SPECIAL.includes(v) && values.includes(v));
  const distribution = Object.create(null);
  for (const v of votes) distribution[v] = (distribution[v] || 0) + 1;
  const res = { count: votes.length, counted: counted.length, distribution, average: null, median: null,
                min: null, max: null, spread: 0, consensus: null, suggestion: null, coffee: distribution["☕"] || 0 };
  if (!counted.length) return res;
  const rank = v => values.indexOf(v);
  const sorted = [...counted].sort((a, b) => rank(a) - rank(b));
  res.min = sorted[0]; res.max = sorted.at(-1);
  res.spread = rank(res.max) - rank(res.min);
  const nums = counted.map(asNumber);
  if (nums.every(n => n !== null)) {
    res.average = Math.round(nums.reduce((a, b) => a + b, 0) / nums.length * 10) / 10;
    const s = [...nums].sort((a, b) => a - b), m = s.length >> 1;
    res.median = s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }
  let best = null;
  for (const v of sorted) if (best === null || distribution[v] >= distribution[best]) best = v;
  res.suggestion = best;
  if (res.spread === 0 && counted.length >= 2) res.consensus = res.min;
  return res;
}

// Dégâts : une pierre fait mal, une tomate salit, un cœur soigne, un café remonte un peu le moral.
export const ITEMS = {
  stone:  { label: "Pierre",  emoji: "🪨", damage: 1 },
  tomato: { label: "Tomate",  emoji: "🍅", damage: 0.5 },
  heart:  { label: "Cœur",    emoji: "💖", damage: -1 },
  coffee: { label: "Café",    emoji: "☕", damage: -0.25 },
};
export const STAGES = [
  { min: 0,  label: "Frais comme un gardon" },
  { min: 3,  label: "Un peu cabossé" },
  { min: 6,  label: "Sérieusement amoché" },
  { min: 10, label: "Zombie certifié" },
];
export const MAX_DAMAGE = 14;

export function damageStage(damage) {
  let s = 0;
  STAGES.forEach((st, i) => { if (damage >= st.min) s = i; });
  return s;
}

export function applyHit(person, item) {
  const it = ITEMS[item]; if (!it) return;
  person.damage = Math.max(0, Math.min(MAX_DAMAGE, Math.round((person.damage + it.damage) * 100) / 100));
  person.hits[item] = (person.hits[item] || 0) + 1;
}
