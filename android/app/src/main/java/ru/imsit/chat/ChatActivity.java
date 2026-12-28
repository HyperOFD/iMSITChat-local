package ru.imsit.chat;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ApplicationInfo;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.text.InputType;
import android.view.View;
import android.view.WindowInsets;
import android.window.OnBackInvokedDispatcher;
import android.webkit.CookieManager;
import android.webkit.WebSettings;
import android.webkit.WebStorage;
import android.webkit.WebView;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

import java.util.List;
import java.util.LinkedHashSet;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;

public final class ChatActivity extends Activity {
    private FrameLayout root;
    private WebView chat;
    private PhotoActions photos;
    private ServerSession session;
    private boolean foreground;
    private boolean automatic;
    private boolean waitingForServer;
    private String savedRoute;
    private AlertDialog popup;
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final Handler ui = new Handler(Looper.getMainLooper());
    private Future<?> pending;
    private int generation;
    private final Runnable recheck = () -> {
        if (foreground && automatic && (popup == null || waitingForServer)) search(false);
    };

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        root = new FrameLayout(this);
        root.setBackgroundResource(R.color.chat_canvas);
        if (Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
            root.setOnApplyWindowInsetsListener((view, insets) -> {
                Insets edges = insets.getInsets(WindowInsets.Type.systemBars()
                        | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                view.setPadding(edges.left, edges.top, edges.right, edges.bottom);
                return WindowInsets.CONSUMED;
            });
        }
        setContentView(root);
        if (Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                    OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::navigateBack);
        }
        SharedPreferences prefs = getPreferences(MODE_PRIVATE);
        ServerAddress server = new ServerAddress(prefs.getString("server", ServerAddress.DEFAULT));
        savedRoute = saved != null && server.origin.equals(saved.getString("origin")) ? saved.getString("route") : null;
        automatic = prefs.getBoolean("automatic",
                !prefs.contains("server") || server.isLanName()
                        || (server.isLanIp() && !server.origin.startsWith("http://10.0.2.2:")));
        session = new ServerSession(server, prefs.getString("discoveryKey", null),
                prefs.getString("cacheId", null));
        if (!prefs.contains("cacheId")) {
            prefs.edit().putString("cacheId", session.cacheId.toString()).apply();
        }
        // Повторный запуск не зависит от поиска. До подтверждения ключа
        // клиент может открыть только встроенный интерфейс и локальные данные.
        if (!automatic || session.key != null) openChat(savedRoute);
    }

    private void openChat(String route) {
        chat = new WebView(this);
        WebSettings settings = chat.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(chat, false);
        WebView.setWebContentsDebuggingEnabled((getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0);
        photos = new PhotoActions(this, session, worker);
        chat.setWebChromeClient(photos);
        chat.setWebViewClient(new ChatContent(getAssets(), session, getPreferences(MODE_PRIVATE),
                this::showServerDialog,
                this::pageReady, photos::save, new DeviceGallery(this)));
        root.addView(chat);
        boolean knownRoute = route != null && route.matches("/(login|register|new|admin|profile|dialogs(/[0-9]+)?)");
        chat.loadUrl(session.server.origin + "/" + (knownRoute ? "#" + route : ""));
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (photos != null) photos.result(requestCode, resultCode, data);
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(code, permissions, results);
        if (code == DeviceGallery.REQUEST && chat != null)
            chat.evaluateJavascript("window.dispatchEvent(new Event('imsit-gallery'))", null);
    }

    private void cancelSearch() {
        generation++;
        ui.removeCallbacks(recheck);
        if (pending != null) pending.cancel(true);
        pending = null;
    }

    private void closePopup() {
        waitingForServer = false;
        if (popup != null) popup.dismiss();
        popup = null;
    }

    private void search(boolean choose) {
        boolean retry = waitingForServer && !choose;
        cancelSearch();
        if (!retry) closePopup();
        int request = generation;
        ServerAddress previous = session.server;
        String key = session.key;
        String recent = getPreferences(MODE_PRIVATE).getString("recentServers", "");
        if (!retry && (chat == null || choose)) {
            popup = new AlertDialog.Builder(this).setTitle("Ищем iMSITChat")
                    .setMessage("Проверяем локальную сеть…")
                    .setNegativeButton("Ввести адрес", (d, i) -> showServerDialog())
                    .setCancelable(false).show();
        }
        pending = worker.submit(() -> {
            List<LanDiscovery.Match> found = LanDiscovery.find(previous, key, choose, recent,
                    () -> ui.post(() -> {
                        if (request == generation && session.setVerified(false)) updateServer();
                    }));
            ui.post(() -> {
                if (request != generation || isFinishing() || isDestroyed()) return;
                pending = null;
                if (!choose && found.isEmpty() && (retry || chat != null)) {
                    if (session.setVerified(false)) updateServer();
                    scheduleCheck();
                    return;
                }
                closePopup();
                if (found.isEmpty()) {
                    showSearchFailure(choose);
                } else if (!choose && key != null) {
                    LanDiscovery.Match match = found.get(0);
                    if (chat != null && session.matches(match.server, match.key)) {
                        if (session.setVerified(true)) updateServer();
                        scheduleCheck();
                    } else {
                        connect(match.server, match.key);
                    }
                } else {
                    showMatches(found);
                }
            });
        });
    }

    private void scheduleCheck() {
        ui.removeCallbacks(recheck);
        if (automatic && foreground)
            ui.postDelayed(recheck, waitingForServer || !session.ready() ? 7000 : 20000);
    }

    private void showSearchFailure(boolean choose) {
        String title = session.key != null && !choose
                ? "Сохранённый сервер недоступен" : "Сервер не найден";
        AlertDialog.Builder dialog = new AlertDialog.Builder(this).setTitle(title)
                .setMessage("Проверьте, что компьютер подключён к той же сети или точке доступа "
                        + "и iMSITChat запущен в режиме Wi-Fi.")
                .setPositiveButton("Повторить", (d, i) -> search(choose))
                .setNegativeButton("Ввести адрес", (d, i) -> showServerDialog())
                .setOnCancelListener(d -> cancelDialog());
        if (!choose && session.key != null) {
            dialog.setNeutralButton("Выбрать другой", (d, i) -> search(true));
        }
        popup = dialog.show();
        waitingForServer = automatic && !choose;
        if (waitingForServer) scheduleCheck();
    }

    private void showMatches(List<LanDiscovery.Match> found) {
        String[] names = new String[found.size()];
        for (int i = 0; i < names.length; i++) {
            LanDiscovery.Match match = found.get(i);
            names[i] = (match.key.equals(session.key) ? "Сохранённый сервер" : "iMSITChat")
                    + "\n" + match.server.origin;
        }
        popup = new AlertDialog.Builder(this).setTitle("Выберите свой сервер")
                .setItems(names, (d, i) -> connect(found.get(i).server, found.get(i).key))
                .setNegativeButton("Ввести адрес", (d, i) -> showServerDialog())
                .setOnCancelListener(d -> cancelDialog()).show();
    }

    private void cancelDialog() {
        cancelSearch();
        closePopup();
        if (chat == null) finish();
        else {
            updateVisibility();
            scheduleCheck();
        }
    }

    private void showServerDialog() {
        cancelSearch();
        closePopup();
        LinearLayout fields = new LinearLayout(this);
        fields.setOrientation(LinearLayout.VERTICAL);
        int padding = Math.round(24 * getResources().getDisplayMetrics().density);
        fields.setPadding(padding, padding / 2, padding, 0);
        EditText address = new EditText(this);
        address.setSingleLine();
        address.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        address.setText(session.server.origin);
        address.setSelectAllOnFocus(true);
        address.setContentDescription("Адрес сервера");
        fields.addView(address);
        TextView hint = new TextView(this);
        hint.setText("Нажмите «Найти», чтобы запомнить сервер и находить его при смене сети. "
                + "Ручной адрес отключает автопоиск.\n"
                + "Эмулятор — http://10.0.2.2:8080. По USB с adb reverse — http://localhost:8080.");
        fields.addView(hint);
        AlertDialog dialog = new AlertDialog.Builder(this).setTitle("Адрес сервера")
                .setView(fields).setNegativeButton("Отмена", (d, i) -> cancelDialog())
                .setNeutralButton("Найти", (d, i) -> search(true))
                .setOnCancelListener(d -> cancelDialog())
                .setPositiveButton("Подключиться", null).create();
        dialog.setOnShowListener(ignored -> dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(button -> {
            try {
                connect(new ServerAddress(address.getText().toString()), null);
            } catch (IllegalArgumentException error) {
                address.setError(error.getMessage());
            }
        }));
        popup = dialog;
        dialog.show();
    }

    private void connect(ServerAddress selected, String key) {
        cancelSearch();
        closePopup();
        boolean changed = !session.matches(selected, key);
        LinkedHashSet<String> recent = new LinkedHashSet<>();
        if (key != null) {
            recent.add(selected.origin);
            if (key.equals(session.key)) {
                for (String saved : getPreferences(MODE_PRIVATE).getString("recentServers", "").split(",")) {
                    if (!saved.isEmpty() && recent.size() < 3) recent.add(saved);
                }
            }
        }
        if (changed) {
            savedRoute = null;
            session.close();
            disposeChat();
            session = new ServerSession(selected, key, null);
            WebStorage.getInstance().deleteAllData();
        }
        session.setVerified(true);
        automatic = key != null;
        SharedPreferences.Editor prefs = getPreferences(MODE_PRIVATE).edit()
                .putString("server", selected.origin)
                .putString("cacheId", session.cacheId.toString())
                .putString("recentServers", String.join(",", recent))
                .putString("discoveryKey", key).putBoolean("automatic", automatic);
        scheduleCheck();
        if (!changed) {
            prefs.apply();
            if (chat == null) openChat(savedRoute);
            else chat.reload();
            return;
        }
        CookieManager.getInstance().removeAllCookies(removed -> {
            CookieManager.getInstance().flush();
            prefs.apply();
            if (!isFinishing() && !isDestroyed() && chat == null) openChat(null);
        });
    }

    private String route() {
        String url = chat == null ? null : chat.getUrl();
        return url == null ? null : Uri.parse(url).getFragment();
    }

    @Override
    protected void onSaveInstanceState(Bundle state) {
        super.onSaveInstanceState(state);
        state.putString("origin", session.server.origin);
        state.putString("route", route());
    }

    @Override
    public void onBackPressed() {
        navigateBack();
    }

    private void navigateBack() {
        String route = route();
        if (route != null && (route.startsWith("/dialogs/") || route.equals("/profile"))) {
            WebView current = chat;
            current.evaluateJavascript(
                    "!window.dispatchEvent(new Event('imsit-back',{cancelable:true}))",
                    handled -> {
                        if (current == chat && route.equals(route()) && !"true".equals(handled))
                            current.loadUrl(session.server.origin + "/#/dialogs");
                    });
        } else if ("/new".equals(route) || "/admin".equals(route)) {
            chat.loadUrl(session.server.origin + "/#/dialogs");
        } else if ("/register".equals(route)) {
            chat.loadUrl(session.server.origin + "/#/login");
        } else {
            finish();
        }
    }

    private void pageReady() {
        updateServer();
        updateVisibility();
    }

    private void updateServer() {
        if (chat != null) {
            chat.evaluateJavascript("window.imsitServerReady=" + session.ready()
                    + ";window.dispatchEvent(new Event('imsit-server'))", null);
        }
    }

    private void updateVisibility() {
        if (chat != null) {
            String state = foreground ? "true" : "false";
            chat.evaluateJavascript("window.imsitForeground=" + state
                    + ";window.dispatchEvent(new Event('imsit-visibility'))", null);
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        foreground = true;
        updateVisibility();
        if (automatic && (popup == null || waitingForServer)) search(false);
    }

    @Override
    protected void onPause() {
        foreground = false;
        if (session.setVerified(false)) updateServer();
        if (pending != null) closePopup();
        cancelSearch();
        updateVisibility();
        CookieManager.getInstance().flush();
        super.onPause();
    }

    @Override
    protected void onStart() {
        super.onStart();
        if (chat != null) {
            chat.setVisibility(View.VISIBLE);
            chat.onResume();
        }
    }

    @Override
    protected void onStop() {
        if (chat != null) {
            chat.setVisibility(View.INVISIBLE);
            chat.onPause();
        }
        CookieManager.getInstance().flush();
        super.onStop();
    }

    private void disposeChat() {
        if (chat == null) return;
        photos.close();
        photos = null;
        root.removeView(chat);
        chat.destroy();
        chat = null;
    }

    @Override
    protected void onDestroy() {
        session.close();
        cancelSearch();
        worker.shutdownNow();
        closePopup();
        disposeChat();
        super.onDestroy();
    }
}
