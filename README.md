# ecosystem-hub

Control room for the Winplaybox video ecosystem. Public: holds no secrets and no private code.

| Path | What |
|---|---|
| [`docs/PLAN.md`](docs/PLAN.md) | Build plan: repo map, security rules, styles, migration waves, milestones |
| [`docs/TOOLS.md`](docs/TOOLS.md) | Research findings for the 19 tools (license, CI fit, verdict) |
| [`registry.json`](registry.json) | Every channel → its new repo, style, wave and migration `status`; every style repo |
| [`scripts/audit.mjs`](scripts/audit.mjs) | Lints every public ecosystem repo's workflows against PLAN §1.5 |

## Repos

| Repo | Visibility | Role |
|---|---|---|
| [Winplaybox/Remotion](https://github.com/Winplaybox/Remotion) | public | Live pipeline. Never edited by ecosystem work. |
| [video-core](https://github.com/winplaybox-YT/video-core) | private | Shared engine (`@winplaybox/video-core`) |
| `style-*` | private | One visual style each, e.g. [style-neon-arcade](https://github.com/winplaybox-YT/style-neon-arcade) |
| [video-actions](https://github.com/winplaybox-YT/video-actions) | public | Runs checks for private repos; `private-package` action for installs |
| `channel-*` | public | One channel each: config, content, schedule, publish |

## Audit

`audit.yml` runs daily (and on PRs) with the read-only `GITHUB_TOKEN`. It fails when a public repo's workflow:

- uses a secret and runs on `pull_request`, `pull_request_target`, `issue_comment` or `workflow_run`;
- has no top-level `permissions:` (or `write-all`);
- uses `set -x` / `bash -x`;
- uploads or caches `node_modules`, `.private`, `bundle`, `build` or `dist`.

```sh
npm ci && npm test
GITHUB_TOKEN=$(gh auth token) npm run audit
```

## Registry status

`legacy` (still published by Remotion) → `shadow` (new repo renders in `PUBLISH_MODE=dry`) → `live` → `migrated`.
Channels were imported from `channels/channels.ts` at the SHA in `importedFrom`.
