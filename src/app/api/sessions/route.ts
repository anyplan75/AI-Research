/**
 * 회의(세션) 목록 읽기(GET)와 새 회의 만들기(POST)
 * 왼쪽 목록 화면이 이 통로로 회차를 보여 줍니다.
 */

import { createSession, listSessions } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const projectIdRaw = url.searchParams.get("projectId");
    const projectId = projectIdRaw ? Number(projectIdRaw) : undefined;

    if (projectIdRaw && (!Number.isInteger(projectId) || (projectId ?? 0) <= 0)) {
      return Response.json(
        { error: "프로젝트 번호가 올바르지 않습니다." },
        { status: 400 },
      );
    }

    const sessions = listSessions(projectId);
    return Response.json({ sessions });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "회의 목록을 읽지 못했습니다.";
    return Response.json({ error: message }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as {
      project_id?: number;
      title?: string;
    };

    const projectId = Number(body.project_id);
    if (!Number.isInteger(projectId) || projectId <= 0) {
      return Response.json(
        { error: "회의를 만들 프로젝트를 골라 주세요." },
        { status: 400 },
      );
    }

    const title = body.title?.trim() || "새 회의";
    const session = createSession({ project_id: projectId, title });
    return Response.json({ session }, { status: 201 });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "회의를 만들지 못했습니다.";
    return Response.json({ error: message }, { status: 500 });
  }
}
