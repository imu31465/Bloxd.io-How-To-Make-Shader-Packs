# प्रकाश

> लक्ष्य API: 5 · स्थिति: Verified (वर्तमान API पर पोर्ट किया गया — डिवाइस पर पुनः जाँच की सिफ़ारिश)
## कंट्रास्ट S-वक्र

```wgsl
fn pack_scurve(c: vec3f, strength: f32) -> vec3f {
    let c01 = clamp(c, vec3f(0.0), vec3f(1.0));
    return mix(c01, c01 * c01 * (vec3f(3.0) - 2.0 * c01), strength);
}
```

## दूरी की धुंध (स्वनिर्मित फ़ॉग)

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

## रात की नीली रोशनी और दीपक सुरक्षा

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

## अँधेरी गुफ़ाएँ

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

> `skyLight` लिफ्ट-बाद का मान आता है (अध्याय 10), इसलिए हल्का अवरोध (जैसे पेड़ के नीचे: कच्चा 0.87 → लिफ्ट के बाद 0.97) इस विधि से लगभग गहरा नहीं होता। यह गुफ़ाओं (कच्चा 0) पर काम करता है। "पेड़ की छाया" को तेज़ करने के लिए R9.12 की लिफ्ट-व्युत्क्रम + देहली विधि प्रयोग करें।

## रात का नीला परिवेश

> इस API में आकाश में सूर्य न होने पर `bloxdSunDirection()` शून्य हो जाता है। नीचे दिया गया दिशात्मक चांदनी नहीं है, बस अंधेरे आकाश पर जोड़ा गया क्षीण नीला परिवेश है। चंद्र दिशा स्वयं `-bloxdSunDirection()` से उपलब्ध है (केवल दिन-रात-चक्र वाली दुनियाएँ — [सूर्य और चंद्र](../internals/sun-and-moon.md))।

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

## सूर्यास्त के गर्म रंग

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

## इंजन आउटपुट बदलना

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

## एकीकृत लाइटिंग आर्किटेक्चर

ऊपर की रेसिपियाँ एक-एक प्रभाव हैं। यथार्थवादी पैक का लाइट हुक एक **पाइपलाइन** है — भीतर खेल की रोशनी, बाहर एक ग्रेड किया हुआ रंग — और उसके चरणों का क्रम वही जगह है जहाँ ज़्यादातर गुणवत्ता छिपी रहती है। यह खंड रेफ़रेंस पैक की पाइपलाइन को चरण-दर-चरण दर्ज करता है; हर चरण एक छोटा, बदले जा सकने वाला टुकड़ा है, और संख्याएँ उसी पैक की कैलिब्रेशन हैं (दोबारा समायोजित करें, विरासत में न लें)।

पाइपलाइन, उसी क्रम में जिसमें कोड चलता है:

1. **`lighting()`** — खेल की रोशनी को दोबारा भारित करना: दिन/रात, छायाएँ, ब्लॉक लाइट, गुफ़ा/चंद्र रंग → एक `world` लाइट रंग
2. **`faceShade()`** — खेल की प्रति-फ़ेस शेडिंग का पुनर्निर्माण (भराव, कंट्रास्ट, बाहरी रंग)
3. **`litColour()`** — albedo × फ़ेस शेड × world लाइट, साथ में मिलाए गए overlay और enchant
4. **`grade()`** — मिडटोन लिफ्ट, संतृप्ति/वाइब्रैंस, ब्राइट सैचुरेशन, डार्क टोन, सॉफ्ट क्लिप
5. **`spillAndFog()`** — दिन में ब्लॉक-लाइट का रंग-फैलाव, फिर खेल का फ़ॉग, सबसे अंत में

### L1. सूर्य के बिना दिन और रात

जिन दुनियाओं के आकाश में सूर्य नहीं है वहाँ `bloxdSunDirection()` शून्य होता है — सूर्य-ऊँचाई परीक्षण उन्हें हमेशा के लिए "मध्यरात्रि" कह बैठेगा। आकाश का *रंग* बेहतर जानता है: `luma(skyLightColour)` हर दुनिया में दिन में रोशन, रात में अँधेरा होता है:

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

