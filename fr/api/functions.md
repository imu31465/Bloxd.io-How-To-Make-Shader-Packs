# Fonctions

> API cible : 5 · Type : référence technique

Toutes les fonctions que fournit l'en-tête. L'API de textures (`bloxdTexel` / `bloxdTextureSize` / `bloxdTexelNeighbourhood` / `bloxdTextureId*`) est couverte dans [API de textures](texture-api.md), y compris la fonction spéciale `bloxdOpaqueBehind`.

## Fonctions d'image (même valeur pour toute l'image)

La note de l'en-tête lui-même : *« These functions return the same value for the entire frame. »* Elles lisent l'uniform `bloxdPackInputs`, elles sont donc aussi appelables depuis les hooks de sommet et les fonctions à portée de module.

### bloxdEyePosition

```wgsl
fn bloxdEyePosition() -> vec3f
```

- **Renvoie** : la position de rendu de la caméra
- **Appelable depuis** : tous les hooks + les fonctions à portée de module
- **Usages** : vecteurs de vue (`normalize(l.position - bloxdEyePosition())`), rim light, calculs de distance

### bloxdRenderOffset

```wgsl
fn bloxdRenderOffset() -> vec3i
```

- **Renvoie** : un décalage en blocs entiers ; **position de rendu + ce décalage = position monde**
- **Signification** : change à mesure que le joueur se déplace ; le mécanisme qui garde les positions de rendu proches de 0,0,0
- **Usages** : `bloxdWorldPosition()` le lit en interne

### bloxdSunDirection

```wgsl
fn bloxdSunDirection() -> vec3f
```
- **Renvoie** : vecteur unitaire dirigé vers le soleil en orientation monde ; **zéro lorsque le monde n’a pas de soleil**.
- **Faits importants** :
  - Lorsque cette fonction renvoie un vecteur non nul, la direction de la lune est `-bloxdSunDirection()`. Si elle renvoie zéro, la direction réelle de la lune est inconnue.
  - **Ne passez jamais le vecteur nul à `normalize`**. Vérifiez `dot(d, d) < 1e-8` et prévoyez une direction fixe en remplacement.
  - Le moteur ne fournit pas de cycle jour/nuit automatique. Dans le ciel Earth par défaut, le soleil reste près de `(−0.56, 0.81, −0.18)` (élévation ≈ 54°). Chaque monde peut implémenter son propre cycle en mettant à jour `inclination`, ce qui modifie les directions du soleil et de la lune.
- **Usages** : température de couleur, direction de la lumière, détection du soleil et effets de clair de lune ambiant.

### bloxdShadowDirection

```wgsl
fn bloxdShadowDirection() -> vec3f
```

- **Renvoie** : vecteur unitaire de la direction dans laquelle voyage la lumière qui porte les ombres de `bloxdShadow` (orientation monde). Du soleil le jour (ou du skybox), de la lune la nuit. **Ne pointe jamais vers le haut** (0 quand le soleil est à l'horizon)
- **Usages** : un éclairage qui garde ombres et lumière alignées — [Ombres](../guides/shadows.md)

### bloxdSeconds

```wgsl
fn bloxdSeconds() -> f32
```

- **Renvoie** : secondes depuis le chargement de la page
- **Précision** : en f32, inférieure à la milliseconde pendant les 4,5 premières heures
- **Usages** : animation ; minuteurs récurrents via `bloxdSeconds() % period`
- **Note** : contrairement au `bloxdTime()` de v2 (boucle à 3600 s), il ne boucle jamais

### bloxdLit

```wgsl
// Whether block and sky lighting is on. When it's off, BloxdLightIn's
// blockLight and heldLight are 0, and its skyLight and light colours are 1.
fn bloxdLit() -> bool
```

- **Renvoie** : si l'éclairage de bloc et de ciel est activé
- **Nouveau en v5** : le test à l'exécution qui remplace la scission à la compilation `#ifdef BLOXD_LIGHTING` de v4
- **Garanties quand c'est coupé** (note d'en-tête) : `blockLight` et `heldLight` valent 0, `skyLight` et les couleurs de lumière (`ambientLightColour` / `skyLightColour`) valent 1
- **Usages** : conditionner le code d'éclairage :

