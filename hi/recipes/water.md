# पानी रेसिपियाँ

> लक्ष्य API: 5 · स्थिति: Analyzed (तकनीकें "Ultra" रेफ़रेंस पैक, `preset_ultra` से निकाली गई हैं; हर कोड ब्लॉक सभी 8 वेरिएंट में एक WGSL वैलिडेटर पास करता है — अभी तक डिवाइस पर सत्यापित नहीं)

इस पृष्ठ की हर चीज़ **स्यूडो रेंडरिंग** है: यह API दृश्य का रंग सैंपल नहीं कर सकता, इसलिए न screen-space reflection है और न refraction। पैक जो *कर* सकता है वह है — **एनालिटिक ग्रेडिएंट** वाली परतदार लहरों से एक चलती हुई सतह बनाना, परावर्तित किरण के साथ एक निजी आकाश-रंग को आईना करना, **तय टेक्सेलों पर स्थिर ग्लिंट** रखना, और — जहाँ तक केवल-लिक्विड गहराई-रीड `bloxdOpaqueBehind()` पहुँचता है — **पानी के किनारे के साथ-साथ झाग** बिछाना। बुनियादी बातें (fresnel, एक लहर-ट्रेन, पहला ग्लिंट) [पानी को प्राकृतिक दिखाना](../guides/water.md) में हैं; पूरे तालाब के सरल प्रभाव [तरल रेसिपियाँ](liquids.md) में हैं। यह पृष्ठ पूरा सिस्टम है।

रेफ़रेंस पैक अपने पानी को कई सोर्स फ़ाइलों में बाँटता है (सतह के लिए `waves.wgsl`, शेडिंग के लिए `water.wgsl`, किनारे के लिए `foam.wgsl`)। यह बँटवारा केवल authoring-time की है — मॉड्यूल-विभाजन का लोडर द्वारा पढ़ी जाने वाली single-file पैक से क्या संबंध है, यह [पैक आर्किटेक्चर](../guides/architecture.md) में देखें।

## परत-प्रणाली एक नज़र में

| परत | पैमाना | गति | किसे खिलाती है | झुकाव भार |
|---|---|---|---|---|
| **लहरें** (4 swell + 2 रिपल) | 0.85–24 rad/ब्लॉक | ×1 बहाव | ग्लिंट, शिखर-चमक, whitecaps, झाग का लपलपाना | सबसे मज़बूत |
| **Rough** | 0.07 | बहुत धीमी | जहाँ रिपल और whitecaps जमा होते हैं (झोंके) | — |
| **Drift** | 0.55 | धीमी | drift-झाग के धब्बे | मध्यम |
| **Chop** | 2.4 | तेज़ | झाग का दाना, बारीक रिपल झुकाव | बारीक |

हर परत उसी एनालिटिक-ग्रेडिएंट वैल्यू नॉइज़ की एक ही कॉल है (या लहर-योग), इसलिए पूरी सतह पर प्रति fragment मुट्ठी भर हैश मूल्यांकनों का ख़र्च आता है — टेक्सचर रीड बिल्कुल नहीं।

## W1. हैश, वैल्यू नॉइज़ और उसका एनालिटिक ग्रेडिएंट

**यह क्या हासिल करता है.** चार हैश मानों से नरम 2D नॉइज़ *और* उसकी सटीक ढाल — ढाल ही बाद में पानी को झुकाती है, इसलिए हम कभी नॉइज़ का संख्यात्मक अंतर नहीं निकालते।

**गणितीय सिद्धांत.** एक हैश हर पूर्णांक कोशिका पर एक यादृच्छिक पर स्थिर मान देता है (Dave Hoskins का *Hash without Sine* — कोई त्रिकोणमिति नहीं, इसलिए बड़े निर्देशांकों पर परिशुद्धता का नुक़सान नहीं)। वैल्यू नॉइज़ फिर एक कोशिका के चार कोनों के हैशों के बीच व्यापकरण करता है। **quintic** easing `w(f) = f³(f(6f−15)+10)` से व्यापकरण दो बार अवकलनीय हो जाता है, और उसका व्युत्पन्न `w'(f) = 30f²(f(f−2)+1)` सटीक है — इसलिए नॉइज़ का ग्रेडिएंट उन्हीं चार हैशों से मुफ़्त निकल आता है। यह इंजन के `bloxdValueNoise2dSlope` का पैक-पक्षीय जुड़वाँ है (जो नॉइज़ टेक्सचर पढ़ता है और हर 256 पर दोहराता है): अपना ख़ुद का बनाएँ जब आपको अपना पैमाना चाहिए, या कई प्रभावों को खिलाता *एक ही* हैश।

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

**हुक.** Surface या light — हेल्पर शुद्ध गणित हैं, कहीं से भी बुलाए जा सकते हैं (क्लाउड टेक्सचर बेक सहित, जो एक्सेसर मना करता है पर अंकगणित नहीं)।

**समस्याएँ और समाधान.** दिखती ग्रिड-सिलवटें इसका मतलब है कि easing ने चिकनाई खो दी — ढाल पढ़ते हुए भी आप cubic `w` पर लौट गए; ऊपर की quintic जोड़ी इस्तेमाल करें। spawn से दूर उड़ने पर *खिसकता* नॉइज़ इसका मतलब है कि आपने render स्थितियाँ हैश कीं — पहले `bloxdWorldPosition()` से बदलें।

