# Recettes de nuages

> API cible : 5 · État : Analyzed (rédigé contre l'en-tête v5 ; chaque bloc de code passe un validateur WGSL dans les 8 variantes et a été rendu dans un environnement WebGPU hors ligne — pas encore vérifié sur appareil)

Le moteur ne dessine pas de nuages. Il vous donne une **texture de nuages de 512×512** que votre pack précalcule une fois, trois fonctions pour la relire, et `bloxdSetCloudCover` pour cacher le soleil, la lune et les étoiles natifs derrière ce que vous peignez. Des nuages réalistes sont alors l'affaire exclusive de votre hook Sky — cette page est le mode d'emploi, du premier nuage lisible à un ciel complet qui dérive, ombré et porteur d'ombres.

## Comment les pièces s'emboîtent

| Pièce | Ce qu'elle fait | Règles |
|---|---|---|
| hook `bloxdCloudTexture` | précalcule la texture, un `f32` par texel, `> 0` = « nuage » | s'exécute une fois par texel hors de tout dessin : bruit oui ; accesseurs, dérivées, `discard`, fonctions d'image (`bloxdSeconds`, …) et `bloxdWorldPosition` non |
| `bloxdCloudTexel(texel)` | lit la valeur précalculée (enroule tous les 512) | nécessite le hook de précalcul ; appelable partout où le pack s'exécute |
| `bloxdCloudSignedDistance(texel)` | distance de Chebyshev signée, en texels, jusqu'au texel le plus proche de l'autre sorte : −1…−16 dans le nuage, +1…+16 dehors, ±1 en travers d'un bord | une lecture ; « 0 signifie que le moteur n'a pas pu la calculer » |
| `bloxdCloudSignedDistanceAhead(texel, direction)` | la même en ne comptant que les texels devant — une marche dans cette direction peut sauter ses `abs(r) − 1` prochains pas | pour les marches à travers la texture |
| `bloxdSetCloudCover(cover)` | par pixel de ciel : quelle part est « couverte » (0 dégagé, 1 couvert) ; les étoiles, le soleil et la lune ne se montrent que par la part laissée dégagée | hook Sky uniquement ; le dernier appel compte |

Le schéma qui donne sa cohérence à tout : **un champ, trois endroits.**

1. **Le précalcul** fait passer le champ au seuil dans la texture — sa distance signée, c'est ce que le moteur précalcule pour vous.
2. **Le hook Sky** peint les nuages, en lisant la texture (et, pour des bords lisses, en réévaluant le même bruit en continu — il est déterministe).
3. **Les hooks light** lisent la même texture avec la même correspondance monde→texel, si bien que les ombres du terrain tombent exactement sous les nuages.

Comme le précalcul n'a lieu qu'une fois (au chargement du pack ou quand son code change), tout mouvement — vent, métamorphose — vient d'*où vous lisez*, jamais d'un nouveau précalcul.

> Les recettes de soleil/lune/étoiles et le mécanisme de couverture sont expliqués dans [Recettes de ciel, soleil et lune](sky.md) ; cette page utilise `bloxdSetCloudCover` pour faire cacher les corps natifs derrière les nuages.

## C1. Nuages de base

Le minimum qui se lit encore comme des « nuages » : un appel de bruit périodique précalculé dans la texture, peint sur une couche plane au-dessus de la caméra, assez opaque pour y cacher le soleil natif.

```wgsl
// --- le précalcul : bruit périodique à seuil -----------------------------
// Le bruit de gradient 2D périodique se pave exactement chaque période ;
// avec p mis à l'échelle pour qu'une période couvre 512 texels, la texture
// est sans couture.
fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let p = vec2f(texel) * (16.0 / 512.0);          // 16 cellules de bruit à travers la texture
    let n = bloxdGradientNoise2dPeriodic(p, vec2f(16.0), vec2i(0, 0));
    return select(-1.0, 1.0, n.x > 0.60);
}

// --- le ciel : peindre le motif sur une couche plane ---------------------
const packCloudHeight = 192.0;   // Y monde de la couche
const packCloudScale = 8.0;      // blocs par texel (le motif se répète tous les 4096 blocs)

fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    // Seulement là où la couche est au-dessus de la caméra et devant nous.
    if (sky.direction.y > 0.02) {
        let cam = bloxdWorldPosition(bloxdEyePosition());
        let t = (packCloudHeight - cam.y) / sky.direction.y;
        let hit = cam.xz + sky.direction.xz * t;
        let texel = vec2i(hit / packCloudScale);
        if (bloxdCloudTexel(texel) > 0.0) {
            // Assez opaque pour y cacher le soleil, la lune et les étoiles natifs.
            bloxdSetCloudCover(0.95);
            out.colour = vec3f(0.97, 0.97, 0.99);
        }
    }
    return out;
}
```

Deux choses rendent ce rendu correct, et ce sont les mêmes deux que toute couche de nuages exige :

- **Un plan, pas un dôme.** Intersecter le rayon de vue avec une couche plane à la hauteur `packCloudHeight` offre la perspective gratuitement : les nuages se compriment vers l'horizon, et déplacer la caméra les déplace avec le parallaxe correct.
- **Une correspondance ancrée au monde.** `hit` est en blocs monde, donc le motif de nuages est fixé au monde (`bloxdWorldPosition(bloxdEyePosition())` est la position monde de la caméra ; les fonctions d'image passent dans le hook Sky — la règle « pas de fonctions d'image » est celle du précalcul).

## C2. Cumulus réalistes

Le passage au niveau supérieur : du bruit multiéchelle pour des bouffées organiques, le champ réévalué en continu pour des bords lisses (sans escaliers de texels), la distance signée de la texture précalculée pour l'ombrage intérieur, et un échantillon côté soleil pour que les bords des nuages fassent face à la lumière. C'est la recette à copier.

```wgsl
const packCloudHeight = 192.0;   // Y monde de la couche
const packCloudScale = 6.0;      // blocs par texel : le motif couvre 512 * 6 = 3072 blocs
const packCloudThreshold = 0.60;

// Le champ de nuages : > packCloudThreshold est un nuage. Trois octaves de
// bruit périodique qui se pave. Mettre p à l'échelle par 2 divise par deux la
// taille des motifs ; chaque période divise la plage de son octave sur la
// texture, donc les trois se pavent exactement.
fn pack_cloudField(p: vec2f) -> f32 {
    // p applique la texture sur [0, 16) ; une unité de p = 16 texels = 96 blocs.
    let region = bloxdGradientNoise2dPeriodic(p * 0.5, vec2f(8.0), vec2i(0, 0));     // zones : ~45 texels
    let puff = bloxdGradientNoise2dPeriodic(p, vec2f(16.0), vec2i(40, 40));          // bouffées : ~22 texels
    let detail = bloxdGradientNoise2dPeriodic(p * 2.0, vec2f(32.0), vec2i(120, 120)); // grain : ~11 texels
    let patchMask = smoothstep(0.40, 0.62, region.x);
    return puff.x * mix(0.84, 1.10, patchMask) + 0.15 * (detail.x - 0.5);
}

// XZ monde -> coordonnées de bruit continues (une unité de p = 512 * scale / 16 blocs).
fn pack_cloudCoords(worldXZ: vec2f) -> vec2f {
    return worldXZ / vec2f(packCloudScale * 16.0);
}

// --- le précalcul : le même champ, à seuil, dans la texture ---------------
fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let p = vec2f(texel) / vec2f(f32(bloxdCloudTextureSize)) * vec2f(16.0);
    return select(-1.0, 1.0, pack_cloudField(p) > packCloudThreshold);
}

// --- le ciel : cumulus mous avec éclairage côté soleil --------------------
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let sunLen = length(bloxdSunDirection());
    let horizonFade = smoothstep(0.02, 0.14, sky.direction.y);
    if (horizonFade <= 0.0) { return out; }

    let cam = bloxdWorldPosition(bloxdEyePosition());
    let t = (packCloudHeight - cam.y) / sky.direction.y;
    let hit = cam.xz + sky.direction.xz * t;

    // 1. Couverture lisse depuis le champ continu (sans escaliers de texels).
    let v = pack_cloudField(pack_cloudCoords(hit));
    let coverage = smoothstep(packCloudThreshold, packCloudThreshold + 0.07, v);

    // 2. Ombrage intérieur depuis la distance signée de la texture précalculée.
    let texel = vec2i(hit / packCloudScale);
    let d = bloxdCloudSignedDistance(texel);          // -16..-1 dedans, +1..+16 dehors
    let depth = clamp(-d, 0.0, 16.0);                 // 1 au bord, 16+ au cœur

    // 3. Éclairage côté soleil : le texel vers le soleil est-il dégagé ?
    var sunFacing = 0.5;
    if (sunLen > 0.0) {
        let sunDir = bloxdSunDirection() / sunLen;
        let sunAz = normalize(vec2f(sunDir.x, sunDir.z) + vec2f(1e-5, 0.0));
        let dLit = bloxdCloudSignedDistance(texel + vec2i(sunAz * vec2f(6.0 / packCloudScale)));
        sunFacing = select(1.0, 0.0, dLit < 0.0);
    }

    // 4. Couleur : bords ensoleillés brillants, bases gris-bleu, chaud quand le soleil est bas.
    let sunY = select(0.0, bloxdSunDirection().y / sunLen, sunLen > 0.0);
    let lowness = 1.0 - clamp(sunY * 3.0, 0.0, 1.0);
    let lit = mix(0.72, 1.02, sunFacing);
    let core = mix(1.0, 0.80, smoothstep(3.0, 14.0, depth));
    var cloudColour = vec3f(0.99, 0.99, 1.00) * (lit * core);
    cloudColour = mix(cloudColour, cloudColour * vec3f(1.05, 0.75, 0.55), lowness * 0.6);

    // 5. Composer, et ne laisser le soleil, la lune et les étoiles natifs se montrer que par les trous.
    let alpha = coverage * horizonFade;
    out.colour = mix(out.colour, cloudColour, alpha);
    bloxdSetCloudCover(alpha);
    return out;
}
```

Pourquoi ça marche, pièce par pièce :

- **Pavage sans couture.** La texture doit se répéter tous les 512 texels, sinon une couture apparaît tous les `512 × scale` blocs. Deux règles : la texture étant appliquée sur `p ∈ [0, 16)`, chaque période de `bloxdGradientNoise2dPeriodic` doit diviser la plage de son octave (8 divise 8, 16 divise 16, 32 divise 32 — quand l'octave lit `p * 2`, sa plage est 32) ; et `bloxdValueNoise2d`/`Lattice` ne se pavent qu'à l'échelle du demi-texel (motifs de 1–2 texels), donc tout ce qui est plus grossier doit utiliser le bruit de gradient périodique.
- **La taille des motifs vient de l'échelle de p, pas de la période.** Une unité de p vaut `512 × scale / 16` blocs ; un motif de bruit de gradient couvre ~0.7 unité de p. La période fixe seulement le nombre de répétitions que la texture peut contenir. Pour descendre d'une octave, multipliez `p` (et la période) par 2 — ne vous contentez pas d'augmenter la période.
- **Les graines doivent être sans rapport.** Pour des périodes allant jusqu'à 64, des graines éloignées d'au moins le double de la plus grande période (mod 256) donnent un bruit sans rapport ; des graines plus proches peuvent donner des copies décalées. `(0,0)`, `(40,40)`, `(120,120)` ci-dessus sont mutuellement sûres.
- **Le seuil règle la couverture.** Le bruit de gradient est centré sur 0.5 et reste pour l'essentiel dans 0.2–0.8, donc des seuils entre 0.55 et 0.66 balayent la couverture de ~40 % à des bouffées éparses. `packCloudThreshold + 0.07` est l'adoucissement du bord.
- **La couverture suit l'alpha.** Passer l'alpha de la peinture à `bloxdSetCloudCover` fait s'estomper le soleil natif derrière un nuage mince et disparaître derrière un nuage épais — le plus grand gain de réalisme de tout le ciel.

## C3. Traînées de cirrus fins

Du bruit anisotrope — comprimé le long d'un axe, étiré le long de l'autre — plus une couche plus haute et un alpha plus faible. Échangez le champ et peignez ; tout le reste est C2.

```wgsl
const packCirrusHeight = 320.0;
const packCirrusScale = 5.0;      // blocs par texel : le motif couvre 2560 blocs

// Traînées : p.x comprimé, p.y étiré. La période (8, 64) divise l'étendue
// de la texture à ces échelles, donc elle se pave.
fn pack_cirrusField(p: vec2f) -> f32 {
    let q = vec2f(p.x * 0.5, p.y * 4.0);
    let streak = bloxdGradientNoise2dPeriodic(q, vec2f(8.0, 64.0), vec2i(0, 0));
    let breakUp = bloxdGradientNoise2dPeriodic(q, vec2f(8.0, 64.0), vec2i(60, 60));
    return streak.x * 0.8 + breakUp.y * 0.2;
}

fn pack_cirrusCoords(worldXZ: vec2f) -> vec2f {
    return worldXZ / vec2f(packCirrusScale * 16.0);
}

fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let p = vec2f(texel) / vec2f(f32(bloxdCloudTextureSize)) * vec2f(16.0);
    return select(-1.0, 1.0, pack_cirrusField(p) > 0.60);
}

fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let horizonFade = smoothstep(0.02, 0.18, sky.direction.y);
    if (horizonFade <= 0.0) { return out; }

    let cam = bloxdWorldPosition(bloxdEyePosition());
    let t = (packCirrusHeight - cam.y) / sky.direction.y;
    let hit = cam.xz + sky.direction.xz * t;

    // Couverture fine et adoucie : jamais totalement opaque.
    let v = pack_cirrusField(pack_cirrusCoords(hit));
    let coverage = smoothstep(0.60, 0.78, v) * 0.55;

    // Lueur faible aux franges fines (distance signée), sans ombrage lourd.
    let texel = vec2i(hit / packCirrusScale);
    let d = bloxdCloudSignedDistance(texel);
    let thin = 1.0 - smoothstep(1.0, 8.0, -d);      // plus brillant aux franges

    let colour = mix(vec3f(0.96, 0.97, 1.00), vec3f(1.0), thin * 0.4);
    let alpha = coverage * horizonFade;
    out.colour = mix(out.colour, colour, alpha);
    // Le cirrus est fin : ne garder qu'un peu de couverture (le soleil brille encore à travers).
    bloxdSetCloudCover(alpha * 0.5);
    return out;
}
```

## C4. Ombrage : éclairage côté soleil, bords argentés, bases gris-bleu

L'ombrage de C2 poussé plus loin, comme hook Sky complet à déposer tel quel (même champ et même précalcul que C2 — n'échangez que le hook pour voir la différence). Les trois ingrédients correspondent un à un à `bloxdCloudSignedDistance` :

- **la profondeur** (`-d`, 1 au bord, 16+ au cœur) — les bases virent au gris-bleu à mesure que l'épaisseur croît ;
- **l'échantillon côté soleil** (`d` en `texel + step` vers l'azimut du soleil) — les bords dont le côté soleil est dégagé sont éclairés ;
- **le bord argenté** — profondeur proche de zéro *sur* un bord face au soleil : la lueur du pourtour.

