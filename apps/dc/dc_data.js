'use strict';
/**
 * DC's readings: everything the theme shows, in one place, in SI units (km/h, °C, bar, km, litres), with null for
 * "no reading". dc_cluster.js converts for display and decides what is drawn.
 *
 * Sources (the app's app.json "signals" lists each interface):
 *   - the kit's Car (kit/car.js): revs, speed, coolant and oil temperature, the gear and selector, a manual's gear from the
 *     cluster; its demo drive while no car answers (setting "Demo data");
 *   - KombiIF statusRangeTankStatus: fuel litres (255 none) and range km (4095 none);
 *   - TPMS statusTyrePressure, polled every 10 s (the car never notifies it): 0.1 x the car's own pressure unit, read with
 *     Vehicle statusNewCurrentUnitsStatusExt (a car set to psi sends 32 psi as 320);
 *   - the target pressures iDrive's tyre pressure menu shows: no public source names the field, so the app looks for it on
 *     the car. It reads the car's own description of the TPMS service (kit/signals.js loadConfig) for names with a target
 *     word and "pressure" in them, logs them, watches those fields, and takes per tyre (or per axle) values from them or
 *     from statusTyrePressure's own members (see tyreTargets below);
 *   - EnvironmentalInformation ExteriorTemperature: raw x 0.5 - 40 °C, 255 none;
 *   - FES statusSwitchDriveDynamicSport2.displayBoostPressure (0.01 bar, 255 none) and statusFESVehicleDynamicSwitchHMI
 *     (the drive mode); MDrive for M cars, whose FES stays on Comfort (their mode comes from M Setup's engine mode);
 *   - HmiMediaState (front screen, instance HMI_CID): now playing;
 *   - de.bmw.body.Light: the BC button on the left stalk (shared/bc_button.js);
 *   - VehicleCondition: the switch-off guard (shared/vehicle_state.js);
 *   - de.bmw.dass.TrafficSignRecognition: the speed limit the car's own Speed Limit Info shows (dc_sign.js);
 *   - over the head unit's read-only diagnostic link (kit/readonly-diag.js, reads only): boost from the engine unit when the
 *     sport display sends none, oil pressure (app.json config.dme.oilP candidates), the fuel level as a percentage (OBD 2F),
 *     a plug-in hybrid's battery charge (SME 0x07, DDBC). Each is asked only while the theme shows it.
 * The electric range: the charge times the km per % learnt from this car's own electric driving (evrange.json).
 *
 * Plain Node 8 (the car's 8.16.2): no object spread, no optional chaining.
 */
const fs = require('fs');
const path = require('path');
const Car = require('./kit/car');
const { BcButton, LIGHT_IF } = require('./bc_button');
const VehicleState = require('./vehicle_state');
const { LimitSign, IFACE: LIMIT_IF, EVENT: LIMIT_EVENT } = require('./dc_sign');

const isNum = (v) => typeof v === 'number' && isFinite(v);
const CORNERS = ['FL', 'FR', 'RL', 'RR'];
const PRESS_UNITS = { 1: 'BAR', 2: 'KPA', 3: 'PSI' }, TEMP_UNITS = { 1: 'C', 2: 'F' };
const PRESS_TO_BAR = { BAR: 1, KPA: 0.01, PSI: 1 / 14.5038 };
const unitName = (map, v) => map[v] || (Object.keys(map).map((k) => map[k]).indexOf(v) >= 0 ? v : null);
const MEDIA_IF = 'de.bmw.infotainment.hmi.hmimediastate.HmiMediaState';
const TPMS_IF = 'de.bmw.infotainment.vehicle.TPMS';

