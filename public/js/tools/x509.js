/* Lecture d'un certificat X.509 ou d'une demande de signature.

   Toute la lecture vit dans `lib/x509.js` et `lib/asn1.js`, testés hors DOM.
   Ici, il n'y a que de l'affichage — et un affichage qui ne fait jamais
   confiance à ce qu'il montre : chaque champ passe par `createElement` et
   `textContent`, aucun n'entre dans un `innerHTML`, et les rares valeurs qui
   deviennent un lien sont filtrées par schéma avant de toucher un `href`.

   Ce qui est persisté : le texte collé et l'état des sections. Un certificat
   est une donnée publique — c'est même sa raison d'être. Une clé privée, elle,
   n'est jamais décodée : un bloc `PRIVATE KEY` est écarté par la
   bibliothèque, et l'outil se contente de le dire.

   L'outil décode, il ne valide pas. Aucune signature n'est vérifiée, aucune
   chaîne remontée jusqu'à un magasin de confiance, aucune CRL ni OCSP
   interrogée — il n'y a pas de réseau ici. Le vocabulaire de l'interface s'y
   tient : « dans sa période de validité », jamais « certificat valide ». */

import { h, field, output, copy, toast, download, debounce, bytes as fmtBytes } from '../ui.js';
import { store } from '../store.js';
import { t, tn, locale } from '../i18n.js';
import { workbench, wbPanes, wbPane } from '../workbench.js';
import {
  MAX_PEM, analyzeBlocks, dump, fingerprints, hasPrivateKeyBlock, parseDer, parsePem,
} from '../lib/x509.js';

/** Un fichier déposé : au-delà, ce n'est pas un certificat. */
const MAX_FILE = 1024 * 1024;
/** Les lignes de l'arbre ASN.1 réellement rendues. */
const MAX_DUMP_LINES = 800;

/** Les seuls schémas qui ont le droit de devenir un `href`. Un `javascript:`,
    un `data:text/html` ou un `vbscript:` glissé dans un point de distribution
    de CRL reste du texte, affiché tel quel. */
const SAFE_SCHEMES = ['http:', 'https:', 'ldap:', 'ldaps:'];

function safeUrl(value) {
  try {
    const url = new URL(value);
    return SAFE_SCHEMES.includes(url.protocol) ? url.href : null;
  } catch { return null; }
}

const STATE_TONE = { __proto__: null, valid: 'ok', expired: 'danger', future: 'warn' };

