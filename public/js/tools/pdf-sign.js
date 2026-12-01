/* Lecture des signatures d'un PDF.

   Toute la lecture vit dans `lib/pdf-sign.js` (le PDF), `lib/cms.js` (la
   signature PKCS#7) et `lib/x509.js` (les certificats, partagé avec l'outil de
   certificats). Ici, il n'y a que de l'affichage.

   Un affichage qui ne fait jamais confiance à ce qu'il montre : chaque champ
   passe par `createElement` et `textContent`, aucun n'entre dans un
   `innerHTML`, et la seule valeur susceptible de devenir un lien — l'adresse
   de contact déclarée — est filtrée par schéma avant de toucher un `href`.

   Le document n'est jamais rendu. Aucune page n'est dessinée, aucun flux n'est
   déplié, aucune pièce jointe n'est ouverte et le JavaScript qu'un PDF peut
   embarquer n'est jamais exécuté : le fichier déposé reste une suite d'octets
   qu'on lit. Ce qu'il contient d'actif est signalé, jamais suivi.

   Et l'outil ne valide rien. Sans magasin de confiance, il n'établit aucune
   validité juridique : il lit ce que le fichier déclare. La seule chose qu'il
   vérifie vraiment est l'empreinte des octets couverts, qui dit que la zone
   signée est bien celle sur laquelle l'empreinte signée a été calculée — pas
   qui a signé. Le vocabulaire de l'interface s'y tient. */

import { h, field, output, copy, toast, download, bytes as fmtBytes } from '../ui.js';
import { store } from '../store.js';
import { t, tn, locale, raw } from '../i18n.js';
import { workbench } from '../workbench.js';
import { MAX_PDF, analyzeSignedPdf, checkCoveredDigest } from '../lib/pdf-sign.js';
import { fingerprints } from '../lib/x509.js';

/** Les seuls schémas qui ont le droit de devenir un `href`. Un `javascript:`,
    un `data:text/html` ou un `vbscript:` glissé dans un `/ContactInfo` reste
    du texte, affiché tel quel. */
const SAFE_SCHEMES = ['http:', 'https:', 'mailto:'];

function safeUrl(value) {
  try {
    const url = new URL(value);
    return SAFE_SCHEMES.includes(url.protocol) ? url.href : null;
  } catch { return null; }
}

/** Une adresse de courriel nue devient un `mailto:` — mais seulement si elle
    a bien la forme d'une adresse, sans espace ni deux-points. */
function contactHref(value) {
  const direct = safeUrl(value);
  if (direct) return direct;
  return /^[^\s:@]+@[^\s:@]+\.[^\s:@]+$/.test(value) ? `mailto:${value}` : null;
}

/** Un code d'erreur peut venir du lecteur PDF, du lecteur CMS ou du lecteur
    DER : trois vocabulaires, dont le dernier grandit sans passer par ici. Un
    code sans message reste donc affichable, plutôt que d'exposer sa clé. */
const errText = (code, params) => (raw(`pdfsign.err.${code}`) === undefined
  ? t('pdfsign.err.unknown', { code })
  : t(`pdfsign.err.${code}`, params));