/* The target pressure: a name with a target word and "pressure" in it, never a reading ("actual"). */
const TARGET_RE = /target|nominal|setpoint|soll|recommend|reference|desired|specified/i;
const isTargetName = (k) => TARGET_RE.test(k) && /press/i.test(k) && !/actual/i.test(k);
/** Which tyres a member name is about: one corner, an axle (both its tyres), or none. */
function cornersOf(k) {
    const m = /(FL|FR|RL|RR)H?$|(FL|FR|RL|RR)(?=[A-Z_]|$)/.exec(k);
    if (m) return [m[1] || m[2]];
    if (/front\s*left/i.test(k)) return ['FL'];
    if (/front\s*right/i.test(k)) return ['FR'];
    if (/rear\s*left/i.test(k)) return ['RL'];
    if (/rear\s*right/i.test(k)) return ['RR'];
    if (/front|VA\b|Vorderachse/i.test(k)) return ['FL', 'FR'];
    if (/rear|HA\b|Hinterachse/i.test(k)) return ['RL', 'RR'];
    return [];
}
/** Every target pressure in a TPMS value (members a few levels deep): { FL: raw, ... }. Pure. */
function tyreTargets(v, out, depth, targetCtx) {
    out = out || {};
    if (!v || typeof v !== 'object' || (depth || 0) > 3) return out;
    Object.keys(v).forEach((k) => {
        const x = v[k], t = targetCtx || isTargetName(k);
        if (isNum(x) && t && !/actual/i.test(k)) cornersOf(k).forEach((c) => { out[c] = x; });
        else if (x && typeof x === 'object') tyreTargets(x, out, (depth || 0) + 1, t);
    });
    return out;
}
/** Target-pressure names in the car's description of the TPMS service (any JSON shape), or [] when it can't be read. */
function targetNames(log) {
    let cfg = null;
    try { cfg = require('./kit/signals').loadConfig(TPMS_IF); } catch (e) { log.info('tyre targets: no TPMS description here (' + e.message + ')'); return []; }
    const names = new Set();
    const walk = (o, d) => {
        if (d > 12 || o === null || o === undefined) return;
        if (typeof o === 'string') { if (/^[A-Za-z][A-Za-z0-9_]{3,80}$/.test(o) && isTargetName(o)) names.add(o); return; }
        if (typeof o !== 'object') return;
        Object.keys(o).forEach((k) => { if (isTargetName(k)) names.add(k); walk(o[k], d + 1); });
    };
    walk(cfg, 0);
    const out = Array.from(names);
    log.info('tyre targets: the TPMS description names ' + (out.length ? out.join(', ') : 'no target pressure'));
    return out;
}
const MEDIA_TYPES = { 1: 'ARTIST', 2: 'ALBUM', 3: 'TITLE' };

const FRESH_MS = 3000;                                    // a boost reading older than this is not used
const HV_SOC = { ecu: 0x07, did: 'DDBC', bytes: 2, at: 0, factor: 0.1, offset: 0, min: 0, max: 100, timeoutMs: 1000 };
const FUEL_OBD = { obd: '2F', bytes: 1, at: 0, factor: 100 / 255, offset: 0, min: 0, max: 100, timeoutMs: 1000 };
const HV_EVERY_MS = 5000, HV_PROBE_MS = 60000, HV_STALE_MS = 20000;
const FUEL_EVERY_MS = 10000, FUEL_RETRY_MS = 300000, FUEL_STALE_MS = 60000;
const OILP_EVERY_MS = 500, OILP_RETRY_MS = 30000, OILP_STALE_MS = 10000;
// the electric range until 3 % of charge has been driven on electric power: about 50 km on a full charge
const EV_KM_PER_PCT = 0.5, EV_MIN_PCT = 3, EV_KEEP_KM = 150;

/**
 * FES's drive mode (names or wire numbers) as what the badge says, or null for none or a value not known. The 330e's
 * eDrive modes come as 15..22 and 28; the badge's first word is the mode, the rest its qualifier in smaller type:
 *   17 HYBRID (standard)  18 HYBRID ECO PRO  20 ELECTRIC (standard)  21 ELECTRIC INDIVIDUAL
 *   15 SPORT (standard)   16 SPORT INDIVIDUAL  28 XTRABOOST  22 BATTERY CONTROL
 * 23 (Sport+ on other plug-ins) reads as XTRABOOST too: the 330e has no Sport+, and XtraBoost is its step past Sport.
 * Other cars' codes (1..10: Sport, Comfort, Eco Pro, Adaptive) keep their own names.
 */
