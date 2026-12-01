/* Le décodeur de liens de protection : ce qu'il retrouve, ce qu'il refuse de
   deviner, et ce qu'il fait d'une entrée hostile.

   Aucun test ne sort sur le réseau : le module ne résout rien, il relit. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  unwrapLink, unwrapOnce, expandV3, decodeTarget, rawParams, cleanInput,
  isHttpUrl, GATEWAYS, MAX_INPUT, MAX_STEPS,
} from '../public/js/lib/link-unwrap.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';

const SAFELINK = 'https://eur03.safelinks.protection.outlook.com/'
  + '?url=https%3A%2F%2Fexemple.fr%2Ffacture%3Fid%3D42'
  + '&data=05%7C01%7Calice%40exemple.fr%7C6f2b'
  + '&sdata=Yk9%2BZg%3D%3D&reserved=0';

/* ------------------------------- Les passerelles ------------------------------ */

test('SafeLinks — l’adresse revient, les paramètres partent', () => {
  const r = unwrapLink(SAFELINK);
  assert.equal(r.ok, true);
  assert.equal(r.wrapped, true);
  assert.equal(r.final, 'https://exemple.fr/facture?id=42');
  assert.equal(r.steps.length, 1);
  assert.equal(r.steps[0].gateway, 'safelinks');
  assert.deepEqual(r.dropped.map((d) => d.name).sort(), ['data', 'reserved', 'sdata']);
  assert.equal(r.safe, true);
});

test('SafeLinks — l’identifiant du destinataire est signalé comme donnée personnelle', () => {
  const r = unwrapLink(SAFELINK);
  const personal = r.dropped.filter((d) => d.personal).map((d) => d.name).sort();
  assert.deepEqual(personal, ['data', 'sdata']);
  assert.equal(r.personalCount, 2);
  // La valeur reste lisible : c'est précisément ce qu'il faut montrer.
  assert.match(r.dropped.find((d) => d.name === 'data').value, /alice@exemple\.fr/);
  // `reserved` n'a rien de personnel : ne pas crier au loup partout.
  assert.equal(r.dropped.find((d) => d.name === 'reserved').personal, false);
});

test('Proofpoint v1 — le paramètre `u` est un simple encodage pourcent', () => {
  const r = unwrapLink('https://urldefense.proofpoint.com/v1/url'
    + '?u=https%3A%2F%2Fexemple.fr%2Fx&k=cle&r=empreinte-destinataire&m=msg&s=sig');
  assert.equal(r.ok, true);
  assert.equal(r.final, 'https://exemple.fr/x');
  assert.equal(r.steps[0].gateway, 'proofpoint-v1');
  assert.deepEqual(r.dropped.filter((d) => d.personal).map((d) => d.name).sort(), ['m', 'r']);
});

test('Proofpoint v2 — `-` vaut `%` et `_` vaut `/`', () => {
  const r = unwrapLink('https://urldefense.proofpoint.com/v2/url'
    + '?u=https-3A__exemple.fr_a-3Fb-3D1&d=DwMFaQ&c=xyz&r=hash&m=msg&s=sig&e=');
  assert.equal(r.ok, true);
  assert.equal(r.final, 'https://exemple.fr/a?b=1');
  assert.equal(r.steps[0].gateway, 'proofpoint-v2');
});

test('Proofpoint v3 — les caractères remplacés sont réinsérés', () => {
  // « ?= » encodé en base64 URL donne « Pz0 » : deux `*`, deux caractères.
  const r = unwrapLink('https://urldefense.com/v3/__https://exemple.fr/a*b*1__;Pz0!!Zm9v!YmFy$');
  assert.equal(r.ok, true);
  assert.equal(r.final, 'https://exemple.fr/a?b=1');
  assert.equal(r.steps[0].gateway, 'proofpoint-v3');
  const token = r.dropped.find((d) => d.name === 'token');
  assert.ok(token && token.personal, 'le jeton de fin identifie l’envoi : donnée personnelle');
});

test('Proofpoint v3 — la forme `**` reprend une suite entière', () => {
  assert.equal(expandV3('x**Dyz', '?a='), 'x?a=yz');   // « D » vaut 3 dans l’alphabet base64
  assert.equal(expandV3('sans étoile', 'abc'), 'sans étoile');
  assert.equal(expandV3('a*b', ''), null, 'plus d’étoiles que de remplacements');
  assert.equal(expandV3('a**Zb', 'x'), null, 'suite plus longue que les remplacements');
  assert.equal(expandV3('a**', 'x'), null, 'longueur de suite absente');
});

test('Barracuda — le paramètre `a` porte l’adresse', () => {
  const r = unwrapLink('https://linkprotect.cudasvc.com/url'
    + '?a=https%3a%2f%2fexemple.fr%2Fdoc&c=E,1,abcdef,&typo=1');
  assert.equal(r.ok, true);
  assert.equal(r.final, 'https://exemple.fr/doc');
  assert.equal(r.steps[0].gateway, 'barracuda');
  assert.equal(r.dropped.find((d) => d.name === 'c').personal, true);
});

