#!/usr/bin/env node
// 監査ラウンド 2 (pack.json / pack.wgsl エントリファイル監査) 適用スクリプト。
// patches2/content/<lang>.md のマーカー区切りセクションを、各言語の 5 ページ
// (api/preprocessor.md, guides/architecture.md, getting-started/pack-structure.md,
//  getting-started/manifest.md, recipes/water.md) へアンカーベースで挿入する。
//
// 前提: バンドル 1 (patches/ の audit-all) が先に適用済みであること
// (water.md のチューニング表などはバンドル 1 適用後の状態をアンカーにする)。
// 冪等: 各挿入は「既に存在するならスキップ」でガードされている。
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const contentDir = path.join(repoRoot, 'patches2', 'content')

const LANGS = ['de', 'en', 'es', 'fr', 'hi', 'ja', 'ko', 'pt', 'ru', 'zh-CN']
const KEYS = ['pre', 'archnew', 'hooks', 'psnew', 'manifest', 'stack', 'rownew']

// --- 言語別アンカー (バンドル 1 適用後のソースに存在する文字列) -------------
const PRE_HEAD = {
  de: '## Definierte Makros (3)',
  en: '## Defined macros (3)',
  es: '## Macros definidas (3)',
  fr: '## Macros définies (3)',
  hi: '## परिभाषित मैक्रो (3)',
  ja: '## 定義されるマクロ (3種)',
  ko: '## 정의되는 매크로 (3개)',
  pt: '## Macros definidas (3)',
  ru: '## Определённые макросы (3)',
  'zh-CN': '## 已定义的宏 (3 个)',
}
const ONE_PACK_HEAD = {
  de: '## Ein Pack, eine Datei, viele Quellen',
  en: '## One pack, one file, many sources',
  es: '## Un pack, un archivo, muchas fuentes',
  fr: '## Un pack, un fichier, plusieurs sources',
  hi: '## एक पैक, एक फ़ाइल, कई सोर्स',
  ja: '## 1 つのパック、1 つのファイル、多数のソース',
  ko: '## 하나의 팩, 하나의 파일, 여러 소스',
  pt: '## Um pacote, um arquivo, muitas fontes',
  ru: '## Один пак, один файл, много исходников',
  'zh-CN': '## 一个包、一个文件、多个源文件',
}
const SWITCH_HEAD = {
  de: '## Feature-Schalter: `#define` deine eigenen',
  en: '## Feature switches: `#define` your own',
  es: '## Interruptores de características: tus propios `#define`',
  fr: '## Interrupteurs de fonctionnalités : vos propres `#define`',
  hi: '## फ़ीचर स्विच: अपने `#define` बनाएँ',
  ja: '## 機能スイッチ: 自分の `#define` を持つ',
  ko: '## 기능 스위치: 나만의 `#define`',
  pt: '## Interruptores de recurso: os seus próprios `#define`',
  ru: '## Переключатели фич: свои `#define`',
  'zh-CN': '## 特性开关: 造你自己的 `#define`',
}
const MAN_IGNORE = {
  de: 'Jedes andere Feld ignoriert der Loader.',
  en: 'Every other field is ignored by the loader.',
  es: 'El cargador ignora todos los demás campos.',
  fr: 'Tout autre champ est ignoré par le chargeur.',
  hi: 'बाकी हर फ़ील्ड लोडर नज़रअंदाज़ कर देता है।',
  ja: '上記以外のフィールドはローダーに無視されます。',
  ko: '그 외의 모든 필드는 로더가 무시한다.',
  pt: 'Todos os demais campos são ignorados pelo carregador, sem exceção.',
  ru: 'Все прочие поля игнорируются загрузчиком.',
  'zh-CN': '其余字段一律被加载器忽略。',
}
const WATER_ANCHOR =
  'out.alpha = clamp(alpha, 0.0, 1.0);\n' +
  '    #endif\n' +
  '    return out;\n' +
  '}\n' +
  '```\n'

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function rd(p) {
  return fs.readFileSync(path.join(repoRoot, p), 'utf8')
}

function wr(p, s) {
  fs.writeFileSync(path.join(repoRoot, p), s)
}

function fail(lang, what) {
  console.error(`audit2: ${lang} — ${what} not found — aborting`)
  process.exit(1)
}

function assert1(s, needle, lang, what) {
  const n = s.split(needle).length - 1
  if (n !== 1) fail(lang, `${what} (expected once, found ${n})`)
}

function parseBlocks(text) {
  const blocks = {}
  const parts = text.split(/<!-- @(\w+) -->\n/)
  for (let i = 1; i < parts.length; i += 2) {
    blocks[parts[i]] = parts[i + 1].replace(/\s+$/, '')
  }
  return blocks
}

// pack-structure.md の「連結順序」箇条書き (「- 」行で `var` を含むもの) を返す。
function findConcatBullet(s, lang) {
  const lines = s.split('\n')
  const hits = lines.filter(ln => ln.startsWith('- ') && ln.includes('.wgsl') && ln.includes('`var`'))
  if (hits.length !== 1) fail(lang, `concat bullet (found ${hits.length})`)
  return hits[0]
}

