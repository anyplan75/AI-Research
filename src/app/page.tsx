/**
 * 임시 메인 화면입니다.
 * 서버에서 DB 프로젝트 목록을 읽은 뒤, 버튼과 폼은 클라이언트 화면에 넘깁니다.
 */

import { listProjects } from "@/lib/db";
import MeetingRoomClient from "./meeting-room-client";

// 프로젝트 목록은 DB에서 매번 새로 읽습니다. 빌드 때 고정하지 않습니다.
export const dynamic = "force-dynamic";

export default function HomePage() {
  const projects = listProjects();
  return <MeetingRoomClient initialProjects={projects} />;
}
