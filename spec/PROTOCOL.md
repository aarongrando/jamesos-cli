# JamesOS Control Protocol, version 1

Status: **version 1 as built.** This document describes what JamesOS firmware answers (source
`firmware/src/instrument_jcp.h`) and the same code in the WebAssembly build of the firmware. Every byte layout here
was read from that source. Where this document and the firmware disagree, the firmware is wrong or this document is out
of date; either way, report it.

**Speed additions:** no lost requests (2.3), kept and streamed replies (2.4), PING counters (7.1),
KNOB_GET_MANY / KNOB_SET_MANY (6.4), STEPS_SPARSE (7.3) and SESSION_READ (7.7). Each is announced by a
capability bit (5.2); a client checks the bit and otherwise falls back to the older commands, since another
firmware may implement less.

**Steps of any pattern, capability bit 24:** STEPS_READ, STEPS_WRITE and STEPS_SPARSE take a pattern
number, and PATTERN_INFO describes one pattern (7.3, 7.4), so a client can read and change a pattern while another
plays. JamesOS 1.0 and its WebAssembly build have it. A client checks the bit and
otherwise selects the pattern (7.4).

The design for the next version (stable parameter numbers from a registry, DESCRIBE/GET/SET, change events,
several clients, live chords) is not published yet. Nothing in it is promised by version 1.

The JamesOS Control Protocol (JCP) lets a program read and change a JamesOS instrument's sounds, steps,
patterns and arrangement while it plays: the `jamesos` CLI, scripts, agents. The reference client
is `packages/core/src/jcp.js` (class `Jcp`); its method names are given with each command.

## 1. Principles as built

1. **Through the code behind the controls.** A setting is read and changed by putting the page, screen, track and lane
   in place, reading or turning the knob with the code its own knob uses, and putting the screen back. Limits, side effects
   and refusals are the knob's. Steps use the same step functions as the pads.
2. **The screen does not move.** A remote change leaves the page, screen, selected track, lane and cursor where
   the player left them; only PANEL (0x42) moves them, on purpose.
3. **The player wins.** Changes are refused while a step is held or edited by hand, or the SAVE menu is open.
4. **Never blocks the instrument.** The instrument answers only when its USB send queue has room. A reply that
   does not fit is not sent; the client asks again.
5. **Notes stay MIDI.** Notes, program changes and clock are ordinary MIDI and are not part of JCP.
6. **Flash only through the SAVE menu's code.** Version 1 writes flash in exactly two commands, PROJECT_LOAD and
   PROJECT_SAVE, which run the SAVE menu's own load and save of a slot with all
   its checks. Nothing in JCP installs firmware, deletes, or reaches diagnostics.
7. **Undo belongs to the client.** KNOB_SET replies give the value before and after; a client that wants undo
   keeps its own history.

## 2. Transport and framing

### 2.1 Transport

USB-MIDI SysEx on the instrument's USB MIDI port. Port names depend on the product and the host (the FM-1 is
`FM-1 JamesOS` on macOS). A client identifies the instrument by the HELLO reply, not by the port name. DIN MIDI
does not carry JCP.

### 2.2 Frame

```
F0  7D 4A 43  <packed message>  F7
```

`7D` is the MIDI Association's ID for non-commercial use such as research, which is what JCP is: an open
experiment in controlling an instrument while it is played. `4A 43` ("JC") marks JCP, because `7D` is shared with
other projects. A client checks all three.
The packed message is the decoded message packed 8-to-7, least significant bit first: bytes are fed into a bit
accumulator in order and seven bits at a time come out, low bits first, the last group padded with zeros.

Decoded message:

| Offset | Size | Field |
| --- | --- | --- |
| 0 | 1 | Version: 1 |
| 1 | 1 | Bits 0-1 kind: 0 request, 1 reply, 2 notice. Bits 2-7 client number |
| 2 | 1 | Sequence number: chosen by the client, echoed in the reply. Notices count on their own |
| 3 | 1 | Command |
| 4 | 2 | Body length n, little-endian |
| 6 | n | Body |
| 6+n | 1 | Check: bitwise NOT of the 8-bit sum of bytes 0 to 5+n |

Numbers are little-endian; s32 is a signed 32-bit two's-complement number; "z" is a zero-ended ASCII string.
Every body byte is 0..255: a client must never put a larger number in a body byte (it corrupts the packing).

The instrument ignores, without an answer: a frame whose version is not 1, whose kind is not 0, whose body is
longer than 505 bytes, whose length does not match, or whose check fails. Packing may leave one spare byte at
the end; it is ignored.

### 2.3 Sizes and pacing

| Direction | Largest body | Why |
| --- | --- | --- |
| Client to instrument | 505 bytes | The instrument's receive buffer |
| Instrument to client | 120 bytes | The USB SysEx send queue |

