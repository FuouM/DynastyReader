// Linux: GTK 3, WebKitGTK 4.1 and libsoup 3, which are what the Tauri build used.
#ifndef __ANDROID__
#include "host.h"
#include <gtk/gtk.h>
#include <libsoup/soup.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>
#include <webkit2/webkit2.h>

static GtkWidget *window;
static WebKitWebView *view;
static char *state_path;

// ---- the page ----

static void answer(WebKitURISchemeRequest *req, int status, const char *mime, const void *data, size_t len, GDestroyNotify done, gboolean page) {
    GInputStream *in = g_memory_input_stream_new_from_data(data, (gssize)len, done);
    WebKitURISchemeResponse *res = webkit_uri_scheme_response_new(in, (gint64)len);
    webkit_uri_scheme_response_set_status(res, (guint)status, NULL);
    webkit_uri_scheme_response_set_content_type(res, mime);
    SoupMessageHeaders *h = soup_message_headers_new(SOUP_MESSAGE_HEADERS_RESPONSE);
    // These headers replace the ones WebKit would make, this one included.
    soup_message_headers_append(h, "Content-Type", mime);
    soup_message_headers_append(h, "X-Content-Type-Options", "nosniff");
    if (page) soup_message_headers_append(h, "Content-Security-Policy", DR_CSP);
    // Canvas code may read page pictures.
    else soup_message_headers_append(h, "Access-Control-Allow-Origin", "tauri://localhost");
    webkit_uri_scheme_response_set_http_headers(res, h);
    webkit_uri_scheme_request_finish_with_response(req, res);
    g_object_unref(res);
    g_object_unref(in);
}

static void on_page(WebKitURISchemeRequest *req, gpointer data) {
    (void)data;
    const char *path = webkit_uri_scheme_request_get_path(req);
    if (g_str_has_prefix(path, "/__dr/")) {
        size_t len = 0;
        uint8_t *bytes = dr_release(g_ascii_strtoull(path + 6, NULL, 10), &len);
        if (bytes) { answer(req, 200, "application/octet-stream", bytes, len, free, TRUE); return; }
    }
    const DrFile *f = dr_find_file(path);
    if (f) answer(req, 200, f->mime, f->data, f->len, NULL, TRUE);
    else answer(req, 404, "text/plain", "not found", 9, NULL, TRUE);
}

static GHashTable *assets;

static void on_asset(WebKitURISchemeRequest *req, gpointer data) {
    (void)data;
    static uint64_t last;
    char *path = g_strdup(webkit_uri_scheme_request_get_path(req));
    dr_unescape(path);
    // Tickets for pictures live apart from messages, above 2^32.
    uint64_t *ticket = g_new(uint64_t, 1);
    *ticket = (1ull << 32) + ++last;
    g_hash_table_insert(assets, ticket, g_object_ref(req));
    dr_enqueue_ticket(*ticket, DR_ASSET, path + (*path == '/'), strlen(path) - (*path == '/'));
    g_free(path);
}

typedef struct { uint64_t ticket; uint32_t status; char *mime; uint8_t *data; size_t len; } AssetAnswer;

static gboolean finish_asset(gpointer p) {
    AssetAnswer *a = p;
    WebKitURISchemeRequest *req = g_hash_table_lookup(assets, &a->ticket);
    if (req) {
        answer(req, (int)a->status, a->mime, a->data, a->len, free, FALSE);
        g_hash_table_remove(assets, &a->ticket);
    } else {
        free(a->data);
    }
    free(a->mime);
    g_free(a);
    return G_SOURCE_REMOVE;
}

void dr_asset_done(uint64_t ticket, uint32_t status, const uint8_t *mime, size_t mime_len, const uint8_t *data, size_t len) {
    AssetAnswer *a = g_new(AssetAnswer, 1);
    *a = (AssetAnswer){ ticket, status, dr_copy(mime, mime_len), (uint8_t *)dr_copy(data, len), len };
    g_idle_add_full(G_PRIORITY_DEFAULT, finish_asset, a, NULL);
}

