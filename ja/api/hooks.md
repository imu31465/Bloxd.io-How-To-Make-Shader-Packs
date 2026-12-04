# シェーダーフック

> 対象API: 5 · 検証状況: Verified

パックが定義できるフックは **10つ** です。4つの描画対象 (プログラム) のうち3つ (Terrain / Liquid / Model) は3つのパイプライン段階の組み合わせで、すべて任意定義です (未定義ならエンジンのデフォルト)。残る1つ Sky は単独のフックです。加えて、雲テクスチャを焼き込む専用フック `bloxdCloudTexture` があります (任意定義)。

## 10フック + 雲テクスチャ比較表

| フック | プログラム | 段階 | 引数 | 戻り値 | 実行条件 |
|---|---|---|---|---|---|
| `bloxdTerrainVertex` | Terrain | 頂点 | `BloxdVertexIn` | `BloxdVertex` | 頂点移動可 = allow バリアントのみ (**strict では定義そのものが禁止**) |
| `bloxdTerrainSurface` | Terrain | 表面 | `BloxdSurfaceIn` | `BloxdSurface` | 常に |
| `bloxdTerrainLight` | Terrain | 光 | `BloxdSurface`, `BloxdLightIn` | `BloxdLight` | 常に |
| `bloxdLiquidVertex` | Liquid | 頂点 | `BloxdVertexIn` | `BloxdVertex` | allow のみ (同上) |
| `bloxdLiquidSurface` | Liquid | 表面 | `BloxdSurfaceIn` | `BloxdSurface` | 常に |
| `bloxdLiquidLight` | Liquid | 光 | `BloxdSurface`, `BloxdLightIn` | `BloxdLight` | 常に |
| `bloxdModelVertex` | Model | 頂点 | `BloxdVertexIn` | `BloxdVertex` | allow のみ (同上) |
| `bloxdModelSurface` | Model | 表面 | `BloxdSurfaceIn` | `BloxdSurface` | 常に |
| `bloxdModelLight` | Model | 光 | `BloxdSurface`, `BloxdLightIn` | `BloxdLight` | 常に |
| `bloxdSkyLight` | Sky | 空 | `BloxdSkyIn` | `BloxdSky` | 常に |
| `bloxdCloudTexture` | (雲テクスチャ焼き込み) | — | `vec2i` | `f32` | 雲テクスチャ関数を使うなら必須 |

## 各プログラムが描くもの

| プログラム | 対象 | Liquid Hook がないときの水 |
|---|---|---|
| **Terrain** | 水とブロックモデル以外のすべてのブロック | — |
| **Liquid** | 水 | **Terrain Hook は実行されない** (水はデフォルト描画のまま) |
| **Model** | ブロックモデル (ハーフブロック・階段・草花・作物・クモの巣)、手に持った/ドロップ/投げられたアイテム、プレイヤー、モブ、NPC、防具、コスメティック | — |
| **Sky** | 地球空 (ほとんどのゲームで表示される空)。スカイボックス、および太陽・月・星は**フックの対象外** | — |

パックに Liquid Hook がない場合、水には **Terrain Hook も Liquid Hook も実行されません** (v4 以前の「liquid がなければ terrain が代行」する挙動は廃止)。

## 段階ごとの役割

- **Vertex** — 頂点位置の変更。`position` を動かす (草の揺れ、波など)。頂点移動は strict ゲームでパック全体を無効化するため、`#ifndef BLOXD_STRICT` ガードが必須
- **Surface** — 面のマテリアル出力。`colour` / `alpha` (条件付き) / `emission` / `enchantColour` / `overlayColour` を決める
- **Light** — 最終色。surface の出力と `BloxdLightIn` から最終的な色を計算する、フラグメントの最終段。戻り値がそのまま画面の色
- **Sky** — 空の色。`BloxdSkyIn` から空の色を計算する (詳細は下記)

## シグネチャ

型まで正確に一致させます (引数名は自由):

```wgsl
fn bloxdTerrainVertex(vertex: BloxdVertexIn) -> BloxdVertex {
    return bloxdDefaultVertex(vertex);
}

fn bloxdTerrainSurface(surface: BloxdSurfaceIn) -> BloxdSurface {
    return bloxdDefaultSurface(surface);
}

fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    return bloxdDefaultLight(surface, light);
}
// bloxdLiquid* / bloxdModel* も同じ引数型・戻り値型

fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    return bloxdDefaultSkyLight(sky);
}

fn bloxdCloudTexture(texel: vec2i) -> f32 {
    // 雲テクスチャを 1 テクセルずつ焼き込む (下記参照)
    return 0.0;
}
```

