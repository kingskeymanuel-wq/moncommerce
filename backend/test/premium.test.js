/* Formule Premium de VENDRE+ (lib/premium.js, routes/premium.js, routes/proprietaire.js).
   Lancer : node --test test/ — base vide dans un dossier temporaire. */
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const express = require("express");

const DOSSIER = fs.mkdtempSync(path.join(os.tmpdir(), "vendreplus-premium-"));
process.env.DB_PATH = path.join(DOSSIER, "test.db");
process.env.DONNEES_TEST = "0";
process.env.PROPRIETAIRE_CLE = "cle-de-test-proprietaire-0123456789";

const db = require("../db");
const premium = require("../lib/premium");
let serveur, base, boutique;
const JOUR = 864e5;

before(async () => {
  boutique = db.creerBoutique("Boutique Premium");
  const app = express();
  app.use(express.json());
  app.use("/api/proprietaire", require("../routes/proprietaire"));
  app.use((req, _res, next) => { req.user = { id: "admin-1", role: "admin", nom: "Admin" }; db.dansEspace(boutique.id, next); });
  app.use("/api/premium", require("../routes/premium"));
  app.use("/api/agents", premium.premiumRequis, (req, res) => res.json({ ok: true }));
  await new Promise((ok) => { serveur = app.listen(0, ok); });
  base = `http://127.0.0.1:${serveur.address().port}/api`;
});
after(() => { serveur?.close(); try { fs.rmSync(DOSSIER, { recursive: true, force: true }); } catch { /* Windows */ } });

const appel = async (methode, chemin, corps, entetes = {}) => {
  const r = await fetch(base + chemin, { method: methode, headers: { "Content-Type": "application/json", ...entetes }, body: corps ? JSON.stringify(corps) : undefined });
  return { status: r.status, data: await r.json().catch(() => null) };
};
const CLE = { "X-Cle-Proprietaire": process.env.PROPRIETAIRE_CLE };
const finirEssai = () => db.plateforme.prepare("UPDATE premium SET essai_fin = ? WHERE boutique_id = ?").run(new Date(Date.now() - JOUR).toISOString(), boutique.id);

test("nouvel espace : un mois d'essai Premium, agents ouverts", async () => {
  const e = (await appel("GET", "/premium")).data;
  assert.equal(e.statut, "essai");
  assert.equal(e.premium, true);
  assert.equal(e.prix, 10000);
  assert.ok(e.jours_restants >= 29 && e.jours_restants <= 30);
  assert.equal((await appel("GET", "/agents")).status, 200);
});

test("après l'essai : gratuit, agents fermés (403 avec la formule requise)", async () => {
  finirEssai();
  const e = (await appel("GET", "/premium")).data;
  assert.equal(e.statut, "gratuit");
  const r = await appel("GET", "/agents");
  assert.equal(r.status, 403);
  assert.equal(r.data.formule_requise, "premium");
});

test("le propriétaire règle son lien Wave : le lien de paiement porte le montant", async () => {
  assert.equal((await appel("PUT", "/proprietaire/premium/reglages", { lien_wave: "https://exemple.com/x" }, CLE)).status, 400);
  assert.equal((await appel("PUT", "/proprietaire/premium/reglages", { lien_wave: "https://pay.wave.com/m/M_ci_TEST123/c/ci/" }, CLE)).status, 200);
  const e = (await appel("GET", "/premium")).data;
  assert.equal(new URL(e.lien_paiement).searchParams.get("amount"), "10000");
});

test("déclaration : contrôlée, rien n'est activé avant la confirmation", async () => {
  assert.equal((await appel("POST", "/premium/declarer", { telephone: "07", reference: "ABCDEF12" })).status, 400);
  assert.equal((await appel("POST", "/premium/declarer", { telephone: "0707070707", reference: "x" })).status, 400);
  assert.equal((await appel("POST", "/premium/declarer", { telephone: "0707070707", reference: "T_MOIS13XYZ", mois: 13 })).status, 400); // 1 à 12 mois
  const r = await appel("POST", "/premium/declarer", { telephone: "0707070707", reference: "t_abc123xyz" });
  assert.equal(r.status, 201);
  assert.equal(r.data.paiement.reference, "T_ABC123XYZ");
  assert.equal((await appel("POST", "/premium/declarer", { telephone: "0707070707", reference: "T_ABC123XYZ" })).status, 400); // même référence
  assert.equal((await appel("GET", "/premium")).data.statut, "gratuit");
  assert.equal((await appel("GET", "/agents")).status, 403);
});

test("clé du propriétaire exigée", async () => {
  assert.equal((await appel("GET", "/proprietaire/premium")).status, 401);
  assert.equal((await appel("GET", "/proprietaire/premium", null, { "X-Cle-Proprietaire": "mauvaise" })).status, 401);
});

