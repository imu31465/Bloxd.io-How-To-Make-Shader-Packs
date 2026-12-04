# 雲のレシピ

> 対象API: 5 · 検証状況: Analyzed (v5 ヘッダーに照らして記述。全コードブロックは WGSL バリデータで 8 バリアントすべてを通過し、オフラインの WebGPU 環境で描画検証済み — 実機検証は未実施)

エンジンは雲を描きません。用意されているのは、パックが 1 回だけ焼き込む **512×512 のクラウドテクスチャ**、それを読み戻す 3 つの関数、そしてネイティブの太陽・月・星を描いたものの裏に隠すための `bloxdSetCloudCover` です。リアルに見える雲は、それを全部Sky フックが描く仕事になります。このページはその手引きです。最初の「雲と認識できる」形から、流れて陰影が付いて地上に影を落とす空まで。

## 各部品の役割

| 部品 | 役割 | 制約 |
|---|---|---|
| `bloxdCloudTexture` フック | テクスチャを 1 テクセルにつき 1 個の `f32` で焼く。`> 0` が「雲」 | 描画の外でテクセルごとに 1 回だけ実行。ノイズは OK。アクセサ、導関数、`discard`、フレーム全体で同じ値を返す関数 (`bloxdSeconds` など)、`bloxdWorldPosition` は不可 |
| `bloxdCloudTexel(texel)` | 焼いた値を読む (512 でラップ) | 焼き込みフックが必要。パックが動く場所ならどこでも呼べる |
| `bloxdCloudSignedDistance(texel)` | 逆の種類のテクセルまでの符号付き Chebyshev 距離 (テクセル単位)。雲の内側は −1…−16、外側は +1…+16、縁をまたぐと ±1 | 読み出し 1 回。「0 はエンジンが求められなかったことを意味する」 |
| `bloxdCloudSignedDistanceAhead(texel, direction)` | 同じ値を「進行方向のテクセルのみ」で数える。その方向へのマーチは次の `abs(r) − 1` 歩を飛ばせる | テクスチャ上のマーチ用 |
| `bloxdSetCloudCover(cover)` | 空のピクセルごとに「覆われている割合」(0 で晴れ、1 で完全に覆う)。星・太陽・月は残った晴れ分だけ描かれる | Sky フック専用。最後の呼び出しが有効 |

すべてを筋の通ったものにするパターンは **1 つのフィールド、3 つの場所** です。

1. **焼き込み** はそのフィールドを閾値でテクスチャに刻みます。符号付き距離はエンジンが代わりに計算してくれる部分です。
2. **Sky フック** は雲を描きます。テクスチャを読み、さらに (縁を滑らかにするため) 同じノイズを連続的に再評価します。ノイズは決定的なので再現できます。
3. **Light フック** は同じテクスチャを同じ world→texel 写像で読むため、地形の影はちょうど雲の下に落ちます。

焼き込みは (パケットのロード時かコード変更時に) 1 回だけなので、風による移動も形の変化も、すべて「**どこを読むか**」で作ります。再焼き込みはしません。

> 太陽・月・星のレシピと cover の仕組みは[空・太陽・月のレシピ](sky.md)で解説しています。このページでも `bloxdSetCloudCover` を使い、ネイティブの天体を雲の裏に隠します。

## C1. 基本的な雲

「雲」と読める最小構成です。周期ノイズ 1 回をテクスチャに焼き、カメラの上の平坦な層に描き、ネイティブの太陽を隠せるだけの不透明度を与えます。

```wgsl
// --- 焼き込み: 閾値処理した周期ノイズ ----------------------------------
// Gradient noise 2D periodic は period ごとに正確にタイルします。
// p の縮尺を「1 period = 512 テクセル」にすればテクスチャは継ぎ目なし。
fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let p = vec2f(texel) * (16.0 / 512.0);          // テクスチャに 16 個のノイズセル
    let n = bloxdGradientNoise2dPeriodic(p, vec2f(16.0), vec2i(0, 0));
    return select(-1.0, 1.0, n.x > 0.60);
}

// --- 空: パターンを平坦な層に描く ---------------------------------------
const packCloudHeight = 192.0;   // 層のワールド Y
const packCloudScale = 8.0;      // テクセルあたりのブロック数 (パターンは 4096 ブロックで反復)

fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    // 層がカメラより上にあり、かつ視線の先にある場合だけ。
    if (sky.direction.y > 0.02) {
        let cam = bloxdWorldPosition(bloxdEyePosition());
        let t = (packCloudHeight - cam.y) / sky.direction.y;
        let hit = cam.xz + sky.direction.xz * t;
        let texel = vec2i(hit / packCloudScale);
        if (bloxdCloudTexel(texel) > 0.0) {
            // ネイティブの太陽・月・星を隠せる程度には不透明に。
            bloxdSetCloudCover(0.95);
            out.colour = vec3f(0.97, 0.97, 0.99);
        }
    }
    return out;
}
```

