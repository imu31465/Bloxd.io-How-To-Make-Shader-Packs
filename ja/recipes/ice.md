# 氷のレシピ

> 対象API: 5 · 検証状況: Analyzed (『Ultra』リファレンスパック `preset_ultra` から技法を抽出。全コードブロックは WGSL バリデータで 8 バリアントすべてを通過 — 実機検証は未実施)

エンジンは氷を他のブロックと同じように照らします。パックが加えられるのは: ハーフベクトルから来る**方向性のあるシーン (sheen)**、**固定されたテクセルの上で数秒単位で点灯する**グリント (這うようなちらめきではなく)、そして明るい氷を白いプラスチックではなく、淡く密度の高い凍った水として読ませるホワイトニング。リファレンスパックは半透明の `ice` テクスチャを特別扱いし、`ice_brick` (不透明ブロック) は通常の照明のままにします — 両者は[テクスチャカタログ](../api/texture-catalog.md)に `bloxdTextureIdIce` / `bloxdTextureIdIceBrick` として収録されています。

ここにあるすべては terrain light フックの仕事です。氷はブロックなので、そのフックは terrain フックで、`textureId` で分岐します。

## I1. 氷テクスチャでの分岐

**効果。** 半透明の氷ブロックだけに氷専用のシェーディングを当て、それ以外はすべてそのまま。

```wgsl
fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(surface, light);
    if (light.textureId == bloxdTextureIdIce) {
        // ice-specific colour (the sections below fill this in)
        out.colour *= vec3f(0.808, 1.036, 0.944);
    }
    return out;
}
```

**制約。** `textureId` は**ほとんどのモデル面で 0 です** (モデル独自のテクスチャ)。モデルフックでこれを分岐に使ってはいけません。terrain フックはアトラス id を見ます。`ice_brick` は*別の*テクスチャで、意図的に特別扱いしません: 不透明で、氷として照られた不透明ブロックは夜に光ってしまいます。比較は常に名前定数で行い、番号では決してしないこと ([テクスチャレジストリの仕組み](../internals/texture-registry.md))。

## I2. 氷の面ライティング: スケールではなくカーブ

**効果。** ガラス質で方向依存の見た目を保つ氷: 日向の面は明るく、しかし*線形より速く*減衰します — ゲームの方向光項へのべきカーブと、スケールされたアンビエントです。

**数学的原理。** エンジンの `directional` (合計ランバート) は線形に応答します。1 未満のべきを乗じると (`pow(directional, 0.876)`) 中間域が*持ち上がります* — 「太陽を向く面」と「正対しない面」の間の面が見え続け、正対しない面は暗いままです。リファレンスはまず固定の面光を乗じ (`0.483 · directional^0.876`)、カーブとゲインを独立したつまみにしてから、アンビエントを 1.18 倍して内部の面が灰色にならないようにしています。

```wgsl
const packIceFaceLight = 0.483;   // directional light on ice: this
const packIceFaceCurve = 0.876;   // times it, raised to this power
const packIceAmbient = 1.179;     // ambient light times this
const packIceTint = vec3f(0.808, 1.036, 0.944);

fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(surface, light);
    if (light.textureId == bloxdTextureIdIce && bloxdLit()) {
        var faces = light;
        faces.directional = packIceFaceLight
            * pow(max(light.directional, 1e-6), packIceFaceCurve);
        faces.ambient = light.ambient * packIceAmbient;
        // Re-light the albedo with the rebuilt face terms (engine path).
        out.colour = surface.colour * packIceTint
            * saturate(faces.ambient + faces.directional * faces.diffuse
                + faces.emissive);
        out.colour = bloxdApplyFog(out.colour, light);
    }
    return out;
}
```

**調整。** `packIceFaceLight` が全体の明るさ (0.4–0.6)。`packIceFaceCurve` が減衰の形 — 1.0 はゲーム自身の線形応答、低い (0.8–0.9) ほどガラス質、高い (1.1–1.3) ほど石のように硬く読めます。この 3 つの数値は、リファレンスパックが*自身の*グレード ([照明のレシピ](lighting.md) の L7) 用に較正したものです。自分のグレーディングの後に再調整してください。

