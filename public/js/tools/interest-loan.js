/* Intérêts composés et prêt : deux faces du même calcul, sur le même outil.

   Capitalisation d'un côté — capital, versement, taux, durée — et prêt de
   l'autre, avec la résolution réversible qui compte vraiment : on donne le
   montant et on obtient la mensualité, ou on donne la mensualité qu'on peut
   payer et on obtient le montant qu'on peut emprunter. Et l'échéancier
   complet, copiable, parce que c'est ce qu'on veut vérifier ligne à ligne.

   Toute l'arithmétique est dans `lib/finance.js`. */

import { h, segmented, copy } from '../ui.js';
import { store } from '../store.js';
import { t } from '../i18n.js';
import { parseNum } from '../lib/mathcore.js';
import {
  FREQUENCIES, futureValue, growthSeries, loanPayment, loanAmount, loanRate, schedule,
} from '../lib/finance.js';
import { num, money, numInput, stat, statGrid, formulaLine, errorLine, note, table, sanitizeState, mathWorkbench, fieldGrid } from '../math-ui.js';

const MODES = ['save', 'borrow'];
const SOLVE = ['payment', 'amount', 'rate'];
const FREQ_IDS = Object.keys(FREQUENCIES);
const SVG_NS = 'http://www.w3.org/2000/svg';

/** La courbe de capitalisation, tracée à la main : ni bibliothèque, ni CDN. */
function drawCurve(points) {
  const width = 640;
  const height = 180;
  const pad = 12;
  const root = document.createElementNS(SVG_NS, 'svg');
  root.setAttribute('viewBox', `0 0 ${width} ${height}`);
  root.setAttribute('role', 'img');
  root.setAttribute('aria-label', t('fin.curve'));
  // style.setProperty et non setAttribute('style', …) : la CSP du dépôt interdit style-src-attr.
  root.style.setProperty('width', '100%');
  root.style.setProperty('height', 'auto');
  root.style.setProperty('display', 'block');
  if (points.length < 2) return root;

  const maxY = Math.max(...points.map((p) => p.balance), 1);
  const maxX = points[points.length - 1].period;
  const x = (p) => pad + (width - 2 * pad) * (p.period / maxX);
  const y = (v) => height - pad - (height - 2 * pad) * (v / maxY);

  for (const [key, opacity] of [['paid', '.35'], ['balance', '1']]) {
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', points.map((p, i) => `${i === 0 ? 'M' : 'L'}${x(p).toFixed(2)},${y(p[key]).toFixed(2)}`).join(' '));
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', 'currentColor');
    path.setAttribute('stroke-width', '2');
    path.setAttribute('stroke-opacity', opacity);
    root.appendChild(path);
  }
  return root;
}

