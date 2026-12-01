/* Capteurs et orientation : ce que la machine sent, et ce qu'elle ne sent pas.

   Toute l'arithmétique vit dans `js/lib/sensors.js`. Ce module n'est que ce
   qu'aucun test ne peut couvrir : demander la permission au bon moment,
   ouvrir les capteurs, lire, dessiner, et tout éteindre en partant.

   Trois décisions dictent l'interface :

   - **Un capteur absent n'affiche pas zéro.** Chaque capteur porte un état
     nommé — lit, inactif, refusé, absent, hors contexte sûr — et l'écran dit
     par quelle interface il l'a obtenu. Sur un poste fixe, la valeur de
     l'outil est précisément cette liste-là.
   - **La permission passe par un bouton.** Sur iOS, `requestPermission()`
     n'est honoré que dans un geste utilisateur ; sans bouton, on obtient un
     écran vide qui ressemble à une panne.
   - **On éteint en sortant.** Un gyroscope oublié vide la batterie de
     l'appareil qui est venu la mesurer. `sak:unmount` arrête tout : capteurs
     génériques, écouteurs d'événements, minuteries, batterie. */

import { h, field, download, toast } from '../ui.js';
import { store } from '../store.js';
import { workbench, wbGroup } from '../workbench.js';
import { t, num } from '../i18n.js';
import {
  API_NOTES, G, REC_DURATIONS, REC_INTERVAL_MS, SENSORS,
  absentSensors, addRecord, cardinal, clearSeries, compassHeading,
  createRecording, createSeries, cssMatrix3d, csvName, detectSupport, errorKey,
  finite, headingAccuracy, isAbsent, isSecure, lastPoint, luxLevel, needsGesture,
  norm, normalizeSettings, pushPoint, quaternionToAngles, rateVector, readBattery,
  readOrientation, recordingProgress, rotationMatrix, round, seriesRange, timeParts,
  toCsv, toDegPerSec, vec,
} from '../lib/sensors.js';

/** Rythme de rafraîchissement de l'affichage : dix images par seconde suffisent
    à suivre un mouvement de la main sans faire chauffer le processeur. */
const RENDER_MS = 100;

/** Fréquence demandée aux capteurs génériques, en hertz. */
const FREQUENCY = 30;

