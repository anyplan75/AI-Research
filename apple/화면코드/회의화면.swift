import SwiftUI

// 기존 회의실 웹을 앱 화면 안에 그대로 보여 줍니다.
struct MeetingRoomRootView: View {
    @EnvironmentObject private var settings: ServerSettings
    @State private var showSettings = false
    @State private var reloadToken = 0
    @State private var loadError: String?

    var body: some View {
        NavigationStack {
            ZStack {
                if let url = settings.url {
                    MeetingWebView(url: url, reloadToken: reloadToken) { message in
                        loadError = message
                    } onLoad: {
                        loadError = nil
                    }
                    .ignoresSafeArea(edges: .bottom)
                } else {
                    ContentUnavailableView(
                        "서버 주소가 올바르지 않습니다",
                        systemImage: "link.badge.plus",
                        description: Text("설정에서 맥미니 회의실 주소를 다시 적어 주세요.")
                    )
                }

                if let loadError {
                    VStack(spacing: 12) {
                        Text("회의실에 연결하지 못했습니다")
                            .font(.headline)
                        Text(loadError)
                            .font(.subheadline)
                            .multilineTextAlignment(.center)
                            .foregroundStyle(.secondary)
                        HStack {
                            Button("다시 연결") { reloadToken += 1 }
                            Button("서버 주소") { showSettings = true }
                        }
                    }
                    .padding(20)
                    .frame(maxWidth: 360)
                    .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 16))
                    .padding()
                }
            }
            .navigationTitle("회의실")
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .automatic) {
                    Button {
                        reloadToken += 1
                    } label: {
                        Image(systemName: "arrow.clockwise")
                    }
                    .accessibilityLabel("새로고침")
                }
                ToolbarItem(placement: .automatic) {
                    Button {
                        showSettings = true
                    } label: {
                        Image(systemName: "gearshape")
                    }
                    .accessibilityLabel("서버 주소")
                }
            }
            .sheet(isPresented: $showSettings) {
                ServerSettingsView {
                    loadError = nil
                    reloadToken += 1
                }
                .environmentObject(settings)
            }
        }
    }
}
