# AWS Secrets Manager UI

Our team used names like `prod/app1/secrets1` and `stage/app2/another-secret` in AWS Secrets Manager. I got tired of scanning a long list in the AWS console. I wanted to open `prod`, then `app1`, and see all the secrets for that app.

This UI uses `/` to group your existing secrets into folders. Browsing them leaves the names in AWS unchanged. Your browser talks directly to AWS, and each session starts **read-only** with values hidden by default.

![Expanding the dev/api folder, revealing a sample JSON value, hiding it, and searching for database across three environments](docs/demo.gif)

I wrote this project with help from a large language model (LLM). The app itself makes no calls to AI services.

## Try it without an AWS account

The recording above uses sample data. To try the app locally, run these commands from the project directory with Node.js 22.12 or later.

```sh
npm ci
npm run dev
```

Open the [local demo](http://127.0.0.1:5173/tests/browser-fixture.html) and choose **Paste credentials**. Use only these fake credentials in the demo.

```text
AWS_ACCESS_KEY_ID=ASIA000000000EXAMPLE
AWS_SECRET_ACCESS_KEY=EXAMPLE0EXAMPLE0EXAMPLE0EXAMPLE0EXAMPLE0
AWS_SESSION_TOKEN=demo-only
```

Click **Connect**, open `dev/api/database`, and click **Reveal value**. Try `prod/api/database` to see an access error. The demo simulates AWS in your browser. Reload the page to reset the sample data.

## Connect to AWS

**Only enter credentials in a copy of the app you trust.** The code running in your browser can read them. Prefer [temporary credentials with only the permissions you need](https://docs.aws.amazon.com/IAM/latest/UserGuide/best-practices.html).

1. Open the [local app](http://127.0.0.1:5173/) and choose the region where your secrets live.
2. Enter your access key ID and secret access key. Include the session token for temporary credentials. You can also paste shell exports, an AWS profile with keys, or JSON.
3. Click **Connect**. Check the account, user or role, and region shown at the top.

If you use AWS IAM Identity Center (SSO), get [temporary credentials from the AWS access portal](https://docs.aws.amazon.com/singlesignon/latest/userguide/howtogetcredentials.html). When they expire, reconnect with a fresh set.

## How the app handles secrets

The app is a static site with no backend or analytics. The AWS SDK signs requests in your browser. AWS STS checks your identity, and [Secrets Manager stores and encrypts your values](https://docs.aws.amazon.com/secretsmanager/latest/userguide/security-encryption.html).

- Search by name or description to open matching folders. Switch to **List** to sort by name or date. Searching, sorting, and expanding folders use only the details already loaded.
- Click **Reveal value** to fetch a value. **Settings → Auto-reveal values** does this whenever you open a secret. Editing, renaming, and cloning can also fetch values.
- The app keeps its local copies of credentials, values, and drafts in tab memory. Only the region and auto-reveal setting go into `localStorage`.
- Switching tabs hides revealed values and keeps any open drafts.
- **Disconnect** ends the local session. It doesn't revoke AWS credentials or clear your system clipboard.

## Make changes

Turn on **Write mode** in **Settings**. Switching regions or ending the session turns it off. [AWS IAM controls access](https://docs.aws.amazon.com/secretsmanager/latest/userguide/auth-and-access_iam-policies.html) in both modes.

Create or edit secrets as text, JSON, or Base64-encoded binary. Saving an edit creates a new version. Keep sensitive data in the value field because [AWS may log names and descriptions](https://docs.aws.amazon.com/secretsmanager/latest/apireference/API_CreateSecret.html).

Once the full list loads, use **…** next to a folder to change every listed secret under it. **This includes subfolders and secrets hidden by search.** Check the path and count before confirming. If some changes fail, review the results before retrying.

- **Clone folder** copies each secret's current value, description, and tags under a new path using the same KMS key. The originals stay in place.
- **Rename** works on a secret or a whole folder. Each copy gets a new ARN. The app checks that the original version is unchanged, then schedules the original for deletion. Pause other edits during a rename and update references to the old name or ARN.
- **Schedule deletion** makes a secret unavailable immediately. You can [restore it in AWS](https://docs.aws.amazon.com/secretsmanager/latest/userguide/manage_delete-secret.html) during the recovery window of 7 to 30 days. The default is 7 days. The app checks each secret before deletion and skips [regional replicas](https://docs.aws.amazon.com/secretsmanager/latest/apireference/API_DeleteSecret.html) because AWS deletes them without a recovery window.

Renames and clones check for name conflicts and copy only the current version. They support standalone secrets without rotation, replication, a resource policy, or custom or pending version labels.

## AWS permissions

You can have permission to list a secret without permission to read its value. Use the `secretsmanager:` prefix for these actions in IAM policies.

| Task | Secrets Manager actions |
| --- | --- |
| Browse and open details | `ListSecrets`, `DescribeSecret` |
| Reveal a value | `GetSecretValue` |
| Create a secret | `CreateSecret` |
| Save a new version | `PutSecretValue` |
| Schedule deletion | `DescribeSecret`, `DeleteSecret` |
| Clone or rename | `DescribeSecret` on both names, `GetResourcePolicy`, `GetSecretValue`, `CreateSecret`, and `TagResource` for tagged copies. Renames also need `DeleteSecret`. |

For a customer managed KMS key, [reading a value](https://docs.aws.amazon.com/secretsmanager/latest/apireference/API_GetSecretValue.html) requires `kms:Decrypt`. [Writing with that key](https://docs.aws.amazon.com/secretsmanager/latest/userguide/security-encryption.html) may also require `kms:GenerateDataKey`.

## Test and host the app

```sh
npm test
npm run build
npm run preview
```

Tests use fake data. Preview the build at [127.0.0.1:4173](http://127.0.0.1:4173/). The demo page is only available on the development server.

Serve `dist/` on a trusted HTTPS host. Apply the headers in [public/_headers](public/_headers) if your host doesn't read that file automatically. Keep third-party scripts off the page and AWS credentials out of build settings and `.env` files.

For Cloudflare Pages, set your project name in [wrangler.jsonc](wrangler.jsonc), run `npx wrangler login`, then `npm run deploy`. For Git deployments, use `npm run build` and publish `dist/`.
