import * as http from '@actions/http-client'

export const ZLINT_REPO = 'DonIsaac/zlint'
// ZLint is always released on github.com, even when the action runs on GHES.
const API_URL = 'https://api.github.com'

export interface ReleaseAsset {
    name: string
    /** e.g. `sha256:abc123...`. `null` for assets uploaded before GitHub started recording digests. */
    digest: string | null
    browser_download_url: string
}

export interface Release {
    tag_name: string
    assets: ReleaseAsset[]
}

/** A Sigstore bundle, as returned by the GitHub attestations API. */
export interface AttestationResponse {
    attestations: Array<{ bundle: unknown }>
}

export class GitHubApiError extends Error {
    constructor(message: string) {
        super(message)
        this.name = 'GitHubApiError'
    }
}

export class GitHubApi {
    readonly #client: http.HttpClient
    readonly #headers: Record<string, string>

    constructor(token?: string) {
        this.#client = new http.HttpClient('zlint-action')
        this.#headers = {
            accept: 'application/vnd.github+json',
            'x-github-api-version': '2022-11-28',
        }
        if (token) this.#headers.authorization = `Bearer ${token}`
    }

    /**
     * Get a ZLint release.
     * @param tag A release tag (e.g. `v0.10.0`) or `latest`.
     */
    async getRelease(tag: string): Promise<Release> {
        const endpoint =
            tag === 'latest'
                ? `/repos/${ZLINT_REPO}/releases/latest`
                : `/repos/${ZLINT_REPO}/releases/tags/${encodeURIComponent(tag)}`
        const release = await this.#get<Release>(endpoint)
        if (!release) {
            throw new GitHubApiError(
                `Could not find ZLint release '${tag}'. Check that the version exists at https://github.com/${ZLINT_REPO}/releases.`
            )
        }
        return release
    }

    /**
     * List the attestation bundles GitHub has stored for an artifact digest.
     * @param digest e.g. `sha256:abc123...`
     */
    async getAttestations(digest: string): Promise<unknown[]> {
        const res = await this.#get<AttestationResponse>(
            `/repos/${ZLINT_REPO}/attestations/${encodeURIComponent(digest)}`
        )
        return res?.attestations.map(a => a.bundle) ?? []
    }

    async #get<T>(endpoint: string): Promise<T | null> {
        const url = `${API_URL}${endpoint}`
        try {
            const res = await this.#client.getJson<T>(url, this.#headers)
            return res.result
        } catch (e) {
            const err = new GitHubApiError(
                `GitHub API request to ${url} failed: ${e instanceof Error ? e.message : String(e)}`
            )
            err.cause = e
            throw err
        }
    }
}
