#include "host.h"
#include <stdlib.h>
#include <string.h>

#ifdef _WIN32
#include <windows.h>
typedef SRWLOCK Lock;
typedef CONDITION_VARIABLE Cond;
#define LOCK_INIT SRWLOCK_INIT
#define COND_INIT CONDITION_VARIABLE_INIT
static void lock(Lock *l) { AcquireSRWLockExclusive(l); }
static void unlock(Lock *l) { ReleaseSRWLockExclusive(l); }
static void wait_on(Cond *c, Lock *l) { SleepConditionVariableSRW(c, l, INFINITE, 0); }
static void wake_all(Cond *c) { WakeAllConditionVariable(c); }
#else
#include <pthread.h>
typedef pthread_mutex_t Lock;
typedef pthread_cond_t Cond;
#define LOCK_INIT PTHREAD_MUTEX_INITIALIZER
#define COND_INIT PTHREAD_COND_INITIALIZER
static void lock(Lock *l) { pthread_mutex_lock(l); }
static void unlock(Lock *l) { pthread_mutex_unlock(l); }
static void wait_on(Cond *c, Lock *l) { pthread_cond_wait(c, l); }
static void wake_all(Cond *c) { pthread_cond_broadcast(c); }
#endif

// Blood runs as many tasks as there are processors, and a task waiting in C counts as running.
// Ours mostly wait (the window, the queue, the network), so on a small machine they would hold
// every place. This runs before Blood reads the setting.
__attribute__((constructor)) static void allow_waiting_tasks(void) {
#ifdef _WIN32
    _putenv_s("BLOOD_THREADS", "16");
    SetEnvironmentVariableA("BLOOD_THREADS", "16");
#else
    setenv("BLOOD_THREADS", "16", 1);
#endif
}

typedef struct Work {
    struct Work *next;
    uint64_t ticket;
    uint32_t kind;
    size_t len;
    char *text;
} Work;

static Lock queue_lock = LOCK_INIT;
static Cond queue_cond = COND_INIT;
static Work *waiting_first, *waiting_last, *taken;
static uint64_t last_ticket;
static int closed;

static void add(uint64_t ticket, uint32_t kind, const char *text, size_t len) {
    Work *w = calloc(1, sizeof *w);
    char *copy = malloc(len + 1);
    if (!w || !copy) { free(w); free(copy); return; }
    memcpy(copy, text, len);
    copy[len] = 0;
    *w = (Work){ .ticket = ticket, .kind = kind, .len = len, .text = copy };
    lock(&queue_lock);
    if (waiting_last) waiting_last->next = w; else waiting_first = w;
    waiting_last = w;
    wake_all(&queue_cond);
    unlock(&queue_lock);
}

uint64_t dr_enqueue(uint32_t kind, const char *text, size_t len, void *ctx) {
    (void)ctx;
    lock(&queue_lock);
    uint64_t ticket = ++last_ticket;
    unlock(&queue_lock);
    add(ticket, kind, text, len);
    return ticket;
}

void dr_enqueue_ticket(uint64_t ticket, uint32_t kind, const char *text, size_t len) { add(ticket, kind, text, len); }

void dr_close_queue(void) {
    lock(&queue_lock);
    closed = 1;
    wake_all(&queue_cond);
    unlock(&queue_lock);
}

int64_t dr_next(uint64_t *ticket, uint32_t *kind) {
    lock(&queue_lock);
    while (!waiting_first && !closed) wait_on(&queue_cond, &queue_lock);
    Work *w = closed ? NULL : waiting_first;
    if (w) {
        waiting_first = w->next;
        if (!waiting_first) waiting_last = NULL;
        w->next = taken;
        taken = w;
        *ticket = w->ticket;
        *kind = w->kind;
    }
    int64_t len = w ? (int64_t)w->len : -1;
    unlock(&queue_lock);
    return len;
}

void dr_take(uint64_t ticket, uint8_t *out, size_t cap) {
    lock(&queue_lock);
    Work **at = &taken;
    while (*at && (*at)->ticket != ticket) at = &(*at)->next;
    Work *w = *at;
    if (w) *at = w->next;
    unlock(&queue_lock);
    if (!w) return;
    memcpy(out, w->text, w->len < cap ? w->len : cap);
    free(w->text);
    free(w);
}

typedef struct Held { struct Held *next; uint64_t key; uint8_t *data; size_t len; } Held;
static Held *held;
static uint64_t last_key;

uint64_t dr_hold(const uint8_t *data, size_t len) {
    Held *h = calloc(1, sizeof *h);
    uint8_t *copy = malloc(len ? len : 1);
    if (!h || !copy) { free(h); free(copy); return 0; }
    if (len) memcpy(copy, data, len);
    lock(&queue_lock);
    uint64_t key = ++last_key;
    *h = (Held){ held, key, copy, len };
    held = h;
    unlock(&queue_lock);
    return key;
}

uint8_t *dr_release(uint64_t key, size_t *len) {
    lock(&queue_lock);
    Held **at = &held;
    while (*at && (*at)->key != key) at = &(*at)->next;
    Held *h = *at;
    if (h) *at = h->next;
    unlock(&queue_lock);
    if (!h) return NULL;
    uint8_t *data = h->data;
    *len = h->len;
    free(h);
    return data;
}

const DrFile *dr_find_file(const char *path) {
    if (!*path || !strcmp(path, "/")) path = "/index.html";
    for (size_t i = 0; i < dr_file_count; i++) if (!strcmp(dr_files[i].path, path)) return &dr_files[i];
    return NULL;
}

char *dr_copy(const uint8_t *data, size_t len) {
    char *s = malloc(len + 1);
    if (!s) abort();
    if (len) memcpy(s, data, len);
    s[len] = 0;
    return s;
}

static int hex(char c) {
    if (c >= '0' && c <= '9') return c - '0';
    c |= 32;
    return c >= 'a' && c <= 'f' ? c - 'a' + 10 : -1;
}

void dr_unescape(char *s) {
    char *out = s;
    while (*s) {
        if (*s == '%' && hex(s[1]) >= 0 && hex(s[2]) >= 0) {
            *out++ = (char)(hex(s[1]) * 16 + hex(s[2]));
            s += 3;
        } else {
            *out++ = *s++;
        }
    }
    *out = 0;
}

#ifndef __ANDROID__
// Picked paths are the real files here.
int32_t dr_picked_written(const uint8_t *path, size_t len) { (void)path; (void)len; return 1; }
#endif
