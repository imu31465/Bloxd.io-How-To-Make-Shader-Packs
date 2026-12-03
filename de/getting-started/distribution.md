# Vertrieb

> Ziel-API: 5 · Status: Verified

## Release-Format

1. Zip mit `pack.json` im Root, innerhalb der Größenlimits ([Pack-Struktur](pack-structure.md))
2. Prüfen, dass `pack.json` am Zip-Root liegt (ein einzelner gemeinsamer Wurzelordner wird automatisch abgeschnitten)
3. `name` / `author` / `description` für den Release polieren

## Die Shader-Packs-Liste im Spiel

Öffne über den Shader-Pack-Bildschirm der Einstellungen **Shader Packs**, um veröffentlichte Packs zu stöbern und zu benutzen.

- **Sortierung**: Popular / Updated / Newest
- **Filter**: Terrain / Water / Sky / Models / Shadows / All Games
- **Vorschau**: Vorher/Nachher-Vergleichsbilder (Szenen Forest / Desert / Water / Night / Cave), Lag-Rate, Größe, Dateianzahl, Aktualisierungsdatum
- **Benutzung**: der Button Use Pack installiert ein Pack sofort als dein (das Spiel übernimmt den Download)
- **Favoriten**: Packs, die du favorisierst, erscheinen unter „My Packs“

### Ein Pack veröffentlichen (Publish Pack)

Du kannst dein eigenes Pack aus demselben Bildschirm heraus veröffentlichen. Die wichtigsten Regeln:

| Element | Limit |
|---|---|
| Upload-Größe | **512 KB** (die JSON-Nutzlast inklusive aller Dateien) |
| Pack-Name | 3–32 Zeichen |
| Beschreibung | bis zu 300 Zeichen |

- Ein veröffentlichtes Pack erscheint sofort in der Liste, und seine **Screenshots werden automatisch generiert** (Vollgröße 3840×2160, Thumbnail 640×360; die Generierung kann ein paar Minuten dauern, eine Neugenerierung höchstens alle 30 Minuten)
- Eine Version, deren Screenshots nicht generiert werden konnten, sieht nur du — bis du eine korrigierte Version hochlädst
- **Unlist** nimmt das Pack aus der Liste (Spieler, die es schon benutzen, behalten es)
- Eine neue Version hochzuladen (Upload New Version) erledigt auch Umbenennen und Beschreibungs-Änderungen, alles aus demselben Bildschirm
- Veröffentlichen setzt voraus, eingeloggt zu sein
- Von einem Spiel-Update kaputtgemachte Packs (die nach einem API-Wechsel die Validierung nicht bestehen) werden aus der Liste ausgeblendet, bis der Autor einen Fix hochlädt

## Checkliste vor dem Release

- [ ] `apiVersion: 5` (Zahl, kein String)
- [ ] Alle 8 Varianten bestehen die Validierung (leere Fehlerliste auf dem Loader-Bildschirm)
- [ ] Visuell verifiziert in einem allow-Spiel und einem strict-Spiel
- [ ] Vertex-Animations- / `discard`-Pakete klar als allow-only markiert
- [ ] Getestete Spiele und Datum in den Release-Notes vermerkt (Builds ändern sich)
- [ ] Wer in der In-Game-Liste veröffentlicht: den Look in jeder Screenshot-Szene geprüft (Forest / Desert / Water / Night / Cave)

## Nach dem Release

- Von Spielern gespeicherte Pakete revalidieren automatisch, wenn Engine-Header oder Textur-Registry sich mit einem Spiel-Update ändern
- **Als v1–v4 vertriebene Pakete werden auf v5 still deaktiviert** (siehe [pack.json](manifest.md)) — Spieler sehen nur die Statuszeile, also eine aktualisierte Version veröffentlichen und ankündigen
- Zerbricht ein Spiel-Update ein in der In-Game-Liste veröffentlichtes Pack, bekommt es eine Statuszeile, die den Spielern sagt, es funktioniere „nach einem Bloxd-Update nicht mehr — warte auf den Fix des Autors oder lösche es“ — lade einen Fix hoch
- Wenn sich die API aktualisiert: den Migrationsschritten der [Versionsgeschichte](../history/) folgen, Version anheben und neu veröffentlichen
