/* Aide-mémoire Git, français. Données pures : aucun code ici, seulement du
   JSON derrière un `export default` (voir `lib/cheatsheet.js`).

   Le classement est par intention — ce qu'on veut faire — parce que c'est
   ainsi qu'on cherche une commande git : « annuler », pas « reset ». Chaque
   ligne dit ce que la commande détruit et comment en revenir ; les
   identifiants sont partagés avec la version anglaise. */

export default {
  "sheet": "git",
  "lang": "fr",
  "groups": [
    {
      "id": "undo",
      "entries": [
        {
          "id": "unstage",
          "cmd": "git restore --staged <fichier>",
          "what": "Sort un fichier de l'index sans toucher à son contenu.",
          "destroys": "Rien : le fichier garde ses modifications.",
          "back": "git add <fichier>"
        },
        {
          "id": "discard-file",
          "cmd": "git restore <fichier>",
          "what": "Remet un fichier tel qu'il est au dernier commit.",
          "destroys": "Les modifications non commitées de ce fichier, définitivement.",
          "back": "Aucun retour : git n'a jamais vu ce contenu. Poser un git stash avant."
        },
        {
          "id": "restore-from-commit",
          "cmd": "git restore --source=<commit> -- <fichier>",
          "what": "Rapporte la version d'un fichier telle qu'elle était à un commit.",
          "destroys": "La version actuelle du fichier dans l'arbre de travail.",
          "back": "git restore --source=HEAD -- <fichier>"
        },
        {
          "id": "reset-soft",
          "cmd": "git reset --soft HEAD~1",
          "what": "Défait le dernier commit et garde tout dans l'index.",
          "destroys": "Le commit lui-même, qui reste au reflog pendant 90 jours.",
          "back": "git reset --soft ORIG_HEAD"
        },
        {
          "id": "reset-mixed",
          "cmd": "git reset HEAD~1",
          "what": "Défait le dernier commit, vide l'index, garde les fichiers modifiés.",
          "destroys": "Le commit et le contenu de l'index.",
          "back": "git reset --soft ORIG_HEAD, puis git add"
        },
        {
          "id": "reset-hard",
          "cmd": "git reset --hard <commit>",
          "what": "Ramène la branche, l'index et l'arbre de travail à un commit.",
          "destroys": "Tout travail non commité, sans filet.",
          "back": "git reflog pour retrouver le commit ; rien pour l'arbre de travail."
        },
        {
          "id": "revert",
          "cmd": "git revert <commit>",
          "what": "Crée un commit qui défait un commit déjà publié.",
          "destroys": "Rien : l'historique est augmenté, jamais réécrit.",
          "back": "git revert <le commit de revert>"
        },
        {
          "id": "revert-merge",
          "cmd": "git revert -m 1 <commit-de-fusion>",
          "what": "Défait une fusion en gardant la ligne principale (-m 1).",
          "destroys": "Rien, mais la branche défaite ne se refusionnera pas telle quelle.",
          "back": "git revert du commit de revert, puis refusionner."
        },
        {
          "id": "clean",
          "cmd": "git clean -nd, puis git clean -fd",
          "what": "Liste (-n) puis supprime les fichiers et dossiers non suivis.",
          "destroys": "Des fichiers que git n'a jamais vus : rien ne les retient.",
          "back": "Aucun. C'est pour ça qu'on lance d'abord -n."
        },
        {
          "id": "stash",
          "cmd": "git stash push -u -m \"étiquette\"",
          "what": "Met de côté modifications et fichiers non suivis (-u).",
          "destroys": "Rien : tout part dans la pile de remises.",
          "back": "git stash pop, ou git stash apply pour garder l'entrée."
        },
        {
          "id": "merge-abort",
          "cmd": "git merge --abort",
          "what": "Abandonne une fusion en conflit et revient d'avant.",
          "destroys": "Les résolutions de conflit déjà saisies.",
          "back": "Relancer la fusion."
        },
        {
          "id": "checkout-detached",
          "cmd": "git switch -",
          "what": "Revient à la branche précédente, y compris depuis une tête détachée.",
          "destroys": "Rien.",
          "back": "git switch - à nouveau."
        }
      ]
    },
    {
      "id": "rewrite",
      "entries": [
        {
          "id": "amend",
          "cmd": "git commit --amend --no-edit",
          "what": "Ajoute l'index au dernier commit sans changer son message.",
          "destroys": "L'ancien commit : le sha change, donc la référence aussi.",
          "back": "git reset --hard ORIG_HEAD, ou le sha lu au reflog."
        },
        {
          "id": "amend-message",
          "cmd": "git commit --amend -m \"nouveau message\"",
          "what": "Réécrit le message du dernier commit.",
          "destroys": "L'ancien message et l'ancien sha.",
          "back": "git reset --hard ORIG_HEAD"
        },
        {
          "id": "amend-author",
          "cmd": "git commit --amend --reset-author --no-edit",
          "what": "Repose l'auteur et la date du dernier commit sur la configuration actuelle.",
          "destroys": "L'auteur et la date d'origine.",
          "back": "git reset --hard ORIG_HEAD"
        },
        {
          "id": "rebase-interactive",
          "cmd": "git rebase -i HEAD~5",
          "what": "Reprend les cinq derniers commits : réordonner, fusionner, réécrire, supprimer.",
          "destroys": "Tous les commits repris : ce sont de nouveaux commits.",
          "back": "git reset --hard ORIG_HEAD, ou git rebase --abort en cours de route."
        },
        {
          "id": "rebase-onto",
          "cmd": "git rebase --onto <nouvelle-base> <ancienne-base> <branche>",
          "what": "Rebranche une série de commits sur une autre base.",
          "destroys": "Les commits d'origine, remplacés par des copies.",
          "back": "git reset --hard ORIG_HEAD"
        },
        {
          "id": "rebase-abort",
          "cmd": "git rebase --abort",
          "what": "Abandonne un rebase en cours et remet la branche d'avant.",
          "destroys": "Le travail de résolution déjà fait pendant ce rebase.",
          "back": "Relancer le rebase."
        },
        {
          "id": "rebase-continue",
          "cmd": "git add <fichier> && git rebase --continue",
          "what": "Reprend un rebase après avoir résolu un conflit.",
          "destroys": "Rien.",
          "back": "git rebase --abort tant que le rebase n'est pas fini."
        },
        {
          "id": "squash",
          "cmd": "git reset --soft HEAD~3 && git commit",
          "what": "Écrase les trois derniers commits en un seul, sans éditeur interactif.",
          "destroys": "Les trois commits et leurs messages.",
          "back": "git reset --hard ORIG_HEAD"
        },
        {
          "id": "fixup",
          "cmd": "git commit --fixup <sha> && git rebase -i --autosquash <sha>~1",
          "what": "Prépare une correction rattachée à un commit, puis la fond dedans.",
          "destroys": "Le commit corrigé et tous ceux qui le suivent, réécrits.",
          "back": "git reset --hard ORIG_HEAD"
        },
        {
          "id": "cherry-pick",
          "cmd": "git cherry-pick <commit>",
          "what": "Rejoue un commit d'ailleurs sur la branche courante.",
          "destroys": "Rien, mais le commit existe désormais en double, sous deux sha.",
          "back": "git reset --hard ORIG_HEAD, ou git cherry-pick --abort en cours."
        },
        {
          "id": "split-commit",
          "cmd": "git reset HEAD~1 && git add -p",
          "what": "Découpe le dernier commit en plusieurs, morceau par morceau.",
          "destroys": "Le commit d'origine.",
          "back": "git reset --hard ORIG_HEAD"
        },
        {
          "id": "filter-repo",
          "cmd": "git filter-repo --path <chemin> --invert-paths",
          "what": "Retire un chemin de tout l'historique (l'outil recommandé depuis filter-branch).",
          "destroys": "Tout l'historique est réécrit : chaque sha change, tous les clones divergent.",
          "back": "Aucun, hors sauvegarde du dépôt prise avant. Un secret ainsi retiré reste compromis : il se révoque."
        }
      ]
    },
    {
      "id": "find",
      "entries": [
        {
          "id": "log-graph",
          "cmd": "git log --oneline --graph --decorate --all",
          "what": "L'historique complet en une page, branches comprises.",
          "destroys": "Rien : lecture seule.",
          "back": "-"
        },
        {
          "id": "log-pickaxe",
          "cmd": "git log -S\"texte\" --oneline",
          "what": "Les commits où le nombre d'occurrences d'un texte change : quand la ligne est apparue.",
          "destroys": "Rien : lecture seule.",
          "back": "-"
        },
        {
          "id": "log-grep",
          "cmd": "git log --grep=\"motif\" -i --oneline",
          "what": "Les commits dont le message porte un motif.",
          "destroys": "Rien : lecture seule.",
          "back": "-"
        },
        {
          "id": "log-line",
          "cmd": "git log -L :<fonction>:<fichier>",
          "what": "L'histoire d'une seule fonction, révision par révision.",
          "destroys": "Rien : lecture seule.",
          "back": "-"
        },
        {
          "id": "log-follow",
          "cmd": "git log --follow -- <fichier>",
          "what": "L'histoire d'un fichier à travers ses renommages.",
          "destroys": "Rien : lecture seule.",
          "back": "-"
        },
        {
          "id": "blame",
          "cmd": "git blame -w -C <fichier>",
          "what": "Qui a écrit quelle ligne, en ignorant l'espacement (-w) et les déplacements (-C).",
          "destroys": "Rien : lecture seule.",
          "back": "-"
        },
        {
          "id": "reflog",
          "cmd": "git reflog",
          "what": "Toutes les positions passées de HEAD : le filet après un reset ou un rebase malheureux.",
          "destroys": "Rien : lecture seule.",
          "back": "git reset --hard <sha lu ici> pour revenir."
        },
        {
          "id": "bisect",
          "cmd": "git bisect start && git bisect bad && git bisect good <commit>",
          "what": "Recherche dichotomique du commit qui a introduit un défaut.",
          "destroys": "Rien, mais l'arbre de travail se déplace de commit en commit.",
          "back": "git bisect reset"
        },
        {
          "id": "grep",
          "cmd": "git grep -n \"motif\" <commit>",
          "what": "Cherche dans les fichiers suivis, à une révision donnée.",
          "destroys": "Rien : lecture seule.",
          "back": "-"
        },
        {
          "id": "show-file",
          "cmd": "git show <commit>:<fichier>",
          "what": "Affiche un fichier tel qu'il était à un commit, sans se déplacer.",
          "destroys": "Rien : lecture seule.",
          "back": "-"
        },
        {
          "id": "diff-branch",
          "cmd": "git diff --stat main...HEAD",
          "what": "Ce que la branche ajoute depuis son point de départ (trois points).",
          "destroys": "Rien : lecture seule.",
          "back": "-"
        },
        {
          "id": "fsck",
          "cmd": "git fsck --lost-found",
          "what": "Retrouve les commits orphelins que le reflog ne nomme plus.",
          "destroys": "Rien : lecture seule.",
          "back": "-"
        }
      ]
    },
    {
      "id": "publish",
      "entries": [
        {
          "id": "switch-create",
          "cmd": "git switch -c <branche>",
          "what": "Crée une branche depuis la position actuelle et s'y place.",
          "destroys": "Rien.",
          "back": "git switch -"
        },
        {
          "id": "push-upstream",
          "cmd": "git push -u origin <branche>",
          "what": "Publie la branche et l'attache à sa branche distante.",
          "destroys": "Rien.",
          "back": "git push origin --delete <branche>"
        },
        {
          "id": "push-lease",
          "cmd": "git push --force-with-lease",
          "what": "Publie un historique réécrit, en refusant si le distant a bougé depuis.",
          "destroys": "Les commits distants remplacés par les tiens.",
          "back": "Le reflog du poste qui les avait, ou celui de la forge si elle en tient un."
        },
        {
          "id": "push-dry-run",
          "cmd": "git push --dry-run",
          "what": "Dit ce que le push ferait, sans rien envoyer.",
          "destroys": "Rien : lecture seule.",
          "back": "-"
        },
        {
          "id": "fetch-prune",
          "cmd": "git fetch --all --prune",
          "what": "Rapatrie tout et oublie les branches distantes supprimées.",
          "destroys": "Rien de local : seules les références de suivi disparaissent.",
          "back": "Un nouveau fetch les recrée si elles existent encore."
        },
        {
          "id": "pull-rebase",
          "cmd": "git pull --rebase",
          "what": "Rapatrie puis rejoue tes commits par-dessus, sans commit de fusion.",
          "destroys": "Tes commits locaux sont réécrits (nouveaux sha).",
          "back": "git rebase --abort pendant, git reset --hard ORIG_HEAD après."
        },
        {
          "id": "delete-remote",
          "cmd": "git push origin --delete <branche>",
          "what": "Supprime une branche sur le dépôt distant.",
          "destroys": "La référence distante ; les commits survivent tant qu'un ramasse-miettes ne passe pas.",
          "back": "git push origin <sha>:refs/heads/<branche>"
        },
        {
          "id": "delete-local",
          "cmd": "git branch -d <branche>",
          "what": "Supprime une branche locale déjà fusionnée (-D pour forcer).",
          "destroys": "La référence ; les commits restent au reflog.",
          "back": "git branch <branche> <sha lu au reflog>"
        },
        {
          "id": "tag",
          "cmd": "git tag -a vX.Y.Z -m \"note\" && git push --tags",
          "what": "Pose un tag annoté et le publie.",
          "destroys": "Rien.",
          "back": "git tag -d vX.Y.Z && git push origin :refs/tags/vX.Y.Z"
        },
        {
          "id": "remote",
          "cmd": "git remote -v",
          "what": "Les adresses de lecture et d'écriture réellement configurées.",
          "destroys": "Rien : lecture seule.",
          "back": "-"
        },
        {
          "id": "worktree",
          "cmd": "git worktree add ../<dossier> -b <branche>",
          "what": "Ouvre un second arbre de travail sur une autre branche, même dépôt.",
          "destroys": "Rien.",
          "back": "git worktree remove ../<dossier>"
        },
        {
          "id": "merge-no-ff",
          "cmd": "git merge --no-ff <branche>",
          "what": "Fusionne en gardant un commit de fusion, même si l'avance rapide était possible.",
          "destroys": "Rien.",
          "back": "git reset --hard ORIG_HEAD tant que ce n'est pas publié, git revert -m 1 après."
        }
      ]
    }
  ]
};
