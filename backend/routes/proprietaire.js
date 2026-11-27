/**
 * API du propriétaire de la plateforme, appelée par MANUX digital (jamais par un navigateur).
 * Protégée par la clé PROPRIETAIRE_CLE (en-tête X-Cle-Proprietaire) ; sans clé réglée sur le serveur, tout est refusé.
 *   GET  /api/proprietaire/premium                 espaces, échéances, paiements à vérifier
 *   POST /api/proprietaire/premium/paiements/:id   { valide, note } : « Argent reçu » ou « Non reçu »
 *   PUT  /api/proprietaire/premium/reglages        { lien_wave?, prix?, contact_whatsapp? }
 */
const crypto = require("crypto");
const express = require("express");
const premium = require("../lib/premium");

const router = express.Router();

router.use((req, res, next) => {
  const attendue = String(process.env.PROPRIETAIRE_CLE || "");
  const recue = String(req.get("x-cle-proprietaire") || "");
  const a = Buffer.from(attendue), b = Buffer.from(recue);
  if (attendue.length < 24 || a.length !== b.length || !crypto.timingSafeEqual(a, b)) return res.status(401).json({ erreur: "Accès refusé" });
  next();
});

router.get("/premium", (req, res) => res.json(premium.vueProprietaire()));

router.post("/premium/paiements/:id", (req, res) => {
  const r = premium.traiter(req.params.id, req.body?.valide === true, req.body?.note);
  if (r.erreur) return res.status(404).json(r);
  res.json(r);
});

router.put("/premium/reglages", (req, res) => {
  const r = premium.ecrireReglages(req.body || {});
  if (r.erreur) return res.status(400).json(r);
  res.json(r);
});

module.exports = router;
