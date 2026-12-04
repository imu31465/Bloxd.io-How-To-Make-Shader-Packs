# बादल रेसिपियाँ

> लक्ष्य API: 5 · स्थिति: Analyzed (v5 हेडर के विरुद्ध लिखा गया; हर कोड ब्लॉक सभी 8 वेरिएंट में एक WGSL वैलिडेटर पास करता है और एक ऑफ़लाइन WebGPU हार्नेस में रेंडर किया गया — अभी तक डिवाइस पर सत्यापित नहीं)

इंजन बादल नहीं बनाता। वह आपको एक **512×512 क्लाउड टेक्सचर** देता है जिसे आपका पैक एक बार बेक करता है, उसे वापस पढ़ने के लिए तीन फ़ंक्शन, और जो कुछ भी आप रंगें उसके पीछे इंजन के सूर्य, चंद्रमा और तारों को छिपाने के लिए `bloxdSetCloudCover`। वास्तविक दिखने वाले बादल तब पूरी तरह आपके sky hook का काम हैं — यह पृष्ठ वही playbook है: पहले साफ़ पहचान में आने वाले बादल से लेकर पूरे बहते हुए, शेडेड, छाया-डालते आकाश तक।

## हिस्से कैसे जुड़ते हैं

| हिस्सा | क्या करता है | नियम |
|---|---|---|
| `bloxdCloudTexture` hook | टेक्सचर बेक करता है, हर टेक्सेल पर एक `f32`, `> 0` = "बादल" | किसी भी ड्रॉ से बाहर हर टेक्सेल पर एक बार चलता है: नॉइज़ हाँ; एक्सेसर, डेरिवेटिव, `discard`, फ़्रेम फ़ंक्शन (`bloxdSeconds`, …) और `bloxdWorldPosition` नहीं |
| `bloxdCloudTexel(texel)` | बेक किया हुआ मान पढ़ता है (हर 512 पर wrap) | बेक hook आवश्यक; जहाँ पैक चलता है वहाँ से बुलाया जा सकता है |
| `bloxdCloudSignedDistance(texel)` | निकटतम विपरीत प्रकार तक, टेक्सेल में, साइन्ड Chebyshev दूरी: बादल के भीतर −1…−16, बाहर +1…+16, किनारा पार करने पर ±1 | एक रीड; "0 का मतलब इंजन यह पता नहीं लगा सका" |
| `bloxdCloudSignedDistanceAhead(texel, direction)` | वही, केवल आगे के टेक्सेल गिनते हुए — उस ओर कूच करता हुआ कोड अपने अगले `abs(r) − 1` चरण छोड़ सकता है | टेक्सचर के आर-पार कूच के लिए |
| `bloxdSetCloudCover(cover)` | हर स्काई पिक्सेल पर: उसका कितना हिस्सा "ढका हुआ" है (0 साफ़, 1 ढका हुआ); तारे, सूर्य और चंद्रमा केवल बचे हुए साफ़ हिस्से से ही दिखते हैं | केवल Sky hook; अंतिम कॉल मान्य है |

जो पैटर्न सबको आपस में जोड़कर रखता है: **एक फ़ील्ड, तीन जगहें।**

1. **बेक** फ़ील्ड को थ्रेशोल्ड से काटकर टेक्सचर में डालता है — उसकी साइन्ड दूरी वही है जो इंजन आपके लिए पहले से गणना करके रखता है।
2. **Sky hook** बादल रंगता है, टेक्सचर पढ़कर (और नरम किनारों के लिए वही नॉइज़ लगातार दोबारा आँककर — वह deterministic है)।
3. **लाइट हुक** वही टेक्सचर उसी world→texel मैपिंग से पढ़ते हैं, इसलिए terrain की छायाएँ ठीक बादलों के नीचे बैठती हैं।

चूँकि बेक एक बार होता है (पैक लोड होने पर या उसका कोड बदलने पर), सारी गति — हवा, रूप-बदलाव — *वहाँ से आती है जहाँ से आप पढ़ते हैं*, दोबारा बेक से कभी नहीं।

