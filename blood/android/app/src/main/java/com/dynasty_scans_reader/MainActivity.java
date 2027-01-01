package com.dynasty_scans_reader;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Intent;
import android.content.res.Configuration;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.JavascriptInterface;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import java.io.ByteArrayInputStream;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Map;

/** One WebView that shows the app's page and nothing else. */
public final class MainActivity extends Activity {
    // The Tauri build's addresses. The page's saved settings belong to the first one.
    private static final String PAGE_HOST = "tauri.localhost", ASSET_HOST = "asset.localhost";
    private static final String PAGE = "http://" + PAGE_HOST + "/";

    private WebView web;
    private boolean statusBarHidden;
    private boolean dark;

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        drawBehindBars();
        Blood.attach(this);
        showPage();
        configureSystemBars((getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES);
    }

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    private void showPage() {
        if ((getApplicationInfo().flags & android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0) WebView.setWebContentsDebuggingEnabled(true);
        web = new WebView(this);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        web.setBackgroundColor(Color.TRANSPARENT);
        web.setWebViewClient(new Client());
        web.addJavascriptInterface(new Post(), "__drHost");
        web.addJavascriptInterface(new ThemeBridge(this), "AndroidThemeBridge");
        setContentView(web, new ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        web.loadUrl(PAGE);
    }

    void runScript(String js) { if (web != null) web.evaluateJavascript(js, null); }

    private static final class Post {
        @JavascriptInterface
        public void post(String text) { Blood.message(text.getBytes(StandardCharsets.UTF_8)); }
    }

    private final class Client extends WebViewClient {
        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            Uri url = request.getUrl();
            String host = url.getHost(), path = url.getPath() == null ? "" : url.getPath();
            String[] mime = new String[1];
            if (PAGE_HOST.equals(host)) {
                byte[] body = Blood.page(path.getBytes(StandardCharsets.UTF_8), mime);
                return answer(body == null ? 404 : 200, mime[0], body, "Content-Security-Policy", Blood.policy());
            }
            if (ASSET_HOST.equals(host)) {
                int[] status = new int[1];
                // `getPath` has undone the page's `encodeURIComponent`. The first slash is the address's own.
                byte[] body = Blood.asset(path.substring(Math.min(1, path.length())).getBytes(StandardCharsets.UTF_8), status, mime);
                // Canvas code may read page pictures.
                return answer(body == null ? 500 : status[0], mime[0], body, "Access-Control-Allow-Origin", "http://" + PAGE_HOST);
            }
            return null;
        }

        private WebResourceResponse answer(int status, String mime, byte[] body, String header, String value) {
            String type = mime == null ? "text/plain" : mime;
            boolean text = type.startsWith("text/") || type.endsWith("json") || type.endsWith("javascript") || type.endsWith("xml");
            Map<String, String> headers = new HashMap<>();
            headers.put("X-Content-Type-Options", "nosniff");
            headers.put("Cache-Control", "no-store");
            headers.put(header, value);
            return new WebResourceResponse(type, text ? "utf-8" : null, status, status == 200 ? "OK" : "Error", headers, new ByteArrayInputStream(body == null ? new byte[0] : body));
        }

        // Links go through `openUrl`.
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            return !request.getUrl().toString().startsWith(PAGE);
        }

        // Android may end the page's process to save memory. The app starts its page again.
        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            if (view == web) {
                web = null;
                ((ViewGroup) view.getParent()).removeView(view);
                view.destroy();
                showPage();
            }
            return true;
        }
    }

    // ---- lifecycle ----

    @Override
    protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request == Blood.PICK_REQUEST) Blood.picked(result == RESULT_OK ? data : null);
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        if (web != null && web.canGoBack()) web.goBack(); else super.onBackPressed();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (web != null) web.onResume();
        if (statusBarHidden) setStatusBarVisible(false);
    }

    @Override
    protected void onPause() {
        super.onPause();
        if (web != null) web.onPause();
    }

    @Override
    protected void onDestroy() {
        Blood.detach(this);
        if (web != null) {
            ((ViewGroup) web.getParent()).removeView(web);
            web.destroy();
            web = null;
        }
        super.onDestroy();
    }

    // The manifest keeps the activity through a day/night change, so it takes the new colours itself.
    // WebView reads the theme to answer `prefers-color-scheme`.
    @Override
    public void onConfigurationChanged(Configuration now) {
        super.onConfigurationChanged(now);
        getTheme().applyStyle(R.style.Theme_dynasty_scans_reader, true);
        getWindow().setBackgroundDrawableResource(R.color.window_background);
        configureSystemBars(dark);
    }

    // ---- system bars ----

    @SuppressWarnings("deprecation")
    private void drawBehindBars() {
        Window w = getWindow();
        if (Build.VERSION.SDK_INT >= 28) {
            w.getAttributes().layoutInDisplayCutoutMode = Build.VERSION.SDK_INT >= 30
                ? android.view.WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS
                : android.view.WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
        }
        if (Build.VERSION.SDK_INT >= 30) w.setDecorFitsSystemWindows(false);
    }

    void setStatusBarVisible(boolean visible) {
        statusBarHidden = !visible;
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController c = getWindow().getInsetsController();
            if (c == null) return;
            if (visible) {
                c.show(WindowInsets.Type.statusBars());
                c.setSystemBarsBehavior(Build.VERSION.SDK_INT >= 31 ? WindowInsetsController.BEHAVIOR_DEFAULT : WindowInsetsController.BEHAVIOR_SHOW_BARS_BY_SWIPE);
            } else {
                c.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                c.hide(WindowInsets.Type.statusBars());
            }
        } else {
            applyOldFlags();
        }
    }

    @SuppressWarnings("deprecation")
    void configureSystemBars(boolean isDark) {
        dark = isDark;
        Window w = getWindow();
        w.setStatusBarColor(Color.TRANSPARENT);
        w.setNavigationBarColor(Color.TRANSPARENT);
        if (Build.VERSION.SDK_INT >= 29) {
            w.setStatusBarContrastEnforced(false);
            w.setNavigationBarContrastEnforced(false);
        }
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController c = w.getInsetsController();
            int light = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
            if (c != null) c.setSystemBarsAppearance(isDark ? 0 : light, light);
            if (statusBarHidden) setStatusBarVisible(false);
        } else {
            applyOldFlags();
        }
    }

    /** Android 9 and 10 keep all of this in one set of flags. */
    @SuppressWarnings("deprecation")
    private void applyOldFlags() {
        int f = View.SYSTEM_UI_FLAG_LAYOUT_STABLE | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION;
        if (!dark) f |= View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
        if (statusBarHidden) f |= View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY;
        getWindow().getDecorView().setSystemUiVisibility(f);
    }
}
