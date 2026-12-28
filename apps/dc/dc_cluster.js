'use strict';
/**
 * DC on the instrument cluster: eight cluster-render layers on one connection (the service draws 8 per connection).
 *
 *   effect  plate    1920x720  the backdrop (dc_shaders.js plate), the map's window cut while the map shows
 *   effect  rev      the rev bar's lit part, moved up to 30 times a second
 *   effect  gauges   the two gauge bars
 *   effect  bottom   the fuel bar and the tyre car
 *   image   top      the rev bar's numbers, "RPM x 1000"
 *   image   right    speed, its unit, the big gear, the gauge labels and values
 *   image   left     now playing (while the map is off) and the drive mode badge's flag and name
 *   image   bottom   range, E / F, coolant and outside temperature, their icons
 *
 * Text is drawn per slot: each readout owns a rectangle of its layer, is drawn again only when its text changes, and only
 * that rectangle is sent (ClusterRender.pixels with a dirty rect). The image layers together take about 6.7 MB of the
 * service's 16 MiB of pixel memory, which every app on the car shares.
 *
 * The BC button on the left stalk cycles the gauge panel: boost and oil temperature, water temperature and oil pressure,
 * then boost, torque and power (three thinner rows; of the engine and the electric motor together). The stock cluster still
 * takes its own BC step under us; an app can't stop that.
 *
 * The cruise control or speed limiter shows in the frame's upper part, as BMW's own cluster shows it: its kind, its set
 * speed, green while engaged, grey on standby, amber when overridden. The setting "Custom cluster theme" off drops every
 * layer and lets go of the map: BMW's own cluster comes back, and the center screen stays.
 *
 * BMW's warnings (a speed camera, a check control message) take the cluster for themselves: the KOMBI locks its slots and
 * shows its own cluster while they last, over every app. cluster-render puts the theme back the moment it lets go; nothing
 * an app does can draw over them (cluster-render README "Arbitration": Warnings). Each change is logged ('cluster: ...').
 *
 * A plug-in hybrid (setting "Plug-in hybrid", on for a 330e) also shows its battery charge and electric range in the bottom
 * row, and "eDRIVE" under the rev bar while the engine is off. The car's speed limit (Speed Limit Info) shows as a road sign
 * at the map's top left, in the style the setting "Speed limit sign" picks (UK, Europe, US, Canada; dc_sign.js).
 *
 * Now playing: with the map up, a card at its bottom left (its album cover, title, artist, progress); with the map off,
 * large in the map's place. The cover is the file the head unit writes for its own screen (dc_cover.js); without one, a tile
 * made from the album's name (dc_art.js). While nothing plays, or it is paused, the drive mode badge takes the card's place.
 *
 * Waze's map (robertnisipeanu's waze-on-cluster, shared/waze.js): with "Show Waze map" on, this connection asks cluster-render
 * to host the map in the left window (op "host"); the map is then drawn just under the plate, whose window turns see-through
 * once Waze reports the map showing. With the setting off the map is hidden (a hidden host: Waze sends no frames while we
 * cover the cluster) and now playing takes the window. waze-on-cluster gives up on a host it once couldn't use and stays on
 * BMW's own map slot, in the middle, until the host changes (its map_feed.cpp fall_back): a phone that reconnects can end
 * up there, so _mapWatch lets go and hosts again.
 *
 * Every timer and callback runs inside guard(): on the car an uncaught exception exits the app, and a second unexpected
 * exit uninstalls it.
 */
const os = require('os');
const { ClusterRender, DEFAULT_PATH } = require('./cluster_render_client');
const Waze = require('./waze');
const DcData = require('./dc_data');
const G = require('./dc_geometry');
const SH = require('./dc_shaders');
const T = require('./dc_text');
const { paintSign } = require('./dc_sign');
const { paintArt, artKey } = require('./dc_art');
const { mono } = require('./kit/clock');
/** The Mac bench's fake cluster-render (bench/server.js sets it; the variable keeps the bench's name). Never set on the car. */
const BENCH_SOCKET = process.env.HUD_CLUSTER_SOCKET;

const isNum = (v) => typeof v === 'number' && isFinite(v);
const TACH_MS = 33, TICK_MS = 100, STATUS_MS = 5000;
const FLASH_MS = 120;                 // the shift flash's on / off time
const REHOST_MS = [3000, 10000, 30000, 60000];   // Waze's map beside our window this long: host it again (1st, 2nd .. try)
const REHOST_GAP_MS = 1500;           // between letting go and hosting again, so Waze sees both
const REFUSED_MS = [2000, 3000, 5000, 5000, 10000, 10000, 20000, 30000, 60000, 300000];   // cluster-render refused a layer (its pixel memory full): asked again after
const SPEED_STICK = 0.65;             // the shown speed moves on once the real one is this far from it, so it doesn't flicker at x.5

const WHITE = [246, 248, 252, 255];
const SOFT = [200, 225, 250, 255];
const TYRE_SLACK = 0.1;      // bar under the car's target before a tyre turns red
const TYRE_FALLBACK = 2.0;   // bar: the red line until the car has sent its targets
const BLUE = [110, 195, 255, 255];
const LABEL_BLUE = [60, 170, 255, 255];
const RED = [255, 60, 70, 255];
const GREY = [150, 165, 185, 255];
const EV_GREEN = [90, 235, 170, 255];
const AMBER = [255, 176, 40, 255];
const CRUISE_LOOK = { active: [80, 230, 120, 255], standby: [150, 165, 185, 255], override: AMBER, critical: RED };
const CRUISE_NAME = { cruise: 'CRUISE', acc: 'ACC', limiter: 'LIMITER' };
/** The speed limit sign's fonts (assets/fonts, baked by tools/bake_fonts.py dc). */
const SIGN_FONTS = { num: 'dc_sign_num', word: 'dc_sign_word', round: 'dc_sign_round', num3: 'dc_sign_num3' };

/** Every font the theme draws with: read before anything goes on the cluster. */
const FONTS = ['dc_speed', 'dc_unit', 'dc_gear', 'dc_scale', 'dc_big', 'dc_small', 'dc_val', 'dc_lab', 'dc_mode', 'dc_np_title', 'dc_np_small', 'dc_np_mini']
    .concat(Object.keys(SIGN_FONTS).map((k) => SIGN_FONTS[k]));

/** The client, with the one answer it leaves out: this app is kept off the cluster until the next ignition cycle. */
class Service extends ClusterRender {
    _event(ev) {
        if (ev && ev.ev === 'quarantine') this.emit('quarantine', String(ev.reason || ''));
        super._event(ev);
    }
}

/** The gauge views the BC button steps through (rows: _row's ids; three: the three-row layout). */
const VIEWS = [
    { name: 'boost / oil', rows: ['boost', 'oil'] },
    { name: 'water / oil pressure', rows: ['coolant', 'oilP'] },
    { name: 'boost / torque / power', rows: ['boost', 'torque', 'power'], three: true },
];