> सूर्य/चंद्रमा/तारों की रेसिपियाँ और cover की क्रियाविधि [आकाश, सूर्य और चंद्र की रेसिपियाँ](sky.md) में समझाई गई हैं; यह पृष्ठ `bloxdSetCloudCover` से इंजन के पिंडों को बादलों के पीछे छिपाता है।

## C1. बुनियादी बादल

जो न्यूनतम अब भी "बादल" पढ़ा जाता है: टेक्सचर में बेक हुआ एक periodic-noise कॉल, कैमरे के ऊपर एक समतल परत पर रंगा हुआ, इतना अपारदर्शी कि इंजन का सूर्य उसके पीछे छिप जाए।

```wgsl
// --- बेक: थ्रेशोल्ड लगाया गया periodic नॉइज़ ------------------------------
// Gradient noise 2D periodic हर period पर ठीक-ठीक tile होता है; p को ऐसे scale
// किया गया है कि एक period 512 टेक्सेल में समा जाए, तो टेक्सचर सीमलेस है.
fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let p = vec2f(texel) * (16.0 / 512.0);          // टेक्सचर के आर-पार 16 नॉइज़ कोशिकाएँ
    let n = bloxdGradientNoise2dPeriodic(p, vec2f(16.0), vec2i(0, 0));
    return select(-1.0, 1.0, n.x > 0.60);
}

// --- स्काई: पैटर्न को समतल परत पर रंगें ------------------------
const packCloudHeight = 192.0;   // परत का world Y
const packCloudScale = 8.0;      // प्रति टेक्सेल ब्लॉक (पैटर्न हर 4096 ब्लॉक पर दोहराता है)

fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    // केवल जहाँ परत कैमरे के ऊपर और हमारे सामने हो.
    if (sky.direction.y > 0.02) {
        let cam = bloxdWorldPosition(bloxdEyePosition());
        let t = (packCloudHeight - cam.y) / sky.direction.y;
        let hit = cam.xz + sky.direction.xz * t;
        let texel = vec2i(hit / packCloudScale);
        if (bloxdCloudTexel(texel) > 0.0) {
            // इंजन के सूर्य, चंद्रमा और तारों को पीछे छिपाने के लिए काफ़ी अपारदर्शी.
            bloxdSetCloudCover(0.95);
            out.colour = vec3f(0.97, 0.97, 0.99);
        }
    }
    return out;
}
```

दो चीज़ें इसे सही दिखाती हैं, और वे वही दो हैं जिनकी हर बादल-परत को ज़रूरत है:

- **एक समतल प्लेन, गुंबद नहीं।** `packCloudHeight` ऊँचाई पर रखी समतल परत से view ray का प्रतिच्छेदन perspective मुफ़्त में देता है: बादल क्षितिज की ओर सिकुड़ते हैं, और कैमरा हिलाने पर वे सही parallax के साथ हिलते हैं।
- **दुनिया से बंधी मैपिंग।** `hit` world ब्लॉकों में है, इसलिए बादल-पैटर्न दुनिया से जुड़ा रहता है (`bloxdWorldPosition(bloxdEyePosition())` कैमरे की world स्थिति है; Sky hook में फ़्रेम फ़ंक्शन चल सकते हैं — "फ़्रेम फ़ंक्शन नहीं" का नियम बेक का है)।

## C2. यथार्थवादी क्यूमुलस

अपग्रेड: जैविक फुलकों के लिए multi-scale नॉइज़, नरम (non-blocky) किनारों के लिए लगातार दोबारा आँका जाता फ़ील्ड, भीतरी शेडिंग के लिए बेक किए टेक्सचर की साइन्ड दूरी, और एक सूर्य-पक्ष सैंपल ताकि बादलों के किनारे रोशनी की ओर रहें। यही वह रेसिपी है जिसे उठाकर अपनाना चाहिए।

