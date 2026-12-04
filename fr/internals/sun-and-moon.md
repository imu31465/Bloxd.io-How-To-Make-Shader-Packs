# Le soleil et la lune

> API cible : 5 · Type : référence technique
`bloxdSunDirection()` lit un tampon contenant la direction du soleil, mis à jour uniquement lorsque le type de skybox change. Le critère déterminant n'est pas la présence visible du soleil dans le ciel, mais **le fait que la skybox soit de type `earth`**.

| Skybox | `bloxdSunDirection()` |
|---|---|
| `default` (ciel procédural) | Non nul (défauts ci-dessous) |
| `gloomy` / `interstellar` / `space_*` (textures cubiques) | **Toujours (0,0,0)** |

Lorsque `bloxdSunDirection()` renvoie un vecteur non nul, la direction de la lune est `-bloxdSunDirection()` (le moteur la place exactement à l’opposé du soleil). Si la fonction renvoie zéro, elle ne permet pas de connaître la direction réelle de la lune. La nuit se détermine à partir de la hauteur du soleil : la lune est au-dessus de l’horizon lorsque `bloxdSunDirection().y < 0` (le soleil est sous l’horizon). Dans les mondes par défaut, le soleil est immobile et la lune l’est aussi ; elle ne se déplace que dans les mondes qui implémentent un cycle jour/nuit.

La direction du soleil des mondes par défaut vaut environ `(-0.56, 0.81, -0.18)` (vecteur unitaire statique calculé à partir de `inclination` = −0.2 et `azimuth` = 0.55). Une référence utile pour estimer la direction des reflets pendant les tests de packs.

Le moteur n'intègre pas de cycle jour/nuit. `inclination` reste une valeur statique ; les mondes qui implémentent un cycle dynamique la mettent à jour dans leur logique de jeu. `bloxdSunDirection()` reflète chaque mise à jour.

L'éclairage directionnel du terrain se limite à deux sources créées au démarrage de la scène. Leur **direction et leur intensité restent constantes, de jour comme de nuit**. Autrement dit, la luminosité du terrain ne varie pas avec l'heure ; l'apparence du jour et de la nuit dépend uniquement de la skybox et de `bloxdSunDirection()`. Les packs qui assombrissent le terrain la nuit doivent donc estimer l'heure à partir de `bloxdSunDirection()`, comme avec la technique `sunPresent` de [Concevoir des ambiances nocturnes](../guides/night.md).

## Comment le moteur les dessine (et pourquoi les packs repeignent)

Le soleil, la lune et les étoiles **n'ont pas de hooks** — « les skyboxes et le soleil, la lune et les étoiles n'utilisent pas de hooks », dit l'en-tête en propres termes. Ce que dessine le moteur, vu depuis le pipeline ciel du renderer :

| Corps | Ce que c'est | Taille angulaire |
|---|---|---|
| Soleil | un plan billboard de 1×1 face caméra, mis à l'échelle à 12 % de sa distance, avec la texture `dayNight/sun.png` (8×8 : un carré blanc au bord jaune) | `2 × atan(0.06)` ≈ **6.9°** de large |
| Lune | la même construction à 10 %, avec `dayNight/moon.png` (8×8 : un carré pâle à deux tons) | `2 × atan(0.05)` ≈ **5.7°** de large |
| Étoiles | une cubemap de luminance (`dayNight/stars_*.png`) sur une grande boîte, fusionnée de façon additive | tout le ciel |

Le positionnement est exactement `bloxdSunDirection()` pour le soleil et sa négation pour la lune (calculé depuis le même `inclination`/`azimuth`/`up` du skybox, ou un `sunPosition` explicite quand le monde en fixe un), placé à 80 % du plan lointain de la caméra et ignorant le brouillard. Leurs opacités viennent des réglages jour/nuit du jeu — les mêmes valeurs que votre hook Sky reçoit comme `sky.sunOpacity` / `moonOpacity` / `starOpacity` (0 quand il est caché, sinon borné à 0–1).

