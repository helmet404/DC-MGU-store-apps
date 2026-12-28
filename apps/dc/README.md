# DC cluster themes

One instrument cluster theme for BMW iDrive 7, drawn over the whole 1920x720 cluster through cluster-render. Set up for a **330e (G20) plug-in hybrid**: 40 L tank, red zone from 6,500 rpm, and the battery shown all the time. Runs on the car's Node 8.

![DC cluster themes with the map, on the bench](../../docs/images/cluster-dc.png)

*The theme as it draws on the bench, with demo readings. The map is a drawn example: on the car it is Waze's, or BMW's own.*

![DC cluster themes with the map off, on the bench](../../docs/images/cluster-dc-nomap.png)

*With **Show Waze map on the left** off: what is playing takes the map's place.*

## Cluster layouts

**Cluster layout** in the settings changes the look and nothing else: every layout shows the same readings, settings, warnings, map and now playing.

| Layout | Look |
|---|---|
| **DC** (default) | The rev bar along the top, the map on the left, the speed and a big gear on the right. |
| **Live Cockpit** | Two open neon outlines: the speed scale on the left, the rev scale on the right, the map between them. |
| **Round dials** | Two round dials with needles and the numbers inside, and small round gauges beside them. |
| **G80 inspired** | Two angular scales with a thick lit band, the speed and the revs as big numbers, the gear in blue under the speed. |
| **M Sport** | Two dark plates, each with a segmented bar on top. |

![Live Cockpit on the bench](../../docs/images/cluster-cockpit.png)

*Live Cockpit*

![Round dials on the bench](../../docs/images/cluster-dials.png)

*Round dials*

![G80 inspired on the bench](../../docs/images/cluster-g80.png)

*G80 inspired*

![M Sport on the bench](../../docs/images/cluster-msport.png)

*M Sport*

In the four other layouts the speed's instrument is on the left and the revs' on the right, the same shape mirrored, and both stay clear of the KOMBI's warning-light box at the top right. The speed scale runs to 160 mph or 260 km/h, the rev scale to 8,000 rpm. The red zone and the shift flash follow the same settings as DC's rev bar. The number is always the car's true reading; only the needle or band glides to it.

## DC's own layout

A straight blue rev bar along the top that lights up to your revs, the Waze map on the left (BMW's own map when Waze isn't connected) with the drive mode and now playing over it, the cruise control or speed limiter, your speed and a big gear on the right beside gauges the BC button cycles (boost and oil temperature, water temperature and oil pressure, boost, torque and power), and a bottom row with range and fuel %, a fuel bar, a car whose tyres turn green or red with their pressure, the battery, coolant and outside temperature. **Custom cluster theme** (or the **BMW cluster / DC** button) switches it off for BMW's own cluster.

## What it shows

The places are those of DC's own layout; the other layouts show the same readings in their own places.

