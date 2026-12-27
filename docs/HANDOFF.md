# Handoff: Namma Bengaluru

This file lets a new Claude session (or a person) carry on with the project without the earlier
conversations. Start by reading it, then `README.md` (what the game has) and `docs/GAME_OUTLINE.md`.

## 1. Where things stand

- **Repo:** `srivas95/Bangalore-GTA-`. **Working branch:** `claude/clever-carson-z0m3zn` (all work
  below up to history item 8 is there; nothing is merged into `main` yet). Items 7 and 8 are on
  `claude/wonderful-sagan-9jmtgh`, merged by PR #1; item 9 is on that branch.
- **Version:** 0.11.0 (`package.json`, `apps/desktop`, `apps/mobile`, Android `versionCode 13`,
  service-worker cache `namma-bengaluru-v9` in `public/sw.js`). Bump all of these together.
- **CI:** `.github/workflows/build-apps.yml` ("Build apps") builds the web bundle, a Windows exe
  (Electron) and an Android APK (Capacitor) on every push to `main`, `master` or `claude/**`.
  Commits that touch only `docs/**` or `*.md` don't trigger it. The last code commit (`9bf66b4`) is green.
- **History note:** the branch has several "Work in progress … (checkpoint)" commits from the last
  round, made while background agents were mid-task. They all build; the finished state is at the tip.

## 2. The project in one paragraph

An open-world, GTA-style game set in Bengaluru, in **three.js r186**, bundled with **Vite 5**. The city,
people, signs and most vehicles are generated in code. The assets are: fonts, recorded sounds
(`SOUND_CREDITS.md`), the "Bus Simulator India - Traffic Cars" vehicle pack (CC BY 4.0) and Poly Haven
street props and textures (CC0), all credited in `MODEL_CREDITS.md` and on the start screen. The city is built on Bengaluru's real road network, compressed
around Majestic. It has traffic that keeps left and weaves, Namma Metro and BMTC bus rides, hired
autos, an auto-driver job, food-delivery gigs, police (Hoysala) chases with wanted stars, weapons,
garages, a monsoon with floods, day and night, and a story (Act I). It runs in the browser and ships
as a Windows exe and an Android APK.

## 3. Running and building

```bash
npm ci
npm run dev        # dev server
npm run build      # -> dist/
npm run preview    # serves dist/ on :4173 (what the headless tests use)
```

App builds: `npm run app:windows`, `npm run app:android` (see `docs/BUILDING.md`).

**Debug hook:** `window.__game` exposes `{ audio, city, story, metroRide, rides, autoDuty, gangs,
pickups, particles, metro, scene, player, traffic, layout, renderer, camera, rig, missions, hud,
streetLife, free, input, step(n), police, env, signals, world, ... }`. `step(n)` advances n frames
of 1/60 s. Set `window.__freeCam = true` to place `__game.camera` yourself. `?detail=lite` (or the
settings) selects the phone detail level.

## 4. Code map

