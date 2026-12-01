/**
 * Formule Premium de l'espace (administrateur).
 *   GET  /api/premium            état, prix, lien de paiement Wave, paiements de l'espace
 *   POST /api/premium/declarer   { telephone, reference } : paiement Wave à vérifier par le propriétaire
 */
const express = require("express");
const db = require("../db");
const premium = require("../lib/premium");
const wave = require("../lib/wave");

const router = express.Router();

router.get("/", (req, res) => {
  const r = premium.reglages();
  res.json({
    ...premium.etat(db.espaceCourant().id),
    prix: r.prix, essai_jours: r.essai_jours, lien_paiement: premium.lienPaiement(r.prix), contact_whatsapp: r.contact_whatsapp || null,
    numero_wave: r.numero_wave || null, wave_auto: wave.configure(),
    paiements: premium.paiementsDe(db.espaceCourant().id).map(({ id, montant, mois, reference, statut, note, cree_le, traite_le }) => ({ id, montant, mois, reference, statut, note, cree_le, traite_le })),
  });
});

// Paiement Wave automatique : ouvre l'application Wave de la personne ; le webhook de Wave active le mois
router.post("/wave", async (req, res) => {
  if (!wave.configure()) return res.status(400).json({ erreur: "Le paiement Wave automatique n'est pas encore disponible : payez au numéro Wave puis déclarez la référence." });
  const site = String(process.env.PUBLIC_URL || "").replace(/\/$/, "") || `${req.protocol}://${req.get("host")}`;
  try { res.json(await premium.ouvrirWave(db.espaceCourant().id, { auteur: req.user?.nom || req.user?.id, mois: req.body?.mois, succes: site + "/admin/#/agents", echec: site + "/admin/#/agents" })); }
  catch (e) { res.status(502).json({ erreur: e.message }); }
});

router.post("/declarer", (req, res) => {
  const r = premium.declarer(db.espaceCourant().id, { telephone: req.body?.telephone, reference: req.body?.reference, mois: req.body?.mois, auteur: req.user?.nom || req.user?.id });
  if (r.erreur) return res.status(400).json(r);
  res.status(201).json(r);
});

module.exports = router;
