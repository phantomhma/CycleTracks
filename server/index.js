import express from 'express';
import multer from 'multer';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { analyzeGpx } from './analyze.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = join(__dirname, '..', 'public');
const PORT = process.env.PORT || 5173;

const upload = multer({ limits: { fileSize: 25 * 1024 * 1024 } }); // 25 MB
const app = express();

app.use(express.static(PUBLIC_DIR));

app.post('/api/analyze', upload.single('gpx'), async (req, res) => {
    if (!req.file) return res.status(400).json({ error: 'No GPX file uploaded (field "gpx").' });
    const t0 = Date.now();
    try {
        // Overpass is the default; only use the local PBF when explicitly requested.
        const source = req.body && req.body.source === 'local' ? 'local' : 'overpass';
        const result = await analyzeGpx(req.file.buffer.toString('utf8'), source);
        result.stats.ms = Date.now() - t0;
        res.json(result);
    } catch (err) {
        console.error('[analyze] error:', err);
        res.status(422).json({ error: err.message || String(err) });
    }
});

app.get('/api/health', (_req, res) => res.json({ ok: true }));

app.listen(PORT, () => {
    console.log(`CyclingTracks analyzer on http://localhost:${PORT}`);
});
