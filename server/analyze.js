import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { XMLParser } from 'fast-xml-parser';
import RBush from 'rbush';
import nearestPointOnLine from '@turf/nearest-point-on-line';
import { lineString, point } from '@turf/helpers';
import { RELEVANT_KEYS, isDangerous, flagColor } from './config.js';

const execFileP = promisify(execFile);

const HIGHWAYS_PBF = new URL('../data/france-highways.osm.pbf', import.meta.url).pathname;

// bbox padding around the track, in degrees (~550 m)
const BBOX_PAD = 0.005;
// candidate search box around each point, in degrees (~35 m)
const SEARCH_PAD = 0.0003;
// max snapping distance in metres; beyond this a point is "unmatched"
const MAX_SNAP_M = 25;

// "w44696146" -> https://www.openstreetmap.org/way/44696146
function osmUrl(id) {
    if (!id || typeof id !== 'string') return null;
    const t = { n: 'node', w: 'way', r: 'relation' }[id[0]];
    return t ? `https://www.openstreetmap.org/${t}/${id.slice(1)}` : null;
}

// --- GPX parsing ----------------------------------------------------------

export function parseGpx(xml) {
    const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_' });
    const doc = parser.parse(xml);
    const gpx = doc.gpx;
    if (!gpx) throw new Error('Not a GPX file (no <gpx> root).');

    const pts = [];
    const pushPt = (p) => {
        const lat = parseFloat(p['@_lat']);
        const lon = parseFloat(p['@_lon']);
        if (Number.isFinite(lat) && Number.isFinite(lon)) pts.push([lon, lat]);
    };
    const asArray = (x) => (x == null ? [] : Array.isArray(x) ? x : [x]);

    // tracks (trk/trkseg/trkpt)
    for (const trk of asArray(gpx.trk)) {
        for (const seg of asArray(trk.trkseg)) {
            for (const p of asArray(seg.trkpt)) pushPt(p);
        }
    }
    // routes (rte/rtept) as fallback
    if (pts.length === 0) {
        for (const rte of asArray(gpx.rte)) {
            for (const p of asArray(rte.rtept)) pushPt(p);
        }
    }
    if (pts.length < 2) throw new Error('GPX has fewer than 2 track points.');
    return pts; // [[lon,lat], ...]
}

// --- OSM extraction --------------------------------------------------------
// Both sources return the same shape: { features: [ { id:'w123',
// geometry:{type:'LineString',coordinates:[[lon,lat],...]}, properties:{tags} } ] }

// Tried in order; first success wins, failing over on timeout/5xx/429.
// Override with OVERPASS_URL for a single endpoint. Ordered fastest-first for
// France (probed June 2026); kumi kept last as an occasional extra fallback.
const OVERPASS_URLS = process.env.OVERPASS_URL
    ? [process.env.OVERPASS_URL]
    : [
        'https://overpass.openstreetmap.fr/api/interpreter', // OSM France
        'https://overpass.osm.ch/api/interpreter', // Switzerland (fast, nearby)
        'https://overpass-api.de/api/interpreter', // main instance
        'https://overpass.kumi.systems/api/interpreter', // occasional fallback
    ];

function bboxOf(pts) {
    let minLon = Infinity, minLat = Infinity, maxLon = -Infinity, maxLat = -Infinity;
    for (const [lon, lat] of pts) {
        if (lon < minLon) minLon = lon;
        if (lat < minLat) minLat = lat;
        if (lon > maxLon) maxLon = lon;
        if (lat > maxLat) maxLat = lat;
    }
    return [minLon - BBOX_PAD, minLat - BBOX_PAD, maxLon + BBOX_PAD, maxLat + BBOX_PAD];
}

async function overpassTry(url, query) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 40000);
    let res;
    try {
        res = await fetch(url, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/x-www-form-urlencoded',
                'Accept': 'application/json',
                'User-Agent': 'CyclingTracks/0.1 (GPX surface/access analyzer)',
            },
            body: 'data=' + encodeURIComponent(query),
            signal: ctrl.signal,
        });
    } finally {
        clearTimeout(timer);
    }
    if (!res.ok) {
        const txt = await res.text().catch(() => '');
        const err = new Error(`HTTP ${res.status}${txt ? ' — ' + txt.slice(0, 120) : ''}`);
        // 4xx other than 429 (rate limit) are fatal: query/endpoint problem, don't retry
        err.fatal = res.status >= 400 && res.status < 500 && res.status !== 429;
        throw err;
    }
    return res.json();
}

