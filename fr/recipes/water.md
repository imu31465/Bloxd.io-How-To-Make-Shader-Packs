# Recettes d'eau

> API cible : 5 · État : Analyzed (techniques extraites du pack de référence « Ultra », `preset_ultra` ; chaque bloc de code passe un validateur WGSL dans les 8 variantes — pas encore vérifié sur appareil)

Tout sur cette page est du **rendu pseudo** : cette API ne peut pas échantillonner la couleur de la scène, donc pas de réflexion en espace écran ni de réfraction. Ce qu'un pack *peut* faire, c'est bâtir une surface mouvante à partir de vagues en couches à **gradients analytiques**, miroiter une couleur de ciel privée le long du rayon réfléchi, poser **des reflets stables sur des texels fixes**, et — là où la lecture de profondeur en liquides seuls `bloxdOpaqueBehind()` porte — étaler **une écume de rivage le long de la rive**. Les bases (fresnel, un train de vagues, un premier reflet) sont dans [Rendre l'eau d'aspect naturel](../guides/water.md) ; les effets simples à l'échelle de l'étang sont dans [Recettes de liquides](liquids.md). Cette page est le système complet.

Le pack de référence répartit son eau entre plusieurs fichiers sources (`waves.wgsl` pour la surface, `water.wgsl` pour l'ombrage, `foam.wgsl` pour le rivage). Cette répartition n'existe qu'au moment de la rédaction — voir [Architecture d'un pack](../guides/architecture.md) pour le lien entre le découpage en modules et le pack en un seul fichier que lit le chargeur.

## Le système de couches en un coup d'œil

| Couche | Échelle | Vitesse | Alimente | Poids d'inclinaison |
|---|---|---|---|---|
| **Vagues** (4 houles + 2 rides) | 0.85–24 rad/bloc | ×1 flux | reflets, lueur de crête, moutons, ressac de l'écume | la plus forte |
| **Rugueux** | 0.07 | très lent | là où rides et moutons s'accumulent (rafales) | — |
| **Dérive** | 0.55 | lent | taches d'écume de dérive | moyenne |
| **Clapot** | 2.4 | rapide | grain de l'écume, fine inclinaison des rides | fine |

Chaque couche est un appel au même bruit de valeurs à gradient analytique (ou à la somme des vagues), donc toute la surface coûte une poignée d'évaluations de hash par fragment — aucune lecture de texture.

## W1. Hash, bruit de valeurs et son gradient analytique

**Effet obtenu.** Du bruit 2D lisse *et* sa pente exacte, à partir de quatre valeurs de hash — c'est cette pente qui incline l'eau plus tard, donc on ne différencie jamais le bruit numériquement.

**Principe mathématique.** Un hash donne une valeur aléatoire mais stable par cellule entière (le *Hash without Sine* de Dave Hoskins — pas de trigonométrie, donc pas de perte de précision aux grandes coordonnées). Le bruit de valeurs interpole ensuite les quatre hashs des coins d'une cellule. Avec l'adoucissement **quintique** `w(f) = f³(f(6f−15)+10)`, l'interpolation est deux fois dérivable et sa dérivée `w'(f) = 30f²(f(f−2)+1)` est exacte — le gradient du bruit sort donc des quatre mêmes hashs, gratuitement. C'est le jumeau côté pack du `bloxdValueNoise2dSlope` du moteur (qui lit la texture de bruit et se répète tous les 256) : écrivez le vôtre quand vous voulez votre propre échelle, ou le *même* hash nourrissant plusieurs effets.

```wgsl
// Dave Hoskins' Hash without Sine (https://www.shadertoy.com/view/4djSRW).
// One random value in 0-1 per 2D point; stable, no trig.
fn pack_hash2(cell: vec2f) -> f32 {
    var p3 = fract(cell.xyx * 0.1031);
    p3 = p3 + dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}

// Value noise in 0-1 between hash values at whole points (cubic ease).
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
// The bilinear form a + (b-a)wx + (c-a)wy + k·wx·wy differentiates cleanly:
// d/dx = w'x·(b - a + k·wy),  d/dy = w'y·(c - a + k·wx),  k = a-b-c+d.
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

// A cheap tour: ripples from the slope alone.
fn bloxdLiquidSurface(s: BloxdSurfaceIn) -> BloxdSurface {
    var out = bloxdDefaultSurface(s);
    let world = bloxdWorldPosition(s.position);
    let t = bloxdSeconds();
    let n = pack_valueNoiseSlope(world.xz * 2.4 + vec2f(t * 0.7, t * 0.45));
    // A flat top face tilts by the noise's slope; sides stay as they are.
    if (normalize(s.normal).y >= 0.5) {
        out.colour = out.colour * (0.9 + 0.2 * n.x);
    }
    return out;
}
```

**Hooks.** Surface ou light — les utilitaires sont des mathématiques pures, appelables partout (y compris dans le précalcul de la texture de nuages, qui interdit les accesseurs mais pas l'arithmétique).

**Défaillances et remèdes.** Des plis de grille visibles signifient que l'adoucissement a perdu sa douceur — vous êtes retombé sur un `w` cubique tout en lisant la pente ; utilisez la paire quintique ci-dessus. Un bruit qui *glisse* quand vous volez loin du spawn signifie que vous avez hashé des positions de rendu — convertissez d'abord avec `bloxdWorldPosition()`.

## W2. Houles voyageuses, déformées pour qu'aucune crête ne file droit

**Effet obtenu.** Quatre trains de houle autour d'un seul axe de vent plus deux rides fines, chacun une sinusoïde voyageuse dont **la pente le long des x et z monde est analytique** — et le domaine de tout le motif déformé par du bruit, si bien que les crêtes se courbent et errent au lieu de régner en lignes droites jusqu'à l'horizon.

**Principe mathématique.** Une vague, c'est `sin(dot(world, heading)·frequency + t·speed)·height` ; dériver la phase donne le vecteur de pente `heading·cos(phase)·height·frequency`, que la fonction renvoie avec la hauteur. Sommer des trains à plusieurs fréquences et directions bâtit un motif d'interférences. Le **warping de domaine** déplace le point d'échantillonnage par *la perpendiculaire de la pente d'un bruit lent* (`vec2f(-s.y, s.x)`) avant d'évaluer les vagues, si bien que les crêtes suivent les courbes du bruit ; ajouter le vent multiplié par le temps fait filer tout le champ sous le vent.

```wgsl
fn pack_hash2(cell: vec2f) -> f32 {
    var p3 = fract(cell.xyx * 0.1031);
    p3 = p3 + dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}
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

// One travelling sine wave: returns (height, slope along x, slope along z).
fn pack_wave(world: vec2f, time: f32, heading: vec2f, frequency: f32,
    speed: f32, height: f32) -> vec3f {
    let phase = dot(world, heading) * frequency + time * speed;
    return vec3f(sin(phase) * height,
        heading * (cos(phase) * height * frequency));
}

const packWindAngle = 45.0;   // degrees from +x towards +z
const packFlowSpeed = 1.5;    // blocks a second the swells stream downwind
const packWaveSpeed = 0.65;   // overall animation rate

// Four swells around the wind, two fine ripples, on a warped, streaming domain.
// `bend` (a slow noise slope) curves the field; the warp uses its perpendicular.
fn pack_waveSum(world: vec2f, time: f32, bend: vec2f) -> vec3f {
    let wind = vec2f(cos(radians(packWindAngle)), sin(radians(packWindAngle)));
    let t = time * packWaveSpeed;
    let swirl = pack_valueNoiseSlope(world * 0.28 + vec2f(t * 0.035, t * 0.03)).yz;
    let warp = vec2f(-swirl.y, swirl.x) * 0.84;
    let bent = vec2f(-bend.y, bend.x) * 2.5;
    let warped = world + warp * 1.1 + bent + wind * (t * 0.035);
    let flowing = warped + wind * (packFlowSpeed * time);
    var w = pack_wave(flowing, t, wind, 1.4, 1.35, 0.38)
        + pack_wave(flowing, t, normalize(wind + vec2f(0.32, -0.38)), 2.2, 1.7, 0.26)
        + pack_wave(flowing, t, normalize(wind + vec2f(-0.5, 0.22)), 3.5, 2.2, 0.16)
        + pack_wave(flowing, t, vec2f(-wind.y, wind.x), 0.85, 0.75, 0.10);
    w = w + pack_wave(warped, t, vec2f(0.1, 0.99), 17.5, 6.0, 0.02)
        + pack_wave(warped, t, vec2f(-0.34, 0.94), 24.0, 7.5, 0.012);
    return w;
}

