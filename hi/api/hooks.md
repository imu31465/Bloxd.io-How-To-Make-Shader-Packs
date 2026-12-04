# शेडर हुक

> लक्ष्य API: 5 · स्थिति: Verified

पैक **10 हुक** परिभाषित कर सकते हैं। चार रेंडर लक्ष्यों (प्रोग्राम) में से तीन — Terrain / Liquid / Model — 3 पाइपलाइन चरणों के साथ मिलते हैं, सभी वैकल्पिक (अपरिभाषित का मतलब इंजन डिफ़ॉल्ट); चौथा, Sky, एक अकेला हुक है। एक अलग `bloxdCloudTexture` हुक क्लाउड टेक्सचर को बेक करता है (वैकल्पिक)।

## 10 हुक + क्लाउड टेक्सचर हुक

| हुक | प्रोग्राम | चरण | तर्क | रिटर्न | चलने की शर्त |
|---|---|---|---|---|---|
| `bloxdTerrainVertex` | Terrain | vertex | `BloxdVertexIn` | `BloxdVertex` | केवल allow वेरिएंट (**strict में इसे परिभाषित करना ही एक त्रुटि है**) |
| `bloxdTerrainSurface` | Terrain | surface | `BloxdSurfaceIn` | `BloxdSurface` | हमेशा |
| `bloxdTerrainLight` | Terrain | light | `BloxdSurface`, `BloxdLightIn` | `BloxdLight` | हमेशा |
| `bloxdLiquidVertex` | Liquid | vertex | `BloxdVertexIn` | `BloxdVertex` | केवल allow |
| `bloxdLiquidSurface` | Liquid | surface | `BloxdSurfaceIn` | `BloxdSurface` | हमेशा |
| `bloxdLiquidLight` | Liquid | light | `BloxdSurface`, `BloxdLightIn` | `BloxdLight` | हमेशा |
| `bloxdModelVertex` | Model | vertex | `BloxdVertexIn` | `BloxdVertex` | केवल allow |
| `bloxdModelSurface` | Model | surface | `BloxdSurfaceIn` | `BloxdSurface` | हमेशा |
| `bloxdModelLight` | Model | light | `BloxdSurface`, `BloxdLightIn` | `BloxdLight` | हमेशा |
| `bloxdSkyLight` | Sky | sky | `BloxdSkyIn` | `BloxdSky` | हमेशा |
| `bloxdCloudTexture` | (क्लाउड टेक्सचर बेक) | — | `vec2i` | `f32` | क्लाउड टेक्सचर फ़ंक्शनों के उपयोग के लिए आवश्यक |

## हर प्रोग्राम क्या ड्रॉ करता है

| प्रोग्राम | ड्रॉ करता है | Liquid हुक न होने पर पानी |
|---|---|---|
| **Terrain** | पानी और ब्लॉक मॉडल के अलावा हर ब्लॉक | — |
| **Liquid** | पानी | **पानी पर कोई Terrain हुक भी नहीं चलता** (पानी अपना डिफ़ॉल्ट रूप रखता है) |
| **Model** | ब्लॉक मॉडल (स्लैब, सीढ़ियाँ, पौधे, फ़सलें, मकड़जाल), हाथ में पकड़े/गिरे/फेंके गए आइटम, प्लेयर, मॉब, NPC, कवच, कॉस्मेटिक्स | — |
| **Sky** | अर्थ स्काई (वह आकाश जो अधिकांश गेम दिखाते हैं)। स्काईबॉक्स और सूर्य, चंद्रमा व तारे **हुक नहीं होते** | — |

Liquid हुक न होने वाले पैक पानी पर **न तो Terrain और न ही Liquid हुक चलाते** (v4-युग का "terrain पानी को कवर कर लेता है" व्यवहार अब नहीं है)।

## चरणों की भूमिकाएँ

- **Vertex** — vertex की जगहें हिलाना (घास का दुलना, लहरें)। vertex एनिमेशन strict गेम में पूरा पैक बंद कर देता है, इसलिए `#ifndef BLOXD_STRICT` अनिवार्य है
- **Surface** — सामग्री का आउटपुट: `colour` / `alpha` (सशर्त) / `emission` / `enchantColour` / `overlayColour`
- **Light** — अंतिम रंग; surface के आउटपुट के साथ `BloxdLightIn` लेता है। इसकी रिटर्न वैल्यू ही स्क्रीन पर दिखने वाला रंग है
- **Sky** — `BloxdSkyIn` से गणना किया गया आकाश का रंग (नीचे देखें)

## हस्ताक्षर

टाइप बिल्कुल मेल खाने चाहिए (आर्ग्युमेंट के नाम आज़ाद हैं):

```wgsl
fn bloxdTerrainVertex(vertex: BloxdVertexIn) -> BloxdVertex {
    return bloxdDefaultVertex(vertex);
}

fn bloxdTerrainSurface(surface: BloxdSurfaceIn) -> BloxdSurface {
    return bloxdDefaultSurface(surface);
}

fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    return bloxdDefaultLight(surface, light);
}
// bloxdLiquid* / bloxdModel* take the same argument and return types

fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    return bloxdDefaultSkyLight(sky);
}

fn bloxdCloudTexture(texel: vec2i) -> f32 {
    // bake the cloud texture one texel at a time (see below)
    return 0.0;
}
```

## स्काई हुक (`bloxdSkyLight`)

अर्थ स्काई (वह आकाश जो अधिकांश गेम दिखाते हैं) बनते समय यह चलता है। डिफ़ॉल्ट अर्थ स्काई बिल्कुल वही है जो `bloxdDefaultSkyLight(sky)` लौटाता है — गेम की स्काई सेटिंग्स (`luminance` / `turbidity` / `rayleigh` / `tint`, …) से गणना करके। अपना स्काई बनाने के लिए उसी रिटर्न वैल्यू से शुरू करें और रंग को ओवरराइट कर दें।

