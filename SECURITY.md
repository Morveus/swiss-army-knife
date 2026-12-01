# Sécurité

Swiss Army Knife est une application **entièrement cliente** : tous les calculs
se font dans le navigateur, il n'y a ni base de données, ni API, ni compte, ni
session. Le serveur ne fait qu'une chose, servir des fichiers statiques, et il
n'accepte aucune donnée : pas de formulaire, pas d'envoi, pas de méthode
d'écriture.

Ce document décrit ce que le dépôt garantit, et ce que doit garantir
l'orchestrateur qui exécute l'image. Les deux moitiés comptent : une image
irréprochable déployée avec des privilèges est une image privilégiée.

## Signaler une faille

Signaler une faille de façon privée, par l'onglet **Security** du dépôt
(« Report a vulnerability »), plutôt que par une issue publique. Si la faille
est exploitable en l'état, la décrire sans joindre de preuve d'exploitation
fonctionnelle.

## Modèle de menace

Ce qui est réellement en jeu, par ordre de gravité :

1. **Un rebond vers l'orchestrateur.** C'est le seul risque grave. Une
   application publique est une tête de pont : ce qui compte n'est pas qu'on
   entre dans le conteneur, c'est ce qu'on peut faire une fois dedans. La
   réponse est le contrat plus bas — aucun privilège, aucun jeton, aucune
   sortie réseau.
2. **Une injection dans la page** (XSS). Elle ne donnerait accès à aucune
   donnée serveur, mais permettrait de falsifier un résultat affiché — un
   condensat, un mot de passe engendré — ce qui trompe l'utilisateur.
3. **Une substitution du code servi** (chaîne d'approvisionnement) : image de
   base ou dépendance vendorisée remplacée.
4. **Un déni de service** sur le service statique.

Hors périmètre : ce que l'utilisateur saisit ne quitte jamais son navigateur,
il n'y a donc pas de fuite de données côté serveur à envisager.

## Ce que le dépôt garantit

### L'image ne réclame aucun privilège

C'est le point qui débloque tout le reste. L'image officielle nginx démarre son
maître en `root` : pour écouter sur le port 80, changer d'utilisateur, et
s'approprier ses fichiers. Un déploiement doit alors lui réaccorder `CHOWN`,
`SETUID`, `SETGID` et `DAC_OVERRIDE` — c'est-à-dire l'essentiel de ce qu'il
faut pour sortir d'un conteneur.

Le `Dockerfile` supprime ce besoin :

- le port d'écoute est **8080**, non privilégié ;
- le processus est **déjà `nginx` (uid 101)** au démarrage : plus rien à
  abandonner, donc plus besoin de `SETUID`/`SETGID` ;
- le fichier `pid` et tous les répertoires temporaires vivent sous `/tmp`,
  ce qui rend la **racine montable en lecture seule** ;
- les fichiers servis appartiennent à `root` et ne sont **pas inscriptibles**
  par `nginx` : un worker compromis ne réécrit pas le site qu'il sert ;
- **plus aucun binaire `setuid`/`setgid`** ne subsiste dans l'image ;
- l'`ENTRYPOINT` officiel, qui n'existe que pour les tâches de `root`, est
  supprimé.

Vérification, telle quelle :

```sh
docker build -t swiss-army-knife .
docker run --rm -d --name sak \
  --read-only --cap-drop ALL --security-opt no-new-privileges \
  --tmpfs /tmp:rw,noexec,nosuid,size=16m -p 8080:8080 swiss-army-knife
curl -sI http://127.0.0.1:8080/ | head -1     # 200
docker exec sak id                            # uid=101(nginx)
```

### La chaîne d'approvisionnement est figée

Les images de base sont épinglées **par empreinte** (`@sha256:…`) et non par
tag : un tag est mutable, une empreinte non. Les dépendances vendorisées
(ffmpeg.wasm) sont installées en versions exactes et **sans exécuter leurs
scripts d'installation**, pour qu'un paquet compromis ne puisse pas exécuter de
code dans le constructeur.

Pour faire avancer une image de base, relever la nouvelle empreinte avec
`docker buildx imagetools inspect <image>:<tag>` et la reporter dans le
`Dockerfile`.

### Le navigateur est verrouillé par la CSP

La politique part de `default-src 'none'` : tout est fermé, chaque type de
ressource est rouvert explicitement, et rien ne peut donc être oublié par
omission. Aucune origine tierce n'est autorisée — l'application ne contacte
personne, pas même une police ou un CDN.

Deux points méritent d'être nommés :

- `'wasm-unsafe-eval'` est ce que réclame ffmpeg.wasm (découpe vidéo). En
  revanche **`blob:` ne figure pas dans `script-src`** : les workers ffmpeg
  sont chargés depuis de vraies URL de notre origine, jamais depuis un blob.
- `require-trusted-types-for 'script'` ferme le dernier puits HTML de
  l'application. Le seul balisage inséré est celui des icônes, qui vient d'une
  table figée et passe par la politique `sak-icons` (`public/js/icons.js`).
  Toute insertion de HTML ajoutée ailleurs un jour — avec, elle, une donnée
  utilisateur — lèvera une exception au lieu de s'exécuter.
- La même directive ferme aussi les puits d'**URL de script** (`new Worker`,
  `serviceWorker.register`), y compris à l'intérieur d'un worker, qui a ses
  propres politiques. `public/js/trusted.js` en déclare deux : `sak-scripts`,
  appelée explicitement par nos propres points d'entrée (table figée), et
  `default`, seul recours pour les workers que ffmpeg.wasm construit lui-même.
  `default` n'accepte qu'une URL de notre origine, tirée de cette même table
  ou d'un `.js` de `/vendor/`, et ne définit ni `createHTML` ni `createScript` :
  le puits HTML reste verrouillé. Une URL de script bâtie sur une entrée
  utilisateur ne peut donc atteindre aucun de ces puits.