これが正しく見える理由は 2 つで、すべての雲レイヤーが満たすべき同じ 2 つです。

- **ドームではなく平面。** 高さ `packCloudHeight` の平坦な層と視線の交点を取ると、遠近感はただで付いてきます。雲は地平線に向かって圧縮され、カメラを動かせば正しい視差で動きます。
- **ワールドに固定された写像。** `hit` はワールドのブロック座標なので、雲のパターンはワールドに貼り付きます (`bloxdWorldPosition(bloxdEyePosition())` がカメラのワールド位置。フレーム関数は Sky フックで使えます。「フレーム関数禁止」は焼き込みフックの規則です)。

## C2. リアルな積雲

本命のアップグレードです。有機的な塊にはマルチスケールのノイズ、滑らかで段差のない縁にはフィールドの連続再評価、内部の陰影には焼いたテクスチャの符号付き距離、そして縁が光を向くように太陽側のサンプル。盗むならこのレシピから。

```wgsl
const packCloudHeight = 192.0;   // 層のワールド Y
const packCloudScale = 6.0;      // テクセルあたりのブロック数。パターンは 512 * 6 = 3072 ブロック
const packCloudThreshold = 0.60;

// 雲のフィールド: packCloudThreshold を超えたら雲。継ぎ目なしでタイルする
// 3 オクターブの周期ノイズ。p を 2 倍すると特徴サイズは半分。各 period は
// そのオクターブのテクスチャ上の範囲を割り切るので、3 つとも正確にタイルする。
fn pack_cloudField(p: vec2f) -> f32 {
    // p はテクスチャを [0, 16) に対応させる。1 p 単位 = 16 テクセル = 96 ブロック。
    let region = bloxdGradientNoise2dPeriodic(p * 0.5, vec2f(8.0), vec2i(0, 0));     // 雲域: ~45 テクセル
    let puff = bloxdGradientNoise2dPeriodic(p, vec2f(16.0), vec2i(40, 40));          // 塊: ~22 テクセル
    let detail = bloxdGradientNoise2dPeriodic(p * 2.0, vec2f(32.0), vec2i(120, 120)); // 粒子: ~11 テクセル
    let patchMask = smoothstep(0.40, 0.62, region.x);
    return puff.x * mix(0.84, 1.10, patchMask) + 0.15 * (detail.x - 0.5);
}

// ワールド XZ -> 連続ノイズ座標 (1 p 単位 = 512 * scale / 16 ブロック)。
fn pack_cloudCoords(worldXZ: vec2f) -> vec2f {
    return worldXZ / vec2f(packCloudScale * 16.0);
}

// --- 焼き込み: 同じフィールドを閾値でテクスチャに ------------------------
fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let p = vec2f(texel) / vec2f(f32(bloxdCloudTextureSize)) * vec2f(16.0);
    return select(-1.0, 1.0, pack_cloudField(p) > packCloudThreshold);
}

// --- 空: 太陽側ライティング付きの柔らかい積雲 ----------------------------
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let sunLen = length(bloxdSunDirection());
    let horizonFade = smoothstep(0.02, 0.14, sky.direction.y);
    if (horizonFade <= 0.0) { return out; }

    let cam = bloxdWorldPosition(bloxdEyePosition());
    let t = (packCloudHeight - cam.y) / sky.direction.y;
    let hit = cam.xz + sky.direction.xz * t;

    // 1. 連続フィールドによる滑らかな被覆 (テクセルの段差なし)。
    let v = pack_cloudField(pack_cloudCoords(hit));
    let coverage = smoothstep(packCloudThreshold, packCloudThreshold + 0.07, v);

    // 2. 焼いたテクスチャの符号付き距離による内部の陰影。
    let texel = vec2i(hit / packCloudScale);
    let d = bloxdCloudSignedDistance(texel);          // 内側 -16..-1、外側 +1..+16
    let depth = clamp(-d, 0.0, 16.0);                 // 縁で 1、深い所で 16 以上

    // 3. 太陽側ライティング: 太陽側のテクセルは晴れているか?
    var sunFacing = 0.5;
    if (sunLen > 0.0) {
        let sunDir = bloxdSunDirection() / sunLen;
        let sunAz = normalize(vec2f(sunDir.x, sunDir.z) + vec2f(1e-5, 0.0));
        let dLit = bloxdCloudSignedDistance(texel + vec2i(sunAz * vec2f(6.0 / packCloudScale)));
        sunFacing = select(1.0, 0.0, dLit < 0.0);
    }

    // 4. 色: 光る縁、青灰の雲底、低い太陽では暖色に。
    let sunY = select(0.0, bloxdSunDirection().y / sunLen, sunLen > 0.0);
    let lowness = 1.0 - clamp(sunY * 3.0, 0.0, 1.0);
    let lit = mix(0.72, 1.02, sunFacing);
    let core = mix(1.0, 0.80, smoothstep(3.0, 14.0, depth));
    var cloudColour = vec3f(0.99, 0.99, 1.00) * (lit * core);
    cloudColour = mix(cloudColour, cloudColour * vec3f(1.05, 0.75, 0.55), lowness * 0.6);

    // 5. 合成し、ネイティブの太陽・月・星は隙間からだけ見せる。
    let alpha = coverage * horizonFade;
    out.colour = mix(out.colour, cloudColour, alpha);
    bloxdSetCloudCover(alpha);
    return out;
}
```