| Path | What it is |
| --- | --- |
| `src/main.js` | Start-up, the main loop, the world object, vehicle-vehicle contacts (`resolveVehicleContacts`), parking, `__game` |
| `src/config.js` | Constants, shop signs and brands (`SHOP_SIGNS`), fuel brands, dialogue |
| `src/world/mapdata.js` | **Real geography**: `SCALE`, `geo(lat, lon)`, `WORLD` bounds, `URBAN` areas, arterials (incl. NICE Road), metro lines and stations, railway, parks, lakes, districts, `SPECIAL_BLOCKS` (landmark sites), `HOTEL_SITES`, `AIRPORT`, `AIRBASE`, police stations, hospitals, flyovers, underpasses, spawn |
| `src/world/roadnet.js` | Builds the road network: arterials plus a generated street grid (`gridWorld` keeps the grid anchored when the world grows) |
| `src/world/layout.js` | Junctions, traffic edges, blocks, landmark/hotel block assignment (`assignSpecials`, the `NEED` size table), spatial queries |
| `src/world/city.js` | Builds the city: kerbs, lots, buildings, shops, parks (Cubbon), trees, lamps, tanks, text signs, distance culling |
| `src/world/landmarks.js` | One builder per landmark (`LANDMARKS`), e.g. Vidhana Soudha, KBS, airport, air force station, the 10 new ones |
| `src/world/infrastructure.js` | Roads, junctions, underpasses, flyovers, NICE Road toll plaza |
| `src/world/railway.js`, `metro.js` | Indian Railways lines and stations (KSR, Yeshwanthpur...), Namma Metro |
| `src/world/signboards.js`, `textures.js` | Canvas-painted shop signboards (flex/painted/ACP, brand logos), facades, atlases |
| `src/world/ao.js` | Baked top-down ground shading (rasterised into a byte array, capped at 4096 px) |
| `src/entities/vehicle.js` | **Vehicle physics** (San Andreas-style handling table), damage, fire, visuals |
| `src/entities/vehicleModels.js`, `carBodies.js`, `liveries.js` | Vehicle types (`VEHICLE_TYPES`), builders, real Indian car models (`CAR_MODELS`, `TYPE_MODELS`), liveries |
| `src/entities/packVehicles.js` | The traffic-cars pack (`public/models/traffic-cars.glb`, built by `tools/models/prepare_traffic_cars.py`): `PACK_TYPES` maps each pack vehicle to a game type, `PACK_SHARE` how often a type uses the pack; each vehicle is baked at load into one skinned mesh (wheel bones) with one atlas material |
| `src/world/trees.js` | The Blender trees (`public/models/trees.glb`, built by `tools/models/build_trees.py`): species choice per placement, one baked far mesh per chunk (a little of it every frame), dynamic near instancing |
| `src/world/simplify.js`, `offscreen.js` | Detail levels: `weld` (shared corners), `coarse` (a shorter index over the same vertices, from the simplifier that ships with three.js); `Offscreen` hides vehicles and people out of view during a render and picks vehicle levels |
| `src/world/kit.js` | The building kit (`public/models/building-kit.glb`, `tools/models/build_kit.py`): `KitStore` of every building, `generate` (pieces from the facade layout), `KitField` (instanced, nearest buildings) |
| `src/entities/vehicleParts.js` | Wheels and wing mirrors for the game's own vehicles (`public/models/vehicle-parts.glb`, `tools/models/build_vehicle_parts.py`): `part` (light `_lo` versions on lite, mirrored copies for the -x side), `tyre` (bead moved to the rim size); `vehicleModels.js` `VB.wheel` and `RIMS` use them |
| `src/world/props.js` | Poly Haven street props (`public/models/street-props.glb`, `tools/models/prepare_polyhaven.py`); `city.js` `streetProps()` lays them out, one instanced mesh per kind holds the nearest |
| `src/entities/traffic.js` | **AI traffic** (kinematic lane-following, junction reservation, contacts and crashes) |
| `src/entities/player.js`, `pedestrians.js`, `human.js`, `gangs.js` | Player, street life, people, rowdies |
| `src/systems/*` | Police, missions, story, rides (autos and buses), auto duty, metro ride, garages, GPS, audio, environment (weather, time), signals, weapons, settings |
| `src/ui/hud.js`, `touch.js` | HUD, minimap, map, touch controls |
| `tools/headless/` | Headless test scripts (section 7) |

## 5. Things to know before changing code

- **Map scale.** `SCALE = 3` in `mapdata.js`: real distances divided by 3 around Majestic
  (`x = (lon − 77.5713) · 108600 / SCALE`, `z = (12.9767 − lat) · 110600 / SCALE`, +x east, +z
  south). Everything placed on the map is given in lat/lon and follows `SCALE`; sizes of shapes
  drawn at the old 1:5 scale use `S5 = 5 / SCALE`. Buildings and landmarks are real size. The street
  grid spacing is `STREET_SPACING = 200` m. `WORLD` is about 11.6 × 13.5 km of game space.
  Fares, delivery pay and the timed story run use `SCALE` so they stay real-world.
- **Load cost.** Load time and memory grow with map area (JS heap ~700–800 MB on high detail).
  1:2.5 was tried and rejected (about 200 s load and ~900 MB in the test container, too much for phones).
  A bigger map really needs the city generated and freed by region (streaming), which isn't done.
