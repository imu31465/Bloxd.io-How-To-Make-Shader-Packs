# 水のレシピ

> 対象API: 5 · 検証状況: Analyzed (『Ultra』リファレンスパック `preset_ultra` から技法を抽出。全コードブロックは WGSL バリデータで 8 バリアントすべてを通過 — 実機検証は未実施)

このページの内容はすべて**疑似レンダリング**です。このAPIではシーンの色をサンプリングできないため、スクリーンスペース反射も屈折もありません。パックに*できる*のは、**解析的勾配**付きのレイヤー化された波から動く水面を組み立てること、反射光線に沿って専用の空色を映すこと、**固定されたテクセルの上に安定したグリント**を置くこと、そして — 液体限定の深度読み取り `bloxdOpaqueBehind()` が届く場所では — **水際に沿って岸の泡**を敷くことです。基本 (フレネル、波列 1 本、最初のグリント) は[水を自然に見せる方法](../guides/water.md)に、池全体に効くシンプルな効果は[液体のレシピ](liquids.md)にあります。このページが完全システムです。

リファレンスパックは水を複数のソースファイルに分けています (水面が `waves.wgsl`、シェーディングが `water.wgsl`、岸が `foam.wgsl`)。この分割は作成時だけのものです — モジュール分割と、ローダーが読む単一ファイルパックの関係は[パックの設計](../guides/architecture.md)を参照してください。

## レイヤーシステムの全体像

| レイヤー | スケール | 速さ | 供給先 | 傾きの重み |
|---|---|---|---|---|
| **waves** (うねり 4 本 + さざ波 2 本) | 0.85–24 rad/block | 流れの ×1 | グリント、波頭のグロー、白波、泡のラップ | 最も強い |
| **rough** | 0.07 | 非常に遅い | さざ波と白波が集まる場所 (突風) | — |
| **drift** | 0.55 | 遅い | ドリフト泡の斑 | 中 |
| **chop** | 2.4 | 速い | 泡の粒、細かいさざ波の傾き | 細かい |

各レイヤーは同じ解析的勾配付き値ノイズ (または波の和) の 1 呼び出しなので、水面全体のコストはフラグメントあたりハッシュ数回です — テクスチャ読み出しは一切ありません。

## W1. ハッシュ、値ノイズ、その解析的勾配

**効果。** 4 つのハッシュ値から、滑らかな 2D ノイズ*と*その正確な傾きを得ます。傾きは後で水面を傾けるために使うもので、ノイズを数値的に差分することは決してありません。

**数学的原理。** ハッシュは整数セルごとに 1 つの、ランダムだが安定な値を与えます (Dave Hoskins の *Hash without Sine* — 三角関数を使わないため、大きな座標でも性質が失われません。古典的な `fract(sin(dot(...)))` ハッシュは失われます)。値ノイズは次に、セルの 4 隅のハッシュを補間します。**5 次**のイージング `w(f) = f³(f(6f−15)+10)` を使うと補間は 2 回微分可能になり、導関数 `w'(f) = 30f²(f(f−2)+1)` は正確です — つまりノイズの勾配が、同じ 4 つのハッシュからただで得られます。これはエンジンの `bloxdValueNoise2dSlope` (ノイズテクスチャを読み、256 ごとに反復する) のパック側の双子です。独自のスケールが欲しいとき、あるいは複数の効果に*同じ*ハッシュを供給したいときに、自前で用意します。

```wgsl
// Dave Hoskins' Hash without Sine (https://www.shadertoy.com/view/4djSRW).
// One random value in 0-1 per 2D point; stable, no trig.
fn pack_hash2(cell: vec2f) -> f32 {
    var p3 = fract(cell.xyx * 0.1031);
    p3 = p3 + dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}

// Value noise in 0-1 between hash values at whole points (cubic ease).
fn pack_valueNoise(position: vec2f) -> f32 {
    let i = floor(position);
    let f = fract(position);
    let w = f * f * (3.0 - 2.0 * f);
    let a = pack_hash2(i);
    let b = pack_hash2(i + vec2f(1.0, 0.0));
    let c = pack_hash2(i + vec2f(0.0, 1.0));
    let d = pack_hash2(i + vec2f(1.0, 1.0));
    return mix(mix(a, b, w.x), mix(c, d, w.x), w.y);
}

// Value noise with quintic easing plus its exact slope: (value, d/dx, d/dy).
// The bilinear form a + (b-a)wx + (c-a)wy + k·wx·wy differentiates cleanly:
// d/dx = w'x·(b - a + k·wy),  d/dy = w'y·(c - a + k·wx),  k = a-b-c+d.
fn pack_valueNoiseSlope(position: vec2f) -> vec3f {
    let i = floor(position);
    let f = fract(position);
    let w = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
    let dw = 30.0 * f * f * (f * (f - 2.0) + 1.0);
    let a = pack_hash2(i);
    let b = pack_hash2(i + vec2f(1.0, 0.0));
    let c = pack_hash2(i + vec2f(0.0, 1.0));
    let d = pack_hash2(i + vec2f(1.0, 1.0));
    let k = a - b - c + d;
    let value = a + (b - a) * w.x + (c - a) * w.y + k * w.x * w.y;
    return vec3f(value, dw * vec2f(b - a + k * w.y, c - a + k * w.x));
}

// A cheap tour: ripples from the slope alone.
fn bloxdLiquidSurface(s: BloxdSurfaceIn) -> BloxdSurface {
    var out = bloxdDefaultSurface(s);
    let world = bloxdWorldPosition(s.position);
    let t = bloxdSeconds();
    let n = pack_valueNoiseSlope(world.xz * 2.4 + vec2f(t * 0.7, t * 0.45));
    // A flat top face tilts by the noise's slope; sides stay as they are.
    if (normalize(s.normal).y >= 0.5) {
        out.colour = out.colour * (0.9 + 0.2 * n.x);
    }
    return out;
}
```

**フック。** Surface でも Light でも — ヘルパーは純粋な数学で、どこからでも呼べます (アクセサを禁じるが算術は禁じない、クラウドテクスチャの焼き込みを含む)。

**失敗と対処。** 目に見える格子状の折り目は、イージングが滑らかさを失ったサインです — 傾きを読みながら 3 次 `w` に逆戻りしています。上の 5 次ペアを使ってください。スポーンから遠くへ飛ぶとノイズが*ずり動く*のは、レンダー座標をハッシュしたためです — まず `bloxdWorldPosition()` で変換してください。

## W2. 進行するうねり — どの波頭もまっすぐ走らないようワープする

**効果。** 1 つの風向きのまわりの 4 つのうねり列に、細かいさざ波 2 本。それぞれは**ワールドの x・z 方向の傾きが解析的**な進行正弦波で、パターン全体のドメインはノイズでワープされているため、波頭は地平線へ定規で直線を引く代わりに、曲がり、さまよいます。

**数学的原理。** 1 つの波は `sin(dot(world, heading)·frequency + t·speed)·height` です。位相を微分すると傾きベクトル `heading·cos(phase)·height·frequency` が得られ、関数は高さと一緒にこれを返します。複数の周波数と向きの波列を合計すると干渉パターンができます。**ドメインワーピング**は、波を評価する前にサンプル点を*遅いノイズ自身の傾きの垂直方向* (`vec2f(-s.y, s.x)`) ずらすもので、これで波頭はノイズに沿って曲がります。風×時間を足すと、フィールド全体が風下へ流れます。

```wgsl
fn pack_hash2(cell: vec2f) -> f32 {
    var p3 = fract(cell.xyx * 0.1031);
    p3 = p3 + dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}
fn pack_valueNoiseSlope(position: vec2f) -> vec3f {
    let i = floor(position);
    let f = fract(position);
    let w = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
    let dw = 30.0 * f * f * (f * (f - 2.0) + 1.0);
    let a = pack_hash2(i);
    let b = pack_hash2(i + vec2f(1.0, 0.0));
    let c = pack_hash2(i + vec2f(0.0, 1.0));
    let d = pack_hash2(i + vec2f(1.0, 1.0));
    let k = a - b - c + d;
    let value = a + (b - a) * w.x + (c - a) * w.y + k * w.x * w.y;
    return vec3f(value, dw * vec2f(b - a + k * w.y, c - a + k * w.x));
}

// One travelling sine wave: returns (height, slope along x, slope along z).
fn pack_wave(world: vec2f, time: f32, heading: vec2f, frequency: f32,
    speed: f32, height: f32) -> vec3f {
    let phase = dot(world, heading) * frequency + time * speed;
    return vec3f(sin(phase) * height,
        heading * (cos(phase) * height * frequency));
}

const packWindAngle = 45.0;   // degrees from +x towards +z
const packFlowSpeed = 1.5;    // blocks a second the swells stream downwind
const packWaveSpeed = 0.65;   // overall animation rate

// Four swells around the wind, two fine ripples, on a warped, streaming domain.
// `bend` (a slow noise slope) curves the field; the warp uses its perpendicular.
fn pack_waveSum(world: vec2f, time: f32, bend: vec2f) -> vec3f {
    let wind = vec2f(cos(radians(packWindAngle)), sin(radians(packWindAngle)));
    let t = time * packWaveSpeed;
    let swirl = pack_valueNoiseSlope(world * 0.28 + vec2f(t * 0.035, t * 0.03)).yz;
    let warp = vec2f(-swirl.y, swirl.x) * 0.84;
    let bent = vec2f(-bend.y, bend.x) * 2.5;
    let warped = world + warp * 1.1 + bent + wind * (t * 0.035);
    let flowing = warped + wind * (packFlowSpeed * time);
    var w = pack_wave(flowing, t, wind, 1.4, 1.35, 0.38)
        + pack_wave(flowing, t, normalize(wind + vec2f(0.32, -0.38)), 2.2, 1.7, 0.26)
        + pack_wave(flowing, t, normalize(wind + vec2f(-0.5, 0.22)), 3.5, 2.2, 0.16)
        + pack_wave(flowing, t, vec2f(-wind.y, wind.x), 0.85, 0.75, 0.10);
    w = w + pack_wave(warped, t, vec2f(0.1, 0.99), 17.5, 6.0, 0.02)
        + pack_wave(warped, t, vec2f(-0.34, 0.94), 24.0, 7.5, 0.012);
    return w;
}

fn bloxdLiquidSurface(s: BloxdSurfaceIn) -> BloxdSurface {
    var out = bloxdDefaultSurface(s);
    if (normalize(s.normal).y >= 0.5) {
        let world = bloxdWorldPosition(s.position).xz;
        let w = pack_waveSum(world, bloxdSeconds() % 3600.0, vec2f(0.0));
        out.colour = out.colour * (0.88 + 0.24 * w.x);
    }
    return out;
}
```

