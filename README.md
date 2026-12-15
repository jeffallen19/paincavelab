# PainCave Lab

A treadmill workout app for the **Wahoo KICKR RUN** and a Bluetooth heart rate strap, built to run on an iPad.
It's a static web page with no server and no account. Everything is stored on the iPad.

## What it does

- **Workout builder.** Warm-up, intervals and cool-down, each step by **time or distance** (mi, km or m), with its own
  **incline** and effort (Warm-up, Easy, Steady, Tempo, Fast, Stride, Recovery jog, Cool-down).
  Repeats can be nested, and each repeat can have a recovery step **between reps**,
  e.g. `2–3 × (4 × 400 m fast, 90 s jog between) with 3 min easy between sets`.
- **Ranges.** Enter "2–3 mi" or "2–3 times" and pick today's value when you start. **+ Extend** adds time or
  distance to the current step mid-run.
- **Incline control.** The app sets the treadmill's incline at the start of every step (Bluetooth FTMS). You set the
  speed on the treadmill. The − / + buttons nudge the incline for the current step.
- **Run screen** for an iPad in landscape: current step with time or distance left, next step, pace, speed, incline,
  heart rate with your zone, a timeline of the whole workout, and a heart rate graph colored by zone.
  Countdown beeps and spoken step announcements. Pause, Skip and End.
- **Recording.** One sample per second (speed, distance, incline, heart rate, step), saved every few seconds so a
  crash or reload can resume the workout.
- **History** with a summary, heart rate and speed chart, averages by effort, and a table of every interval.
- **.fit export** (one lap per step, treadmill run) for uploading to Strava or Garmin Connect.
- **Backup / restore** of workouts, history and settings to a single JSON file.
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
| `js/ble.js` | FTMS treadmill + heart rate strap over Web Bluetooth, and simulators |
| `js/fit.js` | FIT file encoder |
| `js/charts.js` | Heart rate graph |
| `js/db.js` | IndexedDB storage and default settings |

## Releasing a change

Run `./bump-version.sh 0.4.0` (with the next number) before merging. It stamps the version on every script and
stylesheet URL so Bluefy loads the new files instead of cached ones. The version shows next to the logo.
