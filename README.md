# Deal Scanner

**[Open the site](https://tnitef434-create.github.io/deal-scanner/)**

Paste a link or type a name. The scanner looks up what the same thing costs in other countries, collects voucher codes and finds free trials, and shows the answer while it is still searching.

## Two versions

| | The site on GitHub Pages | The full scanner |
|---|---|---|
| Compares | The products in `catalog.json`, checked twice a day | Any link, live |
| Needs | Nothing, it is just files | A server: your computer or a host |

To put the full scanner online, open [this repository on Render](https://render.com/deploy?repo=https://github.com/tnitef434-create/deal-scanner), sign in and press Deploy. Leave the Brave key empty if you have none. The free plan sleeps when nobody visits, so the first visit after a while is slow, and it forgets saved scans when it restarts. Then set the repository variable `LIVE_URL` to the address Render gives you (Settings, Secrets and variables, Actions, Variables), and the GitHub site links to it for anything that is not in the list.

To add a product to the GitHub site, add a line to `catalog.json`. GitHub stops the twice-daily update after 60 days without any change to the repository; one click in the Actions tab turns it back on.

## Start on your own computer

Double-click `start.bat`, or run `npm install` once and then `npm start`. Open http://localhost:4680. A full scan takes about a minute and a half, a quick scan about half a minute. It needs Node.js 24 or newer.

## What it checks

| You paste | Prices come from | Countries |
|---|---|---|
| A service with an iPhone app (Grok, ChatGPT, Netflix, NordVPN) | In-app plans listed in Apple's App Store | 175 |
| Steam, GOG, PlayStation, Xbox and Microsoft Store pages | The store's own price per country | 56 to 175 |
| Shops with country pages (IKEA, Spotify) | The same page in each country | up to 71 |
| Amazon | The same product on Amazon's other shops | up to 23 |
| Shopify shops (experimental) | The shop's price for each country. Shopify often tells scanners to slow down, and then only the coupon search works | up to 71 |
| Anything else | The price on the page itself, plus vouchers and trials | 1 |

Voucher codes come from search results, coupon pages and the shop's own site. Free trials come from the shop's pages and search results. "New deals" reads the public feeds of seven deal sites.

## What it cannot do

- **Sites that refuse automated visits.** The scanner says who it is, follows `robots.txt`, and never works around a bot check. Those sites show up under "What was checked".
- **Testing codes.** Codes are ranked by where they were found, not tried at a checkout. Click "It worked" or "It did not work" to change the ranking for the next scan.
- **Web prices that differ from app prices.** For services the prices are Apple's, and the service's own website can be cheaper.
- **Promising that you may buy there.** Many stores need a payment method from that country. The page explains this for each store.

## Settings

Copy `.env.example` to `.env`.

- `BRAVE_API_KEY`: a Brave Search key. Without it the scanner uses DuckDuckGo, which pauses it after many scans in a short time.
- `PROXY_TEMPLATE`: a proxy with exits per country, for sites that change the price by location on one address.
- `HOME_COUNTRY`: the country selected on the first visit.

- `PUBLIC=1`: open the server to the internet. Visitors get 12 scans an hour, all visitors together 80, and nobody sees what others searched for. Without it, the server only answers your own computer.

This is a hobby project. Before earning money with it, check the terms of every source it reads.

## Code

- `src/scan.ts` runs one scan. `src/core/identify.ts` works out what a link is.
- `src/prices/` has one source per store. To add a store, write a `PriceSource` and add it to the list in `src/scan.ts`.
- `src/offers/` has vouchers, trials, search and the deals feed.
- `src/core/http.ts` is the only code that goes online: pacing per site, `robots.txt`, and blocking of private addresses.
- `src/build-site.ts` builds the GitHub Pages version into `dist/`.
- `npm test` runs the tests, `npm run typecheck` checks the types.
