![Build CI](https://github.com/Yooooomi/your_spotify/workflows/Nightly%20build%20CI/badge.svg)
![Release CI](https://github.com/Yooooomi/your_spotify/workflows/Release%20CI/badge.svg)
[![Donate](https://img.shields.io/badge/Donate-PayPal-green.svg)](https://www.paypal.com/donate/?hosted_button_id=BLAPT49PK9A8G)

<p align='center'>
  <img width="100%" src="https://user-images.githubusercontent.com/17204739/154752226-c2215a51-e20e-4ade-ac63-42c5abb25240.png">
</p>

# Your Spotify

**YourSpotify** is a self-hosted application that tracks what you listen and offers you a dashboard to explore statistics about it!
It's composed of a web server which polls the Spotify API every now and then and a web application on which you can explore your statistics.

---

## Fork vs Upstream

This is `dgherman/your_spotify`, a direct fork of [`Yooooomi/your_spotify`](https://github.com/Yooooomi/your_spotify). Last upstream sync: see `docs/upstream-sync-*.md`.

### Fork has (upstream does not)

| Area | Change | Files |
|------|--------|-------|
| Polling | `LOOP_INTERVAL_MS` env var to configure poll-cycle interval (default 10min, upstream is 2min hard-coded) | `apps/server/src/spotify/looper.ts`, `apps/server/src/tools/env.ts` |
| Rate limiting | `SpotifyRateLimitError` + retry-after parsing in `retryPromise`; bubbles up on 429 as an outer safety net layered over the shared interceptor (unbounded per-item retry for sustained limiting) | `apps/server/src/tools/misc.ts` |
| Rate limiting | Polling pauses for retry-after + 60s buffer when Spotify returns 429 | `apps/server/src/spotify/looper.ts` |
| Rate limiting | Importers (`privacy`, `full_privacy`) catch `SpotifyRateLimitError` and retry the item across rate-limit windows — survives multi-hour limited imports | `apps/server/src/tools/importers/privacy.ts`, `apps/server/src/tools/importers/full_privacy.ts` |
| Import resilience | 403/404/429 + transient 5xx tolerance in singular and batch Spotify getters — skip failing items instead of failing the whole import. 5xx is a backstop after the interceptor's in-band retries are exhausted | `apps/server/src/tools/apis/spotifyApi.ts`, `apps/server/src/tools/apis/retryPolicy.ts` |
| Import resilience | Spotify batch endpoints (`/v1/albums`, `/v1/artists`, `/v1/tracks`) used during full-privacy import to reduce 429s | `apps/server/src/tools/apis/spotifyApi.ts`, `apps/server/src/tools/importers/full_privacy.ts` |
| Import resilience | `/v1/search` path for full-privacy import lookups + summary stats at end of run | `apps/server/src/tools/importers/full_privacy.ts` |
| Import resilience | Import failure no longer permanently locks user out — surface error and allow retry | `apps/server/src/tools/importers/importer.ts` |
| Startup | Heavy DB maintenance (`fixMissingTrackData` Spotify backfill + `deletePossibleDuplicates` scan) runs in the background after `server.listen`, not in the blocking `--migrate` gate — a slow backfill or rate-limit ban can't block startup/UI | `apps/server/src/tools/database.ts`, `apps/server/src/bin/www.ts` |
| Build | `Dockerfile.client.production` + `Dockerfile.server.production` pinned to `pnpm@9` | `Dockerfile.*.production` |
| Build | `package.json` `onlyBuiltDependencies` allowlist (`core-js`, `unrs-resolver`) — targeted alternative to upstream's blanket `--dangerously-allow-all-builds` flag | `package.json` |
| Client bugfix | Custom-timeframe date dialog (`IntervalSelector` gear) wrapped its preset `MenuItem`s in `MenuList` — upstream renders them bare, which crashes the dialog under `@mui/material` v9 (`MenuListContext is missing`) | `apps/client/src/components/IntervalSelector/RangePicker/RangePicker.tsx` |
| CI | `.github/workflows/build.yml` — builds `linux/amd64` only (deploy target is amd64; no QEMU emulation), client + server on parallel matrix jobs, GHA layer cache (`type=gha`), pushed to GHCR on every push | `.github/workflows/build.yml` |
| CI | `release.yml` deleted — upstream's tag-triggered Docker Hub release flow can't run in the fork (no `DOCKER_*` secrets, wrong namespace); `build.yml` already publishes GHCR images | — |

### Upstream has (fork deliberately skips)

| Area | Change | Reason |
|------|--------|--------|
| Build | `--dangerously-allow-all-builds` flag in all Dockerfiles (production + non-production) | Fork pins `pnpm@9` which doesn't support the flag (pnpm 10 only); relies on pnpm 9 looser default + `onlyBuiltDependencies` allowlist in `package.json` |

### Both have but differently

| Area | Upstream | Fork |
|------|----------|------|
| Rate-limit client | `RetryAfterAwareAxiosClient` axios interceptor as the *sole* mechanism: paces off `Retry-After` with an **unbounded** wait, one in-band 429 retry. Dropped `SPOTIFY_API_DELAY_MS` + `PromiseQueue` | Same interceptor adopted (upstream `4a48e06`) but hardened: **proactive** `SPOTIFY_API_DELAY_MS` spacing folded into it (replaces `PromiseQueue`, avoids triggering bans), interceptor wait **capped** at 60s (`MAX_RETRY_AFTER_WAIT_MS`) so a multi-hour ban can't freeze the app, and long bans re-thrown to the fork's `SpotifyRateLimitError`/`retryPromise` + importer per-item retry + looper cycle-pause layers. Also retries **transient gateway 5xx** (502/503/504) in-band with bounded exponential backoff (`MAX_SERVER_ERROR_RETRIES`, `retryPolicy.ts`) — upstream re-throws 5xx, which aborts the whole import on a single upstream blip |

---

# Table of contents

- [Prerequisites](#prerequisites)
- [Installation](#installation)
  - [Using docker](#using-docker-compose)
  - [Installing locally](#installing-locally-not-recommended)
  - [Environment](#environment)
  - [Advanced CORS settings](#advanced-cors-settings)
- [Creating the Spotify application](#creating-the-spotify-application)
- [Importing past history](#importing-past-history)
  - [Supported import methods](#supported-import-methods)
    - [Privacy data](#privacy-data)
    - [Full privacy data](#full-privacy-data-recommended)
  - [Troubleshoot](#troubleshoot)
- [FAQ](#faq)
- [External guides](#external-guides)
- [Contributing](#contributing)
- [Sponsoring](#sponsoring)

# Prerequisites

1. You have to own a Spotify application ID that you can create through their [dashboard](https://developer.spotify.com/dashboard/applications).
2. You need to provide the **Server** environment the **public** AND **secret** key of the application (cf. [Installation](#installation)).
3. You need to provide an **authorized** redirect URI to the `docker-compose` file.

> A tutorial is available at the end of this readme.

# Installation

## Using `docker-compose`

Follow the [docker-compose-example.yml](https://github.com/Yooooomi/your_spotify/blob/master/docker-compose-example.yml) to host your application through docker.

```yml
services:
  server:
    image: yooooomi/your_spotify_server
    restart: always
    ports:
      - "8080:8080"
    links:
      - mongo
    depends_on:
      - mongo
    environment:
      API_ENDPOINT: http://localhost:8080 # This MUST be included as a valid URL in the spotify dashboard (see below)
      CLIENT_ENDPOINT: http://localhost:3000
      SPOTIFY_PUBLIC: __your_spotify_client_id__
      SPOTIFY_SECRET: __your_spotify_secret__
  mongo:
    container_name: mongo
    image: mongo:6
    volumes:
      - ./your_spotify_db:/data/db

  web:
    image: yooooomi/your_spotify_client
    restart: always
    ports:
      - "3000:3000"
    environment:
      API_ENDPOINT: http://localhost:8080
```

> Some ARM-based devices might have trouble with Mongo >= 5. I suggest you use the image **mongo:4.4**.

## Installing locally (not recommended)

You can follow the instructions [here](https://github.com/Yooooomi/your_spotify/blob/master/LOCAL_INSTALL.md). Note that you will still have to do the steps below.

## Environment

| Key | Default value (if any) | Description |
| :--- | :--- | :--- |
| CLIENT_ENDPOINT       | REQUIRED | The endpoint of your web application |
| API_ENDPOINT          | REQUIRED | The endpoint of your server |
| SPOTIFY_PUBLIC        | REQUIRED | The public key of your Spotify application (cf [Creating the Spotify Application](#creating-the-spotify-application)) |
| SPOTIFY_SECRET        | REQUIRED | The secret key of your Spotify application (cf [Creating the Spotify Application](#creating-the-spotify-application)) |
| TIMEZONE              | Europe/Paris | The timezone of your stats, only affects read requests since data is saved with UTC time |
| MONGO_ENDPOINT        | mongodb://mongo:27017/your_spotify | The endpoint of the Mongo database, where **mongo** is the name of your service in the compose file |
| PROMETHEUS_USERNAME             | _not defined_ | Prometheus basic auth username (see [here](https://github.com/Yooooomi/your_spotify/tree/master/apps/server#prometheus)) |
| PROMETHEUS_PASSWORD             | _not defined_ | Prometheus basic auth password |
| LOG_LEVEL             | info | The log level, debug is useful if you encouter any bugs |
| CORS                  | _not defined_ | List of comma-separated origin allowed (not required; defaults to CLIENT_ENDPOINT) |
| COOKIE_VALIDITY_MS    | 1h | Validity time of the authentication cookie, following [this pattern](https://github.com/vercel/ms) |
| MAX_IMPORT_CACHE_SIZE | Infinite | The maximum element in the cache when importing data from an outside source, more cache means less requests to Spotify, resulting in faster imports |
| MONGO_NO_ADMIN_RIGHTS | false | Do not ask for admin right on the Mongo database |
| PORT                  | 8080 | The port of the server, **do not** modify if you're using docker |
| FRAME_ANCESTORS       | _not defined_ | Sites allowed to frame the website, comma separated list of URLs (`i-want-a-security-vulnerability-and-want-to-allow-all-frame-ancestors` to allow every website) |
| SPOTIFY_API_DELAY_MS  | 2000 | Proactive minimum spacing (ms) between Spotify API requests. Prevents bulk work (startup enrichment, imports) from triggering an aggressive rate-limit ban. Enforced inside the retry-after interceptor |

## Advanced CORS settings

**Manually specifying CORS configuration is not required for typical deployments.**  
99.9% of users do not need to worry about this, it is handled automatically.

If your use case requires the backend to be used from multiple frontend origins, you can manually adjust the `CORS` variable.
For example, a value of `origin1,origin2` will allow `origin1` and `origin2`.

# Creating the Spotify Application

For **YourSpotify** to work you need to provide a Spotify application **public** AND **secret** to the server environment.
To do so, you need to create a **Spotify application** [here](https://developer.spotify.com/dashboard/applications).

1. Click on **Create app**.
2. Fill out all the information.
3. Set the redirect URI, corresponding to your **server** location on the internet (or your local network) adding the suffix **/oauth/spotify/callback** (**/api/oauth/spotify/callback** if using the [linuxserver](https://github.com/linuxserver/docker-your_spotify) image).
- i.e: `http://localhost:8080/oauth/spotify/callback` or `http://home.mydomain.com/your_spotify_backend/oauth/spotify/callback`
4. Check **Web API**
5. Check **I understand and agree**
6. Hit **Settings** at the top right corner
7. Copy the **public** and the **secret** key into your `docker-compose` file under the name of `SPOTIFY_PUBLIC` and `SPOTIFY_SECRET`
   respectively.
8. Once you have created your application, Spotify wants you to register the users that will be able to access the application. (You don't need to do that for the account that created the application)
   1. Click the **User Management** button
   2. Enter the required information, a name and the email the user's Spotify account has been created with.
   3. (Optional) You can **Request extension** if you do not want to register the users by hand.

# Importing past history

By default, **YourSpotify** will only retrieve data for the past 24 hours once registered. This is a technical limitation. However, you can import previous data by two ways.

The import process uses cache to limit requests to the Spotify API. By default, the cache size is unlimited, but you can limit is with the `MAX_IMPORT_CACHE_SIZE` env variable in the **server**.

## Supported import methods

### Privacy data

> Takes a maximum of 5 days.
> Only gets you the last year of history.

- Request your **privacy data** at Spotify to have access to your history for the past year [here](https://www.spotify.com/us/account/privacy/).
- Head to the **Settings** page and choose the **Account data** method.
- Input your files starting with `StreamingHistoryX.json`.
- Start your import.

### Full privacy data (recommended)

> Takes a maximum of 30 days.
> Gets you the whole history since the creation of your account.

- Request your **Full privacy data** to have access to your history data since the creation of the account [here](https://www.spotify.com/us/account/privacy/).
- Head to the **Settings** page and choose the **Extended streaming history** method.
- Input your files starting with `Streaming_History_Audio_YYYY-YYYY_X.json`.
- Start your import.

## Troubleshoot

An import can fail:
- If the server reboots.
- If a request fails 10 times in a row.

A failed import can be retried in the **Settings** page. Be sure to clean your failed imports if you do not want to retry it as it will remove the files used for it.

It is safer to import data at account creation. Though **YourSpotify** detects duplicates, some may still be inserted.

# FAQ

> How can I block new registrations?

From an admin account, go to the **Settings** page and hit the **Disable new registrations** button.

> Songs don't seem to synchronize anymore.

This can happen if you revoked access on your Spotify account. To re-sync the songs, go to settings and hit the **Relog to Spotify** button.

> The web application is telling me it cannot retrieve global preferences.

This means that your web application can't connect to the backend. Check that your **API_ENDPOINT** env variable is reachable from the device you're using the platform from.

> A specific user does not use the application in the same timezone as the server, how can I set a specific timezone for him?

Any user can set his proper timezone in the settings, it will be used for any computed statistics. The timezone of the device will be used for everything else, such as song history.

# External guides

- [BreadNet](https://breadnet.co.uk/your-spotify-2022) installation tutorial

# Contributing

If you have any issue or any idea that could make the project better, feel free to open an [issue](https://github.com/Yooooomi/your_spotify/issues/new/choose). I'd love to hear about new ideas or bugs you are encountering.

# Sponsoring

I work on this project on my spare time and try to fix issues as soon as I can. If you feel generous and think this project and my investment are worth a few cents, you can consider sponsoring it with the button on the right, many thanks.

