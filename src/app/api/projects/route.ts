/**
 * 프로젝트 목록 읽기(GET)와 새 프로젝트 저장(POST)
 * 저장한 뒤에는 화면이 이 API로 DB를 다시 읽습니다.
 */

import { createProject, listProjects } from "@/lib/db";
import { resolveLocalProjectPath } from "@/lib/git-sync";

export async function GET() {
  try {
    const projects = listProjects();
    return Response.json({ projects });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "프로젝트 목록을 읽지 못했습니다.";
    return Response.json({ error: message }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as {
      name?: string;
      repo_url?: string;
      default_branch?: string;
      local_path?: string;
    };

    if (!body.name || body.name.trim().length === 0) {
      return Response.json(
        { error: "프로젝트 이름을 입력해 주세요." },
        { status: 400 },
      );
    }

    const localPath = body.local_path?.trim()
      ? resolveLocalProjectPath(body.local_path)
      : undefined;

    const project = createProject({
      name: body.name,
      repo_url: body.repo_url,
      default_branch: body.default_branch,
      local_path: localPath,
    });

    return Response.json({ project }, { status: 201 });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "프로젝트를 저장하지 못했습니다.";
    const status =
      message.includes("로컬 폴더") || message.includes("절대 경로") || message.includes("폴더여야")
        ? 400
        : 500;
    return Response.json({ error: message }, { status });
  }
}
