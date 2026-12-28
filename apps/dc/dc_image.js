'use strict';
/**
 * dc_image.js - reads an album cover: a JPEG (baseline or progressive) or a PNG, into square RGBA tiles.
 *
 *   decode(buf, [92, 220], (err, pic) => ...)     // pic { w, h, kind, px: { 92: Buffer, 220: Buffer } }
 *
 * Each tile is the picture's middle square, resized with a triangle filter, straight RGBA with rounded corners, ready for
 * Surface.blit. The car's Node (8.16) has no picture decoder and no worker threads, and the rev bar moves 30 times a
 * second on the same thread: so the work is a generator run in slices of SLICE_MS, with the timers let in between.
 * A bad, cut-off or unsupported file (CMYK, 12 bit, interlaced PNG) gives an error, never an exception.
 *
 * Written from the JPEG (ITU T.81) and PNG (RFC 2083) standards; the inverse DCT is Arai, Agui and Nakajima's.
 * Plain Node 8.
 */
const zlib = require('zlib');

const SLICE_MS = 5;
const MAX_PIXELS = 4200000;          // 2048 x 2048: a progressive one of that size takes about 25 MB while it is read

const ZZ = [0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28,
    35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63];
const AAN = [1, 1.387039845, 1.306562965, 1.175875602, 1, 0.785694958, 0.5411961, 0.275899379];

const now = () => { const t = process.hrtime(); return t[0] * 1000 + t[1] / 1e6; };

/** The middle square of a w x h picture, from a whole pixel on. */
function middle(w, h) { const side = Math.min(w, h); return { x: (w - side) >> 1, y: (h - side) >> 1, side }; }

function checkSize(w, h) {
    if (!(w >= 8 && h >= 8)) throw new Error('picture too small (' + w + 'x' + h + ')');
    if (w * h > MAX_PIXELS) throw new Error('picture too large (' + w + 'x' + h + ')');
}

/* ---------------------------------------------------------------- JPEG */

/** A Huffman table: 9 bits looked up at once (fast), longer codes by their length's largest code. */
function huffman(counts, symbols) {
    const fast = new Int16Array(512), max = new Int32Array(18).fill(-1), off = new Int32Array(18);
    let code = 0, k = 0;
    for (let len = 1; len <= 16; len++) {
        off[len] = k - code;
        for (let i = 0; i < counts[len - 1]; i++, code++, k++) {
            if (code >= 1 << len) throw new Error('bad Huffman table');
            if (len <= 9) for (let f = code << (9 - len), n = f + (1 << (9 - len)); f < n; f++) fast[f] = (len << 8) | symbols[k];
        }
        if (counts[len - 1]) max[len] = code - 1;
        code <<= 1;
    }
    return { fast, max, off, symbols };
}