```wgsl
fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    if (!bloxdLit()) { return bloxdDefaultLight(surface, light); }
    var out = bloxdDefaultLight(surface, light);
    // ... lighting-enabled processing
    return out;
}
```

Utiliser `BLOXD_LIGHTING` produit *« BLOXD_LIGHTING was removed in apiVersion 5; test bloxdLit() in code instead. »*

## Transformations de coordonnées

### bloxdWorldPosition

```wgsl
// Convert a render position to a world position, with possible f32 inaccuracy.
fn bloxdWorldPosition(position: vec3f) -> vec3f
```

- **Argument** : une position de rendu
- **Renvoie** : la position monde (`position + vec3f(bloxdRenderOffset())`)
- **Note** : le f32 a une précision finie, donc les coordonnées lointaines peuvent porter une erreur (note d'en-tête : *« with possible f32 inaccuracy »*)

### `bloxdFragmentBlockPosition`

```wgsl
fn bloxdFragmentBlockPosition(position: vec3f, normal: vec3f) -> vec3i
```

Cette fonction **ne fait plus partie de l'en-tête documenté** (elle y fut jusqu'à v4), mais le moteur l'accepte toujours et continue d'injecter une définition :

- **Validateur** : elle figure toujours dans la table des signatures en production, donc la validation de noms passe dans chaque hook (hooks de sommet compris)
- **Exécution** : le générateur de code injecte toujours une définition dans les modules terrain/liquide et dans les deux programmes de modèle — terrain/liquide reçoivent `vec3i(floor(position - normal * 0.5)) + bloxdRenderOffset()`, les modèles reçoivent une variante avec décalage d'1/64 de bloc qui aligne les modèles de blocs posés sur leur cellule
- **Prudence** : c'est une fonction interne privée, elle peut disparaître sans préavis dans une future version — utilisez `bloxdWorldPosition()` pour les valeurs continues et `flags` pour « quel bloc » (pour son exclusion de l'en-tête, voir [Historique des versions : v5](../history/v5.md))

Les packs écrits pour v4 qui l'appellent continuent de fonctionner. Ne l'adoptez pas dans du nouveau code.

## Fonctions par défaut (le comportement propre du moteur)

### bloxdDefaultVertex

```wgsl
fn bloxdDefaultVertex(vertex: BloxdVertexIn) -> BloxdVertex
// impl: return BloxdVertex(vertex.position);
```

### bloxdDefaultSurface

```wgsl
fn bloxdDefaultSurface(surface: BloxdSurfaceIn) -> BloxdSurface
```

Transmet `colour`, transmet `enchantColour` / `overlayColour` sans modification, met `emission` à zéro (et transmet `alpha` dans les variantes `BLOXD_ALPHA`). **Les structures de sortie ne peuvent être construites que par cette fonction.**

### bloxdDefaultLight

```wgsl
fn bloxdDefaultLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight
// impl:
//   let lit = bloxdLitColour(surface, light);
//   return BloxdLight(bloxdApplyFog(lit + surface.emission, light));
```

Littéralement « appliquer la recette du moteur, puis appliquer le brouillard au résultat augmenté de l'émission ».

### bloxdDefaultSkyLight

```wgsl
fn bloxdDefaultSkyLight(sky: BloxdSkyIn) -> BloxdSky
```