const MODE_NAMES = {
    1: 'SPORT_DYNAMIC', 2: 'SPORT_EXPERT', 3: 'SPORT_INDIVIDUAL', 4: 'COMFORT', 5: 'COMFORT_PLUS', 6: 'COMFORT_INDIVIDUAL',
    7: 'ECO_PRO_EFFICIENT', 8: 'ECO_PRO_PLUS', 9: 'ECO_PRO_INDIVIDUAL', 10: 'ADAPTIVE',
    15: 'PHEV_SPORT_STANDARD', 16: 'PHEV_SPORT_INDIVIDUAL', 17: 'PHEV_HYBRID_STANDARD', 18: 'PHEV_HYBRID_ECO',
    19: 'PHEV_HYBRID_COMFORT', 20: 'PHEV_ELECTRIC_STANDARD', 21: 'PHEV_ELECTRIC_INDIVIDUAL', 22: 'PHEV_BATTERYCONTROL',
    23: 'PHEV_SPORT_PLUS', 28: 'BOOST',
};
function modeLabel(raw) {
    const v = typeof raw === 'string' && /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : raw;
    let u = typeof v === 'number' ? MODE_NAMES[v] : typeof v === 'string' ? v.trim().toUpperCase() : null;
    if (!u) return null;
    const phev = /^PHEV_/.test(u);
    u = u.replace(/^PHEV_/, '');
    const plus = /PLUS|EXPERT/.test(u), ind = /INDIVIDUAL/.test(u);
    if (u === 'BOOST' || /XTRA/.test(u) || (phev && u === 'SPORT_PLUS')) return 'XTRABOOST';
    if (u.indexOf('SPORT') === 0) return plus ? 'SPORT+' : ind ? 'SPORT INDIVIDUAL' : 'SPORT';
    if (u.indexOf('HYBRID') === 0) return /ECO/.test(u) ? 'HYBRID ECO PRO' : 'HYBRID';
    if (u.indexOf('ELECTRIC') === 0) return ind ? 'ELECTRIC INDIVIDUAL' : 'ELECTRIC';
    if (u.indexOf('BATTERY') === 0) return 'BATTERY CONTROL';
    if (u.indexOf('ECO') === 0 || u.indexOf('EFFICIEN') === 0) return plus ? 'ECO PRO+' : 'ECO PRO';
    if (u.indexOf('COMFORT') === 0) return plus ? 'COMFORT+' : 'COMFORT';
    if (u.indexOf('ADAPTIVE') === 0) return 'ADAPTIVE';
    return null;
}
/** Electric and Electric individual: the modes with the engine kept off. */
const isElectric = (m) => typeof m === 'string' && m.indexOf('ELECTRIC') === 0;
/** M cars: MDrive controlDisplayMSystems.controlDisplayEngineMode (1 Efficient, 2 Sport, 3 Sport+; name or number). */
function mModeLabel(v) {
    let n = v && typeof v === 'object' ? v.controlDisplayEngineMode : v;
    if (typeof n === 'string') n = /^\d+$/.test(n.trim()) ? Number(n.trim()) : { KOMFORT: 1, SPORT: 2, SPORT_PLUS: 3 }[n.trim().toUpperCase()];
    return n === 1 ? 'EFFICIENT' : n === 2 ? 'SPORT' : n === 3 ? 'SPORT+' : null;
}
const PROGRAMS = { S_MINUS_PROGRAMM: 'S', M_MINUS_PROGRAMM: 'M', 1: 'S', 2: 'M' };

