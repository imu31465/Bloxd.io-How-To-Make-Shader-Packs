# फ़ंक्शन

> लक्ष्य API: 5 · प्रकार: तकनीकी संदर्भ

हेडर जो भी फ़ंक्शन देता है। टेक्सचर API (`bloxdTexel` / `bloxdTextureSize` / `bloxdTexelNeighbourhood` / `bloxdTextureId*`) — विशेष फ़ंक्शन `bloxdOpaqueBehind` सहित — [टेक्सचर API](texture-api.md) में कवर किया गया है।

## फ़्रेम फ़ंक्शन (पूरे फ़्रेम के लिए एक ही मान)

हेडर की अपनी टिप्पणी: *"These functions return the same value for the entire frame."* ये `bloxdPackInputs` यूनिफ़ॉर्म पढ़ते हैं, इसलिए इन्हें वर्टेक्स हुकों और मॉड्यूल-स्कोप फ़ंक्शनों से भी कॉल किया जा सकता है।

### bloxdEyePosition

```wgsl
fn bloxdEyePosition() -> vec3f
```

- **रिटर्न वैल्यू**: कैमरे की रेंडर स्थिति
- **कहाँ से कॉल किया जा सकता है**: सभी हुक + मॉड्यूल-स्कोप फ़ंक्शन
- **उपयोग**: व्यू वेक्टर (`normalize(l.position - bloxdEyePosition())`), रिम लाइट, दूरी की गणना

### bloxdRenderOffset

```wgsl
fn bloxdRenderOffset() -> vec3i
```

- **रिटर्न वैल्यू**: पूरे ब्लॉकों में एक ऑफ़सेट। **रेंडर स्थिति + यह ऑफ़सेट = वर्ल्ड स्थिति**
- **अर्थ**: खिलाड़ी के आगे बढ़ने पर बदलता रहता है; यही तंत्र रेंडर स्थितियों को 0,0,0 के पास रखता है
- **उपयोग**: `bloxdWorldPosition()` इसे आंतरिक रूप से पढ़ता है

### bloxdSunDirection

```wgsl
fn bloxdSunDirection() -> vec3f
```
- **रिटर्न वैल्यू**: वर्ल्ड निर्देशांकों में सूर्य की ओर इकाई वेक्टर; **वर्ल्ड में सूर्य न होने पर शून्य वेक्टर**।
- **महत्वपूर्ण तथ्य**:
  - यह फ़ंक्शन शून्य से अलग वेक्टर लौटाए, तो चंद्रमा की दिशा `-bloxdSunDirection()` होती है। शून्य लौटने पर चंद्रमा की वास्तविक दिशा ज्ञात नहीं की जा सकती।
  - **शून्य वेक्टर को `normalize` में न भेजें**। पहले `dot(d, d) < 1e-8` जाँचें और ज़रूरत पड़ने पर एक निश्चित वैकल्पिक दिशा लें।
  - इंजन अपने-आप दिन-रात का चक्र नहीं चलाता। डिफ़ॉल्ट Earth sky में सूर्य `(−0.56, 0.81, −0.18)` के पास (उन्नतांश ≈ 54°) स्थिर रहता है। कोई world `inclination` को अपडेट करके अपना दिन-रात चक्र लागू कर सकता है; इससे सूर्य और चंद्रमा की दिशाएँ बदलती हैं।
- **उपयोग**: रंग-तापमान और प्रकाश-दिशा, सूर्य की उपलब्धता की जाँच, और परिवेशी चाँदनी प्रभाव।

### bloxdShadowDirection

```wgsl
fn bloxdShadowDirection() -> vec3f
```

- **रिटर्न वैल्यू**: वह इकाई वेक्टर (वर्ल्ड अभिविन्यास) जिसके अनुदिश `bloxdShadow` की छायाएँ डालने वाला प्रकाश चलता है। दिन में सूर्य (या स्काईबॉक्स) से, रात में चंद्रमा से। **कभी ऊपर की ओर इशारा नहीं करता** (सूर्य क्षितिज पर होने पर 0)
- **उपयोग**: ऐसी लाइटिंग जिसमें छाया और प्रकाश एकरेख रहें — [छायाएँ](../guides/shadows.md)

### bloxdSeconds

```wgsl
fn bloxdSeconds() -> f32
```