test('Mimecast — le lien ne porte pas l’adresse, et on le dit', () => {
  const r = unwrapLink('https://protect-eu.mimecast.com/s/aB3dEf12?domain=exemple.fr');
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'opaque');
  assert.equal(r.hint, 'exemple.fr');
  assert.equal(r.wrapped, true);
  assert.equal(r.steps[0].gateway, 'mimecast');
  // Rien n'est inventé : l'adresse finale reste celle de la passerelle.
  assert.match(r.final, /mimecast\.com/);
});

test('redirection ordinaire — `q`, `u` ou `url`', () => {
  for (const [href, expected] of [
    ['https://www.google.com/url?q=https://exemple.fr/x&sa=D', 'https://exemple.fr/x'],
    ['https://l.facebook.com/l.php?u=https%3A%2F%2Fexemple.fr%2Fy&h=AT0', 'https://exemple.fr/y'],
    ['https://site.example/go?url=https%3A%2F%2Fexemple.fr%2Fz', 'https://exemple.fr/z'],
  ]) {
    const r = unwrapLink(href);
    assert.equal(r.final, expected, href);
    assert.equal(r.steps[0].gateway, 'redirect');
  }
});

test('une adresse ordinaire n’est pas un lien de protection', () => {
  const r = unwrapLink('https://exemple.fr/recherche?q=couteau+suisse');
  assert.equal(r.wrapped, false);
  assert.equal(r.ok, true);
  assert.equal(r.final, 'https://exemple.fr/recherche?q=couteau+suisse');
  assert.deepEqual(r.steps, []);
});

/* --------------------------------- La chaîne --------------------------------- */

test('déballage en chaîne — chaque étape est conservée', () => {
  const inner = 'https://exemple.fr/piece-jointe';
  const google = `https://www.google.com/url?q=${encodeURIComponent(inner)}`;
  const outer = 'https://nam02.safelinks.protection.outlook.com/'
    + `?url=${encodeURIComponent(google)}&data=05%7C01%7Calice%40exemple.fr&reserved=0`;
  const r = unwrapLink(outer);
  assert.equal(r.ok, true);
  assert.equal(r.steps.length, 2);
  assert.deepEqual(r.steps.map((s) => s.gateway), ['safelinks', 'redirect']);
  assert.equal(r.steps[0].from, outer);
  assert.equal(r.steps[0].to, google);
  assert.equal(r.steps[1].to, inner);
  assert.equal(r.final, inner);
});

test('la chaîne est bornée : au-delà, le déballage s’arrête et le dit', () => {
  let url = 'https://exemple.fr/fin';
  for (let i = 0; i < MAX_STEPS + 2; i++) url = `https://r${i}.example/?url=${encodeURIComponent(url)}`;
  const r = unwrapLink(url);
  assert.equal(r.steps.length, MAX_STEPS);
  assert.equal(r.reason, 'capped');
  assert.equal(r.ok, false);
});

/* ------------------------------ Entrées hostiles ------------------------------ */

test('une cible `javascript:` est refusée, jamais promue en adresse finale', () => {
  const r = unwrapLink('https://eur03.safelinks.protection.outlook.com/?url=javascript%3Aalert(1)');
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'badTarget');
  assert.equal(r.bad, 'javascript:alert(1)');
  assert.equal(r.steps[0].to, '');
  assert.match(r.final, /safelinks/);
});

test('un schéma dangereux collé directement est vu comme tel', () => {
  for (const bad of ['javascript:alert(1)', 'data:text/html,<script>x</script>', 'vbscript:msgbox']) {
    const r = unwrapLink(bad);
    assert.equal(r.safe, false, bad);
    assert.equal(r.wrapped, false, bad);
  }
  assert.equal(unwrapLink('javascript:alert(1)').scheme, 'javascript');
});

test('un lien tronqué refuse proprement au lieu de rendre n’importe quoi', () => {
  const coupe = unwrapLink('https://eur03.safelinks.protection.outlook.com/?url=https%3A%2F%2Fexemple.fr%2Ffacture%3');
  assert.equal(coupe.ok, false);
  assert.equal(coupe.reason, 'badTarget');

  const sansCible = unwrapLink('https://eur03.safelinks.protection.outlook.com/?data=05%7C01');
  assert.equal(sansCible.reason, 'noTarget');

  const v3Coupe = unwrapLink('https://urldefense.com/v3/__https://exemple.fr/a');
  assert.equal(v3Coupe.reason, 'truncated');
});

test('un v3 dont les remplacements ne collent pas est refusé', () => {
  assert.equal(unwrapLink('https://urldefense.com/v3/__https://exemple.fr/*a*b*c__;Pz0!!x$').reason, 'badEncoding');
  assert.equal(unwrapLink('https://urldefense.com/v3/__https://exemple.fr/*__;***!!x$').reason, 'badEncoding');
});

