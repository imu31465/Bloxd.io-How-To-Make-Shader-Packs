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
// --- the bake: thresholded periodic noise ------------------------------
// Gradient noise 2D periodic tiles exactly every period; with p scaled so
// one period spans 512 texels, the texture is seamless.
fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let p = vec2f(texel) * (16.0 / 512.0);          // 16 noise cells across the texture
    let n = bloxdGradientNoise2dPeriodic(p, vec2f(16.0), vec2i(0, 0));
    return select(-1.0, 1.0, n.x > 0.60);
}

// --- the sky: paint the pattern on a flat layer ------------------------
const packCloudHeight = 192.0;   // world Y of the layer
const packCloudScale = 8.0;      // blocks per texel (pattern repeats every 4096 blocks)

fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    // Only where the layer is above the camera and in front of us.
    if (sky.direction.y > 0.02) {
        let cam = bloxdWorldPosition(bloxdEyePosition());
        let t = (packCloudHeight - cam.y) / sky.direction.y;
        let hit = cam.xz + sky.direction.xz * t;
        let texel = vec2i(hit / packCloudScale);
        if (bloxdCloudTexel(texel) > 0.0) {
            // Opaque enough to hide the native sun, moon and stars behind it.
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
const packCloudHeight = 192.0;   // world Y of the layer
const packCloudScale = 6.0;      // blocks per texel: the pattern spans 512 * 6 = 3072 blocks
const packCloudThreshold = 0.60;

// The cloud field: > packCloudThreshold is cloud. Three octaves of tiling
// periodic noise. Scaling p by 2 halves the feature size; every period
// divides its octave's range across the texture, so all three tile exactly.
fn pack_cloudField(p: vec2f) -> f32 {
    // p maps the texture to [0, 16); one p unit = 16 texels = 96 blocks.
    let region = bloxdGradientNoise2dPeriodic(p * 0.5, vec2f(8.0), vec2i(0, 0));     // patches: ~45 texels
    let puff = bloxdGradientNoise2dPeriodic(p, vec2f(16.0), vec2i(40, 40));          // puffs: ~22 texels
    let detail = bloxdGradientNoise2dPeriodic(p * 2.0, vec2f(32.0), vec2i(120, 120)); // grain: ~11 texels
    let patchMask = smoothstep(0.40, 0.62, region.x);
    return puff.x * mix(0.84, 1.10, patchMask) + 0.15 * (detail.x - 0.5);
}

// World XZ -> continuous noise coordinates (one p unit = 512 * scale / 16 blocks).
fn pack_cloudCoords(worldXZ: vec2f) -> vec2f {
    return worldXZ / vec2f(packCloudScale * 16.0);
}

// --- the bake: the same field, thresholded into the texture ------------
fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let p = vec2f(texel) / vec2f(f32(bloxdCloudTextureSize)) * vec2f(16.0);
    return select(-1.0, 1.0, pack_cloudField(p) > packCloudThreshold);
}

// --- the sky: soft cumulus with sun-side lighting ----------------------
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let sunLen = length(bloxdSunDirection());
    let horizonFade = smoothstep(0.02, 0.14, sky.direction.y);
    if (horizonFade <= 0.0) { return out; }

    let cam = bloxdWorldPosition(bloxdEyePosition());
    let t = (packCloudHeight - cam.y) / sky.direction.y;
    let hit = cam.xz + sky.direction.xz * t;

    // 1. Smooth coverage from the continuous field (no texel stair-steps).
    let v = pack_cloudField(pack_cloudCoords(hit));
    let coverage = smoothstep(packCloudThreshold, packCloudThreshold + 0.07, v);

    // 2. Interior shading from the baked texture's signed distance.
    let texel = vec2i(hit / packCloudScale);
    let d = bloxdCloudSignedDistance(texel);          // -16..-1 inside, +1..+16 outside
    let depth = clamp(-d, 0.0, 16.0);                 // 1 at the edge, 16+ deep inside

    // 3. Sun-side lighting: is the texel toward the sun clear?
    var sunFacing = 0.5;
    if (sunLen > 0.0) {
        let sunDir = bloxdSunDirection() / sunLen;
        let sunAz = normalize(vec2f(sunDir.x, sunDir.z) + vec2f(1e-5, 0.0));
        let dLit = bloxdCloudSignedDistance(texel + vec2i(sunAz * vec2f(6.0 / packCloudScale)));
        sunFacing = select(1.0, 0.0, dLit < 0.0);
    }

    // 4. Colour: bright sunlit edges, blue-grey bases, warm when the sun is low.
    let sunY = select(0.0, bloxdSunDirection().y / sunLen, sunLen > 0.0);
    let lowness = 1.0 - clamp(sunY * 3.0, 0.0, 1.0);
    let lit = mix(0.72, 1.02, sunFacing);
    let core = mix(1.0, 0.80, smoothstep(3.0, 14.0, depth));
    var cloudColour = vec3f(0.99, 0.99, 1.00) * (lit * core);
    cloudColour = mix(cloudColour, cloudColour * vec3f(1.05, 0.75, 0.55), lowness * 0.6);

    // 5. Compose, and let the native sun, moon and stars show only through gaps.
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
const packCirrusScale = 5.0;      // blocks per texel: the pattern spans 2560 blocks

// Streaks: p.x squeezed, p.y stretched. The period (8, 64) divides the
// texture's span at those scales, so it tiles.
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

    // Thin, feathered coverage: never fully opaque.
    let v = pack_cirrusField(pack_cirrusCoords(hit));
    let coverage = smoothstep(0.60, 0.78, v) * 0.55;

    // Faint brightness at the thin fringes (signed distance), no heavy shading.
    let texel = vec2i(hit / packCirrusScale);
    let d = bloxdCloudSignedDistance(texel);
    let thin = 1.0 - smoothstep(1.0, 8.0, -d);      // brighter at the fringes

    let colour = mix(vec3f(0.96, 0.97, 1.00), vec3f(1.0), thin * 0.4);
    let alpha = coverage * horizonFade;
    out.colour = mix(out.colour, colour, alpha);
    // Cirrus is thin: keep only a little cover (the sun still glows through).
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

    // Shading inputs.
    let d = bloxdCloudSignedDistance(texel);              // -16..-1 inside
    let depth = clamp(-d, 0.0, 16.0);                     // 1 at the edge
    var sunAz = vec2f(1.0, 0.0);
    var sunUp = 1.0;
    if (sunLen > 0.0) {
        let sunDir = bloxdSunDirection() / sunLen;
        sunAz = normalize(vec2f(sunDir.x, sunDir.z) + vec2f(1e-5, 0.0));
        sunUp = sunDir.y;
    }

    // 1. Sun-side lighting: the texel toward the sun.
    let step = vec2i(sunAz * vec2f(6.0 / packCloudScale));
    let dLit = bloxdCloudSignedDistance(texel + step);
    let sunFacing = select(1.0, 0.0, dLit < 0.0);
    // 2. Silver lining: just inside the sun-facing edge.
    let silver = sunFacing * (1.0 - smoothstep(0.0, 4.0, depth));
    // 3. Blue-grey bases: darker the deeper and the higher the sun (thicker look).
    let base = mix(1.0, 0.72, smoothstep(2.0, 16.0, depth) * clamp(sunUp * 2.0, 0.0, 1.0));
    // 4. Distance haze: clouds melt into the horizon band.
    let haze = horizonFade;

    var shade = mix(base, 1.04, sunFacing * 0.5);
    var cloudColour = vec3f(0.99, 0.99, 1.00) * shade;
    cloudColour += vec3f(1.00, 0.97, 0.88) * silver * 0.35;          // warm rim light
    cloudColour = mix(cloudColour, out.colour, (1.0 - haze) * 0.6);  // haze toward the horizon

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

// Wind: 4 blocks/s along +x, 1 block/s along +z. The one shared mapping
// every hook reads through.
fn pack_cloudTexelAt(worldXZ: vec2f) -> vec2i {
    let wind = vec2f(4.0, 1.0) * bloxdSeconds();
    return vec2i((worldXZ - wind) / vec2f(packCloudScale));
}

fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let p = vec2f(texel) / vec2f(f32(bloxdCloudTextureSize)) * vec2f(16.0);
    return select(-1.0, 1.0, pack_cloudField(p) > packCloudThreshold);
}