- **हुक नहीं होते**: स्काईबॉक्स (`gloomy` / `interstellar` / `space_*`, …) और सूर्य, चंद्रमा व तारे। ये हुक के बाद बनाए जाते हैं और केवल `bloxdSetCloudCover` से ख़ाली छोड़े गए हिस्से से ही दिखते हैं
- **ओवरले**: कोहरा, फिर दिन/रात चक्र के तारे, फिर उसके सूर्य और चंद्रमा — यह सब इस हुक के बाद आकाश पर चढ़ाया जाता है (उनकी ओपैसिटी `BloxdSkyIn` में होती है)
- **रिफ़्लेक्शन के लिए स्काई**: surface / light हुक किसी भी दिशा में आकाश का रंग [`bloxdSky(direction)`](functions.md#bloxdsky) से पढ़ सकते हैं
- **रेसिपी**: [आकाश, सूर्य और चंद्र](../recipes/sky.md) — इंजन के पिंडों को `bloxdSetCloudCover` के पीछे छिपाकर विकल्प रंगना

## क्लाउड टेक्सचर हुक (`bloxdCloudTexture`)

`bloxdCloudTexel` / `bloxdCloudSignedDistance` / `bloxdCloudSignedDistanceAhead` के उपयोग के लिए आवश्यक। क्लाउड टेक्सचर 512×512 (`bloxdCloudTextureSize`) है, हर टेक्सेल के लिए एक बार, किसी भी ड्रॉ से बाहर बेक होता है (पैटर्न हिलाने के लिए जो टेक्सेल आप पढ़ते हैं उनमें ऑफ़सेट डालें; सीम न बने इसके लिए हुक को हर `bloxdCloudTextureSize` पर दोहराते बनाएँ)।

इस हुक के भीतर आप **नॉइज़ फ़ंक्शन पढ़ सकते हैं**, पर एक्सेसर (`bloxdTexel`, …), डेरिवेटिव, `discard`, पूरे फ़्रेम के लिए एक ही मान लौटाने वाले फ़ंक्शन (`bloxdEyePosition`, …) और `bloxdWorldPosition` नहीं।

इसे बेक करने और पढ़ने वाली रेसिपियाँ — क्यूमुलस, सिरस, बहाव, ज़मीन की छायाएँ — [बादल रेसिपियाँ](../recipes/clouds.md) में हैं।

## स्पेशल-फ़ंक्शन कॉल प्रतिबंध

इंजन का वैलिडेटर तय करता है कि कौन-से हुक कुछ फ़ंक्शनों तक पहुँच सकते हैं (उल्लंघन पर विशेष "reaches" डायग्नॉस्टिक्स के साथ असफलता मिलती है):

| फ़ंक्शन | कहाँ से बुलाने-योग्य | गार्ड |
|---|---|---|
| `bloxdTexel` | केवल surface / light हुक | — |
| `bloxdTextureSize` | केवल surface / light हुक | — |
| `bloxdTexelNeighbourhood` | केवल surface / light हुक | — |
| `bloxdSky` | केवल surface / light हुक (`bloxdSkyLight` को छोड़कर) | — |
| `bloxdOpaqueBehind` | surface / light हुक (liquid वेरिएंट में अर्थपूर्ण) | `#ifdef BLOXD_SCENE_DEPTH` |
| `bloxdSetCloudCover` | केवल स्काई हुक | — |

> `bloxdFragmentBlockPosition` अब प्रलेखित हेडर में नहीं है, पर इंजन इसे अब भी इंजेक्ट करता और स्वीकार करता है — देखें [फ़ंक्शन्स: bloxdFragmentBlockPosition](functions.md#bloxdfragmentblockposition)। यह इकलौता स्पेशल फ़ंक्शन था जो vertex हुकों से बुलाया जा सकता था; नए कोड में "यह कौन-सा ब्लॉक है" के लिए `flags` को तरजीह दें।

## फ़ॉलबैक और साझा करना

- अपरिभाषित हुक → वह चरण इंजन डिफ़ॉल्ट जैसा आचरण करता है (`bloxdDefaultVertex` / `bloxdDefaultSurface` / `bloxdDefaultLight` / `bloxdDefaultSkyLight`)
- **हुकों के बीच प्रोसेसिंग साझा करें** एक मॉड्यूल-स्तरीय फ़ंक्शन के ज़रिए, जिसे दोनों ओर से बुलाया जाए:

```wgsl
fn sharedSurface(s: BloxdSurfaceIn) -> BloxdSurface {
    var out = bloxdDefaultSurface(s);
    out.colour *= vec3f(1.02);
    return out;
}

fn bloxdTerrainSurface(surface: BloxdSurfaceIn) -> BloxdSurface {
    return sharedSurface(surface);
}

fn bloxdModelSurface(surface: BloxdSurfaceIn) -> BloxdSurface {
    return sharedSurface(surface);
}
```

## संबंधित

- सभी 10 हुकों वाला आधिकारिक डिफ़ॉल्ट टेम्पलेट → [शुरुआत करें: शेडर हुक](../getting-started/hooks.md)
- हर स्ट्रक्चर का हर फ़ील्ड → [इनपुट/आउटपुट स्ट्रक्चर](structures.md)
- नॉइज़ फ़ंक्शन और क्लाउड टेक्सचर रीड → [फ़ंक्शन](functions.md)
- हुक बुलाने की आंतरिकी → [इंजन इंटरनल्स: हुक इनवोकेशन](../internals/hook-invocation.md)
