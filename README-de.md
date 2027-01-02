# dsh-session-sync

> Spiegele deinen Session-Speicher in ein eigenes Git-Repository – geräteübergreifende Synchronisation mit Keep-Both bei Konflikten, ohne jemals einen Turn zu verlieren.

[简体中文](README.md) · [English](README-en.md) · [繁體中文](README-zh-TW.md) · [日本語](README-ja.md) · [한국어](README-ko.md) · [हिन्दी](README-hi.md) · [Español](README-es.md) · [Português](README-pt.md) · [Français](README-fr.md) · [Deutsch](README-de.md) · [Русский](README-ru.md)

```sh
dsh plugin --profile web add dsh-session-sync
```

> Community-Plugin, nicht mit DeepSeek verbunden. Kanonisches Repository: `PerryLink/dsh-session-sync` (mit Gitee-Mirror).

![Echter DSH-Web-UI-Screenshot von dsh-session-sync: Seite Plugins → Installed mit Session Sync und 1 total · 1 running](docs/assets/dsh-session-sync-plugins-card-2026-12-13.png)

*Echte DSH-Web-UI-Aufnahme (2026-12-13, DSH `dsh-v0.3.0-rc.1`): Plugins → Installed Detailseite und laufender Komponentenstatus.*

### Erster Test nach der Installation

> Gib `/sync status` ein, um Mirror-Branch, Remote-Status und ausstehende Änderungen zu prüfen, oder rufe das Tool `sync_status` auf.

## Überblick

`dsh-session-sync` ist ein reines Host-Plugin für DeepSeek Harness zur geräteübergreifenden Session-Synchronisation. Es spiegelt `$DSH_HOME/sessions` als opake Bytes in einen dedizierten Git-Worktree und synchronisiert mit deinem eigenen privaten Git-Remote ganz ohne Drittanbieter-Cloud. Konflikte werden per Append-Only-Dreiwege-Merge mit Keep-Both + Fork gelöst, ergänzt um optionale `age`-Verschlüsselung und plattformübergreifende `cwdMap`-Pfadprojektion.

## Schnellstart

1. Plugin im Zielprofil installieren:

```sh
dsh plugin --profile web add dsh-session-sync
```

2. Eigenes privates Git-Remote im Profil-Patch hinterlegen:

```yaml
- insert:
    - id: session-sync
      name: dsh-session-sync
      config:
        remote: git@github.com:you/your-dsh-sessions.git
```

3. Profil neu starten, Zustand per `/sync status` prüfen und bei Bedarf `/sync pull` oder `/sync push` ausführen.

> **Vorab-Authentifizierung**: Git-Subprozesse laufen nicht-interaktiv mit `GIT_TERMINAL_PROMPT=0`. Stelle vor `pull`/`push` sicher, dass SSH-Schlüssel oder Git Credential Manager ohne Rückfrage funktionieren und `remote` gesetzt ist.

## Kernfunktionen

- **Opake Byte-Spiegelung**: Kopiert physische Session-Bytes ohne JSONL/zstd-Parsing, zukunftssicher bei Formatänderungen und ohne zusätzliche Modellkosten.
- **Append-Only-Dreiwege-Merge (Keep-Both + Fork)**: Behält bei Divergenz die lokale Datei am Originalpfad und speichert die Remote-Version als `<basename>.remote-fork-<UTC>-<device8>`, niemals stilles Überschreiben oder `force-push`.
- **Optionale `age`-Remote-Verschlüsselung**: Mit `backend: encrypted` werden Dateien vor dem Commit als `encrypted/**/*.age` verschlüsselt; fehlen `age` oder Schlüssel, warnt das Plugin ausdrücklich und fällt auf Klartext-Git zurück.
- **Plattformübergreifendes `cwdMap` & Automatik**: Projiziert Windows- ↔ Linux-Pfadpräfixe beim Wiederherstellen und unterstützt Start-Pull, automatischen Push am Turn-Ende (`ctx.sessions.flush`) sowie periodisches Pullen.

## Funktionsweise

![Workflow von dsh-session-sync: Gerät A pusht über ein Bestätigungs-Gate ins eigene Git-Remote, Gerät B pullt mit Dreiwege-Merge und Fork-Aufbewahrung](docs/assets/dsh-session-sync-flow-v5-light.svg)

Jede schreibende Synchronisation (`pull` / `push` / `prune --apply`) durchläuft ein Bestätigungs-Gate (`userQuestions` oder `approval`, fail-closed ohne Antwortgeber). Der eigene Git-Worktree bleibt isoliert und Subprozesse laufen mit `GIT_TERMINAL_PROMPT=0` und Timeout-Grenzen.

## Befehle, Werkzeuge & Oberfläche

