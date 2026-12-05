# बर्फ़ रेसिपियाँ

> लक्ष्य API: 5 · स्थिति: Analyzed (तकनीकें "Ultra" रेफ़रेंस पैक, `preset_ultra` से निकाली गई हैं; हर कोड ब्लॉक सभी 8 वेरिएंट में एक WGSL वैलिडेटर पास करता है — अभी तक डिवाइस पर सत्यापित नहीं)

इंजन बर्फ़ को किसी भी दूसरे ब्लॉक की तरह रोशन करता है। पैक जो जोड़ सकता है: half-vector से एक **दिशात्मक sheen**, ऐसे ग्लिंट जो **तय टेक्सेलों पर, एक बार में पूरे सेकंडों तक जुड़ते हैं** (रेंगती झिलमिल नहीं), और एक सफ़ेदी जो चमकती बर्फ़ को सफ़ेद प्लास्टिक के बजाय पीली, सघन जमी हुई पानी की तरह पढ़ाती है। रेफ़रेंस पैक पारदर्शी `ice` टेक्सचर को ख़ास तरीके से लेता है और `ice_brick` (एक अपारदर्शी ब्लॉक) को साधारण लाइटिंग पर छोड़ देता है — दोनों [टेक्सचर कैटलॉग](../api/texture-catalog.md) में `bloxdTextureIdIce` / `bloxdTextureIdIceBrick` के रूप में रहते हैं।

यहाँ सब कुछ terrain-light-hook का काम है: बर्फ़ एक ब्लॉक है, इसलिए उसके हुक terrain हुक हैं, `textureId` से ब्रांच किए हुए।

## I1. बर्फ़ टेक्सचर पर ब्रांच करना

**यह क्या हासिल करता है.** केवल पारदर्शी बर्फ़ ब्लॉक के लिए बर्फ़-विशिष्ट शेडिंग, बाक़ी सब अछूता।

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

**प्रतिबंध.** `textureId` **ज़्यादातर मॉडल फ़ेसों के लिए 0** है (मॉडल-स्वामित्व वाले टेक्सचर) — मॉडल हुक उस पर ब्रांच न करें; terrain हुक atlas id देखता है। `ice_brick` एक *अलग* टेक्सचर है और जानबूझकर विशेष-केस नहीं किया गया: वह अपारदर्शी है, और बर्फ़ की तरह रोशन की गई अपारदर्शी ईंटें रात में चमकतीं। नाम-कॉन्स्टेंट से तुलना करें, कभी संख्या से नहीं ([टेक्सचर रजिस्ट्री कैसे काम करती है](../internals/texture-registry.md))।

## I2. बर्फ़ की फ़ेस लाइटिंग: एक वक्र, स्केल नहीं

**यह क्या हासिल करता है.** बर्फ़ जो अपना काँच-सा, दिशा-निर्भर रूप बनाए रखती है: सूर्य-की-ओर फ़ेसों पर चमक, पर गिरावट *रैखिक से तेज़* — खेल के directional पद पर एक घात-वक्र और साथ में स्केल किया हुआ ambient।

**गणितीय सिद्धांत.** इंजन का `directional` (जोड़ा हुआ Lambert) रैखिक अनुक्रिया देता है; उसे 1 से कम घात पर चढ़ाने (`pow(directional, 0.876)`) से मध्य-रेंज *ऊपर उठ जाती है* — "सूर्य की ओर" और "किनारे से" के बीच के फ़ेस दिखते रहते हैं, किनारे वाले फ़ेस फिर भी गिरते हैं। रेफ़रेंस पहले एक तय फ़ेस-लाइट से गुणा करता है (`0.483 · directional^0.876`) ताकि वक्र और गेन स्वतंत्र डायल बनें, और ambient को 1.18 से स्केल करता है ताकि भीतरी फ़ेस धूसर न पड़ें।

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