fn bloxdLiquidSurface(s: BloxdSurfaceIn) -> BloxdSurface {
    var out = bloxdDefaultSurface(s);
    if (normalize(s.normal).y >= 0.5) {
        let world = bloxdWorldPosition(s.position).xz;
        let w = pack_waveSum(world, bloxdSeconds() % 3600.0, vec2f(0.0));
        out.colour = out.colour * (0.88 + 0.24 * w.x);
    }
    return out;
}
```

**Réglage.** `packWindAngle` fixe la direction autour de laquelle chaque train est dispersé — de 0° à 360°. Les quatre hauteurs (0.38 / 0.26 / 0.16 / 0.10 dans la référence) forment une série décroissante : divisez à peu près par deux à chaque train, sinon les interférences tournent à la bouillie. Les fréquences 1.4→3.5 espacent les houles ; les deux rides à 17.5 / 24 ne font qu'incliner (W4), donc gardez leurs hauteurs minuscules (≤ 0.02) ou la surface vibre.

**Défaillances et remèdes.** Des lignes de crête bien droites jusqu'à l'horizon : le warping est trop faible — montez la paire `0.84`/`1.1`, ou nourrissez `bend` d'une vraie pente de bruit comme le fait W3. Des vagues qui se *translatent* visiblement comme une texture qui défile : vous avez doublé l'advection du vent — la référence ne file que via `flowing` ; ajouter le vent à `warped` aussi le doublerait.

**Performance.** Six sinus/cosinus plus une pente de bruit (quatre hashs) par fragment ; aucune lecture de texture. Assez bon marché pour du mobile à ce compte — coupez les deux trains de rides au-delà de ~70 blocs si besoin.

## W3. Les quatre couches : rugueux, dérive, clapot autour des houles

**Effet obtenu.** Une structure qui porte tout ce dont les recettes suivantes ont besoin : la somme des houles, plus trois couches de bruit à échelles et vitesses différentes — *rugueux* (là où les rides s'accumulent), *dérive* (de lentes taches d'écume), *clapot* (un grain fin transporté avec les vagues).

**Principe mathématique.** Chaque couche est le même `pack_valueNoiseSlope` à sa propre échelle, advectée à sa propre vitesse (la dérive plus lentement que les houles, le clapot transporté *avec* elles en ajoutant `wind × time` au point d'échantillonnage — une advection, pas une animation). La structure garde valeur et pente ensemble pour que la normale (W4) et les recettes d'écume (W9, W11) ne lisent qu'une évaluation.

```wgsl
fn pack_hash2(cell: vec2f) -> f32 {
    var p3 = fract(cell.xyx * 0.1031);
    p3 = p3 + dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}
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

// Each vec3f is (value or height, slope along x, slope along z).
struct PackWaterLayers {
    waves: vec3f,
    rough: f32,   // big slow patches where ripples and whitecaps gather
    drift: vec3f, // slow foam blotches
    chop: vec3f,  // fine grain, carried with the swells
}

const packWindAngle = 45.0;
const packFlowSpeed = 1.5;
const packChopFlow = 0.5;   // chop advects at this share of the swell flow

fn pack_layers(world: vec2f, time: f32) -> PackWaterLayers {
    let wind = vec2f(cos(radians(packWindAngle)), sin(radians(packWindAngle)));
    let rough = pack_valueNoiseSlope(world * 0.07
        + vec2f(time * 0.03, -time * 0.02));
    let drift = pack_valueNoiseSlope(world * 0.55
        + vec2f(time * 0.15, -time * 0.11));
    let carried = world + wind * (packFlowSpeed * packChopFlow * time);
    let chop = pack_valueNoiseSlope(carried * 2.4
        + vec2f(time * 0.7, time * 0.45));
    // (The reference puts the swell sum here too; this block shows the layers.)
    return PackWaterLayers(vec3f(0.0), rough.x,
        vec3f(drift.x, drift.yz * 0.55), vec3f(chop.x, chop.yz * 2.4));
}

fn bloxdLiquidSurface(s: BloxdSurfaceIn) -> BloxdSurface {
    var out = bloxdDefaultSurface(s);
    if (normalize(s.normal).y >= 0.5) {
        let world = bloxdWorldPosition(s.position).xz;
        let layers = pack_layers(world, bloxdSeconds() % 3600.0);
        out.colour = out.colour * (0.9 + 0.2 * layers.chop.x);
    }
    return out;
}
```

**Réglage.** Les multiplicateurs d'échelle (0.07 / 0.55 / 2.4) fixent la taille des taches en blocs — des taches rugueuses d'environ 14 blocs de large, un clapot d'environ un demi-bloc. Les re-mises à l'échelle des pentes (`0.55`, `2.4`) annulent la règle de chaîne du multiplicateur d'échelle, ce qui garde des inclinaisons comparables ; ne les changez qu'avec les échelles.

## W4. Normales des rides : incliner la surface selon ses couches

**Effet obtenu.** La normale de la face plate du dessus, inclinée par la somme des pentes des couches — l'étape qui transforme des hauteurs en géométrie éclairable.

**Principe mathématique.** Pour un champ de hauteurs h(x,z), la normale de surface est `normalize(vec3f(-dh/dx, 1, -dh/dz))`. La référence replie le signe dans ses poids d'inclinaison et additionne les pentes des couches avec des forces par couche, mises à l'échelle par des **rafales** — la valeur de la couche rugueuse — si bien que le même clapot est vivant dans les taches rugueuses et calme entre elles. Les côtés (`normal.y < 0.5`) restent intouchés.

```wgsl
fn pack_hash2(cell: vec2f) -> f32 {
    var p3 = fract(cell.xyx * 0.1031);
    p3 = p3 + dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}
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
// One travelling sine wave: (height, slope along x, slope along z).
fn pack_wave(world: vec2f, time: f32, heading: vec2f, frequency: f32,
    speed: f32, height: f32) -> vec3f {
    let phase = dot(world, heading) * frequency + time * speed;
    return vec3f(sin(phase) * height,
        heading * (cos(phase) * height * frequency));
}
const packWindAngle = 45.0;
const packFlowSpeed = 1.5;
const packWaveSpeed = 0.65;
const packChopFlow = 0.5;

// Each vec3f is (value or height, slope along x, slope along z).
struct PackWaterLayers {
    waves: vec3f,
    rough: f32,   // big slow patches where ripples and whitecaps gather
    drift: vec3f, // slow foam blotches
    chop: vec3f,  // fine grain, carried with the swells
}

// W2's swell sum: four trains on a warped, streaming domain.
fn pack_waveSum(world: vec2f, time: f32, bend: vec2f) -> vec3f {
    let wind = vec2f(cos(radians(packWindAngle)), sin(radians(packWindAngle)));
    let t = time * packWaveSpeed;
    let swirl = pack_valueNoiseSlope(world * 0.28 + vec2f(t * 0.035, t * 0.03)).yz;
    let warp = vec2f(-swirl.y, swirl.x) * 0.84;
    let bent = vec2f(-bend.y, bend.x) * 2.5;
    let warped = world + warp * 1.1 + bent + wind * (t * 0.035);
    let flowing = warped + wind * (packFlowSpeed * time);
    var w = pack_wave(flowing, t, wind, 1.4, 1.35, 0.38)
        + pack_wave(flowing, t, normalize(wind + vec2f(0.32, -0.38)), 2.2, 1.7, 0.26)
        + pack_wave(flowing, t, normalize(wind + vec2f(-0.5, 0.22)), 3.5, 2.2, 0.16)
        + pack_wave(flowing, t, vec2f(-wind.y, wind.x), 0.85, 0.75, 0.10);
    w = w + pack_wave(warped, t, vec2f(0.1, 0.99), 17.5, 6.0, 0.02)
        + pack_wave(warped, t, vec2f(-0.34, 0.94), 24.0, 7.5, 0.012);
    return w;
}

fn pack_layers(world: vec2f, time: f32) -> PackWaterLayers {
    let wind = vec2f(cos(radians(packWindAngle)), sin(radians(packWindAngle)));
    let rough = pack_valueNoiseSlope(world * 0.07
        + vec2f(time * 0.03, -time * 0.02));
    let drift = pack_valueNoiseSlope(world * 0.55
        + vec2f(time * 0.15, -time * 0.11));
    let carried = world + wind * (packFlowSpeed * packChopFlow * time);
    let chop = pack_valueNoiseSlope(carried * 2.4
        + vec2f(time * 0.7, time * 0.45));
    return PackWaterLayers(vec3f(0.0), rough.x,
        vec3f(drift.x, drift.yz * 0.55), vec3f(chop.x, chop.yz * 2.4));
}

const packWaveTilt = 0.06;    // how far the swells tilt the water
const packDriftTilt = 0.09;   // the drift layer
const packChopTilt = 0.018;   // and the chop

fn pack_rippleNormal(normal: vec3f, layers: PackWaterLayers) -> vec3f {
    if (normal.y < 0.5) {
        return normal;
    }
    let gusts = 0.65 + 0.7 * layers.rough;
    let tilt = (layers.waves.yz * packWaveTilt + layers.chop.yz * packChopTilt)
        * gusts + layers.drift.yz * packDriftTilt;
    return normalize(vec3f(tilt.x, 1.0, tilt.y));
}

