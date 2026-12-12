# Hooks de shader

> API cible : 5 · État : Verified

Un shader pack peut définir **10 hooks** : 3 cibles de rendu (Terrain / Liquid / Model) × 3 étapes du pipeline (Vertex / Surface / Light), plus le hook Sky pour le ciel « terre ». Tous sont facultatifs. Lorsqu’un hook n’est pas défini, le moteur utilise son implémentation par défaut. Le hook `bloxdCloudTexture` précalcule en outre la texture de nuages (nécessaire seulement pour utiliser les fonctions de texture de nuages).

## Les hooks

| Hook | Étape | Ce qu'il fait |
|---|---|---|
| `bloxdTerrainVertex` | terrain · vertex | Animation de sommets du terrain. **Ne peut pas tourner dans les jeux stricts** |
| `bloxdTerrainSurface` | terrain · surface | Couleur, alpha, émission, enchantement, superposition du terrain |
| `bloxdTerrainLight` | terrain · light | Couleur finale du terrain — la dernière étape du fragment |
| `bloxdLiquidVertex` | liquid · vertex | Animation de sommets de l'eau. **exige une garde contre les jeux stricts** |
| `bloxdLiquidSurface` | liquid · surface | Couleur, alpha, émission de l'eau |
| `bloxdLiquidLight` | liquid · light | Couleur finale de l'eau |
| `bloxdModelVertex` | model · vertex | Animation de sommets des modèles de blocs / objets / entités. **exige une garde contre les jeux stricts** |
| `bloxdModelSurface` | model · surface | Couleur, alpha, émission, enchantement, superposition des modèles |
| `bloxdModelLight` | model · light | Couleur finale des modèles |
| `bloxdSkyLight` | sky | Couleur du ciel « terre ». Les skyboxes et le soleil, la lune et les étoiles n'ont pas de hook |
| `bloxdCloudTexture` | texture de nuages | Précalcule la texture de nuages 512×512 texel par texel (requis pour utiliser les fonctions de texture de nuages) |

Signatures (les types doivent correspondre exactement ; les noms de paramètres sont libres) :

```wgsl
fn bloxdTerrainVertex(vertex: BloxdVertexIn) -> BloxdVertex;
fn bloxdTerrainSurface(surface: BloxdSurfaceIn) -> BloxdSurface;
fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight;
// bloxdLiquid* / bloxdModel* take the same types

fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky;
```

## Cibles de rendu

- **Terrain** — tous les blocs sauf l'eau et les modèles de blocs
- **Liquid** — l'eau
- **Model** — modèles de blocs (dalles, escaliers, plantes en plans croisés), objets tenus/lâchés/lancés, joueurs, mobs, PNJ, armures, cosmétiques
- **Sky** — le ciel « terre » (le ciel que la plupart des jeux affichent). Les skyboxes et le soleil, la lune et les étoiles n'ont pas de hook

**Important** : si un pack ne définit aucun hook Liquid, **aucun hook Terrain ne tourne non plus sur l'eau** (l'eau est gérée par les seuls hooks Liquid). Cela diffère du comportement d'avant la v4, où le liquide retombait sur les hooks de terrain.

## Comportement par défaut et partage de code

- Un hook non défini signifie que cette étape utilise le comportement par défaut du moteur (même comportement que `bloxdDefaultVertex` / `bloxdDefaultSurface` / `bloxdDefaultLight` / `bloxdDefaultSkyLight`)
- **Pour partager du code entre hooks**, définissez une fonction à portée de module et appelez-la depuis les deux :

```wgsl
fn applyWarmth(s: BloxdSurfaceIn) -> BloxdSurface {
    var out = bloxdDefaultSurface(s);
    out.colour *= vec3f(1.04, 1.0, 0.96);
    return out;
}

fn bloxdTerrainSurface(surface: BloxdSurfaceIn) -> BloxdSurface {
    return applyWarmth(surface);
}

fn bloxdModelSurface(surface: BloxdSurfaceIn) -> BloxdSurface {
    return applyWarmth(surface);
}
```

## Modèle de pack par défaut (gabarit officiel à 10 hooks)

Le gabarit de départ inclut les hooks de lumière et le hook Sky, mot à mot :

```wgsl
// Every hook here returns its engine default. Modify the return values to start
// building a shader pack. If you delete a hook, the default is used instead.

// All blocks but water and block models use terrain hooks.
#ifndef BLOXD_STRICT
// Strict games keep terrain where it is. Without the #ifndef, this hook would
// turn the whole shader pack off there.
fn bloxdTerrainVertex(vertex: BloxdVertexIn) -> BloxdVertex {
    return bloxdDefaultVertex(vertex);
}
#endif

fn bloxdTerrainSurface(surface: BloxdSurfaceIn) -> BloxdSurface {
    return bloxdDefaultSurface(surface);
}

fn bloxdTerrainLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    return bloxdDefaultLight(surface, light);
}

// Water uses liquid hooks. To share code with another hook, define a function
// and call it from both places.
#ifndef BLOXD_STRICT
fn bloxdLiquidVertex(vertex: BloxdVertexIn) -> BloxdVertex {
    return bloxdDefaultVertex(vertex);
}
#endif

fn bloxdLiquidSurface(surface: BloxdSurfaceIn) -> BloxdSurface {
    return bloxdDefaultSurface(surface);
}

fn bloxdLiquidLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    return bloxdDefaultLight(surface, light);
}

// Models: block models such as slabs and plants, items, players and mobs.
#ifndef BLOXD_STRICT
fn bloxdModelVertex(vertex: BloxdVertexIn) -> BloxdVertex {
    return bloxdDefaultVertex(vertex);
}
#endif

fn bloxdModelSurface(surface: BloxdSurfaceIn) -> BloxdSurface {
    return bloxdDefaultSurface(surface);
}

fn bloxdModelLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    return bloxdDefaultLight(surface, light);
}

// The Earth sky, which most games show, uses the sky hook. Skyboxes and the
// sun, moon and stars don't use hooks.
fn bloxdSkyLight(sky: BloxdSkyIn) -> BloxdSky {
    return bloxdDefaultSkyLight(sky);
}
```

Les commentaires du gabarit constituent les orientations de conception : modifiez les valeurs de retour pour commencer à construire ; supprimer un hook restaure le comportement par défaut ; les jeux stricts gardent le terrain en place ; partagez le code au moyen de fonctions ; le ciel « terre » utilise le hook sky, les skyboxes et le soleil, la lune et les étoiles non.

## Conventions d'écriture

- **Ne construisez jamais les structures de sortie directement** (`BloxdSurface(...)` échoue à la validation). Partez toujours de `bloxdDefaultSurface(s)` / `bloxdDefaultLight(s, l)` / `bloxdDefaultVertex(v)` et modifiez les champs. Le premier argument du hook de lumière étant déjà du type de sortie, `var out = s;` fonctionne aussi
- Un `var x: BloxdSurface;` nu (simple annotation de type) est également une erreur de validation
- Les paramètres des hooks sont **en lecture seule**. Copiez d'abord (`var sv = s;`)
- Vous ne pouvez pas utiliser d'identifiants commençant par `bloxd` (insensible à la casse), à l'exception des noms de fonctions de hook (`bloxd<Terrain|Liquid|Model><Vertex|Surface|Light>`, `bloxdSkyLight`, `bloxdCloudTexture`)
- Écrivez les constantes avec `const` (`#define` ne prend pas de valeur)

Pour chaque champ que chaque hook peut lire et écrire, voir [Structures](../api/structures.md).