static gboolean run_script(gpointer p) {
    if (view) webkit_web_view_evaluate_javascript(view, p, -1, NULL, NULL, NULL, NULL, NULL);
    free(p);
    return G_SOURCE_REMOVE;
}

void dr_post(const uint8_t *js, size_t len) { g_idle_add_full(G_PRIORITY_DEFAULT, run_script, dr_copy(js, len), NULL); }

static void on_message(WebKitUserContentManager *m, WebKitJavascriptResult *r, gpointer data) {
    (void)m; (void)data;
    char *text = jsc_value_to_string(webkit_javascript_result_get_js_value(r));
    dr_enqueue(DR_MESSAGE, text, strlen(text), NULL);
    g_free(text);
}

// The window shows the app and nothing else. Links go through `openUrl`.
static gboolean on_policy(WebKitWebView *v, WebKitPolicyDecision *d, WebKitPolicyDecisionType type, gpointer data) {
    (void)v; (void)data;
    if (type == WEBKIT_POLICY_DECISION_TYPE_RESPONSE) return FALSE;
    WebKitNavigationAction *a = webkit_navigation_policy_decision_get_navigation_action(WEBKIT_NAVIGATION_POLICY_DECISION(d));
    const char *uri = webkit_uri_request_get_uri(webkit_navigation_action_get_request(a));
    if (type == WEBKIT_POLICY_DECISION_TYPE_NAVIGATION_ACTION && g_str_has_prefix(uri, "tauri://localhost/")) return FALSE;
    webkit_policy_decision_ignore(d);
    return TRUE;
}

static gboolean deny(WebKitWebView *v, WebKitPermissionRequest *r, gpointer data) {
    (void)v; (void)data;
    webkit_permission_request_deny(r);
    return TRUE;
}

// ---- the window ----

static void restore_place(void) {
    int w = 1100, h = 780, x = -1, y = -1, max = 0;
    FILE *f = fopen(state_path, "r");
    if (f) {
        int a, b, c, d, e;
        if (fscanf(f, "%d %d %d %d %d", &a, &b, &c, &d, &e) == 5 && a >= 200 && b >= 200 && a < 20000 && b < 20000) { w = a; h = b; x = c; y = d; max = e; }
        fclose(f);
    }
    gtk_window_set_default_size(GTK_WINDOW(window), w, h);
    // A place on a screen that is gone would hide the window.
    GdkMonitor *m = x >= 0 ? gdk_display_get_monitor_at_point(gdk_display_get_default(), x, y) : NULL;
    GdkRectangle area;
    if (m) {
        gdk_monitor_get_geometry(m, &area);
        if (x >= area.x && y >= area.y && x < area.x + area.width && y < area.y + area.height) gtk_window_move(GTK_WINDOW(window), x, y);
    }
    if (max) gtk_window_maximize(GTK_WINDOW(window));
}

static gboolean on_close(GtkWidget *w, GdkEvent *e, gpointer data) {
    (void)e; (void)data;
    int width, height, x, y;
    gtk_window_get_size(GTK_WINDOW(w), &width, &height);
    gtk_window_get_position(GTK_WINDOW(w), &x, &y);
    FILE *f = fopen(state_path, "w");
    if (f) {
        fprintf(f, "%d %d %d %d %d\n", width, height, x, y, gtk_window_is_maximized(GTK_WINDOW(w)) ? 1 : 0);
        fclose(f);
    }
    return FALSE;
}

static void on_destroy(GtkWidget *w, gpointer data) {
    (void)w; (void)data;
    view = NULL;
    gtk_main_quit();
}

static char *bridge(void) {
    GString *s = g_string_new(dr_bridge_js);
    g_string_replace(s, "__DR_POST__", "(text) => window.webkit.messageHandlers.dr.postMessage(text)", 1);
    g_string_replace(s, "__DR_HTTP_ASSETS__", "false", 1);
    return g_string_free(s, FALSE);
}