**調整。** `packWindAngle` はすべての波列が散らばる中心の向きです — 0°〜360°。4 つの高さ (リファレンスでは 0.38 / 0.26 / 0.16 / 0.10) は単調に減る系列です — 列ごとにおよそ半分にし続けてください。そうしないと干渉が泥になります。周波数 1.4→3.5 はうねりを広げます。17.5 / 24 の 2 本のさざ波は傾きにだけ使われる (W4) ので、高さはごく小さく (≤ 0.02) 保ってください。大きくすると水面がざわつきます。

**失敗と対処。** 波頭の線が地平線までまっすぐ: ワープが弱すぎます — `0.84`/`1.1` のペアを上げるか、W3 のように `bend` に本物のノイズ勾配を渡してください。波がスクロールテクスチャのように目に見えて*平行移動*する: 風の移流を二重に効かせています — リファレンスの流れは `flowing` だけを経由します。`warped` にも風を足すと二重になります。

**パフォーマンス。** フラグメントあたり正弦/余弦 6 回とノイズ勾配 1 回 (ハッシュ 4 個)。テクスチャ読み出しなし。この個数ならモバイルでも十分軽いです — 必要なら ~70 ブロック先でさざ波 2 列をゲートしてください。

## W3. 4 つのレイヤー: うねりを囲む rough・drift・chop

**効果。** 後のレシピが必要とするすべてを運ぶ 1 つの構造体: うねりの和に加え、異なるスケールと速さの 3 つのノイズレイヤー — *rough* (さざ波が集まる場所)、*drift* (遅い泡の斑)、*chop* (うねりと一緒に運ばれる細かい粒)。

**数学的原理。** 各レイヤーは同じ `pack_valueNoiseSlope` を独自のスケールで、独自の速さで移流させたものです (drift はうねりより遅く、chop はサンプル点に `wind × time` を足すことでうねりと*一緒に*運ばれます — アニメーションではなく移流です)。構造体は値と傾きを一緒に保持するため、法線 (W4) と泡のレシピ (W9, W11) は同じ 1 回の評価を読みます。

```wgsl
fn pack_hash2(cell: vec2f) -> f32 {
    var p3 = fract(cell.xyx * 0.1031);
    p3 = p3 + dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}
fn pack_valueNoiseSlope(position: vec2f) -> vec3f {
    let i = floor(position);
    let f = fract(position);
    let w = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
    let dw = 30.0 * f * f * (f * (f - 2.0) + 1.0);
    let a = pack_hash2(i);
    let b = pack_hash2(i + vec2f(1.0, 0.0));
    let c = pack_hash2(i + vec2f(0.0, 1.0));
    let d = pack_hash2(i + vec2f(1.0, 1.0));
    let k = a - b - c + d;
    let value = a + (b - a) * w.x + (c - a) * w.y + k * w.x * w.y;
    return vec3f(value, dw * vec2f(b - a + k * w.y, c - a + k * w.x));
}

// Each vec3f is (value or height, slope along x, slope along z).
struct PackWaterLayers {
    waves: vec3f,
    rough: f32,   // big slow patches where ripples and whitecaps gather
    drift: vec3f, // slow foam blotches
    chop: vec3f,  // fine grain, carried with the swells
}

const packWindAngle = 45.0;
const packFlowSpeed = 1.5;
const packChopFlow = 0.5;   // chop advects at this share of the swell flow

fn pack_layers(world: vec2f, time: f32) -> PackWaterLayers {
    let wind = vec2f(cos(radians(packWindAngle)), sin(radians(packWindAngle)));
    let rough = pack_valueNoiseSlope(world * 0.07
        + vec2f(time * 0.03, -time * 0.02));
    let drift = pack_valueNoiseSlope(world * 0.55
        + vec2f(time * 0.15, -time * 0.11));
    let carried = world + wind * (packFlowSpeed * packChopFlow * time);
    let chop = pack_valueNoiseSlope(carried * 2.4
        + vec2f(time * 0.7, time * 0.45));
    // (The reference puts the swell sum here too; this block shows the layers.)
    return PackWaterLayers(vec3f(0.0), rough.x,
        vec3f(drift.x, drift.yz * 0.55), vec3f(chop.x, chop.yz * 2.4));
}

fn bloxdLiquidSurface(s: BloxdSurfaceIn) -> BloxdSurface {
    var out = bloxdDefaultSurface(s);
    if (normalize(s.normal).y >= 0.5) {
        let world = bloxdWorldPosition(s.position).xz;
        let layers = pack_layers(world, bloxdSeconds() % 3600.0);
        out.colour = out.colour * (0.9 + 0.2 * layers.chop.x);
    }
    return out;
}
```

**調整。** スケール係数 (0.07 / 0.55 / 2.4) はブロック数で斑の大きさを決めます — rough の斑は約 14 ブロック幅、chop は約半ブロック。傾きの再スケール (`0.55`, `2.4`) はスケール係数による連鎖律を打ち消して傾きの強さを揃えるので、変更は必ずスケールとセットで行ってください。

## W4. さざ波の法線: レイヤーで水面を傾ける

**効果。** 平らな上面の法線を、合計されたレイヤーの傾きで傾けます — 高さを照明できるジオメトリへ変える段階です。

**数学的原理。** 高さ場 h(x,z) の表面法線は `normalize(vec3f(-dh/dx, 1, -dh/dz))` です。リファレンスは符号を傾き重みに折り込み、レイヤーの傾きを層ごとの強さで加え、**突風 (gusts)** — rough レイヤーの値 — でスケールします。同じ chop でも rough の斑の中では活発に、その間では穏やかになります。側面 (`normal.y < 0.5`) には触れません。

```wgsl
fn pack_hash2(cell: vec2f) -> f32 {
    var p3 = fract(cell.xyx * 0.1031);
    p3 = p3 + dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}
fn pack_valueNoiseSlope(position: vec2f) -> vec3f {
    let i = floor(position);
    let f = fract(position);
    let w = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
    let dw = 30.0 * f * f * (f * (f - 2.0) + 1.0);
    let a = pack_hash2(i);
    let b = pack_hash2(i + vec2f(1.0, 0.0));
    let c = pack_hash2(i + vec2f(0.0, 1.0));
    let d = pack_hash2(i + vec2f(1.0, 1.0));
    let k = a - b - c + d;
    let value = a + (b - a) * w.x + (c - a) * w.y + k * w.x * w.y;
    return vec3f(value, dw * vec2f(b - a + k * w.y, c - a + k * w.x));
}
// One travelling sine wave: (height, slope along x, slope along z).
fn pack_wave(world: vec2f, time: f32, heading: vec2f, frequency: f32,
    speed: f32, height: f32) -> vec3f {
    let phase = dot(world, heading) * frequency + time * speed;
    return vec3f(sin(phase) * height,
        heading * (cos(phase) * height * frequency));
}
const packWindAngle = 45.0;
const packFlowSpeed = 1.5;
const packWaveSpeed = 0.65;
const packChopFlow = 0.5;

// Each vec3f is (value or height, slope along x, slope along z).
struct PackWaterLayers {
    waves: vec3f,
    rough: f32,   // big slow patches where ripples and whitecaps gather
    drift: vec3f, // slow foam blotches
    chop: vec3f,  // fine grain, carried with the swells
}

// W2's swell sum: four trains on a warped, streaming domain.
fn pack_waveSum(world: vec2f, time: f32, bend: vec2f) -> vec3f {
    let wind = vec2f(cos(radians(packWindAngle)), sin(radians(packWindAngle)));
    let t = time * packWaveSpeed;
    let swirl = pack_valueNoiseSlope(world * 0.28 + vec2f(t * 0.035, t * 0.03)).yz;
    let warp = vec2f(-swirl.y, swirl.x) * 0.84;
    let bent = vec2f(-bend.y, bend.x) * 2.5;
    let warped = world + warp * 1.1 + bent + wind * (t * 0.035);
    let flowing = warped + wind * (packFlowSpeed * time);
    var w = pack_wave(flowing, t, wind, 1.4, 1.35, 0.38)
        + pack_wave(flowing, t, normalize(wind + vec2f(0.32, -0.38)), 2.2, 1.7, 0.26)
        + pack_wave(flowing, t, normalize(wind + vec2f(-0.5, 0.22)), 3.5, 2.2, 0.16)
        + pack_wave(flowing, t, vec2f(-wind.y, wind.x), 0.85, 0.75, 0.10);
    w = w + pack_wave(warped, t, vec2f(0.1, 0.99), 17.5, 6.0, 0.02)
        + pack_wave(warped, t, vec2f(-0.34, 0.94), 24.0, 7.5, 0.012);
    return w;
}

fn pack_layers(world: vec2f, time: f32) -> PackWaterLayers {
    let wind = vec2f(cos(radians(packWindAngle)), sin(radians(packWindAngle)));
    let rough = pack_valueNoiseSlope(world * 0.07
        + vec2f(time * 0.03, -time * 0.02));
    let drift = pack_valueNoiseSlope(world * 0.55
        + vec2f(time * 0.15, -time * 0.11));
    let carried = world + wind * (packFlowSpeed * packChopFlow * time);
    let chop = pack_valueNoiseSlope(carried * 2.4
        + vec2f(time * 0.7, time * 0.45));
    return PackWaterLayers(vec3f(0.0), rough.x,
        vec3f(drift.x, drift.yz * 0.55), vec3f(chop.x, chop.yz * 2.4));
}

const packWaveTilt = 0.06;    // how far the swells tilt the water
const packDriftTilt = 0.09;   // the drift layer
const packChopTilt = 0.018;   // and the chop

fn pack_rippleNormal(normal: vec3f, layers: PackWaterLayers) -> vec3f {
    if (normal.y < 0.5) {
        return normal;
    }
    let gusts = 0.65 + 0.7 * layers.rough;
    let tilt = (layers.waves.yz * packWaveTilt + layers.chop.yz * packChopTilt)
        * gusts + layers.drift.yz * packDriftTilt;
    return normalize(vec3f(tilt.x, 1.0, tilt.y));
}

fn bloxdLiquidLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    let n = normalize(l.normal);
    if (n.y >= 0.5 && bloxdLit()) {
        let world = bloxdWorldPosition(l.position).xz;
        let time = bloxdSeconds() % 3600.0;
        var layers = pack_layers(world, time);
        layers.waves = pack_waveSum(world, time, vec2f(layers.rough * 0.3));
        let rippled = pack_rippleNormal(n, layers);
        // A cheap use of the tilted normal: shade by how much it faces up.
        out.colour *= 0.82 + 0.36 * rippled.y;
    }
    return out;
}
```

