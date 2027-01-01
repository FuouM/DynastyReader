// Windows: a Win32 window, WebView2 and WinHTTP.
//
// WebView2's header is not needed. Its interfaces are fixed tables of functions, so a call names
// the place in the table. Places 0 to 2 are IUnknown's. The numbers come from the order of the
// methods in Microsoft's metadata and never change.
#ifdef _WIN32
#define COBJMACROS
#define WIN32_LEAN_AND_MEAN
#ifndef _WIN32_WINNT
#define _WIN32_WINNT 0x0A00
#endif
#include "host.h"
#include <windows.h>
#include <objbase.h>
#include <shellapi.h>
#include <shlobj.h>
#include <shobjidl.h>
#include <shlwapi.h>
#include <winhttp.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <wchar.h>

// ---- WebView2 ----

enum {
    ENV_CREATE_CONTROLLER = 3, ENV_CREATE_RESPONSE = 4,
    CTL_SET_BOUNDS = 6, CTL_MOVE_FOCUS = 12, CTL_PARENT_MOVED = 23, CTL_CLOSE = 24, CTL_GET_VIEW = 25,
    VIEW_GET_SETTINGS = 3, VIEW_NAVIGATE = 5, VIEW_ON_NAVIGATION = 7, VIEW_ON_PERMISSION = 23, VIEW_ADD_SCRIPT = 27,
    VIEW_RUN_SCRIPT = 29, VIEW_ON_MESSAGE = 34, VIEW_ON_NEW_WINDOW = 44, VIEW_ON_REQUEST = 55, VIEW_ADD_REQUEST_FILTER = 57,
    SET_STATUS_BAR = 10, SET_DEV_TOOLS = 12, SET_ZOOM_CONTROL = 18,
    MESSAGE_GET_TEXT = 5,
    REQUESTED_GET_REQUEST = 3, REQUESTED_SET_RESPONSE = 5, REQUESTED_GET_DEFERRAL = 6,
    REQUEST_GET_URI = 3,
    DEFERRAL_COMPLETE = 3,
    NAVIGATION_GET_URI = 3, NAVIGATION_SET_CANCEL = 8,
    NEW_WINDOW_SET_HANDLED = 6,
    PERMISSION_SET_STATE = 7,
};
#define AT(object, place, ...) ((HRESULT(STDMETHODCALLTYPE *)(void *, ##__VA_ARGS__))(*(void ***)(object))[place])

HRESULT STDMETHODCALLTYPE CreateCoreWebView2EnvironmentWithOptions(LPCWSTR browser, LPCWSTR user_data, void *options, void *handler);

static const wchar_t PAGE[] = L"http://tauri.localhost/";
static const wchar_t ASSET[] = L"http://asset.localhost/";

static HWND window;
static wchar_t *state_path;
static void *environment, *controller, *view;
static int want_devtools;
static int exit_code;

enum { RUN_SCRIPT = WM_APP + 1, FINISH_ASSET };

static wchar_t *wide(const char *s, size_t len) {
    int n = len ? MultiByteToWideChar(CP_UTF8, 0, s, (int)len, NULL, 0) : 0;
    wchar_t *w = calloc((size_t)n + 1, sizeof *w);
    if (!w) abort();
    if (n) MultiByteToWideChar(CP_UTF8, 0, s, (int)len, w, n);
    return w;
}

static char *narrow(const wchar_t *w) {
    int n = WideCharToMultiByte(CP_UTF8, 0, w, -1, NULL, 0, NULL, NULL);
    char *s = calloc((size_t)n + 1, 1);
    if (!s) abort();
    if (n) WideCharToMultiByte(CP_UTF8, 0, w, -1, s, n, NULL, NULL);
    return s;
}

static void release(void *object) { if (object) IUnknown_Release((IUnknown *)object); }

// Our callbacks live as long as the program, so their counts never matter.
typedef struct { void **table; IID iid; } Callback;

static HRESULT STDMETHODCALLTYPE callback_query(void *self, REFIID iid, void **out) {
    Callback *c = self;
    if (IsEqualIID(iid, &c->iid) || IsEqualIID(iid, &IID_IUnknown)) { *out = self; return S_OK; }
    *out = NULL;
    return E_NOINTERFACE;
}
static ULONG STDMETHODCALLTYPE callback_count(void *self) { (void)self; return 1; }