export default {
  id: 'sensors',
  mount(root) {
    const { s } = store('tool.sensors', {});
    Object.assign(s, normalizeSettings(s));

    /* ------------------------------- état ------------------------------- */
    const scope = globalThis;
    const support = detectSupport(scope);
    const secure = isSecure(scope);
    const gesture = needsGesture(scope);

    let running = false;
    let mounted = true;
    let ticker = 0;
    let recTicker = 0;

    const generic = [];              // les capteurs génériques ouverts
    let motionListener = null;
    let orientationListener = null;
    let orientationEventName = '';
    let calibrationListener = null;
    let battery = null;              // le BatteryManager, s'il existe
    let batteryListeners = [];

    const messages = {};             // capteur → clé de message d'erreur
    const apiUsed = {};              // capteur → 'generic' | 'events' | 'navigator'

    const data = {
      orientation: { alpha: null, beta: null, gamma: null, absolute: false },
      heading: { heading: null, source: null },
      accuracy: { level: 'unknown', degrees: null },
      needsCalibration: false,
      acceleration: vec(null, null, null),      // sans gravité
      accelerationG: vec(null, null, null),     // avec gravité
      rotationRate: vec(null, null, null),      // °/s, quelle que soit l'API
      magneticField: vec(null, null, null),
      lux: null,
      proximity: null,
      near: null,
      batteryInfo: null,
    };

    const series = {
      accelerationG: createSeries(),
      acceleration: createSeries(),
      rotationRate: createSeries(),
    };

    let recording = null;
    let recRows = 0;
    let lastCsv = null;

    /* -------------------------------- DOM ------------------------------- */
    const status = h('div.row');
    const say = (text, kind = '') => status.replaceChildren(h('span.chip', { class: kind, text }));

    const startBtn = h('button.btn.primary', {
      type: 'button', icon: 'play', onclick: () => askAndStart(),
    }, gesture ? t('sens.allow') : t('sens.start'));
    const stopBtn = h('button.btn', { type: 'button', icon: 'stop', hidden: true, onclick: () => stop(true) }, t('sens.stop'));

    const insecureBox = h('div.sens-blocker', { role: 'alert', hidden: secure },
      h('strong', { text: t('sens.insecureTitle') }),
      h('p', { text: t('sens.insecureBody') }));

    const gestureNote = h('p.sens-note', { hidden: !gesture, text: t('sens.gestureNote') });

    const supportList = h('div.sens-support');

    /* --- orientation --- */
    const faceNames = ['front', 'back', 'right', 'left', 'top', 'bottom'];
    const box = h('div.sens-box', {},
      ...faceNames.map((name) => h(`div.sens-face.${name}`, { text: t(`sens.face.${name}`) })));
    const stage = h('div.sens-3d', { role: 'img', 'aria-label': t('sens.boxAlt') }, box);
    const alphaOut = h('strong', { text: '-' });
    const betaOut = h('strong', { text: '-' });
    const gammaOut = h('strong', { text: '-' });
    const oriSource = h('span.chip', { text: '-' });

    /* --- accéléromètre --- */
    const accGChart = chartCanvas('sens.chartAltAccG');
    const accChart = chartCanvas('sens.chartAltAcc');
    const rotChart = chartCanvas('sens.chartAltRot');
    const accGValues = h('div.sens-axes');
    const accValues = h('div.sens-axes');
    const rotValues = h('div.sens-axes');
    const normOut = h('strong.sens-norm', { text: '-' });
    const normNote = h('span.chip', { text: '-' });

    /* --- boussole --- */
    const rose = h('canvas.sens-rose', {
      width: 240, height: 240, role: 'img', 'aria-label': t('sens.roseAlt'),
    });
    const headingOut = h('strong.sens-heading', { text: '-' });
    const cardinalOut = h('span.sens-cardinal', { text: '-' });
    const accuracyOut = h('span.chip', { text: '-' });
    const calibrateNote = h('p.sens-warn', { hidden: true, role: 'alert', text: t('sens.calibrate') });
    const magValues = h('div.sens-axes');

    /* --- environnement --- */
    const luxOut = h('strong', { text: '-' });
    const luxLevelOut = h('span.chip', { text: '-' });
    const proxOut = h('strong', { text: '-' });

    /* --- batterie --- */
    const batLevel = h('strong.sens-battery-value', { text: '-' });
    const batBarFill = h('span.sens-battery-fill');
    const batBar = h('div.sens-battery', { role: 'img', 'aria-label': t('sens.batteryAlt') }, batBarFill);
    const batState = h('span.chip', { text: '-' });
    const batTime = h('span', { text: '-' });

    /* --- enregistrement --- */
    const durationSel = h('select', { 'aria-label': t('sens.recDuration') },
      ...REC_DURATIONS.map((d) => h('option', {
        value: String(d), selected: s.duration === d, text: t('sens.recSeconds', { n: num(d) }),
      })));
    const recBtn = h('button.btn', { type: 'button', icon: 'timer', onclick: () => startRecording() }, t('sens.recStart'));
    const recStop = h('button.btn.ghost', { type: 'button', icon: 'stop', hidden: true, onclick: () => stopRecording(true) }, t('sens.recStop'));
    const csvBtn = h('button.btn', { type: 'button', icon: 'download', disabled: true, onclick: () => exportCsv() }, t('sens.recExport'));
    const recBarFill = h('span.sens-rec-fill');
    const recBar = h('div.sens-rec', { hidden: true }, recBarFill);
    const recState = h('div.row');

    function chartCanvas(altKey) {
      return h('canvas.sens-chart', { width: 900, height: 170, role: 'img', 'aria-label': t(altKey) });
    }

    /* ------------------------------- états ------------------------------- */
    function setState(key, state, messageKey = null) {
      if (!support[key]) return;
      support[key].state = state;
      if (messageKey) messages[key] = messageKey; else delete messages[key];
      renderSupport();
    }

    function stateChip(key) {
      const entry = support[key] || { state: 'missing', api: null, name: null };
      const kind = { reading: 'ok', denied: 'danger', error: 'danger', missing: '', insecure: 'warn', idle: '' }[entry.state] || '';
      return h('span.chip', { class: kind, text: t(`sens.state.${entry.state}`) });
    }

    function renderSupport() {
      supportList.replaceChildren(...SENSORS.map((key) => {
        const entry = support[key] || { state: 'missing', api: null, name: null };
        const used = apiUsed[key] || entry.api;
        const detail = entry.name
          ? t('sens.viaApi', { api: t(`sens.api.${used || entry.api}`), name: entry.name })
          : t('sens.noApi');
        return h('div.sens-support-row', { class: isAbsent(entry.state) ? 'absent' : '' },
          h('span.sens-support-name', { text: t(`sens.name.${key}`) }),
          stateChip(key),
          h('span.sens-support-api', { text: detail }),
          messages[key] ? h('span.sens-support-msg', { text: t(messages[key]) }) : h('span'));
      }));
    }

    // La gravité seule n'a pas d'affichage propre — elle se lit dans l'écart
    // entre les deux blocs d'accélération. On la détecte donc, mais on ne
    // l'ouvre pas : un capteur allumé pour rien reste un capteur allumé.
    if (support.gravity && !isAbsent(support.gravity.state)) messages.gravity = 'sens.gravityIdle';

    /* ---------------------------- démarrage ----------------------------- */
    async function askAndStart() {
      if (!secure) { say(t('sens.insecureShort'), 'danger'); return; }
      if (gesture) {
        const granted = await requestPermissions();
        if (!granted) { say(t('sens.deniedShort'), 'danger'); return; }
      }
      start();
    }

    /** iOS ≥ 13 : la permission ne s'obtient que dans un geste utilisateur, et
        les deux constructeurs se demandent séparément. */
    async function requestPermissions() {
      const targets = [scope.DeviceOrientationEvent, scope.DeviceMotionEvent]
        .filter((c) => typeof c?.requestPermission === 'function');
      if (!targets.length) return true;
      let any = false;
      for (const target of targets) {
        try {
          const answer = await target.requestPermission();
          if (answer === 'granted') any = true;
        } catch { /* un rejet vaut un refus, il est dit plus bas */ }
      }
      return any;
    }

    function start() {
      if (running) return;
      running = true;
      startBtn.hidden = true;
      stopBtn.hidden = false;
      say(t('sens.running'), 'ok');

      startGeneric();
      startEvents();
      startBattery();

      ticker = setInterval(render, RENDER_MS);
      render();
    }

    /* --------------------------- API générique --------------------------- */
    function open(key, options, onReading) {
      const entry = support[key];
      if (!entry || entry.api !== 'generic' || !entry.name) return;
      const Ctor = scope[entry.name];
      if (typeof Ctor !== 'function') return;
      let sensor;
      try {
        sensor = new Ctor({ frequency: FREQUENCY, ...options });
      } catch (err) {
        setState(key, err?.name === 'SecurityError' ? 'denied' : 'error', errorKey(err));
        return;
      }
      sensor.addEventListener('reading', () => {
        if (!mounted) return;
        if (support[key].state !== 'reading') setState(key, 'reading');
        try { onReading(sensor); } catch { /* une lecture absurde ne tue pas la boucle */ }
      });
      sensor.addEventListener('error', (event) => {
        const name = String(event?.error?.name || '');
        setState(key, name === 'NotAllowedError' || name === 'SecurityError' ? 'denied' : 'error', errorKey(event));
      });
      try {
        sensor.start();
        apiUsed[key] = 'generic';
        generic.push(sensor);
      } catch (err) {
        setState(key, 'error', errorKey(err));
      }
    }

    function startGeneric() {
      open('orientation', { referenceFrame: 'device' }, (sensor) => {
        const angles = quaternionToAngles(sensor.quaternion);
        if (!angles) return;
        data.orientation = { ...angles, absolute: /Absolute/.test(support.orientation.name || '') };
        if (data.orientation.absolute) {
          data.heading = compassHeading({ alpha: angles.alpha, absolute: true });
        }
      });
      open('accelerometer', {}, (sensor) => {
        data.accelerationG = vec(sensor.x, sensor.y, sensor.z);
        pushPoint(series.accelerationG, Date.now(), data.accelerationG);
      });
      open('linearAcceleration', {}, (sensor) => {
        data.acceleration = vec(sensor.x, sensor.y, sensor.z);
        pushPoint(series.acceleration, Date.now(), data.acceleration);
      });
      open('gyroscope', {}, (sensor) => {
        data.rotationRate = rateVector(vec(sensor.x, sensor.y, sensor.z), 'generic');
        pushPoint(series.rotationRate, Date.now(), data.rotationRate);
      });
      open('magnetometer', {}, (sensor) => {
        data.magneticField = vec(sensor.x, sensor.y, sensor.z);
      });
      open('light', {}, (sensor) => { data.lux = finite(sensor.illuminance); });
      open('proximity', {}, (sensor) => {
        data.proximity = finite(sensor.distance);
        data.near = typeof sensor.near === 'boolean' ? sensor.near : null;
      });
    }

    /* ------------------------- Événements anciens ------------------------ */
    const needsMotionEvents = () => ['accelerometer', 'linearAcceleration', 'gyroscope']
      .some((key) => support[key]?.api === 'events' && support[key].state !== 'missing');

    const needsOrientationEvents = () => support.orientation?.api === 'events'
      || (support.orientation?.api === 'generic' && !apiUsed.orientation)
      // Le cap magnétique d'iOS ne passe que par cet événement.
      || typeof scope.DeviceOrientationEvent !== 'undefined';

    function startEvents() {
      if (needsMotionEvents() && typeof scope.addEventListener === 'function') {
        motionListener = (event) => {
          const withG = vec(
            event?.accelerationIncludingGravity?.x,
            event?.accelerationIncludingGravity?.y,
            event?.accelerationIncludingGravity?.z,
          );
          const without = vec(event?.acceleration?.x, event?.acceleration?.y, event?.acceleration?.z);
          const rate = event?.rotationRate;
          const now = Date.now();
          if (withG.x !== null || withG.y !== null || withG.z !== null) {
            data.accelerationG = withG;
            pushPoint(series.accelerationG, now, withG);
            markEvents('accelerometer');
          }
          if (without.x !== null || without.y !== null || without.z !== null) {
            data.acceleration = without;
            pushPoint(series.acceleration, now, without);
            markEvents('linearAcceleration');
          }
          const rotation = vec(
            toDegPerSec(rate?.alpha, 'events'),
            toDegPerSec(rate?.beta, 'events'),
            toDegPerSec(rate?.gamma, 'events'),
          );
          if (rotation.x !== null || rotation.y !== null || rotation.z !== null) {
            data.rotationRate = rotation;
            pushPoint(series.rotationRate, now, rotation);
            markEvents('gyroscope');
          }
        };
        scope.addEventListener('devicemotion', motionListener);
      }

      if (needsOrientationEvents() && typeof scope.addEventListener === 'function') {
        orientationListener = (event) => {
          const read = readOrientation(event);
          // Un capteur générique déjà en lecture reste la source des angles :
          // deux sources qui écrivent le même champ donneraient un objet qui
          // tremble entre deux référentiels.
          if (apiUsed.orientation !== 'generic') {
            data.orientation = read;
            markEvents('orientation');
          }
          const found = compassHeading(event);
          if (found.heading !== null) {
            data.heading = found;
            data.accuracy = headingAccuracy(event?.webkitCompassAccuracy, { needsCalibration: data.needsCalibration });
          }
        };
        orientationEventName = 'ondeviceorientationabsolute' in scope ? 'deviceorientationabsolute' : 'deviceorientation';
        scope.addEventListener(orientationEventName, orientationListener);

        calibrationListener = () => {
          data.needsCalibration = true;
          data.accuracy = headingAccuracy(data.accuracy.degrees, { needsCalibration: true });
        };
        scope.addEventListener('compassneedscalibration', calibrationListener);
      }
    }

    function markEvents(key) {
      if (apiUsed[key] === 'generic') return;
      apiUsed[key] = 'events';
      if (support[key] && support[key].state !== 'reading') {
        if (!support[key].name) { support[key].name = 'DeviceMotionEvent'; support[key].api = 'events'; }
        setState(key, 'reading');
      }
    }

    /* ------------------------------ batterie ----------------------------- */
    async function startBattery() {
      if (support.battery?.api !== 'navigator') return;
      let manager;
      try {
        manager = await scope.navigator.getBattery();
      } catch (err) {
        setState('battery', 'error', errorKey(err));
        return;
      }
      if (!mounted || !running) return;
      battery = manager;
      apiUsed.battery = 'navigator';
      const update = () => { data.batteryInfo = readBattery(battery); };
      for (const name of ['levelchange', 'chargingchange', 'chargingtimechange', 'dischargingtimechange']) {
        manager.addEventListener?.(name, update);
        batteryListeners.push([name, update]);
      }
      update();
      setState('battery', 'reading');
    }

    /* -------------------------------- arrêt ------------------------------ */
    function stop(announce) {
      running = false;
      if (ticker) { clearInterval(ticker); ticker = 0; }
      stopRecording(false);
      for (const sensor of generic) {
        try { sensor.stop(); } catch { /* déjà arrêté */ }
      }
      generic.length = 0;
      if (motionListener) { scope.removeEventListener('devicemotion', motionListener); motionListener = null; }
      if (orientationListener && orientationEventName) {
        scope.removeEventListener(orientationEventName, orientationListener);
        orientationListener = null;
      }
      if (calibrationListener) {
        scope.removeEventListener('compassneedscalibration', calibrationListener);
        calibrationListener = null;
      }
      if (battery) {
        for (const [name, fn] of batteryListeners) battery.removeEventListener?.(name, fn);
        batteryListeners = [];
        battery = null;
      }
      for (const key of SENSORS) {
        if (support[key] && support[key].state === 'reading') support[key].state = 'idle';
      }
      startBtn.hidden = false;
      stopBtn.hidden = true;
      renderSupport();
      if (announce) say(t('sens.stopped'));
    }

    /* ---------------------------- enregistrement ------------------------- */
    function startRecording() {
      if (!running) { toast(t('sens.recNeedsRun'), 'err'); return; }
      recording = createRecording(Date.now());
      recRows = 0;
      lastCsv = null;
      csvBtn.disabled = true;
      recBar.hidden = false;
      recStop.hidden = false;
      recBtn.hidden = true;
      recTicker = setInterval(sampleRecording, REC_INTERVAL_MS);
      renderRecording();
    }

    function sampleRecording() {
      if (!recording) return;
      const now = Date.now();
      addRecord(recording, {
        t: now,
        orientation: data.orientation,
        heading: data.heading.heading,
        acceleration: data.acceleration,
        accelerationG: data.accelerationG,
        rotationRate: data.rotationRate,
        magneticField: data.magneticField,
        lux: data.lux,
        proximity: data.proximity,
        batteryLevel: data.batteryInfo?.level ?? null,
      });
      recRows = recording.rows.length;
      if (recordingProgress(recording, now, s.duration) >= 1) stopRecording(true);
      else renderRecording();
    }

    function stopRecording(announce) {
      if (recTicker) { clearInterval(recTicker); recTicker = 0; }
      recStop.hidden = true;
      recBtn.hidden = false;
      if (recording && recording.rows.length) {
        lastCsv = toCsv(recording, { api: dominantApi() });
        csvBtn.disabled = false;
        if (announce) toast(t('sens.recDone', { n: num(recording.rows.length) }));
      } else if (announce && recording) {
        toast(t('sens.recEmpty'), 'err');
      }
      renderRecording();
    }

    function dominantApi() {
      return Object.values(apiUsed).includes('generic') ? 'generic' : 'events';
    }

    function exportCsv() {
      if (!lastCsv) { toast(t('sens.recEmpty'), 'err'); return; }
      download(csvName(new Date()), lastCsv, 'text/csv;charset=utf-8');
      toast(t('sens.recSaved'));
    }

    function renderRecording() {
      const pct = recording ? recordingProgress(recording, Date.now(), s.duration) * 100 : 0;
      recBarFill.style.width = `${Math.min(100, pct).toFixed(1)}%`;
      recBar.hidden = !recording;
      recState.replaceChildren(recording
        ? h('span.chip', { class: recTicker ? 'accent' : 'ok', text: t('sens.recRows', { n: num(recRows) }) })
        : h('span.chip', { text: t('sens.recIdle') }));
    }

    /* -------------------------------- rendu ------------------------------ */
    const fmt = (value, digits = 2, unit = '') => {
      const n = round(value, digits);
      return n === null ? '-' : `${num(n)}${unit ? ` ${unit}` : ''}`;
    };

    function render() {
      renderOrientation();
      renderCharts();
      renderCompass();
      renderEnvironment();
      renderBattery();
      if (recording) renderRecording();
    }

    function renderOrientation() {
      const { alpha, beta, gamma } = data.orientation;
      alphaOut.textContent = fmt(alpha, 1, '°');
      betaOut.textContent = fmt(beta, 1, '°');
      gammaOut.textContent = fmt(gamma, 1, '°');
      box.style.transform = cssMatrix3d(rotationMatrix(alpha, beta, gamma));
      const used = apiUsed.orientation;
      oriSource.textContent = used
        ? t('sens.viaApi', { api: t(`sens.api.${used}`), name: support.orientation.name || '-' })
        : t(`sens.state.${support.orientation?.state || 'missing'}`);
    }

    function axisRow(target, point, digits, unit) {
      const cells = [['x', point.x], ['y', point.y], ['z', point.z]];
      target.replaceChildren(...cells.map(([axis, value]) => h(`div.sens-axis.${axis}`, {},
        h('span.sens-axis-name', { text: axis.toUpperCase() }),
        h('span.sens-axis-value', { text: fmt(value, digits, unit) }))));
    }

    function renderCharts() {
      const withG = lastPoint(series.accelerationG);
      const without = lastPoint(series.acceleration);
      const rot = lastPoint(series.rotationRate);
      axisRow(accGValues, withG, 2, 'm/s²');
      axisRow(accValues, without, 2, 'm/s²');
      axisRow(rotValues, rot, 1, '°/s');

      const magnitude = norm(data.accelerationG);
      normOut.textContent = magnitude === null ? '-' : `${num(round(magnitude, 2))} m/s²`;
      if (magnitude === null) {
        normNote.textContent = t('sens.normUnknown');
        normNote.className = 'chip';
      } else {
        const drift = Math.abs(magnitude - G);
        normNote.textContent = t('sens.normDrift', { v: num(round(drift, 2)) });
        normNote.className = `chip ${drift <= 0.5 ? 'ok' : 'warn'}`;
      }

      drawSeries(accGChart, series.accelerationG, G * 1.3);
      drawSeries(accChart, series.acceleration, 2);
      drawSeries(rotChart, series.rotationRate, 90);
    }

    function colors(node) {
      const css = getComputedStyle(node);
      const get = (name, fallback) => css.getPropertyValue(name).trim() || fallback;
      return {
        x: get('--accent', '#7c6cf3'),
        y: get('--ok', '#2fbf82'),
        z: get('--warn', '#f0a92a'),
        line: get('--border', '#444'),
        dim: get('--fg-dim', '#888'),
      };
    }

    function drawSeries(canvas, serie, floor) {
      const g = canvas.getContext?.('2d');
      if (!g) return;
      const { width, height } = canvas;
      const c = colors(canvas);
      g.clearRect(0, 0, width, height);

      const { min, max } = seriesRange(serie, floor);
      const y = (value) => height - ((Math.min(max, Math.max(min, value)) - min) / (max - min)) * height;

      g.strokeStyle = c.line;
      g.lineWidth = 1;
      g.beginPath();
      const zero = Math.round(y(0)) + 0.5;
      g.moveTo(0, zero); g.lineTo(width, zero);
      g.stroke();

      g.fillStyle = c.dim;
      g.font = '11px ui-monospace, monospace';
      g.fillText(num(round(max, 1)), 4, 12);
      g.fillText(num(round(min, 1)), 4, height - 4);

      const points = serie.points;
      if (points.length < 2) return;
      const step = width / Math.max(1, serie.capacity - 1);
      const offset = width - (points.length - 1) * step;   // la courbe défile vers la gauche
      for (const axis of ['x', 'y', 'z']) {
        g.strokeStyle = c[axis];
        g.lineWidth = 1.5;
        g.beginPath();
        let started = false;
        points.forEach((point, i) => {
          const value = point[axis];
          if (value === null) { started = false; return; }
          const px = offset + i * step;
          const py = y(value);
          if (!started) { g.moveTo(px, py); started = true; } else g.lineTo(px, py);
        });
        g.stroke();
      }
    }

    function renderCompass() {
      const heading = data.heading.heading;
      headingOut.textContent = heading === null ? '-' : `${num(round(heading, 1))}°`;
      const point = cardinal(heading);
      cardinalOut.textContent = point ? t(`sens.cardinal.${point}`) : '-';
      const { level, degrees } = data.accuracy;
      accuracyOut.textContent = degrees !== null && level !== 'unknown' && level !== 'calibrate'
        ? t('sens.accuracyDeg', { level: t(`sens.accuracy.${level}`), v: num(round(degrees, 0)) })
        : t(`sens.accuracy.${level}`);
      accuracyOut.className = `chip ${{ good: 'ok', fair: 'warn', poor: 'warn', calibrate: 'danger', unknown: '' }[level] || ''}`;
      calibrateNote.hidden = level !== 'calibrate';
      axisRow(magValues, {
        x: data.magneticField.x, y: data.magneticField.y, z: data.magneticField.z,
      }, 1, 'µT');
      drawRose(heading);
    }

    function drawRose(heading) {
      const g = rose.getContext?.('2d');
      if (!g) return;
      const { width, height } = rose;
      const c = colors(rose);
      const cx = width / 2;
      const cy = height / 2;
      const r = Math.min(cx, cy) - 14;
      g.clearRect(0, 0, width, height);

      g.strokeStyle = c.line;
      g.lineWidth = 1;
      g.beginPath();
      g.arc(cx, cy, r, 0, Math.PI * 2);
      g.stroke();

      g.save();
      g.translate(cx, cy);
      // La rose tourne à l'envers du cap : c'est l'appareil qui pivote, le
      // nord reste où il est.
      g.rotate(heading === null ? 0 : (-heading * Math.PI) / 180);
      for (let i = 0; i < 16; i += 1) {
        const angle = (i * 22.5 * Math.PI) / 180;
        const major = i % 4 === 0;
        g.strokeStyle = major ? c.dim : c.line;
        g.lineWidth = major ? 2 : 1;
        g.beginPath();
        g.moveTo(Math.sin(angle) * (r - (major ? 18 : 8)), -Math.cos(angle) * (r - (major ? 18 : 8)));
        g.lineTo(Math.sin(angle) * r, -Math.cos(angle) * r);
        g.stroke();
      }
      g.font = 'bold 15px ui-sans-serif, system-ui, sans-serif';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      for (const [i, key] of [[0, 'n'], [4, 'e'], [8, 's'], [12, 'w']]) {
        const angle = (i * 22.5 * Math.PI) / 180;
        g.fillStyle = key === 'n' ? c.x : c.dim;
        g.fillText(t(`sens.rose.${key}`), Math.sin(angle) * (r - 30), -Math.cos(angle) * (r - 30));
      }
      g.restore();

      // L'aiguille de l'appareil : toujours vers le haut de l'écran.
      g.strokeStyle = heading === null ? c.line : c.x;
      g.lineWidth = 3;
      g.beginPath();
      g.moveTo(cx, cy + r * 0.35);
      g.lineTo(cx, cy - r * 0.75);
      g.stroke();
      g.beginPath();
      g.moveTo(cx - 7, cy - r * 0.6);
      g.lineTo(cx, cy - r * 0.8);
      g.lineTo(cx + 7, cy - r * 0.6);
      g.stroke();
    }

    function renderEnvironment() {
      luxOut.textContent = data.lux === null ? '-' : `${num(round(data.lux, 1))} lx`;
      const level = luxLevel(data.lux);
      luxLevelOut.textContent = level ? t(`sens.lux.${level}`) : t(`sens.state.${support.light?.state || 'missing'}`);
      if (data.proximity !== null) proxOut.textContent = `${num(round(data.proximity, 1))} cm`;
      else if (data.near !== null) proxOut.textContent = t(data.near ? 'sens.proxNear' : 'sens.proxFar');
      else proxOut.textContent = t(`sens.state.${support.proximity?.state || 'missing'}`);
    }

    function renderBattery() {
      const info = data.batteryInfo;
      if (!info) {
        batLevel.textContent = '-';
        batBarFill.style.width = '0%';
        batState.textContent = t(`sens.state.${support.battery?.state || 'missing'}`);
        batState.className = 'chip';
        batTime.textContent = t('sens.batteryNoTime');
        return;
      }
      const pct = info.level === null ? null : info.level * 100;
      batLevel.textContent = pct === null ? '-' : `${num(round(pct, 0))} %`;
      batBarFill.style.width = `${pct === null ? 0 : pct.toFixed(1)}%`;
      batState.textContent = info.charging === null
        ? t('sens.batteryUnknownState')
        : t(info.charging ? 'sens.batteryCharging' : 'sens.batteryOnBattery');
      batState.className = `chip ${info.charging ? 'ok' : ''}`;
      const seconds = info.charging ? info.chargingTime : info.dischargingTime;
      const parts = timeParts(seconds);
      if (!parts) batTime.textContent = t('sens.batteryNoTime');
      else {
        batTime.textContent = t(info.charging ? 'sens.batteryFullIn' : 'sens.batteryEmptyIn',
          { h: num(parts.hours), m: num(parts.minutes) });
      }
    }

    /* ------------------------------- câblage ----------------------------- */
    durationSel.addEventListener('change', () => {
      const value = Number(durationSel.value);
      s.duration = REC_DURATIONS.includes(value) ? value : s.duration;
      durationSel.value = String(s.duration);
    });

    root.addEventListener('sak:unmount', () => {
      mounted = false;
      stop(false);
      clearSeries(series.acceleration);
      clearSeries(series.accelerationG);
      clearSeries(series.rotationRate);
    });

    /* -------------------------------- layout ----------------------------- */
    renderSupport();
    renderRecording();
    render();
    if (!secure) say(t('sens.insecureShort'), 'danger');
    else if (absentSensors(support).length === SENSORS.length) say(t('sens.noneAtAll'), 'warn');
    else say(t('sens.idle'));

    const wb = workbench({
      id: 'sensors',
      sections: [
        { id: 'support', label: t('sens.secSupport'), icon: 'checklist', body: [h('div.wb-group-title', { text: t('sens.supportTitle') }), 
          h('p.sens-note', { text: t('sens.supportHint') }),
          supportList] },
        { id: 'record', label: t('sens.secRecord'), icon: 'download', body: [h('div.wb-group-title', { text: t('sens.recTitle') }), 
          h('p.sens-note', { text: t('sens.recHint') }),
          field(t('sens.recDuration'), durationSel),
          h('div.row', {}, recBtn, recStop, csvBtn),
          recBar, recState,
          h('p.sens-note', { text: t('sens.recPrivacy') })] },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: [
          h('p', { text: t('sens.intro') }),
          wbGroup(t('sens.orientationTitle'), h('p.sens-note', { text: t('sens.orientationNote') })),
          wbGroup(t('sens.accelTitle'), h('p.sens-note', { text: t('sens.normNote') }), h('p.sens-note', { text: t('sens.accelNote') })),
          wbGroup(t('sens.gyroTitle'), h('p.sens-note', { text: t('sens.gyroNote') })),
          wbGroup(t('sens.compassTitle'), h('p.sens-note', { text: t('sens.compassNote') })),
          wbGroup(t('sens.envTitle'), h('p.sens-note', { text: t('sens.envNote') })),
          wbGroup(t('sens.batteryTitle'), h('p.sens-note', { text: t('sens.batteryNote') })),
          wbGroup(t('sens.notesTitle'), ...API_NOTES.map((id) => h('p.sens-note', { text: t(`sens.note.${id}`) }))),
          h('p', { text: t('sens.footer') })] },
      ],
      actions: [startBtn, stopBtn],
      stage: h('div.stack', {},
        insecureBox,
        gestureNote,
        h('div.sens-board', {},
          wbGroup(t('sens.orientationTitle'),
            h('div.sens-orientation', {},
              stage,
              h('div.stack.tight', {},
                h('div.sens-line', {}, h('span', { text: t('sens.alpha') }), alphaOut),
                h('div.sens-line', {}, h('span', { text: t('sens.beta') }), betaOut),
                h('div.sens-line', {}, h('span', { text: t('sens.gamma') }), gammaOut),
                h('div.row', {}, oriSource)))),
          wbGroup(t('sens.compassTitle'),
            h('div.sens-compass', {},
              rose,
              h('div.stack.tight', {},
                h('div.row', {}, headingOut, cardinalOut),
                h('div.row', {}, accuracyOut),
                magValues)),
            calibrateNote),
          wbGroup(t('sens.accelTitle'),
            h('div.sens-line', {}, h('span', { text: t('sens.normLabel') }), normOut, normNote),
            h('h4.sens-sub', { text: t('sens.accelWithG') }),
            accGValues, accGChart,
            h('h4.sens-sub', { text: t('sens.accelWithoutG') }),
            accValues, accChart),
          wbGroup(t('sens.gyroTitle'),
            rotValues, rotChart),
          wbGroup(t('sens.envTitle'),
            h('div.sens-line', {}, h('span', { text: t('sens.light') }), luxOut, luxLevelOut),
            h('div.sens-line', {}, h('span', { text: t('sens.proximity') }), proxOut)),
          wbGroup(t('sens.batteryTitle'),
            h('div.sens-line', {}, batLevel, batState, batTime),
            batBar))),
      stageScroll: 'scroll',
      bar: status,
    });
    root.append(wb.el);
  },
};