**調整。** 3 つの傾き重みが見た目の*すべて*のダイヤルです: `packWaveTilt` 0.03–0.10 は穏やか〜そよ風に読めます。0.15 を超えるとグリント (W7) がノイズに崩れます。突風の範囲 `0.65 + 0.7·rough` は、穏やかな 0.65 から活発な 1.35 までです。

**失敗と対処。** 波の向きとグリントの筋が揃わない: ドメインはワープしたのにグリントはしていない、または `packWindAngle` を 1 箇所でしか変えていない — 風はすべての場所で同じ定数でなければなりません。水と一緒に動かない「静止した」きらめき: 法線を傾きではなく*値*から (差分で) 作りました — W1 の解析的勾配に戻ってください。

## W5. 広がる波紋

**効果。** 発生源自体がさまよいながら、そこから同心円のさざ波が広がります — 雨粒、あるいは魚を、魚なしで。

**数学的原理。** 波紋は `sin(radius·3.5 − time·4.2) · exp(−radius·0.35)`: 距離で減衰しながら外へ進む正弦波です。各発生源は `world + lean·9` にあり、`lean` は — これも — 遅いノイズの*傾き*なので、放出点は漂います。波紋の表面への寄与は放射方向です: 光線 `normalize(world − source)` に沿った傾きに波紋の微分を乗じたもの。3 つの発生源についての和を、light フックの中でさざ波法線 (W4) に加えます。

```wgsl
fn pack_hash2(cell: vec2f) -> f32 {
    var p3 = fract(cell.xyx * 0.1031);
    p3 = p3 + dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}
fn pack_valueNoiseSlope(position: vec2f) -> vec3f {
    let i = floor(position);
    let f = fract(position);
    let w = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
    let dw = 30.0 * f * f * (f * (f - 2.0) + 1.0);
    let a = pack_hash2(i);
    let b = pack_hash2(i + vec2f(1.0, 0.0));
    let c = pack_hash2(i + vec2f(0.0, 1.0));
    let d = pack_hash2(i + vec2f(1.0, 1.0));
    let k = a - b - c + d;
    let value = a + (b - a) * w.x + (c - a) * w.y + k * w.x * w.y;
    return vec3f(value, dw * vec2f(b - a + k * w.y, c - a + k * w.x));
}

const packRingStrength = 0.35;   // overall ring amplitude
const packWindStrength = 0.66;   // scales rings with the wind

// The slope the rings add to the surface, from three wandering sources.
fn pack_rings(world: vec2f, time: f32) -> vec2f {
    let height = packRingStrength * 0.04
        * (0.6 + 0.4 * packWindStrength);
    var slope = vec2f(0.0);
    for (var i = 0; i < 3; i++) {
        let seed = f32(i) * 17.3;
        let offset = vec2f(time * 0.02 + seed, seed * 0.3);
        let lean = pack_valueNoiseSlope(world * 0.08 + offset).yz;
        let source = world + lean * 9.0;
        let away = world - source;
        let radius = length(away);
        let ring = sin(radius * 3.5 - time * 4.2 + seed)
            * exp(-radius * 0.35);
        if (radius > 0.001) {
            slope += normalize(away) * (ring * height * 3.5);
        }
    }
    return slope;
}

fn bloxdLiquidLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    let n = normalize(l.normal);
    if (n.y >= 0.5 && bloxdLit()) {
        let world = bloxdWorldPosition(l.position).xz;
        let time = bloxdSeconds() % 3600.0;
        let ring = pack_rings(world, time);
        let rippled = normalize(vec3f(n.x + ring.x, n.y, n.z + ring.y));
        out.colour *= 0.82 + 0.36 * rippled.y;
    }
    return out;
}
```

**調整。** `radius·3.5` はブロック単位の波紋の波長 (≈1.8)。`time·4.2` が広がる速さ (≈0.7 波紋/秒)。`exp(−radius·0.35)` は ~10 ブロックで波紋を消します。`f32(i)·17.3` のシードが 3 つの発生源の位相をずらします。

**パフォーマンス。** 3 回のループと、その中のノイズ勾配 1 回: おおよそ W2 のワープのコストです。必要なら距離でゲートしてください。

## W6. 水面が映すためのプライベートな空

**効果。** 3 つの定数と太陽から計算される反射色 — 頭上は天頂、低い位置は地平線、暗くなれば夜へ、日没には暖色の帯と太陽のまわりのグロー。`bloxdSky()` をフラグメントごとに呼ぶよりはるかに安く、ゲームの空から独立して調整できます。

**数学的原理。** 反射光線の高さ `direction.y` (0–1 にクランプしてから `pow ·0.6` で地平線帯を広めに重み付け) が地平線色と天頂色をブレンドします。日没の割合は太陽の高度から来ます — `golden(height)` は地平線のすぐ上でピークに — 2 項のグロー (`pow(d, 8)·0.45 + pow(d, 64)·0.6`) が `dot(direction, sun)` のまわりの広い光輪と明るい核を近似します。

```wgsl
const packSkyZenith = vec3f(0.24, 0.47, 0.88);
const packSkyHorizon = vec3f(0.77, 0.81, 0.97);
const packNightSky = vec3f(0.12, 0.1, 0.2);
const packSunTint = vec3f(1.0, 0.88, 0.68);    // sun high
const packSunsetTint = vec3f(1.0, 0.5, 0.22);  // sun at the horizon

fn pack_hasSun(sun: vec3f) -> bool {
    return dot(sun, sun) > 0.25;
}
// Most golden just above the horizon.
fn pack_golden(height: f32) -> f32 {
    let rising = smoothstep(-0.14, 0.02, height);
    return rising * (1.0 - smoothstep(0.04, 0.45, height)) * 1.2;
}
fn pack_sunColour(height: f32) -> vec3f {
    return mix(packSunTint, packSunsetTint, pack_golden(height));
}
// 1 in full daylight, 0 at night; worlds without a sun count as day.
fn pack_dayBySun(sun: vec3f) -> f32 {
    if (!pack_hasSun(sun)) {
        return 1.0;
    }
    return smoothstep(-0.08, 0.18, sun.y);
}

// The sky colour a reflected ray sees. `day` is pack_dayBySun(sun).
fn pack_skyColour(direction: vec3f, sun: vec3f, day: f32) -> vec3f {
    let zenith = mix(packNightSky, packSkyZenith, day);
    var sunset = 0.0;
    if (pack_hasSun(sun)) {
        sunset = pack_golden(sun.y) * 0.6;
    }
    let horizon = mix(mix(packNightSky, packSkyHorizon, day),
        packSunsetTint, sunset);
    let up = pow(clamp(direction.y, 0.0, 1.0), 0.6);
    var colour = mix(horizon, zenith, up);
    if (pack_hasSun(sun)) {
        let toSun = max(dot(direction, sun), 0.0);
        let glow = pow(toSun, 8.0) * 0.45 + pow(toSun, 64.0) * 0.6;
        colour = colour + pack_sunColour(sun.y) * (glow * day);
    }
    return colour;
}

fn bloxdLiquidLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    let n = normalize(l.normal);
    if (n.y >= 0.5) {
        let toEye = normalize(bloxdEyePosition() - l.position);
        let mirrored = reflect(-toEye, n);
        let sun = bloxdSunDirection();
        let day = pack_dayBySun(sun);
        // Fresnel (Schlick): water mirrors more at grazing angles.
        let cosTheta = clamp(abs(dot(n, toEye)), 0.0, 1.0);
        let fresnel = 0.02 + 0.98 * pow(1.0 - cosTheta, 5.0);
        let sky = pack_skyColour(mirrored, sun, day)
            * mix(0.2, 1.0, l.skyLight);
        out.colour = mix(out.colour, sky, clamp(fresnel * 0.6, 0.0, 1.0));
    }
    return out;
}
```