/** One scan's coefficients, a row of blocks at a time. Returns where its data ended. */
function* scan(b, start, frame, comps, restart, ss, se, ah, al) {
    let pos = start, bits = 0, have = 0, fake = 0, short = false, eobrun = 0;
    const fill = () => {
        while (have <= 16) {
            let v = 0;
            if (pos < b.length && b[pos] !== 0xFF) v = b[pos++];
            else if (pos + 1 < b.length && b[pos + 1] === 0) { v = 0xFF; pos += 2; }
            else fake++;                                                 // at a marker or the file's end: zeros
            bits = (bits << 8) | v; have += 8;
        }
    };
    const take = (n) => { if (have < n) fill(); have -= n; return (bits >>> have) & ((1 << n) - 1); };
    const signed = (n) => { const v = take(n); return v < 1 << (n - 1) ? v - (1 << n) + 1 : v; };
    const sym = (t) => {
        if (have < 16) fill();
        const f = t.fast[(bits >>> (have - 9)) & 511];
        if (f) { have -= f >> 8; return f & 255; }
        for (let len = 10; len <= 16; len++) {
            const c = (bits >>> (have - len)) & ((1 << len) - 1);
            if (c <= t.max[len]) { have -= len; return t.symbols[c + t.off[len]]; }
        }
        throw new Error('bad Huffman code');
    };
    const p1 = 1 << al, m1 = -1 << al;

    const baseline = (c, o) => {
        const C = c.coef, s = sym(c.dc);
        if (s) c.pred += signed(s);
        C[o] = c.pred;
        for (let k = 1; k < 64; k++) {
            const rs = sym(c.ac), n = rs & 15, r = rs >> 4;
            if (!n) { if (r < 15) break; k += 15; continue; }
            k += r;
            if (k > 63) throw new Error('bad block');
            C[o + ZZ[k]] = signed(n);
        }
    };
    const dcFirst = (c, o) => { const s = sym(c.dc); if (s) c.pred += signed(s); c.coef[o] = c.pred * p1; };
    const dcMore = (c, o) => { if (take(1)) c.coef[o] |= p1; };
    const acFirst = (c, o) => {
        if (eobrun) { eobrun--; return; }
        for (let k = ss; k <= se; k++) {
            const rs = sym(c.ac), n = rs & 15, r = rs >> 4;
            if (!n) {
                if (r < 15) { eobrun = (1 << r) - 1 + (r ? take(r) : 0); break; }
                k += 15; continue;
            }
            k += r;
            if (k > 63) throw new Error('bad block');
            c.coef[o + ZZ[k]] = signed(n) * p1;
        }
    };
    const more = (C, z) => { if (take(1) && (C[z] & p1) === 0) C[z] += C[z] >= 0 ? p1 : m1; };
    const acMore = (c, o) => {
        const C = c.coef;
        let k = ss;
        if (!eobrun) {
            for (; k <= se; k++) {
                const rs = sym(c.ac);
                let r = rs >> 4, v = 0;
                if (rs & 15) v = take(1) ? p1 : m1;
                else if (r < 15) { eobrun = (1 << r) + (r ? take(r) : 0); break; }
                // past the r zeros still to come, refining what is there already on the way
                for (; k <= se; k++) {
                    const z = o + ZZ[k];
                    if (C[z] !== 0) more(C, z);
                    else if (--r < 0) break;
                }
                if (v && k <= se) C[o + ZZ[k]] = v;
            }
        }
        if (eobrun) {
            for (; k <= se; k++) { const z = o + ZZ[k]; if (C[z] !== 0) more(C, z); }
            eobrun--;
        }
    };
    const block = !frame.progressive ? baseline : ss === 0 ? (ah ? dcMore : dcFirst) : (ah ? acMore : acFirst);

    // one component: its own blocks only; several: whole MCUs
    const one = comps.length === 1 ? comps[0] : null;
    const nx = one ? one.sw : frame.mx, ny = one ? one.sh : frame.my;
    let left = restart || -1;
    comps.forEach((c) => { c.pred = 0; });
    for (let y = 0; y < ny; y++) {
        for (let x = 0; x < nx; x++) {
            if (left === 0) {
                if (fake * 8 > have) short = true;
                have = 0; bits = 0; fake = 0; eobrun = 0; left = restart;
                comps.forEach((c) => { c.pred = 0; });
                while (pos + 1 < b.length && !(b[pos] === 0xFF && b[pos + 1] >= 0xD0 && b[pos + 1] <= 0xD9)) pos++;
                if (pos + 1 >= b.length || b[pos + 1] > 0xD7) throw new Error('cut short');
                pos += 2;
            }
            if (one) block(one, (y * one.bw + x) * 64);
            else {
                for (let i = 0; i < comps.length; i++) {
                    const c = comps[i];
                    for (let v = 0; v < c.v; v++) for (let h = 0; h < c.h; h++) block(c, ((y * c.v + v) * c.bw + x * c.h + h) * 64);
                }
            }
            left--;
        }
        if (fake * 8 > have) short = true;
        if (short) throw new Error('cut short');
        yield;
    }
    return pos;
}

