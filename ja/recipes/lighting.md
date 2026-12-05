# 照明

> 対象API: 5 · 検証状況: Verified (v5 移植済み — 動作は同一ビルドで実機確認を推奨)

light フックで照明を組み替えるレシピ集。v5 では `bloxdLit()` / `bloxdShading()` / `bloxdWorldLight()` / `bloxdLitColour()` が使えます ([ライティングAPI](../api/lighting.md))。


## コントラスト S 字カーブ

```wgsl
fn pack_scurve(c: vec3f, strength: f32) -> vec3f {
    let c01 = clamp(c, vec3f(0.0), vec3f(1.0));
    return mix(c01, c01 * c01 * (vec3f(3.0) - 2.0 * c01), strength);
}
```

## 距離ヘイズ (独自フォグ)

```wgsl
fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    let dist = distance(bloxdEyePosition(), l.position);
    // add 0..0.35 of custom fog from 64 to 192 blocks
    let haze = clamp((dist - 64.0) / 128.0, 0.0, 1.0) * 0.35;
    out.colour = mix(out.colour, l.fogColour, haze);
    return out;
}
```

## 夜の青みと灯りの保護

```wgsl
fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    if (bloxdLit()) {
        let sky = clamp(l.skyLight, 0.0, 1.0);
        out.colour = mix(out.colour, out.colour * vec3f(0.55, 0.68, 1.0), sky * 0.55);
        let blockAmt = max(l.blockLight.r, max(l.blockLight.g, l.blockLight.b));
        out.colour += vec3f(1.0, 0.72, 0.38) * blockAmt * 0.30;
}
    return out;
}
```

## 洞窟を暗くする

```wgsl
fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    if (bloxdLit()) {
        let sky = clamp(l.skyLight, 0.0, 1.0);
        let underground = 1.0 - sky;
        out.colour *= mix(1.0, 0.35, underground * underground);
}
    return out;
}
```

> `skyLight` はリフト後の値 (10章) なので、浅い遮蔽 (木の下など。生値 0.87 → リフト後 0.97) はこの方法ではほとんど暗くならない。洞窟 (生値 0) には効果がある。「木陰」をはっきりさせたい場合は R9.12 のリフト逆変換 + しきい値方式を使う。

## 夜の青い環境光

> このAPIでは、空に太陽がないとき `bloxdSunDirection()` はゼロになる。以下は方向性のある月光ではなく、空が暗いときにごく弱い青い環境光を足すだけの疑似表現。なお月の方向自体は `-bloxdSunDirection()` で得られる (昼夜サイクルワールド限定 — [太陽と月の正体](../internals/sun-and-moon.md))。

```wgsl
fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    if (bloxdLit()) {
        let sunPresent = smoothstep(0.0, 0.5, length(bloxdSunDirection()));
        let night = 1.0 - sunPresent;
        let sky = clamp(l.skyLight, 0.0, 1.0);
        let upward = clamp(l.normal.y, 0.0, 1.0);
        out.colour += vec3f(0.025, 0.04, 0.075) * night * sky * upward;
}
    return out;
}
```

## 夕暮れの暖色化

```wgsl
fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    let sunLen = length(bloxdSunDirection());
    if (sunLen > 0.5) {
        let sunDir = bloxdSunDirection() / sunLen;
        let lowness = clamp(1.0 - sunDir.y, 0.0, 1.0);   // 1 at horizon / 0 overhead
        let sunset = lowness * lowness;
        out.colour = mix(out.colour, out.colour * vec3f(1.12, 0.88, 0.72), sunset * 0.55);
    }
    return out;
}
```

## エンジン出力を置き換える

```wgsl
fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    if (bloxdLit()) {
        // NOTE: direct BloxdLight(...) construction is prohibited; rewrite colour from default
        var out = bloxdDefaultLight(s, l);
        let sky = clamp(l.skyLight, 0.0, 1.0);
        let block = max(l.blockLight.r, max(l.blockLight.g, l.blockLight.b));
        let level = clamp(sky * 0.7 + block, 0.0, 1.0);
        // discard engineColour (the engine lighting result) and use "base color × self-computed brightness"
        var col = clamp(s.colour, vec3f(0.0), vec3f(1.0)) * level;
        col = mix(l.fogColour, col, (1.0 - l.fogAlpha));   // discarded engineColour, so fog redo is required
        out.colour = col + s.emission * (1.0 - l.fogAlpha);   // add emission yourself too (required)
        return out;
} else {
        return bloxdDefaultLight(s, l);
}
}
```

