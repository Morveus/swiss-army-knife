# Les outils en détail

Ces notes documentent les outils dont la mise en œuvre mérite une explication :
ce qu'ils font, ce qu'ils refusent de faire, et pourquoi. Le catalogue complet,
famille par famille, est dans le [README](../README.md#les-outils).

## Décodeur de liens de protection

Une passerelle de messagerie réécrit les liens des courriels entrants pour
passer par elle. Retrouver l'adresse d'origine est le premier geste d'une
analyse de courriel douteux — et le faire sur un site en ligne revient à
publier à la fois le lien suspect et l'identifiant du destinataire qu'il
transporte. L'outil le fait dans l'onglet, sans rien demander au réseau.

Sont reconnus : Microsoft SafeLinks, Proofpoint URL Defense v1, v2 et v3,
Barracuda Link Protection, Mimecast, et les redirections usuelles à paramètre
(`url=`, `u=`, `q=`, et une vingtaine d'autres noms). Le déballage est
enchaîné : un lien réécrit qui en contient un autre est déplié étape par
étape, et le chemin complet est affiché, passerelle par passerelle.

### Ce que l'outil refuse de faire

**Il n'ouvre rien.** L'adresse retrouvée est affichée dans un `code`, jamais
dans un `a href` : un lien réputé hostile ne doit pas pouvoir s'ouvrir d'un
clic distrait. Le seul geste offert est de la copier.

**Il ne résout rien.** Aucune requête n'est faite vers l'adresse analysée, ni
vers la passerelle. Tout se lit dans le lien lui-même.

**Il ne devine pas.** Mimecast ne transporte pas l'URL : son lien ne porte
qu'un identifiant opaque que seule la passerelle sait relire. L'outil le dit
plutôt que d'inventer une cible.

### L'identifiant du destinataire

SafeLinks range dans `data`/`sdata`, Proofpoint dans `r`/`m` ou son jeton de
fin, Barracuda dans `c`, de quoi identifier le destinataire du courriel. Ces
paramètres disparaissent au déballage : l'outil les affiche tous, et marque
« donnée personnelle » ceux qui désignent une personne — c'en est une, et elle
n'a pas à être recopiée dans un service tiers.

### L'entrée est réputée hostile

Le lien est collé depuis un courriel : replié sur plusieurs lignes, entre
chevrons, avec des `&amp;` et les coupures `=\n` du quoted-printable. Il est
remis d'aplomb avant lecture, sans jamais être interprété.

Le décodeur (`public/js/lib/link-unwrap.js`) est pur et borné de partout :
8 000 caractères d'entrée au plus, 8 déballages successifs, 64 paramètres lus,
aucune récursion, les cycles coupés, et les paramètres rangés dans un tableau
plutôt que dans un objet dont les clés viendraient du dehors — la pollution de
prototype n'a pas de prise. Un lien tronqué ou doublement encodé donne un refus
lisible, jamais une exception.
## Formatage SQL

Un formateur de **texte**, et l'interface le dit : rien n'est exécuté, aucune
connexion n'est ouverte, aucun sens n'est prêté aux identifiants. C'est la
distinction qui compte, parce qu'un outil qui « comprend » une requête invite à
lui en confier une vraie, avec ce qu'elle transporte de noms de tables et de
constantes.

**Le tokeniseur est la seule pièce qui lit vraiment le texte.** Une passe, sans
récursion, chaque tour consommant au moins un caractère : la boucle se termine
donc sur n'importe quelle entrée. Chaque jeton garde son texte d'origine intact,
et recoller les jetons bout à bout rend exactement l'entrée — c'est le contrat
que les tests vérifient, et c'est ce qui garantit qu'une réindentation ne change
que les espaces. Chaînes, chaînes citées en dollar (`$tag$…$tag$`), identifiants
cités et commentaires ne sont jamais réécrits.

**Une requête tronquée se formate quand même.** Chaîne jamais refermée,
commentaire de bloc laissé ouvert, parenthèse orpheline : le jeton court jusqu'à
la fin du texte, le formateur rend un résultat, et l'interface affiche un
avertissement — parce que le texte rendu n'est alors plus garanti équivalent à
ce qui a été collé.

Les bornes sont explicites : 400 000 caractères, 200 000 jetons, 64 niveaux
d'imbrication réels. Au-delà, l'outil refuse avec un message, il ne rame pas.

Les dialectes — standard, PostgreSQL, MySQL, SQLite — ne changent que deux
choses : le vocabulaire réservé (donc la casse et la coloration) et les
conventions de citation (`` ` `` de MySQL, `[…]` de SQLite, `"…"` lu comme une
chaîne sous MySQL, échappements antislash). La structure du texte produit, elle,
ne dépend pas du dialecte.

La minification retire les commentaires, et le dit. Ce n'est pas un oubli : une
requête repliée sur une seule ligne ferait avaler par un `--` tout ce qui le
suit.
## Numéros de téléphone

Vérifier qu'un numéro est plausible, savoir d'où il vient, et l'écrire en
E.164 : le geste qui précède l'insertion en base ou l'envoi à une passerelle.
L'outil rend les quatre écritures — E.164, internationale, nationale et URI
`tel:` de la RFC 3966 — l'indicatif de pays, l'indicatif régional quand le
plan permet de le découper, et le type probable de la ligne. Un mode par lot
prend un numéro par ligne et sort un tableau, les lignes refusées gardant leur
raison.

Trois décisions font l'outil :

- **Les tables sont dans le dépôt, et elles disent leur âge.** Les indicatifs
  de pays viennent de la recommandation E.164, les règles nationales des plans
  publiés par les régulateurs ; `js/lib/phone-meta.js` porte l'origine et la
  version, `js/lib/phone-data.js` les tables elles-mêmes, importées seulement
  à l'ouverture de l'outil. Aucune requête réseau, ici comme ailleurs.
- **Chaque verdict annonce sa fiabilité.** Une quarantaine de plans nationaux
  sont détaillés (longueurs, préfixes de service, découpage) ; les autres
  indicatifs ne donnent que l'origine, et l'outil le dit — « fiabilité faible »
  plutôt qu'un type inventé. Là où le plan lui-même ne sépare pas le fixe du
  mobile (Amérique du Nord, Danemark, Mexique), le type rendu est « fixe ou
  mobile », et non un tirage au sort.
- **Les numéros ne sont pas enregistrés.** Un numéro désigne une personne.
  Comme pour les identifiants normalisés, seuls les réglages qui ne disent
  rien de personne — le pays par défaut, le mode d'affichage — survivent à la
  fermeture de l'onglet.

L'outil vérifie une **forme**, jamais une existence : un numéro plausible peut
n'être attribué à personne, et savoir chez quel opérateur il vit demanderait
une base mise à jour toutes les semaines et une requête réseau.

## Paintbrush

Une réplique fonctionnelle de **Paint sous Windows XP**, dans la famille Média.
L’outil se présente comme une fenêtre XP (thème Luna) : barre de titre, barre
de menus, boîte à outils verticale, palette en bas à gauche, barre d’état. Les
couleurs de la fenêtre sont celles de l’original et ne suivent pas le thème de
l’application : c’est une fenêtre dessinée dans la page.

**La fenêtre tient dans son conteneur.** Hors plein écran, elle prend la
largeur de la vue et la hauteur restante sous l’en-tête de page, recalculées au
redimensionnement ; la toile défile dans sa zone grise, comme dans Paint, et
les menus et boîtes de dialogue s’ouvrent à l’intérieur de la fenêtre. Le
**plein écran** passe par l’API Fullscreen (Affichage › Plein écran, F11, le
bouton d’agrandissement ou un double clic sur la barre de titre) ; sans elle,
la fenêtre occupe tout le cadre du navigateur et Échap l’y ramène.

Les **menus** reprennent ceux de l’original, avec leurs lettres soulignées
(Alt+lettre, F10 et les flèches au clavier), leurs raccourcis affichés et leurs
entrées grisées quand elles ne s’appliquent pas :

- **Fichier** : Nouveau, Ouvrir, Enregistrer, Enregistrer sous (nom du fichier,
  PNG ou JPEG), Quitter ;
- **Édition** : Annuler, Répéter, Couper, Copier, Coller, Effacer la sélection,
  Sélectionner tout, Copier vers (la sélection en PNG), Coller à partir de ;
- **Affichage** : boîte à outils, palette, barre d’état, barre des attributs de
  texte, Zoom (taille normale, grande taille, personnalisé, ajuster à la
  fenêtre, grille des pixels à partir de 400 %), Afficher l’image, Plein écran ;
- **Image** : Retourner/Faire pivoter, Étirer/Incliner, Inverser les couleurs,
  Attributs (la taille de l’image), Effacer l’image, Dessin opaque ;
- **Couleurs** : Modifier les couleurs (les 48 couleurs de base, 16 couleurs
  personnalisées, nuancier et composantes RVB), Permuter les couleurs ;
- **?** : Rubriques d’aide, À propos.

Les opérations du menu Image portent sur la sélection quand il y en a une, sur
toute l’image sinon. Le navigateur garde pour lui Ctrl+N, Ctrl+T, Ctrl+W et
Ctrl+PgPréc/PgSuiv : ces raccourcis de Paint gagnent Alt (Ctrl+Alt+N pour
Nouveau, par exemple). F11 bascule le plein écran de la fenêtre et Ctrl+F
affiche l’image seule, comme « Afficher l’image » dans Paint.

La boîte à outils reprend les **seize outils**, dans leur ordre habituel, sur
deux colonnes : sélection libre, sélection rectangulaire, gomme, remplissage,
pipette, loupe, crayon, pinceau, aérographe, texte, ligne, courbe, rectangle,
polygone, ellipse et rectangle arrondi. Le **cadre d’options** sous les outils
change avec l’outil, comme dans Paint : cinq épaisseurs de trait, douze
pinceaux, quatre tailles de gomme, trois d’aérographe, les facteurs de la loupe,
opaque ou transparent pour les sélections et le texte, contour, contour et
remplissage, ou remplissage seul pour les formes. Ctrl et + ou - du pavé
numérique dépassent ces tailles. La pipette et la loupe rendent la main à
l’outil précédent. La **barre des attributs de texte** (police, taille, gras,
italique, souligné) flotte au-dessus de la toile avec l’outil Texte.

La toile commence à **1000 × 1000 pixels** et se redimensionne par ses trois
poignées bleues ou par Image › Attributs, entre 1 et 8192 pixels par côté et
16 mégapixels au plus ; le dessin est gardé, la place ajoutée prend la couleur
d’arrière-plan. Clic gauche dessine en couleur de premier plan, clic droit (ou
appui long sur la palette) en couleur d’arrière-plan ; un double clic sur la
palette redéfinit la case. La barre d’état décrit l’outil ou le menu survolé et
donne la position du pointeur et la taille de la sélection ou de la forme en
cours.

Une image se colle avec **Ctrl+V**, Édition › Coller ou Coller à partir de, ou
en la déposant sur la toile : elle devient une sélection posée en haut à gauche
de la partie visible, et la toile s’agrandit si nécessaire. Fichier › Ouvrir
remplace l’image (et s’annule). Une sélection se déplace à la souris ou aux
flèches et s’étire par ses coins ; Entrée la pose, Échap l’annule. Les courbes
se dessinent en trois gestes : une ligne, puis deux courbures. Un polygone se
ferme par un double clic, un retour sur son premier point ou Entrée. Maj
contraint les lignes et les proportions des formes. Le texte se pose d’un clic
à côté ou par Ctrl+Entrée ; Entrée y ajoute une ligne. Sur écran tactile, un
doigt dessine, deux doigts déplacent la toile et pincent pour zoomer.

Si le navigateur refuse l’accès au presse-papiers, le collage au clavier et
Coller à partir de restent disponibles ; pour la copie, Copier vers fournit la
sélection sous forme de fichier. Les erreurs s’affichent dans une boîte de
message de la fenêtre, visible aussi en plein écran.

Tout le traitement reste local. Les fichiers sont limités à 32 Mio et la
mémoire de l’historique est bornée. **Le travail survit à un rechargement et à
une fermeture** : la toile, une sélection encore flottante (une image collée
pas encore validée) et les 10 derniers pas d’annulation et de rétablissement
sont écrits dans l’IndexedDB du navigateur (`js/blob-store.js`), en PNG après
chaque pause de 600 ms. Quand la page se masque ou se ferme, il n’y a plus le
temps d’encoder un PNG : ce qui n’est pas encore encodé part en pixels bruts,
écrits sans attendre, et un rechargement immédiat ne perd pas le dernier trait.
Les couleurs, l’outil choisi et le zoom passent par le `localStorage`.
Fichier › Nouveau remplace le brouillon (et s’annule comme le reste) ;
**Réglages › Tout effacer** vide aussi l’IndexedDB. Seuls une zone de texte
encore en cours de saisie et un polygone ou une courbe pas encore validés ne
sont pas gardés.

## Photo pour mail

Une photo, un geste : elle ressort en JPEG, dans le bon sens, sans aucune
métadonnée, et sous la limite choisie (1 Mo par défaut). C'est l'outil pour
joindre une photo de téléphone à un mail sans y joindre aussi l'endroit où
elle a été prise.

**L'orientation d'abord, l'étiquette ensuite.** Un téléphone enregistre
souvent ses photos couchées avec une étiquette EXIF « tourner de 90° ».
Retirer l'étiquette sans redresser les pixels ferait basculer la photo :
l'orientation est donc appliquée au canvas avant le réencodage. Comme
`image-convert`, l'outil demande au navigateur s'il l'applique déjà lui-même
(un JPEG de 2 × 1 étiqueté revient en 1 × 2 ou non), pour ne jamais tourner
deux fois. Ce code canvas est partagé dans `public/js/image-canvas.js`.

**La taille d'abord, la qualité en dernier recours.** La qualité visée est de
90 %. `fitUnderTarget()` essaie la photo entière ; si elle est trop lourde,
elle estime le côté qui tient (le poids d'un JPEG croît à peu près avec le
nombre de pixels, donc le côté avec la racine du rapport), puis resserre
l'encadrement jusqu'à 1 % près, en une poignée d'encodages et jamais deux
fois la même taille. Ce n'est qu'une fois arrivée à 1280 px de côté long que
la qualité baisse, par pas de 5 points, jusqu'à 70 % au plus bas ; si une
qualité plus basse tient, la taille est cherchée à nouveau au-dessus du
plancher. Une limite intenable rend la photo la plus légère obtenue, signalée.
La limite se compte comme un client mail : 1 Mo = 1 000 000 octets.

**La preuve est lue sur les octets produits.** Le canvas ne recopie aucune
métadonnée ; `finalizeJpeg()` repasse quand même `stripMetadata()` sur le
JPEG produit, puis relit le résultat : « Aucune métadonnée » ne s'affiche que
si plus aucun bloc EXIF, XMP, IPTC, ICC ni commentaire n'y figure, et « GPS
retiré » seulement si la photo d'origine en portait un. Le poids affiché est
celui de ces octets-là, qui sont ceux téléchargés ou partagés. Une image
transparente est posée sur du blanc (le JPEG n'a pas de transparence).

**Un nom neutre.** Le fichier produit ne reprend jamais le nom d'origine, qui
contient souvent la date et l'heure de la prise : `photo.jpg` par défaut,
numéroté pour un lot, le préfixe étant réglable.

**Partager.** Quand le navigateur sait partager un fichier (Web Share API,
`navigator.canShare({ files })`), un bouton Partager ouvre la feuille de
partage du système : l'application de mail reçoit directement la photo.
Ailleurs, seul Télécharger est proposé. Le HEIC n'est accepté que si le
navigateur sait le décoder ; sinon l'outil le dit, sans rien envoyer nulle part.

La logique est dans `public/js/lib/photo-mail.js`, testée sous Node :
`test/photo-mail.test.js`.

## Recadrage d'image

Déposer une image, tracer un rectangle, l'ajuster, télécharger la découpe. Un
outil banal, sauf sur deux points où la plupart des recadreurs en ligne
trichent : la précision, et le trajet de l'image.

**Le rectangle vit dans les pixels de l'original, jamais dans ceux de
l'écran.** L'image est affichée à l'échelle pour tenir dans le cadre — une
photo de 4 000 px l'est autour de 0,22 — et toute la tentation est de faire
l'arithmétique sur ce qui est affiché puis de remultiplier à la fin. La
position du pointeur est donc convertie une fois, à l'entrée, et tout ce qui
suit — création, déplacement, redimensionnement, ratio, flèches du clavier —
compte en entiers de l'image source. C'est ce qui fait qu'une sélection
annoncée 800 × 600 sort en 800 × 600, et non en 799 × 601.

**La loupe lit l'image en pleine résolution, pas l'aperçu.** Agrandir l'aperçu
montrerait le même flou, en plus gros : la fenêtre de zoom va donc chercher ses
pixels dans le canevas d'origine, et les dessine sans lissage. Au bord de
l'image, le rectangle source est *découpé* et la destination décalée d'autant,
plutôt que laissé à `drawImage` — qui, lui, réétale silencieusement une source
qui dépasse. Le pixel visé reste ainsi au centre du réticule, y compris dans le
coin, c'est-à-dire exactement là où viser au pixel près a un intérêt. La
fenêtre se place enfin sur la première des quatre diagonales qui tient
entièrement dans le cadre, ce qui la garantit visible et jamais sous le
curseur.

**Un ratio imposé rétrécit, il ne déplace pas.** Tirer le bord est garde le
bord ouest où il est ; tirer le coin nord-ouest garde le coin sud-est. Quand la
forme demandée ne tient plus dans l'image, elle est réduite en gardant son
ancre — une contrainte qui déplacerait le point fixe donnerait une poignée qui
fuit sous le curseur. La touche Maj pendant un glissé verrouille le ratio
courant, les flèches déplacent la sélection d'un pixel (dix avec Maj), et
Alt + flèches déplacent la poignée active.

**Rien ne sort de l'onglet, et rien n'est conservé.** L'image est décodée dans
un canevas hors écran, découpée dans un second, et oubliée au démontage de
l'outil ; seuls les réglages (ratio, zoom de la loupe, qualité JPEG) atteignent
le `localStorage`. L'orientation EXIF est appliquée aux pixels au décodage,
sans quoi le recadrage serait pris dans une image que l'utilisateur ne regarde
pas. La sortie est en PNG, sauf si l'entrée était un JPEG — reconnu à ses
octets d'en-tête, pas à son extension — auquel cas elle le reste.

La géométrie est dans `public/js/lib/image-crop.js`, hors du DOM et testée sous
Node : `test/image-crop.test.js`.

## Flou sélectif

Coller une image (Ctrl+V n'importe où dans la page, sans bouton à viser ni
champ à cibler), la déposer ou la choisir, peindre au surligneur ce qui doit
rester net, exporter : tout le reste est flouté, avec des bords doux, à la
résolution de l'original.

**Un établi, pas une pile de panneaux.** La barre d'outils est à gauche,
l'image à droite, centrée et ajustée dans toute la place restante ; la hauteur
est calculée pour que l'ensemble tienne sous l'en-tête sans faire défiler la
page. Sous 700 px de large, la barre devient une colonne d'icônes, et les
épaisseurs comme les réglages du flou s'ouvrent dans un panneau posé sur
l'image.

**Un doigt peint, deux doigts déplacent et zooment.** Les pointeurs passent
par un arbitre (`createGestures`, sans DOM et testé) : la souris peint du
bouton principal et déplace du bouton du milieu ou avec Espace ; le stylet
peint, et tant qu'il touche l'écran les doigts sont ignorés, pour que la paume
posée sur une tablette ne pince ni ne peigne ; un stylet qui se pose pendant
qu'un « doigt » peint reprend la main ; un deuxième doigt abandonne le trait
commencé par le premier (c'était le début d'un pincement) ; quand l'un des deux
se lève, l'autre ne fait plus que déplacer, jusqu'à ce que tous soient levés.
Le point de l'image pincé reste entre les doigts, le point sous la molette
reste sous le curseur, et l'image ne peut pas quitter l'écran.

**L'aperçu ne peut pas mentir.** Le résultat est une seule toile à la
résolution de l'original : la copie floutée, puis l'original découpé par le
masque adouci, par-dessus. L'aperçu dessine cette toile à l'échelle de
l'écran, l'export l'encode telle quelle : le parcours navigateur compare les
deux, pixel à pixel. Le flou est calculé sur une copie réduite (2 mégapixels
au plus, et jamais plus fine qu'il ne faut pour un sigma donné) puis agrandi :
une image floutée n'a plus de détail à perdre, et le calcul reste borné
quelle que soit la photo. Le masque, 4 mégapixels au plus, est adouci de la
même façon. Les deux calculs sont des gaussiennes en trois passes de boîtes,
en alpha prémultiplié pour qu'un pixel transparent ne déteigne pas, dans un
worker. L'intensité et la douceur sont des parts du petit côté de l'image :
le même réglage donne le même rendu sur une vignette et sur une photo de
40 mégapixels.

**Le masque est fait de traits, pas de pixels.** Chaque trait est gardé en
vecteurs (mode, épaisseur, points, en pixels de l'original) ; annuler ou
rétablir rejoue la liste. Effacer le masque est un pas d'historique comme un
autre, donc Ctrl+Z le rend. L'épaisseur est choisie en pixels d'écran : zoomer
donne un trait plus fin. La gomme corrige le masque.

**Rien ne sort de l'onglet.** L'image et ses traits sont gardés dans
l'IndexedDB du navigateur, pour qu'un rechargement reprenne le travail ; les
réglages vont dans le `localStorage`. La sortie garde le format de la source
quand il est JPEG ou WebP, PNG sinon.

Le calcul est dans `public/js/lib/selective-blur.js`, testé sous Node :
`test/selective-blur.test.js`. Le parcours navigateur
(`test/selective-blur.browser.mjs`) vérifie Ctrl+V, le cadrage, les gestes
tactiles réels, la douceur des bords et l'égalité de l'aperçu et de l'export.

## Testeur de manette

Trois questions devant une manette : est-ce que le navigateur la voit, est-ce
que tous les boutons répondent, et est-ce que les sticks dérivent ? Les deux
premières se règlent à l'œil ; la troisième est le mode de panne dominant des
manettes modernes, et c'est la seule qui demande un instrument.

**Une liste vide n'est pas une panne.** La Gamepad API ne révèle une manette
qu'après une interaction avec elle : branchée mais jamais touchée, elle
n'existe tout simplement pas pour la page. L'écran demande donc « appuie sur un
bouton » plutôt que d'afficher une liste vide, qui se lirait comme un
diagnostic alors qu'elle n'en est pas un. Il n'existe par ailleurs aucun
événement de mouvement : les valeurs sont relues à chaque image dans la boucle
`requestAnimationFrame`, arrêtée au démontage de l'outil.

**La zone morte se mesure au repos, et la mesure s'annule si on triche.** Un
stick relâché ne rend presque jamais (0, 0) : il rend un petit nuage, et c'est
le rayon de ce nuage qui dit s'il faut remplacer la manette. L'outil l'annonce
en pourcentage de course après trois secondes d'immobilité, en retenant le pire
rayon vu et non le dernier. Dès que le rayon dépasse 35 % de la course, la
fenêtre repart de zéro : une mesure prise pendant que la main est encore sur le
stick est un chiffre inventé, et un chiffre inventé est pire qu'un chiffre
absent. Les quatre paliers annoncés (propre, dérive légère, usé, à remplacer)
ne viennent d'aucune norme et sont donnés pour ce qu'ils sont : des repères
d'usage.

**Deux tours ne se comptent pas en additionnant des angles signés.** Un
aller-retour rendrait zéro alors que le bord a bien été parcouru. L'outil
accumule donc le chemin angulaire, en valeur absolue, et exige en plus que les
seize secteurs du cercle aient été visités : sans cette seconde condition, une
oscillation rapide au même endroit vaudrait « deux tours ». Une fois les deux
tours faits, la course maximale atteinte par axe dit si une butée est usée.

**Hors mapping standard, la silhouette mentirait.** L'ordre des axes et des
boutons n'est alors garanti par rien. La silhouette disparaît au profit d'une
grille d'index bruts, et les axes numérotés sont affichés dans tous les cas,
avec leur valeur. Un axe qui prend huit valeurs régulières entre -1 et 1 porte
une croix directionnelle plutôt qu'un stick : il est décodé comme telle, avec
une tolérance serrée (0,017 en valeur d'axe) pour qu'un stick analogique ne
soit jamais pris pour une croix en passant près d'une marche.

**Le seuil des gâchettes est annoncé pour ce qu'il est.** La valeur affichée
est celle lue à l'image où le navigateur a déclaré la gâchette enfoncée : une
borne supérieure du seuil réel, pas le seuil exact, puisque rien ne garantit
qu'une image tombe pile dessus. La valeur au repos est affichée à côté, parce
qu'une gâchette qui ne redescend pas à zéro est le symptôme, pas le seuil.

**La vibration n'est pas toujours là.** `vibrationActuator` manque sur beaucoup
d'attelages pilote/navigateur ; l'outil le dit et désactive ses curseurs plutôt
que de laisser croire à une manette muette. Les magnitudes et la durée envoyées
à `playEffect()` sont bornées avant l'appel, et le moteur est coupé au démontage
de l'outil.

## Test de dalle d'écran

Les mires qu'on cherche à l'ouverture du carton, ou devant un écran d'occasion
avant de sortir son argent : pixels morts, uniformité, banding, rémanence,
netteté, traînage. Aucune permission, aucun réseau, hors ligne.

**Le plein écran est le mode, pas une option.** Un pixel mort ne se voit pas à
côté d'une barre latérale, et un aplat jugé sur une page pleine de chrome est
jugé sur le chrome. La scène est une surcouche fixe qui remplit déjà la fenêtre
toute seule ; le plein écran est demandé *par-dessus* elle, si bien qu'un refus
— un iPhone, un kiosque — coûte les barres du navigateur, pas l'outil. Une fois
dedans : espace ou clic pour la mire suivante, les flèches pour naviguer, Échap
pour sortir, `H` pour les raccourcis, `I` pour la définition. Le nom de la mire
s'affiche deux secondes puis s'efface — une étiquette laissée sur un aplat finit
par être ce que l'œil juge —, et le pointeur se masque après un instant
d'immobilité.

**Les mires fines sont dessinées en pixels physiques.** Une grille d'un pixel
sur deux posée en pixels CSS sur une dalle à 1,5× n'est pas une grille, c'est un
mensonge sur la dalle : trois pixels physiques pour deux traits, rééchantillonnés
par le compositeur en quelque chose d'intermédiaire. Le canvas est dimensionné à
`largeur × devicePixelRatio` et rien ne le remet à l'échelle. L'outil affiche les
trois chiffres — rapport, pixels CSS, pixels physiques — et dit explicitement,
quand le rapport est fractionnaire, que le moiré qu'on va voir est celui de la
mise à l'échelle et non celui de la dalle.

**Le dégradé 6 bits est vraiment tramé.** Montrer un dégradé 8 bits et un
dégradé « 6 bits » quantifié sans tramage, c'est montrer deux fois la même
famille d'escalier. Le tramage est ordonné (matrice de Bayer 4 × 4), c'est-à-dire
ce que la modulation temporelle d'une vraie dalle 6 bits approche dans l'espace :
deux pixels voisins de même valeur d'entrée ne rendent pas la même sortie, et
l'œil intègre la moyenne. Un test le vérifie sur un bloc de 4 × 4, moyenne
comprise — sans quoi la mire pourrait redevenir silencieusement un huitième bit.

**Le test de rémanence est la seule chose de cette application qui puisse
abîmer le matériel qui l'exécute.** Un motif statique à fort contraste est
exactement ce qui vieillit une dalle OLED de façon inégale. Il est donc hors de
la séquence — appuyer sur espace ne peut pas tomber dessus, et un test parcourt
la séquence entière pour s'en assurer —, derrière un avertissement qui nomme
l'OLED et une case à cocher, et sa durée est une liste de quatre valeurs bornée
à cinq minutes plutôt qu'un champ libre. Le motif laisse ensuite place à un gris
uni, qui ne s'arrête pas tout seul : ce qu'on cherche s'efface en secondes ou en
minutes, c'est à l'œil de décider. Un `Wake Lock`, débrayable, évite que l'écran
se verrouille au milieu — et il est redemandé si l'onglet revient au premier
plan.

Les aplats pleine page sont peints par tuiles répétées plutôt que pixel à
pixel : sur un 4K en 2×, le dégradé tramé passe ainsi de 2,4 s à 0,16 s, et une
mire qui met deux secondes à s'afficher n'est pas une mire.

Et l'outil dit ce qu'il ne fait pas : **il ne mesure rien**. La gamme, le gamma
et le point blanc affichés dépendent de la dalle et du profil de couleur ; il
met une valeur de code connue sur le verre et laisse le verdict à l'œil.

## Testeur de clavier

Deux questions, et tout l'écran répond à l'une ou à l'autre : **cette touche
est-elle morte**, et **que reçoit vraiment le navigateur quand on appuie
dessus** ?

**Le dessin répond à la première.** Une touche s'allume au `keydown`, s'éteint
au `keyup`, et garde ensuite une marque discrète. Balayer les cent cinq touches
laisse donc une carte de celles qui n'ont jamais répondu, ce qu'aucun essai
dans un traitement de texte ne donne. Quatre gabarits sont proposés (ANSI 104
touches, ISO 105, JIS 109, portable compact), et un test vérifie les trois
chiffres normalisés touche par touche : un gabarit à qui il manquerait une
position laisserait croire à une panne. **Le gabarit ne change que le dessin** :
une touche absente du modèle affiché est quand même rapportée en entier, et
signalée comme hors gabarit plutôt que silencieusement perdue.

**Le panneau de détail répond à la seconde**, et il met `event.code` et
`event.key` côte à côte parce que c'est cette différence qui explique qu'un
raccourci écrit pour un QWERTY tombe sur la mauvaise touche en AZERTY : `code`
dit la position sous le doigt, `key` dit le caractère que la disposition en
fait. Sur un AZERTY, la touche A rapporte `code: KeyQ`. Le `keyCode` hérité, la
`location`, la répétition automatique et l'état des quatre modificateurs
suivent, avec les trois verrous lus par `getModifierState` : un verrou dont le
navigateur ne dit rien est affiché « non dit », jamais « éteint ».

**Rien n'est capturé sans qu'on le demande.** L'interrupteur est visible et
fermé par défaut, et même armé il n'absorbe qu'une liste close : Tab, Espace,
les flèches, F1 à F12, c'est-à-dire ce sans quoi la première tabulation quitte
la page. Échap n'y est pas, ne le sera jamais, et coupe la capture au passage :
il reste toujours une sortie au clavier seul. Une combinaison portant Meta est
laissée au système, et rien qui touche à l'accessibilité ou à la fermeture de la
page n'est intercepté.

**Ce qui n'arrive jamais jusqu'à la page est nommé plutôt que passé pour une
panne.** Les quatorze combinaisons prises en amont sont listées, séparées en
deux : celles que le plein écran récupère via le verrouillage clavier
(Ctrl+W, Ctrl+T, Ctrl+Tab, F11…, sur Chromium seulement) et celles qui
restent hors de portée quoi qu'il arrive (Ctrl+Alt+Suppr, Alt+Tab, la touche
système seule). Une touche muette dans l'outil n'est donc pas forcément morte.

**Les touches mortes et la saisie composée sont montrées, pas gommées.** Un
circonflexe en AZERTY envoie un `keydown` sans caractère, puis des événements de
composition : ils apparaissent dans le panneau et dans le journal. Un clavier
virtuel de téléphone n'envoie souvent rien d'autre, avec un `code` vide et un
`keyCode` à 229, et l'écran le dit.

**Le rollover se lit sur un seul chiffre** : le maximum de touches enfoncées
simultanément, qui ne redescend jamais. Beaucoup de claviers à membrane
s'arrêtent à trois. Et parce qu'une touche tenue pendant que le focus s'en va
n'enverra jamais son `keyup`, l'ensemble des touches enfoncées est purgé sur
`blur` et sur le masquage de la page : sans quoi le compteur mentirait pour le
reste de la session.

Le journal est horodaté à la milliseconde depuis le premier événement, ce qui
rend visibles le délai avant la répétition automatique puis sa cadence. Il vit
en mémoire, est copiable en entier, et disparaît en quittant l'outil.

## Taux de rafraîchissement et taux de sondage

Un écran vendu 144 Hz affiche-t-il 144 images par seconde ? Une souris vendue
1000 Hz envoie-t-elle mille rapports par seconde ? Les deux se mesurent dans un
navigateur, et les deux mentent souvent.

Quatre décisions font l'outil :

- **L'histogramme porte le résultat, pas la moyenne.** Un affichage qui alterne
  8 ms et 24 ms rend une moyenne parfaite de 16,7 ms et saute une image sur
  deux : seule la distribution le montre, sous la forme d'un deuxième pic à
  l'intervalle double. La médiane est le titre parce qu'elle survit à un
  décrochage isolé là où la moyenne perd un hertz entier.
- **Une mesure arrêtée n'est jamais rendue comme une mesure lente.** Dans un
  onglet en arrière-plan, `requestAnimationFrame` est suspendu : les
  échantillons ne ralentissent pas, ils s'arrêtent. Diviser ce qui a été
  collecté par l'horloge murale afficherait un 3 Hz sûr de lui, et diviser par
  rien afficherait 0 Hz — deux réponses à une question qui n'a pas été posée.
  La fenêtre est jetée et le refus est expliqué.
- **Le piège des événements coalescés est énoncé avant la mesure.** Le
  navigateur regroupe les rapports du pointeur par image : un écouteur sur
  `pointermove` est appelé une fois par image quoi que fasse la souris. Sans
  `getCoalescedEvents()`, on mesure l'écran et on conclut que la souris est
  bridée. Les deux chiffres sont montrés côte à côte, parce que c'est l'écart
  entre eux qui explique la chose.
- **Ce qui bouge n'est pas forcément faux.** Sur un écran à fréquence variable,
  la mesure bouge par nature ; une charge graphique réglable permet de regarder
  la dalle s'adapter au lieu de conclure à une panne. La résolution d'horloge
  est dite aussi : hors contexte isolé, `performance.now()` est arrondi, et à
  1000 Hz ce pas a la taille de ce qu'on mesure.

Le clavier est traité par la même méthode, sur la répétition automatique d'une
touche maintenue : le délai avant la première répétition et la cadence des
suivantes sont deux réglages système distincts, donc deux chiffres distincts —
et l'outil dit où les régler sur chaque système, ce qu'on cherche parfois sans
savoir où.

## Mesure de bruit

Quel niveau sonore y a-t-il dans cette pièce, et comment évolue-t-il ? De quoi
comparer deux pièces, juger un ventilateur, ou documenter une nuisance dans le
temps. L'outil ouvre la famille **Entrées et sorties**.

Ce qui le distingue de la plupart des sonomètres d'application tient en une
phrase : **il refuse de donner un niveau absolu qu'il ne connaît pas**.

- **L'affichage principal est un niveau relatif, en dBFS.** Sans microphone
  calibré, aucun navigateur ne peut faire mieux : le gain du micro, celui du
  système et la réponse du capteur sont inconnus. Un outil qui affiche « 62 dB »
  sans le dire ment, et les magasins d'applications en sont pleins.
- **La calibration est facultative, et elle est de l'utilisateur.** Le niveau lu
  sur un sonomètre de référence à un instant donné devient un décalage constant,
  qui débloque une estimation en dB SPL — étiquetée comme telle partout où elle
  apparaît. Sans elle, aucun chiffre SPL n'est affiché, pas même approximatif.
- **La mesure est refusée plutôt que fausse.** La correction automatique de
  gain, la suppression de bruit et l'annulation d'écho sont coupées par
  `applyConstraints()`, puis **vérifiées** dans `getSettings()` : si le
  navigateur en impose une, l'outil le nomme et ne démarre pas. Ces trois
  traitements sont conçus pour modifier le signal en permanence ; mesurer un
  niveau à travers eux n'a aucun sens.

L'écran donne le niveau instantané, la moyenne glissante et le **niveau
équivalent** — la moyenne énergétique, seule grandeur pertinente pour un bruit
variable, là où une moyenne arithmétique de décibels n'aurait aucun sens. À côté :
minimum, maximum, L10, L50, L90 et L95, la courbe temporelle avec ses pics
horodatés, et le **spectre par bandes d'octave**, qui dit si le bruit est grave
(une machine, du trafic) ou aigu (un sifflement, une ventilation). La
**pondération A** s'applique en option, la valeur brute restant affichée à côté :
c'est la pondération des seuils réglementaires, et c'est aussi celle qui
sous-estime un ronflement de machine.

Deux détails de mise en œuvre valent d'être notés. Les percentiles sont lus dans
un histogramme à pas fixe plutôt que dans la liste des mesures : une mesure de
huit heures n'a pas à garder huit heures d'échantillons pour savoir sa médiane.
Et la pondération A est appliquée comme un **rapport de puissances** entre le
spectre pondéré et le spectre brut, puis ajoutée au niveau mesuré, lui, sur les
échantillons temporels : le facteur d'échelle de la FFT se simplifie, et les
deux courbes restent comparables.

Une mesure longue se heurte au bridage des onglets en arrière-plan. L'outil le
dit, et propose un verrou d'écran (`Wake Lock`) que l'utilisateur active en
connaissance de cause. Le microphone ne démarre que sur demande, un témoin reste
visible tant qu'il écoute, et il est relâché sur `sak:unmount` — quitter l'outil
libère le périphérique, il ne se contente pas de le masquer. La brique de
capture vit dans `public/js/lib/mic-capture.js`, partagée avec le testeur de
microphone ; le calcul, entièrement pur, dans `public/js/lib/noise.js`. Le CSV
est produit dans l'onglet, comme le reste.

## Inspecteur de presse-papiers

« Pourquoi mon collage arrive-t-il en image alors que j'ai copié du texte ? » —
parce que le presse-papiers ne contient pas une chose mais **plusieurs
représentations de la même chose**, et que l'application qui colle choisit celle
qui l'arrange. Personne ne voit jamais cette liste : l'outil l'affiche, une
ligne par type MIME, avec la taille et les octets de chacune.

Deux chemins, et l'ordre compte. Le **collage clavier** ne demande rien, marche
partout, et expose toutes les représentations offertes par l'application
source, formats propriétaires compris. La **lecture programmée**
(`navigator.clipboard.read()`) demande une autorisation, un contexte sécurisé,
et ne livre qu'une poignée de types sanctionnés — en général texte brut, HTML
et PNG. L'écran dit lequel des deux a produit la liste, sans quoi une
représentation absente serait ambiguë : pas copiée, ou pas livrée ?

Le `text/html` est le plus instructif, et c'est pourquoi il est montré deux
fois : **en source brute**, là où un traitement de texte cache ses styles, son
suivi de modifications et parfois des métadonnées qu'on ne voulait pas
transmettre, et **en rendu**, reconstruit nœud par nœud depuis l'arbre assaini
de l'éditeur de texte enrichi — jamais par un puits HTML : ce qui est dans le
presse-papiers a été écrit par la dernière page visitée.

L'autre moitié écrit. Composer un presse-papiers à plusieurs représentations
sert à tester ce que reçoit une autre application ; le bouton **« nettoyer »**,
lui, est l'usage quotidien : il remplace le contenu par sa seule version en
texte brut, et la mise en forme collée d'un document n'y survit pas.

Le presse-papiers contient parfois ce qu'un gestionnaire de mots de passe y a
mis trente secondes plus tôt. D'où la forme du module : **aucun `store()`,
aucun `localStorage`**, rien qui survive à une visite, un bouton d'effacement
visible en permanence, et tout — nœuds, blobs, URL d'objet — relâché sur
`sak:unmount`. Un test relit le fichier pour que cette promesse ne se perde
pas dans une modification ultérieure.

## Maths utiles

Dix outils de plus dans la famille **Maths utiles**, tous choisis sur le même
critère : *un calcul qu'on refait, qu'on fait de tête, et qu'on fait mal*.

Trois décisions les traversent tous :

- **La formule est affichée à côté du résultat**, valeurs substituées. L'outil
  sert autant à comprendre le calcul qu'à l'obtenir — et à le refaire ailleurs
  sans lui.
- **Le refus est explicite.** Un `a` nul ne rend pas `NaN` : il dit que le
  second degré dégénère en équation du premier. Un déterminant nul ne rend pas
  `NaN` non plus : il dit *droites parallèles* ou *droites confondues*. Une
  factorisation qui dépasse le budget rend la main et le signale, elle ne fige
  pas l'onglet.
- **La restitution compte autant que le nombre.** Bayes affiche un tableau de
  contingence et une grille de fréquences naturelles parce que « 9 % » ne
  convainc personne ; l'outil A/B écrit noir sur blanc ce que sa valeur `p` ne
  dit pas.

Deux choix techniques méritent d'être notés. L'arithmétique des entiers et la
combinatoire travaillent en `BigInt` : `170!` déborde un flottant, et un outil
qui répond `Infinity` à une question légitime est cassé — les probabilités,
elles, passent par les logarithmes de factorielles, qui ne débordent jamais. Et
le solveur de **Cercle et arc** n'a qu'une méthode pour toutes les paires de
grandeurs : chaque grandeur s'écrit `r^d × f(θ)`, le rapport sans dimension
donne l'angle, le rayon tombe ensuite. Quand deux arcs conviennent — l'arc
court et l'arc long —, les deux sont rendus plutôt qu'un choisi en douce.

Le cas qui a motivé cet outil-là tient en deux mesures prises au mètre ruban
sur une pièce existante : la corde et la flèche donnent le rayon, en menuiserie
courbe comme sur une CNC.

### Calculateur de câble

La loi d'Ohm donne la chute ; le **calculateur de câble** répond à la question
qu'on se pose vraiment devant un touret : *avec ce câble-là, que reste-t-il au
bout, et combien puis-je y faire passer ?* On saisit le câble (cuivre ou
aluminium, section, longueur en aller simple) et la charge (un courant, ou une
puissance sous la tension de départ), en continu, en monophasé ou en triphasé
équilibré. Il rend la chute en volts et en pour cent, la tension réellement
disponible à l'arrivée, ce que le câble dissipe, le courant et la longueur
maximaux sous la chute admise, et l'intensité admissible de la section. Le
tableau du bas refait le calcul pour chaque section normalisée, avec deux
marques par ligne : tient sous la chute admise, tient sous l'intensité
admissible.

Deux limites sont écrites à l'endroit où on lit les chiffres. Le calcul est
purement résistif, à 20 °C : juste pour les sections courantes, légèrement
pessimiste au-delà, où la réactance compte. Et l'intensité admissible est
celle de la CEI 60364-5-52 dans un seul cas (PVC, deux conducteurs chargés,
pose C, 30 °C, sans groupement) : elle situe un résultat, elle ne dimensionne
pas une installation. Les sections que la norme ne tabule pas pour un
matériau sont marquées *hors table*, jamais devinées.

## Codes TOTP

L'outil **Codes TOTP** produit le code à six chiffres d'un secret à deux
facteurs (RFC 6238) : de quoi tester une intégration sans confier le secret à
un site tiers. Le secret s'entre en Base32, ou se colle sous la forme d'une URI
`otpauth://` dont l'algorithme, la longueur et la période sont lus et
appliqués. La fenêtre courante affiche son compte à rebours, et le code suivant
est montré à côté — c'est celui qu'il faut taper quand la barre passe au rouge.

Trois décisions font l'outil :

- **Le secret est traité comme un secret.** Champ masqué avec bascule
  d'affichage, gardé en mémoire seulement, jamais écrit dans le `localStorage`
  ni dans l'adresse, et effacé quand on quitte l'outil. C'est la seule entrée
  de l'application qui échappe à la persistance au fil de la frappe : les
  réglages, eux, sont conservés.
- **Rien n'est réimplémenté.** Le HMAC est celui de `crypto.subtle`, comme
  l'outil HMAC. `js/lib/totp.js` n'ajoute que ce que la plateforme n'a pas : le
  Base32 de la RFC 4648, la lecture d'une URI `otpauth://` et la troncature
  dynamique de la RFC 4226 — le tout en face des vecteurs publiés.
- **Le Base32 est décodé strictement.** Une entrée dont la longueur ne fait pas
  un nombre entier d'octets, ou dont les bits de bourrage ne sont pas nuls, est
  refusée avec sa raison. Un secret décodé à moitié produirait des codes faux
  sans que rien ne le signale, ce qui est la pire des sorties pour un outil de
  diagnostic.

Le **décalage d'horloge**, en secondes, sert précisément à ce diagnostic :
si le serveur refuse un code que l'outil trouve juste, faire glisser l'horloge
de quelques dizaines de secondes montre de combien il dérive.

## Moniteur MIDI

Un pad envoie quoi, sur quel canal, avec quelle vélocité ? La question revient
à chaque fois qu'on branche un contrôleur, et la réponse a toujours demandé
d'installer un logiciel. L'outil **Moniteur MIDI** la donne dans l'onglet, via
le Web MIDI du navigateur.

Trois décisions font l'outil :

- **Le décodé et le brut, toujours ensemble.** Chaque ligne du flux porte
  l'horodatage à la milliseconde, le port, le canal, le message en clair
  (*note on*, *contrôleur*, *pitch bend*, *changement de programme*, *horloge*…)
  **et** les octets en hexadécimal, côte à côte. Le décodage rend l'outil
  utilisable pour apprendre, le brut le rend vérifiable pour déboguer ; en
  montrer un seul donnerait soit un jouet, soit un vidage hexadécimal.
- **Un message non conforme est montré, pas jeté.** Un appareil n'est pas une
  spécification : trame trop courte, octet de donnée avec le bit haut, statut
  qui ne veut rien dire. Le décodeur ne lève jamais, nomme ce qu'il peut,
  signale la ligne et laisse les octets lisibles. C'est précisément le message
  pour lequel on avait branché un moniteur.
- **La limite porte sur le rendu, jamais sur la capture.** Une horloge MIDI
  tourne à 24 impulsions par noire et noie tout le reste : elle se masque d'une
  bascule, les compteurs continuent de la compter, et l'affichage se met à jour
  une fois par trame plutôt qu'une fois par message. Filtrer est une décision
  d'affichage — sinon un appareil bavard passerait pour un appareil muet.

Le clavier de piano s'allume aux notes reçues et donne leur nom, leur octave et
leur fréquence : la vérification d'un coup d'œil qu'un contrôleur est bien
accordé sur la bonne octave. Chaque numéro de CC actif a sa barre et sa valeur,
où un potentiomètre qui saute se voit immédiatement. Le journal s'exporte en
texte ou en CSV, produit localement.

Un panneau d'émission fait l'autre sens — jouer une note à une vélocité donnée,
envoyer un CC, un changement de programme, un message brut saisi en
hexadécimal — de quoi tester un synthétiseur ou un module d'éclairage sans rien
installer. Ce qui est saisi est borné avant d'atteindre `send()` : un octet à
200 ou un canal à 99 ferait lever le navigateur, et la saisie hexadécimale est
refusée avec sa raison plutôt que transmise telle quelle.

### Les deux permissions, et la sortie de scène

Le Web MIDI n'existe pas partout : Chrome, Edge et Opera le portent, sur
ordinateur comme sur Android ; Firefox le réserve à une préférence, et Safari
ne l'a pas. Son absence est **annoncée comme telle**, avec les navigateurs qui
la portent, plutôt qu'affichée comme une liste de périphériques vide qui
ressemblerait à du matériel en panne. L'autorisation, elle, n'est demandée
qu'au clic.

L'accès **avec SysEx** relève d'une permission distincte et plus sensible : un
message système exclusif lit et écrit la mémoire d'un instrument, donc le
reconfigure. Elle n'est donc réclamée que si l'affichage des SysEx est activé
explicitement, l'interface dit pourquoi elle est traitée à part, et ce réglage
est le seul de l'outil à ne pas être persisté — une option de cette nature
s'active à chaque fois, pas une fois pour toutes.

Enfin, quitter l'outil ne fait pas que masquer l'écran : les notes que l'outil
a lui-même déclenchées sont relâchées, un *toutes notes coupées* (CC 123),
*toutes sonorités coupées* (CC 120) et *réinitialisation des contrôleurs*
(CC 121) part sur les seize canaux de chaque sortie, puis les ports sont
fermés — dans cet ordre, un port fermé d'abord avalerait les note off. Le même
bouton reste accessible en permanence : une note laissée ouverte est un
synthétiseur qui hurle.

## Collage photo

Assembler une dizaine de photos en une planche, c'est le genre de chose qu'on
va demander à un site qui réclame un compte, une connexion, et surtout l'envoi
des photos. Celles-là mêmes qui portent une date, un modèle d'appareil et,
souvent, une position GPS. L'outil **Collage photo** fait le même travail dans
l'onglet : les fichiers sont lus par le navigateur, et rien ne part.

Trois décisions font l'outil :

- **La grille est vraiment sur mesure.** Un modèle (2×2, 3×3, bande, colonne,
  une grande photo et ses vignettes, mosaïque) est un point de départ, pas un
  carcan : le nombre de colonnes et de lignes se change, les largeurs et les
  hauteurs se règlent en fractions — donc indépendamment du format de sortie —
  et deux cases voisines se fusionnent. C'est cette fusion qui sépare un
  collage d'un damier.
- **L'aperçu n'est pas l'export.** L'aperçu travaille sur des copies réduites,
  pour rester fluide pendant qu'on fait glisser une photo dans sa case ; le
  rendu final se refait sur un `canvas` hors écran à la résolution demandée,
  photo par photo, chacune décodée à la définition dont sa case a besoin et
  relâchée aussitôt. Douze photos de 24 mégapixels ne figent pas l'onglet, et
  le résultat n'est pas un agrandissement de l'aperçu.
- **Les photos vont dans IndexedDB, la composition dans le `localStorage`.**
  Une image n'a rien à faire dans le `localStorage`, trop petit pour elle :
  les fichiers d'origine, intacts, sont rangés dans l'IndexedDB du navigateur
  (`js/blob-store.js`) dès que la liste des photos change, et réimportés au
  retour. La grille, les bordures et le cadrage sont écrits au fil des
  réglages ; un rechargement ou une fermeture rend donc le collage tel quel.

La poignée d'une photo permet de la déplacer vers une case vide ou de
l'échanger avec une autre, à la souris comme au doigt. La case cible est
surlignée ; faire glisser la photo elle-même conserve le recadrage dans sa
case. Un double-clic ou un double-tap sur une case vide ouvre le sélecteur
de fichier pour cette case. Sur une case remplie, il demande confirmation
avant de la vider ; la photo reste disponible dans la liste des photos.

L'orientation EXIF est appliquée aux pixels à l'import — une photo prise à la
verticale ne ressort pas couchée — puis l'export, réencodé par un canvas, est
relu octet par octet : aucun bloc EXIF, XMP ou IPTC n'y subsiste, la position
GPS pas davantage.

Le calcul de la grille, des fusions, des rectangles de destination et du
cadrage vit dans `public/js/lib/collage.js`, pur et sans canvas. C'est ce qui
rend vérifiable ce qu'un œil laisse passer : que les cases pavent exactement la
sortie, qu'à bordure nulle elles soient jointives **au pixel près** — sans
liseré de fond parasite entre deux photos — et qu'une photo couvre toujours sa
case, quel que soit le zoom, le quart de tour ou le miroir.

## Collage audio et vidéo

Mettre trois enregistrements bout à bout, ou coller les rushes d'une sortie en
un seul fichier : c'est encore une de ces choses qu'on va demander à un site
qui réclame un compte, une connexion, et surtout l'envoi des fichiers. L'outil
**Collage audio et vidéo** fait le travail dans l'onglet, avec le ffmpeg.wasm
déjà embarqué pour la découpe vidéo et l'extraction audio.

Trois décisions font l'outil :

- **La timeline est un ordre, pas un tas.** Les fichiers déposés se
  réordonnent au glisser-déposer ou aux flèches, se retirent un par un, et le
  ruban au-dessus montre les proportions réelles. Rien n'est trié dans le dos
  de l'utilisateur : l'ordre affiché est l'ordre collé.
- **Les segments sont ramenés à un format commun avant d'être joints.** Deux
  fichiers ne s'accordent jamais sur tout — fréquence d'échantillonnage,
  canaux, définition, cadence. Chaque branche du graphe est donc normalisée
  d'abord ; `concat` s'en contente, `xfade` le refuse autrement. La cadence
  est posée en dernier dans la chaîne, et c'est tout sauf cosmétique : un
  filtre après `fps` laisse la cadence du lien inconnue, et la transition
  échoue.
- **Un segment n'est jamais perdu en silence.** Un fondu plus long que la
  moitié du plus court segment est ramené à zéro *et dit pourquoi*, plutôt que
  de laisser ffmpeg escamoter un clip. Une vidéo sans piste sonore reçoit un
  silence de sa propre longueur, sans quoi le collage entier échouerait à cause
  d'un seul clip muet.

Le bonus du cahier des charges — les transitions — est là : seize effets `xfade` pour
l'image (fondu, au noir, au blanc, balayages, glissements, cercles, radial,
pixellisation) et quatre courbes de fondu enchaîné pour le son. Le graphe est
une chaîne, pas un filtre unique : chaque transition consomme ce qui est déjà
collé et le segment suivant, et son `offset` se compte dans cette
accumulation, recouvrement repris à chaque étape.

Tout le calcul vit dans `public/js/lib/media-join.js`, pur, sans DOM ni
ffmpeg. C'est ce qui rend vérifiable ce qu'un œil laisse passer : que les
offsets tombent juste, et surtout qu'aucun nom de fichier, de transition ou de
courbe ne puisse devenir une option — tout sort d'une table fermée ou d'un
entier qu'on a arrondi soi-même.

## Analyseur d'en-têtes HTTP

On colle un bloc d'en-têtes — la sortie d'un `curl -v`, un copier-coller de
l'onglet réseau, l'extrait d'un rapport de bogue — et l'outil en donne une
lecture commentée. Il reconnaît seul une requête d'une réponse, retire les
préfixes de capture (`>`, `<`), recolle les valeurs repliées sur plusieurs
lignes, compte les en-têtes répétés et lit les pseudo-en-têtes HTTP/2.

Sont décomposés jusqu'au détail : `Cache-Control` directive par directive avec
ce que chacune veut dire, `Set-Cookie` avec tous ses attributs et les règles des
préfixes `__Host-` et `__Secure-`, `Content-Security-Policy` directive par
directive, `Strict-Transport-Security`, `Content-Type`, les listes `Accept*`
triées par qualité, `Authorization` et la chaîne `User-Agent`, lue en
navigateur, moteur et système.

La **revue de posture** dit, pour une réponse, quels en-têtes défensifs sont là,
lesquels manquent, lesquels sont là mais faibles — et surtout pourquoi chacun
existe. Elle distingue l'absent du présent-mais-inutile : un
`X-Content-Type-Options` qui ne dit pas `nosniff` ne sert à rien, une CSP en
`report-only` n'applique rien, un `X-Frame-Options` absent n'est pas un manque
si la CSP porte `frame-ancestors`. Les en-têtes bavards (`Server`,
`X-Powered-By`) sont relevés à part : ils ne cassent rien, ils renseignent
l'attaquant.

Trois décisions font l'outil :

- **Le bloc collé n'est pas enregistré.** C'est la seule entrée de
  l'application qui échappe à la persistance au fil de la frappe, et pour une
  raison précise : un `Set-Cookie` ou un `Authorization` collé ici est un secret
  vivant, valable tout de suite sur un vrai service. Seuls les réglages
  d'affichage sont gardés.
- **Le masquage laisse voir ce qu'on vient regarder.** La valeur d'un cookie est
  masquée, ses attributs restent lisibles — sinon on ne saurait plus dire s'il
  porte `Secure` et `HttpOnly`, ce qui est précisément la question. Même
  principe pour `Authorization`, dont le schéma reste visible. Le clic révèle
  une valeur, une seule. Pour `Basic`, l'identifiant est décodé ; le mot de
  passe ne l'est jamais.
- **L'analyse de la CSP signale, elle n'audite pas.** `unsafe-inline`,
  `unsafe-eval`, `unsafe-hashes`, les jokers et les schémas ouverts sont dits
  pour ce qu'ils sont, sans prétendre à un verdict complet sur la politique.

Le parseur traite l'entrée comme hostile : taille, nombre de lignes, nombre
d'en-têtes, longueur d'un nom, longueur d'une valeur et nombre d'éléments d'un
en-tête structuré ont chacun leur plafond, aucune fonction n'est récursive,
aucune expression régulière n'imbrique de quantificateur, et les en-têtes sont
regroupés dans une `Map` — un en-tête nommé `__proto__` est une ligne comme une
autre.

## Courbes de Bézier et dégradés CSS

Deux réglages visuels que l'on finit toujours par faire à l'aveugle dans un
fichier CSS : l'accélération d'une animation, et un dégradé. L'outil les donne
à manipuler et rend le CSS exact.

Côté **courbe**, les deux points de contrôle se prennent à la souris dans un
éditeur SVG, ou au clavier une fois sélectionnés (les flèches déplacent d'un
centième, Maj de un dixième). Le cadre est plus haut que le carré unité pour
que le dépassement d'une courbe « élan » reste visible plutôt que rogné. Vingt-six
préréglages sont là, des cinq mots-clés CSS aux classiques des tables
d'assouplissement ; l'outil reconnaît le préréglage quand les quatre nombres
tombent dessus, et affiche alors le mot-clé, plus court et plus lisible qu'un
`cubic-bezier(...)`. L'aperçu fait courir une bille sur la courbe réglée, avec
juste en dessous la même durée en linéaire pour comparer.

Côté **dégradé** : linéaire, radial et conique, répétés ou non, angle, forme,
étendue, centre, et l'espace d'interpolation (`in oklch`, `in oklab`, `in lab`…)
avec le chemin de teinte quand l'espace est polaire. Les arrêts se déplacent à
la poignée sur la barre, se posent d'un clic, et se règlent aussi au chiffre
près. Un dégradé écrit ailleurs se recolle dans le champ de relecture pour être
repris ici.

La sécurité de cet outil tient en une phrase : **ce qui est produit est une
valeur CSS, jamais une feuille de style**. L'aperçu la reçoit par une propriété
de style typée (`style.backgroundImage`, l'option `easing` de l'API Web
Animations) ; aucune balise `<style>` n'est construite depuis une chaîne, ce que
la CSP du dépôt interdit de toute façon.

D'où deux règles dans `js/lib/bezier-gradient.js` :

- **Une couleur ne passe que si elle entre dans une grammaire fermée.** Hexadécimal
  à 3, 4, 6 ou 8 chiffres, l'une des fonctions de couleur sans parenthèse
  imbriquée, ou un identifiant nu. Tout le reste est refusé, `url(...)` et
  `var(...)` en tête : un dégradé ne doit porter aucune référence et ne
  déclencher aucune requête, l'application n'en fait aucune.
- **La relecture traite l'entrée comme hostile.** Longueur de la source, nombre
  d'arrêts, nombre de segments, profondeur de parenthèses et itérations du
  solveur de Newton ont chacun leur plafond ; aucune fonction n'est récursive ;
  un modèle reconstruit ne porte que les champs attendus, lus en propriétés
  propres, donc un `__proto__` dans l'entrée ne transporte rien. Un texte
  malformé est refusé avec un code traduit, jamais avec une exception muette.

## Roue chromatique

La roue d'Adobe Color, sans compte ni réseau : une couleur de base posée sur
la roue, et une palette qui la suit selon une règle d'harmonie. Les dix règles
d'Adobe sont là : analogue, monochromatique, triade, complémentaire,
complémentaire divisée, double complémentaire divisée, carré, composée,
nuances et personnalisée.

Sur la roue, le tour donne la teinte et la distance au centre la saturation ;
la luminosité se règle par un curseur sous chaque couleur. La poignée de base
entraîne toutes les autres. Sous une règle, une poignée secondaire élargit ou
resserre l'angle de la règle quand elle en a un (analogue, complémentaire
divisée, double, composée), et fait tourner toute la palette sinon. En
personnalisé, chaque poignée bouge seule. Une couleur verrouillée ne bouge plus,
quoi qu'il arrive à la base ; « définir comme base » reconstruit la règle
autour de la couleur choisie. Ajouter, dupliquer, supprimer ou réordonner une
couleur (de 1 à 10) fait passer la palette en personnalisé, puisque la forme de
la règle est rompue. Annuler et rétablir couvrent tout cela, un geste (un
glisser, un curseur) comptant pour un seul pas.

La roue est **RYB** par défaut, la roue du peintre que dessine Adobe : le rouge
y fait face au vert, le jaune au violet, l'orange au bleu. Elle passe de l'angle
de la roue à la teinte HSB par une table linéaire par morceaux, bijective, qui
sert à la fois à peindre la roue et à placer les poignées : une poignée est donc
toujours posée sur sa propre couleur. La roue **RGB** est l'identité. Passer de
l'une à l'autre ne change aucune couleur, seulement leur place.

Chaque couleur se lit et se saisit en HEX et en RGB, HSB, CMYK (naïf, sans
profil ICC, comme les sélecteurs de couleur) ou L\*a\*b\* (D65). La palette se
voit aussi à travers quatre formes de daltonisme (matrices de Machado,
Oliveira et Fernandes, 2009) et s'exporte en liste HEX, variables CSS, SCSS ou
JSON.

Tout le calcul est dans `js/lib/color-wheel.js`, pur et testé ; chaque
fonction d'édition rend un nouvel état sans toucher à l'ancien, ce qui fait de
l'historique une simple pile d'états.

## Visionneuse HAR

Un fichier `.har` est l'export réseau des outils de développement d'un
navigateur. Il porte **les cookies, les en-têtes `Authorization` et les jetons
de session** de celui qui l'a produit : le déposer sur un analyseur en ligne
est une fuite pure et simple. L'outil le lit donc sur place, dans l'onglet.

Trois décisions font l'outil :

- **Les valeurs sensibles sont masquées par défaut**, et se révèlent une par
  une, au clic. Sont masqués : les en-têtes reconnus comme secrets par nature
  (`Authorization`, `Cookie`, `Set-Cookie`, `X-Api-Key` et leurs voisins), tous
  les cookies, les paramètres d'URL dont le nom évoque un jeton, et toute
  valeur qui *ressemble* à un secret — un JWT, une longue chaîne opaque —
  même sous un nom anodin. La recherche libre porte sur l'URL déjà expurgée :
  taper un jeton ne le fait pas ressortir. L'export texte, lui, n'en porte
  aucune, jamais.
- **Aucune URL du HAR ne devient un lien ni une ressource.** Pas d'`href`, pas
  de `src`, pas d'aperçu d'image : charger quoi que ce soit reviendrait à
  rejouer la requête et à trahir la promesse hors ligne. Les URL sont du texte.
- **Rien du fichier n'entre dans le `localStorage`.** Ce qui y est persisté se
  limite aux réglages d'affichage — onglet, tri, filtres. Fermer l'outil suffit
  à oublier le HAR.

Le parseur traite le fichier comme hostile : taille plafonnée (48 Mo),
profondeur d'imbrication bornée et mesurée avec une pile explicite plutôt qu'une
récursion, nombre d'entrées plafonné et troncature annoncée, aucune propriété
lue autrement que par `hasOwnProperty` en refusant `__proto__`, `constructor` et
`prototype`, et aucun regroupement autrement que par `Map`. Un HAR dont chaque
champ est du mauvais type se lit sans lever : il donne des valeurs neutres.

## Générateur de .gitignore

L'outil **Générateur de .gitignore** compose un `.gitignore` à partir de 58
gabarits — langages, cadriciels, éditeurs, systèmes — auxquels s'ajoutent les
règles qu'on écrit soi-même. Aperçu, copie et téléchargement, sans quitter
l'onglet.

Trois décisions font l'outil :

- **Les gabarits sont embarqués, jamais récupérés en ligne.** Le service en
  ligne habituel n'est pas appelé, il est remplacé : `js/lib/gitignore/*.js`
  contient les règles, un fichier par famille, et l'application n'émet aucune
  requête. C'est ce qui permet de composer un `.gitignore` hors ligne.
- **L'index et les règles sont séparés.** `js/lib/gitignore.js` porte l'index
  (identifiant, famille, nom, mots-clés) : quelques kilo-octets qui suffisent à
  chercher et à sélectionner. Une famille de règles n'est importée qu'au
  premier gabarit choisi dedans.
- **La fusion déduplique.** Une règle déjà écrite plus haut n'est pas
  réécrite ; une section entièrement dédupliquée disparaît, en-tête compris.
  Les commentaires, eux, sont conservés — ils ne changent rien à ce que git
  ignore. Le compte des doublons retirés est affiché.

Tout ce qui entre est traité comme hostile : les règles collées sont bornées en
caractères, en lignes et en longueur de ligne, les caractères de contrôle sont
retirés (une règle est une ligne, et le reste ne doit pas pouvoir en fabriquer
une seconde), et aucune chaîne venue de l'extérieur ne devient une clé d'objet.

### Origine, licence, et mise à jour des gabarits

Les gabarits reprennent la collection publique **`github/gitignore`**
(<https://github.com/github/gitignore>), placée dans le **domaine public sous
CC0 1.0**. L'interface le dit sous l'aperçu, et chaque fichier de données le
répète en tête.

Une collection embarquée pourrit en silence : voici la procédure de mise à jour
**manuelle**, à faire de temps en temps ou quand un gabarit devient faux.

1. Lire à la source le fichier `<Nom>.gitignore` de la collection amont (par
   exemple `Node.gitignore`, `Python.gitignore`, `Global/macOS.gitignore`).
   Rien dans le dépôt ne va le chercher tout seul : c'est délibéré, une mise à
   jour automatique serait une dépendance réseau de plus.
2. Reporter les règles dans `public/js/lib/gitignore/<famille>.js`, une chaîne
   par ligne, dans l'ordre du fichier amont. Les lignes vides et les
   commentaires d'amont ne sont pas repris : la section est déjà titrée, et
   les règles sont dédupliquées entre gabarits.
3. Pour un gabarit nouveau, ajouter aussi son entrée dans `INDEX`
   (`public/js/lib/gitignore.js`) : identifiant, famille, nom affiché,
   mots-clés de recherche. Sans elle, le gabarit est refusé au chargement.
4. Lancer `node --test test/gitignore.test.js`. Le test vérifie que l'index et
   les fichiers de données se couvrent exactement dans les deux sens, qu'aucune
   règle n'est vide, dupliquée, trop longue ou porteuse d'un caractère de
   contrôle. Un gabarit ajouté d'un côté seulement échoue.
5. Mettre à jour le compte de gabarits cité dans ce README, et incrémenter
   `VERSION` dans `public/sw.js` pour que le cache hors ligne des visiteurs
   soit purgé.

## Sonneries RTTTL

Le **RTTTL** est le format texte des sonneries monophoniques Nokia : trois
sections sur une ligne — le nom, les valeurs par défaut, les notes.

```
NomDeLaMelodie:d=4,o=5,b=63:8e6,8d6,f#,g#,8c#6,8b,d,e,8b,8a,c#,e,2a
```

Il a survécu à ses téléphones parce qu'il sert encore à décrire une mélodie
pour un bipeur sur une carte à microcontrôleur — et que jusqu'ici, personne ne
pouvait l'écouter avant de le téléverser.

Trois décisions font l'outil :

- **Tolérant en lecture, strict en écriture, et jamais silencieux.** Les
  sonneries qui circulent omettent le nom, écrivent `h` pour un si, `_` pour
  le dièse, un bémol que la spécification ne connaît pas, ou placent la durée
  après la note. Tout cela est lu — et *chaque* lecture de ce genre produit un
  avertissement situé, plutôt qu'une correction en douce. Ce que l'outil
  réécrit, lui, est toujours la forme canonique.
- **Une erreur dit où elle est.** Chaque constat porte la position et la
  longueur du fragment fautif ; cliquer le constat sélectionne ce fragment
  dans le texte. Un analyseur qui répond « invalide » sans dire où est inutile.
  Le rouleau de piano est relié dans les deux sens : cliquer une note
  sélectionne son texte, et déplacer le curseur dans le texte allume la note.
- **Ce qui est entendu est ce qui est exporté.** La lecture ne programme pas
  d'oscillateurs : elle rend la mélodie avec la même fonction pure
  `renderPcm()` que l'export WAV, puis joue ce tampon. Le timbre, le mode
  bipeur piézo et le volume ne peuvent donc pas diverger entre le haut-parleur
  et le fichier.

Le tempo, la transposition en demi-tons et l'octave de base s'entendent tout
de suite **sans toucher au texte** ; un bouton les y écrit, en réécrivant un
en-tête propre. Les exports sont le `.txt` RTTTL, un WAV rendu ici, un MIDI
monophonique de format 0, et le **code C** prêt à coller sur une carte —
tableau de fréquences, tableau de durées et boucle `tone()`, ce qui rend
l'outil utile au-delà du clin d'œil.

L'`AudioContext` n'est créé qu'au premier clic sur « Écouter » : une page qui
fait du bruit sans qu'on le lui demande est une page cassée.

### La bibliothèque de mélodies, et le droit d'auteur

Les collections RTTTL qui circulent sont, pour l'essentiel, des arrangements
d'œuvres protégées : un thème de film ne tombe pas dans le domaine public
parce que quelqu'un l'a retapé en trente virgules. La règle retenue ici est
donc étroite, et elle est écrite en tête de `js/lib/rtttl-melodies.js` :

- des **compositions du domaine public** — auteur mort il y a plus de soixante-dix
  ans : Beethoven, Mozart, Rossini, Offenbach, Wagner, Grieg, Pachelbel,
  Joplin, Tárrega ;
- des **airs traditionnels** sans auteur identifié : comptines, chants de
  Noël, `Korobeïniki` ;
- des **mélodies de test** écrites pour l'outil : gammes, durées, octaves,
  silences — celles qui servent vraiment à déboguer un analyseur ou un bipeur.

Sont délibérément absents, quel que soit leur statut de folklore du format :
la marche impériale, Axel F, le thème de Mission Impossible, le générique de
Pac-Man. Un test du dépôt échoue si l'un d'eux réapparaît.

`Gran Vals` mérite sa ligne : la phrase que tout le monde connaît comme la
« Nokia Tune » est un fragment du *Gran Vals* de Francisco Tárrega (1902). La
composition est dans le domaine public, et c'est sous ce nom qu'elle est
listée — l'arrangement Nokia, marque déposée, n'est pas ce qui est livré.

## Détecteur SynthID (heuristique)

L'outil **Détecteur SynthID** (`#/synthid`, famille Média) cherche dans une
image les traces du filigrane invisible SynthID que Google pose sur les images
de Gemini, d'Imagen et de Nano Banana. Google ne publie le détecteur que pour
SynthID Text : pour les images, il n'existe pas de vérificateur public. Ce que
fait l'outil est donc une **estimation heuristique**, et l'écran le dit en
permanence, au-dessus de l'indice, pas dans une aide qu'on ouvre.

Trois volets, tous calculés dans l'onglet :

- **La provenance déclarée** (`js/lib/c2pa.js`). Le manifeste C2PA (Content
  Credentials) est retrouvé dans les segments APP11 d'un JPEG (recollés selon
  leur numéro de séquence), le bloc `caBX` d'un PNG ou le bloc `C2PA` d'un
  WebP ; ses boîtes JUMBF sont parcourues, leur CBOR décodé, le certificat du
  signataire lu dans l'en-tête `x5chain` de la signature COSE. S'y ajoutent le
  XMP (`DigitalSourceType`, `CreatorTool`), l'EXIF et les blocs texte PNG
  (paramètres de Stable Diffusion, graphe ComfyUI). Un XMP qui renvoie à un
  manifeste absent (`dcterms:provenance`) est signalé : le manifeste a été
  retiré.
- **L'analyse spectrale** (`js/lib/synthid.js`, dans
  `workers/synthid-worker.js`). L'image est ramenée à 512 × 512 et passe par
  trois FFT 2D. Trois mesures, reprises des relevés publics du projet de
  rétro-ingénierie reverse-SynthID : la concordance de phase de dix fréquences
  porteuses avec leurs valeurs de référence publiées ; la saillance de 28
  porteuses de la grille (48, 88) dans le résidu de bruit du vert (l'image
  moins sa version floutée, σ = 1 px), chaque fréquence comparée à la médiane
  de son anneau en écarts absolus médians ; la même saillance sur 20 porteuses
  de l'axe horizontal.
