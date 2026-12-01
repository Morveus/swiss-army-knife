/* Codes de touches, français. Données pures : aucun code ici, seulement du
   JSON derrière un `export default` (voir `lib/reftables.js`).

   Trois colonnes pour une touche, et elles ne veulent pas dire la même chose.
   `event.key` est ce que la touche produit — il suit la disposition et les
   modificateurs. `event.code` est la touche physique — il ne bouge pas avec
   la disposition, et c'est pourquoi ZQSD reste WASD sur un clavier AZERTY.
   `keyCode` est la valeur numérique dépréciée : toujours émise, jamais à
   prendre pour appui.

   Les valeurs elles-mêmes (`Backspace`, `KeyA`…) sont celles de la norme :
   elles ne se traduisent pas. */

export default {
  "table": "key",
  "lang": "fr",
  "groups": [
    {
      "id": "editing",
      "rows": [
        { "id": "k-backspace", "key": "Backspace", "code": "Backspace", "keycode": 8, "what": "Retour arrière. Annulé dans un gestionnaire, le caractère reste." },
        { "id": "k-tab", "key": "Tab", "code": "Tab", "keycode": 9, "what": "Déplace le focus. La capturer casse la navigation au clavier : y réfléchir à deux fois." },
        { "id": "k-enter", "key": "Enter", "code": "Enter", "keycode": 13, "what": "Valide, ou insère un saut de ligne. `NumpadEnter` partage le même `key`." },
        { "id": "k-space", "key": " ", "code": "Space", "keycode": 32, "what": "Le `key` est vraiment une espace, pas le mot « Space »." },
        { "id": "k-delete", "key": "Delete", "code": "Delete", "keycode": 46, "what": "Supprime vers l'avant. Sur un clavier Mac, il faut la touche Fn." },
        { "id": "k-insert", "key": "Insert", "code": "Insert", "keycode": 45, "what": "Bascule le mode refrappe. Absente de la plupart des claviers portables." }
      ]
    },
    {
      "id": "navigation",
      "rows": [
        { "id": "k-escape", "key": "Escape", "code": "Escape", "keycode": 27, "what": "Ferme une boîte de dialogue ou annule. Un `<dialog>` natif s'en charge déjà." },
        { "id": "k-arrowup", "key": "ArrowUp", "code": "ArrowUp", "keycode": 38, "what": "Haut. L'ancien nom `Up` n'apparaît que sur des navigateurs très anciens." },
        { "id": "k-arrowdown", "key": "ArrowDown", "code": "ArrowDown", "keycode": 40, "what": "Bas." },
        { "id": "k-arrowleft", "key": "ArrowLeft", "code": "ArrowLeft", "keycode": 37, "what": "Gauche." },
        { "id": "k-arrowright", "key": "ArrowRight", "code": "ArrowRight", "keycode": 39, "what": "Droite." },
        { "id": "k-home", "key": "Home", "code": "Home", "keycode": 36, "what": "Début de ligne, ou haut de la page." },
        { "id": "k-end", "key": "End", "code": "End", "keycode": 35, "what": "Fin de ligne, ou bas de la page." },
        { "id": "k-pageup", "key": "PageUp", "code": "PageUp", "keycode": 33, "what": "Un écran vers le haut." },
        { "id": "k-pagedown", "key": "PageDown", "code": "PageDown", "keycode": 34, "what": "Un écran vers le bas." }
      ]
    },
    {
      "id": "modifiers",
      "rows": [
        { "id": "k-shift", "key": "Shift", "code": "ShiftLeft", "keycode": 16, "what": "`ShiftRight` pour l'autre. Lire `event.shiftKey` plutôt que la touche elle-même." },
        { "id": "k-control", "key": "Control", "code": "ControlLeft", "keycode": 17, "what": "`event.ctrlKey`. Sous macOS, le modificateur des raccourcis est Meta, pas celui-ci." },
        { "id": "k-alt", "key": "Alt", "code": "AltLeft", "keycode": 18, "what": "`event.altKey`. C'est la touche Option sur un Mac." },
        { "id": "k-meta", "key": "Meta", "code": "MetaLeft", "keycode": 91, "what": "Commande sous macOS, touche Windows ailleurs. `event.metaKey`." },
        { "id": "k-capslock", "key": "CapsLock", "code": "CapsLock", "keycode": 20, "what": "État lisible par `getModifierState('CapsLock')`, la façon honnête d'avertir sur un champ de mot de passe." },
        { "id": "k-contextmenu", "key": "ContextMenu", "code": "ContextMenu", "keycode": 93, "what": "Ouvre le menu contextuel, comme un clic droit." },
        { "id": "k-numlock", "key": "NumLock", "code": "NumLock", "keycode": 144, "what": "Bascule le pavé numérique entre chiffres et navigation." },
        { "id": "k-scrolllock", "key": "ScrollLock", "code": "ScrollLock", "keycode": 145, "what": "Une relique. Presque plus rien ne la lit." },
        { "id": "k-pause", "key": "Pause", "code": "Pause", "keycode": 19, "what": "Pause / Attn. Rarement branchée sur quoi que ce soit." },
        { "id": "k-printscreen", "key": "PrintScreen", "code": "PrintScreen", "keycode": 44, "what": "Souvent interceptée par le système avant que la page la voie." }
      ]
    },
    {
      "id": "function",
      "rows": [
        { "id": "k-f1", "key": "F1", "code": "F1", "keycode": 112, "what": "Ouvre l'aide du navigateur : un raccourci qu'il vaut mieux laisser tranquille." },
        { "id": "k-f2", "key": "F2", "code": "F2", "keycode": 113, "what": "Renommer, par convention, dans les gestionnaires de fichiers et les tableaux." },
        { "id": "k-f3", "key": "F3", "code": "F3", "keycode": 114, "what": "Occurrence suivante, dans plusieurs navigateurs." },
        { "id": "k-f4", "key": "F4", "code": "F4", "keycode": 115, "what": "Alt+F4 ferme la fenêtre sous Windows : ne jamais s'en servir." },
        { "id": "k-f5", "key": "F5", "code": "F5", "keycode": 116, "what": "Recharger. Ctrl+F5 force le rechargement en ignorant le cache." },
        { "id": "k-f6", "key": "F6", "code": "F6", "keycode": 117, "what": "Déplace le focus vers la barre d'adresse." },
        { "id": "k-f7", "key": "F7", "code": "F7", "keycode": 118, "what": "Navigation au curseur dans Firefox." },
        { "id": "k-f8", "key": "F8", "code": "F8", "keycode": 119, "what": "Pas à pas principal, dans la plupart des débogueurs." },
        { "id": "k-f9", "key": "F9", "code": "F9", "keycode": 120, "what": "Pose ou retire un point d'arrêt, dans la plupart des débogueurs." },
        { "id": "k-f10", "key": "F10", "code": "F10", "keycode": 121, "what": "Atteint la barre de menus sous Windows." },
        { "id": "k-f11", "key": "F11", "code": "F11", "keycode": 122, "what": "Plein écran. L'API Fullscreen est la façon fiable de le demander." },
        { "id": "k-f12", "key": "F12", "code": "F12", "keycode": 123, "what": "Ouvre les outils de développement ; la page ne peut pas l'en empêcher." }
      ]
    },
    {
      "id": "typing",
      "rows": [
        { "id": "k-keya", "key": "a", "code": "KeyA", "keycode": 65, "what": "`code` vaut `KeyA` où que soit cette touche : en AZERTY, elle tape « q »." },
        { "id": "k-keyz", "key": "z", "code": "KeyZ", "keycode": 90, "what": "La dernière lettre de la plage `KeyA`…`KeyZ`." },
        { "id": "k-digit0", "key": "0", "code": "Digit0", "keycode": 48, "what": "La rangée de chiffres du haut : `Digit0` à `Digit9`, 48 à 57." },
        { "id": "k-digit9", "key": "9", "code": "Digit9", "keycode": 57, "what": "En AZERTY il faut Maj pour les obtenir, mais `code` ne change pas." },
        { "id": "k-numpad0", "key": "0", "code": "Numpad0", "keycode": 96, "what": "Le pavé numérique : `Numpad0` à `Numpad9`, 96 à 105." },
        { "id": "k-numpadenter", "key": "Enter", "code": "NumpadEnter", "keycode": 13, "what": "Même `key` et même `keyCode` qu'Entrée : seul `code` les distingue." },
        { "id": "k-semicolon", "key": ";", "code": "Semicolon", "keycode": 186, "what": "Au-delà de 185, les numéros dépendent de la disposition : lire `code` à la place." },
        { "id": "k-equal", "key": "=", "code": "Equal", "keycode": 187, "what": "La touche qui porte `=` sur un clavier QWERTY." },
        { "id": "k-comma", "key": ",", "code": "Comma", "keycode": 188, "what": "La touche qui porte `,`." },
        { "id": "k-minus", "key": "-", "code": "Minus", "keycode": 189, "what": "La touche qui porte `-`." },
        { "id": "k-period", "key": ".", "code": "Period", "keycode": 190, "what": "La touche qui porte `.`." },
        { "id": "k-slash", "key": "/", "code": "Slash", "keycode": 191, "what": "La touche qui porte `/` : le raccourci de recherche sur bien des sites." },
        { "id": "k-backquote", "key": "`", "code": "Backquote", "keycode": 192, "what": "La touche de l'accent grave, en haut à gauche en QWERTY." },
        { "id": "k-bracketleft", "key": "[", "code": "BracketLeft", "keycode": 219, "what": "La touche qui porte `[`." },
        { "id": "k-backslash", "key": "\\", "code": "Backslash", "keycode": 220, "what": "La touche qui porte `\\`." },
        { "id": "k-bracketright", "key": "]", "code": "BracketRight", "keycode": 221, "what": "La touche qui porte `]`." },
        { "id": "k-quote", "key": "'", "code": "Quote", "keycode": 222, "what": "La touche qui porte l'apostrophe." }
      ]
    }
  ]
};
