/* SPDX-License-Identifier: GPL-3.0-only */
/* The JamesOS session codec for the browser and Node: the firmware's own table and code
 * (firmware/src/instrument_session_v17.h), compiled to WebAssembly with no C library.
 *
 * JavaScript writes session bytes at jc_wire(), calls jc_session_decode(length), and reads the values as
 * 16-bit numbers at jc_values(section, repeat) in the order of the session schema
 * (registry/session-schema.draft.json). jc_session_encode() writes the bytes back. */
#include <stdint.h>
#include <string.h>
#define BR_V17_NAMES 0
#include "instrument_session_v17.h"

#define EXPORT(name) __attribute__((export_name(#name))) name

static uint8_t wire[8192];
static br_session_v17_t session;
static uint32_t clamps;

uint8_t *EXPORT(jc_wire)(void) { return wire; }
uint32_t EXPORT(jc_wire_capacity)(void) { return sizeof wire; }
uint32_t EXPORT(jc_session_bytes)(void) { return BR_V17_TOTAL_LEN; }
/* 0 = ok; negative = the firmware's decode error (BR_V17_ERR_*) */
int32_t EXPORT(jc_session_decode)(uint32_t length) { clamps = 0; return br_v17_decode(wire, length > sizeof wire ? sizeof wire : length, &session, &clamps); }
uint32_t EXPORT(jc_session_encode)(void) { clamps = 0; return br_v17_encode(&session, wire, sizeof wire, &clamps); }
void EXPORT(jc_session_defaults)(void) { br_v17_defaults(&session); }
/* values the firmware limited to their range in the last decode or encode */
uint32_t EXPORT(jc_clamps)(void) { return clamps; }
/* section 0 GLOBAL, 1 MASTER, 2 TRACKS (repeat 0..3), 3 KIT */
int16_t *EXPORT(jc_values)(uint32_t section, uint32_t repeat)
{
    if (section >= BR_V17_FIELD_SECTIONS || repeat >= br_v17_sections[section].repeat) return 0;
    return br_v17_section_values(&session, section, repeat);
}
/* What the session keeps outside the field table. The two PATCH slots of each track: 4 tracks x 2 slots x
 * (source, target, amount, enabled), 16-bit. The voice settings of the three synth tracks: 3 x (glide amount,
 * glide mode, amp mode, LPG gate), bytes. */
int16_t *EXPORT(jc_patches)(void) { return &session.patch[0][0][0]; }
uint32_t EXPORT(jc_patch_values)(void) { return sizeof session.patch / sizeof session.patch[0][0][0]; }
uint8_t *EXPORT(jc_voice_extra)(void) { return &session.voice_extra[0][0]; }
uint32_t EXPORT(jc_voice_extra_bytes)(void) { return sizeof session.voice_extra; }
/* USB AUDIO = FULL (1.1): a setting the session keeps outside the field table, in a spare bit */
uint32_t EXPORT(jc_usb_audio_full)(void) { return session.usb_audio_full; }
void EXPORT(jc_set_usb_audio_full)(uint32_t on) { session.usb_audio_full = on ? 1u : 0u; }
uint8_t *EXPORT(jc_pattern)(void) { return session.pattern; }
uint32_t EXPORT(jc_pattern_bytes)(void) { return BR_V17_PATTERN_BYTES; }
