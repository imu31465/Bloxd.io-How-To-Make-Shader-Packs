# आकाश, सूर्य और चंद्र की रेसिपियाँ

> लक्ष्य API: 5 · स्थिति: Analyzed (v5 हेडर के विरुद्ध लिखा गया; हर कोड ब्लॉक सभी 8 वेरिएंट में एक WGSL वैलिडेटर पास करता है और एक ऑफ़लाइन WebGPU हार्नेस में रेंडर किया गया — अभी तक डिवाइस पर सत्यापित नहीं)

Sky hook अर्थ स्काई का रंग चढ़ाता है — और आकाश आपको बस यही एक कैनवास देता है। इंजन के अपने सूर्य, चंद्रमा और तारे **हुक नहीं होते**: वे textured billboard हैं जिन्हें इंजन आपके स्काई रंग के *बाद*, फ़ॉग के ऊपर बनाता है। एक पैक जो *कर* सकता है उसके दो पहलू हैं, और ये दोनों लीवर मिलकर पूरे आकाश का ढाल बदलने के लिए काफ़ी हैं:

1. **आकाश पर रंग करना** — `bloxdSkyLight` हर पिक्सेल के लिए एक रंग आउटपुट करता है; इनपुट के रूप में `sky.direction`, गेम की स्काई सेटिंग्स और सूर्य/चंद्रमा/तारों की ओपैसिटी मिलती हैं ([Sky hook](../api/hooks.md))।
2. **क्लाउड cover सेट करना** — `bloxdSetCloudCover(cover)` प्रति पिक्सेल (केवल Sky hook)। इंजन तारों, सूर्य और चंद्रमा को *"बचे हुए साफ़ हिस्से से"* बनाता है, इसलिए cover 1 उन्हें वहाँ छिपा देता है: आपके बादलों के पीछे, रंगी हुई skyline के पीछे, या उस सूर्य-विकल्प के पीछे जिसे आप अभी बनाने जा रहे हैं।

इंजन क्या बनाता है और किस क्रम में, इसके लिए पहले [सूर्य और चंद्र](../internals/sun-and-moon.md) पढ़ें। बादलों की रेसिपियाँ अपने अलग पृष्ठ पर हैं: [बादल](clouds.md)।

## इंजन के सूर्य को छिपाना (मुख्य तरकीब)

```wgsl
// सूर्य दिशा के लंबवत एक स्थिर "right" वेक्टर.
fn pack_sunRight(sunDir: vec3f) -> vec3f {
    let up = select(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), abs(sunDir.y) < 0.99);
    return normalize(cross(up, sunDir));
}

// इंजन के सूर्य की कोणीय अर्ध-चौड़ाई: 1x1 billboard प्लेन, अपनी दूरी के 12%
// चौड़ा. atan(0.12 / 2) = 0.0599.
const packSunHalfWidth = 0.0599;

// इंजन के सूर्य को छिपाने वाला cover: billboard packSunHalfWidth अर्ध-चौड़ाई का
// वर्ग है, इसलिए उसके कोने sqrt(2) x उतनी दूरी पर बैठते हैं। उस त्रिज्या के ~1.05 x
// वाला डिस्क, नरम किनारों के साथ, वर्ग के हर अभिविन्यास को ढक लेता है.
fn pack_hideSunCover(u: f32, v: f32) -> f32 {
    let r = length(vec2f(u, v)) / (packSunHalfWidth * 1.4142);
    return 1.0 - smoothstep(1.03, 1.15, r);
}
```

नीचे की हर शेप रेसिपी का साझा पैटर्न: इस पिक्सेल का सूर्य से कोणीय ऑफ़सेट `(u, v)` निकालें, इंजन के billboard को एक cover डिस्क के पीछे छिपाएँ, फिर उसी जगह स्काई रंग में अपनी शेप रंगें। सब कुछ `sky.sunOpacity` से गुणा करें ताकि आपका सूर्य गेम की अपनी दिन/रात दृश्यता का अनुसरण करे, और `bloxdSunDirection()` के शून्य न होने की जाँच से गार्ड करें।

