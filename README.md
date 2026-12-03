<div align="center">

<img src="assets/icon-128.png" width="100" alt="PSNP++">

# PSNP++

**Two-way sync for your [PSNP+](https://psnp-plus.huskycode.dev) game lists, across every device.**

<img src="assets/sync.gif" width="100%" alt="Two devices side by side: a game added on the desktop syncs, the laptop's chip says Reload page, and after the click the game is there too">

PSNP+ keeps its game lists in the browser, so a wishlist built on the desktop
does not exist on the laptop. PSNP++ syncs them through a small service you
host yourself, and takes a daily backup before anything is removed.

<picture><source media="(prefers-color-scheme: dark)" srcset="assets/divider-short-dark.png"><img src="assets/divider-short-light.png" width="440" alt=""></picture>

<p>
<img src="https://img.shields.io/badge/JavaScript-201F1D?style=for-the-badge&logo=javascript&logoColor=EDE9E2&labelColor=201F1D" alt="JavaScript"><img src="https://img.shields.io/badge/Tampermonkey-userscript-201F1D?style=for-the-badge&logo=tampermonkey&logoColor=EDE9E2&labelColor=201F1D" alt="Tampermonkey userscript"><img src="https://img.shields.io/badge/FastAPI-201F1D?style=for-the-badge&logo=fastapi&logoColor=EDE9E2&labelColor=201F1D" alt="FastAPI"><img src="https://img.shields.io/badge/SQLite-201F1D?style=for-the-badge&logo=sqlite&logoColor=EDE9E2&labelColor=201F1D" alt="SQLite"><img src="https://img.shields.io/badge/MIT-201F1D?style=for-the-badge&labelColor=201F1D" alt="MIT licensed">
</p>

**[Live →](https://trippixn.com/psnppp)** &nbsp;·&nbsp; **[Install →](https://trippixn.com/psnppp.user.js)**

<sub>Needs <a href="https://www.tampermonkey.net">Tampermonkey</a> and <a href="https://psnp-plus.huskycode.dev">PSNP+</a>, and a sync service of your own (<a href="#run-your-own">below</a>).<br>
Then right-click the chip on any psnprofiles.com page and paste your sync key. It updates itself.</sub>

</div>

<div align="center">

PSNP++ is open source (MIT), built for one setup and shared so you can run your own.

**~7,000 lines JavaScript + Python** · **570+ tests** · no framework

</div>

## <picture><source media="(prefers-color-scheme: dark)" srcset="assets/icon-play-dark.png"><img src="assets/icon-play-light.png" width="22" align="top" alt=""></picture> &nbsp;See it in action

**Both devices changed it? Both changes stay.** Every sync is a three-way merge
against the last version both sides saw, so a game added on the desktop and
another added on the laptop before either synced end up on both.

<img src="assets/merge.gif" width="100%" alt="Both devices add a different game before either has synced; after the sync and a reload each, both lists hold both games">

**A slip is one click to undo.** Right-click the chip, open Backups, and
restore any of the last three daily snapshots. The service keeps every push
behind that too.

<div align="center"><img src="assets/restore.gif" width="420" alt="A wishlist down to two games; right-click the chip, open Backups, restore yesterday's, and after the reload all five games are back"></div>

## <picture><source media="(prefers-color-scheme: dark)" srcset="assets/icon-spark-dark.png"><img src="assets/icon-spark-light.png" width="22" align="top" alt=""></picture> &nbsp;Highlights

- **One chip, every state.** Synced, syncing, offline, reload: the corner chip
  says it at a glance. Left-click syncs, right-click opens the settings.
- **Syncs when it matters.** On load, when you come back to the tab, and a few
  seconds after any edit.
- **Fails closed.** If PSNP+ changes how it saves lists, syncing stops and the
  chip says so. Nothing is uploaded and nothing local is touched.
- **Leaves PSNP+ alone.** It only reads and writes the lists PSNP+ saves in the
  browser. Nothing of PSNP+ is copied or patched, so its updates just arrive.
- **Updates itself** through Tampermonkey, and the chip says when one is out.

## <picture><source media="(prefers-color-scheme: dark)" srcset="assets/icon-server-dark.png"><img src="assets/icon-server-light.png" width="22" align="top" alt=""></picture> &nbsp;Run your own

The install above syncs against the author's server, which needs a key you will
not have. To use PSNP++, run your own copy:

1. **Deploy** `sidecar/` (FastAPI over SQLite) behind a reverse proxy: see the [deploy guide](sidecar/deploy/DEPLOY.md).
2. **Repoint** the script: `DEFAULT_ENDPOINT` in [`config.mjs`](userscript/src/storage/config.mjs), the update URLs in [`update-check.mjs`](userscript/src/ui/update-check.mjs), and `@downloadURL`, `@updateURL` and `@connect` in [`banner.txt`](userscript/banner.txt).
3. **Release** with `npm run release`. It runs both test suites, bumps the version and checks what goes live.

```bash
npm install && npm test && npm run test:sidecar && npm run lint
```

To test against another host without rebuilding, right-click the chip and set the endpoint.

<picture><source media="(prefers-color-scheme: dark)" srcset="assets/divider-dark.png"><img src="assets/divider-light.png" width="100%" alt=""></picture>

<div align="center">

<picture><source media="(prefers-color-scheme: dark)" srcset="assets/mark-dark.png"><img alt="Trippixn" src="assets/mark-light.png" width="30"></picture>

Built by **[Trippixn](https://trippixn.com)** &nbsp;·&nbsp; [discord.gg/syria](https://discord.gg/syria)

<sub>PSNP+ is by <a href="https://psnp-plus.huskycode.dev">HusKyCode</a>; PSNP++ contains no part of it and modifies none of it.<br>
MIT licensed, as-is. Issues and pull requests are not monitored. The lists in the demos are made up.</sub>

</div>
