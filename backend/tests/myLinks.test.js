import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import { mockClient } from 'aws-sdk-client-mock';
import { DynamoDBDocumentClient, QueryCommand, ScanCommand } from '@aws-sdk/lib-dynamodb';
import { handler } from '../src/handlers/myLinks.js';

const ddbMock = mockClient(DynamoDBDocumentClient);

// API Gateway proxy event as it looks after the Cognito authorizer has run.
const makeEvent = (sub = 'user-123') => ({
  requestContext: {
    domainName: 'abc123.execute-api.ap-south-1.amazonaws.com',
    stage: 'prod',
    authorizer: sub ? { claims: { sub } } : undefined,
  },
});

const nowSeconds = () => Math.floor(Date.now() / 1000);

beforeEach(() => {
  ddbMock.reset();
  jest.spyOn(console, 'log').mockImplementation(() => {});
});

describe('GET /my-links', () => {
  test('queries the userId index (never scans) for the signed-in user', async () => {
    ddbMock.on(QueryCommand).resolves({ Items: [] });

    await handler(makeEvent('user-123'));

    expect(ddbMock.commandCalls(ScanCommand)).toHaveLength(0);
    const input = ddbMock.commandCalls(QueryCommand)[0].args[0].input;
    expect(input.TableName).toBe('test-links-table');
    expect(input.IndexName).toBe('userId-index');
    expect(input.KeyConditionExpression).toBe('userId = :userId');
    expect(input.ExpressionAttributeValues).toEqual({ ':userId': 'user-123' });
    expect(input.ScanIndexForward).toBe(false);
  });

  test('returns the links with click counts and expiry', async () => {
    const ttl = nowSeconds() + 3600;
    ddbMock.on(QueryCommand).resolves({
      Items: [
        { code: 'aZ3kP9x', userId: 'user-123', url: 'https://example.com', clicks: 5, createdAt: '2026-01-02T00:00:00.000Z', ttl },
      ],
    });

    const res = await handler(makeEvent());

    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).links).toEqual([
      {
        code: 'aZ3kP9x',
        shortUrl: 'https://abc123.execute-api.ap-south-1.amazonaws.com/prod/aZ3kP9x',
        url: 'https://example.com',
        clicks: 5,
        createdAt: '2026-01-02T00:00:00.000Z',
        expiresAt: new Date(ttl * 1000).toISOString(),
      },
    ]);
  });

  test('leaves out links that have expired', async () => {
    ddbMock.on(QueryCommand).resolves({
      Items: [
        { code: 'active1', url: 'https://a.example', ttl: nowSeconds() + 60, createdAt: 'x' },
        { code: 'expired', url: 'https://b.example', ttl: nowSeconds() - 60, createdAt: 'x' },
      ],
    });

    const { links } = JSON.parse((await handler(makeEvent())).body);

    expect(links.map((l) => l.code)).toEqual(['active1']);
    expect(links[0].clicks).toBe(0); // missing counter defaults to 0
  });

  test('returns an empty list for a user with no links', async () => {
    ddbMock.on(QueryCommand).resolves({});

    const res = await handler(makeEvent());

    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ links: [] });
  });

  test('returns 401 when there are no authorizer claims', async () => {
    const res = await handler(makeEvent(null));

    expect(res.statusCode).toBe(401);
    expect(ddbMock.commandCalls(QueryCommand)).toHaveLength(0);
  });

  test('returns 500 when DynamoDB fails', async () => {
    ddbMock.on(QueryCommand).rejects(new Error('Service unavailable'));

    const res = await handler(makeEvent());

    expect(res.statusCode).toBe(500);
  });
});
