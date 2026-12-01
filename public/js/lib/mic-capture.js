/* Capture microphone : la brique commune aux outils qui écoutent l'entrée
   audio de l'appareil — le testeur de microphone et le sonomètre.

   Ce qui vit ici est ce qu'un test peut épingler : les contraintes envoyées à
   `getUserMedia`, la relecture de `getSettings()` qui dit si le navigateur a
   vraiment obéi, l'assainissement d'une liste de périphériques, et la
   traduction d'un rejet en une phrase plutôt qu'un `DOMException`.

   Le point qui justifie un module à part est le troisième paragraphe : les
   trois traitements du navigateur — correction automatique de gain,
   suppression de bruit, annulation d'écho — sont conçus pour *modifier* le
   signal. Ils rendent une mesure de niveau absurde et un test de micro
   trompeur. On les coupe, puis on vérifie qu'ils sont coupés : demander ne
   suffit pas, une contrainte non satisfaite est silencieuse.

   Tout ce qui traverse cette frontière est traité comme hostile : un libellé
   de périphérique vient du système d'exploitation, un `deviceId` du
   navigateur, une préférence du `localStorage`. Rien n'est cru sur parole.

   `js/lib/mic-test.js` répète volontairement les trois petits assainisseurs
   qu'on trouve ici et dans `js/lib/camera.js` : il a été tranché que
   ces outils partagent une famille, pas un module, et qu'aucun ne doit perdre
   ses garde-fous si un autre disparaît. Ce fichier ajoute ce qui n'existait
   nulle part : les contraintes de mesure, et le verdict sur ce que le
   navigateur en a réellement fait. */

/* ---------------------------- Les traitements ---------------------------- */

/** Les trois traitements à couper, dans l'ordre où l'interface les nomme. */
export const PROCESSING = Object.freeze(['autoGainControl', 'noiseSuppression', 'echoCancellation']);

/**
 * Lit `track.getSettings()` et dit ce que le navigateur a réellement fait.
 *
 * - `forced` : les traitements encore actifs malgré la contrainte. Un outil de
 *   mesure doit refuser de mesurer tant qu'il y en a un.
 * - `unknown` : ceux dont le navigateur ne dit rien. Firefox n'expose pas
 *   toujours ces clés ; l'absence n'est pas une preuve d'extinction, elle se
 *   signale sans bloquer.
 * - `off` : ceux dont l'extinction est confirmée.
 */
export function checkProcessing(settings) {
  const s = (settings && typeof settings === 'object' && !Array.isArray(settings)) ? settings : {};
  const forced = [];
  const unknown = [];
  const off = [];
  for (const flag of PROCESSING) {
    const value = Object.prototype.hasOwnProperty.call(s, flag) ? s[flag] : undefined;
    if (value === true) forced.push(flag);
    else if (value === false) off.push(flag);
    else unknown.push(flag);
  }
  return { ok: forced.length === 0, forced, unknown, off };
}

/* ----------------------------- Périphériques ----------------------------- */

const MAX_DEVICES = 16;
const MAX_LABEL = 72;

/** Un `deviceId` est opaque, mais pas arbitraire : il finit dans un objet de
    contraintes. Tout ce qui n'a pas cette forme est écarté. */
const DEVICE_ID = /^[A-Za-z0-9+/=_-]{0,512}$/;

/* Contrôles et surcharges bidirectionnelles : un libellé est affiché comme du
   texte, il ne peut donc pas injecter de balise, mais un U+202E seul suffit à
   faire lire « micro interne » à l'envers dans un menu. */
const UNPRINTABLE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g;

/** Un libellé de périphérique rendu sûr et assez court pour un menu. */
export function sanitizeLabel(raw, fallback = '') {
  if (typeof raw !== 'string') return fallback;
  const clean = raw.replace(UNPRINTABLE, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_LABEL);
  return clean || fallback;
}

/** Vrai si cette chaîne peut servir de `deviceId` dans une contrainte. */
export const isDeviceId = (id) => typeof id === 'string' && id !== '' && DEVICE_ID.test(id);

/**
 * Les entrées audio parmi ce qu'a rendu `enumerateDevices()`, nettoyées.
 * `naming` fournit le nom de repli d'un périphérique anonyme : avant
 * l'autorisation, les navigateurs rendent des libellés vides, exprès.
 */
