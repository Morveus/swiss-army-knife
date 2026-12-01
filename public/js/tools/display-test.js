/* Screen panel test: the patterns one looks for when the box is opened, or
   before buying a second-hand monitor — dead pixels, uniformity, banding,
   image retention, sharpness, response.

   Three decisions shape this file.

   Full screen is the mode, not an option. A dead pixel does not show next to
   a sidebar, and a flat colour judged against a page of chrome is judged
   against the chrome. The stage is a fixed overlay that fills the viewport on
   its own, and full screen is asked for on top of it: where the browser
   refuses — an iPhone, a kiosk — the tool still works, it just keeps the
   browser's own bars. Once inside, everything is one key away: space or a
   click for the next pattern, the arrows to walk, Escape to leave, and the
   name of the pattern shown for two seconds then wiped, because a label left
   on a flat colour is the thing the eye ends up looking at.

   The fine patterns are drawn in device pixels. A one-pixel-on-two grid laid
   out in CSS pixels on a panel at 1.5× is not a grid, it is a lie about the
   panel — three device pixels for two lines, resampled by the compositor into
   something in between. The canvas is sized to `width × devicePixelRatio` and
   nothing rescales it, so a line is a line.

   And the burn-in test is opt-in, bounded, and says why. It is the only thing
   in this whole application that can leave a mark on the hardware it runs on:
   a static high-contrast pattern is exactly what ages an OLED unevenly. The
   warning is in the way, the duration is a short list rather than a field,
   and the tool comes back to a flat grey by itself.

   Nothing here measures. The gamut, the gamma and the white point on the
   glass are the profile's business; the tool puts a known code value on the
   screen and leaves the verdict to the eye. Nothing leaves the tab either:
   there is no capture, no upload, no network — only settings are kept. */

import { h, field, toast } from '../ui.js';
import { store } from '../store.js';
import { t } from '../i18n.js';
import { workbench, wbGroup } from '../workbench.js';
import {
  BURN_DURATIONS, CURSOR_IDLE_MS, DEFAULTS, GROUPS, NAME_MS, SEQUENCE, SPEEDS,
  SUBPIXEL_ORDERS, burnPhase, displayFacts, formatClock, keyAction, normalizeSettings,
  patternById, patternKey, patternsOf, quantise, rampLevel, readableInk, stripeColors,
  step, stepSpeed, sweepX,
} from '../lib/display-test.js';

/** The moving square's side, in CSS pixels: big enough to judge a trailing
    edge, small enough that it is never the whole screen. */
const BOX_CSS = 96;