## 統合されたライティングアーキテクチャ

上のレシピは単発の効果です。リアル系パックの light フックは**パイプライン**です — ゲームの光を入れ、グレード済みの 1 色を出す — そしてその品質の多くは、ステージの順序に隠れています。この節はリファレンスパックのパイプラインを段階ごとに文書化します。各段階は小さく置き換え可能な部品で、数値はそのパックの較正です (継承せず、再調整を)。

コードが走る順のパイプライン:

1. **`lighting()`** — ゲームの光を再ウェイト: 昼夜、シャドウ、ブロック光、洞窟/月のティント → 1 つの `world` 光色
2. **`faceShade()`** — ゲームの面ごとのシェーディングを再構築 (フィル、コントラスト、屋外ティント)
3. **`litColour()`** — アルベド × 面シェード × ワールド光。オーバーレイとエンチャントをミックス
4. **`grade()`** — 中間トーンのリフト、彩度/バイブランス、高輝度彩度、暗部トーン、ソフトクリップ
5. **`spillAndFog()`** — 昼のブロック光の色漏れ、そして最後にゲームのフォグ

### L1. 太陽のない昼夜

`bloxdSunDirection()` は、空に太陽のないワールドではゼロです — 太陽高度のテストは、そんなワールドを永遠に「真夜中」と呼んでしまいます。空の*色*の方がよく知っています: `luma(skyLightColour)` は、どんなワールドでも昼は明るく、夜は暗いのです:

```wgsl
fn pack_luma709(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }

// 1 by day or with lighting off, 0 at night — from the sky's colour.
fn pack_daylight(light: BloxdLightIn) -> f32 {
    return smoothstep(0.35, 0.85, pack_luma709(light.skyLightColour));
}

fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    if (bloxdLit()) {
        out.colour *= mix(vec3f(0.72, 0.78, 1.0), vec3f(1.0), pack_daylight(l));
    }
    return out;
}
```

*太陽の*高さが欲しい効果 (ゴールデンアワーの着色) では方向をテストしてください — ただし 2 つの概念は分けておくこと: 太陽のないワールドにも昼夜はあります ([太陽と月](../internals/sun-and-moon.md))。どちらの効果がどちらの信号を取り、鏡世界の効果がなぜ意図的にこちらを無視するのかという完全な判断規則は、[水レシピ W6](water.md) にあります。

### L2. ゲームの面シェーディングを保つ本物のシャドウ

`bloxdShadow()` は太陽/月の届き具合の 0–1 ですが、**面が光から逸れると一緒にフェード**もします — 色に直接掛けると、すでに暗い面を二重に暗くします。リファレンスはその「面の向き」の成分を割り戻して幾何学的な影だけを残し、向き信号がどれだけ信頼できるかでブレンドします:

```wgsl
// How much of the sun or moon reaches the fragment past what's in its way,
// with bloxdShadow's face-turn fade divided back out.
fn pack_sunReaching(light: BloxdLightIn) -> f32 {
    let toLight = -bloxdShadowDirection();
    let towards = dot(normalize(light.normal), toLight);
    let risen = smoothstep(0.0, 0.1, toLight.y);
    let facing = risen * smoothstep(0.0, 0.5, towards);
    let unshadowed = saturate(bloxdShadow() / max(facing, 1e-3));
    return mix(1.0, unshadowed, smoothstep(0.0, 0.25, facing));
}

const packShadowStrength = 0.5;   // 0 none, 1 full
const packShadeColour = vec3f(0.56, 0.62, 0.78) / (vec3f(1.0, 0.88, 0.68) * 1.25);

fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    if (bloxdLit()) {
        let shade = (1.0 - pack_sunReaching(l)) * packShadowStrength;
        out.colour *= mix(vec3f(1.0), packShadeColour, shade);
    }
    return out;
}
```

`mix(1.0, unshadowed, smoothstep(0.0, 0.25, facing))` は正直さの条項です: 面がほとんど光を向かない場所 (や光が地平線にあるとき) では割り算はノイズになるため、そのフラグメントは照っていると数えます。`packShadeColour` は意図的に青寄りで、太陽のティントで事前除算してあります。これで太陽が暖かくなっても、影の*色*は一定に保たれます。

**`bloxdShadow()` なしでは** (古いビルドや、全経路を 1 つにまとめる場合): 空ボクセルへのフォールバック — リフト済みの `skyLight` を 0–15 のレベルにデコードし、頭上に何かある場所を暗くします:

