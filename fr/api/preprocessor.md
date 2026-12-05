# Préprocesseur

> API cible : 5 · État : Analyzed (restauré depuis le validateur en production)

La compilation conditionnelle ne prend en charge que `#define NAME` (sans valeur) / `#ifdef` / `#ifndef` / `#else` / `#endif`. Le `#` se place en début de ligne (à l'intérieur des fonctions, c'est permis). La correspondance des noms de flags ne distingue pas la casse ; un nom erroné dans un `#ifdef` fait que le message d'erreur liste l'ensemble officiel.

## Flags définis par le pack

`#define NAME` déclare un flag **à vous** ; testez-le avec `#ifdef` / `#ifndef` n'importe où dans le pack — y compris depuis un *autre fichier* :

```wgsl
// light.wgsl — teste SHADOWS, que pack.wgsl définit
#ifdef SHADOWS
fn packSunShadow() -> f32 { return bloxdShadow(); }
#endif
```

**Les flags sont définis pour le pack entier.** Le préprocesseur rassemble chaque `#define` de chaque fichier *avant* d'évaluer le moindre `#ifdef` — l'ordre des fichiers ne compte donc jamais pour les flags. Le pack de référence définit ses six interrupteurs dans `pack.wgsl`, et `light.wgsl` — qui se classe *avant* `pack.wgsl` dans la concaténation par chemin du chargeur — teste `#ifdef SHADOWS` sans la moindre difficulté ([Structure du pack](../getting-started/pack-structure.md)). Un interrupteur vit là où il se lit le mieux ; il n'a pas à précéder ses usages.

Un `#ifdef` sur un flag que votre pack ne définit jamais s'évalue simplement à **false** — c'est précisément ainsi qu'un interrupteur de fonctionnalité désactive une fonctionnalité (commentez la ligne `#define`, chaque bloc protégé disparaît). L'exception, ce sont les noms réservés : le préfixe `bloxd` est réservé au moteur, donc tester un nom orthographié `bloxd` qui n'est pas l'un des trois macros officielles fait échouer la validation et le message liste l'ensemble officiel.

Les règles, dans les mots du validateur :

- **Pas de valeurs.** *"#define takes only a flag name; values use const."* Un flag est on/off ; le nombre, c'est un `const` qui le porte.
- **Les noms du moteur sont interdits.** *"Names starting with bloxd, in any case, are reserved for the engine, so packs can't #define them."*
- **Pas de defines dans les conditionnels.** *"#define can't be inside #ifdef, #ifndef or #else; flags are defined for the whole pack."* Un flag ne peut pas être conditionnel, et il n'existe ni `#undef` ni `#elif`.
- **Seules les cinq directives existent.** Toute autre ligne en `#` : *"A line starting with # must be #define, #ifdef, #ifndef, #else or #endif."* / *"`<name>` isn't supported; packs can use #define, #ifdef, #ifndef, #else and #endif."*
- **Un seul `#else` par bloc.** Un second : *"This #ifdef or #ifndef already has an #else."* Un `#else`/`#endif` orphelin : *"… has no #ifdef or #ifndef to belong to."*

> Le pack de référence transforme chacune de ses six fonctionnalités en un flag (`SHADOWS`, `SCENE_DEPTH`, `SPARKLES`, `RINGS`, `ICE_GLINTS`, `CLOUDS`) pour que code, constantes et coût disparaissent ensemble dès qu'on commente une seule ligne ([Architecture du pack](../guides/architecture.md)).

## Macros définies (3)

| Macro | Définie dans | Usage typique |
|---|---|---|
| `BLOXD_STRICT` | variantes de jeu strict (strict.terrain / strict.liquid / strict.model) | `#ifndef BLOXD_STRICT` autour des hooks de vertex entiers et de `discard` |
| `BLOXD_ALPHA` | variantes où `BloxdSurface.alpha` existe — tout liquide + terrain/modèle non strict | encadrer le code qui touche à alpha |
| `BLOXD_SCENE_DEPTH` | toutes les variantes de liquide | encadrer les appels à `bloxdOpaqueBehind()` |

## Matrice macros × variantes

| Variante | `BLOXD_STRICT` | `BLOXD_ALPHA` | `BLOXD_SCENE_DEPTH` |
|---|---|---|---|
| `allow.terrain` | – | ✓ | – |
| `allow.liquid` | – | ✓ | ✓ |
| `allow.model` | – | ✓ | – |
| `allow.sky` | – | ✓ | – |
| `strict.terrain` | ✓ | – | – |
| `strict.liquid` | ✓ | ✓ | ✓ |
| `strict.model` | ✓ | – | – |
| `strict.sky` | ✓ | – | – |

Les différences terrain / liquide / modèle / ciel sont des **programmes séparés, pas des macros** — `#ifdef BLOXD_TERRAIN` n'existe pas.

## Macros supprimées

- **`BLOXD_LIGHTING`** — supprimée en v5. L'état de l'éclairage est une question d'exécution pour [`bloxdLit()`](lighting.md#bloxdlit--la-porte), pas une branche de compilation. L'utiliser fait échouer la validation avec :

> *"BLOXD_LIGHTING was removed in apiVersion 5; test bloxdLit() in code instead."*

Motif de migration v4 :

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

## Exemple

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

## Les macros façonnent les structures

- `BloxdSurface.alpha` n'existe qu'à l'intérieur de `#ifdef BLOXD_ALPHA`
- `bloxdOpaqueBehind()` n'est appelable qu'à l'intérieur de `#ifdef BLOXD_SCENE_DEPTH`

Voir [Structures](structures.md#champs-conditionnels--macros).

## Voir aussi

- [Premiers pas : Variantes](../getting-started/variants.md) · [Fonctionnement interne du moteur : validation des shaders](../internals/shader-validation.md)
