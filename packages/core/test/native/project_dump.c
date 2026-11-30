/* SPDX-License-Identifier: GPL-3.0-only */
/* The project codec wrapper compiled natively, to check the WebAssembly build against: prints what
 * wasm/project_codec.c gives for a PSC3 file, as one line of text per item. Test tool only. */
#define EXPORT(name) name
#include "../../wasm/project_codec.c"
#include <stdio.h>

static void hex(const char *label, const uint8_t *p, uint32_t n)
{ uint32_t i; printf("%s ", label); for (i = 0; i < n; ++i) printf("%02x", p[i]); printf("\n"); }

int main(int argc, char **argv)
{
    FILE *f; uint32_t n, p, t, l; int rc;
    if (argc != 2 || !(f = fopen(argv[1], "rb"))) return 2;
    n = (uint32_t)fread(jp_input(), 1, jp_input_capacity(), f); fclose(f);
    rc = jp_decode(n);
    printf("decode %d\n", rc);
    if (rc) return 0;
    printf("used %u active %u old %u\n", jp_patterns_used(), jp_pattern_active(), jp_old_format_seen());
    hex("session", jp_session(), jp_session_bytes());
    hex("song", jp_song(), jp_song_bytes());
    for (p = 0; p < 11u; ++p) if (jp_patterns_used() >> p & 1u) {
        for (t = 0; t < 4u; ++t) {
            printf("pattern %u track %u length %u division %u\n", p, t, jp_pattern_length(p, t), jp_pattern_division(p, t));
            for (l = 0; l < (t == 3u ? 4u : 1u); ++l) { char label[32]; snprintf(label, sizeof label, "steps %u %u %u", p, t, l); hex(label, jp_pattern_steps(p, t, l), 64u * 8u); }
        }
    }
    return 0;
}
