# cloudBridge

[简体中文](README.md) | English

cloudBridge is a standalone Electron desktop application for running multiple Cloud Sat radio instances and general network/serial forwarding tasks simultaneously. The frontend uses Vue 3 Options API and JavaScript; the main process uses CommonJS JavaScript.

## Features

- Cloud Sat instances expose `/media`, `/serial/radio`, `/serial/ptz` and `/serial/sdr` on one listening port.
- Advanced forwarding: WebSocket → Serial, WebSocket → TCP, TCP → Serial, TCP → TCP, Serial ↔ BLE, TCP ↔ BLE and WebSocket ↔ BLE. Serial connections support both ordinary serial ports and USB CDC.
- All instances restrict access to the local computer and directly connected private subnets. IPv4, dual-stack IPv4 + IPv6 and loopback-only listening are supported.
- Start, stop, restart and duplicate instances independently or perform batch operations, with conflict detection for ports, serial devices and audio devices.
- Protocol v2 device authentication, per-source failure limiting, a single active client and a 64 KiB frame limit.
- 48 kHz mono PCM16LE audio in 20 ms frames, with a hidden audio window and an AudioWorklet session per instance.
- Three DTR/RTS modes, serial framing after a 30 ms idle interval, and DTR-then-RTS reset on disconnect.
- WSS certificate/private-key matching and validity checks. Secrets are encrypted with Electron `safeStorage`.
- Chinese and English interfaces, a first-run guide, background operation in the tray, launch at login and redacted support bundles.
- Original PNG, macOS ICNS and Windows ICO application icons.

## Requirements

- Node.js 24.22.3 or later in the 24.x series; use the version in `.nvmrc`.
- npm 11.x.
- macOS 13+ or Windows 10 22H2+.

## Safe dependency installation

The repository includes `package-lock.json`, and direct dependencies use exact versions. Recommended installation:

```bash
npm run setup:safe
npm run audit:security
```

`setup:safe` first installs dependencies using lockfile integrity hashes with `--ignore-scripts`, then runs only the reviewed official Electron download script. Electron downloads are checked against the package's `checksums.json`. On supported platforms, `serialport` and `esbuild` load pinned prebuilt packages without enabling all third-party lifecycle scripts.

## Development and validation

```bash
npm run dev
npm run lint
npm test
npm run build
npm run test:e2e
npm run check
```

- `npm test`: configuration, secrets, resource leases, authentication, audio frames, serial control lines, runtime and Vue contract tests.
- `npm run test:e2e`: builds and launches a real Electron application, then exercises the first-run guide, creating a TCP → TCP instance, accepting a connection, starting and stopping.
- `npm run check`: runs lint, unit/integration tests, the production build and Electron E2E in sequence.

## Running the application

```bash
npm run build
npm start
```

The first launch explains background operation and LAN security. Closing the main window minimizes to the tray by default. Choosing **Quit** from the tray stops all instances and releases network, serial and audio resources.

Ordinary configuration is stored in Electron's `userData/config.json`, encrypted secrets in `userData/secrets.json`, and logs in `userData/logs/bridge.log`. Runtime state is not persisted in configuration.

The application name is `cloudBridge`, with its own user-data directory. Tests can select a temporary directory through `CLOUD_BRIDGE_USER_DATA`.

The application was renamed before its first release. Local data from the earlier Cloud Sat Bridge / cloud-sat-bridge name is neither migrated automatically nor deleted. Old secrets are encrypted with system secure storage, so do not directly copy `secrets.json` after renaming. To reuse old settings, record them in the old application, then re-enter device secrets and import TLS certificates in the new one.

## Packaging

```bash
npm run pack
npm run dist:mac -- --arm64
npm run dist:mac -- --x64
npm run dist:win
npm run dist:mas
npm run dist:msix
```

- `pack` creates an unsigned directory package for local packaging checks on the current platform.
- `dist:mac` creates DMG and ZIP packages on macOS. Select `--arm64` for Apple silicon or `--x64` for Intel.
- `dist:win` creates an NSIS EXE installer on Windows x64.
- GitHub downloads use the separate `electron-builder.github.yml`: macOS builds are ad hoc signed, unnotarized test packages, and Windows builds are unsigned test packages. Store signing credentials are not required. Configure trusted signing and macOS notarization before production distribution.
- `dist:mas` requires valid Apple Developer/Mac App Store signing certificates and provisioning profiles.
- `dist:msix` should run in a Windows x64 signing environment; run the Windows App Certification Kit before submission.

The icon source is `build/icon-source.png`. Run `npm run icons` to regenerate `build/icon.icns` and `build/icon.ico` from `build/icon.iconset`.

