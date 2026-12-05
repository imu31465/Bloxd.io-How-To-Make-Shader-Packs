# Éclairage

> API cible : 5 · État : Verified (porté à l'API actuelle — revérification sur appareil recommandée)
## Courbe en S de contraste

```wgsl
fn pack_scurve(c: vec3f, strength: f32) -> vec3f {
    let c01 = clamp(c, vec3f(0.0), vec3f(1.0));
    return mix(c01, c01 * c01 * (vec3f(3.0) - 2.0 * c01), strength);
}
```

## Brume de distance (brouillard maison)

```wgsl
fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    let dist = distance(bloxdEyePosition(), l.position);
    // add 0..0.35 of custom fog from 64 to 192 blocks
    let haze = clamp((dist - 64.0) / 128.0, 0.0, 1.0) * 0.35;
    out.colour = mix(out.colour, l.fogColour, haze);
    return out;
}
```

## Nuit : lumière bleutée et protection des lampes

```wgsl
fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    if (bloxdLit()) {
        let sky = clamp(l.skyLight, 0.0, 1.0);
        out.colour = mix(out.colour, out.colour * vec3f(0.55, 0.68, 1.0), sky * 0.55);
        let blockAmt = max(l.blockLight.r, max(l.blockLight.g, l.blockLight.b));
        out.colour += vec3f(1.0, 0.72, 0.38) * blockAmt * 0.30;
}
    return out;
}
```

## Assombrir les grottes

```wgsl
fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    if (bloxdLit()) {
        let sky = clamp(l.skyLight, 0.0, 1.0);
        let underground = 1.0 - sky;
        out.colour *= mix(1.0, 0.35, underground * underground);
}
    return out;
}
```

> `skyLight` arrive post-lift (section 10) : l'occlusion légère (p. ex. sous les arbres : brut 0.87 → lifté 0.97) s'assombrit à peine avec cette méthode. Cela fonctionne pour les grottes (brut 0). Pour accentuer « l'ombre des arbres », utilisez la méthode d'inversion du lift + coupe par seuil de R9.12.

## Ambiance nocturne bleutée

> Dans cette API, `bloxdSunDirection()` vaut zéro quand le ciel n'a pas de soleil. Ce qui suit n'est pas un clair de lune directionnel, juste un faible ambiant bleu ajouté quand le ciel est sombre. La direction de la lune elle-même est disponible via `-bloxdSunDirection()` (mondes à cycle jour/nuit uniquement — [Le soleil et la lune](../internals/sun-and-moon.md)).

```wgsl
fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    if (bloxdLit()) {
        let sunPresent = smoothstep(0.0, 0.5, length(bloxdSunDirection()));
        let night = 1.0 - sunPresent;
        let sky = clamp(l.skyLight, 0.0, 1.0);
        let upward = clamp(l.normal.y, 0.0, 1.0);
        out.colour += vec3f(0.025, 0.04, 0.075) * night * sky * upward;
}
    return out;
}
```

## Chaleur de couchant (teinte par hauteur du soleil)

```wgsl
fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    let sunLen = length(bloxdSunDirection());
    if (sunLen > 0.5) {
        let sunDir = bloxdSunDirection() / sunLen;
        let lowness = clamp(1.0 - sunDir.y, 0.0, 1.0);   // 1 at horizon / 0 overhead
        let sunset = lowness * lowness;
        out.colour = mix(out.colour, out.colour * vec3f(1.12, 0.88, 0.72), sunset * 0.55);
    }
    return out;
}
```

## Remplacer la sortie du moteur

```wgsl
fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    if (bloxdLit()) {
        // NOTE: direct BloxdLight(...) construction is prohibited; rewrite colour from default
        var out = bloxdDefaultLight(s, l);
        let sky = clamp(l.skyLight, 0.0, 1.0);
        let block = max(l.blockLight.r, max(l.blockLight.g, l.blockLight.b));
        let level = clamp(sky * 0.7 + block, 0.0, 1.0);
        // discard engineColour (the engine lighting result) and use "base color × self-computed brightness"
        var col = clamp(s.colour, vec3f(0.0), vec3f(1.0)) * level;
        col = mix(l.fogColour, col, (1.0 - l.fogAlpha));   // discarded engineColour, so fog redo is required
        out.colour = col + s.emission * (1.0 - l.fogAlpha);   // add emission yourself too (required)
        return out;
} else {
        return bloxdDefaultLight(s, l);
}
}
```

## L'architecture d'éclairage intégrée

Les recettes ci-dessus sont des effets isolés. Le hook light d'un pack de réalisme est un **pipeline** — la lumière du jeu en entrée, une couleur étalonnée en sortie — et l'ordre de ses étages est là où se cache l'essentiel de la qualité. Cette section documente le pipeline du pack de référence étage par étage ; chaque étage est une petite pièce remplaçable, et les nombres sont l'étalonnage de ce pack (à re-régler, pas à hériter).

Le pipeline, dans l'ordre où le code s'exécute :

1. **`lighting()`** — re-peser la lumière du jeu : jour/nuit, ombres, lumière de bloc, teintes grotte/lune → une couleur de lumière `world`
2. **`faceShade()`** — reconstruire l'ombrage par face du jeu (remplissage, contraste, teintes d'extérieur)
3. **`litColour()`** — albedo × ombrage de face × lumière monde, overlays et enchantements mélangés
4. **`grade()`** — relèvement des tons moyens, saturation/vibrance, saturation des hautes lumières, ton sombre, écrêtage doux
5. **`spillAndFog()`** — coulée de couleur de la lumière de bloc de jour, puis le brouillard du jeu, en dernier

