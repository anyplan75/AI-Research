import type { Metadata } from "next";
import { Noto_Sans_KR } from "next/font/google";
import "./globals.css";

const notoSansKr = Noto_Sans_KR({
  subsets: ["latin"],
  weight: ["400", "500", "700"],
});

export const metadata: Metadata = {
  title: "3사 AI 합동 회의실",
  description: "맥미니 사설망에서 Gemini, ChatGPT, Claude와 함께 회의하는 웹 앱",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="ko" className="h-full antialiased">
      <body className={`${notoSansKr.className} min-h-full bg-[#0F1117] text-[#E6EDF3]`}>
        {children}
      </body>
    </html>
  );
}