## W2. यात्रा करते swell, warp किए गए ताकि कोई शिखर सीधा न दौड़े

**यह क्या हासिल करता है.** एक ही हवा-दिशा के इर्द-गिर्द चार swell ट्रेनें और साथ में दो बारीक रिपल, हर एक यात्रा करती sine जिसकी **world x और z के साथ ढाल एनालिटिक है** — और पूरे पैटर्न का डोमेन नॉइज़ से warp किया गया, ताकि शिखर मुड़ें और भटकें, क्षितिज तक सीधी लकीरें खींचने के बजाय।

**गणितीय सिद्धांत.** एक लहर है `sin(dot(world, heading)·frequency + t·speed)·height`; phase का अवकलन ढाल-वेक्टर `heading·cos(phase)·height·frequency` देता है, जिसे फ़ंक्शन ऊँचाई के साथ लौटाता है। कई frequency और heading पर ट्रेनों का योग एक व्यतिकरण-पैटर्न बनाता है। **Domain warping** लहरें आँकने से पहले सैंपल बिंदु को *एक धीमे नॉइज़ की अपनी ढाल के लंबवत* (`vec2f(-s.y, s.x)`) से विस्थापित करता है, इसलिए शिखर नॉइज़ के साथ मुड़ते हैं; हवा को समय से गुणा कर जोड़ने पर पूरा फ़ील्ड हवा की दिशा में बहने लगता है।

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

**समायोजन.** `packWindAngle` वह दिशा तय करता है जिसके इर्द-गिर्द हर ट्रेन बिखरी है — 0° से 360°। चार ऊँचाइयाँ (रेफ़रेंस में 0.38 / 0.26 / 0.16 / 0.10) एक गिरती श्रृंखला हैं: हर ट्रेन पर मोटे तौर पर आधी करते रहें वरना व्यतिकरण दलदल बन जाता है। Frequency 1.4→3.5 swell को फैलाती हैं; 17.5 / 24 वाली दो रिपल केवल झुकाव डालती हैं (W4), इसलिए उनकी ऊँचाइयाँ नन्ही रखें (≤ 0.02) वरना सतह भिनभिनाने लगती है।

**समस्याएँ और समाधान.** क्षितिज तक सीधी शिखर-लकीरें: warp बहुत कमज़ोर है — `0.84`/`1.1` जोड़ी बढ़ाएँ, या `bend` को W3 की तरह असली नॉइज़-ढाल दें। लहरें scrolling टेक्सचर की तरह साफ़ *खिसकती* दिखना: आपने हवा-वहाव दोगुना कर दिया — रेफ़रेंस केवल `flowing` से बहता है; `warped` में भी हवा जोड़ने पर वह दोगुना हो जाता।

**प्रदर्शन.** प्रति fragment छह sine/cosine और एक नॉइज़-ढाल (चार हैश); कोई टेक्सचर रीड नहीं। इस गिनती पर मोबाइल के लिए भी काफ़ी सस्ता — ज़रूरत पड़े तो ~70 ब्लॉक से आगे दो रिपल-ट्रेनें बंद कर दें।

## W3. चार परतें: swell के इर्द-गिर्द rough, drift, chop

**यह क्या हासिल करता है.** एक struct जिसमें बाद की रेसिपियों को जो कुछ चाहिए वह सब है: swell-योग, और साथ में अलग-अलग पैमाने और गति की तीन नॉइज़ परतें — *rough* (जहाँ रिपल जमा होते हैं), *drift* (धीमे झाग-धब्बे), *chop* (लहरों के साथ बहता बारीक दाना)।

**गणितीय सिद्धांत.** हर परत अपने पैमाने पर वही `pack_valueNoiseSlope` है, अपनी गति से अग्रसरित (drift swell से धीमा, chop सैंपल बिंदु में `wind × time` जोड़कर उनके *साथ* बहता है — यह advection है, animation नहीं)। struct मान और ढाल को साथ रखता है ताकि नॉर्मल (W4) और झाग रेसिपियाँ (W9, W11) एक ही मूल्यांकन पढ़ें।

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

**समायोजन.** पैमाना गुणक (0.07 / 0.55 / 2.4) ब्लॉक में धब्बे का आकार तय करते हैं — rough धब्बे लगभग 14 ब्लॉक चौड़े, chop लगभग आधा ब्लॉक। ढाल-पुनर्मापन (`0.55`, `2.4`) पैमाना-गुणक की शृंखला-नियम की क्रिया पूर्ववत करते हैं, झुकाव-ताक़तों को तुलनीय रखते हुए; इन्हें केवल पैमानों के साथ ही बदलें।

## W4. रिपल नॉर्मल: परतों से सतह को झुकाना

**यह क्या हासिल करता है.** समतल ऊपरी फ़ेस का नॉर्मल, परतों की ढालों के योग से झुका हुआ — वह कदम जो ऊँचाइयों को रोशनी-डालने-योग्य ज्यामिति में बदल देता है।

**गणितीय सिद्धांत.** ऊँचाई फ़ील्ड h(x,z) के लिए सतह का नॉर्मल है `normalize(vec3f(-dh/dx, 1, -dh/dz))`। रेफ़रेंस चिह्न को अपने झुकाव-भारों में समेटता है और परतों की ढालों को प्रति-परत ताक़त से जोड़ता है, जिसे **झोंकों** — rough परत के मान — से मापा जाता है, ताकि वही chop rough धब्बों में चुस्त और उनके बीच शांत रहे। साइडें (`normal.y < 0.5`) अछूती रहती हैं।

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