export default {
  id: 'display-test',
  mount(root) {
    const { s, save } = store('tool.display-test', { ...DEFAULTS });
    Object.assign(s, normalizeSettings(s));

    /* -------------------------------- state ------------------------------ */
    let open = false;             // the stage is up
    let current = s.pattern;      // the pattern being shown
    let raf = 0;
    let nameUntil = 0;            // when the pattern's name stops being drawn
    let helpOn = false;
    let infoOn = false;
    let startedAt = 0;            // when the current pattern began, for motion
    let burnAt = 0;               // when the running burn-in test began
    let burning = false;
    let burnDrawn = '';           // the burn-in phase the canvas currently holds
    let burnTimer = 0;
    let cursorTimer = 0;
    let dpr = 1;                  // device pixels per CSS pixel, refreshed on resize
    let wakeLock = null;
    let mounted = true;

    /* --------------------------------- DOM ------------------------------- */
    const canvas = h('canvas.disp-canvas', { 'aria-hidden': 'true' });
    const nameBox = h('div.disp-name', { hidden: true });
    const infoBox = h('div.disp-info', { hidden: true });
    const helpBox = h('div.disp-help', { hidden: true });
    const stage = h('div.disp-stage', {
      role: 'application', tabindex: '-1', hidden: true,
      'aria-label': t('disp.stageLabel'),
    }, canvas, nameBox, infoBox, helpBox);

    /* ------------------------------- geometry ---------------------------- */
    /** The stage's own measurements, refreshed at every resize and at every
        entry into full screen — the size changes the moment the bars go. */
    function facts() {
      const rect = stage.getBoundingClientRect();
      return displayFacts({
        dpr: globalThis.devicePixelRatio,
        cssWidth: rect.width || globalThis.innerWidth || 0,
        cssHeight: rect.height || globalThis.innerHeight || 0,
      });
    }

    function resize() {
      if (!open) return;
      const f = facts();
      dpr = f.dpr;
      // The canvas is never rescaled: the drawing code works in device
      // pixels, which is the whole point of the fine patterns.
      canvas.width = Math.max(1, f.deviceWidth);
      canvas.height = Math.max(1, f.deviceHeight);
      canvas.style.width = `${f.cssWidth}px`;
      canvas.style.height = `${f.cssHeight}px`;
      paintOverlays(f);
    }

    /* ------------------------------- drawing ----------------------------- */
    function ctx() {
      return canvas.getContext('2d', { alpha: false });
    }

    function fill(g, hex) {
      g.fillStyle = hex;
      g.fillRect(0, 0, canvas.width, canvas.height);
    }

    /** A ramp, eight bits or six bits with ordered dithering, drawn pixel by
        pixel in device space: a CSS gradient would be interpolated by the
        browser and the six-bit simulation would mean nothing. */
    function drawGradient(g, axis, bits) {
      const { width, height } = canvas;
      if (axis === 'h') {
        // The ramp depends on x and the dither on x and y modulo four: four
        // rows therefore say everything, and are blitted down the screen. On
        // a 4K panel that is thirty million quantisations not done, and the
        // difference between an instant pattern and a frozen tab.
        const rows = Math.min(4, height);
        const tile = g.createImageData(width, rows);
        for (let y = 0; y < rows; y += 1) {
          for (let x = 0; x < width; x += 1) {
            const level = rampLevel(x, width);
            const v = bits >= 8 ? level : quantise(level, bits, x, y);
            const i = (y * width + x) * 4;
            tile.data[i] = v; tile.data[i + 1] = v; tile.data[i + 2] = v; tile.data[i + 3] = 255;
          }
        }
        for (let y = 0; y < height; y += rows) g.putImageData(tile, 0, y);
        return;
      }
      // Vertically the level is constant along a row, so a row is a four
      // pixel tile repeated — doubled by `copyWithin`, a memory move rather
      // than a loop.
      const row = g.createImageData(width, 1);
      const seed = Math.min(4, width);
      for (let y = 0; y < height; y += 1) {
        const level = rampLevel(y, height);
        for (let x = 0; x < seed; x += 1) {
          const v = bits >= 8 ? level : quantise(level, bits, x, y);
          const i = x * 4;
          row.data[i] = v; row.data[i + 1] = v; row.data[i + 2] = v; row.data[i + 3] = 255;
        }
        let filled = seed;
        while (filled < width) {
          const n = Math.min(filled, width - filled);
          row.data.copyWithin(filled * 4, 0, n * 4);
          filled += n;
        }
        g.putImageData(row, 0, y);
      }
    }

    /** One device pixel on two, in both directions: the grid a scaled panel
        turns into moiré, and a sharp one into a clean mesh. */
    function drawGrid(g) {
      const { width, height } = canvas;
      fill(g, '#000000');
      g.fillStyle = '#ffffff';
      for (let x = 0; x < width; x += 2) g.fillRect(x, 0, 1, height);
      for (let y = 0; y < height; y += 2) g.fillRect(0, y, width, 1);
    }

    /** A one-device-pixel checkerboard. On a panel showing it honestly it is
        a uniform grey at arm's length; anything else — a shimmer, a pattern,
        a colour cast — is scaling or sub-pixel rendering. */
    function drawChecker(g) {
      const { width, height } = canvas;
      // Two rows, then repeated: the pattern has a period of two in both
      // directions, and a full-screen double loop would cost seconds at 4K.
      const rows = Math.min(2, height);
      const tile = g.createImageData(width, rows);
      for (let y = 0; y < rows; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const v = (x + y) % 2 === 0 ? 255 : 0;
          const i = (y * width + x) * 4;
          tile.data[i] = v; tile.data[i + 1] = v; tile.data[i + 2] = v; tile.data[i + 3] = 255;
        }
      }
      for (let y = 0; y < height; y += rows) g.putImageData(tile, 0, y);
    }

    /** The convergence pattern: a coarse white mesh, circles, and corner
        crosses. What is looked for is a coloured fringe along a white line —
        a misconverged projector, a badly sharpened scaler — and whether the
        circles stay round in the corners. */
    function drawConvergence(g) {
      const { width, height } = canvas;
      const cell = Math.max(16, Math.round(64 * dpr));
      fill(g, '#000000');
      g.strokeStyle = '#ffffff';
      g.lineWidth = Math.max(1, Math.round(dpr));
      g.beginPath();
      for (let x = 0; x <= width; x += cell) { g.moveTo(x + 0.5, 0); g.lineTo(x + 0.5, height); }
      for (let y = 0; y <= height; y += cell) { g.moveTo(0, y + 0.5); g.lineTo(width, y + 0.5); }
      g.stroke();

      const cx = width / 2;
      const cy = height / 2;
      const rMax = Math.min(width, height) / 2;
      g.strokeStyle = '#ffffff';
      g.lineWidth = Math.max(1, Math.round(2 * dpr));
      for (const frac of [0.25, 0.5, 0.75, 1]) {
        g.beginPath();
        g.arc(cx, cy, rMax * frac * 0.96, 0, Math.PI * 2);
        g.stroke();
      }
      // The corners: where a panel's geometry and a scaler's filtering give up
      // first, so each gets a cross drawn right into the edge.
      const arm = Math.round(cell * 1.5);
      for (const [x, y] of [[0, 0], [width, 0], [0, height], [width, height]]) {
        g.beginPath();
        g.moveTo(x, y); g.lineTo(x + (x === 0 ? arm : -arm), y);
        g.moveTo(x, y); g.lineTo(x, y + (y === 0 ? arm : -arm));
        g.stroke();
      }
    }

    /** Test text at several sizes, black on white and white on black: the
        second half is where an over-driven panel or a heavy anti-aliasing
        makes thin strokes bloom. */
    function drawText(g) {
      const { width, height } = canvas;
      fill(g, '#ffffff');
      g.fillStyle = '#000000';
      g.fillRect(0, height / 2, width, height / 2);
      const sizes = [8, 10, 12, 14, 18, 24, 36];
      const sample = t('disp.textSample');
      const pad = Math.round(24 * dpr);
      for (const half of [0, 1]) {
        g.fillStyle = half === 0 ? '#000000' : '#ffffff';
        g.textBaseline = 'top';
        g.textAlign = 'left';
        let y = half * (height / 2) + pad;
        for (const size of sizes) {
          const px = Math.round(size * dpr);
          g.font = `${px}px system-ui, sans-serif`;
          g.fillText(`${size}px · ${sample}`, pad, y);
          y += px * 1.6;
          if (y > (half + 1) * (height / 2) - pad) break;
        }
      }
    }

    /** The sub-pixel order, twice: a magnified triplet on the left, and a
        one-device-pixel striping on the right. Which of the two magnified
        blocks matches the colour cast of the fine one tells the system's
        anti-aliasing which way this panel is wired. */
    function drawSubpixel(g, order) {
      const { width, height } = canvas;
      fill(g, '#000000');
      const colors = stripeColors(order);
      const zoomW = Math.round(width * 0.5);
      const stripe = Math.max(8, Math.round(zoomW / 12));
      for (let x = 0; x < zoomW; x += stripe) {
        g.fillStyle = colors[Math.floor(x / stripe) % 3];
        g.fillRect(x, 0, stripe, height);
      }
      // Right half: the same order at the panel's own pitch. It should read
      // as white; the colour it actually takes is the order of the panel.
      const img = g.createImageData(Math.max(1, width - zoomW), 1);
      const data = img.data;
      const rgb = colors.map((c) => [
        parseInt(c.slice(1, 3), 16), parseInt(c.slice(3, 5), 16), parseInt(c.slice(5, 7), 16),
      ]);
      for (let x = 0; x < img.width; x += 1) {
        const [r, gg, b] = rgb[x % 3];
        const i = x * 4;
        data[i] = r; data[i + 1] = gg; data[i + 2] = b; data[i + 3] = 255;
      }
      // One row, repeated: the striping is constant down the screen.
      for (let y = 0; y < height; y += 1) g.putImageData(img, zoomW, y);
      g.fillStyle = '#ffffff';
      g.font = `${Math.round(14 * dpr)}px system-ui, sans-serif`;
      g.textBaseline = 'bottom';
      g.textAlign = 'left';
      g.fillText(t('disp.subpixelOrder', { order: order.toUpperCase() }), Math.round(16 * dpr), height - Math.round(16 * dpr));
    }

    /** The moving square: one in motion, two still, on a mid grey. The still
        ones are the reference — a trail is only a trail against an edge one
        knows to be clean. */
    function drawMotion(g, elapsed) {
      const { width, height } = canvas;
      fill(g, '#808080');
      const box = Math.round(BOX_CSS * dpr);
      const x = sweepX({ elapsed, speed: s.speed * dpr, width, size: box });
      g.fillStyle = '#ffffff';
      g.fillRect(Math.round(x), Math.round(height * 0.25 - box / 2), box, box);
      g.fillStyle = '#000000';
      g.fillRect(Math.round(x), Math.round(height * 0.6 - box / 2), box, box);
      // Static references, so the eye has a clean edge to compare against.
      g.fillStyle = '#ffffff';
      g.fillRect(Math.round(width * 0.25), Math.round(height * 0.85 - box / 2), box, box);
      g.fillStyle = '#000000';
      g.fillRect(Math.round(width * 0.6), Math.round(height * 0.85 - box / 2), box, box);
    }

    /** The burn-in pattern: coarse black and white blocks, the hardest thing
        to ask of a panel and the fastest way to reveal — or create — a ghost. */
    function drawBurnPattern(g) {
      const { width, height } = canvas;
      const cell = Math.max(32, Math.round(120 * dpr));
      fill(g, '#000000');
      g.fillStyle = '#ffffff';
      for (let y = 0, ry = 0; y < height; y += cell, ry += 1) {
        for (let x = 0, rx = 0; x < width; x += cell, rx += 1) {
          if ((rx + ry) % 2 === 0) g.fillRect(x, y, cell, cell);
        }
      }
    }

    function draw(now) {
      raf = 0;
      if (!open || !mounted) return;
      const g = ctx();
      if (!g) return;
      const pattern = patternById(current);
      let animating = false;

      if (burning) {
        // Painted once per phase, not once per frame: a static pattern held
        // for five minutes has no reason to be redrawn eighteen thousand
        // times, and the countdown is a text node on a quarter-second timer.
        const ph = burnPhase(now - burnAt, s.burnSeconds);
        if (ph.phase === 'pattern') drawBurnPattern(g); else fill(g, '#808080');
        burnDrawn = ph.phase;
        paintBurnClock(ph);
      } else if (!pattern) {
        fill(g, '#000000');
      } else if (pattern.kind === 'solid') {
        fill(g, pattern.hex);
      } else if (pattern.kind === 'gradient') {
        drawGradient(g, pattern.axis, pattern.bits);
      } else if (pattern.kind === 'grid') {
        drawGrid(g);
      } else if (pattern.kind === 'checker') {
        drawChecker(g);
      } else if (pattern.kind === 'convergence') {
        drawConvergence(g);
      } else if (pattern.kind === 'text') {
        drawText(g);
      } else if (pattern.kind === 'subpixel') {
        drawSubpixel(g, s.order);
      } else if (pattern.kind === 'motion') {
        drawMotion(g, now - startedAt);
        animating = true;
      }

      if (now >= nameUntil && !nameBox.hidden) nameBox.hidden = true;
      // A still pattern is drawn once; only the moving ones and the burn-in
      // countdown keep asking for frames.
      if (animating || now < nameUntil) raf = requestAnimationFrame(draw);
    }

    function invalidate() {
      if (!open || raf) return;
      raf = requestAnimationFrame(draw);
    }

    /* ------------------------------- overlays ---------------------------- */
    function paintOverlays(f = facts()) {
      // `replaceChildren` is not `h()`: a `null` slipped in would be drawn as
      // the four letters of the word, over the pattern.
      const lines = [
        h('div', { text: t('disp.infoDpr', { dpr: String(f.dpr) }) }),
        h('div', { text: t('disp.infoCss', { w: f.cssWidth, h: f.cssHeight }) }),
        h('div', { text: t('disp.infoDevice', { w: f.deviceWidth, h: f.deviceHeight }) }),
      ];
      if (f.fractional) lines.push(h('div.warn', { text: t('disp.infoFractional') }));
      else if (f.scaled) lines.push(h('div.warn', { text: t('disp.infoScaled') }));
      infoBox.replaceChildren(...lines);
    }

    function paintBurnClock(ph) {
      const label = ph.phase === 'pattern'
        ? t('disp.burnRemaining', { clock: formatClock(ph.remaining) })
        : t('disp.burnRest');
      nameBox.textContent = label;
      nameBox.style.color = '#ffffff';
      nameBox.style.background = 'rgba(0,0,0,.55)';
      nameBox.hidden = false;
    }

    /** The name of the pattern, shown for two seconds over the pattern
        itself — hence the ink chosen against the background rather than a
        fixed colour, and hence the wiping. */
    function announce() {
      const pattern = patternById(current);
      const index = SEQUENCE.indexOf(current);
      const label = t(patternKey(current));
      nameBox.textContent = index >= 0
        ? `${label}  ·  ${index + 1}/${SEQUENCE.length}`
        : label;
      const bg = pattern && pattern.kind === 'solid' ? pattern.hex : '#000000';
      nameBox.style.color = readableInk(bg);
      nameBox.style.background = 'transparent';
      nameBox.hidden = false;
      nameUntil = performance.now() + NAME_MS;
    }

    function buildHelp() {
      const rows = [
        ['disp.keySpace', 'disp.keySpaceDo'],
        ['disp.keyArrows', 'disp.keyArrowsDo'],
        ['disp.keyHome', 'disp.keyHomeDo'],
        ['disp.keySpeed', 'disp.keySpeedDo'],
        ['disp.keyInfo', 'disp.keyInfoDo'],
        ['disp.keyHelp', 'disp.keyHelpDo'],
        ['disp.keyEsc', 'disp.keyEscDo'],
      ];
      helpBox.replaceChildren(
        h('h2', { text: t('disp.helpTitle') }),
        h('dl.disp-keys', {}, ...rows.flatMap(([k, v]) => [
          h('dt', { text: t(k) }), h('dd', { text: t(v) }),
        ])),
        h('p', { text: t('disp.helpNote') }),
      );
    }

    /* ------------------------------ navigation --------------------------- */
    function show(id, { announceIt = true } = {}) {
      if (!patternById(id)) return;
      current = id;
      s.pattern = id;
      save();
      startedAt = performance.now();
      if (announceIt) announce(); else nameBox.hidden = true;
      invalidate();
      syncList();
    }

    function go(delta) {
      if (burning) { stopBurn(); return; }
      show(step(current, delta));
    }

    /* -------------------------------- cursor ----------------------------- */
    function wakeCursor() {
      stage.dataset.idle = '';
      if (cursorTimer) clearTimeout(cursorTimer);
      cursorTimer = setTimeout(() => { if (open) stage.dataset.idle = '1'; }, CURSOR_IDLE_MS);
    }

    /* ------------------------------ wake lock ---------------------------- */
    /* A burn-in test is minutes of an untouched keyboard, which is exactly
       when the system locks the screen — and a screen that locks mid-test
       gives an answer to a question nobody asked. The lock is requested only
       for that test, and only if the setting allows it. */
    async function takeWakeLock() {
      if (!s.wakeLock || wakeLock || !navigator.wakeLock?.request) return;
      try { wakeLock = await navigator.wakeLock.request('screen'); } catch { wakeLock = null; }
    }

    function dropWakeLock() {
      const held = wakeLock;
      wakeLock = null;
      try { held?.release(); } catch { /* already gone */ }
    }

    /* -------------------------------- burn-in ---------------------------- */
    function startBurn() {
      if (!s.burnAck) { toast(t('disp.burnNeedsAck'), 'err'); return; }
      burning = true;
      burnDrawn = '';
      burnAt = performance.now();
      openStage('burn-in', { announceIt: false });
      takeWakeLock();
      if (burnTimer) clearInterval(burnTimer);
      burnTimer = setInterval(tickBurn, 250);
    }

    /** The countdown, and the one repaint that matters: the moment the
        pattern gives way to the flat grey. */
    function tickBurn() {
      if (!burning || !open) return;
      const ph = burnPhase(performance.now() - burnAt, s.burnSeconds);
      if (ph.phase !== burnDrawn) invalidate(); else paintBurnClock(ph);
    }

    function stopBurn() {
      burning = false;
      burnDrawn = '';
      if (burnTimer) { clearInterval(burnTimer); burnTimer = 0; }
      dropWakeLock();
      show(SEQUENCE[0]);
    }

    /* --------------------------------- stage ----------------------------- */
    function openStage(id, opts = {}) {
      const wasOpen = open;
      open = true;
      stage.hidden = false;
      document.body.classList.add('disp-open');
      if (!wasOpen) {
        globalThis.addEventListener('resize', onResize);
        document.addEventListener('keydown', onKey, true);
      }
      // The opt-in pattern is only ever reached through its own button, and
      // that button sets `burning` first: a stored `burn-in` — the tool was
      // left during a test — must not come back as a plain pattern.
      const wanted = patternById(id);
      current = wanted && (!wanted.optIn || burning) ? id : SEQUENCE[0];
      resize();
      show(current, opts);
      wakeCursor();
      stage.focus?.();
      // Full screen is asked for on top of the overlay, never instead of it:
      // a refusal costs the browser's bars, not the tool.
      if (!document.fullscreenElement && stage.requestFullscreen) {
        Promise.resolve(stage.requestFullscreen()).catch(() => { /* the overlay is enough */ });
      }
    }

    function closeStage() {
      if (!open) return;
      open = false;
      burning = false;
      burnDrawn = '';
      if (burnTimer) { clearInterval(burnTimer); burnTimer = 0; }
      helpOn = false;
      infoOn = false;
      helpBox.hidden = true;
      infoBox.hidden = true;
      nameBox.hidden = true;
      stage.hidden = true;
      stage.dataset.idle = '';
      document.body.classList.remove('disp-open');
      globalThis.removeEventListener('resize', onResize);
      document.removeEventListener('keydown', onKey, true);
      if (cursorTimer) { clearTimeout(cursorTimer); cursorTimer = 0; }
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
      dropWakeLock();
      if (document.fullscreenElement === stage) document.exitFullscreen?.();
      syncList();
    }

    /* ------------------------------- handlers ---------------------------- */
    const onResize = () => resize();

    function onKey(ev) {
      if (!open) return;
      const action = keyAction(ev.key, ev);
      if (!action) return;
      ev.preventDefault();
      ev.stopPropagation();
      wakeCursor();
      if (helpOn && action !== 'help' && action !== 'exit') { helpOn = false; helpBox.hidden = true; return; }
      switch (action) {
        case 'next': go(1); break;
        case 'prev': go(-1); break;
        case 'first': if (burning) stopBurn(); else show(SEQUENCE[0]); break;
        case 'last': if (burning) stopBurn(); else show(SEQUENCE[SEQUENCE.length - 1]); break;
        case 'faster': case 'slower': {
          s.speed = stepSpeed(s.speed, action === 'faster' ? 1 : -1);
          save();
          speedSel.value = String(s.speed);
          if (current === 'motion') { nameBox.textContent = t('disp.speedNow', { n: s.speed }); nameBox.hidden = false; nameUntil = performance.now() + NAME_MS; }
          invalidate();
          break;
        }
        case 'info': infoOn = !infoOn; infoBox.hidden = !infoOn; if (infoOn) paintOverlays(); break;
        case 'help': helpOn = !helpOn; helpBox.hidden = !helpOn; break;
        case 'exit': if (helpOn) { helpOn = false; helpBox.hidden = true; } else closeStage(); break;
        default: break;
      }
    }

    stage.addEventListener('pointerdown', (ev) => {
      if (!open) return;
      wakeCursor();
      if (helpOn) { helpOn = false; helpBox.hidden = true; return; }
      // The right button walks back, which is the one gesture a mouse offers
      // without moving the hand off the screen.
      go(ev.button === 2 ? -1 : 1);
    });
    stage.addEventListener('contextmenu', (ev) => { if (open) ev.preventDefault(); });
    stage.addEventListener('pointermove', () => { if (open) wakeCursor(); });

    /* The system can leave full screen on its own — a lock screen, a
       notification, F11, the Escape the browser swallows before the page sees
       it. Whatever the cause, the stage goes with it rather than staying up
       as an overlay nobody asked for. */
    const onFsChange = () => {
      if (open && !document.fullscreenElement) closeStage();
    };
    document.addEventListener('fullscreenchange', onFsChange);

    /* A screen that locks releases the wake lock for good; a test still
       running when the tab comes back needs it asked for again. */
    const onVisible = () => {
      if (document.visibilityState === 'visible' && burning) takeWakeLock();
    };
    document.addEventListener('visibilitychange', onVisible);

    /* -------------------------------- unmount ---------------------------- */
    root.addEventListener('sak:unmount', () => {
      mounted = false;
      closeStage();
      document.removeEventListener('fullscreenchange', onFsChange);
      document.removeEventListener('visibilitychange', onVisible);
      stage.remove();
    });

    /* --------------------------------- page ------------------------------ */
    const f0 = facts();
    const factsBox = h('div.row.disp-facts', {},
      h('span.chip', { text: t('disp.factDpr', { dpr: String(f0.dpr) }) }),
      h('span.chip', { text: t('disp.factCss', { w: f0.cssWidth, h: f0.cssHeight }) }),
      h('span.chip', { text: t('disp.factDevice', { w: f0.deviceWidth, h: f0.deviceHeight }) }),
      f0.fractional
        ? h('span.chip.warn', { text: t('disp.factFractional') })
        : (f0.scaled ? h('span.chip.warn', { text: t('disp.factScaled') }) : h('span.chip.ok', { text: t('disp.factNative') })),
    );

    const buttons = new Map();
    function syncList() {
      for (const [id, btn] of buttons) {
        btn.setAttribute('aria-current', open && id === current ? 'true' : 'false');
      }
    }

    const groupBoxes = GROUPS.filter((g) => g !== 'burn').map((group) => h('div.stack.tight', {},
      h('h3.disp-group', { text: t(`disp.group.${group}`) }),
      h('p.disp-groupHint', { text: t(`disp.groupHint.${group}`) }),
      h('div.disp-chips', {}, ...patternsOf(group).map((p) => {
        const btn = h('button.btn.ghost.disp-pick', {
          type: 'button', 'aria-current': 'false',
          onclick: () => openStage(p.id),
        }, t(patternKey(p.id)));
        if (p.kind === 'solid') btn.prepend(h('span.disp-swatch', { style: { background: p.hex } }));
        buttons.set(p.id, btn);
        return btn;
      })),
    ));

    const speedSel = h('select', { 'aria-label': t('disp.speed'), onchange: (e) => { s.speed = stepSpeed(Number(e.target.value), 0); save(); invalidate(); } },
      ...SPEEDS.map((v) => h('option', { value: String(v), selected: s.speed === v, text: t('disp.speedOption', { n: v }) })));

    const orderSel = h('select', { 'aria-label': t('disp.order'), onchange: (e) => { s.order = SUBPIXEL_ORDERS.includes(e.target.value) ? e.target.value : 'rgb'; save(); invalidate(); } },
      ...SUBPIXEL_ORDERS.map((v) => h('option', { value: v, selected: s.order === v, text: v.toUpperCase() })));

    const burnSel = h('select', { 'aria-label': t('disp.burnDuration'), onchange: (e) => { s.burnSeconds = Number(e.target.value); save(); } },
      ...BURN_DURATIONS.map((v) => h('option', {
        value: String(v), selected: s.burnSeconds === v,
        text: t('disp.burnOption', { clock: formatClock(v * 1000) }),
      })));

    const burnBtn = h('button.btn', { type: 'button', icon: 'monitor', disabled: !s.burnAck, onclick: () => startBurn() }, t('disp.burnStart'));

    const ackBox = h('input', {
      type: 'checkbox', checked: s.burnAck,
      onchange: (e) => { s.burnAck = e.target.checked === true; save(); burnBtn.disabled = !s.burnAck; },
    });

    const wakeBox = h('input', {
      type: 'checkbox', checked: s.wakeLock,
      onchange: (e) => { s.wakeLock = e.target.checked === true; save(); },
    });

    const wb = workbench({
      id: 'display-test',
      sections: [
        { id: 'options', label: t('wb.sec.options'), icon: 'settings', body: [h('div.wb-group-title', { text: t('disp.optionsTitle') }), 
          field(t('disp.speed'), speedSel, t('disp.speedHint')),
          field(t('disp.order'), orderSel, t('disp.orderHint'))] },
        { id: 'burn', label: t('disp.secBurn'), icon: 'alert', body: [h('div.wb-group-title', { text: t('disp.burnTitle') }), 
          h('p.disp-warn', { text: t('disp.burnWarn') }),
          h('p', { text: t('disp.burnHow') }),
          h('label.switch', {}, ackBox, h('span.track', {}, h('span.thumb')), h('span', { text: t('disp.burnAck') })),
          h('label.switch', {}, wakeBox, h('span.track', {}, h('span.thumb')), h('span', { text: t('disp.wakeLock') })),
          field(t('disp.burnDuration'), burnSel, t('disp.burnDurationHint')),
          h('div.row', {}, burnBtn)] },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: [
          h('p', { text: t('disp.intro') }),
          h('p', { text: t('disp.noMeasure') }),
          h('p', { text: t('disp.startHint') }),
          h('p', { text: t('disp.note') })] },
      ],
      actions: h('button.btn.primary', { type: 'button', icon: 'monitor', onclick: () => openStage(current) }, t('disp.start')),
      stage: h('div.stack', {}, h('div.wb-group-title', { text: t('disp.patternsTitle') }), ...groupBoxes.map((box) => wbGroup(null, box))),
      stageScroll: 'scroll',
      bar: factsBox,
    });
    root.append(wb.el, stage);

    buildHelp();
    syncList();
  },
};