各部品が効いている理由:

- **継ぎ目のないタイル。** テクスチャは 512 テクセルごとに反復しないと、`512 × scale` ブロックごとに継ぎ目が出ます。規則は 2 つ。テクスチャを `p ∈ [0, 16)` に対応させた上で、`bloxdGradientNoise2dPeriodic` の period は各オクターブの範囲を割り切ること (8 は 8 を、16 は 16 を、32 は 32 を割り切る。`p * 2` を読むオクターブの範囲は 32)。そして `bloxdValueNoise2d` / `Lattice` は半テクセル縮尺 (特徴 1〜2 テクセル) でしかタイルしないので、それより粗い部分は周期グラジエントノイズで作ること。
- **特徴サイズは period ではなく p の縮尺で決まる。** 1 p 単位は `512 × scale / 16` ブロック、グラジエントノイズの特徴は ~0.7 p 単位。period はテクスチャに何個の反復が収まるかしか決めません。1 オクターブ細かくするには period だけでなく `p` も 2 倍にしてください。
- **シードは無関係な組み合わせを。** period 64 までは「大きい方の period の 2 倍以上離れたシード (mod 256)」なら無関係なノイズになります。近いシードはずれた複製を出すことがあります。上の `(0,0)`、`(40,40)`、`(120,120)` は互いに安全です。
- **閾値が雲量のつまみ。** グラジエントノイズは 0.5 中心で主に 0.2〜0.8 に収まるため、0.55〜0.66 の閾値で約 40% から散在する塊まで掃けます。`packCloudThreshold + 0.07` が縁のぼかし幅です。
- **cover は alpha に追従。** 描いた絵の alpha をそのまま `bloxdSetCloudCover` に渡すと、ネイティブの太陽は薄い雲の向こうで減光し、厚い雲の向こうで消えます。空のリアルさで一番効くのがこの 1 行です。

## C3. 薄い巻雲

異方性ノイズ — 一方の軸で押しつぶし、もう一方で引き伸ばす — に、より高い層と低い alpha を組み合わせます。フィールドを差し替えて描くだけで、残りは C2 と同じです。

