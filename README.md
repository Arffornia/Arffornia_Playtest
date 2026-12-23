# Arffornia playtest

Everything between "an agent opened a PR" and "Brian says it works":

- `kit/`: **`playtest up <pr>`**. It takes a fixed, capped slot on the homelab cluster for a PR,
  waits until it answers, and prints the URL and a 10-minute checklist. Argo CD builds the
  environment from a small file in this repo (spec 016, phase 3).
- `envfiles/`: **pack-files**, the small nginx that serves a modpack ref to the test server and
  the beta launcher, with the mod tag and the test profile applied (below).
- `checklists/sessions.json`: the checklist rows for the held class-C PRs, grouped into the 4
  playtest sessions of spec 016. `playtest checklist` and `playtest card` read it.
- `agent/`: the autonomous playtester (a dev-only probe mod and its tools). Not wired in yet.

## Install the `playtest` command

`playtest` needs Node 20+ and the GitHub CLI (`gh`, logged in). Pick one:

```sh
# Nix (NixOS, or any machine with flakes)
nix profile install github:Arffornia/Arffornia_Playtest
nix run github:Arffornia/Arffornia_Playtest -- status        # or run it once without installing

# npm (any OS)
npm install -g github:Arffornia/Arffornia_Playtest

# from a clone, no install
node kit/playtest.mjs status
```

On NixOS you can also take `packages.<system>.playtest` from this flake as an input of your
system configuration.

## Use it

```sh
playtest up Arffornia/Arffornia_Website#115        # a website slot: https://pr1.arffornia.com/
playtest up Arffornia/Arffornia_Mods#49 Arffornia/Arffornia_Provisioning#35
                                                   # the pack slot: beta launcher, Test slot
playtest status                                    # slots, who holds them, expiry, health
playtest extend pr1 24h                            # more time (7 days at most)
playtest down pr1                                  # free it now
playtest checklist Arffornia/Arffornia_Website#91  # the checklist rows for a PR
playtest report Arffornia/Arffornia_Website#115 --verdict ok --notes "..." --post
```

A PR URL works too. `playtest help` lists every flag.

### The demo, on this machine

```sh
nix run github:Arffornia/Arffornia_Playtest -- demo        # the demo pack, a private server and the game; closing the game stops it all
nix run github:Arffornia/Arffornia_Playtest -- demo visit  # the same, as an inspection visit in prepared stops
nix run github:Arffornia/Arffornia_Playtest -- demo reset  # forget the world, the player and the progression
nix run github:Arffornia/Arffornia_Playtest -- demo console "<command>"  # one command on the running server
```

Linux with Docker, about 11 GB of free memory and no Microsoft account: the server only listens on this machine
and does not check who joins. Versions are frozen in `kit/demo/pins.json`, the stages come from
`kit/demo/model.json`, and everything lives in `~/.arffornia-playtest/demo` (delete it to undo).

In game, `/trigger kit set 1`, `2` or `3` gives the items of a checkpoint: the Elevator and the first goal, the
Smelter, the Noyau. The contents are the functions of `kit/demo/datapack`.

`demo visit` is for judging new work without playing up to it. The player lands in a hub; `/trigger stop set <n>` (or a
click in the chat) goes to stop `n`, rebuilds it, gives its items and says what to do and what to judge; `0` is the hub.
Every start is a clean world and a clean progression, for its own player, so the world of `demo` is left alone.

The next visit is a new `kit/demo/visit.json` and new pins, no code. At its top: `title`, `hub` (`stand`, `sign`, `area`),
`elevator` (`x y z` of the built Elevator, always there) and `stops`. A file that cannot work is refused by `npm test`.
The one thing written in code is the block layout of a formed Smelter (`SMELTER` in `kit/lib/visit.mjs`).

