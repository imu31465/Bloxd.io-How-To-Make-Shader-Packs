# 数式小技集

> 対象API: 5 · 検証状況: Verified (v5 移植済み — 動作は同一ビルドで実機確認を推奨)

レシピの部品になる数式断片。`smoothstep`・`pow`・三角波など。


```wgsl
// Smooth quantization of 0..1 (n steps)
fn pack_bands(x: f32, n: f32) -> f32 { return floor(x * n) / n; }

// 2-level threshold (toon shadow): ±0.02 around the threshold makes steps
// let shadow = smoothstep(0.35, 0.37, level);

// 3-level toon
// let b1 = smoothstep(0.20, 0.24, level);
// let b2 = smoothstep(0.55, 0.59, level);
// let toon = 0.45 + 0.05 * b1 + 0.5 * b2;

// Luma (BT.601)
fn pack_luma(c: vec3f) -> f32 { return dot(c, vec3f(0.299, 0.587, 0.114)); }

// Smooth pulse
fn pack_pulse(d: f32, radius: f32) -> f32 {
    return pow(clamp(1.0 - d / radius, 0.0, 1.0), 2.0);
}

// Triangle wave (0..1..0)
fn pack_triangle(x: f32) -> f32 { return abs(fract(x) * 2.0 - 1.0); }

// Seconds → "slow phase" (for effects that ignore the 3600 s wrap)
// let phase = t * 0.15;
```

## 安定したランダムとノイズ

エンジンは 8 つのノイズ関数 ([関数](../api/functions.md)) を、ノイズテクスチャを読む形で提供します。それでも**パック側の**ハッシュとノイズが必要になる状況が 2 つあります。テクスチャの 256 周期がきれいにカバーしないスケールが欲しいとき、そして — こちらが普通の理由ですが — 複数の効果に*同じ*ランダム値を供給する必要があるとき (グリントするテクセルは、泡が出るのと同じテクセルです)。以下はリファレンスパックの構成部品で、すべてパック側で検証済みの数学です。

### Hash without Sine (2D、1 値)

