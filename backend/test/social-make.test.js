/* Agent Réseaux sociaux : publication par le scénario Make.com de la boutique (lib/social.js).
   Lancer : npm test — base vide dans un dossier temporaire, faux serveur Make (fetch intercepté). */
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const DOSSIER = fs.mkdtempSync(path.join(os.tmpdir(), "vendreplus-social-make-"));
process.env.DB_PATH = path.join(DOSSIER, "test.db");
process.env.UPLOADS_DIR = path.join(DOSSIER, "uploads");
process.env.DONNEES_TEST = "0";
process.env.PUBLIC_URL = "https://boutique.test";

const db = require("../db");
const social = require("../lib/social");
const WEBHOOK = "https://hook.eu1.make.com/abcdefghijklmnopqrstu";
let boutique, envois = [], reponse = 200;
const vraiFetch = global.fetch;

before(() => {
  boutique = db.creerBoutique("Boutique Make");
  global.fetch = async (url, o) => {
    if (String(url).startsWith("https://hook.")) { envois.push({ url, corps: JSON.parse(o.body) }); return { ok: reponse < 400, status: reponse }; }
    throw new Error("réseau interdit dans le test : " + url);
  };
});
after(() => { global.fetch = vraiFetch; try { fs.rmSync(DOSSIER, { recursive: true, force: true }); } catch { /* Windows */ } });

const dans = (fn) => new Promise((ok, ko) => db.dansEspace(boutique.id, () => Promise.resolve().then(fn).then(ok, ko)));

test("adresse Make : refusée si ce n'est pas un webhook Make, jamais renvoyée en entier", () => dans(() => {
  assert.ok(social.ecrireReglages({ make_webhook: "https://exemple.com/x" }).erreur);
  const r = social.ecrireReglages({ make_webhook: WEBHOOK }).reglages;
  assert.equal(r.make_connecte, true);
  assert.equal(r.make_fin, "…" + WEBHOOK.slice(-6));
  assert.ok(!JSON.stringify(social.lireReglages()).includes(WEBHOOK));
}));

test("publicité du jour : envoyée à Make avec texte, lien et images, puis marquée publiée", () => dans(async () => {
  fs.mkdirSync(path.join(process.env.UPLOADS_DIR, "packs"), { recursive: true });
  db.prepare("INSERT INTO packs (id, nom, prix, stock, image, actif, supprime) VALUES ('p1', 'Robe wax', 15000, 4, '/uploads/packs/p1-abc.jpg', 1, 0)").run();
  envois = [];
  const pub = await social.preparer();
  assert.equal(envois.length, 1);
  const c = envois[0].corps;
  assert.equal(c.source, "VENDRE+");
  assert.equal(c.test, false);
  assert.equal(c.produit, "Robe wax");
  assert.equal(c.image_url, "https://boutique.test/uploads/packs/p1-abc.jpg");
  assert.equal(c.image_jpg_url, c.image_url); // déjà en JPEG : pas de conversion
  assert.match(c.lien, /^https:\/\/boutique\.test\/#\/boutique\//);
  assert.ok(c.texte.includes("Robe wax"));
  assert.equal(pub.statut, "publie");
  assert.match(pub.detail, /Make/);
}));

test("Make en panne : la publicité reste « prête à publier » avec la raison", () => dans(async () => {
  db.prepare("DELETE FROM agents_publications").run();
  reponse = 410;
  const pub = await social.preparer();
  reponse = 200;
  assert.equal(pub.statut, "pret");
  assert.match(pub.detail, /désactivé/);
}));

test("exemple pour Make : marqué test, refusé sans adresse", () => dans(async () => {
  envois = [];
  await social.essaiMake();
  assert.equal(envois.length, 1);
  assert.equal(envois[0].corps.test, true);
  social.ecrireReglages({ make_webhook: "" });
  assert.equal(social.lireReglages().make_connecte, false);
  await assert.rejects(social.essaiMake(), /Enregistrez/);
}));
