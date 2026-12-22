// POST /shorten  (requires sign-in: Cognito authorizer)
// Body:    { "url": "https://example.com/long", "expiresInDays": 7 }
// Returns: { "code": "aZ3kP9x", "shortUrl": "https://<api>/<stage>/aZ3kP9x" }
import { PutCommand } from '@aws-sdk/lib-dynamodb';
import { docClient, tableName } from '../lib/dynamo.js';
import { generateCode } from '../lib/idGenerator.js';
import { json } from '../lib/response.js';
import { buildShortUrl, getUserId } from '../lib/request.js';
import { log } from '../lib/logger.js';

const DEFAULT_EXPIRY_DAYS = 7;
const MAX_EXPIRY_DAYS = 365;
const MAX_URL_LENGTH = 2048;
const MAX_ATTEMPTS = 3; // how many codes we try before giving up
const SECONDS_PER_DAY = 24 * 60 * 60;

// Only absolute http(s) URLs are allowed (blocks javascript:, file:, etc.).
const isValidUrl = (value) => {
  if (typeof value !== 'string' || value.length > MAX_URL_LENGTH) return false;
  try {
    const { protocol } = new URL(value);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
};

export const handler = async (event) => {
  // API Gateway rejects requests without a valid token before they get here,
  // so this only triggers if the route is ever deployed without its authorizer.
  const userId = getUserId(event);
  if (!userId) {
    return json(401, { message: 'Unauthorized' });
  }

  // 1. Parse and validate the request body.
  let body;
  try {
    body = JSON.parse(event.body ?? '{}');
  } catch {
    return json(400, { message: 'Request body must be valid JSON' });
  }
  if (body === null || typeof body !== 'object') {
    return json(400, { message: 'Request body must be a JSON object' });
  }

  const { url, expiresInDays = DEFAULT_EXPIRY_DAYS } = body;
  if (!isValidUrl(url)) {
    return json(400, { message: '"url" must be a valid http(s) URL' });
  }
  if (!Number.isInteger(expiresInDays) || expiresInDays < 1 || expiresInDays > MAX_EXPIRY_DAYS) {
    return json(400, { message: `"expiresInDays" must be a whole number from 1 to ${MAX_EXPIRY_DAYS}` });
  }

  // 2. Build the item. DynamoDB TTL needs the expiry as epoch time in SECONDS.
  const nowSeconds = Math.floor(Date.now() / 1000);
  const item = {
    userId, // owner of the link; also the partition key of the userId GSI
    url,
    createdAt: new Date().toISOString(),
    ttl: nowSeconds + expiresInDays * SECONDS_PER_DAY,
    clicks: 0,
  };

  // 3. Save it under a fresh code, retrying if that code is already taken.
  try {
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      const code = generateCode();
      try {
        await docClient.send(
          new PutCommand({
            TableName: tableName(),
            Item: { code, ...item },
            // AWS concept: conditional write. PutItem normally overwrites an
            // existing item silently. This condition makes the write fail if
            // the code already exists, and DynamoDB checks it atomically, so
            // two requests can never both claim the same code.
            ConditionExpression: 'attribute_not_exists(code)',
          }),
        );

        log.info('Link created', { code, userId, expiresInDays });
        return json(201, { code, shortUrl: buildShortUrl(event, code) });
      } catch (err) {
        if (err.name !== 'ConditionalCheckFailedException') throw err;
        log.info('Code collision, retrying', { code, attempt });
      }
    }

    log.error('No free code found', { attempts: MAX_ATTEMPTS });
    return json(503, { message: 'Could not generate a unique code, please try again' });
  } catch (err) {
    log.error('Failed to create link', { error: err.message });
    return json(500, { message: 'Internal server error' });
  }
};