```wgsl
// The sky light level, 0-15, from the lifted value the hooks receive:
// the game's lift is y = 1 - (1 - x/(3 - 2x))^3; this runs it backwards.
fn pack_skyLevel(skyLight: f32) -> f32 {
    let curved = max(1.0 - clamp(skyLight, 0.0, 1.0), 0.0);
    let base = 1.0 - pow(curved, 1.0 / 3.0);
    return 45.0 * base / max(1.0 + 2.0 * base, 0.0001);
}

const packFakeShadowStrength = 0.4;

// Shade under anything overhead: full from sky light level 14 down, none at 15.
fn pack_shadeUnderCover(light: BloxdLightIn) -> f32 {
    let sky = light.skyLight;
    if (sky >= 1.0) {
        return 0.0;
    }
    var covered = 1.0;
    if (sky > 0.99) {   // sky light 0.99 is level 13.7
        covered = 1.0 - smoothstep(14.0, 15.0, pack_skyLevel(sky));
    }
    return covered * smoothstep(0.0, 0.35, sky) * packFakeShadowStrength;
}
```

リフト曲線と、しきい値カットの変種の完全な扱いは [R9.12](realism.md) と[影の表現](../guides/shadows.md)にあります。

### L3. 暖かい松明、冷たいビーコン、届く距離

`blockLight` は RGB で届きます (エンジンの色付き光 — 松明は暖色、ビーコンはシアン)。R9.1 のティントを超えた、リファレンスの処理: **暖色** (赤が青を上回る) と**冷色** (青が両方を上回る) の光を検出し、暖色光を `warmth` 係数で松明色へティントし、冷色光は*白く明るく*してシアンのビーコンが弱く見えないようにし、すべての光の**届く距離**を伸ばします — `1 − (1 − strength)^reach` は中間域の減衰を再明る化し、光源で 1 を押し越えることがありません:

```wgsl
fn pack_peak(c: vec3f) -> f32 { return max(c.r, max(c.g, c.b)); }

const packBlockLightReach = 1.2;             // above 1, light carries further
const packTorchTint = vec3f(1.23, 1.03, 0.76);
const packCoolWhiten = 0.4;                  // blue light turns this far white
const packCoolGain = 1.1;                    // and this much brighter
const packHeldWarmth = 0.6;                  // share of the tint held light takes

fn pack_tintedBlockLight(raw: vec3f, warmth: f32) -> vec3f {
    let strength = min(pack_peak(raw), 1.0);
    if (strength <= 0.0) {
        return vec3f(0.0);
    }
    let invStrength = 1.0 / strength;
    let blue = saturate((raw.b - max(raw.r, raw.g)) * invStrength * 3.0);
    let warm = saturate((raw.r - raw.b) * invStrength * 4.0) * warmth;
    let reached = (1.0 - pow(1.0 - strength, packBlockLightReach)) * invStrength;
    let gain = 1.0 + blue * (packCoolGain - 1.0);
    let whitened = mix(raw, vec3f(strength), blue * packCoolWhiten) * gain;
    return whitened * mix(vec3f(1.0), packTorchTint, warm) * reached;
}

fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    if (bloxdLit()) {
        // The brighter of block and held light, per channel.
        let block = max(pack_tintedBlockLight(l.blockLight, 1.0),
            pack_tintedBlockLight(l.heldLight, packHeldWarmth));
        out.colour += block * 0.5;
    }
    return out;
}
```

白色光 (等しいチャンネル) は素通しです。チャンネル差の検出器こそが、*彩度の高い*色を二重ティントから守ります。手持ち光の `warmth` を下げているのは、手持ちの松明が持ち主を赤く照らすのは日焼けに読めるからです。

### L4. 1 つの構造体にすべての光

エンジンは光を `max` で合成します (決して足しません — [ライティングの内部](../internals/lighting-internals.md)を参照)。ブロック光に空光の暗い部分を*埋め*させたいパックは、独自の合成を組みます。リファレンスのそれは: シャドウでティントされた空光。夜は月のティントとゲイン。洞窟ではアンビエントをティントしてリフト。そして、空光にもブロック光にも*埋められない*暗さを、最終光が差し戻します:

```wgsl
fn pack_luma709(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }
fn pack_peak(c: vec3f) -> f32 { return max(c.r, max(c.g, c.b)); }
// (plus pack_sunReaching / pack_shadeUnderCover from L2, pack_tintedBlockLight
//  from L3)

const packMoonTint = vec3f(0.86, 0.96, 1.28);
const packMoonGain = 1.15;
const packCaveTint = vec3f(0.98, 0.99, 1.05);
const packCaveLift = 1.23;
const packShadowStrength = 0.5;
const packShadeColour = vec3f(0.56, 0.62, 0.78) / (vec3f(1.0, 0.88, 0.68) * 1.25);

// Everything the hooks re-derive from the game's light, once.
struct PackLighting {
    day: f32,     // pack_daylight()
    sunlit: f32,  // pack_sunReaching(), 1 without shadows
    block: vec3f, // block + held light, tinted
    world: vec3f, // all light reaching the fragment, before face shading
}

fn pack_lighting(light: BloxdLightIn) -> PackLighting {
    let day = smoothstep(0.35, 0.85, pack_luma709(light.skyLightColour));
    let sunlit = 1.0;   // pack_sunReaching(light) with real shadows
    let shade = 0.0;    // (1.0 - sunlit) * packShadowStrength
    let block = vec3f(0.0);   // L3's tinted block light
    let shadowed = mix(vec3f(1.0), packShadeColour, shade);
    if (!bloxdLit()) {
        return PackLighting(day, sunlit, block, shadowed);
    }
    let cave = 1.0 - smoothstep(0.05, 0.5, light.skyLight);
    let ambient = light.ambientLightColour
        * mix(vec3f(1.0), packCaveTint * packCaveLift, cave);
    let night = mix(packMoonTint * packMoonGain, vec3f(1.0), day);
    let sky = mix(ambient, light.skyLightColour * night * shadowed,
        light.skyLight);
    // Block light fills what sky light leaves dark, up to 1.
    let withBlock = ambient + block * max(vec3f(1.0) - ambient, vec3f(0.0));
    let dark = (vec3f(1.0) - min(sky, vec3f(1.0)))
        * (vec3f(1.0) - min(withBlock, vec3f(1.0)));
    return PackLighting(day, sunlit, block, vec3f(1.0) - dark);
}

fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    let lit = pack_lighting(l);
    out.colour = s.colour * lit.world;
    out.colour = bloxdApplyFog(out.colour, l);
    return out;
}
```

(スタブが L2/L3 の部品の代わりに入っており、ブロック単体でコンパイルできます。組み立てたパックでは本物の関数がそれを埋めます。) 鍵となる手は最後の 2 行です: `max(sky, block)` (エンジンの規則 — どちらかの光が勝つ) の代わりに、dark = *両方の*後に残るもの。だから洞窟の松明は、アンビエントがすでに与えたものを吹き飛ばさずに、空が見逃した部分を明るくします。

### L5. 面シェーディングの再構築

エンジンの面シェーディング — `ambient + directional × diffuse + emissive`、サチュレート — は、平坦なアンビエントフィルとランバートです。リファレンスはこれを組み替えます: フィルを減らし、コントラストを増やし、(屋外の昼には) 光が当たる面に暖色ティント、当たらない面に寒色ティントを与えます:

```wgsl
const packAmbientScale = 0.95;               // share of ambient light kept
const packFaceContrast = 1.15;               // unlit faces this times as dark
const packLitTint = vec3f(1.0, 1.0, 0.98);   // outdoors by day, lit faces
const packShadeTint = vec3f(0.92, 0.96, 1.12); // and faces turned away

fn pack_faceShade(light: BloxdLightIn, day: f32) -> vec3f {
    let fill = light.ambient * packAmbientScale;
    let base = saturate(fill + light.directional * light.diffuse
        + light.emissive);
    let shaded = max(vec3f(1.0) - (vec3f(1.0) - base) * packFaceContrast,
        vec3f(0.0));
    let open = smoothstep(0.5, 0.95, light.skyLight);
    let outdoors = day * open * (1.0 - saturate(max(light.emissive.r,
        max(light.emissive.g, light.emissive.b))));
    let directLit = smoothstep(0.15, 0.85, light.directional);
    let tint = mix(packShadeTint, packLitTint, directLit);
    return shaded * mix(vec3f(1.0), tint, outdoors);
}

fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    if (bloxdLit()) {
        let day = smoothstep(0.35, 0.85,
            dot(l.skyLightColour, vec3f(0.2126, 0.7152, 0.0722)));
        out.colour = s.colour * pack_faceShade(l, day);
        out.colour = bloxdApplyFog(out.colour, l);
    }
    return out;
}
```

