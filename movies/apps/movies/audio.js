'use strict';
/**
 * audio.js - a film's sound to the car's speakers, through mgu-pcm (third_party/ffmpeg/mgu-pcm.c).
 *
 * The decoder (ffmpeg) writes 48 kHz 16-bit stereo; mgu-pcm writes it to an ALSA device of the head unit and says
 * how far the speakers are ("pos FRAMES" every 50 ms), which is the film's clock. Two ways to it:
 *
 *   direct   mgu-pcm run by the app itself (its uid must be allowed to open the device: group mgu_alsa)
 *   service  a root service already running mgu-pcm serve (kit/movies-audio): the app connects to its socket. The
 *            car kit installs it: on iDrive 7 an app's own user is refused ("No such device")
 *
 * On iDrive 7 the device is heard only while the car's audio manager has its source on the speakers: `prepare`
 * (speakers.js) sees to that before the device is opened.
 *
 * Devices (as other community players found them, see the README of the Movies app):
 *   iDrive 7  plug:smartx:CarLifeMedia_CF_48_STEREO                                    (2 channels)
 *   iDrive 8  plug:smartx:MediaSink_AudioOut_Front_CF_48_COMBINED_STEREO_MULTICHANNEL  (8: L/R on every pair)
 *
 *   const out = new AudioOut({ bin, log });
 *   const s = out.start(device, ffmpegStdout)   // s.on('open' | 'pos' (frames) | 'end' | 'err' (text))
 *   s.stop()
 */
const net = require('net');
const fs = require('fs');
const { spawn } = require('child_process');
const EventEmitter = require('events');

const RATE = 48000, CH = 2;
const DEVICES = {
    // bufMs: the input's own buffer (3 periods of 1024 frames); route: through the audio manager (speakers.js)
    carlife: { dev: 'plug:smartx:CarLifeMedia_CF_48_STEREO', outch: 2, name: 'iDrive 7 media', bufMs: 64, route: true },
    media8: { dev: 'plug:smartx:MediaSink_AudioOut_Front_CF_48_COMBINED_STEREO_MULTICHANNEL', outch: 8, name: 'iDrive 8 media' },
    default: { dev: 'default', outch: 2, name: 'ALSA default' },
};
const SOCKET = '/run/mgu-pcm/pcm.sock';

/** One stream: PCM from src (a readable) to the device; events from mgu-pcm's lines. */
class Stream extends EventEmitter {
    constructor() { super(); this.done = false; this.opened = false; this.frames = 0; this.buf = ''; }
    _lines(chunk) {
        this.buf += chunk.toString('utf8');
        let i;
        while ((i = this.buf.indexOf('\n')) >= 0) {
            const line = this.buf.slice(0, i).trim();
            this.buf = this.buf.slice(i + 1);
            if (!line || this.done) continue;
            if (line.indexOf('pos ') === 0) { this.frames = Number(line.slice(4)) || 0; this.emit('pos', this.frames); }
            else if (line.indexOf('open ') === 0) { this.opened = true; this.emit('open', line.slice(5)); }
            else if (line === 'end') this._finish('end');
            else if (line.indexOf('err ') === 0) this._finish('err', line.slice(4));
        }
    }
    _finish(ev, arg) {
        if (this.done) return;
        this.done = true;
        this.emit(ev, arg);
    }
}

class AudioOut {
    constructor(o) {
        this.bin = o.bin;            // folder of mgu-pcm (executable)
        this.log = o.log;
        this.route = null;           // the way that worked last: 'direct' | 'service'
        this.failed = {};            // route -> why it did not
        this.prepare = null;         // (dev) => a promise waited for before the device is opened
    }
    static devices() { return DEVICES; }

    /** The device for setting value v ('auto' picks by the HMI: id8). null: no sound. */
    static device(v, id8) {
        if (v === 'off') return null;
        if (v === 'auto' || !DEVICES[v]) return id8 ? DEVICES.media8 : DEVICES.carlife;
        return DEVICES[v];
    }

    _service() { try { return fs.statSync(SOCKET).isSocket(); } catch (e) { return false; } }

    /** Routes to try, in order: the one that worked, then direct, then the service where it runs. */
    routes() {
        const all = ['direct'].concat(this._service() ? ['service'] : []);
        return this.route && all.indexOf(this.route) >= 0 ? [this.route].concat(all.filter((r) => r !== this.route)) : all;
    }

    /**
     * Play src (readable: S16LE stereo 48 kHz) to dev ({ dev, outch }). The stream emits 'open' once the
     * device took it, then 'pos'; 'err' when no route got sound out (each tried in turn), 'end' at the end.
     */
    start(dev, src, bufMs) {
        const s = new Stream();
        const routes = this.routes();
        const tryNext = (why) => {
            if (s.stopped) return;
            const r = routes.shift();
            if (!r) { s._finish('err', why || 'no way to the speakers'); return; }
            const ms = dev.bufMs || bufMs;
            const one = r === 'direct' ? this._direct(dev, ms) : this._socket(dev, ms);
            s.inner = one;
            let opened = false;
            one.on('open', (x) => { opened = true; this.route = r; delete this.failed[r]; s.opened = true; s.emit('open', x); src.pipe(one.sink); });
            one.on('pos', (f) => { s.frames = f; s.emit('pos', f); });
            one.on('end', () => s._finish('end'));
            one.on('err', (e) => {
                this.failed[r] = e;
                if (opened) { s._finish('err', e); return; }
                this.log.info('movies: sound via ' + r + ' failed: ' + e);
                tryNext(r + ': ' + e);
            });
        };
        s.stop = () => {
            s.stopped = true;
            try { src.unpipe(); } catch (e) { /* ok */ }
            if (s.inner) s.inner.kill();
            s.done = true;
        };
        // the source is held until the device is open (its data waits in the pipe: the decoder slows down)
        src.pause();
        Promise.resolve(this.prepare ? this.prepare(dev) : null).then(() => tryNext(), () => tryNext());
        return s;
    }

    _direct(dev, bufMs) {
        const s = new Stream();
        let p;
        try {
            p = spawn(this.bin + '/mgu-pcm', ['play', dev.dev, String(RATE), String(CH), String(dev.outch), String(bufMs || 120)], { stdio: ['pipe', 'pipe', 'pipe'] });
        } catch (e) { setImmediate(() => s._finish('err', e.message)); s.kill = () => {}; s.sink = null; return s; }
        s.sink = p.stdin;
        p.stdin.on('error', () => {});
        p.stdout.on('data', (d) => s._lines(d));
        let errText = '';
        p.stderr.on('data', (d) => { errText = (errText + d).slice(-300); });
        p.on('error', (e) => s._finish('err', e.message));
        p.on('exit', (code, sig) => s._finish(code ? 'err' : 'end', (errText.trim() || 'mgu-pcm exited ' + (code !== null ? code : sig))));
        s.kill = () => { s.done = true; try { p.kill('SIGKILL'); } catch (e) { /* gone */ } };
        return s;
    }

    _socket(dev, bufMs) {
        const s = new Stream();
        const c = net.connect(SOCKET);
        s.sink = c;
        c.on('connect', () => c.write(['play', dev.dev, RATE, CH, dev.outch, bufMs || 120].join(' ') + '\n'));
        c.on('data', (d) => s._lines(d));
        c.on('error', (e) => s._finish('err', e.message));
        c.on('close', () => s._finish('end'));
        s.kill = () => { s.done = true; try { c.destroy(); } catch (e) { /* gone */ } };
        return s;
    }
}

module.exports = { AudioOut, RATE, CH, SOCKET, DEVICES };