### L1. Jour et nuit sans soleil

`bloxdSunDirection()` vaut zéro dans les mondes dont le ciel n'en a pas — un test d'élévation du soleil les appellerait « minuit » pour toujours. La *couleur* du ciel en sait plus : `luma(skyLightColour)` est brillante le jour, sombre la nuit, dans tous les mondes :

```wgsl
fn pack_luma709(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }

// 1 by day or with lighting off, 0 at night — from the sky's colour.
fn pack_daylight(light: BloxdLightIn) -> f32 {
    return smoothstep(0.35, 0.85, pack_luma709(light.skyLightColour));
}

fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    if (bloxdLit()) {
        out.colour *= mix(vec3f(0.72, 0.78, 1.0), vec3f(1.0), pack_daylight(l));
    }
    return out;
}
```

Pour les effets qui veulent la hauteur du *soleil* (coloration de l'heure dorée), testez la direction — mais gardez les deux notions séparées : les mondes sans soleil ont quand même un jour et une nuit ([Le soleil et la lune](../internals/sun-and-moon.md)). La règle de décision complète — quels effets prennent quel signal, et pourquoi les effets du monde miroir ignorent sciemment celui-ci — est dans [Recettes d'eau W6](water.md).

### L2. De vraies ombres qui gardent l'ombrage de faces du jeu

`bloxdShadow()` est l'atteinte soleil/lune de 0 à 1, mais elle **s'estompe aussi quand la face se détourne de la lumière** — multipliez votre couleur directement par elle et vous assombrissez deux fois des faces déjà sombres. La référence divise de retour cette composante d'orientation, ne gardant que l'ombre géométrique, et mélange selon la confiance dans le signal d'orientation :