**`bloxdSky()` を選ぶべきとき。** 本物の関数はゲームの実際の空 (別のパックが描き直した空も含む) に追従します。上のプライベートな空はより安く、安定していて、水のムードを空と変えることも許します。どちらも*色*の反射です — 地形もプレイヤーも雲も映せません。サンプリングできるシーン色がないのです。一緒に唱えましょう: **SSR は無理**、と。

**2 つの昼の信号、2 つの役割。** 上の空が — そして下流のすべての鏡世界の効果 (グリントの色、波頂のグロー、白波と泡の色) が — **太陽の高度**である `dayBySun(sun)` で動いている一方、ライティングパイプライン ([ライティングレシピ L1](lighting.md)) は**空色のルーマ**である `daylight(light)` で動いていることに注目してください。リファレンスはこれを明言しています ("Sky, glints, glow and foam here go by the sun, not daylight()")。規則は:

- **`daylight()`** は「このフラグメントの世界はどれだけ明るいか」に答えます — `skyLightColour` を読むので、日陰では暗くなり、カスタム空を追跡し、太陽のないワールドでも機能します。*光らせる*ものすべて — グレード、ブロック光、スピル — がこれを求めます。
- **`dayBySun()`** は「空で太陽はどこにあるか」に答えます — 反射はフラグメント自身の光ではなく*鏡が見るシーン*を描写するので、すべてのフラグメントで同じ値です。半分日陰の池が 2 つの異なる空を映してはなりません。その空もグリントも泡の色も、ただ 1 つの太陽に従います。
- 2 つが出会うのは**可視性**だけです: フラグメントの `skyLight` は、効果が見えるかどうかのゲートのままです (映る空への `mix(0.2, 1.0, skyLight)`、シーンへの `open`) — 鏡は日陰で暗くなりますが、決して*シーンを変え*はしません。

**調整。** 3 つの空の定数はリファレンスパックのもので、ゲームのものではありません — [空・太陽・月のレシピ](sky.md)の自分の空に合わせるか、意図的にずらしてください (暖色の空の下の冷たい水は「深い」と読めます)。`pow(direction.y, 0.6)` は地平線帯を広げます。0.45–0.8。

## W7. 太陽と月のグリント

**効果。** さざ波立つ水面に太陽 (夜は月) が反射する明るい筋: 傾いた法線上の**鋭いローブ**と、そのまわりの**柔らかいローブ** — さらに昼/夜の引き継ぎ、ティント、そして太陽が昇ってもグリントが色を保つための高度の上限。

**数学的原理。** *さざ波*法線上のハーフベクトルスペキュラです: `facing = dot(rippled, normalize(toEye + toLight))`、そして `pow(facing, 400)·8` (鋭い) + `pow(facing, 48)·0.2` (柔らかい)。月は太陽のちょうど反対にあり (`-sun` — エンジンがそこに置きます)、そのグリントは独自の色で (`MOON_GLINT` の) 割合です。リファレンスは*ティント*の評価高度を `GLINT_SUN_HEIGHT` で上限を切るため、低い太陽は金色になっても、正午に筋全体がオレンジになることはありません。1 を超えたグリント光は金色にグレーディングされず、白へブレンドされます。

```wgsl
const packSkyZenith = vec3f(0.24, 0.47, 0.88);
const packSunTint = vec3f(1.0, 0.88, 0.68);    // sun high
const packSunsetTint = vec3f(1.0, 0.5, 0.22);  // sun at the horizon

fn pack_hasSun(sun: vec3f) -> bool {
    return dot(sun, sun) > 0.25;
}
fn pack_golden(height: f32) -> f32 {
    let rising = smoothstep(-0.14, 0.02, height);
    return rising * (1.0 - smoothstep(0.04, 0.45, height)) * 1.2;
}
fn pack_sunColour(height: f32) -> vec3f {
    return mix(packSunTint, packSunsetTint, pack_golden(height));
}
// 1 in full daylight, 0 at night; worlds without a sun count as day.
fn pack_dayBySun(sun: vec3f) -> f32 {
    if (!pack_hasSun(sun)) {
        return 1.0;
    }
    return smoothstep(-0.08, 0.18, sun.y);
}

const packSunGlint = 0.5;             // sharp+soft lobe strength
const packGlintSunHeight = 0.16;      // sun tint caps here
const packMoonGlint = 0.5;            // moon glint share of the sun's
const packMoonGlintColour = vec3f(0.65, 0.78, 1.0);

// The glint from a light the view mirrors towards: sharp on the rippled
// surface, a soft one around it.
fn pack_glintsTowards(mirrored: vec3f, toLight: vec3f) -> f32 {
    let along = max(dot(mirrored, toLight), 0.0);
    let sharp = pow(along, 400.0) * 8.0 * packSunGlint;
    return sharp + pow(along, 48.0) * 0.2 * packSunGlint;
}

fn bloxdLiquidLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    let n = normalize(l.normal);
    let top = n.y >= 0.5;
    if (!top || !bloxdLit()) {
        return out;
    }
    // A placeholder ripple normal (swap in W4's in the full system).
    let rippled = n;
    let toEye = normalize(bloxdEyePosition() - l.position);
    let mirrored = reflect(-toEye, rippled);
    let sun = bloxdSunDirection();
    if (!pack_hasSun(sun)) {
        return out;
    }
    let day = pack_dayBySun(sun);
    let reaching = l.skyLight;   // and sunlit, with real shadows (W12)
    let moonward = dot(mirrored, sun) < 0.0;
    let toLight = select(sun, -sun, moonward);
    let glint = pack_glintsTowards(mirrored, toLight);
    let sunTint = pack_sunColour(min(sun.y, packGlintSunHeight));
    let byDay = sunTint * (glint * day * reaching);
    let byNight = packMoonGlintColour
        * (glint * packMoonGlint * (1.0 - day) * reaching);
    out.colour = out.colour + select(byDay, byNight, moonward);
    // Light well past 1 turns white, not graded gold.
    let brightest = max(out.colour.r, max(out.colour.g, out.colour.b));
    out.colour = mix(out.colour, vec3f(brightest),
        clamp(brightest - 1.0, 0.0, 1.0));
    return out;
}
```

**調整。** 指数 400 ≈ 穏やかに傾いた水上の、数度の太陽です。波の傾きを強めたら下げて (240–300) ください。下げないと筋が砕けます。`·8` の鋭いゲインこそが、これをグローではなく*グリント*にするものです — 柔らかいローブの `0.2` とペアで。`packMoonGlint` 0.3–0.8。

**失敗と対処。** 洞窟や夜でもグリントが全開のまま: `reaching` (空光 × シャドウ) をスキップしました。正午に池全体が光る: `pow(along, 48)` のローブが広すぎます — ゲインを 0.1 に下げてください。正午に金色の筋: 上限を切っていない `sun.y` を `pack_sunColour` に渡しました。

## W8. スパークルとテクセル固定グリント

**効果。** 低い太陽の水上のスパークルの道: **固定された割合のテクセルだけ**が光ります (ワールド安定なハッシュで選ばれるため、カメラが動いてもずり動きません)。太陽の道の残りは水のまま — さらに、漂うノイズのピークによる近距離のきらめきが加わります。

**数学的原理。** 3 つのアイデアが積み重なります。(1) **テクセルの同一性**: 面のテクセル格子は 1 ブロックに 8 テクセル (`BLOCK_TEXELS`)。`floor(position·8 − normal·0.5)` は面の*すぐ内側*のテクセルです — `−normal·0.5` が、2 つのテクセルのハッシュの間で境界ピクセルが反転するのを防ぎます — そこに `renderOffset·8` を足すとワールド安定になります。(2) **3D ハッシュ** (PCG3D。[数式小技集](math.md)参照) がテクセル座標をランダム値に変え、`step(1 − share, random)` がまばらな勝者を選びます。(3) ***さざ波*法線上のハーフベクトル**が、勝ったテクセルが光を向くかを決めます。**テクセル中心**で評価するためテクセル全体が 1 つとして点灯・消灯し、これが「グリントするテクセル」をピクセル単位のちらつきから分かつものです。

テクセル中心そのものは、スナップした位置を面の平面へ射影し戻したものです: `centre − normal·dot(centre − position, normal)`。