class DcData {
    /** ctx: the kit's (log, settings, signals, spec, dataDir). onBc(): the BC button was pressed. onState(): the switch-off
     *  guard changed (hold / drop). */
    constructor(ctx, hooks) {
        this.ctx = ctx;
        this.log = ctx.log;
        this.cfg = (ctx.spec && ctx.spec.config) || {};
        this.hooks = hooks || {};
        this.fuelL = null; this.rangeKm = null; this.fuelPct = null; this.fuelPctAt = 0;
        this.tyreRaw = {}; this.tyreTargetRaw = {}; this.tyreKeysLogged = false; this.carUnits = { press: null, temp: null, psiSeen: false };
        this.ambient = null;
        this.boostFes = null; this.boostFesAt = 0; this.boostDme = null; this.boostDmeAt = 0;
        this.oilP = null; this.oilPAt = 0;
        this.hvSoc = null; this.hvSocAt = 0; this.hvSeen = false;
        this.mode = null; this.fesWorks = false; this.mDrive = false; this.modeRaw = null;
        this.program = null;
        this.media = { title: '', artist: '', elapsed: 0, total: 0, at: 0, moved: 0 };
        this.mediaLogged = 0;
        this.wants = { boost: false, oilP: false, hv: false };   // what the theme shows now (dc_cluster.js sets it)
        this.evFile = path.join(ctx.dataDir || '.', 'evrange.json');
        this.ev = { km: 0, pct: 0 };
        try { const e = JSON.parse(fs.readFileSync(this.evFile, 'utf8')); if (isNum(e.km) && isNum(e.pct)) this.ev = e; } catch (e) { /* none yet */ }
        this.evLast = null;

        this.limit = new LimitSign(this.log);
        this.bc = new BcButton(() => { if (this.hooks.onBc) this.hooks.onBc(); });
        this.vstate = new VehicleState(this.log, () => { if (this.hooks.onState) this.hooks.onState(); });

        const extra = {
            'de.bmw.infrastructure.VehicleCondition': { VehicleCondition: (v) => this.vstate.feed(v) },
            'de.bmw.infotainment.KombiIF': {
                statusRangeTankStatus: (v) => {
                    const fl = v && v.fluidLevelFuelTank, r = v && v.range;
                    this.fuelL = isNum(fl) && fl >= 0 && fl < 255 ? fl : null;
                    this.rangeKm = isNum(r) && r >= 0 && r < 4095 ? r : null;
                },
            },
            [TPMS_IF]: {
                $pollMs: 10000,
                statusTyrePressure: (v) => {
                    CORNERS.forEach((k) => { this.tyreRaw[k] = v && v['actualValuePressureTyre' + k + 'H']; });
                    if (!this.tyreKeysLogged && v && typeof v === 'object') {
                        this.tyreKeysLogged = true;
                        this.log.info('tyre pressure members: ' + String(JSON.stringify(v)).slice(0, 400));
                    }
                    this._tyreTargets('statusTyrePressure', v);
                },
            },
            'de.bmw.infotainment.vehicle.Vehicle': {
                statusNewCurrentUnitsStatusExt: (v) => {
                    const press = unitName(PRESS_UNITS, v && v.unitOfMeasurementAirPressure), temp = unitName(TEMP_UNITS, v && v.unitOfMeasurementTemperature);
                    if (press === this.carUnits.press && temp === this.carUnits.temp) return;
                    this.carUnits.press = press; this.carUnits.temp = temp;
                    this.log.info('car units: pressure ' + (press || '?') + ', temperature ' + (temp || '?'));
                },
            },
            'de.bmw.infotainment.misc.MDrive': {
                controlDisplayMSystems: (v) => {
                    const m = mModeLabel(v);
                    if (!m || this.fesWorks) return;
                    if (!this.mDrive) this.log.info('drive mode: from M Drive (M Setup\'s engine mode)');
                    this.mDrive = true;
                    this.mode = m;
                },
                dataDisplayGearbox: (v) => { this.program = PROGRAMS[v && v.displayProgramGearbox] || null; },
            },
            'de.bmw.infrastructure.EnvironmentalInformation': {
                ExteriorTemperature: (v) => { const t = v && v.temperatureExterior; this.ambient = isNum(t) && t !== 255 ? t * 0.5 - 40 : null; },
            },
            'de.bmw.infotainment.drivingexcitement.FES': {
                statusSwitchDriveDynamicSport2: (v) => {
                    const raw = v && v.displayBoostPressure;
                    if (!isNum(raw) || raw === 255) return;
                    this.boostFes = raw * 0.01; this.boostFesAt = Date.now();
                },
                statusFESVehicleDynamicSwitchHMI: (v) => {
                    const raw = v && v.actualValueModeDrivingExperience, m = modeLabel(raw);
                    if (!m) {
                        const t = String(JSON.stringify(raw)).slice(0, 60);
                        if (t !== this.modeRaw) { this.modeRaw = t; this.log.info('drive mode not recognised: ' + t); }
                        return;
                    }
                    const t = String(JSON.stringify(raw)).slice(0, 60);
                    if (t !== this.modeRaw) { this.modeRaw = t; this.log.info('drive mode: ' + m + ' (code ' + t + ')'); }
                    if (m.indexOf('COMFORT') !== 0) this.fesWorks = true;   // not an M car whose FES is stuck on Comfort
                    if (this.mDrive && !this.fesWorks) return;
                    this.mode = m;
                },
            },
        };
        extra[LIMIT_IF] = {};
        extra[LIMIT_IF][LIMIT_EVENT] = (v) => this.limit.feed(v);
        extra[LIGHT_IF] = { IndicatorSteeringColumn: (v) => this.bc.value(v), IndicatorSteeringColumnComplete: (v) => this.bc.value(v) };
        // now playing: added last, so the one-at-a-time SOME/IP setup reaches every vehicle signal before it
        extra[MEDIA_IF] = {
            $instance: 'HMI_CID',
            playerMetadata: (v) => this._media('meta', v),
            trackProgress: (v) => this._media('progress', v),
        };
        // the target pressures' own fields, by the names the car's TPMS description gives (statusTyrePressure is watched already)
        targetNames(this.log).filter((n) => /^status/.test(n) && !extra[TPMS_IF][n]).forEach((n) => {
            extra[TPMS_IF][n] = (v) => this._tyreTargets(n, v);
        });
        this.car = new Car(ctx, ['rpm', 'speed', 'temps', 'gear', 'clusterGear'], extra);
        this.car.setRedline(ctx.settings.get('redline') || 7000);
        this.car.onSample(() => {}, () => { this.evLast = null; });
    }