| Where | What | Source |
|---|---|---|
| Top | Rev bar, 0 to 8000 rpm. The red zone starts at the **Redline** setting. The whole bar flashes red from the shift point (**Shift flash before the redline**). | CDS engine speed |
| Left | Waze's map, hosted in the theme (on by default: **Show Waze map on the left**). Needs robertnisipeanu's waze-on-cluster 0.14.5+ and a cluster-render after 0.8.1 on the car. While Waze isn't connected, the window turns see-through over the KOMBI's own map slot, right of BMW's own speed readout (`config.stockMap`, x 700–1504, y 120–600), so BMW's own map shows there when the car puts it in the cluster (**BMW's own map when Waze isn't connected**). When Waze shows its map in BMW's slot although DC hosts it (after a phone reconnect), DC lets go and hosts it again: after 3 s, then after 10, 30 and every 60 s. | waze-on-cluster status |
| Now playing | Title, artist, a progress line and the album cover: a card at the map's bottom left, or large in the map's place while the map is off. The cover is the file the head unit writes for its own screen (`/var/cache/mediaramdisk/covers`, JPEG or PNG); a song without one gets a tile made from the album's name (its own colours and a record), the same every time for one album. DC's fonts have Latin letters only: a title in another script leaves its line to the artist or the album. Gone 3 s after the music is paused or stops. | HmiMediaState, the phone's MediaPlayer (CarPlay) |
| Map, top left | The speed limit the car's own Speed Limit Info shows, in the **Speed limit signs** style: UK (round, red ring), European (round), US (SPEED LIMIT in mph) or Canadian (MAXIMUM). The UK's national speed limit sign and Europe's end-of-limits sign show only when the car says all limits have ended (no class, withdrawal 2); without a limit, or with one DC doesn't know, no sign shows. | TrafficSignRecognition |
| Above now playing (in its place while nothing plays) | The drive mode, set for the 330e: HYBRID, HYBRID eco pro, ELECTRIC, ELECTRIC individual, SPORT, SPORT individual, XTRABOOST, BATTERY control (the qualifier in smaller type). Other cars show their own (COMFORT, ECO PRO…). | FES, MDrive |
| Right, top | Cruise control (DCC, green while it holds the set speed), Active Cruise Control with its distance bars, or the speed limiter (amber when you are over it, grey in standby), with the set speed. The KOMBI's warning-light box at the top right (the parking brake's red (P)) is left clear: the frame steps round it. | DisplayDataServer (the cluster's own display data) |
| Right | Speed with its unit beside it, the big gear (P, R, N, or the gear number), the gauges. | Vehicle2, gearbox, cluster gear for manuals |
| Gauges | BC button on the left stalk (or **Next gauges** on the center screen) cycles: boost / oil temp → water temp / oil pressure → boost / torque / power (the last two for the engine and the electric motor together). A value past its warning turns red. While the oil is past its warning, its temperature takes the first row of the views without it. | FES boost and torque, engine, electric motor and battery units (read-only diagnostics) |
| Bottom | Range and fuel % (amber under 10 %), fuel bar (the last segment red), the car with tyres grey (no reading), green, or red under **Tyre turns red below**: by default each tyre's target from the iDrive tyre pressure menu (`statusTargetTyrePressure`), less 0.1 bar (2.0 bar until the car sends one), the battery's charge and electric range (amber under 15 %), coolant, outside temperature. BMW's gear block (x 1214–1525) is left uncovered. | KombiIF, TPMS, SME battery unit, EnvironmentalInformation |
| Under the rev bar | **eDRIVE** in green while the engine is off (no revs, car ready or rolling), otherwise RPM x 1000. | CDS, VehicleCondition |

**Plug-in hybrid (330e)** (setting, on by default): the battery is read every 5 s and the bottom row shows its charge and electric range. Turn it off for a non-hybrid car.

The electric range is the battery charge times the km per % this car uses on electric power. It starts at about 35 km (22 mi) on a full charge, what a 330e's 12 kWh battery gives in real driving, then learns from this car: every stretch driven with the engine off counts, in Electric and in Hybrid mode, until a whole 1 % of charge has gone (stretches with the engine running are left out). Speed the engine built up carries the car on without the battery, so the change in the car's motion is taken out of each stretch; stops of up to 3 minutes count, as the heater and the rest go on using charge. The learnt value stays within 20–49.9 km (12–31 mi) on a full charge and is saved in `evrange3.json`. What 1.1 and 1.2 learnt (`evrange.json`, `evrange2.json`) was too far and is not read.

**Torque and power** are the engine's and the electric motor's together, at the gearbox's input, where a 330e's engine and motor both turn.

- The engine's: its torque signal, and torque × revs for power. With the engine off it counts 0.
- The motor's: the torque and speed its own control unit reports (EME `1A`, `DEA7`). That identifier was decoded on another BMW, so it is checked against the battery's power every 5 s while driving with the battery giving or taking over 20 kW: it must be within 0.6 to 1.5 times what the battery's says. After five misses in a row it isn't used until the next start.
- If the motor's unit doesn't answer, or its figures don't fit the battery's, the motor's share is estimated: the battery's voltage × current (SME `07`, `DD68`, `DD69`), less 0.5 kW for the car's own consumers, times 0.9 for losses. Torque is that power over the motor's speed: the engine's revs, or with the engine off the road speed and gear (`config.motor`), at most the motor's 265 Nm.
- While the motor recuperates or charges the battery it adds 0.
- If neither unit answers, the gauges show the engine alone, and `--` while driving on electricity.

Both units are only read, and only while these gauges are on screen and the car is on.

**When the car stops sending something** the reading goes to `--` (or its sign or badge goes) instead of standing still. Speed and revs, while they must be changing: read again after 1.2 s, gone after 3 s. The cruise control while driving: read again after 2 s, gone after 5 s. Everything else: 2 s after the car's own service for it has gone.

**Units:** speedometer in mph or km/h (distances follow it), temperatures in °C or °F, pressures, torque (Nm or lb-ft) and power (hp or kW), each its own setting.

**Speed camera and other warnings:** while the car shows a warning (a speed camera alert, a door open), the KOMBI locks the cluster and shows its own screens. No app can draw over that. The theme comes back by itself when the warning goes. To see it less, turn off speed camera alerts in the iDrive navigation settings.

## On the center screen

DC's page shows whether the theme is drawing on the cluster, the map's state, live or demo data, the gauge view, the drive mode and the tyre pressures in use, with three buttons:

| Button | What it does |
|---|---|
| **BMW cluster / DC** | Switches the theme off (BMW's own cluster comes back) or on again. The same as the **Custom cluster theme** setting. |
| **Next gauges** | Moves to the next gauge view, as the BC button on the left stalk does. |
| **All settings** | Opens the settings below. |

## Settings

| Setting | Options (default first) | What it does |
|---|---|---|
| Custom cluster theme | **On**, Off | Off: DC draws nothing and BMW's own cluster shows. Waze, if running, goes back to BMW's cluster too. |
| Cluster layout | **DC**, Live Cockpit, Round dials, G80 inspired, M Sport | The look of the theme ([pictures](#cluster-layouts)). The readings and the other settings stay the same. |
| Show Waze map on the left | **On**, Off | Hosts Waze's map in the theme's map window (on the left in DC's layout, in the middle in the others). Off: now playing shows large in its place. |
| BMW's own map when Waze isn't connected | **On**, Off | While Waze isn't connected, BMW's own map shows through the map window (when the car puts it in the cluster). |
| Plug-in hybrid (330e) | **On**, Off | The battery's charge and electric range in the bottom row, eDRIVE under the rev bar, and the electric motor in the torque and power gauges. Off for a car that isn't a plug-in hybrid. |
| Speedometer (and distances) | **Miles per hour (mph, miles)**, Kilometres per hour (km/h, km) | The speed, the ranges and the cruise control's set speed. The speed limit sign keeps the unit the car sends. |
| Temperature | **Celsius (°C)**, Fahrenheit (°F) | Coolant, oil and outside temperature. |
| Pressure | **psi**, bar | Boost, oil pressure and tyres. |
| Torque | **Nm**, lb-ft | The torque gauge (engine and electric motor together). |
| Power | **hp**, kW | The power gauge (engine and electric motor together). |
| Gauge bars (boost, torque, power) | **Tuned**, Standard 330e, High output | How much fills the bars. Standard: 450 Nm, 295 hp, 1.6 bar. Tuned: 600 Nm, 360 hp, 2.0 bar. High output: 750 Nm, 440 hp, 2.2 bar. Only the bars: the numbers are never capped. |
| Speed limit sign | **UK**, Europe, US, Canada | The sign's style. UK and Europe: round with a red ring (when the car says all limits have ended, UK shows the national speed limit sign and Europe the end-of-limits sign). US: SPEED LIMIT. Canada: MAXIMUM. |
| Redline | 5,000–8,000 rpm, **6,500** | Where the rev bar's red zone starts. |
| Shift flash before the redline | 0–1,000 rpm, **300** | How far before the redline the whole rev bar flashes red. |
| Tyre turns red below | **Car's target (iDrive)**, 1.6–2.4 bar | A tyre turns red under this. The car's target is each tyre's target from iDrive's tyre pressure menu, less 0.1 bar. |
| Fuel tank size | 30–110 L, **40** | Turns the tank's litres into the fuel bar and fuel %, when the car doesn't send a percentage. |
| Oil temperature warning | **130 °C**, 110–150, Off | The oil temperature gauge turns red from this. |
| Coolant temperature warning | **115 °C**, 100–125, Off | The water temperature gauge and the coolant reading in the bottom row turn red from this. |
| Boost warning | **Off**, 0.8–2.0 bar | The boost gauge turns red from this. |
| Start with the car | **On**, Off | Starts DC with the car, before the center screen is ready. Off: the theme waits until you open DC's page. |
| Demo data | **Auto (only without a car)**, On, Off | Made-up readings, for trying the theme on the bench. Auto never shows them in a car. |

## How it's built

| File | Job |
|---|---|
| `main.js` | Starts the theme with the car (`autostart`) and opens the center screen. |
| `dc_geometry.js` | Every coordinate of DC's own layout. The shaders and text layout both read it. |
| `dc_layouts.js` | The same table for the four other layouts, and the one the setting picks. |
| `dc_shaders.js` | DC's four GLSL effect layers, generated from the geometry: `plate` (the backdrop), `rev`, `gauges`, `bottom`. |
| `dc_layout_shaders.js` | The other layouts' four: `plate`, `spd`, `rev` (the lit scales), `bottom`. |
| `dc_text.js` | Text and icons rasterised into RGBA buffers from the baked fonts in `assets/fonts/`. |
| `dc_data.js` | All readings in SI units, with demo values while no car answers. |
| `dc_sign.js` | The speed limit: decodes TrafficSignRecognition and paints the UK, European, US or Canadian sign. |
| `dc_media.js` | What plays: puts iDrive's lines and the phone's player together, playing or paused. |
| `dc_cover.js` | Which cover file is the song's (by when it was written), read and decoded off the drawing's path. |
| `dc_image.js` | Reads a JPEG (baseline or progressive) or PNG in plain JavaScript, in 5 ms slices. |
| `dc_art.js` | The album tile made from the album's name, for a song without a cover. |
| `dc_cluster.js` | The eight cluster-render layers, per-slot text updates (only changed rectangles are sent), the map host, the BC view, the switch-off guard. |
| `dc_page.js` | The center screen: status, a strip of live readings, Next gauges, All settings. |

Budget: 8 layers on one connection (cluster-render's per-connection limit), at most 7.9 MiB of the service's 16 MiB pixel memory (DC 7.9, Round dials 7.6, Live Cockpit and G80 inspired 6.3, M Sport 5.9), and shaders between 545 and 4,525 tokens (`tools/shader_budget.js`: no limit reached).

It uses these shared files and nothing else from `shared/`: `cluster_render_client.js`, `waze.js`, `bc_button.js`, and `vehicle_state.js`. The speed limit sign is its own `dc_sign.js`.

## Develop

```sh
BENCH_NODE=~/.nvm/versions/node/v8.17.0/bin/node node bench/server.js dc   # on Node 8, then open http://localhost:8078
uv run --no-project --with pillow python tools/bake_fonts.py dc   # after changing the fonts
python3 kit/tools/build.py dc                             # build into dist/
```

To test the map window on the bench, run `node bench/fake-waze.js bench/.data/waze --state showing --target panel` and start the bench with `WAZE_STATUS=$PWD/bench/.data/waze/status.json`. For an album cover, put a picture in a folder and start the bench with `DC_COVERS=<that folder>`; `bench/README.md` lists the media fields of a POST to `/signals`.

## Known gaps

- **Oil pressure** reads `--` on a car. The B48's engine unit measures it, but BMW exposes the live value only under a BMW-specific diagnostic identifier that isn't published. Once you have it (from ISTA or a scan tool's live data on your car), add it to `config.dme.oilP` in `app.json`, in the same format as the `boost` entries (absolute kPa).
- On the bench, the battery reads `--` with manual signals (the bench can't answer the battery unit's diagnostic read); demo data shows 64 %.
- Cruise control: the car sends the set speed in its own display unit, and DC converts it when its speedometer is set to the other one. `cruise raw:` and `car units:` lines in the log show what the car sends, for the first drive.
- Torque and power: a standard 330e makes at most 420 Nm and 292 hp, a tuned one what its tuner says. If the gauges go well past your car's own figures flat out, its engine torque signal already includes the electric motor and it is counted twice. The log's `power raw:` lines show every part.
- BMW's own map: the KOMBI draws its own speed, a line and a speed sign over its map slot's left part (measured on photos of one G20 330e: up to x 697), so the window starts at x 700. On a car that puts them elsewhere, change `config.stockMap` in `app.json`.
- Album covers over Android Auto: another owner's car writes none to the folder, so the made-up tile shows.
- No licence check: this app runs on any car.
