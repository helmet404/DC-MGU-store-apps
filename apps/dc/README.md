# DC cluster themes

One instrument cluster theme for BMW iDrive 7, drawn over the whole 1920x720 cluster through cluster-render. Set up for a **330e (G20) plug-in hybrid**: 40 L tank, red zone from 6,500 rpm, and the battery shown all the time. Runs on the car's Node 8.

![DC cluster themes on the bench](../../docs/images/cluster-dc.png)

A straight blue rev bar along the top that lights up to your revs, the Waze map on the left (or what is playing on the radio when the map is off) with the drive mode under it, your speed and a big gear on the right beside boost and oil temperature gauges that the BC button cycles to water temperature and oil pressure, then hybrid charge and electric range, and a bottom row with range, fuel, a car whose tyres turn green or red with their pressure, coolant and outside temperature.

## What it shows

| Where | What | Source |
|---|---|---|
| Top | Rev bar, 0 to 8000 rpm. The red zone starts at the **Redline** setting. The whole bar flashes red from the shift point (**Shift flash before the redline**). | CDS engine speed |
| Left | Waze's map, hosted in the theme (on by default: **Show Waze map on the left**). Needs robertnisipeanu's waze-on-cluster 0.14.5+ and a cluster-render after 0.8.1 on the car. While the map isn't showing, now playing takes its place. | waze-on-cluster status, HmiMediaState |
| Map, top left | The speed limit the car's own Speed Limit Info shows: the US SPEED LIMIT sign in mph, the round sign in km/h, nothing while there's no limit. | TrafficSignRecognition |
| Under the map | The drive mode, set for the 330e: HYBRID, HYBRID eco pro, ELECTRIC, ELECTRIC individual, SPORT, SPORT individual, XTRABOOST, BATTERY control (the qualifier in smaller type). Other cars show their own (COMFORT, ECO PRO…). | FES, MDrive |
| Right | Speed, the big gear (P, R, N, or the gear number), two gauges. | Vehicle2, gearbox, cluster gear for manuals |
| Gauges | BC button on the left stalk (or **Next gauges** on the center screen) cycles: boost / oil temp → water temp / oil pressure → hybrid charge / electric range. The hybrid view only appears once the car's battery unit has answered. A value past its warning turns red. | FES boost, engine unit (read-only diagnostics), SME battery unit |
| Bottom | Range, fuel bar (the last segment red), the car with tyres grey (no reading), green, or red under **Tyre turns red below**: by default each tyre's target from the iDrive tyre pressure menu, less 0.1 bar (2.0 bar until the car sends one; the app finds the target's field by name in the car's own TPMS description and logs it), the battery's charge and electric range (amber under 15 %), coolant, outside temperature. BMW's gear block (x 1214–1525) is left uncovered. | KombiIF, TPMS, SME battery unit, EnvironmentalInformation |
| Under the rev bar | **eDRIVE** in green while the engine is off (no revs, car ready or rolling), otherwise RPM x 1000. | CDS, VehicleCondition |

**Plug-in hybrid (330e)** (setting, on by default): the hybrid gauge view is there from the start, the battery is read every 5 s, the bottom row shows it, and in **Electric** mode the gauges switch to charge and electric range by themselves, then back when you leave Electric (unless you pressed BC meanwhile). Turn it off for a non-hybrid car.

The electric range is the battery charge times the km per % this car has actually used on electric power (learnt over time, saved in `evrange.json`); until then it assumes about 50 km on a full charge.

## How it's built

| File | Job |
|---|---|
| `main.js` | Starts the theme with the car (`autostart`) and opens the center screen. |
| `dc_geometry.js` | Every coordinate of the theme. The shaders and text layout both read it. |
| `dc_shaders.js` | Four GLSL effect layers generated from the geometry: `plate` (the backdrop), `rev`, `gauges`, `bottom`. |
| `dc_text.js` | Text and icons rasterised into RGBA buffers from the baked fonts in `assets/fonts/`. |
| `dc_data.js` | All readings in SI units, with demo values while no car answers. |
| `dc_sign.js` | The speed limit: decodes TrafficSignRecognition and paints the US or round sign. |
| `dc_cluster.js` | The eight cluster-render layers, per-slot text updates (only changed rectangles are sent), the map host, the BC view, the switch-off guard. |
| `dc_page.js` | The center screen: status, a strip of live readings, Next gauges, All settings. |

Budget: 8 layers on one connection (cluster-render's per-connection limit), about 7.9 MB of the service's 16 MiB pixel memory, and shaders between 825 and 3,820 tokens (`tools/shader_budget.js`: no limit reached).

It uses these shared files and nothing else from `shared/`: `cluster_render_client.js`, `waze.js`, `bc_button.js`, and `vehicle_state.js`. The speed limit sign is its own `dc_sign.js`.

## Develop

```sh
BENCH_NODE=~/.nvm/versions/node/v8.17.0/bin/node node bench/server.js dc   # on Node 8, then open http://localhost:8078
uv run --no-project --with pillow python tools/bake_fonts.py dc   # after changing the fonts
python3 kit/tools/build.py dc                             # build into dist/
```

To test the map window on the bench, run `node bench/fake-waze.js bench/.data/waze --state showing --target panel` and start the bench with `WAZE_STATUS=$PWD/bench/.data/waze/status.json`.

## Known gaps

- **Oil pressure** reads `--` on a car. The B48's engine unit measures it, but BMW exposes the live value only under a BMW-specific diagnostic identifier that isn't published. Once you have it (from ISTA or a scan tool's live data on your car), add it to `config.dme.oilP` in `app.json`, in the same format as the `boost` entries (absolute kPa).
- On the bench, the battery reads `--` with manual signals (the bench can't answer the battery unit's diagnostic read); demo data shows 64 %.
- No licence check: this app runs on any car.
