// Android: Java owns the WebView and everything else the system only offers to Java. This file
// carries calls both ways. The Java side is `blood/android/.../Blood.java`.
#ifdef __ANDROID__
#include "host.h"
#include <errno.h>
#include <jni.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

// `app.android_main`.
extern int32_t dr_android_main(const uint8_t *root, size_t len);

static JavaVM *vm;
static jclass java;
static pthread_key_t attached;
static jmethodID m_post, m_http_open, m_http_read, m_http_close, m_open, m_pick, m_clip_read, m_clip_write, m_picked_written, m_describe;

static _Thread_local char last_error[512];
static void set_error(const char *text) { snprintf(last_error, sizeof last_error, "%s", text); }

int64_t dr_error(uint8_t *out, size_t cap) {
    size_t n = strlen(last_error);
    if (n > cap) n = cap;
    memcpy(out, last_error, n);
    return (int64_t)n;
}

// ---- talking to Java ----

static void detach(void *env) { (void)env; (*vm)->DetachCurrentThread(vm); }

// Blood's workers are not Java threads. Each joins on its first call and leaves when it ends.
static JNIEnv *env_here(void) {
    void *env = NULL;
    if ((*vm)->GetEnv(vm, &env, JNI_VERSION_1_6) == JNI_OK) return env;
    JNIEnv *mine = NULL;
    // Android's `jni.h` and the desktop one disagree on this argument's type.
    if ((*vm)->AttachCurrentThreadAsDaemon(vm, (void *)&mine, NULL) != JNI_OK) abort();
    pthread_setspecific(attached, mine);
    return mine;
}

// A worker never returns to Java, so what a call makes has to be dropped by hand.
static JNIEnv *enter(void) {
    JNIEnv *env = env_here();
    if ((*env)->PushLocalFrame(env, 16)) abort();
    return env;
}
static void leave(JNIEnv *env) { (*env)->PopLocalFrame(env, NULL); }

static jbyteArray to_java(JNIEnv *env, const void *data, size_t len) {
    jbyteArray a = len <= INT32_MAX ? (*env)->NewByteArray(env, (jsize)len) : NULL;
    if (a && len) (*env)->SetByteArrayRegion(env, a, 0, (jsize)len, data);
    return a;
}

// NUL-terminated. The caller frees it.
static char *from_java(JNIEnv *env, jbyteArray a, size_t *len) {
    size_t n = a ? (size_t)(*env)->GetArrayLength(env, a) : 0;
    char *s = malloc(n + 1);
    if (!s) abort();
    if (n) (*env)->GetByteArrayRegion(env, a, 0, (jsize)n, (jbyte *)s);
    s[n] = 0;
    if (len) *len = n;
    return s;
}

// True if the last call threw. Keeps its message for `dr_error`.
static int threw(JNIEnv *env) {
    jthrowable t = (*env)->ExceptionOccurred(env);
    if (!t) return 0;
    (*env)->ExceptionClear(env);
    jbyteArray text = (*env)->CallStaticObjectMethod(env, java, m_describe, t);
    if ((*env)->ExceptionCheck(env)) { (*env)->ExceptionClear(env); set_error("the system call failed"); return 1; }
    char *s = from_java(env, text, NULL);
    set_error(s);
    free(s);
    return 1;
}

// ---- pictures: WebView asks on its own thread and waits for the answer ----

typedef struct Asked {
    struct Asked *next;
    uint64_t ticket;
    int done;
    uint32_t status;
    char *mime;
    uint8_t *data;
    size_t len;
} Asked;

enum { ASSET_WAIT_SECONDS = 30 };

static pthread_mutex_t asked_lock = PTHREAD_MUTEX_INITIALIZER;
static pthread_cond_t asked_cond = PTHREAD_COND_INITIALIZER;
static Asked *asked;
static uint64_t last_asked;