- **Les cartes** : spectre de la luminance en log-magnitude (fenêtre de Hann,
  fréquence nulle au centre), résidu de bruit, et saillance de chaque
  fréquence du résidu, à côté de l'image. Les porteuses connues sont cerclées,
  pleines quand elles ressortent ; les pics isolés hors des axes sont encadrés.

### Comment l'indice a été calibré

Les trois mesures passent par une régression logistique. Elle a été ajustée
sur les mesures rendues par Chromium lui-même (son redimensionnement n'est pas
celui de PIL, et les mesures en dépendent un peu) : 73 images SynthID d'un
jeu de données public (Gemini 3.1 Flash Image, Nano Banana Pro, Gemini) et 57
images sans SynthID (DALL·E 3, photos d'appareil de Wikimedia Commons et des
exemples du projet C2PA). En validation croisée répétée, l'aire sous la courbe
ROC est de 0,96 (0,94 au plus bas). Au seuil de 50 %, 92 % des images SynthID
sont reconnues et 14 à 16 % des images sans filigrane sont prises à tort ; au
seuil de 70 % (lecture « élevé »), 85 % et 5 %. Aucune de ces images n'est
dans le dépôt : les tests fabriquent leurs propres images et fichiers.

Une piste a été écartée en chemin : un « codebook » de phases construit sur
les images unies de référence de Gemini (noir, blanc) ne généralise pas. Ses
bins les plus cohérents captent l'empreinte du redimensionnement d'une taille
donnée vers 512 × 512, présente aussi sur DALL·E et les photos de même taille.