const ws = new Float64Array(64);
/** One 8 x 8 block out of its coefficients (q: the quantisation table, scaled for this transform). */
function idct(C, o, q, out, at, stride) {
    for (let pass = 0; pass < 2; pass++) {
        for (let i = 0; i < 8; i++) {
            let s0, s1, s2, s3, s4, s5, s6, s7;
            if (pass === 0) {
                const p = o + i;
                s0 = C[p] * q[i]; s1 = C[p + 8] * q[i + 8]; s2 = C[p + 16] * q[i + 16]; s3 = C[p + 24] * q[i + 24];
                s4 = C[p + 32] * q[i + 32]; s5 = C[p + 40] * q[i + 40]; s6 = C[p + 48] * q[i + 48]; s7 = C[p + 56] * q[i + 56];
            } else {
                const p = i * 8;
                s0 = ws[p]; s1 = ws[p + 1]; s2 = ws[p + 2]; s3 = ws[p + 3]; s4 = ws[p + 4]; s5 = ws[p + 5]; s6 = ws[p + 6]; s7 = ws[p + 7];
            }
            const a = s0 + s4, b = s0 - s4, c = s2 + s6, d = (s2 - s6) * 1.414213562 - c;
            const e0 = a + c, e3 = a - c, e1 = b + d, e2 = b - d;
            const z13 = s5 + s3, z10 = s5 - s3, z11 = s1 + s7, z12 = s1 - s7;
            const o7 = z11 + z13, z5 = (z10 + z12) * 1.847759065;
            const o6 = z5 - 2.61312593 * z10 - o7, o5 = (z11 - z13) * 1.414213562 - o6, o4 = 1.0823922 * z12 - z5 + o5;
            if (pass === 0) {
                ws[i] = e0 + o7; ws[i + 56] = e0 - o7; ws[i + 8] = e1 + o6; ws[i + 48] = e1 - o6;
                ws[i + 16] = e2 + o5; ws[i + 40] = e2 - o5; ws[i + 32] = e3 + o4; ws[i + 24] = e3 - o4;
            } else {
                const p = at + i * stride;
                out[p] = e0 + o7 + 128; out[p + 7] = e0 - o7 + 128; out[p + 1] = e1 + o6 + 128; out[p + 6] = e1 - o6 + 128;
                out[p + 2] = e2 + o5 + 128; out[p + 5] = e2 - o5 + 128; out[p + 4] = e3 + o4 + 128; out[p + 3] = e3 - o4 + 128;
            }
        }
    }
}

