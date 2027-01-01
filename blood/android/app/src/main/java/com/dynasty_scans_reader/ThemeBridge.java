package com.dynasty_scans_reader;

import android.content.Context;
import android.net.ConnectivityManager;
import android.os.Build;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.os.VibratorManager;
import android.view.HapticFeedbackConstants;
import android.view.View;
import android.webkit.JavascriptInterface;
import java.util.Locale;

/** {@code window.AndroidThemeBridge}, as the page knows it from the Tauri build. */
final class ThemeBridge {
    private final MainActivity activity;

    ThemeBridge(MainActivity activity) { this.activity = activity; }

    @JavascriptInterface
    public void updateTheme(boolean isDark, String color) { activity.runOnUiThread(() -> activity.configureSystemBars(isDark)); }

    @JavascriptInterface
    public void setStatusBarVisible(boolean visible) { activity.runOnUiThread(() -> activity.setStatusBarVisible(visible)); }

    @JavascriptInterface
    public void setStatusBarHidden(boolean hidden) { setStatusBarVisible(!hidden); }

    @JavascriptInterface
    public void triggerHaptic(String style) { triggerHapticAdvanced(style, 0, 0); }

    @JavascriptInterface
    public void triggerHapticAdvanced(String style, int durationMs, int amplitude) {
        activity.runOnUiThread(() -> haptic(style == null ? "" : style, durationMs, amplitude));
    }

    @JavascriptInterface
    public boolean isConnectionMetered() {
        try {
            ConnectivityManager cm = (ConnectivityManager) activity.getSystemService(Context.CONNECTIVITY_SERVICE);
            return cm != null && cm.isActiveNetworkMetered();
        } catch (RuntimeException e) {
            return false;
        }
    }

    @JavascriptInterface
    public boolean openUrl(String url) {
        String to = url == null ? "" : url.trim(), low = to.toLowerCase(Locale.ROOT);
        return (low.startsWith("http://") || low.startsWith("https://")) && Blood.openLink(activity, to);
    }

    private void haptic(String style, int durationMs, int amplitude) {
        boolean twice = style.equals("confirm") || style.equals("success");
        long ms;
        if (durationMs > 0) ms = Math.min(Math.max(durationMs, 5), 500);
        else if (twice) ms = 25;
        else if (style.equals("snap") || style.equals("lock")) ms = 40;
        else if (style.equals("page-turn")) ms = 20;
        else ms = 15;
        int amp = amplitude > 0 ? Math.min(amplitude, 255) : 255;
        if (vibrate(twice, ms, amp)) return;

        View view = activity.getWindow().getDecorView();
        view.setHapticFeedbackEnabled(true);
        view.performHapticFeedback(constantFor(style, twice), fallbackFlag());
    }

    @SuppressWarnings("deprecation")
    private boolean vibrate(boolean twice, long ms, int amp) {
        try {
            Vibrator v = Build.VERSION.SDK_INT >= 31
                ? ((VibratorManager) activity.getSystemService(Context.VIBRATOR_MANAGER_SERVICE)).getDefaultVibrator()
                : (Vibrator) activity.getSystemService(Context.VIBRATOR_SERVICE);
            if (v == null || !v.hasVibrator()) return false;
            boolean strength = v.hasAmplitudeControl();
            VibrationEffect e;
            if (twice) {
                long[] times = { 0, ms, 40, ms };
                e = strength ? VibrationEffect.createWaveform(times, new int[] { 0, amp, 0, amp }, -1) : VibrationEffect.createWaveform(times, -1);
            } else {
                e = VibrationEffect.createOneShot(ms, strength ? amp : VibrationEffect.DEFAULT_AMPLITUDE);
            }
            v.vibrate(e);
            return true;
        } catch (RuntimeException e) {
            return false;
        }
    }

    private static int constantFor(String style, boolean twice) {
        if (twice) return Build.VERSION.SDK_INT >= 30 ? HapticFeedbackConstants.CONFIRM : HapticFeedbackConstants.LONG_PRESS;
        if (style.equals("snap") || style.equals("lock")) return Build.VERSION.SDK_INT >= 34 ? HapticFeedbackConstants.DRAG_START : HapticFeedbackConstants.CONTEXT_CLICK;
        return style.equals("page-turn") ? HapticFeedbackConstants.CLOCK_TICK : HapticFeedbackConstants.KEYBOARD_TAP;
    }

    @SuppressWarnings("deprecation")
    private static int fallbackFlag() {
        return Build.VERSION.SDK_INT >= 33 ? HapticFeedbackConstants.FLAG_IGNORE_VIEW_SETTING : HapticFeedbackConstants.FLAG_IGNORE_GLOBAL_SETTING;
    }
}