### Ce que l'outil refuse de dire

**Ce n'est pas une preuve.** Un indice élevé dit que le spectre ressemble à
celui d'images Gemini filigranées ; un indice faible ne dit pas que l'image est
authentique. Un recadrage, une rotation, une capture d'écran, un fort
redimensionnement ou une recompression sévère brouillent les mesures, et les
générateurs d'OpenAI, de Nvidia ou d'autres n'ont pas été mesurés.

**Il ne vérifie pas les signatures.** Le manifeste C2PA est lu tel quel : ni
la signature COSE ni les empreintes ne sont contrôlées. L'outil dit ce que le
fichier déclare.

**Un fabricant n'est pas un générateur.** Un Pixel écrit « Google » dans
`Make`, et Google comme Adobe signent aussi des photos d'appareil et des
retouches. Seuls un type de source IPTC « modèle entraîné », des paramètres de
génération, ou un nom de produit génératif (Gemini, Imagen, DALL·E,
Firefly…) dans un champ qui désigne un logiciel font conclure « IA déclarée ».
Une description libre qui parle de la constellation des Gémeaux ne déclare
rien.

**Il ne garde pas l'image.** Rien n'est stocké ni envoyé ; seul le choix de
la carte affichée est mémorisé.

## Spectrogramme audio

