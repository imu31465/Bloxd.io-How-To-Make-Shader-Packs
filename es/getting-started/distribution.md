# Distribución

> API objetivo: 5 · Estado: Verified

## Formato de publicación

1. Zip con `pack.json` en la raíz, dentro de los límites de tamaño ([Estructura del paquete](pack-structure.md))
2. Verifica que `pack.json` quede en la raíz del zip (una única carpeta raíz común se elimina automáticamente)
3. Pule `name` / `author` / `description` para la publicación

## El listado de Shader Packs dentro del juego

Abre **Shader Packs** desde la pantalla de Shader Pack de los ajustes para explorar y usar paquetes publicados.

- **Ordenación**: Popular / Updated / Newest
- **Filtros**: Terrain / Water / Sky / Models / Shadows / All Games
- **Vista previa**: capturas comparativas antes/después (escenas Forest / Desert / Water / Night / Cave), tasa de lag, tamaño, número de archivos, fecha de actualización
- **Uso**: el botón Use Pack instala un paquete como tuyo al instante (el juego gestiona la descarga)
- **Favoritos**: los paquetes que marcas como favoritos aparecen en «My Packs»

### Publicar un paquete (Publish Pack)

Puedes publicar tu propio paquete desde la misma pantalla. Las reglas principales:

| Elemento | Límite |
|---|---|
| Tamaño de la subida | **512 KB** (el payload JSON incluyendo todos los archivos) |
| Nombre del paquete | 3–32 caracteres |
| Descripción | hasta 300 caracteres |

- Un paquete publicado aparece en el listado de inmediato, y sus **capturas se generan automáticamente** (tamaño completo 3840×2160, miniatura 640×360; la generación puede tardar unos minutos y la regeneración ocurre como máximo una vez cada 30 minutos)
- Una versión cuyas capturas fallaron al generarse solo es visible para ti hasta que subas una versión corregida
- **Unlist** saca el paquete del listado (los jugadores que ya lo usan lo conservan)
- Subir una nueva versión (Upload New Version) también sirve para renombrarlo y editar la descripción, todo desde la misma pantalla
- Publicar requiere tener sesión iniciada
- Los paquetes rotos por una actualización del juego (los que fallan la validación tras un cambio de API) se ocultan del listado hasta que el autor sube una corrección

## Lista de comprobación previa a la publicación

- [ ] `apiVersion: 5` (número, no string)
- [ ] Las 8 variantes pasan la validación (lista de errores vacía en la pantalla del cargador)
- [ ] Verificado visualmente tanto en un juego allow como en uno strict
- [ ] Los paquetes con animación de vértices / `discard` claramente marcados como solo-allow
- [ ] Juegos probados y fecha anotados en las notas de publicación (los builds cambian)
- [ ] Si publicas en el listado del juego, comprobado el aspecto en todas las escenas de captura (Forest / Desert / Water / Night / Cave)

## Tras la publicación

- Los paquetes guardados por los jugadores se revalidan automáticamente cuando la cabecera del motor o el registro de texturas cambian con una actualización del juego
- **Los paquetes distribuidos como v1–v4 quedan inactivos en silencio** en v5 (ver [pack.json](manifest.md)) — los jugadores solo ven la línea de estado, así que publica y anuncia una versión actualizada
- Un paquete publicado en el listado del juego que una actualización rompe recibe una línea de estado que indica a los jugadores que «dejó de funcionar tras una actualización de Bloxd — espera a que el autor lo arregle o elimínalo» — sube una corrección
- Cuando la API se actualice, sigue los pasos de migración del [Historial de versiones](../history/), sube la versión y vuelve a publicar