/** A JPEG as planes: { w, h, kind, rgb, planes: [{ data, stride, w, h }] } (a plane may be smaller than the picture). */
function* jpeg(b) {
    const qt = [], dcT = [], acT = [];
    let frame = null, restart = 0, adobe = -1, ended = false, scans = 0, p = 2;
    while (p + 3 < b.length || (p + 1 < b.length && b[p + 1] === 0xD9)) {
        if (b[p] !== 0xFF) { p++; continue; }
        const m = b[p + 1];
        if (m === 0xFF) { p++; continue; }
        if (m === 0xD9) { ended = true; break; }
        if (m <= 1 || (m >= 0xD0 && m <= 0xD8)) { p += 2; continue; }
        const len = b.readUInt16BE(p + 2), e = p + 2 + len;
        let s = p + 4;
        if (len < 2 || e > b.length) throw new Error('cut short');
        p = e;
        if (m === 0xDB) {
            while (s < e) {
                const wide = b[s] >> 4, t = new Uint16Array(64);
                qt[b[s++] & 15] = t;
                if (s + (wide ? 128 : 64) > e) throw new Error('bad quantisation table');
                for (let i = 0; i < 64; i++) { t[ZZ[i]] = wide ? b.readUInt16BE(s) : b[s]; s += wide ? 2 : 1; }
            }
        } else if (m === 0xC4) {
            while (s + 17 <= e) {
                const id = b[s], counts = b.slice(s + 1, s + 17), n = counts.reduce((x, y) => x + y, 0);
                if (n > 256 || s + 17 + n > e) throw new Error('bad Huffman table');
                (id >> 4 ? acT : dcT)[id & 15] = huffman(counts, b.slice(s + 17, s + 17 + n));
                s += 17 + n;
            }
        } else if (m === 0xDD) restart = b.readUInt16BE(s);
        else if (m === 0xEE && len >= 14 && b.toString('latin1', s, s + 5) === 'Adobe') adobe = b[s + 11];
        else if (m === 0xC0 || m === 0xC1 || m === 0xC2) {
            if (frame) throw new Error('two pictures in one');
            if (b[s] !== 8) throw new Error(b[s] + ' bit JPEG');
            const h = b.readUInt16BE(s + 1), w = b.readUInt16BE(s + 3), n = b[s + 5];
            if (n !== 1 && n !== 3) throw new Error(n + ' colour JPEG');
            if (s + 6 + n * 3 > e) throw new Error('cut short');
            checkSize(w, h);
            frame = { w, h, progressive: m === 0xC2, comps: [] };
            for (let i = 0, q = s + 6; i < n; i++, q += 3) frame.comps.push({ id: b[q], h: b[q + 1] >> 4, v: b[q + 1] & 15, tq: b[q + 2], pred: 0 });
            if (frame.comps.some((c) => c.h < 1 || c.h > 4 || c.v < 1 || c.v > 4)) throw new Error('bad sampling');
            const hm = Math.max.apply(null, frame.comps.map((c) => c.h)), vm = Math.max.apply(null, frame.comps.map((c) => c.v));
            frame.mx = Math.ceil(w / 8 / hm); frame.my = Math.ceil(h / 8 / vm);
            frame.comps.forEach((c) => {
                c.w = Math.ceil(w * c.h / hm); c.ht = Math.ceil(h * c.v / vm);      // the plane's own size, px
                c.sw = Math.ceil(c.w / 8); c.sh = Math.ceil(c.ht / 8);              // its blocks in a scan of its own
                c.bw = frame.mx * c.h; c.bh = frame.my * c.v;                       // and in whole MCUs
                c.coef = new Int16Array(c.bw * c.bh * 64);
            });
        } else if (m === 0xDA) {
            if (!frame) throw new Error('no picture header');
            if (++scans > 100) throw new Error('too many scans');
            const n = b[s++], comps = [];
            for (let i = 0; i < n; i++, s += 2) {
                const c = frame.comps.find((x) => x.id === b[s]);
                if (!c) throw new Error('bad scan');
                c.dc = dcT[b[s + 1] >> 4]; c.ac = acT[b[s + 1] & 15];
                comps.push(c);
            }
            const ss = frame.progressive ? b[s] : 0, se = frame.progressive ? b[s + 1] : 63, ah = b[s + 2] >> 4, al = b[s + 2] & 15;
            if (!n || ss > se || se > 63 || al > 13 || (ss > 0 && n > 1)) throw new Error('bad scan');
            if (comps.some((c) => (ss === 0 && !ah && !c.dc) || (se > 0 && !c.ac))) throw new Error('no Huffman table');
            p = yield* scan(b, e, frame, comps, restart, ss, se, frame.progressive ? ah : 0, frame.progressive ? al : 0);
        } else if (m >= 0xC3 && m <= 0xCF) throw new Error('unsupported JPEG (SOF ' + (m & 15) + ')');
    }
    if (!frame || !scans) throw new Error('no picture in it');
    if (!ended && frame.progressive) throw new Error('cut short');

    // the pixels, of the blocks the middle square needs (and one more around it)
    const sq = middle(frame.w, frame.h), planes = [];
    for (let i = 0; i < frame.comps.length; i++) {
        const c = frame.comps[i], t = qt[c.tq], stride = c.bw * 8, fx = c.w / frame.w, fy = c.ht / frame.h;
        if (!t) throw new Error('no quantisation table');
        const q = new Float64Array(64), data = new Uint8ClampedArray(stride * c.bh * 8);
        for (let k = 0; k < 64; k++) q[k] = t[k] * AAN[k >> 3] * AAN[k & 7] / 8;
        const x0 = Math.max(0, Math.floor(sq.x * fx / 8) - 1), x1 = Math.min(c.bw, Math.ceil((sq.x + sq.side) * fx / 8) + 1);
        const y0 = Math.max(0, Math.floor(sq.y * fy / 8) - 1), y1 = Math.min(c.bh, Math.ceil((sq.y + sq.side) * fy / 8) + 1);
        for (let y = y0; y < y1; y++) {
            for (let x = x0; x < x1; x++) idct(c.coef, (y * c.bw + x) * 64, q, data, y * 8 * stride + x * 8, stride);
            yield;
        }
        c.coef = null;
        planes.push({ data, stride, w: c.w, h: c.ht });
    }
    const ids = frame.comps.map((c) => String.fromCharCode(c.id)).join('');
    return { w: frame.w, h: frame.h, kind: frame.progressive ? 'progressive jpeg' : 'jpeg', rgb: adobe === 0 || (adobe < 0 && ids === 'RGB'), planes };
}

/* ---------------------------------------------------------------- PNG */

