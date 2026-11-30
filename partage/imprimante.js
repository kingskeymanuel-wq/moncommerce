/**
 * Imprimante de tickets (thermique 58 ou 80 mm, langage ESC/POS), sans pilote.
 *
 *  - Bluetooth (Chrome sur Android, ordinateur Windows / Mac / Linux) : imprimantes Bluetooth « BLE »,
 *    la plupart des imprimantes mobiles récentes. Le navigateur affiche la liste, on choisit l'imprimante.
 *  - USB ou Bluetooth déjà appairé à l'ordinateur (Chrome / Edge sur ordinateur) : port série.
 *  - Sinon (iPhone, autre navigateur) : impression du système (window.print), AirPrint, ou l'application
 *    RawBT sur Android pour les anciennes imprimantes Bluetooth.
 *
 * Le choix est retenu sur l'appareil (localStorage). Accents retirés : toutes les imprimantes les impriment ainsi.
 */
import { lignesTicket } from "./ticket.js";

const CLE = "vp-imprimante";
// Services des imprimantes thermiques Bluetooth les plus courantes (sans eux, Chrome refuse d'y écrire)
const SERVICES = [
  "000018f0-0000-1000-8000-00805f9b34fb", "0000ff00-0000-1000-8000-00805f9b34fb", "0000ffe0-0000-1000-8000-00805f9b34fb",
  "0000fee7-0000-1000-8000-00805f9b34fb", "0000ae30-0000-1000-8000-00805f9b34fb", "0000ae00-0000-1000-8000-00805f9b34fb",
  "e7810a71-73ae-499d-8c15-faa9aef0c3f2", "49535343-fe7d-4ae5-8fa9-9fafd205e455",
  // Autres modèles courants (Xprinter, Goojprt, MUNBYN, PeriPage, Phomemo, imprimantes « BlueTooth Printer »…)
  "0000fff0-0000-1000-8000-00805f9b34fb", "0000ffe5-0000-1000-8000-00805f9b34fb", "0000ff12-0000-1000-8000-00805f9b34fb",
  "0000af30-0000-1000-8000-00805f9b34fb", "0000ae3a-0000-1000-8000-00805f9b34fb", "0000ff80-0000-1000-8000-00805f9b34fb",
  "0000fef0-0000-1000-8000-00805f9b34fb", "0000ff10-0000-1000-8000-00805f9b34fb", "0000ff02-0000-1000-8000-00805f9b34fb",
  "6e400001-b5a3-f393-e0a9-e50e24dcca9e", "0000feea-0000-1000-8000-00805f9b34fb", "0000ffb0-0000-1000-8000-00805f9b34fb",
];

const lire = () => { try { return JSON.parse(localStorage.getItem(CLE) || "null") || {}; } catch { return {}; } };
const ecrire = (v) => { try { localStorage.setItem(CLE, JSON.stringify(v)); } catch { /* stockage indisponible */ } };

let lien = null; // { type: "ble", car } | { type: "serie", port }

export const bluetoothPossible = () => typeof navigator !== "undefined" && "bluetooth" in navigator;
export const seriePossible = () => typeof navigator !== "undefined" && "serial" in navigator;
export function etat() {
  const r = lire();
  return { type: r.type || null, nom: r.nom || null, largeur: r.largeur === 80 ? 80 : 58, connectee: Boolean(lien), bluetooth: bluetoothPossible(), serie: seriePossible() };
}
export function reglerLargeur(mm) { ecrire({ ...lire(), largeur: mm === 80 ? 80 : 58 }); }
export function oublier() { lien = null; ecrire({ largeur: lire().largeur }); }

async function caracteristique(serveur) {
  const services = await serveur.getPrimaryServices();
  for (const s of services) {
    for (const c of await s.getCharacteristics()) if (c.properties.writeWithoutResponse || c.properties.write) return c;
  }
  throw new Error("Imprimante trouvée, mais son canal d'impression n'est pas reconnu (" + (services.map((s) => s.uuid.slice(4, 8)).join(", ") || "aucun service") + ")");
}

/** Choix d'une imprimante Bluetooth (fenêtre du navigateur). */
export async function connecterBluetooth() {
  if (!bluetoothPossible()) throw new Error("Bluetooth indisponible dans ce navigateur : utilisez Chrome sur Android ou sur ordinateur");
  const appareil = await navigator.bluetooth.requestDevice({ acceptAllDevices: true, optionalServices: [...new Set(SERVICES)] });
  const car = await caracteristique(await appareil.gatt.connect());
  appareil.addEventListener("gattserverdisconnected", () => { if (lien?.type === "ble") lien = null; });
  lien = { type: "ble", car, appareil };
  ecrire({ ...lire(), type: "ble", nom: appareil.name || "Imprimante Bluetooth" });
  return etat();
}

/** Imprimante USB, ou Bluetooth appairée à l'ordinateur (port série). */
export async function connecterSerie() {
  if (!seriePossible()) throw new Error("Connexion USB indisponible dans ce navigateur : utilisez Chrome ou Edge sur ordinateur");
  const port = await navigator.serial.requestPort();
  await port.open({ baudRate: 9600 });
  lien = { type: "serie", port };
  ecrire({ ...lire(), type: "serie", nom: "Imprimante USB / Bluetooth" });
  return etat();
}