- **Landmarks.** Add a site to `SPECIAL_BLOCKS` (`zone: 'landmark', landmark: '<name>'`), a minimum
  inner size to `NEED` in `layout.js`, and a builder in `LANDMARKS` that returns `{ name, x, z }`
  (that makes it a map POI). A landmark goes in the block containing its point, else the nearest
  block that fits. Park landmarks are listed on the park (`PARKS[...].landmarks`). Hotels and malls
  go in `HOTEL_SITES` and are assigned nearest-first to blocks that can take a tower.
- **Distance culling** (`city.js`) uses world-space bounding-sphere centres; meshes placed by
  transform (text signs) depend on that. Keep it if you change culling.
- **Traffic** (`traffic.js`) is kinematic: each agent follows a lane path (`a.path`, `a.s`, lateral
  offset `a.lat`) with speed from `gapAhead()`. Before the stop line it plans its turn (`planTurn`)
  and waits while the turn would cut across someone in the junction (`junctionClear`), while the
  exit is full (`exitClear`), or for someone arriving sooner (`approachClear`); after 10 s it creeps in.
  It follows at stopping distance. `resolveContacts()` stops pass-through: within 160 m of the player
  a contact closing faster than 5 m/s is a crash (dents, sparks, riders thrown off, the lighter
  vehicle released into physics as a `temp` wreck that is recycled once 340 m away); slower contacts
  push the striker back. Vehicles only "ghost" through each other out of sight (> 140 m) to break jams.
  Agents with `keep` (a hired auto or a bus carrying the player) are never released.
- **Handling** (`vehicle.js`): a `HANDLING` table per type (traction, traction loss, bias, drive F/R/4,
  turn mass, drag, brake bias, steering lock and falloff, cg height, handbrake grip), with
  `handlingFor()` defaults for unknown types and `spec.handling` overrides. It's our own model
  inspired by GTA San Andreas' handling settings; no Rockstar code or data.
- **New vehicle types** need entries in `VEHICLE_TYPES`, the builder dispatch, traffic `BASE_MIX`
  (and `HEAVY` if big), `TOUGHNESS` in `vehicle.js`, and a check of type lists in `player.js`
  (conductor line), `cameraRig.js` (bus camera height) and `main.js` (heavy list in contacts).
  `spec.siren` gives a non-police vehicle a siren (the ambulance).
- **Conventions:** match the surrounding code (concise comments that explain why, same idioms);
  descriptive commit messages that say what changed and why, with numbers where tests were run;
  never put AI model names in code, comments or commits.

- **Removing things for good:** a vehicle needs `v.dispose()`, a person `disposeHuman(h)`, or their
  GPU memory leaks. `v.temp = true` means "tidy away when far off"; taking the vehicle clears it.
- **Detail levels** share the full model's vertices or bones. A person's bones hang from
  `human.group`, not from the detailed mesh, so what's in their hands shows at every level. A new
  skinned vehicle must go through `skipSkinnedWhenHidden`. Something that moves but should cast into
  the cached sun shadow (the cows) needs `userData.blob.casts`.
- **Sounds in the world** need a position: `audio.thud/crunch/punch(strength, x, z)`; without one they
  play at full volume wherever the player is. `world.vehicles` already holds everything in `world.dynamic`.
- **Pausing:** `input.paused` must follow the pause state, or keys pressed meanwhile act on resume.
- **Pack vehicles** have `model.pack` set and no `model.color` (garage resprays skip them). A new
  pack vehicle needs a `PACK_TYPES` entry; a pack-only type needs a procedural fallback in
  `buildVehicleModel` (used if the GLB fails to load). `opts.pack` (template name) forces one.
- **Photo textures** (`textures.js` `loadPhotos`, `photo()`) are loaded before the city is built and
  drawn under the painted asphalt, concrete and plaster; without them the textures are as before.
- **Starting money:** every game starts with `START_MONEY` (₹1000); the story save keeps progress only.

## 6. History of requests (oldest first)

1. Foundations: skinned models, vehicles (Hoysala Ertiga, horns), expanded map (Yeshwantpur, Peenya,
   Koramangala, Indiranagar, Silk Board), dense traffic, signals, crowds, police, combat, day/night,
   monsoon floods, HUD, outline doc.
2. Erratic autos and two-wheelers, BMTC/Hoysala/metro liveries from photos, real brands, tyre-model
   driving, damage, real car models, weapons, rebuild on the real road network, usable Namma Metro,
   story Act I, settings and touch controls, garages, level crossings, airport road and Whitefield.