## S1. उष्ण रंगत (एक-पंक्ति का पुनर्रंगण)

आधार: `bloxdDefaultSkyLight` से शुरू करें और रंगत चढ़ाएँ। नीचे की हर चीज़ इसी का रूपांतर है।

```wgsl
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let warm = 1.0 - smoothstep(0.35, 0.0, sky.direction.y);   // क्षितिज के पास ज़्यादा प्रबल
    out.colour = mix(out.colour, out.colour * vec3f(1.04, 0.94, 0.86), warm * 0.5);
    return out;
}
```

> डिफ़ॉल्ट स्काई `luminance` / `turbidity` / `rayleigh` / `tint` पढ़ने वाला Preetham-शैली का प्रकीर्णन मॉडल है। `colour` ओवरराइट करने पर वह पूरा बदल जाता है; डिफ़ॉल्ट की अपनी छोटी सूर्य-डिस्क (करीब आधा डिग्री, स्काई रंग का हिस्सा — billboard नहीं) भी उसके साथ हट जाती है, जब तक कि आप `bloxdDefaultSkyLight` से शुरू न करें।

## S2. हीरे जैसा सूर्य

वह क्लासिक "किसी पैक में यह देखा है" प्रभाव: इंजन का वर्गाकार सूर्य एक हीरे से बदला जाता है। पहले छिपाएँ, फिर रंगें।

```wgsl
// सूर्य दिशा के लंबवत एक स्थिर "right" वेक्टर.
fn pack_sunRight(sunDir: vec3f) -> vec3f {
    let up = select(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), abs(sunDir.y) < 0.99);
    return normalize(cross(up, sunDir));
}

// इंजन के सूर्य की कोणीय अर्ध-चौड़ाई (atan(0.12 / 2)).
const packSunHalfWidth = 0.0599;

// इंजन के सूर्य को उसके कोनों को ढकने वाले अपारदर्शी डिस्क के पीछे छिपाने वाला cover.
fn pack_hideSunCover(u: f32, v: f32) -> f32 {
    let r = length(vec2f(u, v)) / (packSunHalfWidth * 1.4142);
    return 1.0 - smoothstep(1.03, 1.15, r);
}

fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let sunLen = length(bloxdSunDirection());
    if (sunLen > 0.0 && sky.sunOpacity > 0.0) {
        let sunDir = bloxdSunDirection() / sunLen;
        let right = pack_sunRight(sunDir);
        let trueUp = cross(sunDir, right);
        // सूर्य के केंद्र से कोणीय ऑफ़सेट, रेडियन में.
        let u = dot(sky.direction, right);
        let v = dot(sky.direction, trueUp);

        // 1. इंजन के billboard सूर्य को हमारी बनाई शेप के पीछे छिपाएँ.
        bloxdSetCloudCover(pack_hideSunCover(u, v));

        // 2. विकल्प रंगें: एक हीरा |u| + |v| < 1 (अर्ध-चौड़ाई इकाइयों में).
        let d = (abs(u) + abs(v)) / packSunHalfWidth;
        let diamond = 1.0 - smoothstep(0.86, 1.0, d);
        // किनारे के ठीक भीतर एक उष्ण धार.
        let rim = smoothstep(0.55, 0.86, d) * diamond;
        let sunColour = mix(vec3f(1.00, 0.99, 0.92), vec3f(1.00, 0.82, 0.45), rim);
        out.colour = mix(out.colour, sunColour, diamond * sky.sunOpacity);
    }
    return out;
}
```

यही संरचना `packMoonHalfWidth = 0.0500` और `-bloxdSunDirection()` के साथ चंद्रमा की जगह ले लेती है (S5 देखें)।

## S3. शेप लाइब्रेरी

