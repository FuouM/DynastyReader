// What Blood asks of each platform. `sys.blood` declares the same functions.
//
// The window runs on the main thread and only ever queues work. Blood's worker threads take it
// with `dr_next`, so no C code calls into Blood. A `[u8]` in Blood arrives as a pointer and a
// length.
#pragma once
#include <stddef.h>
#include <stdint.h>

enum { DR_MESSAGE = 1, DR_ASSET = 2 };

// --- shared.c: the work queue, held replies and the page's own files ---

// Wait for work. Returns its length, or -1 once the window has closed.
int64_t dr_next(uint64_t *ticket, uint32_t *kind);
// Copy out the work `ticket` names, and forget it.
void dr_take(uint64_t ticket, uint8_t *out, size_t cap);
// Keep bytes for the page to fetch once from `/__dr/<key>`.
uint64_t dr_hold(const uint8_t *data, size_t len);

typedef struct { const char *path; const char *mime; const uint8_t *data; size_t len; } DrFile;
extern const DrFile dr_files[];
extern const size_t dr_file_count;
extern const char dr_bridge_js[];

const DrFile *dr_find_file(const char *path);
// Take what `dr_hold` kept. The caller frees it.
uint8_t *dr_release(uint64_t key, size_t *len);
// Called by the window.
uint64_t dr_enqueue(uint32_t kind, const char *text, size_t len, void *ctx);
void dr_enqueue_ticket(uint64_t ticket, uint32_t kind, const char *text, size_t len);
void dr_close_queue(void);
char *dr_copy(const uint8_t *data, size_t len);
// `%41` becomes `A`. In place.
void dr_unescape(char *s);

extern const char DR_CSP[];

// --- each platform ---

// Open the window and run until it closes. `state` is the file that remembers its place.
int32_t dr_run(const uint8_t *state, size_t state_len, int32_t devtools);
// Run a script in the page.
void dr_post(const uint8_t *js, size_t len);
void dr_asset_done(uint64_t ticket, uint32_t status, const uint8_t *mime, size_t mime_len, const uint8_t *data, size_t len);

// Each returns 0 on failure and leaves the reason for `dr_error`, on the same thread.
int64_t dr_error(uint8_t *out, size_t cap);
// `headers` is `Name: value` lines. `meta` receives `etag\nlocation`.
uint64_t dr_http_open(const uint8_t *method, size_t method_len, const uint8_t *url, size_t url_len,
    const uint8_t *headers, size_t headers_len, const uint8_t *body, size_t body_len, uint64_t timeout_ms,
    uint32_t *status, int64_t *length, uint8_t *meta, size_t meta_cap, uint64_t *meta_len);
// Bytes read, 0 at the end, -1 on failure.
int64_t dr_http_read(uint64_t id, uint8_t *out, size_t cap);
void dr_http_close(uint64_t id);

int32_t dr_open(const uint8_t *target, size_t len);
// `flags`: 1 save, 2 folder, 4 several. `filters` is `name\text,ext` lines. Returns the length
// of the picked paths, each ended by a NUL, or -1.
int64_t dr_pick(uint32_t flags, const uint8_t *title, size_t title_len, const uint8_t *name, size_t name_len,
    const uint8_t *filters, size_t filters_len, uint8_t *out, size_t cap);
// A file picked for saving now holds its bytes. Android moves them to the chosen document.
int32_t dr_picked_written(const uint8_t *path, size_t len);
// The clipboard's text length, or -1. Call again with room for it.
int64_t dr_clip_read(uint8_t *out, size_t cap);
int32_t dr_clip_write(const uint8_t *text, size_t len);
int32_t dr_restart(const uint8_t *path, size_t len);
void dr_set_executable(const uint8_t *path, size_t len);
