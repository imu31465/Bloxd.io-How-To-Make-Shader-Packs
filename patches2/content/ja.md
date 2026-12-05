<!-- audit2-sha256: 9500de392b2e2ecd6ab0672858cc1b7bd726df177c1198e5f6de5fe25425dbec -->
<!-- @pre -->
## パック独自のフラグ

`#define NAME` は**自分のパックの**フラグを宣言します。`#ifdef` / `#ifndef` でパックのどこからでも — *別のファイル*からでも — 検査できます:

```wgsl
// light.wgsl — pack.wgsl が定義する SHADOWS を検査する
#ifdef SHADOWS
fn packSunShadow() -> f32 { return bloxdShadow(); }
#endif
```

**フラグはパック全体に対して定義される。** プリプロセッサは、どの `#ifdef` を評価するよりも*前に*、すべてのファイルからすべての `#define` を回収します。したがってフラグにとってファイル順序は一切効きません。リファレンスパックは 6 つのスイッチを `pack.wgsl` で定義し、ローダーのパス順連結では `pack.wgsl` より*前に*来る `light.wgsl` が、それでも `#ifdef SHADOWS` を問題なく検査します ([パック構造](../getting-started/pack-structure.md))。スイッチは最も読みやすい場所に置けばよく、使用箇所より前に置く必要はありません。

パックが一度も定義しないフラグへの `#ifdef` は、単に **false** と評価されます — これこそ機能スイッチで機能を切る仕組みです (`#define` の行をコメントアウトすれば、保護されたブロックが全部消えます)。例外は予約名です: `bloxd` 接頭辞はエンジン専用なので、3 つの公式マクロのどれでもない `bloxd` 綴りの名前を検査すると検証に失敗し、メッセージが公式セットを列挙します。

ルールを、バリデータ自身の言葉で:

- **値は不可。** *"#define takes only a flag name; values use const."* フラグはオン/オフです。数値は `const` が担います。
- **エンジン名は使用禁止。** *"Names starting with bloxd, in any case, are reserved for the engine, so packs can't #define them."*
- **条件内での define は不可。** *"#define can't be inside #ifdef, #ifndef or #else; flags are defined for the whole pack."* フラグを条件付きにはできず、`#undef` も `#elif` も存在しません。
- **存在するのは 5 つのディレクティブだけ。** その他の `#` 行: *"A line starting with # must be #define, #ifdef, #ifndef, #else or #endif."* / *"`<name>` isn't supported; packs can use #define, #ifdef, #ifndef, #else and #endif."*
- **ブロックごとに `#else` は 1 回まで。** 2 つ目: *"This #ifdef or #ifndef already has an #else."* 孤立した `#else`/`#endif`: *"… has no #ifdef or #ifndef to belong to."*

> リファレンスパックは 6 つの機能それぞれをフラグにしています (`SHADOWS`, `SCENE_DEPTH`, `SPARKLES`, `RINGS`, `ICE_GLINTS`, `CLOUDS`)。1 行をコメントアウトすれば、コード・定数・コストがそろって消えるようにするためです ([パックアーキテクチャ](../guides/architecture.md))。

<!-- @archnew -->
ローダーが読むのは zip 内の**すべての `.wgsl` ファイル** (と `pack.json`) で、それらを**パス順**に 1 つのモジュールへ連結します — `#include` も特別扱いのエントリファイルもありません。`pack.wgsl` はエントリの*慣習名*にすぎず (エンジン自身のデフォルトパックがこの名前を使っています)、ローダーは何の特別扱いもしません。リファレンス自身の zip では、パス順によって `light.wgsl` と `water.wgsl` の間の 6 番目に置かれます。それでも壊れない理由は 2 つ: WGSL のモジュールスコープ宣言は順序非依存であること、そして**プリプロセッサのフラグはパック全体に効く**こと — すべての `#define` は、どの `#ifdef` が評価されるよりも前に全ファイルから回収されるため、`light.wgsl` は、辞書順で先に来るにもかかわらず `pack.wgsl` が定義する `#ifdef SHADOWS` を検査できます ([プリプロセッサ](../api/preprocessor.md))。順序が意味を持つのは、モジュールスコープ `var` の初期化だけです ([パック構造](../getting-started/pack-structure.md))。

<!-- @hooks -->
## リファレンスがオーバーライドするフック

