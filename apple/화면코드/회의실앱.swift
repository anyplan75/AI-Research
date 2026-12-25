import SwiftUI

// 아이폰·아이패드·맥에서 같은 회의실 앱을 켭니다.
@main
struct MeetingRoomApp: App {
    @StateObject private var settings = ServerSettings()

    var body: some Scene {
        WindowGroup {
            MeetingRoomRootView()
                .environmentObject(settings)
        }
        #if os(macOS)
        .defaultSize(width: 1280, height: 840)
        #endif
    }
}