test("« Argent reçu » : un mois Premium à partir d'aujourd'hui, agents rouverts", async () => {
  const v = (await appel("GET", "/proprietaire/premium", null, CLE)).data;
  assert.equal(v.resume.a_verifier, 1);
  assert.ok(["Boutique Premium", "boutique-premium"].includes(v.espaces[0].nom)); // nom de la boutique, ou son adresse courte
  const p = v.paiements[0];
  const r = await appel("POST", "/proprietaire/premium/paiements/" + p.id, { valide: true }, CLE);
  assert.equal(r.data.paiement.statut, "valide");
  const e = (await appel("GET", "/premium")).data;
  assert.equal(e.statut, "actif");
  assert.ok(e.jours_restants >= 29 && e.jours_restants <= 30);
  assert.equal((await appel("GET", "/agents")).status, 200);
  // Confirmer deux fois ne rajoute rien
  await appel("POST", "/proprietaire/premium/paiements/" + p.id, { valide: true }, CLE);
  assert.ok((await appel("GET", "/premium")).data.jours_restants <= 30);
  assert.equal((await appel("GET", "/proprietaire/premium", null, CLE)).data.resume.encaisse_mois, 10000);
});

test("renouvellement : s'ajoute à la suite de l'échéance ; « Non reçu » n'ajoute rien", async () => {
  await appel("POST", "/premium/declarer", { telephone: "0707070707", reference: "T_SECOND0001" });
  await appel("POST", "/premium/declarer", { telephone: "0707070707", reference: "T_FAUX000002" });
  const v = (await appel("GET", "/proprietaire/premium", null, CLE)).data.paiements.filter((p) => p.statut === "declare");
  const vrai = v.find((p) => p.reference === "T_SECOND0001"), faux = v.find((p) => p.reference === "T_FAUX000002");
  await appel("POST", "/proprietaire/premium/paiements/" + faux.id, { valide: false, note: "Introuvable sur Wave" }, CLE);
  assert.ok((await appel("GET", "/premium")).data.jours_restants <= 30);
  await appel("POST", "/proprietaire/premium/paiements/" + vrai.id, { valide: true }, CLE);
  const e = (await appel("GET", "/premium")).data;
  assert.ok(e.jours_restants >= 59 && e.jours_restants <= 60);
  assert.equal(e.paiements.find((p) => p.reference === "T_FAUX000002").statut, "refuse");
});

test("payé pendant l'essai : le mois démarre à la fin de l'essai", () => {
  const b2 = db.creerBoutique("Boutique Essai");
  premium.etat(b2.id); // crée l'essai
  const essaiFin = new Date(db.plateforme.prepare("SELECT essai_fin FROM premium WHERE boutique_id = ?").get(b2.id).essai_fin).getTime();
  const e = premium.prolonger(b2.id, 1);
  assert.equal(e.statut, "essai");
  assert.equal(e.paye_pendant_essai, true);
  assert.ok(Math.abs(new Date(e.echeance).getTime() - (essaiFin + 30 * JOUR)) < 5000);
});

test("Wave automatique : session ouverte, signature vérifiée, mois ajouté une seule fois", async () => {
  const crypto = require("crypto");
  process.env.WAVE_API_KEY = "wave_sn_prod_essai"; process.env.WAVE_WEBHOOK_SECRET = "secret-webhook-essai";
  const wave = require("../lib/wave");
  const vrai = global.fetch;
  let corps = null;
  global.fetch = async (url, o) => {
    if (String(url).startsWith("https://api.wave.com/")) { corps = JSON.parse(o.body); return { ok: true, json: async () => ({ id: "cos-1", wave_launch_url: "https://pay.wave.com/c/cos-1" }) }; }
    return vrai(url, o);
  };
  try {
    const b3 = db.creerBoutique("Boutique Wave");
    const r = await premium.ouvrirWave(b3.id, { auteur: "Admin", succes: "https://x/ok", echec: "https://x/ko" });
    assert.equal(r.url, "https://pay.wave.com/c/cos-1");
    assert.equal(corps.amount, "10000");
    assert.equal(corps.currency, "XOF");
    const id = corps.client_reference.slice(3);
    // Signature : HMAC-SHA256 de t + corps brut
    const brut = JSON.stringify({ type: "checkout.session.completed", data: { client_reference: corps.client_reference, payment_status: "succeeded", amount: "10000" } });
    const t = Math.floor(Date.now() / 1000);
    const sig = crypto.createHmac("sha256", "secret-webhook-essai").update(t + brut).digest("hex");
    assert.equal(wave.signatureValide(brut, `t=${t},v1=${sig}`), true);
    assert.equal(wave.signatureValide(brut + " ", `t=${t},v1=${sig}`), false, "corps modifié");
    assert.equal(wave.signatureValide(brut, `t=${t - 1000},v1=${sig}`), false, "trop ancien");
    const avant = premium.etat(b3.id).echeance;
    premium.conclureWave(id, { reussi: true, montant: "10000" });
    const apres = premium.etat(b3.id);
    assert.ok(apres.echeance && apres.echeance !== avant, "mois ajouté");
    premium.conclureWave(id, { reussi: true, montant: "10000" }); // rejeu : rien de plus
    assert.equal(premium.etat(b3.id).echeance, apres.echeance);
    // Montant insuffisant : refusé
    await premium.ouvrirWave(b3.id, { auteur: "Admin", succes: "x", echec: "x" });
    const p2 = premium.conclureWave(corps.client_reference.slice(3), { reussi: true, montant: "100" });
    assert.equal(p2.statut, "refuse");
  } finally { global.fetch = vrai; delete process.env.WAVE_API_KEY; delete process.env.WAVE_WEBHOOK_SECRET; }
});