L'outil **Spectrogramme audio** (`#/spectrogram`, famille Média) reprend
l'analyse faite à la main avec numpy et matplotlib sur une piste YouTube :
une figure en trois panneaux, exportable en PNG de 2 400 × 2 080 pixels.

- **Spectrogramme** : STFT Hann de 2 048 points (1 024 à 8 192 au choix) au pas
  de 10 ms, puissance moyenne des canaux (ou un seul canal), normalisée pour
  qu'une sinusoïde pleine échelle vaille 0 dB, palette magma de −100 à −10 dB
  (bornes réglables ou ajustées au contenu), échelle linéaire ou logarithmique,
  lignes repères saisies en kHz (16 et 20 par défaut).
- **Niveau et dynamique** : crête et RMS par fenêtre de 100 ms, et en titre la
  sonie intégrée (ITU-R BS.1770, portes −70 LUFS et −10 LU), la plage de sonie
  (EBU Tech 3342) et la crête vraie (suréchantillonnage ×4).
- **Spectre moyen** hors silences (trames sous −70 dBFS RMS écartées), avec les
  coupures franches détectées et les raies dominantes nommées.

Les **coupures franches** sont les marches d'au moins 15 dB sur 400 Hz qu'un
passe-bas d'encodeur laisse dans le spectre moyen (Opus vers 15,7 et 20 kHz,
AAC et MP3 vers 16 kHz) ; un mixage naturel décroît sans marche. Elles disent
qu'un fichier est passé par un codec avec perte, rien de plus.