**समायोजन.** तीनों झुकाव-भार *पूरे* रूप की डायल हैं: `packWaveTilt` 0.03–0.10 शांत-से-हवादार पढ़ा जाता है; 0.15 से आगे ग्लिंट (W7) नॉइज़ में बिखर जाते हैं। झोंक-सीमा `0.65 + 0.7·rough` शांत 0.65 से चुस्त 1.35 तक फैली है।

**समस्याएँ और समाधान.** लहर-दिशा और ग्लिंट-लकीर एक रेखा में नहीं: आपने डोमेन warp किया पर ग्लिंट नहीं, या `packWindAngle` केवल एक जगह बदला — हवा हर जगह एक ही कॉन्स्टेंट होनी चाहिए। पानी के साथ न खिसकती चमकती "स्टैटिक": आपने नॉर्मल ढालों के बजाय *मानों* (अंतर निकालकर) से बनाया — W1 के एनालिटिक ग्रेडिएंट पर लौटें।

## W5. फैलते हुए छल्ले

**यह क्या हासिल करता है.** कुछ स्रोतों से फैलती संकेंद्री रिपल, और वे स्रोत ख़ुद भटकते हैं — बरसात की बूँदें, या मछलियाँ, बिना मछलियों के।

**गणितीय सिद्धांत.** एक छल्ला है `sin(radius·3.5 − time·4.2) · exp(−radius·0.35)`: बाहर की ओर यात्रा करती sine जिसे दूरी ने दबा रखा है। हर स्रोत `world + lean·9` पर बैठा है, जहाँ `lean` — फिर से — एक धीमे नॉइज़ की *ढाल* है, इसलिए उत्सर्जन-बिंदु खिसकता रहता है। छल्ले का सतह में योगदान त्रिज्य है: किरण `normalize(world − source)` के साथ ढाल, गुणा छल्ले का व्युत्पन्न; तीन स्रोतों का योग लाइट हुक के भीतर रिपल नॉर्मल (W4) में जुड़ता है।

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

**समायोजन.** `radius·3.5` ब्लॉक में छल्ले की तरंग-लंबाई है (≈1.8); `time·4.2` फैलाव की गति (≈0.7 छल्ले/s); `exp(−radius·0.35)` एक छल्ले को ~10 ब्लॉक तक मार देता है। `f32(i)·17.3` सीड तीनों स्रोतों के phase अलग-अलग ताल पर रखती है।

**प्रदर्शन.** तीन का एक लूप, भीतर एक नॉइज़-ढाल: लगभग W2 के warp की कीमत। ज़रूरत हो तो दूरी से गेट करें।

## W6. पानी के आईने के लिए एक निजी आकाश

**यह क्या हासिल करता है.** तीन कॉन्स्टेंट और सूर्य से गणना किया गया परावर्तन-रंग — ऊपर शीर्ष (zenith), नीचे क्षितिज, अँधेरे के बाद रात, सूर्यास्त पर एक उष्ण पट्टी और सूर्य के इर्द-गिर्द एक चमक — प्रति fragment `bloxdSky()` बुलाने से कहीं सस्ता, और खेल के आकाश से स्वतंत्र रूप से समायोजित।

**गणितीय सिद्धांत.** परावर्तित किरण की ऊँचाई `direction.y` (0–1 पर clamp, फिर `pow ·0.6` ताकि क्षितिज-पट्टी को चौड़ा भार मिले) क्षितिज से शीर्ष तक मिलाती है। सूर्यास्त का हिस्सा सूर्य की ऊँचाई से आता है — `golden(height)` क्षितिज के ठीक ऊपर चरम पर — और दो-पद की चमक (`pow(d, 8)·0.45 + pow(d, 64)·0.6`) चौड़े प्रभा-वलय और `dot(direction, sun)` के इर्द-गिर्द चमकते तेज़ केंद्र को मिलाकर लगभग बना देती है।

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

**`bloxdSky()` को कब प्राथमिकता दें.** असली फ़ंक्शन खेल के वास्तविक आकाश का अनुसरण करता है (किसी और पैक द्वारा उसके दोबारा रंगे जाने सहित); ऊपर का निजी आकाश सस्ता, स्थिर है, और पानी के मूड को आकाश से अलग रहने देता है। दोनों *रंग* परावर्तन हैं — कोई भी terrain, खिलाड़ियों या बादलों को आईना नहीं कर सकता; सैंपल करने को कोई दृश्य-रंग है ही नहीं। हमारे साथ कहें: **कोई SSR नहीं**।

**दो दिन-संकेत, दो काम।** ध्यान दें कि ऊपर का आकाश — और नीचे की हर दर्पण-दुनिया की चीज़ (ग्लिंट का रंग, लहर-शिखर की चमक, whitecap और फ़ोम का रंग) — `dayBySun(sun)`, यानी **सूर्य की ऊँचाई** पर चलती है, जबकि lighting pipeline ([लाइटिंग रेसिपियाँ L1](lighting.md)) `daylight(light)`, यानी **आकाशी रंग की luma** पर चलती है। रेफ़रेंस पैक इसे साफ़ कहता है ("Sky, glints, glow and foam here go by the sun, not daylight()")। नियम:

- **`daylight()`** इस सवाल का जवाब है — "इस fragment की दुनिया कितनी रोशन है" — यह `skyLightColour` पढ़ता है, इसलिए छाया में धुँधला होता है, कस्टम आकाशों के पीछे चलता है, और बिना सूर्य की दुनियों में भी चलता है। जो कुछ भी *रोशनी डालता* है — grade, block light, spill — वही चाहता है।
- **`dayBySun()`** इस सवाल का जवाब है — "आकाश में सूर्य कहाँ है" — यह हर fragment के लिए एक जैसा है, क्योंकि परावर्तन *दर्पण जो देखता है वह दृश्य* बताता है, fragment की अपनी रोशनी नहीं। आधा छाया में पड़ा तालाब दो अलग आकाश नहीं झल सकता; उसका आकाश, ग्लिंट और फ़ोम का रंग सब एक ही सूर्य के पीछे चलते हैं।
- दोनों मिलते हैं सिर्फ़ **दिखने** पर: fragment का `skyLight` यह तय करता रहता है कि प्रभाव दिखे भी या नहीं (झलते आकाश पर `mix(0.2, 1.0, skyLight)`, चमक पर `open`) — दर्पण छाया में धुँधला होता है, पर कभी *दृश्य नहीं बदलता*।

**समायोजन.** तीनों आकाश-कॉन्स्टेंट रेफ़रेंस पैक के हैं, खेल के नहीं — उन्हें अपनी आकाश रेसिपियों से मिलाएँ ([आकाश, सूर्य और चंद्र की रेसिपियाँ](sky.md)) या जानबूझकर ऑफ़सेट करें (उष्ण आकाश के नीचे ठंडा पानी "गहरा" पढ़ा जाता है)। `pow(direction.y, 0.6)` क्षितिज-पट्टी चौड़ी करता है; 0.45–0.8।

## W7. सूर्य और चंद्रमा के ग्लिंट

**यह क्या हासिल करता है.** वह चमकती लकीर जहाँ सूर्य (या, रात में, चंद्रमा) रिपलदार सतह से परावर्तित होता है: झुके नॉर्मल पर एक **तीखा lobe** और उसके इर्द-गिर्द एक **नरम lobe** — साथ में दिन/रात की बाग़दोर, रंगत और एक ऊँचाई-टोपी ताकि सूर्य चढ़ने पर ग्लिंट अपना रंग बनाए रखे।

**गणितीय सिद्धांत.** *रिपलदार* नॉर्मल पर half-vector specular: `facing = dot(rippled, normalize(toEye + toLight))`, फिर `pow(facing, 400)·8` (तीखा) + `pow(facing, 48)·0.2` (नरम)। चंद्रमा सूर्य के ठीक उलटे होता है (`-sun` — इंजन उसे वहीं रखता है), और उसका ग्लिंट एक अंश (`MOON_GLINT`) है अपने अपने रंग में। रेफ़रेंस *रंगत* के मूल्यांकन की ऊँचाई `GLINT_SUN_HEIGHT` पर टोप लगाता है ताकि नीचे का सूर्य सुनहरा हो जाए पर दोपहर में पूरी लकीर नारंगी न हो जाए; 1 से आगे की ग्लिंट-रोशनी सफ़ेद की ओर मिलाई जाती है, सुनहरे रंग में नहीं।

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

**समायोजन.** घातांक 400 ≈ हल्के झुके पानी पर कुछ डिग्री चौड़ा सूर्य; ज़्यादा लहर-झुकाव पर इसे घटाएँ (240–300), वरना लकीर चटख जाती है। `·8` तीखा गेन ही उसे *ग्लिंट* बनाता है, चमक नहीं — इसे नरम-lobe `0.2` के साथ जोड़ें। `packMoonGlint` 0.3–0.8।

**समस्याएँ और समाधान.** ग्लिंट पूरी ताक़त से गुफ़ाओं/रात में ज़िंदा रहे: आपने `reaching` (sky light × shadow) छोड़ दिया। दोपहर में पूरा तालाब जल उठे: `pow(along, 48)` lobe बहुत चौड़ा है — इसका गेन 0.1 तक गिराएँ। दोपहर में सुनहरी लकीर: आपने `sun.y` बिना टोपी लगाए `pack_sunColour` में पास किया।

## W8. झिलमिल और तय-टेक्सेल ग्लिंट

**यह क्या हासिल करता है.** पानी पर नीचे के सूर्य का झिलमिलाता रास्ता: केवल **टेक्सेलों का एक तय हिस्सा** जलता है (world-स्थिर हैश से चुना गया, इसलिए कैमरा हिलने पर वे रेंगते नहीं), सूर्य के रास्ते का बाक़ी हिस्सा पानी ही रहता है — साथ में बहते नॉइज़-शिखरों से नज़दीकी चमक।

