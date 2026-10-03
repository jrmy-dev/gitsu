> **Archived.** Original MVP specification (May 2026, in French). It no longer describes the current code; see [FEATURES.md](../../FEATURES.md) and [ARCHITECTURE.md](../ARCHITECTURE.md).

# Gitsu MVP — Cahier des charges

## Vision

Gitsu est un client Git desktop ultra-rapide, AI-augmented, conçu pour remplacer GitKraken sans abonnement.

**Stack :** Tauri (Rust) + SolidJS + TypeScript

---

## Piliers

### Pilier 1 — Foundation & Graph
Structure du projet, types Rust, scaffolding SolidJS, layout de base.

### Pilier 2 — Git Engine (Rust)
Implémentation réelle avec `git2` :
- `GitEngine::open_repo` — ouvrir un dépôt
- `GitEngine::walk_commits` — parcourir l'historique (avec limite)
- `GitEngine::list_branches` — branches locales + remote
- `GitEngine::list_tags` — tags
- Cache en mémoire via `RepoCache`

### Pilier 3 — Graph Renderer (Canvas)
Rendu canvas du DAG de commits :
- Colonnes de branches colorées
- Nœuds (cercles) par commit
- Lignes de merge
- Labels de branches et tags
- Virtualisation pour les gros dépôts (> 10 000 commits)

### Pilier 4 — Staging & Diff
- Liste des fichiers staged / unstaged
- Diff viewer inline (hunk-by-hunk)
- Staging partiel (ligne par ligne)
- Commit avec message

### Pilier 5 — AI Features
- Génération de message de commit (Claude API)
- Résumé de PR / branch
- Explication de diff
- Panneau latéral AI

### Pilier 6 — GitHub Integration
- Auth via token (keyring)
- Lister les PRs
- Créer une PR
- Statuts CI/checks

---

## Types principaux (Rust)

```rust
CommitInfo { sha, parents, author, author_email, date, message, message_short }
BranchInfo { name, is_local, is_head, target_sha }
TagInfo { name, sha }
StashInfo { index, message }
RepoInfo { path, name, branch }
```

---

## Commands Tauri exposées

| Commande | Description |
|---|---|
| `cmd_open_repo(path)` | Ouvrir un dépôt Git |
| `cmd_list_commits(repo_path)` | Lister les commits (limit 1000) |
| `cmd_list_branches(repo_path)` | Lister les branches |
| `cmd_list_tags(repo_path)` | Lister les tags |
| `cmd_get_diff(repo_path, sha)` | Obtenir le diff d'un commit |
| `cmd_stage_file(repo_path, path)` | Stager un fichier |
| `cmd_unstage_file(repo_path, path)` | Unstager un fichier |
| `cmd_commit(repo_path, message)` | Créer un commit |
| `cmd_ai_generate_commit_msg(diff)` | Générer un message via AI |

---

## Layout UI

```
┌─────────────────────────────────────────────────────┐
│ Toolbar: repo path + "Open Repo" button             │
├──────────┬──────────────────────────┬───────────────┤
│          │                          │               │
│ Sidebar  │  Graph (Canvas)          │  Staging      │
│          │                          │               │
│ Branches ├──────────────────────────┤  AI Panel     │
│ Tags     │  Diff Viewer             │               │
│ Stashes  │                          │               │
└──────────┴──────────────────────────┴───────────────┘
```

---

## Objectifs de performance

- Ouverture d'un repo : < 200ms
- Rendu initial du graph (1000 commits) : < 50ms
- Scroll fluide : 60fps constant
- Mémoire : < 100MB pour un repo standard

---

## License

MIT
