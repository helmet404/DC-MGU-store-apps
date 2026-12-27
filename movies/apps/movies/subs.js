'use strict';
/**
 * subs.js - text subtitles: SubRip (.srt) read into cues, and the cue for a moment.
 *
 *   const p = new SrtParser(); p.push(text); p.cues   // [{ a, b, lines }] seconds, as they come (a stream)
 *   parseFile(path) -> Promise<[{ a, b, lines }]>     // a .srt beside the film (UTF-8, else Windows-1252/Latin-1)
 *   at(cues, t) -> lines | null
 *   sidecars(file) -> [path]                          // film.srt, film.en.srt, ...
 */
const fs = require('fs');
const path = require('path');

const TIME = /(\d+):(\d\d):(\d\d)[,.](\d{1,3})\s*-->\s*(\d+):(\d\d):(\d\d)[,.](\d{1,3})/;
const sec = (h, m, s, ms) => Number(h) * 3600 + Number(m) * 60 + Number(s) + Number((ms + '00').slice(0, 3)) / 1000;

/** A subtitle's text as plain lines: no HTML tags, no ASS overrides ({\an8}...), at most 3 lines. */
function clean(lines) {
    return lines.map((l) => l.replace(/<[^>]*>/g, '').replace(/\{\\[^}]*\}/g, '').replace(/\\N/g, ' ').replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim()).filter(Boolean).slice(0, 3);
}

class SrtParser {
    constructor(offset) { this.buf = ''; this.cues = []; this.offset = offset || 0; }
    /** More text; complete cues (a blank line after them) are added. */
    push(text) {
        this.buf += String(text).replace(/\r/g, '');
        let i;
        while ((i = this.buf.indexOf('\n\n')) >= 0) {
            const block = this.buf.slice(0, i);
            this.buf = this.buf.slice(i + 2);
            this._block(block);
        }
    }
    end() { if (this.buf.trim()) this._block(this.buf); this.buf = ''; }
    _block(block) {
        const lines = block.split('\n');
        const k = lines.findIndex((l) => TIME.test(l));
        if (k < 0) return;
        const m = TIME.exec(lines[k]);
        const text = clean(lines.slice(k + 1));
        if (!text.length) return;
        this.cues.push({ a: sec(m[1], m[2], m[3], m[4]) + this.offset, b: sec(m[5], m[6], m[7], m[8]) + this.offset, lines: text });
    }
}

/** buf as text: UTF-8 if it is (a BOM dropped), else Windows-1252 read as Latin-1 (close enough for subtitles). */
function decode(buf) {
    let s = buf.toString('utf8');
    if (s.indexOf('\ufffd') >= 0) s = buf.toString('latin1');
    return s.replace(/^\ufeff/, '');
}

function parseFile(file) {
    return new Promise((resolve) => {
        fs.readFile(file, (err, buf) => {
            if (err || buf.length > 8 * 1024 * 1024) { resolve([]); return; }
            const p = new SrtParser();
            p.push(decode(buf) + '\n\n');
            p.end();
            resolve(p.cues.sort((x, y) => x.a - y.a));
        });
    });
}

/** The lines showing at t (s), or null. cues sorted by start. */
function at(cues, t) {
    if (!cues || !cues.length) return null;
    // the last cue starting at or before t (binary search), then back over overlapping ones
    let lo = 0, hi = cues.length - 1, k = -1;
    while (lo <= hi) { const m = (lo + hi) >> 1; if (cues[m].a <= t) { k = m; lo = m + 1; } else hi = m - 1; }
    for (let i = k; i >= 0 && i > k - 4; i--) if (cues[i].b > t) return cues[i].lines;
    return null;
}

/** Subtitle files beside a film: same name with .srt, or with a language before it (film.en.srt). */
function sidecars(file, names) {
    const dir = path.dirname(file), base = path.basename(file).replace(/\.[^.]+$/, '').toLowerCase();
    const list = names || (() => { try { return fs.readdirSync(dir); } catch (e) { return []; } })();
    return list.filter((n) => {
        const l = n.toLowerCase();
        return l.slice(-4) === '.srt' && (l === base + '.srt' || (l.indexOf(base + '.') === 0 && l.length - base.length <= 14));
    }).sort().map((n) => path.join(dir, n));
}

module.exports = { SrtParser, parseFile, at, sidecars, clean };
