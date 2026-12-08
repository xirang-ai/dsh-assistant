# dsh-assistant

The housekeeper plugin for DeepSeek Harness. The home screen is a full-bleed waveform; the settings
screen is where you manage voices, persona, and permissions, and where the plugin surfaces the
runtime facts you usually have to guess — whether it is loaded, where its data lives, and whether
the database it opened was written by a newer build.

> This release connects Cosy Voice and voice conversation: two mutually exclusive chains (Aliyun
> Bailian through a Python SDK bridge, private deployment through built-in `fetch` / `WebSocket`),
> three status lights, a persona list, and the space-to-start voice session (greeting → continuous
> capture → transcribe after 3 s of silence → persona LLM → synthesize and play → close after 15 s idle).
> Permissions now offers three tiers (Assistant / Butler / Custom) and nine capability groups; a tier
> change applies to the next turn, which is when tool calls are allowed or refused. Refused calls are
> listed under Recent blocks.

## Highlights

- **Startup self-check.** Every start reconciles two independent ledgers: the schema version
  (`user_version`) and the plugin version (`assistant_meta`). A database newer than the plugin is
  reported and made read-only — never downgraded.
- **Data stays in its own home.** Everything lives under `$DSH_HOME/xirang-ai/dsh-assistant`;
  the plugin never writes into your workspace or the Host's session store.
- **Bilingual UI.** One dictionary pair, following the Host language or pinned by configuration.
- **Observable by construction.** Every row under Cosy Voice is a fact computed at startup.
- **Two exclusive chains.** Aliyun needs Python plus `dashscope` (the Host spawns the interpreter and
  talks JSON over stdin/stdout); private deployment uses Node's built-in `fetch` / `WebSocket`. The
  plugin never installs CosyVoice or model weights and never manages a service process.
- **Hand off, don't take over.** The plugin only writes a prompt and hands it to a standard-mode
  Agent: no chat panel of its own, no model calls.

## Requirements

| Item | Requirement |
| --- | --- |
| Node.js | `>= 24.9.0` |
| DeepSeek Harness | `>= 0.2.2-rc.5 < 0.3.0` |
| pnpm (development only) | `12.x` |

## Install

```bash
dsh plugin add @xirang-ai/dsh-assistant
dsh web
```

An **Assistant** entry appears in the sidebar. The first open is the waveform home; Cosy Voice in
settings reports a freshly created database.

## Quick start

1. Open **Assistant** in the sidebar; the home screen is a waveform with a microphone level ring during a session, moving with playback.
2. The menu at the bottom left lists personas: whichever one is selected answers, with the voice
   and model bound to it. The choice is remembered for the next visit.
3. Press Space (or the button at the bottom) to start a session: the persona's greeting plays while
   the microphone opens. After you stop speaking, 3 seconds of silence triggers transcription and
   the reply is spoken; after playback the session waits 15 seconds for more speech.
4. Space does nothing while a session is active. To end it, press **End conversation**, or say an
   explicit closing phrase such as “没事了，结束吧”.
4. Under **Cosy Voice → Runtime status**, check that:
   - **Plugin version** matches what you installed;
   - **Startup result** is *Created* once, then *Already up to date*;
   - **Schema version** reads like `v1 (opened at v1)`; the value in parentheses is what the
     database held before this start;
   - **Writes allowed** turns to *No* only when the database was written by a newer build.
5. Press **Refresh** to read it again — that goes through the Remote channel, not local state.

## Home and settings