**La fréquence d'échantillonnage native** est lue dans l'en-tête (WAV, AIFF,
FLAC, Ogg Opus et Vorbis, MP3, MP4/M4A, Matroska Opus) avant le décodage :
l'API Web Audio rééchantillonne tout à la fréquence du contexte, ce qui ferait
perdre le haut d'un fichier à 96 kHz ou inventerait une coupure à 22 kHz sur
un MP3 à 44,1 kHz. Quand l'en-tête n'est pas lisible, la puce « rééchantillonné
par le navigateur » le dit.

**Fichiers longs** : le calcul tourne dans un worker qui garde les canaux pour
la séance (changer la FFT ne redécode rien) ; au-delà de 400 000 trames le pas
s'allonge, et l'image garde au plus 4 000 colonnes, moyennes en puissance des
trames qu'elles couvrent. Plafonds : 500 Mo de fichier, 2²⁸ échantillons
décodés (environ 46 minutes en stéréo à 48 kHz) ; l'écoute est désactivée
au-delà de 2²⁶ échantillons pour ne pas garder deux copies en mémoire.
Un fichier de 20 minutes s'analyse en une vingtaine de secondes.

## Palette d'une image

L'outil **Palette d'image** tire les couleurs dominantes d'une image déposée et
en fait une palette utilisable : hexadécimal, RGB, HSL, variables CSS et SCSS,
jetons JSON. Chaque couleur est mesurée contre le blanc et contre le noir avec
son verdict WCAG, par le même `js/lib/color.js` que l'outil Couleurs, et une
dernière section propose les paires texte sur fond qui atteignent réellement
4.5:1 — blanc et noir compris, parce qu'une palette qui ne se lit nulle part
contre elle-même doit quand même offrir quelque chose de lisible.

Trois décisions font l'outil :

- **L'image ne quitte pas l'onglet et n'est pas conservée.** Elle est décodée,
  ses pixels sont comptés, et la copie décodée est relâchée ; le
  `localStorage` ne voit que les réglages. `createImageBitmap` prend le Blob
  directement, donc il n'y a le plus souvent aucune URL `blob:` ; le repli des
  navigateurs qui en manquent en crée une et la révoque sur les deux issues,
  chargement comme erreur.
- **La résolution analysée est plafonnée par sous-échantillonnage.** Une photo
  de 24 Mpx est lue comme une copie de 0,24 Mpx d'elle-même : elle dit la même
  chose de ses couleurs dominantes pour un centième du travail. Le rapport est
  conservé, car aplatir une image change la surface occupée par chaque couleur,
  donc la palette.
- **La quantification tourne dans un Web Worker**, et le tampon de pixels y est
  transféré plutôt que copié.

La découpe est une **découpe médiane** sur un histogramme quantifié à 5 bits par
canal : au plus 32 768 seaux quelle que soit l'image, donc un coût qui dépend du
nombre de couleurs *distinctes* et jamais du nombre de pixels. Les sommes sont
gardées en 8 bits pleins, si bien que la couleur affichée est la moyenne de
vrais pixels et non celle du seau où ils sont tombés. La boucle est bornée des
deux côtés — une image unie s'arrête au premier tour au lieu de tourner en rond.

Le préfixe des noms d'export est filtré à `[a-z0-9-]` avant d'entrer dans du
CSS ou dans une clé JSON : ce qui est tapé ne devient jamais de la syntaxe, et
ne devient jamais `__proto__` non plus.

## Vérifier l'empreinte d'un fichier

Un éditeur publie une empreinte, on télécharge le fichier, on veut savoir si
les deux se répondent. L'outil « Vérifier une empreinte » lit le fichier par
tranches de 4 Mio (`File.slice`) : à aucun moment il n'est en mémoire en
entier, et un ISO de plusieurs gigaoctets se vérifie sans faire tomber
l'onglet. L'algorithme est déduit de la longueur de ce qui est collé — 32, 40,
64, 96 ou 128 chiffres hexadécimaux, cinq longueurs sans ambiguïté — et peut
être forcé. Le verdict est binaire, et rien dans l'interface ne le nuance.

Deux formes d'entrée sont acceptées : l'empreinte seule, quelle que soit sa
casse et ses coupures, et la ligne entière d'un `sha256sum` (ou d'un
`shasum -a 256 --tag`, format BSD), dont le nom de fichier est extrait et
réaffiché. Le second mode confronte un fichier de sommes complet à un lot de
fichiers déposés, et dit pour chacun s'il correspond, diffère, manque ou n'est
pas listé.

### Pourquoi une primitive écrite à la main

`crypto.subtle.digest` ne travaille qu'en un coup : il n'existe aucune API
d'empreinte incrémentale dans le navigateur. Vérifier un fichier sans le
charger entièrement demande donc un état que la plateforme n'expose pas, et
c'est le seul motif admis ici pour écrire MD5, SHA-1 et SHA-2 à la main
(`public/js/lib/digest-stream.js`).

Deux précautions vont avec. Les constantes ne sont pas recopiées mais dérivées
de leur définition en entiers exacts (`BigInt`) — racines carrées et cubiques
des premiers nombres premiers pour SHA-2, sinus pour MD5 : une faute de frappe
dans une table de 80 mots de 64 bits ne se relit pas, une racine fausse se
voit tout de suite. Et `test/file-verify.test.js` confronte chaque algorithme
aux vecteurs officiels puis, sur les tailles qui font trébucher un bourrage, à
WebCrypto lui-même.

