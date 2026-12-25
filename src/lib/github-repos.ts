/**
 * GitHub 계정 저장소 목록을 읽습니다.
 * 토큰은 서버에서만 쓰고, 응답·오류 문구에 넣지 않습니다.
 */

import { maskSecrets } from "@/lib/git-sync";

export type GithubRepoItem = {
  fullName: string;
  name: string;
  htmlUrl: string;
  defaultBranch: string;
  private: boolean;
};

function readGithubToken(): string | null {
  const value = process.env.GITHUB_TOKEN;
  if (!value || value.trim().length === 0) return null;
  return value.trim();
}

function nextPageUrl(linkHeader: string | null): string | null {
  if (!linkHeader) return null;
  const parts = linkHeader.split(",");
  for (const part of parts) {
    const match = part.match(/<([^>]+)>;\s*rel="next"/);
    if (match?.[1]) return match[1];
  }
  return null;
}

/** 토큰으로 볼 수 있는 저장소를 최대 300개까지 읽습니다. */
export async function listGithubRepos(): Promise<GithubRepoItem[]> {
  const token = readGithubToken();
  if (!token) {
    throw new Error("GITHUB_TOKEN이 없습니다. .env.local에 넣어 주세요.");
  }

  const repos: GithubRepoItem[] = [];
  let url: string | null =
    "https://api.github.com/user/repos?per_page=100&sort=updated&affiliation=owner,collaborator,organization_member";

  for (let page = 0; page < 3 && url; page += 1) {
    let response: Response;
    try {
      response = await fetch(url, {
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${token}`,
          "User-Agent": "ai-research-meeting-room",
          "X-GitHub-Api-Version": "2022-11-28",
        },
        cache: "no-store",
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "GitHub에 연결하지 못했습니다.";
      throw new Error(maskSecrets(message, token));
    }

    if (!response.ok) {
      if (response.status === 401 || response.status === 403) {
        throw new Error("GitHub 저장소 목록을 읽지 못했습니다. 토큰 권한이나 계정 연결을 확인해 주세요.");
      }
      throw new Error(`GitHub 저장소 목록을 읽지 못했습니다. 상태 코드 ${response.status}`);
    }

    const payload = (await response.json()) as Array<{
      full_name?: string;
      name?: string;
      html_url?: string;
      default_branch?: string;
      private?: boolean;
    }>;

    for (const item of payload) {
      if (!item.full_name || !item.name || !item.html_url) continue;
      repos.push({
        fullName: item.full_name,
        name: item.name,
        htmlUrl: item.html_url,
        defaultBranch: item.default_branch || "main",
        private: Boolean(item.private),
      });
    }

    url = nextPageUrl(response.headers.get("link"));
  }

  return repos;
}
