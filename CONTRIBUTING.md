# Contributing to Network.io

Thanks for helping. Network.io is a client-side network lab simulator: every
device is a TypeScript object, every protocol is simulated deterministically,
and nothing in the core needs a server or an account. That makes it easy to
contribute — and easy to break a lab someone depends on, so the rules below
exist to protect published content.

## Quick start

Prerequisites: **Node.js 22+** and npm (the Vite 8 toolchain and this dev box
both run 22/24; there is no `engines` pin, so a newer Node works too). No
Docker, database, or account needed for core work.

```bash
npm install
npm run dev          # Vite dev server
npm test             # Vitest, single run
npm run test:watch   # watch mode
npm run typecheck    # tsc --noEmit
npm run build        # typecheck + production bundle
```

`npm run dev` is enough to use the whole simulator: 3D sandbox, CLI, labs,
learning paths, and local progress. The login/sync UI only appears if you
create a `.env.local` with Supabase credentials — see the README's
[Accounts & sync](README.md#accounts--sync-optional) section. Leave it unset
and everything else still works offline.

## What each command guarantees

| Command | Must be green before a PR |
|---|---|
| `npm test` | Yes — the full suite, not a subset |
| `npm run typecheck` | Yes |
| `npm run build` | Yes — this also runs typecheck |

There are no lint/format scripts; match the surrounding style (2-space
indent, double quotes, trailing commas) and let the existing tests catch the
rest.

## Repository layout

```
src/core/          the simulation — pure TS, no DOM, no network
  devices/         Pc, Switch, Router (the DeviceModel implementations)
  net/             arp, dhcp, ospf helpers, RIB, STP
  cli/             table-driven CLI registry + per-device command sets
  worker/          SimHost + the Web Worker transport
src/lab/           netlab/1 schema, checks, runner, sample loader
src/paths/         netpath/1 schema, loader, completion, glossary
src/ui/            React views, 3D scene, terminal, state stores
content/           bundled labs and paths, English and Indonesian
docs/              lab authoring, divergences, device-model API
tests/             mirrors src/ one directory deep; integration tests too
```

Read `docs/device-model-api.md` before touching `src/core/`. Read
`docs/lab-authoring.md` before touching `content/` or `src/lab/`.

## The three things that are frozen

1. **`netlab/1`** — the lab file schema. Existing labs in `content/` and
   anywhere a learner has exported must keep loading. Add optional fields
   only.
2. **`netpath/1`** — the curriculum schema. Same rule.
3. **The English ↔ Indonesian content lock** — technical terms and inline CLI
   code spans must stay byte-for-byte identical across locales, and both
   locales must cover the same lab IDs. Tests in `tests/paths/` and
   `tests/content/` enforce this; a "translation improvement" that breaks it
   is a test failure, not a nitpick.

If you believe a frozen contract must change, open an issue first. Say what
breaks, why it cannot be additive, and how existing content is migrated.

## Adding or changing a lab

1. Copy an existing lab from `content/en/labs/` and adapt it.
2. Validate it: the in-app author view exports only validated labs, and
   `tests/lab/samples.test.ts` loads every bundled lab through the same
   validator your file will meet.
3. Add the Indonesian counterpart under `content/id/labs/` with the same id
   and translated prose, locked terms unchanged.
4. Full details: [docs/lab-authoring.md](docs/lab-authoring.md).

## Changing simulator behavior

- One behavior change, one PR. Protocol work and UI work do not share a PR
  unless the UI is required to exercise the protocol.
- Every new observable behavior needs a test that drives `SimHost` (see
  `tests/core/dhcp.test.ts` for the compact pattern). Do not test device
  internals directly when a public command/snapshot covers it.
- If your change diverges from real Cisco IOS, add an entry to
  [docs/divergences.md](docs/divergences.md) in the same PR — that page is the
  project's promise that simulator output is never mistaken for the real
  thing.
- Keep determinism: virtual time only, no `Math.random()`, no `Date.now()` in
  the simulation. `tests/integration/*` rerun sequences and compare snapshots.

## UI and i18n

- Every new user-visible string goes through `t()` with entries in
  `src/i18n/id.ts` (English is the default/fallback). Add both in the same PR.
- Prefer semantic, accessible markup; the 3D scene needs a keyboard-reachable
  equivalent for any action it makes available to the mouse.

## Commit and PR conventions

Commits follow [Conventional Commits](https://www.conventionalcommits.org/):
`feat(p3): ...`, `fix: ...`, `docs: ...`, `test: ...`, with the scope matching
the phase or area when it helps (`feat(p4)`, `fix(progress)`).

Before opening a PR:

- [ ] `npm test`, `npm run typecheck`, and `npm run build` are green locally
- [ ] New behavior has a test that drives the public seam
- [ ] Any new IOS divergence is documented in `docs/divergences.md`
- [ ] UI strings added to both `en` and `id`
- [ ] Lab/path content changes keep both locales in sync
- [ ] The PR description says what changes for a learner, not just what files
      moved

Small PRs get reviewed fastest. If you are unsure about scope, open a draft PR
or an issue and ask before building the whole thing.

## Where things are documented

| Doc | Covers |
|---|---|
| [README](README.md) | what the project is, quickstart, status |
| [docs/device-model-api.md](docs/device-model-api.md) | how to add a device model, protocol, or CLI |
| [docs/lab-authoring.md](docs/lab-authoring.md) | how to author and validate a lab |
| [docs/divergences.md](docs/divergences.md) | every known deviation from real IOS |
| [docs/superpowers/](docs/superpowers/) | design doc and per-phase implementation plans |