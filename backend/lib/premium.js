/**
 * Formule Premium de VENDRE+.
 *
 *   Gratuit  : boutique, caisse, stocks, commandes, clients, tickets — pour toujours.
 *   Premium  : tous les agents IA (campagnes, messages, alertes, tâches automatiques,
 *              réseaux sociaux par Make, prospection) — 1 mois d'essai offert, puis
 *              10 000 F CFA par mois, payés par Wave au propriétaire de la plateforme.
 *
 * L'administrateur paie par le lien Wave du propriétaire (montant déjà rempli), puis déclare
 * son paiement (numéro Wave + référence). Rien n'est activé avant que le propriétaire ait
 * vérifié l'argent sur Wave et confirmé « Argent reçu » dans MANUX digital (API /api/proprietaire,
 * clé PROPRIETAIRE_CLE). Chaque paiement confirmé ajoute un mois, à la suite de l'essai ou
 * de l'échéance en cours.
 */
const { nanoid } = require("nanoid");
const db = require("../db");

const JOUR = 864e5;
const base = () => db.plateforme; // base commune à tous les espaces (annuaire des boutiques)
base().exec(`
  CREATE TABLE IF NOT EXISTS premium (
    boutique_id TEXT PRIMARY KEY, essai_fin TEXT NOT NULL, echeance TEXT, offert INTEGER NOT NULL DEFAULT 0,
    cree_le TEXT NOT NULL, maj_le TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS paiements_premium (
    id TEXT PRIMARY KEY, boutique_id TEXT NOT NULL, montant INTEGER NOT NULL, mois INTEGER NOT NULL DEFAULT 1,
    telephone TEXT, reference TEXT NOT NULL, statut TEXT NOT NULL DEFAULT 'declare', -- declare | valide | refuse
    auteur TEXT, note TEXT, cree_le TEXT NOT NULL, traite_le TEXT);
  CREATE INDEX IF NOT EXISTS idx_paiements_premium ON paiements_premium(statut, cree_le);
`);

// Paiement Wave automatique (API Wave Business) : session ouverte puis confirmée par le webhook de Wave
for (const col of ["session_id TEXT", "canal TEXT"]) { try { base().exec("ALTER TABLE paiements_premium ADD COLUMN " + col); } catch { /* déjà là */ } }

const DEFAUTS = { prix: "10000", essai_jours: "30", duree_jours: "30", lien_wave: "", contact_whatsapp: "", numero_wave: "" };
function reglages() {
  const r = {};
  for (const k of Object.keys(DEFAUTS)) r[k] = db.reglages.lire("premium_" + k) ?? DEFAUTS[k];
  r.prix = Math.max(0, Math.round(Number(r.prix) || 0));
  r.essai_jours = Math.max(0, Math.round(Number(r.essai_jours) || 0));
  r.duree_jours = Math.min(366, Math.max(1, Math.round(Number(r.duree_jours) || 30)));
  r.numero_wave = r.numero_wave || String(process.env.WAVE_NUMERO || "").replace(/\D/g, "");
  return r;
}
function ecrireReglages(v = {}) {
  if (v.lien_wave !== undefined) {
    const l = String(v.lien_wave || "").trim();
    if (l && !/^https:\/\/pay\.wave\.com\/[A-Za-z0-9/_.?=&%-]+$/.test(l)) return { erreur: "Lien Wave invalide (https://pay.wave.com/…)" };
    db.reglages.ecrire("premium_lien_wave", l.slice(0, 300));
  }
  if (v.prix !== undefined) {
    const n = Math.round(Number(v.prix));
    if (!(n >= 100 && n <= 1000000)) return { erreur: "Prix invalide" };
    db.reglages.ecrire("premium_prix", String(n));
  }
  if (v.numero_wave !== undefined) db.reglages.ecrire("premium_numero_wave", String(v.numero_wave || "").replace(/\D/g, "").slice(0, 15));
  if (v.contact_whatsapp !== undefined) db.reglages.ecrire("premium_contact_whatsapp", String(v.contact_whatsapp || "").replace(/[^0-9+ ]/g, "").slice(0, 25));
  return { reglages: reglages() };
}

/** Lien Wave du propriétaire avec le montant déjà rempli. */
function lienPaiement(montant = reglages().prix) {
  const l = reglages().lien_wave;
  if (!l) return null;
  const u = new URL(l);
  u.searchParams.set("amount", String(montant));
  return u.toString();
}