MD5 et SHA-1 restent proposés parce que les sommes existantes en sont pleines.
L'outil affiche, dès qu'ils sont employés, qu'ils ne prouvent rien face à un
adversaire : une contrefaçon partageant l'empreinte se fabrique.

## Compression gzip et deflate

L'outil **Gzip et deflate** compresse et décompresse du texte ou un fichier
déposé, dans les trois enveloppes que la plateforme sait produire : `gzip`
(RFC 1952), `deflate` (DEFLATE emballé dans un en-tête zlib, RFC 1950) et
`deflate-raw` (le flux nu de la RFC 1951, celui qu'on trouve dans un ZIP).

Il ne contient **aucune implémentation de DEFLATE** : `CompressionStream` et
`DecompressionStream` sont natifs depuis 2023, et réécrire à la main une
primitive que la plateforme fournit serait exactement ce que les consignes du
dépôt interdisent. Un navigateur qui ne les expose pas voit un message clair à
la place de l'outil, sur le modèle de la découpe vidéo — rien n'est téléchargé
pour compenser.

Trois décisions font l'outil :

- **La décompression est plafonnée.** Une archive gzip de quelques
  kilo-octets se déplie en gigaoctets : c'est une *bombe de décompression*, et
  c'est une entrée qu'un outil qui accepte les fichiers déposés doit supposer
  hostile. Le lecteur compte ce qui sort, annule la source dès le plafond
  franchi — ce qui reste de la bombe n'est donc jamais lu, donc jamais
  alloué — et rend une erreur nommée. `test/compress.test.js` le vérifie sur
  une vraie bombe de 64 Mio.
- **Le travail se fait en flux.** L'entrée est lue par morceaux et la sortie
  est un `Blob`, que le navigateur est libre d'écrire sur disque : à aucun
  moment l'outil ne réclame que tout tienne en mémoire d'un coup.
- **Le format se reconnaît tout seul à la décompression.** La signature gzip
  et l'en-tête zlib se lisent aux premiers octets ; à défaut, les trois
  formats sont essayés dans un ordre borné. Un plafond dépassé n'est pas un
  « mauvais format » et n'entraîne donc aucun nouvel essai.

Le taux de compression est affiché avec les tailles avant et après, y compris
quand la compression fait **grossir** — cas réel sur un contenu déjà compressé
ou très court, qu'il vaut mieux montrer que masquer.

## Lire les octets d'un fichier

L'outil **Vidage hexadécimal** est celui qu'on voudrait quand on hésite à
déposer un binaire suspect sur un service en ligne : vue hexadécimale avec
décalage, octets et colonne ASCII, type deviné par nombre magique, chaînes
lisibles, et lecture des octets sélectionnés dans les types courants.

Ce qui le rend utilisable sur un fichier de plusieurs centaines de mébioctets
tient en une phrase : **le fichier n'est jamais chargé en entier.** Tout passe
par `File.slice`.

- **L'affichage ne lit que ce qui est à l'écran.** Les lignes visibles, plus
  une marge, servies depuis un cache de blocs de 64 Kio dont on n'en garde que
  quarante-huit. Ouvrir un fichier de 400 Mio coûte la même chose qu'en ouvrir
  un de 4 Kio.
- **La vue est paginée par 65 536 lignes.** Non par goût, mais parce qu'un
  navigateur refuse d'empiler un élément de plusieurs dizaines de millions de
  pixels : plutôt que de mentir sur la position de la barre de défilement en
  la mettant à l'échelle, on pagine, et un décalage reste un décalage exact.
- **La recherche et l'extraction de chaînes balaient par tranches d'un Mio**,
  en rendant la main entre chaque tranche, et s'arrêtent sur demande. La
  recherche se recouvre d'un motif moins un octet, sans quoi un motif à cheval
  sur deux tranches serait raté ; l'extraction tient ses trois pistes — ASCII,
  UTF-16 petit et gros boutiste — d'une tranche à l'autre, sans quoi une
  chaîne à cheval serait coupée en deux.

Le décalage saisi est lu en hexadécimal par défaut — on est dans un éditeur
hexadécimal, `1F` y vaut 31 — les deux bases restant écrivables sans ambiguïté
(`0x1F`, `$1F`, `1Fh` d'un côté, `#31`, `31d` de l'autre).

Rien de ce qui vient du fichier ne devient autre chose que du texte : chaque
octet affiché est un nœud de texte, la table des signatures est écrite à la
main et figée, et aucun contenu ne sert jamais de clé d'objet. Les chaînes
extraites sont bornées en nombre comme en longueur : quatre mébioctets
d'espaces produisent une chaîne coupée à 4 096 caractères, pas une chaîne de
quatre millions.
## Lire un certificat X.509

Un certificat, une chaîne complète ou une demande de signature se collent au
format PEM ; un fichier DER se dépose. L'outil affiche le sujet, l'émetteur, le
numéro de série, la période de validité, l'algorithme de signature, la clé
publique et sa taille, les extensions décodées (SAN, usages de clé et usages
étendus, contraintes de base, identifiants de clé, points de distribution de
CRL, accès aux informations de l'autorité, politiques) et les empreintes SHA-1
et SHA-256 du certificat. Pour une chaîne, chaque maillon est affiché et l'ordre
est constaté.

Trois décisions font l'outil :

- **Le parseur ASN.1 DER est écrit à la main** (`js/lib/asn1.js`), parce qu'il
  n'y a ni dépendance npm ni étape de build ici, et qu'un décodeur de la
  plateforme n'existe pas. C'est la surface d'attaque : tout ce qui entre vient
  d'un presse-papiers ou d'un fichier déposé. Trois bornes le tiennent — la
  taille de l'entrée, la profondeur d'imbrication, le nombre de nœuds produits.
  Toute longueur est confrontée à ce qui reste réellement du tampon avant
  d'être suivie, la forme indéfinie est refusée (elle n'existe pas en DER, et
  l'accepter ouvrirait une boucle dont la fin dépendrait de l'entrée), et
  aucune boucle du fichier ne peut ne pas terminer : chacune consomme au moins
  un octet ou décrémente un budget. Un bloc illisible est signalé et n'empêche
  pas de lire les autres.

- **L'outil décode, il n'affirme rien qu'il ne vérifie.** Aucune signature
  n'est vérifiée, aucune chaîne remontée jusqu'à un magasin de confiance,
  aucune CRL ni OCSP interrogée — il n'y a pas de réseau. Le seul état affiché
  est celui de la période de validité, et il est nommé comme tel : « dans sa
  période de validité », jamais « certificat valide ». L'ordre d'une chaîne est
  constaté sur les noms et, quand les deux extensions sont là, sur les
  identifiants de clé : c'est un constat de cohérence, pas une validation.

- **Aucun champ du certificat ne devient du HTML.** Un sujet peut contenir
  n'importe quoi : tout passe par `createElement` et `textContent`. Les
  caractères de contrôle et les marques bidirectionnelles sont remplacés par
  U+FFFD dès la lecture, pour qu'un RLO glissé dans un CN ne retourne pas
  l'affichage d'un nom de domaine. Les rares valeurs qui deviennent un lien —
  une URL de CRL, un répondeur OCSP — sont filtrées par schéma : `http`,
  `https`, `ldap`, `ldaps` et rien d'autre, donc jamais `javascript:` ni
  `data:text/html`.

Une clé privée collée par mégarde n'est jamais décodée : le bloc est écarté et
l'outil le dit. Les empreintes passent par WebCrypto, pas par une primitive
maison, et sont celles qu'affiche `openssl x509 -fingerprint` — les tests le
vérifient sur les mêmes fichiers.
## Lire les signatures d'un PDF

Un contrat signé est exactement le fichier qu'on ne dépose pas sur un
vérificateur en ligne. L'outil **Signatures d'un PDF** lit ses champs de
signature dans l'onglet : le nom déclaré du signataire, la date, le motif, le
lieu, le contact, le gestionnaire de signature, le verrouillage `DocMDP` quand
il y en a un, puis la signature CMS elle-même — fonction d'empreinte,
algorithme, heure signée, horodatage d'un tiers — et les certificats qu'elle
transporte, chaînés du signataire vers ce que le fichier contient de plus
haut, avec leurs empreintes SHA-1 et SHA-256.

Trois décisions font l'outil :

- **Le document n'est jamais rendu.** Aucune page n'est dessinée, aucun flux
  n'est déplié, aucune pièce jointe n'est ouverte, et le JavaScript qu'un PDF
  peut embarquer n'est jamais exécuté : le fichier reste une suite d'octets
  qu'on parcourt. Ce qu'il contient d'actif — JavaScript, action à
  l'ouverture, lancement de programme, pièce jointe, XFA, chiffrement — est
  signalé, jamais suivi. Le lecteur d'objets PDF (`js/lib/pdf-sign.js`) est
  borné comme le lecteur DER : taille du fichier, nombre de signatures,
  distance de recherche en arrière, nombre de jetons, profondeur
  d'imbrication ; aucune de ses boucles ne peut ne pas terminer, et un
  fichier tronqué ou forgé est refusé avec sa raison.

- **L'étendue couverte est un résultat de premier plan.** Une signature PDF ne
  couvre que ce que son `/ByteRange` désigne ; tout ce qui a été ajouté ensuite
  au document lui échappe. L'outil mesure les octets couverts, vérifie que le
  seul intervalle laissé libre tombe bien sur la signature elle-même, et dit
  sans détour quand la signature ne couvre pas tout le fichier — en nommant le
  nombre d'octets ajoutés après coup.

- **Il lit, il ne valide pas.** Sans magasin de confiance, il n'établit aucune
  validité juridique : aucune signature n'est recalculée, aucune chaîne
  remontée jusqu'à une racine de confiance, ni CRL ni OCSP interrogée. La
  seule chose qu'il vérifie vraiment est l'empreinte des octets couverts,
  comparée à celle que la signature déclare dans ses attributs signés : cela
  dit que la zone signée est bien celle sur laquelle l'empreinte a été
  calculée, pas qui a signé. L'interface énumère ces limites en tête d'outil,
  avant tout résultat.

Le décodage des certificats n'est pas réécrit : `js/lib/cms.js` lit le
PKCS#7 avec le lecteur DER et le décodeur X.509 de l'outil de certificats.
Les vecteurs de test sont de vrais PDF signés par OpenSSL — un signé
intégralement, un signé puis modifié par une révision incrémentale, un de
certification à chaîne incomplète — plus une série d'entrées hostiles.

## Punycode et noms de domaine trompeurs

Un nom de domaine internationalisé se voit sous deux formes : celle que l'œil
lit (`münchen.de`) et celle que le résolveur DNS reçoit (`xn--mnchen-3ya.de`).
L'outil **Punycode et IDN** convertit dans les deux sens, étiquette par
étiquette, et accepte indifféremment l'une ou l'autre en entrée — y compris un
nom qui mélange les deux.

La conversion n'est que la moitié de l'outil. L'autre moitié est la raison pour
laquelle le punycode existe : c'est le mécanisme du **domaine sosie**. Le
détecteur est donc un résultat de premier plan, pas une note de bas de page.

- **Le mélange d'écritures.** `pаypal.com` s'écrit avec un `а` cyrillique au
  milieu de lettres latines. L'outil le dit, et nomme les écritures en cause.
  L'extension, ASCII par construction, ne compte pas : `日本.jp` n'est pas un
  mélange, c'est un nom japonais.
- **Le sosie d'écriture entière.** `аррӏе.com` ne mélange rien du tout : il est
  intégralement cyrillique. Il se lit pourtant « apple ». L'outil rapproche
  chaque caractère de son sosie latin et signale un nom qui se lit comme de
  l'ASCII sans en contenir une lettre.
- **Ce qui ne se voit pas.** Espace de largeur nulle, trait d'union
  conditionnel, contrôle bidirectionnel : ces caractères sont affichés par leur
  nom, jamais tels quels, et chacun porte son point de code.

Chaque caractère suspect est présenté avec son point de code (`U+0430`), son
écriture et son sosie latin s'il en a un — c'est ce qui permet de vérifier soi-
même plutôt que de croire le verdict.

Deux règles gouvernent la sécurité de l'outil lui-même. Le nom analysé **n'est
jamais rendu cliquable ni chargé** : ni `href`, ni `src`, ni requête — un
domaine sosie ne doit pas devenir un lien d'un simple passage dans l'outil. Et
l'implémentation de la RFC 3492 est maison, dans les deux sens, parce que la
plateforme ne l'expose pas au navigateur ; elle est donc vérifiée sur les
vecteurs officiels de la section 7.1 de la RFC, encodage et décodage.

## Jeux de société

Treize outils, et une famille définie par sa situation d'usage plutôt que par
son sujet : **l'appareil est posé sur la table, à plat, au milieu de plusieurs
personnes, et personne n'a de clavier.** C'est cette contrainte qui commande la
conception. Un outil de cette famille dont les calculs sont exacts mais qu'on
ne peut pas lire à un mètre, ou qui s'éteint au milieu d'une manche, est un
outil raté.

Le critère d'entrée est simple : *ce qu'on cherche sur son téléphone quand la
boîte est ouverte et que la partie ne démarre pas.* Compter les points, savoir
qui commence, arbitrer un tirage, distribuer des rôles, chronométrer un joueur
trop lent. Les jeux jouables — morpion, puissance 4 — sont hors périmètre : ce
ne serait plus un couteau suisse, ce serait une ludothèque.

Le socle commun vit dans `js/lib/table.js`, pas recopié treize fois :

- **Le verrou d'écran.** Tout outil qui reste affiché pendant une partie
  demande `navigator.wakeLock.request('screen')` au montage et le relâche au
  démontage. L'API n'existe pas partout : l'absence se dégrade en silence. Elle
  est surtout **reprise sur `visibilitychange`**, sans quoi le verrou meurt au
  premier message reçu, et l'écran s'éteint avec lui.
- **Lisible à un mètre.** Les chiffres qui comptent sont dimensionnés en
  `clamp()` sur la largeur de la fenêtre, jamais en `rem` fixes.
- **Le doigt est le seul périphérique.** Cibles d'au moins 48 px, rien
  d'accessible au seul survol, rien d'obligatoire au clavier. `touch-action:
  none` sur les seules surfaces multi-touches, `user-select: none` sur ce qu'on
  tapote. Aucun raccourci clavier n'est ajouté par cette famille.
- **Les sons sont synthétisés** par la Web Audio API. Rien n'est téléchargé,
  ici comme ailleurs.

Deux points méritent d'être expliqués.

### Le générateur à graine, et pourquoi il n'est pas cryptographique

Le tirage au sort accepte une **graine** facultative. Vide, l'aléa reste
`crypto.getRandomValues`, comme partout dans l'application. Remplie, il passe
par `sfc32` amorcé par `cyrb128` (`js/lib/prng.js`), et l'interface le dit en
toutes lettres : **un tirage reproductible n'est pas un tirage secret.** L'état
tient en 128 bits d'arithmétique ordinaire, la graine est un mot tapé par un
humain, et quiconque a la graine retrouve toute la suite — c'est exactement
l'objet. On y rejoue une manche, on n'y tire pas un mot de passe ni un rôle
caché ; c'est pourquoi la distribution des rôles secrets est la seule fonction
de la famille qui **n'accepte pas** de source à graine.

Le rejet de la fin incomplète de plage est le même que celui du tirage
cryptographique : un tirage reproductible est aussi peu biaisé qu'un autre,
seule sa prévisibilité change. `test/prng.test.js` fige des vecteurs — si
quelqu'un touche une constante de mélange, une partie rejouée l'an prochain à
partir de la même graine ne donnerait plus le même tirage, et rien d'autre ne
le dirait. Le bouton **graine suivante** enchaîne les rounds d'une même liste
de façon reproductible mais différente : `graine`, `graine#2`, `graine#3`.

La notation de dés monte au niveau attendu par un rôliste (`js/lib/dice.js`) :
garder et jeter (`4d6kh3`, `kl`, `dh`, `dl`), avantage et désavantage
(`2d20kh1`, `2d20kl1`), dés explosifs (`d6!`), succès comptés (`10d10>7`),
plusieurs jets d'un coup, et la distribution de l'expression tracée en SVG.
Une expression est lue par **une seule expression régulière** : rien ne
recurse, et chaque boucle porte une borne dure — le nombre de dés, les faces,
et les relances explosives, bornées deux fois, par dé et par expression. Une
expression collée ne doit pas pouvoir figer un onglet. La distribution est un
échantillonnage assumé plutôt qu'un dénombrement exact, et l'outil affiche sur
combien de jets elle a été estimée.

### L'arbitrage du buzzer, à l'horodatage de l'événement

Tout l'outil **Buzzer** tient dans une décision : qui a touché en premier. Elle
se prend sur `event.timeStamp`, l'horodatage que le navigateur pose sur
l'événement pointeur au moment de la saisie — **jamais** sur un `Date.now()` lu
dans le gestionnaire. Entre deux doigts sur un même écran l'écart se compte en
millisecondes, et le gestionnaire, lui, s'exécute quand la boucle d'événements
a bien voulu s'en occuper : une mise en page ou un ramasse-miettes valent
facilement plus que l'écart à mesurer.

Reste le cas que produit vraiment un écran : deux appuis au même horodatage. La
résolution de `timeStamp` est volontairement grossie par les navigateurs contre
les attaques temporelles, si bien qu'un écart réel de 0,3 ms peut revenir à
zéro. Trancher sur l'ordre d'arrivée des gestionnaires reviendrait à laisser la
boucle d'événements désigner le gagnant : l'outil annonce un **ex æquo**.

### Le reste, en bref

La **feuille de score** est le seul outil de la famille qui survive à la
fermeture de l'onglet, et son total est calculé, jamais saisi — c'est sa raison
d'être. Ses modèles (Yahtzee et son bonus, Skull King, tarot, belote, score
simple) sont des **données** dans `js/lib/scorepad.js` : ajouter une feuille
préréglée n'est pas écrire du code. La saisie passe par un pavé numérique
propre à l'outil, parce que le clavier du système cache la moitié de la feuille
au moment où il apparaît.

