# JamesOS CLI

`jamesos` is a command line for [JamesOS](https://github.com/aarongrando/JamesOS) instruments: it reads and
changes an instrument while it plays, its sounds, steps, patterns, arrangement and project slots, one musical
thing per line. It works over the instrument's USB cable with JCP, the JamesOS Control Protocol, which
JamesOS 1.0 speaks on the M-VAVE FM-1 and the SMK-37 Pro. The protocol and its reference library are part of
this repository, so other software can use them too.

This repository holds three things:

| Path | What |
| --- | --- |
| `packages/cli` | `jamesos`, a command line built on the library. One line reads or changes one musical thing. See [its README](packages/cli/README.md). |
| `packages/core` | `@jamesos/core`, the reference client library for Node 24 or later: the protocol, the command set, and the firmware's own project and session decoders compiled to WebAssembly. |
| `spec/PROTOCOL.md` | The specification, version 1: every message, byte by byte, and the rules an instrument keeps. |

## Install the command line

You need [Node.js](https://nodejs.org) 24 or later and git.

```sh
git clone https://github.com/aarongrando/jamesos-cli.git
cd jamesos-cli
npm install
npm install -g ./packages/cli
jamesos --help
```

`npm install` also fetches the MIDI binding the tool needs to reach an instrument. Connect the instrument
by USB, close other software that holds its MIDI port, and try `jamesos summary`.

The tool has been run on macOS. Windows and Linux are untested.

## Use the protocol from your own software

You do not need this code to speak JCP. `spec/PROTOCOL.md` is complete for version 1: open the instrument's
USB MIDI port, send the frames it describes and read the answers. Start with HELLO, which says what the
instrument is and which optional commands it has.

If you write JavaScript, `@jamesos/core` gives you the same client the command line uses:

```js
import { openUnit } from '@jamesos/core';
```

and `packages/core/src/jcp.js` is a small, readable implementation of the framing to port from.

## Speak JCP from another firmware

Nothing in the protocol is particular to the FM-1. Optional commands are announced by capability bits in the HELLO
reply, and a client falls back to the older commands when a bit is clear, so a firmware can add JCP a part at
a time. The reference
implementation on the instrument is `firmware/src/instrument_jcp.h` in JamesOS.

JCP uses the System Exclusive ID `7D`, the MIDI Association's ID for research and non-commercial use.

## Tests

```sh
npm test
```

One test drives the firmware itself as WebAssembly. It runs when `JAMESOS_WASM` names a build made with
`web/emu/build.sh` in JamesOS, and is skipped otherwise.

## Rebuilding the decoders

`packages/core/dist/*.wasm` are built from the JamesOS firmware source by `packages/core/wasm/build.sh`
(clang with the wasm32 target). `dist/codecs.json` records the firmware commit they were built from.

## Licence

GPL-3.0-only, the same as JamesOS; see `LICENSE`.