class DcCluster {
    constructor(ctx) {
        this.ctx = ctx;
        this.log = ctx.log;
        this.settings = ctx.settings;
        this.cfg = (ctx.spec && ctx.spec.config) || {};
        this.view = 0;
        this.layers = null;            // { plate, rev, gauges, bottom, top, right, left, bot } refs while built
        this.surfaces = {};            // name -> { s: Surface, box, ref }
        this.slots = {};               // slot key -> last drawn text (a string), so only changes are drawn
        this.uni = {};                 // uniform key -> last sent value string
        this.layerStates = {};
        this.started = false;
        this.besideAt = 0; this.rehosts = 0; this.rehostAt = 0; this.nudge = 0;    // _mapWatch
        this.data = new DcData(ctx, {
            onBc: () => this.guard('bc', () => this.nextView('BC button')),
            onState: () => this.guard('vehicle state', () => this._vehicleState()),
        });
        this.waze = new Waze(this.cfg.waze, this.log, () => this.guard('waze', () => this._mapState()));
        this.refused = {}; this.refusals = 0; this.retryAt = 0;     // layers cluster-render wouldn't make, and when to ask again
        this.trouble = null;                                        // why nothing can be drawn, for the page
        this.cr = new Service(ctx.spec.id, BENCH_SOCKET || this.cfg.socketPath || DEFAULT_PATH);
        this.cr.on('ready', () => this.guard('ready', () => { this.trouble = null; this.refusals = 0; this.log.info('cluster-render ready (backend ' + this.cr.backend + '), ' + upText()); this._build(); }));
        this.cr.on('quarantine', (reason) => this.guard('quarantine', () => {
            const t = 'Kept off the cluster by cluster-render until the next ignition cycle' + (reason ? ' (' + reason + ')' : '');
            if (t !== this.trouble) this.log.warn(t);
            this.trouble = t;
        }));
        this.cr.on('disconnected', () => this.guard('disconnected', () => { this.log.warn('cluster-render went away; the client reconnects'); }));
        this.cr.on('layer', (ref, state, reason) => this.guard('layer', () => {
            const old = this.layerStates[ref];
            this.layerStates[ref] = state;
            if (old !== state && (state === 'error' || state === 'waiting' || state === 'suspended'))
                this.log.warn('layer ' + this._nameOf(ref) + ' ' + state + (reason ? ': ' + reason : ''));
            if (old !== state && state === 'shown') this._shown();
        }));
        this.cr.on('target', (name, state, holder, reason) => this.guard('target', () => {
            const t = name + ' ' + state + (holder ? ' (' + holder + ')' : '') + (reason ? ': ' + reason : '');
            if (t !== this.targetText) { this.targetText = t; this.log.info('cluster: ' + t); }
        }));
        this.cr.on('refused', (op, ref, reason) => this.guard('refused', () => {
            this.log.warn('cluster-render refused ' + op + ' ' + this._nameOf(ref) + ': ' + reason);
            if (op === 'layer') this._refused(ref);
        }));
        this.cr.on('hosting', (target, into, state, reason) => this.guard('hosting', () => {
            this.hosting = state === 'live' ? null : state + (reason ? ' (' + reason + ')' : '');
            this.waze.note(this.hosting ? 'Map: ' + this.hosting : null);
        }));
        this.settings.onChange((key) => this.guard('setting ' + key, () => this._setting(key)));
    }

    /** Runs fn; an exception is logged and swallowed (the app must never exit by surprise on the car). */
    guard(what, fn) {
        try { return fn(); } catch (e) { this.log.error(what + ': ' + (e && e.stack || e)); return undefined; }
    }

    start() {
        if (this.started) return;
        this.started = true;
        this.log.info('DC: connecting to cluster-render, ' + upText());
        this.onSince = { t: mono(), what: 'DC started' };       // what the time to the first picture is counted from (_shown)
        this.data.start();
        this.waze.start();
        this.cr.connect();
        this.tachTimer = setInterval(() => this.guard('tach', () => this._tach()), TACH_MS);
        this.tickTimer = setInterval(() => this.guard('tick', () => this._tick()), TICK_MS);
        this.statusTimer = setInterval(() => this.guard('status', () => this._wants()), STATUS_MS);
        this._mapState();
        setImmediate(() => { try { FONTS.forEach((f) => T.font(f)); } catch (e) { /* _build says so */ } });   // read by the time they are needed
    }

    stop() {
        clearInterval(this.tachTimer); clearInterval(this.tickTimer); clearInterval(this.statusTimer);
        this.waze.stop();
        this.data.stop();
        this.cr.close();
        this.started = false;
    }

    /* ---------------------------------------------------------------- the BC view */

    nextView(why) {
        this.view = (this.view + 1) % VIEWS.length;
        const next = VIEWS[this.view];
        this.log.info('gauges: ' + next.name + ' (' + why + ')');
        this._wants();
        this._tick();
    }

    viewName() { return VIEWS[this.view].name; }

    /** Tell dc_data what to ask the engine and motor units for: only what is on screen, nothing while the theme isn't. */
    _wants() {
        const rows = this.layers ? VIEWS[this.view].rows : [];
        this.data.wants.boost = rows.indexOf('boost') >= 0;
        this.data.wants.oilP = rows.indexOf('oilP') >= 0;
        this.data.wants.power = rows.indexOf('power') >= 0;
    }

    /* ---------------------------------------------------------------- units */

    _us(kind) {
        const own = kind === 'temp' ? this.settings.get('tempUnits') : kind === 'pressure' ? this.settings.get('pressureUnits') : null;
        if (own === 'c' || own === 'bar') return false;
        if (own === 'f' || own === 'psi') return true;
        return this.settings.get('units') !== 'metric';
    }
    _speed(kmh) { return this._us('speed') ? kmh * 0.621371 : kmh; }
    _dist(km) { return this._us('speed') ? km * 0.621371 : km; }
    _temp(c) { return this._us('temp') ? c * 9 / 5 + 32 : c; }
    _press(bar) { return this._us('pressure') ? bar * 14.5038 : bar; }
    _tempUnit() { return this._us('temp') ? '°F' : '°C'; }

