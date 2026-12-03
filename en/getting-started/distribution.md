# Distribution

> Target API: 5 · Status: Verified

## Release format

1. Zip with `pack.json` at the root, within the size limits ([Pack structure](pack-structure.md))
2. Verify `pack.json` sits at the zip root (a single common root folder is stripped automatically)
3. Polish `name` / `author` / `description` for release

## The in-game Shader Packs listing

Open **Shader Packs** from the settings' Shader Pack screen to browse and use published packs.

- **Sorting**: Popular / Updated / Newest
- **Filters**: Terrain / Water / Sky / Models / Shadows / All Games
- **Preview**: before/after comparison screenshots (Forest / Desert / Water / Night / Cave scenes), lag rate, size, file count, updated date
- **Using**: the Use Pack button installs a pack as yours instantly (the game handles the download)
- **Favourites**: packs you favourite show up under "My Packs"

### Publishing a pack (Publish Pack)

You can publish your own pack from the same screen. The main rules:

| Item | Limit |
|---|---|
| Upload size | **512 KB** (the JSON payload including every file) |
| Pack name | 3–32 characters |
| Description | up to 300 characters |

- A published pack appears in the listing immediately, and its **screenshots are generated automatically** (full size 3840×2160, thumbnail 640×360; generation can take a few minutes, and re-generation at most once every 30 minutes)
- A version whose screenshots failed to generate is visible only to you until you upload a fixed version
- **Unlist** removes the pack from the listing (players already using it keep it)
- Uploading a new version (Upload New Version) also handles renaming and description edits, all from the same screen
- Publishing requires being logged in
- Packs broken by a game update (those failing validation after an API change) are hidden from the listing until the author uploads a fix

## Pre-release checklist

- [ ] `apiVersion: 5` (number, not string)
- [ ] All 8 variants pass validation (empty error list on the loader screen)
- [ ] Verified visually in both an allow game and a strict game
- [ ] Vertex-animation / `discard` packs clearly marked allow-only
- [ ] Tested games and date noted in the release notes (builds change)
- [ ] If publishing to the in-game listing, checked the look in every screenshot scene (Forest / Desert / Water / Night / Cave)

## After release

- Player-saved packs re-validate automatically when engine header or texture registry change with a game update
- **Packs distributed as v1–v4 become silently inactive** on v5 (see [pack.json](manifest.md)) — players only see the status line, so publish and announce an updated version
- A pack published to the in-game listing that a game update breaks gets a status line telling players it "stopped working after a Bloxd update — wait for the author to fix it or delete it" — upload a fix
- When the API updates, follow [Version History](../history/) migration steps, bump, and re-release
