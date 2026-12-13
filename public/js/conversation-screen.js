import { fitLabel, initials, screenSize, viewportOffset, wrapText } from './lib/conversation.js';
import { conversationTheme } from './conversation-themes.js';

const FONTS = {
  apple: '-apple-system, BlinkMacSystemFont, system-ui, sans-serif',
  android: 'Roboto, system-ui, sans-serif',
  system: 'system-ui, sans-serif',
};
const TOP = 126;
const FOOT = 88;
const LINE_HEIGHT = 22;
const GUTTER = 16;
const INSET = 12;

function font(ctx, theme, size, weight = 400) {
  ctx.font = `${weight} ${size}px ${FONTS[theme.font]}`;
}

function label(ctx, text, x, y, maxWidth) {
  ctx.fillText(fitLabel(text, maxWidth, (value) => ctx.measureText(value).width), x, y);
}

function box(ctx, x, y, width, height, radius, fill, stroke) {
  ctx.beginPath();
  ctx.roundRect(x, y, width, height, radius);
  if (fill) { ctx.fillStyle = fill; ctx.fill(); }
  if (stroke) { ctx.strokeStyle = stroke; ctx.stroke(); }
}

function path(ctx, points, color, thickness = 1.5) {
  ctx.beginPath();
  ctx.strokeStyle = color;
  ctx.lineWidth = thickness;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.moveTo(...points[0]);
  for (const point of points.slice(1)) ctx.lineTo(...point);
  ctx.stroke();
  ctx.lineWidth = 1;
}

function dot(ctx, x, y, radius, fill) {
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.fillStyle = fill;
  ctx.fill();
}

function avatar(ctx, person, x, y, size, theme, imageFor) {
  const img = person.image && imageFor(person.image.data);
  const radius = theme.pill ? size / 2 : size * 0.32;
  box(ctx, x, y, size, size, radius, theme.accent);
  if (img) {
    ctx.save();
    ctx.clip();
    const edge = Math.min(img.naturalWidth, img.naturalHeight);
    ctx.drawImage(img, (img.naturalWidth - edge) / 2, (img.naturalHeight - edge) / 2, edge, edge, x, y, size, size);
    ctx.restore();
    return;
  }
  ctx.fillStyle = theme.paper;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  font(ctx, theme, Math.round(size * 0.37), 750);
  label(ctx, initials(person.name) || '•', x + size / 2, y + size / 2, size - 4);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
}

function statusBar(ctx, s, w, theme) {
  ctx.fillStyle = theme.ink;
  font(ctx, theme, 13, 750);
  ctx.fillText(s.clock, 18, 25);
  font(ctx, theme, 10, 650);
  label(ctx, s.carrier, s.clock ? 61 : 18, 25, w - 188);

  const battery = w - 51;
  box(ctx, battery, 15, 29, 13, 4, null, theme.muted);
  box(ctx, battery + 30, 19, 2, 5, 1, theme.muted);
  if (s.battery) box(ctx, battery + 2, 17, 25 * s.battery / 100, 9, 2, theme.accent);
  ctx.fillStyle = theme.muted;
  ctx.textAlign = 'right';
  font(ctx, theme, 10, 650);
  ctx.fillText(`${s.battery}%`, w - 57, 25);
  ctx.textAlign = 'left';
  const networkX = w - 104;
  if (s.network === 'wifi') {
    for (const radius of [5, 9]) {
      ctx.beginPath();
      ctx.strokeStyle = theme.ink;
      ctx.lineWidth = 1.5;
      ctx.arc(networkX, 26, radius, -2.35, -0.79);
      ctx.stroke();
    }
    ctx.lineWidth = 1;
    dot(ctx, networkX, 25.5, 1.2, theme.ink);
  } else {
    ctx.textAlign = 'center';
    ctx.fillText(s.network === 'offline' ? '×' : s.network, networkX, 25);
    ctx.textAlign = 'left';
  }
  for (let i = 0; i < 4; i++) {
    const height = 4 + 3 * i;
    box(ctx, w - 137 + 5 * i, 27 - height, 3, height, 1, i < s.signal ? theme.ink : theme.line);
  }
}

