# dsh-session-sync

> Miroitez votre magasin de sessions dans un dépôt git que vous contrôlez — synchronisez entre appareils, conservez les deux versions en cas de conflit et ne perdez jamais un tour.

[简体中文](README.md) · [English](README-en.md) · [繁體中文](README-zh-TW.md) · [日本語](README-ja.md) · [한국어](README-ko.md) · [हिन्दी](README-hi.md) · [Español](README-es.md) · [Português](README-pt.md) · [Français](README-fr.md) · [Deutsch](README-de.md) · [Русский](README-ru.md)

```sh
dsh plugin --profile web add dsh-session-sync
```

> Plugin communautaire, non affilié à DeepSeek. Dépôt principal : `PerryLink/dsh-session-sync` (avec miroir Gitee).

![Capture réelle DSH Web UI de dsh-session-sync : page Plugins → Installed affichant Session Sync et 1 total · 1 running](docs/assets/dsh-session-sync-plugins-card-2026-12-13.png)

*Capture réelle DSH Web UI (2026-12-13, DSH `dsh-v0.3.0-rc.1`) : page Plugins → Installed et état du composant actif.*

### Première commande à essayer

> Saisissez `/sync status` pour inspecter la branche miroir, l'état distant et les changements non validés, ou appelez l'outil `sync_status` pour un résumé structuré.

## Présentation

`dsh-session-sync` est un plugin de synchronisation de sessions multi-appareils côté hôte pour DeepSeek Harness. Il copie `$DSH_HOME/sessions` en octets opaques dans une copie de travail git dédiée vers votre propre dépôt git privé, sans service cloud tiers. En cas de divergence, une fusion à trois voies en ajout seul conserve les deux côtés (la version distante devient un fichier fork), avec chiffrement `age` optionnel et projection de chemins `cwdMap`.

## Démarrage rapide

1. Installez le plugin sur le profil cible :

```sh
dsh plugin --profile web add dsh-session-sync
```

2. Pointez vers votre dépôt git privé dans le patch du profil :

```yaml
- insert:
    - id: session-sync
      name: dsh-session-sync
      config:
        remote: git@github.com:you/your-dsh-sessions.git
```

3. Redémarrez le profil, vérifiez l'état avec `/sync status`, puis exécutez `/sync pull` ou `/sync push`.

> **Authentification préalable** : les sous-processus git s'exécutent en mode non interactif (`GIT_TERMINAL_PROMPT=0`). Vérifiez votre clé SSH sans interaction ou Git Credential Manager et renseignez `remote` avant tout `pull`/`push`.

## Fonctionnalités clés

- **Miroir d'octets opaques** : transporte les octets physiques sans analyser JSONL/zstd, sans coût de modèle supplémentaire et compatible avec l'évolution future du format hôte.
- **Fusion 3 voies en ajout seul (Keep-Both + Fork)** : conserve le chemin local et enregistre la version distante sous `<basename>.remote-fork-<UTC>-<device8>`, sans jamais écraser silencieusement ni exécuter `force-push`.
- **Chiffrement distant `age` optionnel** : avec `backend: encrypted`, chiffre les fichiers en `encrypted/**/*.age` avant commit ; avertit explicitement et bascule sur git en clair si `age` ou les clés manquent.
- **Projection `cwdMap` multiplateforme et automatisation** : projette les préfixes de chemins Windows ↔ Linux à la restauration et propose pull au démarrage, push en fin de tour (`ctx.sessions.flush`) et pull périodique.

## Fonctionnement

![Flux dsh-session-sync : l'appareil A pousse le miroir via une porte de confirmation vers votre dépôt git privé, l'appareil B tire et fusionne en conservant les forks](docs/assets/dsh-session-sync-flow-v5-light.svg)

Chaque opération d'écriture (`pull` / `push` / `prune --apply`) passe par une porte de confirmation (`userQuestions` ou `approval`, fail-closed sans répondant). La copie de travail git dédiée est isolée et chaque sous-processus git tourne avec `GIT_TERMINAL_PROMPT=0` et délai maximal.

## Commandes, outils et interface