जिन प्रभावों को *सूर्य की* ऊँचाई चाहिए (golden-hour रंगत), वे दिशा जाँचें — पर दोनों धारणाओं को अलग रखें: सूर्य-रहित दुनियाओं में भी दिन और रात होते हैं ([सूर्य और चंद्र](../internals/sun-and-moon.md))। कौन-सा प्रभाव कौन-सा संकेत लेता है, और दर्पण-दुनिया के प्रभाव यहाँ जान-बूझकर क्यों अनदेखा करते हैं — पूरा निर्णय-नियम [पानी रेसिपियाँ W6](water.md) में है।

### L2. असली छायाएँ, जो खेल की फ़ेस-शेडिंग बचाए रखें

`bloxdShadow()` 0–1 सूर्य/चंद्र की पहुँच है, पर वह **फ़ेस के रोशनी से मुड़ने पर भी फ़ीका पड़ता है** — अपने रंग को सीधे उससे गुणा करें तो जो फ़ेस पहले से गहरे थे उन्हें दोगुना गहरा कर देंगे। रेफ़रेंस उस फ़ेस-मुड़ाव घटक को वापस भाग देता है, केवल ज्यामितीय छाया रखते हुए, और उतनी ही मिलाता है जितना facing संकेत भरोसेमंद हो:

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

`mix(1.0, unshadowed, smoothstep(0.0, 0.25, facing))` ईमानदारी-शर्त है: जहाँ फ़ेस मुश्किल से रोशनी की ओर है (या रोशनी क्षितिज पर बैठी है), वहाँ वह भाग कचरा है, इसलिए fragment रोशन ही गिना जाता है। `packShadeColour` जानबूझकर नीली-सी है और सूर्य के रंग से पहले से भाजित है, ताकि सूर्य के गर्म होने पर भी छाया का *रंग* स्थिर रहे।

**`bloxdShadow()` के बिना** (पुराने बिल्ड, या सबके लिए एक ही कोड-पथ): sky-वॉक्सेल फ़ॉलबैक — लिफ्ट किए `skyLight` को उसके 0–15 स्तर पर डिकोड करें और सिर के ऊपर जो कुछ भी हो उसके नीचे छाया करें:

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

लिफ्ट वक्र और थ्रेशोल्ड-कट रूप का पूरा विवरण: [R9.12](realism.md) और [छायाएँ](../guides/shadows.md)।

### L3. गर्म मशाल, ठंडे बीकन, और आगे तक

`blockLight` RGB के रूप में आता है (इंजन की रंगीन रोशनी — मशालें गर्म, बीकन सियान)। R9.1 के रंग से आगे रेफ़रेंस का इलाज: **गर्म** (नीले पर लाल) और **ठंडी** (दोनों पर नीली) रोशनी पहचानें, गर्म रोशनी को `warmth` गुणक से मशाल-रंग की ओर घुमाएँ, ठंडी रोशनी को *सफ़ेद और रोशन* करें ताकि सियान बीकन कमज़ोर न लगें, और हर रोशनी की **पहुँच** खींचें — `1 − (1 − strength)^reach` मध्य-दूरी के फ़ॉलऑफ़ को दोबारा रोशन करता है, स्रोत पर 1 को पार किए बिना:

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

सफ़ेद रोशनी (बराबर चैनल) अछूती निकलती है; चैनल-अंतर पहचानने वाले ही *संतृप्त* रंगों को दोहरे रंग से बचाते हैं। हेल्ड लाइट के लिए `warmth` कम रखा जाता है, क्योंकि हाथ की मशाल अपने धारक को गर्म-लाल रोशन कर दे तो वह धूप से जला हुआ पढ़ा जाता है।

### L4. पूरी रोशनी एक struct में

इंजन रोशनी को `max` से जोड़ता है (कभी योग नहीं — [प्रकाश व्यवस्था की आंतरिक संरचना](../internals/lighting-internals.md) देखें), इसलिए जो पैक चाहता है कि ब्लॉक लाइट sky लाइट के छोड़े अँधेरे को *भर* दे, उसे अपनी संरचना ख़ुद बनानी होगी। रेफ़रेंस की संरचना: छाया से रंगी sky लाइट; रात में चंद्र का रंग और गेन; गुफ़ाओं में रंगा-उठाया ambient; और जो अँधेरा *न* sky *न* ब्लॉक लाइट भरता है, वही अंतिम रोशनी वापस घटाती है:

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