Renvoie la couleur du ciel « terre » à `sky.position`, calculée à partir des réglages de ciel du jeu (`luminance` jusqu'à `tint`) exactement comme le moteur le dessine. Pour faire un ciel à vous, partez de cette valeur de retour et écrasez la couleur ([Hooks de shader : le hook Sky](hooks.md#le-hook-sky-bloxdskylight)).

## Fonctions de la recette d'éclairage

La recette d'éclairage propre du moteur, documentée comme WGSL appelable — composez ou surchargez les étages individuellement. Explications et diagramme de flux : [Éclairage](lighting.md).

| Fonction | Signature | Rôle |
|---|---|---|
| `bloxdShading` | `(light: BloxdLightIn) -> vec3f` | comment le matériau et l'angle de la face l'éclairent (Lambert × diffuse + emissive + ambient, clampé 0–1) |
| `bloxdWorldLight` | `(light: BloxdLightIn) -> vec3f` | la lumière du monde à cet endroit (la plus brillante de bloc/ciel/main, `ambientLightColour` comme plancher) |
| `bloxdLitColour` | `(surface: BloxdSurface, light: BloxdLightIn) -> vec3f` | la couleur de la surface éclairée comme le moteur le fait (avant émission et brouillard) |
| `bloxdApplyFog` | `(colour: vec3f, light: BloxdLightIn) -> vec3f` | appliquer le brouillard de ce fragment (`mix(colour, fogColour, fogAlpha)`) |

## Fonctions d’ombres

L’API v5 a ajouté à l’API des packs le vrai système d’ombres soleil/lune du moteur — des ombres projetées qui suivent le soleil, portées par les blocs, joueurs, mobs et objets. `bloxdShadow`, `bloxdAirShadow` et `bloxdAirShadowSteps` sont **injectées dans le module compilé de chaque pack** (comme `bloxdFragmentBlockPosition`) et figurent dans la table de fonctions du validateur, mais pas dans le texte lisible de l’en-tête.

### bloxdShadow

```wgsl
fn bloxdShadow() -> f32
```

- **Renvoie** : la lumière de soleil ou de lune atteignant ce fragment — **0 à l’ombre, 1 éclairé** — *nouveau dans API v5*
- Qui les porte : **blocs, joueurs, mobs et objets** (l’objet tenu en vue première personne est exclu à dessein)
- Comportement (littéral de la description du validateur) : s’estompe vers 0 quand le soleil ou la lune descend ou que la face se détourne ; **1 sur les faces `flags.emissive`** ; la lumière suit `bloxdShadowDirection()`, donc des ombres existent même sous un ciel sans soleil
- **Appelable depuis** : hooks surface / light
- Recette : `let sun = mix(shadowColour, litColour, bloxdShadow());` — voir [Ombres](../guides/shadows.md)

### bloxdAirShadow

```wgsl
fn bloxdAirShadow(t: f32) -> f32
```

- **Renvoie** : comme `bloxdShadow()`, mais en un point **entre la caméra (t = 0) et ce fragment (t = 1)** — *nouveau dans API v5* — pour les rais de lumière
- Seuls les blocs les portent (pas les joueurs/mobs), floutées à des blocs entiers ; `t` est borné à 0–1
- Recette : échantillonner plusieurs `t` le long du rayon de vue et accumuler — [Ombres](../guides/shadows.md)

### bloxdAirShadowSteps

```wgsl
fn bloxdAirShadowSteps(offset: f32, count: u32) -> f32
```

- **Renvoie** : la moyenne de `bloxdAirShadow((i + offset) / count)` pour `i = 0 à count - 1`, **en un seul appel** — le raccourci pour les rais de lumière
- Bornage des arguments (littéral de la description du validateur) : `offset` est borné à 0–1, `count` à 1 à 2²⁴
- **Appelable depuis** : hooks surface / light
- Recette : découpez le rayon de vue en `count` pas et laissez un seul appel à `bloxdAirShadowSteps` faire l’échantillonnage — plus simple que plusieurs appels à `bloxdAirShadow`

## Ciel, nuages et bruit

### bloxdSky

```wgsl
fn bloxdSky(direction: vec3f) -> vec3f
```

- **Renvoie** : la couleur du ciel dans une direction — p. ex. pour les reflets. Ce que `bloxdSkyLight` renvoie sous le ciel « terre », ou la couleur du skybox dans les jeux qui en ont un. Il comprend le petit disque solaire du ciel « terre », mais pas le soleil, la lune, les étoiles ni le brouillard dessinés sur le ciel (dans les aperçus UI, une seule couleur de jour)
- **Note** : là où `bloxdSkyLight` discard, l’appelant discard aussi
- **Appelable depuis** : hooks surface / light (**autres que `bloxdSkyLight`**) et les fonctions que ces hooks appellent

### bloxdSetCloudCover

```wgsl
fn bloxdSetCloudCover(cover: f32)
```

- **Signification** : définit la proportion de ce pixel de ciel qui est couverte, de 0 (dégagé, le défaut) à 1 ; c’est le dernier appel qui compte. Les étoiles, le soleil et la lune ne se montrent que par la part laissée dégagée
- **Appelable depuis** : le hook sky uniquement (via `bloxdSky`, il ne fait rien)
- **Recettes** : [cacher le soleil natif derrière un remplacement](../recipes/sky.md), [des nuages qui s’approprient le soleil](../recipes/clouds.md)

### Fonctions de bruit (8)

L’en-tête fournit des fonctions de bruit qui lisent la texture de bruit (`bloxdNoiseTexture` / `bloxdNoiseSampler` — liée par le moteur). Appelables depuis tous les hooks et les fonctions à portée de module :

| Fonction | Signature | Caractéristiques |
|---|---|---|
| `bloxdValueNoise2d` | `(p: vec2f) -> vec4f` | bruit de valeurs lisse ; 4 canaux indépendants (chacun 0–1) ; se répète tous les 256 en x et y |
| `bloxdValueNoise2dLattice` | `(point: vec2i) -> vec4f` | valeurs aléatoires aux coordonnées entières (256 niveaux) ; un hash bon marché ; se répète tous les 256 |
| `bloxdValueNoise3d` | `(p: vec3f) -> vec4f` | bruit de valeurs 3D ; se répète tous les 256 le long de x, y et z |
| `bloxdValueNoise2dSlope` | `(p: vec2f) -> vec3f` | `bloxdValueNoise2d(p).x` et sa pente (d/dx, d/dy) en une seule lecture |
| `bloxdGradientNoise2d` | `(p: vec2f) -> f32` | bruit simplex (à gradient), centré sur 0,5, 0–1 ; se répète environ tous les 209 en directions obliques |
| `bloxdGradientNoise2dPeriodic` | `(p: vec2f, period: vec2f, seed: vec2i) -> vec2f` | simplex 2D qui se pave chaque period (les deux > 0) ; 2 canaux indépendants ; boucles sans couture |
| `bloxdGradientNoise3d` | `(p: vec3f) -> f32` | simplex 3D ; répétition la plus courte environ 34 en directions obliques |
| `bloxdGradientNoise4d` | `(p: vec4f) -> f32` | simplex 4D ; boucles 2D sans couture avec le temps sur un cercle en z et w |

### Lecture de la texture de nuages (3)

Elles lisent la texture de nuages définie par le hook `bloxdCloudTexture` (inutilisables sans lui) :

| Fonction | Signature | Rôle |
|---|---|---|
| `bloxdCloudTexel` | `(texel: vec2i) -> f32` | la valeur de la texture de nuages à ce texel (avec enroulement) |
| `bloxdCloudSignedDistance` | `(texel: vec2i) -> f32` | distance signée, en texels, jusqu’au texel le plus proche de l’autre sorte (bornée à ±16) |
| `bloxdCloudSignedDistanceAhead` | `(texel: vec2i, direction: vec2f) -> f32` | `bloxdCloudSignedDistance` en ne comptant que les texels devant — une marche dans cette direction peut sauter ses `|r| - 1` prochains pas |

Les recettes fonctionnelles pour tout cela — précalcul, peinture du ciel, ombres au sol — vivent dans [Recettes de nuages](../recipes/clouds.md).

## Fonctions spéciales

### bloxdOpaqueBehind

```wgsl
fn bloxdOpaqueBehind() -> BloxdOpaqueBehind
```

- **Renvoie** : `BloxdOpaqueBehind` (`hit: bool`, `position: vec3f`, `distance: f32`)
- **Appelable depuis** : uniquement les hooks surface / light (la texture de profondeur est FRAGMENT-only)
- **Garde** : `#ifdef BLOXD_SCENE_DEPTH` (défini dans les variantes liquides)
- **Signification** : la face opaque derrière ce fragment (terrain vu à travers l'eau) ; `hit == false` pour le ciel
- **Renommage depuis v2** : `found` → `hit`
- **Pour aller plus loin** : [Historique des versions : v3](../history/v3.md), « bloxdOpaqueBehind : l'implémentation exacte », et [Fonctionnement interne du moteur](../internals/rendering-pipeline.md)

## Voir aussi

- Utiliser les fonctions d'éclairage et leur ordre → [Éclairage](lighting.md)
- Fonctions de textures → [API de textures](texture-api.md)
- La disposition de l'uniform `bloxdPackInputs` → [Format de pack](pack-format.md)
