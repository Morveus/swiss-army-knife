import { h, field, toast, bytes as fmtBytes, download } from '../ui.js';
import { workbench, wbGroup } from '../workbench.js';
import { store } from '../store.js';
import { t, tn } from '../i18n.js';

const MAX_SIZE = 2 * 1024 * 1024 * 1024;   // 32-bit wasm memory
const WARN_SIZE = 500 * 1024 * 1024;

const fmtDur = (sec) => (sec >= 60
  ? t('vs.durMin', { m: Math.floor(sec / 60), s: String(Math.round(sec % 60)).padStart(2, '0') })
  : t('vs.durSec', { s: Math.round(sec) }));

const safeName = (filename) => (filename.replace(/\.[^.]+$/, '').normalize('NFKD')
  .replace(/[^\w-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'video');

export default {
  id: 'video-split',
  mount(root) {
    const { s } = store('tool.video-split', { segment: 45, shortThreshold: 120 });

    const drop = h('div.wb-empty', { role: 'button', tabindex: '0' },
      h('span.wb-empty-icon', { icon: 'video' }),
      h('strong', { text: t('vs.dropTitle') }),
      h('span.wb-empty-hint', { text: t('vs.dropHint') }));

    const fileInput = h('input', { type: 'file', accept: 'video/*', style: { display: 'none' } });
    const status = h('div.row', { style: { flexWrap: 'wrap' } });
    const bar = h('div', { style: { height: '6px', borderRadius: 'var(--r-pill)', background: 'var(--accent)', width: '0%', transition: 'width 160ms' } });
    const barWrap = h('div', { style: { flex: '1 1 120px', height: '6px', borderRadius: 'var(--r-pill)', background: 'var(--surface-3)', overflow: 'hidden', display: 'none' } }, bar);
    const parts = h('div.grid3');

    const mt = window.crossOriginIsolated === true;
    let ffmpeg = null, log = '', busy = false, urls = [];

    const say = (text, kind = '') => status.replaceChildren(h('span.chip', { class: kind, text }));

    const cleanup = () => { for (const u of urls) URL.revokeObjectURL(u); urls = []; };
    root.addEventListener('sak:unmount', cleanup);

    async function loadEngine() {
      if (ffmpeg) return ffmpeg;
      say(t('vs.loadingEngine'));
      barWrap.style.display = '';
      let FFmpeg, fetchFile;
      try {
        ({ FFmpeg } = await import('/vendor/ffmpeg/index.js'));
        ({ fetchFile } = await import('/vendor/util/index.js'));
      } catch {
        throw new Error(t('vs.engineMissing'));
      }
      const ff = new FFmpeg();
      ff.on('log', ({ message }) => { log += message + '\n'; });
      const base = new URL(mt ? '/vendor/core-mt/' : '/vendor/core/', location.href).href;
      await ff.load({
        // Our own worker, which installs the Trusted Types policy in its realm
        // before handing over to ffmpeg's (see workers/ffmpeg-class-worker.js).
        classWorkerURL: new URL('/js/workers/ffmpeg-class-worker.js', location.href).href,
        coreURL: base + 'ffmpeg-core.js',
        wasmURL: base + 'ffmpeg-core.wasm',
        ...(mt ? { workerURL: base + 'ffmpeg-core.worker.js' } : {}),
      });
      ffmpeg = ff; ffmpeg.fetchFile = fetchFile;
      return ff;
    }

    async function probeDuration(ff) {
      log = '';
      await ff.exec(['-i', 'input']).catch(() => {});   // `-i` alone fails but prints the metadata
      const m = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(log);
      if (!m || !/Stream #\d+:\d+.*: Video/.test(log)) return null;
      const d = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
      return d > 0 ? d : null;
    }

    const cutPoints = (duration) => {
      const seg = Math.max(3, Math.min(600, Number(s.segment) || 45));
      const short = Math.max(seg, Number(s.shortThreshold) || 120);
      if (duration < short) return [duration / 2];
      const pts = [];
      for (let t = seg; t < duration - 0.5; t += seg) pts.push(t);
      return pts;
    };

    async function run(file) {
      if (!file || busy) return;
      if (file.size > MAX_SIZE) { say(t('vs.tooBig', { size: fmtBytes(file.size) }), 'danger'); return; }
      busy = true; cleanup(); parts.replaceChildren(); showParts(false);
      try {
        const ff = await loadEngine();
        say(file.size > WARN_SIZE ? t('vs.readingBig') : t('vs.reading'));
        await ff.writeFile('input', await ffmpeg.fetchFile(file));

        const duration = await probeDuration(ff);
        if (duration === null) { await ff.deleteFile('input').catch(() => {}); say(t('vs.notVideo'), 'danger'); return; }

        const points = cutPoints(duration);
        const times = points.map((t) => t.toFixed(3)).join(',');
        const n = points.length + 1;
        say(t('vs.splitting', { n, engine: mt ? t('vs.multiThread') : t('vs.singleThread') }));

        const onProgress = ({ progress }) => { bar.style.width = `${Math.min(100, Math.max(0, progress * 100))}%`; };
        ff.on('progress', onProgress);
        log = '';
        const code = await ff.exec([
          '-i', 'input', ...(mt ? ['-threads', '4'] : []),
          '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23',
          '-c:a', 'aac', '-b:a', '128k',
          '-force_key_frames', times,
          '-f', 'segment', '-segment_times', times,
          '-reset_timestamps', '1', 'part%03d.mp4',
        ]);
        ff.off('progress', onProgress);
        await ff.deleteFile('input').catch(() => {});
        if (code !== 0) { say(t('vs.failed'), 'danger'); return; }

        const name = safeName(file.name || 'video');
        const out = [];
        for (let i = 0; i < n; i++) {
          const fname = `part${String(i).padStart(3, '0')}.mp4`;
          let data;
          try { data = await ff.readFile(fname); } catch { break; }
          const blob = new Blob([data.buffer], { type: 'video/mp4' });
          const url = URL.createObjectURL(blob); urls.push(url);
          const start = i === 0 ? 0 : points[i - 1];
          const end = i < points.length ? points[i] : duration;
          out.push({ url, blob, size: blob.size, dur: end - start, filename: `${name}-part${String(i + 1).padStart(2, '0')}.mp4` });
          await ff.deleteFile(fname).catch(() => {});
        }
        bar.style.width = '100%';
        say(tn('vs.parts', out.length, { dur: fmtDur(duration) }), 'ok');
        parts.replaceChildren(...out.map((p, i) => h('section.card', {}, h('div.card-body.stack.tight', {},
          h('video', { src: p.url, controls: true, preload: 'metadata', playsinline: true, style: { width: '100%', borderRadius: 'var(--r-md)', background: '#000' } }),
          h('div.row', {}, h('span.chip.accent', { text: `#${i + 1}` }), h('span.chip', { text: fmtDur(p.dur) }), h('span.chip', { text: fmtBytes(p.size) })),
          h('button.btn.sm', { type: 'button', icon: 'download', onclick: () => download(p.filename, p.blob, 'video/mp4') }, t('vs.download')),
        ))));
        showParts(out.length > 0);
      } catch (e) {
        say(e.message || t('vs.error'), 'danger');
      } finally { busy = false; }
    }

    const pick = () => fileInput.click();
    const pickBtn = h('button.btn.primary', { type: 'button', onclick: pick }, h('span', { icon: 'video' }), t('vs.pick'));
    drop.addEventListener('click', pick);
    drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } });
    fileInput.addEventListener('change', () => { run(fileInput.files?.[0]); fileInput.value = ''; });

    const seg = h('input', { type: 'number', min: '3', max: '600', value: String(s.segment) });
    seg.addEventListener('input', () => { s.segment = Number(seg.value) || 45; });
    const short = h('input', { type: 'number', min: '10', max: '3600', value: String(s.shortThreshold) });
    short.addEventListener('input', () => { s.shortThreshold = Number(short.value) || 120; });

    // Before a video: the drop zone fills the work area. After: the parts, scrolling.
    const stageBox = h('div', { style: { position: 'relative', minHeight: '100%' } }, drop, fileInput, parts);
    function showParts(on) {
      drop.style.display = on ? 'none' : '';
      parts.style.display = on ? '' : 'none';
    }
    showParts(false);

    const wb = workbench({
      id: 'video-split',
      sections: [
        { id: 'options', label: t('wb.sec.options'), icon: 'settings', body: h('div.stack', {},
          field(t('vs.segLen'), seg, t('vs.segLenHint')),
          field(t('vs.shortThreshold'), short, t('vs.shortHint'))) },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: h('div.stack', {},
          h('p.wb-note', { text: t('vs.intro') }),
          h('p.wb-note', { text: mt ? t('vs.noteMt') : t('vs.noteSt') })) },
      ],
      actions: pickBtn,
      bar: [status, barWrap],
      stage: stageBox,
      stageScroll: 'scroll',
    });
    const target = wb.stage;
    for (const ev of ['dragenter', 'dragover']) target.addEventListener(ev, (e) => { e.preventDefault(); wb.el.classList.add('is-drop'); });
    for (const ev of ['dragleave', 'drop']) target.addEventListener(ev, (e) => { e.preventDefault(); wb.el.classList.remove('is-drop'); });
    target.addEventListener('drop', (e) => run(e.dataTransfer?.files?.[0]));

    root.append(wb.el);
  },
};
