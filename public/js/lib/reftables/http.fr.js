/* Codes de statut HTTP, français. Données pures : aucun code ici, seulement du
   JSON derrière un `export default` (voir `lib/reftables.js`).

   `what` dit ce que le code signifie ; `use` dit quand c'est la bonne réponse
   — la moitié qu'une liste de statuts oublie d'habitude, et celle dont on a
   réellement besoin pour choisir entre 401 et 403, ou entre 302 et 307.

   Le libellé (`label`) reste en anglais : c'est celui qui passe sur le fil, et
   c'est celui qu'on lira dans les journaux. */

export default {
  "table": "http",
  "lang": "fr",
  "groups": [
    {
      "id": "informational",
      "rows": [
        { "id": "100", "code": 100, "label": "Continue", "what": "Les en-têtes sont acceptés ; le client peut envoyer le corps.", "use": "Réponse à un `Expect: 100-continue` avant un gros envoi." },
        { "id": "101", "code": 101, "label": "Switching Protocols", "what": "Le serveur accepte de changer de protocole sur cette connexion.", "use": "La poignée de main WebSocket, et rien d'autre en pratique." },
        { "id": "102", "code": 102, "label": "Processing", "what": "La requête est reçue et toujours en traitement (WebDAV).", "use": "Empêche un client d'abandonner sur une opération WebDAV longue." },
        { "id": "103", "code": 103, "label": "Early Hints", "what": "En-têtes préliminaires envoyés avant la vraie réponse.", "use": "Envoyer `Link: rel=preload` pendant que la page se construit encore." }
      ]
    },
    {
      "id": "success",
      "rows": [
        { "id": "200", "code": 200, "label": "OK", "what": "La requête a réussi et le corps porte le résultat.", "use": "Le succès par défaut. Une création mérite 201, un corps vide 204." },
        { "id": "201", "code": 201, "label": "Created", "what": "Une ressource a été créée ; `Location` donne son adresse.", "use": "Un POST qui a créé quelque chose. Sans `Location`, réponse à moitié." },
        { "id": "202", "code": 202, "label": "Accepted", "what": "La requête est acceptée mais pas encore traitée.", "use": "Traitement asynchrone : donner l'adresse du travail à interroger." },
        { "id": "203", "code": 203, "label": "Non-Authoritative Information", "what": "Le corps a été modifié par un intermédiaire en chemin.", "use": "Rare. Un mandataire transformant qui signale sa retouche." },
        { "id": "204", "code": 204, "label": "No Content", "what": "Succès, et il n'y a délibérément pas de corps.", "use": "Un DELETE, ou un PUT dont le client connaît déjà le résultat." },
        { "id": "205", "code": 205, "label": "Reset Content", "what": "Succès ; le client doit vider le formulaire qu'il a envoyé.", "use": "Un formulaire fait pour être resaisi dans la foulée." },
        { "id": "206", "code": 206, "label": "Partial Content", "what": "Seule la plage d'octets demandée est renvoyée.", "use": "Réponse à un `Range` : avance dans une vidéo, reprise d'un téléchargement." },
        { "id": "207", "code": 207, "label": "Multi-Status", "what": "Un statut par sous-ressource, dans le corps (WebDAV).", "use": "Une opération en lot dont les parties n'ont pas toutes fini pareil." }
      ]
    },
    {
      "id": "redirect",
      "rows": [
        { "id": "301", "code": 301, "label": "Moved Permanently", "what": "La ressource a une nouvelle adresse, définitivement.", "use": "Un déplacement permanent. Mis en cache durablement : en être sûr." },
        { "id": "302", "code": 302, "label": "Found", "what": "Redirection temporaire ; la méthode peut être réécrite en GET.", "use": "Hérité. Préférer 307 pour garder la méthode, 303 pour forcer un GET." },
        { "id": "303", "code": 303, "label": "See Other", "what": "Regarder ailleurs, en GET, quelle qu'ait été la méthode d'origine.", "use": "Après un POST, pour envoyer vers une page rechargeable sans risque." },
        { "id": "304", "code": 304, "label": "Not Modified", "what": "La copie en cache est encore à jour ; aucun corps envoyé.", "use": "Réponse à `If-None-Match` ou `If-Modified-Since`." },
        { "id": "307", "code": 307, "label": "Temporary Redirect", "what": "Redirection temporaire, méthode et corps préservés.", "use": "Un POST qui doit rester un POST à la nouvelle adresse." },
        { "id": "308", "code": 308, "label": "Permanent Redirect", "what": "Redirection permanente, méthode et corps préservés.", "use": "Le 301 sans réécriture de méthode : la redirection permanente sûre." }
      ]
    },
    {
      "id": "client",
      "rows": [
        { "id": "400", "code": 400, "label": "Bad Request", "what": "La requête est malformée et ne peut pas être analysée.", "use": "Syntaxe cassée. Un contenu bien formé mais invalide, c'est 422." },
        { "id": "401", "code": 401, "label": "Unauthorized", "what": "L'authentification manque ou n'est pas valide.", "use": "Qui es-tu ? Exige `WWW-Authenticate`. Connu mais interdit, c'est 403." },
        { "id": "402", "code": 402, "label": "Payment Required", "what": "Réservé au paiement ; aucune sémantique normalisée.", "use": "Utilisé par certaines API pour un abonnement expiré ou un quota épuisé." },
        { "id": "403", "code": 403, "label": "Forbidden", "what": "L'identité est connue, la permission n'y est pas.", "use": "Se réauthentifier ne changerait rien. Cacher l'existence, c'est 404." },
        { "id": "404", "code": 404, "label": "Not Found", "what": "Aucune ressource à cette adresse.", "use": "Aussi la façon polie de cacher une ressource dont l'existence est un secret." },
        { "id": "405", "code": 405, "label": "Method Not Allowed", "what": "L'adresse existe, cette méthode ne s'y applique pas.", "use": "Doit porter `Allow` avec la liste des méthodes qui, elles, s'appliquent." },
        { "id": "406", "code": 406, "label": "Not Acceptable", "what": "Rien ne peut être produit qui corresponde à `Accept`.", "use": "Rare : servir une représentation par défaut est souvent plus aimable." },
        { "id": "407", "code": 407, "label": "Proxy Authentication Required", "what": "C'est le mandataire, pas le serveur, qui veut des identifiants.", "use": "Accompagné de `Proxy-Authenticate`, sur un mandataire d'entreprise." },
        { "id": "408", "code": 408, "label": "Request Timeout", "what": "Le client a mis trop de temps à envoyer sa requête.", "use": "Une connexion inactive que le serveur ferme plutôt que de la garder." },
        { "id": "409", "code": 409, "label": "Conflict", "what": "La requête heurte l'état courant de la ressource.", "use": "Modification concurrente, clé unique en double, mauvaise version." },
        { "id": "410", "code": 410, "label": "Gone", "what": "La ressource a existé et a été retirée volontairement.", "use": "Un 404 avec intention : dit aux robots d'arrêter de revenir." },
        { "id": "411", "code": 411, "label": "Length Required", "what": "`Content-Length` manque.", "use": "Un serveur qui refuse un corps de taille non annoncée." },
        { "id": "412", "code": 412, "label": "Precondition Failed", "what": "Une condition `If-Match` / `If-Unmodified-Since` n'est pas remplie.", "use": "Verrouillage optimiste : l'ETag ne correspond plus, ne pas écraser." },
        { "id": "413", "code": 413, "label": "Content Too Large", "what": "Le corps dépasse ce que le serveur accepte.", "use": "Un envoi hors limite. Dire la limite dans le corps de la réponse." },
        { "id": "414", "code": 414, "label": "URI Too Long", "what": "L'adresse dépasse ce que le serveur accepte.", "use": "Souvent un GET qui aurait dû être un POST." },
        { "id": "415", "code": 415, "label": "Unsupported Media Type", "what": "Le `Content-Type` du corps n'est pas pris en charge.", "use": "Envoyer du `text/plain` là où on attend de l'`application/json`." },
        { "id": "416", "code": 416, "label": "Range Not Satisfiable", "what": "La plage demandée sort de la ressource.", "use": "Une reprise de téléchargement sur un fichier qui a changé de taille." },
        { "id": "418", "code": 418, "label": "I'm a teapot", "what": "Un poisson d'avril de la RFC 2324, maintenu par tradition.", "use": "Rien de sérieux. Jamais dans une vraie API." },
        { "id": "421", "code": 421, "label": "Misdirected Request", "what": "Ce serveur ne peut pas répondre pour cette autorité.", "use": "Réutilisation de connexion HTTP/2 pointant le mauvais hôte virtuel." },
        { "id": "422", "code": 422, "label": "Unprocessable Content", "what": "La syntaxe est valide, le contenu ne l'est pas.", "use": "Validation en échec : le JSON s'analyse mais un champ est faux." },
        { "id": "423", "code": 423, "label": "Locked", "what": "La ressource est verrouillée (WebDAV).", "use": "Quelqu'un d'autre tient le verrou sur le document." },
        { "id": "425", "code": 425, "label": "Too Early", "what": "Le serveur refuse de rejouer des données anticipées.", "use": "Du 0-RTT TLS 1.3 sur une requête non idempotente." },
        { "id": "426", "code": 426, "label": "Upgrade Required", "what": "Le client doit changer de protocole.", "use": "Forcer TLS, ou une version HTTP plus récente. Vient avec `Upgrade`." },
        { "id": "428", "code": 428, "label": "Precondition Required", "what": "La requête doit être conditionnelle.", "use": "Impose `If-Match` : une écriture à l'aveugle ne peut plus perdre une mise à jour." },
        { "id": "429", "code": 429, "label": "Too Many Requests", "what": "La limite de débit est dépassée.", "use": "Ajouter `Retry-After` ; sans lui, le client ne peut que deviner." },
        { "id": "431", "code": 431, "label": "Request Header Fields Too Large", "what": "Les en-têtes dépassent ce que le serveur accepte.", "use": "En général un cookie devenu trop gros." },
        { "id": "451", "code": 451, "label": "Unavailable For Legal Reasons", "what": "L'accès est bloqué par une demande juridique.", "use": "Censure ou retrait, dit franchement plutôt que déguisé en 404." }
      ]
    },
    {
      "id": "server",
      "rows": [
        { "id": "500", "code": 500, "label": "Internal Server Error", "what": "Une défaillance non rattrapée côté serveur.", "use": "Le fourre-tout. Si on peut être plus précis, il faut l'être." },
        { "id": "501", "code": 501, "label": "Not Implemented", "what": "Le serveur ne connaît pas du tout cette méthode.", "use": "Pas la même chose que 405 : ici la méthode est inconnue, pas mal appliquée." },
        { "id": "502", "code": 502, "label": "Bad Gateway", "what": "Un serveur en amont a renvoyé quelque chose d'inutilisable.", "use": "Le mandataire a joint le service, et n'a pas aimé la réponse." },
        { "id": "503", "code": 503, "label": "Service Unavailable", "what": "Le service est arrêté ou surchargé, temporairement.", "use": "Maintenance, ou service injoignable. Ajouter `Retry-After`." },
        { "id": "504", "code": 504, "label": "Gateway Timeout", "what": "Le serveur en amont a répondu trop tard.", "use": "Le service est vivant mais plus lent que la patience du mandataire." },
        { "id": "505", "code": 505, "label": "HTTP Version Not Supported", "what": "La version HTTP de la requête est refusée.", "use": "Rare, hors des serveurs volontairement restrictifs." },
        { "id": "507", "code": 507, "label": "Insufficient Storage", "what": "Il n'y a plus de place pour stocker la représentation (WebDAV).", "use": "Disque plein, ou quota de stockage épuisé." },
        { "id": "511", "code": 511, "label": "Network Authentication Required", "what": "Le réseau exige une connexion avant de laisser passer.", "use": "Un portail captif qui s'annonce au lieu de détourner la page." }
      ]
    }
  ]
};