const lire = (boutiqueId) => base().prepare("SELECT * FROM premium WHERE boutique_id = ?").get(boutiqueId);
/** Premier passage : l'espace reçoit son mois d'essai (les espaces déjà ouverts aussi, à partir d'aujourd'hui). */
function creer(boutiqueId) {
  const maintenant = new Date().toISOString();
  base().prepare("INSERT OR IGNORE INTO premium (boutique_id, essai_fin, echeance, cree_le, maj_le) VALUES (?, ?, NULL, ?, ?)")
    .run(boutiqueId, new Date(Date.now() + reglages().essai_jours * JOUR).toISOString(), maintenant, maintenant);
  return lire(boutiqueId);
}

/** État Premium d'un espace : essai, actif (payé), offert, ou gratuit (fonctions de base seulement). */
function etat(boutiqueId) {
  const a = lire(boutiqueId) || creer(boutiqueId);
  const maintenant = Date.now();
  const essai = new Date(a.essai_fin).getTime() > maintenant;
  const paye = Boolean(a.echeance) && new Date(a.echeance).getTime() > maintenant;
  const statut = a.offert ? "offert" : paye && !essai ? "actif" : essai ? "essai" : "gratuit";
  const fin = statut === "essai" ? (paye ? a.echeance : a.essai_fin) : statut === "actif" ? a.echeance : null;
  return {
    statut, premium: statut !== "gratuit",
    essai_fin: a.essai_fin, echeance: a.echeance, paye_pendant_essai: essai && paye,
    fin, jours_restants: fin ? Math.max(0, Math.ceil((new Date(fin).getTime() - maintenant) / JOUR)) : 0,
  };
}
const actif = (boutiqueId) => etat(boutiqueId).premium;

/** Un mois payé : à la suite de l'essai, de l'échéance en cours, ou à partir d'aujourd'hui. */
function prolonger(boutiqueId, mois = 1) {
  const a = lire(boutiqueId) || creer(boutiqueId);
  const depart = Math.max(Date.now(), new Date(a.essai_fin).getTime(), a.echeance ? new Date(a.echeance).getTime() : 0);
  base().prepare("UPDATE premium SET echeance = ?, maj_le = ? WHERE boutique_id = ?")
    .run(new Date(depart + mois * reglages().duree_jours * JOUR).toISOString(), new Date().toISOString(), boutiqueId);
  return etat(boutiqueId);
}

const lirePaiement = (id) => base().prepare("SELECT * FROM paiements_premium WHERE id = ?").get(String(id));
const paiementsDe = (boutiqueId) => base().prepare("SELECT * FROM paiements_premium WHERE boutique_id = ? ORDER BY cree_le DESC LIMIT 24").all(boutiqueId);

/** L'administrateur déclare son paiement Wave. Rien n'est activé avant la confirmation du propriétaire. */
/** Nombre de mois payés d'un coup (1 à 12). */
const moisValide = (m) => { const n = Math.round(Number(m) || 1); return n >= 1 && n <= 12 ? n : null; };

function declarer(boutiqueId, { telephone, reference, auteur, mois = 1 }) {
  const nbMois = moisValide(mois);
  if (!nbMois) return { erreur: "Choisissez de 1 à 12 mois" };
  const tel = String(telephone || "").replace(/[^0-9+]/g, "");
  const ref = String(reference || "").trim().replace(/\s+/g, "").toUpperCase();
  if (tel.replace(/\D/g, "").length < 8) return { erreur: "Indiquez le numéro Wave qui a payé" };
  if (!/^[A-Z0-9_-]{6,40}$/.test(ref)) return { erreur: "Copiez la référence de la transaction affichée dans Wave (au moins 6 caractères)" };
  if (base().prepare("SELECT 1 FROM paiements_premium WHERE reference = ? AND statut <> 'refuse'").get(ref)) return { erreur: "Cette référence a déjà été déclarée" };
  if (base().prepare("SELECT COUNT(*) AS n FROM paiements_premium WHERE boutique_id = ? AND statut = 'declare'").get(boutiqueId).n >= 2)
    return { erreur: "Deux paiements attendent déjà d'être vérifiés : patientez un peu, ils seront confirmés très vite" };
  const id = nanoid();
  base().prepare("INSERT INTO paiements_premium (id, boutique_id, montant, mois, telephone, reference, statut, auteur, cree_le) VALUES (?, ?, ?, ?, ?, ?, 'declare', ?, ?)")
    .run(id, boutiqueId, reglages().prix * nbMois, nbMois, tel.slice(0, 20), ref, String(auteur || "").slice(0, 80), new Date().toISOString());
  return { paiement: lirePaiement(id) };
}

