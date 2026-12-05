# pack.json (manifest)

> Target API: 5 · Status: Verified

`pack.json` is the pack manifest — exactly one JSON object at the zip root.

```json
{
  "apiVersion": 5,
  "name": "My Pack",
  "author": "your name",
  "description": "A warm, calm look.",
  "keepCircleShadows": false
}
```

## Fields

| Field | Type | Required | Description |
|---|---|---|---|
| `apiVersion` | number | required | Must **exactly equal `5`** (strict `===`). A string `"5"` or any other type fails, the diagnostic includes its JSON representation |
| `name` | string | required | Non-empty after trimming. Shown in the settings UI |
| `author` | string | optional | May be omitted; must be a string if present |
| `description` | string | optional | May be omitted; must be a string, non-empty after trimming, when present |
| `keepCircleShadows` | boolean | optional | Set to `true` to retain the traditional circular shadows even in packs that use the shadow API ([Shadows](../guides/shadows.md)) |

Every other field is ignored by the loader.

## The smallest manifest that loads

`apiVersion` plus `name` is all validation requires — the optional fields are optional in practice, not just in schema. The reference "Ultra" pack ships a manifest of exactly three fields and 64 bytes:

```json
{ "apiVersion": 5, "name": "Ultra Preset", "author": "Bloxd" }
```

No `description` (the settings UI simply shows nothing extra), and no `keepCircleShadows` — so in games that cast entity sun shadows, the pack's use of `bloxdShadow()` makes the engine drop the circular blob shadows under players and mobs, which is the look that pack wants anyway ([Shadows](../guides/shadows.md)). Every field you omit is a behaviour you accept the default for; the minimal manifest is a statement, not a shortcut.

## What happens on version mismatch

The loader compares `manifest.apiVersion !== 5` strictly and **fails at the instant of load**. Messages, verbatim from the live i18n dictionary:

- `pack.json needs "apiVersion": {{version}}.` — the key is missing entirely
- `This pack is shader pack API version {{packVersion}}. Bloxd supports version {{version}}.` — the key exists but isn't 5

Previously-saved older packs don't throw exceptions; they resolve to `{kind: "none", reason: "otherApiVersion"}` and become **silently inactive**. The shader-pack settings tab explains why:

> `This shader pack is for API version {{packVersion}}, so it won't run. Load a version {{version}} pack to replace it.`

For migrating from v1–v4, see [Version History](../history/).