```wgsl
// How much of the sun or moon reaches the fragment past what's in its way,
// with bloxdShadow's face-turn fade divided back out.
fn pack_sunReaching(light: BloxdLightIn) -> f32 {
    let toLight = -bloxdShadowDirection();
    let towards = dot(normalize(light.normal), toLight);
    let risen = smoothstep(0.0, 0.1, toLight.y);
    let facing = risen * smoothstep(0.0, 0.5, towards);
    let unshadowed = saturate(bloxdShadow() / max(facing, 1e-3));
    return mix(1.0, unshadowed, smoothstep(0.0, 0.25, facing));
}

const packShadowStrength = 0.5;   // 0 none, 1 full
const packShadeColour = vec3f(0.56, 0.62, 0.78) / (vec3f(1.0, 0.88, 0.68) * 1.25);

fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    if (bloxdLit()) {
        let shade = (1.0 - pack_sunReaching(l)) * packShadowStrength;
        out.colour *= mix(vec3f(1.0), packShadeColour, shade);
    }
    return out;
}
```

Le `mix(1.0, unshadowed, smoothstep(0.0, 0.25, facing))` est la clause d'honnêteté : là où la face fait à peine face à la lumière (ou que la lumière est à l'horizon), la division est du bruit, donc le fragment compte comme éclairé. `packShadeColour` est délibérément bleuté et pré-divisé par la teinte du soleil pour que la *couleur* de l'ombre reste constante quand le soleil se réchauffe.

**Sans `bloxdShadow()`** (anciennes versions, ou un seul chemin de code pour tout) : la solution de repli par voxel de ciel — décodez le `skyLight` lifté de retour vers son niveau 0–15 et ombragez sous tout ce qui est au-dessus :

```wgsl
// The sky light level, 0-15, from the lifted value the hooks receive:
// the game's lift is y = 1 - (1 - x/(3 - 2x))^3; this runs it backwards.
fn pack_skyLevel(skyLight: f32) -> f32 {
    let curved = max(1.0 - clamp(skyLight, 0.0, 1.0), 0.0);
    let base = 1.0 - pow(curved, 1.0 / 3.0);
    return 45.0 * base / max(1.0 + 2.0 * base, 0.0001);
}

const packFakeShadowStrength = 0.4;

// Shade under anything overhead: full from sky light level 14 down, none at 15.
fn pack_shadeUnderCover(light: BloxdLightIn) -> f32 {
    let sky = light.skyLight;
    if (sky >= 1.0) {
        return 0.0;
    }
    var covered = 1.0;
    if (sky > 0.99) {   // sky light 0.99 is level 13.7
        covered = 1.0 - smoothstep(14.0, 15.0, pack_skyLevel(sky));
    }
    return covered * smoothstep(0.0, 0.35, sky) * packFakeShadowStrength;
}
```

Traitement complet de la courbe de lift et de la variante à coupe par seuil : [R9.12](realism.md) et [Ombres](../guides/shadows.md).

### L3. Torches chaudes, balises froides, portées plus loin

`blockLight` arrive en RGB (la lumière colorée du moteur — torches chaudes, balises cyan). Le traitement de la référence, au-delà de la teinte de R9.1 : détecter la lumière **chaude** (rouge sur bleu) et **froide** (bleu sur les deux), teinter la lumière chaude vers la couleur de torche par un facteur `warmth`, *blanchir et éclaircir* la lumière froide pour que les balises cyan ne paraissent pas faibles, et étirer la **portée** de chaque lumière — `1 − (1 − strength)^reach` re-éclaircit le dégradé de mi-portée sans pousser au-delà de 1 à la source :