**失敗と対処。** 正午に氷が暗い: グレーディングを二重に乗じています — 面ライティング*か*エンジンの既定のどちらか一方だけを適用してください (リファレンスは氷に限り `litColour` を捨て、`surface.colour` から再構築します)。`max(directional, 1e-6)` が重要です: 0 の `pow` の小数べきは未定義に近い領域で、ドライバによって 0 になったり NaN になったりします。

## I3. 幅の広いシーン (sheen)

**効果。** 歩くと氷の上を横切って動く柔らかいハイライト — スペキュラローブの遠い親戚で、すべての氷フラグメントで走れるほど安く安定しています。

**数学的原理。** Blinn のハーフベクトルの向き — `dot(normal, normalize(toEye + sunDir))` — を*低い*べき (4) で乗じ、3 方向でゲートします: 太陽が上がっている (`smoothstep(0, 0.2, sun.y)`)、空が開いている (`smoothstep(0.45, 0.98, skyLight)`)、そして (本物のシャドウがあるとき) フラグメントが影の外にいる。シーンは太陽自身のティントではなく**エンジンの skyLightColour** を使うため、ゲーム (または別のパックの空) が見せるどの空にも追従します。

```wgsl
const packIceSheen = 0.1377;      // the sun's sheen strength
const packIceSheenFocus = 4.0;    // higher is narrower

fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(surface, light);
    if (light.textureId == bloxdTextureIdIce && bloxdLit()) {
        let sunDirection = bloxdSunDirection();
        let eye = bloxdEyePosition();
        let halfway = normalize(eye - light.position) + sunDirection;
        let facing = saturate(dot(light.normal, halfway)
            / max(length(halfway), 1e-4));
        let shown = smoothstep(0.0, 0.2, sunDirection.y)
            * smoothstep(0.45, 0.98, light.skyLight);
        // Sunlit: with real shadows, multiply by bloxdShadow() here (I4).
        out.colour += light.skyLightColour * shown * packIceSheen
            * pow(facing, packIceSheenFocus);
        out.colour = bloxdApplyFog(out.colour, light);
    }
    return out;
}
```

**調整。** `packIceSheenFocus` 2–8: 低いとシーン、高いとスポットに読めます。シーンの色: `skyLightColour` は空に追従します。黄金の夕暮れの氷が欲しければ、太陽のティント (`sunColour` 型。[水のレシピ](water.md) W6 参照) に差し替えてください。

## I4. 安定したワールドテクセルグリント

**効果。** このページの中心: *氷そのもの*に属するスパークル — 各グリントは 1 つの固定テクセル上にあり、5〜10 秒ごとに一瞬だけ全開になり、そして休みます。フィールドは瞬きます。どのピクセルも這いません。

**数学的原理。** 4 つのアイデア。すべて同じ 3D ハッシュから。

1. **ワールド安定なテクセルの同一性** — `floor(position·8 − normal·0.5)` は面のすぐ内側のテクセル。`+ renderOffset·8` でワールド座標に移すと、同じ氷の結晶がどこに立っても同じランダム値を持ち続けます。(`− normal·0.5` のバイアスは、境界ピクセルが 2 つのテクセルのハッシュの間で反転するのを防ぎます — [水のレシピ](water.md) W8 参照。)
2. **テクセル単位の評価** — ハイライトはフラグメントの位置ではなく**テクセルの中心**で評価されます。テクセル全体が 1 つとして光を向くか向かないか。それが「グリントするテクセル」とピクセル単位のちらめきの違いです。
3. **まばらな選抜** — `random.z >= 1 − share·highlight`: *ハイライトの内側の*テクセルの一部だけが候補になるため、太陽の反射の道は密に瞬き、氷の残りは静かなままです。
4. **デューティサイクルの明滅** — ラップ安全な毎時サイクル (`hourCycle`、[数式小技集](math.md)) に、*テクセルごとの*ランダムな周期 (5〜10 秒) と位相。グリントはそのサイクルの固定割合の間だけ点灯します。そして白さの量は*4 番目の*ランダム値です — はるか上のテクセル (`texel + (0, 1048576, 0)`) からハッシュされ、別のハッシュ設計なしに最初の 3 つと独立になります。

