'use strict';
/**
 * DC's text and icons, drawn on the head unit's CPU into RGBA buffers that become cluster-render image layers.
 *
 * Fonts are the atlases tools/bake_fonts.py wrote into assets/fonts/ (the car never rasterizes a font): JSON with each glyph's
 * box in the atlas, its pen offset and advance, and the atlas as one coverage byte per pixel (base64). The kit's build packs
 * assets/ into assets.pack next to this file; kit/pack.js reads it there, or the plain folder when run from apps/.
 *
 * A Surface is one layer's pixels: straight (not premultiplied) RGBA, as image layers take them. Everything is painted
 * "over" what is there, so overlapping text and icons blend; clear() a slot before painting it again.
 *
 *   const s = new Surface(400, 120);
 *   s.clear(0, 0, 400, 120);
 *   s.text('63', 0, 0, { font: 'dc_speed', color: WHITE, align: 'center', w: 400 });
 *   s.poly([[0, 0], [10, 0], [5, 8]], WHITE);
 *   s.region(0, 0, 400, 120) -> Buffer of those rows, for ClusterRender.pixels(ref, [rect], px)
 */
const path = require('path');

let pack = null;
function data() {
    if (!pack) pack = require('./kit/pack').open(path.join(__dirname, 'assets'));
    return pack;
}

const fonts = new Map();
function font(name) {
    let f = fonts.get(name);
    if (f) return f;
    const m = data().json('fonts/' + name + '.json');
    if (!m || !m.glyphs || !m.alpha) throw new Error('font "' + name + '" is missing from assets/fonts (run tools/bake_fonts.py dc)');
    const alpha = Buffer.from(m.alpha, 'base64');
    if (alpha.length !== m.width * m.height) throw new Error('font "' + name + '": its atlas is the wrong size');
    f = { width: m.width, alpha, size: m.size, cell: m.cellHeight, base: m.baseline, glyphs: m.glyphs, missing: new Set() };
    fonts.set(name, f);
    return f;
}

function glyph(f, ch) {
    const g = f.glyphs[ch];
    if (g) return g;
    f.missing.add(ch);
    return f.glyphs[' '] || { x: 0, y: 0, w: 0, h: 0, ox: 0, advance: 0 };
}

/** The text's width in px in `fontName`, with `spacing` px between characters. */
function measure(str, fontName, spacing) {
    const f = font(fontName), s = String(str);
    let w = 0;
    for (let i = 0; i < s.length; i++) w += glyph(f, s[i]).advance + (i < s.length - 1 ? (spacing || 0) : 0);
    return w;
}

/** A font's cell height (its tallest glyph, top to bottom) and baseline from the cell's top. */
function cell(fontName) { const f = font(fontName); return { h: f.cell, base: f.base }; }

/** The longest start of `str` that fits `maxW` px, with "..." when cut. */
function fit(str, fontName, maxW) {
    const s = String(str);
    if (measure(s, fontName) <= maxW) return s;
    let lo = 0, hi = s.length;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (measure(s.slice(0, mid).trimRight() + '...', fontName) <= maxW) lo = mid; else hi = mid - 1; }
    return s.slice(0, lo).trimRight() + '...';
}

class Surface {
    constructor(w, h) {
        this.w = w; this.h = h;
        this.buf = Buffer.alloc(w * h * 4);
    }

    clear(x, y, w, h) {
        const x0 = Math.max(0, x | 0), y0 = Math.max(0, y | 0), x1 = Math.min(this.w, (x + w) | 0), y1 = Math.min(this.h, (y + h) | 0);
        for (let yy = y0; yy < y1; yy++) this.buf.fill(0, (yy * this.w + x0) * 4, (yy * this.w + x1) * 4);
    }

    /** Paint colour c ([r, g, b, a] 0..255) at coverage cov (0..1) over pixel (x, y). */
    put(x, y, c, cov) {
        if (x < 0 || y < 0 || x >= this.w || y >= this.h || cov <= 0) return;
        const o = (y * this.w + x) * 4, b = this.buf;
        const v = Math.min(1, cov) * (c[3] === undefined ? 1 : c[3] / 255), a = b[o + 3] / 255, n = v + a * (1 - v);
        if (n <= 0) return;
        for (let i = 0; i < 3; i++) b[o + i] = Math.round((c[i] * v + b[o + i] * a * (1 - v)) / n);
        b[o + 3] = Math.round(n * 255);
    }