// water.md のチューニング表行。「| `TEXEL_GLINT_SHARE`」で始まる行。
function findTexelRow(s, lang) {
  const lines = s.split('\n')
  const hits = lines.filter(ln => ln.startsWith('| `TEXEL_GLINT_SHARE`'))
  if (hits.length !== 1) fail(lang, `TEXEL_GLINT row (found ${hits.length})`)
  return hits[0]
}

let totalApplied = 0
for (const L of LANGS) {
  const cf = path.join(contentDir, `${L}.md`)
  if (!fs.existsSync(cf)) fail(L, 'content file patches2/content/' + L + '.md')
  const raw = fs.readFileSync(cf, 'utf8')
  const hm = raw.match(/<!-- audit2-sha256: ([0-9a-f]{64}) -->\n/)
  if (!hm) fail(L, 'sha256 marker')
  // 末尾の空白 (改行の欠落・追加の両方) は転写差異として無害なので、
  // ハッシュ検証の前に取り除く。
  const body = raw.slice(hm[0].length).replace(/\s+$/, '')
  const gotSha = crypto.createHash('sha256').update(body, 'utf8').digest('hex')
  if (gotSha !== hm[1]) {
    console.error(`audit2: ${L} — content sha256 mismatch (marker ${hm[1]}, file hashes to ${gotSha}) — the file was corrupted in transit; re-push it`)
    process.exit(1)
  }
  const blocks = parseBlocks(body)
  for (const k of KEYS) if (!blocks[k]) fail(L, `block @${k}`)

  // 1) api/preprocessor.md — 「Pack-defined flags」節を定義済みマクロ表の前に挿入
  {
    const p = `${L}/api/preprocessor.md`
    let s = rd(p)
    const head = PRE_HEAD[L]
    assert1(s, head, L, 'preprocessor heading')
    if (!s.includes(blocks.pre)) {
      s = s.replace(head, blocks.pre + '\n\n' + head)
      wr(p, s)
      totalApplied++
    }
  }

  // 2) guides/architecture.md — 連結順序段落の置換 + フック表の挿入
  {
    const p = `${L}/guides/architecture.md`
    let s = rd(p)
    const h1 = ONE_PACK_HEAD[L]
    assert1(s, h1, L, 'one-pack heading')
    if (!s.includes(blocks.archnew)) {
      const re = new RegExp(escapeRe(h1) + '\\n\\n([\\s\\S]*?)\\n\\n```')
      const m = s.match(re)
      if (!m || !m[1].includes('#define')) fail(L, 'one-pack paragraph')
      s = s.replace(m[1], blocks.archnew)
      const sw = SWITCH_HEAD[L]
      assert1(s, sw, L, 'switch heading')
      s = s.replace(sw, blocks.hooks + '\n\n' + sw)
      wr(p, s)
      totalApplied += 2
    }
  }

  // 3) getting-started/pack-structure.md — 連結順序箇条書きの置換
  {
    const p = `${L}/getting-started/pack-structure.md`
    let s = rd(p)
    const old = findConcatBullet(s, L)
    if (old.includes('TEXEL')) fail(L, 'unexpected bullet') // (sanity, never true)
    if (!s.includes(blocks.psnew)) {
      s = s.replace(old, blocks.psnew)
      wr(p, s)
      totalApplied++
    }
  }

  // 4) getting-started/manifest.md — 最小マニフェスト節を挿入
  {
    const p = `${L}/getting-started/manifest.md`
    let s = rd(p)
    const ign = MAN_IGNORE[L]
    assert1(s, ign, L, 'manifest ignore line')
    if (!s.includes(blocks.manifest)) {
      s = s.replace(ign, ign + '\n\n' + blocks.manifest)
      wr(p, s)
      totalApplied++
    }
  }

  // 5) recipes/water.md — W10 コードブロック直後の不透明度スタック + 表行の置換
  {
    const p = `${L}/recipes/water.md`
    let s = rd(p)
    assert1(s, WATER_ANCHOR, L, 'W10 code anchor')
    if (!s.includes(blocks.stack)) {
      const j = s.indexOf(WATER_ANCHOR) + WATER_ANCHOR.length
      s = s.slice(0, j) + '\n' + blocks.stack + '\n' + s.slice(j)
      const row = findTexelRow(s, L)
      if (row.includes('TEXEL_GLINT_ALPHA')) fail(L, 'tuning row already updated?')
      s = s.replace(row, blocks.rownew)
      wr(p, s)
      totalApplied += 2
    }
  }

  // 最終検証: 5 ページすべてに新内容が入っていること
  const checks = [
    [`${L}/api/preprocessor.md`, blocks.pre],
    [`${L}/guides/architecture.md`, blocks.archnew],
    [`${L}/guides/architecture.md`, blocks.hooks],
    [`${L}/getting-started/pack-structure.md`, blocks.psnew],
    [`${L}/getting-started/manifest.md`, blocks.manifest],
    [`${L}/recipes/water.md`, blocks.stack],
    [`${L}/recipes/water.md`, blocks.rownew],
  ]
  for (const [p, needle] of checks) {
    if (!rd(p).includes(needle)) fail(L, `post-check ${p}`)
  }
  console.log(`audit2: ${L} ok`)
}
console.log(`audit2: all ${LANGS.length} languages verified (edits applied this run: ${totalApplied})`)
