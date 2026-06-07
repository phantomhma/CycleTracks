// Fully in-browser GPX analysis (Overpass + snapping). Mirrors server/analyze.js
// so GitHub Pages can run with no backend. Returns the same result shape.
(function (global) {
    'use strict';
    const { RELEVANT_KEYS, isDangerous, flagColor } = global.CT_FLAGS;

    // Only CORS-enabled mirrors work from a browser (probed June 2026).
    const OVERPASS_URLS = [
        'https://overpass.openstreetmap.fr/api/interpreter', // OSM France
        'https://overpass.osm.ch/api/interpreter', // Switzerland
    ];
    const BBOX_PAD = 0.005; // ~550 m
    const MAX_SNAP_M = 25;

    function parseGpx(text) {
        const doc = new DOMParser().parseFromString(text, 'application/xml');
        if (doc.querySelector('parsererror')) throw new Error('Invalid GPX / XML.');
        let nodes = Array.from(doc.getElementsByTagName('trkpt'));
        if (!nodes.length) nodes = Array.from(doc.getElementsByTagName('rtept'));
        const pts = [];
        for (const n of nodes) {
            const lat = parseFloat(n.getAttribute('lat'));
            const lon = parseFloat(n.getAttribute('lon'));
            if (Number.isFinite(lat) && Number.isFinite(lon)) pts.push([lon, lat]);
        }
        if (pts.length < 2) throw new Error('GPX has fewer than 2 track points.');
        return pts;
    }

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

    async function fetchOverpass([minLon, minLat, maxLon, maxLat]) {
        const q = `[out:json][timeout:60];way["highway"](${minLat},${minLon},${maxLat},${maxLon});out tags geom;`;
        let lastErr = null;
        for (const url of OVERPASS_URLS) {
            const ctrl = new AbortController();
            const timer = setTimeout(() => ctrl.abort(), 40000);
            try {
                const res = await fetch(url, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                    body: 'data=' + encodeURIComponent(q),
                    signal: ctrl.signal,
                });
                if (!res.ok) {
                    const e = new Error('HTTP ' + res.status);
                    e.fatal = res.status >= 400 && res.status < 500 && res.status !== 429;
                    throw e;
                }
                const json = await res.json();
                return (json.elements || [])
                    .filter((el) => el.type === 'way' && Array.isArray(el.geometry) && el.geometry.length >= 2)
                    .map((el) => ({ id: 'w' + el.id, tags: el.tags || {}, coords: el.geometry.map((g) => [g.lon, g.lat]) }));
            } catch (e) {
                lastErr = e;
                if (e.fatal) break;
            } finally {
                clearTimeout(timer);
            }
        }
        const why = lastErr ? (lastErr.name === 'AbortError' ? 'timeout' : lastErr.message) : 'unknown';
        throw new Error(`Overpass unavailable (tried ${OVERPASS_URLS.length} mirrors): ${why}`);
    }

    // planar point->segment distance in metres (equirectangular around bbox centre)
    function segDist(px, py, ax, ay, bx, by) {
        const dx = bx - ax, dy = by - ay;
        const len2 = dx * dx + dy * dy;
        let t = len2 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const cx = ax + t * dx, cy = ay + t * dy;
        return Math.hypot(px - cx, py - cy);
    }

    function flagsOf(tags) {
        const out = {};
        const flags = [];
        for (const key of RELEVANT_KEYS) {
            const value = tags[key];
            if (value == null || value === '') continue;
            const v = String(value);
            out[key] = v;
            flags.push({ flag: `${key}=${v}`, key, value: v, dangerous: isDangerous(key, v) });
        }
        return { tags: out, flags };
    }

    function osmUrl(id) {
        const t = { n: 'node', w: 'way', r: 'relation' }[id[0]];
        return t ? `https://www.openstreetmap.org/${t}/${id.slice(1)}` : null;
    }

    async function analyzeClient(gpxText) {
        const t0 = Date.now();
        const pts = parseGpx(gpxText);
        const bbox = bboxOf(pts);
        const ways = await fetchOverpass(bbox);

        // project to metres
        const latRef = ((bbox[1] + bbox[3]) / 2) * Math.PI / 180;
        const kx = 111320 * Math.cos(latRef), ky = 110540;
        const proj = ([lon, lat]) => [lon * kx, lat * ky];

        // index ways by projected bbox
        const tree = new RBush();
        const items = [];
        const feats = ways.map((w, idx) => {
            const pc = w.coords.map(proj);
            let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
            for (const [x, y] of pc) {
                if (x < minX) minX = x;
                if (y < minY) minY = y;
                if (x > maxX) maxX = x;
                if (y > maxY) maxY = y;
            }
            items.push({ minX: minX - MAX_SNAP_M, minY: minY - MAX_SNAP_M, maxX: maxX + MAX_SNAP_M, maxY: maxY + MAX_SNAP_M, idx });
            return { id: w.id, tags: w.tags, pc };
        });
        tree.load(items);

        // snap each point -> feature idx (or null)
        const matched = pts.map(([lon, lat]) => {
            const [px, py] = proj([lon, lat]);
            const cands = tree.search({ minX: px - MAX_SNAP_M, minY: py - MAX_SNAP_M, maxX: px + MAX_SNAP_M, maxY: py + MAX_SNAP_M });
            let best = null, bestD = Infinity;
            for (const c of cands) {
                const pc = feats[c.idx].pc;
                for (let i = 0; i + 1 < pc.length; i++) {
                    const d = segDist(px, py, pc[i][0], pc[i][1], pc[i + 1][0], pc[i + 1][1]);
                    if (d < bestD) { bestD = d; best = c.idx; }
                }
            }
            return best != null && bestD <= MAX_SNAP_M ? { idx: best } : null;
        });

        // group consecutive points by feature idx into segments
        const segments = [];
        let cur = null;
        for (let i = 0; i < pts.length; i++) {
            const idx = matched[i] ? matched[i].idx : null;
            if (!cur || cur.idx !== idx) {
                if (cur) { cur.coords.push([pts[i][1], pts[i][0]]); segments.push(cur); }
                const f = idx == null ? { tags: {}, flags: [] } : flagsOf(feats[idx].tags);
                cur = {
                    idx,
                    wayId: idx == null ? null : feats[idx].id,
                    tags: f.tags,
                    flags: f.flags,
                    dangerous: f.flags.some((x) => x.dangerous),
                    coords: [[pts[i][1], pts[i][0]]],
                };
            } else {
                cur.coords.push([pts[i][1], pts[i][0]]);
            }
        }
        if (cur) segments.push(cur);

        // flag index + danger-transition pins
        const flagIndex = {};
        const pins = [];
        let prevDangerKey = '';
        for (const seg of segments) {
            for (const f of seg.flags) {
                const e = (flagIndex[f.flag] ||= { flag: f.flag, key: f.key, value: f.value, dangerous: f.dangerous, color: flagColor(f.key), count: 0 });
                e.count += 1;
            }
            const dangerFlags = seg.flags.filter((f) => f.dangerous);
            const dangerKey = dangerFlags.map((f) => f.flag).sort().join('|');
            if (dangerKey && dangerKey !== prevDangerKey) {
                const [lat, lon] = seg.coords[0];
                pins.push({
                    lat, lon, wayId: seg.wayId,
                    flags: dangerFlags.map((f) => f.flag),
                    sat: `https://www.google.com/maps/place/${lat},${lon}/@${lat},${lon},18z/data=!3m1!1e3`,
                    streetview: `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${lat},${lon}`,
                    osm: seg.wayId ? osmUrl(seg.wayId) : null,
                });
            }
            prevDangerKey = dangerKey;
        }

        const matchedPts = matched.filter(Boolean).length;
        return {
            stats: {
                points: pts.length, matched: matchedPts, unmatched: pts.length - matchedPts,
                segments: segments.length, osmWays: feats.length, dangerPins: pins.length,
                source: 'overpass', ms: Date.now() - t0,
            },
            flags: Object.values(flagIndex).sort((a, b) =>
                a.dangerous === b.dangerous ? a.flag.localeCompare(b.flag) : a.dangerous ? -1 : 1
            ),
            segments: segments.map((s) => ({ wayId: s.wayId, tags: s.tags, flags: s.flags.map((f) => f.flag), dangerous: s.dangerous, coords: s.coords })),
            pins,
        };
    }

    global.analyzeClient = analyzeClient;
})(window);
