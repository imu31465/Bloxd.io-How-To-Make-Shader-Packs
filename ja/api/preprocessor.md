# プリプロセッサ

> 対象API: 5 · 検証状況: Analyzed (ライブバリデータから復元)

条件付きコンパイルに使えるのは `#define 名前` (値なし) / `#ifdef` / `#ifndef` / `#else` / `#endif` のみです。`#` は行の先頭に置きます (関数の中でも可)。フラグ名の照合は大小文字を区別しません。`#ifdef` に誤った名前を書くと、エラー文言が正式一覧を表示します。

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

## 定義されるマクロ (3種)

| マクロ | 定義される条件 | 主な用途 |
|---|---|---|
| `BLOXD_STRICT` | strict ゲームのバリアント (strict.terrain / strict.liquid / strict.model) | `#ifndef BLOXD_STRICT` として vertex フック全体と `discard` を囲む |
| `BLOXD_ALPHA` | `BloxdSurface.alpha` が存在するバリアント — 全 liquid + 非 strict の terrain / model | `alpha` を触るコードを囲む |
| `BLOXD_SCENE_DEPTH` | 全 liquid バリアント | `bloxdOpaqueBehind()` の呼び出しを囲む |

## マクロ×バリアントの行列

| バリアント | `BLOXD_STRICT` | `BLOXD_ALPHA` | `BLOXD_SCENE_DEPTH` |
|---|---|---|---|
| `allow.terrain` | – | ✓ | – |
| `allow.liquid` | – | ✓ | ✓ |
| `allow.model` | – | ✓ | – |
| `allow.sky` | – | ✓ | – |
| `strict.terrain` | ✓ | – | – |
| `strict.liquid` | ✓ | ✓ | ✓ |
| `strict.model` | ✓ | – | – |
| `strict.sky` | ✓ | – | – |

地形 / 液体 / モデル / 空の違いは**マクロではなく別プログラム**です。`#ifdef BLOXD_TERRAIN` のような分岐は書けません (そのようなマクロは存在しない)。

## 廃止されたマクロ

- **`BLOXD_LIGHTING`** — v5 で廃止。ライティング状態はコンパイル時ではなく実行時の [`bloxdLit()`](lighting.md#bloxdlit--ライティングのゲート) で判定します。使用すると検証時に専用メッセージが出ます:

> *"BLOXD_LIGHTING was removed in apiVersion 5; test bloxdLit() in code instead."*

v4 パックの移植パターン:

```wgsl
// v4 (v5 では検証失敗)
#ifdef BLOXD_LIGHTING
fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight { ... }
#endif

// v5 (移植済み)
fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    if (!bloxdLit()) { return bloxdDefaultLight(surface, light); }
    // ... ライティングが有効なときの処理
}
```

## 書き方の例

```wgsl
fn bloxdTerrainSurface(s: BloxdSurfaceIn) -> BloxdSurface {
    var out = bloxdDefaultSurface(s);
    out.colour = out.colour * vec3f(1.0, 0.9, 0.8);
    #ifdef BLOXD_ALPHA                          // terrain では allow の時だけ alpha がある
    out.alpha = s.alpha;
    #endif
    return out;
}

#ifndef BLOXD_STRICT                            // vertex は必ずこのガード付きで
fn bloxdTerrainVertex(v: BloxdVertexIn) -> BloxdVertex {
    var out = bloxdDefaultVertex(v);
    out.position.y += sin(bloxdSeconds()) * 0.05;
    return out;
}
#endif
```

## マクロが構造体の形を変える

条件付きフィールドはマクロと連動します:

- `#ifdef BLOXD_ALPHA` 内でのみ `BloxdSurface.alpha` が存在する
- `#ifdef BLOXD_SCENE_DEPTH` 内でのみ `bloxdOpaqueBehind()` が呼べる

詳細は [入出力構造体](structures.md#条件付きフィールドとマクロの関係) を参照。

## 関連

- バリアントの数と意味 → [Getting Started: バリアントとガード](../getting-started/variants.md)
- バリデータがマクロを検証する仕組み → [エンジン内部: Shader Validation](../internals/shader-validation.md)
