# Thwiparr

Request comics. Thwiparr is the comics counterpart of [Leafarr](https://github.com/fitzf00l/leafarr). Comic Vine (or Open Library if no Comic Vine key is set) is the catalog. When Mylar or Issuarr is selected as the comics backend, an approved request is added and searched there. Without a comics backend, Thwiparr looks for a matching release on Prowlarr or your indexers, sends it to your download client, and files the finished comic into the library folder. Admins can approve requests first.

## What it does

- Discover and search Comic Vine: covers, series, issues, publishers, writers, and artists
- Discover filters for date range, publisher, and genre
- Open Library remains available when Comic Vine is not configured
- Connect to Mylar or Issuarr so approved comic requests are monitored and searched there
- Request a single issue, every issue in a series, or issues by a creator
- Watch a series or creator for new issues
- Creators tab for writer and artist search, series pages, and watches
- Comic metadata: series, issue, volume, publisher, writer, and artist
- Request with pending / downloading / available status
- Admin approval, or auto-approve per user
- Scores comic releases on series, issue number, creator, publisher, format (CBZ preferred), language, and seeders
- Comic formats: CBZ, CBR, CB7, and PDF
- Prowlarr and Newznab indexers (comic categories `7030,7000`)
- SABnzbd, NZBGet, qBittorrent, Transmission
- Imports comics to the library as `Series/Title`, and writes `metadata.json` plus a cover
- Local accounts
- Library setup wizard to scan the comic folder and record creators and series you already own
- Discord and ntfy notifications
- One Node.js process, JSON files, no database

## Requirements

- Node.js 20+ or Docker
- A download client and Prowlarr or a Newznab indexer, once you want automatic grabs

## Run

```bash
cd thwiparr
DATA_DIR=./data LIBRARY_DIR=./comics node server.mjs
```

Open `http://localhost:5059` and create the owner account.

### Docker

```bash
docker compose up -d --build
```

Put downloads and the library on the same disk so torrents can be hardlinked.

## First start

1. Create the owner account.
2. Open **Library setup** to scan the comic folder, then add or monitor creators and series you already own.
3. In **Settings**, add a Comic Vine API key and choose a comics backend: Mylar, Issuarr, or download clients and indexers. Prowlarr, indexers, and download clients are only needed when neither Mylar nor Issuarr is selected.
4. Other people sign in with a local account.

Comic indexer categories are `7030` and `7000`. Add the broader Books category if a search finds nothing.

Discover rows, the library index, and wizard matches are cached in `DATA_DIR/cache` and refreshed in the background. Deleting that folder only makes Thwiparr fetch them again.

## Legal

Thwiparr is a search and automation tool. It does not host, index, or provide any content. You are responsible for complying with the laws of your country and the terms of the services you connect. Comic Vine, Open Library, Mylar, Issuarr, and Prowlarr are separate projects. Thwiparr is not affiliated with them. Leafarr is the ebook and audiobook counterpart.

## License

MIT