test('le double encodage est démêlé, mais pas indéfiniment', () => {
  const r = unwrapLink('https://site.example/go?url=https%253A%252F%252Fexemple.fr%252Fx');
  assert.equal(r.final, 'https://exemple.fr/x');
  assert.equal(decodeTarget('https%3A%2F%2Fexemple.fr%2F'), 'https://exemple.fr/');
  assert.equal(decodeTarget('%zz'), '%zz', 'une séquence invalide revient telle quelle');
});

test('les noms de paramètre ne polluent pas `Object.prototype`', () => {
  const r = unwrapLink('https://site.example/go'
    + '?__proto__=pollue&constructor=pollue&url=https%3A%2F%2Fexemple.fr%2Fok');
  assert.equal(r.final, 'https://exemple.fr/ok');
  assert.ok(r.dropped.some((d) => d.name === '__proto__'));
  assert.equal({}.pollue, undefined);
  assert.equal(Object.prototype.pollue, undefined);
});

test('une entrée énorme est coupée, et le traitement reste instantané', () => {
  const enorme = `https://site.example/go?url=https%3A%2F%2Fexemple.fr%2F&x=${'a'.repeat(500_000)}`;
  const debut = Date.now();
  const r = unwrapLink(enorme);
  assert.ok(Date.now() - debut < 1000, 'le décodeur ne fige pas l’onglet');
  assert.equal(r.truncated, true);
  assert.ok(r.input.length <= MAX_INPUT);
});

test('un nombre absurde de paramètres est borné', () => {
  const query = Array.from({ length: 500 }, (_, i) => `p${i}=v`).join('&');
  assert.equal(rawParams(`?${query}`).length, 64);
});

test('une chaîne d’étoiles ne fait pas exploser le v3', () => {
  const debut = Date.now();
  const r = unwrapLink(`https://urldefense.com/v3/__https://exemple.fr/${'*'.repeat(5000)}__;Pz0!!x$`);
  assert.equal(r.reason, 'badEncoding', 'cinq mille étoiles pour deux remplacements : refus');
  assert.ok(Date.now() - debut < 500);
});

/* ------------------------------- Le nettoyage -------------------------------- */

test('un lien collé depuis un courriel est remis d’aplomb', () => {
  assert.equal(cleanInput('<https://exemple.fr/x>'), 'https://exemple.fr/x');
  assert.equal(cleanInput('https://exemple.fr/x?a=1&amp;b=2'), 'https://exemple.fr/x?a=1&b=2');
  assert.equal(cleanInput('https://exemple.fr/tr=\r\nes-long'), 'https://exemple.fr/tres-long');
  assert.equal(cleanInput('https://exemple.fr/\n  coupe'), 'https://exemple.fr/coupe');
  assert.equal(cleanInput('Clique ici : https://exemple.fr/x pour la suite'), 'https://exemple.fr/x');
  assert.equal(unwrapLink('  <https://site.example/go?url=https%3A%2F%2Fexemple.fr%2Fx>  ').final,
    'https://exemple.fr/x');
});

test('une entrée vide ou qui n’est pas une adresse', () => {
  const vide = unwrapLink('   ');
  assert.equal(vide.empty, true);
  assert.equal(vide.wrapped, false);
  assert.equal(unwrapLink('pas une adresse du tout').reason, 'notUrl');
  assert.equal(unwrapLink(null).empty, true);
  assert.equal(unwrapLink(undefined).empty, true);
});

/* ------------------------------ Les primitives ------------------------------ */

test('isHttpUrl — seuls `http:` et `https:` passent', () => {
  assert.equal(isHttpUrl('https://exemple.fr'), true);
  assert.equal(isHttpUrl('http://exemple.fr'), true);
  assert.equal(isHttpUrl('ftp://exemple.fr'), false);
  assert.equal(isHttpUrl('javascript:alert(1)'), false);
  assert.equal(isHttpUrl('/relatif'), false);
  assert.equal(isHttpUrl(''), false);
});

test('rawParams — `+` n’est pas transformé en espace', () => {
  const p = rawParams('?u=https-3A__a.b_c+d&x=1');
  assert.equal(p[0].raw, 'https-3A__a.b_c+d');
  assert.equal(p[1].name, 'x');
  assert.deepEqual(rawParams(''), []);
  assert.deepEqual(rawParams('?'), []);
});

test('unwrapOnce — rien à déballer, rien d’inventé', () => {
  assert.equal(unwrapOnce(new URL('https://exemple.fr/page')), null);
  assert.equal(unwrapOnce(new URL('https://exemple.fr/?q=texte+simple')), null);
});

/* --------------------------------- Traduction -------------------------------- */

test('chaque passerelle et chaque refus a son libellé, dans les deux langues', () => {
  for (const g of GATEWAYS) {
    for (const cat of [EN, FR]) assert.ok(cat[`unwrap.gw.${g}`], `unwrap.gw.${g}`);
  }
  for (const reason of ['notUrl', 'noTarget', 'badTarget', 'badEncoding', 'truncated', 'opaque', 'loop', 'capped']) {
    for (const cat of [EN, FR]) assert.ok(cat[`unwrap.reason.${reason}`], `unwrap.reason.${reason}`);
  }
});