export default {
  id: 'pdf-sign',
  mount(root) {
    const { s } = store('tool.pdf-sign', { showChain: true, showAttributes: false });

    /* ------------------------------- Les entrées ------------------------------ */

    const fileInput = h('input', {
      type: 'file', accept: '.pdf,application/pdf', style: { display: 'none' },
      onchange: (e) => { take(e.target.files[0]); e.target.value = ''; },
    });

    const drop = h('div', {
      role: 'button', tabindex: '0', 'aria-label': t('pdfsign.dropTitle'),
      style: {
        display: 'grid', placeItems: 'center', gap: 'var(--sp-2)', padding: 'var(--sp-5)',
        textAlign: 'center', border: '2px dashed var(--border)', borderRadius: 'var(--r-lg)',
        background: 'var(--surface-2)', cursor: 'pointer',
      },
      onclick: () => fileInput.click(),
      onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); } },
    },
      h('span', { icon: 'shield-check', style: { color: 'var(--accent)' } }),
      h('strong', { text: t('pdfsign.dropTitle') }),
      h('span', { text: t('pdfsign.dropHint'), style: { fontSize: '13px', color: 'var(--fg-dim)' } }));

    for (const name of ['dragenter', 'dragover']) {
      drop.addEventListener(name, (e) => { e.preventDefault(); drop.style.borderColor = 'var(--accent)'; });
    }
    for (const name of ['dragleave', 'drop']) {
      drop.addEventListener(name, () => { drop.style.borderColor = 'var(--border)'; });
    }
    drop.addEventListener('drop', (e) => {
      e.preventDefault();
      const files = e.dataTransfer ? [...e.dataTransfer.files] : [];
      if (files.length) take(files[0]);
    });

    /* -------------------------------- Le rendu -------------------------------- */

    const status = h('div.row', { style: { flexWrap: 'wrap', gap: 'var(--sp-2)' } });
    const results = h('div.stack');
    const report = output(t('pdfsign.reportEmpty'));

    const chip = (text, kind = '') => h('span.chip', { class: kind, text });

    const line = (label, value, mono = false) => h('div.row', {
      style: { gap: 'var(--sp-3)', alignItems: 'baseline', flexWrap: 'wrap' },
    },
      h('span', {
        text: label,
        style: { color: 'var(--fg-dim)', fontSize: '12.5px', minWidth: '170px', flex: '0 0 auto' },
      }),
      h('span', {
        text: value,
        class: mono ? 'mono' : '',
        style: { wordBreak: 'break-word', flex: '1 1 240px', fontSize: mono ? '12.5px' : '' },
      }));

    const section = (title, ...body) => h('div.stack.tight', {
      style: { borderTop: '1px solid var(--border)', paddingTop: 'var(--sp-3)' },
    }, h('strong', { text: title, style: { fontSize: '13px' } }), ...body.filter(Boolean));

    const fmtDate = (date) => new Intl.DateTimeFormat(locale(), {
      dateStyle: 'long', timeStyle: 'short', timeZone: 'UTC',
    }).format(date);

    /* ----------------------------- Le certificat ------------------------------ */

    function certCard(cert, role) {
      const box = h('div.stack.tight', {
        style: { paddingLeft: 'var(--sp-3)', borderLeft: '2px solid var(--border)' },
      },
        h('div.row', { style: { gap: 'var(--sp-2)', alignItems: 'baseline', flexWrap: 'wrap' } },
          chip(t(`pdfsign.role.${role}`), role === 'signer' ? 'accent' : ''),
          h('strong', { text: cert.subject.text, style: { fontSize: '13px', wordBreak: 'break-word' } })),
        line(t('pdfsign.issuer'), cert.issuer.text || t('pdfsign.none'), true),
        line(t('pdfsign.serial'), cert.serial.hex, true),
        line(t('pdfsign.notBefore'), fmtDate(cert.validity.notBefore)),
        line(t('pdfsign.notAfter'), fmtDate(cert.validity.notAfter)),
        line(t('pdfsign.keyAlgo'), [cert.publicKey.algorithm, cert.publicKey.curve, cert.publicKey.bits
          ? t('pdfsign.bits', { n: cert.publicKey.bits })
          : null].filter(Boolean).join(' · ')),
        line(t('pdfsign.certSigAlgo'), cert.signature.name || cert.signature.oid, !cert.signature.name));

      const fpBox = h('div.stack.tight');
      box.append(fpBox);
      // Les empreintes arrivent après coup : `subtle.digest` est asynchrone.
      fingerprints(cert.bytes).then((fp) => {
        fpBox.replaceChildren(line('SHA-1', fp.sha1, true), line('SHA-256', fp.sha256, true));
      }).catch(() => {
        fpBox.replaceChildren(h('span', { text: t('pdfsign.noWebCrypto'), style: { color: 'var(--warn)' } }));
      });
      return box;
    }

    /* ------------------------------ La signature ------------------------------ */

    function coverageBody(doc, sig) {
      const cov = sig.coverage;
      const rows = [];
      if (!cov.valid) {
        rows.push(chip(t('pdfsign.coverage.unreadable'), 'danger'));
        for (const problem of cov.problems) {
          rows.push(h('p', {
            text: t(`pdfsign.problem.${problem}`, { n: 0 }),
            style: { margin: '0', color: 'var(--danger)', fontSize: '12.5px' },
          }));
        }
      } else {
        rows.push(h('div.row', { style: { flexWrap: 'wrap', gap: 'var(--sp-2)' } },
          chip(cov.whole ? t('pdfsign.coverage.whole') : t('pdfsign.coverage.partial'), cov.whole ? 'ok' : 'warn'),
          chip(t('pdfsign.coverage.bytes', { covered: fmtBytes(cov.covered), total: fmtBytes(doc.fileLength) }))));
        rows.push(line(t('pdfsign.coverage.range'),
          sig.byteRange ? sig.byteRange.join(' ') : t('pdfsign.none'), true));
        for (const problem of cov.problems) {
          rows.push(h('p', {
            text: t(`pdfsign.problem.${problem}`, { n: cov.tail || 0 }),
            style: { margin: '0', color: 'var(--warn)', fontSize: '12.5px' },
          }));
        }
      }
      for (const problem of sig.problems) {
        rows.push(h('p', {
          text: t(`pdfsign.problem.${problem}`),
          style: { margin: '0', color: 'var(--danger)', fontSize: '12.5px' },
        }));
      }
      return h('div.stack.tight', {}, ...rows);
    }

    function signatureCard(doc, sig, total) {
      const head = h('div.row', { style: { flexWrap: 'wrap', gap: 'var(--sp-2)', alignItems: 'baseline' } },
        chip(sig.docMdp ? t('pdfsign.kindCertifying') : t('pdfsign.kindApproval'), 'accent'),
        h('strong', {
          text: sig.name || sig.fieldName || t('pdfsign.unnamedSigner'),
          style: { fontSize: '15px' },
        }),
        total > 1 ? chip(t('pdfsign.position', { n: sig.index + 1, total })) : null,
        sig.coverage.valid && sig.coverage.whole ? null : chip(t('pdfsign.coverage.partialShort'), 'warn'));

      const body = h('div.card-body.stack', {}, head);

      body.append(section(t('pdfsign.declared'),
        line(t('pdfsign.fieldName'), sig.fieldName || t('pdfsign.unknownField')),
        line(t('pdfsign.signerName'), sig.name || t('pdfsign.none')),
        line(t('pdfsign.declaredDate'), sig.declaredDate
          ? `${fmtDate(sig.declaredDate.date)} (${sig.declaredDateRaw})`
          : sig.declaredDateRaw || t('pdfsign.none')),
        line(t('pdfsign.reason'), sig.reason || t('pdfsign.none')),
        line(t('pdfsign.location'), sig.location || t('pdfsign.none')),
        contactRow(sig.contactInfo),
        line(t('pdfsign.handler'), [sig.filter, sig.subFilter].filter(Boolean).join(' · ') || t('pdfsign.none'), true),
        sig.docMdp
          ? line(t('pdfsign.docMdp'), sig.docMdp.level
            ? t(`pdfsign.mdp.${sig.docMdp.level}`)
            : t('pdfsign.mdp.unknown'))
          : null,
        h('p', {
          text: t('pdfsign.declaredNote'),
          style: { margin: '0', fontSize: '12px', color: 'var(--fg-dim)' },
        })));

      body.append(section(t('pdfsign.coverageTitle'), coverageBody(doc, sig)));

      // L'empreinte des octets couverts : la seule vérification honnête ici.
      const digestBox = h('div.stack.tight', {}, h('span', {
        text: t('pdfsign.digestPending'), style: { color: 'var(--fg-dim)', fontSize: '12.5px' },
      }));
      body.append(section(t('pdfsign.digestTitle'), digestBox,
        h('p', {
          text: t('pdfsign.digestNote'),
          style: { margin: '0', fontSize: '12px', color: 'var(--fg-dim)' },
        })));
      checkCoveredDigest(doc.bytes, sig).then((check) => {
        if (!check) {
          digestBox.replaceChildren(h('span', {
            text: t('pdfsign.digestUnavailable'), style: { color: 'var(--fg-dim)', fontSize: '12.5px' },
          }));
          return;
        }
        digestBox.replaceChildren(
          h('div.row', { style: { flexWrap: 'wrap', gap: 'var(--sp-2)' } },
            chip(check.matches ? t('pdfsign.digestMatch') : t('pdfsign.digestMismatch'),
              check.matches ? 'ok' : 'danger'),
            chip(check.algorithm)),
          line(t('pdfsign.digestDeclared'), check.declared, true),
          line(t('pdfsign.digestComputed'), check.computed, true));
      }).catch(() => {
        digestBox.replaceChildren(h('span', {
          text: t('pdfsign.digestFailed'), style: { color: 'var(--warn)', fontSize: '12.5px' },
        }));
      });

      if (sig.cmsError) {
        body.append(section(t('pdfsign.cmsTitle'), h('span', {
          text: errText(sig.cmsError), style: { color: 'var(--danger)' },
        })));
        return h('section.card', {}, body);
      }

      const cms = sig.cms;
      const signer = cms.signer;
      body.append(section(t('pdfsign.cmsTitle'),
        line(t('pdfsign.digestAlgo'), signer ? (signer.digestAlgorithm.name || signer.digestAlgorithm.oid) : t('pdfsign.none'), true),
        line(t('pdfsign.sigAlgo'), signer ? (signer.signatureAlgorithm.name || signer.signatureAlgorithm.oid) : t('pdfsign.none'), true),
        line(t('pdfsign.signingTime'), signer && signer.signingTime
          ? fmtDate(signer.signingTime)
          : t('pdfsign.noSigningTime')),
        signer && signer.timestamp && signer.timestamp.genTime
          ? line(t('pdfsign.timestamp'), fmtDate(signer.timestamp.genTime))
          : null,
        signer && signer.timestampError
          ? chip(t('pdfsign.timestampUnreadable'), 'warn')
          : null,
        signer && !signer.hasSignedAttrs ? chip(t('pdfsign.noSignedAttrs'), 'warn') : null,
        cms.certificateErrors.length
          ? chip(tn('pdfsign.certErrors', cms.certificateErrors.length), 'warn')
          : null,
      ));

      if (s.showAttributes && signer) {
        const attrs = [...signer.attributes, ...signer.unsignedAttributes];
        body.append(section(t('pdfsign.attributes'),
          attrs.length
            ? h('div.row', { style: { flexWrap: 'wrap', gap: 'var(--sp-2)' } },
              ...attrs.map((a) => chip(a.name ? t(`pdfsign.attr.${a.name}`) : a.oid)))
            : h('span', { text: t('pdfsign.none') })));
      }

      if (s.showChain) {
        const chain = cms.chain;
        const extra = cms.certificates.filter((c) => !chain.items.includes(c));
        body.append(section(t('pdfsign.chainTitle'),
          h('div.row', { style: { flexWrap: 'wrap', gap: 'var(--sp-2)' } },
            chip(tn('pdfsign.certCount', cms.certificates.length)),
            chain.complete ? chip(t('pdfsign.chainSelfIssued')) : null,
            chain.incomplete ? chip(t('pdfsign.chainIncomplete'), 'warn') : null),
          ...chain.items.map((c, i) => certCard(c, i === 0 ? 'signer' : 'issuer')),
          ...extra.map((c) => certCard(c, 'other')),
          h('p', {
            text: t('pdfsign.chainNote'),
            style: { margin: '0', fontSize: '12px', color: 'var(--fg-dim)' },
          })));
      } else if (cms.certificate) {
        body.append(section(t('pdfsign.signerCert'), certCard(cms.certificate, 'signer')));
      }

      return h('section.card', {}, body);
    }

    function contactRow(value) {
      if (!value) return line(t('pdfsign.contact'), t('pdfsign.none'));
      const href = contactHref(value);
      if (!href) return line(t('pdfsign.contact'), value);
      return h('div.row', { style: { gap: 'var(--sp-3)', alignItems: 'baseline', flexWrap: 'wrap' } },
        h('span', {
          text: t('pdfsign.contact'),
          style: { color: 'var(--fg-dim)', fontSize: '12.5px', minWidth: '170px', flex: '0 0 auto' },
        }),
        h('a', {
          href, target: '_blank', rel: 'noreferrer noopener nofollow',
          text: value, style: { wordBreak: 'break-all', flex: '1 1 240px' },
        }));
    }

    /* --------------------------- Le rapport en texte -------------------------- */

    function toReport(doc) {
      const out = [];
      out.push(`${t('pdfsign.file')}: ${current ? current.name : ''}`);
      out.push(`${t('pdfsign.pdfVersion')}: ${doc.header}`);
      out.push(`${t('pdfsign.size')}: ${doc.fileLength}`);
      out.push(`${t('pdfsign.revisions')}: ${doc.revisions}`);
      if (doc.activeContent.length) {
        out.push(`${t('pdfsign.activeContent')}: ${doc.activeContent.map((k) => t(`pdfsign.active.${k}`)).join(', ')}`);
      }
      doc.signatures.forEach((sig) => {
        out.push('');
        out.push(`#${sig.index + 1} ${sig.docMdp ? t('pdfsign.kindCertifying') : t('pdfsign.kindApproval')}`);
        out.push(`  ${t('pdfsign.fieldName')}: ${sig.fieldName || ''}`);
        out.push(`  ${t('pdfsign.signerName')}: ${sig.name || ''}`);
        out.push(`  ${t('pdfsign.declaredDate')}: ${sig.declaredDate ? sig.declaredDate.date.toISOString() : (sig.declaredDateRaw || '')}`);
        out.push(`  ${t('pdfsign.reason')}: ${sig.reason || ''}`);
        out.push(`  ${t('pdfsign.location')}: ${sig.location || ''}`);
        out.push(`  ${t('pdfsign.handler')}: ${[sig.filter, sig.subFilter].filter(Boolean).join(' ')}`);
        out.push(`  ${t('pdfsign.coverageTitle')}: ${sig.coverage.valid
          ? (sig.coverage.whole ? t('pdfsign.coverage.whole') : t('pdfsign.coverage.partial'))
          : t('pdfsign.coverage.unreadable')}`);
        for (const problem of [...sig.coverage.problems, ...sig.problems]) {
          out.push(`    ! ${t(`pdfsign.problem.${problem}`, { n: sig.coverage.tail || 0 })}`);
        }
        if (sig.cmsError) { out.push(`  ${t('pdfsign.cmsTitle')}: ${errText(sig.cmsError)}`); return; }
        const signer = sig.cms.signer;
        if (signer) {
          out.push(`  ${t('pdfsign.digestAlgo')}: ${signer.digestAlgorithm.name || signer.digestAlgorithm.oid}`);
          out.push(`  ${t('pdfsign.sigAlgo')}: ${signer.signatureAlgorithm.name || signer.signatureAlgorithm.oid}`);
          out.push(`  ${t('pdfsign.signingTime')}: ${signer.signingTime ? signer.signingTime.toISOString() : ''}`);
        }
        for (const cert of sig.cms.chain.items) {
          out.push(`  ${t('pdfsign.certificate')}: ${cert.subject.text}`);
          out.push(`    ${t('pdfsign.issuer')}: ${cert.issuer.text}`);
          out.push(`    ${t('pdfsign.serial')}: ${cert.serial.hex}`);
          out.push(`    ${t('pdfsign.notBefore')}: ${cert.validity.notBefore.toISOString()}`);
          out.push(`    ${t('pdfsign.notAfter')}: ${cert.validity.notAfter.toISOString()}`);
        }
      });
      out.push('');
      out.push(t('pdfsign.note'));
      return out.join('\n');
    }

    /* -------------------------------- Le pilote ------------------------------- */

    /** Le fichier courant n'est pas persisté : un contrat signé n'a rien à
        faire dans le `localStorage`. Seules les options d'affichage le sont. */
    let current = null;

    async function take(file) {
      if (!file) return;
      if (file.size > MAX_PDF) {
        toast(t('pdfsign.fileTooLarge', { name: file.name, max: fmtBytes(MAX_PDF) }), 'err');
        return;
      }
      const buffer = new Uint8Array(await file.arrayBuffer());
      current = { name: file.name, bytes: buffer };
      render();
    }

    function render() {
      status.replaceChildren();
      results.replaceChildren();
      report.set('');
      if (!current) return;

      let doc;
      try {
        doc = analyzeSignedPdf(current.bytes);
      } catch (e) {
        const code = e && e.code ? e.code : 'badInput';
        status.replaceChildren(chip(errText(code, { max: fmtBytes(MAX_PDF) }), 'danger'));
        return;
      }

      const partial = doc.signatures.filter((x) => !(x.coverage.valid && x.coverage.whole)).length;
      status.append(...[
        chip(current.name),
        chip(doc.header, 'accent'),
        chip(fmtBytes(doc.fileLength)),
        doc.signatures.length
          ? chip(tn('pdfsign.signatureCount', doc.signatures.length), 'accent')
          : chip(t('pdfsign.noSignature'), 'warn'),
        doc.revisions > 1 ? chip(tn('pdfsign.revisionCount', doc.revisions)) : null,
        partial ? chip(tn('pdfsign.partialCount', partial), 'warn') : null,
        ...doc.activeContent.map((k) => chip(t(`pdfsign.active.${k}`), 'warn')),
      ].filter(Boolean));

      if (!doc.signatures.length) {
        results.append(h('section.card', {}, h('div.card-body.stack', {},
          h('strong', { text: t('pdfsign.noSignature') }),
          h('span', { text: t('pdfsign.noSignatureHint'), style: { color: 'var(--fg-dim)' } }))));
      } else {
        results.append(...doc.signatures.map((sig) => signatureCard(doc, sig, doc.signatures.length)));
      }
      report.set(toReport(doc));
    }

    const toggle = (key, label) => h('label.switch', {},
      h('input', {
        type: 'checkbox', checked: !!s[key],
        onchange: (e) => { s[key] = e.target.checked; render(); },
      }),
      h('span.track', {}, h('span.thumb')),
      h('span', { text: label }));

    const clearAll = () => { current = null; render(); };

    const wb = workbench({
      id: 'pdf-sign',
      sections: [
        { id: 'file', label: t('wb.sec.file'), icon: 'file', body: [
          drop,
          fileInput,
          toggle('showChain', t('pdfsign.showChain')),
          toggle('showAttributes', t('pdfsign.showAttributes')),
        ] },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: [
          h('p.wb-note', { text: t('pdfsign.intro') }),
          h('div.card', { style: { borderLeft: '3px solid var(--warn)' } },
            h('div.card-body.stack.tight', {},
              h('strong', { text: t('pdfsign.limitsTitle'), style: { fontSize: '13px' } }),
              h('ul', { style: { margin: '0', paddingLeft: '1.1em', color: 'var(--fg-dim)', fontSize: '12.5px' } },
                ...[1, 2, 3, 4].map((n) => h('li', { text: t(`pdfsign.limit${n}`) }))))),
          h('p.wb-note', { text: t('pdfsign.note') }),
        ] },
      ],
      actions: [
        h('button.btn', { type: 'button', icon: 'copy', onclick: () => copy(report.textContent) }, t('ui.copy')),
        h('button.btn', {
          type: 'button',
          icon: 'download',
          onclick: () => (report.textContent
            ? download('signatures-pdf.txt', report.textContent, 'text/plain')
            : toast(t('pdfsign.nothingToExport'), 'err')),
        }, t('pdfsign.download')),
        h('button.btn.ghost', { type: 'button', icon: 'trash', onclick: clearAll }, t('pdfsign.clear')),
      ],
      bar: status,
      stage: h('div.stack', {}, results, field(t('pdfsign.report'), report)),
      stageScroll: 'scroll',
    });
    root.append(wb.el);

    render();
  },
};
