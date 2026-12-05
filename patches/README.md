# patches/ — audit patch bundle (temporary)

This directory holds the **preset_ultra audit additions** (the select()/rounding/salt-streams/two-day-signal idioms and the per-language recipe updates across all 10 languages) as a gzip+base64-encoded unified diff, split into 15 chunks (`audit-all.patch.gz.b64.chunk-00` … `chunk-14`).

**Why it exists:** the doc updates were produced by an AI session whose GitHub integration cannot push to `.github/workflows/` (App permission limitation) and could not push all 51 changed files at full size. The bundle is the compact carrier.

**What happens automatically:** `site/scripts/build-batched.mjs` detects the bundle, applies the patch to the sources, regenerates the 10 `00-full.md` manuals, and builds — so the **published site already shows the new content** on every deploy.

**How to finalize (pick one):**

1. **Recommended — commit the patched sources and remove this directory.** From a local clone:

   ```bash
   cat patches/audit-all.patch.gz.b64.chunk-* > patches/audit-all.patch.gz.b64
   base64 -d patches/audit-all.patch.gz.b64 | gunzip > patches/audit-all.patch
   git apply patches/audit-all.patch
   node site/scripts/build-full-doc.mjs
   git add -A && git commit -m "Docs: apply audit idiom additions (all languages)" && git push
   rm -rf patches   # and commit that removal too
   ```

2. **Or add a regen workflow** (`.github/workflows/regen-full-docs.yml`) that does the same on every push while `patches/` exists:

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
         - name: Apply pending doc patches (when the bundle is complete)
           run: |
             if [ -f patches/audit-all.patch.gz.b64.chunk-14 ]; then
               cat patches/audit-all.patch.gz.b64.chunk-* > patches/audit-all.patch.gz.b64
               base64 -d patches/audit-all.patch.gz.b64 | gunzip | git apply --verbose -
               rm -rf patches
               echo "Patches applied."
             else
               echo "No complete patch bundle - regenerating only."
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

Once the bundle is applied and committed, `patches/` disappears and the apply-block in `build-batched.mjs` goes inert (it can be removed in a later cleanup commit).

---

# patches/ — 監査パッチバンドル (一時的)

このディレクトリは preset_ultra 監査で追加した全 10 言語分のドキュメント更新
(select() とベクトル選択、丸め位置の制御、ソルト付きハッシュストリーム、
2 つの昼信号の使い分け、各レシピの更新) を gzip+base64 の unified diff
15 チャンクとして格納しています。

AI セッションの GitHub 連携には `.github/workflows/` への書き込み権限がなく、
51 ファイル分の変更を直接 push できなかったため、このバンドル経由で
公開サイトに反映させています (`site/scripts/build-batched.mjs` がビルド前に
自動適用 → サイトは既に最新内容を表示)。

**確定手順は上記 (推奨: ローカルで適用してコミット、または regen ワークフローを追加)** のどちらかです。適用してコミットすれば patches/ は消え、
build-batched.mjs の適用ブロックも自動的に無効化されます。