fn bloxdLiquidLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    let n = normalize(l.normal);
    if (n.y >= 0.5 && bloxdLit()) {
        let world = bloxdWorldPosition(l.position).xz;
        let time = bloxdSeconds() % 3600.0;
        var layers = pack_layers(world, time);
        layers.waves = pack_waveSum(world, time, vec2f(layers.rough * 0.3));
        let rippled = pack_rippleNormal(n, layers);
        // A cheap use of the tilted normal: shade by how much it faces up.
        out.colour *= 0.82 + 0.36 * rippled.y;
    }
    return out;
}
```

**Réglage.** Les trois poids d'inclinaison sont le réglage de look *entier* : `packWaveTilt` 0.03–0.10 se lit de calme à brise ; au-delà de 0.15, les reflets (W7) se brisent en bruit. La plage des rafales `0.65 + 0.7·rough` va de 0.65 (calme) à 1.35 (animé).

**Défaillances et remèdes.** Direction des vagues et traînée de reflet désalignées : vous avez déformé le domaine mais pas les reflets, ou changé `packWindAngle` à un seul endroit — le vent doit être la même constante partout. Un « static » scintillant qui ne suit pas l'eau : vous avez bâti la normale à partir de *valeurs* (par différences) au lieu des pentes — revenez au gradient analytique de W1.

## W5. Anneaux qui se propagent

**Effet obtenu.** Des rides concentriques qui s'étendent depuis quelques sources qui errent elles-mêmes — des gouttes de pluie, ou des poissons, sans les poissons.

**Principe mathématique.** Un anneau, c'est `sin(radius·3.5 − time·4.2) · exp(−radius·0.35)` : une sinusoïde voyageant vers l'extérieur, amortie par la distance. Chaque source siège à `world + lean·9`, où `lean` est — encore — la *pente* d'un bruit lent, donc le point d'émission dérive. La contribution de l'anneau à la surface est radiale : la pente le long du rayon `normalize(world − source)` multipliée par la dérivée de l'anneau ; la somme sur trois sources s'ajoute à la normale des rides (W4) dans le hook light.

```wgsl
fn pack_hash2(cell: vec2f) -> f32 {
    var p3 = fract(cell.xyx * 0.1031);
    p3 = p3 + dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}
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

const packRingStrength = 0.35;   // overall ring amplitude
const packWindStrength = 0.66;   // scales rings with the wind

// The slope the rings add to the surface, from three wandering sources.
fn pack_rings(world: vec2f, time: f32) -> vec2f {
    let height = packRingStrength * 0.04
        * (0.6 + 0.4 * packWindStrength);
    var slope = vec2f(0.0);
    for (var i = 0; i < 3; i++) {
        let seed = f32(i) * 17.3;
        let offset = vec2f(time * 0.02 + seed, seed * 0.3);
        let lean = pack_valueNoiseSlope(world * 0.08 + offset).yz;
        let source = world + lean * 9.0;
        let away = world - source;
        let radius = length(away);
        let ring = sin(radius * 3.5 - time * 4.2 + seed)
            * exp(-radius * 0.35);
        if (radius > 0.001) {
            slope += normalize(away) * (ring * height * 3.5);
        }
    }
    return slope;
}

fn bloxdLiquidLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    let n = normalize(l.normal);
    if (n.y >= 0.5 && bloxdLit()) {
        let world = bloxdWorldPosition(l.position).xz;
        let time = bloxdSeconds() % 3600.0;
        let ring = pack_rings(world, time);
        let rippled = normalize(vec3f(n.x + ring.x, n.y, n.z + ring.y));
        out.colour *= 0.82 + 0.36 * rippled.y;
    }
    return out;
}
```

**Réglage.** `radius·3.5` est la longueur d'onde des anneaux en blocs (≈1.8) ; `time·4.2` la vitesse d'expansion (≈0.7 anneaux/s) ; `exp(−radius·0.35)` tue un anneau en ~10 blocs. La graine `f32(i)·17.3` décale les phases des trois sources.

**Performance.** Une boucle de trois, une pente de bruit à l'intérieur : environ le coût du warping de W2. Coupez-le par distance s'il le faut.

## W6. Un ciel privé pour que l'eau se miroite

**Effet obtenu.** Une couleur de reflet calculée à partir de trois constantes et du soleil — zénith en haut, horizon en bas, nuit après le coucher, une bande chaude au couchant et une lueur autour du soleil — bien moins cher qu'appeler `bloxdSky()` par fragment, et réglable indépendamment du ciel du jeu.

**Principe mathématique.** La hauteur du rayon réfléchi `direction.y` (bornée 0–1, puis `pow ·0.6` pour élargir la bande d'horizon) mélange horizon et zénith. La part de couchant vient de l'élévation du soleil — `golden(height)` culmine juste au-dessus de l'horizon — et une lueur à deux termes (`pow(d, 8)·0.45 + pow(d, 64)·0.6`) approche la large auréole plus le cœur brillant autour de `dot(direction, sun)`.

```wgsl
const packSkyZenith = vec3f(0.24, 0.47, 0.88);
const packSkyHorizon = vec3f(0.77, 0.81, 0.97);
const packNightSky = vec3f(0.12, 0.1, 0.2);
const packSunTint = vec3f(1.0, 0.88, 0.68);    // sun high
const packSunsetTint = vec3f(1.0, 0.5, 0.22);  // sun at the horizon

fn pack_hasSun(sun: vec3f) -> bool {
    return dot(sun, sun) > 0.25;
}
// Most golden just above the horizon.
fn pack_golden(height: f32) -> f32 {
    let rising = smoothstep(-0.14, 0.02, height);
    return rising * (1.0 - smoothstep(0.04, 0.45, height)) * 1.2;
}
fn pack_sunColour(height: f32) -> vec3f {
    return mix(packSunTint, packSunsetTint, pack_golden(height));
}
// 1 in full daylight, 0 at night; worlds without a sun count as day.
fn pack_dayBySun(sun: vec3f) -> f32 {
    if (!pack_hasSun(sun)) {
        return 1.0;
    }
    return smoothstep(-0.08, 0.18, sun.y);
}

// The sky colour a reflected ray sees. `day` is pack_dayBySun(sun).
fn pack_skyColour(direction: vec3f, sun: vec3f, day: f32) -> vec3f {
    let zenith = mix(packNightSky, packSkyZenith, day);
    var sunset = 0.0;
    if (pack_hasSun(sun)) {
        sunset = pack_golden(sun.y) * 0.6;
    }
    let horizon = mix(mix(packNightSky, packSkyHorizon, day),
        packSunsetTint, sunset);
    let up = pow(clamp(direction.y, 0.0, 1.0), 0.6);
    var colour = mix(horizon, zenith, up);
    if (pack_hasSun(sun)) {
        let toSun = max(dot(direction, sun), 0.0);
        let glow = pow(toSun, 8.0) * 0.45 + pow(toSun, 64.0) * 0.6;
        colour = colour + pack_sunColour(sun.y) * (glow * day);
    }
    return colour;
}

