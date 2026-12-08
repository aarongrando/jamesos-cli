# Working on a JamesOS instrument with `jamesos`

This guide is for an AI agent (or a person) driving a JamesOS instrument, such as the FM-1, from a shell. Read it
once, then use `jamesos --help` for the exact commands.

## The instrument

- Three synth tracks (1, 2, 3) and a drum kit (track 4) with four lanes (1 kick, 2 snare, 3 hats, 4 the kit's
  fourth voice). Each synth track holds one sound; with polyphony on, a step can be a chord.
- Up to 11 patterns. A pattern holds every track's steps (up to 64 a track) and each track's length and speed.
  Sound settings belong to the whole project, not to a pattern.
- A song is a list of blocks. Each block plays one pattern for 1 to 16 bars and can mute tracks, switch on FILL for
  its last bars, and set two values, SONG A and SONG B, that sounds can follow.
- Everything you change is live, like turning a knob. Nothing is saved until `jamesos project save`.

## Rules

1. The person owns the music. Make the change they asked for and nothing more. If the request is unclear, ask.
2. Look first: run `jamesos summary` before changing anything. It shows the tempo, every track's sound and
   settings, every step of the playing pattern and the song, in one call.
3. Never run `jamesos project save` or `jamesos project load` unless the person asked for that exact slot in this
   conversation. Both write the instrument's memory; load throws away unsaved work.
   If a command is refused with "project save is switched off in this shell (JAMESOS_NO_SAVE)", the person has
   turned saving off: do not try to get around it (not by unsetting the variable, not by another route to the
   unit), and tell the person instead.
4. Before a large change, run `jamesos snapshot save`. Every changing command can also be taken back with
   `jamesos undo` (the newest), or `jamesos undo N` for one further back, as numbered by `jamesos undo --list`,
   leaving the changes made after it alone. Tell the person when you undo something.
5. After a change, say what you did in musical words, and what the instrument answered. `set` prints the value the
   instrument kept, which can differ from what you asked (it uses the nearest value the knob has). It prints the
   screen's text and the knob's number, such as `LP 1.5K (40)`.

## A good working loop

```sh
jamesos summary                      # look
jamesos snapshot save                # before anything big
jamesos set filter.cutoff="LP 1.5K" send.reverb=40% --track 2     # several settings in one call
jamesos lane write --track 4 --lane 3 "1:x 3:x/60 5:x 7:x/60 15:x~FILL"   # a whole lane in one call
jamesos lane read --track 4 --lane 3 # check
jamesos undo                         # if it was wrong
```

Each command takes about a fifth of a second. Prefer one `set` with many values, one `lane write` per lane and
one `song write` for the whole arrangement over many small calls.

## Settings

- `jamesos names [FILTER]` lists every setting name with its range, choices and the text it shows. Names look like
  `filter.cutoff`, `amp.release`, `lfo1.target`, `send.reverb`, `track.level`, `global.tempo`.
- `--track N` picks the track (default 1). `global.*` names ignore it. `track.level` and `track.pan` are the
  mixer; `lane.level` with `--track 4 --lane N` is one drum's level.
- A value can be the knob's number, a choice's text (`lfo1.target="FILTER FREQUENCY"`) or the value as the screen
  shows it (`"LP 1.5K"`, `400ms`, `70%`, `"1 bar"`). A number outside the knob's range is refused, not clamped.
  A choice is checked against the knob the instrument has, because firmware differs in a few lists:
  `global.clock_source` is `OFF|USB/MIDI` on JamesOS 1.0 and `OFF|CLOCK|CLK/PLAY|SEND` on an FM-1 with later
  firmware. A choice the instrument does not have is refused with the ones it has.
- `global.monitor` (`OFF|ON`) shows the CPU load on the screen; read back, ON is the load itself (`AVG 17% MAX 37%
  OVR 0`). `global.usb_audio` (`MASTER|FULL`) is what a computer records over USB: after the MASTER knob, or before
  it. Later firmware moved MONITOR and put USB AUDIO in its old place, so both are found by the label of the knob
  the instrument has. JamesOS 1.0 has no USB AUDIO, and `global.usb_audio` is refused there.
- The filter is the one two-way knob: low-pass below (`LP 20` up to `LP 16K`), `OPEN` in the middle, high-pass
  above (`HP 20` up). Say which side and how far, any of these ways:
  - an amount: `filter.cutoff="LP 50%"` or `filter.lowpass=50%` (0% is just short of open, 100% is closed right
    down); `"HP 50%"` or `filter.highpass=50%` the same on the other side
  - a frequency: `filter.lowpass=800`, `filter.cutoff="HP 1.5K"`
  - `filter.cutoff=open`
  It reads back with all three: `LP 566 (31, low-pass 50%)`. `global.filter.*` works the same way.
