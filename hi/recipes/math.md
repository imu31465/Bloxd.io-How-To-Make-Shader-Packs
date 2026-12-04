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

उसी कोशिका से **चौथा** स्वतंत्र मान चाहिए? एक दूर की कोशिका का हैश लें: `pack_hashCell(cell + vec3i(0, 1048576, 0)).x`। ऑफ़सेट कुछ भी रख सकते हैं, पर बड़ा होना चाहिए — छोटे ऑफ़सेट आधार-हैश से सहसंबंध बना लेते हैं।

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