    /** One gauge row's label, value text, unit, fill 0..1 (-1 none) and warning flag. */
    _row(id, s) {
        const P = this._us('pressure');
        const frac = (v, lo, hi) => (isNum(v) ? Math.max(0, Math.min(1, (v - lo) / (hi - lo))) : -1);
        const warnAt = (k) => { const v = Number(this.settings.get(k)); return v > 0 ? v : null; };
        switch (id) {
            case 'boost': {
                const v = s.boost, w = warnAt('warnBoost');
                return { label: 'BOOST', value: isNum(v) ? this._press(Math.max(0, v)).toFixed(P ? 1 : 2) : '--', unit: P ? 'psi' : 'bar',
                    frac: frac(v, 0, this._gauge('boostBar', 1.6)), warn: isNum(v) && w !== null && v >= w };
            }
            case 'oil': {
                const v = s.oil, w = warnAt('warnOil');
                return { label: 'OIL TEMP', value: isNum(v) ? String(Math.round(this._temp(v))) : '--', unit: this._tempUnit(),
                    frac: frac(v, 50, 150), warn: isNum(v) && w !== null && v >= w };
            }
            case 'coolant': {
                const v = s.coolant, w = warnAt('warnCoolant');
                return { label: 'WATER TEMP', value: isNum(v) ? String(Math.round(this._temp(v))) : '--', unit: this._tempUnit(),
                    frac: frac(v, 50, 130), warn: isNum(v) && w !== null && v >= w };
            }
            case 'oilP': {
                const v = s.oilP;
                // low oil pressure with the engine running is the warning that matters
                return { label: 'OIL PRESS', value: isNum(v) ? this._press(v).toFixed(P ? 0 : 1) : '--', unit: P ? 'psi' : 'bar',
                    frac: frac(v, 0, 6), warn: isNum(v) && isNum(s.rpm) && s.rpm > 500 && v < 0.8 };
            }
            case 'torque': {
                const v = s.driveNm, lb = this.settings.get('torqueUnits') === 'lbft', max = this._gauge('torqueNm', 450);
                return { label: 'TORQUE', value: isNum(v) ? String(Math.round(lb ? v * 0.737562 : v)) : '--', unit: lb ? 'lb-ft' : 'Nm',
                    frac: frac(v, 0, max), warn: false };
            }
            case 'power': {
                const v = s.powerKw, kw = this.settings.get('powerUnits') === 'kw', max = this._gauge('powerKw', 220);
                return { label: 'POWER', value: isNum(v) ? String(Math.round(kw ? v : v * 1.34102)) : '--', unit: kw ? 'kW' : 'hp',
                    frac: frac(v, 0, max), warn: false };
            }
            default: return { label: '', value: '', unit: '', frac: -1, warn: false };
        }
    }

    /** A gauge bar's full scale, for the car as the setting Gauge bars says it is (standard, tuned, high). Bars only: the
     *  numbers are never capped. */
    _gauge(k, fallback) {
        const g = (this.cfg.gauges || {})[this.settings.get('gaugeScale')] || {};
        return g[k] > 0 ? g[k] : fallback;
    }

    /* ---------------------------------------------------------------- layers */

    /** The setting "Custom cluster theme": off, nothing of ours is on the cluster and BMW's own shows. */
    themeOn() { return this.settings.get('themeOn') !== false; }

    _build() {
        if (!this.themeOn()) return;
        if (this.data.vstate.hold()) { this.log.info('vehicle state ' + this.data.vstate.text() + ': waiting to draw'); return; }
        if (this.layers) return;
        // the backdrop hides BMW's speedometer: nothing goes up unless its text can be drawn
        try { FONTS.forEach((f) => T.font(f)); } catch (e) {
            if (!this.trouble) this.log.error('not drawing: ' + e.message + '. Install the app again');
            this.trouble = 'Not drawing: the app\'s fonts can\'t be read. Install it again';
            return;
        }
        this.trouble = null;
        this.layers = {}; this.surfaces = {}; this.slots = {}; this.uni = {}; this.refused = {}; this.retryAt = 0;
        try {
            // effects first, then text, so the text sits on top
            ['plate', 'rev', 'gauges', 'bottom'].concat(Object.keys(G.TEXT).map((n) => 't_' + n)).forEach((n) => this._layer(n));
            this._drawStatic();
            this._mapState();
            this._tick();
            this._tach();
        } catch (e) { this._drop(); throw e; }                      // half a theme would cover BMW's cluster
        this._wants();
        this.log.info('DC drawn: ' + Object.keys(this.layers).length + ' layers');
    }

    /** Makes one layer: an effect of the theme, or 't_' and a text layer's name. Everything in it is then drawn afresh. */
    _layer(name) {
        const cr = this.cr;
        if (name.slice(0, 2) !== 't_') {
            const E = { plate: [{ x: 0, y: 0, w: G.W, h: G.H }, 0], rev: [G.REV.layer, 1], gauges: [G.GAUGES.layer, 1], bottom: [G.BOTTOM.layer, 1] }[name], box = E[0];
            Object.keys(this.uni).forEach((k) => { if (k.indexOf(name + '.') === 0) delete this.uni[k]; });
            const ref = cr.effect({ target: 'panel', klass: 'content', z: E[1], x: box.x, y: box.y, w: box.w, h: box.h, fs: SH[name] });
            if (!ref) { this.log.warn(name + ': layer refused'); return; }
            this.layers[name] = ref;
            cr.uniform(ref, 'u_size', [box.w, box.h]);
            cr.uniform(ref, 'u_org', [box.x, box.y, 0, 0]);
            return;
        }
        const text = name.slice(2), box = G.TEXT[text];
        Object.keys(this.slots).forEach((k) => { if (k.indexOf(text + ':') === 0) delete this.slots[k]; });
        const ref = cr.image({ target: 'panel', klass: 'content', z: 2, x: box.x, y: box.y, w: box.w, h: box.h, iw: box.w, ih: box.h });
        if (!ref) { this.log.warn('text ' + text + ': layer refused'); return; }
        this.layers[name] = ref;
        this.surfaces[text] = { s: new T.Surface(box.w, box.h), box, ref };
    }

    _drop() {
        this.rowLayout = 0;
        if (!this.layers) return;
        Object.keys(this.layers).forEach((k) => this.cr.drop(this.layers[k]));
        this.layers = null;
        this.surfaces = {};
        this.slots = {};
        this.refused = {};
        this._wants();
        this.log.info('layers dropped');
    }

    /** cluster-render wouldn't make a layer (every app shares its pixel memory): asked for again later, on its own. Without the
     *  speed the whole theme goes meanwhile, so BMW's speedometer shows. */
    _refused(ref) {
        const name = this.layers && Object.keys(this.layers).find((n) => this.layers[n] === ref);
        if (!name) return;
        this.cr.drop(ref);
        delete this.layers[name];
        if (name.slice(0, 2) === 't_') delete this.surfaces[name.slice(2)];
        const wait = REFUSED_MS[Math.min(this.refusals, REFUSED_MS.length - 1)];
        if (!this.retryAt) { this.retryAt = mono() + wait; this.refusals++; }
        if (name === 't_right' || name === 'plate') {
            this.log.warn('no layer for the ' + (name === 'plate' ? 'backdrop' : 'speed') + ': BMW\'s own cluster shows, asked again in ' + wait / 1000 + ' s');
            this._drop();
            this.trouble = 'Waiting: cluster-render has no room for the theme (other apps on the cluster use it)';
        } else this.refused[name] = true;
    }

    /** A layer shows: once the backdrop and the speed both do, how long that took since the car was switched on (or DC started). */
    _shown() {
        const up = (n) => this.layers && this.layerStates[this.layers[n]] === 'shown';
        if (!this.onSince || !up('plate') || !up('t_right')) return;
        const s = ((mono() - this.onSince.t) / 1000).toFixed(1);
        this.startText = 'on the cluster ' + s + ' s after ' + this.onSince.what;
        this.log.info('the theme is ' + this.startText + ', ' + upText());
        this.onSince = null;
    }

    /** The layers refused before, when their time has come. */
    _askAgain() {
        if (!this.retryAt || mono() < this.retryAt || !this.cr.ready) return;
        this.retryAt = 0;
        if (!this.layers) { this.trouble = null; if (!this.data.vstate.hold()) this._build(); return; }
        const names = Object.keys(this.refused);
        this.refused = {};
        names.forEach((n) => this._layer(n));
        this._drawStatic();
    }