function header(ctx, scene, imageFor) {
  const { state: s, width: w, theme, words, people } = scene;
  ctx.fillStyle = theme.tintedHeader ? theme.surface : theme.paper;
  ctx.fillRect(0, 0, w, TOP);
  statusBar(ctx, s, w, theme);
  const contact = people.get(s.people[1].id);
  const title = s.title || (s.group ? words.group : contact.name);
  const subtitle = s.subtitle || (s.group ? words.people(s.people.length) : words.thread);

  if (theme.header === 'split') {
    box(ctx, 15, 42, w - 30, 70, 18, theme.surface, theme.line);
    avatar(ctx, contact, w - 68, 57, 40, theme, imageFor);
    ctx.fillStyle = theme.muted;
    font(ctx, theme, 10, 700);
    label(ctx, subtitle, 30, 67, w - 112);
    ctx.fillStyle = theme.ink;
    font(ctx, theme, 22, 750);
    label(ctx, title, 30, 94, w - 112);
  } else {
    avatar(ctx, contact, 20, 54, 46, theme, imageFor);
    ctx.fillStyle = theme.ink;
    font(ctx, theme, 22, 750);
    label(ctx, title, 78, 75, w - 141);
    ctx.fillStyle = theme.muted;
    font(ctx, theme, 12, 550);
    label(ctx, subtitle, 79, 94, w - 141);
    box(ctx, w - 49, 61, 29, 29, 9, theme.surface, theme.line);
    for (const dy of [0, 5, 10]) dot(ctx, w - 34.5, 70.5 + dy, 1.3, theme.accent);
  }
  ctx.fillStyle = theme.line;
  ctx.fillRect(0, TOP - 1, w, 1);
}

function wallpaper(ctx, scene) {
  const { theme, width, bodyHeight } = scene;
  ctx.fillStyle = theme.paper;
  ctx.fillRect(0, TOP, width, bodyHeight);
  if (theme.wallpaper === 'wash' || theme.wallpaper === 'orb') {
    const wash = ctx.createRadialGradient(width * 0.86, TOP + 26, 10, width * 0.86, TOP + 26, width * 1.08);
    wash.addColorStop(0, theme.line);
    wash.addColorStop(1, theme.paper);
    ctx.fillStyle = wash;
    ctx.fillRect(0, TOP, width, bodyHeight);
    return;
  }
  if (theme.wallpaper === 'plain') return;
  ctx.save();
  ctx.strokeStyle = theme.accent;
  ctx.globalAlpha = 0.13;
  for (let y = TOP + 16; y < TOP + bodyHeight + 20; y += 44) {
    for (let x = 14; x < width + 20; x += 44) {
      switch (theme.wallpaper) {
        case 'seeds':
          ctx.beginPath();
          ctx.ellipse(x, y, 7, 3, -Math.PI / 4, 0, Math.PI * 2);
          ctx.moveTo(x + 18, y + 15);
          ctx.arc(x + 15, y + 15, 3, 0, Math.PI * 2);
          ctx.stroke();
          break;
        case 'waves':
          ctx.beginPath();
          ctx.moveTo(x - 10, y);
          ctx.quadraticCurveTo(x, y - 10, x + 10, y);
          ctx.quadraticCurveTo(x + 20, y + 10, x + 30, y);
          ctx.stroke();
          break;
        case 'grid':
          path(ctx, [[x - 3, y], [x + 3, y]], theme.accent, 1);
          path(ctx, [[x, y - 3], [x, y + 3]], theme.accent, 1);
          break;
      }
    }
  }
  ctx.restore();
}

function messageLayout(ctx, scene, e) {
  const { theme, width, people, words, state } = scene;
  const outgoing = e.from === state.people[0].id;
  const author = people.get(e.from);
  const name = !outgoing && state.group ? author.name : '';
  const showAvatar = !outgoing || state.group || Boolean(author.image);
  const personWidth = showAvatar ? 36 : 0;
  const maxBubble = Math.min(Math.floor(width * 0.78), 570, width - GUTTER * 2 - personWidth);
  const bodyWidth = maxBubble - INSET * 2;
  const measure = (value) => ctx.measureText(value).width;
  font(ctx, theme, 15);
  const lines = e.text ? wrapText(e.text, bodyWidth, measure) : [];
  const textWidth = Math.max(0, ...lines.map(measure));
  const imageWidth = e.image ? Math.min(bodyWidth, Math.max(96, e.image.width), 250) : 0;
  const imageHeight = e.image ? Math.max(44, Math.min(196, imageWidth * e.image.height / e.image.width)) : 0;
  const receipt = outgoing && e.status !== 'none' ? words.receipts[e.status] : '';
  const meta = [e.time, receipt].filter(Boolean).join('  ·  ');
  font(ctx, theme, 10, 650);
  const metaWidth = measure(meta) + (receipt ? 17 : 0);
  font(ctx, theme, 11, 750);
  const bubbleWidth = Math.min(maxBubble, Math.max(32, textWidth, imageWidth, metaWidth, measure(name)) + INSET * 2);
  const bubbleHeight = 17 + (name ? 18 : 0) + lines.length * LINE_HEIGHT
    + (imageHeight ? imageHeight + (lines.length || meta ? 7 : 0) : 0) + (meta ? 17 : 0);
  return {
    outgoing, showAvatar, author, name, lines, bubbleWidth, bubbleHeight, imageWidth, imageHeight, receipt, meta,
    height: bubbleHeight + (e.reaction ? 23 : 8),
  };
}