/** A PNG's header and its packed pixels. */
function pngParts(b) {
    let p = 8, head = null, palette = null, clear = null;
    const parts = [];
    while (p + 12 <= b.length) {
        const len = b.readUInt32BE(p), type = b.toString('latin1', p + 4, p + 8), s = p + 8, e = s + len;
        if (e + 4 > b.length) throw new Error('cut short');
        if (type === 'IHDR') head = { w: b.readUInt32BE(s), h: b.readUInt32BE(s + 4), depth: b[s + 8], type: b[s + 9], interlaced: b[s + 12] };
        else if (type === 'PLTE') palette = b.slice(s, e);
        else if (type === 'tRNS') clear = b.slice(s, e);
        else if (type === 'IDAT') parts.push(b.slice(s, e));
        else if (type === 'IEND') break;
        p = e + 4;
    }
    if (!head || !parts.length) throw new Error('no picture in it');
    checkSize(head.w, head.h);
    head.ch = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[head.type];
    if (!head.ch || head.interlaced || !(head.depth === 8 || (head.depth === 16 && head.type !== 3))) throw new Error('unsupported PNG (type ' + head.type + ', ' + head.depth + ' bit' + (head.interlaced ? ', interlaced' : '') + ')');
    if (head.type === 3 && !palette) throw new Error('no palette');
    return { head, palette, clear, data: Buffer.concat(parts) };
}

/** Its planes (red, green, blue; see-through parts over black) from the unpacked rows. */
function* png(parts, raw) {
    const H = parts.head, bytes = H.depth / 8, bpp = H.ch * bytes, line = H.w * bpp;
    if (raw.length < (line + 1) * H.h) throw new Error('cut short');
    const planes = [0, 1, 2].map(() => ({ data: new Uint8ClampedArray(H.w * H.h), stride: H.w, w: H.w, h: H.h }));
    const [R, G, B] = planes.map((x) => x.data);
    let prev = Buffer.alloc(line), at = 0;
    for (let y = 0; y < H.h; y++) {
        const f = raw[at], row = raw.slice(at + 1, at + 1 + line);
        at += line + 1;
        for (let i = 0; i < line; i++) {
            const a = i >= bpp ? row[i - bpp] : 0, u = prev[i];
            if (f === 1) row[i] += a;
            else if (f === 2) row[i] += u;
            else if (f === 3) row[i] += (a + u) >> 1;
            else if (f === 4) {
                const c = i >= bpp ? prev[i - bpp] : 0, pa = Math.abs(u - c), pb = Math.abs(a - c), pc = Math.abs(a + u - 2 * c);
                row[i] += pa <= pb && pa <= pc ? a : pb <= pc ? u : c;
            }
        }
        for (let x = 0; x < H.w; x++) {
            const i = x * bpp, o = y * H.w + x;
            let r = row[i], g = r, l = r, a = 255;
            if (H.type === 3) { const k = r * 3; a = parts.clear && r < parts.clear.length ? parts.clear[r] : 255; r = parts.palette[k]; g = parts.palette[k + 1]; l = parts.palette[k + 2]; }
            else if (H.ch >= 3) { g = row[i + bytes]; l = row[i + 2 * bytes]; if (H.ch === 4) a = row[i + 3 * bytes]; }
            else if (H.ch === 2) a = row[i + bytes];
            R[o] = r * a / 255; G[o] = g * a / 255; B[o] = l * a / 255;
        }
        prev = row;
        if (y % 8 === 7) yield;
    }
    return { w: H.w, h: H.h, kind: 'png', rgb: true, planes };
}

/* ---------------------------------------------------------------- the tiles */

/** For each of `size` output pixels: the first input pixel and the weights over `len` px from `from`, in a line of `n` px. */
function weights(from, len, n, size) {
    const step = len / size, r = Math.max(1, step), out = [];
    for (let i = 0; i < size; i++) {
        const c = from + (i + 0.5) * step - 0.5, a = Math.max(0, Math.ceil(c - r)), z = Math.min(n - 1, Math.floor(c + r)), w = [];
        let sum = 0;
        for (let k = a; k <= z; k++) { const v = Math.max(0, 1 - Math.abs(k - c) / r); w.push(v); sum += v; }
        if (!(sum > 0)) out.push({ a: Math.max(0, Math.min(n - 1, Math.round(c))), w: [1] });
        else out.push({ a, w: w.map((v) => v / sum) });
    }
    return out;
}

