/**
 * Paiement Wave automatique (API Wave Business « Checkout »).
 *
 * Avec un compte Wave Business et sa clé d'API (WAVE_API_KEY) + le secret de signature du webhook
 * (WAVE_WEBHOOK_SECRET), l'application crée une session de paiement : la personne est envoyée vers
 * SA propre application Wave (sur téléphone) ou voit un QR code à scanner (sur ordinateur), confirme,
 * et Wave prévient le serveur (webhook « checkout.session.completed ») : le forfait s'active tout seul.
 *
 * Sans ces clés, rien ne change : numéro Wave + QR code du lien de paiement, puis déclaration de la
 * référence et confirmation par le propriétaire.
 */
const crypto = require("crypto");

const API = String(process.env.WAVE_API_URL || "https://api.wave.com/v1").replace(/\/$/, ""); // WAVE_API_URL : tests seulement
const cle = () => String(process.env.WAVE_API_KEY || "").trim();
const secret = () => String(process.env.WAVE_WEBHOOK_SECRET || "").trim();
const configure = () => Boolean(cle() && secret());

/** Crée une session de paiement. Renvoie { id, url } (url = ouverture de l'application Wave / page avec QR code). */
async function creerSession({ montant, reference, succes, echec }) {
  if (!configure()) throw new Error("Paiement Wave automatique non configuré");
  const r = await fetch(API + "/checkout/sessions", {
    method: "POST",
    headers: { Authorization: "Bearer " + cle(), "Content-Type": "application/json", "Idempotency-Key": String(reference) },
    body: JSON.stringify({ amount: String(Math.round(montant)), currency: "XOF", client_reference: String(reference), success_url: succes, error_url: echec }),
    signal: AbortSignal.timeout(20000),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.wave_launch_url) throw new Error("Wave n'a pas ouvert le paiement" + (j.message ? " : " + j.message : ""));
  return { id: j.id, url: j.wave_launch_url };
}

/** Vérifie la signature d'un webhook Wave (en-tête Wave-Signature « t=…,v1=… », HMAC-SHA256 de t + corps brut). */
function signatureValide(corpsBrut, entete, maintenant = Date.now()) {
  if (!secret() || !entete) return false;
  const parts = String(entete).split(",").map((x) => x.trim().split("="));
  const t = parts.find(([k]) => k === "t")?.[1];
  const signatures = parts.filter(([k]) => k === "v1").map(([, v]) => v);
  if (!t || !signatures.length) return false;
  if (Math.abs(maintenant / 1000 - Number(t)) > 300) return false; // 5 minutes au plus : pas de rejeu
  const attendu = crypto.createHmac("sha256", secret()).update(t + corpsBrut).digest("hex");
  return signatures.some((s) => s.length === attendu.length && crypto.timingSafeEqual(Buffer.from(s), Buffer.from(attendu)));
}

module.exports = { configure, creerSession, signatureValide };