**गणितीय सिद्धांत.** तीन विचार एक के ऊपर एक खड़े होते हैं। (1) **टेक्सेल पहचान**: किसी फ़ेस के टेक्सेल ग्रिड में प्रति ब्लॉक 8 टेक्सेल हैं (`BLOCK_TEXELS`); `floor(position·8 − normal·0.5)` फ़ेस के *ठीक भीतर* का टेक्सेल है — `−normal·0.5` दो टेक्सेलों के हैश के बीच सीमा-पिक्सेलों के उलटफेर से बचाता है — और `renderOffset·8` जोड़ने पर वह world-स्थिर हो जाता है। (2) **एक 3D हैश** (PCG3D, देखें [गणित टूलबॉक्स](math.md)) टेक्सेल निर्देशांक को यादृच्छिक मानों में बदलता है; `step(1 − share, random)` बिखरे हुए विजेताओं को चुनता है। (3) **रिपलदार नॉर्मल पर half-vector** तय करता है कि जीता हुआ टेक्सेल रोशनी की ओर है या नहीं; **टेक्सेल-केंद्र** पर मूल्यांकन पूरे टेक्सेल को एक साथ जुड़ने-बुझने देता है, और यही "ग्लिंट करते टेक्सेल" पढ़ा जाता है, झिलमिल नहीं।

टेक्सेल-केंद्र ख़ुद स्नैप की गई स्थिति को फ़ेस के समतल पर वापस प्रक्षेपित करना है: `centre − normal·dot(centre − position, normal)`।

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

**समायोजन.** `packTexelGlintShare` 0.15–0.5: 0.15 से नीचे रास्ता अँधेरा पड़ जाता है, 0.5 से ऊपर वह धब्बा बन जाता है। `packTexelGlintFocus` 300–700 उलटा लहर-झुकाव का अनुसरण करता है। दूसरे sparkle नॉइज़ का `+31.0` ऑफ़सेट दोनों परतों के हैश अलग रखता है; घुमाव (`turned`) उन्हें एक रेखा में आने से रोकता है।

**समस्याएँ और समाधान.** कैमरा हिलने पर ग्लिंट रेंगें या अदला-बदली करें: आपने `bloxdRenderOffset()·8` जोड़े बिना *render* टेक्सेल निर्देशांक हैश किए। एक टेक्सेल के भीतर प्रति-पिक्सेल ग्लिंट झिलमिलाएँ: आपने `facing` टेक्सेल-केंद्र के बजाय fragment स्थिति पर मूल्यांकित किया। दोपहर में हर जगह sparkle: `smoothstep(0.70, 0.88, …)` थ्रेशोल्ड ही काम कर रहा है — इसे ऊँचा करें।

## W9. शिखर-चमक, whitecaps और drift झाग

**यह क्या हासिल करता है.** "यहाँ पानी ख़ुद सफ़ेद है" की तीन परतें: लहरों के शिखरों से *होकर* आती धूप (एक teal चमक), ऊँचे rough शिखरों पर whitecaps, और पीली-सफ़ेद drift-झाग के धब्बे — सब W3 की परतों से चालित, इसलिए वे ठीक वहीं बैठते हैं जहाँ लहरें हैं।

**गणितीय सिद्धांत.** हर एक परत-मानों के भारित मिश्रण पर एक `smoothstep` है। शिखर-चमक केवल swell की ऊँचाई पर कुंजीबद्ध है। Whitecaps में swell + chop + rough (`0.62 / 0.48 / 0.22`) मिलते हैं — टोपी-ऊँचाई को *कई परतों की ऊर्जा* चाहिए, इसीलिए टोपियाँ धब्बों में आती हैं — साथ में एक ज़्यादा चमकता अल्पजीवी छपाक-पद। Drift झाग में drift + chop + |swell| मिलते हैं और उसे हवा की ताक़त से मापा जाता है; सब sky light से गेटेड हैं ताकि भीतर या रात में कोई अनमॉडुलेटेड न बचे (वे दिन की चमक `mix(0.4, 1.05, day)` से मिलाते हैं)।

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

**समायोजन.** `packWhitecapStrength` 0.08 जानबूझकर हल्का रखा गया है — 0.2 तूफ़ान जैसा पढ़ा जाता है; इसे बढ़े हुए `packWindStrength` के साथ जोड़ें। शिखर-चमक का `vec3f(0.04, 0.30, 0.32)` teal इसलिए है *क्योंकि* वह पानी के शरीर से होकर आती रोशनी की नक़ल है; सफ़ेद रंगत झाग पढ़ी जाती है।

**समस्याएँ और समाधान.** पूरी झील एकसार झागदार: टोपी-थ्रेशोल्ड आपके परत-मिश्रण की रेंज से नीचे गिर गया है — `smoothstep(0.72, 0.96, …)` को उस चीज़ पर केंद्रित करें जहाँ `swell·0.62 + chop·0.48 + rough·0.22` वास्तव में पहुँचता है (एक बार रंग में प्रिंट करके देख लें)। भीतर झाग: `skyLight` गेट ग़ायब है।

## W10. गहराई: अवशोषण, अपारदर्शिता और strict फ़्लोर

**यह क्या हासिल करता है.** पानी जो अपने असली फ़्लोर पर गहरा होकर अपारदर्शी हो जाता है: उथले मढ़े हरे-cyan रहते हैं, गहरे केंद्र नीले हो जाते हैं — केवल-लिक्विड गहराई-रीड का उपयोग करते हुए। जहाँ `BLOXD_SCENE_DEPTH` नहीं है (terrain-शैली के वेरिएंट में कभी नहीं होता), एक कॉन्स्टेंट मानी गई गहराई वही कोड-रास्ता बनाए रखती है।