    start() { this._startDiag(); }

    stop() {
        clearInterval(this.diagTimer);
        this.vstate.stop();
    }

    demo() { return !!this.car.data().demo; }

    /** Setting "phev" (a 330e and other plug-in hybrids): the battery is there from the start, read all the time. */
    phev() { return this.ctx.settings.get('phev') !== false; }

    /** The live snapshot. Every number SI (km/h, °C, bar, km, litres), null when there is no reading. */
    snapshot() {
        const d = this.car.data(), demo = !!d.demo, now = Date.now();
        const t = now / 1000;
        const s = {
            demo,
            rpm: isNum(d.rpm) ? d.rpm : null,
            speed: isNum(d.speed) ? d.speed : null,
            coolant: isNum(d.coolant) ? d.coolant : null,
            oil: isNum(d.oil) ? d.oil : null,
            gear: this._gear(d),
            boost: this._boost(d),
            oilP: isNum(this.oilP) && now - this.oilPAt < OILP_STALE_MS ? this.oilP : null,
            hvSoc: isNum(this.hvSoc) && now - this.hvSocAt < HV_STALE_MS ? this.hvSoc : null,
            rangeKm: this.rangeKm,
            fuel: this._fuel(),
            tyres: CORNERS.map((k) => this._tyreBar(this.tyreRaw[k])),
            tyreTargets: CORNERS.map((k) => this._tyreBar(this.tyreTargetRaw[k])),
            ambient: this.ambient,
            mode: this.mode,
            media: this.media.title ? { title: this.media.title, artist: this.media.artist, elapsed: this._elapsed(), total: this.media.total } : null,
            hybrid: this.hvSeen || this.phev(),
            limit: this.limit.now(),
        };
        if (demo) {
            // the kit's demo drive has revs, speed, temperatures and the gear: steady made-up values for the rest
            if (s.boost === null) s.boost = isNum(d.rpm) ? Math.max(0, Math.min(1.25, (d.rpm - 1800) / 4200 * 1.25)) * (d.torque > 200 ? 1 : 0.2) : 0;
            if (s.oilP === null) s.oilP = isNum(d.rpm) ? 1.6 + Math.min(1, d.rpm / 6000) * 3.2 : 2;
            if (s.hvSoc === null) s.hvSoc = 64;
            if (s.rangeKm === null) s.rangeKm = 420;
            if (s.fuel === null) s.fuel = 0.62;
            s.tyres = s.tyres.map((p, i) => (p === null ? [2.4, 2.4, 2.6, 1.7][i] : p));
            s.tyreTargets = s.tyreTargets.map((p, i) => (p === null ? [2.3, 2.3, 2.5, 2.5][i] : p));   // made up, for the demo
            if (s.ambient === null) s.ambient = 7;
            if (s.mode === null) s.mode = Math.floor(t / 20) % 3 === 0 ? 'HYBRID' : 'SPORT';
            if (!s.media) s.media = { title: 'Midnight Drive', artist: 'The Night Shift', elapsed: (t % 214), total: 214 };
            s.hybrid = true;
            if (!s.limit) s.limit = this.ctx.settings.get('units') === 'metric' ? { shown: 80, unit: 'kmh' } : { shown: 45, unit: 'mph' };
        }
        // a plug-in hybrid driving on its battery: the engine stopped (no revs) while the car is ready or rolling
        const ready = this.vstate.state === 10;
        s.eDrive = this.phev() && !(s.rpm >= 300) && (ready || s.speed > 0.5 || (demo && isElectric(s.mode)));
        s.evRangeKm = isNum(s.hvSoc) ? s.hvSoc * this._kmPerPct() : null;
        return s;
    }