## GitHub builds and releases

The workflow in [`.github/workflows/build.yml`](.github/workflows/build.yml) installs locked dependencies and runs the full checks on macOS arm64, macOS Intel and Windows x64. GitHub builds use the official npm, Electron and build-tool download sources without changing local mirror settings.

- Pushes to `main` and pull requests targeting `main` run checks only.
- Selecting **Build and draft release → Run workflow** in Actions runs checks, builds packages and tests the packaged applications. Installers remain in that run's artifacts for 14 days; no release is created.
- Pushing a `v*` tag runs checks, packages and tests the applications. Once all three platforms succeed and all five installers are present, the workflow creates `SHA256SUMS.txt` and a release draft. Tags containing a prerelease version are marked as pre-releases.

The version tag must exactly match `package.json`: version `0.1.0` uses tag `v0.1.0`. Commit the version change before creating and pushing the tag:

```bash
git tag v0.1.0
git push origin main
git push origin v0.1.0
```

The GitHub repository must be configured as `origin`. The workflow uses the repository-provided `GITHUB_TOKEN`; no personal access token is needed. Only the release job has write permission.

Download the draft's installers and complete installation and real-device testing before manually choosing **Publish release** in GitHub Releases. Reruns may update only a draft for the same version; published installers are never overwritten.

Installers and build directories are excluded from Git. Certificates and passwords must not be written into source files; use GitHub Actions Secrets when adding production signing.

## USB CDC serial forwarding

When creating or editing a WebSocket → Serial or TCP → Serial instance, select the USB CDC device detected by the operating system, set **Connection mode** to **USB CDC (native USB serial)**, enter the baud rate required by the device, and save. Cloud Sat radio serial connections use the same settings.

After a client connects and the serial port opens, CDC mode asserts RTS followed by DTR. On client disconnect or instance stop, it resets DTR followed by RTS. Ordinary serial mode sets both lines low on opening. Devices that do not require control lines can use **Do not control DTR/RTS**.

## BLE Bluetooth forwarding

Create a Serial ↔ BLE, TCP ↔ BLE or WebSocket ↔ BLE instance. Enter the BLE service UUID, which defaults to FFF0 and accepts 16-bit/32-bit short UUIDs or a full UUID. Choose **Select Bluetooth device** and select a device from the scan results. The application automatically uses a single characteristic supporting notifications/indications and writes, preferring writes without response. Separate RX/TX characteristics and classic Bluetooth SPP are not supported.

Serial ↔ BLE uses a physical local serial port and creates neither a listening port nor a network QR code. Forwarded data is not interpreted as serial control commands; DTR/RTS initialization and reset still follow the selected connection mode. TCP and WebSocket modes retain the existing server, LAN and single-client rules. WebSocket also supports allowed origins and WSS.

The device identifier and service settings are saved with each instance. Previously authorized devices are restored directly when possible; otherwise, scanning matches the original identifier exactly, without substituting another device with the same name. Instances can start with the application and reconnect at intervals of 1–30 seconds. Authorization or service configuration errors require selecting the device again or changing its configuration.

If Bluetooth is unavailable, the instance shows a degraded status, closes its existing client/serial connections and cancels pending data. It reopens after recovery without replaying old data.

BLE writes use 20-byte chunks by default, configurable from 1 to 512 bytes according to device capabilities. Writes are sequential. Notification and write queues are limited to 1 MiB / 256 entries. A BLE device can be owned by only one running instance. Hiding the main window or changing pages does not interrupt Bluetooth communication.

## Communication data logs

All advanced forwarding modes and Cloud Sat's radio, ptz and sdr channels log bidirectional application data: instance/channel, source/destination, direction, byte count, complete HEX, escaped UTF-8 text, and receive/write success or failure status. BLE chunking does not duplicate whole-packet logs. Invalid UTF-8 characters are replaced in the text view; HEX retains the original bytes. Audio content and authentication secrets are not logged.

**Logs and diagnostics** can expand data entries; support bundles include the same complete data details. Log files retain at most 2,000 entries and 8 MiB in total, removing the oldest records when a limit is exceeded. The log page separately keeps the latest 500 entries within 8 MiB. Logs contain device application data, so handle exported support bundles accordingly.

## Security boundaries

- The main and hidden audio windows enable `contextIsolation` and `sandbox`, with `nodeIntegration` disabled.
- Preload exposes only a frozen application API, without generic IPC, filesystem, process or socket access.
- Microphone permission is granted only to the hidden audio window and requested only for an audio test or audio session.
- Device authentication is required by default. Disabling it on a non-loopback address requires another confirmation in the interface.
- Logs omit device secrets, TLS private keys and audio content. Support bundles apply additional redaction.

