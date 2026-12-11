# Fixtures

Trimmed, **synthetic** HTML/JSON snapshots modelled on the public markup of each
retailer's search page (element names, `data-*` attributes, JSON-LD and embedded JSON
shapes). Product names are real; prices, promo codes and posts are invented for testing.

They power:

* the offline test suite (`npm test`) — no network access, fully deterministic;
* `deal-scout --demo …` — try the CLI and dashboard without touching any real site.

`manifest.json` maps request URLs (regex) to files. When a store changes its markup,
save a fresh snapshot here, trim it to a few product cards, and update the adapter's
selectors until `npm test` passes again.