- **रिटर्न वैल्यू**: पेज लोड होने के बाद से बीते हुए सेकंड
- **परिशुद्धता**: f32 होने के नाते पहले 4.5 घंटों तक सब-मिलीसेकंड
- **उपयोग**: एनीमेशन; `bloxdSeconds() % period` से आवर्ती टाइमर
- **टिप्पणी**: v2 के `bloxdTime()` (3600 s पर wrap होता है) के विपरीत, यह कभी wrap नहीं होता

### bloxdLit

```wgsl
// Whether block and sky lighting is on. When it's off, BloxdLightIn's
// blockLight and heldLight are 0, and its skyLight and light colours are 1.
fn bloxdLit() -> bool
```

- **रिटर्न वैल्यू**: क्या ब्लॉक और स्काई लाइटिंग सक्रिय है
- **v5 में नया**: वह रनटाइम जाँच जो v4 की `#ifdef BLOXD_LIGHTING` कंपाइल-टाइम ब्रांच की जगह लेती है
- **बंद होने पर गारंटी** (हेडर टिप्पणी): `blockLight` और `heldLight` 0 होते हैं, `skyLight` और लाइट के रंग (`ambientLightColour` / `skyLightColour`) 1 होते हैं
- **उपयोग**: लाइटिंग कोड को गेट करें:

```wgsl
fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    if (!bloxdLit()) { return bloxdDefaultLight(surface, light); }
    var out = bloxdDefaultLight(surface, light);
    // ... lighting-enabled processing
    return out;
}
```

`BLOXD_LIGHTING` का उपयोग करने पर मिलता है *"BLOXD_LIGHTING was removed in apiVersion 5; test bloxdLit() in code instead."*

## कोऑर्डिनेट रूपांतरण

### bloxdWorldPosition

```wgsl
// Convert a render position to a world position, with possible f32 inaccuracy.
fn bloxdWorldPosition(position: vec3f) -> vec3f
```

- **आर्ग्युमेंट**: एक रेंडर स्थिति
- **रिटर्न वैल्यू**: वर्ल्ड स्थिति (`position + vec3f(bloxdRenderOffset())`)
- **टिप्पणी**: f32 की परिशुद्धता सीमित है, इसलिए दूर की कोऑर्डिनेटों में त्रुटि आ सकती है (हेडर टिप्पणी: *"with possible f32 inaccuracy"*)

### `bloxdFragmentBlockPosition`

```wgsl
fn bloxdFragmentBlockPosition(position: vec3f, normal: vec3f) -> vec3i
```

यह फ़ंक्शन **अब डॉक्यूमेंटेड हेडर का हिस्सा नहीं है** (v4 के हेडर में यह थी), लेकिन इंजन इसे अब भी स्वीकार करता और परिभाषित करता है:

- **वैलिडेटर**: यह अब भी लाइव सिग्नेचर टेबल पर है, इसलिए हर हुक में नाम सत्यापन पास हो जाता है (वर्टेक्स हुकों सहित)
- **रनटाइम**: कोड जेनरेटर टेरेन/लिक्विड मॉड्यूलों और दोनों मॉडल प्रोग्रामों में इसकी परिभाषा अब भी इंजेक्ट करता है — टेरेन/लिक्विड को `vec3i(floor(position - normal * 0.5)) + bloxdRenderOffset()` मिलता है, मॉडलों को 1/64-ब्लॉक ऑफ़सेट वाला रूप जो रखे हुए ब्लॉक मॉडलों को उनकी सेल पर स्नैप करता है
- **सावधानी**: यह एक निजी इंटरनल फ़ंक्शन है और आने वाले किसी वर्शन में बिना सूचना गायब हो सकता है — सतत मानों के लिए `bloxdWorldPosition()` और "कौन सा ब्लॉक" के लिए `flags` उपयोग करें (हेडर से इसके बाहर होने के लिए [वर्शन हिस्ट्री: v5](../history/v5.md) देखें)

v4 के लिए लिखे गए पैक जो इसे कॉल करते हैं वे चलते रहेंगे। नए कोड में इसे अपनाना न करें।

## डिफ़ॉल्ट फ़ंक्शन (इंजन का अपना व्यवहार)

### bloxdDefaultVertex

```wgsl
fn bloxdDefaultVertex(vertex: BloxdVertexIn) -> BloxdVertex
// impl: return BloxdVertex(vertex.position);
```

### bloxdDefaultSurface

```wgsl
fn bloxdDefaultSurface(surface: BloxdSurfaceIn) -> BloxdSurface
```

