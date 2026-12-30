# NEM Data

A live view of Australia's National Electricity Market in the browser: dispatch map, demand against forecast, generation by fuel, and spot prices.

Live site: https://jeffborg.github.io/aemo/

## How it works

`web/` is a static site with no build step. The browser fetches reports from [AEMO NEMWeb](https://nemweb.com.au/Reports/CURRENT/) through [nemweb-proxy](https://github.com/jeffborg/nemweb-proxy), then unzips and parses them itself. GitHub Actions only runs when the code changes.

The current 5 minute price takes a faster route (`web/js/live.js`): from the moment a new price is due, the browser asks both AEMO's dashboard (the proxy's `/live`) and NEMWeb every 3 seconds, and shows whichever answers first. Demand, wind, solar and cumulative prices only come from NEMWeb, so the map dims the previous figures until they arrive. Everything else refreshes every 2 minutes.

| View | NEMWeb reports |
|------|----------------|
| Live price and map | Dashboard API and `DispatchIS_Reports` |
| Home | `P5_Reports`, `Operational_Demand/FORECAST_HH` |
| Demand | `Operational_Demand/ACTUAL_HH`, `Operational_Demand/FORECAST_HH` |
| Supply | `Dispatch_SCADA`, `ROOFTOP_PV/ACTUAL` |
| Notices | `Market_Notice` |
| Interconnectors | Dashboard API and `DispatchIS_Reports` |
| Binding constraints on one map, and where each one is | `DispatchIS_Reports` |
| Forecasts against actual | `PredispatchIS_Reports`, `Public_Prices`, `TradingIS_Reports`, `DispatchIS_Reports` |
| Output against target | `Next_Day_Dispatch`, boiled down once a day |
| Generator bids | `Next_Day_Offer_Energy_SPARSE`, `Next_Day_Dispatch` and `Public_Prices`, boiled down once a day |
| Forecast accuracy | `Operational_Demand/ACTUAL_DAILY`, `Operational_Demand/FORECAST_HH` |
| Stations | `Dispatch_SCADA`, `TradingIS_Reports`, `Public_Prices` |
| Region summary | `DispatchIS_Reports`, `TradingIS_Reports`, `Public_Prices` |
| Week-ahead reserve | `PDPASA`, `Short_Term_PASA_Reports` |
| Prices and all markets | `DispatchIS_Reports`, `TradingIS_Reports`, `P5_Reports`, `PredispatchIS_Reports`, `Public_Prices`, `Trading_Cumulative_Price`, `Market_Notice` |

The 24 hour and 4 week averages use whole trading days (04:00 to 04:00) from `Public_Prices`. Energy is weighted by demand; FCAS markets are a plain average. The first visit downloads about 7 MB for the 4 weeks, then each day's totals are kept on the device.

All times are NEM time (AEST, no daylight saving).

**Look back** on Home moves Home, Demand, Supply, Prices, Interconnectors, Binding constraints and the forecasts to any 5 minutes in the last two days, which is as long as AEMO keeps the reports.

## Installing it as an app

- **iPhone or iPad:** open the live site in Safari, then Share > Add to Home Screen.
- **Android:** open it in Chrome, then menu > Add to Home screen > Install.
- **Computer:** in Chrome or Edge, use the install icon in the address bar.

It needs a connection: there is no offline mode, as old prices would be misleading.

## Zooming charts

- **Phone:** pinch to zoom, then drag to move along. Touch and hold to read values.
- **Computer:** drag across the part you want, or pinch the trackpad (ctrl + scroll with a mouse). Drag to move along once zoomed.

## Development

```bash
python3 -m http.server 8000 -d web   # then open http://localhost:8000

npm install
npm test                                                  # parsing and data loading
npx playwright install chromium && npm run test:browser   # the site in a browser
PYTHONPATH=src python3 -m unittest discover -s tests      # Python tools
```

The browser tests also cover an iPhone profile, which needs `npx playwright install --with-deps webkit`. No test touches the network: `web-tests/fake-proxy.mjs` stands in for the proxy. GitHub Actions runs everything on each pull request, and publishes only if it all passes.

The proxy address is in `web/config.js`. Add `?proxy=http://localhost:8787` to the page address to use a local one.

`web/units.json` maps each generating unit to its fuel, region, station and maximum output. Refresh it from AEMO's registration list every so often to pick up new units:

```bash
python3 tools/build_units.py
```