| Entrée | Lecture seule | Confirmation | Rôle |
|---|---|---|---|
| `/sync` (`status` / `diff` / `log`) | Oui | Non | Affiche branche, distant masqué, avance/retard, changements, forks et historique |
| `/sync` (`pull` / `push` / `prune`) | Non | Oui | Tire et fusionne (keep-both), valide et pousse, prévisualise ou nettoie les anciens forks |
| `sync_status` | Oui | Non | Outil de lecture de l'état du miroir appelable par le modèle |
| `sync_pull` / `sync_push` / `sync_prune` | Non | Oui | Outils de pull, push et nettoyage des forks dans un tour |

## Configuration

Voici les 8 clés principales ; la liste complète des 27 clés et options de chiffrement/projection figure dans [docs/configuration.md](docs/configuration.md).

| Clé | Défaut | Description |
|---|---|---|
| `remote` | `''` | Adresse du dépôt git privé (requis avant `pull`/`push`) |
| `backend` | `'git'` | Backend : `git` (miroir en clair) ou `encrypted` (chiffrement `age`) |
| `branch` | `'main'` | Nom de la branche distante |
| `autoPushOnTurnEnd` | `false` | Pousse automatiquement après chaque tour terminé |
| `pullIntervalMinutes` | `0` | Pull périodique toutes les N minutes (`0` désactivé, max `10080`) |
| `cwdMap` | `[]` | Table de projection de préfixes cwd `[{from, to}]` |
| `forkRetentionDays` | `0` | Rétention en jours des anciens forks validés (`0` illimité) |
| `confirmVia` | `'auto'` | Canal de confirmation : `auto` / `userQuestions` / `approval` |

## Limites de sécurité, permissions et restrictions connues

- **Permissions déclarées** : `filesystem:read`, `filesystem:write`, `session-log:read`, `network:git-remote`, `subprocess:git`, `credentials:none`.
- **Identifiants et masquage** : aucune clé git ou `age` n'est stockée par le plugin ; les identifiants dans les URLs et champs sensibles sont masqués et les liens symboliques ou chemins hors racine sont rejetés.
- **Limites du chiffrement** : `backend: encrypted` protège le contenu des sessions, mais les métadonnées git (dates, structure des chemins, empreintes `encrypted/.enc-manifest.json`) restent visibles côté distant — utilisez toujours un dépôt privé.
- **Porte de confirmation** : `/sync` s'exécute entre les tours ; sans tour ouvert, utilisez `confirmVia: userQuestions` ou appelez `sync_*` dans un tour.

## Compatibilité

DSH `>=0.4.0-rc.1 <0.5.0-0` (aligné sur le mode PTC par défaut `0.4.1-alpha.1` : `sync_status` marqué `isConcurrencySafe`) · Node `^24.22.3 || >=26.13.1` · Protocole `harness-profile` · Licence `Apache-2.0` · Dernière vérification `dsh-v0.4.1-alpha.1` (2026-12-29)

## Extensions et usages avancés

- **Collaboration multi-OS** : mappez les préfixes de dossiers entre Windows et Linux avec `cwdMap` pour projeter localement au pull et restaurer les octets d'origine au push.
- **Nettoyage périodique des forks** : configurez `forkRetentionDays: 30` ou lancez `/sync prune --older-than 30 --apply` ; l'historique reste conservé dans git.

## FAQ

**Q : Des modifications simultanées sur deux appareils peuvent-elles écraser une session ?**
Non. La fusion 3 voies en ajout seul garde le chemin local et place la version distante dans `.remote-fork-*`, sans jamais faire de `force-push`, `reset` ni `rebase`.

**Q : Si `age` manque avec `backend: encrypted`, l'envoi passe-t-il en clair silencieusement ?**
Le plugin émet un avertissement explicite et bascule sur git en clair sans prétendre chiffrer ; vérifiez `/sync status` avant de pousser.

## Écosystème et interopérabilité

`dsh-session-sync` appartient à la famille PerryLink DSH et complète les plugins de mémoire, sauvegarde et workflow. Catalogue complet dans [docs/family.md](docs/family.md).

## Développement et licence

```sh
pnpm install
pnpm run check
```

Distribué sous licence [Apache-2.0](LICENSE).
