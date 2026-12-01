/* Git cheat sheet, English. Pure data: no code here, only JSON behind an
   `export default` (see `lib/cheatsheet.js`).

   Entries are grouped by intent — what you are trying to do — because that is
   how a git command gets looked up: "undo", not "reset". Every line states
   what the command destroys and how to come back; ids are shared with the
   French file. */

export default {
  "sheet": "git",
  "lang": "en",
  "groups": [
    {
      "id": "undo",
      "entries": [
        {
          "id": "unstage",
          "cmd": "git restore --staged <file>",
          "what": "Takes a file out of the index without touching its contents.",
          "destroys": "Nothing: the file keeps its changes.",
          "back": "git add <file>"
        },
        {
          "id": "discard-file",
          "cmd": "git restore <file>",
          "what": "Puts a file back the way it is in the last commit.",
          "destroys": "That file's uncommitted changes, for good.",
          "back": "No way back: git never saw that content. Stash first."
        },
        {
          "id": "restore-from-commit",
          "cmd": "git restore --source=<commit> -- <file>",
          "what": "Brings back a file as it was at a given commit.",
          "destroys": "The current working-tree version of that file.",
          "back": "git restore --source=HEAD -- <file>"
        },
        {
          "id": "reset-soft",
          "cmd": "git reset --soft HEAD~1",
          "what": "Undoes the last commit and keeps everything staged.",
          "destroys": "The commit itself, which stays in the reflog for 90 days.",
          "back": "git reset --soft ORIG_HEAD"
        },
        {
          "id": "reset-mixed",
          "cmd": "git reset HEAD~1",
          "what": "Undoes the last commit, clears the index, keeps the changed files.",
          "destroys": "The commit and the contents of the index.",
          "back": "git reset --soft ORIG_HEAD, then git add"
        },
        {
          "id": "reset-hard",
          "cmd": "git reset --hard <commit>",
          "what": "Moves the branch, the index and the working tree to a commit.",
          "destroys": "Any uncommitted work, with no safety net.",
          "back": "git reflog to find the commit; nothing for the working tree."
        },
        {
          "id": "revert",
          "cmd": "git revert <commit>",
          "what": "Creates a commit that undoes an already published one.",
          "destroys": "Nothing: history grows, it is never rewritten.",
          "back": "git revert <the revert commit>"
        },
        {
          "id": "revert-merge",
          "cmd": "git revert -m 1 <merge-commit>",
          "what": "Undoes a merge, keeping the mainline (-m 1).",
          "destroys": "Nothing, but the undone branch will not merge again as is.",
          "back": "git revert the revert commit, then merge again."
        },
        {
          "id": "clean",
          "cmd": "git clean -nd, then git clean -fd",
          "what": "Lists (-n) then deletes untracked files and directories.",
          "destroys": "Files git never saw: nothing holds them.",
          "back": "None. That is what the -n run is for."
        },
        {
          "id": "stash",
          "cmd": "git stash push -u -m \"label\"",
          "what": "Sets changes aside, untracked files included (-u).",
          "destroys": "Nothing: everything goes to the stash stack.",
          "back": "git stash pop, or git stash apply to keep the entry."
        },
        {
          "id": "merge-abort",
          "cmd": "git merge --abort",
          "what": "Gives up a conflicted merge and returns to before it.",
          "destroys": "The conflict resolutions already typed in.",
          "back": "Run the merge again."
        },
        {
          "id": "checkout-detached",
          "cmd": "git switch -",
          "what": "Goes back to the previous branch, detached HEAD included.",
          "destroys": "Nothing.",
          "back": "git switch - again."
        }
      ]
    },
    {
      "id": "rewrite",
      "entries": [
        {
          "id": "amend",
          "cmd": "git commit --amend --no-edit",
          "what": "Adds the index to the last commit without touching its message.",
          "destroys": "The old commit: the sha changes, so every reference to it breaks.",
          "back": "git reset --hard ORIG_HEAD, or the sha read in the reflog."
        },
        {
          "id": "amend-message",
          "cmd": "git commit --amend -m \"new message\"",
          "what": "Rewrites the last commit's message.",
          "destroys": "The old message and the old sha.",
          "back": "git reset --hard ORIG_HEAD"
        },
        {
          "id": "amend-author",
          "cmd": "git commit --amend --reset-author --no-edit",
          "what": "Resets the last commit's author and date to the current configuration.",
          "destroys": "The original author and date.",
          "back": "git reset --hard ORIG_HEAD"
        },
        {
          "id": "rebase-interactive",
          "cmd": "git rebase -i HEAD~5",
          "what": "Replays the last five commits: reorder, squash, reword, drop.",
          "destroys": "Every replayed commit: they are new commits.",
          "back": "git reset --hard ORIG_HEAD, or git rebase --abort while it runs."
        },
        {
          "id": "rebase-onto",
          "cmd": "git rebase --onto <new-base> <old-base> <branch>",
          "what": "Moves a run of commits onto a different base.",
          "destroys": "The original commits, replaced by copies.",
          "back": "git reset --hard ORIG_HEAD"
        },
        {
          "id": "rebase-abort",
          "cmd": "git rebase --abort",
          "what": "Gives up a running rebase and restores the branch as it was.",
          "destroys": "The conflict resolution done during that rebase.",
          "back": "Run the rebase again."
        },
        {
          "id": "rebase-continue",
          "cmd": "git add <file> && git rebase --continue",
          "what": "Resumes a rebase once a conflict is resolved.",
          "destroys": "Nothing.",
          "back": "git rebase --abort as long as the rebase is unfinished."
        },
        {
          "id": "squash",
          "cmd": "git reset --soft HEAD~3 && git commit",
          "what": "Squashes the last three commits into one, no interactive editor.",
          "destroys": "The three commits and their messages.",
          "back": "git reset --hard ORIG_HEAD"
        },
        {
          "id": "fixup",
          "cmd": "git commit --fixup <sha> && git rebase -i --autosquash <sha>~1",
          "what": "Records a fix bound to a commit, then folds it in.",
          "destroys": "The fixed commit and every commit after it, all rewritten.",
          "back": "git reset --hard ORIG_HEAD"
        },
        {
          "id": "cherry-pick",
          "cmd": "git cherry-pick <commit>",
          "what": "Replays a commit from elsewhere onto the current branch.",
          "destroys": "Nothing, but the change now exists twice, under two shas.",
          "back": "git reset --hard ORIG_HEAD, or git cherry-pick --abort while it runs."
        },
        {
          "id": "split-commit",
          "cmd": "git reset HEAD~1 && git add -p",
          "what": "Splits the last commit into several, hunk by hunk.",
          "destroys": "The original commit.",
          "back": "git reset --hard ORIG_HEAD"
        },
        {
          "id": "filter-repo",
          "cmd": "git filter-repo --path <path> --invert-paths",
          "what": "Removes a path from the whole history (the tool that replaced filter-branch).",
          "destroys": "The entire history is rewritten: every sha changes, every clone diverges.",
          "back": "None, short of a backup taken beforehand. A secret removed this way is still compromised: revoke it."
        }
      ]
    },
    {
      "id": "find",
      "entries": [
        {
          "id": "log-graph",
          "cmd": "git log --oneline --graph --decorate --all",
          "what": "The whole history on one screen, branches included.",
          "destroys": "Nothing: read only.",
          "back": "-"
        },
        {
          "id": "log-pickaxe",
          "cmd": "git log -S\"text\" --oneline",
          "what": "Commits where the number of occurrences of a string changes: when the line appeared.",
          "destroys": "Nothing: read only.",
          "back": "-"
        },
        {
          "id": "log-grep",
          "cmd": "git log --grep=\"pattern\" -i --oneline",
          "what": "Commits whose message carries a pattern.",
          "destroys": "Nothing: read only.",
          "back": "-"
        },
        {
          "id": "log-line",
          "cmd": "git log -L :<function>:<file>",
          "what": "The history of a single function, revision by revision.",
          "destroys": "Nothing: read only.",
          "back": "-"
        },
        {
          "id": "log-follow",
          "cmd": "git log --follow -- <file>",
          "what": "A file's history across its renames.",
          "destroys": "Nothing: read only.",
          "back": "-"
        },
        {
          "id": "blame",
          "cmd": "git blame -w -C <file>",
          "what": "Who wrote which line, ignoring whitespace (-w) and moved code (-C).",
          "destroys": "Nothing: read only.",
          "back": "-"
        },
        {
          "id": "reflog",
          "cmd": "git reflog",
          "what": "Every past position of HEAD: the net under a bad reset or rebase.",
          "destroys": "Nothing: read only.",
          "back": "git reset --hard <sha read here> to return."
        },
        {
          "id": "bisect",
          "cmd": "git bisect start && git bisect bad && git bisect good <commit>",
          "what": "Binary search for the commit that introduced a defect.",
          "destroys": "Nothing, but the working tree moves from commit to commit.",
          "back": "git bisect reset"
        },
        {
          "id": "grep",
          "cmd": "git grep -n \"pattern\" <commit>",
          "what": "Searches tracked files at a given revision.",
          "destroys": "Nothing: read only.",
          "back": "-"
        },
        {
          "id": "show-file",
          "cmd": "git show <commit>:<file>",
          "what": "Prints a file as it was at a commit, without moving.",
          "destroys": "Nothing: read only.",
          "back": "-"
        },
        {
          "id": "diff-branch",
          "cmd": "git diff --stat main...HEAD",
          "what": "What the branch adds since it forked (three dots).",
          "destroys": "Nothing: read only.",
          "back": "-"
        },
        {
          "id": "fsck",
          "cmd": "git fsck --lost-found",
          "what": "Finds orphaned commits the reflog no longer names.",
          "destroys": "Nothing: read only.",
          "back": "-"
        }
      ]
    },
    {
      "id": "publish",
      "entries": [
        {
          "id": "switch-create",
          "cmd": "git switch -c <branch>",
          "what": "Creates a branch from the current position and moves onto it.",
          "destroys": "Nothing.",
          "back": "git switch -"
        },
        {
          "id": "push-upstream",
          "cmd": "git push -u origin <branch>",
          "what": "Publishes the branch and binds it to its remote counterpart.",
          "destroys": "Nothing.",
          "back": "git push origin --delete <branch>"
        },
        {
          "id": "push-lease",
          "cmd": "git push --force-with-lease",
          "what": "Publishes a rewritten history, refusing if the remote moved meanwhile.",
          "destroys": "The remote commits your history replaces.",
          "back": "The reflog of whichever machine still has them, or the forge's if it keeps one."
        },
        {
          "id": "push-dry-run",
          "cmd": "git push --dry-run",
          "what": "Says what the push would do, and sends nothing.",
          "destroys": "Nothing: read only.",
          "back": "-"
        },
        {
          "id": "fetch-prune",
          "cmd": "git fetch --all --prune",
          "what": "Fetches everything and forgets deleted remote branches.",
          "destroys": "Nothing local: only tracking references go away.",
          "back": "Another fetch recreates them if they still exist."
        },
        {
          "id": "pull-rebase",
          "cmd": "git pull --rebase",
          "what": "Fetches, then replays your commits on top, with no merge commit.",
          "destroys": "Your local commits are rewritten (new shas).",
          "back": "git rebase --abort during, git reset --hard ORIG_HEAD after."
        },
        {
          "id": "delete-remote",
          "cmd": "git push origin --delete <branch>",
          "what": "Deletes a branch on the remote.",
          "destroys": "The remote reference; the commits survive until garbage collection.",
          "back": "git push origin <sha>:refs/heads/<branch>"
        },
        {
          "id": "delete-local",
          "cmd": "git branch -d <branch>",
          "what": "Deletes a merged local branch (-D to force).",
          "destroys": "The reference; the commits stay in the reflog.",
          "back": "git branch <branch> <sha read in the reflog>"
        },
        {
          "id": "tag",
          "cmd": "git tag -a vX.Y.Z -m \"note\" && git push --tags",
          "what": "Creates an annotated tag and publishes it.",
          "destroys": "Nothing.",
          "back": "git tag -d vX.Y.Z && git push origin :refs/tags/vX.Y.Z"
        },
        {
          "id": "remote",
          "cmd": "git remote -v",
          "what": "The fetch and push addresses actually configured.",
          "destroys": "Nothing: read only.",
          "back": "-"
        },
        {
          "id": "worktree",
          "cmd": "git worktree add ../<directory> -b <branch>",
          "what": "Opens a second working tree on another branch of the same repository.",
          "destroys": "Nothing.",
          "back": "git worktree remove ../<directory>"
        },
        {
          "id": "merge-no-ff",
          "cmd": "git merge --no-ff <branch>",
          "what": "Merges with a merge commit, even where a fast-forward was possible.",
          "destroys": "Nothing.",
          "back": "git reset --hard ORIG_HEAD while unpublished, git revert -m 1 afterwards."
        }
      ]
    }
  ]
};