// --- the sky: the pattern now drifts with the wind ---------------------
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let horizonFade = smoothstep(0.02, 0.14, sky.direction.y);
    if (horizonFade <= 0.0) { return out; }

    let cam = bloxdWorldPosition(bloxdEyePosition());
    let t = (packCloudHeight - cam.y) / sky.direction.y;
    let hit = cam.xz + sky.direction.xz * t;

    // The continuous field also evaluates at the drifted position.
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

// --- the terrain: shadows that match the clouds above ------------------
// How lit a world point is: 1 in sunlight, less under cloud.
fn pack_sunlight(worldPos: vec3f) -> f32 {
    let sunLen = length(bloxdSunDirection());
    if (sunLen <= 0.0) { return 1.0; }
    let sunDir = bloxdSunDirection() / sunLen;
    if (sunDir.y <= 0.05) { return 1.0; }               // sun too low for cloud shadows
    // Where the sun's ray through this point crosses the cloud layer.
    let t = (packCloudHeight - worldPos.y) / sunDir.y;
    if (t < 0.0) { return 1.0; }                        // layer below: no shadow
    let hit = worldPos.xz + sunDir.xz * t;
    let d = bloxdCloudSignedDistance(pack_cloudTexelAt(hit));
    // Soft shadow edge; keep a sky-scatter floor so it never goes black.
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

// Wind and the one shared texel mapping every hook agrees on.
fn pack_cloudTexelAt(worldXZ: vec2f) -> vec2i {
    let wind = vec2f(4.0, 1.0) * bloxdSeconds();
    return vec2i((worldXZ - wind) / vec2f(packCloudScale));
}

fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let p = vec2f(texel) / vec2f(f32(bloxdCloudTextureSize)) * vec2f(16.0);
    return select(-1.0, 1.0, pack_cloudField(p) > packCloudThreshold);
}