```wgsl
const packCloudHeight = 192.0;
const packCloudScale = 6.0;

fn pack_cloudField(p: vec2f) -> f32 {
    let region = bloxdGradientNoise2dPeriodic(p * 0.5, vec2f(8.0), vec2i(0, 0));
    let puff = bloxdGradientNoise2dPeriodic(p, vec2f(16.0), vec2i(40, 40));
    let detail = bloxdGradientNoise2dPeriodic(p * 2.0, vec2f(32.0), vec2i(120, 120));
    let patchMask = smoothstep(0.40, 0.62, region.x);
    return puff.x * mix(0.84, 1.10, patchMask) + 0.15 * (detail.x - 0.5);
}

const packCloudThreshold = 0.60;

fn pack_cloudCoords(worldXZ: vec2f) -> vec2f {
    return worldXZ / vec2f(packCloudScale * 16.0);
}

fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let p = vec2f(texel) / vec2f(f32(bloxdCloudTextureSize)) * vec2f(16.0);
    return select(-1.0, 1.0, pack_cloudField(p) > packCloudThreshold);
}

fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let sunLen = length(bloxdSunDirection());
    let horizonFade = smoothstep(0.02, 0.14, sky.direction.y);
    if (horizonFade <= 0.0) { return out; }

    let cam = bloxdWorldPosition(bloxdEyePosition());
    let t = (packCloudHeight - cam.y) / sky.direction.y;
    let hit = cam.xz + sky.direction.xz * t;
    let texel = vec2i(hit / packCloudScale);

    let v = pack_cloudField(pack_cloudCoords(hit));
    let coverage = smoothstep(packCloudThreshold, packCloudThreshold + 0.07, v);

    // Entrées de l'ombrage.
    let d = bloxdCloudSignedDistance(texel);              // -16..-1 dedans
    let depth = clamp(-d, 0.0, 16.0);                     // 1 au bord
    var sunAz = vec2f(1.0, 0.0);
    var sunUp = 1.0;
    if (sunLen > 0.0) {
        let sunDir = bloxdSunDirection() / sunLen;
        sunAz = normalize(vec2f(sunDir.x, sunDir.z) + vec2f(1e-5, 0.0));
        sunUp = sunDir.y;
    }

    // 1. Éclairage côté soleil : le texel vers le soleil.
    let step = vec2i(sunAz * vec2f(6.0 / packCloudScale));
    let dLit = bloxdCloudSignedDistance(texel + step);
    let sunFacing = select(1.0, 0.0, dLit < 0.0);
    // 2. Bord argenté : juste à l'intérieur du bord face au soleil.
    let silver = sunFacing * (1.0 - smoothstep(0.0, 4.0, depth));
    // 3. Bases gris-bleu : plus sombres quand la profondeur et le soleil augmentent (aspect plus épais).
    let base = mix(1.0, 0.72, smoothstep(2.0, 16.0, depth) * clamp(sunUp * 2.0, 0.0, 1.0));
    // 4. Brume de distance : les nuages se fondent dans la bande d'horizon.
    let haze = horizonFade;

    var shade = mix(base, 1.04, sunFacing * 0.5);
    var cloudColour = vec3f(0.99, 0.99, 1.00) * shade;
    cloudColour += vec3f(1.00, 0.97, 0.88) * silver * 0.35;          // lumière de bord chaude
    cloudColour = mix(cloudColour, out.colour, (1.0 - haze) * 0.6);  // brume vers l'horizon

    let alpha = coverage * haze;
    out.colour = mix(out.colour, cloudColour, alpha);
    bloxdSetCloudCover(alpha);
    return out;
}
```