int32_t dr_run(const uint8_t *state, size_t state_len, int32_t devtools) {
    g_set_prgname("dynasty-reader");
    if (!gtk_init_check(NULL, NULL)) { fprintf(stderr, "DynastyReader needs a display.\n"); dr_close_queue(); return 1; }
    state_path = dr_copy(state, state_len);
    assets = g_hash_table_new_full(g_int64_hash, g_int64_equal, g_free, g_object_unref);

    // Settings the page keeps itself stay where the Tauri build put them.
    char *data_dir = g_build_filename(g_get_user_data_dir(), "com.dynasty-scans-reader", NULL);
    char *cache_dir = g_build_filename(g_get_user_cache_dir(), "com.dynasty-scans-reader", NULL);
    WebKitWebsiteDataManager *store = webkit_website_data_manager_new("base-data-directory", data_dir, "base-cache-directory", cache_dir, NULL);
    WebKitWebContext *ctx = webkit_web_context_new_with_website_data_manager(store);
    WebKitSecurityManager *sec = webkit_web_context_get_security_manager(ctx);
    for (int i = 0; i < 2; i++) {
        const char *scheme = i ? "asset" : "tauri";
        webkit_security_manager_register_uri_scheme_as_secure(sec, scheme);
        webkit_security_manager_register_uri_scheme_as_cors_enabled(sec, scheme);
    }
    webkit_web_context_register_uri_scheme(ctx, "tauri", on_page, NULL, NULL);
    webkit_web_context_register_uri_scheme(ctx, "asset", on_asset, NULL, NULL);

    WebKitUserContentManager *content = webkit_user_content_manager_new();
    char *js = bridge();
    WebKitUserScript *script = webkit_user_script_new(js, WEBKIT_USER_CONTENT_INJECT_TOP_FRAME, WEBKIT_USER_SCRIPT_INJECT_AT_DOCUMENT_START, NULL, NULL);
    webkit_user_content_manager_add_script(content, script);
    g_signal_connect(content, "script-message-received::dr", G_CALLBACK(on_message), NULL);
    webkit_user_content_manager_register_script_message_handler(content, "dr");

    WebKitSettings *settings = webkit_settings_new_with_settings(
        "enable-developer-extras", devtools ? TRUE : FALSE, "enable-write-console-messages-to-stdout", devtools ? TRUE : FALSE,
        "javascript-can-access-clipboard", TRUE, "enable-back-forward-navigation-gestures", FALSE, NULL);
    view = WEBKIT_WEB_VIEW(g_object_new(WEBKIT_TYPE_WEB_VIEW, "web-context", ctx, "user-content-manager", content, "settings", settings, NULL));
    g_signal_connect(view, "decide-policy", G_CALLBACK(on_policy), NULL);
    g_signal_connect(view, "permission-request", G_CALLBACK(deny), NULL);

    window = gtk_window_new(GTK_WINDOW_TOPLEVEL);
    gtk_window_set_title(GTK_WINDOW(window), "DynastyReader");
    gtk_window_set_icon_name(GTK_WINDOW(window), "dynasty-reader");
    gtk_container_add(GTK_CONTAINER(window), GTK_WIDGET(view));
    restore_place();
    g_signal_connect(window, "delete-event", G_CALLBACK(on_close), NULL);
    g_signal_connect(window, "destroy", G_CALLBACK(on_destroy), NULL);
    webkit_web_view_load_uri(view, "tauri://localhost/");
    gtk_widget_show_all(window);
    gtk_main();
    dr_close_queue();
    return 0;
}

// ---- asking the UI thread ----

typedef struct { void (*run)(void *); void *data; GMutex lock; GCond cond; gboolean done; } Ask;

static gboolean run_ask(gpointer p) {
    Ask *a = p;
    a->run(a->data);
    g_mutex_lock(&a->lock);
    a->done = TRUE;
    g_cond_signal(&a->cond);
    g_mutex_unlock(&a->lock);
    return G_SOURCE_REMOVE;
}

