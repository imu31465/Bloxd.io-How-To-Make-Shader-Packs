# Recettes de glace

> API cible : 5 · État : Analyzed (techniques extraites du pack de référence « Ultra », `preset_ultra` ; chaque bloc de code passe un validateur WGSL dans les 8 variantes — pas encore vérifié sur appareil)

Le moteur éclaire la glace comme n'importe quel bloc. Ce qu'un pack peut ajouter : un **satiné directionnel** issu du demi-vecteur, des reflets qui **s'allument pour des secondes entières, sur des texels fixes** (pas un chatoiement rampant), et un blanchiment qui fait lire la glace brillante comme de l'eau gelée pâle et dense plutôt que du plastique blanc. Le pack de référence traite la texture translucide `ice` à part et laisse `ice_brick` (un bloc opaque) avec l'éclairage ordinaire — les deux vivent dans le [catalogue de textures](../api/texture-catalog.md) sous les noms `bloxdTextureIdIce` / `bloxdTextureIdIceBrick`.

Tout ici est l'affaire du hook light du terrain : la glace est un bloc, donc ses hooks sont les hooks terrain, avec branchement sur `textureId`.

## I1. Brancher sur la texture de glace

**Effet obtenu.** Un ombrage propre à la glace pour le seul bloc de glace translucide, tout le reste intact.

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

**Contraintes.** `textureId` vaut **0 pour la plupart des faces de modèle** (textures possédées par le modèle) — les hooks de modèle ne doivent pas brancher dessus ; le hook terrain, lui, voit les ids d'atlas. `ice_brick` est une texture *différente* et délibérément pas traitée à part : elle est opaque, et des briques opaques éclairées comme de la glace brilleraient la nuit. Comparez par constante de nom, jamais par numéro ([Fonctionnement du registre de textures](../internals/texture-registry.md)).

## I2. Éclairage des faces de glace : une courbe, pas une échelle

**Effet obtenu.** Une glace qui garde son aspect vitreux, dépendant de la direction : brillante sur les faces tournées vers le soleil, mais avec une chute *plus rapide que linéaire* — une courbe de puissance sur le terme directionnel du jeu plus un ambiant mis à l'échelle.

**Principe mathématique.** Le `directional` du moteur (Lambert sommé) répond linéairement ; l'élever à une puissance < 1 (`pow(directional, 0.876)`) *relève* les milieux de plage — les faces entre « face au soleil » et « de profil » restent visibles, les faces de profil chutent toujours. La référence multiplie d'abord par une lumière de face fixe (`0.483 · directional^0.876`) pour que courbe et gain soient des réglages indépendants, et met l'ambiant à l'échelle par 1.18 pour empêcher les faces intérieures de griser.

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

**Réglage.** `packIceFaceLight` fixe la luminosité d'ensemble (0.4–0.6) ; `packIceFaceCurve` la forme de la chute — 1.0 est la réponse linéaire du jeu, plus bas (0.8–0.9) c'est plus vitreux, plus haut (1.1–1.3) plus dur comme la pierre. Ces trois nombres sont l'étalonnage du pack de référence pour *son* grade (L7 dans [Recettes d'éclairage](lighting.md)) ; re-réglez après votre propre étalonnage.

**Défaillances et remèdes.** Glace sombre à midi : votre étalonnage multiplie deux fois — appliquez l'éclairage de face *ou* le défaut du moteur, pas les deux (la référence reconstruit depuis `surface.colour`, en écartant `litColour` pour la seule glace). Le `max(directional, 1e-6)` compte : `pow` de 0 à une puissance fractionnaire est un territoire à demi indéfini que certains pilotes traitent comme 0, d'autres comme NaN.

## I3. Le satiné large

**Effet obtenu.** Un reflet doux qui parcourt la glace à mesure que vous marchez — le cousin large d'un lobe spéculaire, assez bon marché et stable pour tourner sur chaque fragment de glace.

