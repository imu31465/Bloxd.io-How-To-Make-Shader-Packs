# प्रीप्रोसेसर

> लक्ष्य API: 5 · स्थिति: Analyzed (लाइव वैलिडेटर से पुनर्स्थापित)

कंडीशनल कंपाइलेशन केवल `#define NAME` (बिना मान) / `#ifdef` / `#ifndef` / `#else` / `#endif` को समर्थन देता है। `#` पंक्ति की शुरुआत में लगता है (फ़ंक्शन के भीतर होना भी ठीक है)। फ़्लैग-नाम मिलान केस-असंवेदनशील है; ग़लत `#ifdef` नाम लिखने पर त्रुटि संदेश आधिकारिक सेट की सूची दिखाता है।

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
