/**
 * GitHub 계정 저장소 목록을 화면에 줍니다.
 * 토큰 값은 응답에 넣지 않습니다.
 */

import { listGithubRepos } from "@/lib/github-repos";
import { maskSecrets } from "@/lib/git-sync";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const repos = await listGithubRepos();
    return Response.json({ repos });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "저장소 목록을 읽지 못했습니다.";
    const safe = maskSecrets(message);
    const status = safe.includes("GITHUB_TOKEN이 없습니다") ? 400 : 502;
    return Response.json({ error: safe }, { status });
  }
}