```wgsl
const packCirrusHeight = 320.0;
const packCirrusScale = 5.0;      // テクセルあたりのブロック数。パターンは 2560 ブロック

// ストリーク: p.x を圧縮し p.y を伸張する。period (8, 64) はその縮尺での
// テクスチャの範囲を割り切るため、正確にタイルする。
fn pack_cirrusField(p: vec2f) -> f32 {
    let q = vec2f(p.x * 0.5, p.y * 4.0);
    let streak = bloxdGradientNoise2dPeriodic(q, vec2f(8.0, 64.0), vec2i(0, 0));
    let breakUp = bloxdGradientNoise2dPeriodic(q, vec2f(8.0, 64.0), vec2i(60, 60));
    return streak.x * 0.8 + breakUp.y * 0.2;
}

fn pack_cirrusCoords(worldXZ: vec2f) -> vec2f {
    return worldXZ / vec2f(packCirrusScale * 16.0);
}

fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let p = vec2f(texel) / vec2f(f32(bloxdCloudTextureSize)) * vec2f(16.0);
    return select(-1.0, 1.0, pack_cirrusField(p) > 0.60);
}

fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let horizonFade = smoothstep(0.02, 0.18, sky.direction.y);
    if (horizonFade <= 0.0) { return out; }

    let cam = bloxdWorldPosition(bloxdEyePosition());
    let t = (packCirrusHeight - cam.y) / sky.direction.y;
    let hit = cam.xz + sky.direction.xz * t;

    // 薄く柔らかい被覆: 完全な不透明にはしない。
    let v = pack_cirrusField(pack_cirrusCoords(hit));
    let coverage = smoothstep(0.60, 0.78, v) * 0.55;

    // 薄い縁ほど明るく (符号付き距離)。濃い陰影は付けない。
    let texel = vec2i(hit / packCirrusScale);
    let d = bloxdCloudSignedDistance(texel);
    let thin = 1.0 - smoothstep(1.0, 8.0, -d);      // 縁で明るく

    let colour = mix(vec3f(0.96, 0.97, 1.00), vec3f(1.0), thin * 0.4);
    let alpha = coverage * horizonFade;
    out.colour = mix(out.colour, colour, alpha);
    // 巻雲は薄い: cover は控えめに (太陽はまだ輝いて見える)。
    bloxdSetCloudCover(alpha * 0.5);
    return out;
}
```

## C4. 陰影: 太陽側ライティング、銀の縁取り、青灰の雲底

C2 の陰影をさらに推し進め、どの雲の描き込みにも差し込める形に切り出しました (フィールドと焼き込みは C2 と同じ。フックだけ差し替えると違いが分かります)。3 つの材料が `bloxdCloudSignedDistance` に一対一で対応します。

- **深さ** (`-d`。縁で 1、内部で 16 以上) — 厚みが増すほど雲底が青灰に;
- **太陽側サンプル** (太陽方位へ `texel + step` 進んだ点の `d`) — 太陽側が晴れている縁が光る;
- **銀の縁取り** (sun-facing の縁で深さがゼロに近い) — リム光。

