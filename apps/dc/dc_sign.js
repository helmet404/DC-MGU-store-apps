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
 *
 *   const sign = new LimitSign(log);
 *   extra[IFACE] = { [EVENT]: (v) => sign.feed(v) };
 *   sign.now()  ->  { shown: 45, unit: 'mph' } or null (none, lifted, or nothing for STALE_MS)
 *   paintSign(w, h, cur, fonts) -> w x h RGBA: a US sign (white, black frame, SPEED LIMIT) in mph, a round one in km/h
 *
 * Text comes from dc_text.js (the theme's own baked fonts). Plain Node 8.
 */
const { Surface, cell } = require('./dc_text');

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
    if (cls === null || cls <= 0 || cls === 29 || cls > 30 || wd === 2) return null;
    const unit = u === 1 || /MPH|MILE/i.test(String(uRaw)) ? 'mph' : u === 0 || /KM/i.test(String(uRaw)) ? 'kmh' : null;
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
        this.at = Date.now();
        if (this.n <= LOG_RAW) this.log.info('speed limit event ' + this.n + ': ' + String(JSON.stringify(v)).slice(0, 300));
        const d = decode(v);
        const key = d ? d.shown + ' ' + d.unit : 'none';
        if (key !== this.key) {
            this.log.info('speed limit: ' + key + ' (class ' + (v && v.presentClassLimitSpeed) + ', unit ' +
                (v && v.unitOfMeasurementSpeedLimit) + ', withdrawal ' + (v && v.presentWithdrawalLimitSpeed) + ')');
            this.key = key;
        }
        this.cur = d;
    }

    /** The sign to show now, or null. */
    now(t) {
        if (!this.cur || (t || Date.now()) - this.at > STALE_MS) return null;
        return this.cur;
    }
}

function sdRoundRect(px, py, cx, cy, hw, hh, r) {
    const qx = Math.abs(px - cx) - hw + r, qy = Math.abs(py - cy) - hh + r;
    return Math.min(Math.max(qx, qy), 0) + Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) - r;
}

const WHITE = [255, 255, 255, 255], BLACK = [12, 12, 12, 255], RED = [214, 20, 28, 255], SHADE = [0, 0, 0, 150];

/**
 * The sign, w x h RGBA (transparent round it); cur null: all clear. fonts: { num, word } for the US sign,
 * { round, num3 } (three digits) for the round one, all dc_sign_* names from the theme's fonts.
 */
function paintSign(w, h, cur, fonts) {
    const s = new Surface(w, h);
    if (!cur) return s.buf;
    const fill = (sd, c) => {
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) s.put(x, y, c, Math.max(0, Math.min(1, 0.5 - sd(x + 0.5, y + 0.5))));
    };
    const txt = String(cur.shown);
    if (cur.unit === 'mph') {
        // portrait, as the real sign: a soft shadow, white face, black frame inset, SPEED / LIMIT, the number
        const sw = Math.min(w - 6, Math.round((h - 6) * 0.8)), sh = Math.round(sw / 0.8);
        const cx = w / 2, cy = h / 2 - 1, hw = sw / 2, hh = sh / 2, r = sw * 0.09;
        fill((x, y) => sdRoundRect(x, y, cx + 1.5, cy + 2.5, hw, hh, r) - 1.5, SHADE);
        fill((x, y) => sdRoundRect(x, y, cx, cy, hw, hh, r), WHITE);
        const bw = Math.max(2, Math.round(sw * 0.035)), inset = Math.max(3, Math.round(sw * 0.05));
        fill((x, y) => Math.abs(sdRoundRect(x, y, cx, cy, hw - inset, hh - inset, r * 0.7) + bw / 2) - bw / 2, BLACK);
        const wordH = cell(fonts.word).h, numH = cell(fonts.num).h;
        const top = Math.round(cy - hh + inset + bw + sh * 0.04), bx = Math.round(cx - hw), bw2 = Math.round(sw);
        s.text('SPEED', bx, top, { font: fonts.word, color: BLACK, align: 'center', w: bw2 });
        s.text('LIMIT', bx, top + Math.round(wordH * 0.92), { font: fonts.word, color: BLACK, align: 'center', w: bw2 });
        const nTop = Math.round(top + wordH * 1.92 + (cy + hh - inset - bw - (top + wordH * 1.92) - numH) / 2);
        s.text(txt, bx, nTop, { font: fonts.num, color: BLACK, align: 'center', w: bw2 });
    } else {
        // round: white disc, red ring, the number in black
        const R = Math.min(w, h) / 2 - 3, cx = w / 2, cy = h / 2, ring = R * 0.19;
        fill((x, y) => Math.hypot(x - cx - 1.5, y - cy - 2.5) - R - 1.5, SHADE);
        fill((x, y) => Math.hypot(x - cx, y - cy) - R, RED);
        fill((x, y) => Math.hypot(x - cx, y - cy) - (R - ring), WHITE);
        const font = txt.length > 2 ? fonts.num3 || fonts.round || fonts.num : fonts.round || fonts.num;
        s.text(txt, 0, Math.round(cy - cell(font).h / 2), { font, color: BLACK, align: 'center', w });
    }
    return s.buf;
}

module.exports = { LimitSign, decode, paintSign, IFACE, EVENT, STALE_MS };
