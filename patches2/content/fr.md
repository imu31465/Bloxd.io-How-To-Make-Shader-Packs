<!-- audit2-sha256: b8dffbaeca268c96049f0b1bf62fe1e501540b0d5f6e85c3b2f1b7678379309b -->
<!-- @pre -->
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

<!-- @archnew -->
Le chargeur lit **tous les fichiers `.wgsl` du zip** (plus `pack.json`) et les concatène en un seul module, dans **l'ordre des chemins** — il n'existe ni `#include` ni fichier d'entrée particulier. `pack.wgsl` n'est que la *convention* pour l'entrée (le pack par défaut du moteur lui-même porte ce nom) ; le chargeur ne lui accorde aucun traitement particulier, et dans le zip du pack de référence, l'ordre des chemins la place sixième, entre `light.wgsl` et `water.wgsl`. Rien ne casse, pour deux raisons : les déclarations à portée de module du WGSL sont indépendantes de l'ordre, et **les flags du préprocesseur sont globaux au pack** — chaque `#define` est rassemblé depuis chaque fichier avant qu'un `#ifdef` soit évalué, si bien que `light.wgsl` peut tester un `#ifdef SHADOWS` défini dans `pack.wgsl` bien qu'il soit classé avant ([Préprocesseur](../api/preprocessor.md)). Le seul ordre qui compte est l'initialisation des `var` à portée de module ([Structure du pack](../getting-started/pack-structure.md)).

<!-- @hooks -->
## Quels hooks la référence redéfinit

Un pack peut définir dix hooks de rendu plus le bake des nuages ; la référence en implémente exactement six, et chaque absence est une décision elle aussi :

| Hook | Vit dans | Pourquoi
|---|---|---|
| `bloxdTerrainLight` | `pack.wgsl` | le répartiteur : glace contre chemin solide
| `bloxdModelLight` | `pack.wgsl` | une ligne — `return solidLight(surface, light);` — les modèles partagent le rendu solide du terrain, donc mobs, objets et joueurs ne font jamais plaqués sur le monde
| `bloxdLiquidSurface` | `pack.wgsl` | normales de vagues, couleur de profondeur, la pile d'opacité
| `bloxdLiquidLight` | `pack.wgsl` | ciel réfléchi, reflets, écume, étalonnage, brouillard
| `bloxdSkyLight` | `pack.wgsl` | la couche de nuages, derrière `#ifdef CLOUDS`
| `bloxdCloudTexture` | `clouds.wgsl` | le bake des nuages, avec ses auxiliaires

Les cinq qui restent aux valeurs par défaut du moteur : les trois **hooks de sommet** (le pack déplace les vagues dans les normales, pas la géométrie — la règle la plus stricte satisfaite en ne jouant pas), **`bloxdTerrainSurface`** (pas de distorsion du terrain par texel) et **`bloxdModelSurface`** (les modèles gardent le traitement de surface propre au moteur). Chaque hook que vous écrivez est une variante à tester ; un hook dont vous n'avez pas besoin est un hook que vous n'écrivez pas.

<!-- @psnew -->
- Les fichiers `.wgsl` sont concaténés en un seul module : vous pouvez donc répartir le code entre plusieurs fichiers et sous-dossiers. Les noms de fichiers ne sont soumis à aucune restriction. La concaténation suit l’**ordre lexicographique des chemins** (les déclarations au niveau du module ne dépendent pas de l’ordre ; le seul code sensible à l’ordre est l’initialisation des `var` à portée de module — jamais `#define`/`#ifdef`, car les flags du préprocesseur sont rassemblés dans tout le pack avant l’évaluation d’un quelconque conditionnel, voir [Préprocesseur](../api/preprocessor.md)). Les fichiers autres que `.wgsl` (comme les README) sont ignorés.

<!-- @manifest -->
## Le plus petit manifeste qui charge

`apiVersion` plus `name` : voilà tout ce que la validation exige — les champs optionnels sont optionnels en pratique, pas seulement dans le schéma. Le pack de référence « Ultra » livre un manifeste d'exactement trois champs et 64 octets :

```json
{ "apiVersion": 5, "name": "Ultra Preset", "author": "Bloxd" }
```

Pas de `description` (l'interface de réglages n'affiche simplement rien de plus), pas de `keepCircleShadows` — ainsi, dans les jeux qui projettent des ombres solaires d'entités, l'usage que fait le pack de `bloxdShadow()` conduit le moteur à abandonner les ombres circulaires sous les joueurs et mobs, ce qui est justement le rendu recherché par ce pack ([Ombres](../guides/shadows.md)). Chaque champ omis est un comportement dont vous acceptez la valeur par défaut ; le manifeste minimal est une déclaration, pas un raccourci.

<!-- @stack -->
**La pile d'opacité complète, dans l'ordre de la référence.** Le listing ci-dessus montre le cœur de profondeur ; le `bloxdLiquidSurface` livré compose cinq termes, un par fonctionnalité, en un seul endroit : le corps de profondeur (`SHALLOW_ALPHA`→`DEEP_ALPHA` selon l'épaisseur) → le mixage uniforme en incidence rasante → avec `SPARKLES` les texels fixes **ajoutent** de l'opacité (`+ glint.x · TEXEL_GLINT · TEXEL_GLINT_ALPHA` — les texels qui miroitent se lisent comme une lumière *posée sur* la surface, pas comme un décalque dessous, W8) → avec `BLOXD_SCENE_DEPTH` l'écume de rive la **maximise** (`max(alpha, foam · FOAM_OPACITY)` — l'écume n'est jamais translucide, W11) → et seulement ensuite le plancher strict et la saturation. Additionner puis maximiser, jamais de mixages imbriqués : chaque fonctionnalité apporte exactement un terme et peut être coupée sans toucher aux autres.

<!-- @rownew -->
| `TEXEL_GLINT_SHARE` / `TEXEL_GLINT_FOCUS` / `TEXEL_GLINT_ALPHA` | 0.3 / 450 / 0.6 | 0.15–0.5 / 300–700 / 0.3–0.8 | texels épars qui reflètent / leur largeur / l'opacité qu'ils ajoutent |