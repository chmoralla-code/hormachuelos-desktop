package com.hormachuelos.remote;

import android.Manifest;
import android.app.Activity;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.PictureInPictureParams;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageInstaller;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.util.Rational;
import android.view.View;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.ServiceWorkerClient;
import android.webkit.ServiceWorkerController;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONObject;

import java.io.InputStream;
import java.io.OutputStream;
import java.lang.ref.WeakReference;
import java.io.IOException;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLConnection;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Objects;
import java.util.Set;

/**
 * The whole app: one WebView on the live phone remote. Pages on the app's own
 * origin stay inside; every other address (Google sign-in, links in chats)
 * opens in the phone's browser. The page talks to the shell through
 * `window.HormaAndroid` - version, bar colour, and the in-app update.
 *
 * A copy of the phone page, built with this APK, sits in assets/app. Its
 * hashed files never change once built, so they are served from the app
 * instead of downloaded; the page itself still comes from the site, so a
 * site deploy updates the app. With no connection the app opens the copy,
 * on the same address, so pairing and sign-in stay as they are.
 */
public class MainActivity extends Activity {
    private static final int PICK_FILES = 7;
    private static final int CAMERA_ASK = 8;
    private static final int NOTIFY_ASK = 9;
    private static final String CHANNEL = "answers";
    private static final String OFFLINE = "file:///android_asset/offline.html";
    /** The phone page copy inside the APK (filled in by scripts/phone-release.mjs). */
    private static final String BUNDLE = "app";

    /** The live screen, for InstallReceiver to report a failed install to. */
    static WeakReference<MainActivity> current = new WeakReference<>(null);

