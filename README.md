# Browser Agent

A BYOK Chrome extension that acts on the web like a user — with any connectable LLM provider, permissions you control, and optional remote MCP tools.

**[Download the latest release](https://github.com/dhruvbhavsar0612/browser-agent/releases/latest)** · License: [MIT](LICENSE)

## Install (downloadable build)

1. Open the latest [GitHub Release](https://github.com/dhruvbhavsar0612/browser-agent/releases/latest)
2. Download **`browser-agent-extension-*.zip`**
3. Unzip it
4. Chrome → `chrome://extensions` → enable **Developer mode** → **Load unpacked** → select the unzipped folder
5. Open the side panel and click the gear to open **Settings** in a new tab. Connect a provider under **Providers**, enable a model under **Models**, then return to **Chat**.

API keys and OAuth tokens stay in an encrypted local vault. Nothing in the zip contains secrets.

## What’s new in v0.6.0

- **Redesigned side panel and Settings.** Settings now has dedicated pages for providers, models, permissions, MCP connectors, context, and backups.
- **Optional split agent runtime.** Enable it under **Settings → General → Orchestration & model roles**. The frontline agent handles the conversation, the orchestrator delegates read-only research, and one acting agent at a time can make browser changes within the configured permissions. You can configure models separately for those roles.

See the [release notes](https://github.com/dhruvbhavsar0612/browser-agent/releases/tag/v0.6.0) for details and [all releases](https://github.com/dhruvbhavsar0612/browser-agent/releases) for earlier versions.

## Capabilities

| Capability | Status |
|------------|--------|
| Dedicated Settings tab with separate pages for providers, models, and permissions | ✅ |
| BYOK providers + encrypted vault | ✅ |
| OAuth Connect (ChatGPT / Claude) | ✅ |
| Gemini (Google AI Studio) + OpenRouter + OpenAI-compatible | ✅ |
| Enable models per provider + thinking effort | ✅ |
| Streaming chat + session history + light/dark | ✅ |
| Chat modes: **Ask** (read-only) and **Act** (browser interaction) | ✅ |
| Optional orchestration with read-only research and role-specific models | ✅ |
| Browser read tools (tab listing, accessibility tree, text search, screenshot) | ✅ |
| Browser act tools (click / type / scroll / hover / select) | ✅ |
| Visual indicator / tab groups / clipboard-safe paste | ✅ |
| Permission ask UI (Once / Always / Reject) | ✅ |
| **Act** can prompt before actions or run automatically, subject to site rules | ✅ |
| Site rules + sensitive path defaults | ✅ |
| Doom-loop pause + continue/stop | ✅ |
| Session compaction | ✅ |
| Remote MCP (presets + manual + Official Registry) | ✅ |
| Local chat transcript export and restore | ✅ |
| Keyboard shortcuts / threat-model onboarding | ⏳ Planned |

## Quick start (from source)

```bash
pnpm install
pnpm --filter @browser-agent/extension build
# Load packages/extension/dist in chrome://extensions (Developer mode)
```

Pack a release zip locally:

```bash
pnpm --filter @browser-agent/extension build
pnpm pack:extension
# → release/browser-agent-extension-<version>.zip
```

See [DEVELOPMENT.md](DEVELOPMENT.md) for details.

### Try it

1. Open any page (e.g. `https://example.com`)
2. In the side panel, select **Ask** to inspect the page without changing it.
3. Ask *“What’s on this page?”* or *“List my tabs.”* The chat can use tools such as `page_read`, `tabs_list`, and `page_grep`.
4. Switch to **Act** when you want the agent to navigate or interact with a page. Your permissions still apply.

OpenAI-compatible endpoints (e.g. OpenCode Zen) work: set **Base URL** + key in Settings; models load from `{baseURL}/models`.

## What’s in the box

### Providers
- Anthropic, OpenAI, Google AI Studio, OpenRouter, OpenAI-compatible
- Encrypted local vault for API keys and OAuth tokens
- ChatGPT / Claude Connect (OAuth) from Settings
- [models.dev](https://models.dev) catalog + remote `/models` for compatible endpoints
- Per-model enable + reasoning effort (`none` / `low` / `medium` / `high`) where supported

### Agent runtime
- Multi-step drain loop (`streamText` + tools + step limit)
- **Ask** uses the read-only `browse` agent; **Act** uses the `act` agent and follows the configured action policy.
- The optional split runtime uses an action lease to limit browser changes to one acting agent at a time.
- Ordered stream segments: text, reasoning, tool-call, tool-result
- Session compaction when context grows large

### Browser tools

| Tool | Purpose |
|------|---------|
| `tabs_list` / `tabs_focus` / `tabs_open` / `tabs_close` | Tab management |
| `page_read` | Accessibility tree with `ref_N` ids |
| `page_grep` | Search page text / labels |
| `navigate` | Go to a URL in **Act**; unavailable in **Ask** |
| `page_screenshot` | Viewport capture (CDP, with `captureVisibleTab` fallback) |
| `click` / `type` / `scroll` / `hover` / `select` | Act tools (permission-gated) |

### MCP
- Remote HTTP/SSE only (no stdio in the extension)
- Curated presets (Context7, GitHub, Linear, Notion, Sentry, …) + manual add
- Official Registry search
- Secrets in local encrypted vault — see [remote-mcp.md](docs/remote-mcp.md)

## CI & releases

| Workflow | Trigger | What it does |
|----------|---------|----------------|
| **CI** | PR + push to `main` | `typecheck` → `test` → `build` → upload extension zip artifact |
| **Release** | Push tag `v*` / semver (or manual dispatch) | Same checks → attach zip to a GitHub Release with install notes |

```bash
VERSION=vX.Y.Z # Replace with the new release version.
git tag "$VERSION"
git push origin "$VERSION"
```

Do not create a Release from the GitHub UI alone — push a tag (or use **Actions → Release → Run workflow**) so the zip is built. See [RELEASE.md](docs/RELEASE.md).

## Concept

- **BYOK** — Bring your own API keys; providers via Vercel AI SDK + [models.dev](https://models.dev)
- **Browser-native tools** — Tabs, a11y page read, navigate, screenshot, click/type
- **Coding-agent rules** — Permission system (`allow` / `ask` / `deny`), agent modes, session store
- **Remote MCP** — Connect external tool servers without leaving Chrome
- **Open-source patterns** — [OpenCode](https://github.com/sst/opencode)-style loop; browser tools inspired by [Hermes in Chrome](https://github.com/huaqing0/Hermes--in--chrome)

## Docs

| Document | Description |
|----------|-------------|
| [ARCHITECTURE.md](docs/ARCHITECTURE.md) | Full system design, phases, tech stack |
| [TOOLS.md](docs/TOOLS.md) | Browser tool specification |
| [THREAT-MODEL.md](docs/THREAT-MODEL.md) | Security model and mitigations |
| [remote-mcp.md](docs/remote-mcp.md) | Remote MCP client |
| [MARKETPLACE.md](docs/MARKETPLACE.md) | Marketplace contract |
| [LINEAR.md](docs/LINEAR.md) | Sprints, issues, dependency graph |
| [DEVELOPMENT.md](DEVELOPMENT.md) | Local setup and load-unpacked |
| [RELEASE.md](docs/RELEASE.md) | CI, tagging, downloadable zip |

## Linear

- Project: [Browser Agent Extension](https://linear.app/dhruvsprojects/project/browser-agent-extension-d4eb96c4fb46)
- Dependency graph: [doc](https://linear.app/dhruvsprojects/document/dependency-graph-and-parallel-tracks-ecc2eb16861c)

## Packages

| Package | Role |
|---------|------|
| `@browser-agent/core` | Config, vault, providers, agent loop, tools, permissions, session, MCP |
| `@browser-agent/extension` | MV3 extension (side panel, settings tab, service worker, a11y content script) |
| `@browser-agent/marketplace-contract` | Declarative marketplace / registry contract |

## Roadmap (next)

1. **Sprint 6 remaining** — Keyboard shortcuts, broader export/import, threat-model onboarding ([DHR-71](https://linear.app/dhruvsprojects/issue/DHR-71) / [72](https://linear.app/dhruvsprojects/issue/DHR-72) / [73](https://linear.app/dhruvsprojects/issue/DHR-73))
2. **Contributor experience** — GitHub templates, CONTRIBUTING guide, labels for external PRs
3. **Polish & distribution** — Chrome Web Store packaging when ready