export default {
  id: 'interest-loan',
  mount(root) {
    const { s } = store('tool.interest-loan', {
      mode: 'save', frequency: 'monthly', solve: 'payment',
      principal: '1000', deposit: '200', saveRate: '4', saveYears: '10',
      amount: '200000', payment: '1100', loanRate: '3', loanYears: '20',
    });
    sanitizeState(s, { mode: MODES, frequency: FREQ_IDS, solve: SOLVE });

    let render = () => {};

    const modeSeg = segmented(MODES.map((m) => ({ value: m, label: t(`fin.mode.${m}`) })),
      s.mode, (m) => { s.mode = m; render(); });
    const freqSeg = segmented(FREQ_IDS.map((f) => ({ value: f, label: t(`fin.freq.${f}`) })),
      s.frequency, (f) => { s.frequency = f; render(); });
    const solveSeg = segmented(SOLVE.map((v) => ({ value: v, label: t(`fin.solve.${v}`) })),
      s.solve, (v) => { s.solve = v; render(); });

    /* ---------------------------- Capitalisation ---------------------------- */
    const principal = numInput(s, 'principal', { label: t('fin.principal'), onInput: () => render() });
    const deposit = numInput(s, 'deposit', { label: t('fin.deposit'), onInput: () => render() });
    const saveRate = numInput(s, 'saveRate', { label: t('fin.rate'), suffix: '%', onInput: () => render() });
    const saveYears = numInput(s, 'saveYears', { label: t('fin.years'), onInput: () => render() });
    const saveOut = statGrid();
    const saveFormula = formulaLine();
    const saveError = errorLine();
    const curve = h('div', { style: { color: 'var(--accent, currentColor)' } });
    const saveIn = h('div.stack', {},
      note(t('fin.save.hint')),
      fieldGrid(principal.el, deposit.el, saveRate.el, saveYears.el));
    const saveCard = h('div.math-result', {},
      h('h3.math-result-title', { text: t('fin.save.title') }),
      saveError.el, saveOut, curve, saveFormula.el);

    /* --------------------------------- Prêt --------------------------------- */
    const amount = numInput(s, 'amount', { label: t('fin.amount'), onInput: () => render() });
    const payment = numInput(s, 'payment', { label: t('fin.payment'), onInput: () => render() });
    const rate = numInput(s, 'loanRate', { label: t('fin.rate'), suffix: '%', onInput: () => render() });
    const years = numInput(s, 'loanYears', { label: t('fin.years'), onInput: () => render() });
    const loanOut = statGrid();
    const loanFormula = formulaLine();
    const loanError = errorLine();
    const scheduleHost = h('div');
    const copySchedule = h('button.btn.sm.ghost', { type: 'button', icon: 'copy', text: t('fin.copySchedule') });
    let scheduleText = '';
    copySchedule.addEventListener('click', () => copy(scheduleText));

    const amountWrap = h('div', {}, amount.el);
    const paymentWrap = h('div', {}, payment.el);
    const rateWrap = h('div', {}, rate.el);

    const loanIn = h('div.stack', {},
      note(t('fin.loan.hint')),
      h('div.row', {}, solveSeg),
      fieldGrid(amountWrap, paymentWrap, rateWrap, years.el));
    const loanCard = h('div.math-result', {},
      h('h3.math-result-title', { text: t('fin.loan.title') }),
      loanError.el, loanOut, loanFormula.el);

    const scheduleCard = h('div.math-result', {},
      h('div.row', { style: { justifyContent: 'space-between', alignItems: 'center' } },
        h('h3.math-result-title', { text: t('fin.schedule') }),
        copySchedule),
      scheduleHost);

    render = () => {
      const mode = MODES.includes(s.mode) ? s.mode : 'save';
      const frequency = FREQ_IDS.includes(s.frequency) ? s.frequency : 'monthly';
      const solve = SOLVE.includes(s.solve) ? s.solve : 'payment';

      saveCard.style.display = mode === 'save' ? '' : 'none';
      saveIn.style.display = mode === 'save' ? '' : 'none';
      loanIn.style.display = mode === 'borrow' ? '' : 'none';
      loanCard.style.display = mode === 'borrow' ? '' : 'none';
      scheduleCard.style.display = mode === 'borrow' ? '' : 'none';

      if (mode === 'save') {
        const r = futureValue({
          principal: parseNum(s.principal),
          payment: parseNum(s.deposit),
          annualRate: parseNum(s.saveRate),
          years: parseNum(s.saveYears),
          frequency,
        }, num);
        saveOut.replaceChildren();
        curve.replaceChildren();
        if (!r.ok) {
          saveError.set(t(`fin.err.${r.reason}`));
          saveFormula.set('');
          return;
        }
        saveError.set('');
        saveFormula.set(r.formula);
        saveOut.append(
          stat(t('fin.out.final'), money(r.total), 'ok'),
          stat(t('fin.out.paid'), money(r.paid)),
          stat(t('fin.out.interest'), money(r.interest)),
          stat(t('fin.out.periods'), num(r.periods)),
        );
        curve.appendChild(drawCurve(growthSeries({
          principal: parseNum(s.principal),
          payment: parseNum(s.deposit),
          annualRate: parseNum(s.saveRate),
          years: parseNum(s.saveYears),
          frequency,
        }, 180)));
        return;
      }

      /* Prêt : ce qu'on cherche décide du champ qu'on masque. */
      amountWrap.style.display = solve === 'amount' ? 'none' : '';
      paymentWrap.style.display = solve === 'payment' ? 'none' : '';
      rateWrap.style.display = solve === 'rate' ? 'none' : '';

      const common = { annualRate: parseNum(s.loanRate), years: parseNum(s.loanYears), frequency };
      let r;
      if (solve === 'payment') r = loanPayment({ amount: parseNum(s.amount), ...common }, num);
      else if (solve === 'amount') r = loanAmount({ payment: parseNum(s.payment), ...common }, num);
      else r = loanRate({ amount: parseNum(s.amount), payment: parseNum(s.payment), years: parseNum(s.loanYears), frequency }, num);

      loanOut.replaceChildren();
      scheduleHost.replaceChildren();
      scheduleText = '';
      copySchedule.disabled = true;

      if (!r.ok) {
        loanError.set(t(`fin.err.${r.reason}`));
        loanFormula.set('');
        return;
      }
      loanError.set('');
      loanFormula.set(r.formula);

      if (solve === 'rate') {
        loanOut.append(
          stat(t('fin.out.annualRate'), `${num(r.annual, 4)} %`, 'ok'),
          stat(t('fin.out.periods'), num(r.periods)),
        );
      } else {
        const effectiveAmount = solve === 'amount' ? r.amount : parseNum(s.amount);
        const effectivePayment = solve === 'payment' ? r.payment : parseNum(s.payment);
        loanOut.append(
          stat(t('fin.out.payment'), money(effectivePayment), 'ok'),
          stat(t('fin.out.borrowed'), money(effectiveAmount)),
          stat(t('fin.out.totalPaid'), money(r.totalPaid)),
          stat(t('fin.out.cost'), money(r.cost), 'danger'),
          stat(t('fin.out.periods'), num(r.periods)),
        );
      }

      const sch = schedule({ amount: solve === 'amount' ? r.amount : parseNum(s.amount), ...common }, num);
      if (!sch.ok) return;
      copySchedule.disabled = false;
      scheduleText = sch.rows
        .map((row) => [row.period, row.payment, row.interest, row.principal, row.balance].join('\t'))
        .join('\n');
      scheduleHost.appendChild(table(
        [t('fin.col.period'), t('fin.col.payment'), t('fin.col.interest'), t('fin.col.principal'), t('fin.col.balance')],
        sch.rows.map((row) => [row.period, money(row.payment), money(row.interest), money(row.principal), money(row.balance)]),
      ));
    };

    const wb = mathWorkbench('interest-loan', {
      calcs: [{
        id: 'fin', label: t('fin.save.title'), icon: 'percent',
        inputs: [h('div.row', {}, modeSeg), h('div.row', {}, freqSeg), saveIn, loanIn],
        result: [saveCard, loanCard, scheduleCard, note(t('fin.disclaimer'))],
      }],
      help: [note(t('fin.disclaimer')), note(t('math.privacy'))],
    });
    root.append(wb.el);

    render();
  },
};