The instrument holds one received frame at a time and answers each before taking the next. A frame that
arrives while another is waiting is dropped, and a MIDI channel message in the middle of a frame aborts it.
So a client sends one request, waits for its reply, and only then sends the next. The instrument does not
remember replies: a repeated request is acted on again, so a client repeats only requests that are safe to
repeat (all of version 1's are: they set absolute values).

A request is answered in about 1.5 ms (median, on an FM-1). A request is decoded and its buffer released
**before** it is handled, so a client's next request is never dropped for want of a buffer, and the updater
leaves a JCP frame that arrives in the middle of a pass for JCP. A client waits about 40 ms for a reply and then
sends the same request again (the reference client tries eight times); project slots wait up to 12 s.

### 2.4 Kept and streamed replies

- **Kept replies.** When the USB send queue has no room for a reply, the instrument keeps it and sends it as
  soon as room comes (up to 200 ms; after that it counts it as lost, PING bytes 7-8). Nothing else uses the send
  buffer while a reply is kept.
- **Streamed replies.** STEPS_SPARSE answers with several replies under the request's sequence number and
  command. Each part's body says whether more follow and its part number from 0; the instrument sends the next
  part when the queue has room for the largest reply. A new request, or an updater frame, ends a stream. A client
  that misses a part asks again from the last entry it kept (each entry carries its place). Every part is sent, about 1.5 ms
  apart on an FM-1.

## 3. Sessions

Version 1 has no session state that a request depends on: every command is answered with or without a HELLO
first. HELLO matters for two things: it tells the client the instrument's product, limits and capabilities, and
its flag bit 1 switches on notices (section 9).

The instrument gives every client number 1 and echoes the client bits of the request in its reply; it does not
enforce controllers, readers, or timeouts, and it keeps no "remote" mark. Two programs on one port both receive
every reply; each recognises its own by sequence number and command. Running two writing programs at once is
not supported.

## 4. Result codes

Every reply body starts with a result byte.

| Code | Name | Used for |
| --- | --- | --- |
| 0 | OK | Done |
| 1 | UNKNOWN_COMMAND | The command is not answered by this instrument |
| 2 | BAD_LENGTH | Body length wrong for the command |
| 3 | BAD_ARGUMENT | A field out of range: track, lane, page, screen, knob, step, count, pattern, block, slot, name character, an invalid chord |
| 4..5 | (reserved) | NO_SESSION, NOT_CONTROLLER: not used in version 1 |
| 6 | BUSY | A step is held or edited by hand, the SAVE menu is open, or the change could not be made safely now (retry). SILENCE that could not end the sound now. Steps of a pattern that is not playing (7.3): a pattern switch is queued or under way, or a project is being loaded or saved |
| 7 | PLAYER_ACTIVE | PROJECT_LOAD / PROJECT_SAVE / SILENCE while the transport runs |
| 8 | NOT_ALLOWED | KNOB_SET could not reach the asked value (reply still gives the kept value); TRANSPORT while external clock is on, or a song start in PATTERN mode; a SONG_WRITE record that breaks a rule; a project load or save the SAVE menu refused (with its message) |
| 9 | NOT_AVAILABLE | The addressed knob has no setting for this track now (KNOB_GET/SET); MODES for a switch this product lacks; reading the steps of a pattern that was never used |
| 10 | UNSUPPORTED | TRANSPORT with a block on an instrument without the arranger |
| 11 | FULL | PATTERN_SELECT: the pattern store cannot take the pattern being left. STEPS_WRITE to a pattern that is not playing: the store cannot take the changed pattern, and nothing changed |

## 5. HELLO, limits and capabilities

### 5.1 HELLO (0x01) — `hello(name, {notices})`

Request: token (u16, any value), lowest version (1), highest version (1), flags (bit 0: wants control, ignored
in version 1; bit 1: send notices), client name (z, up to 24 characters).

Reply after the result byte:

| Offset in body | Field |
| --- | --- |
| 1-2 | The token |
| 3 | Client number (always 1) |
| 4 | Version chosen (1) |
| 5 | Product: 1 FM-1, 2 SMK-37 Pro |
| 6-7 | Session format version (22) |
| 8-11 | Capabilities (5.2) |
| 12-15 | Registry hash: 0 (no registry in version 1) |
| 16 | Tracks (4) |
| 17 | Synth tracks (3) |
| 18 | Drum lanes (4) |
| 19 | Steps per track (64) |
| 20 | Patterns (11; 1 on an instrument without patterns) |
| 21 | Arrangement blocks (64) |
| 22 | Arrangement loops (4) |
| 23 | LFOs per track (2) |
| 24 | PATCH slots per track (2) |
| 25 | 0 (reserved) |
| 26 | Clients (1) |
| 27-28 | Largest request body (505) |
| 29 | Largest reply body (120) |
| 30 | Firmware identity (z): `FM-1_<build>` on an instrument, `HOST` on the WebAssembly and host builds |

### 5.2 Capability bits

| Bit | Value | Meaning in version 1 |
| --- | --- | --- |
| 0 | 0x1 | Settings by menu position: KNOB_GET, KNOB_SET, TITLE |
| 2 | 0x4 | Steps: STEPS_READ, STEPS_WRITE |
| 3 | 0x8 | Patterns: PATTERN_SELECT, PATTERN_INFO |
| 4 | 0x10 | Arrangement: SONG_READ, SONG_WRITE |
| 5 | 0x20 | Transport |
| 8 | 0x100 | SESSION_READ (7.7) |
| 12 | 0x1000 | Chord steps: a synth step holds up to three extra notes (8.1) |
| 13 | 0x2000 | STATE carries step positions, lane, hands-on and tempo; PANEL |
| 14 | 0x4000 | SOUND_NAME, SOUND_LOAD |
| 15 | 0x8000 | MIXER |
| 16 | 0x10000 | Notices |
| 17 | 0x20000 | MODES |
| 18 | 0x40000 | TRANSPORT can start the song at a block |
| 19 | 0x80000 | BLOCK_READ, BLOCK_WRITE |
| 20 | 0x100000 | PROJECT_INFO, PROJECT_LOAD, PROJECT_SAVE |
| 21 | 0x200000 | KNOB_GET_MANY, KNOB_SET_MANY (6.4) |
| 22 | 0x400000 | STEPS_SPARSE, streamed (7.3, 2.4) |
| 23 | 0x800000 | PING carries the dropped-request and lost-reply counters (7.1) |
| 24 | 0x1000000 | Steps of any pattern: the pattern byte of STEPS_READ, STEPS_WRITE and STEPS_SPARSE, and PATTERN_INFO with a pattern (7.3, 7.4). |
| 25 | 0x2000000 | ENGINE, ENGINE_SET, DRUM_VOICE, DRUM_VOICE_SET (7.2) |
| 26 | 0x4000000 | SILENCE (7.6) |
| 28..31 | | Never used by JamesOS: another firmware's own meanings (15.2) |

JamesOS 1.0 answers 0x3FFF13D (bits 0, 2 to 5, 8 and 12 to 25); its first build, 3536, answers without bit 25. JamesOS 1.0 does not set bit 26. A client checks the bit it needs; another firmware may set fewer. The WebAssembly build also sets bit 20 and answers PROJECT_INFO, but has no saved
projects: PROJECT_LOAD answers NOT_ALLOWED.

## 6. Settings by menu position

### 6.1 Addresses

A setting is addressed as it appears on the screen: **track, lane, page, screen, knob**, one byte each.

- **track**: 0..2 the synth tracks (the instrument's tracks 1 to 3), 3 the drum kit.
- **lane**: 0..3, the drum lane on track 3 (0 for synth tracks). The four lanes share one kit sound, so most kit
  pages answer the same on every lane; the lane matters for the step knobs (SEQ screen 0) and RETRIGGER.
- **page**: the firmware's page numbers:

| Page | Name in the client (`PAGE`) | On the instrument | Reachable by KNOB_GET/SET |
| --- | --- | --- | --- |
| 0 | HOME | the sound: tone, filter, MOD DEPTHS, voice | yes |
| 1 | ENV | amp envelope, mod envelope, MOD SET | yes |
| 2 | FX | sends, drive, modulation effect, delay, reverb | yes |
| 3 | MIX | mixer, global filter, tempo, pan, compressor, heat, MIDI | yes |
| 4 | SEQ | step knobs (screen 0), track length and speed (screen 1) | yes |
| 5 | ARP | arpeggiator (synths), RETRIGGER (kit) | yes |
| 6 | BROWSER | the sound browser | **no** (it loads sounds as it moves): use SOUND_LOAD |
| 7 | LFO | LFO 1, LFO 2, GLOBAL LFO | yes |
| 8 | PATCH | PATCH 1, PATCH 2, (screen 2 is not a screen), KIT LEVEL | yes, except screen 2 |
| 9 | PUNCH | punch-in effects | yes |
| 10 | (arranger) | ARRANGE and BLOCK | **no**: use the song and block commands. PANEL can show it |

- **screen**: 0 up to the page's screen count (TITLE gives it; it can depend on the track).
- **knob**: 0..3, the four knobs under the screen.

Some settings are shared by all tracks and answer the same whatever track is addressed: on the FM-1, every MIX
screen, FX screen 3 (the delay: one shared delay), FX screen 4 (reverb), LFO screen 2 (global LFO), PATCH screen
3 (kit levels) and PUNCH. The rest belong to the addressed track.

**Positions are not stable names.** Version 1 promises the page numbers above for its lifetime, but a firmware
release may move a setting to another screen or knob, and a choice knob's values are positions in its list as
shown, which differ between tracks (the kit's modulation target list is shorter and numbered differently from a
synth track's). A client reads the label (KNOB_GET) before it relies on a position, and keeps choices as text.
Stable parameter names are the main purpose of version 2.

### 6.2 Values

A value is an s32 in the knob's own units, between the knob's low and high (KNOB_GET gives both; ranges like
-127..127, 0..127, 1..1024, 60..240 occur). A choice knob's value is the position in its list. Every reply also
gives the text the screen shows (`LP 1.5K`, `1/4`, `HALL`, `240`), which is what a client should show and reason
with: the curve from value to Hz, ms or dB may change between releases.

### 6.3 Commands

| Cmd | Name | Request | Reply after the result | Client |
| --- | --- | --- | --- | --- |
| 0x70 | KNOB_GET | track, lane, page, screen, knob | value s32, low s32, high s32, is-choice (0/1), label z, text z | `knobGet()`; null on NOT_AVAILABLE |
| 0x71 | KNOB_SET | track, lane, page, screen, knob, value s32 | value before s32, value kept s32, text z | `knobSet()` |
| 0x72 | TITLE | track, page, screen | title z, screen count | `title()` |

KNOB_SET first limits the value to low..high (asking 300 for a 60..240 tempo keeps 240 and answers OK), then
turns the knob by the difference. If the knob cannot reach the value (a knob whose turns skip values), the
reply is NOT_ALLOWED with the value kept. The reply always carries before, kept and text when the address was
valid. NOT_AVAILABLE (a knob without a setting for this track, such as HOME screen 3 on the kit) and BAD_ARGUMENT
(an address that does not exist) carry nothing more. KNOB_GET/SET and TITLE answer BUSY while the player's hands
are on a step or the SAVE menu is open.

### 6.4 Many knobs in one exchange (capability 0x200000)

| Cmd | Name | Request | Reply after the result | Client |
| --- | --- | --- | --- | --- |
| 0x75 | KNOB_GET_MANY | flags (bit 0: with text), count 1..255, then count addresses of 5 bytes (6.1) | answered count, then per item: result, and when the knob answered, value s32 and with text the screen text z (up to 24 characters) | `knobGetMany(addresses, {text})` |
| 0x76 | KNOB_SET_MANY | flags (bit 0: with text), count, then count items: address (5 bytes) and value s32 | answered count, then per item: result, and when the knob answered, value kept s32 and with text the text z | `knobSetMany(items, {text})` |

Items are answered, and for KNOB_SET_MANY applied, in order while the largest possible item still fits the 120-byte
reply: about 23 without text, 3 to 10 with text. The answered count tells the client which items were applied;
it sends the rest again. Each item has its own result exactly as KNOB_GET/KNOB_SET would give it (BAD_ARGUMENT for
an address that does not exist, NOT_AVAILABLE for a knob with no setting for that track, NOT_ALLOWED with the kept
value when the knob could not reach the value); one failing item does not stop the others. The whole request
answers BUSY while a step is held or edited by hand or the SAVE menu is open. The screen does not move.

## 7. Commands

All requests and replies below; replies are listed after the result byte.

### 7.1 Session and state

| Cmd | Name | Request | Reply | Client |
| --- | --- | --- | --- | --- |
| 0x01 | HELLO | 5.1 | 5.1 | `hello()` |
| 0x03 | PING | none | playing, change counter u16 (moves whenever a setting, a step, the tempo, the transport or the arrangement changes), 1; from capability 0x800000 also requests dropped because the receive buffer was full u16, replies lost u16 (both since start-up) | `ping()` |
| 0x41 | STATE | none | 19 bytes, below | `state()` |
| 0x42 | PANEL | track, lane, page (0..10), screen | none. Shows that page on the instrument's screen (the one command that moves the screen) | `panel()` |

STATE reply, bytes after the result:

| Byte | Field |
| --- | --- |
| 1 | Playing |
| 2 | Recording |
| 3 | Cursor step on the instrument |
| 4 | Active pattern |
| 5 | Queued pattern, 255 none |
| 6 | Song position: the block playing |
| 7 | Selected track |
| 8 | Page shown |
| 9 | Screen shown |
| 10 | External MIDI clock running |
| 11 | The song (SONG mode) is driving the transport |
| 12-15 | Step position of tracks 1 to 4 (capability 0x2000) |
| 16 | Lane shown |
| 17 | Hands on: a step is held or edited by hand, or the SAVE menu is open |
| 18-19 | Tempo, BPM u16 |

### 7.2 Sounds, mixer, modes

| Cmd | Name | Request | Reply | Client |
| --- | --- | --- | --- | --- |
| 0x73 | SOUND_NAME | track, number | count of sounds for that track, name z, group z (`KITS` on track 3) | `soundName()` |
| 0x74 | SOUND_LOAD | track, number | none | `soundLoad()` |
| 0x45 | ENGINE | track; or track, place | place, engines in the track's list, MIDI program, place of the track's engine now, name z | `engine(track, place?)` (capability 0x2000000) |
| 0x46 | ENGINE_SET | track, place | as ENGINE, for the engine set | `engineSet(track, place)` |
| 0x47 | DRUM_VOICE | lane 0..3; or lane, choice 0..2 | choice, choices (3), the lane's choice now, name z | `drumVoice(lane, choice?)` (capability 0x2000000) |
| 0x48 | DRUM_VOICE_SET | lane, choice | as DRUM_VOICE, for the choice set | `drumVoiceSet(lane, choice)` |
| 0x43 | MIXER | none (read), or 4 bytes to set: track mutes, track solos, drum mutes, drum solos (one bit per track 0..3 or lane 0..3) | the four bytes as they now are | `mix(set?)` |
| 0x44 | MODES | none (read), or what (0 polyphony, 1 Chord mode), track, on (0/1) | polyphony on (a bit per synth track), tracks that have the polyphony switch (a bit each), Chord mode (0 off, 1 on, 2 the product has none) | `modes(set?)` |

The bank holds 128 synth sounds and 9 kits. SOUND_LOAD does what choosing the sound in the browser
does; it replaces the track's tone, filter, envelopes, sends and LFOs and keeps the rest (PATCH slots, glide,
the track's drive and modulation-effect settings, sequencer, arpeggiator, mixer). MIXER sets the instrument's mutes
and solos, not an arrangement block's (7.5). MODES polyphony is what OCT- + PLAY does on HOME; Chord mode exists
on the SMK-37 Pro only.

**Engine, sound and settings are three things.** A track's *engine* is the synthesis it plays (`SNARE`,
`2 OP FM`, `PLAITS KIT`). A *sound* of the bank is an engine together with a tone, filter, envelopes, sends and
LFOs. SOUND_LOAD sets all of those; ENGINE_SET sets the engine and nothing else, as the instrument's own engine
control does. Each track has a list of the engines it takes: a synth track the 24 synthesis engines, the drum
track its one kit engine. ENGINE with only a track answers for the engine the track plays now; with a place
(0-based) it answers for that place of the list, so a client reads the whole list with `count` requests. Its
name is the text the HOME page writes. `MIDI program` is the number a MIDI program change on the track's channel
carries to select the same engine (52 to 75 for the synth engines of JamesOS); a client uses that on firmware
without this capability, where the track's MIDI channel must then not be OFF. Three engines (`KICK`, `SNARE`,
`HI HAT`) are played by no sound of the bank, so ENGINE_SET or a program change is the only way to them.

Each of the kit's four lanes plays one of three sounds: lane 0 `KICK1`, `KICK2`, `KICK3`; lane 1 `SNARE`,
`CLAP`, `RIM`; lane 2 `OHAT`, `CHAT`, `PHAT`; lane 3 `CYMB`, `PERC`, `TOM`. DRUM_VOICE reads a lane's choice
and the name of any choice; DRUM_VOICE_SET sets it. A kit of the bank (SOUND_LOAD on the drum track) does not
change the choices. Without the capability a lane's sound can still be read: KNOB_GET on the kit level screen
(track 3, PATCH page, screen 3, knob = lane) carries it as the knob's label.

ENGINE_SET and DRUM_VOICE_SET answer BUSY while a hand is on a step or the SAVE menu is open (DRUM_VOICE_SET also
while a step's retrigger is being edited), BAD_ARGUMENT for a place or choice outside the list, and are not told
back as notices. A place outside the list answers BAD_ARGUMENT to ENGINE as well.

### 7.3 Steps

| Cmd | Name | Request | Reply | Client |
| --- | --- | --- | --- | --- |
| 0x30 | STEPS_READ | track, lane (0 for synths), first step 0..63, count 1..11; with capability 0x1000000 optionally a fifth byte, the pattern 0..10 (255 = the playing one) | count, then count step records (8.1) | `stepsRead(t, lane, total, pattern?)` |
| 0x31 | STEPS_WRITE | track, lane, first step, count 1..50, then count records; with capability 0x1000000 optionally one more byte after the last record, the pattern 0..10 (255 = the playing one) | count, then one result byte per step | `stepsWrite(t, lane, first, steps, pattern?)` |
| 0x36 | STEPS_SPARSE | pattern (255 = the playing one; 0..10 with capability 0x1000000, without it another pattern answers BAD_ARGUMENT), lane mask (bit 0..2 tracks 1..3, bit 3..6 drum lanes 1..4), first lane 0..6, first step 0..63 | streamed (2.4): per part, flags (bit 0: more parts follow), part number, then entries of lane (0..6), step, and the 10-byte step record (8.1), nine to a part; only steps that are on, in lane then step order | `stepsSparse(lanes, pattern?)` (capability 0x400000) |

Without a pattern byte, steps are read from and written to **the pattern that is playing**, or when stopped the
one selected, as the instrument does. STEPS_WRITE answers BUSY as a whole while the player's hands are on a step;
otherwise each step has its own result, so one bad step does not stop the others.

**Steps of a pattern that is not playing (capability 0x1000000).** The other patterns are kept compressed in the
instrument's pattern store. With a pattern byte the instrument decodes that pattern, reads or changes the steps
there, and for a change stores it again. The playing pattern is not touched and goes on playing; nothing is
selected and the screen does not move. Naming the playing pattern by its number is the same as leaving the byte
out. Firmware without the capability answers BAD_LENGTH to the longer STEPS_READ and STEPS_WRITE and
BAD_ARGUMENT to another pattern in STEPS_SPARSE; there a client selects the pattern (7.4), which changes what
plays.

- **BUSY** while a pattern switch is queued or under way (from the instrument, PATTERN_SELECT, a chain or the song's
  next block: it lasts until the bar line; while such a switch waits, the pattern that is still playing also
  answers BUSY when named by its number), while a project load or save holds the store, after a pattern-clock
  fault until the instrument has reset it, and for a write while a hand is on a step or the SAVE menu is open.
  A client asks again. A STEPS_SPARSE stream that a switch overtakes ends with a part whose result is BUSY.
- **NOT_AVAILABLE** for reading a pattern that was never used (PATTERN_INFO's used bits tell).
- **A write makes a pattern that was never used**, when at least one of its steps is taken: no other steps, and
  the track lengths and speeds of the pattern playing at that moment. (Selecting an unused pattern by hand
  makes it a copy of the one being left; a write does not copy.)
- **FULL** when the pattern store cannot take the changed pattern: the reply is the result byte alone and the
  pattern is as it was. A write to a pattern that is not playing may fill the store only up to its size less the
  room a later pattern switch needs (PATTERN_INFO with a pattern gives both numbers; 4,097 of 8,432 bytes on the
  FM-1 and the SMK-37 Pro). A write that does not make the stored pattern larger is always taken. The store can
  already be fuller than that by hand; then only such writes are taken.
- Step results are the ones of the playing pattern: the same request gives the same pattern either way.
- Track lengths and speeds of a stored pattern cannot be set (they are the SEQ settings of the playing pattern);
  PATTERN_INFO reads them. Notices (9) tell only of the playing pattern's steps.
- Cost: each request decodes the pattern, and a write also encodes it (about 4 KB each way), so read a whole
  pattern with one STEPS_SPARSE and write a lane with one STEPS_WRITE. On an FM-1,
  while playing: a STEPS_READ of 11 steps answers in 6.6 ms against 2.9 ms for the playing pattern, a
  STEPS_WRITE in about 28 ms (35 ms at most), a whole pattern of 97 steps by STEPS_SPARSE in 62 ms. On an
  SMK-37 Pro the same while stopped; while playing about 21 ms for the read and 64 ms (98 ms at most) for the
  write. A client waits at least 200 ms for a stored write's reply before asking again. The audio load does not
  change while a client reads or writes stored patterns.

### 7.4 Patterns and transport

| Cmd | Name | Request | Reply | Client |
| --- | --- | --- | --- | --- |
| 0x33 | PATTERN_SELECT | pattern 0..10 | none; FULL if the store cannot take the pattern being left | `patternSelect()` |
| 0x34 | PATTERN_INFO | none; or with capability 0x1000000 a pattern 0..10 | active, queued (255 none), used u16 (a bit per pattern); with a pattern, also: used (0 or 1), four track lengths in steps, four track speeds (the SEQ speed setting's number), bytes in the pattern store u16, the most a stored write may bring it to u16 (18 bytes in all; lengths and speeds are 0 for a pattern never used) | `patternInfo(pattern?)` |
| 0x40 | TRANSPORT | 0 stop, 1 start; or 1, block (start the song at that block, capability 0x40000) | none | `transport(start, block?)` |

PATTERN_SELECT does what a pattern key does; PATTERN_INFO shows the active and queued pattern. With a pattern
it also describes that one (BUSY while a switch is queued, as for its steps; firmware without the capability
ignores the byte and sends the five-byte reply). While a song
plays it still answers OK, but the song chooses the patterns: a client should not select then.
TRANSPORT answers NOT_ALLOWED while the instrument follows external MIDI clock. A start at a
block needs SONG mode (else NOT_ALLOWED) and a stopped transport (else BUSY); the instrument selects that block's
pattern and then starts, so `playing` turns true a moment later. Plain start (1) in SONG mode starts the song at
block 0, as the PLAY button does. There is no "continue".

### 7.5 Arrangement

| Cmd | Name | Request | Reply | Client |
| --- | --- | --- | --- | --- |
| 0x38 | SONG_READ | none | the 80-byte arrangement record (8.3) | `songRead()` |
| 0x39 | SONG_WRITE | the 80-byte record | none; NOT_ALLOWED if the record breaks a rule; BUSY while the song drives the transport | `songWrite()` |
| 0x3A | BLOCK_READ | first block | count (up to 16), then 4 bytes per block: mute, fill, SONG A, SONG B (8.4) | `blocksRead()` (reads all) |
| 0x3B | BLOCK_WRITE | block, mute, fill, SONG A, SONG B | none | `blockWrite(i, {...})` |

SONG_WRITE keeps each block's settings by its position. BLOCK_WRITE is allowed while the song plays; a change to
the playing block applies at once, others when the block next starts.

### 7.6 Project slots (capability 0x100000)

| Cmd | Name | Request | Reply | Client |
| --- | --- | --- | --- | --- |
| 0x50 | PROJECT_INFO | none | loaded slot + 1 (0 none), slot count (12) | `projectInfo()` |
| 0x51 | PROJECT_LOAD | slot 0..11 | loaded slot + 1, then the SAVE menu's message z (empty on success) | `projectLoad()` |
| 0x52 | PROJECT_SAVE | slot 0..11, plus 0x40 to replace a slot whose data cannot be read; then a name of 0..12 characters from space, A-Z, 0-9, `-`, `_` | as PROJECT_LOAD | `projectSave(slot, name?, { replace })` |
| 0x53 | SILENCE | none | none | `silence()` (capability 0x4000000) |

These run the SAVE menu's own load and save, with its checks. The transport must be stopped (else
PLAYER_ACTIVE). Polyphony is left and sounding notes and effect tails are silenced first, as the SAVE button
does (BUSY if that cannot be done now). PROJECT_LOAD replaces the live project, so unsaved edits are lost, and it
writes the working copy to flash. PROJECT_SAVE overwrites the slot; without a name it keeps the slot's name, or
`SLOT nn` for an empty slot. A slot that holds data the firmware cannot read (the menu shows `USED DATA` or
`OLD FORMAT`) is not saved over by a plain request: it answers NOT_ALLOWED with those words, as the menu asks
OVERWRITE? first. Adding 0x40 to the slot byte replaces it. A refusal answers NOT_ALLOWED with the menu's words (`STORE LOCKED`, `NO PROJECT`,
`STORE FULL`, ...). Each takes seconds: a client waits up to 12 s for the reply and may repeat the request, which
loads or saves the same thing again.

**SILENCE** ends every note and effect tail on a stopped instrument, as the SAVE button does before it acts: held,
latched and stuck notes, HOLD and the arpeggiator's keys, delay and reverb tails. Polyphony is left first, as for a
load or a save, and comes back on its own where its conditions still hold. It writes nothing to flash and changes
nothing in the project. The instrument opens its project store only while nothing sounds, so the saved-project
list and a project read (11, gap 4) are refused while a note is held or a tail does not die away; SILENCE is how a
client ends that without a hand on the instrument. It answers BAD_LENGTH to a body, BUSY while a step is held or
edited by hand or the SAVE menu is open, or when the sound could not be ended now (ask again), and PLAYER_ACTIVE
while the transport runs: a client stops the transport first. Repeating it is safe. A client checks the capability
bit before it sends the command; firmware without it answers UNKNOWN_COMMAND.

### 7.7 Session record (capability 0x100)

| Cmd | Name | Request | Reply after the result | Client |
| --- | --- | --- | --- | --- |
| 0x60 | SESSION_READ | offset u16, count 1..112 | session format u16, total length u16, count, then count bytes | `sessionRead()` |

The session record is everything SAVE keeps about the live project (3,584 bytes in session format 22: 32 parts).
Offset 0 takes a fresh copy; later offsets read that copy, so a client reads from 0 upward. Decode it with the
session codec (`packages/core`, `loadCodecs()`), which names every field. BUSY while a project transfer holds
the buffer.

## 8. Records

### 8.1 Step record (10 bytes)

| Byte | Synth track | Drum lane |
| --- | --- | --- |
| 0 | bit 0 on, bit 1 tie | bit 0 hit, bit 2 accent |
| 1 | Note 0..127 | Tune: 36..84, 60 = as sampled (larger values are kept at 84). The drum voice is the lane, not the note |
| 2 | Velocity 1..127 (0 is written as 100) | Velocity |
| 3-4 | Length in 1/16 of a step, 1..1024 (0 is written as 16, one step) | Length 0..1024, 0 = the sound's own tail |
| 5 | Condition (8.2), 0..144 | Condition |
| 6 | Timing offset, signed, in 1/128 notes; limited as it is by hand, so it never moves a step past its neighbours (for example +60 is kept as +7 on a 1/16 track) | Timing offset |
| 7 | Chord note 1: semitones above byte 1, 1..31, or 0 | Retrig: bits 0-2 extra hits 0..7, bits 3-5 spacing (1/128 note shifted left by 0..7) |
| 8 | Chord note 2 | 0 |
| 9 | Chord note 3 | 0 |

Writing a step with bit 0 clear clears it. Chord notes must be rising and form a chord the firmware accepts, else
BAD_ARGUMENT; a step with chord notes sounds them together when the track's polyphony is on. Reading returns the
values kept.

### 8.2 Conditions

| Value | Meaning |
| --- | --- |
| 0 | Always |
| 1..100 | Probability in percent |
| 101 / 102 | First pass / repeats (not the first pass) |
| 103 / 104 | After hit / after miss (the previous conditional step's result) |
| 105 / 106 | Neighbour / alone |
| 107 / 108 | Fill / no fill |
| 109..144 | A:B, value = 109 + B(B-1)/2 + (A-1), for B = 1..8, A = 1..B |

Pass counts start again at every pattern switch, so in an arrangement A:B means pass A of every B within the
block.

### 8.3 Arrangement record (80 bytes)

| Byte | Field |
| --- | --- |
| 0 | Block count 0..64 |
| 1 | bit 0 SONG mode (else PATTERN mode), bit 1 LOOP at the end (else STOP) |
| 2 | Loop count 0..4 |
| 3 | 0 |
| 4-15 | Four loops of 3 bytes: first block, last block, repeats 2..16. Sorted by first block; unused loops zero |
| 16-79 | One byte per block: pattern (bits 0-3, 0..10) and bars - 1 (bits 4-7, so 1..16 bars). Unused blocks zero |

A record that breaks any rule is refused whole: loops that overlap or nest, a loop past the last block, a pattern
over 10, nonzero unused bytes.

### 8.4 Block settings (BLOCK_READ / BLOCK_WRITE)

| Field | Values |
| --- | --- |
| mute | bits 0-2 tracks 1..3, bits 3-6 drum lanes 1..4 (0..0x7F). Applied before the block's first step. A muted drum lane still costs audio time |
| fill | 0 off; 1, 2, 3: the fill state is on for the block's last 1, 2, 4 bars (steps with condition FILL play, NO FILL rest) |
| SONG A, SONG B | 0..127 each: modulation sources for the tracks' PATCH slots, taken at the block's first bar line and smoothed over about 50 ms |

## 9. Notices (capability 0x10000)

A client that sets flag bit 1 in HELLO receives notices: frames of kind 2, client number 0, with their own
sequence count, telling what changed on the instrument. They reuse command numbers, and their bodies have the
shape of those commands' replies:

| Cmd | Notice | Body after the result byte |
| --- | --- | --- |
| 0x71 | A knob a hand turned | track, lane, page, screen, knob, value s32, text z (the step knobs of SEQ screen 0 are told as steps) |
| 0x30 | A lane's steps changed | track, lane |
| 0x41 | A control, the transport, the pattern or the tempo changed; and the step positions, at most four times a second while playing | the STATE body |
| 0x43 | Mutes or solos changed | the MIXER body |
| 0x44 | Polyphony or Chord mode changed | the MODES body |
| 0x39 | The arrangement changed | none |
| 0x34 | Patterns used or active changed | the PATTERN_INFO body |
| 0x03 | Something else changed (read again) | change counter u16 |

The instrument looks for changes every 25 ms and tells one thing at a time; a notice that does not fit in the
send queue waits. Changes the client asked for itself are not told back. Notices stop when the client has sent
nothing for 4 seconds (a listening client sends PING about every 2 seconds), when an updater frame arrives, and
until the next HELLO; after a PROJECT_LOAD they start again from the new state.

## 10. Safety rules every version 1 implementation keeps

1. Flash is written only by PROJECT_LOAD and PROJECT_SAVE, through the SAVE menu's code and checks.
2. Changes are refused (BUSY) while a step is held or edited by hand or the SAVE menu is open.
3. Values are limited exactly as they are by hand, because they go through the same code as the controls.
4. A remote change does not move the screen (only PANEL does).
5. The instrument never waits for a client; a reply that does not fit is dropped.

## 11. Known gaps in version 1

1. **Positions, not names** (6.1). Scripts break when a release moves a setting. Version 2 adds stable names.
2. **Only the playing pattern's steps are reachable** (7.3) without capability 0x1000000. That capability
   closes this for steps: any of the eleven patterns can be read and written while another plays. Still not
   reachable in a pattern that is not playing: its track lengths and speeds (read only, through PATTERN_INFO),
   and notices of its changes.
3. **One client, no change history.** Two writing programs are not coordinated.
4. **Two framings on one port.** Audio-load counters, the "anything ringing" activity check, the saved-project
   list and project transfer use the older updater frame (`packages/core/src/device.js`), not JCP.
5. **Settings with no knob are unreachable**, except through MIXER, MODES and, with capability 0x2000000, ENGINE_SET and DRUM_VOICE_SET: for example HOLD and ARP on.
6. **Chord mode's live chords** (latch, play, notes) are not in version 1.

## 12. Versions

- Version 1 may grow: new commands, new capability bits, new fields at the end of a reply body. A client ignores
  bytes it does not know at the end of a body, notices it does not know, and capability bits it does not know.
- A change to an existing field's meaning is a new major version, negotiated with HELLO's version range.
- Commands 0x78..0x7F are free for experiments and are not part of this specification.
- Capability 0x2000000 (engines and drum lane sounds) came with JamesOS 1.0 build 3539.
- Capability 0x4000000 (SILENCE) is not in JamesOS 1.0.

## 13. Conformance

An instrument conforms to version 1 when it answers every command in sections 5 to 7 that its capability bits
announce, with the layouts of section 8, the results of section 4 and the rules of section 10. The firmware's
source is in the JamesOS source tree; a conformance suite of its own is still to be written (`conformance/`).

## 14. Behaviour to know

Each point is also stated in the section it belongs to.

1. **No HELLO needed.** The instrument answers every command even before HELLO (section 3).
2. **PATTERN_SELECT during a song.** It still answers OK while a song is playing, but the song chooses the
   patterns; clients must not select then (7.4).
3. **Values are clamped, not refused.** A tempo of 300 is kept as 240; a drum tune of 100 is kept as 84; a timing
   offset of +60 is kept as +7 on a 1/16 track. The reply gives the value kept (6.3, 8.1).
4. **Song records are all or nothing.** A SONG_WRITE record that breaks any rule is refused whole with
   NOT_ALLOWED; nothing of it is applied (8.3).
5. **Body bytes are 0..255.** A larger number in a body byte corrupts the packed frame, and the instrument gives
   no answer at all, so the client only sees a timeout (2.2).

## 15. JCP in other firmwares

JamesOS owns JCP, but nothing in it is specific to the FM-1. This section says how another firmware adopts it.
None of it changes what a JamesOS instrument does: the JamesOS firmware already behaves this way, so the
section adds no code to its audio or control paths.

### 15.1 How JCP compares with what other firmwares do (survey)

| Firmware | How a computer controls it today | What maps onto JCP |
| --- | --- | --- |
| monome norns | OSC: parameters by string id (`/param/<id> value`), and encoders and keys by `/remote/enc n delta` and `/remote/key n state` | Both of JCP's layers: ids are version 2's names; enc/key are KNOB_SET and PANEL. A norns script could answer JCP over its OSC port (15.3) |
| Synthstrom Deluge (community firmware) | JSON commands in SysEx under its own ID (file access, version, features); MIDI Follow maps CCs to the active clip's parameters, with feedback | Same transport shape (SysEx, request/answer with a sequence number). Songs are files, so steps and arrangement would come through a project file rather than live |
| Dirtywave M8 (headless) | Serial, SLIP-framed: the screen is mirrored, keys are sent as a bitmask | PANEL and the knob layer; the same decoded JCP message can be SLIP-framed (15.3) |
| Zynthian | OSC "CUIA": user-interface actions by name, mostly one-way; mixer state over OSC | UI actions are JCP's PANEL / KNOB_SET; one-way is what JCP's notices fix |
| MOD Devices | HTTP and WebSocket in its web UI; mod-host's text socket sets a plugin's parameter by instance and symbol | Instance + symbol is a name; a bridge can carry JCP's decoded messages over a WebSocket |
| Elektron (Digitakt and others) | Fixed CC and NRPN numbers per parameter, grouped by section; Overbridge is closed | The registry's fixed numbers play the same role as fixed NRPNs, but with ranges, text and read-back |
| MIDI 2.0 Property Exchange | JSON over SysEx: resources such as AllCtrlList and ChCtrlList (controls with names and ranges), Get, Set and Subscribe | Close to JCP version 2 (DESCRIBE/GET/SET by name, change events). 15.4 gives the mapping |

What JCP has that the others mostly do not: steps, patterns and the arrangement live, read and written while the
music plays, and a refusal model (BUSY, PLAYER_ACTIVE) that keeps the player in charge. What others have that JCP
version 1 does not: stable names (norns, MOD, Property Exchange) and network transports (OSC). Both are version 2
and 15.3 below.

### 15.2 What another firmware implements

- **The frame and the decoded message** (section 2) exactly as here, with JCP's ID `7D 4A 43`. A firmware that has
  its own manufacturer ID may also answer under it; the decoded message is unchanged.
- **HELLO** with a product number (byte 5): 1 FM-1 and 2 SMK-37 Pro are JamesOS's; **0 means "another
  firmware"**, and its identity string (byte 30 on) names it as `vendor/product/version`, for example
  `example/box/1.2`. The limits (bytes 16 to 29) describe what it has; a client uses them instead of assuming the
  FM-1's. Numbers 3 to 127 are given out by JamesOS on request; 128 to 255 are never given out.
- **Profiles**, announced by capability bits (5.2), each complete in itself:

| Profile | Commands | Bits |
| --- | --- | --- |
| Core (every implementation) | HELLO, PING, STATE | none |
| Controls | KNOB_GET, KNOB_SET, TITLE; optionally KNOB_GET_MANY / KNOB_SET_MANY, PANEL | 0x1, 0x200000, 0x2000 |
| Transport | TRANSPORT | 0x20 |
| Steps | STEPS_READ, STEPS_WRITE; optionally STEPS_SPARSE; optionally a pattern number in all three | 0x4, 0x400000, 0x1000000 |
| Patterns and arrangement | PATTERN_SELECT, PATTERN_INFO, SONG_READ, SONG_WRITE; optionally BLOCK_READ / BLOCK_WRITE | 0x8, 0x10, 0x80000 |
| Sounds | SOUND_NAME, SOUND_LOAD; optionally ENGINE, ENGINE_SET, DRUM_VOICE, DRUM_VOICE_SET | 0x4000, 0x2000000 |
| Projects | PROJECT_INFO, PROJECT_LOAD, PROJECT_SAVE; optionally SILENCE | 0x100000, 0x4000000 |
| Notices | the notices of section 9 | 0x10000 |

- **Controls without pages.** "Page, screen, knob" are coordinates, not a demand for a screen: a firmware without
  pages numbers its groups of controls as pages, sub-groups as screens and the controls in them as knobs (0..3;
  more than four go on further screens). TITLE names a group; KNOB_GET gives each control's label, range and
  text. A norns script's parameter list, for example, becomes pages of four.
- **Steps that are not 64 to a track** use the limits in HELLO; the step record (8.1) is unchanged. A firmware
  without chords leaves bytes 7 to 9 zero; one without drum lanes answers BAD_ARGUMENT for lanes above 0.
- **Room for a firmware's own commands and settings:** commands 0x90 to 0x9F, capability bits 28 to 31 and step
  conditions 145 to 255 are never used by JamesOS (its own capability bits are 0 to 27, section 5.2); a firmware's own meanings go there, and a client that does not
  know them ignores them.

### 15.3 Other transports

The decoded message (2.2, offset 0 onward) is the same on every transport; only how it is carried changes:

| Transport | Carrying |
| --- | --- |
| USB or DIN MIDI | SysEx `F0 7D 4A 43 <packed> F7` (2.2) |
| Serial (UART, USB CDC) | The decoded message in a SLIP frame (RFC 1055), no packing |
| UDP or WebSocket | One decoded message per datagram or binary message, no packing |
| OSC | Address `/jcp`, one blob argument holding the decoded message |

Sizes (2.3) still apply, so a reply that fits one transport fits all of them, and a bridge can pass messages
between transports without reading them.

### 15.4 JCP and MIDI 2.0 Property Exchange

Property Exchange (MIDI-CI) carries JSON resources over SysEx. JCP stays binary, because the FM-1's receive
buffer is 640 bytes and its send queue 192, and because the knob commands answer in about 1.5 ms. The two meet at
the level of names: a bridge (on the computer, or in a larger instrument's firmware) can offer JCP's controls as
Property Exchange resources.

| JCP | Property Exchange |
| --- | --- |
| The version 2 registry names (`filter.cutoff`) with range and choices; version 1's KNOB_GET label and range | Entries of AllCtrlList / ChCtrlList (title, control type, range) |
| KNOB_GET_MANY / KNOB_SET_MANY | Get / Set of a resource holding several values |
| Notices (section 9) | Subscribe, then notifies |
| PROJECT_INFO, slots | ProgramList-like resource of saved projects |
| SESSION_READ | A Get of a device-state resource |

This mapping is advice, not part of conformance: an instrument that answers JCP does not have to answer
Property Exchange, and the reverse.