static void on_ui(void (*run)(void *), void *data) {
    Ask a = { .run = run, .data = data };
    g_mutex_init(&a.lock);
    g_cond_init(&a.cond);
    g_idle_add_full(G_PRIORITY_DEFAULT, run_ask, &a, NULL);
    g_mutex_lock(&a.lock);
    while (!a.done) g_cond_wait(&a.cond, &a.lock);
    g_mutex_unlock(&a.lock);
    g_mutex_clear(&a.lock);
    g_cond_clear(&a.cond);
}

static _Thread_local char last_error[512];
static void set_error(const char *text) { g_strlcpy(last_error, text, sizeof last_error); }

int64_t dr_error(uint8_t *out, size_t cap) {
    size_t n = strlen(last_error);
    memcpy(out, last_error, n < cap ? n : cap);
    return (int64_t)(n < cap ? n : cap);
}

// ---- network ----

typedef struct { SoupMessage *msg; GInputStream *in; GCancellable *stop; GThread *watch; GMutex lock; GCond cond; gint64 until; gboolean over; } Fetch;

static GMutex fetch_lock;
static GHashTable *fetches;
static uint64_t last_fetch;

// The whole request has a deadline, as it had in the Rust build.
static gpointer watch_fetch(gpointer p) {
    Fetch *f = p;
    g_mutex_lock(&f->lock);
    while (!f->over) if (!g_cond_wait_until(&f->cond, &f->lock, f->until)) { g_cancellable_cancel(f->stop); break; }
    g_mutex_unlock(&f->lock);
    return NULL;
}

static void free_fetch(Fetch *f) {
    g_mutex_lock(&f->lock);
    f->over = TRUE;
    g_cond_signal(&f->cond);
    g_mutex_unlock(&f->lock);
    g_thread_join(f->watch);
    // Cancelled first, so closing does not wait for the rest of the body.
    g_cancellable_cancel(f->stop);
    if (f->in) { g_input_stream_close(f->in, NULL, NULL); g_object_unref(f->in); }
    g_object_unref(f->msg);
    g_object_unref(f->stop);
    g_mutex_clear(&f->lock);
    g_cond_clear(&f->cond);
    g_free(f);
}

static void fetch_error(GError *e, Fetch *f) {
    set_error(g_cancellable_is_cancelled(f->stop) ? "the request timed out" : e ? e->message : "the request failed");
    g_clear_error(&e);
}

// libsoup keeps a session on one thread, so each worker has its own and reuses its connections.
static SoupSession *session(void) {
    static GPrivate mine = G_PRIVATE_INIT(g_object_unref);
    SoupSession *s = g_private_get(&mine);
    if (!s) {
        g_main_context_push_thread_default(g_main_context_new());
        s = soup_session_new_with_options("max-conns-per-host", 4, NULL);
        g_private_set(&mine, s);
    }
    return s;
}

