'use strict';
/**
 * dc_media.js - what plays: the song, its artist and album, how far it is, and whether it plays or is paused.
 *
 * Two of the head unit's interfaces, put together:
 *
 *   HmiMediaState (HMI_CID): what iDrive's own media screen shows, for every source.
 *     playerMetadata    two lines with their kinds. With CarPlay they are ARTIST and ALBUM, no title (a G20 330e, Dec 2026)
 *     mainMenuMetadata  the main menu's lines: "Artist - Song" or the song, then the artist; a station's frequency
 *     trackProgress     elapsed and total
 *   MediaPlayer (CarPlayMedia): the phone's player. currentItemMetadata names title, artist, album and the cover's file,
 *     playerState says playing or paused, currentItemTime is in ms.
 *
 * The parts of a new song arrive one by one: a change of song counts once it has stood for a moment (SETTLE_MS), so no
 * half-made pair is shown. Plain Node 8, no I/O.
 */
const { mono } = require('./kit/clock');

const TYPES = { 1: 'ARTIST', 2: 'ALBUM', 3: 'TITLE' };
const KEYS = { 3: 'TITLE', 5: 'ARTIST', 7: 'ALBUM', 16: 'COVER_FILE', 17: 'COVER_FILE' };
const SETTLE_MS = 300, UNSURE_MS = 1500, GONE_MS = 1500;
const MOVING_MS = 2500;              // the time counts on between two reports this long
const STILL_MS = 8000;               // a time that used to move and has stood this long: paused (sources that don't say so)
const PAUSED_MS = 3000;              // a pause this short keeps the song on the cluster

/** Text of a member: control characters out, spaces single; an object's stringValue. */
function text(v) {
    if (v && typeof v === 'object') v = v.stringValue !== undefined ? v.stringValue : v.value;
    if (v === undefined || v === null || typeof v === 'object') return '';
    return String(v).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
}
const same = (a, b) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
/** A line that is only a frequency: '97.3 FM', 'FM 97.3', '1010 kHz'. */
const isFrequency = (s) => /\d/.test(s) && /^(fm|am|dab)?\s*\d{2,4}([.,]\d{1,2})?\s*(mhz|khz|fm|am)?$/i.test(s) && !/^\d+$/.test(s);

/** elapsed and total in seconds, or null. A total over twelve hours is in ms. */
function times(v) {
    if (!v || typeof v !== 'object' || v.hasProgress === false) return null;
    const e = Number(v.elapsed), t = Number(v.total);
    if (!isFinite(e) || !isFinite(t) || t <= 0 || e < 0) return null;
    const k = t > 43200 ? 1000 : 1;
    return { e: Math.min(e, t) / k, t: t / k };
}

/** The phone's player: true playing, false not, null unknown. */
function playingOf(v) {
    if (v && typeof v === 'object') v = v.playerState !== undefined ? v.playerState : v.value;
    if (v === undefined || v === null || v === '') return null;
    const n = Number(v);
    if (isFinite(n)) return n === 1;
    return /PAUSE|STOP|IDLE/i.test(v) ? false : /PLAY/i.test(v) ? true : null;
}

