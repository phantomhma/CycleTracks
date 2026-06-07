// Browser copy of server/config.js — keep the two in sync.
// Flags are never renamed: a flag is literally `<osm_key>=<osm_value>`.
(function (global) {
    'use strict';

    const RELEVANT_KEYS = [
        'highway', 'surface', 'tracktype', 'smoothness',
        'access', 'bicycle', 'motor_vehicle', 'motorcycle', 'vehicle', 'foot',
        'maxspeed', 'cycleway', 'segregated', 'sac_scale', 'mtb:scale',
    ];

    const HARD_SURFACES = new Set([
        'asphalt', 'paved', 'concrete', 'concrete:plates', 'concrete:lanes',
        'paving_stones', 'sett', 'metal', 'wood', 'chipseal',
    ]);

    const DANGER_VALUES = {
        tracktype: new Set(['grade3', 'grade4', 'grade5']),
        smoothness: new Set(['bad', 'very_bad', 'horrible', 'very_horrible', 'impassable']),
        access: new Set(['no', 'private', 'destination', 'customers', 'agricultural', 'forestry', 'permit', 'military', 'permissive']),
        bicycle: new Set(['no', 'dismount', 'private', 'use_sidepath']),
        motor_vehicle: new Set(['no', 'private', 'agricultural', 'forestry', 'destination', 'permit']),
        motorcycle: new Set(['no', 'private', 'destination']),
        vehicle: new Set(['no', 'private']),
        highway: new Set(['motorway', 'motorway_link', 'trunk', 'trunk_link', 'primary', 'primary_link', 'secondary', 'secondary_link']),
    };

    function isDangerous(key, value) {
        if (key === 'surface') return !HARD_SURFACES.has(value);
        if (key === 'maxspeed') {
            const n = parseInt(value, 10);
            return Number.isFinite(n) && n >= 70;
        }
        const set = DANGER_VALUES[key];
        return set ? set.has(value) : false;
    }

    const KEY_COLORS = {
        surface: '#e6550d', tracktype: '#a63603', smoothness: '#d94801',
        access: '#cb181d', bicycle: '#6a51a3', motor_vehicle: '#a50f15',
        motorcycle: '#67000d', vehicle: '#7a0177', highway: '#2171b5',
        maxspeed: '#08519c', foot: '#238b45', cycleway: '#41ab5d',
        segregated: '#74c476', sac_scale: '#525252', 'mtb:scale': '#737373',
    };

    function flagColor(key) {
        return KEY_COLORS[key] || '#888888';
    }

    global.CT_FLAGS = { RELEVANT_KEYS, isDangerous, flagColor };
})(window);