```wgsl
const packCloudHeight = 192.0;
const packCloudScale = 6.0;

fn pack_cloudField(p: vec2f) -> f32 {
    let region = bloxdGradientNoise2dPeriodic(p * 0.5, vec2f(8.0), vec2i(0, 0));
    let puff = bloxdGradientNoise2dPeriodic(p, vec2f(16.0), vec2i(40, 40));
    let detail = bloxdGradientNoise2dPeriodic(p * 2.0, vec2f(32.0), vec2i(120, 120));
    let patchMask = smoothstep(0.40, 0.62, region.x);
    return puff.x * mix(0.84, 1.10, patchMask) + 0.15 * (detail.x - 0.5);
}

const packCloudThreshold = 0.60;

fn pack_cloudCoords(worldXZ: vec2f) -> vec2f {
    return worldXZ / vec2f(packCloudScale * 16.0);
}

fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let p = vec2f(texel) / vec2f(f32(bloxdCloudTextureSize)) * vec2f(16.0);
    return select(-1.0, 1.0, pack_cloudField(p) > packCloudThreshold);
}

fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let sunLen = length(bloxdSunDirection());
    let horizonFade = smoothstep(0.02, 0.14, sky.direction.y);
    if (horizonFade <= 0.0) { return out; }

    let cam = bloxdWorldPosition(bloxdEyePosition());
    let t = (packCloudHeight - cam.y) / sky.direction.y;
    let hit = cam.xz + sky.direction.xz * t;
    let texel = vec2i(hit / packCloudScale);

    let v = pack_cloudField(pack_cloudCoords(hit));
    let coverage = smoothstep(packCloudThreshold, packCloudThreshold + 0.07, v);

    // 陰影の入力。
    let d = bloxdCloudSignedDistance(texel);              // 内側 -16..-1
    let depth = clamp(-d, 0.0, 16.0);                     // 縁で 1
    var sunAz = vec2f(1.0, 0.0);
    var sunUp = 1.0;
    if (sunLen > 0.0) {
        let sunDir = bloxdSunDirection() / sunLen;
        sunAz = normalize(vec2f(sunDir.x, sunDir.z) + vec2f(1e-5, 0.0));
        sunUp = sunDir.y;
    }

    // 1. 太陽側ライティング: 太陽側のテクセル。
    let step = vec2i(sunAz * vec2f(6.0 / packCloudScale));
    let dLit = bloxdCloudSignedDistance(texel + step);
    let sunFacing = select(1.0, 0.0, dLit < 0.0);
    // 2. 銀の縁取り: 光る向きの縁のすぐ内側。
    let silver = sunFacing * (1.0 - smoothstep(0.0, 4.0, depth));
    // 3. 青灰の雲底: 深いほど、太陽が高いほど濃く。
    let base = mix(1.0, 0.72, smoothstep(2.0, 16.0, depth) * clamp(sunUp * 2.0, 0.0, 1.0));
    // 4. 距離靄: 雲は地平線の帯に溶ける。
    let haze = horizonFade;

    var shade = mix(base, 1.04, sunFacing * 0.5);
    var cloudColour = vec3f(0.99, 0.99, 1.00) * shade;
    cloudColour += vec3f(1.00, 0.97, 0.88) * silver * 0.35;          // 暖色のリム光
    cloudColour = mix(cloudColour, out.colour, (1.0 - haze) * 0.6);  // 地平線に向かって靄

    let alpha = coverage * haze;
    out.colour = mix(out.colour, cloudColour, alpha);
    bloxdSetCloudCover(alpha);
    return out;
}
```

> `6.0 / packCloudScale` の step は「太陽方向に約 6 ブロック先を見る」ことで、既定の縮尺ではテクセル 1 個です。step を大きくすると厚い板に光が当たり、±step の 2 サンプルで柔らかい 2 色の陰影になります。

## C5. 動く雲とその影

テクスチャは 1 回しか焼かれないため、動きはすべて「**どこを読むか**」で作ります。空と地面を同期させ続ける規則は 2 つです。

- **写像関数は 1 つだけ共有する。** `pack_cloudTexelAt(worldXZ)` が風のオフセットを適用し、Sky フックとすべての Light フックがそれを呼ぶ。影は常に、落としている雲の真下に付きます。
- **風に対して逆向きにオフセットする。** `worldXZ - wind × t` を読むとパターンは風の方向に流れます。