/** Décision du propriétaire (MANUX digital) : la confirmation ajoute le mois payé. */
function traiter(id, valide, note = "") {
  const p = lirePaiement(id);
  if (!p) return { erreur: "Paiement introuvable" };
  if (p.statut !== "declare") return { paiement: p };
  base().prepare("UPDATE paiements_premium SET statut = ?, note = ?, traite_le = ? WHERE id = ?")
    .run(valide ? "valide" : "refuse", String(note || "").slice(0, 200) || null, new Date().toISOString(), p.id);
  if (valide) prolonger(p.boutique_id, p.mois || 1);
  return { paiement: lirePaiement(p.id) };
}

/** Paiement Wave automatique : paiement « en cours » + session Wave. Renvoie l'adresse qui ouvre Wave. */
async function ouvrirWave(boutiqueId, { auteur, succes, echec, mois = 1 }) {
  const wave = require("./wave");
  const nbMois = moisValide(mois);
  if (!nbMois) throw new Error("Choisissez de 1 à 12 mois");
  const id = nanoid(), prix = reglages().prix * nbMois;
  base().prepare("INSERT INTO paiements_premium (id, boutique_id, montant, mois, reference, statut, auteur, canal, cree_le) VALUES (?, ?, ?, ?, ?, 'en_cours', ?, 'wave_api', ?)")
    .run(id, boutiqueId, prix, nbMois, "WAVE-" + id, String(auteur || "").slice(0, 80), new Date().toISOString());
  try {
    const s = await wave.creerSession({ montant: prix, reference: "VP-" + id, succes, echec });
    base().prepare("UPDATE paiements_premium SET session_id = ? WHERE id = ?").run(s.id, id);
    return { url: s.url };
  } catch (e) {
    base().prepare("UPDATE paiements_premium SET statut = 'refuse', note = ? WHERE id = ?").run("Session Wave non ouverte", id);
    throw e;
  }
}

/** Webhook de Wave : paiement réussi → mois Premium ajouté tout de suite (une seule fois). */
function conclureWave(id, { reussi, montant, transaction }) {
  const p = lirePaiement(id);
  if (!p || p.statut !== "en_cours") return p || null;
  const ok = reussi && Number(montant) >= p.montant;
  base().prepare("UPDATE paiements_premium SET statut = ?, reference = COALESCE(?, reference), note = ?, traite_le = ? WHERE id = ?")
    .run(ok ? "valide" : "refuse", transaction || null, ok ? "Confirmé automatiquement par Wave" : "Paiement Wave non abouti", new Date().toISOString(), id);
  if (ok) prolonger(p.boutique_id, p.mois || 1);
  return lirePaiement(id);
}

/** Vue du propriétaire : espaces, échéances, paiements à vérifier. */
function vueProprietaire() {
  const boutiques = db.listerBoutiques();
  const noms = new Map();
  const espaces = boutiques.map((b) => {
    let nom = b.nom || b.slug, admin = null;
    try {
      db.dansEspace(b.id, () => {
        nom = db.prepare("SELECT valeur FROM parametres WHERE cle = 'nom'").get()?.valeur || nom;
        admin = db.prepare("SELECT nom, telephone FROM utilisateurs WHERE role = 'admin' ORDER BY cree_le LIMIT 1").get() || null;
      });
    } catch { /* espace illisible : on garde le nom court */ }
    noms.set(b.id, nom);
    return { id: b.id, slug: b.slug, nom, administrateur: admin?.nom || null, telephone: admin?.telephone || null, ...etat(b.id) };
  });
  const paiements = base().prepare("SELECT * FROM paiements_premium ORDER BY cree_le DESC LIMIT 200").all().map((p) => ({ ...p, boutique: noms.get(p.boutique_id) || p.boutique_id }));
  const mois = new Date().toISOString().slice(0, 7);
  const r = reglages();
  return {
    prix: r.prix, essai_jours: r.essai_jours, wave: Boolean(r.lien_wave),
    resume: {
      a_verifier: paiements.filter((p) => p.statut === "declare").length,
      encaisse_mois: paiements.filter((p) => p.statut === "valide" && String(p.traite_le || "").startsWith(mois)).reduce((s, p) => s + p.montant, 0),
      espaces: espaces.length, premium: espaces.filter((e) => e.statut === "actif").length,
      en_essai: espaces.filter((e) => e.statut === "essai").length, gratuits: espaces.filter((e) => e.statut === "gratuit").length,
    },
    espaces, paiements,
  };
}

/** Middleware : fonctions réservées à la formule Premium (essai compris). */
function premiumRequis(req, res, next) {
  const e = etat(db.espaceCourant().id);
  if (e.premium) return next();
  res.status(403).json({ erreur: "Cette fonction fait partie de la formule Premium.", formule_requise: "premium", premium: e });
}

module.exports = { ouvrirWave, conclureWave, reglages, ecrireReglages, lienPaiement, etat, actif, prolonger, declarer, traiter, paiementsDe, lirePaiement, vueProprietaire, premiumRequis };
