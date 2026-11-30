# JamesOS CLI

Install it as the repository's README says, or from the repository root run `node packages/cli/src/cli.js`. Examples below use the `jamesos` executable name.

`jamesos` is the recommended way to play and edit a JamesOS instrument from a computer, for people and for AI
agents alike. An agent with a shell (Claude Code, for example) runs these commands directly. Each command does one musical thing, prints plain text (or JSON with `--json`), and checks its arguments
before it touches the unit.

## Working with an instrument

```sh
export JAMESOS_DEVICE="FM-1 JamesOS"        # once per shell; otherwise the only connected unit is used
jamesos summary                              # the whole project: tempo, effects, tracks, steps, song
jamesos sound load "SINE WGHT" --track 1
jamesos snapshot save                        # a way back before anything big
jamesos set filter.cutoff="LP 1.5K" "lfo1.target=FILTER FREQUENCY" lfo1.rate="1 bar" track.level=70% --track 1
jamesos lane write --track 1 "1:A2/110/2 9:E3+3+7~50%"
jamesos lane write --track 4 --lane 3 "1:x 3:x/60 5:x 7:x/60~FILL"
jamesos lane read
jamesos song write "1x4/DRUMS 1x8/fill1/A64 2x8/T3"
jamesos block 3 mute=DRUMS A=64               # one block of the song; the others are left alone
jamesos play --block 2
jamesos stop
jamesos undo                                 # takes back the last changing command; again for the one before
jamesos project save 5 --name "DARK HOUSE" --yes   # writes flash: only when you mean it
```

- **Names:** `jamesos names` lists every setting name with its range, choices and screen text (`filter.cutoff`,
  `lfo1.target`, `send.reverb`, `track.level`...). A value is the knob's number, a choice's text, or the value as
  the screen shows it (`"LP 1.5K"`, `400ms`, `70%`): the nearest value the knob has is used and printed back. A
  number outside the knob's range is refused, never clamped.
- **Going back:** every changing command first records what it replaces (in `~/.jamesos/undo.json`, the last 30
  for each unit), and `jamesos undo` puts it back (`jamesos undo N` takes back one further down `undo --list` and
  leaves the later ones). `jamesos snapshot save` / `restore` keep and return every
  setting, the playing pattern's steps, the song and the mutes.
- **For AI agents:** `jamesos guide` prints what an agent needs to know: the rules (ask, look first, never save
  unasked), the working loop, the notations and how modulation and songs behave. Point your agent at it:
  "run `jamesos guide`, then help me with my FM-1".
- **Step notation:** `step:note[+chord intervals][/velocity][/length in steps][~condition][@offset]`, steps from 1.
  Drum lanes use `x` for the sound as sampled and `!` for an accent. Conditions: `50%`, `FIRST`, `REPEATS`,
  `FILL`, `NOFILL`, `1:2` to `8:8`.
- **Song notation:** `PATTERNxBARS` blocks separated by spaces, with options after slashes: a mute list (`DRUMS`,
  `SYNTHS`, `ALL` or `T1+D2`), `fill1`/`fill2`/`fill4`, `A0..127` and `B0..127` for SONG A and SONG B.
- **Nothing is saved** unless you run `project save ... --yes`. `project load ... --yes` discards unsaved edits.

### Sharing one unit, or working without one

`jamesos serve` keeps one connection open. Any number of `jamesos` commands can use it at
once, and with the firmware as WebAssembly it keeps the emulated instrument's state between commands:

```sh
jamesos serve --device emu:path/to/jamesos-fm1.wasm --port 8737 &   # or --device "FM-1 JamesOS"
export JAMESOS_DEVICE=http://127.0.0.1:8737
jamesos summary
```

`--device emu:PATH` on a single command also works, but starts a fresh emulator each time.

On firmware with JCP's batch commands (FM-1 build 3507 and later) a summary takes well under a second and a
whole pattern reads in one request; older firmware works, more slowly.

## Low-level commands

Live edits use JCP on compatible firmware. They modify the instrument's current session without saving to flash. Playback continues unless you explicitly issue a transport command. The `sim:` backend supports the older read commands, not live JCP edits.

```sh
jamesos live --device FM-1 --pretty
jamesos sound list --track 3 --device FM-1 --pretty
jamesos sound load 4 --track 3 --device FM-1
jamesos knob list fx 1 --track 3 --device FM-1 --pretty
jamesos knob set fx 1 4 5 --track 3 --device FM-1
jamesos poly off --track 3 --device FM-1
jamesos knob set seq 2 1 64 --track 3 --device FM-1
jamesos steps read --track 3 --device FM-1 > bass.json
jamesos steps write --track 3 --in bass.json --device FM-1
jamesos transport start --device FM-1
```

All editing positions are **one-based**: track 3 is the third synth, track 4 is the drum kit, lanes 1–4 select drum voices, steps are 1–64, and screens/knobs start at 1. Sound numbers come from `sound list`. Raw `live` and `state` data retains the protocol's zero-based indexes. Pages are `home`, `env`, `fx`, `mix`, `seq`, `arp`, `browser`, `lfo`, `patch`, and `punch`.

`knob list PAGE SCREEN` returns labels, limits, values and the page's screen count. `knob get` reads one control; `knob set` validates its range and reads back the retained value. Sound names and controls depend on the firmware/product. `panel PAGE SCREEN --track N [--lane N]` changes the instrument's displayed panel.

## Step files and partial edits

`steps write` accepts a JSON array or the JSON object from `steps read`. It changes only the supplied span, starting at `--first` (default 1). A read-output object's track/lane/first must agree with the command, preventing accidental pasting into a different destination. `--if-empty` checks that the target span has no enabled notes before writing. It is a preflight check, not a lock against another controller editing concurrently.

For example, save this as `pickup.json` and run `jamesos steps write --track 2 --first 10 --in pickup.json --if-empty --device FM-1`:

```json
[{"on":true,"note":74,"velocity":53,"length":8,"condition":0,"offset":0,"chord":[]}]
```

- `on` is required. `false` clears that position; the device resets inactive metadata to defaults.
- `note` is a MIDI pitch, default 60. For drums it controls tuning (36–84, neutral 60), **not the drum voice**; select the voice with `--lane`.
- `velocity` is 1–127 for enabled notes, default 100.
- `length` uses 16 units per sequencer step: 8 is half a step, 64 is four steps. Synth default 16; drum default 0.
- `chord` holds up to three distinct positive semitone offsets above a synth root (1–31). `tie` defaults to false.
- `condition` and signed `offset` are the firmware's raw condition/microtiming values, default 0. Firmware may clamp microtiming according to neighboring steps.
- Drum records may use `accent` and `retrig: {"hits":0,"spacing":0}` instead of chord/tie.

Every step write checks the device results and reads the span back. A refusal or mismatch exits nonzero and reports that changes may already have happened; it does not roll back or silently retry the whole edit. Multi-chunk writes are not atomic. Existing playback is never stopped implicitly.

When extending a playing track from 16 to 64 steps, its current phase is retained. Set the length while its playhead matches the desired 64-step phase, or deliberately restart transport to align tracks. The CLI does not restart playback for you.

Run `npm test --prefix packages/cli` for the CLI and command-validation tests.
