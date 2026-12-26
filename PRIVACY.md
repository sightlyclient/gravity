# Gravity privacy policy

Last updated: 25 December 2026

Gravity Media Player ("Gravity") is free, open-source software that runs on your own computer. It is maintained on
GitHub at [sightlyclient/gravity](https://github.com/sightlyclient/gravity).

## The short version

* Gravity has no account, no server of its own, no advertising, no analytics and no telemetry.
* The maintainers do not receive, collect or sell any data about you or your media.
* Out of the box, Gravity sends nothing over the internet. Data leaves your computer only through the optional
  features below, each of which you switch on yourself.

## What is stored on your computer

In your user account's application-data folder (Settings → Data & About → *Show*):

* your library: file and folder paths, file details, tags and artwork;
* your activity: watch, listening and reading history, progress, statistics, favourites, ratings, notes, playlists
  and watchlist;
* your settings, including any API keys or logins you enter for TMDB or OpenSubtitles (kept as plain text, and left
  out of exported settings);
* cached artwork, previews and answers from online lookups, downloaded subtitles that could not be saved next to
  the video, and a log file, which can contain file names and paths.

Some features write next to your media when you ask them to: downloaded subtitles, saved lyrics, and renaming or
tidying your files. Screenshots, exports and backups are saved where you or your settings say.

## What can leave your computer

All of these are off until you switch them on.

| Feature | Sent to | What is sent |
|---|---|---|
| Online metadata and artwork | [AniList](https://anilist.co), [TMDB](https://www.themoviedb.org), [MusicBrainz](https://musicbrainz.org) and the [Cover Art Archive](https://coverartarchive.org) | Titles, years, artist and album names, the matched item's ID, your language and, for TMDB, your API key; image downloads |
| Online lyrics | [LRCLIB](https://lrclib.net) | A song's title, artist, album and length |
| Online subtitles | [OpenSubtitles](https://www.opensubtitles.com) | A title or your search words, year or season and episode, languages, a fingerprint (hash) of the video file, your API key and, to download, your username and password if you added them |
| Discord status | [Discord](https://discord.com), through the Discord app on your computer | See below |
| Casting | DLNA or Chromecast devices on your local network | Discovery messages, the title, and the video itself; nothing goes to the internet through Gravity |

Like any internet request, these also show the receiving service your IP address and that the request came from
Gravity. Each service handles what it receives under its own privacy policy.

## Discord status

When **Settings → Discord → Show what I'm playing** is on, Gravity gives the Discord app on your computer:

* the text of your status, which by default includes the title, and where relevant the series, season and episode,
  year, genre, artist or album (you choose the wording);
* whether you are playing or paused, and timestamps for the progress bar;
* the address of a public picture: a cover, or the Gravity logo hosted on GitHub.

Discord shows this to other people according to your Discord privacy settings. Gravity does not read your messages,
friends or account details beyond the display name Discord reports on connecting, which is shown in Gravity's
settings and not saved.

To find a cover, Gravity may send a title (and artist) to Apple's iTunes Search, AniList, or TMDB (only if you added
a key), and may check a Cover Art Archive link. This is part of the Discord feature and is on by default once the
feature is on; turn off **Search for missing covers** to stop the searches. Home videos are never searched for, and
your own cover files are never uploaded.

Turning the feature off disconnects from Discord and clears the status.

## Downloading Gravity

The app does not check for updates. The download, the source code and the issue tracker are hosted by GitHub, which
has its own [privacy statement](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement).

## Your control

Everything Gravity stores is on your computer. You can clear history and caches in the app, turn any online feature
off, or delete the application-data folder to remove it all (uninstalling may leave that folder behind). Because the
maintainers hold none of your data, there is nothing for them to send or delete.

## Children

Gravity does not knowingly collect personal data from anyone, including children. Discord and the other services
above have their own minimum age requirements.

## Changes and contact

Changes to this policy are published in this file, with the date above. Questions can be raised in the
[GitHub issues](https://github.com/sightlyclient/gravity/issues). Issues are public, so do not include
personal information.
