/* Charges utiles du générateur de QR code.

   Ce qui est vérifié ici n'est pas « le formulaire produit une chaîne », mais
   les deux choses qu'on ne voit pas à l'œil : l'échappement des caractères
   réservés — un `;` non échappé tronque un mot de passe Wi-Fi sans rien dire —
   et la tenue du parseur face à une entrée qui n'a pas été écrite par nous. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  TYPES, PAYLOADS, fieldsOf, secretKeys, defaults,
  buildPayload, parsePayload, detectType, isSafeUrl,
  escapeWifi, escapeMecard, escapeVcard, MAX_INPUT,
} from '../public/js/lib/qr-payload.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';
import { setLang } from '../public/js/i18n.js';

setLang('fr');

const build = (type, values) => buildPayload(type, values);
const codeOf = (fn) => { try { fn(); return null; } catch (e) { return e.code ?? 'sans-code'; } };

/* ------------------------------ Catalogue ------------------------------ */

test('catalogue — chaque type, chaque champ et chaque option est traduit', () => {
  for (const p of PAYLOADS) {
    for (const cat of [EN, FR]) {
      assert.ok(cat[`qr.type.${p.type}`], `qr.type.${p.type} manquant`);
      for (const f of p.fields) {
        assert.ok(cat[`qr.f.${f.key}`], `qr.f.${f.key} manquant`);
        for (const o of f.options ?? []) assert.ok(cat[`qr.opt.${o}`], `qr.opt.${o} manquant`);
      }
    }
  }
  assert.equal(new Set(TYPES).size, TYPES.length);
  assert.deepEqual(secretKeys('wifi'), ['password']);
  assert.deepEqual(secretKeys('otpauth'), ['secret']);
  assert.deepEqual(secretKeys('vcard'), []);          // un contact n'a rien de secret
});

test('defaults — un objet neuf à chaque appel, jamais partagé', () => {
  const a = defaults('wifi');
  a.ssid = 'touché';
  assert.equal(defaults('wifi').ssid, '');
  assert.equal(defaults('wifi').security, 'WPA');
  assert.equal(defaults('wifi').hidden, false);
});

/* ------------------------------- Wi-Fi ------------------------------- */

test('wifi — la charge nominale, et le `T:nopass` sans mot de passe', () => {
  assert.equal(build('wifi', { ssid: 'Maison', security: 'WPA', password: 'secret' }),
    'WIFI:T:WPA;S:Maison;P:secret;;');
  assert.equal(build('wifi', { ssid: 'Maison', security: 'WPA', password: 'secret', hidden: true }),
    'WIFI:T:WPA;S:Maison;P:secret;H:true;;');
  // Réseau ouvert : le mot de passe saisi puis la sécurité passée à « aucune »
  // ne doit pas fuir dans la charge.
  assert.equal(build('wifi', { ssid: 'Gare', security: 'nopass', password: 'resteIci' }),
    'WIFI:T:nopass;S:Gare;;');
});

test('wifi — les cinq caractères réservés sont échappés, dans les deux sens', () => {
  const ssid = 'Chez;Moi,"Café":\\fin';
  const password = 'a;b,c"d:e\\f';
  const payload = build('wifi', { ssid, security: 'WPA', password });
  // Une fois les couples échappés retirés, il ne doit rester que le squelette
  // de la syntaxe : aucun réservé venu des valeurs ne s'y est glissé. C'est
  // exactement ce qui empêche la troncature silencieuse chez le lecteur.
  const squelette = payload.replace(/\\[\s\S]/g, '');   // couples échappés retirés
  assert.deepEqual(squelette.split(';'), ['WIFI:T:WPA', 'S:ChezMoiCaféfin', 'P:abcdef', '', '']);
  const back = parsePayload(payload);
  assert.equal(back.type, 'wifi');
  assert.equal(back.values.ssid, ssid);
  assert.equal(back.values.password, password);
});