    /** The gear as the big box shows it: P, R, N, the gear number in drive (D before the car names one), or null. */
    _gear(d) {
        if (d.stage === 'P' || d.stage === 'R' || d.stage === 'N') return d.stage;
        if (d.gear === -1) return 'R';
        if (d.gear > 0) return String(d.gear);
        if (d.gear === 0) return d.speed > 3 ? 'N' : (d.stage === 'D' ? 'D' : 'P');
        return d.stage === 'D' ? 'D' : null;
    }

    _boost(d) {
        const now = Date.now();
        if (isNum(this.boostFes) && now - this.boostFesAt < FRESH_MS) return this.boostFes;
        if (isNum(this.boostDme) && now - this.boostDmeAt < FRESH_MS) return this.boostDme;
        return null;
    }

    /** Fuel 0..1: the engine unit's percentage when it gives one, else litres over the tank size (setting). */
    _fuel() {
        if (isNum(this.fuelPct) && Date.now() - this.fuelPctAt < FUEL_STALE_MS) return this.fuelPct / 100;
        const tank = Number(this.ctx.settings.get('tankLitres')) || 65;
        return isNum(this.fuelL) ? Math.min(1, this.fuelL / tank) : null;
    }

    /** Target pressures found in a TPMS value: kept per tyre, logged when they change. */
    _tyreTargets(field, v) {
        const t = tyreTargets(field === 'statusTyrePressure' ? v : { [field]: v }, {}, 0, field !== 'statusTyrePressure' && isTargetName(field));
        const keys = Object.keys(t).filter((k) => isNum(t[k]) && t[k] > 0 && t[k] < 65532);
        if (!keys.length) return;
        const before = JSON.stringify(this.tyreTargetRaw);
        keys.forEach((k) => { this.tyreTargetRaw[k] = t[k]; });
        if (JSON.stringify(this.tyreTargetRaw) !== before) {
            this.log.info('tyre targets from ' + field + ': ' + CORNERS.map((k) => {
                const b = this._tyreBar(this.tyreTargetRaw[k]);
                return k + ' ' + (isNum(b) ? b.toFixed(2) + ' bar' : '--');
            }).join(', '));
        }
    }