void dr_asset_done(uint64_t ticket, uint32_t status, const uint8_t *mime, size_t mime_len, const uint8_t *data, size_t len) {
    char *m = dr_copy(mime, mime_len);
    uint8_t *d = (uint8_t *)dr_copy(data, len);
    pthread_mutex_lock(&asked_lock);
    Asked *a = asked;
    while (a && a->ticket != ticket) a = a->next;
    if (a) {
        a->status = status;
        a->mime = m;
        a->data = d;
        a->len = len;
        a->done = 1;
        pthread_cond_broadcast(&asked_cond);
    }
    pthread_mutex_unlock(&asked_lock);
    // Nobody waits any more.
    if (!a) { free(m); free(d); }
}

static jbyteArray JNICALL native_asset(JNIEnv *env, jclass c, jbyteArray path, jintArray status, jobjectArray mime) {
    (void)c;
    size_t len;
    char *p = from_java(env, path, &len);
    Asked a = { 0 };
    pthread_mutex_lock(&asked_lock);
    // Tickets for pictures live apart from messages, above 2^32.
    a.ticket = (1ull << 32) + ++last_asked;
    a.next = asked;
    asked = &a;
    pthread_mutex_unlock(&asked_lock);
    dr_enqueue_ticket(a.ticket, DR_ASSET, p, len);
    free(p);

    struct timespec until;
    clock_gettime(CLOCK_REALTIME, &until);
    until.tv_sec += ASSET_WAIT_SECONDS;
    pthread_mutex_lock(&asked_lock);
    while (!a.done) if (pthread_cond_timedwait(&asked_cond, &asked_lock, &until) == ETIMEDOUT) break;
    Asked **at = &asked;
    while (*at != &a) at = &(*at)->next;
    *at = a.next;
    pthread_mutex_unlock(&asked_lock);

    jint code = a.done ? (jint)a.status : 504;
    jbyteArray out = to_java(env, a.data, a.len);
    if (out) {
        (*env)->SetIntArrayRegion(env, status, 0, 1, &code);
        jstring m = (*env)->NewStringUTF(env, a.mime ? a.mime : "text/plain");
        if (m) (*env)->SetObjectArrayElement(env, mime, 0, m);
    }
    free(a.mime);
    free(a.data);
    return out;
}

// ---- the page ----

static jbyteArray page_answer(JNIEnv *env, jobjectArray mime, const char *type, const void *data, size_t len) {
    jstring m = (*env)->NewStringUTF(env, type);
    if (!m) return NULL;
    (*env)->SetObjectArrayElement(env, mime, 0, m);
    return to_java(env, data, len);
}

// Puts `with` in place of the first `mark`. The caller frees it.
static char *replaced(const char *text, const char *mark, const char *with) {
    const char *at = strstr(text, mark);
    if (!at) return dr_copy((const uint8_t *)text, strlen(text));
    size_t before = (size_t)(at - text), n = strlen(with), m = strlen(mark), after = strlen(at + m);
    char *s = malloc(before + n + after + 1);
    if (!s) abort();
    memcpy(s, text, before);
    memcpy(s + before, with, n);
    memcpy(s + before + n, at + m, after + 1);
    return s;
}

static jbyteArray JNICALL native_page(JNIEnv *env, jclass c, jbyteArray path, jobjectArray mime) {
    (void)c;
    char *p = from_java(env, path, NULL);
    jbyteArray out = NULL;
    const DrFile *f;
    if (!strcmp(p, "/__dr/bridge.js")) {
        char *a = replaced(dr_bridge_js, "__DR_POST__", "(text) => window.__drHost.post(text)");
        char *b = replaced(a, "__DR_HTTP_ASSETS__", "true");
        out = page_answer(env, mime, "text/javascript", b, strlen(b));
        free(a);
        free(b);
    } else if (!strncmp(p, "/__dr/", 6)) {
        size_t len = 0;
        uint8_t *bytes = dr_release(strtoull(p + 6, NULL, 10), &len);
        if (bytes) out = page_answer(env, mime, "application/octet-stream", bytes, len);
        free(bytes);
    } else if ((f = dr_find_file(p))) {
        if (!strcmp(f->path, "/index.html")) {
            // Older WebViews cannot run a script before the page, so the page loads it first.
            char *html = dr_copy(f->data, f->len);
            char *with = replaced(html, "<head>", "<head><script src=\"/__dr/bridge.js\"></script>");
            out = page_answer(env, mime, f->mime, with, strlen(with));
            free(html);
            free(with);
        } else {
            out = page_answer(env, mime, f->mime, f->data, f->len);
        }
    }
    free(p);
    return out;
}