```wgsl
fn pack_hash2(cell: vec2f) -> f32 {
    var p3 = fract(cell.xyx * 0.1031);
    p3 = p3 + dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}
fn pack_valueNoise(position: vec2f) -> f32 {
    let i = floor(position);
    let f = fract(position);
    let w = f * f * (3.0 - 2.0 * f);
    let a = pack_hash2(i);
    let b = pack_hash2(i + vec2f(1.0, 0.0));
    let c = pack_hash2(i + vec2f(0.0, 1.0));
    let d = pack_hash2(i + vec2f(1.0, 1.0));
    return mix(mix(a, b, w.x), mix(c, d, w.x), w.y);
}
// PCG3D (Jarzynski & Olano, "Hash Functions for GPU Rendering"):
// three random values per whole-number cell.
fn pack_hashCell(cell: vec3i) -> vec3f {
    var v = bitcast<vec3u>(cell) * 1664525 + 1013904223;
    v.x += v.y * v.z;
    v.y += v.z * v.x;
    v.z += v.x * v.y;
    v ^= v >> vec3u(16);
    v.x += v.y * v.z;
    v.y += v.z * v.x;
    v.z += v.x * v.y;
    return vec3f(v >> vec3u(8)) / 16777216.0;
}
fn pack_hasSun(sun: vec3f) -> bool { return dot(sun, sun) > 0.25; }

const packTexelGlints = 0.24;       // lit-texel brightness
const packTexelGlintShare = 0.3;    // share of texels that can light up
const packTexelGlintFocus = 450.0;  // lower is wider
const packGlintSunHeight = 0.16;

// Glitter: two drifting noise layers whose rare highest peaks light up,
// twinkling in place. Close-range garnish for the glint.
fn pack_sparkle(world: vec2f, time: f32) -> f32 {
    let x = world.x;
    let z = world.y;
    let turned = vec2f(x * 0.8 - z * 0.6, x * 0.6 + z * 0.8);
    let a = pack_valueNoise(turned * 3.75 + vec2f(time * 1.6, -time * 1.0));
    let b = pack_valueNoise(world * 6.875 + vec2f(-time * 1.2, time * 1.8) + 31.0);
    return smoothstep(0.70, 0.88, a * 0.55 + b * 0.45);
}

// x = the glint (sparse texels), y = a wide sheen that ignores the ripples.
fn pack_texelGlint(rippled: vec3f, normal: vec3f, toEye: vec3f, texel: vec3i)
    -> vec2f {
    let sun = bloxdSunDirection();
    if (!pack_hasSun(sun)) {
        return vec2f(0.0);
    }
    let moon = sun.y < 0.0;
    let halfway = toEye + select(sun, -sun, moon);
    let invLength = 1.0 / max(length(halfway), 1e-4);
    let facing = saturate(dot(rippled, halfway) * invLength);
    let random = pack_hashCell(texel + vec3i(5, 0, 37)).x;
    let sparse = step(1.0 - packTexelGlintShare, random);
    let sunUp = smoothstep(0.0, 0.25, min(sun.y, packGlintSunHeight));
    let up = select(sunUp, smoothstep(0.0, 0.25, -sun.y) * 0.5, moon);
    let glint = pow(facing, packTexelGlintFocus) * sparse;
    let sheen = pow(saturate(dot(normal, halfway) * invLength), 28.0);
    return vec2f(glint, sheen) * up;
}

const packBlockTexels = 8.0;   // texels along a block's texture

fn bloxdLiquidLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    let n = normalize(l.normal);
    if (n.y < 0.5 || !bloxdLit()) {
        return out;
    }
    // The texel just inside the face, in world texel coordinates.
    let inside = floor(l.position * packBlockTexels - n * 0.5);
    let texel = vec3i(inside) + bloxdRenderOffset() * i32(packBlockTexels);
    // (Swap in W4's rippled normal in the full system.)
    let toEye = normalize(bloxdEyePosition() - l.position);
    let g = pack_texelGlint(n, n, toEye, texel);
    let open = smoothstep(0.45, 0.98, l.skyLight);
    out.colour += vec3f(1.0, 0.92, 1.0) * (g.x * packTexelGlints) * open;
    return out;
}
```

**調整。** `packTexelGlintShare` 0.15–0.5: 0.15 を下回ると道が暗くなり、0.5 を超えると斑になります。`packTexelGlintFocus` 300–700 は波の傾きに反比例します。2 番目のスパークルノイズの `+31.0` オフセットは 2 つのレイヤーのハッシュを切り離し、回転 (`turned`) は両者が整列するのを防ぎます。

**失敗と対処。** カメラが動くとグリントがずり動く・入れ替わる: `bloxdRenderOffset()·8` を足さずに*レンダー*テクセル座標をハッシュしました。1 テクセルの中でピクセル単位にグリントがちらつく: `facing` をテクセル中心ではなくフラグメント位置で評価しました。正午にどこもかしこもスパークル: `smoothstep(0.70, 0.88, …)` の閾値が仕事をしています — 上げてください。

## W9. 波頭のグロー、白波、ドリフト泡

**効果。** 「ここでは水そのものが白い」の 3 つのレイヤー: 波の頭を*通る*日光 (青緑のグロー)、高い荒れた波頭の白波、青白いドリフト泡の斑 — すべて W3 のレイヤーから駆動されるため、波がある場所に正確に乗ります。

**数学的原理。** どれも、レイヤー値の重み付きブレンドへの `smoothstep` 1 回です。波頭のグローはうねりの高さだけをキーにします。白波はうねり + chop + rough (`0.62 / 0.48 / 0.22`) をブレンドします — 波頭の高さには*複数レイヤーのエネルギー*が必要で、だからこそ白波は斑になって出るのです — さらに明るい短命のスプラッシュ項を足します。ドリフト泡は drift + chop + |うねり| をブレンドし、風の強さでスケールします。すべて空光でゲートされるため、屋内や夜で無修飾のまま生き残るものはありません (昼の明るさは `mix(0.4, 1.05, day)` で混ぜます)。

```wgsl
const packWhitecapStrength = 0.08;
const packCrestGlowStrength = 0.5;
const packDriftFoamStrength = 0.32;
const packWindStrength = 0.66;

// layers: the W3 struct. swell = layers.waves.x, chop = layers.chop.x, rough =
// layers.rough, drift = layers.drift.x. Returns foam to mix over the colour.
fn pack_foamLayers(layers: vec4f, day: f32, skyLight: f32) -> vec3f {
    let swell = layers.x;
    let chop = layers.y;
    let rough = layers.z;
    let drift = layers.w;

    // Sunlight shining through the tops of the waves.
    let crest = smoothstep(0.15, 0.95, swell);
    var shaded = vec3f(0.04, 0.30, 0.32)
        * (crest * packCrestGlowStrength * 0.35 * day * skyLight);

    // Whitecaps on tall crests, gathered where ripples are roughest,
    // and bright splashes.
    let gusts = 0.55 + 0.55 * rough;
    let caps = smoothstep(0.72, 0.96,
        swell * 0.62 + chop * 0.48 + rough * 0.22);
    let splash = smoothstep(0.88, 0.99, swell * 0.5 + chop * 0.7) * gusts;
    let foam = vec3f(0.60, 0.95, 1.0) * mix(0.40, 1.05, day);
    shaded = mix(shaded, foam, caps * packWhitecapStrength * skyLight);
    shaded = shaded + foam * (splash * 0.45 * packWhitecapStrength * skyLight);

    // Drift foam: pale blotches from the drift layer, with the chop's grain.
    let gathered = drift * 0.5 + chop * 0.35 + abs(swell) * 0.4;
    let driftFoam = smoothstep(0.55, 0.9, gathered) * packWindStrength;
    let pale = vec3f(0.62, 0.80, 1.0) * mix(0.5, 1.05, day);
    return mix(shaded, pale,
        driftFoam * packDriftFoamStrength * skyLight * 0.7);
}

fn bloxdLiquidLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    if (normalize(l.normal).y >= 0.5 && bloxdLit()) {
        // Stand-in layer values; feed W3's pack_layers here.
        let layers = vec4f(0.0);
        let sun = bloxdSunDirection();
        let day = select(1.0, smoothstep(-0.08, 0.18, sun.y),
            dot(sun, sun) > 0.25);
        out.colour += pack_foamLayers(layers, day, l.skyLight);
    }
    return out;
}
```

**調整。** `packWhitecapStrength` 0.08 は意図的に控えめです — 0.2 は嵐に読めます。`packWindStrength` の引き上げとペアにしてください。波頭グローの `vec3f(0.04, 0.30, 0.32)` が青緑なのは、水体を通る光を模している*から*です。白いティントは泡に読まれます。

**失敗と対処。** 湖全体が一様に泡だらけ: 白波の閾値がレイヤーブレンドの範囲を下回りました — `smoothstep(0.72, 0.96, …)` を `swell·0.62 + chop·0.48 + rough·0.22` が実際に届く範囲に再センタリングしてください (1 回だけ色に書き出して確かめるとよい)。屋内でも泡: `skyLight` ゲートがありません。

## W10. 深さ: 吸収、不透明度、strict の下限

**効果。** 本物の水底の上で濃く不透明になる水: 浅い棚は緑〜シアンのまま、深い中心は青へ — 液体限定の深度読み取りを使います。`BLOXD_SCENE_DEPTH` がない場所 (terrain 系バリアントには決してありません) では、定数の想定深度が同じコード経路を保ちます。

**数学的原理。** Beer–Lambert 吸収 `1 − exp(−thickness·k)`: 「深い」ティントの割合は、目が見通す水の量とともに増えます。厚みは `bloxdOpaqueBehind()` から来ます。上面では底までの落下距離 (`position.y − behind.position.y`)、側面では視線光線に沿った残り距離 (`behind.distance − distance(eye, position)`)、ミス (`behind.hit == false`、背後は空) は大きな定数へフォールバックします。ゲーム自身のコーナーシェーディング (水の頂点 AO) は、既定の水色を割り切ることで生き残ります: `surface.colour / DEFAULT_WATER` は純粋なシェーディング項を残し、自分のティントと掛け合わせます。不透明度は深さとともに (2 つのアルファの間で) 上がり、— 意図的にフレネルでは*なく* — 浅い角度へ向かって一様に上がります。そして strict ゲームでは、エンジン自身のアルファより透明な水には決してなりません。

