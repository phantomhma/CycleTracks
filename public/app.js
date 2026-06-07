'use strict';

const map = L.map('map', { zoomControl: true }).setView([46.6, 2.4], 6); // France

const osmLayer = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; OpenStreetMap contributors',
});
// Esri World Imagery — free satellite basemap, no API key
const satLayer = L.tileLayer(
    'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    { maxZoom: 19, maxNativeZoom: 19, attribution: 'Imagery &copy; Esri, Maxar, Earthstar Geographics' }
);
osmLayer.addTo(map);
L.control.layers(
    { 'OpenStreetMap': osmLayer, 'Satellite (Esri)': satLayer },
    null,
    { position: 'topright', collapsed: false }
).addTo(map);

const els = {
    input: document.getElementById('gpxInput'),
    status: document.getElementById('status'),
    stats: document.getElementById('stats'),
    flagList: document.getElementById('flagList'),
    paneControls: document.getElementById('paneControls'),
    pinsToggle: document.getElementById('pinsToggle'),
    allDanger: document.getElementById('allDanger'),
    allOn: document.getElementById('allOn'),
    allOff: document.getElementById('allOff'),
    trackColor: document.getElementById('trackColor'),
    resetColors: document.getElementById('resetColors'),
    overpass: document.getElementById('overpassToggle'),
    drop: document.getElementById('drop-overlay'),
};

// --- colour customisation (persisted) -------------------------------------
const COLORS_KEY = 'ct-colors';
const TRACK_KEY = '__track__';
const TRACK_DEFAULT = '#1f6fff';
const colorOverrides = loadOverrides();
function loadOverrides() {
    try { return JSON.parse(localStorage.getItem(COLORS_KEY)) || {}; } catch { return {}; }
}
function saveOverrides() {
    try { localStorage.setItem(COLORS_KEY, JSON.stringify(colorOverrides)); } catch { /* ignore */ }
}
function colorFor(key, fallback) {
    return colorOverrides[key] || fallback;
}

// state
let data = null; // analyze result
let baseLayer = null; // gray full track
let pinsLayer = null;
const flagLayers = new Map(); // flag -> L.LayerGroup
const flagEnabled = new Map(); // flag -> bool
const flagColors = new Map(); // flag -> current color
let baseCore = []; // base track core polylines (for live recolour)
const flagCursor = new Map(); // flag -> last-visited segment index (for cycling)
let highlightLayer = null; // transient "current segment" highlight
const clickPins = L.layerGroup().addTo(map); // user-dropped location pins

// --- click anywhere on the map -> drop a location pin ---------------------

map.on('click', (e) => {
    const { lat, lng } = e.latlng;
    const marker = L.circleMarker([lat, lng], {
        radius: 7, color: '#1b5e20', fillColor: '#2e7d32', fillOpacity: 0.85, weight: 2,
        bubblingMouseEvents: false,
    }).addTo(clickPins);
    marker.bindPopup(locationPopup(lat, lng, marker)).openPopup();
});

function locationPopup(lat, lon, marker) {
    const sat = `https://www.google.com/maps/place/${lat},${lon}/@${lat},${lon},18z/data=!3m1!1e3`;
    const sv = `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${lat},${lon}`;
    const osm = `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=18/${lat}/${lon}`;
    const div = document.createElement('div');
    div.className = 'gv-popup';
    div.innerHTML =
        `<span class="fl">${lat.toFixed(5)}, ${lon.toFixed(5)}</span><br>` +
        `<a href="${sat}" target="_blank" rel="noopener">🛰 Satellite</a>` +
        `<a href="${sv}" target="_blank" rel="noopener">📷 Street View</a>` +
        `<a href="${osm}" target="_blank" rel="noopener">🗺 OSM</a>` +
        `<button type="button" class="rm">✕ remove</button>`;
    div.querySelector('.rm').addEventListener('click', () => clickPins.removeLayer(marker));
    return div;
}

// --- upload / drag-drop ---------------------------------------------------

els.input.addEventListener('change', (e) => {
    if (e.target.files[0]) sendFile(e.target.files[0]);
});

window.addEventListener('dragover', (e) => { e.preventDefault(); els.drop.classList.remove('hidden'); });
window.addEventListener('dragleave', (e) => { if (e.relatedTarget === null) els.drop.classList.add('hidden'); });
window.addEventListener('drop', (e) => {
    e.preventDefault();
    els.drop.classList.add('hidden');
    const f = e.dataTransfer.files[0];
    if (f) sendFile(f);
});