    /** A TPMS raw (0.1 x the car's unit, 65532 and up = none) in bar: by the car's unit when known, else by the range of
     *  plausible tyre pressures it falls in (bar 0.5..6, psi 7..60, kPa 60..600). */
    _tyreBar(raw) {
        if (!isNum(raw) || raw < 0 || raw >= 65532) return null;
        const v = raw / 10, k = PRESS_TO_BAR[this.carUnits.press];
        if (k) return v * k;
        if (v >= 0.5 && v <= 6) return v;
        if (v >= 7 && v < 60) return v / 14.5038;
        if (v >= 60 && v <= 600) return v / 100;
        return v;
    }

    _kmPerPct() {
        return this.ev.pct >= EV_MIN_PCT && this.ev.km > 0 ? Math.min(3, Math.max(0.15, this.ev.km / this.ev.pct)) : EV_KM_PER_PCT;
    }

    /** Learn the km per % of charge: between two readings, while moving on electric power alone (revs under 300). */
    _evLearn(soc, t) {
        const L = this.evLast;
        this.evLast = { t, soc };
        if (!L) return;
        const d = this.car.data(), dt = t - L.t;
        if (dt <= 0 || dt > 15000 || !isNum(d.speed) || d.speed < 5 || !isNum(d.rpm) || d.rpm >= 300) return;
        const used = L.soc - soc;
        if (used < -2) return;                                  // charging, not driving
        this.ev.km += d.speed * dt / 3600000; this.ev.pct += used;
        if (this.ev.km > EV_KEEP_KM) { const k = EV_KEEP_KM / this.ev.km; this.ev.km *= k; this.ev.pct *= k; }
        if (!this.evSaved || t - this.evSaved > 60000) {
            this.evSaved = t;
            try { fs.writeFileSync(this.evFile, JSON.stringify(this.ev)); } catch (e) { this.log.warn('electric range: cannot save (' + e.message + ')'); }
        }
    }

    _media(kind, v) {
        if (!v || typeof v !== 'object') return;
        if (v.sink !== undefined && v.sink !== 0 && v.sink !== 'FRONT') return;
        const m = this.media;
        if (++this.mediaLogged <= 6) this.log.info('media ' + kind + ': ' + JSON.stringify(v).slice(0, 300));
        if (kind === 'meta') {
            const text = (x) => String(x === undefined || x === null ? '' : x).trim();
            const type = (x) => MEDIA_TYPES[x] || String(x || '').toUpperCase();
            const lines = [[text(v.firstLineText), type(v.firstLineType)], [text(v.secondLineText), type(v.secondLineType)]];
            let title = '', artist = '';
            lines.forEach((l) => { if (!l[0]) return; if (l[1] === 'TITLE' && !title) title = l[0]; else if (l[1] === 'ARTIST' && !artist) artist = l[0]; });
            if (!title) title = (lines.find((l) => l[0] && l[1] !== 'ARTIST' && l[0] !== artist) || [''])[0];
            if (!artist) artist = (lines.find((l) => l[0] && l[0] !== title) || [''])[0];
            if (!title && v.threeRowText) {
                const rows = String(v.threeRowText).split(/[\r\n]+/).map(text).filter(Boolean);
                title = rows[0] || ''; artist = rows[1] || '';
            }
            if (title !== m.title || artist !== m.artist) { m.elapsed = 0; m.total = 0; m.moved = 0; }
            m.title = title; m.artist = artist;
        } else {
            const e = Number(v.elapsed), t = Number(v.total);
            if (!isFinite(e) || !isFinite(t) || v.hasProgress === false) { m.total = 0; return; }
            const k = t > 10800 ? 1000 : 1;                     // a total that big is in ms
            if (e / k !== m.elapsed) m.moved = Date.now();
            m.elapsed = e / k; m.total = t / k; m.at = Date.now();
        }
    }

    _elapsed() {
        const m = this.media;
        if (!m.total) return null;
        const run = Date.now() - m.moved < 2500 ? (Date.now() - m.at) / 1000 : 0;
        return Math.min(m.total, m.elapsed + run);
    }

