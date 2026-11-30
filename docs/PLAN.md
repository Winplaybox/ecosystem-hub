# Winplaybox video ecosystem — build plan

> **Decisions since this plan was written (they override the text below):**
> - **No GitHub Packages.** Actions don't start in private Winplaybox repos (account billing block), so private repos can't publish
>   packages. Every build runs in a public repo instead: [video-actions](https://github.com/winplaybox-YT/video-actions) checks out
>   `video-core` / `style-*` at a pinned tag or SHA with the read-only `WINPLAYBOX_PRIVATE_TOKEN` secret, runs their checks, posts
>   the `video-actions/check` commit status back, and its `private-package` action packs them for channel repos. Read
>   `WINPLAYBOX_PACKAGES_TOKEN` / "GitHub Packages" below as `WINPLAYBOX_PRIVATE_TOKEN` + `private-package`.
> - Repos stay under the Winplaybox user account for now.

Based on a read-only pass over `Winplaybox/Remotion` at `086e147` (engines/, channels/, scripts/, .github/workflows/, docs/, the `channel-stats` branch) and the 19-tool research. Nothing was created, committed or pushed.

## 0. What exists today (the things the plan has to carry over)

| Area | Today | Carry-over decision |
|---|---|---|
| Runtime | Remotion **4.0.257**, React 18.3, fiber 8 / drei 9 / three 0.169, zod 3, TypeScript 5.6, Node 20 | Keep this pin set in video-core v1. Upgrade (Remotion 4.0.5xx, React 19) only as a separate major after all channels are migrated. |
| Shared code | `packages/{core,motion,camera,audio,visuals,scene-runtime}` (npm workspaces, webpack aliases `@core/@motion/@audio/@visuals/@camera` in `scripts/engine-qa.ts`) | These become `@winplaybox/video-core`. |
| Engines | ~20 in `engines/`: odd-orbit (Chakra), track-vehicle (KPC), story-diorama (EBS, Dharm Sankat, KHM, IHT, AllTrainReels, Bachke Dikhao), story-visual-v2 (MindNest V2), liar-lineup (Jasoos Bhai), code-lock (Dimaag Lock), puzzle-marathon, breaking-desk, versus-split, ai-tool-short, unpaper-short, narrator-video, … plus `engines/catalog.ts`, `ask-outro.ts`, `_template` and `scripts/new-engine.mjs` | Each engine moves into the style repo whose look it owns. Content and per-channel rules go to channel repos. |
| Looks | 69 code-only looks (`packages/visuals/src/styles`, `docs/style-catalogue.json`). Per-channel rotation lives in `channels/looks.ts`, with `colourSafe` for puzzles | Rotation goes into each channel config. Look code goes to style repos. |
| Channel registry | `channels/channels.ts` (812 lines): slots, `postNumber`, `startDate`, `weekdays/dates`, `autoPublish` + `LIVE_<ID>`, metadata, voice, answer comments, long-form variants (chakra-marathon, kpc-championship, ebs-season-long, dharm-sankat-long) | One `channel.config.ts` per public channel repo, validated by a zod schema in video-core. |
| Voice | `channels/voices.ts` profiles plus `scripts/narration/narrate.py`. The chain is Kokoro → Gemini TTS → Edge; Kokoro has no ar/de/ko/fil/vi | video-core `voice` module. |
| Render | `prepare-voice.yml` writes voices to the `render-queue` branch. **An external Claude routine renders at 04:41 IST**. `publish-channels.yml` (hourly, plus a Supabase pg_cron backup tick) runs `due.ts` → `post.ts`, with a CI render fallback | The new ecosystem renders **only in GitHub Actions** in the channel repo. No external renderer and no render-queue branch. |
| Publish | `scripts/publish/{youtube,meta,social}.ts`. YouTube is scheduled upload; then IG +5 min, FB teaser +10, Pinterest +15. Answer comments and engage jobs | video-core `publish` module. |
| Idempotency | Supabase ledger `videobot.channel_posts` (RPCs `videobot_channel_posts_status / _record / _social`), keyed on (channel, date, slot). `post.ts` checks it before uploading | **Shared by old and new pipelines during migration.** This is how the cutover avoids double posts (§6). |
| Quota | 1,600 units per upload against 10,000 per day per GCP project, so about 6 uploads/day/project. Dimaag Lock and EBS already use their own `_CLIENT` projects | One GCP project per ≤6 daily uploads, recorded in the hub. |
| Stats | `scripts/publish/stats.ts` → `channel-stats` branch. **The Analytics API is disabled in GCP project 11450711882**, so every 28-day number for the main channels is "?" | Enabling it is step 1. |
| Security gaps | The old repo is **public**. `channel-stats.yml`, `verify-secrets.yml`, `voice-bakeoff.yml`, `voice-samples.yml` and `ci.yml` run on `pull_request` | New repos never do this (§1.5). The old repo stays untouched as instructed. |
| Policy conflict | `docs/style-catalogue.json` says `ai_usage: none`, but MindNest V2 (`mindnest-daily-episodes.yml`) generates Gemini art + rembg cutouts | Decide per style (§3). Storybook keeps Gemini art; the other styles stay code-only. |

Audience snapshot (`channel-stats` branch, 2026-11-30, lifetime):

| Channel | Subs | Views | Public videos |
|---|---|---|---|
| Digital Immortals (Kaun Hoon Main) | 2,170 | 507k | 189 |
| EpicBharatSaga | 21 | 15.7k | 163 |
| Chakra Puzzle | 1 | 2.9k | 76 |
| Kaali Peeli Chase | 2 | 2.7k | 76 |
| Jasoos Bhai | 2 | 2.2k | 52 |
| Dimaag Lock | 2 | 2.2k | 40 |

Dimaag Lock 28d: 46% average viewed, 13 s. Jasoos Bhai 28d: 37%, 19 s. The other ~16 tokens (MindNest ×11, IHT, AllTrainReels, Unpaper, Breaking Desk, Versus Split, Bachke Dikhao) have not launched or have no data.

## 1. Repo map

```
winplaybox (GitHub owner)
├─ video-core            PRIVATE  npm @winplaybox/video-core (GitHub Packages)
├─ style-<name>          PRIVATE  npm @winplaybox/style-<name>  (5-8 repos, §3)
├─ video-actions         PUBLIC   reusable workflows + composite actions (no secrets, no proprietary code)
├─ channel-<name>        PUBLIC   one per channel: config, content, schedule, publish; secrets in GitHub Secrets
└─ ecosystem-hub         PUBLIC   dashboard (GitHub Pages), registry, templates, new-channel/new-style generators
   (ecosystem-hub-data   PRIVATE  optional: raw analytics JSON if per-video revenue must not be public)
```

### 1.1 video-core (private)
Modules, each a subpath export (`@winplaybox/video-core/render`, …):
- **contracts**: zod `ChannelConfig` (port of `ChannelConfig`/`PostMeta`/`VoiceLine`), the `StylePackage` interface `{compositions, schema, durationFrames, voiceLines?, answer?, seconds}` (port of `EngineEntry`), and the master render contract (1080×1920, 30 fps, H.264 yuv420p, AAC).
- **schedule**: `postNumber`, `slotTimeISO`, `dateOfPost`, `isLive`, the `due` planner (port of `scripts/due.ts` + `tests/due.test.ts`), plus quota accounting per GCP project.
- **render**: a programmatic `@remotion/bundler` + `@remotion/renderer` wrapper with the webpack aliases baked in, `--gl=swangle` auto-set for styles that declare `webgl: true`, a concurrency preset for 4-vCPU runners, and per-style render budgets.
- **voice**: `narrate.py` + VoiceProfile chain (Kokoro → Gemini → Edge), `fitScenesToVoice`, voice-timing.
- **captions**: whisperX forced-align CLI (`align.py`, CPU wheels, **pinned commercial-safe align-model map**) and Edge WordBoundary passthrough → `@remotion/captions` `Caption[]` → `loadWordCaptions()`, TikTok-style pages.
- **beats**: librosa `beats.py` → `{fps,bpm,beatFrames,onsetFrames,energy}`, plus TS helpers `nearestBeat`, `beatPulse`, `snapToBeat`. Results are cached per music track.
- **ffmpeg** (`finalize()`): mix/duck, two-pass loudnorm to −14 LUFS / −1 dBTP, concat, +faststart, thumbnail, and an ffprobe QA gate (resolution, fps, codecs, duration, blackdetect/freezedetect). Also a **parity** CLI (SSIM/PSNR per frame + metadata diff) and language-track mux (render MindNest video once, mux N narrations with `-c:v copy` when the visuals don't depend on the language).
- **publish**: YouTube scheduled upload, Meta IG/FB, Pinterest, answer comments, comment auto-reply, ledger client (same Supabase RPCs), `--dry` / `--private` modes, attribution builder (Commons/Openverse CC BY credits).
- **assets**: Commons photo fetch (`scripts/photos/commons.ts`), Openverse audio fetch (cc0/pdm/by only), Gemini image + rembg cutouts (Storybook only).
- **stats**: YouTube Data + Analytics collector (port of `scripts/publish/stats.ts`, extended per §7).
- **motion tokens**: `EASE`, `SPRING`, `msToFrames`, personality palettes (from LottieFiles motion-design-skill and motionmaxxing EASE tables, with Apache NOTICE).
- **fx**: `<Particles>` (three.quarks with a seeded-replay wrapper).
- CLI: `video-core plan | voice | render | finalize | parity | publish | stats | answers`.

**Versioning and install**
- Changesets for semver. Tag `v*` → `publish.yml` → `npm publish` to `https://npm.pkg.github.com` as `@winplaybox/video-core`. Majors are only for contract changes, minors for new modules.
- Channel repos pin an **exact** version (`"@winplaybox/video-core": "1.4.2"`) and commit `package-lock.json`. Renovate/Dependabot in each channel repo opens the bump PR. The bump only merges after the channel's `golden.yml` (workflow_dispatch) shows parity.
- Consumers' `.npmrc`: `@winplaybox:registry=https://npm.pkg.github.com` and `//npm.pkg.github.com/:_authToken=${NODE_AUTH_TOKEN}`.
- Token: preferred is the package's **"Manage Actions access"** list with each channel repo added, so the job uses `GITHUB_TOKEN` with `permissions: packages: read`. Fallback is a fine-grained read-only PAT (Packages: read only) stored as `WINPLAYBOX_PACKAGES_TOKEN`. Check that the owner type (user vs org) supports Actions access for private packages. Moving `Winplaybox` repos under an org makes both options clean.
- Style repos publish the same way (`@winplaybox/style-*`) and depend on video-core as a `peerDependency`.

### 1.2 style-<name> (private, one per visual style)
- Contents: Remotion compositions (engines moved from `engines/*`), looks, fonts (OFL only, Devanagari/Arabic/CJK included), SFX/music synth (`scripts/sound/synth*.py`), style brief (`STYLE.md` from mg-styles-15 template + rubric), golden frames, and `.claude/skills` (Remotion skills, motion-design, reanimate) pinned by `skills-lock.json`.
- CI on `pull_request` is OK here because the repos are private and hold no publish secrets. It runs typecheck, lint, jest, engine-qa (days 1, 7, 15, 30), golden-frame regression (reanimate `compare.ts` or video-core parity), and a render-time budget check on `ubuntu-latest`.
- Exports a `StylePackage` per composition and a Studio entry for preview.

### 1.3 channel-<name> (public, one per channel)
```
channel.config.ts      # slots, startDate, metadata builders, voice profile, look rotation, quiz/answer, GCP project id
content/               # episodes/puzzles/seeds (public on purpose: reviewable, forkable as content only)
.github/workflows/
  publish.yml          # schedule (cron) + workflow_dispatch → uses: winplaybox/video-actions/.github/workflows/render-publish.yml@v1
  content.yml          # schedule: Gemini writes next N episodes → opens a PR from a bot branch (same repo)
  answers.yml          # schedule: answer comments + auto-reply
  golden.yml           # workflow_dispatch only: parity render vs golden/
.npmrc, package.json (exact pins), package-lock.json
```
- Secrets live only in GitHub Secrets/Environments of that repo: `YT_CLIENT_SECRET_JSON`, `YT_TOKEN`, `META_PAGE_ID/IG_USER_ID/PAGE_TOKEN`, `PINTEREST_*`, `GEMINI_API_KEY`, `SUPABASE_URL/SERVICE_ROLE_KEY`, optional `WINPLAYBOX_PACKAGES_TOKEN`. Publish jobs use a `production` Environment restricted to `main`.

### 1.4 video-actions (public)
Reusable workflow `render-publish.yml` steps:
1. checkout
2. setup-node 20
3. `npm ci` with packages token
4. apt ffmpeg + Noto fonts
5. setup-python 3.12 + cached venvs (edge-tts, kokoro-onnx, optional whisperX/librosa)
6. `video-core plan`
7. voice
8. render
9. finalize/QA
10. publish
11. upload **only** the MP4 + manifest + metadata artifact, 7-day retention

Composite actions: `setup-video-env`, `cache-models` (HF, torch, Kokoro, playwright). This repo is public because a public repo cannot call a reusable workflow stored in a private repo. It contains no proprietary logic, which all lives in the private packages.

### 1.5 Security rules (all public channel repos, enforced by the hub's `audit.yml`)
- Triggers are only `schedule` and `workflow_dispatch` (and `repository_dispatch` from the hub's backup tick). **No `pull_request`, `pull_request_target`, `issue_comment` or `workflow_run`.** Repo setting: "Require approval for all outside collaborators" plus a disabled fork PR workflow run.
- Least privilege: top-level `permissions: {contents: read, packages: read}`. Jobs widen only what they need (`contents: write` only in content.yml for the bot branch).
- **Never upload the Remotion bundle, `node_modules` or the webpack output as an artifact or cache.** Public-repo artifacts are downloadable, and the bundle contains the private style code. Cache only model weights and the npm cache key (`~/.npm`) that holds tarballs, or skip npm caching for private packages.
- Pin third-party actions by SHA. Pin `video-actions` at `@v1` (a tag owned by us).
- Never use `set -x` around secrets. Tokens stay in `env:`, never in CLI args.
- Self-hosted runners (VPS) are never attached to public channel repos.

### 1.6 ecosystem-hub (public)
- **Registry** `registry.json`: every channel → repo, style package + version, GCP project, slots, status (`shadow|live|paused`), owner token secret name. Every style → repo and version.
- **Dashboard**: GitHub Pages (static React/Vite) reading `data/*.json`. A daily `collect.yml` (schedule) dispatches every channel's `stats` job via `repository_dispatch`, or reads a Supabase `channel_daily` table that channel repos write to. Each channel repo uploads its own analytics with its own token, so the hub never holds channel tokens.
- **Templates**: GitHub template repos `template-channel` and `template-style`, plus `new-channel.yml` / `new-style.yml` (workflow_dispatch with inputs). These create the repo from the template, fill the config, set branch protection and security settings, add the repo to the package Actions-access list, and append to the registry. They use a GitHub App or the org PAT, never anything from a channel repo.
- **Backup tick**: replaces the old Supabase pg_cron tick by firing `repository_dispatch: publish-tick` to live channel repos hourly (GitHub schedule drift is real per the old workflow comments).
- **audit.yml**: daily lint of all channel repos' workflows against §1.5 and of secret names against the registry.

## 2. The 19 tools: where each goes

| # | Tool | Verdict | Goes into | Why |
|---|---|---|---|---|
| 1 | FFmpeg | **core** | video-core `ffmpeg` (`finalize`, QA gate, parity, language mux) | Already a hard dependency (loudness.ts, queue.ts, narration). A typed wrapper replaces ad-hoc spawns. Measured 1.4 s for concat+loudnorm+mux. Install with apt at CI time; never vendor GPL binaries. |
| 2 | three.quarks | **core** | video-core `fx/<Particles>` (seeded-replay wrapper, `--gl=swangle`) | MIT. Used by 4+ styles (divine VFX, magic dust, sparks, embers). Determinism proven with identical md5 stills. Version note: proof ran on R3F 9/three 0.182, so v1 must be re-verified on fiber 8/three 0.169 or wait for the React 19 major. |
| 3 | whisperX | tooling (core-shipped CLI) | video-core `captions/align.py` | Exact script words, forced-aligned. CPU, about 1–2 min per short. **Must** override NC/unlicensed align models (fr/de/es → jonatasgrosman Apache, en/ja/ar/ko/pt/fil defaults OK). **hi and vi have no verified commercial-safe model**, so Hindi/vi use Edge WordBoundary, or Kokoro/Gemini with proportional timing, until an Apache Hindi CTC model is vetted. Separate venv. |
| 4 | librosa | tooling (core-shipped CLI) | video-core `beats` | ISC. 2.5 s per track warm. Beat maps cached per synth track. Separate venv (numpy≥2.3). |
| 5 | Remotion Agent Skills | tooling | `.claude/skills` in video-core + every style repo, lockfile-pinned | Official guidance with no runtime. **Pin to a commit matching 4.0.257** until the upgrade, otherwise agents write APIs that don't exist yet. |
| 6 | motion-design-skill (LottieFiles) | tooling | agent skill in style repos; numbers encoded once in video-core `motion tokens` | MIT, Markdown only. Durations ×1.5–3 for video beats. Ignore the hosted Creator MCP upsell. |
| 7 | reanimate | tooling | style repos (dev loop) + golden-frame/timing gate in style CI | MIT. `compare.ts` timing FAIL caught a 0.28 s error. Bun plus about 250 MB of downloads, so it stays out of daily render jobs. Motion only, never other creators' assets. |
| 8 | Manim CE | tooling | optional offline clip step in `style-kinetic-explainer` (math/logic solutions, charts) | MIT, 4.4 s per 6 s clip. Fixed Python templates fed by JSON (no LLM-written code). Devanagari only via `MarkupText` + Noto. Heavy apt deps, so this style's CI only. |
| 9 | blender-skills | tooling | `style-toon-3d` (stretch) for stills, intros, short loops only | MIT, Blender GPL output OK. About 10 s/frame on a 4-vCPU runner at 540×960, so it is not viable for full 60 s 1080×1920 videos. |
| 10 | Tweakpane | tooling | dev-only preset tuner in style repos, guarded by `getRemotionEnvironment().isStudio` | MIT and tiny, but it overlaps with the Studio zod props editor. Never mounted in renders. |
| 11 | EffectCraft | tooling (watch) | optional post-pass experiment in `style-vhs-tapes` | MIT/Apache, fast, but alpha (v0.26, Linux bugs). Pin the release. Do not put it on the daily path until it reaches 1.0. |
| 12 | Openverse | tooling | video-core `assets/fetch-audio` (offline, cached, cc0/pdm/by only, attribution auto-filled) | Licenses are unverified upstream and Content ID risk exists. Keep evidence (`foreign_landing_url`). Prefer our own synth for kids channels. |
| 13 | mg-styles-15 | **style** | `style-kinetic-explainer` (hanazi captions → Devanagari fonts, HUD, Bauhaus), `style-vhs-tapes` (synthwave/VHS), `style-neon-arcade` (pixel/synthwave); prompts + rubric as `STYLE.md` template for every style repo | MIT, deterministic `renderAt(t)` maps 1:1 to `useCurrentFrame`. Ported, not run. Avoid non-OFL CJK fonts. |
| 14 | huashu-art-motion | **style** | `style-divine-painted` (ink, Dunhuang, shadow-puppet, miniature backdrops as pre-rendered B-roll), `style-kinetic-explainer` (portrait explainer grammars: kinetic-type, Vox, finance, whiteboard) | MIT. Grammars are native 1080×1920. Art scenes are landscape and must be re-authored for 9:16. Never ship the Huashu or Clawd likenesses. Add Noto Indic fonts. |
| 15 | anidoodle | **style** | `style-storybook` (folkTaleKit, woodcutKit, sumiEKit backgrounds; vendored Remotion `FilmCanvas` adapter) | Apache-2.0. `gate.mjs --adapter remotion` passed 6/6. 60 s short in minutes. Its adapter pins remotion 4.0.522/React 19, so on 4.0.257 copy the small component instead of the package. |
| 16 | @react-three/postprocessing | **style** | `style-divine-painted`, `style-vhs-tapes`, `style-neon-arcade` (light bloom/noise/vignette only) | MIT, **2.x only** on React 18/fiber 8. Bloom+CA+Noise+Vignette costs about 0.5 s/frame at 1080×1920. DoF is banned on daily renders (about 1.1–5.4 s/frame). |
| 17 | cinetic | **style** | `style-kinetic-explainer` (type, turns, counters), `style-divine-painted` (title cards) | MIT, Remotion-native components. Music shortlist: Mixkit Content-ID behaviour unclear, so use our synth or CC0. |
| 18 | motionmaxxing | **style** (partial) | EASE functions + EASE_FRAMES into video-core motion tokens (Apache NOTICE). Kinetic rules into `style-kinetic-explainer` | Leave out the GSAP runtime. The 16:9 SaaS layouts need re-authoring. |
| 19 | brag (+ Hyperframes) | **skip** | — | Software launch-video agent workflow on a second renderer, non-deterministic, costs tokens per video. At most a one-off promo for OVD/AutoClip/Paisa-Kidhar. Its safe-zone, poster-frame and share-copy rules get copied into video-core by hand. |

## 3. Visual styles (ranked by expected viewer appeal × CI feasibility)

| Rank | Style repo | Look | Tools | Channels | Appeal | CI feasibility (4-vCPU runner) |
|---|---|---|---|---|---|---|
| 1 | `style-divine-painted` | Tanjore gold / Pichwai night / Kalighat / temple-mural cutout diorama with parallax, divine particle VFX, light bloom, painted title cards, ink/shadow-puppet B-roll | story-diorama engine, three.quarks, postprocessing 2.x (Bloom+Vignette), cinetic title cards, huashu B-roll (pre-rendered 3–10 s), whisperX/Edge captions, librosa score hits | **Kaun Hoon Main** (proven 507k views), EpicBharatSaga (+Season long), Dharm Sankat (+Weekly long) | High: mythology is the only proven winner in the portfolio | Good. 2D diorama is fast. Budget FX to ≤0.5 s/frame for 60–90 s, or limit FX to hook/reveal segments. |
| 2 | `style-storybook` | Watercolour/crayon/pastel storybook pages, Gemini-drawn consistent cast with rembg cutouts, anidoodle folk-tale backgrounds, read-along word highlight, magic dust | story-visual-v2 engine, Gemini images + rembg, anidoodle FilmCanvas, three.quarks (light), whisperX captions (commercial-safe map), FFmpeg language mux | **MindNest Tales ×11** | High global reach (kids, 11 languages). RPM limited by made-for-kids | Good. Render visuals once where they don't depend on language, then mux each language. |
| 3 | `style-neon-arcade` | Dark set with neon glow, CRT arcade, taxi-pop Mumbai, sci-fi HUD. Colour-safe looks, beat-synced countdowns, success-pop/error-shake reveals, sparks | odd-orbit, track-vehicle, code-lock, liar-lineup, puzzle-marathon engines; motion tokens (Energetic); librosa beat-sync; three.quarks sparks; mg-styles pixel/synthwave accents | Chakra Puzzle (+Marathon), Kaali Peeli Chase (+Championship), Dimaag Lock, Jasoos Bhai | Medium. Puzzles get comments and rewatches, but views so far are about 50/Short | Excellent. Deterministic SVG, 20–30 s, renders in seconds. |
| 4 | `style-kinetic-explainer` | Hanazi-style reactive Devanagari captions, Vox clipping-collage, HUD/Bauhaus infographics, split-screen wipes, counters, LaTeX/graph solution clips | breaking-desk, versus-split, ai-tool-short, unpaper-short engines; mg-styles-15 hanazi/HUD/Bauhaus ports; huashu grammars; cinetic type and turns; motionmaxxing eases; Manim (optional); whisperX/Edge word timings | Breaking Desk, Versus Split, AI Free Hindi, Unpaper | Medium-high. Fast hooks; the format is evergreen-ish for AI tools and versus | Excellent. 2D, mostly SVG/CSS. Manim adds apt deps only where it is used. |
| 5 | `style-vhs-tapes` | Found-footage "TAPE #NN", night-vision/thermal/candlelight camera modes, VHS grain, chroma shift, onset-timed scare stings | story-diorama (horror finish), FFmpeg grade filters, postprocessing Noise+CA, librosa onsets, Openverse/CC0 ambience, EffectCraft (experimental) | Indian Horror Tapes | Medium-high. Horror retention is strong in Hindi | Good. Prefer FFmpeg grade over WebGL. |
| 6 | `style-stickman-survival` | Bold stick-figure riddles, "would you survive?" choices, squash/stretch, next-video answer | stickman riddle content (`content/stickman`), motion tokens (Playful), mg-styles flat-vector/line-boil port, anidoodle line kit | Bachke Dikhao | Medium | Excellent. |
| 7 | `style-rail-doc` | Golden-hour rail documentary, blueprint stat bars, Commons photos with credits | story-diorama `rail` finish, Commons photos, huashu finance/stat grammar | AllTrainReels | Low-medium (niche) | Excellent. |
| 8 (stretch) | `style-toon-3d` | CPU toon-shaded 3D intros, stills and turntables | blender-skills (Workbench/EEVEE, low spp), Remotion composite | Thumbnails/intros for MindNest, EBS | Unknown | Poor for full videos. Stills and ≤5 s loops only. |

Rule: the first release of each style repo is a **pure port** of today's engine and looks, so parity is measurable. Visual upgrades (FX, captions, beats) come as later minors behind a per-channel `styleVersion` flag and go through the performance A/B in §4.1 step 5.

## 4. Channel → repo, style, migration wave

| Wave | Channel repo | Style | Old config ids moved together | Why this order |
|---|---|---|---|---|
| 0 (pilot) | `channel-chakra-puzzle` | neon-arcade | chakra-puzzle, chakra-marathon | Deterministic seeds give exact frame parity. 1 sub, so low audience risk. Main GCP project. |
| 1 | `channel-kaali-peeli-chase` | neon-arcade | kaali-peeli-chase, kpc-championship | Same engine family. Proves the long-form + teaser path. |
| 1 | `channel-dimaag-lock` | neon-arcade | dimaag-lock | English, own GCP project, Analytics already working. |
| 1 | `channel-jasoos-bhai` | neon-arcade | liar-lineup | Same pattern, own token. |
| 2 | `channel-epicbharatsaga` | divine-painted | epicbharatsaga, ebs-season-long | First narrated channel. Proves the voice + captions path. |
| 2 | `channel-dharm-sankat` | divine-painted | dharm-sankat, dharm-sankat-long | Shares the EBS token and social account. Either one repo with two config entries, or a separate repo sharing the secret. Default: **separate repo**, both on the EBS GCP project quota. |
| 3 | `channel-kaun-hoon-main` | divine-painted | kaun-hoon-main | Biggest audience. Migrate only after EBS parity has held 14 days. |
| 3 | `channel-indian-horror-tapes` | vhs-tapes | indian-horror-tapes | Not live in the old repo (autoPublish false), so lower risk. |
| 3 | `channel-alltrainreels` | rail-doc | alltrainreels | Same. |
| 4 | `channel-mindnest-tales` | storybook | mindnest-hi … mindnest-vi (11) | **One public repo with an 11-language matrix**, sharing content/cast and one episode-generation job. Per-language secrets `YT_TOKEN_MINDNEST_<LANG>`. Launch hi first, then es/ar/de/ja/ko/fil/vi, then en/pt/fr, which are currently disabled. |
| 5 | `channel-unpaper` | kinetic-explainer | unpaper-short (+ unpaper-engage) | Most complex daily pipeline (Supabase index, caches, engage job). |
| 5 | `channel-breaking-desk`, `channel-versus-split`, `channel-ai-free-hindi`, `channel-bachke-dikhao` | kinetic-explainer / stickman-survival | as named | Never launched (startDate 2099-01-01), so they **launch directly** in the new ecosystem. Gate: QA plus a 7-day private-upload review, no old-vs-new parity. |

### 4.1 Per-channel migration procedure and parity check
1. **Port**: the style repo ships the engine unchanged and the channel repo ships `channel.config.ts` copied from `channels/channels.ts`. A unit test asserts that `postNumber`/`slotTimeISO`/`meta(n)` equal the old repo's values for n = 1..60. The old repo is installed as a git dev dependency in a hub-side comparison job, so the old repo itself is never edited.
2. **Golden parity** (`golden.yml`, workflow_dispatch): for 5 post numbers (the next 3 plus 2 past ones), render old (checkout of `Winplaybox/Remotion@<sha>`, `post.ts --dry` then render) and new.
   - Pass rules:
     - ffprobe contract is identical.
     - Duration is within ±1 frame.
     - Per-frame SSIM ≥ 0.98 and no frame below 0.95. Puzzle channels must also have an identical answer (`answer(n)` equal).
     - Loudness is −14 ±1 LUFS.
     - Title, description, tags, caption, madeForKids and answer JSON are byte-equal (attribution lines may be appended).
   - Narrated channels: audio is compared by duration and loudness only, because TTS is not byte-deterministic.
3. **Shadow week** (7 days): the new repo runs on its real schedule in `PUBLISH_MODE=dry`. It renders, runs QA, and writes a manifest and metadata artifact, but does not upload. The hub compares each shadow post to what the old repo published for the same (date, slot): post number, metadata, duration, QA pass. **Pass: 100% of slots matched, 0 QA failures, every render inside the time budget (p95 < 50% of job timeout).**
4. **Cutover without touching the old repo**: switch the new repo to `PUBLISH_MODE=live` with `leadMinutes: 150`. It plans slots 120–180 min ahead (the old `due.ts` window is 30–90 min), uploads the scheduled video first and writes `DONE` to the **shared Supabase ledger**. The old `post.ts` reads the ledger before uploading (`post.ts:148-158`), sees `DONE` and skips that slot.
   - Verify this skip path on day 1 against a slot. If the old path doesn't skip in some edge case (manual `--n` runs, ledger outage), fall back to the variable switch: set `LIVE_<ID>=false` for autoPublish:false channels. For autoPublish:true channels, `AUTO_PUBLISH=false` is global, so use it only after every channel has migrated.
   - Repo variables are settings, not code, so the old repo's code and history stay untouched.
5. **Post-switch performance parity** (14 days): compare against the channel's prior 14-day median for views/Short, engagedViews ratio, average view %, and subs per 1k views.
   - Roll back by setting `PUBLISH_MODE=dry`; the old pipeline resumes immediately, because the ledger no longer holds new `DONE` rows ahead of it.
   - A style **upgrade** (not the port) is kept only if it is ≥ the old median on average view % and views/Short with no drop >10% on any of them.
6. **Retire**: after 30 stable days the old channel entry is left as is (untouched). The hub registry marks it `migrated`. Once every channel is migrated, set `AUTO_PUBLISH=false` and archive the old repo, but only when the owner explicitly says so.

## 5. Milestones and monetization (per channel)

YPP facts to plan against (verify current terms in YouTube Help before relying on them):
- **Full YPP (ad revenue share)**: 1,000 subs plus either 4,000 public watch hours in 12 months or 10M public Shorts views in 90 days.
- **Expanded / fan-funding tier** (available in India): 500 subs, 3 public uploads in 90 days, plus 3,000 watch hours/12 months or 3M Shorts views/90 days. Unlocks memberships, Super Thanks and Shopping, not ad share.
- `docs/CHANNELS.md` claims the Shorts bar rises to 20M for new applicants from 1 Feb 2027. **This is not verified.** Treat it as a risk that makes the long-form watch-hours path more important.
- Views and watch hours count per channel only. Made-for-kids videos get no personalized ads, no comments and no notifications, so RPM is lower and the subscriber funnel is weaker.

RPM ranges below are **planning estimates, not measured data**; replace them with dashboard numbers once monetized. Shorts RPM: India/Hindi about $0.01–0.05, global English/EU/JP about $0.03–0.10. Long-form RPM: Hindi about $0.3–1.0, English about $1–4, German/Japanese about $2–5, made-for-kids about 30–50% lower.

| Channel | Now | 30 days after cutover | 90 days | 180 days | Main monetization path |
|---|---|---|---|---|---|
| Kaun Hoon Main | 2,170 subs, 507k lifetime | 3k subs, median Short ≥5k views | 5k subs, ≥3M Shorts views/90d (expanded tier), weekly long compilation started | Full YPP via 4k watch hours from long "Kaun Hoon Main – 20 characters" compilations, or 10M/90d | Long compilations + Shorts |
| EpicBharatSaga (+Season long, Dharm Sankat) | 21 subs, 15.7k | 200 subs, median Short ≥1k | 1k subs; Season long videos ≥ 500 watch-h/month | 4k watch hours/12 mo, full YPP | Long-form seasons (Hindi RPM) |
| Chakra Puzzle (+Marathon) | 1 sub, 2.9k | median ≥500 views/Short, 50 subs | 1k subs only if a format breaks out (>100k Short); otherwise change format | Marathon long-form: 4k watch hours | Marathon long-form |
| Kaali Peeli Chase (+Championship) | 2 subs, 2.7k | as Chakra | as Chakra | as Chakra | Championship long-form |
| Dimaag Lock (EN) | 2 subs, 46% avg viewed | 100 subs, avg viewed ≥60% | 1k subs, 1M Shorts views/90d | YPP via 10M/90d or long "50 locks" marathons | Global EN Shorts RPM + long |
| Jasoos Bhai | 2 subs, 37% avg viewed | avg viewed ≥50% (hook fix), 100 subs | 500 subs | 1k subs, long "case files" episodes | Long-form |
| MindNest ×11 | not live (hi live via V2 only for authored fables) | 7 languages live daily, 30 episodes banked | Each language ≥200 subs; best 2 languages ≥1k | Top languages (es, hi, de/ja) reach 4k watch hours via 10–20 min story compilations | Long compilations (made-for-kids RPM), not Shorts |
| Indian Horror Tapes | not live | daily, median ≥2k views | 1k subs | 4k watch hours via 10–15 min "Tape anthology" long videos | Long-form (horror retention) |
| AllTrainReels, Unpaper, Breaking Desk, Versus Split, AI Free Hindi, Bachke Dikhao | not live | launch, 30 posts, find one format with ≥60% avg viewed | 500 subs on the best two; pause the bottom two | 1k subs on the best two | Decide at 90 days |

Portfolio rule: at day 90 every channel is ranked by views/Short and subs/1k views. The bottom third gets a format change (not more volume). The top two get more slots and a second GCP project for quota.

### 5.1 Content strategy (encoded as video-core rules + per-channel config)
- **Hook (0–2 s)**:
  - The question or stake is on screen from frame 1, spoken within 0.5 s, and never opens on a logo or title card.
  - Each channel has a hook template library with variants (A/B by post parity) driven by the dashboard.
  - Puzzles: "Sirf 1% dhundh paate hain" style challenge plus an immediate visual.
  - Story: start in the middle of the conflict.
  - KHM: the first clue in the first second.
- **Retention**:
  - A pattern interrupt every 2–3 s (camera move, cut, caption pop, SFX on beats via librosa).
  - Captions on every narrated video, kept in the safe zone (y 250–1536, right 140 px clear).
  - Puzzles 15–30 s, stories 45–75 s.
  - Loop endings: the last frame leads into the first.
  - Answer in the next video or comments (`answerInNextFrom`, AskOutro) to get the rewatch.
- **Cadence**:
  - Keep existing slot counts (puzzles 3/day, narrative 1/day, explainers 2/day) and do not raise them until median views improve.
  - Quota cap is 6 uploads/day per GCP project.
  - Every long-form channel posts weekly on the same weekday.
- **Series**: numbered seasons (EBS Vishnu → Shiv → Ganesh → Devi → Hanuman), "Tape #NN", "Case #NN", "Level NN", and MindNest "Bachchon ki Kahani #NN". Each series gets its own playlist, created by the publish module.
- **Localisation**:
  - MindNest uses native scripts, per-language voices (Kokoro where available, else Gemini/Edge), per-language hashtags (already in `LANGS`), and local evening slots (already staggered).
  - Hindi channels use Hinglish titles and Devanagari on-screen text.
  - YouTube multi-language title/description `localizations` are set for the hi/en pair on puzzle channels.
- **Thumbnails/titles**:
  - Shorts: pick the frame with video-core `poster` (highest-contrast frame after the hook) and set it as the thumbnail where the API allows (long-form only). Shorts covers stay as the hook frame, so the hook frame must read as a thumbnail.
  - Titles: ≤60 characters, curiosity + number + emoji, keyword first. Templates per channel, A/B rotated.
  - Long-form: a 1280×720 still composition per series with face/character + 3–4 words.
- **Shorts → long funnel**:
  - Every Short gets a "related video" link to the current long compilation, set via Studio until an API exists. The publish module adds the long video to the description and pins the comment text.
  - Weekly long compilations are made from the week's Shorts (Marathon, Championship, Season long, Weekly long already exist in the old registry; add KHM, MindNest, IHT).
  - IG/FB teasers point to YouTube (already in the old repo).

## 6. Dashboard: daily metrics (YouTube Analytics API v2 + Data API v3)
Prerequisite: enable **YouTube Analytics API** in GCP project 11450711882 and every `_CLIENT` project, and add the `yt-analytics.readonly` scope (plus `yt-analytics-monetary.readonly` once in YPP) to tokens.

| Group | Metrics / dimensions (`reports.query`) | Used for |
|---|---|---|
| Reach | `views`, `engagedViews`, by `creatorContentType` (SHORTS / VIDEO_ON_DEMAND / LIVE_STREAM), by `video` | Views/Short median, YPP Shorts counter (rolling 90d public Shorts views) |
| Retention | `averageViewDuration`, `averageViewPercentage`, `estimatedMinutesWatched`; `audienceWatchRatio` + `relativeRetentionPerformance` by `elapsedVideoTimeRatio` per video | Hook quality (retention at 3 s / 10%), YPP watch-hours counter (rolling 365d, long-form only) |
| Swipe proxy | `engagedViews / views` | "Viewed vs swiped away" exists only in Studio, not the API, so this ratio is the daily proxy. Spot-check in Studio weekly. |
| Growth | `subscribersGained`, `subscribersLost`, subs per 1k views, by `video` | Which videos convert |
| Engagement | `likes`, `comments`, `shares`, comments/1k views | Puzzle answer CTA health |
| Discovery | `trafficSourceType` (SHORTS, YT_SEARCH, RELATED_VIDEO, SUBSCRIBER, PLAYLIST, EXT_URL), `insightTrafficSourceDetail` for top sources | Funnel: do Shorts drive long-form? |
| Audience | `country`, `deviceType`, `subscribedStatus` (and `ageGroup`/`gender` for non-kids channels) | Slot timing, localisation |
| CTR (long-form) | `videoThumbnailImpressions`, `videoThumbnailImpressionsClickRate` | Thumbnail/title A/B |
| Money (after YPP) | `estimatedRevenue`, `estimatedAdRevenue`, `playbackBasedCpm`, `cpm`, `monetizedPlaybacks`; RPM = revenue / views ×1000 | Real RPM per channel/format |
| Attribution | Every video joined to manifest fields: style, styleVersion, hook variant, title template, slot, language, duration | Format decisions, style A/B |
| Pipeline health (from ledger + Actions API) | posts due vs DONE vs META_FAILED, render minutes p50/p95, QA failures, quota used per GCP project, token expiry, cron drift | Alerts (Telegram bot already exists) |

Data flow: each channel repo's `stats` job (schedule, daily 07:47 IST like today) writes `channel_daily` / `video_daily` rows to Supabase. `ecosystem-hub/collect.yml` builds `data/*.json` and Pages redeploys. Revenue rows go to the private data repo or stay only in Supabase.

## 7. Risks
- **Remotion license**: free only for individuals or companies of ≤3 people. A larger company needs a Company License, which covers all repos.
- **Public channel repos** expose content and config. The style code must never leak through artifacts or caches (§1.5).
- **Determinism**: GPU-less runners need `--gl=swangle` for WebGL. Budget per-style seconds/frame.
- **Quota**: about 6 uploads/day/GCP project. With MindNest at 11/day that needs ≥2 projects.
- **Hindi/vi caption alignment** has no commercial-safe whisperX model yet.
- **Made-for-kids** limits the MindNest funnel.
- **Audio rights**: Content ID risk on CC music. Prefer our synth beds.
- **Token sprawl**: about 25 YouTube tokens. The hub audits names and expiry, never values.


## 8. First build steps (ordered; each one PR-sized)
Everything below is future work. Nothing here was created during planning.

0. **Ops prerequisite (owner, not a PR)**: enable the YouTube Analytics API in GCP project 11450711882 and every `_CLIENT` project. Re-run the old `channel-stats` workflow by hand to confirm the 28-day numbers appear. Decide whether to move the repos under a GitHub org (§1.1 token note).
1. **ecosystem-hub: bootstrap.** Add `docs/PLAN.md` (this document). Add the `registry.json` schema, with all current channels imported read-only from `channels/channels.ts` at a pinned SHA. Add `audit.yml` to lint workflow triggers and permissions against §1.5.
2. **video-actions: reusable `render-publish.yml` + `setup-video-env`**: ffmpeg, Noto fonts, Python venvs, model cache. **Dry mode only.** No secrets are referenced yet beyond `packages: read`.
3. **video-core: scaffold.** Port `packages/{core,motion,camera,audio,visuals,scene-runtime}` unchanged under subpath exports. Build with tsup and version with changesets. `publish.yml` publishes v0.1.0 to GitHub Packages. CI runs typecheck, lint and jest.
4. **ecosystem-hub: `template-channel` install proof.** An empty public repo installs `@winplaybox/video-core` with `GITHUB_TOKEN` (packages: read), or with the `WINPLAYBOX_PACKAGES_TOKEN` fallback. A test asserts that no bundle or `node_modules` appears in artifacts or caches.
5. **video-core: contracts + schedule.** Add the zod `ChannelConfig`/`StylePackage`, `postNumber`, `slotTimeISO` and the `due` planner with `leadMinutes`. Port `tests/due.test.ts`.
6. **video-core: render + ffmpeg.** Add the bundler/renderer wrapper (aliases, `--gl=swangle` for WebGL styles), `finalize()` (loudnorm −14 LUFS, faststart), the ffprobe QA gate (contract, blackdetect/freezedetect) and the `parity` CLI (SSIM/PSNR + metadata diff).
7. **video-core: voice + publish.** Port `narrate.py` with the VoiceProfile chain, YouTube/Meta/Pinterest upload, answer comments and the Supabase ledger client using the same RPCs. Add `--dry` and `--private` modes.
8. **style-neon-arcade v0.1**: a pure port of `odd-orbit`, `puzzle-marathon` and the Chakra looks. Include golden frames for days 1, 7, 15, 30 and engine-qa in CI.
9. **channel-chakra-puzzle**: `channel.config.ts` + content. A unit parity test checks `postNumber`/`slotTimeISO`/`meta(n)` against the old repo for n = 1..60. Add `golden.yml` (workflow_dispatch). `publish.yml` runs on `schedule` + `workflow_dispatch` in `PUBLISH_MODE=dry`.
10. **ecosystem-hub: parity job.** Render old (`Winplaybox/Remotion@<sha>`) against new for 5 post numbers. Build the shadow-week report that compares each dry post with the old repo's published post for the same (date, slot).
11. **Chakra Puzzle cutover**: set `PUBLISH_MODE=live` with `leadMinutes: 150`, only after a 7-day shadow pass. On day 1, verify that the old repo skips the ledger-`DONE` slot. Roll back with `PUBLISH_MODE=dry`.
12. **video-core stats + hub dashboard v1.** Each channel repo runs a daily stats job that writes `channel_daily`/`video_daily` to Supabase. The hub's `collect.yml` builds `data/*.json`, and a Pages dashboard shows the §6 metrics plus YPP counters.
13. **Wave 1 ports.** `style-neon-arcade` adds `track-vehicle`, `code-lock` and `liar-lineup`. Add the `channel-kaali-peeli-chase` (+Championship), `channel-dimaag-lock` and `channel-jasoos-bhai` repos, each through steps 9–11.
14. **video-core captions, beats, fx.** Add the whisperX align CLI with a commercial-safe model map (Edge WordBoundary for hi/vi), librosa `beats`, and `<Particles>` (three.quarks re-verified on fiber 8 / three 0.169 with swangle).
15. **style-divine-painted v0.1 + `channel-epicbharatsaga`** (+Season long): port `story-diorama` and its looks, then run the wave-2 parity and cutover. Follow with Dharm Sankat, and Kaun Hoon Main after 14 stable EBS days.