- Three things make a track's sound, and each has its own command. Find out which one a request means before
  you answer that something cannot be done.
  - The ENGINE is the synthesis a track plays: `SNARE`, `KICK`, `2 OP FM`, `MODAL`. `jamesos summary` shows it
    after each track's number. `jamesos engine list` shows the 24 a synth track can play, which track plays which, and the
    drum lanes' sounds; `jamesos engine set SNARE --track 2` sets one. Only the engine changes; the track's settings stay.
  - The SOUND BANK is 128 ready-made sounds for tracks 1 to 3 and 9 kits for track 4: `jamesos sounds`, and
    `jamesos sound load NAME --track N`. A sound brings its engine with it and replaces the track's tone, filter,
    envelopes, sends and LFOs; it keeps the patches, glide, sequencer and mix. So load the sound first, then make
    your own changes. The load says which engine the track played before.
  - The SETTINGS are everything `get` and `set` reach.
- A name tells you which list it is from. `SNARE`, `KICK` and `HI HAT` are engines and no sound of the bank plays
  them, so `sound load SNARE` is refused and `engine set SNARE --track N` is the way. The instrument's source
  code writes engines as `PL SNARE`; the screen and these commands leave the `PL` off, and both spellings are
  accepted. A track playing `SNARE` is a synth track playing a snare engine, not the drum kit.
- The drum kit (track 4) has one engine and four lanes. Each lane plays one of three sounds: lane 1 KICK1, KICK2
  or KICK3; lane 2 SNARE, CLAP or RIM; lane 3 OHAT, CHAT or PHAT; lane 4 CYMB, PERC or TOM. `jamesos drums` shows
  which, and `jamesos drums set CLAP TOM` changes them (each name belongs to one lane). A kit from the bank
  changes the character of all of them; it does not change which sound a lane plays.
- Older firmware. Before build 3539, JamesOS has no command for the engine or for a lane's sound. `engine set`
  then sends a MIDI program change on the track's MIDI channel, so that channel must not be OFF
  (`jamesos get global.midi.channel.track1`; the command says so when it is). `drums` still reads the lanes;
  `drums set` is refused and the person changes the lane's sound by hand. The commands tell you which case you
  are in; you do not need to check the build first.
- The instrument does not report which sound of the bank is loaded, only the engine (`2 OP FM`, `WAVETABLE`).
  Keep a note of the sounds you load. "Go back to the sound before" is `jamesos undo N` on that `sound load`.

## Movement: LFOs, patches, SONG A and B

- Each track has two LFOs (`lfo1.*`, `lfo2.*`) with a wave, a rate, a target and a depth. Rates run from very slow
  to 20 Hz; the tempo-locked ones are shown as `16 BARS` down to `1/16`.
- Each track has two patch slots (`patch1.*`, `patch2.*`): a source, a target, an amount and `enable`. A patch does
  nothing until `enable=ON`. Sources include the envelopes, the LFOs, velocity, note, random, and `SONG A` / `SONG B`.
- Modulation adds knob steps: an amount of 32 from a source at full moves the target 32 steps. Into PITCH the
  amount is curved: about 26 is one semitone, 90 an octave, 127 two octaves.
- Depth and amount are shown as a percentage of the knob's travel, so `25%` is 32 steps, not 25. Think in the
  number in brackets.
- An LFO swings both ways: a depth of 20 moves the target 20 steps up and 20 down around where the knob is. A patch
  pushes one way.
- Because the filter knob runs low-pass, open, high-pass, a low-pass filter pushed too far opens and then becomes a
  high-pass. Keep the filter's value plus the largest upward modulation at or below 62 (`LP 16K`). `set` prints
  a note when a filter, LFO or patch change leaves a track over that.
- SONG A and SONG B are set per song block (0 to 127) and reach every track that has a patch from them. To open a
  filter over a section, patch `SONG A` into `FILTER FREQUENCY` and raise A block by block.

## Steps

`jamesos lane read` shows every lane of the playing pattern. `jamesos lane write --track N [--lane N] "..."`
replaces one lane (add `--add` to keep what is there). Notation, steps counted from 1:

```
1:C4            a note on step 1
5:E4+3+7        a chord: E4 with notes 3 and 7 semitones above (up to three extra notes)
9:G4/90/2       velocity 90, two steps long (velocity then length, both optional; length may be 0.5)
13:C5~50%       plays half the time
13:C5~1:2       plays on pass 1 of every 2
16:D4@3         nudged later by 3 (negative is earlier)
1:x 5:x! 9:x/80~FILL     drums: x is the sound as it is, ! an accent; FILL steps play only in a block's fill bars
```

