// Avatars : un petit mochi tout rond, décliné en couleurs, motifs et accessoires.
// L'état (0 à 3) l'abîme progressivement : pansement, œil au beurre noir, puis zombie à l'œil qui pendouille.

export const COLORS = ["#ff8fab", "#ffb26b", "#ffd166", "#b5e48c", "#76c893", "#4cc9f0", "#8ecae6",
                       "#a0a8ff", "#c77dff", "#f4a6d7", "#e9c46a", "#9ad1d4", "#d4a373", "#cdb4db"];
export const PATTERNS = { uni: "Uni", pois: "Pois", rayures: "Rayures", carreaux: "Carreaux", etoiles: "Étoiles", taches: "Taches" };
export const ACCESSORIES = { aucun: "Rien", chapeau: "Chapeau de fête", lunettes: "Lunettes", noeud: "Nœud", couronne: "Couronne", casque: "Casque audio" };

const BODY = "M50 12 C74 12 90 30 90 56 C90 80 74 92 50 92 C26 92 10 80 10 56 C10 30 26 12 50 12 Z";

function pattern(id, kind) {
  const ink = "rgba(255,255,255,.55)";
  switch (kind) {
    case "pois": return `<pattern id="${id}" width="14" height="14" patternUnits="userSpaceOnUse"><circle cx="4" cy="4" r="2.6" fill="${ink}"/><circle cx="11" cy="11" r="2.6" fill="${ink}"/></pattern>`;
    case "rayures": return `<pattern id="${id}" width="12" height="12" patternUnits="userSpaceOnUse" patternTransform="rotate(35)"><rect width="5" height="12" fill="${ink}"/></pattern>`;
    case "carreaux": return `<pattern id="${id}" width="16" height="16" patternUnits="userSpaceOnUse"><rect width="8" height="16" fill="rgba(255,255,255,.3)"/><rect width="16" height="8" fill="rgba(255,255,255,.3)"/></pattern>`;
    case "etoiles": return `<pattern id="${id}" width="18" height="18" patternUnits="userSpaceOnUse"><path d="M9 3l1.6 3.6 3.9.4-2.9 2.6.8 3.8L9 11.5l-3.4 1.9.8-3.8L3.5 7l3.9-.4z" fill="${ink}"/></pattern>`;
    case "taches": return `<pattern id="${id}" width="40" height="40" patternUnits="userSpaceOnUse"><path d="M6 8c5-4 12 0 10 6s-10 6-11 1 -3-4 1-7z" fill="rgba(60,40,40,.22)"/><path d="M26 24c6-3 11 2 8 7s-11 4-11-1 0-4 3-6z" fill="rgba(60,40,40,.22)"/></pattern>`;
    default: return "";
  }
}

const eye = (x, y) => `<ellipse cx="${x}" cy="${y}" rx="5" ry="6.5" fill="#2b2233"/><circle cx="${x + 1.8}" cy="${y - 2.4}" r="1.9" fill="#fff"/>`;

function face(stage) {
  const cheeks = `<ellipse cx="27" cy="62" rx="6" ry="3.6" fill="#ff6b8b" opacity=".45"/><ellipse cx="73" cy="62" rx="6" ry="3.6" fill="#ff6b8b" opacity=".45"/>`;
  if (stage === 0) return `${cheeks}${eye(37, 50)}${eye(63, 50)}<path d="M43 62 Q50 70 57 62" stroke="#2b2233" stroke-width="3" fill="none" stroke-linecap="round"/>`;
  if (stage === 1) return `${cheeks}${eye(37, 51)}${eye(63, 51)}
    <path d="M42 66 Q46 62 50 66 T58 66" stroke="#2b2233" stroke-width="3" fill="none" stroke-linecap="round"/>
    <ellipse cx="66" cy="26" rx="7" ry="5" fill="#e07a8b" opacity=".7"/>
    <g transform="rotate(-25 34 30)"><rect x="22" y="26" width="24" height="9" rx="4" fill="#f3d2a2" stroke="#d9a86c"/><rect x="31" y="27" width="6" height="7" fill="#e8bb85"/><circle cx="26" cy="30.5" r=".8" fill="#d9a86c"/><circle cx="42" cy="30.5" r=".8" fill="#d9a86c"/></g>`;
  if (stage === 2) return `${cheeks}
    <circle cx="37" cy="51" r="10" fill="#5a3d7a" opacity=".55"/><circle cx="37" cy="51" r="7" fill="#3e2a57" opacity=".5"/>
    <path d="M32 51 Q37 47 42 51" stroke="#2b2233" stroke-width="3" fill="none" stroke-linecap="round"/>${eye(63, 51)}
    <path d="M42 68 L58 66" stroke="#2b2233" stroke-width="3" stroke-linecap="round"/><rect x="47" y="66" width="4" height="4" fill="#fff" stroke="#2b2233" stroke-width="1"/>
    <path d="M52 57 q1.5 5 0 7 q-2 -2 0 -7z" fill="#d62839"/>
    <g transform="rotate(20 66 24)"><rect x="56" y="20" width="22" height="8" rx="4" fill="#f3d2a2" stroke="#d9a86c"/><rect x="64" y="21" width="6" height="6" fill="#e8bb85"/></g>
    <g transform="rotate(-20 66 24)"><rect x="56" y="20" width="22" height="8" rx="4" fill="#f3d2a2" stroke="#d9a86c"/></g>
    <path d="M24 34 q2 6 0 9 q-3 -3 0 -9z" fill="#d62839" opacity=".9"/>`;
  // zombie : un œil en spirale, l'autre qui pend au bout de son nerf, points de suture et bave
  return `
    <path d="M37 50 m-6 0 a6 6 0 1 1 12 0 a4 4 0 1 1 -8 0 a2 2 0 1 1 4 0" stroke="#2b2233" stroke-width="2.2" fill="none"/>
    <ellipse cx="63" cy="50" rx="7" ry="7.5" fill="#1c1420"/>
    <path class="nerf" d="M63 54 C68 64 56 72 64 83" stroke="#d62839" stroke-width="2.4" fill="none"/>
    <g class="oeil-pendant"><path d="M64 83 v6" stroke="#d62839" stroke-width="2.4"/><circle cx="64" cy="91" r="7.5" fill="#fffef2" stroke="#2b2233" stroke-width="1.6"/><circle cx="66" cy="93.5" r="3.4" fill="#2b2233"/><circle cx="67.2" cy="92.3" r="1.1" fill="#fff"/><path d="M58 88 q2 1.5 3.5 -1 M69 87 q-1 2 1 3" stroke="#d62839" stroke-width="1" fill="none"/></g>
    <path d="M36 66 L54 64" stroke="#2b2233" stroke-width="3" stroke-linecap="round"/>
    <path d="M39 62 v7 M44 61.5 v7 M49 61 v7" stroke="#2b2233" stroke-width="1.5"/>
    <path d="M40 67 q1 6 -1 9 q-2 -4 1 -9z" fill="#9be564" opacity=".85"/>
    <path d="M22 30 L36 24 M25 25 l3 6 M30 23 l3 6" stroke="#2b2233" stroke-width="1.8" stroke-linecap="round"/>
    <path d="M78 36 q2 6 0 9 q-3 -3 0 -9z" fill="#d62839"/>`;
}

