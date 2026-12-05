# गणित टूलबॉक्स

> लक्ष्य API: 5 · स्थिति: Verified (वर्तमान API पर पोर्ट किया गया — डिवाइस पर पुनः जाँच की सिफ़ारिश)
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

## स्थिर रैंडम और नॉइज़

इंजन अपना नॉइज़ टेक्सचर पढ़ने वाले आठ नॉइज़ फ़ंक्शन ([फ़ंक्शन](../api/functions.md)) साथ देता है। फिर भी दो स्थितियाँ **पैक-पक्षीय** हैश और नॉइज़ माँगती हैं: आपको ऐसा पैमाना चाहिए जिसे टेक्सचर का 256-पीरियड साफ़-सुथरा कवर नहीं कर पाता, या — जो आम वजह है — आपको *वही* रैंडम मान कई प्रभावों को खिलाने हैं (जो टेक्सेल ग्लिंट करता है, वही टेक्सेल झाग भी करता है)। ये रेफ़रेंस पैक के बिल्डिंग ब्लॉक हैं — सब सत्यापित, पैक-पक्षीय गणित:

### Hash without Sine (2D, एक मान)

Dave Hoskins का हैश ([shadertoy.com/view/4djSRW](https://www.shadertoy.com/view/4djSRW))। इसमें कोई त्रिकोणमिति नहीं, इसलिए बड़े निर्देशांकों पर भी अपने गुण बनाए रखता है — पुराना क्लासिक `fract(sin(dot(...)))` हैश वहाँ उन्हें खो देता है।

```wgsl
// One random value in 0-1 per 2D point.
fn pack_hash2(cell: vec2f) -> f32 {
    var p3 = fract(cell.xyx * 0.1031);
    p3 = p3 + dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}
```

### PCG3D (3D, तीन मान)

Jarzynski और Olano से, *Hash Functions for GPU Rendering* (JCGT 2020)। प्रति पूर्ण-संख्या **कोशिका** तीन रैंडम मान — "यह टेक्सेल अपना व्यवहार ख़ुद चुनता है" वाले काम का सबसे भरोसेमंद औज़ार: ग्लिंट का हिस्सा, चक्र का फ़ेज़, झाग का दाना। इसे *पूर्णांक* कोशिकाएँ (`vec3i`) खिलाएँ; bitcast ही इसकी असली बात है।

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

आख़िरी पंक्ति हैश को संख्या में बदलने वाली bit-idiom है: `v >> vec3u(8)` हर चैनल के ऊपरी 24 bits रखता है (फैलाव काफ़ी है, avalanche पहले ही हो चुका है), और `/ 16777216.0` — यानी ÷2²⁴ — उन्हें 0–1 पर ले आता है।

### एक हैश, कई स्ट्रीम: साल्टेड कोशिकाएँ

`hashCell` के एक कॉल के तीन यादृच्छिक मान *आपस में* स्वतंत्र हैं, पर **एक ही कोशिका** को हैश करने वाले दो प्रभाव *वही* तीन मान पा लेंगे — जो टेक्सेल ग्लिंट करता है वह हमेशा उसी क्षण फ़ोम भी करेगा। समाधान रेफ़रेंस पैक की salt idiom है: हर प्रभाव को उसका अपना स्थिर ऑफ़सेट दें और साल्टेड कोशिका को हैश करें। **एक हैश फ़ंक्शन, जितने स्वतंत्र यादृच्छिक स्ट्रीम चाहिए:**

```wgsl
let glint = pack_hashCell(texel + vec3i(5, 0, 37));      // पानी के टेक्सेल-ग्लिंट
let foam  = pack_hashCell(texel + vec3i(0, 77, 0));      // किनारे के फ़ोम का दाना
let white = pack_hashCell(texel + vec3i(0, 1048576, 0)).x; // बर्फ़ के लिए चौथा मान
```

कोई भी **भिन्न पूर्णांक ऑफ़सेट** एक decorrelated स्ट्रीम देता है: PCG3D एक permutation hash है, इसलिए अलग-अलग पूर्णांक inputs स्वतंत्र रूप से avalanche करते हैं — रेफ़रेंस पैक छोटे ऑफ़सेट (5, 0, 37) और (0, 77, 0) को उतनी ही खुली छूट से इस्तेमाल करता है जितनी किसी दूर वाले के साथ। (0, 1048576, 0) जैसा दूर का ऑफ़सेट ("बहुत ऊपर वाला एक टेक्सेल") दोहरी-सुरक्षा है: वह किसी असली पड़ोसी कोशिका से कभी नहीं टकराएगा जिसे कोई दूसरा प्रभाव हैश कर रहा हो, और सोर्स में वह जान-बूझकर किया हुआ लगता है। जो आपको *नहीं* करना है वह है एक ही salt को दो प्रभावों में दोबारा इस्तेमाल करना — ठीक वही टकराव, जिसे रोकने यह idiom मौजूद है।

### वैल्यू नॉइज़ और उसका एनालिटिक ग्रेडिएंट

वैल्यू नॉइज़ एक कोशिका के चार कोनों के हैशों के बीच व्यापकरण करता है। **quintic** easing से व्यापकरण दो बार अवकलनीय हो जाता है और व्युत्पन्न सटीक, इसलिए नॉइज़ की ढाल उन्हीं चार हैशों से निकल आती है — न सीमित-अंतर, न कोई अतिरिक्त टेक्सचर रीड। `(value, d/dx, d/dy)` त्रिक ही हैं जो पानी को झुकाते ([पानी रेसिपियाँ](water.md)) और लहर-डोमेन warp करते हैं।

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

इंजन का `bloxdValueNoise2dSlope` नॉइज़ टेक्सचर से वही `(value, slope)` आकृति देता है — जब उसका 256-पीरियड और क्वांटाइज़ेशन आपके काम का हो तो उसी को चुनें; अपना ख़ुद का बनाएँ (जैसे ऊपर) जब कई प्रभावों को एक ही हैश साझा करना हो, या जब आपको कोई भी इच्छित पैमाना चाहिए। **डोमेन warping** — आँकने से पहले सैंपल बिंदु को किसी दूसरे नॉइज़ की ढाल से विस्थापित करना — सीधी पट्टियों को भटकती हुई पट्टियों में बदल देता है; पूरे उदाहरण [पानी रेसिपियों W2](water.md) में।

## select(): वह ternary जो WGSL में नहीं है

WGSL में **कोई `?:` operator नहीं है**। "यह मान शर्त पर निर्भर है" का हर मामला `select()` है, और उसका argument-क्रम क्लासिक bug है — **false वाला मान पहले आता है**:

```wgsl
select(falseValue, trueValue, condition)   // = condition ? trueValue : falseValue
```

```wgsl
// सूर्य की दिशा, या रात में चंद्रमा की (ठीक उलटी) — कोई branch नहीं।
let halfway = toEye + select(sun, -sun, moon);
```

Scalar रूप एक ternary का विकल्प है। **Vector रूप per-component select है**, और यहीं यह अपनी क़ीमत चुकाता है:

```wgsl
// हर अक्ष अपने निशान से चलता है — चार branch-संयोजन एक पंक्ति में।
let forward = delta > vec2f(0.0);                    // vec2<bool>
let texelStep = select(vec2f(-1.0), vec2f(1.0), forward);
// texelStep.x = delta.x > 0 ? 1 : -1, texelStep.y से स्वतंत्र
```

यही टेक्सल-दर-टेक्सल march ([बादल रेसिपियाँ C7](clouds.md)) का क़दम है: अगली किनारे को x में पार करें या z में, हर अक्ष ख़ुद तय करता है। GLSL में आप दो ternary या if-चेन लिखते; `select` पूरे vector को एक ही expression में निपटा देता है। रेफ़रेंस पैक के और रूप:

```wgsl
select(through, depth, top)        // ऊपर का फ़ेस ? तल तक गिरावट : आँख की किरण के साथ
select(0.0, fade, share < 1.0)     // बादल-कवर: 0, जब तक सच में बादल न हो
select(byDay, byNight, moonward)   // सूर्य का ग्लिंट-रंग, या चंद्रमा का
select(1.0, unshadowed, smoothstep(0.0, 0.25, facing))  // ईमानदारी-शर्त का blend
```

**Branchless होना क्यों मायने रखता है**, वह speed नहीं है (छोटे branches वैसे भी समतल हो जाते हैं): `select` *एक मान की तरह पढ़ा जाता है*। नेस्टेड `select`s से बना रंग — हर मात्रा के लिए एक expression — कोई `var` नहीं जो if-चेन में बदलता चला जाए, कोई fall-through नहीं, कुछ भी ग़लत क्रम में नहीं — इसीलिए रेफ़रेंस पैक पूरी shading pipeline पढ़ने-योग्य रख पाता है। शर्तें सामान्य रूप से जुड़ती हैं (`select(a, b, c1 && c2)`)।

**बारीक शर्तें।** शर्त `bool` होनी चाहिए (या operands की लंबाई से मेल खाती `vecN<bool>` — कोई implicit सांख्यिक सत्य नहीं); दोनों मान एक ही type के हों; और multi-way रूप नहीं है — N मानों में से चुनाव दो-रास्ते वाले `select`s की चेन है, या `i32` से index होता array।

## गणित जहाँ round करता है: f32(), i32() और expression का आकार

Floating-point WGSL के दो तथ्य तय करते हैं कि कोई गणना कहाँ round होगी, और रेफ़रेंस पैक दोनों पर जान-बूझकर टिप्पणी छोड़ता है ("only set how the maths rounds" — दो बार)।

**1. Const expressions एक बार, अंत में round होते हैं।** `const` initializer में literals के बीच का अंकगणित WGSL के AbstractFloat — आदर्श वास्तविक संख्याओं — में evaluate होता है, और परिणाम वहीं एक बार f32 में round होता है जहाँ मान रूप लेता है। **Runtime मानों** पर वही अंकगणित **हर operation पर** round होता है। इसलिए `const X = 0.1 * 0.7;` (आदर्श वास्तविक संख्याओं का सटीक गुणन, एक round) और `a` में `f32(0.1)` के bits रखते हुए `let x = a * 0.7;` (दोनों operands पहले से rounded, गुणन फिर से round करेगा) आख़िरी bit पर अलग हो सकते हैं। स्पष्ट `f32(...)` सीमा को पिन करता है — मान *cast पर* 32-bit float बन जाता है, और उसके चारों ओर का सब कुछ बिना अस्पष्टता का f32 अंकगणित है। रेफ़रेंस अपनी सेटिंग्स को वहाँ cast में लपेटता है जहाँ वे expressions में उतरती हैं, और अभिप्राय दो बार टिप्पणी करता है — "सिर्फ़ यह तय करता है कि गणित कैसे round होगा":

```wgsl
let height = f32(RING_STRENGTH) * 0.04 * (0.6 + 0.4 * f32(WIND_STRENGTH));
let gain = 1.0 + blue * (f32(COOL_GAIN) - 1.0);
```

**2. f32 अंकगणित associative नहीं है।** बीजगणितीय रूप से बराबर दो expressions अलग-अलग round होते हैं: रेफ़रेंस किसी ring का बाहरी vector `away = world - source` से निकालता है जहाँ `source = world + lean * 9.0` — बराबरी वाले `-lean * 9.0` से *नहीं* — और नोट करता है कि यह चुनाव सिर्फ़ rounding के बारे में है। लंबे रास्ते में हर घटाव उन मानों के बीच होता है जो पहले से उसी तरह rounded हैं जैसे फ़ंक्शन का बाक़ी हिस्सा round करता है।

**अनुभवजन्य नियम।**

- जहाँ कोई मान किसी **निर्णय** में जाता है — `step`/`smoothstep` की देहली, hash का input, सटीक तुलना — वहाँ rounding पिन करें (`f32(K)` जल्दी)। वहाँ ULP का फ़र्क़ एक टेक्सल पलट सकता है; रंग के गणित में वह कभी नहीं दिखता।
- `i32(x)` **शून्य की ओर काटता है** — "कितने पूरे टेक्सल" (`i32(ahead)`) के लिए सही, ऋणात्मक को नीचे round करना हो तो ग़लत (पहले `floor`)।
- पूर्णांक operands का type मेल खाना चाहिए: रेफ़रेंस `bloxdRenderOffset() * i32(BLOCK_TEXELS)` लिखता है — `vec3i × i32`, न कि `vec3i × f32`।

## प्रति-घंटा टाइमर पर wrap-सुरक्षित चक्र

`bloxdSeconds()` हर 3600 सेकंड पर wrap होता है। सीधे इसी से एनिमेट करें तो आपका प्रभाव घंटे में एक बार उछल जाता है। समाधान: प्रति घंटा **ठीक पूर्ण संख्या में चक्र** चलाएँ, ताकि wrap चक्रों के बीच पड़ जाए:

```wgsl
// 0-1 through a cycle that repeats floor(cyclesPerHour) times an hour.
fn pack_hourCycle(cyclesPerHour: f32, offset: f32) -> f32 {
    let hour = (bloxdSeconds() % 3600.0) / 3600.0;
    return fract(hour * floor(cyclesPerHour) + offset);
}
// 7-second lapping: pack_hourCycle(3600.0 / 7.0, 0.0)
// Per-texel 5-10 s glint cycle: pack_hourCycle(360.0 + random.x * 360.0, random.y)
```

`floor` मायने रखता है: ग़ैर-पूर्णांक चक्र-गिनती घंटे की सीमा पर एक अधूरा चक्र छोड़ देती है — छोटा उछाल, पर उछाल तो है ही। ऑफ़सेट (मान लीजिए कोई प्रति-टेक्सेल रैंडम) फ़ेज़ बिखेर देता है ताकि कुछ भी एक साथ न झपके। (wrap का ख़ुद का विवरण [एनिमेशन रेसिपियाँ](animation.md) में है; जो चक्र *ज़रूरी तौर पर* ग़ैर-पूर्णांक हैं वे `bloxdSeconds()` पढ़कर सीम को स्वीकार कर लें, या जब उनका मतलब "दिन का समय" हो तो `bloxdSunDirection()` से चलें।)

## ल्यूमिनैंस: दो मानक, एक निर्णय

```wgsl
// BT.601 — the older video standard (what most shader examples use)
fn pack_luma601(c: vec3f) -> f32 { return dot(c, vec3f(0.299, 0.587, 0.114)); }
// BT.709 — relative luminance, the perceptually-current one (the reference pack's)
fn pack_luma709(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }
```

संतृप्ति और एक्सपोज़र के काम में 709 को प्राथमिकता दें (रंग-विज्ञान में "luminance" का यही अर्थ है); जिसे बस "मोटे तौर पर कितना रोशन" चाहिए उसके लिए 601 ठीक है। फ़र्क़ छोटा है पर व्यवस्थित — प्रति पैक एक ही चुनें ताकि आपके ग्रेड आपस में असहमत न हों।

## पीक चैनल

```wgsl
fn pack_peak(c: vec3f) -> f32 { return max(c.r, max(c.g, c.b)); }
```

सबसे रोशन चैनल। जहाँ भी सवाल हो *"क्या यह बिना क्लिप हुए और रोशन हो सकता है?"* — वहाँ इसी का (लूमा का नहीं) इस्तेमाल करें: अपारदर्शिता के फ़्लोर, सफ़ेदी (`mix(colour, vec3f(pack_peak(colour)), amount)` अपने ही पीक *की ओर* डिसैचुरेट करता है, जो सफ़ेद के बजाय फीका पढ़ा जाता है), और नीचे दी गई सॉफ्ट क्लिपिंग।

## सॉफ्ट क्लिप: रंगत बचाते हुए 1 के पार आसानी से जाना

सख़्त `clamp` अति-रोशन ग्लिंट को चपटे रंगीन धब्बों में बदल देता है। सॉफ्ट क्लिप जैसे ही पीक घुटने (knee) को पार करता है, **पूरे रंग** को नीचे स्केल करता है, एक अतिपरवलय के साथ उसे 1 की ओर सरकाते हुए — इसलिए चैनल अपने अनुपात रखते हैं और रंगत बच जाती है:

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

`knee` 0.85–0.95: जहाँ सरकाव शुरू होता है। 1 से बहुत आगे के मान (8 का ग्लिंट) ~1 तक उतर आते हैं, बिना कभी शुद्ध सफ़ेद आयत में चपटे। यही किसी ग्रेड का "tone map" वाला आधा है; संतृप्ति/मिडटोन वाला आधा [प्रकाश रेसिपियाँ](lighting.md) में है।

## संबंधित

- [फ़ंक्शन](../api/functions.md) — इंजन के आठ नॉइज़ फ़ंक्शन
- [पानी रेसिपियाँ](water.md) — काम पर लगी नॉइज़-ढालें, warping और हैश
- [बर्फ़ रेसिपियाँ](ice.md) — प्रति-टेक्सेल हैशिंग और ड्यूटी चक्र
- [एनिमेशन रेसिपियाँ](animation.md) — 3600 सेकंड का wrap और समय के अन्य तथ्य
