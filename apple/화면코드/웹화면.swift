import SwiftUI
import WebKit

// 웹 회의실을 감싸는 화면입니다. 아이폰과 맥에서 WKWebView를 씁니다.
struct MeetingWebView: View {
    let url: URL
    let reloadToken: Int
    var onError: (String) -> Void
    var onLoad: () -> Void

    var body: some View {
        MeetingWebViewRepresentable(
            url: url,
            reloadToken: reloadToken,
            onError: onError,
            onLoad: onLoad
        )
    }
}

final class MeetingWebEngine: NSObject, WKNavigationDelegate {
    var onError: ((String) -> Void)?
    var onLoad: (() -> Void)?
    private var lastURL: URL?
    private var lastReloadToken = -1

    func loadIfNeeded(webView: WKWebView, url: URL, reloadToken: Int) {
        if lastURL == url, lastReloadToken == reloadToken {
            return
        }
        lastURL = url
        lastReloadToken = reloadToken
        webView.load(URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 20))
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        DispatchQueue.main.async { [weak self] in
            self?.onLoad?()
        }
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        report(error)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        report(error)
    }

    private func report(_ error: Error) {
        let nsError = error as NSError
        if nsError.domain == NSURLErrorDomain, nsError.code == NSURLErrorCancelled {
            return
        }
        let detail = nsError.localizedDescription
        DispatchQueue.main.async { [weak self] in
            self?.onError?("맥미니 회의실이 켜져 있는지, Tailscale 또는 같은 네트워크인지 확인해 주세요.\n\(detail)")
        }
    }
}

#if os(iOS)
struct MeetingWebViewRepresentable: UIViewRepresentable {
    let url: URL
    let reloadToken: Int
    var onError: (String) -> Void
    var onLoad: () -> Void

    func makeCoordinator() -> MeetingWebEngine {
        MeetingWebEngine()
    }

    func makeUIView(context: Context) -> WKWebView {
        let webView = makeWebView(engine: context.coordinator)
        return webView
    }

    func updateUIView(_ webView: WKWebView, context: Context) {
        context.coordinator.onError = onError
        context.coordinator.onLoad = onLoad
        context.coordinator.loadIfNeeded(webView: webView, url: url, reloadToken: reloadToken)
    }
}
#elseif os(macOS)
struct MeetingWebViewRepresentable: NSViewRepresentable {
    let url: URL
    let reloadToken: Int
    var onError: (String) -> Void
    var onLoad: () -> Void

    func makeCoordinator() -> MeetingWebEngine {
        MeetingWebEngine()
    }

    func makeNSView(context: Context) -> WKWebView {
        makeWebView(engine: context.coordinator)
    }

    func updateNSView(_ webView: WKWebView, context: Context) {
        context.coordinator.onError = onError
        context.coordinator.onLoad = onLoad
        context.coordinator.loadIfNeeded(webView: webView, url: url, reloadToken: reloadToken)
    }
}
#endif

private func makeWebView(engine: MeetingWebEngine) -> WKWebView {
    let configuration = WKWebViewConfiguration()
    configuration.defaultWebpagePreferences.allowsContentJavaScript = true
    let webView = WKWebView(frame: .zero, configuration: configuration)
    webView.navigationDelegate = engine
    webView.allowsBackForwardNavigationGestures = true
    #if os(iOS)
    webView.scrollView.contentInsetAdjustmentBehavior = .automatic
    #endif
    return webView
}
