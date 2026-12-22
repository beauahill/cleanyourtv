package com.sportshub.tv;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.util.Log;
import android.view.KeyEvent;
import android.view.View;
import android.view.WindowManager;
import android.webkit.SslErrorHandler;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

/**
 * Shows any web page full screen over the hub, for an event such as New Year's Eve:
 * {@code sportshub://takeover?url=<url-encoded http(s) address>}. Back or Home returns to the hub.
 *
 * Any app or web page can open that link, so this WebView never gets the hub's JavaScript bridge or
 * file access. Certificate errors are never bypassed. Until the page loads the screen stays dark and
 * the load is retried.
 */
public class TakeoverActivity extends Activity {
    private static final String TAG = "SportsHubTakeover";
    private static final String KEY_URL = "takeover_url";
    private static final String KEY_USED_AT = "takeover_used_at";
    /** The hub's dock offers the last takeover for this long, then the tile goes away by itself. */
    private static final long TILE_MS = 7L * 24 * 60 * 60 * 1000;
    static final int RETRY_MS = 15000;
    private static final int BACKGROUND = Color.parseColor("#060812");

    /** True while a takeover is on screen: the hub page behind it keeps its goal horns quiet. */
    static boolean isShowing() {
        return front != null;
    }

    private static volatile TakeoverActivity front;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Runnable load = this::load;
    private WebView web;
    private String url;
    private boolean failed;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        getWindow().getDecorView().setBackgroundColor(BACKGROUND);

        web = new WebView(this);
        web.setBackgroundColor(BACKGROUND);
        web.setOverScrollMode(View.OVER_SCROLL_NEVER);
        web.setVerticalScrollBarEnabled(false);
        web.setHorizontalScrollBarEnabled(false);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setUseWideViewPort(true);
        s.setLoadWithOverviewMode(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        // Home Assistant lets browsers cache /local/ files for a month; an edited page must show up
        s.setCacheMode(WebSettings.LOAD_NO_CACHE);
        web.setWebViewClient(new Client());
        setContentView(web);
        open(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        open(intent);
    }

    private void open(Intent intent) {
        String next = pageUrl(intent == null ? null : intent.getData());
        if (next == null) {
            Log.w(TAG, "ignored: the link needs url=<http or https address>");
            if (url == null) {
                finish();
            }
            return;
        }
        url = next;
        prefs(this).edit().putString(KEY_URL, url).putLong(KEY_USED_AT, System.currentTimeMillis()).apply();
        load();
    }

    /** The http(s) page address inside a takeover link, or null if there is none. */
    static String pageUrl(Uri link) {
        if (link == null || !link.isHierarchical()) {
            return null;
        }
        String page = link.getQueryParameter("url");
        if (page == null) {
            return null;
        }
        Uri u = Uri.parse(page);
        String scheme = u.getScheme();
        boolean web = "http".equalsIgnoreCase(scheme) || "https".equalsIgnoreCase(scheme);
        return web && u.getHost() != null && !u.getHost().isEmpty() ? page : null;
    }

    /** A link that reopens the last takeover, or null if none was used lately (for the hub's tile). */
    static Intent recent(Context c) {
        SharedPreferences p = prefs(c);
        String last = p.getString(KEY_URL, null);
        if (last == null || System.currentTimeMillis() - p.getLong(KEY_USED_AT, 0) > TILE_MS) {
            return null;
        }
        return new Intent(Intent.ACTION_VIEW, Uri.parse("sportshub://takeover?url=" + Uri.encode(last)),
                c, TakeoverActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
    }

    private static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences("sportshub", MODE_PRIVATE);
    }

    // ---------------------------------------------------------------- loading and retrying

    private void load() {
        handler.removeCallbacks(load);
        failed = false;
        web.loadUrl(url);
    }

    private void retryLater(String why) {
        Log.w(TAG, "load failed: " + why + "; retrying in " + RETRY_MS / 1000 + " s");
        failed = true;
        web.setVisibility(View.INVISIBLE); // the window behind it is plain dark
        handler.removeCallbacks(load);
        handler.postDelayed(load, RETRY_MS);
    }

    private class Client extends WebViewClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            String scheme = request.getUrl().getScheme();
            return !"http".equals(scheme) && !"https".equals(scheme);
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (request.isForMainFrame()) {
                retryLater(String.valueOf(error.getDescription()));
            }
        }

        @Override
        public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
            // e.g. 502 or 404 while Home Assistant is restarting
            if (request.isForMainFrame()) {
                retryLater("HTTP " + response.getStatusCode());
            }
        }

        @Override
        public void onReceivedSslError(WebView view, SslErrorHandler ssl, SslError error) {
            ssl.cancel();
            // can clear up by itself: the stick's clock is wrong until it has synced after a boot
            if (url.equals(error.getUrl())) {
                retryLater("certificate: " + error);
            }
        }

        @Override
        public void onPageFinished(WebView view, String loaded) {
            if (!failed) {
                view.setVisibility(View.VISIBLE);
                view.requestFocus();
            }
        }
    }

    // ---------------------------------------------------------------- screen and remote

    @Override
    protected void onStart() {
        super.onStart();
        front = this;
        web.onResume();
    }

    @Override
    protected void onStop() {
        super.onStop();
        if (front == this) { // a newer takeover may already have started
            front = null;
        }
        web.onPause();
        // Home or another app is in front: end here, so the page isn't left running (and playing
        // sound) out of sight. If only the screen went off, stay, and be there when it wakes.
        if (getSystemService(PowerManager.class).isInteractive()) {
            finishAndRemoveTask();
        }
    }

    @Override
    protected void onDestroy() {
        handler.removeCallbacks(load);
        web.destroy();
        super.onDestroy();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) {
            getWindow().getDecorView().setSystemUiVisibility(
                    View.SYSTEM_UI_FLAG_LAYOUT_STABLE | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                            | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_FULLSCREEN
                            | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY);
        }
    }

    /** Back always leaves, whatever the page does with keys. */
    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        if (event.getKeyCode() == KeyEvent.KEYCODE_BACK) {
            if (event.getAction() == KeyEvent.ACTION_UP && !event.isCanceled()) {
                // go Home rather than just finish(): the takeover may have opened over YouTube
                startActivity(new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME)
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
                finishAndRemoveTask();
            }
            return true;
        }
        return super.dispatchKeyEvent(event);
    }
}
