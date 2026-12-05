# प्रीप्रोसेसर

> लक्ष्य API: 5 · स्थिति: Analyzed (लाइव वैलिडेटर से पुनर्स्थापित)

कंडीशनल कंपाइलेशन केवल `#define NAME` (बिना मान) / `#ifdef` / `#ifndef` / `#else` / `#endif` को समर्थन देता है। `#` पंक्ति की शुरुआत में लगता है (फ़ंक्शन के भीतर होना भी ठीक है)। फ़्लैग-नाम मिलान केस-असंवेदनशील है; ग़लत `#ifdef` नाम लिखने पर त्रुटि संदेश आधिकारिक सेट की सूची दिखाता है।

## पैक-परिभाषित फ़्लैग

`#define NAME` आपके **अपने** फ़्लैग की घोषणा करता है; इसे पैक में कहीं भी — यहाँ तक कि किसी *दूसरी फ़ाइल* से भी — `#ifdef` / `#ifndef` से जाँचें:

```wgsl
// light.wgsl — SHADOWS की जाँच, जिसे pack.wgsl परिभाषित करता है
#ifdef SHADOWS
fn packSunShadow() -> f32 { return bloxdShadow(); }
#endif
```

**फ़्लैग पूरे पैक के लिए परिभाषित होते हैं।** प्रीप्रोसेसर कोई भी `#ifdef` मूल्यांकन करने से *पहले* हर फ़ाइल का हर `#define` इकट्ठा कर लेता है, इसलिए फ़्लैग के लिए फ़ाइल-क्रम कभी मायने नहीं रखता। रेफ़रेंस पैक अपने छह स्विच `pack.wgsl` में परिभाषित करता है, और `light.wgsl` — जो लोडर की पाथ-क्रम संयोजना में `pack.wgsl` से *पहले* आता है — फिर भी `#ifdef SHADOWS` बिना किसी दिक्कत के जाँचता है ([पैक संरचना](../getting-started/pack-structure.md))। स्विच वहीं रह सकता है जहाँ वह सबसे साफ़ पढ़ा जाए; उसे अपने उपयोगों से पहले आने की ज़रूरत नहीं है।

जिस फ़्लैग को आपका पैक कभी परिभाषित नहीं करता, उस पर `#ifdef` बस **false** निकलता है — यही तो फ़ीचर स्विच का फ़ीचर बंद करने का तरीक़ा है (`#define` लाइन पर टिप्पणी कर दें, हर सुरक्षित ब्लॉक ग़ायब हो जाता है)। अपवाद आरक्षित नाम हैं: `bloxd` उपसर्ग केवल इंजन का है, इसलिए `bloxd` से लिखे किसी नाम की जाँच — जो तीन आधिकारिक मैक्रो में से एक न हो — वैलिडेशन में विफल हो जाती है और संदेश आधिकारिक सेट सूचीबद्ध करता है।

नियम, वैलिडेटर के अपने शब्दों में:

- **कोई मान नहीं।** *"#define takes only a flag name; values use const."* फ़्लैग चालू/बंद है; संख्या `const` लेकर जाता है।
- **इंजन के नाम वर्जित।** *"Names starting with bloxd, in any case, are reserved for the engine, so packs can't #define them."*
- **कंडीशनल के भीतर define नहीं।** *"#define can't be inside #ifdef, #ifndef or #else; flags are defined for the whole pack."* फ़्लैग कंडीशनल नहीं हो सकता, और न `#undef` है न `#elif`।
- **केवल पाँच डायरेक्टिव मौजूद हैं।** `#` से शुरू होने वाली कोई और लाइन: *"A line starting with # must be #define, #ifdef, #ifndef, #else or #endif."* / *"`<name>` isn't supported; packs can use #define, #ifdef, #ifndef, #else and #endif."*
- **प्रति ब्लॉक एक ही `#else`।** दूसरा: *"This #ifdef or #ifndef already has an #else."* अनाथ `#else`/`#endif`: *"… has no #ifdef or #ifndef to belong to."*