```wgsl
const packCloudHeight = 192.0;   // परत का world Y
const packCloudScale = 6.0;      // प्रति टेक्सेल ब्लॉक: पैटर्न 512 * 6 = 3072 ब्लॉक में फैला है
const packCloudThreshold = 0.60;

// क्लाउड फ़ील्ड: > packCloudThreshold बादल है. टाइल होने वाले periodic नॉइज़ की
// तीन ऑक्टेव. p को 2 से गुणा करने पर feature का आकार आधा हो जाता है; हर period
// अपनी ऑक्टेव की रेंज टेक्सचर पर बाँटता है, इसलिए तीनों ठीक-ठीक tile होती हैं.
fn pack_cloudField(p: vec2f) -> f32 {
    // p टेक्सचर को [0, 16) पर मैप करता है; एक p इकाई = 16 टेक्सेल = 96 ब्लॉक.
    let region = bloxdGradientNoise2dPeriodic(p * 0.5, vec2f(8.0), vec2i(0, 0));     // क्षेत्र: ~45 टेक्सेल
    let puff = bloxdGradientNoise2dPeriodic(p, vec2f(16.0), vec2i(40, 40));          // फुलके: ~22 टेक्सेल
    let detail = bloxdGradientNoise2dPeriodic(p * 2.0, vec2f(32.0), vec2i(120, 120)); // दाना: ~11 टेक्सेल
    let patchMask = smoothstep(0.40, 0.62, region.x);
    return puff.x * mix(0.84, 1.10, patchMask) + 0.15 * (detail.x - 0.5);
}

// World XZ -> सतत नॉइज़ निर्देशांक (एक p इकाई = 512 * scale / 16 ब्लॉक).
fn pack_cloudCoords(worldXZ: vec2f) -> vec2f {
    return worldXZ / vec2f(packCloudScale * 16.0);
}

// --- बेक: वही फ़ील्ड, थ्रेशोल्ड के साथ टेक्सचर में ------------
fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let p = vec2f(texel) / vec2f(f32(bloxdCloudTextureSize)) * vec2f(16.0);
    return select(-1.0, 1.0, pack_cloudField(p) > packCloudThreshold);
}

// --- स्काई: सूर्य-पक्ष रोशनी वाले नरम क्यूमुलस ----------------------
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let sunLen = length(bloxdSunDirection());
    let horizonFade = smoothstep(0.02, 0.14, sky.direction.y);
    if (horizonFade <= 0.0) { return out; }

    let cam = bloxdWorldPosition(bloxdEyePosition());
    let t = (packCloudHeight - cam.y) / sky.direction.y;
    let hit = cam.xz + sky.direction.xz * t;

    // 1. सतत फ़ील्ड से नरम कवरेज (कोई टेक्सेल-सीढ़ी नहीं).
    let v = pack_cloudField(pack_cloudCoords(hit));
    let coverage = smoothstep(packCloudThreshold, packCloudThreshold + 0.07, v);

    // 2. बेक किए टेक्सचर की साइन्ड दूरी से भीतरी शेडिंग.
    let texel = vec2i(hit / packCloudScale);
    let d = bloxdCloudSignedDistance(texel);          // भीतर -16..-1, बाहर +1..+16
    let depth = clamp(-d, 0.0, 16.0);                 // किनारे पर 1, गहरे भीतर 16+

    // 3. सूर्य-पक्ष रोशनी: क्या सूर्य की ओर का टेक्सेल साफ़ है?
    var sunFacing = 0.5;
    if (sunLen > 0.0) {
        let sunDir = bloxdSunDirection() / sunLen;
        let sunAz = normalize(vec2f(sunDir.x, sunDir.z) + vec2f(1e-5, 0.0));
        let dLit = bloxdCloudSignedDistance(texel + vec2i(sunAz * vec2f(6.0 / packCloudScale)));
        sunFacing = select(1.0, 0.0, dLit < 0.0);
    }

    // 4. रंग: धूप से रोशन किनारे, नीले-धूसर आधार, सूर्य नीचे होने पर उष्ण.
    let sunY = select(0.0, bloxdSunDirection().y / sunLen, sunLen > 0.0);
    let lowness = 1.0 - clamp(sunY * 3.0, 0.0, 1.0);
    let lit = mix(0.72, 1.02, sunFacing);
    let core = mix(1.0, 0.80, smoothstep(3.0, 14.0, depth));
    var cloudColour = vec3f(0.99, 0.99, 1.00) * (lit * core);
    cloudColour = mix(cloudColour, cloudColour * vec3f(1.05, 0.75, 0.55), lowness * 0.6);

    // 5. जोड़ें, और इंजन के सूर्य, चंद्रमा व तारों को केवल झिरियों से दिखने दें.
    let alpha = coverage * horizonFade;
    out.colour = mix(out.colour, cloudColour, alpha);
    bloxdSetCloudCover(alpha);
    return out;
}
```