    _nameOf(ref) {
        if (!this.layers) return String(ref);
        const k = Object.keys(this.layers).find((n) => this.layers[n] === ref);
        return k ? k + ' (' + ref + ')' : String(ref);
    }

    _vehicleState() {
        if (this.data.vstate.drop()) { this._drop(); this.refusals = 0; this.retryAt = 0; this.onSince = null; this.wasOff = true; return; }
        if (this.data.vstate.hold()) return;
        if (this.wasOff) { this.wasOff = false; this.onSince = { t: mono(), what: 'the car was switched on' }; }
        if (this.cr.ready && this.themeOn()) this._build();
    }

    /** Sends a uniform only when its value changed. */
    _uniform(layer, name, v) {
        const ref = this.layers && this.layers[layer];
        if (!ref) return;
        const key = layer + '.' + name, txt = v.join(',');
        if (this.uni[key] === txt) return;
        this.uni[key] = txt;
        this.cr.uniform(ref, name, v);
    }

    /* ---------------------------------------------------------------- text slots */

    /**
     * Draws one slot of a text layer when `key`'s content changed: clears the slot's rect (panel px), calls paint(surface,
     * x, y) with the slot's top-left in the layer's own px, and sends that rect. Returns whether it did.
     */
    _slot(layer, key, rect, content, paint) {
        const t = this.surfaces[layer];
        if (!t) return false;
        const id = layer + ':' + key;
        if (this.slots[id] === content) return false;
        this.slots[id] = content;
        const x = Math.max(0, Math.round(rect[0] - t.box.x)), y = Math.max(0, Math.round(rect[1] - t.box.y));
        const w = Math.min(t.box.w - x, Math.round(rect[2])), h = Math.min(t.box.h - y, Math.round(rect[3]));
        if (w <= 0 || h <= 0) return false;
        t.s.clear(x, y, w, h);
        paint(t.s, x, y, w, h);
        this.cr.pixels(t.ref, [{ x, y, w, h }], t.s.region(x, y, w, h));
        return true;
    }

    /** What never changes while built: the rev bar's numbers and its unit line. */
    _drawStatic() {
        this.artKey = null;
        const R = G.REV, top = this.surfaces.top;
        if (top) {
            const ch = T.cell('dc_scale').h;
            for (let k = 0; k <= R.max; k++) {
                const cx = R.xAt(k, R.top) - 8;
                this._slot('top', 'n' + k, [cx - 30, 56, 60, ch], 'x', (s, x, y, w) => s.text(String(k), x, y, { font: 'dc_scale', color: WHITE, align: 'center', w }));
            }
        }
        const M = G.MODE, B = G.BOTTOM;
        this._slot('bottom', 'fuelIcon', [B.fuelIcon.x - 4, B.fuelIcon.y, B.fuelIcon.w + 8, B.fuelIcon.h], 'x', (s, x, y) => T.fuelPump(s, x + 4, y, B.fuelIcon.w, B.fuelIcon.h, WHITE));
        this._slot('bottom', 'coolIcon', [B.coolIcon.x, B.coolIcon.y - 2, B.coolIcon.w, B.coolIcon.h + 4], 'x', (s, x, y) => T.coolant(s, x, y + 2, B.coolIcon.w, B.coolIcon.h, WHITE));
        this._slot('bottom', 'sep', [B.sep1 - 2, 664, 4, 42], 'x', (s, x, y) => s.rect(x + 1, y, 2, 42, GREY));
        this._slot('bottom', 'sep2', [B.sep2 - 2, 664, 4, 42], 'x', (s, x, y) => s.rect(x + 1, y, 2, 42, GREY));
        this._slot('bottom', 'E', [B.fuelE, 664, 26, 36], 'x', (s, x, y) => s.text('E', x, y, { font: 'dc_small', color: SOFT }));
        this._slot('bottom', 'F', [B.fuelF, 664, 26, 36], 'x', (s, x, y) => s.text('F', x, y, { font: 'dc_small', color: SOFT }));
    }

    /** A number in one font and its unit in a smaller one, sharing a baseline; right-aligned to x + w when align 'right'. */
    _numUnit(s, x, y, w, num, unit, fNum, fUnit, colour, align, gapPx) {
        const cn = T.cell(fNum), cu = T.cell(fUnit), gap = gapPx === undefined ? 8 : gapPx;
        const wn = T.measure(num, fNum), wu = unit ? T.measure(unit, fUnit) : 0;
        const total = wn + (unit ? gap + wu : 0);
        const x0 = align === 'right' ? x + w - total : align === 'center' ? x + Math.round((w - total) / 2) : x;
        s.text(num, x0, y, { font: fNum, color: colour });
        if (unit) s.text(unit, x0 + wn + gap, y + cn.base - cu.base, { font: fUnit, color: unit === '%' || unit[0] === '°' ? colour : SOFT });
    }

    /** The speed's number: rounded, and kept until the speed is SPEED_STICK away from it. '--' without a reading. */
    _shownSpeed(kmh) {
        if (!isNum(kmh)) { this.spShown = null; return '--'; }
        const v = this._speed(Math.max(0, kmh)), n = Math.round(v);
        if (!isNum(this.spShown) || n === 0 || Math.abs(v - this.spShown) > SPEED_STICK) this.spShown = n;
        return String(this.spShown);
    }

    /* ---------------------------------------------------------------- the updates */

    /** Every 33 ms: the rev bar. */
    _tach() {
        if (!this.layers) return;
        const s = this.data.snapshot();
        const red = (Number(this.settings.get('redline')) || 7000) / 1000;
        const shift = red - (Number(this.settings.get('shiftBefore')) || 0) / 1000;
        const k = isNum(s.rpm) ? Math.round(s.rpm / 10) / 100 : 0;
        const flash = k >= shift && k > 0.5 && Math.floor(Date.now() / FLASH_MS) % 2 === 0 ? 1 : 0;
        this._uniform('rev', 'u_rev', [k, red, 0, flash]);
        this._uniform('plate', 'u_cfg', [red, this.threeRows ? 1 : 0, 0, 0]);
    }

    /**
     * Each tyre's red line in bar. Setting "car" (the default): the target pressure iDrive's tyre pressure menu shows for
     * that tyre, less TYRE_SLACK (the car rounds, and a reading wobbles by a tenth); until the car has sent a target, a fixed
     * TYRE_FALLBACK. Otherwise the setting's own pressure, for all four.
     */
    _tyreLows(s) {
        const set = this.settings.get('tyreLow');
        if (set !== 'car' && isNum(Number(set)) && Number(set) > 0) return [0, 1, 2, 3].map(() => Number(set));
        return [0, 1, 2, 3].map((i) => (isNum(s.tyreTargets[i]) ? s.tyreTargets[i] - TYRE_SLACK : TYRE_FALLBACK));
    }

