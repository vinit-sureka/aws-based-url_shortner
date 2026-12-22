# URL Shortener - AWS Serverless POC

A small serverless URL shortener built to practise the services and patterns covered by the
**AWS Certified Developer - Associate (DVA-C03)** exam. The app is simple on purpose; the AWS underneath is the point.

Sign up, sign in, create short links, list your own links with click counts, and follow any link.
Clicks are counted asynchronously through SQS, every request is traced with X-Ray, the API is throttled,
and the redirect function is served through a versioned alias with an optional canary deployment.

Services Used
- Amazon API Gateway (REST API): Handles API requests, HTTPS endpoints, CORS, throttling, and JWT authorization.
- AWS Lambda: Runs serverless backend logic for authentication, link creation, link listing, redirection, and click processing.
- Amazon DynamoDB: Stores short URLs, user information references, click counts, and link expiration details.
- Amazon Cognito: Manages user registration, email verification, authentication, and JWT generation.
- AWS IAM: Controls permissions and provides secure, least-privilege access to AWS resources.
- Amazon S3: Hosts the frontend as a static website.
- AWS SAM: Defines and deploys the complete serverless infrastructure using CloudFormation.
- AWS CloudFormation: Provisions and manages AWS resources through Infrastructure as Code (IaC).
- Amazon CloudWatch Logs: Collects structured application logs for monitoring and debugging.
- Amazon SQS: Queues click events asynchronously to avoid delaying URL redirection.
- Amazon SQS Dead-Letter Queue (DLQ): Stores messages that repeatedly fail processing.
- Amazon CloudWatch Alarms: Monitors Lambda errors and DLQ messages and triggers alerts.
- AWS X-Ray: Provides distributed tracing to track requests across AWS services.
- AWS CodeDeploy: Supports canary deployments and automatic rollback for the redirect Lambda function.

## Architecture

```mermaid
flowchart LR
  user([Browser])
  s3[S3 static website<br/>frontend]
  cognito[Cognito<br/>User Pool]
  apigw[API Gateway<br/>REST API + Cognito authorizer]
  shorten[Lambda<br/>shorten]
  mylinks[Lambda<br/>myLinks]
  redirect[Lambda<br/>redirect]
  ddb[(DynamoDB<br/>links table + TTL<br/>GSI on userId)]
  queue[[SQS<br/>click queue]]
  consumer[Lambda<br/>analyticsConsumer]
  dlq[[SQS<br/>dead-letter queue]]
  alarm{{CloudWatch<br/>alarm}}

  user -- loads page --> s3
  user -- "sign up / sign in" --> cognito
  cognito -. "ID token (JWT)" .-> user
  user -- "POST /shorten + token" --> apigw
  user -- "GET /my-links + token" --> apigw
  user -- "GET /{code} (public)" --> apigw
  apigw -. validates token .-> cognito
  apigw --> shorten
  apigw --> mylinks
  apigw --> redirect
  shorten -- "PutItem (conditional)" --> ddb
  mylinks -- "Query GSI" --> ddb
  redirect -- GetItem --> ddb
  redirect -- "SendMessage (click)" --> queue
  queue -- batch --> consumer
  consumer -- "UpdateItem ADD clicks" --> ddb
  queue -. "after 3 failures" .-> dlq
  dlq -. "messages > 0" .-> alarm
```

More detail, the data model, and the feature → service → exam-domain table are in [docs/architecture.md](docs/architecture.md).

## Repository layout

```
├── backend/
│   ├── template.yaml        # AWS SAM template: ALL infrastructure
│   ├── samconfig.toml       # stack name + region (the one place to change them)
│   ├── src/handlers/        # one file per Lambda
│   ├── src/lib/             # shared helpers (DynamoDB client, responses, id generator, logger)
│   ├── tests/               # Jest unit tests (AWS SDK mocked)
│   └── events/              # sample events for `sam local invoke`
├── frontend/                # plain HTML/CSS/JS, hosted on S3
├── scripts/                 # deploy helpers
├── .github/workflows/       # CI: test → validate → build → deploy
└── docs/architecture.md
```

## Prerequisites

- Node.js 22 or newer
- AWS CLI v2, configured (`aws configure`) with permission to create the resources
- AWS SAM CLI (`sam --version`)
- Docker, only if you want to use `sam local invoke`

## Setup

```bash
npm install     # installs backend dependencies (npm workspaces)
npm test        # runs the backend unit tests
```

## Configuration