A step holds one note (or chord) on a synth track and one hit on a drum lane. Writing to a step that already has
something replaces it, with or without `--add`; the command says which steps it replaced.

What you read back can be spelled differently from what you wrote: flats come back as sharps (`Bb2` as `A#2`), and
a velocity of 100 or a length of one step is left out because it is the default.

Conditions: a percentage, `FIRST`, `REPEATS`, `FILL`, `NOFILL`, `AFTERHIT`, `AFTERMISS`, `NEIGHBOR`, `ALONE`,
`1:2` to `8:8`. In a song, passes are counted from the start of each block.

Without `--pattern`, `lane read` and `lane write` work on the playing pattern. `--pattern N` reads or writes
pattern N instead while another one plays: nothing is selected and what is heard does not change.
`jamesos summary --pattern N` shows that pattern's steps. A write to a pattern that was never used makes it, with no
other steps and the playing pattern's track lengths. This needs firmware that has the feature (the command works it
out); on other firmware `--pattern` works only while the transport is stopped, by selecting the pattern, doing the
work and selecting the first one back, and is refused while it plays. `jamesos pattern N` selects a pattern, which
changes what plays. A track's length and speed are the settings `seq.length` and `seq.division`; they belong to
the playing pattern and cannot be set in another one.

## Songs

`jamesos song read` prints the arrangement; `jamesos song write "..."` replaces it:

```
1x4/DRUMS  1x8/fill1/A64  2x8/T3  3x16/SYNTHS+D2/fill4/A100/B127
```

Each block is PATTERNxBARS, then options after slashes: who is muted (`DRUMS`, `SYNTHS`, `ALL`, or a list such as
`T1+D2`), `fill1` / `fill2` / `fill4` (the last 1, 2 or 4 bars play FILL steps and rest NOFILL steps), `A` and `B`
values. Endings and turnarounds are written with FILL steps plus a block's fill bars. A fill covers the block's
last bars of song time: if the drum pattern is one bar long and the block has `fill1`, the FILL steps play once, in
the last bar. `jamesos play --block N` starts the song at a block; `jamesos play` starts it at the beginning;
`jamesos stop` stops; notes and effect tails ring on after a stop, and `jamesos silence` ends them. The song stops at its end unless it was written with `--loop-at-end`.

To change one block and leave the rest alone, use `jamesos block N`:

```
jamesos block 3                      # read it: block 3 of 5 (bars 13-20): 2x8/T3
jamesos block 3 mute=DRUMS A=64      # only those two things change
jamesos block 3 mute=none fill=2     # clear the mutes, fill the last 2 bars
jamesos block 3 pattern=4 bars=8     # or the whole block at once: jamesos block 3 4x8/fill2
```

Blocks are numbered from 1 in song order. A block's mutes, fill, A and B can be changed while the song plays. Its
pattern and bar count cannot, and neither can `song write`: stop first.

## Limits worth knowing

- A project has room for roughly 250 to 350 steps in all; chords and conditions take more room. Past that a save
  is refused with STORE FULL.
- A muted drum lane still uses processing time. To lighten a busy pattern, remove the lane's steps.
- `jamesos undo` remembers the last 30 changing commands for each instrument. Undoing a lane puts the steps back in the
  pattern they came from, playing or not. Undoing a `sound load` puts back the engine and the settings the load replaced, and leaves the
  settings a load does not touch as they are now. Undoing an `engine set` or a `drums set` puts back the engine or the lanes' sounds. A kit change is undone by its settings only; load the kit again
  by name if needed.
- A snapshot holds every setting, the playing pattern's steps, the song and the mutes. It does not hold the other
  patterns' steps. `jamesos snapshot restore FILE` puts all of it back, replacing everything done since;
  `--track N` puts back only that track's sound and settings.

## When something is refused

- `busy`: the person's hands are on the instrument (a step is held, or the SAVE menu is open). Wait and try again.
- `the unit is busy, so it will not list its saved projects` (or `read a saved project`): the instrument reads its
  saved projects only while nothing sounds. A held or latched note, HOLD, or a delay or reverb that does not die
  away keeps them shut. `jamesos silence` ends every note and effect tail; it needs the sequencer stopped
  (`jamesos stop`), changes nothing in the project and saves nothing. It cuts what the person hears, so say that
  you are about to do it, then run the read again. On firmware without the command it says so: then the person
  lets the sound die away and switches HOLD off by hand.
- `not allowed` on `play --block`: the song is in pattern mode (`busy`: it is already playing). On `song write`: the song text
  breaks a rule (patterns 1 to 11, bars 1 to 16).
- `no unit found`: nothing is connected. `several units`: name one with `--device` or set `JAMESOS_DEVICE`.
- `the unit did not answer`: the instrument's firmware may not have the control protocol; `jamesos live` shows
  what it reports.
