/* Codes de sortie, français. Données pures : aucun code ici, seulement du JSON
   derrière un `export default` (voir `lib/reftables.js`).

   Trois conventions cohabitent, et seule la première est universelle : ce que
   `sh` garantit lui-même, ce qu'un interpréteur rapporte d'un processus tué
   par un signal, et la table `sysexits.h` que les outils BSD suivent et que
   la plupart des autres ignorent poliment.

   Les noms `EX_*` restent en anglais : ce sont ceux de l'en-tête C. */

export default {
  "table": "exit",
  "lang": "fr",
  "groups": [
    {
      "id": "shell",
      "rows": [
        { "id": "c0", "code": "0", "name": "Succès", "what": "La commande a fait ce qu'on lui demandait. Seule valeur que `if` et `&&` tiennent pour vraie." },
        { "id": "c1", "code": "1", "name": "Erreur générale", "what": "L'échec fourre-tout. Ne dit rien de ce qui s'est mal passé." },
        { "id": "c2", "code": "2", "name": "Mauvais usage d'une primitive", "what": "Syntaxe d'interpréteur fautive, ou primitive mal appelée. C'est aussi ce que rend `grep` sur une vraie erreur, et `diff` quand les fichiers diffèrent." },
        { "id": "c126", "code": "126", "name": "Non exécutable", "what": "Le fichier existe mais n'a pas pu être lancé : pas de droit d'exécution, ou c'est un répertoire." },
        { "id": "c127", "code": "127", "name": "Commande introuvable", "what": "Rien de ce nom dans `PATH`. C'est aussi ce que donne un interpréteur absent sur la ligne shebang." },
        { "id": "c128", "code": "128", "name": "Argument invalide pour exit", "what": "`exit` a reçu autre chose qu'un nombre de 0 à 255." },
        { "id": "c255", "code": "255", "name": "Hors bornes", "what": "Un code de sortie est pris modulo 256 : `exit -1` devient 255, `exit 256` devient 0." }
      ]
    },
    {
      "id": "signals",
      "rows": [
        { "id": "s128n", "code": "128+n", "name": "Tué par le signal n", "what": "La convention de l'interpréteur pour un processus qu'un signal a terminé. Soustraire 128 donne le numéro du signal." },
        { "id": "s129", "code": "129", "name": "SIGHUP", "what": "Le terminal a disparu, et personne ne l'a intercepté." },
        { "id": "s130", "code": "130", "name": "SIGINT", "what": "Ctrl+C. Le signe habituel qu'un humain a arrêté la commande." },
        { "id": "s131", "code": "131", "name": "SIGQUIT", "what": "Ctrl+\\, avec cliché mémoire si la limite le permet." },
        { "id": "s134", "code": "134", "name": "SIGABRT", "what": "Le programme s'est abandonné : assertion, `abort()`, erreur fatale de la libc." },
        { "id": "s136", "code": "136", "name": "SIGFPE", "what": "Erreur arithmétique, en pratique une division entière par zéro." },
        { "id": "s137", "code": "137", "name": "SIGKILL", "what": "Tué net. Dans un conteneur, presque toujours le tueur de mémoire ou une limite dépassée." },
        { "id": "s139", "code": "139", "name": "SIGSEGV", "what": "Erreur de segmentation : accès mémoire invalide." },
        { "id": "s141", "code": "141", "name": "SIGPIPE", "what": "Écriture dans un tube fermé. Normal à gauche d'un `| head`." },
        { "id": "s143", "code": "143", "name": "SIGTERM", "what": "Prié de s'arrêter, et il n'a pas refusé. Ce qu'envoient `docker stop` et Kubernetes." }
      ]
    },
    {
      "id": "sysexits",
      "rows": [
        { "id": "ex64", "code": "64", "name": "EX_USAGE", "what": "Ligne de commande fautive : option inconnue, argument manquant." },
        { "id": "ex65", "code": "65", "name": "EX_DATAERR", "what": "Les données d'entrée sont fausses. La faute de l'utilisateur, pas du programme." },
        { "id": "ex66", "code": "66", "name": "EX_NOINPUT", "what": "Un fichier d'entrée manque ou n'est pas lisible." },
        { "id": "ex67", "code": "67", "name": "EX_NOUSER", "what": "L'utilisateur nommé n'existe pas." },
        { "id": "ex68", "code": "68", "name": "EX_NOHOST", "what": "L'hôte nommé n'existe pas." },
        { "id": "ex69", "code": "69", "name": "EX_UNAVAILABLE", "what": "Un service nécessaire est indisponible. L'échec générique de cette table." },
        { "id": "ex70", "code": "70", "name": "EX_SOFTWARE", "what": "Une erreur interne : le programme s'est contredit lui-même." },
        { "id": "ex71", "code": "71", "name": "EX_OSERR", "what": "Une erreur du système : `fork` en échec, plus de place dans la table des processus." },
        { "id": "ex72", "code": "72", "name": "EX_OSFILE", "what": "Un fichier système manque ou est malformé (`/etc/passwd`…)." },
        { "id": "ex73", "code": "73", "name": "EX_CANTCREAT", "what": "Un fichier de sortie n'a pas pu être créé." },
        { "id": "ex74", "code": "74", "name": "EX_IOERR", "what": "Une erreur d'entrée-sortie en lecture ou en écriture." },
        { "id": "ex75", "code": "75", "name": "EX_TEMPFAIL", "what": "Échec temporaire : réessayer plus tard a de bonnes chances de marcher." },
        { "id": "ex76", "code": "76", "name": "EX_PROTOCOL", "what": "L'autre bout n'a pas respecté le protocole." },
        { "id": "ex77", "code": "77", "name": "EX_NOPERM", "what": "Permission refusée pour l'opération, pas pour un fichier." },
        { "id": "ex78", "code": "78", "name": "EX_CONFIG", "what": "La configuration est fausse ; il n'y a rien à réessayer." }
      ]
    }
  ]
};
