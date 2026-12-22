# Architecture

This document describes what is built: all four phases (core, auth, async analytics, observability and safe deployment).

## Diagram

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
  logs[CloudWatch Logs<br/>+ X-Ray traces]
  shorten -.-> logs
  mylinks -.-> logs
  redirect -.-> logs
  consumer -.-> logs
```

## Request flows

**Sign up and sign in (browser ↔ Cognito, the API is not involved)**

1. The page calls the Cognito User Pool directly with `amazon-cognito-identity-js`: `SignUp`, then `ConfirmSignUp` with the emailed code.
2. Sign-in uses SRP, so the password itself is never sent. Cognito returns an ID token, an access token and a refresh token.
3. The page sends the **ID token** in the `Authorization` header of every API call.

**Create a link (`POST /shorten`, signed-in users only)**

1. API Gateway's Cognito authorizer validates the token. Missing or invalid token: API Gateway answers `401` and no Lambda runs.
2. API Gateway invokes the `shorten` Lambda (proxy integration) and passes the token's claims in `requestContext.authorizer.claims`.
3. The Lambda validates the URL and expiry, generates a random 7-character base62 code, and takes `userId` from the `sub` claim.
4. It writes the item with `PutItem` and `ConditionExpression: attribute_not_exists(code)`.
   If the code is already taken, DynamoDB rejects the write and the Lambda retries with a new code (up to 3 attempts).
5. It returns `201` with `{ code, shortUrl }`.

**List my links (`GET /my-links`, signed-in users only)**

1. Same authorizer check as above.
2. The `myLinks` Lambda runs a `Query` on the `userId-index` GSI with `userId = <sub claim>`, newest first, up to 50 items.
3. It drops links whose `ttl` has passed and returns the rest with their click counts.

**Follow a link (`GET /{code}`, public)**

1. API Gateway invokes the `redirect` Lambda.
2. The Lambda reads the item with `GetItem` on the primary key.
3. If the item is missing, or its `ttl` is in the past, it returns `404`.
4. Otherwise it sends a click event `{ code, clickedAt }` to the SQS click queue and returns `301` with a `Location` header.
   The send has short timeouts and its errors are swallowed, so a problem with SQS can never break a redirect.

**Count a click (asynchronous, no user waiting)**

1. Lambda's SQS event source mapping polls the click queue and invokes `analyticsConsumer` with up to 10 messages
   (it waits up to 5 seconds to fill a batch).
2. For each message the Lambda runs `UpdateItem` with `ADD clicks :one`, an atomic server-side increment,
   and `ConditionExpression: attribute_exists(code)` so a click for a deleted link does not create an empty item.
3. It returns the IDs of any messages that failed in `batchItemFailures`. Only those are retried; the rest are deleted.
4. A message that fails 3 times (`maxReceiveCount`) is moved to the dead-letter queue.
5. A CloudWatch alarm goes into `ALARM` when the dead-letter queue holds one or more messages.

## Observability and safe deployment

**Tracing.** X-Ray is active on the API Gateway stage and on every Lambda (`Globals` section). The DynamoDB and SQS
clients are wrapped with the X-Ray SDK (`src/lib/tracing.js`), so each SDK call is a subsegment. One trace follows a
click from API Gateway through the `redirect` Lambda, DynamoDB and SQS into the `analyticsConsumer` Lambda.

**Logging.** Every function writes one JSON object per log line (`src/lib/logger.js`), which CloudWatch Logs Insights
can filter by field, for example `filter level = "ERROR"`.

**Throttling.** The API stage allows 20 requests per second with a burst of 10 (template parameters). Requests above
that get `429 Too Many Requests` from API Gateway without invoking a Lambda.

**Canary deployment of `redirect`** (template parameter `EnableCanary`, default `false` because CodeDeploy is not
available on AWS Free plan accounts; the alias and versions in step 1 are always on).

1. `AutoPublishAlias: live` publishes a new immutable Lambda version on every change and API Gateway invokes the `live` alias.
2. `DeploymentPreference: Canary10Percent5Minutes` makes CodeDeploy send 10% of requests to the new version for 5 minutes.
3. If the `RedirectErrorsAlarm` (any error on the alias) fires in that window, CodeDeploy rolls the alias back.
   Otherwise the remaining 90% is shifted.

## Data model

Table `LinksTable`, on-demand billing, partition key `code`.

| Attribute   | Type   | Notes                                                        |
|-------------|--------|--------------------------------------------------------------|
| `code`      | String | Partition key. The short code, e.g. `aZ3kP9x`.               |
| `userId`    | String | Owner: the Cognito `sub` claim. Partition key of the GSI.    |
| `url`       | String | The original long URL.                                       |
| `createdAt` | String | ISO 8601 timestamp. Sort key of the GSI.                     |
| `ttl`       | Number | Expiry as epoch **seconds**. DynamoDB TTL deletes the item.  |
| `clicks`    | Number | Starts at 0. Incremented by the analytics consumer.           |

Global secondary index `userId-index`: partition key `userId`, sort key `createdAt`, projection `ALL`.
It is sparse (items without `userId` are not in it) and eventually consistent, like every GSI.

## Feature → AWS service → DVA-C03 domain

| Feature | AWS service / capability | Exam domain |
|---|---|---|
| HTTP endpoints `POST /shorten`, `GET /{code}` | API Gateway REST API, Lambda proxy integration | 1. Development |
| Business logic, one function per route | Lambda (Node.js 22, arm64), SDK client reuse across invocations | 1. Development |
| Unique short codes without a read-before-write race | DynamoDB conditional write (`attribute_not_exists`) + retry | 1. Development |
| Fast lookups by code | DynamoDB `GetItem` on the partition key | 1. Development |
| Links expire automatically | DynamoDB TTL (plus an expiry check in code, because TTL deletion is delayed) | 1. Development |
| Browser can call the API from another origin | API Gateway CORS preflight + CORS headers from Lambda | 1. Development |
| List one user's links without reading the whole table | DynamoDB GSI + `Query` (not `Scan`), sort key for newest-first | 1. Development |
| Sign-up, email verification, sign-in | Cognito User Pool + app client without a secret, SRP auth flow | 2. Security |
| Only signed-in users can create or list links | API Gateway Cognito authorizer (JWT checked before Lambda runs), per-route `Auth` | 2. Security |
| Links belong to a user | `sub` claim read from `requestContext.authorizer.claims` | 2. Security |
| Browser sees real errors on rejected requests | API Gateway gateway responses (`DEFAULT_4XX` / `DEFAULT_5XX`) with CORS headers | 1. Development |
| Redirects stay fast while clicks are counted | SQS standard queue decoupling producer (redirect) from consumer | 1. Development |
| Click events processed in batches | Lambda SQS event source mapping, `BatchSize`, batching window, visibility timeout | 1. Development |
| Click counts correct under concurrency | DynamoDB atomic counter (`UpdateItem` with `ADD`) | 1. Development |
| One bad message does not replay the whole batch | Partial batch response (`ReportBatchItemFailures` + `batchItemFailures`) | 1. Development |
| Messages that keep failing do not block the queue | SQS dead-letter queue with `RedrivePolicy` / `maxReceiveCount` | 4. Troubleshooting and Optimization |
| Someone finds out when clicks are being lost | CloudWatch alarm on the DLQ's `ApproximateNumberOfMessagesVisible` | 4. Troubleshooting and Optimization |
| Each function can only do what it needs | IAM execution role per function via SAM policy templates (`DynamoDBWritePolicy`, `DynamoDBReadPolicy`, `SQSSendMessagePolicy`) | 2. Security |
| Frontend readable by anyone, nothing else public | S3 bucket policy (`s3:GetObject` only), public ACLs blocked | 2. Security |
| Whole stack reproducible from one file | AWS SAM / CloudFormation, parameters, outputs | 3. Deployment |
| Frontend hosting | S3 static website hosting | 3. Deployment |
| Automated test and deploy | GitHub Actions, OIDC role assumption (no stored keys), `sam build` / `sam deploy` | 3. Deployment |
| Unit tests without touching AWS | Jest + `aws-sdk-client-mock`; `sam local invoke` with sample events | 3. Deployment |
| Searchable logs | Structured JSON logs to CloudWatch Logs, queried with Logs Insights | 4. Troubleshooting and Optimization |
| See where time goes and where a request failed | X-Ray active tracing on API Gateway + Lambda, SDK clients instrumented for subsegments | 4. Troubleshooting and Optimization |
| Protect the backend and the bill from traffic spikes | API Gateway stage throttling (rate + burst, token bucket), `429` responses | 4. Troubleshooting and Optimization |
| Release the hot path gradually | Lambda versions + alias (`AutoPublishAlias`), CodeDeploy canary (`Canary10Percent5Minutes`) | 3. Deployment |
| Bad release undoes itself | CloudWatch alarm as CodeDeploy rollback trigger | 3. Deployment |
| Low cost at idle | On-demand DynamoDB, Lambda pay-per-use, arm64 | 4. Troubleshooting and Optimization |
