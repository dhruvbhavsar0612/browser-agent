# Browser Agent — Development

## Prerequisites

- Node.js 20+
- pnpm 10+ (`corepack enable && corepack prepare pnpm@10.33.3 --activate`)
- Chrome / Chromium 116+

## Setup

```bash
pnpm install
pnpm typecheck
pnpm test
```

## Extension (load unpacked)

```bash
pnpm --filter @browser-agent/extension dev
# or production build:
pnpm --filter @browser-agent/extension build
```

1. Open `chrome://extensions`
2. Enable **Developer mode**
3. **Load unpacked** → select `packages/extension/dist`
4. Click the extension icon (or Alt+B) to open the side panel

### Optional Google Drive chat backup

Google Drive backup is enabled only in builds configured with a Google OAuth client ID. In
`packages/extension`, create a local `.env.local` with:

```dotenv
VITE_GOOGLE_OAUTH_CLIENT_ID=your-extension-client-id.apps.googleusercontent.com
VITE_EXTENSION_PUBLIC_KEY=base64-encoded-extension-public-key
```

Configure the OAuth client for the stable Chrome extension ID, enable the Drive API, and allow the
`drive.appdata` scope on the OAuth consent screen. The extension stores a single JSON backup in
Drive's private app data area; it does not request access to the user's visible Drive files. Keep
the public extension key consistent across builds so reinstalling the extension keeps the same
OAuth identity. These are build settings, not secrets to commit. Without them, portable JSON
backup and restore remain available in Settings.

### Optional GitHub sign-in for the GitHub MCP plugin

Create a GitHub App and enable **Device flow** in its settings. Configure its repository
permissions as read-only for metadata, contents, issues, and pull requests. Set the App's public
client ID in `packages/extension/.env.local` before building:

```dotenv
VITE_GITHUB_CLIENT_ID=Iv1.your-public-client-id
```

The extension uses GitHub's device authorization flow, keeps the device and access tokens in
background memory while the connection is being tested, and only writes the access token to the
encrypted local vault after you choose **Save and connect**. No GitHub App client secret belongs
in the extension. Users can continue to use a fine-grained personal access token if sign-in is not
configured in the build.

### Pack a zip (same artifact as GitHub Releases)

```bash
pnpm --filter @browser-agent/extension build
pnpm pack:extension
# → release/browser-agent-extension-<version>.zip
```

Unzip and load the folder unpacked, same as installing from a Release.

### Try browser read tools

1. Build and load the extension
2. Open `https://example.com` (or any site)
3. Side panel → agent **browse**
4. Ask _“What’s on this page?”_ or _“List my tabs”_
5. Chat should show `page_read` / `tabs_list` tool calls and a grounded answer

## CI / Release

- **CI** (`.github/workflows/ci.yml`) runs on every PR and push to `main`: typecheck, test, build, upload zip artifact.
- **Release** (`.github/workflows/release.yml`) runs on `v*` tags: publishes a GitHub Release with `browser-agent-extension-<version>.zip` attached.

```bash
git tag v0.1.0
git push origin v0.1.0
```

## Packages

See [packages/README.md](packages/README.md).

## Linear

Implementation tracked in [Browser Agent Extension](https://linear.app/dhruvsprojects/project/browser-agent-extension-d4eb96c4fb46). Start with Sprint 0 issues in `docs/LINEAR.md`.