`packFaceContrast` > 1 は*光の当たらない*側を暗くします (`1 − x` の形なので、暗くしかできません)。光る面 (`emissive` — 松明、フルブライトのモデル) は屋外ティントから除外されるため、正午に*余計に*光ることはありません。`litColour` はこのベースのまわりにオーバーレイとエンチャントの色をミックスします ([入出力構造体](../api/structures.md)参照)。リファレンスの正確な順序は overlay → shade → enchant です。

### L6. グレード: リフト、バイブランス、高輝度彩度、暗部トーン、ソフトクリップ

パック全体のための 1 つの色変換。ライティングの後、フォグの前に適用します。順序どおりの 5 手、それぞれに理由があります:

```wgsl
fn pack_luma709(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }
fn pack_peak(c: vec3f) -> f32 { return max(c.r, max(c.g, c.b)); }

// Mid-tones lifted, black and white untouched: 4·k·x²(1-x)² peaks at x=0.5.
fn pack_midLift(x: f32, k: f32) -> f32 {
    return x + 4.0 * k * x * x * (1.0 - x) * (1.0 - x);
}
fn pack_softClip(colour: vec3f, knee: f32) -> vec3f {
    let top = pack_peak(colour);
    if (top <= knee) {
        return colour;
    }
    let room = 1.0 - knee;
    let squeezed = knee + room * (1.0 - 1.0 / (1.0 + (top - knee) / room));
    return colour * (squeezed / top);
}

const packSaturation = 1.18;         // by day
const packNightSaturation = 1.28;    // and at night
const packVibrance = 0.12;           // extra, for dull colours only
const packBrightSaturation = 1.07;   // at most, for already-bright colours
const packMidLiftAmount = 0.16;      // midtone lift strength
const packKnee = 0.94;               // channels ease to 1 above this
const packDarkTone = vec3f(0.96, 0.99, 1.05); // dark colours times this

fn pack_grade(colour: vec3f, day: f32) -> vec3f {
    // 1. Saturation by day/night, around luminance.
    let saturation = mix(packNightSaturation, packSaturation, day);
    let luminance = max(pack_luma709(colour), 1e-4);
    // 2. Midtone lift: scale the colour so its luminance is the lifted value.
    let x = min(luminance, 1.0);
    let lifted = pack_midLift(x, packMidLiftAmount);
    let raised = colour * (lifted / luminance);
    // 3. Vibrance: dull colours (small channel spread) saturate more.
    let top = pack_peak(raised);
    let spread = top - min(min(raised.r, raised.g), raised.b);
    let dull = 1.0 - saturate(spread * 2.5);
    let amount = max(saturation + packVibrance * dull, 1.0);
    let aroundLuma = vec3f(lifted) + (raised - vec3f(lifted)) * amount;
    // 4. Bright saturation around the *peak* (not luminance) so no channel
    //    passes 1: sand and snow desaturate less than the luma rule allows.
    let bright = max(min(amount, packBrightSaturation), 1.0);
    let aroundPeak = vec3f(top) - (vec3f(top) - raised) * bright;
    let blend = smoothstep(0.6, 0.9, top);
    let saturated = max(mix(aroundLuma, aroundPeak, blend), vec3f(0.0));
    // 5. Dark tone tint, then soft clip at the knee.
    let brightness = smoothstep(0.05, 0.75, pack_luma709(saturated));
    let tone = mix(packDarkTone, vec3f(1.0), brightness);
    return pack_softClip(saturated * tone, packKnee);
}

fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    if (bloxdLit()) {
        let day = smoothstep(0.35, 0.85,
            dot(l.skyLightColour, vec3f(0.2126, 0.7152, 0.0722)));
        out.colour = pack_grade(out.colour, day);
    }
    return out;
}
```

各手が存在する理由: **中間トーンリフト** (`4k·x²(1−x)²`、両端でゼロ) は、空の白も洞窟の黒も触らずに地形を泥から持ち上げます。**バイブランス**はチャンネル幅で*くすみ*を測るため、灰色の石は彩度が上がり、彩度の高い花は上がりません。**ピーク基準の高輝度彩度**はアンチクリップの規則です — *最大チャンネルのまわりで*チャンネルを押し広げても、それを超えるチャンネルは作れないため、砂や雪は白飛びせず深まります。**暗部トーン**は暗い側だけをティントします (夜の影はわずかに青へ)。**ソフトクリップ** ([数式小技集](math.md)より) は硬いクランプを置き換え、グリントは平坦な色に切断されるのではなく、白へなだらかに寄せられます。