```wgsl
const packDefaultWater = vec3f(0.5, 0.5, 0.8); // the game's water colour
const packShallowTint = vec3f(0.2, 0.7, 0.72);
const packDeepTint = vec3f(0.07, 0.2, 0.58);
const packDeepening = 0.2;       // per block: 18% deep at 1 block
const packShallowAlpha = 0.45;   // opacity head-on, shallow
const packDeepAlpha = 0.82;      // and deep
const packAlphaFade = 0.6;       // one to the other per block
const packGrazingAlpha = 0.5;    // grazing: this far towards opaque

fn bloxdLiquidSurface(s: BloxdSurfaceIn) -> BloxdSurface {
    var out = bloxdDefaultSurface(s);
    if (s.flags.emissive) {
        return out;   // lava and other glowing liquids: leave them alone
    }
    let normal = normalize(s.normal);
    let top = normal.y >= 0.5;
    let eye = bloxdEyePosition();

    // How much water the eye looks through.
    #ifdef BLOXD_SCENE_DEPTH
    let behind = bloxdOpaqueBehind();
    let through = behind.distance - length(eye - s.position);
    let depth = select(through, s.position.y - behind.position.y, top);
    let thickness = select(64.0, max(depth, 0.0), behind.hit);
    #else
    const packAssumedDepth = 3.0;   // blocks, everywhere
    let thickness = packAssumedDepth;
    #endif

    // Deeper water is bluer; keep the game's corner shading.
    let deep = 1.0 - exp(-thickness * packDeepening);
    let corner = s.colour / packDefaultWater;
    out.colour = mix(packShallowTint, packDeepTint, deep) * corner;

    // More opaque when deeper, and evenly towards grazing (not by fresnel).
    #ifdef BLOXD_ALPHA
    let toEye = normalize(eye - s.position);
    let grazing = 1.0 - saturate(abs(dot(normal, toEye)));
    var alpha = mix(packShallowAlpha, packDeepAlpha,
        1.0 - exp(-thickness * packAlphaFade));
    alpha = mix(alpha, 1.0, grazing * packGrazingAlpha);
    #ifdef BLOXD_STRICT
    // Strict games: never easier to see through than the game's water.
    alpha = max(alpha, s.alpha);
    #endif
    out.alpha = clamp(alpha, 0.0, 1.0);
    #endif
    return out;
}
```

**リファレンスの順序で見る、不透明度スタックの全容。** 上のリストは水深コアだけを示しています。出荷版の `bloxdLiquidSurface` は、1 つの場所で 5 つの項を — 機能ごとに 1 つずつ — 積み上げます: 水深ボディ (`SHALLOW_ALPHA`→`DEEP_ALPHA`、厚さで) → 均一なグレージングミックス → `SPARKLES` 時、固定テクセルは不透明度を**加算** (`+ glint.x · TEXEL_GLINT · TEXEL_GLINT_ALPHA` — 光るテクセルは、下に貼られたデカルではなく、表面*の上*に乗った光として読まれる。W8) → `BLOXD_SCENE_DEPTH` 時、岸の泡は**max** (`max(alpha, foam · FOAM_OPACITY)` — 泡は決して透けない。W11) → その後でようやく strict の下限とクランプ。足してから max、ネストした mix は使わない — 各機能はちょうど 1 項だけ寄与し、他に触れずに切り替えられます。

**制約。** `bloxdOpaqueBehind()` は surface/light フックからのみ、かつ `BLOXD_SCENE_DEPTH` が定義されている場所でのみ呼べます — 常に liquid バリアントで、terrain では決してありません。他に深度バッファはありません: これで地形同士のソフトシャドウも、被写界深度も作れません。

**調整。** `packDeepening` 0.15–0.35 (0.2 ≈ 5 ブロックで 63% 深い)。2 つのアルファはゲーム自身の値を挟む必要があります。そうしないと strict の下限がどちらかを嘘にします。ゲーム内で `s.alpha` を確認してください。`packGrazingAlpha` が存在するのは、フレネル駆動の不透明度が遠くの水を鏡にするからです — 一様な浅い角度項の方が水らしく読めます。

**失敗と対処。** 水底の上で水が黒い: 上面が必要なのは垂直方向の落下距離なのに `through` (距離) を使いました — `select` を保ってください。泡のない岸は問題なく見えても、張り出しの*下の*岸が深く明滅する: そこでの `behind.position` は張り出しの裏面です。W11 の深さフェードが処理します。

## W11. 岸の泡

**効果。** 水際に寄り添う泡の帯 — *岸の形*に沿い、出たり引いたりし、テクセルごとに独自の粒と泡のサイクルを持つ — 岸についての情報は `bloxdOpaqueBehind()` だけから得ます。

**数学的原理。** 水のテクセルを貫く視線は、その背後の不透明な面に当たります: ブロックの**側面** (x か z が整数)、岸の**上面** (整数の y、水面のすぐ下)、または底。どれかを分類し (整数オフセット `abs(behind − round(behind)) < 0.05`。背後面の法線が同点を決める)、岸の平面がどこにあるかが分かります。その平面までのテクセルの距離を**視線方向に射影短縮したもの** (`gap = reach · max(along/across, 1)`) が、目に実際に見える岸までの距離です。この gap への `smoothstep` 帯が泡です。光線が岸の*下に*届かなければならない場所ではフェードアウトし (`deepest` 項)、岸に沿って位相が進む正弦でラップし、各テクセルは固定ハッシュ (`grain`) と遅い泡の正弦で届く距離を揺らします。波の高さが縁を押すため、泡はうねりと一緒に呼吸します。

```wgsl
// (pack_hashCell as in W8; pack_valueNoiseSlope's family not needed here)
fn pack_hashCell(cell: vec3i) -> vec3f {
    var v = bitcast<vec3u>(cell) * 1664525 + 1013904223;
    v.x += v.y * v.z;
    v.y += v.z * v.x;
    v.z += v.x * v.y;
    v ^= v >> vec3u(16);
    v.x += v.y * v.z;
    v.y += v.z * v.x;
    v.z += v.x * v.y;
    return vec3f(v >> vec3u(8)) / 16777216.0;
}
// 0-1 through a cycle that runs a whole number of times an hour, so the
// timer's hourly wrap never jumps (bloxdSeconds() wraps at 3600 s).
fn pack_hourCycle(cyclesPerHour: f32, offset: f32) -> f32 {
    let hour = (bloxdSeconds() % 3600.0) / 3600.0;
    return fract(hour * floor(cyclesPerHour) + offset);
}

const packBlockTexels = 8.0;
const packFoamWidth = 0.7;        // blocks out from the shore
const packFoamSolid = 0.45;       // solid this share, then fading
const packFoamGrain = 0.3;        // each texel's reach varies by
const packFoamBubble = 0.08;      // and swings by, each 7.5-15 s
const packFoamLap = 0.15;         // share of width it laps by
const packFoamLapSeconds = 7.0;   // every this many seconds
const packShoreDepth = 0.8;       // bank depth where foam is gone

// Foam on a top texel, by how far its centre is from the shore its eye ray
// meets under water. Models never sit on whole blocks, so get none.
fn pack_shoreFoam(centre: vec3f, behind: vec3f, behindNormal: vec3f,
    waveHeight: f32, texel: vec3i) -> f32 {
    let view = normalize(centre - bloxdEyePosition());
    if (view.y >= 0.0) {
        return 0.0;
    }

    // What's behind is a side at a whole x or z, or the bank's top at a
    // whole y; its facing, unreliable at edges, only breaks ties.
    let below = centre.y - behind.y;
    let off = abs(behind - round(behind));
    let facing = abs(behindNormal);
    let sideX = off.x < 0.05;
    let sideZ = off.z < 0.05;
    let level = off.y < 0.05;
    let bank = level && below < 0.3;
    let side = (sideX || sideZ) && (!level || max(facing.x, facing.z) > 0.9);
    if (!bank && !side) {
        return 0.0;
    }

    // The side's plane; for the bank's top, its edge's: the nearer of the
    // whole x and z.
    let alongX = select(sideX && (!sideZ || facing.x >= facing.z),
        off.x <= off.z, bank);
    let reach = select(abs(centre.z - round(behind.z)),
        abs(centre.x - round(behind.x)), alongX);
    let across = max(select(abs(view.z), abs(view.x), alongX), 1e-4);
    let along = select(abs(view.x), abs(view.z), alongX);
    let gap = reach * max(along / across, 1.0);

    // Fades by how deep the ray from the texel's far side meets the side,
    // gone by packShoreDepth, so no ray reaches under the bank to the floor.
    let deepest = (reach + 0.5 / packBlockTexels) * -view.y / across;
    let shown = saturate(1.0 - deepest / packShoreDepth);

    // The band laps in and out, a little later further along the shore, and
    // each texel's reach has a fixed grain and bubbles on their own cycles.
    let random = pack_hashCell(texel + vec3i(0, 77, 0));
    let world = (vec3f(texel) + 0.5) / packBlockTexels;
    let lapCycle = pack_hourCycle(3600.0 / packFoamLapSeconds, 0.0);
    let lap = 1.0
        + packFoamLap * sin(bloxdTau * lapCycle + (world.x + world.z) * 0.6);
    let band = packFoamWidth * lap;
    let bubbleCycle = pack_hourCycle(240.0 + random.y * 240.0, random.z);
    let bubble = sin(bloxdTau * bubbleCycle);
    let edge = gap + (random.x - 0.5) * packFoamGrain + bubble * packFoamBubble
        - waveHeight * 0.05;
    return (1.0 - smoothstep(band * packFoamSolid, band, edge)) * shown;
}

// Wiring it in (surface hook; the light hook mixes FOAM_COLOUR by water.foam).
const packFoamOpacity = 0.9;
const packFoamColour = vec3f(0.93, 0.97, 1.0);
var<private> packFoam: f32 = 0.0;

fn bloxdLiquidSurface(s: BloxdSurfaceIn) -> BloxdSurface {
    var out = bloxdDefaultSurface(s);
    #ifdef BLOXD_SCENE_DEPTH
    if (!s.flags.emissive && normalize(s.normal).y >= 0.5) {
        let behind = bloxdOpaqueBehind();
        if (behind.hit) {
            // The facing of what's behind, from its slope across the screen.
            // Sign-independent: only abs() is ever used (see the note below).
            let across = cross(dpdx(behind.position), dpdy(behind.position));
            let behindNormal = across / max(length(across), 1e-12);
            let normal = normalize(s.normal);
            let centre = s.position;   // (the texel centre: see W8)
            let inside = floor(s.position * packBlockTexels - normal * 0.5);
            let texel = vec3i(inside)
                + bloxdRenderOffset() * i32(packBlockTexels);
            packFoam = pack_shoreFoam(centre, behind.position, behindNormal,
                0.0, texel);
            #ifdef BLOXD_ALPHA
            out.alpha = clamp(max(out.alpha,
                packFoam * packFoamOpacity), 0.0, 1.0);
            #endif
        }
    }
    #endif
    return out;
}
```