    /** Every 100 ms: the readouts, the gauge bars, the fuel bar and tyres. */
    _tick() {
        this.data.vstate.running(this.data.ranAt());
        if (this.retryAt) this._askAgain();
        if (!this.layers) return;
        const s = this.data.snapshot(), B = G.BOTTOM, SP = G.SPEED, GR = G.GEAR, K = G.GAUGES;

        // under the rev bar's right end: its unit, eDRIVE while a plug-in hybrid's engine is off, or that there is no reading
        const R = G.REV, rl = s.eDrive ? 'eDRIVE' : isNum(s.rpm) ? 'RPM x 1000' : 'RPM --';
        this._slot('top', 'rpm', [R.xAt(R.max + R.over, R.bot) - 150, 128, 150, 26], rl,
            (sf, x, y, w) => sf.text(rl, x, y, { font: 'dc_lab', color: s.eDrive ? EV_GREEN : SOFT, align: 'right', w }));

        // the speed limit sign
        const LM = G.LIMIT, lim = s.limit;
        this._slot('left', 'limit', [LM.x, LM.y, LM.w, LM.h], lim ? lim.shown + lim.unit + (lim.end ? 'end' : '') + this.settings.get('signStyle') : '', (sf, x, y, w, h) => {
            if (lim) sf.blit(paintSign(w, h, lim, SIGN_FONTS, this.settings.get('signStyle')), x, y, w, h);
        });

        // speed, its unit right of it on the same baseline, the pair centred on SP.cx (under the KOMBI's warning-light box)
        const sp = this._shownSpeed(s.speed);
        const unit = this._us('speed') ? 'mph' : 'km/h';
        this._slot('right', 'speed', [SP.cx - 238, SP.y, 476, SP.h], sp + unit, (sf, x, y, w) => {
            const ws = T.measure(sp, 'dc_speed'), wu = T.measure(unit, 'dc_unit'), x0 = x + Math.round((w - ws - SP.gap - wu) / 2);
            sf.text(sp, x0, y, { font: 'dc_speed', color: WHITE });
            sf.text(unit, x0 + ws + SP.gap, y + T.cell('dc_speed').base - T.cell('dc_unit').base, { font: 'dc_unit', color: SOFT });
        });

        // the cruise control or the speed limiter: its kind and set speed, coloured as BMW's (green engaged, grey standby)
        const cr = s.cruise, CR = G.CRUISE;
        // the set speed comes in the car's own display unit: turned into the theme's when they differ
        const cu = s.carSpeedUnit, k = !cu || cu === unit ? 1 : unit === 'mph' ? 0.621371 : 1.609344;
        const set = cr && cr.set !== null ? Math.round(cr.set * k) : null;
        const crKey = cr ? [cr.kind, cr.look, set, cr.bars, unit].join('|') : '';
        this._slot('right', 'cruise', [CR.x, CR.y, CR.w, CR.h], crKey, (sf, x, y, w, h) => {
            if (!cr) return;
            const col = CRUISE_LOOK[cr.look] || GREY, ix = x + 6, iy = y + 22;
            T.cruiseIcon(sf, ix, iy, 56, 56, cr.kind === 'limiter', col);
            const tx = ix + 74;
            sf.text(CRUISE_NAME[cr.kind] || 'CRUISE', tx, y + 10, { font: 'dc_lab', color: col });
            const num = set === null ? '--' : String(set);
            this._numUnit(sf, tx, y + 42, w - (tx - x), num, set === null ? '' : unit, 'dc_big', 'dc_small', cr.look === 'standby' ? SOFT : WHITE, 'left', 6);
            // ACC's following distance: its bars, under the name
            for (let i = 0; i < cr.bars; i++) sf.rect(tx + T.measure('ACC', 'dc_lab') + 12 + i * 12, y + 14 + (3 - i) * 3, 8, 12 + i * 3, col);
        });

        // the big gear, centred in its leaning box
        const gear = s.gear || '-';
        const gy = GR.y0 + Math.round((GR.y1 - GR.y0 - T.cell('dc_gear').h) / 2);
        const gcx = G.lean((GR.l + GR.r) / 2, GR.y0, (GR.y0 + GR.y1) / 2);
        this._slot('right', 'gear', [gcx - 75, gy, 150, T.cell('dc_gear').h], gear, (sf, x, y, w) => sf.text(gear, x, y, { font: 'dc_gear', color: WHITE, align: 'center', w }));

        // the gauge rows: two, or three thinner ones (the power view)
        const view = VIEWS[this.view], three = !!view.three, geo = three ? K.rows3 : K.rows;
        // hot oil shows in every view: over its warning it takes the first row of a view without it
        const hot = view.rows.indexOf('oil') < 0 && this._row('oil', s).warn;
        const rows = view.rows.map((id, i) => this._row(hot && i === 0 ? 'oil' : id, s));
        // one slot per row place (label left, value right), so rows never clear each other's pixels; the slots of the
        // other layout are cleared when the layout changes
        const layout = three ? 3 : 2;
        if (this.rowLayout !== layout) {
            const old = this.rowLayout === 3 ? K.rows3 : K.rows;
            if (this.rowLayout) old.forEach((g, i) => this._slot('right', 'row' + this.rowLayout + '_' + i, this._rowRect(g), '', () => {}));
            this.rowLayout = layout;
        }
        rows.forEach((r, i) => {
            const g = geo[i];
            const content = r.label + '|' + r.value + '|' + r.unit + '|' + r.warn;
            this._slot('right', 'row' + layout + '_' + i, this._rowRect(g), content, (sf, x, y, w) => {
                sf.text(r.label, x, y + 7, { font: 'dc_lab', color: LABEL_BLUE });
                if (three) {
                    // the unit in the label's size, so its descender stays clear of the thin bar under it
                    const uf = r.unit && r.unit.indexOf('°') >= 0 ? 'dc_small' : 'dc_lab';        // the label font has no degree sign
                    const wu = r.unit ? T.measure(r.unit, uf) : 0, wn = T.measure(r.value, 'dc_val');
                    const x0 = x + w - wu - (r.unit ? 6 : 0) - wn, col = r.warn ? RED : WHITE;
                    sf.text(r.value, x0, y, { font: 'dc_val', color: col });
                    if (r.unit) sf.text(r.unit, x0 + wn + 6, y + T.cell('dc_val').base - T.cell(uf).base, { font: uf, color: SOFT });
                } else this._numUnit(sf, x, y, w, r.value, r.unit, 'dc_val', 'dc_val', r.warn ? RED : WHITE, 'right');
            });
        });
        const fr = (i) => (rows[i] ? q(rows[i].frac) : -1), wr = (i) => (rows[i] && rows[i].warn ? 1 : 0);
        this._uniform('gauges', 'u_val', [fr(0), fr(1), fr(2), 0]);
        this._uniform('gauges', 'u_warn', [wr(0), wr(1), wr(2), three ? 1 : 0]);
        this.threeRows = three;

        // now playing first: while nothing plays, the badge goes where its card was
        const low = !s.media;
        if (!low) this._slot('left', 'modeLow', this._modeRect(G.MODE.low), '', () => {});
        if (this._nowPlaying(s) && low) this.slots['left:modeLow'] = null;

        // the drive mode in the badge: its first word big, the qualifier (INDIVIDUAL, ECO PRO, CONTROL) smaller beside it;
        // the chequered flag gives up its room when the pair needs it
        {
            const mode = s.mode || '--';
            const M = G.MODE, cut = mode.indexOf(' ');
            const name = cut < 0 ? mode : mode.slice(0, cut), sub = cut < 0 ? "" : mode.slice(cut + 1);
            const GAP = 12, wide = T.measure(name, 'dc_mode') + (sub ? GAP + T.measure(sub, 'dc_lab') : 0) > M.text.w;
            const fx = M.flag.x - 4, bx = wide ? fx : M.text.x, bw = M.text.x + M.text.w - bx;
            if (low) this._slot('left', 'mode', this._modeRect(0), '', () => {});
            this._slot('left', low ? 'modeLow' : 'mode', this._modeRect(low ? M.low : 0), mode, (sf, x, y) => {
                if (!wide) T.flag(sf, x + 4, y + 4, M.flag.w, M.flag.h, WHITE);
                const tx = x + (bx - fx), ty = y + (M.text.y - (M.flag.y - 4));
                const nf = s.mode ? 'dc_mode' : 'dc_val';               // the badge's font has no dash
                const w1 = sf.text(name, tx, ty + T.cell('dc_mode').base - T.cell(nf).base, { font: nf, color: WHITE });
                if (sub) sf.text(T.fit(sub, 'dc_lab', bw - w1 - GAP), tx + w1 + GAP, ty + T.cell('dc_mode').base - T.cell('dc_lab').base, { font: 'dc_lab', color: SOFT });
            });
        }

        this._mapWatch();

        // the bottom row: range, coolant, outside temperature
        const rng = isNum(s.rangeKm) ? String(Math.round(this._dist(s.rangeKm))) : '--';
        const ru = this._us('speed') ? 'mi' : 'km';
        this._slot('bottom', 'range', [B.range.x, 662, B.range.w + 50, 44], rng + ru, (sf, x, y) => {
            this._numUnit(sf, x, y + 4, B.range.w, rng, '', 'dc_big', 'dc_small', WHITE, 'right');
            sf.text(ru, x + B.range.w + 8, y + 4 + T.cell('dc_big').base - T.cell('dc_small').base, { font: 'dc_small', color: SOFT });
        });
        const tu = this._tempUnit();
        // the fuel's % beside the range (amber under 10 %)
        const fp = isNum(s.fuel) ? Math.round(s.fuel * 100) : null, fs = fp === null ? '--' : String(fp);
        this._slot('bottom', 'fuelPct', [B.fuelPct.x, 662, B.fuelPct.w, 44], fs, (sf, x, y) => this._numUnit(sf, x, y + 4, B.fuelPct.w, fs, '%', 'dc_big', 'dc_small', fp !== null && fp < 10 ? AMBER : WHITE, 'left', 3));
        const cool = isNum(s.coolant) ? String(Math.round(this._temp(s.coolant))) : '--';
        const coolWarn = isNum(s.coolant) && Number(this.settings.get('warnCoolant')) > 0 && s.coolant >= Number(this.settings.get('warnCoolant'));
        this._slot('bottom', 'cool', [B.cool.x, 662, B.cool.w + 52, 44], cool + tu + coolWarn, (sf, x, y) => this._numUnit(sf, x, y + 4, B.cool.w + 52, cool, tu, 'dc_big', 'dc_small', coolWarn ? RED : WHITE, 'left'));
        // the sign of the number shown (-5 °C is 23 °F); three digits need the plus sign's room
        const out = isNum(s.ambient) ? Math.round(this._temp(s.ambient)) : null;
        const amb = out === null ? '--' : (out < 0 ? '-' : out < 100 ? '+' : '') + Math.abs(out);
        this._slot('bottom', 'amb', [B.amb.x, 662, B.amb.w + 40, 44], amb + tu, (sf, x, y) => this._numUnit(sf, x, y + 4, B.amb.w + 40, amb, tu, 'dc_big', 'dc_small', WHITE, 'left'));

        // a plug-in hybrid's battery: charge and electric range (amber under 15 %)
        const BT = B.batt, phev = this.data.phev() || s.demo;
        const soc = isNum(s.hvSoc) ? Math.round(s.hvSoc) : null;
        const er = isNum(s.evRangeKm) ? String(Math.round(this._dist(s.evRangeKm))) : '--';
        const eu = this._us('speed') ? 'mi' : 'km';
        this._slot('bottom', 'batt', [BT.x, 662, BT.text - BT.x + BT.w, 44], phev ? soc + '|' + er + eu : '', (sf, x, y) => {
            if (!phev) return;
            const low = soc !== null && soc < 15, col = low ? AMBER : EV_GREEN;
            T.battery(sf, x, y + (BT.iconY - 662), BT.iconW, BT.iconH, soc === null ? -1 : soc / 100, WHITE, col);
            const tx = x + (BT.text - BT.x), st = soc === null ? '--' : String(soc);
            const wn = T.measure(st, 'dc_big') + 3 + T.measure('%', 'dc_small');
            this._numUnit(sf, tx, y + 4, wn, st, '%', 'dc_big', 'dc_small', low ? AMBER : WHITE, 'left', 3);
            // the electric range after it, when it fits before BMW's strip (100 % with a two-digit range does)
            const we = T.measure(er, 'dc_big') + 3 + T.measure(eu, 'dc_small');
            if (wn + 8 + we <= BT.w) this._numUnit(sf, tx + wn + 8, y + 4, we, er, eu, 'dc_big', 'dc_small', WHITE, 'left', 3);
        });

        // the fuel bar and the tyres: 0 no reading, 1 fine, 2 under the warning pressure
        const lows = this._tyreLows(s);
        const ty = s.tyres.map((v, i) => (!isNum(v) ? 0 : v < lows[i] ? 2 : 1));
        this._uniform('bottom', 'u_fuel', [isNum(s.fuel) ? q(s.fuel) : -1, 0, 0, 0]);
        this._uniform('bottom', 'u_ty', ty);
    }