यह क्यों काम करता है, हिस्सा-दर-हिस्सा:

- **सीमलेस टाइलिंग।** टेक्सचर को हर 512 टेक्सेल पर दोहराना ज़रूरी है, वरना हर `512 × scale` ब्लॉक पर एक सीम दिखेगी। दो नियम: टेक्सचर को `p ∈ [0, 16)` पर मैप करने पर हर `bloxdGradientNoise2dPeriodic` period अपनी ऑक्टेव की रेंज को विभाजित करना चाहिए (8 आठ को विभाजित करता है, 16 सोलह को, 32 बत्तीस को — जहाँ ऑक्टेव `p * 2` पढ़ती है, उसकी रेंज 32 है); और `bloxdValueNoise2d`/`Lattice` केवल आधे-टेक्सेल पैमाने पर tile होते हैं (1–2 टेक्सेल के feature), इसलिए उससे मोटी हर चीज़ को periodic gradient नॉइज़ से ही लेना होगा।
- **Feature का आकार p-पैमाना तय करता है, period नहीं।** एक p इकाई `512 × scale / 16` ब्लॉक है; gradient-नॉइज़ का feature ~0.7 p इकाई का होता है। Period बस यह तय करता है कि टेक्सचर में कितने दोहराव समा जाएँ। एक ऑक्टेव बारीक जाने के लिए `p` (और period) को 2 से गुणा करें — केवल period बढ़ाकर नहीं।
- **सीड आपस में असंबद्ध होने चाहिए।** 64 तक के period के लिए, बड़े period से कम-से-कम दोगुना दूर (mod 256) रखे सीड असंबद्ध नॉइज़ देते हैं; पास के सीड खिसकी हुई प्रतियाँ दे सकते हैं। ऊपर के `(0,0)`, `(40,40)`, `(120,120)` आपस में सुरक्षित हैं।
- **थ्रेशोल्ड कवरेज का डायल है।** Gradient नॉइज़ 0.5 पर केंद्रित होता है और ज़्यादातर 0.2–0.8 के भीतर रहता है, इसलिए 0.55–0.66 के थ्रेशोल्ड कवरेज को ~40% से घटाकर बिखरे हुए फुलकों तक ले जाते हैं। `packCloudThreshold + 0.07` किनारे की feather है।
- **Cover, alpha का अनुसरण करता है।** पेंट का alpha `bloxdSetCloudCover` को देने से इंजन का सूर्य पतले बादल के पीछे फ़ीका पड़ता है और गाढ़े के पीछे ग़ायब हो जाता है — पूरे आकाश की सबसे बड़ी यथार्थवादी जीत।

## C3. पतली सिरस (cirrus) लकीरें

Anisotropic नॉइज़ — एक अक्ष पर निचोड़ा हुआ, दूसरे पर खींचा हुआ — साथ में थोड़ी ऊँची परत और कम alpha। फ़ील्ड बदलें और रंगें; बाकी सब C2 ही है।

```wgsl
const packCirrusHeight = 320.0;
const packCirrusScale = 5.0;      // प्रति टेक्सेल ब्लॉक: पैटर्न 2560 ब्लॉक में फैला है

// लकीरें: p.x निचोड़ा हुआ, p.y खींचा हुआ. Period (8, 64) इन पैमानों पर टेक्सचर की
// रेंज को विभाजित करता है, इसलिए tile होता है.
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

    // पतली, नरम की गई कवरेज: कभी पूरी तरह अपारदर्शी नहीं.
    let v = pack_cirrusField(pack_cirrusCoords(hit));
    let coverage = smoothstep(0.60, 0.78, v) * 0.55;

    // पतले किनारों पर मंद चमक (साइन्ड दूरी), कोई भारी शेडिंग नहीं.
    let texel = vec2i(hit / packCirrusScale);
    let d = bloxdCloudSignedDistance(texel);
    let thin = 1.0 - smoothstep(1.0, 8.0, -d);      // किनारों पर ज़्यादा चमक

    let colour = mix(vec3f(0.96, 0.97, 1.00), vec3f(1.0), thin * 0.4);
    let alpha = coverage * horizonFade;
    out.colour = mix(out.colour, colour, alpha);
    // सिरस पतली होती है: थोड़ा ही cover रखें (सूर्य फिर भी रोशनी देता रहे).
    bloxdSetCloudCover(alpha * 0.5);
    return out;
}
```

