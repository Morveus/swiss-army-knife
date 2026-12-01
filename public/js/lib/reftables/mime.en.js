/* Common MIME types, English. Pure data: no code here, only JSON behind an
   `export default` (see `lib/reftables.js`).

   Both directions in one table: the search runs over the whole row, so typing
   `.webp` finds `image/webp` and typing `image/webp` finds `.webp`. */

export default {
  "table": "mime",
  "lang": "en",
  "groups": [
    {
      "id": "text",
      "rows": [
        { "id": "text-plain", "type": "text/plain", "ext": ".txt .log .text", "what": "Plain text. Always say the charset: `; charset=utf-8`." },
        { "id": "text-html", "type": "text/html", "ext": ".html .htm", "what": "An HTML document, parsed and executed by the browser." },
        { "id": "text-css", "type": "text/css", "ext": ".css", "what": "A style sheet. Refused by browsers under any other type." },
        { "id": "text-javascript", "type": "text/javascript", "ext": ".js .mjs", "what": "JavaScript. The only registered type since RFC 9239; `application/javascript` is obsolete." },
        { "id": "text-csv", "type": "text/csv", "ext": ".csv", "what": "Comma-separated values, one record per line." },
        { "id": "text-markdown", "type": "text/markdown", "ext": ".md .markdown", "what": "Markdown source, served as text and not rendered." },
        { "id": "text-calendar", "type": "text/calendar", "ext": ".ics", "what": "An iCalendar event or agenda." },
        { "id": "text-vcard", "type": "text/vcard", "ext": ".vcf", "what": "A contact card." },
        { "id": "text-event-stream", "type": "text/event-stream", "ext": "-", "what": "Server-sent events: a stream kept open, read by `EventSource`." }
      ]
    },
    {
      "id": "image",
      "rows": [
        { "id": "image-png", "type": "image/png", "ext": ".png", "what": "Lossless raster with alpha channel." },
        { "id": "image-jpeg", "type": "image/jpeg", "ext": ".jpg .jpeg .jfif", "what": "Lossy raster, no transparency." },
        { "id": "image-gif", "type": "image/gif", "ext": ".gif", "what": "256 colours, animation, binary transparency." },
        { "id": "image-webp", "type": "image/webp", "ext": ".webp", "what": "Lossy or lossless, alpha and animation. Universally supported today." },
        { "id": "image-avif", "type": "image/avif", "ext": ".avif", "what": "AV1-based still image: smaller than WebP, slower to encode." },
        { "id": "image-svg", "type": "image/svg+xml", "ext": ".svg", "what": "Vector XML. Executes scripts when opened as a document: never serve an untrusted one from your own origin." },
        { "id": "image-x-icon", "type": "image/x-icon", "ext": ".ico", "what": "The historical favicon container. `image/vnd.microsoft.icon` is the registered name." },
        { "id": "image-bmp", "type": "image/bmp", "ext": ".bmp", "what": "Uncompressed Windows raster." },
        { "id": "image-tiff", "type": "image/tiff", "ext": ".tif .tiff", "what": "Print and scanning raster, multi-page." },
        { "id": "image-heic", "type": "image/heic", "ext": ".heic .heif", "what": "The iPhone photo container, HEVC-coded." }
      ]
    },
    {
      "id": "media",
      "rows": [
        { "id": "audio-mpeg", "type": "audio/mpeg", "ext": ".mp3", "what": "MP3 audio. Note the type does not say `audio/mp3`." },
        { "id": "audio-wav", "type": "audio/wav", "ext": ".wav", "what": "Uncompressed PCM audio." },
        { "id": "audio-ogg", "type": "audio/ogg", "ext": ".ogg .oga .opus", "what": "Ogg container, usually Vorbis or Opus." },
        { "id": "audio-flac", "type": "audio/flac", "ext": ".flac", "what": "Lossless compressed audio." },
        { "id": "audio-mp4", "type": "audio/mp4", "ext": ".m4a .aac", "what": "AAC audio inside an MP4 container." },
        { "id": "audio-webm", "type": "audio/webm", "ext": ".weba", "what": "WebM container, audio only: what `MediaRecorder` produces." },
        { "id": "video-mp4", "type": "video/mp4", "ext": ".mp4 .m4v", "what": "The default video container: H.264 or H.265, AAC audio." },
        { "id": "video-webm", "type": "video/webm", "ext": ".webm", "what": "VP8/VP9/AV1 with Vorbis or Opus, open container." },
        { "id": "video-ogg", "type": "video/ogg", "ext": ".ogv", "what": "Ogg container carrying Theora video." },
        { "id": "video-quicktime", "type": "video/quicktime", "ext": ".mov", "what": "The QuickTime container, close cousin of MP4." },
        { "id": "video-mp2t", "type": "video/mp2t", "ext": ".ts", "what": "MPEG transport stream: the segments of an HLS playlist." },
        { "id": "app-mpegurl", "type": "application/vnd.apple.mpegurl", "ext": ".m3u8", "what": "An HLS playlist listing the segments to fetch." }
      ]
    },
    {
      "id": "data",
      "rows": [
        { "id": "app-json", "type": "application/json", "ext": ".json", "what": "JSON. Always UTF-8; the type takes no charset parameter." },
        { "id": "app-ld-json", "type": "application/ld+json", "ext": ".jsonld", "what": "JSON-LD: linked data, the usual carrier for schema.org." },
        { "id": "app-ndjson", "type": "application/x-ndjson", "ext": ".ndjson .jsonl", "what": "One JSON document per line, for streaming." },
        { "id": "app-xml", "type": "application/xml", "ext": ".xml", "what": "XML meant for a machine. `text/xml` is the human-facing variant." },
        { "id": "app-yaml", "type": "application/yaml", "ext": ".yaml .yml", "what": "YAML, registered by RFC 9512." },
        { "id": "app-toml", "type": "application/toml", "ext": ".toml", "what": "TOML configuration." },
        { "id": "app-atom", "type": "application/atom+xml", "ext": ".atom", "what": "An Atom feed." },
        { "id": "app-rss", "type": "application/rss+xml", "ext": ".rss", "what": "An RSS feed." },
        { "id": "app-wasm", "type": "application/wasm", "ext": ".wasm", "what": "WebAssembly. Required for streaming compilation to work." },
        { "id": "app-manifest", "type": "application/manifest+json", "ext": ".webmanifest", "what": "The web application manifest." }
      ]
    },
    {
      "id": "documents",
      "rows": [
        { "id": "app-pdf", "type": "application/pdf", "ext": ".pdf", "what": "A PDF document." },
        { "id": "app-zip", "type": "application/zip", "ext": ".zip", "what": "A ZIP archive." },
        { "id": "app-gzip", "type": "application/gzip", "ext": ".gz", "what": "A gzip stream. As transfer encoding it is `Content-Encoding: gzip`." },
        { "id": "app-tar", "type": "application/x-tar", "ext": ".tar", "what": "A tar archive, uncompressed." },
        { "id": "app-7z", "type": "application/x-7z-compressed", "ext": ".7z", "what": "A 7-Zip archive." },
        { "id": "app-docx", "type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "ext": ".docx", "what": "A Word document, OOXML." },
        { "id": "app-xlsx", "type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "ext": ".xlsx", "what": "An Excel workbook, OOXML." },
        { "id": "app-pptx", "type": "application/vnd.openxmlformats-officedocument.presentationml.presentation", "ext": ".pptx", "what": "A PowerPoint deck, OOXML." },
        { "id": "app-odt", "type": "application/vnd.oasis.opendocument.text", "ext": ".odt", "what": "An OpenDocument text file." },
        { "id": "app-sqlite", "type": "application/vnd.sqlite3", "ext": ".sqlite .db", "what": "An SQLite database file." },
        { "id": "app-octet-stream", "type": "application/octet-stream", "ext": "-", "what": "Unknown bytes. The default for a download the browser must not interpret." }
      ]
    },
    {
      "id": "forms",
      "rows": [
        { "id": "app-form-urlencoded", "type": "application/x-www-form-urlencoded", "ext": "-", "what": "A form encoded like a query string. The default of an HTML form." },
        { "id": "multipart-form-data", "type": "multipart/form-data", "ext": "-", "what": "A form with files, split into parts by a boundary." },
        { "id": "multipart-byteranges", "type": "multipart/byteranges", "ext": "-", "what": "Several byte ranges in one 206 response." },
        { "id": "app-problem-json", "type": "application/problem+json", "ext": "-", "what": "An HTTP error described in a structured way, RFC 9457." }
      ]
    },
    {
      "id": "fonts",
      "rows": [
        { "id": "font-woff2", "type": "font/woff2", "ext": ".woff2", "what": "The web font format to use. Brotli-compressed." },
        { "id": "font-woff", "type": "font/woff", "ext": ".woff", "what": "The previous generation, kept for very old clients." },
        { "id": "font-ttf", "type": "font/ttf", "ext": ".ttf", "what": "TrueType, uncompressed: heavy on the web." },
        { "id": "font-otf", "type": "font/otf", "ext": ".otf", "what": "OpenType, uncompressed." }
      ]
    }
  ]
};
