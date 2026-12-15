<p align="center">
  <img src="assets/banner.svg" alt="OMP Desktop: a desktop app for the omp coding agent" width="100%">
</p>

<p align="center">
  <a href="../../releases/latest"><img src="https://img.shields.io/github/v/release/2cpk-fin/omp-desktop" alt="Latest release"></a>
  <a href="../../actions/workflows/build.yml"><img src="https://img.shields.io/github/actions/workflow/status/2cpk-fin/omp-desktop/build.yml?branch=main" alt="Build status"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/2cpk-fin/omp-desktop" alt="MIT license"></a>
  <img src="https://img.shields.io/badge/platform-macOS%20%7C%20Linux%20%7C%20Windows-informational" alt="Runs on macOS, Linux and Windows">
</p>

![The chat next to the file tree and a terminal](docs/screenshots/chat.webp)

A desktop app for [omp](https://github.com/can1357/oh-my-pi), the terminal coding agent. It runs the `omp` you already have installed and gives it a window: chat, files, terminals, sessions and settings.

This is an unofficial community project. It is not made or endorsed by the omp authors.

## What it does

- Chat with the agent: streaming answers, tool calls, approvals, subagents, side questions and the session tree.
- Browse and edit project files, and run terminals next to the chat.
- Switch between projects and past sessions. A session that is still working keeps running while you open or start another one, and the project list marks sessions that are working, waiting for your answer, finished, or cold (idle for over an hour).
- Change every omp setting with a label and a short explanation, and search across them.
- Sign in to model providers and pick a model for each role.
- Pick one of nine color themes, make your own, or import an omp terminal theme.
- View and edit skills, instruction files such as `AGENTS.md`, and MCP servers. See the full system prompt omp sends.
- Import MCP servers, skills, slash commands and instructions from Claude Code, Cursor and Antigravity. Their own files stay as they are.
- Dictate a message with the microphone button (⌘⇧D, Ctrl+Shift+D elsewhere). omp turns speech into text on your computer, so no account is needed; the first use downloads a speech model.

## Screenshots

| | |
|---|---|
| ![Every omp setting with a label and an explanation](docs/screenshots/settings.webp) Every omp setting, explained | ![Nine built-in themes and your own](docs/screenshots/theme.webp) Built-in themes, or make your own |
| ![The Parchment light theme](docs/screenshots/light.webp) Light themes too | |

## Platforms

| Platform | State |
|----------|-------|
| macOS, Apple silicon | Developed and tested here |
| macOS, Intel | Built by CI. Please report problems |
| Linux x86_64 | Built by CI. Please report problems |
| Windows 10 and 11, x64 | Built by CI. Please report problems |

## Install

One command installs the app, and omp too when it is missing (omp 19.6.1, the release this app was tested with).

macOS and Linux:

```sh
curl -fsSL https://raw.githubusercontent.com/2cpk-fin/omp-desktop/main/install.sh | sh
```

Windows, in PowerShell:

```powershell
irm https://raw.githubusercontent.com/2cpk-fin/omp-desktop/main/install.ps1 | iex
```

An omp that is already installed is left as it is. The app was tested with omp 19.6.1; older releases may not work.

### Install by hand

1. Install omp and sign in once in a terminal:

   ```sh
   curl -fsSL https://omp.sh/install | sh
   omp
   ```

   On Windows, in PowerShell:

   ```powershell
   irm https://omp.sh/install.ps1 | iex
   omp
   ```

2. Download the app for your system from the [latest release](../../releases/latest):

   | System | File |
   |--------|------|
   | macOS, Apple silicon | `OMP.Desktop_x.y.z_aarch64.dmg` |
   | macOS, Intel | `OMP.Desktop_x.y.z_x64.dmg` |
   | Debian, Ubuntu | `OMP.Desktop_x.y.z_amd64.deb` |
   | Fedora, openSUSE | `OMP.Desktop-x.y.z-1.x86_64.rpm` |
   | Other Linux | `OMP.Desktop_x.y.z_amd64.AppImage` |
   | Windows | `OMP.Desktop_x.y.z_x64-setup.exe` |

3. Open it.

   **macOS.** The app is not signed with an Apple developer certificate, so macOS blocks the first launch. Drag the app to Applications, then run this once:

   ```sh
   xattr -dr com.apple.quarantine "/Applications/OMP Desktop.app"
   ```

   **Windows.** The installer is not signed, so SmartScreen warns on the first run. Choose "More info", then "Run anyway".

   **Debian, Ubuntu.**

   ```sh
   sudo apt install ./OMP.Desktop_*_amd64.deb
   ```

   **AppImage.**

   ```sh
   chmod +x OMP.Desktop_*.AppImage
   ./OMP.Desktop_*.AppImage
   ```

If the app says it cannot start `omp`, check that `omp --version` works in a new terminal. The app reads `PATH` from your login shell. To use a different binary, start the app with `OMP_BIN=/path/to/omp`.

## Shortcuts

`Mod` is Cmd on macOS and Ctrl on Linux and Windows.

| Keys | Action |
|------|--------|
| `Mod` `,` | Open or close settings |
| `Mod` `B` | Show or hide the project list |
| `Mod` `Alt` `B` | Show or hide the file panel |
| `Ctrl` `` ` `` | Show or hide the terminal |
| `Mod` `S` | Save the open file |
| `Mod` `F` | Search settings |

## Your data

The app has no server and no telemetry of its own. It talks to the local `omp` process, which calls the model providers you signed in to.

- omp settings, sessions, skills and credentials stay where omp keeps them, in `~/.omp`. The app reads them and writes settings through `omp config set`.
- Custom themes are saved in the app's config folder: `~/Library/Application Support/sh.omp.desktop/themes` on macOS, `~/.config/sh.omp.desktop/themes` on Linux, `%APPDATA%\sh.omp.desktop\themes` on Windows.
- Files you delete in the app go to the system trash.

## Build from source

You need [Node.js](https://nodejs.org) 22 or later, [Rust](https://rustup.rs) and the [Tauri system packages](https://tauri.app/start/prerequisites/). On Debian and Ubuntu:

```sh
sudo apt install libwebkit2gtk-4.1-dev build-essential curl wget file libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev
```

Then:

```sh
git clone <this repository>
cd omp-desktop
npm install
npm run tauri dev      # run with live reload
npm run tauri build    # installers land in src-tauri/target/release/bundle
```

## Develop

| Command | What it does |
|---------|--------------|
| `npm run check` | Type-check the web code and the Rust code |
| `cargo test --manifest-path src-tauri/Cargo.toml` | Run the Rust tests |
| `npm run tauri dev` | Run the app |

Where things live:

- `src-tauri/src`: the Rust side. It starts `omp --mode rpc-ui`, relays its messages, runs terminals, reads and writes files, and runs a fixed list of `omp` commands for the settings page.
- `src/store.ts`: all shared state in the web app.
- `src/components`: one file per part of the window. `src/components/settings` holds the settings page.
- `src/settings/curation`: the label and explanation for each omp setting.
- `src/theme.ts`, `src/themes`: theme format, built-in themes, omp theme import.
- `scripts/qa-bridge.ts`: runs the web app in a normal browser against real `omp` processes, for screenshots and UI checks. It needs [Bun](https://bun.sh).

Pull requests are welcome. Run `npm run check` and the Rust tests before you open one.

To publish a release, push a tag such as `v0.1.0`. CI builds the installers and attaches them to a draft release.

## License

[MIT](LICENSE)

The bundled fonts, Google Sans Flex and Google Sans Code, are licensed under the [SIL Open Font License 1.1](https://openfontlicense.org).