(स्टब L2/L3 के टुकड़ों की जगह लेते हैं ताकि ब्लॉक अकेले संकलित हो सके; जुड़े हुए पैक में असली फ़ंक्शन उन्हें भर देते हैं।) असली चाल आख़िरी दो पंक्तियाँ हैं: `max(sky, block)` (इंजन का नियम — एक रोशनी जीतती है) के बजाय, अँधेरा = *दोनों* के बाद जो बचा — इसलिए गुफ़ा में मशाल उसे रोशन कर देती है जिसे sky छोड़ गया था, बिना कभी ambient ने जो पहले ही दे दिया था उसे पार किए।

### L5. फ़ेस शेडिंग का पुनर्निर्माण

इंजन की फ़ेस शेडिंग — `ambient + directional × diffuse + emissive`, सैचुरेटेड — समतल ambient भराव और Lambert है। रेफ़रेंस उसे दोबारा ढालता है: कम भराव, ज़्यादा कंट्रास्ट, और (बाहर, दिन में) जिन फ़ेस पर रोशनी पड़ती है उन पर एक गर्म रंग और जिन पर नहीं पड़ती उन पर एक ठंडा रंग:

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

`packFaceContrast` > 1 *बिना-रोशनी* वाले सिरे को गहरा करता है (`1 − x` रूप का मतलब है यह कभी गहरा ही करता है, कभी रोशन नहीं); चमकते फ़ेस (`emissive` — मशालें, full-bright मॉडल) बाहरी रंग से बाहर रखे जाते हैं ताकि दोपहर में और *ज़्यादा* न चमकें। फिर `litColour` इस आधार के इर्द-गिर्द overlay और enchant रंग मिलाता है ([इनपुट व आउटपुट स्ट्रक्चर](../api/structures.md) देखें); रेफ़रेंस का सटीक क्रम है overlay → shade → enchant।

### L6. ग्रेड: लिफ्ट, वाइब्रैंस, ब्राइट सैचुरेशन, डार्क टोन, सॉफ्ट क्लिप

पूरे पैक के लिए एक रंग-रूपांतरण, लाइटिंग के बाद और फ़ॉग से पहले लागू। क्रम में पाँच चालें, हर एक की एक वजह:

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

हर चाल क्यों मौजूद है: **मिडटोन लिफ्ट** (`4k·x²(1−x)²`, दोनों सिरों पर शून्य) terrain को कीचड़ से उठाता है बिना आकाश-सफ़ेद या गुफ़ा-काला छेड़े; **वाइब्रैंस** *फीकेपन* को चैनल-फैलाव से मापता है ताकि धूसर पत्थर सैचुरेट हो और संतृप्त फूल न हों; **पीक के इर्द-गिर्द ब्राइट सैचुरेशन** क्लिप-रोकू नियम है — *अधिकतम चैनल के इर्द-गिर्द* चैनलों को खोलने से उससे ऊँचा चैनल नहीं बन सकता, इसलिए रेत और बर्फ़ बिना सफ़ेद उबाल के गहरे होते हैं; **डार्क टोन** केवल गहरे सिरे को रंगता है (रात की छायाएँ हल्की नीली हो जाती हैं); **सॉफ्ट क्लिप** ([गणित टूलबॉक्स](math.md) से) सख़्त clamp की जगह लेता है ताकि ग्लिंट समतल रंग में कटने के बजाय आराम से सफ़ेद की ओर जाएँ।

### L7. दिन में ब्लॉक-लाइट का रंग-फैलाव

पूरी धूप में ब्लॉक लाइट के पास किसी चीज़ को *रोशन* करने की गुंजाइश नहीं — उसका योगदान एक रंग है, रोशनी नहीं। रेफ़रेंस इसी से भरपूर लाभ उठाता है: दोपहर में मशाल के पास रंग थोड़े से मशाल के रंग की ओर झुक जाते हैं, स्रोत पर सबसे ज़्यादा और खेल की अपनी ब्लॉक लाइट के साथ गिरते हुए:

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

