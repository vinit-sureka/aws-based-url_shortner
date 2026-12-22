// GET /my-links  (requires sign-in: Cognito authorizer)
// Returns the signed-in user's active links, newest first, with click counts.
import { QueryCommand } from '@aws-sdk/lib-dynamodb';
import { docClient, tableName } from '../lib/dynamo.js';
import { json } from '../lib/response.js';
import { buildShortUrl, getUserId } from '../lib/request.js';
import { log } from '../lib/logger.js';

const MAX_LINKS = 50; // keep the POC simple: one page, no pagination

export const handler = async (event) => {
  const userId = getUserId(event);
  if (!userId) {
    return json(401, { message: 'Unauthorized' });
  }

  try {
    // AWS concept: Query vs Scan.
    // The table's key is "code", so finding links by user on the table itself
    // would need a Scan, which reads (and bills for) EVERY item.
    // A global secondary index (GSI) keyed on userId lets us Query instead,
    // which reads only this user's items.
    const { Items = [] } = await docClient.send(
      new QueryCommand({
        TableName: tableName(),
        IndexName: process.env.USER_INDEX_NAME,
        KeyConditionExpression: 'userId = :userId',
        ExpressionAttributeValues: { ':userId': userId },
        ScanIndexForward: false, // sort key (createdAt) descending = newest first
        Limit: MAX_LINKS,
      }),
    );

    // Hide links that have expired but that TTL has not deleted yet.
    const nowSeconds = Math.floor(Date.now() / 1000);
    const links = Items.filter((item) => item.ttl > nowSeconds).map((item) => ({
      code: item.code,
      shortUrl: buildShortUrl(event, item.code),
      url: item.url,
      clicks: item.clicks ?? 0,
      createdAt: item.createdAt,
      expiresAt: new Date(item.ttl * 1000).toISOString(),
    }));

    log.info('Listed links', { userId, count: links.length });
    return json(200, { links });
  } catch (err) {
    log.error('Failed to list links', { userId, error: err.message });
    return json(500, { message: 'Internal server error' });
  }
};
