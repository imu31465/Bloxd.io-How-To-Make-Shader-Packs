# pack.json (Manifest)

> Ziel-API: 5 · Status: Verified

`pack.json` ist das Paket-Manifest — exakt ein JSON-Objekt im Zip-Root.

```json
{
  "apiVersion": 5,
  "name": "My Pack",
  "author": "your name",
  "description": "A warm, calm look.",
  "keepCircleShadows": false
}
```

## Felder

| Feld | Typ | Pflicht | Beschreibung |
|---|---|---|---|
| `apiVersion` | Zahl | Pflicht | muss **exakt `5` entsprechen** (strikt `===`). Ein String `"5"` oder jeder andere Typ scheitert, die Fehlermeldung zeigt den Wert in JSON-Schreibweise |
| `name` | String | Pflicht | nach dem Trimmen nicht leer; wird in der Einstellungen-UI angezeigt |
| `author` | String | optional | darf fehlen; muss, falls vorhanden, ein String sein |
| `description` | String | optional | darf fehlen; muss, falls vorhanden, ein String sein, der nach dem Trimmen nicht leer ist |
| `keepCircleShadows` | Boolean | optional | auf `true` setzen, um die traditionellen runden Schatten zu behalten, selbst in Paketen, die die Shadow-API benutzen ([Schatten](../guides/shadows.md)) |

Jedes andere Feld ignoriert der Loader.

## Das kleinste Manifest, das lädt

`apiVersion` plus `name` ist alles, was die Validierung verlangt — die optionalen Felder sind in der Praxis optional, nicht nur im Schema. Das Referenz-„Ultra“-Pack liefert ein Manifest mit exakt drei Feldern und 64 Bytes:

```json
{ "apiVersion": 5, "name": "Ultra Preset", "author": "Bloxd" }
```

Kein `description` (die Settings-UI zeigt schlicht nichts Zusätzliches), kein `keepCircleShadows` — in Spielen mit Entity-Sonnenschatten lässt der Einsatz von `bloxdShadow()` die Engine die kreisförmigen Blob-Schatten unter Spielern und Mobs entfallen, was genau der Look ist, den dieses Pack anstrebt ([Schatten](../guides/shadows.md)). Jedes Feld, das du weglässt, ist ein Verhalten, dessen Default du akzeptierst; das minimale Manifest ist ein Statement, keine Abkürzung.

## Bei abweichender API-Version

Der Loader vergleicht `manifest.apiVersion !== 5` strikt und **scheitert im Augenblick des Ladens**. Meldungen, wortwörtlich aus dem Live-i18n-Wörterbuch:

- `pack.json needs "apiVersion": {{version}}.` — der Schlüssel fehlt vollständig
- `This pack is shader pack API version {{packVersion}}. Bloxd supports version {{version}}.` — der Schlüssel existiert, ist aber nicht 5

Zuvor gespeicherte ältere Pakete werfen keine Exceptions; sie werden zu `{kind: "none", reason: "otherApiVersion"}` aufgelöst und **still deaktiviert**. Der Shader-Pack-Einstellungen-Tab erklärt den Grund:

> `This shader pack is for API version {{packVersion}}, so it won't run. Load a version {{version}} pack to replace it.`

Für die Migration von v1–v4 siehe [Versionsgeschichte](../history/).