async function sendFile(file) {
    const useOverpass = els.overpass.checked;
    els.status.textContent = `Analyzing ${file.name} … (${useOverpass ? 'querying Overpass' : 'extracting local PBF'} + snapping)`;
    try {
        let result;
        if (useOverpass && typeof analyzeClient === 'function') {
            // fully in-browser: works on GitHub Pages with no backend
            result = await analyzeClient(await file.text());
        } else {
            // local PBF needs the Node server (osmium); not available on Pages
            const fd = new FormData();
            fd.append('gpx', file, file.name);
            fd.append('source', useOverpass ? 'overpass' : 'local');
            const res = await fetch('/api/analyze', { method: 'POST', body: fd });
            const json = await res.json();
            if (!res.ok) throw new Error(json.error || res.statusText);
            result = json;
        }
        render(result);
    } catch (err) {
        const hint = !useOverpass
            ? ' — local PBF mode needs the local server (npm start). On GitHub Pages, enable Overpass.'
            : '';
        els.status.textContent = 'Error: ' + err.message + hint;
    }
}

// --- rendering ------------------------------------------------------------

function clearMap() {
    if (baseLayer) map.removeLayer(baseLayer);
    if (pinsLayer) map.removeLayer(pinsLayer);
    for (const g of flagLayers.values()) map.removeLayer(g);
    flagLayers.clear();
    flagEnabled.clear();
    flagColors.clear();
    flagCursor.clear();
    baseCore = [];
    if (highlightLayer) { map.removeLayer(highlightLayer); highlightLayer = null; }
    clickPins.clearLayers();
}

function render(result) {
    data = result;
    clearMap();
    const s = result.stats;
    const srcLabel = s.source === 'overpass' ? 'Overpass (live)' : 'local PBF';
    els.status.textContent = `${s.matched}/${s.points} pts snapped · ${s.dangerPins} danger pins · ${srcLabel} · ${s.ms} ms`;

    // stats card
    els.stats.classList.remove('hidden');
    els.stats.innerHTML =
        `<b>${s.dangerPins}</b> danger pins &nbsp;·&nbsp; ${s.segments} segments<br>` +
        `${s.matched}/${s.points} points snapped to OSM ` +
        `(${s.unmatched} unmatched) · ${s.osmWays} OSM ways<br>` +
        `<span class="muted">source: ${srcLabel} · ${s.ms} ms</span>`;

    // base track: thick white casing + bright core for high visibility on any background
    const allCoords = [];
    baseLayer = L.layerGroup();
    baseCore = [];
    const trackColor = colorFor(TRACK_KEY, TRACK_DEFAULT);
    els.trackColor.value = trackColor;
    for (const seg of result.segments) {
        L.polyline(seg.coords, { color: '#ffffff', weight: 9, opacity: 0.95 }).addTo(baseLayer);
        const core = L.polyline(seg.coords, { color: trackColor, weight: 5, opacity: 1 });
        core.addTo(baseLayer);
        baseCore.push(core);
        for (const c of seg.coords) allCoords.push(c);
    }
    baseLayer.addTo(map);

    // build per-flag layer groups (drawn on top of the base track)
    for (const f of result.flags) {
        const color = colorFor(f.flag, f.color);
        flagColors.set(f.flag, color);
        const grp = L.layerGroup();
        for (const seg of result.segments) {
            if (seg.flags.includes(f.flag)) {
                L.polyline(seg.coords, {
                    color,
                    weight: f.dangerous ? 10 : 8,
                    opacity: 0.95,
                }).bindTooltip(tagTooltip(seg), { sticky: true }).addTo(grp);
            }
        }
        flagLayers.set(f.flag, grp);
        flagEnabled.set(f.flag, f.dangerous); // dangerous on by default
        if (f.dangerous) grp.addTo(map);
    }

    // pins
    pinsLayer = L.layerGroup();
    for (const p of result.pins) {
        L.marker([p.lat, p.lon], { bubblingMouseEvents: false })
            .bindPopup(pinPopup(p)).addTo(pinsLayer);
    }
    if (els.pinsToggle.checked) pinsLayer.addTo(map);

    buildFlagList(result.flags);
    els.paneControls.classList.remove('hidden');

    if (allCoords.length) map.fitBounds(L.latLngBounds(allCoords), { padding: [30, 30] });
}

function tagTooltip(seg) {
    if (!seg.flags.length) return 'no relevant tags';
    return seg.flags.join('<br>');
}

function pinPopup(p) {
    const flags = p.flags.map((f) => `<span class="fl">${f}</span>`).join(' ');
    const osm = p.osm ? `<a href="${p.osm}" target="_blank" rel="noopener">🗺 OSM</a>` : '';
    return `<div class="gv-popup">${flags}<br>` +
        `<a href="${p.sat}" target="_blank" rel="noopener">🛰 Satellite</a>` +
        `<a href="${p.streetview}" target="_blank" rel="noopener">📷 Street View</a>${osm}</div>`;
}

