'use strict';
/**
 * dc_sign.js - the speed limit the car's own cluster shows (Speed Limit Info), read and drawn as a road sign.
 *
 * The signal (from other owners' public apps; not yet seen on one of our cars): the SOME/IP EVENT
 * de.bmw.dass.TrafficSignRecognition / TrafficSignRecognition (about twice a second; app.json "_broadcasts", no getter).
 * Its members are plain UInt8s:
 *   presentClassLimitSpeed       the limit in steps of 5 in the sign's unit (6 = 30, 10 = 50, 1..28 and 30 = 5..150);
 *                                0 the limit lifted, 29 a chime request (not a speed), 254 none, 255 unfilled
 *   unitOfMeasurementSpeedLimit  0 km/h, 1 mph, 2 none, 3 invalid
 *   presentWithdrawalLimitSpeed  1 a limit, 2 lifted
 * The limit lifted is only believed when both say so (class 0 and withdrawal 2). A withdrawal of one limit (class 4: the end
 * of a 20) or a record of zeros shows no sign: the national speed limit sign there could name 60 in a 30.
 *
 *   const sign = new LimitSign(log);
 *   extra[IFACE] = { [EVENT]: (v) => sign.feed(v) };
 *   sign.now()  ->  { shown: 45, unit: 'mph' }, { shown: 0, unit, end: true } (the limit lifted), or null (none, or
 *                   nothing for STALE_MS)
 *   paintSign(w, h, cur, fonts, style) -> w x h RGBA in the style the setting picks: 'uk' (the default), 'europe', 'us',
 *                   'canada' (see paintSign)
 *
 * Text comes from dc_text.js (the theme's own baked fonts). Plain Node 8.
 */
const { Surface, cell } = require('./dc_text');
const { mono } = require('./kit/clock');

const IFACE = 'de.bmw.dass.TrafficSignRecognition';
const EVENT = 'TrafficSignRecognition';
const STALE_MS = 6000;           // the event comes about twice a second: a sign with nothing for this long goes away
const LOG_RAW = 5;               // the first few events are logged whole (the first car test checks the decoding)

const isNum = (x) => typeof x === 'number' && isFinite(x);
const numOf = (x) => (isNum(x) ? x : typeof x === 'string' && /^\s*\d+\s*$/.test(x) ? Number(x) : null);

/** The event -> { shown, unit } or null. Pure. */
function decode(v) {
    if (!v || typeof v !== 'object') return null;
    const cls = numOf(v.presentClassLimitSpeed);
    const wd = numOf(v.presentWithdrawalLimitSpeed);
    const uRaw = v.unitOfMeasurementSpeedLimit, u = numOf(uRaw);
    const unit = u === 1 || /MPH|MILE/i.test(String(uRaw)) ? 'mph' : u === 0 || /KM/i.test(String(uRaw)) ? 'kmh' : null;
    // all limits lifted: the UK's national speed limit sign, if the unit is known
    if (cls === 0 && wd === 2 && unit) return { shown: 0, unit, end: true };
    if (cls === null || cls <= 0 || cls === 29 || cls > 30 || wd === 2) return null;
    return unit ? { shown: cls * 5, unit } : null;
}

class LimitSign {
    constructor(log) {
        this.log = log || { info() {} };
        this.cur = null;
        this.at = 0;
        this.n = 0;
        this.key = '';
    }

    feed(v) {
        this.n++;
        this.at = mono();
        if (this.n <= LOG_RAW) this.log.info('speed limit event ' + this.n + ': ' + String(JSON.stringify(v)).slice(0, 300));
        const d = decode(v);
        const key = d ? (d.end ? 'lifted' : d.shown) + ' ' + d.unit : 'none';
        if (key !== this.key) {
            this.log.info('speed limit: ' + key + ' (class ' + (v && v.presentClassLimitSpeed) + ', unit ' +
                (v && v.unitOfMeasurementSpeedLimit) + ', withdrawal ' + (v && v.presentWithdrawalLimitSpeed) + ')');
            this.key = key;
        }
        this.cur = d;
    }

    /** The sign to show now, or null. */
    now(t) {
        if (!this.cur || (t || mono()) - this.at > STALE_MS) return null;
        return this.cur;
    }
}

function sdRoundRect(px, py, cx, cy, hw, hh, r) {
    const qx = Math.abs(px - cx) - hw + r, qy = Math.abs(py - cy) - hh + r;
    return Math.min(Math.max(qx, qy), 0) + Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) - r;
}

const WHITE = [255, 255, 255, 255], BLACK = [12, 12, 12, 255], RED = [214, 20, 28, 255], GREY = [120, 124, 130, 255], SHADE = [0, 0, 0, 150];

/** The sign styles (setting "Speed limit sign"). */
const STYLES = ['uk', 'europe', 'us', 'canada'];

