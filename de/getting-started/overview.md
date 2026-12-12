# Überblick & Voraussetzungen

> Ziel-API: 5 · Status: Verified

## Was ein Shader Pack ist

Ein Bloxd.io-Shader-Pack verändert nur das Aussehen des **WebGPU-Renderers** des Spiels. Pakete werden in einer **beschränkten Teilmenge von WGSL** geschrieben und aus den In-Game-Einstellungen → dem Shader-Pack-Bildschirm als Zip oder Ordner geladen. Während ein Paket installiert ist, wird der WebGPU-Renderer in den Einstellungen automatisch aktiviert.

Der Pack-Code wird als WGSL validiert und kompiliert. WGSL in einem Pack kann weder JavaScript ausführen noch Netzwerkanfragen senden.

## Was du ändern kannst

Ein Shader-Pack wird in die **dreistufige Pipeline zum Rendern jeder Fläche** eingebunden. Die Renderziele verteilen sich auf vier Programme mit insgesamt **10 Hooks** (plus dem `bloxdCloudTexture`-Hook, der die Wolken-Textur backt):

| Ziel | Hooks (Vertex / Surface / Light) | Was gezeichnet wird |
|---|---|---|
| **Terrain** | `bloxdTerrainVertex` · `bloxdTerrainSurface` · `bloxdTerrainLight` | alle Blöcke außer Wasser und Block-Modellen |
| **Liquid** | `bloxdLiquidVertex` · `bloxdLiquidSurface` · `bloxdLiquidLight` | Wasser |
| **Model** | `bloxdModelVertex` · `bloxdModelSurface` · `bloxdModelLight` | Block-Modelle (Stufen, Treppen, Pflanzen), Items, Spieler, Mobs, NPCs, Rüstung, Kosmetik |
| **Sky** | `bloxdSkyLight` | der Erde-Himmel (Skyboxen sowie Sonne, Mond und Sterne haben keinen Hook) |

- **Möglich**: Farben, Transparenz und Emission ändern; Beleuchtung anpassen (siehe [Beleuchtungs-API](../api/lighting.md)); Texturen mit `bloxdTexel` sampeln; mit `flags` Effekte je Modell erstellen; den Himmel schattieren und Wolken zeichnen ([der Sky-Hook](hooks.md)); prozedurales Detail mit den Noise-Funktionen ergänzen; Vertexpositionen animieren (nur in Spielen mit allow-Modus)
- **Nicht möglich**: eigene Texturen hinzufügen; Post-Processing-Effekte wie Bloom erstellen; eine eigene Shadowmap erzeugen oder auf deren Tiefendaten zugreifen; echte Terrain-zu-Terrain-Reflexionen (SSR) erzeugen; oder Skyboxen sowie Sonne, Mond und Sterne selbst schattieren (die Farbe des Erde-Himmels und die Wolken-Decke lassen sich über den Sky-Hook ändern)
- **Schatten**: `bloxdShadow()` liefert den von der Engine berechneten Sonnen-/Mondschatten-Faktor. `bloxdShadowDirection()` gibt die Bewegungsrichtung des schattenwerfenden Lichts an. `bloxdAirShadow(t)` und `bloxdAirShadowSteps(offset, count)` werten Punkte zwischen Kamera und Fragment aus. Die ältere voxelbasierte Himmelsabschattung mit `skyLight` bleibt ebenfalls verfügbar ([Schatten-Anleitung](../guides/shadows.md))

## strict- und allow-Modi

Jedes Spiel hat eine Shader-Pack-Policy (`shaderPackPolicy`), und **die meisten Spiele verwenden den strict-Modus** (keine Vertex-Animation, kein `discard`). Pakete für den allgemeinen Vertrieb müssen im strict-Modus funktionieren. Siehe [Varianten](variants.md) und die [Policy-Referenz](../internals/policy.md).

## Annahmen dieser Dokumentation

- Das aktuelle Spiel akzeptiert nur `apiVersion: 5`-Pakete; v1–v4-Pakete werden beim Laden abgelehnt (gespeicherte Pakete werden still deaktiviert — [Kompatibilität](../api/compatibility.md))
- Du migrierst ein Paket, das für eine ältere Version geschrieben wurde? Siehe [Versionsgeschichte](../history/)
- Erklärungen zu Engine-Interna dienen als Hintergrundinformation. Für den unterstützten API-Vertrag ist die API-Referenz maßgeblich