**गणितीय सिद्धांत.** Beer–Lambert अवशोषण `1 − exp(−thickness·k)`: "गहरे" रंगत का हिस्सा इसके साथ बढ़ता है कि आँख कितना पानी देख रही है। मोटाई `bloxdOpaqueBehind()` से आती है: ऊपरी फ़ेस के लिए वह फ़्लोर तक गिरावट है (`position.y − behind.position.y`); साइड फ़ेस के लिए आँख-किरण के साथ बची दूरी (`behind.distance − distance(eye, position)`); मिस (`behind.hit == false`, पीछे आकाश) एक बड़े कॉन्स्टेंट पर पड़ता है। खेल की अपनी कोने-शेडिंग (पानी पर उसका vertex AO) डिफ़ॉल्ट पानी-रंग को भाग देकर बच जाती है: `surface.colour / DEFAULT_WATER` एक शुद्ध शेडिंग-पद छोड़ता है जिसे आप अपनी रंगतों से गुणा कर सकें। अपारदर्शिता गहराई के साथ बढ़ती है (दो alpha के बीच) और — जानबूझकर fresnel से *नहीं* — छुई-कोणों की ओर समान रूप से, और strict खेलों में पानी कभी इंजन के अपने alpha से ज़्यादा पारदर्शी नहीं होता।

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

**पूरा ओपैसिटी स्टैक, रेफ़रेंस के क्रम में।** ऊपर की सूची गहराई-कोर दिखाती है; भेजा गया `bloxdLiquidSurface` पाँच पद जोड़ता है — हर फ़ीचर का एक, एक ही जगह: गहराई का धड़ (`SHALLOW_ALPHA`→`DEEP_ALPHA`, मोटाई के अनुसार) → समान ग्रेज़िंग मिक्स → `SPARKLES` के साथ फ़िक्स टेक्सेल ओपैसिटी **जोड़ते** हैं (`+ glint.x · TEXEL_GLINT · TEXEL_GLINT_ALPHA` — ग्लिंट करते टेक्सेल सतह *पर* बैठी रोशनी जैसे पढ़े जाते हैं, नीचे चिपकी कोई डेकल नहीं, W8) → `BLOXD_SCENE_DEPTH` के साथ किनारे का झाग उसे **अधिकतम** करता है (`max(alpha, foam · FOAM_OPACITY)` — झाग कभी पारदर्शी नहीं, W11) → और तभी सख़्त-फ़्लोर और क्लैंप। पहले जोड़ो, फिर max करो, कभी नेस्टेड मिक्स नहीं: हर फ़ीचर ठीक एक पद देता है और बाक़ी को छुए बिना बंद किया जा सकता है।

**प्रतिबंध.** `bloxdOpaqueBehind()` केवल surface/light हुकों से बुलाया जा सकता है, और केवल वहाँ जहाँ `BLOXD_SCENE_DEPTH` परिभाषित है — हमेशा liquid वेरिएंट, कभी terrain नहीं। कोई दूसरा depth buffer नहीं है: उससे terrain-पर-terrain सॉफ़्ट छाया नहीं, depth of field नहीं।

**समायोजन.** `packDeepening` 0.15–0.35 (0.2 ≈ 5 ब्लॉक पर 63% गहरा)। दोनों alpha खेल के अपने alpha के दोनों ओर खड़े होने चाहिए वरना strict फ़्लोर उनमें से एक को झूठ बना देता है; खेल में `s.alpha` जाँचें। `packGrazingAlpha` इसलिए है क्योंकि fresnel-चालित अपारदर्शिता दूर के पानी को आईना बना देती है — समान छुई-पद ज़्यादा पानी जैसा पढ़ा जाता है।

**समस्याएँ और समाधान.** फ़्लोर के ऊपर पानी काला: आपने `through` (एक दूरी) इस्तेमाल किया जहाँ ऊपरी फ़ेस को खड़ी गिरावट चाहिए थी — `select` बनाए रखें। झाग-रहित किनारे ठीक दिखते हैं पर झालरों के *नीचे* वाले किनारे गहरे चमक उठते हैं: वहाँ `behind.position` झालर का निचला फ़ेस है; W11 का गहराई-फ़ेड उसे संभाल लेता है।

## W11. किनारे का झाग

**यह क्या हासिल करता है.** बुलबुलों की एक पट्टी जो पानी के किनारे से चिपकी रहती है — *किनारे की आकृति* का अनुसरण करती, भीतर-बाहर लपलपाती, हर टेक्सेल अपने दाने और बुलबुल-चक्र के साथ — `bloxdOpaqueBehind()` के अलावा किनारे की कोई जानकारी लिए बिना।

**गणितीय सिद्धांत.** पानी के एक टेक्सेल से गुज़रती आँख-किरण उसके पीछे की अपारदर्शी सतह से टकराती है: किसी ब्लॉक की **साइड** (पूर्ण x या z पर), किसी bank का **ऊपरी फ़ेस** (पूर्ण y, पानी से ठीक नीचे), या फ़्लोर। यह बाँटना कि कौन-सा है (पूर्णांक-ऑफ़सेट `abs(behind − round(behind)) < 0.05`, और पीछे-फ़ेस का नॉर्मल टाई तोड़ता है) बताता है कि किनारे का समतल कहाँ है; उस समतल से टेक्सेल की दूरी, **दृश्य-किरण के साथ संक्षिप्त हुई** (`gap = reach · max(along/across, 1)`), वह किनारे की दूरी है जो आँख वास्तव में देखती है। उस gap पर एक `smoothstep` पट्टी ही झाग है; वह वहाँ मंद पड़ जाती है जहाँ किरण को bank के *नीचे* पहुँचना पड़े (`deepest` पद), किनारे के साथ आगे बढ़ते phase वाली sine से लपलपाती है, और हर टेक्सेल अपनी पहुँच को एक तय हैश (`grain`) और एक धीमी बुलबुल-sine से हिलाता है। लहर की ऊँचाई किनारे को धकेलती है ताकि झाग swell के साथ साँस ले।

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