fn bloxdLiquidLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    let n = normalize(l.normal);
    if (n.y >= 0.5) {
        let toEye = normalize(bloxdEyePosition() - l.position);
        let mirrored = reflect(-toEye, n);
        let sun = bloxdSunDirection();
        let day = pack_dayBySun(sun);
        // Fresnel (Schlick): water mirrors more at grazing angles.
        let cosTheta = clamp(abs(dot(n, toEye)), 0.0, 1.0);
        let fresnel = 0.02 + 0.98 * pow(1.0 - cosTheta, 5.0);
        let sky = pack_skyColour(mirrored, sun, day)
            * mix(0.2, 1.0, l.skyLight);
        out.colour = mix(out.colour, sky, clamp(fresnel * 0.6, 0.0, 1.0));
    }
    return out;
}
```

**Quand préférer `bloxdSky()`.** La vraie fonction suit le ciel réel du jeu (y compris le repeint qu'en fait un autre pack) ; le ciel privé ci-dessus est moins cher, stable, et laisse l'humeur de l'eau différer de celle du ciel. Les deux sont des reflets de *couleur* — aucun ne peut refléter le terrain, les joueurs ou les nuages ; il n'y a pas de couleur de scène à échantillonner. Répétez-le avec nous : **pas de SSR**.

**Deux signaux de jour, deux rôles.** Remarquez que le ciel ci-dessus — et chaque effet du monde miroir en aval (couleur des éclats, lueur des crêtes, couleur des moutons et de l'écume) — tourne sur `dayBySun(sun)`, la **hauteur du soleil**, tandis que le pipeline d'éclairage ([Recettes d'éclairage L1](lighting.md)) tourne sur `daylight(light)`, la **luminance de la couleur du ciel**. La référence est explicite ("Sky, glints, glow and foam here go by the sun, not daylight()"). La règle :

- **`daylight()`** répond à « combien de lumière a le monde de ce fragment » — il lit `skyLightColour`, donc s'assombrit à l'ombre, suit les ciels personnalisés et marche même dans des mondes sans soleil. Tout ce qui *éclaire* — l'étalonnage, la lumière de bloc, le déversement — le veut.
- **`dayBySun()`** répond à « où est le soleil dans le ciel » — il est identique pour chaque fragment, car un reflet décrit la *scène que voit le miroir*, pas la lumière propre du fragment. Un étang à moitié à l'ombre ne doit pas refléter deux ciels différents ; son ciel, ses éclats et la teinte de son écume suivent l'unique soleil.
- Les deux ne se rencontrent qu'à la **visibilité** : le `skyLight` du fragment continue de décider si l'effet se montre (`mix(0.2, 1.0, skyLight)` sur le ciel reflété, `open` sur le lustre) — le miroir s'assombrit à l'ombre, il ne *change jamais de scène*.

**Réglage.** Les trois constantes de ciel sont celles du pack de référence, pas celles du jeu — accordez-les à vos recettes de ciel ([Recettes de ciel, soleil et lune](sky.md)) ou décalez-les délibérément (une eau plus froide sous un ciel chaud se lit comme « profonde »). Le `pow(direction.y, 0.6)` élargit la bande d'horizon ; 0.45–0.8.

## W7. Reflets du soleil et de la lune

**Effet obtenu.** La traînée brillante où le soleil (ou, la nuit, la lune) se reflète sur la surface ridée : un **lobe serré** sur les normales inclinées et un **lobe doux** autour — plus la passation jour/nuit, la teinte et un plafond de hauteur pour que le reflet garde sa couleur quand le soleil monte.

**Principe mathématique.** Du specular par demi-vecteur sur la normale *ridée* : `facing = dot(rippled, normalize(toEye + toLight))`, puis `pow(facing, 400)·8` (serré) + `pow(facing, 48)·0.2` (doux). La lune est exactement à l'opposé du soleil (`-sun` — le moteur la place là), et son reflet en est une fraction (`MOON_GLINT`) dans sa propre couleur. La référence plafonne la hauteur d'évaluation de la *teinte* à `GLINT_SUN_HEIGHT` pour que les soleils bas dorissent sans que toute la traînée vire à l'orange à midi ; la lumière de reflet au-delà de 1 est mélangée vers le blanc, pas graduée en or.

```wgsl
const packSkyZenith = vec3f(0.24, 0.47, 0.88);
const packSunTint = vec3f(1.0, 0.88, 0.68);    // sun high
const packSunsetTint = vec3f(1.0, 0.5, 0.22);  // sun at the horizon

fn pack_hasSun(sun: vec3f) -> bool {
    return dot(sun, sun) > 0.25;
}
fn pack_golden(height: f32) -> f32 {
    let rising = smoothstep(-0.14, 0.02, height);
    return rising * (1.0 - smoothstep(0.04, 0.45, height)) * 1.2;
}
fn pack_sunColour(height: f32) -> vec3f {
    return mix(packSunTint, packSunsetTint, pack_golden(height));
}
// 1 in full daylight, 0 at night; worlds without a sun count as day.
fn pack_dayBySun(sun: vec3f) -> f32 {
    if (!pack_hasSun(sun)) {
        return 1.0;
    }
    return smoothstep(-0.08, 0.18, sun.y);
}

const packSunGlint = 0.5;             // sharp+soft lobe strength
const packGlintSunHeight = 0.16;      // sun tint caps here
const packMoonGlint = 0.5;            // moon glint share of the sun's
const packMoonGlintColour = vec3f(0.65, 0.78, 1.0);

// The glint from a light the view mirrors towards: sharp on the rippled
// surface, a soft one around it.
fn pack_glintsTowards(mirrored: vec3f, toLight: vec3f) -> f32 {
    let along = max(dot(mirrored, toLight), 0.0);
    let sharp = pow(along, 400.0) * 8.0 * packSunGlint;
    return sharp + pow(along, 48.0) * 0.2 * packSunGlint;
}

fn bloxdLiquidLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    let n = normalize(l.normal);
    let top = n.y >= 0.5;
    if (!top || !bloxdLit()) {
        return out;
    }
    // A placeholder ripple normal (swap in W4's in the full system).
    let rippled = n;
    let toEye = normalize(bloxdEyePosition() - l.position);
    let mirrored = reflect(-toEye, rippled);
    let sun = bloxdSunDirection();
    if (!pack_hasSun(sun)) {
        return out;
    }
    let day = pack_dayBySun(sun);
    let reaching = l.skyLight;   // and sunlit, with real shadows (W12)
    let moonward = dot(mirrored, sun) < 0.0;
    let toLight = select(sun, -sun, moonward);
    let glint = pack_glintsTowards(mirrored, toLight);
    let sunTint = pack_sunColour(min(sun.y, packGlintSunHeight));
    let byDay = sunTint * (glint * day * reaching);
    let byNight = packMoonGlintColour
        * (glint * packMoonGlint * (1.0 - day) * reaching);
    out.colour = out.colour + select(byDay, byNight, moonward);
    // Light well past 1 turns white, not graded gold.
    let brightest = max(out.colour.r, max(out.colour.g, out.colour.b));
    out.colour = mix(out.colour, vec3f(brightest),
        clamp(brightest - 1.0, 0.0, 1.0));
    return out;
}
```

**Réglage.** L'exposant 400 ≈ un soleil de quelques degrés sur une eau doucement inclinée ; abaissez-le (240–300) avec une inclinaison de vagues plus forte, sinon la traînée se brise. Le gain serré `·8` est ce qui en fait un *reflet* plutôt qu'une lueur — accouplez-le au lobe doux `0.2`. `packMoonGlint` 0.3–0.8.

**Défaillances et remèdes.** Le reflet survit à pleine force dans les grottes/la nuit : vous avez sauté `reaching` (lumière de ciel × ombre). L'étang entier s'allume à midi : le lobe `pow(along, 48)` est trop large — baissez son gain à 0.1. Traînée dorée à midi : vous avez passé `sun.y` sans plafond dans `pack_sunColour`.

## W8. Scintillements et reflets sur texels fixes

**Effet obtenu.** Le chemin scintillant d'un soleil bas sur l'eau : seule **une part fixe des texels** s'allume (choisie par un hash stable dans le monde, donc elle ne rampe pas quand la caméra bouge), le reste du chemin du soleil reste de l'eau — plus des paillettes à courte portée depuis des crêtes de bruit qui dérivent.

**Principe mathématique.** Trois idées s'empilent. (1) **L'identité de texel** : la grille de texels d'une face compte 8 texels par bloc (`BLOCK_TEXELS`) ; `floor(position·8 − normal·0.5)` est le texel *juste à l'intérieur de la face* — le `−normal·0.5` évite les bascules de bord entre les hashs de deux texels — et ajouter `renderOffset·8` le rend stable dans le monde. (2) **Un hash 3D** (PCG3D, voir [Boîte à outils mathématiques](math.md)) transforme la coordonnée du texel en valeurs aléatoires ; `step(1 − share, random)` choisit les gagnants épars. (3) **Le demi-vecteur sur la normale ridée** décide si un texel gagnant fait face à la lumière ; évaluer au **centre du texel** fait s'allumer ou s'éteindre le texel entier d'un seul tenant, ce qui se lit comme des « texels qui reflètent » au lieu d'un chatoiement.

Le centre du texel lui-même est la position alignée, reprojetée sur le plan de la face : `centre − normal·dot(centre − position, normal)`.

```wgsl
fn pack_hash2(cell: vec2f) -> f32 {
    var p3 = fract(cell.xyx * 0.1031);
    p3 = p3 + dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}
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
// PCG3D (Jarzynski & Olano, "Hash Functions for GPU Rendering"):
// three random values per whole-number cell.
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
fn pack_hasSun(sun: vec3f) -> bool { return dot(sun, sun) > 0.25; }

const packTexelGlints = 0.24;       // lit-texel brightness
const packTexelGlintShare = 0.3;    // share of texels that can light up
const packTexelGlintFocus = 450.0;  // lower is wider
const packGlintSunHeight = 0.16;

// Glitter: two drifting noise layers whose rare highest peaks light up,
// twinkling in place. Close-range garnish for the glint.
fn pack_sparkle(world: vec2f, time: f32) -> f32 {
    let x = world.x;
    let z = world.y;
    let turned = vec2f(x * 0.8 - z * 0.6, x * 0.6 + z * 0.8);
    let a = pack_valueNoise(turned * 3.75 + vec2f(time * 1.6, -time * 1.0));
    let b = pack_valueNoise(world * 6.875 + vec2f(-time * 1.2, time * 1.8) + 31.0);
    return smoothstep(0.70, 0.88, a * 0.55 + b * 0.45);
}

