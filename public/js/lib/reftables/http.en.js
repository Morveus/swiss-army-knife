/* HTTP status codes, English. Pure data: no code here, only JSON behind an
   `export default` (see `lib/reftables.js`).

   `what` says what the code means; `use` says when it is the right answer —
   the half a status list usually leaves out, and the half one actually needs
   when choosing between 401 and 403, or between 302 and 307. */

export default {
  "table": "http",
  "lang": "en",
  "groups": [
    {
      "id": "informational",
      "rows": [
        { "id": "100", "code": 100, "label": "Continue", "what": "The headers are accepted; the client may send the body.", "use": "Answer to an `Expect: 100-continue` before a large upload." },
        { "id": "101", "code": 101, "label": "Switching Protocols", "what": "The server agrees to change protocol on this connection.", "use": "The WebSocket handshake, and nothing else in practice." },
        { "id": "102", "code": 102, "label": "Processing", "what": "The request was received and is still being handled (WebDAV).", "use": "Keeps a client from timing out on a long WebDAV operation." },
        { "id": "103", "code": 103, "label": "Early Hints", "what": "Preliminary headers sent before the real response.", "use": "Send `Link: rel=preload` while the page is still being built." }
      ]
    },
    {
      "id": "success",
      "rows": [
        { "id": "200", "code": 200, "label": "OK", "what": "The request succeeded and the body carries the result.", "use": "The default success. A creation deserves 201, an empty body 204." },
        { "id": "201", "code": 201, "label": "Created", "what": "A resource was created; `Location` gives its address.", "use": "A POST that created something. Without `Location` it is half an answer." },
        { "id": "202", "code": 202, "label": "Accepted", "what": "The request was accepted but is not done yet.", "use": "Asynchronous processing: point to a job resource the client can poll." },
        { "id": "203", "code": 203, "label": "Non-Authoritative Information", "what": "The body was modified by a proxy on the way.", "use": "Rare. A transforming proxy signalling it altered the payload." },
        { "id": "204", "code": 204, "label": "No Content", "what": "Success, and there is deliberately no body.", "use": "A DELETE, or a PUT whose result the client already knows." },
        { "id": "205", "code": 205, "label": "Reset Content", "what": "Success; the client should clear the form it submitted.", "use": "A form meant to be filled again right away." },
        { "id": "206", "code": 206, "label": "Partial Content", "what": "Only the requested byte range is returned.", "use": "Answer to a `Range` request: video seeking, resumed download." },
        { "id": "207", "code": 207, "label": "Multi-Status", "what": "One status per sub-resource, inside the body (WebDAV).", "use": "A batch operation whose parts did not all end the same way." }
      ]
    },
    {
      "id": "redirect",
      "rows": [
        { "id": "301", "code": 301, "label": "Moved Permanently", "what": "The resource has a new address, for good.", "use": "A permanent move. Cached hard by browsers: be sure before sending it." },
        { "id": "302", "code": 302, "label": "Found", "what": "Temporary redirect; the method may be rewritten to GET.", "use": "Legacy. Prefer 307 to keep the method, or 303 to force a GET." },
        { "id": "303", "code": 303, "label": "See Other", "what": "Look elsewhere, with a GET, whatever the original method was.", "use": "After a POST, to send the browser to a page it can safely reload." },
        { "id": "304", "code": 304, "label": "Not Modified", "what": "The cached copy is still current; no body is sent.", "use": "Answer to `If-None-Match` or `If-Modified-Since`." },
        { "id": "307", "code": 307, "label": "Temporary Redirect", "what": "Temporary redirect, method and body preserved.", "use": "A POST that must stay a POST at the new address." },
        { "id": "308", "code": 308, "label": "Permanent Redirect", "what": "Permanent redirect, method and body preserved.", "use": "301 without the method rewriting: the safe permanent redirect." }
      ]
    },
    {
      "id": "client",
      "rows": [
        { "id": "400", "code": 400, "label": "Bad Request", "what": "The request is malformed and cannot be parsed.", "use": "Broken syntax. A well-formed but invalid payload is 422." },
        { "id": "401", "code": 401, "label": "Unauthorized", "what": "Authentication is missing or invalid.", "use": "Who are you? Must carry `WWW-Authenticate`. Known but forbidden is 403." },
        { "id": "402", "code": 402, "label": "Payment Required", "what": "Reserved for payment; no standard semantics.", "use": "Used by some APIs for an expired plan or an exhausted quota." },
        { "id": "403", "code": 403, "label": "Forbidden", "what": "The identity is known, the permission is not there.", "use": "Re-authenticating would change nothing. Hiding existence is 404." },
        { "id": "404", "code": 404, "label": "Not Found", "what": "No resource at this address.", "use": "Also the polite way to hide a resource whose existence is a secret." },
        { "id": "405", "code": 405, "label": "Method Not Allowed", "what": "The address exists, this method does not apply to it.", "use": "Must carry `Allow` listing the methods that do." },
        { "id": "406", "code": 406, "label": "Not Acceptable", "what": "Nothing can be produced matching `Accept`.", "use": "Rare: serving a default representation is usually kinder." },
        { "id": "407", "code": 407, "label": "Proxy Authentication Required", "what": "The proxy, not the server, wants credentials.", "use": "Comes with `Proxy-Authenticate`, on a corporate proxy." },
        { "id": "408", "code": 408, "label": "Request Timeout", "what": "The client took too long to send its request.", "use": "An idle connection the server closes rather than keeping open." },
        { "id": "409", "code": 409, "label": "Conflict", "what": "The request clashes with the current state of the resource.", "use": "Concurrent edit, duplicate unique key, wrong version." },
        { "id": "410", "code": 410, "label": "Gone", "what": "The resource existed and was deliberately removed.", "use": "404 with intent: tells crawlers to stop coming back." },
        { "id": "411", "code": 411, "label": "Length Required", "what": "`Content-Length` is missing.", "use": "A server that refuses a body of unannounced size." },
        { "id": "412", "code": 412, "label": "Precondition Failed", "what": "An `If-Match` / `If-Unmodified-Since` condition was not met.", "use": "Optimistic locking: the ETag no longer matches, do not overwrite." },
        { "id": "413", "code": 413, "label": "Content Too Large", "what": "The body exceeds what the server accepts.", "use": "An upload over the limit. Say the limit in the body." },
        { "id": "414", "code": 414, "label": "URI Too Long", "what": "The address exceeds what the server accepts.", "use": "Often a GET that should have been a POST." },
        { "id": "415", "code": 415, "label": "Unsupported Media Type", "what": "The body's `Content-Type` is not handled.", "use": "Sending `text/plain` to an endpoint expecting `application/json`." },
        { "id": "416", "code": 416, "label": "Range Not Satisfiable", "what": "The requested range lies outside the resource.", "use": "A resumed download against a file that changed size." },
        { "id": "418", "code": 418, "label": "I'm a teapot", "what": "An April Fools' joke from RFC 2324, kept alive by tradition.", "use": "Nothing serious. Never in a real API." },
        { "id": "421", "code": 421, "label": "Misdirected Request", "what": "This server cannot answer for that authority.", "use": "HTTP/2 connection reuse pointing at the wrong virtual host." },
        { "id": "422", "code": 422, "label": "Unprocessable Content", "what": "The syntax is valid, the content is not.", "use": "Failed validation: the JSON parses but a field is wrong." },
        { "id": "423", "code": 423, "label": "Locked", "what": "The resource is locked (WebDAV).", "use": "Someone else holds the lock on the document." },
        { "id": "425", "code": 425, "label": "Too Early", "what": "The server refuses to replay early data.", "use": "TLS 1.3 0-RTT on a non-idempotent request." },
        { "id": "426", "code": 426, "label": "Upgrade Required", "what": "The client must switch protocol.", "use": "Forcing TLS, or a newer HTTP version. Comes with `Upgrade`." },
        { "id": "428", "code": 428, "label": "Precondition Required", "what": "The request must be conditional.", "use": "Forces `If-Match` so blind writes cannot lose an update." },
        { "id": "429", "code": 429, "label": "Too Many Requests", "what": "The rate limit is exceeded.", "use": "Add `Retry-After`; without it the client can only guess." },
        { "id": "431", "code": 431, "label": "Request Header Fields Too Large", "what": "The headers exceed what the server accepts.", "use": "Usually an oversized cookie." },
        { "id": "451", "code": 451, "label": "Unavailable For Legal Reasons", "what": "Access is blocked by a legal demand.", "use": "Censorship or takedown, said out loud rather than as a 404." }
      ]
    },
    {
      "id": "server",
      "rows": [
        { "id": "500", "code": 500, "label": "Internal Server Error", "what": "An unhandled failure on the server side.", "use": "The catch-all. If you can be more precise, be more precise." },
        { "id": "501", "code": 501, "label": "Not Implemented", "what": "The server does not know this method at all.", "use": "Not the same as 405: here the method is unknown, not misapplied." },
        { "id": "502", "code": 502, "label": "Bad Gateway", "what": "An upstream server returned something unusable.", "use": "The proxy could reach the backend, and did not like the answer." },
        { "id": "503", "code": 503, "label": "Service Unavailable", "what": "The service is down or overloaded, temporarily.", "use": "Maintenance, or backend unreachable. Add `Retry-After`." },
        { "id": "504", "code": 504, "label": "Gateway Timeout", "what": "The upstream server answered too late.", "use": "The backend is alive but slower than the proxy's patience." },
        { "id": "505", "code": 505, "label": "HTTP Version Not Supported", "what": "The HTTP version of the request is refused.", "use": "Rare outside deliberately restrictive servers." },
        { "id": "507", "code": 507, "label": "Insufficient Storage", "what": "There is no room to store the representation (WebDAV).", "use": "Full disk, or an exhausted storage quota." },
        { "id": "511", "code": 511, "label": "Network Authentication Required", "what": "The network requires a sign-in before letting traffic through.", "use": "A captive portal announcing itself instead of hijacking the page." }
      ]
    }
  ]
};
