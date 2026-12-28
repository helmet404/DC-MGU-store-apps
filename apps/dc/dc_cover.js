'use strict';
/**
 * dc_cover.js - the album cover of the song that plays.
 *
 * The head unit writes the cover it shows itself to /var/cache/mediaramdisk/covers/cover_<source>_<n>.jpg (other owners'
 * apps read it there: a 600x337 JPEG on one car). The file doesn't say whose cover it is, only when it was written, so:
 *
 *   - a file written from EARLY_MS before the song's name on is this song's;
 *   - so is the file the phone's player names for it (COVER_FILE), once that name changed with the song;
 *   - a song of the same album keeps the album's cover; the first song after a start takes the newest file there is;
 *   - anything older is an earlier song's and is not shown: the theme then draws its own tile (dc_art.js);
 *   - a newer file while a song already has its cover can be the next song's, ahead of its name: it waits LATE_MS.
 *
 * The files are only read, never written; pictures are decoded by dc_image.js in slices. Song names never go to the log.
 * Plain Node 8.
 */
const fs = require('fs');
const path = require('path');
const { decode } = require('./dc_image');

const DIR = '/var/cache/mediaramdisk/covers';
const EARLY_MS = 1500, LATE_MS = 2000;
const WAIT_MS = 2500;                // a new song waits this long for its cover before the theme's own tile takes over
const QUICK_MS = 500, SLOW_MS = 3000, QUICK_FOR_MS = 8000;
const MAX_BYTES = 6e6;
const PHONE = /MediaEngine/i;        // the phone's and a stick's files; a radio station never has one

class Covers {
    /** opts: { dir, sizes }: the folder (env DC_COVERS overrides it: the bench), the tile sizes to make. */
    constructor(log, opts) {
        opts = opts || {};
        this.log = log;
        this.dir = process.env.DC_COVERS || opts.dir || DIR;
        this.sizes = opts.sizes || [92, 220];
        this.song = null;            // { key, group, radio, file }
        this.songAt = 0; this.songs = 0;
        this.pic = null;             // { id, group, key, px }: the song's cover
        this.last = null;            // the last one read, for a song of the same album
        this.file = '';              // the file the phone's player named last
        this.fresh = false;          // the phone's player named another file with this song
        this.bad = {};
        this.empty = false;          // the last look found no file at all
        this.busy = false; this.lookAt = 0; this.newest = null;
        this.logged = 0; this.missLogged = 0;
    }

    start() { this.timer = setInterval(() => this._guard(() => this._tick()), QUICK_MS); }
    stop() { clearInterval(this.timer); this.song = null; }

    /** The song now: { key, group (the album, or the song or station itself), radio, file (the phone's COVER_FILE or '') } or null. */
    set(song) {
        const was = this.song || this.gone;
        if (!song) { if (this.song) this.gone = this.song; this.song = null; return; }
        const another = !!(song.file && this.file && song.file !== this.file);
        this.song = song;
        if (song.file) this.file = song.file;
        if (was && was.key === song.key) { if (another) this.fresh = true; return; }
        this.songs++;
        this.songAt = Date.now();
        this.fresh = another;
        this.missed = false;
        this.pic = this.last && this.last.group === song.group ? this.last : null;
        this.lookAt = 0;
    }

    /** The cover's tile of that size, or null. */
    tile(size) { return this.song && this.pic ? this.pic.px[size] || null : null; }
    /** Changes with the picture: '' for none, 'wait' while a new song's may still come. */
    key() {
        if (!this.song) return '';
        if (this.pic) return 'file ' + this.pic.id;
        return !this.empty && Date.now() - this.songAt < WAIT_MS ? 'wait' : '';
    }

    _guard(fn) { try { fn(); } catch (e) { this.log.warn('cover: ' + (e && e.message || e)); } }

    _tick() {
        const t = Date.now(), age = t - this.songAt;
        if (!this.song || this.busy) return;
        if (!this.pic && age > WAIT_MS * 2 && !this.missed) {
            this.missed = true;
            if (this.missLogged++ < 20) this.log.info('cover: none for this song (' + (this.newest ? 'the newest file, ' + this.newest.name + ', is ' + Math.round((this.songAt - this.newest.t) / 1000) + ' s older' : 'no file in ' + this.dir) + ')');
        }
        if (t - this.lookAt < (age < QUICK_FOR_MS ? QUICK_MS - 50 : SLOW_MS)) return;
        this.lookAt = t;
        this._look();
    }

    /** The file the phone's player names, or the folder's newest. */
    _look() {
        const song = this.song;
        this.busy = true;
        const done = (f) => { this.busy = false; this._guard(() => { this.empty = !f; this.newest = f; if (f && this.song && this.song.key === song.key) this._judge(f, this.song); }); };
        const stat = (file, cb) => fs.stat(file, (e, st) => cb(e || !st.isFile() ? null : { path: file, name: path.basename(file), t: st.mtime.getTime(), size: st.size, id: path.basename(file) + '|' + st.mtime.getTime() + '|' + st.size }));
        const newest = (best) => fs.readdir(this.dir, (e, names) => {
            names = (e ? [] : names).filter((n) => /\.(jpe?g|png)$/i.test(n));
            let left = names.length;
            if (!left) { done(best); return; }
            names.forEach((n) => stat(path.join(this.dir, n), (f) => {
                if (f && (!best || f.t > best.t)) best = f;
                if (--left === 0) done(best);
            }));
        });
        const named = song.file ? path.resolve(this.dir, song.file) : '';
        if (!/\.(jpe?g|png)$/i.test(named)) { newest(null); return; }
        stat(named, (f) => { if (f && this.fresh) { f.named = true; done(f); } else newest(f); });
    }

    /** Is this file the song's? Then read it. */
    _judge(f, song) {
        if ((this.pic && this.pic.id === f.id) || this.bad[f.id] || f.size < 100 || f.size > MAX_BYTES) return;
        const t = Date.now(), written = f.t >= this.songAt - EARLY_MS;
        if (song.radio && PHONE.test(f.name)) return;
        if (!written && !f.named && this.songs > 1) return;
        if (this.pic && t - f.t < LATE_MS) return;
        this.busy = true;
        fs.readFile(f.path, (e, buf) => this._guard(() => {
            if (e) { this.busy = false; return; }
            decode(buf, this.sizes, (err, pic) => this._guard(() => {
                this.busy = false;
                if (err) {
                    if (Object.keys(this.bad).length > 200) this.bad = {};
                    this.bad[f.id] = true;
                    if (this.logged++ < 60) this.log.info('cover: ' + f.name + ' (' + f.size + ' bytes) can\'t be read: ' + err.message);
                    return;
                }
                if (this.logged++ < 60) this.log.info('cover: ' + f.name + ', ' + pic.w + 'x' + pic.h + ' ' + pic.kind + ', shown ' + ((Date.now() - this.songAt) / 1000).toFixed(1) + ' s after the song began');
                if (!this.song || this.song.key !== song.key) return;
                this.pic = this.last = { id: f.id, group: song.group, px: pic.px };
            }));
        }));
    }
}

module.exports = { Covers, DIR };
