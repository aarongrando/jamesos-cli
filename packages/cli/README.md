# JamesOS CLI

Install it as the repository's README says, or from the repository root run `node packages/cli/src/cli.js`. Examples below use the `jamesos` executable name.

`jamesos` is the recommended way to play and edit a JamesOS instrument from a computer, for people and for AI
agents alike. An agent with a shell (Claude Code, for example) runs these commands directly. Each command does one musical thing, prints plain text (or JSON with `--json`), and checks its arguments
before it touches the unit.

## Working with an instrument

```sh
export JAMESOS_DEVICE="FM-1 JamesOS"        # once per shell; otherwise the only connected unit is used
jamesos summary                              # the whole project: tempo, effects, tracks, steps, song
jamesos sound load "SINE WGHT" --track 1     # a sound of the bank: its engine, tone, filter, envelopes, sends, LFOs
jamesos engine list                          # what each track can play and plays now, drum lanes included
jamesos engine set SNARE --track 3           # only the engine; the track's settings stay
jamesos drums set CLAP TOM                   # the sound a drum lane plays, one of three for each lane
jamesos snapshot save                        # a way back before anything big
jamesos set filter.cutoff="LP 1.5K" "lfo1.target=FILTER FREQUENCY" lfo1.rate="1 bar" track.level=70% --track 1
jamesos lane write --track 1 "1:A2/110/2 9:E3+3+7~50%"
jamesos lane write --track 4 --lane 3 "1:x 3:x/60 5:x 7:x/60~FILL"
jamesos lane read
jamesos song write "1x4/DRUMS 1x8/fill1/A64 2x8/T3"
jamesos block 3 mute=DRUMS A=64               # one block of the song; the others are left alone
jamesos play --block 2
jamesos stop
jamesos silence                              # stopped: end every note and effect tail still sounding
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
- **Reading saved projects:** `jamesos project list` and `project read` work only while nothing sounds on the
  instrument. When a note is held or latched, or an effect tail does not die away, they say so and name the
  remedy: `jamesos stop`, then `jamesos silence`, which ends every note and tail as the SAVE button does before it
  acts. It changes nothing in the project and saves nothing. Nothing is silenced unless you run it.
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

On JamesOS 1.0 a summary takes well under a second and a
whole pattern reads in one request.

## What a program can and cannot do

For a person deciding whether to let an AI assistant use this tool. Each line below can be checked against the code
(`src/`) and `spec/PROTOCOL.md`.

- **Flash is written by two commands only**: PROJECT_SAVE and PROJECT_LOAD (`jamesos project save` and
  `project load`). Everything else changes the live session, the way turning a knob does, and is gone when the
  instrument is switched off unless you save. Both commands are refused while the transport plays, and the command
  line asks for `--yes`. A save over a slot holding data the firmware cannot read (`USED DATA`, `OLD FORMAT`) also
  needs `--replace-used`. A load throws away unsaved edits. Other commands send only JCP frames and the updater's
  read-only questions (identity, session, the saved-project list and a project read).
- **Undo is a convenience on this computer, not a safety net for everything.**
  - It records what these commands replace: `set`, `sound load`, `engine set`, `drums set`, `lane write`, `song write`, `block`, `mute` and
    `solo`, and `snapshot restore`. It does not record `pattern`, `play`, `stop` and `silence`, the low-level commands (`knob
    set`, `steps write`, `poly`, `transport`, `panel`), or a project save or load, so none of those can be undone.
  - The journal is the file `~/.jamesos/undo.json` (or `$JAMESOS_HOME/undo.json`), the last 30 changes for each
    unit. It lives on this computer only: another computer has its own, or none.
  - A project load through `jamesos project load` clears the unit's list, because what it recorded belonged to the
    song before. A load made on the instrument's own SAVE menu is not seen by the journal: after one, do not use
    `jamesos undo` for changes made before it.
  - An entry holds only what its command replaced: the settings it set, one track's sound and settings, one
    lane's steps in the pattern it wrote, the song and its blocks, or the mutes and solos. It does not hold the other
    patterns' steps.
  - `jamesos snapshot save` keeps every setting, the song, the mutes and the steps of the playing pattern only,
    in a file you name. `snapshot restore` puts the steps back only if that same pattern is playing.
- **`JAMESOS_NO_SAVE=1` and `jamesos serve --no-save`.** With the variable set in a shell, `project save` and
  `project load` are refused before any instrument is opened. `jamesos serve --no-save` (also on when the variable
  is set where `serve` starts) makes the local bridge answer a PROJECT_LOAD or PROJECT_SAVE frame, from any client
  and on any of its routes, with NOT_ALLOWED and send nothing to the instrument; a frame it cannot read as a whole
  JCP frame is refused too. The bridge looks only at JCP frames: it does not judge the other SysEx a local program
  can send through it. They guard against mistakes. An assistant that can run commands in your shell can run
  anything you can, including unsetting a variable; give it the same trust you would give a person at your
  keyboard.
- **Your hands come first.** A change from the computer is refused (BUSY) while a hand holds or edits a step or the
  instrument's SAVE menu is open, and a remote change does not move the page, screen, track or cursor the player
  left (only `panel` does, on purpose).
- **Two instruments of the same model on the same build cannot be told apart.** The identity a unit reports is
  `FM-1_<build>`; there is no serial number. Name the port when two are connected (`--device "FM-1 JamesOS"`, or
  `JAMESOS_DEVICE`): the tool refuses to guess, and the undo journal is kept under that identity, so two such units
  share one list.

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
