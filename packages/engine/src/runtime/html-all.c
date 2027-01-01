/*
 * QuickJS Javascript Engine
 *
 * Copyright (c) 2017-2025 Fabrice Bellard
 * Copyright (c) 2017-2025 Charlie Gordon
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in
 * all copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL
 * THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
 * THE SOFTWARE.
 */

/*
 * The release-sync library does not export JS_SetIsHTMLDDA. Link only this
 * public setter against the same QuickJS sources and options as the VM.
 *
 * Build in a temporary directory with Emscripten 5.0.1. Set QJS to
 * vendor/quickjs from https://github.com/justjake/quickjs-emscripten/tree/v0.32.0
 * and copy html-all.c here. Regenerate the wasm when the VM version changes.
 *
 * emcc -Oz -flto -D_GNU_SOURCE -DCONFIG_STACK_CHECK -DCONFIG_VERSION='"2025-09-13"' \
 *   -I"$QJS" -c "$QJS/quickjs.c" html-all.c
 * wasm-ld --no-entry --export=mark --import-memory --strip-all quickjs.o html-all.o -o html-all.wasm
 */
#include "quickjs.h"

void mark(JSValueConst *value) {
    JS_SetIsHTMLDDA(NULL, *value);
}