> रेफ़रेंस पैक अपनी छहों फ़ीचर में से हर एक को फ़्लैग बनाता है (`SHADOWS`, `SCENE_DEPTH`, `SPARKLES`, `RINGS`, `ICE_GLINTS`, `CLOUDS`) ताकि एक लाइन पर टिप्पणी करते ही कोड, कॉन्स्टेंट और लागत एक साथ ग़ायब हो जाएँ ([पैक आर्किटेक्चर](../guides/architecture.md))।

## परिभाषित मैक्रो (3)

| मैक्रो | कहाँ परिभाषित | सामान्य उपयोग |
|---|---|---|
| `BLOXD_STRICT` | strict-गेम वेरिएंट (strict.terrain / strict.liquid / strict.model) | पूरे वर्टेक्स हुकों और `discard` के चारों ओर `#ifndef BLOXD_STRICT` |
| `BLOXD_ALPHA` | वे वेरिएंट जहाँ `BloxdSurface.alpha` मौजूद है — सभी लिक्विड + नॉन-strict टेरेन/मॉडल | alpha छूने वाले कोड को रैप करें |
| `BLOXD_SCENE_DEPTH` | सभी लिक्विड वेरिएंट | `bloxdOpaqueBehind()` कॉल को रैप करें |

## मैक्रो × वेरिएंट मैट्रिक्स

| वेरिएंट | `BLOXD_STRICT` | `BLOXD_ALPHA` | `BLOXD_SCENE_DEPTH` |
|---|---|---|---|
| `allow.terrain` | – | ✓ | – |
| `allow.liquid` | – | ✓ | ✓ |
| `allow.model` | – | ✓ | – |
| `allow.sky` | – | ✓ | – |
| `strict.terrain` | ✓ | – | – |
| `strict.liquid` | ✓ | ✓ | ✓ |
| `strict.model` | ✓ | – | – |
| `strict.sky` | ✓ | – | – |

टेरेन / लिक्विड / मॉडल / स्काई के अंतर **अलग प्रोग्राम हैं, मैक्रो नहीं** — `#ifdef BLOXD_TERRAIN` मौजूद नहीं है।

## हटाए गए मैक्रो

- **`BLOXD_LIGHTING`** — v5 में हटा दिया गया। लाइटिंग की स्थिति [`bloxdLit()`](lighting.md#bloxdlit--गेट) के लिए रनटाइम का प्रश्न है, कंपाइल ब्रांच नहीं। इसका उपयोग करने पर सत्यापन इसके साथ विफल हो जाता है:

> *"BLOXD_LIGHTING was removed in apiVersion 5; test bloxdLit() in code instead."*

v4 माइग्रेशन पैटर्न:

```wgsl
// v4 (fails validation on v5)
#ifdef BLOXD_LIGHTING
fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight { ... }
#endif

// v5 (migrated)
fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    if (!bloxdLit()) { return bloxdDefaultLight(surface, light); }
    // ... lighting-enabled processing
}
```

## उदाहरण

```wgsl
fn bloxdTerrainSurface(s: BloxdSurfaceIn) -> BloxdSurface {
    var out = bloxdDefaultSurface(s);
    out.colour = out.colour * vec3f(1.0, 0.9, 0.8);
    #ifdef BLOXD_ALPHA                          // terrain has alpha only in allow
    out.alpha = s.alpha;
    #endif
    return out;
}

#ifndef BLOXD_STRICT                            // vertex hooks always need this guard
fn bloxdTerrainVertex(v: BloxdVertexIn) -> BloxdVertex {
    var out = bloxdDefaultVertex(v);
    out.position.y += sin(bloxdSeconds()) * 0.05;
    return out;
}
#endif
```

## मैक्रो स्ट्रक्ट को आकार देते हैं

- `BloxdSurface.alpha` केवल `#ifdef BLOXD_ALPHA` के भीतर मौजूद है
- `bloxdOpaqueBehind()` केवल `#ifdef BLOXD_SCENE_DEPTH` के भीतर कॉल किया जा सकता है

देखें [स्ट्रक्चर](structures.md#सशर्त-फ़ील्ड--मैक्रो)।

## संबंधित

- [शुरुआत: वेरिएंट](../getting-started/variants.md) · [इंजन इंटरनल्स: शेडर सत्यापन](../internals/shader-validation.md)