// --- the sky --------------------------------------------------------------
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let sunLen = length(bloxdSunDirection());
    let cam = bloxdWorldPosition(bloxdEyePosition());

    // Works both below and above the layer: the fade uses the ray's rise
    // toward the layer from wherever the camera is.
    let toLayer = packCloudHeight - cam.y;
    let rising = sky.direction.y * select(f32(1.0), f32(-1.0), toLayer < 0.0);
    let horizonFade = smoothstep(0.02, 0.14, rising);
    if (horizonFade <= 0.0) { return out; }

    let t = toLayer / sky.direction.y;
    let hit = cam.xz + sky.direction.xz * t;
    let texel = pack_cloudTexelAt(hit);

    // Coverage: the continuous field, at the drifted position.
    let v = pack_cloudField(pack_cloudCoords(hit - vec2f(4.0, 1.0) * bloxdSeconds()));
    let coverage = smoothstep(packCloudThreshold, packCloudThreshold + 0.07, v);

    // Shading: depth, sun side, silver lining.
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

// --- the ground: shadows that follow the same clouds -----------------------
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

## C7. ブロックで組んだ雲 (テクスチャをマーチする)

C1–C6 は連続フィールドで平面に雲を描きます。『Ultra』リファレンスパック由来のもう一方の流儀は、クラウドテクスチャを**ジオメトリそのもの**として扱います — 明らかに四角いテクセルでできた雲、はっきりした**底と側面**、触れる平面ではなく視線が横切る**厚い層**、そして雲が地平線で無限に細い帯に伸びてしまわないための**ドーム**型の写像。エンジン自身の雲はこの見た目です。パックでも同じにできます。

3 つの技法で成り立ちます:

1. **被覆率を較正した焼き込み。** 生値でノイズを閾値処理しても、空がどれだけ残るかは分かりません。リファレンスは 2 オクターブのフィールドをアフィンに再マップします — `saturate(0.90913·(coarse + 0.5·fine) − 0.18585)` — ので、`CLOUD_THRESHOLD` での閾値処理が空の約 3 分の 1 を覆うように、目測ではなく構成によって決まります。(シンプレックスの特徴は小さいため、フィールドはテクセル格子の 2.68 倍大きく評価されます — 閾値が見るのは、ブロック数ではなくテクセル数で測った特徴サイズです。)
2. **テクセルを横切るレイマーチ、`bloxdCloudSignedDistanceAhead` で加速。** 視線は `bottom` で層に入り、`top` で出ます (平面ではなく、層の*深さ*です)。この線分をテクセルごとに歩くのは 2D DDA です: x か z、先に来る縁へ次のテクセルへ踏み込みます。前方の符号付き距離が加速器です — `r` を返してきたら次の `r − 1` テクセルは同じ種類なので、マーチはそれを飛ばせます。
3. **底と側面は別々に扱う。** マーチが*最初から中にいる*テクセルは雲の底です (下に空が見える): `SKY_IN_CLOUDS`。縁を横切って入ったテクセルは側面を見せます (横に空が見える): `SKY_IN_SIDES`。それぞれが返す空の割合が、層の底面を明るく、壁を暗く塗ります — ブロックで組んだ見た目です。