```wgsl
const packCloudHeight = 192.0;
const packCloudScale = 6.0;
const packCloudThreshold = 0.60;

fn pack_cloudField(p: vec2f) -> f32 {
    let region = bloxdGradientNoise2dPeriodic(p * 0.5, vec2f(8.0), vec2i(0, 0));
    let puff = bloxdGradientNoise2dPeriodic(p, vec2f(16.0), vec2i(40, 40));
    let detail = bloxdGradientNoise2dPeriodic(p * 2.0, vec2f(32.0), vec2i(120, 120));
    let patchMask = smoothstep(0.40, 0.62, region.x);
    return puff.x * mix(0.84, 1.10, patchMask) + 0.15 * (detail.x - 0.5);
}

fn pack_cloudCoords(worldXZ: vec2f) -> vec2f {
    return worldXZ / vec2f(packCloudScale * 16.0);
}

// 風: +x 方向に毎秒 4 ブロック、+z に毎秒 1 ブロック。
// すべてのフックが読み通す、ただ 1 つの共有写像。
fn pack_cloudTexelAt(worldXZ: vec2f) -> vec2i {
    let wind = vec2f(4.0, 1.0) * bloxdSeconds();
    return vec2i((worldXZ - wind) / vec2f(packCloudScale));
}

fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let p = vec2f(texel) / vec2f(f32(bloxdCloudTextureSize)) * vec2f(16.0);
    return select(-1.0, 1.0, pack_cloudField(p) > packCloudThreshold);
}

// --- 空: パターンが風と一緒に流れる --------------------------------------
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let horizonFade = smoothstep(0.02, 0.14, sky.direction.y);
    if (horizonFade <= 0.0) { return out; }

    let cam = bloxdWorldPosition(bloxdEyePosition());
    let t = (packCloudHeight - cam.y) / sky.direction.y;
    let hit = cam.xz + sky.direction.xz * t;

    // 連続フィールドも移動後の位置で評価する。
    let v = pack_cloudField(pack_cloudCoords(hit - vec2f(4.0, 1.0) * bloxdSeconds()));
    let coverage = smoothstep(packCloudThreshold, packCloudThreshold + 0.07, v);

    let texel = pack_cloudTexelAt(hit);
    let d = bloxdCloudSignedDistance(texel);
    let depth = clamp(-d, 0.0, 16.0);
    let core = mix(1.0, 0.84, smoothstep(3.0, 14.0, depth));

    let alpha = coverage * horizonFade;
    out.colour = mix(out.colour, vec3f(0.99, 0.99, 1.0) * core, alpha);
    bloxdSetCloudCover(alpha);
    return out;
}

// --- 地形: 頭上の雲と一致する影 ------------------------------------------
// ワールド上の 1 点がどれだけ日向か。1 なら直射、雲の下では減る。
fn pack_sunlight(worldPos: vec3f) -> f32 {
    let sunLen = length(bloxdSunDirection());
    if (sunLen <= 0.0) { return 1.0; }
    let sunDir = bloxdSunDirection() / sunLen;
    if (sunDir.y <= 0.05) { return 1.0; }               // 太陽が低すぎて雲影なし
    // この点から太陽へ向かう光線が雲の層と交わる場所。
    let t = (packCloudHeight - worldPos.y) / sunDir.y;
    if (t < 0.0) { return 1.0; }                        // 層が下にある: 影なし
    let hit = worldPos.xz + sunDir.xz * t;
    let d = bloxdCloudSignedDistance(pack_cloudTexelAt(hit));
    // 柔らかい影の縁。空光の下限を残して真っ黒にしない。
    return mix(0.55, 1.0, smoothstep(-2.0, 2.0, d));
}

fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(surface, light);
    if (bloxdLit()) {
        out.colour *= pack_sunlight(bloxdWorldPosition(light.position));
    }
    return out;
}
```

影の計算は平面交差 1 回です。ワールド上の点から**太陽に向かって**歩き、層の高さに達した地点のテクセルが日向か日陰かを決めます。両方のフックが `pack_cloudTexelAt` を共有しているため、影は雲とまったく同じ風速で地上を滑ります。

## C6. 完成した空

全部盛りです。マルチスケールのフィールド、移動、太陽側の陰影、銀の縁取り、地形とモデルの地上影、そして層の上に飛んでも破綻しない空。これを出発点に調整してください。