    /** A gauge row's text rect (panel px): from its leaning left edge to its right end. */
    _rowRect(g) {
        const lx = G.lean(g.l, g.barY1, g.textY + 30);
        return [lx, g.textY, g.r - lx, g.textH];
    }

    /** The drive mode badge's flag and text (panel px), `down` px lower. */
    _modeRect(down) {
        const M = G.MODE, x = M.flag.x - 4, y = M.flag.y - 4;
        return [x, y + down, M.text.x + M.text.w - x, M.text.y + M.text.h - y];
    }

    /** What decides the look of the song's album tile: the cover's file, 'wait' for one still to come, else the album's name. */
    _artKey(m) {
        const c = this.data.covers.key();
        return c === 'wait' || (c && this.data.covers.tile(G.NP_CARD.art)) ? c : 'own ' + artKey(m);
    }

    /** The album tile for the song now, w x w: its cover; a dark tile while that may still come; else the theme's own, made
     *  once per album and size. */
    _art(m, w) {
        const cover = this.data.covers.tile(w);
        if (cover) return cover;
        if (this.data.covers.key() === 'wait') return blankTile(w);
        const key = artKey(m) + '|' + w;
        if (!this.artCache || this.artCache.key !== key) this.artCache = { key, px: paintArt(w, m, w > 150 ? 'dc_np_title' : 'dc_np_small') };
        return this.artCache.px;
    }

