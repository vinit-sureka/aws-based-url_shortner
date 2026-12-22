import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import { mockClient } from 'aws-sdk-client-mock';
import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, PutCommand } from '@aws-sdk/lib-dynamodb';
import { handler } from '../src/handlers/shorten.js';

// aws-sdk-client-mock intercepts every command sent through the Document
// client, so no test ever talks to real AWS.
const ddbMock = mockClient(DynamoDBDocumentClient);

// Minimal API Gateway proxy event for POST /shorten, as it looks after the
// Cognito authorizer has validated the token and attached its claims.
const makeEvent = (body, sub = 'user-123') => ({
  body: typeof body === 'string' ? body : JSON.stringify(body),
  requestContext: {
    domainName: 'abc123.execute-api.ap-south-1.amazonaws.com',
    stage: 'prod',
    authorizer: sub ? { claims: { sub } } : undefined,
  },
});

const collision = () =>
  new ConditionalCheckFailedException({ message: 'The conditional request failed', $metadata: {} });

beforeEach(() => {
  ddbMock.reset();
  jest.spyOn(console, 'log').mockImplementation(() => {}); // keep test output quiet
});

describe('POST /shorten', () => {
  test('creates a link and returns code + shortUrl', async () => {
    ddbMock.on(PutCommand).resolves({});

    const res = await handler(makeEvent({ url: 'https://example.com/a/long/path', expiresInDays: 7 }));
    const body = JSON.parse(res.body);

    expect(res.statusCode).toBe(201);
    expect(body.code).toMatch(/^[0-9A-Za-z]{7}$/);
    expect(body.shortUrl).toBe(`https://abc123.execute-api.ap-south-1.amazonaws.com/prod/${body.code}`);
    expect(res.headers['Access-Control-Allow-Origin']).toBe('*');
  });

  test('writes the item with a no-overwrite condition and a TTL in epoch seconds', async () => {
    ddbMock.on(PutCommand).resolves({});
    const before = Math.floor(Date.now() / 1000);

    await handler(makeEvent({ url: 'https://example.com', expiresInDays: 30 }));

    const input = ddbMock.commandCalls(PutCommand)[0].args[0].input;
    expect(input.TableName).toBe('test-links-table');
    expect(input.ConditionExpression).toBe('attribute_not_exists(code)');
    expect(input.Item.url).toBe('https://example.com');
    expect(input.Item.userId).toBe('user-123'); // from the JWT "sub" claim
    expect(input.Item.clicks).toBe(0);
    const thirtyDays = 30 * 24 * 60 * 60;
    expect(input.Item.ttl).toBeGreaterThanOrEqual(before + thirtyDays);
    expect(input.Item.ttl).toBeLessThanOrEqual(before + thirtyDays + 5);
  });

  test('returns 401 when there are no authorizer claims', async () => {
    const res = await handler(makeEvent({ url: 'https://example.com' }, null));

    expect(res.statusCode).toBe(401);
    expect(ddbMock.commandCalls(PutCommand)).toHaveLength(0);
  });

  test('defaults to 7 days when expiresInDays is omitted', async () => {
    ddbMock.on(PutCommand).resolves({});
    const before = Math.floor(Date.now() / 1000);

    const res = await handler(makeEvent({ url: 'https://example.com' }));

    expect(res.statusCode).toBe(201);
    const { ttl } = ddbMock.commandCalls(PutCommand)[0].args[0].input.Item;
    expect(ttl).toBeGreaterThanOrEqual(before + 7 * 24 * 60 * 60);
  });

  test('retries with a new code when the first one is taken', async () => {
    ddbMock.on(PutCommand).rejectsOnce(collision()).resolves({});

    const res = await handler(makeEvent({ url: 'https://example.com' }));

    expect(res.statusCode).toBe(201);
    const calls = ddbMock.commandCalls(PutCommand);
    expect(calls).toHaveLength(2);
    expect(calls[0].args[0].input.Item.code).not.toBe(calls[1].args[0].input.Item.code);
  });

  test('returns 503 after running out of retries', async () => {
    ddbMock.on(PutCommand).rejects(collision());

    const res = await handler(makeEvent({ url: 'https://example.com' }));

    expect(res.statusCode).toBe(503);
    expect(ddbMock.commandCalls(PutCommand)).toHaveLength(3);
  });

  test('returns 500 (without retrying) on an unexpected DynamoDB error', async () => {
    ddbMock.on(PutCommand).rejects(new Error('Service unavailable'));

    const res = await handler(makeEvent({ url: 'https://example.com' }));

    expect(res.statusCode).toBe(500);
    expect(ddbMock.commandCalls(PutCommand)).toHaveLength(1);
  });

  test.each([
    ['missing url', {}],
    ['not a URL', { url: 'not a url' }],
    ['non-http scheme', { url: 'javascript:alert(1)' }],
    ['url too long', { url: `https://example.com/${'a'.repeat(2100)}` }],
    ['expiry of zero', { url: 'https://example.com', expiresInDays: 0 }],
    ['expiry too large', { url: 'https://example.com', expiresInDays: 366 }],
    ['non-integer expiry', { url: 'https://example.com', expiresInDays: 1.5 }],
    ['string expiry', { url: 'https://example.com', expiresInDays: '7' }],
  ])('returns 400 for %s', async (_name, body) => {
    const res = await handler(makeEvent(body));

    expect(res.statusCode).toBe(400);
    expect(ddbMock.commandCalls(PutCommand)).toHaveLength(0);
  });

  test.each([
    ['malformed JSON', '{not json'],
    ['a JSON null', 'null'],
  ])('returns 400 for %s', async (_name, rawBody) => {
    const res = await handler(makeEvent(rawBody));

    expect(res.statusCode).toBe(400);
  });
});