S'y ajoutent `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`,
une `Permissions-Policy` qui refuse toutes les fonctionnalités du navigateur
sauf une, `camera=(self)`,
le trio `COOP`/`COEP`/`CORP`, `Origin-Agent-Cluster` et `HSTS`.

> La caméra est la seule capacité rouverte, et seulement à cette origine :
> l'outil de capture photo en a besoin. `self` n'accorde rien à un tiers —
> il n'y a aucune iframe (`frame-src 'none'`) — et le navigateur demande
> de toute façon l'autorisation à l'utilisateur. Le micro reste fermé :
> l'outil demande explicitement `audio: false`, et aucune image ne quitte
> l'onglet.

> `HSTS` est envoyé **sans `preload`** : inscrire un domaine sur la liste figée
> des navigateurs engage tous ses sous-domaines, et ce n'est pas à cette
> application de le décider pour le reste du domaine. C'est une décision
> d'exploitant, à prendre ailleurs.

### Le serveur n'accepte presque rien

Seuls `GET` et `HEAD` passent — tout le reste répond `405`. Le corps de requête
est plafonné à 1 ko, les délais de lecture sont courts (une lecture lente
n'immobilise pas un worker), les fichiers cachés (`/.git`, `/.env`) répondent
`404`, l'indexation de répertoire est coupée et la version de nginx n'est pas
annoncée. Un plafond de débit et de connexions simultanées par adresse borne
l'abus sans gêner un visiteur.

L'adresse du visiteur est reprise de `X-Forwarded-For`, mais **uniquement**
lorsque la connexion vient d'une plage privée : le conteneur ne reçoit jamais
de connexion directe, et un en-tête forgé venu d'ailleurs n'est jamais cru.

## Ce que l'orchestrateur doit garantir

Les manifestes de déploiement ne vivent pas dans ce dépôt, mais le contrat, si.
Parce que l'image ne réclame aucun privilège, ce contrat peut être appliqué
**dans son entier** — rien de ce qui suit n'est un compromis.

```yaml
spec:
  # Sans cela, le conteneur reçoit un jeton de compte de service qui parle à
  # l'API de l'orchestrateur. C'est la porte d'entrée la plus courte vers le
  # cluster, et cette application n'a rien à y demander.
  automountServiceAccountToken: false
  securityContext:
    runAsNonRoot: true
    runAsUser: 101          # nginx
    runAsGroup: 101
    seccompProfile: { type: RuntimeDefault }
  containers:
    - name: swiss-army-knife
      securityContext:
        allowPrivilegeEscalation: false
        readOnlyRootFilesystem: true
        capabilities:
          drop: ["ALL"]     # aucune n'est réajoutée : l'image n'en veut pas
      volumeMounts:
        - { name: tmp, mountPath: /tmp }
  volumes:
    - name: tmp
      emptyDir: { medium: Memory, sizeLimit: 16Mi }
```

À quoi s'ajoutent, hors du conteneur :

- **Une politique réseau qui refuse toute sortie.** L'application ne contacte
  rien : ni l'API de l'orchestrateur, ni le DNS, ni Internet. Une sortie
  fermée transforme une exécution de code à distance en cul-de-sac. En entrée,
  seule la passerelle publique doit être admise, sur le seul port 8080.
- **Un compte de service dédié et vide**, plutôt que le compte `default` du
  namespace, pour que rien ne lui soit accordé par héritage.
- **Une image désignée par tag immuable**, poussée à chaque version, avec des
  limites de CPU et de mémoire — un déni de service ne doit pas déborder sur
  les voisins.

Les sondes de vivacité de l'orchestrateur interrogent `/healthz`, qui ne révèle
rien et n'est pas journalisé.

## Vérifier que rien n'a régressé

`test/hardening.test.js` fige tout ce qui précède : la CSP directive par
directive, les en-têtes, l'épinglage par empreinte, l'absence de `USER root`,
le filtrage des méthodes, et l'absence de puits HTML non protégé dans le code
client. Il tourne avec le reste de la suite :

```sh
node --test test/*.test.js
```

Un test qui échoue ici signale une protection perdue, pas un test à corriger.