3. Windows exe and Android APK; Android memory crash fix; graphics passes (AO, halos, tone mapping,
   phone shadows, normal maps, colour cast, night brightness, trees); FPS; map zoom on mobile;
   animations; metro portals; GPS; mass-based crashes; sound realism; graphics-engine analysis
   (WebGPU benchmarked ~2× CPU cost on the WebGL2 fallback, deferred).
4. v0.9.0–0.9.2: real recorded voices, auto-driver duty, bus and auto rides, three.js r186; smoother
   driving and camera; faster hired autos; start with ₹1000; Sonniss GDC 2026 sounds; traffic
   stacking fixes; hailing autos fixed (walk while waiting); realistic Kannada-first signboards and
   brand logos (bundled OFL fonts); tighter cornering; Cubbon Park and Majestic detail (KBS buses,
   crowds, KSR clock tower); Platinum City moved; Taj Yeshwantpur, Vaishnavi Sapphire, Yeshwanthpur
   Jn., Sheraton Grand added; landmark signs that vanished far from Majestic fixed.
5. **v0.10.0 (latest request):** "Make the scale of the map much larger… areas are overlapping";
   "copy vehicle physics from GTA San Andreas"; "add more landmarks and NICE Road, the air force
   station in Yelahanka and 10 other landmarks"; "add more vehicle models"; "AI vehicles are still
   driving through each other, and not crashing". All five done (details in README and the commits).

6. **v0.11.0 (latest request):** use the uploaded "Bus Simulator India - Traffic Cars" pack;
   fix traffic standing still at junctions; Poly Haven props, characters and textures; always
   start with ₹1000; more vehicle models; then story phase 3 and live weather from Open-Meteo.
   - The pack's 31 vehicles drive in traffic, which adds six new types.
   - Junctions: wrecks are pushed off the road; parked vehicles use their real footprint;
     nobody enters a junction with a full exit; forcing in is limited; rings of waiting
     vehicles break up; head-on meetings inside junctions are seen; cows get shooed.
   - Poly Haven: 7 props and 3 textures. It has no character models.
   - ₹1000 every game (the save no longer restores money; the start screen said ₹500).
   - Eight more real cars.
   - Story: Acts II and III (10 missions). Act III is played as Vinay.
   - Live weather from Open-Meteo.