#define CALLBACK_OBJECT(name, invoke, ...) \
    static void *name##_table[] = { (void *)callback_query, (void *)callback_count, (void *)callback_count, (void *)invoke }; \
    static Callback name = { name##_table, __VA_ARGS__ }

static void *make_response(const void *data, size_t len, int status, const char *mime, int page) {
    wchar_t head[2048];
    wchar_t *type = wide(mime, strlen(mime)), *csp = wide(DR_CSP, strlen(DR_CSP));
    _snwprintf(head, 2047, page ? L"Content-Type: %ls\r\nX-Content-Type-Options: nosniff\r\nContent-Security-Policy: %ls" : L"Content-Type: %ls\r\nX-Content-Type-Options: nosniff\r\nAccess-Control-Allow-Origin: http://tauri.localhost", type, csp);
    head[2047] = 0;
    IStream *in = SHCreateMemStream(data, (UINT)len);
    void *res = NULL;
    AT(environment, ENV_CREATE_RESPONSE, IStream *, int, LPCWSTR, LPCWSTR, void **)(environment, in, status, status == 200 ? L"OK" : L"Not Found", head, &res);
    release(in);
    free(type);
    free(csp);
    return res;
}

typedef struct Asset { struct Asset *next; uint64_t ticket; void *args, *deferral; } Asset;
static Asset *assets;

static HRESULT STDMETHODCALLTYPE on_request(void *self, void *sender, void *args) {
    (void)self; (void)sender;
    void *req = NULL;
    LPWSTR uri = NULL;
    AT(args, REQUESTED_GET_REQUEST, void **)(args, &req);
    if (!req) return S_OK;
    AT(req, REQUEST_GET_URI, LPWSTR *)(req, &uri);
    release(req);
    if (!uri) return S_OK;
    wchar_t *end = wcspbrk(uri, L"?#");
    if (end) *end = 0;
    if (!wcsncmp(uri, ASSET, wcslen(ASSET))) {
        static uint64_t last;
        Asset *a = calloc(1, sizeof *a);
        if (a && SUCCEEDED(AT(args, REQUESTED_GET_DEFERRAL, void **)(args, &a->deferral))) {
            // Tickets for pictures live apart from messages, above 2^32.
            a->ticket = (1ull << 32) + ++last;
            a->args = args;
            IUnknown_AddRef((IUnknown *)args);
            a->next = assets;
            assets = a;
            char *path = narrow(uri + wcslen(ASSET));
            dr_unescape(path);
            dr_enqueue_ticket(a->ticket, DR_ASSET, path, strlen(path));
            free(path);
        } else free(a);
    } else if (!wcsncmp(uri, PAGE, wcslen(PAGE))) {
        char *path = narrow(uri + wcslen(PAGE) - 1);
        size_t len = 0;
        uint8_t *bytes = !strncmp(path, "/__dr/", 6) ? dr_release(strtoull(path + 6, NULL, 10), &len) : NULL;
        const DrFile *f = bytes ? NULL : dr_find_file(path);
        void *res = bytes ? make_response(bytes, len, 200, "application/octet-stream", 1)
            : f ? make_response(f->data, f->len, 200, f->mime, 1) : make_response("not found", 9, 404, "text/plain", 1);
        if (res) AT(args, REQUESTED_SET_RESPONSE, void *)(args, res);
        release(res);
        free(bytes);
        free(path);
    }
    CoTaskMemFree(uri);
    return S_OK;
}

typedef struct { uint64_t ticket; uint32_t status; char *mime; uint8_t *data; size_t len; } AssetAnswer;

static void finish_asset(AssetAnswer *w) {
    Asset **at = &assets;
    while (*at && (*at)->ticket != w->ticket) at = &(*at)->next;
    Asset *a = *at;
    if (a) {
        *at = a->next;
        void *res = make_response(w->data, w->len, (int)w->status, w->mime, 0);
        if (res) AT(a->args, REQUESTED_SET_RESPONSE, void *)(a->args, res);
        release(res);
        AT(a->deferral, DEFERRAL_COMPLETE)(a->deferral);
        release(a->deferral);
        release(a->args);
        free(a);
    }
    free(w->mime);
    free(w->data);
    free(w);
}

void dr_asset_done(uint64_t ticket, uint32_t status, const uint8_t *mime, size_t mime_len, const uint8_t *data, size_t len) {
    AssetAnswer *a = malloc(sizeof *a);
    if (!a) return;
    *a = (AssetAnswer){ ticket, status, dr_copy(mime, mime_len), (uint8_t *)dr_copy(data, len), len };
    if (!PostMessageW(window, FINISH_ASSET, 0, (LPARAM)a)) { free(a->mime); free(a->data); free(a); }
}

void dr_post(const uint8_t *js, size_t len) {
    wchar_t *w = wide((const char *)js, len);
    if (!window || !PostMessageW(window, RUN_SCRIPT, 0, (LPARAM)w)) free(w);
}

static HRESULT STDMETHODCALLTYPE on_message(void *self, void *sender, void *args) {
    (void)self; (void)sender;
    LPWSTR text = NULL;
    if (FAILED(AT(args, MESSAGE_GET_TEXT, LPWSTR *)(args, &text)) || !text) return S_OK;
    char *s = narrow(text);
    dr_enqueue(DR_MESSAGE, s, strlen(s), NULL);
    free(s);
    CoTaskMemFree(text);
    return S_OK;
}

// The window shows the app and nothing else. Links go through `openUrl`.
static HRESULT STDMETHODCALLTYPE on_navigation(void *self, void *sender, void *args) {
    (void)self; (void)sender;
    LPWSTR uri = NULL;
    AT(args, NAVIGATION_GET_URI, LPWSTR *)(args, &uri);
    if (!uri || wcsncmp(uri, PAGE, wcslen(PAGE))) AT(args, NAVIGATION_SET_CANCEL, BOOL)(args, TRUE);
    CoTaskMemFree(uri);
    return S_OK;
}
static HRESULT STDMETHODCALLTYPE on_new_window(void *self, void *sender, void *args) {
    (void)self; (void)sender;
    return AT(args, NEW_WINDOW_SET_HANDLED, BOOL)(args, TRUE);
}
static HRESULT STDMETHODCALLTYPE on_permission(void *self, void *sender, void *args) {
    (void)self; (void)sender;
    return AT(args, PERMISSION_SET_STATE, int)(args, 2); // deny
}

CALLBACK_OBJECT(message_callback, on_message, { 0x57213f19, 0x00e6, 0x49fa, { 0x8e, 0x07, 0x89, 0x8e, 0xa0, 0x1e, 0xcb, 0xd2 } });
CALLBACK_OBJECT(request_callback, on_request, { 0xab00b74c, 0x15f1, 0x4646, { 0x80, 0xe8, 0xe7, 0x63, 0x41, 0xd2, 0x5d, 0x71 } });
CALLBACK_OBJECT(navigation_callback, on_navigation, { 0x9adbe429, 0xf36d, 0x432b, { 0x9d, 0xdc, 0xf8, 0x88, 0x1f, 0xbd, 0x76, 0xe3 } });
CALLBACK_OBJECT(new_window_callback, on_new_window, { 0xd4c185fe, 0xc81c, 0x4989, { 0x97, 0xaf, 0x2d, 0x3f, 0xa7, 0xab, 0x56, 0x51 } });
CALLBACK_OBJECT(permission_callback, on_permission, { 0x15e1c6a3, 0xc72a, 0x4df3, { 0x91, 0xd7, 0xd0, 0x97, 0xfb, 0xec, 0x6b, 0xfd } });

static void no_webview(HRESULT hr) {
    wchar_t text[512];
    _snwprintf(text, 511, L"DynastyReader needs the Microsoft Edge WebView2 Runtime, and it could not start (0x%08lX).\n\nGet it from https://developer.microsoft.com/microsoft-edge/webview2/ and start DynastyReader again.", (unsigned long)hr);
    text[511] = 0;
    fwprintf(stderr, L"%ls\n", text);
    if (!GetEnvironmentVariableW(L"DR_NO_DIALOGS", NULL, 0)) MessageBoxW(window, text, L"DynastyReader", MB_ICONERROR | MB_OK);
    exit_code = 1;
    DestroyWindow(window);
}

static void fit(void) {
    RECT r;
    if (!controller) return;
    GetClientRect(window, &r);
    AT(controller, CTL_SET_BOUNDS, RECT)(controller, r);
}

static char *replaced(char *text, const char *what, const char *with) {
    char *at = strstr(text, what);
    if (!at) return text;
    size_t before = (size_t)(at - text), rest = strlen(at + strlen(what)), mid = strlen(with);
    char *out = malloc(before + mid + rest + 1);
    if (!out) abort();
    memcpy(out, text, before);
    memcpy(out + before, with, mid);
    memcpy(out + before + mid, at + strlen(what), rest + 1);
    free(text);
    return out;
}

static HRESULT STDMETHODCALLTYPE on_controller(void *self, HRESULT hr, void *made) {
    (void)self;
    if (!window) return S_OK;
    if (FAILED(hr) || !made) { no_webview(hr); return S_OK; }
    controller = made;
    IUnknown_AddRef((IUnknown *)made);
    AT(controller, CTL_GET_VIEW, void **)(controller, &view);
    if (!view) { no_webview(E_FAIL); return S_OK; }

    void *settings = NULL;
    AT(view, VIEW_GET_SETTINGS, void **)(view, &settings);
    if (settings) {
        AT(settings, SET_DEV_TOOLS, BOOL)(settings, want_devtools ? TRUE : FALSE);
        AT(settings, SET_STATUS_BAR, BOOL)(settings, FALSE);
        AT(settings, SET_ZOOM_CONTROL, BOOL)(settings, FALSE);
        release(settings);
    }
    int64_t token;
    AT(view, VIEW_ON_NAVIGATION, void *, int64_t *)(view, &navigation_callback, &token);
    AT(view, VIEW_ON_PERMISSION, void *, int64_t *)(view, &permission_callback, &token);
    AT(view, VIEW_ON_NEW_WINDOW, void *, int64_t *)(view, &new_window_callback, &token);
    AT(view, VIEW_ON_MESSAGE, void *, int64_t *)(view, &message_callback, &token);
    AT(view, VIEW_ON_REQUEST, void *, int64_t *)(view, &request_callback, &token);
    AT(view, VIEW_ADD_REQUEST_FILTER, LPCWSTR, int)(view, L"http://tauri.localhost/*", 0);
    AT(view, VIEW_ADD_REQUEST_FILTER, LPCWSTR, int)(view, L"http://asset.localhost/*", 0);

    char *js = dr_copy((const uint8_t *)dr_bridge_js, strlen(dr_bridge_js));
    js = replaced(js, "__DR_POST__", "(text) => window.chrome.webview.postMessage(text)");
    js = replaced(js, "__DR_HTTP_ASSETS__", "true");
    wchar_t *w = wide(js, strlen(js));
    AT(view, VIEW_ADD_SCRIPT, LPCWSTR, void *)(view, w, NULL);
    free(w);
    free(js);
    fit();
    AT(view, VIEW_NAVIGATE, LPCWSTR)(view, PAGE);
    AT(controller, CTL_MOVE_FOCUS, int)(controller, 0);
    return S_OK;
}
CALLBACK_OBJECT(controller_callback, on_controller, { 0x6c4819f3, 0xc9b7, 0x4260, { 0x81, 0x27, 0xc9, 0xf5, 0xbd, 0xe7, 0xf6, 0x8c } });

static HRESULT STDMETHODCALLTYPE on_environment(void *self, HRESULT hr, void *made) {
    (void)self;
    if (!window) return S_OK;
    if (FAILED(hr) || !made) { no_webview(hr); return S_OK; }
    environment = made;
    IUnknown_AddRef((IUnknown *)made);
    hr = AT(environment, ENV_CREATE_CONTROLLER, HWND, void *)(environment, window, &controller_callback);
    if (FAILED(hr)) no_webview(hr);
    return S_OK;
}
CALLBACK_OBJECT(environment_callback, on_environment, { 0x4e8a3389, 0xc9d8, 0x4bd2, { 0xb6, 0xb5, 0x12, 0x4f, 0xee, 0x6c, 0xc1, 0x4d } });

// ---- the window ----

static void save_place(void) {
    WINDOWPLACEMENT p = { .length = sizeof p };
    if (!GetWindowPlacement(window, &p)) return;
    FILE *f = _wfopen(state_path, L"w");
    if (!f) return;
    RECT r = p.rcNormalPosition;
    fprintf(f, "%ld %ld %ld %ld %d\n", r.right - r.left, r.bottom - r.top, r.left, r.top, IsZoomed(window) || (p.flags & WPF_RESTORETOMAXIMIZED) ? 1 : 0);
    fclose(f);
}

static void show_in_place(void) {
    int w, h, x, y, max;
    FILE *f = _wfopen(state_path, L"r");
    int known = f && fscanf(f, "%d %d %d %d %d", &w, &h, &x, &y, &max) == 5 && w >= 200 && h >= 200 && w < 20000 && h < 20000;
    if (f) fclose(f);
    if (known) {
        RECT r = { x, y, x + w, y + h };
        // A place on a screen that is gone would hide the window.
        if (MonitorFromRect(&r, MONITOR_DEFAULTTONULL)) {
            WINDOWPLACEMENT p = { .length = sizeof p, .showCmd = max ? SW_SHOWMAXIMIZED : SW_SHOWNORMAL, .rcNormalPosition = r };
            if (SetWindowPlacement(window, &p)) return;
        }
        SetWindowPos(window, NULL, 0, 0, w, h, SWP_NOMOVE | SWP_NOZORDER);
        ShowWindow(window, max ? SW_SHOWMAXIMIZED : SW_SHOWNORMAL);
        return;
    }
    UINT dpi = GetDpiForWindow(window);
    if (!dpi) dpi = 96;
    RECT r = { 0, 0, MulDiv(1100, dpi, 96), MulDiv(780, dpi, 96) };
    AdjustWindowRectExForDpi(&r, WS_OVERLAPPEDWINDOW, FALSE, 0, dpi);
    SetWindowPos(window, NULL, 0, 0, r.right - r.left, r.bottom - r.top, SWP_NOMOVE | SWP_NOZORDER);
    ShowWindow(window, SW_SHOWNORMAL);
}

static LRESULT CALLBACK on_window(HWND w, UINT msg, WPARAM wp, LPARAM lp) {
    switch (msg) {
    case RUN_SCRIPT:
        if (view) AT(view, VIEW_RUN_SCRIPT, LPCWSTR, void *)(view, (LPCWSTR)lp, NULL);
        free((void *)lp);
        return 0;
    case FINISH_ASSET:
        finish_asset((AssetAnswer *)lp);
        return 0;
    case WM_SIZE:
        if (wp != SIZE_MINIMIZED) fit();
        return 0;
    case WM_MOVE:
        if (controller) AT(controller, CTL_PARENT_MOVED)(controller);
        return 0;
    case WM_SETFOCUS:
        if (controller) AT(controller, CTL_MOVE_FOCUS, int)(controller, 0);
        return 0;
    case WM_DPICHANGED: {
        const RECT *r = (const RECT *)lp;
        SetWindowPos(w, NULL, r->left, r->top, r->right - r->left, r->bottom - r->top, SWP_NOZORDER | SWP_NOACTIVATE);
        return 0;
    }
    case WM_ENDSESSION:
        if (wp) save_place();
        return 0;
    case WM_CLOSE:
        save_place();
        DestroyWindow(w);
        return 0;
    case WM_DESTROY:
        window = NULL;
        if (controller) AT(controller, CTL_CLOSE)(controller);
        release(view);
        release(controller);
        release(environment);
        view = controller = environment = NULL;
        PostQuitMessage(0);
        return 0;
    }
    return DefWindowProcW(w, msg, wp, lp);
}

int32_t dr_run(const uint8_t *state, size_t state_len, int32_t devtools) {
    state_path = wide((const char *)state, state_len);
    want_devtools = devtools;
    SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    HRESULT com = CoInitializeEx(NULL, COINIT_APARTMENTTHREADED);

    HINSTANCE self = GetModuleHandleW(NULL);
    WNDCLASSEXW c = {
        .cbSize = sizeof c, .lpfnWndProc = on_window, .hInstance = self, .lpszClassName = L"DynastyReader",
        .hCursor = LoadCursorW(NULL, (LPCWSTR)IDC_ARROW), .hbrBackground = (HBRUSH)(COLOR_WINDOW + 1),
        // The build puts the icon in the program as number 1.
        .hIcon = LoadImageW(self, MAKEINTRESOURCEW(1), IMAGE_ICON, GetSystemMetrics(SM_CXICON), GetSystemMetrics(SM_CYICON), 0),
        .hIconSm = LoadImageW(self, MAKEINTRESOURCEW(1), IMAGE_ICON, GetSystemMetrics(SM_CXSMICON), GetSystemMetrics(SM_CYSMICON), 0),
    };
    RegisterClassExW(&c);
    window = CreateWindowExW(0, c.lpszClassName, L"DynastyReader", WS_OVERLAPPEDWINDOW, CW_USEDEFAULT, CW_USEDEFAULT, 1100, 780, NULL, NULL, self, NULL);
    if (!window) { dr_close_queue(); return 1; }
    show_in_place();

    // Tauri turns these off too: a floating toolbar over selected text, and SmartScreen on our own pages.
    if (!GetEnvironmentVariableW(L"WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", NULL, 0))
        SetEnvironmentVariableW(L"WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", L"--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection");
    // Settings the page keeps itself stay where the Tauri build put them.
    PWSTR local = NULL;
    wchar_t dir[1024] = L"";
    if (SUCCEEDED(SHGetKnownFolderPath(&FOLDERID_LocalAppData, 0, NULL, &local))) _snwprintf(dir, 1023, L"%ls\\com.dynasty-scans-reader", local);
    CoTaskMemFree(local);
    HRESULT hr = CreateCoreWebView2EnvironmentWithOptions(NULL, *dir ? dir : NULL, NULL, &environment_callback);
    if (FAILED(hr) && window) no_webview(hr);

    MSG m;
    while (GetMessageW(&m, NULL, 0, 0) > 0) { TranslateMessage(&m); DispatchMessageW(&m); }
    dr_close_queue();
    if (SUCCEEDED(com)) CoUninitialize();
    return exit_code;
}

// ---- errors ----

static _Thread_local char last_error[512];

static void set_error(const char *text) { snprintf(last_error, sizeof last_error, "%s", text); }

static void set_win_error(DWORD code) {
    if (code == ERROR_WINHTTP_TIMEOUT || code == WSAETIMEDOUT) { set_error("the request timed out"); return; }
    wchar_t text[400];
    HMODULE http = GetModuleHandleW(L"winhttp.dll");
    DWORD n = FormatMessageW(FORMAT_MESSAGE_FROM_SYSTEM | FORMAT_MESSAGE_FROM_HMODULE | FORMAT_MESSAGE_IGNORE_INSERTS, http, code, 0, text, 399, NULL);
    while (n && (text[n - 1] == L'\n' || text[n - 1] == L'\r' || text[n - 1] == L' ' || text[n - 1] == L'.')) n--;
    text[n] = 0;
    char *s = narrow(text);
    if (*s) snprintf(last_error, sizeof last_error, "%s (%lu)", s, (unsigned long)code);
    else snprintf(last_error, sizeof last_error, "Windows error %lu", (unsigned long)code);
    free(s);
}

int64_t dr_error(uint8_t *out, size_t cap) {
    size_t n = strlen(last_error);
    if (n > cap) n = cap;
    memcpy(out, last_error, n);
    return (int64_t)n;
}

// ---- network ----

typedef struct Fetch { struct Fetch *next; uint64_t id; HINTERNET connection, request; ULONGLONG until; } Fetch;

static SRWLOCK fetch_lock = SRWLOCK_INIT;
static Fetch *fetches;
static uint64_t last_fetch;
static HINTERNET session;
static INIT_ONCE session_once = INIT_ONCE_STATIC_INIT;

#ifndef WINHTTP_FLAG_SECURE_PROTOCOL_TLS1_3
#define WINHTTP_FLAG_SECURE_PROTOCOL_TLS1_3 0x00002000
#endif
#ifndef WINHTTP_OPTION_ENABLE_HTTP_PROTOCOL
#define WINHTTP_OPTION_ENABLE_HTTP_PROTOCOL 133
#define WINHTTP_PROTOCOL_FLAG_HTTP2 1
#endif

static BOOL CALLBACK open_session(PINIT_ONCE once, void *arg, void **out) {
    (void)once; (void)arg; (void)out;
    session = WinHttpOpen(NULL, WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY, WINHTTP_NO_PROXY_NAME, WINHTTP_NO_PROXY_BYPASS, 0);
    if (!session) return TRUE;
    DWORD tls = WINHTTP_FLAG_SECURE_PROTOCOL_TLS1_2 | WINHTTP_FLAG_SECURE_PROTOCOL_TLS1_3;
    if (!WinHttpSetOption(session, WINHTTP_OPTION_SECURE_PROTOCOLS, &tls, sizeof tls)) {
        // Before Windows 11 there may be no TLS 1.3.
        tls = WINHTTP_FLAG_SECURE_PROTOCOL_TLS1_2;
        WinHttpSetOption(session, WINHTTP_OPTION_SECURE_PROTOCOLS, &tls, sizeof tls);
    }
    DWORD h2 = WINHTTP_PROTOCOL_FLAG_HTTP2;
    WinHttpSetOption(session, WINHTTP_OPTION_ENABLE_HTTP_PROTOCOL, &h2, sizeof h2);
    return TRUE;
}

// The whole request has a deadline, as it had in the Rust build. Each wait gets what is left.
static int give_time(Fetch *f) {
    ULONGLONG now = GetTickCount64();
    if (now >= f->until) { set_error("the request timed out"); return 0; }
    ULONGLONG left = f->until - now;
    int ms = left > 0x7fffffff ? 0x7fffffff : (int)left;
    WinHttpSetTimeouts(f->request, ms, ms, ms, ms);
    // The wait for the first line of an answer has its own limit, 90 s unless set.
    DWORD first = (DWORD)ms;
    WinHttpSetOption(f->request, WINHTTP_OPTION_RECEIVE_RESPONSE_TIMEOUT, &first, sizeof first);
    return 1;
}

static void free_fetch(Fetch *f) {
    if (f->request) WinHttpCloseHandle(f->request);
    if (f->connection) WinHttpCloseHandle(f->connection);
    free(f);
}

static char *header_text(HINTERNET request, DWORD which) {
    DWORD size = 0;
    WinHttpQueryHeaders(request, which, WINHTTP_HEADER_NAME_BY_INDEX, WINHTTP_NO_OUTPUT_BUFFER, &size, WINHTTP_NO_HEADER_INDEX);
    if (GetLastError() != ERROR_INSUFFICIENT_BUFFER) return NULL;
    wchar_t *w = calloc(1, size + sizeof *w);
    char *s = w && WinHttpQueryHeaders(request, which, WINHTTP_HEADER_NAME_BY_INDEX, w, &size, WINHTTP_NO_HEADER_INDEX) ? narrow(w) : NULL;
    free(w);
    return s;
}

uint64_t dr_http_open(const uint8_t *method, size_t method_len, const uint8_t *url, size_t url_len,
    const uint8_t *headers, size_t headers_len, const uint8_t *body, size_t body_len, uint64_t timeout_ms,
    uint32_t *status, int64_t *length, uint8_t *meta, size_t meta_cap, uint64_t *meta_len) {
    InitOnceExecuteOnce(&session_once, open_session, NULL, NULL);
    if (!session) { set_error("WinHTTP could not start"); return 0; }
    wchar_t *m = wide((const char *)method, method_len), *u = wide((const char *)url, url_len), *host = NULL;
    Fetch *f = calloc(1, sizeof *f);
    uint64_t id = 0;
    if (!f) abort();
    f->until = GetTickCount64() + timeout_ms;

    URL_COMPONENTS parts = { .dwStructSize = sizeof parts, .dwSchemeLength = (DWORD)-1, .dwHostNameLength = (DWORD)-1, .dwUrlPathLength = (DWORD)-1, .dwExtraInfoLength = (DWORD)-1 };
    if (!WinHttpCrackUrl(u, 0, 0, &parts)) { set_error("the address is not valid"); goto out; }
    host = calloc(parts.dwHostNameLength + 1, sizeof *host);
    if (!host) abort();
    memcpy(host, parts.lpszHostName, parts.dwHostNameLength * sizeof *host);
    wchar_t *fragment = wcschr(parts.lpszUrlPath, L'#');
    if (fragment) *fragment = 0;

    f->connection = WinHttpConnect(session, host, parts.nPort, 0);
    // Blood has already escaped the address, so it goes out as it is.
    if (f->connection) f->request = WinHttpOpenRequest(f->connection, m, *parts.lpszUrlPath ? parts.lpszUrlPath : L"/", NULL, WINHTTP_NO_REFERER, WINHTTP_DEFAULT_ACCEPT_TYPES,
        WINHTTP_FLAG_ESCAPE_DISABLE | (parts.nScheme == INTERNET_SCHEME_HTTPS ? WINHTTP_FLAG_SECURE : 0));
    if (!f->request) { set_win_error(GetLastError()); goto out; }
    DWORD off = WINHTTP_DISABLE_REDIRECTS | WINHTTP_DISABLE_COOKIES | WINHTTP_DISABLE_AUTHENTICATION;
    WinHttpSetOption(f->request, WINHTTP_OPTION_DISABLE_FEATURE, &off, sizeof off);

    for (const uint8_t *line = headers, *end = headers + headers_len; line < end;) {
        const uint8_t *stop = memchr(line, '\n', (size_t)(end - line));
        if (!stop) stop = end;
        if (stop > line) {
            wchar_t *h = wide((const char *)line, (size_t)(stop - line));
            WinHttpAddRequestHeaders(f->request, h, (DWORD)-1, WINHTTP_ADDREQ_FLAG_ADD | WINHTTP_ADDREQ_FLAG_REPLACE);
            free(h);
        }
        line = stop + 1;
    }
    if (!give_time(f)) goto out;
    if (!WinHttpSendRequest(f->request, WINHTTP_NO_ADDITIONAL_HEADERS, 0, body_len ? (void *)body : WINHTTP_NO_REQUEST_DATA, (DWORD)body_len, (DWORD)body_len, 0)) { set_win_error(GetLastError()); goto out; }
    if (!give_time(f)) goto out;
    if (!WinHttpReceiveResponse(f->request, NULL)) { set_win_error(GetLastError()); goto out; }

    DWORD code = 0, size = sizeof code;
    if (!WinHttpQueryHeaders(f->request, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER, WINHTTP_HEADER_NAME_BY_INDEX, &code, &size, WINHTTP_NO_HEADER_INDEX)) { set_win_error(GetLastError()); goto out; }
    *status = code;
    char *len = header_text(f->request, WINHTTP_QUERY_CONTENT_LENGTH), *etag = header_text(f->request, WINHTTP_QUERY_ETAG), *to = header_text(f->request, WINHTTP_QUERY_LOCATION);
    *length = len ? strtoll(len, NULL, 10) : -1;
    int n = snprintf((char *)meta, meta_cap, "%s\n%s", etag ? etag : "", to ? to : "");
    *meta_len = n < 0 ? 0 : (uint64_t)n < meta_cap ? (uint64_t)n : meta_cap - 1;
    free(len);
    free(etag);
    free(to);

    AcquireSRWLockExclusive(&fetch_lock);
    id = f->id = ++last_fetch;
    f->next = fetches;
    fetches = f;
    ReleaseSRWLockExclusive(&fetch_lock);
out:
    if (!id) free_fetch(f);
    free(m);
    free(u);
    free(host);
    return id;
}

static Fetch *find_fetch(uint64_t id, int remove) {
    AcquireSRWLockExclusive(&fetch_lock);
    Fetch **at = &fetches;
    while (*at && (*at)->id != id) at = &(*at)->next;
    Fetch *f = *at;
    if (f && remove) *at = f->next;
    ReleaseSRWLockExclusive(&fetch_lock);
    return f;
}

int64_t dr_http_read(uint64_t id, uint8_t *out, size_t cap) {
    Fetch *f = find_fetch(id, 0);
    if (!f) { set_error("the response is closed"); return -1; }
    if (!give_time(f)) return -1;
    // Reading waits for a full buffer, so ask first how much is here.
    DWORD ready = 0, got = 0;
    if (!WinHttpQueryDataAvailable(f->request, &ready)) { set_win_error(GetLastError()); return -1; }
    if (!ready) return 0;
    if (!WinHttpReadData(f->request, out, ready < cap ? ready : (DWORD)cap, &got)) { set_win_error(GetLastError()); return -1; }
    return got;
}

void dr_http_close(uint64_t id) {
    Fetch *f = find_fetch(id, 1);
    if (f) free_fetch(f);
}

// ---- the system ----

// Shell calls load other people's extensions, which want COM and a full stack, so they get a
// thread of their own rather than one of Blood's.
typedef struct { void (*run)(void *); void *data; } Ask;

static DWORD WINAPI run_ask(void *p) {
    Ask *a = p;
    HRESULT com = CoInitializeEx(NULL, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE);
    a->run(a->data);
    if (SUCCEEDED(com)) CoUninitialize();
    return 0;
}

static int on_own_thread(void (*run)(void *), void *data) {
    Ask a = { run, data };
    HANDLE t = CreateThread(NULL, 0, run_ask, &a, 0, NULL);
    if (!t) { set_win_error(GetLastError()); return 0; }
    WaitForSingleObject(t, INFINITE);
    CloseHandle(t);
    return 1;
}

typedef struct { wchar_t *target; DWORD error; } OpenAsk;

static void run_open(void *p) {
    OpenAsk *a = p;
    SHELLEXECUTEINFOW info = { .cbSize = sizeof info, .fMask = SEE_MASK_NOASYNC | SEE_MASK_FLAG_NO_UI, .lpVerb = L"open", .lpFile = a->target, .nShow = SW_SHOWNORMAL };
    a->error = ShellExecuteExW(&info) ? 0 : GetLastError();
}

int32_t dr_open(const uint8_t *target, size_t len) {
    OpenAsk a = { wide((const char *)target, len), 0 };
    int ok = on_own_thread(run_open, &a);
    if (ok && a.error) { set_win_error(a.error); ok = 0; }
    free(a.target);
    return ok;
}

typedef struct { uint32_t flags; wchar_t *title, *name, *filters; char *out; size_t len; HRESULT hr; } PickAsk;

static void add_path(PickAsk *a, IShellItem *item) {
    LPWSTR path = NULL;
    if (FAILED(IShellItem_GetDisplayName(item, SIGDN_FILESYSPATH, &path))) return;
    char *s = narrow(path);
    size_t n = strlen(s) + 1;
    char *more = realloc(a->out, a->len + n);
    if (!more) abort();
    memcpy(more + a->len, s, n);
    a->out = more;
    a->len += n;
    free(s);
    CoTaskMemFree(path);
}

static void run_pick(void *p) {
    PickAsk *a = p;
    IFileDialog *d = NULL;
    a->hr = CoCreateInstance(a->flags & 1 ? &CLSID_FileSaveDialog : &CLSID_FileOpenDialog, NULL, CLSCTX_INPROC_SERVER, a->flags & 1 ? &IID_IFileSaveDialog : &IID_IFileOpenDialog, (void **)&d);
    if (FAILED(a->hr)) return;
    FILEOPENDIALOGOPTIONS opts = 0;
    IFileDialog_GetOptions(d, &opts);
    opts |= FOS_FORCEFILESYSTEM | FOS_NOCHANGEDIR;
    if (a->flags & 1) opts |= FOS_OVERWRITEPROMPT;
    if (a->flags & 2) opts |= FOS_PICKFOLDERS;
    if (a->flags & 4) opts |= FOS_ALLOWMULTISELECT;
    IFileDialog_SetOptions(d, opts);
    if (*a->title) IFileDialog_SetTitle(d, a->title);
    if (*a->name) IFileDialog_SetFileName(d, a->name);

    // `name\text,ext` becomes a name and `*.ext;*.ext`.
    COMDLG_FILTERSPEC specs[16];
    wchar_t *patterns[16];
    UINT count = 0;
    wchar_t *first = NULL;
    for (wchar_t *line = a->filters, *next; *line && count < 16; line = next) {
        next = wcschr(line, L'\n');
        if (next) *next++ = 0; else next = line + wcslen(line);
        wchar_t *exts = wcschr(line, L'\t');
        if (!exts) continue;
        *exts++ = 0;
        wchar_t *pattern = calloc(wcslen(exts) * 4 + 8, sizeof *pattern);
        if (!pattern) abort();
        for (wchar_t *e = exts, *comma; *e; e = comma) {
            comma = wcschr(e, L',');
            if (comma) *comma++ = 0; else comma = e + wcslen(e);
            if (*pattern) wcscat(pattern, L";");
            wcscat(pattern, L"*.");
            wcscat(pattern, e);
            if (!first && wcscmp(e, L"*")) first = e;
        }
        patterns[count] = pattern;
        specs[count++] = (COMDLG_FILTERSPEC){ line, pattern };
    }
    if (count && !(a->flags & 2)) {
        IFileDialog_SetFileTypes(d, count, specs);
        if (first) IFileDialog_SetDefaultExtension(d, first);
    }
    a->hr = IFileDialog_Show(d, window);
    if (SUCCEEDED(a->hr)) {
        IShellItemArray *all = NULL;
        IShellItem *one = NULL;
        if (!(a->flags & 1) && SUCCEEDED(IFileOpenDialog_GetResults((IFileOpenDialog *)d, &all))) {
            DWORD n = 0;
            IShellItemArray_GetCount(all, &n);
            for (DWORD i = 0; i < n; i++) if (SUCCEEDED(IShellItemArray_GetItemAt(all, i, &one))) { add_path(a, one); IShellItem_Release(one); }
            IShellItemArray_Release(all);
        } else if (a->flags & 1 && SUCCEEDED(IFileDialog_GetResult(d, &one))) {
            add_path(a, one);
            IShellItem_Release(one);
        }
    }
    for (UINT i = 0; i < count; i++) free(patterns[i]);
    IFileDialog_Release(d);
}

int64_t dr_pick(uint32_t flags, const uint8_t *title, size_t title_len, const uint8_t *name, size_t name_len,
    const uint8_t *filters, size_t filters_len, uint8_t *out, size_t cap) {
    PickAsk a = { .flags = flags, .title = wide((const char *)title, title_len), .name = wide((const char *)name, name_len), .filters = wide((const char *)filters, filters_len) };
    int64_t n = -1;
    if (on_own_thread(run_pick, &a)) {
        if (FAILED(a.hr) && a.hr != HRESULT_FROM_WIN32(ERROR_CANCELLED)) set_win_error((DWORD)a.hr);
        else if (a.len > cap) set_error("too many files were picked");
        else { if (a.len) memcpy(out, a.out, a.len); n = (int64_t)a.len; }
    }
    free(a.out);
    free(a.title);
    free(a.name);
    free(a.filters);
    return n;
}

// Another program may hold the clipboard for a moment.
static int open_clipboard(void) {
    for (int i = 0; i < 20; i++) {
        if (OpenClipboard(window)) return 1;
        Sleep(10);
    }
    set_win_error(GetLastError());
    return 0;
}

int64_t dr_clip_read(uint8_t *out, size_t cap) {
    if (!open_clipboard()) return -1;
    int64_t n = 0;
    HANDLE h = GetClipboardData(CF_UNICODETEXT);
    const wchar_t *w = h ? GlobalLock(h) : NULL;
    if (w) {
        char *s = narrow(w);
        size_t len = strlen(s);
        memcpy(out, s, len < cap ? len : cap);
        n = (int64_t)len;
        free(s);
        GlobalUnlock(h);
    }
    CloseClipboard();
    return n;
}

int32_t dr_clip_write(const uint8_t *text, size_t len) {
    wchar_t *w = wide((const char *)text, len);
    size_t size = (wcslen(w) + 1) * sizeof *w;
    HGLOBAL h = GlobalAlloc(GMEM_MOVEABLE, size);
    int ok = 0;
    if (h) {
        memcpy(GlobalLock(h), w, size);
        GlobalUnlock(h);
        if (open_clipboard()) {
            EmptyClipboard();
            ok = SetClipboardData(CF_UNICODETEXT, h) != NULL;
            if (!ok) set_win_error(GetLastError());
            CloseClipboard();
        }
        if (!ok) GlobalFree(h);
    }
    free(w);
    return ok;
}

int32_t dr_restart(const uint8_t *path, size_t len) {
    wchar_t *p = wide((const char *)path, len);
    size_t n = wcslen(p) + 3;
    wchar_t *command = calloc(n, sizeof *command);
    if (!command) abort();
    _snwprintf(command, n, L"\"%ls\"", p);
    STARTUPINFOW start = { .cb = sizeof start };
    PROCESS_INFORMATION made;
    BOOL ok = CreateProcessW(p, command, NULL, NULL, FALSE, 0, NULL, NULL, &start, &made);
    if (ok) { CloseHandle(made.hThread); CloseHandle(made.hProcess); } else set_win_error(GetLastError());
    free(command);
    free(p);
    return ok;
}

void dr_set_executable(const uint8_t *path, size_t len) { (void)path; (void)len; }
#endif