// Live OSM via the Overpass API (always up to date, works outside France).
// Tries mirrors in order, since public instances are often busy (504/429).
async function extractOverpass([minLon, minLat, maxLon, maxLat]) {
    const q = `[out:json][timeout:60];way["highway"](${minLat},${minLon},${maxLat},${maxLon});out tags geom;`;
    let json = null;
    let lastErr = null;
    for (const url of OVERPASS_URLS) {
        try {
            json = await overpassTry(url, q);
            break;
        } catch (e) {
            lastErr = e;
            if (e.fatal) break;
            // otherwise try the next mirror
        }
    }
    if (!json) {
        const why = lastErr ? (lastErr.name === 'AbortError' ? 'timeout' : lastErr.message) : 'unknown';
        throw new Error(`Overpass unavailable (tried ${OVERPASS_URLS.length} mirror(s)): ${why}`);
    }
    const features = (json.elements || [])
        .filter((e) => e.type === 'way' && Array.isArray(e.geometry) && e.geometry.length >= 2)
        .map((e) => ({
            type: 'Feature',
            id: 'w' + e.id,
            geometry: { type: 'LineString', coordinates: e.geometry.map((g) => [g.lon, g.lat]) },
            properties: e.tags || {},
        }));
    return { type: 'FeatureCollection', features };
}

// Local Geofabrik PBF via osmium (fast for large areas, France only, offline).
async function extractLocal([minLon, minLat, maxLon, maxLat]) {
    const tmpPbf = join(tmpdir(), `ct-${randomUUID()}.osm.pbf`);
    const tmpGeo = join(tmpdir(), `ct-${randomUUID()}.geojson`);
    try {
        await execFileP('osmium', [
            'extract',
            '--bbox', `${minLon},${minLat},${maxLon},${maxLat}`,
            '--strategy', 'complete_ways',
            '--overwrite',
            '-o', tmpPbf,
            HIGHWAYS_PBF,
        ], { maxBuffer: 1024 * 1024 * 64 });

        await execFileP('osmium', [
            'export', tmpPbf,
            '--geometry-types', 'linestring',
            '--add-unique-id', 'type_id',
            '--overwrite',
            '-f', 'geojson',
            '-o', tmpGeo,
        ], { maxBuffer: 1024 * 1024 * 512 });

        const raw = await readFile(tmpGeo, 'utf8');
        return JSON.parse(raw);
    } finally {
        unlink(tmpPbf).catch(() => {});
        unlink(tmpGeo).catch(() => {});
    }
}

// --- spatial index + snapping ---------------------------------------------

function buildIndex(features) {
    const tree = new RBush();
    const items = [];
    features.forEach((f, idx) => {
        const g = f.geometry;
        if (!g || g.type !== 'LineString' || !g.coordinates || g.coordinates.length < 2) return;
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const [x, y] of g.coordinates) {
            if (x < minX) minX = x;
            if (y < minY) minY = y;
            if (x > maxX) maxX = x;
            if (y > maxY) maxY = y;
        }
        items.push({ minX, minY, maxX, maxY, idx });
    });
    tree.load(items);
    return tree;
}

// Extract the relevant key=value flags from a feature's properties (osmium puts
// tags directly as properties; @id / @type are metadata).
function flagsOf(props) {
    const tags = {};
    const flags = [];
    for (const key of RELEVANT_KEYS) {
        const value = props[key];
        if (value == null || value === '') continue;
        const v = String(value);
        tags[key] = v;
        flags.push({ flag: `${key}=${v}`, key, value: v, dangerous: isDangerous(key, v, props) });
    }
    return { tags, flags };
}

