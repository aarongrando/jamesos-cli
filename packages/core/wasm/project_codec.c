/* SPDX-License-Identifier: GPL-3.0-only */
/* A saved JamesOS project (PSC3: settings, the arrangement and up to eleven patterns) for the browser and
 * Node, decoded by the firmware's own code compiled to WebAssembly with no C library.
 *
 * JavaScript writes the project's bytes at jp_input(), calls jp_decode(length), then reads the session
 * (jp_session, the same bytes the session codec takes), the 80-byte arrangement record (jp_song) and each
 * pattern's steps as 8-byte JCP step records (jp_pattern_steps; spec/PROTOCOL.md 5.3). */
#include <stdint.h>
#include <string.h>
#define BR_V17_NAMES 0
#include "instrument_session_v17.h"
#include "pattern_compressed_project.h"

#ifndef EXPORT
#define EXPORT(name) __attribute__((export_name(#name))) name
#endif

static uint8_t input[3584];
static uint8_t session[FM1_PROJECT_SESSION];
static uint8_t work_session[FM1_PROJECT_SESSION], work_compressed[FM1_PROJECT_RECORD_MAX], work_arena[16384];
static uint8_t arena[16384];
static br_pattern_snapshot live, work_pattern, clip;
static br_pattern_bank bank;
static fm1_pattern_song song;
static fm1_project_work work;
static uint8_t song_record[FM1_SONG_RECORD_BYTES];
static uint8_t steps[BR_STEPS * 8u];
static int decoded;

static int session_valid(const uint8_t *bytes, size_t n, void *ctx)
{
    static br_session_v17_t scratch; uint32_t clamps = 0;
    (void)ctx;
    return br_v17_decode(bytes, (uint32_t)n, &scratch, &clamps) == BR_V17_OK;
}

uint8_t *EXPORT(jp_input)(void) { return input; }
uint32_t EXPORT(jp_input_capacity)(void) { return sizeof input; }

/* 0 = ok; 1 = does not fit; -1 = not a valid project */
int32_t EXPORT(jp_decode)(uint32_t length)
{
    int rc;
    decoded = 0;
    if (length > sizeof input) return FM1_PROJECT_INVALID;
    memset(&work, 0, sizeof work);
    work.compressed = work_compressed; work.compressed_capacity = sizeof work_compressed;
    work.session = work_session; work.arena = work_arena; work.arena_capacity = sizeof work_arena;
    work.pattern = &work_pattern;
    fm1_project_old_format_seen = 0u;
    rc = fm1_compressed_project_decode(input, length, session_valid, 0, &work, session, &bank, arena, sizeof arena, &live, &song);
    if (rc == FM1_PROJECT_OK) { fm1_arr_pack(&song, song_record); decoded = 1; }
    return rc;
}
uint32_t EXPORT(jp_old_format_seen)(void) { return fm1_project_old_format_seen; }
uint8_t *EXPORT(jp_session)(void) { return decoded ? session : 0; }
uint32_t EXPORT(jp_session_bytes)(void) { return FM1_PROJECT_SESSION; }
uint8_t *EXPORT(jp_song)(void) { return decoded ? song_record : 0; }
uint32_t EXPORT(jp_song_bytes)(void) { return FM1_SONG_RECORD_BYTES; }
uint32_t EXPORT(jp_patterns_used)(void) { return decoded ? bank.used : 0u; }        /* one bit per pattern */
uint32_t EXPORT(jp_pattern_active)(void) { return decoded ? bank.active : 255u; }

static const br_pattern_snapshot *pattern(uint32_t index)
{
    if (!decoded || index >= FM1_PATTERN_COUNT || !(bank.used >> index & 1u)) return 0;
    if (index == bank.active) return &live;
    return br_pattern_bank_copy(&bank, index, &live, &clip) == BR_BANK_OK ? &clip : 0;
}
/* length (steps) and division of one track of one pattern; 0 if the pattern is not used */
uint32_t EXPORT(jp_pattern_length)(uint32_t index, uint32_t track)
{ const br_pattern_snapshot *p = pattern(index); return p && track < BR_PARTS ? p->length[track] : 0u; }
uint32_t EXPORT(jp_pattern_division)(uint32_t index, uint32_t track)
{ const br_pattern_snapshot *p = pattern(index); return p && track < BR_PARTS ? p->division[track] : 0u; }

/* All 64 steps of one track (lane 0) or one drum lane, as JCP step records. 0 if not available. */
uint8_t *EXPORT(jp_pattern_steps)(uint32_t index, uint32_t track, uint32_t lane)
{
    const br_pattern_snapshot *p = pattern(index);
    uint32_t i;
    if (!p || track >= BR_PARTS || (track == BR_DRUM_PART ? lane >= BR_DRUM_LANES : lane != 0u)) return 0;
    for (i = 0; i < BR_STEPS; ++i) {
        uint8_t *r = steps + i * 8u;
        uint32_t word = p->step[track][i], length;
        if (track == BR_DRUM_PART) {
            uint32_t pitch = p->kit_pitch[i][lane];
            r[0] = (uint8_t)((BR_STEP_HIT(word) >> lane & 1u) | (BR_STEP_ACC(word) >> lane & 1u) << 2);
            r[1] = (uint8_t)(pitch >= 36u && pitch <= 84u ? pitch : BR_STEP_PITCH_DEFAULT);
            r[2] = p->kit_velocity[i][lane];
            length = p->kit_length[i][lane];
            r[5] = p->kit_condition[i][lane];
            r[6] = (uint8_t)p->kit_micro[i][lane];
            r[7] = (uint8_t)(p->kit_retrig[i][lane] & 63u);
        } else {
            uint32_t on = (word & BR_STEP_ON) != 0u, meta = p->synth_velocity[track][i];
            r[0] = (uint8_t)(on | (word & BR_STEP_TIE ? 2u : 0u));
            r[1] = (uint8_t)(on ? BR_STEP_NOTE(word) : p->synth_note[track][i] < 128u ? p->synth_note[track][i] : 60u);
            r[2] = (uint8_t)(meta < 128u ? meta : on && BR_STEP_VEL(word) ? BR_STEP_VEL(word) : 100u);
            length = p->synth_length[track][i] ? p->synth_length[track][i] : BR_STEP_LENGTH_DEFAULT;
            r[5] = p->synth_condition[track][i];
            r[6] = (uint8_t)p->synth_micro[track][i];
            r[7] = 0u;
        }
        r[3] = (uint8_t)length; r[4] = (uint8_t)(length >> 8);
    }
    return steps;
}