```wgsl
fn pack_hashCell(cell: vec3i) -> vec3f {
    // PCG3D (Jarzynski & Olano, "Hash Functions for GPU Rendering"):
    // three random values per whole-number cell.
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
// 0-1 through a cycle that runs a whole number of times per hour, so
// bloxdSeconds()'s 3600 s wrap never jumps.
fn pack_hourCycle(cyclesPerHour: f32, offset: f32) -> f32 {
    let hour = (bloxdSeconds() % 3600.0) / 3600.0;
    return fract(hour * floor(cyclesPerHour) + offset);
}

const packBlockTexels = 8.0;      // texels along a block's texture
const packIceGlintShare = 0.34;   // share of texels that can glint
const packIceGlintFocus = 4.0;    // highlight tightness for the picking
const packIceGlintFloor = 0.4;    // wider floor so edges get candidates
const packIceGlintOn = 0.15;      // share of its 5-10 s cycle a glint is on
const packIceGlintColour = vec3f(0.92, 1.0, 1.0);

// How much this texel glints right now (0 or a whitening amount).
fn pack_iceGlint(light: BloxdLightIn, sunlit: f32) -> f32 {
    let sunDirection = bloxdSunDirection();
    let eye = bloxdEyePosition();

    // World-stable texel identity.
    let texel = floor(light.position * packBlockTexels - light.normal * 0.5);
    let worldTexel = vec3i(texel) + bloxdRenderOffset() * i32(packBlockTexels);
    let random = pack_hashCell(worldTexel);

    // The highlight at the texel's centre, so it glints or doesn't as a whole.
    let centre = (texel + 0.5 + light.normal * 0.5) / packBlockTexels;
    let centreHalfway = normalize(eye - centre) + sunDirection;
    let centreFacing = saturate(dot(light.normal, centreHalfway)
        / max(length(centreHalfway), 1e-4));
    let highlight = max(pow(centreFacing, packIceGlintFocus),
        centreFacing * packIceGlintFloor);

    // Sparse candidates inside the highlight, each on its own 5-10 s cycle.
    let picked = random.z >= 1.0 - packIceGlintShare * highlight;
    let cycle = pack_hourCycle(360.0 + random.x * 360.0, random.y);
    let on = picked && cycle < packIceGlintOn;
    if (!on) {
        return 0.0;
    }

    // A fourth random value: the hash of a texel far above.
    let whiteness = pack_hashCell(worldTexel + vec3i(0, 1048576, 0)).x;
    let shown = smoothstep(0.0, 0.2, sunDirection.y)
        * smoothstep(0.45, 0.98, light.skyLight) * sunlit;
    return shown * whiteness;
}

fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(surface, light);
    if (light.textureId == bloxdTextureIdIce && bloxdLit()) {
        let glint = pack_iceGlint(light, 1.0);
        // The glint colour: ice tinted towards its own pale colour.
        out.colour = mix(surface.colour * vec3f(0.808, 1.036, 0.944),
            packIceGlintColour * max(surface.colour.r,
                max(surface.colour.g, surface.colour.b)), glint);
        out.colour = bloxdApplyFog(out.colour, light);
    }
    return out;
}
```

**調整。** `packIceGlintShare` 0.2–0.5 と `packIceGlintOn` 0.1–0.25: 多くのテクセルを長く、あるいは少なく明るく — 後者の方が冷たく読めます。サイクルの広がり `360 + random·360` は 5〜10 秒の周期を与えます。緩やかな氷には広げてください。`1048576` オフセットは異なる整数なら何でも構いません — 詳しくは[ソルト付きセル](math.md)へ。遠いセルは念押しにすぎません。

**失敗と対処。**
- **グリントがカメラと一緒に這う** — `bloxdRenderOffset()·8` なしでレンダーテクセルをハッシュしました。
- **1 テクセルの中でグリントがちらつく** — `facing` をテクセル中心ではなくフラグメントで評価しました。
- **全テクセルが同期して明滅する** — 1 つのサイクルを共有しました。周期と位相は両方ともテクセル自身のハッシュから来なければなりません。
- **屋根の下・夜にグリント** — `shown` のゲート (太陽の高さ、skyLight、シャドウ) がありません。
- **スパークルせずハイライト全体が光る** — `picked` が常に真です: share は*ハイライト*に乗じられる (`share·highlight`) ので、候補は主にその内側にだけ存在します。

