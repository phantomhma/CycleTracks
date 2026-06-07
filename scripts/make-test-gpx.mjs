// Builds a test GPX by sampling real OSM way geometries (varied surface/access)
// from a small area, so the analyzer has guaranteed snap targets.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PBF = join(import.meta.dirname, '..', 'data', 'france-highways.osm.pbf');
const BBOX = '2.64,48.38,2.70,48.42'; // Fontainebleau forest
const pbf = join(tmpdir(), 'test-area.osm.pbf');
const geo = join(tmpdir(), 'test-area.geojson');

execFileSync('osmium', ['extract', '--bbox', BBOX, '--overwrite', '-o', pbf, PBF]);
execFileSync('osmium', ['export', pbf, '--geometry-types', 'linestring', '--overwrite', '-f', 'geojson', '-o', geo]);

const fc = JSON.parse(readFileSync(geo, 'utf8'));
const want = ['surface', 'access', 'tracktype', 'motor_vehicle', 'bicycle', 'highway'];
// pick ways that carry interesting tags, take a few coords from each
const picks = fc.features
    .filter((f) => f.geometry?.type === 'LineString' && f.geometry.coordinates.length >= 4)
    .filter((f) => want.some((k) => f.properties[k]))
    .slice(0, 12);

const pts = [];
for (const f of picks) {
    for (const c of f.geometry.coordinates.slice(0, 6)) pts.push(c);
}
console.log(`area ways=${fc.features.length}, picked=${picks.length}, points=${pts.length}`);
console.log('sample tags:', picks.slice(0, 6).map((f) => {
    const o = {};
    for (const k of want) if (f.properties[k]) o[k] = f.properties[k];
    return o;
}));

const trkpts = pts.map(([lon, lat]) => `<trkpt lat="${lat}" lon="${lon}"></trkpt>`).join('\n');
const gpx = `<?xml version="1.0"?>
<gpx version="1.1" creator="make-test-gpx">
<trk><name>Fontainebleau test</name><trkseg>
${trkpts}
</trkseg></trk></gpx>`;
const out = join(import.meta.dirname, 'test.gpx');
writeFileSync(out, gpx);
console.log('wrote', out);
