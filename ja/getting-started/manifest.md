# pack.json (マニフェスト)

> 対象API: 5 · 検証状況: Verified

`pack.json` はパックのマニフェストで、zip ルートにただ1つ置く JSON オブジェクトです。

```json
{
  "apiVersion": 5,
  "name": "My Pack",
  "author": "your name",
  "description": "A warm, calm look.",
  "keepCircleShadows": false
}
```

## フィールド

| フィールド | 型 | 必須 | 説明 |
|---|---|---|---|
| `apiVersion` | 数値 | 必須 | **`5` と厳密に (`===`) 一致させる**。文字列 `"5"` や数値以外は失敗し、エラーメッセージにはJSON表記も含まれる |
| `name` | 文字列 | 必須 | 空文字不可 (トリミング後非空)。設定画面に表示される |
| `author` | 文字列 | 任意 | 省略可。存在するなら文字列であること (数値等はエラー) |
| `description` | 文字列 | 任意 | 省略可。存在するなら文字列で、トリミング後非空であること |
| `keepCircleShadows` | 真偽値 | 任意 | `true` にすると、シャドウAPIを使うパックでも従来の円形影を残す ([影の表現](../guides/shadows.md)) |

上記以外のフィールドはローダーに無視されます。

## ロードできる最小のマニフェスト

検証が要求するのは `apiVersion` と `name` だけ — オプションフィールドは、スキーマ上だけでなく実際にも省略できます。リファレンスの "Ultra" パックが納めているのは、きっちり 3 フィールド・64 バイトのマニフェストです:

```json
{ "apiVersion": 5, "name": "Ultra Preset", "author": "Bloxd" }
```

`description` なし (設定 UI は追加情報を何も表示しないだけ)、`keepCircleShadows` もなし — そのため、エンティティの太陽影を落とすゲームでは、パックが `bloxdShadow()` を使うことでエンジンがプレイヤーとモブの足元の円形影を外します。それはこのパックが狙っている見た目そのものです ([影](../guides/shadows.md))。省いたフィールドすべては「そのデフォルト挙動を受け入れる」という宣言です。最小マニフェストは意思表示であって、手抜きではありません。

## API バージョン不一致時の挙動

ローダーは `manifest.apiVersion !== 5` を厳密比較し、不一致なら**ロードのその瞬間に失敗**します。ライブ i18n 辞書からメッセージは逐語で:

- `pack.json needs "apiVersion": {{version}}.` — キー自体が存在しない場合
- `This pack is for shader pack API version {{packVersion}}. Bloxd supports version {{version}}.` — キーは存在するが 5 に等しくない場合

保存されていた (以前は動いていた) 旧バージョンのパックは例外を投げず、`{kind: "none", reason: "otherApiVersion"}` に解決して**暗黙に不活性化**します。シェーダーパック設定タブのステータス行が理由を説明します:

> `This shader pack is for API version {{packVersion}}, so it won't run. Load a version {{version}} pack to replace it.`

v1〜v4 からの移行手順は [バージョン履歴](../history/) を参照してください。