## C4. शेडिंग: सूर्य-पक्ष रोशनी, चाँदी किनारे, नीले-धूसर आधार

C2 की शेडिंग को और आगे, एक पूरे drop-in Sky hook के रूप में (फ़ील्ड और बेक C2 जैसा ही — बस hook बदलें और अंतर देखें)। तीनों सामग्री `bloxdCloudSignedDistance` पर एक-से-एक मैप होती हैं:

- **गहराई** (`-d`, किनारे पर 1, गहरे भीतर 16+) — मोटाई बढ़ने पर आधार नीले-धूसर होते जाते हैं;
- **सूर्य-पक्ष सैंपल** (सूर्य के azimuth की ओर `texel + step` पर `d`) — जिन किनारों का सूर्य-पक्ष साफ़ है वे रोशन होते हैं;
- **चाँदी किनारा (silver lining)** — सूर्य की ओर मुँह किए किनारे *पर* शून्य के पास गहराई: धार की चमक।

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

    // शेडिंग के इनपुट.
    let d = bloxdCloudSignedDistance(texel);              // भीतर -16..-1
    let depth = clamp(-d, 0.0, 16.0);                     // किनारे पर 1
    var sunAz = vec2f(1.0, 0.0);
    var sunUp = 1.0;
    if (sunLen > 0.0) {
        let sunDir = bloxdSunDirection() / sunLen;
        sunAz = normalize(vec2f(sunDir.x, sunDir.z) + vec2f(1e-5, 0.0));
        sunUp = sunDir.y;
    }

    // 1. सूर्य-पक्ष रोशनी: सूर्य की ओर का टेक्सेल.
    let step = vec2i(sunAz * vec2f(6.0 / packCloudScale));
    let dLit = bloxdCloudSignedDistance(texel + step);
    let sunFacing = select(1.0, 0.0, dLit < 0.0);
    // 2. चाँदी किनारा: सूर्य की ओर मुँह किए किनारे के ठीक भीतर.
    let silver = sunFacing * (1.0 - smoothstep(0.0, 4.0, depth));
    // 3. नीले-धूसर आधार: जितनी गहराई और सूर्य जितना ऊँचा, उतना गहरा (मोटा लुक).
    let base = mix(1.0, 0.72, smoothstep(2.0, 16.0, depth) * clamp(sunUp * 2.0, 0.0, 1.0));
    // 4. दूरी की धुंध: बादल क्षितिज-पट्टी में घुल जाते हैं.
    let haze = horizonFade;

    var shade = mix(base, 1.04, sunFacing * 0.5);
    var cloudColour = vec3f(0.99, 0.99, 1.00) * shade;
    cloudColour += vec3f(1.00, 0.97, 0.88) * silver * 0.35;          // उष्ण धार-रोशनी
    cloudColour = mix(cloudColour, out.colour, (1.0 - haze) * 0.6);  // क्षितिज की ओर धुंध

    let alpha = coverage * haze;
    out.colour = mix(out.colour, cloudColour, alpha);
    bloxdSetCloudCover(alpha);
    return out;
}
```

> `6.0 / packCloudScale` का कदम यानी "सूर्य की ओर ~6 ब्लॉक देखो" — डिफ़ॉल्ट पैमाने पर एक टेक्सेल। बड़ा कदम मोटी परतों को रोशन करता है; ±step पर दो सैंपल नरम, दो-टोन शेडिंग देते हैं।

## C5. चलते बादल और उनकी छायाएँ

टेक्सचर एक बार बेक होता है, इसलिए गति *वहाँ है जहाँ से आप उसे पढ़ते हैं*। दो नियम आकाश और ज़मीन को सिंक रखते हैं:

- **एक ही साझा मैपिंग फ़ंक्शन।** `pack_cloudTexelAt(worldXZ)` हवा का ऑफ़सेट लगाता है; sky hook और हर लाइट हुक उसे बुलाते हैं, इसलिए छाया हमेशा उसी बादल के नीचे रहती है जिसने उसे डाला है।
- **हवा के विरुद्ध ऑफ़सेट।** `worldXZ - wind × t` पर पढ़ने से पैटर्न *हवा के साथ* यात्रा करता है।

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

// हवा: +x के साथ 4 ब्लॉक/s, +z के साथ 1 ब्लॉक/s. वही एक साझा मैपिंग
// जिससे हर hook पढ़ता है.
fn pack_cloudTexelAt(worldXZ: vec2f) -> vec2i {
    let wind = vec2f(4.0, 1.0) * bloxdSeconds();
    return vec2i((worldXZ - wind) / vec2f(packCloudScale));
}

fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let p = vec2f(texel) / vec2f(f32(bloxdCloudTextureSize)) * vec2f(16.0);
    return select(-1.0, 1.0, pack_cloudField(p) > packCloudThreshold);
}

// --- स्काई: पैटर्न अब हवा के साथ बहता है ---------------------
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let horizonFade = smoothstep(0.02, 0.14, sky.direction.y);
    if (horizonFade <= 0.0) { return out; }

    let cam = bloxdWorldPosition(bloxdEyePosition());
    let t = (packCloudHeight - cam.y) / sky.direction.y;
    let hit = cam.xz + sky.direction.xz * t;

    // सतत फ़ील्ड खिसकी हुई स्थिति पर भी आँका जाता है.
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

// --- terrain: ऊपर के बादलों से मेल खाती छायाएँ ------------------
// एक world बिंदु कितना रोशन है: धूप में 1, बादल के नीचे कम.
fn pack_sunlight(worldPos: vec3f) -> f32 {
    let sunLen = length(bloxdSunDirection());
    if (sunLen <= 0.0) { return 1.0; }
    let sunDir = bloxdSunDirection() / sunLen;
    if (sunDir.y <= 0.05) { return 1.0; }               // बादल-छाया के लिए सूर्य बहुत नीचे
    // इस बिंदु से गुज़रती सूर्य-किरण जहाँ क्लाउड परत को काटती है.
    let t = (packCloudHeight - worldPos.y) / sunDir.y;
    if (t < 0.0) { return 1.0; }                        // परत नीचे है: कोई छाया नहीं
    let hit = worldPos.xz + sunDir.xz * t;
    let d = bloxdCloudSignedDistance(pack_cloudTexelAt(hit));
    // नरम छाया-किनारा; एक sky-scatter फ़्लोर रखें ताकि कभी काला न हो.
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

छाया का गणित एक समतल-प्रतिच्छेदन है: world बिंदु से *सूर्य की ओर* चलें जब तक परत की ऊँचाई न आ जाए; वहाँ का टेक्सेल धूप या छाया तय करता है। चूँकि दोनों hook `pack_cloudTexelAt` साझा करते हैं, छाया ज़मीन पर ठीक उतनी ही खिसकती है जितना उसका बादल ऊपर खिसकता है — वही हवा, वही सेकंड।

## C6. पूरा आकाश

सब कुछ मिलाकर — multi-scale फ़ील्ड, बहाव, सूर्य-पक्ष शेडिंग, चाँदी किनारे, terrain *और* मॉडलों पर ज़मीन की छायाएँ, और एक ऐसा आकाश जो परत से ऊपर उड़ने पर भी सही दिखे। यही भेजें, फिर छेड़छाड़ करें।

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

// हवा और वही एक साझा टेक्सेल-मैपिंग जिस पर हर hook सहमत है.
fn pack_cloudTexelAt(worldXZ: vec2f) -> vec2i {
    let wind = vec2f(4.0, 1.0) * bloxdSeconds();
    return vec2i((worldXZ - wind) / vec2f(packCloudScale));
}

fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let p = vec2f(texel) / vec2f(f32(bloxdCloudTextureSize)) * vec2f(16.0);
    return select(-1.0, 1.0, pack_cloudField(p) > packCloudThreshold);
}

// --- स्काई --------------------------------------------------------------
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let sunLen = length(bloxdSunDirection());
    let cam = bloxdWorldPosition(bloxdEyePosition());

    // परत के नीचे और ऊपर दोनों जगह काम करता है: fade कैमरे जहाँ भी हो, रे की परत
    // की ओर चढ़ाव से लेता है.
    let toLayer = packCloudHeight - cam.y;
    let rising = sky.direction.y * select(f32(1.0), f32(-1.0), toLayer < 0.0);
    let horizonFade = smoothstep(0.02, 0.14, rising);
    if (horizonFade <= 0.0) { return out; }

    let t = toLayer / sky.direction.y;
    let hit = cam.xz + sky.direction.xz * t;
    let texel = pack_cloudTexelAt(hit);

    // कवरेज: सतत फ़ील्ड, खिसकी हुई स्थिति पर.
    let v = pack_cloudField(pack_cloudCoords(hit - vec2f(4.0, 1.0) * bloxdSeconds()));
    let coverage = smoothstep(packCloudThreshold, packCloudThreshold + 0.07, v);

    // शेडिंग: गहराई, सूर्य-पक्ष, चाँदी किनारा.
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

// --- ज़मीन: उन्हीं बादलों का अनुसरण करती छायाएँ -----------------------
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

## समायोजन तालिका

| नॉब | प्रभाव | सीमा जो बादल जैसी दिखे |
|---|---|---|
| `packCloudThreshold` | कवरेज | 0.55 (टूटा हुआ, ~40%) → 0.66 (बिखरे फुलके) |
| `packCloudScale` | पैटर्न का world आकार | 4–10 ब्लॉक/टेक्सेल; दोहराव `512 × scale` ब्लॉक है |
| `packCloudHeight` | परत की ऊँचाई | 150–250; दुनिया की निर्माण-ऊँचाई के साथ बढ़ाएँ |
| ऑक्टेव period | feature के आकार | क्षेत्र ≈ 3 × फुलके प्राकृतिक पढ़ा जाता है |
| हवा वेक्टर | गति और दिशा | 2–8 ब्लॉक/s; फ़ील्ड और मैपिंग में वही वेक्टर रखें |
| cover गुणक | इंजन के पिंड कितनी रोशनी खोते हैं | बादल के पीछे 1.0; सिरस के लिए ×0.5 |

## सीमाएँ और बारीक बातें

- **बेक जमा हुआ है।** `bloxdCloudTexture` पैक लोड होने पर (या उसका कोड बदलने पर) हर टेक्सेल पर एक बार चलता है। हर तरह की गति या रूप-बदलाव — हवा, बढ़वार, घुलना — *पढ़ने की जगह* में ऑफ़सेट डालकर ही आना चाहिए। बेक `bloxdSeconds()` या किसी भी फ़्रेम फ़ंक्शन को बिल्कुल नहीं पढ़ सकता।
- **टेक्सचर हर 512 टेक्सेल पर दोहराता है।** दुनिया `512 × scale` ब्लॉक की टाइल देखती है। डिफ़ॉल्ट 6 ब्लॉक/टेक्सेल पर वह 3,072 ब्लॉक है — ज़्यादातर render दूरियों से आगे; पैमाना घटाएँ तो क्षितिज का ध्यान रखें।
- **वैल्यू नॉइज़ tile नहीं होता (1–2 टेक्सेल के feature को छोड़कर)।** `bloxdValueNoise2d` और `Lattice` हर 256 इकाई पर दोहराते हैं; 512-टेक्सेल टेक्सचर पर केवल आधे-टेक्सेल पैमाने समान रूप से विभाजित होते हैं। उससे मोटी सीमें `bloxdGradientNoise2dPeriodic` से ही आनी चाहिए।
- **`bloxdCloudSignedDistance` टेक्सेलों पर क्वांटाइज़्द है** और ±16 पर सीमित। किनारे ~2 टेक्सेल में नरम होते हैं; चौड़ी penumbra के लिए सतत फ़ील्ड चाहिए, दूरी नहीं।
- **Cover हर पिक्सेल का है, हर पिंड का नहीं।** यह तारों, सूर्य और चंद्रमा को एक साथ मँदा करता है — बादल के पीछे यही चाहिए, पर सूर्य छिपाने वाले बादल-छेद से तारे दिखाए नहीं रख सकते।
- **परत एक समतल है।** असली बादलों की ऊँचाई और आयतन होता है; एक अकेला समतल अपने ऊपर दोबारा नहीं बन सकता। अलग-अलग ऊँचाई पर दो परतें (C5 का पैटर्न दो बार, अलग-अलग फ़ील्ड के साथ) मुख्य प्रभाव नकली रूप में दे देती हैं — दोनों परतों के बीच parallax, और उड़ने पर कैमरे के ऊपर एक परत।
- **लाइट हुक टेक्सचर पढ़ते हैं; स्काई दोनों पढ़ता है।** यदि लाइट हुक हवा का ऑफ़सेट छोड़ दें (या कोई और लगाएँ), तो छायाएँ बादलों से असिंक हो जाती हैं — हमेशा एक ही साझा मैपिंग फ़ंक्शन से जाएँ।
- **Liquid वेरिएंट लाइट हुकों को दो बार संकलित करते हैं** (`BLOXD_ALPHA` / `BLOXD_SCENE_DEPTH` के साथ और बिना); `pack_sunlight` किसी को नहीं छूता, इसलिए बिना गार्ड के हर जगह संकलित होता है।

## प्रदर्शन टिप्पणियाँ

- बेक रनटाइम पर मुफ़्त है: 262,144 टेक्सेल, एक बार, फ़्रेम-पथ से बाहर। वहाँ खुलकर ख़र्च करें — हर टेक्सेल पर तीन नॉइज़ कॉल बाद में कुछ नहीं बिगाड़ते।
- स्काई-पथ ही गर्म हिस्सा है: C2/C6 हर स्काई पिक्सेल पर 3 gradient-नॉइज़ मूल्यांकन (हर एक ~1 टेक्सचर रीड + ALU) और 2 साइन्ड-दूरी रीड का ख़र्च उठाते हैं। 1080p आकाश पर वह ठीक है; और सस्ता चाहिए तो सतत फ़ील्ड हटाकर कवरेज टेक्सचर + साइन्ड दूरी से निकालें (टेक्सेल-क्वांटाइज़्द किनारे स्वीकारते हुए)।
- लाइट हुक हर रोशन fragment पर चलते हैं: `pack_sunlight` 1–2 टेक्सचर रीड और मुट्ठी भर ALU है। `bloxdLit()` गार्ड उसे वहाँ छोड़ देता है जहाँ लाइटिंग बंद है।
- `bloxdCloudSignedDistanceAhead` कूच को सस्ता करने के लिए है: जिस टेक्सेल पर वह `r` लौटाए, उस दिशा में कूच अपने अगले `abs(r) − 1` चरण छोड़ सकती है — इंजन के सुझाए उपयोगों में सूर्य की ओर बादल-छाया की कूच और हवा की दिशा में निकटतम साफ़ झिरी कितनी दूर है यह पता लगाना शामिल है।

## संबंधित

- [आकाश, सूर्य और चंद्र की रेसिपियाँ](sky.md) — छिपाकर-पुनर्रंगण, शेप, तारे, cover की क्रियाविधि
- [सूर्य और चंद्र](../internals/sun-and-moon.md) — इंजन स्वयं क्या बनाता है
- [क्लाउड टेक्सचर हुक](../api/hooks.md) · [क्लाउड रीड और `bloxdSetCloudCover`](../api/functions.md) · [नॉइज़ फ़ंक्शन](../api/functions.md)
- [यथार्थवाद: दो स्कूल](../guides/realism.md) · [प्रदर्शन](../guides/performance.md)
