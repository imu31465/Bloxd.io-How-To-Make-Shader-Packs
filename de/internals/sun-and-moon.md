# Sonne und Mond

> Ziel-API: 5 · Typ: technische Referenz

`bloxdSunDirection()` liest einen Puffer mit der Sonnenrichtung, der nur bei einem Wechsel des Skybox-Typs aktualisiert wird. Entscheidend ist nicht, ob am Himmel eine Sonne zu sehen ist, sondern **ob die Skybox vom Typ `earth` ist**.

| Skybox | `bloxdSunDirection()` |
|---|---|
| `default` (prozeduraler Himmel) | Nicht null (Defaults unten) |
| `gloomy` / `interstellar` / `space_*` (Cube-Texturen) | **Immer (0,0,0)** |

Gibt `bloxdSunDirection()` einen Vektor ungleich null zurück, zeigt der Mond in die entgegengesetzte Richtung: `-bloxdSunDirection()` (die Engine platziert ihn genau gegenüber der Sonne). Bei einem Nullvektor lässt sich die tatsächliche Mondrichtung mit dieser Funktion nicht bestimmen. Ob Nacht ist, wird anhand der Sonnenhöhe erkannt: Der Mond steht über dem Horizont, wenn `bloxdSunDirection().y < 0` (die Sonne steht unter dem Horizont). In Standardwelten ist die Sonne unbeweglich, daher bewegt sich auch der Mond nicht. Er bewegt sich nur in Welten mit einem implementierten Tag-Nacht-Zyklus.

Die Sonnenrichtung in Standardwelten beträgt etwa `(-0.56, 0.81, -0.18)` (ein statischer Einheitsvektor aus `inclination` = −0.2 und `azimuth` = 0.55). Der Wert hilft dabei, beim Testen von Shader-Packs die Richtung von Glanzlichtern abzuschätzen.

Ein Tag-Nacht-Zyklus ist nicht in die Engine eingebaut. `inclination` ist ein statischer Wert; Welten mit einem dynamischen Tag-Nacht-Zyklus aktualisieren ihn in ihrer Spiellogik. `bloxdSunDirection()` übernimmt jede Aktualisierung.

Die gerichtete Beleuchtung des Terrains besteht aus nur zwei Lichtquellen, die beim Start der Szene erzeugt werden. **Richtung und Intensität bleiben tagsüber und nachts unverändert.** Die Helligkeit des Terrains hängt also nicht von der Tageszeit ab; der Tag-Nacht-Eindruck entsteht allein durch die Skybox und `bloxdSunDirection()`. Shader-Packs, die das Terrain nachts abdunkeln, müssen die Tageszeit daher selbst anhand von `bloxdSunDirection()` abschätzen, etwa mit der `sunPresent`-Technik aus [Nacht-Looks gestalten](../guides/night.md).

## Wie die Engine sie zeichnet (und warum Packs stattdessen neu malen)

Sonne, Mond und Sterne **haben keinen Hook** — „Skyboxen sowie Sonne, Mond und Sterne haben keinen Hook“ ist der eigene Wortlaut des Headers. Was die Engine zeichnet, aus der Sicht der Sky-Pipeline des Renderers:

| Himmelskörper | Was er ist | Winkelgröße |
|---|---|---|
| Sonne | eine kamerazugewandte 1×1-Billboard-Ebene, auf 12% ihrer Entfernung skaliert, texturiert mit `dayNight/sun.png` (8×8: ein weißes Quadrat mit gelbem Rand) | `2 × atan(0.06)` ≈ **6.9°** quer |
| Mond | dieselbe Konstruktion bei 10%, texturiert mit `dayNight/moon.png` (8×8: ein blasses, zweifarbiges Quadrat) | `2 × atan(0.05)` ≈ **5.7°** quer |
| Sterne | eine Luminanz-Cubemap (`dayNight/stars_*.png`) auf einer großen Box, additiv geblendet | der ganze Himmel |

