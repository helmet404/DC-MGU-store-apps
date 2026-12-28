# DC cluster themes and Movies

Two apps for BMW iDrive, installed through the MGU Store from this one repository:

- **DC cluster themes** (DC for short, `apps/dc`), an instrument cluster theme: the rest of this page.
- **Movies**, a video player for films on a USB stick: see [Movies](#movies) below.

## DC cluster themes

An instrument cluster theme for BMW iDrive 7, set up for a **330e (G20) plug-in hybrid**. It draws over the whole 1920x720 digital cluster:

- a straight blue rev bar along the top;
- the Waze map on the left (BMW's own map when Waze isn't connected), with the speed limit sign (UK, European, US or Canadian), the drive mode, and now playing with its album cover;
- the cruise control or speed limiter, your speed and a big gear on the right, beside gauges the BC button cycles: boost and oil temperature, then coolant and oil pressure, then boost, torque and power;
- a bottom row with range and fuel %, a fuel bar, a car whose tyres turn green or red against the car's target pressure, the battery's charge and electric range (learnt from your own driving), coolant and outside temperature.

**Cluster layout** in the settings shows the same readings in four more looks: [Live Cockpit, Round dials, G80 inspired and M Sport](#cluster-layouts).

**Custom cluster theme** in the settings (or **BMW cluster / DC** on DC's page) switches it off for BMW's own cluster. During a warning, such as a speed camera alert, the car shows its own cluster screens; no app can draw over those, and DC comes back when the warning goes.

![DC cluster themes with the map, on the bench](docs/images/cluster-dc.png)

*The theme as it draws on the bench, with demo readings. The map is a drawn example: on the car it is Waze's, or BMW's own.*

The full description of what each part shows, and where it gets it from, is in [apps/dc/README.md](apps/dc/README.md).

## Cluster layouts

**Cluster layout** in the settings changes the look and nothing else: every layout shows the same readings, settings, warnings, map and now playing.

| Layout | Look |
|---|---|
| **DC** (default) | The rev bar along the top, the map on the left, the speed and a big gear on the right. |
| **Live Cockpit** | Two open neon outlines: the speed scale on the left, the rev scale on the right, the map between them. |
| **Round dials** | Two round dials with needles and the numbers inside, and small round gauges beside them. |
| **G80 inspired** | Two angular scales with a thick lit band, the speed and the revs as big numbers, the gear in blue under the speed. |
| **M Sport** | Two dark plates, each with a segmented bar on top. |

![Live Cockpit on the bench](docs/images/cluster-cockpit.png)

*Live Cockpit*

![Round dials on the bench](docs/images/cluster-dials.png)

*Round dials*

![G80 inspired on the bench](docs/images/cluster-g80.png)

*G80 inspired*

![M Sport on the bench](docs/images/cluster-msport.png)

*M Sport*

## What you need

- A BMW with **iDrive 7** (the MGU head unit) and the **digital instrument cluster**, set up for the **MGU Store**.
- A **GitHub account**. The Store installs apps from GitHub repositories ("sources"), and you sign in to it with GitHub.
- **cluster-render** on the car, from the `robertnisipeanu/idrive-apps` Store source. DC draws on the cluster through it.
- For the map: **waze-on-cluster 0.14.5 or newer**, and a cluster-render newer than 0.8.1. Without them DC shows what is playing in the map's place.

## Install on the car

### 1. Put this folder on GitHub

The Store builds apps from a GitHub repository. It reads `mgu-repo.json` at the top of this folder to find the app in `apps/dc` and build it with `kit/tools/build.py`.

```sh
cd /Users/dhanesh/DC
git init
git add .
git commit -m "DC theme"
git branch -M main
git remote add origin https://github.com/<your-github-user>/DC.git   # make an empty repository called DC on GitHub first
git push -u origin main
```

`.gitignore` keeps new files in `oap-sdk/` and `dist/` out of the repository. This repository still carries an early copy of both from its first commit; the Store doesn't use them. `oap-sdk/` here is a stub that only lets the build run on the Mac; the Store makes the real one on the car. Never ship a build made with the stub, and don't commit a changed `dist/`.

### 2. Sign in on the car

In the MGU Store, go to **Settings > Accounts > Sign in with GitHub** and scan the code with your phone.

### 3. Install cluster-render (and Waze on the cluster)

Add the source `robertnisipeanu/idrive-apps` and install **cluster-render**. For the map, also install **waze-on-cluster** (0.14.5 or newer).

### 4. Remove other cluster themes

Only one app should draw on the cluster. Uninstall any other cluster theme first, including an earlier **Rettilineo** build or **Cluster Themes Pro**. DC starts with the car, and so do they.

### 5. Install DC cluster themes

Add your repository as a source (`helmet404/DC-MGU-store-apps`, on its branch **main**), and install **DC cluster themes**. It starts by itself. Its page on the center screen shows whether it is drawing on the cluster, the map, the drive mode and the tyre pressures in use, with **BMW cluster / DC**, **Next gauges** and **All settings** buttons.

### 6. Check the settings

The defaults are set for a tuned 330e: DC's own layout, mph, °C and psi, UK speed limit signs, gauge bars for a tuned car (**Gauge bars** has a standard 330e too), red zone from 6,500 rpm, 40 L tank, the Waze map on, plug-in hybrid features on, and tyres red under the car's own target pressure. Change them under **All settings** on DC's page. Every setting and button is listed in [apps/dc/README.md](apps/dc/README.md#settings).

What's new in 1.4, four more layouts:

- **Cluster layout**: Live Cockpit, Round dials, G80 inspired and M Sport beside DC's own, which stays the default. A change shows at once, without a restart.
- Their speed scales run to 160 mph or 260 km/h and their rev scales to 8,000 rpm, with the red zone and the shift flash from the same settings as DC's rev bar. The number is always the car's true reading; only the needle or band glides.
- DC's own layout looks the same, except that a few old pixels no longer stay behind at the right edge of the gauge values and of eDRIVE.

What's new in 1.3.2, the theme sooner after switch-on:

- DC starts drawing before the center screen is ready. Until now it waited for iDrive to start and build DC's page, which can take minutes after the head unit starts.
- It waits for the car's state first, so nothing is drawn in a parked car. cluster-render can keep an app off the cluster for that.
- A state that stands still (the car says it is starting, or nothing useful) no longer keeps the theme away: 5 seconds at most, and not at all once the engine runs or the car rolls.
- DC's page shows how long the theme took, for example "Drawing on the cluster (8 layers), 1.2 s after the car was switched on". `dc.log` has every step, with how long the head unit had been up.

What's new in 1.3.1, after a check of the whole cluster code:

- A reading the car no longer sends shows `--`. Before, the last speed, revs, temperature or gear could stay on the screen. In a car, DC never shows its demo drive by itself any more.
- The electric range learns closer to the truth, above all in Hybrid mode, where it ran up to its limit. It starts again from 22 mi and never shows over 31 mi on a full charge.
- The tyres use the car's own target pressures from a field BMW's own apps read, instead of a search by name.
- Hot oil shows in red in every gauge view, not only in its own.
- Right signs for temperatures below zero in °F, and room for 100 % charge with its range.
- Songs of an hour or more show their times in full, and names with letters such as Ø, ß or Æ are drawn.
- The speed doesn't flicker between two numbers, and the cruise control's set speed goes when the car stops sending it.
- With **Start with the car** off, DC waits until you open its page.
- If cluster-render has no room for a part of the theme, DC asks again later. Without room for the speed or the backdrop, BMW's cluster shows.

What's new in 1.3:

- The album cover of what plays, over CarPlay, from USB or the radio: the picture iDrive shows itself. The tile in the pictures above is DC's own, for a song without a cover.
- The song's own title over CarPlay (1.2 showed the album in its place).
- With nothing playing, or paused, the drive mode moves down to where the music was.
- The Waze map comes back into the whole window after the phone reconnects. It used to stay in BMW's place in the middle.
- While BMW's own map shows, its second speed readout no longer shows through beside it.

What's new in 1.2:

- Cruise control, Active Cruise Control (with its distance bars) and the speed limiter, with the set speed.
- Now playing, over the map or in its place.
- A third gauge view: boost, torque and power. Torque and power count the engine and the electric motor together (1.2.2).
- The drive mode above now playing, and the fuel % beside the range.
- BMW's own map in the window while Waze isn't connected.
- The frame steps round BMW's warning-light box at the top right, where the parking brake's (P) shows.
- New settings: **Custom cluster theme** on or off (also the **BMW cluster / DC** button), **Speed limit sign** (UK, Europe, US, Canada), **Speedometer** in mph or km/h, **Temperature** in °C or °F, **Torque** in Nm or lb-ft, **Power** in hp or kW, **Gauge bars** for a standard, tuned (the default) or high-output car, and **BMW's own map when Waze isn't connected**.
- The electric range starts at 22 mi on a full charge and learns from your own driving with the engine off, in Electric and in Hybrid mode.

## First drive: what to check

A few things were built from other owners' research and need one look on your car. DC writes what it sees to its log, so each can be confirmed or fixed:

- **Tyre target pressures.** They come from the field BMW's own apps read (`statusTargetTyrePressure`). The center screen's **Tyres** line says "Car targets … front, … rear" once the car has sent them, or "Car has sent no target yet: red under 29 psi". The log's `tyre targets` line shows the figures.
- **XtraBoost.** The badge shows XTRABOOST for both codes the car might send for it. Each mode change is logged as `drive mode: XTRABOOST (code 28)`, so the log shows which code the car sends.
- **Speed limit sign.** The log's `speed limit:` lines show what the car sends (class, unit, withdrawal). The national speed limit sign shows only when the car says outright that all limits have ended; if yours never says so, no sign shows there, and the log lines tell.
- **Cruise control and the speed limiter.** Built from the cluster's display data codes. Each change is logged as `cruise raw: …`, so the log shows what the car sends if one looks wrong.
- **Torque and power** of the engine and the electric motor together. Flat out in Sport or XtraBoost a standard 330e makes up to 420 Nm and 292 hp, a tuned one what its tuner says: if the gauges go well past your car's figures, the electric motor is counted twice. The log's `electric motor:` line says whether the motor's own unit answers or it is estimated from the battery, and the `power raw:` lines show each part.
- **The album cover.** Each new one is logged as `cover: cover_….jpg, 600x337 jpeg, shown 0.8 s after the song began`; a song without one as `cover: none for this song (…)`, with the reason.
- **The Waze map after a phone reconnect.** The log says `map: Waze shows it on "map", not in our window` and then `map: back in the window after 1 more try`. If the second line never comes, the first one carries Waze's reason.
- **BMW's own map** (when Waze isn't connected) shows through the right part of its place on the cluster; the left part, with BMW's own speed, is covered. To move the edge, change `config.stockMap` in `apps/dc/app.json`.
- **Electric range** starts at 22 mi on a full charge and learns from your engine-off driving. The log's `electric range:` lines show what it has learnt. In simulated hour-long town and mixed drives it ended within 1.5 mi of the truth on electricity alone (about 4 mi too far in an hour of standing traffic), and 1 to 5 mi too far with the engine cutting in and out, as the engine then takes the hardest parts.
- **Oil pressure** reads "--" until its engine-unit IDs are known. They go in `config.dme.oilP` in `apps/dc/app.json`.

## Update

1. Change the files under `apps/dc/`.
2. Raise `"version"` in `apps/dc/app.json` (for example 1.1.1 to 1.1.2). The Store offers an update only for a new version.
3. Commit and push. On the car, update **DC cluster themes** from the Store.

## Uninstall

Uninstall **DC cluster themes** from the Store. The stock cluster comes back.

## Movies

Plays films from a USB stick on the center screen (MKV, MP4, MOV, AVI, WebM, MPG and more, decoded with FFmpeg), with folders, resume, speed (0.5x to 1.5x), sound tracks and subtitles. By default films also play while the car moves, for passengers; Settings: While driving changes that. What it does and how: [movies/apps/movies/README.md](movies/apps/movies/README.md).

**Install.** Add this repository as a source in the Store as for DC, then install **Movies**. The Store first installs what it needs:

| | From |
|---|---|
| **GPU renderer** (`idrive7-renderd` 2.1.19 or newer) | the source `cauliflowermossgrape/idrive7-apps`, which the Store has by default |
| **Movies sound** (`movies-audio`), a small service that may play sound on the car's speakers | this repository |

A new service starts at the next start of the head unit, so **restart the head unit once** after installing: until then films play without sound. The same goes for an update of **Movies sound** (1.0.2 comes with Movies 1.4.0): the one from before runs on until the restart. The Store builds Movies on the car (about 24 MB to download).

Movies already on the car from the idrive7-apps kit is the same app: the Store updates it when this repository has a newer version.

**Update.** Movies has its own copy of the App Kit in `movies/kit`, apart from DC's, so a change for one app can't break the other. It is developed in the idrive7-apps folder and copied here:

1. In idrive7-apps, change Movies and raise `"version"` in `apps/movies/app.json`.
2. `node kit/tools/test_movies_player.js && node kit/tools/test_movies_speakers.js` there, then `sh movies/update.sh ~/idrive7-apps`
3. Commit and push. On the car, update Movies from the Store.

If the sound service changes, raise the version in `kit/movies-audio/component.json` too.

## Work on DC on a Mac

You need Python 3, Node.js, and Node 8 for the bench (the car runs Node 8.16.2): `nvm install 8`.

```sh
python3 kit/tools/build.py dc                                       # build into dist/
BENCH_NODE=~/.nvm/versions/node/v8.17.0/bin/node node bench/server.js   # run it, then open http://localhost:8078
python3 -m pip install pillow && python3 tools/bake_fonts.py        # only after changing the fonts
```

The bench runs the real build in a stand-in head unit against a fake cluster-render. It shows the cluster with the app's real pixels and shaders, the center screen and its settings, signal sliders, and buttons for the 330e's drive modes. It rebuilds and restarts when a file changes, and checks every shader against what has run or failed on cars (`tools/shader_budget.js`), warning in its log. Set `BENCH_PORT` to use another port. For the map on the bench, also run `node bench/fake-waze.js bench/.data/waze --state showing --target panel` and start the bench with `WAZE_STATUS=$PWD/bench/.data/waze/status.json`. More in [bench/README.md](bench/README.md).

## Folder layout

```
apps/dc/          the theme: app.json (signals, settings, config), main.js and the dc_*.js files, fonts in assets/
shared/           code the build copies into the app (cluster-render client, Waze, BC button, switch-off guard)
kit/              the MGU App Kit: runtime/ ships inside the app, tools/build.py builds it (MIT, kit/LICENSE)
tools/            bake_fonts.py (fonts from tools/fonts-src), shader_budget.js
bench/            the Mac test bench
docs/images/      the screenshots
movies/           the Movies app with its own kit, sound service and FFmpeg build script; update.sh copies it here
mgu-repo.json     tells the Store what is here and how to build it
```

## Licences

The kit is MIT ([kit/LICENSE](kit/LICENSE)). The Saira and Barlow fonts are SIL Open Font License 1.1 (`tools/fonts-src/Saira-OFL.txt`, `tools/fonts-src/OFL.txt`). Third-party notices ship with the app in [apps/dc/NOTICE](apps/dc/NOTICE).

Movies' kit is MIT ([movies/LICENSE](movies/LICENSE)). FFmpeg in `movies/apps/movies/bin` is LGPL 2.1 or later: its licence, source and build settings are in [FFMPEG-LICENSE.md](movies/apps/movies/bin/FFMPEG-LICENSE.md).

## Use at your own risk

This is an unofficial app. It is not made, approved or supported by BMW. Installing apps that don't come from BMW is at your own risk and may affect your warranty. The readouts are for information only: always follow BMW's own warnings, and don't change settings while driving.
