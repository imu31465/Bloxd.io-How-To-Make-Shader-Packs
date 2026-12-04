# 空・太陽・月のレシピ

> 対象API: 5 · 検証状況: Analyzed (v5 ヘッダーに照らして記述。全コードブロックは WGSL バリデータで 8 バリアントすべてを通過し、オフラインの WebGPU 環境で描画検証済み — 実機検証は未実施)

Sky フックが描き替えられるのは地球空 (Earth sky) の色だけ。それが空に関して与えられる唯一のキャンバスです。エンジン自身の太陽・月・星には**フックが存在しません**。それらはテクスチャを貼ったビルボードとして、Sky フックの**後に**、フォグよりも手前にエンジンが描きます。その代わりパックには 2 つのレバーがあり、この 2 つを組み合わせれば空全体を作り変えられます。

1. **空を描き替える** — `bloxdSkyLight` はピクセルごとに色を出力します。入力は `sky.direction`、ゲームの空設定、そして太陽・月・星の不透明度です ([Sky フック](../api/hooks.md))。
2. **雲量 (cloud cover) を設定する** — ピクセルごとに `bloxdSetCloudCover(cover)` を呼べます (Sky フック専用)。エンジンは星・太陽・月を「**残された晴れ分だけ**」描くため、cover 1 にすればその場所では隠せます。自作の雲、描いた街のスカイライン、あるいはこの後描く代替の太陽の裏に。

エンジンが何をどの順で描くかは、まず[太陽と月](../internals/sun-and-moon.md)を読んでください。雲のレシピは独立したページにあります: [雲のレシピ](clouds.md)。

## ネイティブの太陽を隠す (最重要テクニック)

```wgsl
// 太陽方向に垂直な、安定した「右」ベクトル。
fn pack_sunRight(sunDir: vec3f) -> vec3f {
    let up = select(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), abs(sunDir.y) < 0.99);
    return normalize(cross(up, sunDir));
}

// ネイティブ太陽の角半径。1x1 のビルボード平面で、距離の 12% の幅。
// atan(0.12 / 2) = 0.0599。
const packSunHalfWidth = 0.0599;

// ネイティブ太陽を隠す cover。ビルボードは packSunHalfWidth の一辺を持つ
// 正方形なので、四隅はその sqrt(2) 倍の距離にある。半径 ~1.05 倍の円盤を
// ぼかせば、正方形のどの向きでも完全に覆える。
fn pack_hideSunCover(u: f32, v: f32) -> f32 {
    let r = length(vec2f(u, v)) / (packSunHalfWidth * 1.4142);
    return 1.0 - smoothstep(1.03, 1.15, r);
}
```

以下のすべての形状レシピが共有するパターンはこうです。このピクセルの太陽からの角オフセット `(u, v)` を求め、cover 円盤でネイティブのビルボードを隠し、同じ場所に自作の形状を空色として描く。すべてに `sky.sunOpacity` を掛ければ自作の太陽がゲーム自身の昼夜の可視状態に追随し、`bloxdSunDirection()` が非ゼロかどうかでガードします。

## S1. 暖色ティント (最小の描き替え)

基本形は `bloxdDefaultSkyLight` から始めて色を乗せること。以下はすべてそのバリエーションです。

```wgsl
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let warm = 1.0 - smoothstep(0.35, 0.0, sky.direction.y);   // 地平線近くで強く
    out.colour = mix(out.colour, out.colour * vec3f(1.04, 0.94, 0.86), warm * 0.5);
    return out;
}
```

> 既定の空は `luminance` / `turbidity` / `rayleigh` / `tint` を読む Preetham 系の散乱モデルです。`colour` を上書きするとその全部が置き換わります。既定の空自身の小さな太陽円盤 (約 0.5 度。空色の一部であってビルボードではない) も、`bloxdDefaultSkyLight` から始めなければ失われます。

## S2. ひし形の太陽

「あのパックで見た」という効果の正体です。エンジンの四角い太陽をひし形に置き換えます。隠して、描く。