// x = the glint (sparse texels), y = a wide sheen that ignores the ripples.
fn pack_texelGlint(rippled: vec3f, normal: vec3f, toEye: vec3f, texel: vec3i)
    -> vec2f {
    let sun = bloxdSunDirection();
    if (!pack_hasSun(sun)) {
        return vec2f(0.0);
    }
    let moon = sun.y < 0.0;
    let halfway = toEye + select(sun, -sun, moon);
    let invLength = 1.0 / max(length(halfway), 1e-4);
    let facing = saturate(dot(rippled, halfway) * invLength);
    let random = pack_hashCell(texel + vec3i(5, 0, 37)).x;
    let sparse = step(1.0 - packTexelGlintShare, random);
    let sunUp = smoothstep(0.0, 0.25, min(sun.y, packGlintSunHeight));
    let up = select(sunUp, smoothstep(0.0, 0.25, -sun.y) * 0.5, moon);
    let glint = pow(facing, packTexelGlintFocus) * sparse;
    let sheen = pow(saturate(dot(normal, halfway) * invLength), 28.0);
    return vec2f(glint, sheen) * up;
}

const packBlockTexels = 8.0;   // texels along a block's texture

fn bloxdLiquidLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    let n = normalize(l.normal);
    if (n.y < 0.5 || !bloxdLit()) {
        return out;
    }
    // The texel just inside the face, in world texel coordinates.
    let inside = floor(l.position * packBlockTexels - n * 0.5);
    let texel = vec3i(inside) + bloxdRenderOffset() * i32(packBlockTexels);
    // (Swap in W4's rippled normal in the full system.)
    let toEye = normalize(bloxdEyePosition() - l.position);
    let g = pack_texelGlint(n, n, toEye, texel);
    let open = smoothstep(0.45, 0.98, l.skyLight);
    out.colour += vec3f(1.0, 0.92, 1.0) * (g.x * packTexelGlints) * open;
    return out;
}
```

**Réglage.** `packTexelGlintShare` 0.15–0.5 : sous 0.15 le chemin s'assombrit, au-dessus de 0.5 il devient une tache. `packTexelGlintFocus` 300–700 suit inversement l'inclinaison des vagues. Le décalage `+31.0` du second bruit de scintillement découple les hashs des deux couches ; la rotation (`turned`) les empêche de s'aligner.

**Défaillances et remèdes.** Les reflets rampent ou s'échangent quand la caméra bouge : vous avez hashé des coordonnées de texel *de rendu* sans ajouter `bloxdRenderOffset()·8`. Les reflets chatoîent par pixel à l'intérieur d'un texel : vous avez évalué `facing` à la position du fragment au lieu du centre du texel. Des scintillements partout à midi : c'est le seuil `smoothstep(0.70, 0.88, …)` qui fait le travail — montez-le.

## W9. Lueur de crête, moutons et écume de dérive

**Effet obtenu.** Trois couches de « l'eau elle-même est blanche ici » : la lumière du soleil *à travers* les crêtes (une lueur sarcelle), des moutons sur les hautes crêtes rugueuses, et de pâles taches d'écume de dérive — le tout piloté par les couches de W3, donc posé exactement là où sont les vagues.

**Principe mathématique.** Chacune est un `smoothstep` sur un mélange pondéré de valeurs de couches. La lueur de crête ne dépend que de la hauteur de houle. Les moutons mélangent houle + clapot + rugueux (`0.62 / 0.48 / 0.22`) — la hauteur des moutons exige de *l'énergie de plusieurs couches*, voilà pourquoi ils viennent par taches — plus un terme d'éclaboussure plus vif et éphémère. L'écume de dérive mélange dérive + clapot + |houle| et est mise à l'échelle par la force du vent ; toutes sont filtrées par la lumière du ciel, donc aucune ne survit intacte en intérieur ou la nuit (elles y mélangent la luminosité du jour via `mix(0.4, 1.05, day)`).

```wgsl
const packWhitecapStrength = 0.08;
const packCrestGlowStrength = 0.5;
const packDriftFoamStrength = 0.32;
const packWindStrength = 0.66;

// layers: the W3 struct. swell = layers.waves.x, chop = layers.chop.x, rough =
// layers.rough, drift = layers.drift.x. Returns foam to mix over the colour.
fn pack_foamLayers(layers: vec4f, day: f32, skyLight: f32) -> vec3f {
    let swell = layers.x;
    let chop = layers.y;
    let rough = layers.z;
    let drift = layers.w;

    // Sunlight shining through the tops of the waves.
    let crest = smoothstep(0.15, 0.95, swell);
    var shaded = vec3f(0.04, 0.30, 0.32)
        * (crest * packCrestGlowStrength * 0.35 * day * skyLight);

    // Whitecaps on tall crests, gathered where ripples are roughest,
    // and bright splashes.
    let gusts = 0.55 + 0.55 * rough;
    let caps = smoothstep(0.72, 0.96,
        swell * 0.62 + chop * 0.48 + rough * 0.22);
    let splash = smoothstep(0.88, 0.99, swell * 0.5 + chop * 0.7) * gusts;
    let foam = vec3f(0.60, 0.95, 1.0) * mix(0.40, 1.05, day);
    shaded = mix(shaded, foam, caps * packWhitecapStrength * skyLight);
    shaded = shaded + foam * (splash * 0.45 * packWhitecapStrength * skyLight);

    // Drift foam: pale blotches from the drift layer, with the chop's grain.
    let gathered = drift * 0.5 + chop * 0.35 + abs(swell) * 0.4;
    let driftFoam = smoothstep(0.55, 0.9, gathered) * packWindStrength;
    let pale = vec3f(0.62, 0.80, 1.0) * mix(0.5, 1.05, day);
    return mix(shaded, pale,
        driftFoam * packDriftFoamStrength * skyLight * 0.7);
}

fn bloxdLiquidLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    if (normalize(l.normal).y >= 0.5 && bloxdLit()) {
        // Stand-in layer values; feed W3's pack_layers here.
        let layers = vec4f(0.0);
        let sun = bloxdSunDirection();
        let day = select(1.0, smoothstep(-0.08, 0.18, sun.y),
            dot(sun, sun) > 0.25);
        out.colour += pack_foamLayers(layers, day, l.skyLight);
    }
    return out;
}
```

**Réglage.** `packWhitecapStrength` 0.08 est délibérément subtil — 0.2 se lit comme une tempête ; accouplez-le à un `packWindStrength` élevé. Le `vec3f(0.04, 0.30, 0.32)` de la lueur de crête est sarcelle *parce qu'il* imite la lumière à travers la masse d'eau ; une teinte blanche se lit comme de l'écume.

**Défaillances et remèdes.** Lac entier uniformément écumeux : le seuil des moutons est tombé sous la plage de votre mélange de couches — recentrez `smoothstep(0.72, 0.96, …)` sur ce que `swell·0.62 + chop·0.48 + rough·0.22` atteint réellement (affichez-le une fois dans la couleur). De l'écume en intérieur : la porte `skyLight` manque.

## W10. Profondeur : absorption, opacité et plancher strict

**Effet obtenu.** Une eau qui s'assombrit et devient opaque au-dessus de son vrai fond : les hauts-fonds restent vert-cyan, les creux profonds virent au bleu — avec la lecture de profondeur en liquides seuls. Là où `BLOXD_SCENE_DEPTH` est absent (les variantes de type terrain ne l'ont jamais), une profondeur supposée constante garde le même chemin de code.

**Principe mathématique.** Absorption de Beer–Lambert `1 − exp(−thickness·k)` : la part de teinte « profonde » croît avec la quantité d'eau que l'œil traverse. L'épaisseur vient de `bloxdOpaqueBehind()` : pour une face du dessus, la chute jusqu'au fond (`position.y − behind.position.y`) ; pour une face latérale, la distance restante le long du rayon de l'œil (`behind.distance − distance(eye, position)`) ; un échec (`behind.hit == false`, le ciel derrière) retombe sur une grande constante. L'ombrage de coins propre au jeu (son AO de sommets sur l'eau) survit en divisant la couleur d'eau par défaut : `surface.colour / DEFAULT_WATER` laisse un pur terme d'ombrage à multiplier avec vos teintes. L'opacité croît avec la profondeur (entre deux alphas) et — délibérément *pas* au fresnel — uniformément vers les angles rasants, et les jeux stricts ne reçoivent jamais une eau plus transparente que l'alpha du moteur.

```wgsl
const packDefaultWater = vec3f(0.5, 0.5, 0.8); // the game's water colour
const packShallowTint = vec3f(0.2, 0.7, 0.72);
const packDeepTint = vec3f(0.07, 0.2, 0.58);
const packDeepening = 0.2;       // per block: 18% deep at 1 block
const packShallowAlpha = 0.45;   // opacity head-on, shallow
const packDeepAlpha = 0.82;      // and deep
const packAlphaFade = 0.6;       // one to the other per block
const packGrazingAlpha = 0.5;    // grazing: this far towards opaque

