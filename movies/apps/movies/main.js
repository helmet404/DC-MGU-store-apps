'use strict';
/**
 * Movies - a video player for films on a USB stick, by helmet404.
 *
 * Files   the sticks the head unit mounted (usb.js: /proc/mounts, /media/<label>), their folders and the video files
 *         in them (MKV, MP4, MOV, AVI, WebM, MPG, TS, WMV, FLV, 3GP, OGV ...): a film tapped (or opened with the
 *         controller) plays; one played before shows how far, and starts there again (Settings: Resume).
 * Player  the film as large as the page allows beside its controls: play / pause, 30 s back and on, the film
 *         before and after in its folder, the seek bar (tap or drag), the sound track, subtitles, volume.
 *
 * Decoding is FFmpeg (bin/ffmpeg, bin/ffprobe: built by third_party/ffmpeg/build.sh, LGPL; player.js): its frames go
 * to a frame file the GPU renderer shows itself (kit runtime ctx.video, renderer protocol "Video"), its sound through
 * mgu-pcm to the car's media channel (audio.js). Pictures need the GPU renderer (idrive7-renderd 2.1.19 or later);
 * with the software renderer the app lists the films but cannot show them.
 *
 * While the car drives the picture is hidden and the film pauses (Settings: While driving: sound only plays on;
 * picture and sound, for passengers, changes nothing).
 */
const fs = require('fs');
const path = require('path');
const mgu = require('./kit/mgu');
const G = require('./kit/gauges');
const { withAlpha } = require('./kit/canvas');
const Parked = require('./kit/parked');
const usb = require('./usb');
const { FrameFile } = require('./mgvf');
const { AudioOut } = require('./audio');
const { Speakers } = require('./speakers');
const { Player, prepareBins } = require('./player');

const W = 1600, H = 520, VID = 1;
const ROW_H = 48, STRIDE = 54;
const LIT = { literal: true };
const LITB = { literal: true, font: 'bold' };

/** 75 -> "1:15", 3725 -> "1:02:05" */
function clock(s) {
    s = Math.max(0, Math.floor(s || 0));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60, p = (n) => String(n).padStart(2, '0');
    return h ? h + ':' + p(m) + ':' + p(x) : m + ':' + p(x);
}
function bytes(n) {
    if (n >= 1e9) return (n / 1e9).toFixed(n >= 1e10 ? 0 : 1) + ' GB';
    if (n >= 1e6) return Math.round(n / 1e6) + ' MB';
    return Math.max(1, Math.round(n / 1e3)) + ' KB';
}
/** s cut to w px with an ellipsis (from the start: keep its end). */
function fit(cv, s, size, w, opt, fromStart) {
    s = String(s);
    if (cv.textWidth(s, size, opt) <= w) return s;
    let n = s.length;
    if (fromStart) {
        while (n > 1 && cv.textWidth('…' + s.slice(s.length - n), size, opt) > w) n--;
        return '…' + s.slice(s.length - n);
    }
    while (n > 1 && cv.textWidth(s.slice(0, n) + '…', size, opt) > w) n--;
    return s.slice(0, n) + '…';
}
/** Words of s in lines of at most w px (at most max lines; the last one cut). */
function wrap(cv, s, size, w, opt, max) {
    const words = String(s).split(/\s+/), lines = [];
    let cur = '';
    words.forEach((wd) => {
        const next = cur ? cur + ' ' + wd : wd;
        if (cur && cv.textWidth(next, size, opt) > w) { lines.push(cur); cur = wd; } else cur = next;
    });
    if (cur) lines.push(cur);
    if (lines.length > max) { lines.length = max; lines[max - 1] = fit(cv, lines[max - 1] + '…', size, w, opt); }
    return lines.map((l) => fit(cv, l, size, w, opt));
}

/** Why there is no sound, in words for the driver (the technical reason is in the log). */
function soundWords(note) {
    if (!note || !/^No sound: /.test(note)) return note;
    if (/not permitted|Permission denied|EACCES|EPERM|No such (file|device)|Unknown PCM|ENOENT|ENOEXEC|libasound|refused/i.test(note)) {
        return 'No sound: the app may not use the car\'s audio here. The Movies sound service, which the car kit installs, gives it the way.';
    }
    if (/stalled|takes no sound|did not answer/i.test(note)) return 'No sound: the car took none (another source may have the speakers). The film plays on without it.';
    return note;
}