Dave Hoskins のハッシュ ([shadertoy.com/view/4djSRW](https://www.shadertoy.com/view/4djSRW))。三角関数を使わないため、大きな座標でも性質を保ちます — 古典的な `fract(sin(dot(...)))` ハッシュは失われます。

```wgsl
// One random value in 0-1 per 2D point.
fn pack_hash2(cell: vec2f) -> f32 {
    var p3 = fract(cell.xyx * 0.1031);
    p3 = p3 + dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}
```

### PCG3D (3D、3 値)

Jarzynski and Olano の *Hash Functions for GPU Rendering* (JCGT 2020) より。整数**セル**ごとに 3 つのランダム値 — 「このテクセルが自分の振る舞いを選ぶ」ための主役: グリントの割合、サイクルの位相、泡の粒。*整数*セル (`vec3i`) を与えてください。bitcast が肝です。

```wgsl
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
```

最後の行がハッシュを数値に変えるビットのイディオムです: `v >> vec3u(8)` は各チャンネルの上位 24 ビットを残し (十分な広がりがあり、既にアバランシェ済み)、`/ 16777216.0` — つまり ÷2²⁴ — がそれを 0–1 に写します。

### 1 つのハッシュから多数のストリーム: ソルト付きセル

`hashCell` 1 回の 3 つの乱数は*互いに*独立ですが、**同じセル**をハッシュする 2 つの効果は*同じ* 3 つの値を受け取ってしまいます — グリントするテクセルが、必ず同じ瞬間に泡立つことになります。直すのがリファレンスパックのソルト・イディオムです: 効果ごとに固定オフセットを与えて、ソルトしたセルをハッシュします。**ハッシュ関数 1 つで、必要なだけの独立な乱数ストリームを:**

```wgsl
let glint = pack_hashCell(texel + vec3i(5, 0, 37));      // 水のテクセルグリント
let foam  = pack_hashCell(texel + vec3i(0, 77, 0));      // 岸の泡の粒度
let white = pack_hashCell(texel + vec3i(0, 1048576, 0)).x; // 氷用の 4 番目の値
```

**異なる整数オフセット**ならどれでも非相関のストリームになります: PCG3D は置換ハッシュなので、異なる整数入力は独立にアバランシェします — リファレンスは小さいオフセット (5, 0, 37) や (0, 77, 0) を、遠いオフセットとまったく同じ気軽に使っています。(0, 1048576, 0) のような遠いオフセット (「ずっと上のテクセル」) は念押しです: 他の効果がハッシュしそうな実在の隣接セルと決して衝突せず、ソース上でも意図的だと読めます。*やってはいけない*のは、1 つのソルトを 2 つの効果で使い回すこと — それこそ、このイディオムが防ぐためにある衝突です。

### 値ノイズとその解析的勾配

値ノイズはセルの 4 隅のハッシュを補間します。**5 次**のイージングを使うと補間は 2 回微分可能になり導関数は正確なので、ノイズの傾きは同じ 4 つのハッシュから出ます — 有限差分も、追加のテクスチャ読み出しもありません。`(value, d/dx, d/dy)` の三つ組が水面を傾け ([水のレシピ](water.md))、波のドメインをワープします。

```wgsl
// One random value in 0-1 per 2D point.
fn pack_hash2(cell: vec2f) -> f32 {
    var p3 = fract(cell.xyx * 0.1031);
    p3 = p3 + dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}

// Value noise in 0-1, cubic ease (smooth enough for looks).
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
// Bilinear form: a + (b-a)wx + (c-a)wy + k·wx·wy, k = a-b-c+d, so
// d/dx = w'x·(b - a + k·wy) and d/dy = w'y·(c - a + k·wx).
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
```

エンジンの `bloxdValueNoise2dSlope` は、ノイズテクスチャから同じ `(value, slope)` 形を返します — その 256 周期と量子化が用途に合うならこちらを優先してください。複数の効果が 1 つのハッシュを共有しなければならないときや、任意のスケールが必要なときは、自前で (上のように) 用意します。**ドメインワーピング** — 評価の前にサンプル点を別のノイズの傾きでずらす — は、まっすぐな帯をさまよう帯に変えます。実例は[水のレシピ](water.md) W2 にあります。

## select(): WGSL にない三項演算子

WGSL には **`?:` 演算子がありません**。「この値は条件次第」のすべてが `select()` で、その引数順が定番のバグです — **偽の値が先**です:

```wgsl
select(falseValue, trueValue, condition)   // = condition ? trueValue : falseValue
```

```wgsl
// 太陽の方向、夜は月の (ちょうど反対) — 分岐なし。
let halfway = toEye + select(sun, -sun, moon);
```

スカラー形は三項演算子の代わりです。**ベクトル形は成分ごとの選択**で、ここで本領を発揮します:

```wgsl
// 各軸が自分の符号で進む — 4 つの分岐組み合わせを 1 行で。
let forward = delta > vec2f(0.0);                    // vec2<bool>
let texelStep = select(vec2f(-1.0), vec2f(1.0), forward);
// texelStep.x = delta.x > 0 ? 1 : -1、texelStep.y とは独立
```

これがテクセルずつのマーチ ([雲レシピ C7](clouds.md)) のステップです: 次の縁を x で跨ぐか z で跨ぐか、各軸が自分で決めます。GLSL なら三項演算子 2 つか if の連鎖を書くところを、`select` はベクトル全体を 1 式で済ませます。リファレンスパックの他の形:

```wgsl
select(through, depth, top)        // 上面 ? 底までの落差 : 視線に沿った距離
select(0.0, fade, share < 1.0)     // 雲のカバー: 本当に雲があるときだけ
select(byDay, byNight, moonward)   // 太陽のグリント色か、月のものか
select(1.0, unshadowed, smoothstep(0.0, 0.25, facing))  // 正直さ条項のブレンド
```

**ブランチレスが大事な理由**は速度ではありません (短い分岐はどうせ平坦化されます): `select` は*値として読める*ことです。ネストした `select` から組み立てた色は、量ごとに 1 つの式 — `if` の連鎖で書き換えられる `var` も、フォールスルーも、順序の乱れもありません — だからこそリファレンスパックはシェーディングパイプライン全体を読みやすく保てます。条件は普通に合成できます (`select(a, b, c1 && c2)`)。

**細則。** 条件は `bool` (またはオペランドの長さに合う `vecN<bool>` — 数値の暗黙の真偽はありません) でなければならず、両方の値は同じ型でなければならず、多分岐の形はありません — N 個の値からの選択は 2 択 `select` の連鎖か、`i32` で添え字を引く配列です。

## 計算が丸まる場所: f32()、i32() と式の形

浮動小数点 WGSL の 2 つの事実が、計算がどこで丸まるかを決め、リファレンスパックはその両方にわざわざコメントを付けています (「only set how the maths rounds」— 2 回)。

**1. const 式は最後に 1 回だけ丸まる。** `const` 初期化子内のリテラル同士の演算は WGSL の AbstractFloat — 理想実数 — で評価され、値が具体化される場所で 1 回だけ f32 に丸まります。**実行時の値**に対する同じ演算は**演算ごとに**丸まります。だから `const X = 0.1 * 0.7;` (理想実数どうしの積を正確に計算し、1 回だけ丸める) と、`f32(0.1)` のビットを持つ `a` での `let x = a * 0.7;` (両オペランドは既に丸められ、掛け算でもう一度丸まる) は最下位ビットでずれ得ます。明示的な `f32(...)` が境界を固定します — 値は*キャストの地点で* 32 ビット float になり、その周りは紛れのない f32 演算になります。リファレンスは設定が式に入り込む場所でキャストを挟み、意図を 2 回コメントしています — 「丸め方を決めるだけ」です:

```wgsl
let height = f32(RING_STRENGTH) * 0.04 * (0.6 + 0.4 * f32(WIND_STRENGTH));
let gain = 1.0 + blue * (f32(COOL_GAIN) - 1.0);
```

**2. f32 演算は結合的でない。** 代数的に等しい 2 つの式は異なる丸まり方をします: リファレンスは波紋の外向きベクトルを `away = world - source` (`source = world + lean * 9.0`) として計算します — 同値な `-lean * 9.0` ではなく — そしてその選択は丸めについてだけだと注記しています。長い方の経路では、すべての減算が、関数の残りと同じ丸め方で既に丸められた値の間で起こります。

**経験則。**

- 値が**判断**に使われる場所 — `step`/`smoothstep` の閾値、ハッシュの入力、完全一致比較 — では丸めを固定してください (`f32(K)` を早めに)。そこでの ULP 差はテクセルを反転させ得ますが、色の計算では絶対に現れません。
- `i32(x)` は**ゼロ方向に切り捨て**ます — 「テクセル数にしていくつ」(`i32(ahead)`) には正しく、負数を切り下げたいとき (`floor` を先に) は誤りです。
- 整数オペランドは型が揃っていなければなりません: リファレンスは `bloxdRenderOffset() * i32(BLOCK_TEXELS)` と書きます — `vec3i × i32` であって `vec3i × f32` ではありません。

## 毎時タイマー上のラップ安全なサイクル

`bloxdSeconds()` は 3600 秒ごとにラップします。これを直接アニメーションに使うと、効果は 1 時間に 1 回ジャンプします。修正: **1 時間あたりちょうど整数回**サイクルを回すことで、ラップはサイクルの間に落ちます:

```wgsl
// 0-1 through a cycle that repeats floor(cyclesPerHour) times an hour.
fn pack_hourCycle(cyclesPerHour: f32, offset: f32) -> f32 {
    let hour = (bloxdSeconds() % 3600.0) / 3600.0;
    return fract(hour * floor(cyclesPerHour) + offset);
}
// 7-second lapping: pack_hourCycle(3600.0 / 7.0, 0.0)
// Per-texel 5-10 s glint cycle: pack_hourCycle(360.0 + random.x * 360.0, random.y)
```

`floor` が重要です: 非整数のサイクル数は、時間境界に端数のサイクルを残します — 小さなジャンプですが、やはりジャンプです。オフセット (たとえばテクセルごとのランダム値) は位相をずらし、何も一斉に明滅しないようにします。([時間とアニメーションのレシピ](animation.md)がラップ自体を扱います。*非整数でなければならない*サイクルは、`bloxdSeconds()` を読んで継ぎ目を受け入れるか、意味が「時刻」なら `bloxdSunDirection()` から駆動してください。)

## ルーマ: 2 つの標準、1 つの決断

```wgsl
// BT.601 — the older video standard (what most shader examples use)
fn pack_luma601(c: vec3f) -> f32 { return dot(c, vec3f(0.299, 0.587, 0.114)); }
// BT.709 — relative luminance, the perceptually-current one (the reference pack's)
fn pack_luma709(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }
```

彩度と露出の作業には 709 を優先してください (色彩科学で「ルミナンス」が意味するのはこちらです)。ほんの「だいたいどれくらい明るいか」が必要なだけなら、601 で十分です。差は小さいながらも系統的です — パックごとに 1 つ選び、グレード同士が矛盾しないようにしてください。

## ピークチャンネル

```wgsl
fn pack_peak(c: vec3f) -> f32 { return max(c.r, max(c.g, c.b)); }
```

最も明るいチャンネルです。問いが*「これはクリップせずに明るくなれるか?」*である場所では (ルーマではなく) こちらを使ってください — 不透明度の下限、ホワイトニング (`mix(colour, vec3f(pack_peak(colour)), amount)` は自身のピークへ向かってデサチュレートし、白ではなく淡く読めます)、そして下のソフトクリップ。

## ソフトクリップ: 色相を保ったまま 1 を越える

硬い `clamp` は、明るすぎるグリントを平坦な色の斑に変えます。ソフトクリップは、ピークがニーを越えると**色全体**をスケールダウンし、双曲線に沿って 1 へと寄せます — チャンネルは比率を保ち、色相は生き残ります:

```wgsl
fn pack_peak(c: vec3f) -> f32 { return max(c.r, max(c.g, c.b)); }

fn pack_softClip(colour: vec3f, knee: f32) -> vec3f {
    let top = pack_peak(colour);
    if (top <= knee) {
        return colour;
    }
    let room = 1.0 - knee;
    let squeezed = knee + room * (1.0 - 1.0 / (1.0 + (top - knee) / room));
    return colour * (squeezed / top);
}
```

`knee` 0.85–0.95: イージングの開始位置。1 を大きく超えた値 (グリントの 8) は ~1 まで下がり、純白の長方形に平坦化されることはありません。これがグレードの「トーンマップ」半分です。彩度/中間トーンの半分は[照明のレシピ](lighting.md)にあります。

## 関連

- [関数](../api/functions.md) — エンジンの 8 つのノイズ関数
- [水のレシピ](water.md) — 実働するノイズ勾配、ワーピング、ハッシュ
- [氷のレシピ](ice.md) — テクセル単位のハッシュとデューティサイクル
- [時間とアニメーションのレシピ](animation.md) — 3600 秒ラップほか、時間の事実
