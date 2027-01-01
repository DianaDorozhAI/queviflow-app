# Website and repository analytics

## Campaign links

Use this URL in the Product Hunt website field or in campaign posts:

`https://queviflow.ru/?utm_source=producthunt&utm_medium=referral&utm_campaign=launch`

The website's installer links carry separate UTM tags identifying the site and platform.
GitHub counts asset downloads but does not expose UTM attribution in release counters.
The tags alone do not create an analytics report.

## Website clicks

Create a Yandex Metrica counter for the public site, then set the repository Actions
variable `QUEVIFLOW_METRICA_ID` to its numeric ID. Run the Website workflow on main
or push a change to main to publish it. Until an ID is set, no Metrica code is loaded.
Visitors must opt in before the counter loads. The footer provides a way to change
the choice. Update the site's privacy information for the chosen provider before
enabling the counter.

In Metrica, create JavaScript event goals named `download_windows`,
`download_mac_arm64`, `download_mac_x64` and `download_zip` using those exact
identifiers. These measure clicks, including clicks that do not complete a download.
Use acquisition reports with the campaign URL to compare sources.

The Plus links in both READMEs use `github / referral / plus`, with `readme_ru` or
`readme_en` as the campaign content. For this traffic, create JavaScript event goals
`plus_pricing_view`, `plus_checkout_open`, `plus_checkout_month`, `plus_checkout_year`
and `plus_contact`. These count views and clicks after the visitor consents.
Use confirmed orders in the payment provider for completed purchases.

## GitHub history

The daily **Archive repository traffic** workflow saves aggregate daily clones and
views, rolling referrers, and release asset counters in `metrics/traffic.json` on
the `analytics-data` branch. Run it manually from Actions for an initial snapshot.
GitHub supplies only the last 14 days of traffic. Daily unique counts cannot be
added to obtain unique people across days. Release counters are cumulative and
include repeat downloads. Checksums are included in the archive and should be
excluded when counting installers.

The workflow first tries its built-in token. If GitHub denies traffic access, set
the Actions secret `TRAFFIC_READ_TOKEN` to a fine-grained token for this repository
with Administration read permission. The workflow's built-in token needs Contents
write permission to save the archive. Check workflow failures to avoid gaps.
Older traffic cannot be recovered from GitHub after the retention window.