`colour` को पार कर देता है, `enchantColour` / `overlayColour` को बिना बदलाव पार करता है, `emission` शून्य कर देता है (और `BLOXD_ALPHA` वेरिएंट में `alpha` पार करता है)। **आउटपुट स्ट्रक्ट केवल इसी फ़ंक्शन के ज़रिए बनाए जा सकते हैं।**

### bloxdDefaultLight

```wgsl
fn bloxdDefaultLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight
// impl:
//   let lit = bloxdLitColour(surface, light);
//   return BloxdLight(bloxdApplyFog(lit + surface.emission, light));
```

शाब्दिक अर्थ: "इंजन की रेसिपी लगाओ, फिर उत्सर्जन-जोड़े गए परिणाम पर कोहरा चढ़ाओ"।

### bloxdDefaultSkyLight

```wgsl
fn bloxdDefaultSkyLight(sky: BloxdSkyIn) -> BloxdSky
```

`sky.position` पर अर्थ स्काई का रंग लौटाता है — गेम की स्काई सेटिंग्स (`luminance` से `tint` तक) से बिल्कुल वैसे ही गणना करके जैसे इंजन उसे बनाता है। अपना स्काई बनाने के लिए इसी रिटर्न वैल्यू से शुरू करें और रंग को ओवरराइट कर दें ([शेडर हुक: स्काई हुक](hooks.md#स्काई-हुक-bloxdskylight))।

## लाइटिंग रेसिपी फ़ंक्शन

इंजन की अपनी लाइटिंग रेसिपी, कॉल करने योग्य WGSL के रूप में डॉक्यूमेंट की गई — चरणों को अलग-अलग जोड़ें या ओवरराइड करें। व्याख्या और फ़्लो डायग्राम: [लाइटिंग](lighting.md)।

| फ़ंक्शन | सिग्नेचर | भूमिका |
|---|---|---|
| `bloxdShading` | `(light: BloxdLightIn) -> vec3f` | फ़ेस की सामग्री और कोण उसे कितना रोशन करते हैं (Lambert × diffuse + emissive + ambient, 0–1 पर क्लैंप) |
| `bloxdWorldLight` | `(light: BloxdLightIn) -> vec3f` | यहाँ वर्ल्ड का प्रकाश (ब्लॉक/स्काई/हेल्ड में सबसे चमकीला, `ambientLightColour` से फ़्लोर्ड) |
| `bloxdLitColour` | `(surface: BloxdSurface, light: BloxdLightIn) -> vec3f` | सरफ़ेस का रंग, वैसे ही रोशन जैसे इंजन करता है (उत्सर्जन और कोहरे से पहले) |
| `bloxdApplyFog` | `(colour: vec3f, light: BloxdLightIn) -> vec3f` | इस फ़्रैगमेंट का कोहरा लगाता है (`mix(colour, fogColour, fogAlpha)`) |

## छाया फ़ंक्शन

API v5 ने पैक API में इंजन की असली सूर्य/चंद्र छाया प्रणाली जोड़ी — ब्लॉकों, खिलाड़ियों, मॉब और आइटम द्वारा डाली गई, सूर्य का अनुसरण करने वाली प्रक्षेपित छायाएँ। ये तीनों फ़ंक्शन (`bloxdShadow`, `bloxdAirShadow` और `bloxdAirShadowSteps`) `bloxdFragmentBlockPosition` की तरह हर पैक के **कम्पाइल किए गए मॉड्यूल में इंजेक्ट** किए जाते हैं। ये वैलिडेटर की फ़ंक्शन तालिका में दर्ज हैं, लेकिन पढ़े जा सकने वाले हेडर टेक्स्ट का हिस्सा नहीं हैं।

### bloxdShadow

```wgsl
fn bloxdShadow() -> f32
```

- **वापस देता है**: इस फ्रैग्मेंट तक पहुँचती सूर्य- या चंद्र-रोशनी — **छाया में 0, रोशनी में 1** — *API v5 में नया*
- कौन डालता है: **ब्लॉक, खिलाड़ी, मॉब और आइटम** (प्रथम-पुरुष हाथ का आइटम जानबूझकर छोड़ा गया)
- व्यवहार (वैलिडेटर विवरण से शब्दशः): सूर्य/चंद्र डूबने या फलक मुड़ने पर 0 की ओर फेड; `flags.emissive` फलकों पर **1**; रोशनी `bloxdShadowDirection()` के अनुदिश चलती है, इसलिए सूर्यहीन आकाश के नीचे भी छायाएँ बनती हैं
- **कहाँ से बुलाया जा सकता है**: surface / light हुक
- रेसिपी: `let sun = mix(shadowColour, litColour, bloxdShadow());` — [छायाएँ](../guides/shadows.md) देखें

### bloxdAirShadow

```wgsl
fn bloxdAirShadow(t: f32) -> f32
```

- **वापस देता है**: `bloxdShadow()` जैसा, पर **कैमरा (t = 0) और इस फ्रैग्मेंट (t = 1) के बीच के बिंदु** पर — *API v5 में नया* — प्रकाश-स्तंभों के लिए
- केवल ब्लॉक डालते हैं (खिलाड़ी/मॉब नहीं), पूरे ब्लॉक तक धुँधली; `t` 0–1 पर क्लैम्प
- रेसिपी: दृष्टि-किरण के अनुदिश कई `t` सैंपल कर संचित करें — [छायाएँ](../guides/shadows.md)

### bloxdAirShadowSteps

```wgsl
fn bloxdAirShadowSteps(offset: f32, count: u32) -> f32
```

- **रिटर्न वैल्यू**: `bloxdAirShadow((i + offset) / count)` का औसत, `i = 0` से `count - 1` तक — **एक ही कॉल में** — प्रकाश-स्तंभों का शॉर्टहैंड
- आर्ग्युमेंट क्लैंपिंग (वैलिडेटर के विवरण से शब्दशः): `offset` 0–1 पर क्लैम्प होता है, `count` 1 से 2²⁴ तक
- **कहाँ से कॉल किया जा सकता है**: surface / light हुक
- रेसिपी: दृष्टि-किरण को `count` चरणों में बाँटें और सैंपलिंग एक ही `bloxdAirShadowSteps` कॉल से कराएँ — कई `bloxdAirShadow` कॉलों से सरल

## स्काई, क्लाउड और नॉइज़

### bloxdSky

```wgsl
fn bloxdSky(direction: vec3f) -> vec3f
```

- **रिटर्न वैल्यू**: किसी दिशा में आकाश का रंग — जैसे रिफ़्लेक्शन के लिए। अर्थ स्काई के नीचे वही जो `bloxdSkyLight` लौटाता है, या स्काईबॉक्स वाले गेमों में स्काईबॉक्स का रंग। इसमें अर्थ स्काई की छोटी सूर्य-डिस्क शामिल है, पर आकाश पर बनाए गए सूर्य, चंद्रमा, तारे या कोहरा नहीं (UI प्रीव्यू में एक दिन का रंग)
- **टिप्पणी**: जहाँ `bloxdSkyLight` discard करता है, वहाँ कॉल करने वाला भी discard करता है
- **कहाँ से कॉल किया जा सकता है**: surface / light हुक (**`bloxdSkyLight` को छोड़कर**) और वे फ़ंक्शन जो उन हुकों से कॉल होते हैं

### bloxdSetCloudCover

```wgsl
fn bloxdSetCloudCover(cover: f32)
```

- **अर्थ**: इस स्काई पिक्सेल का कितना हिस्सा ढका हुआ है, यह सेट करता है — 0 (साफ़, डिफ़ॉल्ट) से 1 तक; अंतिम कॉल मान्य है। तारे, सूर्य और चंद्रमा केवल बचे हुए साफ़ हिस्से से ही दिखते हैं
- **कहाँ से कॉल किया जा सकता है**: केवल स्काई हुक (`bloxdSky` के ज़रिए कुछ नहीं करता)
- **रेसिपी**: [इंजन के सूर्य को विकल्प के पीछे छिपाना](../recipes/sky.md), [सूर्य पर क़ब्ज़ा जमाने वाले बादल](../recipes/clouds.md)

### नॉइज़ फ़ंक्शन (8)

हेडर नॉइज़ टेक्सचर (`bloxdNoiseTexture` / `bloxdNoiseSampler` — इंजन द्वारा bind) पढ़ने वाले नॉइज़ फ़ंक्शन देता है। हर हुक और मॉड्यूल-स्कोप फ़ंक्शनों से कॉल किया जा सकता है:

| फ़ंक्शन | सिग्नेचर | विशेषताएँ |
|---|---|---|
| `bloxdValueNoise2d` | `(p: vec2f) -> vec4f` | स्मूद वैल्यू नॉइज़; 4 स्वतंत्र चैनल (हर एक 0–1); x और y में हर 256 पर दोहराव |
| `bloxdValueNoise2dLattice` | `(point: vec2i) -> vec4f` | पूर्णांक कोऑर्डिनेटों पर यादृच्छिक मान (256 स्तर); एक सस्ता हैश; हर 256 पर दोहराव |
| `bloxdValueNoise3d` | `(p: vec3f) -> vec4f` | 3D वैल्यू नॉइज़; x, y और z के अनुदिश हर 256 पर दोहराव |
| `bloxdValueNoise2dSlope` | `(p: vec2f) -> vec3f` | `bloxdValueNoise2d(p).x` और उसकी ढाल (d/dx, d/dy) एक ही रीड में |
| `bloxdGradientNoise2d` | `(p: vec2f) -> f32` | सिम्प्लेक्स (ग्रेडिएंट) नॉइज़, 0.5 पर केंद्रित, 0–1; तिरछी दिशाओं में लगभग हर 209 पर दोहराव |
| `bloxdGradientNoise2dPeriodic` | `(p: vec2f, period: vec2f, seed: vec2i) -> vec2f` | हर period पर टाइल होने वाला 2D सिम्प्लेक्स (दोनों > 0); 2 स्वतंत्र चैनल; सीमलेस लूप |
| `bloxdGradientNoise3d` | `(p: vec3f) -> f32` | 3D सिम्प्लेक्स; तिरछी दिशाओं में सबसे छोटा दोहराव लगभग 34 |
| `bloxdGradientNoise4d` | `(p: vec4f) -> f32` | 4D सिम्प्लेक्स; z और w में एक वृत्त पर समय के साथ सीमलेस 2D लूप |

### क्लाउड टेक्सचर रीड (3)

`bloxdCloudTexture` हुक द्वारा परिभाषित क्लाउड टेक्सचर को पढ़ते हैं (उसके बिना उपयोग नहीं हो सकते):

| फ़ंक्शन | सिग्नेचर | भूमिका |
|---|---|---|
| `bloxdCloudTexel` | `(texel: vec2i) -> f32` | उस टेक्सेल पर क्लाउड टेक्सचर का मान (wrapping) |
| `bloxdCloudSignedDistance` | `(texel: vec2i) -> f32` | दूसरे प्रकार के निकटतम टेक्सेल तक, टेक्सेल में, साइन्ड दूरी (±16 पर सीमित) |
| `bloxdCloudSignedDistanceAhead` | `(texel: vec2i, direction: vec2f) -> f32` | `bloxdCloudSignedDistance` केवल आगे के टेक्सेल गिनते हुए — उस ओर कूच करता कोड अपने अगले `|r| - 1` चरण छोड़ सकता है |

इन सबकी काम करती हुई रेसिपियाँ — बेक, स्काई पेंट, ज़मीन की छायाएँ — [बादल रेसिपियाँ](../recipes/clouds.md) में हैं।

## विशेष फ़ंक्शन

### bloxdOpaqueBehind

```wgsl
fn bloxdOpaqueBehind() -> BloxdOpaqueBehind
```

- **रिटर्न वैल्यू**: `BloxdOpaqueBehind` (`hit: bool`, `position: vec3f`, `distance: f32`)
- **कहाँ से कॉल किया जा सकता है**: केवल सरफ़ेस / लाइट हुक (डेप्थ टेक्सचर केवल FRAGMENT चरण का है)
- **गार्ड**: `#ifdef BLOXD_SCENE_DEPTH` (लिक्विड वेरिएंट में परिभाषित) में रैप करें
- **अर्थ**: इस फ़्रैगमेंट के पीछे की ओपेक सतह (पानी के भीतर से दिखता टेरेन); स्काई पर `hit == false`
- **v2 से नाम बदला गया**: `found` → `hit`
- **गहराई में**: [वर्शन हिस्ट्री: v3](../history/v3.md), "bloxdOpaqueBehind: the exact implementation", और [इंजन इंटरनल्स](../internals/rendering-pipeline.md)

## संबंधित

- लाइटिंग फ़ंक्शन और उनका क्रम → [लाइटिंग](lighting.md)
- टेक्सचर फ़ंक्शन → [टेक्सचर API](texture-api.md)
- `bloxdPackInputs` यूनिफ़ॉर्म का लेआउट → [पैक फ़ॉर्मैट](pack-format.md)