export function audioDevices(list, naming = (n) => `Microphone ${n}`) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const d of list) {
    if (out.length >= MAX_DEVICES) break;
    if (!d || typeof d !== 'object' || d.kind !== 'audioinput') continue;
    if (typeof d.deviceId !== 'string' || !DEVICE_ID.test(d.deviceId)) continue;
    out.push({ deviceId: d.deviceId, label: sanitizeLabel(d.label, naming(out.length + 1)) });
  }
  return out;
}

/* ------------------------------ Contraintes ------------------------------ */

/**
 * Les contraintes de mesure : les trois traitements coupés, une seule voie.
 *
 * `ideal` et non `exact`, à dessein. Un `exact` fait échouer `getUserMedia`
 * avec une `OverconstrainedError` qui ne dit rien à personne ; un `ideal`
 * ouvre le flux, et c'est `getSettings()` qui dit ensuite la vérité — ce qui
 * permet d'expliquer *quel* traitement le navigateur impose au lieu d'un refus
 * opaque.
 *
 * La vidéo n'est jamais demandée : ces outils écoutent, ils ne filment pas.
 */
export function buildAudioConstraints({ deviceId } = {}) {
  const audio = {
    autoGainControl: { ideal: false },
    noiseSuppression: { ideal: false },
    echoCancellation: { ideal: false },
    channelCount: { ideal: 1 },
  };
  if (isDeviceId(deviceId)) audio.deviceId = { exact: deviceId };
  return { audio, video: false };
}

/** Les contraintes rejouées par `applyConstraints()` sur une piste ouverte :
    les mêmes, sans le périphérique, qui ne se change pas en cours de route. */
export function measurementConstraints() {
  const { audio } = buildAudioConstraints();
  delete audio.deviceId;
  return audio;
}

/* -------------------------------- Erreurs -------------------------------- */

/**
 * Traduit un rejet de `getUserMedia` en une clé i18n. L'utilisateur lit une
 * phrase, jamais le nom d'une `DOMException`.
 */
export function errorKey(err) {
  const name = (err && typeof err === 'object' && typeof err.name === 'string') ? err.name : '';
  switch (name) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
    case 'SecurityError':
      return 'mic.errDenied';
    case 'NotFoundError':
    case 'DevicesNotFoundError':
      return 'mic.errNoDevice';
    case 'NotReadableError':
    case 'TrackStartError':
    case 'AbortError':
      return 'mic.errBusy';
    case 'OverconstrainedError':
    case 'ConstraintNotSatisfiedError':
      return 'mic.errConstraint';
    default:
      return 'mic.errUnknown';
  }
}

/* -------------------------------- Le flux -------------------------------- */

/** Vrai si la plateforme sait ouvrir un microphone. */
export const micSupported = () => !!(globalThis.navigator?.mediaDevices?.getUserMedia);

/**
 * Ouvre le microphone et rend le flux, la piste et ce que le navigateur a
 * réellement appliqué. Impur par nature — la partie qu'aucun test ne couvre —
 * mais il n'y a rien ici qu'une décision : demander, réappliquer, relire.
 *
 * @returns {Promise<{stream: MediaStream, track: MediaStreamTrack, settings: object, processing: object}>}
 */
export async function openMicrophone({ deviceId } = {}) {
  const stream = await navigator.mediaDevices.getUserMedia(buildAudioConstraints({ deviceId }));
  const track = stream.getAudioTracks?.()[0] || null;
  // Certains navigateurs ignorent les contraintes de la demande initiale et
  // n'obéissent qu'à un `applyConstraints()` ultérieur. L'échec n'est pas
  // fatal : c'est `getSettings()` qui tranche, juste après.
  if (track?.applyConstraints) {
    try { await track.applyConstraints(measurementConstraints()); } catch { /* getSettings tranchera */ }
  }
  const settings = track?.getSettings ? track.getSettings() : {};
  return { stream, track, settings, processing: checkProcessing(settings) };
}

/** Relâche toutes les pistes d'un flux. Quitter l'outil libère le micro, il ne
    se contente pas de le masquer. */
export function releaseStream(stream) {
  for (const track of stream?.getTracks?.() ?? []) {
    try { track.stop(); } catch { /* déjà relâchée */ }
  }
}
