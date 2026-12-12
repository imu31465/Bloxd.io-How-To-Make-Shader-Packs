# 関数

> 対象API: 5 · 種別: 技術資料

ヘッダーが提供する全関数を掲載します。テクスチャAPI (`bloxdTexel` / `bloxdTextureSize` / `bloxdTexelNeighbourhood` / `bloxdTextureId*`) は [テクスチャAPI](texture-api.md) で、特殊関数 `bloxdOpaqueBehind` も含めて個別に詳説します。

## フレーム関数 (フレーム全体で同じ値を返す)

ヘッダー自身の注記: *"These functions return the same value for the entire frame."* uniform `bloxdPackInputs` 経由で読まれるため、vertex フックからもモジュールスコープ関数からも呼べます。

### bloxdEyePosition

```wgsl
fn bloxdEyePosition() -> vec3f
```

- **戻り値**: カメラのレンダー座標
- **使用可能なフック**: 全フック + モジュールスコープ関数
- **用途**: 視線ベクトル (`normalize(l.position - bloxdEyePosition())`)、リムライト、距離計算

### bloxdRenderOffset

```wgsl
fn bloxdRenderOffset() -> vec3i
```

- **戻り値**: 整数ブロック単位のオフセット。**レンダー座標 + このオフセット = ワールド座標**
- **意味**: プレイヤーの移動とともに変化する。レンダー座標を 0 近傍に保つための仕組み
- **用途**: `bloxdWorldPosition()` が内部で使用

### bloxdSunDirection

```wgsl
fn bloxdSunDirection() -> vec3f
```
- **戻り値**: ワールド方位で太陽を指す単位ベクトル。**ワールドに太陽がない場合はゼロベクトル**。
- **重要な事実**:
  - この関数がゼロ以外のベクトルを返す場合、月の方向は `-bloxdSunDirection()` です。ゼロを返す場合、月の実際の方向は分かりません。
  - **ゼロベクトルを `normalize` に渡さないこと**。`dot(d, d) < 1e-8` で判定し、必要なら固定方向へフォールバックします。
  - エンジン自体は自動の昼夜サイクルを提供しません。既定の Earth sky では太陽は `(−0.56, 0.81, −0.18)` 付近 (高度約54°) に固定されています。ワールド側で `inclination` を更新すれば、独自の昼夜サイクルを実装して太陽と月の方向を変化させられます。
- **用途**: 色温度、光源方向、太陽の有無の判定、環境光による月光表現。

### bloxdShadowDirection

```wgsl
fn bloxdShadowDirection() -> vec3f
```

- **戻り値**: `bloxdShadow` の影を落とす光の進行方向の単位ベクトル (ワールド方位)。昼は太陽 (またはスカイボックス)、夜は月の方向。**決して上向きにはならない** (太陽が地平線上にあるときは 0)
- **用途**: 影と光の方向をそろえたライティング、[影の表現](../guides/shadows.md)

### bloxdSeconds

```wgsl
fn bloxdSeconds() -> f32
```

- **戻り値**: ページが読み込まれてからの経過秒
- **精度**: f32 のため最初の4.5時間はサブミリ秒精度
- **用途**: アニメーション。周期タイマーは `bloxdSeconds() % period` で作る
- **注意**: v2 の `bloxdTime()` (3600秒で折り返す) とは異なり折り返さない

### bloxdLit

```wgsl
// Whether block and sky lighting is on. When it's off, BloxdLightIn's
// blockLight and heldLight are 0, and its skyLight and light colours are 1.
fn bloxdLit() -> bool
```

- **戻り値**: ブロック光と天空光のライティングが有効かどうか
- **v5 の追加**: v4 の `#ifdef BLOXD_LIGHTING` (コンパイル時分岐) を置き換える実行時判定
- **無効時の保証** (ヘッダー注記): `blockLight` と `heldLight` は 0、`skyLight` と光の色 (`ambientLightColour` / `skyLightColour`) は 1
- **用途**: ライティング系コードのゲート:

```wgsl
fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    if (!bloxdLit()) { return bloxdDefaultLight(surface, light); }
    var out = bloxdDefaultLight(surface, light);
    // ... ライティングが有効なときの処理
    return out;
}
```

`BLOXD_LIGHTING` を使うと *"BLOXD_LIGHTING was removed in apiVersion 5; test bloxdLit() in code instead."* が出ます。

## 座標変換

### bloxdWorldPosition

```wgsl
// Convert a render position to a world position, with possible f32 inaccuracy.
fn bloxdWorldPosition(position: vec3f) -> vec3f
```

- **引数**: レンダー座標
- **戻り値**: ワールド座標 (`position + vec3f(bloxdRenderOffset())`)
- **注意**: f32 の精度限界があるため、遠くの座標では誤差が出うる (ヘッダー注記: *"with possible f32 inaccuracy"*)

### `bloxdFragmentBlockPosition`

```wgsl
fn bloxdFragmentBlockPosition(position: vec3f, normal: vec3f) -> vec3i
```

この関数は**ドキュメントされたヘッダーにはもう含まれません** (v4 までは含まれていた) が、エンジンは今も受け入れ、定義も注入し続けています:

- **バリデータ**: 生きたシグネチャ表にまだ載っているため、名前検証は全フック (Vertex フックを含む) で通る
- **ランタイム**: コードジェネレーターは地形/液体モジュールとモデル両プログラムに今も定義を注入する — 地形/液体は `vec3i(floor(position - normal * 0.5)) + bloxdRenderOffset()`、モデルは 1/64 ブロックオフセットで設置済みブロックモデルはセルにスナップする変種
- **注意**: 非公開の内部関数なので、将来のバージョンで予告なく消える可能性がある — 連続値には `bloxdWorldPosition()`、「どのブロックか」には `flags` を使うこと (ヘッダーからの除外の経緯: [バージョン履歴: v5](../history/v5.md))

v4 向けに書いて呼び出しているパックはそのまま動きます。新規コードでは採用しないでください。

## デフォルト関数 (エンジンの既定挙動)

### bloxdDefaultVertex

```wgsl
fn bloxdDefaultVertex(vertex: BloxdVertexIn) -> BloxdVertex
// 実装: return BloxdVertex(vertex.position);
```

### bloxdDefaultSurface

```wgsl
fn bloxdDefaultSurface(surface: BloxdSurfaceIn) -> BloxdSurface
```

`colour` を通し、`enchantColour` / `overlayColour` を無変更でパススルーし、`emission` はゼロにします (`BLOXD_ALPHA` バリアントでは `alpha` も通す)。**出力構造体の構築はこの関数経由でのみ行えます。**

### bloxdDefaultLight

```wgsl
fn bloxdDefaultLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight
// 実装:
//   let lit = bloxdLitColour(surface, light);
//   return BloxdLight(bloxdApplyFog(lit + surface.emission, light));
```

文字通り «エンジンのレシピを適用し、emission 加算の結果にフォグをかける»。

### bloxdDefaultSkyLight

```wgsl
fn bloxdDefaultSkyLight(sky: BloxdSkyIn) -> BloxdSky
```