```wgsl
const packCloudHeight = 192.0;
const packCloudScale = 6.0;
const packCloudThreshold = 0.60;

fn pack_cloudField(p: vec2f) -> f32 {
    let region = bloxdGradientNoise2dPeriodic(p * 0.5, vec2f(8.0), vec2i(0, 0));
    let puff = bloxdGradientNoise2dPeriodic(p, vec2f(16.0), vec2i(40, 40));
    let detail = bloxdGradientNoise2dPeriodic(p * 2.0, vec2f(32.0), vec2i(120, 120));
    let patchMask = smoothstep(0.40, 0.62, region.x);
    return puff.x * mix(0.84, 1.10, patchMask) + 0.15 * (detail.x - 0.5);
}

fn pack_cloudCoords(worldXZ: vec2f) -> vec2f {
    return worldXZ / vec2f(packCloudScale * 16.0);
}

// 風と、すべてのフックが合意するただ 1 つのテクセル写像。
fn pack_cloudTexelAt(worldXZ: vec2f) -> vec2i {
    let wind = vec2f(4.0, 1.0) * bloxdSeconds();
    return vec2i((worldXZ - wind) / vec2f(packCloudScale));
}

fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let p = vec2f(texel) / vec2f(f32(bloxdCloudTextureSize)) * vec2f(16.0);
    return select(-1.0, 1.0, pack_cloudField(p) > packCloudThreshold);
}

// --- 空 --------------------------------------------------------------------
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let sunLen = length(bloxdSunDirection());
    let cam = bloxdWorldPosition(bloxdEyePosition());

    // 層の下でも上でも動く: フェードは「カメラから見た層への上り」で判定。
    let toLayer = packCloudHeight - cam.y;
    let rising = sky.direction.y * select(f32(1.0), f32(-1.0), toLayer < 0.0);
    let horizonFade = smoothstep(0.02, 0.14, rising);
    if (horizonFade <= 0.0) { return out; }

    let t = toLayer / sky.direction.y;
    let hit = cam.xz + sky.direction.xz * t;
    let texel = pack_cloudTexelAt(hit);

    // 被覆: 連続フィールドを移動後の位置で。
    let v = pack_cloudField(pack_cloudCoords(hit - vec2f(4.0, 1.0) * bloxdSeconds()));
    let coverage = smoothstep(packCloudThreshold, packCloudThreshold + 0.07, v);

    // 陰影: 深さ、太陽側、銀の縁取り。
    let d = bloxdCloudSignedDistance(texel);
    let depth = clamp(-d, 0.0, 16.0);
    var sunAz = vec2f(1.0, 0.0);
    var sunUp = 0.5;
    if (sunLen > 0.0) {
        let sunDir = bloxdSunDirection() / sunLen;
        sunAz = normalize(vec2f(sunDir.x, sunDir.z) + vec2f(1e-5, 0.0));
        sunUp = sunDir.y;
    }
    let dLit = bloxdCloudSignedDistance(texel + vec2i(sunAz * vec2f(6.0 / packCloudScale)));
    let sunFacing = select(1.0, 0.0, dLit < 0.0);
    let silver = sunFacing * (1.0 - smoothstep(0.0, 4.0, depth));

    let lowness = 1.0 - clamp(sunUp * 3.0, 0.0, 1.0);
    let lit = mix(0.74, 1.03, sunFacing * 0.5 + 0.5 * clamp(1.0 - depth / 6.0, 0.0, 1.0));
    let core = mix(1.0, 0.78, smoothstep(3.0, 14.0, depth));
    var cloudColour = vec3f(0.99, 0.99, 1.00) * (lit * core);
    cloudColour += vec3f(1.00, 0.97, 0.88) * silver * 0.30;
    cloudColour = mix(cloudColour, cloudColour * vec3f(1.05, 0.75, 0.55), lowness * 0.6);

    let alpha = coverage * horizonFade;
    out.colour = mix(out.colour, cloudColour, alpha);
    bloxdSetCloudCover(alpha);
    return out;
}

// --- 地面: 同じ雲に追従する影 ------------------------------------------------
fn pack_sunlight(worldPos: vec3f) -> f32 {
    let sunLen = length(bloxdSunDirection());
    if (sunLen <= 0.0) { return 1.0; }
    let sunDir = bloxdSunDirection() / sunLen;
    if (sunDir.y <= 0.05) { return 1.0; }
    let t = (packCloudHeight - worldPos.y) / sunDir.y;
    if (t < 0.0) { return 1.0; }
    let hit = worldPos.xz + sunDir.xz * t;
    let d = bloxdCloudSignedDistance(pack_cloudTexelAt(hit));
    return mix(0.58, 1.0, smoothstep(-2.0, 2.0, d));
}

fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(surface, light);
    if (bloxdLit()) {
        out.colour *= pack_sunlight(bloxdWorldPosition(light.position));
    }
    return out;
}

fn bloxdModelLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(surface, light);
    if (bloxdLit()) {
        out.colour *= pack_sunlight(bloxdWorldPosition(light.position));
    }
    return out;
}
```

## 調整表