fn bloxdLiquidSurface(s: BloxdSurfaceIn) -> BloxdSurface {
    var out = bloxdDefaultSurface(s);
    if (s.flags.emissive) {
        return out;   // lava and other glowing liquids: leave them alone
    }
    let normal = normalize(s.normal);
    let top = normal.y >= 0.5;
    let eye = bloxdEyePosition();

    // How much water the eye looks through.
    #ifdef BLOXD_SCENE_DEPTH
    let behind = bloxdOpaqueBehind();
    let through = behind.distance - length(eye - s.position);
    let depth = select(through, s.position.y - behind.position.y, top);
    let thickness = select(64.0, max(depth, 0.0), behind.hit);
    #else
    const packAssumedDepth = 3.0;   // blocks, everywhere
    let thickness = packAssumedDepth;
    #endif

    // Deeper water is bluer; keep the game's corner shading.
    let deep = 1.0 - exp(-thickness * packDeepening);
    let corner = s.colour / packDefaultWater;
    out.colour = mix(packShallowTint, packDeepTint, deep) * corner;

    // More opaque when deeper, and evenly towards grazing (not by fresnel).
    #ifdef BLOXD_ALPHA
    let toEye = normalize(eye - s.position);
    let grazing = 1.0 - saturate(abs(dot(normal, toEye)));
    var alpha = mix(packShallowAlpha, packDeepAlpha,
        1.0 - exp(-thickness * packAlphaFade));
    alpha = mix(alpha, 1.0, grazing * packGrazingAlpha);
    #ifdef BLOXD_STRICT
    // Strict games: never easier to see through than the game's water.
    alpha = max(alpha, s.alpha);
    #endif
    out.alpha = clamp(alpha, 0.0, 1.0);
    #endif
    return out;
}
```

**La pile d'opacité complète, dans l'ordre de la référence.** Le listing ci-dessus montre le cœur de profondeur ; le `bloxdLiquidSurface` livré compose cinq termes, un par fonctionnalité, en un seul endroit : le corps de profondeur (`SHALLOW_ALPHA`→`DEEP_ALPHA` selon l'épaisseur) → le mixage uniforme en incidence rasante → avec `SPARKLES` les texels fixes **ajoutent** de l'opacité (`+ glint.x · TEXEL_GLINT · TEXEL_GLINT_ALPHA` — les texels qui miroitent se lisent comme une lumière *posée sur* la surface, pas comme un décalque dessous, W8) → avec `BLOXD_SCENE_DEPTH` l'écume de rive la **maximise** (`max(alpha, foam · FOAM_OPACITY)` — l'écume n'est jamais translucide, W11) → et seulement ensuite le plancher strict et la saturation. Additionner puis maximiser, jamais de mixages imbriqués : chaque fonctionnalité apporte exactement un terme et peut être coupée sans toucher aux autres.

**Contraintes.** `bloxdOpaqueBehind()` n'est appelable que depuis les hooks surface/light, et seulement là où `BLOXD_SCENE_DEPTH` est défini — toujours les variantes liquides, jamais le terrain. Il n'existe pas d'autre tampon de profondeur : pas d'ombres douces terrain-sur-terrain issues de lui, pas de profondeur de champ.

**Réglage.** `packDeepening` 0.15–0.35 (0.2 ≈ 63 % de profondeur à 5 blocs). Les deux alphas doivent encadrer celui du jeu, sinon le plancher strict fait de l'un d'eux un mensonge ; vérifiez `s.alpha` en jeu. `packGrazingAlpha` existe parce qu'une opacité pilotée par le fresnel transforme l'eau lointaine en miroir — un terme rasant uniforme se lit davantage comme de l'eau.

**Défaillances et remèdes.** Eau noire au-dessus de son fond : vous avez utilisé `through` (une distance) là où une face du dessus voulait la chute verticale — gardez le `select`. Les rives sans écume rendent bien, mais les rives *sous* des surplombs flashent en profondeur : là, `behind.position` est le dessous du surplomb ; le fondu de profondeur de W11 s'en occupe.

## W11. Écume de rivage

**Effet obtenu.** Une bande de bulles qui épouse la rive de l'eau — suivant *la forme du rivage*, avançant et reculant, chaque texel avec son propre grain et son cycle de bulles — sans aucune information sur le rivage hormis `bloxdOpaqueBehind()`.

**Principe mathématique.** Le rayon de l'œil à travers un texel d'eau frappe la surface opaque derrière : le **côté** d'un bloc (à un x ou z entier), le **dessus** d'une berge (y entier, juste sous l'eau), ou un fond. Les classer (écarts à l'entier `abs(behind − round(behind)) < 0.05`, la normale de la face derrière départageant) dit où est le plan du rivage ; la distance du texel à ce plan, **raccourcie le long du rayon de vue** (`gap = reach · max(along/across, 1)`), est la distance de rivage que l'œil voit réellement. Une bande de `smoothstep` sur cet écart, c'est l'écume ; elle s'estompe là où le rayon devrait passer *sous* la berge (terme `deepest`), clapote avec un sinus dont la phase avance le long du rivage, et chaque texel brouille sa portée par un hash fixe (`grain`) plus un lent sinus de bulles. La hauteur des vagues pousse le bord, si bien que l'écume respire avec la houle.

```wgsl
// (pack_hashCell as in W8; pack_valueNoiseSlope's family not needed here)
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
// 0-1 through a cycle that runs a whole number of times an hour, so the
// timer's hourly wrap never jumps (bloxdSeconds() wraps at 3600 s).
fn pack_hourCycle(cyclesPerHour: f32, offset: f32) -> f32 {
    let hour = (bloxdSeconds() % 3600.0) / 3600.0;
    return fract(hour * floor(cyclesPerHour) + offset);
}

const packBlockTexels = 8.0;
const packFoamWidth = 0.7;        // blocks out from the shore
const packFoamSolid = 0.45;       // solid this share, then fading
const packFoamGrain = 0.3;        // each texel's reach varies by
const packFoamBubble = 0.08;      // and swings by, each 7.5-15 s
const packFoamLap = 0.15;         // share of width it laps by
const packFoamLapSeconds = 7.0;   // every this many seconds
const packShoreDepth = 0.8;       // bank depth where foam is gone

// Foam on a top texel, by how far its centre is from the shore its eye ray
// meets under water. Models never sit on whole blocks, so get none.
fn pack_shoreFoam(centre: vec3f, behind: vec3f, behindNormal: vec3f,
    waveHeight: f32, texel: vec3i) -> f32 {
    let view = normalize(centre - bloxdEyePosition());
    if (view.y >= 0.0) {
        return 0.0;
    }

    // What's behind is a side at a whole x or z, or the bank's top at a
    // whole y; its facing, unreliable at edges, only breaks ties.
    let below = centre.y - behind.y;
    let off = abs(behind - round(behind));
    let facing = abs(behindNormal);
    let sideX = off.x < 0.05;
    let sideZ = off.z < 0.05;
    let level = off.y < 0.05;
    let bank = level && below < 0.3;
    let side = (sideX || sideZ) && (!level || max(facing.x, facing.z) > 0.9);
    if (!bank && !side) {
        return 0.0;
    }

    // The side's plane; for the bank's top, its edge's: the nearer of the
    // whole x and z.
    let alongX = select(sideX && (!sideZ || facing.x >= facing.z),
        off.x <= off.z, bank);
    let reach = select(abs(centre.z - round(behind.z)),
        abs(centre.x - round(behind.x)), alongX);
    let across = max(select(abs(view.z), abs(view.x), alongX), 1e-4);
    let along = select(abs(view.x), abs(view.z), alongX);
    let gap = reach * max(along / across, 1.0);

    // Fades by how deep the ray from the texel's far side meets the side,
    // gone by packShoreDepth, so no ray reaches under the bank to the floor.
    let deepest = (reach + 0.5 / packBlockTexels) * -view.y / across;
    let shown = saturate(1.0 - deepest / packShoreDepth);

    // The band laps in and out, a little later further along the shore, and
    // each texel's reach has a fixed grain and bubbles on their own cycles.
    let random = pack_hashCell(texel + vec3i(0, 77, 0));
    let world = (vec3f(texel) + 0.5) / packBlockTexels;
    let lapCycle = pack_hourCycle(3600.0 / packFoamLapSeconds, 0.0);
    let lap = 1.0
        + packFoamLap * sin(bloxdTau * lapCycle + (world.x + world.z) * 0.6);
    let band = packFoamWidth * lap;
    let bubbleCycle = pack_hourCycle(240.0 + random.y * 240.0, random.z);
    let bubble = sin(bloxdTau * bubbleCycle);
    let edge = gap + (random.x - 0.5) * packFoamGrain + bubble * packFoamBubble
        - waveHeight * 0.05;
    return (1.0 - smoothstep(band * packFoamSolid, band, edge)) * shown;
}

// Wiring it in (surface hook; the light hook mixes FOAM_COLOUR by water.foam).
const packFoamOpacity = 0.9;
const packFoamColour = vec3f(0.93, 0.97, 1.0);
var<private> packFoam: f32 = 0.0;

