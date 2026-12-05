# pack.json (manifiesto)

> API objetivo: 5 · Estado: Verified

`pack.json` es el manifiesto del paquete — exactamente un objeto JSON en la raíz del zip.

```json
{
  "apiVersion": 5,
  "name": "My Pack",
  "author": "your name",
  "description": "A warm, calm look.",
  "keepCircleShadows": false
}
```

## Campos

| Campo | Tipo | Obligatorio | Descripción |
|---|---|---|---|
| `apiVersion` | número | obligatorio | Debe ser **exactamente `5`** (`===` estricto). Un string `"5"` o cualquier otro tipo falla, y el mensaje muestra su representación JSON |
| `name` | string | obligatorio | No vacío tras recortar espacios. Se muestra en la interfaz de ajustes |
| `author` | string | opcional | Puede omitirse; debe ser un string si está presente |
| `description` | string | opcional | Puede omitirse; si está presente, debe ser un string no vacío tras recortar espacios |
| `keepCircleShadows` | booleano | opcional | Ponlo en `true` para conservar las sombras circulares tradicionales incluso en paquetes que usan la API de sombras ([Sombras](../guides/shadows.md)) |

El cargador ignora todos los demás campos.

## El manifiesto más pequeño que carga

`apiVersion` más `name` es todo lo que la validación exige — los campos opcionales son opcionales en la práctica, no solo en el esquema. El pack de referencia "Ultra" entrega un manifiesto de exactamente tres campos y 64 bytes:

```json
{ "apiVersion": 5, "name": "Ultra Preset", "author": "Bloxd" }
```

Sin `description` (la interfaz de ajustes simplemente no muestra nada extra) y sin `keepCircleShadows` — así, en los juegos que proyectan sombras de sol de entidades, el uso que hace el pack de `bloxdShadow()` hace que el motor descarte las sombras circulares bajo jugadores y mobs, que es justo el aspecto que ese pack busca ([Sombras](../guides/shadows.md)). Cada campo que omites es un comportamiento cuyo valor por defecto aceptas; el manifiesto mínimo es una declaración de intenciones, no un atajo.

## Si la versión no coincide

El cargador compara `manifest.apiVersion !== 5` estrictamente y **falla en el instante mismo de la carga**. Mensajes, literales del diccionario i18n en vivo:

- `pack.json needs "apiVersion": {{version}}.` — falta la clave por completo
- `This pack is shader pack API version {{packVersion}}. Bloxd supports version {{version}}.` — la clave existe pero no es 5

Los paquetes antiguos guardados previamente no lanzan excepciones; se resuelven a `{kind: "none", reason: "otherApiVersion"}` y quedan **inactivos en silencio**. La pestaña de ajustes de shader packs explica el porqué:

> `This shader pack is for API version {{packVersion}}, so it won't run. Load a version {{version}} pack to replace it.`

Para migrar desde v1–v4, ver [Historial de versiones](../history/).