    private WebView web;
    private Uri appUri;
    private ValueCallback<Uri[]> fileCallback;
    /** The page's camera request, held while Android asks the person. */
    private PermissionRequest cameraRequest;
    /** The page now showing; read from the JS bridge's own thread. */
    private volatile String pageUrl = "";
    private volatile boolean updating = false;
    /** The page shows the computer's live preview: leaving the app floats it. */
    private volatile boolean previewLive = false;
    private int notificationId = 100;
    /** Files of the built-in page copy, as paths under the app address (assets/x.js, index.html). */
    private final Set<String> bundled = new HashSet<>();
    /** The site could not be reached: the built-in copy answers for the page too. */
    private volatile boolean useBundle = false;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        current = new WeakReference<>(this);
        appUri = Uri.parse(BuildConfig.APP_URL);
        // Test builds can be inspected from the PC (chrome://inspect); the real app cannot.
        if (BuildConfig.DEBUG) WebView.setWebContentsDebuggingEnabled(true);
        web = new WebView(this);
        web.setBackgroundColor(0xFF0A0A0A);
        setContentView(web);

        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        // The QR scanner's camera preview plays without a tap.
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setUserAgentString(settings.getUserAgentString() + " HormachuelosRemote/" + BuildConfig.VERSION_NAME);
        web.addJavascriptInterface(new Bridge(), "HormaAndroid");
        web.setWebViewClient(new Client());
        web.setWebChromeClient(new Chrome());
        listBundle(BUNDLE, "");
        // The page's service worker fetches for it; those requests skip the WebViewClient.
        ServiceWorkerController.getInstance().setServiceWorkerClient(new ServiceWorkerClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebResourceRequest request) {
                return fromBundle(request);
            }
        });
        web.loadUrl(launchUrl(getIntent()));
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        if (isAuthReturn(intent) || isAppLink(intent)) web.loadUrl(launchUrl(intent));
    }

    @Override
    protected void onDestroy() {
        if (current.get() == this) current = new WeakReference<>(null);
        super.onDestroy();
    }

    /** Leaving the app while the live preview shows keeps it in a floating window. */
    @Override
    protected void onUserLeaveHint() {
        super.onUserLeaveHint();
        if (previewLive && Build.VERSION.SDK_INT < 31) {
            try {
                enterPictureInPictureMode(pipParams());
            } catch (IllegalStateException ignored) {
                // The phone has picture-in-picture turned off for this app.
            }
        }
    }

    private PictureInPictureParams pipParams() {
        PictureInPictureParams.Builder params = new PictureInPictureParams.Builder()
            .setAspectRatio(new Rational(16, 10));
        // Android 12 and later float it on the way out by itself, smoothly.
        if (Build.VERSION.SDK_INT >= 31) params.setAutoEnterEnabled(previewLive);
        return params.build();
    }

    @Override
    public void onPictureInPictureModeChanged(boolean inPip, Configuration config) {
        super.onPictureInPictureModeChanged(inPip, config);
        web.evaluateJavascript("window.hormaPip && window.hormaPip(" + inPip + ")", null);
    }

    @Override
    public void onBackPressed() {
        if (web.canGoBack()) web.goBack();
        else super.onBackPressed();
    }

    private static boolean isAuthReturn(Intent intent) {
        Uri data = intent == null ? null : intent.getData();
        return data != null && "hormachuelos-remote".equals(data.getScheme()) && "auth".equals(data.getHost());
    }

    /** A link to the app's own page, like the PC's pairing QR code (#pair=...). */
    private boolean isAppLink(Intent intent) {
        Uri data = intent == null ? null : intent.getData();
        return data != null && isApp(data);
    }

    /** The app page: a link to it as given, or carrying Google's one-time code back when sign-in returns. */
    private String launchUrl(Intent intent) {
        if (isAppLink(intent)) return intent.getData().toString();
        if (!isAuthReturn(intent)) return BuildConfig.APP_URL;
        Uri data = intent.getData();
        Uri.Builder page = appUri.buildUpon().clearQuery();
        for (String key : new String[] {"code", "error", "error_description"}) {
            String value = data.getQueryParameter(key);
            if (value != null) page.appendQueryParameter(key, value);
        }
        return page.build().toString();
    }

    private boolean isApp(Uri uri) {
        return uri != null
            && Objects.equals(uri.getScheme(), appUri.getScheme())
            && Objects.equals(uri.getHost(), appUri.getHost())
            && uri.getPort() == appUri.getPort();
    }

    private void listBundle(String dir, String prefix) {
        try {
            String[] names = getAssets().list(dir);
            if (names == null) return;
            for (String name : names) {
                String[] inner = getAssets().list(dir + "/" + name);
                if (inner != null && inner.length > 0) listBundle(dir + "/" + name, prefix + name + "/");
                else bundled.add(prefix + name);
            }
        } catch (IOException ignored) {
            // No copy inside (a test build): everything comes from the site.
        }
    }

    private static final Map<String, String> TYPES = new HashMap<>();
    static {
        TYPES.put("js", "text/javascript");
        TYPES.put("mjs", "text/javascript");
        TYPES.put("css", "text/css");
        TYPES.put("html", "text/html");
        TYPES.put("json", "application/json");
        TYPES.put("webmanifest", "application/manifest+json");
        TYPES.put("svg", "image/svg+xml");
        TYPES.put("png", "image/png");
        TYPES.put("webp", "image/webp");
        TYPES.put("wasm", "application/wasm");
        TYPES.put("woff2", "font/woff2");
    }

    private static String typeOf(String name) {
        String type = TYPES.get(name.substring(name.lastIndexOf('.') + 1).toLowerCase());
        if (type == null) type = URLConnection.guessContentTypeFromName(name);
        return type == null ? "application/octet-stream" : type;
    }

    /**
     * A file of the app page from the built-in copy, or null for the network.
     * Hashed files (assets/...) always come from the copy when it has them;
     * the page and the rest only while the site cannot be reached.
     */
    private WebResourceResponse fromBundle(WebResourceRequest request) {
        if (bundled.isEmpty() || !"GET".equals(request.getMethod()) || !isApp(request.getUrl())) return null;
        String base = appUri.getPath() == null ? "/" : appUri.getPath();
        String path = request.getUrl().getPath();
        if (path == null || !path.startsWith(base)) return null;
        String rel = path.substring(base.length());
        if (rel.isEmpty()) rel = "index.html";
        boolean immutable = rel.startsWith("assets/");
        if (!bundled.contains(rel) || (!immutable && !useBundle)) return null;
        try {
            InputStream in = getAssets().open(BUNDLE + "/" + rel);
            String type = typeOf(rel);
            WebResourceResponse response = new WebResourceResponse(type, type.startsWith("text/") ? "utf-8" : null, in);
            Map<String, String> headers = new HashMap<>();
            headers.put("Cache-Control", immutable ? "public, max-age=31536000, immutable" : "no-cache");
            response.setStatusCodeAndReasonPhrase(200, "OK");
            response.setResponseHeaders(headers);
            return response;
        } catch (IOException e) {
            return null;
        }
    }

    private void openOutside(Uri uri) {
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, uri));
        } catch (ActivityNotFoundException ignored) {
            // Nothing on the phone opens it; stay put.
        }
    }

    private class Client extends WebViewClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            if (isApp(uri) || OFFLINE.equals(uri.toString())) return false;
            openOutside(uri);
            return true;
        }

        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            return fromBundle(request);
        }

        @Override
        public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
            pageUrl = url;
            // A new page (a reload, the offline page) has shown no preview yet:
            // leaving it must not float it, and the screen may sleep again.
            previewLive = false;
            getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            if (Build.VERSION.SDK_INT >= 31) {
                try {
                    setPictureInPictureParams(pipParams());
                } catch (IllegalStateException ignored) {
                    // Picture-in-picture is off for this app.
                }
            }
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (!request.isForMainFrame()) return;
            // No connection: open the built-in copy on the same address, once.
            if (!useBundle && bundled.contains("index.html") && isApp(request.getUrl())) {
                useBundle = true;
                view.loadUrl(request.getUrl().toString());
            } else {
                view.loadUrl(OFFLINE);
            }
        }
    }

    private class Chrome extends WebChromeClient {
        /** Only the app's own page gets the camera (QR pairing), and only after Android's own ask. */
        @Override
        public void onPermissionRequest(PermissionRequest request) {
            runOnUiThread(() -> {
                boolean camera = Arrays.asList(request.getResources()).contains(PermissionRequest.RESOURCE_VIDEO_CAPTURE);
                if (!camera || !isApp(request.getOrigin())) {
                    request.deny();
                    return;
                }
                if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                    request.grant(new String[] {PermissionRequest.RESOURCE_VIDEO_CAPTURE});
                    return;
                }
                if (cameraRequest != null) cameraRequest.deny();
                cameraRequest = request;
                requestPermissions(new String[] {Manifest.permission.CAMERA}, CAMERA_ASK);
            });
        }

        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
            if (fileCallback != null) fileCallback.onReceiveValue(null);
            fileCallback = callback;
            Intent pick = params.createIntent();
            pick.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE);
            try {
                startActivityForResult(pick, PICK_FILES);
                return true;
            } catch (ActivityNotFoundException e) {
                fileCallback = null;
                return false;
            }
        }
    }

    @Override
    public void onRequestPermissionsResult(int request, String[] permissions, int[] results) {
        if (request != CAMERA_ASK || cameraRequest == null) {
            super.onRequestPermissionsResult(request, permissions, results);
            return;
        }
        if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) {
            cameraRequest.grant(new String[] {PermissionRequest.RESOURCE_VIDEO_CAPTURE});
        } else {
            cameraRequest.deny();
        }
        cameraRequest = null;
    }

    @Override
    protected void onActivityResult(int request, int result, Intent data) {
        if (request != PICK_FILES || fileCallback == null) {
            super.onActivityResult(request, result, data);
            return;
        }
        Uri[] picked = null;
        if (result == RESULT_OK && data != null) {
            if (data.getClipData() != null) {
                picked = new Uri[data.getClipData().getItemCount()];
                for (int i = 0; i < picked.length; i++) picked[i] = data.getClipData().getItemAt(i).getUri();
            } else if (data.getData() != null) {
                picked = new Uri[] {data.getData()};
            }
        }
        fileCallback.onReceiveValue(picked);
        fileCallback = null;
    }

    /** Tells the page how the update is going: downloading (percent), installing, failed. */
    void reportUpdate(String state, String detail) {
        runOnUiThread(() -> web.evaluateJavascript(
            "window.hormaUpdate && window.hormaUpdate(" + JSONObject.quote(state) + "," + JSONObject.quote(detail) + ")",
            null));
    }

    void installFailed(String message) {
        updating = false;
        reportUpdate("failed", message == null ? "The update was not installed." : message);
    }

    /** Downloads the new APK straight into an install session; Android asks the person to confirm. */
    private void downloadAndInstall(String address) {
        HttpURLConnection connection = null;
        try {
            connection = (HttpURLConnection) new URL(address).openConnection();
            connection.setConnectTimeout(15000);
            connection.setReadTimeout(30000);
            if (connection.getResponseCode() != 200) throw new Exception("The download answered " + connection.getResponseCode() + ".");
            long total = connection.getContentLengthLong();
            PackageInstaller installer = getPackageManager().getPackageInstaller();
            PackageInstaller.SessionParams params = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
            params.setAppPackageName(getPackageName());
            if (total > 0) params.setSize(total);
            int id = installer.createSession(params);
            try (PackageInstaller.Session session = installer.openSession(id)) {
                try (InputStream in = connection.getInputStream();
                     OutputStream out = session.openWrite("update.apk", 0, total > 0 ? total : -1)) {
                    byte[] buffer = new byte[64 * 1024];
                    long done = 0;
                    int last = -1;
                    for (int read; (read = in.read(buffer)) > 0; ) {
                        out.write(buffer, 0, read);
                        done += read;
                        int percent = total > 0 ? (int) (done * 100 / total) : -1;
                        if (percent != last) {
                            last = percent;
                            reportUpdate("downloading", String.valueOf(percent));
                        }
                    }
                    session.fsync(out);
                }
                Intent callback = new Intent(this, InstallReceiver.class);
                int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0);
                PendingIntent pending = PendingIntent.getBroadcast(this, id, callback, flags);
                reportUpdate("installing", "");
                session.commit(pending.getIntentSender());
            }
        } catch (Exception e) {
            installFailed(e.getMessage());
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    /** What the page may ask of the shell. Only the app's own pages are heard. */
    private class Bridge {
        private boolean trusted() {
            return isApp(Uri.parse(pageUrl));
        }

        @JavascriptInterface
        public int versionCode() {
            return BuildConfig.VERSION_CODE;
        }

        @JavascriptInterface
        public String versionName() {
            return BuildConfig.VERSION_NAME;
        }

        @JavascriptInterface
        public void setBarColor(String hex) {
            if (!trusted()) return;
            runOnUiThread(() -> {
                try {
                    int color = Color.parseColor(hex);
                    getWindow().setStatusBarColor(color);
                    getWindow().setNavigationBarColor(color);
                    boolean light = Color.luminance(color) > 0.5f;
                    View decor = getWindow().getDecorView();
                    int bits = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
                    int ui = decor.getSystemUiVisibility();
                    decor.setSystemUiVisibility(light ? ui | bits : ui & ~bits);
                } catch (IllegalArgumentException ignored) {
                    // Not a colour; keep the bars as they are.
                }
            });
        }

        /** Starts the update; false when the address is not one of ours or one is already running. */
        @JavascriptInterface
        public boolean installUpdate(String address) {
            if (!trusted() || address == null || updating) return false;
            if (!address.startsWith(BuildConfig.UPDATE_PREFIX) || !address.endsWith(".apk")) return false;
            updating = true;
            new Thread(() -> downloadAndInstall(address)).start();
            return true;
        }

        /** The page shows the live preview (or stopped): leaving the app floats it. */
        @JavascriptInterface
        public void previewLive(boolean on) {
            if (!trusted()) return;
            previewLive = on;
            if (Build.VERSION.SDK_INT >= 31) {
                runOnUiThread(() -> {
                    try {
                        setPictureInPictureParams(pipParams());
                    } catch (IllegalStateException ignored) {
                        // Picture-in-picture is off for this app.
                    }
                });
            }
        }

        /** Keep the screen on while the full-screen preview is open. */
        @JavascriptInterface
        public void keepAwake(boolean on) {
            if (!trusted()) return;
            runOnUiThread(() -> {
                if (on) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            });
        }

        /** Ask for the right to notify; true when it is already given. */
        @JavascriptInterface
        public boolean askNotify() {
            if (!trusted()) return false;
            if (Build.VERSION.SDK_INT < 33) return true;
            if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) return true;
            runOnUiThread(() -> requestPermissions(new String[] {Manifest.permission.POST_NOTIFICATIONS}, NOTIFY_ASK));
            return false;
        }

        /** One notification that opens the app; false when notifications are not allowed. */
        @JavascriptInterface
        public boolean notice(String title, String body) {
            if (!trusted() || title == null) return false;
            if (Build.VERSION.SDK_INT >= 33
                && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                return false;
            }
            NotificationManager manager = getSystemService(NotificationManager.class);
            if (manager == null) return false;
            if (manager.getNotificationChannel(CHANNEL) == null) {
                manager.createNotificationChannel(
                    new NotificationChannel(CHANNEL, "Answers and questions", NotificationManager.IMPORTANCE_DEFAULT));
            }
            Intent open = new Intent(MainActivity.this, MainActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            PendingIntent tap = PendingIntent.getActivity(
                MainActivity.this, 0, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
            Notification note = new Notification.Builder(MainActivity.this, CHANNEL)
                .setSmallIcon(android.R.drawable.ic_popup_reminder)
                .setContentTitle(title)
                .setContentText(body == null ? "" : body)
                .setStyle(new Notification.BigTextStyle().bigText(body == null ? "" : body))
                .setContentIntent(tap)
                .setAutoCancel(true)
                .build();
            manager.notify(notificationId++, note);
            return true;
        }

        @JavascriptInterface
        public void retry() {
            useBundle = false;
            runOnUiThread(() -> web.loadUrl(BuildConfig.APP_URL));
        }
    }
}