| Key of a stop | What |
|---|---|
| `n`, `title`, `minutes`, `do`, `judge` | its number, and what the sign and the chat say |
| `stand`, `sign` | where the player arrives (`x y z yaw pitch`) and where the sign floats |
| `area` | `x1 z1 x2 z2`, emptied and floored at each visit; needed by `blocks` and `smelters`, clear of the Elevator |
| `blocks`, `labels` | commands that build the spot, and small floating names |
| `smelters` | formed Smelters: corner `at`, `items` and `fuel` as `[slot, item, count]` |
| `items`, `run` | what the player gets, in hotbar order, and commands run as the player |
| `goals` | resets the progression, then completes that many stage 1 goals; `elevator` empties the built Elevator |

### The slots

| Slot | Address | Runs | Cap |
|---|---|---|---|
| `pr1`, `pr2`, `pr3` | `https://pr<k>.arffornia.com/` | one Website PR: its chart and its `pr-<n>-<sha7>` images, its own seeded Postgres | 768 MiB each |
| `slot` | `test.arffornia.com:25566` (whitelisted), files on `https://test.arffornia.com/pack/` | the pack: a Provisioning PR, a Mods PR (`pr-<n>` jar), or both; `playtest up main` runs `main` with the `edge` mod. With no file the server is off and uses no memory | 8 GiB |

Launcher PRs have no slot: `playtest up` prints where to download their beta artifact
(`launcher-pr-<n>`). Fork PRs are never deployed.

### Five evenings with friends

`playtest evenings` gives the test server to a few friends for several evenings: the demo pack, the same version every
evening, and a world that is kept and saved each night. Every other command still starts a throwaway world.

```sh
PACK=<full commit of Arffornia_Provisioning>            # git ls-remote https://github.com/Arffornia/Arffornia_Provisioning main
playtest evenings $PACK v1.1.0 --first-start --dry-run  # shows envs/slot.yaml, writes nothing
playtest evenings $PACK v1.1.0 --first-start            # evening 1, no world yet, for 14 days (--ttl, 21 days at most)
playtest evenings $PACK v1.1.1 --backed-up              # an update, after a backup; it prints the command to go back
playtest down slot --force                              # the end: the server stops, the world and the backups stay
```

The file it writes on the `envs` branch differs from a test by `world`, a commit and a release:

```yaml
world: "evenings"
provisioningRef: "<40-character commit>"
modTag: "v1.1.0"
```

- **Only a release of the mod is accepted.** `edge` is rebuilt at each merge and `pr-<n>` is deleted with its PR.
  Never replace the jar of a release by hand during the evenings: nothing checks it. Publish a new release.
- **An update keeps the end date**, unless `--ttl` gives another one.
- **While it runs, `up` and `down` refuse the test server.** Mods and Provisioning PRs wait or use `--local`.
- **When it expires**, the server stops like any slot. The world stays: the same command with
  `--backed-up` brings it back. The slot file is gone by then, so the command cannot check the version for you.
