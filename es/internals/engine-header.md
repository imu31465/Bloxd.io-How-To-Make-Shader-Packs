# Cabecera del motor (literal)

> API objetivo: 5 · Tipo: referencia técnica

Texto de referencia del encabezado WGSL que el motor añade a los shader packs. Consulta la [Referencia de API](../api/) para conocer el significado y el uso de cada campo y función.

Guía de lectura:
- Explicaciones campo por campo → [Estructuras](../api/structures.md)
- Función por función → [Funciones](../api/functions.md) / [Iluminación](../api/lighting.md)
- Flags (BloxdFlags) → [Flags](../api/flags.md)
- El bloque `bloxdTextureId*` **no** está en esta cabecera — se genera por paquete a partir de los nombres referenciados ([API de texturas](../api/texture-api.md))
- `#ifdef BLOXD_ALPHA` marca campos condicionales ([Preprocesador](../api/preprocessor.md))
- Funciones de ruido (bloxdValueNoise* / bloxdGradientNoise*) → [Funciones](../api/functions.md#cielo-nubes-y-ruido)
- Diferencias con v4 → [Historial de versiones: v5](../history/v5.md)
- Cómo se valida la cabecera (HEADER_VERSION) → [Validación de sombreadores](shader-validation.md)

```wgsl

// The Bloxd shader pack API, apiVersion 5. Read-only, prepended to all packs.

const bloxdPi: f32 = 3.1415926535898;
const bloxdTau: f32 = 6.2831853071796;

// Blocks along each side of a chunk.
const bloxdChunkSize: i32 = 32;

// These functions return the same value for the entire frame.

// The camera's render position.
fn bloxdEyePosition() -> vec3f {
    return bloxdPackInputs.eyePosition;
}

// Integer distance, in blocks: render position + this offset = world position.
// Changes as the player travels, so render positions stay close to 0,0,0.
// See bloxdWorldPosition for one way to use it.
fn bloxdRenderOffset() -> vec3i {
    return bloxdPackInputs.renderOffset;
}

// The unit vector towards the sun, in world orientation; 0 when there's no sun.
// It's below the horizon (y < 0) at night. The moon is always opposite it.
fn bloxdSunDirection() -> vec3f {
    return bloxdPackInputs.sunDirection;
}

// The unit vector for bloxdShadow's light direction, in world orientation.
// From the sun by day (or skybox), and the moon by night. Never points upwards.
fn bloxdShadowDirection() -> vec3f {
    return bloxdPackInputs.shadowDirection;
}

// Seconds since the page loaded. As an f32, it has sub-millisecond precision
// for the first 4.5 hours. Get a recurring timer using bloxdSeconds() % period.
fn bloxdSeconds() -> f32 {
    return bloxdPackInputs.seconds;
}

// Whether block and sky lighting is on. When it's off, BloxdLightIn's
// blockLight and heldLight are 0, and its skyLight and light colours are 1.
fn bloxdLit() -> bool {
    return bloxdPackInputs.lit != 0u;
}

// What kind of block, item or lifeform a face is. Any number of flags may be
// set, possibly even none. For example, sandstone is sand and rock.
struct BloxdFlags {
    opaque: bool,     // Opaque blocks, i.e. full cubes with no gaps or holes.
    emissive: bool,   // Blocks that emit light, e.g. lava and glowing ores.
    vegetation: bool, // Leaves, grass blocks and leafy plants, e.g. tall grass.
    dirt: bool,       // Soil, grass blocks included. Rocky Dirt is rock too.
    sand: bool,       // Sand, Red Sand and every sandstone, which is rock too.
    rock: bool,       // Stone variants, and more, e.g. gravel, ores and magma.

    // Drawn as block models, so never part of terrain or flagged as opaque.
    slab: bool,       // Half blocks.
    stairs: bool,     // Stairs and corner stairs.
    flat: bool,       // Planes, e.g. tall grass, flowers, crops and cobwebs.

    placed: bool,     // Blocks placed as part of chunks. Not items or vehicles.
    held: bool,       // Items in a hand, in first or third person.
    dropped: bool,    // Dropped items, on the ground, on a belt or in a pipe.
    thrown: bool,     // Items in flight, e.g. snowballs, arrows and rockets.

    lifeform: bool,   // Players, mobs and NPCs. Includes armour and cosmetics.
}

// Convert a render position to a world position, with possible f32 inaccuracy.
fn bloxdWorldPosition(position: vec3f) -> vec3f {
    return position + vec3f(bloxdRenderOffset());
}

// Smooth value noise: 4 independent channels, each 0-1, equal to
// bloxdValueNoise2dLattice at integer coordinates. Repeats every 256 in x and
// y. It blends in 1/256 steps, so stretching a small range of it shows bands.
fn bloxdValueNoise2d(p: vec2f) -> vec4f {
    let cell = floor(p);
    let t = p - cell;
    let uv = fract((cell + 0.5) / 256.0) + t * t * (3.0 - 2.0 * t) / 256.0;
    return textureSampleLevel(bloxdNoiseTexture, bloxdNoiseSampler, uv, 0.0);
}

// Random values at integer coordinates, the same in every frame and program:
// 4 independent channels, each 0-1 in 256 levels. Repeats every 256 in x and
// y. A cheap hash, e.g. a random value per block.
fn bloxdValueNoise2dLattice(point: vec2i) -> vec4f {
    return textureLoad(bloxdNoiseTexture, point & vec2i(255), 0);
}

// Smooth value noise in 3D: 4 independent channels, each 0-1. Repeats every
// 256 along x, y and z, though slanted cuts and volumes wider than about 43
// can show shifted copies, as can a 2D picture with time as z.
fn bloxdValueNoise3d(p: vec3f) -> vec4f {
    let z = floor(p.z);
    let t = p.z - z;
    let shift = vec2f(37.0, 81.0);
    // Integer shifts wrapped to 0-255, exact for |z| < 65536.
    let low = fract(z * shift / 256.0) * 256.0;
    let high = fract((z + 1.0) * shift / 256.0) * 256.0;
    let blend = t * t * (3.0 - 2.0 * t);
    let lower = bloxdValueNoise2d(p.xy + low);
    let upper = bloxdValueNoise2d(p.xy + high);
    return mix(lower, upper, blend);
}

// bloxdValueNoise2d(p).x and its slope, as (value, d/dx, d/dy), in one read,
// e.g. for a surface's tilt. Its value is within 2/255 of bloxdValueNoise2d's,
// without its 1/256 steps. d/dx is 0 at integer x, and d/dy at integer y.
fn bloxdValueNoise2dSlope(p: vec2f) -> vec3f {
    let cell = floor(p);
    let t = p - cell;
    // x at (0, 1), y at (1, 1), z at (1, 0) and w at (0, 0) from cell.
    let uv = fract((cell + 1.0) / 256.0);
    let g = textureGather(0, bloxdNoiseTexture, bloxdNoiseSampler, uv);
    let e = t * t * (3.0 - 2.0 * t);
    let a = vec2f(g.z, g.x) - g.w;
    let b = g.w - g.z - g.x + g.y;
    let value = g.w + dot(a, e) + b * e.x * e.y;
    return vec3f(value, 6.0 * t * (1.0 - t) * (a + b * e.yx));
}

// Smooth gradient noise (simplex): one channel, 0-1, centred on 0.5 and
// mostly within 0.2-0.8. Repeats every 209 along three slanted directions.
fn bloxdGradientNoise2d(p: vec2f) -> f32 {
    let s = floor(p + dot(p, vec2f(0.366025403784439)));
    let x0 = p - s + dot(s, vec2f(0.211324865405187));
    let i1 = select(vec2f(0.0, 1.0), vec2f(1.0, 0.0), x0.x > x0.y);
    let x1 = x0 - i1 + 0.211324865405187;
    let x2 = x0 - 0.577350269189626;
    let c = vec2i(s);
    let g0 = bloxdValueNoise2dLattice(c).xy * 2.0 - 1.0;
    let g1 = bloxdValueNoise2dLattice(c + vec2i(i1)).xy * 2.0 - 1.0;
    let g2 = bloxdValueNoise2dLattice(c + 1).xy * 2.0 - 1.0;
    let d = vec3f(dot(x0, x0), dot(x1, x1), dot(x2, x2));
    let n = vec3f(dot(g0, x0), dot(g1, x1), dot(g2, x2));
    var w = max(0.5 - d, vec3f(0.0));
    w = w * w;
    return saturate(0.5 + 36.0 * dot(w * w, n));
}

// Smooth gradient noise (simplex) in 2D that tiles every period (both > 0): 2
// independent channels, each 0-1, centred on 0.5, with features about 0.7
// across, stretched to fit whole grid cells into each period. Periods up to
// 100 each way don't repeat within. For periods 1-64, seeds at least twice
// the larger period apart (mod 256) give unrelated noise; closer ones can
// give shifted copies.
fn bloxdGradientNoise2dPeriodic(p: vec2f, period: vec2f, seed: vec2i) -> vec2f {
    let steps = max(round(period * vec2f(1.2247449, 0.70710678)), vec2f(1.0));
    // Wrapped to one period first, so far out only this division rounds.
    let r = p / period;
    let ab = (r - floor(r)) * steps * vec2f(0.577350269189626, 1.0);
    let q = vec2f(ab.x + ab.y, ab.x - ab.y);
    let s = floor(q + dot(q, vec2f(0.366025403784439)));
    let x0 = q - s + dot(s, vec2f(0.211324865405187));
    let i1 = select(vec2f(0.0, 1.0), vec2f(1.0, 0.0), x0.x > x0.y);
    let x1 = x0 - i1 + 0.211324865405187;
    let x2 = x0 - 0.577350269189626;
    let c = vec2i(s);
    // Corners wrap to the period as i + j and i - j do: the first by its
    // remainder, the others 0-2 steps on along i + j and -1-1 along i - j.
    let wrap = vec2i(steps);
    let span = 2 * wrap;
    let m = (vec2i(c.x + c.y, c.x - c.y) + wrap) % span;
    let first = select(m, m + span, m < vec2i(0)) - wrap;
    var u = first.x + vec3i(0, 1, 2);
    var v = first.y + vec3i(0, i32(i1.x) - i32(i1.y), 0);
    u = select(u, u - span.x, u >= vec3i(wrap.x));
    v = select(v, v - span.y, v >= vec3i(wrap.y));
    v = select(v, v + span.y, v < vec3i(-wrap.y));
    // u + v is even, so the shifts halve exactly.
    let tx = ((u + v) >> vec3u(1u)) + seed.x;
    let ty = ((u - v) >> vec3u(1u)) + seed.y;
    let g0 = bloxdValueNoise2dLattice(vec2i(tx.x, ty.x)) * 2.0 - 1.0;
    let g1 = bloxdValueNoise2dLattice(vec2i(tx.y, ty.y)) * 2.0 - 1.0;
    let g2 = bloxdValueNoise2dLattice(vec2i(tx.z, ty.z)) * 2.0 - 1.0;
    let d = vec3f(dot(x0, x0), dot(x1, x1), dot(x2, x2));
    let nx = vec3f(dot(g0.xy, x0), dot(g1.xy, x1), dot(g2.xy, x2));
    let ny = vec3f(dot(g0.zw, x0), dot(g1.zw, x1), dot(g2.zw, x2));
    var w = max(0.5 - d, vec3f(0.0));
    w = w * w;
    return saturate(0.5 + 36.0 * vec2f(dot(w * w, nx), dot(w * w, ny)));
}

// Smooth gradient noise (simplex) in 3D: one channel, 0-1, centred on 0.5
// and mostly within 0.25-0.75; 0.5 at its grid's corners, e.g. at integer
// coordinates that sum to a multiple of 3. Repeats along slanted directions,
// the shortest about 34; a plane of constant z only every 362.
fn bloxdGradientNoise3d(p: vec3f) -> f32 {
    let s = floor(p + dot(p, vec3f(1.0 / 3.0)));
    let x0 = p - s + dot(s, vec3f(1.0 / 6.0));
    // One strict test, so ties (as at every integer p) step along x, then y.
    let e = vec3f(step(x0.yz, x0.xy), select(0.0, 1.0, x0.z > x0.x));
    let i1 = e * (1.0 - e.zxy);
    let i2 = 1.0 - e.zxy * (1.0 - e);
    let x1 = x0 - i1 + 1.0 / 6.0;
    let x2 = x0 - i2 + 1.0 / 3.0;
    let x3 = x0 - 0.5;
    let k = vec2i(15, 109);
    let c = vec3i(s);
    let a = c.xy + c.z * k;
    let o1 = vec3i(i1);
    let o2 = vec3i(i2);
    let g0 = bloxdValueNoise2dLattice(a).xyz * 2.0 - 1.0;
    let g1 = bloxdValueNoise2dLattice(a + o1.xy + o1.z * k).xyz * 2.0 - 1.0;
    let g2 = bloxdValueNoise2dLattice(a + o2.xy + o2.z * k).xyz * 2.0 - 1.0;
    let g3 = bloxdValueNoise2dLattice(a + 1 + k).xyz * 2.0 - 1.0;
    let d = vec4f(dot(x0, x0), dot(x1, x1), dot(x2, x2), dot(x3, x3));
    let n = vec4f(dot(g0, x0), dot(g1, x1), dot(g2, x2), dot(g3, x3));
    var w = max(0.5 - d, vec4f(0.0));
    w = w * w;
    return saturate(0.5 + 33.0 * dot(w * w, n));
}

// Smooth gradient noise (simplex) in 4D: one channel, 0-1, centred on 0.5
// and mostly within 0.3-0.7. Repeats along slanted directions, the shortest
// about 14; a 3D cut of constant w only every 362. E.g. for seamless 2D loops,
// with time on a circle in z and w.
fn bloxdGradientNoise4d(p: vec4f) -> f32 {
    let s = floor(p + dot(p, vec4f(0.309016994374947)));
    let x0 = p - s + dot(s, vec4f(0.138196601125011));
    // Each axis's rank by offset: corners step along the largest first.
    let isX = step(x0.yzw, x0.xxx);
    let isYZ = step(x0.zww, x0.yyz);
    let rank = vec4f(isX.x + isX.y + isX.z, 1.0 - isX.x + isYZ.x + isYZ.y,
        2.0 - isX.y - isYZ.x + isYZ.z, 3.0 - isX.z - isYZ.y - isYZ.z);
    let i1 = saturate(rank - 2.0);
    let i2 = saturate(rank - 1.0);
    let i3 = saturate(rank);
    let x1 = x0 - i1 + 0.138196601125011;
    let x2 = x0 - i2 + 0.276393202250021;
    let x3 = x0 - i3 + 0.414589803375032;
    let x4 = x0 - 0.447213595499958;
    let kz = vec2i(15, 109);
    let kw = vec2i(195, 223);
    let c = vec4i(s);
    let a = c.xy + c.z * kz + c.w * kw;
    let j1 = vec4i(i1);
    let j2 = vec4i(i2);
    let j3 = vec4i(i3);
    let o1 = j1.xy + j1.z * kz + j1.w * kw;
    let o2 = j2.xy + j2.z * kz + j2.w * kw;
    let o3 = j3.xy + j3.z * kz + j3.w * kw;
    let g0 = bloxdValueNoise2dLattice(a) * 2.0 - 1.0;
    let g1 = bloxdValueNoise2dLattice(a + o1) * 2.0 - 1.0;
    let g2 = bloxdValueNoise2dLattice(a + o2) * 2.0 - 1.0;
    let g3 = bloxdValueNoise2dLattice(a + o3) * 2.0 - 1.0;
    let g4 = bloxdValueNoise2dLattice(a + 1 + kz + kw) * 2.0 - 1.0;
    let d0 = vec3f(dot(x0, x0), dot(x1, x1), dot(x2, x2));
    let d1 = vec2f(dot(x3, x3), dot(x4, x4));
    let n0 = vec3f(dot(g0, x0), dot(g1, x1), dot(g2, x2));
    let n1 = vec2f(dot(g3, x3), dot(g4, x4));
    var w0 = max(0.5 - d0, vec3f(0.0));
    var w1 = max(0.5 - d1, vec2f(0.0));
    w0 = w0 * w0;
    w1 = w1 * w1;
    return saturate(0.5 + 32.0 * (dot(w0 * w0, n0) + dot(w1 * w1, n1)));
}


// Texels along each side of the cloud texture.
const bloxdCloudTextureSize: i32 = 512;

// The value the pack's bloxdCloudTexture hook gave this texel of the cloud
// texture, which wraps. It's baked once: to move a pattern, offset the texels
// you read. For no seam, the hook must repeat every bloxdCloudTextureSize too.
fn bloxdCloudTexel(texel: vec2i) -> f32 {
    return textureLoad(bloxdSkyCellTexture, texel & vec2i(511), 0).x;
}

// The signed distance, in texels, from a texel to the nearest of the other
// kind (bloxdCloudTexture's values above 0 are one kind, the rest the other;
// NaN may count as either), as the larger of |dx| and |dy|: negative from a
// texel above 0, -1 or 1 beside an edge, capped at 16 either way. 0 where the
// engine couldn't work it out.
fn bloxdCloudSignedDistance(texel: vec2i) -> f32 {
    let r = textureLoad(bloxdSkyCellReachTexture, texel & vec2i(511), 0);
    let near = min(min(abs(r.x), abs(r.y)), min(abs(r.z), abs(r.w)));
    return select(near, -near, r.x < 0.0);
}

// bloxdCloudSignedDistance counting only the texels ahead: those in the
// quarter direction's signs point into, its edges along x and y included (a 0
// in direction counts as negative). From a texel where it's r, a march that
// way, one texel along x or y at a time, can skip its next |r| - 1 steps.
fn bloxdCloudSignedDistanceAhead(texel: vec2i, direction: vec2f) -> f32 {
    let r = textureLoad(bloxdSkyCellReachTexture, texel & vec2i(511), 0);
    let ahead = select(r.yw, r.xz, direction.x > 0.0);
    return select(ahead.y, ahead.x, direction.y > 0.0);
}

struct BloxdVertexIn {
    position: vec3f,      // Render position.
    normal: vec3f,        // Unit vector pointing away from the face.
    localPosition: vec3f, // A model's local coordinates. 0 for terrain/liquid.
    flags: BloxdFlags,    // What kind of block, item or lifeform.
}

struct BloxdVertex {
    position: vec3f,      // The render position output. Normals don't change.
}

struct BloxdSurfaceIn {
    colour: vec3f,        // RGB colour = texture * tint * ambient occlusion.
    alpha: f32,           // Opacity.

    // Enchanted items and armour only, all 0 for anything else.
    enchantTier: u32,     // 1-5 for Tier 1-5.
    enchantColour: vec4f, // RGB enchant colour, and its animated alpha.
    enchantSpeed: f32,    // How fast the pattern moves, faster at higher tiers.

    // Players and mobs only, 0 for anything else: RGB overlay colour, e.g. the
    // red flash when hurt, and its alpha. bloxdLitColour mixes it into colour.
    overlayColour: vec4f,

    // These mean the same as in BloxdVertexIn, after the vertex hook.
    position: vec3f,      // Render position.
    normal: vec3f,        // Unit vector pointing away from the face.
    localPosition: vec3f, // A model's local coordinates. 0 for terrain/liquid.
    flags: BloxdFlags,    // What kind of block, item or lifeform.

    // These are all 0 if the face has no texture. Most models use textureId 0.
    textureId: u32,       // This face's texture. Compare with bloxdTextureId*.
    textureRotation: u32, // Quarter turns clockwise, which bloxdTexel applies.
    uv: vec2f,            // The texture spans 0-1. fract(uv) is drawn.
    mipLevel: f32,        // Texture mipmap level. 0 = full size, 1 = half, etc.
}

struct BloxdSurface {
    colour: vec3f,        // RGB colour output.
#ifdef BLOXD_ALPHA
    alpha: f32,           // Opacity output.
#endif
    emission: vec3f,      // Emissive RGB, added after lighting, before fog.
    enchantColour: vec4f, // Enchant output, mixed in by bloxdLitColour.
    overlayColour: vec4f, // Overlay output, mixed in by bloxdLitColour.
}

// blockLight, skyLight and heldLight are 0-1, from the 0-15 light levels on an
// ease-out curve, e.g. 6->0.45, 12->0.92. They all exclude ambientLightColour.
// bloxdLitColour lights a surface from these as the engine does.
struct BloxdLightIn {
    litColour: vec3f,  // Lit and enchanted RGB colour, before emission and fog.
    directional: f32,  // Summed Lambert from directional lights; 0 if none.
    diffuse: vec3f,    // The material's RGB response to directional light.
    emissive: vec3f,   // The material's RGB glow, added to directional light.
    ambient: vec3f,    // RGB ambient colour, added to directional light.
    blockLight: vec3f, // RGB block light; 0 when !bloxdLit().
    skyLight: f32,     // Sky light; 1 when !bloxdLit().
    ambientLightColour: vec3f, // Minimum RGB light; 1 when !bloxdLit().
    skyLightColour: vec3f, // RGB colour of skyLight; 1 when !bloxdLit().
    heldLight: vec3f,  // RGB held light; 0 when !bloxdLit() or no light held.
    fogColour: vec3f,  // The game's RGB fog colour; 0 when the game has no fog.
    fogAlpha: f32,     // 0 = no fog, 1 = only fogColour.

    // These are the same as in BloxdSurfaceIn.
    position: vec3f,      // Render position.
    normal: vec3f,        // Unit vector pointing away from the face.
    localPosition: vec3f, // A model's local coordinates. 0 for terrain/liquid.
    flags: BloxdFlags,    // What kind of block, item or lifeform.
    textureId: u32,       // This face's texture. Compare with bloxdTextureId*.
    textureRotation: u32, // Quarter turns clockwise, which bloxdTexel applies.
    uv: vec2f,            // The texture spans 0-1. fract(uv) is drawn.
    mipLevel: f32,        // Texture mipmap level. 0 = full size, 1 = half, etc.
}

struct BloxdLight {
    colour: vec3f, // Final RGB colour, emission and fog included.
}

struct BloxdOpaqueBehind {
    hit: bool,       // False where nothing opaque is behind (sky).
    position: vec3f, // The render position; 0 when !hit.
    distance: f32,   // From the camera; 0 when !hit.
}

struct BloxdSkyIn {
    position: vec3f,       // A render position on the Earth sky, far away.
    direction: vec3f,      // Unit vector from the camera towards position.
    screenPosition: vec2f, // This pixel, in pixels from the top left.

    // The game's settings for the Earth sky, which bloxdDefaultSkyLight reads.
    luminance: f32,        // Exposure, above 0: lower is brighter.
    turbidity: f32,        // Haze: higher is hazier.
    rayleigh: f32,         // Air scattering: higher is more saturated.
    yCameraOffset: f32,    // Blocks below the camera the sky is seen from.
    tint: vec3f,           // RGB colour the sky is multiplied by.

    // Drawn over the sky after this hook, in order: fog, then the day/night
    // cycle's stars, then its sun and moon. Opacities are 0 when hidden.
    fogColour: vec3f,      // The game's RGB fog colour; 0 when it has no fog.
    fogAlpha: f32,         // 0 = no fog, 1 = only fogColour.
    sunOpacity: f32,
    moonOpacity: f32,
    starOpacity: f32,

    // The game's light colours, as BloxdLightIn has them on lit blocks.
    skyLightColour: vec3f,     // RGB colour of skyLight; 1 when !bloxdLit().
    ambientLightColour: vec3f, // Minimum RGB light; 1 when !bloxdLit().
}

struct BloxdSky {
    colour: vec3f, // RGB colour output, before fog and dithering.
}

fn bloxdDefaultVertex(vertex: BloxdVertexIn) -> BloxdVertex {
    return BloxdVertex(vertex.position);
}

fn bloxdDefaultSurface(surface: BloxdSurfaceIn) -> BloxdSurface {
    return BloxdSurface(
        surface.colour,
#ifdef BLOXD_ALPHA
        surface.alpha,
#endif
        vec3f(0.0),
        surface.enchantColour,
        surface.overlayColour,
    );
}

// Apply this fragment's fog to colour, as the engine does.
fn bloxdApplyFog(colour: vec3f, light: BloxdLightIn) -> vec3f {
    return mix(colour, light.fogColour, light.fogAlpha);
}

// How the face's material and angle light it: directional light on its
// diffuse colour, plus its emissive and ambient terms, clamped to 0-1.
fn bloxdShading(light: BloxdLightIn) -> vec3f {
    let diffuse = light.directional * light.diffuse;
    return saturate(diffuse + light.emissive + light.ambient);
}

// The world's light at this fragment: the brightest of block, sky and held
// light, none below ambientLightColour.
fn bloxdWorldLight(light: BloxdLightIn) -> vec3f {
    let ambientLight = light.ambientLightColour;
    let blockLight = ambientLight + light.blockLight * (1.0 - ambientLight);
    let skyLight = mix(ambientLight, light.skyLightColour, light.skyLight);
    let heldLight = ambientLight + light.heldLight * (1.0 - ambientLight);
    return max(max(blockLight, skyLight), heldLight);
}

// The surface's colour lit as the engine does, before emission and fog:
// mixed with overlayColour, then bloxdShading, then mixed with
// enchantColour, then bloxdWorldLight.
fn bloxdLitColour(surface: BloxdSurface, light: BloxdLightIn) -> vec3f {
    let overlay = surface.overlayColour;
    let overlaid = mix(surface.colour, overlay.rgb, overlay.a);
    let shaded = bloxdShading(light) * overlaid;
    let enchant = surface.enchantColour;
    let enchanted = mix(shaded, enchant.rgb, enchant.a);
    return max(enchanted * bloxdWorldLight(light), vec3f(0.0));
}

fn bloxdDefaultLight(surface: BloxdSurface, light: BloxdLightIn) -> BloxdLight {
    let lit = bloxdLitColour(surface, light);
    return BloxdLight(bloxdApplyFog(lit + surface.emission, light));
}
```

## Relacionado

- [Referencia de la API](../api/) — la versión anotada de esta cabecera
- [Validación de sombreadores](shader-validation.md) — HEADER_VERSION y la revalidación de paquetes guardados
- [Datos del motor](engine-data.md) — el ledger de mediciones