> Le pas `6.0 / packCloudScale`, c'est « regarder ~6 blocs vers le soleil » — un texel à l'échelle par défaut. Un pas plus grand éclaire des plaques plus épaisses ; deux échantillons à ±step donnent un ombrage plus doux, à deux tons.

## C5. Nuages en mouvement et leurs ombres

La texture est précalculée une fois, donc le mouvement réside dans *l'endroit où vous la lisez*. Deux règles gardent le ciel et le sol synchronisés :

- **Une seule fonction de correspondance partagée.** `pack_cloudTexelAt(worldXZ)` applique le décalage du vent ; le hook Sky et chaque hook light l'appellent, donc une ombre reste toujours sous le nuage qui la porte.
- **Décaler contre le vent.** Lire en `worldXZ - wind × t` fait voyager le motif *avec* le vent.

```wgsl
const packCloudHeight = 192.0;
const packCloudScale = 6.0;
const packCloudThreshold = 0.60;

fn pack_cloudField(p: vec2f) -> f32 {
    let region = bloxdGradientNoise2dPeriodic(p * 0.5, vec2f(8.0), vec2i(0, 0));
    let puff = bloxdGradientNoise2dPeriodic(p, vec2f(16.0), vec2i(40, 40));
    let detail = bloxdGradientNoise2dPeriodic(p * 2.0, vec2f(32.0), vec2i(120, 120));
    let patchMask = smoothstep(0.40, 0.62, region.x);
    return puff.x * mix(0.84, 1.10, patchMask) + 0.15 * (detail.x - 0.5);
}

fn pack_cloudCoords(worldXZ: vec2f) -> vec2f {
    return worldXZ / vec2f(packCloudScale * 16.0);
}

// Vent : 4 blocs/s vers +x, 1 bloc/s vers +z. L'unique correspondance
// partagée par laquelle chaque hook lit.
fn pack_cloudTexelAt(worldXZ: vec2f) -> vec2i {
    let wind = vec2f(4.0, 1.0) * bloxdSeconds();
    return vec2i((worldXZ - wind) / vec2f(packCloudScale));
}

fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let p = vec2f(texel) / vec2f(f32(bloxdCloudTextureSize)) * vec2f(16.0);
    return select(-1.0, 1.0, pack_cloudField(p) > packCloudThreshold);
}

// --- le ciel : le motif dérive maintenant avec le vent --------------------
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let horizonFade = smoothstep(0.02, 0.14, sky.direction.y);
    if (horizonFade <= 0.0) { return out; }

    let cam = bloxdWorldPosition(bloxdEyePosition());
    let t = (packCloudHeight - cam.y) / sky.direction.y;
    let hit = cam.xz + sky.direction.xz * t;

    // Le champ continu s'évalue aussi à la position dérivée.
    let v = pack_cloudField(pack_cloudCoords(hit - vec2f(4.0, 1.0) * bloxdSeconds()));
    let coverage = smoothstep(packCloudThreshold, packCloudThreshold + 0.07, v);

    let texel = pack_cloudTexelAt(hit);
    let d = bloxdCloudSignedDistance(texel);
    let depth = clamp(-d, 0.0, 16.0);
    let core = mix(1.0, 0.84, smoothstep(3.0, 14.0, depth));

    let alpha = coverage * horizonFade;
    out.colour = mix(out.colour, vec3f(0.99, 0.99, 1.0) * core, alpha);
    bloxdSetCloudCover(alpha);
    return out;
}

// --- le terrain : des ombres qui collent aux nuages au-dessus -------------
// À quel point un point du monde est éclairé : 1 au soleil, moins sous un nuage.
fn pack_sunlight(worldPos: vec3f) -> f32 {
    let sunLen = length(bloxdSunDirection());
    if (sunLen <= 0.0) { return 1.0; }
    let sunDir = bloxdSunDirection() / sunLen;
    if (sunDir.y <= 0.05) { return 1.0; }               // soleil trop bas pour des ombres de nuages
    // Où le rayon du soleil passant par ce point traverse la couche de nuages.
    let t = (packCloudHeight - worldPos.y) / sunDir.y;
    if (t < 0.0) { return 1.0; }                        // couche en dessous : pas d'ombre
    let hit = worldPos.xz + sunDir.xz * t;
    let d = bloxdCloudSignedDistance(pack_cloudTexelAt(hit));
    // Bord d'ombre doux ; garder un plancher de diffusion du ciel pour ne jamais devenir noir.
    return mix(0.55, 1.0, smoothstep(-2.0, 2.0, d));
}

fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(surface, light);
    if (bloxdLit()) {
        out.colour *= pack_sunlight(bloxdWorldPosition(light.position));
    }
    return out;
}
```