    /**
     * Text with its cell's top at y. opts: font, color, align ('left', 'center', 'right' in the box x..x+w; left when no w),
     * spacing (px between characters). Returns the drawn width.
     */
    text(str, x, y, opts) {
        const f = font(opts.font), s = String(str), sp = opts.spacing || 0;
        const width = measure(s, opts.font, sp);
        let pen = x;
        if (opts.w && opts.align === 'right') pen = x + opts.w - width;
        else if (opts.w && opts.align === 'center') pen = x + Math.round((opts.w - width) / 2);
        for (let i = 0; i < s.length; i++) {
            const g = glyph(f, s[i]);
            const gx = Math.round(pen + g.ox);
            for (let yy = 0; yy < g.h; yy++) {
                const row = (g.y + yy) * f.width + g.x;
                for (let xx = 0; xx < g.w; xx++) {
                    const cov = f.alpha[row + xx];
                    if (cov) this.put(gx + xx, y + yy, opts.color, cov / 255);
                }
            }
            pen += g.advance + sp;
        }
        return width;
    }

    /** A filled rectangle (float edges anti-aliased). */
    rect(x, y, w, h, c) {
        for (let yy = Math.floor(y); yy < Math.ceil(y + h); yy++) {
            const cy = Math.min(yy + 1, y + h) - Math.max(yy, y);
            for (let xx = Math.floor(x); xx < Math.ceil(x + w); xx++) {
                const cx = Math.min(xx + 1, x + w) - Math.max(xx, x);
                this.put(xx, yy, c, cx * cy);
            }
        }
    }

    /** A filled convex polygon ([[x, y], ...] in either winding), 4x4 samples a pixel. */
    poly(pts, c) {
        const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
        const x0 = Math.floor(Math.min.apply(null, xs)), x1 = Math.ceil(Math.max.apply(null, xs));
        const y0 = Math.floor(Math.min.apply(null, ys)), y1 = Math.ceil(Math.max.apply(null, ys));
        let area = 0;
        for (let i = 0; i < pts.length; i++) { const a = pts[i], b = pts[(i + 1) % pts.length]; area += a[0] * b[1] - b[0] * a[1]; }
        const sgn = area >= 0 ? 1 : -1;
        const inside = (px, py) => {
            for (let i = 0; i < pts.length; i++) {
                const a = pts[i], b = pts[(i + 1) % pts.length];
                if (sgn * ((b[0] - a[0]) * (py - a[1]) - (b[1] - a[1]) * (px - a[0])) < 0) return false;
            }
            return true;
        };
        for (let y = y0; y < y1; y++) {
            for (let x = x0; x < x1; x++) {
                let n = 0;
                for (let sy = 0; sy < 4; sy++) for (let sx = 0; sx < 4; sx++) if (inside(x + (sx + 0.5) / 4, y + (sy + 0.5) / 4)) n++;
                if (n) this.put(x, y, c, n / 16);
            }
        }
    }

    /** A filled circle. */
    circle(cx, cy, r, c) {
        for (let y = Math.floor(cy - r - 1); y <= Math.ceil(cy + r + 1); y++) {
            for (let x = Math.floor(cx - r - 1); x <= Math.ceil(cx + r + 1); x++) {
                const d = Math.sqrt((x + 0.5 - cx) * (x + 0.5 - cx) + (y + 0.5 - cy) * (y + 0.5 - cy));
                this.put(x, y, c, Math.max(0, Math.min(1, r + 0.5 - d)));
            }
        }
    }

    /** A line w px wide from (xa, ya) to (xb, yb). */
    line(xa, ya, xb, yb, w, c) {
        const dx = xb - xa, dy = yb - ya, n = Math.sqrt(dx * dx + dy * dy) || 1, nx = -dy / n * w / 2, ny = dx / n * w / 2;
        this.poly([[xa + nx, ya + ny], [xb + nx, yb + ny], [xb - nx, yb - ny], [xa - nx, ya - ny]], c);
    }

