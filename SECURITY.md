# Security policy

OurSpace lets people write their own CSS and HTML for their profiles, so security bugs here can hurt real people. Thank you for looking.

## Reporting a vulnerability

Please **do not open a public issue** for a security problem.

Report it privately through GitHub instead: go to the **Security** tab of this repository and choose **Report a vulnerability**. Only the maintainer can see the report.

Helpful things to include:

- What the problem is and what an attacker could do with it.
- Steps or a minimal SpaceCSS / HTML sample that reproduces it.
- The commit or playground version you tested.

You should get a first reply within a week. Once a fix is ready, we'll agree on a disclosure date together and credit you in the release notes unless you'd rather stay anonymous.

## Scope

Especially interesting:

- Anything that gets script execution, network requests, or data out of a profile through SpaceCSS or profile HTML (sanitizer or compiler bypasses).
- Ways to break out of a profile's sandbox and affect the rest of the page or other users.
- Ways to get around the link filter (for example a redirect chain it fails to follow).

Out of scope: reports that only come from automated scanners without a working example, and social engineering of the maintainer.

## Supported versions

OurSpace is pre-release. Only the latest `main` branch gets fixes.