See the [implementation status (Chinese)](docs/IMPLEMENTATION_STATUS.md) for completion details and outstanding hardware/store acceptance checks.

## LAN access boundaries

Network advanced forwarding modes retain their raw TCP/WebSocket data protocols and do not require an additional secret handshake.

Cloud Sat radio and network advanced forwarding modes allow only local loopback addresses and private subnets directly connected to a current network interface. IPv4 private ranges are `10.0.0.0/8`, `172.16.0.0/12` and `192.168.0.0/16`; IPv6 uses ULA (`fc00::/7`). The source must also share a subnet with a local private interface. Multiple interfaces and private VPN subnets are included.

Interface information is read for each new connection. If detection fails, only the local computer is allowed. Existing instance configurations are subject to the same restriction.

Listen menus offer **LAN only IPv4**, **LAN only IPv4 + IPv6** and two loopback-only options. Underlying wildcard addresses remain `0.0.0.0` / `::`, but the main process checks sources before establishing connections or upgrading WebSocket requests.

Cloud Sat's `/health`, `/media`, `/serial/radio`, `/serial/ptz` and `/serial/sdr` endpoints are all restricted. Disabling device authentication does not disable the LAN restriction; protocol v2 device authentication settings continue to apply.

TCP → Serial and TCP → TCP use unencrypted plain TCP, and their editors provide no TLS configuration. Unused certificate associations in old TCP instances are cleared when configurations load or save; startup does not read those private keys. Cloud Sat and WebSocket instances retain TLS/WSS support. For WebSocket → TCP, TLS protects only the WebSocket listener; the outbound TCP connection remains plaintext.

Advanced WebSocket instances accept one complete **Allowed web origin** per line, matching scheme, host and port exactly. Defaults are `https://ptz.cloudsat.cn`, `https://m.cloudsat.cn`, `https://mapp.cloudsat.cn` and `app://cloudsat`. Other origins, wildcards and literal `null` are rejected. An empty list rejects all clients that send an Origin header. Native clients may omit Origin, but still undergo LAN checks. Older configurations receive the default list automatically. Origin restricts browser sources; it does not authenticate native clients.

Devices in an allowed subnet can still operate forwarding targets. Proxies, VPNs, tunnels and router port forwarding may change the source address seen by the service. The application does not trust proxy headers such as `X-Forwarded-For` and cannot identify public requests whose source address has already been rewritten. Configure operating-system and router firewalls as well, and keep untrusted devices off the allowed subnet. Established connections remain until disconnection after network interfaces change; new connections use current interface information.

## Resource and session protection

- Each instance allows up to 64 underlying connections, including connections waiting for upgrade or authentication.
- Send backlog is limited to 1 MiB per connection. Pending serial work is limited to 1 MiB / 256 entries, and a WebSocket frame to 64 KiB.
- TCP uses pause/drain to resume reading. Exceeding limits closes the connection rather than silently dropping serial or TCP data.
- Audio playback and capture across processes use consumption acknowledgements, with at most 1 MiB / 256 pending entries. Audio playback buffers also use bounded queues.
- At most 16 connections per instance, and 4 per source, may await authentication. Failed and in-flight authentication attempts together are limited to 8 per source within 60 seconds. Success on another connection does not clear failures. Cancellation caused by stopping an instance does not count as failure.
- Stopping first cancels authentication and initialization, then cleans up devices. WebSocket closing handshakes wait up to one second. Audio cleanup requires engine acknowledgement; after 12 seconds, the shared engine is destroyed and other audio sessions are notified to ensure microphone release.

## Recorded security versions and release limits (2026-11-16)

Development and builds use Node.js 24.22.3 from `.nvmrc`, without changing the system-wide Node.js installation. Dependencies are pinned with exact versions and a lockfile; security audits use the official npm registry.

The recorded implementation notes state that Electron's official releases listed 45.3.3, but the official npm version lookup and package URL returned 404 at implementation time. Electron 45.3.2 was temporarily retained with user approval. Its embedded Node.js is 24.22.2, below the planned 24.22.3, so the embedded Node.js security update was not considered complete. Once 45.3.3 becomes installable, an upgrade, runtime-version verification and full validation are still required. Updating the computer's Node.js does not update Electron's embedded version.

See the [security validation record (Chinese)](docs/SECURITY_VALIDATION.md) for remaining dependency-audit findings and acceptance limits.

## License

This project uses the [ISC license](LICENSE), allowing commercial use, modification and redistribution while retaining the copyright and permission notices. Third-party dependencies retain their own licenses.