    /** Paints a w x h straight-RGBA picture (another painter's, e.g. dc_sign.js paintSign) over this surface at x, y. */
    blit(px, x, y, w, h) {
        for (let yy = 0; yy < h; yy++) {
            for (let xx = 0; xx < w; xx++) {
                const o = (yy * w + xx) * 4, al = px[o + 3];
                if (al) this.put(x + xx, y + yy, [px[o], px[o + 1], px[o + 2], 255], al / 255);
            }
        }
    }

    /** The rows of x, y, w, h as one Buffer (what ClusterRender.pixels takes for a dirty rect). */
    region(x, y, w, h) {
        if (x === 0 && w === this.w) return this.buf.slice(y * w * 4, (y + h) * w * 4);
        const out = Buffer.alloc(w * h * 4);
        for (let yy = 0; yy < h; yy++) this.buf.copy(out, yy * w * 4, ((y + yy) * this.w + x) * 4, ((y + yy) * this.w + x + w) * 4);
        return out;
    }
}

/* ---------------------------------------------------------------- icons, drawn at (x, y) in a w x h box */

/** The chequered flag of the drive mode badge: 5 x 3 squares on a flag leaning like the type. */
function flag(s, x, y, w, h, c) {
    const cols = 5, rows = 3, lean = 0.3, cw = w / (cols + rows * lean * 0.5), ch = h / rows;
    for (let r = 0; r < rows; r++) {
        for (let k = 0; k < cols; k++) {
            if ((r + k) % 2) continue;
            const wave = Math.sin((k / cols) * Math.PI) * 3;      // the cloth's ripple
            const x0 = x + k * cw + (rows - r) * ch * lean, y0 = y + r * ch - wave;
            s.poly([[x0, y0], [x0 + cw, y0], [x0 + cw - ch * lean, y0 + ch], [x0 - ch * lean, y0 + ch]], c);
        }
    }
}

/** A fuel pump: the pump with its window, the hose and the nozzle. */
function fuelPump(s, x, y, w, h, c) {
    const bw = w * 0.6;
    s.rect(x, y + h * 0.04, bw, h * 0.92, c);
    s.rect(x - w * 0.06, y + h * 0.92, bw + w * 0.12, h * 0.08, c);
    s.clear(Math.round(x + bw * 0.18), Math.round(y + h * 0.16), Math.round(bw * 0.64), Math.round(h * 0.24));
    s.line(x + bw, y + h * 0.3, x + w * 0.86, y + h * 0.42, 2.4, c);
    s.line(x + w * 0.86, y + h * 0.42, x + w * 0.86, y + h * 0.78, 2.4, c);
    s.line(x + w * 0.86, y + h * 0.78, x + w * 0.74, y + h * 0.82, 2.4, c);
    s.line(x + w * 0.74, y + h * 0.82, x + w * 0.74, y + h * 0.56, 2.4, c);
    s.line(x + w * 0.86, y + h * 0.2, x + w * 0.98, y + h * 0.34, 2.4, c);
}

/** The coolant symbol: a thermometer standing in waves. */
function coolant(s, x, y, w, h, c) {
    const cx = x + w * 0.5;
    s.rect(cx - 2, y, 4, h * 0.62, c);
    s.circle(cx, y + h * 0.66, 5, c);
    [0.16, 0.32, 0.48].forEach((f) => s.rect(cx + 3, y + h * f, w * 0.18, 2, c));
    [0.82, 0.96].forEach((f) => {
        const yy = y + h * f;
        for (let i = 0; i < 4; i++) {
            const xa = x + i * w / 4, xm = xa + w / 8, xb = xa + w / 4;
            s.line(xa, yy, xm, yy - 3, 2, c);
            s.line(xm, yy - 3, xb, yy, 2, c);
        }
    });
}

