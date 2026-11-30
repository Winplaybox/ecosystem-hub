# Notes for AI agents

- Never edit Winplaybox/Remotion for ecosystem work; read it at a pinned SHA only.
- This repo is public: no secrets, no private code, no revenue numbers in committed files.
- Moving a channel? Update its `status` in `registry.json` in the same PR as the step (PLAN §4.1).
- Checks: `npm ci && npm test`, then `GITHUB_TOKEN=$(gh auth token) npm run audit`.
- Never push to `main`; open a PR.