## Sky フック (`bloxdSkyLight`)

地球空 (大半のゲームの空) を描くときに呼ばれます。既定の地球空は `bloxdDefaultSkyLight(sky)` が返す通りで、ゲームの空設定 (`luminance` / `turbidity` / `rayleigh` / `tint` 等) から計算されます。空を自作するときはこの戻り値から出発して色を上書きします。

- **対象外**: スカイボックス (`gloomy` / `interstellar` / `space_*` 等)、太陽・月・星。これらはフックの後に描画され、`bloxdSetCloudCover` で空けた部分にだけ重ねて表示されます
- **フォグ・星・太陽・月の重なり**: フォグ → 星 → 太陽と月の順でフックの後に描画されます (`BloxdSkyIn` の各 opacity で確認できます)
- **反射としての空**: surface / light フックからは [`bloxdSky(direction)`](functions.md#bloxdsky) で任意の方向の空の色を読めます
- **レシピ**: [空・太陽・月](../recipes/sky.md) — `bloxdSetCloudCover` の裏にネイティブの天体を隠して代替を描く方法

## 雲テクスチャフック (`bloxdCloudTexture`)

`bloxdCloudTexel` / `bloxdCloudSignedDistance` / `bloxdCloudSignedDistanceAhead` を使うには、雲テクスチャを定義するこのフックが**必須**です。雲テクスチャは 512×512 (`bloxdCloudTextureSize`) で、1テクセルにつき1回、描画の外で一度だけ焼き込まれます (パターンを動かすには読み出すテクセルをオフセットします。継ぎ目を消すには、このフックが `bloxdCloudTextureSize` の周期で繰り返すように書きます)。

このフックの内部では**ノイズ関数は読めますが**、アクセサ (`bloxdTexel` 等)・導関数・`discard`・「フレーム全体で同じ値を返す関数」(`bloxdEyePosition` 等)・`bloxdWorldPosition` は使えません。

焼き込んで読み出すレシピ (積雲・巻雲・移動・地上の影) は[雲のレシピ](../recipes/clouds.md)にあります。

## 特殊関数の呼び出し制限

エンジンのバリデータは一部の関数に「どのフックから呼べるか」の制限を持ちます (違反すると専用の "reaches" 診断で検証に失敗します):

| 関数 | 呼び出し可能なフック | ガード |
|---|---|---|
| `bloxdTexel` | Surface / Light のみ | — |
| `bloxdTextureSize` | Surface / Light のみ | — |
| `bloxdTexelNeighbourhood` | Surface / Light のみ | — |
| `bloxdSky` | Surface / Light のみ (`bloxdSkyLight` を除く) | — |
| `bloxdOpaqueBehind` | Surface / Light のみ (Liquid バリアントで意味を持つ) | `#ifdef BLOXD_SCENE_DEPTH` |
| `bloxdSetCloudCover` | Sky フックのみ | — |

> `bloxdFragmentBlockPosition` はドキュメントされたヘッダーから外れましたが、エンジンは今も注入して受け入れています — [関数: bloxdFragmentBlockPosition](functions.md#bloxdfragmentblockposition) を参照。Vertex フックから呼べる唯一の特殊関数でした。新規コードでは「どのブロックか」に `flags` を使ってください。

## フォールバックとコード共有

- フックが未定義なら、その段階はエンジンのデフォルト (`bloxdDefaultVertex` / `bloxdDefaultSurface` / `bloxdDefaultLight` / `bloxdDefaultSkyLight` と同じ挙動)
- **複数フックで同じ処理を共有する**には、モジュールスコープの関数を定義して両方から呼ぶ (デフォルトパックテンプレートのコメントがまさにこれを説明している):

```wgsl
fn sharedSurface(s: BloxdSurfaceIn) -> BloxdSurface {
    var out = bloxdDefaultSurface(s);
    out.colour *= vec3f(1.02);
    return out;
}

fn bloxdTerrainSurface(surface: BloxdSurfaceIn) -> BloxdSurface {
    return sharedSurface(surface);
}

fn bloxdModelSurface(surface: BloxdSurfaceIn) -> BloxdSurface {
    return sharedSurface(surface);
}
```

## 関連

- 10フック + 雲テクスチャを同梱した公式デフォルトテンプレート → [Getting Started: シェーダーフック](../getting-started/hooks.md)
- 各構造体の全フィールド → [入出力構造体](structures.md)
- ノイズ関数と雲テクスチャの読み取り → [関数](functions.md)
- フック呼び出しの内部処理 → [エンジン内部: Hook Invocation](../internals/hook-invocation.md)