test('wifi — un SSID vide est refusé plutôt que produire une charge boiteuse', () => {
  assert.equal(codeOf(() => build('wifi', { ssid: '', password: 'x' })), 'ssidRequired');
  assert.equal(codeOf(() => build('wifi', { ssid: 'x', security: 'WPA3' })), 'badOption');
});

test('escape — les fonctions nues, pour ce qu’elles promettent', () => {
  assert.equal(escapeWifi('a;b'), 'a\\;b');
  assert.equal(escapeWifi('a"b'), 'a\\"b');
  assert.equal(escapeMecard('a"b'), 'a"b');            // le guillemet n'est pas réservé en MeCard
  assert.equal(escapeMecard('a:b'), 'a\\:b');
  assert.equal(escapeVcard('a,b;c'), 'a\\,b\\;c');
  assert.equal(escapeVcard('deux\r\nlignes'), 'deux\\nlignes');
});

/* ------------------------------ Contacts ------------------------------ */

test('vcard — structure 3.0, adresse à la bonne position, aller-retour', () => {
  const values = {
    firstName: 'Ada', lastName: 'Lovelace', org: 'Analytical, Engines', title: 'Ing.',
    phone: '+33123', email: 'ada@example.org', url: 'https://example.org',
    street: '1 rue A', city: 'Paris', zip: '75001', country: 'FR', note: 'deux\nlignes',
  };
  const out = build('vcard', values);
  assert.match(out, /^BEGIN:VCARD\r\nVERSION:3\.0\r\n/);
  assert.match(out, /\r\nN:Lovelace;Ada;;;\r\n/);
  assert.match(out, /\r\nFN:Ada Lovelace\r\n/);
  assert.match(out, /\r\nORG:Analytical\\, Engines\r\n/);   // la virgule est échappée
  assert.match(out, /\r\nADR;TYPE=HOME:;;1 rue A;Paris;;75001;FR\r\n/);
  assert.match(out, /\r\nNOTE:deux\\nlignes\r\n/);
  assert.ok(out.endsWith('END:VCARD'));
  assert.deepEqual(parsePayload(out).values, values);
});

test('mecard — aller-retour, y compris avec des réservés dans les valeurs', () => {
  const values = {
    lastName: 'Lovelace', firstName: 'Ada', org: 'AE', phone: '+33123',
    email: 'ada@example.org', url: 'https://example.org', address: '1 rue; A', note: 'a,b',
  };
  const out = build('mecard', values);
  assert.match(out, /^MECARD:N:Lovelace,Ada;/);
  assert.ok(out.endsWith(';;'));
  assert.deepEqual(parsePayload(out).values, values);
});

test('contacts — un contact sans nom ni organisation n’a pas de sens', () => {
  assert.equal(codeOf(() => build('vcard', {})), 'nameRequired');
  assert.equal(codeOf(() => build('mecard', {})), 'nameRequired');
  // L'organisation seule suffit, et devient le FN.
  assert.match(build('vcard', { org: 'Acme' }), /\r\nFN:Acme\r\n/);
});

/* --------------------------- Formes usuelles --------------------------- */

test('mailto, sms, tel — encodage et normalisation du numéro', () => {
  assert.equal(build('email', { to: 'a@b.c', subject: 'Salut & co', body: 'Deux\nlignes' }),
    'mailto:a@b.c?subject=Salut%20%26%20co&body=Deux%0Alignes');
  assert.equal(build('sms', { phone: '+33 6 12 34 56 78', message: 'yo' }), 'SMSTO:+33612345678:yo');
  assert.equal(build('tel', { phone: '+33 (0)6-12' }), 'tel:+330612');
  assert.equal(codeOf(() => build('tel', { phone: 'appelle-moi' })), 'badPhone');
  assert.equal(codeOf(() => build('email', { to: 'a b@c.d' })), 'badEmail');
  assert.equal(codeOf(() => build('email', { to: '' })), 'emailRequired');
});

