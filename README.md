# JamesOS CLI

```
jamesos block 9            # read one block of the song
jamesos block 9 mute=T2    # mute track 2 in that block only, while the song plays
jamesos play --block 8     # listen from the block before
jamesos undo               # put it back
```

`jamesos` is a command line for [JamesOS](https://github.com/aarongrando/JamesOS) 1.0 on the M-VAVE FM-1 and
the SMK-37 Pro. It reads and changes the instrument while it plays: sounds, steps, patterns, the song, project
slots, one musical thing per line, and the answer is what the instrument now holds. It works over the
instrument's USB cable with JCP, the JamesOS Control Protocol.

You can type the lines yourself, put them in a script, or let an AI coding assistant that can run commands
use them. The assistant does the typing. It cannot hear, so the person listens and decides.

**Status.** One implementation speaks JCP today: JamesOS 1.0 on the FM-1 and the SMK-37 family. The command
line needs Node.js 24 or later. There is no MCP server: an assistant with a shell runs the command line
directly, and `jamesos guide` prints a briefing written for it. Before you
let one use your instrument, read [what a program can and cannot do](packages/cli/README.md#what-a-program-can-and-cannot-do).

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

## Rebuilding the decoders

`packages/core/dist/*.wasm` are built from the JamesOS firmware source by `packages/core/wasm/build.sh`
(clang with the wasm32 target). `dist/codecs.json` records the firmware commit they were built from.

## How this is made

AI coding assistants write much of this code and of JamesOS itself. A person decides what it does and throws
out what does not sound right. Read it and judge it for yourself; bug
reports with the firmware build and the instrument's model are welcome.

## Licence

GPL-3.0-only, the same as JamesOS; see `LICENSE`.
