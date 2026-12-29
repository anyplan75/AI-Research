/**
 * Dev 안의 프로젝트 폴더를 한 번에 읽기만 해서 점검합니다.
 * 코드 수정, 브랜치 변경, 반영은 하지 않습니다.
 * 비밀 값과 토큰은 응답에 넣지 않습니다.
 */

import { inspectAllDevProjects } from "@/lib/dev-project-inspect";
import { maskSecrets } from "@/lib/git-sync";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

export async function POST() {
  try {
    const report = await inspectAllDevProjects();
    return Response.json(report);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Dev 프로젝트를 점검하지 못했습니다.";
    return Response.json({ error: maskSecrets(message) }, { status: 500 });
  }
}
