// ---------------------------------------------------------------------------
// Flag taxonomy.
//
// Flags are NOT renamed: a flag is literally `<osm_key>=<osm_value>` as found
// on the OSM way the track was snapped to. This file only decides:
//   1. which OSM keys we look at (RELEVANT_KEYS)
//   2. which key=value combinations count as "dangerous" (default-highlighted
//      + get a Google-view pin)  -> isDangerous()
//   3. a stable colour per flag for the map overlay
// ---------------------------------------------------------------------------

// OSM keys we extract from each snapped way. Values are kept verbatim.
export const RELEVANT_KEYS = [
    'highway',
    'surface',
    'tracktype',
    'smoothness',
    'access',
    'bicycle',
    'motor_vehicle',
    'motorcycle',
    'vehicle',
    'foot',
    'maxspeed',
    'cycleway',
    'segregated',
    'sac_scale',
    'mtb:scale',
];

// Surfaces considered a hard/sealed surface (everything else with a surface tag
// is treated as soft/loose -> dangerous).
const HARD_SURFACES = new Set([
    'asphalt',
    'paved',
    'concrete',
    'concrete:plates',
    'concrete:lanes',
    'paving_stones',
    'sett',
    'metal',
    'wood',
    'chipseal',
]);

const DANGER_VALUES = {
    tracktype: new Set(['grade3', 'grade4', 'grade5']),
    smoothness: new Set(['bad', 'very_bad', 'horrible', 'very_horrible', 'impassable']),
    access: new Set(['no', 'private', 'destination', 'customers', 'agricultural', 'forestry', 'permit', 'military', 'permissive']),
    bicycle: new Set(['no', 'dismount', 'private', 'use_sidepath']),
    motor_vehicle: new Set(['no', 'private', 'agricultural', 'forestry', 'destination', 'permit']),
    motorcycle: new Set(['no', 'private', 'destination']),
    vehicle: new Set(['no', 'private']),
    // Shared roads with car traffic (the "is this a shared road with cars?" case)
    highway: new Set(['motorway', 'motorway_link', 'trunk', 'trunk_link', 'primary', 'primary_link', 'secondary', 'secondary_link']),
};

// Decide whether a given key=value flag is "dangerous" for cycling+moto.
export function isDangerous(key, value, tags) {
    if (key === 'surface') {
        return !HARD_SURFACES.has(value);
    }
    if (key === 'maxspeed') {
        const n = parseInt(value, 10);
        return Number.isFinite(n) && n >= 70;
    }
    const set = DANGER_VALUES[key];
    return set ? set.has(value) : false;
}

// Deterministic colour per OSM key (overlay colour for its flags).
const KEY_COLORS = {
    surface: '#e6550d', // orange
    tracktype: '#a63603', // dark orange
    smoothness: '#d94801', // burnt orange
    access: '#cb181d', // red
    bicycle: '#6a51a3', // purple
    motor_vehicle: '#a50f15', // dark red
    motorcycle: '#67000d', // darkest red
    vehicle: '#7a0177', // magenta
    highway: '#2171b5', // blue
    maxspeed: '#08519c', // dark blue
    foot: '#238b45', // green
    cycleway: '#41ab5d', // light green
    segregated: '#74c476', // pale green
    sac_scale: '#525252', // grey
    'mtb:scale': '#737373', // grey
};

export function flagColor(key) {
    return KEY_COLORS[key] || '#888888';
}
