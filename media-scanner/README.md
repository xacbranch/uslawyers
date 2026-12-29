# Shelf scanner

Hold books, CDs, DVDs and records up to your phone camera. Each barcode joins a list with its
resale value, what you would keep after fees and postage, and whether the album is already in
your own library.

The camera stays open the whole time. Prices are looked up in the background, so you can keep going.

## Run it

Needs Node 20.12 or newer, and `openssl` (already on Macs and Linux).

```sh
cp .env.example .env              # then paste in your eBay keys
node bin/scan.js import ~/Downloads/"My Spotify Library.csv"
npm start                         # prints an https address to open on your phone
```

Your phone must be on the same Wi-Fi. The first visit shows a certificate warning, because your
computer made the certificate itself; phones only allow a live camera over https. Anyone on that
Wi-Fi who has the address can open the scanner, so run it at home.

**eBay keys:** sign up at <https://developer.ebay.com>, create a *Production* keyset, and copy the
App ID and Cert ID into `.env`.

## Command line

```sh
node bin/scan.js 9780140328721          # one barcode, ISBN or title
node bin/scan.js batch codes.txt > out.csv
```

## Where the number comes from

The first of these that exists is used:

1. A sold price you typed in on the item.
2. A `Value` or `Price` column in your imported CSV.
3. Sold prices (hosted page only, when the web search finds them).
4. The low end (25th percentile) of asking prices for used copies in the US, postage included.

**eBay's public API only returns asking prices.** Sold prices need eBay's Marketplace Insights API,
which it opens to approved partners only. Asking prices run high, which is why the low end is used,
and why every item has a *Sold on eBay* link to check before you list anything valuable.

Fees default to 15.3% plus the $0.30 or $0.40 order fee, with $5 postage. Change them on the page
under *Fees, library and export*; the command line uses the defaults in `web/core.js`.

## Your CSV

Any CSV with a title, album or barcode column works. A Spotify export has no prices, so it answers
"do I already have this?" and nothing about value. Add a `Value` column to make it a price list.

`data/` (your library, scans and certificate) and `.env` are ignored by git.

## Layout

- `web/` the page. `camera.js` reads the live view, `backend.js` finds prices and saves the list, `core.js` holds the shared rules
- `src/` eBay, Open Library, MusicBrainz and Discogs clients, and the server
- `test/` run with `npm test`

Barcodes are read by [zxing-wasm](https://github.com/Sec-ant/zxing-wasm) (MIT), included in `web/vendor`.
