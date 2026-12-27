# movies-audio

The Movies app's sound service. The app decodes a film's sound with FFmpeg and needs it played on the car's
speakers through ALSA (iDrive 7: `plug:smartx:CarLifeMedia_CF_48_STEREO`, iDrive 8:
`plug:smartx:MediaSink_AudioOut_Front_CF_48_COMBINED_STEREO_MULTICHANNEL`). Those devices are open to the group
`mgu_alsa` only, which the apps' users are not in. This tool runs `mgu-pcm serve` as a system service: it listens on
`/run/mgu-pcm/pcm.sock`, then gives up root and runs as `nobody` with the groups `mgu_alsa` and `audio`. The app
tries to play directly first and uses the socket when that is refused (`apps/movies/audio.js`).

- `mgu-pcm`: built by `third_party/ffmpeg/build.sh` from `third_party/ffmpeg/mgu-pcm.c` (x86-64, glibc 2.17 or
  later, libasound opened at run time). One client at a time; a new one takes over.
- Protocol: the client sends `play DEVICE RATE CHANNELS OUT_CHANNELS BUFFER_MS\n`, then interleaved S16LE PCM; the
  service answers with lines `open ...`, `pos FRAMES` (what the speakers played) every 50 ms, `end` or `err TEXT`.
- The car kit (`deploy-car.sh`) installs the same program as `mgu-movies-sound.service` instead, and leaves it out
  where this tool is installed.
- Installed through the Store it starts at the next start of the head unit (the Store says so); an update keeps the
  running service and takes effect at the next start.
- Removing it: uninstall it with the deploy tool; the service is gone after the next start of the head unit.

Not tested on a car yet: whether the media channel plays without asking the HMI for audio focus (iDrive 8's
DynamicMediaPlayer does that for other community players) is open.