```wgsl
// --- the bake: two octaves, affine-remapped so the threshold calibrates ----
const packCloudSize = vec2f(9.0, 13.0);   // texels across a cloud, x and z
const packCloudThreshold = 0.57;          // ~34% coverage, by construction

fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let size = 2.6833 * packCloudSize;
    let p = (vec2f(texel) + 0.5) / size;
    let period = f32(bloxdCloudTextureSize) / size;
    let coarse = bloxdGradientNoise2dPeriodic(p, period, vec2i(187, 209)).x;
    let fine = bloxdGradientNoise2dPeriodic(
        2.5 * p, 2.5 * period, vec2i(27, 231)).y;
    let density = saturate(0.90913 * (coarse + 0.5 * fine) - 0.18585);
    return density - packCloudThreshold;
}

// --- the march: how much sky a view crossing the layer keeps ---------------
// SKY_IN_CLOUDS = sky share at a cloud's bottom, SKY_IN_SIDES at its side,
// 1.0 for open sky. `bottom`/`top` are the entry/exit points, in texels.
const packSkyInClouds = 0.5;
const packSkyInSides = 0.25;

// blockShare's walk, reading every texel's density — the fallback when the
// engine couldn't work out the distance ahead (it returns 0).
fn pack_walkShare(bottom: vec2f, top: vec2f) -> f32 {
    let delta = top - bottom;
    let forward = delta > vec2f(0.0);
    let texelStep = select(vec2f(-1.0), vec2f(1.0), forward);
    let perTexel = 1.0 / max(abs(delta), vec2f(1e-6));
    var next = select(fract(bottom), 1.0 - fract(bottom), forward) * perTexel;
    var texel = floor(bottom);
    let crossings = abs(floor(top) - texel);
    let last = i32(crossings.x + crossings.y);
    var share = packSkyInClouds;
    for (var i = 0; i <= last; i++) {
        if (bloxdCloudTexel(vec2i(texel)) > 0.0) {
            return share;
        }
        if (next.x < next.y) {
            texel.x += texelStep.x;
            next.x += perTexel.x;
        } else {
            texel.y += texelStep.y;
            next.y += perTexel.y;
        }
        share = packSkyInSides;
    }
    return 1.0;
}

fn pack_blockShare(bottom: vec2f, top: vec2f) -> f32 {
    let span = abs(floor(top) - floor(bottom));
    let delta = top - bottom;
    var texel = floor(bottom);
    let ahead = bloxdCloudSignedDistanceAhead(vec2i(texel), delta);
    if (ahead > max(span.x, span.y) + 1.0) {
        return 1.0;   // clear longer than the crossing: open sky
    }
    if (ahead == 0.0) {
        return pack_walkShare(bottom, top);
    }
    if (ahead < 0.0) {
        return packSkyInClouds;   // the march starts inside cloud
    }
    let forward = delta > vec2f(0.0);
    let texelStep = select(vec2f(-1.0), vec2f(1.0), forward);
    let perTexel = 1.0 / max(abs(delta), vec2f(1e-6));
    var next = select(fract(bottom), 1.0 - fract(bottom), forward) * perTexel;
    let last = i32(span.x + span.y);
    var readAt = i32(ahead);
    for (var i = 1; i <= last; i++) {
        // Step into the next texel across x or z, so we'd see its side.
        if (next.x < next.y) {
            texel.x += texelStep.x;
            next.x += perTexel.x;
        } else {
            texel.y += texelStep.y;
            next.y += perTexel.y;
        }
        if (i >= readAt) {
            let r = bloxdCloudSignedDistanceAhead(vec2i(texel), delta);
            if (r < 0.0) {
                return packSkyInSides;
            }
            readAt = i + i32(r);   // skip the next r - 1 texels
        }
    }
    return 1.0;
}

// --- the sky: a thick, drifting, domed layer -------------------------------
const packCloudHeight = 300.0;   // blocks above the camera
const packCloudDepth = 16.0;     // blocks from bottom to top
const packCloudTexel = 16.0;     // blocks across a cloud texel
const packDome = 0.125;          // curves into a dome. 0 = flat
const packCloudDrift = vec2f(0.0, 2.5);  // blocks a second, x and z
const packHorizonFade = 0.2;     // fade out near the horizon
const packDayCloud = vec3f(1.0, 1.0, 1.0);
const packNightCloud = vec3f(0.4, 0.3, 0.4);

fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    if (sky.direction.y <= 0.0) {
        return out;
    }
    // World coordinates, so the clouds stay put as the camera moves, and
    // drift. The dome term curves the flat mapping: slope/(up + DOME).
    let eye = bloxdWorldPosition(bloxdEyePosition()).xz;
    let drifted = eye - packCloudDrift * bloxdSeconds();
    let slope = sky.direction.xz / (sky.direction.y + packDome);
    let bottom = (drifted + slope * packCloudHeight) / packCloudTexel;
    let top = (drifted + slope * (packCloudHeight + packCloudDepth))
        / packCloudTexel;
    let share = pack_blockShare(bottom, top);

    // Far clouds are small on screen and would flicker: fade them out.
    let fade = smoothstep(0.0, packHorizonFade, sky.direction.y);
    let day = smoothstep(-0.1, 0.1, bloxdSunDirection().y);
    let cloud = mix(packNightCloud, packDayCloud, day);
    out.colour = mix(out.colour, cloud, (1.0 - share) * fade);
    bloxdSetCloudCover(select(0.0, fade, share < 1.0));
    return out;
}
```