// Snap one [lon,lat] point to the nearest highway feature within MAX_SNAP_M.
function snap(tree, features, lon, lat) {
    const cands = tree.search({
        minX: lon - SEARCH_PAD, minY: lat - SEARCH_PAD,
        maxX: lon + SEARCH_PAD, maxY: lat + SEARCH_PAD,
    });
    if (cands.length === 0) return null;
    const pt = point([lon, lat]);
    let best = null;
    let bestDist = Infinity;
    for (const c of cands) {
        const coords = features[c.idx].geometry.coordinates;
        const snapped = nearestPointOnLine(lineString(coords), pt, { units: 'kilometers' });
        const d = snapped.properties.dist * 1000; // m
        if (d < bestDist) {
            bestDist = d;
            best = c.idx;
        }
    }
    if (best == null || bestDist > MAX_SNAP_M) return null;
    return { idx: best, dist: bestDist };
}

// --- main entry -----------------------------------------------------------

export async function analyzeGpx(xml, source = 'overpass') {
    const pts = parseGpx(xml); // [lon,lat]
    const bbox = bboxOf(pts);
    const fc = source === 'overpass' ? await extractOverpass(bbox) : await extractLocal(bbox);
    const features = fc.features || [];
    const tree = buildIndex(features);

    // snap every point -> feature idx (or null)
    const matched = pts.map(([lon, lat]) => snap(tree, features, lon, lat));

    // group consecutive points sharing the same feature idx into segments
    const segments = [];
    let cur = null;
    for (let i = 0; i < pts.length; i++) {
        const idx = matched[i] ? matched[i].idx : null;
        if (!cur || cur.idx !== idx) {
            if (cur) {
                // close previous: append this boundary point so polylines connect
                cur.coords.push([pts[i][1], pts[i][0]]);
                segments.push(cur);
            }
            const props = idx == null ? null : features[idx].properties;
            const { tags, flags } = idx == null ? { tags: {}, flags: [] } : flagsOf(props);
            cur = {
                idx,
                wayId: idx == null ? null : (features[idx].id || `idx${idx}`),
                tags,
                flags,
                dangerous: flags.some((f) => f.dangerous),
                coords: [[pts[i][1], pts[i][0]]], // [lat,lon] for Leaflet
            };
        } else {
            cur.coords.push([pts[i][1], pts[i][0]]);
        }
    }
    if (cur) segments.push(cur);

    // build flag index (distinct flags across the track) + pins on danger transitions
    const flagIndex = {};
    const pins = [];
    let prevDangerKey = '';
    for (const seg of segments) {
        for (const f of seg.flags) {
            const e = (flagIndex[f.flag] ||= {
                flag: f.flag, key: f.key, value: f.value,
                dangerous: f.dangerous, color: flagColor(f.key), count: 0,
            });
            e.count += 1;
        }
        const dangerFlags = seg.flags.filter((f) => f.dangerous);
        const dangerKey = dangerFlags.map((f) => f.flag).sort().join('|');
        if (dangerKey && dangerKey !== prevDangerKey) {
            const [lat, lon] = seg.coords[0];
            pins.push({
                lat, lon,
                wayId: seg.wayId,
                flags: dangerFlags.map((f) => f.flag),
                // /place/ drops a labelled pin at the coord; data=!3m1!1e3 = satellite
                sat: `https://www.google.com/maps/place/${lat},${lon}/@${lat},${lon},18z/data=!3m1!1e3`,
                streetview: `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${lat},${lon}`,
                osm: osmUrl(seg.wayId),
            });
        }
        prevDangerKey = dangerKey;
    }

    const totalPts = pts.length;
    const matchedPts = matched.filter(Boolean).length;

    return {
        stats: {
            points: totalPts,
            matched: matchedPts,
            unmatched: totalPts - matchedPts,
            segments: segments.length,
            osmWays: features.length,
            dangerPins: pins.length,
            source: source === 'overpass' ? 'overpass' : 'local',
        },
        flags: Object.values(flagIndex).sort((a, b) =>
            a.dangerous === b.dangerous ? a.flag.localeCompare(b.flag) : a.dangerous ? -1 : 1
        ),
        segments: segments.map((s) => ({
            wayId: s.wayId,
            tags: s.tags,
            flags: s.flags.map((f) => f.flag),
            dangerous: s.dangerous,
            coords: s.coords,
        })),
        pins,
    };
}
