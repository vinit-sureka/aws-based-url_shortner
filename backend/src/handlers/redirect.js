// GET /{code}  (public)
// Looks up the code and answers with a 301 redirect to the original URL.
// Each successful redirect also queues a click event for async analytics.
import { GetCommand } from '@aws-sdk/lib-dynamodb';
import { docClient, tableName } from '../lib/dynamo.js';
import { json, redirect } from '../lib/response.js';
import { sendClickEvent } from '../lib/sqs.js';
import { log } from '../lib/logger.js';

// Codes are base62 only, so anything else (e.g. "favicon.ico") is a 404
// without spending a DynamoDB read.
const CODE_PATTERN = /^[0-9A-Za-z]{6,7}$/;

export const handler = async (event) => {
  const code = event.pathParameters?.code;
  if (!code || !CODE_PATTERN.test(code)) {
    return json(404, { message: 'Short link not found' });
  }

  try {
    // AWS concept: GetItem by primary key is the cheapest, fastest DynamoDB
    // read. It is eventually consistent by default, which is fine here.
    const { Item } = await docClient.send(
      new GetCommand({ TableName: tableName(), Key: { code } }),
    );

    // AWS concept: DynamoDB TTL deletes expired items in the background, and
    // that can take up to a couple of days. Until then the item is still
    // readable, so we must check the expiry ourselves.
    const nowSeconds = Math.floor(Date.now() / 1000);
    if (!Item || (Item.ttl && Item.ttl <= nowSeconds)) {
      log.info('Link not found or expired', { code });
      return json(404, { message: 'Short link not found' });
    }

    // Record the click asynchronously: only a quick SendMessage happens here,
    // the counter is updated later by the analyticsConsumer Lambda.
    //
    // Why "await" for something fire-and-forget? Lambda freezes the execution
    // environment as soon as the handler returns, so a promise that is not
    // awaited may never finish. sendClickEvent has short timeouts and never
    // throws, so it cannot break the redirect or delay it for long.
    await sendClickEvent(code);

    log.info('Redirecting', { code });
    return redirect(Item.url);
  } catch (err) {
    log.error('Failed to look up link', { code, error: err.message });
    return json(500, { message: 'Internal server error' });
  }
};
