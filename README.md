<div align="center">

<img src="public/icons/icon.svg" width="88" alt="">

# Swiss Army Knife

**176 outils de développeur qui tournent entièrement dans ton navigateur.**
Rien ne part sur le réseau. Jamais.

[**swissarmy.morve.us**](https://swissarmy.morve.us) — l'application en ligne, ou en local, ou hors ligne.

[![Licence MIT](https://img.shields.io/badge/licence-MIT-blue.svg)](LICENSE)
[![Sans dépendance](https://img.shields.io/badge/build-aucun-brightgreen.svg)](#architecture)

<img src="docs/screenshot-accueil.png" alt="L'accueil de Swiss Army Knife : la liste des outils, classés par famille" width="900">

</div>

## Rien ne sort du navigateur

C'est l'argument central, et il est vérifiable. Après le chargement de la page,
l'application ne fait plus un seul appel réseau : pas de serveur, pas de compte,
pas de télémétrie, pas de service tiers. Ce que tu colles dans un outil — un
JWT, une clé HMAC, une vidéo — est traité par ton navigateur et n'en sort pas.

L'écran **Confidentialité** (`#/privacy`) ne se contente pas de l'affirmer : il
compte, via la Performance API du navigateur, les ressources chargées, en
séparant celles de cette origine des requêtes vers un tiers. Le second compteur
reste à zéro.

<div align="center">
<img src="docs/screenshot-confidentialite.png" alt="L'écran Confidentialité : 0 requête vers un tiers, compté par le navigateur" width="900">
</div>

Ce qui rend la garantie crédible plutôt que déclarative :

- une CSP stricte, sans `unsafe-inline` ni `unsafe-eval`, qui **interdit au
  navigateur** de contacter une autre origine (`wasm-unsafe-eval` et `blob:`
  sont les seules exceptions, pour ffmpeg.wasm), plus `frame-ancestors`,
  `base-uri` et `form-action` à `'none'` ;
- un service worker qui rend l'application utilisable **hors ligne** dès la
  deuxième visite ;
- aucune étape de compilation : ce qui est servi est exactement ce qui est
  écrit ici, lisible ligne à ligne ;
- les secrets saisis (clé HMAC, secret JWT, parts Shamir) restent en mémoire et
  ne sont jamais écrits dans le `localStorage`.

Tout ce qui doit être conservé (réglages, contenu des outils, compteurs) est
écrit dans le `localStorage` au fil de la frappe : **il n'y a jamais de bouton
« enregistrer »**. L'interface existe intégralement en français et en anglais,
et la bascule se fait sans recharger la page ni perdre la saisie en cours.
Sous les favoris, « Derniers utilisés » garde les 3 derniers outils ouverts,
du plus récent au plus ancien et sans doublon, dans le même navigateur.

Ce qui est trop lourd pour le `localStorage` (la toile Paintbrush, sa
sélection flottante et ses derniers pas d’annulation, les photos d’un collage,
la dernière analyse du spectrogramme audio avec son fichier, l’image du flou
sélectif et les traits de son masque)
va dans l’IndexedDB du même navigateur, par `js/blob-store.js` : un
rechargement ou une fermeture ne perd pas le travail en cours. Restent
volontairement hors stockage les secrets (voir plus haut) et les vidéos et
pistes audio chargées dans les outils de découpe, trop lourdes : leurs
réglages, eux, sont gardés.

## Les outils

176 outils, 13 familles. Le détail de ceux dont la mise en œuvre mérite une
explication — ce qu'ils refusent de faire, et pourquoi — est dans
**[docs/outils.md](docs/outils.md)**.

| Famille | | Ce qu'on y trouve |
|---|--:|---|
| Encodage | 18 | Base64/32/58/85, URL, entités HTML, JSON, XML, YAML, TOML, CSV, protobuf brut, `data:`, gzip/deflate, IEEE 754, octets et points de code |
| Texte | 18 | casse, Unicode stylé, caractères invisibles et homoglyphes, bannières ASCII, emoji, slug, statistiques, listes de lignes, regex, Markdown, masquage, alphabet OTAN, formatage SQL |
| Crypto | 13 | empreintes MD5/SHA et vérification de fichier, AES-GCM, HMAC, TOTP, bcrypt, clés SSH, paires RSA/EC, JWT, X.509 et CSR, signatures d’un PDF, Shamir, BIP-0039 |
| Générateurs | 7 | UUID v4/v7, NanoID, ULID, mots de passe, phrases de passe, octets aléatoires, faux texte et données factices, `.gitignore` |
| Web | 18 | couleurs et contraste WCAG, roue chromatique et harmonies façon Adobe Color, palette d'une image, courbes cubic-bezier et dégradés CSS, QR code (génération et lecture), codes-barres, curl → fetch, balises meta, punycode, décodeur de liens de protection (SafeLinks, Proofpoint, Barracuda, Mimecast), visionneuse HAR, analyseur d'en-têtes HTTP, SVG, favicons |
| Temps | 7 | cron, dates et timestamps, calcul entre deux dates, heure de fin d'un lot, durées ISO 8601, comparateur d'exécution, fuseaux horaires |
| Système | 10 | chmod, sous-réseaux IPv4 et IPv6, plages ↔ CIDR, ULA, adresses MAC (base OUI embarquée), vidage hexadécimal, informations navigateur, docker run → compose |
| Outils | 11 | compteurs, timers, tâches, chronomètre, calculatrice, convertisseur d'unités, pourcentages, aides-mémoire, validateurs d'identifiants, numéros de téléphone, tables de référence |
| Jeux de société | 13 | tirage au sort (liste, dés en notation complète, pile ou face, mélange, équipes, graine reproductible), tirage tactile au doigt, feuille de score, horloge de tour, rôles secrets, mots d'ambiance, buzzer, paquet de cartes, comptes de tarot et de belote, équipes équilibrées sous contraintes, bingo et loto, vote secret, sélecteur de jeu |
| Maths utiles | 21 | triangle, aires et volumes, règle de trois, pente, statistiques, fractions, intérêts et prêt, loi d'Ohm, calculateur de câble, probabilité de collision, Blondel, entiers, équations, Bayes, combinatoire, incertitude, A/B, cercle, décibels, prix au kilo |
| Entrées et sorties | 15 | caméra, test de microphone, test de haut-parleurs et de casque, sonneries RTTTL, sonomètre, moniteur MIDI, test tactile et stylet, test de souris et de pointeur, testeur de clavier, inspecteur de presse-papiers, capteurs et orientation, taux de rafraîchissement et de sondage, test de dalle d’écran, mesure de latence d’entrée, testeur de manette |
| Média | 23 | découpe vidéo et audio, spectrogramme audio avec sonie et coupures d’encodeur, vidéo → GIF, conversion et redimensionnement d'images, métadonnées EXIF, photo pour mail sans métadonnée et sous 1 Mo, recadrage interactif à la loupe, flou sélectif au surligneur, détecteur SynthID heuristique (Fourier, carte du motif, C2PA), filigrane, collage photo, collage audio et vidéo, créateur de mèmes, simulateur de conversation avec export PNG, signature au stylo bille en PNG transparent, signature manuscrite d'un PDF, découpe, fusion et réorganisation des pages d'un PDF, Paintbrush, réplique de Paint de Windows XP et de ses 16 outils |
| Multimédia et hi-fi | 2 | calculatrice de vidéoprojection, ratio d'aspect et dimensions |

## Faire tourner en local

### Avec Docker (application complète)

L'image vendorise ffmpeg.wasm et sert le tout derrière nginx, avec les en-têtes
`COOP`/`COEP` que réclame son mode multi-thread. Elle écoute sur le port
**8080** en utilisateur `nginx`, sans aucun privilège :

```sh
docker build -t swiss-army-knife .
docker run --rm -p 8080:8080 \
  --read-only --cap-drop ALL --security-opt no-new-privileges \
  --tmpfs /tmp:rw,noexec,nosuid,size=16m \
  swiss-army-knife
```

Puis <http://localhost:8080>.

### Sans Docker (n'importe quel serveur statique)

`public/` est l'application, servable telle quelle :

```sh
python3 -m http.server -d public 8080
# ou : npx serve public
```

Les bibliothèques vendorisées à la construction de l'image ne sont pas là dans
ce mode : la découpe vidéo, la conversion vidéo → GIF (ffmpeg.wasm) et la
signature d'un PDF (pdf.js, pdf-lib) affichent un message clair ; tous les
autres outils fonctionnent, découpe audio comprise. Pour les avoir en local,
les déposer à la main sous les chemins que le `Dockerfile` sert
(`public/vendor/…`, ignoré par git) :

```sh
npm install --ignore-scripts --no-save pdfjs-dist@6.3.289 pdf-lib@1.17.1
mkdir -p public/vendor/pdfjs public/vendor/pdf-lib
cp node_modules/pdfjs-dist/build/pdf.min.mjs        public/vendor/pdfjs/pdf.js
cp node_modules/pdfjs-dist/build/pdf.worker.min.mjs public/vendor/pdfjs/pdf.worker.js
cp -r node_modules/pdfjs-dist/{cmaps,standard_fonts,wasm,iccs} public/vendor/pdfjs/
cp node_modules/pdf-lib/dist/pdf-lib.esm.min.js     public/vendor/pdf-lib/pdf-lib.js
```

> Attention : servi ainsi, sans nginx, le site perd la CSP et tous les en-têtes
> de sécurité. C'est bon pour un aller-retour de développement, jamais pour une
> mise en ligne.

## Sécurité

L'application est publique et n'a pas de serveur applicatif : le seul risque qui
compte est un rebond vers l'infrastructure qui l'héberge. Le modèle de menace,
ce que l'image garantit et ce que le déploiement doit garantir de son côté sont
dans **[SECURITY.md](SECURITY.md)**. `test/hardening.test.js` fige l'ensemble :
un test rouge y signale une protection perdue, pas un test à corriger.

## Tests

Aucune dépendance : le lanceur de tests intégré à Node (≥ 18) suffit.

```sh
node --test test/*.test.js
```

Un fichier par outil ou par brique pure ; le détail de ce que couvre chacun est
dans **[docs/tests.md](docs/tests.md)**.

## Architecture

Aucun bundler, aucune étape de build : des modules ES servis tels quels.

```
public/
  index.html          coquille ; charge boot.js (thème sans flash) puis js/main.js
  css/themes.css      TOUT l'aspect graphique : un thème = un bloc [data-theme]
  css/app.css         mise en page et composants, uniquement des variables sémantiques
  js/main.js          navigation, routage par ancre, palette de commandes
  js/home-view.js     l'accueil : le TUI « L'Établi console » (invite, onglets, listing)
  js/registry.js      catalogue des outils (métadonnées + import paresseux)
  js/i18n.js          moteur de langue : t(), pluriels, bascule à chaud
  js/i18n/{en,fr}.js  catalogues de traduction, une clé par chaîne visible
  js/theme.js         moteur d'apparence (thème, mode, accent, densité, arrondi)
  js/store.js         persistance localStorage, export / import / effacement
  js/blob-store.js    brouillons lourds (images, fichiers) dans IndexedDB
  js/ui.js            fabrique de DOM (`h`), toasts, copie, téléchargement
  js/workbench.js     l'établi : menus à gauche, zone de travail à droite, sans défilement
  js/offline.js       service worker : enregistrement et diffusion de l'état
  js/trusted.js       Trusted Types : les politiques des puits d'URL de script
  js/privacy-view.js  écran Confidentialité (état hors ligne, moniteur réseau)
  js/tools/<id>.js    un module par outil, chargé à la demande
  js/lib/             fonctions pures et testées, et les données vendorisées
                      (BIP-0039, tables Unicode, base OUI, catalogue emoji),
                      chacune avec son module `-meta` qui dit origine et licence
  js/workers/         hors du fil principal : regex, bcrypt, lecture de QR code, ffmpeg
  vendor/qrcode.js    qrcode-generator 1.4.4 (MIT), épinglé et relu
scripts/              maintenance hors application (dictionnaires et données vendorisées)
```

### Ajouter un outil

1. Écrire `public/js/tools/<id>.js` qui exporte par défaut `{ id, mount(root) }`.
2. Ajouter `{ id, category, icon }` dans `TOOLS` (`js/registry.js`).
3. Déclarer `tool.<id>.name`, `.desc` et `.keywords` dans **les deux**
   catalogues i18n (`test/i18n.test.js` échoue si l'un dérive de l'autre).
4. Mettre les fonctions pures dans `js/lib/` et les couvrir dans `test/`.

Conventions : jamais d'`innerHTML` sur une donnée utilisateur (la fabrique `h()`
crée des nœuds texte), l'état passe par `store()` donc il se sauvegarde seul,
tout calcul lourd part dans un worker, et toute chaîne affichée passe par `t()`.

Un formulaire s'écrit avec `field(étiquette, contrôle, indication)` et se pose
dans une `.row`, une `.grid2` ou une `.grid3` : l'alignement vertical est
l'affaire d'`app.css`, qui étire chaque champ sur la hauteur de sa ligne,
garde les étiquettes en haut et pose les contrôles sur une même ligne de base.
Un outil n'a donc rien à régler — ni `align-items` posé à la main, ni espace
ajouté pour rattraper une indication absente. La seule règle à respecter est
l'ordre des enfants du champ : le contrôle est toujours le dernier
(`test/form-alignment.test.js` le vérifie).

Penser à incrémenter `VERSION` dans `public/sw.js` à chaque version : c'est ce
qui purge le cache hors ligne des visiteurs, et ce qui leur fait passer à la
nouvelle version. Une page ouverte depuis moins de 8 secondes (un F5, une
application qu'on vient de lancer) se recharge seule dès que le nouveau
service worker a pris la main ; au delà, un bandeau propose « Recharger »,
pour ne jamais effacer une saisie en cours. Une application laissée ouverte
cherche une nouvelle version quand elle revient au premier plan et toutes les
30 minutes (`public/js/offline.js`).

### Disposer un outil : l'établi

Un outil qu'on manipule (réglages d'un côté, aperçu ou résultat de l'autre)
se pose sur l'**établi** de `js/workbench.js` plutôt que sur une pile de
cartes : un panneau de menus à gauche, en onglets (`wb.sec.*` pour les
libellés communs : Entrée, Réglages, Style, Export, Aide…), ses actions
principales épinglées en bas, et la zone de travail à droite. L'ensemble est
calé sur la hauteur de l'écran : **la page ne défile jamais**, seuls le
panneau ou la zone de travail défilent s'il le faut. Sous 700 px de large, la
zone de travail passe au-dessus des menus. Le Créateur de mèmes est l'exemple
de référence ; `wbPanes()`/`wbPane()` donnent les volets entrée/sortie des
outils de texte, `wbGroup()` les sous-parties d'un menu.
Quand un menu choisit aussi le mode de l'outil (Encoder, Décoder…),
`onSelect(id)` prévient l'outil à chaque ouverture. Un convertisseur bâti sur
`lib/converter.js` est posé sur l'établi sans rien écrire : ses modes et
`extra` vont dans « Réglages », `sections` et `help` ajoutent des menus.

Un outil dont la zone de travail change avec le mode (bcrypt, bip39, Shamir,
paire de clés) l'enveloppe dans un `.wb-host` dont il remplace le contenu
depuis `onSelect`, qui est aussi appelé à la première ouverture. Une liste ou des cartes (et non un
textarea) s'étirent et défilent dans un volet ou dans la zone avec
`.wb-scroll`. Le libellé commun `wb.sec.verify` (Vérification) sert aux
outils qui comparent une valeur attendue.

Un outil migré s'inscrit dans `test/workbench-tools.mjs`, et
`node test/workbench.browser.mjs` (`WB_URL`, `PLAYWRIGHT_MODULE`,
`CHROMIUM_PATH`) vérifie dans Chromium, au bureau et aux largeurs d'un téléphone
pliant plié et déplié, qu'il tient dans l'écran sans défilement de page.

### Changer l'apparence, ajouter une langue

Toute la peau tient dans `public/css/themes.css` : un thème = un bloc
`[data-theme="…"][data-mode="dark"]` et son pendant `light`, plus son id dans
`THEMES` et son libellé d'aide dans les deux catalogues. Les outils n'utilisent
que des variables sémantiques (`--surface`, `--fg-muted`, `--accent`…).

Pour une troisième langue : `js/i18n/<id>.js` avec les mêmes clés, inscrit dans
`LANGS` et `CATALOGS` (`js/i18n.js`). Les pluriels passent par `tn()`
(`Intl.PluralRules`), les nombres et dates par `num()` et `locale()`.

### Régénérer les données vendorisées

Les dictionnaires BIP-0039 et les tables de noms Unicode sont repris mot pour
mot de leur source amont, avec l'empreinte sha256 du fichier d'origine inscrite
en tête de chaque module et revérifiée par les tests. Les régénérer est le seul
moment où le dépôt sort sur le réseau — jamais l'application :

```sh
node scripts/fetch-bip39.mjs
node scripts/fetch-unicode-names.mjs
node --test test/*.test.js
```

## Origines

Les concepts repris d'`it-tools` et de quelques petits utilitaires sont
refondus ici dans une seule application, sans dépendance et sous une seule
interface. `public/vendor/qrcode.js` est `qrcode-generator` 1.4.4 (MIT),
épinglé et relu ; ses tables normatives servent aussi au lecteur de QR code,
dont le décodeur est écrit ici. ffmpeg.wasm (découpe vidéo), pdf.js et pdf-lib
(signature, découpe, fusion et réorganisation d'un PDF) sont vendorisés à la construction de l'image, en versions
exactes et servis depuis notre origine.

[`design/homepage/`](design/homepage/README.md) garde les six propositions de
refonte de l'accueil : la nº 6, « L'Établi console », a été retenue. Le dossier
est en dehors de `public/`, et un test vérifie que rien n'en est servi.

## Licence

[MIT](LICENSE).