**導関数法線の注意点。** `cross(dpdx(p), dpdy(p))` は背後の面の法線を再構築します — ただしエンジンのアナライザは **`dpdy` を反転させます** (画面 y は下向きのため)。そのため外積は面の外側ではなく内側を向くことがあります。リファレンスパックが使うのはその*絶対*値だけです (分類の同点決定)。符号付きの向きが必要なら、上向きが分かっているジオメトリで `select(n, -n, dot(n, vec3f(0.0, 1.0, 0.0)) < 0.0)` と反転してください — しなくても `abs()` でリファレンスは十分機能しました。また、emissive のものを含め、あらゆる早期 `return` の**前に**計算してください: 導関数は隣接ピクセルの値を読むため、`behind` の計算より前に早期リターンするヘルパー起動は、クアッド共有の導関数をゴミにします。

**なぜ `hourCycle` か。** `bloxdSeconds()` は 3600 でラップします。生の秒でキーしたラップの正弦は 1 時間に 1 回ジャンプします。`fract(hour · floor(cyclesPerHour))` にキーすると、1 時間に*ちょうど*整数回サイクルが回るため、ラップは目に見えません。(パターンと代替案: [数式小技集](math.md)。)

**調整。** `packFoamWidth` 0.4–1.5 ブロック。`packFoamSolid` 0.3–0.6 が縁を形づくります (中実の芯、速いフェード)。`packFoamGrain` 0.3 はテクセルの届く距離が ±0.15 ブロック変動することを意味します — 石の多い岸では上げてください。`packShoreDepth` を小さく (0.5) すると、急な岸から泡が引きます。

**失敗と対処。** 泡が岸ではなく*カメラ*に追従する: `centre` にはレンダー位置を使い、ハッシュにはワールドテクセルを使いました — フレームを混ぜると岸が揺れます。一貫性を保ってください (ジオメトリにはレンダー位置、ハッシュにはワールドテクセル、というのが機能する組み合わせです)。ボート/プレイヤーの下に泡: 彼らはモデルです — `behind` はその背後の地形なので、泡は透けて見えます。許容範囲です。島のまわりが一様な幅の泡: それこそが狙いです — *帯*は一様で、粒は一様ではありません。`packFoamGrain`/`packFoamBubble` を上げてください。

## W12. surface → light への受け渡し

**効果。** surface フックの解析のすべて — レイヤー、さざ波法線、厚み、泡、グリント — を、**同じフラグメント内で**後に走る light フックへ、何も再計算せずに届けます。

**数学的原理。** 両方のフックは同じフラグメントシェーダーに接ぎ木されます: surface フックはシェーダー途中 (フォグの混合前)、light フックは最後です ([フック呼び出しの内部](../internals/hook-invocation.md))。そのため、surface フックが書き込むモジュールスコープの `var<private>` (WGSL ではゼロ初期化) を、light フックは同じフラグメントについて読めます。構造体内の条件付きフィールド (`#ifdef`) が、strict と機能オフのバリアントをコンパイル可能に保ちます。

```wgsl
// ---- helpers: hash + noise (W1), layers + normal (W3-W4) ----
fn pack_hash2(cell: vec2f) -> f32 {
    var p3 = fract(cell.xyx * 0.1031);
    p3 = p3 + dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}
fn pack_valueNoiseSlope(position: vec2f) -> vec3f {
    let i = floor(position);
    let f = fract(position);
    let w = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
    let dw = 30.0 * f * f * (f * (f - 2.0) + 1.0);
    let a = pack_hash2(i);
    let b = pack_hash2(i + vec2f(1.0, 0.0));
    let c = pack_hash2(i + vec2f(0.0, 1.0));
    let d = pack_hash2(i + vec2f(1.0, 1.0));
    let k = a - b - c + d;
    let value = a + (b - a) * w.x + (c - a) * w.y + k * w.x * w.y;
    return vec3f(value, dw * vec2f(b - a + k * w.y, c - a + k * w.x));
}
// PCG3D, for the shore foam's per-texel random.
fn pack_hashCell(cell: vec3i) -> vec3f {
    var v = bitcast<vec3u>(cell) * 1664525 + 1013904223;
    v.x += v.y * v.z;
    v.y += v.z * v.x;
    v.z += v.x * v.y;
    v ^= v >> vec3u(16);
    v.x += v.y * v.z;
    v.y += v.z * v.x;
    v.z += v.x * v.y;
    return vec3f(v >> vec3u(8)) / 16777216.0;
}
fn pack_hourCycle(cyclesPerHour: f32, offset: f32) -> f32 {
    let hour = (bloxdSeconds() % 3600.0) / 3600.0;
    return fract(hour * floor(cyclesPerHour) + offset);
}

const packWindAngle = 45.0;
const packFlowSpeed = 1.5;
const packWaveSpeed = 0.65;
const packChopFlow = 0.5;
const packWaveTilt = 0.06;
const packDriftTilt = 0.09;
const packChopTilt = 0.018;
const packFoamWidth = 0.7;
const packFoamSolid = 0.45;
const packFoamGrain = 0.3;
const packFoamBubble = 0.08;
const packFoamLap = 0.15;
const packFoamLapSeconds = 7.0;
const packShoreDepth = 0.8;

struct PackWaterLayers {
    waves: vec3f,
    rough: f32,
    drift: vec3f,
    chop: vec3f,
}
fn pack_layers(world: vec2f, time: f32) -> PackWaterLayers {
    let wind = vec2f(cos(radians(packWindAngle)), sin(radians(packWindAngle)));
    let rough = pack_valueNoiseSlope(world * 0.07
        + vec2f(time * 0.03, -time * 0.02));
    let drift = pack_valueNoiseSlope(world * 0.55
        + vec2f(time * 0.15, -time * 0.11));
    let carried = world + wind * (packFlowSpeed * packChopFlow * time);
    let chop = pack_valueNoiseSlope(carried * 2.4
        + vec2f(time * 0.7, time * 0.45));
    let t = time * packWaveSpeed;
    let swirl = pack_valueNoiseSlope(world * 0.28 + vec2f(t * 0.035, t * 0.03)).yz;
    let warped = world + vec2f(-swirl.y, swirl.x) * 0.84 + wind * (t * 0.035);
    let flowing = warped + wind * (packFlowSpeed * time);
    let phase = dot(flowing, wind) * 1.4 + t * 1.35;
    let waves = vec3f(sin(phase) * 0.38, wind * (cos(phase) * 0.38 * 1.4));
    return PackWaterLayers(waves, rough.x,
        vec3f(drift.x, drift.yz * 0.55), vec3f(chop.x, chop.yz * 2.4));
}
fn pack_rippleNormal(normal: vec3f, layers: PackWaterLayers) -> vec3f {
    if (normal.y < 0.5) {
        return normal;
    }
    let gusts = 0.65 + 0.7 * layers.rough;
    let tilt = (layers.waves.yz * packWaveTilt + layers.chop.yz * packChopTilt)
        * gusts + layers.drift.yz * packDriftTilt;
    return normalize(vec3f(tilt.x, 1.0, tilt.y));
}
// Shore foam (W11, abridged: full version above).
fn pack_shoreFoam(centre: vec3f, behind: vec3f, behindNormal: vec3f,
    waveHeight: f32, texel: vec3i) -> f32 {
    let view = normalize(centre - bloxdEyePosition());
    if (view.y >= 0.0) {
        return 0.0;
    }
    let off = abs(behind - round(behind));
    let facing = abs(behindNormal);
    let sideX = off.x < 0.05;
    let sideZ = off.z < 0.05;
    let level = off.y < 0.05;
    let bank = level && (centre.y - behind.y) < 0.3;
    let side = (sideX || sideZ) && (!level || max(facing.x, facing.z) > 0.9);
    if (!bank && !side) {
        return 0.0;
    }
    let alongX = select(sideX && (!sideZ || facing.x >= facing.z),
        off.x <= off.z, bank);
    let reach = select(abs(centre.z - round(behind.z)),
        abs(centre.x - round(behind.x)), alongX);
    let across = max(select(abs(view.z), abs(view.x), alongX), 1e-4);
    let along = select(abs(view.x), abs(view.z), alongX);
    let gap = reach * max(along / across, 1.0);
    let deepest = (reach + 0.5 / 8.0) * -view.y / across;
    let shown = saturate(1.0 - deepest / packShoreDepth);
    let random = pack_hashCell(texel + vec3i(0, 77, 0));
    let lapCycle = pack_hourCycle(3600.0 / packFoamLapSeconds, 0.0);
    let band = packFoamWidth
        * (1.0 + packFoamLap * sin(bloxdTau * lapCycle));
    let bubbleCycle = pack_hourCycle(240.0 + random.y * 240.0, random.z);
    let edge = gap + (random.x - 0.5) * packFoamGrain
        + sin(bloxdTau * bubbleCycle) * packFoamBubble - waveHeight * 0.05;
    return (1.0 - smoothstep(band * packFoamSolid, band, edge)) * shown;
}

const packReflectivity = 0.6;

// What the surface hook leaves the light hook.
struct PackWaterSurface {
    layers: PackWaterLayers,
    centre: vec3f,    // of the fragment's texel
    toEye: vec3f,     // from there
    rippled: vec3f,   // the normal, tilted by the layers
    thickness: f32,   // of the water the eye looks through
    foam: f32,        // with BLOXD_SCENE_DEPTH, else 0
    sheen: f32,
}
var<private> packWater: PackWaterSurface;

const packBlockTexels = 8.0;

// The centre of the texel a point on a face is in, on the face's plane.
fn pack_texelCentre(position: vec3f, normal: vec3f) -> vec3f {
    let texel = floor(position * packBlockTexels - normal * 0.5);
    let centre = (texel + 0.5) / packBlockTexels;
    return centre - normal * dot(centre - position, normal);
}

fn bloxdLiquidSurface(s: BloxdSurfaceIn) -> BloxdSurface {
    var out = bloxdDefaultSurface(s);
    #ifdef BLOXD_SCENE_DEPTH
    // Before any return, as derivatives read neighbouring pixels: helper
    // invocations must reach this line too (see the W11 caveat).
    let behind = bloxdOpaqueBehind();
    let across = cross(dpdx(behind.position), dpdy(behind.position));
    let behindNormal = across / max(length(across), 1e-12);
    #endif
    if (s.flags.emissive) {
        return out;
    }
    let normal = normalize(s.normal);
    let top = normal.y >= 0.5;
    let centre = pack_texelCentre(s.position, normal);
    let world = centre + vec3f(bloxdRenderOffset());

    var layers = PackWaterLayers(vec3f(0.0), 0.0, vec3f(0.0), vec3f(0.0));
    if (top) {
        layers = pack_layers(world.xz, bloxdSeconds() % 3600.0);
    }
    let eye = bloxdEyePosition();
    #ifdef BLOXD_SCENE_DEPTH
    let through = behind.distance - length(eye - s.position);
    let depth = select(through, s.position.y - behind.position.y, top);
    let thickness = select(64.0, max(depth, 0.0), behind.hit);
    var foam = 0.0;
    if (top && behind.hit) {
        let inside = floor(s.position * packBlockTexels - normal * 0.5);
        let texel = vec3i(inside)
            + bloxdRenderOffset() * i32(packBlockTexels);
        foam = pack_shoreFoam(centre, behind.position, behindNormal,
            layers.waves.x, texel);
    }
    #else
    let thickness = 3.0;
    let foam = 0.0;
    #endif
    let toEye = normalize(eye - centre);
    let rippled = pack_rippleNormal(normal, layers);
    packWater = PackWaterSurface(layers, centre, toEye, rippled,
        thickness, foam, 0.0);
    out.colour = s.colour;
    #ifdef BLOXD_ALPHA
    out.alpha = mix(0.45, 0.82, 1.0 - exp(-thickness * 0.6));
    #ifdef BLOXD_SCENE_DEPTH
    out.alpha = clamp(max(out.alpha, foam * 0.9), 0.0, 1.0);
    #endif
    #endif
    return out;
}

const packFoamColour = vec3f(0.93, 0.97, 1.0);

fn bloxdLiquidLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    if (l.flags.emissive) {
        // Glowing liquids (lava) light themselves: plain solid lighting.
        return bloxdDefaultLight(s, l);
    }
    var out = bloxdDefaultLight(s, l);
    // Almost fully fogged: the game's colour will do.
    if (1.0 - l.fogAlpha < 0.02) {
        return out;
    }
    // Only on faces seen from outside the water.
    if (dot(normalize(l.normal), packWater.toEye) > 0.0) {
        let n = packWater.rippled;
        let mirrored = reflect(-packWater.toEye, n);
        out.colour = out.colour * 0.9 + mirrored * 0.1 * packReflectivity;
        #ifdef BLOXD_SCENE_DEPTH
        out.colour = mix(out.colour, packFoamColour, packWater.foam);
        #endif
    }
    return out;
}
```

