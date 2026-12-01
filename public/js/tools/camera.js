/* Camera: take a photograph and get a file out of it, without a single image
   ever leaving the tab.

   The whole point is what this tool does *not* do. There is no upload, no
   worker, no network call of any kind: the frame goes from the `<video>` to a
   `<canvas>` to a `Blob`, and the blob is handed straight to a download. The
   photograph is never written to `localStorage` — only the settings are, and
   the device chosen is deliberately not among them.

   The stream is the other thing to be careful with. A camera left running is
   a camera filming, so: an explicit button to start it, an indicator that
   cannot be missed while it runs, and a stop on `sak:unmount` — leaving the
   tool releases the device, it does not merely hide it. */

import { h, field, bytes as fmtBytes, download, toast, toggleRow } from '../ui.js';
import { store } from '../store.js';
import { workbench, wbGroup } from '../workbench.js';
import { t, num } from '../i18n.js';
import {
  FORMATS, FACINGS, TIMERS, DEFAULTS,
  buildConstraints, drawPlan, encodeArgs, errorKey, formatById,
  normalizeSettings, offeredResolutions, parseResolution, pickByFacing,
  resolutionKey, shotName, videoDevices,
} from '../lib/camera.js';

export default {
  id: 'camera',
  mount(root) {
    const { s } = store('tool.camera', { ...DEFAULTS });
    // The persisted state is an input like any other: it is validated before
    // it decides anything, and written back clean.
    Object.assign(s, normalizeSettings(s));

    /* ------------------------------- state ------------------------------- */
    let stream = null;          // the live MediaStream, or null
    let devices = [];           // the cleaned-up list of video inputs
    let deviceId = '';          // the device in use — never persisted
    let shotUrl = null;         // object URL of the current photograph
    let shotBlob = null;
    let countdown = 0;          // seconds left on the self-timer
    let ticker = 0;             // interval id of the self-timer
    let mounted = true;         // `toBlob` is asynchronous: it can land after the exit

    const supported = !!(navigator.mediaDevices?.getUserMedia);

    /* -------------------------------- DOM -------------------------------- */
    const video = h('video.cam-video', { playsinline: '', muted: true, autoplay: true });
    video.muted = true;                       // the property, not just the attribute

    const liveDot = h('span.cam-dot');
    const live = h('div.cam-live', { role: 'status', hidden: true },
      liveDot, h('span', { text: t('cam.live') }));

    const countLabel = h('div.cam-count', { 'aria-live': 'assertive', hidden: true });
    const stage = h('div.cam-stage', {}, video, live, countLabel,
      h('div.cam-idle', { text: t('cam.idle') }));

    const status = h('div.row');
    const say = (text, kind = '') => status.replaceChildren(h('span.chip', { class: kind, text }));

    const startBtn = h('button.btn.primary', { type: 'button', icon: 'camera', onclick: () => start() }, t('cam.start'));
    const stopBtn = h('button.btn', { type: 'button', icon: 'stop', onclick: () => stop(true) }, t('cam.stop'));
    const shootBtn = h('button.btn.primary', { type: 'button', icon: 'camera', onclick: () => trigger() }, t('cam.shoot'));
    const cancelBtn = h('button.btn.ghost', { type: 'button', icon: 'x', onclick: () => cancelTimer() }, t('cam.cancelTimer'));
    const flipBtn = h('button.btn', { type: 'button', icon: 'refresh', onclick: () => flip() }, t('cam.flip'));

    const deviceSel = h('select', { 'aria-label': t('cam.device') });
    const resSel = h('select', { 'aria-label': t('cam.resolution') });
    const formatSel = h('select', { 'aria-label': t('cam.format') },
      ...FORMATS.map((f) => h('option', { value: f.id, text: t(`cam.fmt.${f.id}`), selected: s.format === f.id })));
    const quality = h('input', {
      type: 'range', min: '30', max: '100', step: '1',
      value: String(Math.round(s.quality * 100)), 'aria-label': t('cam.quality'),
    });
    const qualityOut = h('span.chip.accent', { text: `${Math.round(s.quality * 100)} %` });
    const timerSel = h('select', { 'aria-label': t('cam.timer') },
      ...TIMERS.map((n) => h('option', {
        value: String(n), selected: s.timer === n,
        text: n === 0 ? t('cam.timerOff') : t('cam.timerSec', { n }),
      })));

    const deviceField = field(t('cam.device'), deviceSel, t('cam.deviceHint'));
    const resField = field(t('cam.resolution'), resSel, t('cam.resolutionHint'));
    const qualityField = field(t('cam.quality'), h('div.row', {}, quality, qualityOut), t('cam.qualityHint'));
    const mirrorRow = toggleRow(t('cam.mirror'), s, 'mirror', () => applyMirror());

    const controls = h('div.stack', { hidden: true },
      deviceField, resField, flipBtn);
    const result = h('div', {});

    /* ------------------------------ helpers ------------------------------ */
    const track = () => stream?.getVideoTracks?.()[0] || null;

    function applyMirror() {
      video.style.transform = s.mirror ? 'scaleX(-1)' : '';
    }

    function showQuality() {
      const lossy = formatById(s.format).lossy;
      qualityField.hidden = !lossy;
      qualityOut.textContent = `${Math.round(s.quality * 100)} %`;
    }

    function setRunning(on) {
      live.hidden = !on;
      controls.hidden = !on;
      controlsIdle.hidden = on;
      startBtn.hidden = on;
      shootBtn.hidden = !on;
      stopBtn.hidden = !on;
      stage.dataset.on = on ? '1' : '';
      if (!on) { countLabel.hidden = true; cancelBtn.hidden = true; }
    }

    /* ------------------------------ devices ------------------------------ */
    async function refreshDevices() {
      let list = [];
      try { list = await navigator.mediaDevices.enumerateDevices(); }
      catch { list = []; }
      devices = videoDevices(list, (n) => t('cam.deviceN', { n }));
      deviceSel.replaceChildren(...devices.map((d, i) => h('option', {
        value: String(i), text: d.label, selected: d.deviceId === deviceId,
      })));
      deviceField.hidden = devices.length < 2;
      // Flipping only means something when both sides are actually there.
      flipBtn.hidden = !devices.some((d) => d.facing === 'user') || !devices.some((d) => d.facing === 'environment');
    }

    function fillResolutions() {
      const tr = track();
      const caps = tr?.getCapabilities ? tr.getCapabilities() : null;
      const settings = tr?.getSettings ? tr.getSettings() : null;
      const list = offeredResolutions(caps, settings);
      const current = settings && parseResolution(resolutionKey({
        width: Number(settings.width), height: Number(settings.height),
      }));
      const wanted = current ? resolutionKey(current) : s.resolution;
      resSel.replaceChildren(...list.map((r) => h('option', {
        value: r.key, selected: r.key === wanted,
        text: r.native ? t('cam.resNative', { w: num(r.width), h: num(r.height) }) : `${r.width} × ${r.height}`,
      })));
      resField.hidden = list.length < 2;
      if (current) s.resolution = resSel.value || s.resolution;
    }

    /* ------------------------------- stream ------------------------------ */
    async function start(overrides = {}) {
      if (!supported) { say(t('cam.errNoApi'), 'danger'); return; }
      stop(false);
      say(t('cam.asking'));
      const wanted = parseResolution(s.resolution) || {};
      const constraints = buildConstraints({
        deviceId: overrides.deviceId ?? deviceId,
        facing: overrides.facing ?? (deviceId ? null : s.facing),
        width: wanted.width,
        height: wanted.height,
      });
      try {
        stream = await navigator.mediaDevices.getUserMedia(constraints);
      } catch (err) {
        stream = null;
        setRunning(false);
        say(t(errorKey(err)), 'danger');
        return;
      }
      video.srcObject = stream;
      try { await video.play(); } catch { /* a paused preview is not fatal */ }

      const tr = track();
      const settings = tr?.getSettings ? tr.getSettings() : {};
      deviceId = typeof settings.deviceId === 'string' ? settings.deviceId : (overrides.deviceId ?? deviceId);
      if (FACINGS.includes(settings.facingMode)) s.facing = settings.facingMode;

      await refreshDevices();
      fillResolutions();
      applyMirror();
      setRunning(true);
      say(t('cam.running'), 'ok');
    }

    function stop(announce) {
      cancelTimer();
      for (const tr of stream?.getTracks?.() ?? []) { try { tr.stop(); } catch { /* already gone */ } }
      stream = null;
      video.srcObject = null;
      setRunning(false);
      if (announce) say(t('cam.stopped'));
    }

    function flip() {
      const other = s.facing === 'user' ? 'environment' : 'user';
      const pick = pickByFacing(devices, other);
      s.facing = other;
      deviceId = pick ? pick.deviceId : '';
      start(pick ? { deviceId: pick.deviceId } : { facing: other });
    }

    /* ------------------------------ capture ------------------------------ */
    function cancelTimer() {
      if (ticker) { clearInterval(ticker); ticker = 0; }
      countdown = 0;
      countLabel.hidden = true;
      cancelBtn.hidden = true;
      shootBtn.disabled = false;
    }

    function trigger() {
      if (!stream) return;
      const seconds = Number(s.timer) || 0;
      if (seconds <= 0) { capture(); return; }
      cancelTimer();
      countdown = seconds;
      countLabel.textContent = String(countdown);
      countLabel.hidden = false;
      cancelBtn.hidden = false;
      shootBtn.disabled = true;
      ticker = setInterval(() => {
        countdown -= 1;
        if (countdown <= 0) { cancelTimer(); capture(); return; }
        countLabel.textContent = String(countdown);
      }, 1000);
    }

    function clearShot() {
      if (shotUrl) { URL.revokeObjectURL(shotUrl); shotUrl = null; }
      shotBlob = null;
      result.replaceChildren(h('p', { text: t('cam.noShot') }));
    }

    function capture() {
      const plan = drawPlan({ videoWidth: video.videoWidth, videoHeight: video.videoHeight, mirror: s.mirror });
      if (!plan) { toast(t('cam.notReady'), 'err'); return; }
      const canvas = document.createElement('canvas');
      canvas.width = plan.width;
      canvas.height = plan.height;
      const g = canvas.getContext('2d');
      if (!g) { toast(t('cam.notReady'), 'err'); return; }
      g.setTransform(plan.scaleX, 0, 0, 1, plan.offsetX, 0);
      g.drawImage(video, 0, 0, plan.width, plan.height);

      const { mime, quality: q } = encodeArgs(s.format, s.quality);
      canvas.toBlob((blob) => {
        // The canvas is dropped right here: no frame is kept around, and
        // nothing about the photograph is ever persisted.
        canvas.width = 0; canvas.height = 0;
        // Leaving the tool between the shutter and the encoder must not leave
        // an object URL behind that nothing will ever revoke.
        if (!mounted) return;
        if (!blob) { toast(t('cam.encodeFailed'), 'err'); return; }
        showShot(blob, plan);
      }, mime, q);
    }

    function showShot(blob, plan) {
      clearShot();
      shotBlob = blob;
      shotUrl = URL.createObjectURL(blob);
      const name = shotName(new Date(), s.format);
      const img = h('img.cam-shot', { src: shotUrl, alt: t('cam.shotAlt') });
      result.replaceChildren(
        img,
        h('div.row', {},
          h('span.chip.accent', { text: `${plan.width} × ${plan.height}` }),
          h('span.chip', { text: t(`cam.fmt.${s.format}`) }),
          h('span.chip', { text: fmtBytes(blob.size) }),
          h('span.chip', { text: name })),
        h('div.row', {},
          h('button.btn.primary', {
            type: 'button', icon: 'download',
            onclick: () => shotBlob && download(name, shotBlob, blob.type),
          }, t('cam.download')),
          h('button.btn', { type: 'button', icon: 'refresh', onclick: () => { clearShot(); toast(t('cam.retaken')); } }, t('cam.retake'))),
        h('p', { text: t('cam.shotNote') }));
      wb.select('shot');
      toast(t('cam.shotDone'));
    }

    /* ------------------------------- wiring ------------------------------ */
    deviceSel.addEventListener('change', () => {
      const picked = devices[Number(deviceSel.value)];
      if (!picked) return;
      deviceId = picked.deviceId;
      if (picked.facing) s.facing = picked.facing;
      start({ deviceId: picked.deviceId });
    });

    resSel.addEventListener('change', () => {
      if (!parseResolution(resSel.value)) return;
      s.resolution = resSel.value;
      if (stream) start();
    });

    formatSel.addEventListener('change', () => {
      s.format = formatById(formatSel.value).id;
      formatSel.value = s.format;
      showQuality();
    });

    quality.addEventListener('input', () => {
      s.quality = Math.min(1, Math.max(0.3, Number(quality.value) / 100));
      qualityOut.textContent = `${Math.round(s.quality * 100)} %`;
    });

    timerSel.addEventListener('change', () => {
      const n = Number(timerSel.value);
      s.timer = TIMERS.includes(n) ? n : 0;
      timerSel.value = String(s.timer);
    });

    const onDeviceChange = () => { if (stream) refreshDevices(); };
    navigator.mediaDevices?.addEventListener?.('devicechange', onDeviceChange);

    root.addEventListener('sak:unmount', () => {
      mounted = false;
      navigator.mediaDevices?.removeEventListener?.('devicechange', onDeviceChange);
      stop(false);
      clearShot();
    });

    /* ------------------------------- layout ------------------------------ */
    showQuality();
    applyMirror();
    cancelBtn.hidden = true;

    const controlsIdle = h('p', { text: t('cam.idle') });
    const wb = workbench({
      id: 'camera',
      sections: [
        { id: 'camera', label: t('cam.secCamera'), icon: 'camera', body: [controlsIdle, controls,
          field(t('cam.timer'), timerSel, t('cam.timerHint')), mirrorRow] },
        { id: 'export', label: t('wb.sec.export'), icon: 'download', body: [
          field(t('cam.format'), formatSel, t('cam.formatHint')), qualityField] },
        { id: 'shot', label: t('cam.secShot'), icon: 'image', body: [h('div.wb-group-title', { text: t('cam.shotTitle') }), result] },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: [
          h('p', { text: t('cam.intro') }), h('p', { text: t('cam.note') })] },
      ],
      actions: [startBtn, shootBtn, cancelBtn, stopBtn],
      stage,
      bar: status,
    });
    clearShot();
    setRunning(false);
    if (!supported) say(t('cam.errNoApi'), 'danger');
    else say(t('cam.stopped'));
    root.append(wb.el);
  },
};
