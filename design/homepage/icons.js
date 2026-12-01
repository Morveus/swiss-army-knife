/* Icon set for the mockups: one stroke per icon name in the catalogue.
   `SAK_ICON(name)` returns an already-built <svg>, never an HTML string — the
   mockups follow the same rule as the application: no innerHTML.
   Deliberately self-contained: no font and no external resource, the "no data
   sent" promise holds for a mockup too. */
(function () {
  'use strict';
  var NS = 'http://www.w3.org/2000/svg';

  var PATHS = {
    'swiss-cross': 'M10 3h4v7h7v4h-7v7h-4v-7H3v-4h7z',
    clipboard: 'M8 4h8v3H8zM9 5.5H7A1.5 1.5 0 0 0 5.5 7v12A1.5 1.5 0 0 0 7 20.5h10a1.5 1.5 0 0 0 1.5-1.5V7A1.5 1.5 0 0 0 17 5.5h-2',
    archive: 'M3 5.5h18v3.5H3zM5 9v10.5h14V9M10 13h4',
    alert: 'M12 4 2.5 20h19zM12 10v4.5M12 17.5h.01',
    binary: 'M5 5h4v6H5zM5 13h4v6H5zM15 5h4v6h-4zM15 13h4v6h-4z',
    link: 'M9.5 14.5l5-5M10 6.5L11.5 5a4 4 0 015.5 5.5L15.5 12M13.5 17.5L12 19a4 4 0 01-5.5-5.5L8 12',
    code: 'M9 7l-5 5 5 5M15 7l5 5-5 5',
    braces: 'M9.5 4H9a3 3 0 00-3 3v3l-2 2 2 2v3a3 3 0 003 3h.5M14.5 4h.5a3 3 0 013 3v3l2 2-2 2v3a3 3 0 01-3 3h-.5',
    hash: 'M5 9.5h14M5 14.5h14M10 4l-1.5 16M17 4l-1.5 16',
    file: 'M14 3v5h5M19 8v11a2 2 0 01-2 2H7a2 2 0 01-2-2V5a2 2 0 012-2h7z',
    type: 'M4.5 6.5V5h15v1.5M12 5v14M9 19h6',
    smile: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM8.5 14.5a4.5 4.5 0 0 0 7 0M9.2 9.5h.1M14.8 9.5h.1',
    wand: 'M5 19L16 8M13.5 3l.9 2.6 2.6.9-2.6.9-.9 2.6-.9-2.6-2.6-.9 2.6-.9zM19 13l.6 1.7 1.7.6-1.7.6-.6 1.7-.6-1.7-1.7-.6 1.7-.6z',
    sigma: 'M18 5H6.5l6 7-6 7H18',
    ruler: 'M3.5 12.5l9-9 8 8-9 9zM8 8l2 2M11 5l2 2M5 11l2 2',
    activity: 'M3 12h4l3 8 4-16 3 8h4',
    radio: 'M4.9 5.2a10 10 0 000 13.6M19.1 5.2a10 10 0 010 13.6M8.2 8.6a5.5 5.5 0 000 6.8M15.8 8.6a5.5 5.5 0 010 6.8',
    diff: 'M12 4v9M7.5 8.5h9M6.5 19h11',
    filter: 'M3.5 5h17l-6.5 7.5V19l-4 1.5V12.5z',
    activity: 'M3 12h4l3 8 4-16 3 8h4',
    radio: 'M4.9 5.2a10 10 0 000 13.6M19.1 5.2a10 10 0 010 13.6M8.2 8.6a5.5 5.5 0 000 6.8M15.8 8.6a5.5 5.5 0 010 6.8',
    key: 'M15.5 4a4.5 4.5 0 100 9 4.5 4.5 0 000-9zM12.3 11.7L4 20h3v-2.5h2.5V15H12z',
    shield: 'M12 3.2l8 2.8v5.6c0 4.8-3.3 7.9-8 9.2-4.7-1.3-8-4.4-8-9.2V6z',
    'shield-check': 'M12 3.2l8 2.8v5.6c0 4.8-3.3 7.9-8 9.2-4.7-1.3-8-4.4-8-9.2V6zM8.6 12.2l2.4 2.4 4.4-4.8',
    dice: 'M4.5 4.5h15v15h-15z',
    lock: 'M5.5 11h13v9h-13zM8.5 11V8a3.5 3.5 0 017 0v3',
    book: 'M5 5.5A1.5 1.5 0 016.5 4H19v16H6.5A1.5 1.5 0 015 18.5zM19 16H6.5',
    palette: 'M12 3.5a8.5 8.5 0 100 17h1.6a1.9 1.9 0 001.9-1.9 2.6 2.6 0 012.6-2.6 1.9 1.9 0 001.9-1.9A8.5 8.5 0 0012 3.5zM8 10.5h.01M12 7.5h.01M16 10.5h.01',
    qr: 'M4.5 4.5h5v5h-5zM14.5 4.5h5v5h-5zM4.5 14.5h5v5h-5zM14.5 14.5h2v2h-2zM17.5 17.5h2v2h-2z',
    barcode: 'M4 5v14M7 5v14M10 5v10M13 5v14M16 5v10M20 5v14',
    calendar: 'M4.5 6.5h15v13h-15zM8 3.5v4M16 3.5v4M4.5 11h15',
    clock: 'M12 3.5a8.5 8.5 0 100 17 8.5 8.5 0 000-17zM12 7.5V12l3.2 2',
    terminal: 'M5 7l4.5 5L5 17M12.5 17.5h6.5',
    mail: 'M3 7l9 6 9-6M4 5h16a1 1 0 011 1v12a1 1 0 01-1 1H4a1 1 0 01-1-1V6a1 1 0 011-1z',
    globe: 'M12 3a9 9 0 100 18 9 9 0 000-18M3 12h18M12 3c2.5 2.6 3.8 5.7 3.8 9S14.5 18.4 12 21c-2.5-2.6-3.8-5.7-3.8-9S9.5 5.6 12 3z',
    network: 'M12 3.5v4.5M6 20.5v-3a2.5 2.5 0 012.5-2.5h7a2.5 2.5 0 012.5 2.5v3M9.5 8h5v3.5h-5z',
    monitor: 'M4.5 4.5h15a1.5 1.5 0 011.5 1.5v9.5a1.5 1.5 0 01-1.5 1.5h-15A1.5 1.5 0 013 15.5V6a1.5 1.5 0 011.5-1.5zM8 21h8M12 17v4',
    checklist: 'm3.5 7 1.8 1.8L8.8 5M3.5 16.2l1.8 1.8 3.5-3.8M12.5 7.5h8M12.5 17h8',
    percent: 'M19 5L5 19M7.5 5a2.5 2.5 0 100 5 2.5 2.5 0 100-5M16.5 14a2.5 2.5 0 100 5 2.5 2.5 0 100-5',
    calculator: 'M6.5 3.5h11v17h-11zM9 7h6M9 11h.01M12.5 11h.01M16 11h.01M9 14.5h.01M12.5 14.5h.01M16 14.5h.01M9 18h.01M12.5 18h.01M16 18h.01',
    counter: 'M5.5 4.5h13v15h-13zM9 9h6M9 12.5h6M9 16h3',
    timer: 'M12 6a7.5 7.5 0 100 15 7.5 7.5 0 000-15zM9.5 3h5M12 10v3.5l2.5 1.5',
    activity: 'M3 12h4l3 8 4-16 3 8h4',
    eye: 'M2 12s3.8-6.5 10-6.5S22 12 22 12s-3.8 6.5-10 6.5S2 12 2 12zM12 9.2a2.8 2.8 0 100 5.6 2.8 2.8 0 000-5.6z',
    camera: 'M3.5 8h3.4l1.6-2.4h7l1.6 2.4h3.4v11.5h-17zM12 9.6a3.9 3.9 0 100 7.8 3.9 3.9 0 000-7.8z',
    image: 'M5 4.5h14a2 2 0 012 2v11a2 2 0 01-2 2H5a2 2 0 01-2-2v-11a2 2 0 012-2zM3.5 17l5-5 4.5 4.5L16.5 14l4 4M9.6 9.5a1.6 1.6 0 11-3.2 0 1.6 1.6 0 013.2 0z',
    radio: 'M4.9 5.2a10 10 0 000 13.6M19.1 5.2a10 10 0 010 13.6M8.2 8.6a5.5 5.5 0 000 6.8M15.8 8.6a5.5 5.5 0 010 6.8',
    phone: 'M7.5 3.5h9a2 2 0 012 2v13a2 2 0 01-2 2h-9a2 2 0 01-2-2v-13a2 2 0 012-2zM10.5 17.5h3',
    video: 'M4 6.5h11v11H4zM15 10.5l5-2.8v8.6l-5-2.8z',
    compass: 'M12 3a9 9 0 100 18 9 9 0 000-18M15.5 8.5l-2 5-5 2 2-5z',
    keyboard: 'M4 5h16a2 2 0 012 2v10a2 2 0 01-2 2H4a2 2 0 01-2-2V7a2 2 0 012-2zM6 9h.01M10 9h.01M14 9h.01M18 9h.01M6 13h.01M10 13h.01M18 13h.01M9 16h6',
    gamepad: 'M17.5 7h-11a4.5 4.5 0 00-4.4 3.6l-.9 4.6A3.2 3.2 0 004.3 19c1.1 0 2.1-.6 2.7-1.5L8 16h8l1 1.5c.6.9 1.6 1.5 2.7 1.5a3.2 3.2 0 003.1-3.8l-.9-4.6A4.5 4.5 0 0017.5 7M7 11.5v2.5M5.7 12.7h2.6M15.5 11.5h.01M17.5 13.5h.01',
    mic: 'M12 3a3 3 0 00-3 3v4.5a3 3 0 006 0V6a3 3 0 00-3-3zM5.5 11.5a6.5 6.5 0 0013 0M12 18v3.5M8.5 21.5h7',
    speaker: 'M5 2.5h14v19H5zM15.5 15a3.5 3.5 0 10-7 0 3.5 3.5 0 107 0M13.3 7a1.3 1.3 0 10-2.6 0 1.3 1.3 0 102.6 0',
    forward: 'M4 5l10 7-10 7zM19 5v14',
    hand: 'M9 11V4.5a1.5 1.5 0 013 0V10M12 10V6a1.5 1.5 0 013 0v4.5M15 10.5V8a1.5 1.5 0 013 0v6.5a7 7 0 01-7 7h-.6a5 5 0 01-3.8-1.8L4 15.6a1.6 1.6 0 012.3-2.2L9 15.5V11',
    mouse: 'M12 2.5A5.5 5.5 0 0 0 6.5 8v8a5.5 5.5 0 0 0 11 0V8A5.5 5.5 0 0 0 12 2.5M12 6.5v4',
    pen: 'M16.5 3.3a2 2 0 0 1 2.8 0l1.4 1.4a2 2 0 0 1 0 2.8L9.5 19.2l-4.8 1.3 1.3-4.8ZM3 22h18',
    music: 'M9 18V5l11-2v13M6 21a3 3 0 100-6 3 3 0 000 6zM17 19a3 3 0 100-6 3 3 0 000 6z',
    scissors: 'M3.4 6a2.6 2.6 0 105.2 0 2.6 2.6 0 10-5.2 0M3.4 18a2.6 2.6 0 105.2 0 2.6 2.6 0 10-5.2 0M8 7.6L20 18M20 6L8 16.4',
    music: 'M9 18V5l11-2v13M6 15a3 3 0 100 6 3 3 0 000-6M17 13a3 3 0 100 6 3 3 0 000-6',
    image: 'M4.5 5.5h15v13h-15zM4.5 15l4-4 3.5 3.5 3-3 4.5 4.5',
  };

  /* Dots to be drawn on top, thick stroke with round caps: an "h.01" at the
     normal weight gives blobs invisible at 16 px. */
  var DOTS = {
    dice: 'M8.7 8.7h.01M15.3 15.3h.01M12 12h.01',
    image: 'M9 9.5h.01',
    radio: 'M12 12h.01',
  };

  /** @param {string} name @returns {SVGElement} */
  window.SAK_ICON = function (name) {
    var svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.7');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    var path = document.createElementNS(NS, 'path');
    path.setAttribute('d', PATHS[name] || PATHS.hash);
    if (name === 'swiss-cross') { path.setAttribute('fill', 'currentColor'); path.setAttribute('stroke', 'none'); }
    svg.appendChild(path);
    if (DOTS[name]) {
      var dots = document.createElementNS(NS, 'path');
      dots.setAttribute('d', DOTS[name]);
      dots.setAttribute('stroke-width', '2.6');
      svg.appendChild(dots);
    }
    return svg;
  };

  window.SAK_ICON_NAMES = Object.keys(PATHS);
})();