    /**
     * Now playing. A map up (Waze's or BMW's): a card at its bottom left (G.NP_CARD; its plate drawn by the backdrop, u_map.y), the album
     * cover, the title, the artist and a thin progress line with the times. The map off: large in the map's place (G.MEDIA).
     * Returns true when any of it was drawn or cleared.
     */
    _nowPlaying(s) {
        const m = s.media, card = !!m && this._mapShown(), big = !!m && !this._mapShown(), art = m ? this._artKey(m) : '';
        let drew = false;
        const slot = (key, rect, content, paint) => { const d = this._slot('left', key, rect, content, paint); drew = drew || d; return d; };
        this._mapUniforms(card, !m);
        const p = m && isNum(m.elapsed) && m.total > 0 ? Math.min(1, m.elapsed / m.total) : -1;
        const times = p < 0 ? '' : clock(m.elapsed) + ' / ' + clock(m.total);
        // the times' room at their widest (the total twice), so the bar's length holds still while the song plays
        const room = (font) => (p < 0 ? 0 : T.measure((clock(m.total) + ' / ' + clock(m.total)).replace(/\d/g, '0'), font));

        // the card over the map
        const C = G.NP_CARD, ax = C.x + C.pad, ay = C.y + C.pad, tx = ax + C.art + 16, tw = C.x + C.w - 16 - tx;
        const names = m ? songLines(m) : null;
        const ct = card ? T.fit(names.title, 'dc_np_small', tw) : '', ca = card ? T.fit(names.artist, 'dc_np_mini', tw) : '';
        const redrawn = slot('npcard', [C.x, C.y, C.w, C.h], card ? art + '|' + ct + '|' + ca : '', (sf, x, y) => {
            if (!card) return;
            sf.blit(this._art(m, C.art), x + C.pad, y + C.pad, C.art, C.art);
            sf.text(ct, x + (tx - C.x), y + 10, { font: 'dc_np_small', color: WHITE });
            sf.text(ca, x + (tx - C.x), y + 44, { font: 'dc_np_mini', color: BLUE });
        });
        if (redrawn) this.slots['left:npcardbar'] = null;        // the card's rect takes the progress line with it
        const cb = C.y + C.h - 22, cbw = Math.max(40, tw - 12 - Math.ceil(room('dc_np_mini')));
        slot('npcardbar', [tx, cb - 6, tw, 20], card && p >= 0 ? String(Math.round(p * cbw)) + '|' + times : '', (sf, x, y) => {
            if (!card || p < 0) return;
            sf.rect(x, y + 6, cbw, 4, [40, 70, 110, 255]);
            sf.rect(x, y + 6, Math.max(2, p * cbw), 4, [60, 180, 255, 255]);
            sf.text(times, x + cbw + 10, y - 4, { font: 'dc_np_mini', color: SOFT });
        });

        // large, in the map's place
        const md = G.MEDIA, mtx = md.x + md.tx, mtw = md.x + md.w - mtx;
        const title = big ? T.fit(names.title, 'dc_np_title', mtw) : '';
        const artist = big ? T.fit(names.artist, 'dc_np_small', mtw) : '';
        const album = big ? T.fit(names.album, 'dc_np_mini', mtw) : '';
        slot('npart', [md.x, md.y, md.art, md.art], big ? art : '', (sf, x, y) => {
            if (big) sf.blit(this._art(m, md.art), x, y, md.art, md.art);
        });
        slot('np', [mtx, md.y, mtw, md.barY - 22], big ? title + '|' + artist + '|' + album : '', (sf, x, y) => {
            if (!big) return;
            const ox = x;
            sf.text(title, ox, y + md.titleY, { font: 'dc_np_title', color: WHITE });
            sf.text(artist, ox, y + md.artistY, { font: 'dc_np_small', color: BLUE });
            if (album) sf.text(album, ox, y + md.artistY + 40, { font: 'dc_np_mini', color: SOFT });
        });
        const bw = Math.min(md.barW, mtw - 18 - Math.ceil(room('dc_np_small')));
        slot('npbar', [mtx, md.y + md.barY - 16, mtw, 44], big && p >= 0 ? String(Math.round(p * bw)) + '|' + times : '', (sf, x, y) => {
            if (!big || p < 0) return;
            const by = y + 16;
            sf.rect(x, by, bw, md.barH, [40, 70, 110, 255]);
            sf.rect(x, by, Math.max(2, p * bw), md.barH, [60, 180, 255, 255]);
            sf.circle(x + Math.max(6, p * bw), by + md.barH / 2, 6, WHITE);
            sf.text(times, x + bw + 16, by - 14, { font: 'dc_np_small', color: SOFT });
        });
        return drew;
    }

    /* ---------------------------------------------------------------- the map */

    _mapWanted() { return this.settings.get('mapInTheme') === true && this.themeOn(); }
    _mapUp() { return !!(this.waze.up && this._mapWanted()); }
    /** BMW's own map in the window: the map wanted, Waze not connected (or not showing), and the setting on. */
    _oemMap() { return !this.waze.up && this._mapWanted() && this.settings.get('oemMap') !== false; }
    /** A map of either kind in the window (now playing then goes to its card). */
    _mapShown() { return this._mapUp() || this._oemMap(); }
    /** The backdrop's map uniforms: Waze's window, the card's plate, BMW's map and its area, the drive mode badge's place. */
    _mapUniforms(card, low) {
        const a = (this.cfg.stockMap || [416, 120, 1088, 480]);
        this._uniform('plate', 'u_map', [this._mapUp() ? 1 : 0, card ? 1 : 0, this._oemMap() ? 1 : 0, low ? G.MODE.low : 0]);
        this._uniform('plate', 'u_oem', [a[0], a[1], a[0] + a[2], a[1] + a[3]]);
    }

    /**
     * Host Waze's map in the left window while the setting is on (the window's box as the rect, and the part of the
     * 1088x480 map of the window's shape that puts the map's centre, the car's arrow, at MAP.aim); a hidden host while it
     * is off, so Waze sends no frames while we cover the cluster. Sent again by the client after every reconnect.
     */
    _mapState() {
        if (!this.started) return;
        const want = this._mapWanted();
        this.waze.want(want);
        // the theme off: no host at all, so Waze draws its map on BMW's own cluster as without a theme
        if (!this.themeOn()) {
            if (this.mapKey) { this.cr.unhost('panel', 'map'); this.mapKey = null; this.log.info('map: let go (the theme is off)'); }
            return;
        }
        const M = G.MAP, MW = 1088, MH = 480;
        let m;
        if (want) {
            const ax = M.aim[0], ay = M.aim[1], asp = M.w / M.h;
            const sw = Math.min(MW / 2 / Math.max(ax, 1 - ax), MH / 2 / Math.max(ay, 1 - ay) * asp), sh = sw / asp;
            m = { x: M.x, y: M.y, w: M.w, h: M.h, src_x: MW / 2 - ax * sw, src_y: MH / 2 - ay * sh, src_w: sw, src_h: sh };
        } else {
            m = { x: 0, y: 0, w: 64, h: 64, shown: 0, hide: true };
        }
        if (want) m.src_x += this.nudge;                   // a new try: a px beside the last one, so it is another host
        const key = JSON.stringify(m), waiting = want && mono() < this.rehostAt;
        if (key !== this.mapKey && !waiting) {
            this.rehostAt = 0;
            if (this.mapKey) this.cr.unhost('panel', 'map');
            this.mapKey = key;
            this.cr.host('panel', 'map', m);
            this.log.info(want ? 'map: hosting Waze\'s map at ' + [M.x, M.y, M.w, M.h].join(',') : 'map: Waze\'s map hidden while the theme covers the cluster');
        }
        const media = !!this.data.snapshot().media;
        this._mapUniforms(this._mapShown() && media, !media);
        const oem = this._oemMap();
        if (oem !== this.oemShown) { this.oemShown = oem; this.log.info(oem ? 'map: Waze isn\'t connected, BMW\'s own map shows through' : 'map: BMW\'s own map covered'); }
        ['np', 'npart', 'npbar', 'npcard', 'npcardbar', 'mode', 'modeLow'].forEach((k) => { this.slots['left:' + k] = null; });   // now playing moves with the map
    }