/** The phone's song: { title, artist, album, file }. */
function itemOf(v) {
    const list = Array.isArray(v) ? v : v && Array.isArray(v.metadata) ? v.metadata : Object.keys(v || {}).map((k) => v[k]).filter(Array.isArray)[0] || [];
    const m = {};
    list.forEach((x) => {
        if (!x || typeof x !== 'object') return;
        const k = KEYS[x.key] || String(x.key).toUpperCase(), t = text(x.value);
        if (t && !m[k]) m[k] = t;
    });
    return { title: m.TITLE || '', artist: m.ARTIST || '', album: m.ALBUM || '', file: (m.COVER_FILE || '').replace(/^file:\/\//i, ''), keys: Object.keys(m) };
}

/**
 * The song out of what the two interfaces say: { title, artist, album, radio, phone, sure } or null. phone: it is the
 * phone's player's song. sure: its title is really known (else the artist stands in for it).
 */
function songOf(meta, menu, phone) {
    const M = meta || {}, P = phone || {};
    const kind = (x) => TYPES[x] || String(x === undefined || x === null ? '' : x).toUpperCase();
    const lines = [[text(M.firstLineText), kind(M.firstLineType)], [text(M.secondLineText), kind(M.secondLineType)]].filter((l) => l[0]);
    const typed = (k) => (lines.find((l) => l[1] === k) || [''])[0];
    const loose = lines.filter((l) => l[1] !== 'TITLE' && l[1] !== 'ARTIST' && l[1] !== 'ALBUM').map((l) => l[0]);
    const rows = String(M.threeRowText || '').split(/[\r\n]+/).map(text).filter(Boolean);
    const N = menu ? [text(menu.firstLineText), text(menu.secondLineText), text(menu.thirdLineText)] : ['', '', ''];

    // a radio station: its name (not its frequency), then what it says it plays
    if (/THREE_ROWS/i.test(String(M.uiType || '')) || (!lines.length && rows.length)) {
        const all = rows.concat(loose, lines.map((l) => l[0]), N).filter((s, i, a) => s && a.indexOf(s) === i);
        const station = all.find((s) => !isFrequency(s)) || all[0];
        if (!station) return null;
        return { title: station, artist: all.find((s) => s !== station && !isFrequency(s)) || '', album: '', radio: true, phone: false, sure: true };
    }

    let title = typed('TITLE'), artist = typed('ARTIST');
    const album = typed('ALBUM');
    if (!title && loose.length) title = loose.shift();
    if (!artist && loose.length) artist = loose.shift();
    if (!title && !artist && !album && P.playing !== true) return null;
    // the phone's song, when the lines are about it or it is what plays
    const ours = !!P.title && (title ? same(title, P.title) : same(artist, P.artist) || same(album, P.album) || P.playing === true);
    if (ours) return { title: P.title, artist: artist || P.artist, album: album || P.album, radio: false, phone: true, sure: true };
    if (!title && artist) {
        if (N[0].toLowerCase().indexOf(artist.toLowerCase() + ' - ') === 0) title = N[0].slice(artist.length + 3);
        else if (same(N[1], artist) && !same(N[0], artist) && !same(N[0], album)) title = N[0];
    }
    if (title) return { title, artist, album, radio: false, phone: false, sure: true };
    if (!artist && !album) return null;
    return { title: artist || album, artist: artist ? album : '', album, radio: false, phone: false, sure: false };
}

const keyOf = (s) => (s ? (s.title + '|' + (s.radio ? '' : s.artist)).toLowerCase() : '');

class Media {
    /** onSong({ key, group, radio, file } or null): another song, for its cover. */
    constructor(log, onSong) {
        this.log = log; this.onSong = onSong || (() => {});
        this.meta = null; this.menu = null;
        this.phone = { title: '', artist: '', album: '', file: '', playing: null, stateAt: 0 };
        this.time = { e: 0, t: 0, at: 0 }; this.phoneTime = { e: 0, t: 0, at: 0 };
        this.moved = 0; this.moves = 0;            // when the time last moved, and how often it has
        this.song = null; this.next = null; this.stillAt = 0;
        this.seen = {};
    }

    /** One line in the log for the first value of each kind (its shape, never a name). */
    _once(k, t) { if (!this.seen[k]) { this.seen[k] = true; this.log.info('media ' + k + ': ' + t); } }

    feed(kind, v) {
        if (v === undefined || v === null) return;
        const t = mono(), P = this.phone;
        if (typeof v === 'object' && v.sink !== undefined && v.sink !== 0 && v.sink !== 'FRONT') return;
        if (kind === 'meta') {
            this.meta = v;
            this._once('lines', [v.uiType, v.firstLineType, v.secondLineType].join(', '));
        } else if (kind === 'menu') {
            this.menu = v;
            this._once('menu', [v.firstLineText, v.secondLineText, v.thirdLineText].filter((x) => text(x)).length + ' lines');
        } else if (kind === 'progress' || kind === 'time') {
            const own = kind === 'time' ? this.phoneTime : this.time, n = times(v);
            this._once(kind, n ? Math.round(n.t) + ' s long' : 'none');
            if (!n) { own.t = 0; return; }
            if (own.at && Math.abs(n.e - own.e) > 0.05) { this.moved = t; this.moves++; }
            own.e = n.e; own.t = n.t; own.at = t;
        } else if (kind === 'item') {
            const x = itemOf(v);
            P.title = x.title; P.artist = x.artist; P.album = x.album; P.file = x.file;
            if (x.keys.length) this._once('phone', x.keys.join(', '));
        } else if (kind === 'state') {
            const on = playingOf(v);
            this._once('state ' + String(JSON.stringify(v)).slice(0, 60), 'read as ' + (on === null ? 'unknown' : on ? 'playing' : 'not playing'));
            if (on !== P.playing) { P.playing = on; P.stateAt = t; }
        }
        this._settle(t);
    }

    /** The phone's player is gone (the phone disconnected). */
    phoneGone() {
        const P = this.phone;
        P.title = P.artist = P.album = P.file = ''; P.playing = null; P.stateAt = mono();
        this.phoneTime.t = 0;
    }

    _settle(t) {
        const s = songOf(this.meta, this.menu, this.phone), key = keyOf(s), cur = this.song;
        if (key === keyOf(cur)) {
            this.next = null;
            if (s) { this.song = s; this._cover(); }
            return;
        }
        if (!this.next || this.next.key !== key) this.next = { key, at: t };
        const wait = !s ? GONE_MS : !s.sure ? UNSURE_MS : cur ? SETTLE_MS : 0;
        if (t - this.next.at < wait) return;
        // the old song's time doesn't count for the new one
        if (cur) [this.time, this.phoneTime].forEach((x) => { if (x.at < this.next.at) { x.e = 0; x.t = 0; } });
        if (!cur || !s || cur.phone !== s.phone || cur.radio !== s.radio) this.moves = 0;
        this.song = s; this.next = null;
        this._cover();
    }

    _cover() {
        const s = this.song;
        this.onSong(s ? { key: keyOf(s), group: (s.radio ? 'radio ' + s.title : s.album || keyOf(s)).toLowerCase(), radio: s.radio, file: s.phone ? this.phone.file : '' } : null);
    }

    _playing(t) {
        const P = this.phone;
        if (this.song.phone && P.playing !== null) return P.playing || (this.moved > P.stateAt + 1500 && t - this.moved < PAUSED_MS);
        const x = this._time();
        if (x.t > 0 && this.moves >= 2) return t - this.moved < STILL_MS;
        return true;                           // a source that never said how far it is (radio), or not yet
    }

    /** The time to show: iDrive's own, else the phone's. */
    _time() { return this.time.t > 0 || !(this.song && this.song.phone) ? this.time : this.phoneTime; }

    /** What plays now: { title, artist, album, radio, elapsed, total } (seconds; elapsed null, total 0: unknown), or null when
     *  nothing does or it has been paused for a moment. */
    now() {
        const t = mono();
        this._settle(t);
        const s = this.song;
        if (!s) { this.stillAt = 0; this.wasOn = false; return null; }
        if (this._playing(t)) { this.stillAt = 0; this.wasOn = true; }
        else {
            if (!this.stillAt) this.stillAt = t;
            if (!this.wasOn || t - this.stillAt >= PAUSED_MS) { this.wasOn = false; return null; }
        }
        const x = this._time(), run = this.stillAt || t - this.moved >= MOVING_MS ? 0 : (t - x.at) / 1000;
        return { title: s.title, artist: s.artist, album: s.album, radio: s.radio, elapsed: x.t > 0 ? Math.min(x.t, x.e + run) : null, total: x.t };
    }
}

module.exports = { Media, songOf, itemOf, playingOf, times };
