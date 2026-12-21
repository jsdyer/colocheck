# Colo Check

Which Cloudflare data centre does your connection actually reach? Colo Check asks several Cloudflare addresses from your browser, records the data-centre code each one reports (YVR, YYZ, SEA…), times the answers, and flags when traffic from Canada is served from outside Canada. Published at **https://coolcode.ca/colocheck/**.

Many Cloudflare-served hosts expose a small diagnostic page, `/cdn-cgi/trace`, that reports the answering data centre (`colo`), your address as Cloudflare sees it, the HTTP version and your country. Colo Check reads it from:

| Address | Why |
|---|---|
| `www.cloudflare.com` | Whatever your browser and network pick (IPv4 or IPv6) |
| `1.1.1.1` | Forces IPv4 |
| `[2606:4700:4700::1111]` | Uses an IPv6 destination. A failed browser read is inconclusive. |
| `cloudflare-dns.com`, `speed.cloudflare.com` | Other Cloudflare properties, sometimes routed differently |

## Reading the results

<!-- coolcode:guide -->
Try a simulated Vancouver and Seattle comparison, or check your connection and expand a timing bar to inspect each request. Save two labelled runs to compare endpoint medians. A foreign answering centre identifies the edge that replied. The intermediate route remains unknown. Full client addresses stay hidden unless revealed.
<!-- /coolcode:guide -->

[Map the data centres serving IPv4 and IPv6 and keep a history of location changes](https://coolcode.ca/edge-map/).

- A browser can't tell "unreachable" apart from "the site doesn't allow other pages to read it". Both show as **No readable answer**. Sites you add usually show this, because their owners don't allow cross-site reads.
- Median and fastest times include TLS and HTTP overhead from your browser. They're useful for comparing routes, not as a ping replacement.
- The data-centre list is fetched from Cloudflare at each deploy: `speed.cloudflare.com/locations` if it answers, otherwise Cloudflare's status page. `web/locations-seed.json` fills gaps and always keeps Canadian sites named.

The [split example](https://coolcode.ca/colocheck/#split) and [changing centre example](https://coolcode.ca/colocheck/#switch) use invented observations. They make no trace requests, cannot be saved as live runs and carry a simulation label in CSV. A live run sends HTTPS requests to the selected endpoints. Stop ends the run with partial results. The first failed request skips the rest of that address. A failed read cannot identify the cause.

Timing bars use one scale and the median of all readable attempts for each address, including first connections. The table shows the last readable location and lists other codes. A border flag applies if any readable reply locates the client in the configured home country and the centre in a different known country. This does not identify intermediate hops or an ISP handoff. The two fixed endpoints have different destinations, so repeat comparisons on other connections.

CSV includes individual timings, codes, protocol and errors without the client address. Saved JSON summaries retain network prefixes, user labels and endpoint names. Avoid sensitive labels. Older saved runs remain comparable. The directory uses deployment-time locations with a bundled fallback and does not indicate live availability.

## Compare the first request with later replies

In the Vancouver or Seattle example, open the browser’s timing row. Switch to **First request** (39 ms), then **Later replies** (9 ms median). The bars keep the same scale, and the open list marks the attempts in the selected view. Later replies start at attempt two. Missing replies contribute no time. Choose at least two requests per address to use this comparison on a live run.

The browser may already have a connection open, so the first timing cannot isolate connection setup. Network load and a change of centre can also affect the comparison. The verdict, IPv4 and IPv6 comparison, table and saved medians still include every readable attempt. CSV keeps all attempts.

Use **Import runs** below the controls to restore a JSON export, even on a device without any saved checks.

## Expand or customize

Settings live in **`web/config.json`**:

| Key | Meaning |
|---|---|
| `endpoints` | Addresses to test: `id`, `label`, `url` (ending in `/cdn-cgi/trace`), `family` (`auto`, `4` or `6`). Add any Cloudflare-served host that allows cross-site reads. |
| `sample_choices`, `examples` | Selectable repeat counts and simulated runs. Add a unique fragment ID, title, note and readings keyed by endpoint ID. Each reading contains a centre code, milliseconds and optional IP version. A null code marks a missing reply. |
| `samples`, `timeout_ms` | Requests per address and the time limit for each. |
| `home_country` | Country for the border flag (default `CA`). |
| `max_custom_hosts` | How many extra sites a visitor can add per run. |
| `max_saved_runs` | How many saved runs one browser keeps. |
| `locations_sources` | Where the deploy looks for Cloudflare's data-centre list, in order: speed.cloudflare.com (with coordinates), then the official status page (names and countries). The seed list fills in coordinates for Canadian and nearby US sites. |

For example, to test an extra address, add `{ "id": "one", "label": "one.one.one.one", "url": "https://one.one.one.one/cdn-cgi/trace", "family": "auto" }` to `endpoints` and push to `main`. The workflow runs the tests, refreshes the data-centre list, builds and deploys. Add `?run=1` to the page address to start a check as soon as the page loads.

## Develop and test

```sh
node --test tests/*.test.mjs
python3 -m unittest discover -s tests -v
node scripts/locations.mjs      # optional: fetch Cloudflare's location list
python3 scripts/build.py
python3 -m http.server 8000 --directory dist
```

`tests/browser_smoke.py` serves the build at `/colocheck/` and simulates the Cloudflare addresses: a Vancouver default, an IPv4 route through Seattle, an unreachable IPv6 address and unreadable sites. It checks saving, export and deletion of runs, and the mobile layout.
