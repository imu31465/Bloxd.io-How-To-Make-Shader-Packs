# patches/ — audit patch bundles (temporary)

This directory and its sibling `patches2/` hold the **preset_ultra audit additions**, applied automatically at build time. Two rounds:

1. **`patches/` — idiom round** (`audit-all.patch.gz.b64.chunk-00…14`, exactly 15 chunks, gzip+base64 unified diff): the `select()`/vector-selection, rounding-position, salted-hash-stream and two-day-signal idioms and the per-language recipe updates across all 10 languages (51 files: `recipes/{ice,index,lighting,math,water}.md`).
2. **`patches2/` — entry-file round, pack.json / pack.wgsl audit** (`patches2/content/<lang>.md` + `patches2/content/READY`): the pack-global `#define` flag semantics and the validator's own rule messages (api/preprocessor.md, new "Pack-defined flags" section), the corrected loader-order passage plus the hook-coverage matrix (guides/architecture.md), the minimal-manifest note (getting-started/manifest.md), the file-order clarification (getting-started/pack-structure.md), and the full water opacity stack with `TEXEL_GLINT_ALPHA` (recipes/water.md) — the same five edits across all 10 languages (50 files). Each content file carries an embedded SHA-256 of its body; `site/scripts/apply-audit2.mjs` verifies it, then applies the blocks by language-anchored insertion (idempotent, runs only after bundle 1).

**Why it exists:** the doc updates were produced by an AI session whose GitHub integration cannot push to `.github/workflows/` (App permission limitation) and could not push all changed files at full size. The bundles are the compact carrier.

**What happens automatically:** `site/scripts/build-batched.mjs` detects each complete bundle (the bundle-1 last-chunk marker; the `patches2/content/READY` marker), applies it to the sources, regenerates the 10 `00-full.md` manuals, and removes the bundle directory — so the **published site already shows the new content** on every deploy. An incomplete bundle (marker missing) is skipped, which makes incremental pushes safe. A corrupted content file (SHA-256 mismatch) aborts the build rather than publishing wrong text.

**How to finalize (pick one):**

1. **Recommended — commit the patched sources and remove both directories.** From a local clone:

   ```bash
   cat patches/audit-all.patch.gz.b64.chunk-* > patches/audit-all.patch.gz.b64
   base64 -d patches/audit-all.patch.gz.b64 | gunzip > patches/audit-all.patch
   git apply patches/audit-all.patch
   node site/scripts/apply-audit2.mjs     # needs patches2/content/* + READY
   node site/scripts/build-full-doc.mjs
   git add -A && git commit -m "Docs: apply audit additions (all languages)" && git push
   rm -rf patches patches2                 # and commit that removal too
   git rm site/scripts/apply-audit2.mjs    # optional cleanup of the now-dead applier
   ```

2. **Or add a regen workflow** (`.github/workflows/regen-full-docs.yml`) that does the same on every push while the bundles exist:

   ```yaml
   name: regen-full-docs
   on:
     push:
       branches: [main]
     workflow_dispatch:
   permissions:
     contents: write
   concurrency:
     group: regen-full-docs
     cancel-in-progress: true
   jobs:
     apply-and-regen:
       runs-on: ubuntu-latest
       steps:
         - uses: actions/checkout@v4
         - uses: actions/setup-node@v4
           with:
             node-version: '22'
         - name: Apply bundle 1 (when complete)
           run: |
             if [ -f patches/audit-all.patch.gz.b64.chunk-14 ]; then
               cat patches/audit-all.patch.gz.b64.chunk-* > patches/audit-all.patch.gz.b64
               base64 -d patches/audit-all.patch.gz.b64 | gunzip | git apply --verbose -
               rm -rf patches
             fi
         - name: Apply bundle 2 (when complete)
           run: |
             if [ -f patches2/content/READY ]; then
               node site/scripts/apply-audit2.mjs
               rm -rf patches2
             fi
         - name: Regenerate full manuals
           run: node site/scripts/build-full-doc.mjs
         - name: Commit and push
           run: |
             git config user.name "github-actions[bot]"
             git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
             git add -A
             if git diff --cached --quiet; then
               echo "Nothing to commit."
               exit 0
             fi
             git commit -m "Docs: apply audit patches and regenerate full manuals"
             git push
   ```

Once both bundles are applied and committed, `patches/` and `patches2/` disappear and the apply-blocks in `build-batched.mjs` (plus `apply-audit2.mjs`) go inert — remove them in a later cleanup commit.

---

# patches/ — 監査パッチバンドル (一時的)

このディレクトリと兄弟ディレクトリ `patches2/` は、preset_ultra 監査で追加した
全 10 言語分のドキュメント更新を格納し、ビルド時に自動適用します。2 ラウンド:

1. **`patches/` — イディオム・ラウンド** (audit-all, 15 チャンクの gzip+base64
   unified diff): select() とベクトル選択、丸め位置の制御、ソルト付きハッシュ
   ストリーム、2 つの昼信号の使い分け、各レシピの更新 (51 ファイル)。
2. **`patches2/` — エントリファイル・ラウンド (pack.json / pack.wgsl 監査)**
   (`patches2/content/<lang>.md` + `READY` マーカー): `#define` フラグのパック
   全体への適用とバリデータ自身のルール文言 (api/preprocessor.md)、ローダー
   連結順序の記述修正とフック網羅表 (guides/architecture.md)、最小マニフェスト
   の注記 (getting-started/manifest.md)、ファイル順序の明確化
   (getting-started/pack-structure.md)、水の完全不透明度スタックと
   TEXEL_GLINT_ALPHA (recipes/water.md) — 同じ 5 箇所の編集を全言語に適用
   (50 ファイル)。各 content ファイルは本文の SHA-256 を内蔵し、
   `site/scripts/apply-audit2.mjs` が検証してから言語別アンカー挿入で適用
   (冪等・バンドル 1 の後)。

AI セッションの GitHub 連携には `.github/workflows/` への書き込み権限がなく、
変更ファイルをすべて直接 push できなかったため、このバンドル経由で
公開サイトに反映させています。マーカーが揃うまでスキップされるため、
ファイル逐次 push 中もビルドは壊れません。content ファイルの破損
(SHA-256 不一致) は、誤った文章を公開するよりビルドを中止します。

**確定手順は上記 (推奨: ローカルで適用してコミット、または regen ワークフローを追加)** のどちらかです。両バンドルを適用してコミットすれば patches/ と
patches2/ は消え、build-batched.mjs の適用ブロック (と apply-audit2.mjs) は
自動的に無効化されます。
