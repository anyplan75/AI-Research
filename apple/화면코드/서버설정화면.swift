import SwiftUI

// 회의실 서버 주소를 바꾸고, 자주 쓰는 맥미니 주소를 고를 수 있습니다.
struct ServerSettingsView: View {
    @EnvironmentObject private var settings: ServerSettings
    @Environment(\.dismiss) private var dismiss
    @State private var draft = ""
    @State private var errorMessage: String?
    var onSaved: () -> Void

    var body: some View {
        NavigationStack {
            Form {
                Section("지금 연결할 주소") {
                    TextField("http://맥미니주소:43800", text: $draft)
                        #if os(iOS)
                        .textInputAutocapitalization(.never)
                        .keyboardType(.URL)
                        .autocorrectionDisabled()
                        #endif
                    if let errorMessage {
                        Text(errorMessage)
                            .foregroundStyle(.red)
                    }
                }

                Section("바로 고르기") {
                    ForEach(ServerSettings.presets, id: \.url) { preset in
                        Button {
                            draft = preset.url
                            errorMessage = nil
                        } label: {
                            VStack(alignment: .leading, spacing: 4) {
                                Text(preset.title)
                                Text(preset.url)
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                            }
                        }
                    }
                }

                Section {
                    Text("기본값은 Tailscale 이름입니다. 아이폰·아이패드에서는 Tailscale이 켜져 있어야 맥미니 회의실이 열립니다. 같은 와이파이라면 맥미니의 로컬 주소로 바꿔도 됩니다.")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
            }
            .navigationTitle("서버 주소")
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("닫기") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("저장") { save() }
                }
            }
            .onAppear {
                draft = settings.urlString
            }
        }
        #if os(macOS)
        .frame(minWidth: 460, minHeight: 420)
        #endif
    }

    private func save() {
        if settings.save(draft) {
            onSaved()
            dismiss()
        } else {
            errorMessage = "http 또는 https로 시작하는 주소를 적어 주세요."
        }
    }
}