| Einstieg | Nur-Lesen | Bestätigung | Beschreibung |
|---|---|---|---|
| `/sync` (`status` / `diff` / `log`) | Ja | Nein | Zeigt Branch, maskiertes Remote, Ahead/Behind, Änderungen, Forks und Log |
| `/sync` (`pull` / `push` / `prune`) | Nein | Ja | Pull mit Keep-Both-Merge, Mirror-Commit/Push sowie Vorschau/Bereinigung alter Forks |
| `sync_status` | Ja | Nein | Vom Modell aufrufbares Tool für den Mirror-Status |
| `sync_pull` / `sync_push` / `sync_prune` | Nein | Ja | Im Turn aufrufbare Tools für Pull, Push und Fork-Bereinigung |

## Konfiguration

Die 8 wichtigsten Konfigurationsschlüssel im Überblick; alle 27 Schlüssel sowie Verschlüsselungs- und Projektionsdetails stehen in [docs/configuration.md](docs/configuration.md).

| Schlüssel | Standard | Beschreibung |
|---|---|---|
| `remote` | `''` | Private Git-Remote-Adresse (erforderlich vor `pull`/`push`) |
| `backend` | `'git'` | Sync-Backend: `git` (Klartext-Mirror) oder `encrypted` (`age`) |
| `branch` | `'main'` | Name des Remote-Branches |
| `autoPushOnTurnEnd` | `false` | Nach jedem abgeschlossenen Turn automatisch pushen |
| `pullIntervalMinutes` | `0` | Periodisches Pullen alle N Minuten (`0` aus, max. `10080`) |
| `cwdMap` | `[]` | Plattformübergreifende cwd-Präfix-Projektion `[{from, to}]` |
| `forkRetentionDays` | `0` | Aufbewahrungstage für committete alte Forks (`0` dauerhaft) |
| `confirmVia` | `'auto'` | Bestätigungskanal: `auto` / `userQuestions` / `approval` |

## Sicherheitsgrenzen, Berechtigungen & bekannte Einschränkungen

- **Deklarierte Berechtigungen**: `filesystem:read`, `filesystem:write`, `session-log:read`, `network:git-remote`, `subprocess:git`, `credentials:none`.
- **Zugangsdaten & Maskierung**: Keine Speicherung von Git- oder `age`-Schlüsseln; Zugangsdaten in Remote-URLs und Schlüsselfelder werden maskiert, Symlinks und Pfade außerhalb des Wurzelverzeichnisses abgelehnt.
- **Verschlüsselungsgrenzen**: `backend: encrypted` schützt Session-Inhalte, jedoch bleiben Git-Metadaten (Zeitstempel, Pfadstruktur, Hashes in `encrypted/.enc-manifest.json`) sichtbar – nutze stets ein privates Repository.
- **Bestätigungs-Gate**: `/sync` läuft zwischen Turns; ohne offenen Turn nutze `confirmVia: userQuestions` oder rufe `sync_*` innerhalb eines Turns auf.

## Kompatibilität

DSH `>=0.4.0-rc.1 <0.5.0-0` (abgestimmt auf `0.4.1-alpha.1` PTC-Standardmodus: schreibgeschütztes `sync_status` mit `isConcurrencySafe`) · Node `^24.22.3 || >=26.13.1` · Protokoll `harness-profile` · Lizenz `Apache-2.0` · Zuletzt geprüft `dsh-v0.4.1-alpha.1` (2026-12-29)

## Erweiterung & Fortgeschrittenes

- **OS-übergreifendes Arbeiten**: Ordne Windows- und Linux-Pfadpräfixe über `cwdMap` zu, um lokale Kopien beim Pull zu projizieren und beim Push sauber zurückzuführen.
- **Alte Forks bereinigen**: Setze `forkRetentionDays: 30` oder starte `/sync prune --older-than 30 --apply`; die Historie bleibt in Git erhalten.

## FAQ

**F: Gehen Änderungen verloren, wenn zwei Geräte dieselbe Session gleichzeitig bearbeiten?**
Nein. Der Append-Only-Dreiwege-Merge behält den lokalen Pfad und sichert die Remote-Version als `.remote-fork-*`, ohne `force-push`, `reset` oder `rebase`.

**F: Lädt `backend: encrypted` ohne `age` stillschweigend im Klartext hoch?**
Das Plugin warnt ausdrücklich und fällt auf Klartext-Git zurück, ohne Verschlüsselung vorzutäuschen. Prüfe vorher `/sync status`.

## Ökosystem & Interoperabilität

`dsh-session-sync` gehört zur PerryLink-DSH-Plugin-Familie und ergänzt Speicher-, Backup- und Workflow-Plugins. Vollständiges Verzeichnis unter [docs/family.md](docs/family.md).

## Entwicklung & Lizenz

```sh
pnpm install
pnpm run check
```

Veröffentlicht unter der [Apache-2.0](LICENSE)-Lizenz.
