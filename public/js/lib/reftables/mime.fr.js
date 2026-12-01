/* Types MIME courants, français. Données pures : aucun code ici, seulement du
   JSON derrière un `export default` (voir `lib/reftables.js`).

   Les deux sens dans une seule table : la recherche porte sur la ligne
   entière, donc taper `.webp` trouve `image/webp` et taper `image/webp`
   trouve `.webp`. */

export default {
  "table": "mime",
  "lang": "fr",
  "groups": [
    {
      "id": "text",
      "rows": [
        { "id": "text-plain", "type": "text/plain", "ext": ".txt .log .text", "what": "Texte brut. Toujours préciser le jeu de caractères : `; charset=utf-8`." },
        { "id": "text-html", "type": "text/html", "ext": ".html .htm", "what": "Un document HTML, analysé et exécuté par le navigateur." },
        { "id": "text-css", "type": "text/css", "ext": ".css", "what": "Une feuille de style. Refusée par les navigateurs sous tout autre type." },
        { "id": "text-javascript", "type": "text/javascript", "ext": ".js .mjs", "what": "JavaScript. Seul type enregistré depuis la RFC 9239 ; `application/javascript` est obsolète." },
        { "id": "text-csv", "type": "text/csv", "ext": ".csv", "what": "Valeurs séparées par des virgules, un enregistrement par ligne." },
        { "id": "text-markdown", "type": "text/markdown", "ext": ".md .markdown", "what": "Source Markdown, servie comme du texte et non rendue." },
        { "id": "text-calendar", "type": "text/calendar", "ext": ".ics", "what": "Un événement ou un agenda iCalendar." },
        { "id": "text-vcard", "type": "text/vcard", "ext": ".vcf", "what": "Une fiche de contact." },
        { "id": "text-event-stream", "type": "text/event-stream", "ext": "-", "what": "Événements envoyés par le serveur : un flux maintenu ouvert, lu par `EventSource`." }
      ]
    },
    {
      "id": "image",
      "rows": [
        { "id": "image-png", "type": "image/png", "ext": ".png", "what": "Matriciel sans perte, avec canal alpha." },
        { "id": "image-jpeg", "type": "image/jpeg", "ext": ".jpg .jpeg .jfif", "what": "Matriciel avec perte, sans transparence." },
        { "id": "image-gif", "type": "image/gif", "ext": ".gif", "what": "256 couleurs, animation, transparence binaire." },
        { "id": "image-webp", "type": "image/webp", "ext": ".webp", "what": "Avec ou sans perte, alpha et animation. Universellement pris en charge aujourd'hui." },
        { "id": "image-avif", "type": "image/avif", "ext": ".avif", "what": "Image fixe fondée sur AV1 : plus petite que WebP, plus lente à encoder." },
        { "id": "image-svg", "type": "image/svg+xml", "ext": ".svg", "what": "Vectoriel XML. Exécute des scripts ouvert comme document : ne jamais en servir un non fiable depuis son propre domaine." },
        { "id": "image-x-icon", "type": "image/x-icon", "ext": ".ico", "what": "Le conteneur historique des favicons. `image/vnd.microsoft.icon` est le nom enregistré." },
        { "id": "image-bmp", "type": "image/bmp", "ext": ".bmp", "what": "Matriciel Windows non compressé." },
        { "id": "image-tiff", "type": "image/tiff", "ext": ".tif .tiff", "what": "Matriciel d'impression et de numérisation, multipage." },
        { "id": "image-heic", "type": "image/heic", "ext": ".heic .heif", "what": "Le conteneur des photos d'iPhone, codé en HEVC." }
      ]
    },
    {
      "id": "media",
      "rows": [
        { "id": "audio-mpeg", "type": "audio/mpeg", "ext": ".mp3", "what": "Audio MP3. Noter que le type ne s'écrit pas `audio/mp3`." },
        { "id": "audio-wav", "type": "audio/wav", "ext": ".wav", "what": "Audio PCM non compressé." },
        { "id": "audio-ogg", "type": "audio/ogg", "ext": ".ogg .oga .opus", "what": "Conteneur Ogg, en général Vorbis ou Opus." },
        { "id": "audio-flac", "type": "audio/flac", "ext": ".flac", "what": "Audio compressé sans perte." },
        { "id": "audio-mp4", "type": "audio/mp4", "ext": ".m4a .aac", "what": "Audio AAC dans un conteneur MP4." },
        { "id": "audio-webm", "type": "audio/webm", "ext": ".weba", "what": "Conteneur WebM, audio seul : ce que produit `MediaRecorder`." },
        { "id": "video-mp4", "type": "video/mp4", "ext": ".mp4 .m4v", "what": "Le conteneur vidéo par défaut : H.264 ou H.265, audio AAC." },
        { "id": "video-webm", "type": "video/webm", "ext": ".webm", "what": "VP8/VP9/AV1 avec Vorbis ou Opus, conteneur ouvert." },
        { "id": "video-ogg", "type": "video/ogg", "ext": ".ogv", "what": "Conteneur Ogg portant de la vidéo Theora." },
        { "id": "video-quicktime", "type": "video/quicktime", "ext": ".mov", "what": "Le conteneur QuickTime, proche cousin du MP4." },
        { "id": "video-mp2t", "type": "video/mp2t", "ext": ".ts", "what": "Flux de transport MPEG : les segments d'une liste de lecture HLS." },
        { "id": "app-mpegurl", "type": "application/vnd.apple.mpegurl", "ext": ".m3u8", "what": "Une liste de lecture HLS énumérant les segments à récupérer." }
      ]
    },
    {
      "id": "data",
      "rows": [
        { "id": "app-json", "type": "application/json", "ext": ".json", "what": "JSON. Toujours en UTF-8 ; le type ne prend pas de paramètre de jeu de caractères." },
        { "id": "app-ld-json", "type": "application/ld+json", "ext": ".jsonld", "what": "JSON-LD : données liées, le véhicule habituel de schema.org." },
        { "id": "app-ndjson", "type": "application/x-ndjson", "ext": ".ndjson .jsonl", "what": "Un document JSON par ligne, pour le flux continu." },
        { "id": "app-xml", "type": "application/xml", "ext": ".xml", "what": "XML destiné à une machine. `text/xml` est la variante pour un lecteur humain." },
        { "id": "app-yaml", "type": "application/yaml", "ext": ".yaml .yml", "what": "YAML, enregistré par la RFC 9512." },
        { "id": "app-toml", "type": "application/toml", "ext": ".toml", "what": "Configuration TOML." },
        { "id": "app-atom", "type": "application/atom+xml", "ext": ".atom", "what": "Un flux Atom." },
        { "id": "app-rss", "type": "application/rss+xml", "ext": ".rss", "what": "Un flux RSS." },
        { "id": "app-wasm", "type": "application/wasm", "ext": ".wasm", "what": "WebAssembly. Nécessaire pour que la compilation en flux fonctionne." },
        { "id": "app-manifest", "type": "application/manifest+json", "ext": ".webmanifest", "what": "Le manifeste d'une application web." }
      ]
    },
    {
      "id": "documents",
      "rows": [
        { "id": "app-pdf", "type": "application/pdf", "ext": ".pdf", "what": "Un document PDF." },
        { "id": "app-zip", "type": "application/zip", "ext": ".zip", "what": "Une archive ZIP." },
        { "id": "app-gzip", "type": "application/gzip", "ext": ".gz", "what": "Un flux gzip. Comme encodage de transfert, c'est `Content-Encoding: gzip`." },
        { "id": "app-tar", "type": "application/x-tar", "ext": ".tar", "what": "Une archive tar, non compressée." },
        { "id": "app-7z", "type": "application/x-7z-compressed", "ext": ".7z", "what": "Une archive 7-Zip." },
        { "id": "app-docx", "type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "ext": ".docx", "what": "Un document Word, OOXML." },
        { "id": "app-xlsx", "type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "ext": ".xlsx", "what": "Un classeur Excel, OOXML." },
        { "id": "app-pptx", "type": "application/vnd.openxmlformats-officedocument.presentationml.presentation", "ext": ".pptx", "what": "Une présentation PowerPoint, OOXML." },
        { "id": "app-odt", "type": "application/vnd.oasis.opendocument.text", "ext": ".odt", "what": "Un texte OpenDocument." },
        { "id": "app-sqlite", "type": "application/vnd.sqlite3", "ext": ".sqlite .db", "what": "Un fichier de base SQLite." },
        { "id": "app-octet-stream", "type": "application/octet-stream", "ext": "-", "what": "Octets inconnus. Le défaut d'un téléchargement que le navigateur ne doit pas interpréter." }
      ]
    },
    {
      "id": "forms",
      "rows": [
        { "id": "app-form-urlencoded", "type": "application/x-www-form-urlencoded", "ext": "-", "what": "Un formulaire encodé comme une chaîne de requête. Le défaut d'un formulaire HTML." },
        { "id": "multipart-form-data", "type": "multipart/form-data", "ext": "-", "what": "Un formulaire avec fichiers, découpé en parties par une frontière." },
        { "id": "multipart-byteranges", "type": "multipart/byteranges", "ext": "-", "what": "Plusieurs plages d'octets dans une seule réponse 206." },
        { "id": "app-problem-json", "type": "application/problem+json", "ext": "-", "what": "Une erreur HTTP décrite de façon structurée, RFC 9457." }
      ]
    },
    {
      "id": "fonts",
      "rows": [
        { "id": "font-woff2", "type": "font/woff2", "ext": ".woff2", "what": "Le format de police web à utiliser. Compressé en Brotli." },
        { "id": "font-woff", "type": "font/woff", "ext": ".woff", "what": "La génération précédente, gardée pour les clients très anciens." },
        { "id": "font-ttf", "type": "font/ttf", "ext": ".ttf", "what": "TrueType, non compressé : lourd sur le web." },
        { "id": "font-otf", "type": "font/otf", "ext": ".otf", "what": "OpenType, non compressé." }
      ]
    }
  ]
};