`web/constraints.json` holds AEMO's descriptions of the constraints that have limited dispatch, from its monthly archive. New ones show only their code until this is run again, unless they are added to `RECENT` in that file. It downloads about 400 MB:

```bash
python3 tools/build_constraints.py
```

`web/network.json` and `web/limits.json` place those constraints on a map: the high-voltage lines, which of them each constraint is about, and the generators it holds back. The lines are © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), under the ODbL. AEMO names lines in free text, so they are matched by name and checked against line numbers; add odd spellings to `ALIASES`. Run this after the one above:

```bash
python3 -m tools.build_network
```

The app icons and the iPhone and iPad launch screens are drawn by a script, which also lists the launch screens in `web/index.html`. An iPhone or iPad only shows one that fits it exactly, so add new models to the sizes at the top of it:

```bash
npx playwright install chromium && node tools/build_icons.mjs
```

### Daily data

AEMO's next-day files are too big for a phone (up to 330 MB unzipped), so `.github/workflows/daily.yml` boils each day down to about 80 KB and commits it to `web/data`, keeping 28 days. Cloudflare then publishes it with the site. To run it by hand:

```bash
python3 -m tools.build_daily
```

`worker/timer.mjs` starts that job each morning from Cloudflare, as GitHub's own schedule isn't reliable. It needs a GitHub token:

1. On GitHub, make a [fine-grained token](https://github.com/settings/personal-access-tokens/new) for this repository only, with **Actions: Read and write**.
2. On Cloudflare, open the `aemo` Worker > Settings > Variables and Secrets, and add it as a secret called `GITHUB_TOKEN`.

When the token expires, make a new one and replace the secret. Failed runs show under the Worker's cron events.

## Previous version

`src/aemo_forecast` is the earlier Python generator that rendered static charts on a schedule. It is no longer published. Its original documentation follows.

---

## AEMO forecast publisher

This project pulls public AEMO NEMWeb forecast datasets, normalizes the latest regional forecast views, renders simple static charts, and publishes the result as a GitHub Pages site.

## What it publishes

- Regional predispatch views from `Predispatch_Reports`
- Regional forecast prices from `PD7DAY`
- Regional adequacy and reserve-style metrics from `PDPASA` and `STPASA`
- Wind and solar region metrics exposed in PASA region solutions
- Gas fuel forecast totals exposed in `PD7DAY`
- The latest day of market notices

The first version intentionally publishes **AEMO-provided forecast data**, not a custom forecasting model.

## Local commands

Create and activate a virtual environment if you want one, then run:

```bash
PYTHONPATH=src python3 -m aemo_forecast.cli build --output-dir site
```

Run the tests:

```bash
PYTHONPATH=src python3 -m unittest discover -s tests -v
```

Run one test module:

```bash
PYTHONPATH=src python3 -m unittest tests.test_market_notice -v
```

The build command writes a Pages-ready static site into `site/`.

## Dev container

This repo includes `.devcontainer/` so it can be opened in a ready-to-run container with Python 3.12, GitHub CLI, the Python/Copilot VS Code extensions, and the package installed in editable mode.

Once the container is built, the same commands work unchanged:

```bash
python3 -m aemo_forecast.cli build --output-dir site
python3 -m unittest discover -s tests -v
```

## Output layout

- `site/index.html` - predispatch market overview landing page
- `site/next-day.html` - regional mixed actual dispatch, 5-minute predispatch, and predispatch page
- `site/seven-day.html` - dedicated 7 day PASA / PD7DAY page
- `site/demand.html` - next 24 hour demand overview page
- `site/data/*.csv` - normalized tabular exports
- `site/data/*.json` - machine-readable exports and summary metadata
- `site/charts/*.svg` - generated charts per region

## Dataset choices

- `PD7DAY` supplies region price forecasts plus the gas fuel forecast total (`GPG_FUEL_FORECAST_TJ`)
- `DispatchIS_Reports` supplies actual regional dispatch history for the current NEM day
- `P5_Reports` supplies the 5-minute predispatch window for the next hour
- `Predispatch_Reports` supplies the remaining live regional predispatch window used on the overview and next-day pages
- `PDPASA` supplies day-ahead region adequacy fields including demand, capacity, LOR levels, and solar/wind metrics
- `STPASA` extends those adequacy fields across the longer horizon
- `Market_Notice` supplies recent notices as plain-text reports

Coal, hydro, and gas generation mix splits are not published unless AEMO exposes them directly in these forecast datasets. Right now the only fuel-style forecast field wired in is the gas fuel total from `PD7DAY`.

