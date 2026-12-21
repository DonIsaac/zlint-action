# zlint-action

Github Actions task for [ZLint](https://github.com/DonIsaac/zlint).

## Example

```yaml
# .github/workflows/zlint.yml
name: ZLint

on: [push, pull_request]

jobs:
  zlint:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - name: ZLint
        uses: DonIsaac/zlint-action@v0
        with:
          # When true (the default value), only files changed in a PR get
          # linted. Has no effect on pushes.
          # Non-zig files are ignored regardless of this setting.
          diff-only: true
          # Downloaded binaries are checked against their release digest and
          # GitHub artifact attestation. Set to false to skip this.
          verify: true
          # Token used to look up releases and attestations.
          github-token: ${{ github.token }}
```