Le calcul de l'ombre tient en une intersection de plan : depuis le point monde, marchez *vers le soleil* jusqu'à la hauteur de la couche ; le texel là-bas décide soleil ou ombre. Comme les deux hooks partagent `pack_cloudTexelAt`, l'ombre glisse sur le sol exactement au rythme de son nuage au-dessus — même vent, mêmes secondes.

## C6. Le ciel complet

Tout combiné — champ multiéchelle, dérive, ombrage côté soleil, bords argentés, ombres au sol sur le terrain *et* les modèles, et un ciel qui reste correct quand vous volez au-dessus de la couche. Livrez ceci, puis réglez.

```wgsl
const packCloudHeight = 192.0;
const packCloudScale = 6.0;
const packCloudThreshold = 0.60;

fn pack_cloudField(p: vec2f) -> f32 {
    let region = bloxdGradientNoise2dPeriodic(p * 0.5, vec2f(8.0), vec2i(0, 0));
    let puff = bloxdGradientNoise2dPeriodic(p, vec2f(16.0), vec2i(40, 40));
    let detail = bloxdGradientNoise2dPeriodic(p * 2.0, vec2f(32.0), vec2i(120, 120));
    let patchMask = smoothstep(0.40, 0.62, region.x);
    return puff.x * mix(0.84, 1.10, patchMask) + 0.15 * (detail.x - 0.5);
}

fn pack_cloudCoords(worldXZ: vec2f) -> vec2f {
    return worldXZ / vec2f(packCloudScale * 16.0);
}

// Le vent et l'unique correspondance de texels sur laquelle tous les hooks s'accordent.
fn pack_cloudTexelAt(worldXZ: vec2f) -> vec2i {
    let wind = vec2f(4.0, 1.0) * bloxdSeconds();
    return vec2i((worldXZ - wind) / vec2f(packCloudScale));
}

fn bloxdCloudTexture(texel: vec2i) -> f32 {
    let p = vec2f(texel) / vec2f(f32(bloxdCloudTextureSize)) * vec2f(16.0);
    return select(-1.0, 1.0, pack_cloudField(p) > packCloudThreshold);
}

// --- le ciel ----------------------------------------------------------------
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    var out = bloxdDefaultSkyLight(sky);
    let sunLen = length(bloxdSunDirection());
    let cam = bloxdWorldPosition(bloxdEyePosition());

    // Fonctionne en dessous comme au-dessus de la couche : le fondu utilise
    // l'ascension du rayon vers la couche, d'où que soit la caméra.
    let toLayer = packCloudHeight - cam.y;
    let rising = sky.direction.y * select(f32(1.0), f32(-1.0), toLayer < 0.0);
    let horizonFade = smoothstep(0.02, 0.14, rising);
    if (horizonFade <= 0.0) { return out; }

    let t = toLayer / sky.direction.y;
    let hit = cam.xz + sky.direction.xz * t;
    let texel = pack_cloudTexelAt(hit);

    // Couverture : le champ continu, à la position dérivée.
    let v = pack_cloudField(pack_cloudCoords(hit - vec2f(4.0, 1.0) * bloxdSeconds()));
    let coverage = smoothstep(packCloudThreshold, packCloudThreshold + 0.07, v);

    // Ombrage : profondeur, côté soleil, bord argenté.
    let d = bloxdCloudSignedDistance(texel);
    let depth = clamp(-d, 0.0, 16.0);
    var sunAz = vec2f(1.0, 0.0);
    var sunUp = 0.5;
    if (sunLen > 0.0) {
        let sunDir = bloxdSunDirection() / sunLen;
        sunAz = normalize(vec2f(sunDir.x, sunDir.z) + vec2f(1e-5, 0.0));
        sunUp = sunDir.y;
    }
    let dLit = bloxdCloudSignedDistance(texel + vec2i(sunAz * vec2f(6.0 / packCloudScale)));
    let sunFacing = select(1.0, 0.0, dLit < 0.0);
    let silver = sunFacing * (1.0 - smoothstep(0.0, 4.0, depth));

    let lowness = 1.0 - clamp(sunUp * 3.0, 0.0, 1.0);
    let lit = mix(0.74, 1.03, sunFacing * 0.5 + 0.5 * clamp(1.0 - depth / 6.0, 0.0, 1.0));
    let core = mix(1.0, 0.78, smoothstep(3.0, 14.0, depth));
    var cloudColour = vec3f(0.99, 0.99, 1.00) * (lit * core);
    cloudColour += vec3f(1.00, 0.97, 0.88) * silver * 0.30;
    cloudColour = mix(cloudColour, cloudColour * vec3f(1.05, 0.75, 0.55), lowness * 0.6);

    let alpha = coverage * horizonFade;
    out.colour = mix(out.colour, cloudColour, alpha);
    bloxdSetCloudCover(alpha);
    return out;
}

// --- le sol : des ombres qui suivent les mêmes nuages ----------------------
fn pack_sunlight(worldPos: vec3f) -> f32 {
    let sunLen = length(bloxdSunDirection());
    if (sunLen <= 0.0) { return 1.0; }
    let sunDir = bloxdSunDirection() / sunLen;
    if (sunDir.y <= 0.05) { return 1.0; }
    let t = (packCloudHeight - worldPos.y) / sunDir.y;
    if (t < 0.0) { return 1.0; }
    let hit = worldPos.xz + sunDir.xz * t;
    let d = bloxdCloudSignedDistance(pack_cloudTexelAt(hit));
    return mix(0.58, 1.0, smoothstep(-2.0, 2.0, d));
}

fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(surface, light);
    if (bloxdLit()) {
        out.colour *= pack_sunlight(bloxdWorldPosition(light.position));
    }
    return out;
}

fn bloxdModelLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(surface, light);
    if (bloxdLit()) {
        out.colour *= pack_sunlight(bloxdWorldPosition(light.position));
    }
    return out;
}
```

