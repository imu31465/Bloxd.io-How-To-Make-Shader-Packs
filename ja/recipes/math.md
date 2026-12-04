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

同じセルから**4 番目の**独立な値が必要ですか? 遠くのセルをハッシュしてください: `pack_hashCell(cell + vec3i(0, 1048576, 0)).x`。オフセットは任意ですが、大きくなければなりません — 小さなオフセットは基本ハッシュと相関します。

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