7. **Models in Blender (done, branch `claude/wonderful-sagan-9jmtgh`):** "use
   Blender to improve all character models", then "trees, the building kit and vehicles". Step 1 is done: `tools/models/build_people.py`
   (Blender 5.3 as the `bpy` Python module) models men's and women's bodies with faces, hands and
   feet, plus outfit pieces (hair, beard, moustache, saree with pallu, lungi, kurta, collar, cuffs,
   trouser bottoms, belt, shoes, chappals, helmet, police cap, backpack, lathi, bangles, earrings,
   bindi, jasmine, badge, name tag). It exports `public/models/people.glb`. Every piece is skinned
   with blended weights to the same 13 bones as `human.js`, and the rest rotations are identity, so
   the existing poses work unchanged. Each face's colour region is stored in TEXCOORD_0
   (u = region + 0.5, v = shade), so the game colours outfits itself. There is an `_lod` version of
   each big piece. Previews: `docs/people.png`, `docs/people-faces.png` (`--preview <folder>`
   renders them with Cycles). **Step 2 (done):** `human.js` `loadPeople()` (awaited in `main.js`
   before anything makes a person) reads the GLB; `createHuman` picks pieces for the outfit,
   merges them into one geometry shared by everyone with the same pieces (cached and never disposed;
   `geometry.dispose` is a no-op), and gives each person a palette, a `personMaterial` and a
   `THREE.LOD` of two SkinnedMeshes (full pieces under 14 m, `_lod` pieces beyond) on one skeleton.
   Female bodies have their own bone offsets (hips at 0.874); seated poses use the male hip height.
   `?people=0` keeps the old primitive people. `disposeHuman(h)` frees one person.
   `tools/headless/people-shots.mjs`: crowd shots, a row of pedestrians close up, and render stats.
   Majestic, old vs new: 598 vs 563 draws, 0.68 vs 0.70 M triangles, heap 747 vs 703 MB.
   **Trees (done):** `tools/models/build_trees.py` grows eight species in Blender (rain tree,
   gulmohar, pink trumpet `tabebuia`, coconut `palm`, `ashoka` (the columnar mast tree), `banyan`
   with aerial roots, `eucalyptus`, `jacaranda`): a trunk and levels of branches as bark tubes, and
   leaf cards filling a canopy shell round the twig ends, with normals pointing out of the canopy.
   Each species is one mesh (wood and leaves) in three versions (full, `_lod`, `_far`), exported to
   `public/models/trees.glb`, all mapped into one atlas painted at start-up (`textures.js`
   `treeAtlas`: leaf clusters, a palm frond, bark); colours are vertex colours. `src/world/trees.js`
   loads it (`loadTrees`, awaited in `main.js` before `buildCity`) and draws it (`buildTrees`,
   called from `city.js` `buildInstancedTrees`): static instanced meshes per species per 320 m chunk
   with the `_far` version, and for the chunks near the camera, dynamic instanced meshes per species
   and version refilled every 4 m of camera movement (full detail within 80 m, 40 m on lite; `_lod`
   to 200 m, 130 m on lite). The species is picked from the placement's `k` (avenue, park, rural,
   lake, the block's zone; `t: 2` front-yard trees; `t: 1` is always gulmohar) and a hash of its
   position, so the city's random sequence and layout are unchanged. `?trees=0` keeps the old
   procedural trees. `tools/headless/tree-shots.mjs`: Cubbon, Lalbagh, an avenue, Ulsoor, the
   countryside and a view over the city, with stats. Lite, old vs new: Cubbon 425 vs 479 draws,
   0.46 vs 0.44 M triangles; avenue 358 vs 400, 0.53 vs 0.48 M; over the city 598 vs 637, 0.61 vs
   0.52 M; render times within noise. Previews: `docs/trees.png`, `docs/trees-ingame.png`.
   **Building kit (done):** `tools/models/build_kit.py` models 13 low-poly facade pieces (chajja
   sunshade, sill, two box window grilles, split AC unit on brackets, balcony slab and its MS
   railing, tarpaulin and corrugated-tin shop awnings, glass-tower mullion fin, drain pipe, DTH dish,
   heritage cornice) and one 1024x512 atlas, embedded in `public/models/building-kit.glb`. The
   atlas's grilles, railing, AC front and side, tin and tarpaulin are Cycles renders of high-poly
   models (bars, rings, the AC's fan grille and louvres, a corrugated sheet, a wrinkled sheet); the
   rest is painted. Tintable parts are near-white and coloured per instance. `src/world/kit.js`:
   `city.js` `building()` records every building in a `KitStore` (14 floats each; the city has
   ~136k buildings); `KitField` (made in `main.js` after `loadKit`) keeps one instanced mesh per
   piece for the buildings within 140 m (70 m on lite, none on min), refilled every 6 m of camera
   movement. The pieces for a building come from where its facade texture paints the windows
   (`generate`: bays = round(2w/7) per front, 3.2 m floors, glass columns = 2 round(w/4), shop
   fronts = round(w/4)) and a hash of its position. Front faces only, except fins on all four
   faces of glass towers; dishes all face roughly south. `?kit=0` turns it off.
   `tools/headless/kit-shots.mjs`: full detail, old vs new: plaster street 539 vs 550 draws, 0.86
   vs 0.92 M triangles (~5,700 pieces); apartments 504 vs 513, 0.78 vs 0.84 M; lite +3-12 draws and
   +11-38 k triangles. Render times within noise. Previews: `docs/kit.png`, `docs/kit-ingame.png`.
   **Vehicles (done):** `tools/models/build_vehicle_parts.py` models wheels and wing mirrors for
   the game's own vehicles into `public/models/vehicle-parts.glb` (no textures; vertex colours
   carry baked shading, which `MeshBuilder.addGeometry` multiplies in for geometry flagged
   `userData.tint`). A car tyre (rounded shoulders, bulging sidewall) and a two-wheeler tyre, and
   eight rims, each split into `_metal` (tinted per vehicle), `_dark` and, for alloys and cast
   wheels, `_disc` (brake disc): `alloy5`, `alloy10`, `offroad` (Thar), `steel` (slotted cover:
   cabs, vans, Bolero, ambulance, tempo), `truck` (deep dish, nuts, hub cap: buses, lorries),
   `auto`, `cast` (scooters, sports bikes) and `wire` (the Bullet); a brake `caliper` (on the
   steering bone, so it doesn't spin) and `mirror_body`/`mirror_glass`. Every wheel part has a
   lighter `_lo` version for lite (fewer segments, no discs or calipers, plain spokes).
   `src/entities/vehicleParts.js` loads it (with the pack, before traffic); `VB.wheel` in
   `vehicleModels.js` builds wheels from it when it's loaded (`opts.rim`, `RIMS`), facing away from
   the centre line (mirrored copies for -x), with the tyre's bead moved to the rim size. Cars also
   get the new mirrors and spare wheel; the SUV arch cladding is now a band round the arch (the old
   full disc hid the recessed rims). `?parts=0` keeps the primitive wheels. The traffic-cars pack is
   unchanged: its visible two-wheelers are ~2.5-3 k triangles, heavier than ours but few on screen,
   and changing it would mean a Blender round trip of a CC-BY file whose loader depends on its node
   names, extras and texture order. `tools/headless/traffic-stats.mjs` (170 vehicles after a
   minute): the game's own vehicles average 2,634 vs 2,392 triangles on lite (+10%) and 3,036 vs
   2,361 on full (+29%, ~90 k over the traffic); draw calls per vehicle unchanged. Previews:
   `docs/vehicle-parts.png`, `docs/vehicle-parts-ingame.png`; `vehicle-shots.mjs` now adds a low
   look at the kerb-side wheels and the procedural taxi, auto, bikes, scooter, lorry and tempo.
8. **Frame rate and bug check (done, same branch):** "improve the games FPS by around 10? Also do a
   full error and bug check across, and fix any you see."
   **Frame cost** (`frame-cost.mjs`, JavaScript ms per frame, old vs new; the container has no GPU,
   so no real frame rate has been measured): full detail street 20.0 vs 12.1, spawn 18.2 vs 8.1,
   avenue 13.4 vs 8.5, night 19.2 vs 9.4; lite 15.3 vs 8.2, 12.1 vs 7.3, 8.6 vs 6.2, 16.5 vs 9.1.
   Triangles -24 to -48% on full and -19 to -43% on lite, draws about -10 to -14%. From vehicle
   levels at 16/45/100 m (one plain mesh with its riders baked in from 45 m, so wheels don't turn
   beyond that), people at 14/30/65 m, props at 14 m, vehicles and people out of view skipped, far
   trees baked into one mesh per chunk, and cheaper traffic look-ahead (same driving).
   **Bugs:** see the commits between `3732b3e` and `a465e34`. The main ones: garages sold on credit;
   a blast while climbing into a vehicle locked you in it; shot or blown-up traffic drove on; the
   garage menu, metro ride and arrests carried on after dying; MISSION FAILED never showed; a
   Hoysala with a dead crew kept the wanted level up; keys pressed while paused acted on resume;
   weapons vanished beyond 14 m; police cars and constables leaked GPU memory; trains hit you on
   the platform or a flyover above; closing the page while loading counted as a crash.

9. **Sound audit (done, same branch):** "Run a sound audit across the game. Fix any bugs you find."
   Each fault below was reproduced on the old build by `sound-check.mjs` and passes on the new one.
   Crashes, knocks and bullet hits had no position, so one 200 m away was as loud as one beside you.
   Police and parked-then-driven vehicles were counted twice (half the engine voices, and never
   under throttle). The radio played on after dying at the wheel; a held horn blared on after dying,
   in the garage menu, or for good if its recording loaded meanwhile. The sports bike's horn was
   silent when held; air and lorry horns started in the quiet part of their recordings (`from` in
   `HORNS`); held horns clicked at the loop; the near siren had a 0.6 s hole. Missing files were
   asked for every frame (now every 30 s). Sound didn't return after a phone call on iOS
   ("interrupted"; simulated only). Motorbikes only started up the first time you got on; parked cars
   started before you got in; electric vehicles had petrol engines (now a synthesised motor, class
   `ev`). Women spoke with a man's voice and the reverse; shot people sounded like a car crash;
   swimming made footsteps; the first bus past made no whoosh. All 261 recordings were measured:
   none missing, silent or clipped. Nobody has listened to the result on real speakers yet.

## 7. Testing (headless)

The game is tested in headless Chromium with software WebGL (SwiftShader), driven through
`window.__game`. Scripts are in `tools/headless/`; run them against `npm run preview` (port 4173).

- Playwright: `npm i -D playwright` locally, or point `PLAYWRIGHT` at an existing install (in Claude
  Code cloud containers: `PLAYWRIGHT=/opt/node22/lib/node_modules/playwright/index.mjs`, browser
  already installed). Launch args used: `--use-gl=angle --use-angle=swiftshader
  --enable-unsafe-swiftshader --ignore-gpu-blocklist`.
- **Run one browser at a time.** With SwiftShader the browser process can reach ~10 GB RSS; two at
  once got OOM-killed. Loading takes ~85–140 s in a cloud container. Add `page.on('crash')` handling
  and a timeout so a dead renderer can't hang a run.
- Screenshot outputs go to `OUT` (default `out/`).

| Script | Use |
| --- | --- |
| `layout-stats.mjs` | Node: block/edge counts and zones for the current map (fast; no browser) |
| `landmark-placement.mjs` | Node: where each landmark landed vs its real site, NICE Road dead ends, roads inside the airport/air base |
| `handling-bench.mjs` | Node: physics bench (turning radius and g, 0–100, braking, handbrake, slalom) per type: `node tools/headless/handling-bench.mjs "" hatch sedan suv` |
| `traffic.mjs` | Rush-hour minute at two spots (`SPOTS=0,40`): overlaps, deep overlaps, crashes, average speed, jammed vehicles and why. Traffic's random numbers are seeded, so runs at one spot replay similar jams: compare builds over many spots. Now and then two vehicles overlap deeply 130-140 m away, in old builds too |
| `smoke.mjs` | Plays a bit of everything (vehicles, weapons, police, garages, metro, rides, story, settings, reload, a soak) and fails on exceptions, NaN positions and leaks. `GAME_URL`, `QS`, `TOUCH=1`, `BLOCK=1` (no models load), `ONLY=police,story`: split it, a full run takes over 15 minutes here |
| `sound-check.mjs` | Situations that have sounded wrong before: distance, engines, radio, horns, siren, voices, missing files, and the level of the final mix (`GAME_URL`, `ONLY=horn,siren`; about 5 minutes for all, or split it) |
| `bus-ride.mjs`, `auto-hail.mjs` | Take a BMTC bus; wave down autos at several roadsides and ride |
| `police-nav.mjs` | 8 Hoysalas route to a standing player; compares against the old physics in `oldstep.json` |
| `views.mjs` | Screenshots from fixed lat/lon camera positions (`VIEWS=kbs_aerial,cubbon_aerial,...`) |
| `landmark-shots.mjs`, `vehicle-shots.mjs` | Close-ups of every landmark / every car model and type (front, rear, a low look at the kerb-side wheels; `PARTS=0` for the primitive wheels, `NOCENSUS=1`, `DETAIL=full`) |
| `traffic-stats.mjs` | Fills the streets for a minute: triangles of the game's own vehicles and the pack's, then the street both ways with draws, triangles, render ms (`PARTS=0`, `DETAIL=full`) |
| `frame-cost.mjs` | Draws, triangles and JavaScript ms per frame in four seeded scenes, to compare two builds (`URL`, `DETAIL`, `OUT` for screenshots). Run them back to back: the times move with the machine's load, the counts don't |
| `tree-shots.mjs` | Trees in parks, on an avenue, by a lake, in the countryside, over the city; draws, triangles, render ms (`TREES=0` for the old trees, `DETAIL=full`, `ONLY=cubbon,avenue`) |
| `kit-shots.mjs` | Facades of each style and a street with the building kit; draws, triangles, render ms, pieces drawn (`KIT=0` without it) |
| `people-shots.mjs` | Crowd shots, a close row of pedestrians, the player; draws, triangles, render ms (`PEOPLE=0` for the old people) |
| `load-probe.mjs`, `load-cpu-profile.mjs` | Load time, heap, geometry counts; CPU profile of the load |

Latest results (v0.11.0): 2 game minutes at rush hour, share of nearby traffic stopped for
something other than a red light (baseline 0.10.0 -> 0.11.0): Majestic 48% -> 19%, second spot
50% -> 31% (it still drifts up to 40-55% late in the run). All 10 new story missions pass in a
headless playthrough (scratch script that completes each step by type).
**Memory in the test container:** the cgroup kills headless Chromium at about 5.6-6 GB RSS, and
stepping thousands of frames in ONE `page.evaluate` (no event-loop turns) builds up memory that real
frames free; step in chunks of 30 with `await new Promise((r) => setTimeout(r, 0))` between them, use
`?detail=lite`, and a small viewport. In this container, the Open-Meteo request is reset by the
agent proxy when it carries an Origin header (works in real browsers; the game falls back to its own
monsoon).

Earlier results (v0.10.0, rush hour, one game minute): deep overlaps 77 → 1 (Majestic) and 142 → 0
(second spot); crashes 5 and 0; average speed 8.9 → 6.7 and 7.8 → 5.3 m/s; vehicles stuck over 10 s
38 and 12 (was 1). Bus ride works; 4/4 auto hails work. Handling bench: hatchback 1.55 g at full
lock, 0–100 km/h 5.3 s, 26.7 m from 100 km/h.

## 8. Open issues and next steps

1. **Traffic flow:** junction gridlock is much reduced in 0.11.0, but at the busiest unsignalled
   junctions queues still grow over a couple of minutes (second test spot). A real fix may need
   junction right-of-way rules (who goes first by approach), not only waiting checks.
2. **SUV/MPV windscreen glitch** (older bug): on lofted SUVs and MPVs (Innova, Bolero, Fortuner...)
   the windscreen reads as a dark raised flap from low front-3/4 views. In `carBodies.js` (loft).
3. **Landmarks:** some sit in big, mostly empty blocks (Bull Temple, Town Hall, Kanteerava, whose
   block paving shows); Kanteerava and Ulsoor Gurudwara are ~590 m from their real sites (their own
   blocks are park and lake). NICE Road meets streets at plain junctions (not access-controlled).
   High aerial views of the air base are washed out by fog.
4. **Handling:** not yet tried by hand on keyboard or touch. Buses turn wide at speed by design
   (`HANDLING.bus` traction). Police cornering speed in `police.js` is still its own formula, and
   police route-finding gets stuck at some spots (seen in `police-nav.mjs`).
5. **Memory and load** on phones with the larger map are untested on real devices.
6. **Docs:** `docs/map.png` and other README screenshots predate the 1:3 map.
7. **Undecided:** WebGPU renderer (benchmarked ~2× CPU cost on the WebGL2 fallback; needs the
   owner's decision).
8. When ready: open a PR from `claude/clever-carson-z0m3zn` to `main`.
9. People come from `public/models/people.glb` and trees from `public/models/trees.glb` (history
   item 7); each falls back to the old procedural models if its file fails to load. The building kit
   (`public/models/building-kit.glb`) is skipped if it fails to load. It dresses front faces
   only. No `heritage` buildings come out of `building()` in the current map (only `buildGov` asks
   for them), so the kit's cornices only show if that changes. The vehicle parts
   (`public/models/vehicle-parts.glb`) fall back to the primitive wheels if they fail to load.
10. **Frame cost:** the largest triangle costs left are `stone` (parapets; simplifying them barely
   helps) and the roof tanks. Nothing has been measured on a real GPU or phone. A jump of the
   camera (a respawn) bakes the far trees at once, 15-60 ms; driving fast, an odd frame takes 5-10 ms.

11. **Known and left alone** (design choices): explosions don't hurt police or gangs; touchscreen
   laptops get the touch controls; a respray changes nothing on pack vehicles and autos; stolen cars
   are never tidied away; an auto you hired drives on with a dead engine after a crash; dead riders
   stay on scooters; taking an empty Hoysala isn't a crime. `Wanted` and `world.onGangDown` are unused.

## 9. Prompt to start a new session

> I'm continuing work on my game in `srivas95/Bangalore-GTA-`, branch `claude/clever-carson-z0m3zn`.
> Read `docs/HANDOFF.md` first, then `README.md`. Build with `npm run build`, test headless with the
> scripts in `tools/headless/` (one browser at a time). Next I'd like to: <your request>.