L'ordre de dessin par-dessus votre couleur de ciel, selon le commentaire de `BloxdSkyIn` : **brouillard, puis les étoiles du cycle jour/nuit, puis son soleil et sa lune**. Donc une peinture `bloxdSkyLight` reste toujours *sous* le brouillard du jeu, tandis que les billboards sont *au-dessus* — un remplacement fidèle doit composer avec un soleil brumé près de l'horizon.

### Le pipeline de couverture

`bloxdSetCloudCover(cover)` — appelable uniquement depuis le hook Sky — est le pont entre votre peinture et les corps natifs. Par pixel de ciel, elle enregistre une couverture de 0 (dégagé, le défaut) à 1 (entièrement couvert) ; le dernier appel compte. Le moteur dessine alors les étoiles, le soleil et la lune *« selon la part laissée dégagée »* (`1 − cover`) : une couverture de 1 cache les trois derrière ce que vous avez peint — nuages, horizon de ville, planète, ou le soleil de remplacement de [Recettes de ciel, soleil et lune](../recipes/sky.md). Via `bloxdSky`, l'appel ne fait rien, et seul le hook Sky peut l'atteindre.

Deux conséquences à connaître :

- **La couverture est par pixel, pas par corps.** Vous ne pouvez pas cacher le soleil et garder les étoiles dans le même pixel ; les trois s'atténuent ensemble.
- **Les billboards ne reçoivent pas de brouillard** (`applyFog` désactivé, dessinés après la passe de brouillard), alors que votre remplacement, si. Un soleil peint se dissout dans la brume de l'horizon là où le natif serait resté net.

### Le propre disque solaire du ciel « terre »

À part le billboard, la diffusion de style Preetham de `bloxdDefaultSkyLight` porte un petit disque solaire intégré à la couleur du ciel (environ 0.53° — de la taille d'un soleil réaliste, pas d'un billboard), plus la lueur rayleigh/mie autour de la direction du soleil. Parce qu'il fait partie de la couleur, `bloxdSky(direction)` **l'inclut** (avec tout ce que votre hook peint), tandis que le soleil et la lune billboard, les étoiles et le brouillard en sont exclus. Écraser `colour` en partant de `bloxdDefaultSkyLight(sky)` le conserve ; peindre de zéro le perd.

## R-A. Clair de lune

Ajoute un éclairage diffus de Lambert blanc bleuté et un léger reflet spéculaire uniquement lorsque la lune est au-dessus de l'horizon. Dans les mondes par défaut où le soleil reste fixe, `moonUp` vaut 0 et aucun effet ne se produit. **L'effet de clair de lune ne s'active que dans les mondes qui implémentent un cycle jour/nuit.**

```wgsl
fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    if (bloxdLit()) {
        // La lune est à l’opposé du soleil uniquement si le vecteur solaire n’est pas nul.
        let moonDir = -bloxdSunDirection();
        let moonUp  = smoothstep(0.0, 0.15, moonDir.y);
        if (moonUp > 0.0) {
            let n     = normalize(l.normal);
            let diff  = max(0.0, dot(n, moonDir));
            let view  = normalize(bloxdEyePosition() - l.position);
            let halfV = normalize(moonDir + view);
            let spec  = pow(max(0.0, dot(n, halfV)), 48.0) * 0.25;
            out.colour += vec3f(0.10, 0.14, 0.24) * (diff * 0.6 + spec) * moonUp;
        }
    }
    return out;
}
```

## Voir aussi

- [Recettes de ciel, soleil et lune](../recipes/sky.md) — cacher-puis-repeindre les corps natifs, formes, étoiles, couchants
- [Recettes de nuages](../recipes/clouds.md) — la texture de nuages et les nuages pilotés par la couverture
- [Le hook Sky](../api/hooks.md) · [BloxdSkyIn](../api/structures.md) · [bloxdSetCloudCover](../api/functions.md#bloxdsetcloudcover)