uint64_t dr_http_open(const uint8_t *method, size_t method_len, const uint8_t *url, size_t url_len,
    const uint8_t *headers, size_t headers_len, const uint8_t *body, size_t body_len, uint64_t timeout_ms,
    uint32_t *status, int64_t *length, uint8_t *meta, size_t meta_cap, uint64_t *meta_len) {
    char *m = dr_copy(method, method_len), *u = dr_copy(url, url_len), *h = dr_copy(headers, headers_len);
    SoupMessage *msg = soup_message_new(m, u);
    free(m);
    free(u);
    if (!msg) { free(h); set_error("the address is not valid"); return 0; }
    soup_message_add_flags(msg, SOUP_MESSAGE_NO_REDIRECT);
    char *content_type = NULL;
    for (char *line = h, *next; line && *line; line = next) {
        next = strchr(line, '\n');
        if (next) *next++ = 0;
        char *value = strstr(line, ": ");
        if (!value) continue;
        *value = 0;
        value += 2;
        if (!g_ascii_strcasecmp(line, "content-type")) content_type = value;
        else soup_message_headers_replace(soup_message_get_request_headers(msg), line, value);
    }
    if (body_len) {
        GBytes *b = g_bytes_new(body, body_len);
        soup_message_set_request_body_from_bytes(msg, content_type ? content_type : "text/plain", b);
        g_bytes_unref(b);
    }
    free(h);

    Fetch *f = g_new0(Fetch, 1);
    f->msg = msg;
    f->stop = g_cancellable_new();
    f->until = g_get_monotonic_time() + (gint64)timeout_ms * 1000;
    g_mutex_init(&f->lock);
    g_cond_init(&f->cond);
    f->watch = g_thread_new("fetch-deadline", watch_fetch, f);
    GError *err = NULL;
    f->in = soup_session_send(session(), msg, f->stop, &err);
    if (!f->in) { fetch_error(err, f); free_fetch(f); return 0; }

    SoupMessageHeaders *got = soup_message_get_response_headers(msg);
    *status = soup_message_get_status(msg);
    *length = soup_message_headers_get_encoding(got) == SOUP_ENCODING_CONTENT_LENGTH ? (int64_t)soup_message_headers_get_content_length(got) : -1;
    const char *etag = soup_message_headers_get_one(got, "ETag"), *to = soup_message_headers_get_one(got, "Location");
    int n = snprintf((char *)meta, meta_cap, "%s\n%s", etag ? etag : "", to ? to : "");
    *meta_len = n < 0 ? 0 : (uint64_t)n < meta_cap ? (uint64_t)n : meta_cap - 1;

    g_mutex_lock(&fetch_lock);
    if (!fetches) fetches = g_hash_table_new_full(g_int64_hash, g_int64_equal, g_free, NULL);
    uint64_t *id = g_new(uint64_t, 1);
    *id = ++last_fetch;
    uint64_t out = *id;
    g_hash_table_insert(fetches, id, f);
    g_mutex_unlock(&fetch_lock);
    return out;
}

static Fetch *find_fetch(uint64_t id, gboolean remove) {
    g_mutex_lock(&fetch_lock);
    Fetch *f = fetches ? g_hash_table_lookup(fetches, &id) : NULL;
    if (f && remove) g_hash_table_remove(fetches, &id);
    g_mutex_unlock(&fetch_lock);
    return f;
}

int64_t dr_http_read(uint64_t id, uint8_t *out, size_t cap) {
    Fetch *f = find_fetch(id, FALSE);
    if (!f) { set_error("the response is closed"); return -1; }
    GError *err = NULL;
    gssize n = g_input_stream_read(f->in, out, cap, f->stop, &err);
    if (n < 0) fetch_error(err, f);
    return n;
}

void dr_http_close(uint64_t id) {
    Fetch *f = find_fetch(id, TRUE);
    if (f) free_fetch(f);
}

// ---- the system ----

int32_t dr_open(const uint8_t *target, size_t len) {
    char *t = dr_copy(target, len);
    char *uri = *t == '/' ? g_filename_to_uri(t, NULL, NULL) : g_strdup(t);
    GError *err = NULL;
    gboolean ok = uri && g_app_info_launch_default_for_uri(uri, NULL, &err);
    if (!ok) set_error(err ? err->message : "nothing can open it");
    g_clear_error(&err);
    g_free(uri);
    free(t);
    return ok;
}

typedef struct { uint32_t flags; char *title, *name, *filters; GString *out; gboolean several; } PickAsk;