```wgsl
fn pack_peak(c: vec3f) -> f32 { return max(c.r, max(c.g, c.b)); }

const packBlockLightReach = 1.2;             // above 1, light carries further
const packTorchTint = vec3f(1.23, 1.03, 0.76);
const packCoolWhiten = 0.4;                  // blue light turns this far white
const packCoolGain = 1.1;                    // and this much brighter
const packHeldWarmth = 0.6;                  // share of the tint held light takes

fn pack_tintedBlockLight(raw: vec3f, warmth: f32) -> vec3f {
    let strength = min(pack_peak(raw), 1.0);
    if (strength <= 0.0) {
        return vec3f(0.0);
    }
    let invStrength = 1.0 / strength;
    let blue = saturate((raw.b - max(raw.r, raw.g)) * invStrength * 3.0);
    let warm = saturate((raw.r - raw.b) * invStrength * 4.0) * warmth;
    let reached = (1.0 - pow(1.0 - strength, packBlockLightReach)) * invStrength;
    let gain = 1.0 + blue * (packCoolGain - 1.0);
    let whitened = mix(raw, vec3f(strength), blue * packCoolWhiten) * gain;
    return whitened * mix(vec3f(1.0), packTorchTint, warm) * reached;
}

fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    if (bloxdLit()) {
        // The brighter of block and held light, per channel.
        let block = max(pack_tintedBlockLight(l.blockLight, 1.0),
            pack_tintedBlockLight(l.heldLight, packHeldWarmth));
        out.colour += block * 0.5;
    }
    return out;
}
```

La lumière blanche (canaux égaux) passe intacte ; ce sont les détecteurs de différence de canaux qui empêchent les couleurs *saturées* de se teinter deux fois. Un `warmth` plus bas pour la lumière tenue, parce qu'une torche à la main qui éclaire son porteur en rouge chaud se lit comme un coup de soleil.

### L4. Toute la lumière dans une seule structure

