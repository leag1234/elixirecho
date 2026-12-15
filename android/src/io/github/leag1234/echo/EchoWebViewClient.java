package io.github.leag1234.echo;

import android.content.Context;
import android.net.Uri;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebViewClient;

/** Serves the web app from the APK on the secure origin reserved for it. */
class EchoWebViewClient extends WebViewClient {
    private final Context context;
    private final MainActivity activity;

    EchoWebViewClient(Context context, MainActivity activity) {
        this.context = context;
        this.activity = activity;
    }

    @Override
    public WebResourceResponse shouldInterceptRequest(android.webkit.WebView view, WebResourceRequest request) {
        return MainActivity.serve(context, request.getUrl());
    }

    @Override
    public boolean shouldOverrideUrlLoading(android.webkit.WebView view, WebResourceRequest request) {
        Uri u = request.getUrl();
        if (MainActivity.HOST.equals(u.getHost())) return false;
        if (activity != null) {
            String url = u.toString();
            if (MainActivity.isEchoLink(url)) {
                String f = u.getEncodedFragment();
                if (f != null) activity.openFragment("#" + f);
                return true;
            }
            activity.openOutside(url);
        }
        return true;
    }

    @Override
    public void onPageFinished(android.webkit.WebView view, String url) {
        if (activity != null) activity.loaded = true;
    }
}
