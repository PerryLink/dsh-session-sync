// scripts/verify-readmes.mjs — 五语 README 一致性门（CI 与本地共用）。
// 机械检查：标题、语言互链、Topics、安装命令、库路径、许可证链接、
// 关键配置/工具 token、恰好一个结尾换行。行为变更同 commit 更新五语 README
// 的红线由本门在 CI 兜底。
import { readFileSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const FILES = [
  'README.md',
  'README-en.md',
  'README-zh-TW.md',
  'README-ja.md',
  'README-ko.md',
  'README-hi.md',
  'README-es.md',
  'README-pt.md',
  'README-fr.md',
  'README-de.md',
  'README-ru.md',
]
const SWITCHER = '[简体中文](README.md) · [English](README-en.md) · [繁體中文](README-zh-TW.md) · [日本語](README-ja.md) · [한국어](README-ko.md) · [हिन्दी](README-hi.md) · [Español](README-es.md) · [Português](README-pt.md) · [Français](README-fr.md) · [Deutsch](README-de.md) · [Русский](README-ru.md)'

let failed = 0
for (const file of FILES) {
  const filePath = path.join(ROOT, file)
  if (!existsSync(filePath)) {
    console.log(`MISSING  ${file}`)
    failed += 1
    continue
  }
  const text = readFileSync(filePath, 'utf8')
  const checks = [
    ['title', text.includes('# dsh-session-sync')],
    ['switcher', text.includes(SWITCHER)],
    ['install cmd', text.includes('dsh plugin --profile')],
    ['license link', text.includes('(LICENSE)')],
    ['command token', /`\/sync`/.test(text)],
    ['status tool token', /`sync_status`/.test(text)],
    ['push tool token', /`sync_push`/.test(text)],
    ['config remote token', /`remote`/.test(text)],
    ['config autoPush token', /`autoPushOnTurnEnd`/.test(text)],
    ['trailing newline', text.endsWith('\n') && !text.endsWith('\n\n')],
  ]
  const bad = checks.filter(([, ok]) => !ok).map(([name]) => name)
  if (bad.length === 0) console.log(`OK       ${file} (${text.length} chars)`)
  else {
    console.log(`FAIL     ${file}: ${bad.join(', ')}`)
    failed += 1
  }
}
console.log(failed === 0 ? 'ALL PASS' : `${failed} file(s) failed`)
process.exit(failed === 0 ? 0 : 1)