export default {
  id: 'x509',
  mount(root) {
    const { s } = store('tool.x509', { pem: '', showAsn1: false });
    // Un stockage modifié à la main pourrait contenir ce qu'on refuse d'y
    // écrire : on le relit avec la même méfiance qu'on y écrit.
    if (hasPrivateKeyBlock(s.pem)) s.pem = '';

    /** Un certificat est une donnée publique, et c'est même sa raison d'être :
        il est persisté au fil de la frappe, comme partout ailleurs dans
        l'application. Une clé privée ne l'est jamais. Le collage entier est
        alors écarté du stockage — pas seulement le bloc fautif : les autres
        blocs y resteraient collés au secret. */
    const remember = (text) => { s.pem = hasPrivateKeyBlock(text) ? '' : text; };
    let warnedPrivate = false;

    /* ------------------------------- Les entrées ------------------------------ */

    const input = h('textarea.tall', {
      spellcheck: 'false', value: s.pem, placeholder: t('x509.placeholder'),
      style: { fontFamily: 'var(--mono)', fontSize: '12.5px', minHeight: '190px' },
    });

    const fileInput = h('input', {
      type: 'file', multiple: true, accept: '.pem,.crt,.cer,.der,.csr,.p7b,application/x-x509-ca-cert',
      style: { display: 'none' },
      onchange: (e) => { takeFiles([...e.target.files]); e.target.value = ''; },
    });

    const drop = h('div', {
      role: 'button', tabindex: '0', 'aria-label': t('x509.dropTitle'),
      style: {
        display: 'grid', placeItems: 'center', gap: 'var(--sp-2)', padding: 'var(--sp-5)',
        textAlign: 'center', border: '2px dashed var(--border)', borderRadius: 'var(--r-lg)',
        background: 'var(--surface-2)', cursor: 'pointer',
      },
      onclick: () => fileInput.click(),
      onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); } },
    },
      h('span', { icon: 'shield', style: { color: 'var(--accent)' } }),
      h('strong', { text: t('x509.dropTitle') }),
      h('span', { text: t('x509.dropHint'), style: { fontSize: '13px', color: 'var(--fg-dim)' } }));

    for (const name of ['dragenter', 'dragover']) {
      drop.addEventListener(name, (e) => {
        e.preventDefault();
        drop.style.borderColor = 'var(--accent)';
      });
    }
    for (const name of ['dragleave', 'drop']) {
      drop.addEventListener(name, () => { drop.style.borderColor = 'var(--border)'; });
    }
    drop.addEventListener('drop', (e) => {
      e.preventDefault();
      takeFiles([...(e.dataTransfer ? e.dataTransfer.files : [])]);
    });

    /* Un fichier déposé peut être du PEM (du texte) ou du DER (des octets).
       On ne devine pas à l'extension : on regarde le premier octet. Un DER
       commence par 0x30, un PEM par du texte. */
    async function takeFiles(files) {
      if (!files.length) return;
      const blocks = [];
      let pemText = '';
      for (const file of files.slice(0, 16)) {
        if (file.size > MAX_FILE) {
          toast(t('x509.fileTooLarge', { name: file.name, max: fmtBytes(MAX_FILE) }), 'err');
          continue;
        }
        const buffer = new Uint8Array(await file.arrayBuffer());
        if (buffer[0] === 0x30) {
          blocks.push({ label: '', bytes: buffer });
        } else {
          pemText += `${new TextDecoder('utf-8').decode(buffer)}\n`;
        }
      }
      if (pemText.trim()) {
        const merged = `${input.value.trim() ? `${input.value.trim()}\n` : ''}${pemText.trim()}`;
        if (merged.length > MAX_PEM) { toast(t('x509.pasteTooLarge'), 'err'); return; }
        input.value = merged;
        remember(merged);
        if (hasPrivateKeyBlock(merged) && !warnedPrivate) {
          warnedPrivate = true;
          toast(t('x509.privateKeyNotStored'), 'err');
        }
      }
      pendingDer = blocks;
      render();
    }

    /** Les fichiers DER déposés ne sont pas du texte : ils ne peuvent pas
        rejoindre la zone de saisie, donc ils vivent à côté d'elle — et ils ne
        sont pas persistés. */
    let pendingDer = [];

    /* -------------------------------- Le rendu -------------------------------- */

    const status = h('div.row', { style: { flexWrap: 'wrap', gap: 'var(--sp-2)' } });
    const results = h('div.stack');
    const report = output(t('x509.reportEmpty'));

    const chip = (text, kind = '') => h('span.chip', { class: kind, text });

    const line = (label, value, mono = false) => h('div.row', {
      style: { gap: 'var(--sp-3)', alignItems: 'baseline', flexWrap: 'wrap' },
    },
      h('span', {
        text: label,
        style: { color: 'var(--fg-dim)', fontSize: '12.5px', minWidth: '150px', flex: '0 0 auto' },
      }),
      h('span', {
        text: value,
        class: mono ? 'mono' : '',
        style: { wordBreak: 'break-word', flex: '1 1 260px', fontSize: mono ? '12.5px' : '' },
      }));

    /** Une valeur qui *peut* être une adresse. Elle ne devient un lien que si
        son schéma est dans la liste blanche ; sinon elle reste du texte. */
    const maybeLink = (value) => {
      const href = safeUrl(value);
      if (!href) return h('span', { text: value, style: { wordBreak: 'break-all' } });
      return h('a', {
        href, target: '_blank', rel: 'noreferrer noopener nofollow',
        text: value, style: { wordBreak: 'break-all' },
      });
    };

    const nameList = (names) => h('div.stack.tight', {},
      ...names.map((n) => h('div.row', { style: { gap: 'var(--sp-2)', alignItems: 'baseline' } },
        chip(t(`x509.gn.${n.kind}`)),
        n.kind === 'uri' ? maybeLink(n.value) : h('span.mono', { text: n.value, style: { fontSize: '12.5px', wordBreak: 'break-all' } }))));

    const section = (title, ...body) => h('div.stack.tight', {
      style: { borderTop: '1px solid var(--border)', paddingTop: 'var(--sp-3)' },
    }, h('strong', { text: title, style: { fontSize: '13px' } }), ...body.filter(Boolean));

    const fmtDate = (date) => new Intl.DateTimeFormat(locale(), {
      dateStyle: 'long', timeStyle: 'short', timeZone: 'UTC',
    }).format(date);

    /** Le rendu d'une extension. Chaque forme décodée a sa présentation ; une
        extension inconnue ou illisible montre ses octets, sans prétendre. */
    function extBody(ext) {
      const d = ext.decoded;
      if (!d || d.kind === 'raw') {
        return h('div.stack.tight', {},
          ext.error ? chip(t('x509.extUnreadable'), 'warn') : null,
          h('span.mono', {
            text: ext.raw.length > 512 ? `${ext.raw.slice(0, 512)}…` : ext.raw,
            style: { fontSize: '11.5px', color: 'var(--fg-dim)', wordBreak: 'break-all' },
          }));
      }
      switch (d.kind) {
        case 'generalNames':
          return d.names.length ? nameList(d.names) : h('span', { text: t('x509.none') });
        case 'keyUsage':
          return h('div.row', { style: { flexWrap: 'wrap', gap: 'var(--sp-2)' } },
            ...(d.usages.length
              ? d.usages.map((u) => chip(t(`x509.ku.${u}`), 'accent'))
              : [h('span', { text: t('x509.none') })]));
        case 'extKeyUsage':
          return h('div.row', { style: { flexWrap: 'wrap', gap: 'var(--sp-2)' } },
            ...d.usages.map((u) => chip(u.name ? t(`x509.eku.${u.name}`) : u.oid, 'accent')));
        case 'basicConstraints':
          return h('div.row', { style: { flexWrap: 'wrap', gap: 'var(--sp-2)' } },
            chip(d.ca ? t('x509.isCa') : t('x509.notCa'), d.ca ? 'warn' : ''),
            d.pathLen !== null ? chip(t('x509.pathLen', { n: d.pathLen })) : null);
        case 'keyId':
          return h('span.mono', { text: d.id, style: { fontSize: '12.5px', wordBreak: 'break-all' } });
        case 'authorityKeyId':
          return h('div.stack.tight', {},
            d.id ? line(t('x509.keyId'), d.id, true) : null,
            d.serial ? line(t('x509.serial'), d.serial, true) : null,
            d.names.length ? nameList(d.names) : null);
        case 'crlDistribution':
          return d.points.length ? nameList(d.points) : h('span', { text: t('x509.none') });
        case 'aia':
          return h('div.stack.tight', {}, ...d.entries.map((e) => h('div.row', {
            style: { gap: 'var(--sp-2)', alignItems: 'baseline' },
          }, chip(e.methodName ? t(`x509.aia.${e.methodName}`) : e.method),
            e.location.kind === 'uri' ? maybeLink(e.location.value)
              : h('span.mono', { text: e.location.value, style: { fontSize: '12.5px' } }))));
        case 'policies':
          return h('div.row', { style: { flexWrap: 'wrap', gap: 'var(--sp-2)' } },
            ...d.policies.map((p) => chip(p)));
        default:
          return h('span', { text: t('x509.none') });
      }
    }

    function keyLine(key) {
      const parts = [key.algorithm];
      if (key.curve) parts.push(key.curve);
      if (key.bits) parts.push(t('x509.bits', { n: key.bits }));
      return parts.join(' · ');
    }

    /** Une carte par élément lu. */
    function itemCard(item, index, total) {
      const head = h('div.row', { style: { flexWrap: 'wrap', gap: 'var(--sp-2)', alignItems: 'baseline' } });

      if (item.type === 'error') {
        head.append(chip(t('x509.unreadable'), 'danger'), h('strong', { text: item.label || t('x509.block', { n: index + 1 }) }));
        return h('section.card', {}, h('div.card-body.stack', {}, head,
          h('span', { text: t(`x509.err.${item.code}`), style: { color: 'var(--danger)' } })));
      }
      if (item.type === 'skipped') {
        head.append(chip(t('x509.skipped'), 'warn'), h('strong', { text: item.label }));
        return h('section.card', {}, h('div.card-body.stack', {}, head,
          h('span', { text: t('x509.privateKeyIgnored'), style: { color: 'var(--fg-dim)' } })));
      }

      const isCert = item.type === 'certificate';
      head.append(...[
        chip(isCert ? t('x509.kindCert') : t('x509.kindCsr'), 'accent'),
        h('strong', {
          text: item.subject.parts.length ? item.subject.parts.find((p) => p.oid === '2.5.4.3')?.value || item.subject.text : t('x509.emptySubject'),
          style: { fontSize: '15px' },
        }),
        total > 1 ? chip(t('x509.position', { n: index + 1, total })) : null,
        isCert ? chip(t(`x509.state.${item.state}`), STATE_TONE[item.state] || '') : null,
        isCert && item.selfIssued ? chip(t('x509.selfIssued')) : null,
      ].filter(Boolean));

      const body = h('div.card-body.stack', {}, head);

      body.append(section(t('x509.identity'),
        line(t('x509.subject'), item.subject.text || t('x509.emptySubject'), true),
        isCert ? line(t('x509.issuer'), item.issuer.text || t('x509.emptySubject'), true) : null,
        isCert ? line(t('x509.serial'), item.serial.hex, true) : null,
        line(t('x509.version'), String(item.version)),
      ));

      if (isCert) {
        const days = item.daysLeft;
        body.append(section(t('x509.validity'),
          line(t('x509.notBefore'), fmtDate(item.validity.notBefore)),
          line(t('x509.notAfter'), fmtDate(item.validity.notAfter)),
          h('div.row', { style: { gap: 'var(--sp-2)', flexWrap: 'wrap' } },
            chip(t(`x509.state.${item.state}`), STATE_TONE[item.state] || ''),
            chip(days >= 0 ? tn('x509.daysLeft', days) : tn('x509.daysAgo', -days))),
          h('p', {
            text: t('x509.periodOnly'),
            style: { margin: '0', fontSize: '12px', color: 'var(--fg-dim)' },
          }),
        ));
      }

      body.append(section(t('x509.key'),
        line(t('x509.keyAlgo'), keyLine(item.publicKey)),
        item.publicKey.exponent ? line(t('x509.exponent'), item.publicKey.exponent, true) : null,
        line(t('x509.sigAlgo'), item.signature.name
          ? `${item.signature.name} (${item.signature.oid})`
          : item.signature.oid, true),
        item.signature.algoMismatch ? chip(t('x509.algoMismatch'), 'warn') : null,
      ));

      if (item.extensions.length) {
        body.append(section(t('x509.extensions'),
          ...item.extensions.map((ext) => h('div.stack.tight', {
            style: { paddingLeft: 'var(--sp-3)', borderLeft: '2px solid var(--border)' },
          },
            h('div.row', { style: { gap: 'var(--sp-2)', alignItems: 'baseline', flexWrap: 'wrap' } },
              h('span', {
                text: ext.name ? t(`x509.ext.${ext.name}`) : ext.oid,
                style: { fontWeight: '600', fontSize: '12.5px' },
              }),
              ext.critical ? chip(t('x509.critical'), 'warn') : null,
              h('span.mono', { text: ext.oid, style: { fontSize: '11px', color: 'var(--fg-dim)' } })),
            extBody(ext)))));
      }

      // Les empreintes arrivent après coup : `subtle.digest` est asynchrone.
      const fpBox = h('div.stack.tight');
      body.append(section(t('x509.fingerprints'), fpBox));
      fingerprints(item.bytes).then((fp) => {
        fpBox.replaceChildren(line('SHA-1', fp.sha1, true), line('SHA-256', fp.sha256, true));
      }).catch(() => {
        fpBox.replaceChildren(h('span', { text: t('x509.noWebCrypto'), style: { color: 'var(--warn)' } }));
      });

      if (s.showAsn1) {
        let text;
        try { text = dump(parseDer(item.bytes), { maxLines: MAX_DUMP_LINES }); }
        catch { text = t('x509.asn1Failed'); }
        body.append(section(t('x509.asn1'), h('div.out.mono', {
          text, style: { fontSize: '11.5px', maxHeight: '320px', overflow: 'auto', whiteSpace: 'pre' },
        })));
      }

      return h('section.card', {}, body);
    }

    /* --------------------------- Le rapport en texte -------------------------- */

    function toReport(items, chain) {
      const out = [];
      items.forEach((item, i) => {
        if (item.type === 'error') { out.push(`#${i + 1} ${t('x509.unreadable')} · ${t(`x509.err.${item.code}`)}`); return; }
        if (item.type === 'skipped') { out.push(`#${i + 1} ${t('x509.skipped')} · ${item.label}`); return; }
        out.push(`#${i + 1} ${item.type === 'certificate' ? t('x509.kindCert') : t('x509.kindCsr')}`);
        out.push(`  ${t('x509.subject')}: ${item.subject.text}`);
        if (item.type === 'certificate') {
          out.push(`  ${t('x509.issuer')}: ${item.issuer.text}`);
          out.push(`  ${t('x509.serial')}: ${item.serial.hex}`);
          out.push(`  ${t('x509.notBefore')}: ${item.validity.notBefore.toISOString()}`);
          out.push(`  ${t('x509.notAfter')}: ${item.validity.notAfter.toISOString()}`);
          out.push(`  ${t('x509.periodState')}: ${t(`x509.state.${item.state}`)}`);
        }
        out.push(`  ${t('x509.keyAlgo')}: ${keyLine(item.publicKey)}`);
        out.push(`  ${t('x509.sigAlgo')}: ${item.signature.name || item.signature.oid}`);
        for (const ext of item.extensions) {
          const d = ext.decoded;
          let value = '';
          if (d && d.kind === 'generalNames') value = d.names.map((n) => `${n.kind}:${n.value}`).join(', ');
          else if (d && d.kind === 'keyUsage') value = d.usages.join(', ');
          else if (d && d.kind === 'extKeyUsage') value = d.usages.map((u) => u.name || u.oid).join(', ');
          else if (d && d.kind === 'basicConstraints') value = d.ca ? `CA:TRUE${d.pathLen !== null ? `, pathlen:${d.pathLen}` : ''}` : 'CA:FALSE';
          else if (d && d.kind === 'keyId') value = d.id;
          else if (d && d.kind === 'authorityKeyId') value = d.id || '';
          else if (d && d.kind === 'crlDistribution') value = d.points.map((p) => p.value).join(', ');
          else if (d && d.kind === 'aia') value = d.entries.map((e) => `${e.methodName || e.method}:${e.location.value}`).join(', ');
          else if (d && d.kind === 'policies') value = d.policies.join(', ');
          out.push(`  ${ext.name ? t(`x509.ext.${ext.name}`) : ext.oid}${ext.critical ? ' *' : ''}: ${value}`);
        }
      });
      if (chain.count > 1) {
        out.push('');
        out.push(`${t('x509.chain')}: ${chain.ordered ? t('x509.chainOrdered') : t('x509.chainUnordered')}`);
      }
      return out.join('\n');
    }

    /* -------------------------------- Le pilote ------------------------------- */

    let last = null;

    function render() {
      status.replaceChildren();
      results.replaceChildren();
      report.set('');
      last = null;

      const text = input.value.trim();
      if (!text && !pendingDer.length) return;

      let analysis;
      try {
        const blocks = [];
        if (text) {
          if (text.length > MAX_PEM) { const e = new Error('pemTooLarge'); e.code = 'pemTooLarge'; throw e; }
          blocks.push(...parsePem(text));
        }
        blocks.push(...pendingDer);
        analysis = analyzeBlocks(blocks);
      } catch (e) {
        const code = e && e.code ? e.code : 'badInput';
        status.replaceChildren(chip(t(`x509.err.${code}`), 'danger'));
        return;
      }

      const { items, chain } = analysis;
      last = analysis;

      const certs = items.filter((x) => x.type === 'certificate').length;
      const csrs = items.filter((x) => x.type === 'csr').length;
      const bad = items.filter((x) => x.type === 'error').length;
      status.append(...[
        certs ? chip(tn('x509.certCount', certs), 'accent') : null,
        csrs ? chip(tn('x509.csrCount', csrs), 'accent') : null,
        bad ? chip(tn('x509.errCount', bad), 'danger') : null,
        chain.count > 1
          ? chip(chain.ordered ? t('x509.chainOrdered') : t('x509.chainUnordered'), chain.ordered ? 'ok' : 'warn')
          : null,
        chain.count > 1 && chain.endsWithSelfIssued ? chip(t('x509.endsSelfIssued')) : null,
      ].filter(Boolean));

      results.append(...items.map((item, i) => itemCard(item, i, items.length)));
      report.set(toReport(items, chain));
    }

    const schedule = debounce(render, 220);
    input.addEventListener('input', () => {
      remember(input.value);
      if (hasPrivateKeyBlock(input.value) && !warnedPrivate) {
        warnedPrivate = true;
        toast(t('x509.privateKeyNotStored'), 'err');
      }
      schedule();
    });

    const clearAll = () => {
      input.value = '';
      remember('');
      pendingDer = [];
      warnedPrivate = false;
      render();
    };

    const toggleAsn1 = h('label.switch', {},
      h('input', {
        type: 'checkbox', checked: !!s.showAsn1,
        onchange: (e) => { s.showAsn1 = e.target.checked; render(); },
      }),
      h('span.track', {}, h('span.thumb')),
      h('span', { text: t('x509.showAsn1') }));

    // Dans un volet de l'établi, la zone de saisie prend la hauteur du volet.
    input.style.minHeight = '0';
    const wb = workbench({
      id: 'x509',
      sections: [
        { id: 'input', label: t('wb.sec.input'), icon: 'file', body: [drop, fileInput, toggleAsn1] },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: [
          h('p.wb-note', { text: t('x509.intro') }),
          h('p.wb-note', { text: t('x509.note') }),
        ] },
      ],
      actions: [
        h('button.btn', { type: 'button', icon: 'copy', onclick: () => copy(report.textContent) }, t('ui.copy')),
        h('button.btn', {
          type: 'button',
          icon: 'download',
          onclick: () => (report.textContent
            ? download('certificats.txt', report.textContent, 'text/plain')
            : toast(t('x509.nothingToExport'), 'err')),
        }, t('x509.download')),
        h('button.btn.ghost', { type: 'button', icon: 'trash', onclick: clearAll }, t('x509.clear')),
      ],
      bar: status,
      stage: wbPanes(
        wbPane(t('x509.input'), input),
        wbPane(t('wb.sec.output'), h('div.wb-scroll.stack', {}, results, field(t('x509.report'), report)))),
    });
    root.append(wb.el);

    render();
  },
};