## Tableau de réglage

| Réglage | Effet | Plage qui se lit comme des nuages |
|---|---|---|
| `packCloudThreshold` | couverture | 0.55 (très nuageux, ~40 %) → 0.66 (bouffées éparses) |
| `packCloudScale` | taille monde du motif | 4–10 blocs/texel ; la répétition fait `512 × scale` blocs |
| `packCloudHeight` | altitude de la couche | 150–250 ; à élever avec la hauteur de construction du monde |
| périodes d'octave | tailles des motifs | zones ≈ 3 × bouffées se lit naturellement |
| le vecteur de vent | vitesse et direction | 2–8 blocs/s ; gardez le même vecteur dans le champ et la correspondance |
| multiplicateur de couverture | combien de lumière perdent les corps natifs | 1.0 derrière un nuage ; ×0.5 pour le cirrus |

## Limites et petites lignes

- **Le précalcul est figé.** `bloxdCloudTexture` s'exécute une fois par texel au chargement du pack (ou quand son code change). Tout mouvement ou métamorphose — vent, croissance, dissolution — doit venir du décalage de *l'endroit où vous lisez*. Le précalcul ne peut lire ni `bloxdSeconds()` ni aucune fonction d'image.
- **La texture se répète tous les 512 texels.** Le monde voit une tuile de `512 × scale` blocs. Avec les 6 blocs/texel par défaut, cela fait 3 072 blocs — plus loin que la plupart des distances de rendu ; si vous baissez l'échelle, surveillez l'horizon.
- **Le bruit de valeurs ne se pave pas (sauf pour des motifs de 1–2 texels).** `bloxdValueNoise2d` et `Lattice` se répètent toutes les 256 unités ; sur une texture de 512 texels, seule l'échelle du demi-texel divise la plage pareil. Les coutures plus grossières doivent venir de `bloxdGradientNoise2dPeriodic`.
- **`bloxdCloudSignedDistance` est quantifiée en texels** et plafonnée à ±16. Les bords s'adoucissent sur ~2 texels ; les pénombres plus larges veulent le champ continu, pas la distance.
- **La couverture est par pixel, pas par corps.** Elle atténue ensemble les étoiles, le soleil et la lune — exactement ce qu'il faut derrière un nuage, mais vous ne pouvez pas garder des étoiles visibles dans un trou de nuage qui cache le soleil.
- **La couche est un plan.** Les vrais nuages ont une hauteur et un volume ; un plan unique ne peut pas se recouvrir lui-même. Deux couches à des hauteurs différentes (le motif de C5 deux fois avec des champs différents) simulent les effets principaux — le parallaxe entre ponts, et un pont au-dessus de la caméra quand vous volez.
- **Les hooks light lisent la texture ; le ciel lit les deux.** Si les hooks light sautent le décalage du vent (ou en appliquent un autre), les ombres se désynchronisent des nuages — passez toujours par une seule fonction de correspondance partagée.
- **Les variantes liquides compilent les hooks light deux fois** (avec et sans `BLOXD_ALPHA` / `BLOXD_SCENE_DEPTH`) ; `pack_sunlight` ne touche ni l'un ni l'autre, donc il se compile partout sans garde.

