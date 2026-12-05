# パックの設計

> 対象API: 5 · 種別: 技術資料

*大きな*シェーダーパックがどうまとまっているか: 機能スイッチ、ソース分割、共有関数、surface→light の受け渡し、そして各選択のコスト。『Ultra』リファレンスパック (`preset_ultra`) — 本物のシャドウ、グリントする水と氷、岸の泡、3D の雲を備えたフル機能のパック — の構造から書かれていますが、パターン自体は、コード数画面を超えるあらゆるパックに当てはまります。

## 1 つのパック、1 つのファイル、多数のソース

ローダーが読むのは zip 内の**すべての `.wgsl` ファイル** (と `pack.json`) で、それらを**パス順**に 1 つのモジュールへ連結します — `#include` も特別扱いのエントリファイルもありません。`pack.wgsl` はエントリの*慣習名*にすぎず (エンジン自身のデフォルトパックがこの名前を使っています)、ローダーは何の特別扱いもしません。リファレンス自身の zip では、パス順によって `light.wgsl` と `water.wgsl` の間の 6 番目に置かれます。それでも壊れない理由は 2 つ: WGSL のモジュールスコープ宣言は順序非依存であること、そして**プリプロセッサのフラグはパック全体に効く**こと — すべての `#define` は、どの `#ifdef` が評価されるよりも前に全ファイルから回収されるため、`light.wgsl` は、辞書順で先に来るにもかかわらず `pack.wgsl` が定義する `#ifdef SHADOWS` を検査できます ([プリプロセッサ](../api/preprocessor.md))。順序が意味を持つのは、モジュールスコープ `var` の初期化だけです ([パック構造](../getting-started/pack-structure.md))。

```
pack.wgsl        機能スイッチ (#define)、調整用定数、フック
common.wgsl      ハッシュ、softClip、太陽/golden ヘルパー — 数学のみ
waves.wgsl       水面: 波列、レイヤー、法線、波紋
water.wgsl       水のシェーディング: 空のミラー、グリント、泡、深さ
foam.wgsl        岸の泡 (水の背後のジオメトリ)
ice.wgsl         氷マテリアル: 面ライティング、グリント、ホワイトニング
light.wgsl       ライティングパイプライン: シャドウ、ブロック光、グレード
clouds.wgsl      クラウドの焼き込み + 空のマーチ
```

**責務の分割。** 数学は `common` に。1 ファイルに 1 つの*マテリアル*。すべてのマテリアルが呼ぶライティングパイプラインは `light` に。ジオメトリに依存しない大気は `clouds` に。そして、エンジンが意見を持つ唯一のコードであるフックは `pack` に。関数が 2 つのマテリアルから使われたら、1 段下のレイヤーへ移動します。見返りは差分の取りやすさと再利用です: 氷のグリントと水のグリントは、どちらのマテリアルも互いの存在を知らずに `hashCell` と `hourCycle` を共有します。

ビルドステップは単純で見えるものに保ってください (スクリプト内の `cat` 1 回、あるいはエディタのエクスポート機能)。1 コマンドでソースから再組み立てできないパックは、1 週間のうちにソースから乖離します。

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

## 機能スイッチ: 自分の `#define` を持つ

リファレンスのパックは 6 つのスイッチで始まります:

```wgsl
// Switches: put // before one to turn it off, or remove it to turn it on.
#define SHADOWS        // Real shadows, not shade under cover
#define SCENE_DEPTH    // Water deepens over its floor, with shore foam
#define SPARKLES       // Glitter in water's glint, and texels that catch light
#define RINGS          // Rings spreading on water
#define ICE_GLINTS     // Ice texels glint now and then
#define CLOUDS         // Clouds as blocks in the sky
```

下流のすべてがこれをガードします: 波紋の関数*と*波紋の定数*と*法線の波紋項を、`#ifdef RINGS` で囲む、というように。ポイントは**機能単位の除去**です。1 行をコメントアウトすると、その機能全体 — コード、定数、コスト — が、コンパイル後のパックの全バリアントから消えます。