The stack name and region live in **one place**: [`backend/samconfig.toml`](backend/samconfig.toml).
The scripts and the GitHub workflow read them from there.

```toml
[default.global.parameters]
stack_name = "url-shortener-aws-poc"
region = "ap-south-1"
```

## Deploy the backend

> This creates billable AWS resources (see [Cost](#cost)).

```bash
./scripts/deploy-backend.sh
```

The script runs the tests, `sam validate --lint`, `sam build`, then `sam deploy`. SAM prints the
CloudFormation change set and waits for you to confirm before creating anything. At the end it prints
the stack outputs (`ApiUrl`, `UserPoolId`, `UserPoolClientId`, `FrontendBucketName`, `FrontendUrl`, `LinksTableName`,
`ClickQueueUrl`, `ClickDeadLetterQueueUrl`, `ClickDlqAlarmName`).

To run the steps by hand:

```bash
cd backend
sam validate --lint
sam build
sam deploy
```

## Test with curl

`POST /shorten` and `GET /my-links` need a Cognito ID token. `GET /{code}` is public.

```bash
STACK=url-shortener-aws-poc
REGION=ap-south-1
output() {
  aws cloudformation describe-stacks --stack-name $STACK --region $REGION \
    --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue" --output text
}
API_URL=$(output ApiUrl)
POOL_ID=$(output UserPoolId)
CLIENT_ID=$(output UserPoolClientId)
```

**1. Create a test user** (skips the email confirmation step by using admin APIs):

```bash
EMAIL=test@example.com
read -rs PASSWORD   # type a password (8+ chars, a lowercase letter and a number), press Enter

aws cognito-idp admin-create-user --region $REGION --user-pool-id $POOL_ID \
  --username $EMAIL --message-action SUPPRESS
aws cognito-idp admin-set-user-password --region $REGION --user-pool-id $POOL_ID \
  --username $EMAIL --password "$PASSWORD" --permanent
```

**2. Sign in and keep the ID token:**

```bash
TOKEN=$(aws cognito-idp initiate-auth --region $REGION --client-id $CLIENT_ID \
  --auth-flow USER_PASSWORD_AUTH --auth-parameters USERNAME=$EMAIL,PASSWORD="$PASSWORD" \
  --query AuthenticationResult.IdToken --output text)
```

**3. Call the API:**

```bash
# No token → 401 from API Gateway (the Lambda is never invoked)
curl -i -X POST "$API_URL/shorten" -H "Content-Type: application/json" -d '{"url": "https://example.com"}'

# Create a short link → 201 {"code":"aZ3kP9x","shortUrl":"https://.../prod/aZ3kP9x"}
curl -s -X POST "$API_URL/shorten" \
  -H "Authorization: $TOKEN" -H "Content-Type: application/json" \
  -d '{"url": "https://aws.amazon.com/certification/", "expiresInDays": 7}'

# List my links → 200 {"links":[{"code":...,"url":...,"clicks":0,"expiresAt":...}]}
curl -s "$API_URL/my-links" -H "Authorization: $TOKEN"

# Follow a link, no token needed → HTTP/2 301 with a "location:" header   (replace the code)
curl -i "$API_URL/aZ3kP9x"

# Unknown code → 404
curl -i "$API_URL/nope123"

# Invalid input → 400
curl -s -X POST "$API_URL/shorten" -H "Authorization: $TOKEN" -H "Content-Type: application/json" -d '{"url": "not-a-url"}'
```

## Test click analytics and the dead-letter queue

Uses the `output` function, `API_URL` and `TOKEN` from the section above.

```bash
# Click a link a few times (replace the code), wait for the consumer, then check the count
for i in 1 2 3; do curl -s -o /dev/null "$API_URL/aZ3kP9x"; done
sleep 15
curl -s "$API_URL/my-links" -H "Authorization: $TOKEN"     # "clicks": 3
```

To watch the failure path, put a message on the queue that the consumer cannot parse:

```bash
aws sqs send-message --region $REGION --queue-url "$(output ClickQueueUrl)" --message-body "not json"
```

The consumer reports it in `batchItemFailures`, SQS retries it, and after 3 failed receives (roughly 1.5 to 2 minutes)
moves it to the dead-letter queue. A minute or two later the alarm changes state.

```bash
# Messages waiting in the dead-letter queue
aws sqs get-queue-attributes --region $REGION --queue-url "$(output ClickDeadLetterQueueUrl)" \
  --attribute-names ApproximateNumberOfMessages

# Alarm state: OK → ALARM
aws cloudwatch describe-alarms --region $REGION --alarm-names "$(output ClickDlqAlarmName)" \
  --query "MetricAlarms[0].StateValue" --output text

# Empty the dead-letter queue again (the alarm returns to OK)
aws sqs purge-queue --region $REGION --queue-url "$(output ClickDeadLetterQueueUrl)"
```

## Observability: traces, logs, throttling

Uses `REGION` and `output` from the curl section.

```bash
# X-Ray: summaries of the last 10 minutes of traces (make a few requests first)
aws xray get-trace-summaries --region $REGION \
  --start-time $(date -d '10 minutes ago' +%s) --end-time $(date +%s) \
  --query "TraceSummaries[].[Id,Duration,Http.HttpURL,Http.HttpStatus]" --output table
```

The X-Ray trace map (CloudWatch console → X-Ray traces → Trace map) shows the whole path:
client → API Gateway → Lambda → DynamoDB / SQS → consumer Lambda.

```bash
# Structured logs: tail a function's log group (list the names first)
aws lambda list-functions --region $REGION \
  --query "Functions[?starts_with(FunctionName,'url-shortener-aws-poc')].FunctionName" --output text
aws logs tail /aws/lambda/<function-name> --region $REGION --since 10m
```

In CloudWatch Logs Insights the JSON fields can be queried directly:

```
fields @timestamp, level, message, code
| filter level = "ERROR"
| sort @timestamp desc
```

```bash
# Throttling: 20 requests/second, burst 10. Send 200 requests at once and count the status codes;
# the ones over the limit come back as 429 without invoking a Lambda.
seq 200 | xargs -P 100 -I{} curl -s -o /dev/null -w "%{http_code}\n" "$API_URL/nope123" | sort | uniq -c
```

## Canary deployments

> **Off by default.** CodeDeploy is not available on AWS **Free plan** accounts (every call fails with
> `SubscriptionRequiredException`), so the canary is behind the `EnableCanary` template parameter.
> With it off, the redirect function still gets a new version and the `live` alias on every deploy;
> the alias just moves to the new version at once.
>
> On a paid-plan account, turn it on with:
>
> ```bash
> cd backend && sam build && sam deploy --parameter-overrides EnableCanary=true
> ```

With `EnableCanary=true` the redirect function is released through CodeDeploy. When a deploy changes its code or configuration:

1. SAM publishes a new Lambda version.
2. CodeDeploy points 10% of the `live` alias traffic at it for 5 minutes.
3. If `RedirectErrorsAlarm` fires in that time, the alias is rolled back to the old version. Otherwise 100% is shifted.

So `sam deploy` then takes about 5 minutes longer whenever the redirect function changes. Watch it with:

```bash
aws deploy list-deployments --region $REGION --query "deployments[0]" --output text
aws lambda get-alias --region $REGION --function-name <redirect-function-name> --name live
```

During the canary, `get-alias` shows a `RoutingConfig` with the new version at weight `0.1`.

## Deploy the frontend

```bash
./scripts/deploy-frontend.sh
```

This generates `frontend/config.js` from the stack outputs (via `scripts/write-frontend-config.sh`),
syncs `frontend/` to the S3 website bucket, and prints the site URL.

`frontend/config.js` is git-ignored because it is specific to one deployment;
`frontend/config.example.js` shows its shape.

Note: S3 website endpoints are **HTTP only**. Putting CloudFront in front would add HTTPS; that is out of scope for this POC.

## Run a function locally

`sam local invoke` runs a Lambda in Docker on your machine, but it still talks to the **real** DynamoDB table, so deploy first.

```bash
cd backend
cp events/env.example.json env.local.json   # then put the LinksTableName output into it
sam build
sam local invoke ShortenFunction  --event events/shorten.json  --env-vars env.local.json
sam local invoke RedirectFunction --event events/redirect.json --env-vars env.local.json
sam local invoke MyLinksFunction  --event events/myLinks.json  --env-vars env.local.json
sam local invoke AnalyticsConsumerFunction --event events/analyticsConsumer.json --env-vars env.local.json
```

The sample SQS event holds one valid and one malformed message, so the consumer's output shows a partial batch
failure: `{"batchItemFailures":[{"itemIdentifier":"22222222-..."}]}`.

`sam local invoke` calls the function directly, so no authorizer runs. The sample events already contain the
`requestContext.authorizer.claims` block that API Gateway would add after validating a real token.

## CI/CD

[`.github/workflows/deploy.yml`](.github/workflows/deploy.yml) runs the tests and `sam validate --lint` on every
pull request, and deploys on every push to `main`.

It authenticates to AWS with **OIDC** (no long-lived access keys stored in GitHub). One-time setup:

1. In IAM, add GitHub as an OIDC identity provider (`token.actions.githubusercontent.com`).
2. Create an IAM role that trusts that provider for this repository, with permissions to deploy the stack.
3. In the GitHub repository, add a **variable** named `AWS_DEPLOY_ROLE_ARN` holding the role's ARN.

## Cleanup

CloudFormation cannot delete a bucket that still contains files, so empty the frontend bucket first.

```bash
BUCKET=$(aws cloudformation describe-stacks --stack-name url-shortener-aws-poc --region ap-south-1 \
  --query "Stacks[0].Outputs[?OutputKey=='FrontendBucketName'].OutputValue" --output text)

aws s3 rm "s3://$BUCKET" --recursive --region ap-south-1

cd backend
sam delete
```

`sam delete` removes the stack (API, Lambdas, table and all its data, user pool and all its users, bucket) and the build artifacts SAM uploaded.

## Cost

Everything is serverless and pay-per-use, so an idle stack costs close to nothing:

| Service | Pricing model | At POC traffic |
|---|---|---|
| Lambda | Per request + per ms | Within the always-free tier (1M requests/month) |
| DynamoDB | On-demand, per read/write + storage | Fractions of a cent |
| API Gateway (REST) | Per million requests | Fractions of a cent |
| S3 | Per GB stored + requests | Fractions of a cent |
| Cognito | Per monthly active user | Free for a handful of users |
| SQS | Per million requests | Within the always-free tier (1M requests/month) |
| CloudWatch alarms | Per alarm per month | About $0.10/month each for the two alarms, if outside the free tier |
| X-Ray | Per trace recorded | Within the always-free tier (100,000 traces/month) |
| CodeDeploy | Free for Lambda deployments | $0 (needs a paid-plan account, see Canary deployments) |
| CloudWatch Logs | Per GB ingested and stored | Fractions of a cent |

Free-tier terms differ between account types, so check the Billing console for your account. Run the
[cleanup](#cleanup) steps when you are done.

## Design notes

- **301 with `Cache-Control: no-store`.** Browsers cache a 301 permanently by default, which would hide repeat
  clicks from the API. `no-store` keeps the 301 status while making every click reach the redirect Lambda.
- **Expiry is checked in code as well as by TTL.** DynamoDB TTL deletes expired items in the background, not at the
  exact second, so the redirect Lambda treats an item with a past `ttl` as not found.
- **The API expects the Cognito *ID* token**, sent as-is in the `Authorization` header (no `Bearer` prefix). A REST API
  Cognito authorizer accepts access tokens only when OAuth scopes are configured on the method.
- **`USER_PASSWORD_AUTH` is enabled on the app client** only so the curl walkthrough above can get a token from the CLI.
  The frontend uses SRP, where the password never leaves the browser.
- **`GET /my-links` returns at most 50 links and hides expired ones.** No pagination, to keep the POC small.
- **Click counting is "fire-and-forget" but awaited.** Lambda freezes the execution environment when the handler
  returns, so an un-awaited `SendMessage` might never be sent. The redirect awaits it with short timeouts and
  swallows any error: a click may be lost, a redirect never fails because of analytics.
- **Click counts are approximate and a few seconds behind.** The queue is a standard queue (at-least-once delivery),
  so a rare duplicate message counts a click twice, and the consumer batches for up to 5 seconds.
- **Only the redirect function has an alias and a canary.** It is the public hot path. Giving the other functions the
  same two properties would work the same way but make every deploy wait for each of them.
- **Throttling is one stage-wide limit** (20 requests/second, burst 10), set by the `ThrottlingRateLimit` and
  `ThrottlingBurstLimit` template parameters. Per-user limits would need usage plans and API keys.
- **The DLQ alarm has no notification action.** It shows its state in the CloudWatch console; attaching an SNS topic
  with an email subscription would make it notify someone.
- **CORS allows any origin (`*`) by default.** Simple for a POC. Pass the `AllowedOrigin` template parameter to restrict it to the frontend URL.
- **The AWS SDK is bundled** with each function rather than relying on the copy in the Lambda runtime, so the tested version is the deployed version.