Die Platzierung ist exakt `bloxdSunDirection()` für die Sonne und deren Negation für den Mond (berechnet aus denselben Skybox-`inclination`/`azimuth`/`up`, oder aus einem expliziten `sunPosition`, wenn die Welt eines setzt), platziert bei 80% der Far-Plane der Kamera und ohne Rücksicht auf den Fog. Ihre Opacities stammen aus den Tag/Nacht-Einstellungen des Spiels — dieselben Werte, die dein Sky-Hook als `sky.sunOpacity` / `moonOpacity` / `starOpacity` empfängt (0, wenn der Körper verborgen ist, sonst auf 0–1 geklemmt).

Die Zeichenreihenfolge über deiner Himmelsfarbe, gemäß dem `BloxdSkyIn`-Kommentar: **Fog, dann die Sterne des Tag/Nacht-Zyklus, dann dessen Sonne und Mond**. Eine Malerei aus `bloxdSkyLight` liegt also immer *unter* dem Fog des Spiels, während die Billboards *darüber* liegen — ein treuer Ersatz muss mit einer gefoggten Sonne nahe dem Horizont leben.

### Die Cover-Pipeline

`bloxdSetCloudCover(cover)` — nur aus dem Sky-Hook aufrufbar — ist die Brücke zwischen deiner Malerei und den nativen Himmelskörpern. Pro Himmel-Pixel hält sie ein Cover von 0 (klar, der Standard) bis 1 (vollständig bedeckt) fest; der letzte Aufruf zählt. Die Engine zeichnet Sterne, Sonne und Mond dann *„nach dem Anteil, der frei bleibt“* (`1 − cover`): Cover 1 versteckt alle drei hinter allem, was du gemalt hast — Wolken, einer Skyline, einem Planeten oder der Ersatz-Sonne aus [Rezepte für Himmel, Sonne und Mond](../recipes/sky.md). Über `bloxdSky` bewirkt der Aufruf nichts, und nur der Sky-Hook kann ihn erreichen.

Zwei Konsequenzen, die man kennen sollte:

- **Cover ist pro Pixel, nicht pro Himmelskörper.** Du kannst die Sonne nicht verstecken und die Sterne im selben Pixel behalten; alle drei dämpfen gemeinsam.
- **Die Billboards werden nicht gefoggt** (`applyFog` aus, nach dem Fog-Pass gezeichnet), dein Ersatz schon. Eine gemalte Sonne löst sich im Horizontdunst auf, wo die native scharf geblieben wäre.

### Die eigene Sonnenscheibe des Erde-Himmels

Getrennt vom Billboard hat die Preetham-artige Streuung von `bloxdDefaultSkyLight` eine kleine Sonnenscheibe direkt in die Himmelfarbe gebacken (etwa 0.53° — real sonnengroß, nicht billboard-groß), plus das Rayleigh/Mie-Leuchten um die Sonnenrichtung. Weil sie Teil der Farbe ist, schließt `bloxdSky(direction)` sie **mit ein** (zusammen mit allem, was dein Hook malt), während Billboard-Sonne und -Mond, Sterne und Fog ausgeschlossen bleiben. Wer `colour` ausgehend von `bloxdDefaultSkyLight(sky)` überschreibt, behält sie; wer von null neu malt, verliert sie.

## R-A. Mondlicht

Fügt ein bläulich-weißes Lambert-Licht und einen schwachen Glanzpunkt hinzu, solange der Mond über dem Horizont steht. In Standardwelten mit unbeweglicher Sonne ist `moonUp` gleich 0; dort tritt kein Effekt auf. **Der Mondlichteffekt ist daher nur in Welten mit einem Tag-Nacht-Zyklus aktiv.**

```wgsl
fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    if (bloxdLit()) {
        // Der Mond liegt nur dann der Sonne gegenüber, wenn der Sonnenrichtungsvektor ungleich null ist.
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

## Verwandte Seiten

- [Rezepte für Himmel, Sonne und Mond](../recipes/sky.md) — die nativen Himmelskörper verstecken und neu malen, Formen, Sterne, Sonnenuntergänge
- [Wolken](../recipes/clouds.md) — die Wolkentextur und Cover-gesteuerte Wolken
- [Sky-Hook](../api/hooks.md) · [BloxdSkyIn](../api/structures.md) · [bloxdSetCloudCover](../api/functions.md#bloxdsetcloudcover)