`sky.position` での地球空の色を、ゲームの空設定 (`luminance` から `tint` まで) からエンジンと同じように計算して返します。空を自作するときは、この戻り値から出発して色を上書きするのが安全です ([シェーダーフック: Sky](hooks.md#sky-フック-bloxdskylight))。

## ライティングレシピ関数

v4 作者が手で再導出し続けてきたエンジン自身のライティングが、呼び出し可能な WGSL として文書化されました。各関数の解説と処理フロー図は [ライティング](lighting.md) を参照。

| 関数 | シグネチャ | 役割 |
|---|---|---|
| `bloxdShading` | `(light: BloxdLightIn) -> vec3f` | 面の材質と角度がどう光るか (Lambert × diffuse + emissive + ambient、0〜1にクランプ) |
| `bloxdWorldLight` | `(light: BloxdLightIn) -> vec3f` | このフラグメントのワールドの光 (block/sky/held の最明値、`ambientLightColour` を下限に) |
| `bloxdLitColour` | `(surface: BloxdSurface, light: BloxdLightIn) -> vec3f` | エンジンと同じ順序で照らされた面の色 (emission とフォグの前) |
| `bloxdApplyFog` | `(colour: vec3f, light: BloxdLightIn) -> vec3f` | このフラグメントのフォグを色に適用 (`mix(colour, fogColour, fogAlpha)`) |

## シャドウ関数

`API v5` では、エンジンの太陽・月シャドウシステムを利用できます。ブロック・プレイヤー・モブ・アイテムが落とす投影影は太陽に追従します。この3関数 (`bloxdShadow` / `bloxdAirShadow` / `bloxdAirShadowSteps`) は**各パックのコンパイル済みモジュールに注入**され（`bloxdFragmentBlockPosition` と同様）、バリデータの関数表に登録されていますが、可読ヘッダー本文には含まれません。

### bloxdShadow

```wgsl
fn bloxdShadow() -> f32
```

- **戻り値**: このフラグメントに届く太陽光または月光 — **影の中で 0、照っていれば 1** — *API v5 の追加*
- 何が影を落とすか: **ブロック・プレイヤー・モブ・アイテム** (一人称視点の手持ちアイテムは意図的に除外 — 体が回ると自分が自分に影を落とすため)
- 挙動 (バリデータの説明から逐語):
  - 太陽・月の沈み込みや、面が光から背くにつれて 0 へフェード
  - **`flags.emissive` の面では 1** (自ら光る面に影はない)
  - 光は `bloxdShadowDirection()` に沿って進むため、太陽のない空の下でも影は出る
- **呼び出し可能**: surface / light フック
- レシピ: `let sun = mix(shadowColour, litColour, bloxdShadow());` — [影の表現](../guides/shadows.md) を参照

### bloxdAirShadow

```wgsl
fn bloxdAirShadow(t: f32) -> f32
```

- **戻り値**: `bloxdShadow()` と同様だが、**カメラ (t = 0) とこのフラグメント (t = 1) の間の点**で評価 — *API v5 の追加* — 光のシャフト (god ray) 用
- 特徴 (バリデータの説明から逐語):
  - **ブロックのみが落とす** (プレイヤー・モブは落とさない)、**ブロック単位にぼかされる**
  - `t` は 0〜1 にクランプ
- レシピ: 視線に沿って複数の `t` をサンプルして累積 — [影の表現](../guides/shadows.md)

### bloxdAirShadowSteps

```wgsl
fn bloxdAirShadowSteps(offset: f32, count: u32) -> f32
```

- **戻り値**: `bloxdAirShadow((i + offset) / count)` の `i = 0 〜 count - 1` の平均を**1回の呼び出しで** — 光のシャフト用の簡易版
- 引数のクランプ (バリデータの説明から逐語): `offset` は 0〜1、`count` は 1〜2²⁴
- **呼び出し可能**: surface / light フック
- レシピ: 視線を `count` 等分して `bloxdAirShadowSteps` 1回で済ませる — 複数の `bloxdAirShadow` 呼び出しより簡潔

## 空・雲・ノイズ

### bloxdSky

```wgsl
fn bloxdSky(direction: vec3f) -> vec3f
```

- **戻り値**: その方向の空の色 — 反射などに使える。地球空のゲームでは `bloxdSkyLight` が返す色、スカイボックスのゲームではスカイボックスの色。地球空の小さな太陽円盤を含みますが、空の上に描画される太陽・月・星・フォグは含みません (UI プレビューでは昼の単色)
- **注意**: `bloxdSkyLight` が `discard` する場所では、呼び出し側も `discard` します
- **呼び出し可能**: surface / light フック (**`bloxdSkyLight` 自身を除く**) と、それらが呼ぶ関数

### bloxdSetCloudCover

```wgsl
fn bloxdSetCloudCover(cover: f32)
```

- **意味**: この空ピクセルが雲で覆われる割合を 0 (晴れ・既定) 〜 1 で設定。**最後の呼び出しが有効**。星・太陽・月は残された晴れ部分にだけ表示されます
- **呼び出し可能**: Sky フックのみ (`bloxdSky` 経由では何もしません)
- **レシピ**: [代替太陽の裏に隠す方法](../recipes/sky.md)、[太陽を従わせる雲](../recipes/clouds.md)

### ノイズ関数 (8種)

ヘッダーはノイズテクスチャ (`bloxdNoiseTexture` / `bloxdNoiseSampler` — エンジンがバインド) を読むノイズ関数を提供します。すべてのフックとモジュールスコープ関数から呼べます:

| 関数 | シグネチャ | 特徴 |
|---|---|---|
| `bloxdValueNoise2d` | `(p: vec2f) -> vec4f` | 滑らかなバリューノイズ。独立4チャンネル (各 0〜1)。x・y とも 256 ごとに反復 |
| `bloxdValueNoise2dLattice` | `(point: vec2i) -> vec4f` | 整数座標での乱数値 (256 レベル)。安いハッシュとして使える。256 ごとに反復 |
| `bloxdValueNoise3d` | `(p: vec3f) -> vec4f` | 3D バリューノイズ。xyz とも 256 ごとに反復 |
| `bloxdValueNoise2dSlope` | `(p: vec2f) -> vec3f` | `bloxdValueNoise2d(p).x` とその傾き (d/dx, d/dy) を 1 回の読み取りで |
| `bloxdGradientNoise2d` | `(p: vec2f) -> f32` | シンプレックス (グラジエント) ノイズ。0.5 を中心に 0〜1。約 209 の斜め方向で反復 |
| `bloxdGradientNoise2dPeriodic` | `(p: vec2f, period: vec2f, seed: vec2i) -> vec2f` | period (両方 > 0) ごとにタイルする 2D シンプレックス。独立2チャンネル。継ぎ目のないループに |
| `bloxdGradientNoise3d` | `(p: vec3f) -> f32` | 3D シンプレックス。最短約 34 の斜め方向で反復 |
| `bloxdGradientNoise4d` | `(p: vec4f) -> f32` | 4D シンプレックス。時間を z・w の円に載せた継ぎ目のない 2D ループに |

### 雲テクスチャの読み取り (3種)

`bloxdCloudTexture` フックで定義した雲テクスチャを読みます (定義がないと使えません):

| 関数 | シグネチャ | 役割 |
|---|---|---|
| `bloxdCloudTexel` | `(texel: vec2i) -> f32` | そのテクセルの雲テクスチャの値 (ラップあり) |
| `bloxdCloudSignedDistance` | `(texel: vec2i) -> f32` | テクセルから最も近い「別種」テクセルまでの符号付き距離 (テクセル単位、±16 で頭打ち) |
| `bloxdCloudSignedDistanceAhead` | `(texel: vec2i, direction: vec2f) -> f32` | `bloxdCloudSignedDistance` の前方のみを数える版 — その方向へのマーチで次の `|r| - 1` ステップを省略できる |

これらすべての実践レシピ (焼き込み、空の描画、地上の影) は[雲のレシピ](../recipes/clouds.md)にあります。

## 特殊関数

### bloxdOpaqueBehind

```wgsl
fn bloxdOpaqueBehind() -> BloxdOpaqueBehind
```

- **戻り値**: `BloxdOpaqueBehind` (`hit: bool`、`position: vec3f`、`distance: f32`)
- **使用可能なフック**: Surface / Light のみ (深度テクスチャが FRAGMENT 専用のため)
- **ガード**: `#ifdef BLOXD_SCENE_DEPTH` で囲む (Liquid バリアントでのみ定義)
- **意味**: このフラグメントの奥にある不透明な面 (水越しの地形)。空 (何もない) では `hit == false`
- **v2 からの改名**: `found` → `hit`
- **詳説**: [バージョン履歴: v3](../history/v3.md) の "bloxdOpaqueBehind: 正確な実装" と [エンジン内部](../internals/rendering-pipeline.md)

## 関連

- ライティング関数の使い方と処理順序 → [ライティング](lighting.md)
- テクスチャ関数 → [テクスチャAPI](texture-api.md)
- uniform `bloxdPackInputs` のレイアウト → [パック形式](pack-format.md)