मास्क बदल दें — S2 का बाकी सब वैसा ही रहता है। दूरियाँ इंजन की अर्ध-चौड़ाई इकाइयों में हैं (1.0 = इंजन के सूर्य की अर्ध-चौड़ाई); हर मास्क भीतर 1 और बाहर 0 लौटाता है, किनारों पर नरम (feathered)।

```wgsl
fn pack_shapeDisc(u: f32, v: f32, radius: f32) -> f32 {
    return 1.0 - smoothstep(radius * 0.92, radius, length(vec2f(u, v)));
}

fn pack_shapeSquare(u: f32, v: f32, half: f32) -> f32 {
    let d = max(abs(u), abs(v)) / half;
    return 1.0 - smoothstep(0.92, 1.0, d);
}

fn pack_shapeDiamond(u: f32, v: f32, half: f32) -> f32 {
    let d = (abs(u) + abs(v)) / half;
    return 1.0 - smoothstep(0.86, 1.0, d);
}

// चार-नोक वाला तारा: एक हीरा जिसकी नोकें उसकी कमर से आगे तक जाती हैं.
fn pack_shapeStar4(u: f32, v: f32, tip: f32, waist: f32) -> f32 {
    let d = (abs(u) + abs(v)) / mix(waist, tip, abs(abs(v) - abs(u)) / max(abs(u) + abs(v), 1e-5));
    return 1.0 - smoothstep(0.86, 1.0, d);
}
```

## S4. दीप्ति और रंग

प्रभामंडल की क़ीमत बस सूर्य तक के कोण पर एक smoothstep है, और रंग को सूर्य की ऊँचाई से जोड़कर नीचे बैठा नारंगी सूर्य बनाया जा सकता है।

```wgsl
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let sunLen = length(bloxdSunDirection());
    if (sunLen > 0.0 && sky.sunOpacity > 0.0) {
        let sunDir = bloxdSunDirection() / sunLen;
        let angle = acos(clamp(dot(sky.direction, sunDir), -1.0, 1.0));

        let halo = pow(1.0 - smoothstep(0.0, 0.5, angle), 2.0);       // चौड़ा, नरम
        let core = pow(1.0 - smoothstep(0.0, 0.09, angle), 1.5);      // सघन क्रोड
        let glow = (halo * 0.35 + core * 0.65) * sky.sunOpacity;
        // सूर्य क्षितिज के जितना पास, उतना अधिक नारंगी.
        let lowness = 1.0 - clamp(sunDir.y * 3.0, 0.0, 1.0);
        let glowColour = mix(vec3f(1.00, 0.95, 0.80), vec3f(1.00, 0.55, 0.25), lowness);
        out.colour += glow * glowColour * (1.0 - out.colour);
        out.colour = clamp(out.colour, vec3f(0.0), vec3f(1.0));
    }
    return out;
}
```

## S5. अपना ख़ुद का चंद्रमा

इंजन का चंद्रमा एक मलिन वर्गाकार billboard है (अपनी दूरी के 10% चौड़ा, `atan(0.10 / 2) = 0.05` अर्ध-चौड़ाई), हमेशा सूर्य के ठीक विपरीत। उसे उसी तरह छिपाएँ और एक अर्धचंद्र रंगें — या hashed "maria" और मंद प्रभामंडल वाला पूर्ण चाँद।