| つまみ | 効果 | 雲として読める範囲 |
|---|---|---|
| `packCloudThreshold` | 雲量 | 0.55 (切れ込んだ ~40%) → 0.66 (散在する塊) |
| `packCloudScale` | パターンのワールドサイズ | 4〜10 ブロック/テクセル。反復は `512 × scale` ブロック |
| `packCloudHeight` | 層の高度 | 150〜250。ワールドの建築高度に合わせて上げる |
| オクターブの period | 特徴サイズ | 雲域 ≈ 塊の 3 倍が自然に読める |
| 風ベクトル | 速さと向き | 毎秒 2〜8 ブロック。フィールドと写像で同じ値を |
| cover 係数 | ネイティブ天体の減光 | 雲の裏では 1.0、巻雲では ×0.5 |

## 制限と細則

- **焼き込みは固定。** `bloxdCloudTexture` はパックのロード時 (またはコード変更時) にテクセルごとに 1 回だけ実行されます。風による移動も成長も蒸発も、すべて「読む位置のオフセット」で表現します。焼き込みでは `bloxdSeconds()` をはじめフレーム関数は一切読めません。
- **テクスチャは 512 テクセルで反復。** ワールドには `512 × scale` ブロックのタイルが見えます。既定の 6 ブロック/テクセルなら 3,072 ブロックで、たいていの描画距離より遠いですが、scale を下げるときは地平線に注意。
- **値ノイズは (特徴 1〜2 テクセル以外は) タイルしない。** `bloxdValueNoise2d` と `Lattice` は 256 単位で反復します。512 テクセルのテクスチャでは半テクセル縮尺だけが割り切れます。それより粗い継ぎ目は `bloxdGradientNoise2dPeriodic` で。
- **`bloxdCloudSignedDistance` はテクセル量子化で ±16 打ち切り。** 縁は ~2 テクセルで柔らかくなり、それより広い半影には連続フィールドの方が向いています。
- **cover はピクセル単位で、天体個別ではない。** 星・太陽・月をまとめて減光します。雲の裏ではそれが望みですが、太陽を隠す穴に星を残すことはできません。
- **層は 1 枚の平面。** 本物の雲には高さと体积があります。1 枚の平面は自分と重ならないので、2 枚の層 (C5 のパターンを別フィールドで 2 回) で主要な効果 — 層間の視差と、飛んだとき頭上に残る層 — を擬似再現できます。
- **Light フックはテクスチャを読み、Sky は両方を読む。** Light フックが風のオフセットをスキップする (または別の値を使う) と影が雲からずれます。必ず 1 つの共有写像関数を通してください。
- **Liquid バリアントは Light フックを 2 回コンパイルします** (`BLOXD_ALPHA` / `BLOXD_SCENE_DEPTH` のありなし)。`pack_sunlight` はどちらにも触れないため、ガードなしで全バリアントで通ります。

## パフォーマンスの注記

- 焼き込みは実行時コストゼロ。262,144 テクセルを 1 回、フレーム経路の外で処理します。ここは出し惜しみしないこと。テクセルあたりノイズ 3 回でも後のコストは変わりません。
- 空がホットスポットです。C2 / C6 は空ピクセルあたりグラジエントノイズ 3 評価 (各テクスチャ読み出し ~1 回 + ALU) と符号付き距離 2 読み出しです。1080p の空なら問題ありません。さらに軽くするには連続フィールドをやめ、テクスチャと符号付き距離から被覆を導出します (テクセル段差の縁を受け入れる)。
- Light フックは照明のあるフラグメント全部で走ります。`pack_sunlight` はテクスチャ読み出し 1〜2 回とわずかな ALU です。`bloxdLit()` ガードで照明オフの場所をスキップできます。
- `bloxdCloudSignedDistanceAhead` はマーチを安くするためのものです。`r` を返したテクセルからその方向へのマーチは次の `abs(r) − 1` 歩を飛ばせます。太陽方向への雲影マーチや、風上側で最も近い晴れ間までの距離などが想定用途です。

## 関連

- [空・太陽・月のレシピ](sky.md) — 隠して描き直す手法、形状、星、cover の仕組み
- [太陽と月](../internals/sun-and-moon.md) — エンジン自身が何を描くか
- [クラウドテクスチャフック](../api/hooks.md) · [クラウド読み出しと `bloxdSetCloudCover`](../api/functions.md) · [ノイズ関数](../api/functions.md)
- [リアル化: 2つの流儀](../guides/realism.md) · [パフォーマンス](../guides/performance.md)