À l'inverse, les **rôles secrets** et le **vote secret** n'écrivent rien sur le
disque : la distribution et les bulletins vivent dans la mémoire de l'onglet et
meurent avec lui. Un rôle qui traîne dans le `localStorage` d'un appareil qui
circule de main en main n'est plus un rôle secret. La révélation se fait par
**appui long** et non par un bouton : un bouton se tapote par accident, et un
rôle révélé ne se re-cache pas. En mode anonyme, le vote ne conserve aucun
bulletin — pas même en mémoire : seul un décompte est incrémenté, si bien que
rien ne peut répondre à « qui a voté quoi », ce qui est précisément ce que le
mode promet.

Les **comptes de tarot et de belote** appliquent aux cartes le critère de la
famille Maths utiles — un calcul qu'on refait, qu'on fait de tête, et qu'on
fait mal. La formule est affichée valeurs substituées, et la variante retenue
est nommée : barème de la Fédération française de tarot, où le petit au bout et
la poignée reviennent au camp qui **gagne** la donne, quel que soit celui qui
les a annoncés. Belote simple et coinche sont proposées séparément, parce que
personne ne doit être compté sous une règle qu'il n'a pas acceptée.

Les **équipes sous contraintes** disent une contradiction en clair — « A avec
B, B avec C, mais A séparé de C » — au lieu de la résoudre en douce par un
tirage au hasard. La recherche est locale et bornée deux fois : en
redémarrages du placement glouton, et en itérations de l'amélioration par
échanges. Elle rend donc toujours une réponse en quelques millisecondes, jamais
l'optimum garanti, et elle en propose plusieurs — parce que la meilleure
solution n'est pas toujours celle qui plaît à la table.

Les listes de **mots d'ambiance** sont embarquées et versionnées avec le dépôt,
comme les gabarits `.gitignore` et les dictionnaires de phrases de passe. Elles
ont été écrites pour ce dépôt : ce sont des noms communs, des verbes, des
métiers et des figures du domaine public, choisis pour ce qu'ils miment — les
jeux en boîte que ces listes servent restent la propriété de quelqu'un, et
leurs cartes avec eux. La réserve est mélangée une fois puis tirée une à une,
ce qui rend « 42 mots restants » exact plutôt qu'estimé.

Les **cartes** sont dessinées en SVG et non en images : net à toute taille,
quelques centaines d'octets, et rien à télécharger. Les **grilles de bingo**
s'impriment par un `@media print` qui retire la barre latérale, les boutons et
le fond sombre — une page de grilles sortie en gris ne se joue pas. Chaque
colonne d'une grille tire dans sa propre plage, aucun numéro ne s'y répète, et
deux grilles d'un même tirage ne sont jamais identiques ; quand la plage est
trop étroite pour le nombre demandé, le tirage s'arrête et le dit au lieu de
tourner en rond.

## Tirage au sort

L'outil **Tirage au sort** couvre les six gestes du hasard : tirer dans une
liste collée (avec ou sans remise), lancer des dés, jouer à pile ou face, tirer
un nombre dans un intervalle, mélanger une liste entière, et répartir en
équipes — par nombre d'équipes ou par taille de groupe. La logique est dans
`js/lib/draw.js`, hors du DOM.

Il appartient à la famille **Jeux de société**, qui lui a ajouté
la graine reproductible et la notation de dés complète décrites juste au-dessus.

Deux points qui font la différence entre un tirage et un tirage juste :

- **L'aléa est `crypto.getRandomValues`**, et le tirage d'un entier dans
  `[0, n[` rejette la fin incomplète de la plage 32 bits. Sans ce rejet, un
  simple `% n` rendrait les premières valeurs plus probables que les dernières
  dès que `n` ne divise pas 2³² — un biais invisible à l'œil et bien réel sur
  un d6 ou une liste de dix noms.
- **Le mélange est un Fisher-Yates arrière**, qui consomme exactement un tirage
  de taille `i+1` par position. Les `n!` suites de choix tombent alors une à
  une sur les `n!` permutations : le test énumère les 24 suites d'une liste de
  quatre éléments et vérifie que chaque ordre sort exactement une fois. La
  variante fautive (tirer sur tout le tableau à chaque tour) produirait `n^n`
  suites pour `n!` ordres, donc des ordres strictement plus probables que
  d'autres.

L'historique est celui de **la session** : il vit dans l'onglet et meurt avec
lui. Un tirage peut être une décision qu'on préfère ne pas laisser écrite sur
la machine ; seules les entrées et les réglages sont conservés, comme partout
ailleurs.

La liste collée est traitée comme hostile : taille bornée (100 000 caractères),
nombre d'entrées borné (5 000), entrée trop longue coupée à 200 caractères, et
l'interface le dit au lieu de perdre du contenu en silence. Rien ici ne
construit d'objet à partir du texte saisi, donc rien à polluer.

## Lecture de QR code

Le pendant du générateur : une image déposée, collée ou filmée entre, du texte
sort. **Le décodeur est écrit dans ce dépôt** (`js/lib/qr-decode.js`), sans
bibliothèque ajoutée — binarisation adaptative, recherche des trois motifs de
repérage, transformation perspective, échantillonnage des modules, information
de format, correction Reed-Solomon sur GF(256) et lecture du flux binaire. Les
seules données venues d'ailleurs sont les tables normatives, **extraites du
générateur déjà vendorisé** (`vendor/qrcode.js`, MIT) : générer et lire
partagent une source de vérité unique, et une table fausse casserait les deux.

Le décodage tourne dans un **Web Worker** : une photo de quarante mégapixels
ou une image de la caméra toutes les 160 ms ne fige jamais l'onglet.

Ce que les tests tiennent : les 40 versions et les 4 niveaux de correction sont
encodés puis relus, dans les quatre orientations, en couleurs inversées et à
contraste faible ; la correction d'erreurs répare la casse qu'elle peut réparer
et **refuse au-delà plutôt que d'inventer** ; les exemples de flux binaire de
l'ISO/IEC 18004 sont vérifiés tels quels.

Côté sécurité, le contenu d'un QR code est la chaîne la moins fiable de toute
l'application — elle a été imprimée par un inconnu et ne peut pas être lue
avant d'être scannée :

- il est affiché avec `textContent`, et ne devient **jamais** un lien sans deux
  conditions réunies : un schéma sur une liste blanche courte (`http`, `https`,
  `mailto`, `tel`, `sms`, `geo`) **et** une confirmation de l'utilisateur, qui
  voit l'adresse écrite en toutes lettres avant de décider. Un QR portant
  `javascript:` ou `data:text/html` reste du texte et n'ouvre rien ;
- la caméra ne démarre qu'au clic, le dit pendant qu'elle tourne, et s'arrête à
  la sortie de l'outil — aucune image du flux n'est conservée ;
- une URI `otpauth:` porte un secret : il est masqué par défaut, jamais rendu
  cliquable, jamais écrit dans le titre de la page, l'adresse ou la console ;
- **rien de ce qui est lu n'est écrit dans le `localStorage`**. L'historique
  est celui de la session, en mémoire, et disparaît avec l'onglet.

## Convertisseur d'unités

L'outil **Convertisseur d'unités** couvre douze familles — longueur, masse,
volume, surface, température, vitesse, pression, énergie, puissance, angle,
durée, tailles de données — soit 135 unités. Une valeur saisie est convertie
vers *toute* la famille d'un coup, et une recherche trouve une unité par son
symbole ou par son nom, dans les deux langues, quelle que soit la langue de
l'interface. Toute la logique est dans `js/lib/units.js`, hors du DOM.

Deux détails font la différence entre un convertisseur et un convertisseur
juste :

- **Une unité est un rapport d'entiers vers l'unité de base de sa famille**,
  pas un facteur flottant. La conversion s'écrit alors
  `v × nA × dB / (dA × nB)`, une multiplication et une division, là où passer
  par la base en arrondit deux fois. C'est ce qui fait tomber 100 cm sur 1 m
  *exactement*, et un pouce sur 2,54 cm, quand une chaîne `v × 0,01 / 0,01`
  dérive sur les derniers chiffres.
- **La température est affine, et le décalage est en unité de base** :
  `base = v × n / d + off`. Écrire l'inverse, `(v + off) × n / d`, marche sur
  les exemples de manuel et se casse sur `0 K → °C`, où la soustraction de deux
  valeurs voisines fait remonter le bruit à 5 × 10⁻¹⁴ au lieu de zéro. Le
  résultat est ensuite ramené à 14 chiffres significatifs, ce qui efface le
  `32,00000000000007` d'un Fahrenheit sans toucher à un chiffre qu'une
  conversion pourrait légitimement produire.

**Les tailles de données distinguent les deux échelles** : ko, Mo, Go valent
10³, 10⁶, 10⁹ octets, tandis que Kio, Mio, Gio valent 2¹⁰, 2²⁰, 2³⁰. C'est
toute la différence entre le disque de 1 To du fabricant et les 931 Gio que
compte le système.

La saisie est traitée comme hostile : la taille est bornée à 64 caractères et
l'exposant à ±308, la virgule décimale et les séparateurs de milliers sont
acceptés, et tout le reste est refusé avec un message plutôt que propagé en
`NaN`. Les identifiants d'unité, qui viennent aussi du `localStorage`, passent
par des `Map` : `__proto__` n'y est qu'une clé absente de plus.

## Partage de secret (Shamir)

L'outil **Shamir** découpe un secret en `n` parts dont `k` suffisent à le
recomposer, et rien de moins que `k` n'apprend quoi que ce soit. Le calcul se
fait dans GF(256), octet par octet, polynôme irréductible `0x11B`, coefficients
tirés par `crypto.getRandomValues`. Tout est dans `js/lib/shamir.js`, hors du
DOM.

### Le format d'une part

```
SAK1-<idDécoupage>-<k>-<index>-<données base32>-<contrôle>
```

| Champ | Ce qu'il est |
|---|---|
| `SAK1` | version du format. Un futur mode (`ssss`, SLIP-0039) s'ajoutera à côté, sans casser les parts déjà imprimées. |
| `idDécoupage` | 4 caractères tirés au hasard au découpage, identiques sur les `n` parts. C'est ce qui fait refuser le mélange de deux jeux. |
| `k` | le seuil, en clair : la recomposition n'a donc rien à demander. |
| `index` | 1 à 255, l'abscisse du point. |
| données | base32 sans caractères ambigus (alphabet de Crockford : ni `I`, ni `L`, ni `O`, ni `U`). Ces parts finissent recopiées à la main ; le base64 y est un piège. À la lecture, `I` et `L` sont relus comme `1`, `O` comme `0`. |
| contrôle | 6 caractères de CRC-32 sur toute la ligne, pour attraper une faute de frappe. |

Le secret est précédé, avant découpage, d'un octet fixe : il évite qu'un secret
vide produise une part au champ de données vide, et signale au passage une
recomposition franchement absurde.

L'`idDécoupage` et le seuil en clair sont une fuite d'information volontaire et
sans conséquence : ils ne disent rien du secret, et ils suppriment la classe
d'erreurs la plus coûteuse.

### Shamir ne protège pas l'intégrité

C'est le piège du schéma, et c'est ce qui fait perdre des secrets pour de bon :
**une part abîmée, une part venue d'un autre découpage, ou un seuil mal deviné
produisent un faux secret, silencieusement, sans le moindre message d'erreur.**

L'outil ramène ce risque à ce qu'il peut, et pas au-delà :

- chaque ligne est validée avant tout calcul, et refusée si sa somme de
  contrôle ne tombe pas juste ;
- des parts d'`idDécoupage` différents, de seuils différents ou de longueurs
  différentes sont refusées plutôt que mélangées ;
- au-delà de `k` parts fournies, les parts surnuméraires sont recoupées contre
  le polynôme reconstruit : une part fausse y est vue.

Aucun de ces contrôles n'est une vérification du secret. **La seule preuve est
l'empreinte SHA-256 tronquée**, proposée au découpage et à noter à part. Elle
est facultative, et c'est une fuite mineure assumée : qui la détient peut
confirmer un secret deviné.

L'interopérabilité avec `ssss` (GF(2^n)) et SLIP-0039 (parts en mots) n'est pas
dans cette version ; le champ `SAK1` est là pour les accueillir plus tard.

Le secret est plafonné à 4 Ko : le découpage coûte une multiplication par
octet, par part et par degré, et ces parts sont faites pour être recopiées à la
main. C'est une clé qu'on découpe, pas un fichier.

### Chaque part s'exporte en QR code

Recopier une part à la main est une source de fautes ; un QR code n'en fait
pas. Chaque part affichée porte donc un bouton **QR** qui montre le symbole,
et de quoi l'emporter en SVG (vectoriel, pour l'impression) ou en PNG.

Le QR encode la ligne `SAK1-…` telle quelle, sans enrobage : n'importe quel
lecteur la rend, y compris celui de la boîte à outils, et elle se recolle dans
l'onglet « Recomposer ». La correction d'erreur est en `Q` — un quart du
symbole peut être abîmé — parce qu'une part finit dans un tiroir, photocopiée
et photographiée de travers. Comme une part n'est faite que de majuscules, de
chiffres et de tirets, l'encodeur choisit le mode alphanumérique du QR : onze
bits pour deux caractères au lieu de seize, donc un symbole nettement plus
petit qu'en mode octet.

Le QR est caché tant qu'on ne le demande pas, il n'est fabriqué qu'à l'affichage
et il disparaît avec le reste au « Vider » comme au départ de l'outil : rien
n'en est écrit nulle part.

L'encodage vit dans `js/lib/qr-svg.js`, partagé avec l'outil **QR code** :
`qrMatrix` (le calcul) et `qrPathData` (la géométrie) sont purs et testés sous
Node, `qrSvg` est le seul étage qui touche au document.

## Bannières ASCII

L'outil **Bannière ASCII** dessine un mot en gros caractères, celui qu'on colle
en tête de script, dans un MOTD ou dans un README. Le rendu est dans
`js/lib/figlet.js`, hors du DOM, et les polices sont dans le dépôt.

### Le format d'une police

Une police est **un module ES par police**, sous `js/lib/figfonts/<id>.js`, dont
l'export par défaut est un objet nu :

```js
export default {
  id: 'banner',      // le nom du module lui-même, vérifié par les tests
  height: 7,         // le nombre de lignes de chaque glyphe, sans exception
  space: 4,          // la largeur, en colonnes, de l'espace entre deux mots
  kern: 1,           // les colonnes insérées entre deux glyphes voisins
  ascii: true,       // vrai quand le dessin n'utilise que de l'US-ASCII
  missing: [...],    // le glyphe dessiné pour ce que la police n'a pas
  glyphs: { A: ['ligne', 'ligne', …], … },
};
```

Un glyphe est un tableau d'exactement `height` chaînes. Les lignes peuvent être
inégales : le rendu les complète à la plus large, une police n'a donc pas à
traîner des espaces de fin. Les clés sont en majuscules uniquement — le texte
est replié avant toute recherche.

