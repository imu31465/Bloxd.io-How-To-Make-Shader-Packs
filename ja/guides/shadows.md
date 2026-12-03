# 影の表現

> 対象API: 5 · 種別: 技術資料

影の作り方には2つの時代があります。v4 からどのビルドでも動く古典的な `skyLight` レシピと、API v5 で追加された**本物の太陽・月の影** (`bloxdShadow()`) です。現行ビルド向けの新しいパックでは、本物の方を優先してください。

## できること / できないこと (API v5)

| 効果 | 可能? | 手段 |
|---|---|---|
| 太陽・月に追従する本物の影 (ブロック・プレイヤー・モブ・アイテム) | ◎ | `bloxdShadow()` — [本物のシャドウAPI](#本物のシャドウapi-api-v5) |
| 空気中の光の筋・god rays | ◎ | 視線に沿ってサンプリングする `bloxdAirShadow(t)`、または 1 回の呼び出しで多数のサンプルを平均する `bloxdAirShadowSteps(offset, count)` (`offset` は 0–1、`count` は 1–2²⁴ にクランプ) |
| 独自の計算に使える、太陽精度の陰影方向 | ◎ | `bloxdShadowDirection()` |
| 本物の影と従来の円形影の併存 | ◎ | `pack.json` → `"keepCircleShadows": true` |
| シャドウAPIなしで木陰・屋根下を暗くする (古いビルド) | ◎ | `skyLight` のリフト逆変換 + しきい値カット (下記) |
| ブロック編集への影の即時追従 | ◎ | どちらの方式も即座に再計算される — 自動 |
| 影側を寒色・日光側を暖色に彩る | ◎ | `bloxdShadow()` で混ぜる2色シフト |
| シャドウマップの深度アクセス / 独自の影生成 | ✕ | エンジンのシャドウボリュームはパックへの入力ではない。利用できるのは最終的な 0–1 の係数のみ |
| 物理的な半影 | △ | ブロック影のぼかしはブロック単位。sky ボクセル経路は BFS の制約を受ける |

## 本物のシャドウAPI (API v5)

3つの追加により、「影」はライティングの技巧から第一級の入力になりました。

- **`bloxdShadow() -> f32`** — このフラグメントに届く太陽光または月光。影の中で 0、光が当たっていれば 1。ブロック、プレイヤー、モブ、アイテムが影を落とします (一人称視点の手持ちアイテムは意図的に対象外)。太陽や月が沈むときや面が光源に背を向けるときは 0 に近づき、`flags.emissive` の面では 1 になります。
- **`bloxdAirShadow(t: f32) -> f32`** — 同じ光を、カメラ (`t = 0`) とこのフラグメント (`t = 1`) の間の点で評価したもの。影を落とすのはブロックのみ (ブロック単位にぼかされる) — 光の筋のために作られました。
- **`bloxdShadowDirection() -> vec3f`** — 影を落とす光の進行方向 (昼は太陽、夜は月、それ以外は既定の空の太陽。`y` が正になることはない)。この値のために uniform は 80 バイトに拡張されました ([パック形式](../api/pack-format.md))。

最小限の昼間レシピ:

```wgsl
fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(surface, light);
    // 0 in shadow, 1 lit — mix your own two colors
    let sun = mix(vec3f(0.62, 0.66, 0.78), vec3f(1.0), bloxdShadow());
    out.colour *= sun;
    return out;
}
```

光の筋: 視線上の数点で `bloxdAirShadow` をサンプリングして光の割合を累積し、フォグに散乱させます。

```wgsl
// in a light hook — cheap 4-tap shaft
var shaft = 0.0;
for (var i = 1u; i <= 4u; i++) {
    shaft += bloxdAirShadow(f32(i) / 4.0);
}
let rays = shaft / 4.0;   // 0..1 how open the air is between you and this fragment
out.colour += rayColour * rays * rayStrength;
```

**`keepCircleShadows`**: ゲームがエンティティの太陽影を描き、かつパックのシェーダーが `bloxdShadow()` に到達すると、エンジンは既定でプレイヤーやモブの下の従来の円形影を外します (本物の影と二重になるためです)。両方を残すには `pack.json` に `"keepCircleShadows": true` を設定してください。

## skyLight はボクセルシャドウマップ (古典レシピ)

`l.skyLight` は単なる明るさではなく、メッシュ生成側の LightEngine が計算する「その位置から空が見えるか」を表すボクセル単位の遮蔽データです。木の下や屋根の下を暗くする用途に使えます。ただし、上方向の空を基準にするため、太陽や月の移動には追従しません。

LightEngine は次の手順で値を計算します。

1. **縦列スキャン**: 各 (x,z) 列を上から下へ走査します。空光は 15 から始まり、不透明ブロックで 0 になり、`lightFilter` (空気 1 / 水 3 / 不透明ブロック 15) に応じて減衰します。
2. **BFS フラッドフィル**: 6 近傍へ横方向に広げ、隣接するブロックごとに 1 減衰させます。これにより遮蔽物の周囲にも段階的な値が生まれます。
3. **blockLight**: 松明などのブロック光は、RGB 3 チャンネルの別系統で計算されます。

## リフト曲線の罠

`l.skyLight` には、暗い値を持ち上げるリフト曲線 `y = 1 - (1 - x / (3 - 2x))^3` が適用されています。このままガンマ補正しても、木の下などの値は十分に暗くなりません。

| 場所 | 生のボクセル値 | リフト後 (= l.skyLight) | pow(·, 5.0) |
|---|---|---|---|
| 空の下 | 1.00 | 1.00 | 1.00 |
| 木の下 (半径 2) | 0.87 | **0.97** | **0.86** ← ほぼ保持 |
| 半径 3 | 0.80 | **0.92** | 0.66 |
| 半径 5 | 0.67 | 0.78 | 0.29 |

## 修正: リフト逆変換 + しきい値カット

次の式で元の値を復元できます。

```wgsl
fn sh_unlift(y: f32) -> f32 {
    let c = pow(1.0 - y, 1.0 / 3.0);
    return 3.0 * (1.0 - c) / (3.0 - 2.0 * c);
}
```

復元した値に `smoothstep` のしきい値を適用すると、影とみなす遮蔽範囲を調整できます。

```wgsl
let skyRaw = sh_unlift(light.skyLight);
let sky = smoothstep(shTh - shSoft, shTh + shSoft, skyRaw);
```

この方法はブロック単位の演出や、古いビルドとの互換性を保つ場合に役立ちます。

## 正直な限界

- `bloxdShadow()` はエンジンが計算した最終的な影の係数を返します。シャドウマップの深度データそのものを取得するAPIではありません。
- 独自のシャドウマップ生成や、ピクセル単位で調整する半影は実装できません。
- `bloxdAirShadow()` の影はブロック単位にぼかされます。`skyLight` 方式もボクセル解像度の BFS 制約を受けます。

## 関連

- [シャドウ関数](../api/functions.md#シャドウ関数)
- [パック形式](../api/pack-format.md)
- [リアル系レシピ](../recipes/realism.md)
- [ライティングの内部](../internals/lighting-internals.md)
