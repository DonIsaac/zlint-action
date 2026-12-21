type IssueOpts = { title: string }
export const issueUrl = ({ title }: IssueOpts) =>
    `https://github.com/DonIsaac/zlint/issues/new?assignees=&labels=C-bug&projects=&template=bug_report.md&title=${title}`

/** GET a DonIsaac/zlint REST API endpoint. Resolves to `null` on 404. */
export async function githubApi<T>(
    endpoint: string,
    token: string
): Promise<T | null> {
    const url = `https://api.github.com/repos/DonIsaac/zlint/${endpoint}`
    const res = await fetch(url, {
        headers: {
            accept: 'application/vnd.github+json',
            ...(token && { authorization: `Bearer ${token}` }),
        },
    })
    if (res.status === 404) return null
    if (!res.ok) throw new Error(`GET ${url} failed: ${res.status}`)
    return (await res.json()) as T
}