**डेरिवेटिव-नॉर्मल की चेतावनी.** `cross(dpdx(p), dpdy(p))` पीछे-फ़ेस का नॉर्मल पुनर्निर्मित करता है — पर इंजन का analyzer **`dpdy` पलटता है** (screen y नीचे की ओर इशारा करता है), इसलिए cross गुणनफल फ़ेस से बाहर के बजाय भीतर की ओर इशारा कर सकता है। रेफ़रेंस पैक केवल उसका *निरपेक्ष* मान इस्तेमाल करता है (वर्गीकरण में टाई तोड़ना)। अगर आपको साइन्ड facing चाहिए, तो ज्ञात-ऊपर ज्यामिति पर `select(n, -n, dot(n, vec3f(0.0, 1.0, 0.0)) < 0.0)` से पलटें — या मत करें: `abs()` ने रेफ़रेंस का काम भली-भाँति किया है। साथ ही इसे **किसी भी जल्दी `return` से पहले** गणना करें, emissive वाले सहित: डेरिवेटिव पड़ोसी पिक्सेलों के मान पढ़ते हैं, और जो helper invocation `behind` गणना से पहले जल्दी return कर जाता है वह क्वाड की साझा डेरिवेटिव कचरा छोड़ देता है।

**`hourCycle` क्यों?** `bloxdSeconds()` 3600 पर wrap होता है। कच्चे सेकंडों पर कुंजीबद्ध लप-सिन घंटे में एक बार उछल जाती है; `fract(hour · floor(cyclesPerHour))` पर कुंजीबद्ध करने से घंटे में *ठीक-ठीक* पूर्ण संख्या में चक्र चलते हैं, इसलिए wrap अदृश्य रहता है। (पैटर्न और विकल्प: [गणित टूलबॉक्स](math.md)।)

**समायोजन.** `packFoamWidth` 0.4–1.5 ब्लॉक; `packFoamSolid` 0.3–0.6 किनारे को आकार देता है (ठोस गिरा, तेज़ फ़ेड)। `packFoamGrain` 0.3 का मतलब है कि टेक्सेल की पहुँच ±0.15 ब्लॉक बदलती है — पथरीले किनारों के लिए बढ़ाएँ। `packShoreDepth` छोटा (0.5) खड़े bank से झाग हटा लेता है।

**समस्याएँ और समाधान.** झाग किनारे के बजाय *कैमरे* का अनुसरण करे: आपने `centre` के लिए render स्थितियाँ पर हैश के लिए world टेक्सेल इस्तेमाल किए — फ़्रेम मिलाने पर किनारा डगमगाता है; एकरूप रहें (ज्यामिति के लिए render स्थितियाँ, हैश के लिए world टेक्सेल — यही चलने वाला मिश्रण है)। नावों/खिलाड़ियों के नीचे झाग: वे मॉडल हैं — `behind` उनके पीछे का terrain है, इसलिए झाग झाँकता है; स्वीकार्य। द्वीपों के इर्द-गिर्द एकसार चौड़ाई का झाग: मतलब यही है — *पट्टी* एकसार है, उसका दाना नहीं; `packFoamGrain`/`packFoamBubble` बढ़ाएँ।

## W12. Surface → light हैंडऑफ़

**यह क्या हासिल करता है.** Surface हुक का पूरा विश्लेषण — परतें, रिपलदार नॉर्मल, मोटाई, झाग, ग्लिंट — लाइट हुक तक पहुँचाया गया, जो उसके बाद **उसी fragment में** चलता है, कुछ भी दोबारा गणना किए बिना।

**गणितीय सिद्धांत.** दोनों हुक एक ही fragment shader में लगाए जाते हैं: surface हुक shader के बीच में (fog-मिश्रण से पहले), लाइट हुक अंत में ([हुक कैसे लागू होते हैं](../internals/hook-invocation.md))। इसलिए surface हुक द्वारा लिखा गया module-scope `var<private>` (WGSL में शून्य-प्रारंभ) उसी fragment के लिए लाइट हुक पढ़ सकता है। struct के भीतर सशर्त फ़ील्ड (`#ifdef`) strict और feature-off वेरिएंटों को संकलित होते रहने देते हैं।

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

**हैंडऑफ़ के नियम.**
- लाइट हुक surface हुक के बाद *उसी fragment के लिए* चलता है — fragments या draws के आर-पार कभी नहीं।
- `var<private>` शून्य से शुरू होता है: जिस पैक के वेरिएंट में surface हुक नहीं है (या जो लिखने से पहले जल्दी return करता है) वह भी स्वस्थ शून्य पढ़ता है।
- struct को किसी भी जल्दी return से **पहले** लिखें, वरना बाद के fragments की helper invocation डेरिवेटिव ज़हरीले कर सकती हैं (W11 की चेतावनी) और आपका अपना लाइट हुक बासी शून्य पढ़ता है।
- सशर्त फ़ील्ड: अतिरिक्त फ़ील्ड को `#ifdef` में ठीक वैसे ही लपेटें जैसे इंजन के अपने struct करते हैं ([प्रीप्रोसेसर](../api/preprocessor.md))।

