# Playback

Playback turns Plex viewing history into personal recaps you can share as an interactive webpage, a story, a PDF, or a share card. Start with a Tautulli database backup. Seerr, Radarr, and Sonarr add request and storage details.

## Quick start

| How you want to run Playback | What to do |
| --- | --- |
| On your own computer, without a terminal | Download and open [Playback-offline.html](https://github.com/michaelratner/playback/releases/latest/download/Playback-offline.html). Choose **Quick recap → Open Tautulli database** and select `tautulli.db`, or open the fictional sample first. |
| On your own website | Download [Playback-web.zip](https://github.com/michaelratner/playback/releases/latest/download/Playback-web.zip). Extract `index.html` and `story.html` into the same folder on any HTTPS static host. Open that folder in your browser. |
| On a server connected to your Plex tools | Download the source from [GitHub Releases](https://github.com/michaelratner/playback/releases/latest) and follow the Python dashboard instructions below. |

Both browser editions read your chosen database locally and leave the original file intact. You can turn off **Include online artwork** before saving your viewer choices. When enabled, poster providers receive the requested title or identifier and your IP address. A self-hosted importer can be private while your story viewer is accessible to recipients.

## Run the dashboard with live connections

Use Python 3.10 or later. From the extracted source directory, build the browser downloads once, then start the dashboard. Both commands use only the Python standard library.

```sh
python3 offline/build.py
python3 app.py
```

Open [Playback](http://127.0.0.1:8765). When no source is configured, the setup screen offers a browser import, live connections, and a fictional sample. Use `python3 app.py --port 8766` if the default port is occupied.

To connect your own services, copy `.env.example` to `.env`, fill in the API keys and base URLs, then run:

```sh
source .env
python3 app.py
```

Use a Tautulli version that accepts the API key in the request header (2.18.0 or later), and a Seerr API key that can list users and requests. A base URL should include any configured reverse-proxy subpath. For multiple Radarr or Sonarr instances, set `RADARR_INSTANCES` or `SONARR_INSTANCES` to a JSON object keyed by Seerr service ID, with each value containing `url` and `key`. Match the service IDs in Seerr, including the ones used for separate 4K libraries. Connections are made from the Python process. Playback uses loopback by default and keeps the credentials on the server.

In **Sources**, choose **Edit** to view the saved base URL or replace the key. An empty key field retains the saved key. **Test** performs a live API read using the saved connection.

## Generate reports

On first run, choose a server name and a viewer-facing report name. Playback suggests a report name using the server name reported by Tautulli when available. Change either name under **Quick options → Report branding**. Live mode shares the choice across the admin’s devices. Folder mode stores it in the browser, and each downloaded report contains its own copy.

1. Choose a Plex user and inclusive date range. Confirm the matching Seerr requester or choose one manually. Update the report.
2. Review **Viewing Activity** and **Data Analysis → Requests & storage**. Toggle individual rows or include and exclude all search matches. Wrap summaries update from the included data.
3. Choose **Replay** or **Wrapped** under **Presentation** on the overview or in **Export recap**. Replay has a light poster-led report and a landscape highlight video. Wrapped has a dark report and a portrait story and video. Playback remembers your style in this browser. In the report builder, choose sections, set their order and list limits, then select **Preview report**. Use the **Viewer** selector or **Previous** and **Next** in the preview to compare people with the same presentation, section choices and dates. The preview shows any date adjustment for a viewer who started streaming later. Choose **Download PDF** for a colorful copy of the selected viewer’s report. **Print** opens the printer dialog.
4. Open **Data Analysis → Requests & storage → Open checklist** to mark items and download the checklist as a PDF or print it. All request dates are shown by default. Storage always uses all available request and playback dates.

**Viewing Activity** opens with all visible users. Consecutive sessions for the same person and the same movie or episode collapse into a single row. Expand the row to review individual sessions. Select an **(x of y)** link to see every saved session for that person and title, including sessions outside the current filter. You can include or exclude a single session, a run, or all matches.

In **Viewing Activity → Viewing history**, browse sessions by viewer, media type and date, or search for a viewer, title or episode. When someone rewatched a title, the table shows which watch each session contributed to. For example, if someone pauses a movie, resumes it the next day and later watches it again, the first two sessions belong to the first watch. Each viewer has a separate count for each title.

Recap dates start December 14, 2024. On the admin dashboard, a viewer who started streaming within the past year can select dates from their first recorded playback. In a full viewer recap, the recipient can also choose a longer comparison period that begins before their first stream. Comparisons use the same effective dates for everyone. Peer averages and rankings include viewers with watch time during that period. A viewer with no recorded playback uses the global floor for request reporting. Wrapped filters individual sessions by browser calendar date. The first report for each Plex user saves their Tautulli history locally. Use **Refresh viewing history** to replace that snapshot. In **Quick options**, set separate movie and episode completion percentages (both default to 97%). The browser remembers these preferences when local storage is available. Users shows all-time fulfilled requests with viewing progress. Wrapped lists fulfilled requests made during the selected period and checks their viewing status against all saved history. Each additional full runtime counts another view. Partial percentages use the known movie or episode runtime. Flagged duplicates, zero-duration sessions, durations over 150% of runtime and durations longer than elapsed time are excluded automatically. Review or restore them in Viewing activity, including all-time sessions. Missing runtimes do not contribute to completed view counts. Request counts for the recap use the browser’s calendar dates. Storage uses Radarr and Sonarr’s current media file sizes. TV requests count files linked to their requested seasons, including a shared multi-episode file only once in a request. The aggregate deduplicates identical file records across requests within an instance. Unknown sizes appear separately from requests with zero matched files. Files shared across libraries, hardlinks, alternate media versions and filesystem overhead can affect what actually becomes free. A remembered browser import retains checklist markings and session exclusions across reloads. A full workspace backup carries these decisions to another browser. The app performs read-only API calls and does not delete media.

Playback uses recorded Tautulli session metadata to repair missing runtimes when it can read the historical database. On a Mac with Tautulli configured on loopback, it checks the standard database location. For a different location, set `PLAYBACK_TAUTULLI_DB` to a readable copy of the configured server’s database. Repairs preserve saved history dates and check the session ID, viewer, start time, media type, and available Plex key. A distinct episode with recorded playback counts as played even when completion is unknown.

**My requests** groups fulfilled requests into TV shows and movies, with the larger group first. Within each group the newest request appears first. **Date requested** uses the requester’s recorded submission date. If a TV entry has only the date the series entered the library, the recap marks that date **estimated**. Extra files join an existing request when the requester and library series match exactly one confirmed request. The admin inventory retains the underlying records.

Each row shows the release year when available, viewing status, and storage in GB to one decimal place. For a TV request, each distinct episode in its matched files contributes equally to completion. Finishing an episode gives it full credit, and partial plays contribute their share of its runtime. The displayed date is the last included playback of the movie or of an episode covered by the request.

Tap a show title to browse all its cataloged episodes by season. Each episode shows the requester’s watch status and most recent watch date across saved history. If the catalog is incomplete, the list also uses available file and playback records. The downloadable viewer webpage includes these details for the shows in **My requests**, so the episode list works offline.

**Series completed** uses the requester’s saved history across the whole series. The viewing percentage on the request itself describes the episodes included in that request.

## Portable workspace backups

In the browser utility, open **Sources → Back up workspace**. Choose **Export settings only** to reuse branding, section order, completion thresholds, aliases and viewer selections with a newer database. Choose **Export settings + recap data** to reopen the saved snapshot and its review decisions without the original databases.

Use **Restore a workspace** during setup or **Restore backup** under Sources, open the `.playback.json` file, and review its contents before applying it. A full backup contains private viewing history. Give viewers their personal recap and keep the workspace backup for the admin.

## Browser-only web utility

Open **Sources → Open local database importer**, or double-click **Playback-offline.html**. Choose **Open database file** and select `tautulli.db` to generate your recaps, or choose **Open sample recap** to try a fictional viewer’s report. If you have an extracted backup folder, use **Choose backup folder** for the corresponding service and select the enclosing folder. The importer processes the SQLite file in browser memory. During Tautulli import, Playback compares the original file size with the estimated size of the recap records it keeps. The source database stays intact. It skips user email columns in Tautulli and Seerr and drops account names containing `@` before they enter the report data. Select **Remember this import on this device** to keep the report records and viewer choices in this browser. Leave it unchecked for a session that ends when you close or reload the page. The database file itself stays on your device.

When a Tautulli import opens, **Choose recap viewers** lets you select personal recap recipients and contributors to global stats independently. The **Under 6 hours** preset shows how many accounts fall below six hours of active viewing in the last 365 days. Applying that preset or **Possible test accounts** clears both **Generate recap** and **Global stats** for the suggested accounts. Undo restores each account’s previous choices, and you can still change either checkbox individually. Each viewer receives a suggested alias for peer comparisons. Choose **Randomize** or enter your own. Reopen **Choose recap viewers** from Sources or Users to edit the choices in this tab.

| Source | Backup file | Used for |
| --- | --- | --- |
| Tautulli | tautulli.db | Who watched what, watch time, top titles and viewer rankings |
| Seerr | db.sqlite3 | Who requested each movie or season, when, and its request status |
| Radarr | radarr.db | Which requested movies are in the library and their size on disk |
| Sonarr | sonarr.db | Which episodes are in the library, their storage, and series coverage |

Each service accepts a single SQLite file or an extracted backup folder. The first import can be Tautulli alone. To match request storage, set the Radarr or Sonarr server ID to the matching Seerr server ID before importing. For Radarr and Sonarr, download and extract a backup from **System → Backup**. For Seerr’s SQLite backend, look for `db/db.sqlite3` inside the config folder. Playback reads your original file without changing it. Use a consistent backup because a running service can keep recent changes in a separate SQLite write-ahead log. If you use a filesystem copy, shut the service down cleanly before copying. PostgreSQL installations can use the dashboard’s live connections.

Only the selected database file is opened from each folder. Queries select reporting fields. The database must fit in browser memory. A new import replaces that service’s snapshot. When remembering an import, reopen Playback in the same browser profile or installed Home Screen app. Browser storage is local to that app and device. Use **Forget this import** to remove the saved copy. The standalone copy includes the SQLite reader, styles and scripts and can generate a recap with the network disconnected.

**Include online artwork** is checked in the import prompt by default. Clear it before saving your choices to keep poster lookups off. When enabled, Playback searches supported artwork providers by public title or identifier and downloads matching posters. Each contacted provider sees the requested identifier, search or image and the requesting device’s IP address. The database stays in the browser. Matched thumbnails are embedded in the full viewer webpage for offline use. Playback checks alternate and translated show names when the main catalog title differs. For shows with several editions, Playback compares public catalog details with episode information on this device. Use **Review poster matches** to choose an edition when the match is ambiguous. You can also keep the title card. The fictional sample includes original illustrations.

### Host the web utility

Extract the two files from **Playback-web.zip** into the same folder on your HTTPS website (for example, `/playback/`). To keep the importer private, restrict access to `index.html` using your host’s access controls. If you share story links, allow your recipients to open `story.html`. The package contains generic pages only. `index.html` processes the selected database in the visitor’s browser. Its Content Security Policy restricts outbound connections to artwork providers. `story.html` reads an encrypted story from the link and blocks outbound connections. The host receives ordinary page requests and can see connection metadata such as the visitor’s IP address. Keep the pages free of analytics and third-party scripts.

### Give someone their full recap

From **Export recap → Preview report**, choose **Download all-time viewer webpage (.html)** to send a self-contained file directly. The recipient can open it offline, change dates or presentation, download the current view as a PDF, and save the share card as a PNG. The range picker offers the last 365 days, calendar years, time since Christmas, all available history, the viewer’s first stream, and custom dates. If the chosen range begins before their first stream, the viewer can keep that earlier start for peer comparisons or begin at their own first stream. The HTML includes the available history for every date they can select.

To give the recipient a link on your own website, select **Share full recap** in the preview. The link opens on a cover with **Play** and **Download PDF**. Play lets the recipient choose a timeframe and watch their story in the browser. Download PDF on the cover creates a US Letter PDF for the dates in your preview, using your section choices, artwork and presentation. Playback generates the file on the recipient’s device. After choosing a different timeframe, they can save that version from the report or its final slide.

To give a viewer a searchable list of their sessions, enable detailed viewing history when exporting their personal recap. At the end they can choose **View my history**, or **Download recap PDF** to save the selected recap period. The history option starts off. Date-range summaries still use the playback data needed for the sections you include.

1. Enter the HTTPS folder address, such as `https://your-site.example/recaps/`, and select **Prepare website file and link**. The browser prepares both locally. If you’re on a plain HTTP LAN dashboard, download and open the local preparation file first. Keep that readable preparation file on your device.
2. Choose **Download encrypted recap file** and place that file in the chosen folder under its generated filename. Serve it as a static HTML page on a trusted host. The recipient needs only this file. The database and admin utility stay on your device.
3. Use **Copy recipient link** and send the complete link. Its fragment contains the decryption key. The recipient’s browser can open the recap and generate exports locally. The viewer removes the key from its address bar after opening. To forward access, send the original complete link. Anyone with that link can view and save the recap. Removing the hosted file stops new downloads. Previously saved copies stay readable.

### Share a story by link

In **Export recap → Preview report → Share highlights only**, choose **Create story link** and copy the result. The hosted web utility uses its sibling `story.html` by default. When using a local copy, enter your hosted story viewer’s HTTPS URL. Plain HTTP LAN dashboards offer a downloadable link maker that can create the link locally when opened in a browser.

A highlights link opens on a cover with **Play**. On supported phones, recipients can also choose **Add to Home Screen** for fullscreen viewing. The cover and final slide offer **Download highlights PDF**, with a colorful page for each shared slide. Previously shared highlights links use the updated player. Older standalone full recap files keep the exporter they were generated with. Generate a new full recap file to give its recipient the direct download. For the full report PDF, generate a full recap link from the admin preview. To share a searchable session history, use a full personal recap and enable its history option before exporting.

Only the selected period’s story slides and share card are encoded. The browser generates a fresh AES-GCM key for each link, encrypts the story locally, and puts the ciphertext and key in the URL fragment. The static viewer reads the fragment locally. There is no server-side story record or listing. Treat the complete link as a bearer credential: anyone who obtains a copy can read and forward it. These links cannot be revoked or restricted to a particular person. The downloadable all-time viewer webpage contains more data and has a separate export button.

## Source and license

Playback is MIT licensed. The offline importer and its build script are in **offline/**, and the shared dashboard and export code is in **static/**. Run `python3 offline/build.py` from the repository root to reproduce the standalone pages, the web ZIP and the source ZIP. Ready-to-use browser downloads are attached to [GitHub Releases](https://github.com/michaelratner/playback/releases). The bundled SQLite reader is sql.js 1.14.1, from the npm release verified against its SHA-512 integrity value. Its license and authors are in **vendor/sql.js/**. [sql.js source](https://github.com/sql-js/sql.js/tree/v1.14.1)


The **Episodes watched** table lists shows by playback time during the selected period, longest first. It shows each show's distinct episodes started and finished. **Over 90% watched** gives the count of aired regular episodes with any recorded playback, for example 23 of 25. Playing every aired regular episode earns the gold **all episodes watched** star. Both use the matched catalog through the report end date, including episodes without files, and exclude season 0, specials, and extras. Plays of specials still contribute to viewing totals, as do repeat plays to playback time. In an **All users** report, episode coverage reflects the included viewers collectively.

Tap a show in **Episodes watched** to see each season’s episode titles, completion status, and latest watch date within the selected period. **Unwatched in this period** means the episode has neither recorded playback nor multipart credit in those dates. In **All users**, each episode shows the highest progress reached by an individual viewer and the latest watch date across the included viewers. In a downloaded recap, choosing new dates updates these details offline.

Plex sometimes logs a double episode under just one episode number. Playback checks which episodes share a library file and matches its runtime and date added against the historical play. When the combined file reaches the TV completion threshold, each episode gets credit on the playback date. For example, one completed S04E25–E26 file counts as two episodes watched, one session, and the time actually played. With partial playback, a companion episode needs position evidence before it can count as started.

A show is **Completed** when one viewer finishes its first and last aired regular episodes and at least 96% of its distinct aired regular episodes. The calculation uses the configured TV episode threshold and the report’s selected period. Finishing the first part of a consecutively numbered multipart story also credits its matching later parts in the same season, for example *Finale (I)* and *Finale (II)*. The episode list labels this **Watched (inferred from Part I)**. Dates, playback time, session counts, and the Started and Finished columns come from recorded playback.

Each personal recap tile shows the viewer’s rank for the selected dates. The first three places earn gold, silver, and bronze trophies. Equal values share a rank. **Requests** ranks viewers by the storage used by their fulfilled requests, counting each matched file once per viewer. Its denominator includes only viewers with known storage. Changing dates in an exported recap recalculates the rankings offline.

Viewer comparisons show movies completed, episodes completed and viewing time. Quick options can toggle each measure, session counts, the peer average and the leading viewer. Popular shows rank by viewer count and show how many completed episode watches those viewers logged, including rewatches. Popular movies rank by the number of viewers who completed the movie. Titles tied on viewer count appear alphabetically. Highlights flag three or more estimated views of the same movie or episode in the selected period.

Estimated streaming data uses the recorded stream bitrate and active watch time, including local and remote streams. Coverage shows how many sessions contributed to the estimate. In live mode, Playback fills missing bitrates in each viewer’s saved history from the local Tautulli database when available. This preserves the saved sessions and their refresh date. For an API-only connection, choose **All users → Refresh viewing history** to request missing stream details for eligible viewers. The offline importer reads recorded rates from the backup’s media-info table. Sessions without a recorded rate remain outside the transfer estimate.

## Home network access

On the host Mac, open **Sources → Local network access**, choose **Off**, **On · No password**, or **On · Password protected**, and click **Apply**. Enter this Mac’s private LAN IPv4 address when enabling sharing for the first time. Changes take effect immediately and persist across restarts. Open the displayed address on other devices. Password mode uses the generated credentials under **Show network sign-in**. Open mode allows anyone who can reach the address to use the dashboard. Sharing settings and service credential editing are available only from the host’s loopback address. LAN access uses HTTP and is intended for a trusted home network.

Use **Download all-time viewer webpage (.html)** in the Wrapped preview to share a single self-contained recap. The full viewer file opens with a timeframe picker. The last 365 days are selected by default. Recipients can switch between Replay and Wrapped in their browser, and explore other dates using the included history. In a browser, readers can choose a rolling, calendar-year, Christmas, all-time or custom range. Rolling periods end on the export date. Changing dates recalculates the enabled sections locally, including peer comparisons. Requests are filtered by request date and their viewing status uses the full saved history. PDF and video exports capture the selected period. Section buttons scroll within the file. In a browser, readers can sort the displayed requests by date, title or size. Attachment previews that disable scripts show the sections in reading order and requests newest first. The storage summary covers every included fulfilled request in the selection, including those beyond the display limit. The file includes the selected report content, with peer aliases in comparisons.

Replay and Wrapped finish with a portrait share card. It ranks up to five shows and five movies by included watch time for the selected dates and shows the viewer’s total watch time. The Top titles item limit applies to each list. The card is also at the bottom of the report. Choose **Save image** for a PNG to attach in Messages, or **Share image** to open the device’s share sheet where file sharing is available. In either story, tap on the right to advance or the left to go back. The last card stays open for saving.

Live poster cards try Plex artwork and then the matching Sonarr series or Radarr movie. In the report preview, **Webpage posters** controls which thumbnails go into the standalone HTML. The default covers the selected period and all-time leaders. **All date ranges (larger file)** embeds available posters for titles that can appear when the recipient changes dates. Both options work offline once exported.