```wgsl
// 太陽方向に垂直な、安定した「右」ベクトル。
fn pack_sunRight(sunDir: vec3f) -> vec3f {
    let up = select(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), abs(sunDir.y) < 0.99);
    return normalize(cross(up, sunDir));
}

// ネイティブ太陽の角半径 (atan(0.12 / 2))。
const packSunHalfWidth = 0.0599;

// ネイティブ太陽を隠す cover。ビルボードの四隅まで覆う不透明円盤。
fn pack_hideSunCover(u: f32, v: f32) -> f32 {
    let r = length(vec2f(u, v)) / (packSunHalfWidth * 1.4142);
    return 1.0 - smoothstep(1.03, 1.15, r);
}

fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let sunLen = length(bloxdSunDirection());
    if (sunLen > 0.0 && sky.sunOpacity > 0.0) {
        let sunDir = bloxdSunDirection() / sunLen;
        let right = pack_sunRight(sunDir);
        let trueUp = cross(sunDir, right);
        // 太陽中心からの角オフセット (ラジアン)。
        let u = dot(sky.direction, right);
        let v = dot(sky.direction, trueUp);

        // 1. 描く形状の裏にネイティブのビルボード太陽を隠す。
        bloxdSetCloudCover(pack_hideSunCover(u, v));

        // 2. 代替を描く: ひし形 |u| + |v| < 1 (半幅単位)。
        let d = (abs(u) + abs(v)) / packSunHalfWidth;
        let diamond = 1.0 - smoothstep(0.86, 1.0, d);
        // 縁の内側に暖色のリム。
        let rim = smoothstep(0.55, 0.86, d) * diamond;
        let sunColour = mix(vec3f(1.00, 0.99, 0.92), vec3f(1.00, 0.82, 0.45), rim);
        out.colour = mix(out.colour, sunColour, diamond * sky.sunOpacity);
    }
    return out;
}
```

`packMoonHalfWidth = 0.0500` と `-bloxdSunDirection()` に置き換えれば、同じ構造で月を置き換えられます (S5 参照)。

## S3. 形状ライブラリ

マスクだけ差し替えます。残りは S2 のまま。距離はネイティブの半幅単位 (1.0 = ネイティブ太陽の半幅) で、どのマスクも内側 1、外側 0、縁はぼかし入りです。

```wgsl
fn pack_shapeDisc(u: f32, v: f32, radius: f32) -> f32 {
    return 1.0 - smoothstep(radius * 0.92, radius, length(vec2f(u, v)));
}

fn pack_shapeSquare(u: f32, v: f32, half: f32) -> f32 {
    let d = max(abs(u), abs(v)) / half;
    return 1.0 - smoothstep(0.92, 1.0, d);
}

fn pack_shapeDiamond(u: f32, v: f32, half: f32) -> f32 {
    let d = (abs(u) + abs(v)) / half;
    return 1.0 - smoothstep(0.86, 1.0, d);
}

// 四芒星: 先端ほど遠く、腰ほど狭いひし形。
fn pack_shapeStar4(u: f32, v: f32, tip: f32, waist: f32) -> f32 {
    let d = (abs(u) + abs(v)) / mix(waist, tip, abs(abs(v) - abs(u)) / max(abs(u) + abs(v), 1e-5));
    return 1.0 - smoothstep(0.86, 1.0, d);
}
```

## S4. グローと色

ハローは太陽との角度の smoothstep だけで書け、色は太陽の高さに連動させて低い太陽をオレンジに傾けられます。

```wgsl
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let sunLen = length(bloxdSunDirection());
    if (sunLen > 0.0 && sky.sunOpacity > 0.0) {
        let sunDir = bloxdSunDirection() / sunLen;
        let angle = acos(clamp(dot(sky.direction, sunDir), -1.0, 1.0));

        let halo = pow(1.0 - smoothstep(0.0, 0.5, angle), 2.0);       // 広く柔らかく
        let core = pow(1.0 - smoothstep(0.0, 0.09, angle), 1.5);      // 狭いコア
        let glow = (halo * 0.35 + core * 0.65) * sky.sunOpacity;
        // 太陽が地平線に近いほどオレンジに。
        let lowness = 1.0 - clamp(sunDir.y * 3.0, 0.0, 1.0);
        let glowColour = mix(vec3f(1.00, 0.95, 0.80), vec3f(1.00, 0.55, 0.25), lowness);
        out.colour += glow * glowColour * (1.0 - out.colour);
        out.colour = clamp(out.colour, vec3f(0.0), vec3f(1.0));
    }
    return out;
}
```

## S5. 自作の月

ネイティブの月は淡い色の四角いビルボード (距離の 10% 幅、`atan(0.10 / 2) = 0.05` が半幅) で、常に太陽の反対にあります。同じ方法で隠して、三日月 — あるいはハッシュで「海」を描いた満月と淡いハロー — を描きます。