/* ---------------- glyphs (the baked fonts have no media symbols) ---------------- */
function icon(cv, kind, cx, cy, s, c) {
    if (kind === 'play') cv.fill([[cx - s * 0.7, cy - s], [cx + s, cy], [cx - s * 0.7, cy + s]], c);
    else if (kind === 'pause') { cv.roundRect(cx - s * 0.75, cy - s, s * 0.5, s * 2, 2, c); cv.roundRect(cx + s * 0.25, cy - s, s * 0.5, s * 2, 2, c); }
    else if (kind === 'replay') { cv.arc(cx, cy, s * 0.72, s, 40, 330, c); cv.fill([[cx + s * 0.95, cy - s * 0.95], [cx + s * 1.05, cy - s * 0.05], [cx + s * 0.2, cy - s * 0.3]], c); }
    else if (kind === 'next' || kind === 'prev') {
        const d = kind === 'next' ? 1 : -1;
        cv.fill([[cx - d * s * 0.8, cy - s], [cx + d * s * 0.5, cy], [cx - d * s * 0.8, cy + s]], c);
        cv.roundRect(d > 0 ? cx + s * 0.55 : cx - s * 0.85, cy - s, s * 0.3, s * 2, 1, c);
    } else if (kind === 'back' || kind === 'fwd') {
        const d = kind === 'fwd' ? 1 : -1;
        for (let k = 0; k < 2; k++) {
            const ox = cx + d * (k ? s * 0.1 : -s * 0.9);
            cv.fill([[ox, cy - s * 0.8], [ox + d * s * 0.9, cy], [ox, cy + s * 0.8]], c);
        }
    } else if (kind === 'folder') {
        cv.roundRect(cx - s, cy - s * 0.7, s * 0.8, s * 0.4, 2, c);
        cv.roundRect(cx - s, cy - s * 0.5, s * 2, s * 1.3, 3, c);
    } else if (kind === 'film') {
        cv.roundRect(cx - s, cy - s * 0.75, s * 2, s * 1.5, 3, c);
        for (let k = 0; k < 4; k++) {
            cv.fillRect(cx - s * 0.85 + k * s * 0.5, cy - s * 0.62, s * 0.22, s * 0.2, '#000000a0');
            cv.fillRect(cx - s * 0.85 + k * s * 0.5, cy + s * 0.42, s * 0.22, s * 0.2, '#000000a0');
        }
    } else if (kind === 'usb') {
        cv.roundRect(cx - s * 0.55, cy - s * 0.35, s * 1.6, s * 0.7, 3, c);
        cv.roundRect(cx - s * 1.05, cy - s * 0.22, s * 0.5, s * 0.44, 1, c);
    } else if (kind === 'up') {
        cv.polyline([[cx - s * 0.7, cy], [cx, cy - s * 0.7], [cx + s * 0.7, cy]], Math.max(2, s * 0.25), c);
        cv.line(cx, cy - s * 0.7, cx, cy + s * 0.8, Math.max(2, s * 0.25), c);
    } else if (kind === 'check') {
        cv.polyline([[cx - s * 0.6, cy], [cx - s * 0.15, cy + s * 0.45], [cx + s * 0.65, cy - s * 0.45]], Math.max(2, s * 0.25), c);
    }
}

