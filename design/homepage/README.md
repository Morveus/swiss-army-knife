# Six accueils possibles

Six directions de design pour la page d'accueil de `swissarmy.morve.us`,
à départager avant de refaire l'écran. Ce ne sont pas six habillages du même
écran : chacune répond différemment à « que voit quelqu'un qui arrive, et
qu'est-ce qu'on lui demande de faire dans la seconde qui suit ».

| # | Fichier | Direction | Pour qui |
|---|---|---|---|
| 1 | `1-etabli.html` | L'accueil **est** la recherche : un champ, le curseur dedans, les 27 outils dessous | L'usage quotidien, quelqu'un qui connaît la maison |
| 2 | `2-grille-suisse.html` | Affiche typographique suisse — « 27 outils. 0 requête. » | Le visiteur à convaincre en un écran |
| 3 | `3-le-couteau.html` | L'objet devient l'interface : neuf lames, une par famille | La démonstration, le partage |
| 4 | `4-console.html` | Un terminal qui rend son verdict réseau et complète les noms d'outils | Le public déjà en ligne de commande |
| 5 | `5-tableau-de-bord.html` | Reprendre où on s'était arrêté, état local en évidence | L'usage régulier sur le même appareil |
| 6 | `6-etabli-console.html` | Le croisement de la 1 et de la 4, résolu en **TUI** : monospace partout, grille dense | Le public de la 4 qui veut tout voir d'un coup |

La nº 6 répond à une demande précise : « la console, mais avec la densité de
listing de L'Établi ». Le mix naïf échoue — le monospace tue la densité, et
changer de police en cours de page donne un hybride mou. La synthèse existe
déjà comme objet : le **TUI**. `fzf`, `lazygit`, `ranger` sont monospace *et*
denses. C'est la nº 4 qui gagne la grille de la nº 1 sans rien renier :
filtre au clavier, familles en onglets, barres d'état en haut et en bas,
navigation `↑↓` / `↵` / `Tab` / `⌥1-9`, et le journal de démarrage de la nº 4
compressé en une seule ligne de verdict pour rendre la place au listing.

`index.html` les présente côte à côte, avec pour chacune son intention, son
public, ce qu'elle coûte et l'effort de mise en œuvre.

## Règles que les maquettes s'imposent

- **Aucune ressource externe.** Ni police distante, ni CDN, ni image tierce.
  Une maquette qui vante « aucune donnée envoyée » en allant chercher une
  police ailleurs se dément toute seule. Polices système uniquement, icônes
  tracées dans `icons.js`.
- **Le vrai catalogue.** `tools.js` est recopié de `public/js/registry.js` ;
  `test/homepage-designs.test.js` casse dès que les deux listent divergent.
- **Clair et sombre** suivant le réglage système, sauf la nº 4 qui assume un
  seul monde visuel (un terminal reste un terminal).
- **Le rouge du logo reste le rouge du logo** : il ne suit jamais la teinte
  d'accent choisie dans les réglages.
- **Jamais d'`innerHTML` sur une donnée** — même convention que l'application.

Rien de tout ça n'est servi par l'application : le dossier `design/` est en
dehors de `public/`, et un test le vérifie.

## Regarder les maquettes

```sh
python3 -m http.server -d design/homepage 8081
```

Puis <http://localhost:8081/>. Les aperçus de la page de comparaison sont des
`iframe` : il faut un serveur HTTP, `file://` ne suffit pas.

## Régénérer `tools.js` après un ajout d'outil

Le catalogue vit en deux morceaux : `registry.js` porte l'id, la famille et
l'icône, `js/i18n/fr.js` porte le nom et la description. Les maquettes ne
sont proposées qu'en français — elles servent à départager une direction
visuelle, pas à livrer une interface bilingue.

```sh
node --input-type=module -e "
import { TOOLS, CATEGORIES } from './public/js/registry.js';
import { FR } from './public/js/i18n/fr.js';
const j = JSON.stringify;
const rows = TOOLS.map(t => '  { id: ' + j(t.id) + ', name: ' + j(FR['tool.'+t.id+'.name'])
  + ', category: ' + j(FR['cat.'+t.category]) + ', icon: ' + j(t.icon)
  + ', desc: ' + j(FR['tool.'+t.id+'.desc']) + ' },').join('\n');
console.log('window.SAK_CATEGORIES = ' + j(CATEGORIES.map(c => FR['cat.'+c])) + ';');
console.log('window.SAK_TOOLS = [\n' + rows + '\n];');
" > design/homepage/tools.js
```

(Rajouter l'en-tête de commentaire en tête du fichier.) Une icône nouvelle
demande aussi son tracé dans `icons.js` — le test le signale.