**パフォーマンス。** 氷フラグメントあたり PCG3D 1 回 (白さ用の 2 回目は、点灯テクセルでのみ) と `pow` 1 回。無料ではありませんが、有界です。視距離の先ではゲートオフし、`textureId == ice` がすでに世界のほとんどを除外していることを思い出してください。

## I5. AO を保つグリントと明るさのホワイトニング

**効果。** 2 つの統合の問題の解決: 環境オクルージョンを保ったまま、隅を明るくするのではなく*暗がりに沈む*グリント、そして明るい氷が白いプラスチックにクリップするのではなく**淡く彩度を落とす**ホワイトニング — 圧縮された雪のように。

**数学的原理。** 環境オクルージョンは `surface.colour` に宿ります (テクスチャ × ティント × AO です)。氷のテクセルは AO の*前*にほぼ白 (ピーク 0.97–1) なので、AO はピークの低下として現れます。つまり: グリントの色をテクセル自身のピークチャンネル (`peak(colour)`) でスケールし、面の方向光項にべきカーブを重ねれば、オクルージョンが保たれます。ホワイトニング: 「昼の屋外ならどれだけ明るいか」を `skyLight = 1` で再シェードして判定し (だから判定は洞窟でも夜でも同じ)、明るさの範囲から `vec3f(peak)` へのミックスを `smoothstep` で行います — *チャンネルが等しい*という意味でのグレーで、白への彩度飽和ではなく、淡く読めます。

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
fn pack_hourCycle(cyclesPerHour: f32, offset: f32) -> f32 {
    let hour = (bloxdSeconds() % 3600.0) / 3600.0;
    return fract(hour * floor(cyclesPerHour) + offset);
}
fn pack_peak(colour: vec3f) -> f32 {
    return max(colour.r, max(colour.g, colour.b));
}

const packBlockTexels = 8.0;
const packTopFaceLight = 0.9;      // the game's directional light on top faces
const packIceGlintShare = 0.34;
const packIceGlintFocus = 4.0;
const packIceGlintFloor = 0.4;
const packIceGlintOn = 0.15;
const packIceGlintCurve = 0.735;   // glints dim on dim faces: a power
const packIceTint = vec3f(0.808, 1.036, 0.944);
const packIceGlintColour = vec3f(0.92, 1.0, 1.0);
const packIcePaleFrom = 0.928;     // paler from this brightness
const packIcePaleTo = 1.031;       // fully by this
const packIcePale = 0.346;         // this far towards grey
const packIceSheen = 0.1377;
const packIceSheenFocus = 4.0;
const packIceSheenLift = 0.469;    // sheen brightens by it times this
const packIceSheenPale = 2.583;    // and pales by it times this

fn pack_iceGlintAmount(light: BloxdLightIn) -> f32 {
    let sunDirection = bloxdSunDirection();
    let eye = bloxdEyePosition();
    let texel = floor(light.position * packBlockTexels - light.normal * 0.5);
    let worldTexel = vec3i(texel) + bloxdRenderOffset() * i32(packBlockTexels);
    let random = pack_hashCell(worldTexel);
    let centre = (texel + 0.5 + light.normal * 0.5) / packBlockTexels;
    let centreHalfway = normalize(eye - centre) + sunDirection;
    let centreFacing = saturate(dot(light.normal, centreHalfway)
        / max(length(centreHalfway), 1e-4));
    let highlight = max(pow(centreFacing, packIceGlintFocus),
        centreFacing * packIceGlintFloor);
    let picked = random.z >= 1.0 - packIceGlintShare * highlight;
    let cycle = pack_hourCycle(360.0 + random.x * 360.0, random.y);
    if (!(picked && cycle < packIceGlintOn)) {
        return 0.0;
    }
    let whiteness = pack_hashCell(worldTexel + vec3i(0, 1048576, 0)).x;
    return smoothstep(0.0, 0.2, sunDirection.y)
        * smoothstep(0.45, 0.98, light.skyLight) * whiteness;
}

fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(surface, light);
    if (light.textureId == bloxdTextureIdIce && bloxdLit()) {
        // 1. The sheen (I3), and the glint amount (I4).
        let sunDirection = bloxdSunDirection();
        let eye = bloxdEyePosition();
        let halfway = normalize(eye - light.position) + sunDirection;
        let facing = saturate(dot(light.normal, halfway)
            / max(length(halfway), 1e-4));
        let shown = smoothstep(0.0, 0.2, sunDirection.y)
            * smoothstep(0.45, 0.98, light.skyLight);
        let sheen = light.skyLightColour * shown * packIceSheen
            * pow(facing, packIceSheenFocus);
        let glint = pack_iceGlintAmount(light);

        // 2. AO-preserving glints: dim with the face's own light. Ice texels'
        // brightest channel is 0.97-1 before AO, so scaling the glint colour
        // by it keeps the occlusion.
        let faceLit = pow(saturate(light.directional / packTopFaceLight),
            packIceGlintCurve);
        let glinted = mix(surface.colour * packIceTint,
            packIceGlintColour * pack_peak(surface.colour), glint * faceLit);

        // 3. Paler where brightest, judged outdoors by day (so the judgement
        // is the same anywhere), and in the sheen.
        let lift = sheen * packIceSheenLift;
        var outdoors = light;
        outdoors.skyLight = 1.0;
        let outdoorPeak = pack_peak(glinted * saturate(
            outdoors.ambient * 1.179 + outdoors.directional
            * outdoors.diffuse) + lift);
        let edge = smoothstep(packIcePaleFrom, packIcePaleTo, outdoorPeak)
            * packIcePale;

        // 4. Light, then whiten past the peak.
        var faces = light;
        faces.directional = 0.483 * pow(max(light.directional, 1e-6), 0.876);
        faces.ambient = light.ambient * 1.179;
        let lit = glinted * saturate(faces.ambient
            + faces.directional * faces.diffuse + faces.emissive) + lift;
        let pale = saturate(edge + pack_peak(sheen) * packIceSheenPale);
        var colour = mix(lit, vec3f(pack_peak(lit)), pale);
        out.colour = bloxdApplyFog(colour, light);
    }
    return out;
}
```

(リファレンスはステップ 3 と 4 の間に独自の `faceShade`/`grade` チェーンを適用します — シャドウとグレーディング込みの完全な統合は[照明のレシピ](lighting.md)です。上のブロックは氷固有のエッセンスで、自己完結しています。)

**調整。** `packIcePaleFrom/To` は「明るいがクリップしていない」範囲を挟みます — 0.9→1.05 はほぼ白のテクセルだけを白くし、0.5→0.8 はブロックの半分を白くします (雪解け)。`packIcePale` がミックス量: 0.3 は控えめ、0.7 は雪原。`packIceGlintCurve` 0.6–0.9: 隅がグリントを飲み込む強さ。

**失敗と対処。**
- **白いプラスチックのような氷** — RGB を一様にクランプまたはスケールしました。修正*こそが* `vec3f(peak)` への `mix` です: チャンネルは等しくなり、元のピークを超えることはありません。
- **グリントが暗い隅を照らす** — `faceLit` スケールがない、または `directional` (面依存) ではなく `ambient` (平坦) から計算しています。
- **昼が変わるとホワイトニングが明滅する** — 明るさの判定は*構成上、昼の屋外*でなければなりません (`skyLight = 1` のトリック)。生の光から読んではいけません。

## パフォーマンスの注記

- フラグメントあたりのコストはすべてハッシュと `pow` です — テクスチャ読み出しはありません。重い部分 (グリントのハッシュ) は `textureId == ice` の面でだけ走ります。
- 2 番目のハッシュ (`whiteness`) はグリントが点灯しているときだけ走ります — 早期リターンの内側に保ってください。
- ホワイトニングの再シェード (`outdoors`) は同じ `light` 構造体を再利用します。API 呼び出しではなく算術です。

## 関連

- [照明のレシピ](lighting.md) — 氷が接続する面シェーディングとグレーディングのチェーン
- [水のレシピ](water.md) — 水上のテクセル安定グリント。同じハッシュ族
- [数式小技集](math.md) — `pack_hashCell` (PCG3D)、`hourCycle`、`peak`
- [テクスチャレジストリの仕組み](../internals/texture-registry.md) — 名前付きテクスチャ定数