/** Retrouve sans demander l'imprimante déjà autorisée (quand le navigateur le permet). */
async function reconnecter() {
  const r = lire();
  if (r.type === "ble" && navigator.bluetooth?.getDevices) {
    const a = (await navigator.bluetooth.getDevices()).find((d) => !r.nom || d.name === r.nom);
    if (a) { const car = await caracteristique(await a.gatt.connect()); lien = { type: "ble", car, appareil: a }; return true; }
  }
  if (r.type === "serie" && navigator.serial?.getPorts) {
    const [port] = await navigator.serial.getPorts();
    if (port) { if (!port.writable) await port.open({ baudRate: 9600 }); lien = { type: "serie", port }; return true; }
  }
  return false;
}

async function envoyer(octets) {
  if (!lien && !(await reconnecter().catch(() => false))) throw new Error("Imprimante non connectée : touchez « Imprimante » pour la choisir");
  if (lien.type === "ble") {
    const ecrit = (b) => (lien.car.properties.writeWithoutResponse && lien.car.writeValueWithoutResponse ? lien.car.writeValueWithoutResponse(b) : lien.car.writeValue(b));
    for (let i = 0; i < octets.length; i += 100) { await ecrit(octets.slice(i, i + 100)); await new Promise((r) => setTimeout(r, 20)); }
  } else {
    const w = lien.port.writable.getWriter();
    try { await w.write(octets); } finally { w.releaseLock(); }
  }
}

/* ---------- ESC/POS ---------- */
const sansAccents = (s) => String(s ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[’‘]/g, "'").replace(/[«»“”]/g, '"').replace(/[  ]/g, " ").replace(/[—–]/g, "-").replace(/[^\x20-\x7e]/g, "");
const ESC = 0x1b, GS = 0x1d;
export function ticketEscPos(t, largeur) {
  const col = largeur === 80 ? 48 : 32;
  const o = [ESC, 0x40]; // initialisation
  const texte = (s) => { for (const c of sansAccents(s)) o.push(c.charCodeAt(0)); o.push(0x0a); };
  const aligner = (n) => o.push(ESC, 0x61, n); // 0 gauche, 1 centre
  const gras = (v) => o.push(ESC, 0x45, v ? 1 : 0);
  const taille = (v) => o.push(GS, 0x21, v); // 0x00 normal, 0x11 double, 0x01 double hauteur
  const coupe = (s, n) => { const x = sansAccents(s); return x.length > n ? x.slice(0, n) : x; };
  // Découpe en lignes de n caractères, aux espaces (ou n'importe où pour une adresse)
  const morceaux = (s, n, brut = false) => {
    const x = sansAccents(s); if (brut) return x.match(new RegExp(`.{1,${n}}`, "g")) || [""];
    const res = []; let cur = "";
    for (const mot of x.split(" ")) { if ((cur + " " + mot).trim().length > n && cur) { res.push(cur); cur = mot; } else cur = (cur + " " + mot).trim(); }
    if (cur) res.push(cur); return res.flatMap((m) => m.match(new RegExp(`.{1,${n}}`, "g")) || [""]);
  };
  const deux = (g, d) => { const dd = coupe(d, col); const gg = coupe(g, Math.max(1, col - dd.length - 1)); return gg + " ".repeat(Math.max(1, col - gg.length - dd.length)) + dd; };
  for (const l of lignesTicket(t)) {
    if (l.k === "titre") { aligner(1); gras(1); const court = sansAccents(l.txt).length <= col / 2; if (court) taille(0x11); for (const m of morceaux(l.txt, court ? col / 2 : col)) texte(m); taille(0); gras(0); }
    else if (l.k === "centre") { aligner(1); gras(l.gras ? 1 : 0); for (const m of morceaux(l.txt, col)) texte(m); gras(0); }
    else if (l.k === "sep") { aligner(0); texte("-".repeat(col)); }
    else if (l.k === "texte") { aligner(0); for (const m of morceaux(l.txt, col)) texte(m); }
    else if (l.k === "badge") { aligner(1); gras(1); texte(`** ${l.txt} **`); gras(0); }
    else if (l.k === "ligne") {
      aligner(0);
      if (l.grand) { gras(1); taille(0x01); texte(deux(l.g, l.d)); taille(0); gras(0); }
      else { gras(l.gras ? 1 : 0); texte(deux(l.g, l.d)); gras(0); }
    }
  }
  aligner(1); texte("Merci de votre visite !");
  if (t.lien) for (const m of morceaux(t.lien.replace(/^https?:\/\//, ""), col, true)) texte(m);
  o.push(0x0a, 0x0a, 0x0a, 0x0a, GS, 0x56, 0x01); // avance et coupe (ignorée sans massicot)
  return new Uint8Array(o);
}

/** Imprime le ticket sur l'imprimante choisie. */
export async function imprimerTicket(t) { await envoyer(ticketEscPos(t, etat().largeur)); }

/** Petit ticket d'essai. */
export async function imprimerEssai(nomBoutique = "Ma boutique") {
  const largeur = etat().largeur;
  await envoyer(ticketEscPos({
    date: new Date().toISOString(), boutique: { nom: nomBoutique }, numero_ticket: "ESSAI",
    lignes: [{ nom: "Article d'essai", quantite: 1, prix_unitaire: 1000, total: 1000 }], total: 1000, total_articles: 1,
    paiement: { mode: "Espèces", statut: "payee" },
  }, largeur));
}

/** Une imprimante a-t-elle été choisie sur cet appareil ? */
export const choisie = () => Boolean(lire().type);