/** Measures the thread once, at native size, for both preview and PNG. */
export function layoutScreen(ctx, state, words) {
  const [width, height] = screenSize(state);
  const theme = conversationTheme(state.theme, state.mode);
  const people = new Map(state.people.map((person, i) => [
    person.id, { ...person, name: person.name.trim() || words.unnamed(i + 1) },
  ]));
  const bodyHeight = height - TOP - FOOT;
  const scene = { state, words, width, height, bodyHeight, theme, people, rows: [] };
  let top = 14;
  for (const e of state.entries) {
    const row = e.kind === 'date' ? { height: 39 } : messageLayout(ctx, scene, e);
    scene.rows.push({ ...row, top, entry: e });
    top += row.height;
  }
  if (state.typing) {
    scene.rows.push({ top, height: 48, typing: people.get(state.typing) });
    top += 48;
  }
  scene.overflow = Math.max(0, Math.ceil(top + 6 - bodyHeight));
  return scene;
}

function dateMarker(ctx, text, y, w, theme) {
  if (!text) return;
  const center = w / 2;
  font(ctx, theme, 11, 700);
  const safe = fitLabel(text, w - 82, (value) => ctx.measureText(value).width);
  const half = ctx.measureText(safe).width / 2 + 11;
  path(ctx, [[18, y + 13], [center - half - 6, y + 13]], theme.line, 1);
  path(ctx, [[center + half + 6, y + 13], [w - 18, y + 13]], theme.line, 1);
  box(ctx, center - half, y + 2, half * 2, 22, 11, theme.surface, theme.line);
  ctx.fillStyle = theme.muted;
  ctx.textAlign = 'center';
  ctx.fillText(safe, center, y + 17);
  ctx.textAlign = 'left';
}

function croppedImage(ctx, img, x, y, width, height, fill) {
  box(ctx, x, y, width, height, 8, fill);
  if (!img) return;
  const scale = Math.min(width / img.naturalWidth, height / img.naturalHeight);
  const iw = img.naturalWidth * scale;
  const ih = img.naturalHeight * scale;
  ctx.save();
  ctx.clip();
  ctx.drawImage(img, x + (width - iw) / 2, y + (height - ih) / 2, iw, ih);
  ctx.restore();
}

function message(ctx, scene, row, y, imageFor) {
  const { theme, width } = scene;
  const { entry, outgoing, showAvatar, author, name, bubbleWidth: bw, bubbleHeight: bh, lines } = row;
  const x = outgoing ? width - GUTTER - bw - (showAvatar ? 36 : 0) : GUTTER + 36;
  if (showAvatar) {
    const avatarX = outgoing ? width - GUTTER - 28 : GUTTER;
    avatar(ctx, author, avatarX, y + Math.max(0, bh - 28), 28, theme, imageFor);
  }
  let fill = outgoing ? theme.outgoing : theme.incoming;
  if (outgoing && theme.gradient) {
    fill = ctx.createLinearGradient(x, y + bh, x + bw, y);
    fill.addColorStop(0, theme.gradient);
    fill.addColorStop(1, theme.outgoing);
  }
  const r = theme.radius;
  const radius = outgoing ? [r, r, 5, r] : [r, r, r, 5];
  box(ctx, x, y, bw, bh, radius, fill, theme.outlined && !outgoing ? theme.line : null);
  const ink = outgoing ? theme.sentInk : theme.ink;
  let baseline = y + 9;
  if (name) {
    ctx.fillStyle = theme.accent;
    font(ctx, theme, 11, 750);
    label(ctx, name, x + INSET, baseline + 10, bw - INSET * 2);
    baseline += 18;
  }
  if (entry.image) {
    croppedImage(ctx, imageFor(entry.image.data), x + INSET, baseline, row.imageWidth, row.imageHeight, theme.paper);
    baseline += row.imageHeight + 7;
  }
  font(ctx, theme, 15);
  ctx.fillStyle = ink;
  for (const line of lines) {
    ctx.fillText(line, x + INSET, baseline + 14);
    baseline += LINE_HEIGHT;
  }
  if (row.meta) {
    font(ctx, theme, 10, 650);
    ctx.fillStyle = outgoing ? ink : theme.muted;
    ctx.textAlign = 'right';
    const right = x + bw - INSET;
    label(ctx, row.meta, right - (row.receipt ? 15 : 0), baseline + 12, bw - INSET * 2 - (row.receipt ? 15 : 0));
    ctx.textAlign = 'left';
    if (row.receipt) {
      const cy = baseline + 8;
      path(ctx, [[right - 10, cy], [right - 7, cy + 3], [right - 2, cy - 3]], ink, 1.3);
      if (entry.status !== 'sent') path(ctx, [[right - 4, cy + 3], [right + 1, cy - 3]], ink, 1.3);
    }
  }
  if (entry.reaction) {
    font(ctx, theme, 13, 650);
    const reactionWidth = Math.min(120, Math.max(31, ctx.measureText(entry.reaction).width + 16));
    const rx = outgoing ? x + bw - reactionWidth : x;
    box(ctx, rx, y + bh - 5, reactionWidth, 24, 12, theme.surface, theme.line);
    ctx.fillStyle = theme.ink;
    ctx.textAlign = 'center';
    label(ctx, entry.reaction, rx + reactionWidth / 2, y + bh + 12, reactionWidth - 10);
    ctx.textAlign = 'left';
  }
}