test('geo — bornes des coordonnées, altitude facultative', () => {
  assert.equal(build('geo', { lat: '48.8566', lon: '2.3522' }), 'geo:48.8566,2.3522');
  assert.equal(build('geo', { lat: '48,8566', lon: '2.3522', alt: '35' }), 'geo:48.8566,2.3522,35');
  assert.equal(codeOf(() => build('geo', { lat: '91', lon: '0' })), 'badNumber');
  assert.equal(codeOf(() => build('geo', { lat: '0', lon: '181' })), 'badNumber');
  assert.equal(codeOf(() => build('geo', { lat: 'nord', lon: '0' })), 'badNumber');
});

test('event — VEVENT, dates iCalendar, aller-retour', () => {
  const out = build('event', { summary: 'Réunion; A', location: 'Paris', start: '2026-01-31T09:30', end: '2026-01-31T10:30' });
  assert.match(out, /^BEGIN:VEVENT\r\n/);
  assert.match(out, /\r\nDTSTART:20260131T093000\r\n/);
  assert.match(out, /\r\nSUMMARY:Réunion\\; A\r\n/);
  const back = parsePayload(out);
  assert.equal(back.values.start, '2026-01-31T09:30');
  assert.equal(back.values.summary, 'Réunion; A');
  assert.equal(codeOf(() => build('event', { summary: 'x', start: '31/01/2026' })), 'badDate');
  assert.equal(codeOf(() => build('event', { summary: 'x', start: '2026-13-01T09:00' })), 'badDate');
  assert.equal(codeOf(() => build('event', {})), 'summaryRequired');
});

test('otpauth — Base32 normalisé, paramètres par défaut omis', () => {
  assert.equal(build('otpauth', { issuer: 'Acme Inc', account: 'ada@acme.io', secret: 'jbsw y3dp ehpk 3pxp' }),
    'otpauth://totp/Acme%20Inc:ada%40acme.io?secret=JBSWY3DPEHPK3PXP&issuer=Acme%20Inc');
  assert.match(build('otpauth', { account: 'a', secret: 'JBSWY3DP', kind: 'hotp', counter: '5' }), /counter=5$/);
  assert.match(build('otpauth', { account: 'a', secret: 'JBSWY3DP', algorithm: 'SHA256', digits: '8', period: '60' }),
    /algorithm=SHA256&digits=8&period=60$/);
  assert.equal(codeOf(() => build('otpauth', { account: 'a', secret: 'pas du base32 !' })), 'badSecret');
  assert.equal(codeOf(() => build('otpauth', { account: 'a', secret: '' })), 'secretRequired');
  assert.equal(codeOf(() => build('otpauth', { account: '', secret: 'JBSWY3DP' })), 'accountRequired');
});

/* --------------------------- Liens et schémas --------------------------- */

test('url — le schéma est ajouté, et les schémas dangereux refusés', () => {
  assert.equal(build('url', { url: 'example.org/a' }), 'https://example.org/a');
  assert.equal(build('url', { url: 'http://example.org' }), 'http://example.org');
  for (const hostile of ['javascript:alert(1)', 'JavaScript:alert(1)', ' javascript:alert(1)',
                         'data:text/html,<script>x</script>', 'vbscript:msgbox']) {
    assert.equal(codeOf(() => build('url', { url: hostile })), 'badUrl', hostile);
    assert.equal(isSafeUrl(hostile), false, hostile);
  }
  // Un saut de ligne dans une URL recolle la suite ailleurs : refusé.
  assert.equal(isSafeUrl('https://example.org\njavascript:alert(1)'), false);
  assert.equal(isSafeUrl('https://example.org'), true);
  assert.equal(isSafeUrl('mailto:a@b.c'), true);
  assert.equal(isSafeUrl(''), false);
  assert.equal(isSafeUrl(null), false);
});

/* --------------------------- Entrée hostile --------------------------- */

test('parse — une entrée démesurée est refusée, pas avalée', () => {
  const enorme = 'A'.repeat(MAX_INPUT + 1);
  assert.equal(codeOf(() => parsePayload(enorme)), 'inputTooLong');
  // Juste en dessous, elle passe et reste du texte.
  assert.equal(parsePayload('A'.repeat(MAX_INPUT)).type, 'text');
  assert.equal(codeOf(() => build('text', { text: 'A'.repeat(5000) })), 'fieldTooLong');
});

