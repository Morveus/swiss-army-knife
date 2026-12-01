/* Générateur de codes TOTP.

   Le secret est traité comme un secret au sens plein : champ masqué, gardé en
   mémoire seulement, jamais écrit dans le stockage local ni dans l'URL, et
   effacé quand on quitte l'outil (`sak:unmount`). Seuls les réglages
   d'affichage — algorithme, longueur, période, décalage d'horloge — sont
   persistés au fil de la frappe, comme partout ailleurs.

   Tout le calcul est dans `lib/totp.js`, au-dessus du HMAC de WebCrypto. */

import { h, field, copy, segmented } from '../ui.js';
import { store } from '../store.js';
import { t } from '../i18n.js';
import { workbench } from '../workbench.js';
import {
  decodeBase32, totp, windowState, parseOtpauthUri, randomSecret,
  ALGOS, DIGITS, MIN_PERIOD, MAX_PERIOD,
} from '../lib/totp.js';

/* Le décalage sert à diagnostiquer un serveur désynchronisé : une journée de
   part et d'autre suffit largement, et borne la saisie. */
const MAX_OFFSET = 86400;

const clampInt = (value, min, max, fallback) => {
  const n = Number(value);
  return Number.isInteger(n) && n >= min && n <= max ? n : fallback;
};

/** « 123456 » → « 123 456 » : un code se lit et se recopie par groupes. */
const group = (code) => (code.length === 8
  ? `${code.slice(0, 4)} ${code.slice(4)}`
  : `${code.slice(0, 3)} ${code.slice(3)}`);