`skyLight × day` पर गेट करें — आधी रात गुफ़ा में मशाल को *रोशनी* देनी चाहिए, *रंग* नहीं (वह L4 का काम है)। और ध्यान दें कि यह क्या नहीं है: यह bloom नहीं है; सैंपल करने के लिए स्क्रीन का कोई पड़ोस मौजूद नहीं है। यह *लौ के इर्द-गिर्द रंगीन गर्माहट* के रूप में पढ़ा जाता है।

### L8. कोड जिस क्रम में चलता है (और फ़ॉग कहाँ जाता है)

जुड़ी हुई पाइपलाइन, एक ही हुक, क्रम में — पानी/बर्फ़ के विशेष मामले उसे बदलने के बजाय उसके *भीतर* ब्रांच करते हुए:

```text
bloxdTerrainLight / bloxdModelLight
  ├─ lighting(light)              L4: day, sunlit, block, world
  ├─ [ice? iceColour(...)         बर्फ़ रेसिपियाँ: अपना फ़ेस-वक्र,
  │    else solidColour(...)]     फिर नीचे वही grade
  │     ├─ faceShade(light, day)  L5
  │     ├─ litColour(...)         albedo × shade × world, overlay/enchant
  │     └─ grade(colour, day)     L6
  └─ spillAndFog(colour, light)   L7 का spill, फिर bloxdApplyFog — अंत में
```

दो नियम दोहराने लायक़ हैं: **ग्रेड फ़ॉग से पहले आता है** (फ़ॉग का रंग खेल का है, आपके ग्रेड करने का नहीं) और इंजन का रंग बदलने वाले लाइट हुक में **`bloxdApplyFog` हमेशा अंतिम कॉल है** — उसका वापसी-मान ही स्क्रीन पर पहुँचता है। रेफ़रेंस जहाँ `fogAlpha ≥ 0.98` हो वहाँ भी early-out करता है (फ़ॉग जीत चुका है; आपकी गणना का कुछ दिखता नहीं) — क्षितिज पर मुफ़्त की जीत।

### L9. पाइपलाइन के लिए प्रदर्शन टिप्पणियाँ

- `lighting()` **प्रति fragment एक बार** गणना होता है और हर उपभोक्ता उसे साझा करता है — `PackLighting` struct ही मेमो है। बर्फ़, पानी और terrain तीनों एक ही फ़ंक्शन बुलाते हैं; कोई दिन/रात दोबारा नहीं निकालता।
- ग्रेड ~2 लूमा डॉट, कुछ `pow` और एक `softClip` का है — हर fragment के लिए काफ़ी सस्ता, पर यह *हर* fragment पर है: `pow` के घातांक कॉन्स्टेंट रखें ताकि ड्राइवर उन्हें तह कर सकें।
- छायाएँ (`bloxdShadow()`) एक टेक्सचर रीड की क़ीमत हैं; रेफ़रेंस उसे `lighting()` के भीतर प्रति fragment एक बार पढ़ता है, कभी प्रति-प्रभाव नहीं।
- रात की संतृप्ति, वाइब्रैंस और मिडटोन लिफ्ट शुद्ध अंकगणित हैं — "महँगा दिखने वाला" ग्रेड पाइपलाइन का सबसे सस्ता हिस्सा है।

## संबंधित

- [छायाएँ](../guides/shadows.md) — असली शैडो API और sky-वॉक्सेल फ़ॉलबैक, सिरे से सिरे तक
- [यथार्थवाद रेसिपियाँ](realism.md) — R9.1 (गर्म×ठंडा), R9.12 (थ्रेशोल्ड छायाएँ), R9.10 (फ़ॉग), R9.11 (ग्रेडिंग की मूल बातें)
- [बर्फ़ रेसिपियाँ](ice.md) — एक मटीरियल जो अपनी फ़ेस लाइटिंग इसी पाइपलाइन में जोड़ता है
- [पानी रेसिपियाँ](water.md) — इसी पाइपलाइन की liquid शाखा
- [प्रकाश व्यवस्था की आंतरिक संरचना](../internals/lighting-internals.md) — इंजन की अपनी संरचना क्या करती है (और पैक उसे दोबारा क्यों बनाता है)