/**
 * The sign, w x h RGBA (transparent round it); cur null: nothing. fonts: { num, word } for the rectangular signs,
 * { round } for the round one, { num3 } for three digits on either, all dc_sign_* names from the theme's fonts. style:
 *   uk      the round sign (red ring, white disc, the number in black, no unit), mph or km/h; the limit lifted: the
 *           national speed limit sign (white disc, a black bar from top right to bottom left)
 *   europe  the same round sign; the limit lifted: the end of all restrictions (white disc, thin black stripes across)
 *   us      the SPEED LIMIT sign (white, black frame) in mph, the round one in km/h; nothing when the limit is lifted
 *   canada  the MAXIMUM sign (white, black frame, km/h under the number in km/h); nothing when the limit is lifted
 */
function paintSign(w, h, cur, fonts, style) {
    const s = new Surface(w, h);
    const st = STYLES.indexOf(style) >= 0 ? style : 'uk';
    const round = st === 'uk' || st === 'europe';
    if (!cur || (cur.end && !round)) return s.buf;
    const fill = (sd, c) => {
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) s.put(x, y, c, Math.max(0, Math.min(1, 0.5 - sd(x + 0.5, y + 0.5))));
    };
    const txt = String(cur.shown);
    // a round sign: in a portrait box it sits at the box's top
    const R = Math.min(w, h) / 2 - 3, cx = w / 2, cy = Math.min(h / 2, R + 4);
    const disc = (x, y) => Math.hypot(x - cx, y - cy);
    if (cur.end) {
        const rim = Math.max(1.5, R * 0.05), k = Math.SQRT1_2;
        fill((x, y) => disc(x - 1.5, y - 2.5) - R - 1.5, SHADE);
        fill((x, y) => disc(x, y) - R, st === 'uk' ? BLACK : GREY);
        fill((x, y) => disc(x, y) - (R - rim), WHITE);
        if (st === 'uk') {
            // the national speed limit: one broad bar
            fill((x, y) => Math.max(Math.abs(((x - cx) + (y - cy)) * k) - R * 0.17, disc(x, y) - (R - rim)), BLACK);
        } else {
            // the end of all restrictions: five thin stripes
            const gap = R * 0.2;
            fill((x, y) => {
                const u = ((x - cx) + (y - cy)) * k;
                return Math.max(Math.abs(u - Math.round(u / gap) * gap) - R * 0.035, Math.abs(u) - gap * 2.2, disc(x, y) - (R - rim * 2.5));
            }, BLACK);
        }
        return s.buf;
    }
    if (st === 'us' && cur.unit === 'mph' || st === 'canada') {
        // portrait, as the real sign: a soft shadow, white face, black frame inset, the words, the number
        const words = st === 'canada' ? ['MAXIMUM'] : ['SPEED', 'LIMIT'];
        const under = st === 'canada' && cur.unit === 'kmh' ? 'km/h' : '';
        const sw = Math.min(w - 6, Math.round((h - 6) * 0.8)), sh = Math.round(sw / 0.8);
        const ccy = h / 2 - 1, hw = sw / 2, hh = sh / 2, r = sw * 0.09;
        fill((x, y) => sdRoundRect(x, y, cx + 1.5, ccy + 2.5, hw, hh, r) - 1.5, SHADE);
        fill((x, y) => sdRoundRect(x, y, cx, ccy, hw, hh, r), WHITE);
        const bw = Math.max(2, Math.round(sw * 0.035)), inset = Math.max(3, Math.round(sw * 0.05));
        fill((x, y) => Math.abs(sdRoundRect(x, y, cx, ccy, hw - inset, hh - inset, r * 0.7) + bw / 2) - bw / 2, BLACK);
        const num = txt.length > 2 && fonts.num3 || fonts.num;              // three digits (Canada's 100) in a narrower font
        const wordH = cell(fonts.word).h, numH = cell(num).h;
        const top = Math.round(ccy - hh + inset + bw + sh * 0.04), bx = Math.round(cx - hw), bw2 = Math.round(sw);
        words.forEach((wd, i) => s.text(wd, bx, top + Math.round(wordH * 0.92 * i), { font: fonts.word, color: BLACK, align: 'center', w: bw2 }));
        const below = under ? wordH : 0;
        const textTop = top + wordH * (0.92 * (words.length - 1) + 1);
        const nTop = Math.round(textTop + (ccy + hh - inset - bw - below - textTop - numH) / 2);
        s.text(txt, bx, nTop, { font: num, color: BLACK, align: 'center', w: bw2 });
        if (under) s.text(under, bx, nTop + numH, { font: fonts.word, color: BLACK, align: 'center', w: bw2 });
        return s.buf;
    }
    // round: white disc, red ring, the number in black
    const ring = R * 0.2;
    fill((x, y) => disc(x - 1.5, y - 2.5) - R - 1.5, SHADE);
    fill((x, y) => disc(x, y) - R, RED);
    fill((x, y) => disc(x, y) - (R - ring), WHITE);
    const font = txt.length > 2 ? fonts.num3 || fonts.round || fonts.num : fonts.round || fonts.num;
    s.text(txt, 0, Math.round(cy - cell(font).h / 2), { font, color: BLACK, align: 'center', w });
    return s.buf;
}

module.exports = { LimitSign, decode, paintSign, STYLES, IFACE, EVENT, STALE_MS };
