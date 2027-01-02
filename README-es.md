# dsh-session-sync

> Refleja tu almacén de sesiones en un repositorio git que tú controlas: sincroniza entre dispositivos, conserva ambas versiones en caso de conflicto y no pierdas nunca un turno.

[简体中文](README.md) · [English](README-en.md) · [繁體中文](README-zh-TW.md) · [日本語](README-ja.md) · [한국어](README-ko.md) · [हिन्दी](README-hi.md) · [Español](README-es.md) · [Português](README-pt.md) · [Français](README-fr.md) · [Deutsch](README-de.md) · [Русский](README-ru.md)

[![npm](https://img.shields.io/npm/v/dsh-session-sync?style=flat-square&labelColor=2B3245&color=CB3837)](https://www.npmjs.com/package/dsh-session-sync) [![CI](https://img.shields.io/github/actions/workflow/status/PerryLink/dsh-session-sync/ci.yml?branch=main&label=CI&style=flat-square&labelColor=2B3245)](https://github.com/PerryLink/dsh-session-sync/actions/workflows/ci.yml) [![License](https://img.shields.io/badge/license-Apache--2.0-3366CC?style=flat-square&labelColor=2B3245)](LICENSE) [![npm downloads](https://img.shields.io/npm/dm/dsh-session-sync?style=flat-square&labelColor=2B3245&color=CB3837)](https://www.npmjs.com/package/dsh-session-sync) [![dshfind](https://dshfind.com/api/badge/PerryLink/dsh-session-sync?metric=downloads)](https://dshfind.com/plugins/PerryLink/dsh-session-sync?ref=badge)

```sh
dsh plugin --profile web add dsh-session-sync
```

> Complemento comunitario, sin afiliación con DeepSeek. Repositorio canónico: [PerryLink/dsh-session-sync](https://github.com/PerryLink/dsh-session-sync) ([espejo en Gitee](https://gitee.com/perrylink/dsh-session-sync)).

![dsh-session-sync real DSH Web UI screenshot: Plugins → Installed detail page showing Session Sync and component status 1 total · 1 running](docs/assets/dsh-session-sync-plugins-card-2026-12-13.png)

*Captura real de la interfaz web de DSH (2026-12-13, DSH `dsh-v0.3.0-rc.1`): página de detalles Plugins → Installed y estado del componente en ejecución.*

## Introducción

`dsh-session-sync` es un complemento de sincronización de sesiones entre dispositivos del lado del host para DeepSeek Harness. Refleja `$DSH_HOME/sessions` como bytes opacos en un worktree git dedicado y sincroniza con tu propio remoto git privado sin ningún servicio en la nube de terceros, usando fusión a tres bandas de solo adición con preservación de bifurcaciones (keep-both), cifrado remoto opcional con `age` y proyección multiplataforma `cwdMap`.

## Inicio rápido

1. Instala el complemento en tu perfil de destino:

```sh
dsh plugin --profile web add dsh-session-sync
```

2. Apunta el complemento a tu remoto git privado en el parche de tu perfil:

```yaml
- insert:
    - id: session-sync
      name: dsh-session-sync
      config:
        remote: git@github.com:you/your-dsh-sessions.git
```

3. Reinicia el perfil, ejecuta `/sync status` para inspeccionar el estado del espejo y usa `/sync pull` o `/sync push` cuando estés listo.

## Capacidades principales

- **Reflejo de bytes opacos**: Copia los archivos de sesión textualmente sin analizar el interior de JSONL/zstd, manteniéndose compatible con futuros cambios de almacenamiento del harness sin sobrecarga de llamadas al modelo.
- **Fusión a tres bandas de solo adición (Keep-Both + Fork)**: Mantiene la versión local en su ruta original y conserva el lado remoto como `<basename>.remote-fork-<UTC>-<device8>` con un aviso de bifurcación a nivel de sesión, sin sobrescribir silenciosamente ni hacer force-push.
- **Cifrado remoto opcional con `age`**: Configurar `backend: encrypted` cifra los bytes reflejados en `encrypted/**/*.age` antes de commit/push y los descifra localmente antes de la fusión; la ausencia de `age` o claves genera advertencias explícitas y recurre a texto plano.
- **`cwdMap` multiplataforma y modos automáticos**: Proyecta prefijos de directorio de trabajo Windows ↔ Linux al restaurar y admite pull al iniciar, push al finalizar el turno (con barrera de durabilidad `ctx.sessions.flush`) y pulls periódicos programados opcionales.

## Cómo funciona

![dsh-session-sync workflow: device A mirrors and pushes sessions through the confirmation gate to your private git remote; device B pulls, runs per-file three-way merge, and preserves divergent remote bytes as fork files](docs/assets/dsh-session-sync-flow-v5-light.svg)

Cada operación de sincronización mutante (`pull`, `push`, `prune --apply`) pasa por una puerta de confirmación (`userQuestions` o `approval`, fallando en cerrado si no existe un respondedor). El repositorio espejo se inicializa de forma independiente dentro de `repoDir` y ejecuta git con `GIT_TERMINAL_PROMPT=0` y tiempos de espera estrictos.

## Comandos, herramientas e interfaz

| Superficie | Solo lectura | Confirmación | Propósito |
|---|---|---|---|
| `/sync` (`status` / `diff` / `log`) | Sí | No | Inspeccionar rama, remoto censurado, recuentos ahead/behind, archivos modificados, bifurcaciones y registro git |
| `/sync` (`pull` / `push` / `prune`) | No | Sí | Fetch/merge (keep-both), mirror/commit/push, o simulación/limpieza de bifurcaciones antiguas confirmadas |
| `sync_status` | Sí | No | Herramienta invocable por el modelo para estado del espejo |
| `sync_pull` / `sync_push` / `sync_prune` | No | Sí | Herramientas invocables por el modelo para pull, push y limpieza de bifurcaciones |

## Configuración

A continuación se muestran las 8 claves de configuración más comunes. Para las 27 claves, valores predeterminados y detalles de cifrado/proyección, consulta [docs/configuration.md](docs/configuration.md).

| Clave | Predeterminado | Descripción |
|---|---|---|
| `remote` | `''` | URL del remoto git privado (obligatorio antes de `pull`/`push`) |
| `backend` | `'git'` | Backend de sincronización: `git` (espejo en texto plano) o `encrypted` (cifrado `age`) |
| `branch` | `'main'` | Nombre de la rama remota de destino |
| `autoPushOnTurnEnd` | `false` | Hacer push automáticamente después de cada turno cerrado |
| `pullIntervalMinutes` | `0` | Intervalo de pull periódico en minutos (`0` desactiva; máx. `10080`) |
| `cwdMap` | `[]` | Tabla de proyección de prefijos cwd multiplataforma `[{from, to}]` al restaurar |
| `forkRetentionDays` | `0` | Ventana de retención en días para bifurcaciones confirmadas (`0` conserva todas) |
| `confirmVia` | `'auto'` | Canal de confirmación: `auto`, `userQuestions` o `approval` |

## Límites de seguridad, permisos y limitaciones conocidas

- **Permisos declarados**: `filesystem:read`, `filesystem:write`, `session-log:read`, `network:git-remote`, `subprocess:git`, `credentials:none`.
- **Seguridad de credenciales y rutas**: Nunca almacena claves de git o `age`; censura credenciales de URL remotas y secretos antes de registrar o devolver al modelo, y aplica contención estricta de rutas (rechazando enlaces simbólicos y escapes de raíz).
- **Alcance del cifrado**: `backend: encrypted` cifra los bytes de sesión reflejados en el remoto, mientras que los metadatos de git (marcas de tiempo de commits, estructura de rutas y hashes de `encrypted/.enc-manifest.json`) siguen visibles; usa siempre un repositorio privado.
- **Puerta de confirmación**: Como `/sync` se ejecuta entre turnos sin un turno abierto para `approval`, monta `userQuestions` (o configura `confirmVia: userQuestions`), o invoca las herramientas `sync_*` dentro de un turno.

## Compatibilidad

<!-- automd:compat -->
DSH `>=0.4.0-rc.1 <0.5.0-0` · Node `>=24.9.0 <25 || >=26.13.1` · Protocolo `harness-profile` · Licencia `Apache-2.0`
<!-- /automd:compat -->

<!-- automd:npm-downloads -->
> Descargas acumuladas en npm: **22,500** (2026-08-16 a 2026-12-21, [API oficial](https://api.npmjs.org/downloads/point/2026-08-16:2026-12-21/dsh-session-sync); conteo bruto de npm incl. CI/espejos/bots)
<!-- /automd:npm-downloads -->

## Extensiones y uso avanzado

- **Sincronización Windows ↔ Linux**: Asigna `C:\Users\me` a `/home/me/win` mediante `cwdMap` para que las sesiones restauradas aparezcan bajo espacios de trabajo locales manteniendo intactos los encabezados fuente al hacer push para evitar bifurcaciones espurias.
- **Limpieza programada de bifurcaciones**: Configura `forkRetentionDays: 30` o ejecuta `/sync prune --older-than 30 --apply` para limpiar archivos de bifurcación confirmados antiguos manteniendo su historial recuperable en git.

## Preguntas frecuentes

**P: ¿Pueden las ediciones concurrentes en dos dispositivos sobrescribir una sesión?**
No. La fusión a tres bandas de solo adición mantiene el archivo local en su ruta original y guarda la versión remota como `.remote-fork-*`, sin ejecutar nunca `force-push`, `reset` o `rebase`.

**P: ¿Qué ocurre si falta `age` cuando se configura `backend: encrypted`?**
El complemento emite una advertencia explícita y recurre a git en texto plano en lugar de fingir que el cifrado tuvo éxito. Revisa `/sync status` para ver advertencias antes de hacer push.

## Ecosistema e interoperabilidad

`dsh-session-sync` forma parte de la familia de complementos PerryLink DSH y se integra limpiamente con complementos de memoria, respaldo y flujo de trabajo. Consulta el catálogo completo de 99 complementos en [docs/family.md](docs/family.md).

## Desarrollo y licencia

```sh
pnpm install
pnpm run check
```

Licenciado bajo [Apache-2.0](LICENSE).

<!-- automd:footer -->