mgu.run({
    async start(ctx) {
        const { ui, settings, log } = ctx;
        const id8 = !!ui.id8;

        /* ---------- what was watched how far: resume.json in the data folder ---------- */
        const resumeFile = path.join(ctx.dataDir, 'resume.json');
        let resume = {};
        try { resume = JSON.parse(fs.readFileSync(resumeFile, 'utf8')) || {}; } catch (e) { resume = {}; }
        let resumeDirty = false;
        const keyOf = (f) => f.path + '|' + (f.size || 0);
        const saveResume = () => {
            if (!resumeDirty) return;
            resumeDirty = false;
            // the 400 newest
            const keys = Object.keys(resume).sort((a, b) => (resume[b].at || 0) - (resume[a].at || 0));
            keys.slice(400).forEach((k) => delete resume[k]);
            fs.writeFile(resumeFile + '.tmp', JSON.stringify(resume), (err) => {
                if (err) { log.warn('movies: resume.json: ' + err.message); return; }
                fs.rename(resumeFile + '.tmp', resumeFile, () => {});
            });
        };
        setInterval(saveResume, 15000);

        /* ---------- the player ---------- */
        let frames = null, framesErr = null;
        try { frames = new FrameFile('movies'); } catch (e) { framesErr = e.message; log.warn('movies: frame file: ' + e.message); }
        if (frames) ctx.video.show(VID, frames.path);
        const audio = new AudioOut({ bin: '', log });
        // iDrive 7: the car's audio manager puts the sound on the speakers
        const speakers = new Speakers({ signals: ctx.signals, log, file: path.join(ctx.dataDir, 'speakers.json') });
        const canRoute = !ctx.signals.hasNative || ctx.signals.hasNative();     // (not in the emulator)
        audio.prepare = (dev) => (dev.route && canRoute ? speakers.use(4000) : null);
        if (canRoute) speakers.tidy();
        let bins = null, binsDone = false;
        const parked = Parked.watch(ctx, log);
        const driving = () => parked.moving();
        // what the car's moving stops (Settings: While driving): the film (pause), the picture (sound, picture: no)
        const stopsFilm = () => driving() && settings.get('driving') === 'pause';
        const hidesPicture = () => driving() && settings.get('driving') !== 'picture';
        const opts = () => ({
            maxRes: settings.get('maxRes') || '720',
            maxFps: Number(settings.get('maxFps')) || 30,
            fast: !!settings.get('fast'),
            threads: 4,
            deint: true,
            device: AudioOut.device(settings.get('audioOut') || 'auto', id8),
            bufMs: 120,
            shift: (Number(settings.get('shift')) || 0) / 1000,
            night: !!settings.get('night'),
            volume: Math.max(0, Math.min(200, Number(settings.get('volume')) || 0)) / 100,
        });
        let player = null;
        let now = null;              // { file: { name, path, size }, list: files of its folder }
        let msg = '';                // a short note on the Files page

        prepareBins(__dirname, ctx.dataDir, log).then((b) => {
            bins = b; binsDone = true;
            log.info('movies: ffmpeg ' + (b ? 'from ' + (b.dir || 'the PATH') + ' (' + b.how + ')' : 'not found'));
            if (b && frames) {
                audio.bin = b.dir || path.join(__dirname, 'bin');
                player = new Player({ bin: b.dir, log, frames, audio, opts });
                player.on('change', changed);
                player.on('progress', (pos) => remember(pos));
                player.on('ended', onEnded);
            }
            changed();
        }).catch((e) => { binsDone = true; log.error('movies: binaries', e); changed(); });

        function remember(pos) {
            if (!now || !player || !player.info || !settings.get('resume')) return;
            const d = player.duration;
            const k = keyOf(now.file);
            if (d && pos > d - 30) resume[k] = { done: true, dur: d, at: Date.now() };
            else if (pos > 10) resume[k] = { pos, dur: d, at: Date.now() };
            else return;
            resumeDirty = true;
        }
        function onEnded() {
            if (now) { resume[keyOf(now.file)] = { done: true, dur: player.duration, at: Date.now() }; resumeDirty = true; saveResume(); }
            if (settings.get('autoNext') && step(1)) return;
            changed();
        }
        /** The film d places on in its folder (1 next, -1 before); false where there is none. */
        function step(d) {
            if (!now) return false;
            const i = now.list.findIndex((f) => f.path === now.file.path), j = i + d;
            if (i < 0 || j < 0 || j >= now.list.length) return false;
            playFile(now.list[j], now.list, true);
            return true;
        }
        function playFile(f, list, fromStart) {
            if (!player) { msg = binsDone ? 'FFmpeg is missing: the app cannot play films' : 'Getting FFmpeg ready...'; changed(); return; }
            if (now && player.info) remember(player.clock());
            now = { file: f, list: list || [f] };
            const r = resume[keyOf(f)];
            const at = !fromStart && settings.get('resume') && r && !r.done && r.pos ? Math.max(0, r.pos - 3) : 0;
            page = 1;
            pausedBy = null;
            player.open(f.path, at, { subs: settings.get('subs') });
            setLabels();
            changed();
        }

        /* ---------- browsing ---------- */
        let roots = [];
        let dir = null;              // the folder shown; null: the list of sticks
        let listing = null;          // { dir, dirs, files, more } | { dir, error } | { dir, loading }
        const scroll = { y: 0, max: 0 };
        let cursor = 0;              // the row lit where the HMI's bar has the buttons (no touch on the page)
        const rootOf = (p) => roots.find((r) => p === r.path || p.indexOf(r.path + '/') === 0);
        const atTop = () => dir === null || (roots.length === 1 && dir === roots[0].path);

        function open(d) {
            dir = d; scroll.y = 0; cursor = 0;
            if (d === null) { listing = null; changed(); return; }
            listing = { dir: d, loading: true };
            changed();
            usb.list(d).then((l) => {
                if (dir !== d) return;
                listing = Object.assign({ dir: d }, l);
                changed();
            }, (e) => {
                if (dir !== d) return;
                listing = { dir: d, error: e.code === 'EACCES' || e.code === 'EPERM' ? 'This app may not read the stick (' + e.code + ')' : e.message };
                log.warn('movies: ' + d + ': ' + e.message);
                changed();
            });
        }
        /** The folder read again (back on the Files page: a stick may have changed), where the list is. */
        function refresh() {
            const d = dir;
            if (d === null || !listing || listing.loading) return;
            usb.list(d).then((l) => { if (dir === d) { listing = Object.assign({ dir: d }, l); changed(); } }, () => {});
        }
        function up() {
            if (atTop()) return;
            const r = rootOf(dir);
            if (r && dir === r.path) open(null);
            else open(path.dirname(dir));
        }
        function scanRoots() {
            const was = roots.map((r) => r.path).join('\n');
            roots = usb.roots();
            if (roots.map((r) => r.path).join('\n') === was) return;
            log.info('movies: sticks: ' + (roots.map((r) => r.path + ' (' + (r.fs || '?') + ')').join(', ') || 'none'));
            // the film's stick gone: it stops
            if (now && player && player.file && !rootOf(player.file) && !process.env.MOVIES_ROOTS) { player.stop(); now = null; }
            if (dir !== null && !rootOf(dir)) open(null);
            if (dir === null && roots.length === 1) open(roots[0].path);
            else changed();
        }
        /** The rows of the page: sticks at the top, else the folders and films of the folder. */
        function rows() {
            if (dir === null) return roots.map((r) => ({ kind: 'usb', name: r.label, path: r.path, sub: (r.fs || '').toUpperCase() }));
            if (!listing || !listing.dirs) return [];
            return listing.dirs.map((d) => ({ kind: 'folder', name: d.name, path: d.path }))
                .concat(listing.files.map((f) => ({ kind: 'film', name: f.name, path: f.path, file: f })));
        }
        function act(row) {
            if (!row) return;
            if (row.kind === 'film') playFile(row.file, listing.files);
            else open(row.path);
        }

        /* ---------- pages, buttons ---------- */
        let page = 0, version = 0, gliding = false;
        function changed() { version++; }
        const LABELS = [
            { BTN_OPEN: 'Open', BTN_UP: 'Previous', BTN_DOWN: 'Next', BTN_BACK: 'Folder up' },
            { BTN_OPEN: 'Play / Pause', BTN_UP: 'Back 30 s', BTN_DOWN: 'On 30 s', BTN_BACK: 'Next film' },
        ];
        function setLabels() { Object.keys(LABELS[page]).forEach((k) => { try { ui.text(k, LABELS[page][k]); } catch (e) { /* none */ } }); }
        ['BTN_OPEN', 'BTN_UP', 'BTN_DOWN', 'BTN_BACK'].forEach((b) => ctx.hideButton(b));
        const moveCursor = (d) => { const n = rows().length; if (n) cursor = Math.max(0, Math.min(n - 1, cursor + d)); changed(); };
        ui.onClick('BTN_OPEN', () => { if (page === 0) act(rows()[cursor]); else if (player) toggle(); });
        ui.onClick('BTN_UP', () => { if (page === 0) moveCursor(-1); else if (player) player.skip(-30); });
        ui.onClick('BTN_DOWN', () => { if (page === 0) moveCursor(1); else if (player) player.skip(30); });
        ui.onClick('BTN_BACK', () => { if (page === 0) up(); else step(1); });
        ctx.onTab((i) => {
            // Files again: the folder up
            if (i === 0 && page === 0) up();
            else if (i === 0) refresh();
            page = i === 1 ? 1 : 0;
            setLabels();
            changed();
        });
        ctx.onScroll((dy) => {
            if (page !== 0) return false;
            const y = G.clamp(scroll.y + dy, 0, scroll.max), moved = y !== scroll.y;
            scroll.y = y;
            if (moved) changed();
            return moved;
        });
        ctx.onLayout(changed);

        /* ---------- playing, the car, the app shown ---------- */
        let pausedBy = null;         // 'driving' | 'away': paused by the app, not by a press
        function toggle() {
            if (!player || !player.info) return;
            if (player.state !== 'playing' && stopsFilm()) { msg = 'Films play while the car stands'; changed(); return; }
            pausedBy = null;
            player.toggle();
        }
        // the speakers are ours while a film plays with sound, and a few seconds on: a seek or the next film would
        // else give them back and take them again
        let quietAt = 0, lost = false;
        function holdSpeakers() {
            const d = opts().device;
            const needs = !!(player && player.state === 'playing' && player.atrack && d && d.route && !player.soundBroken);
            if (needs) { quietAt = 0; lost = false; return; }
            if (!speakers.wanted) return;
            if (!quietAt) quietAt = Date.now();
            else if (Date.now() - quietAt >= 5000) { quietAt = 0; speakers.release(); }
        }
        // the driver chose another source in the car: the film stops for it, a press on play takes the speakers back
        speakers.on('lost', () => {
            if (player && player.state === 'playing') { pausedBy = null; player.pause(); lost = true; changed(); }
        });
        let wasMoving = false;
        setInterval(() => {
            const m = driving();
            if (m !== wasMoving) { wasMoving = m; changed(); }
            if (!player) return;
            holdSpeakers();
            if (m && player.state === 'playing' && stopsFilm()) { pausedBy = 'driving'; player.pause(); }
            else if (!stopsFilm() && pausedBy === 'driving' && player.state === 'paused') { pausedBy = null; player.play(); }
            // how far, now and then (the app may be closed any time)
            if (player.state === 'playing') remember(player.clock());
        }, 1000);
        let shown = ui.isVisible('MAIN');
        let rootTimer = null;
        const visible = (on) => {
            shown = on;
            if (on) {
                scanRoots();
                if (!rootTimer) rootTimer = setInterval(scanRoots, 3000);
                if (pausedBy === 'away' && player && player.state === 'paused') { pausedBy = null; }
                changed(); setTimeout(changed, 600);
            } else {
                if (rootTimer) { clearInterval(rootTimer); rootTimer = null; }
                if (player && player.state === 'playing' && settings.get('away') !== 'sound') { pausedBy = 'away'; player.pause(); }
                saveResume();
            }
        };
        ui.onVisible((name, on) => { if (name === 'MAIN') visible(on); });
        if (ui.onFocus) ui.onFocus((name, on) => { if (name === 'MAIN' && on) { changed(); setTimeout(changed, 600); } });
        settings.onChange((key) => {
            if (player && ['maxRes', 'maxFps', 'fast', 'audioOut', 'night'].indexOf(key) >= 0) player.restart();
            changed();
        });

        /* ---------- seek bar (touch) ---------- */
        let bar = null, drag = null;         // bar: its rect on the page; drag: the place under the finger (s)
        const at = (x) => (bar && player && player.duration ? G.clamp((x - bar.x) / bar.w, 0, 1) * player.duration : 0);
        ctx.onTouch((phase, x, y) => {
            if (phase === 1) {
                if (page !== 1 || !bar || !player || !player.duration || x < bar.x - 20 || x > bar.x + bar.w + 20 || y < bar.y - 26 || y > bar.y + bar.h + 26) return false;
                drag = at(x); changed(); return true;
            }
            if (drag === null) return false;
            drag = at(x);
            if (phase === 3) { const t = drag; drag = null; player.seek(t); }
            changed();
            return true;
        });

        /* ---------- drawing ---------- */
        let own = false;

        function drawFiles(cv, t) {
            const bottom = G.pageBottom(cv);
            const r = dir === null ? null : rootOf(dir);
            let title = dir === null ? 'USB' : r ? [r.label].concat(path.relative(r.path, dir).split('/').filter(Boolean)).join(' / ') : dir;
            title = fit(cv, title, 26, 760, LITB, true);
            const p = G.panel(cv, t, 24, 44, 1552, bottom - 44 > 468 ? 468 : bottom - 44, '');
            cv.text(title, 42, 86, 26, t.text, LITB);
            let bx = 42 + cv.textWidth(title, 26, LITB) + 28;
            if (!atTop()) {
                const w = G.button(cv, t, bx, 57, 0, 40, 'Up', up, { key: 'up' });
                if (w) bx += w + 12;
            }
            const list = rows();
            const films = listing && listing.files ? listing.files.length : 0, folders = listing && listing.dirs ? listing.dirs.length : 0;
            const right = msg || (dir === null ? (roots.length ? roots.length + (roots.length === 1 ? ' stick' : ' sticks') : '')
                : listing && listing.dirs ? [films ? films + (films === 1 ? ' film' : ' films') : '', folders ? folders + (folders === 1 ? ' folder' : ' folders') : '']
                    .filter(Boolean).join(', ') + (listing.more ? ' (the first 3000 entries)' : '') : '');
            if (right) cv.text(fit(cv, right, 22, Math.max(200, 1552 - bx - 24), LIT), 1552, 86, 22, msg ? t.warn : t.dim, { literal: true, align: 'right' });
            const mid = Math.round((p.y + p.h + 104) / 2);
            if (dir === null && !roots.length) {
                icon(cv, 'usb', 800, mid - 40, 30, t.dim);
                cv.text('No USB stick found', 800, mid + 20, 32, t.text, { align: 'center', font: 'bold' });
                cv.text('Insert a stick with films (FAT32, exFAT or NTFS). It shows here once the car has read it.', 800, mid + 60, 22, t.dim, { align: 'center' });
                return;
            }
            if (listing && listing.loading) { cv.text('Reading...', 800, mid, 28, t.dim, { align: 'center' }); return; }
            if (listing && listing.error) {
                cv.text('Cannot open this folder', 800, mid - 10, 30, t.text, { align: 'center', font: 'bold' });
                cv.text(fit(cv, listing.error, 22, 1400, LIT), 800, mid + 30, 22, t.warn, { literal: true, align: 'center' });
                return;
            }
            if (!list.length) { cv.text('No films or folders here', 800, mid, 28, t.dim, { align: 'center' }); return; }

            const clipTop = 101, top = 107, end = p.y + p.h - 12;
            cursor = Math.min(cursor, list.length - 1);
            scroll.max = Math.max(0, top + list.length * STRIDE - (STRIDE - ROW_H) - end);
            if (!own) {
                // the lit row stays in sight
                const cy = top + cursor * STRIDE;
                if (cy - scroll.y < clipTop) scroll.y = cy - top;
                if (cy + ROW_H - scroll.y > end) scroll.y = cy + ROW_H - end;
            }
            scroll.y = G.clamp(scroll.y, 0, scroll.max);
            const sy = own ? G.smooth('moviesScroll', scroll.y, 22) : scroll.y;
            if (sy !== scroll.y) gliding = true;
            const bottomClip = p.y + p.h - 4;
            cv.clip(p.x, clipTop, p.w, bottomClip - clipTop);
            const playing = now && now.file.path;
            list.forEach((row, i) => {
                const y = top + i * STRIDE - sy;
                if (y + ROW_H < clipTop || y > bottomClip) return;
                const x = 36, w = 1528 - (scroll.max ? 14 : 0);
                const isNow = row.path === playing, lit = !own && i === cursor;
                if (isNow) G.picked(cv, t, x, y, w, ROW_H, 6);
                else cv.roundRect(x, y, w, ROW_H, 6, lit ? withAlpha(t.sel || t.accent, 0.28) : '#ffffff0a');
                if (lit) cv.strokeRoundRect(x, y, w, ROW_H, 6, 2, t.sel || t.accent);
                icon(cv, row.kind, x + 40, y + ROW_H / 2, 14, row.kind === 'film' ? t.text : t.dim);
                let rx = x + w - 20;
                const rs = row.file ? resume[keyOf(row.file)] : null;
                if (row.file) {
                    const sz = bytes(row.file.size);
                    rx -= cv.text(sz, rx, y + 32, 20, t.dim, { literal: true, align: 'right' }) + 24;
                    if (rs && rs.done) { icon(cv, 'check', rx - 10, y + ROW_H / 2, 12, t.dim); rx -= 40; }
                    else if (rs && rs.pos && rs.dur) {
                        const s = clock(rs.pos) + ' / ' + clock(rs.dur);
                        rx -= cv.text(s, rx, y + 32, 20, t.text, { literal: true, align: 'right' }) + 24;
                        // how far: a line along the row's bottom
                        cv.roundRect(x + 76, y + ROW_H - 6, (w - 96), 3, 1.5, withAlpha('#ffffff', 0.12));
                        cv.roundRect(x + 76, y + ROW_H - 6, (w - 96) * G.clamp(rs.pos / rs.dur, 0, 1), 3, 1.5, t.sel || t.accent);
                    }
                } else if (row.sub) rx -= cv.text(row.sub, rx, y + 32, 20, t.dim, { literal: true, align: 'right' }) + 24;
                cv.text(fit(cv, row.name, 24, rx - (x + 76), LIT), x + 76, y + 33, 24, t.text, LIT);
                const ty = Math.max(y, clipTop), th = Math.min(y + ROW_H, bottomClip) - ty;
                if (own && th >= 20) cv.target(x, ty, w, th, () => act(row), 'row:' + row.path, 6);
            });
            cv.noclip();
            if (own && scroll.max) {
                const vis = end - clipTop, bh = Math.max(40, vis * vis / (vis + scroll.max));
                const b = { x: p.x + p.w - 11, y: clipTop + (vis - bh) * sy / scroll.max, w: 6, h: bh };
                cv.roundRect(b.x, b.y, b.w, b.h, 3, withAlpha(t.text, 0.3));
                cv.scroll = { y: clipTop, bar: b };
            }
        }

        function drawPlayer(cv, t) {
            const bottom = G.pageBottom(cv);
            const pl = player, v = pl && pl.video;
            const A = v ? v.dw / v.dh : 16 / 9;
            // the picture as tall as the page, beside the controls (at least 470 wide)
            const vh0 = bottom - 44;
            let vw = Math.min(1060, vh0 * A);
            const px = 24 + vw + 24, pw = 1576 - px;
            const vh = Math.min(vh0, vw / A), vx = 24, vy = 44 + (vh0 - vh) / 2;
            const canVideo = ctx.video.ready();
            const moving = hidesPicture();
            const state = pl ? pl.state : 'idle';
            // the picture
            cv.roundRect(vx, 44, vw, vh0, 8, '#000000');
            const hasFrame = pl && pl.info && v && state !== 'probing';
            if (hasFrame && canVideo && !moving) cv.video(VID, vx, vy, vw, vh, 8);
            const cx = vx + vw / 2, cy = 44 + vh0 / 2;
            const centre = (a, b, col) => {
                cv.text(a, cx, cy + (b ? -6 : 10), 28, col || t.text, { align: 'center', font: 'bold' });
                if (b) cv.text(fit(cv, b, 20, vw - 60, LIT), cx, cy + 30, 20, t.dim, { literal: true, align: 'center' });
            };
            if (!binsDone) centre('Getting FFmpeg ready...');
            else if (!pl) centre('Films cannot be played', framesErr ? 'The frame file: ' + framesErr : 'FFmpeg (bin/ffmpeg) is missing or does not run here');
            else if (!pl.file) { icon(cv, 'film', cx, cy - 30, 34, withAlpha(t.text, 0.4)); cv.text('Choose a film in Files', cx, cy + 40, 24, t.dim, { align: 'center' }); }
            else if (state === 'probing') centre('Opening...');
            else if (state === 'error') centre('Cannot play this film', pl.error || '');
            else if (moving) centre(settings.get('driving') === 'sound' ? 'Sound only while driving' : 'Paused while driving', 'The picture shows when the car stands');
            else if (!canVideo) centre('No picture here', 'Films need the GPU renderer (Settings: Renderer, GPU)');
            else if (!v) { icon(cv, 'film', cx, cy - 20, 30, withAlpha(t.text, 0.4)); cv.text('Sound only', cx, cy + 40, 22, t.dim, { align: 'center' }); }
            // subtitles over the picture's bottom
            const sub = pl && pl.info && !moving ? pl.subtitle() : null;
            if (sub && sub.length) {
                const size = G.clamp(vh * 0.062, 18, 34);
                sub.forEach((line, i) => {
                    const s = fit(cv, line, size, vw - 40, LIT);
                    const ly = vy + vh - 16 - (sub.length - 1 - i) * size * 1.3;
                    const lw = cv.textWidth(s, size, LIT);
                    cv.roundRect(cx - lw / 2 - 10, ly - size * 0.95, lw + 20, size * 1.25, 4, '#000000a6');
                    cv.text(s, cx, ly, size, '#ffffff', { literal: true, align: 'center' });
                });
            }
            // paused / ended: the sign in the middle; the picture tapped plays or pauses
            if (pl && pl.info && (state === 'paused' || state === 'ended') && !moving && canVideo) {
                cv.circle(cx, cy, 44, '#00000099');
                icon(cv, state === 'ended' ? 'replay' : 'play', cx + (state === 'ended' ? 0 : 4), cy, 20, '#ffffff');
            }
            if (own && pl && pl.info) cv.target(vx, 44, vw, vh0, toggle, 'picture', 8);

            // the controls
            const p = G.panel(cv, t, px, 44, pw, 468, '');
            const ix = px + 18, iw = pw - 36;
            const name = now ? now.file.name.replace(/\.[^.]+$/, '') : 'Nothing playing';
            const nameLines = wrap(cv, name, 26, iw, LITB, 2);
            nameLines.forEach((l, i) => cv.text(l, ix, 86 + i * 32, 26, t.text, LITB));
            let y = 86 + nameLines.length * 32 - 6;
            if (pl && pl.info) {
                const parts = [];
                if (v) parts.push(v.w + 'x' + v.h + ' ' + v.codec.toUpperCase() + (v.interlaced ? ' interlaced' : ''), (Math.round(v.fps * 100) / 100) + ' fps');
                parts.push(pl.audioName());
                cv.text(fit(cv, parts.join('  ·  '), 18, iw, LIT), ix, y + 4, 18, t.dim, LIT);
            }
            y += 54;
            // time
            const d = pl && pl.info ? pl.duration : 0;
            const pos = drag !== null ? drag : pl && pl.info ? pl.clock() : 0;
            const tw = cv.text(clock(pos), ix, y, 40, drag !== null ? t.sel || t.accent : t.text, { literal: true, font: 'num' });
            if (d) cv.text(' / ' + clock(d), ix + tw, y, 24, t.dim, LIT);
            if (d && pl.state === 'playing' && pl.late > 0.5) cv.text('slow', ix + iw, y, 20, t.warn, { align: 'right' });
            // seek bar
            y += 20;
            bar = { x: ix, y, w: iw, h: 10 };
            cv.roundRect(ix, y, iw, 10, 5, withAlpha('#ffffff', 0.14));
            if (d) {
                const f = G.clamp(pos / d, 0, 1);
                cv.roundRect(ix, y, Math.max(10, iw * f), 10, 5, t.sel || t.accent);
                cv.circle(ix + iw * f, y + 5, drag !== null ? 13 : 9, '#ffffff');
            }
            // play / pause and around it
            y += 32;
            const bh = Math.min(64, Math.max(52, (p.y + p.h - y - 150) / 1.2));
            const playing = state === 'playing';
            const keys = [
                { k: 'prev', run: () => { if (pl && pl.clock() > 5 && pl.info) pl.seek(0); else step(-1); }, w: 1 },
                { k: 'back', run: () => pl && pl.skip(-30), w: 1 },
                { k: playing ? 'pause' : state === 'ended' ? 'replay' : 'play', run: toggle, w: 1.5, primary: true },
                { k: 'fwd', run: () => pl && pl.skip(30), w: 1 },
                { k: 'next', run: () => step(1), w: 1 },
            ];
            const gap = 10, unit = (iw - gap * (keys.length - 1)) / keys.reduce((a, b) => a + b.w, 0);
            let kx = ix;
            const ready = pl && pl.info;
            keys.forEach((b) => {
                const w = unit * b.w;
                if (G.button(cv, t, kx, y, w, bh, ' ', ready ? b.run : null, { key: 'k:' + b.k.replace('pause', 'play'), primary: b.primary, busy: !ready })) {
                    icon(cv, b.k, kx + w / 2, y + bh / 2, bh * 0.2, ready ? t.text : withAlpha(t.dim, 0.6));
                    if (b.k === 'back' || b.k === 'fwd') cv.text('30', kx + w / 2 + (b.k === 'back' ? 1 : -1) * 0, y + bh - 6, 13, ready ? t.dim : withAlpha(t.dim, 0.5), { align: 'center' });
                }
                kx += w + gap;
            });
            y += bh + 14;
            // sound track, subtitles
            const half = (iw - gap) / 2;
            if (own) {
                const au = pl && pl.info ? pl.info.audio.length : 0;
                G.button(cv, t, ix, y, half, 46, fit(cv, 'Sound: ' + (pl && pl.info ? pl.audioName() : '-'), 18, half - 24, LIT), au > 1 ? () => pl.nextAudio() : null, { key: 'audio', busy: au < 2 });
                const st = pl && pl.info ? (pl.sidecars || []).length + pl.info.subs.filter((s) => s.text).length : 0;
                G.button(cv, t, ix + half + gap, y, half, 46, fit(cv, 'Subtitles: ' + (pl && pl.info ? pl.subsName() : '-'), 18, half - 24, LIT), st ? () => pl.nextSubs() : null, { key: 'subs', busy: !st });
                y += 46 + 12;
                // volume
                const vol = Math.round(Number(settings.get('volume')) || 0);
                const setVol = (dv) => () => { settings.set('volume', G.clamp(vol + dv, 0, 200)); changed(); };
                G.button(cv, t, ix, y, 64, 46, '-', setVol(-10), { key: 'vol-' });
                G.button(cv, t, ix + iw - 64, y, 64, 46, '+', setVol(10), { key: 'vol+' });
                const vx0 = ix + 80, vw0 = iw - 160;
                cv.roundRect(vx0, y + 20, vw0, 6, 3, withAlpha('#ffffff', 0.14));
                cv.roundRect(vx0, y + 20, vw0 * vol / 200, 6, 3, vol > 100 ? t.warn : t.sel || t.accent);
                cv.fillRect(vx0 + vw0 / 2 - 1, y + 14, 2, 18, withAlpha('#ffffff', 0.4));
                cv.text('Volume ' + vol + ' %', vx0 + vw0 / 2, y + 44, 15, t.dim, { align: 'center' });
                y += 46 + 10;
            }
            // what is wrong, if anything
            const note = pl && pl.info ? (lost && pl.state === 'paused' ? 'The car plays another source: Play takes the speakers back' : '') || (soundWords(pl.soundNote) || (pl.state === 'playing' && pl.late > 0.5 ? 'The decoder cannot keep up: a smaller picture size or frame rate helps (Settings)' : '')) : '';
            if (note) {
                const lines = wrap(cv, note, 18, iw, LIT, 2);
                const ny = Math.max(y + 22, p.y + p.h - 18 - (lines.length - 1) * 23);
                lines.forEach((l, i) => cv.text(l, ix, ny + i * 23, 18, t.warn, LIT));
            }
        }

        let drawnV = -1, drawnKey = '';
        async function render(force) {
            const pl = player;
            // what moves by itself: the time, the subtitles, the decoder's state
            const key = page === 1 && pl ? [pl.state, Math.floor(pl.clock()), JSON.stringify(pl.subtitle()), drag, pl.late > 0.5, driving()].join('|') : '';
            if (!force && drawnV === version && drawnKey === key && !gliding) return;
            drawnV = version; drawnKey = key; gliding = false;
            const t = ctx.theme();
            const cv = ctx.canvas(W, H).clear(t.bg);
            own = !!cv.own;
            if (page === 0) drawFiles(cv, t); else drawPlayer(cv, t);
            const playing = pl && pl.state === 'playing';
            G.frame(cv, t, ['Files', 'Player'], page, [playing && page === 0 && { text: 'Playing', color: 'accent' }, driving() && { text: 'Driving' }]);
            await ui.image('MAIN_GFX', cv);
            if (msg && !(/ready/.test(msg))) setTimeout(() => { msg = ''; changed(); }, 4000);
        }

        ctx.loop('MAIN', 4, () => render(false));
        if (ui.isVisible('MAIN')) visible(true); else scanRoots();
        setLabels();
        if (roots.length === 1) open(roots[0].path);
        render(true).catch((e) => log.warn('first render: ' + e));
        // the app closing: where the film was, and the frame file gone
        const bye = () => { try { if (player) { player.stop(); } saveResume(); if (frames) frames.close(); } catch (e) { /* closing */ } };
        process.on('exit', bye);
        // the car's own source back on the speakers (the app ends 0.2 s after this)
        if (ctx.app && ctx.app.on) ctx.app.on('shutdown', () => { if (speakers.wanted) speakers.release(); });
    },
});
