# CyclingTracks — GPX surface & access analyzer (prototype)

A PWA that takes a GPX track and tells you what kind of roads/paths it actually
uses, by snapping every track point onto OpenStreetMap and reading the **real OSM
tags** (`surface`, `tracktype`, `access`, `motor_vehicle`, `bicycle`, `highway`,
`smoothness`, `maxspeed`, …). Dangerous parts (loose surface, shared fast roads,
access/legal restrictions for bike or moto) are highlighted, and a pin is dropped
at each transition with a **Google satellite + Street View** link so you can
eyeball the spot — and an **OSM** link so you can fix the tag if it's wrong.

Two data sources, switchable with a toggle in the top bar:
- **Local PBF (default)** — osmium over a local Geofabrik extract. Fast (~9 s),
  offline, no rate limits, but France-only and as fresh as the PBF download.
- **Overpass (live OSM)** — queries the Overpass API (mirror fallback). Always up
  to date and works worldwide, but slower and subject to public-instance load.

## How it works

```
GPX upload
  → parse track points
  → bbox + osmium extract  (from data/france-highways.osm.pbf)
  → osmium export → GeoJSON linestrings (with tags)
  → snap each point to nearest highway (turf + rbush, 25 m threshold)
  → group consecutive points by OSM way → segments
  → derive flags (key=value) + danger classification (server/config.js)
  → segments + flags + danger pins  →  Leaflet PWA
```

- **Backend**: `server/` — Express + osmium (CLI) + `@turf/nearest-point-on-line` + `rbush`.
- **Frontend**: `public/` — vanilla JS + Leaflet, installable PWA (manifest + service worker).
- **Flag/danger rules**: `server/config.js` — edit `RELEVANT_KEYS`, `HARD_SURFACES`,
  `DANGER_VALUES` to tune what counts as dangerous. Flags are never renamed.

## Run it

**Hosted (GitHub Pages) — no install:** https://phantomhma.github.io/CycleTracks/
On Pages there's no backend, so the app runs **fully in the browser**: it parses the
GPX, queries Overpass directly (CORS mirrors: OSM-France, osm.ch), and snaps/flags in
JS. The local-PBF toggle is unavailable there (it needs the Node server).

**Local (full, incl. local-PBF mode):** see Setup below, then open http://localhost:5173.

How the two analysis paths are wired:
- Overpass (default) → runs in the browser (`public/analyze-client.js`); works on Pages.
- Local PBF (toggle off) → posts to the Node server, which uses osmium + the PBF.

## Setup

The 4.7 GB France PBF is symlinked (not copied) into `data/`. A one-time filter
builds a 1 GB highways-only PBF that per-request extracts read from:

```bash
# symlink already created at data/france-latest.osm.pbf
osmium tags-filter data/france-latest.osm.pbf w/highway \
    -o data/france-highways.osm.pbf --overwrite     # ~8 min, run once

cd server && npm install
node index.js          # http://localhost:5173
```

Open http://localhost:5173, drop a GPX, toggle flags in the left pane.

### Generate a test track
```bash
node scripts/make-test-gpx.mjs   # writes scripts/test.gpx from real OSM data
```

## Known limitations / next steps

- **~9 s per analysis**: PBF isn't spatially indexed, so `osmium extract` scans the
  whole 1 GB highways file each request. Fixes: pre-split France into regional/tiled
  extracts, or import into PostGIS / a `.rd5`-style spatial store and query by bbox.
- **Snapping is nearest-line within 25 m**: at junctions or parallel ways it can pick
  the wrong one. Could be improved with a Viterbi/HMM map-matcher.
- **Data gaps are irreducible**: if OSM has no `surface`/`access` tag, the segment
  shows as untagged — that's exactly where the Street View pin earns its keep.
- France-only (the PBF). Swap the PBF + symlink for another Geofabrik extract.
