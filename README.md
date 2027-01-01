# PainCave Lab

A workout app for the **Wahoo KICKR RUN** treadmill, the **Wahoo KICKR CORE** bike trainer and a Bluetooth heart rate
strap, built to run on an iPad.
It's a static web page. Everything is stored on the iPad, with an optional automatic copy in your own Firebase project.

## Profiles

Each person has their own workouts, history, FTP, weight, heart rate zones and other settings. Tap your name when the
app opens, or tap the name in the top bar to switch. Data from before profiles existed moves into the first profile.

## Online backup

After each workout or change the app uploads a copy to Firestore. Offline changes wait and upload later. On a new or
wiped iPad, choose **Restore from online backup** on the first screen and sign in. Only an explicit delete in the app
removes anything online; data that goes missing on the iPad never does.

Setup: create a Firebase project with Email/Password sign-in and one household user, turn off sign-ups, create a
Firestore database, publish `firestore.rules`, and put the web app's `apiKey` and `projectId` in `js/cloudconfig.js`.

## Bike

Switch between **Run** and **Bike** at the top of the Workouts page.

- **Workouts** with steps by time (or open), each at a power in **% of FTP, watts or W/kg**, as a steady block or a ramp,
  with an optional cadence reminder. Repeats and ranges work as they do for runs.
- **ERG control.** The trainer holds each step's power at any cadence. − / + changes the intensity of the whole workout,
  and **ERG off** switches to a road feel with an adjustable slope. ERG lets go when you stop pedalling or pause.
- **Robo bike.** A warm-up ramp, then the trainer holds a W/kg for a set time or until you stop. − / + moves it 0.1 W/kg.
- **Free ride** with an adjustable slope.
- **Ride screen, history and .fit export** with power, W/kg, cadence, heart rate, normalized power and TSS. Distance is
  estimated from power on a flat road, because wheel speed depends on your gear in ERG mode.

Set your FTP and weight in Settings or on the start screen. The app controls the KICKR CORE through Bluetooth FTMS
(firmware 1.1.1 or later) and falls back to Wahoo's own control commands on older firmware.

## Treadmill

- **Workout builder.** Warm-up, intervals and cool-down, each step by **time or distance** (mi, km or m), with its own
  **incline** and effort (Warm-up, Easy, Steady, Tempo, Fast, Stride, Recovery jog, Cool-down).
  Repeats can be nested, and each repeat can have a recovery step **between reps**,
  e.g. `2–3 × (4 × 400 m fast, 90 s jog between) with 3 min easy between sets`.
- **Ranges.** Enter "2–3 mi" or "2–3 times" and pick today's value when you start. **+ Extend** adds time or
  distance to the current step mid-run.
- **Incline control.** The app sets the treadmill's incline at the start of every step (Bluetooth FTMS). You set the
  speed on the treadmill. The − / + buttons nudge the incline for the current step.
- **Trail runs.** **+ Trail run** takes the file of a run you've recorded (.fit, .gpx or .tcx, e.g. from Wahoo, COROS or
  Strava) and replays its hills: the app keeps changing the incline to match the trail, and you set the speed. Run all of
  it or a part, and soften the hills if you like. The run screen shows the elevation, the next climb or descent, and how
  far ahead of or behind the original run you are. Slopes outside the treadmill's range (−3% to 15%) run at the limit.
- **Run screen** for an iPad in landscape: current step with time or distance left, next step, pace, speed, incline,
  heart rate with your zone, a timeline of the whole workout, and a heart rate graph colored by zone.
  Countdown beeps and spoken step announcements. Pause, Skip and End.
- **Recording.** One sample per second (speed, distance, incline, heart rate, step), saved every few seconds so a
  crash or reload can resume the workout.
- **History** with a summary, heart rate and speed chart, averages by effort, and a table of every interval.
- **.fit export** (one lap per step, treadmill run) for uploading to Strava or Garmin Connect.
- **Backup / restore** of all profiles, workouts, history and settings to a single JSON file.
- Imperial units by default (metric in Settings). Custom heart rate zones in Settings.

## Using it on the iPad

1. Safari on iPad doesn't support Web Bluetooth. Install **Bluefy – Web BLE Browser** from the App Store and open the
   app's URL in it.
2. Tap **Connect treadmill** and choose the KICKR RUN, then **Connect heart rate** and choose your strap. Make sure no
   other app (Zwift, the Wahoo app) is connected to the treadmill at the same time.
3. Pick a workout and tap **Start**. Set iPad Auto-Lock to Never if the screen dims during a run.

To try it without equipment, turn on **Settings → Simulator** (or add `?sim` to the URL). A speed slider appears on
the run screen.

## Hosting

Plain static files: `index.html`, `css/`, `js/`. GitHub Pages can serve the repository root from the `main` branch
(Settings → Pages → Deploy from a branch → `main` / root).

To run locally: `python3 -m http.server` in this folder and open http://localhost:8000/?sim
(Web Bluetooth needs https or localhost).

## Code map

| File | What |
| --- | --- |
| `js/app.js` | Router and all screens (workouts, builder, start, run, history, settings) |
| `js/workout.js` | Workout model, flattening repeats/ranges into steps, estimates |
| `js/engine.js` | Runs a workout: step changes, incline, 1 Hz samples, laps, crash snapshots |
| `js/bikeengine.js` | The bike version of the engine: power targets, ERG release, slope |
| `js/bike.js` | Power zones, unit conversion, estimated speed, normalized power and TSS |
| `js/ride.js` | Bike screens: robo bike, ride screen, ride detail |
| `js/trackfile.js` | Reads .fit, .gpx and .tcx activity files |
| `js/trail.js` | Trail runs: elevation profile, and the engine that follows it |
| `js/trailview.js` | Trail run screens |
| `js/ble.js` | FTMS treadmill, trainer + heart rate strap over Web Bluetooth, and simulators |
| `js/fit.js` | FIT file encoder |
| `js/charts.js` | Heart rate graph |
| `js/db.js` | IndexedDB storage, default settings, and the outbox of changes to back up |
| `js/profiles.js` | Creating profiles and moving older data into the first one |
| `js/cloud.js` | Online backup: sign-in, upload, download |
| `js/cloudconfig.js` | Which Firebase project to use |
| `firestore.rules` | Firestore access rules (publish them in the Firebase console) |

## Releasing a change

Run `./bump-version.sh 0.7.0` (with the next number) before merging. It stamps the version on every script and
stylesheet URL so Bluefy loads the new files instead of cached ones. The version shows next to the logo.