function accessory(kind, stage) {
  switch (kind) {
    case "chapeau": return `<g transform="rotate(${stage === 3 ? 28 : 12} 62 16)"><path d="M50 22 L62 -6 L74 22 Z" fill="#ff5d8f" stroke="#2b2233" stroke-width="1.5"/><path d="M54 13 L70 13 M57 5 L67 5" stroke="#ffd166" stroke-width="3"/><circle cx="62" cy="-6" r="4" fill="#ffd166"/></g>`;
    case "lunettes": return `<g fill="rgba(255,255,255,.25)" stroke="#2b2233" stroke-width="2.5"><circle cx="37" cy="50" r="10"/><circle cx="63" cy="50" r="10"/><path d="M47 50 h6" fill="none"/></g>`;
    case "noeud": return `<g transform="translate(66 18) rotate(${stage >= 2 ? 40 : 15})"><path d="M0 0 L-12 -8 L-12 8 Z M0 0 L12 -8 L12 8 Z" fill="#ef476f" stroke="#2b2233" stroke-width="1.5"/><circle r="3.5" fill="#ef476f" stroke="#2b2233" stroke-width="1.5"/></g>`;
    case "couronne": return `<g transform="rotate(${stage === 3 ? -22 : 0} 50 14)"><path d="M34 20 L34 4 L42 12 L50 2 L58 12 L66 4 L66 20 Z" fill="#ffd166" stroke="#2b2233" stroke-width="1.5"/><circle cx="50" cy="13" r="2.5" fill="#ef476f"/></g>`;
    case "casque": return `<g fill="none" stroke="#2b2233" stroke-width="4"><path d="M14 52 C14 14 86 14 86 52"/></g><rect x="6" y="46" width="12" height="20" rx="5" fill="#457b9d" stroke="#2b2233" stroke-width="1.5"/><rect x="82" y="46" width="12" height="20" rx="5" fill="#457b9d" stroke="#2b2233" stroke-width="1.5"/>`;
    default: return "";
  }
}

// Rend l'avatar en SVG (chaîne). `stage` : 0 frais, 1 cabossé, 2 amoché, 3 zombie.
export function avatarSVG(av = {}, stage = 0, opts = {}) {
  const id = "pifo";                                  // identifiants fixes : un même avatar donne toujours le même SVG
  const color = COLORS[(av.color ?? 0) % COLORS.length];
  const pat = pattern(`${id}-${av.pattern}`, av.pattern);
  const zombie = stage === 3;
  return `<svg class="avatar stage${stage}${opts.cls ? " " + opts.cls : ""}" viewBox="-4 -10 108 108" role="img" aria-label="${String(opts.label ?? "avatar").replace(/[&<>"']/g, "")}">
    <defs>${pat}<radialGradient id="${id}g" cx=".35" cy=".3" r=".8"><stop offset="0" stop-color="#fff" stop-opacity=".45"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient></defs>
    <ellipse cx="50" cy="95" rx="30" ry="4" fill="rgba(0,0,0,.15)"/>
    <path d="${BODY}" fill="${color}" stroke="#2b2233" stroke-width="2.5"/>
    ${pat ? `<path d="${BODY}" fill="url(#${id}-${av.pattern})"/>` : ""}
    ${zombie ? `<path d="${BODY}" fill="#6a994e" opacity=".45"/>` : stage === 2 ? `<path d="${BODY}" fill="#7a6a80" opacity=".15"/>` : ""}
    <path d="${BODY}" fill="url(#${id}g)"/>
    ${face(stage)}
    ${accessory(av.accessory, stage)}
  </svg>`;
}