fn bloxdLiquidSurface(s: BloxdSurfaceIn) -> BloxdSurface {
    var out = bloxdDefaultSurface(s);
    #ifdef BLOXD_SCENE_DEPTH
    if (!s.flags.emissive && normalize(s.normal).y >= 0.5) {
        let behind = bloxdOpaqueBehind();
        if (behind.hit) {
            // The facing of what's behind, from its slope across the screen.
            // Sign-independent: only abs() is ever used (see the note below).
            let across = cross(dpdx(behind.position), dpdy(behind.position));
            let behindNormal = across / max(length(across), 1e-12);
            let normal = normalize(s.normal);
            let centre = s.position;   // (the texel centre: see W8)
            let inside = floor(s.position * packBlockTexels - normal * 0.5);
            let texel = vec3i(inside)
                + bloxdRenderOffset() * i32(packBlockTexels);
            packFoam = pack_shoreFoam(centre, behind.position, behindNormal,
                0.0, texel);
            #ifdef BLOXD_ALPHA
            out.alpha = clamp(max(out.alpha,
                packFoam * packFoamOpacity), 0.0, 1.0);
            #endif
        }
    }
    #endif
    return out;
}
```

**La mise en garde sur la normale par dérivées.** `cross(dpdx(p), dpdy(p))` reconstruit la normale de la face derrière — mais l'analyseur du moteur **inverse `dpdy`** (le y écran pointe vers le bas), donc le produit vectoriel peut pointer dans la face au lieu d'en sortir. Le pack de référence n'en utilise jamais que la valeur *absolue* (départage dans la classification). Si vous avez besoin d'une orientation signée, retournez-la avec `select(n, -n, dot(n, vec3f(0.0, 1.0, 0.0)) < 0.0)` sur une géométrie connue pour être vers le haut — ou ne le faites pas : `abs()` a bien servi la référence. Calculez-la aussi **avant tout `return` anticipé**, y compris celui des émissifs : les dérivées lisent les valeurs des pixels voisins, et une invocation helper qui rend la main avant d'avoir calculé `behind` laisse la dérivée partagée du quad en déchet.

**Pourquoi `hourCycle` ?** `bloxdSeconds()` s'enroule à 3600. Un sinus de ressac indexé sur les secondes brutes saute une fois par heure ; l'indexer sur `fract(hour · floor(cyclesPerHour))` fait tourner *exactement* un nombre entier de cycles par heure, donc l'enroulement est invisible. (Motif et alternatives : [Boîte à outils mathématiques](math.md).)

**Réglage.** `packFoamWidth` 0.4–1.5 blocs ; `packFoamSolid` 0.3–0.6 façonne le bord (cœur plein, fondu rapide). `packFoamGrain` 0.3 signifie que la portée d'un texel varie de ±0.15 bloc — augmentez pour des rives caillouteuses. Un `packShoreDepth` plus petit (0.5) décolle l'écume des berges raides.

**Défaillances et remèdes.** L'écume suit la *caméra* au lieu du rivage : vous avez utilisé des positions de rendu pour `centre` mais des texels monde pour le hash — mélangez les repères et le rivage chancelle ; soyez cohérent (positions de rendu pour la géométrie, texels monde pour les hashs, c'est le mélange qui marche). Écume sous les bateaux/joueurs : ce sont des modèles — `behind` est le terrain derrière eux, donc l'écume transparaît ; acceptable. Écume annelant les îles à largeur uniforme : c'est le but — la *bande* est uniforme, pas son grain ; montez `packFoamGrain`/`packFoamBubble`.

## W12. Le passage de relais surface → light

**Effet obtenu.** Toute l'analyse du hook surface — couches, normale ridée, épaisseur, écume, reflets — livrée au hook light, qui tourne après lui **dans le même fragment**, sans rien recalculer.

**Principe mathématique.** Les deux hooks sont greffés dans le même fragment shader : le hook surface au milieu (avant le mélange de brouillard), le hook light à la fin ([Intérieurs de l'invocation des hooks](../internals/hook-invocation.md)). Une `var<private>` à portée de module (initialisée à zéro en WGSL), écrite par le hook surface, est donc lisible par le hook light pour ce même fragment. Des champs conditionnels (`#ifdef`) dans la structure gardent compilables les variantes strict et fonctions-coupées.

```wgsl
// ---- helpers: hash + noise (W1), layers + normal (W3-W4) ----
fn pack_hash2(cell: vec2f) -> f32 {
    var p3 = fract(cell.xyx * 0.1031);
    p3 = p3 + dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}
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
// PCG3D, for the shore foam's per-texel random.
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

const packWindAngle = 45.0;
const packFlowSpeed = 1.5;
const packWaveSpeed = 0.65;
const packChopFlow = 0.5;
const packWaveTilt = 0.06;
const packDriftTilt = 0.09;
const packChopTilt = 0.018;
const packFoamWidth = 0.7;
const packFoamSolid = 0.45;
const packFoamGrain = 0.3;
const packFoamBubble = 0.08;
const packFoamLap = 0.15;
const packFoamLapSeconds = 7.0;
const packShoreDepth = 0.8;

struct PackWaterLayers {
    waves: vec3f,
    rough: f32,
    drift: vec3f,
    chop: vec3f,
}
fn pack_layers(world: vec2f, time: f32) -> PackWaterLayers {
    let wind = vec2f(cos(radians(packWindAngle)), sin(radians(packWindAngle)));
    let rough = pack_valueNoiseSlope(world * 0.07
        + vec2f(time * 0.03, -time * 0.02));
    let drift = pack_valueNoiseSlope(world * 0.55
        + vec2f(time * 0.15, -time * 0.11));
    let carried = world + wind * (packFlowSpeed * packChopFlow * time);
    let chop = pack_valueNoiseSlope(carried * 2.4
        + vec2f(time * 0.7, time * 0.45));
    let t = time * packWaveSpeed;
    let swirl = pack_valueNoiseSlope(world * 0.28 + vec2f(t * 0.035, t * 0.03)).yz;
    let warped = world + vec2f(-swirl.y, swirl.x) * 0.84 + wind * (t * 0.035);
    let flowing = warped + wind * (packFlowSpeed * time);
    let phase = dot(flowing, wind) * 1.4 + t * 1.35;
    let waves = vec3f(sin(phase) * 0.38, wind * (cos(phase) * 0.38 * 1.4));
    return PackWaterLayers(waves, rough.x,
        vec3f(drift.x, drift.yz * 0.55), vec3f(chop.x, chop.yz * 2.4));
}
fn pack_rippleNormal(normal: vec3f, layers: PackWaterLayers) -> vec3f {
    if (normal.y < 0.5) {
        return normal;
    }
    let gusts = 0.65 + 0.7 * layers.rough;
    let tilt = (layers.waves.yz * packWaveTilt + layers.chop.yz * packChopTilt)
        * gusts + layers.drift.yz * packDriftTilt;
    return normalize(vec3f(tilt.x, 1.0, tilt.y));
}
// Shore foam (W11, abridged: full version above).
fn pack_shoreFoam(centre: vec3f, behind: vec3f, behindNormal: vec3f,
    waveHeight: f32, texel: vec3i) -> f32 {
    let view = normalize(centre - bloxdEyePosition());
    if (view.y >= 0.0) {
        return 0.0;
    }
    let off = abs(behind - round(behind));
    let facing = abs(behindNormal);
    let sideX = off.x < 0.05;
    let sideZ = off.z < 0.05;
    let level = off.y < 0.05;
    let bank = level && (centre.y - behind.y) < 0.3;
    let side = (sideX || sideZ) && (!level || max(facing.x, facing.z) > 0.9);
    if (!bank && !side) {
        return 0.0;
    }
    let alongX = select(sideX && (!sideZ || facing.x >= facing.z),
        off.x <= off.z, bank);
    let reach = select(abs(centre.z - round(behind.z)),
        abs(centre.x - round(behind.x)), alongX);
    let across = max(select(abs(view.z), abs(view.x), alongX), 1e-4);
    let along = select(abs(view.x), abs(view.z), alongX);
    let gap = reach * max(along / across, 1.0);
    let deepest = (reach + 0.5 / 8.0) * -view.y / across;
    let shown = saturate(1.0 - deepest / packShoreDepth);
    let random = pack_hashCell(texel + vec3i(0, 77, 0));
    let lapCycle = pack_hourCycle(3600.0 / packFoamLapSeconds, 0.0);
    let band = packFoamWidth
        * (1.0 + packFoamLap * sin(bloxdTau * lapCycle));
    let bubbleCycle = pack_hourCycle(240.0 + random.y * 240.0, random.z);
    let edge = gap + (random.x - 0.5) * packFoamGrain
        + sin(bloxdTau * bubbleCycle) * packFoamBubble - waveHeight * 0.05;
    return (1.0 - smoothstep(band * packFoamSolid, band, edge)) * shown;
}

const packReflectivity = 0.6;

// What the surface hook leaves the light hook.
struct PackWaterSurface {
    layers: PackWaterLayers,
    centre: vec3f,    // of the fragment's texel
    toEye: vec3f,     // from there
    rippled: vec3f,   // the normal, tilted by the layers
    thickness: f32,   // of the water the eye looks through
    foam: f32,        // with BLOXD_SCENE_DEPTH, else 0
    sheen: f32,
}
var<private> packWater: PackWaterSurface;

const packBlockTexels = 8.0;

// The centre of the texel a point on a face is in, on the face's plane.
fn pack_texelCentre(position: vec3f, normal: vec3f) -> vec3f {
    let texel = floor(position * packBlockTexels - normal * 0.5);
    let centre = (texel + 0.5) / packBlockTexels;
    return centre - normal * dot(centre - position, normal);
}

fn bloxdLiquidSurface(s: BloxdSurfaceIn) -> BloxdSurface {
    var out = bloxdDefaultSurface(s);
    #ifdef BLOXD_SCENE_DEPTH
    // Before any return, as derivatives read neighbouring pixels: helper
    // invocations must reach this line too (see the W11 caveat).
    let behind = bloxdOpaqueBehind();
    let across = cross(dpdx(behind.position), dpdy(behind.position));
    let behindNormal = across / max(length(across), 1e-12);
    #endif
    if (s.flags.emissive) {
        return out;
    }
    let normal = normalize(s.normal);
    let top = normal.y >= 0.5;
    let centre = pack_texelCentre(s.position, normal);
    let world = centre + vec3f(bloxdRenderOffset());

    var layers = PackWaterLayers(vec3f(0.0), 0.0, vec3f(0.0), vec3f(0.0));
    if (top) {
        layers = pack_layers(world.xz, bloxdSeconds() % 3600.0);
    }
    let eye = bloxdEyePosition();
    #ifdef BLOXD_SCENE_DEPTH
    let through = behind.distance - length(eye - s.position);
    let depth = select(through, s.position.y - behind.position.y, top);
    let thickness = select(64.0, max(depth, 0.0), behind.hit);
    var foam = 0.0;
    if (top && behind.hit) {
        let inside = floor(s.position * packBlockTexels - normal * 0.5);
        let texel = vec3i(inside)
            + bloxdRenderOffset() * i32(packBlockTexels);
        foam = pack_shoreFoam(centre, behind.position, behindNormal,
            layers.waves.x, texel);
    }
    #else
    let thickness = 3.0;
    let foam = 0.0;
    #endif
    let toEye = normalize(eye - centre);
    let rippled = pack_rippleNormal(normal, layers);
    packWater = PackWaterSurface(layers, centre, toEye, rippled,
        thickness, foam, 0.0);
    out.colour = s.colour;
    #ifdef BLOXD_ALPHA
    out.alpha = mix(0.45, 0.82, 1.0 - exp(-thickness * 0.6));
    #ifdef BLOXD_SCENE_DEPTH
    out.alpha = clamp(max(out.alpha, foam * 0.9), 0.0, 1.0);
    #endif
    #endif
    return out;
}

const packFoamColour = vec3f(0.93, 0.97, 1.0);

fn bloxdLiquidLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    if (l.flags.emissive) {
        // Glowing liquids (lava) light themselves: plain solid lighting.
        return bloxdDefaultLight(s, l);
    }
    var out = bloxdDefaultLight(s, l);
    // Almost fully fogged: the game's colour will do.
    if (1.0 - l.fogAlpha < 0.02) {
        return out;
    }
    // Only on faces seen from outside the water.
    if (dot(normalize(l.normal), packWater.toEye) > 0.0) {
        let n = packWater.rippled;
        let mirrored = reflect(-packWater.toEye, n);
        out.colour = out.colour * 0.9 + mirrored * 0.1 * packReflectivity;
        #ifdef BLOXD_SCENE_DEPTH
        out.colour = mix(out.colour, packFoamColour, packWater.foam);
        #endif
    }
    return out;
}
```