    /**
     * Waze shows its map, wanted in our window, somewhere else (BMW's map slot): it has given up on our host. Let go and
     * host again, after 3 s, then less and less often. Costs nothing to look at: the map isn't in the window anyway.
     */
    _mapWatch() {
        const t = mono(), st = this.waze.st;
        if (this.rehostAt) {
            if (t >= this.rehostAt) { this.rehostAt = 0; this._mapState(); }
            return;
        }
        const showing = !!st && st.state === 'showing' && !!st.target;
        if (!this._mapWanted() || !this.layers || !this.cr.ready || !this.cr.hostLayers || !showing || st.target === 'panel') {
            this.besideAt = 0;
            if (showing && st.target === 'panel' && this.rehosts) { this.log.info('map: back in the window after ' + this.rehosts + ' more tr' + (this.rehosts > 1 ? 'ies' : 'y')); this.rehosts = 0; }
            return;
        }
        if (!this.besideAt) this.besideAt = t;
        if (t - this.besideAt < REHOST_MS[Math.min(this.rehosts, REHOST_MS.length - 1)]) return;
        this.besideAt = 0;
        if (++this.rehosts <= 5) this.log.info('map: Waze shows it on "' + st.target + '", not in our window' + (st.reason ? ' (' + st.reason + ')' : '') + (this.hosting ? '; our host: ' + this.hosting : '') + '. Hosting it again');
        this.cr.unhost('panel', 'map');
        this.mapKey = null;
        this.nudge = this.nudge ? 0 : 1;
        this.rehostAt = t + REHOST_GAP_MS;
    }

    _setting(key) {
        if (key === 'themeOn') {
            if (this.themeOn()) { this.log.info('theme on: drawing on the cluster'); this._mapState(); if (this.cr.ready) this._build(); }
            else { this.log.info('theme off: BMW\'s own cluster'); this._drop(); this._mapState(); }
            return;
        }
        if (key === 'mapInTheme' || key === 'oemMap') this._mapState();
        if (key === 'redline') this.data.car.setRedline(this.settings.get('redline'));
        if (key === 'autoStart') return;
        // units and warnings change text: draw every slot again on the next tick
        Object.keys(this.slots).forEach((k) => { if (!/^top:|flag|Icon|sep|:E$|:F$/.test(k)) this.slots[k] = null; });
        this._tick();
    }

    /** For the center screen: what is up and why not. */
    status() {
        const shown = this.layers ? Object.keys(this.layers).filter((k) => this.layerStates[this.layers[k]] === 'shown').length : 0;
        const total = this.layers ? Object.keys(this.layers).length : 0;
        const s = this.data.snapshot();
        return {
            cluster: !this.themeOn() ? 'Off: BMW\'s own cluster (BMW cluster / DC to turn it on)' : this.trouble ? this.trouble : !this.cr.ready ? 'Waiting for cluster-render' : !this.layers ? 'Waiting (vehicle state ' + this.data.vstate.text() + ')'
                : shown === total ? 'Drawing on the cluster (' + total + ' layers)' + (this.startText ? ', ' + this.startText.replace('on the cluster ', '') : '') : 'Drawing: ' + shown + ' of ' + total + ' layers shown',
            map: this.themeOn() ? this.waze.info().text : 'Theme off: Waze uses BMW\'s own cluster',
            data: s.demo ? 'Demo data (no car signals yet)' : 'Live car data',
            view: 'Gauges: ' + this.viewName() + ' (BC button or Next gauges to change)',
            mode: s.mode || '--',
            tyres: this._tyreText(s),
        };
    }

    /** The red line in use, for the center screen: the car's targets, the fallback, or the setting. */
    _tyreText(s) {
        const P = this._us('pressure'), u = P ? ' psi' : ' bar', f = (v) => this._press(v).toFixed(P ? 0 : 1);
        if (this.settings.get('tyreLow') !== 'car') return 'Red under ' + f(this._tyreLows(s)[0]) + u + ' (setting)';
        const t = s.tyreTargets;
        if (!t.some(isNum)) return 'Car has sent no target yet: red under ' + f(TYRE_FALLBACK) + u;
        const front = isNum(t[0]) ? f(t[0]) : '--', rear = isNum(t[2]) ? f(t[2]) : '--';
        return 'Car targets ' + front + u + ' front, ' + rear + u + ' rear' + (s.demo ? ' (demo)' : '');
    }
}

/** The album tile while a new song's cover may still come: plain dark blue, its corners round. */
const blanks = {};
function blankTile(w) {
    if (!blanks[w]) {
        const s = new T.Surface(w, w), r = Math.max(4, Math.round(w * 0.08));
        for (let y = 0; y < w; y++) {
            for (let x = 0; x < w; x++) {
                const qx = Math.abs(x + 0.5 - w / 2) - w / 2 + r, qy = Math.abs(y + 0.5 - w / 2) - w / 2 + r;
                s.put(x, y, [14, 34, 64, 255], qx > 0 && qy > 0 ? Math.min(1, 0.5 - Math.sqrt(qx * qx + qy * qy) + r) : 1);
            }
        }
        blanks[w] = s.buf;
    }
    return blanks[w];
}

/** For the log: how long the head unit and DC have been up. */
function upText() { return 'head unit up ' + Math.round(os.uptime()) + ' s, DC up ' + process.uptime().toFixed(1) + ' s'; }

/** A 0..1 reading rounded to 1/200, so a tiny wobble sends no uniform; negatives (no reading) stay -1. */
function q(v) { return v < 0 ? -1 : Math.round(v * 200) / 200; }
/** Seconds as 3:07, from an hour on as 1:02:03. */
function clock(sec) {
    const t = Math.max(0, Math.floor(sec || 0)), h = Math.floor(t / 3600), two = (n) => ('0' + n).slice(-2);
    return h ? h + ':' + two(Math.floor(t / 60) % 60) + ':' + two(t % 60) : Math.floor(t / 60) + ':' + two(t % 60);
}

/** The song's lines in letters the fonts have. A name in another script leaves its line to the next one: { title, artist, album }. */
function songLines(m) {
    const t = T.ascii(m.title), r = T.ascii(m.artist), a = T.ascii(m.album), words = (s) => /[A-Za-z0-9]/.test(s);
    if (words(t)) return { title: t, artist: r, album: a };
    if (words(r)) return { title: r, artist: words(a) ? a : '', album: '' };
    return { title: words(a) ? a : 'Now playing', artist: '', album: '' };
}

module.exports = DcCluster;
