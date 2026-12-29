# Shelf scanner

Hold your phone over books, CDs, DVDs and records. It reads the names off covers and spines in the
live view, and lists each item with a picture of its cover, its resale value, what you would keep
after fees and postage, and whether the album is already in your own library.

There is no shutter button. Hold still for a moment and the view flashes yellow: it has been read.
Move on straight away, because reading and pricing carry on in the background.

## Run it

Needs Node 20.12 or newer, and `openssl` (already on Macs and Linux).

```sh
npm install
ant auth login                    # or set ANTHROPIC_API_KEY, ant CLI: https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart
cp .env.example .env              # then paste in your eBay keys
node bin/scan.js import ~/Downloads/"My Spotify Library.csv"
npm start                         # prints an https address to open on your phone
```

Your phone must be on the same Wi-Fi. The first visit shows a certificate warning, because your
computer made the certificate itself; phones only allow a live camera over https. Anyone on that
Wi-Fi who has the address can open the scanner and spend your Claude credit, so run it at home.

**eBay keys:** sign up at <https://developer.ebay.com>, create a *Production* keyset, and copy the
App ID and Cert ID into `.env`.

## How it reads

Each new view that holds still is sent to Claude as one picture, billed to your Claude API account.
The same view is not sent twice, a blank wall is not sent at all, and after six views with nothing
readable it stops until you tap the picture.

- Close enough that you could read the title on the screen yourself is close enough.
- A cover with no title printed on it works only if Claude knows the artwork.
- If a name is wrong, open the item and fix it. It is priced again under the new name.

The model needs an account with 30-day data retention. If a safety check declines a view, another
Claude model reads it in the same request (`fallbacks` in `src/read.js`).

## Command line

```sh
node bin/scan.js "Dummy Portishead CD"     # a title, or an ISBN or barcode number
node bin/scan.js batch list.txt > out.csv  # one per line
```

## Where the price comes from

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

- `web/` the page. `camera.js` watches the live view, `reading.js` holds what Claude is asked,
  `backend.js` reads, prices and saves, `core.js` holds the shared rules
- `src/` Claude, eBay, Open Library, MusicBrainz and Discogs clients, and the server
- `test/` run with `npm test`