```wgsl
// एक दिशा के लंबवत एक स्थिर "right" वेक्टर.
fn pack_sunRight(sunDir: vec3f) -> vec3f {
    let up = select(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), abs(sunDir.y) < 0.99);
    return normalize(cross(up, sunDir));
}

const packMoonHalfWidth = 0.0500;   // इंजन के चंद्रमा की अर्ध-चौड़ाई (atan(0.10 / 2))

fn pack_hideMoonCover(u: f32, v: f32) -> f32 {
    let r = length(vec2f(u, v)) / (packMoonHalfWidth * 1.4142);
    return 1.0 - smoothstep(1.03, 1.15, r);
}

fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let sunLen = length(bloxdSunDirection());
    if (sunLen > 0.0 && sky.moonOpacity > 0.0) {
        let moonDir = -bloxdSunDirection() / sunLen;      // चंद्रमा सूर्य के विपरीत होता है
        let right = pack_sunRight(moonDir);
        let trueUp = cross(moonDir, right);
        let u = dot(sky.direction, right) / packMoonHalfWidth;    // अर्ध-चौड़ाई इकाइयों में
        let v = dot(sky.direction, trueUp) / packMoonHalfWidth;

        bloxdSetCloudCover(pack_hideMoonCover(u, v));

        // पूरा डिस्क...
        let disc = 1.0 - smoothstep(0.92, 1.0, length(vec2f(u, v)));
        // ...ऊपर-बाएँ खिसके एक डिस्क माइनस: अर्धचंद्र.
        let bite = 1.0 - smoothstep(0.92, 1.0, length(vec2f(u - 0.55, v - 0.35)));
        let moonMask = disc * (1.0 - bite * 0.92);

        // सतह का विवरण: नॉइज़ लैटिस से सस्ते hashed maria.
        let cell = bloxdValueNoise2dLattice(vec2i(i32(u * 8.0), i32(v * 8.0)) + vec2i(190, 88));
        let maria = smoothstep(0.35, 0.65, cell.x);
        let moonColour = mix(vec3f(0.93, 0.93, 0.90), vec3f(0.70, 0.71, 0.74), maria);

        let halo = pow(1.0 - smoothstep(0.0, 0.25, length(vec2f(u, v))), 2.0);
        out.colour = mix(out.colour, moonColour, moonMask * sky.moonOpacity);
        out.colour += halo * 0.06 * vec3f(0.85, 0.88, 1.00) * sky.moonOpacity;
        out.colour = clamp(out.colour, vec3f(0.0), vec3f(1.0));
    }
    return out;
}
```

> जब गेम भोर या गोधूलि पर दोनों पिंड दिखाता है, सूर्य और चंद्रमा आकाश के विपरीत पक्षों पर बैठते हैं, इसलिए दोनों cover डिस्क कभी आपस में नहीं टकराते। Cover तारे, सूर्य **और** चंद्रमा को एक साथ छिपाता है — चंद्रमा-आकार के डिस्क के पीछे यही वह चीज़ है जो आप चाहते हैं।

## S6. अपना ख़ुद का तारा-क्षेत्र

इंजन के तारा-घन को पूरे cover से छिपाएँ और वैल्यू-नॉइज़ लैटिस से अपने तारे बिखेरें — हेडर का स्वयं सुझाया उपयोग ("तारे बिखेरने वाली ग्रिड की प्रति कोशिका")। एक ऑक्टाहेड्रल मैप हर दिशा को एक वर्गाकार कोशिका-पते में बदल देता है, ताकि तारे पूरे आकाश पर मोटे तौर पर गोल और समान बने रहें।

