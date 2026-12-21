import './mocks'

import { describe, expect, test } from 'bun:test'

import { signerPolicy, verifyDigest, VerificationError } from '../src/verify'

describe('verifyDigest', () => {
    const digest = 'ab'.repeat(32)

    test('accepts a matching digest', () => {
        expect(() => verifyDigest(digest, `sha256:${digest}`)).not.toThrow()
    })

    test.each([`sha256:${'cd'.repeat(32)}`, digest, `sha512:${digest}`])(
        'rejects %p',
        published => {
            expect(() => verifyDigest(digest, published)).toThrow(
                VerificationError
            )
        }
    )
})

describe('signerPolicy', () => {
    const policy = signerPolicy('v0.10.0')
    const san = policy.subjectAlternativeName as RegExp
    const workflow =
        'https://github.com/DonIsaac/zlint/.github/workflows/release.yaml'

    test("matches only the tag's release workflow", () => {
        expect(san.test(`${workflow}@refs/tags/v0.10.0`)).toBe(true)
        for (const other of [
            `${workflow}@refs/tags/v0.10.01`,
            `${workflow}@refs/tags/v0.9.1`,
            `${workflow}@refs/heads/main`,
            `${workflow.replace('release', 'ci')}@refs/tags/v0.10.0`,
            `https://github.com/evil/zlint/.github/workflows/release.yaml@refs/tags/v0.10.0`,
            `${workflow}@refs/tags/v0a10b0`,
        ]) {
            expect(san.test(other)).toBe(false)
        }
    })

    test('requires the GitHub Actions issuer and zlint repo ID', () => {
        expect(policy.extensions).toEqual({
            issuer: 'https://token.actions.githubusercontent.com',
        })
        expect(policy.oids).toEqual([
            {
                oid: { id: [1, 3, 6, 1, 4, 1, 57264, 1, 15] },
                value: Buffer.from('881112315'),
            },
        ])
    })
})
