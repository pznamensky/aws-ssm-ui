# Working on AWS Secrets Manager UI

Read the [README](README.md) first. This is a static TypeScript app built with Vite. The browser calls AWS directly through the AWS SDK.

## Keep it simple

- Make small, focused changes. Follow the patterns already in the code.
- Use plain English throughout the project. In error messages, say what went wrong and what to try next.
- Keep the UI uncluttered. Use consistent labels and keep buttons in place when their state changes.
- Use the metadata already loaded to build folders, search, and sort.

## Protect secrets

- Keep credentials, values, and drafts in tab memory. Never log them or put them in URLs, caches, or persistent storage. Save only the region and auto-reveal preference.
- Render AWS data as text. Keep the Content Security Policy strict. Do not add third-party scripts or analytics.
- Fetch values only to reveal, edit, rename, or clone a secret. Keep auto-reveal off by default.
- Hide revealed values when users switch tabs. Preserve open drafts. Clear secret data on region changes and end the session on disconnect or expiry. Ignore stale responses.
- Start in read-only mode. Check write mode before every change. Confirm the full scope of folder actions, keep deletions recoverable, and report partial failures.

## Check your work

Use fake data for tests and screenshots. Run `npm test` and `npm run build` after code changes. Check UI changes in the [local demo](README.md#try-it-without-an-aws-account). Add `?slow=1` to the demo URL to test loading states.