The home screen keeps three things: the three status lights at the top left (hover only reports
*service: connected / unavailable*), the persona menu at the bottom left (the chat-history button
beside it opens the current session's transcript), and the **Start / End conversation** button at the bottom. The waveform is drawn with Canvas 2D and takes all of its colors from Host
tokens, so both the light and dark themes hold. The shape is tall in the middle and tapers to the
ends, with sharp corners. It only follows audio that is actually playing: pass an `AnalyserNode`
to `attachWaveAnalyser()` when playback starts, and `null` when it pauses or ends. With no analyser
attached the screen is a still center line — no autonomous motion, and the waveform stays still
while the session is only listening. *Reduce motion* throttles the refresh rate but keeps the audio
feedback.

The microphone is requested when the first session starts and then reused; the stream is released
about two minutes after the session ends, so the next start does not reopen the device. Capture uses
an AudioWorklet (falling back to ScriptProcessor) to read 20 ms PCM frames directly, with about
500 ms of pre-roll, so the first syllable is not clipped. During playback, 300 ms of continuous
speech interrupts TTS immediately; a 250 ms echo guard follows the start of playback. The transcript
lives in memory only and is cleared when the session ends.

Settings has four sections in the left rail, with the active one on the right:

- **Cosy Voice** — how the two chains connect, plus live probe results; the Aliyun form only asks
  for the ASR model, workspace, and API key;
- **Voices** — browse, audition, clone, and delete voices; the “show built-in voices” switch is
  remembered;
- **Persona** — create, edit, and delete personas with a name, self-reference, avatar, voice, LLM
  provider and model, role, personality, capabilities, speaking style, and greeting;
- **Permissions** — three tiers (Assistant / Butler / Custom), nine capability groups, a write scope,
  and a recent-blocks list; an assistant turn runs on the host agent loop, and tool calls are evaluated
  against the snapshot taken at the start of that turn.

On a narrow panel the rail turns into horizontal tabs above the content.

### Cosy Voice runtime fields

| Field | Meaning |
| --- | --- |
| Plugin version | `package.json` version of this bundle, read by the Host at runtime |
| Recorded version | Value currently in `assistant_meta.plugin_version`; right after the first start it equals the plugin version |
| Version reconciliation | Recorded on first start / No change / Upgrades applied / Database is newer |
| Schema version | `PRAGMA user_version`, with the pre-start value in parentheses |
| Startup result | Created / Already up to date / Schema upgraded / Rebuilt after a foreign schema / Database is newer than this build |
| Writes allowed | `No` when the schema is newer than this build |
| Language | The configured `defaultLocale`, or *Follows the Host* |
| Data directory | Absolute path to the metadata directory |

## Model tools

No tool is registered yet. Where they go and how they must look is in `AGENTS.md` R17
(`defineTool`, parameter and output schemas, truncation and paging); the tool name prefix is
`assistant_`.

## Data and files

```
$DSH_HOME/xirang-ai/dsh-assistant/
├── assistant.sqlite
├── assistant.sqlite-wal
├── assistant.sqlite-shm
└── voices/                 reference audio for local voices (WAV only)
```

- `assistant.sqlite` holds `assistant_meta` (key / value / updated_at: version reconciliation, the
  saved Cosy Voice draft, and local display names for cloned voices), `assistant_cosyvoice_status`
  (one row per service: provider, target,
  verdict, candidates, last check time) and `assistant_voices` (local voice metadata, service
  binding, audio measurements and checksum).
- `PRAGMA user_version` is the schema version, currently `3`; older databases gain the new tables on
  start instead of being rebuilt.
- Reference audio is written only to `voices/`, never to a user workspace; deleting a voice removes
  its file, and a missing file is flagged in the list.
- A database newer than the plugin is never downgraded: writes are disabled and the panel explains
  why; upgrading the plugin re-enables them.
- If the file holds a **foreign schema** (tables that are not this plugin's), the old file is
  renamed to `assistant.sqlite.bak-<ISO>` and kept, then a new database is created.
- Backing up means copying this directory.

## Configuration

| Key | Default | Meaning |
| --- | --- | --- |
| `dataDir` | `''` | Data directory; empty means `$DSH_HOME/xirang-ai/dsh-assistant`. `~` is expanded |
| `defaultLocale` | `''` | Panel language (`zh` / `en`); empty follows the Host |
| `toolTimeoutMs` | `120000` | Upper bound for one tool call, in milliseconds |
| `provider` | `aliyun` | The two exclusive chains: `aliyun` (Bailian, Beijing nodes only) or `private` |
| `probeTimeoutMs` | `8000` | Per-target probe budget in milliseconds, interpreter start included (`2000`–`30000`) |
| `voices.maxAudioBytes` | `10485760` | Maximum size of one reference audio file in bytes (10 MiB) |
| `voices.maxTotalAudioBytes` | `209715200` | Maximum total size of the local voice audio directory in bytes (200 MiB) |
| `voices.maxTextChars` | `500` | Maximum characters for one audition text (`50`–`5000`) |
| `session.endpointSilenceMs` | `3000` | Silence that ends one utterance in milliseconds (`500`–`10000`) |
| `session.idleTimeoutMs` | `15000` | Idle time before the session closes in milliseconds (`3000`–`120000`) |
| `session.bargeInSpeechMs` | `300` | Speech needed to interrupt playback in milliseconds (`100`–`2000`) |
| `session.bargeInGuardMs` | `250` | Echo guard right after playback starts in milliseconds (`0`–`2000`) |
| `session.maxUtteranceMs` | `180000` | Hard cap for one continuous utterance in milliseconds (`10000`–`180000`); the clip is cut and sent |
| `aliyun.baseUrl` | `''` | Gateway host; empty means the Beijing default. Affects HTTP only, never WebSocket |
| `aliyun.workspaceId` | `''` | Bailian workspace id; empty means the default workspace |
| `aliyun.apiKey` | `''` | The API key in **plain text**; stored in the local metadata database, masked in the UI, never written to logs or prompts |
| `aliyun.ttsModel` | `''` | Synthesis model, e.g. `cosyvoice-v2` |
| `aliyun.asrModel` | `''` | Recognition model, e.g. `paraformer-realtime-v2` |
| `aliyun.voice` | `''` | Voice id (cloned or system) |
| `aliyun.pythonPath` | `''` | Explicit interpreter; empty tries `DSH_ASSISTANT_PYTHON`, then `python3`, then `python` |
| `private.cosyVoice.address` | `''` | Hostname or IP of the private CosyVoice |
| `private.cosyVoice.port` | `50000` | Private CosyVoice port |
| `private.asr.address` | `''` | Hostname or IP of the private FunASR |
| `private.asr.port` | `50000` | Private FunASR port (FunASR usually listens on `10095`; the plugin will not change it for you) |
| `private.asr.protocol` | `http` | `http` reads `/openapi.json`; `ws` only proves a WebSocket is listening |
| `private.voice` | `''` | Voice for the private deployment; empty leaves it to the Agent |

Override the bundle default in your profile:

```yaml
- id: assistant
  config:
    dataDir: '/absolute/path'
    provider: aliyun
    aliyun:
      apiKey: sk-xxxxxxxxxxxxxxxx
      ttsModel: cosyvoice-v2
      asrModel: paraformer-realtime-v2
      voice: longxiaochun
```

Saving in the settings pane writes these fields into `assistant_meta` (overriding the defaults
above); it never touches the Host's `cordis.yml`, and the key value itself is never written to disk
either way.

## Development

```bash
pnpm install
pnpm run verify     # typecheck → lint → build → test
```

Run it inside a local Host (profile state lands in `.devhome/`, which is git-ignored):

```bash
export DSH_HOME=$PWD/.devhome
dsh --profile dev --from-default-profile web --dump-config > /dev/null
dsh plugin --profile dev add .
dsh --profile dev --port 3091 --no-open
```

After editing code, run `pnpm run build` and **restart** that process — a page reload alone does
not pick up a new bundle. The full rule set is in `AGENTS.md`; the release checklist is in
`RELEASE.md`.

## Known limits

- Runtime facts are read-only; personas and the current choice live in the local database, but chat history is not persisted.
- The first start seeds three example personas (Xia / Lan / Zhou). Delete or rewrite them freely.
- Transcription and synthesis need a local Python with dashscope (Aliyun) or a working local server; a persona without a usable voice only gets text replies.
- "Read-only" is not isolation: the Assistant tier simply leaves out write and command tools; reading
  files and sessions has no hard boundary.
- Permissions govern only the assistant's own conversation; ordinary chats, subagents, and other
  plugins are unaffected.
- Web only; `dsh.client.platform` is fixed to `web`.
- Schema and plugin versions only move forward by design; there is no downgrade path.
- When the database is newer than the build nothing is written, so the recorded version stays
  at its old value.

## License

MIT
