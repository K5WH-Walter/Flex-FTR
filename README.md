# Flex-FTR — Flex Timer Recorder

A scheduled tuner and audio recorder for FlexRadio Systems FLEX-6000 / FLEX-8000 / Aurora radios.
Think "VCR timer" for your Flex: pick a frequency, mode and slice, set a start and stop time, and Flex-FTR
sets up the radio when the time arrives and (optionally) records the received audio to **MP3** (default) or **WAV**.

Flex-FTR by **K5WH** (Walter Holmes) · questions: [www.k5wh.net/zoom](http://www.k5wh.net/zoom) — the K5WH ham radio help channel on Zoom, open 24/7 with a room full of hams ready to help.

The app shows the same credit and Zoom link in its top-right corner, and the version number in the header.

## Features

- **Radio discovery** on the LAN (or type an IP, e.g. over Tailscale/VPN where broadcasts don't reach)
- **Frequency selection box** with presets (WWV/CHU, FT8, FT4, WSPR, FreeDV) plus free entry in MHz
- **Mode** and **slice (A–H)** per schedule
- **Date, start time and stop time** fields; overnight windows (e.g. 23:00–02:00) are handled
- **Repeat**: once, or daily from the start date
- **Multiple schedules**, running at the same time on different slices if you like
- **Start ▶ / Stop ■ buttons** for ad-hoc control of any entry, plus **Stop all**
- **Audio capture toggle** per schedule — off = tune only, on = record the slice's DAX audio
- **Format**: MP3 (default, 32–128 kbps) or WAV (16-bit PCM), 24 kHz mono
- **Include my transmit audio** (per schedule): while you transmit on that slice, the recording switches
  from the receive audio to your own transmit audio (from the radio's DAX MIC stream), then back to receive
  when you unkey — so one file holds both sides of the QSO. Adjustable TX level (−12 to +12 dB).
  A red **TX** light shows in the header while you transmit.
- **Save-to folder** per schedule (Browse… / Open)
- Times in **Local or UTC** (switch in the Schedules panel)
- Station binding: **Auto** (binds to your running SmartSDR / Maestro), a specific station, or **Headless**
  (no SmartSDR running — Flex-FTR registers as its own GUI client and creates the slice)
- Prevents the computer from sleeping while recording; schedules persist across restarts

Files are named like: `Flex-FTR_20m_FT8_14.0740MHz_DIGU_20261213_031900Z.mp3` (UTC timestamp).

## How it works

Flex-FTR talks directly to the radio's SmartSDR TCP API (port 4992). At start time it:

1. connects (if not already) and binds to the chosen station
2. finds the slice letter for that station (creates it if missing and "Create slice if missing" is on)
3. `slice tune` to the frequency, sets the mode, and assigns the slice to a DAX channel
4. if capture is on, opens a **DAX RX network stream** (`stream create type=dax_rx`) and encodes the
   VITA-49 audio packets straight to the file

Because audio comes over the network from the radio, **you do not need the DAX driver or SmartSDR DAX
panel running** on the recording PC, and it works on Windows, macOS and Linux.

For transmit audio, Flex-FTR also opens the radio's **DAX MIC** stream and watches the radio's transmit
state. It records your TX audio only while the radio is transmitting *and* that slice is the TX slice.
The DAX MIC stream carries the radio's selected mic input (front mic, balanced, line or PC audio),
so set your normal mic level in SmartSDR. If it sounds too loud or quiet next to the receive audio,
adjust the TX audio level for that schedule.

DAX channel defaults to the slice number (A→1, B→2 …). Use different DAX channels for simultaneous recordings.

## Install / run from source

```bash
npm install
npm start
```

Build installers locally: `npm run dist:win` / `dist:mac` / `dist:linux`.
Or push a tag (`git tag v1.0.0 && git push --tags`) — the included GitHub Actions workflow builds
Windows (installer + portable), macOS (x64 + arm64 DMG) and Linux (AppImage + deb) and attaches them to the release.
macOS builds are unsigned; if macOS says the app is damaged, run `xattr -cr /Applications/Flex-FTR.app`.

## Testing without a radio

```bash
npm run fake-radio     # terminal 1: simulated FLEX-8600 on 127.0.0.1 (sends a test tone on DAX)
npm start              # terminal 2: connect to 127.0.0.1
npm run test:engine    # optional: headless scheduler + recorder test against the fake radio
```

## Firewall notes

Allow Flex-FTR to receive UDP from the radio (DAX audio) and UDP 4992 (discovery). If a recording
finishes with "No audio arrived", the firewall is the first thing to check.

## Settings & data

Schedules and settings are stored in `flex-ftr.json` in the app's user-data folder
(Windows: `%APPDATA%\Flex-FTR`, macOS: `~/Library/Application Support/Flex-FTR`, Linux: `~/.config/Flex-FTR`).
Default recording folder: `Music/Flex-FTR`.

## License

MIT
