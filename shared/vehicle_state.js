'use strict';
/**
 * vehicle_state.js - the switch-off guard (both apps), after cauliflowermossgrape's Redline (apps/redline/hud.js
 * holdOff / switchingOff, README "The mapping guard", MIT).
 *
 * cluster-render counts the cluster's display service going away within 10 s of a HUD layer being mapped as a
 * "strike"; two strikes turn the HUD off for good (until cluster-render is updated or its guard reset). At the car's
 * switch-off the cluster goes away, so a layer mapped just then earns a strike. So:
 *   - no NEW layer is made while BMW's vehicle state is 5 or lower (off / parked / living), 8 (drive readiness
 *     starting) or 12 (drive readiness ending), or is a state we don't know (15 "no value" among them: the last known
 *     one may be stale);
 *   - layers already up are dropped at 12 or 5 and lower, so cluster-render (and our client's replay after a
 *     reconnect) has nothing to map again as the cluster goes; at 8 or an unknown state they stay;
 *   - when the state is back to normal (7 ignition on, 10 drive-ready) the layout is built again.
 * None of that may keep the theme away from a car that is on:
 *   - at the start the first state is waited for, FIRST_MS at most (DC starts before the head unit is all up, and a layer
 *     made in a parked car would earn the strike);
 *   - 8 and an unknown state hold for SHORT_MS at most (an unknown one after a state of a car that is off: as that one);
 *   - revs or speed that keep coming for RUNNING_MS after the state changed (running()) prove that the car is on, whatever
 *     the last state says, until the next one.
 * A car (or the bench) that never sends the state is not held back at all, as before this guard; that is logged once.
 *
 * The state: de.bmw.infrastructure.VehicleCondition / VehicleCondition.statusConditionVehicle, names or wire numbers
 * (kit/runtime/car.js conditionOf: 1 PARKEN_BN_NIO, 2 PARKEN_BN_IO, 3 STANDFUNKTIONEN_KUNDE_NICHT_IM_FZG, 5 WOHNEN,
 * 7 PRUEFEN_ANALYSE_DIAGNOSE, 8 FAHRBEREITSCHAFT_HERSTELLEN, 10 FAHREN, 12 FAHRBEREITSCHAFT_BEENDEN).
 *
 *   const vs = new VehicleState(log, onChange)   // onChange() when hold() or drop() changes
 *   extra['de.bmw.infrastructure.VehicleCondition'] = { VehicleCondition: (v) => vs.feed(v) }
 *   vs.absent()  no such signal in this car: nothing to wait for
 *   vs.running(at)  when (mono ms) revs over idle or a speed last came, or null; as often as convenient
 *   vs.hold()  -> true: make no new layer now          vs.drop() -> true: drop the layers that are up
 *   vs.text()  -> "vehicle state 12" for the status line
 * Plain Node 8 (the car's 8.16.2). Never throws out of feed().
 */
const Car = require('./kit/car');
const { mono } = require('./kit/clock');

const NOT_SEEN_LOG_MS = 30000;   // no state by then: say once that nothing is held back
const FIRST_MS = 3000;           // the first state is waited for so long
const SHORT_MS = 5000;           // 8 and an unknown state hold so long
const RUNNING_MS = 3000;         // revs or speed coming for so long: the car is on
const isNum = (v) => typeof v === 'number' && isFinite(v);

class VehicleState {
    constructor(log, onChange) {
        this.log = log;
        this.onChange = onChange || (() => {});
        this.state = undefined;      // the last KNOWN state (number)
        this.known = null;           // null: nothing sent yet; false: the last one sent isn't a state we know
        this.raw = null;
        this.seen = [];              // raw values logged so far (each once)
        this.at = mono();            // since when the state is what it is
        this.none = false;           // absent()
        this.runs = null;            // running(): since when revs or speed come, in this state
        this.sure = false;           // ...for long enough: the car is on
        this.was = this._key();
        this.timer = setTimeout(() => {
            if (this.known === null) this.log.info('vehicle state: not seen (bench, or a car that does not send it); layers are not held back at switch-off');
        }, NOT_SEEN_LOG_MS);
        if (this.timer.unref) this.timer.unref();
        this._later(FIRST_MS);
    }

    /** One VehicleCondition notification. */
    feed(v) {
        try {
            const raw = v && v.statusConditionVehicle;
            if (raw === undefined || raw === null) return;
            const n = Car.conditionOf ? Car.conditionOf(raw) : (isNum(raw) ? raw : undefined);
            if (this.seen.length < 16 && this.seen.indexOf(String(raw)) < 0) {
                this.seen.push(String(raw));
                this.log.info('vehicle state: ' + JSON.stringify(raw) + (n === undefined ? ' (not known: no new layer for ' + SHORT_MS / 1000 + ' s)' : ''));
            }
            if (this.known === null || String(raw) !== String(this.raw)) { this.at = mono(); this.runs = null; this.sure = false; this._later(SHORT_MS); }
            this.raw = raw;
            this.known = n !== undefined;
            if (n !== undefined) this.state = n;
            this._changed();
        } catch (e) { this.log.warn('vehicle state: ' + (e && e.message || e)); }
    }

    /** The car has no such signal. */
    absent() {
        if (this.none || this.known !== null) return;
        this.none = true;
        this._changed();
    }

    /** at: when revs over idle or a speed last came (mono ms), or null for neither. */
    running(at) {
        if (this.sure) return;
        if (at === null || !(at > this.at)) { this.runs = null; return; }
        if (this.runs === null) this.runs = at;
        if (at - this.runs < RUNNING_MS || !this.hold()) return;
        this.sure = true;
        this.log.info('vehicle state ' + this.text() + ', but the car runs: layers allowed');
        this._changed();
    }

    /** No new layer now: off / parked (5 and lower) or drive readiness ending (12); for a while, drive readiness starting (8), a
     *  state we don't know, or none seen since the start. */
    hold() {
        const c = this.state, age = mono() - this.at;
        if (this.sure) return false;
        if (this.known === null) return !this.none && age < FIRST_MS;
        if (isNum(c) && (c <= 5 || c === 12)) return true;
        return (this.known === false || c === 8) && age < SHORT_MS;
    }
    /** Drop what is up: drive readiness ending (12) or off (5 and lower), by the last known state (as Redline). */
    drop() {
        const c = this.state;
        return !this.sure && isNum(c) && (c <= 5 || c === 12);
    }
    text() { return this.known === false ? JSON.stringify(this.raw) + ' (not known)' : isNum(this.state) ? String(this.state) : 'not seen'; }
    _key() { return this.drop() ? 'drop' : this.hold() ? 'hold' : 'free'; }

    /** hold() ends by itself after ms: looked at again then. */
    _later(ms) {
        clearTimeout(this.again);
        this.again = setTimeout(() => this._changed(), ms + 20);
        if (this.again.unref) this.again.unref();
    }

    _changed() {
        const k = this._key(), before = this.was;
        if (k === before) return;
        this.was = k;
        this.log.info('vehicle state ' + this.text() + ': ' + (k === 'drop' ? 'layers dropped (the car is switching off)'
            : k === 'hold' ? 'no new layer until the car is on' : 'layers allowed') + ' (was ' + before + ')');
        this.onChange();
    }

    stop() { clearTimeout(this.timer); clearTimeout(this.again); }
}

module.exports = VehicleState;