## Notes de performance

- Le précalcul est gratuit à l'exécution : 262 144 texels, une fois, hors du chemin de l'image. Dépensez-y sans compter — trois appels de bruit par texel ne coûtent rien ensuite.
- Le chemin chaud, c'est le ciel : C2/C6 coûtent 3 évaluations de bruit de gradient (chacune ~1 lecture de texture + ALU) plus 2 lectures de distance signée par pixel de ciel. Sur un ciel en 1080p, cela passe ; pour moins cher, abandonnez le champ continu et dérivez la couverture de la texture + distance signée (en acceptant des bords quantifiés au texel).
- Les hooks light tournent sur chaque fragment éclairé : `pack_sunlight`, c'est 1–2 lectures de texture et une poignée d'ALU. La garde `bloxdLit()` le saute là où l'éclairage est coupé.
- `bloxdCloudSignedDistanceAhead` existe pour rendre les marches peu coûteuses : depuis un texel où elle renvoie `r`, une marche dans cette direction peut sauter ses `abs(r) − 1` prochains pas — les usages suggérés par le moteur incluent les marches d'ombres de nuages vers le soleil et la recherche du trou dégagé le plus proche à vol de vent.

## Voir aussi

- [Recettes de ciel, soleil et lune](sky.md) — cacher-puis-repeindre, formes, étoiles, le mécanisme de couverture
- [Le soleil et la lune](../internals/sun-and-moon.md) — ce que le moteur dessine lui-même
- [Le hook de texture de nuages](../api/hooks.md) · [Lectures de nuages et `bloxdSetCloudCover`](../api/functions.md) · [Fonctions de bruit](../api/functions.md)
- [Réalisme : deux écoles](../guides/realism.md) · [Performance](../guides/performance.md)