**Principe mathématique.** L'incidence du demi-vecteur de Blinn — `dot(normal, normalize(toEye + sunDir))` — élevée à une puissance *basse* (4), filtrée trois fois : le soleil est levé (`smoothstep(0, 0.2, sun.y)`), le ciel est dégagé (`smoothstep(0.45, 0.98, skyLight)`), et (avec de vraies ombres) le fragment est hors d'ombre. Le satiné utilise la **skyLightColour du moteur** plutôt que la teinte du soleil lui-même, donc il suit le ciel que montre le jeu (ou le ciel d'un autre pack).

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

**Réglage.** `packIceSheenFocus` 2–8 : bas se lit comme un satiné, haut comme une tache. Couleur du satiné : `skyLightColour` suit le ciel ; échangez-la contre une teinte de soleil (façon `sunColour`, voir [Recettes d'eau W6](water.md)) si vous voulez une glace aux soirs dorés.

## I4. Reflets stables par texel monde

**Effet obtenu.** La pièce maîtresse : des scintillements qui appartiennent à la *glace* — chaque reflet vit sur un texel fixe, s'allume pleinement un instant toutes les 5–10 secondes, puis se repose. Le champ scintille ; aucun pixel ne rampe.

**Principe mathématique.** Quatre idées, toutes issues du même hash 3D.

1. **Une identité de texel stable dans le monde** — `floor(position·8 − normal·0.5)` est le texel juste à l'intérieur de la face ; `+ renderOffset·8` le passe en coordonnées monde pour que le même cristal de glace garde les mêmes valeurs aléatoires d'où que vous vous teniez. (Le biais `− normal·0.5` empêche les pixels de bord de basculer entre les hashs de deux texels — voir [Recettes d'eau W8](water.md).)
2. **Une évaluation par texel entier** — la brillance est évaluée **au centre du texel**, pas à la position du fragment. Le texel entier fait alors face à la lumière, ou pas, d'un seul tenant : c'est la différence entre des « texels qui reflètent » et un chatoiement par pixel.
3. **Une sélection éparse** — `random.z >= 1 − share·highlight` : seule une part des texels *à l'intérieur de la brillance* est candidate, donc le chemin de réflexion du soleil scintille densément et le reste de la glace reste calme.
4. **Un clignotement à rapport cyclique** — un cycle horaire à enroulement sûr (`hourCycle`, [Boîte à outils mathématiques](math.md)) avec une période (5–10 s) et une phase aléatoires *par texel* ; le reflet est allumé pendant une part fixe de son cycle. Et la quantité de blancheur est une *quatrième* valeur aléatoire — hashée depuis un texel bien au-dessus (`texel + (0, 1048576, 0)`) pour être indépendante des trois premières sans avoir à concevoir un autre hash.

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

**Réglage.** `packIceGlintShare` 0.2–0.5 avec `packIceGlintOn` 0.1–0.25 : plus de texels allumés plus longtemps, ou moins mais plus brillants — la seconde option se lit plus froide. L'étalement de cycle `360 + random·360` donne des périodes de 5–10 s ; élargissez pour une glace plus nonchalante. Le décalage `1048576` peut être n'importe quel entier distinct — voir [cellules salées](math.md) ; la cellule lointaine n'est qu'une ceinture de sécurité.

**Défaillances et remèdes.**
- **Les reflets rampent avec la caméra** — vous avez hashé des texels de rendu sans `bloxdRenderOffset()·8`.
- **Les reflets chatoîtent à l'intérieur d'un texel** — vous avez évalué `facing` au fragment au lieu du centre du texel.
- **Tous les texels clignotent en synchronie** — vous avez partagé un seul cycle ; la période et la phase doivent toutes deux venir du hash du texel lui-même.
- **Des reflets sous les toits / la nuit** — les portes `shown` (hauteur du soleil, skyLight, ombre) manquent.
- **Toute la brillance s'allume au lieu de scintiller** — `picked` est toujours vrai : la part multiplie la *brillance* (`share·highlight`), donc les candidats n'existent pour l'essentiel qu'à l'intérieur.

**Performance.** Un PCG3D (plus un second pour la blancheur, seulement sur les texels `on`) et un `pow` par fragment de glace. Pas gratuit, mais borné : coupez-le au-delà de la distance de vue, et souvenez-vous que `textureId == ice` exclut déjà la plupart du monde.

## I5. Reflets préservant l'AO et blanchiment des zones claires

**Effet obtenu.** Deux problèmes d'intégration résolus : des reflets qui *s'éteignent dans les coins* au lieu de les éclairer (préservant l'occlusion ambiante), et une glace brillante qui vire **pâle et désaturée** — comme de la neige tassée — au lieu d'être écrêtée en plastique blanc.

**Principe mathématique.** L'occlusion ambiante vit dans `surface.colour` (c'est texture × teinte × AO). Les texels de glace sont quasi blancs (pic 0.97–1) *avant* l'AO, donc l'AO se voit comme un pic réduit — c'est-à-dire : mettre à l'échelle la couleur du reflet par le canal pic du texel lui-même (`peak(colour)`), avec une courbe de puissance sur le terme directionnel de la face pour plus de profondeur, préserve l'occlusion. Blanchiment : jugez « comme il ferait clair ici dehors, de jour » en rééclairant avec `skyLight = 1` (le jugement est ainsi le même dans les grottes et la nuit), puis `smoothstep` d'une plage de luminosité vers un mélange vers `vec3f(peak)` — gris au sens de *canaux égaux*, qui se lit pâle, pas saturé-jusqu'au-blanc.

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

(La référence applique sa propre chaîne `faceShade`/`grade` entre les étapes 3 et 4 — l'intégration complète, avec ombres et étalonnage, est dans [Recettes d'éclairage](lighting.md) ; le bloc ci-dessus est l'essence propre à la glace, autonome.)

**Réglage.** `packIcePaleFrom/To` encadre « brillant mais pas écrêté » — 0.9→1.05 blanchit seulement les texels quasi blancs ; 0.5→0.8 blanchit la moitié du bloc (de la gadoue). `packIcePale` est la quantité de mélange : 0.3 subtil, 0.7 est un champ de neige. `packIceGlintCurve` 0.6–0.9 : à quel point les coins engloutissent les reflets.

**Défaillances et remèdes.**
- **De la glace comme du plastique blanc** — vous avez écrêté ou mis les RGB à l'échelle uniformément ; le remède *est* le `mix` vers `vec3f(peak)` : des canaux égaux, jamais au-delà du pic d'origine.
- **Les reflets allument les coins sombres** — la mise à l'échelle `faceLit` manque, ou est calculée depuis l'`ambient` (plat) au lieu du `directional` (dépendant de la face).
- **Le blanchiment clignote au fil du jour** — le jugement de luminosité doit être *dehors, de jour, par construction* (l'astuce `skyLight = 1`), pas lu sur la lumière en direct.

## Notes de performance

- Tous les coûts par fragment sont des hashs et des `pow` — aucune lecture de texture. Les parties lourdes (le hash de reflet) ne tournent que sur les faces `textureId == ice`.
- Le second hash (`whiteness`) ne tourne que quand un reflet est `on` — gardez-le à l'intérieur de la sortie anticipée.
- Le rééclairage du blanchiment (`outdoors`) réutilise la même structure `light` ; c'est de l'arithmétique, pas un appel d'API.

## Voir aussi

- [Recettes d'éclairage](lighting.md) — la chaîne d'ombrage de faces et d'étalonnage où la glace se branche
- [Recettes d'eau](water.md) — des reflets stables par texel sur l'eau, la même famille de hashs
- [Boîte à outils mathématiques](math.md) — `pack_hashCell` (PCG3D), `hourCycle`, `peak`
- [Fonctionnement du registre de textures](../internals/texture-registry.md) — des constantes de texture nommées