static jstring JNICALL native_policy(JNIEnv *env, jclass c) { (void)c; return (*env)->NewStringUTF(env, DR_CSP); }

static void JNICALL native_message(JNIEnv *env, jclass c, jbyteArray text) {
    (void)c;
    size_t len;
    char *s = from_java(env, text, &len);
    dr_enqueue(DR_MESSAGE, s, len, NULL);
    free(s);
}

void dr_post(const uint8_t *js, size_t len) {
    JNIEnv *env = enter();
    jbyteArray a = to_java(env, js, len);
    if (a) (*env)->CallStaticVoidMethod(env, java, m_post, a);
    threw(env);
    leave(env);
}

// ---- running ----

// The app lives until Android ends its process, whatever its window does.
int32_t dr_run(const uint8_t *state, size_t state_len, int32_t devtools) {
    (void)state; (void)state_len; (void)devtools;
    static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;
    static pthread_cond_t never = PTHREAD_COND_INITIALIZER;
    pthread_mutex_lock(&lock);
    for (;;) pthread_cond_wait(&never, &lock);
}

static jint JNICALL native_run(JNIEnv *env, jclass c, jbyteArray root) {
    (void)c;
    size_t len;
    char *r = from_java(env, root, &len);
    int32_t code = dr_android_main((const uint8_t *)r, len);
    free(r);
    return code;
}

__attribute__((visibility("default"))) jint JNI_OnLoad(JavaVM *given, void *reserved) {
    (void)reserved;
    vm = given;
    void *got = NULL;
    if ((*vm)->GetEnv(vm, &got, JNI_VERSION_1_6) != JNI_OK) return JNI_ERR;
    JNIEnv *env = got;
    if (pthread_key_create(&attached, detach)) return JNI_ERR;
    // Only this thread can find the app's classes, so everything is looked up now.
    jclass found = (*env)->FindClass(env, "com/dynasty_scans_reader/Blood");
    if (!found) return JNI_ERR;
    java = (*env)->NewGlobalRef(env, found);
    const struct { jmethodID *id; const char *name, *type; } calls[] = {
        { &m_post, "post", "([B)V" },
        { &m_http_open, "httpOpen", "([B[B[B[BJ[J)[B" },
        { &m_http_read, "httpRead", "(J[B)I" },
        { &m_http_close, "httpClose", "(J)V" },
        { &m_open, "open", "([B)V" },
        { &m_pick, "pick", "(I[B[B[B)[B" },
        { &m_clip_read, "clipRead", "()[B" },
        { &m_clip_write, "clipWrite", "([B)V" },
        { &m_picked_written, "pickedWritten", "([B)V" },
        { &m_describe, "describe", "(Ljava/lang/Throwable;)[B" },
    };
    for (size_t i = 0; i < sizeof calls / sizeof *calls; i++) {
        *calls[i].id = (*env)->GetStaticMethodID(env, java, calls[i].name, calls[i].type);
        if (!*calls[i].id) return JNI_ERR;
    }
    const JNINativeMethod natives[] = {
        { "run", "([B)I", (void *)native_run },
        { "message", "([B)V", (void *)native_message },
        { "page", "([B[Ljava/lang/String;)[B", (void *)native_page },
        { "policy", "()Ljava/lang/String;", (void *)native_policy },
        { "asset", "([B[I[Ljava/lang/String;)[B", (void *)native_asset },
    };
    if ((*env)->RegisterNatives(env, java, natives, sizeof natives / sizeof *natives)) return JNI_ERR;
    return JNI_VERSION_1_6;
}

// ---- network ----