**समायोजन.** `packIceFaceLight` कुल चमक तय करता है (0.4–0.6); `packIceFaceCurve` गिरावट का आकार — 1.0 खेल की अपनी रैखिक अनुक्रिया है, नीचा (0.8–0.9) ज़्यादा काँच-सा, ऊँचा (1.1–1.3) पत्थर जैसा कठोर। ये तीनों संख्याएँ रेफ़रेंस पैक की *अपनी* ग्रेड के लिए कैलिब्रेशन हैं ([प्रकाश रेसिपियाँ](lighting.md) में L7); अपनी ग्रेडिंग के बाद दोबारा समायोजित करें।

**समस्याएँ और समाधान.** दोपहर में बर्फ़ अँधेरी: आपकी ग्रेड दो बार गुणा कर रही है — फ़ेस लाइटिंग *या* इंजन डिफ़ॉल्ट लगाएँ, दोनों नहीं (रेफ़रेंस `surface.colour` से पुनर्निर्माण करता है, केवल बर्फ़ के लिए `litColour` छोड़कर)। `max(directional, 1e-6)` मायने रखता है: भिन्नात्मक घात पर 0 का `pow` एक अपरिभाषित-सा इलाक़ा है जिसे कुछ ड्राइवर 0 मानते हैं, कुछ NaN।

## I3. चौड़ा sheen

**यह क्या हासिल करता है.** एक नरम उभार जो आपके चलने के साथ बर्फ़ पर सरकता है — specular lobe का चौड़ा चचेरा भाई, हर बर्फ़ fragment पर चलने के लिए इतना सस्ता और स्थिर।

**गणितीय सिद्धांत.** Blinn half-vector facing — `dot(normal, normalize(toEye + sunDir))` — को *कम* घात (4) पर चढ़ाया गया है, तीन तरह से गेटेड: सूर्य ऊपर है (`smoothstep(0, 0.2, sun.y)`), आकाश खुला है (`smoothstep(0.45, 0.98, skyLight)`), और (असली छायाओं के साथ) fragment छाया से बाहर है। sheen सूर्य की अपनी रंगत के बजाय **इंजन के skyLightColour** का उपयोग करता है, इसलिए वह उस आकाश का अनुसरण करता है जो भी खेल (या किसी और पैक का आकाश) दिखाए।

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

**समायोजन.** `packIceSheenFocus` 2–8: नीचा sheen पढ़ा जाता है, ऊँचा स्पॉट। Sheen का रंग: `skyLightColour` आकाश का अनुसरण करता है; सुनहरी-शाम वाली बर्फ़ चाहिए तो सूर्य-रंगत (`sunColour`-शैली, देखें [पानी रेसिपियाँ W6](water.md)) से बदलें।

## I4. स्थिर world-टेक्सेल ग्लिंट

**यह क्या हासिल करता है.** केंद्रीय चीज़: वे sparkle जो *बर्फ़* के हैं — हर ग्लिंट एक तय टेक्सेल पर रहता है, हर 5–10 सेकंड में एक पल के लिए पूरी तरह जुड़ता है, फिर आराम करता है। फ़ील्ड टिमटिमाता है; कोई पिक्सेल रेंगता नहीं।

**गणितीय सिद्धांत.** चार विचार, सब उसी 3D हैश से।

