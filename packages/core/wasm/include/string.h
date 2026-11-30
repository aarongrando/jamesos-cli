/* SPDX-License-Identifier: GPL-3.0-only */
/* The few C library functions the firmware's codec uses, for a WebAssembly build with no C library. */
#ifndef JC_STRING_H
#define JC_STRING_H
#include <stddef.h>
void *memcpy(void *dst, const void *src, size_t n);
void *memmove(void *dst, const void *src, size_t n);
void *memset(void *dst, int c, size_t n);
int memcmp(const void *a, const void *b, size_t n);
size_t strlen(const char *s);
#endif