static void run_pick(void *p) {
    PickAsk *a = p;
    GtkFileChooserAction act = a->flags & 1 ? GTK_FILE_CHOOSER_ACTION_SAVE : a->flags & 2 ? GTK_FILE_CHOOSER_ACTION_SELECT_FOLDER : GTK_FILE_CHOOSER_ACTION_OPEN;
    GtkFileChooserNative *d = gtk_file_chooser_native_new(*a->title ? a->title : NULL, GTK_WINDOW(window), act, NULL, NULL);
    GtkFileChooser *c = GTK_FILE_CHOOSER(d);
    gtk_file_chooser_set_select_multiple(c, (a->flags & 4) != 0);
    if (a->flags & 1) {
        gtk_file_chooser_set_do_overwrite_confirmation(c, TRUE);
        if (*a->name) gtk_file_chooser_set_current_name(c, a->name);
    }
    char **lines = g_strsplit(a->filters, "\n", -1);
    for (char **l = lines; *l; l++) {
        char *exts = strchr(*l, '\t');
        if (!exts) continue;
        *exts++ = 0;
        GtkFileFilter *f = gtk_file_filter_new();
        gtk_file_filter_set_name(f, *l);
        char **each = g_strsplit(exts, ",", -1);
        for (char **e = each; *e; e++) {
            char *low = g_strconcat("*.", *e, NULL), *up = g_ascii_strup(low, -1);
            gtk_file_filter_add_pattern(f, !strcmp(*e, "*") ? "*" : low);
            gtk_file_filter_add_pattern(f, !strcmp(*e, "*") ? "*" : up);
            g_free(low);
            g_free(up);
        }
        g_strfreev(each);
        gtk_file_chooser_add_filter(c, f);
    }
    g_strfreev(lines);
    if (gtk_native_dialog_run(GTK_NATIVE_DIALOG(d)) == GTK_RESPONSE_ACCEPT) {
        GSList *files = gtk_file_chooser_get_filenames(c);
        for (GSList *i = files; i; i = i->next) g_string_append_len(a->out, i->data, (gssize)strlen(i->data) + 1);
        g_slist_free_full(files, g_free);
    }
    g_object_unref(d);
}

int64_t dr_pick(uint32_t flags, const uint8_t *title, size_t title_len, const uint8_t *name, size_t name_len,
    const uint8_t *filters, size_t filters_len, uint8_t *out, size_t cap) {
    PickAsk a = { flags, dr_copy(title, title_len), dr_copy(name, name_len), dr_copy(filters, filters_len), g_string_new(NULL), FALSE };
    on_ui(run_pick, &a);
    int64_t n = a.out->len <= cap ? (int64_t)a.out->len : -1;
    if (n > 0) memcpy(out, a.out->str, a.out->len);
    if (n < 0) set_error("too many files were picked");
    g_string_free(a.out, TRUE);
    free(a.title);
    free(a.name);
    free(a.filters);
    return n;
}

static void run_clip_read(void *p) { *(char **)p = gtk_clipboard_wait_for_text(gtk_clipboard_get(GDK_SELECTION_CLIPBOARD)); }
static void run_clip_write(void *p) {
    GtkClipboard *c = gtk_clipboard_get(GDK_SELECTION_CLIPBOARD);
    gtk_clipboard_set_text(c, p, -1);
    gtk_clipboard_store(c);
}

int64_t dr_clip_read(uint8_t *out, size_t cap) {
    char *text = NULL;
    on_ui(run_clip_read, &text);
    size_t n = text ? strlen(text) : 0;
    memcpy(out, text ? text : "", n < cap ? n : cap);
    g_free(text);
    return (int64_t)n;
}

int32_t dr_clip_write(const uint8_t *text, size_t len) {
    char *t = dr_copy(text, len);
    on_ui(run_clip_write, t);
    free(t);
    return 1;
}

int32_t dr_restart(const uint8_t *path, size_t len) {
    char *p = dr_copy(path, len);
    char *argv[] = { p, NULL };
    GError *err = NULL;
    gboolean ok = g_spawn_async(NULL, argv, NULL, G_SPAWN_DEFAULT, NULL, NULL, NULL, &err);
    if (!ok) set_error(err->message);
    g_clear_error(&err);
    free(p);
    return ok;
}

void dr_set_executable(const uint8_t *path, size_t len) {
    char *p = dr_copy(path, len);
    if (chmod(p, 0755)) perror("chmod");
    free(p);
}
#endif