**Les règles du passage de relais.**
- Le hook light tourne après le hook surface *pour le même fragment* — ne le supposez jamais d'un fragment ou d'un draw à l'autre.
- Une `var<private>` démarre à zéro : un pack dont la variante est sans hook surface (ou qui rend la main avant d'écrire) lit quand même des zéros sains.
- Écrivez la structure **avant** tout `return` anticipé, sinon les invocations helper des fragments suivants peuvent empoisonner les dérivées (la mise en garde de W11) et votre propre hook light lit des zéros périmés.
- Champs conditionnels : enveloppez les champs en plus dans `#ifdef` exactement comme le font les structures du moteur ([Préprocesseur](../api/preprocessor.md)).

**Défaillances et remèdes.** Des valeurs de l'image précédente clignotent : vous avez écrit la globale dans une branche qui ne tourne pas pour chaque fragment — écrivez un défaut complet à chaque appel. Eau blanche vue de l'intérieur : le contrôle d'extérieur `dot(normal, toEye) > 0` est inversé pour votre convention de normales.

## Tableau de réglage (valeurs de référence, pas des normes)

Les constantes d'eau du pack de référence — chaque valeur est le *choix* de ce pack, listée avec sa plage fonctionnelle pour que vous puissiez la régler pour votre propre ciel et votre propre vent au lieu de l'hériter à l'aveugle :

| Constante | Référence | Plage | Contrôle |
|---|---|---|---|
| `WAVE_SPEED` / `FLOW_SPEED` | 0.65 / 1.5 | 0.3–1.2 / 0.5–3 | vitesse d'animation / dérive sous le vent (blocs/s) |
| `WAVE_TILT` / `DRIFT_TILT` / `CHOP_TILT` | 0.06 / 0.09 / 0.018 | 0.03–0.15 | inclinaison de la normale par couche |
| `WIND_ANGLE` / `WIND_STRENGTH` | 45° / 0.66 | 0–360° / 0–1 | direction du vent / mise à l'échelle anneaux + écume |
| `RING_STRENGTH` | 0.35 | 0–1 | amplitude des anneaux |
| `REFLECTIVITY` | 0.6 | 0.3–0.9 | part du ciel miroité dans le mélange |
| `SUN_GLINT` | 0.5 | 0.2–1.0 | lobes du reflet |
| `TEXEL_GLINT_SHARE` / `TEXEL_GLINT_FOCUS` / `TEXEL_GLINT_ALPHA` | 0.3 / 450 / 0.6 | 0.15–0.5 / 300–700 / 0.3–0.8 | texels épars qui reflètent / leur largeur / l'opacité qu'ils ajoutent |
| `SHALLOW_TINT` / `DEEP_TINT` / `DEEPENING` | voir W10 | — | couleurs et vitesse d'absorption |
| `SHALLOW_ALPHA` / `DEEP_ALPHA` / `GRAZING_ALPHA` | 0.45 / 0.82 / 0.5 | — | opacité, profondeur et angle rasant |
| `WHITECAP_STRENGTH` / `CREST_GLOW_STRENGTH` / `DRIFT_FOAM_STRENGTH` | 0.08 / 0.5 / 0.32 | 0–0.3 / 0–1 / 0–0.6 | les couches de W9 |
| `FOAM_WIDTH` / `FOAM_SOLID` / `FOAM_GRAIN` / `FOAM_BUBBLE` / `FOAM_LAP` | voir W11 | — | la bande de rivage |

## Notes de performance

- Le système complet ne coûte **aucune lecture de texture** : 4 hashs par pente de bruit × ~6 pentes + 6 sinus par fragment. Sur le conseil de la référence, exempt de mesure : livrez d'abord les houles et un reflet ; ajoutez des couches et re-mesurez ([Performance](../guides/performance.md)).
- Coupez par distance : le terme de scintillement de la référence s'estompe de 24→70 blocs (`near`) ; faites de même pour les anneaux et les reflets de texels.
- La sortie anticipée sur `fogAlpha` dans le hook light saute tout l'ombrage quand le brouillard a déjà gagné — de l'eau d'horizon quasi gratuite.
- Les interrupteurs `#ifdef` (`SPARKLES`, `RINGS`, …) sont des interrupteurs de rédaction pour *vous* : ils changent le pack que vous livrez, pas le coût à l'exécution d'un pack (chaque position d'interrupteur est un pack compilé différent).

## Voir aussi

- [Rendre l'eau d'aspect naturel](../guides/water.md) — les bases fresnel/reflet sur lesquelles cette page bâtit
- [Recettes de liquides](liquids.md) — des effets simples à l'échelle de l'étang
- [Boîte à outils mathématiques](math.md) — les hashs, bruits et cycles utilisés ici
- [Architecture d'un pack](../guides/architecture.md) — le passage de relais surface→light en contexte
- [Recettes de ciel, soleil et lune](sky.md) — le ciel que votre miroir privé imite