```wgsl
fn pack_octa(dir: vec3f) -> vec2f {
    let n = dir / (abs(dir.x) + abs(dir.y) + abs(dir.z));
    var uv = n.xy;
    if (n.z <= 0.0) {
        uv = (vec2f(1.0) - abs(vec2f(n.y, n.x)))
             * vec2f(select(f32(-1.0), f32(1.0), n.x >= 0.0),
                     select(f32(-1.0), f32(1.0), n.y >= 0.0));
    }
    return uv;
}

const packStarGrid = 24.0;   // एक ऑक्टाहेड्रॉन फलक-किनारे पर तारा-कोशिकाएँ

fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    if (sky.starOpacity > 0.0) {
        // इंजन के तारा-घन को "cover" के पीछे पूरी तरह छिपाएँ.
        bloxdSetCloudCover(1.0);

        // ऑक्टाहेड्रल ग्रिड की हर कोशिका पर एक उम्मीदवार तारा.
        let uv = pack_octa(sky.direction) * packStarGrid;
        let cell = floor(uv);
        let inCell = uv - cell - vec2f(0.5);
        let hash = bloxdValueNoise2dLattice(vec2i(cell));          // 4 यादृच्छिक चैनल
        let present = select(0.0, 1.0, hash.x > 0.82);             // ~18% कोशिकाएँ
        let jitter = vec2f(hash.y, hash.z) - vec2f(0.5);           // कोशिका के भीतर स्थिति
        let offset = inCell - jitter * vec2f(0.7);
        let star = present * (1.0 - smoothstep(0.0, 0.09, dot(offset, offset)));
        // टिमटिमाहट, और कुछ चमकीले.
        let twinkle = 0.72 + 0.28 * sin(bloxdSeconds() * (1.5 + 2.0 * hash.w) + hash.y * bloxdTau);
        let bright = 0.35 + 0.65 * smoothstep(0.82, 1.0, hash.x);
        let col = out.colour + vec3f(0.9, 0.93, 1.0) * star * bright * twinkle * sky.starOpacity;
        out.colour = clamp(col, vec3f(0.0), vec3f(1.0));
    }
    return out;
}
```

इसे [रात के रूप](../guides/night.md) (सूर्य क्षितिज के नीचे होने पर terrain मँदा करना) और S5 के चंद्रमा के साथ जोड़ें। स्थिर-सूर्य दुनियाओं में `starOpacity` 0 रहता है और यह hook कुछ नहीं करता — जो सही, सुरक्षित व्यवहार है।

## S7. सूर्योदय और सूर्यास्त की पट्टी

किसी cover की ज़रूरत नहीं — सूर्य के azimuth और ऊँचाई से जुड़ा एक क्षितिज प्रवणता। यह अपने आप में भी अच्छा दिखता है और किसी भी सूर्य-शेप के नीचे परत बनाकर बैठ जाता है।

```wgsl
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let sunLen = length(bloxdSunDirection());
    if (sunLen > 0.0 && sky.sunOpacity > 0.0) {
        let sunDir = bloxdSunDirection() / sunLen;
        let horizonness = 1.0 - smoothstep(0.0, 0.35, abs(sunDir.y));          // सूर्य क्षितिज को छू रहा है
        let cosAzimuth = dot(normalize(vec3f(sky.direction.x, 0.0, sky.direction.z)),
                             normalize(vec3f(sunDir.x, 0.0, sunDir.z)));
        let towardSun = smoothstep(-0.2, 1.0, cosAzimuth);                     // यह पिक्सेल सूर्य की ओर है
        let band = 1.0 - smoothstep(0.0, 0.45, sky.direction.y);               // क्षितिज से चिपका रहे

        let warm = horizonness * towardSun * band;
        let cool = horizonness * (1.0 - towardSun) * band * 0.5;
        var col = mix(out.colour, vec3f(1.00, 0.45, 0.18), warm * 0.75);
        col = mix(col, vec3f(0.35, 0.35, 0.55), cool);
        out.colour = col;
    }
    return out;
}
```

## सीमाएँ और बारीक बातें