1. **World-स्थिर टेक्सेल पहचान** — `floor(position·8 − normal·0.5)` फ़ेस के ठीक भीतर का टेक्सेल है; `+ renderOffset·8` उसे world निर्देशांकों में ले जाता है ताकि बर्फ़ का वही क्रिस्टल वही यादृच्छिक मान रखे, आप जहाँ भी खड़े हों। (`− normal·0.5` झुकाव सीमा-पिक्सेलों को दो टेक्सेलों के हैश के बीच उलटफेर से बचाता है — देखें [पानी रेसिपियाँ W8](water.md)।)
2. **पूरे-टेक्सेल मूल्यांकन** — highlight **टेक्सेल के केंद्र पर** मूल्यांकित होता है, fragment की स्थिति पर नहीं। तब पूरा टेक्सेल एक की तरह रोशनी की ओर होता है या नहीं: यही "ग्लिंट करते टेक्सेल" और प्रति-पिक्सेल झिलमिल का फ़र्क़ है।
3. **बिखरा चुनाव** — `random.z >= 1 − share·highlight`: केवल *highlight के भीतर* के टेक्सेलों का एक हिस्सा उम्मीदवार होता है, इसलिए सूर्य का परावर्तन-रास्ता सघन झिलमिलाता है और बर्फ़ का बाक़ी हिस्सा शांत रहता है।
4. **ड्यूटी-चक्रित टिमटिमाहट** — एक wrap-सुरक्षित प्रति-घंटा चक्र (`hourCycle`, [गणित टूलबॉक्स](math.md)) जिसमें *प्रति-टेक्सेल* यादृच्छिक अवधि (5–10 s) और phase है; ग्लिंट अपने चक्र का एक तय हिस्सा जुड़ा रहता है। और सफ़ेदी की मात्रा एक *चौथा* यादृच्छिक मान है — बहुत ऊपर वाले एक टेक्सेल (`texel + (0, 1048576, 0)`) से हैश की गई, ताकि वह बिना किसी और हैश-डिज़ाइन के पहले तीन से स्वतंत्र रहे।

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

**समायोजन.** `packIceGlintShare` 0.2–0.5 के साथ `packIceGlintOn` 0.1–0.25: ज़्यादा टेक्सेल ज़्यादा देर तक, या कम और ज़्यादा चमकीले — दूसरा ज़्यादा ठंडा पढ़ा जाता है। चक्र-प्रसार `360 + random·360` 5–10 s की अवधियाँ देता है; आलसी बर्फ़ के लिए चौड़ा करें। `1048576` ऑफ़सेट कोई भी भिन्न पूर्णांक हो सकता है — देखें [साल्टेड कोशिकाएँ](math.md); दूर की कोशिका बस दोहरी-सुरक्षा है।

**समस्याएँ और समाधान.**
- **ग्लिंट कैमरे के साथ रेंगते हैं** — आपने `bloxdRenderOffset()·8` के बिना render टेक्सेल हैश किए।
- **एक टेक्सेल के भीतर ग्लिंट झिलमिलाते हैं** — आपने `facing` टेक्सेल-केंद्र के बजाय fragment पर मूल्यांकित किया।
- **सारे टेक्सेल एक ताल में टिमटिमाते हैं** — आपने एक ही चक्र साझा किया; अवधि और phase दोनों टेक्सेल के अपने हैश से आने चाहिए।
- **छतों के नीचे / रात में ग्लिंट** — `shown` गेट (सूर्य की ऊँचाई, skyLight, छाया) ग़ायब हैं।
- **झिलमिलाने के बजाय पूरा highlight जल उठता है** — `picked` हमेशा सच है: हिस्सा *highlight* को गुणा करता है (`share·highlight`), इसलिए उम्मीदवार मुख्यतः उसी के भीतर मौजूद होते हैं।

**प्रदर्शन.** प्रति बर्फ़ fragment एक PCG3D (सफ़ेदी के लिए दूसरा, केवल `on` टेक्सेलों पर) और एक `pow`। मुफ़्त नहीं, पर सीमित: देखने-दूरी से आगे इसे बंद कर दें, और याद रखें कि `textureId == ice` दुनिया का ज़्यादातर हिस्सा पहले ही बाहर कर चुका होता है।

## I5. AO बचाए रखने वाले ग्लिंट और चमक की सफ़ेदी

**यह क्या हासिल करता है.** दो एकीकरण-समस्याएँ हल: वे ग्लिंट जो कोनों को रोशन करने के बजाय उनमें *मंद हो जाते* हैं (ambient occlusion बचाए रखते हुए), और चमकती बर्फ़ जो सफ़ेद प्लास्टिक पर क्लिप होने के बजाय **पीली और विवर्ण** हो जाती है — दबी हुई बर्फ़ की तरह।