function typing(ctx, scene, person, y, imageFor) {
  const { theme, width, words } = scene;
  avatar(ctx, person, GUTTER, y + 3, 28, theme, imageFor);
  box(ctx, GUTTER + 36, y, width - 2 * GUTTER - 36, 34, 15, theme.incoming, theme.line);
  for (const [i, radius] of [2, 3, 2].entries()) dot(ctx, GUTTER + 51 + i * 7, y + 17, radius, theme.accent);
  font(ctx, theme, 11, 550);
  ctx.fillStyle = theme.muted;
  label(ctx, words.typing(person.name), GUTTER + 76, y + 21, width - 2 * GUTTER - 87);
}

function composer(ctx, scene) {
  const { theme: th, width: w, height, words, state } = scene;
  const top = height - FOOT;
  ctx.fillStyle = th.surface;
  ctx.fillRect(0, top, w, FOOT);
  path(ctx, [[0, top + .5], [w, top + .5]], th.line, 1);
  box(ctx, 16, top + 13, 34, 34, 12, th.paper, th.line);
  path(ctx, [[27, top + 30], [39, top + 30]], th.accent);
  path(ctx, [[33, top + 24], [33, top + 36]], th.accent);
  box(ctx, 59, top + 11, w - 117, 38, th.pill ? 19 : 12, th.paper, th.line);
  ctx.fillStyle = state.draft ? th.ink : th.muted;
  font(ctx, th, 13);
  label(ctx, state.draft || words.compose, 72, top + 35, w - 144);
  box(ctx, w - 49, top + 13, 33, 34, 12, th.accent);
  path(ctx, [[w - 39, top + 30], [w - 27, top + 30], [w - 32, top + 25]], th.paper);
  path(ctx, [[w - 27, top + 30], [w - 32, top + 35]], th.paper);
  ctx.textAlign = 'center';
  ctx.fillStyle = th.muted;
  font(ctx, th, 10, 750);
  ctx.fillText(words.mark, w / 2, top + 65);
  ctx.textAlign = 'left';
  box(ctx, w / 2 - 25, height - 11, 50, 3, 2, th.line);
}

export function paintScreen(canvas, scene, offset, scale, imageFor) {
  const { width, height, theme, bodyHeight } = scene;
  const pixelWidth = Math.round(width * scale);
  const pixelHeight = Math.round(height * scale);
  if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
  if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
  const ctx = canvas.getContext('2d', { alpha: false });
  ctx.setTransform(pixelWidth / width, 0, 0, pixelHeight / height, 0, 0);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.direction = 'ltr';
  ctx.fillStyle = theme.paper;
  ctx.fillRect(0, 0, width, height);
  header(ctx, scene, imageFor);
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, TOP, width, bodyHeight);
  ctx.clip();
  wallpaper(ctx, scene);
  const start = viewportOffset(offset, scene.overflow);
  for (const row of scene.rows) {
    if (row.top + row.height < start) continue;
    if (row.top > start + bodyHeight) break;
    const y = TOP + row.top - start;
    if (row.typing) typing(ctx, scene, row.typing, y, imageFor);
    else if (row.entry.kind === 'date') dateMarker(ctx, row.entry.text, y, width, theme);
    else message(ctx, scene, row, y, imageFor);
  }
  ctx.restore();
  composer(ctx, scene);
}
