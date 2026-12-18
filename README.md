# Flex-FTR — Flex Timer Recorder

A scheduled tuner and audio recorder for FlexRadio Systems FLEX-6000 / FLEX-8000 / Aurora radios.
Think "VCR timer" for your Flex: pick a frequency, mode and slice, set a start and stop time, and Flex-FTR
sets up the radio when the time arrives and (optionally) records the audio to **MP3** (default) or **WAV**
and transcribes it to text.

Flex-FTR by **K5WH** (Walter Holmes) · questions: [www.k5wh.net/zoom](http://www.k5wh.net/zoom) — the K5WH ham radio help channel on Zoom, open 24/7 with a room full of hams ready to help.

The app shows the same credit and Zoom link in its top-right corner, and the version number in the header.

![Flex-FTR main window: schedule editor with Record audio and Transcribe toggles, the Schedules table, and the Transcript tab](docs/images/flex-ftr-main-window.png)

*Flex-FTR v1.1.0 with a FLEX-8600 found on the network: the schedule editor (left) with the Record audio and ✎ Transcribe toggles, the Schedules list, and the Transcript tab with the Whisper model picker.*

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

## Transcription (speech to text)

Flex-FTR can turn what it hears into text using OpenAI's **Whisper** speech-recognition model,
running **on your own computer**: no cloud service, no account, no cost per use, and it works offline.

- **✎ Transcribe** toggle on each schedule, independent of **Record audio** (you can do either or both):
  - **Show live on screen**: lines appear in the **Transcript** tab as each over finishes (long overs show up in ≤15-second pieces)
  - **Save transcript file (.txt)**: written next to the recording with the same name, one timestamped line per utterance
- With **Include my transmit audio** on, lines are tagged **RX** or **TX**, so the transcript reads like a QSO log:
  ```
  [14:48:00Z] TX: CQ CQ 20 meters, this is K5WH ...
  [14:48:06Z] RX: K5WH, this is ... you're 5 and 9 in ...
  ```
- **✎ Transcribe files…** (Transcript tab) converts recordings you already have, MP3 or WAV,
  your Flex-FTR recordings or any other, several at once, with a progress bar and cancel.
  The .txt is saved next to each file.
- **.srt** option: also writes subtitle files; open the recording in VLC and the words play along with the audio.
- **Model** (Transcript tab): Tiny / Base / Small, English-only or multilingual (with language choice or
  auto-detect). The chosen model downloads **once** (≈120–640 MB, from the sherpa-onnx releases on GitHub) the first
  time you transcribe, or click *Download now*. **Base — English** is the default and a good balance;
  **Small** is more accurate on weak signals but needs a faster PC.
- Speech is found with the Silero voice-activity detector, so band noise and dead air between overs are skipped
  rather than turned into made-up words. Transcription runs in a background thread and never interrupts recording.

Tips: SSB with a clean, well-filtered signal transcribes well; weak or noisy signals produce gaps and errors,
just as they would for a human listener. Callsigns and phonetics are hit-and-miss. Digital modes (FT8, etc.)
are not speech, so leave Transcribe off for them.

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
macOS builds are signed ad hoc (no Apple Developer certificate); if macOS says the app is damaged or can't be
opened, run `xattr -cr /Applications/Flex-FTR.app`.

### macOS: allow Local Network access

macOS 15 and later (including 26 Tahoe) block apps from reaching devices on your home network until you allow it.
The first time Flex-FTR starts, macOS asks **"Flex-FTR would like to find and connect to devices on your local network"**,
so click **Allow**. If you missed it, or the radio can't be reached even by IP address:

1. Open **System Settings → Privacy & Security → Local Network**
2. Turn **Flex-FTR** on
3. Quit Flex-FTR completely (⌘Q) and open it again

Flex-FTR shows this reminder in the Activity log if a connection on a Mac is blocked.

## Testing without a radio

```bash
npm run fake-radio     # terminal 1: simulated FLEX-8600 on 127.0.0.1 (sends a test tone on DAX)
npm start              # terminal 2: connect to 127.0.0.1
npm run test:engine    # optional: headless scheduler + recorder test against the fake radio
npm run test:tx        # transmit-audio capture test (fake radio keys up 3 s of every 10 s)
# transcription with real speech: give the fake radio WAV files to play as RX and TX audio
node tools/fake-radio.js --rx-wav rx.wav --tx-wav tx.wav --tx-every 20000 --tx-for 7000 --noise 0.02
node tools/transcribe-test.js
```

## Firewall notes

Allow Flex-FTR to receive UDP from the radio (DAX audio) and UDP 4992 (discovery). If a recording
finishes with "No audio arrived", the firewall is the first thing to check.

## Settings & data

Schedules and settings are stored in `flex-ftr.json` in the app's user-data folder
(Windows: `%APPDATA%\Flex-FTR`, macOS: `~/Library/Application Support/Flex-FTR`, Linux: `~/.config/Flex-FTR`).
Default recording folder: `Music/Flex-FTR`.

## Credits

Speech recognition: [Whisper](https://github.com/openai/whisper) (OpenAI, MIT) run with
[sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) (Apache-2.0); voice detection: [Silero VAD](https://github.com/snakers4/silero-vad) (MIT);
MP3 decoding: [mpg123-decoder](https://github.com/eshaz/wasm-audio-decoders) (mpg123, LGPL-2.1); MP3 encoding: lamejs (LGPL).

## License

MIT