採用する前に細則を読んでください:

- これらは**作成用スイッチ**であって、実行時オプションではありません。組み合わせごとに別のパックにコンパイルされ、出荷されるパックではすべて固定です。エンジン自身のマクロ (`BLOXD_STRICT` / `BLOXD_ALPHA` / `BLOXD_SCENE_DEPTH`) が実行時のバリアントシステムで、あなたのスイッチはその*内側*にネストします ([プリプロセッサ](../api/preprocessor.md))。
- *加算項*しか除去しないスイッチは、ほぼ見栄え上のしつけです — デッドコードはどうせコンパイラが除去します。意味のあるスイッチは、**ループとテクスチャ読み出し** (波紋のノイズループ、シャドウ API) やフック全体 (CLOUDS は `bloxdSkyLight` を完全に外し、既定の空に戻す) を除去するものです。
- スイッチの背後の定数もガードが必要です (`#ifdef RINGS const RING_STRENGTH ... #endif`) — スイッチをオフにした瞬間、バリデータは未使用だが未定義の参照を拒否します。ときどき、全部オフでパックをテストコンパイルしてください。全部オンでしかコンパイルできないパックにスイッチはなく、飾りだけがあります。

## surface → light の受け渡し

パイプラインは、**surface フックをシェーダー途中に、light フックを最後に、同じフラグメントで**呼びます ([フック呼び出しの内部](../internals/hook-invocation.md))。そのため「surface が学んだこと、light に必要なこと」の伝達路として、モジュールスコープの `var<private>` が自然になります:

```wgsl
#define SPARKLES   // (the pack's own feature switch, defined in pack.wgsl)

// What the surface hook leaves the light hook.
struct PackWaterLayers {
    waves: vec3f,
    rough: f32,
    drift: vec3f,
    chop: vec3f,
}
struct PackWaterSurface {
    layers: PackWaterLayers,
    rippled: vec3f,   // the normal, tilted by the layers
    thickness: f32,   // of the water the eye looks through
    foam: f32,        // with BLOXD_SCENE_DEPTH, else 0
#ifdef SPARKLES
    glint: vec2f,     // texelGlint()
#else
    sheen: f32,       // sheenTowards()
#endif
}
var<private> packWater: PackWaterSurface;
```

安全に保つ規則:

- **ゼロ初期化は保証される。** `var<private>` はゼロで始まります。surface フックがない、または早期リターンするバリアントは、ゴミではなく健全なゼロを読みます。
- **早期 return の前に書く。** 理由は 2 つ: 自分の light フックが前のフラグメントの値を読むべきではないこと、そして — より鋭い理由として — **導関数は隣接ピクセルの値を読む**こと。ヘルパー起動が `bloxdOpaqueBehind()` ベースの値を計算する行の前に早期退出すると、クアッド共有の `dpdx`/`dpdy` は毒になります ([水のレシピ](../recipes/water.md) W11 に全容があります)。
- **条件付きフィールドはエンジンのパターンの鏡。** 自分の構造体内の `#ifdef` は、`BloxdSurface.alpha` が存在する仕組みそのものです。機能オフのバリアントをコンパイル可能に保ちます。
- **これはメモリではなく、フラグメント単位の状態。** フラグメント間、描画間、フレーム間で何も生き残りません。*頂点*フックでもフラグメント単位のデータが必要なら — それは別の起動です。再計算してください。

同じ仕組みは、API が渡さないデータも運びます: `bloxdOpaqueBehind()` はどちらのフックからも呼べますが、*再構成された背後面の法線* (導関数のトリック) は surface フックで 1 回だけ計算され、引き渡されます。

## 1 つのライティングパイプライン、多数のマテリアル

リファレンスの light フックは、1 つのパイプラインの上の薄いアダプタ 3 枚です:

```wgsl
// The pipeline's shared analysis (Lighting recipes L4): day, sunlit,
// block light and the composed world light, computed once per fragment.
struct PackLighting {
    day: f32,
    sunlit: f32,
    block: vec3f,
    world: vec3f,
}
fn pack_lighting(light: BloxdLightIn) -> PackLighting {
    let day = smoothstep(0.35, 0.85,
        dot(light.skyLightColour, vec3f(0.2126, 0.7152, 0.0722)));
    return PackLighting(day, 1.0, vec3f(0.0), vec3f(1.0));
}

// The hooks are thin adapters over it.
fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(surface, light);
    let lit = pack_lighting(light);          // once per fragment
    var colour: vec3f;
    if (light.textureId == bloxdTextureIdIce) {
        colour = surface.colour * lit.world; // (material branch: ice)
    } else {
        colour = surface.colour * lit.world; // (the solid path)
    }
    out.colour = bloxdApplyFog(colour, light);
    return out;
}

fn bloxdModelLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    // Models: the same solid path.
    var out = bloxdDefaultLight(surface, light);
    let lit = pack_lighting(light);
    out.colour = bloxdApplyFog(surface.colour * lit.world, light);
    return out;
}
```

マテリアルの分岐点は `textureId` (terrain のみ — モデル面は 0 を運ぶ) か `flags` (`surface.flags.emissive` は溶岩と発光ブロックを水の経路から完全に外へ振る) です。マテリアルに依存しないすべて — 昼夜、シャドウ、ブロック光、グレード、フォグ — はパイプラインに宿り、マテリアル固有のすべては `(surface, light, lit) -> vec3f` という同じ形の関数の背後に宿ります。

**メモが要点。** `pack_lighting(light)` は (`day`, `sunlit`, `block`, `world` からなる) 構造体を返し、氷・水・地形がすべて消費します。`bloxdShadow()` はフラグメントごとに、その中でちょうど 1 回だけ読まれます。構造体がなければ、パックは昼夜をフラグメントごとに 3 回再導出し、シャドウマップを 3 回読むことになります。

## 調整表としての定数

リファレンスの `pack.wgsl` は 3 分の 1 が定数で、それぞれに、何をするかを述べた行コメントと (自明でない場合) おおよその範囲が付いています:

```wgsl
const WHITECAP_STRENGTH = 0.08;         // On tall, rough crests.
const CREST_GLOW_STRENGTH = 0.5;        // Sunlight through wave tops.
const DRIFT_FOAM_STRENGTH = 0.32;
const FOAM_WIDTH = 0.7;                 // Blocks out from the shore,
const FOAM_SOLID = 0.45;                // solid this share, then fading.
```

これらは**そのパックの較正値**であって標準値ではない、と扱ってください。そのパックの空色、波の高さ、グレードに対して調整された値です。技法を持ち上げるときは*構造*を持ち上げ、数値は自分の空とグレードに対して再調整してください — [水](../recipes/water.md)・[氷](../recipes/ice.md)・[雲](../recipes/clouds.md)のレシピがまさにこのために、各定数を作動範囲つきで列挙しています。定数表を正直に保つ 2 つのしつけ:

- **1 つの定数、1 つの意味。** `WIND_STRENGTH` が波紋とドリフト泡*と*空のヘイズをスケールするなら、風の調整は空の再調整を意味します。直交するつまみは直交させたままにするか、その結合を文書化してください。
- **派生定数は、派生が見えるように。** `SHADE_COLOUR = vec3f(...) / (SUN_TINT * 1.25)` は、太陽のティントとの関係を明示しています。そこにマジックナンバーを置くと、太陽を再調整したとき黙って壊れます。

## 大きなパックでの strict / allow

バリアント行列 ([プリプロセッサ](../api/preprocessor.md)) により、1 つのパックは 8 通りにコンパイルされます。この形のパックでの実践は:

- **頂点フック**: 一切ありません (リファレンスは波をジオメトリではなく法線に移します) — 一番厳しい規則を「参加しない」ことで満たしています。
- **`BLOXD_ALPHA`**: alpha を書くのは liquid の surface フックだけです。strict の下限をガードします: `#ifdef BLOXD_STRICT alpha = max(alpha, surface.alpha)` — strict ゲームでは、エンジンより透けやすい水にはなりません。
- **`BLOXD_SCENE_DEPTH`**: すべての `bloxdOpaqueBehind()` 呼び出しと、それに依存する泡は、`#ifdef BLOXD_SCENE_DEPTH` の背後に `#else` 経路 (想定深度、泡なし) 付きで置かれます — terrain 側のバリアントが同じソースでコンパイルできます。
- **機能スイッチはバリアントマクロと合成できる。** `#ifdef BLOXD_ALPHA` の内側の `#ifdef SPARKLES` は問題ありません。できないのは、バリアントマクロをテストして、文書化されたフィールド可視性の事実を超えた*振る舞いを決める*ことです。マクロが語るのはどのフィールドが存在するかであって、どのゲームにいるかではありません。

## 各機能のコスト

ここに計測値はありません — FPS が落ちたときにまずどこへ手を伸ばすかを導く、コストの*形*です (方法は[パフォーマンス](performance.md)を参照):

| 機能 | フラグメントあたりのコスト | 注記 |
|---|---|---|
| ライティングパイプライン (L 節) | ルーマ内積 ~2 回、`pow` チェーン、シャドウ読み出し 1 回 | *すべての*フラグメントで走る — 床のコスト |
| 水のレイヤー | ノイズ勾配 4–6 回 (ハッシュ 16–24 個)、正弦 6 回 | テクスチャ読み出しなし。追加要素は距離ゲートを |
| テクセルグリント / スパークル | PCG3D 1 回 + 値ノイズ 1–2 回、氷のみ / 水の上面 | 2 番目のハッシュは点灯テクセルのみ |
| 岸の泡 | ジオメトリ計算 + PCG3D 2 回 | 水面下で `behind.hit` のある場所のみ |
| 波紋 | ループ内のノイズ勾配 3 回 | 一番削りやすい水の機能 |
| 雲のマーチ | *空*ピクセルあたり符号付き距離読み出し 2–4 回 | skip-ahead が重荷を担う |
| クラウドの焼き込み | 1 回だけ、フレーム経路の外 | 遠慮なく使う |

あらゆるマイクロ最適化より大きい、2 つの構造的な勝ち: `fogAlpha` の早期リターン (フォグが勝ったら液体のシェーディングをすべてスキップ — 実質無料の地平線の水) と、`bloxdSetCloudCover` は Sky フックからのみ呼ぶこと (他のフックでは no-op なので、他のフックの時間をその計算に浪費しない)。

## パックを育てるチェックリスト

1. フックから外向きに始める: まずデフォルト、効果 1 つ、計測。
2. 2 番目のマテリアルが昼夜を求めた瞬間に `pack_lighting()` を導入する。
3. 機能ごとに、その定数と一緒に機能スイッチを追加し、オフでテストコンパイルする。
4. 2 回使われた関数は共有レイヤーへ移す。定数は、それが調整する対象の名前で命名する。
5. 単一ファイルへの組み立ては 1 コマンドを保つ。配布前に、出荷ファイルが全 8 バリアントでコンパイルすることを確認する ([実機テストのチェックリスト](testing.md))。

## 関連

- [シェーダーフック](../api/hooks.md) · [プリプロセッサ](../api/preprocessor.md) · [フック呼び出しの内部](../internals/hook-invocation.md)
- [水のレシピ](../recipes/water.md) — 文脈としての受け渡しと導関数の規則
- [パフォーマンス](performance.md) · [実機テストのチェックリスト](testing.md)