- **इंजन के पिंडों का आकार स्वयं नहीं बदला जा सकता।** उनके लिए कोई hook नहीं है; सूर्य को "बदलने" का एकमात्र तरीका छिपाकर दोबारा रंगना है। पैक आकाश में जो कुछ भी दिखाए, वह स्काई रंग का हिस्सा होता है और नीचे की सारी बातें उस पर लागू होती हैं।
- **फ़ॉग आपकी पेंट के ऊपर बैठता है।** इंजन hook के *बाद* आकाश पर फ़ॉग चढ़ाता है, फिर तारे, फिर सूर्य और चंद्रमा। रंगा हुआ सूर्य क्षितिज की धुंध में घुल जाता है; इंजन का billboard सूर्य नहीं घुलता था (वह फ़ॉग के ऊपर बनता था)। आप फ़ॉग के बाद नहीं बना सकते — hook का आउटपुट हमेशा फ़ॉग-पूर्व होता है।
- **Cover हर पिक्सेल पर सब-या-कुछ-नहीं है।** यह तारों, सूर्य और चंद्रमा को एक ही अनुपात से मँदा करता है। आप सूर्य छिपाकर उसी पिक्सेल में तारे नहीं रख सकते; छिपाकर-पुनर्रंगण में जो छिपाया, सब दोबारा रंगना होगा।
- **रिफ़्लेक्शन आपकी पेंट दिखाते हैं, billboard नहीं।** `bloxdSky(direction)` वही लौटाता है जो `bloxdSkyLight` लौटाता है — इसलिए आपका रंगा सूर्य पानी के दर्पण-रिफ़्लेक्शन में *दिखता* है, जबकि इंजन के billboard सूर्य और चंद्रमा कभी नहीं दिखते थे। आमतौर पर यह सुधार है; बस इसका ध्यान रखें।
- **`sunOpacity` / `moonOpacity` / `starOpacity` इनपुट हैं, नियंत्रण नहीं।** ये गेम की दिन/रात सेटिंग्स हैं; इन्हें पढ़ें ताकि आपकी पेंट गेम के चक्र का अनुसरण करे।
- **स्थिर-सूर्य दुनियाएँ:** डिफ़ॉल्ट दुनिया में `bloxdSunDirection()` एक स्थिर वेक्टर है; रेसिपियाँ फिर भी काम करती हैं (सूर्य बस कभी नहीं हिलता)। अर्थ स्काईबॉक्स न होने वाली दुनियाओं में Sky hook बिल्कुल नहीं चलता।
- **UI प्रीव्यू** (पैक ब्राउज़र) स्काई नहीं चलाते; वहाँ `bloxdSky` एक दिन का रंग लौटाता है। आकाश गेम के भीतर परखें।
- **Strict मोड यहाँ अप्रासंगिक है** — Sky hook को `#ifndef BLOXD_STRICT` गार्ड की ज़रूरत नहीं (कोई vertex एनिमेशन नहीं, कोई `discard` नहीं)।

## प्रदर्शन टिप्पणियाँ

- स्काई हर फ़्रेम में हर स्काई पिक्सेल पर एक fragment चलाता है: प्रति-पिक्सेल काम कुछ दर्जन ALU ऑपरेशनों और 0–2 टेक्सचर रीड तक रखें। ऊपर की हर रेसिपी इसी बजट में है।
- `bloxdSetCloudCover` एक निजी वेरिएबल में लिखावट है (हर पिक्सेल पर अंतिम कॉल मान्य है) — अपने आप में इसकी कोई क़ीमत नहीं, पर इंजन cover मोड में स्काई तभी दोबारा चलाता है जब कोई आकाश-पिंड वास्तव में स्क्रीन पर हो, इसलिए छिपाने वाला कोड वहीं चलता है जहाँ ज़रूरी है।
- तारों की टिमटिमाहट और बादलों का बहाव हर पिक्सेल पर फिर से गणना होते हैं; जो भी फ़्रेम-स्थिर हो (जैसे हवा का ऑफ़सेट) उसे `let` में निकालें, और कई हैशों की जगह एक `bloxdValueNoise2dLattice` रीड को तरजीह दें।

## संबंधित

- [सूर्य और चंद्र](../internals/sun-and-moon.md) — इंजन क्या बनाता है, आकार, ओपैसिटी, cover पाइपलाइन
- [बादल](clouds.md) — क्लाउड टेक्सचर, cover-चालित बादल, ज़मीन की छायाएँ
- [Sky hook](../api/hooks.md) · [BloxdSkyIn / BloxdSky](../api/structures.md) · [bloxdSetCloudCover](../api/functions.md#bloxdsetcloudcover)
- [रात के रूप](../guides/night.md) · [यथार्थवाद](../guides/realism.md)