```wgsl
// ある方向に垂直な、安定した「右」ベクトル。
fn pack_sunRight(sunDir: vec3f) -> vec3f {
    let up = select(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), abs(sunDir.y) < 0.99);
    return normalize(cross(up, sunDir));
}

const packMoonHalfWidth = 0.0500;   // ネイティブ月の半幅 (atan(0.10 / 2))

fn pack_hideMoonCover(u: f32, v: f32) -> f32 {
    let r = length(vec2f(u, v)) / (packMoonHalfWidth * 1.4142);
    return 1.0 - smoothstep(1.03, 1.15, r);
}

fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let sunLen = length(bloxdSunDirection());
    if (sunLen > 0.0 && sky.moonOpacity > 0.0) {
        let moonDir = -bloxdSunDirection() / sunLen;      // 月は太陽の反対
        let right = pack_sunRight(moonDir);
        let trueUp = cross(moonDir, right);
        let u = dot(sky.direction, right) / packMoonHalfWidth;    // 半幅単位
        let v = dot(sky.direction, trueUp) / packMoonHalfWidth;

        bloxdSetCloudCover(pack_hideMoonCover(u, v));

        // 満月の円盤から……
        let disc = 1.0 - smoothstep(0.92, 1.0, length(vec2f(u, v)));
        // ……左上にずらした円盤を引き算: 三日月。
        let bite = 1.0 - smoothstep(0.92, 1.0, length(vec2f(u - 0.55, v - 0.35)));
        let moonMask = disc * (1.0 - bite * 0.92);

        // 表面のディテール: ノイズ格子による安価な「海」。
        let cell = bloxdValueNoise2dLattice(vec2i(i32(u * 8.0), i32(v * 8.0)) + vec2i(190, 88));
        let maria = smoothstep(0.35, 0.65, cell.x);
        let moonColour = mix(vec3f(0.93, 0.93, 0.90), vec3f(0.70, 0.71, 0.74), maria);

        let halo = pow(1.0 - smoothstep(0.0, 0.25, length(vec2f(u, v))), 2.0);
        out.colour = mix(out.colour, moonColour, moonMask * sky.moonOpacity);
        out.colour += halo * 0.06 * vec3f(0.85, 0.88, 1.00) * sky.moonOpacity;
        out.colour = clamp(out.colour, vec3f(0.0), vec3f(1.0));
    }
    return out;
}
```

> 明け方や夕暮れに両方が見えるゲームでは、太陽と月は空の反対側にいるので、2 つの cover 円盤が衝突することはありません。cover は星・太陽・月を**まとめて**隠します。月サイズの円盤の裏に隠れるのはまさに星で、これが望みの動作です。

## S6. 自作の星空

エンジンの星のキューブを全画面 cover で隠し、値ノイズ格子で自分の星を散らします (ヘッダー自身が示唆する使い方「格子のセルごとに星を散らす」です)。正八面体マップで方向をセルアドレスに変換すると、星が空全体でほぼ均等に丸く保たれます。

```wgsl
fn pack_octa(dir: vec3f) -> vec2f {
    let n = dir / (abs(dir.x) + abs(dir.y) + abs(dir.z));
    var uv = n.xy;
    if (n.z <= 0.0) {
        uv = (vec2f(1.0) - abs(vec2f(n.y, n.x)))
             * vec2f(select(f32(-1.0), f32(1.0), n.x >= 0.0),
                     select(f32(-1.0), f32(1.0), n.y >= 0.0));
    }
    return uv;
}

const packStarGrid = 24.0;   // 正八面体の 1 面の縁に並ぶ星セル数

fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    if (sky.starOpacity > 0.0) {
        // エンジンの星キューブを cover で完全に隠す。
        bloxdSetCloudCover(1.0);

        // 正八面体格子のセルごとに 1 個の星候補。
        let uv = pack_octa(sky.direction) * packStarGrid;
        let cell = floor(uv);
        let inCell = uv - cell - vec2f(0.5);
        let hash = bloxdValueNoise2dLattice(vec2i(cell));          // 4 チャンネルの乱数
        let present = select(0.0, 1.0, hash.x > 0.82);             // セルの約 18%
        let jitter = vec2f(hash.y, hash.z) - vec2f(0.5);           // セル内の位置
        let offset = inCell - jitter * vec2f(0.7);
        let star = present * (1.0 - smoothstep(0.0, 0.09, dot(offset, offset)));
        // またたきと、まばらな明るい星。
        let twinkle = 0.72 + 0.28 * sin(bloxdSeconds() * (1.5 + 2.0 * hash.w) + hash.y * bloxdTau);
        let bright = 0.35 + 0.65 * smoothstep(0.82, 1.0, hash.x);
        let col = out.colour + vec3f(0.9, 0.93, 1.0) * star * bright * twinkle * sky.starOpacity;
        out.colour = clamp(col, vec3f(0.0), vec3f(1.0));
    }
    return out;
}
```

[ナイトルックの設計](../guides/night.md) (太陽が地平線下の間は地形を暗くする) と S5 の月と組み合わせてください。太陽が静止するワールドでは `starOpacity` は 0 のままで、このフックは何もしません。それが正しい安全な挙動です。