Le moteur compose la lumière par `max` (jamais de somme — voir [Intérieurs de l'éclairage](../internals/lighting-internals.md)), donc un pack qui veut que la lumière de bloc *remplisse* ce que la lumière de ciel laisse sombre doit bâtir sa propre composition. Celle de la référence : lumière de ciel teintée par les ombres ; la nuit, teinte et gain de la lune ; dans les grottes, ambiant teinté et lifté ; et le sombre que *ni* la lumière de ciel *ni* la lumière de bloc ne remplissent, c'est ce que la lumière finale soustrait en retour :

```wgsl
fn pack_luma709(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }
fn pack_peak(c: vec3f) -> f32 { return max(c.r, max(c.g, c.b)); }
// (plus pack_sunReaching / pack_shadeUnderCover from L2, pack_tintedBlockLight
//  from L3)

const packMoonTint = vec3f(0.86, 0.96, 1.28);
const packMoonGain = 1.15;
const packCaveTint = vec3f(0.98, 0.99, 1.05);
const packCaveLift = 1.23;
const packShadowStrength = 0.5;
const packShadeColour = vec3f(0.56, 0.62, 0.78) / (vec3f(1.0, 0.88, 0.68) * 1.25);

// Everything the hooks re-derive from the game's light, once.
struct PackLighting {
    day: f32,     // pack_daylight()
    sunlit: f32,  // pack_sunReaching(), 1 without shadows
    block: vec3f, // block + held light, tinted
    world: vec3f, // all light reaching the fragment, before face shading
}

fn pack_lighting(light: BloxdLightIn) -> PackLighting {
    let day = smoothstep(0.35, 0.85, pack_luma709(light.skyLightColour));
    let sunlit = 1.0;   // pack_sunReaching(light) with real shadows
    let shade = 0.0;    // (1.0 - sunlit) * packShadowStrength
    let block = vec3f(0.0);   // L3's tinted block light
    let shadowed = mix(vec3f(1.0), packShadeColour, shade);
    if (!bloxdLit()) {
        return PackLighting(day, sunlit, block, shadowed);
    }
    let cave = 1.0 - smoothstep(0.05, 0.5, light.skyLight);
    let ambient = light.ambientLightColour
        * mix(vec3f(1.0), packCaveTint * packCaveLift, cave);
    let night = mix(packMoonTint * packMoonGain, vec3f(1.0), day);
    let sky = mix(ambient, light.skyLightColour * night * shadowed,
        light.skyLight);
    // Block light fills what sky light leaves dark, up to 1.
    let withBlock = ambient + block * max(vec3f(1.0) - ambient, vec3f(0.0));
    let dark = (vec3f(1.0) - min(sky, vec3f(1.0)))
        * (vec3f(1.0) - min(withBlock, vec3f(1.0)));
    return PackLighting(day, sunlit, block, vec3f(1.0) - dark);
}

fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    let lit = pack_lighting(l);
    out.colour = s.colour * lit.world;
    out.colour = bloxdApplyFog(out.colour, l);
    return out;
}
```

(Des bouts de code remplacent les pièces L2/L3 pour que le bloc compile seul ; dans le pack assemblé, les vraies fonctions les remplissent.) Le geste clé est dans les deux dernières lignes : au lieu de `max(sky, block)` (la règle du moteur — une lumière gagne), sombre = ce qui reste après *les deux*, donc une torche dans une grotte éclaircit ce que le ciel a manqué sans jamais dépasser ce que l'ambiant avait déjà donné.

### L5. L'ombrage de faces reconstruit

L'ombrage de faces du moteur — `ambient + directional × diffuse + emissive`, saturé — est un remplissage ambiant plat plus du Lambert. La référence le remodelle : moins de remplissage, plus de contraste, et (dehors, le jour) une teinte chaude sur les faces où la lumière se pose et une teinte froide sur les autres :

```wgsl
const packAmbientScale = 0.95;               // share of ambient light kept
const packFaceContrast = 1.15;               // unlit faces this times as dark
const packLitTint = vec3f(1.0, 1.0, 0.98);   // outdoors by day, lit faces
const packShadeTint = vec3f(0.92, 0.96, 1.12); // and faces turned away

fn pack_faceShade(light: BloxdLightIn, day: f32) -> vec3f {
    let fill = light.ambient * packAmbientScale;
    let base = saturate(fill + light.directional * light.diffuse
        + light.emissive);
    let shaded = max(vec3f(1.0) - (vec3f(1.0) - base) * packFaceContrast,
        vec3f(0.0));
    let open = smoothstep(0.5, 0.95, light.skyLight);
    let outdoors = day * open * (1.0 - saturate(max(light.emissive.r,
        max(light.emissive.g, light.emissive.b))));
    let directLit = smoothstep(0.15, 0.85, light.directional);
    let tint = mix(packShadeTint, packLitTint, directLit);
    return shaded * mix(vec3f(1.0), tint, outdoors);
}

fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    if (bloxdLit()) {
        let day = smoothstep(0.35, 0.85,
            dot(l.skyLightColour, vec3f(0.2126, 0.7152, 0.0722)));
        out.colour = s.colour * pack_faceShade(l, day);
        out.colour = bloxdApplyFog(out.colour, l);
    }
    return out;
}
```

`packFaceContrast` > 1 assombrit le bout *non éclairé* (la forme `1 − x` fait qu'il ne fait qu'assombrir, jamais éclaircir) ; les faces lumineuses (`emissive` — torches, modèles full-bright) sont exclues de la teinte d'extérieur pour qu'elles ne brillent pas *plus* à midi. `litColour` mélange ensuite les couleurs d'overlay et d'enchantement autour de cette base (voir [Structures](../api/structures.md)) ; l'ordre exact de la référence est overlay → shade → enchant.

### L6. L'étalonnage : relèvement, vibrance, saturation des hautes lumières, ton sombre, écrêtage doux

Une seule transformation de couleur pour tout le pack, appliquée après l'éclairage et avant le brouillard. Cinq gestes dans l'ordre, chacun avec sa raison :

```wgsl
fn pack_luma709(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }
fn pack_peak(c: vec3f) -> f32 { return max(c.r, max(c.g, c.b)); }

// Mid-tones lifted, black and white untouched: 4·k·x²(1-x)² peaks at x=0.5.
fn pack_midLift(x: f32, k: f32) -> f32 {
    return x + 4.0 * k * x * x * (1.0 - x) * (1.0 - x);
}
fn pack_softClip(colour: vec3f, knee: f32) -> vec3f {
    let top = pack_peak(colour);
    if (top <= knee) {
        return colour;
    }
    let room = 1.0 - knee;
    let squeezed = knee + room * (1.0 - 1.0 / (1.0 + (top - knee) / room));
    return colour * (squeezed / top);
}

const packSaturation = 1.18;         // by day
const packNightSaturation = 1.28;    // and at night
const packVibrance = 0.12;           // extra, for dull colours only
const packBrightSaturation = 1.07;   // at most, for already-bright colours
const packMidLiftAmount = 0.16;      // midtone lift strength
const packKnee = 0.94;               // channels ease to 1 above this
const packDarkTone = vec3f(0.96, 0.99, 1.05); // dark colours times this

fn pack_grade(colour: vec3f, day: f32) -> vec3f {
    // 1. Saturation by day/night, around luminance.
    let saturation = mix(packNightSaturation, packSaturation, day);
    let luminance = max(pack_luma709(colour), 1e-4);
    // 2. Midtone lift: scale the colour so its luminance is the lifted value.
    let x = min(luminance, 1.0);
    let lifted = pack_midLift(x, packMidLiftAmount);
    let raised = colour * (lifted / luminance);
    // 3. Vibrance: dull colours (small channel spread) saturate more.
    let top = pack_peak(raised);
    let spread = top - min(min(raised.r, raised.g), raised.b);
    let dull = 1.0 - saturate(spread * 2.5);
    let amount = max(saturation + packVibrance * dull, 1.0);
    let aroundLuma = vec3f(lifted) + (raised - vec3f(lifted)) * amount;
    // 4. Bright saturation around the *peak* (not luminance) so no channel
    //    passes 1: sand and snow desaturate less than the luma rule allows.
    let bright = max(min(amount, packBrightSaturation), 1.0);
    let aroundPeak = vec3f(top) - (vec3f(top) - raised) * bright;
    let blend = smoothstep(0.6, 0.9, top);
    let saturated = max(mix(aroundLuma, aroundPeak, blend), vec3f(0.0));
    // 5. Dark tone tint, then soft clip at the knee.
    let brightness = smoothstep(0.05, 0.75, pack_luma709(saturated));
    let tone = mix(packDarkTone, vec3f(1.0), brightness);
    return pack_softClip(saturated * tone, packKnee);
}

fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    if (bloxdLit()) {
        let day = smoothstep(0.35, 0.85,
            dot(l.skyLightColour, vec3f(0.2126, 0.7152, 0.0722)));
        out.colour = pack_grade(out.colour, day);
    }
    return out;
}
```

Pourquoi chaque geste existe : le **relèvement des tons moyens** (`4k·x²(1−x)²`, zéro aux deux bouts) sort le terrain de la boue sans toucher au blanc du ciel ni au noir des grottes ; la **vibrance** mesure la *terneur* par l'étalement des canaux, donc la pierre grise sature et les fleurs saturées non ; la **saturation des hautes lumières autour du pic** est la règle anti-écrêtage — écarter les canaux *autour du canal maximal* ne peut pas créer un canal au-dessus, donc sable et neige s'approfondissent sans coup de blanc ; le **ton sombre** ne teinte que le bout sombre (les ombres nocturnes virent légèrement au bleu) ; l'**écrêtage doux** (de la [Boîte à outils mathématiques](math.md)) remplace le clamp dur pour que les reflets montent vers le blanc au lieu de couper en couleur plate.

### L7. Coulée de lumière de bloc de jour

En plein jour, la lumière de bloc n'a plus de place pour *éclaircir* quoi que ce soit — sa contribution est une couleur, pas une lumière. La référence en tire parti : près d'une torche à midi, les couleurs cèdent un peu vers la couleur de la torche, au plus fort à la source et décroissant avec la lumière de bloc propre au jeu :

```wgsl
fn pack_peak(c: vec3f) -> f32 { return max(c.r, max(c.g, c.b)); }
// (pack_tintedBlockLight from L3 supplies `lit.block`)

const packSpill = 0.2;        // by day, colours turn this far towards block light
const packSpillFocus = 4.0;   // falling off by this power of the game's light

fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    if (bloxdLit()) {
        let day = smoothstep(0.35, 0.85,
            dot(l.skyLightColour, vec3f(0.2126, 0.7152, 0.0722)));
        let raw = max(l.blockLight, l.heldLight);
        let near = pow(min(pack_peak(raw), 1.0), packSpillFocus);
        let spill = packSpill * near * l.skyLight * day;
        if (spill > 0.0) {
            let torch = vec3f(1.23, 1.03, 0.76);
            let towards = torch / pack_peak(torch);
            out.colour = mix(out.colour, towards, spill);
        }
    }
    return out;
}
```

Filtrez sur `skyLight × day` — une torche dans une grotte à minuit doit *éclairer*, pas *teinter* (le travail de L4). Et notez ce que ce n'est pas : ce n'est pas du bloom ; il n'y a aucun voisinage d'écran à échantillonner. Cela se lit comme de la *chaleur colorée autour de la flamme*.

### L8. L'ordre où le code s'exécute (et où va le brouillard)

Le pipeline assemblé, un hook, dans l'ordre — avec les cas spéciaux eau/glace qui se branchent *à l'intérieur* plutôt que de le remplacer :

```text
bloxdTerrainLight / bloxdModelLight
  ├─ lighting(light)              L4 : day, sunlit, block, world
  ├─ [glace ? iceColour(...)      Recettes de glace : sa propre courbe de faces,
  │    else solidColour(...)]     puis le même étalonnage ci-dessous
  │     ├─ faceShade(light, day)  L5
  │     ├─ litColour(...)         albedo × shade × world, overlay/enchant
  │     └─ grade(colour, day)     L6
  └─ spillAndFog(colour, light)   coulée de L7, puis bloxdApplyFog — en dernier
```

Deux règles qui méritent qu'on les répète : l'**étalonnage précède le brouillard** (la couleur du brouillard est celle du jeu, pas la vôtre à étalonner) et **`bloxdApplyFog` est toujours le dernier appel** dans un hook light qui remplace la couleur du moteur — sa valeur de retour est ce qui va à l'écran. La référence sort aussi plus tôt là où `fogAlpha ≥ 0.98` (le brouillard a gagné ; rien de ce que vous calculez n'est visible) — un gain gratuit à l'horizon.

### L9. Notes de performance pour le pipeline

- `lighting()` est calculé **une fois par fragment** et partagé par tous ses consommateurs — la structure `PackLighting` est le mémo. Glace, eau et terrain appellent tous la même fonction ; aucun ne redérive jour/nuit.
- L'étalonnage, c'est ~2 produits scalaires de luma, quelques `pow` et un `softClip` — assez bon marché pour chaque fragment, mais c'est *chaque* fragment : gardez les exposants des `pow` en constantes pour que les pilotes les replient.
- Les ombres (`bloxdShadow()`) coûtent une lecture de texture ; la référence la lit une fois par fragment dans `lighting()`, jamais par effet.
- Saturation nocturne, vibrance et relèvement des tons moyens sont de l'arithmétique pure — l'étalonnage « à l'air cher » est la partie la moins chère du pipeline.

## Voir aussi

- [Ombres](../guides/shadows.md) — la vraie API d'ombres et la solution par voxel de ciel, de bout en bout
- [Réalisme](realism.md) — R9.1 (chaud×froid), R9.12 (ombres par seuil), R9.10 (brouillard), R9.11 (bases de l'étalonnage)
- [Recettes de glace](ice.md) — un matériau qui branche son propre éclairage de faces dans ce pipeline
- [Recettes d'eau](water.md) — la branche liquide du même pipeline
- [Intérieurs de l'éclairage](../internals/lighting-internals.md) — ce que fait la composition du moteur (et pourquoi un pack la reconstruit)