**受け渡しの規則。**
- light フックは*同じフラグメントについて* surface フックの後に走ります — フラグメント間や描画間で成り立つと仮定しないでください。
- `var<private>` はゼロで始まります: surface フックを持たないバリアント (または書き込み前に早期リターンするバリアント) のパックでも、健全なゼロを読みます。
- 構造体は**早期 return の前に**書いてください。そうしないと、後続フラグメントのヘルパー起動が導関数を汚染し (W11 の注意点)、自分の light フックが古いゼロを読みます。
- 条件付きフィールド: 追加フィールドは、エンジン自身の構造体とまったく同じように `#ifdef` で囲んでください ([プリプロセッサ](../api/preprocessor.md))。

**失敗と対処。** 前のフレームの値が明滅する: すべてのフラグメントで実行されない分岐の中でグローバルを書きました — 呼び出しごとに完全なデフォルトを書いてください。水中から見て水が白い: `dot(normal, toEye) > 0` の外側チェックが、あなたの法線規約に対して逆です。

## 調整表 (リファレンス値であって標準値ではない)

リファレンスパックの水の定数 — どの値もそのパックの*選択*です。動作する範囲とともに掲載するので、盲目的に継承する代わりに、自分の空と風に合わせて再調整してください:

| 定数 | リファレンス | 範囲 | 制御 |
|---|---|---|---|
| `WAVE_SPEED` / `FLOW_SPEED` | 0.65 / 1.5 | 0.3–1.2 / 0.5–3 | アニメーション速度 / 風下への流れ (ブロック/秒) |
| `WAVE_TILT` / `DRIFT_TILT` / `CHOP_TILT` | 0.06 / 0.09 / 0.018 | 0.03–0.15 | レイヤーごとの法線の傾き |
| `WIND_ANGLE` / `WIND_STRENGTH` | 45° / 0.66 | 0–360° / 0–1 | 風向き / 波紋と泡のスケール |
| `RING_STRENGTH` | 0.35 | 0–1 | 波紋の振幅 |
| `REFLECTIVITY` | 0.6 | 0.3–0.9 | 映し込む空の混合割合 |
| `SUN_GLINT` | 0.5 | 0.2–1.0 | グリントのローブ |
| `TEXEL_GLINT_SHARE` / `TEXEL_GLINT_FOCUS` / `TEXEL_GLINT_ALPHA` | 0.3 / 450 / 0.6 | 0.15–0.5 / 300–700 / 0.3–0.8 | まばらに光るテクセル / その幅 / それが加える不透明度 |
| `SHALLOW_TINT` / `DEEP_TINT` / `DEEPENING` | W10 参照 | — | 吸収の色と速さ |
| `SHALLOW_ALPHA` / `DEEP_ALPHA` / `GRAZING_ALPHA` | 0.45 / 0.82 / 0.5 | — | 不透明度、深さと浅い角度 |
| `WHITECAP_STRENGTH` / `CREST_GLOW_STRENGTH` / `DRIFT_FOAM_STRENGTH` | 0.08 / 0.5 / 0.32 | 0–0.3 / 0–1 / 0–0.6 | W9 のレイヤー |
| `FOAM_WIDTH` / `FOAM_SOLID` / `FOAM_GRAIN` / `FOAM_BUBBLE` / `FOAM_LAP` | W11 参照 | — | 岸の帯 |

## パフォーマンスの注記

- 完全システムのコストは**テクスチャ読み出しゼロ**です: フラグメントあたり、ノイズ勾配 1 回 4 ハッシュ × ~6 回 + 正弦 6 回。計測なしの助言として: まずうねりとグリント 1 つをリリースし、レイヤーを足したら再計測してください ([パフォーマンス](../guides/performance.md))。
- 距離でゲート: リファレンスのスパークル項は 24→70 ブロックでフェードします (`near`)。波紋とテクセルグリントも同様に。
- light フックの `fogAlpha` 早期リターンは、フォグが既に勝ったときにシェーディングをすべてスキップします — ほぼ無料の地平線の水。
- `#ifdef` の機能スイッチ (`SPARKLES`, `RINGS`, …) は*あなたのための*作成用スイッチです。どのパックをリリースするかを変えるもので、1 つのパックの実行時コストを変えるものではありません (スイッチの位置ごとに、別のコンパイル済みパックになります)。

## 関連

- [水を自然に見せる方法](../guides/water.md) — このページが土台にするフレネル/グリントの基本
- [液体のレシピ](liquids.md) — 池全体に効くシンプルな効果
- [数式小技集](math.md) — ここで使うハッシュ、ノイズ、サイクル
- [パックの設計](../guides/architecture.md) — 文脈としての surface→light 受け渡し
- [空・太陽・月のレシピ](sky.md) — プライベートな鏡が模す空