**Chaque police est chargée à la demande** : ouvrir l'outil en télécharge une
seule, en changer en télécharge exactement une de plus, et déplier la liste
d'aperçus les charge une à une.

| Police | Ce qu'elle est |
|---|---|
| `standard` | le tracé classique des bannières de terminal, cinq lignes, dessiné à la main, ASCII pur |
| `banner` | le dièse du `banner` d'Unix, sept lignes, ASCII pur |
| `block` | encre pleine (`█`), colonnes doublées pour rétablir le rapport |
| `shadow` | la même forme, doublée d'une ombre portée d'une cellule |
| `compact` | demi-blocs, deux lignes de points par ligne de texte |
| `braille` | huit points par caractère : la bannière la plus compacte possible |

Les cinq dernières dérivent d'une même matrice de points de 5 × 7, écrite en
clair dans `scripts/gen-banner-fonts.mjs`, qui régénère leurs fichiers. Ce
n'est pas une étape de construction : les fichiers produits sont commités, et
ce qui est servi reste exactement ce qui est écrit dans `public/`. Corriger un
glyphe se fait dans la matrice, une fois, puis :

```sh
node scripts/gen-banner-fonts.mjs
```

### Ce qui dégrade plutôt que de disparaître

Une police de bannière tient une septantaine de glyphes ; « é » n'en fait
jamais partie. Le texte est donc replié avant le dessin : décomposition NFD,
retrait des diacritiques, mise en majuscules, caractères de contrôle et
espaces successifs réduits à un espace simple. « Éléphant » devient
« ELEPHANT ».

Ce qui ne se replie pas du tout — un idéogramme, un emoji — est dessiné avec
le glyphe `missing` de la police, **et signalé sous la bannière** : rien ne
disparaît en silence.

Le texte est plafonné à 120 caractères et la largeur à 400 colonnes. Au-delà,
le texte est coupé, et la coupe est dite.

### Le dessin ne referme pas le commentaire qui le porte

La sortie s'habille en commentaire pour un langage donné (`#`, `//`, `;`,
`--`, `/* */`, `<!-- -->`). Un dessin de bannière est plein de barres obliques,
d'étoiles et de tirets : il contient très facilement la séquence même qui
fermerait le commentaire, et livrerait le reste au compilateur. Chaque style
dit donc comment neutraliser sa propre fermeture — `*/` devient `* /`, `--`
devient `- -` en HTML.

## Fabricants d'adresses MAC

L'outil **Adresses MAC** tire une adresse valide et retrouve le fabricant
d'une adresse existante. Les deux gestes se font hors ligne : la base des
préfixes de l'IEEE est **dans le dépôt**, gzippée puis encodée en base64
(`public/js/lib/oui-data.js`, ~740 ko pour 53 750 attributions). Elle n'est
importée qu'au moment où quelqu'un cherche un fabricant — ouvrir l'outil ne la
charge pas — et `DecompressionStream` la décompresse dans le navigateur.

Sa métadonnée vit à côté, en clair et en quelques lignes
(`public/js/lib/oui-meta.js`) : origine, licence et date de version sont donc
affichées sans rien décompresser.

**La mise à jour est un geste manuel, jamais un appel réseau de
l'application** :

```sh
node scripts/update-oui.mjs                     # télécharge les trois registres IEEE
node scripts/update-oui.mjs --from <dossier>    # relit des CSV déjà téléchargés
```

Le script récupère les registres publics MA-L (24 bits), MA-M (28) et MA-S
(36), n'en garde que le préfixe et l'organisation — pas l'adresse postale —,
fusionne les rares préfixes attribués deux fois (`080030` en porte trois depuis
les années 1980) et réécrit les deux modules. La recherche répond toujours par
le bloc le plus fin : sans quoi tout MA-S s'annoncerait « IEEE Registration
Authority ».

## Sélecteur d'emoji

L'outil **Sélecteur d'emoji** cherche un emoji par son nom ou par un mot-clé,
copie son caractère en un clic, et en donne les écritures qu'on recopie
vraiment : points de code, entité HTML (hexadécimale et décimale), échappement
CSS, littéral JavaScript, et sa forme UTF-16.

Le catalogue est **dans le dépôt** : un document JSON gzippé puis encodé en
base64 (`public/js/lib/emoji-data.js`, ~125 ko pour 1 914 emojis), importé à
l'ouverture de l'outil et décompressé par `DecompressionStream`. Sa métadonnée
vit à côté, en clair (`public/js/lib/emoji-meta.js`) : origine, licence et
versions s'affichent sans rien décompresser.

**Aucune image n'est chargée** : ce qui s'affiche est la police du système.
C'est ce qui distingue cet outil d'un site d'emojis, qui livre un caractère au
prix d'une poignée de traqueurs.

La recherche interroge les deux langues à la fois — « licorne » et « unicorn »
trouvent le même emoji —, replie les accents et les ligatures (« coeur »
trouve « cœur rouge »), et accepte qu'on lui colle un emoji pour l'identifier.
Le teint, quand l'emoji en accepte un, s'applique à l'aperçu, à la copie et aux
écritures. Les emojis récemment copiés restent sur l'appareil, dans le
`localStorage`, et nulle part ailleurs.

**La mise à jour est un geste manuel, jamais un appel réseau de
l'application** :

```sh
node scripts/update-emoji.mjs                    # télécharge Unicode et CLDR
node scripts/update-emoji.mjs --from <dossier>   # relit des fichiers déjà là
```

Le script lit `emoji-test.txt` (UTS #51) pour la liste normative, ses groupes
et son ordre, puis les annotations CLDR anglaises et françaises pour les noms
et les mots-clés. Les variantes de teint sont rattachées à leur emoji de base ;
les séquences bicolores — deux personnes de teints différents — ne sont pas
reprises, elles demanderaient deux sélecteurs pour un usage marginal.

Origine et licence : liste Unicode et annotations CLDR, sous
[Unicode License v3](https://www.unicode.org/license.txt) (SPDX
`Unicode-3.0`), © Unicode, Inc.

## Tables de référence

L'outil **Tables de référence** réunit les sept tables qu'on va chercher
ailleurs dix fois par semaine : les codes de statut HTTP (avec, pour chacun,
quand c'est la bonne réponse — 401 contre 403, 302 contre 307), les types MIME
et leurs extensions dans les deux sens, les signaux POSIX avec leur numéro et
leur comportement par défaut, les codes de sortie de `sh` et la table
`sysexits.h`, les ports bien connus, les 128 points de code ASCII et les codes
de touches du navigateur (`event.key`, `event.code`, `keyCode`).

Une seule recherche porte sur les sept tables à la fois, accents ignorés :
`404`, `image/webp`, `SIGTERM`, `5432` ou `KeyA` tombent au bon endroit sans
qu'on ait à choisir la table d'abord. Trois outils voisins y renvoient quand
c'est pertinent — `curl → fetch` vers les statuts, sous-réseaux IPv4 vers les
ports, aides-mémoire vers l'ensemble.

Le contenu est du JSON embarqué dans le dépôt, un fichier par table et par
langue sous `public/js/lib/reftables/`, importé à la demande et dans la seule
langue affichée : ouvrir un autre outil ne charge rien de tout ça. Chaque
fichier est relu par le même lecteur borné que les aides-mémoire (bornes de
taille et de nombre, champs pris dans une liste fermée, aucune clé
inattendue), et chaque cellule est posée en `textContent`.


## Signature manuscrite

Dans `#/signature`, choisis une encre et une pointe puis signe sur la feuille.
Le stylet indique la pression et l’inclinaison quand le matériel les fournit.
À la souris ou avec un écran sans mesure de pression, ralentis pour appuyer
davantage. Au clavier, les flèches déplacent la pointe, Maj accélère le
déplacement et la barre d’espace pose ou lève le stylo.

Le dessin est lissé entre les positions successives. La bille dépose de
l’encre à intervalles réguliers le long de la courbe. Le grain dépend de la
position sur le papier et les irrégularités de débit dépendent du trajet de
la bille. Chaque trait conserve sa graine pour que l’annulation du trait
suivant (Ctrl+Z ou Cmd+Z) laisse les précédents intacts.

**Télécharger** et **Copier** utilisent le même PNG transparent en haute
résolution, recadré autour de l’encre. Le guide et la feuille restent à
l’écran. La copie dépend de la prise en charge des images par le
presse-papiers du navigateur. Les traits restent en mémoire dans l’onglet
jusqu’à leur effacement ou au rechargement. L’image obtenue ne contient
aucun certificat et ne prouve pas l’identité du signataire.

## Signer un PDF

Apposer une signature manuscrite sur un contrat est le geste pour lequel on
confie le plus volontiers un document confidentiel à un site inconnu. L'outil
fait tenir le tout dans l'onglet : pdf.js rend les pages, pdf-lib réécrit le
document, les deux sont servis depuis notre origine, et rien ne part sur le
réseau. Les deux bibliothèques sont vendorisées à la construction de l'image,
en versions exactes.

### Ce n'est pas une signature électronique, et c'est écrit

Aucun certificat, aucun horodatage, aucune valeur probante au sens d'eIDAS :
c'est un tracé manuscrit posé sur une page, comme un stylo sur du papier. Un
bandeau le dit dans l'outil, parce que c'est la seule chose qu'un utilisateur
risque de croire à tort. Pour *lire* les signatures cryptographiques d'un PDF
déjà signé, c'est l'outil **Signatures d'un PDF** qu'il faut, et il ne rend
jamais le document.

### La sortie reste vectorielle

C'est la décision qui structure tout le reste. Le document d'origine est
rechargé octet pour octet et les tracés y sont **ajoutés au flux de contenu de
la page** comme opérateurs de chemin (`m`, `l`, `c`, puis `S`). Rien n'est
rasterisé, donc :

- le texte du contrat reste du texte, sélectionnable et cherchable ;
- la signature reste nette à toutes les échelles, et tient dans quelques
  centaines d'octets là où une image en prendrait des centaines de milliers ;
- aucune image n'est ajoutée au document, et un test le vérifie sur un vrai
  fichier produit : il décomprime les flux ajoutés, exige que leur vocabulaire
  soit clos (`q Q w J j RG m l c S`) et refuse tout `Do`, tout `BI` et tout
  XObject d'image.

### Une seule arithmétique pour l'écran et pour le fichier

Un trait est lissé **une fois**, dans le cadre propre à la signature, en une
spline de Catmull-Rom convertie en courbes de Bézier cubiques : la courbe passe
par les points retenus, donc un geste tremblé ne devient pas un geste faux. Le
résultat est une liste de commandes de chemin, et l'aperçu SVG comme l'export
PDF appliquent à cette même liste deux transformations affines différentes. Le
lissage commute avec une transformation affine, les points de contrôle d'une
Catmull-Rom étant des combinaisons affines des points d'origine : la courbe
posée dans le fichier est exactement celle qui a été montrée, et non une
seconde approximation.

Une pose est mémorisée dans **les points de la page affichée à l'échelle 1**,
jamais en pixels d'écran : redimensionner la fenêtre, changer de densité
d'écran ou rendre la page plus finement ne déplace rien.

### L'espace de la page n'est pas l'espace de l'écran

Trois pièges, tous réels, tous gérés au même endroit (`viewport()`,
`public/js/lib/sign-pdf.js`) :

- l'axe des ordonnées du PDF monte, celui de l'écran descend ;
- la boîte réellement affichée est la **CropBox intersectée avec la MediaBox**,
  et son origine n'est pas forcément (0, 0) ;
- `/Rotate` fait pivoter la page à l'affichage, sans rien changer aux
  coordonnées du contenu.

Le test de référence n'affirme pas une formule, il vérifie une propriété : les
quatre coins de la boîte tombent sur les quatre coins de la page affichée, pour
les quatre rotations et avec une CropBox décalée. À l'export, la boîte est
relue depuis pdf-lib et comparée à celle qui a servi à l'affichage ; si les deux
lectures ne s'accordent pas, **rien n'est écrit** : une signature de travers
est pire qu'un refus.

### Le set est conservé, le document non

Une signature est un tracé, quelques kilooctets de nombres : le set vit dans le
`localStorage` et il est là à la visite suivante. Il ne s'exporte pas en
fichier : une signature manuscrite est une donnée personnelle, et lui donner un
format d'échange, c'est inviter à la faire circuler.

Le PDF, lui, est lu, affiché et oublié au démontage de l'outil. Les poses ne
survivent pas non plus à la fermeture de l'onglet : une pose sans son document
ne veut rien dire. Le stockage étant le seul endroit où ce qui a été déposé une
fois revient la fois suivante, il est relu et non cru : chaque entrée est
reconstruite champ par champ sur un objet sans prototype.

### L'entrée est réputée hostile

40 Mio au plus, refusés sur la taille avant toute lecture ; en-tête `%PDF-`
cherché dans le premier kibioctet (les fichiers réels sont décalés, les
lecteurs le tolèrent) ; `startxref` ou `%%EOF` exigé dans la queue, faute de
quoi le fichier est tronqué et le dire vaut mieux qu'une exception venue du
fond d'une bibliothèque. Un PDF protégé par mot de passe est annoncé comme tel.
Traits, points, poses et signatures sont tous bornés, et la simplification des
tracés porte une pile explicite plutôt qu'une récursion.

Le worker de pdf.js passe par un point d'entrée du dépôt
(`public/js/workers/pdfjs-worker.js`) qui importe le moteur vendorisé de façon
**statique** : la politique Trusted Types `sak-scripts` n'accepte que nos
propres chemins, et un import dynamique perdrait le premier message posté au
worker, et le document resterait en chargement pour toujours.

### Au doigt

Le pavé de dessin et les pages portent `touch-action: none` et capturent le
pointeur : on dessine sans faire défiler la page. Sous 900 pixels, le set passe
en tiroir bas, appelé par un bouton flottant. Les positions groupées par le
navigateur (`getCoalescedEvents`) sont relues, sans quoi le détail du geste est
perdu sur un écran à haute fréquence.

## Découper, fusionner, réorganiser un PDF

Trois outils, une seule idée : **un document produit est une liste de
références de pages** (tel fichier, telle page, telle rotation ajoutée), et
pdf-lib recopie ces pages telles quelles (`copyPages`). Rien n'est redessiné
ni rasterisé : le texte reste du texte, sélectionnable et cherchable, et une
page sortie porte le flux de contenu de la page entrée. Le plan (quelles pages
vont où) est calculé hors du DOM par `public/js/lib/pdf-pages.js`, testé sous
Node ; les outils n'ont que l'affichage et l'écriture.

- **Découper** : une page par fichier, des paquets de N pages, un fichier par
  plage saisie, ou une extraction (les pages saisies, dans l'ordre saisi, en
  un seul fichier). Plusieurs fichiers partent dans une seule archive ZIP,
  parce qu'un navigateur bloque une rafale de téléchargements. L'archive est
  écrite ici (`public/js/lib/zip.js`), en méthode 0 (« stored ») : un PDF est
  déjà comprimé, DEFLATE n'y gagnerait presque rien, et une archive stockée se
  lit partout sans dépendance. Pas de ZIP64 : les bornes sont vérifiées et
  refusées plutôt que d'écrire une archive fausse.
- **Fusionner** : des fichiers mis bout à bout, chacun en entier ou en partie
  (« 1-3, 5 »). Les pages d'un même fichier sont copiées d'un seul appel, ce
  qui laisse pdf-lib partager les polices et images communes au lieu de les
  dupliquer.
- **Réorganiser** : vignettes rendues par pdf.js à l'approche de l'écran,
  glisser-déposer (d'une ou de plusieurs pages), rotation, duplication,
  suppression, et tout cela au clavier. La rotation demandée **s'ajoute** à
  celle que la page déclare (`/Rotate`), elle ne la remplace pas.

### La saisie des pages est la seule entrée libre

Elle est lue par une grammaire close : numéros, plages `a-b` (à rebours si
`a > b`), bornes ouvertes `-b` et `a-`, séparées par virgule, point-virgule ou
espace. Chaque refus porte un code que l'interface traduit et cite le morceau
fautif. Un numéro de plus de sept chiffres est refusé à la lecture, la saisie
est bornée en longueur, et chaque plan l'est en pages et en fichiers : un
« 1-999999999 » ne doit pas engendrer un milliard de références.

Les fichiers ne quittent pas l'onglet et ne sont conservés nulle part ; un PDF
protégé par mot de passe est annoncé comme tel. Les moteurs, le point d'entrée
du worker de pdf.js et les bornes de taille sont ceux de « Signer un PDF »
(`public/js/pdf-kit.js` rassemble ce que les trois outils partagent).
