import Foundation
import Combine

// 회의실 웹 서버 주소를 앱 안에 저장합니다. 비밀 키는 넣지 않습니다.
@MainActor
final class ServerSettings: ObservableObject {
    static let storageKey = "meetingRoom.serverURL"

    // 아이폰 시뮬레이터의 localhost는 맥미니가 아니라서, Tailscale 이름을 기본값으로 둡니다.
    static let defaultURLString = "http://juns-macmini.tail894959.ts.net:43800"

    static let presets: [(title: String, url: String)] = [
        ("Tailscale 이름", "http://juns-macmini.tail894959.ts.net:43800"),
        ("Tailscale 주소", "http://100.64.193.121:43800"),
        ("맥미니 안", "http://127.0.0.1:43800"),
    ]

    @Published var urlString: String

    init() {
        let saved = UserDefaults.standard.string(forKey: Self.storageKey)?
            .trimmingCharacters(in: .whitespacesAndNewlines)
        if let saved, !saved.isEmpty {
            urlString = saved
        } else {
            urlString = Self.defaultURLString
        }
    }

    var url: URL? {
        Self.normalizedURL(from: urlString)
    }

    func save(_ raw: String) -> Bool {
        guard let url = Self.normalizedURL(from: raw) else { return false }
        urlString = url.absoluteString
        UserDefaults.standard.set(urlString, forKey: Self.storageKey)
        return true
    }

    func resetToDefault() {
        _ = save(Self.defaultURLString)
    }

    static func normalizedURL(from raw: String) -> URL? {
        var text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return nil }
        if !text.contains("://") {
            text = "http://\(text)"
        }
        guard var components = URLComponents(string: text),
              let scheme = components.scheme?.lowercased(),
              scheme == "http" || scheme == "https",
              let host = components.host,
              !host.isEmpty
        else {
            return nil
        }
        if components.port == nil, scheme == "http" {
            components.port = 43800
        }
        if components.path.isEmpty {
            components.path = "/"
        }
        return components.url
    }
}