function buildFlagList(flags) {
    els.flagList.innerHTML = '';
    const danger = flags.filter((f) => f.dangerous);
    const other = flags.filter((f) => !f.dangerous);
    if (danger.length) {
        addSection('Dangerous (highlighted)');
        danger.forEach(addFlagRow);
    }
    if (other.length) {
        addSection('Other tags');
        other.forEach(addFlagRow);
    }
    if (!flags.length) els.flagList.innerHTML = '<p class="muted small">No relevant OSM tags found on this track.</p>';
}

function addSection(title) {
    const d = document.createElement('div');
    d.className = 'flag-section';
    d.textContent = title;
    els.flagList.appendChild(d);
}

function addFlagRow(f) {
    const row = document.createElement('div');
    row.className = 'flag' + (f.dangerous ? ' danger' : '');
    const color = flagColors.get(f.flag) || f.color;
    row.innerHTML =
        `<input type="checkbox" class="tg" ${flagEnabled.get(f.flag) ? 'checked' : ''}>` +
        `<input type="color" class="pick" value="${color}" title="Customize highlight colour">` +
        `<span class="name">${f.flag}</span>` +
        `<span class="cnt">${f.count}</span>`;
    const cb = row.querySelector('.tg');
    const pick = row.querySelector('.pick');
    cb.addEventListener('change', () => setFlag(f.flag, cb.checked));
    pick.addEventListener('input', () => setFlagColor(f.flag, pick.value));
    const nameEl = row.querySelector('.name');
    nameEl.title = 'Click to jump to the next matching segment';
    nameEl.addEventListener('click', () => navigateFlag(f.flag));
    els.flagList.appendChild(row);
}

// Cycle through the segments carrying this flag: first click -> first segment,
// each subsequent click -> next, wrapping around after the last.
function navigateFlag(flag) {
    if (!data) return;
    if (!flagEnabled.get(flag)) { setFlag(flag, true); syncCheckbox(flag, true); }
    const segs = data.segments.filter((s) => s.flags.includes(flag));
    if (!segs.length) return;
    let i = (flagCursor.get(flag) ?? -1) + 1;
    if (i >= segs.length) i = 0;
    flagCursor.set(flag, i);
    const seg = segs[i];
    flashHighlight(seg.coords);
    map.fitBounds(L.latLngBounds(seg.coords), { maxZoom: 17, padding: [40, 40] });
    els.status.textContent = `${flag} — segment ${i + 1}/${segs.length}`;
}

function flashHighlight(coords) {
    if (highlightLayer) map.removeLayer(highlightLayer);
    highlightLayer = L.polyline(coords, {
        className: 'hl-flash', color: '#ffec3d', weight: 12, opacity: 0.9, lineCap: 'round',
    }).addTo(map);
    const layer = highlightLayer;
    setTimeout(() => {
        map.removeLayer(layer);
        if (layer === highlightLayer) highlightLayer = null;
    }, 1800);
}

function syncCheckbox(flag, on) {
    document.querySelectorAll('#flagList .flag').forEach((row) => {
        if (row.querySelector('.name').textContent === flag) row.querySelector('.tg').checked = on;
    });
}

function setFlag(flag, on) {
    flagEnabled.set(flag, on);
    const grp = flagLayers.get(flag);
    if (!grp) return;
    if (on) grp.addTo(map); else map.removeLayer(grp);
}

function setFlagColor(flag, color) {
    flagColors.set(flag, color);
    colorOverrides[flag] = color;
    saveOverrides();
    const grp = flagLayers.get(flag);
    if (grp) grp.eachLayer((l) => l.setStyle && l.setStyle({ color }));
}

function setTrackColor(color) {
    colorOverrides[TRACK_KEY] = color;
    saveOverrides();
    for (const l of baseCore) l.setStyle({ color });
}

function resetColors() {
    for (const k of Object.keys(colorOverrides)) delete colorOverrides[k];
    saveOverrides();
    if (data) render(data); // re-render with defaults
}

// --- pane controls --------------------------------------------------------

els.pinsToggle.addEventListener('change', () => {
    if (!pinsLayer) return;
    if (els.pinsToggle.checked) pinsLayer.addTo(map); else map.removeLayer(pinsLayer);
});

function setAll(predicate) {
    if (!data) return;
    for (const f of data.flags) {
        const on = predicate(f);
        setFlag(f.flag, on);
    }
    // sync checkboxes
    document.querySelectorAll('#flagList .flag').forEach((row) => {
        const name = row.querySelector('.name').textContent;
        row.querySelector('input').checked = flagEnabled.get(name);
    });
}

els.allDanger.addEventListener('click', () => setAll((f) => f.dangerous));
els.allOn.addEventListener('click', () => setAll(() => true));
els.allOff.addEventListener('click', () => setAll(() => false));
els.trackColor.addEventListener('input', () => setTrackColor(els.trackColor.value));
els.resetColors.addEventListener('click', resetColors);

// --- PWA service worker ---------------------------------------------------
if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
}