/** A battery on its side: an outline with a terminal on the right, filled to `frac` (0..1; below 0 empty) in colour `fillC`. */
function battery(s, x, y, w, h, frac, c, fillC) {
    const bw = w - 5, t = 2.2;
    s.rect(x, y, bw, t, c); s.rect(x, y + h - t, bw, t, c);
    s.rect(x, y, t, h, c); s.rect(x + bw - t, y, t, h, c);
    s.rect(x + bw, y + h * 0.3, 4, h * 0.4, c);
    if (frac > 0) s.rect(x + t + 2, y + t + 2, Math.max(1, (bw - 2 * t - 4) * Math.min(1, frac)), h - 2 * t - 4, fillC);
    // the lightning bolt of a plug-in, dark over the fill
    const cx = x + bw / 2, cy = y + h / 2;
    s.poly([[cx + 2, cy - h * 0.34], [cx - 5, cy + 1], [cx, cy + 1], [cx - 2, cy + h * 0.34], [cx + 5, cy - 1], [cx, cy - 1]].slice(0, 3), [8, 14, 24, 255]);
    s.poly([[cx - 2, cy + h * 0.34], [cx + 5, cy - 1], [cx, cy - 1]], [8, 14, 24, 255]);
}

/**
 * Cruise control's symbol, as on BMW's cluster: a speedometer arc with its needle; with an arrow over the needle's end
 * for cruise control and ACC, or a bar across (limiter) for the speed limiter.
 */
function cruiseIcon(s, x, y, w, h, limiter, c) {
    const cx = x + w / 2, cy = y + h * 0.62, r = Math.min(w, h * 1.6) * 0.42;
    // the arc, from 200 to -20 degrees, in short strokes
    const a0 = Math.PI * 1.11, a1 = -Math.PI * 0.11, n = 18;
    for (let i = 0; i < n; i++) {
        const t0 = a0 + (a1 - a0) * i / n, t1 = a0 + (a1 - a0) * (i + 1) / n;
        s.line(cx + Math.cos(t0) * r, cy - Math.sin(t0) * r, cx + Math.cos(t1) * r, cy - Math.sin(t1) * r, 3.2, c);
    }
    // the needle, to about 1 o'clock
    const an = Math.PI * 0.32;
    s.line(cx, cy, cx + Math.cos(an) * r * 0.78, cy - Math.sin(an) * r * 0.78, 3.4, c);
    s.circle(cx, cy, 4, c);
    if (limiter) {
        // a bar under the arc: the limit the needle stops at
        s.rect(x + w * 0.12, y + h * 0.86, w * 0.76, 3.4, c);
    } else {
        // an arrow head at the arc's right end, pointing on round it
        const ae = a1, ex = cx + Math.cos(ae) * r, ey = cy - Math.sin(ae) * r;
        s.poly([[ex - 7, ey - 2], [ex + 7, ey - 2], [ex, ey + 8]], c);
    }
}

/** Letters that no accent rule takes apart. */
const PLAIN = { 'Ø': 'O', 'ø': 'o', 'ß': 'ss', 'Æ': 'AE', 'æ': 'ae', 'Œ': 'OE', 'œ': 'oe', 'Ł': 'L', 'ł': 'l', 'Đ': 'D', 'đ': 'd', 'Ð': 'D', 'ð': 'd',
    'Þ': 'Th', 'þ': 'th', 'ı': 'i', '×': 'x', '‐': '-', '‑': '-', '−': '-', '′': "'", '″': '"' };

/** A song's text for the baked fonts: accents dropped, curly quotes and dashes made plain, anything else left out. */
function ascii(v) {
    let t = String(v === undefined || v === null ? '' : v).replace(/[^\x00-\x7f]/g, (c) => PLAIN[c] || c);
    try { t = t.normalize('NFD'); } catch (e) { /* no ICU: keep it */ }
    return t.replace(/[̀-ͯ]/g, '').replace(/[‘’]/g, "'").replace(/[“”]/g, '"')
        .replace(/[–—]/g, '-').replace(/…/g, '...').replace(/[^\x20-\x7e]/g, '').replace(/\s+/g, ' ').trim();
}

module.exports = { Surface, measure, cell, fit, font, flag, fuelPump, coolant, battery, cruiseIcon, ascii };
