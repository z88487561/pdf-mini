package io.github.krishnakantnagina.pdfeditor;

import android.content.Intent;
import android.net.Uri;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * The Capacitor App plugin reports only ACTION_VIEW, and only through
 * intent.getData(). A PDF shared to this app arrives as ACTION_SEND with
 * EXTRA_STREAM, so the JS layer would never see it. This plugin turns either
 * intent into a readable content:// URI and exposes it as
 * Capacitor.Plugins.OpenedFile.
 *
 * Two paths, because an intent can arrive at either time:
 * - the app was started by the tap: the URI is waiting when the web layer loads
 *   and getOpenedFile() returns it;
 * - the app was already running: handleOnNewIntent fires and the listener
 *   "openedFile" is notified.
 */
@CapacitorPlugin(name = "OpenedFile")
public class OpenedFilePlugin extends Plugin {

    /** A URI captured before the web layer was ready to receive it. */
    private Uri pendingUri;
    /** Whether the web layer has already asked for the pending URI. */
    private boolean connected = false;

    @Override
    public void load() {
        capture(getActivity().getIntent());
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        capture(intent);
    }

    private void capture(Intent intent) {
        if (intent == null) return;
        String action = intent.getAction();
        Uri uri = null;
        if (Intent.ACTION_VIEW.equals(action)) {
            uri = intent.getData();
        } else if (Intent.ACTION_SEND.equals(action)) {
            // The typed overload is required on Android 13+, where the untyped
            // getParcelableExtra is deprecated and returns null.
            uri = intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri.class);
        }
        if (uri == null) return;
        // Ask for a persistable read grant so the file is still readable after
        // the sending app has gone away. Not every provider offers one.
        try {
            getActivity().getContentResolver().takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION);
        } catch (SecurityException ignored) {
            // The read still works while the granting app is alive.
        }
        if (connected) {
            // The web layer is already listening, so hand it over now.
            notifyListeners("openedFile", urlObject(uri), true);
        } else {
            // It is not ready yet; getOpenedFile() will collect this.
            pendingUri = uri;
        }
    }

    private JSObject urlObject(Uri uri) {
        JSObject ret = new JSObject();
        ret.put("url", uri.toString());
        return ret;
    }

    /**
     * The URI this app was opened with, or null. Cleared once handed over, so a
     * reload of the web layer does not open the same file twice.
     */
    @PluginMethod
    public void getOpenedFile(PluginCall call) {
        connected = true;
        JSObject ret = new JSObject();
        if (pendingUri != null) {
            ret.put("url", pendingUri.toString());
            pendingUri = null;
        }
        call.resolve(ret);
    }
}