**गणितीय सिद्धांत.** Ambient occlusion `surface.colour` में रहता है (वह texture × tint × AO है)। बर्फ़ के टेक्सेल AO से *पहले* लगभग सफ़ेद (शिखर 0.97–1) होते हैं, इसलिए AO घटे हुए शिखर के रूप में दिखता है — मतलब: ग्लिंट-रंग को टेक्सेल के अपने शिखर-चैनल (`peak(colour)`) से स्केल करना, और अतिरिक्त गहराई के लिए फ़ेस के directional पद पर एक घात-वक्र, वह occlusion बचाए रखता है। सफ़ेदी: "यह दिन में बाहर कितना चमकता" का अंदाज़ा `skyLight = 1` से दोबारा-शेड करके लगाएँ (ताकि फ़ैसला गुफ़ाओं और रात में भी वही रहे), फिर एक चमक-रेंज से `vec3f(peak)` की ओर मिश्रण में `smoothstep` — *बराबर चैनलों* वाला धूसर, जो पीला पढ़ा जाता है, संतृप्त-से-सफ़ेद नहीं।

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

(रेफ़रेंस चरण 3 और 4 के बीच अपनी `faceShade`/`grade` श्रृंखला लगाता है — छायाओं और ग्रेडिंग के साथ पूरा एकीकरण [प्रकाश रेसिपियाँ](lighting.md) में है; ऊपर का ब्लॉक बर्फ़-विशिष्ट सार है, आत्मनिर्भर।)

**समायोजन.** `packIcePaleFrom/To` "चमकता पर क्लिप न हो" को घेरते हैं — 0.9→1.05 केवल लगभग-सफ़ेद टेक्सेल सफ़ेद करता है; 0.5→0.8 ब्लॉक का आधा हिस्सा (कीचड़-सी बर्फ़)। `packIcePale` मिश्रण-मात्रा है: 0.3 हल्का, 0.7 बर्फ़ का मैदान। `packIceGlintCurve` 0.6–0.9: कोने ग्लिंट को कितनी पकड़ से निगलते हैं।

**समस्याएँ और समाधान.**
- **सफ़ेद प्लास्टिक जैसी बर्फ़** — आपने RGB को एकसार clamp या स्केल किया; सुधार *वही* `vec3f(peak)` की ओर `mix` है: बराबर चैनल, कभी मूल शिखर से आगे नहीं।
- **ग्लिंट अँधेरे कोनों को रोशन कर देते हैं** — `faceLit` स्केलिंग ग़ायब है या `directional` (फ़ेस-निर्भर) के बजाय `ambient` (समतल) से गणना की गई है।
- **दिन बदलने पर सफ़ेदी टिमटिमाती है** — चमक का फ़ैसला *बनावट ही दिन में बाहर वाला* होना चाहिए (`skyLight = 1` वाली चालाकी), live light से पढ़ा हुआ नहीं।

## प्रदर्शन टिप्पणियाँ

- प्रति-fragment का सारा ख़र्च हैश और `pow` हैं — कोई टेक्सचर रीड नहीं। भारी हिस्से (ग्लिंट हैश) केवल `textureId == ice` वाले फ़ेसों पर चलते हैं।
- दूसरा हैश (`whiteness`) केवल तब चलता है जब कोई ग्लिंट `on` हो — उसे early-out के भीतर रखें।
- सफ़ेदी का दोबारा-शेड (`outdoors`) वही `light` struct दोबारा इस्तेमाल करता है; वह अंकगणित है, कोई API कॉल नहीं।

## संबंधित

- [प्रकाश रेसिपियाँ](lighting.md) — वह फ़ेस-शेडिंग और ग्रेडिंग श्रृंखला जिसमें बर्फ़ जुड़ती है
- [पानी रेसिपियाँ](water.md) — पानी पर टेक्सेल-स्थिर ग्लिंट, वही हैश परिवार
- [गणित टूलबॉक्स](math.md) — `pack_hashCell` (PCG3D), `hourCycle`, `peak`
- [टेक्सचर रजिस्ट्री कैसे काम करती है](../internals/texture-registry.md) — नामित टेक्सचर कॉन्स्टेंट
