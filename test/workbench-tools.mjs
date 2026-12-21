// The tools laid out on the shared workbench (js/workbench.js). Each one is
// checked by test/workbench.browser.mjs (no page scroll at four screen sizes)
// and by test/workbench.test.js (it imports the workbench). One line per
// family keeps parallel migrations from colliding.
export const WORKBENCH_TOOLS = [
  // media
  'meme',
  'placeholder',
  'video-split',
  'audio-trim',
  'video-gif',
  'image-convert',
  'signature',
  'photo-mail',
  'conversation',
  'image-crop',
  'media-join',
  'audio-extract',
  'spectrogram',
  'video-cut',
  'watermark',
  'sign-pdf',
  'pdf-split',
  'pdf-merge',
  'pdf-organize',
  'photo-collage',
  'selective-blur',
  'synthid',
  // encoding (base64, html-entities, url and the Text family's slugify share lib/converter.js)
  'base64', 'basen', 'csv', 'data-uri', 'gzip', 'html-entities', 'html-markdown', 'ieee754', 'json',
  'json-diff', 'number-base', 'protobuf', 'roman', 'text-bytes', 'toml', 'url', 'xml', 'yaml',
  // time-sys-av (temps, système, multimédia et hi-fi)
  'bench-compare', 'cron', 'date-calc', 'datetime', 'duration', 'eta', 'timezones',
  'chmod', 'cidr', 'device-info', 'docker-run', 'hexdump', 'ip-range', 'ipv4-convert', 'ipv6', 'mac', 'ula',
  'aspect-ratio', 'projection',
  // crypto
  'hash', 'hmac', 'jwt', 'ssh-key', 'totp', 'bcrypt', 'bip39', 'shamir',
  'aes-crypt', 'file-verify', 'keypair', 'x509', 'pdf-sign',
  // generators
  'password', 'passphrase', 'random-bytes', 'uuid', 'lorem', 'fake-data', 'gitignore',
  // text (slugify gets the workbench through lib/converter.js)
  'ascii-art', 'case-convert', 'diff', 'emoji', 'entropy', 'indent', 'invisible-chars', 'lines', 'markdown', 'mask', 'nato', 'numeronym', 'regex', 'richtext', 'slugify', 'sql-format', 'stylish-text', 'text-stats',
  // web
  'barcode', 'basic-auth', 'bezier-gradient', 'color', 'color-wheel', 'curl-to-fetch',
  'email-normalize', 'favicon', 'har-viewer', 'http-headers', 'link-unwrap', 'meta-tags',
  'palette', 'punycode', 'qrcode', 'qr-read', 'query-env', 'svg-optimize',
  // io
  'camera', 'clipboard-inspect', 'display-test', 'gamepad-test', 'input-latency', 'keyboard-test', 'mic-test',
  'midi-monitor', 'noise-meter', 'pointer-test', 'refresh-rate', 'rtttl', 'sensors', 'speaker-test', 'touch-test',
  // tools
  'calculator', 'cheatsheet', 'id-check', 'percentage', 'phone-number', 'ref-tables',
  'stopwatch', 'tally', 'timer', 'todo', 'unit-convert',
  // boardgames
  'bingo', 'buzzer', 'card-deck', 'card-scoring', 'draw', 'game-picker', 'party-words',
  'scorepad', 'secret-roles', 'secret-vote', 'teams', 'touch-draw', 'turn-clock',
  // math
  'right-triangle', 'area-volume', 'proportion', 'spacing', 'slope', 'number-stats', 'fraction',
  'interest-loan', 'ohm', 'collision', 'cable', 'stairs', 'integers', 'equations', 'bayes',
  'combinatorics', 'sigfigs', 'ab-test', 'circle-arc', 'decibels', 'price-per-unit',
];