### L7. 昼のブロック光の色漏れ

昼の満日光では、ブロック光が何かを*明るく*する余地はありません — その寄与は光ではなく色です。リファレンスはそこに乗ります: 正午の松明のそばでは、色は松明の色へ少し曲がり、光源で最も強く、ゲーム自身のブロック光とともに減衰します:

```wgsl
fn pack_peak(c: vec3f) -> f32 { return max(c.r, max(c.g, c.b)); }
// (pack_tintedBlockLight from L3 supplies `lit.block`)

const packSpill = 0.2;        // by day, colours turn this far towards block light
const packSpillFocus = 4.0;   // falling off by this power of the game's light

fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    if (bloxdLit()) {
        let day = smoothstep(0.35, 0.85,
            dot(l.skyLightColour, vec3f(0.2126, 0.7152, 0.0722)));
        let raw = max(l.blockLight, l.heldLight);
        let near = pow(min(pack_peak(raw), 1.0), packSpillFocus);
        let spill = packSpill * near * l.skyLight * day;
        if (spill > 0.0) {
            let torch = vec3f(1.23, 1.03, 0.76);
            let towards = torch / pack_peak(torch);
            out.colour = mix(out.colour, towards, spill);
        }
    }
    return out;
}
```

`skyLight × day` でゲートしてください — 真夜中の洞窟の松明は、*ティント*ではなく*照る*べきです (L4 の仕事)。そして、これが何でないかに注意: ブルームではありません。サンプリングできる画面の近傍がありません。*炎のまわりの色付きの暖かさ*として読めます。

### L8. コードが走る順序 (とフォグの位置)

組み立てたパイプライン、1 つのフック、順序どおり — 水/氷の特殊ケースはパイプラインを置き換えるのではなく、その*内側で*分岐します:

```text
bloxdTerrainLight / bloxdModelLight
  ├─ lighting(light)              L4: day, sunlit, block, world
  ├─ [ice? iceColour(...)         氷のレシピ: 独自の面カーブ、
  │    else solidColour(...)]     その後は同じ grade へ
  │     ├─ faceShade(light, day)  L5
  │     ├─ litColour(...)         albedo × shade × world、overlay/enchant
  │     └─ grade(colour, day)     L6
  └─ spillAndFog(colour, light)   L7 の spill、そして bloxdApplyFog — 最後
```

繰り返す価値のある 2 つの規則: **グレードはフォグに先立つ**こと (フォグの色はゲームのものであって、あなたがグレードするものではありません)、そしてエンジン色を置き換える light フックでは、**`bloxdApplyFog` が常に最後の呼び出し**であること — その戻り値が画面に載るものです。リファレンスは `fogAlpha ≥ 0.98` でも早期リターンします (フォグの勝ち。あなたが計算するものは何も見えません) — 地平線での、ただでもらえる勝ちです。

### L9. パイプラインのパフォーマンス注記

- `lighting()` は**フラグメントごとに 1 回**計算され、すべての消費者が共有します — `PackLighting` 構造体がメモです。氷・水・地形は同じ関数を呼び、昼夜を再導出するものはありません。
- グレードはルーマ内積 ~2 回、`pow` 数回、`softClip` 1 回 — すべてのフラグメントで走れるほど安いですが、*すべての*フラグメントです: `pow` の指数は定数に保ち、ドライバが畳み込めるようにしてください。
- シャドウ (`bloxdShadow()`) はテクスチャ読み出し 1 回のコストです。リファレンスは `lighting()` の内側でフラグメントごとに 1 回だけ読み、効果ごとには読みません。
- 夜の彩度、バイブランス、中間トーンリフトは純粋な算術です — 「高そうに見える」グレードが、パイプラインで最も安い部分です。

## 関連

- [影の表現](../guides/shadows.md) — 本物のシャドウ API と空ボクセルフォールバック、端から端まで
- [リアル系レシピ](realism.md) — R9.1 (暖色×冷色)、R9.12 (しきい値シャドウ)、R9.10 (フォグ)、R9.11 (グレーディングの基本)
- [氷のレシピ](ice.md) — 独自の面ライティングをこのパイプラインに差し込むマテリアル
- [水のレシピ](water.md) — 同じパイプラインの液体分岐
- [ライティングの内部](../internals/lighting-internals.md) — エンジン自身の合成が何をするか (そしてパックが再構築する理由)
