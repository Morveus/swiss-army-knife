/* Signaux POSIX, français. Données pures : aucun code ici, seulement du JSON
   derrière un `export default` (voir `lib/reftables.js`).

   Les numéros sont ceux de Linux sur x86/ARM, qui sont aussi ceux qu'affiche
   `kill -l` sous macOS pour les signaux communs aux deux. Quelques numéros
   changent sur d'autres architectures (MIPS, Alpha, SPARC) : le nom est
   portable, le numéro ne l'est pas. `action` est le comportement par défaut —
   ce qui arrive à un processus qui n'a installé aucun gestionnaire. */

export default {
  "table": "signal",
  "lang": "fr",
  "groups": [
    {
      "id": "lifecycle",
      "rows": [
        { "id": "sighup", "num": 1, "name": "SIGHUP", "action": "Terminaison", "what": "Le terminal de contrôle a disparu. Les démons le détournent en « relis ta configuration »." },
        { "id": "sigint", "num": 2, "name": "SIGINT", "action": "Terminaison", "what": "Interruption au clavier, Ctrl+C. Interceptable : c'est là qu'on fait le ménage." },
        { "id": "sigquit", "num": 3, "name": "SIGQUIT", "action": "Terminaison + cliché", "what": "Sortie au clavier, Ctrl+\\. La JVM en profite pour afficher l'état de ses fils au lieu de mourir." },
        { "id": "sigkill", "num": 9, "name": "SIGKILL", "action": "Terminaison", "what": "Mort immédiate. Ni interceptable, ni bloquable, ni ignorable : aucun ménage, aucune écriture en attente." },
        { "id": "sigusr1", "num": 10, "name": "SIGUSR1", "action": "Terminaison", "what": "Libre pour l'application. nginx s'en sert pour rouvrir ses journaux." },
        { "id": "sigusr2", "num": 12, "name": "SIGUSR2", "action": "Terminaison", "what": "Libre pour l'application. nginx s'en sert pour démarrer un nouveau binaire." },
        { "id": "sigterm", "num": 15, "name": "SIGTERM", "action": "Terminaison", "what": "Demande polie de s'arrêter. Ce qu'envoient `kill` et `docker stop` en premier." },
        { "id": "sigchld", "num": 17, "name": "SIGCHLD", "action": "Ignoré", "what": "Un fils s'est arrêté ou terminé. L'ignorer sans le récolter laisse des zombies." }
      ]
    },
    {
      "id": "faults",
      "rows": [
        { "id": "sigill", "num": 4, "name": "SIGILL", "action": "Terminaison + cliché", "what": "Instruction illégale : code corrompu, ou jeu d'instructions absent de la machine." },
        { "id": "sigtrap", "num": 5, "name": "SIGTRAP", "action": "Terminaison + cliché", "what": "Point d'arrêt atteint. C'est ainsi qu'un débogueur prend la main." },
        { "id": "sigabrt", "num": 6, "name": "SIGABRT", "action": "Terminaison + cliché", "what": "Le programme s'est abandonné : `abort()`, une assertion fausse, une erreur fatale de la libc." },
        { "id": "sigbus", "num": 7, "name": "SIGBUS", "action": "Terminaison + cliché", "what": "Accès mémoire fautif : adresse mal alignée, ou fichier projeté qui a rétréci." },
        { "id": "sigfpe", "num": 8, "name": "SIGFPE", "action": "Terminaison + cliché", "what": "Erreur arithmétique : division entière par zéro, débordement. Les flottants ne le lèvent pas." },
        { "id": "sigsegv", "num": 11, "name": "SIGSEGV", "action": "Terminaison + cliché", "what": "Accès mémoire invalide. Le pointeur nul déréférencé, et le débordement de pile." },
        { "id": "sigstkflt", "num": 16, "name": "SIGSTKFLT", "action": "Terminaison", "what": "Faute de pile du coprocesseur. Défini sous Linux, jamais réellement levé." },
        { "id": "sigsys", "num": 31, "name": "SIGSYS", "action": "Terminaison + cliché", "what": "Mauvais appel système. Ce qu'envoie un filtre seccomp qui en refuse un." }
      ]
    },
    {
      "id": "jobs",
      "rows": [
        { "id": "sigcont", "num": 18, "name": "SIGCONT", "action": "Reprise", "what": "Reprend un processus arrêté. `fg` et `bg` l'envoient." },
        { "id": "sigstop", "num": 19, "name": "SIGSTOP", "action": "Arrêt", "what": "Suspend le processus. Comme SIGKILL, ni interceptable ni ignorable." },
        { "id": "sigtstp", "num": 20, "name": "SIGTSTP", "action": "Arrêt", "what": "Suspension au clavier, Ctrl+Z. Interceptable, lui, contrairement à SIGSTOP." },
        { "id": "sigttin", "num": 21, "name": "SIGTTIN", "action": "Arrêt", "what": "Une tâche en arrière-plan a tenté de lire sur le terminal." },
        { "id": "sigttou", "num": 22, "name": "SIGTTOU", "action": "Arrêt", "what": "Une tâche en arrière-plan a tenté d'écrire sur le terminal, avec `tostop` armé." }
      ]
    },
    {
      "id": "io",
      "rows": [
        { "id": "sigpipe", "num": 13, "name": "SIGPIPE", "action": "Terminaison", "what": "Écriture dans un tube ou une socket que personne ne lit. C'est pourquoi `head` tue la commande d'avant." },
        { "id": "sigalrm", "num": 14, "name": "SIGALRM", "action": "Terminaison", "what": "Le minuteur d'`alarm()` a sonné. Le délai d'attente classique." },
        { "id": "sigurg", "num": 23, "name": "SIGURG", "action": "Ignoré", "what": "Des données hors bande sont arrivées sur une socket." },
        { "id": "sigxcpu", "num": 24, "name": "SIGXCPU", "action": "Terminaison + cliché", "what": "La limite de temps processeur est atteinte (`ulimit -t`)." },
        { "id": "sigxfsz", "num": 25, "name": "SIGXFSZ", "action": "Terminaison + cliché", "what": "La limite de taille de fichier est atteinte (`ulimit -f`)." },
        { "id": "sigvtalrm", "num": 26, "name": "SIGVTALRM", "action": "Terminaison", "what": "Minuteur virtuel : ne compte que le temps où le processus a réellement tourné." },
        { "id": "sigprof", "num": 27, "name": "SIGPROF", "action": "Terminaison", "what": "Minuteur de profilage : temps utilisateur plus temps système. Utilisé par les profileurs par échantillonnage." },
        { "id": "sigwinch", "num": 28, "name": "SIGWINCH", "action": "Ignoré", "what": "Le terminal a été redimensionné. C'est ainsi qu'une interface texte sait qu'elle doit se redessiner." },
        { "id": "sigio", "num": 29, "name": "SIGIO", "action": "Terminaison", "what": "Un descripteur est devenu prêt. Aussi appelé SIGPOLL." },
        { "id": "sigpwr", "num": 30, "name": "SIGPWR", "action": "Terminaison", "what": "Coupure de courant. Envoyé par le démon de l'onduleur avant l'extinction." }
      ]
    }
  ]
};