## S7. 日の出・日の入りバンド

cover は不要です。太陽の方位と高さで駆動する地平線グラデーションだけで成立し、単体でも読めますし、どんな太陽形状の下に重ねても機能します。

```wgsl
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let sunLen = length(bloxdSunDirection());
    if (sunLen > 0.0 && sky.sunOpacity > 0.0) {
        let sunDir = bloxdSunDirection() / sunLen;
        let horizonness = 1.0 - smoothstep(0.0, 0.35, abs(sunDir.y));          // 太陽が地平線すれすれ
        let cosAzimuth = dot(normalize(vec3f(sky.direction.x, 0.0, sky.direction.z)),
                             normalize(vec3f(sunDir.x, 0.0, sunDir.z)));
        let towardSun = smoothstep(-0.2, 1.0, cosAzimuth);                     // 太陽側を向くピクセル
        let band = 1.0 - smoothstep(0.0, 0.45, sky.direction.y);               // 地平線に寄せる

        let warm = horizonness * towardSun * band;
        let cool = horizonness * (1.0 - towardSun) * band * 0.5;
        var col = mix(out.colour, vec3f(1.00, 0.45, 0.18), warm * 0.75);
        col = mix(col, vec3f(0.35, 0.35, 0.55), cool);
        out.colour = col;
    }
    return out;
}
```

## 制限と細則

- **ネイティブの天体そのものは変形できません。** それらのフックは存在せず、太陽を「変える」唯一の方法は隠して描き直すことです。パックが空に表示するものはすべて空色の一部であり、以下のすべてを継承します。
- **フォグは描画の上に載る。** エンジンはフックの後で空にフォグを描き、それから星、太陽、月の順です。描いた太陽は地平線の靄に溶けますが、ネイティブのビルボード太陽はそうなりませんでした (フォグの上に描かれていたため)。フックの出力は常にフォグ前で、フォグの後に描く手段はありません。
- **cover はピクセル単位でオールオアナッシング。** 星・太陽・月を同じ割合で減光します。同じピクセルで「太陽だけ隠して星は残す」ことはできず、隠したものはすべて描き直す必要があります。
- **反射にはビルボードではなく描いたものが映る。** `bloxdSky(direction)` は `bloxdSkyLight` が返すものを返すため、**描いた太陽は**水面の鏡面反射に映ります。エンジンのビルボード太陽や月は元々映らなかったので、これは通常は改善です。頭に置いてください。
- **`sunOpacity` / `moonOpacity` / `starOpacity` は入力であって制御つまみではない。** ゲームの昼夜設定の値です。読み取って、自分の描画をゲームのサイクルに追従させるために使います。
- **太陽静止ワールド:** 既定のワールドでは `bloxdSunDirection()` は固定ベクトルで、レシピはそのまま動きます (太陽が動かないだけ)。地球スカイボックスのないワールドでは Sky フックはまったく実行されません。
- **UI プレビュー** (パック一覧) では空は実行されず、`bloxdSky` は昼の単色を返します。空はゲーム内で確認してください。
- **strict モードはここには無関係** — Sky フックに `#ifndef BLOXD_STRICT` ガードは不要です (頂点アニメーションも `discard` もありません)。

## パフォーマンスの注記

- 空は空ピクセルごとに 1 フラグメント、毎フレーム実行されます。1 ピクセルあたり数 十 ALU 演算とテクスチャ読み出し 0〜2 回に収めること。上のレシピはすべてその予算内です。
- `bloxdSetCloudCover` はプライベート変数への書き込みです (最後の呼び出しが有効) ので単体のコストはありません。ただしエンジンは天体が実際に画面にあるときだけ cover 用に空を再実行するため、隠すコードは意味のある場所でだけ走ります。
- 星のまたたきと雲の移動はピクセルごとに再計算されます。フレームで不変の値 (風のオフセットなど) は `let` に括り出し、複数のハッシュより 1 回の `bloxdValueNoise2dLattice` 読み出しを優先してください。

## 関連

- [太陽と月](../internals/sun-and-moon.md) — エンジンの描画、サイズ、不透明度、cover の仕組み
- [雲のレシピ](clouds.md) — クラウドテクスチャ、cover で駆動する雲、地上の影
- [Sky フック](../api/hooks.md) · [BloxdSkyIn / BloxdSky](../api/structures.md) · [bloxdSetCloudCover](../api/functions.md#bloxdsetcloudcover)
- [ナイトルックの設計](../guides/night.md) · [リアル化: 2つの流儀](../guides/realism.md)