**समस्याएँ और समाधान.** पिछले फ़्रेम के मान टिमटिमाएँ: आपने ग्लोबल उस शाखा में लिखा जो हर fragment पर नहीं चलती — हर कॉल पर पूरा डिफ़ॉल्ट लिखें। भीतर से पानी सफ़ेद: `dot(normal, toEye) > 0` वाली बाहर-जाँच आपकी नॉर्मल-परिपाटी के हिसाब से उलटी है।

## समायोजन तालिका (रेफ़रेंस मान, मानक नहीं)

रेफ़रेंस पैक के पानी-कॉन्स्टेंट — हर मान उस पैक का *चुनाव* है, अपनी कार्यशील रेंज के साथ सूचीबद्ध, ताकि आप उन्हें आँख मूँदकर विरासत में लेने के बजाय अपने आकाश और हवा के लिए दोबारा समायोजित कर सकें:

| कॉन्स्टेंट | रेफ़रेंस | रेंज | नियंत्रण |
|---|---|---|---|
| `WAVE_SPEED` / `FLOW_SPEED` | 0.65 / 1.5 | 0.3–1.2 / 0.5–3 | animation दर / हवा की दिशा में बहाव (ब्लॉक/s) |
| `WAVE_TILT` / `DRIFT_TILT` / `CHOP_TILT` | 0.06 / 0.09 / 0.018 | 0.03–0.15 | प्रति-परत नॉर्मल झुकाव |
| `WIND_ANGLE` / `WIND_STRENGTH` | 45° / 0.66 | 0–360° / 0–1 | हवा की दिशा / छल्ला + झाग स्केलिंग |
| `RING_STRENGTH` | 0.35 | 0–1 | छल्ले का आयाम |
| `REFLECTIVITY` | 0.6 | 0.3–0.9 | मिलाए गए आईना-आकाश का हिस्सा |
| `SUN_GLINT` | 0.5 | 0.2–1.0 | ग्लिंट lobe |
| `TEXEL_GLINT_SHARE` / `TEXEL_GLINT_FOCUS` / `TEXEL_GLINT_ALPHA` | 0.3 / 450 / 0.6 | 0.15–0.5 / 300–700 / 0.3–0.8 | बिखरे ग्लिंट-टेक्सेल / उनकी चौड़ाई / उनके जोड़ी हुई ओपैसिटी |
| `SHALLOW_TINT` / `DEEP_TINT` / `DEEPENING` | W10 देखें | — | अवशोषण रंग और दर |
| `SHALLOW_ALPHA` / `DEEP_ALPHA` / `GRAZING_ALPHA` | 0.45 / 0.82 / 0.5 | — | अपारदर्शिता, गहराई और छुई-कोण |
| `WHITECAP_STRENGTH` / `CREST_GLOW_STRENGTH` / `DRIFT_FOAM_STRENGTH` | 0.08 / 0.5 / 0.32 | 0–0.3 / 0–1 / 0–0.6 | W9 की परतें |
| `FOAM_WIDTH` / `FOAM_SOLID` / `FOAM_GRAIN` / `FOAM_BUBBLE` / `FOAM_LAP` | W11 देखें | — | किनारे की पट्टी |

## प्रदर्शन टिप्पणियाँ

- पूरे सिस्टम की कीमत में **कोई टेक्सचर रीड नहीं**: प्रति नॉइज़-ढाल 4 हैश × ~6 ढाल + प्रति fragment 6 sine। रेफ़रेंस की माप-रहित सलाह पर: पहले swell और एक ग्लिंट भेजें; परतें जोड़ें और दोबारा नापें ([प्रदर्शन](../guides/performance.md))।
- दूरी से गेट करें: रेफ़रेंस का sparkle पद 24→70 ब्लॉक पर फ़ेड होता है (`near`); छल्लों और टेक्सेल-ग्लिंट के साथ भी वैसा ही करें।
- लाइट हुक का `fogAlpha` early-out जब fog पहले ही जीत चुका हो तो सारी शेडिंग छोड़ देता है — लगभग मुफ़्त क्षितिज-पानी।
- `#ifdef` फ़ीचर स्विच (`SPARKLES`, `RINGS`, …) *आपके* लिए authoring स्विच हैं: वे बदलते हैं कि आप कौन-सा पैक भेजते हैं, किसी एक पैक की रनटाइम कीमत नहीं (हर स्विच-स्थिति एक अलग संकलित पैक है)।

## संबंधित

- [पानी को प्राकृतिक दिखाना](../guides/water.md) — वे fresnel/ग्लिंट बुनियादी बातें जिन पर यह पृष्ठ खड़ा है
- [तरल रेसिपियाँ](liquids.md) — पूरे तालाब के सरल प्रभाव
- [गणित टूलबॉक्स](math.md) — यहाँ प्रयुक्त हैश, नॉइज़ और चक्र
- [पैक आर्किटेक्चर](../guides/architecture.md) — संदर्भ में surface→light हैंडऑफ़
- [आकाश, सूर्य और चंद्र की रेसिपियाँ](sky.md) — वह आकाश जिसकी नक़ल आपका निजी आईना करता है