- The website is not frozen by this file. Backup, update, going back and the website:
  [runbook](https://github.com/TheGostsniperfr/infra/blob/main/docs/runbooks/arffornia-five-evenings.md).

### What `up` does

1. Checks every PR: open, from this repository, CI green on the head, and what the slot pulls
   is published (the website `pr-<n>-<sha7>` images, the mod `pr-<n>` pre-release).
   `--force` deploys anyway.
2. Checks that the cluster answers (`staging.arffornia.com`). If it does not, it stops and offers
   `--local`. `--no-wait` skips the wait and prepares the slot for when the cluster is back:
   that is how an agent sets a slot up before Brian opens the card.
3. Takes a slot: the one in `--slot`, the slot that already holds these PRs (it is refreshed to
   the new head), or the first free one. An expired slot counts as free.
4. Writes `envs/<slot>.yaml` on the `envs` branch (below), waits until the URL answers (website
   `/`; pack: pack-files serves the requested ref and the server answers a ping), then prints the
   URL and the checklist, and opens the browser for a website slot.

### Agents and concurrent writes

The slot files live on the **`envs` branch** of this repo, never on `main`. Every write is a
normal commit, checked against the blob SHA read before. There is no force-push and no history
rewrite, so a slot that someone else changed in between is refused, never overwritten:

- **contents API** (default): a create sends no SHA and an update or delete sends the one it
  read; GitHub refuses a stale one (409/422);
- **git** (fallback, or `ARF_PLAYTEST_WRITE=git`): a small clone in `~/.arffornia-playtest`
  rebuilds the commit on the fetched `envs` head after the same SHA check, and pushes it without
  force, so the server refuses anything but a fast-forward. Agent sandboxes that allow git pushes
  but not REST writes use this path automatically.

Either way `playtest` says "changed while this command ran". With `--via-pr`, the same change
goes on a new `playtest/<slot>-<time>` branch with a PR into `envs` instead; merging it (merge
commit) applies it. Use it where committing to a shared branch is not allowed.

The file format is fixed by `kit/lib/slots.mjs` (`validateEnv`): known slots and kinds, allowed
repositories, full SHAs, a safe character set, and at most 7 days ahead. The CLI refuses to
write anything else, and the reaper removes anything else it finds.

### Expiry, night, cluster off

- **TTL:** 48 h by default (`--ttl`), extendable with `playtest extend`, 7 days at most (five evenings: 14 and 21 days).
- **Reaper:** `.github/workflows/reap.yml` runs every 3 hours. It deletes the files that
  expired, whose PR is closed or merged, or that are invalid. Argo CD then removes the
  environment.
- **Night:** the slots sleep from 03:00 to 07:00 (Paris) like the prod server, and when the
  homelab is off. The files stay, so the environments come back by themselves.
- **`--local`:** when the cluster is off, `playtest up <pr> --local` runs the light (one mod),
  full (the pack, in Docker) or website (docker compose) environment on this machine. One at a
  time; `playtest down --local` stops it. The light environment starts the dev server and waits
  for it, then starts a dev client that joins it. If either dies, or is not ready in time (server
  25 min, client 20 min; `ARF_PLAYTEST_SERVER_TIMEOUT_MIN`, `ARF_PLAYTEST_CLIENT_TIMEOUT_MIN`), it
  stops both and prints the last lines of its log. The logs are in `<worktree>/run/playtest/`. Closing
  the game client stops the server (and the website API) too, and frees the lock; `watch.log` says when.

  Both runs also load **Create**, at the version the PR's `build.gradle` names (`compileOnly`, declared optional in
  its `neoforge.mods.toml`). The shipped tutorials need it: the tour's sandbox milestone delivers
  `create:andesite_alloy` and unlocks `create:hand_crank`, so without it the tour cannot load. It keeps
  the PR test close to what a new player meets; the rest of the pack stays in the full environment.

  The player who joins is a server **operator** (level 4), so every command works: the server's Gradle run writes
  `run/ops.json` for the name the PR's `client` run passes (`--username`, `Dev` if it sets none) with the
  offline UUID the server derives from it (`online-mode=false` ignores the client's `--uuid`). Once the client
  joins, `playtest` checks the name it logged against `ops.json` and says `operator: <name>` or warns.
  `--no-op` removes that player from `ops.json`, to test as a regular player.

  The client renders on the **host GPU**. The mod's dev shell forces software rendering (llvmpipe) for the
  agents' headless screenshots; for the interactive client, `playtest` unsets `LIBGL_ALWAYS_SOFTWARE`,
  `__GLX_VENDOR_LIBRARY_NAME` and `LIBGL_DRIVERS_PATH` and puts `/run/opengl-driver/lib` (and `-32`) first in
  `LD_LIBRARY_PATH` on NixOS. Once the client joins, it prints the renderer (`GPU: NVIDIA GeForce ...`) or a loud
  warning if it is still software. `--software-gl` keeps the dev shell's software rendering. The server is unaffected.

  Before the server, the light environment starts the **website API** (`kit/local-api/compose.yaml`,
  project `arf-playtest-api`): the `ghcr.io/arffornia/arffornia_website:main` and
  `nginx_arffornia_website:main` images with their own Postgres, migrated and seeded like staging
  (`E2ESeeder`, no prod data), on `http://127.0.0.1:8000/api`. The database is kept between runs (volume
  `arf-playtest-api_db`), so the dev world and the API agree on player progressions; `docker volume rm
  arf-playtest-api_db` starts over. A small nginx in front serves `/icons/` from arffornia.com, the public item
  icons staging uses too, so the graph has its icons. Each run creates a new service account:
  its id and secret are generated on this machine, written only to `~/.arffornia-playtest/local-api/api.env`
  (`0600`) and the run's `config/arffornia-server.toml` (in a `0700` folder), and never printed; the API URL
  goes to `config/arffornia-common.toml`. Each run also pulls the latest `:main` images (offline, the
  local ones are used). The server starts once the API hands out a service token and serves
  `/progression/model`, so the progression graph (G), shop and quests work. `--no-api` skips it and
  leaves the configs alone. `playtest down --local` also removes the API containers.

  | Local environment | Runs | RAM |
  |---|---|---|
  | light | dev server + dev client (Gradle) | about 4 GB |
  | light, website API | Postgres 256 MiB, PHP 384 MiB, nginx 64 + 32 MiB (capped; about 150 MiB idle) | + 0.75 GB at most |
  | full | the pack in the production server image | about 12 GB |
  | web | the website PR's docker compose dev stack | not measured |

## How the cluster side works

All of it is in [TheGostsniperfr/infra](https://github.com/TheGostsniperfr/infra) (`k8s/apps/arffornia/playtest`,
`k8s/config/arffornia/{staging,slot,previews,playtest}`):

- Two Argo CD `ApplicationSet`s read `envs/*.yaml` here (git file generator, public repo, no
  token): `playtest-website` makes one app per `pr<k>.yaml`, `playtest-pack` makes the `slot`
  app only while `slot.yaml` exists, so the test server is off (no memory used) between tests.
- Their `AppProject` `playtest` allows only the slot namespaces, no cluster-scoped objects, and
  no `VaultSecret`, `NetworkPolicy`, `ResourceQuota`, RBAC or Argo objects.
- Each slot namespace has a `ResourceQuota` (the hard cap), and Kyverno adds a `LimitRange`
  and a default-deny `NetworkPolicy`. Egress goes to DNS, the internet and, for the test
  server, staging; never to prod namespaces, the LAN or Vault. Kyverno also pins the images
  (`ghcr.io/arffornia/*`, `itzg/*`, `postgres`) and the hostnames each namespace may route.
- The test server and both website kinds use staging data only: seed data
  (`E2ESeeder`), staging secrets from Vault (written by Terraform), the staging API.

## pack-files (`envfiles/`)

The config-updater and the launcher read a Provisioning ref over HTTP (`BASE_URL`). pack-files
answers in its place:

- `config/<kind>/modList.json`: the `Arffornia/Arffornia_Mods` entry gets `MOD_TAG` (`edge`,
  `pr-<n>`) instead of `latest`. Nexus_Mods resolves it with `releases/tags/<tag>`, so pre-releases
  work and nothing changes in Nexus_Mods or the config-updater.
- The files listed in the profile (`/etc/pack-files/profile.json`) get string replacements, for
  example the API URL and the database host, so the test server talks to staging. Their hash in
  `config/<kind>/index.json` is recomputed, so the updater accepts them.
- Everything else is proxied to raw GitHub at `PROVISIONING_REF` (`refs/heads/main` or a commit SHA).
- `/_pack` says what it serves; `/healthz` answers `ok`.

`npm test` covers the rewrites; `envfiles/test/smoke.sh` builds the image and runs it against a
fake raw GitHub (needs Docker). The image is published on every `main` push as
`ghcr.io/arffornia/playtest-envfiles:tree-<12>`, where `<12>` starts the git tree hash of `envfiles/`. The tag depends only on the files, so infra can pin it before the image exists.

## Rules

Free tools only (GitHub-hosted runners, the homelab cluster). One full-pack environment at a
time. Staging and slots never get prod data or prod secrets. The probe mod never ships in the
player pack.

Specs: [kit](docs/kit-spec.md), [agent](docs/agent-spec.md), and spec 016 in
[Arffornia/docs](https://github.com/Arffornia/docs/blob/main/docs/specs/016-testable-build/spec.md).

## License

[MIT](LICENSE), (c) Brian Perret and Arffornia contributors.
Original art of the Arffornia projects is CC BY 4.0, see the LICENSE-ASSETS file of the repository that holds it.