    /** The read-only diagnostic link: boost, oil pressure, fuel % and the hybrid battery, each only while it is wanted. */
    _startDiag() {
        const dme = this.cfg.dme || {};
        const list = (k) => (Array.isArray(dme[k]) ? dme[k] : []);
        let rd;
        try {
            const { ReadOnlyDiag } = require('./kit/readonly-diag');
            const { DidReader } = require('./kit/dids');
            const link = new ReadOnlyDiag(this.ctx.signals, this.log, { silentAfter: Infinity });
            Promise.resolve().then(() => link.init()).catch((e) => this.log.info('engine unit link not available: ' + (e && e.message || e)));
            rd = new DidReader(link, { ecu: dme.ecu || 18 });
        } catch (e) { this.log.info('diagnostic readings off: ' + (e && e.message || e)); return; }
        let busy = false, baro = 101.3, baroAt = 0;
        const ask = { fuel: 0, hv: 0, oilP: 0 }, miss = { fuel: 0, hv: 0, oilP: 0 };
        this.diagTimer = setInterval(() => {
            if (busy || this.demo()) return;
            const now = Date.now();
            const want = {
                fuel: now - ask.fuel >= (miss.fuel >= 3 ? FUEL_RETRY_MS : FUEL_EVERY_MS),
                // the hybrid battery: every 5 s while shown (always on a plug-in hybrid: the bottom row has it); else probed
                // once a minute, so the BC button learns there is one
                hv: now - ask.hv >= ((this.wants.hv || this.phev()) && miss.hv < 3 ? HV_EVERY_MS : HV_PROBE_MS),
                oilP: this.wants.oilP && list('oilP').length > 0 && now - ask.oilP >= (miss.oilP >= 3 ? OILP_RETRY_MS : OILP_EVERY_MS),
                boost: this.wants.boost && list('boost').length > 0 && now - this.boostFesAt >= FRESH_MS,
            };
            if (!want.fuel && !want.hv && !want.oilP && !want.boost) return;
            busy = true;
            (async () => {
                if (want.fuel) {
                    ask.fuel = now;
                    const v = await rd.read(FUEL_OBD);
                    if (isNum(v)) { if (miss.fuel >= 3 || !isNum(this.fuelPct)) this.log.info('fuel level: ' + v.toFixed(0) + ' % from the engine unit'); this.fuelPct = v; this.fuelPctAt = Date.now(); miss.fuel = 0; }
                    else if (++miss.fuel === 3) this.log.info('fuel level: no OBD 2F from the engine unit; litres over the tank size instead');
                }
                if (want.hv) {
                    ask.hv = now;
                    const v = await rd.read(HV_SOC);
                    if (isNum(v)) {
                        if (!this.hvSeen) this.log.info('hybrid battery: ' + v.toFixed(1) + ' % (SME 0x07, DDBC): the BC button adds its view');
                        this.hvSeen = true; this.hvSoc = v; this.hvSocAt = Date.now(); miss.hv = 0;
                        this._evLearn(v, this.hvSocAt);
                    } else miss.hv++;
                }
                if ((want.oilP || want.boost) && now - baroAt > 60000 && list('baro').length) {
                    baroAt = now;
                    const b = await rd.value('baro', list('baro'));
                    if (isNum(b)) baro = b;
                }
                if (want.oilP) {
                    ask.oilP = now;
                    const o = await rd.value('oilP', list('oilP'));          // absolute kPa
                    if (isNum(o)) { this.oilP = Math.max(0, (o - baro) / 100); this.oilPAt = Date.now(); miss.oilP = 0; }
                    else if (++miss.oilP === 3) this.log.info('oil pressure: the engine unit answers none of the config.dme.oilP candidates; asked every 30 s');
                }
                if (want.boost) {
                    const m = await rd.value('boost', list('boost'));
                    if (isNum(m)) { this.boostDme = (m - baro) / 100; this.boostDmeAt = Date.now(); }
                }
            })().catch((e) => this.log.info('diagnostic read: ' + (e && e.message || e))).then(() => { busy = false; });
        }, 200);
    }
}

DcData.modeLabel = modeLabel;
DcData.isElectric = isElectric;
DcData.tyreTargets = tyreTargets;
DcData.cornersOf = cornersOf;
module.exports = DcData;
