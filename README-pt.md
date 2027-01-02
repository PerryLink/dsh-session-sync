# dsh-session-sync

> Espelhe seu armazenamento de sessões em um repositório git sob seu controle — sincronize entre dispositivos, preserve ambos os lados em caso de conflito e nunca perca um turno.

[简体中文](README.md) · [English](README-en.md) · [繁體中文](README-zh-TW.md) · [日本語](README-ja.md) · [한국어](README-ko.md) · [हिन्दी](README-hi.md) · [Español](README-es.md) · [Português](README-pt.md) · [Français](README-fr.md) · [Deutsch](README-de.md) · [Русский](README-ru.md)

[![npm](https://img.shields.io/npm/v/dsh-session-sync?style=flat-square&labelColor=2B3245&color=CB3837)](https://www.npmjs.com/package/dsh-session-sync) [![CI](https://img.shields.io/github/actions/workflow/status/PerryLink/dsh-session-sync/ci.yml?branch=main&label=CI&style=flat-square&labelColor=2B3245)](https://github.com/PerryLink/dsh-session-sync/actions/workflows/ci.yml) [![License](https://img.shields.io/badge/license-Apache--2.0-3366CC?style=flat-square&labelColor=2B3245)](LICENSE) [![npm downloads](https://img.shields.io/npm/dm/dsh-session-sync?style=flat-square&labelColor=2B3245&color=CB3837)](https://www.npmjs.com/package/dsh-session-sync) [![dshfind](https://dshfind.com/api/badge/PerryLink/dsh-session-sync?metric=downloads)](https://dshfind.com/plugins/PerryLink/dsh-session-sync?ref=badge)

```sh
dsh plugin --profile web add dsh-session-sync
```

> Plugin comunitário, sem afiliação com a DeepSeek. Repositório canônico: [PerryLink/dsh-session-sync](https://github.com/PerryLink/dsh-session-sync) ([espelho Gitee](https://gitee.com/perrylink/dsh-session-sync)).

![dsh-session-sync real DSH Web UI screenshot: Plugins → Installed detail page showing Session Sync and component status 1 total · 1 running](docs/assets/dsh-session-sync-plugins-card-2026-12-13.png)

*Captura real da interface Web do DSH (2026-12-13, DSH `dsh-v0.3.0-rc.1`): página de detalhes Plugins → Installed e status do componente em execução.*

## Introdução

`dsh-session-sync` é um plugin de sincronização de sessões entre dispositivos no lado do host para o DeepSeek Harness. Ele espelha `$DSH_HOME/sessions` como bytes opacos em uma worktree git dedicada e sincroniza com seu próprio remoto git privado sem nenhum serviço de nuvem de terceiros — usando mesclagem de três vias somente de acréscimo com preservação de forks (keep-both), criptografia remota opcional com `age` e projeção multiplataforma `cwdMap`.

## Início rápido

1. Instale o plugin no perfil de destino:

```sh
dsh plugin --profile web add dsh-session-sync
```

2. Aponte o plugin para seu remoto git privado no patch do perfil:

```yaml
- insert:
    - id: session-sync
      name: dsh-session-sync
      config:
        remote: git@github.com:you/your-dsh-sessions.git
```

3. Reinicie o perfil, execute `/sync status` para inspecionar o estado do espelho e use `/sync pull` ou `/sync push` quando estiver pronto.

## Capacidades principais

- **Espelhamento de bytes opacos**: Copia arquivos de sessão literalmente sem analisar detalhes internos de JSONL/zstd, mantendo compatibilidade futura com mudanças de armazenamento do harness sem custo de chamadas ao modelo.
- **Mesclagem de três vias somente de acréscimo (Keep-Both + Fork)**: Mantém a versão local no caminho original e preserva o lado remoto como `<basename>.remote-fork-<UTC>-<device8>` com aviso de fork em nível de sessão — sem sobrescrever silenciosamente nem fazer force-push.
- **Criptografia remota opcional com `age`**: Definir `backend: encrypted` criptografa os bytes espelhados em `encrypted/**/*.age` antes do commit/push e descriptografa localmente antes da mesclagem; ausência de `age` ou chaves gera avisos explícitos e recorre a texto simples.
- **`cwdMap` multiplataforma e modos automáticos**: Projeta prefixos de diretório de trabalho Windows ↔ Linux ao restaurar e suporta pull ao iniciar, push ao encerrar o turno (com barreira de durabilidade `ctx.sessions.flush`) e pulls periódicos agendados opcionais.

## Como funciona

![dsh-session-sync workflow: device A mirrors and pushes sessions through the confirmation gate to your private git remote; device B pulls, runs per-file three-way merge, and preserves divergent remote bytes as fork files](docs/assets/dsh-session-sync-flow-v5-light.svg)

Cada operação de sincronização mutável (`pull`, `push`, `prune --apply`) passa por uma porta de confirmação (`userQuestions` ou `approval`, falhando fechado se não houver respondedor). O repositório espelho é inicializado de forma independente dentro de `repoDir` e executa git com `GIT_TERMINAL_PROMPT=0` e tempos limite estritos.

## Comandos, ferramentas e interface

| Superfície | Somente leitura | Confirmação | Finalidade |
|---|---|---|---|
| `/sync` (`status` / `diff` / `log`) | Sim | Não | Inspecionar branch, remoto censurado, contagens ahead/behind, arquivos modificados, forks e log git |
| `/sync` (`pull` / `push` / `prune`) | Não | Sim | Fetch/merge (keep-both), mirror/commit/push ou simulação/limpeza de forks antigos confirmados |
| `sync_status` | Sim | Não | Ferramenta chamável pelo modelo para status do espelho |
| `sync_pull` / `sync_push` / `sync_prune` | Não | Sim | Ferramentas chamáveis pelo modelo para pull, push e limpeza de forks |

## Configuração

As 8 chaves de configuração mais comuns estão listadas abaixo. Para todas as 27 chaves, padrões e detalhes de criptografia/projeção, consulte [docs/configuration.md](docs/configuration.md).

| Chave | Padrão | Descrição |
|---|---|---|
| `remote` | `''` | URL do remoto git privado (obrigatório antes de `pull`/`push`) |
| `backend` | `'git'` | Backend de sincronização: `git` (espelho em texto simples) ou `encrypted` (criptografia `age`) |
| `branch` | `'main'` | Nome da branch remota de destino |
| `autoPushOnTurnEnd` | `false` | Fazer push automaticamente após cada turno encerrado |
| `pullIntervalMinutes` | `0` | Intervalo de pull periódico em minutos (`0` desativa; máx. `10080`) |
| `cwdMap` | `[]` | Tabela de projeção de prefixos cwd multiplataforma `[{from, to}]` ao restaurar |
| `forkRetentionDays` | `0` | Janela de retenção em dias para forks confirmados (`0` mantém todos) |
| `confirmVia` | `'auto'` | Canal de confirmação: `auto`, `userQuestions` ou `approval` |

## Limites de segurança, permissões e limitações conhecidas

- **Permissões declaradas**: `filesystem:read`, `filesystem:write`, `session-log:read`, `network:git-remote`, `subprocess:git`, `credentials:none`.
- **Segurança de credenciais e caminhos**: Nunca armazena chaves git ou `age`; censura credenciais de URL remota e segredos antes de registrar ou retornar ao modelo, e aplica contenção estrita de caminhos (rejeitando links simbólicos e escapes da raiz).
- **Escopo da criptografia**: `backend: encrypted` criptografa os bytes de sessão espelhados no remoto, enquanto os metadados git (carimbos de data/hora de commits, estrutura de caminhos e hashes de `encrypted/.enc-manifest.json`) permanecem visíveis — use sempre um repositório privado.
- **Porta de confirmação**: Como `/sync` é executado entre turnos sem um turno aberto para `approval`, monte `userQuestions` (ou defina `confirmVia: userQuestions`), ou invoque as ferramentas `sync_*` dentro de um turno.

## Compatibilidade

<!-- automd:compat -->
DSH `>=0.4.0-rc.1 <0.5.0-0` · Node `>=24.9.0 <25 || >=26.13.1` · Protocolo `harness-profile` · Licença `Apache-2.0`
<!-- /automd:compat -->

<!-- automd:npm-downloads -->
> Downloads acumulados no npm: **22,500** (2026-08-16 a 2026-12-21, [API oficial](https://api.npmjs.org/downloads/point/2026-08-16:2026-12-21/dsh-session-sync); contagem bruta do npm incl. CI/espelhos/bots)
<!-- /automd:npm-downloads -->

## Extensões e uso avançado

- **Sincronização Windows ↔ Linux**: Mapeie `C:\Users\me` para `/home/me/win` via `cwdMap` para que sessões restauradas apareçam nos workspaces locais mantendo os cabeçalhos originais intactos no push para evitar forks espúrios.
- **Limpeza agendada de forks**: Defina `forkRetentionDays: 30` ou execute `/sync prune --older-than 30 --apply` para limpar arquivos de fork confirmados antigos mantendo o histórico recuperável no git.

## Perguntas frequentes

**P: Edições simultâneas em dois dispositivos podem sobrescrever uma sessão?**
Não. A mesclagem de três vias somente de acréscimo mantém o arquivo local no caminho original e salva a versão remota como `.remote-fork-*`, sem nunca executar `force-push`, `reset` ou `rebase`.

**P: O que acontece se `age` estiver ausente quando `backend: encrypted` estiver configurado?**
O plugin emite um aviso explícito e recorre ao git em texto simples em vez de fingir que a criptografia funcionou. Verifique `/sync status` quanto a avisos antes de fazer push.

## Ecossistema e interoperabilidade

`dsh-session-sync` faz parte da família de plugins PerryLink DSH e compõe de forma limpa com plugins de memória, backup e fluxo de trabalho. Veja o catálogo completo de 99 plugins em [docs/family.md](docs/family.md).

## Desenvolvimento e licença

```sh
pnpm install
pnpm run check
```

Licenciado sob [Apache-2.0](LICENSE).

<!-- automd:footer -->