**DDA のしくみ。** `perTexel = 1/|delta|` は各軸のテクセルあたりの交差*時刻*で、`next` は線分が次のテクセル縁を横切る時刻です。先に来る縁が、次に踏み込むテクセルです。そして踏み込んだ方向が、その側面が見えるかどうかです。最初の `ahead` チェックは*開始点*に対して同じことをします — 横切りの全体より長い前方距離は、線分がこの晴れ区間から出ないことを意味します。

**ドーム。** 平坦な写像は `direction.xz` を `direction.y` で割るため、地平線へ向かって爆発します — 平面の無限の距離が数ピクセルに圧縮され、雲は細い帯に伸びてちらつきます。代わりに `direction.y + packDome` で割ると、写像が使う傾きに上限が付きます: 遠くの空はドームへ射影されたかのように写り、雲は見かけの大きさを保ち、残りは `packHorizonFade` が消し込みます。

**調整。** `packCloudDepth` 8–32: 薄い層は霧の帯に、厚い層は積雲のデッキに読めます。`packSkyInClouds/Sides` 0.4–0.7 / 0.15–0.3: 底面と壁のコントラスト — 強いコントラストが「ブロックで組んだ」見た目で、両方 1.0 にすると平坦な平面に溶けます。`packCloudTexel` がブロックの大きさを決めます (8–24 ブロック)。

**失敗と対処。** 地平線で雲が輪っかのように伸びる: `packDome` が小さすぎるか、`packHorizonFade` が遅すぎます。雲の中なのにマーチが空を返す: 縁が z にあったのに x へ踏み込みました — `next.x < next.y` の比較は、毎回*更新後の* `next` を使わなければなりません。風がテクセルを横切るとき雲がポップする: ドリフトは焼き込みではなく*写像* (`drifted`) に入れてください。

**パフォーマンス。** マーチは上向きの空ピクセルでだけ走り、skip-ahead により、ピクセルあたり典型的には距離読み出し 2–4 回です (フォールバックのウォークが最悪ケースで、横切るテクセルごとに 1 読み出し — `last` が小さく保たれるよう `packCloudDepth/packCloudTexel` に上限をかけてください)。焼き込みは、いつもどおり 1 回だけです。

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