/** The middle square of a picture, size x size, straight RGBA with rounded corners. */
function* tile(pic, size) {
    const sq = middle(pic.w, pic.h), ch = [];
    for (let n = 0; n < pic.planes.length; n++) {
        const P = pic.planes[n], fx = P.w / pic.w, fy = P.h / pic.h;
        const wx = weights(sq.x * fx, sq.side * fx, P.w, size), wy = weights(sq.y * fy, sq.side * fy, P.h, size);
        const y0 = wy[0].a, y1 = wy[size - 1].a + wy[size - 1].w.length, mid = new Float32Array((y1 - y0) * size), out = new Float32Array(size * size);
        for (let y = y0; y < y1; y++) {
            for (let x = 0; x < size; x++) {
                const W = wx[x].w, at = y * P.stride + wx[x].a;
                let v = 0;
                for (let k = 0; k < W.length; k++) v += P.data[at + k] * W[k];
                mid[(y - y0) * size + x] = v;
            }
            if (y % 16 === 15) yield;
        }
        for (let y = 0; y < size; y++) {
            const W = wy[y].w, a = wy[y].a - y0;
            for (let x = 0; x < size; x++) {
                let v = 0;
                for (let k = 0; k < W.length; k++) v += mid[(a + k) * size + x] * W[k];
                out[y * size + x] = v;
            }
            if (y % 16 === 15) yield;
        }
        ch.push(out);
    }
    const px = Buffer.alloc(size * size * 4), r = Math.max(4, Math.round(size * 0.08)), half = size / 2;
    const lim = (v) => (v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v));
    for (let i = 0; i < size * size; i++) {
        const o = i * 4, a = ch[0][i];
        if (ch.length === 1) px[o] = px[o + 1] = px[o + 2] = lim(a);
        else if (pic.rgb) { px[o] = lim(a); px[o + 1] = lim(ch[1][i]); px[o + 2] = lim(ch[2][i]); }
        else {
            const cb = ch[1][i] - 128, cr = ch[2][i] - 128;
            px[o] = lim(a + 1.402 * cr); px[o + 1] = lim(a - 0.344136 * cb - 0.714136 * cr); px[o + 2] = lim(a + 1.772 * cb);
        }
        const qx = Math.abs(i % size + 0.5 - half) - half + r, qy = Math.abs(Math.floor(i / size) + 0.5 - half) - half + r;
        const d = qx > 0 && qy > 0 ? Math.sqrt(qx * qx + qy * qy) - r : -1;
        px[o + 3] = Math.round(255 * Math.max(0, Math.min(1, 0.5 - d)));
    }
    return px;
}

/* ---------------------------------------------------------------- */

/** Runs a generator in slices of SLICE_MS, then done(err, value). */
function run(gen, done) {
    const step = () => {
        const t0 = now();
        let r = null;
        try { do r = gen.next(); while (!r.done && now() - t0 < SLICE_MS); } catch (e) { return done(e); }
        if (r.done) return done(null, r.value);
        setImmediate(step);
        return undefined;
    };
    setImmediate(step);
}

function* all(read, sizes) {
    const pic = yield* read, px = {};
    for (let i = 0; i < sizes.length; i++) px[sizes[i]] = yield* tile(pic, sizes[i]);
    return { w: pic.w, h: pic.h, kind: pic.kind, px };
}

/** The picture in `buf` as square tiles of each size in `sizes`: done(err) or done(null, { w, h, kind, px }), later. */
function decode(buf, sizes, done) {
    if (buf.length > 4 && buf[0] === 0xFF && buf[1] === 0xD8) return run(all(jpeg(buf), sizes), done);
    if (buf.length > 33 && buf.readUInt32BE(0) === 0x89504E47) {
        let parts;
        try { parts = pngParts(buf); } catch (e) { setImmediate(done, e); return undefined; }
        zlib.inflate(parts.data, (e, raw) => (e ? done(e) : run(all(png(parts, raw), sizes), done)));
        return undefined;
    }
    setImmediate(done, new Error('neither a JPEG nor a PNG'));
    return undefined;
}

module.exports = { decode };
