'use strict';
/**
 * dc_art.js - now playing's album tile.
 *
 * The car sends no album picture an app can read: HmiMediaState gives the player's lines (title, artist, album) and its
 * progress, and only a number (CoverArtId) for a track's cover in its track list, with no way to fetch the picture
 * (the catalog's types, as other owners' apps print them). So the tile is made here, one per album: two colours picked
 * from the album's (else the artist's) name, a record's grooves, and the name's first letter. The same album always
 * gets the same tile, so it reads as that album's cover.
 *
 *   const px = paintArt(size, { album, artist, title }, font)   // size x size RGBA, rounded corners
 *
 * Plain Node 8.
 */
const { Surface, cell, measure } = require('./dc_text');

/** A small stable hash of a string (FNV-1a, 32 bit). */
function hash(str) {
    let h = 0x811c9dc5;
    const s = String(str || '');
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    return h >>> 0;
}

/** HSV (0..1) to [r, g, b, 255]. */
function hsv(h, s, v) {
    const i = Math.floor(h * 6), f = h * 6 - i, p = v * (1 - s), q = v * (1 - f * s), t = v * (1 - (1 - f) * s);
    const c = [[v, t, p], [q, v, p], [p, v, t], [p, q, v], [t, p, v], [v, p, q]][((i % 6) + 6) % 6];
    return [Math.round(c[0] * 255), Math.round(c[1] * 255), Math.round(c[2] * 255), 255];
}

/** The tile's key: what decides its look (the album, else the artist, else the title). */
function artKey(m) {
    m = m || {};
    return String(m.album || m.artist || m.title || '').trim().toLowerCase();
}

/** size x size straight RGBA: the album tile for m ({ album, artist, title }), the letter in `font`. */
function paintArt(size, m, font) {
    const s = new Surface(size, size);
    const key = artKey(m), h = hash(key);
    const hue = (h % 360) / 360, hue2 = (hue + 0.08 + ((h >>> 9) % 25) / 100) % 1;
    const c1 = hsv(hue, 0.75, 0.85), c2 = hsv(hue2, 0.85, 0.30);
    const r = Math.max(4, Math.round(size * 0.08)), half = size / 2;
    const ang = ((h >>> 3) % 628) / 100, dx = Math.cos(ang), dy = Math.sin(ang);
    const gcx = half + dx * size * 0.18, gcy = half + dy * size * 0.18, gr = size * 0.36;   // the record, off centre
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            // rounded corners
            const qx = Math.abs(x + 0.5 - half) - half + r, qy = Math.abs(y + 0.5 - half) - half + r;
            const sd = Math.min(Math.max(qx, qy), 0) + Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) - r;
            const cov = Math.max(0, Math.min(1, 0.5 - sd));
            if (cov <= 0) continue;
            // a diagonal blend from c1 to c2
            const t = Math.max(0, Math.min(1, ((x - half) * dx + (y - half) * dy) / size + 0.5));
            const col = [0, 1, 2].map((k) => Math.round(c1[k] + (c2[k] - c1[k]) * t));
            // the record: dark, its grooves a little lighter, the label in the first colour
            const d = Math.hypot(x + 0.5 - gcx, y + 0.5 - gcy);
            if (d < gr) {
                const groove = d > gr * 0.38 && Math.floor(d / Math.max(2, size / 46)) % 2 === 0 ? 14 : 0;
                const label = d < gr * 0.34;
                const k = label ? c1.slice(0, 3).map((v) => Math.round(v * 0.9)) : [12 + groove, 14 + groove, 20 + groove];
                const edge = Math.max(0, Math.min(1, gr - d));
                for (let i = 0; i < 3; i++) col[i] = Math.round(col[i] + (k[i] - col[i]) * edge);
                if (d < Math.max(1.5, size * 0.025)) for (let i = 0; i < 3; i++) col[i] = 10;
            }
            s.put(x, y, [col[0], col[1], col[2], 255], cov);
        }
    }
    // the name's first letter, large, at the tile's top left (large tiles only)
    const ch = (String(m.album || m.artist || m.title || '').match(/[A-Za-z0-9]/) || [''])[0].toUpperCase();
    if (ch && font && size >= 140) {                 // on a small tile (the card's) the letter only clutters the record
        const c = cell(font), pad = Math.round(size * 0.07);
        if (c.h < size * 0.7) s.text(ch, pad, pad, { font, color: [255, 255, 255, 235] });
        else s.text(ch, Math.round((size - measure(ch, font)) / 2), Math.round((size - c.h) / 2), { font, color: [255, 255, 255, 200] });
    }
    return s.buf;
}

module.exports = { paintArt, artKey, hash };
