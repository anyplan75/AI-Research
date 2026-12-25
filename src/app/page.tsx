/**
 * 메인 화면입니다.
 * 서버에서 프로젝트·회의 목록을 읽은 뒤, 4단계 작업 화면은 클라이언트에 넘깁니다.
 */

import { listProjects, listSessions } from "@/lib/db";
import MeetingRoomClient from "./meeting-room-client";

// 목록은 DB에서 매번 새로 읽습니다. 빌드 때 고정하지 않습니다.
export const dynamic = "force-dynamic";

export default function HomePage() {
  const projects = listProjects();
  const sessions = listSessions();
  return (
    <MeetingRoomClient initialProjects={projects} initialSessions={sessions} />
  );
}