export default {
  id: 'totp',
  mount(root) {
    const { s } = store('tool.totp', { algo: 'SHA-1', digits: 6, period: 30, offset: 0 });
    // Une relecture méfiante : le stockage a pu être modifié à la main.
    s.algo = ALGOS.includes(s.algo) ? s.algo : 'SHA-1';
    s.digits = DIGITS.includes(Number(s.digits)) ? Number(s.digits) : 6;
    s.period = clampInt(s.period, MIN_PERIOD, MAX_PERIOD, 30);
    s.offset = clampInt(s.offset, -MAX_OFFSET, MAX_OFFSET, 0);

    /* Le secret ne sort jamais de ces deux variables. */
    let keyBytes = null;
    let lastCounter = null;

    const secret = h('input', {
      type: 'password', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false',
      placeholder: t('totp.secretPlaceholder'),
    });
    const reveal = h('button.btn.sm', {
      type: 'button', icon: 'eye', 'aria-pressed': 'false', title: t('totp.reveal'),
    });
    const sample = h('button.btn.sm', { type: 'button', icon: 'dice' }, t('totp.sample'));

    const algo = h('select', {}, ...ALGOS.map((a) => h('option', { value: a, text: a, selected: s.algo === a })));
    const period = h('input', { type: 'number', min: String(MIN_PERIOD), max: String(MAX_PERIOD), step: '1', value: String(s.period) });
    const offset = h('input', { type: 'number', min: String(-MAX_OFFSET), max: String(MAX_OFFSET), step: '1', value: String(s.offset) });

    const codeOut = h('div.totp-code', { text: '––– –––' });
    const fill = h('span.totp-fill');
    const bar = h('div.totp-bar', { role: 'presentation' }, fill);
    const left = h('span.stat-value', { text: '-' });
    const nextOut = h('span.stat-value.totp-next', { text: '-' });
    const label = h('p.note', { text: t('totp.noSource') });
    const err = h('p.note.totp-err');
    const copyBtn = h('button.btn.sm', { type: 'button', icon: 'copy', disabled: true }, t('ui.copy'));

    const digitsSeg = segmented(DIGITS.map((d) => ({ value: d, label: String(d) })), s.digits, (v) => {
      s.digits = v; lastCounter = null; tick();
    });

    /** Remet l'affichage à zéro : rien d'un secret précédent ne doit rester. */
    const blank = () => {
      codeOut.textContent = '––– –––';
      nextOut.textContent = '-';
      left.textContent = '-';
      fill.style.width = '0%';
      bar.dataset.low = 'false';
      copyBtn.disabled = true;
    };

    const showError = (message) => {
      err.textContent = message || '';
      if (message) blank();
    };

    /** Relit le champ : une URI otpauth y est acceptée et déballée. */
    const readSecret = () => {
      keyBytes = null;
      lastCounter = null;
      const raw = secret.value.trim();
      if (!raw) { label.textContent = t('totp.noSource'); showError(''); blank(); return; }

      try {
        if (/^otpauth:\/\//i.test(raw)) {
          const p = parseOtpauthUri(raw);
          s.algo = p.algo; algo.value = p.algo;
          s.digits = p.digits;
          for (const btn of digitsSeg.children) btn.setAttribute('aria-pressed', String(btn.textContent === String(p.digits)));
          s.period = p.period; period.value = String(p.period);
          secret.value = p.secret;                       // le champ ne garde que le secret, pas l'URI
          const who = [p.issuer, p.account].filter(Boolean).join(' · ');
          label.textContent = who ? t('totp.fromUriNamed', { who }) : t('totp.fromUri');
          // Un `otpauth://hotp/` compte les usages, il ne compte pas le temps :
          // le dire plutôt que d'afficher un code qui n'ouvrira rien.
          if (p.type === 'hotp') { showError(t('totp.hotpUnsupported')); return; }
        } else {
          label.textContent = t('totp.fromSecret');
        }
        keyBytes = decodeBase32(secret.value);
        showError('');
      } catch (e) {
        keyBytes = null;
        showError(e.message);
        return;
      }
      tick();
    };

    let token = 0;
    /** Recalcule le code courant et son suivant. */
    const compute = async (counter) => {
      const mine = ++token;
      const key = keyBytes;
      if (!key) return;
      try {
        const seconds = counter * s.period;
        const opts = { period: s.period, algo: s.algo, digits: s.digits };
        const now = await totp(key, seconds, opts);
        const next = await totp(key, seconds, { ...opts, skew: 1 });
        if (mine !== token || keyBytes !== key) return;      // l'outil a changé de secret entre-temps
        codeOut.textContent = group(now);
        nextOut.textContent = group(next);
        copyBtn.disabled = false;
        err.textContent = '';
      } catch (e) {
        if (mine === token) showError(e.message);
      }
    };

    const tick = () => {
      if (!keyBytes) return;
      const seconds = Date.now() / 1000 + s.offset;
      const w = windowState(seconds, s.period);
      left.textContent = t('totp.secondsLeft', { n: Math.ceil(w.remaining) });
      fill.style.width = `${Math.min(100, Math.max(0, (1 - w.progress) * 100)).toFixed(1)}%`;
      bar.dataset.low = String(w.remaining <= 5);
      if (w.counter !== lastCounter) { lastCounter = w.counter; compute(w.counter); }
    };

    secret.addEventListener('input', readSecret);
    reveal.addEventListener('click', () => {
      const shown = secret.type === 'text';
      secret.type = shown ? 'password' : 'text';
      reveal.setAttribute('aria-pressed', String(!shown));
    });
    sample.addEventListener('click', () => {
      secret.value = randomSecret(20);
      secret.type = 'text';
      reveal.setAttribute('aria-pressed', 'true');
      readSecret();
    });
    algo.addEventListener('change', () => { s.algo = algo.value; lastCounter = null; tick(); });
    period.addEventListener('input', () => {
      s.period = clampInt(period.value, MIN_PERIOD, MAX_PERIOD, s.period);
      lastCounter = null; tick();
    });
    offset.addEventListener('input', () => {
      s.offset = clampInt(offset.value, -MAX_OFFSET, MAX_OFFSET, s.offset);
      lastCounter = null; tick();
    });
    copyBtn.addEventListener('click', () => copy(codeOut.textContent.replace(/\s+/g, '')));

    const timer = setInterval(tick, 250);
    root.addEventListener('sak:unmount', () => {
      clearInterval(timer);
      // Le secret quitte la mémoire avec l'outil.
      if (keyBytes) keyBytes.fill(0);
      keyBytes = null;
      secret.value = '';
    });

    const wb = workbench({
      id: 'totp',
      sections: [
        { id: 'secret', label: t('totp.secret'), icon: 'key', body: [
          field(t('totp.secret'), secret, t('totp.secretHint')),
          h('div.row', {}, reveal, sample),
          label,
          err,
        ] },
        { id: 'options', label: t('wb.sec.options'), icon: 'settings', body: [
          field(t('totp.algo'), algo),
          field(t('totp.digits'), digitsSeg),
          field(t('totp.period'), period, t('totp.periodHint')),
          field(t('totp.offset'), offset, t('totp.offsetHint')),
        ] },
      ],
      actions: copyBtn,
      stage: h('div.totp-stage', {},
        h('div.wb-group-title', { text: t('totp.current') }),
        codeOut,
        bar,
        h('div.grid2', {},
          h('div.stat', {}, left, h('span.stat-label', { text: t('totp.remaining') })),
          h('div.stat', {}, nextOut, h('span.stat-label', { text: t('totp.next') })))),
      stageScroll: 'scroll',
    });
    root.append(wb.el);

    blank();
  },
};
