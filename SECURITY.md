# Security Policy

## Reporting a vulnerability

Please **do not open a public issue** for security problems. Report them privately through GitHub: [Security → Report a vulnerability](https://github.com/tuncbilek0/playables-kit/security/advisories/new).

Include what an attacker could do, how to reproduce it, and the commit you tested. You can expect a first answer within 7 days.

## Scope

The games run entirely in the browser and store only game progress. Relevant reports include:

- script injection through saved data loaded with `loadData` or `localStorage`
- the build inlining anything other than the repository's own scripts and stylesheets
- the development server (`tools/serve.mjs`) serving files outside the project folder

The Playables SDK itself and YouTube's platform are out of scope; report those to Google.