パックが定義できるのはレンダーフック 10 個とクラウドベーク 1 個。リファレンスが実装しているのはちょうど 6 個で、存在しないものもそれぞれ意図の結果です:

| フック | 所在 | 理由
|---|---|---|
| `bloxdTerrainLight` | `pack.wgsl` | ディスパッチャ: 氷かソリッドパスか
| `bloxdModelLight` | `pack.wgsl` | 実質 1 行 — `return solidLight(surface, light);` — モデルは地形と同じソリッドグレードを共有し、モブ・アイテム・プレイヤーが世界に貼り付けたように見えないようにする
| `bloxdLiquidSurface` | `pack.wgsl` | 波の法線、水深の色、不透明度スタック
| `bloxdLiquidLight` | `pack.wgsl` | 鏡像空、グリント、泡、グレーディング、フォグ
| `bloxdSkyLight` | `pack.wgsl` | 雲のレイヤー、`#ifdef CLOUDS` の内側
| `bloxdCloudTexture` | `clouds.wgsl` | クラウドベークとその補助関数

エンジンのデフォルトのまま残す 5 個: 3 つの**頂点フック**すべて (波をジオメトリではなく法線に宿す — 最も厳しいルールを「参加しない」ことで満たす)、**`bloxdTerrainSurface`** (テクセル単位の地形歪みはしない)、**`bloxdModelSurface`** (モデルはエンジン自身のサーフェス処理を維持)。書いたフックはすべてテストすべきバリアントであり、必要ないフックは書かないフックです。

<!-- @psnew -->
- 複数の `.wgsl` は連結されて 1 モジュールとして扱われるため、分割・ディレクトリ分けは自由。ファイル名に制約は無い。連結は**パス名の辞書順**で行われる (モジュールスコープの宣言は順序非依存。順序が効くのはモジュールスコープ `var` の初期化だけ — `#define`/`#ifdef` は決して該当しない。プリプロセッサのフラグは条件式の評価より先にパック全体から回収されるため。詳しくは [プリプロセッサ](../api/preprocessor.md))。`.wgsl` 以外のファイル (README 等) は無視される。

<!-- @manifest -->
## ロードできる最小のマニフェスト

検証が要求するのは `apiVersion` と `name` だけ — オプションフィールドは、スキーマ上だけでなく実際にも省略できます。リファレンスの "Ultra" パックが納めているのは、きっちり 3 フィールド・64 バイトのマニフェストです:

```json
{ "apiVersion": 5, "name": "Ultra Preset", "author": "Bloxd" }
```

`description` なし (設定 UI は追加情報を何も表示しないだけ)、`keepCircleShadows` もなし — そのため、エンティティの太陽影を落とすゲームでは、パックが `bloxdShadow()` を使うことでエンジンがプレイヤーとモブの足元の円形影を外します。それはこのパックが狙っている見た目そのものです ([影](../guides/shadows.md))。省いたフィールドすべては「そのデフォルト挙動を受け入れる」という宣言です。最小マニフェストは意思表示であって、手抜きではありません。

<!-- @stack -->
**リファレンスの順序で見る、不透明度スタックの全容。** 上のリストは水深コアだけを示しています。出荷版の `bloxdLiquidSurface` は、1 つの場所で 5 つの項を — 機能ごとに 1 つずつ — 積み上げます: 水深ボディ (`SHALLOW_ALPHA`→`DEEP_ALPHA`、厚さで) → 均一なグレージングミックス → `SPARKLES` 時、固定テクセルは不透明度を**加算** (`+ glint.x · TEXEL_GLINT · TEXEL_GLINT_ALPHA` — 光るテクセルは、下に貼られたデカルではなく、表面*の上*に乗った光として読まれる。W8) → `BLOXD_SCENE_DEPTH` 時、岸の泡は**max** (`max(alpha, foam · FOAM_OPACITY)` — 泡は決して透けない。W11) → その後でようやく strict の下限とクランプ。足してから max、ネストした mix は使わない — 各機能はちょうど 1 項だけ寄与し、他に触れずに切り替えられます。

<!-- @rownew -->
| `TEXEL_GLINT_SHARE` / `TEXEL_GLINT_FOCUS` / `TEXEL_GLINT_ALPHA` | 0.3 / 450 / 0.6 | 0.15–0.5 / 300–700 / 0.3–0.8 | まばらに光るテクセル / その幅 / それが加える不透明度 |