test('parse — un champ à rallonge borne la moisson plutôt que de l’étendre', () => {
  const bourrage = `WIFI:T:WPA;S:x;${'P:y;'.repeat(200)};`;
  assert.equal(codeOf(() => parsePayload(bourrage)), 'tooManyFields');
  const requete = `mailto:a@b.c?${Array.from({ length: 200 }, (_, i) => `k${i}=1`).join('&')}`;
  assert.equal(codeOf(() => parsePayload(requete)), 'tooManyFields');
});

test('parse — aucune clé venue de l’entrée ne devient une propriété', () => {
  const avant = Object.prototype.toString;
  for (const hostile of [
    'MECARD:N:a;__proto__:pollué;;',
    'WIFI:T:WPA;S:x;constructor:pollué;;',
    'mailto:a@b.c?__proto__=pollué&constructor=pollué',
    'otpauth://totp/a?secret=JBSWY3DP&__proto__=pollué',
    'BEGIN:VCARD\r\n__proto__:pollué\r\nN:a;;;;\r\nEND:VCARD',
  ]) {
    const { type, values } = parsePayload(hostile);
    assert.ok(TYPES.includes(type));
    // Les clés rendues sont exactement celles du catalogue, ni plus ni moins.
    assert.deepEqual(Object.keys(values).sort(), fieldsOf(type).map((f) => f.key).sort(), hostile);
    assert.equal(({}).pollué, undefined, hostile);
    assert.equal([].pollué, undefined, hostile);
  }
  assert.equal(Object.prototype.toString, avant);
});

test('parse — le malformé retombe sur du texte, sans jamais lever', () => {
  for (const bancal of ['WIFI:', 'MECARD:', 'BEGIN:VCARD', 'otpauth://', 'geo:', 'mailto:',
                        'WIFI:T:;S:;P:;;', '%%%', 'tel:', 'BEGIN:VEVENT\r\nEND:VEVENT']) {
    const r = parsePayload(bancal);
    assert.ok(TYPES.includes(r.type), bancal);
    assert.equal(typeof r.values, 'object');
  }
  assert.equal(parsePayload('').type, 'text');
  assert.equal(parsePayload(undefined).values.text, '');
});

test('detectType — la famille se reconnaît sans parser', () => {
  assert.equal(detectType('wifi:T:WPA;S:x;;'), 'wifi');          // insensible à la casse
  assert.equal(detectType('BEGIN:VCARD'), 'vcard');
  assert.equal(detectType('MECARD:N:a;;'), 'mecard');
  assert.equal(detectType('BEGIN:VCALENDAR'), 'event');
  assert.equal(detectType('otpauth://totp/a'), 'otpauth');
  assert.equal(detectType('mailto:a@b.c'), 'email');
  assert.equal(detectType('sms:+331'), 'sms');
  assert.equal(detectType('SMSTO:+331:hop'), 'sms');
  assert.equal(detectType('tel:+331'), 'tel');
  assert.equal(detectType('geo:1,2'), 'geo');
  assert.equal(detectType('https://example.org'), 'url');
  assert.equal(detectType('bonjour'), 'text');
  assert.equal(detectType('javascript:alert(1)'), 'text');       // surtout pas « url »
});

test('parse — la forme `sms:` à requête est comprise comme la forme `SMSTO:`', () => {
  assert.deepEqual(parsePayload('sms:+33612345678?body=yo').values, { phone: '+33612345678', message: 'yo' });
  assert.deepEqual(parsePayload('SMSTO:+33612345678:yo').values, { phone: '+33612345678', message: 'yo' });
});

test('erreurs — traduites, mais le code reste stable', () => {
  setLang('fr');
  assert.throws(() => build('wifi', {}), /SSID/);
  setLang('en');
  assert.throws(() => build('wifi', {}), /SSID is required/);
  assert.equal(codeOf(() => build('wifi', {})), 'ssidRequired');
  assert.equal(codeOf(() => build('inexistant', {})), 'unknownType');
  setLang('fr');
});
