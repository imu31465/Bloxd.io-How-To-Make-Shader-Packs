# Realismo: dos escuelas

> API objetivo: 5 · Tipo: referencia técnica

**Escuela A: retoques aditivos (desde defaultLight)** — usa `engineColour` (color terminado) como base y suma brillo cálido o rim. Fácil y seguro, pero el modelo de iluminación sigue siendo el por defecto.

**Escuela B: reiluminación total (desde s.colour)** — descarta `l.engineColour` y reconstruye la iluminación desde `s.colour` (albedo) y materiales LightIn crudos. El camino real al realismo. Cuatro reglas:

1. **Reaplica la niebla**: el hook light se ejecuta tras la niebla; aplica `mix(l.fogColour, col, (1.0 - l.fogAlpha))` tú mismo (R9.10). Con niebla densa, pon suelo con `min(l.fogAlpha, 0.70)`. Y al revés: mezclar más color de niebla en paquetes basados en engineColour produce doble niebla blanca
2. **Fallback unlit**: pasa a `defaultLight` fuera de `#ifdef BLOXD_LIGHTING`
3. **Protege funciones compartidas enteras**: envuelve en `#ifdef BLOXD_LIGHTING` como funciones completas las funciones compartidas que toman `BloxdLightIn` (proteger solo llamadas no basta)
4. **Sin dirección solar**: si `bloxdSunDirection()` es cero, no calcules especular direccional. `l.directional` es un escalar de cantidad de luz, no un vector de dirección: no restaura la dirección del brillo. Cambia a ambiente débil sin dirección si hace falta. La dirección lunar está disponible vía `-bloxdSunDirection()` (solo se mueve en mundos con ciclo día/noche — [El sol y la luna](../internals/sun-and-moon.md))

## Escuela S: el cielo

El cielo es su propia escuela porque su lienzo es distinto: `bloxdSkyLight` pinta un color por píxel, y el motor compone encima la niebla, las estrellas y las vallas de sol y luna. El realismo ahí implica tres compromisos — repintar el horizonte con lógica atmosférica, reemplazar u ocultar los cuerpos en valla cuadrada detrás de `bloxdSetCloudCover`, y pintar nubes desde una textura de nubes horneada que también lean los hooks light, para que las sombras del terreno concuerden con el cielo. Los manuales completos con código funcional están en [Recetas de cielo, sol y luna](../recipes/sky.md) y [Recetas de nubes](../recipes/clouds.md); los datos del lado del motor (tamaños, orden de dibujo, la tubería de cobertura) en [El sol y la luna](../internals/sun-and-moon.md).