uint64_t dr_http_open(const uint8_t *method, size_t method_len, const uint8_t *url, size_t url_len,
    const uint8_t *headers, size_t headers_len, const uint8_t *body, size_t body_len, uint64_t timeout_ms,
    uint32_t *status, int64_t *length, uint8_t *meta, size_t meta_cap, uint64_t *meta_len) {
    JNIEnv *env = enter();
    jlongArray out = (*env)->NewLongArray(env, 3);
    jbyteArray m = to_java(env, method, method_len), u = to_java(env, url, url_len), h = to_java(env, headers, headers_len), b = to_java(env, body, body_len);
    jbyteArray got = NULL;
    if (out && m && u && h && b) got = (*env)->CallStaticObjectMethod(env, java, m_http_open, m, u, h, b, (jlong)timeout_ms, out);
    jlong v[3] = { 0, 0, -1 };
    if (!threw(env)) {
        (*env)->GetLongArrayRegion(env, out, 0, 3, v);
        *status = (uint32_t)v[1];
        *length = v[2];
        size_t n;
        char *s = from_java(env, got, &n);
        if (n > meta_cap) n = meta_cap;
        memcpy(meta, s, n);
        *meta_len = n;
        free(s);
    }
    leave(env);
    return (uint64_t)v[0];
}

int64_t dr_http_read(uint64_t id, uint8_t *out, size_t cap) {
    JNIEnv *env = enter();
    int64_t n = -1;
    jbyteArray a = (*env)->NewByteArray(env, (jsize)(cap < 65536 ? cap : 65536));
    if (a) n = (*env)->CallStaticIntMethod(env, java, m_http_read, (jlong)id, a);
    if (threw(env)) n = -1;
    if (n > 0) (*env)->GetByteArrayRegion(env, a, 0, (jsize)n, (jbyte *)out);
    leave(env);
    return n;
}

void dr_http_close(uint64_t id) {
    JNIEnv *env = enter();
    (*env)->CallStaticVoidMethod(env, java, m_http_close, (jlong)id);
    threw(env);
    leave(env);
}

// ---- the system ----

static int32_t call_with(jmethodID method, const uint8_t *data, size_t len) {
    JNIEnv *env = enter();
    jbyteArray a = to_java(env, data, len);
    if (a) (*env)->CallStaticVoidMethod(env, java, method, a);
    int32_t ok = !threw(env);
    leave(env);
    return ok;
}

int32_t dr_open(const uint8_t *target, size_t len) { return call_with(m_open, target, len); }
int32_t dr_clip_write(const uint8_t *text, size_t len) { return call_with(m_clip_write, text, len); }
int32_t dr_picked_written(const uint8_t *path, size_t len) { return call_with(m_picked_written, path, len); }

int64_t dr_pick(uint32_t flags, const uint8_t *title, size_t title_len, const uint8_t *name, size_t name_len,
    const uint8_t *filters, size_t filters_len, uint8_t *out, size_t cap) {
    JNIEnv *env = enter();
    jbyteArray t = to_java(env, title, title_len), n = to_java(env, name, name_len), f = to_java(env, filters, filters_len), got = NULL;
    if (t && n && f) got = (*env)->CallStaticObjectMethod(env, java, m_pick, (jint)flags, t, n, f);
    int64_t used = -1;
    if (!threw(env)) {
        size_t len;
        char *s = from_java(env, got, &len);
        if (len <= cap) { memcpy(out, s, len); used = (int64_t)len; } else { set_error("too many files were picked"); }
        free(s);
    }
    leave(env);
    return used;
}

int64_t dr_clip_read(uint8_t *out, size_t cap) {
    JNIEnv *env = enter();
    jbyteArray got = (*env)->CallStaticObjectMethod(env, java, m_clip_read);
    int64_t used = -1;
    if (!threw(env)) {
        size_t len;
        char *s = from_java(env, got, &len);
        memcpy(out, s, len < cap ? len : cap);
        used = (int64_t)len;
        free(s);
    }
    leave(env);
    return used;
}

// Android installs updates, so there is no program file to swap or start.
int32_t dr_restart(const uint8_t *path, size_t len) { (void)path; (void)len; set_error("Android installs updates itself"); return 0; }
void dr_set_executable(const uint8_t *path, size_t len) { (void)path; (void)len; }
#endif
